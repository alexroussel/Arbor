//! File watcher: classification, ignore filtering and live notifications.

mod common;

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use arbor_core::watch::{self, RepoChange, RepoWatcher};
use common::{git, Fixture};

const WORKTREE: RepoChange = RepoChange {
    worktree: true,
    refs: false,
};
const REFS: RepoChange = RepoChange {
    worktree: false,
    refs: true,
};

#[test]
fn classifies_git_dir_and_worktree_paths() {
    let wd = Path::new("/r");
    let gd = Path::new("/r/.git");
    let p = |s: &str| PathBuf::from(s);
    let one = |s: &str| watch::classify(Some(wd), gd, &[p(s)]);

    assert_eq!(
        one("/r/.git/objects/ab/cdef"),
        (RepoChange::default(), vec![])
    );
    assert_eq!(one("/r/.git/index.lock"), (RepoChange::default(), vec![]));
    assert_eq!(one("/r/.git/logs/HEAD"), (RepoChange::default(), vec![]));
    assert_eq!(one("/r/.git/index"), (WORKTREE, vec![]));
    assert_eq!(one("/r/.git/refs/heads/main"), (REFS, vec![]));
    assert_eq!(one("/r/.git/HEAD"), (REFS, vec![]));
    assert_eq!(one("/r/.git/FETCH_HEAD"), (REFS, vec![]));
    assert_eq!(
        one("/r/.git/rebase-merge/done").0,
        RepoChange {
            worktree: true,
            refs: true
        }
    );
    assert_eq!(
        one("/r/src/app.ts"),
        (RepoChange::default(), vec![p("src/app.ts")])
    );
    // The working tree root itself (directory metadata) is not a file change.
    assert_eq!(one("/r"), (RepoChange::default(), vec![]));
}

#[test]
fn drops_ignored_paths() {
    let f = Fixture::new();
    f.write(".gitignore", "target/\n*.log\n");
    let kept = watch::without_ignored(
        &git(),
        f.path(),
        vec![
            PathBuf::from("target/debug/app"),
            PathBuf::from("build.log"),
            PathBuf::from("src/main.rs"),
        ],
    )
    .unwrap();
    assert_eq!(kept, vec![PathBuf::from("src/main.rs")]);

    let none_ignored =
        watch::without_ignored(&git(), f.path(), vec![PathBuf::from("a.txt")]).unwrap();
    assert_eq!(none_ignored, vec![PathBuf::from("a.txt")]);
}

/// Waits for the next notification, merging any that follow within the debounce window.
fn next(rx: &mpsc::Receiver<RepoChange>, timeout: Duration) -> Option<RepoChange> {
    let mut change = rx.recv_timeout(timeout).ok()?;
    while let Ok(more) = rx.recv_timeout(Duration::from_millis(400)) {
        change.worktree |= more.worktree;
        change.refs |= more.refs;
    }
    Some(change)
}

#[test]
fn notifies_edits_and_commits_but_not_ignored_files() {
    let f = Fixture::new();
    f.write(".gitignore", "target/\n");
    f.commit("a.txt", "a\n", "A");
    std::fs::create_dir_all(f.path().join("target")).unwrap();

    let (tx, rx) = mpsc::channel();
    let _watcher = RepoWatcher::start(git(), f.path(), move |c| {
        let _ = tx.send(c);
    })
    .unwrap();
    // Let the OS watcher settle, then drain anything from the setup above.
    std::thread::sleep(Duration::from_millis(300));
    while rx.recv_timeout(Duration::from_millis(400)).is_ok() {}

    f.write("target/out.bin", "build output");
    assert_eq!(
        next(&rx, Duration::from_millis(1200)),
        None,
        "ignored file notified"
    );

    // Reads (inotify reports opens and closes) must not trigger a refresh loop.
    let _ = std::fs::read(f.path().join("a.txt")).unwrap();
    f.git(&["log", "--oneline"]);
    f.git(&["rev-parse", "HEAD"]);
    assert_eq!(
        next(&rx, Duration::from_millis(1200)),
        None,
        "reads notified"
    );

    f.write("a.txt", "changed\n");
    let edit = next(&rx, Duration::from_secs(5)).expect("no notification for an edit");
    assert!(edit.worktree);

    f.git(&["commit", "-qam", "B"]);
    let commit = next(&rx, Duration::from_secs(5)).expect("no notification for a commit");
    assert!(commit.refs, "{commit:?}");
}
