//! Conflict resolution: the three versions of a conflicted file, git's own merge of them split
//! into regions, and the ways to settle a file (a written result, or one side as a whole).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::diff::{looks_binary, validate_path, write_worktree_file};
use crate::git_exec::Git;
use crate::merge::git_dir;
use crate::{Error, Result};

/// Long conflict markers, so a line of the file never looks like one.
const MARKER: usize = 41;

/// A stretch of the merged file: lines both sides agree on (or that git merged cleanly), or a
/// conflict between the two sides.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MergeRegion {
    Same {
        lines: Vec<String>,
    },
    Conflict {
        ours: Vec<String>,
        /// Empty when there is no common ancestor version.
        base: Vec<String>,
        theirs: Vec<String>,
    },
}

/// A conflicted file, as the merge tool shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConflictFile {
    pub path: String,
    /// Whether each version exists (`false`: the file was deleted on that side).
    pub has_base: bool,
    pub has_ours: bool,
    pub has_theirs: bool,
    /// A binary file can only be settled by taking one side.
    pub binary: bool,
    /// Every version ends with a newline (the usual case).
    pub final_newline: bool,
    /// Empty for a binary file or when a side is missing.
    pub regions: Vec<MergeRegion>,
}

/// Which side to keep for a whole file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Ours,
    Theirs,
}

fn stage(git: &Git, repo: &Path, n: u8, path: &str) -> Option<Vec<u8>> {
    git.command(["show", &format!(":{n}:{path}")])
        .cwd(repo)
        .run_bytes()
        .ok()
}

/// Splits `git merge-file --diff3` output into regions.
pub fn parse_merged(text: &str) -> Vec<MergeRegion> {
    let open = "<".repeat(MARKER);
    let base_mark = "|".repeat(MARKER);
    let sep = "=".repeat(MARKER);
    let close = ">".repeat(MARKER);
    enum At {
        Same,
        Ours,
        Base,
        Theirs,
    }
    let mut regions = Vec::new();
    let mut same: Vec<String> = Vec::new();
    let (mut ours, mut base, mut theirs) = (Vec::new(), Vec::new(), Vec::new());
    let mut at = At::Same;
    let body = text.strip_suffix('\n').unwrap_or(text);
    if body.is_empty() {
        return regions;
    }
    for line in body.split('\n') {
        let marker = |m: &str| line.strip_suffix('\r').unwrap_or(line).starts_with(m);
        match at {
            At::Same if marker(&open) => {
                if !same.is_empty() {
                    regions.push(MergeRegion::Same {
                        lines: std::mem::take(&mut same),
                    });
                }
                at = At::Ours;
            }
            At::Same => same.push(line.to_string()),
            At::Ours if marker(&base_mark) => at = At::Base,
            At::Ours | At::Base if marker(&sep) => at = At::Theirs,
            At::Ours => ours.push(line.to_string()),
            At::Base => base.push(line.to_string()),
            At::Theirs if marker(&close) => {
                regions.push(MergeRegion::Conflict {
                    ours: std::mem::take(&mut ours),
                    base: std::mem::take(&mut base),
                    theirs: std::mem::take(&mut theirs),
                });
                at = At::Same;
            }
            At::Theirs => theirs.push(line.to_string()),
        }
    }
    if !same.is_empty() {
        regions.push(MergeRegion::Same { lines: same });
    }
    regions
}

/// The three versions of conflicted `path` and git's merge of them.
pub fn conflict_file(git: &Git, repo: &Path, path: &str) -> Result<ConflictFile> {
    validate_path(path)?;
    let base = stage(git, repo, 1, path);
    let ours = stage(git, repo, 2, path);
    let theirs = stage(git, repo, 3, path);
    if ours.is_none() && theirs.is_none() {
        return Err(Error::InvalidInput(format!(
            "not a conflicted file: {path}"
        )));
    }
    let versions = [&base, &ours, &theirs];
    let binary = versions.iter().any(|v| {
        v.as_deref()
            .is_some_and(|b| looks_binary(b) || std::str::from_utf8(b).is_err())
    });
    let final_newline = versions
        .iter()
        .filter_map(|v| v.as_deref())
        .all(|b| b.is_empty() || b.ends_with(b"\n"));
    let mut file = ConflictFile {
        path: path.to_string(),
        has_base: base.is_some(),
        has_ours: ours.is_some(),
        has_theirs: theirs.is_some(),
        binary,
        final_newline,
        regions: Vec::new(),
    };
    let (Some(ours), Some(theirs)) = (ours, theirs) else {
        return Ok(file);
    };
    if binary {
        return Ok(file);
    }
    let work = git_dir(git, repo)?.join("arbor-merge");
    std::fs::create_dir_all(&work)?;
    std::fs::write(work.join("ours"), &ours)?;
    std::fs::write(work.join("base"), base.unwrap_or_default())?;
    std::fs::write(work.join("theirs"), &theirs)?;
    let marker = format!("--marker-size={MARKER}");
    let (code, out) = git
        .command([
            "merge-file",
            "-p",
            "--diff3",
            &marker,
            "-L",
            "ours",
            "-L",
            "base",
            "-L",
            "theirs",
            "ours",
            "base",
            "theirs",
        ])
        .cwd(&work)
        .run_unchecked()?;
    let _ = std::fs::remove_dir_all(&work);
    // The exit code is the number of conflicts; a negative one is an error.
    if code.is_none_or(|c| c < 0) {
        return Err(Error::InvalidInput(format!(
            "cannot merge {path}: {}",
            out.stderr.trim()
        )));
    }
    file.regions = parse_merged(&out.stdout);
    Ok(file)
}

/// Writes `content` as the resolution of `path` and marks it resolved (stages it).
pub fn resolve(git: &Git, repo: &Path, path: &str, content: &str) -> Result<()> {
    validate_path(path)?;
    write_worktree_file(repo, path, content.as_bytes())?;
    git.command(["add", "--", path]).cwd(repo).run()?;
    Ok(())
}

/// Marks `path` resolved as it is in the working tree (after an external tool edited it).
pub fn mark_resolved(git: &Git, repo: &Path, path: &str) -> Result<()> {
    validate_path(path)?;
    if repo.join(path).exists() {
        git.command(["add", "--", path]).cwd(repo).run()?;
    } else {
        git.command(["rm", "-q", "--cached", "--", path])
            .cwd(repo)
            .run()?;
    }
    Ok(())
}

/// Settles each of `paths` by keeping one side as a whole; a side that deleted the file
/// deletes it.
pub fn take_side(git: &Git, repo: &Path, paths: &[String], side: Side) -> Result<()> {
    let n = match side {
        Side::Ours => 2,
        Side::Theirs => 3,
    };
    for path in paths {
        validate_path(path)?;
        if stage(git, repo, n, path).is_some() {
            let flag = match side {
                Side::Ours => "--ours",
                Side::Theirs => "--theirs",
            };
            git.command(["checkout", flag, "--", path])
                .cwd(repo)
                .run()?;
            git.command(["add", "--", path]).cwd(repo).run()?;
        } else {
            git.command(["rm", "-q", "-f", "--", path])
                .cwd(repo)
                .run()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_regions() {
        let m = |c: char| c.to_string().repeat(MARKER);
        let text = format!(
            "a\n{} ours\nO\n{} base\nB\n{}\nT1\nT2\n{} theirs\nz\n",
            m('<'),
            m('|'),
            m('='),
            m('>')
        );
        assert_eq!(
            parse_merged(&text),
            vec![
                MergeRegion::Same {
                    lines: vec!["a".into()]
                },
                MergeRegion::Conflict {
                    ours: vec!["O".into()],
                    base: vec!["B".into()],
                    theirs: vec!["T1".into(), "T2".into()],
                },
                MergeRegion::Same {
                    lines: vec!["z".into()]
                },
            ]
        );
        assert!(parse_merged("").is_empty());
    }
}
