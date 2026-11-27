//! Branches, checkout, stashes and tags (all writes go through the git binary).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::repo::validate_branch_name;
use crate::status;
use crate::{Error, Result};

fn validate_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
    }
    Ok(())
}

fn run(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout)
}

/// Creates `name` at `start` (HEAD when `None`), optionally switching to it.
pub fn create_branch(
    git: &Git,
    repo: &Path,
    name: &str,
    start: Option<&str>,
    checkout: bool,
) -> Result<()> {
    validate_branch_name(name)?;
    let start = start.unwrap_or("HEAD");
    validate_rev(start)?;
    if checkout {
        run(git, repo, &["switch", "-q", "-c", name, start])?;
    } else {
        run(git, repo, &["branch", "--no-track", name, start])?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum CheckoutKind {
    /// A local branch name.
    Local,
    /// A remote branch like `origin/feature`: switches to (or creates) the tracking branch.
    Remote,
    /// Any commit: detached HEAD.
    Detached,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CheckoutResult {
    /// Branch now checked out (`None` when detached).
    pub branch: Option<String>,
    /// Local changes were stashed before switching and re-applied after.
    pub auto_stashed: bool,
    /// The re-applied stash conflicted; it was kept in the stash list.
    pub stash_conflict: bool,
}

/// Switches branch. With `auto_stash`, local changes are stashed first and re-applied after.
pub fn checkout(
    git: &Git,
    repo: &Path,
    target: &str,
    kind: CheckoutKind,
    auto_stash: bool,
) -> Result<CheckoutResult> {
    validate_rev(target)?;
    let dirty = !status::status(git, repo)?.is_clean();
    let stashed = if dirty && auto_stash {
        run(
            git,
            repo,
            &[
                "stash",
                "push",
                "--include-untracked",
                "-q",
                "-m",
                &format!("arbor: auto-stash before checkout of {target}"),
            ],
        )?;
        true
    } else {
        false
    };
    let switched = match kind {
        CheckoutKind::Local => {
            run(git, repo, &["switch", "-q", target]).map(|_| Some(target.to_string()))
        }
        CheckoutKind::Detached => {
            run(git, repo, &["switch", "-q", "--detach", target]).map(|_| None)
        }
        CheckoutKind::Remote => {
            let (_, local) = target
                .split_once('/')
                .ok_or_else(|| Error::InvalidInput(format!("not a remote branch: {target}")))?;
            let exists = run(
                git,
                repo,
                &[
                    "rev-parse",
                    "-q",
                    "--verify",
                    &format!("refs/heads/{local}"),
                ],
            )
            .is_ok();
            if exists {
                run(git, repo, &["switch", "-q", local])
            } else {
                run(git, repo, &["switch", "-q", "-c", local, "--track", target])
            }
            .map(|_| Some(local.to_string()))
        }
    };
    let branch = match switched {
        Ok(b) => b,
        Err(e) => {
            if stashed {
                let _ = run(git, repo, &["stash", "pop", "-q"]);
            }
            return Err(e);
        }
    };
    let mut stash_conflict = false;
    if stashed && run(git, repo, &["stash", "pop", "-q"]).is_err() {
        stash_conflict = true;
    }
    Ok(CheckoutResult {
        branch,
        auto_stashed: stashed,
        stash_conflict,
    })
}

/// Saves the branch tip as a restore point, then deletes it.
pub fn delete_branch(git: &Git, repo: &Path, name: &str, force: bool) -> Result<String> {
    validate_branch_name(name)?;
    let tip = run(
        git,
        repo,
        &["rev-parse", "--verify", &format!("refs/heads/{name}")],
    )?;
    let backup = format!(
        "{}branch-{}-{}",
        status::BACKUP_PREFIX,
        name.replace('/', "-"),
        now_secs()
    );
    run(git, repo, &["update-ref", &backup, tip.trim()])?;
    run(
        git,
        repo,
        &["branch", if force { "-D" } else { "-d" }, name],
    )?;
    Ok(backup)
}

pub fn rename_branch(git: &Git, repo: &Path, from: &str, to: &str) -> Result<()> {
    validate_branch_name(from)?;
    validate_branch_name(to)?;
    run(git, repo, &["branch", "-m", from, to])?;
    Ok(())
}

pub fn set_upstream(git: &Git, repo: &Path, branch: &str, upstream: &str) -> Result<()> {
    validate_branch_name(branch)?;
    validate_rev(upstream)?;
    run(
        git,
        repo,
        &["branch", &format!("--set-upstream-to={upstream}"), branch],
    )?;
    Ok(())
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// --- stashes ---------------------------------------------------------------------------------

fn stash_ref(index: u32) -> String {
    format!("stash@{{{index}}}")
}

pub fn stash_push(
    git: &Git,
    repo: &Path,
    message: Option<&str>,
    include_untracked: bool,
) -> Result<()> {
    let mut args = vec!["stash", "push", "-q"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if let Some(m) = message.filter(|m| !m.trim().is_empty()) {
        args.extend(["-m", m]);
    }
    if status::status(git, repo)?.is_clean() {
        return Err(Error::InvalidInput("no local changes to stash".into()));
    }
    run(git, repo, &args)?;
    Ok(())
}

pub fn stash_apply(git: &Git, repo: &Path, index: u32, pop: bool) -> Result<()> {
    run(
        git,
        repo,
        &[
            "stash",
            if pop { "pop" } else { "apply" },
            "-q",
            &stash_ref(index),
        ],
    )?;
    Ok(())
}

/// Drops a stash after saving it as a restore point.
pub fn stash_drop(git: &Git, repo: &Path, index: u32) -> Result<String> {
    let sha = run(git, repo, &["rev-parse", "--verify", &stash_ref(index)])?;
    let backup = format!("{}stash-{}", status::BACKUP_PREFIX, now_secs());
    run(git, repo, &["update-ref", &backup, sha.trim()])?;
    run(git, repo, &["stash", "drop", "-q", &stash_ref(index)])?;
    Ok(backup)
}

/// Renames a stash entry. Git has no rename: the same commit is stored again with the new
/// message (it becomes `stash@{0}`) and the old entry is dropped. A restore point keeps
/// the commit referenced throughout.
pub fn stash_rename(git: &Git, repo: &Path, index: u32, message: &str) -> Result<()> {
    let message = message.trim();
    if message.is_empty() {
        return Err(Error::InvalidInput("empty stash message".into()));
    }
    let sha = run(git, repo, &["rev-parse", "--verify", &stash_ref(index)])?;
    let sha = sha.trim();
    // Keep git's "On <branch>: " prefix so the entry still says where it came from.
    let old = run(git, repo, &["log", "-1", "--format=%s", sha])?;
    let branch = old
        .trim()
        .strip_prefix("WIP on ")
        .or_else(|| old.trim().strip_prefix("On "))
        .and_then(|rest| rest.split_once(": "))
        .map(|(b, _)| b.to_string());
    let full = match branch {
        Some(b) => format!("On {b}: {message}"),
        None => message.to_string(),
    };
    let backup = format!("{}stash-rename-{}", status::BACKUP_PREFIX, now_secs());
    run(git, repo, &["update-ref", &backup, sha])?;
    if index == 0 {
        // `stash store` of the commit already on top would be a no-op: drop it first.
        run(git, repo, &["stash", "drop", "-q", &stash_ref(0)])?;
        run(git, repo, &["stash", "store", "-m", &full, sha])?;
    } else {
        run(git, repo, &["stash", "store", "-m", &full, sha])?;
        run(git, repo, &["stash", "drop", "-q", &stash_ref(index + 1)])?;
    }
    Ok(())
}

// --- tags ------------------------------------------------------------------------------------

pub fn create_tag(
    git: &Git,
    repo: &Path,
    name: &str,
    target: &str,
    message: Option<&str>,
) -> Result<()> {
    validate_branch_name(name)?;
    validate_rev(target)?;
    match message.filter(|m| !m.trim().is_empty()) {
        Some(m) => run(git, repo, &["tag", "-a", name, "-m", m, target])?,
        None => run(git, repo, &["tag", name, target])?,
    };
    Ok(())
}

pub fn delete_tag(git: &Git, repo: &Path, name: &str) -> Result<()> {
    validate_branch_name(name)?;
    run(git, repo, &["tag", "-d", name])?;
    Ok(())
}
