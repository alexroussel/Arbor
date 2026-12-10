//! Git Flow, implemented natively, on generated repositories.

mod common;

use arbor_core::flow::{self, FlowConfig, FlowKind};
use common::{git, Fixture};

fn branches(f: &Fixture) -> Vec<String> {
    f.git(&["branch", "--format=%(refname:short)"])
        .lines()
        .map(str::to_string)
        .collect()
}

fn head(f: &Fixture) -> String {
    f.git(&["symbolic-ref", "--short", "HEAD"])
        .trim()
        .to_string()
}

#[test]
fn init_reads_settings_and_creates_develop() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    let g = git();
    assert_eq!(flow::config(&g, f.path()).unwrap(), None);
    assert!(flow::start(&g, f.path(), FlowKind::Feature, "x").is_err());

    let mut bad = FlowConfig::defaults("main");
    bad.develop = "main".into();
    assert!(flow::init(&g, f.path(), &bad).is_err());
    assert!(flow::init(&g, f.path(), &FlowConfig::defaults("nope")).is_err());

    let mut cfg = FlowConfig::defaults("main");
    cfg.version_tag = "v".into();
    flow::init(&g, f.path(), &cfg).unwrap();
    assert_eq!(flow::config(&g, f.path()).unwrap(), Some(cfg));
    assert!(branches(&f).contains(&"develop".to_string()));
    // Same keys as the git-flow extension.
    assert_eq!(f.git(&["config", "gitflow.branch.master"]).trim(), "main");
}

#[test]
fn feature_and_release_round_trip() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    let g = git();
    let mut cfg = FlowConfig::defaults("main");
    cfg.version_tag = "v".into();
    flow::init(&g, f.path(), &cfg).unwrap();

    let b = flow::start(&g, f.path(), FlowKind::Feature, "login").unwrap();
    assert_eq!(b, "feature/login");
    assert_eq!(head(&f), "feature/login");
    assert!(flow::start(&g, f.path(), FlowKind::Feature, "bad name").is_err());
    f.commit("login.txt", "login\n", "Login");

    // Uncommitted changes block finishing.
    f.write("a.txt", "dirty\n");
    assert!(flow::finish(&g, f.path(), FlowKind::Feature, "login", None).is_err());
    f.git(&["checkout", "--", "a.txt"]);

    let done = flow::finish(&g, f.path(), FlowKind::Feature, "login", None).unwrap();
    assert!(done.stopped.is_none());
    assert_eq!(done.merges.len(), 1);
    assert!(done
        .backup
        .as_deref()
        .unwrap()
        .starts_with("refs/arbor/backup/"));
    assert_eq!(head(&f), "develop");
    assert!(!branches(&f).contains(&"feature/login".to_string()));
    // --no-ff: develop's tip is a merge commit.
    assert_eq!(
        f.git(&["rev-list", "--parents", "-n1", "HEAD"])
            .split_whitespace()
            .count(),
        3
    );

    flow::start(&g, f.path(), FlowKind::Release, "1.0").unwrap();
    f.commit("version.txt", "1.0\n", "Bump to 1.0");
    let done = flow::finish(&g, f.path(), FlowKind::Release, "1.0", Some("Release 1.0")).unwrap();
    assert_eq!(done.tag.as_deref(), Some("v1.0"));
    assert_eq!(done.merges.len(), 2);
    assert_eq!(f.git(&["cat-file", "-t", "v1.0"]).trim(), "tag");
    let on_main = f.git(&["show", "main:version.txt"]);
    let on_develop = f.git(&["show", "develop:version.txt"]);
    assert_eq!((on_main.trim(), on_develop.trim()), ("1.0", "1.0"));
    assert_eq!(head(&f), "develop");
}

#[test]
fn hotfix_stops_on_conflict_and_resumes() {
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "A");
    let g = git();
    flow::init(&g, f.path(), &FlowConfig::defaults("main")).unwrap();
    // develop and the hotfix change the same line.
    f.git(&["switch", "-q", "develop"]);
    f.commit("a.txt", "develop\n", "Develop change");
    flow::start(&g, f.path(), FlowKind::Hotfix, "1.0.1").unwrap();
    f.commit("a.txt", "hotfix\n", "Fix");

    let done = flow::finish(&g, f.path(), FlowKind::Hotfix, "1.0.1", None).unwrap();
    assert_eq!(done.merges.len(), 1, "merged into main first");
    assert_eq!(done.tag.as_deref(), Some("1.0.1"));
    let stopped = done.stopped.expect("conflict on develop");
    assert_eq!(stopped.conflicts, ["a.txt"]);
    assert!(branches(&f).contains(&"hotfix/1.0.1".to_string()));

    f.write("a.txt", "both\n");
    f.git(&["add", "a.txt"]);
    f.git(&["commit", "-q", "--no-edit"]);
    let done = flow::finish(&g, f.path(), FlowKind::Hotfix, "1.0.1", None).unwrap();
    assert!(done.stopped.is_none());
    assert_eq!(done.tag, None, "tag already made");
    assert!(!branches(&f).contains(&"hotfix/1.0.1".to_string()));
    assert_eq!(f.git(&["show", "develop:a.txt"]).trim(), "both");
}
