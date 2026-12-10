//! Git hooks installed in a repository.

use std::path::Path;

use crate::git_exec::Git;
use crate::Result;

/// Names of the hooks git would run (honouring `core.hooksPath`), sorted.
pub fn active(git: &Git, repo: &Path) -> Result<Vec<String>> {
    let out = git
        .command(["rev-parse", "--git-path", "hooks"])
        .cwd(repo)
        .run()?;
    let dir = repo.join(out.stdout.trim());
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter(|e| is_executable(&e.path()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| !n.ends_with(".sample") && !n.starts_with('.'))
        .collect();
    names.sort();
    Ok(names)
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(_: &Path) -> bool {
    // Git for Windows runs any hook file through its shell.
    true
}
