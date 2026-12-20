//! Branches, checkout, stashes, tags, fetch, pull and push against a local bare remote.

mod common;

use arbor_core::branch::{self, CheckoutKind};
use arbor_core::git_exec::CancelToken;
use arbor_core::remote::{self, PullMode, PushRequest};
use arbor_core::status;
use common::{git, Fixture};

/// A repository with one commit pushed to a bare `origin`, plus a second clone of it.
struct World {
    local: Fixture,
    other: Fixture,
    _origin: tempfile::TempDir,
}

fn world() -> World {
    let origin = tempfile::tempdir().unwrap();
    let origin_path = dunce::canonicalize(origin.path()).unwrap();
    git()
        .command(["init", "-q", "--bare", "-b", "main"])
        .cwd(&origin_path)
        .run()
        .unwrap();
    let url = origin_path.to_string_lossy().into_owned();
    let local = Fixture::new();
    local.commit("a.txt", "a\n", "A");
    local.git(&["remote", "add", "origin", &url]);
    local.git(&["push", "-q", "-u", "origin", "main"]);
    let other = Fixture::new();
    other.git(&["remote", "add", "origin", &url]);
    other.git(&["fetch", "-q", "origin"]);
    other.git(&["reset", "-q", "--hard", "origin/main"]);
    other.git(&["branch", "-q", "--set-upstream-to=origin/main", "main"]);
    World {
        local,
        other,
        _origin: origin,
    }
}

fn no_cancel() -> CancelToken {
    CancelToken::new()
}

fn current_branch(f: &Fixture) -> String {
    f.git(&["branch", "--show-current"]).trim().to_string()
}

#[test]
fn create_checkout_rename_and_delete_branches() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    let g = git();
    branch::create_branch(&g, f.path(), "feature/x", None, true).unwrap();
    assert_eq!(current_branch(&f), "feature/x");
    branch::create_branch(&g, f.path(), "side", Some("main"), false).unwrap();
    assert_eq!(current_branch(&f), "feature/x");
    branch::rename_branch(&g, f.path(), "side", "renamed").unwrap();
    let r = branch::checkout(&g, f.path(), "renamed", CheckoutKind::Local, false).unwrap();
    assert_eq!(r.branch.as_deref(), Some("renamed"));
    let backup = branch::delete_branch(&g, f.path(), "feature/x", false).unwrap();
    assert!(f.git(&["branch", "--list", "feature/x"]).trim().is_empty());
    assert_eq!(
        f.git(&["rev-parse", &backup]),
        f.git(&["rev-parse", "main"]),
        "restore point kept"
    );
    assert!(branch::create_branch(&g, f.path(), "--evil", None, false).is_err());
}

#[test]
fn delete_several_branches_at_once() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    f.git(&["branch", "one"]);
    f.git(&["branch", "team/two"]);
    let g = git();
    let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();

    // One bad name (the current branch, or a missing one) and nothing is deleted.
    assert!(branch::delete_branches(&g, f.path(), &names(&["one", "main"])).is_err());
    assert!(branch::delete_branches(&g, f.path(), &names(&["one", "missing"])).is_err());
    assert!(!f.git(&["branch", "--list", "one"]).trim().is_empty());

    let deleted = branch::delete_branches(&g, f.path(), &names(&["one", "team/two"])).unwrap();
    assert_eq!(deleted.len(), 2);
    assert_eq!(
        f.git(&["branch", "--format=%(refname:short)"]).trim(),
        "main"
    );
    for d in &deleted {
        assert_eq!(
            f.git(&["rev-parse", &d.backup]).trim(),
            d.sha,
            "restore point kept"
        );
    }
    assert!(branch::delete_branches(&g, f.path(), &[])
        .unwrap()
        .is_empty());
}

#[test]
fn checkout_detached_and_with_auto_stash() {
    let f = Fixture::new();
    let first = f.commit("a.txt", "a\n", "A");
    f.commit("a.txt", "b\n", "B");
    f.git(&["branch", "other"]);
    let g = git();
    f.write("notes.txt", "wip\n");
    f.write("a.txt", "local edit\n");
    let r = branch::checkout(&g, f.path(), "other", CheckoutKind::Local, true).unwrap();
    assert!(r.auto_stashed);
    assert!(!r.stash_conflict);
    assert_eq!(f.read("a.txt"), "local edit\n", "changes carried over");
    assert!(f.git(&["stash", "list"]).trim().is_empty());
    status::stage_all(&g, f.path()).unwrap();
    f.git(&["commit", "-q", "-m", "WIP"]);
    let r = branch::checkout(&g, f.path(), &first, CheckoutKind::Detached, false).unwrap();
    assert_eq!(r.branch, None);
    assert_eq!(f.head(), first);
}

#[test]
fn checkout_remote_branch_creates_tracking_branch() {
    let w = world();
    w.other.git(&["switch", "-q", "-c", "feature"]);
    w.other.commit("f.txt", "f\n", "F");
    w.other.git(&["push", "-q", "origin", "feature"]);
    let g = git();
    remote::fetch(
        &g,
        w.local.path(),
        Some("origin"),
        true,
        &no_cancel(),
        |_| {},
    )
    .unwrap();
    let r = branch::checkout(
        &g,
        w.local.path(),
        "origin/feature",
        CheckoutKind::Remote,
        false,
    )
    .unwrap();
    assert_eq!(r.branch.as_deref(), Some("feature"));
    let upstream = w
        .local
        .git(&["rev-parse", "--abbrev-ref", "feature@{upstream}"]);
    assert_eq!(upstream.trim(), "origin/feature");
}

#[test]
fn stash_push_apply_pop_and_drop() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    let g = git();
    assert_eq!(
        branch::stash_push(&g, f.path(), None, false)
            .unwrap_err()
            .code(),
        "invalid_input"
    );
    f.write("a.txt", "one\n");
    f.write("new.txt", "untracked\n");
    branch::stash_push(&g, f.path(), Some("first"), true).unwrap();
    assert!(status::status(&g, f.path()).unwrap().is_clean());
    branch::stash_apply(&g, f.path(), 0, false).unwrap();
    assert_eq!(f.read("a.txt"), "one\n");
    assert_eq!(
        f.git(&["stash", "list"]).lines().count(),
        1,
        "apply keeps the stash"
    );
    f.git(&["checkout", "-q", "--", "a.txt"]);
    std::fs::remove_file(f.path().join("new.txt")).unwrap();
    branch::stash_apply(&g, f.path(), 0, true).unwrap();
    assert!(
        f.git(&["stash", "list"]).trim().is_empty(),
        "pop removes it"
    );
    branch::stash_push(&g, f.path(), Some("second"), true).unwrap();

    // Untracked files saved in the stash show up in its details and diffs.
    let sha = f.git(&["rev-parse", "stash@{0}"]).trim().to_string();
    let details = arbor_core::commit::details(&g, f.path(), &sha).unwrap();
    let mut paths: Vec<&str> = details.files.iter().map(|x| x.path.as_str()).collect();
    paths.sort();
    assert_eq!(paths, ["a.txt", "new.txt"]);
    let diff = arbor_core::diff::file_diff(
        &g,
        f.path(),
        &arbor_core::diff::DiffTarget::Commit { sha: sha.clone() },
        "new.txt",
        None,
    )
    .unwrap();
    assert_eq!(diff.new_text, "untracked\n");
    assert_eq!(diff.hunks.len(), 1);

    // Rename keeps the commit and git's branch prefix.
    f.write("a.txt", "two\n");
    branch::stash_push(&g, f.path(), Some("third"), false).unwrap();
    branch::stash_rename(&g, f.path(), 1, "renamed").unwrap();
    let list = f.git(&["stash", "list", "--format=%H %gs"]);
    let lines: Vec<&str> = list.lines().collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0], format!("{sha} On main: renamed"));
    assert!(lines[1].ends_with("On main: third"));
    assert!(branch::stash_rename(&g, f.path(), 0, "  ").is_err());
    f.git(&["stash", "drop", "-q", "stash@{1}"]);

    let backup = branch::stash_drop(&g, f.path(), 0).unwrap();
    assert!(f.git(&["stash", "list"]).trim().is_empty());
    assert!(f.git(&["show", &format!("{backup}:a.txt")]).contains("one"));
}

#[test]
fn stashes_dropped_in_the_same_second_keep_their_own_restore_point() {
    let f = Fixture::new();
    let g = git();
    f.commit("a.txt", "base\n", "Base");
    f.write("a.txt", "first\n");
    branch::stash_push(&g, f.path(), Some("first"), false).unwrap();
    f.write("a.txt", "second\n");
    branch::stash_push(&g, f.path(), Some("second"), false).unwrap();

    let a = branch::stash_drop(&g, f.path(), 0).unwrap();
    let b = branch::stash_drop(&g, f.path(), 0).unwrap();
    assert_ne!(a, b);
    assert!(f.git(&["show", &format!("{a}:a.txt")]).contains("second"));
    assert!(f.git(&["show", &format!("{b}:a.txt")]).contains("first"));
}

#[test]
fn tags_create_push_and_delete() {
    let w = world();
    let g = git();
    branch::create_tag(&g, w.local.path(), "v1.0", "HEAD", Some("Release")).unwrap();
    branch::create_tag(&g, w.local.path(), "light", "HEAD", None).unwrap();
    remote::push_tag(&g, w.local.path(), "origin", "v1.0", false, &no_cancel()).unwrap();
    let remote_tags = w.local.git(&["ls-remote", "--tags", "origin"]);
    assert!(remote_tags.contains("refs/tags/v1.0"));
    remote::push_tag(&g, w.local.path(), "origin", "v1.0", true, &no_cancel()).unwrap();
    assert!(!w
        .local
        .git(&["ls-remote", "--tags", "origin"])
        .contains("v1.0"));
    branch::delete_tag(&g, w.local.path(), "light").unwrap();
    assert!(!w.local.git(&["tag"]).contains("light"));
}

#[test]
fn push_with_upstream_then_pull_in_another_clone() {
    let w = world();
    let g = git();
    w.local.git(&["switch", "-q", "-c", "topic"]);
    w.local.commit("t.txt", "t\n", "T");
    let err = remote::push(
        &g,
        w.local.path(),
        &PushRequest::default(),
        &no_cancel(),
        |_| {},
    )
    .unwrap_err();
    assert_eq!(err.code(), "no_upstream");
    let mut phases = Vec::new();
    remote::push(
        &g,
        w.local.path(),
        &PushRequest {
            set_upstream: true,
            ..Default::default()
        },
        &no_cancel(),
        |p| phases.push(p.phase),
    )
    .unwrap();
    let upstream = w
        .local
        .git(&["rev-parse", "--abbrev-ref", "topic@{upstream}"]);
    assert_eq!(upstream.trim(), "origin/topic");

    w.local.git(&["switch", "-q", "main"]);
    w.local.commit("a.txt", "a2\n", "A2");
    remote::push(
        &g,
        w.local.path(),
        &PushRequest::default(),
        &no_cancel(),
        |_| {},
    )
    .unwrap();
    remote::pull(
        &g,
        w.other.path(),
        PullMode::FastForwardOnly,
        &no_cancel(),
        |_| {},
    )
    .unwrap();
    assert_eq!(w.other.read("a.txt"), "a2\n");
}

#[test]
fn push_a_branch_to_another_remote_branch() {
    let w = world();
    let g = git();
    w.local.git(&["switch", "-q", "-c", "topic"]);
    w.local.commit("t.txt", "t\n", "T");
    let topic = w.local.head();
    w.local.git(&["switch", "-q", "main"]);
    // Without a remote the target cannot be resolved.
    let err = remote::push(
        &g,
        w.local.path(),
        &PushRequest {
            branch: Some("topic".into()),
            to: Some("review".into()),
            ..Default::default()
        },
        &no_cancel(),
        |_| {},
    )
    .unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    remote::push(
        &g,
        w.local.path(),
        &PushRequest {
            branch: Some("topic".into()),
            remote: Some("origin".into()),
            to: Some("review".into()),
            ..Default::default()
        },
        &no_cancel(),
        |_| {},
    )
    .unwrap();
    let pushed = w.local.git(&["ls-remote", "origin", "refs/heads/review"]);
    assert!(pushed.starts_with(&topic));
    // No upstream was set by a drag push.
    assert!(git()
        .command(["rev-parse", "--abbrev-ref", "topic@{upstream}"])
        .cwd(w.local.path())
        .run()
        .is_err());
}

#[test]
fn rejected_push_and_force_with_lease() {
    let w = world();
    let g = git();
    w.other.commit("o.txt", "o\n", "From other");
    w.other.git(&["push", "-q"]);
    w.local.commit("l.txt", "l\n", "From local");
    let err = remote::push(
        &g,
        w.local.path(),
        &PushRequest::default(),
        &no_cancel(),
        |_| {},
    )
    .unwrap_err();
    assert_eq!(err.code(), "push_rejected");
    // The lease protects work we have not fetched yet…
    let err = remote::push(
        &g,
        w.local.path(),
        &PushRequest {
            force: true,
            ..Default::default()
        },
        &no_cancel(),
        |_| {},
    )
    .unwrap_err();
    assert_eq!(err.code(), "push_rejected");
    // …and lets the force through once we have seen it.
    remote::fetch(&g, w.local.path(), None, false, &no_cancel(), |_| {}).unwrap();
    remote::push(
        &g,
        w.local.path(),
        &PushRequest {
            force: true,
            ..Default::default()
        },
        &no_cancel(),
        |_| {},
    )
    .unwrap();
    let remote_head = w.local.git(&["ls-remote", "origin", "refs/heads/main"]);
    assert!(remote_head.starts_with(&w.local.head()));
}

#[test]
fn pull_rebase_and_fast_forward_merge() {
    let w = world();
    let g = git();
    w.other.commit("o.txt", "o\n", "From other");
    w.other.git(&["push", "-q"]);
    w.local.commit("l.txt", "l\n", "From local");
    assert!(remote::pull(
        &g,
        w.local.path(),
        PullMode::FastForwardOnly,
        &no_cancel(),
        |_| {}
    )
    .is_err());
    remote::pull(&g, w.local.path(), PullMode::Rebase, &no_cancel(), |_| {}).unwrap();
    let parents = w.local.git(&["rev-list", "--parents", "-n", "1", "HEAD"]);
    assert_eq!(
        parents.split_whitespace().count(),
        2,
        "rebased, no merge commit"
    );
    assert!(w.local.path().join("o.txt").exists());
}

#[test]
fn delete_remote_branch_and_manage_remotes() {
    let w = world();
    let g = git();
    w.local.git(&["push", "-q", "origin", "main:gone"]);
    remote::delete_remote_branch(&g, w.local.path(), "origin/gone", &no_cancel()).unwrap();
    assert!(!w
        .local
        .git(&["ls-remote", "origin"])
        .contains("refs/heads/gone"));

    let remotes = remote::list_remotes(&g, w.local.path()).unwrap();
    assert_eq!(remotes.len(), 1);
    assert_eq!(remotes[0].name, "origin");
    remote::add_remote(
        &g,
        w.local.path(),
        "backup",
        "https://example.invalid/r.git",
    )
    .unwrap();
    remote::rename_remote(&g, w.local.path(), "backup", "mirror").unwrap();
    remote::set_remote_url(
        &g,
        w.local.path(),
        "mirror",
        "https://example.invalid/m.git",
    )
    .unwrap();
    let mirror = remote::list_remotes(&g, w.local.path())
        .unwrap()
        .into_iter()
        .find(|r| r.name == "mirror")
        .unwrap();
    assert_eq!(mirror.fetch_url, "https://example.invalid/m.git");
    remote::remove_remote(&g, w.local.path(), "mirror").unwrap();
    assert_eq!(remote::list_remotes(&g, w.local.path()).unwrap().len(), 1);
}

#[test]
fn fetch_can_be_cancelled() {
    let w = world();
    let cancel = CancelToken::new();
    cancel.cancel();
    let err = remote::fetch(&git(), w.local.path(), None, false, &cancel, |_| {}).unwrap_err();
    assert_eq!(err.code(), "cancelled");
}

#[test]
fn last_fetch_reads_fetch_head() {
    let w = world();
    // `local` only pushed: no FETCH_HEAD yet. `other` fetched while being set up.
    assert_eq!(remote::last_fetch(&git(), w.local.path()).unwrap(), None);
    assert!(remote::last_fetch(&git(), w.other.path())
        .unwrap()
        .is_some());

    remote::fetch(&git(), w.local.path(), None, false, &no_cancel(), |_| {}).unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let at = remote::last_fetch(&git(), w.local.path()).unwrap().unwrap();
    assert!((now - at).abs() < 120, "fetched at {at}, now {now}");
}

#[test]
fn last_fetch_of_a_fresh_clone_is_its_clone_time() {
    let w = world();
    let dir = tempfile::tempdir().unwrap();
    let dest = dunce::canonicalize(dir.path()).unwrap().join("clone");
    let origin = w.local.git(&["remote", "get-url", "origin"]);
    let info = arbor_core::repo::clone(
        &git(),
        origin.trim(),
        &dest,
        &Default::default(),
        &no_cancel(),
        |_| {},
    )
    .unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let at = remote::last_fetch(&git(), &info.path).unwrap();
    assert!(
        at.is_some_and(|at| (now - at).abs() < 120),
        "cloned at {at:?}, now {now}"
    );
}

#[test]
fn tracking_counts_ahead_and_behind() {
    let w = world();
    let g = git();
    assert_eq!(branch::parse_track("ahead 2, behind 1"), (2, 1, false));
    assert_eq!(branch::parse_track("gone"), (0, 0, true));
    assert_eq!(branch::parse_track(""), (0, 0, false));

    // `other` gets one commit ahead and, after `local` pushes two, two behind.
    w.other.commit("o.txt", "o\n", "O");
    w.local.commit("b.txt", "b\n", "B");
    w.local.commit("c.txt", "c\n", "C");
    w.local.git(&["push", "-q"]);
    w.other.git(&["fetch", "-q"]);
    w.other.git(&["branch", "-q", "lonely"]);

    let t = branch::tracking(&g, w.other.path()).unwrap();
    assert_eq!(t.len(), 1, "branches without upstream are skipped: {t:?}");
    assert_eq!(t[0].branch, "main");
    assert_eq!(t[0].upstream, "origin/main");
    assert_eq!((t[0].ahead, t[0].behind, t[0].gone), (1, 2, false));
}

#[test]
fn pull_a_branch_that_is_not_checked_out() {
    let w = world();
    let g = git();
    // Another clone moves main forward on the remote.
    w.other.commit("b.txt", "b\n", "B");
    w.other.git(&["push", "-q", "origin", "main"]);
    let remote_head = w.other.git(&["rev-parse", "HEAD"]);
    // The local clone works on another branch: main is not checked out.
    branch::create_branch(&g, w.local.path(), "side", None, true).unwrap();
    remote::pull_branch(&g, w.local.path(), "main", &no_cancel(), |_| {}).unwrap();
    assert_eq!(w.local.git(&["rev-parse", "main"]), remote_head);
    assert_eq!(current_branch(&w.local), "side");

    // Diverged: refused, the branch is untouched.
    w.local.git(&["switch", "-q", "main"]);
    w.local.commit("c.txt", "c\n", "C");
    w.local.git(&["switch", "-q", "side"]);
    w.other.commit("d.txt", "d\n", "D");
    w.other.git(&["push", "-q", "origin", "main"]);
    let before = w.local.git(&["rev-parse", "main"]);
    let err = remote::pull_branch(&g, w.local.path(), "main", &no_cancel(), |_| {}).unwrap_err();
    assert_eq!(err.code(), "not_fast_forward", "{err}");
    assert_eq!(w.local.git(&["rev-parse", "main"]), before);

    // No upstream.
    let err = remote::pull_branch(&g, w.local.path(), "side", &no_cancel(), |_| {}).unwrap_err();
    assert_eq!(err.code(), "no_upstream");
}
