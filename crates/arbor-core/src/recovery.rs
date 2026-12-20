//! Restore points: the work Arbor saved under `refs/arbor/backup/` before a destructive
//! operation, listed so it can be brought back after the undo history is gone (ADR-052).
//!
//! Bringing one back never overwrites anything: saved changes go back to the stash list,
//! saved commits become a new branch, saved file content is handed to the user.

use std::path::Path;

use serde::Serialize;

use crate::git_exec::Git;
use crate::repo::validate_branch_name;
use crate::status::{BACKUP_PREFIX, BACKUP_RETENTION_SECS};
use crate::{Error, Result};

/// What a restore point holds, read from its ref name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RestoreKind {
    /// Discarded working-tree changes (a stash commit).
    Discard,
    /// Lines discarded from one file: the file content before (a blob).
    Lines,
    /// Uncommitted changes a hard reset threw away (a stash commit).
    Reset,
    /// A dropped or renamed stash (the stash commit).
    Stash,
    /// A deleted branch (its tip).
    Branch,
    /// The commit checked out before a merge, rebase, cherry-pick or revert.
    Operation,
    /// The index before the Commit Composer rewrote it (a commit of the index tree).
    Compose,
}

impl RestoreKind {
    /// Saved changes, restored to the stash list.
    pub fn holds_changes(self) -> bool {
        matches!(self, Self::Discard | Self::Reset | Self::Stash)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RestorePoint {
    /// Full ref name, e.g. `refs/arbor/backup/discard-1765000000`.
    pub name: String,
    pub kind: RestoreKind,
    /// The branch name for a deleted branch, the operation for an operation; else empty.
    pub label: String,
    /// Unix time in seconds (0 when the name carries none).
    pub created_at: i64,
    /// When Arbor prunes it (unix seconds; 0 when it is kept).
    pub expires_at: i64,
    pub sha: String,
    /// First line of the saved commit; empty for file content.
    pub summary: String,
    /// Files the saved changes touch (changes and composer restore points only).
    pub files: Vec<String>,
}

/// Splits `<kind>-<time>` (time in seconds, or milliseconds for older composer points).
/// A second point made in the same second carries a counter: `<kind>-<time>.<n>`.
pub(crate) fn parse_name(short: &str) -> (RestoreKind, String, u64) {
    let digits = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit());
    let (head, time) = match short.rsplit_once('-') {
        Some((h, t)) => {
            let (t, n) = t.split_once('.').unwrap_or((t, "0"));
            if digits(t) && digits(n) {
                (h, t.parse::<u64>().unwrap_or(0))
            } else {
                (short, 0)
            }
        }
        _ => (short, 0),
    };
    // Milliseconds: anything past the year 5000 in seconds.
    let secs = if time > 100_000_000_000 {
        time / 1000
    } else {
        time
    };
    let (kind, label) = match head {
        "discard" | "discard-untracked" => (RestoreKind::Discard, ""),
        "discard-lines" => (RestoreKind::Lines, ""),
        "reset" => (RestoreKind::Reset, ""),
        "stash" | "stash-rename" | "stash-undo" => (RestoreKind::Stash, ""),
        "compose" => (RestoreKind::Compose, ""),
        _ => match head.strip_prefix("branch-") {
            Some(name) => (RestoreKind::Branch, name),
            None => (RestoreKind::Operation, head),
        },
    };
    (kind, label.to_string(), secs)
}

fn run(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout)
}

fn lines(out: &str) -> Vec<String> {
    out.lines()
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect()
}

/// What Arbor wrote after `arbor-backup: ` (git may prefix it with `On <branch>: `).
fn backup_note(subject: &str) -> Option<&str> {
    subject
        .split_once("arbor-backup: ")
        .map(|(_, what)| what)
        .filter(|w| !w.is_empty())
}

/// Every restore point of the repository, newest first.
pub fn list(git: &Git, repo: &Path) -> Result<Vec<RestorePoint>> {
    let out = run(
        git,
        repo,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(subject)",
            BACKUP_PREFIX,
        ],
    )?;
    let mut points = Vec::new();
    for line in out.lines() {
        let mut parts = line.split('\0');
        let (Some(name), Some(sha), Some(object), subject) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let short = name.strip_prefix(BACKUP_PREFIX).unwrap_or(name);
        let (mut kind, label, created) = parse_name(short);
        if object == "blob" {
            kind = RestoreKind::Lines;
        }
        let files = match kind {
            k if k.holds_changes() && object == "commit" => lines(
                &run(
                    git,
                    repo,
                    &["stash", "show", "--name-only", "--include-untracked", sha],
                )
                .unwrap_or_default(),
            ),
            RestoreKind::Compose => {
                let range = format!("{sha}^..{sha}");
                lines(&run(git, repo, &["diff", "--name-only", &range]).unwrap_or_default())
            }
            _ => Vec::new(),
        };
        let summary = if object == "commit" {
            let subject = subject.unwrap_or_default();
            backup_note(subject).unwrap_or(subject).to_string()
        } else {
            String::new()
        };
        points.push(RestorePoint {
            name: name.to_string(),
            kind,
            label,
            created_at: created as i64,
            expires_at: if created == 0 {
                0
            } else {
                (created + BACKUP_RETENTION_SECS) as i64
            },
            sha: sha.to_string(),
            summary,
            files,
        });
    }
    points.sort_by_key(|p| std::cmp::Reverse(p.created_at));
    Ok(points)
}

/// Checks that `name` is a restore point and returns its object id and type.
fn resolve(git: &Git, repo: &Path, name: &str) -> Result<(String, String)> {
    let valid = name.starts_with(BACKUP_PREFIX)
        && name.len() > BACKUP_PREFIX.len()
        && !name.contains("..")
        && !name.chars().any(|c| c.is_whitespace() || c.is_control());
    if !valid {
        return Err(Error::InvalidInput(format!("not a restore point: {name}")));
    }
    let sha = run(git, repo, &["rev-parse", "--verify", "-q", name])
        .map_err(|_| Error::InvalidInput(format!("restore point not found: {name}")))?
        .trim()
        .to_string();
    let object = run(git, repo, &["cat-file", "-t", &sha])?
        .trim()
        .to_string();
    Ok((sha, object))
}

/// Puts saved changes back on top of the stash list, where they can be applied.
/// Returns the new stash commit.
pub fn restore_to_stash(git: &Git, repo: &Path, name: &str) -> Result<String> {
    let (sha, _) = resolve(git, repo, name)?;
    let short = name.strip_prefix(BACKUP_PREFIX).unwrap_or(name);
    let (kind, _, _) = parse_name(short);
    if !kind.holds_changes() {
        return Err(Error::InvalidInput(
            "this restore point holds no changes to stash".into(),
        ));
    }
    let subject = run(git, repo, &["log", "-1", "--format=%s", &sha])?;
    let subject = subject.trim();
    let message = match backup_note(subject) {
        Some(what) => format!("Restored: {what}"),
        None => subject.to_string(),
    };
    run(git, repo, &["stash", "store", "-m", &message, &sha])?;
    Ok(sha)
}

/// Creates branch `branch` at a saved commit. Never moves an existing branch.
pub fn restore_branch(git: &Git, repo: &Path, name: &str, branch: &str) -> Result<String> {
    validate_branch_name(branch)?;
    let (sha, object) = resolve(git, repo, name)?;
    if object != "commit" {
        return Err(Error::InvalidInput(
            "this restore point holds no commit".into(),
        ));
    }
    let full = format!("refs/heads/{branch}");
    if run(git, repo, &["rev-parse", "--verify", "-q", &full]).is_ok() {
        return Err(Error::InvalidInput(format!(
            "a branch named {branch} already exists"
        )));
    }
    run(git, repo, &["branch", "--no-track", "--", branch, &sha])?;
    Ok(sha)
}

/// Largest file content handed back by [`content`].
pub const MAX_CONTENT_BYTES: usize = 2 * 1024 * 1024;

/// The file content saved before some lines were discarded.
pub fn content(git: &Git, repo: &Path, name: &str) -> Result<String> {
    let (sha, object) = resolve(git, repo, name)?;
    if object != "blob" {
        return Err(Error::InvalidInput(
            "this restore point holds no file content".into(),
        ));
    }
    let size: usize = run(git, repo, &["cat-file", "-s", &sha])?
        .trim()
        .parse()
        .unwrap_or(usize::MAX);
    if size > MAX_CONTENT_BYTES {
        return Err(Error::InvalidInput(
            "the saved file is too large to show".into(),
        ));
    }
    let bytes = git
        .command(["cat-file", "blob", &sha])
        .cwd(repo)
        .run_bytes()?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Deletes a restore point for good.
pub fn delete(git: &Git, repo: &Path, name: &str) -> Result<()> {
    resolve(git, repo, name)?;
    run(git, repo, &["update-ref", "-d", name])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_name_arbor_writes() {
        assert_eq!(
            parse_name("discard-1700000000"),
            (RestoreKind::Discard, String::new(), 1_700_000_000)
        );
        assert_eq!(parse_name("discard-untracked-5").0, RestoreKind::Discard);
        assert_eq!(parse_name("discard-lines-5").0, RestoreKind::Lines);
        assert_eq!(parse_name("stash-rename-5").0, RestoreKind::Stash);
        assert_eq!(parse_name("stash-undo-5").0, RestoreKind::Stash);
        assert_eq!(
            parse_name("amend-5"),
            (RestoreKind::Operation, "amend".into(), 5)
        );
        assert_eq!(
            parse_name("branch-feature-x-12"),
            (RestoreKind::Branch, "feature-x".into(), 12)
        );
        assert_eq!(
            parse_name("cherry-pick-12"),
            (RestoreKind::Operation, "cherry-pick".into(), 12)
        );
        assert_eq!(
            parse_name("merge-12.2"),
            (RestoreKind::Operation, "merge".into(), 12)
        );
        assert_eq!(parse_name("branch-v1.2-12").1, "v1.2");
        assert_eq!(
            parse_name("compose-1700000000123"),
            (RestoreKind::Compose, String::new(), 1_700_000_000)
        );
        assert_eq!(parse_name("odd"), (RestoreKind::Operation, "odd".into(), 0));
    }
}
