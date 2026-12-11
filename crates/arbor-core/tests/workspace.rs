//! Workspaces: the state of several repositories at once.

mod common;

use std::path::PathBuf;

use arbor_core::workspace;
use common::{git, Fixture};

#[test]
fn summaries_report_branch_sync_changes_and_missing_folders() {
    // `ahead` is 1 ahead and 1 behind its bare origin, with changes.
    let origin = tempfile::tempdir().unwrap();
    let origin_path = dunce::canonicalize(origin.path()).unwrap();
    git()
        .command(["init", "-q", "--bare", "-b", "main"])
        .cwd(&origin_path)
        .run()
        .unwrap();
    let url = origin_path.to_string_lossy().into_owned();
    let ahead = Fixture::new();
    ahead.commit("a.txt", "a\n", "A");
    ahead.git(&["remote", "add", "origin", &url]);
    ahead.git(&["push", "-q", "-u", "origin", "main"]);
    let other = Fixture::new();
    other.git(&["remote", "add", "origin", &url]);
    other.git(&["fetch", "-q", "origin"]);
    other.git(&["reset", "-q", "--hard", "origin/main"]);
    other.commit("b.txt", "b\n", "B");
    other.git(&["push", "-q", "origin", "main"]);
    ahead.git(&["fetch", "-q", "origin"]);
    ahead.commit("c.txt", "c\n", "C");
    ahead.write("a.txt", "changed\n");
    ahead.git(&["add", "a.txt"]);
    ahead.write("a.txt", "changed again\n");
    ahead.write("new.txt", "new\n");

    // `detached` has no upstream and a detached HEAD.
    let detached = Fixture::new();
    let sha = detached.commit("a.txt", "a\n", "A");
    detached.git(&["checkout", "-q", "--detach", &sha]);

    let missing = ahead.path().parent().unwrap().join("gone");
    let not_repo = tempfile::tempdir().unwrap();

    let paths: Vec<PathBuf> = vec![
        ahead.path().to_path_buf(),
        detached.path().to_path_buf(),
        missing.clone(),
        not_repo.path().to_path_buf(),
    ];
    let rows = workspace::summaries(&git(), &paths);
    assert_eq!(rows.len(), 4);

    let a = &rows[0];
    assert!(a.exists && a.error.is_none(), "{a:?}");
    assert_eq!(a.branch.as_deref(), Some("main"));
    assert_eq!(a.upstream.as_deref(), Some("origin/main"));
    assert_eq!((a.ahead, a.behind), (1, 1));
    assert_eq!((a.changes, a.conflicts), (2, 0));
    assert!(a.last_fetch.is_some());

    let d = &rows[1];
    assert_eq!(d.branch, None);
    assert_eq!(d.detached_at.as_deref(), Some(&sha[..7]));
    assert_eq!((d.upstream.as_deref(), d.ahead, d.behind), (None, 0, 0));
    assert_eq!(d.last_fetch, None);

    assert!(!rows[2].exists);
    assert_eq!(rows[2].path, missing.to_string_lossy());

    assert!(rows[3].exists);
    assert!(rows[3].error.is_some());
}
