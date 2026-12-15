//! AI provider client against a tiny local HTTP server.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;

use arbor_core::ai::{self, AiProvider, AiProviderKind};
use arbor_core::git_exec::CancelToken;
use arbor_core::{ai_text, error::Error};
use common::{git, Fixture};

mod common;

/// Serves `routes` (path → JSON body) for `requests` requests and reports each request line
/// with its `Host` header, followed by the request body when there is one.
fn serve(
    routes: &'static [(&'static str, &'static str)],
    requests: usize,
) -> (u16, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for stream in listener.incoming().take(requests) {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut host = String::new();
            let mut length = 0usize;
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = n.trim().parse().unwrap();
                }
                if let Some(h) = line
                    .strip_prefix("Host: ")
                    .or_else(|| line.strip_prefix("host: "))
                {
                    host = h.trim().to_string();
                }
            }
            let mut body = vec![0; length];
            std::io::Read::read_exact(&mut reader, &mut body).unwrap();
            let path = first.split_whitespace().nth(1).unwrap_or("").to_string();
            let body = String::from_utf8_lossy(&body);
            let report = if body.is_empty() {
                format!("{path} {host}")
            } else {
                format!("{path} {host}\n{body}")
            };
            tx.send(report).unwrap();
            let (status, body) = routes
                .iter()
                .find(|(p, _)| *p == path)
                .map(|(_, b)| ("200 OK", *b))
                .unwrap_or(("404 Not Found", "{}"));
            write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        }
    });
    (port, rx)
}

#[test]
fn ollama_status_lists_models_sorted() {
    let (port, rx) = serve(
        &[
            ("/api/version", r#"{"version":"0.40.1"}"#),
            (
                "/api/tags",
                r#"{"models":[
                    {"name":"qwen2.5-coder:7b","size":4683087332,"details":{"family":"qwen2","parameter_size":"7.6B"}},
                    {"name":"Llama3.2:3b","size":2019393189,"details":{"family":"llama","parameter_size":"3.2B"}}
                ]}"#,
            ),
        ],
        2,
    );
    let status = ai::status(&AiProvider {
        kind: AiProviderKind::Ollama,
        url: format!("http://localhost:{port}/"),
    })
    .unwrap();
    assert_eq!(status.version.as_deref(), Some("0.40.1"));
    let names: Vec<_> = status.models.iter().map(|m| m.name.as_str()).collect();
    assert_eq!(names, ["Llama3.2:3b", "qwen2.5-coder:7b"]);
    assert_eq!(status.models[1].parameter_size.as_deref(), Some("7.6B"));
    assert_eq!(status.models[1].size, Some(4683087332.0));
    // The request went to the checked address, with the name kept in the Host header.
    assert_eq!(rx.recv().unwrap(), format!("/api/version localhost:{port}"));
    assert_eq!(rx.recv().unwrap(), format!("/api/tags localhost:{port}"));
}

#[test]
fn openai_compatible_status_adds_v1() {
    let (port, rx) = serve(
        &[(
            "/v1/models",
            r#"{"object":"list","data":[{"id":"qwen2.5-coder-7b-instruct","object":"model"},{"id":"gemma-3-4b","object":"model"}]}"#,
        )],
        1,
    );
    let status = ai::status(&AiProvider {
        kind: AiProviderKind::OpenAiCompatible,
        url: format!("http://127.0.0.1:{port}"),
    })
    .unwrap();
    assert_eq!(status.version, None);
    let names: Vec<_> = status.models.iter().map(|m| m.name.as_str()).collect();
    assert_eq!(names, ["gemma-3-4b", "qwen2.5-coder-7b-instruct"]);
    assert!(rx.recv().unwrap().starts_with("/v1/models "));
}

#[test]
fn server_errors_and_public_hosts_are_reported() {
    let (port, _rx) = serve(&[], 1);
    let e = ai::status(&AiProvider {
        kind: AiProviderKind::Ollama,
        url: format!("http://127.0.0.1:{port}"),
    })
    .unwrap_err();
    assert_eq!(e.code(), "http_failed", "{e}");

    let e = ai::status(&AiProvider {
        kind: AiProviderKind::OpenAiCompatible,
        url: "http://1.1.1.1/v1".into(),
    })
    .unwrap_err();
    assert_eq!(e.code(), "host_not_local", "{e}");
}

const PULL: &str = concat!(
    "{\"status\":\"pulling manifest\"}\n",
    "{\"status\":\"pulling 6a0746a1ec1a\",\"digest\":\"sha256:6a07\",\"total\":1000,\"completed\":250}\n",
    "{\"status\":\"pulling 6a0746a1ec1a\",\"digest\":\"sha256:6a07\",\"total\":1000,\"completed\":1000}\n",
    "{\"status\":\"verifying sha256 digest\"}\n",
    "{\"status\":\"success\"}\n",
);

fn ollama(port: u16) -> AiProvider {
    AiProvider {
        kind: AiProviderKind::Ollama,
        url: format!("http://127.0.0.1:{port}"),
    }
}

#[test]
fn pull_reports_progress_until_success() {
    let (port, rx) = serve(&[("/api/pull", PULL)], 1);
    let mut steps = Vec::new();
    ai::pull(
        &ollama(port),
        "qwen2.5-coder:3b",
        &CancelToken::new(),
        |p| steps.push((p.status, p.completed, p.total)),
    )
    .unwrap();
    assert_eq!(steps.len(), 5);
    assert_eq!(
        steps[1],
        ("pulling 6a0746a1ec1a".into(), Some(250), Some(1000))
    );
    assert_eq!(steps[4].0, "success");
    assert!(rx.recv().unwrap().starts_with("/api/pull "));
}

#[test]
fn pull_errors_cancel_and_bad_names() {
    let (port, _rx) = serve(
        &[(
            "/api/pull",
            "{\"error\":\"pull model manifest: file does not exist\"}\n",
        )],
        1,
    );
    let e = ai::pull(&ollama(port), "nope:1b", &CancelToken::new(), |_| {}).unwrap_err();
    assert!(e.to_string().contains("file does not exist"), "{e}");

    let (port, _rx) = serve(&[("/api/pull", PULL)], 1);
    let cancel = CancelToken::new();
    let mut seen = 0;
    let e = ai::pull(&ollama(port), "qwen2.5-coder:3b", &cancel, |_| {
        seen += 1;
        cancel.cancel();
    })
    .unwrap_err();
    assert_eq!(e.code(), "cancelled");
    assert_eq!(seen, 1);

    let e = ai::pull(&ollama(1), "two words", &CancelToken::new(), |_| {}).unwrap_err();
    assert_eq!(e.code(), "invalid_input");
    let e = ai::pull(
        &AiProvider {
            kind: AiProviderKind::OpenAiCompatible,
            url: "http://127.0.0.1:1/v1".into(),
        },
        "x",
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert_eq!(e.code(), "invalid_input");
}

#[test]
fn latency_of_both_servers() {
    let (port, _rx) = serve(
        &[(
            "/api/generate",
            concat!(
                "{\"response\":\"OK\",\"done\":false}\n",
                "{\"response\":\"\",\"done\":true,\"eval_count\":20,\"eval_duration\":500000000}\n",
            ),
        )],
        1,
    );
    let r = ai::latency(&ollama(port), "qwen2.5-coder:3b", &CancelToken::new()).unwrap();
    assert_eq!(r.tokens_per_second, Some(40.0));
    assert!(r.first_token_ms <= r.total_ms);

    let (port, rx) = serve(
        &[(
            "/v1/chat/completions",
            concat!(
                "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"OK\"}}]}\n\n",
                "data: [DONE]\n\n",
            ),
        )],
        1,
    );
    let r = ai::latency(
        &AiProvider {
            kind: AiProviderKind::OpenAiCompatible,
            url: format!("http://127.0.0.1:{port}"),
        },
        "gemma-3-4b",
        &CancelToken::new(),
    )
    .unwrap();
    assert_eq!(r.tokens_per_second, None);
    assert!(rx.recv().unwrap().starts_with("/v1/chat/completions "));

    let (port, _rx) = serve(&[], 1);
    let e = ai::latency(&ollama(port), "missing", &CancelToken::new()).unwrap_err();
    assert_eq!(e.code(), "http_failed");
}

#[test]
fn endless_lines_are_cut_off() {
    // 2 MiB without a line break: refused once the 1 MiB limit is reached.
    let body: &'static str = Box::leak("x".repeat(2 * 1024 * 1024).into_boxed_str());
    let routes: &'static [(&'static str, &'static str)] =
        Box::leak(vec![("/api/pull", body)].into_boxed_slice());
    let (port, _rx) = serve(routes, 1);
    let e = ai::pull(
        &ollama(port),
        "qwen2.5-coder:3b",
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(e.to_string().contains("line too long"), "{e}");
}

const CHAT: &str = concat!(
    "{\"message\":{\"role\":\"assistant\",\"content\":\"<think>hm</think>feat(core): \"},\"done\":false}\n",
    "{\"message\":{\"role\":\"assistant\",\"content\":\"add greeting\\n\\nSays hello.\"},\"done\":false}\n",
    "{\"message\":{\"role\":\"assistant\",\"content\":\"\"},\"done\":true}\n",
);

#[test]
fn commit_message_from_the_staged_diff() {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "feat(core): start");
    f.commit("b.txt", "two\n", "fix(ui): tweak");
    f.write("hello.rs", "fn hello() {}\n");
    f.write("Cargo.lock", "# lock\n");
    f.write("unstaged.txt", "not staged\n");
    f.git(&["add", "hello.rs", "Cargo.lock"]);

    let (port, rx) = serve(&[("/api/chat", CHAT)], 1);
    let mut streamed = String::new();
    let m = ai_text::commit_message(
        &git(),
        f.path(),
        &ollama(port),
        "qwen2.5-coder:3b",
        false,
        &CancelToken::new(),
        |t| streamed.push_str(t),
    )
    .unwrap();
    assert_eq!(m.summary, "feat(core): add greeting");
    assert_eq!(m.description, "Says hello.");
    assert_eq!(m.omitted.len(), 1);
    assert_eq!(m.omitted[0].path, "Cargo.lock");
    assert!(streamed.ends_with("Says hello."));

    let request = rx.recv().unwrap();
    assert!(
        request.starts_with(&format!("/api/chat 127.0.0.1:{port}")),
        "{request}"
    );
    let body: serde_json::Value =
        serde_json::from_str(request.split_once('\n').unwrap().1).unwrap();
    assert_eq!(body["model"], "qwen2.5-coder:3b");
    let prompt = body["messages"][1]["content"].as_str().unwrap();
    assert!(prompt.contains("+fn hello() {}"));
    assert!(prompt.contains("- Cargo.lock (lock file)"));
    assert!(!prompt.contains("not staged"));
    assert!(!prompt.contains("# lock"));
    assert!(body["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("Conventional Commits"));
}

#[test]
fn commit_message_needs_staged_changes_and_amend_sees_the_last_commit() {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "Add a");
    f.commit("b.txt", "two\n", "Add b");
    let e = ai_text::commit_message(
        &git(),
        f.path(),
        &ollama(1),
        "m",
        false,
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");

    // Amend: the diff covers the last commit plus what is staged.
    let diff = ai_text::staged_diff(&git(), f.path(), true).unwrap();
    assert!(diff.contains("+++ b/b.txt"), "{diff}");
    assert!(!diff.contains("a.txt"));
    // Root commit: shown whole.
    let root = Fixture::new();
    root.commit("only.txt", "x\n", "Root");
    let diff = ai_text::staged_diff(&git(), root.path(), true).unwrap();
    assert!(diff.contains("+++ b/only.txt"), "{diff}");
}

#[test]
fn chat_errors_and_cancel() {
    let (port, _rx) = serve(&[("/api/chat", "{\"error\":\"model 'x' not found\"}\n")], 1);
    let msg = [ai::ChatMessage {
        role: "user",
        content: "hi".into(),
    }];
    let opts = ai::ChatOptions {
        max_tokens: 8,
        temperature: 0.0,
        context: 2048,
    };
    let e = ai::chat(&ollama(port), "x", &msg, opts, &CancelToken::new(), |_| {}).unwrap_err();
    assert!(e.to_string().contains("not found"), "{e}");

    let (port, _rx) = serve(&[("/api/chat", CHAT)], 1);
    let token = CancelToken::new();
    token.cancel();
    let e = ai::chat(&ollama(port), "x", &msg, opts, &token, |_| {}).unwrap_err();
    assert!(matches!(e, Error::Cancelled), "{e}");

    let e = ai::chat(&ollama(1), " ", &msg, opts, &CancelToken::new(), |_| {}).unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");
}

/// A fake Ollama `/api/chat` answering `text` in one piece.
fn chat_reply(text: &str) -> &'static [(&'static str, &'static str)] {
    let line =
        serde_json::json!({ "message": { "role": "assistant", "content": text }, "done": false });
    let body = format!("{line}\n{{\"message\":{{\"content\":\"\"}},\"done\":true}}\n");
    Box::leak(vec![("/api/chat", &*Box::leak(body.into_boxed_str()))].into_boxed_slice())
}

/// Runs `request` against a fake server; returns the answer and the user prompt sent.
fn write(f: &Fixture, request: ai_text::AiRequest, reply: &str) -> (ai_text::AiAnswer, String) {
    let (port, rx) = serve(chat_reply(reply), 1);
    let answer = ai_text::write(
        &git(),
        f.path(),
        &ollama(port),
        "m",
        &request,
        &CancelToken::new(),
        |_| {},
    )
    .unwrap();
    let request = rx.recv().unwrap();
    let body: serde_json::Value =
        serde_json::from_str(request.split_once('\n').unwrap().1).unwrap();
    let prompt = body["messages"][1]["content"].as_str().unwrap().to_string();
    (answer, prompt)
}

#[test]
fn stash_message_sees_staged_unstaged_and_new_files() {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "Add a");
    f.write("a.txt", "one\nstaged\n");
    f.git(&["add", "a.txt"]);
    f.write("a.txt", "one\nstaged\nunstaged\n");
    f.write("new.txt", "brand new\n");
    let (answer, prompt) = write(
        &f,
        ai_text::AiRequest::StashMessage,
        "\"Tweak a and add new.\"",
    );
    assert_eq!(answer.title, "Tweak a and add new");
    assert!(
        prompt.contains("+staged") && prompt.contains("+unstaged"),
        "{prompt}"
    );
    assert!(prompt.contains("New files:\n- new.txt"), "{prompt}");

    let clean = Fixture::new();
    clean.commit("a.txt", "one\n", "Add a");
    let e = ai_text::write(
        &git(),
        clean.path(),
        &ollama(1),
        "m",
        &ai_text::AiRequest::StashMessage,
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");
}

#[test]
fn explanations_of_a_commit_and_a_range() {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "Add a");
    let second = f.commit("b.txt", "two\n", "Add b because of c");
    let third = f.commit("c.txt", "three\n", "Add c");

    let (answer, prompt) = write(
        &f,
        ai_text::AiRequest::ExplainCommit {
            sha: second.clone(),
        },
        "```markdown\nAdds **b**.\n\n```rust\nlet x = 1;\n```\n```",
    );
    assert_eq!(answer.title, "");
    assert_eq!(answer.text, "Adds **b**.\n\n```rust\nlet x = 1;\n```");
    assert!(prompt.contains("Add b because of c"));
    assert!(
        prompt.contains("+++ b/b.txt") && !prompt.contains("c.txt"),
        "{prompt}"
    );

    let (_, prompt) = write(
        &f,
        ai_text::AiRequest::ExplainRange {
            from: second,
            to: third,
        },
        "Two files.",
    );
    assert!(prompt.contains("- Add c\n- Add b because of c"), "{prompt}");
    assert!(prompt.contains("+++ b/b.txt") && prompt.contains("+++ b/c.txt"));
    assert!(!prompt.contains("a.txt"), "{prompt}");

    let e = ai_text::write(
        &git(),
        f.path(),
        &ollama(1),
        "m",
        &ai_text::AiRequest::ExplainCommit {
            sha: "--output=x".into(),
        },
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");
}

#[test]
fn pull_request_text_covers_the_branch_only() {
    let f = Fixture::new();
    f.commit("a.txt", "one\n", "Add a");
    f.git(&["checkout", "-q", "-b", "feature"]);
    f.commit("feature.txt", "f\n", "Add feature");
    f.git(&["checkout", "-q", "main"]);
    f.commit("main.txt", "m\n", "Main moves on");

    let (answer, prompt) = write(
        &f,
        ai_text::AiRequest::PullRequest {
            base: "main".into(),
            head: "feature".into(),
        },
        "Title: Add the feature\n\nAdds it.\n\n- feature.txt",
    );
    assert_eq!(answer.title, "Add the feature");
    assert_eq!(answer.text, "Adds it.\n\n- feature.txt");
    assert!(prompt.contains("Branch feature into main."));
    assert!(prompt.contains("- Add feature"));
    assert!(
        !prompt.contains("Main moves on") && !prompt.contains("main.txt"),
        "{prompt}"
    );

    let e = ai_text::write(
        &git(),
        f.path(),
        &ollama(1),
        "m",
        &ai_text::AiRequest::PullRequest {
            base: "feature".into(),
            head: "feature".into(),
        },
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");
}

#[test]
fn conflict_hunk_suggestion_sees_both_sides_and_context() {
    let f = Fixture::new();
    let mut base = String::new();
    for i in 0..60 {
        base.push_str(&format!("line {i}\n"));
    }
    f.commit("app.txt", &base, "Base");
    f.git(&["checkout", "-q", "-b", "other"]);
    f.commit(
        "app.txt",
        &base.replace("line 30\n", "line 30 theirs\n"),
        "Theirs",
    );
    f.git(&["checkout", "-q", "main"]);
    f.commit(
        "app.txt",
        &base.replace("line 30\n", "line 30 ours\n"),
        "Ours",
    );
    let _ = git().command(["merge", "other"]).cwd(f.path()).run();

    let (answer, prompt) = write(
        &f,
        ai_text::AiRequest::ConflictHunk {
            path: "app.txt".into(),
            index: 0,
        },
        "```\nline 30 ours and theirs\n```",
    );
    assert_eq!(answer.text, "line 30 ours and theirs");
    assert!(
        prompt.contains("--- ours (current branch) ---\nline 30 ours\n"),
        "{prompt}"
    );
    assert!(prompt.contains("--- base ---\nline 30\n"), "{prompt}");
    assert!(
        prompt.contains("--- theirs (incoming) ---\nline 30 theirs\n"),
        "{prompt}"
    );
    // 20 lines of context on each side, not the whole file.
    assert!(
        prompt.contains("\nline 10\n") && !prompt.contains("\nline 9\n"),
        "{prompt}"
    );
    assert!(
        prompt.contains("\nline 50\n") && !prompt.contains("\nline 51\n"),
        "{prompt}"
    );

    let e = ai_text::write(
        &git(),
        f.path(),
        &ollama(1),
        "m",
        &ai_text::AiRequest::ConflictHunk {
            path: "app.txt".into(),
            index: 3,
        },
        &CancelToken::new(),
        |_| {},
    )
    .unwrap_err();
    assert!(matches!(e, Error::InvalidInput(_)), "{e}");
}

#[test]
fn compose_plan_from_the_model() {
    use arbor_core::compose;
    let f = Fixture::new();
    f.commit("a.txt", "a\n", "feat(core): add a");
    f.write("a.txt", "a2\n");
    f.write("b.txt", "b\n");
    let changes = compose::changes(&git(), f.path()).unwrap();
    let reply =
        "{\"commits\":[{\"summary\":\"feat(core): new b\",\"description\":\"\",\"hunks\":[1]},\
                 {\"summary\":\"fix(core): a2\",\"hunks\":[0]}]}";
    let (port, rx) = serve(chat_reply(reply), 1);
    let plan = compose::propose(
        &git(),
        f.path(),
        &ollama(port),
        "m",
        &changes,
        &CancelToken::new(),
        |_| {},
    )
    .unwrap();
    assert_eq!(plan.len(), 2);
    assert_eq!(plan[0].units, vec![1]);
    let request = rx.recv().unwrap();
    let body: serde_json::Value =
        serde_json::from_str(request.split_once('\n').unwrap().1).unwrap();
    let prompt = body["messages"][1]["content"].as_str().unwrap();
    assert!(prompt.contains("[0] a.txt @@ -1 +1 @@"), "{prompt}");
    assert!(
        prompt.contains("[1] b.txt new file (+1 -0)\n+b\n"),
        "{prompt}"
    );
    assert!(body["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("Conventional Commits"));
}
