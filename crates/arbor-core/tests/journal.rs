//! Undo / redo of every journaled operation.

mod common;

use arbor_core::branch::{self, CheckoutKind};
use arbor_core::diff::{self, LineRef, PartialOp};
use arbor_core::journal::{self, Entry, Head, Journal};
use arbor_core::status::{self, CommitRequest};
use common::{git, Fixture};

fn repo() -> Fixture {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    f
}

fn commit(f: &Fixture, summary: &str, amend: bool) -> Entry {
    let g = git();
    let before = journal::head_sha(&g, f.path());
    let after = status::commit(
        &g,
        f.path(),
        &CommitRequest {
            summary: summary.into(),
            amend,
            ..Default::default()
        },
    )
    .unwrap();
    Entry::Commit {
        summary: summary.into(),
        amend,
        before,
        after,
    }
}

#[test]
fn undo_and_redo_a_commit_keeps_changes_staged() {
    let f = repo();
    let g = git();
    let base = f.head();
    f.write("a.txt", "changed\n");
    status::stage_all(&g, f.path()).unwrap();
    let mut j = Journal::default();
    j.record(commit(&f, "Change a", false));
    let new = f.head();
    assert_eq!(j.state().undo.unwrap().kind, "commit");

    let undone = j.undo(&g, f.path()).unwrap();
    assert_eq!(undone.detail, "Change a");
    assert_eq!(f.head(), base);
    let st = status::status(&g, f.path()).unwrap();
    assert_eq!(st.staged.len(), 1, "committed changes are staged again");
    assert_eq!(j.state().redo.unwrap().kind, "commit");

    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.head(), new);
    assert!(j.state().redo.is_none());
}

#[test]
fn undo_an_amend_restores_the_previous_commit() {
    let f = repo();
    let g = git();
    let original = f.head();
    let mut j = Journal::default();
    j.record(commit(&f, "A, reworded", true));
    assert_ne!(f.head(), original);
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.head(), original);
    assert_eq!(f.git(&["log", "-1", "--format=%s"]).trim(), "A");
}

#[test]
fn undo_the_first_commit_returns_to_an_unborn_branch() {
    let f = Fixture::new();
    let g = git();
    f.write("first.txt", "1\n");
    status::stage_all(&g, f.path()).unwrap();
    let mut j = Journal::default();
    j.record(commit(&f, "First", false));
    j.undo(&g, f.path()).unwrap();
    assert!(journal::head_sha(&g, f.path()).is_none());
    assert_eq!(status::status(&g, f.path()).unwrap().staged.len(), 1);
    j.redo(&g, f.path()).unwrap();
    assert!(journal::head_sha(&g, f.path()).is_some());
}

#[test]
fn undo_refuses_when_the_repository_moved_on() {
    let f = repo();
    let g = git();
    f.write("a.txt", "x\n");
    status::stage_all(&g, f.path()).unwrap();
    let mut j = Journal::default();
    j.record(commit(&f, "Mine", false));
    f.commit("b.txt", "b\n", "Made outside Arbor");
    let head = f.head();
    let err = j.undo(&g, f.path()).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    assert_eq!(f.head(), head, "nothing touched");
    assert!(j.state().undo.is_some(), "entry kept");
}

#[test]
fn undo_checkout_and_branch_operations() {
    let f = repo();
    let g = git();
    let mut j = Journal::default();
    let sha = f.head();

    branch::create_branch(&g, f.path(), "topic", None, false).unwrap();
    j.record(Entry::BranchCreated {
        name: "topic".into(),
        sha: sha.clone(),
    });
    let from = journal::current_head(&g, f.path()).unwrap();
    branch::checkout(&g, f.path(), "topic", CheckoutKind::Local, false).unwrap();
    j.record(Entry::Checkout {
        from,
        to: Head::Branch("topic".into()),
    });

    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.git(&["branch", "--show-current"]).trim(), "main");
    j.undo(&g, f.path()).unwrap();
    assert!(f.git(&["branch", "--list", "topic"]).trim().is_empty());
    j.redo(&g, f.path()).unwrap();
    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.git(&["branch", "--show-current"]).trim(), "topic");

    branch::checkout(&g, f.path(), "main", CheckoutKind::Local, false).unwrap();
    branch::rename_branch(&g, f.path(), "topic", "renamed").unwrap();
    j.record(Entry::BranchRenamed {
        from: "topic".into(),
        to: "renamed".into(),
    });
    j.undo(&g, f.path()).unwrap();
    assert!(!f.git(&["branch", "--list", "topic"]).trim().is_empty());

    branch::delete_branch(&g, f.path(), "topic", true).unwrap();
    j.record(Entry::BranchDeleted {
        name: "topic".into(),
        sha: sha.clone(),
    });
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.git(&["rev-parse", "topic"]).trim(), sha);

    f.git(&["branch", "other"]);
    let deleted = branch::delete_branches(&g, f.path(), &["topic".into(), "other".into()]).unwrap();
    j.record(Entry::BranchesDeleted {
        branches: deleted.into_iter().map(|d| (d.name, d.sha)).collect(),
    });
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.git(&["rev-parse", "topic"]).trim(), sha);
    assert_eq!(f.git(&["rev-parse", "other"]).trim(), sha);
    j.redo(&g, f.path()).unwrap();
    assert!(f
        .git(&["branch", "--list", "topic", "other"])
        .trim()
        .is_empty());
}

#[test]
fn undo_tags_and_stashes() {
    let f = repo();
    let g = git();
    let sha = f.head();
    let mut j = Journal::default();
    branch::create_tag(&g, f.path(), "v1", "HEAD", None).unwrap();
    j.record(Entry::TagCreated {
        name: "v1".into(),
        sha: sha.clone(),
    });
    j.undo(&g, f.path()).unwrap();
    assert!(f.git(&["tag"]).trim().is_empty());
    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.git(&["tag"]).trim(), "v1");

    f.write("a.txt", "wip\n");
    branch::stash_push(&g, f.path(), Some("wip"), true).unwrap();
    let stash = journal::ref_sha(&g, f.path(), "refs/stash").unwrap();
    j.record(Entry::StashCreated { sha: stash.clone() });
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.read("a.txt"), "wip\n", "stash popped back");

    branch::stash_push(&g, f.path(), Some("again"), true).unwrap();
    let stash = journal::ref_sha(&g, f.path(), "refs/stash").unwrap();
    let message = f.git(&["log", "-1", "--format=%gs", "-g", "refs/stash"]);
    branch::stash_drop(&g, f.path(), 0).unwrap();
    j.record(Entry::StashDropped {
        sha: stash.clone(),
        message: message.trim().into(),
    });
    j.undo(&g, f.path()).unwrap();
    assert_eq!(journal::ref_sha(&g, f.path(), "refs/stash").unwrap(), stash);
    j.redo(&g, f.path()).unwrap();
    assert!(journal::ref_sha(&g, f.path(), "refs/stash").is_none());
}

#[test]
fn undo_stash_pop_and_apply() {
    let f = repo();
    let g = git();
    let mut j = Journal::default();
    f.write("a.txt", "wip\n");
    f.write("new.txt", "untracked\n");
    branch::stash_push(&g, f.path(), Some("wip"), true).unwrap();
    let stash = journal::ref_sha(&g, f.path(), "refs/stash").unwrap();
    j.record(Entry::StashCreated { sha: stash.clone() });

    // Pop, then undo: the entry is back and the changes are gone (kept in a restore point).
    j.record(branch::stash_apply(&g, f.path(), 0, true).unwrap());
    assert_eq!(f.read("a.txt"), "wip\n");
    j.undo(&g, f.path()).unwrap();
    assert_eq!(journal::ref_sha(&g, f.path(), "refs/stash").unwrap(), stash);
    assert_eq!(f.read("a.txt"), "a\n");
    assert!(!f.path().join("new.txt").exists());
    assert_eq!(
        f.git(&["log", "-1", "-g", "--format=%gs", "refs/stash"])
            .trim(),
        "On main: wip"
    );
    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.read("new.txt"), "untracked\n");
    assert!(journal::ref_sha(&g, f.path(), "refs/stash").is_none());
    j.undo(&g, f.path()).unwrap();

    // Apply, then undo: the changes are gone, the entry stays.
    j.record(branch::stash_apply(&g, f.path(), 0, false).unwrap());
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.read("a.txt"), "a\n");
    assert_eq!(journal::ref_sha(&g, f.path(), "refs/stash").unwrap(), stash);

    // Edited since: nothing is undone.
    j.record(branch::stash_apply(&g, f.path(), 0, false).unwrap());
    f.write("a.txt", "edited\n");
    let err = j.undo(&g, f.path()).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    assert_eq!(f.read("a.txt"), "edited\n");
}

#[test]
fn undo_discards_restores_work() {
    let f = repo();
    let g = git();
    let mut j = Journal::default();
    f.write("a.txt", "precious\n");
    f.write("new.txt", "untracked\n");
    let paths = vec!["a.txt".to_string(), "new.txt".to_string()];
    let backups = status::discard(&g, f.path(), &paths).unwrap();
    j.record(Entry::Discarded { paths, backups });
    assert_eq!(f.read("a.txt"), "a\n");
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.read("a.txt"), "precious\n");
    assert_eq!(f.read("new.txt"), "untracked\n");
    assert!(j.state().redo.is_none(), "discard is not redoable");

    f.commit("a.txt", "one\ntwo\n", "Two lines");
    f.write("a.txt", "ONE\ntwo\n");
    let picked = [
        LineRef { old: true, line: 1 },
        LineRef {
            old: false,
            line: 1,
        },
    ];
    let backup = diff::apply_lines(&g, f.path(), "a.txt", &picked, PartialOp::Discard)
        .unwrap()
        .expect("restore point");
    let after = journal::file_blob(&g, f.path(), "a.txt").unwrap();
    j.record(Entry::LinesDiscarded {
        path: "a.txt".into(),
        backup,
        after,
    });
    assert_eq!(f.read("a.txt"), "one\ntwo\n");
    f.write("a.txt", "edited since\n");
    assert!(
        j.undo(&g, f.path()).is_err(),
        "later edits are never overwritten"
    );
    f.write("a.txt", "one\ntwo\n");
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.read("a.txt"), "ONE\ntwo\n");
}

#[test]
fn undo_a_branch_move() {
    let f = repo();
    let g = git();
    let before = f.head();
    let after = f.commit("b.txt", "b\n", "B");
    let mut j = Journal::default();
    j.record(Entry::BranchMoved {
        label: "pull".into(),
        branch: "main".into(),
        before: before.clone(),
        after: after.clone(),
    });
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.head(), before);
    assert!(!f.path().join("b.txt").exists());
    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.head(), after);
}

#[test]
fn recording_clears_redo_and_caps_history() {
    let mut j = Journal::default();
    for i in 0..(journal::MAX_ENTRIES + 5) {
        j.record(Entry::BranchCreated {
            name: format!("b{i}"),
            sha: "0".repeat(40),
        });
    }
    let last = j.state().undo.unwrap();
    assert_eq!(last.detail, format!("b{}", journal::MAX_ENTRIES + 4));
}

fn reset_entry(f: &Fixture, target: &str, mode: branch::ResetMode) -> Entry {
    let done = branch::reset(&git(), f.path(), target, mode).unwrap();
    Entry::Reset {
        branch: done.branch,
        mode,
        before: done.before,
        after: done.after,
        backup: done.backup,
    }
}

#[test]
fn reset_modes_preview_and_undo() {
    let f = repo();
    let g = git();
    let base = f.head();
    f.commit("b.txt", "b\n", "B");
    let tip = f.commit("c.txt", "c\n", "C");

    let preview = branch::reset_preview(&g, f.path(), &base).unwrap();
    assert_eq!(preview.branch.as_deref(), Some("main"));
    assert_eq!(
        (preview.leaving, preview.arriving, preview.files),
        (2, 0, 2)
    );
    assert_eq!(preview.dirty, 0);

    // Soft: the two commits' changes stay staged; undo restores the tip exactly.
    let mut j = Journal::default();
    j.record(reset_entry(&f, &base, branch::ResetMode::Soft));
    assert_eq!(f.head(), base);
    assert_eq!(status::status(&g, f.path()).unwrap().staged.len(), 2);
    assert_eq!(j.state().undo.unwrap().kind, "reset");
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.head(), tip);
    assert!(status::status(&g, f.path()).unwrap().staged.is_empty());
    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.head(), base);
    j.undo(&g, f.path()).unwrap();

    // Mixed: the changes stay unstaged.
    j.record(reset_entry(&f, &base, branch::ResetMode::Mixed));
    let st = status::status(&g, f.path()).unwrap();
    assert!(st.staged.is_empty() && st.unstaged.len() == 2);
    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.head(), tip);
    assert!(status::status(&g, f.path()).unwrap().unstaged.is_empty());
}

#[test]
fn hard_reset_keeps_a_restore_point_that_undo_brings_back() {
    let f = repo();
    let g = git();
    let base = f.head();
    let tip = f.commit("b.txt", "b\n", "B");
    f.write("a.txt", "uncommitted\n");
    f.write("new.txt", "untracked\n");
    assert_eq!(branch::reset_preview(&g, f.path(), &base).unwrap().dirty, 1);

    let mut j = Journal::default();
    let entry = reset_entry(&f, &base, branch::ResetMode::Hard);
    let Entry::Reset { backup, .. } = &entry else {
        unreachable!()
    };
    let backup = backup.clone().expect("dirty work is saved");
    assert!(backup.starts_with("refs/arbor/backup/reset-"));
    j.record(entry);
    assert_eq!(f.head(), base);
    assert_eq!(f.read("a.txt"), "a\n");
    assert!(!f.path().join("b.txt").exists());
    assert_eq!(f.read("new.txt"), "untracked\n", "untracked files are kept");

    j.undo(&g, f.path()).unwrap();
    assert_eq!(f.head(), tip);
    assert_eq!(f.read("a.txt"), "uncommitted\n");
    assert!(f.path().join("b.txt").exists());

    // Redo moves the branch again but keeps the restored changes (git reset --keep).
    j.redo(&g, f.path()).unwrap();
    assert_eq!(f.head(), base);
    assert_eq!(
        f.read("a.txt"),
        "uncommitted
"
    );
    // ... and refuses when they touch a file the reset would change.
    j.undo(&g, f.path()).unwrap();
    f.write(
        "b.txt", "edited
",
    );
    assert!(j.redo(&g, f.path()).is_err());
    assert_eq!(f.head(), tip);

    // A clean hard reset needs no restore point; a detached HEAD is refused.
    f.git(&["checkout", "-q", "--", "a.txt", "b.txt"]);
    let clean = branch::reset(&g, f.path(), &base, branch::ResetMode::Hard).unwrap();
    assert!(clean.backup.is_none());
    f.git(&["checkout", "-q", "--detach"]);
    assert!(branch::reset(&g, f.path(), &tip, branch::ResetMode::Soft).is_err());
    assert!(branch::reset_preview(&g, f.path(), &tip)
        .unwrap()
        .branch
        .is_none());
}

#[test]
fn a_commit_a_remote_branch_contains_is_published() {
    let f = repo();
    let g = git();
    f.write("a.txt", "changed\n");
    status::stage_all(&g, f.path()).unwrap();
    let mut j = Journal::default();
    j.record(commit(&f, "Change a", false));
    assert_eq!(j.state_in(&g, f.path()).undo_published, None);

    f.git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    assert_eq!(
        j.state_in(&g, f.path()).undo_published.as_deref(),
        Some("origin/main")
    );
    assert_eq!(j.state().undo_published, None, "state() never runs git");

    j.record(Entry::BranchCreated {
        name: "topic".into(),
        sha: f.head(),
    });
    assert_eq!(
        j.state_in(&g, f.path()).undo_published,
        None,
        "only undoing a commit rewrites history"
    );
}
