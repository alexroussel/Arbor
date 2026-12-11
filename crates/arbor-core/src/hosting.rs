//! Hosting providers (GitHub, GitLab, Bitbucket, Azure DevOps, Gitea/Forgejo): connected
//! accounts, sign-in through the OAuth device flow or a personal access token, and the
//! authenticated HTTP client later features use.
//!
//! Account metadata (provider, host, login, name, avatar) is kept in the local database.
//! Tokens are only ever written to the OS keyring, through [`Secrets`].

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::store::Store;

use crate::{Error, Result, APP_NAME};
/// The HTTP client type returned by [`http_agent`].
pub use ureq::Agent as HttpAgent;

/// Client ID of Arbor's OAuth application on github.com (device flow enabled, tokens that
/// do not expire, no client secret).
const GITHUB_CLIENT_ID: &str = "Ov23lieQhKAiqbbXFJDr";

/// A hosting service Arbor can connect to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Github,
    Gitlab,
    Bitbucket,
    AzureDevops,
    Gitea,
    /// Jira Cloud: an issue tracker, no repositories.
    Jira,
}

impl ProviderKind {
    pub const ALL: [ProviderKind; 6] = [
        ProviderKind::Github,
        ProviderKind::Gitlab,
        ProviderKind::Bitbucket,
        ProviderKind::AzureDevops,
        ProviderKind::Gitea,
        ProviderKind::Jira,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ProviderKind::Github => "github",
            ProviderKind::Gitlab => "gitlab",
            ProviderKind::Bitbucket => "bitbucket",
            ProviderKind::AzureDevops => "azureDevops",
            ProviderKind::Gitea => "gitea",
            ProviderKind::Jira => "jira",
        }
    }

    fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.as_str() == s)
    }

    /// The public instance, or `None` when every instance is self-hosted (Gitea, Forgejo).
    pub fn default_host(self) -> Option<&'static str> {
        match self {
            ProviderKind::Github => Some("https://github.com"),
            ProviderKind::Gitlab => Some("https://gitlab.com"),
            ProviderKind::Bitbucket => Some("https://bitbucket.org"),
            ProviderKind::AzureDevops => Some("https://dev.azure.com"),
            ProviderKind::Gitea | ProviderKind::Jira => None,
        }
    }

    /// Whether another host than the default one can be used (Enterprise, self-managed).
    pub fn self_hosted(self) -> bool {
        matches!(
            self,
            ProviderKind::Github | ProviderKind::Gitlab | ProviderKind::Gitea | ProviderKind::Jira
        )
    }

    /// Whether the provider hosts Git repositories (Jira only tracks issues).
    pub fn hosts_code(self) -> bool {
        self != ProviderKind::Jira
    }

    /// Base URL of the REST API for `host`.
    pub fn api_base(self, host: &str) -> String {
        match self {
            ProviderKind::Github if host == "https://github.com" => "https://api.github.com".into(),
            ProviderKind::Github => format!("{host}/api/v3"),
            ProviderKind::Gitlab => format!("{host}/api/v4"),
            ProviderKind::Bitbucket => "https://api.bitbucket.org/2.0".into(),
            ProviderKind::AzureDevops if host == "https://dev.azure.com" => {
                "https://app.vssps.visualstudio.com/_apis".into()
            }
            ProviderKind::AzureDevops => format!("{host}/_apis"),
            ProviderKind::Gitea => format!("{host}/api/v1"),
            ProviderKind::Jira => format!("{host}/rest/api/3"),
        }
    }

    /// Device authorization and token endpoints (RFC 8628), for providers that offer it.
    fn device_endpoints(self, host: &str) -> Option<(String, String)> {
        match self {
            ProviderKind::Github => Some((
                format!("{host}/login/device/code"),
                format!("{host}/login/oauth/access_token"),
            )),
            ProviderKind::Gitlab => Some((
                format!("{host}/oauth/authorize_device"),
                format!("{host}/oauth/token"),
            )),
            _ => None,
        }
    }

    /// Whether the provider supports the device flow at all.
    pub fn supports_device_flow(self) -> bool {
        matches!(self, ProviderKind::Github | ProviderKind::Gitlab)
    }

    /// OAuth scopes requested by the device flow.
    fn scopes(self) -> &'static str {
        match self {
            ProviderKind::Github => "repo read:org read:user user:email admin:public_key",
            ProviderKind::Gitlab => "api read_user",
            _ => "",
        }
    }

    /// OAuth application shipped with the build for the public instance, if any. It is a
    /// public client id: the device flow needs no client secret. A build may replace
    /// Arbor's own application with `ARBOR_GITHUB_CLIENT_ID` / `ARBOR_GITLAB_CLIENT_ID`.
    pub fn builtin_client_id(self, host: &str) -> Option<&'static str> {
        let id = match self {
            ProviderKind::Github if host == "https://github.com" => {
                Some(option_env!("ARBOR_GITHUB_CLIENT_ID").unwrap_or(GITHUB_CLIENT_ID))
            }
            ProviderKind::Gitlab if host == "https://gitlab.com" => {
                option_env!("ARBOR_GITLAB_CLIENT_ID")
            }
            _ => None,
        };
        id.filter(|s| !s.is_empty())
    }

    /// Whether signing in with a token also needs a user name (Basic authentication).
    pub fn token_needs_login(self) -> bool {
        matches!(self, ProviderKind::Bitbucket | ProviderKind::Jira)
    }

    /// Page where the user creates a personal access token, with the scopes Arbor needs.
    pub fn token_url(self, host: &str) -> String {
        match self {
            ProviderKind::Github => format!(
                "{host}/settings/tokens/new?description={APP_NAME}&scopes=repo,read:org,read:user,user:email,admin:public_key"
            ),
            ProviderKind::Gitlab => format!(
                "{host}/-/user_settings/personal_access_tokens?name={APP_NAME}&scopes=api,read_user"
            ),
            ProviderKind::Bitbucket | ProviderKind::Jira => {
                "https://id.atlassian.com/manage-profile/security/api-tokens".into()
            }
            ProviderKind::AzureDevops => {
                "https://dev.azure.com/_usersSettings/tokens".into()
            }
            ProviderKind::Gitea => format!("{host}/user/settings/applications"),
        }
    }
}

/// A connected account. The token is not part of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: u32,
    pub kind: ProviderKind,
    /// Web address of the instance, e.g. `https://github.com`, without a trailing slash.
    pub host: String,
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

/// What the keyring holds for an account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Credential {
    pub token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// Unix time in seconds after which `token` must be refreshed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

/// Where tokens are kept.
pub trait Secrets: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>>;
    fn set(&self, key: &str, value: &str) -> Result<()>;
    fn delete(&self, key: &str) -> Result<()>;
}

/// The OS keyring (Windows Credential Manager, macOS Keychain, Secret Service).
#[derive(Debug, Default)]
pub struct Keyring;

fn keyring_error(e: keyring::Error) -> Error {
    Error::Storage(format!("keyring: {e}"))
}

impl Secrets for Keyring {
    fn get(&self, key: &str) -> Result<Option<String>> {
        let entry = keyring::Entry::new(APP_NAME, key).map_err(keyring_error)?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keyring_error(e)),
        }
    }
    fn set(&self, key: &str, value: &str) -> Result<()> {
        keyring::Entry::new(APP_NAME, key)
            .and_then(|e| e.set_password(value))
            .map_err(keyring_error)
    }
    fn delete(&self, key: &str) -> Result<()> {
        let entry = keyring::Entry::new(APP_NAME, key).map_err(keyring_error)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keyring_error(e)),
        }
    }
}

/// In-memory secrets, for tests and the browser mock.
#[derive(Debug, Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

impl MemorySecrets {
    pub fn len(&self) -> usize {
        self.0.lock().expect("secrets poisoned").len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Secrets for MemorySecrets {
    fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(self.0.lock().expect("secrets poisoned").get(key).cloned())
    }
    fn set(&self, key: &str, value: &str) -> Result<()> {
        self.0
            .lock()
            .expect("secrets poisoned")
            .insert(key.into(), value.into());
        Ok(())
    }
    fn delete(&self, key: &str) -> Result<()> {
        self.0.lock().expect("secrets poisoned").remove(key);
        Ok(())
    }
}

fn secret_key(kind: ProviderKind, host: &str, login: &str) -> String {
    format!("{}:{host}:{login}", kind.as_str())
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

/// Checks and normalizes an instance address: `https://` (plain `http://` only for the
/// loopback interface), no query, fragment or credentials, no trailing slash.
pub fn normalize_host(kind: ProviderKind, host: Option<&str>) -> Result<String> {
    let host = match host.map(str::trim).filter(|h| !h.is_empty()) {
        Some(h) if kind.self_hosted() => h,
        _ => kind.default_host().ok_or_else(|| {
            Error::InvalidInput("this provider needs the address of its server".into())
        })?,
    };
    let host = host.trim_end_matches('/');
    let bad = |why: &str| Error::InvalidInput(format!("invalid server address: {why}"));
    let rest = if let Some(rest) = host.strip_prefix("https://") {
        rest
    } else if let Some(rest) = host.strip_prefix("http://") {
        let authority = rest.split('/').next().unwrap_or_default();
        let name = authority.rsplit_once(':').map_or(authority, |(n, _)| n);
        if !matches!(name, "127.0.0.1" | "localhost" | "[::1]") {
            return Err(bad("use https://"));
        }
        rest
    } else {
        return Err(bad("use https://"));
    };
    let authority = rest.split('/').next().unwrap_or_default();
    if authority.is_empty()
        || authority.contains('@')
        || rest.contains(['?', '#', '\\'])
        || rest.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(bad("expected https://host[/path]"));
    }
    // A Jira site is its origin: a pasted board or issue address keeps only that.
    if kind == ProviderKind::Jira {
        return Ok(host[..host.len() - rest.len() + authority.len()].to_string());
    }
    Ok(host.to_string())
}

/// HTTP client for provider APIs: system TLS roots, timeouts, no redirects to other hosts
/// with credentials (ureq drops `Authorization` on cross-origin redirects).
pub fn http_agent() -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .http_status_as_error(false)
        .user_agent(format!("{APP_NAME}/{}", env!("CARGO_PKG_VERSION")))
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

fn http_error(e: ureq::Error) -> Error {
    Error::Http(e.to_string())
}

fn read_json(resp: &mut ureq::http::Response<ureq::Body>) -> Result<Value> {
    let text = resp
        .body_mut()
        .with_config()
        .limit(4 * 1024 * 1024)
        .read_to_string()
        .map_err(http_error)?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| Error::Http(format!("unexpected answer: {e}")))
}

fn str_at(v: &Value, pointer: &str) -> Option<String> {
    v.pointer(pointer)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// `Authorization` header value for a token.
pub fn auth_header(kind: ProviderKind, login: &str, token: &str) -> String {
    let basic = |user: &str| {
        let raw = format!("{user}:{token}");
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(raw)
        )
    };
    match kind {
        ProviderKind::Github | ProviderKind::Gitlab => format!("Bearer {token}"),
        ProviderKind::Gitea => format!("token {token}"),
        ProviderKind::Bitbucket | ProviderKind::Jira => basic(login),
        ProviderKind::AzureDevops => basic(""),
    }
}

/// The profile behind a token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserInfo {
    pub login: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
}

/// Asks the provider who owns `token`. `login` is the user name for Basic authentication.
pub fn fetch_user(
    agent: &ureq::Agent,
    kind: ProviderKind,
    host: &str,
    login: &str,
    token: &str,
) -> Result<UserInfo> {
    let path = match kind {
        ProviderKind::AzureDevops => "/profile/profiles/me?api-version=7.1",
        ProviderKind::Jira => "/myself",
        _ => "/user",
    };
    let url = format!("{}{path}", kind.api_base(host));
    let mut resp = agent
        .get(&url)
        .header("Authorization", &auth_header(kind, login, token))
        .header("Accept", "application/json")
        .call()
        .map_err(http_error)?;
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(Error::AuthFailed("the provider refused this token".into()));
    }
    if !(200..300).contains(&status) {
        return Err(Error::Http(format!("{url} answered {status}")));
    }
    let v = read_json(&mut resp)?;
    let (user, name, avatar) = match kind {
        ProviderKind::Github => (
            str_at(&v, "/login"),
            str_at(&v, "/name"),
            str_at(&v, "/avatar_url"),
        ),
        ProviderKind::Gitlab => (
            str_at(&v, "/username"),
            str_at(&v, "/name"),
            str_at(&v, "/avatar_url"),
        ),
        ProviderKind::Bitbucket => (
            str_at(&v, "/username").or_else(|| Some(login.to_string()).filter(|l| !l.is_empty())),
            str_at(&v, "/display_name"),
            str_at(&v, "/links/avatar/href"),
        ),
        ProviderKind::AzureDevops => (
            str_at(&v, "/emailAddress").or_else(|| str_at(&v, "/id")),
            str_at(&v, "/displayName"),
            None,
        ),
        ProviderKind::Gitea => (
            str_at(&v, "/login"),
            str_at(&v, "/full_name"),
            str_at(&v, "/avatar_url"),
        ),
        // The e-mail address signs in; Jira may hide it from the profile.
        ProviderKind::Jira => (
            Some(login.to_string()).filter(|l| !l.is_empty()),
            str_at(&v, "/displayName"),
            str_at(&v, "/avatarUrls/48x48"),
        ),
    };
    let login = user.ok_or_else(|| Error::Http("the provider did not say who you are".into()))?;
    Ok(UserInfo {
        login,
        name,
        avatar_url: avatar.filter(|a| a.starts_with("https://") || a.starts_with("http://")),
    })
}

/// What the user must do to finish a device-flow sign-in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceAuthorization {
    /// Secret code the app polls with; never shown.
    pub device_code: String,
    /// Short code the user types on the provider's page.
    pub user_code: String,
    pub verification_uri: String,
    /// Seconds between two polls.
    pub interval: u64,
    /// Seconds before the codes expire.
    pub expires_in: u64,
}

/// Starts the OAuth device flow (RFC 8628).
pub fn start_device_flow(
    agent: &ureq::Agent,
    kind: ProviderKind,
    host: &str,
    client_id: &str,
) -> Result<DeviceAuthorization> {
    let (code_url, _) = kind
        .device_endpoints(host)
        .ok_or_else(|| Error::InvalidInput("this provider has no browser sign-in".into()))?;
    let mut resp = agent
        .post(&code_url)
        .header("Accept", "application/json")
        .send_form([("client_id", client_id), ("scope", kind.scopes())])
        .map_err(http_error)?;
    let status = resp.status().as_u16();
    let v = read_json(&mut resp)?;
    let field = |k: &str| str_at(&v, &format!("/{k}"));
    match (
        field("device_code"),
        field("user_code"),
        field("verification_uri"),
    ) {
        (Some(device_code), Some(user_code), Some(uri)) if (200..300).contains(&status) => {
            if !uri.starts_with("https://") && !uri.starts_with("http://") {
                return Err(Error::Http("unexpected verification address".into()));
            }
            Ok(DeviceAuthorization {
                device_code,
                user_code,
                verification_uri: uri,
                interval: v["interval"].as_u64().unwrap_or(5).clamp(1, 60),
                expires_in: v["expires_in"].as_u64().unwrap_or(900),
            })
        }
        _ => Err(Error::Http(format!(
            "browser sign-in could not start ({status}): {}",
            field("error_description")
                .or_else(|| field("error"))
                .unwrap_or_default()
        ))),
    }
}

/// One poll of the device flow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DevicePoll {
    /// The user has not finished yet.
    Pending,
    /// Polling too fast: wait `interval` more seconds.
    SlowDown,
    Granted(Credential),
    Expired,
    Denied,
}

fn credential_from(v: &Value) -> Option<Credential> {
    let token = str_at(v, "/access_token")?;
    Some(Credential {
        token,
        refresh_token: str_at(v, "/refresh_token"),
        expires_at: v["expires_in"].as_i64().map(|s| now_secs() + s - 60),
    })
}

pub fn poll_device_flow(
    agent: &ureq::Agent,
    kind: ProviderKind,
    host: &str,
    client_id: &str,
    device_code: &str,
) -> Result<DevicePoll> {
    let (_, token_url) = kind
        .device_endpoints(host)
        .ok_or_else(|| Error::InvalidInput("this provider has no browser sign-in".into()))?;
    let mut resp = agent
        .post(&token_url)
        .header("Accept", "application/json")
        .send_form([
            ("client_id", client_id),
            ("device_code", device_code),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ])
        .map_err(http_error)?;
    let v = read_json(&mut resp)?;
    if let Some(c) = credential_from(&v) {
        return Ok(DevicePoll::Granted(c));
    }
    Ok(match str_at(&v, "/error").as_deref() {
        Some("authorization_pending") => DevicePoll::Pending,
        Some("slow_down") => DevicePoll::SlowDown,
        Some("expired_token") => DevicePoll::Expired,
        Some("access_denied") => DevicePoll::Denied,
        other => {
            return Err(Error::Http(format!(
                "browser sign-in failed: {}",
                str_at(&v, "/error_description")
                    .or(other.map(str::to_string))
                    .unwrap_or_default()
            )))
        }
    })
}

fn account_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Option<Account>> {
    let kind: String = r.get(1)?;
    let Some(kind) = ProviderKind::parse(&kind) else {
        return Ok(None);
    };
    Ok(Some(Account {
        id: r.get(0)?,
        kind,
        host: r.get(2)?,
        login: r.get(3)?,
        name: r.get(4)?,
        avatar_url: r.get(5)?,
    }))
}

const ACCOUNT_COLUMNS: &str = "id, kind, host, login, name, avatar_url";

/// Connected accounts, by provider then login.
pub fn list_accounts(store: &Store) -> Result<Vec<Account>> {
    let mut stmt = store.conn.prepare(&format!(
        "SELECT {ACCOUNT_COLUMNS} FROM accounts ORDER BY kind, host, login"
    ))?;
    let rows = stmt.query_map([], account_from_row)?;
    Ok(rows.filter_map(|r| r.ok().flatten()).collect())
}

pub fn account(store: &Store, id: u32) -> Result<Option<Account>> {
    Ok(store
        .conn
        .query_row(
            &format!("SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE id = ?1"),
            params![id],
            account_from_row,
        )
        .optional()?
        .flatten())
}

fn client_id_of(store: &Store, id: u32) -> Result<Option<String>> {
    Ok(store
        .conn
        .query_row(
            "SELECT client_id FROM accounts WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
}

/// Saves the account and its credential (the credential goes to `secrets` only).
pub fn save_account(
    store: &Store,
    secrets: &dyn Secrets,
    kind: ProviderKind,
    host: &str,
    user: UserInfo,
    credential: &Credential,
    client_id: Option<&str>,
) -> Result<Account> {
    let value = serde_json::to_string(credential).map_err(|e| Error::Storage(e.to_string()))?;
    secrets.set(&secret_key(kind, host, &user.login), &value)?;
    store.conn.execute(
        "INSERT INTO accounts (kind, host, login, name, avatar_url, client_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (kind, host, login) DO UPDATE SET
            name = excluded.name, avatar_url = excluded.avatar_url, client_id = excluded.client_id",
        params![
            kind.as_str(),
            host,
            user.login,
            user.name,
            user.avatar_url,
            client_id
        ],
    )?;
    let id: u32 = store.conn.query_row(
        "SELECT id FROM accounts WHERE kind = ?1 AND host = ?2 AND login = ?3",
        params![kind.as_str(), host, user.login],
        |r| r.get(0),
    )?;
    account(store, id)?.ok_or_else(|| Error::Storage("account not saved".into()))
}

/// A token checked with its provider, ready for [`save_account`].
#[derive(Debug, Clone)]
pub struct VerifiedToken {
    pub host: String,
    pub user: UserInfo,
    pub credential: Credential,
}

/// Checks a personal access token with the provider (network only, no storage).
pub fn verify_token(
    agent: &ureq::Agent,
    kind: ProviderKind,
    host: Option<&str>,
    login: Option<&str>,
    token: &str,
) -> Result<VerifiedToken> {
    let host = normalize_host(kind, host)?;
    let token = token.trim();
    if token.is_empty() || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(Error::InvalidInput(
            "the token is empty or malformed".into(),
        ));
    }
    let login = login.map(str::trim).unwrap_or_default();
    if kind.token_needs_login() && login.is_empty() {
        return Err(Error::InvalidInput(
            "this provider needs your user name with the token".into(),
        ));
    }
    let mut user = fetch_user(agent, kind, &host, login, token)?;
    if kind.token_needs_login() {
        // Basic authentication keeps using the name the user typed.
        user.login = login.to_string();
    }
    Ok(VerifiedToken {
        host,
        user,
        credential: Credential {
            token: token.to_string(),
            refresh_token: None,
            expires_at: None,
        },
    })
}

/// Connects an account with a personal access token, after checking it with the provider.
pub fn sign_in_with_token(
    store: &Store,
    secrets: &dyn Secrets,
    agent: &ureq::Agent,
    kind: ProviderKind,
    host: Option<&str>,
    login: Option<&str>,
    token: &str,
) -> Result<Account> {
    let v = verify_token(agent, kind, host, login, token)?;
    save_account(store, secrets, kind, &v.host, v.user, &v.credential, None)
}

/// Finishes a device-flow sign-in with the credential it granted.
pub fn complete_device_sign_in(
    store: &Store,
    secrets: &dyn Secrets,
    agent: &ureq::Agent,
    kind: ProviderKind,
    host: &str,
    client_id: &str,
    credential: &Credential,
) -> Result<Account> {
    let user = fetch_user(agent, kind, host, "", &credential.token)?;
    save_account(
        store,
        secrets,
        kind,
        host,
        user,
        credential,
        Some(client_id),
    )
}

/// Disconnects an account: forgets its token, then the account.
pub fn sign_out(store: &Store, secrets: &dyn Secrets, id: u32) -> Result<()> {
    if let Some(a) = account(store, id)? {
        secrets.delete(&secret_key(a.kind, &a.host, &a.login))?;
    }
    store
        .conn
        .execute("DELETE FROM accounts WHERE id = ?1", params![id])?;
    Ok(())
}

/// A usable token for the account, refreshed first when it expired (GitLab OAuth tokens
/// last two hours).
pub fn token(store: &Store, secrets: &dyn Secrets, agent: &ureq::Agent, id: u32) -> Result<String> {
    let a = account(store, id)?.ok_or_else(|| Error::InvalidInput("unknown account".into()))?;
    let key = secret_key(a.kind, &a.host, &a.login);
    let raw = secrets.get(&key)?.ok_or_else(|| {
        Error::AuthFailed("no token saved for this account: sign in again".into())
    })?;
    let credential: Credential =
        serde_json::from_str(&raw).map_err(|e| Error::Storage(e.to_string()))?;
    let expired = credential.expires_at.is_some_and(|t| t <= now_secs());
    let (Some(refresh), true) = (&credential.refresh_token, expired) else {
        return Ok(credential.token);
    };
    let client_id = client_id_of(store, id)?
        .ok_or_else(|| Error::AuthFailed("the session expired: sign in again".into()))?;
    let (_, token_url) = a
        .kind
        .device_endpoints(&a.host)
        .ok_or_else(|| Error::AuthFailed("the session expired: sign in again".into()))?;
    let mut resp = agent
        .post(&token_url)
        .header("Accept", "application/json")
        .send_form([
            ("client_id", client_id.as_str()),
            ("refresh_token", refresh.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .map_err(http_error)?;
    let v = read_json(&mut resp)?;
    let mut fresh = credential_from(&v)
        .ok_or_else(|| Error::AuthFailed("the session expired: sign in again".into()))?;
    if fresh.refresh_token.is_none() {
        fresh.refresh_token = credential.refresh_token.clone();
    }
    let value = serde_json::to_string(&fresh).map_err(|e| Error::Storage(e.to_string()))?;
    secrets.set(&key, &value)?;
    Ok(fresh.token)
}

/// A repository the account can reach on its provider.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RemoteRepo {
    /// `owner/name` (`workspace/slug` on Bitbucket, `group/…/project` on GitLab).
    pub full_name: String,
    pub description: Option<String>,
    pub private: bool,
    pub fork: bool,
    pub clone_https: String,
    pub clone_ssh: Option<String>,
    /// RFC 3339 time of the last activity, when the provider gives it.
    pub updated_at: Option<String>,
}

/// Most repositories fetched for one account (pages of 100).
const MAX_REPOS: usize = 1000;

pub(crate) fn get_json(agent: &ureq::Agent, a: &Account, token: &str, url: &str) -> Result<Value> {
    let mut resp = agent
        .get(url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .call()
        .map_err(http_error)?;
    check_status(resp.status().as_u16(), url)?;
    read_json(&mut resp)
}

fn check_status(status: u16, url: &str) -> Result<()> {
    match status {
        200..=299 => Ok(()),
        401 | 403 => Err(Error::AuthFailed(
            "the provider refused this account's token: sign in again".into(),
        )),
        _ => Err(Error::Http(format!("{url} answered {status}"))),
    }
}

fn repo_from(kind: ProviderKind, v: &Value) -> Option<RemoteRepo> {
    let bool_at = |p: &str| v.pointer(p).and_then(Value::as_bool).unwrap_or(false);
    let repo = match kind {
        ProviderKind::Github | ProviderKind::Gitea => RemoteRepo {
            full_name: str_at(v, "/full_name")?,
            description: str_at(v, "/description"),
            private: bool_at("/private"),
            fork: bool_at("/fork"),
            clone_https: str_at(v, "/clone_url")?,
            clone_ssh: str_at(v, "/ssh_url"),
            updated_at: str_at(v, "/pushed_at").or_else(|| str_at(v, "/updated_at")),
        },
        ProviderKind::Gitlab => RemoteRepo {
            full_name: str_at(v, "/path_with_namespace")?,
            description: str_at(v, "/description"),
            private: str_at(v, "/visibility").is_some_and(|s| s != "public"),
            fork: v
                .pointer("/forked_from_project")
                .is_some_and(|f| !f.is_null()),
            clone_https: str_at(v, "/http_url_to_repo")?,
            clone_ssh: str_at(v, "/ssh_url_to_repo"),
            updated_at: str_at(v, "/last_activity_at"),
        },
        ProviderKind::Bitbucket => {
            let clone = v.pointer("/links/clone").and_then(Value::as_array);
            let link = |name: &str| {
                clone?
                    .iter()
                    .find(|l| l.get("name").and_then(Value::as_str) == Some(name))
                    .and_then(|l| str_at(l, "/href"))
            };
            RemoteRepo {
                full_name: str_at(v, "/full_name")?,
                description: str_at(v, "/description"),
                private: bool_at("/is_private"),
                fork: v.pointer("/parent").is_some_and(|p| !p.is_null()),
                // Drop the `user@` Bitbucket puts in front of the host.
                clone_https: link("https").map(|u| match (u.find("://"), u.find('@')) {
                    (Some(s), Some(at)) if at > s => format!("{}{}", &u[..s + 3], &u[at + 1..]),
                    _ => u,
                })?,
                clone_ssh: link("ssh"),
                updated_at: str_at(v, "/updated_on"),
            }
        }
        ProviderKind::AzureDevops | ProviderKind::Jira => return None,
    };
    // Only clone over the protocols Arbor expects from a provider.
    let https_ok =
        repo.clone_https.starts_with("https://") || repo.clone_https.starts_with("http://");
    https_ok.then_some(repo)
}

/// Repositories the account owns or belongs to, most recently active first.
pub fn list_repos(agent: &ureq::Agent, a: &Account, token: &str) -> Result<Vec<RemoteRepo>> {
    if !a.kind.hosts_code() {
        return Err(Error::InvalidInput(
            "this account tracks issues and has no repositories".into(),
        ));
    }
    let base = a.kind.api_base(&a.host);
    let mut repos = Vec::new();
    match a.kind {
        ProviderKind::AzureDevops => repos = azure_repos(agent, a, token, &base)?,
        ProviderKind::Bitbucket => {
            let mut next = Some(format!(
                "{base}/repositories?role=member&pagelen=100&sort=-updated_on"
            ));
            while let Some(url) = next.take() {
                if !url.starts_with(&base) {
                    break; // never send the token to another host
                }
                let v = get_json(agent, a, token, &url)?;
                let page = v
                    .get("values")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                repos.extend(page.iter().filter_map(|r| repo_from(a.kind, r)));
                next = str_at(&v, "/next").filter(|_| repos.len() < MAX_REPOS);
            }
        }
        _ => {
            for page in 1.. {
                let url = match a.kind {
                    ProviderKind::Github => format!(
                        "{base}/user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member&page={page}"
                    ),
                    ProviderKind::Gitlab => format!(
                        "{base}/projects?membership=true&simple=true&per_page=100&order_by=last_activity_at&page={page}"
                    ),
                    _ => format!("{base}/user/repos?limit=50&page={page}"),
                };
                let v = get_json(agent, a, token, &url)?;
                let items = v.as_array().cloned().unwrap_or_default();
                let size = if a.kind == ProviderKind::Gitea {
                    50
                } else {
                    100
                };
                let full = items.len() >= size;
                repos.extend(items.iter().filter_map(|r| repo_from(a.kind, r)));
                if !full || repos.len() >= MAX_REPOS {
                    break;
                }
            }
        }
    }
    repos.truncate(MAX_REPOS);
    if a.kind == ProviderKind::Gitea {
        repos.sort_by(|x, y| y.updated_at.cmp(&x.updated_at));
    }
    Ok(repos)
}

fn azure_repo(org: &str, v: &Value) -> Option<RemoteRepo> {
    if v.get("isDisabled").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let project = str_at(v, "/project/name")?;
    let name = str_at(v, "/name")?;
    let https = str_at(v, "/remoteUrl")?;
    // `https://org@dev.azure.com/…`: drop the user name.
    let https = match (https.find("://"), https.find('@')) {
        (Some(s), Some(at)) if at > s => format!("{}{}", &https[..s + 3], &https[at + 1..]),
        _ => https,
    };
    if !https.starts_with("https://") && !https.starts_with("http://") {
        return None;
    }
    Some(RemoteRepo {
        full_name: format!("{org}/{project}/{name}"),
        description: None,
        private: str_at(v, "/project/visibility").is_none_or(|s| s != "public"),
        fork: v.get("isFork").and_then(Value::as_bool).unwrap_or(false),
        clone_https: https,
        clone_ssh: str_at(v, "/sshUrl"),
        updated_at: str_at(v, "/project/lastUpdateTime"),
    })
}

/// Azure DevOps: the organizations the user belongs to, then each one's repositories.
fn azure_repos(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    base: &str,
) -> Result<Vec<RemoteRepo>> {
    let me = get_json(
        agent,
        a,
        token,
        &format!("{base}/profile/profiles/me?api-version=7.1"),
    )?;
    let id = str_at(&me, "/id")
        .ok_or_else(|| Error::Http("the provider did not say who you are".into()))?;
    let orgs = get_json(
        agent,
        a,
        token,
        &format!("{base}/accounts?memberId={id}&api-version=7.1"),
    )?;
    let names: Vec<String> = orgs
        .get("value")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|o| str_at(o, "/accountName"))
        .filter(|n| {
            n.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
        .collect();
    let mut repos = Vec::new();
    for org in names {
        let url = format!("{}/{org}/_apis/git/repositories?api-version=7.1", a.host);
        let v = get_json(agent, a, token, &url)?;
        let items = v
            .get("value")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        repos.extend(items.iter().filter_map(|r| azure_repo(&org, r)));
        if repos.len() >= MAX_REPOS {
            break;
        }
    }
    repos.sort_by(|x, y| {
        y.updated_at
            .cmp(&x.updated_at)
            .then(x.full_name.cmp(&y.full_name))
    });
    Ok(repos)
}

/// Checks an OpenSSH public key line (`type base64 [comment]`).
pub fn check_public_key(text: &str) -> Result<String> {
    let key = text.trim();
    let bad = || Error::InvalidInput("this is not an SSH public key".into());
    if key.len() > 16 * 1024 || key.lines().count() != 1 || key.contains("PRIVATE KEY") {
        return Err(bad());
    }
    let mut parts = key.split_whitespace();
    let kind = parts.next().ok_or_else(bad)?;
    let body = parts.next().ok_or_else(bad)?;
    let known = kind.starts_with("ssh-") || kind.starts_with("ecdsa-") || kind.starts_with("sk-");
    if !known
        || base64::engine::general_purpose::STANDARD
            .decode(body)
            .is_err()
    {
        return Err(bad());
    }
    Ok(key.to_string())
}

/// Adds an SSH public key to the account, so it can clone and push over SSH.
pub fn add_ssh_key(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    title: &str,
    public_key: &str,
) -> Result<()> {
    let key = check_public_key(public_key)?;
    let title = title.trim();
    if title.is_empty() || title.len() > 200 || title.chars().any(char::is_control) {
        return Err(Error::InvalidInput("the key needs a short name".into()));
    }
    let base = a.kind.api_base(&a.host);
    let (url, body) = match a.kind {
        ProviderKind::Github | ProviderKind::Gitlab | ProviderKind::Gitea => (
            format!("{base}/user/keys"),
            serde_json::json!({ "title": title, "key": key }),
        ),
        ProviderKind::Bitbucket => (
            format!("{base}/user/ssh-keys"),
            serde_json::json!({ "label": title, "key": key }),
        ),
        ProviderKind::AzureDevops => {
            // Azure DevOps has no public API for SSH keys.
            return Err(Error::InvalidInput(
                "Azure DevOps keys are added on its website".into(),
            ));
        }
        ProviderKind::Jira => {
            return Err(Error::InvalidInput(
                "Jira accounts do not take SSH keys".into(),
            ));
        }
    };
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .send_json(&body)
        .map_err(http_error)?;
    let status = resp.status().as_u16();
    if status == 422 || status == 400 || status == 409 {
        let v = read_json(&mut resp).unwrap_or(Value::Null);
        let text = v.to_string().to_ascii_lowercase();
        if text.contains("already") || text.contains("taken") || text.contains("in use") {
            return Err(Error::InvalidInput(
                "this key is already on an account of this provider".into(),
            ));
        }
        return Err(Error::InvalidInput(format!(
            "the provider refused the key ({status})"
        )));
    }
    check_status(status, &url)
}
