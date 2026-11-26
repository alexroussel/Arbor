//! Shared helpers for integration tests: small repositories built with the git CLI.
#![allow(dead_code)]

use std::path::{Path, PathBuf};

use arbor_core::git_exec::Git;

pub fn git() -> Git {
    Git::default()
}

/// A throwaway repository with deterministic authors and timestamps.
pub struct Fixture {
    _dir: tempfile::TempDir,
    pub path: PathBuf,
    clock: std::cell::Cell<i64>,
}

impl Fixture {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dunce::canonicalize(dir.path()).unwrap().join("repo");
        std::fs::create_dir_all(&path).unwrap();
        let f = Self {
            _dir: dir,
            path,
            clock: std::cell::Cell::new(1_700_000_000),
        };
        f.git(&["init", "-q", "-b", "main"]);
        f.git(&["config", "user.name", "Fixture Bot"]);
        f.git(&["config", "user.email", "fixture@example.invalid"]);
        f.git(&["config", "commit.gpgsign", "false"]);
        f.git(&["config", "tag.gpgsign", "false"]);
        f.git(&["config", "core.autocrlf", "false"]);
        f
    }

    /// Runs git in the repository and returns stdout.
    pub fn git(&self, args: &[&str]) -> String {
        let t = self.clock.get() + 60;
        self.clock.set(t);
        let date = format!("{t} +0000");
        git()
            .command(args)
            .cwd(&self.path)
            .env("GIT_AUTHOR_DATE", &date)
            .env("GIT_COMMITTER_DATE", &date)
            .run()
            .unwrap_or_else(|e| panic!("git {args:?}: {e}"))
            .stdout
    }

    pub fn write(&self, rel: &str, content: &str) {
        let p = self.path.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(p, content).unwrap();
    }

    pub fn read(&self, rel: &str) -> String {
        std::fs::read_to_string(self.path.join(rel)).unwrap()
    }

    /// Writes `rel`, stages everything and commits.
    pub fn commit(&self, rel: &str, content: &str, message: &str) -> String {
        self.write(rel, content);
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", message]);
        self.head()
    }

    pub fn head(&self) -> String {
        self.git(&["rev-parse", "HEAD"]).trim().to_string()
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}
