//! Integrated terminal: the user's shell in a pseudo-terminal (ConPTY on Windows).

use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Mutex;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};

use crate::{Error, Result};

fn pty_err(e: impl std::fmt::Display) -> Error {
    Error::Io(std::io::Error::other(e.to_string()))
}

/// What to run, where, and at which size.
#[derive(Debug, Clone)]
pub struct TerminalOptions {
    pub cwd: PathBuf,
    /// Shell to run, one of [`available_shells`]; the default one when `None`.
    pub shell: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

/// Absolute path of `program` from the absolute directories of PATH only, so a program
/// of the same name in the working folder (a cloned repository) is never picked.
fn find_on_path(program: &str) -> Option<PathBuf> {
    let paths = std::env::var_os("PATH")?;
    std::env::split_paths(&paths)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(program))
        .find(|p| p.is_file())
}

fn on_path(program: &str) -> bool {
    find_on_path(program).is_some()
}

/// The absolute program to start for a shell name or path.
fn shell_program(shell: &str) -> Result<PathBuf> {
    let path = std::path::Path::new(shell);
    if path.is_absolute() {
        return path
            .is_file()
            .then(|| path.to_path_buf())
            .ok_or_else(|| Error::PathNotFound(path.to_path_buf()));
    }
    find_on_path(shell).ok_or_else(|| Error::InvalidInput(format!("shell not found: {shell}")))
}

/// Shells found on this machine, by program name (the choices offered to the user).
pub fn available_shells() -> Vec<String> {
    if cfg!(windows) {
        [
            "pwsh.exe",
            "powershell.exe",
            "cmd.exe",
            "bash.exe",
            "wsl.exe",
        ]
        .into_iter()
        .filter(|p| on_path(p))
        .map(String::from)
        .collect()
    } else {
        let mut shells: Vec<String> = std::fs::read_to_string("/etc/shells")
            .unwrap_or_default()
            .lines()
            .map(str::trim)
            .filter(|l| l.starts_with('/') && std::path::Path::new(l).is_file())
            .map(String::from)
            .collect();
        shells.dedup();
        shells
    }
}

/// The program to run: the default shell, or `choice` if it is one of [`available_shells`].
/// Anything else is refused, so a terminal can only ever start a known shell.
pub fn resolve_shell(choice: Option<&str>) -> Result<String> {
    match choice.map(str::trim).filter(|c| !c.is_empty()) {
        None => Ok(default_shell()),
        Some(c) if available_shells().iter().any(|s| s == c) => Ok(c.to_string()),
        Some(c) => Err(Error::InvalidInput(format!("unknown shell: {c}"))),
    }
}

/// PowerShell 7 if installed, else Windows PowerShell; `$SHELL` (or `/bin/sh`) elsewhere.
pub fn default_shell() -> String {
    if cfg!(windows) {
        if on_path("pwsh.exe") {
            "pwsh.exe".into()
        } else {
            "powershell.exe".into()
        }
    } else {
        std::env::var("SHELL")
            .ok()
            .filter(|s| s.starts_with('/'))
            .unwrap_or_else(|| "/bin/sh".into())
    }
}

/// Turns a byte stream into text without splitting a UTF-8 sequence across chunks.
#[derive(Debug, Default)]
pub struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        let mut rest: &[u8] = &self.pending;
        loop {
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    out.push_str(s);
                    rest = &[];
                    break;
                }
                Err(e) => {
                    let (valid, after) = rest.split_at(e.valid_up_to());
                    out.push_str(std::str::from_utf8(valid).unwrap_or_default());
                    match e.error_len() {
                        // An incomplete sequence at the end: wait for the next chunk.
                        None => {
                            rest = after;
                            break;
                        }
                        Some(n) => {
                            out.push('\u{FFFD}');
                            rest = &after[n..];
                        }
                    }
                }
            }
        }
        self.pending = rest.to_vec();
        out
    }
}

/// A running shell. Dropping it kills the shell.
pub struct Terminal {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
}

impl Terminal {
    /// Starts the shell. `on_output` gets its output as text; `on_exit` its exit code once
    /// it ends (killed included). Both run on background threads.
    pub fn spawn(
        options: &TerminalOptions,
        mut on_output: impl FnMut(String) + Send + 'static,
        on_exit: impl FnOnce(Option<u32>) + Send + 'static,
    ) -> Result<Self> {
        if !options.cwd.is_dir() {
            return Err(Error::PathNotFound(options.cwd.clone()));
        }
        let pair = native_pty_system()
            .openpty(PtySize {
                rows: options.rows.max(2),
                cols: options.cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(pty_err)?;
        let program = shell_program(&resolve_shell(options.shell.as_deref())?)?;
        let mut cmd = CommandBuilder::new(&program);
        cmd.cwd(&options.cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", crate::APP_NAME);
        let mut child = pair.slave.spawn_command(cmd).map_err(pty_err)?;
        // The child holds its end now; keeping ours would stop reads from ever ending.
        drop(pair.slave);
        let killer = child.clone_killer();
        let mut reader = pair.master.try_clone_reader().map_err(pty_err)?;
        let writer = pair.master.take_writer().map_err(pty_err)?;

        std::thread::spawn(move || {
            let mut text = Utf8Stream::default();
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let s = text.push(&buf[..n]);
                        if !s.is_empty() {
                            on_output(s);
                        }
                    }
                }
            }
        });
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code());
            on_exit(code);
        });
        Ok(Self {
            master: Mutex::new(pair.master),
            writer: Mutex::new(writer),
            killer: Mutex::new(killer),
        })
    }

    /// Sends keystrokes (or pasted text) to the shell.
    pub fn write(&self, data: &str) -> Result<()> {
        let mut w = self.writer.lock().expect("terminal writer poisoned");
        w.write_all(data.as_bytes())?;
        w.flush()?;
        Ok(())
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
        self.master
            .lock()
            .expect("terminal poisoned")
            .resize(PtySize {
                rows: rows.max(2),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(pty_err)
    }

    pub fn kill(&self) {
        let _ = self.killer.lock().expect("terminal killer poisoned").kill();
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_sequences_survive_chunk_boundaries() {
        let mut s = Utf8Stream::default();
        let bytes = "\u{e9}\u{2713}".as_bytes();
        assert_eq!(s.push(&bytes[..1]), "");
        assert_eq!(s.push(&bytes[1..3]), "\u{e9}");
        assert_eq!(s.push(&bytes[3..]), "\u{2713}");
        assert_eq!(s.push(b"a\xffb"), "a\u{FFFD}b");
    }

    #[test]
    fn only_detected_shells_are_accepted() {
        assert!(resolve_shell(None).is_ok());
        assert!(resolve_shell(Some("  ")).is_ok());
        assert!(resolve_shell(Some("git")).is_err());
        assert!(resolve_shell(Some("C:/evil.exe")).is_err());
        for shell in available_shells() {
            assert_eq!(resolve_shell(Some(&shell)).unwrap(), shell);
            assert!(shell_program(&shell).unwrap().is_absolute());
        }
        assert!(shell_program(&default_shell()).unwrap().is_absolute());
    }
}
