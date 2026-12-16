//! Agent sessions: a coding agent CLI at work in a worktree of its own.
//!
//! Arbor creates the worktree and remembers the session (see `store`); the frontend runs
//! the setup commands and the agent in a terminal tab. For Claude Code, an opt-in settings
//! file adds hooks that write the agent's state to a file in the worktree's git folder, so
//! the Agents view shows "working", "waiting for you" or "done" without reading the
//! terminal. Nothing is written inside the worktree itself.

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::worktree::{self, AddWorktree};
use crate::{Error, Result};

/// A coding agent command-line tool Arbor knows how to start.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AgentCli {
    /// Stable id: the program name (`claude`, `codex`…).
    pub id: String,
    pub name: String,
    /// Absolute path of the program found on PATH.
    pub program: String,
    /// Reports its state through hooks (Claude Code only).
    pub status_hooks: bool,
}

/// Program name, display name, status hooks.
const KNOWN: &[(&str, &str, bool)] = &[
    ("claude", "Claude Code", true),
    ("codex", "Codex CLI", false),
    ("gemini", "Gemini CLI", false),
    ("opencode", "OpenCode", false),
    ("aider", "Aider", false),
    ("amp", "Amp", false),
    ("cursor-agent", "Cursor Agent", false),
];

/// The agent CLIs installed on this machine, searched in the absolute PATH folders only.
pub fn detect() -> Vec<AgentCli> {
    detect_in(&std::env::var_os("PATH").unwrap_or_default(), cfg!(windows))
}

fn detect_in(path: &std::ffi::OsStr, windows: bool) -> Vec<AgentCli> {
    let dirs: Vec<PathBuf> = std::env::split_paths(path)
        .filter(|d| d.is_absolute())
        .collect();
    let suffixes: &[&str] = if windows {
        &[".exe", ".cmd", ".bat"]
    } else {
        &[""]
    };
    KNOWN
        .iter()
        .filter_map(|&(id, name, status_hooks)| {
            let program = dirs.iter().find_map(|d| {
                suffixes
                    .iter()
                    .map(|s| d.join(format!("{id}{s}")))
                    .find(|p| p.is_file())
            })?;
            Some(AgentCli {
                id: id.into(),
                name: name.into(),
                program: program.to_string_lossy().into_owned(),
                status_hooks,
            })
        })
        .collect()
}

/// One agent session, as remembered by Arbor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: u32,
    /// The repository the session was started from.
    pub repo: String,
    pub worktree: String,
    pub branch: String,
    /// Where the branch started (a branch name or a commit).
    pub base: String,
    pub title: String,
    /// Id of the agent CLI ([`AgentCli::id`]).
    pub agent: String,
    /// Issue key the session works on, if started from an issue.
    pub issue: Option<String>,
    pub status_hooks: bool,
    /// Unix time in milliseconds.
    pub created: i64,
}

/// What the user asks for in the "New agent session" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NewAgentSession {
    pub title: String,
    pub branch: String,
    /// Start point; the current branch (or HEAD) when `None`.
    pub base: Option<String>,
    pub agent: String,
    pub status_hooks: bool,
    pub issue: Option<String>,
}

/// State reported by the agent's hooks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum AgentState {
    /// Started, no prompt yet.
    Ready,
    Working,
    /// Needs the user: a permission to grant or a question to answer.
    Waiting,
    /// Finished its turn.
    Done,
    /// The agent exited.
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub state: AgentState,
    /// When the hook last wrote it, Unix time in milliseconds.
    pub at: i64,
}

/// A session with the live state of its worktree, for the Agents view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AgentCard {
    pub session: AgentSession,
    /// `false` when the worktree folder is gone.
    pub exists: bool,
    /// Uncommitted files in the worktree.
    pub changes: u32,
    /// Commits on the branch that its base does not have, and the reverse.
    pub ahead: u32,
    pub behind: u32,
    /// Summary of the branch's last commit.
    pub last_commit: Option<String>,
    /// Unix time in milliseconds of the last commit on the branch.
    pub last_commit_at: Option<i64>,
    pub status: Option<AgentStatus>,
}

const STATUS_FILE: &str = "arbor-agent-status";
const SETTINGS_FILE: &str = "arbor-claude-settings.json";

fn run(git: &Git, dir: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(dir).run()?.stdout.trim().to_string())
}

/// The key agent sessions are stored under: the repository's canonical path, so that
/// `C:/x` and `C:\x` (or a path through a link) name the same sessions.
pub fn repo_key(path: &str) -> String {
    dunce::canonicalize(path)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| path.to_string())
}

/// `<parent>/<repo>-<branch>`, next to the repository (the folder new worktrees get).
pub fn worktree_folder(repo: &Path, branch: &str) -> PathBuf {
    let name = repo
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "repo".into());
    let slug = branch.replace(['/', '\\'], "-");
    repo.parent().unwrap_or(repo).join(format!("{name}-{slug}"))
}

/// The worktree's own git folder (`.git/worktrees/<name>`), where Arbor keeps its files.
pub fn git_dir(git: &Git, worktree: &Path) -> Result<PathBuf> {
    Ok(PathBuf::from(run(
        git,
        worktree,
        &["rev-parse", "--absolute-git-dir"],
    )?))
}

pub fn settings_file(git_dir: &Path) -> PathBuf {
    git_dir.join(SETTINGS_FILE)
}

/// Claude Code settings whose hooks write the agent's state to `status`. The commands
/// are plain `echo` redirections, which read the same in sh, bash and cmd; a path that
/// one of them would interpret is refused.
pub fn hooks_settings(status: &Path) -> Result<String> {
    let path = status.to_string_lossy().replace('\\', "/");
    if path.chars().any(|c| {
        c.is_control() || matches!(c, '"' | '$' | '`' | '!' | '%' | '^' | '&' | '|' | '<' | '>')
    }) {
        return Err(Error::InvalidInput(format!(
            "status hooks cannot write to this path: {path}"
        )));
    }
    let hook = |state: &str| {
        serde_json::json!([{ "hooks": [{
            "type": "command",
            "command": format!("echo {state}> \"{path}\""),
        }]}])
    };
    let settings = serde_json::json!({
        "hooks": {
            "SessionStart": hook("ready"),
            "UserPromptSubmit": hook("working"),
            "PostToolUse": hook("working"),
            "Notification": hook("waiting"),
            "Stop": hook("done"),
            "SessionEnd": hook("ended"),
        }
    });
    Ok(serde_json::to_string_pretty(&settings).expect("settings serialize"))
}

/// The state last written by the hooks, if any.
pub fn read_status(git_dir: &Path) -> Option<AgentStatus> {
    let file = git_dir.join(STATUS_FILE);
    let text = std::fs::read_to_string(&file).ok()?;
    let state = match text.trim() {
        "ready" => AgentState::Ready,
        "working" => AgentState::Working,
        "waiting" => AgentState::Waiting,
        "done" => AgentState::Done,
        "ended" => AgentState::Ended,
        _ => return None,
    };
    let at = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Some(AgentStatus { state, at })
}

/// What [`create`] made; the caller stores it as a session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Created {
    pub worktree: String,
    pub base: String,
}

/// Creates the session's worktree on a new branch, and the status hooks when asked.
pub fn create(git: &Git, repo: &Path, request: &NewAgentSession) -> Result<Created> {
    if request.title.trim().is_empty() || request.title.chars().count() > 200 {
        return Err(Error::InvalidInput("a session needs a short title".into()));
    }
    let Some(&(_, _, hooks_supported)) = KNOWN.iter().find(|(id, ..)| *id == request.agent) else {
        return Err(Error::InvalidInput(format!(
            "unknown agent: {}",
            request.agent
        )));
    };
    let base = match request.base.as_deref().map(str::trim) {
        Some(b) if !b.is_empty() => b.to_string(),
        _ => match run(git, repo, &["symbolic-ref", "-q", "--short", "HEAD"]) {
            Ok(b) if !b.is_empty() => b,
            _ => run(git, repo, &["rev-parse", "HEAD"])?,
        },
    };
    let folder = worktree_folder(repo, &request.branch);
    let worktree = worktree::add(
        git,
        repo,
        &AddWorktree {
            path: folder.to_string_lossy().into_owned(),
            branch: request.branch.clone(),
            create: true,
            start: Some(base.clone()),
        },
    )?;
    if request.status_hooks && hooks_supported {
        let dir = git_dir(git, Path::new(&worktree))?;
        let written = hooks_settings(&dir.join(STATUS_FILE))
            .and_then(|s| Ok(std::fs::write(settings_file(&dir), s)?));
        if let Err(e) = written {
            // No half-made session: the worktree is new and empty of work.
            let _ = worktree::remove(git, repo, &worktree);
            let _ = run(git, repo, &["branch", "-D", &request.branch]);
            return Err(e);
        }
    }
    Ok(Created { worktree, base })
}

/// The live state of a session: its worktree, its branch against the base, its hooks.
pub fn card(
    git: &Git,
    repo: &Path,
    session: AgentSession,
    list: &[worktree::Worktree],
) -> AgentCard {
    let dir = PathBuf::from(&session.worktree);
    let wt = list.iter().find(|w| {
        !w.prunable
            && match (dunce::canonicalize(&w.path), dunce::canonicalize(&dir)) {
                (Ok(a), Ok(b)) => a == b,
                _ => false,
            }
    });
    let mut card = AgentCard {
        exists: wt.is_some(),
        changes: wt.map_or(0, |w| w.changes),
        ahead: 0,
        behind: 0,
        last_commit: None,
        last_commit_at: None,
        status: None,
        session,
    };
    let branch = format!("refs/heads/{}", card.session.branch);
    let range = format!("{}...{branch}", card.session.base);
    if let Ok(counts) = run(
        git,
        repo,
        &["rev-list", "--left-right", "--count", &range, "--"],
    ) {
        let mut it = counts.split_whitespace().filter_map(|n| n.parse().ok());
        card.behind = it.next().unwrap_or(0);
        card.ahead = it.next().unwrap_or(0);
    }
    if let Ok(log) = run(
        git,
        repo,
        &["log", "-1", "--format=%ct%x00%s", &branch, "--"],
    ) {
        if let Some((at, subject)) = log.split_once('\0') {
            card.last_commit_at = at.parse::<i64>().ok().map(|s| s * 1000);
            card.last_commit = Some(subject.to_string());
        }
    }
    if card.exists && card.session.status_hooks {
        card.status = git_dir(git, &dir).ok().and_then(|d| read_status(&d));
    }
    card
}

/// How to start a session's agent again: its program and, with hooks, the settings file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AgentLaunch {
    pub cwd: String,
    pub program: String,
    pub settings: Option<String>,
}

pub fn launch(git: &Git, session: &AgentSession) -> Result<AgentLaunch> {
    let dir = Path::new(&session.worktree);
    if !dir.join(".git").exists() {
        return Err(Error::PathNotFound(dir.to_path_buf()));
    }
    let Some(cli) = detect().into_iter().find(|c| c.id == session.agent) else {
        return Err(Error::InvalidInput(format!(
            "{} is not installed (not found on PATH)",
            session.agent
        )));
    };
    let settings = if session.status_hooks {
        let file = settings_file(&git_dir(git, dir)?);
        file.is_file().then(|| file.to_string_lossy().into_owned())
    } else {
        None
    };
    Ok(AgentLaunch {
        cwd: session.worktree.clone(),
        program: cli.program,
        settings,
    })
}

/// Removes a session's worktree (git refuses when it holds uncommitted work). The branch
/// and its commits stay.
pub fn remove_worktree(git: &Git, repo: &Path, session: &AgentSession) -> Result<()> {
    if !Path::new(&session.worktree).exists() {
        // Already gone: only the stale entry is left.
        run(git, repo, &["worktree", "prune"])?;
        return Ok(());
    }
    worktree::remove(git, repo, &session.worktree)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_known_programs_in_absolute_path_folders() {
        let dir = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "claude.exe"
        } else {
            "claude"
        };
        std::fs::write(dir.path().join(name), "").unwrap();
        std::fs::write(dir.path().join("unknown-agent"), "").unwrap();
        let path = std::env::join_paths([dir.path(), Path::new("relative")]).unwrap();
        let found = detect_in(&path, cfg!(windows));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "claude");
        assert!(found[0].status_hooks);
        assert!(Path::new(&found[0].program).is_absolute());
    }

    #[test]
    fn hooks_write_each_state_and_refuse_odd_paths() {
        let json =
            hooks_settings(Path::new("C:\\a b\\.git\\worktrees\\x\\arbor-agent-status")).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(
            v["hooks"]["Stop"][0]["hooks"][0]["command"],
            "echo done> \"C:/a b/.git/worktrees/x/arbor-agent-status\""
        );
        assert_eq!(v["hooks"].as_object().unwrap().len(), 6);
        for odd in ["/tmp/$HOME/x", "/tmp/a\"b", "C:\\%TEMP%\\x", "/tmp/a`id`"] {
            assert!(hooks_settings(Path::new(odd)).is_err(), "{odd}");
        }
    }

    #[test]
    fn status_file_reads_back() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(read_status(dir.path()), None);
        std::fs::write(dir.path().join(STATUS_FILE), "waiting \r\n").unwrap();
        assert_eq!(read_status(dir.path()).unwrap().state, AgentState::Waiting);
        std::fs::write(dir.path().join(STATUS_FILE), "garbage").unwrap();
        assert_eq!(read_status(dir.path()), None);
    }

    #[test]
    fn worktree_folder_sits_next_to_the_repository() {
        assert_eq!(
            worktree_folder(Path::new("/code/app"), "agent/fix-login"),
            Path::new("/code/app-agent-fix-login")
        );
    }
}
