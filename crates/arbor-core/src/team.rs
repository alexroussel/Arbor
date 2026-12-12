//! Team activity: who works on which remote branch, and which files they change that the
//! user changes too. Everything is read from the fetched remote branches (ADR-033).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::Serialize;

use crate::git_exec::Git;
use crate::{status, Result};

/// Remote branches updated longer ago than this are left out (seconds).
pub const ACTIVE_WINDOW: i64 = 30 * 24 * 60 * 60;
/// At most this many remote branches are read, the most recently updated first.
pub const MAX_BRANCHES: usize = 60;
/// Files kept per branch (the count stays exact).
const MAX_FILES: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TeamActivity {
    /// The branch others' work is compared with (`origin/main`), `None` when there is none.
    pub base: Option<String>,
    /// Files the user changes: uncommitted changes and the current branch's own commits.
    pub my_files: Vec<String>,
    /// Most recently active first, the user first of all.
    pub members: Vec<TeamMember>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TeamMember {
    pub name: String,
    pub email: String,
    /// The author is the user (`user.email`).
    pub is_me: bool,
    /// Unix seconds of their latest commit on these branches.
    pub last_active: i64,
    /// Most recently updated first.
    pub branches: Vec<TeamBranch>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TeamBranch {
    /// Short remote branch name: `origin/feature/login`.
    pub name: String,
    /// Commits not in the base branch (merges left out).
    pub commits: u32,
    /// Unix seconds of the branch tip.
    pub updated: i64,
    /// Files the branch changes, sorted (at most 200).
    pub files: Vec<String>,
    pub file_count: u32,
    /// Files the user changes too. Always empty for the user's own branches and the
    /// branch the current one tracks.
    pub overlaps: Vec<String>,
    /// Other people with commits on the branch.
    pub co_authors: Vec<String>,
}

/// One commit of a branch, as read from `git log`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct LogCommit {
    name: String,
    email: String,
    time: i64,
    files: Vec<String>,
}

/// Parses `git log -z --name-only --format=%x01%an%x00%ae%x00%ct`.
fn parse_log(out: &str) -> Vec<LogCommit> {
    out.split('\u{1}')
        .filter(|chunk| !chunk.trim_matches(['\0', '\n']).is_empty())
        .filter_map(|chunk| {
            let mut fields = chunk.split('\0');
            let name = fields.next()?.to_string();
            let email = fields.next()?.to_string();
            // The time line ends with a newline, then the file names follow.
            let rest = fields.next()?;
            let (time, first) = rest.split_once('\n').unwrap_or((rest, ""));
            let time = time.trim().parse().ok()?;
            let files = std::iter::once(first)
                .chain(fields)
                .map(|f| f.trim_start_matches('\n'))
                .filter(|f| !f.is_empty())
                .map(String::from)
                .collect();
            Some(LogCommit {
                name,
                email,
                time,
                files,
            })
        })
        .collect()
}

fn lines(git: &Git, repo: &Path, args: &[&str]) -> Result<Vec<String>> {
    Ok(git
        .command(args)
        .cwd(repo)
        .run()?
        .stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect())
}

/// The remote branch others' work is compared with: `<remote>/HEAD`'s target, else
/// `<remote>/main` or `<remote>/master` (the preferred remote first), else a local
/// `main` or `master`.
pub fn base_branch(git: &Git, repo: &Path, remote: Option<&str>) -> Result<Option<String>> {
    let mut remotes = lines(git, repo, &["remote"])?;
    if let Some(r) = remote.or(Some("origin")) {
        if let Some(i) = remotes.iter().position(|x| x == r) {
            let r = remotes.remove(i);
            remotes.insert(0, r);
        }
    }
    let exists = |full: &str| {
        git.command(["rev-parse", "--verify", "-q", full])
            .cwd(repo)
            .run()
            .is_ok()
    };
    for r in &remotes {
        let head = format!("refs/remotes/{r}/HEAD");
        if let Ok(out) = git
            .command(["symbolic-ref", "-q", "--short", &head])
            .cwd(repo)
            .run()
        {
            let target = out.stdout.trim();
            if !target.is_empty() && exists(&format!("refs/remotes/{target}")) {
                return Ok(Some(target.to_string()));
            }
        }
        for name in ["main", "master"] {
            if exists(&format!("refs/remotes/{r}/{name}")) {
                return Ok(Some(format!("{r}/{name}")));
            }
        }
    }
    for name in ["main", "master"] {
        if exists(&format!("refs/heads/{name}")) {
            return Ok(Some(name.to_string()));
        }
    }
    Ok(None)
}

/// Remote branches updated since `since` (all when `None`), most recent first: short
/// name and tip time.
fn remote_branches(git: &Git, repo: &Path, since: Option<i64>) -> Result<Vec<(String, i64)>> {
    let out = git
        .command([
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)%00%(committerdate:unix)%00%(symref)",
            "refs/remotes/",
        ])
        .cwd(repo)
        .run()?
        .stdout;
    Ok(out
        .lines()
        .filter_map(|l| {
            let mut f = l.split('\0');
            let name = f.next()?.to_string();
            let time: i64 = f.next()?.trim().parse().ok()?;
            let symref = f.next().unwrap_or("");
            (symref.is_empty() && !name.ends_with("/HEAD")).then_some((name, time))
        })
        .filter(|(_, time)| since.is_none_or(|s| *time >= s))
        .take(MAX_BRANCHES)
        .collect())
}

fn branch_log(git: &Git, repo: &Path, base: &str, branch: &str) -> Result<Vec<LogCommit>> {
    let range = format!("{base}..{branch}");
    let out = git
        .command([
            "log",
            "-z",
            "--no-merges",
            "--no-renames",
            "--name-only",
            "--format=%x01%an%x00%ae%x00%ct",
            &range,
            "--",
        ])
        .cwd(repo)
        .run()?
        .stdout;
    Ok(parse_log(&out))
}

/// The files the user changes: uncommitted (staged, unstaged, untracked, conflicted) and
/// those the current branch's commits changed since `base`.
fn my_files(
    git: &Git,
    repo: &Path,
    s: &status::WorkingStatus,
    base: Option<&str>,
) -> BTreeSet<String> {
    let mut files: BTreeSet<String> = s
        .staged
        .iter()
        .chain(&s.unstaged)
        .chain(&s.conflicted)
        .map(|f| f.path.clone())
        .collect();
    if let Some(base) = base {
        let range = format!("{base}...HEAD");
        // An unborn HEAD or unrelated histories: nothing committed to compare.
        if let Ok(out) = git
            .command(["diff", "--name-only", "--no-renames", &range, "--"])
            .cwd(repo)
            .run()
        {
            files.extend(
                out.stdout
                    .lines()
                    .filter(|l| !l.is_empty())
                    .map(String::from),
            );
        }
    }
    files
}

/// Who works on which remote branch and where it overlaps the user's changes. `since`
/// leaves out branches updated before it (Unix seconds); `None` keeps them all.
pub fn activity(git: &Git, repo: &Path, since: Option<i64>) -> Result<TeamActivity> {
    let me = lines(git, repo, &["config", "user.email"])
        .unwrap_or_default()
        .into_iter()
        .next()
        .map(|e| e.to_lowercase());
    let s = status::status(git, repo)?;
    let preferred = s
        .upstream
        .as_deref()
        .and_then(|u| u.split_once('/'))
        .map(|(r, _)| r);
    let base = base_branch(git, repo, preferred)?;
    let mine = my_files(git, repo, &s, base.as_deref());
    let Some(base_name) = base.clone() else {
        return Ok(TeamActivity {
            base: None,
            my_files: mine.into_iter().collect(),
            members: Vec::new(),
        });
    };
    // The branch the current one tracks (or shares its name with) is the user's own work.
    let own_remote = |name: &str| {
        s.upstream.as_deref() == Some(name)
            || s.branch
                .as_deref()
                .is_some_and(|b| name.split_once('/').is_some_and(|(_, rest)| rest == b))
    };

    let branches: Vec<(String, i64)> = remote_branches(git, repo, since)?
        .into_iter()
        .filter(|(name, _)| *name != base_name)
        .collect();
    // One `git log` per branch, four at a time.
    let mut logs: Vec<Option<Vec<LogCommit>>> = vec![None; branches.len()];
    std::thread::scope(|scope| {
        for (chunk_branches, chunk_logs) in branches
            .chunks(branches.len().div_ceil(4).max(1))
            .zip(logs.chunks_mut(branches.len().div_ceil(4).max(1)))
        {
            let base_name = &base_name;
            scope.spawn(move || {
                for ((name, _), slot) in chunk_branches.iter().zip(chunk_logs.iter_mut()) {
                    *slot = branch_log(git, repo, base_name, name).ok();
                }
            });
        }
    });

    let mut members: HashMap<String, TeamMember> = HashMap::new();
    for ((name, updated), log) in branches.iter().zip(logs) {
        let Some(commits) = log.filter(|c| !c.is_empty()) else {
            continue;
        };
        // The owner: most commits, ties to the latest.
        let mut by_author: BTreeMap<String, (u32, i64, String)> = BTreeMap::new();
        let mut files = BTreeSet::new();
        for c in &commits {
            let e = by_author
                .entry(c.email.to_lowercase())
                .or_insert((0, 0, c.name.clone()));
            e.0 += 1;
            e.1 = e.1.max(c.time);
            files.extend(c.files.iter().cloned());
        }
        let (owner_email, (_, owner_time, owner_name)) = by_author
            .iter()
            .max_by_key(|(_, (n, t, _))| (*n, *t))
            .map(|(e, v)| (e.clone(), v.clone()))
            .expect("a branch with commits has an author");
        let is_me = me.as_deref() == Some(owner_email.as_str());
        let overlaps: Vec<String> = if is_me || own_remote(name) {
            Vec::new()
        } else {
            files.intersection(&mine).cloned().collect()
        };
        let co_authors = by_author
            .iter()
            .filter(|(e, _)| **e != owner_email)
            .map(|(_, (_, _, n))| n.clone())
            .collect();
        let branch = TeamBranch {
            name: name.clone(),
            commits: commits.len() as u32,
            updated: *updated,
            file_count: files.len() as u32,
            files: files.into_iter().take(MAX_FILES).collect(),
            overlaps,
            co_authors,
        };
        let member = members
            .entry(owner_email.clone())
            .or_insert_with(|| TeamMember {
                name: owner_name.clone(),
                email: owner_email.clone(),
                is_me,
                last_active: 0,
                branches: Vec::new(),
            });
        member.last_active = member.last_active.max(owner_time);
        member.branches.push(branch);
    }
    let mut members: Vec<TeamMember> = members.into_values().collect();
    for m in &mut members {
        m.branches
            .sort_by(|a, b| b.updated.cmp(&a.updated).then(a.name.cmp(&b.name)));
    }
    members.sort_by(|a, b| {
        b.is_me
            .cmp(&a.is_me)
            .then(b.last_active.cmp(&a.last_active))
            .then(a.name.cmp(&b.name))
    });
    Ok(TeamActivity {
        base,
        my_files: mine.into_iter().collect(),
        members,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_with_files() {
        let out = "\u{1}Ada\0ada@x.io\u{0}1700000100\nsrc/a.rs\0src/b.rs\0\0\u{1}Bob\0bob@x.io\u{0}1700000050\ndocs/c.md\0\0";
        let log = parse_log(out);
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].name, "Ada");
        assert_eq!(log[0].time, 1_700_000_100);
        assert_eq!(log[0].files, ["src/a.rs", "src/b.rs"]);
        assert_eq!(log[1].email, "bob@x.io");
        assert_eq!(log[1].files, ["docs/c.md"]);
    }

    #[test]
    fn parses_commit_without_files() {
        let log = parse_log("\u{1}Ada\0ada@x.io\u{0}1700000100\n");
        assert_eq!(log.len(), 1);
        assert!(log[0].files.is_empty());
    }
}
