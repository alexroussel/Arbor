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
    Ok(RepoInfo {
        name: display_name(&root),
        path: root,
        head_branch,
        is_bare,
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
    if dest.exists() && std::fs::read_dir(dest)?.next().is_some() {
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
