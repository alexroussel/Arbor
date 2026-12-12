//! Local AI providers: Ollama or a server with an OpenAI-compatible API. Requests only ever
//! reach loopback or private addresses (ADR-034).

use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Error, Result, APP_NAME};

/// Where Ollama listens by default.
pub const OLLAMA_URL: &str = "http://127.0.0.1:11434";
/// LM Studio's default; llama.cpp and vLLM use other ports.
pub const OPENAI_COMPATIBLE_URL: &str = "http://127.0.0.1:1234/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum AiProviderKind {
    Ollama,
    OpenAiCompatible,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AiProvider {
    pub kind: AiProviderKind,
    /// Base URL: `http://127.0.0.1:11434`, `http://192.168.1.20:1234/v1`…
    pub url: String,
}

/// What a URL points at, judged without any network access (for the settings screen).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum HostScope {
    /// This machine (`localhost`, `127.0.0.1`, `::1`).
    Loopback,
    /// An address of the local network.
    Private,
    /// A host name: its addresses are checked when connecting.
    Name,
    /// A public address: always refused.
    Public,
    /// Not an `http://` or `https://` URL with a host.
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AiModel {
    pub name: String,
    /// Bytes on disk, when the server tells.
    pub size: Option<f64>,
    /// "7.6B", when the server tells.
    pub parameter_size: Option<String>,
    pub family: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    /// Server version (Ollama only).
    pub version: Option<String>,
    /// Installed models, sorted by name.
    pub models: Vec<AiModel>,
}

/// Loopback, private, link-local, shared (CGNAT) or unique-local addresses.
pub fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || (a == 100 && (64..128).contains(&b))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_local_ip(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            v6.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

struct Parsed {
    https: bool,
    host: String,
    port: u16,
    /// Path without the trailing slash ("" for none).
    path: String,
}

fn parse(url: &str) -> Option<Parsed> {
    let uri: ureq::http::Uri = url.trim().parse().ok()?;
    let https = match uri.scheme_str()? {
        "http" => false,
        "https" => true,
        _ => return None,
    };
    let host = uri
        .host()?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    if host.is_empty() {
        return None;
    }
    let port = uri.port_u16().unwrap_or(if https { 443 } else { 80 });
    let path = uri.path().trim_end_matches('/').to_string();
    Some(Parsed {
        https,
        host,
        port,
        path,
    })
}

fn is_localhost(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host == "localhost" || host.ends_with(".localhost")
}

/// Judges a URL without resolving it.
pub fn host_scope(url: &str) -> HostScope {
    let Some(p) = parse(url) else {
        return HostScope::Invalid;
    };
    if is_localhost(&p.host) {
        return HostScope::Loopback;
    }
    match p.host.parse::<IpAddr>() {
        Ok(ip) if ip.is_loopback() => HostScope::Loopback,
        Ok(ip) if is_local_ip(ip) => HostScope::Private,
        Ok(_) => HostScope::Public,
        Err(_) => HostScope::Name,
    }
}

/// A checked request target.
struct Endpoint {
    /// Base URL to request, host name included (for TLS and the `Host` header).
    base: String,
    /// The only addresses the connection may use: all checked to be local.
    addrs: Vec<SocketAddr>,
}

/// Resolves the host and refuses anything that is not local (ADR-034).
fn endpoint(url: &str) -> Result<Endpoint> {
    let p = parse(url).ok_or_else(|| Error::InvalidInput(format!("not an http(s) URL: {url}")))?;
    // "localhost" names are this machine whatever the resolver says.
    let addrs: Vec<SocketAddr> = if is_localhost(&p.host) {
        vec![SocketAddr::from(([127, 0, 0, 1], p.port))]
    } else {
        (p.host.as_str(), p.port)
            .to_socket_addrs()
            .map_err(|e| Error::Http(format!("cannot resolve {}: {e}", p.host)))?
            .collect()
    };
    if addrs.is_empty() {
        return Err(Error::Http(format!("cannot resolve {}", p.host)));
    }
    if let Some(bad) = addrs.iter().find(|a| !is_local_ip(a.ip())) {
        return Err(Error::HostNotLocal(if bad.ip().to_string() == p.host {
            p.host
        } else {
            format!("{} ({})", p.host, bad.ip())
        }));
    }
    let scheme = if p.https { "https" } else { "http" };
    Ok(Endpoint {
        base: format!("{scheme}://{}:{}{}", bracket(&p.host), p.port, p.path),
        addrs,
    })
}

fn bracket(host: &str) -> String {
    if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    }
}

/// Hands ureq the checked addresses instead of resolving the name again, so DNS cannot
/// answer differently between the check and the connection.
#[derive(Debug)]
struct PinnedResolver(Vec<SocketAddr>);

impl ureq::unversioned::resolver::Resolver for PinnedResolver {
    fn resolve(
        &self,
        _uri: &ureq::http::Uri,
        _config: &ureq::config::Config,
        _timeout: ureq::unversioned::transport::NextTimeout,
    ) -> std::result::Result<ureq::unversioned::resolver::ResolvedSocketAddrs, ureq::Error> {
        let mut out = self.empty();
        for addr in self.0.iter().filter(|a| is_local_ip(a.ip())).take(16) {
            out.push(*addr);
        }
        if out.is_empty() {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(out)
    }
}

/// HTTP client for one checked endpoint: pinned addresses, no environment proxy, no
/// redirects.
fn agent(ep: &Endpoint, timeout: Duration) -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let config = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(timeout))
        .user_agent(format!("{APP_NAME}/{}", env!("CARGO_PKG_VERSION")))
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build();
    ureq::Agent::with_parts(
        config,
        ureq::unversioned::transport::DefaultConnector::new(),
        PinnedResolver(ep.addrs.clone()),
    )
}

fn get_json(ep: &Endpoint, path: &str) -> Result<Value> {
    let mut resp = agent(ep, Duration::from_secs(10))
        .get(format!("{}{path}", ep.base))
        .call()
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(Error::Http(format!("{path}: HTTP {}", status.as_u16())));
    }
    let text = resp
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| Error::Http(e.to_string()))?;
    serde_json::from_str(&text).map_err(|e| Error::Http(format!("{path}: invalid JSON: {e}")))
}

/// Base URL of an OpenAI-compatible server: `/v1` is added when the URL has no path.
fn openai_base(url: &str) -> String {
    let url = url.trim().trim_end_matches('/');
    match parse(url) {
        Some(p) if p.path.is_empty() => format!("{url}/v1"),
        _ => url.to_string(),
    }
}

fn str_of(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// Checks the server and lists its models.
pub fn status(provider: &AiProvider) -> Result<AiStatus> {
    let mut models = match provider.kind {
        AiProviderKind::Ollama => {
            let ep = endpoint(&provider.url)?;
            let version = get_json(&ep, "/api/version")?;
            let tags = get_json(&ep, "/api/tags")?;
            let models = tags
                .get("models")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(|m| {
                            Some(AiModel {
                                name: str_of(m, "name").or_else(|| str_of(m, "model"))?,
                                size: m.get("size").and_then(Value::as_f64),
                                parameter_size: m
                                    .get("details")
                                    .and_then(|d| str_of(d, "parameter_size")),
                                family: m.get("details").and_then(|d| str_of(d, "family")),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            return Ok(sorted(AiStatus {
                version: str_of(&version, "version"),
                models,
            }));
        }
        AiProviderKind::OpenAiCompatible => {
            let ep = endpoint(&openai_base(&provider.url))?;
            get_json(&ep, "/models")?
                .get("data")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(|m| {
                            Some(AiModel {
                                name: str_of(m, "id")?,
                                size: None,
                                parameter_size: None,
                                family: None,
                            })
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        }
    };
    models.dedup_by(|a, b| a.name == b.name);
    Ok(sorted(AiStatus {
        version: None,
        models,
    }))
}

fn sorted(mut s: AiStatus) -> AiStatus {
    s.models.sort_by_key(|m| m.name.to_lowercase());
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_addresses() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.20.0.5",
            "192.168.1.20",
            "169.254.3.4",
            "100.100.1.1",
            "::1",
            "fd12:3456::1",
            "fe80::1",
            "::ffff:192.168.1.2",
        ] {
            assert!(is_local_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "8.8.8.8",
            "172.32.0.1",
            "100.128.0.1",
            "2606:4700::1111",
            "::ffff:1.1.1.1",
        ] {
            assert!(!is_local_ip(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn scopes_without_network() {
        assert_eq!(host_scope("http://localhost:11434"), HostScope::Loopback);
        assert_eq!(host_scope("http://127.0.0.1:11434"), HostScope::Loopback);
        assert_eq!(host_scope("http://[::1]:11434"), HostScope::Loopback);
        assert_eq!(
            host_scope("http://192.168.1.20:1234/v1"),
            HostScope::Private
        );
        assert_eq!(host_scope("http://gpu-box.lan:11434"), HostScope::Name);
        assert_eq!(host_scope("https://api.example.com/v1"), HostScope::Name);
        assert_eq!(host_scope("http://8.8.8.8"), HostScope::Public);
        assert_eq!(host_scope("ftp://127.0.0.1"), HostScope::Invalid);
        assert_eq!(host_scope("127.0.0.1:11434"), HostScope::Invalid);
        assert_eq!(host_scope(""), HostScope::Invalid);
    }

    #[test]
    fn openai_base_gets_v1_only_without_a_path() {
        assert_eq!(
            openai_base("http://127.0.0.1:1234"),
            "http://127.0.0.1:1234/v1"
        );
        assert_eq!(
            openai_base("http://127.0.0.1:1234/"),
            "http://127.0.0.1:1234/v1"
        );
        assert_eq!(
            openai_base("http://127.0.0.1:8000/v1/"),
            "http://127.0.0.1:8000/v1"
        );
        assert_eq!(
            openai_base("http://127.0.0.1:8080/api/v1"),
            "http://127.0.0.1:8080/api/v1"
        );
    }

    #[test]
    fn public_addresses_are_refused_before_connecting() {
        let e = endpoint("http://8.8.8.8:11434").err().unwrap();
        assert!(matches!(e, Error::HostNotLocal(_)), "{e}");
        assert_eq!(e.code(), "host_not_local");
    }

    #[test]
    fn connections_are_pinned_to_the_checked_addresses() {
        use ureq::unversioned::resolver::Resolver;
        let ep = endpoint("https://dev.localhost:8443/").unwrap();
        assert_eq!(ep.base, "https://dev.localhost:8443");
        assert_eq!(ep.addrs, [SocketAddr::from(([127, 0, 0, 1], 8443))]);
        let ep = endpoint("http://[::1]:8080/v1").unwrap();
        assert_eq!(ep.base, "http://[::1]:8080/v1");
        // Whatever the URL names, the resolver only ever returns the checked addresses.
        let pinned = PinnedResolver(ep.addrs.clone());
        let got = pinned
            .resolve(
                &"http://example.com/".parse().unwrap(),
                &ureq::config::Config::default(),
                ureq::unversioned::transport::NextTimeout::default(),
            )
            .unwrap();
        assert_eq!(got.iter().copied().collect::<Vec<_>>(), ep.addrs);
        // A public address slipped into the list is never handed out.
        let public = PinnedResolver(vec![SocketAddr::from(([8, 8, 8, 8], 80))]);
        assert!(public
            .resolve(
                &"http://example.com/".parse().unwrap(),
                &ureq::config::Config::default(),
                ureq::unversioned::transport::NextTimeout::default(),
            )
            .is_err());
    }
}
