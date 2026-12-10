//! Ignoring files and applying patches.

mod common;

use arbor_core::ignore::{self, IgnoreScope};
use arbor_core::patch;
use arbor_core::status;
use common::{git, Fixture};

fn untracked(f: &Fixture) -> Vec<String> {
    status::status(&git(), f.path())
        .unwrap()
        .unstaged
        .into_iter()
        .filter(|c| c.status == status::FileStatus::Untracked)
        .map(|c| c.path)
        .collect()
}

#[test]
fn ignoring_appends_once_and_hides_the_files() {
    let f = Fixture::new();
    f.commit(".gitignore", "target/", "Ignore target");
    f.write("debug.log", "x");
    f.write("logs/a.log", "x");
    f.write("keep.txt", "x");

    let preview = ignore::matching_untracked(&git(), f.path(), "*.log").unwrap();
    assert_eq!(preview, ["debug.log", "logs/a.log"]);

    assert!(ignore::add_ignore(&git(), f.path(), "*.log", IgnoreScope::Shared).unwrap());
    assert!(!ignore::add_ignore(&git(), f.path(), " *.log ", IgnoreScope::Shared).unwrap());
    assert_eq!(f.read(".gitignore"), "target/\n*.log\n");
    assert_eq!(untracked(&f), ["keep.txt"]);
}

#[test]
fn ignoring_locally_writes_the_exclude_file() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "Add a");
    f.write("secret.env", "x");
    assert!(ignore::add_ignore(&git(), f.path(), "/secret.env", IgnoreScope::Local).unwrap());
    assert!(!f.path().join(".gitignore").exists());
    let exclude = std::fs::read_to_string(f.path().join(".git/info/exclude")).unwrap();
    assert!(exclude.ends_with("/secret.env\n"));
    assert!(untracked(&f).is_empty());
}

#[test]
fn ignoring_rejects_empty_comment_and_multi_line_patterns() {
    let f = Fixture::new();
    for p in ["", "  ", "# note", "a\nb"] {
        assert!(ignore::add_ignore(&git(), f.path(), p, IgnoreScope::Shared).is_err());
    }
}

#[test]
fn a_saved_patch_applies_to_another_branch() {
    let f = Fixture::new();
    f.commit("a.txt", "one\ntwo\nthree\n", "Add a");
    f.git(&["switch", "-q", "-c", "topic"]);
    let sha = f.commit("a.txt", "one\nTWO\nthree\n", "Edit a");
    let bytes = arbor_core::commit::format_patch(&git(), f.path(), &sha).unwrap();
    let file = f.path().join("../edit.patch");
    std::fs::write(&file, bytes).unwrap();
    f.git(&["switch", "-q", "main"]);

    let out = patch::apply_patch(&git(), f.path(), &file).unwrap();
    assert_eq!(out.files, ["a.txt"]);
    assert!(out.conflicts.is_empty());
    assert_eq!(f.read("a.txt"), "one\nTWO\nthree\n");
    assert_eq!(f.head(), f.git(&["rev-parse", "main"]).trim());
}

#[test]
fn a_clashing_patch_leaves_conflicts() {
    let f = Fixture::new();
    f.commit("a.txt", "one\ntwo\nthree\n", "Add a");
    f.git(&["switch", "-q", "-c", "topic"]);
    let sha = f.commit("a.txt", "one\nTWO\nthree\n", "Edit a");
    let file = f.path().join("../edit.patch");
    std::fs::write(
        &file,
        arbor_core::commit::format_patch(&git(), f.path(), &sha).unwrap(),
    )
    .unwrap();
    f.git(&["switch", "-q", "main"]);
    f.commit("a.txt", "one\nzwei\nthree\n", "Other edit");

    let out = patch::apply_patch(&git(), f.path(), &file).unwrap();
    assert_eq!(out.conflicts, ["a.txt"]);
    assert!(f.read("a.txt").contains("<<<<<<<"));
}

#[test]
fn a_file_without_a_patch_is_refused() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "Add a");
    let file = f.path().join("../notes.txt");
    std::fs::write(&file, "just some text\n").unwrap();
    assert!(patch::apply_patch(&git(), f.path(), &file).is_err());
    assert!(patch::apply_patch(&git(), f.path(), &f.path().join("missing.patch")).is_err());
}

#[test]
fn ignoring_refuses_a_linked_ignore_file() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "Add a");
    let outside = f.path().join("../outside.txt");
    std::fs::write(&outside, "keep\n").unwrap();
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&outside, f.path().join(".gitignore")).is_ok();
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_file(&outside, f.path().join(".gitignore")).is_ok();
    if !linked {
        eprintln!("symlinks unavailable here; skipped");
        return;
    }
    assert!(ignore::add_ignore(&git(), f.path(), "*.log", IgnoreScope::Shared).is_err());
    assert_eq!(std::fs::read_to_string(&outside).unwrap(), "keep\n");
}
