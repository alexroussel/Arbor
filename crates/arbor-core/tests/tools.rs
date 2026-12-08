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
    let found = tools::detect_in(&path, Some(apps.path()), &[]);
    let ids: Vec<&str> = found.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, ["vscode", "iterm", "konsole", "vscode-diff"]);
    assert_eq!(found[0].program, code);
    assert_eq!(found[0].kind, ToolKind::Editor);
    assert_eq!(found[1].kind, ToolKind::Terminal);

    assert!(tools::detect_in(&OsString::new(), None, &[]).is_empty());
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

#[test]
fn detects_diff_tools_in_program_folders() {
    let programs = tempfile::tempdir().unwrap();
    let winmerge = programs.path().join("WinMerge").join("WinMergeU.exe");
    std::fs::create_dir_all(winmerge.parent().unwrap()).unwrap();
    std::fs::write(&winmerge, "").unwrap();

    let found = tools::detect_in(&OsString::new(), None, &[programs.path().to_path_buf()]);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].id, "winmerge");
    assert_eq!(found[0].kind, ToolKind::Diff);
    assert_eq!(found[0].program, winmerge);
}

#[test]
fn builds_diff_commands() {
    let repo = Path::new("/work/repo");
    let (old, new) = (Path::new("/tmp/old/a.ts"), Path::new("/work/repo/a.ts"));
    let paths = [
        old.to_string_lossy().into_owned(),
        new.to_string_lossy().into_owned(),
    ];

    let meld =
        tools::diff_command(&tool("meld", ToolKind::Diff, "/bin/meld"), repo, old, new).unwrap();
    assert_eq!(meld.get_program(), "/bin/meld");
    assert_eq!(args(&meld), paths);
    assert_eq!(meld.get_current_dir(), Some(repo));

    let code = tools::diff_command(
        &tool("vscode-diff", ToolKind::Diff, "/bin/code"),
        repo,
        old,
        new,
    )
    .unwrap();
    assert_eq!(args(&code), ["--diff", &paths[0], &paths[1]]);

    let mac = tools::diff_command(
        &tool("meld", ToolKind::Diff, "/Applications/Meld.app"),
        repo,
        old,
        new,
    )
    .unwrap();
    assert_eq!(mac.get_program(), "open");
    assert_eq!(
        &args(&mac)[..4],
        ["-n", "-a", "/Applications/Meld.app", "--args"]
    );

    // Editors are not diff tools, and diff tools do not open a repository.
    let editor = tool("vscode", ToolKind::Editor, "/bin/code");
    assert!(tools::diff_command(&editor, repo, old, new).is_err());
    let diff = tool("meld", ToolKind::Diff, "/bin/meld");
    assert!(tools::launch_command(&diff, repo, None).is_err());
}

#[test]
fn builds_merge_commands() {
    let repo = Path::new("/work/repo");
    let (b, o, t, m) = (
        Path::new("/c/base"),
        Path::new("/c/ours"),
        Path::new("/c/theirs"),
        Path::new("/work/repo/a.ts"),
    );
    let run = |id: &str| {
        let cmd =
            tools::merge_command(&tool(id, ToolKind::Diff, "/bin/x"), repo, b, o, t, m).unwrap();
        args(&cmd)
    };
    assert_eq!(
        run("meld"),
        [
            "/c/ours",
            "/c/base",
            "/c/theirs",
            "--output",
            "/work/repo/a.ts"
        ]
    );
    assert_eq!(
        run("kdiff3"),
        ["/c/base", "/c/ours", "/c/theirs", "-o", "/work/repo/a.ts"]
    );
    assert_eq!(
        run("vscode-diff"),
        [
            "--wait",
            "--merge",
            "/c/ours",
            "/c/theirs",
            "/c/base",
            "/work/repo/a.ts"
        ]
    );
    let editor = tool("vscode", ToolKind::Editor, "/bin/code");
    assert!(tools::merge_command(&editor, repo, b, o, t, m).is_err());
}

#[test]
fn writes_three_versions_for_a_merge_tool() {
    let root = tempfile::tempdir().unwrap();
    let (b, o, t) =
        tools::write_merge_files(root.path(), "src/a.ts", Some(b"base"), Some(b"ours"), None)
            .unwrap();
    assert_eq!(std::fs::read(&b).unwrap(), b"base");
    assert_eq!(std::fs::read(&o).unwrap(), b"ours");
    assert_eq!(std::fs::read(&t).unwrap(), b"");
    assert!(t.ends_with("a.ts"));
}

#[test]
fn writes_both_versions_for_a_diff_tool() {
    let root = tempfile::tempdir().unwrap();
    let (old, new) =
        tools::write_diff_files(root.path(), "src/app.ts", Some(b"a\n"), Some(b"b\n"), None)
            .unwrap();
    assert_eq!(old.file_name().unwrap(), "app.ts");
    assert_eq!(std::fs::read(&old).unwrap(), b"a\n");
    assert_eq!(std::fs::read(&new).unwrap(), b"b\n");
    assert_ne!(old.parent(), new.parent());

    // An added file has an empty old side; the working tree file is used in place.
    let on_disk = root.path().join("worktree.txt");
    std::fs::write(&on_disk, "edit me").unwrap();
    let (old, new) = tools::write_diff_files(
        root.path(),
        "worktree.txt",
        None,
        None,
        Some(on_disk.clone()),
    )
    .unwrap();
    assert_eq!(std::fs::read(&old).unwrap(), b"");
    assert_eq!(new, on_disk);

    assert!(tools::write_diff_files(root.path(), "dir/", None, None, None).is_err());
}
