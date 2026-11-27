//! External tool detection and launch commands (nothing is actually started).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use arbor_core::tools::{self, ExternalTool, ToolKind};

fn fake_bin(dir: &Path, name: &str) -> PathBuf {
    let file = if cfg!(windows) {
        dir.join(format!("{name}.cmd"))
    } else {
        dir.join(name)
    };
    std::fs::write(&file, "").unwrap();
    file
}

#[test]
fn detects_tools_on_path_and_mac_apps() {
    let bin = tempfile::tempdir().unwrap();
    let apps = tempfile::tempdir().unwrap();
    let code = fake_bin(bin.path(), "code");
    fake_bin(bin.path(), "konsole");
    std::fs::create_dir_all(apps.path().join("iTerm.app")).unwrap();

    let path = OsString::from(bin.path());
    let found = tools::detect_in(&path, Some(apps.path()));
    let ids: Vec<&str> = found.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, ["vscode", "iterm", "konsole"]);
    assert_eq!(found[0].program, code);
    assert_eq!(found[0].kind, ToolKind::Editor);
    assert_eq!(found[1].kind, ToolKind::Terminal);

    assert!(tools::detect_in(&OsString::new(), None).is_empty());
}

fn tool(id: &str, kind: ToolKind, program: &str) -> ExternalTool {
    ExternalTool {
        id: id.into(),
        name: id.into(),
        kind,
        program: PathBuf::from(program),
    }
}

fn args(cmd: &std::process::Command) -> Vec<String> {
    cmd.get_args()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn builds_launch_commands() {
    let repo = Path::new("/work/repo");
    let code = tool("vscode", ToolKind::Editor, "/bin/code");

    let c = tools::launch_command(&code, repo, None).unwrap();
    assert_eq!(c.get_program(), "/bin/code");
    assert_eq!(args(&c), [repo.to_string_lossy()]);
    assert_eq!(c.get_current_dir(), Some(repo));

    let c = tools::launch_command(&code, repo, Some("src/app.ts")).unwrap();
    assert_eq!(
        args(&c),
        [
            repo.to_string_lossy().into_owned(),
            repo.join("src/app.ts").to_string_lossy().into_owned()
        ]
    );

    let wt = tools::launch_command(
        &tool("windows-terminal", ToolKind::Terminal, "wt"),
        repo,
        None,
    )
    .unwrap();
    assert_eq!(
        args(&wt),
        ["-d".to_string(), repo.to_string_lossy().into_owned()]
    );

    let gnome = tools::launch_command(&tool("gnome-terminal", ToolKind::Terminal, "g"), repo, None)
        .unwrap();
    assert_eq!(
        args(&gnome),
        [format!("--working-directory={}", repo.display())]
    );

    let pwsh =
        tools::launch_command(&tool("pwsh", ToolKind::Terminal, "pwsh"), repo, None).unwrap();
    assert_eq!(args(&pwsh), ["-NoExit"]);

    let mac = tools::launch_command(
        &tool(
            "vscode",
            ToolKind::Editor,
            "/Applications/Visual Studio Code.app",
        ),
        repo,
        Some("a.txt"),
    )
    .unwrap();
    assert_eq!(mac.get_program(), "open");
    assert_eq!(args(&mac)[0], "-a");
}

#[test]
fn rejects_paths_outside_the_repository_and_unknown_tools() {
    let repo = Path::new("/work/repo");
    let code = tool("vscode", ToolKind::Editor, "/bin/code");
    for bad in ["../secret", "/etc/passwd", "a/../../b"] {
        assert!(
            tools::launch_command(&code, repo, Some(bad)).is_err(),
            "{bad}"
        );
    }
    assert!(tools::launch_command(&tool("evil", ToolKind::Editor, "/bin/sh"), repo, None).is_err());
}
