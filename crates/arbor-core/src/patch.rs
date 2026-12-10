//! Applying a patch file to the working tree.

use std::path::Path;

use serde::Serialize;

use crate::git_exec::Git;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome {
    /// Files the patch touched.
    pub files: Vec<String>,
    /// Files left with conflict markers, to resolve in the merge tool.
    pub conflicts: Vec<String>,
}

fn unmerged(git: &Git, repo: &Path) -> Result<Vec<String>> {
    let out = git.command(["ls-files", "-u", "-z"]).cwd(repo).run()?;
    let mut files: Vec<String> = out
        .stdout
        .split('\0')
        .filter_map(|e| e.split_once('\t').map(|(_, p)| p.to_string()))
        .collect();
    files.dedup();
    Ok(files)
}

/// Applies the patch in `file` (a plain diff or `git format-patch` output) to the index and
/// the working tree, falling back to a three-way merge: parts that do not apply cleanly are
/// left as conflicts. Nothing is committed. Fails, changing nothing, when the patch does
/// not apply at all.
pub fn apply_patch(git: &Git, repo: &Path, file: &Path) -> Result<ApplyOutcome> {
    if !file.is_file() {
        return Err(Error::InvalidInput(format!(
            "not a file: {}",
            file.display()
        )));
    }
    let file = file.to_string_lossy().into_owned();
    let stat = git
        .command(["apply", "--numstat", "-z", "--", &file])
        .cwd(repo)
        .run()?;
    let files: Vec<String> = stat
        .stdout
        .split('\0')
        .filter_map(|e| e.splitn(3, '\t').nth(2).map(str::to_string))
        .filter(|p| !p.is_empty())
        .collect();
    if files.is_empty() {
        return Err(Error::InvalidInput("the file contains no patch".into()));
    }
    let (code, out) = git
        .command(["apply", "--3way", "--whitespace=nowarn", "--", &file])
        .cwd(repo)
        .run_unchecked()?;
    let conflicts = unmerged(git, repo)?;
    if code != Some(0) && conflicts.is_empty() {
        return Err(Error::InvalidInput(out.stderr.trim().to_string()));
    }
    Ok(ApplyOutcome { files, conflicts })
}
