//! Repository discovery, init and clone.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::git_exec::{CancelToken, Git, Progress};
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RepoInfo {
    /// Canonical path of the working tree (or of the git dir for bare repos).
    pub path: PathBuf,
    /// Display name (folder name).
    pub name: String,
    /// Current branch, `None` when HEAD is detached.
    pub head_branch: Option<String>,
    pub is_bare: bool,
    /// For a linked worktree: the folder of the repository it belongs to (its main
    /// worktree, or the bare repository). `None` otherwise.
    pub worktree_of: Option<PathBuf>,
}

/// Canonicalizes a path without the Windows `\\?\` prefix.
pub fn canonical(path: &Path) -> Result<PathBuf> {
    if !path.exists() {
        return Err(Error::PathNotFound(path.to_path_buf()));
    }
    Ok(dunce::canonicalize(path)?)
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// A repository found by [`scan`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundRepo {
    pub path: PathBuf,
    pub name: String,
}

/// Folders never worth descending into when looking for repositories.
const SCAN_SKIP: &[&str] = &["node_modules", "target", "vendor", "bower_components"];

/// Finds working-tree repositories under `root`, at most `max_depth` levels down (the root
/// itself is level 0), stopping after `limit` results. It does not descend into a
/// repository, hidden folders, [`SCAN_SKIP`] folders or symbolic links. Sorted by path.
pub fn scan(root: &Path, max_depth: usize, limit: usize) -> Result<Vec<FoundRepo>> {
    let root = canonical(root)?;
    if !root.is_dir() {
        return Err(Error::InvalidInput(format!(
            "not a folder: {}",
            root.display()
        )));
    }
    let mut found = Vec::new();
    let mut pending = vec![(root, 0usize)];
    while let Some((dir, depth)) = pending.pop() {
        if found.len() >= limit {
            break;
        }
        if dir.join(".git").exists() {
            found.push(FoundRepo {
                name: display_name(&dir),
                path: dir,
            });
            continue;
        }
        if depth >= max_depth {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue; // unreadable folders are skipped, not fatal
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            // `file_type` does not follow symbolic links, which avoids cycles.
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            if is_dir && !name.starts_with('.') && !SCAN_SKIP.contains(&name.as_ref()) {
                pending.push((entry.path(), depth + 1));
            }
        }
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(found)
}

/// Opens the repository containing `path` (walking up like `git` does).
pub fn discover(path: &Path) -> Result<RepoInfo> {
    let path = canonical(path)?;
    let repo = gix::discover(&path).map_err(|_| Error::NotARepository(path.clone()))?;
    let is_bare = repo.is_bare();
    let root = match repo.workdir() {
        Some(wd) => dunce::canonicalize(wd)?,
        None => dunce::canonicalize(repo.git_dir())?,
    };
    let head_branch = repo
        .head_name()
        .ok()
        .flatten()
        .map(|name| name.shorten().to_string());
    let worktree_of = match (
        dunce::canonicalize(repo.git_dir()),
        dunce::canonicalize(repo.common_dir()),
    ) {
        (Ok(own), Ok(common)) if own != common => {
            // `<main>/.git` for a regular repository, the repository itself when bare.
            if common.file_name().is_some_and(|n| n == ".git") {
                common.parent().map(Path::to_path_buf)
            } else {
                Some(common)
            }
        }
        _ => None,
    };
    Ok(RepoInfo {
        name: display_name(&root),
        path: root,
        head_branch,
        is_bare,
        worktree_of,
    })
}

#[derive(Debug, Clone, Default)]
pub struct InitOptions {
    /// Initial branch name; defaults to `main`.
    pub initial_branch: Option<String>,
    /// Contents of a `.gitignore` to write, if any.
    pub gitignore: Option<String>,
    /// Contents of a `LICENSE` file to write, if any.
    pub license: Option<String>,
}

/// Creates (if needed) `path` and runs `git init` in it.
pub fn init(git: &Git, path: &Path, opts: &InitOptions) -> Result<RepoInfo> {
    if path.join(".git").exists() {
        return Err(Error::InvalidInput(format!(
            "{} is already a git repository",
            path.display()
        )));
    }
    std::fs::create_dir_all(path)?;
    let branch = opts.initial_branch.as_deref().unwrap_or("main");
    validate_branch_name(branch)?;
    git.command(["init", "-b", branch]).cwd(path).run()?;
    if let Some(content) = &opts.gitignore {
        std::fs::write(path.join(".gitignore"), content)?;
    }
    if let Some(content) = &opts.license {
        std::fs::write(path.join("LICENSE"), content)?;
    }
    discover(path)
}

/// Rejects names git would refuse (and anything that could be read as an option).
pub fn validate_branch_name(name: &str) -> Result<()> {
    let bad = name.is_empty()
        || name.starts_with('-')
        || name.contains("..")
        || name.ends_with('/')
        || name.ends_with(".lock")
        || name
            .chars()
            .any(|c| c.is_whitespace() || "~^:?*[\\".contains(c) || c.is_control());
    if bad {
        return Err(Error::InvalidInput(format!("invalid branch name: {name}")));
    }
    Ok(())
}

#[derive(Debug, Clone, Default)]
pub struct CloneOptions {
    /// Shallow clone depth, if any.
    pub depth: Option<u32>,
}

/// Whether `dest` can receive a clone: it does not exist or is an empty directory.
pub fn destination_is_free(dest: &Path) -> bool {
    match std::fs::read_dir(dest) {
        Ok(mut entries) => entries.next().is_none(),
        Err(_) => !dest.exists(),
    }
}

/// Clones `url` into `dest`. `dest` must not exist or be an empty directory.
pub fn clone(
    git: &Git,
    url: &str,
    dest: &Path,
    opts: &CloneOptions,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<RepoInfo> {
    let url = url.trim();
    if url.is_empty() || url.starts_with('-') {
        return Err(Error::InvalidInput("invalid repository URL".into()));
    }
    if !destination_is_free(dest) {
        return Err(Error::DestinationNotEmpty(dest.to_path_buf()));
    }
    let mut args: Vec<String> = vec!["clone".into(), "--progress".into()];
    if let Some(depth) = opts.depth.filter(|d| *d > 0) {
        args.push("--depth".into());
        args.push(depth.to_string());
    }
    args.push("--".into());
    args.push(url.into());
    args.push(dest.to_string_lossy().into_owned());

    let result = git
        .command(&args)
        .timeout(None)
        .run_with(cancel, on_progress);
    if let Err(e) = result {
        // Do not leave a half-cloned folder behind.
        if dest.exists() {
            let _ = std::fs::remove_dir_all(dest);
        }
        return Err(e);
    }
    discover(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_names() {
        assert!(validate_branch_name("main").is_ok());
        assert!(validate_branch_name("feature/login").is_ok());
        assert!(validate_branch_name("-x").is_err());
        assert!(validate_branch_name("a..b").is_err());
        assert!(validate_branch_name("with space").is_err());
        assert!(validate_branch_name("").is_err());
    }
}
