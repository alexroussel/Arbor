//! External tools: code editors, terminals and diff tools found on this machine, and launching
//! them on a repository, a file in it, or two versions of a file. Programs are run directly,
//! never through a shell.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ToolKind {
    Editor,
    Terminal,
    /// Compares two files side by side.
    Diff,
}

/// A tool found on this machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ExternalTool {
    pub id: String,
    pub name: String,
    pub kind: ToolKind,
    /// Resolved executable (or app bundle on macOS).
    pub program: PathBuf,
}

/// How a tool is started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Launch {
    /// `program <repo> [<file>]`.
    Editor,
    /// `program` started in `<repo>`, in its own console window on Windows.
    ShellInDir,
    /// Windows Terminal: `wt -d <repo>`.
    WindowsTerminal,
    /// `program --working-directory=<repo>`.
    WorkingDirectoryFlag,
    /// `program --workdir <repo>`.
    WorkdirFlag,
    /// macOS app bundle: `open -a <bundle> <repo> [<file>]`.
    MacApp,
    /// Diff tool: `program <old> <new>`.
    DiffArgs,
    /// Editor used as a diff tool: `program --diff <old> <new>`.
    DiffFlag,
}

struct Known {
    id: &'static str,
    name: &'static str,
    kind: ToolKind,
    launch: Launch,
    /// Executable names looked up on `PATH` (without extension).
    bins: &'static [&'static str],
    /// macOS app bundle names in /Applications.
    mac_apps: &'static [&'static str],
    /// Executables relative to the Windows program folders (Program Files…), for tools
    /// whose installer does not add them to `PATH`.
    win_paths: &'static [&'static str],
}

const KNOWN: &[Known] = &[
    Known {
        id: "vscode",
        name: "Visual Studio Code",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["code"],
        mac_apps: &["Visual Studio Code.app"],
        win_paths: &[],
    },
    Known {
        id: "cursor",
        name: "Cursor",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["cursor"],
        mac_apps: &["Cursor.app"],
        win_paths: &[],
    },
    Known {
        id: "zed",
        name: "Zed",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["zed", "zeditor"],
        mac_apps: &["Zed.app"],
        win_paths: &[],
    },
    Known {
        id: "sublime",
        name: "Sublime Text",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["subl"],
        mac_apps: &["Sublime Text.app"],
        win_paths: &[],
    },
    Known {
        id: "idea",
        name: "IntelliJ IDEA",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["idea", "idea64"],
        mac_apps: &["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"],
        win_paths: &[],
    },
    Known {
        id: "webstorm",
        name: "WebStorm",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["webstorm", "webstorm64"],
        mac_apps: &["WebStorm.app"],
        win_paths: &[],
    },
    Known {
        id: "notepadpp",
        name: "Notepad++",
        kind: ToolKind::Editor,
        launch: Launch::Editor,
        bins: &["notepad++"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "windows-terminal",
        name: "Windows Terminal",
        kind: ToolKind::Terminal,
        launch: Launch::WindowsTerminal,
        bins: &["wt"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "pwsh",
        name: "PowerShell",
        kind: ToolKind::Terminal,
        launch: Launch::ShellInDir,
        bins: &["pwsh", "powershell"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "macos-terminal",
        name: "Terminal",
        kind: ToolKind::Terminal,
        launch: Launch::MacApp,
        bins: &[],
        mac_apps: &["Utilities/Terminal.app"],
        win_paths: &[],
    },
    Known {
        id: "iterm",
        name: "iTerm2",
        kind: ToolKind::Terminal,
        launch: Launch::MacApp,
        bins: &[],
        mac_apps: &["iTerm.app"],
        win_paths: &[],
    },
    Known {
        id: "gnome-terminal",
        name: "GNOME Terminal",
        kind: ToolKind::Terminal,
        launch: Launch::WorkingDirectoryFlag,
        bins: &["gnome-terminal"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "konsole",
        name: "Konsole",
        kind: ToolKind::Terminal,
        launch: Launch::WorkdirFlag,
        bins: &["konsole"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "xfce4-terminal",
        name: "Xfce Terminal",
        kind: ToolKind::Terminal,
        launch: Launch::WorkingDirectoryFlag,
        bins: &["xfce4-terminal"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "alacritty",
        name: "Alacritty",
        kind: ToolKind::Terminal,
        launch: Launch::ShellInDir,
        bins: &["alacritty"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "kitty",
        name: "kitty",
        kind: ToolKind::Terminal,
        launch: Launch::ShellInDir,
        bins: &["kitty"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "wezterm",
        name: "WezTerm",
        kind: ToolKind::Terminal,
        launch: Launch::ShellInDir,
        bins: &["wezterm"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "vscode-diff",
        name: "Visual Studio Code",
        kind: ToolKind::Diff,
        launch: Launch::DiffFlag,
        bins: &["code"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "cursor-diff",
        name: "Cursor",
        kind: ToolKind::Diff,
        launch: Launch::DiffFlag,
        bins: &["cursor"],
        mac_apps: &[],
        win_paths: &[],
    },
    Known {
        id: "meld",
        name: "Meld",
        kind: ToolKind::Diff,
        launch: Launch::DiffArgs,
        bins: &["meld"],
        mac_apps: &["Meld.app"],
        win_paths: &["Meld/Meld.exe"],
    },
    Known {
        id: "beyond-compare",
        name: "Beyond Compare",
        kind: ToolKind::Diff,
        launch: Launch::DiffArgs,
        bins: &["bcompare", "bcomp"],
        mac_apps: &["Beyond Compare.app"],
        win_paths: &["Beyond Compare 5/BComp.exe", "Beyond Compare 4/BComp.exe"],
    },
    Known {
        id: "winmerge",
        name: "WinMerge",
        kind: ToolKind::Diff,
        launch: Launch::DiffArgs,
        bins: &["WinMergeU"],
        mac_apps: &[],
        win_paths: &["WinMerge/WinMergeU.exe"],
    },
    Known {
        id: "kdiff3",
        name: "KDiff3",
        kind: ToolKind::Diff,
        launch: Launch::DiffArgs,
        bins: &["kdiff3"],
        mac_apps: &["kdiff3.app"],
        win_paths: &["KDiff3/kdiff3.exe", "KDiff3/bin/kdiff3.exe"],
    },
    Known {
        id: "p4merge",
        name: "P4Merge",
        kind: ToolKind::Diff,
        launch: Launch::DiffArgs,
        bins: &["p4merge"],
        mac_apps: &["p4merge.app"],
        win_paths: &["Perforce/p4merge.exe"],
    },
    Known {
        id: "kaleidoscope",
        name: "Kaleidoscope",
        kind: ToolKind::Diff,
        launch: Launch::DiffArgs,
        bins: &["ksdiff"],
        mac_apps: &[],
        win_paths: &[],
    },
];

/// Finds `name` on `path_var` (a `PATH`-style list), trying `PATHEXT` extensions on Windows.
fn find_on_path(name: &str, path_var: &OsString, exts: &[String]) -> Option<PathBuf> {
    std::env::split_paths(path_var).find_map(|dir| {
        if exts.is_empty() {
            let candidate = dir.join(name);
            return candidate.is_file().then_some(candidate);
        }
        exts.iter().find_map(|ext| {
            let candidate = dir.join(format!("{name}{ext}"));
            candidate.is_file().then_some(candidate)
        })
    })
}

fn path_exts() -> Vec<String> {
    if !cfg!(windows) {
        return Vec::new();
    }
    std::env::var("PATHEXT")
        .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
        .split(';')
        .filter(|e| !e.is_empty())
        .map(|e| e.to_ascii_lowercase())
        .collect()
}

/// Tools found with `path_var` as `PATH`, `applications` as the macOS apps folder and
/// `program_dirs` as the Windows program folders.
pub fn detect_in(
    path_var: &OsString,
    applications: Option<&Path>,
    program_dirs: &[PathBuf],
) -> Vec<ExternalTool> {
    let exts = path_exts();
    KNOWN
        .iter()
        .filter_map(|k| {
            let program = k
                .bins
                .iter()
                .find_map(|b| find_on_path(b, path_var, &exts))
                .or_else(|| {
                    k.win_paths.iter().find_map(|rel| {
                        program_dirs
                            .iter()
                            .map(|d| d.join(rel))
                            .find(|p| p.is_file())
                    })
                })
                .or_else(|| {
                    let apps = applications?;
                    k.mac_apps.iter().map(|a| apps.join(a)).find(|p| p.is_dir())
                })?;
            Some(ExternalTool {
                id: k.id.into(),
                name: k.name.into(),
                kind: k.kind,
                program,
            })
        })
        .collect()
}

/// Editors, terminals and diff tools installed on this machine, in a stable order.
pub fn detect() -> Vec<ExternalTool> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let apps = cfg!(target_os = "macos").then(|| Path::new("/Applications"));
    let mut program_dirs: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"] {
            if let Some(dir) = std::env::var_os(var).map(PathBuf::from) {
                if !program_dirs.contains(&dir) {
                    program_dirs.push(dir);
                }
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            program_dirs.push(PathBuf::from(local).join("Programs"));
        }
    }
    detect_in(&path, apps, &program_dirs)
}

fn known(tool: &ExternalTool) -> Result<&'static Known> {
    KNOWN
        .iter()
        .find(|k| k.id == tool.id)
        .ok_or_else(|| Error::InvalidInput(format!("unknown tool: {}", tool.id)))
}

/// The command that opens `tool` on `repo` (and `file`, a path relative to it, for editors).
pub fn launch_command(tool: &ExternalTool, repo: &Path, file: Option<&str>) -> Result<Command> {
    let known = known(tool)?;
    if known.kind == ToolKind::Diff {
        return Err(Error::InvalidInput(format!("not an editor: {}", tool.id)));
    }
    let file_path = match file {
        Some(f) => {
            let rel = Path::new(f);
            if rel.is_absolute()
                || rel
                    .components()
                    .any(|c| !matches!(c, std::path::Component::Normal(_)))
            {
                return Err(Error::InvalidInput(format!("invalid path: {f}")));
            }
            Some(repo.join(rel))
        }
        None => None,
    };
    let launch = if tool.program.extension().is_some_and(|e| e == "app") {
        Launch::MacApp
    } else {
        known.launch
    };
    let mut cmd = match launch {
        Launch::MacApp => {
            let mut c = Command::new("open");
            c.arg("-a").arg(&tool.program).arg(repo);
            if tool.kind == ToolKind::Editor {
                c.args(&file_path);
            }
            c
        }
        Launch::Editor => {
            let mut c = Command::new(&tool.program);
            c.arg(repo).args(&file_path);
            c
        }
        Launch::WindowsTerminal => {
            let mut c = Command::new(&tool.program);
            c.arg("-d").arg(repo);
            c
        }
        Launch::WorkingDirectoryFlag => {
            let mut flag = OsString::from("--working-directory=");
            flag.push(repo);
            let mut c = Command::new(&tool.program);
            c.arg(flag);
            c
        }
        Launch::WorkdirFlag => {
            let mut c = Command::new(&tool.program);
            c.arg("--workdir").arg(repo);
            c
        }
        Launch::DiffArgs | Launch::DiffFlag => {
            return Err(Error::InvalidInput(format!("not an editor: {}", tool.id)))
        }
        Launch::ShellInDir => {
            let mut c = Command::new(&tool.program);
            if tool.id == "pwsh" {
                c.arg("-NoExit");
            }
            c
        }
    };
    cmd.current_dir(repo);
    Ok(cmd)
}

/// The command that compares `old` with `new` in the diff tool `tool`.
pub fn diff_command(tool: &ExternalTool, repo: &Path, old: &Path, new: &Path) -> Result<Command> {
    let known = known(tool)?;
    let flag = match known.launch {
        Launch::DiffArgs => None,
        Launch::DiffFlag => Some("--diff"),
        _ => return Err(Error::InvalidInput(format!("not a diff tool: {}", tool.id))),
    };
    let mut cmd = if tool.program.extension().is_some_and(|e| e == "app") {
        // A new instance, so the arguments reach the app even when it is already running.
        let mut c = Command::new("open");
        c.arg("-n").arg("-a").arg(&tool.program).arg("--args");
        c
    } else {
        Command::new(&tool.program)
    };
    cmd.args(flag).arg(old).arg(new).current_dir(repo);
    Ok(cmd)
}

/// The command that opens a three-way merge in `tool`, writing the result to `merged`.
pub fn merge_command(
    tool: &ExternalTool,
    repo: &Path,
    base: &Path,
    ours: &Path,
    theirs: &Path,
    merged: &Path,
) -> Result<Command> {
    let known = known(tool)?;
    let (b, o, t, m) = (
        base.as_os_str(),
        ours.as_os_str(),
        theirs.as_os_str(),
        merged.as_os_str(),
    );
    let args: Vec<&std::ffi::OsStr> = match known.id {
        "vscode-diff" | "cursor-diff" => vec!["--wait".as_ref(), "--merge".as_ref(), o, t, b, m],
        "meld" => vec![o, b, t, "--output".as_ref(), m],
        "kdiff3" => vec![b, o, t, "-o".as_ref(), m],
        "p4merge" => vec![b, o, t, m],
        "beyond-compare" => vec![o, t, b, m],
        "winmerge" => vec!["/u".as_ref(), "/e".as_ref(), o, b, t, "/o".as_ref(), m],
        "kaleidoscope" => vec![
            "--merge".as_ref(),
            "--output".as_ref(),
            m,
            "--base".as_ref(),
            b,
            o,
            t,
        ],
        _ => {
            return Err(Error::InvalidInput(format!(
                "not a merge tool: {}",
                tool.id
            )))
        }
    };
    let mut cmd = if tool.program.extension().is_some_and(|e| e == "app") {
        let mut c = Command::new("open");
        c.arg("-n").arg("-a").arg(&tool.program).arg("--args");
        c
    } else {
        Command::new(&tool.program)
    };
    cmd.args(args).current_dir(repo);
    Ok(cmd)
}

/// Opens a three-way merge in `tool` without waiting for it.
pub fn launch_merge(
    tool: &ExternalTool,
    repo: &Path,
    base: &Path,
    ours: &Path,
    theirs: &Path,
    merged: &Path,
) -> Result<()> {
    spawn(tool, merge_command(tool, repo, base, ours, theirs, merged)?)
}

/// Writes the base, ours and theirs versions of `path` under a fresh folder of `root`, for an
/// external merge tool, and returns their paths in that order. A missing side is an empty file.
pub fn write_merge_files(
    root: &Path,
    path: &str,
    base: Option<&[u8]>,
    ours: Option<&[u8]>,
    theirs: Option<&[u8]>,
) -> Result<(PathBuf, PathBuf, PathBuf)> {
    let (b, o) = write_diff_files(root, path, base, ours, None)?;
    let dir = b
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| Error::InvalidInput(format!("invalid path: {path}")))?
        .to_path_buf();
    let name = b.file_name().map(PathBuf::from).unwrap_or_default();
    let t = dir.join("theirs").join(name);
    std::fs::create_dir_all(dir.join("theirs"))?;
    std::fs::write(&t, theirs.unwrap_or_default())?;
    Ok((b, o, t))
}

/// Starts `tool` on `repo` without waiting for it.
pub fn launch(tool: &ExternalTool, repo: &Path, file: Option<&str>) -> Result<()> {
    spawn(tool, launch_command(tool, repo, file)?)
}

/// Opens `old` and `new` in the diff tool `tool` without waiting for it.
pub fn launch_diff(tool: &ExternalTool, repo: &Path, old: &Path, new: &Path) -> Result<()> {
    spawn(tool, diff_command(tool, repo, old, new)?)
}

// `tool` only picks the console flags on Windows.
#[cfg_attr(not(windows), allow(unused_variables))]
fn spawn(tool: &ExternalTool, mut cmd: Command) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // A shell needs its own console; GUI tools must not flash one.
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let is_cmd_script = tool
            .program
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
        let flags = if tool.kind == ToolKind::Terminal && tool.id != "windows-terminal" {
            CREATE_NEW_CONSOLE
        } else if is_cmd_script {
            CREATE_NO_WINDOW
        } else {
            0
        };
        cmd.creation_flags(flags);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd.spawn()?;
    Ok(())
}

/// Temporary copies older than this are deleted the next time a diff is opened.
const DIFF_FILES_TTL: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// Writes both versions of `path` under a fresh folder of `root` (a per-user folder, such as
/// the app cache) for an external diff tool,
/// and returns `(old, new)`. A missing side is an empty file. When `new_on_disk` is given
/// (the working tree file) and exists, it is used as is, so edits made in the tool are kept.
pub fn write_diff_files(
    root: &Path,
    path: &str,
    old: Option<&[u8]>,
    new: Option<&[u8]>,
    new_on_disk: Option<PathBuf>,
) -> Result<(PathBuf, PathBuf)> {
    use std::sync::atomic::{AtomicU32, Ordering};
    static NEXT: AtomicU32 = AtomicU32::new(0);

    let name = path
        .rsplit(['/', '\\'])
        .next()
        .filter(|n| !n.is_empty() && *n != "." && *n != "..")
        .ok_or_else(|| Error::InvalidInput(format!("invalid path: {path}")))?;
    std::fs::create_dir_all(root)?;
    // Best effort: copies old enough that no tool is still showing them.
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > DIFF_FILES_TTL);
            if stale {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = root.join(format!(
        "{stamp}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    // The fresh folder must not exist yet, and files are created new: nothing already there
    // (a file or a symbolic link) is ever followed or overwritten.
    std::fs::create_dir(&dir)?;
    let write = |side: &str, content: Option<&[u8]>| -> Result<PathBuf> {
        use std::io::Write;
        let folder = dir.join(side);
        std::fs::create_dir(&folder)?;
        let file = folder.join(name);
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)?
            .write_all(content.unwrap_or_default())?;
        Ok(file)
    };
    let old_file = write("old", old)?;
    let new_file = match new_on_disk.filter(|p| p.is_file()) {
        Some(p) => p,
        None => write("new", new)?,
    };
    Ok((old_file, new_file))
}
