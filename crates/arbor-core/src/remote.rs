//! Network operations: fetch, pull, push, and remote management.
//!
//! Credentials are never handled by Arbor: git uses the user's credential helper or SSH
//! agent, with `GIT_TERMINAL_PROMPT=0` so a missing credential fails fast instead of hanging.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::git_exec::{CancelToken, Git, GitOutput, Progress};
use crate::repo::validate_branch_name;
use crate::{Error, Result};

/// Turns git's network failures into actionable errors.
pub fn classify(err: Error) -> Error {
    let Error::GitFailed { stderr, .. } = &err else {
        return err;
    };
    let s = stderr.to_ascii_lowercase();
    let auth = [
        "authentication failed",
        "could not read username",
        "could not read password",
        "terminal prompts disabled",
        "permission denied (publickey",
        "invalid username or password",
        "the requested url returned error: 403",
        "the requested url returned error: 401",
        "host key verification failed",
    ];
    if auth.iter().any(|p| s.contains(p)) {
        return Error::AuthFailed(stderr.clone());
    }
    if s.contains("has no upstream branch") || s.contains("no tracking information") {
        return Error::NoUpstream(stderr.clone());
    }
    if s.contains("[rejected]") || s.contains("stale info") || s.contains("non-fast-forward") {
        return Error::PushRejected(stderr.clone());
    }
    err
}

pub(crate) fn network(
    git: &Git,
    repo: &Path,
    args: &[&str],
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<GitOutput> {
    git.command(args)
        .cwd(repo)
        .timeout(None)
        .run_with(cancel, on_progress)
        .map_err(classify)
}

fn validate_name(name: &str) -> Result<()> {
    if name.is_empty() || name.starts_with('-') || name.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid name: {name}")));
    }
    Ok(())
}

/// Fetches one remote, or all of them when `remote` is `None`.
pub fn fetch(
    git: &Git,
    repo: &Path,
    remote: Option<&str>,
    prune: bool,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<()> {
    let mut args = vec!["fetch", "--progress", "--tags"];
    if prune {
        args.push("--prune");
    }
    match remote {
        Some(r) => {
            validate_name(r)?;
            args.push(r);
        }
        None => args.push("--all"),
    }
    network(git, repo, &args, cancel, on_progress)?;
    Ok(())
}

/// When the repository was last fetched, in Unix seconds (modification time of
/// `FETCH_HEAD`), or `None` if it never was. A clone that was never fetched since counts
/// as fetched when it was cloned (the `clone:` entry of HEAD's reflog).
pub fn last_fetch(git: &Git, repo: &Path) -> Result<Option<i64>> {
    let out = git
        .command(["rev-parse", "--absolute-git-dir"])
        .cwd(repo)
        .run()?;
    let git_dir = Path::new(out.stdout.trim());
    let Ok(meta) = std::fs::metadata(git_dir.join("FETCH_HEAD")) else {
        return Ok(cloned_at(git_dir));
    };
    let secs = meta
        .modified()?
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    Ok(Some(secs))
}

/// Time of the `clone:` entry, the first line of `logs/HEAD`:
/// `<old> <new> <name> <<email>> <time> <tz>`, a tab, then `clone: from <url>`.
fn cloned_at(git_dir: &Path) -> Option<i64> {
    let log = std::fs::read_to_string(git_dir.join("logs").join("HEAD")).ok()?;
    let (who, message) = log.lines().next()?.split_once('\t')?;
    if !message.starts_with("clone:") {
        return None;
    }
    let mut fields = who.rsplit(' ');
    fields.next()?; // time zone
    fields.next()?.parse().ok()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum PullMode {
    /// Fast-forward when possible, merge otherwise.
    #[default]
    FastForward,
    /// Fast-forward or fail.
    FastForwardOnly,
    Rebase,
    /// Fetch every remote without touching the current branch.
    FetchAll,
}

pub fn pull(
    git: &Git,
    repo: &Path,
    mode: PullMode,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<()> {
    let args: &[&str] = match mode {
        PullMode::FastForward => &["pull", "--progress", "--ff", "--no-rebase"],
        PullMode::FastForwardOnly => &["pull", "--progress", "--ff-only"],
        PullMode::Rebase => &["pull", "--progress", "--rebase", "--autostash"],
        PullMode::FetchAll => return fetch(git, repo, None, false, cancel, on_progress),
    };
    network(git, repo, args, cancel, on_progress)?;
    Ok(())
}

/// Fast-forwards a branch that is not checked out to its upstream, without checking it
/// out (`git fetch <remote> <merge>:refs/heads/<branch>`). Git refuses a branch checked
/// out in any worktree, and anything but a fast-forward.
pub fn pull_branch(
    git: &Git,
    repo: &Path,
    branch: &str,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<()> {
    crate::repo::validate_branch_name(branch)?;
    let config = |key: String| {
        git.command(["config", "--get", &key])
            .cwd(repo)
            .run()
            .map(|o| o.stdout.trim().to_string())
            .map_err(|_| Error::NoUpstream(branch.to_string()))
    };
    let remote = config(format!("branch.{branch}.remote"))?;
    let merge = config(format!("branch.{branch}.merge"))?;
    if remote != "." {
        validate_name(&remote)?;
    }
    let upstream = merge.strip_prefix("refs/heads/").unwrap_or(&merge);
    crate::repo::validate_branch_name(upstream)?;
    let spec = format!("refs/heads/{upstream}:refs/heads/{branch}");
    match network(
        git,
        repo,
        &["fetch", "--progress", &remote, &spec],
        cancel,
        on_progress,
    ) {
        // `network` reports git's "[rejected]" as a rejected push.
        Err(Error::PushRejected(_)) => Err(Error::NotFastForward(branch.to_string())),
        Err(Error::GitFailed { stderr, .. }) if stderr.contains("non-fast-forward") => {
            Err(Error::NotFastForward(branch.to_string()))
        }
        other => other.map(|_| ()),
    }
}

#[derive(Debug, Clone, Deserialize, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    /// Local branch to push (current branch when `None`).
    pub branch: Option<String>,
    /// Remote to push to when creating the upstream (default `origin`).
    pub remote: Option<String>,
    /// Create the upstream (`-u`) on the remote.
    pub set_upstream: bool,
    /// Force push, always as `--force-with-lease`.
    pub force: bool,
    /// Push `branch` to this branch of `remote` (a drag onto a remote branch) instead of
    /// its upstream. Needs `remote`.
    #[serde(default)]
    pub to: Option<String>,
}

pub fn push(
    git: &Git,
    repo: &Path,
    req: &PushRequest,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<()> {
    let mut args: Vec<String> = vec!["push".into(), "--progress".into()];
    if req.force {
        args.push("--force-with-lease".into());
    }
    if let Some(to) = &req.to {
        let branch = match &req.branch {
            Some(b) => b.clone(),
            None => git
                .command(["symbolic-ref", "--short", "HEAD"])
                .cwd(repo)
                .run()?
                .stdout
                .trim()
                .to_string(),
        };
        validate_branch_name(&branch)?;
        validate_branch_name(to)?;
        let remote = req
            .remote
            .clone()
            .ok_or_else(|| Error::InvalidInput("push to a remote branch needs a remote".into()))?;
        validate_name(&remote)?;
        args.extend([remote, format!("refs/heads/{branch}:refs/heads/{to}")]);
    } else if req.set_upstream {
        let branch = match &req.branch {
            Some(b) => b.clone(),
            None => git
                .command(["symbolic-ref", "--short", "HEAD"])
                .cwd(repo)
                .run()?
                .stdout
                .trim()
                .to_string(),
        };
        validate_branch_name(&branch)?;
        let remote = req.remote.clone().unwrap_or_else(|| "origin".into());
        validate_name(&remote)?;
        args.extend(["-u".into(), remote, branch]);
    } else if let Some(b) = &req.branch {
        validate_branch_name(b)?;
        let remote = git
            .command(["config", "--get", &format!("branch.{b}.remote")])
            .cwd(repo)
            .run()
            .map(|o| o.stdout.trim().to_string())
            .map_err(|_| Error::NoUpstream(b.clone()))?;
        args.extend([remote, b.clone()]);
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    network(git, repo, &refs, cancel, on_progress)?;
    Ok(())
}

/// Pushes a tag, or deletes it on the remote with `delete`.
pub fn push_tag(
    git: &Git,
    repo: &Path,
    remote: &str,
    tag: &str,
    delete: bool,
    cancel: &CancelToken,
) -> Result<()> {
    validate_name(remote)?;
    validate_branch_name(tag)?;
    let spec = if delete {
        format!(":refs/tags/{tag}")
    } else {
        format!("refs/tags/{tag}")
    };
    network(git, repo, &["push", remote, &spec], cancel, |_| {})?;
    Ok(())
}

/// Deletes a branch on its remote (`origin/feature` → `git push origin :feature`).
pub fn delete_remote_branch(
    git: &Git,
    repo: &Path,
    remote_branch: &str,
    cancel: &CancelToken,
) -> Result<()> {
    let (remote, branch) = remote_branch
        .split_once('/')
        .ok_or_else(|| Error::InvalidInput(format!("not a remote branch: {remote_branch}")))?;
    validate_name(remote)?;
    validate_branch_name(branch)?;
    network(
        git,
        repo,
        &["push", remote, &format!(":refs/heads/{branch}")],
        cancel,
        |_| {},
    )?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    pub name: String,
    pub fetch_url: String,
    pub push_url: String,
}

pub fn list_remotes(git: &Git, repo: &Path) -> Result<Vec<RemoteInfo>> {
    let out = git.command(["remote", "-v"]).cwd(repo).run()?.stdout;
    let mut remotes: Vec<RemoteInfo> = Vec::new();
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        let (Some(name), Some(url), Some(kind)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let entry = match remotes.iter_mut().find(|r| r.name == name) {
            Some(e) => e,
            None => {
                remotes.push(RemoteInfo {
                    name: name.into(),
                    fetch_url: String::new(),
                    push_url: String::new(),
                });
                remotes.last_mut().expect("just pushed")
            }
        };
        if kind == "(fetch)" {
            entry.fetch_url = url.into();
        } else {
            entry.push_url = url.into();
        }
    }
    Ok(remotes)
}

pub fn add_remote(git: &Git, repo: &Path, name: &str, url: &str) -> Result<()> {
    validate_name(name)?;
    validate_name(url)?;
    git.command(["remote", "add", name, url]).cwd(repo).run()?;
    Ok(())
}

pub fn rename_remote(git: &Git, repo: &Path, from: &str, to: &str) -> Result<()> {
    validate_name(from)?;
    validate_name(to)?;
    git.command(["remote", "rename", from, to])
        .cwd(repo)
        .run()?;
    Ok(())
}

pub fn set_remote_url(git: &Git, repo: &Path, name: &str, url: &str) -> Result<()> {
    validate_name(name)?;
    validate_name(url)?;
    git.command(["remote", "set-url", name, url])
        .cwd(repo)
        .run()?;
    Ok(())
}

pub fn remove_remote(git: &Git, repo: &Path, name: &str) -> Result<()> {
    validate_name(name)?;
    git.command(["remote", "remove", name]).cwd(repo).run()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn failed(stderr: &str) -> Error {
        Error::GitFailed {
            code: Some(128),
            stderr: stderr.into(),
        }
    }

    #[test]
    fn classifies_network_errors() {
        let e = classify(failed(
            "fatal: could not read Username for 'https://example.com': terminal prompts disabled",
        ));
        assert_eq!(e.code(), "auth_failed");
        let e = classify(failed("git@example.com: Permission denied (publickey)."));
        assert_eq!(e.code(), "auth_failed");
        let e = classify(failed(
            "fatal: The current branch topic has no upstream branch.",
        ));
        assert_eq!(e.code(), "no_upstream");
        let e = classify(failed(" ! [rejected]        main -> main (fetch first)"));
        assert_eq!(e.code(), "push_rejected");
        assert_eq!(
            classify(failed("fatal: something else")).code(),
            "git_failed"
        );
    }
}
