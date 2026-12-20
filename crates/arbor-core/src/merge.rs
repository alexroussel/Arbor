//! Merge, rebase, cherry-pick and revert, and the paused state they leave behind on a
//! conflict.
//!
//! Every operation that moves a branch first saves its starting point twice: a restore point
//! under `refs/arbor/backup/<op>-<time>`, and a small `arbor-op` file in the git directory
//! that remembers the label, branch and starting commit until the operation finishes, so
//! that a later "continue" can still be journaled (and undone) as one step.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::journal::{self, Head};
use crate::status::BACKUP_PREFIX;
use crate::{Error, Result};

fn validate_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
    }
    Ok(())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn run(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(sequencer_cmd(git, repo, args).run()?.stdout)
}

/// Git commands that may want an editor or open one for a commit message never do: the
/// default message is kept (`GIT_EDITOR=true`).
fn sequencer_cmd(git: &Git, repo: &Path, args: &[&str]) -> crate::git_exec::GitCommand {
    git.command(args)
        .cwd(repo)
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .env("GIT_MERGE_AUTOEDIT", "no")
}

pub(crate) fn git_dir(git: &Git, repo: &Path) -> Result<PathBuf> {
    let out = git
        .command(["rev-parse", "--absolute-git-dir"])
        .cwd(repo)
        .run()?;
    Ok(PathBuf::from(out.stdout.trim()))
}

fn read_trim(path: &Path) -> Option<String> {
    std::fs::read_to_string(path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Files with unresolved conflicts.
pub fn conflicted_files(git: &Git, repo: &Path) -> Result<Vec<String>> {
    let out = git
        .command(["diff", "--name-only", "--diff-filter=U", "-z"])
        .cwd(repo)
        .run()?;
    let mut files: Vec<String> = out
        .stdout
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    files.dedup();
    Ok(files)
}

/// An operation git has paused (on a conflict, or a rebase step), with what the UI needs to
/// offer continue / skip / abort.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PausedOp {
    #[serde(rename_all = "camelCase")]
    Merge {
        /// What is being merged (`feature/x`), from the merge message when known.
        target: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Rebase {
        /// Branch being rebased (`None` when it started on a detached HEAD).
        branch: Option<String>,
        /// Commit being applied, 1-based, and how many there are.
        step: u32,
        total: u32,
        /// Commit the rebase stopped on.
        stopped_at: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    CherryPick { sha: String },
    #[serde(rename_all = "camelCase")]
    Revert { sha: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PausedState {
    pub op: PausedOp,
    pub conflicts: Vec<String>,
    /// Skip is possible (rebase, cherry-pick and revert steps; not a merge).
    pub can_skip: bool,
}

/// The paused operation of the repository, if any.
pub fn paused(git: &Git, repo: &Path) -> Result<Option<PausedState>> {
    let dir = git_dir(git, repo)?;
    let op = if let Some(op) = rebase_state(&dir) {
        op
    } else if dir.join("MERGE_HEAD").exists() {
        PausedOp::Merge {
            target: read_trim(&dir.join("MERGE_MSG")).and_then(|m| merge_target(&m)),
        }
    } else if let Some(sha) = read_trim(&dir.join("CHERRY_PICK_HEAD")) {
        PausedOp::CherryPick { sha }
    } else if let Some(sha) = read_trim(&dir.join("REVERT_HEAD")) {
        PausedOp::Revert { sha }
    } else {
        return Ok(None);
    };
    let can_skip = !matches!(op, PausedOp::Merge { .. });
    Ok(Some(PausedState {
        op,
        conflicts: conflicted_files(git, repo)?,
        can_skip,
    }))
}

fn rebase_state(dir: &Path) -> Option<PausedOp> {
    // Interactive and merge-backend rebases use `rebase-merge`, the apply backend `rebase-apply`.
    let (base, step_file, total_file) = if dir.join("rebase-merge").is_dir() {
        (dir.join("rebase-merge"), "msgnum", "end")
    } else if dir.join("rebase-apply").join("rebasing").exists() {
        (dir.join("rebase-apply"), "next", "last")
    } else {
        return None;
    };
    let num = |f: &str| read_trim(&base.join(f)).and_then(|s| s.parse().ok());
    let branch = read_trim(&base.join("head-name"))
        .filter(|h| h != "detached HEAD")
        .map(|h| h.trim_start_matches("refs/heads/").to_string());
    Some(PausedOp::Rebase {
        branch,
        step: num(step_file).unwrap_or(0),
        total: num(total_file).unwrap_or(0),
        stopped_at: read_trim(&base.join("stopped-sha")),
    })
}

/// `Merge branch 'feature/x' into main` → `feature/x`.
fn merge_target(message: &str) -> Option<String> {
    let first = message.lines().next()?;
    let start = first.find('\'')? + 1;
    let end = start + first[start..].find('\'')?;
    Some(first[start..end].to_string())
}

// ---------------------------------------------------------------------------------------
// Pending operation record (`<git dir>/arbor-op`)

const OP_FILE: &str = "arbor-op";

struct Pending {
    label: String,
    branch: Option<String>,
    before: String,
    /// The restore point made when the operation started in this call; `None` when it is
    /// resumed from the journal.
    backup: Option<String>,
}

fn start_op(git: &Git, repo: &Path, label: &str, kind: &str) -> Result<Pending> {
    if paused(git, repo)?.is_some() {
        return Err(Error::InvalidInput(
            "another operation is in progress: continue or abort it first".into(),
        ));
    }
    let before = journal::head_sha(git, repo)
        .ok_or_else(|| Error::InvalidInput("the repository has no commit yet".into()))?;
    let branch = match journal::current_head(git, repo)? {
        Head::Branch(b) => Some(b),
        Head::Detached(_) => None,
    };
    // Two operations in the same second get distinct restore points: the ref is only
    // created when it does not exist yet (empty old value).
    let stamp = format!("{BACKUP_PREFIX}{kind}-{}", now_secs());
    let mut backup = stamp.clone();
    for n in 2.. {
        let created = git
            .command([
                "update-ref",
                "-m",
                &format!("arbor-backup: {kind}"),
                &backup,
                &before,
                "",
            ])
            .cwd(repo)
            .run();
        match created {
            Ok(_) => break,
            Err(e) if n > 50 => return Err(e),
            Err(_) => backup = format!("{stamp}.{n}"),
        }
    }
    let dir = git_dir(git, repo)?;
    std::fs::write(
        dir.join(OP_FILE),
        format!("{label}\n{}\n{before}\n", branch.as_deref().unwrap_or("")),
    )?;
    Ok(Pending {
        label: label.to_string(),
        branch,
        before,
        backup: Some(backup),
    })
}

fn read_op(dir: &Path) -> Option<Pending> {
    let text = std::fs::read_to_string(dir.join(OP_FILE)).ok()?;
    let mut lines = text.lines();
    let label = lines.next()?.to_string();
    let branch = Some(lines.next()?.to_string()).filter(|b| !b.is_empty());
    let before = lines.next()?.to_string();
    Some(Pending {
        label,
        branch,
        before,
        backup: None,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum OpStatus {
    /// Nothing to do (already merged, nothing to pick).
    UpToDate,
    /// Finished: the branch moved from `before` to `after`.
    Done,
    /// Changes are staged for the user to commit (squash merge).
    Staged,
    /// Paused on conflicts (or a rebase step): see [`paused`].
    Paused,
    /// Aborted: the branch is back where it started.
    Aborted,
}

/// Result of an operation. When `status` is `Done` and `branch` is set, `before`/`after` are
/// what the journal records so the whole operation undoes in one step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct OpOutcome {
    pub status: OpStatus,
    pub label: String,
    pub branch: Option<String>,
    pub before: String,
    pub after: String,
    pub conflicts: Vec<String>,
}

/// Runs a sequencer command; a stop on conflicts is not an error, any other failure is (and
/// leaves no pending record behind when nothing was started).
fn finish(git: &Git, repo: &Path, pending: Pending, result: Result<String>) -> Result<OpOutcome> {
    let dir = git_dir(git, repo)?;
    let state = paused(git, repo)?;
    if let Err(e) = result {
        if state.is_none() {
            let _ = std::fs::remove_file(dir.join(OP_FILE));
            drop_unused_backup(git, repo, &pending);
            return Err(e);
        }
    }
    let state = skip_empty_steps(git, repo, state)?;
    let after = journal::head_sha(git, repo).unwrap_or_default();
    if state.is_none() {
        drop_unused_backup(git, repo, &pending);
    }
    let (status, conflicts) = match state {
        Some(s) => (OpStatus::Paused, s.conflicts),
        None => {
            let _ = std::fs::remove_file(dir.join(OP_FILE));
            let status = if after == pending.before {
                OpStatus::UpToDate
            } else {
                OpStatus::Done
            };
            (status, Vec::new())
        }
    };
    Ok(OpOutcome {
        status,
        label: pending.label,
        branch: pending.branch,
        before: pending.before,
        after,
        conflicts,
    })
}

/// Deletes the restore point of an operation that ended without moving HEAD (nothing to
/// pick, already merged, refused): it would only point at the commit still checked out.
fn drop_unused_backup(git: &Git, repo: &Path, pending: &Pending) {
    let Some(backup) = &pending.backup else {
        return;
    };
    if journal::head_sha(git, repo).as_deref() == Some(pending.before.as_str()) {
        let _ = git
            .command(["update-ref", "-d", backup, &pending.before])
            .cwd(repo)
            .run();
    }
}

/// A cherry-pick or revert whose change is already in the branch stops with nothing to
/// commit: there is no conflict to resolve and `--continue` refuses to make an empty commit.
/// Such steps are skipped, as `--empty=drop` would do (git 2.45+, newer than the minimum).
fn skip_empty_steps(
    git: &Git,
    repo: &Path,
    mut state: Option<PausedState>,
) -> Result<Option<PausedState>> {
    while let Some(s) = &state {
        let cmd = match s.op {
            PausedOp::CherryPick { .. } => "cherry-pick",
            PausedOp::Revert { .. } => "revert",
            _ => break,
        };
        if !s.conflicts.is_empty() || !index_matches_head(git, repo)? {
            break;
        }
        // A skip may stop again, on a conflict or on the next empty step.
        let _ = run(git, repo, &[cmd, "--skip"]);
        state = paused(git, repo)?;
    }
    Ok(state)
}

fn index_matches_head(git: &Git, repo: &Path) -> Result<bool> {
    let (code, _) = git
        .command(["diff", "--cached", "--quiet", "HEAD", "--"])
        .cwd(repo)
        .run_unchecked()?;
    Ok(code == Some(0))
}

// ---------------------------------------------------------------------------------------
// Merge

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MergeMode {
    /// Fast-forward when possible, merge commit otherwise.
    #[default]
    Auto,
    /// Always a merge commit.
    NoFastForward,
    /// Fast-forward or nothing.
    FastForwardOnly,
    /// The changes staged as one set, committed by the user.
    Squash,
}

/// What merging `target` into HEAD would do, computed without touching the working tree.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MergePreview {
    /// HEAD already contains `target`.
    pub up_to_date: bool,
    /// HEAD is an ancestor of `target`: a fast-forward is possible.
    pub fast_forward: bool,
    /// Files that would conflict.
    pub conflicts: Vec<String>,
}

fn is_ancestor(git: &Git, repo: &Path, a: &str, b: &str) -> Result<bool> {
    let (code, _) = git
        .command(["merge-base", "--is-ancestor", a, b])
        .cwd(repo)
        .run_unchecked()?;
    match code {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(Error::InvalidInput(format!("unknown revision: {a} or {b}"))),
    }
}

/// Dry run of a merge (`git merge-tree --write-tree`): the conflict prediction badge.
pub fn merge_preview(git: &Git, repo: &Path, target: &str) -> Result<MergePreview> {
    validate_rev(target)?;
    if is_ancestor(git, repo, target, "HEAD")? {
        return Ok(MergePreview {
            up_to_date: true,
            fast_forward: false,
            conflicts: Vec::new(),
        });
    }
    if is_ancestor(git, repo, "HEAD", target)? {
        return Ok(MergePreview {
            up_to_date: false,
            fast_forward: true,
            conflicts: Vec::new(),
        });
    }
    let (code, out) = git
        .command([
            "merge-tree",
            "--write-tree",
            "--name-only",
            "--no-messages",
            "-z",
            "HEAD",
            target,
        ])
        .cwd(repo)
        .run_unchecked()?;
    let conflicts = match code {
        Some(0) => Vec::new(),
        // `<tree>\0<path>\0<path>\0…` (the informational section is off).
        Some(1) => {
            let mut files: Vec<String> = out
                .stdout
                .split('\0')
                .skip(1)
                .take_while(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            files.dedup();
            files
        }
        code => {
            return Err(Error::GitFailed {
                code,
                stderr: out.stderr.trim().to_string(),
            })
        }
    };
    Ok(MergePreview {
        up_to_date: false,
        fast_forward: false,
        conflicts,
    })
}

/// Merges `target` into the current branch.
pub fn merge(git: &Git, repo: &Path, target: &str, mode: MergeMode) -> Result<OpOutcome> {
    validate_rev(target)?;
    let into = match journal::current_head(git, repo)? {
        Head::Branch(b) => b,
        Head::Detached(_) => {
            return Err(Error::InvalidInput(
                "HEAD is detached: check out a branch to merge into it".into(),
            ))
        }
    };
    let pending = start_op(git, repo, &format!("merge {target} into"), "merge")?;
    let mut args = vec!["merge", "--no-edit"];
    args.push(match mode {
        MergeMode::Auto => "--ff",
        MergeMode::NoFastForward => "--no-ff",
        MergeMode::FastForwardOnly => "--ff-only",
        MergeMode::Squash => "--squash",
    });
    args.extend(["--", target]);
    let result = run(git, repo, &args);
    if mode == MergeMode::Squash {
        // A squash merge leaves no MERGE_HEAD: conflicts show as unmerged files only.
        let dir = git_dir(git, repo)?;
        let _ = std::fs::remove_file(dir.join(OP_FILE));
        let conflicts = conflicted_files(git, repo)?;
        if let Err(e) = result {
            if conflicts.is_empty() {
                return Err(e);
            }
        }
        let before = pending.before;
        return Ok(OpOutcome {
            status: OpStatus::Staged,
            label: pending.label,
            branch: Some(into),
            after: before.clone(),
            before,
            conflicts,
        });
    }
    finish(git, repo, pending, result)
}

// ---------------------------------------------------------------------------------------
// Rebase, cherry-pick, revert

/// Rebases the current branch onto `onto`. Uncommitted changes are stashed and restored
/// (`--autostash`).
pub fn rebase(git: &Git, repo: &Path, onto: &str) -> Result<OpOutcome> {
    validate_rev(onto)?;
    let pending = start_op(
        git,
        repo,
        &format!("rebase {{branch}} onto {onto}"),
        "rebase",
    )?;
    let result = run(git, repo, &["rebase", "--autostash", onto]);
    finish(git, repo, pending, result)
}

/// Replays the commits of the current branch made after `upstream` on top of `onto`
/// (`rebase --onto`): restacks a branch whose base was squash-merged, leaving the base's
/// old commits behind. Restore point and pause on conflicts as for [`rebase`].
pub fn rebase_onto_from(git: &Git, repo: &Path, onto: &str, upstream: &str) -> Result<OpOutcome> {
    validate_rev(onto)?;
    validate_rev(upstream)?;
    let pending = start_op(
        git,
        repo,
        &format!(
            "restack {{branch}} onto {}",
            onto.trim_start_matches("refs/remotes/")
        ),
        "rebase",
    )?;
    let result = run(
        git,
        repo,
        &["rebase", "--autostash", "--onto", onto, upstream],
    );
    finish(git, repo, pending, result)
}

/// Commits in the order they should be applied: oldest first.
fn oldest_first(git: &Git, repo: &Path, shas: &[String]) -> Result<Vec<String>> {
    for s in shas {
        validate_rev(s)?;
    }
    let mut args = vec!["rev-list", "--no-walk=sorted", "--topo-order"];
    args.extend(shas.iter().map(String::as_str));
    args.push("--");
    let out = run(git, repo, &args)?;
    Ok(out.lines().rev().map(str::to_string).collect())
}

/// Applies `shas` (oldest first, whatever the order given) on top of the current HEAD.
pub fn cherry_pick(git: &Git, repo: &Path, shas: &[String]) -> Result<OpOutcome> {
    if shas.is_empty() {
        return Err(Error::InvalidInput("no commit to cherry-pick".into()));
    }
    let ordered = oldest_first(git, repo, shas)?;
    let label = match ordered.as_slice() {
        [one] => format!("cherry-pick {} onto", &one[..one.len().min(7)]),
        many => format!("cherry-pick {} commits onto", many.len()),
    };
    let pending = start_op(git, repo, &label, "cherry-pick")?;
    let mut args = vec!["cherry-pick", "--allow-empty"];
    args.extend(ordered.iter().map(String::as_str));
    let result = run(git, repo, &args);
    finish(git, repo, pending, result)
}

/// Applies the change one commit made to one file, staged and not committed. Conflicts are
/// left in the file with markers (`git apply --3way`).
pub fn cherry_pick_file(git: &Git, repo: &Path, sha: &str, path: &str) -> Result<Vec<String>> {
    validate_rev(sha)?;
    if path.is_empty() || path.starts_with('-') {
        return Err(Error::InvalidInput(format!("invalid path: {path}")));
    }
    let patch = git
        .command(["diff", "--binary", &format!("{sha}^!"), "--", path])
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run_bytes()?;
    if patch.is_empty() {
        return Err(Error::InvalidInput(format!(
            "{} does not change {path}",
            &sha[..sha.len().min(7)]
        )));
    }
    let file = git_dir(git, repo)?.join(format!("arbor-pick-{}.patch", now_secs()));
    std::fs::write(&file, &patch)?;
    let file_arg = file.to_string_lossy().into_owned();
    let result = git
        .command(["apply", "--3way", "--index", &file_arg])
        .cwd(repo)
        .run();
    let _ = std::fs::remove_file(&file);
    let conflicts = conflicted_files(git, repo)?;
    if let Err(e) = result {
        if conflicts.is_empty() {
            return Err(e);
        }
    }
    Ok(conflicts)
}

/// Reverts `sha` with a new commit. A merge commit needs `parent`: the 1-based parent whose
/// side is kept (1 is the branch the merge was made on).
pub fn revert(git: &Git, repo: &Path, sha: &str, parent: Option<u32>) -> Result<OpOutcome> {
    validate_rev(sha)?;
    let parents = run(git, repo, &["rev-list", "--parents", "-n", "1", sha, "--"])?;
    let count = parents.split_whitespace().count().saturating_sub(1);
    let mainline = match (count, parent) {
        (0..=1, _) => None,
        (_, Some(p)) if p >= 1 && (p as usize) <= count => Some(p.to_string()),
        (_, Some(p)) => {
            return Err(Error::InvalidInput(format!(
                "parent {p} does not exist: the merge has {count} parents"
            )))
        }
        (_, None) => {
            return Err(Error::InvalidInput(
                "this is a merge commit: choose the parent whose side to keep".into(),
            ))
        }
    };
    let pending = start_op(
        git,
        repo,
        &format!("revert {} on", &sha[..sha.len().min(7)]),
        "revert",
    )?;
    let mut args = vec!["revert", "--no-edit"];
    if let Some(m) = &mainline {
        args.extend(["-m", m]);
    }
    args.push(sha);
    let result = run(git, repo, &args);
    finish(git, repo, pending, result)
}

// ---------------------------------------------------------------------------------------
// Continue / skip / abort

// ---------------------------------------------------------------------------------------
// Interactive rebase

/// One commit of an interactive rebase plan.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PlanCommit {
    pub sha: String,
    pub summary: String,
    /// Full message (subject and body).
    pub message: String,
    pub author: String,
}

/// The commits an interactive rebase onto `onto` would replay, newest first.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RebasePlan {
    pub branch: Option<String>,
    pub onto: String,
    pub commits: Vec<PlanCommit>,
    /// Merge commits in the range: they cannot be replayed one by one, so the plan is
    /// read-only.
    pub merges: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RebaseAction {
    Pick,
    Reword,
    Squash,
    Fixup,
    Drop,
}

/// One line of the plan to run, oldest first.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RebaseStep {
    pub sha: String,
    pub action: RebaseAction,
    /// New message of the commit this step ends (reword, or the last step of a squash
    /// group). `None` keeps git's message.
    #[serde(default)]
    pub message: Option<String>,
}

const PLAN_SEP: &str = "\x1f";

/// Lists what `rebase -i onto` would replay on the current branch.
pub fn rebase_plan(git: &Git, repo: &Path, onto: &str) -> Result<RebasePlan> {
    validate_rev(onto)?;
    let branch = match journal::current_head(git, repo)? {
        Head::Branch(b) => Some(b),
        Head::Detached(_) => None,
    };
    let range = format!("{onto}..HEAD");
    let out = run(
        git,
        repo,
        &["log", "--format=%H%x1f%P%x1f%an%x1f%B%x1e", &range, "--"],
    )?;
    let mut commits = Vec::new();
    let mut merges = Vec::new();
    for rec in out.split('\x1e') {
        let rec = rec.trim_start_matches('\n');
        if rec.is_empty() {
            continue;
        }
        let mut f = rec.splitn(4, PLAN_SEP);
        let sha = f.next().unwrap_or_default().to_string();
        let parents = f.next().unwrap_or_default();
        let author = f.next().unwrap_or_default().to_string();
        let message = f.next().unwrap_or_default().trim_end().to_string();
        if parents.split_whitespace().count() > 1 {
            merges.push(sha.clone());
        }
        commits.push(PlanCommit {
            summary: message.lines().next().unwrap_or_default().to_string(),
            sha,
            message,
            author,
        });
    }
    Ok(RebasePlan {
        branch,
        onto: onto.to_string(),
        commits,
        merges,
    })
}

/// Shell-quotes a path for git's `sh` (forward slashes, single quotes).
fn sh_quote(path: &Path) -> String {
    let p = path.to_string_lossy().replace('\\', "/");
    format!("'{}'", p.replace('\'', "'\\''"))
}

/// Replays the commits after `onto` following `steps` (oldest first): every commit of the
/// range appears once, in the new order, with its action.
pub fn interactive_rebase(
    git: &Git,
    repo: &Path,
    onto: &str,
    steps: &[RebaseStep],
) -> Result<OpOutcome> {
    let plan = rebase_plan(git, repo, onto)?;
    if !plan.merges.is_empty() {
        return Err(Error::InvalidInput(
            "the range has merge commits: an interactive rebase cannot replay them".into(),
        ));
    }
    let mut expected: Vec<&str> = plan.commits.iter().map(|c| c.sha.as_str()).collect();
    let mut given: Vec<&str> = steps.iter().map(|s| s.sha.as_str()).collect();
    expected.sort_unstable();
    given.sort_unstable();
    if expected != given {
        return Err(Error::InvalidInput(
            "the plan must list every commit of the range once".into(),
        ));
    }
    let kept: Vec<&RebaseStep> = steps
        .iter()
        .filter(|s| s.action != RebaseAction::Drop)
        .collect();
    if matches!(
        kept.first().map(|s| s.action),
        Some(RebaseAction::Squash | RebaseAction::Fixup)
    ) {
        return Err(Error::InvalidInput(
            "the first commit kept cannot be squashed: there is nothing before it".into(),
        ));
    }

    let dir = git_dir(git, repo)?;
    let work = dir.join("arbor-rebase");
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work)?;
    let mut todo = String::new();
    for (i, step) in kept.iter().enumerate() {
        validate_rev(&step.sha)?;
        let verb = match step.action {
            RebaseAction::Pick | RebaseAction::Reword => "pick",
            // The group's message is set by the `exec` below when given; otherwise git
            // keeps every message (squash) or the first (fixup).
            RebaseAction::Squash => "squash",
            RebaseAction::Fixup => "fixup",
            RebaseAction::Drop => unreachable!(),
        };
        todo.push_str(&format!("{verb} {}\n", step.sha));
        let group_ends = !matches!(
            kept.get(i + 1).map(|s| s.action),
            Some(RebaseAction::Squash | RebaseAction::Fixup)
        );
        if !group_ends {
            continue;
        }
        if let Some(message) = &step.message {
            let file = work.join(format!("msg-{i}"));
            std::fs::write(&file, message)?;
            todo.push_str(&format!(
                "exec git commit --amend --allow-empty -q -F {}\n",
                sh_quote(&file)
            ));
        }
    }
    if kept.is_empty() {
        todo.push_str("noop\n");
    }
    let todo_file = work.join("todo");
    std::fs::write(&todo_file, &todo)?;

    let label = format!("interactive rebase {{branch}} onto {}", short(onto));
    let pending = start_op(git, repo, &label, "rebase")?;
    let editor = format!("cp {}", sh_quote(&todo_file));
    let result = git
        .command(["rebase", "-i", "--autostash", onto])
        .cwd(repo)
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", editor)
        .env("GIT_MERGE_AUTOEDIT", "no")
        .run()
        .map(|o| o.stdout);
    finish(git, repo, pending, result)
}

fn short(rev: &str) -> &str {
    if rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit()) {
        &rev[..7]
    } else {
        rev
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum PausedAction {
    Continue,
    Skip,
    Abort,
}

/// Continues, skips the current step of, or aborts the paused operation.
pub fn resume(git: &Git, repo: &Path, action: PausedAction) -> Result<OpOutcome> {
    let state = paused(git, repo)?
        .ok_or_else(|| Error::InvalidInput("no operation is in progress".into()))?;
    if action == PausedAction::Continue && !state.conflicts.is_empty() {
        return Err(Error::InvalidInput(format!(
            "{} file(s) still have conflicts: resolve them first",
            state.conflicts.len()
        )));
    }
    let dir = git_dir(git, repo)?;
    // Started outside Arbor: nothing journaled, but the outcome is still reported.
    let pending = read_op(&dir).unwrap_or_else(|| Pending {
        label: String::new(),
        branch: None,
        before: journal::head_sha(git, repo).unwrap_or_default(),
        backup: None,
    });
    let cmd = match state.op {
        PausedOp::Merge { .. } => "merge",
        PausedOp::Rebase { .. } => "rebase",
        PausedOp::CherryPick { .. } => "cherry-pick",
        PausedOp::Revert { .. } => "revert",
    };
    let result = match (action, cmd) {
        (PausedAction::Skip, "merge") => {
            return Err(Error::InvalidInput("a merge has no step to skip".into()))
        }
        // `git merge --continue` is `git commit` with the prepared message.
        // `--cleanup=strip` drops the "# Conflicts:" lines git adds; without an editor it
        // would keep them.
        (PausedAction::Continue, "merge") => {
            run(git, repo, &["commit", "--no-edit", "--cleanup=strip"])
        }
        (PausedAction::Continue, _) => run(git, repo, &[cmd, "--continue"]),
        (PausedAction::Skip, _) => run(git, repo, &[cmd, "--skip"]),
        (PausedAction::Abort, _) => run(git, repo, &[cmd, "--abort"]),
    };
    if action == PausedAction::Abort {
        result?;
        let _ = std::fs::remove_file(dir.join(OP_FILE));
        let after = journal::head_sha(git, repo).unwrap_or_default();
        return Ok(OpOutcome {
            status: OpStatus::Aborted,
            label: pending.label,
            branch: pending.branch,
            before: pending.before,
            after,
            conflicts: Vec::new(),
        });
    }
    finish(git, repo, pending, result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_merge_target_from_the_message() {
        assert_eq!(
            merge_target("Merge branch 'feature/x' into main\n\n# Conflicts:"),
            Some("feature/x".into())
        );
        assert_eq!(
            merge_target("Merge remote-tracking branch 'origin/main'"),
            Some("origin/main".into())
        );
        assert_eq!(merge_target("Something else"), None);
    }
}
