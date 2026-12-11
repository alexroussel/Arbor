//! Issues of the hosted repository (GitHub, GitLab), and the link between a local branch and
//! the issue it was started for.

use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

use crate::git_exec::Git;
use crate::hosting::{auth_header, get_json, Account, ProviderKind};
use crate::pulls::{graphql_url, read_body, s, status_error, HostedRepo, Label};
use crate::repo::validate_branch_name;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum IssueState {
    Open,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    /// Number within the repository (`iid` on GitLab).
    pub number: u32,
    pub title: String,
    pub url: String,
    pub state: IssueState,
    pub author: Option<String>,
    pub assignees: Vec<String>,
    pub labels: Vec<Label>,
    pub comments: u32,
    pub updated_at: String,
}

fn require_tracker(a: &Account) -> Result<()> {
    if matches!(a.kind, ProviderKind::Github | ProviderKind::Gitlab) {
        Ok(())
    } else {
        Err(Error::InvalidInput(
            "issues are available for GitHub and GitLab repositories".into(),
        ))
    }
}

/// `owner/name` as one path segment, for GitLab's `/projects/:id`.
fn project_id(repo: &HostedRepo) -> String {
    format!("{}/{}", repo.owner, repo.name)
        .replace('%', "%25")
        .replace('/', "%2F")
        .replace('.', "%2E")
}

fn issues_url(a: &Account, repo: &HostedRepo) -> String {
    let api = a.kind.api_base(&a.host);
    match a.kind {
        ProviderKind::Gitlab => format!("{api}/projects/{}/issues", project_id(repo)),
        _ => format!("{api}/repos/{}/{}/issues", repo.owner, repo.name),
    }
}

fn label_from(v: &Value) -> Option<Label> {
    Some(Label {
        name: s(v, "/name")?,
        color: s(v, "/color")
            .unwrap_or_default()
            .trim_start_matches('#')
            .to_string(),
    })
}

fn names(v: &Value, list: &str, field: &str) -> Vec<String> {
    v.pointer(list)
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|x| s(x, field)).collect())
        .unwrap_or_default()
}

fn issue_from(kind: ProviderKind, v: &Value) -> Option<Issue> {
    let gitlab = kind == ProviderKind::Gitlab;
    // GitHub lists pull requests among issues: they have their own section.
    if !gitlab && v.get("pull_request").is_some() {
        return None;
    }
    let num = |p: &str| v.pointer(p).and_then(Value::as_u64).unwrap_or(0) as u32;
    let state = match s(v, "/state")?.as_str() {
        "open" | "opened" => IssueState::Open,
        _ => IssueState::Closed,
    };
    Some(Issue {
        number: num(if gitlab { "/iid" } else { "/number" }),
        title: s(v, "/title")?,
        url: s(v, if gitlab { "/web_url" } else { "/html_url" })?,
        state,
        author: s(
            v,
            if gitlab {
                "/author/username"
            } else {
                "/user/login"
            },
        ),
        assignees: names(v, "/assignees", if gitlab { "/username" } else { "/login" }),
        labels: v
            .pointer("/labels")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(label_from).collect())
            .unwrap_or_default(),
        comments: num(if gitlab {
            "/user_notes_count"
        } else {
            "/comments"
        }),
        updated_at: s(v, "/updated_at").unwrap_or_default(),
    })
}

const GITHUB_QUERY: &str =
    "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){\
issues(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{\
number title url state updatedAt author{login} assignees(first:10){nodes{login}} \
labels(first:10){nodes{name color}} comments{totalCount}}}}}";

fn github_issue_from(v: &Value) -> Option<Issue> {
    Some(Issue {
        number: v.pointer("/number").and_then(Value::as_u64)? as u32,
        title: s(v, "/title")?,
        url: s(v, "/url")?,
        state: if s(v, "/state").as_deref() == Some("OPEN") {
            IssueState::Open
        } else {
            IssueState::Closed
        },
        author: s(v, "/author/login"),
        assignees: names(v, "/assignees/nodes", "/login"),
        labels: v
            .pointer("/labels/nodes")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(label_from).collect())
            .unwrap_or_default(),
        comments: v
            .pointer("/comments/totalCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        updated_at: s(v, "/updatedAt").unwrap_or_default(),
    })
}

/// The 50 most recently updated open issues of the repository (pull requests left out).
pub fn list_issues(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    repo: &HostedRepo,
) -> Result<Vec<Issue>> {
    require_tracker(a)?;
    if a.kind == ProviderKind::Github {
        // GraphQL: the REST list counts pull requests in its pages.
        let url = graphql_url(a);
        let mut resp = agent
            .post(&url)
            .header("Authorization", &auth_header(a.kind, &a.login, token))
            .header("Accept", "application/json")
            .send_json(json!({
                "query": GITHUB_QUERY,
                "variables": { "owner": repo.owner, "name": repo.name },
            }))
            .map_err(|e| Error::Http(e.to_string()))?;
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(status_error(status, &url));
        }
        let v = read_body(&mut resp)?;
        if v.pointer("/data/repository").is_none_or(Value::is_null) {
            let message = s(&v, "/errors/0/message")
                .unwrap_or_else(|| "the repository was not found with this account".into());
            return Err(Error::InvalidInput(message));
        }
        return Ok(v
            .pointer("/data/repository/issues/nodes")
            .and_then(Value::as_array)
            .map(|n| n.iter().filter_map(github_issue_from).collect())
            .unwrap_or_default());
    }
    let url = format!(
        "{}?state=opened&order_by=updated_at&per_page=50&with_labels_details=true",
        issues_url(a, repo)
    );
    let v = get_json(agent, a, token, &url).map_err(|e| match e {
        Error::Http(m) if m.ends_with("answered 404") => {
            Error::InvalidInput("the repository was not found with this account".into())
        }
        other => other,
    })?;
    Ok(v.as_array()
        .map(|items| items.iter().filter_map(|i| issue_from(a.kind, i)).collect())
        .unwrap_or_default())
}

/// Opens an issue and returns it.
pub fn create_issue(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    repo: &HostedRepo,
    title: &str,
    body: &str,
) -> Result<Issue> {
    require_tracker(a)?;
    let title = title.trim();
    if title.is_empty() {
        return Err(Error::InvalidInput("an issue needs a title".into()));
    }
    let payload = match a.kind {
        ProviderKind::Gitlab => json!({ "title": title, "description": body.trim() }),
        _ => json!({ "title": title, "body": body.trim() }),
    };
    let url = issues_url(a, repo);
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .send_json(payload)
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status().as_u16();
    let v = read_body(&mut resp).unwrap_or(Value::Null);
    if matches!(status, 400 | 410 | 422) {
        let detail = s(&v, "/errors/0/message")
            .or_else(|| s(&v, "/message"))
            .or_else(|| s(&v, "/message/title/0"))
            .unwrap_or_else(|| "the provider refused the issue".into());
        return Err(Error::InvalidInput(detail));
    }
    if !(200..300).contains(&status) {
        return Err(status_error(status, &url));
    }
    issue_from(a.kind, &v).ok_or_else(|| Error::Http("unexpected answer".into()))
}

const LINK_KEY: &str = "arbor-issue";

/// Records that `branch` was started for issue `number` (`branch.<name>.arbor-issue`).
pub fn link_issue(git: &Git, repo: &Path, branch: &str, number: u32) -> Result<()> {
    validate_branch_name(branch)?;
    if number == 0 {
        return Err(Error::InvalidInput("invalid issue number".into()));
    }
    git.command([
        "config",
        "--local",
        &format!("branch.{branch}.{LINK_KEY}"),
        &number.to_string(),
    ])
    .cwd(repo)
    .run()?;
    Ok(())
}

/// Branch ↔ issue links recorded with [`link_issue`].
pub fn issue_links(git: &Git, repo: &Path) -> Result<Vec<(String, u32)>> {
    let (code, out) = git
        .command([
            "config",
            "--local",
            "--get-regexp",
            &format!(r"^branch\..*\.{LINK_KEY}$"),
        ])
        .cwd(repo)
        .run_unchecked()?;
    // Exit code 1: no link at all.
    if code != Some(0) {
        return Ok(Vec::new());
    }
    let suffix = format!(".{LINK_KEY}");
    Ok(out
        .stdout
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once(' ')?;
            let branch = key.strip_prefix("branch.")?.strip_suffix(&suffix)?;
            Some((branch.to_string(), value.trim().parse().ok()?))
        })
        .collect())
}
