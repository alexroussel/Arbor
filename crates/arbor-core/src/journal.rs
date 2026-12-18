//! Undo / redo journal.
//!
//! Every undoable operation records an [`Entry`] holding exactly what is needed to invert
//! it (ref values before and after, restore points). Undo and redo first check that the
//! repository is still in the state the entry expects, so a change made outside Arbor is
//! never silently overwritten.

use std::path::Path;

use serde::Serialize;

use crate::branch::ResetMode;
use crate::git_exec::Git;
use crate::{Error, Result};

/// Where HEAD points.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Head {
    Branch(String),
    Detached(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    /// A new commit (or an amend) on `branch`: HEAD moved from `before` to `after`.
    Commit {
        summary: String,
        amend: bool,
        before: Option<String>,
        after: String,
    },
    /// The current branch moved from `before` to `after` (pull, merge, rebase, cherry-pick,
    /// revert…).
    BranchMoved {
        label: String,
        branch: String,
        before: String,
        after: String,
    },
    /// The current branch reset from `before` to `after`; `backup` holds the uncommitted
    /// changes a hard reset discarded.
    Reset {
        branch: String,
        mode: ResetMode,
        before: String,
        after: String,
        backup: Option<String>,
    },
    Checkout {
        from: Head,
        to: Head,
    },
    BranchCreated {
        name: String,
        sha: String,
    },
    BranchDeleted {
        name: String,
        sha: String,
    },
    /// Several branches deleted at once: `(name, sha)` pairs, undone and redone together.
    BranchesDeleted {
        branches: Vec<(String, String)>,
    },
    BranchRenamed {
        from: String,
        to: String,
    },
    TagCreated {
        name: String,
        sha: String,
    },
    TagDeleted {
        name: String,
        sha: String,
    },
    /// Working-tree changes discarded into restore points (`refs/arbor/backup/discard-*`).
    Discarded {
        paths: Vec<String>,
        backups: Vec<String>,
    },
    /// Some lines of `path` discarded; `backup` holds the previous file content (a blob) and
    /// `after` the blob id of the file right after the discard.
    LinesDiscarded {
        path: String,
        backup: String,
        after: String,
    },
    StashCreated {
        sha: String,
    },
    /// Several commits made from the uncommitted changes (commit composer): HEAD moved from
    /// `before` to `after`; `index` is a commit whose tree is the index as it was before.
    Composed {
        count: u32,
        before: String,
        after: String,
        index: String,
    },
    StashDropped {
        sha: String,
        message: String,
    },
    /// A stash applied (`popped`: and removed from the list) while HEAD was `head`.
    /// `changes` identifies the local changes right after (see [`local_changes_id`]); it is
    /// empty when other local changes were already there, which makes the entry not undoable.
    StashApplied {
        sha: String,
        message: String,
        popped: bool,
        head: String,
        changes: String,
    },
}

/// What the UI shows for an entry: a stable kind (translated by the frontend) and a detail.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct EntrySummary {
    pub kind: String,
    pub detail: String,
}

impl Entry {
    pub fn summary(&self) -> EntrySummary {
        let (kind, detail) = match self {
            Entry::Commit { summary, amend, .. } => {
                (if *amend { "amend" } else { "commit" }, summary.clone())
            }
            // A label either names the branch with `{branch}` or ends where it goes.
            Entry::BranchMoved { label, branch, .. } => (
                "branchMoved",
                if label.contains("{branch}") {
                    label.replace("{branch}", branch)
                } else {
                    format!("{label} {branch}")
                },
            ),
            Entry::Reset { branch, after, .. } => (
                "reset",
                format!("{branch} → {}", after.chars().take(7).collect::<String>()),
            ),
            Entry::Checkout { to, .. } => (
                "checkout",
                match to {
                    Head::Branch(b) => b.clone(),
                    Head::Detached(s) => s.chars().take(7).collect(),
                },
            ),
            Entry::BranchCreated { name, .. } => ("branchCreated", name.clone()),
            Entry::BranchDeleted { name, .. } => ("branchDeleted", name.clone()),
            Entry::BranchesDeleted { branches } => (
                "branchesDeleted",
                branches
                    .iter()
                    .map(|(n, _)| n.as_str())
                    .collect::<Vec<_>>()
                    .join(", "),
            ),
            Entry::BranchRenamed { from, to } => ("branchRenamed", format!("{from} → {to}")),
            Entry::TagCreated { name, .. } => ("tagCreated", name.clone()),
            Entry::TagDeleted { name, .. } => ("tagDeleted", name.clone()),
            Entry::Discarded { paths, .. } => ("discard", paths.join(", ")),
            Entry::LinesDiscarded { path, .. } => ("discardLines", path.clone()),
            Entry::StashCreated { .. } => ("stashCreated", String::new()),
            Entry::Composed { count, .. } => ("composed", count.to_string()),
            Entry::StashDropped { message, .. } => ("stashDropped", message.clone()),
            Entry::StashApplied { message, .. } => ("stashApplied", message.clone()),
        };
        EntrySummary {
            kind: kind.into(),
            detail,
        }
    }

    /// Discards cannot be redone (the restore point is consumed by the undo).
    pub fn redoable(&self) -> bool {
        !matches!(
            self,
            Entry::Discarded { .. } | Entry::LinesDiscarded { .. } | Entry::StashCreated { .. }
        )
    }
}

fn run(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout.trim().to_string())
}

fn try_run(git: &Git, repo: &Path, args: &[&str]) -> Option<String> {
    git.command(args)
        .cwd(repo)
        .run()
        .ok()
        .map(|o| o.stdout.trim().to_string())
}

/// Blob id the working-tree file would have (`git hash-object`, without writing it).
pub fn file_blob(git: &Git, repo: &Path, path: &str) -> Option<String> {
    git.command(["hash-object", "--", path])
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run()
        .ok()
        .map(|o| o.stdout.trim().to_string())
}

/// Current HEAD sha (`None` on an unborn branch).
pub fn head_sha(git: &Git, repo: &Path) -> Option<String> {
    try_run(git, repo, &["rev-parse", "-q", "--verify", "HEAD"])
}

pub fn current_head(git: &Git, repo: &Path) -> Result<Head> {
    match try_run(git, repo, &["symbolic-ref", "-q", "--short", "HEAD"]) {
        Some(b) if !b.is_empty() => Ok(Head::Branch(b)),
        _ => Ok(Head::Detached(run(git, repo, &["rev-parse", "HEAD"])?)),
    }
}

pub fn ref_sha(git: &Git, repo: &Path, full_name: &str) -> Option<String> {
    try_run(git, repo, &["rev-parse", "-q", "--verify", full_name])
}

fn changed() -> Error {
    Error::InvalidInput("the repository changed since this operation; nothing was undone".into())
}

/// Identifies the local changes: the tree of the tracked files and the list of untracked
/// files. Two equal ids mean nothing was edited in between (untracked contents aside).
pub fn local_changes_id(git: &Git, repo: &Path) -> Result<String> {
    let snapshot = run(git, repo, &["stash", "create"])?;
    let tree = match snapshot.trim() {
        "" => String::new(),
        commit => run(git, repo, &["rev-parse", &format!("{commit}^{{tree}}")])?
            .trim()
            .to_string(),
    };
    let untracked = run(
        git,
        repo,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(&untracked, &mut hasher);
    Ok(format!(
        "{tree}:{:016x}",
        std::hash::Hasher::finish(&hasher)
    ))
}

fn expect(actual: Option<String>, expected: &str) -> Result<()> {
    if actual.as_deref() == Some(expected) {
        Ok(())
    } else {
        Err(changed())
    }
}

fn switch(git: &Git, repo: &Path, head: &Head) -> Result<()> {
    match head {
        Head::Branch(b) => run(git, repo, &["switch", "-q", b])?,
        Head::Detached(s) => run(git, repo, &["switch", "-q", "--detach", s])?,
    };
    Ok(())
}

/// For an entry whose undo rewrites published history (a commit or an amend that a
/// remote-tracking branch already contains), the first such branch, e.g. `origin/main`.
pub fn published_on(git: &Git, repo: &Path, entry: &Entry) -> Option<String> {
    let Entry::Commit { after, .. } = entry else {
        return None;
    };
    let out = try_run(
        git,
        repo,
        &[
            "branch",
            "-r",
            "--contains",
            after,
            "--format=%(refname:short)",
        ],
    )?;
    out.lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.ends_with("/HEAD"))
        .map(str::to_string)
}

/// Reverts `entry`.
pub fn undo(git: &Git, repo: &Path, entry: &Entry) -> Result<()> {
    match entry {
        Entry::Composed {
            before,
            after,
            index,
            ..
        } => {
            expect(head_sha(git, repo), after)?;
            // The working tree was never touched: moving back and restoring the index gives
            // the changes back exactly as they were staged.
            run(git, repo, &["reset", "-q", "--soft", before])?;
            run(git, repo, &["read-tree", &format!("{index}^{{tree}}")])?;
        }
        Entry::Commit { before, after, .. } => {
            expect(head_sha(git, repo), after)?;
            match before {
                // Keep the committed changes staged, like `git reset --soft HEAD~1`.
                Some(b) => run(git, repo, &["reset", "-q", "--soft", b])?,
                None => {
                    let branch = run(git, repo, &["symbolic-ref", "HEAD"])?;
                    run(git, repo, &["update-ref", "-d", &branch])?
                }
            };
        }
        Entry::BranchMoved {
            branch,
            before,
            after,
            ..
        } => {
            expect(head_sha(git, repo), after)?;
            if current_head(git, repo)? != Head::Branch(branch.clone()) {
                return Err(changed());
            }
            // --keep refuses to clobber local changes touching the same files.
            run(git, repo, &["reset", "-q", "--keep", before])?;
        }
        Entry::Reset {
            branch,
            mode,
            before,
            after,
            backup,
        } => {
            expect(head_sha(git, repo), after)?;
            if current_head(git, repo)? != Head::Branch(branch.clone()) {
                return Err(changed());
            }
            match mode {
                // The kept changes are exactly the difference: moving HEAD back absorbs them.
                ResetMode::Soft => {
                    run(git, repo, &["reset", "-q", "--soft", before])?;
                }
                ResetMode::Mixed => {
                    run(git, repo, &["reset", "-q", "--mixed", before])?;
                }
                ResetMode::Hard => {
                    run(git, repo, &["reset", "-q", "--keep", before])?;
                    // Bring the discarded changes back, unless the working tree already holds
                    // changes (kept by a redo, or made since): the restore point then stays
                    // under refs/arbor/backup/ rather than being merged into them.
                    let clean = git
                        .command(["diff", "--quiet", "HEAD", "--"])
                        .cwd(repo)
                        .run()
                        .is_ok();
                    if let (Some(backup), true) = (backup, clean) {
                        run(git, repo, &["stash", "apply", "-q", "--index", backup])?;
                    }
                }
            }
        }
        Entry::Checkout { from, to } => {
            if current_head(git, repo)? != *to {
                return Err(changed());
            }
            switch(git, repo, from)?;
        }
        Entry::BranchCreated { name, sha } => {
            expect(ref_sha(git, repo, &format!("refs/heads/{name}")), sha)?;
            run(git, repo, &["branch", "-D", name])?;
        }
        Entry::BranchDeleted { name, sha } => {
            run(git, repo, &["branch", name, sha])?;
        }
        Entry::BranchesDeleted { branches } => {
            // All or nothing: a branch recreated meanwhile under one of the names blocks it.
            if branches
                .iter()
                .any(|(name, _)| ref_sha(git, repo, &format!("refs/heads/{name}")).is_some())
            {
                return Err(changed());
            }
            for (name, sha) in branches {
                run(git, repo, &["branch", name, sha])?;
            }
        }
        Entry::BranchRenamed { from, to } => {
            run(git, repo, &["branch", "-m", to, from])?;
        }
        Entry::TagCreated { name, sha } => {
            expect(ref_sha(git, repo, &format!("refs/tags/{name}")), sha)?;
            run(git, repo, &["tag", "-d", name])?;
        }
        Entry::TagDeleted { name, sha } => {
            run(
                git,
                repo,
                &["update-ref", &format!("refs/tags/{name}"), sha],
            )?;
        }
        Entry::Discarded { backups, .. } => {
            for b in backups {
                // Restore points are stash commits: apply them back onto the working tree.
                run(git, repo, &["stash", "apply", "-q", b])?;
            }
        }
        Entry::LinesDiscarded {
            path,
            backup,
            after,
        } => {
            // The file must not have been edited since the discard.
            expect(file_blob(git, repo, path), after)?;
            let content = git
                .command(["cat-file", "blob", backup])
                .cwd(repo)
                .run()?
                .stdout;
            crate::diff::write_worktree_file(repo, path, content.as_bytes())?;
        }
        Entry::StashCreated { sha } => {
            expect(ref_sha(git, repo, "refs/stash"), sha)?;
            run(git, repo, &["stash", "pop", "-q"])?;
        }
        Entry::StashDropped { sha, message } => {
            run(git, repo, &["stash", "store", "-m", message, sha])?;
        }
        Entry::StashApplied {
            sha,
            message,
            popped,
            head,
            changes,
        } => {
            if changes.is_empty() {
                return Err(Error::InvalidInput(
                    "the stash was applied onto other local changes; nothing was undone".into(),
                ));
            }
            expect(head_sha(git, repo), head)?;
            if local_changes_id(git, repo)? != *changes {
                return Err(changed());
            }
            // The changes go into a stash kept as a restore point, which clears them without
            // losing anything; a popped stash then gets its entry back.
            run(git, repo, &["stash", "push", "-q", "--include-untracked"])?;
            if let Some(pushed) = ref_sha(git, repo, "refs/stash") {
                let backup = format!(
                    "{}stash-undo-{}",
                    crate::status::BACKUP_PREFIX,
                    std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0)
                );
                run(git, repo, &["update-ref", &backup, &pushed])?;
                run(git, repo, &["stash", "drop", "-q"])?;
            }
            if *popped {
                run(git, repo, &["stash", "store", "-m", message, sha])?;
            }
        }
    }
    Ok(())
}

/// Re-applies `entry` after an undo.
pub fn redo(git: &Git, repo: &Path, entry: &Entry) -> Result<()> {
    match entry {
        Entry::Composed { before, after, .. } => {
            expect(head_sha(git, repo), before)?;
            run(git, repo, &["reset", "-q", "--soft", after])?;
            run(git, repo, &["read-tree", "HEAD"])?;
        }
        Entry::Commit { before, after, .. } => {
            if head_sha(git, repo) != *before {
                return Err(changed());
            }
            match before {
                Some(_) => run(git, repo, &["reset", "-q", "--soft", after])?,
                None => {
                    let branch = run(git, repo, &["symbolic-ref", "HEAD"])?;
                    run(git, repo, &["update-ref", &branch, after])?
                }
            };
        }
        Entry::BranchMoved {
            branch,
            before,
            after,
            ..
        } => {
            expect(head_sha(git, repo), before)?;
            if current_head(git, repo)? != Head::Branch(branch.clone()) {
                return Err(changed());
            }
            run(git, repo, &["reset", "-q", "--keep", after])?;
        }
        Entry::Reset {
            branch,
            mode,
            before,
            after,
            ..
        } => {
            expect(head_sha(git, repo), before)?;
            if current_head(git, repo)? != Head::Branch(branch.clone()) {
                return Err(changed());
            }
            // A hard redo keeps changes made since the undo: --keep refuses to clobber them.
            let flag = match mode {
                ResetMode::Soft => "--soft",
                ResetMode::Mixed => "--mixed",
                ResetMode::Hard => "--keep",
            };
            run(git, repo, &["reset", "-q", flag, after])?;
        }
        Entry::Checkout { from, to } => {
            if current_head(git, repo)? != *from {
                return Err(changed());
            }
            switch(git, repo, to)?;
        }
        Entry::BranchCreated { name, sha } => {
            run(git, repo, &["branch", name, sha])?;
        }
        Entry::BranchDeleted { name, sha } => {
            expect(ref_sha(git, repo, &format!("refs/heads/{name}")), sha)?;
            run(git, repo, &["branch", "-D", name])?;
        }
        Entry::BranchesDeleted { branches } => {
            for (name, sha) in branches {
                expect(ref_sha(git, repo, &format!("refs/heads/{name}")), sha)?;
            }
            for (name, _) in branches {
                run(git, repo, &["branch", "-D", name])?;
            }
        }
        Entry::BranchRenamed { from, to } => {
            run(git, repo, &["branch", "-m", from, to])?;
        }
        Entry::TagCreated { name, sha } => {
            run(
                git,
                repo,
                &["update-ref", &format!("refs/tags/{name}"), sha],
            )?;
        }
        Entry::TagDeleted { name, sha } => {
            expect(ref_sha(git, repo, &format!("refs/tags/{name}")), sha)?;
            run(git, repo, &["tag", "-d", name])?;
        }
        Entry::StashDropped { sha, .. } => {
            expect(ref_sha(git, repo, "refs/stash"), sha)?;
            run(git, repo, &["stash", "drop", "-q"])?;
        }
        Entry::StashApplied { sha, popped, .. } => {
            if *popped {
                expect(ref_sha(git, repo, "refs/stash"), sha)?;
                run(git, repo, &["stash", "pop", "-q"])?;
            } else {
                run(git, repo, &["stash", "apply", "-q", sha])?;
            }
        }
        Entry::Discarded { .. } | Entry::LinesDiscarded { .. } | Entry::StashCreated { .. } => {
            return Err(Error::InvalidInput(
                "this operation cannot be redone".into(),
            ));
        }
    }
    Ok(())
}

/// Undo and redo stacks of one repository.
#[derive(Debug, Default)]
pub struct Journal {
    undo: Vec<Entry>,
    redo: Vec<Entry>,
}

/// Oldest entries are forgotten beyond this.
pub const MAX_ENTRIES: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct JournalState {
    pub undo: Option<EntrySummary>,
    pub redo: Option<EntrySummary>,
    /// Remote branch that already has the commit the next undo would remove, if any.
    pub undo_published: Option<String>,
}

impl Journal {
    /// Records a new operation; clears the redo stack.
    pub fn record(&mut self, entry: Entry) {
        self.undo.push(entry);
        if self.undo.len() > MAX_ENTRIES {
            self.undo.remove(0);
        }
        self.redo.clear();
    }

    pub fn state(&self) -> JournalState {
        JournalState {
            undo: self.undo.last().map(Entry::summary),
            redo: self.redo.last().map(Entry::summary),
            undo_published: None,
        }
    }

    /// Like [`Journal::state`], also telling whether the next undo rewrites published history.
    pub fn state_in(&self, git: &Git, repo: &Path) -> JournalState {
        JournalState {
            undo_published: self.undo.last().and_then(|e| published_on(git, repo, e)),
            ..self.state()
        }
    }

    /// Undoes the last operation. On failure the entry stays on the stack.
    pub fn undo(&mut self, git: &Git, repo: &Path) -> Result<EntrySummary> {
        let entry = self
            .undo
            .last()
            .cloned()
            .ok_or_else(|| Error::InvalidInput("nothing to undo".into()))?;
        undo(git, repo, &entry)?;
        self.undo.pop();
        let summary = entry.summary();
        if entry.redoable() {
            self.redo.push(entry);
        } else {
            self.redo.clear();
        }
        Ok(summary)
    }

    pub fn redo(&mut self, git: &Git, repo: &Path) -> Result<EntrySummary> {
        let entry = self
            .redo
            .last()
            .cloned()
            .ok_or_else(|| Error::InvalidInput("nothing to redo".into()))?;
        redo(git, repo, &entry)?;
        self.redo.pop();
        let summary = entry.summary();
        self.undo.push(entry);
        Ok(summary)
    }
}
