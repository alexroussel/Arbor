//! File and folder history, and blame.
//!
//! Both follow what the user sees in the working tree: a file's history follows its renames
//! (`git log --follow`), a folder's history lists the commits that touched anything under it.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

use crate::diff::validate_path;
use crate::git_exec::Git;
use crate::status::FileStatus;
use crate::{Error, Result};

/// Most commits returned by one [`history`] call.
pub const MAX_HISTORY_PAGE: u32 = 500;

/// A file a history entry touched: its name in that commit, and the name before for a rename.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HistoryFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileStatus,
}

/// One commit of a file's or folder's history.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub summary: String,
    /// The files under the path this commit changed (one for a file's history).
    pub files: Vec<HistoryFile>,
}

pub(crate) fn validate_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
    }
    Ok(())
}

fn status_of(code: &str) -> FileStatus {
    match code.as_bytes().first() {
        Some(b'A') => FileStatus::Added,
        Some(b'D') => FileStatus::Deleted,
        Some(b'R') => FileStatus::Renamed,
        Some(b'C') => FileStatus::Copied,
        Some(b'T') => FileStatus::TypeChanged,
        _ => FileStatus::Modified,
    }
}

/// Parses `git log -z --name-status` output whose format starts each commit with `\x01` and
/// separates its six header fields with NUL.
pub fn parse_log(out: &str) -> Vec<HistoryEntry> {
    let mut entries = Vec::new();
    for block in out
        .split('\u{1}')
        .filter(|b| !b.trim_matches('\0').trim().is_empty())
    {
        let mut it = block.split('\0');
        let mut field = || it.next().unwrap_or_default().to_string();
        let sha = field();
        let parents = field();
        let author_name = field();
        let author_email = field();
        let author_time = field().trim().parse().unwrap_or(0);
        let summary = field();
        // The rest: "\n"-prefixed status codes followed by one or two paths.
        let mut rest = it
            .map(|s| s.trim_start_matches('\n'))
            .filter(|s| !s.is_empty());
        let mut files = Vec::new();
        while let Some(code) = rest.next() {
            let status = status_of(code);
            let (old_path, path) = if matches!(status, FileStatus::Renamed | FileStatus::Copied) {
                let old = rest.next().unwrap_or_default().to_string();
                (Some(old), rest.next().unwrap_or_default().to_string())
            } else {
                (None, rest.next().unwrap_or_default().to_string())
            };
            files.push(HistoryFile {
                path,
                old_path,
                status,
            });
        }
        entries.push(HistoryEntry {
            sha: sha.trim().to_string(),
            parents: parents.split_whitespace().map(str::to_string).collect(),
            author_name,
            author_email,
            author_time,
            summary,
            files,
        });
    }
    entries
}

/// Commits from HEAD that changed `path`, newest first, `skip` commits in, at most `limit`.
/// A file's history follows renames; a folder's (`folder`) lists every commit that touched
/// something under it.
pub fn history(
    git: &Git,
    repo: &Path,
    path: &str,
    folder: bool,
    skip: u32,
    limit: u32,
) -> Result<Vec<HistoryEntry>> {
    let path = path.trim_end_matches('/');
    validate_path(path)?;
    let limit = limit.clamp(1, MAX_HISTORY_PAGE);
    let skip = format!("--skip={skip}");
    let max = format!("--max-count={limit}");
    let mut args = vec![
        "log",
        "-z",
        "--format=%x01%H%x00%P%x00%an%x00%ae%x00%at%x00%s%x00",
        "--name-status",
        "-M",
        &skip,
        &max,
    ];
    if !folder {
        args.push("--follow");
    }
    args.extend(["HEAD", "--", path]);
    let out = git
        .command(args)
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run_unchecked()?;
    // An unborn branch has no history yet.
    match out {
        (Some(0), o) => Ok(parse_log(&o.stdout)),
        (_, o) if o.stderr.contains("unknown revision") || o.stderr.contains("bad revision") => {
            Ok(Vec::new())
        }
        (_, o) => Err(Error::InvalidInput(o.stderr.trim().to_string())),
    }
}

/// A commit that last changed some lines of a blamed file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    pub sha: String,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub summary: String,
    /// The file's name in that commit (it may have been renamed since).
    pub path: String,
    /// Lines changed in the working tree and not committed yet.
    pub uncommitted: bool,
}

/// Who last changed each line of a file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Blame {
    pub commits: Vec<BlameCommit>,
    /// For each line of the file, the index of its commit in `commits`.
    pub lines: Vec<u32>,
    /// The file's content, lines joined with `\n`.
    pub text: String,
    /// Binary files are not blamed: `commits`, `lines` and `text` are empty.
    pub binary: bool,
}

fn is_header(line: &str) -> Option<&str> {
    let (sha, rest) = line.split_once(' ')?;
    (sha.len() >= 40
        && sha.bytes().all(|b| b.is_ascii_hexdigit())
        && rest.split(' ').all(|n| n.parse::<u32>().is_ok()))
    .then_some(sha)
}

/// Parses `git blame --porcelain` output.
pub fn parse_blame(out: &str) -> Blame {
    let mut commits: Vec<BlameCommit> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut lines = Vec::new();
    let mut text: Vec<&str> = Vec::new();
    let mut current = 0usize;
    for line in out.split('\n') {
        if let Some(content) = line.strip_prefix('\t') {
            lines.push(current as u32);
            text.push(content);
            continue;
        }
        if let Some(sha) = is_header(line) {
            current = *index.entry(sha.to_string()).or_insert_with(|| {
                commits.push(BlameCommit {
                    sha: sha.to_string(),
                    author_name: String::new(),
                    author_email: String::new(),
                    author_time: 0,
                    summary: String::new(),
                    path: String::new(),
                    uncommitted: sha.bytes().all(|b| b == b'0'),
                });
                commits.len() - 1
            });
            continue;
        }
        let Some(c) = commits.get_mut(current) else {
            continue;
        };
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        match key {
            "author" => c.author_name = value.to_string(),
            "author-mail" => {
                c.author_email = value
                    .trim_start_matches('<')
                    .trim_end_matches('>')
                    .to_string()
            }
            "author-time" => c.author_time = value.parse().unwrap_or(0),
            "summary" => c.summary = value.to_string(),
            "filename" => c.path = value.to_string(),
            _ => {}
        }
    }
    Blame {
        commits,
        lines,
        text: text.join("\n"),
        binary: false,
    }
}

/// Who last changed each line of `path`: in the working tree when `rev` is `None` (lines not
/// committed yet are marked), else in commit `rev`, where the file has that name.
pub fn blame(git: &Git, repo: &Path, path: &str, rev: Option<&str>) -> Result<Blame> {
    validate_path(path)?;
    let mut args = vec!["blame", "--porcelain"];
    if let Some(rev) = rev {
        validate_rev(rev)?;
        args.push(rev);
    }
    args.extend(["--", path]);
    let out = git
        .command(args)
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run_bytes()?;
    if crate::diff::looks_binary(&blamed_content(&out)) {
        return Ok(Blame {
            commits: Vec::new(),
            lines: Vec::new(),
            text: String::new(),
            binary: true,
        });
    }
    Ok(parse_blame(&String::from_utf8_lossy(&out)))
}

/// The content lines of porcelain blame output, to tell a binary file.
fn blamed_content(out: &[u8]) -> Vec<u8> {
    out.split(|&b| b == b'\n')
        .filter_map(|l| l.strip_prefix(b"\t"))
        .take(2000)
        .flat_map(|l| l.iter().copied().chain(*b"\n"))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_with_renames() {
        let out = "\u{1}aaa\0p1 p2\0Ada\0ada@x\u{0}100\0Rename it\0\nR090\0old.txt\0new.txt\0\
                   \u{1}bbb\0\0Bob\0bob@x\u{0}90\0Start\0\nA\0old.txt\0";
        let e = parse_log(out);
        assert_eq!(e.len(), 2);
        assert_eq!(e[0].parents, ["p1", "p2"]);
        assert_eq!(e[0].files[0].old_path.as_deref(), Some("old.txt"));
        assert_eq!(e[0].files[0].path, "new.txt");
        assert_eq!(e[1].files[0].status, FileStatus::Added);
        assert!(e[1].parents.is_empty());
    }

    #[test]
    fn parses_porcelain_blame() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let out = format!(
            "{a} 1 1 2\nauthor Ada\nauthor-mail <ada@x>\nauthor-time 100\nsummary First\n\
             filename f.txt\n\tone\n{a} 2 2\nfilename f.txt\n\ttwo\n\
             {b} 3 3 1\nauthor Bob\nauthor-mail <bob@x>\nauthor-time 200\nsummary Second\n\
             filename f.txt\n\tthree\n"
        );
        let blame = parse_blame(&out);
        assert_eq!(blame.lines, [0, 0, 1]);
        assert_eq!(blame.text, "one\ntwo\nthree");
        assert_eq!(blame.commits[1].author_email, "bob@x");
        assert_eq!(blame.commits[0].summary, "First");
    }
}
