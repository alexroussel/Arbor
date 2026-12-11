//! Pull requests on GitHub (and GitHub Enterprise): find the repository behind a remote,
//! list open pull requests with their checks and reviews, create one, fetch one locally.

use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

use crate::git_exec::{CancelToken, Git, Progress};
use crate::hosting::{auth_header, Account, ProviderKind};
use crate::{Error, Result};

/// A repository on a provider, as named by one of the local remotes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HostedRepo {
    /// The connected account that reaches it.
    pub account_id: u32,
    pub kind: ProviderKind,
    /// The local remote that points to it.
    pub remote: String,
    pub owner: String,
    pub name: String,
    /// Its web page.
    pub web_url: String,
}

/// Host name, owner and repository name of a remote URL (`git@host:owner/repo.git`,
/// `ssh://git@host:22/owner/repo`, `https://user@host/owner/repo.git`), or `None` for a
/// local path.
pub fn parse_remote_url(url: &str) -> Option<(String, String, String)> {
    let url = url.trim();
    let (host, path) = if let Some((scheme, rest)) = url.split_once("://") {
        if !matches!(scheme, "https" | "http" | "ssh" | "git") {
            return None;
        }
        let (authority, path) = rest.split_once('/')?;
        let host = authority.rsplit('@').next()?;
        let host = host.split(':').next()?;
        (host.to_string(), path.to_string())
    } else {
        // scp-like `user@host:path`; `C:/repo` is a Windows path.
        let (left, path) = url.split_once(':')?;
        if left.len() <= 1 || left.contains('/') || path.starts_with('/') {
            return None;
        }
        (left.rsplit('@').next()?.to_string(), path.to_string())
    };
    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let (owner, name) = path.rsplit_once('/')?;
    let ok = |s: &str| {
        !s.is_empty()
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_./".contains(c))
    };
    if host.is_empty() || !ok(owner) || !ok(name) || name.contains('/') {
        return None;
    }
    Some((
        host.to_ascii_lowercase(),
        owner.to_string(),
        name.to_string(),
    ))
}

fn host_name(host: &str) -> &str {
    let h = host.split_once("://").map_or(host, |(_, h)| h);
    h.split([':', '/']).next().unwrap_or(h)
}

/// The first remote (`origin` first) that points to a repository of a connected GitHub
/// account.
pub fn find_hosted_repo(
    accounts: &[Account],
    remotes: &[crate::remote::RemoteInfo],
) -> Option<HostedRepo> {
    let mut ordered: Vec<_> = remotes.iter().collect();
    ordered.sort_by_key(|r| r.name != "origin");
    for r in ordered {
        let Some((host, owner, name)) = parse_remote_url(&r.fetch_url) else {
            continue;
        };
        let account = accounts.iter().find(|a| {
            let ah = host_name(&a.host).to_ascii_lowercase();
            a.kind == ProviderKind::Github
                && (ah == host || (ah == "github.com" && host == "ssh.github.com"))
        });
        if let Some(a) = account {
            return Some(HostedRepo {
                account_id: a.id,
                kind: a.kind,
                remote: r.name.clone(),
                web_url: format!("{}/{owner}/{name}", a.host),
                owner,
                name,
            });
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ChecksState {
    Success,
    Failure,
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ReviewState {
    Requested,
    Approved,
    ChangesRequested,
    Commented,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Reviewer {
    /// User login, or team name.
    pub name: String,
    pub state: ReviewState,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Label {
    pub name: String,
    /// Hex color without `#`.
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u32,
    pub title: String,
    pub url: String,
    pub author: Option<String>,
    pub draft: bool,
    pub head_branch: String,
    /// `owner/name` of the head repository when it is a fork.
    pub head_fork: Option<String>,
    pub head_sha: String,
    pub base_branch: String,
    pub labels: Vec<Label>,
    pub reviewers: Vec<Reviewer>,
    pub checks: Option<ChecksState>,
    pub updated_at: String,
}

fn graphql_url(a: &Account) -> String {
    if a.host == "https://github.com" {
        "https://api.github.com/graphql".into()
    } else {
        format!("{}/api/graphql", a.host)
    }
}

fn status_error(status: u16, url: &str) -> Error {
    match status {
        401 | 403 => {
            Error::AuthFailed("the provider refused this account's token: sign in again".into())
        }
        404 => Error::InvalidInput("the repository was not found with this account".into()),
        _ => Error::Http(format!("{url} answered {status}")),
    }
}

fn read_body(resp: &mut ureq::http::Response<ureq::Body>) -> Result<Value> {
    let text = resp
        .body_mut()
        .with_config()
        .limit(8 * 1024 * 1024)
        .read_to_string()
        .map_err(|e| Error::Http(e.to_string()))?;
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|e| Error::Http(format!("unexpected answer: {e}")))
}

fn s(v: &Value, p: &str) -> Option<String> {
    v.pointer(p).and_then(Value::as_str).map(str::to_string)
}

const LIST_QUERY: &str = "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){\
pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{\
number title url isDraft updatedAt headRefName headRefOid baseRefName isCrossRepository \
author{login} headRepository{nameWithOwner} \
labels(first:10){nodes{name color}} \
reviewRequests(first:10){nodes{requestedReviewer{...on User{login} ...on Team{name}}}} \
latestReviews(first:10){nodes{author{login} state}} \
commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}";

fn pull_from(v: &Value) -> Option<PullRequest> {
    let nodes = |p: &str| {
        v.pointer(p)
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let mut reviewers: Vec<Reviewer> = Vec::new();
    for r in nodes("/latestReviews/nodes") {
        let state = match s(&r, "/state").as_deref() {
            Some("APPROVED") => ReviewState::Approved,
            Some("CHANGES_REQUESTED") => ReviewState::ChangesRequested,
            Some("COMMENTED") => ReviewState::Commented,
            _ => continue,
        };
        if let Some(name) = s(&r, "/author/login") {
            reviewers.push(Reviewer { name, state });
        }
    }
    for r in nodes("/reviewRequests/nodes") {
        let name = s(&r, "/requestedReviewer/login").or_else(|| s(&r, "/requestedReviewer/name"));
        if let Some(name) = name.filter(|n| !reviewers.iter().any(|x| &x.name == n)) {
            reviewers.push(Reviewer {
                name,
                state: ReviewState::Requested,
            });
        }
    }
    let checks = match s(v, "/commits/nodes/0/commit/statusCheckRollup/state").as_deref() {
        Some("SUCCESS") => Some(ChecksState::Success),
        Some("FAILURE" | "ERROR") => Some(ChecksState::Failure),
        Some("PENDING" | "EXPECTED") => Some(ChecksState::Pending),
        _ => None,
    };
    let cross = v
        .get("isCrossRepository")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Some(PullRequest {
        number: u32::try_from(v.get("number")?.as_u64()?).ok()?,
        title: s(v, "/title")?,
        url: s(v, "/url")?,
        author: s(v, "/author/login"),
        draft: v.get("isDraft").and_then(Value::as_bool).unwrap_or(false),
        head_branch: s(v, "/headRefName")?,
        head_fork: if cross {
            s(v, "/headRepository/nameWithOwner")
        } else {
            None
        },
        head_sha: s(v, "/headRefOid").unwrap_or_default(),
        base_branch: s(v, "/baseRefName")?,
        labels: nodes("/labels/nodes")
            .iter()
            .filter_map(|l| {
                Some(Label {
                    name: s(l, "/name")?,
                    color: s(l, "/color")
                        .filter(|c| c.len() == 6 && c.chars().all(|x| x.is_ascii_hexdigit()))
                        .unwrap_or_else(|| "888888".into()),
                })
            })
            .collect(),
        reviewers,
        checks,
        updated_at: s(v, "/updatedAt").unwrap_or_default(),
    })
}

/// Open pull requests of a repository, most recently updated first (at most 50).
pub fn list_pull_requests(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
) -> Result<Vec<PullRequest>> {
    if a.kind != ProviderKind::Github {
        return Err(Error::InvalidInput(
            "pull requests need a GitHub account for now".into(),
        ));
    }
    let url = graphql_url(a);
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .send_json(json!({ "query": LIST_QUERY, "variables": { "owner": owner, "name": name } }))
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
    Ok(v.pointer("/data/repository/pullRequests/nodes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(pull_from)
        .collect())
}

/// A pull request that was just opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CreatedPull {
    pub number: u32,
    pub url: String,
}

/// What to open: `head` is a branch of the same repository, already pushed.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NewPull {
    pub head: String,
    pub base: String,
    pub title: String,
    pub body: String,
    pub draft: bool,
}

/// Opens a pull request.
pub fn create_pull_request(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
    pr: &NewPull,
) -> Result<CreatedPull> {
    if a.kind != ProviderKind::Github {
        return Err(Error::InvalidInput(
            "pull requests need a GitHub account for now".into(),
        ));
    }
    let title = pr.title.trim();
    if title.is_empty() {
        return Err(Error::InvalidInput("the pull request needs a title".into()));
    }
    crate::repo::validate_branch_name(&pr.head)?;
    crate::repo::validate_branch_name(&pr.base)?;
    if pr.head == pr.base {
        return Err(Error::InvalidInput("pick two different branches".into()));
    }
    let url = format!("{}/repos/{owner}/{name}/pulls", a.kind.api_base(&a.host));
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/vnd.github+json")
        .send_json(json!({
            "title": title,
            "head": pr.head,
            "base": pr.base,
            "body": pr.body,
            "draft": pr.draft,
        }))
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status().as_u16();
    let v = read_body(&mut resp).unwrap_or(Value::Null);
    if status == 422 {
        let detail = s(&v, "/errors/0/message")
            .or_else(|| s(&v, "/message"))
            .unwrap_or_else(|| "the provider refused the pull request".into());
        return Err(Error::InvalidInput(detail));
    }
    if !(200..300).contains(&status) {
        return Err(status_error(status, &url));
    }
    let number = v
        .get("number")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok());
    match (number, s(&v, "/html_url")) {
        (Some(number), Some(url)) => Ok(CreatedPull { number, url }),
        _ => Err(Error::Http(
            "unexpected answer to the new pull request".into(),
        )),
    }
}

/// Fetches a pull request's head into local branch `branch` (created, or fast-forwarded
/// when it exists), so a pull request from a fork can be checked out.
pub fn fetch_pull_request(
    git: &Git,
    repo: &Path,
    remote: &str,
    number: u32,
    branch: &str,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<()> {
    crate::repo::validate_branch_name(branch)?;
    if remote.is_empty() || remote.starts_with('-') || remote.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid remote: {remote}")));
    }
    let refspec = format!("refs/pull/{number}/head:refs/heads/{branch}");
    match crate::remote::network(
        git,
        repo,
        &["fetch", "--progress", remote, &refspec],
        cancel,
        on_progress,
    ) {
        Err(Error::PushRejected(_)) => Err(Error::NotFastForward(branch.to_string())),
        Err(Error::GitFailed { stderr, .. }) if stderr.contains("non-fast-forward") => {
            Err(Error::NotFastForward(branch.to_string()))
        }
        other => other.map(|_| ()),
    }
}
