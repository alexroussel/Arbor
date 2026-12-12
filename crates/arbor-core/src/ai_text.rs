//! Text written by the local AI model: prompts, diff preparation and answer cleanup.
//!
//! Every request goes through [`crate::ai::chat`], so the host rules of ADR-034 apply.

use std::path::Path;

use serde::{Deserialize, Serialize};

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
    // Drop a fence around the whole answer; fences inside it are kept (code in Markdown).
    let mut lines: Vec<&str> = text.trim().lines().collect();
    if lines
        .first()
        .is_some_and(|l| l.trim_start().starts_with("```"))
    {
        lines.remove(0);
        if lines.last().is_some_and(|l| l.trim() == "```") {
            lines.pop();
        }
    }
    let mut text = lines.join("\n").trim().to_string();
    for label in ["commit message:", "message:", "summary:", "title:"] {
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

/// Something else the model can write.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AiRequest {
    /// A one-line message for a stash of every local change.
    StashMessage,
    /// What a commit does and why.
    #[serde(rename_all = "camelCase")]
    ExplainCommit { sha: String },
    /// What the commits `from..=to` do together (`from` is the oldest one).
    #[serde(rename_all = "camelCase")]
    ExplainRange { from: String, to: String },
    /// Title and description of a pull request merging `head` into `base`.
    #[serde(rename_all = "camelCase")]
    PullRequest { base: String, head: String },
    /// Merged lines for conflict number `index` (from 0) of the conflicted file `path`.
    #[serde(rename_all = "camelCase")]
    ConflictHunk { path: String, index: u32 },
}

/// Lines of the file kept around a conflict so the model sees where it is.
const CONFLICT_CONTEXT: usize = 20;

/// Prompt parts for conflict `index` of `path`.
#[allow(clippy::type_complexity)]
fn conflict_request(
    git: &Git,
    repo: &Path,
    path: &str,
    index: usize,
) -> Result<(String, String, Vec<String>, Vec<String>, Vec<String>)> {
    use crate::conflict::{conflict_file, MergeRegion};
    let file = conflict_file(git, repo, path)?;
    let conflicts: Vec<usize> = file
        .regions
        .iter()
        .enumerate()
        .filter(|(_, r)| matches!(r, MergeRegion::Conflict { .. }))
        .map(|(i, _)| i)
        .collect();
    let Some(&at) = conflicts.get(index) else {
        return Err(Error::InvalidInput(format!(
            "{path} has no conflict number {}",
            index + 1
        )));
    };
    let lines_of = |r: &MergeRegion| -> Vec<String> {
        match r {
            MergeRegion::Same { lines } => lines.clone(),
            // Other conflicts are shown from our side only.
            MergeRegion::Conflict { ours, .. } => ours.clone(),
        }
    };
    let before: Vec<String> = file.regions[..at].iter().flat_map(lines_of).collect();
    let after: Vec<String> = file.regions[at + 1..].iter().flat_map(lines_of).collect();
    let before = &before[before.len().saturating_sub(CONFLICT_CONTEXT)..];
    let after = &after[..after.len().min(CONFLICT_CONTEXT)];
    let MergeRegion::Conflict { ours, base, theirs } = &file.regions[at] else {
        unreachable!("index points at a conflict");
    };
    let block = |lines: &[String]| -> String {
        let mut out = String::new();
        for l in lines {
            out.push_str(l);
            out.push('\n');
        }
        out
    };
    let system = "You resolve one git merge conflict. Both sides changed the same lines: \
                  OURS (the current branch) and THEIRS (the incoming branch), starting from \
                  BASE. Write the lines that replace the conflict so that the changes of both \
                  sides are kept whenever they are compatible: a side's change is everything \
                  it did to BASE. Reply with those replacement lines only, with the file's \
                  indentation. Do not repeat the lines before or after the conflict. No \
                  conflict markers, no explanation, no code fences."
        .to_string();
    let base_text = if base.is_empty() {
        "(no common ancestor)\n".to_string()
    } else {
        block(base)
    };
    let user = format!(
        "File: {path}\n\n--- lines before the conflict (do not repeat) ---\n{}\
         --- lines after the conflict (do not repeat) ---\n{}\
         --- base ---\n{}--- ours (current branch) ---\n{}--- theirs (incoming) ---\n{}\n\
         Write the merged lines that replace the conflict.",
        block(before),
        block(after),
        base_text,
        block(ours),
        block(theirs),
    );
    let mut sides = ours.clone();
    sides.extend(theirs.iter().cloned());
    Ok((system, user, before.to_vec(), after.to_vec(), sides))
}

/// Removes the lines of context a model repeats around its merged lines: a start that
/// matches the end of `before` and an end that matches the start of `after`.
fn drop_echoed_context(text: &str, before: &[String], after: &[String]) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let same = |a: &str, b: &str| a.trim() == b.trim();
    // Longest k such that the first k answer lines are the last k context lines.
    let head = (1..=before.len().min(lines.len()))
        .rev()
        .find(|&k| {
            lines[..k]
                .iter()
                .zip(&before[before.len() - k..])
                .all(|(a, b)| same(a, b))
                // Blank lines alone are not an echo.
                && lines[..k].iter().any(|l| !l.trim().is_empty())
        })
        .unwrap_or(0);
    let rest = &lines[head..];
    let tail = (1..=after.len().min(rest.len()))
        .rev()
        .find(|&k| {
            rest[rest.len() - k..]
                .iter()
                .zip(&after[..k])
                .all(|(a, b)| same(a, b))
                && rest[rest.len() - k..].iter().any(|l| !l.trim().is_empty())
        })
        .unwrap_or(0);
    rest[..rest.len() - tail].join("\n")
}

/// Models often start their answer with one space too many (a tokenizer habit): it is
/// removed when the first line then has the indentation of one of the conflict's lines.
fn fix_first_indent(text: String, sides: &[&[String]]) -> String {
    let indent = |l: &str| l.len() - l.trim_start_matches([' ', '\t']).len();
    let Some(first) = text.lines().next() else {
        return text;
    };
    let Some(rest) = first.strip_prefix(' ') else {
        return text;
    };
    let wanted = indent(rest);
    let known = sides
        .iter()
        .flat_map(|s| s.iter())
        .filter(|l| !l.trim().is_empty())
        .map(|l| indent(l))
        .collect::<Vec<_>>();
    if !known.contains(&indent(first)) && known.contains(&wanted) {
        text[1..].to_string()
    } else {
        text
    }
}

/// Merged lines from a model answer: one fence around the code is removed and conflict
/// markers are refused.
pub fn read_merged_lines(answer: &str) -> Result<String> {
    // Unlike prose, code keeps its indentation and any "label:" it starts with.
    let mut text = answer.to_string();
    while let Some(start) = text.find("<think>") {
        match text[start..].find("</think>") {
            Some(end) => text.replace_range(start..start + end + "</think>".len(), ""),
            None => text.truncate(start),
        }
    }
    let mut lines: Vec<&str> = text.lines().collect();
    while lines.first().is_some_and(|l| l.trim().is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    if lines
        .first()
        .is_some_and(|l| l.trim_start().starts_with("```"))
    {
        lines.remove(0);
        if lines.last().is_some_and(|l| l.trim() == "```") {
            lines.pop();
        }
    }
    let text = lines.join("\n");
    if text.lines().any(|l| {
        ["<<<<<<<", "=======", ">>>>>>>", "|||||||"]
            .iter()
            .any(|m| l.starts_with(m))
    }) {
        return Err(Error::Http(
            "the model answered with conflict markers".into(),
        ));
    }
    Ok(text)
}

/// Text written by the model.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AiAnswer {
    /// First line (stash message, pull request title); empty for explanations.
    pub title: String,
    /// Markdown body.
    pub text: String,
    pub omitted: Vec<OmittedFile>,
    pub truncated: Vec<String>,
}

fn validate_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
    }
    Ok(())
}

const DIFF_FLAGS: [&str; 4] = [
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--find-renames",
];

fn git_text(git: &Git, repo: &Path, args: &[&str]) -> Result<String> {
    Ok(git.command(args).cwd(repo).run()?.stdout)
}

fn subjects_of(git: &Git, repo: &Path, range: &str) -> Result<Vec<String>> {
    Ok(git_text(
        git,
        repo,
        &["log", "--no-merges", "-n", "60", "--format=%s", range],
    )?
    .lines()
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .map(String::from)
    .collect())
}

fn bullet_list(title: &str, items: &[String]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let mut out = format!("{title}:\n");
    for item in items {
        out.push_str(&format!("- {item}\n"));
    }
    out
}

fn omitted_list(diff: &PreparedDiff) -> String {
    let items: Vec<String> = diff
        .omitted
        .iter()
        .map(|f| {
            let why = match f.reason {
                OmitReason::Lockfile => "lock file",
                OmitReason::Generated => "generated",
                OmitReason::Binary => "binary",
            };
            format!("{} ({why})", f.path)
        })
        .collect();
    bullet_list("Also changed (content not shown)", &items)
}

const SAME_LANGUAGE: &str = " Write in the same language as the commit messages.";

/// The system prompt, the user prompt, the diff and the answer settings of `request`.
fn build_request(
    git: &Git,
    repo: &Path,
    request: &AiRequest,
) -> Result<(String, String, PreparedDiff, ChatOptions)> {
    let short = ChatOptions {
        max_tokens: 120,
        temperature: 0.2,
        context: 12_288,
    };
    let long = ChatOptions {
        max_tokens: 900,
        temperature: 0.3,
        context: 12_288,
    };
    Ok(match request {
        AiRequest::StashMessage => {
            let has_head = git
                .command(["rev-parse", "-q", "--verify", "HEAD"])
                .cwd(repo)
                .run()
                .is_ok();
            let mut args = vec!["diff"];
            args.extend(DIFF_FLAGS);
            if has_head {
                args.push("HEAD");
            } else {
                args.push("--cached");
            }
            let raw = git_text(git, repo, &args)?;
            let untracked: Vec<String> = git_text(
                git,
                repo,
                &["ls-files", "--others", "--exclude-standard", "-z"],
            )?
            .split('\0')
            .filter(|p| !p.is_empty())
            .take(50)
            .map(String::from)
            .collect();
            if raw.trim().is_empty() && untracked.is_empty() {
                return Err(Error::InvalidInput("there are no local changes".into()));
            }
            let diff = prepare_diff(&raw, DIFF_BUDGET);
            let system = "You name git stashes. Reply with one line of at most 60 characters \
                          saying what the work in progress is about, like a short commit \
                          summary without a type prefix. No quotes, no preamble."
                .to_string();
            let user = format!(
                "{}{}\nLocal changes:\n{}",
                bullet_list("New files", &untracked),
                omitted_list(&diff),
                diff.text
            );
            (system, user, diff, short)
        }
        AiRequest::ExplainCommit { sha } => {
            validate_rev(sha)?;
            let message = git_text(git, repo, &["log", "-1", "--format=%B", sha])?;
            let mut args = vec!["show", "--format=", "--first-parent", "-m"];
            args.extend(DIFF_FLAGS);
            args.push(sha);
            let diff = prepare_diff(&git_text(git, repo, &args)?, DIFF_BUDGET);
            let system = format!(
                "You explain git commits to a developer reviewing them. Reply in Markdown: one \
                 sentence on what the commit does and why, then a short bullet list of the \
                 notable changes, then any risk worth checking (only if there is one). Be \
                 concrete and brief; do not repeat the diff.{SAME_LANGUAGE}"
            );
            let user = format!(
                "Commit message:\n{}\n\n{}\nChanges:\n{}",
                message.trim(),
                omitted_list(&diff),
                diff.text
            );
            (system, user, diff, long)
        }
        AiRequest::ExplainRange { from, to } => {
            validate_rev(from)?;
            validate_rev(to)?;
            let base = crate::commit::range_base(git, repo, from);
            let subjects = subjects_of(git, repo, &format!("{base}..{to}"))
                .or_else(|_| subjects_of(git, repo, to))?;
            let mut args = vec!["diff"];
            args.extend(DIFF_FLAGS);
            args.extend([base.as_str(), to.as_str()]);
            let diff = prepare_diff(&git_text(git, repo, &args)?, DIFF_BUDGET);
            let system = format!(
                "You explain a series of git commits to a developer. Reply in Markdown: one or \
                 two sentences on what the series achieves, then a short bullet list of the \
                 main changes, then any risk worth checking (only if there is one). Be concrete \
                 and brief.{SAME_LANGUAGE}"
            );
            let user = format!(
                "{}{}\nCombined changes:\n{}",
                bullet_list("Commits, newest first", &subjects),
                omitted_list(&diff),
                diff.text
            );
            (system, user, diff, long)
        }
        AiRequest::ConflictHunk { .. } => unreachable!("handled by write"),
        AiRequest::PullRequest { base, head } => {
            validate_rev(base)?;
            validate_rev(head)?;
            let merge_base = git_text(git, repo, &["merge-base", base, head])?
                .trim()
                .to_string();
            let subjects = subjects_of(git, repo, &format!("{merge_base}..{head}"))?;
            if subjects.is_empty() {
                return Err(Error::InvalidInput(format!(
                    "{head} has no commits that are not in {base}"
                )));
            }
            let mut args = vec!["diff"];
            args.extend(DIFF_FLAGS);
            args.extend([merge_base.as_str(), head.as_str()]);
            let diff = prepare_diff(&git_text(git, repo, &args)?, DIFF_BUDGET);
            let system = format!(
                "You write pull request descriptions. Reply with the title on the first line \
                 (at most 72 characters, no prefix like 'Title:'), a blank line, then the \
                 description in Markdown: a short paragraph on what changes and why, then a \
                 bullet list of the main changes, then how to test it when that is clear from \
                 the changes. No code fences around the whole answer.{SAME_LANGUAGE}"
            );
            let user = format!(
                "Branch {head} into {base}.\n{}{}\nChanges:\n{}",
                bullet_list("Commits, newest first", &subjects),
                omitted_list(&diff),
                diff.text
            );
            (system, user, diff, long)
        }
    })
}

/// Writes what `request` asks for; `on_text` gets the answer as it streams.
pub fn write(
    git: &Git,
    repo: &Path,
    provider: &AiProvider,
    model: &str,
    request: &AiRequest,
    cancel: &CancelToken,
    on_text: impl FnMut(&str),
) -> Result<AiAnswer> {
    if let AiRequest::ConflictHunk { path, index } = request {
        let (system, user, before, after, sides) =
            conflict_request(git, repo, path, *index as usize)?;
        let messages = [
            ChatMessage {
                role: "system",
                content: system,
            },
            ChatMessage {
                role: "user",
                content: user,
            },
        ];
        let options = ChatOptions {
            max_tokens: 1200,
            temperature: 0.1,
            context: 8_192,
        };
        let answer = ai::chat(provider, model, &messages, options, cancel, on_text)?;
        return Ok(AiAnswer {
            title: String::new(),
            text: fix_first_indent(
                drop_echoed_context(&read_merged_lines(&answer)?, &before, &after),
                &[&sides],
            ),
            omitted: Vec::new(),
            truncated: Vec::new(),
        });
    }
    let (system, user, diff, options) = build_request(git, repo, request)?;
    let messages = [
        ChatMessage {
            role: "system",
            content: system,
        },
        ChatMessage {
            role: "user",
            content: user,
        },
    ];
    let answer = ai::chat(provider, model, &messages, options, cancel, on_text)?;
    let (title, text) = match request {
        AiRequest::StashMessage => {
            let (title, _) = split_message(&answer);
            (title.trim_end_matches('.').to_string(), String::new())
        }
        AiRequest::PullRequest { .. } => split_message(&answer),
        _ => (String::new(), clean_answer(&answer)),
    };
    if title.is_empty() && text.is_empty() {
        return Err(Error::Http("the model returned an empty answer".into()));
    }
    Ok(AiAnswer {
        title,
        text,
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
    fn echoed_context_is_dropped() {
        let v = |s: &[&str]| s.iter().map(|l| l.to_string()).collect::<Vec<_>>();
        let before = v(&["fn a() {", "  let x = 1;"]);
        let after = v(&["}", ""]);
        assert_eq!(
            drop_echoed_context(" fn a() {\n  let x = 1;\n  let y = 2;\n}", &before, &after),
            "  let y = 2;"
        );
        assert_eq!(
            drop_echoed_context("  let y = 2;", &before, &after),
            "  let y = 2;"
        );
        let sides = v(&["  a();", "    b();"]);
        assert_eq!(
            fix_first_indent("   a();\n  c();".into(), &[&sides]),
            "  a();\n  c();"
        );
        assert_eq!(fix_first_indent("    b();".into(), &[&sides]), "    b();");
        assert_eq!(fix_first_indent(" x".into(), &[&sides]), " x");
        // A merged line equal to a context line in the middle is kept.
        assert_eq!(
            drop_echoed_context("}\n  z();", &before, &after),
            "}\n  z();"
        );
    }

    #[test]
    fn merged_lines_keep_indentation_and_refuse_markers() {
        assert_eq!(
            read_merged_lines("<think>x</think>\n```js\n    summary: 1,\n  b();\n```\n").unwrap(),
            "    summary: 1,\n  b();"
        );
        assert_eq!(read_merged_lines("  a\n").unwrap(), "  a");
        assert!(read_merged_lines("<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs").is_err());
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
