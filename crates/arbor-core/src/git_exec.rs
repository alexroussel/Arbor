//! The single entry point for running the system `git` binary.
//!
//! Every invocation gets `LC_ALL=C` (stable, parseable output) and `GIT_TERMINAL_PROMPT=0`
//! (never block on an interactive prompt), an optional timeout, cooperative cancellation,
//! and streaming of `--progress` lines parsed from stderr.

use std::ffi::{OsStr, OsString};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, RwLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::{Error, Result};

/// Minimum supported git version.
pub const MIN_GIT_VERSION: GitVersion = GitVersion {
    major: 2,
    minor: 40,
    patch: 0,
};

/// Default timeout for local commands. Network commands should pass their own (or none).
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct GitVersion {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
}

impl std::fmt::Display for GitVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.major, self.minor, self.patch)
    }
}

impl GitVersion {
    /// Parses the output of `git --version`, e.g. `git version 2.52.0.windows.1`
    /// or `git version 2.39.3 (Apple Git-146)`.
    pub fn parse(output: &str) -> Option<Self> {
        let rest = output.trim().strip_prefix("git version ")?;
        let token = rest.split_whitespace().next()?;
        let mut parts = token.split('.').map(|p| {
            let digits: String = p.chars().take_while(char::is_ascii_digit).collect();
            digits.parse::<u32>().ok()
        });
        let major = parts.next()??;
        let minor = parts.next().flatten().unwrap_or(0);
        let patch = parts.next().flatten().unwrap_or(0);
        Some(Self {
            major,
            minor,
            patch,
        })
    }
}

/// A cheap, cloneable cancellation flag.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// A progress update parsed from git's stderr.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Progress {
    /// Phase label as printed by git, e.g. `Receiving objects`.
    pub phase: String,
    /// Percentage when git reports one.
    pub percent: Option<u8>,
    /// The raw line (without the `remote: ` prefix).
    pub line: String,
}

impl Progress {
    /// Parses lines like `Receiving objects:  45% (450/1000), 1.2 MiB | 3 MiB/s`.
    pub fn parse(line: &str) -> Option<Self> {
        let line = line.trim();
        if line.is_empty() {
            return None;
        }
        let line = line.strip_prefix("remote: ").unwrap_or(line).trim();
        let (phase, rest) = match line.split_once(':') {
            Some((p, r)) => (p.trim(), r),
            None => (line, ""),
        };
        let percent = rest.split_whitespace().find_map(|tok| {
            tok.strip_suffix('%')
                .and_then(|n| n.parse::<u8>().ok())
                .filter(|n| *n <= 100)
        });
        Some(Self {
            phase: phase.to_string(),
            percent,
            line: line.to_string(),
        })
    }
}

#[derive(Debug, Clone)]
pub struct GitOutput {
    pub stdout: String,
    pub stderr: String,
}

/// Handle to a git executable.
#[derive(Debug, Clone)]
pub struct Git {
    program: PathBuf,
    /// `-c key=value` settings passed to every command (the active profile's identity).
    /// Shared by all clones of this handle.
    overrides: Arc<RwLock<Vec<(String, String)>>>,
}

impl Default for Git {
    fn default() -> Self {
        Self::new("git")
    }
}

impl Git {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            overrides: Arc::default(),
        }
    }

    /// Replaces the configuration every command of this handle (and its clones) runs with,
    /// above every configuration file.
    pub fn set_config_overrides(&self, overrides: Vec<(String, String)>) {
        *self.overrides.write().expect("overrides poisoned") = overrides;
    }

    pub fn config_overrides(&self) -> Vec<(String, String)> {
        self.overrides.read().expect("overrides poisoned").clone()
    }

    pub fn program(&self) -> &Path {
        &self.program
    }

    /// Starts building a command.
    pub fn command<I, S>(&self, args: I) -> GitCommand
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let mut all: Vec<OsString> = Vec::new();
        for (k, v) in self.overrides.read().expect("overrides poisoned").iter() {
            all.push("-c".into());
            all.push(format!("{k}={v}").into());
        }
        all.extend(args.into_iter().map(|a| a.as_ref().to_owned()));
        GitCommand {
            program: self.program.clone(),
            args: all,
            cwd: None,
            env: Vec::new(),
            timeout: Some(DEFAULT_TIMEOUT),
        }
    }

    /// Returns the installed git version, or [`Error::GitNotFound`].
    pub fn version(&self) -> Result<GitVersion> {
        let out = self.command(["--version"]).run().map_err(|e| match e {
            Error::Io(err) if err.kind() == std::io::ErrorKind::NotFound => Error::GitNotFound,
            other => other,
        })?;
        GitVersion::parse(&out.stdout).ok_or(Error::GitNotFound)
    }

    /// Like [`Git::version`] but also enforces [`MIN_GIT_VERSION`].
    pub fn check_version(&self) -> Result<GitVersion> {
        let v = self.version()?;
        if v < MIN_GIT_VERSION {
            return Err(Error::GitTooOld {
                found: v.to_string(),
                minimum: MIN_GIT_VERSION.to_string(),
            });
        }
        Ok(v)
    }
}

#[derive(Debug, Clone)]
pub struct GitCommand {
    program: PathBuf,
    args: Vec<OsString>,
    cwd: Option<PathBuf>,
    env: Vec<(OsString, OsString)>,
    timeout: Option<Duration>,
}

impl GitCommand {
    pub fn cwd(mut self, dir: impl Into<PathBuf>) -> Self {
        self.cwd = Some(dir.into());
        self
    }

    pub fn env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }

    /// `None` disables the timeout (use for clone/fetch of unknown size, with cancellation).
    pub fn timeout(mut self, timeout: Option<Duration>) -> Self {
        self.timeout = timeout;
        self
    }

    /// Runs to completion without progress reporting.
    pub fn run(self) -> Result<GitOutput> {
        self.run_with(&CancelToken::new(), |_| {})
    }

    /// Runs to completion and returns stdout untouched (file contents, images).
    pub fn run_bytes(self) -> Result<Vec<u8>> {
        self.run_raw(&CancelToken::new(), |_| {})
            .map(|(out, _)| out)
    }

    /// Runs to completion and returns the exit code with both outputs, even on failure: for
    /// commands whose non-zero exit carries a result (`merge-tree` reporting conflicts).
    pub fn run_unchecked(self) -> Result<(Option<i32>, GitOutput)> {
        let (code, stdout, stderr) = self.run_status(&CancelToken::new(), |_| {})?;
        Ok((
            code,
            GitOutput {
                stdout: String::from_utf8_lossy(&stdout).into_owned(),
                stderr,
            },
        ))
    }

    /// Runs the command, forwarding progress updates and honouring cancellation.
    pub fn run_with(
        self,
        cancel: &CancelToken,
        on_progress: impl FnMut(Progress),
    ) -> Result<GitOutput> {
        let (stdout, stderr) = self.run_raw(cancel, on_progress)?;
        Ok(GitOutput {
            stdout: String::from_utf8_lossy(&stdout).into_owned(),
            stderr,
        })
    }

    fn run_raw(
        self,
        cancel: &CancelToken,
        on_progress: impl FnMut(Progress),
    ) -> Result<(Vec<u8>, String)> {
        match self.run_status(cancel, on_progress)? {
            (Some(0), stdout, stderr) => Ok((stdout, stderr)),
            (code, stdout, stderr) => Err(Error::GitFailed {
                code,
                stderr: failure_text(&stdout, &stderr),
            }),
        }
    }

    fn run_status(
        self,
        cancel: &CancelToken,
        mut on_progress: impl FnMut(Progress),
    ) -> Result<(Option<i32>, Vec<u8>, String)> {
        let mut cmd = Command::new(&self.program);
        cmd.args(&self.args)
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in &self.env {
            cmd.env(k, v);
        }
        if let Some(dir) = &self.cwd {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        // Its own process group, so that cancelling also stops what git started.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }

        tracing::debug!(program = ?self.program, args = ?self.args, "git_exec");
        let mut child = cmd.spawn()?;
        let tree = ProcessTree::new(&child);

        let mut stdout = child.stdout.take().expect("piped stdout");
        let stdout_handle = thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout.read_to_end(&mut buf);
            buf
        });

        // stderr: split on both '\r' and '\n' because git rewrites progress lines in place.
        let mut stderr = child.stderr.take().expect("piped stderr");
        let (line_tx, line_rx) = mpsc::channel::<String>();
        let stderr_handle = thread::spawn(move || {
            let mut all = Vec::new();
            let mut current = Vec::new();
            let mut chunk = [0u8; 4096];
            loop {
                match stderr.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        all.extend_from_slice(&chunk[..n]);
                        for &b in &chunk[..n] {
                            if b == b'\r' || b == b'\n' {
                                if !current.is_empty() {
                                    let _ = line_tx.send(String::from_utf8_lossy(&current).into());
                                    current.clear();
                                }
                            } else {
                                current.push(b);
                            }
                        }
                    }
                }
            }
            if !current.is_empty() {
                let _ = line_tx.send(String::from_utf8_lossy(&current).into());
            }
            all
        });

        let started = Instant::now();
        let status = loop {
            while let Ok(line) = line_rx.try_recv() {
                if let Some(p) = Progress::parse(&line) {
                    on_progress(p);
                }
            }
            if let Some(status) = child.try_wait()? {
                break status;
            }
            if cancel.is_cancelled() {
                tree.kill(&mut child);
                return Err(Error::Cancelled);
            }
            if self.timeout.is_some_and(|t| started.elapsed() > t) {
                tree.kill(&mut child);
                return Err(Error::TimedOut);
            }
            thread::sleep(Duration::from_millis(15));
        };

        let stdout = stdout_handle.join().unwrap_or_default();
        let stderr_bytes = stderr_handle.join().unwrap_or_default();
        for line in line_rx.try_iter() {
            if let Some(p) = Progress::parse(&line) {
                on_progress(p);
            }
        }
        let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();

        // A signal-killed process has no code: report it as a failure, never as success.
        let code = if status.success() {
            Some(0)
        } else {
            status.code().filter(|&c| c != 0).or(Some(-1))
        };
        Ok((code, stdout, stderr))
    }
}

/// The processes a git command started: git itself and what it runs in turn (a shell
/// for an alias, `ssh`, `git-remote-https`, hooks, credential helpers). Killing git alone
/// would leave those running, holding its output open, after a cancel or a timeout.
struct ProcessTree {
    #[cfg(windows)]
    job: Option<windows_job::Job>,
}

impl ProcessTree {
    fn new(child: &std::process::Child) -> Self {
        #[cfg(windows)]
        {
            Self {
                job: windows_job::Job::holding(child),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = child;
            Self {}
        }
    }

    /// Stops git and everything it started, then reaps git.
    fn kill(&self, child: &mut std::process::Child) {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.terminate();
        }
        #[cfg(unix)]
        if let Ok(pid) = libc::pid_t::try_from(child.id()) {
            // SAFETY: plain syscall; a negative pid names the process group git leads.
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(windows)]
mod windows_job {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject,
    };

    /// A job object that git was put in; processes git starts join it too. It is not set
    /// to kill on close, so helpers git leaves running on purpose (fsmonitor) survive a
    /// command that ends normally.
    pub struct Job(HANDLE);

    impl Job {
        pub fn holding(child: &std::process::Child) -> Option<Self> {
            // SAFETY: a fresh anonymous job; the handle is owned by `Job` and closed on drop.
            let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if job.is_null() {
                return None;
            }
            let job = Job(job);
            // SAFETY: both handles are valid for the duration of the call.
            let ok = unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle() as HANDLE) };
            (ok != 0).then_some(job)
        }

        pub fn terminate(&self) {
            // SAFETY: the handle is a live job object.
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: closed once, here.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

/// What a failed git said: stderr, or stdout when stderr is empty ("nothing to commit"
/// goes to stdout), capped so a chatty command does not flood the message.
fn failure_text(stdout: &[u8], stderr: &str) -> String {
    const MAX: usize = 4000;
    let text = match stderr.trim() {
        "" => String::from_utf8_lossy(stdout).trim().to_string(),
        s => s.to_string(),
    };
    if text.len() <= MAX {
        return text;
    }
    let mut cut = text.len() - MAX;
    while !text.is_char_boundary(cut) {
        cut += 1;
    }
    format!("…{}", &text[cut..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_versions() {
        assert_eq!(
            GitVersion::parse("git version 2.52.0.windows.1"),
            Some(GitVersion {
                major: 2,
                minor: 52,
                patch: 0
            })
        );
        assert_eq!(
            GitVersion::parse("git version 2.39.3 (Apple Git-146)\n"),
            Some(GitVersion {
                major: 2,
                minor: 39,
                patch: 3
            })
        );
        assert_eq!(
            GitVersion::parse("git version 2.45"),
            Some(GitVersion {
                major: 2,
                minor: 45,
                patch: 0
            })
        );
        assert_eq!(GitVersion::parse("hello"), None);
    }

    #[test]
    fn version_ordering() {
        let old = GitVersion::parse("git version 2.39.3").unwrap();
        let new = GitVersion::parse("git version 2.40.0").unwrap();
        assert!(old < MIN_GIT_VERSION);
        assert!(new >= MIN_GIT_VERSION);
    }

    #[test]
    fn parses_progress() {
        let p =
            Progress::parse("Receiving objects:  45% (450/1000), 1.20 MiB | 3.00 MiB/s").unwrap();
        assert_eq!(p.phase, "Receiving objects");
        assert_eq!(p.percent, Some(45));

        let p = Progress::parse("remote: Counting objects: 100% (12/12), done.").unwrap();
        assert_eq!(p.phase, "Counting objects");
        assert_eq!(p.percent, Some(100));

        let p = Progress::parse("Cloning into 'repo'...").unwrap();
        assert_eq!(p.percent, None);

        assert!(Progress::parse("   ").is_none());
    }
}
