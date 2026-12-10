//! Commit signatures, signing configuration and SSH key generation.

mod common;

use arbor_core::signing::{self, ConfigScope, SignatureFormat, SignatureStatus, SigningConfig};
use arbor_core::status;
use common::{git, Fixture};

#[test]
fn an_unsigned_commit_is_reported_as_such() {
    let f = Fixture::new();
    let sha = f.commit("a.txt", "a", "Add a");
    let s = signing::signature(&git(), f.path(), &sha).unwrap();
    assert_eq!(s.status, SignatureStatus::Unsigned);
    assert_eq!(s.format, None);
    assert!(signing::signature(&git(), f.path(), "--all").is_err());
}

#[test]
fn signing_config_round_trips_in_the_repository() {
    let f = Fixture::new();
    let config = SigningConfig {
        format: SignatureFormat::Ssh,
        key: Some("~/.ssh/id_ed25519.pub".into()),
        sign_commits: true,
    };
    signing::set_signing_config(&git(), Some(f.path()), ConfigScope::Repository, &config).unwrap();
    assert_eq!(
        signing::signing_config(&git(), Some(f.path())).unwrap(),
        config
    );

    let off = SigningConfig {
        format: SignatureFormat::Openpgp,
        key: None,
        sign_commits: false,
    };
    signing::set_signing_config(&git(), Some(f.path()), ConfigScope::Repository, &off).unwrap();
    let read = signing::signing_config(&git(), Some(f.path())).unwrap();
    assert!(!read.sign_commits);
    assert_eq!(read.format, SignatureFormat::Openpgp);
    assert!(signing::set_signing_config(&git(), None, ConfigScope::Repository, &off).is_err());
}

#[test]
fn an_ssh_signed_commit_verifies_once_the_signer_is_allowed() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "Add a");
    let keys = f.path().join("../keys");
    let key = keys.join("id_ed25519");
    let public = match signing::generate_ssh_key(&git(), &key, "fixture@example.invalid", "") {
        Ok(p) => p,
        Err(e) => {
            eprintln!("ssh-keygen unavailable ({e}); skipped");
            return;
        }
    };
    assert!(signing::generate_ssh_key(&git(), &key, "again", "").is_err());
    let listed = signing::ssh_keys(&keys);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, public);
    assert!(listed[0].label.contains("fixture@example.invalid"));

    let config = SigningConfig {
        format: SignatureFormat::Ssh,
        key: Some(public.clone()),
        sign_commits: true,
    };
    signing::set_signing_config(&git(), Some(f.path()), ConfigScope::Repository, &config).unwrap();
    let commit = |file: &str, sign: Option<bool>| {
        f.write(file, file);
        f.git(&["add", file]);
        let req = status::CommitRequest {
            summary: format!("Add {file}"),
            sign,
            ..Default::default()
        };
        status::commit(&git(), f.path(), &req).unwrap()
    };
    // commit.gpgsign is on: no choice signs, an explicit "no" does not.
    let sha = commit("b.txt", None);
    let unsigned = commit("c.txt", Some(false));
    assert_eq!(
        signing::signature(&git(), f.path(), &unsigned)
            .unwrap()
            .status,
        SignatureStatus::Unsigned
    );

    let s = signing::signature(&git(), f.path(), &sha).unwrap();
    assert_eq!(s.format, Some(SignatureFormat::Ssh));
    assert_eq!(s.status, SignatureStatus::Unverified);

    let pubkey = std::fs::read_to_string(&public).unwrap();
    let allowed = keys.join("allowed_signers");
    std::fs::write(
        &allowed,
        format!("fixture@example.invalid {}", pubkey.trim()),
    )
    .unwrap();
    f.git(&[
        "config",
        "gpg.ssh.allowedSignersFile",
        &allowed.to_string_lossy().replace('\\', "/"),
    ]);
    let s = signing::signature(&git(), f.path(), &sha).unwrap();
    assert_eq!(s.status, SignatureStatus::Verified);
    assert_eq!(s.signer.as_deref(), Some("fixture@example.invalid"));
    assert!(s.key.is_some());
}
