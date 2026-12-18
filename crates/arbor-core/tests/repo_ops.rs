//! Integration tests against fixture repositories generated in temp dirs with the git CLI.

use std::path::Path;

use arbor_core::git_exec::{CancelToken, Git};
use arbor_core::repo::{self, CloneOptions, InitOptions};
use arbor_core::Error;

fn git() -> Git {
    Git::default()
}

/// Creates a small linear repository with `n` commits.
fn linear_fixture(dir: &Path, n: usize) {
    let g = git();
    g.command(["init", "-b", "main"]).cwd(dir).run().unwrap();
    for i in 0..n {
        std::fs::write(dir.join("file.txt"), format!("line {i}\n")).unwrap();
        g.command(["add", "."]).cwd(dir).run().unwrap();
        g.command([
            "-c",
            "user.name=Fixture Bot",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-m",
            &format!("Commit {i}"),
        ])
        .cwd(dir)
        .run()
        .unwrap();
    }
}

#[test]
fn detects_git_version() {
    let v = git()
        .check_version()
        .expect("git >= 2.40 must be installed for tests");
    assert!(v.major >= 2);
}

#[test]
fn missing_git_is_reported() {
    let err = Git::new("definitely-not-a-git-binary")
        .version()
        .unwrap_err();
    assert!(matches!(err, Error::GitNotFound), "{err:?}");
}

#[test]
fn failed_command_reports_stderr() {
    let dir = tempfile::tempdir().unwrap();
    let err = git().command(["log"]).cwd(dir.path()).run().unwrap_err();
    match err {
        Error::GitFailed { stderr, .. } => assert!(stderr.contains("not a git repository")),
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn init_creates_repo_with_files() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("new-repo");
    let info = repo::init(
        &git(),
        &target,
        &InitOptions {
            initial_branch: Some("trunk".into()),
            gitignore: Some("node_modules/\n".into()),
            license: Some("MIT".into()),
        },
    )
    .unwrap();
    assert_eq!(info.name, "new-repo");
    assert_eq!(info.head_branch.as_deref(), Some("trunk"));
    assert!(target.join(".gitignore").exists());
    assert!(target.join("LICENSE").exists());

    // Second init on the same folder is refused.
    assert!(repo::init(&git(), &target, &InitOptions::default()).is_err());
}

#[test]
fn discover_walks_up_from_subfolder() {
    let dir = tempfile::tempdir().unwrap();
    linear_fixture(dir.path(), 2);
    let sub = dir.path().join("a/b");
    std::fs::create_dir_all(&sub).unwrap();
    let info = repo::discover(&sub).unwrap();
    assert_eq!(info.path, dunce::canonicalize(dir.path()).unwrap());
    assert_eq!(info.head_branch.as_deref(), Some("main"));
    assert!(!info.is_bare);
}

#[test]
fn discover_rejects_plain_folder() {
    let dir = tempfile::tempdir().unwrap();
    let err = repo::discover(dir.path());
    if let Ok(info) = &err {
        // Host temp dir lives inside a repo: nothing meaningful to assert.
        eprintln!("skipping: temp dir is inside {}", info.path.display());
        return;
    }
    assert!(matches!(err.unwrap_err(), Error::NotARepository(_)));
}

#[test]
fn clone_local_repo_with_progress_and_depth() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("src");
    std::fs::create_dir(&src).unwrap();
    linear_fixture(&src, 3);

    let dest = dir.path().join("dest");
    let url = format!("file://{}", src.to_string_lossy().replace('\\', "/"));
    let mut updates = 0;
    let info = repo::clone(
        &git(),
        &url,
        &dest,
        &CloneOptions { depth: Some(1) },
        &CancelToken::new(),
        |_| updates += 1,
    )
    .unwrap();
    assert_eq!(info.head_branch.as_deref(), Some("main"));
    assert!(updates > 0, "expected progress lines");
    let count = git()
        .command(["rev-list", "--count", "HEAD"])
        .cwd(&dest)
        .run()
        .unwrap();
    assert_eq!(count.stdout.trim(), "1");
}

#[test]
fn clone_refuses_non_empty_destination() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("x"), "x").unwrap();
    let err = repo::clone(
        &git(),
        "https://example.invalid/repo.git",
        dir.path(),
        &CloneOptions::default(),
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(err, Error::DestinationNotEmpty(_)));
}

#[test]
fn destination_is_free_only_when_missing_or_empty() {
    let dir = tempfile::tempdir().unwrap();
    assert!(repo::destination_is_free(&dir.path().join("missing")));
    assert!(repo::destination_is_free(dir.path()));
    std::fs::write(dir.path().join("x"), "x").unwrap();
    assert!(!repo::destination_is_free(dir.path()));
    assert!(!repo::destination_is_free(&dir.path().join("x")), "a file");
}

#[test]
fn clone_failure_cleans_up() {
    let dir = tempfile::tempdir().unwrap();
    let dest = dir.path().join("nope");
    let err = repo::clone(
        &git(),
        "file:///definitely/not/here.git",
        &dest,
        &CloneOptions::default(),
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(err, Error::GitFailed { .. }), "{err:?}");
    assert!(!dest.exists());
}

#[test]
fn cancelled_command_stops_quickly() {
    let token = CancelToken::new();
    let t = token.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        t.cancel();
    });
    let started = std::time::Instant::now();
    // A shell alias that sleeps; git ships a POSIX shell on every platform.
    let err = git()
        .command(["-c", "alias.nap=!sleep 5", "nap"])
        .run_with(&token, |_| {})
        .unwrap_err();
    assert!(matches!(err, Error::Cancelled), "{err:?}");
    assert!(started.elapsed() < std::time::Duration::from_secs(3));
}

#[test]
fn cancelling_also_stops_what_git_started() {
    let tmp = tempfile::tempdir().unwrap();
    let marker = tmp.path().join("late");
    let token = CancelToken::new();
    let t = token.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        t.cancel();
    });
    // The alias runs in a shell that git starts: killing git alone would let it finish.
    let err = git()
        .command(["-c", "alias.late=!sleep 1 && echo late > late", "late"])
        .cwd(tmp.path())
        .run_with(&token, |_| {})
        .unwrap_err();
    assert!(matches!(err, Error::Cancelled), "{err:?}");
    std::thread::sleep(std::time::Duration::from_millis(2000));
    assert!(
        !marker.exists(),
        "the shell git started outlived the cancel"
    );
}

#[test]
fn timeout_is_enforced() {
    let err = git()
        .command(["-c", "alias.nap=!sleep 5", "nap"])
        .timeout(Some(std::time::Duration::from_millis(200)))
        .run()
        .unwrap_err();
    assert!(matches!(err, Error::TimedOut), "{err:?}");
}

#[test]
fn scan_finds_repositories_under_a_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let init = |rel: &str| {
        let dir = root.join(rel);
        std::fs::create_dir_all(&dir).unwrap();
        git().command(["init", "-q"]).cwd(&dir).run().unwrap();
    };
    init("alpha");
    init("work/beta");
    init("work/beta/nested"); // inside another repository: not listed
    init("a/b/c/too-deep");
    init("node_modules/dep");
    init(".hidden/secret");
    std::fs::create_dir_all(root.join("empty")).unwrap();

    let names = |found: Vec<repo::FoundRepo>| -> Vec<String> {
        found.into_iter().map(|r| r.name).collect()
    };
    let found = repo::scan(root, 3, 100).unwrap();
    assert_eq!(names(found.clone()), ["alpha", "beta"]);
    assert!(found[1].path.ends_with(Path::new("work").join("beta")));
    assert_eq!(
        names(repo::scan(root, 4, 100).unwrap()),
        ["too-deep", "alpha", "beta"]
    );
    assert_eq!(repo::scan(root, 4, 1).unwrap().len(), 1);
    // A repository picked directly is found as itself.
    assert_eq!(
        names(repo::scan(&root.join("alpha"), 3, 100).unwrap()),
        ["alpha"]
    );
    assert!(repo::scan(&root.join("missing"), 3, 100).is_err());
}
