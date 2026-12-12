//! Local AI providers: Ollama or a server with an OpenAI-compatible API. Requests only ever
//! reach loopback or private addresses (ADR-034).

use std::io::{BufRead, BufReader};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::git_exec::CancelToken;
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
fn agent(ep: &Endpoint, global: Option<Duration>, per_read: Option<Duration>) -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let config = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(global)
        .timeout_per_read(per_read)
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
    let mut resp = agent(ep, Some(Duration::from_secs(10)), None)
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

/// Longest streamed line accepted (Ollama and SSE lines are a few hundred bytes).
const MAX_LINE: usize = 1024 * 1024;

/// Posts `body` and calls `on_line` for each non-empty line of the streamed answer
/// (Ollama's NDJSON, or the `data: …` lines of server-sent events). Checks `cancel` between
/// lines; `on_line` may stop early by returning `false`.
fn post_lines(
    ep: &Endpoint,
    path: &str,
    body: &Value,
    per_read: Duration,
    cancel: &CancelToken,
    mut on_line: impl FnMut(&str) -> Result<bool>,
) -> Result<()> {
    let resp = agent(ep, None, Some(per_read))
        .post(format!("{}{path}", ep.base))
        .send_json(body)
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status();
    let mut reader = BufReader::new(resp.into_body().into_reader());
    if !status.is_success() {
        let mut text = String::new();
        let _ = std::io::Read::read_to_string(
            &mut std::io::Read::take(&mut reader, 64 * 1024),
            &mut text,
        );
        return Err(Error::Http(match server_error(&text) {
            Some(msg) => msg,
            None => format!("{path}: HTTP {}", status.as_u16()),
        }));
    }
    let mut line = Vec::new();
    loop {
        if cancel.is_cancelled() {
            return Err(Error::Cancelled);
        }
        line.clear();
        // Bounded read: a server sending an endless line cannot fill the memory.
        let n = std::io::Read::take(&mut reader, MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut line)
            .map_err(|e| Error::Http(e.to_string()))?;
        if n == 0 {
            return Ok(());
        }
        if line.len() > MAX_LINE {
            return Err(Error::Http(format!("{path}: line too long")));
        }
        let text = String::from_utf8_lossy(&line);
        let trimmed = text.trim();
        if !trimmed.is_empty() && !on_line(trimmed)? {
            return Ok(());
        }
    }
}

/// `{"error": "…"}` or `{"error": {"message": "…"}}`, as Ollama and OpenAI-style servers send.
fn server_error(text: &str) -> Option<String> {
    let v: Value = serde_json::from_str(text.trim()).ok()?;
    let e = v.get("error")?;
    e.as_str()
        .map(String::from)
        .or_else(|| str_of(e, "message"))
}

/// One step of a model download.
#[derive(Debug, Clone, PartialEq)]
pub struct PullProgress {
    /// Ollama's status: "pulling manifest", "pulling 6a0746a1ec1a", "verifying sha256 digest"…
    pub status: String,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}

/// Downloads a model into Ollama (the only provider that can). Ollama keeps partial
/// downloads, so a cancelled pull resumes where it stopped.
pub fn pull(
    provider: &AiProvider,
    model: &str,
    cancel: &CancelToken,
    mut on_progress: impl FnMut(PullProgress),
) -> Result<()> {
    if provider.kind != AiProviderKind::Ollama {
        return Err(Error::InvalidInput(
            "only Ollama can download models".into(),
        ));
    }
    let model = model.trim();
    if model.is_empty() || model.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(Error::InvalidInput(format!("not a model name: {model}")));
    }
    let ep = endpoint(&provider.url)?;
    let mut done = false;
    // Checking a large download can stay silent for a while.
    post_lines(
        &ep,
        "/api/pull",
        &serde_json::json!({ "model": model, "stream": true }),
        Duration::from_secs(600),
        cancel,
        |line| {
            let v: Value = serde_json::from_str(line)
                .map_err(|e| Error::Http(format!("/api/pull: invalid JSON: {e}")))?;
            if let Some(msg) = server_error(line) {
                return Err(Error::Http(msg));
            }
            let status = str_of(&v, "status").unwrap_or_default();
            done |= status == "success";
            on_progress(PullProgress {
                status,
                completed: v.get("completed").and_then(Value::as_u64),
                total: v.get("total").and_then(Value::as_u64),
            });
            Ok(true)
        },
    )?;
    if done {
        Ok(())
    } else {
        Err(Error::Http(
            "/api/pull: the download stopped before the end".into(),
        ))
    }
}

/// One message of a chat with the model.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatMessage {
    /// "system", "user" or "assistant".
    pub role: &'static str,
    pub content: String,
}

/// Generation settings shared by every AI feature.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChatOptions {
    /// Longest answer, in tokens.
    pub max_tokens: u32,
    pub temperature: f32,
    /// Context window asked from Ollama (its default is small and silently cuts prompts).
    pub context: u32,
}

/// Streams the model's answer: `on_text` gets each new piece; returns the whole answer.
pub fn chat(
    provider: &AiProvider,
    model: &str,
    messages: &[ChatMessage],
    options: ChatOptions,
    cancel: &CancelToken,
    mut on_text: impl FnMut(&str),
) -> Result<String> {
    if model.trim().is_empty() {
        return Err(Error::InvalidInput("no AI model chosen".into()));
    }
    let messages: Vec<Value> = messages
        .iter()
        .map(|m| serde_json::json!({ "role": m.role, "content": m.content }))
        .collect();
    let mut answer = String::new();
    // Loading a large model from disk can take a few minutes.
    let per_read = Duration::from_secs(300);
    match provider.kind {
        AiProviderKind::Ollama => {
            let ep = endpoint(&provider.url)?;
            post_lines(
                &ep,
                "/api/chat",
                &serde_json::json!({
                    "model": model,
                    "messages": messages,
                    "stream": true,
                    "options": {
                        "num_predict": options.max_tokens,
                        "temperature": options.temperature,
                        "num_ctx": options.context,
                    },
                }),
                per_read,
                cancel,
                |line| {
                    if let Some(msg) = server_error(line) {
                        return Err(Error::Http(msg));
                    }
                    let v: Value = serde_json::from_str(line)
                        .map_err(|e| Error::Http(format!("/api/chat: invalid JSON: {e}")))?;
                    if let Some(text) = v.pointer("/message/content").and_then(Value::as_str) {
                        if !text.is_empty() {
                            answer.push_str(text);
                            on_text(text);
                        }
                    }
                    Ok(v.get("done").and_then(Value::as_bool) != Some(true))
                },
            )?;
        }
        AiProviderKind::OpenAiCompatible => {
            let ep = endpoint(&openai_base(&provider.url))?;
            post_lines(
                &ep,
                "/chat/completions",
                &serde_json::json!({
                    "model": model,
                    "messages": messages,
                    "stream": true,
                    "max_tokens": options.max_tokens,
                    "temperature": options.temperature,
                }),
                per_read,
                cancel,
                |line| {
                    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                        return Ok(true);
                    };
                    if data == "[DONE]" {
                        return Ok(false);
                    }
                    if let Some(msg) = server_error(data) {
                        return Err(Error::Http(msg));
                    }
                    let v: Value = serde_json::from_str(data).map_err(|e| {
                        Error::Http(format!("/chat/completions: invalid JSON: {e}"))
                    })?;
                    if let Some(text) = v
                        .pointer("/choices/0/delta/content")
                        .and_then(Value::as_str)
                    {
                        if !text.is_empty() {
                            answer.push_str(text);
                            on_text(text);
                        }
                    }
                    Ok(true)
                },
            )?;
        }
    }
    Ok(answer)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LatencyResult {
    /// Until the first word of the answer, model loading included.
    pub first_token_ms: f64,
    pub total_ms: f64,
    /// Generation speed once started, when the server tells.
    pub tokens_per_second: Option<f64>,
}

/// Asks the model for a few words and times the answer.
pub fn latency(provider: &AiProvider, model: &str, cancel: &CancelToken) -> Result<LatencyResult> {
    const PROMPT: &str = "Reply with the single word OK.";
    let start = Instant::now();
    let mut first: Option<Duration> = None;
    let mut speed = None;
    let mut mark = |got_text: bool| {
        if got_text && first.is_none() {
            first = Some(start.elapsed());
        }
    };
    // Loading a large model from disk can take a few minutes.
    let per_read = Duration::from_secs(300);
    match provider.kind {
        AiProviderKind::Ollama => {
            let ep = endpoint(&provider.url)?;
            post_lines(
                &ep,
                "/api/generate",
                &serde_json::json!({
                    "model": model,
                    "prompt": PROMPT,
                    "stream": true,
                    "options": { "num_predict": 8, "temperature": 0 },
                }),
                per_read,
                cancel,
                |line| {
                    if let Some(msg) = server_error(line) {
                        return Err(Error::Http(msg));
                    }
                    let v: Value = serde_json::from_str(line)
                        .map_err(|e| Error::Http(format!("/api/generate: invalid JSON: {e}")))?;
                    mark(
                        v.get("response")
                            .and_then(Value::as_str)
                            .is_some_and(|t| !t.is_empty()),
                    );
                    if v.get("done").and_then(Value::as_bool) == Some(true) {
                        let count = v.get("eval_count").and_then(Value::as_f64);
                        let nanos = v.get("eval_duration").and_then(Value::as_f64);
                        if let (Some(c), Some(n)) = (count, nanos) {
                            if c > 0.0 && n > 0.0 {
                                speed = Some(c / (n / 1e9));
                            }
                        }
                        return Ok(false);
                    }
                    Ok(true)
                },
            )?;
        }
        AiProviderKind::OpenAiCompatible => {
            let ep = endpoint(&openai_base(&provider.url))?;
            post_lines(
                &ep,
                "/chat/completions",
                &serde_json::json!({
                    "model": model,
                    "messages": [{ "role": "user", "content": PROMPT }],
                    "stream": true,
                    "max_tokens": 8,
                    "temperature": 0,
                }),
                per_read,
                cancel,
                |line| {
                    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                        return Ok(true);
                    };
                    if data == "[DONE]" {
                        return Ok(false);
                    }
                    if let Some(msg) = server_error(data) {
                        return Err(Error::Http(msg));
                    }
                    let v: Value = serde_json::from_str(data).map_err(|e| {
                        Error::Http(format!("/chat/completions: invalid JSON: {e}"))
                    })?;
                    let text = v
                        .pointer("/choices/0/delta/content")
                        .and_then(Value::as_str)
                        .is_some_and(|t| !t.is_empty());
                    mark(text);
                    Ok(true)
                },
            )?;
        }
    }
    let total = start.elapsed();
    let first = first.unwrap_or(total);
    Ok(LatencyResult {
        first_token_ms: first.as_secs_f64() * 1000.0,
        total_ms: total.as_secs_f64() * 1000.0,
        tokens_per_second: speed,
    })
}

/// Physical memory of this computer, in bytes.
pub fn total_memory() -> Option<u64> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        // SAFETY: MEMORYSTATUSEX is plain data; dwLength is set as the API requires.
        unsafe {
            let mut status: MEMORYSTATUSEX = std::mem::zeroed();
            status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
            (GlobalMemoryStatusEx(&mut status) != 0).then_some(status.ullTotalPhys)
        }
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("sysctl")
            .args(["-n", "hw.memsize"])
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout).trim().parse().ok()
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let info = std::fs::read_to_string("/proc/meminfo").ok()?;
        let kb: u64 = info
            .lines()
            .find_map(|l| l.strip_prefix("MemTotal:"))?
            .trim()
            .trim_end_matches("kB")
            .trim()
            .parse()
            .ok()?;
        Some(kb * 1024)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ModelSuggestion {
    /// Ollama model name, ready for [`pull`].
    pub name: String,
    /// Approximate download size, in bytes.
    pub download: f64,
    /// Memory this computer should have to run it comfortably, in bytes.
    pub min_memory: f64,
    /// Runs comfortably with this computer's memory.
    pub fits: bool,
    /// The one to pick: the largest that fits.
    pub recommended: bool,
}

const GB: f64 = 1e9;
const GIB: f64 = 1024.0 * 1024.0 * 1024.0;

/// Code models of growing size: larger ones write better messages but need more memory.
const CATALOG: &[(&str, f64, f64)] = &[
    ("qwen2.5-coder:1.5b", 1.0 * GB, 4.0 * GIB),
    ("qwen2.5-coder:3b", 1.9 * GB, 8.0 * GIB),
    ("qwen2.5-coder:7b", 4.7 * GB, 16.0 * GIB),
    ("qwen2.5-coder:14b", 9.0 * GB, 32.0 * GIB),
];

/// Models to suggest for this much memory (unknown: assume a common 8 GiB machine).
pub fn suggestions(memory: Option<u64>) -> Vec<ModelSuggestion> {
    // Machines report a little less than their nominal memory (reserved by firmware/GPU).
    let memory = memory.map(|m| m as f64 * 1.06).unwrap_or(8.0 * GIB);
    let best = CATALOG
        .iter()
        .rposition(|(_, _, min)| *min <= memory)
        .unwrap_or(0);
    CATALOG
        .iter()
        .enumerate()
        .map(|(i, (name, download, min))| ModelSuggestion {
            name: (*name).to_string(),
            download: *download,
            min_memory: *min,
            fits: *min <= memory,
            recommended: i == best,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggestions_follow_memory() {
        let pick = |gib: f64| {
            suggestions(Some((gib * GIB) as u64))
                .into_iter()
                .find(|s| s.recommended)
                .unwrap()
                .name
        };
        assert_eq!(pick(4.0), "qwen2.5-coder:1.5b");
        // 16 GB laptops report about 15.7 GiB.
        assert_eq!(pick(15.7), "qwen2.5-coder:7b");
        assert_eq!(pick(8.0), "qwen2.5-coder:3b");
        assert_eq!(pick(64.0), "qwen2.5-coder:14b");
        assert_eq!(pick(2.0), "qwen2.5-coder:1.5b");
        let unknown = suggestions(None);
        assert!(unknown
            .iter()
            .any(|s| s.recommended && s.name == "qwen2.5-coder:3b"));
        assert!(!suggestions(Some((2.0 * GIB) as u64))[0].fits);
    }

    #[test]
    fn memory_is_read() {
        let m = total_memory().expect("total memory");
        assert!(m > 512 * 1024 * 1024, "{m}");
    }

    #[test]
    fn server_errors_are_read() {
        assert_eq!(
            server_error(r#"{"error":"model not found"}"#).as_deref(),
            Some("model not found")
        );
        assert_eq!(
            server_error(r#"{"error":{"message":"bad model","type":"x"}}"#).as_deref(),
            Some("bad model")
        );
        assert_eq!(server_error("not json"), None);
    }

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
