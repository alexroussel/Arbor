//! Profiles: an identity that overrides git's configuration for Arbor's commands.

mod common;

use arbor_core::git_exec::Git;
use arbor_core::status;
use arbor_core::store::{Profile, Store};
use common::Fixture;

fn work() -> Profile {
    Profile {
        id: 0,
        name: "Work".into(),
        git_name: "Ada Work".into(),
        git_email: "ada@work.invalid".into(),
        signing_key: None,
    }
}

#[test]
fn profiles_are_saved_switched_and_deleted() {
    let store = Store::open_in_memory().unwrap();
    let saved = store.save_profile(&work()).unwrap();
    assert!(saved.id > 0);
    let personal = store
        .save_profile(&Profile {
            name: "Personal".into(),
            git_email: "ada@home.invalid".into(),
            signing_key: Some("  ".into()),
            ..work()
        })
        .unwrap();
    assert_eq!(personal.signing_key, None);
    let names: Vec<String> = store
        .list_profiles()
        .unwrap()
        .into_iter()
        .map(|p| p.name)
        .collect();
    assert_eq!(names, ["Personal", "Work"]);

    let renamed = store
        .save_profile(&Profile {
            name: "Day job".into(),
            ..saved.clone()
        })
        .unwrap();
    assert_eq!(renamed.id, saved.id);

    assert_eq!(store.active_profile().unwrap(), None);
    store.set_active_profile(Some(saved.id)).unwrap();
    assert_eq!(store.active_profile().unwrap().unwrap().name, "Day job");
    assert!(store.set_active_profile(Some(999)).is_err());
    store.delete_profile(saved.id).unwrap();
    assert_eq!(store.active_profile_id().unwrap(), None);
}

#[test]
fn invalid_profiles_are_refused() {
    let store = Store::open_in_memory().unwrap();
    for p in [
        Profile {
            name: " ".into(),
            ..work()
        },
        Profile {
            git_email: "no-at-sign".into(),
            ..work()
        },
        Profile {
            git_email: "a@b>\nx".into(),
            ..work()
        },
        Profile {
            git_name: "Ada <evil>".into(),
            ..work()
        },
        Profile { id: 42, ..work() },
    ] {
        assert!(store.save_profile(&p).is_err(), "{p:?}");
    }
}

#[test]
fn the_active_profile_signs_commits_over_the_repository_config() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "Add a");
    let git = Git::default();
    let clone = git.clone();
    git.set_config_overrides(work().config_overrides());
    f.write("b.txt", "b");
    f.git(&["add", "b.txt"]);
    let req = status::CommitRequest {
        summary: "As work".into(),
        ..Default::default()
    };
    // The handle's clones share the identity.
    status::commit(&clone, f.path(), &req).unwrap();
    let author = f.git(&["log", "-1", "--format=%an <%ae>|%cn <%ce>"]);
    assert_eq!(
        author.trim(),
        "Ada Work <ada@work.invalid>|Ada Work <ada@work.invalid>"
    );

    git.set_config_overrides(Vec::new());
    f.write("c.txt", "c");
    f.git(&["add", "c.txt"]);
    status::commit(&git, f.path(), &req).unwrap();
    let author = f.git(&["log", "-1", "--format=%ae"]);
    assert_eq!(author.trim(), "fixture@example.invalid");
}
