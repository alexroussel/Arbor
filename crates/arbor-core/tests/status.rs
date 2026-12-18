//! Status, staging, discard and commit against real repositories.

mod common;

use arbor_core::commit;
use arbor_core::status::{self, CommitRequest, FileStatus};
use common::{git, Fixture};

fn repo_with_history() -> Fixture {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "Add a");
    f.commit("b.txt", "two\n", "Add b");
    f
}

#[test]
fn reports_staged_unstaged_and_untracked() {
    let f = repo_with_history();
    f.write("a.txt", "one\nmore\n");
    f.write("new.txt", "fresh\n");
    f.git(&["add", "a.txt"]);
    f.write("a.txt", "one\nmore\nagain\n");
    f.git(&["rm", "-q", "b.txt"]);
    let st = status::status(&git(), f.path()).unwrap();
    assert_eq!(st.branch.as_deref(), Some("main"));
    assert!(st.head.is_some());
    let staged: Vec<_> = st
        .staged
        .iter()
        .map(|c| (c.path.as_str(), c.status))
        .collect();
    assert_eq!(
        staged,
        [
            ("a.txt", FileStatus::Modified),
            ("b.txt", FileStatus::Deleted)
        ]
    );
    let unstaged: Vec<_> = st
        .unstaged
        .iter()
        .map(|c| (c.path.as_str(), c.status))
        .collect();
    assert_eq!(
        unstaged,
        [
            ("a.txt", FileStatus::Modified),
            ("new.txt", FileStatus::Untracked)
        ]
    );
}

#[test]
fn renames_are_one_entry() {
    let f = repo_with_history();
    f.git(&["mv", "a.txt", "renamed.txt"]);
    let st = status::status(&git(), f.path()).unwrap();
    assert_eq!(st.staged.len(), 1);
    assert_eq!(st.staged[0].status, FileStatus::Renamed);
    assert_eq!(st.staged[0].path, "renamed.txt");
    assert_eq!(st.staged[0].old_path.as_deref(), Some("a.txt"));
}

#[test]
fn stage_and_unstage_round_trip() {
    let f = repo_with_history();
    f.write("a.txt", "changed\n");
    f.write("c.txt", "new\n");
    let g = git();
    status::stage(&g, f.path(), &["a.txt".into()]).unwrap();
    let st = status::status(&g, f.path()).unwrap();
    assert_eq!(st.staged.len(), 1);
    assert_eq!(st.unstaged.len(), 1);
    status::stage_all(&g, f.path()).unwrap();
    assert_eq!(status::status(&g, f.path()).unwrap().staged.len(), 2);
    status::unstage(&g, f.path(), &["c.txt".into()]).unwrap();
    let st = status::status(&g, f.path()).unwrap();
    assert_eq!(st.staged.len(), 1);
    assert_eq!(st.unstaged[0].status, FileStatus::Untracked);
    status::unstage_all(&g, f.path()).unwrap();
    assert!(status::status(&g, f.path()).unwrap().staged.is_empty());
}

#[test]
fn unstage_works_before_the_first_commit() {
    let f = Fixture::new();
    f.write("first.txt", "x\n");
    let g = git();
    status::stage_all(&g, f.path()).unwrap();
    assert_eq!(status::status(&g, f.path()).unwrap().staged.len(), 1);
    status::unstage_all(&g, f.path()).unwrap();
    let st = status::status(&g, f.path()).unwrap();
    assert!(st.staged.is_empty());
    assert!(st.head.is_none());
}

#[test]
fn discard_keeps_staged_work_and_a_restore_point() {
    let f = repo_with_history();
    let g = git();
    f.write("a.txt", "staged\n");
    f.git(&["add", "a.txt"]);
    f.write("a.txt", "staged\nunstaged\n");
    f.write("junk.txt", "untracked\n");
    f.git(&["stash", "list"]); // no user stash yet
    let backups = status::discard(&g, f.path(), &["a.txt".into(), "junk.txt".into()]).unwrap();
    assert_eq!(backups.len(), 2);
    assert!(backups.iter().all(|b| b.starts_with(status::BACKUP_PREFIX)));
    assert_eq!(f.read("a.txt"), "staged\n", "unstaged part discarded");
    assert!(!f.path().join("junk.txt").exists());
    let st = status::status(&g, f.path()).unwrap();
    assert_eq!(st.staged.len(), 1, "staged change kept");
    assert!(st.unstaged.is_empty());
    assert_eq!(
        f.git(&["stash", "list"]).trim(),
        "",
        "user stash list untouched"
    );
    // The restore point holds the discarded content.
    let saved = f.git(&["show", &format!("{}:a.txt", backups[0])]);
    assert_eq!(saved, "staged\nunstaged\n");
    let untracked = f.git(&["show", &format!("{}^3:junk.txt", backups[1])]);
    assert_eq!(untracked, "untracked\n");
}

#[test]
fn prune_removes_only_old_backups() {
    let f = repo_with_history();
    let head = f.head();
    f.git(&["update-ref", "refs/arbor/backup/discard-1000", &head]);
    // An old composer point, named in milliseconds.
    f.git(&[
        "update-ref",
        "refs/arbor/backup/compose-1000000000000",
        &head,
    ]);
    let fresh = format!(
        "refs/arbor/backup/discard-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
    );
    f.git(&["update-ref", &fresh, &head]);
    assert_eq!(status::prune_backups(&git(), f.path()).unwrap(), 2);
    let left = f.git(&["for-each-ref", "--format=%(refname)", "refs/arbor/"]);
    assert_eq!(left.trim(), fresh);
}

#[test]
fn commits_with_description_and_co_authors_then_amends() {
    let f = repo_with_history();
    let g = git();
    f.write("a.txt", "new content\n");
    status::stage_all(&g, f.path()).unwrap();
    let sha = status::commit(
        &g,
        f.path(),
        &CommitRequest {
            summary: "Update a".into(),
            description: Some("Because reasons.".into()),
            co_authors: vec!["Ada Lovegood <ada@example.invalid>".into()],
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(sha, f.head());
    let body = f.git(&["log", "-1", "--format=%B"]);
    assert!(body.starts_with("Update a\n\nBecause reasons.\n\nCo-authored-by: Ada Lovegood"));

    let amended = status::commit(
        &g,
        f.path(),
        &CommitRequest {
            summary: "Update a, reworded".into(),
            amend: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_ne!(amended, sha);
    assert_eq!(f.git(&["rev-list", "--count", "HEAD"]).trim(), "3");
    let backup = f.git(&[
        "for-each-ref",
        "--format=%(objectname)",
        "refs/arbor/backup/",
    ]);
    assert_eq!(backup.trim(), sha, "the amended commit has a restore point");
}

#[test]
fn commit_with_nothing_staged_fails() {
    let f = repo_with_history();
    let err = status::commit(
        &git(),
        f.path(),
        &CommitRequest {
            summary: "Nothing".into(),
            ..Default::default()
        },
    )
    .unwrap_err();
    assert_eq!(err.code(), "git_failed");
}

#[test]
fn commit_details_lists_files_with_stats() {
    let f = repo_with_history();
    f.write("a.txt", "one\nadded line\n");
    f.git(&["mv", "b.txt", "moved.txt"]);
    f.write("bin.dat", "\u{0}\u{1}\u{2}");
    status::stage_all(&git(), f.path()).unwrap();
    let sha = status::commit(
        &git(),
        f.path(),
        &CommitRequest {
            summary: "Mixed changes".into(),
            description: Some("Body text".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let d = commit::details(&git(), f.path(), &sha).unwrap();
    assert_eq!(d.sha, sha);
    assert_eq!(d.parents.len(), 1);
    assert_eq!(d.message, "Mixed changes\n\nBody text");
    assert_eq!(d.author_name, "Fixture Bot");
    let a = d.files.iter().find(|x| x.path == "a.txt").unwrap();
    assert_eq!(
        (a.additions, a.deletions, a.status),
        (1, 0, FileStatus::Modified)
    );
    let moved = d.files.iter().find(|x| x.path == "moved.txt").unwrap();
    assert_eq!(moved.status, FileStatus::Renamed);
    assert_eq!(moved.old_path.as_deref(), Some("b.txt"));
    let bin = d.files.iter().find(|x| x.path == "bin.dat").unwrap();
    assert!(bin.binary);
    assert_eq!(bin.status, FileStatus::Added);

    let root = f.git(&["rev-list", "--max-parents=0", "HEAD"]);
    let r = commit::details(&git(), f.path(), root.trim()).unwrap();
    assert!(r.parents.is_empty());
    assert_eq!(r.files.len(), 1);
    assert!(commit::details(&git(), f.path(), "--evil").is_err());
}

#[test]
fn paths_are_literal_not_globs() {
    let f = repo_with_history();
    f.write("[ab].txt", "tricky name\n");
    f.write("a.txt", "changed\n");
    status::stage(&git(), f.path(), &["[ab].txt".into()]).unwrap();
    let st = status::status(&git(), f.path()).unwrap();
    let staged: Vec<_> = st.staged.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(staged, ["[ab].txt"], "a.txt must not match the glob");
}

#[test]
fn commit_stats_for_a_batch_of_commits() {
    let f = repo_with_history();
    f.commit("a.txt", "one\ntwo\nthree\n", "Grow a");
    f.git(&["checkout", "-q", "-b", "side", "HEAD~1"]);
    f.commit("c.txt", "c\n", "Add c");
    f.git(&["checkout", "-q", "main"]);
    f.git(&["merge", "-q", "--no-ff", "-m", "Merge side", "side"]);
    let merge = f.head();
    let grow = f.git(&["rev-parse", "HEAD^1"]).trim().to_string();
    let root = f
        .git(&["rev-list", "--max-parents=0", "HEAD"])
        .trim()
        .to_string();
    let missing = "0123456789abcdef0123456789abcdef01234567".to_string();

    let shas = vec![merge.clone(), grow.clone(), root.clone(), missing];
    let stats = commit::stats(&git(), f.path(), &shas).unwrap();
    let get = |sha: &str| stats.iter().find(|s| s.sha == sha).unwrap();
    assert_eq!(stats.len(), 3, "an unknown commit is skipped");
    assert_eq!(
        (get(&grow).files, get(&grow).additions, get(&grow).deletions),
        (1, 2, 0)
    );
    // A merge counts what it brings into its first parent: the side branch's file.
    assert_eq!((get(&merge).files, get(&merge).additions), (1, 1));
    assert_eq!(
        (get(&root).files, get(&root).additions),
        (1, 1),
        "root against empty"
    );

    assert!(commit::stats(&git(), f.path(), &[]).unwrap().is_empty());
    assert!(commit::stats(&git(), f.path(), &["--evil".to_string()]).is_err());
}

#[test]
fn authors_are_grouped_by_email_most_active_first() {
    let f = Fixture::new();
    assert!(
        commit::authors(&git(), f.path()).unwrap().is_empty(),
        "no commit yet"
    );
    f.commit("a.txt", "1\n", "One"); // Fixture Bot
    let as_ada = |file: &str, name: &str, email: &str| {
        f.write(file, file);
        f.git(&["add", "-A"]);
        f.git(&[
            "-c",
            &format!("user.name={name}"),
            "-c",
            &format!("user.email={email}"),
            "commit",
            "-q",
            "-m",
            file,
        ]);
    };
    as_ada("b.txt", "Ada", "ada@example.invalid");
    as_ada("c.txt", "Ada Lovelace", "ADA@example.invalid");
    as_ada("d.txt", "Ada Lovelace", "ada@example.invalid");
    let authors = commit::authors(&git(), f.path()).unwrap();
    assert_eq!(authors.len(), 2, "one entry per email, case-insensitive");
    assert_eq!(authors[0].name, "Ada Lovelace", "the most used name wins");
    assert_eq!(authors[0].commits, 3);
    assert_eq!(authors[1].name, "Fixture Bot");
}

#[test]
fn format_patch_of_a_commit_applies_elsewhere() {
    let f = Fixture::new();
    let root = f.commit("a.txt", "one\n", "Root");
    let second = f.commit("a.txt", "two\n", "Change a");
    let g = git();

    let patch = String::from_utf8(commit::format_patch(&g, f.path(), &second).unwrap()).unwrap();
    assert!(patch.contains("Subject: [PATCH] Change a"));
    assert!(patch.contains("-one\n+two"));
    // A root commit gives its whole content.
    let first = String::from_utf8(commit::format_patch(&g, f.path(), &root).unwrap()).unwrap();
    assert!(first.contains("+one"));

    // The patch applies with `git am` on the parent.
    f.git(&["checkout", "-q", "--detach", &root]);
    let file = f.path().join("change.patch");
    std::fs::write(&file, &patch).unwrap();
    f.git(&["am", "-q", &file.to_string_lossy()]);
    assert_eq!(f.read("a.txt"), "two\n");

    assert!(commit::format_patch(&g, f.path(), "--all").is_err());
}
