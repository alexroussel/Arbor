//! Ignoring files: appending patterns to `.gitignore` or to the local exclude file.

use std::io::Write;
use std::path::{Path, PathBuf};

use crate::git_exec::Git;
use crate::{Error, Result};

/// Where an ignore pattern goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum IgnoreScope {
    /// The `.gitignore` at the root of the working tree, shared through commits.
    Shared,
    /// `.git/info/exclude`, for this clone only.
    Local,
}

fn validate_pattern(pattern: &str) -> Result<&str> {
    let p = pattern.trim();
    if p.is_empty() || p.starts_with('#') || p.contains(['\n', '\r', '\0']) {
        return Err(Error::InvalidInput(format!(
            "invalid ignore pattern: {pattern}"
        )));
    }
    Ok(p)
}

/// The file a pattern in `scope` is written to.
pub fn ignore_file(git: &Git, repo: &Path, scope: IgnoreScope) -> Result<PathBuf> {
    Ok(match scope {
        IgnoreScope::Shared => repo.join(".gitignore"),
        IgnoreScope::Local => {
            let out = git
                .command(["rev-parse", "--git-path", "info/exclude"])
                .cwd(repo)
                .run()?;
            repo.join(out.stdout.trim())
        }
    })
}

/// Appends `pattern` to the ignore file of `scope` (created if missing) unless it is
/// already there. Returns false when it was.
pub fn add_ignore(git: &Git, repo: &Path, pattern: &str, scope: IgnoreScope) -> Result<bool> {
    let pattern = validate_pattern(pattern)?;
    let file = ignore_file(git, repo, scope)?;
    // A cloned repository could ship the ignore file as a link to a file elsewhere.
    match std::fs::symlink_metadata(&file) {
        Ok(m) if !m.file_type().is_file() => {
            return Err(Error::InvalidInput(format!(
                "{} is not a regular file",
                file.display()
            )))
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    let current = std::fs::read_to_string(&file).unwrap_or_default();
    if current.lines().any(|l| l.trim() == pattern) {
        return Ok(false);
    }
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file)?;
    if !std::fs::symlink_metadata(&file)?.file_type().is_file() {
        return Err(Error::InvalidInput(format!("{} changed", file.display())));
    }
    let sep = if current.is_empty() || current.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    writeln!(f, "{sep}{pattern}")?;
    Ok(true)
}

/// Untracked files of the working tree that `pattern` would ignore (a preview).
pub fn matching_untracked(git: &Git, repo: &Path, pattern: &str) -> Result<Vec<String>> {
    let pattern = validate_pattern(pattern)?;
    let out = git
        .command([
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude",
            pattern,
        ])
        .cwd(repo)
        .run()?;
    Ok(out
        .stdout
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect())
}
