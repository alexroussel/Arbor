//! Git LFS: setup, tracked patterns and file counts. Skipped when `git lfs` is not installed.

mod common;

use arbor_core::git_exec::{CancelToken, Git};
use arbor_core::lfs;
use common::Fixture;

fn lfs_installed() -> bool {
    let ok = Git::default().command(["lfs", "version"]).run().is_ok();
    if !ok {
        eprintln!("git lfs not installed, skipping");
    }
    ok
}

#[test]
fn install_track_and_count_files() {
    if !lfs_installed() {
        return;
    }
    let f = Fixture::new();
    f.commit("a.txt", "a", "A");
    let g = Git::default();

    let s = lfs::status(&g, f.path()).unwrap();
    assert!(s.version.is_some());
    assert!(!s.ready);
    assert!(s.patterns.is_empty());

    lfs::install(&g, f.path()).unwrap();
    lfs::track(&g, f.path(), "*.bin").unwrap();
    assert!(lfs::track(&g, f.path(), "a\nb").is_err());
    let s = lfs::status(&g, f.path()).unwrap();
    assert!(s.ready);
    assert_eq!(s.patterns.len(), 1);
    assert_eq!(s.patterns[0].pattern, "*.bin");
    assert_eq!(s.patterns[0].source, ".gitattributes");

    f.write("big.bin", "binary content");
    f.git(&["add", ".gitattributes", "big.bin"]);
    f.git(&["commit", "-q", "-m", "Big"]);
    let s = lfs::status(&g, f.path()).unwrap();
    assert_eq!((s.files, s.missing), (1, 0));
    let pointer = f.git(&["cat-file", "-p", "HEAD:big.bin"]);
    assert!(pointer.starts_with("version https://git-lfs"), "{pointer}");

    lfs::untrack(&g, f.path(), "*.bin").unwrap();
    assert!(lfs::status(&g, f.path()).unwrap().patterns.is_empty());
}

#[test]
fn pull_downloads_missing_content() {
    if !lfs_installed() {
        return;
    }
    let origin = Fixture::new();
    let g = Git::default();
    lfs::install(&g, origin.path()).unwrap();
    lfs::track(&g, origin.path(), "*.bin").unwrap();
    origin.write("big.bin", "payload");
    origin.git(&["add", "."]);
    origin.git(&["commit", "-q", "-m", "Big"]);

    let dir = tempfile::tempdir().unwrap();
    let clone = dir.path().join("clone");
    let ok = std::process::Command::new("git")
        .args(["clone", "-q"])
        .arg(origin.path())
        .arg(&clone)
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .status()
        .unwrap()
        .success();
    assert!(ok);
    lfs::install(&g, &clone).unwrap();
    let s = lfs::status(&g, &clone).unwrap();
    assert_eq!((s.files, s.missing), (1, 1));

    lfs::pull(&g, &clone, &CancelToken::new(), |_| {}).unwrap();
    assert_eq!(lfs::status(&g, &clone).unwrap().missing, 0);
    assert_eq!(
        std::fs::read_to_string(clone.join("big.bin")).unwrap(),
        "payload"
    );
}

#[test]
fn status_without_a_head_has_no_files() {
    if !lfs_installed() {
        return;
    }
    let f = Fixture::new();
    let s = lfs::status(&Git::default(), f.path()).unwrap();
    assert_eq!(s.files, 0);
}
