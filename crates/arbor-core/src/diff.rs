//! File diffs and partial (hunk / line) staging.
//!
//! Partial operations build a patch containing only the selected lines from git's own
//! unified diff, then apply it with `git apply`. The rules for unselected lines depend on
//! which side the patch is applied to:
//!
//! | operation | diff               | applied to          | unselected `+` | unselected `-` |
//! |-----------|--------------------|---------------------|----------------|----------------|
//! | stage     | index → worktree   | index               | dropped        | context        |
//! | unstage   | HEAD → index       | index, reversed     | context        | dropped        |
//! | discard   | index → worktree   | worktree, reversed  | context        | dropped        |

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::status::BACKUP_PREFIX;
use crate::{Error, Result};

/// Which pair of versions to compare.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DiffTarget {
    /// Index → working tree (unstaged changes).
    Unstaged,
    /// HEAD → index (staged changes).
    Staged,
    /// First parent (or empty) → commit.
    Commit { sha: String },
    /// Combined changes of a commit range: parent of `from` (or empty) → `to`.
    Range { from: String, to: String },
    /// Two commits compared directly: `from` → `to`.
    Compare { from: String, to: String },
    /// A commit compared with the working tree (tracked files): `from` → files on disk.
    Worktree { from: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    /// Text after the `@@ … @@` marker (usually the enclosing function).
    pub header: String,
    /// Lines with their `+`, `-` or ` ` prefix.
    pub lines: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    /// Full content of both sides (empty for added/deleted sides and binaries).
    pub old_text: String,
    pub new_text: String,
    pub binary: bool,
    pub old_size: u64,
    pub new_size: u64,
    pub hunks: Vec<Hunk>,
}

/// A line picked for a partial operation, by its number on one side of the diff.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LineRef {
    /// `true`: a removed line, numbered in the old file; `false`: an added line, numbered in the new file.
    pub old: bool,
    pub line: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum PartialOp {
    Stage,
    Unstage,
    Discard,
}

pub(crate) fn validate_path(path: &str) -> Result<()> {
    // Repository paths are relative and never step out of the working tree.
    let escapes = Path::new(path).is_absolute()
        || path.starts_with(['/', '\\'])
        || path.split(['/', '\\']).any(|c| c == "..");
    if path.is_empty() || path.starts_with('-') || escapes {
        return Err(Error::InvalidInput(format!("invalid path: {path}")));
    }
    Ok(())
}

/// Parses the hunks of a single-file unified diff.
pub fn parse_hunks(diff: &str) -> Vec<Hunk> {
    let mut hunks: Vec<Hunk> = Vec::new();
    for line in diff.split_inclusive('\n') {
        let text = line.strip_suffix('\n').unwrap_or(line);
        let text = text.strip_suffix('\r').unwrap_or(text);
        if let Some(rest) = text.strip_prefix("@@ ") {
            let Some((ranges, header)) = rest.split_once(" @@") else {
                continue;
            };
            let mut parts = ranges.split(' ');
            let parse = |s: Option<&str>, prefix: char| -> (u32, u32) {
                let s = s.and_then(|s| s.strip_prefix(prefix)).unwrap_or("0");
                let (start, len) = s.split_once(',').unwrap_or((s, "1"));
                (start.parse().unwrap_or(0), len.parse().unwrap_or(1))
            };
            let (old_start, old_lines) = parse(parts.next(), '-');
            let (new_start, new_lines) = parse(parts.next(), '+');
            hunks.push(Hunk {
                old_start,
                old_lines,
                new_start,
                new_lines,
                header: header.trim().to_string(),
                lines: Vec::new(),
            });
        } else if let Some(h) = hunks.last_mut() {
            if text.starts_with(['+', '-', ' ', '\\']) {
                h.lines.push(text.to_string());
            }
        }
    }
    hunks
}

fn show(git: &Git, repo: &Path, spec: &str) -> Option<Vec<u8>> {
    git.command(["show", spec]).cwd(repo).run_bytes().ok()
}

pub(crate) fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|&b| b == 0)
}

/// Both versions of a file for `target` (`None` for a missing side), and the git
/// arguments that produce their diff.
type Sides = (Option<Vec<u8>>, Option<Vec<u8>>, Vec<String>);

fn sides(
    git: &Git,
    repo: &Path,
    target: &DiffTarget,
    path: &str,
    old_path: Option<&str>,
) -> Result<Sides> {
    validate_path(path)?;
    let old_name = old_path.unwrap_or(path);
    validate_path(old_name)?;
    Ok(match target {
        DiffTarget::Unstaged => (
            show(git, repo, &format!(":{old_name}")),
            std::fs::read(repo.join(path)).ok(),
            vec!["diff".into()],
        ),
        DiffTarget::Staged => (
            show(git, repo, &format!("HEAD:{old_name}")),
            show(git, repo, &format!(":{path}")),
            vec!["diff".into(), "--cached".into()],
        ),
        DiffTarget::Commit { sha } => {
            if sha.starts_with('-') || sha.contains(char::is_whitespace) {
                return Err(Error::InvalidInput(format!("invalid revision: {sha}")));
            }
            let parent = git
                .command(["rev-parse", "-q", "--verify", &format!("{sha}^1")])
                .cwd(repo)
                .run()
                .ok()
                .map(|o| o.stdout.trim().to_string());
            let old = parent
                .as_deref()
                .and_then(|p| show(git, repo, &format!("{p}:{old_name}")));
            let mut new = show(git, repo, &format!("{sha}:{path}"));
            if new.is_none() {
                // An untracked file saved in a stash lives in the stash's third parent.
                if let Some(u) = crate::commit::stash_untracked(git, repo, sha) {
                    new = show(git, repo, &format!("{u}:{path}"));
                }
            }
            let args = match parent {
                Some(p) => vec!["diff".into(), p, sha.clone()],
                None => vec!["show".into(), "--format=".into(), sha.clone()],
            };
            (old, new, args)
        }
        DiffTarget::Range { from, to } => {
            for rev in [from, to] {
                if rev.starts_with('-') || rev.contains(char::is_whitespace) {
                    return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
                }
            }
            let base = crate::commit::range_base(git, repo, from);
            let old = show(git, repo, &format!("{base}:{old_name}"));
            let new = show(git, repo, &format!("{to}:{path}"));
            (old, new, vec!["diff".into(), base, to.clone()])
        }
        DiffTarget::Compare { from, to } => {
            for rev in [from, to] {
                if rev.starts_with('-') || rev.contains(char::is_whitespace) {
                    return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
                }
            }
            let old = show(git, repo, &format!("{from}:{old_name}"));
            let new = show(git, repo, &format!("{to}:{path}"));
            (old, new, vec!["diff".into(), from.clone(), to.clone()])
        }
        DiffTarget::Worktree { from } => {
            if from.starts_with('-') || from.contains(char::is_whitespace) {
                return Err(Error::InvalidInput(format!("invalid revision: {from}")));
            }
            (
                show(git, repo, &format!("{from}:{old_name}")),
                std::fs::read(repo.join(path)).ok(),
                vec!["diff".into(), from.clone()],
            )
        }
    })
}

/// Both versions of a file, for an external diff tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileVersions {
    /// `None` for a missing side.
    pub old: Option<Vec<u8>>,
    pub new: Option<Vec<u8>>,
    /// When the new side is the working tree, the file itself, which the tool may edit in place.
    pub on_disk: Option<std::path::PathBuf>,
}

pub fn file_versions(
    git: &Git,
    repo: &Path,
    target: &DiffTarget,
    path: &str,
    old_path: Option<&str>,
) -> Result<FileVersions> {
    let (old, new, _) = sides(git, repo, target, path, old_path)?;
    let on_disk = matches!(target, DiffTarget::Unstaged | DiffTarget::Worktree { .. })
        .then(|| repo.join(path));
    Ok(FileVersions { old, new, on_disk })
}

/// Largest image sent to the image viewer, per side.
pub const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024;

/// Both versions of an image file, for the image diff viewer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImagePair {
    /// MIME type from the file extension (`image/png`…).
    pub mime: String,
    pub old: Option<Vec<u8>>,
    pub new: Option<Vec<u8>>,
}

/// MIME type of the image formats the viewer shows, from the path's extension.
pub fn image_mime(path: &str) -> Option<&'static str> {
    let ext = path.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

/// Old and new contents of an image file; a side larger than [`MAX_IMAGE_BYTES`] fails.
pub fn file_images(
    git: &Git,
    repo: &Path,
    target: &DiffTarget,
    path: &str,
    old_path: Option<&str>,
) -> Result<ImagePair> {
    let mime =
        image_mime(path).ok_or_else(|| Error::InvalidInput(format!("not an image: {path}")))?;
    let (old, new, _) = sides(git, repo, target, path, old_path)?;
    if [&old, &new]
        .iter()
        .any(|s| s.as_ref().is_some_and(|b| b.len() > MAX_IMAGE_BYTES))
    {
        return Err(Error::InvalidInput(format!("image too large: {path}")));
    }
    Ok(ImagePair {
        mime: mime.to_string(),
        old,
        new,
    })
}

/// Diff of one file, with full contents for side-by-side display.
pub fn file_diff(
    git: &Git,
    repo: &Path,
    target: &DiffTarget,
    path: &str,
    old_path: Option<&str>,
) -> Result<FileDiff> {
    let (old, new, diff_args) = sides(git, repo, target, path, old_path)?;
    let binary =
        old.as_deref().is_some_and(looks_binary) || new.as_deref().is_some_and(looks_binary);
    let hunks = if binary {
        Vec::new()
    } else {
        let mut args: Vec<&str> = vec!["-c", "core.quotepath=off"];
        args.extend(diff_args.iter().map(String::as_str));
        args.extend(["--no-color", "--no-ext-diff", "-M", "--"]);
        args.push(path);
        if let Some(o) = old_path {
            args.push(o);
        }
        let out = git
            .command(args)
            .cwd(repo)
            .env("GIT_LITERAL_PATHSPECS", "1")
            .run()?
            .stdout;
        let mut hunks = parse_hunks(&out);
        // Untracked files (in the working tree or a stash) have no diff from git:
        // synthesize an all-added hunk.
        if hunks.is_empty() && old.is_none() {
            if let Some(n) = new.as_deref() {
                let text = String::from_utf8_lossy(n);
                let lines: Vec<String> = text.lines().map(|l| format!("+{l}")).collect();
                if !lines.is_empty() {
                    hunks.push(Hunk {
                        old_start: 0,
                        old_lines: 0,
                        new_start: 1,
                        new_lines: lines.len() as u32,
                        header: String::new(),
                        lines,
                    });
                }
            }
        }
        hunks
    };
    let text = |b: &Option<Vec<u8>>| {
        if binary {
            String::new()
        } else {
            b.as_deref()
                .map(|b| String::from_utf8_lossy(b).into_owned())
                .unwrap_or_default()
        }
    };
    Ok(FileDiff {
        path: path.to_string(),
        old_path: old_path.map(str::to_string),
        old_text: text(&old),
        new_text: text(&new),
        binary,
        old_size: old.as_ref().map_or(0, |b| b.len() as u64),
        new_size: new.as_ref().map_or(0, |b| b.len() as u64),
        hunks,
    })
}

/// Builds a patch holding only `selected` lines of `hunks`, following the table in the
/// module docs. Returns `None` when nothing is selected.
pub fn build_partial_patch(
    path: &str,
    old_exists: bool,
    hunks: &[Hunk],
    selected: &[LineRef],
    op: PartialOp,
) -> Option<String> {
    let keep_unselected_added = !matches!(op, PartialOp::Stage);
    let mut body = String::new();
    let mut any = false;
    // Cumulative offset between old and new line numbers caused by previous hunks.
    let mut shift: i64 = 0;
    for h in hunks {
        let mut old_no = h.old_start;
        let mut new_no = h.new_start;
        // Hunks for empty files start at 0.
        if h.old_lines == 0 {
            old_no += 1;
        }
        if h.new_lines == 0 {
            new_no += 1;
        }
        let mut lines: Vec<String> = Vec::new();
        let (mut old_count, mut new_count) = (0u32, 0u32);
        let mut hunk_has_change = false;
        let mut last_kept = false;
        for l in &h.lines {
            let (tag, rest) = l.split_at(1);
            match tag {
                " " => {
                    lines.push(l.clone());
                    old_count += 1;
                    new_count += 1;
                    old_no += 1;
                    new_no += 1;
                    last_kept = true;
                }
                "-" => {
                    let picked = selected.contains(&LineRef {
                        old: true,
                        line: old_no,
                    });
                    if picked {
                        lines.push(l.clone());
                        old_count += 1;
                        hunk_has_change = true;
                        last_kept = true;
                    } else if !keep_unselected_added {
                        // stage: the line stays in the index → context.
                        lines.push(format!(" {rest}"));
                        old_count += 1;
                        new_count += 1;
                        last_kept = true;
                    } else {
                        last_kept = false;
                    }
                    old_no += 1;
                }
                "+" => {
                    let picked = selected.contains(&LineRef {
                        old: false,
                        line: new_no,
                    });
                    if picked {
                        lines.push(l.clone());
                        new_count += 1;
                        hunk_has_change = true;
                        last_kept = true;
                    } else if keep_unselected_added {
                        lines.push(format!(" {rest}"));
                        old_count += 1;
                        new_count += 1;
                        last_kept = true;
                    } else {
                        last_kept = false;
                    }
                    new_no += 1;
                }
                "\\" => {
                    // "\ No newline at end of file" applies to the previous line only.
                    if last_kept {
                        lines.push(l.clone());
                    }
                }
                _ => {}
            }
        }
        if !hunk_has_change {
            // The hunk still shifts later hunks when applied by others; nothing to emit.
            continue;
        }
        any = true;
        let start_old = if old_count == 0 {
            h.old_start
        } else {
            h.old_start.max(1)
        };
        let start_new = (start_old as i64 + shift).max(0) as u32;
        body.push_str(&format!(
            "@@ -{start_old},{old_count} +{start_new},{new_count} @@\n"
        ));
        for l in &lines {
            body.push_str(l);
            body.push('\n');
        }
        shift += new_count as i64 - old_count as i64;
    }
    if !any {
        return None;
    }
    let old_header = if old_exists {
        format!("a/{path}")
    } else {
        "/dev/null".into()
    };
    Some(format!("--- {old_header}\n+++ b/{path}\n{body}"))
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Stages, unstages or discards the selected lines of one file.
/// Discard saves the previous file content under `refs/arbor/backup/discard-lines-<time>`
/// and returns that ref.
pub fn apply_lines(
    git: &Git,
    repo: &Path,
    path: &str,
    selected: &[LineRef],
    op: PartialOp,
) -> Result<Option<String>> {
    validate_path(path)?;
    let target = match op {
        PartialOp::Stage | PartialOp::Discard => DiffTarget::Unstaged,
        PartialOp::Unstage => DiffTarget::Staged,
    };
    if op == PartialOp::Stage && show(git, repo, &format!(":{path}")).is_none() {
        // Untracked file: register it as intent-to-add so its diff and patch target the index.
        git.command(["add", "-N", "--", path])
            .cwd(repo)
            .env("GIT_LITERAL_PATHSPECS", "1")
            .run()?;
    }
    let diff = file_diff(git, repo, &target, path, None)?;
    if diff.binary {
        return Err(Error::InvalidInput(
            "cannot apply lines of a binary file".into(),
        ));
    }
    let patch = build_partial_patch(path, true, &diff.hunks, selected, op)
        .ok_or_else(|| Error::InvalidInput("no changed line selected".into()))?;

    let mut backup = None;
    if op == PartialOp::Discard {
        let blob = git
            .command(["hash-object", "-w", "--", path])
            .cwd(repo)
            .run()?
            .stdout;
        let name = format!("{BACKUP_PREFIX}discard-lines-{}", now_secs());
        git.command(["update-ref", &name, blob.trim()])
            .cwd(repo)
            .run()?;
        backup = Some(name);
    }

    let git_dir = git
        .command(["rev-parse", "--absolute-git-dir"])
        .cwd(repo)
        .run()?
        .stdout;
    let patch_file =
        Path::new(git_dir.trim()).join(format!("arbor-partial-{}.patch", std::process::id()));
    std::fs::write(&patch_file, patch.as_bytes())?;
    let mut args = vec!["apply", "--recount", "--whitespace=nowarn"];
    match op {
        PartialOp::Stage => args.push("--cached"),
        PartialOp::Unstage => args.extend(["--cached", "--reverse"]),
        PartialOp::Discard => args.push("--reverse"),
    }
    let patch_arg = patch_file.to_string_lossy().into_owned();
    args.push(&patch_arg);
    let result = git.command(args).cwd(repo).run();
    let _ = std::fs::remove_file(&patch_file);
    result?;
    Ok(backup)
}

/// Overwrites a working-tree file from the built-in editor. `path` must stay inside `repo`.
pub fn save_worktree_file(repo: &Path, path: &str, content: &str) -> Result<()> {
    write_worktree_file(repo, path, content.as_bytes())
}

/// Overwrites an existing regular file inside `repo`, never following a symlink out of it.
pub fn write_worktree_file(repo: &Path, path: &str, content: &[u8]) -> Result<()> {
    validate_path(path)?;
    let rel = Path::new(path);
    let escapes = rel.is_absolute()
        || rel
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)));
    if escapes {
        return Err(Error::InvalidInput(format!(
            "path outside the repository: {path}"
        )));
    }
    let full = repo.join(rel);
    // Never write through a symlink (leaf or parent directory) that leaves the repository.
    let meta = std::fs::symlink_metadata(&full).map_err(|_| Error::PathNotFound(full.clone()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(Error::InvalidInput(format!("not a regular file: {path}")));
    }
    let root = dunce::canonicalize(repo)?;
    let resolved = dunce::canonicalize(&full)?;
    if !resolved.starts_with(&root) {
        return Err(Error::InvalidInput(format!(
            "path outside the repository: {path}"
        )));
    }
    std::fs::write(resolved, content)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str =
        "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@ fn main\n a\n-b\n+B\n c\n-d\n+D\n";

    #[test]
    fn parses_hunks() {
        let h = parse_hunks(DIFF);
        assert_eq!(h.len(), 1);
        assert_eq!(
            (
                h[0].old_start,
                h[0].old_lines,
                h[0].new_start,
                h[0].new_lines
            ),
            (1, 4, 1, 4)
        );
        assert_eq!(h[0].header, "fn main");
        assert_eq!(h[0].lines.len(), 6);
    }

    #[test]
    fn partial_stage_keeps_only_picked_lines() {
        let h = parse_hunks(DIFF);
        let picked = [
            LineRef { old: true, line: 2 },
            LineRef {
                old: false,
                line: 2,
            },
        ];
        let p = build_partial_patch("f", true, &h, &picked, PartialOp::Stage).unwrap();
        assert_eq!(p, "--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n d\n");
    }

    #[test]
    fn partial_unstage_turns_unpicked_additions_into_context() {
        let h = parse_hunks(DIFF);
        let picked = [
            LineRef { old: true, line: 4 },
            LineRef {
                old: false,
                line: 4,
            },
        ];
        let p = build_partial_patch("f", true, &h, &picked, PartialOp::Unstage).unwrap();
        assert_eq!(p, "--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@\n a\n B\n c\n-d\n+D\n");
    }

    #[test]
    fn nothing_selected_gives_no_patch() {
        let h = parse_hunks(DIFF);
        assert!(build_partial_patch("f", true, &h, &[], PartialOp::Stage).is_none());
    }
}
