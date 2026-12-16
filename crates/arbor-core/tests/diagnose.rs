mod common;

use std::path::Path;

use arbor_core::diagnose::{self, Problem};
use arbor_core::Error;
use common::{git, Fixture};

/// Runs a git command expected to fail and returns what [`diagnose`] makes of it.
fn diagnosed(dir: &Path, args: &[&str]) -> Option<Problem> {
    diagnosed_with(dir, args, &[])
}

fn diagnosed_with(dir: &Path, args: &[&str], env: &[(&str, &str)]) -> Option<Problem> {
    let mut cmd = git().command(args).cwd(dir);
    for (k, v) in env {
        cmd = cmd.env(k, v);
    }
    match cmd.run() {
        Err(Error::GitFailed { stderr, .. }) => diagnose::diagnose(&stderr),
        other => panic!("git {args:?} should fail, got {other:?}"),
    }
}

fn two_branches() -> Fixture {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "first");
    f.git(&["branch", "other"]);
    f.commit("a.txt", "two\n", "second");
    f
}

#[test]
fn local_changes_a_checkout_would_overwrite() {
    let f = two_branches();
    f.write("a.txt", "mine\n");
    assert_eq!(
        diagnosed(f.path(), &["switch", "other"]),
        Some(Problem::LocalChangesOverwritten {
            files: vec!["a.txt".into()]
        })
    );
}

#[test]
fn untracked_files_a_checkout_would_overwrite() {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "first");
    f.git(&["switch", "-q", "-c", "other"]);
    f.commit("new.txt", "theirs\n", "add new");
    f.git(&["switch", "-q", "main"]);
    f.write("new.txt", "mine\n");
    assert_eq!(
        diagnosed(f.path(), &["switch", "other"]),
        Some(Problem::UntrackedOverwritten {
            files: vec!["new.txt".into()]
        })
    );
}

#[test]
fn a_stale_index_lock_is_recognized_and_removed_once_old() {
    let f = two_branches();
    let lock = f.path().join(".git/index.lock");
    std::fs::write(&lock, "").unwrap();
    f.write("a.txt", "changed\n");
    assert_eq!(
        diagnosed(f.path(), &["add", "a.txt"]),
        Some(Problem::IndexLocked)
    );
    // Fresh: a running git may hold it.
    assert!(matches!(
        diagnose::remove_stale_index_lock(&git(), f.path()),
        Err(Error::InvalidInput(_))
    ));
    assert!(lock.exists());
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(60);
    std::fs::File::options()
        .write(true)
        .open(&lock)
        .unwrap()
        .set_modified(old)
        .unwrap();
    assert!(diagnose::remove_stale_index_lock(&git(), f.path()).unwrap());
    assert!(!lock.exists());
    assert!(!diagnose::remove_stale_index_lock(&git(), f.path()).unwrap());
    f.git(&["add", "a.txt"]);
}

#[test]
fn unresolved_conflicts_block_the_next_operation() {
    let f = two_branches();
    f.git(&["switch", "-q", "other"]);
    f.commit("a.txt", "theirs\n", "conflicting");
    assert!(git()
        .command(["merge", "main"])
        .cwd(f.path())
        .run()
        .is_err());
    assert_eq!(
        diagnosed(f.path(), &["switch", "main"]),
        Some(Problem::UnmergedFiles)
    );
    assert_eq!(
        diagnosed(f.path(), &["commit", "-m", "x"]),
        Some(Problem::UnmergedFiles)
    );
}

#[test]
fn a_commit_without_identity() {
    let tmp = tempfile::tempdir().unwrap();
    let empty = tmp.path().join("empty-config");
    std::fs::write(&empty, "").unwrap();
    let repo = tmp.path().join("repo");
    std::fs::create_dir(&repo).unwrap();
    git().command(["init", "-q"]).cwd(&repo).run().unwrap();
    let env = [
        ("GIT_CONFIG_GLOBAL", empty.to_str().unwrap()),
        ("GIT_CONFIG_NOSYSTEM", "1"),
    ];
    assert_eq!(
        diagnosed_with(
            &repo,
            &[
                "-c",
                "user.useConfigOnly=true",
                "commit",
                "--allow-empty",
                "-m",
                "x"
            ],
            &env
        ),
        Some(Problem::IdentityUnknown)
    );
}

#[test]
fn branch_exists_nothing_to_commit_detached_and_pathspec() {
    let f = two_branches();
    assert_eq!(
        diagnosed(f.path(), &["branch", "other"]),
        Some(Problem::BranchExists {
            branch: "other".into()
        })
    );
    assert_eq!(
        diagnosed(f.path(), &["commit", "-m", "x"]),
        Some(Problem::NothingToCommit)
    );
    assert_eq!(
        diagnosed(f.path(), &["add", "missing.txt"]),
        Some(Problem::PathspecNoMatch {
            pathspec: "missing.txt".into()
        })
    );
    let remote = tempfile::tempdir().unwrap();
    git()
        .command(["init", "-q", "--bare"])
        .cwd(remote.path())
        .run()
        .unwrap();
    f.git(&["remote", "add", "origin", remote.path().to_str().unwrap()]);
    f.git(&["switch", "-q", "--detach"]);
    assert_eq!(
        diagnosed(f.path(), &["push", "origin"]),
        Some(Problem::DetachedHead)
    );
}

#[test]
fn a_remote_that_is_not_a_repository() {
    let f = two_branches();
    let nowhere = f.path().join("nowhere");
    assert_eq!(
        diagnosed(f.path(), &["fetch", nowhere.to_str().unwrap()]),
        Some(Problem::RepositoryNotFound)
    );
}

#[test]
fn messages_from_the_network_ssh_lfs_and_ownership() {
    let cases = [
        (
            "fatal: unable to access 'https://git.example.com/a.git/': Could not resolve host: git.example.com\n",
            Problem::NetworkUnreachable { host: Some("git.example.com".into()) },
        ),
        (
            "ssh: Could not resolve hostname gitlab.internal: Name or service not known\nfatal: Could not read from remote repository.\n",
            Problem::NetworkUnreachable { host: Some("gitlab.internal".into()) },
        ),
        (
            "Host key verification failed.\nfatal: Could not read from remote repository.\n",
            Problem::HostKeyFailed,
        ),
        (
            "remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found\n",
            Problem::RepositoryNotFound,
        ),
        (
            "git-lfs filter-process: git-lfs: command not found\nfatal: the remote end hung up unexpectedly\n",
            Problem::LfsMissing,
        ),
        (
            "fatal: detected dubious ownership in repository at 'D:/shared/repo'\n'D:/shared/repo' is owned by:\n\tBUILTIN/Administrators\n",
            Problem::DubiousOwnership { path: "D:/shared/repo".into() },
        ),
    ];
    for (stderr, expected) in cases {
        assert_eq!(diagnose::diagnose(stderr), Some(expected), "{stderr}");
    }
    assert_eq!(diagnose::diagnose("fatal: something new\n"), None);
}

#[test]
fn a_server_cannot_ask_to_trust_a_folder() {
    let stderr = "remote: fatal: detected dubious ownership in repository at '/home/me/.ssh'\nfatal: the remote end hung up unexpectedly\n";
    assert_ne!(
        diagnose::diagnose(stderr).map(|p| matches!(p, Problem::DubiousOwnership { .. })),
        Some(true)
    );
}

#[test]
fn only_a_folder_git_refuses_is_trusted() {
    let f = two_branches();
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("gitconfig");
    let dir = f.path().to_str().unwrap().replace('\\', "/");
    assert!(matches!(
        diagnose::trust_directory(&git(), Some(&file), &dir),
        Err(Error::InvalidInput(_))
    ));
    assert!(!file.exists());
}

#[test]
fn adding_a_safe_directory_writes_it_once_to_the_given_file() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("gitconfig");
    let dir = tmp.path().to_str().unwrap().replace('\\', "/");
    diagnose::add_safe_directory(&git(), Some(&file), &dir).unwrap();
    diagnose::add_safe_directory(&git(), Some(&file), &dir).unwrap();
    let listed = git()
        .command([
            "config",
            "--file",
            file.to_str().unwrap(),
            "--get-all",
            "safe.directory",
        ])
        .run()
        .unwrap()
        .stdout;
    assert_eq!(listed.trim(), dir);
    assert!(diagnose::trust_directory(&git(), Some(&file), "/no/such/folder/xyz").is_err());
    assert!(diagnose::trust_directory(&git(), Some(&file), "a\nb").is_err());
}
