//! Working tree status, staging, discarding and committing.
//!
//! Status comes from `git status --porcelain=v2 -z` (see ADR-008): it is the reference
//! implementation for rename detection, submodules and sparse checkouts.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum FileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
    Untracked,
    Conflicted,
}

impl FileStatus {
    fn from_code(c: u8) -> Option<Self> {
        Some(match c {
            b'M' => Self::Modified,
            b'A' => Self::Added,
            b'D' => Self::Deleted,
            b'R' => Self::Renamed,
            b'C' => Self::Copied,
            b'T' => Self::TypeChanged,
            b'U' => Self::Conflicted,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// Path relative to the repository root, `/`-separated.
    pub path: String,
    /// Previous path for renames and copies.
    pub old_path: Option<String>,
    pub status: FileStatus,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct WorkingStatus {
    /// `None` on an unborn branch.
    pub head: Option<String>,
    /// `None` when HEAD is detached.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    pub conflicted: Vec<FileChange>,
}

impl WorkingStatus {
    pub fn is_clean(&self) -> bool {
        self.staged.is_empty() && self.unstaged.is_empty() && self.conflicted.is_empty()
    }
}

/// Parses `git status --porcelain=v2 -z --branch` output.
pub fn parse_porcelain_v2(out: &str) -> WorkingStatus {
    let mut st = WorkingStatus::default();
    let mut fields = out.split('\0').peekable();
    while let Some(entry) = fields.next() {
        if entry.is_empty() {
            continue;
        }
        if let Some(header) = entry.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" if value != "(initial)" => st.head = Some(value.to_string()),
                "branch.head" if value != "(detached)" => st.branch = Some(value.to_string()),
                "branch.upstream" => st.upstream = Some(value.to_string()),
                "branch.ab" => {
                    for part in value.split(' ') {
                        if let Some(n) = part.strip_prefix('+') {
                            st.ahead = n.parse().unwrap_or(0);
                        } else if let Some(n) = part.strip_prefix('-') {
                            st.behind = n.parse().unwrap_or(0);
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        let kind = entry.as_bytes()[0];
        match kind {
            b'1' | b'2' => {
                // 1 XY sub mH mI mW hH hI path
                // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
                let n = if kind == b'1' { 9 } else { 10 };
                let parts: Vec<&str> = entry.splitn(n, ' ').collect();
                let (Some(xy), Some(path)) = (parts.get(1), parts.get(n - 1)) else {
                    continue;
                };
                let old_path = if kind == b'2' {
                    fields.next().map(str::to_string)
                } else {
                    None
                };
                let xy = xy.as_bytes();
                if let Some(s) = FileStatus::from_code(xy[0]) {
                    st.staged.push(FileChange {
                        path: path.to_string(),
                        old_path: old_path.clone(),
                        status: s,
                    });
                }
                if let Some(s) = xy.get(1).copied().and_then(FileStatus::from_code) {
                    st.unstaged.push(FileChange {
                        path: path.to_string(),
                        old_path: None,
                        status: s,
                    });
                }
            }
            b'u' => {
                let parts: Vec<&str> = entry.splitn(11, ' ').collect();
                if let Some(path) = parts.get(10) {
                    st.conflicted.push(FileChange {
                        path: path.to_string(),
                        old_path: None,
                        status: FileStatus::Conflicted,
                    });
                }
            }
            b'?' => st.unstaged.push(FileChange {
                path: entry[2..].to_string(),
                old_path: None,
                status: FileStatus::Untracked,
            }),
            _ => {}
        }
    }
    st
}

pub fn status(git: &Git, repo: &Path) -> Result<WorkingStatus> {
    let out = git
        .command([
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--untracked-files=all",
            "--find-renames",
        ])
        .cwd(repo)
        .run()?;
    Ok(parse_porcelain_v2(&out.stdout))
}

/// Runs git with `GIT_LITERAL_PATHSPECS=1` so a file named `*.txt` or `:(glob)x` only
/// ever matches itself.
fn path_command<'a>(
    git: &Git,
    base: &[&'a str],
    paths: &'a [String],
) -> crate::git_exec::GitCommand {
    git.command(with_paths(base, paths))
        .env("GIT_LITERAL_PATHSPECS", "1")
}

fn with_paths<'a>(base: &[&'a str], paths: &'a [String]) -> Vec<&'a str> {
    let mut args: Vec<&str> = base.to_vec();
    args.push("--");
    args.extend(paths.iter().map(String::as_str));
    args
}

fn require_paths(paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Err(Error::InvalidInput("no paths given".into()));
    }
    Ok(())
}

/// Stages the given paths (additions, modifications and deletions).
pub fn stage(git: &Git, repo: &Path, paths: &[String]) -> Result<()> {
    require_paths(paths)?;
    path_command(git, &["add", "-A"], paths).cwd(repo).run()?;
    Ok(())
}

pub fn stage_all(git: &Git, repo: &Path) -> Result<()> {
    git.command(["add", "-A"]).cwd(repo).run()?;
    Ok(())
}

fn has_head(git: &Git, repo: &Path) -> bool {
    git.command(["rev-parse", "--verify", "-q", "HEAD"])
        .cwd(repo)
        .run()
        .is_ok()
}

/// Removes the given paths from the index, keeping the working tree.
pub fn unstage(git: &Git, repo: &Path, paths: &[String]) -> Result<()> {
    require_paths(paths)?;
    if has_head(git, repo) {
        path_command(git, &["restore", "--staged"], paths)
            .cwd(repo)
            .run()?;
    } else {
        path_command(git, &["rm", "--cached", "-r", "-q"], paths)
            .cwd(repo)
            .run()?;
    }
    Ok(())
}

pub fn unstage_all(git: &Git, repo: &Path) -> Result<()> {
    if has_head(git, repo) {
        git.command(["reset", "-q"]).cwd(repo).run()?;
    } else {
        git.command(["rm", "--cached", "-r", "-q", "."])
            .cwd(repo)
            .run()?;
    }
    Ok(())
}

/// Prefix of the refs that keep restore points of discarded work.
pub const BACKUP_PREFIX: &str = "refs/arbor/backup/";
/// Restore points older than this are pruned.
pub const BACKUP_RETENTION_SECS: u64 = 7 * 24 * 3600;

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Creates the restore point `refs/arbor/backup/<stem>-<unix time>` on `sha` and returns
/// its name. The ref is only created when it does not exist yet, so a second restore point
/// made in the same second gets a counter (`<stem>-<time>.2`) instead of replacing the first.
pub(crate) fn save_backup(
    git: &Git,
    repo: &Path,
    stem: &str,
    sha: &str,
    message: &str,
) -> Result<String> {
    let stamp = format!("{BACKUP_PREFIX}{stem}-{}", now_secs());
    let mut name = stamp.clone();
    for n in 2.. {
        // An empty old value makes update-ref refuse a ref that already exists.
        let created = git
            .command(["update-ref", "-m", message, &name, sha, ""])
            .cwd(repo)
            .run();
        match created {
            Ok(_) => break,
            Err(e) if n > 50 => return Err(e),
            Err(_) => name = format!("{stamp}.{n}"),
        }
    }
    Ok(name)
}

/// Discards unstaged changes (and untracked files) of `paths`, keeping staged changes.
///
/// Restore points are saved first under `refs/arbor/backup/discard-<unix time>` (tracked
/// files) and `refs/arbor/backup/discard-untracked-<unix time>` (untracked files, in the
/// stash commit's third parent). They never appear in the user's stash list.
/// Returns the backup ref names.
pub fn discard(git: &Git, repo: &Path, paths: &[String]) -> Result<Vec<String>> {
    require_paths(paths)?;
    let st = status(git, repo)?;
    let is_untracked = |p: &String| {
        st.unstaged
            .iter()
            .any(|f| &f.path == p && f.status == FileStatus::Untracked)
    };
    let (untracked, tracked): (Vec<String>, Vec<String>) =
        paths.iter().cloned().partition(is_untracked);
    let mut backups = Vec::new();
    // `stash push --keep-index --include-untracked -- <untracked path>` is rejected by git,
    // so tracked and untracked files get one restore point each.
    if !tracked.is_empty() {
        backups.push(backup_stash(
            git,
            repo,
            &tracked,
            &["--keep-index"],
            "discard",
        )?);
    }
    if !untracked.is_empty() {
        backups.push(backup_stash(
            git,
            repo,
            &untracked,
            &["--include-untracked"],
            "discard-untracked",
        )?);
    }
    Ok(backups)
}

/// Runs `git stash push <flags> -- paths`, moves the new stash to a restore point named
/// after `stem` and drops it from the stash list. Returns the restore point's name.
fn backup_stash(
    git: &Git,
    repo: &Path,
    paths: &[String],
    flags: &[&str],
    stem: &str,
) -> Result<String> {
    let stash_tip = || {
        git.command(["rev-parse", "-q", "--verify", "refs/stash"])
            .cwd(repo)
            .run()
            .map(|o| o.stdout.trim().to_string())
            .ok()
    };
    let before = stash_tip();
    let message = format!("arbor-backup: discard {}", paths.join(", "));
    let mut args = vec![
        "-c",
        "user.name=Arbor",
        "-c",
        "user.email=backup@arbor.invalid",
        "stash",
        "push",
        "-q",
        "-m",
        &message,
    ];
    args.extend_from_slice(flags);
    path_command(git, &args, paths).cwd(repo).run()?;
    let after = stash_tip();
    let Some(after) = after.filter(|a| Some(a) != before.as_ref()) else {
        return Err(Error::InvalidInput("nothing to discard".into()));
    };
    let backup = save_backup(git, repo, stem, &after, &message)?;
    git.command(["stash", "drop", "-q"]).cwd(repo).run()?;
    Ok(backup)
}

/// Deletes restore points older than [`BACKUP_RETENTION_SECS`]. Returns how many were removed.
pub fn prune_backups(git: &Git, repo: &Path) -> Result<usize> {
    let out = git
        .command(["for-each-ref", "--format=%(refname)", BACKUP_PREFIX])
        .cwd(repo)
        .run()?;
    let cutoff = now_secs().saturating_sub(BACKUP_RETENTION_SECS);
    let mut removed = 0;
    for name in out.stdout.lines() {
        let short = name.strip_prefix(BACKUP_PREFIX).unwrap_or(name);
        // Composer points carry milliseconds; a name without a time is kept.
        let (_, _, ts) = crate::recovery::parse_name(short);
        if ts != 0 && ts < cutoff {
            git.command(["update-ref", "-d", name]).cwd(repo).run()?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommitRequest {
    pub summary: String,
    pub description: Option<String>,
    pub amend: bool,
    /// Sign (`-S`) or not (`--no-gpg-sign`); `None` follows `commit.gpgsign`.
    pub sign: Option<bool>,
    pub skip_hooks: bool,
    /// `Name <email>` entries appended as `Co-authored-by:` trailers.
    pub co_authors: Vec<String>,
}

/// Builds the full commit message from its parts.
pub fn commit_message(req: &CommitRequest) -> Result<String> {
    let summary = req.summary.trim();
    if summary.is_empty() {
        return Err(Error::InvalidInput("commit summary is empty".into()));
    }
    let mut msg = summary.to_string();
    if let Some(d) = req
        .description
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        msg.push_str("\n\n");
        msg.push_str(d);
    }
    let trailers: Vec<String> = req
        .co_authors
        .iter()
        .map(|c| c.trim())
        .filter(|c| !c.is_empty())
        .map(|c| format!("Co-authored-by: {c}"))
        .collect();
    if !trailers.is_empty() {
        msg.push_str("\n\n");
        msg.push_str(&trailers.join("\n"));
    }
    Ok(msg)
}

/// Commits the index. Returns the new HEAD sha.
pub fn commit(git: &Git, repo: &Path, req: &CommitRequest) -> Result<String> {
    commit_with_output(git, repo, req).map(|(sha, _)| sha)
}

/// Commits the index. Returns the new HEAD sha and what the commit hooks printed.
pub fn commit_with_output(git: &Git, repo: &Path, req: &CommitRequest) -> Result<(String, String)> {
    let message = commit_message(req)?;
    let mut args: Vec<&str> = vec!["commit", "-q", "--cleanup=strip", "-m", &message];
    if req.amend {
        // An amend rewrites history: the replaced commit stays reachable from a restore point.
        let head = git
            .command(["rev-parse", "--verify", "HEAD"])
            .cwd(repo)
            .run()?;
        save_backup(
            git,
            repo,
            "amend",
            head.stdout.trim(),
            "arbor-backup: amend",
        )?;
        args.push("--amend");
    }
    match req.sign {
        Some(true) => args.push("-S"),
        Some(false) => args.push("--no-gpg-sign"),
        None => {}
    }
    if req.skip_hooks {
        args.push("--no-verify");
    }
    // With -q git prints nothing itself: what remains comes from the hooks, whose
    // standard output git sends to standard error.
    let out = git.command(args).cwd(repo).run()?;
    let head = git.command(["rev-parse", "HEAD"]).cwd(repo).run()?;
    let printed = format!("{}{}", out.stdout, out.stderr);
    Ok((
        head.stdout.trim().to_string(),
        printed.trim_end().to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2() {
        let out = [
            "# branch.oid 1111111111111111111111111111111111111111",
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +2 -1",
            "1 M. N... 100644 100644 100644 aaaa bbbb src/a.rs",
            "1 .M N... 100644 100644 100644 aaaa bbbb src/b.rs",
            "1 MM N... 100644 100644 100644 aaaa bbbb src/c d.rs",
            "2 R. N... 100644 100644 100644 aaaa bbbb R100 new.rs",
            "old.rs",
            "u UU N... 100644 100644 100644 100644 aaaa bbbb cccc conflict.txt",
            "? notes.txt",
            "",
        ]
        .join("\0");
        let st = parse_porcelain_v2(&out);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!((st.ahead, st.behind), (2, 1));
        let staged: Vec<_> = st.staged.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(staged, ["src/a.rs", "src/c d.rs", "new.rs"]);
        assert_eq!(st.staged[2].old_path.as_deref(), Some("old.rs"));
        assert_eq!(st.staged[2].status, FileStatus::Renamed);
        let unstaged: Vec<_> = st.unstaged.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(unstaged, ["src/b.rs", "src/c d.rs", "notes.txt"]);
        assert_eq!(st.unstaged[2].status, FileStatus::Untracked);
        assert_eq!(st.conflicted[0].path, "conflict.txt");
    }

    #[test]
    fn builds_commit_messages() {
        let msg = commit_message(&CommitRequest {
            summary: "  Fix it ".into(),
            description: Some("Details\n".into()),
            co_authors: vec!["Ada <ada@example.invalid>".into()],
            ..Default::default()
        })
        .unwrap();
        assert_eq!(
            msg,
            "Fix it\n\nDetails\n\nCo-authored-by: Ada <ada@example.invalid>"
        );
        assert!(commit_message(&CommitRequest::default()).is_err());
    }
}
