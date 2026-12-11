//! The inbox: open pull requests and issues that concern the signed-in user, across every
//! repository of a connected GitHub, GitLab or Jira Cloud account, sorted into groups by what
//! they wait for.

use std::path::PathBuf;

use serde::Serialize;
use serde_json::{json, Value};

use crate::hosting::{auth_header, get_json, Account, ProviderKind};
use crate::issues::JiraLink;
use crate::pulls::ChecksState;
use crate::pulls::{graphql_url, host_name, parse_remote_url, read_body, s, status_error};
use crate::remote::RemoteInfo;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum InboxKind {
    Pull,
    Issue,
}

/// What an item waits for, in the order the inbox shows the groups.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum InboxGroup {
    /// Someone asked for the user's review.
    NeedsReview,
    /// The user's pull request: a reviewer asked for changes.
    ChangesRequested,
    /// The user's pull request: its checks fail.
    ChecksFailing,
    /// The user's pull request: approved.
    ReadyToMerge,
    /// The user's pull request: waiting for reviews.
    WaitingForReview,
    /// The user's draft pull request.
    Draft,
    /// An issue assigned to the user.
    Assigned,
    /// Another pull request the user took part in.
    Involved,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct InboxItem {
    /// Stable across refreshes, for pins and snoozes: `github:github.com/owner/name#12`,
    /// `jira:team.atlassian.net/ORC-12`.
    pub id: String,
    pub kind: InboxKind,
    pub group: InboxGroup,
    pub account_id: u32,
    pub provider: ProviderKind,
    /// `owner/name` (GitLab: the full project path), or the Jira project key.
    pub repo: String,
    /// `12`, or `ORC-12` on Jira.
    pub key: String,
    pub title: String,
    pub url: String,
    pub author: Option<String>,
    pub draft: bool,
    pub checks: Option<ChecksState>,
    pub comments: u32,
    pub updated_at: String,
    /// A local clone known to Arbor, if any.
    pub local_path: Option<String>,
    /// Its remote that points to the item's repository.
    pub local_remote: Option<String>,
}

fn base_item(
    a: &Account,
    kind: InboxKind,
    group: InboxGroup,
    repo: String,
    key: String,
) -> InboxItem {
    let host = host_name(&a.host).to_ascii_lowercase();
    let id = match a.kind {
        ProviderKind::Jira => format!("jira:{host}/{key}"),
        _ => format!("{}:{host}/{repo}#{key}", a.kind.as_str()),
    };
    InboxItem {
        id,
        kind,
        group,
        account_id: a.id,
        provider: a.kind,
        repo,
        key,
        title: String::new(),
        url: String::new(),
        author: None,
        draft: false,
        checks: None,
        comments: 0,
        updated_at: String::new(),
        local_path: None,
        local_remote: None,
    }
}

fn count(v: &Value, p: &str) -> u32 {
    v.pointer(p).and_then(Value::as_u64).unwrap_or(0) as u32
}

/// Open pull requests and issues of the account that concern its user, newest first in each
/// group. Providers without an inbox (Bitbucket, Azure DevOps, Gitea) give an empty list.
pub fn inbox(agent: &ureq::Agent, a: &Account, token: &str) -> Result<Vec<InboxItem>> {
    let mut items = match a.kind {
        ProviderKind::Github => github(agent, a, token)?,
        ProviderKind::Gitlab => gitlab(agent, a, token)?,
        ProviderKind::Jira => jira(agent, a, token)?,
        _ => Vec::new(),
    };
    // An item found by two searches keeps its first (most pressing) group.
    let mut seen = std::collections::HashSet::new();
    items.retain(|i| seen.insert(i.id.clone()));
    items.sort_by(|x, y| x.group.cmp(&y.group).then(y.updated_at.cmp(&x.updated_at)));
    Ok(items)
}

const PR_FIELDS: &str = "...on PullRequest{number title url isDraft updatedAt reviewDecision \
author{login} repository{nameWithOwner} comments{totalCount} \
commits(last:1){nodes{commit{statusCheckRollup{state}}}}}";

fn github_query() -> String {
    let search = |alias: &str, q: &str, n: u32, fields: &str| {
        format!(
            "{alias}:search(type:ISSUE,first:{n},query:\"{q} archived:false sort:updated-desc\"){{nodes{{{fields}}}}}"
        )
    };
    let issue = "...on Issue{number title url updatedAt author{login} \
repository{nameWithOwner} comments{totalCount}}";
    format!(
        "query{{{} {} {} {}}}",
        search(
            "review",
            "is:open is:pr review-requested:@me",
            50,
            PR_FIELDS
        ),
        search("mine", "is:open is:pr author:@me", 50, PR_FIELDS),
        search("assigned", "is:open is:issue assignee:@me", 50, issue),
        search(
            "involved",
            "is:open is:pr involves:@me -author:@me",
            30,
            PR_FIELDS
        ),
    )
}

fn github_checks(v: &Value) -> Option<ChecksState> {
    match s(v, "/commits/nodes/0/commit/statusCheckRollup/state").as_deref() {
        Some("SUCCESS") => Some(ChecksState::Success),
        Some("FAILURE" | "ERROR") => Some(ChecksState::Failure),
        Some("PENDING" | "EXPECTED") => Some(ChecksState::Pending),
        _ => None,
    }
}

/// The group of the user's own pull request.
fn own_group(draft: bool, checks: Option<ChecksState>, decision: Option<&str>) -> InboxGroup {
    if draft {
        InboxGroup::Draft
    } else if checks == Some(ChecksState::Failure) {
        InboxGroup::ChecksFailing
    } else if decision == Some("CHANGES_REQUESTED") {
        InboxGroup::ChangesRequested
    } else if decision == Some("APPROVED") {
        InboxGroup::ReadyToMerge
    } else {
        InboxGroup::WaitingForReview
    }
}

fn github_item(a: &Account, search: &str, v: &Value) -> Option<InboxItem> {
    let number = v.pointer("/number").and_then(Value::as_u64)?;
    let repo = s(v, "/repository/nameWithOwner")?;
    let draft = v
        .pointer("/isDraft")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let checks = github_checks(v);
    let (kind, group) = match search {
        "review" => (InboxKind::Pull, InboxGroup::NeedsReview),
        "mine" => (
            InboxKind::Pull,
            own_group(draft, checks, s(v, "/reviewDecision").as_deref()),
        ),
        "assigned" => (InboxKind::Issue, InboxGroup::Assigned),
        _ => (InboxKind::Pull, InboxGroup::Involved),
    };
    let mut item = base_item(a, kind, group, repo, number.to_string());
    item.title = s(v, "/title")?;
    item.url = s(v, "/url")?;
    item.author = s(v, "/author/login");
    item.draft = draft;
    item.checks = checks;
    item.comments = count(v, "/comments/totalCount");
    item.updated_at = s(v, "/updatedAt").unwrap_or_default();
    Some(item)
}

fn github(agent: &ureq::Agent, a: &Account, token: &str) -> Result<Vec<InboxItem>> {
    let url = graphql_url(a);
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .send_json(json!({ "query": github_query() }))
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(status, &url));
    }
    let v = read_body(&mut resp)?;
    if v.pointer("/data").is_none_or(Value::is_null) {
        let message = s(&v, "/errors/0/message").unwrap_or_else(|| "unexpected answer".into());
        return Err(Error::Http(message));
    }
    let mut items = Vec::new();
    for search in ["review", "mine", "assigned", "involved"] {
        let nodes = v
            .pointer(&format!("/data/{search}/nodes"))
            .and_then(Value::as_array);
        items.extend(
            nodes
                .into_iter()
                .flatten()
                .filter_map(|n| github_item(a, search, n)),
        );
    }
    Ok(items)
}

/// `group/sub/project` from a GitLab reference such as `group/sub/project!12`.
fn gitlab_project(v: &Value, sep: char) -> Option<String> {
    let full = s(v, "/references/full")?;
    let (project, _) = full.rsplit_once(sep)?;
    Some(project.to_string()).filter(|p| !p.is_empty())
}

fn gitlab_item(a: &Account, kind: InboxKind, group: InboxGroup, v: &Value) -> Option<InboxItem> {
    let iid = v.pointer("/iid").and_then(Value::as_u64)?;
    let sep = if kind == InboxKind::Pull { '!' } else { '#' };
    let mut item = base_item(a, kind, group, gitlab_project(v, sep)?, iid.to_string());
    item.title = s(v, "/title")?;
    item.url = s(v, "/web_url")?;
    item.author = s(v, "/author/username");
    item.draft = v
        .pointer("/draft")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    item.comments = count(v, "/user_notes_count");
    item.updated_at = s(v, "/updated_at").unwrap_or_default();
    Some(item)
}

fn gitlab_own_group(v: &Value) -> InboxGroup {
    let draft = v
        .pointer("/draft")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    match s(v, "/detailed_merge_status").as_deref() {
        _ if draft => InboxGroup::Draft,
        Some("ci_must_pass") => InboxGroup::ChecksFailing,
        Some("requested_changes") => InboxGroup::ChangesRequested,
        Some("mergeable") => InboxGroup::ReadyToMerge,
        _ => InboxGroup::WaitingForReview,
    }
}

fn gitlab(agent: &ureq::Agent, a: &Account, token: &str) -> Result<Vec<InboxItem>> {
    let api = a.kind.api_base(&a.host);
    let list = |query: &str| -> Result<Vec<Value>> {
        let v = get_json(agent, a, token, &format!("{api}{query}"))?;
        Ok(v.as_array().cloned().unwrap_or_default())
    };
    let user = urlencode(&a.login);
    let mut items = Vec::new();
    for mr in list(&format!(
        "/merge_requests?state=opened&scope=all&reviewer_username={user}&order_by=updated_at&per_page=50"
    ))? {
        items.extend(gitlab_item(a, InboxKind::Pull, InboxGroup::NeedsReview, &mr));
    }
    for mr in
        list("/merge_requests?state=opened&scope=created_by_me&order_by=updated_at&per_page=50")?
    {
        items.extend(gitlab_item(a, InboxKind::Pull, gitlab_own_group(&mr), &mr));
    }
    for issue in list("/issues?state=opened&scope=assigned_to_me&order_by=updated_at&per_page=50")?
    {
        items.extend(gitlab_item(
            a,
            InboxKind::Issue,
            InboxGroup::Assigned,
            &issue,
        ));
    }
    Ok(items)
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn jira(agent: &ureq::Agent, a: &Account, token: &str) -> Result<Vec<InboxItem>> {
    let url = format!("{}/search/jql", a.kind.api_base(&a.host));
    let mut resp = agent
        .post(&url)
        .header("Authorization", &auth_header(a.kind, &a.login, token))
        .header("Accept", "application/json")
        .send_json(json!({
            "jql": "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
            "maxResults": 50,
            "fields": ["summary", "project", "reporter", "comment", "updated"],
        }))
        .map_err(|e| Error::Http(e.to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(status_error(status, &url));
    }
    let v = read_body(&mut resp)?;
    let issues = v.pointer("/issues").and_then(Value::as_array);
    Ok(issues
        .into_iter()
        .flatten()
        .filter_map(|i| {
            let key = s(i, "/key").filter(|k| crate::issues::is_issue_key(k))?;
            let f = i.get("fields")?;
            let project = s(f, "/project/key")
                .or_else(|| key.rsplit_once('-').map(|(p, _)| p.to_string()))?;
            let mut item = base_item(a, InboxKind::Issue, InboxGroup::Assigned, project, key);
            item.url = format!("{}/browse/{}", a.host, item.key);
            item.title = s(f, "/summary")?;
            item.author = s(f, "/reporter/displayName");
            item.comments = count(f, "/comment/total");
            item.updated_at = s(f, "/updated").unwrap_or_default();
            Some(item)
        })
        .collect())
}

/// A repository known to Arbor: its remotes and the Jira project chosen for it.
pub struct LocalRepo {
    pub path: PathBuf,
    pub remotes: Vec<RemoteInfo>,
    pub jira: Option<JiraLink>,
}

/// Points each item to a local clone of its repository (the first one, in the order given),
/// so the inbox can open it in Arbor.
pub fn attach_local(items: &mut [InboxItem], accounts: &[Account], repos: &[LocalRepo]) {
    for item in items.iter_mut() {
        let Some(a) = accounts.iter().find(|a| a.id == item.account_id) else {
            continue;
        };
        let host = host_name(&a.host).to_ascii_lowercase();
        for repo in repos {
            let found = if a.kind == ProviderKind::Jira {
                repo.jira
                    .as_ref()
                    .filter(|l| {
                        host_name(&l.site).eq_ignore_ascii_case(&host) && l.project == item.repo
                    })
                    .map(|_| None)
            } else {
                let mut remotes: Vec<_> = repo.remotes.iter().collect();
                remotes.sort_by_key(|r| r.name != "origin");
                remotes
                    .into_iter()
                    .find(|r| {
                        parse_remote_url(&r.fetch_url).is_some_and(|(h, owner, name)| {
                            let same_host = h == host
                                || (a.kind == ProviderKind::Github
                                    && host == "github.com"
                                    && h == "ssh.github.com");
                            same_host && format!("{owner}/{name}").eq_ignore_ascii_case(&item.repo)
                        })
                    })
                    .map(|r| Some(r.name.clone()))
            };
            if let Some(remote) = found {
                item.local_path = Some(repo.path.to_string_lossy().into_owned());
                item.local_remote = remote;
                break;
            }
        }
    }
}

/// An account whose items could not be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct InboxFailure {
    pub account_id: u32,
    pub message: String,
}

/// Items of every connected account, and the accounts that failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Inbox {
    pub items: Vec<InboxItem>,
    pub failures: Vec<InboxFailure>,
}

/// Whether the account kind has an inbox.
pub fn has_inbox(kind: ProviderKind) -> bool {
    matches!(
        kind,
        ProviderKind::Github | ProviderKind::Gitlab | ProviderKind::Jira
    )
}
