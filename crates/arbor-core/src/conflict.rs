//! Conflict resolution: the three versions of a conflicted file, git's own merge of them split
//! into regions, and the ways to settle a file (a written result, or one side as a whole).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::diff::{looks_binary, validate_path, write_worktree_file};
use crate::git_exec::Git;
use crate::merge::git_dir;
use crate::{Error, Result};

/// Shortest conflict marker used; longer when a version has a longer run of marker characters,
/// so a line of the file never looks like a marker.
const MIN_MARKER: usize = 41;

/// A marker length longer than any run of `<`, `|`, `=` or `>` in `versions`.
fn marker_size(versions: &[&[u8]]) -> usize {
    let mut longest = 0;
    for v in versions {
        let mut run = 0;
        let mut prev = 0u8;
        for &b in *v {
            run = if matches!(b, b'<' | b'|' | b'=' | b'>') && b == prev {
                run + 1
            } else {
                1
            };
            prev = b;
            longest = longest.max(run);
        }
    }
    MIN_MARKER.max(longest + 1)
}

/// Settles conflicted files: `git` with paths taken literally (no pathspec magic or globs).
fn literal<'a, I: IntoIterator<Item = &'a str>>(git: &Git, repo: &Path, args: I) -> Result<()> {
    git.command(args)
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run()?;
    Ok(())
}

/// Fails unless `path` is a conflicted (unmerged) entry of the index.
fn ensure_conflicted(git: &Git, repo: &Path, path: &str) -> Result<()> {
    validate_path(path)?;
    let out = git
        .command(["ls-files", "-u", "-z", "--", path])
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run()?;
    let unmerged = out
        .stdout
        .split('\0')
        .filter_map(|e| e.split_once('\t'))
        .any(|(_, name)| name == path);
    if !unmerged {
        return Err(Error::InvalidInput(format!(
            "not a conflicted file: {path}"
        )));
    }
    Ok(())
}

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

/// Splits `git merge-file --diff3` output (markers of `size` characters, labelled `ours`,
/// `base` and `theirs`) into regions.
pub fn parse_merged(text: &str, size: usize) -> Vec<MergeRegion> {
    let open = format!("{} ours", "<".repeat(size));
    let base_mark = format!("{} base", "|".repeat(size));
    let sep = "=".repeat(size);
    let close = format!("{} theirs", ">".repeat(size));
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
        let marker = |m: &str| line.strip_suffix('\r').unwrap_or(line) == m;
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
    std::fs::write(work.join("base"), base.as_deref().unwrap_or_default())?;
    std::fs::write(work.join("theirs"), &theirs)?;
    let size = marker_size(&[&ours, base.as_deref().unwrap_or_default(), &theirs]);
    let marker = format!("--marker-size={size}");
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
    file.regions = parse_merged(&out.stdout, size);
    Ok(file)
}

/// Writes `content` as the resolution of `path` and marks it resolved (stages it).
pub fn resolve(git: &Git, repo: &Path, path: &str, content: &str) -> Result<()> {
    ensure_conflicted(git, repo, path)?;
    write_worktree_file(repo, path, content.as_bytes())?;
    literal(git, repo, ["add", "--", path])?;
    Ok(())
}

/// Marks `path` resolved as it is in the working tree (after an external tool edited it).
pub fn mark_resolved(git: &Git, repo: &Path, path: &str) -> Result<()> {
    ensure_conflicted(git, repo, path)?;
    if repo.join(path).exists() {
        literal(git, repo, ["add", "--", path])?;
    } else {
        literal(git, repo, ["rm", "-q", "--cached", "--", path])?;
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
        ensure_conflicted(git, repo, path)?;
        if stage(git, repo, n, path).is_some() {
            let flag = match side {
                Side::Ours => "--ours",
                Side::Theirs => "--theirs",
            };
            literal(git, repo, ["checkout", flag, "--", path])?;
            literal(git, repo, ["add", "--", path])?;
        } else {
            literal(git, repo, ["rm", "-q", "-f", "--", path])?;
        }
    }
    Ok(())
}

/// What an external merge tool needs for conflicted `path`: the base, ours and theirs versions
/// (`None` for a missing one) and the working file it writes the result to.
pub struct MergeInputs {
    pub base: Option<Vec<u8>>,
    pub ours: Option<Vec<u8>>,
    pub theirs: Option<Vec<u8>>,
    pub merged: std::path::PathBuf,
}

/// The inputs of an external merge for `path`. The working file must be a regular file inside
/// the repository (never a symbolic link), since the tool writes to it.
pub fn merge_inputs(git: &Git, repo: &Path, path: &str) -> Result<MergeInputs> {
    ensure_conflicted(git, repo, path)?;
    let rel = Path::new(path);
    if rel
        .components()
        .any(|c| !matches!(c, std::path::Component::Normal(_)))
    {
        return Err(Error::InvalidInput(format!("invalid path: {path}")));
    }
    let full = repo.join(rel);
    let meta = std::fs::symlink_metadata(&full).map_err(|_| {
        Error::InvalidInput(format!(
            "{path} is not in the working tree: take a side instead"
        ))
    })?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(Error::InvalidInput(format!("not a regular file: {path}")));
    }
    let root = dunce::canonicalize(repo)?;
    let merged = dunce::canonicalize(&full)?;
    if !merged.starts_with(&root) {
        return Err(Error::InvalidInput(format!(
            "path outside the repository: {path}"
        )));
    }
    Ok(MergeInputs {
        base: stage(git, repo, 1, path),
        ours: stage(git, repo, 2, path),
        theirs: stage(git, repo, 3, path),
        merged,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_regions() {
        let m = |c: char| c.to_string().repeat(MIN_MARKER);
        let text = format!(
            "a\n{} ours\nO\n{} base\nB\n{}\nT1\nT2\n{} theirs\nz\n",
            m('<'),
            m('|'),
            m('='),
            m('>')
        );
        assert_eq!(
            parse_merged(&text, MIN_MARKER),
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
        assert!(parse_merged("", MIN_MARKER).is_empty());
        // A line that only starts like a marker is content.
        let fake = format!("{} oursx\n", m('<'));
        assert_eq!(
            parse_merged(&fake, MIN_MARKER),
            vec![MergeRegion::Same {
                lines: vec![fake.trim_end().to_string()]
            }]
        );
    }

    #[test]
    fn markers_outgrow_the_content() {
        assert_eq!(marker_size(&[b"a\n"]), MIN_MARKER);
        let long = "<".repeat(60);
        assert_eq!(marker_size(&[b"x", long.as_bytes()]), 61);
    }
}
