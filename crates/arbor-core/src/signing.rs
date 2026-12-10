//! Commit signatures (GPG, SSH, X.509): verifying them, configuring signing, listing keys
//! and generating an SSH key.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::git_exec::Git;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SignatureStatus {
    Unsigned,
    /// A good signature from a trusted key.
    Verified,
    /// Signed, but the key is unknown or untrusted here, or the tool to check it is missing.
    Unverified,
    /// The signature does not match the commit.
    Bad,
    /// Good, but made with a key that has since expired.
    Expired,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SignatureFormat {
    Openpgp,
    Ssh,
    X509,
}

impl SignatureFormat {
    fn config_value(self) -> &'static str {
        match self {
            Self::Openpgp => "openpgp",
            Self::Ssh => "ssh",
            Self::X509 => "x509",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub status: SignatureStatus,
    pub format: Option<SignatureFormat>,
    /// Who signed, as the key names them (e-mail for SSH, user id for GPG).
    pub signer: Option<String>,
    /// Key id or fingerprint.
    pub key: Option<String>,
}

fn validate_rev(rev: &str) -> Result<()> {
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        return Err(Error::InvalidInput(format!("invalid revision: {rev}")));
    }
    Ok(())
}

/// The signature of commit `sha`, verified with the user's GPG / SSH setup.
pub fn signature(git: &Git, repo: &Path, sha: &str) -> Result<Signature> {
    validate_rev(sha)?;
    let raw = git
        .command(["cat-file", "commit", sha])
        .cwd(repo)
        .run()?
        .stdout;
    let header = raw.split("\n\n").next().unwrap_or("");
    let Some(sig) = header
        .split("\ngpgsig")
        .nth(1)
        .map(|rest| rest.trim_start_matches("-sha256"))
    else {
        return Ok(Signature {
            status: SignatureStatus::Unsigned,
            format: None,
            signer: None,
            key: None,
        });
    };
    let format = if sig.contains("BEGIN SSH SIGNATURE") {
        SignatureFormat::Ssh
    } else if sig.contains("BEGIN PGP SIGNATURE") {
        SignatureFormat::Openpgp
    } else {
        SignatureFormat::X509
    };
    let (_, out) = git
        .command(["show", "-s", "--format=%G?%x00%GS%x00%GK%x00%GF", sha, "--"])
        .cwd(repo)
        .run_unchecked()?;
    let f: Vec<&str> = out.stdout.trim_end().split('\0').collect();
    let field = |i: usize| {
        f.get(i)
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let status = match f.first().copied().unwrap_or("") {
        "G" => SignatureStatus::Verified,
        "B" => SignatureStatus::Bad,
        "X" | "Y" => SignatureStatus::Expired,
        "R" => SignatureStatus::Revoked,
        _ => SignatureStatus::Unverified,
    };
    Ok(Signature {
        status,
        format: Some(format),
        signer: field(1),
        key: field(2).or_else(|| field(3)),
    })
}

/// How commits are signed, as git's configuration says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SigningConfig {
    pub format: SignatureFormat,
    /// `user.signingkey`: a GPG key id, or an SSH public key file or literal key.
    pub key: Option<String>,
    /// `commit.gpgsign`: sign every commit.
    pub sign_commits: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ConfigScope {
    /// The user's global configuration.
    Global,
    /// This repository only.
    Repository,
}

fn get_config(git: &Git, repo: Option<&Path>, key: &str) -> Result<Option<String>> {
    let mut cmd = git.command(["config", "--get", key]);
    if let Some(repo) = repo {
        cmd = cmd.cwd(repo);
    }
    let (code, out) = cmd.run_unchecked()?;
    Ok((code == Some(0))
        .then(|| out.stdout.trim().to_string())
        .filter(|s| !s.is_empty()))
}

/// The signing configuration in effect for `repo` (or globally when `None`).
pub fn signing_config(git: &Git, repo: Option<&Path>) -> Result<SigningConfig> {
    let format = match get_config(git, repo, "gpg.format")?.as_deref() {
        Some("ssh") => SignatureFormat::Ssh,
        Some("x509") => SignatureFormat::X509,
        _ => SignatureFormat::Openpgp,
    };
    let sign_commits = get_config(git, repo, "commit.gpgsign")?
        .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "true" | "yes" | "on" | "1"));
    Ok(SigningConfig {
        format,
        key: get_config(git, repo, "user.signingkey")?,
        sign_commits,
    })
}

/// Writes the signing configuration to `scope` (`repo` is needed for `Repository`).
pub fn set_signing_config(
    git: &Git,
    repo: Option<&Path>,
    scope: ConfigScope,
    config: &SigningConfig,
) -> Result<()> {
    let (flag, cwd) = match (scope, repo) {
        (ConfigScope::Global, r) => ("--global", r),
        (ConfigScope::Repository, Some(r)) => ("--local", Some(r)),
        (ConfigScope::Repository, None) => {
            return Err(Error::InvalidInput("no repository given".into()))
        }
    };
    let run = |args: &[&str]| -> Result<()> {
        let mut all = vec!["config", flag];
        all.extend_from_slice(args);
        let mut cmd = git.command(all);
        if let Some(cwd) = cwd {
            cmd = cmd.cwd(cwd);
        }
        cmd.run_unchecked()?;
        Ok(())
    };
    if let Some(key) = &config.key {
        if key.trim().is_empty() || key.contains(['\n', '\0']) {
            return Err(Error::InvalidInput("invalid signing key".into()));
        }
    }
    run(&["gpg.format", config.format.config_value()])?;
    match &config.key {
        Some(key) => run(&["user.signingkey", key.trim()])?,
        None => run(&["--unset", "user.signingkey"])?,
    }
    run(&[
        "commit.gpgsign",
        if config.sign_commits { "true" } else { "false" },
    ])?;
    Ok(())
}

/// A key the user can sign with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SigningKey {
    pub format: SignatureFormat,
    /// What goes in `user.signingkey`.
    pub id: String,
    /// Human label: the user id of a GPG key, the comment of an SSH key.
    pub label: String,
}

/// The user's SSH public keys in `ssh_dir` (normally `~/.ssh`).
pub fn ssh_keys(ssh_dir: &Path) -> Vec<SigningKey> {
    let Ok(entries) = std::fs::read_dir(ssh_dir) else {
        return Vec::new();
    };
    let mut keys: Vec<SigningKey> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "pub"))
        .filter_map(|p| {
            let text = std::fs::read_to_string(&p).ok()?;
            let mut parts = text.split_whitespace();
            let kind = parts.next()?;
            if !kind.starts_with("ssh-") && !kind.starts_with("ecdsa-") && !kind.starts_with("sk-")
            {
                return None;
            }
            parts.next()?;
            let comment = parts.collect::<Vec<_>>().join(" ");
            let name = p.file_name()?.to_string_lossy().into_owned();
            Some(SigningKey {
                format: SignatureFormat::Ssh,
                id: p.to_string_lossy().into_owned(),
                label: if comment.is_empty() {
                    name
                } else {
                    format!("{name} · {comment}")
                },
            })
        })
        .collect();
    keys.sort_by(|a, b| a.id.cmp(&b.id));
    keys
}

/// Parses `gpg --list-secret-keys --with-colons`: one key per `sec` record, labelled with
/// its first user id.
pub fn parse_gpg_secret_keys(out: &str) -> Vec<SigningKey> {
    let mut keys: Vec<SigningKey> = Vec::new();
    let mut pending: Option<String> = None;
    for line in out.lines() {
        let f: Vec<&str> = line.split(':').collect();
        match f.first().copied() {
            Some("sec") => {
                // Field 2 is the validity: skip revoked and expired keys.
                let usable = !matches!(f.get(1).copied(), Some("r" | "e"));
                pending = usable.then(|| f.get(4).copied().unwrap_or("").to_string());
            }
            Some("uid") => {
                if let Some(id) = pending.take() {
                    keys.push(SigningKey {
                        format: SignatureFormat::Openpgp,
                        id,
                        label: f.get(9).copied().unwrap_or("").replace("\\x3a", ":"),
                    });
                }
            }
            _ => {}
        }
    }
    keys
}

/// The GPG program git would use.
fn gpg_program(git: &Git) -> String {
    get_config(git, None, "gpg.program")
        .ok()
        .flatten()
        .unwrap_or_else(|| "gpg".into())
}

/// The user's GPG secret keys; empty when GPG is not installed.
pub fn gpg_keys(git: &Git) -> Vec<SigningKey> {
    let mut cmd = Command::new(gpg_program(git));
    cmd.args(["--list-secret-keys", "--with-colons"]);
    no_window(&mut cmd);
    match cmd.output() {
        Ok(out) if out.status.success() => {
            parse_gpg_secret_keys(&String::from_utf8_lossy(&out.stdout))
        }
        _ => Vec::new(),
    }
}

#[cfg(windows)]
fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000);
}
#[cfg(not(windows))]
fn no_window(_: &mut Command) {}

/// `ssh-keygen`: from PATH, else the copy that ships with Git for Windows.
fn ssh_keygen(git: &Git) -> PathBuf {
    let name = if cfg!(windows) {
        "ssh-keygen.exe"
    } else {
        "ssh-keygen"
    };
    if let Some(paths) = std::env::var_os("PATH") {
        if let Some(found) = std::env::split_paths(&paths)
            .map(|d| d.join(name))
            .find(|p| p.is_file())
        {
            return found;
        }
    }
    if let Ok(out) = git.command(["--exec-path"]).run() {
        // <git>/mingw64/libexec/git-core → <git>/usr/bin
        let exec = PathBuf::from(out.stdout.trim());
        if let Some(root) = exec.ancestors().nth(3) {
            let candidate = root.join("usr").join("bin").join(name);
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from(name)
}

/// Generates an Ed25519 key pair at `file` (and `file.pub`) and returns the public key
/// file. Refuses to overwrite an existing key. An empty passphrase leaves it unprotected.
pub fn generate_ssh_key(git: &Git, file: &Path, comment: &str, passphrase: &str) -> Result<String> {
    let public = PathBuf::from(format!("{}.pub", file.display()));
    if file.exists() || public.exists() {
        return Err(Error::DestinationNotEmpty(file.to_path_buf()));
    }
    if comment.contains(['\n', '\0']) || passphrase.contains(['\n', '\0']) {
        return Err(Error::InvalidInput("invalid comment or passphrase".into()));
    }
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut cmd = Command::new(ssh_keygen(git));
    cmd.args(["-q", "-t", "ed25519", "-C", comment, "-N", passphrase, "-f"])
        .arg(file);
    no_window(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| Error::InvalidInput(format!("ssh-keygen could not run: {e}")))?;
    if !out.status.success() || !public.is_file() {
        return Err(Error::InvalidInput(
            String::from_utf8_lossy(&out.stderr).trim().to_string(),
        ));
    }
    Ok(public.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gpg_secret_keys() {
        let out = "sec:u:255:22:AAAA1111BBBB2222:1700000000:::u:::scESC:::+:::ed25519:::0:\n\
                   fpr:::::::::0123456789ABCDEF0123AAAA1111BBBB2222:\n\
                   uid:u::::1700000000::HASH::Ada Lovelace <ada@example.invalid>::::::::::0:\n\
                   uid:u::::1700000000::HASH::Ada (work) <ada@work.invalid>::::::::::0:\n\
                   sec:e:255:22:CCCC3333DDDD4444:1600000000:1650000000::u:::sc:::+:::ed25519:::0:\n\
                   uid:e::::1600000000::HASH::Old <old@example.invalid>::::::::::0:\n";
        let keys = parse_gpg_secret_keys(out);
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].id, "AAAA1111BBBB2222");
        assert_eq!(keys[0].label, "Ada Lovelace <ada@example.invalid>");
    }
}
