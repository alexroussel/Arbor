//! Text written by the local AI model: prompts, diff preparation and answer cleanup.
//!
//! Every request goes through [`crate::ai::chat`], so the host rules of ADR-034 apply.

use std::path::Path;

use serde::Serialize;

use crate::ai::{self, AiProvider, ChatMessage, ChatOptions};
use crate::error::{Error, Result};
use crate::git_exec::{CancelToken, Git};

/// Characters of diff sent to the model (about 6–8 k tokens).
pub const DIFF_BUDGET: usize = 24_000;

/// Lock files: long, machine-written and meaningless to a reader.
const LOCKFILES: &[&str] = &[
    "package-lock.json",
    "npm-shrinkwrap.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lockb",
    "bun.lock",
    "Cargo.lock",
    "composer.lock",
    "Gemfile.lock",
    "poetry.lock",
    "Pipfile.lock",
    "uv.lock",
    "go.sum",
    "flake.lock",
    "packages.lock.json",
    "Podfile.lock",
    "pubspec.lock",
    "mix.lock",
];

/// Why a changed file was left out of the prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum OmitReason {
    Lockfile,
    Generated,
    Binary,
}

/// A changed file that was not sent to the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct OmittedFile {
    pub path: String,
    pub reason: OmitReason,
}

/// A diff made ready for a prompt.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PreparedDiff {
    /// Patch text sent to the model, within the budget.
    pub text: String,
    /// Files sent (whole or cut).
    pub files: Vec<String>,
    /// Files left out, only named in the prompt.
    pub omitted: Vec<OmittedFile>,
    /// Files whose patch was cut to fit the budget.
    pub truncated: Vec<String>,
}

/// Whether `path` is a lock file or a generated file.
pub fn omit_reason(path: &str) -> Option<OmitReason> {
    let name = path.rsplit('/').next().unwrap_or(path);
    if LOCKFILES.contains(&name) {
        return Some(OmitReason::Lockfile);
    }
    let lower = name.to_ascii_lowercase();
    let generated = lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
        || lower.ends_with(".map")
        || lower.ends_with(".snap")
        || lower.ends_with(".pb.go")
        || lower.ends_with("_pb2.py")
        || lower.ends_with(".g.dart")
        || lower.ends_with(".designer.cs")
        || path
            .split('/')
            .any(|d| d == "node_modules" || d == "vendor");
    generated.then_some(OmitReason::Generated)
}

/// Splits a `git diff` output into `(path, block)` per file.
fn split_files(diff: &str) -> Vec<(String, String)> {
    let mut files: Vec<(String, String)> = Vec::new();
    for line in diff.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            // "a/<path> b/<path>": the new path is the second half (paths may contain spaces).
            let rest = rest.trim_end();
            let path = rest
                .rfind(" b/")
                .map(|i| &rest[i + 3..])
                .unwrap_or(rest)
                .to_string();
            files.push((path, String::new()));
        }
        if let Some((_, block)) = files.last_mut() {
            block.push_str(line);
        }
    }
    files
}

/// Cuts `block` to about `limit` characters at a line boundary.
fn cut(block: &str, limit: usize) -> String {
    if block.len() <= limit {
        return block.to_string();
    }
    let mut out = String::new();
    let mut kept = 0;
    let total = block.lines().count();
    for line in block.split_inclusive('\n') {
        if out.len() + line.len() > limit {
            break;
        }
        out.push_str(line);
        kept += 1;
    }
    out.push_str(&format!("[… {} more lines not shown]\n", total - kept));
    out
}

/// Leaves out lock, generated and binary files, then shares `budget` between the others:
/// small patches are sent whole, the largest are cut to equal shares.
pub fn prepare_diff(diff: &str, budget: usize) -> PreparedDiff {
    let mut prepared = PreparedDiff::default();
    let mut kept: Vec<(String, String)> = Vec::new();
    for (path, block) in split_files(diff) {
        let binary = block
            .lines()
            .any(|l| l.starts_with("Binary files ") || l == "GIT binary patch");
        let reason = omit_reason(&path).or(binary.then_some(OmitReason::Binary));
        match reason {
            Some(reason) => prepared.omitted.push(OmittedFile { path, reason }),
            None => kept.push((path, block)),
        }
    }
    // Water-filling: whatever small files leave unused goes to the larger ones.
    let mut order: Vec<usize> = (0..kept.len()).collect();
    order.sort_by_key(|&i| kept[i].1.len());
    let mut limits = vec![0; kept.len()];
    let mut left = budget;
    for (n, &i) in order.iter().enumerate() {
        let share = left / (kept.len() - n);
        limits[i] = kept[i].1.len().min(share);
        left -= limits[i];
    }
    for (i, (path, block)) in kept.into_iter().enumerate() {
        if block.len() > limits[i] {
            prepared.truncated.push(path.clone());
        }
        prepared.text.push_str(&cut(&block, limits[i]));
        prepared.files.push(path);
    }
    prepared
}

/// The staged diff (`amend`: everything the amended commit will contain).
pub fn staged_diff(git: &Git, repo: &Path, amend: bool) -> Result<String> {
    let mut args = vec![
        "diff",
        "--cached",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--find-renames",
        "-U3",
    ];
    let has_parent = amend
        && git
            .command(["rev-parse", "-q", "--verify", "HEAD^1"])
            .cwd(repo)
            .run()
            .is_ok();
    if has_parent {
        args.push("HEAD^1");
    }
    let out = git.command(&args).cwd(repo).run()?;
    if out.stdout.trim().is_empty() && amend && !has_parent {
        // Amending the root commit: show it whole.
        return Ok(git
            .command([
                "show",
                "--format=",
                "--no-color",
                "--no-ext-diff",
                "--find-renames",
                "HEAD",
            ])
            .cwd(repo)
            .run()?
            .stdout);
    }
    Ok(out.stdout)
}

/// Subjects of the latest commits of HEAD, newest first.
pub fn recent_subjects(git: &Git, repo: &Path, count: usize) -> Vec<String> {
    git.command([
        "log",
        "-n",
        &count.to_string(),
        "--no-merges",
        "--format=%s",
    ])
    .cwd(repo)
    .run()
    .map(|o| {
        o.stdout
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect()
    })
    .unwrap_or_default()
}

/// `type(scope)!: ` prefix of a Conventional Commits subject.
fn conventional_prefix(subject: &str) -> Option<(&str, Option<&str>)> {
    let colon = subject.find(": ")?;
    let head = subject[..colon].trim_end_matches('!');
    let (kind, scope) = match head.find('(') {
        Some(open) => {
            let scope = head[open + 1..].strip_suffix(')')?;
            (&head[..open], Some(scope))
        }
        None => (head, None),
    };
    let valid =
        !kind.is_empty() && kind.len() <= 12 && kind.chars().all(|c| c.is_ascii_lowercase());
    valid.then_some((kind, scope))
}

/// The repository's commit style, read from its recent subjects.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct CommitStyle {
    pub conventional: bool,
    pub types: Vec<String>,
    pub scopes: Vec<String>,
}

/// Conventional Commits when at least half of the recent subjects follow it.
pub fn commit_style(subjects: &[String]) -> CommitStyle {
    let parsed: Vec<_> = subjects
        .iter()
        .filter_map(|s| conventional_prefix(s))
        .collect();
    let mut style = CommitStyle {
        conventional: !subjects.is_empty() && parsed.len() * 2 >= subjects.len(),
        ..Default::default()
    };
    for (kind, scope) in parsed {
        if !style.types.iter().any(|t| t == kind) {
            style.types.push(kind.to_string());
        }
        if let Some(scope) = scope.filter(|s| !s.is_empty()) {
            if !style.scopes.iter().any(|s| s == scope) {
                style.scopes.push(scope.to_string());
            }
        }
    }
    style
}

/// Messages asking for a commit message for `diff`.
pub fn commit_message_prompt(
    diff: &PreparedDiff,
    branch: Option<&str>,
    subjects: &[String],
) -> Vec<ChatMessage> {
    let style = commit_style(subjects);
    let mut system = String::from(
        "You write git commit messages. Reply with the commit message only: a summary line \
         of at most 72 characters in the imperative mood, then, only when it helps, a blank \
         line and a short body (wrapped at 72 characters) explaining what changed and why. \
         No code fences, no quotes, no preamble.",
    );
    if style.conventional {
        system.push_str(
            " This repository uses Conventional Commits: start the summary with \
             `type(scope): ` or `type: `.",
        );
        if !style.types.is_empty() {
            system.push_str(&format!(" Types used here: {}.", style.types.join(", ")));
        }
        if !style.scopes.is_empty() {
            let scopes: Vec<_> = style.scopes.iter().take(15).cloned().collect();
            system.push_str(&format!(" Scopes used here: {}.", scopes.join(", ")));
        }
    }
    system.push_str(" Write in the same language as the recent commits.");

    let mut user = String::new();
    if let Some(branch) = branch {
        user.push_str(&format!("Branch: {branch}\n"));
    }
    if !subjects.is_empty() {
        user.push_str("Recent commits:\n");
        for s in subjects.iter().take(10) {
            user.push_str(&format!("- {s}\n"));
        }
    }
    if !diff.omitted.is_empty() {
        user.push_str("Also changed (content not shown):\n");
        for f in &diff.omitted {
            let why = match f.reason {
                OmitReason::Lockfile => "lock file",
                OmitReason::Generated => "generated",
                OmitReason::Binary => "binary",
            };
            user.push_str(&format!("- {} ({why})\n", f.path));
        }
    }
    user.push_str("\nStaged changes:\n");
    user.push_str(&diff.text);
    vec![
        ChatMessage {
            role: "system",
            content: system,
        },
        ChatMessage {
            role: "user",
            content: user,
        },
    ]
}

/// Removes what models add around the answer: reasoning blocks, fences, labels, quotes.
pub fn clean_answer(answer: &str) -> String {
    let mut text = answer.to_string();
    // Reasoning models think aloud first.
    while let Some(start) = text.find("<think>") {
        match text[start..].find("</think>") {
            Some(end) => text.replace_range(start..start + end + "</think>".len(), ""),
            None => text.truncate(start),
        }
    }
    let lines: Vec<&str> = text
        .lines()
        .filter(|l| !l.trim_start().starts_with("```"))
        .collect();
    let mut text = lines.join("\n").trim().to_string();
    for label in ["commit message:", "message:", "summary:"] {
        if text.len() >= label.len() && text[..label.len()].eq_ignore_ascii_case(label) {
            text = text[label.len()..].trim_start().to_string();
        }
    }
    text
}

/// A suggested commit message.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CommitMessage {
    pub summary: String,
    pub description: String,
    /// Changed files the model did not see.
    pub omitted: Vec<OmittedFile>,
    /// Files the model only saw in part.
    pub truncated: Vec<String>,
}

/// Splits a cleaned answer into summary and body.
pub fn split_message(answer: &str) -> (String, String) {
    let text = clean_answer(answer);
    let mut lines = text.lines();
    let summary = lines
        .by_ref()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or_default()
        .trim_matches(|c| c == '"' || c == '`' || c == '*')
        .trim()
        .to_string();
    let body = lines.collect::<Vec<_>>().join("\n").trim().to_string();
    (summary, body)
}

/// Writes a commit message for the staged changes; `on_text` gets the answer as it streams.
pub fn commit_message(
    git: &Git,
    repo: &Path,
    provider: &AiProvider,
    model: &str,
    amend: bool,
    cancel: &CancelToken,
    on_text: impl FnMut(&str),
) -> Result<CommitMessage> {
    let raw = staged_diff(git, repo, amend)?;
    if raw.trim().is_empty() {
        return Err(Error::InvalidInput("nothing is staged".into()));
    }
    let diff = prepare_diff(&raw, DIFF_BUDGET);
    let branch = git
        .command(["symbolic-ref", "-q", "--short", "HEAD"])
        .cwd(repo)
        .run()
        .ok()
        .map(|o| o.stdout.trim().to_string())
        .filter(|b| !b.is_empty());
    let subjects = recent_subjects(git, repo, 20);
    let messages = commit_message_prompt(&diff, branch.as_deref(), &subjects);
    let options = ChatOptions {
        max_tokens: 400,
        temperature: 0.2,
        context: 12_288,
    };
    let answer = ai::chat(provider, model, &messages, options, cancel, on_text)?;
    let (summary, description) = split_message(&answer);
    if summary.is_empty() {
        return Err(Error::Http("the model returned an empty message".into()));
    }
    Ok(CommitMessage {
        summary,
        description,
        omitted: diff.omitted,
        truncated: diff.truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn block(path: &str, lines: usize) -> String {
        let mut s = format!(
            "diff --git a/{path} b/{path}\n--- a/{path}\n+++ b/{path}\n@@ -1 +1,{lines} @@\n"
        );
        for i in 0..lines {
            s.push_str(&format!("+line {i}\n"));
        }
        s
    }

    #[test]
    fn lock_generated_and_binary_files_are_left_out() {
        let diff = [
            block("src/main.rs", 3),
            block("Cargo.lock", 50),
            block("web/app.min.js", 5),
            "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n"
                .to_string(),
            block("dir with space/a b.txt", 1),
        ]
        .concat();
        let p = prepare_diff(&diff, 10_000);
        assert_eq!(p.files, ["src/main.rs", "dir with space/a b.txt"]);
        let omitted: Vec<_> = p
            .omitted
            .iter()
            .map(|f| (f.path.as_str(), f.reason))
            .collect();
        assert_eq!(
            omitted,
            [
                ("Cargo.lock", OmitReason::Lockfile),
                ("web/app.min.js", OmitReason::Generated),
                ("logo.png", OmitReason::Binary),
            ]
        );
        assert!(!p.text.contains("Cargo.lock"));
        assert!(p.truncated.is_empty());
    }

    #[test]
    fn the_budget_goes_to_large_files_first_cut() {
        let small = block("small.txt", 2);
        let diff = [
            block("big1.txt", 2000),
            small.clone(),
            block("big2.txt", 2000),
        ]
        .concat();
        let p = prepare_diff(&diff, 4_000);
        assert!(p.text.len() <= 4_000 + 200, "{}", p.text.len());
        assert!(p.text.contains(&small), "small files are sent whole");
        assert_eq!(p.truncated, ["big1.txt", "big2.txt"]);
        assert_eq!(p.text.matches("more lines not shown").count(), 2);
        // Both large files get a similar share.
        let parts: Vec<_> = p.text.split("diff --git").collect();
        let (a, b) = (parts[1].len() as i64, parts[3].len() as i64);
        assert!((a - b).abs() < 100, "{a} vs {b}");
    }

    #[test]
    fn conventional_commits_are_detected() {
        let subjects: Vec<String> = [
            "feat(graph): draw lanes",
            "fix(staging): keep selection",
            "chore: bump deps",
            "Merge branch x",
            "feat!: drop node 18",
        ]
        .map(String::from)
        .to_vec();
        let style = commit_style(&subjects);
        assert!(style.conventional);
        assert_eq!(style.types, ["feat", "fix", "chore"]);
        assert_eq!(style.scopes, ["graph", "staging"]);
        let plain: Vec<String> = ["Add a", "Fix b", "feat: c"].map(String::from).to_vec();
        assert!(!commit_style(&plain).conventional);
        assert!(!commit_style(&[]).conventional);
    }

    #[test]
    fn the_prompt_names_style_and_omitted_files() {
        let diff = prepare_diff(
            &[block("a.rs", 1), block("pnpm-lock.yaml", 9)].concat(),
            9_000,
        );
        let subjects = vec!["feat(core): x".to_string(), "fix(ui): y".to_string()];
        let m = commit_message_prompt(&diff, Some("main"), &subjects);
        assert!(m[0].content.contains("Conventional Commits"));
        assert!(m[0].content.contains("Scopes used here: core, ui."));
        assert!(m[1].content.contains("Branch: main"));
        assert!(m[1].content.contains("- pnpm-lock.yaml (lock file)"));
        assert!(m[1].content.contains("+++ b/a.rs"));
    }

    #[test]
    fn answers_are_cleaned() {
        let (s, d) = split_message(
            "<think>The user changed a file.</think>\n```\nCommit message: \"fix(ui): keep focus\"\n\nThe dialog lost focus.\n```",
        );
        assert_eq!(s, "fix(ui): keep focus");
        assert_eq!(d, "The dialog lost focus.");
        assert_eq!(split_message("**Add tests**").0, "Add tests");
        assert_eq!(split_message("<think>never closed").0, "");
    }
}
