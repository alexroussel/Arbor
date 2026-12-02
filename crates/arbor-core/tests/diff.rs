//! File diffs and hunk / line staging against real repositories.

mod common;

use arbor_core::diff::{self, DiffTarget, LineRef, PartialOp};
use arbor_core::status;
use common::{git, Fixture};

/// 20 lines `l01`..`l20`: changes at lines 2 and 19 land in separate hunks.
const BASE: &str = "l01\nl02\nl03\nl04\nl05\nl06\nl07\nl08\nl09\nl10\n\
                    l11\nl12\nl13\nl14\nl15\nl16\nl17\nl18\nl19\nl20\n";

fn repo() -> Fixture {
    let f = Fixture::new();
    f.commit("f.txt", BASE, "Base");
    f
}

fn added(line: u32) -> LineRef {
    LineRef { old: false, line }
}

fn removed(line: u32) -> LineRef {
    LineRef { old: true, line }
}

fn two_changes() -> String {
    BASE.replace("l02", "L02").replace("l19", "L19")
}

#[test]
fn unstaged_diff_has_contents_and_hunks() {
    let f = repo();
    f.write("f.txt", &two_changes());
    let d = diff::file_diff(&git(), f.path(), &DiffTarget::Unstaged, "f.txt", None).unwrap();
    assert_eq!(d.old_text, BASE);
    assert!(d.new_text.contains("L02"));
    assert!(!d.binary);
    assert_eq!(d.hunks.len(), 2);
    assert!(d.hunks[0].lines.contains(&"-l02".to_string()));
    assert!(d.hunks[0].lines.contains(&"+L02".to_string()));
}

#[test]
fn stage_a_single_line() {
    let f = repo();
    f.write("f.txt", &two_changes());
    let picked = [removed(2), added(2)];
    diff::apply_lines(&git(), f.path(), "f.txt", &picked, PartialOp::Stage).unwrap();
    assert_eq!(f.git(&["show", ":f.txt"]), BASE.replace("l02", "L02"));
    assert!(f.read("f.txt").contains("L19"), "working tree untouched");
    let st = status::status(&git(), f.path()).unwrap();
    assert_eq!(st.staged.len(), 1);
    assert_eq!(st.unstaged.len(), 1);
}

#[test]
fn stage_only_an_addition_inside_a_mixed_hunk() {
    let f = repo();
    f.write(
        "f.txt",
        &BASE.replace("l03\n", "l03\nextra\n").replace("l04", "L04"),
    );
    let d = diff::file_diff(&git(), f.path(), &DiffTarget::Unstaged, "f.txt", None).unwrap();
    assert_eq!(d.hunks.len(), 1);
    let extra = d.new_text.lines().position(|l| l == "extra").unwrap() as u32 + 1;
    diff::apply_lines(&git(), f.path(), "f.txt", &[added(extra)], PartialOp::Stage).unwrap();
    let index = f.git(&["show", ":f.txt"]);
    assert!(index.contains("extra\n"));
    assert!(
        index.contains("l04\n") && !index.contains("L04"),
        "modification not staged"
    );
    assert_eq!(index.lines().count(), 21);
}

#[test]
fn unstage_a_single_line() {
    let f = repo();
    f.write("f.txt", &two_changes());
    status::stage_all(&git(), f.path()).unwrap();
    let picked = [removed(19), added(19)];
    diff::apply_lines(&git(), f.path(), "f.txt", &picked, PartialOp::Unstage).unwrap();
    assert_eq!(f.git(&["show", ":f.txt"]), BASE.replace("l02", "L02"));
    assert!(f.read("f.txt").contains("L19"));
}

#[test]
fn discard_a_single_line_keeps_a_restore_point() {
    let f = repo();
    let edited = two_changes();
    f.write("f.txt", &edited);
    let picked = [removed(2), added(2)];
    diff::apply_lines(&git(), f.path(), "f.txt", &picked, PartialOp::Discard).unwrap();
    assert_eq!(f.read("f.txt"), BASE.replace("l19", "L19"));
    let backups = f.git(&["for-each-ref", "--format=%(refname)", "refs/arbor/backup/"]);
    let name = backups.lines().next().expect("restore point");
    assert_eq!(f.git(&["cat-file", "-p", name]), edited);
}

#[test]
fn stage_part_of_an_untracked_file() {
    let f = repo();
    f.write("new.txt", "a\nb\nc\n");
    let picked = [added(1), added(2)];
    diff::apply_lines(&git(), f.path(), "new.txt", &picked, PartialOp::Stage).unwrap();
    assert_eq!(f.git(&["show", ":new.txt"]), "a\nb\n");
}

#[test]
fn whole_hunk_staging_across_two_hunks() {
    let f = repo();
    f.write(
        "f.txt",
        &BASE.replace("l01\n", "l00\nl01\n").replace("l20", "L20"),
    );
    let d = diff::file_diff(&git(), f.path(), &DiffTarget::Unstaged, "f.txt", None).unwrap();
    assert_eq!(d.hunks.len(), 2);
    // Stage the second hunk only: the first one shifts new-side line numbers by one.
    let picked = [removed(20), added(21)];
    diff::apply_lines(&git(), f.path(), "f.txt", &picked, PartialOp::Stage).unwrap();
    assert_eq!(f.git(&["show", ":f.txt"]), BASE.replace("l20", "L20"));
}

#[test]
fn commit_diff_against_parent() {
    let f = repo();
    let sha = f.commit("f.txt", &BASE.replace("l05", "L05"), "Shout l05");
    let target = DiffTarget::Commit { sha };
    let d = diff::file_diff(&git(), f.path(), &target, "f.txt", None).unwrap();
    assert_eq!(d.old_text, BASE);
    assert_eq!(d.hunks.len(), 1);
    let root = f
        .git(&["rev-list", "--max-parents=0", "HEAD"])
        .trim()
        .to_string();
    let target = DiffTarget::Commit { sha: root };
    let r = diff::file_diff(&git(), f.path(), &target, "f.txt", None).unwrap();
    assert_eq!(r.old_text, "");
    assert_eq!(r.hunks[0].new_lines, 20);
}

#[test]
fn binary_files_are_flagged() {
    let f = repo();
    f.write("img.bin", "\u{0}\u{1}PNG");
    status::stage_all(&git(), f.path()).unwrap();
    let d = diff::file_diff(&git(), f.path(), &DiffTarget::Staged, "img.bin", None).unwrap();
    assert!(d.binary);
    assert!(d.hunks.is_empty());
    assert_eq!(d.new_size, 5);
}

#[test]
fn saves_files_only_inside_the_repository() {
    let f = repo();
    diff::save_worktree_file(
        f.path(),
        "f.txt",
        "edited
",
    )
    .unwrap();
    assert_eq!(
        f.read("f.txt"),
        "edited
"
    );
    assert!(diff::save_worktree_file(f.path(), "../outside.txt", "x").is_err());
    assert!(diff::save_worktree_file(f.path(), "missing.txt", "x").is_err());
}

#[cfg(unix)]
#[test]
fn refuses_to_write_through_symlinks() {
    let f = repo();
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("secret.txt");
    std::fs::write(
        &target, "keep
",
    )
    .unwrap();
    std::os::unix::fs::symlink(&target, f.path().join("link.txt")).unwrap();
    std::os::unix::fs::symlink(outside.path(), f.path().join("dir")).unwrap();
    assert!(diff::save_worktree_file(f.path(), "link.txt", "pwned").is_err());
    assert!(diff::save_worktree_file(f.path(), "dir/secret.txt", "pwned").is_err());
    assert_eq!(
        std::fs::read_to_string(&target).unwrap(),
        "keep
"
    );
}

#[test]
fn range_combines_commits() {
    let f = Fixture::new();
    let first = f.commit("a.txt", "a1\n", "A");
    f.commit("b.txt", "b1\n", "B");
    let last = f.commit("a.txt", "a2\n", "C");

    // Root to last: everything is added; a.txt shows its final content only.
    let files = arbor_core::commit::range_files(&git(), f.path(), &first, &last).unwrap();
    let mut paths: Vec<(&str, String)> = files
        .iter()
        .map(|x| (x.path.as_str(), format!("{:?}", x.status)))
        .collect();
    paths.sort();
    assert_eq!(
        paths,
        [
            ("a.txt", "Added".to_string()),
            ("b.txt", "Added".to_string())
        ]
    );
    let d = diff::file_diff(
        &git(),
        f.path(),
        &DiffTarget::Range {
            from: first.clone(),
            to: last.clone(),
        },
        "a.txt",
        None,
    )
    .unwrap();
    assert_eq!(d.old_text, "");
    assert_eq!(d.new_text, "a2\n");

    // From the second commit: a.txt is modified (a1 -> a2), b.txt added.
    let second = f.git(&["rev-parse", "HEAD~1"]).trim().to_string();
    let files = arbor_core::commit::range_files(&git(), f.path(), &second, &last).unwrap();
    assert_eq!(files.len(), 2);
    let d = diff::file_diff(
        &git(),
        f.path(),
        &DiffTarget::Range {
            from: second,
            to: last,
        },
        "a.txt",
        None,
    )
    .unwrap();
    assert_eq!((d.old_text.as_str(), d.new_text.as_str()), ("a1\n", "a2\n"));
    assert_eq!(d.hunks.len(), 1);

    assert!(arbor_core::commit::range_files(&git(), f.path(), "--evil", "HEAD").is_err());
}

#[test]
fn compares_two_commits_directly() {
    let f = Fixture::new();
    let first = f.commit("a.txt", "a1\n", "A");
    f.commit("b.txt", "b1\n", "B");
    let last = f.commit("a.txt", "a2\n", "C");

    // Unlike a range, the older commit itself is the base: only what changed after it.
    let files = arbor_core::commit::compare_files(&git(), f.path(), &first, &last).unwrap();
    let mut paths: Vec<(&str, String)> = files
        .iter()
        .map(|x| (x.path.as_str(), format!("{:?}", x.status)))
        .collect();
    paths.sort();
    assert_eq!(
        paths,
        [
            ("a.txt", "Modified".to_string()),
            ("b.txt", "Added".to_string())
        ]
    );
    let d = diff::file_diff(
        &git(),
        f.path(),
        &DiffTarget::Compare {
            from: first,
            to: last,
        },
        "a.txt",
        None,
    )
    .unwrap();
    assert_eq!((d.old_text.as_str(), d.new_text.as_str()), ("a1\n", "a2\n"));
}

/// A tiny PNG-like payload: the PNG signature holds bytes that are not valid UTF-8.
const PNG_A: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff, 0xfe, 1,
];
const PNG_B: &[u8] = &[
    0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xc3, 0x28, 2,
];

#[test]
fn image_sides_are_byte_exact() {
    let f = repo();
    let g = git();
    std::fs::write(f.path().join("logo.png"), PNG_A).unwrap();
    f.git(&["add", "logo.png"]);
    f.git(&["commit", "-q", "-m", "Logo"]);
    let first = f.head();
    std::fs::write(f.path().join("logo.png"), PNG_B).unwrap();

    let unstaged =
        diff::file_images(&g, f.path(), &DiffTarget::Unstaged, "logo.png", None).unwrap();
    assert_eq!(unstaged.mime, "image/png");
    assert_eq!(unstaged.old.as_deref(), Some(PNG_A));
    assert_eq!(unstaged.new.as_deref(), Some(PNG_B));

    let added = diff::file_images(
        &g,
        f.path(),
        &DiffTarget::Commit { sha: first.clone() },
        "logo.png",
        None,
    )
    .unwrap();
    assert_eq!(added.old, None, "added in that commit");
    assert_eq!(added.new.as_deref(), Some(PNG_A));

    // The binary diff reports the true sizes, not those of a lossy text decoding.
    let d = diff::file_diff(&g, f.path(), &DiffTarget::Unstaged, "logo.png", None).unwrap();
    assert!(d.binary);
    assert_eq!(
        (d.old_size, d.new_size),
        (PNG_A.len() as u64, PNG_B.len() as u64)
    );

    assert!(diff::file_images(&g, f.path(), &DiffTarget::Unstaged, "f.txt", None).is_err());
    assert_eq!(diff::image_mime("a/B.JPEG"), Some("image/jpeg"));
    assert_eq!(diff::image_mime("Makefile"), None);
}

#[test]
fn file_versions_for_an_external_diff_tool() {
    let f = Fixture::new();
    let first = f.commit("a.txt", "one\n", "A");
    let second = f.commit("a.txt", "two\n", "B");
    f.write("a.txt", "three\n");
    let g = git();

    let v = diff::file_versions(&g, f.path(), &DiffTarget::Unstaged, "a.txt", None).unwrap();
    assert_eq!(v.old.as_deref(), Some(&b"two\n"[..]));
    assert_eq!(v.new.as_deref(), Some(&b"three\n"[..]));
    assert_eq!(v.on_disk, Some(f.path().join("a.txt")));

    let v = diff::file_versions(
        &g,
        f.path(),
        &DiffTarget::Compare {
            from: first,
            to: second,
        },
        "a.txt",
        None,
    )
    .unwrap();
    assert_eq!(v.old.as_deref(), Some(&b"one\n"[..]));
    assert_eq!(v.new.as_deref(), Some(&b"two\n"[..]));
    assert!(v.on_disk.is_none());

    assert!(diff::file_versions(&g, f.path(), &DiffTarget::Staged, "../x", None).is_err());
}

#[test]
fn compare_a_commit_with_the_working_tree() {
    let f = Fixture::new();
    let first = f.commit("a.txt", "one\n", "A");
    f.commit("b.txt", "b\n", "B");
    f.write("a.txt", "changed\n");
    f.git(&["add", "a.txt"]);
    f.write("c.txt", "staged new\n");
    f.git(&["add", "c.txt"]);
    f.write("untracked.txt", "x\n");
    let g = git();

    let files = arbor_core::commit::worktree_files(&g, f.path(), &first).unwrap();
    let mut names: Vec<(&str, status::FileStatus)> =
        files.iter().map(|x| (x.path.as_str(), x.status)).collect();
    names.sort_by_key(|(p, _)| *p);
    assert_eq!(
        names,
        [
            ("a.txt", status::FileStatus::Modified),
            ("b.txt", status::FileStatus::Added),
            ("c.txt", status::FileStatus::Added),
        ]
    );
    let a = files.iter().find(|x| x.path == "a.txt").unwrap();
    assert_eq!((a.additions, a.deletions), (1, 1));

    let target = DiffTarget::Worktree { from: first };
    let d = diff::file_diff(&g, f.path(), &target, "a.txt", None).unwrap();
    assert_eq!(d.hunks.len(), 1);
    let v = diff::file_versions(&g, f.path(), &target, "a.txt", None).unwrap();
    assert_eq!(v.old.as_deref(), Some(&b"one\n"[..]));
    assert_eq!(v.on_disk, Some(f.path().join("a.txt")));

    assert!(arbor_core::commit::worktree_files(&g, f.path(), "--cached").is_err());
}
