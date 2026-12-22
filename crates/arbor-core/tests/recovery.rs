//! Restore points: listing them and bringing their content back without overwriting work.

mod common;

use arbor_core::branch::{self, ResetMode};
use arbor_core::diff::{self, LineRef, PartialOp};
use arbor_core::recovery::{self, RestoreKind};
use arbor_core::status;
use common::{git, Fixture};

fn repo() -> Fixture {
    let f = Fixture::new();
    f.commit("a.txt", "one\ntwo\n", "Add a");
    f.commit("b.txt", "bee\n", "Add b");
    f
}

fn stash_count(f: &Fixture) -> usize {
    f.git(&["stash", "list"]).lines().count()
}

#[test]
fn lists_discards_and_puts_them_back_on_the_stash_list() {
    let f = repo();
    let g = git();
    f.write("a.txt", "one\ntwo\nthree\n");
    f.write("new.txt", "fresh\n");
    status::discard(&g, f.path(), &["a.txt".into(), "new.txt".into()]).unwrap();
    assert!(!f.path().join("new.txt").exists());

    let points = recovery::list(&g, f.path()).unwrap();
    assert_eq!(points.len(), 2);
    assert!(points.iter().all(|p| p.kind == RestoreKind::Discard));
    let tracked = points.iter().find(|p| p.files == ["a.txt"]).unwrap();
    let untracked = points.iter().find(|p| p.files == ["new.txt"]).unwrap();
    assert!(tracked.created_at > 0);
    assert_eq!(tracked.summary, "discard a.txt");
    assert!(tracked.expires_at > tracked.created_at);

    recovery::restore_to_stash(&g, f.path(), &untracked.name).unwrap();
    recovery::restore_to_stash(&g, f.path(), &tracked.name).unwrap();
    assert_eq!(stash_count(&f), 2);
    let top = f.git(&["log", "-1", "-g", "--format=%gs", "refs/stash"]);
    assert_eq!(top.trim(), "Restored: discard a.txt");
    // The restore point stays until it expires or is deleted.
    assert_eq!(recovery::list(&g, f.path()).unwrap().len(), 2);

    f.git(&["stash", "pop", "-q"]);
    f.git(&["stash", "pop", "-q"]);
    assert_eq!(f.read("a.txt"), "one\ntwo\nthree\n");
    assert_eq!(f.read("new.txt"), "fresh\n");
}

#[test]
fn hard_reset_changes_and_dropped_stashes_are_listed_as_changes() {
    let f = repo();
    let g = git();
    f.write("b.txt", "changed\n");
    branch::reset(&g, f.path(), "HEAD~1", ResetMode::Hard).unwrap();
    f.write("a.txt", "stashed\n");
    branch::stash_push(&g, f.path(), Some("keep me"), false).unwrap();
    branch::stash_drop(&g, f.path(), 0).unwrap();

    let points = recovery::list(&g, f.path()).unwrap();
    let kinds: Vec<_> = points.iter().map(|p| p.kind).collect();
    assert!(kinds.contains(&RestoreKind::Reset));
    assert!(kinds.contains(&RestoreKind::Stash));
    let stash = points
        .iter()
        .find(|p| p.kind == RestoreKind::Stash)
        .unwrap();
    assert_eq!(stash.files, ["a.txt"]);
    assert!(stash.summary.ends_with("keep me"));

    recovery::restore_to_stash(&g, f.path(), &stash.name).unwrap();
    let top = f.git(&["log", "-1", "-g", "--format=%gs", "refs/stash"]);
    assert!(top.trim().ends_with("keep me"), "{top}");
}

#[test]
fn a_dropped_stash_keeps_the_name_it_was_given() {
    let f = repo();
    let g = git();
    f.write("a.txt", "stashed\n");
    f.write("new.txt", "untracked\n");
    branch::stash_push(&g, f.path(), Some("first name"), true).unwrap();
    branch::stash_rename(&g, f.path(), 0, "second name").unwrap();
    let name = branch::stash_drop(&g, f.path(), 0).unwrap();

    let points = recovery::list(&g, f.path()).unwrap();
    let dropped = points.iter().find(|p| p.name == name).unwrap();
    assert_eq!(dropped.summary, "On main: second name");
    assert_eq!(dropped.files, ["a.txt", "new.txt"]);

    recovery::restore_to_stash(&g, f.path(), &name).unwrap();
    let top = f.git(&["log", "-1", "-g", "--format=%gs", "refs/stash"]);
    assert_eq!(top.trim(), "On main: second name");
    f.git(&["stash", "pop", "-q"]);
    assert_eq!(f.read("a.txt"), "stashed\n");
    assert_eq!(f.read("new.txt"), "untracked\n");
}

#[test]
fn deleted_branch_comes_back_as_a_new_branch_only() {
    let f = repo();
    let g = git();
    f.git(&["branch", "feature/x"]);
    let tip = f.head();
    branch::delete_branch(&g, f.path(), "feature/x", true).unwrap();

    let points = recovery::list(&g, f.path()).unwrap();
    let point = &points[0];
    assert_eq!(point.kind, RestoreKind::Branch);
    assert_eq!(point.label, "feature-x");
    assert_eq!(point.summary, "Add b");
    assert!(point.files.is_empty());

    // Changes-only and taken names are refused.
    assert!(recovery::restore_to_stash(&g, f.path(), &point.name).is_err());
    assert!(recovery::restore_branch(&g, f.path(), &point.name, "main").is_err());
    assert_eq!(f.head(), tip);

    recovery::restore_branch(&g, f.path(), &point.name, "feature/x").unwrap();
    let sha = f.git(&["rev-parse", "refs/heads/feature/x"]);
    assert_eq!(sha.trim(), tip);
}

#[test]
fn discarded_lines_give_back_the_file_content() {
    let f = repo();
    let g = git();
    f.write("a.txt", "one\ntwo\nthree\n");
    let picked = [LineRef {
        old: false,
        line: 3,
    }];
    diff::apply_lines(&g, f.path(), "a.txt", &picked, PartialOp::Discard).unwrap();
    assert_eq!(f.read("a.txt"), "one\ntwo\n");

    let points = recovery::list(&g, f.path()).unwrap();
    assert_eq!(points[0].kind, RestoreKind::Lines);
    assert_eq!(points[0].summary, "");
    let text = recovery::content(&g, f.path(), &points[0].name).unwrap();
    assert_eq!(text, "one\ntwo\nthree\n");
    assert!(recovery::restore_branch(&g, f.path(), &points[0].name, "x").is_err());
}

#[test]
fn operation_points_become_branches_and_can_be_deleted() {
    let f = repo();
    let g = git();
    let head = f.head();
    f.git(&["update-ref", "refs/arbor/backup/merge-1700000500", &head]);
    let points = recovery::list(&g, f.path()).unwrap();
    assert_eq!(points[0].kind, RestoreKind::Operation);
    assert_eq!(points[0].label, "merge");
    assert_eq!(points[0].created_at, 1_700_000_500);

    recovery::restore_branch(&g, f.path(), &points[0].name, "before-merge").unwrap();
    recovery::delete(&g, f.path(), &points[0].name).unwrap();
    assert!(recovery::list(&g, f.path()).unwrap().is_empty());
}

#[test]
fn refuses_refs_outside_restore_points() {
    let f = repo();
    let g = git();
    for bad in [
        "refs/heads/main",
        "refs/arbor/backup/",
        "refs/arbor/backup/../../heads/main",
        "refs/arbor/backup/missing-1",
    ] {
        assert!(recovery::delete(&g, f.path(), bad).is_err(), "{bad}");
    }
    assert!(!f
        .git(&["rev-parse", "--verify", "refs/heads/main"])
        .is_empty());
}
