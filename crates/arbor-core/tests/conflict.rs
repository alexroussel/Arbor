//! Conflict resolution: reading the versions of a conflicted file and settling it.

mod common;

use arbor_core::conflict::{self, MergeRegion, Side};
use arbor_core::merge::{self, MergeMode, OpStatus};
use common::{git, Fixture};

/// `main` and `feature` edit the middle of `a.txt` differently; `feature` also deletes
/// `gone.txt` that `main` edits, and both change `bin.dat`.
fn conflicted() -> Fixture {
    let f = Fixture::new();
    f.write("a.txt", "one\ntwo\nthree\nfour\nfive\n");
    f.write("gone.txt", "keep me\n");
    f.write("bin.dat", "\0base");
    f.git(&["add", "."]);
    f.git(&["commit", "-q", "-m", "Base"]);
    f.git(&["checkout", "-q", "-b", "feature"]);
    f.write("a.txt", "one\ntwo\nTHREE theirs\nfour\nfive\n");
    f.write("bin.dat", "\0theirs");
    f.git(&["rm", "-q", "gone.txt"]);
    f.git(&["commit", "-qam", "Feature"]);
    f.git(&["checkout", "-q", "main"]);
    f.write("a.txt", "one changed\ntwo\nthree ours\nfour\nfive\n");
    f.write("gone.txt", "edited\n");
    f.write("bin.dat", "\0ours");
    f.git(&["commit", "-qam", "Main"]);
    let out = merge::merge(&git(), f.path(), "feature", MergeMode::Auto).unwrap();
    assert_eq!(out.status, OpStatus::Paused);
    f
}

#[test]
fn reads_regions_of_a_text_conflict() {
    let f = conflicted();
    let c = conflict::conflict_file(&git(), f.path(), "a.txt").unwrap();
    assert!(c.has_base && c.has_ours && c.has_theirs && !c.binary && c.final_newline);
    assert_eq!(
        c.regions,
        vec![
            MergeRegion::Same {
                lines: vec!["one changed".into(), "two".into()]
            },
            MergeRegion::Conflict {
                ours: vec!["three ours".into()],
                base: vec!["three".into()],
                theirs: vec!["THREE theirs".into()],
            },
            MergeRegion::Same {
                lines: vec!["four".into(), "five".into()]
            },
        ]
    );
}

#[test]
fn reports_deleted_sides_and_binary_files() {
    let f = conflicted();
    let g = git();
    let gone = conflict::conflict_file(&g, f.path(), "gone.txt").unwrap();
    assert!(gone.has_ours && !gone.has_theirs && gone.regions.is_empty());
    let bin = conflict::conflict_file(&g, f.path(), "bin.dat").unwrap();
    assert!(bin.binary && bin.regions.is_empty());
    assert!(conflict::conflict_file(&g, f.path(), "../x").is_err());
}

#[test]
fn resolving_writes_and_stages_the_result() {
    let f = conflicted();
    let g = git();
    conflict::resolve(
        &g,
        f.path(),
        "a.txt",
        "one changed\ntwo\nboth\nfour\nfive\n",
    )
    .unwrap();
    assert_eq!(f.read("a.txt"), "one changed\ntwo\nboth\nfour\nfive\n");
    let left = merge::conflicted_files(&g, f.path()).unwrap();
    assert!(!left.contains(&"a.txt".to_string()));
    assert_eq!(left.len(), 2);
}

#[test]
fn taking_a_side_settles_whole_files_and_the_merge_continues() {
    let f = conflicted();
    let g = git();
    conflict::take_side(
        &g,
        f.path(),
        &["bin.dat".into(), "gone.txt".into()],
        Side::Theirs,
    )
    .unwrap();
    assert!(!f.path().join("gone.txt").exists());
    assert_eq!(
        std::fs::read(f.path().join("bin.dat")).unwrap(),
        b"\0theirs"
    );
    conflict::take_side(&g, f.path(), &["a.txt".into()], Side::Ours).unwrap();
    assert_eq!(
        f.read("a.txt"),
        "one changed\ntwo\nthree ours\nfour\nfive\n"
    );
    assert!(merge::conflicted_files(&g, f.path()).unwrap().is_empty());
    let out = merge::resume(&g, f.path(), merge::PausedAction::Continue).unwrap();
    assert_eq!(out.status, OpStatus::Done);
}

#[test]
fn marking_resolved_stages_the_file_as_edited() {
    let f = conflicted();
    let g = git();
    f.write("a.txt", "edited in another tool\n");
    conflict::mark_resolved(&g, f.path(), "a.txt").unwrap();
    assert_eq!(f.git(&["show", ":a.txt"]), "edited in another tool\n");
}

#[test]
fn refuses_files_that_are_not_conflicted() {
    let f = conflicted();
    let g = git();
    f.write(
        "clean.txt",
        "x
",
    );
    assert!(conflict::take_side(&g, f.path(), &["clean.txt".into()], Side::Ours).is_err());
    assert!(conflict::take_side(&g, f.path(), &["*.txt".into()], Side::Theirs).is_err());
    assert!(f.path().join("clean.txt").exists());
    assert!(conflict::resolve(&g, f.path(), "clean.txt", "y").is_err());
    assert!(conflict::mark_resolved(&g, f.path(), "*").is_err());
    assert_eq!(merge::conflicted_files(&g, f.path()).unwrap().len(), 3);
}

#[test]
fn gives_an_external_tool_the_three_versions_and_the_working_file() {
    let f = conflicted();
    let g = git();
    let m = conflict::merge_inputs(&g, f.path(), "a.txt").unwrap();
    assert_eq!(
        m.ours.as_deref(),
        Some(
            &b"one changed
two
three ours
four
five
"[..]
        )
    );
    assert!(m.merged.ends_with("a.txt"));
    // Deleted on our side: nothing on disk for the tool to write.
    let gone = conflict::merge_inputs(&g, f.path(), "gone.txt");
    assert!(gone.is_ok());
    assert!(conflict::merge_inputs(&g, f.path(), "clean.txt").is_err());
}
