//! Local workspaces: the state of many repositories at once, for the status table of a
//! project folder.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::git_exec::Git;
use crate::{remote, status};

/// One repository's row in a workspace's status table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RepoSummary {
    pub path: String,
    /// `false` when the folder is gone or is no longer a repository; the other fields are
    /// then empty.
    pub exists: bool,
    /// Current branch, or `None` on a detached HEAD.
    pub branch: Option<String>,
    /// Short commit id of a detached HEAD.
    pub detached_at: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// Staged and unstaged files (a file changed in both counts once).
    pub changes: u32,
    pub conflicts: u32,
    /// Unix seconds.
    pub last_fetch: Option<i64>,
    /// Why the state could not be read, for a folder that exists.
    pub error: Option<String>,
}

impl RepoSummary {
    fn missing(path: &Path) -> Self {
        Self {
            path: path.to_string_lossy().into_owned(),
            exists: false,
            branch: None,
            detached_at: None,
            upstream: None,
            ahead: 0,
            behind: 0,
            changes: 0,
            conflicts: 0,
            last_fetch: None,
            error: None,
        }
    }
}

/// The state of one repository; never fails, errors end up in the row.
pub fn summary(git: &Git, path: &Path) -> RepoSummary {
    let mut row = RepoSummary::missing(path);
    if !path.is_dir() {
        return row;
    }
    row.exists = true;
    match status::status(git, path) {
        Ok(s) => {
            let mut changed: Vec<&str> = s
                .staged
                .iter()
                .chain(&s.unstaged)
                .map(|f| f.path.as_str())
                .collect();
            changed.sort_unstable();
            changed.dedup();
            row.changes = changed.len() as u32;
            row.conflicts = s.conflicted.len() as u32;
            row.detached_at = if s.branch.is_none() {
                s.head.as_deref().map(|h| h.chars().take(7).collect())
            } else {
                None
            };
            row.branch = s.branch;
            row.upstream = s.upstream;
            row.ahead = s.ahead;
            row.behind = s.behind;
        }
        Err(e) => {
            row.error = Some(e.to_string());
            return row;
        }
    }
    row.last_fetch = remote::last_fetch(git, path).ok().flatten();
    row
}

/// The state of every repository, read a few at a time, in the order given.
pub fn summaries(git: &Git, paths: &[PathBuf]) -> Vec<RepoSummary> {
    const WORKERS: usize = 6;
    let mut rows: Vec<Option<RepoSummary>> = vec![None; paths.len()];
    for (chunk_paths, chunk_rows) in paths.chunks(WORKERS).zip(rows.chunks_mut(WORKERS)) {
        std::thread::scope(|scope| {
            for (p, slot) in chunk_paths.iter().zip(chunk_rows.iter_mut()) {
                scope.spawn(move || *slot = Some(summary(git, p)));
            }
        });
    }
    rows.into_iter().flatten().collect()
}
