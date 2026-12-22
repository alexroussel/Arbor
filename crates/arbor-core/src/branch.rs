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

/// How a local branch compares with its upstream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct BranchTracking {
    /// Short branch name, e.g. `feature/sync`.
    pub branch: String,
    /// Short upstream name, e.g. `origin/feature/sync`.
    pub upstream: String,
    /// Commits on the branch that the upstream does not have.
    pub ahead: u32,
    /// Commits on the upstream that the branch does not have.
    pub behind: u32,
    /// The upstream branch was deleted on the remote.
    pub gone: bool,
}

/// Parses git's `%(upstream:track,nobracket)`: `ahead 2, behind 1`, `gone` or empty.
pub fn parse_track(track: &str) -> (u32, u32, bool) {
    let mut ahead = 0;
    let mut behind = 0;
    for part in track.split(',').map(str::trim) {
        if let Some(n) = part.strip_prefix("ahead ") {
            ahead = n.parse().unwrap_or(0);
        } else if let Some(n) = part.strip_prefix("behind ") {
            behind = n.parse().unwrap_or(0);
        } else if part == "gone" {
            return (0, 0, true);
        }
    }
    (ahead, behind, false)
}

/// Ahead/behind counts of every local branch that has an upstream.
pub fn tracking(git: &Git, repo: &Path) -> Result<Vec<BranchTracking>> {
    let out = run(
        git,
        repo,
        &[
            "for-each-ref",
            "--format=%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket)",
            "refs/heads",
        ],
    )?;
    Ok(out
        .lines()
        .filter_map(|line| {
            let mut f = line.split('\0');
            let branch = f.next()?.to_string();
            let upstream = f.next()?.to_string();
            if upstream.is_empty() {
                return None;
            }
            let (ahead, behind, gone) = parse_track(f.next().unwrap_or(""));
            Some(BranchTracking {
                branch,
                upstream,
                ahead,
                behind,
                gone,
            })
        })
        .collect())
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
    let backup = status::save_backup(
        git,
        repo,
        &format!("branch-{}", name.replace('/', "-")),
        tip.trim(),
        "arbor-backup: branch",
    )?;
    run(
        git,
        repo,
        &["branch", if force { "-D" } else { "-d" }, name],
    )?;
    Ok(backup)
}

/// A branch removed by [`delete_branches`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeletedBranch {
    pub name: String,
    pub sha: String,
    pub backup: String,
}

/// Deletes several local branches, each behind its own restore point. Every name is checked
/// first (valid, existing, not the current branch) so nothing is deleted when one is wrong.
pub fn delete_branches(git: &Git, repo: &Path, names: &[String]) -> Result<Vec<DeletedBranch>> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let current = run(git, repo, &["symbolic-ref", "-q", "--short", "HEAD"])
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let mut tips = Vec::with_capacity(names.len());
    for name in names {
        validate_branch_name(name)?;
        if *name == current {
            return Err(Error::InvalidInput(format!(
                "cannot delete the current branch: {name}"
            )));
        }
        let tip = run(
            git,
            repo,
            &["rev-parse", "--verify", &format!("refs/heads/{name}")],
        )?;
        tips.push(tip.trim().to_string());
    }
    let mut deleted = Vec::with_capacity(names.len());
    for (name, sha) in names.iter().zip(tips) {
        let backup = status::save_backup(
            git,
            repo,
            &format!("branch-{}", name.replace('/', "-")),
            &sha,
            "arbor-backup: branch",
        )?;
        run(git, repo, &["branch", "-D", name])?;
        deleted.push(DeletedBranch {
            name: name.clone(),
            sha,
            backup,
        });
    }
    Ok(deleted)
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

/// Applies (or pops) a stash; returns the journal entry that undoes it.
pub fn stash_apply(git: &Git, repo: &Path, index: u32, pop: bool) -> Result<crate::journal::Entry> {
    let spec = stash_ref(index);
    let sha = run(git, repo, &["rev-parse", "--verify", &spec])?
        .trim()
        .to_string();
    let message = run(git, repo, &["log", "-1", "-g", "--format=%gs", &spec])?
        .trim()
        .to_string();
    let head = crate::journal::head_sha(git, repo).unwrap_or_default();
    let clean = status::status(git, repo)?.is_clean();
    run(
        git,
        repo,
        &["stash", if pop { "pop" } else { "apply" }, "-q", &spec],
    )?;
    let changes = if clean {
        crate::journal::local_changes_id(git, repo)?
    } else {
        String::new()
    };
    Ok(crate::journal::Entry::StashApplied {
        sha,
        message,
        popped: pop,
        head,
        changes,
    })
}

/// Drops a stash after saving it as a restore point.
pub fn stash_drop(git: &Git, repo: &Path, index: u32) -> Result<String> {
    let entry = stash_ref(index);
    let sha = run(git, repo, &["rev-parse", "--verify", &entry])?;
    let saved = under_stash_name(git, repo, &entry, sha.trim())?;
    let backup = status::save_backup(git, repo, "stash", &saved, "arbor-backup: stash")?;
    run(git, repo, &["stash", "drop", "-q", &stash_ref(index)])?;
    Ok(backup)
}

/// The stash commit `sha`, as a commit whose message is the name shown for `entry`. A renamed
/// stash has its new name in the stash list only, which the drop erases.
fn under_stash_name(git: &Git, repo: &Path, entry: &str, sha: &str) -> Result<String> {
    let name = run(git, repo, &["log", "-1", "-g", "--format=%gs", entry])?;
    let out = run(git, repo, &["log", "-1", "--format=%s%n%T %P", sha])?;
    let (subject, objects) = out.trim_end().split_once('\n').unwrap_or_default();
    let mut objects = objects.split_whitespace();
    let name = name.trim();
    let Some(tree) = objects
        .next()
        .filter(|_| !name.is_empty() && name != subject)
    else {
        return Ok(sha.to_string());
    };
    let mut args = vec![
        "-c",
        "user.name=Arbor",
        "-c",
        "user.email=backup@arbor.invalid",
    ];
    args.extend(["commit-tree", tree]);
    for parent in objects {
        args.extend(["-p", parent]);
    }
    args.extend(["-m", name]);
    Ok(run(git, repo, &args)?.trim().to_string())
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
    status::save_backup(git, repo, "stash-rename", sha, "arbor-backup: stash rename")?;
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

// --- reset -----------------------------------------------------------------------------------

/// What a reset keeps of the work between the old and the new commit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ResetMode {
    /// Changes stay staged.
    Soft,
    /// Changes stay in the working tree, unstaged.
    Mixed,
    /// Changes are discarded (after a restore point).
    Hard,
}

impl ResetMode {
    fn flag(self) -> &'static str {
        match self {
            ResetMode::Soft => "--soft",
            ResetMode::Mixed => "--mixed",
            ResetMode::Hard => "--hard",
        }
    }
}

/// What a reset of the current branch to a commit would change, shown before confirming.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ResetPreview {
    /// Current branch (`None` when HEAD is detached: resetting is refused).
    pub branch: Option<String>,
    /// Commits of the branch that would no longer be on it.
    pub leaving: u32,
    /// Commits the branch would gain (the target is not an ancestor).
    pub arriving: u32,
    /// Files that differ between the current commit and the target.
    pub files: u32,
    /// Uncommitted tracked files a hard reset would discard.
    pub dirty: u32,
}

fn count_lines(git: &Git, repo: &Path, args: &[&str]) -> u32 {
    git.command(args)
        .cwd(repo)
        .run()
        .map(|o| o.stdout.lines().filter(|l| !l.trim().is_empty()).count() as u32)
        .unwrap_or(0)
}

fn current_branch(git: &Git, repo: &Path) -> Option<String> {
    match crate::journal::current_head(git, repo) {
        Ok(crate::journal::Head::Branch(b)) => Some(b),
        _ => None,
    }
}

pub fn reset_preview(git: &Git, repo: &Path, target: &str) -> Result<ResetPreview> {
    validate_rev(target)?;
    Ok(ResetPreview {
        branch: current_branch(git, repo),
        leaving: count_lines(git, repo, &["rev-list", &format!("{target}..HEAD")]),
        arriving: count_lines(git, repo, &["rev-list", &format!("HEAD..{target}")]),
        files: count_lines(git, repo, &["diff", "--name-only", target, "HEAD", "--"]),
        dirty: count_lines(git, repo, &["diff", "--name-only", "HEAD", "--"]),
    })
}

/// A reset done: what the journal needs to undo it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResetDone {
    pub branch: String,
    pub before: String,
    pub after: String,
    /// Restore point of the uncommitted changes a hard reset discarded.
    pub backup: Option<String>,
}

/// Moves the current branch to `target`. A hard reset first saves uncommitted tracked
/// changes under `refs/arbor/backup/reset-<time>`; untracked files are never touched.
pub fn reset(git: &Git, repo: &Path, target: &str, mode: ResetMode) -> Result<ResetDone> {
    validate_rev(target)?;
    let branch = current_branch(git, repo).ok_or_else(|| {
        Error::InvalidInput("HEAD is detached: check out a branch to reset it".into())
    })?;
    let before = run(git, repo, &["rev-parse", "HEAD"])?.trim().to_string();
    let commit = format!("{target}^{{commit}}");
    let after = run(git, repo, &["rev-parse", "--verify", &commit])?
        .trim()
        .to_string();
    let mut backup = None;
    if mode == ResetMode::Hard {
        // `stash create` builds the stash commit without touching the working tree; it
        // prints nothing when there is nothing to save.
        let stash = run(git, repo, &["stash", "create", "arbor-backup: reset"])?;
        let stash = stash.trim();
        if !stash.is_empty() {
            backup = Some(status::save_backup(
                git,
                repo,
                "reset",
                stash,
                "arbor-backup: reset",
            )?);
        }
    }
    run(git, repo, &["reset", "-q", mode.flag(), &after])?;
    Ok(ResetDone {
        branch,
        before,
        after,
        backup,
    })
}
