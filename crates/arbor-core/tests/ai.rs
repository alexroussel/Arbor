//! AI provider client against a tiny local HTTP server.

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::thread;

use arbor_core::ai::{self, AiProvider, AiProviderKind};

/// Serves `routes` (path → JSON body) for `requests` requests and reports each request line
/// with its `Host` header.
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
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(h) = line
                    .strip_prefix("Host: ")
                    .or_else(|| line.strip_prefix("host: "))
                {
                    host = h.trim().to_string();
                }
            }
            let path = first.split_whitespace().nth(1).unwrap_or("").to_string();
            tx.send(format!("{path} {host}")).unwrap();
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
