//! Linked worktrees and submodules against real repositories.

mod common;

use std::path::Path;

use arbor_core::worktree::{self, AddWorktree, SubmoduleState};
use common::{git, Fixture};

/// Local submodule URLs need the file protocol, which git disables by default (2.38+).
/// Only this test binary is affected.
fn allow_file_protocol() {
    std::env::set_var("GIT_CONFIG_COUNT", "1");
    std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
    std::env::set_var("GIT_CONFIG_VALUE_0", "always");
}

fn sibling(f: &Fixture, name: &str) -> String {
    f.path()
        .parent()
        .unwrap()
        .join(name)
        .to_string_lossy()
        .into_owned()
}

#[test]
fn add_list_and_remove_worktrees() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    f.git(&["branch", "existing"]);
    let g = git();

    let only = worktree::list(&g, f.path()).unwrap();
    assert_eq!(only.len(), 1);
    assert!(only[0].is_main && only[0].is_current);
    assert_eq!(only[0].branch.as_deref(), Some("main"));

    let new_path = worktree::add(
        &g,
        f.path(),
        &AddWorktree {
            path: sibling(&f, "wt-new"),
            branch: "feature/new".into(),
            create: true,
            start: Some("HEAD".into()),
        },
    )
    .unwrap();
    let existing = worktree::add(
        &g,
        f.path(),
        &AddWorktree {
            path: sibling(&f, "wt-existing"),
            branch: "existing".into(),
            create: false,
            start: None,
        },
    )
    .unwrap();
    std::fs::write(Path::new(&existing).join("dirty.txt"), "x").unwrap();

    let list = worktree::list(&g, f.path()).unwrap();
    assert_eq!(list.len(), 3);
    let new = list.iter().find(|w| w.name == "wt-new").unwrap();
    assert_eq!(new.branch.as_deref(), Some("feature/new"));
    assert_eq!(new.head.as_deref(), Some(f.head().as_str()));
    assert!(!new.is_main && !new.is_current && new.changes == 0);
    assert_eq!(
        list.iter()
            .find(|w| w.name == "wt-existing")
            .unwrap()
            .changes,
        1
    );

    // Seen from a linked worktree, that one is current.
    let from_new = worktree::list(&g, Path::new(&new_path)).unwrap();
    assert!(
        from_new
            .iter()
            .find(|w| w.name == "wt-new")
            .unwrap()
            .is_current
    );

    // Untracked work blocks the removal; a clean worktree goes, its branch stays.
    assert!(worktree::remove(&g, f.path(), &existing).is_err());
    worktree::remove(&g, f.path(), &new_path).unwrap();
    assert!(!Path::new(&new_path).exists());
    assert!(!f
        .git(&["branch", "--list", "feature/new"])
        .trim()
        .is_empty());
    assert!(worktree::remove(&g, f.path(), &f.path().to_string_lossy()).is_err());

    // A folder deleted by hand is pruned.
    std::fs::remove_dir_all(&existing).unwrap();
    assert!(worktree::list(&g, f.path()).unwrap()[1].prunable);
    worktree::remove(&g, f.path(), &existing).unwrap();
    assert_eq!(worktree::list(&g, f.path()).unwrap().len(), 1);

    // Refused: an occupied folder, a bad branch name, a path that looks like an option.
    let busy = sibling(&f, "busy");
    std::fs::create_dir_all(&busy).unwrap();
    std::fs::write(Path::new(&busy).join("file"), "x").unwrap();
    let request = |path: String, branch: &str| AddWorktree {
        path,
        branch: branch.into(),
        create: true,
        start: None,
    };
    assert!(worktree::add(&g, f.path(), &request(busy, "b1")).is_err());
    assert!(worktree::add(&g, f.path(), &request(sibling(&f, "x"), "bad name")).is_err());
    assert!(worktree::add(&g, f.path(), &request("-x".into(), "b2")).is_err());
}

#[test]
fn list_and_update_submodules() {
    allow_file_protocol();
    let g = git();
    let lib = Fixture::new();
    lib.commit("lib.txt", "v1\n", "Lib v1");

    let app = Fixture::new();
    app.commit("app.txt", "app\n", "App");
    assert!(worktree::submodules(&g, app.path()).unwrap().is_empty());
    let url = lib.path().to_string_lossy().replace('\\', "/");
    app.git(&["submodule", "add", "-q", &url, "libs/core"]);
    app.git(&["commit", "-q", "-m", "Add submodule"]);

    let subs = worktree::submodules(&g, app.path()).unwrap();
    assert_eq!(subs.len(), 1);
    assert_eq!(
        (subs[0].path.as_str(), subs[0].name.as_str()),
        ("libs/core", "core")
    );
    assert_eq!(subs[0].state, SubmoduleState::UpToDate);

    // A new commit checked out inside the submodule: it no longer matches the record.
    let sub_dir = app.path().join("libs/core");
    std::fs::write(sub_dir.join("lib.txt"), "v2\n").unwrap();
    for args in [
        &["add", "-A"][..],
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@example.invalid",
            "commit",
            "-q",
            "-m",
            "v2",
        ],
    ] {
        g.command(args).cwd(&sub_dir).run().unwrap();
    }
    assert_eq!(
        worktree::submodules(&g, app.path()).unwrap()[0].state,
        SubmoduleState::Modified
    );

    // A fresh clone has the submodule registered but not initialized, until updated.
    let clone = app.path().parent().unwrap().join("clone");
    g.command([
        "clone",
        "-q",
        &app.path().to_string_lossy(),
        &clone.to_string_lossy(),
    ])
    .run()
    .unwrap();
    assert_eq!(
        worktree::submodules(&g, &clone).unwrap()[0].state,
        SubmoduleState::NotInitialized
    );
    worktree::update_submodule(&g, &clone, "libs/core").unwrap();
    assert_eq!(
        worktree::submodules(&g, &clone).unwrap()[0].state,
        SubmoduleState::UpToDate
    );
    assert!(clone.join("libs/core/lib.txt").exists());
    assert!(worktree::update_submodule(&g, &clone, "../evil").is_err());
}

#[test]
fn add_and_remove_submodules() {
    allow_file_protocol();
    let lib = Fixture::new();
    lib.commit("lib.txt", "lib\n", "Lib");
    let app = Fixture::new();
    app.commit("app.txt", "app\n", "App");
    let g = git();
    let url = lib.path().to_string_lossy().replace('\\', "/");

    assert!(
        worktree::add_submodule(&g, app.path(), "--upload-pack=x", "libs/a", &none(), |_| {})
            .is_err()
    );
    assert!(worktree::add_submodule(&g, app.path(), &url, "../out", &none(), |_| {}).is_err());
    worktree::add_submodule(&g, app.path(), &url, "libs/a", &none(), |_| {}).unwrap();
    let subs = worktree::submodules(&g, app.path()).unwrap();
    assert_eq!(subs.len(), 1);
    assert_eq!(subs[0].path, "libs/a");
    let staged = app.git(&["diff", "--cached", "--name-only"]);
    assert!(
        staged.contains(".gitmodules") && staged.contains("libs/a"),
        "{staged}"
    );
    app.git(&["commit", "-q", "-m", "Add lib"]);

    // Local changes inside the submodule block the removal.
    std::fs::write(app.path().join("libs/a/lib.txt"), "changed\n").unwrap();
    assert!(worktree::remove_submodule(&g, app.path(), "libs/a").is_err());
    git_in(&app.path().join("libs/a"), &["checkout", "--", "lib.txt"]);

    // Only a submodule can be removed, and paths are never patterns.
    assert!(worktree::remove_submodule(&g, app.path(), "app.txt").is_err());
    assert!(worktree::remove_submodule(&g, app.path(), "*").is_err());
    assert!(app.path().join("app.txt").exists());
    worktree::remove_submodule(&g, app.path(), "libs/a").unwrap();
    assert!(worktree::submodules(&g, app.path()).unwrap().is_empty());
    assert!(!app.path().join("libs/a/lib.txt").exists());
    let modules = app.git(&["rev-parse", "--git-path", "modules/libs/a"]);
    assert!(
        app.path().join(modules.trim()).exists(),
        "kept in .git/modules"
    );
}

fn git_in(dir: &Path, args: &[&str]) {
    let ok = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap()
        .success();
    assert!(ok, "git {args:?}");
}

#[test]
fn a_linked_worktree_knows_its_repository() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    let g = git();
    let path = worktree::add(
        &g,
        f.path(),
        &AddWorktree {
            path: sibling(&f, "wt-of"),
            branch: "side".into(),
            create: true,
            start: None,
        },
    )
    .unwrap();
    let main = arbor_core::repo::discover(f.path()).unwrap();
    assert_eq!(main.worktree_of, None);
    let linked = arbor_core::repo::discover(Path::new(&path)).unwrap();
    assert_eq!(linked.worktree_of.as_deref(), Some(main.path.as_path()));
    // A subfolder of the linked worktree still resolves to the same repository.
    std::fs::create_dir_all(Path::new(&path).join("sub")).unwrap();
    let sub = arbor_core::repo::discover(&Path::new(&path).join("sub")).unwrap();
    assert_eq!(sub.worktree_of, linked.worktree_of);
}

fn none() -> arbor_core::git_exec::CancelToken {
    arbor_core::git_exec::CancelToken::new()
}
