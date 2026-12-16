//! Recognizes common git failures in git's own output, so the app can explain them in
//! plain words and offer a fix. Git runs with `LC_ALL=C`, so its messages are English.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::{Error, Result};

/// A failure git reported that Arbor knows how to explain.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Problem {
    /// Checkout, merge, pull… would overwrite uncommitted changes to tracked files.
    LocalChangesOverwritten { files: Vec<String> },
    /// The operation would overwrite files git does not track yet.
    UntrackedOverwritten { files: Vec<String> },
    /// `.git/index.lock` exists: another git is running, or one crashed and left it.
    IndexLocked,
    /// A merge, rebase or cherry-pick stopped on conflicts that are not resolved yet.
    UnmergedFiles,
    /// Committing needs `user.name` and `user.email`, and git has none.
    IdentityUnknown,
    /// A branch of that name exists already.
    BranchExists { branch: String },
    /// HEAD is not on a branch, so there is nothing to push or pull.
    DetachedHead,
    /// Nothing is staged.
    NothingToCommit,
    /// SSH does not know the server's key yet, or it changed.
    HostKeyFailed,
    /// The server could not be reached.
    NetworkUnreachable { host: Option<String> },
    /// The remote URL points to no repository, or one the account cannot see.
    RepositoryNotFound,
    /// The repository uses Git LFS and `git-lfs` is not installed.
    LfsMissing,
    /// Git refuses a repository owned by another user until it is marked as safe.
    DubiousOwnership { path: String },
    /// A path or pattern matched no file git knows.
    PathspecNoMatch { pathspec: String },
}

/// The known problem in a failed git command's `stderr`, if any.
pub fn diagnose(stderr: &str) -> Option<Problem> {
    let has = |needle: &str| stderr.contains(needle);
    // Only local git's own refusal counts: a server can print anything after `remote:`,
    // and this one leads to a change of the global configuration.
    if let Some(line) = stderr
        .lines()
        .find(|l| l.starts_with("fatal: detected dubious ownership in repository at "))
    {
        let path = quoted_after(line, "dubious ownership in repository at ")?;
        return Some(Problem::DubiousOwnership { path });
    }
    if has("Your local changes to the following files would be overwritten") {
        return Some(Problem::LocalChangesOverwritten {
            files: indented_list(stderr, "would be overwritten"),
        });
    }
    if has("untracked working tree files would be overwritten")
        || has("untracked working tree files would be removed")
    {
        return Some(Problem::UntrackedOverwritten {
            files: indented_list(stderr, "untracked working tree files would be"),
        });
    }
    if has("index.lock': File exists") || has("Another git process seems to be running") {
        return Some(Problem::IndexLocked);
    }
    if has("you need to resolve your current index first")
        || has("because you have unmerged files")
        || has("You have not concluded your merge")
        || has("is in the middle of a")
        || has("cannot switch branch while")
        || has("Exiting because of an unresolved conflict")
    {
        return Some(Problem::UnmergedFiles);
    }
    if has("Please tell me who you are")
        || has("Author identity unknown")
        || has("Committer identity unknown")
        || has("no email was given and auto-detection is disabled")
        || has("no name was given and auto-detection is disabled")
    {
        return Some(Problem::IdentityUnknown);
    }
    if let Some(branch) = quoted_after(stderr, "a branch named ") {
        if has("already exists") {
            return Some(Problem::BranchExists { branch });
        }
    }
    if has("You are not currently on a branch") {
        return Some(Problem::DetachedHead);
    }
    if has("nothing to commit") || has("no changes added to commit") {
        return Some(Problem::NothingToCommit);
    }
    if has("Host key verification failed") || has("REMOTE HOST IDENTIFICATION HAS CHANGED") {
        return Some(Problem::HostKeyFailed);
    }
    if has("Could not resolve host")
        || has("Could not resolve hostname")
        || has("Failed to connect to")
        || has("Connection timed out")
        || has("Network is unreachable")
        || has("Connection refused")
    {
        return Some(Problem::NetworkUnreachable {
            host: host_after(stderr),
        });
    }
    if has("Repository not found")
        || has("does not appear to be a git repository")
        || (has("repository '") && has("' not found"))
    {
        return Some(Problem::RepositoryNotFound);
    }
    if has("git-lfs: command not found")
        || has("git-lfs filter-process: git-lfs")
        || has("This repository is configured for Git LFS but 'git-lfs' was not found")
    {
        return Some(Problem::LfsMissing);
    }
    if let Some(pathspec) = quoted_after(stderr, "pathspec ") {
        if has("did not match any file") {
            return Some(Problem::PathspecNoMatch { pathspec });
        }
    }
    None
}

/// The text between quotes right after `marker`: git quotes with '…'.
fn quoted_after(stderr: &str, marker: &str) -> Option<String> {
    let rest = &stderr[stderr.find(marker)? + marker.len()..];
    let rest = rest.strip_prefix('\'')?;
    Some(rest[..rest.find('\'')?].to_string())
}

/// The tab-indented file list git prints under the line containing `marker`.
fn indented_list(stderr: &str, marker: &str) -> Vec<String> {
    stderr
        .lines()
        .skip_while(|l| !l.contains(marker))
        .skip(1)
        .take_while(|l| l.starts_with('\t') || l.starts_with("    "))
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

/// The host named by curl or ssh in "Could not resolve host: x" and the like.
fn host_after(stderr: &str) -> Option<String> {
    for marker in [
        "Could not resolve host: ",
        "Could not resolve hostname ",
        "Failed to connect to ",
    ] {
        if let Some(i) = stderr.find(marker) {
            let host: String = stderr[i + marker.len()..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
                .collect();
            if !host.is_empty() {
                return Some(host);
            }
        }
    }
    None
}

/// A lock younger than this may belong to a git that is still running.
pub const LOCK_MIN_AGE: Duration = Duration::from_secs(10);

/// Removes the repository's `index.lock` left behind by a git that stopped. Refuses one
/// changed in the last [`LOCK_MIN_AGE`], which a running git may still hold. Returns
/// whether a lock was there.
pub fn remove_stale_index_lock(git: &Git, repo: &Path) -> Result<bool> {
    let out = git
        .command(["rev-parse", "--git-path", "index.lock"])
        .cwd(repo)
        .run()?;
    let mut lock = PathBuf::from(out.stdout.trim());
    if lock.is_relative() {
        lock = repo.join(lock);
    }
    let meta = match std::fs::symlink_metadata(&lock) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    if !meta.is_file() {
        return Err(Error::InvalidInput("the index lock is not a file".into()));
    }
    let age = meta.modified()?.elapsed().unwrap_or_default();
    if age < LOCK_MIN_AGE {
        return Err(Error::InvalidInput(
            "the index lock is recent: another git may still be running".into(),
        ));
    }
    std::fs::remove_file(&lock)?;
    Ok(true)
}

/// Marks `dir` as safe for git (`safe.directory`), in `file` or the global configuration,
/// so a repository owned by another user opens. Does nothing when it is listed already.
pub fn trust_directory(git: &Git, file: Option<&Path>, dir: &str) -> Result<()> {
    if dir.trim().is_empty() || dir.chars().any(char::is_control) {
        return Err(Error::InvalidInput("not a folder path".into()));
    }
    if !Path::new(dir).is_dir() {
        return Err(Error::PathNotFound(PathBuf::from(dir)));
    }
    // Trust only a folder git itself refuses for its owner: never a path taken on faith.
    let (_, probe) = git
        .command(["rev-parse", "--git-dir"])
        .cwd(Path::new(dir))
        .run_unchecked()?;
    let refused = match diagnose(&probe.stderr) {
        Some(Problem::DubiousOwnership { path }) => same_folder(&path, dir),
        _ => false,
    };
    if !refused {
        return Err(Error::InvalidInput(
            "git does not refuse this folder: nothing to trust".into(),
        ));
    }
    add_safe_directory(git, file, dir)
}

/// Whether two spellings of a path name the same existing folder.
fn same_folder(a: &str, b: &str) -> bool {
    match (dunce::canonicalize(a), dunce::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Adds `dir` to `safe.directory` in `file` or the global configuration, once. Callers
/// check first that the folder needs it: see [`trust_directory`].
pub fn add_safe_directory(git: &Git, file: Option<&Path>, dir: &str) -> Result<()> {
    let scope = |args: &mut Vec<String>| match file {
        Some(f) => args.extend(["--file".into(), f.to_string_lossy().into_owned()]),
        None => args.push("--global".into()),
    };
    let mut get: Vec<String> = vec!["config".into()];
    scope(&mut get);
    get.extend(["--get-all".into(), "safe.directory".into()]);
    let listed = git.command(&get).run_unchecked()?;
    if listed.1.stdout.lines().any(|l| l == dir) {
        return Ok(());
    }
    let mut add: Vec<String> = vec!["config".into()];
    scope(&mut add);
    add.extend(["--add".into(), "safe.directory".into(), dir.into()]);
    git.command(&add).run()?;
    Ok(())
}
