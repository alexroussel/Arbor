//! Hook listing and hook output on commit.

mod common;

use arbor_core::{hooks, status};
use common::{git, Fixture};

fn hook(f: &Fixture, name: &str, body: &str) {
    let path = f.path().join(".git/hooks").join(name);
    std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}

fn request(summary: &str) -> status::CommitRequest {
    status::CommitRequest {
        summary: summary.into(),
        ..Default::default()
    }
}

#[test]
fn lists_installed_hooks_but_not_samples() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.path().join(".git/hooks")).unwrap();
    std::fs::write(f.path().join(".git/hooks/pre-push.sample"), "").unwrap();
    assert!(hooks::active(&git(), f.path()).unwrap().is_empty());
    hook(&f, "pre-commit", "exit 0");
    hook(&f, "commit-msg", "exit 0");
    assert_eq!(
        hooks::active(&git(), f.path()).unwrap(),
        ["commit-msg", "pre-commit"]
    );
}

#[test]
fn commit_returns_what_the_hooks_printed() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "Add a");
    std::fs::create_dir_all(f.path().join(".git/hooks")).unwrap();
    hook(&f, "pre-commit", "echo 'lint: 3 files ok'");
    hook(&f, "post-commit", "echo 'notified' >&2");
    f.write("b.txt", "b");
    f.git(&["add", "b.txt"]);
    let (sha, output) = status::commit_with_output(&git(), f.path(), &request("Add b")).unwrap();
    assert_eq!(sha, f.head());
    assert!(output.contains("lint: 3 files ok"), "{output}");
    assert!(output.contains("notified"), "{output}");
}

#[test]
fn a_failing_hook_stops_the_commit_with_its_output() {
    let f = Fixture::new();
    let before = f.commit("a.txt", "a", "Add a");
    std::fs::create_dir_all(f.path().join(".git/hooks")).unwrap();
    hook(
        &f,
        "pre-commit",
        "echo 'trailing whitespace in b.txt'; exit 1",
    );
    f.write("b.txt", "b ");
    f.git(&["add", "b.txt"]);
    let err = status::commit(&git(), f.path(), &request("Add b")).unwrap_err();
    assert!(
        err.to_string().contains("trailing whitespace in b.txt"),
        "{err}"
    );
    assert_eq!(f.head(), before);

    let skipped = status::CommitRequest {
        skip_hooks: true,
        ..request("Add b")
    };
    assert_ne!(status::commit(&git(), f.path(), &skipped).unwrap(), before);
}
