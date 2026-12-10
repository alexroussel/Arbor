//! Git LFS through the `git lfs` extension: setup, tracked patterns, files and download.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::git_exec::{CancelToken, Git, Progress};
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LfsStatus {
    /// `git lfs` version, `None` when the extension is not installed.
    pub version: Option<String>,
    /// The LFS filters and hooks are set up for this repository.
    pub ready: bool,
    pub patterns: Vec<LfsPattern>,
    /// Files stored in LFS at HEAD.
    pub files: u32,
    /// Of those, files whose content is not downloaded (pointer files in the working tree).
    pub missing: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LfsPattern {
    pub pattern: String,
    /// Attributes file declaring it, relative to the repository root.
    pub source: String,
}

#[derive(Deserialize)]
struct TrackJson {
    #[serde(default)]
    patterns: Option<Vec<TrackEntry>>,
}

#[derive(Deserialize)]
struct TrackEntry {
    pattern: String,
    source: String,
    #[serde(default = "yes")]
    tracked: bool,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
struct FilesJson {
    files: Option<Vec<FileEntry>>,
}

#[derive(Deserialize)]
struct FileEntry {
    #[serde(default)]
    checkout: bool,
}

fn lfs_version(git: &Git) -> Option<String> {
    let out = git.command(["lfs", "version"]).run().ok()?.stdout;
    // "git-lfs/3.7.1 (GitHub; …)"
    let v = out.split_whitespace().next()?.strip_prefix("git-lfs/")?;
    Some(v.to_string())
}

fn json<T: serde::de::DeserializeOwned>(git: &Git, repo: &Path, args: &[&str]) -> Result<T> {
    let out = git.command(args).cwd(repo).run()?.stdout;
    serde_json::from_str(&out).map_err(|e| Error::GitFailed {
        code: None,
        stderr: format!("unexpected git lfs output: {e}"),
    })
}

/// LFS state of the repository. Never fails because LFS is missing: `version` is `None`.
pub fn status(git: &Git, repo: &Path) -> Result<LfsStatus> {
    let Some(version) = lfs_version(git) else {
        return Ok(LfsStatus {
            version: None,
            ready: false,
            patterns: Vec::new(),
            files: 0,
            missing: 0,
        });
    };
    let filter = git
        .command(["config", "--get", "filter.lfs.process"])
        .cwd(repo)
        .run_unchecked()?
        .1
        .stdout;
    let hooks = git
        .command(["rev-parse", "--git-path", "hooks/pre-push"])
        .cwd(repo)
        .run()?
        .stdout;
    let hook = std::fs::read_to_string(repo.join(hooks.trim())).unwrap_or_default();
    let ready = !filter.trim().is_empty() && hook.contains("git lfs");

    let track: TrackJson = json(git, repo, &["lfs", "track", "--json"])?;
    let patterns = track
        .patterns
        .unwrap_or_default()
        .into_iter()
        .filter(|p| p.tracked)
        .map(|p| LfsPattern {
            pattern: p.pattern,
            source: p.source,
        })
        .collect();
    let has_head = git
        .command(["rev-parse", "--verify", "-q", "HEAD"])
        .cwd(repo)
        .run_unchecked()?
        .0
        == Some(0);
    let files: Vec<FileEntry> = if has_head {
        json::<FilesJson>(git, repo, &["lfs", "ls-files", "--json"])?
            .files
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    Ok(LfsStatus {
        version: Some(version),
        ready,
        patterns,
        files: files.len() as u32,
        missing: files.iter().filter(|f| !f.checkout).count() as u32,
    })
}

fn validate_pattern(pattern: &str) -> Result<()> {
    if pattern.trim().is_empty() || pattern.contains(['\n', '\r', '\0']) {
        return Err(Error::InvalidInput(format!("invalid pattern: {pattern:?}")));
    }
    Ok(())
}

/// Sets up the LFS filters and hooks for this repository only (`git lfs install --local`).
pub fn install(git: &Git, repo: &Path) -> Result<()> {
    git.command(["lfs", "install", "--local"]).cwd(repo).run()?;
    Ok(())
}

/// Stores files matching `pattern` in LFS from now on (edits `.gitattributes`).
pub fn track(git: &Git, repo: &Path, pattern: &str) -> Result<()> {
    validate_pattern(pattern)?;
    git.command(["lfs", "track", "--", pattern])
        .cwd(repo)
        .run()?;
    Ok(())
}

pub fn untrack(git: &Git, repo: &Path, pattern: &str) -> Result<()> {
    validate_pattern(pattern)?;
    git.command(["lfs", "untrack", "--", pattern])
        .cwd(repo)
        .run()?;
    Ok(())
}

/// Downloads the LFS content of the current checkout. Network.
pub fn pull(
    git: &Git,
    repo: &Path,
    cancel: &CancelToken,
    on_progress: impl FnMut(Progress),
) -> Result<()> {
    crate::remote::network(git, repo, &["lfs", "pull"], cancel, on_progress)?;
    Ok(())
}
