//! Commit details: metadata and changed files with line stats.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

use crate::git_exec::Git;
use crate::status::FileStatus;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub sha: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_email: String,
    pub committer_time: i64,
    /// Full message, trailing whitespace trimmed.
    pub message: String,
    /// Changes against the first parent (or the empty tree for a root commit).
    pub files: Vec<CommitFile>,
}

fn validate_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
    }
    Ok(())
}

pub fn details(git: &Git, repo: &Path, sha: &str) -> Result<CommitDetails> {
    validate_rev(sha)?;
    let fmt = "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%cn%x00%ce%x00%ct%x00%B";
    let out = git
        .command(["show", "-s", fmt, sha, "--"])
        .cwd(repo)
        .run()?
        .stdout;
    let f: Vec<&str> = out.splitn(9, '\0').collect();
    if f.len() < 9 {
        return Err(Error::InvalidInput(format!("unexpected output for {sha}")));
    }
    let parents: Vec<String> = f[1].split_whitespace().map(str::to_string).collect();
    let mut files = changed_files(git, repo, parents.first().map(String::as_str), f[0])?;
    // A stash made with untracked files keeps them in a separate, parentless commit.
    if let Some(untracked) = stash_untracked(git, repo, f[0]) {
        for file in changed_files(git, repo, None, &untracked)? {
            if !files.iter().any(|x| x.path == file.path) {
                files.push(file);
            }
        }
    }
    Ok(CommitDetails {
        sha: f[0].to_string(),
        parents,
        author_name: f[2].to_string(),
        author_email: f[3].to_string(),
        author_time: f[4].trim().parse().unwrap_or(0),
        committer_name: f[5].to_string(),
        committer_email: f[6].to_string(),
        committer_time: f[7].trim().parse().unwrap_or(0),
        message: f[8].trim_end().to_string(),
        files,
    })
}

/// Someone who authored commits in the repository (co-author suggestions).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Author {
    pub name: String,
    pub email: String,
    pub commits: u32,
}

/// Commits read when collecting authors: enough for every active contributor, fast on huge
/// histories.
const AUTHOR_SCAN_LIMIT: &str = "5000";

/// Authors of the latest commits on every ref, most active first, one entry per email
/// (case-insensitive; the name used most often wins). Mailmap is honoured. An empty
/// repository has no authors.
pub fn authors(git: &Git, repo: &Path) -> Result<Vec<Author>> {
    let out = match git
        .command([
            "log",
            "--all",
            "--no-merges",
            "-n",
            AUTHOR_SCAN_LIMIT,
            "--format=%aN%x00%aE",
        ])
        .cwd(repo)
        .run()
    {
        Ok(o) => o.stdout,
        // No commit yet: `git log` fails on an unborn HEAD.
        Err(Error::GitFailed { .. }) => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    // email (lowercase) -> (commits, name -> uses, email as written)
    let mut by_email: HashMap<String, (u32, HashMap<String, u32>, String)> = HashMap::new();
    for line in out.lines() {
        let Some((name, email)) = line.split_once('\0') else {
            continue;
        };
        let (name, email) = (name.trim(), email.trim());
        if email.is_empty() {
            continue;
        }
        let entry = by_email
            .entry(email.to_lowercase())
            .or_insert_with(|| (0, HashMap::new(), email.to_string()));
        entry.0 += 1;
        *entry.1.entry(name.to_string()).or_default() += 1;
    }
    let mut authors: Vec<Author> = by_email
        .into_values()
        .map(|(commits, names, email)| {
            let name = names
                .into_iter()
                .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
                .map(|(n, _)| n)
                .unwrap_or_default();
            Author {
                name,
                email,
                commits,
            }
        })
        .collect();
    authors.sort_by(|a, b| b.commits.cmp(&a.commits).then_with(|| a.name.cmp(&b.name)));
    Ok(authors)
}

/// Size of a commit's change against its first parent, for the graph's Changes column.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommitStats {
    pub sha: String,
    pub files: u32,
    pub additions: u32,
    pub deletions: u32,
}

/// Most commits read by one [`stats`] call.
pub const MAX_STATS_BATCH: usize = 500;

/// Line and file counts of each commit in `shas` (full ids) against its first parent, in
/// one git call. Unknown commits are left out of the result.
pub fn stats(git: &Git, repo: &Path, shas: &[String]) -> Result<Vec<CommitStats>> {
    if shas.len() > MAX_STATS_BATCH {
        return Err(Error::InvalidInput(format!(
            "at most {MAX_STATS_BATCH} commits per call"
        )));
    }
    if let Some(bad) = shas
        .iter()
        .find(|s| s.len() < 7 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(Error::InvalidInput(format!("invalid commit id: {bad}")));
    }
    if shas.is_empty() {
        return Ok(Vec::new());
    }
    let mut args: Vec<&str> = vec![
        "log",
        "--no-walk=unsorted",
        "--diff-merges=first-parent",
        "--format=%x01%H",
        "--numstat",
        "--no-renames",
        "--ignore-missing",
    ];
    args.extend(shas.iter().map(String::as_str));
    args.push("--");
    let out = git.command(args).cwd(repo).run()?.stdout;
    let mut result = Vec::with_capacity(shas.len());
    for block in out.split('\u{1}').filter(|b| !b.trim().is_empty()) {
        let mut lines = block.lines();
        let Some(sha) = lines.next().map(str::trim) else {
            continue;
        };
        let mut s = CommitStats {
            sha: sha.to_string(),
            files: 0,
            additions: 0,
            deletions: 0,
        };
        // "added<TAB>deleted<TAB>path"; binary files show "-<TAB>-".
        for line in lines.filter(|l| !l.is_empty()) {
            let mut parts = line.splitn(3, '\t');
            let (a, d) = (parts.next(), parts.next());
            s.files += 1;
            s.additions += a.and_then(|a| a.parse::<u32>().ok()).unwrap_or(0);
            s.deletions += d.and_then(|d| d.parse::<u32>().ok()).unwrap_or(0);
        }
        result.push(s);
    }
    Ok(result)
}

/// Git's empty tree, the base of a range that starts at a root commit.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// What a range starting at `from` is compared with: its first parent, or the empty tree.
pub fn range_base(git: &Git, repo: &Path, from: &str) -> String {
    git.command(["rev-parse", "-q", "--verify", &format!("{from}^1")])
        .cwd(repo)
        .run()
        .ok()
        .map(|o| o.stdout.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| EMPTY_TREE.to_string())
}

/// Combined changes of the commits `from..=to` (`from` is the oldest one included).
pub fn range_files(git: &Git, repo: &Path, from: &str, to: &str) -> Result<Vec<CommitFile>> {
    validate_rev(from)?;
    validate_rev(to)?;
    let base = range_base(git, repo, from);
    changed_files(git, repo, Some(&base), to)
}

/// Files that differ between two commits, `from` → `to`.
pub fn compare_files(git: &Git, repo: &Path, from: &str, to: &str) -> Result<Vec<CommitFile>> {
    validate_rev(from)?;
    changed_files(git, repo, Some(from), to)
}

/// The commit holding the untracked files of stash entry `sha` (its third parent), if
/// `sha` is a stash entry created with untracked files.
pub fn stash_untracked(git: &Git, repo: &Path, sha: &str) -> Option<String> {
    if sha.len() < 7 || validate_rev(sha).is_err() {
        return None;
    }
    let out = git
        .command(["log", "-g", "--format=%H %P", "refs/stash", "--"])
        .cwd(repo)
        .run()
        .ok()?;
    out.stdout.lines().find_map(|line| {
        let mut ids = line.split_whitespace();
        if !ids.next()?.starts_with(sha) {
            return None;
        }
        ids.nth(2).map(str::to_string)
    })
}

/// Files changed between `from` (or the empty tree) and `to`.
pub fn changed_files(
    git: &Git,
    repo: &Path,
    from: Option<&str>,
    to: &str,
) -> Result<Vec<CommitFile>> {
    validate_rev(to)?;
    let mut range: Vec<&str> = Vec::new();
    match from {
        Some(f) => {
            validate_rev(f)?;
            range.push(f);
            range.push(to);
        }
        None => {
            range.push("--root");
            range.push(to);
        }
    }
    let run = |mode: &str| -> Result<String> {
        let mut args = vec!["diff-tree", "-r", "-z", "-M", "--no-commit-id", mode];
        args.extend(range.iter().copied());
        Ok(git.command(args).cwd(repo).run()?.stdout)
    };
    collect_changes(run)
}

/// Tracked files that differ between commit `from` and the working tree (staged and
/// unstaged changes together; untracked files are not part of the comparison).
pub fn worktree_files(git: &Git, repo: &Path, from: &str) -> Result<Vec<CommitFile>> {
    validate_rev(from)?;
    let run = |mode: &str| -> Result<String> {
        Ok(git
            .command(["diff", "-z", "-M", "--no-ext-diff", mode, from, "--"])
            .cwd(repo)
            .run()?
            .stdout)
    };
    collect_changes(run)
}

/// Parses `--name-status -z` and `--numstat -z` output, from `run(mode)`, into files.
fn collect_changes(run: impl Fn(&str) -> Result<String>) -> Result<Vec<CommitFile>> {
    // --name-status -z: "M\0path\0" or "R100\0old\0new\0"
    let names = run("--name-status")?;
    let mut files: Vec<CommitFile> = Vec::new();
    let mut it = names.split('\0').filter(|s| !s.is_empty());
    while let Some(code) = it.next() {
        let c = code.as_bytes()[0];
        let (old_path, path) = if c == b'R' || c == b'C' {
            let old = it.next().unwrap_or_default();
            (
                Some(old.to_string()),
                it.next().unwrap_or_default().to_string(),
            )
        } else {
            (None, it.next().unwrap_or_default().to_string())
        };
        let status = match c {
            b'A' => FileStatus::Added,
            b'D' => FileStatus::Deleted,
            b'R' => FileStatus::Renamed,
            b'C' => FileStatus::Copied,
            b'T' => FileStatus::TypeChanged,
            b'U' => FileStatus::Conflicted,
            _ => FileStatus::Modified,
        };
        files.push(CommitFile {
            path,
            old_path,
            status,
            additions: 0,
            deletions: 0,
            binary: false,
        });
    }

    // --numstat -z: "a\td\tpath\0" or "a\td\t\0old\0new\0"; binary files show "-\t-".
    let stats = run("--numstat")?;
    let mut by_path: HashMap<String, (u32, u32, bool)> = HashMap::new();
    let mut it = stats.split('\0');
    while let Some(entry) = it.next() {
        if entry.is_empty() {
            continue;
        }
        let mut parts = entry.splitn(3, '\t');
        let (a, d, p) = (parts.next(), parts.next(), parts.next().unwrap_or(""));
        let path = if p.is_empty() {
            let _old = it.next();
            it.next().unwrap_or_default().to_string()
        } else {
            p.to_string()
        };
        let binary = a == Some("-");
        let parse = |s: Option<&str>| s.and_then(|s| s.parse().ok()).unwrap_or(0);
        by_path.insert(path, (parse(a), parse(d), binary));
    }
    for f in &mut files {
        if let Some(&(a, d, b)) = by_path.get(&f.path) {
            f.additions = a;
            f.deletions = d;
            f.binary = b;
        }
    }
    Ok(files)
}

/// The commit `sha` as an email-style patch (`git format-patch`), binary changes included,
/// ready to be applied with `git am`.
pub fn format_patch(git: &Git, repo: &Path, sha: &str) -> Result<Vec<u8>> {
    validate_rev(sha)?;
    // --root makes a root commit produce its full content instead of nothing.
    git.command(["format-patch", "-1", "--root", "--binary", "--stdout", sha])
        .cwd(repo)
        .run_bytes()
}
