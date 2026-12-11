//! Hosting accounts against a local fake provider: device flow, personal access tokens,
//! token refresh and sign-out. Tokens must only reach the secret store.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use arbor_core::hosting::{
    self, normalize_host, poll_device_flow, start_device_flow, Credential, DevicePoll,
    MemorySecrets, ProviderKind, Secrets,
};
use arbor_core::store::Store;

#[derive(Debug, Clone)]
struct Request {
    method: String,
    url: String,
    auth: Option<String>,
    body: String,
}

type Handler = dyn Fn(&Request) -> (u16, String) + Send + Sync;

/// A fake provider on 127.0.0.1; returns its base address and the requests it saw.
fn server(handler: Arc<Handler>) -> (String, Arc<Mutex<Vec<Request>>>) {
    let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = format!("http://{}", srv.server_addr().to_ip().unwrap());
    let log = Arc::new(Mutex::new(Vec::new()));
    let seen = log.clone();
    std::thread::spawn(move || {
        for mut rq in srv.incoming_requests() {
            let mut body = String::new();
            let _ = rq.as_reader().read_to_string(&mut body);
            let req = Request {
                method: rq.method().to_string(),
                url: rq.url().to_string(),
                auth: rq
                    .headers()
                    .iter()
                    .find(|h| h.field.equiv("Authorization"))
                    .map(|h| h.value.to_string()),
                body,
            };
            let (status, text) = handler(&req);
            seen.lock().unwrap().push(req);
            let header = tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap();
            let _ = rq.respond(
                tiny_http::Response::from_string(text)
                    .with_status_code(status)
                    .with_header(header),
            );
        }
    });
    (addr, log)
}

fn user_json() -> String {
    r#"{"login":"octo","name":"Octo Cat","avatar_url":"https://avatars.example/octo.png"}"#.into()
}

#[test]
fn hosts_are_normalized_and_checked() {
    let gh = ProviderKind::Github;
    assert_eq!(normalize_host(gh, None).unwrap(), "https://github.com");
    assert_eq!(
        normalize_host(gh, Some(" https://ghe.corp/ ")).unwrap(),
        "https://ghe.corp"
    );
    assert_eq!(
        normalize_host(gh, Some("http://127.0.0.1:8080")).unwrap(),
        "http://127.0.0.1:8080"
    );
    // Bitbucket Cloud has a single instance: a custom host is ignored.
    assert_eq!(
        normalize_host(ProviderKind::Bitbucket, Some("https://evil.example")).unwrap(),
        "https://bitbucket.org"
    );
    for bad in [
        "http://ghe.corp",
        "ftp://ghe.corp",
        "https://user:pw@ghe.corp",
        "https://ghe.corp/?x=1",
        "https://ghe corp",
        "https://",
    ] {
        assert!(normalize_host(gh, Some(bad)).is_err(), "{bad}");
    }
    assert!(normalize_host(ProviderKind::Gitea, None).is_err());
}

#[test]
fn github_com_ships_a_client_id_other_servers_do_not() {
    let gh = ProviderKind::Github;
    assert!(gh
        .builtin_client_id("https://github.com")
        .is_some_and(|id| !id.is_empty()));
    assert_eq!(gh.builtin_client_id("https://ghe.corp"), None);
    assert_eq!(
        ProviderKind::Bitbucket.builtin_client_id("https://bitbucket.org"),
        None
    );
}

#[test]
fn device_flow_signs_in_and_keeps_the_token_out_of_the_database() {
    let polls = Arc::new(AtomicUsize::new(0));
    let p = polls.clone();
    let (host, log) = server(Arc::new(move |r: &Request| {
        match (r.method.as_str(), r.url.as_str()) {
        ("POST", "/login/device/code") => (
            200,
            r#"{"device_code":"dev-123","user_code":"WDJB-MJHT","verification_uri":"https://example.test/login/device","interval":1,"expires_in":900}"#.into(),
        ),
        ("POST", "/login/oauth/access_token") => match p.fetch_add(1, Ordering::SeqCst) {
            0 => (200, r#"{"error":"authorization_pending"}"#.into()),
            1 => (200, r#"{"error":"slow_down","interval":6}"#.into()),
            _ => (200, r#"{"access_token":"gho_secret","token_type":"bearer","scope":"repo"}"#.into()),
        },
        ("GET", "/api/v3/user") => {
            if r.auth.as_deref() == Some("Bearer gho_secret") {
                (200, user_json())
            } else {
                (401, "{}".into())
            }
        }
        _ => (404, "{}".into()),
    }
    }));
    let agent = hosting::http_agent();
    let kind = ProviderKind::Github;
    let auth = start_device_flow(&agent, kind, &host, "client-1").unwrap();
    assert_eq!(auth.user_code, "WDJB-MJHT");
    assert_eq!(auth.interval, 1);
    assert_eq!(
        poll_device_flow(&agent, kind, &host, "client-1", &auth.device_code).unwrap(),
        DevicePoll::Pending
    );
    assert_eq!(
        poll_device_flow(&agent, kind, &host, "client-1", &auth.device_code).unwrap(),
        DevicePoll::SlowDown
    );
    let DevicePoll::Granted(credential) =
        poll_device_flow(&agent, kind, &host, "client-1", &auth.device_code).unwrap()
    else {
        panic!("expected a token");
    };
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("arbor.db");
    let store = Store::open(&db).unwrap();
    let secrets = MemorySecrets::default();
    let account = hosting::complete_device_sign_in(
        &store,
        &secrets,
        &agent,
        kind,
        &host,
        "client-1",
        &credential,
    )
    .unwrap();
    assert_eq!(account.login, "octo");
    assert_eq!(account.name.as_deref(), Some("Octo Cat"));
    assert_eq!(
        account.avatar_url.as_deref(),
        Some("https://avatars.example/octo.png")
    );
    assert_eq!(
        hosting::list_accounts(&store).unwrap(),
        vec![account.clone()]
    );
    assert_eq!(
        hosting::token(&store, &secrets, &agent, account.id).unwrap(),
        "gho_secret"
    );
    // The database file never contains the token; the device code stays in the form body.
    drop(store);
    let bytes = std::fs::read(&db).unwrap();
    let wal = std::fs::read(dir.path().join("arbor.db-wal")).unwrap_or_default();
    for file in [bytes, wal] {
        assert!(!String::from_utf8_lossy(&file).contains("gho_secret"));
    }
    let requests = log.lock().unwrap();
    assert!(requests[0].body.contains("client_id=client-1"));
    assert!(requests[0].body.contains("scope=repo"));
    assert!(requests[1].body.contains("device_code=dev-123"));
}

#[test]
fn device_flow_reports_expiry_and_refusal() {
    let answer = Arc::new(Mutex::new("expired_token"));
    let a = answer.clone();
    let (host, _) = server(Arc::new(move |_: &Request| {
        // GitLab answers errors with status 400.
        (400, format!(r#"{{"error":"{}"}}"#, a.lock().unwrap()))
    }));
    let agent = hosting::http_agent();
    let kind = ProviderKind::Gitlab;
    assert_eq!(
        poll_device_flow(&agent, kind, &host, "c", "d").unwrap(),
        DevicePoll::Expired
    );
    *answer.lock().unwrap() = "access_denied";
    assert_eq!(
        poll_device_flow(&agent, kind, &host, "c", "d").unwrap(),
        DevicePoll::Denied
    );
    *answer.lock().unwrap() = "invalid_client";
    assert_eq!(
        poll_device_flow(&agent, kind, &host, "c", "d")
            .unwrap_err()
            .code(),
        "http_failed"
    );
    assert!(start_device_flow(&agent, ProviderKind::Bitbucket, &host, "c").is_err());
}

#[test]
fn personal_access_tokens_per_provider() {
    let (host, log) = server(Arc::new(|r: &Request| match r.url.as_str() {
        "/api/v4/user" if r.auth.as_deref() == Some("Bearer glpat-good") => (
            200,
            r#"{"username":"tanuki","name":"Tan Uki","avatar_url":"https://gl.example/a.png"}"#
                .into(),
        ),
        "/api/v1/user" if r.auth.as_deref() == Some("token gitea-good") => (
            200,
            r#"{"login":"tea","full_name":"","avatar_url":"javascript:alert(1)"}"#.into(),
        ),
        _ => (401, r#"{"message":"401 Unauthorized"}"#.into()),
    }));
    let store = Store::open_in_memory().unwrap();
    let secrets = MemorySecrets::default();
    let agent = hosting::http_agent();
    let gl = hosting::sign_in_with_token(
        &store,
        &secrets,
        &agent,
        ProviderKind::Gitlab,
        Some(&host),
        None,
        " glpat-good ",
    )
    .unwrap();
    assert_eq!(
        (gl.login.as_str(), gl.host.as_str()),
        ("tanuki", host.as_str())
    );
    let tea = hosting::sign_in_with_token(
        &store,
        &secrets,
        &agent,
        ProviderKind::Gitea,
        Some(&host),
        None,
        "gitea-good",
    )
    .unwrap();
    assert_eq!(tea.name, None);
    assert_eq!(tea.avatar_url, None, "only http(s) avatars are kept");
    // A refused token is reported and nothing is saved.
    let err = hosting::sign_in_with_token(
        &store,
        &secrets,
        &agent,
        ProviderKind::Gitlab,
        Some(&host),
        None,
        "glpat-bad",
    )
    .unwrap_err();
    assert_eq!(err.code(), "auth_failed");
    assert_eq!(hosting::list_accounts(&store).unwrap().len(), 2);
    assert_eq!(secrets.len(), 2);
    // Malformed input never reaches the network.
    let before = log.lock().unwrap().len();
    for token in ["", "a b", "a\nb"] {
        let err = hosting::sign_in_with_token(
            &store,
            &secrets,
            &agent,
            ProviderKind::Gitlab,
            Some(&host),
            None,
            token,
        )
        .unwrap_err();
        assert_eq!(err.code(), "invalid_input");
    }
    assert!(hosting::sign_in_with_token(
        &store,
        &secrets,
        &agent,
        ProviderKind::Bitbucket,
        None,
        None,
        "tok",
    )
    .is_err());
    assert_eq!(log.lock().unwrap().len(), before);
    // Signing in again updates the same account.
    let again = hosting::sign_in_with_token(
        &store,
        &secrets,
        &agent,
        ProviderKind::Gitlab,
        Some(&host),
        None,
        "glpat-good",
    )
    .unwrap();
    assert_eq!(again.id, gl.id);
    // Sign out forgets the token and the account.
    hosting::sign_out(&store, &secrets, gl.id).unwrap();
    assert_eq!(hosting::list_accounts(&store).unwrap(), vec![tea]);
    assert_eq!(secrets.len(), 1);
    assert_eq!(
        hosting::token(&store, &secrets, &agent, gl.id)
            .unwrap_err()
            .code(),
        "invalid_input"
    );
}

#[test]
fn basic_authentication_headers() {
    assert_eq!(
        hosting::auth_header(ProviderKind::Bitbucket, "me@example.com", "tok"),
        "Basic bWVAZXhhbXBsZS5jb206dG9r"
    );
    assert_eq!(
        hosting::auth_header(ProviderKind::AzureDevops, "", "pat"),
        "Basic OnBhdA=="
    );
}

#[test]
fn expired_oauth_tokens_are_refreshed() {
    let (host, log) = server(Arc::new(|r: &Request| match r.url.as_str() {
        "/oauth/token" if r.body.contains("refresh_token=r1") => (
            200,
            r#"{"access_token":"fresh","refresh_token":"r2","expires_in":7200}"#.into(),
        ),
        "/api/v4/user" => (200, r#"{"username":"tanuki"}"#.into()),
        _ => (400, r#"{"error":"invalid_grant"}"#.into()),
    }));
    let store = Store::open_in_memory().unwrap();
    let secrets = MemorySecrets::default();
    let agent = hosting::http_agent();
    let stale = Credential {
        token: "old".into(),
        refresh_token: Some("r1".into()),
        expires_at: Some(1),
    };
    let account = hosting::complete_device_sign_in(
        &store,
        &secrets,
        &agent,
        ProviderKind::Gitlab,
        &host,
        "client-9",
        &stale,
    )
    .unwrap();
    assert_eq!(
        hosting::token(&store, &secrets, &agent, account.id).unwrap(),
        "fresh"
    );
    let saved: Credential = serde_json::from_str(
        &secrets
            .get(&format!("gitlab:{host}:tanuki"))
            .unwrap()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(saved.refresh_token.as_deref(), Some("r2"));
    assert!(saved.expires_at.unwrap() > 1);
    // Still fresh: no new request.
    let n = log.lock().unwrap().len();
    assert_eq!(
        hosting::token(&store, &secrets, &agent, account.id).unwrap(),
        "fresh"
    );
    assert_eq!(log.lock().unwrap().len(), n);
    assert!(log
        .lock()
        .unwrap()
        .iter()
        .any(|r| r.body.contains("client_id=client-9")));
}

fn account_on(host: &str, kind: ProviderKind, login: &str) -> hosting::Account {
    hosting::Account {
        id: 1,
        kind,
        host: host.to_string(),
        login: login.to_string(),
        name: None,
        avatar_url: None,
    }
}

#[test]
fn remote_repositories_are_listed_page_by_page() {
    let (host, log) = server(Arc::new(|r: &Request| {
        if r.auth.as_deref() != Some("Bearer t") && r.auth.as_deref() != Some("token t") {
            return (401, "{}".into());
        }
        let gh = |i: usize| {
            format!(
                r#"{{"full_name":"me/r{i}","description":null,"private":{},"fork":false,"clone_url":"https://x/me/r{i}.git","ssh_url":"git@x:me/r{i}.git","pushed_at":"2026-01-01T00:00:00Z"}}"#,
                i % 2 == 0
            )
        };
        let page = |from: usize, n: usize| {
            format!(
                "[{}]",
                (from..from + n).map(gh).collect::<Vec<_>>().join(",")
            )
        };
        match r.url.as_str() {
            u if u.starts_with("/api/v3/user/repos") && u.ends_with("page=1") => (200, page(0, 100)),
            u if u.starts_with("/api/v3/user/repos") && u.ends_with("page=2") => (200, page(100, 3)),
            u if u.starts_with("/api/v4/projects") => (
                200,
                r#"[{"path_with_namespace":"grp/sub/proj","visibility":"internal","forked_from_project":{"id":1},
                    "http_url_to_repo":"https://gl/grp/sub/proj.git","ssh_url_to_repo":"git@gl:grp/sub/proj.git",
                    "last_activity_at":"2026-02-01T00:00:00Z"},
                   {"path_with_namespace":"bad/proto","http_url_to_repo":"file:///etc"}]"#
                    .into(),
            ),
            _ => (404, "{}".into()),
        }
    }));
    let agent = hosting::http_agent();
    let gh =
        hosting::list_repos(&agent, &account_on(&host, ProviderKind::Github, "me"), "t").unwrap();
    assert_eq!(gh.len(), 103);
    assert_eq!(gh[0].full_name, "me/r0");
    assert!(gh[0].private && !gh[1].private);
    assert_eq!(gh[0].clone_ssh.as_deref(), Some("git@x:me/r0.git"));
    assert_eq!(log.lock().unwrap().len(), 2, "stops after a short page");

    let gl =
        hosting::list_repos(&agent, &account_on(&host, ProviderKind::Gitlab, "me"), "t").unwrap();
    assert_eq!(gl.len(), 1, "non-http clone URLs are dropped");
    assert_eq!(gl[0].full_name, "grp/sub/proj");
    assert!(gl[0].private && gl[0].fork);

    let err = hosting::list_repos(
        &agent,
        &account_on(&host, ProviderKind::Github, "me"),
        "nope",
    )
    .unwrap_err();
    assert_eq!(err.code(), "auth_failed");
}

#[test]
fn ssh_keys_are_added_to_the_account() {
    const KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK0wmN/Cr3JXqmLW7u+g9pTh+wyqDHpSQEIQczXkVx9q me@pc";
    let (host, log) = server(Arc::new(|r: &Request| {
        match (r.method.as_str(), r.url.as_str()) {
            ("POST", "/api/v3/user/keys") if r.body.contains("\"Laptop\"") => (201, "{}".into()),
            ("POST", "/api/v3/user/keys") if r.body.contains("Other") => (
                422,
                r#"{"message":"Validation Failed","errors":[{"message":"key is already in use"}]}"#
                    .into(),
            ),
            _ => (404, "{}".into()),
        }
    }));
    let agent = hosting::http_agent();
    let a = account_on(&host, ProviderKind::Github, "me");
    hosting::add_ssh_key(&agent, &a, "t", " Laptop ", &format!("{KEY}\n")).unwrap();
    let sent = log.lock().unwrap()[0].body.clone();
    assert!(sent.contains(KEY), "{sent}");
    let err = hosting::add_ssh_key(&agent, &a, "t", "Other", KEY).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    assert!(err.to_string().contains("already"), "{err}");

    // Anything that is not one public key line never leaves the machine.
    let before = log.lock().unwrap().len();
    for bad in [
        "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----",
        "ssh-ed25519 not*base64",
        "rsa AAAA",
        "",
        &format!("{KEY}\n{KEY}"),
    ] {
        assert!(
            hosting::add_ssh_key(&agent, &a, "t", "x", bad).is_err(),
            "{bad}"
        );
    }
    assert!(hosting::add_ssh_key(&agent, &a, "t", " ", KEY).is_err());
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn azure_devops_repositories_come_from_every_organization() {
    let (host, _log) = server(Arc::new(|r: &Request| {
        if r.auth.as_deref() != Some("Basic OnQ=") {
            return (401, "{}".into());
        }
        let url = r.url.as_str();
        if url.starts_with("/_apis/profile/profiles/me") {
            (200, r#"{"id":"p-1","emailAddress":"me@corp"}"#.into())
        } else if url.starts_with("/_apis/accounts?memberId=p-1") {
            (
                200,
                r#"{"value":[{"accountName":"contoso"},{"accountName":"bad/../name"}]}"#.into(),
            )
        } else if url.starts_with("/contoso/_apis/git/repositories") {
            (
                200,
                r#"{"value":[
                  {"name":"api","remoteUrl":"https://contoso@dev.azure.com/contoso/Web/_git/api",
                   "sshUrl":"git@ssh.dev.azure.com:v3/contoso/Web/api",
                   "project":{"name":"Web","visibility":"private","lastUpdateTime":"2026-03-01T00:00:00Z"}},
                  {"name":"old","isDisabled":true,"remoteUrl":"https://dev.azure.com/contoso/Web/_git/old",
                   "project":{"name":"Web"}}]}"#
                    .into(),
            )
        } else {
            (404, "{}".into())
        }
    }));
    let agent = hosting::http_agent();
    let repos = hosting::list_repos(
        &agent,
        &account_on(&host, ProviderKind::AzureDevops, "me@corp"),
        "t",
    )
    .unwrap();
    assert_eq!(
        repos.len(),
        1,
        "disabled repositories and odd organization names are skipped"
    );
    assert_eq!(repos[0].full_name, "contoso/Web/api");
    assert_eq!(
        repos[0].clone_https,
        "https://dev.azure.com/contoso/Web/_git/api"
    );
    assert!(repos[0].private);
}
