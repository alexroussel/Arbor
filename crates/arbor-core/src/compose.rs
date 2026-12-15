//! Commit composer: split the uncommitted changes into several commits.
//!
//! The changes are cut into units: one per hunk of a tracked text file, one per whole file
//! otherwise (new, deleted, renamed, binary, mode-only). A plan assigns units to commits;
//! units left out stay uncommitted. Applying a plan only touches the index and the branch:
//! the working tree is never written, so nothing on disk can be lost.

use std::collections::{BTreeMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::ai::{self, AiProvider, ChatMessage, ChatOptions};
use crate::ai_text::{clean_answer, commit_style, recent_subjects, DIFF_BUDGET};
use crate::git_exec::{CancelToken, Git};
use crate::status::{self, CommitRequest};
use crate::{Error, Result};

/// Lines of a new file shown in its unit (the rest is only counted).
const PREVIEW_LINES: usize = 400;
/// Largest new file read for its preview.
const PREVIEW_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum UnitStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Binary,
}

/// One piece of the changes that can go into a commit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ComposeUnit {
    pub id: u32,
    pub path: String,
    pub old_path: Option<String>,
    pub status: UnitStatus,
    /// `true`: one hunk of the file; `false`: the whole file.
    pub hunk: bool,
    /// The `@@ … @@` line of a hunk (empty for a whole file).
    pub header: String,
    /// Lines with their `+`, `-` or ` ` prefix (a preview for whole files).
    pub lines: Vec<String>,
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ComposeChanges {
    pub units: Vec<ComposeUnit>,
    /// Identifies these exact changes: applying a plan made for other changes is refused.
    pub fingerprint: String,
}

/// One commit of a plan, oldest first.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ComposedCommit {
    pub summary: String,
    pub description: String,
    pub units: Vec<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ComposeOutcome {
    pub before: String,
    pub after: String,
    pub commits: Vec<String>,
    /// Commit holding the index as it was (`refs/arbor/backup/compose-*`).
    pub backup: String,
}

/// A unit plus what applying it needs.
struct Piece {
    unit: ComposeUnit,
    /// Raw `diff --git` header and hunk text, byte for byte (hunks only).
    patch: Option<(String, String)>,
}

fn text(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout)
}

const DIFF: [&str; 6] = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--unified=3",
    "--find-renames",
];

/// Splits a one-file diff into its header and raw hunks.
fn split_hunks(diff: &str) -> (String, Vec<String>) {
    let mut header = String::new();
    let mut hunks: Vec<String> = Vec::new();
    for line in diff.split_inclusive('\n') {
        if line.starts_with("@@ ") {
            hunks.push(String::new());
        }
        match hunks.last_mut() {
            Some(h) => h.push_str(line),
            None => header.push_str(line),
        }
    }
    (header, hunks)
}

fn counts(lines: &[String]) -> (u32, u32) {
    let added = lines.iter().filter(|l| l.starts_with('+')).count() as u32;
    let removed = lines.iter().filter(|l| l.starts_with('-')).count() as u32;
    (added, removed)
}

fn preview(repo: &Path, path: &str) -> (Vec<String>, u32) {
    use std::path::Component;
    // Paths come from `git ls-files`, so they stay inside the repository; refuse anything
    // else rather than trusting that.
    let rel = Path::new(path);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return (Vec::new(), 0);
    }
    let file = repo.join(rel);
    // Never follow a link: an untracked symlink to a private file would otherwise end up
    // on screen and in the model prompt. Show its target, as git does.
    let Ok(meta) = std::fs::symlink_metadata(&file) else {
        return (Vec::new(), 0);
    };
    if meta.file_type().is_symlink() {
        return match std::fs::read_link(&file) {
            Ok(target) => (vec![format!("+{}", target.to_string_lossy())], 1),
            Err(_) => (Vec::new(), 0),
        };
    }
    let content = if meta.is_file() && meta.len() <= PREVIEW_BYTES {
        std::fs::read(&file).ok()
    } else {
        None
    };
    match content.and_then(|c| String::from_utf8(c).ok()) {
        Some(s) => {
            let all: Vec<&str> = s.lines().collect();
            let lines = all
                .iter()
                .take(PREVIEW_LINES)
                .map(|l| format!("+{l}"))
                .collect();
            (lines, all.len() as u32)
        }
        None => (Vec::new(), 0),
    }
}

fn pieces(git: &Git, repo: &Path) -> Result<Vec<Piece>> {
    if git
        .command(["rev-parse", "--verify", "-q", "HEAD"])
        .cwd(repo)
        .run()
        .is_err()
    {
        return Err(Error::InvalidInput(
            "composing commits needs a first commit".into(),
        ));
    }
    let mut out: Vec<Piece> = Vec::new();
    let mut push = |unit: ComposeUnit, patch: Option<(String, String)>| {
        let id = out.len() as u32;
        out.push(Piece {
            unit: ComposeUnit { id, ..unit },
            patch,
        });
    };
    let mut args: Vec<&str> = DIFF.to_vec();
    args.extend(["--name-status", "-z", "HEAD", "--"]);
    let listing = text(git, repo, &args)?;
    let mut fields = listing.split('\0').filter(|f| !f.is_empty());
    while let Some(code) = fields.next() {
        let (old_path, path) = if code.starts_with('R') || code.starts_with('C') {
            let old = fields.next().unwrap_or_default().to_string();
            (Some(old), fields.next().unwrap_or_default().to_string())
        } else {
            (None, fields.next().unwrap_or_default().to_string())
        };
        let whole =
            |status: UnitStatus, lines: Vec<String>, added: u32, removed: u32| ComposeUnit {
                id: 0,
                path: path.clone(),
                old_path: old_path.clone(),
                status,
                hunk: false,
                header: String::new(),
                lines,
                added,
                removed,
            };
        match code.chars().next() {
            Some('M') | Some('T') => {
                let mut args: Vec<&str> = DIFF.to_vec();
                args.extend(["HEAD", "--", &path]);
                let diff = git
                    .command(args)
                    .cwd(repo)
                    .env("GIT_LITERAL_PATHSPECS", "1")
                    .run()?
                    .stdout;
                let (header, hunks) = split_hunks(&diff);
                if hunks.is_empty() || header.contains("\nBinary files ") {
                    let binary = diff.contains("Binary files ");
                    let status = if binary {
                        UnitStatus::Binary
                    } else {
                        UnitStatus::Modified
                    };
                    push(whole(status, Vec::new(), 0, 0), None);
                    continue;
                }
                for raw in hunks {
                    let mut lines = raw.lines();
                    let head = lines.next().unwrap_or_default().to_string();
                    let body: Vec<String> = lines
                        .filter(|l| !l.starts_with('\\'))
                        .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
                        .collect();
                    let (added, removed) = counts(&body);
                    push(
                        ComposeUnit {
                            id: 0,
                            path: path.clone(),
                            old_path: None,
                            status: UnitStatus::Modified,
                            hunk: true,
                            header: head,
                            lines: body,
                            added,
                            removed,
                        },
                        Some((header.clone(), raw)),
                    );
                }
            }
            Some('A') => {
                let (lines, added) = preview(repo, &path);
                push(whole(UnitStatus::Added, lines, added, 0), None);
            }
            Some('D') => push(whole(UnitStatus::Deleted, Vec::new(), 0, 0), None),
            _ => push(whole(UnitStatus::Renamed, Vec::new(), 0, 0), None),
        }
    }
    let untracked = text(
        git,
        repo,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    for path in untracked.split('\0').filter(|p| !p.is_empty()) {
        let (lines, added) = preview(repo, path);
        push(
            ComposeUnit {
                id: 0,
                path: path.to_string(),
                old_path: None,
                status: UnitStatus::Added,
                hunk: false,
                header: String::new(),
                lines,
                added,
                removed: 0,
            },
            None,
        );
    }
    Ok(out)
}

fn fingerprint(pieces: &[Piece]) -> String {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for p in pieces {
        p.unit.path.hash(&mut h);
        p.unit.old_path.hash(&mut h);
        p.unit.header.hash(&mut h);
        p.unit.lines.hash(&mut h);
        p.patch.as_ref().map(|(_, raw)| raw).hash(&mut h);
    }
    format!("{:016x}", h.finish())
}

/// The uncommitted changes (staged, unstaged and untracked) cut into units.
pub fn changes(git: &Git, repo: &Path) -> Result<ComposeChanges> {
    let pieces = pieces(git, repo)?;
    Ok(ComposeChanges {
        fingerprint: fingerprint(&pieces),
        units: pieces.into_iter().map(|p| p.unit).collect(),
    })
}

fn git_dir(git: &Git, repo: &Path) -> Result<std::path::PathBuf> {
    Ok(text(git, repo, &["rev-parse", "--absolute-git-dir"])?
        .trim()
        .into())
}

/// Stages `units` (from `pieces`) on top of the current index.
fn stage(git: &Git, repo: &Path, pieces: &[Piece], units: &[u32]) -> Result<()> {
    let mut patches: BTreeMap<&str, (String, Vec<&str>)> = BTreeMap::new();
    let mut files: Vec<&str> = Vec::new();
    // Unit ids follow the order of the diff: git apply wants a file's hunks in that order.
    let mut units = units.to_vec();
    units.sort_unstable();
    for id in &units {
        let p = &pieces[*id as usize];
        match &p.patch {
            Some((header, raw)) => {
                let e = patches
                    .entry(p.unit.path.as_str())
                    .or_insert_with(|| (header.clone(), Vec::new()));
                e.1.push(raw);
            }
            None => {
                files.push(&p.unit.path);
                if let Some(old) = &p.unit.old_path {
                    files.push(old);
                }
            }
        }
    }
    if !patches.is_empty() {
        let mut patch = String::new();
        for (header, hunks) in patches.values() {
            patch.push_str(header);
            for h in hunks {
                patch.push_str(h);
            }
        }
        let file = git_dir(git, repo)?.join(format!("arbor-compose-{}.patch", std::process::id()));
        std::fs::write(&file, patch.as_bytes())?;
        let arg = file.to_string_lossy().into_owned();
        let result = git
            .command(["apply", "--cached", "--whitespace=nowarn", &arg])
            .cwd(repo)
            .run();
        let _ = std::fs::remove_file(&file);
        result?;
    }
    if !files.is_empty() {
        let mut args = vec!["add", "-A", "--"];
        args.extend(files);
        git.command(args)
            .cwd(repo)
            .env("GIT_LITERAL_PATHSPECS", "1")
            .run()?;
    }
    Ok(())
}

/// Creates the commits of `plan` (oldest first) from the current changes, which must still
/// be the ones `fingerprint` names. Units left out stay uncommitted, unstaged. On failure
/// the branch and the index are put back as they were.
pub fn apply(
    git: &Git,
    repo: &Path,
    fingerprint_seen: &str,
    plan: &[ComposedCommit],
) -> Result<ComposeOutcome> {
    let pieces = pieces(git, repo)?;
    if fingerprint(&pieces) != fingerprint_seen {
        return Err(Error::InvalidInput(
            "the changes have changed since the plan was made: reload it".into(),
        ));
    }
    let plan: Vec<&ComposedCommit> = plan.iter().filter(|c| !c.units.is_empty()).collect();
    if plan.is_empty() {
        return Err(Error::InvalidInput(
            "the plan has no commit with changes".into(),
        ));
    }
    let mut seen = HashSet::new();
    for c in &plan {
        if c.summary.trim().is_empty() {
            return Err(Error::InvalidInput(
                "a commit of the plan has no summary".into(),
            ));
        }
        for id in &c.units {
            if *id as usize >= pieces.len() || !seen.insert(*id) {
                return Err(Error::InvalidInput(format!(
                    "invalid unit in the plan: {id}"
                )));
            }
        }
    }

    let before = text(git, repo, &["rev-parse", "HEAD"])?.trim().to_string();
    // Restore point: the index as it was, as a commit on top of HEAD.
    let tree = text(git, repo, &["write-tree"])?.trim().to_string();
    let backup = text(
        git,
        repo,
        &[
            "commit-tree",
            &tree,
            "-p",
            &before,
            "-m",
            "Arbor: index before composing commits",
        ],
    )?
    .trim()
    .to_string();
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup_ref = format!("refs/arbor/backup/compose-{stamp}");
    text(git, repo, &["update-ref", &backup_ref, &backup])?;

    let run = || -> Result<Vec<String>> {
        text(git, repo, &["read-tree", "HEAD"])?;
        let mut commits = Vec::new();
        for c in &plan {
            stage(git, repo, &pieces, &c.units)?;
            let description = c.description.trim();
            let sha = status::commit(
                git,
                repo,
                &CommitRequest {
                    summary: c.summary.clone(),
                    description: (!description.is_empty()).then(|| description.to_string()),
                    ..Default::default()
                },
            )?;
            commits.push(sha);
        }
        // Whatever was left out returns to the working tree only, unstaged.
        text(git, repo, &["read-tree", "HEAD"])?;
        Ok(commits)
    };
    match run() {
        Ok(commits) => Ok(ComposeOutcome {
            before,
            after: commits.last().cloned().unwrap_or_default(),
            commits,
            backup,
        }),
        Err(e) => {
            let _ = git
                .command(["reset", "-q", "--soft", &before])
                .cwd(repo)
                .run();
            let _ = git.command(["read-tree", &tree]).cwd(repo).run();
            Err(e)
        }
    }
}

#[derive(Deserialize)]
struct RawPlan {
    #[serde(default)]
    commits: Vec<RawCommit>,
}

#[derive(Deserialize)]
struct RawCommit {
    #[serde(default)]
    summary: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    hunks: Vec<i64>,
}

/// The plan in a model answer: unknown or repeated units are dropped, empty commits too.
/// Units the model left out are simply not in any commit.
pub fn read_plan(answer: &str, units: usize) -> Result<Vec<ComposedCommit>> {
    let text = clean_answer(answer);
    let (Some(start), Some(end)) = (text.find('{'), text.rfind('}')) else {
        return Err(Error::Http("the model did not answer with a plan".into()));
    };
    let raw: RawPlan = serde_json::from_str(&text[start..=end])
        .map_err(|_| Error::Http("the model did not answer with a plan".into()))?;
    let mut seen = HashSet::new();
    let plan: Vec<ComposedCommit> = raw
        .commits
        .into_iter()
        .map(|c| ComposedCommit {
            summary: c
                .summary
                .lines()
                .next()
                .unwrap_or_default()
                .trim()
                .to_string(),
            description: c.description.trim().to_string(),
            units: c
                .hunks
                .into_iter()
                .filter(|&id| id >= 0 && (id as usize) < units && seen.insert(id))
                .map(|id| id as u32)
                .collect(),
        })
        .filter(|c| !c.units.is_empty())
        .collect();
    if plan.is_empty() {
        return Err(Error::Http("the model did not answer with a plan".into()));
    }
    Ok(plan)
}

/// The prompt: every unit numbered, with as much of its lines as the budget allows.
pub fn plan_prompt(units: &[ComposeUnit], subjects: &[String]) -> (String, String) {
    let style = commit_style(subjects);
    let style_text = if style.conventional {
        let mut s = "Summaries follow Conventional Commits (type(scope): description)".to_string();
        if !style.scopes.is_empty() {
            s.push_str(&format!("; scopes used here: {}", style.scopes.join(", ")));
        }
        s.push('.');
        s
    } else {
        "Summaries are short imperative sentences, like the recent ones.".to_string()
    };
    let examples = if subjects.is_empty() {
        String::new()
    } else {
        format!(
            " Style examples from this repository (never reuse them, describe the new \
             changes): {}.",
            subjects
                .iter()
                .take(3)
                .map(|s| format!("\"{s}\""))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    let system = format!(
        "You split uncommitted changes into a few clean, atomic commits. Each change has a \
         number. Put changes of different kinds in different commits: a feature, a bug fix, \
         a refactor, documentation. Tests go with the change they test. Order the commits so \
         each one builds on the previous ones. Use every number exactly once. Each summary \
         says what its own changes do. {style_text}{examples} Summaries are at most 72 \
         characters; the description is one short sentence or empty. Reply with JSON only: \
         {{\"commits\":[{{\"summary\":\"…\",\"description\":\"…\",\"hunks\":[0,1]}}]}}"
    );
    let share = (DIFF_BUDGET / units.len().max(1)).max(300);
    let mut user = String::from("Changes:\n");
    for u in units {
        let what = match (u.status, u.hunk) {
            (_, true) => u.header.clone(),
            (UnitStatus::Added, _) => "new file".into(),
            (UnitStatus::Deleted, _) => "deleted file".into(),
            (UnitStatus::Renamed, _) => {
                format!("renamed from {}", u.old_path.as_deref().unwrap_or_default())
            }
            (UnitStatus::Binary, _) => "binary file".into(),
            (UnitStatus::Modified, _) => "mode change".into(),
        };
        user.push_str(&format!(
            "\n[{}] {} {} (+{} -{})\n",
            u.id, u.path, what, u.added, u.removed
        ));
        let mut used = 0;
        let mut cut = 0;
        for l in &u.lines {
            if used + l.len() + 1 > share {
                cut += 1;
                continue;
            }
            used += l.len() + 1;
            user.push_str(l);
            user.push('\n');
        }
        if cut > 0 {
            user.push_str(&format!("[… {cut} more lines not shown]\n"));
        }
    }
    (system, user)
}

/// Asks the model for a plan of the current changes.
pub fn propose(
    git: &Git,
    repo: &Path,
    provider: &AiProvider,
    model: &str,
    changes: &ComposeChanges,
    cancel: &CancelToken,
    on_text: impl FnMut(&str),
) -> Result<Vec<ComposedCommit>> {
    if changes.units.is_empty() {
        return Err(Error::InvalidInput(
            "there are no changes to compose".into(),
        ));
    }
    let subjects = recent_subjects(git, repo, 20);
    let (system, user) = plan_prompt(&changes.units, &subjects);
    let messages = [
        ChatMessage {
            role: "system",
            content: system,
        },
        ChatMessage {
            role: "user",
            content: user,
        },
    ];
    let options = ChatOptions {
        max_tokens: 1500,
        temperature: 0.2,
        context: 16_384,
    };
    let answer = ai::chat(provider, model, &messages, options, cancel, on_text)?;
    read_plan(&answer, changes.units.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plans_are_read_leniently() {
        let answer = "```json\n{\"commits\":[{\"summary\":\"feat: a\\nmore\",\"hunks\":[0,2,2,9]},\
                      {\"summary\":\"fix: b\",\"description\":\" why \",\"hunks\":[2,1]},\
                      {\"summary\":\"empty\",\"hunks\":[]}]}\n```";
        let plan = read_plan(answer, 3).unwrap();
        assert_eq!(plan.len(), 2);
        assert_eq!(plan[0].summary, "feat: a");
        assert_eq!(plan[0].units, vec![0, 2]);
        assert_eq!(plan[1].units, vec![1]);
        assert_eq!(plan[1].description, "why");
        assert!(read_plan("no idea", 3).is_err());
        assert!(read_plan("{\"commits\":[]}", 3).is_err());
    }

    #[test]
    fn hunks_are_split_byte_for_byte() {
        let diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\r\n-a\r\n+b\r\n@@ -9 +9 @@ f\n-c\n+d\n";
        let (header, hunks) = split_hunks(diff);
        assert_eq!(header, "diff --git a/x b/x\n--- a/x\n+++ b/x\n");
        assert_eq!(
            hunks,
            vec!["@@ -1 +1 @@\r\n-a\r\n+b\r\n", "@@ -9 +9 @@ f\n-c\n+d\n"]
        );
    }
}
