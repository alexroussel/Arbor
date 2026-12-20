//! Merge, rebase, cherry-pick and revert, including pauses on conflicts.

mod common;

use arbor_core::journal::{Entry, Journal};
use arbor_core::merge::{self, MergeMode, OpStatus, PausedAction, PausedOp};
use common::{git, Fixture};

/// `main` and `feature` both edit `a.txt` from a common base; `feature` also adds `b.txt`.
fn diverged(conflicting: bool) -> Fixture {
    let f = Fixture::new();
    f.commit("a.txt", "base\n", "Base");
    f.git(&["checkout", "-q", "-b", "feature"]);
    f.commit("b.txt", "feature\n", "Add b");
    if conflicting {
        f.commit("a.txt", "feature side\n", "Feature edits a");
    }
    f.git(&["checkout", "-q", "main"]);
    if conflicting {
        f.commit("a.txt", "main side\n", "Main edits a");
    } else {
        f.commit("c.txt", "main\n", "Add c");
    }
    f
}

fn backups(f: &Fixture, kind: &str) -> usize {
    f.git(&["for-each-ref", "--format=%(refname)", "refs/arbor/backup/"])
        .lines()
        .filter(|l| l.contains(&format!("/{kind}-")))
        .count()
}

#[test]
fn preview_predicts_up_to_date_fast_forward_and_conflicts() {
    let f = diverged(true);
    let g = git();
    let p = merge::merge_preview(&g, f.path(), "feature").unwrap();
    assert!(!p.up_to_date && !p.fast_forward);
    assert_eq!(p.conflicts, vec!["a.txt".to_string()]);
    // Nothing was touched.
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
    assert_eq!(f.read("a.txt"), "main side\n");

    f.git(&["branch", "ahead", "main"]);
    f.git(&["checkout", "-q", "ahead"]);
    f.commit("d.txt", "d\n", "Ahead");
    f.git(&["checkout", "-q", "main"]);
    let p = merge::merge_preview(&g, f.path(), "ahead").unwrap();
    assert!(p.fast_forward && p.conflicts.is_empty());
    let p = merge::merge_preview(&g, f.path(), "main~1").unwrap();
    assert!(p.up_to_date);

    let clean = diverged(false);
    let p = merge::merge_preview(&g, clean.path(), "feature").unwrap();
    assert!(!p.fast_forward && p.conflicts.is_empty());
}

#[test]
fn clean_merge_makes_a_commit_and_undoes_in_one_step() {
    let f = diverged(false);
    let g = git();
    let before = f.head();
    let out = merge::merge(&g, f.path(), "feature", MergeMode::Auto).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(out.before, before);
    assert_eq!(out.after, f.head());
    assert_eq!(out.branch.as_deref(), Some("main"));
    assert_eq!(
        f.git(&["rev-list", "--parents", "-n1", "HEAD"])
            .split_whitespace()
            .count(),
        3
    );
    assert_eq!(backups(&f, "merge"), 1, "a restore point is kept");

    let mut j = Journal::default();
    j.record(Entry::BranchMoved {
        label: out.label.clone(),
        branch: "main".into(),
        before: out.before.clone(),
        after: out.after.clone(),
    });
    assert_eq!(j.state().undo.unwrap().detail, "merge feature into main");
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.head(), before);
}

#[test]
fn fast_forward_modes() {
    let f = Fixture::new();
    let g = git();
    f.commit("a.txt", "1\n", "One");
    f.git(&["checkout", "-q", "-b", "next"]);
    let tip = f.commit("a.txt", "2\n", "Two");
    f.git(&["checkout", "-q", "main"]);

    let out = merge::merge(&g, f.path(), "next", MergeMode::FastForwardOnly).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(f.head(), tip);

    let out = merge::merge(&g, f.path(), "next", MergeMode::Auto).unwrap();
    assert_eq!(out.status, OpStatus::UpToDate);
    assert_eq!(
        backups(&f, "merge"),
        1,
        "only the fast-forward keeps a restore point"
    );

    let d = diverged(false);
    let err = merge::merge(&g, d.path(), "feature", MergeMode::FastForwardOnly).unwrap_err();
    assert_eq!(err.code(), "git_failed");
    assert!(merge::paused(&g, d.path()).unwrap().is_none());
    assert_eq!(
        backups(&d, "merge"),
        0,
        "a refused merge leaves no restore point"
    );
}

#[test]
fn conflicting_merge_pauses_then_continues_or_aborts() {
    let g = git();
    // Continue after resolving.
    let f = diverged(true);
    let before = f.head();
    let out = merge::merge(&g, f.path(), "feature", MergeMode::Auto).unwrap();
    assert_eq!(out.status, OpStatus::Paused);
    assert_eq!(out.conflicts, vec!["a.txt".to_string()]);
    let state = merge::paused(&g, f.path()).unwrap().unwrap();
    assert_eq!(
        state.op,
        PausedOp::Merge {
            target: Some("feature".into())
        }
    );
    assert!(!state.can_skip);

    let err = merge::resume(&g, f.path(), PausedAction::Continue).unwrap_err();
    assert_eq!(err.code(), "invalid_input", "conflicts left: {err}");
    let err = merge::merge(&g, f.path(), "feature", MergeMode::Auto).unwrap_err();
    assert_eq!(err.code(), "invalid_input", "one operation at a time");

    f.write("a.txt", "resolved\n");
    f.git(&["add", "a.txt"]);
    let out = merge::resume(&g, f.path(), PausedAction::Continue).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(
        out.before, before,
        "the start is remembered across the pause"
    );
    assert_eq!(out.label, "merge feature into");
    assert_eq!(f.read("a.txt"), "resolved\n");
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
    let message = f.git(&["log", "-1", "--format=%B"]);
    assert!(message.starts_with("Merge branch 'feature'"), "{message}");
    assert!(!message.contains('#'), "conflict comments kept: {message}");

    // Abort.
    let f = diverged(true);
    let before = f.head();
    merge::merge(&g, f.path(), "feature", MergeMode::NoFastForward).unwrap();
    let out = merge::resume(&g, f.path(), PausedAction::Abort).unwrap();
    assert_eq!(out.status, OpStatus::Aborted);
    assert_eq!(f.head(), before);
    assert_eq!(f.read("a.txt"), "main side\n");
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
}

#[test]
fn squash_merge_stages_without_committing() {
    let f = diverged(false);
    let g = git();
    let before = f.head();
    let out = merge::merge(&g, f.path(), "feature", MergeMode::Squash).unwrap();
    assert_eq!(out.status, OpStatus::Staged);
    assert_eq!(f.head(), before);
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]).trim(), "b.txt");
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
}

#[test]
fn rebase_replays_the_branch_and_pauses_on_conflicts() {
    let g = git();
    let f = diverged(false);
    f.git(&["checkout", "-q", "feature"]);
    let out = merge::rebase(&g, f.path(), "main").unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(out.branch.as_deref(), Some("feature"));
    assert_eq!(
        f.git(&["rev-parse", "HEAD~1"]).trim(),
        f.git(&["rev-parse", "main"]).trim()
    );
    let mut j = Journal::default();
    j.record(Entry::BranchMoved {
        label: out.label,
        branch: "feature".into(),
        before: out.before,
        after: out.after,
    });
    assert_eq!(j.state().undo.unwrap().detail, "rebase feature onto main");

    let f = diverged(true);
    f.git(&["checkout", "-q", "feature"]);
    let before = f.head();
    let out = merge::rebase(&g, f.path(), "main").unwrap();
    assert_eq!(out.status, OpStatus::Paused);
    let state = merge::paused(&g, f.path()).unwrap().unwrap();
    match state.op {
        PausedOp::Rebase {
            branch,
            step,
            total,
            stopped_at,
        } => {
            assert_eq!(branch.as_deref(), Some("feature"));
            assert_eq!((step, total), (2, 2));
            assert!(stopped_at.is_some());
        }
        other => panic!("expected a rebase, got {other:?}"),
    }
    assert!(state.can_skip);
    assert_eq!(state.conflicts, vec!["a.txt".to_string()]);

    // Skipping the conflicting commit finishes the rebase without it.
    let out = merge::resume(&g, f.path(), PausedAction::Skip).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(out.before, before);
    assert_eq!(f.read("a.txt"), "main side\n");
    assert_eq!(f.read("b.txt"), "feature\n");
}

#[test]
fn rebase_keeps_uncommitted_changes() {
    let f = diverged(false);
    let g = git();
    f.git(&["checkout", "-q", "feature"]);
    f.write("b.txt", "work in progress\n");
    merge::rebase(&g, f.path(), "main").unwrap();
    assert_eq!(f.read("b.txt"), "work in progress\n");
}

#[test]
fn cherry_picks_several_commits_oldest_first() {
    let f = Fixture::new();
    let g = git();
    f.commit("a.txt", "base\n", "Base");
    f.git(&["checkout", "-q", "-b", "topic"]);
    let one = f.commit("a.txt", "base\none\n", "One");
    let two = f.commit("a.txt", "base\none\ntwo\n", "Two");
    f.git(&["checkout", "-q", "main"]);
    // Given newest first: still applied in history order.
    let out = merge::cherry_pick(&g, f.path(), &[two, one]).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(out.label, "cherry-pick 2 commits onto");
    assert_eq!(f.read("a.txt"), "base\none\ntwo\n");
    assert_eq!(
        f.git(&["log", "--format=%s", "-2"])
            .lines()
            .collect::<Vec<_>>(),
        vec!["Two", "One"]
    );
}

#[test]
fn cherry_pick_of_a_change_already_there_does_not_stop() {
    let f = Fixture::new();
    let g = git();
    f.commit("a.txt", "base\n", "Base");
    f.git(&["checkout", "-q", "-b", "topic"]);
    let same = f.commit("a.txt", "base\nfix\n", "Fix on topic");
    let other = f.commit("b.txt", "b\n", "Add b");
    f.git(&["checkout", "-q", "main"]);
    f.commit("a.txt", "base\nfix\n", "Same fix on main");
    let before = f.head();

    // Alone: nothing to do, and no pause left behind.
    let out = merge::cherry_pick(&g, f.path(), std::slice::from_ref(&same)).unwrap();
    assert_eq!(out.status, OpStatus::UpToDate);
    assert_eq!(f.head(), before);
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
    assert_eq!(
        backups(&f, "cherry-pick"),
        0,
        "no restore point for nothing"
    );

    // With another commit: the empty one is dropped, the other applied.
    let out = merge::cherry_pick(&g, f.path(), &[same, other]).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(
        f.git(&["log", "--format=%s", "-2"]).trim(),
        "Add b\nSame fix on main"
    );
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
    assert_eq!(
        backups(&f, "cherry-pick"),
        1,
        "a restore point for the real pick"
    );
}

#[test]
fn conflicting_cherry_pick_can_be_aborted() {
    let f = diverged(true);
    let g = git();
    let before = f.head();
    let pick = f.git(&["rev-parse", "feature"]).trim().to_string();
    let out = merge::cherry_pick(&g, f.path(), std::slice::from_ref(&pick)).unwrap();
    assert_eq!(out.status, OpStatus::Paused);
    assert_eq!(
        merge::paused(&g, f.path()).unwrap().unwrap().op,
        PausedOp::CherryPick { sha: pick }
    );
    merge::resume(&g, f.path(), PausedAction::Abort).unwrap();
    assert_eq!(f.head(), before);
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
}

#[test]
fn cherry_picks_one_file_of_a_commit() {
    let f = Fixture::new();
    let g = git();
    f.commit("a.txt", "a\n", "Base");
    f.git(&["checkout", "-q", "-b", "topic"]);
    f.write("a.txt", "a changed\n");
    f.write("b.txt", "b\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "Two files"]);
    let sha = f.head();
    f.git(&["checkout", "-q", "main"]);
    let before = f.head();
    let conflicts = merge::cherry_pick_file(&g, f.path(), &sha, "b.txt").unwrap();
    assert!(conflicts.is_empty());
    assert_eq!(f.head(), before, "nothing is committed");
    assert_eq!(f.read("b.txt"), "b\n");
    assert_eq!(f.read("a.txt"), "a\n", "the other file is untouched");
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]).trim(), "b.txt");

    let err = merge::cherry_pick_file(&g, f.path(), &sha, "missing.txt").unwrap_err();
    assert_eq!(err.code(), "invalid_input");
}

#[test]
fn reverts_a_commit_and_a_merge_with_a_chosen_parent() {
    let g = git();
    let f = Fixture::new();
    f.commit("a.txt", "1\n", "One");
    let two = f.commit("a.txt", "2\n", "Two");
    let out = merge::revert(&g, f.path(), &two, None).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(f.read("a.txt"), "1\n");

    let f = diverged(false);
    merge::merge(&g, f.path(), "feature", MergeMode::NoFastForward).unwrap();
    let m = f.head();
    let err = merge::revert(&g, f.path(), &m, None).unwrap_err();
    assert_eq!(err.code(), "invalid_input", "a merge needs a parent: {err}");
    let err = merge::revert(&g, f.path(), &m, Some(3)).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    let out = merge::revert(&g, f.path(), &m, Some(1)).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert!(!f.path().join("b.txt").exists(), "feature's side is undone");
    assert_eq!(f.read("c.txt"), "main\n", "main's side is kept");
}

#[test]
fn nothing_paused_means_nothing_to_resume() {
    let f = diverged(false);
    let g = git();
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
    let err = merge::resume(&g, f.path(), PausedAction::Continue).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
}
