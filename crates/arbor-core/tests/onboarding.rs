//! First run: global identity (in a throwaway config file) and the demo repository.

use arbor_core::onboarding::{self, GitIdentity};
use common::git;

mod common;

#[test]
fn the_global_identity_is_read_and_written_in_the_given_file() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("gitconfig");
    let g = git();
    assert_eq!(
        onboarding::global_identity(&g, Some(&file)).unwrap(),
        GitIdentity::default()
    );
    onboarding::set_global_identity(&g, Some(&file), "  Ada Lovegood ", "ada@example.com").unwrap();
    assert_eq!(
        onboarding::global_identity(&g, Some(&file)).unwrap(),
        GitIdentity {
            name: Some("Ada Lovegood".into()),
            email: Some("ada@example.com".into()),
        }
    );
    // A profile override does not leak into the global read.
    g.set_config_overrides(vec![("user.name".into(), "Work Me".into())]);
    let read = onboarding::global_identity(&g, Some(&file)).unwrap();
    assert_eq!(read.name.as_deref(), Some("Ada Lovegood"));
    for (name, email) in [
        ("", "a@b.c"),
        ("Ada", "not-an-email"),
        ("Ada\nEvil", "a@b.c"),
        ("Ada", "<a@b.c>"),
    ] {
        assert!(onboarding::set_global_identity(&g, Some(&file), name, email).is_err());
    }
    assert_eq!(
        onboarding::global_identity(&g, Some(&file))
            .unwrap()
            .email
            .as_deref(),
        Some("ada@example.com")
    );
}

#[test]
fn the_demo_repository_has_branches_a_merge_tags_and_work_in_progress() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("demo");
    let g = git();
    let path = onboarding::create_demo(&g, &repo).unwrap();
    let run = |args: &[&str]| {
        g.command(args.iter().copied())
            .cwd(&path)
            .run()
            .unwrap()
            .stdout
            .trim()
            .to_string()
    };
    assert_eq!(run(&["symbolic-ref", "--short", "HEAD"]), "main");
    let branches = run(&["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
    assert_eq!(
        branches.lines().collect::<Vec<_>>(),
        vec![
            "feature/due-dates",
            "feature/tags",
            "fix/empty-title",
            "main"
        ]
    );
    assert_eq!(run(&["tag", "--list"]), "v0.1.0\nv0.2.0");
    assert_eq!(run(&["rev-list", "--count", "--merges", "main"]), "1");
    assert_eq!(run(&["rev-list", "--count", "--all"]), "11");
    let authors = run(&["log", "--all", "--format=%an"]);
    assert!(authors.contains("Brook Ito") && authors.contains("Dana Okafor"));
    let status = run(&["status", "--porcelain"]);
    assert_eq!(status, "M src/tasks.ts\n?? notes.md");
    // The newest commit is a few hours old, not 1970.
    let newest: i64 = run(&["log", "-1", "--format=%ct", "main"]).parse().unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    assert!((now - newest - 20 * 3600).abs() < 600);

    // A second call reuses it; a non-empty folder that is not a repository is refused.
    assert_eq!(onboarding::create_demo(&g, &repo).unwrap(), path);
    let other = dir.path().join("other");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::write(other.join("keep.txt"), "mine").unwrap();
    assert!(onboarding::create_demo(&g, &other).is_err());
    assert!(other.join("keep.txt").exists());
}
