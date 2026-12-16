//! First run: the user's global git identity and the demo repository of the guided tour.

use std::path::{Path, PathBuf};

use crate::git_exec::Git;
use crate::{Error, Result};
use serde::{Deserialize, Serialize};

/// `user.name` and `user.email` from the user's global git configuration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GitIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

/// `--global`, or `--file <file>` (tests never touch the real global configuration).
fn scope(file: Option<&Path>) -> Vec<String> {
    match file {
        Some(f) => vec!["--file".into(), f.to_string_lossy().into_owned()],
        None => vec!["--global".into()],
    }
}

/// The global identity. Profile overrides (`-c user.name=…`) do not apply to a scoped read.
pub fn global_identity(git: &Git, file: Option<&Path>) -> Result<GitIdentity> {
    let get = |key: &str| -> Result<Option<String>> {
        let mut args = vec!["config".to_string()];
        args.extend(scope(file));
        args.extend(["--get".into(), key.into()]);
        let (code, out) = git.command(args).run_unchecked()?;
        Ok((code == Some(0))
            .then(|| out.stdout.trim().to_string())
            .filter(|s| !s.is_empty()))
    };
    Ok(GitIdentity {
        name: get("user.name")?,
        email: get("user.email")?,
    })
}

/// Writes `user.name` and `user.email` to the global configuration.
pub fn set_global_identity(git: &Git, file: Option<&Path>, name: &str, email: &str) -> Result<()> {
    let (name, email) = (name.trim(), email.trim());
    let bad = |s: &str| s.is_empty() || s.len() > 200 || s.chars().any(char::is_control);
    if bad(name) || bad(email) || !email.contains('@') || email.contains(['<', '>']) {
        return Err(Error::InvalidInput(
            "a git identity needs a name and an email address".into(),
        ));
    }
    for (key, value) in [("user.name", name), ("user.email", email)] {
        let mut args = vec!["config".to_string()];
        args.extend(scope(file));
        args.extend([key.to_string(), value.to_string()]);
        git.command(args).run()?;
    }
    Ok(())
}

/// One commit of the demo history: files to write, message, author, hours before now.
struct Step {
    files: &'static [(&'static str, &'static str)],
    message: &'static str,
    author: usize,
    hours_ago: i64,
}

const AUTHORS: [(&str, &str); 4] = [
    ("Ada Lovegood", "ada@example.com"),
    ("Brook Ito", "brook@example.com"),
    ("Cyrus Vale", "cyrus@example.com"),
    ("Dana Okafor", "dana@example.com"),
];

const README: &str = "# Orchard\n\nA tiny task list, used by the Arbor guided tour.\n";

/// Builds the demo repository in `dir`, or returns it when it is already there. Commits,
/// branches, a merge, tags and uncommitted changes, all dated relative to now so the graph
/// looks alive. Nothing is fetched and no hook runs.
pub fn create_demo(git: &Git, dir: &Path) -> Result<PathBuf> {
    if dir.join(".git").exists() {
        return Ok(dir.to_path_buf());
    }
    if dir.exists() && std::fs::read_dir(dir)?.next().is_some() {
        return Err(Error::InvalidInput(format!(
            "the folder is not empty: {}",
            dir.display()
        )));
    }
    std::fs::create_dir_all(dir)?;
    let result = build_demo(git, dir);
    if result.is_err() {
        let _ = std::fs::remove_dir_all(dir);
    }
    result.map(|()| dir.to_path_buf())
}

fn build_demo(git: &Git, dir: &Path) -> Result<()> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    // Every command: no signing, no hooks, no line-ending rewrite, a fixed identity.
    let run = |args: &[&str], author: usize, hours_ago: i64| -> Result<()> {
        let (name, email) = AUTHORS[author];
        let date = format!("{} +0000", now - hours_ago * 3600);
        let mut all = vec![
            "-c",
            "commit.gpgsign=false",
            "-c",
            "tag.gpgsign=false",
            "-c",
            "core.autocrlf=false",
            "-c",
            "core.hooksPath=.arbor-no-hooks",
        ];
        all.extend_from_slice(args);
        git.command(all)
            .cwd(dir)
            .env("GIT_AUTHOR_NAME", name)
            .env("GIT_AUTHOR_EMAIL", email)
            .env("GIT_AUTHOR_DATE", &date)
            .env("GIT_COMMITTER_NAME", name)
            .env("GIT_COMMITTER_EMAIL", email)
            .env("GIT_COMMITTER_DATE", &date)
            .run()?;
        Ok(())
    };
    let commit = |step: &Step| -> Result<()> {
        for (file, content) in step.files {
            let path = dir.join(file);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(path, content)?;
        }
        run(&["add", "-A"], step.author, step.hours_ago)?;
        run(
            &["commit", "-q", "--no-verify", "-m", step.message],
            step.author,
            step.hours_ago,
        )
    };

    run(&["init", "-q"], 0, 0)?;
    run(&["symbolic-ref", "HEAD", "refs/heads/main"], 0, 0)?;
    for step in [
        Step {
            files: &[("README.md", README)],
            message: "chore: start the project",
            author: 0,
            hours_ago: 240,
        },
        Step {
            files: &[("src/tasks.ts", TASKS_V1)],
            message: "feat(tasks): add a task list",
            author: 0,
            hours_ago: 200,
        },
        Step {
            files: &[("src/tasks.ts", TASKS_V2)],
            message: "feat(tasks): mark tasks as done",
            author: 1,
            hours_ago: 170,
        },
    ] {
        commit(&step)?;
    }
    run(&["tag", "-a", "v0.1.0", "-m", "First release"], 1, 168)?;

    run(&["switch", "-q", "-c", "feature/due-dates"], 2, 150)?;
    commit(&Step {
        files: &[("src/due.ts", DUE_V1)],
        message: "feat(due): store a due date on tasks",
        author: 2,
        hours_ago: 150,
    })?;
    commit(&Step {
        files: &[("src/due.ts", DUE_V2)],
        message: "feat(due): sort tasks by due date",
        author: 2,
        hours_ago: 120,
    })?;

    run(&["switch", "-q", "main"], 0, 110)?;
    commit(&Step {
        files: &[("src/tasks.ts", TASKS_V3)],
        message: "fix(tasks): trim task titles",
        author: 3,
        hours_ago: 110,
    })?;
    run(
        &[
            "merge",
            "-q",
            "--no-ff",
            "--no-verify",
            "-m",
            "Merge branch 'feature/due-dates'",
            "feature/due-dates",
        ],
        0,
        96,
    )?;
    run(&["tag", "-a", "v0.2.0", "-m", "Due dates"], 0, 95)?;

    run(&["switch", "-q", "-c", "fix/empty-title"], 3, 70)?;
    commit(&Step {
        files: &[("src/tasks.ts", TASKS_FIX)],
        message: "fix(tasks): refuse empty titles",
        author: 3,
        hours_ago: 70,
    })?;

    run(&["switch", "-q", "main"], 0, 60)?;
    run(&["switch", "-q", "-c", "feature/tags"], 1, 48)?;
    commit(&Step {
        files: &[("src/tags.ts", TAGS_V1)],
        message: "feat(tags): tag tasks",
        author: 1,
        hours_ago: 48,
    })?;
    commit(&Step {
        files: &[("src/tags.ts", TAGS_V2)],
        message: "feat(tags): filter tasks by tag",
        author: 1,
        hours_ago: 30,
    })?;

    run(&["switch", "-q", "main"], 0, 20)?;
    commit(&Step {
        files: &[("docs/shortcuts.md", SHORTCUTS)],
        message: "docs: list the keyboard shortcuts",
        author: 0,
        hours_ago: 20,
    })?;

    // Work in progress, for the staging area: one changed file, one new file.
    std::fs::write(dir.join("src/tasks.ts"), TASKS_WIP)?;
    std::fs::write(dir.join("notes.md"), NOTES)?;
    Ok(())
}

const TASKS_V1: &str = "export interface Task {\n  title: string;\n}\n\nexport const tasks: Task[] = [];\n\nexport function add(title: string) {\n  tasks.push({ title });\n}\n";
const TASKS_V2: &str = "export interface Task {\n  title: string;\n  done: boolean;\n}\n\nexport const tasks: Task[] = [];\n\nexport function add(title: string) {\n  tasks.push({ title, done: false });\n}\n\nexport function complete(task: Task) {\n  task.done = true;\n}\n";
const TASKS_V3: &str = "export interface Task {\n  title: string;\n  done: boolean;\n}\n\nexport const tasks: Task[] = [];\n\nexport function add(title: string) {\n  tasks.push({ title: title.trim(), done: false });\n}\n\nexport function complete(task: Task) {\n  task.done = true;\n}\n";
const TASKS_FIX: &str = "export interface Task {\n  title: string;\n  done: boolean;\n}\n\nexport const tasks: Task[] = [];\n\nexport function add(title: string) {\n  const clean = title.trim();\n  if (!clean) throw new Error(\"A task needs a title\");\n  tasks.push({ title: clean, done: false });\n}\n\nexport function complete(task: Task) {\n  task.done = true;\n}\n";
const TASKS_WIP: &str = "export interface Task {\n  title: string;\n  done: boolean;\n}\n\nexport const tasks: Task[] = [];\n\nexport function add(title: string) {\n  tasks.push({ title: title.trim(), done: false });\n}\n\nexport function complete(task: Task) {\n  task.done = true;\n}\n\nexport function remaining() {\n  return tasks.filter((t) => !t.done).length;\n}\n";
const DUE_V1: &str =
    "import type { Task } from \"./tasks\";\n\nexport type Dated = Task & { due?: Date };\n";
const DUE_V2: &str = "import type { Task } from \"./tasks\";\n\nexport type Dated = Task & { due?: Date };\n\nexport function byDueDate(a: Dated, b: Dated) {\n  return (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity);\n}\n";
const TAGS_V1: &str = "export type Tagged = { tags: string[] };\n";
const TAGS_V2: &str = "export type Tagged = { tags: string[] };\n\nexport function withTag<T extends Tagged>(list: T[], tag: string) {\n  return list.filter((t) => t.tags.includes(tag));\n}\n";
const SHORTCUTS: &str = "# Shortcuts\n\n- `N`: new task\n- `Space`: mark done\n";
const NOTES: &str = "Ideas: reminders, sharing a list.\n";
