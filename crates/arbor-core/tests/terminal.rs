//! The integrated terminal runs the user's shell in a pseudo-terminal.

use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use arbor_core::terminal::{Terminal, TerminalOptions};

/// Waits until `needle` was printed `times` times. Like a terminal emulator, answers the
/// cursor position query ConPTY sends at startup (it waits for the answer before printing).
fn wait_for(term: &Terminal, output: &Arc<Mutex<String>>, needle: &str, times: usize) -> bool {
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut answered = 0;
    while Instant::now() < deadline {
        let text = output.lock().unwrap().clone();
        let queries = text.matches("\x1b[6n").count();
        while answered < queries {
            let _ = term.write("\x1b[1;1R");
            answered += 1;
        }
        if text.matches(needle).count() >= times {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

fn spawn(shell: Option<&str>) -> (Terminal, Arc<Mutex<String>>, mpsc::Receiver<Option<u32>>) {
    let dir = tempfile::tempdir().unwrap().keep();
    let output = Arc::new(Mutex::new(String::new()));
    let sink = output.clone();
    let (tx, rx) = mpsc::channel();
    let term = Terminal::spawn(
        &TerminalOptions {
            cwd: dir,
            shell: shell.map(str::to_string),
            cols: 80,
            rows: 24,
        },
        move |s| sink.lock().unwrap().push_str(&s),
        move |code| {
            let _ = tx.send(code);
        },
    )
    .unwrap();
    (term, output, rx)
}

#[test]
fn the_shell_runs_commands_and_reports_its_exit() {
    let (term, output, exited) = spawn(None);
    term.write("echo arbor-term-ok\r").unwrap();
    // The echo of the typed line plus the command's own output.
    assert!(
        wait_for(&term, &output, "arbor-term-ok", 2),
        "{:?}",
        output.lock().unwrap()
    );
    term.write("exit\r").unwrap();
    let code = exited.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(code, Some(0));
}

#[test]
fn an_unknown_shell_is_refused() {
    let r = Terminal::spawn(
        &TerminalOptions {
            cwd: std::env::temp_dir(),
            shell: Some("git".into()),
            cols: 80,
            rows: 24,
        },
        |_| {},
        |_| {},
    );
    assert!(r.is_err());
}

#[test]
fn the_shell_receives_input_and_can_be_killed() {
    let (term, output, exited) = spawn(None);
    term.resize(100, 30).unwrap();
    term.write("echo arbor-term-ok\r").unwrap();
    // The echo of the typed line plus the command's own output.
    assert!(
        wait_for(&term, &output, "arbor-term-ok", 2),
        "{:?}",
        output.lock().unwrap()
    );
    term.kill();
    assert!(exited.recv_timeout(Duration::from_secs(30)).is_ok());
}

#[test]
fn a_missing_folder_is_refused() {
    let r = Terminal::spawn(
        &TerminalOptions {
            cwd: "does/not/exist".into(),
            shell: None,
            cols: 80,
            rows: 24,
        },
        |_| {},
        |_| {},
    );
    assert!(r.is_err());
}
