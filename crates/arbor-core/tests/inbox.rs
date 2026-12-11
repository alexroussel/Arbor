//! Inbox: pull requests and issues that concern the user, from a fake GitHub, GitLab and
//! Jira, sorted into groups and pointed to the local clones Arbor knows.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use arbor_core::hosting::{self, Account, ProviderKind};
use arbor_core::inbox::{self, InboxGroup, InboxKind, LocalRepo};
use arbor_core::issues::JiraLink;
use arbor_core::pulls::ChecksState;
use arbor_core::remote::RemoteInfo;

type Handler = dyn Fn(&str, &str, &str) -> (u16, String) + Send + Sync;

/// A fake provider on 127.0.0.1; the handler gets (method, url, body).
fn server(handler: Arc<Handler>) -> (String, Arc<Mutex<Vec<String>>>) {
    let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = format!("http://{}", srv.server_addr().to_ip().unwrap());
    let log = Arc::new(Mutex::new(Vec::new()));
    let seen = log.clone();
    std::thread::spawn(move || {
        for mut rq in srv.incoming_requests() {
            let mut body = String::new();
            let _ = rq.as_reader().read_to_string(&mut body);
            let method = rq.method().to_string();
            let auth = rq
                .headers()
                .iter()
                .find(|h| h.field.equiv("Authorization"))
                .map(|h| h.value.to_string())
                .unwrap_or_default();
            let (status, text) = handler(&method, rq.url(), &body);
            seen.lock()
                .unwrap()
                .push(format!("{method} {} [{auth}]", rq.url()));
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

fn account(id: u32, kind: ProviderKind, host: &str, login: &str) -> Account {
    Account {
        id,
        kind,
        host: host.to_string(),
        login: login.into(),
        name: None,
        avatar_url: None,
    }
}

fn pr(number: u32, repo: &str, draft: bool, decision: &str, checks: &str, updated: &str) -> String {
    format!(
        r#"{{"number":{number},"title":"PR {number}","url":"https://x/{repo}/pull/{number}","isDraft":{draft},
        "updatedAt":"{updated}","reviewDecision":{decision},"author":{{"login":"someone"}},
        "repository":{{"nameWithOwner":"{repo}"}},"comments":{{"totalCount":2}},
        "commits":{{"nodes":[{{"commit":{{"statusCheckRollup":{checks}}}}}]}}}}"#
    )
}

#[test]
fn github_items_are_grouped_by_what_they_wait_for() {
    let review = pr(1, "acme/api", false, "null", "null", "2026-12-01T00:00:00Z");
    let mine = [
        pr(2, "me/app", true, "null", "null", "2026-12-02T00:00:00Z"),
        pr(
            3,
            "me/app",
            false,
            "\"APPROVED\"",
            r#"{"state":"FAILURE"}"#,
            "2026-12-03T00:00:00Z",
        ),
        pr(
            4,
            "me/app",
            false,
            "\"CHANGES_REQUESTED\"",
            r#"{"state":"SUCCESS"}"#,
            "2026-12-04T00:00:00Z",
        ),
        pr(
            5,
            "me/site",
            false,
            "\"APPROVED\"",
            r#"{"state":"PENDING"}"#,
            "2026-12-05T00:00:00Z",
        ),
        pr(
            6,
            "me/site",
            false,
            "\"REVIEW_REQUIRED\"",
            "null",
            "2026-12-06T00:00:00Z",
        ),
        pr(7, "me/site", false, "null", "null", "2026-12-07T00:00:00Z"),
    ]
    .join(",");
    // #1 is also found by the "involved" search: it stays in "needs review".
    let involved = [
        pr(1, "acme/api", false, "null", "null", "2026-12-01T00:00:00Z"),
        pr(9, "acme/api", false, "null", "null", "2026-12-09T00:00:00Z"),
    ]
    .join(",");
    let body = format!(
        r#"{{"data":{{"review":{{"nodes":[{review}]}},"mine":{{"nodes":[{mine}]}},
        "assigned":{{"nodes":[{{"number":8,"title":"Bug","url":"https://x/acme/api/issues/8",
          "updatedAt":"2026-12-08T00:00:00Z","author":{{"login":"ada"}},
          "repository":{{"nameWithOwner":"acme/api"}},"comments":{{"totalCount":1}}}},{{}}]}},
        "involved":{{"nodes":[{involved}]}}}}}}"#
    );
    let (host, log) = server(Arc::new(move |method: &str, url: &str, q: &str| {
        let ok = method == "POST"
            && url == "/api/graphql"
            && q.contains("review-requested:@me")
            && q.contains("author:@me")
            && q.contains("assignee:@me")
            && q.contains("-author:@me");
        if ok {
            (200, body.clone())
        } else {
            (404, "{}".into())
        }
    }));
    let a = account(1, ProviderKind::Github, &host, "me");
    let items = inbox::inbox(&hosting::http_agent(), &a, "t").unwrap();
    let got: Vec<(&str, InboxGroup)> = items.iter().map(|i| (i.key.as_str(), i.group)).collect();
    assert_eq!(
        got,
        [
            ("1", InboxGroup::NeedsReview),
            ("4", InboxGroup::ChangesRequested),
            ("3", InboxGroup::ChecksFailing),
            ("5", InboxGroup::ReadyToMerge),
            ("7", InboxGroup::WaitingForReview),
            ("6", InboxGroup::WaitingForReview),
            ("2", InboxGroup::Draft),
            ("8", InboxGroup::Assigned),
            ("9", InboxGroup::Involved),
        ]
    );
    let host_only = host
        .trim_start_matches("http://")
        .split(':')
        .next()
        .unwrap();
    assert_eq!(items[0].id, format!("github:{host_only}/acme/api#1"));
    let issue = &items[7];
    assert_eq!(
        (issue.kind, issue.repo.as_str(), issue.comments),
        (InboxKind::Issue, "acme/api", 1)
    );
    assert_eq!(items[2].checks, Some(ChecksState::Failure));
    assert!(items[6].draft);
    assert!(log.lock().unwrap()[0].contains("[Bearer t]"));
}

#[test]
fn gitlab_and_jira_items_are_listed() {
    let (host, log) = server(Arc::new(|method: &str, url: &str, body: &str| {
        let mr = |iid: u32, status: &str, draft: bool, updated: &str| {
            format!(
                r#"{{"iid":{iid},"title":"MR {iid}","web_url":"https://gl/team/sub/app/-/merge_requests/{iid}",
                "draft":{draft},"detailed_merge_status":"{status}","author":{{"username":"grace"}},
                "references":{{"full":"team/sub/app!{iid}"}},"user_notes_count":3,"updated_at":"{updated}"}}"#
            )
        };
        match (method, url) {
            ("GET", u) if u.starts_with("/api/v4/merge_requests?") && u.contains("reviewer_username=ada.l%40x") => {
                (200, format!("[{}]", mr(1, "not_approved", false, "2026-12-01")))
            }
            ("GET", u) if u.starts_with("/api/v4/merge_requests?") && u.contains("scope=created_by_me") => (
                200,
                format!(
                    "[{},{},{},{}]",
                    mr(2, "mergeable", false, "2026-12-02"),
                    mr(3, "ci_must_pass", false, "2026-12-03"),
                    mr(4, "requested_changes", false, "2026-12-04"),
                    mr(5, "mergeable", true, "2026-12-05")
                ),
            ),
            ("GET", u) if u.starts_with("/api/v4/issues?") && u.contains("scope=assigned_to_me") => (
                200,
                r##"[{"iid":7,"title":"Dark theme","web_url":"https://gl/team/sub/app/-/issues/7",
                  "author":{"username":"grace"},"references":{"full":"team/sub/app#7"},
                  "user_notes_count":0,"updated_at":"2026-12-07"}]"##
                    .into(),
            ),
            ("POST", "/rest/api/3/search/jql") if body.contains("currentUser()") => (
                200,
                r#"{"issues":[{"key":"ORC-12","fields":{"summary":"Sync","project":{"key":"ORC"},
                  "reporter":{"displayName":"Ada"},"comment":{"total":4},"updated":"2026-12-01"}},
                  {"key":"bad","fields":{"summary":"x"}}]}"#
                    .into(),
            ),
            _ => (404, "{}".into()),
        }
    }));
    let agent = hosting::http_agent();
    let gl = account(2, ProviderKind::Gitlab, &host, "ada.l@x");
    let items = inbox::inbox(&agent, &gl, "t").unwrap();
    let got: Vec<(InboxKind, &str, InboxGroup)> = items
        .iter()
        .map(|i| (i.kind, i.key.as_str(), i.group))
        .collect();
    assert_eq!(
        got,
        [
            (InboxKind::Pull, "1", InboxGroup::NeedsReview),
            (InboxKind::Pull, "4", InboxGroup::ChangesRequested),
            (InboxKind::Pull, "3", InboxGroup::ChecksFailing),
            (InboxKind::Pull, "2", InboxGroup::ReadyToMerge),
            (InboxKind::Pull, "5", InboxGroup::Draft),
            (InboxKind::Issue, "7", InboxGroup::Assigned),
        ]
    );
    assert!(items.iter().all(|i| i.repo == "team/sub/app"));
    assert_eq!(items[0].comments, 3);

    let jira = account(3, ProviderKind::Jira, &host, "ada@x");
    let items = inbox::inbox(&agent, &jira, "t").unwrap();
    assert_eq!(items.len(), 1);
    let i = &items[0];
    assert_eq!(
        (i.key.as_str(), i.repo.as_str(), i.group, i.comments),
        ("ORC-12", "ORC", InboxGroup::Assigned, 4)
    );
    assert_eq!(i.url, format!("{host}/browse/ORC-12"));
    assert!(log.lock().unwrap().last().unwrap().contains("[Basic "));

    // Providers without an inbox ask nothing.
    let before = log.lock().unwrap().len();
    let bb = account(4, ProviderKind::Bitbucket, &host, "me");
    assert!(inbox::inbox(&agent, &bb, "t").unwrap().is_empty());
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn a_refused_token_is_an_error() {
    let (host, _) = server(Arc::new(|_: &str, _: &str, _: &str| (401, "{}".into())));
    let a = account(1, ProviderKind::Github, &host, "me");
    let err = inbox::inbox(&hosting::http_agent(), &a, "t").unwrap_err();
    assert!(err.to_string().contains("sign in again"), "{err}");
}

#[test]
fn items_point_to_local_clones() {
    let gh = account(1, ProviderKind::Github, "https://github.com", "me");
    let jira = account(2, ProviderKind::Jira, "https://team.atlassian.net", "me@x");
    let remote = |name: &str, url: &str| RemoteInfo {
        name: name.into(),
        fetch_url: url.into(),
        push_url: url.into(),
    };
    let repos = [
        LocalRepo {
            path: PathBuf::from("C:/code/fork"),
            remotes: vec![
                remote("origin", "git@github.com:me/api.git"),
                remote("upstream", "https://github.com/Acme/API.git"),
            ],
            jira: None,
        },
        LocalRepo {
            path: PathBuf::from("C:/code/api"),
            remotes: vec![remote("origin", "ssh://git@ssh.github.com:443/acme/api")],
            jira: Some(JiraLink {
                site: "https://team.atlassian.net".into(),
                project: "ORC".into(),
            }),
        },
    ];
    let item = |a: &Account, repo: &str, key: &str| {
        let mut i = inbox::InboxItem {
            id: String::new(),
            kind: InboxKind::Pull,
            group: InboxGroup::Involved,
            account_id: a.id,
            provider: a.kind,
            repo: repo.into(),
            key: key.into(),
            title: String::new(),
            url: String::new(),
            author: None,
            draft: false,
            checks: None,
            comments: 0,
            updated_at: String::new(),
            local_path: None,
            local_remote: None,
        };
        i.id = format!("{repo}{key}");
        i
    };
    let mut items = vec![
        item(&gh, "acme/api", "1"),
        item(&gh, "me/api", "2"),
        item(&gh, "other/repo", "3"),
        item(&jira, "ORC", "ORC-1"),
        item(&jira, "WEB", "WEB-1"),
    ];
    inbox::attach_local(&mut items, &[gh, jira], &repos);
    let got: Vec<(Option<&str>, Option<&str>)> = items
        .iter()
        .map(|i| (i.local_path.as_deref(), i.local_remote.as_deref()))
        .collect();
    assert_eq!(
        got,
        [
            (Some("C:/code/fork"), Some("upstream")),
            (Some("C:/code/fork"), Some("origin")),
            (None, None),
            (Some("C:/code/api"), None),
            (None, None),
        ]
    );
}
