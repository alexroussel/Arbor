//! Issues: listing and creating against a fake GitHub, GitLab and Jira, the tracker a
//! repository uses, and branch ↔ issue links and the Jira project in the local config.

mod common;

use std::sync::{Arc, Mutex};

use arbor_core::hosting::{self, Account, ProviderKind};
use arbor_core::issues::{self, IssueState, IssueTracker, JiraLink};
use arbor_core::pulls::{self, HostedRepo};
use arbor_core::remote::RemoteInfo;
use common::{git, Fixture};

type Handler = dyn Fn(&str, &str, &str) -> (u16, String) + Send + Sync;

/// A fake provider on 127.0.0.1; the handler gets (method, url, body). Returns its address
/// and every request as `METHOD url body`.
fn server(handler: Arc<Handler>) -> (String, Arc<Mutex<Vec<String>>>) {
    let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = format!("http://{}", srv.server_addr().to_ip().unwrap());
    let log = Arc::new(Mutex::new(Vec::new()));
    let seen = log.clone();
    std::thread::spawn(move || {
        for mut rq in srv.incoming_requests() {
            let mut body = String::new();
            let _ = rq.as_reader().read_to_string(&mut body);
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
                body = v.to_string();
            }
            let method = rq.method().to_string();
            let (status, text) = handler(&method, rq.url(), &body);
            seen.lock()
                .unwrap()
                .push(format!("{method} {} {body}", rq.url()));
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

fn account(kind: ProviderKind, host: &str) -> Account {
    Account {
        id: 3,
        kind,
        host: host.to_string(),
        login: "me".into(),
        name: None,
        avatar_url: None,
    }
}

fn repo(kind: ProviderKind, owner: &str) -> IssueTracker {
    IssueTracker::for_repo(HostedRepo {
        account_id: 3,
        kind,
        remote: "origin".into(),
        owner: owner.into(),
        name: "app".into(),
        web_url: String::new(),
    })
}

const GITHUB_LIST: &str = r#"{"data":{"repository":{"issues":{"nodes":[
 {"number":12,"title":"Crash on start","url":"https://x/me/app/issues/12","state":"OPEN",
  "author":{"login":"ada"},"assignees":{"nodes":[{"login":"me"}]},
  "labels":{"nodes":[{"name":"bug","color":"d73a4a"}]},
  "comments":{"totalCount":3},"updatedAt":"2026-12-01T10:00:00Z"}
]}}}}"#;

const GITLAB_LIST: &str = r##"[
 {"iid":7,"title":"Dark theme","web_url":"https://gl/team/sub/app/-/issues/7","state":"opened",
  "author":{"username":"grace"},"assignees":[{"username":"me"},{"username":"linus"}],
  "labels":[{"name":"ui","color":"#5843AD"}],"user_notes_count":2,"updated_at":"2026-11-30T08:00:00Z"}
]"##;

#[test]
fn github_issues_are_listed_and_created() {
    let (host, log) = server(Arc::new(|method: &str, url: &str, body: &str| {
        match (method, url) {
            ("POST", "/api/graphql") if body.contains("issues(states:OPEN") => {
                (200, GITHUB_LIST.into())
            }
            ("POST", "/api/v3/repos/me/app/issues") if body.contains("\"title\":\"Slow\"") => (
                201,
                r#"{"number":14,"title":"Slow","html_url":"https://x/me/app/issues/14","state":"open",
                   "user":{"login":"me"},"assignees":[],"labels":[],"comments":0,"updated_at":"2026-12-02T00:00:00Z"}"#
                    .into(),
            ),
            ("POST", _) => (
                410,
                r#"{"message":"Issues are disabled for this repo"}"#.into(),
            ),
            _ => (404, "{}".into()),
        }
    }));
    let agent = hosting::http_agent();
    let a = account(ProviderKind::Github, &host);
    let r = repo(ProviderKind::Github, "me");
    let list = issues::list_issues(&agent, &a, "t", &r).unwrap();
    assert_eq!(list.len(), 1);
    let i = &list[0];
    assert_eq!(
        (i.key.as_str(), i.title.as_str(), i.state),
        ("12", "Crash on start", IssueState::Open)
    );
    assert_eq!(i.author.as_deref(), Some("ada"));
    assert_eq!(i.assignees, ["me"]);
    assert_eq!(
        (i.labels[0].name.as_str(), i.labels[0].color.as_str()),
        ("bug", "d73a4a")
    );
    assert_eq!(i.comments, 3);

    let made = issues::create_issue(&agent, &a, "t", &r, " Slow ", " When syncing ").unwrap();
    assert_eq!(made.key, "14");
    assert!(log
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .ends_with(r#"{"body":"When syncing","title":"Slow"}"#));
    let err = issues::create_issue(&agent, &a, "t", &r, "Other", "").unwrap_err();
    assert!(err.to_string().contains("disabled"), "{err}");
    // Checked before any request.
    let before = log.lock().unwrap().len();
    assert!(issues::create_issue(&agent, &a, "t", &r, "  ", "x").is_err());
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn gitlab_issues_are_listed_and_created_in_a_subgroup() {
    let (host, log) = server(Arc::new(|method: &str, url: &str, _body: &str| {
        match (method, url) {
            ("GET", u) if u.starts_with("/api/v4/projects/team%2Fsub%2Fapp/issues?state=opened") => {
                (200, GITLAB_LIST.into())
            }
            ("POST", "/api/v4/projects/team%2Fsub%2Fapp/issues") => (
                201,
                r#"{"iid":8,"title":"Docs","web_url":"https://gl/x/-/issues/8","state":"opened",
                   "author":{"username":"me"},"assignees":[],"labels":[],"user_notes_count":0,"updated_at":"x"}"#
                    .into(),
            ),
            _ => (404, "{}".into()),
        }
    }));
    let agent = hosting::http_agent();
    let a = account(ProviderKind::Gitlab, &host);
    let r = repo(ProviderKind::Gitlab, "team/sub");
    let list = issues::list_issues(&agent, &a, "t", &r).unwrap();
    assert_eq!(list.len(), 1);
    let i = &list[0];
    assert_eq!(
        (i.key.as_str(), i.author.as_deref(), i.comments),
        ("7", Some("grace"), 2)
    );
    assert_eq!(i.assignees, ["me", "linus"]);
    assert_eq!(i.labels[0].color, "5843AD");
    let made = issues::create_issue(&agent, &a, "t", &r, "Docs", "Write them").unwrap();
    assert_eq!(made.key, "8");
    assert!(log
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .contains(r#""description":"Write them""#));

    // Other providers are refused before any request.
    let before = log.lock().unwrap().len();
    let bb = account(ProviderKind::Bitbucket, &host);
    assert!(issues::list_issues(&agent, &bb, "t", &r).is_err());
    let jira = account(ProviderKind::Jira, &host);
    assert!(issues::list_issues(&agent, &jira, "t", &r).is_err());
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn the_tracker_repository_is_found_on_github_or_gitlab() {
    let gh = account(ProviderKind::Github, "https://github.com");
    let mut gl = account(ProviderKind::Gitlab, "https://gitlab.example.com");
    gl.id = 4;
    let remote = |name: &str, url: &str| RemoteInfo {
        name: name.into(),
        fetch_url: url.into(),
        push_url: url.into(),
    };
    let remotes = [remote("origin", "git@gitlab.example.com:team/sub/app.git")];
    let kinds = [ProviderKind::Github, ProviderKind::Gitlab];
    let found = pulls::find_repo_for(&[gh.clone(), gl.clone()], &remotes, &kinds).unwrap();
    assert_eq!((found.account_id, found.owner.as_str()), (4, "team/sub"));
    // Pull requests stay GitHub-only.
    assert!(pulls::find_hosted_repo(&[gh.clone(), gl.clone()], &remotes).is_none());

    // A Jira project chosen for the repository wins once its account is connected.
    let mut jira = account(ProviderKind::Jira, "https://team.atlassian.net");
    jira.id = 5;
    let link = JiraLink {
        site: "https://team.atlassian.net".into(),
        project: "ORC".into(),
    };
    let t = issues::find_tracker(&[gh.clone(), gl.clone()], &remotes, Some(&link)).unwrap();
    assert_eq!((t.account_id, t.name.as_str()), (4, "team/sub/app"));
    assert_eq!(
        t.issue_url,
        "https://gitlab.example.com/team/sub/app/-/issues/"
    );
    let t = issues::find_tracker(&[gh, gl, jira], &remotes, Some(&link)).unwrap();
    assert_eq!(
        (t.account_id, t.kind, t.name.as_str(), t.issue_url.as_str()),
        (
            5,
            ProviderKind::Jira,
            "ORC",
            "https://team.atlassian.net/browse/"
        )
    );
}

#[test]
fn branches_are_linked_to_issues() {
    let w = Fixture::new();
    w.commit("a.txt", "a\n", "A");
    w.git(&["branch", "feature/12-crash-on-start"]);
    w.git(&["branch", "Fix/Case"]);
    let g = git();
    assert!(issues::issue_links(&g, w.path()).unwrap().is_empty());
    issues::link_issue(&g, w.path(), "feature/12-crash-on-start", "12").unwrap();
    issues::link_issue(&g, w.path(), "Fix/Case", "ORC_2-31").unwrap();
    let mut links = issues::issue_links(&g, w.path()).unwrap();
    links.sort();
    assert_eq!(
        links,
        [
            ("Fix/Case".to_string(), "ORC_2-31".to_string()),
            ("feature/12-crash-on-start".to_string(), "12".to_string())
        ]
    );
    assert!(issues::link_issue(&g, w.path(), "-bad", "1").is_err());
    for bad in ["0", "", "orc-1", "ORC-", "-1", "1-2", "A B-1", "--x"] {
        assert!(
            issues::link_issue(&g, w.path(), "feature/x", bad).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn the_jira_project_is_kept_in_the_local_config() {
    let w = Fixture::new();
    w.commit("a.txt", "a\n", "A");
    let g = git();
    assert_eq!(issues::jira_link(&g, w.path()).unwrap(), None);
    // Nothing to remove yet: no error.
    issues::set_jira_link(&g, w.path(), None).unwrap();
    let link = JiraLink {
        site: "https://team.atlassian.net/jira/software/projects/ORC/boards/1".into(),
        project: "ORC".into(),
    };
    issues::set_jira_link(&g, w.path(), Some(&link)).unwrap();
    assert_eq!(
        issues::jira_link(&g, w.path()).unwrap(),
        Some(JiraLink {
            site: "https://team.atlassian.net".into(),
            project: "ORC".into()
        })
    );
    let bad = JiraLink {
        site: "https://team.atlassian.net".into(),
        project: "orc\"; x".into(),
    };
    assert!(issues::set_jira_link(&g, w.path(), Some(&bad)).is_err());
    let plain = JiraLink {
        site: "http://team.atlassian.net".into(),
        project: "ORC".into(),
    };
    assert!(issues::set_jira_link(&g, w.path(), Some(&plain)).is_err());
    issues::set_jira_link(&g, w.path(), None).unwrap();
    assert_eq!(issues::jira_link(&g, w.path()).unwrap(), None);
}

const JIRA_LIST: &str = r#"{"issues":[
 {"key":"ORC-12","fields":{"summary":"Sync fails offline","status":{"statusCategory":{"key":"indeterminate"}},
  "reporter":{"displayName":"Ada"},"assignee":{"displayName":"Me Myself"},"labels":["sync"],
  "comment":{"total":4},"updated":"2026-12-01T10:00:00.000+0000"}},
 {"key":"bad key","fields":{"summary":"x"}}
]}"#;

#[test]
fn jira_projects_and_issues_are_listed_and_created() {
    let (host, log) = server(Arc::new(|method: &str, url: &str, body: &str| {
        match (method, url) {
            ("GET", u) if u.starts_with("/rest/api/3/project/search?") => (
                200,
                r#"{"isLast":true,"values":[{"key":"ORC","name":"Orchard"},{"key":"x y","name":"Bad"}]}"#
                    .into(),
            ),
            ("POST", "/rest/api/3/search/jql") if body.contains(r#"project = \"ORC\""#) => {
                (200, JIRA_LIST.into())
            }
            ("GET", "/rest/api/3/issue/createmeta/ORC/issuetypes?maxResults=50") => (
                200,
                r#"{"issueTypes":[{"id":"5","name":"Sub-task","subtask":true},{"id":"9","name":"Story"},{"id":"10","name":"Task"}]}"#
                    .into(),
            ),
            ("POST", "/rest/api/3/issue") if body.contains("\"summary\":\"Empty\"") => (
                400,
                r#"{"errorMessages":[],"errors":{"summary":"You must specify a summary."}}"#.into(),
            ),
            ("POST", "/rest/api/3/issue") => (201, r#"{"id":"1","key":"ORC-13"}"#.into()),
            _ => (404, "{}".into()),
        }
    }));
    let agent = hosting::http_agent();
    let mut a = account(ProviderKind::Jira, &host);
    a.login = "me@example.com".into();
    let projects = issues::jira_projects(&agent, &a, "t").unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(
        (projects[0].key.as_str(), projects[0].name.as_str()),
        ("ORC", "Orchard")
    );

    let t = IssueTracker::for_jira(&a, "ORC");
    let list = issues::list_issues(&agent, &a, "t", &t).unwrap();
    assert_eq!(list.len(), 1);
    let i = &list[0];
    assert_eq!(
        (i.key.as_str(), i.title.as_str(), i.state, i.comments),
        ("ORC-12", "Sync fails offline", IssueState::Open, 4)
    );
    assert_eq!(i.url, format!("{host}/browse/ORC-12"));
    assert_eq!(i.assignees, ["Me Myself"]);
    assert_eq!(i.labels[0].name, "sync");
    // Basic authentication with the e-mail address.
    let first = log.lock().unwrap()[0].clone();
    assert!(
        first.starts_with("GET /rest/api/3/project/search"),
        "{first}"
    );

    let made = issues::create_issue(&agent, &a, "t", &t, "Docs", "One\n\nTwo").unwrap();
    assert_eq!((made.key.as_str(), made.title.as_str()), ("ORC-13", "Docs"));
    let sent = log.lock().unwrap().last().unwrap().clone();
    assert!(sent.contains(r#""issuetype":{"id":"10"}"#), "{sent}");
    assert!(
        sent.contains(r#"{"content":[{"text":"Two","type":"text"}],"type":"paragraph"}"#),
        "{sent}"
    );
    let err = issues::create_issue(&agent, &a, "t", &t, "Empty", "").unwrap_err();
    assert!(err.to_string().contains("summary"), "{err}");

    // A GitHub account cannot read a Jira project.
    let gh = account(ProviderKind::Github, &host);
    assert!(issues::list_issues(&agent, &gh, "t", &t).is_err());
    assert!(issues::jira_projects(&agent, &gh, "t").is_err());
}
