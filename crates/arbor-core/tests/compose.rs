//! Commit composer: units of the uncommitted changes, plans applied as commits, undo.

use arbor_core::compose::{self, ComposedCommit, UnitStatus};
use arbor_core::error::Error;
use arbor_core::journal::{self, Entry};
use common::{git, Fixture};

mod common;

fn lines(n: usize) -> String {
    (0..n).map(|i| format!("line {i}\n")).collect()
}

fn plan(summary: &str, units: &[u32]) -> ComposedCommit {
    ComposedCommit {
        summary: summary.into(),
        description: String::new(),
        units: units.to_vec(),
    }
}

/// a.txt: two hunks; b.txt: one hunk, staged; c.txt: new, untracked; d.txt deleted.
fn scene() -> Fixture {
    let f = Fixture::new();
    f.write("a.txt", &lines(40));
    f.write("b.txt", "b\n");
    f.write("d.txt", "d\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "Base"]);
    f.write(
        "a.txt",
        &lines(40)
            .replace("line 2\n", "line 2 top\n")
            .replace("line 35\n", "line 35 bottom\n"),
    );
    f.write("b.txt", "b changed\n");
    f.git(&["add", "b.txt"]);
    f.write("c.txt", "new\nfile\n");
    std::fs::remove_file(f.path().join("d.txt")).unwrap();
    f
}

#[test]
fn changes_are_cut_into_hunks_and_files() {
    let f = scene();
    let c = compose::changes(&git(), f.path()).unwrap();
    let units: Vec<(u32, &str, bool, UnitStatus)> = c
        .units
        .iter()
        .map(|u| (u.id, u.path.as_str(), u.hunk, u.status))
        .collect();
    assert_eq!(
        units,
        vec![
            (0, "a.txt", true, UnitStatus::Modified),
            (1, "a.txt", true, UnitStatus::Modified),
            (2, "b.txt", true, UnitStatus::Modified),
            (3, "d.txt", false, UnitStatus::Deleted),
            (4, "c.txt", false, UnitStatus::Added),
        ]
    );
    assert!(c.units[0].lines.contains(&"+line 2 top".to_string()));
    assert_eq!((c.units[1].added, c.units[1].removed), (1, 1));
    assert_eq!(c.units[4].lines, vec!["+new", "+file"]);
    assert_eq!(c.units[4].added, 2);
}

#[test]
fn a_plan_becomes_commits_and_undo_restores_the_staging() {
    let f = scene();
    let g = git();
    let before = f.head();
    let staged_before = f.git(&["diff", "--cached", "--name-only"]);
    let c = compose::changes(&g, f.path()).unwrap();
    // The bottom hunk of a.txt before the top one; b.txt stays out.
    let out = compose::apply(
        &g,
        f.path(),
        &c.fingerprint,
        &[
            plan("Bottom and new file", &[1, 4]),
            plan("Top and removal", &[3, 0]),
            plan("Nothing", &[]),
        ],
    )
    .unwrap();
    assert_eq!(out.before, before);
    assert_eq!(out.commits.len(), 2);
    assert_eq!(out.after, f.head());
    assert_eq!(
        f.git(&["log", "--format=%s", "-3"]),
        "Top and removal\nBottom and new file\nBase\n"
    );
    let first = f.git(&["show", "--format=", "--name-status", &out.commits[0]]);
    assert_eq!(first, "M\ta.txt\nA\tc.txt\n");
    let first_diff = f.git(&["show", "--format=", &out.commits[0], "--", "a.txt"]);
    assert!(first_diff.contains("+line 35 bottom") && !first_diff.contains("line 2 top"));
    assert_eq!(
        f.git(&["show", "HEAD:a.txt"]),
        std::fs::read_to_string(f.path().join("a.txt")).unwrap()
    );
    // b.txt was left out: still changed on disk, now unstaged.
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "");
    assert_eq!(f.git(&["diff", "--name-only"]), "b.txt\n");
    assert!(f
        .git(&["for-each-ref", "--format=%(refname)", "refs/arbor/backup/"])
        .contains("refs/arbor/backup/compose-"));

    let entry = Entry::Composed {
        count: 2,
        before: before.clone(),
        after: out.after.clone(),
        index: out.backup.clone(),
    };
    journal::undo(&g, f.path(), &entry).unwrap();
    assert_eq!(f.head(), before);
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), staged_before);
    assert_eq!(
        f.git(&["status", "--porcelain"]),
        " M a.txt\nM  b.txt\n D d.txt\n?? c.txt\n"
    );
    journal::redo(&g, f.path(), &entry).unwrap();
    assert_eq!(f.head(), out.after);
    assert_eq!(f.git(&["status", "--porcelain"]), " M b.txt\n");
}

#[test]
fn stale_or_bad_plans_are_refused_without_changes() {
    let f = scene();
    let g = git();
    let before = f.head();
    let c = compose::changes(&g, f.path()).unwrap();
    let bad = |plan: &[ComposedCommit]| {
        let e = compose::apply(&g, f.path(), &c.fingerprint, plan).unwrap_err();
        assert!(matches!(e, Error::InvalidInput(_)), "{e}");
    };
    bad(&[plan("A", &[0]), plan("B", &[0])]);
    bad(&[plan("A", &[99])]);
    bad(&[plan(" ", &[0])]);
    bad(&[plan("A", &[])]);
    f.write("c.txt", "edited meanwhile\n");
    bad(&[plan("A", &[0])]);
    assert_eq!(f.head(), before);
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "b.txt\n");
}

#[test]
fn a_failing_commit_puts_everything_back() {
    let f = scene();
    let g = git();
    let before = f.head();
    let c = compose::changes(&g, f.path()).unwrap();
    // A pre-commit hook refusing the second commit.
    let hooks = f.path().join(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    std::fs::write(
        hooks.join("pre-commit"),
        "#!/bin/sh\nif [ -f .git/arbor-second ]; then exit 1; fi\ntouch .git/arbor-second\n",
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            hooks.join("pre-commit"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    let e = compose::apply(
        &g,
        f.path(),
        &c.fingerprint,
        &[plan("One", &[0]), plan("Two", &[1])],
    );
    assert!(e.is_err());
    assert_eq!(f.head(), before);
    assert_eq!(f.git(&["diff", "--cached", "--name-only"]), "b.txt\n");
    assert_eq!(
        f.git(&["status", "--porcelain"]),
        " M a.txt\nM  b.txt\n D d.txt\n?? c.txt\n"
    );
}

#[test]
fn composing_needs_a_first_commit() {
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    let e = compose::changes(&git(), f.path()).unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");
}

/// An untracked symlink shows its target, never the content of the file it points to.
#[test]
fn untracked_symlinks_are_not_followed() {
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    f.git(&["add", "-A"]);
    f.git(&["commit", "-q", "-m", "Base"]);
    let secret = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(secret.path(), "TOP SECRET\n").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(secret.path(), f.path().join("link")).unwrap();
    #[cfg(windows)]
    if std::os::windows::fs::symlink_file(secret.path(), f.path().join("link")).is_err() {
        eprintln!("skipped: creating symlinks needs Developer Mode on Windows");
        return;
    }
    f.git(&["config", "core.symlinks", "true"]);
    let c = compose::changes(&git(), f.path()).unwrap();
    let unit = c.units.iter().find(|u| u.path == "link").unwrap();
    assert_eq!(
        unit.lines,
        vec![format!("+{}", secret.path().to_string_lossy())]
    );
    assert!(!unit.lines.iter().any(|l| l.contains("TOP SECRET")));
}
