//! Pull requests on GitHub (and GitHub Enterprise): find the repository behind a remote,
//! list open (and recently merged) pull requests with their checks and reviews, create one,
//! fetch one locally, read one in full, review, comment on and merge it.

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

pub(crate) fn host_name(host: &str) -> &str {
    let h = host.split_once("://").map_or(host, |(_, h)| h);
    h.split([':', '/']).next().unwrap_or(h)
}

/// The first remote (`origin` first) that points to a repository of a connected GitHub
/// account.
pub fn find_hosted_repo(
    accounts: &[Account],
    remotes: &[crate::remote::RemoteInfo],
) -> Option<HostedRepo> {
    find_repo_for(accounts, remotes, &[ProviderKind::Github])
}

/// The first remote (`origin` first) that points to a repository of a connected account of
/// one of `kinds`.
pub fn find_repo_for(
    accounts: &[Account],
    remotes: &[crate::remote::RemoteInfo],
    kinds: &[ProviderKind],
) -> Option<HostedRepo> {
    let mut ordered: Vec<_> = remotes.iter().collect();
    ordered.sort_by_key(|r| r.name != "origin");
    for r in ordered {
        let Some((host, owner, name)) = parse_remote_url(&r.fetch_url) else {
            continue;
        };
        let account = accounts.iter().find(|a| {
            let ah = host_name(&a.host).to_ascii_lowercase();
            kinds.contains(&a.kind)
                && (ah == host
                    || (a.kind == ProviderKind::Github
                        && ah == "github.com"
                        && host == "ssh.github.com"))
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum PullState {
    Open,
    Merged,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub number: u32,
    pub state: PullState,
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

pub(crate) fn graphql_url(a: &Account) -> String {
    if a.host == "https://github.com" {
        "https://api.github.com/graphql".into()
    } else {
        format!("{}/api/graphql", a.host)
    }
}

pub(crate) fn status_error(status: u16, url: &str) -> Error {
    match status {
        401 | 403 => {
            Error::AuthFailed("the provider refused this account's token: sign in again".into())
        }
        404 => Error::InvalidInput("the repository was not found with this account".into()),
        _ => Error::Http(format!("{url} answered {status}")),
    }
}

pub(crate) fn read_body(resp: &mut ureq::http::Response<ureq::Body>) -> Result<Value> {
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

pub(crate) fn s(v: &Value, p: &str) -> Option<String> {
    v.pointer(p).and_then(Value::as_str).map(str::to_string)
}

const LIST_QUERY: &str = "query($owner:String!,$name:String!){repository(owner:$owner,name:$name){\
pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{\
number title url state isDraft updatedAt headRefName headRefOid baseRefName isCrossRepository \
author{login} headRepository{nameWithOwner} \
labels(first:10){nodes{name color}} \
reviewRequests(first:10){nodes{requestedReviewer{...on User{login} ...on Team{name}}}} \
latestReviews(first:10){nodes{author{login} state}} \
commits(last:1){nodes{commit{statusCheckRollup{state}}}}}} \
merged:pullRequests(states:MERGED,first:30,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{\
number title url state isDraft updatedAt headRefName headRefOid baseRefName isCrossRepository \
author{login} headRepository{nameWithOwner}}}}}";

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
    let state = match s(v, "/state").as_deref() {
        Some("MERGED") => PullState::Merged,
        Some("CLOSED") => PullState::Closed,
        _ => PullState::Open,
    };
    Some(PullRequest {
        number: u32::try_from(v.get("number")?.as_u64()?).ok()?,
        state,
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

/// Open pull requests of a repository, most recently updated first (at most 50), then the
/// 30 most recently merged ones (with fewer details: no labels, reviews nor checks).
pub fn list_pull_requests(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
) -> Result<Vec<PullRequest>> {
    require_github(a)?;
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
    let nodes = |p: &str| {
        v.pointer(p)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(pull_from)
            .collect::<Vec<_>>()
    };
    let mut all = nodes("/data/repository/pullRequests/nodes");
    all.extend(nodes("/data/repository/merged/nodes"));
    Ok(all)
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

fn require_github(a: &Account) -> Result<()> {
    if a.kind == ProviderKind::Github {
        Ok(())
    } else {
        Err(Error::InvalidInput(
            "pull requests need a GitHub account for now".into(),
        ))
    }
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
    require_github(a)?;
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

/// A commit of a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PullCommit {
    pub sha: String,
    pub summary: String,
    /// Login when the author has an account, else the commit's author name.
    pub author: Option<String>,
    pub date: String,
}

/// A file changed by a pull request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PullFile {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    /// `added`, `deleted`, `modified`, `renamed`, `copied` or `changed`.
    pub change: String,
}

/// A conversation entry: a comment, or a review with its verdict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PullComment {
    pub author: Option<String>,
    /// Markdown, shown as plain text.
    pub body: String,
    pub date: String,
    /// The verdict, for a review.
    pub review: Option<ReviewState>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MergeMethod {
    Merge,
    Squash,
    Rebase,
}

/// Everything the pull request view shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PullDetail {
    pub pull: PullRequest,
    pub body: String,
    pub created_at: String,
    pub additions: u32,
    pub deletions: u32,
    /// `None` while the provider is still computing it.
    pub mergeable: Option<bool>,
    /// The merge methods the repository allows.
    pub merge_methods: Vec<MergeMethod>,
    /// The signed-in user opened it (and so cannot approve it).
    pub viewer_is_author: bool,
    /// Commits, oldest first (at most 100); `total_commits` counts them all.
    pub commits: Vec<PullCommit>,
    pub total_commits: u32,
    /// Changed files (at most 100); `total_files` counts them all.
    pub files: Vec<PullFile>,
    pub total_files: u32,
    /// Comments and reviews with a body, oldest first.
    pub comments: Vec<PullComment>,
}

const DETAIL_QUERY: &str = "query($owner:String!,$name:String!,$number:Int!){\
repository(owner:$owner,name:$name){mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed \
pullRequest(number:$number){number title url state isDraft updatedAt createdAt body mergeable \
viewerDidAuthor additions deletions headRefName headRefOid baseRefName isCrossRepository \
author{login} headRepository{nameWithOwner} \
labels(first:10){nodes{name color}} \
reviewRequests(first:10){nodes{requestedReviewer{...on User{login} ...on Team{name}}}} \
latestReviews(first:10){nodes{author{login} state}} \
commits(last:100){totalCount nodes{commit{oid messageHeadline authoredDate \
author{name user{login}} statusCheckRollup{state}}}} \
files(first:100){totalCount nodes{path additions deletions changeType}} \
comments(last:50){nodes{author{login} body createdAt}} \
reviews(last:50){nodes{author{login} body state submittedAt}}}}}";

fn u32_at(v: &Value, p: &str) -> u32 {
    v.pointer(p)
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

fn array<'a>(v: &'a Value, p: &str) -> &'a [Value] {
    v.pointer(p)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

/// One pull request in full.
pub fn pull_request_detail(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
    number: u32,
) -> Result<PullDetail> {
    require_github(a)?;
    let url = graphql_url(a);
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .send_json(json!({
            "query": DETAIL_QUERY,
            "variables": { "owner": owner, "name": name, "number": number },
        }))
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(status, &url));
    }
    let v = read_body(&mut resp)?;
    let repo = v.pointer("/data/repository").unwrap_or(&Value::Null);
    let pr = repo.get("pullRequest").unwrap_or(&Value::Null);
    if pr.is_null() {
        let message = s(&v, "/errors/0/message")
            .unwrap_or_else(|| format!("pull request #{number} was not found"));
        return Err(Error::InvalidInput(message));
    }
    let commit_nodes = array(pr, "/commits/nodes");
    // The list reads the checks of `commits(last:1)`: here, of the last of the 100.
    let summary = pull_from(&json!({
        "commits": { "nodes": commit_nodes.last().into_iter().collect::<Vec<_>>() },
        "number": pr.get("number"), "title": pr.get("title"), "url": pr.get("url"),
        "state": pr.get("state"), "isDraft": pr.get("isDraft"), "updatedAt": pr.get("updatedAt"),
        "headRefName": pr.get("headRefName"), "headRefOid": pr.get("headRefOid"),
        "baseRefName": pr.get("baseRefName"), "isCrossRepository": pr.get("isCrossRepository"),
        "author": pr.get("author"), "headRepository": pr.get("headRepository"),
        "labels": pr.get("labels"), "reviewRequests": pr.get("reviewRequests"),
        "latestReviews": pr.get("latestReviews"),
    }))
    .ok_or_else(|| Error::Http("unexpected answer for the pull request".into()))?;

    let mut merge_methods = Vec::new();
    for (field, method) in [
        ("mergeCommitAllowed", MergeMethod::Merge),
        ("squashMergeAllowed", MergeMethod::Squash),
        ("rebaseMergeAllowed", MergeMethod::Rebase),
    ] {
        if repo.get(field).and_then(Value::as_bool).unwrap_or(false) {
            merge_methods.push(method);
        }
    }
    let commits = commit_nodes
        .iter()
        .filter_map(|c| {
            Some(PullCommit {
                sha: s(c, "/commit/oid")?,
                summary: s(c, "/commit/messageHeadline").unwrap_or_default(),
                author: s(c, "/commit/author/user/login").or_else(|| s(c, "/commit/author/name")),
                date: s(c, "/commit/authoredDate").unwrap_or_default(),
            })
        })
        .collect();
    let files = array(pr, "/files/nodes")
        .iter()
        .filter_map(|f| {
            Some(PullFile {
                path: s(f, "/path")?,
                additions: u32_at(f, "/additions"),
                deletions: u32_at(f, "/deletions"),
                change: s(f, "/changeType").unwrap_or_default().to_ascii_lowercase(),
            })
        })
        .collect();
    let mut comments: Vec<PullComment> = array(pr, "/comments/nodes")
        .iter()
        .map(|c| PullComment {
            author: s(c, "/author/login"),
            body: s(c, "/body").unwrap_or_default(),
            date: s(c, "/createdAt").unwrap_or_default(),
            review: None,
        })
        .collect();
    for r in array(pr, "/reviews/nodes") {
        let review = match s(r, "/state").as_deref() {
            Some("APPROVED") => ReviewState::Approved,
            Some("CHANGES_REQUESTED") => ReviewState::ChangesRequested,
            Some("COMMENTED") => ReviewState::Commented,
            _ => continue,
        };
        let body = s(r, "/body").unwrap_or_default();
        // A bare "commented" review is the envelope of line comments: nothing to show.
        if review == ReviewState::Commented && body.trim().is_empty() {
            continue;
        }
        comments.push(PullComment {
            author: s(r, "/author/login"),
            body,
            date: s(r, "/submittedAt").unwrap_or_default(),
            review: Some(review),
        });
    }
    // ISO 8601 UTC dates sort as text.
    comments.sort_by(|x, y| x.date.cmp(&y.date));

    Ok(PullDetail {
        pull: summary,
        body: s(pr, "/body").unwrap_or_default(),
        created_at: s(pr, "/createdAt").unwrap_or_default(),
        additions: u32_at(pr, "/additions"),
        deletions: u32_at(pr, "/deletions"),
        mergeable: match s(pr, "/mergeable").as_deref() {
            Some("MERGEABLE") => Some(true),
            Some("CONFLICTING") => Some(false),
            _ => None,
        },
        merge_methods,
        viewer_is_author: pr
            .get("viewerDidAuthor")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        commits,
        total_commits: u32_at(pr, "/commits/totalCount"),
        files,
        total_files: u32_at(pr, "/files/totalCount"),
        comments,
    })
}

/// A review verdict to submit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ReviewEvent {
    Approve,
    RequestChanges,
    Comment,
}

/// Sends a REST request with a JSON body and maps the usual refusals.
#[derive(Clone, Copy)]
enum Method {
    Post,
    Put,
    Patch,
}

fn rest(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    method: Method,
    url: &str,
    body: Value,
) -> Result<Value> {
    let auth = auth_header(a.kind, &a.login, token);
    let rq = match method {
        Method::Post => agent.post(url),
        Method::Put => agent.put(url),
        Method::Patch => agent.patch(url),
    };
    let mut resp = rq
        .header("Authorization", &auth)
        .header("Accept", "application/vnd.github+json")
        .send_json(body)
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status().as_u16();
    let v = read_body(&mut resp).unwrap_or(Value::Null);
    if matches!(status, 405 | 409 | 422) {
        let detail = s(&v, "/errors/0/message")
            .or_else(|| s(&v, "/errors/0"))
            .or_else(|| s(&v, "/message"))
            .unwrap_or_else(|| "the provider refused the request".into());
        return Err(Error::InvalidInput(detail));
    }
    if !(200..300).contains(&status) {
        return Err(status_error(status, url));
    }
    Ok(v)
}

/// Approves, requests changes on, or comments on a pull request (a body is needed for the
/// last two).
#[allow(clippy::too_many_arguments)]
pub fn review_pull_request(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
    number: u32,
    event: ReviewEvent,
    body: &str,
) -> Result<()> {
    require_github(a)?;
    let body = body.trim();
    if event != ReviewEvent::Approve && body.is_empty() {
        return Err(Error::InvalidInput("write what should change".into()));
    }
    let event = match event {
        ReviewEvent::Approve => "APPROVE",
        ReviewEvent::RequestChanges => "REQUEST_CHANGES",
        ReviewEvent::Comment => "COMMENT",
    };
    let url = format!(
        "{}/repos/{owner}/{name}/pulls/{number}/reviews",
        a.kind.api_base(&a.host)
    );
    let mut payload = json!({ "event": event });
    if !body.is_empty() {
        payload["body"] = json!(body);
    }
    rest(agent, a, token, Method::Post, &url, payload).map(|_| ())
}

/// Adds a comment to a pull request's conversation.
pub fn comment_pull_request(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
    number: u32,
    body: &str,
) -> Result<()> {
    require_github(a)?;
    let body = body.trim();
    if body.is_empty() {
        return Err(Error::InvalidInput("the comment is empty".into()));
    }
    let url = format!(
        "{}/repos/{owner}/{name}/issues/{number}/comments",
        a.kind.api_base(&a.host)
    );
    rest(agent, a, token, Method::Post, &url, json!({ "body": body })).map(|_| ())
}

/// Merges a pull request, only if its head is still `head_sha` (what the user saw).
#[allow(clippy::too_many_arguments)]
pub fn merge_pull_request(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
    number: u32,
    method: MergeMethod,
    head_sha: &str,
) -> Result<()> {
    require_github(a)?;
    if head_sha.len() < 40 || !head_sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(Error::InvalidInput(format!("invalid commit: {head_sha}")));
    }
    let method = match method {
        MergeMethod::Merge => "merge",
        MergeMethod::Squash => "squash",
        MergeMethod::Rebase => "rebase",
    };
    let url = format!(
        "{}/repos/{owner}/{name}/pulls/{number}/merge",
        a.kind.api_base(&a.host)
    );
    rest(
        agent,
        a,
        token,
        Method::Put,
        &url,
        json!({ "merge_method": method, "sha": head_sha }),
    )
    .map(|_| ())
}

/// Branches nobody should delete as "the branch of a merged pull request".
const KEPT_BRANCHES: [&str; 4] = ["main", "master", "develop", "trunk"];

fn is_full_sha(sha: &str) -> bool {
    sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit())
}

/// Of `candidates` (local branch, merged pull request head), the branches that still point
/// at that head or at one of its ancestors: deleting them loses no work. A branch reused for
/// new commits since, a head missing locally, or a long-lived branch is left out.
pub fn branches_within_heads(
    git: &Git,
    repo: &Path,
    candidates: &[(String, String)],
) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for (branch, head) in candidates {
        if KEPT_BRANCHES.contains(&branch.as_str())
            || crate::repo::validate_branch_name(branch).is_err()
            || !is_full_sha(head)
        {
            continue;
        }
        let Ok(tip) = git
            .command([
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ])
            .cwd(repo)
            .run()
        else {
            continue;
        };
        let tip = tip.stdout.trim().to_string();
        let within = tip.eq_ignore_ascii_case(head)
            || matches!(
                git.command(["merge-base", "--is-ancestor", &tip, head])
                    .cwd(repo)
                    .run_unchecked(),
                Ok((Some(0), _))
            );
        if within {
            out.push(branch.clone());
        }
    }
    Ok(out)
}

/// Deletes `remote/branch` on the remote only while it still points at `expected_sha`
/// (`--force-with-lease`): new commits pushed there since the merge keep it alive.
pub fn delete_remote_branch_at(
    git: &Git,
    repo: &Path,
    remote_branch: &str,
    expected_sha: &str,
    cancel: &CancelToken,
) -> Result<()> {
    let (remote, branch) = remote_branch
        .split_once('/')
        .ok_or_else(|| Error::InvalidInput(format!("not a remote branch: {remote_branch}")))?;
    if remote.is_empty() || remote.starts_with('-') || remote.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid remote: {remote}")));
    }
    crate::repo::validate_branch_name(branch)?;
    if KEPT_BRANCHES.contains(&branch) {
        return Err(Error::InvalidInput(format!("{branch} is kept")));
    }
    if !is_full_sha(expected_sha) {
        return Err(Error::InvalidInput(format!(
            "invalid commit: {expected_sha}"
        )));
    }
    let lease = format!("--force-with-lease=refs/heads/{branch}:{expected_sha}");
    match crate::remote::network(
        git,
        repo,
        &["push", &lease, remote, &format!(":refs/heads/{branch}")],
        cancel,
        |_| {},
    ) {
        Err(Error::PushRejected(_)) => Err(Error::InvalidInput(format!(
            "{remote_branch} has new commits since the merge: it was kept"
        ))),
        other => other.map(|_| ()),
    }
}

/// Changes the branch a pull request merges into (restacking after the one below merged).
#[allow(clippy::too_many_arguments)]
pub fn retarget_pull_request(
    agent: &ureq::Agent,
    a: &Account,
    token: &str,
    owner: &str,
    name: &str,
    number: u32,
    base: &str,
) -> Result<()> {
    require_github(a)?;
    crate::repo::validate_branch_name(base)?;
    let url = format!(
        "{}/repos/{owner}/{name}/pulls/{number}",
        a.kind.api_base(&a.host)
    );
    rest(
        agent,
        a,
        token,
        Method::Patch,
        &url,
        json!({ "base": base }),
    )
    .map(|_| ())
}

fn is_ancestor(git: &Git, repo: &Path, a: &str, b: &str) -> bool {
    matches!(
        git.command(["merge-base", "--is-ancestor", a, b])
            .cwd(repo)
            .run_unchecked(),
        Ok((Some(0), _))
    )
}

fn resolve(git: &Git, repo: &Path, rev: &str) -> Option<String> {
    git.command([
        "rev-parse",
        "--verify",
        "--quiet",
        &format!("{rev}^{{commit}}"),
    ])
    .cwd(repo)
    .run()
    .ok()
    .map(|o| o.stdout.trim().to_string())
    .filter(|s| !s.is_empty())
}

/// The base a new pull request for `head` should target: of `candidates` (full ref names,
/// the default branch first, then the branches of open pull requests), the one `head` was
/// built on most recently, i.e. the ancestor with the fewest commits in between. A branch
/// built on another pull request's branch gets that branch: the new one is stacked on it.
pub fn nearest_base(
    git: &Git,
    repo: &Path,
    head: &str,
    candidates: &[String],
) -> Result<Option<String>> {
    let Some(tip) = resolve(git, repo, &format!("refs/heads/{head}")) else {
        return Ok(None);
    };
    let mut best: Option<(u64, &String)> = None;
    for c in candidates {
        if !c.starts_with("refs/") || c.contains("..") {
            continue;
        }
        let Some(at) = resolve(git, repo, c) else {
            continue;
        };
        if at == tip || !is_ancestor(git, repo, &at, &tip) {
            continue;
        }
        let count = git
            .command(["rev-list", "--count", &format!("{at}..{tip}")])
            .cwd(repo)
            .run()?
            .stdout
            .trim()
            .parse::<u64>()
            .unwrap_or(u64::MAX);
        if best.is_none_or(|(n, _)| count < n) {
            best = Some((count, c));
        }
    }
    Ok(best.map(|(_, c)| c.clone()))
}

/// A merged pull request a local branch is still built on, after a squash or rebase merge
/// rewrote its commits: of `candidates` (number, merged head, ref the merge went into, e.g.
/// `refs/remotes/origin/main`), the first whose head is in `branch` but not in that ref.
/// Restacking replays the branch's own commits on that ref.
pub fn stale_stack_base(
    git: &Git,
    repo: &Path,
    branch: &str,
    candidates: &[(u32, String, String)],
) -> Result<Option<u32>> {
    crate::repo::validate_branch_name(branch)?;
    let Some(tip) = resolve(git, repo, &format!("refs/heads/{branch}")) else {
        return Ok(None);
    };
    for (number, head, into) in candidates {
        if !is_full_sha(head) || !into.starts_with("refs/") || into.contains("..") {
            continue;
        }
        if resolve(git, repo, head).is_none() || resolve(git, repo, into).is_none() {
            continue;
        }
        if head != &tip && is_ancestor(git, repo, head, &tip) && !is_ancestor(git, repo, head, into)
        {
            return Ok(Some(*number));
        }
    }
    Ok(None)
}
