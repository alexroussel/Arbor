//! Pull requests: remote URL parsing; listing, creating, reading, reviewing, commenting on
//! and merging against a fake GitHub; fetching a pull request's head from a local bare remote.

mod common;

use std::sync::{Arc, Mutex};

use arbor_core::git_exec::CancelToken;
use arbor_core::hosting::{self, Account, ProviderKind};
use arbor_core::merge;
use arbor_core::pulls::{
    self, ChecksState, MergeMethod, NewPull, PullState, ReviewEvent, ReviewState,
};
use arbor_core::remote::RemoteInfo;
use common::{git, Fixture};

type Handler = dyn Fn(&str, &str) -> (u16, String) + Send + Sync;

/// A fake GitHub on 127.0.0.1; the handler gets (url, body). Returns its address and the
/// bodies it received.
/// Every request as `METHOD url`, across the tests of this file.
static REQUESTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn server(handler: Arc<Handler>) -> (String, Arc<Mutex<Vec<String>>>) {
    let srv = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let addr = format!("http://{}", srv.server_addr().to_ip().unwrap());
    let log = Arc::new(Mutex::new(Vec::new()));
    let seen = log.clone();
    std::thread::spawn(move || {
        for mut rq in srv.incoming_requests() {
            let mut body = String::new();
            let _ = rq.as_reader().read_to_string(&mut body);
            // Compact JSON, whatever spacing the client used.
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
                body = v.to_string();
            }
            REQUESTS
                .lock()
                .unwrap()
                .push(format!("{} {}", rq.method(), rq.url()));
            let (status, text) = handler(rq.url(), &body);
            seen.lock().unwrap().push(body);
            let header = tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap();
            let _ = rq.respond(
                tiny_http::Response::from_string(text)
                    .with_status_code(status)
                    .with_header(header),
            );
        }
    });
    (addr, log)
}

fn account(host: &str) -> Account {
    Account {
        id: 7,
        kind: ProviderKind::Github,
        host: host.to_string(),
        login: "me".into(),
        name: None,
        avatar_url: None,
    }
}

fn remote(name: &str, url: &str) -> RemoteInfo {
    RemoteInfo {
        name: name.into(),
        fetch_url: url.into(),
        push_url: url.into(),
    }
}

#[test]
fn remote_urls_are_parsed() {
    let p = |u: &str| pulls::parse_remote_url(u);
    let want = |h: &str, o: &str, n: &str| Some((h.to_string(), o.to_string(), n.to_string()));
    assert_eq!(
        p("git@github.com:me/repo.git"),
        want("github.com", "me", "repo")
    );
    assert_eq!(
        p("https://github.com/me/repo"),
        want("github.com", "me", "repo")
    );
    assert_eq!(
        p("https://me@GitHub.com/me/repo.git/"),
        want("github.com", "me", "repo")
    );
    assert_eq!(
        p("ssh://git@ghe.corp:2222/team/app.git"),
        want("ghe.corp", "team", "app")
    );
    assert_eq!(
        p("https://gl.example/grp/sub/proj.git"),
        want("gl.example", "grp/sub", "proj")
    );
    for local in [
        "C:/dev/repo",
        "/srv/repo.git",
        "../repo",
        "file:///srv/repo",
        "https://x/onlyone",
    ] {
        assert_eq!(p(local), None, "{local}");
    }
}

#[test]
fn the_repository_is_found_through_origin_first() {
    let accounts = [account("https://github.com"), {
        let mut a = account("https://ghe.corp");
        a.id = 8;
        a
    }];
    let remotes = [
        remote("fork", "git@github.com:me/app.git"),
        remote("origin", "https://ghe.corp/team/app.git"),
    ];
    let r = pulls::find_hosted_repo(&accounts, &remotes).unwrap();
    assert_eq!((r.account_id, r.remote.as_str()), (8, "origin"));
    assert_eq!(r.web_url, "https://ghe.corp/team/app");
    // No account for this host.
    assert_eq!(
        pulls::find_hosted_repo(&accounts, &[remote("origin", "git@gitlab.com:a/b.git")]),
        None
    );
    assert_eq!(
        pulls::find_hosted_repo(
            &accounts,
            &[remote("origin", "ssh://git@ssh.github.com:443/a/b")]
        )
        .map(|r| r.account_id),
        Some(7)
    );
}

const LIST: &str = r#"{"data":{"repository":{"pullRequests":{"nodes":[
 {"number":12,"title":"Add sync","url":"https://gh/me/app/pull/12","isDraft":false,
  "updatedAt":"2026-12-01T10:00:00Z","headRefName":"feature/sync","headRefOid":"abc",
  "baseRefName":"main","isCrossRepository":false,"author":{"login":"ada"},
  "headRepository":{"nameWithOwner":"me/app"},
  "labels":{"nodes":[{"name":"bug","color":"d73a4a"},{"name":"odd","color":"red;x"}]},
  "reviewRequests":{"nodes":[{"requestedReviewer":{"login":"bob"}},{"requestedReviewer":{"name":"core"}},
                              {"requestedReviewer":{"login":"cy"}}]},
  "latestReviews":{"nodes":[{"author":{"login":"cy"},"state":"CHANGES_REQUESTED"},
                             {"author":{"login":"dee"},"state":"APPROVED"}]},
  "commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]}},
 {"number":9,"title":"Docs","url":"https://gh/me/app/pull/9","isDraft":true,
  "updatedAt":"2026-11-01T10:00:00Z","headRefName":"docs","headRefOid":"def","baseRefName":"main",
  "isCrossRepository":true,"author":null,"headRepository":{"nameWithOwner":"them/app"},
  "labels":{"nodes":[]},"reviewRequests":{"nodes":[]},"latestReviews":{"nodes":[]},
  "commits":{"nodes":[{"commit":{"statusCheckRollup":null}}]}}]},
 "merged":{"nodes":[{"number":5,"title":"Old","url":"https://gh/me/app/pull/5","state":"MERGED",
  "isDraft":false,"updatedAt":"2026-10-01T10:00:00Z","headRefName":"old","headRefOid":"0a",
  "baseRefName":"main","isCrossRepository":false,"author":{"login":"ada"},
  "headRepository":{"nameWithOwner":"me/app"}}]}}}}"#;

#[test]
fn open_pull_requests_are_listed_with_checks_and_reviews() {
    let (host, log) = server(Arc::new(|url: &str, body: &str| {
        match url {
        "/api/graphql" if body.contains("\"owner\":\"me\"") => (200, LIST.into()),
        "/api/graphql" => (
            200,
            r#"{"data":{"repository":null},"errors":[{"type":"NOT_FOUND","message":"Could not resolve to a Repository"}]}"#.into(),
        ),
        _ => (404, "{}".into()),
    }
    }));
    let agent = hosting::http_agent();
    let a = account(&host);
    let prs = pulls::list_pull_requests(&agent, &a, "t", "me", "app").unwrap();
    assert!(log.lock().unwrap()[0].contains("pullRequests"));
    assert_eq!(prs.len(), 3);
    assert_eq!(
        prs.iter().map(|p| (p.number, p.state)).collect::<Vec<_>>(),
        [
            (12, PullState::Open),
            (9, PullState::Open),
            (5, PullState::Merged)
        ]
    );
    let p = &prs[0];
    assert_eq!(
        (p.number, p.head_branch.as_str(), p.base_branch.as_str()),
        (12, "feature/sync", "main")
    );
    assert_eq!(p.checks, Some(ChecksState::Failure));
    assert_eq!(p.labels[1].color, "888888", "colors are checked");
    let states: Vec<_> = p
        .reviewers
        .iter()
        .map(|r| (r.name.as_str(), r.state))
        .collect();
    assert_eq!(
        states,
        [
            ("cy", ReviewState::ChangesRequested),
            ("dee", ReviewState::Approved),
            ("bob", ReviewState::Requested),
            ("core", ReviewState::Requested),
        ]
    );
    assert_eq!(p.head_fork, None);
    assert!(prs[1].draft && prs[1].checks.is_none());
    assert_eq!(prs[1].head_fork.as_deref(), Some("them/app"));

    let err = pulls::list_pull_requests(&agent, &a, "t", "nobody", "app").unwrap_err();
    assert!(err.to_string().contains("Could not resolve"), "{err}");
}

#[test]
fn pull_requests_are_created() {
    let (host, log) = server(Arc::new(|url: &str, body: &str| {
        match url {
        "/api/v3/repos/me/app/pulls" if body.contains("\"head\":\"feature/sync\"") => (
            201,
            r#"{"number":13,"html_url":"https://gh/me/app/pull/13"}"#.into(),
        ),
        "/api/v3/repos/me/app/pulls" => (
            422,
            r#"{"message":"Validation Failed","errors":[{"message":"A pull request already exists for me:dup."}]}"#.into(),
        ),
        _ => (404, "{}".into()),
    }
    }));
    let agent = hosting::http_agent();
    let a = account(&host);
    let new = |head: &str, title: &str| NewPull {
        head: head.into(),
        base: "main".into(),
        title: title.into(),
        body: "Why".into(),
        draft: true,
    };
    let created =
        pulls::create_pull_request(&agent, &a, "t", "me", "app", &new("feature/sync", " Sync "))
            .unwrap();
    assert_eq!(created.number, 13);
    let sent = log.lock().unwrap()[0].clone();
    assert!(
        sent.contains("\"title\":\"Sync\"") && sent.contains("\"draft\":true"),
        "{sent}"
    );

    let err =
        pulls::create_pull_request(&agent, &a, "t", "me", "app", &new("dup", "x")).unwrap_err();
    assert!(err.to_string().contains("already exists"), "{err}");
    // Checked before any request.
    let before = log.lock().unwrap().len();
    for bad in [new("main", "x"), new("feature/sync", "  "), new("-x", "x")] {
        assert!(pulls::create_pull_request(&agent, &a, "t", "me", "app", &bad).is_err());
    }
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn a_pull_request_head_is_fetched_into_a_local_branch() {
    let origin = tempfile::tempdir().unwrap();
    let origin_path = dunce::canonicalize(origin.path()).unwrap();
    git()
        .command(["init", "-q", "--bare", "-b", "main"])
        .cwd(&origin_path)
        .run()
        .unwrap();
    let url = origin_path.to_string_lossy().into_owned();
    // A contributor's commit only exists on the remote as refs/pull/5/head.
    let contributor = Fixture::new();
    contributor.commit("a.txt", "a\n", "A");
    contributor.git(&["remote", "add", "origin", &url]);
    contributor.git(&["push", "-q", "origin", "main"]);
    contributor.commit("b.txt", "b\n", "From a fork");
    contributor.git(&["push", "-q", "origin", "HEAD:refs/pull/5/head"]);
    let head = contributor.git(&["rev-parse", "HEAD"]);

    let local = Fixture::new();
    local.git(&["remote", "add", "origin", &url]);
    local.git(&["fetch", "-q", "origin"]);
    local.git(&["reset", "-q", "--hard", "origin/main"]);
    let g = git();
    pulls::fetch_pull_request(
        &g,
        local.path(),
        "origin",
        5,
        "pr/5",
        &CancelToken::new(),
        |_| {},
    )
    .unwrap();
    assert_eq!(local.git(&["rev-parse", "pr/5"]), head);
    // Fetching again is fine; a branch that diverged is left alone.
    pulls::fetch_pull_request(
        &g,
        local.path(),
        "origin",
        5,
        "pr/5",
        &CancelToken::new(),
        |_| {},
    )
    .unwrap();
    local.git(&["switch", "-q", "pr/5"]);
    local.commit("c.txt", "c\n", "Mine");
    local.git(&["switch", "-q", "main"]);
    let mine = local.git(&["rev-parse", "pr/5"]);
    contributor.commit("d.txt", "d\n", "Rewritten");
    contributor.git(&["push", "-q", "-f", "origin", "HEAD:refs/pull/5/head"]);
    let err = pulls::fetch_pull_request(
        &g,
        local.path(),
        "origin",
        5,
        "pr/5",
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert_eq!(err.code(), "not_fast_forward", "{err}");
    assert_eq!(local.git(&["rev-parse", "pr/5"]), mine);
    assert!(pulls::fetch_pull_request(
        &g,
        local.path(),
        "--upload-pack=x",
        5,
        "pr/5",
        &CancelToken::new(),
        |_| {}
    )
    .is_err());
}

const DETAIL: &str = r#"{"data":{"repository":{"mergeCommitAllowed":true,"squashMergeAllowed":true,
 "rebaseMergeAllowed":false,"pullRequest":{"number":12,"title":"Add sync",
 "url":"https://gh/me/app/pull/12","state":"OPEN","isDraft":false,"updatedAt":"2026-12-01T10:00:00Z",
 "createdAt":"2026-11-30T10:00:00Z","body":"Syncs tasks.","mergeable":"MERGEABLE",
 "viewerDidAuthor":false,"additions":40,"deletions":3,"headRefName":"feature/sync",
 "headRefOid":"1111111111111111111111111111111111111111","baseRefName":"main",
 "isCrossRepository":false,"author":{"login":"ada"},"headRepository":{"nameWithOwner":"me/app"},
 "labels":{"nodes":[]},"reviewRequests":{"nodes":[]},
 "latestReviews":{"nodes":[{"author":{"login":"dee"},"state":"APPROVED"}]},
 "commits":{"totalCount":2,"nodes":[
   {"commit":{"oid":"aaa","messageHeadline":"Start sync","authoredDate":"2026-11-30T09:00:00Z",
     "author":{"name":"Ada L","user":{"login":"ada"}},"statusCheckRollup":{"state":"FAILURE"}}},
   {"commit":{"oid":"bbb","messageHeadline":"Finish sync","authoredDate":"2026-11-30T09:30:00Z",
     "author":{"name":"Guest","user":null},"statusCheckRollup":{"state":"SUCCESS"}}}]},
 "files":{"totalCount":1,"nodes":[{"path":"src/sync.ts","additions":40,"deletions":3,"changeType":"ADDED"}]},
 "comments":{"nodes":[{"author":{"login":"bob"},"body":"Nice","createdAt":"2026-12-01T08:00:00Z"}]},
 "reviews":{"nodes":[
   {"author":{"login":"dee"},"body":"","state":"APPROVED","submittedAt":"2026-12-01T09:00:00Z"},
   {"author":{"login":"cy"},"body":"","state":"COMMENTED","submittedAt":"2026-12-01T07:00:00Z"},
   {"author":{"login":"cy"},"body":"Why?","state":"COMMENTED","submittedAt":"2026-11-30T12:00:00Z"}]}}}}}"#;

#[test]
fn a_pull_request_is_read_in_full() {
    let (host, log) = server(Arc::new(|url: &str, body: &str| {
        match url {
        "/api/graphql" if body.contains("\"number\":12") => (200, DETAIL.into()),
        "/api/graphql" => (
            200,
            r#"{"data":{"repository":{"pullRequest":null}},"errors":[{"message":"Could not resolve to a PullRequest with the number of 99."}]}"#.into(),
        ),
        _ => (404, "{}".into()),
    }
    }));
    let agent = hosting::http_agent();
    let a = account(&host);
    let d = pulls::pull_request_detail(&agent, &a, "t", "me", "app", 12).unwrap();
    assert!(log.lock().unwrap()[0].contains("pullRequest(number:$number)"));
    assert_eq!((d.pull.number, d.pull.state), (12, PullState::Open));
    assert_eq!(
        d.pull.checks,
        Some(ChecksState::Success),
        "checks of the last commit"
    );
    assert_eq!(d.merge_methods, [MergeMethod::Merge, MergeMethod::Squash]);
    assert_eq!((d.mergeable, d.viewer_is_author), (Some(true), false));
    assert_eq!((d.total_commits, d.commits.len()), (2, 2));
    assert_eq!(d.commits[1].author.as_deref(), Some("Guest"));
    assert_eq!(d.files[0].change, "added");
    // Oldest first; the empty "commented" review is left out, the approval is kept.
    let entries: Vec<_> = d
        .comments
        .iter()
        .map(|c| (c.author.as_deref().unwrap_or(""), c.review))
        .collect();
    assert_eq!(
        entries,
        [
            ("cy", Some(ReviewState::Commented)),
            ("bob", None),
            ("dee", Some(ReviewState::Approved))
        ]
    );
    let err = pulls::pull_request_detail(&agent, &a, "t", "me", "app", 99).unwrap_err();
    assert!(err.to_string().contains("number of 99"), "{err}");
}

#[test]
fn pull_requests_are_reviewed_commented_and_merged() {
    let (host, log) = server(Arc::new(|url: &str, body: &str| match url {
        "/api/v3/repos/me/app/pulls/12/reviews" => (200, "{}".into()),
        "/api/v3/repos/me/app/issues/12/comments" => (201, "{}".into()),
        "/api/v3/repos/me/app/pulls/12/merge" if body.contains("\"sha\":\"1111") => {
            (200, r#"{"merged":true}"#.into())
        }
        "/api/v3/repos/me/app/pulls/12/merge" => (
            409,
            r#"{"message":"Head branch was modified. Review and try the merge again."}"#.into(),
        ),
        _ => (404, "{}".into()),
    }));
    let agent = hosting::http_agent();
    let a = account(&host);
    let last = |log: &Arc<Mutex<Vec<String>>>| log.lock().unwrap().last().cloned().unwrap();

    pulls::review_pull_request(&agent, &a, "t", "me", "app", 12, ReviewEvent::Approve, " ")
        .unwrap();
    assert_eq!(last(&log), r#"{"event":"APPROVE"}"#);
    pulls::review_pull_request(
        &agent,
        &a,
        "t",
        "me",
        "app",
        12,
        ReviewEvent::RequestChanges,
        "Rename it",
    )
    .unwrap();
    assert!(last(&log).contains(r#""event":"REQUEST_CHANGES""#));
    pulls::comment_pull_request(&agent, &a, "t", "me", "app", 12, " Thanks ").unwrap();
    assert_eq!(last(&log), r#"{"body":"Thanks"}"#);

    let sha = "1".repeat(40);
    pulls::merge_pull_request(&agent, &a, "t", "me", "app", 12, MergeMethod::Squash, &sha).unwrap();
    assert!(last(&log).contains(r#""merge_method":"squash""#));
    let other = "2".repeat(40);
    let err =
        pulls::merge_pull_request(&agent, &a, "t", "me", "app", 12, MergeMethod::Merge, &other)
            .unwrap_err();
    assert!(
        err.to_string().contains("Head branch was modified"),
        "{err}"
    );

    // Checked before any request.
    let before = log.lock().unwrap().len();
    let bad = [
        pulls::review_pull_request(&agent, &a, "t", "me", "app", 12, ReviewEvent::Comment, " "),
        pulls::comment_pull_request(&agent, &a, "t", "me", "app", 12, ""),
        pulls::merge_pull_request(&agent, &a, "t", "me", "app", 12, MergeMethod::Merge, "-x"),
    ];
    assert!(bad.iter().all(Result::is_err));
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn only_branches_still_at_the_merged_head_are_cleaned_up() {
    let origin = tempfile::tempdir().unwrap();
    let origin_path = dunce::canonicalize(origin.path()).unwrap();
    git()
        .command(["init", "-q", "--bare", "-b", "main"])
        .cwd(&origin_path)
        .run()
        .unwrap();
    let url = origin_path.to_string_lossy().into_owned();
    let w = Fixture::new();
    w.commit("a.txt", "a\n", "A");
    w.git(&["remote", "add", "origin", &url]);
    w.git(&["push", "-q", "origin", "main"]);
    // feature/done: merged at its tip. feature/behind: the PR got one more commit later.
    // feature/reused: recreated with new work after the merge.
    w.git(&["switch", "-q", "-c", "feature/done"]);
    w.commit("d.txt", "d\n", "Done");
    let done = w.git(&["rev-parse", "HEAD"]).trim().to_string();
    w.git(&["switch", "-q", "-c", "feature/behind"]);
    let behind_old = w.git(&["rev-parse", "HEAD"]).trim().to_string();
    w.commit("e.txt", "e\n", "Review fix");
    let behind_head = w.git(&["rev-parse", "HEAD"]).trim().to_string();
    w.git(&["switch", "-q", "--detach"]);
    w.git(&["branch", "-f", "feature/behind", &behind_old]);
    w.git(&["switch", "-q", "-c", "feature/reused", "main"]);
    w.commit("r.txt", "r\n", "New work");
    w.git(&["push", "-q", "origin", "feature/done", "feature/reused"]);
    w.git(&["switch", "-q", "main"]);

    let g = git();
    let c = |b: &str, s: &str| (b.to_string(), s.to_string());
    let kept = pulls::branches_within_heads(
        &g,
        w.path(),
        &[
            c("feature/done", &done),
            c("feature/behind", &behind_head),
            c("feature/reused", &done),
            c("main", &done),
            c("gone", &done),
            c("feature/done", "not-a-sha"),
        ],
    )
    .unwrap();
    assert_eq!(kept, ["feature/done", "feature/behind"]);

    // The remote branch goes only while it is still at the merged head.
    let cancel = CancelToken::new();
    let err = pulls::delete_remote_branch_at(&g, w.path(), "origin/feature/reused", &done, &cancel)
        .unwrap_err();
    assert!(err.to_string().contains("new commits"), "{err}");
    pulls::delete_remote_branch_at(&g, w.path(), "origin/feature/done", &done, &cancel).unwrap();
    let left = w.git(&["ls-remote", "--heads", "origin"]);
    assert!(
        left.contains("feature/reused") && !left.contains("feature/done"),
        "{left}"
    );
    assert!(pulls::delete_remote_branch_at(&g, w.path(), "origin/main", &done, &cancel).is_err());
}

#[test]
fn a_stacked_pull_request_is_retargeted() {
    let (host, log) = server(Arc::new(|url: &str, body: &str| {
        match url {
        "/api/v3/repos/me/app/pulls/14" if body.contains("main") => (200, "{}".into()),
        "/api/v3/repos/me/app/pulls/14" => (
            422,
            r#"{"message":"Validation Failed","errors":[{"message":"Proposed base gone does not exist"}]}"#
                .into(),
        ),
        _ => (404, "{}".into()),
    }
    }));
    let agent = hosting::http_agent();
    let a = account(&host);
    pulls::retarget_pull_request(&agent, &a, "t", "me", "app", 14, "main").unwrap();
    assert_eq!(log.lock().unwrap().last().unwrap(), r#"{"base":"main"}"#);
    assert!(REQUESTS
        .lock()
        .unwrap()
        .contains(&"PATCH /api/v3/repos/me/app/pulls/14".to_string()));
    let err = pulls::retarget_pull_request(&agent, &a, "t", "me", "app", 14, "gone").unwrap_err();
    assert!(err.to_string().contains("does not exist"), "{err}");
    let before = log.lock().unwrap().len();
    assert!(pulls::retarget_pull_request(&agent, &a, "t", "me", "app", 14, "-x").is_err());
    assert_eq!(log.lock().unwrap().len(), before);
}

#[test]
fn a_stack_is_found_and_restacked_after_a_squash_merge() {
    let w = Fixture::new();
    w.commit("a.txt", "a\n", "A");
    // feature/one (PR below) <- feature/two (stacked on it).
    w.git(&["switch", "-q", "-c", "feature/one"]);
    w.commit("one.txt", "1\n", "One");
    let one = w.git(&["rev-parse", "HEAD"]).trim().to_string();
    w.git(&["switch", "-q", "-c", "feature/two"]);
    w.commit("two.txt", "2\n", "Two");
    let g = git();
    let refs = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
    let base = pulls::nearest_base(
        &g,
        w.path(),
        "feature/two",
        &refs(&[
            "refs/heads/main",
            "refs/heads/feature/one",
            "refs/heads/nope",
            "--all",
        ]),
    )
    .unwrap();
    assert_eq!(base.as_deref(), Some("refs/heads/feature/one"));
    // A branch at the same commit as the candidate is not built on it.
    let base = pulls::nearest_base(
        &g,
        w.path(),
        "feature/one",
        &refs(&["refs/heads/main", "refs/heads/feature/one"]),
    )
    .unwrap();
    assert_eq!(base.as_deref(), Some("refs/heads/main"));

    let candidates = vec![(5, one.clone(), "refs/heads/main".to_string())];
    // feature/one is squash-merged into main: feature/two still carries its old commit.
    w.git(&["switch", "-q", "main"]);
    w.git(&["merge", "-q", "--squash", "feature/one"]);
    w.git(&["commit", "-q", "-m", "One (#5)"]);
    assert_eq!(
        pulls::stale_stack_base(&g, w.path(), "feature/two", &candidates).unwrap(),
        Some(5)
    );

    w.git(&["switch", "-q", "feature/two"]);
    let out = merge::rebase_onto_from(&g, w.path(), "main", &one).unwrap();
    assert_eq!(out.status, merge::OpStatus::Done);
    let log = w.git(&["log", "--format=%s", "main..feature/two"]);
    assert_eq!(log.trim(), "Two");
    assert_eq!(
        pulls::stale_stack_base(&g, w.path(), "feature/two", &candidates).unwrap(),
        None
    );
    assert!(w
        .git(&["for-each-ref", "refs/arbor/backup/"])
        .contains("rebase-"));

    // A merge commit keeps the head in main: nothing to restack then either.
    let merged = vec![(6, one, "refs/heads/feature/one".to_string())];
    assert_eq!(
        pulls::stale_stack_base(&g, w.path(), "feature/two", &merged).unwrap(),
        None
    );
}
