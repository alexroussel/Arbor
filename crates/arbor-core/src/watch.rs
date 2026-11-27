//! Repository file watcher: debounced notifications of working tree and ref changes, so the
//! UI refreshes after edits made in an editor, a terminal or another Git client.

use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use std::sync::mpsc;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::{Error, Result};

/// Quiet period before a batch of file events is reported.
pub const DEBOUNCE: Duration = Duration::from_millis(150);

/// What changed in a repository since the last notification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RepoChange {
    /// Working tree files or the index: refresh the status.
    pub worktree: bool,
    /// Branches, tags, HEAD or fetched refs: refresh the graph.
    pub refs: bool,
}

impl RepoChange {
    pub fn is_empty(&self) -> bool {
        !self.worktree && !self.refs
    }
}

/// Classifies one path inside the git directory (relative to it).
fn classify_git_path(rel: &Path) -> RepoChange {
    let first = match rel.components().next() {
        Some(Component::Normal(c)) => c.to_string_lossy().into_owned(),
        _ => return RepoChange::default(),
    };
    let name = rel
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    // Lock files come and go during every write; the final rename is what matters.
    if name.ends_with(".lock") {
        return RepoChange::default();
    }
    match first.as_str() {
        "objects" | "logs" | "hooks" | "info" | "worktrees" | "modules" => RepoChange::default(),
        "index" => RepoChange {
            worktree: true,
            refs: false,
        },
        "refs" | "packed-refs" | "HEAD" | "FETCH_HEAD" | "ORIG_HEAD" => RepoChange {
            worktree: false,
            refs: true,
        },
        // An operation in progress changes both what is shown and what can be done.
        "MERGE_HEAD" | "CHERRY_PICK_HEAD" | "REVERT_HEAD" | "rebase-merge" | "rebase-apply" => {
            RepoChange {
                worktree: true,
                refs: true,
            }
        }
        _ => RepoChange::default(),
    }
}

/// Splits changed paths into git-directory changes (classified) and working tree paths,
/// relative to `workdir`, that still need an ignore check.
pub fn classify(
    workdir: Option<&Path>,
    git_dir: &Path,
    paths: &[PathBuf],
) -> (RepoChange, Vec<PathBuf>) {
    let mut change = RepoChange::default();
    let mut worktree = Vec::new();
    for path in paths {
        if let Ok(rel) = path.strip_prefix(git_dir) {
            let c = classify_git_path(rel);
            change.worktree |= c.worktree;
            change.refs |= c.refs;
        } else if let Some(rel) = workdir.and_then(|w| path.strip_prefix(w).ok()) {
            if !rel.as_os_str().is_empty() {
                worktree.push(rel.to_path_buf());
            }
        }
    }
    (change, worktree)
}

/// Drops paths ignored by `.gitignore` (build outputs, dependencies…), in batches.
pub fn without_ignored(git: &Git, workdir: &Path, paths: Vec<PathBuf>) -> Result<Vec<PathBuf>> {
    let mut kept = Vec::new();
    for chunk in paths.chunks(200) {
        let mut args: Vec<String> = vec!["check-ignore".into(), "--".into()];
        args.extend(chunk.iter().map(|p| p.to_string_lossy().replace('\\', "/")));
        let ignored: Vec<String> = match git.command(&args).cwd(workdir).run() {
            Ok(out) => out
                .stdout
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect(),
            // Exit status 1: none of the paths is ignored.
            Err(Error::GitFailed { code: Some(1), .. }) => Vec::new(),
            Err(e) => return Err(e),
        };
        kept.extend(
            chunk
                .iter()
                .filter(|p| !ignored.contains(&p.to_string_lossy().replace('\\', "/")))
                .cloned(),
        );
    }
    Ok(kept)
}

/// Watches a repository until dropped.
pub struct RepoWatcher {
    // Dropping the watcher closes the channel, which ends the debounce thread.
    _watcher: RecommendedWatcher,
}

fn io(e: notify::Error) -> Error {
    Error::Io(std::io::Error::other(e))
}

impl RepoWatcher {
    /// Starts watching `repo`; `on_change` runs on a background thread after each quiet
    /// period ([`DEBOUNCE`]) with something relevant. Reads never count (on Linux, inotify
    /// reports every open/close, including git's own), nor do `.git/objects`, lock files
    /// or gitignored paths.
    pub fn start(
        git: Git,
        repo: &Path,
        on_change: impl Fn(RepoChange) + Send + 'static,
    ) -> Result<Self> {
        let opened = gix::discover(repo).map_err(|_| Error::NotARepository(repo.to_path_buf()))?;
        let git_dir = dunce::canonicalize(opened.git_dir())?;
        let workdir = opened.workdir().map(dunce::canonicalize).transpose()?;

        let (tx, rx) = mpsc::channel::<Vec<PathBuf>>();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                if !matches!(event.kind, EventKind::Access(_)) && !event.paths.is_empty() {
                    let _ = tx.send(event.paths);
                }
            }
        })
        .map_err(io)?;

        let thread_git_dir = git_dir.clone();
        let thread_workdir = workdir.clone();
        std::thread::Builder::new()
            .name("arbor-watch".into())
            .spawn(move || {
                // `recv` fails once the watcher (and its sender) is dropped.
                while let Ok(first) = rx.recv() {
                    let mut paths = first;
                    while let Ok(more) = rx.recv_timeout(DEBOUNCE) {
                        paths.extend(more);
                    }
                    paths.sort();
                    paths.dedup();
                    let (mut change, worktree) =
                        classify(thread_workdir.as_deref(), &thread_git_dir, &paths);
                    if !worktree.is_empty() && !change.worktree {
                        if let Some(wd) = &thread_workdir {
                            // On a failed check, refresh anyway rather than miss a change.
                            change.worktree = without_ignored(&git, wd, worktree)
                                .map_or(true, |kept| !kept.is_empty());
                        }
                    }
                    if !change.is_empty() {
                        on_change(change);
                    }
                }
            })?;

        match &workdir {
            Some(wd) => {
                watcher.watch(wd, RecursiveMode::Recursive).map_err(io)?;
                // A git dir outside the working tree (linked worktree, `--separate-git-dir`).
                if !git_dir.starts_with(wd) {
                    watcher
                        .watch(&git_dir, RecursiveMode::Recursive)
                        .map_err(io)?;
                }
            }
            None => watcher
                .watch(&git_dir, RecursiveMode::Recursive)
                .map_err(io)?,
        }
        Ok(Self { _watcher: watcher })
    }
}
