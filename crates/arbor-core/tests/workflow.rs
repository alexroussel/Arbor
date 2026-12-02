//! Phase 1 acceptance flow, through the same core calls the UI makes:
//! clone → branch → edit → stage one line → commit → push → undo everything.

mod common;

use arbor_core::branch;
use arbor_core::diff::{self, LineRef, PartialOp};
use arbor_core::git_exec::CancelToken;
use arbor_core::journal::{self, Entry, Head, Journal};
use arbor_core::remote::{self, PushRequest};
use arbor_core::repo::{self, CloneOptions};
use arbor_core::status::{self, CommitRequest, FileStatus};
use common::{git, Fixture};

fn cfg(g: &arbor_core::git_exec::Git, repo: &std::path::Path, key: &str, value: &str) {
    g.command(["config", key, value]).cwd(repo).run().unwrap();
}

fn show(g: &arbor_core::git_exec::Git, repo: &std::path::Path, args: &[&str]) -> String {
    g.command(args).cwd(repo).run().unwrap().stdout
}

#[test]
fn clone_branch_stage_one_line_commit_push_and_undo_everything() {
    let g = git();
    let cancel = CancelToken::new();

    // A remote with one commit.
    let upstream = Fixture::new();
    upstream.commit("notes.txt", "one\ntwo\nthree\n", "Initial");
    let origin = tempfile::tempdir().unwrap();
    let origin_path = dunce::canonicalize(origin.path())
        .unwrap()
        .join("origin.git");
    let (src, bare) = (
        upstream.path().to_string_lossy().into_owned(),
        origin_path.to_string_lossy().into_owned(),
    );
    g.command(["clone", "-q", "--bare", "--", &src, &bare])
        .run()
        .unwrap();

    // Clone.
    let work = tempfile::tempdir().unwrap();
    let dest = dunce::canonicalize(work.path()).unwrap().join("clone");
    let info = repo::clone(
        &g,
        &origin_path.to_string_lossy(),
        &dest,
        &CloneOptions::default(),
        &cancel,
        |_| {},
    )
    .unwrap();
    let repo = info.path;
    cfg(&g, &repo, "user.name", "Fixture Bot");
    cfg(&g, &repo, "user.email", "fixture@example.invalid");
    cfg(&g, &repo, "commit.gpgsign", "false");
    cfg(&g, &repo, "core.autocrlf", "false");
    let start = journal::head_sha(&g, &repo).unwrap();
    let mut j = Journal::default();

    // Branch (created and checked out, journaled as the IPC command does).
    let from = journal::current_head(&g, &repo).unwrap();
    branch::create_branch(&g, &repo, "feature/notes", None, true).unwrap();
    j.record(Entry::BranchCreated {
        name: "feature/notes".into(),
        sha: start.clone(),
    });
    j.record(Entry::Checkout {
        from,
        to: Head::Branch("feature/notes".into()),
    });

    // Edit two lines, stage only the first one.
    std::fs::write(repo.join("notes.txt"), "ONE\ntwo\nTHREE\n").unwrap();
    let first_line = [
        LineRef { old: true, line: 1 },
        LineRef {
            old: false,
            line: 1,
        },
    ];
    diff::apply_lines(&g, &repo, "notes.txt", &first_line, PartialOp::Stage).unwrap();
    assert_eq!(
        show(&g, &repo, &["show", ":notes.txt"]),
        "ONE\ntwo\nthree\n"
    );
    let st = status::status(&g, &repo).unwrap();
    assert!(st
        .staged
        .iter()
        .any(|f| f.path == "notes.txt" && f.status == FileStatus::Modified));
    assert!(st.unstaged.iter().any(|f| f.path == "notes.txt"));

    // Commit.
    let after = status::commit(
        &g,
        &repo,
        &CommitRequest {
            summary: "Capitalize the first note".into(),
            ..Default::default()
        },
    )
    .unwrap();
    j.record(Entry::Commit {
        summary: "Capitalize the first note".into(),
        amend: false,
        before: Some(start.clone()),
        after: after.clone(),
    });
    assert_eq!(
        show(&g, &repo, &["show", "HEAD:notes.txt"]),
        "ONE\ntwo\nthree\n"
    );

    // Push, creating the upstream.
    remote::push(
        &g,
        &repo,
        &PushRequest {
            set_upstream: true,
            ..Default::default()
        },
        &cancel,
        |_| {},
    )
    .unwrap();
    let pushed = show(&g, &origin_path, &["rev-parse", "refs/heads/feature/notes"]);
    assert_eq!(pushed.trim(), after);

    // Undo everything: commit, checkout, branch creation.
    for _ in 0..3 {
        j.undo(&g, &repo).unwrap();
    }
    assert!(j.state().undo.is_none(), "nothing left to undo");
    assert_eq!(
        show(&g, &repo, &["branch", "--show-current"]).trim(),
        "main"
    );
    assert_eq!(journal::head_sha(&g, &repo).unwrap(), start);
    assert!(journal::ref_sha(&g, &repo, "refs/heads/feature/notes").is_none());
    // The work itself is never lost: the staged line stays staged, the other one unstaged.
    assert_eq!(
        std::fs::read_to_string(repo.join("notes.txt")).unwrap(),
        "ONE\ntwo\nTHREE\n"
    );
    assert_eq!(
        show(&g, &repo, &["show", ":notes.txt"]),
        "ONE\ntwo\nthree\n"
    );

    // A push is not journaled; it is withdrawn from the remote branch's context menu.
    remote::delete_remote_branch(&g, &repo, "origin/feature/notes", &cancel).unwrap();
    assert!(g
        .command(["rev-parse", "--verify", "-q", "refs/heads/feature/notes"])
        .cwd(&origin_path)
        .run()
        .is_err());
}
