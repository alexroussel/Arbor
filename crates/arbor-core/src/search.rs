//! Commit search over a laid-out graph.
//!
//! Query syntax (terms are ANDed, case-insensitive):
//!
//! | term                 | matches                                             |
//! |----------------------|-----------------------------------------------------|
//! | `word`               | message, author name/email or SHA prefix            |
//! | `"two words"`        | the exact phrase, same fields                       |
//! | `message:fix`        | commit message                                      |
//! | `author:ada`         | author name or email                                |
//! | `@me`                | commits by the configured `user.email`              |
//! | `sha:1a2b`           | SHA prefix                                          |
//! | `file:src/app.ts`    | commits touching that path (`git log -- <path>`)    |
//! | `change:todo`        | commits adding/removing that text (`git log -S`)    |
//! | `type:stash`         | stash entries (`type:merge` for merges)             |
//! | `after:2024-01-31`   | author date on or after that day (UTC)              |
//! | `before:2024-01-31`  | author date before that day (UTC)                   |

use std::collections::HashSet;
use std::path::Path;

use crate::git_exec::Git;
use crate::graph::{Graph, NodeKind};
use crate::{Error, Result};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SearchQuery {
    pub text: Vec<String>,
    pub message: Vec<String>,
    pub author: Vec<String>,
    pub sha: Vec<String>,
    pub file: Vec<String>,
    pub change: Vec<String>,
    pub kind: Option<NodeKind>,
    pub after: Option<i64>,
    pub before: Option<i64>,
    pub me: bool,
}

impl SearchQuery {
    pub fn is_empty(&self) -> bool {
        *self == SearchQuery::default()
    }
}

/// Splits on whitespace, keeping `"quoted phrases"` (also after a `key:` prefix) together.
fn tokens(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for ch in input.chars() {
        match ch {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Parses `YYYY-MM-DD` into a Unix timestamp at 00:00 UTC.
pub fn parse_day(s: &str) -> Option<i64> {
    let mut it = s.split('-');
    let y: i64 = it.next()?.parse().ok()?;
    let m: i64 = it.next()?.parse().ok()?;
    let d: i64 = it.next()?.parse().ok()?;
    if it.next().is_some() || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Days from civil (Howard Hinnant's algorithm).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some((era * 146_097 + doe - 719_468) * 86_400)
}

pub fn parse(input: &str) -> Result<SearchQuery> {
    let mut q = SearchQuery::default();
    for tok in tokens(input) {
        let lower = tok.to_lowercase();
        if lower == "@me" {
            q.me = true;
            continue;
        }
        let Some((key, value)) = lower.split_once(':') else {
            q.text.push(lower);
            continue;
        };
        let original_value = &tok[key.len() + 1..];
        if value.is_empty() {
            continue;
        }
        let bad_date = || Error::InvalidInput(format!("invalid date: {value} (use YYYY-MM-DD)"));
        match key {
            "message" | "msg" => q.message.push(value.to_string()),
            "author" => q.author.push(value.to_string()),
            "sha" | "commit" => q.sha.push(value.to_string()),
            // Paths and pickaxe text keep their case: git matches them exactly.
            "file" | "path" => q.file.push(original_value.to_string()),
            "change" => q.change.push(original_value.to_string()),
            "type" => {
                q.kind = match value {
                    "stash" => Some(NodeKind::Stash),
                    "merge" => Some(NodeKind::Merge),
                    "commit" => Some(NodeKind::Commit),
                    _ => return Err(Error::InvalidInput(format!("unknown type: {value}"))),
                }
            }
            "after" | "since" => q.after = Some(parse_day(value).ok_or_else(bad_date)?),
            "before" | "until" => q.before = Some(parse_day(value).ok_or_else(bad_date)?),
            // Not a known key (e.g. a URL or `fix:` in a message): plain text.
            _ => q.text.push(lower),
        }
    }
    Ok(q)
}

/// SHAs of commits selected by a `git log` filter (`-- path` or `-S text`), over all refs.
fn git_log_filter(git: &Git, repo: &Path, args: &[&str]) -> Result<HashSet<String>> {
    let mut cmd = vec!["log", "--all", "--format=%H"];
    cmd.extend_from_slice(args);
    let out = git
        .command(cmd)
        .cwd(repo)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .run()?
        .stdout;
    Ok(out.lines().map(str::to_string).collect())
}

/// Rows matching `query`, in graph order.
pub fn search(graph: &Graph, git: &Git, repo: &Path, query: &SearchQuery) -> Result<Vec<u32>> {
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let me = if query.me {
        let email = git
            .command(["config", "--get", "user.email"])
            .cwd(repo)
            .run()
            .map(|o| o.stdout.trim().to_lowercase())
            .unwrap_or_default();
        if email.is_empty() {
            return Err(Error::InvalidInput("user.email is not configured".into()));
        }
        Some(email)
    } else {
        None
    };
    let mut allowed: Option<HashSet<String>> = None;
    let mut restrict = |set: HashSet<String>| {
        allowed = Some(match allowed.take() {
            Some(a) => a.intersection(&set).cloned().collect(),
            None => set,
        });
    };
    for f in &query.file {
        if f.starts_with('-') {
            return Err(Error::InvalidInput(format!("invalid path: {f}")));
        }
        restrict(git_log_filter(git, repo, &["--", f])?);
    }
    for c in &query.change {
        restrict(git_log_filter(git, repo, &[&format!("-S{c}")])?);
    }

    let index = graph.search_index()?;
    let mut rows = Vec::new();
    for (row, node) in graph.nodes.iter().enumerate() {
        let e = &index[row];
        if let Some(kind) = query.kind {
            if node.kind != kind {
                continue;
            }
        }
        if query.after.is_some_and(|t| e.time < t) || query.before.is_some_and(|t| e.time >= t) {
            continue;
        }
        if me.as_deref().is_some_and(|m| e.email != m) {
            continue;
        }
        if !query.message.iter().all(|m| e.message.contains(m.as_str())) {
            continue;
        }
        if !query
            .author
            .iter()
            .all(|a| e.name.contains(a.as_str()) || e.email.contains(a.as_str()))
        {
            continue;
        }
        if !query.sha.iter().all(|s| e.sha.starts_with(s.as_str())) {
            continue;
        }
        if !query.text.iter().all(|t| {
            e.message.contains(t.as_str())
                || e.name.contains(t.as_str())
                || e.email.contains(t.as_str())
                || (t.len() >= 4 && e.sha.starts_with(t.as_str()))
        }) {
            continue;
        }
        if let Some(a) = &allowed {
            if !a.contains(&e.sha) {
                continue;
            }
        }
        rows.push(row as u32);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_terms() {
        let q = parse(r#"fix "empty state" author:Ada @me sha:1A2B file:src/App.ts type:stash after:2024-01-31"#).unwrap();
        assert_eq!(q.text, ["fix", "empty state"]);
        assert_eq!(q.author, ["ada"]);
        assert!(q.me);
        assert_eq!(q.sha, ["1a2b"]);
        assert_eq!(q.file, ["src/App.ts"]);
        assert_eq!(q.kind, Some(NodeKind::Stash));
        assert_eq!(q.after, Some(1_706_659_200));
        assert!(parse("after:yesterday").is_err());
        assert!(parse("type:octopus").is_err());
        assert_eq!(
            parse("http://example.com").unwrap().text,
            ["http://example.com"]
        );
        assert!(parse("   ").unwrap().is_empty());
    }

    #[test]
    fn parses_days() {
        assert_eq!(parse_day("1970-01-01"), Some(0));
        assert_eq!(parse_day("2000-03-01"), Some(951_868_800));
        assert_eq!(parse_day("2024-02-30").map(|_| ()), Some(()));
        assert_eq!(parse_day("2024-13-01"), None);
        assert_eq!(parse_day("2024-1"), None);
    }
}
