//! Agent sessions: worktree creation, status hooks, live card, removal, persistence.

use std::path::Path;

use arbor_core::agents::{self, AgentSession, AgentState, NewAgentSession};
use arbor_core::store::Store;
use common::{git, Fixture};

mod common;

fn request(branch: &str, hooks: bool) -> NewAgentSession {
    NewAgentSession {
        title: "Fix the login form".into(),
        branch: branch.into(),
        base: None,
        agent: "claude".into(),
        status_hooks: hooks,
        issue: Some("28".into()),
    }
}

fn session(f: &Fixture, created: &agents::Created, branch: &str, hooks: bool) -> AgentSession {
    AgentSession {
        id: 0,
        repo: f.path().to_string_lossy().into_owned(),
        worktree: created.worktree.clone(),
        branch: branch.into(),
        base: created.base.clone(),
        title: "Fix the login form".into(),
        agent: "claude".into(),
        issue: Some("28".into()),
        status_hooks: hooks,
        created: 0,
    }
}

/// Runs a hook command the way a shell would: sh everywhere it exists (Claude Code runs
/// hooks with bash, Git Bash on Windows), and cmd on Windows too.
fn run_hook(command: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let status = std::process::Command::new("cmd")
            .arg("/C")
            .raw_arg(command)
            .status()
            .unwrap();
        assert!(status.success(), "cmd: {command}");
    }
    if let Ok(status) = std::process::Command::new("sh")
        .args(["-c", command])
        .status()
    {
        assert!(status.success(), "sh: {command}");
    } else if !cfg!(windows) {
        panic!("sh is missing");
    }
}

#[test]
fn a_session_gets_its_worktree_hooks_and_live_card() {
    let f = Fixture::new();
    f.commit("app.txt", "v1\n", "Base");
    let g = git();
    let created = agents::create(&g, f.path(), &request("agent/login", true)).unwrap();
    assert_eq!(created.base, "main");
    let wt = Path::new(&created.worktree);
    assert!(wt.join("app.txt").is_file());
    assert_eq!(wt.file_name().unwrap(), "repo-agent-login");
    // Nothing of Arbor's inside the worktree: it stays clean.
    assert_eq!(
        g.command(["status", "--porcelain"])
            .cwd(wt)
            .run()
            .unwrap()
            .stdout,
        ""
    );

    // The settings live in the worktree's git folder and their hooks write the state.
    let dir = agents::git_dir(&g, wt).unwrap();
    let settings: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(agents::settings_file(&dir)).unwrap())
            .unwrap();
    let s = session(&f, &created, "agent/login", true);
    let card = agents::card(
        &g,
        f.path(),
        s.clone(),
        &arbor_core::worktree::list(&g, f.path()).unwrap(),
    );
    assert!(card.exists);
    assert_eq!(card.status, None);
    run_hook(
        settings["hooks"]["Notification"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap(),
    );

    // Work in the worktree shows on the card.
    std::fs::write(wt.join("app.txt"), "v2\n").unwrap();
    g.command(["commit", "-qam", "Fix the form"])
        .cwd(wt)
        .env("GIT_AUTHOR_NAME", "A")
        .env("GIT_AUTHOR_EMAIL", "a@example.invalid")
        .env("GIT_COMMITTER_NAME", "A")
        .env("GIT_COMMITTER_EMAIL", "a@example.invalid")
        .run()
        .unwrap();
    std::fs::write(wt.join("notes.txt"), "todo\n").unwrap();
    f.commit("other.txt", "x\n", "Meanwhile on main");
    let list = arbor_core::worktree::list(&g, f.path()).unwrap();
    let card = agents::card(&g, f.path(), s.clone(), &list);
    assert_eq!((card.ahead, card.behind, card.changes), (1, 1, 1));
    assert_eq!(card.last_commit.as_deref(), Some("Fix the form"));
    assert_eq!(card.status.unwrap().state, AgentState::Waiting);

    // Git refuses to remove a worktree holding unsaved work; once clean it goes, the
    // branch stays.
    assert!(agents::remove_worktree(&g, f.path(), &s).is_err());
    std::fs::remove_file(wt.join("notes.txt")).unwrap();
    agents::remove_worktree(&g, f.path(), &s).unwrap();
    assert!(!wt.exists());
    assert!(!f.git(&["branch", "--list", "agent/login"]).is_empty());
    let card = agents::card(
        &g,
        f.path(),
        s,
        &arbor_core::worktree::list(&g, f.path()).unwrap(),
    );
    assert!(!card.exists);
    assert_eq!(card.ahead, 1);
}

#[test]
fn bad_requests_leave_nothing_behind() {
    let f = Fixture::new();
    f.commit("app.txt", "v1\n", "Base");
    let g = git();
    let mut r = request("agent/x", false);
    r.agent = "rm -rf".into();
    assert!(agents::create(&g, f.path(), &r).is_err());
    let mut r = request("agent/x", false);
    r.title = "  ".into();
    assert!(agents::create(&g, f.path(), &r).is_err());
    let r = request("-bad", false);
    assert!(agents::create(&g, f.path(), &r).is_err());
    assert_eq!(arbor_core::worktree::list(&g, f.path()).unwrap().len(), 1);
    // Without hooks no settings file is written.
    let created = agents::create(&g, f.path(), &request("agent/plain", false)).unwrap();
    let dir = agents::git_dir(&g, Path::new(&created.worktree)).unwrap();
    assert!(!agents::settings_file(&dir).exists());
}

#[test]
fn sessions_are_remembered_per_repository() {
    let store = Store::open_in_memory().unwrap();
    let base = AgentSession {
        id: 0,
        repo: "/code/app".into(),
        worktree: "/code/app-a".into(),
        branch: "a".into(),
        base: "main".into(),
        title: "A".into(),
        agent: "claude".into(),
        issue: None,
        status_hooks: true,
        created: 0,
    };
    let a = store.add_agent_session(&base).unwrap();
    let b = store
        .add_agent_session(&AgentSession {
            branch: "b".into(),
            ..base.clone()
        })
        .unwrap();
    store
        .add_agent_session(&AgentSession {
            repo: "/code/other".into(),
            ..base.clone()
        })
        .unwrap();
    let list = store.agent_sessions("/code/app").unwrap();
    assert_eq!(
        list.iter().map(|s| s.id).collect::<Vec<_>>(),
        vec![b.id, a.id]
    );
    assert!(list[0].created > 0 && list[0].status_hooks);
    assert_eq!(store.agent_session(a.id).unwrap().unwrap().branch, "a");
    store.delete_agent_session(a.id).unwrap();
    assert_eq!(store.agent_sessions("/code/app").unwrap().len(), 1);
    assert_eq!(store.agent_session(a.id).unwrap(), None);
}

#[test]
fn spellings_of_one_repository_share_its_sessions() {
    let f = Fixture::new();
    let canonical = agents::repo_key(&f.path().to_string_lossy());
    let slashed = f.path().to_string_lossy().replace('\\', "/");
    assert_eq!(agents::repo_key(&slashed), canonical);
    let dotted = f.path().join(".").to_string_lossy().into_owned();
    assert_eq!(agents::repo_key(&dotted), canonical);
    // A folder that does not exist keeps its spelling.
    assert_eq!(agents::repo_key("/no/such/repo"), "/no/such/repo");
}
