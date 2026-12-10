//! Linked worktrees and submodules (listing reads porcelain output; writes use the git binary).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::repo::validate_branch_name;
use crate::{Error, Result};

fn run(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout)
}

/// Same folder, whatever the slashes or case git used to print it.
fn same_path(a: &Path, b: &Path) -> bool {
    match (dunce::canonicalize(a), dunce::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

/// Paths given to `git worktree` must not look like options.
fn validate_path(path: &str) -> Result<()> {
    if path.trim().is_empty() || path.starts_with('-') {
        return Err(Error::InvalidInput(format!("invalid path: {path}")));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    /// Folder of the worktree, as an absolute path.
    pub path: String,
    /// Display name: the folder name.
    pub name: String,
    /// Checked-out branch (short name); `None` when detached or bare.
    pub branch: Option<String>,
    /// Commit checked out; `None` for a bare main repository or an unborn branch.
    pub head: Option<String>,
    /// The repository's own working tree (listed first).
    pub is_main: bool,
    /// The worktree this repository was opened from.
    pub is_current: bool,
    pub locked: bool,
    /// Its folder is gone: `git worktree prune` would remove the entry.
    pub prunable: bool,
    /// Uncommitted changes (staged, unstaged and untracked files).
    pub changes: u32,
}

/// Changed entries of a working tree, untracked files included.
fn change_count(git: &Git, dir: &Path) -> u32 {
    git.command(["status", "--porcelain=v1", "--untracked-files=normal"])
        .cwd(dir)
        .run()
        .map(|o| o.stdout.lines().filter(|l| !l.is_empty()).count() as u32)
        .unwrap_or(0)
}

/// Every worktree of the repository at `repo`, the main one first.
pub fn list(git: &Git, repo: &Path) -> Result<Vec<Worktree>> {
    let out = run(git, repo, &["worktree", "list", "--porcelain"])?;
    let mut list = Vec::new();
    for (i, block) in out
        .split("\n\n")
        .filter(|b| !b.trim().is_empty())
        .enumerate()
    {
        let mut path = None;
        let mut wt = Worktree {
            path: String::new(),
            name: String::new(),
            branch: None,
            head: None,
            is_main: i == 0,
            is_current: false,
            locked: false,
            prunable: false,
            changes: 0,
        };
        let mut bare = false;
        for line in block.lines() {
            let (key, value) = line.split_once(' ').unwrap_or((line, ""));
            match key {
                "worktree" => path = Some(PathBuf::from(value)),
                "HEAD" => {
                    wt.head = Some(value.to_string()).filter(|h| !h.bytes().all(|b| b == b'0'))
                }
                "branch" => {
                    wt.branch = Some(
                        value
                            .strip_prefix("refs/heads/")
                            .unwrap_or(value)
                            .to_string(),
                    )
                }
                "bare" => bare = true,
                "locked" => wt.locked = true,
                "prunable" => wt.prunable = true,
                _ => {}
            }
        }
        let Some(path) = path else { continue };
        let path = dunce::canonicalize(&path).unwrap_or(path);
        wt.is_current = same_path(&path, repo);
        wt.name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned());
        if !bare && !wt.prunable && path.exists() {
            wt.changes = change_count(git, &path);
        }
        wt.path = path.to_string_lossy().into_owned();
        list.push(wt);
    }
    Ok(list)
}

/// What [`add`] checks out in the new worktree.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AddWorktree {
    /// Folder to create (must not exist, or be empty).
    pub path: String,
    /// Branch to check out there.
    pub branch: String,
    /// Create `branch` at `start` (default HEAD) instead of checking out an existing one.
    pub create: bool,
    pub start: Option<String>,
}

/// Creates a linked worktree; returns its absolute path.
pub fn add(git: &Git, repo: &Path, request: &AddWorktree) -> Result<String> {
    validate_path(&request.path)?;
    validate_branch_name(&request.branch)?;
    if let Some(start) = &request.start {
        if start.is_empty() || start.starts_with('-') || start.contains(char::is_whitespace) {
            return Err(Error::InvalidInput(format!("invalid revision: {start}")));
        }
    }
    let target = Path::new(&request.path);
    if target.exists() && std::fs::read_dir(target)?.next().is_some() {
        return Err(Error::InvalidInput(format!(
            "the folder is not empty: {}",
            request.path
        )));
    }
    let mut args: Vec<&str> = vec!["worktree", "add"];
    if request.create {
        args.extend(["-b", &request.branch, &request.path]);
        if let Some(start) = &request.start {
            args.push(start);
        }
    } else {
        args.extend([request.path.as_str(), request.branch.as_str()]);
    }
    run(git, repo, &args)?;
    Ok(dunce::canonicalize(target)?.to_string_lossy().into_owned())
}

/// Removes a linked worktree. Git refuses when it has uncommitted changes or untracked
/// files, so nothing unsaved is ever lost; its branch stays. Stale entries are pruned too.
pub fn remove(git: &Git, repo: &Path, path: &str) -> Result<()> {
    validate_path(path)?;
    let list = list(git, repo)?;
    let Some(wt) = list
        .iter()
        .find(|w| same_path(Path::new(&w.path), Path::new(path)))
    else {
        return Err(Error::InvalidInput(format!("not a worktree: {path}")));
    };
    if wt.is_main {
        return Err(Error::InvalidInput(
            "the main working tree cannot be removed".into(),
        ));
    }
    if wt.prunable {
        run(git, repo, &["worktree", "prune"])?;
    } else {
        run(git, repo, &["worktree", "remove", &wt.path])?;
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SubmoduleState {
    /// Checked out at the commit the superproject records.
    UpToDate,
    /// Registered but never initialized (its folder is empty).
    NotInitialized,
    /// Checked out at another commit than the recorded one.
    Modified,
    /// Merge conflict on the submodule entry.
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Submodule {
    /// Path relative to the superproject root.
    pub path: String,
    pub name: String,
    /// Commit checked out (or recorded, when not initialized).
    pub sha: String,
    pub state: SubmoduleState,
}

/// Direct submodules of the repository at `repo`.
pub fn submodules(git: &Git, repo: &Path) -> Result<Vec<Submodule>> {
    if !repo.join(".gitmodules").exists() {
        return Ok(Vec::new());
    }
    let out = git
        .command(["-c", "core.quotepath=off", "submodule", "status"])
        .cwd(repo)
        .run()?
        .stdout;
    // "<state><sha> <path>[ (<describe>)]", state being ' ', '-', '+' or 'U'.
    let mut list = Vec::new();
    for line in out.lines().filter(|l| l.len() > 41) {
        let state = match line.as_bytes()[0] {
            b'-' => SubmoduleState::NotInitialized,
            b'+' => SubmoduleState::Modified,
            b'U' => SubmoduleState::Conflict,
            _ => SubmoduleState::UpToDate,
        };
        let rest = &line[1..];
        let Some((sha, tail)) = rest.split_once(' ') else {
            continue;
        };
        let path = match tail.rfind(" (") {
            Some(i) if tail.ends_with(')') => &tail[..i],
            _ => tail,
        };
        list.push(Submodule {
            name: path.rsplit('/').next().unwrap_or(path).to_string(),
            path: path.to_string(),
            sha: sha.to_string(),
            state,
        });
    }
    Ok(list)
}

/// Initializes (if needed) and checks out a submodule at the recorded commit, recursively.
/// May fetch from the network.
pub fn update_submodule(git: &Git, repo: &Path, path: &str) -> Result<()> {
    validate_submodule_path(path)?;
    git.command(["submodule", "update", "--init", "--recursive", "--", path])
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run()?;
    Ok(())
}

fn validate_submodule_path(path: &str) -> Result<()> {
    validate_path(path)?;
    if path.split(['/', '\\']).any(|c| c == "..") || Path::new(path).is_absolute() {
        return Err(Error::InvalidInput(format!(
            "invalid submodule path: {path}"
        )));
    }
    Ok(())
}

/// Adds a submodule cloned from `url` at `path` (relative to the superproject) and stages it.
/// Fetches from the network.
pub fn add_submodule(
    git: &Git,
    repo: &Path,
    url: &str,
    path: &str,
    cancel: &crate::git_exec::CancelToken,
    on_progress: impl FnMut(crate::git_exec::Progress),
) -> Result<()> {
    validate_submodule_path(path)?;
    let url = url.trim();
    if url.is_empty() || url.starts_with('-') || url.contains(['\n', '\r', '\0']) {
        return Err(Error::InvalidInput(format!("invalid URL: {url}")));
    }
    crate::remote::network(
        git,
        repo,
        &["submodule", "add", "--progress", "--", url, path],
        cancel,
        on_progress,
    )?;
    Ok(())
}

/// Removes a submodule from the superproject and stages the removal. Refuses when the
/// submodule has local changes. Its repository stays in `.git/modules`, so its commits are
/// kept and adding it again is offline.
pub fn remove_submodule(git: &Git, repo: &Path, path: &str) -> Result<()> {
    validate_submodule_path(path)?;
    // Paths are literal: "*" or ":(glob)…" must not select other files.
    let literal = |args: &[&str]| {
        git.command(args)
            .cwd(repo)
            .env("GIT_LITERAL_PATHSPECS", "1")
            .run()
    };
    let entry = literal(&["ls-files", "-s", "-z", "--", path])?.stdout;
    let is_gitlink = entry
        .split('\0')
        .any(|e| e.starts_with("160000 ") && e.split_once('\t').map(|(_, p)| p) == Some(path));
    if !is_gitlink {
        return Err(Error::InvalidInput(format!("not a submodule: {path}")));
    }
    if repo.join(path).join(".git").exists() {
        literal(&["submodule", "deinit", "--", path])?;
    }
    literal(&["rm", "-q", "--", path])?;
    Ok(())
}
