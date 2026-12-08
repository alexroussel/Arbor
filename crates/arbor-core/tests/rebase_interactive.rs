//! Interactive rebase: reorder, reword, squash, fixup and drop from a prepared plan.

mod common;

use arbor_core::merge::{self, OpStatus, PausedAction, RebaseAction, RebaseStep};
use common::{git, Fixture};

/// `Base`, then commits 1..=n each adding `fN.txt`. Returns the fixture and the base sha.
fn linear(n: usize) -> (Fixture, String) {
    let f = Fixture::new();
    let base = f.commit("base.txt", "base\n", "Base");
    for i in 1..=n {
        f.commit(
            &format!("f{i}.txt"),
            &format!("{i}\n"),
            &format!("Commit {i}"),
        );
    }
    (f, base)
}

fn subjects(f: &Fixture, range: &str) -> Vec<String> {
    f.git(&["log", "--reverse", "--format=%s", range])
        .lines()
        .map(str::to_string)
        .collect()
}

fn step(sha: &str, action: RebaseAction, message: Option<&str>) -> RebaseStep {
    RebaseStep {
        sha: sha.to_string(),
        action,
        message: message.map(str::to_string),
    }
}

#[test]
fn plan_lists_the_range_newest_first_and_flags_merges() {
    let (f, base) = linear(3);
    let g = git();
    let plan = merge::rebase_plan(&g, f.path(), &base).unwrap();
    assert_eq!(plan.branch.as_deref(), Some("main"));
    let summaries: Vec<_> = plan.commits.iter().map(|c| c.summary.as_str()).collect();
    assert_eq!(summaries, ["Commit 3", "Commit 2", "Commit 1"]);
    assert!(plan.merges.is_empty());

    f.git(&["checkout", "-q", "-b", "side", "HEAD~1"]);
    f.commit("s.txt", "s\n", "Side");
    f.git(&["checkout", "-q", "main"]);
    f.git(&["merge", "-q", "--no-ff", "-m", "Merge side", "side"]);
    let plan = merge::rebase_plan(&g, f.path(), &base).unwrap();
    assert_eq!(plan.merges.len(), 1);
    let steps: Vec<_> = plan
        .commits
        .iter()
        .rev()
        .map(|c| step(&c.sha, RebaseAction::Pick, None))
        .collect();
    let err = merge::interactive_rebase(&g, f.path(), &base, &steps).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
}

#[test]
fn reorder_reword_squash_fixup_and_drop_in_one_run() {
    let (f, base) = linear(6);
    let g = git();
    let plan = merge::rebase_plan(&g, f.path(), &base).unwrap();
    let sha = |n: usize| plan.commits[6 - n].sha.clone();
    let before = f.head();
    // Reorder 1 and 2, reword 1, squash 4 into 3 with a new message, drop 5.
    let steps = vec![
        step(&sha(2), RebaseAction::Pick, None),
        step(
            &sha(1),
            RebaseAction::Reword,
            Some(
                "First, reworded

With a body.",
            ),
        ),
        step(&sha(3), RebaseAction::Pick, None),
        step(
            &sha(4),
            RebaseAction::Squash,
            Some("Three and four together"),
        ),
        step(&sha(5), RebaseAction::Drop, None),
        step(&sha(6), RebaseAction::Pick, None),
    ];
    let out = merge::interactive_rebase(&g, f.path(), &base, &steps).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(out.before, before);
    assert_eq!(out.branch.as_deref(), Some("main"));
    assert_eq!(
        subjects(&f, &format!("{base}..HEAD")),
        [
            "Commit 2",
            "First, reworded",
            "Three and four together",
            "Commit 6"
        ]
    );
    let body = f.git(&["log", "-1", "--format=%b", "HEAD~2"]);
    assert_eq!(body.trim(), "With a body.");
    // The dropped commit's file is gone, the squashed ones are both there.
    assert!(!f.path().join("f5.txt").exists());
    assert_eq!(f.read("f3.txt"), "3\n");
    assert_eq!(f.read("f4.txt"), "4\n");
    // A restore point was kept.
    let backups = f.git(&[
        "for-each-ref",
        "--format=%(objectname)",
        "refs/arbor/backup/",
    ]);
    assert!(backups.contains(&before));
}

#[test]
fn fixup_keeps_the_first_message_and_squash_without_message_keeps_both() {
    let (f, base) = linear(3);
    let g = git();
    let plan = merge::rebase_plan(&g, f.path(), &base).unwrap();
    let sha = |n: usize| plan.commits[3 - n].sha.clone();
    let steps = vec![
        step(&sha(1), RebaseAction::Pick, None),
        step(&sha(2), RebaseAction::Fixup, None),
        step(&sha(3), RebaseAction::Squash, None),
    ];
    merge::interactive_rebase(&g, f.path(), &base, &steps).unwrap();
    assert_eq!(subjects(&f, &format!("{base}..HEAD")), ["Commit 1"]);
    let message = f.git(&["log", "-1", "--format=%B"]);
    assert!(message.contains("Commit 3"), "{message}");
    assert!(!message.contains("Commit 2"), "{message}");
    assert!(!message.contains('#'), "{message}");
}

#[test]
fn rejects_incomplete_plans_and_a_leading_squash() {
    let (f, base) = linear(2);
    let g = git();
    let plan = merge::rebase_plan(&g, f.path(), &base).unwrap();
    let one = vec![step(&plan.commits[0].sha, RebaseAction::Pick, None)];
    let err = merge::interactive_rebase(&g, f.path(), &base, &one).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    let squash_first = vec![
        step(&plan.commits[1].sha, RebaseAction::Drop, None),
        step(&plan.commits[0].sha, RebaseAction::Squash, None),
    ];
    let err = merge::interactive_rebase(&g, f.path(), &base, &squash_first).unwrap_err();
    assert_eq!(err.code(), "invalid_input");
    // Nothing was started.
    assert!(merge::paused(&g, f.path()).unwrap().is_none());
}

#[test]
fn reorder_with_a_conflict_pauses_and_can_be_aborted() {
    let f = Fixture::new();
    let g = git();
    let base = f.commit("a.txt", "0\n", "Base");
    let one = f.commit("a.txt", "1\n", "One");
    let two = f.commit("a.txt", "2\n", "Two");
    let before = f.head();
    let steps = vec![
        step(&two, RebaseAction::Pick, None),
        step(&one, RebaseAction::Pick, None),
    ];
    let out = merge::interactive_rebase(&g, f.path(), &base, &steps).unwrap();
    assert_eq!(out.status, OpStatus::Paused);
    assert_eq!(out.conflicts, ["a.txt"]);
    let out = merge::resume(&g, f.path(), PausedAction::Abort).unwrap();
    assert_eq!(out.status, OpStatus::Aborted);
    assert_eq!(f.head(), before);
}

#[test]
fn keeps_uncommitted_changes_across_the_rebase() {
    let (f, base) = linear(2);
    let g = git();
    f.write("f1.txt", "edited\n");
    let plan = merge::rebase_plan(&g, f.path(), &base).unwrap();
    let steps = vec![
        step(&plan.commits[0].sha, RebaseAction::Pick, None),
        step(&plan.commits[1].sha, RebaseAction::Pick, None),
    ];
    let out = merge::interactive_rebase(&g, f.path(), &base, &steps).unwrap();
    assert_eq!(out.status, OpStatus::Done);
    assert_eq!(f.read("f1.txt"), "edited\n");
    assert_eq!(
        subjects(&f, &format!("{base}..HEAD")),
        ["Commit 2", "Commit 1"]
    );
}
