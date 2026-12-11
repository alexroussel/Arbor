//! Issues of the hosted repository (GitHub, GitLab) or of a Jira Cloud project, and the link
//! between a local branch and the issue it was started for.

use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

use crate::git_exec::Git;
use crate::hosting::{auth_header, get_json, Account, ProviderKind};
use crate::pulls::{graphql_url, read_body, s, status_error, HostedRepo, Label};
use crate::remote::RemoteInfo;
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
    /// `28` on GitHub and GitLab (`iid`), `ORC-12` on Jira.
    pub key: String,
    pub title: String,
    pub url: String,
    pub state: IssueState,
    pub author: Option<String>,
    pub assignees: Vec<String>,
    pub labels: Vec<Label>,
    pub comments: u32,
    pub updated_at: String,
}

/// Where a repository's issues live.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct IssueTracker {
    /// The connected account that reaches it.
    pub account_id: u32,
    pub kind: ProviderKind,
    /// What the user sees: `owner/name`, or the Jira project key.
    pub name: String,
    pub web_url: String,
    /// An issue's page is this followed by its key.
    pub issue_url: String,
    #[serde(skip)]
    #[cfg_attr(feature = "specta", specta(skip))]
    pub source: TrackerSource,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrackerSource {
    Repo(HostedRepo),
    Jira { project: String },
}

impl IssueTracker {
    /// The issues of a GitHub or GitLab repository.
    pub fn for_repo(repo: HostedRepo) -> Self {
        let issue_url = match repo.kind {
            ProviderKind::Gitlab => format!("{}/-/issues/", repo.web_url),
            _ => format!("{}/issues/", repo.web_url),
        };
        IssueTracker {
            account_id: repo.account_id,
            kind: repo.kind,
            name: format!("{}/{}", repo.owner, repo.name),
            web_url: repo.web_url.clone(),
            issue_url,
            source: TrackerSource::Repo(repo),
        }
    }

    /// The issues of a Jira project.
    pub fn for_jira(a: &Account, project: &str) -> Self {
        IssueTracker {
            account_id: a.id,
            kind: ProviderKind::Jira,
            name: project.to_string(),
            web_url: format!("{}/browse/{project}", a.host),
            issue_url: format!("{}/browse/", a.host),
            source: TrackerSource::Jira {
                project: project.to_string(),
            },
        }
    }
}

/// The Jira project chosen for the repository when its account is connected, else the
/// first GitHub or GitLab repository behind the remotes that an account reaches.
pub fn find_tracker(
    accounts: &[Account],
    remotes: &[RemoteInfo],
    jira: Option<&JiraLink>,
) -> Option<IssueTracker> {
    if let Some(link) = jira {
        if let Some(a) = accounts
            .iter()
            .find(|a| a.kind == ProviderKind::Jira && a.host == link.site)
        {
            return Some(IssueTracker::for_jira(a, &link.project));
        }
    }
    crate::pulls::find_repo_for(
        accounts,
        remotes,
        &[ProviderKind::Github, ProviderKind::Gitlab],
    )
    .map(IssueTracker::for_repo)
}

fn require_kind(a: &Account, t: &IssueTracker) -> Result<()> {
    let ok = a.id == t.account_id
        && match &t.source {
            TrackerSource::Repo(_) => matches!(a.kind, ProviderKind::Github | ProviderKind::Gitlab),
            TrackerSource::Jira { .. } => a.kind == ProviderKind::Jira,
        };
    if ok {
        Ok(())
    } else {
        Err(Error::InvalidInput(
            "issues are available for GitHub, GitLab and Jira".into(),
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
        key: num(if gitlab { "/iid" } else { "/number" }).to_string(),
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
        key: v.pointer("/number").and_then(Value::as_u64)?.to_string(),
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
    tracker: &IssueTracker,
) -> Result<Vec<Issue>> {
    require_kind(a, tracker)?;
    let repo = match &tracker.source {
        TrackerSource::Repo(repo) => repo,
        TrackerSource::Jira { project } => return jira::list(agent, a, token, project),
    };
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
    tracker: &IssueTracker,
    title: &str,
    body: &str,
) -> Result<Issue> {
    require_kind(a, tracker)?;
    let title = title.trim();
    if title.is_empty() {
        return Err(Error::InvalidInput("an issue needs a title".into()));
    }
    let repo = match &tracker.source {
        TrackerSource::Repo(repo) => repo,
        TrackerSource::Jira { project } => {
            return jira::create(agent, a, token, project, title, body.trim())
        }
    };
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

/// Whether `key` looks like an issue key: `28`, or `ORC-12` (Jira).
pub fn is_issue_key(key: &str) -> bool {
    let digits = |d: &str| !d.is_empty() && d.len() <= 9 && d.bytes().all(|b| b.is_ascii_digit());
    match key.rsplit_once('-') {
        None => digits(key) && key != "0",
        Some((project, n)) => digits(n) && is_project_key(project),
    }
}

/// A Jira project key: an upper-case letter, then upper-case letters, digits or `_`.
pub fn is_project_key(key: &str) -> bool {
    let mut b = key.bytes();
    b.next().is_some_and(|c| c.is_ascii_uppercase())
        && key.len() <= 30
        && b.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
}

/// Records that `branch` was started for issue `key` (`branch.<name>.arbor-issue`).
pub fn link_issue(git: &Git, repo: &Path, branch: &str, key: &str) -> Result<()> {
    validate_branch_name(branch)?;
    if !is_issue_key(key) {
        return Err(Error::InvalidInput("invalid issue key".into()));
    }
    git.command([
        "config",
        "--local",
        &format!("branch.{branch}.{LINK_KEY}"),
        key,
    ])
    .cwd(repo)
    .run()?;
    Ok(())
}

/// Branch ↔ issue key links recorded with [`link_issue`].
pub fn issue_links(git: &Git, repo: &Path) -> Result<Vec<(String, String)>> {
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
            let value = value.trim();
            is_issue_key(value).then(|| (branch.to_string(), value.to_string()))
        })
        .collect())
}

/// The Jira project chosen for a repository: `arbor.jiraSite` and `arbor.jiraProject` in its
/// local config.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct JiraLink {
    pub site: String,
    pub project: String,
}

fn config_value(git: &Git, repo: &Path, key: &str) -> Result<Option<String>> {
    let (code, out) = git
        .command(["config", "--local", "--get", key])
        .cwd(repo)
        .run_unchecked()?;
    Ok((code == Some(0))
        .then(|| out.stdout.trim().to_string())
        .filter(|v| !v.is_empty()))
}

/// The Jira project chosen for the repository, if any.
pub fn jira_link(git: &Git, repo: &Path) -> Result<Option<JiraLink>> {
    let site = config_value(git, repo, "arbor.jiraSite")?;
    let project = config_value(git, repo, "arbor.jiraProject")?;
    Ok(match (site, project) {
        (Some(site), Some(project)) if is_project_key(&project) => Some(JiraLink { site, project }),
        _ => None,
    })
}

/// Chooses the Jira project whose issues the repository shows, or goes back to the
/// repository's own issues with `None`.
pub fn set_jira_link(git: &Git, repo: &Path, link: Option<&JiraLink>) -> Result<()> {
    match link {
        Some(l) => {
            if !is_project_key(&l.project) {
                return Err(Error::InvalidInput("invalid Jira project key".into()));
            }
            let site = crate::hosting::normalize_host(ProviderKind::Jira, Some(&l.site))?;
            git.command(["config", "--local", "arbor.jiraSite", &site])
                .cwd(repo)
                .run()?;
            git.command(["config", "--local", "arbor.jiraProject", &l.project])
                .cwd(repo)
                .run()?;
        }
        None => {
            for key in ["arbor.jiraSite", "arbor.jiraProject"] {
                // Exit code 5: the key was not set.
                git.command(["config", "--local", "--unset", key])
                    .cwd(repo)
                    .run_unchecked()?;
            }
        }
    }
    Ok(())
}

/// A Jira project the account can see.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct JiraProject {
    pub key: String,
    pub name: String,
}

/// Projects of a Jira account, by name.
pub fn jira_projects(agent: &ureq::Agent, a: &Account, token: &str) -> Result<Vec<JiraProject>> {
    if a.kind != ProviderKind::Jira {
        return Err(Error::InvalidInput("this is not a Jira account".into()));
    }
    jira::projects(agent, a, token)
}

mod jira {
    use super::*;

    fn post(
        agent: &ureq::Agent,
        a: &Account,
        token: &str,
        url: &str,
        body: Value,
    ) -> Result<Value> {
        let mut resp = agent
            .post(url)
            .header("Authorization", &auth_header(a.kind, &a.login, token))
            .header("Accept", "application/json")
            .send_json(body)
            .map_err(|e| Error::Http(e.to_string()))?;
        let status = resp.status().as_u16();
        let v = read_body(&mut resp).unwrap_or(Value::Null);
        if status == 400 {
            let detail = s(&v, "/errorMessages/0")
                .or_else(|| {
                    v.pointer("/errors")
                        .and_then(Value::as_object)
                        .and_then(|o| o.values().next())
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .unwrap_or_else(|| "Jira refused the request".into());
            return Err(Error::InvalidInput(detail));
        }
        if !(200..300).contains(&status) {
            return Err(status_error(status, url));
        }
        Ok(v)
    }

    pub(super) fn projects(
        agent: &ureq::Agent,
        a: &Account,
        token: &str,
    ) -> Result<Vec<JiraProject>> {
        let api = a.kind.api_base(&a.host);
        let mut out = Vec::new();
        let mut start = 0;
        // At most 500 projects: enough for a picker.
        for _ in 0..5 {
            let url = format!("{api}/project/search?orderBy=name&maxResults=100&startAt={start}");
            let v = get_json(agent, a, token, &url)?;
            let values = v.pointer("/values").and_then(Value::as_array);
            out.extend(values.into_iter().flatten().filter_map(|p| {
                Some(JiraProject {
                    key: s(p, "/key").filter(|k| is_project_key(k))?,
                    name: s(p, "/name")?,
                })
            }));
            if v.pointer("/isLast")
                .and_then(Value::as_bool)
                .unwrap_or(true)
            {
                break;
            }
            start += 100;
        }
        Ok(out)
    }

    fn issue_from(site: &str, v: &Value) -> Option<Issue> {
        let key = s(v, "/key").filter(|k| is_issue_key(k))?;
        let f = v.get("fields")?;
        Some(Issue {
            url: format!("{site}/browse/{key}"),
            title: s(f, "/summary")?,
            state: if s(f, "/status/statusCategory/key").as_deref() == Some("done") {
                IssueState::Closed
            } else {
                IssueState::Open
            },
            author: s(f, "/reporter/displayName"),
            assignees: s(f, "/assignee/displayName").into_iter().collect(),
            labels: f
                .pointer("/labels")
                .and_then(Value::as_array)
                .map(|l| {
                    l.iter()
                        .filter_map(Value::as_str)
                        .map(|name| Label {
                            name: name.to_string(),
                            color: String::new(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            comments: f
                .pointer("/comment/total")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32,
            updated_at: s(f, "/updated").unwrap_or_default(),
            key,
        })
    }

    pub(super) fn list(
        agent: &ureq::Agent,
        a: &Account,
        token: &str,
        project: &str,
    ) -> Result<Vec<Issue>> {
        if !is_project_key(project) {
            return Err(Error::InvalidInput("invalid Jira project key".into()));
        }
        let url = format!("{}/search/jql", a.kind.api_base(&a.host));
        let v = post(
            agent,
            a,
            token,
            &url,
            json!({
                "jql": format!("project = \"{project}\" AND statusCategory != Done ORDER BY updated DESC"),
                "maxResults": 50,
                "fields": ["summary", "status", "reporter", "assignee", "labels", "comment", "updated"],
            }),
        )?;
        Ok(v.pointer("/issues")
            .and_then(Value::as_array)
            .map(|i| i.iter().filter_map(|x| issue_from(&a.host, x)).collect())
            .unwrap_or_default())
    }

    /// Paragraphs as an Atlassian document.
    fn document(text: &str) -> Value {
        let paragraphs: Vec<Value> = text
            .split("\n\n")
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .map(|p| json!({ "type": "paragraph", "content": [{ "type": "text", "text": p }] }))
            .collect();
        json!({ "type": "doc", "version": 1, "content": paragraphs })
    }

    /// The project's "Task" issue type, else its first type that is not a sub-task.
    fn issue_type(agent: &ureq::Agent, a: &Account, token: &str, project: &str) -> Result<String> {
        let url = format!(
            "{}/issue/createmeta/{project}/issuetypes?maxResults=50",
            a.kind.api_base(&a.host)
        );
        let v = get_json(agent, a, token, &url)?;
        let types: Vec<&Value> = v
            .pointer("/issueTypes")
            .or_else(|| v.pointer("/values"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|t| {
                !t.pointer("/subtask")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            })
            .collect();
        types
            .iter()
            .find(|t| s(t, "/name").as_deref() == Some("Task"))
            .or_else(|| types.first())
            .and_then(|t| s(t, "/id"))
            .ok_or_else(|| {
                Error::InvalidInput("this Jira project has no issue type to create".into())
            })
    }

    pub(super) fn create(
        agent: &ureq::Agent,
        a: &Account,
        token: &str,
        project: &str,
        title: &str,
        body: &str,
    ) -> Result<Issue> {
        if !is_project_key(project) {
            return Err(Error::InvalidInput("invalid Jira project key".into()));
        }
        let kind = issue_type(agent, a, token, project)?;
        let mut fields = json!({
            "project": { "key": project },
            "summary": title,
            "issuetype": { "id": kind },
        });
        if !body.is_empty() {
            fields["description"] = document(body);
        }
        let url = format!("{}/issue", a.kind.api_base(&a.host));
        let v = post(agent, a, token, &url, json!({ "fields": fields }))?;
        let key = s(&v, "/key")
            .filter(|k| is_issue_key(k))
            .ok_or_else(|| Error::Http("unexpected answer".into()))?;
        Ok(Issue {
            url: format!("{}/browse/{key}", a.host),
            key,
            title: title.to_string(),
            state: IssueState::Open,
            author: a.name.clone().or_else(|| Some(a.login.clone())),
            assignees: Vec::new(),
            labels: Vec::new(),
            comments: 0,
            updated_at: String::new(),
        })
    }
}
