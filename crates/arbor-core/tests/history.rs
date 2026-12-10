//! File and folder history, and blame.

mod common;

use arbor_core::history;
use arbor_core::status::FileStatus;
use common::{git, Fixture};

/// `notes.txt` is created in `docs/`, edited, renamed to `docs/guide.txt`, edited again;
/// another file in `src/` changes in between.
fn renamed() -> Fixture {
    let f = Fixture::new();
    f.commit(
        "docs/notes.txt",
        "one\ntwo\nthree\nfour\nfive\nsix\n",
        "Add notes",
    );
    f.commit("src/main.rs", "fn main() {}\n", "Add main");
    f.commit(
        "docs/notes.txt",
        "one\nTWO\nthree\nfour\nfive\nsix\n",
        "Edit notes",
    );
    f.git(&["mv", "docs/notes.txt", "docs/guide.txt"]);
    f.git(&["commit", "-q", "-m", "Rename notes to guide"]);
    f.commit(
        "docs/guide.txt",
        "one\nTWO\nthree\nfour\nfive\nSIX\n",
        "Edit guide",
    );
    f
}

#[test]
fn file_history_follows_renames() {
    let f = renamed();
    let h = history::history(&git(), f.path(), "docs/guide.txt", false, 0, 100).unwrap();
    let summaries: Vec<&str> = h.iter().map(|e| e.summary.as_str()).collect();
    assert_eq!(
        summaries,
        [
            "Edit guide",
            "Rename notes to guide",
            "Edit notes",
            "Add notes"
        ]
    );
    assert_eq!(h[0].files[0].path, "docs/guide.txt");
    assert_eq!(h[1].files[0].status, FileStatus::Renamed);
    assert_eq!(h[1].files[0].old_path.as_deref(), Some("docs/notes.txt"));
    assert_eq!(h[2].files[0].path, "docs/notes.txt");
    assert_eq!(h[3].files[0].status, FileStatus::Added);
    assert_eq!(h[0].author_name, "Fixture Bot");
    assert!(h[0].author_time > h[3].author_time);
    assert_eq!(h[0].parents, [h[1].sha.clone()]);
}

#[test]
fn history_pages_with_skip_and_limit() {
    let f = renamed();
    let page = history::history(&git(), f.path(), "docs/guide.txt", false, 1, 2).unwrap();
    let summaries: Vec<&str> = page.iter().map(|e| e.summary.as_str()).collect();
    assert_eq!(summaries, ["Rename notes to guide", "Edit notes"]);
}

#[test]
fn folder_history_lists_every_change_under_it() {
    let f = renamed();
    let h = history::history(&git(), f.path(), "docs/", true, 0, 100).unwrap();
    let summaries: Vec<&str> = h.iter().map(|e| e.summary.as_str()).collect();
    assert_eq!(
        summaries,
        [
            "Edit guide",
            "Rename notes to guide",
            "Edit notes",
            "Add notes"
        ]
    );
    let src = history::history(&git(), f.path(), "src", true, 0, 100).unwrap();
    assert_eq!(src.len(), 1);
    assert_eq!(src[0].files[0].path, "src/main.rs");
}

#[test]
fn history_takes_paths_literally_and_rejects_escapes() {
    let f = renamed();
    f.commit("weird[1].txt", "x\n", "Add weird");
    let h = history::history(&git(), f.path(), "weird[1].txt", false, 0, 10).unwrap();
    assert_eq!(h.len(), 1);
    assert!(history::history(&git(), f.path(), "*.txt", false, 0, 10)
        .unwrap()
        .is_empty());
    assert!(history::history(&git(), f.path(), "../x", false, 0, 10).is_err());
    assert!(history::history(&git(), f.path(), "--all", false, 0, 10).is_err());
}

#[test]
fn history_of_an_unborn_branch_is_empty() {
    let f = Fixture::new();
    let h = history::history(&git(), f.path(), "a.txt", false, 0, 10).unwrap();
    assert!(h.is_empty());
}

#[test]
fn blame_names_the_last_change_of_each_line() {
    let f = renamed();
    let b = history::blame(&git(), f.path(), "docs/guide.txt", None).unwrap();
    assert!(!b.binary);
    assert_eq!(b.text, "one\nTWO\nthree\nfour\nfive\nSIX");
    let who: Vec<&str> = b
        .lines
        .iter()
        .map(|&i| b.commits[i as usize].summary.as_str())
        .collect();
    assert_eq!(
        who,
        [
            "Add notes",
            "Edit notes",
            "Add notes",
            "Add notes",
            "Add notes",
            "Edit guide"
        ]
    );
    // Lines older than the rename carry the file's old name.
    let add = b.commits.iter().find(|c| c.summary == "Add notes").unwrap();
    assert_eq!(add.path, "docs/notes.txt");
}

#[test]
fn blame_marks_uncommitted_lines_and_reads_old_revisions() {
    let f = renamed();
    f.write(
        "docs/guide.txt",
        "one\nTWO\nthree\nfour\nfive\nSIX\nseven\n",
    );
    let b = history::blame(&git(), f.path(), "docs/guide.txt", None).unwrap();
    let last = &b.commits[*b.lines.last().unwrap() as usize];
    assert!(last.uncommitted);

    let notes = f.git(&["rev-parse", "HEAD~2"]).trim().to_string();
    let old = history::blame(&git(), f.path(), "docs/notes.txt", Some(&notes)).unwrap();
    assert_eq!(old.text, "one\nTWO\nthree\nfour\nfive\nsix");
    assert!(old.commits.iter().all(|c| !c.uncommitted));
    assert!(history::blame(&git(), f.path(), "docs/notes.txt", Some("--all")).is_err());
}

#[test]
fn blame_skips_binary_files() {
    let f = Fixture::new();
    f.commit("bin.dat", "\0\x01binary", "Add binary");
    let b = history::blame(&git(), f.path(), "bin.dat", None).unwrap();
    assert!(b.binary && b.lines.is_empty());
}
