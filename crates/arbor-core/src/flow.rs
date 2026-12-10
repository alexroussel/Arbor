//! Git Flow, done natively (the `git flow` extension is not needed). Settings are the ones
//! the extension writes (`gitflow.branch.*`, `gitflow.prefix.*`), so both can share a
//! repository.
//!
//! Finishing merges with `--no-ff`, tags releases and hotfixes, then deletes the branch (a
//! restore point is kept). It stops on the first conflict; running it again once the
//! conflict is committed picks up where it stopped, since merging an already merged branch
//! changes nothing.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::branch;
use crate::git_exec::Git;
use crate::merge::{self, MergeMode, OpOutcome};
use crate::repo::validate_branch_name;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FlowConfig {
    /// Production branch ("main" or "master").
    pub main: String,
    pub develop: String,
    pub feature: String,
    pub release: String,
    pub hotfix: String,
    /// Prefix of release and hotfix tags (often empty or "v").
    pub version_tag: String,
}

impl FlowConfig {
    pub fn defaults(main: &str) -> Self {
        Self {
            main: main.into(),
            develop: "develop".into(),
            feature: "feature/".into(),
            release: "release/".into(),
            hotfix: "hotfix/".into(),
            version_tag: String::new(),
        }
    }

    fn prefix(&self, kind: FlowKind) -> &str {
        match kind {
            FlowKind::Feature => &self.feature,
            FlowKind::Release => &self.release,
            FlowKind::Hotfix => &self.hotfix,
        }
    }

    /// Branch a new `kind` branch starts from.
    fn base(&self, kind: FlowKind) -> &str {
        match kind {
            FlowKind::Hotfix => &self.main,
            _ => &self.develop,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum FlowKind {
    Feature,
    Release,
    Hotfix,
}

/// Result of [`finish`]: `stopped` is set when a merge stopped on conflicts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FlowFinish {
    pub merges: Vec<OpOutcome>,
    pub stopped: Option<OpOutcome>,
    /// Restore point of the deleted branch.
    pub backup: Option<String>,
    pub tag: Option<String>,
}

fn run(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout)
}

fn branch_exists(git: &Git, repo: &Path, name: &str) -> Result<bool> {
    let (code, _) = git
        .command(["rev-parse", "-q", "--verify", &format!("refs/heads/{name}")])
        .cwd(repo)
        .run_unchecked()?;
    Ok(code == Some(0))
}

/// The Git Flow settings, or `None` when the repository does not use Git Flow.
pub fn config(git: &Git, repo: &Path) -> Result<Option<FlowConfig>> {
    let (_, out) = git
        .command(["config", "--get-regexp", r"^gitflow\."])
        .cwd(repo)
        .run_unchecked()?;
    let mut get = std::collections::HashMap::new();
    for line in out.stdout.lines() {
        let (k, v) = line.split_once(' ').unwrap_or((line, ""));
        get.insert(k.to_string(), v.to_string());
    }
    let (Some(main), Some(develop)) = (
        get.get("gitflow.branch.master")
            .or(get.get("gitflow.branch.main")),
        get.get("gitflow.branch.develop"),
    ) else {
        return Ok(None);
    };
    let d = FlowConfig::defaults(main);
    let pick = |k: &str, default: String| get.get(k).cloned().unwrap_or(default);
    Ok(Some(FlowConfig {
        main: main.clone(),
        develop: develop.clone(),
        feature: pick("gitflow.prefix.feature", d.feature),
        release: pick("gitflow.prefix.release", d.release),
        hotfix: pick("gitflow.prefix.hotfix", d.hotfix),
        version_tag: pick("gitflow.prefix.versiontag", d.version_tag),
    }))
}

/// Saves the settings in the repository and creates the develop branch from main if needed.
pub fn init(git: &Git, repo: &Path, cfg: &FlowConfig) -> Result<()> {
    validate_branch_name(&cfg.main)?;
    validate_branch_name(&cfg.develop)?;
    if cfg.main == cfg.develop {
        return Err(Error::InvalidInput(
            "the main and develop branches must differ".into(),
        ));
    }
    for p in [&cfg.feature, &cfg.release, &cfg.hotfix, &cfg.version_tag] {
        if !p.is_empty() {
            validate_branch_name(&format!("{p}x"))?;
        }
    }
    if !branch_exists(git, repo, &cfg.main)? {
        return Err(Error::InvalidInput(format!("no branch {}", cfg.main)));
    }
    if !branch_exists(git, repo, &cfg.develop)? {
        run(git, repo, &["branch", "--", &cfg.develop, &cfg.main])?;
    }
    for (k, v) in [
        ("gitflow.branch.master", &cfg.main),
        ("gitflow.branch.develop", &cfg.develop),
        ("gitflow.prefix.feature", &cfg.feature),
        ("gitflow.prefix.release", &cfg.release),
        ("gitflow.prefix.hotfix", &cfg.hotfix),
        ("gitflow.prefix.versiontag", &cfg.version_tag),
    ] {
        run(git, repo, &["config", "--local", k, v])?;
    }
    Ok(())
}

fn required(git: &Git, repo: &Path) -> Result<FlowConfig> {
    config(git, repo)?
        .ok_or_else(|| Error::InvalidInput("Git Flow is not set up in this repository".into()))
}

/// Creates `<prefix><name>` from its base branch and checks it out. Returns the branch.
pub fn start(git: &Git, repo: &Path, kind: FlowKind, name: &str) -> Result<String> {
    let cfg = required(git, repo)?;
    let branch = format!("{}{}", cfg.prefix(kind), name.trim());
    validate_branch_name(name.trim())?;
    validate_branch_name(&branch)?;
    run(git, repo, &["switch", "-c", &branch, cfg.base(kind)])?;
    Ok(branch)
}

fn ensure_clean(git: &Git, repo: &Path) -> Result<()> {
    let out = run(
        git,
        repo,
        &["status", "--porcelain", "--untracked-files=no"],
    )?;
    if !out.trim().is_empty() {
        return Err(Error::InvalidInput(
            "commit or stash your changes before finishing".into(),
        ));
    }
    Ok(())
}

/// Merges `branch` into `into` (`--no-ff`); `Err(outcome)` when it stopped on conflicts.
fn merge_into(
    git: &Git,
    repo: &Path,
    branch: &str,
    into: &str,
) -> Result<std::result::Result<OpOutcome, OpOutcome>> {
    run(git, repo, &["switch", "-q", into])?;
    let out = merge::merge(git, repo, branch, MergeMode::NoFastForward)?;
    Ok(if out.conflicts.is_empty() {
        Ok(out)
    } else {
        Err(out)
    })
}

/// Finishes `<prefix><name>`: features merge into develop; releases and hotfixes merge into
/// main, are tagged `<versiontag><name>` (annotated with `tag_message`, or lightweight) and
/// merge into develop. The branch is then deleted and develop checked out.
pub fn finish(
    git: &Git,
    repo: &Path,
    kind: FlowKind,
    name: &str,
    tag_message: Option<&str>,
) -> Result<FlowFinish> {
    let cfg = required(git, repo)?;
    validate_branch_name(name)?;
    let branch = format!("{}{}", cfg.prefix(kind), name);
    if !branch_exists(git, repo, &branch)? {
        return Err(Error::InvalidInput(format!("no branch {branch}")));
    }
    ensure_clean(git, repo)?;
    let mut done = FlowFinish {
        merges: Vec::new(),
        stopped: None,
        backup: None,
        tag: None,
    };
    let targets: Vec<&str> = match kind {
        FlowKind::Feature => vec![&cfg.develop],
        _ => vec![&cfg.main, &cfg.develop],
    };
    for into in targets {
        match merge_into(git, repo, &branch, into)? {
            Ok(out) => done.merges.push(out),
            Err(out) => {
                done.stopped = Some(out);
                return Ok(done);
            }
        }
        if into == cfg.main {
            let tag = format!("{}{}", cfg.version_tag, name);
            let exists = git
                .command(["rev-parse", "-q", "--verify", &format!("refs/tags/{tag}")])
                .cwd(repo)
                .run_unchecked()?
                .0
                == Some(0);
            if !exists {
                branch::create_tag(git, repo, &tag, &cfg.main, tag_message)?;
                done.tag = Some(tag);
            }
        }
    }
    done.backup = Some(branch::delete_branch(git, repo, &branch, false)?);
    Ok(done)
}
