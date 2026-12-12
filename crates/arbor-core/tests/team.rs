mod common;

use arbor_core::team;
use common::{git, Fixture};

/// Commits `rel` as someone else.
fn commit_as(f: &Fixture, name: &str, email: &str, rel: &str, content: &str) {
    f.write(rel, content);
    f.git(&["add", "-A"]);
    let user = format!("user.name={name}");
    let mail = format!("user.email={email}");
    f.git(&[
        "-c",
        &user,
        "-c",
        &mail,
        "commit",
        "-q",
        "-m",
        &format!("edit {rel}"),
    ]);
}

/// Publishes the local branch `name` as `origin/<name>` and deletes the local branch.
fn as_remote(f: &Fixture, name: &str) {
    let tip = f.git(&["rev-parse", name]).trim().to_string();
    f.git(&["update-ref", &format!("refs/remotes/origin/{name}"), &tip]);
    f.git(&["branch", "-q", "-D", name]);
}

/// main with shared files; origin/main, origin/HEAD; branches of Bob, Carol and the user.
fn team_repo() -> Fixture {
    let f = Fixture::new();
    f.write("src/shared.rs", "shared\n");
    f.commit("docs/guide.md", "guide\n", "initial");
    let main = f.head();
    // Never fetched: the remote branches are written directly below.
    f.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/team.git",
    ]);
    f.git(&["update-ref", "refs/remotes/origin/main", &main]);
    f.git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
    ]);

    f.git(&["checkout", "-q", "-b", "feature-login"]);
    commit_as(&f, "Bob", "bob@example.invalid", "src/login.rs", "login\n");
    commit_as(
        &f,
        "Bob",
        "bob@example.invalid",
        "src/shared.rs",
        "shared by bob\n",
    );
    as_remote_after_switch(&f, "feature-login");

    f.git(&["checkout", "-q", "-b", "docs-update"]);
    commit_as(
        &f,
        "Carol",
        "carol@example.invalid",
        "docs/guide.md",
        "guide v2\n",
    );
    commit_as(&f, "Carol", "carol@example.invalid", "docs/faq.md", "faq\n");
    commit_as(
        &f,
        "Bob",
        "bob@example.invalid",
        "docs/faq.md",
        "faq, reviewed\n",
    );
    as_remote_after_switch(&f, "docs-update");

    // The user's own pushed branch, touching the shared file too.
    f.git(&["checkout", "-q", "-b", "my-spike"]);
    f.commit("src/shared.rs", "my spike\n", "spike");
    as_remote_after_switch(&f, "my-spike");

    // Already merged: no commits beyond main.
    f.git(&["update-ref", "refs/remotes/origin/old", &main]);
    f
}

fn as_remote_after_switch(f: &Fixture, name: &str) {
    f.git(&["checkout", "-q", "main"]);
    as_remote(f, name);
}

#[test]
fn base_is_the_remote_head() {
    let f = team_repo();
    let base = team::base_branch(&git(), f.path(), None).unwrap();
    assert_eq!(base.as_deref(), Some("origin/main"));
}

#[test]
fn base_falls_back_to_main_without_remote_head() {
    let f = team_repo();
    f.git(&["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
    let base = team::base_branch(&git(), f.path(), None).unwrap();
    assert_eq!(base.as_deref(), Some("origin/main"));
}

#[test]
fn members_own_the_branches_they_wrote_most_of() {
    let f = team_repo();
    let a = team::activity(&git(), f.path(), None).unwrap();
    assert_eq!(a.base.as_deref(), Some("origin/main"));
    let names: Vec<&str> = a.members.iter().map(|m| m.name.as_str()).collect();
    // The user first, then the most recently active.
    assert_eq!(names, ["Fixture Bot", "Carol", "Bob"]);

    let me = &a.members[0];
    assert!(me.is_me);
    assert_eq!(me.branches[0].name, "origin/my-spike");

    let carol = &a.members[1];
    let docs = &carol.branches[0];
    assert_eq!(docs.name, "origin/docs-update");
    assert_eq!(docs.commits, 3);
    assert_eq!(docs.files, ["docs/faq.md", "docs/guide.md"]);
    assert_eq!(docs.co_authors, ["Bob"]);

    let bob = &a.members[2];
    assert_eq!(bob.branches.len(), 1);
    assert_eq!(bob.branches[0].files, ["src/login.rs", "src/shared.rs"]);
    assert_eq!(bob.email, "bob@example.invalid");

    // A merged branch has no work of its own.
    assert!(a
        .members
        .iter()
        .flat_map(|m| &m.branches)
        .all(|b| b.name != "origin/old" && b.name != "origin/main"));
}

#[test]
fn uncommitted_changes_overlap_teammates_branches_only() {
    let f = team_repo();
    let a = team::activity(&git(), f.path(), None).unwrap();
    assert!(a
        .members
        .iter()
        .flat_map(|m| &m.branches)
        .all(|b| b.overlaps.is_empty()));

    f.write("src/shared.rs", "my local edit\n");
    let a = team::activity(&git(), f.path(), None).unwrap();
    assert_eq!(a.my_files, ["src/shared.rs"]);
    let bob = a.members.iter().find(|m| m.name == "Bob").unwrap();
    assert_eq!(bob.branches[0].overlaps, ["src/shared.rs"]);
    // The user's own branch touches it too, but never warns.
    let me = a.members.iter().find(|m| m.is_me).unwrap();
    assert!(me.branches[0].overlaps.is_empty());
}

#[test]
fn committed_work_of_the_current_branch_overlaps_too() {
    let f = team_repo();
    f.git(&["checkout", "-q", "-b", "faq-fix"]);
    f.commit("docs/faq.md", "my faq\n", "faq");
    let a = team::activity(&git(), f.path(), None).unwrap();
    assert_eq!(a.my_files, ["docs/faq.md"]);
    let carol = a.members.iter().find(|m| m.name == "Carol").unwrap();
    assert_eq!(carol.branches[0].overlaps, ["docs/faq.md"]);
}

#[test]
fn the_tracked_branch_does_not_warn() {
    let f = team_repo();
    // Check out Bob's branch to work on it: its remote is the user's upstream now.
    f.git(&[
        "checkout",
        "-q",
        "-b",
        "feature-login",
        "--track",
        "origin/feature-login",
    ]);
    f.write("src/shared.rs", "more\n");
    let a = team::activity(&git(), f.path(), None).unwrap();
    let bob = a.members.iter().find(|m| m.name == "Bob").unwrap();
    assert!(bob.branches[0].overlaps.is_empty());
}

#[test]
fn old_branches_are_left_out() {
    let f = team_repo();
    let a = team::activity(&git(), f.path(), Some(4_000_000_000)).unwrap();
    assert!(a.members.is_empty());
}

#[test]
fn no_base_without_main_or_remotes() {
    let f = Fixture::new();
    f.git(&["checkout", "-q", "-b", "trunk"]);
    f.commit("a.txt", "a\n", "a");
    let a = team::activity(&git(), f.path(), None).unwrap();
    assert_eq!(a.base, None);
    assert!(a.members.is_empty());
}
