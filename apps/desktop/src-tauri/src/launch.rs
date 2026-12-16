//! Requests to open something in Arbor from outside the app: a folder given on the command
//! line or by the file explorer ("Open with Arbor"), or an `arbor://` link.
//!
//! Requests are queued here and the web view takes them with `take_open_requests`, once at
//! startup and again each time `OpenRequested` is emitted, so none is lost while the web
//! view is still loading.

use std::path::Path;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, Runtime, Url};
use tauri_specta::Event;

/// Something to open, as asked from outside the app.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpenRequest {
    /// Open the repository in (or above) this folder. `from_link` asks the user first: the
    /// folder was chosen by a link, maybe on a web page, not by the user.
    #[serde(rename_all = "camelCase")]
    Open { path: String, from_link: bool },
    /// Show the clone dialog filled with this URL. Nothing is cloned until the user confirms.
    Clone { url: String },
}

/// Emitted as `open-requested` when new requests are waiting in `take_open_requests`.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequested {
    pub count: u32,
}

/// Requests not yet taken by the web view.
#[derive(Default)]
pub struct Pending(Mutex<Vec<OpenRequest>>);

/// Reads an `arbor://` link:
/// - `arbor://open?path=/absolute/folder` opens a repository;
/// - `arbor://clone?url=https://host/owner/repo.git` fills the clone dialog.
///
/// Links come from web pages, so anything else is ignored: relative and network paths
/// (`\\server\share` would make Windows sign in to that server), and clone URLs other than
/// `https://`, `ssh://` or `user@host:path` (no `file://` or `ext::` transports). Nothing is
/// read on disk here; the web view asks the user before opening a linked folder.
pub fn parse_link(url: &Url) -> Option<OpenRequest> {
    if url.scheme() != "arbor" {
        return None;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
            .filter(|v| !v.trim().is_empty())
    };
    match url.host_str()? {
        "open" => {
            let path = param("path")?;
            is_local_path(Path::new(&path)).then_some(OpenRequest::Open {
                path,
                from_link: true,
            })
        }
        "clone" => {
            let remote = param("url")?;
            let scp_like = !remote.contains("://")
                && remote
                    .split_once(':')
                    .is_some_and(|(host, _)| host.contains('@') && !host.contains('/'));
            let allowed =
                remote.starts_with("https://") || remote.starts_with("ssh://") || scp_like;
            (allowed && !remote.starts_with('-')).then_some(OpenRequest::Clone { url: remote })
        }
        _ => None,
    }
}

/// Whether `path` is an absolute path on this machine's own disks, checked without touching
/// it. Anything else is refused: looking at a UNC path (`\\server\share`), or at a device
/// or NT path (`\\?\…`, `\\.\…`, `\??\…`), can make Windows sign in to another server.
fn is_local_path(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        // Deny by default: only a plain drive letter (`C:\…`) followed by a root.
        let mut components = path.components();
        matches!(
            components.next(),
            Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))
        ) && matches!(components.next(), Some(Component::RootDir))
    }
    #[cfg(not(windows))]
    {
        // `//host/…` may name a network location on some systems.
        let text = path.to_string_lossy();
        path.is_absolute() && !text.starts_with("//")
    }
}

/// Reads the arguments Arbor was started with (the first one is the program).
/// Options (`-…`) are skipped; relative folders are taken from `cwd`.
///
/// A launch that carries an `arbor:` link was started by the link handler, so only its
/// links are read: anything else on that command line could have been slipped into the
/// link. Network paths are refused before they are touched.
pub fn parse_args(args: &[String], cwd: &Path) -> Vec<OpenRequest> {
    let args = args.get(1..).unwrap_or_default();
    if args.iter().any(|a| a.starts_with("arbor:")) {
        return args
            .iter()
            .filter(|a| a.starts_with("arbor:"))
            .filter_map(|a| Url::parse(a).ok().and_then(|u| parse_link(&u)))
            .collect();
    }
    args.iter()
        .filter(|a| !a.starts_with('-') && !a.trim().is_empty())
        .filter_map(|arg| {
            if arg.starts_with("file:") {
                return Url::parse(arg).ok().and_then(|u| from_url(&u));
            }
            // `components()` drops `.` parts, so `arbor .` gives the folder itself.
            let path: std::path::PathBuf = cwd.join(arg).components().collect();
            (is_local_path(&path) && path.is_dir()).then(|| OpenRequest::Open {
                path: path.to_string_lossy().into_owned(),
                from_link: false,
            })
        })
        .collect()
}

/// Reads an `arbor://` link or a `file://` folder (macOS and Linux file managers send those).
pub fn from_url(url: &Url) -> Option<OpenRequest> {
    if url.scheme() == "file" {
        // `file://server/share` is a network path.
        if url
            .host_str()
            .is_some_and(|h| !h.is_empty() && h != "localhost")
        {
            return None;
        }
        let path = url.to_file_path().ok()?;
        return (is_local_path(&path) && path.is_dir()).then(|| OpenRequest::Open {
            path: path.to_string_lossy().into_owned(),
            from_link: false,
        });
    }
    parse_link(url)
}

/// Queues requests, tells the web view, and brings the window to the front.
pub fn push<R: Runtime>(app: &AppHandle<R>, requests: Vec<OpenRequest>) {
    if requests.is_empty() {
        return;
    }
    let count = requests.len() as u32;
    if let Some(pending) = app.try_state::<Pending>() {
        pending
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extend(requests);
    }
    if let Err(e) = (OpenRequested { count }).emit(app) {
        tracing::warn!("could not emit open-requested: {e}");
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Returns the requests waiting to be opened, and forgets them.
#[tauri::command]
#[specta::specta]
pub fn take_open_requests(pending: tauri::State<'_, Pending>) -> Vec<OpenRequest> {
    std::mem::take(&mut *pending.0.lock().unwrap_or_else(|e| e.into_inner()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(s: &str) -> Option<OpenRequest> {
        parse_link(&Url::parse(s).unwrap())
    }

    fn with(base: &str, key: &str, value: &str) -> Option<OpenRequest> {
        parse_link(&Url::parse_with_params(base, [(key, value)]).unwrap())
    }

    #[test]
    fn reads_open_links_with_absolute_paths_only() {
        let abs = if cfg!(windows) {
            "C:\\code\\app"
        } else {
            "/code/app"
        };
        assert_eq!(
            with("arbor://open", "path", abs),
            Some(OpenRequest::Open {
                path: abs.into(),
                from_link: true
            })
        );
        for network in [
            "\\\\attacker\\share\\repo",
            "//attacker/share/repo",
            "\\\\?\\UNC\\attacker\\share",
            "\\??\\UNC\\attacker\\share",
            "\\\\.\\UNC\\attacker\\share",
            "\\attacker\\share",
            "\\/attacker/share",
        ] {
            assert_eq!(with("arbor://open", "path", network), None, "{network}");
        }
        assert_eq!(link("arbor://open?path=code/app"), None);
        assert_eq!(link("arbor://open"), None);
    }

    #[test]
    fn reads_clone_links_for_network_remotes_only() {
        for ok in [
            "https://example.com/owner/repo.git",
            "ssh://git@example.com/owner/repo.git",
            "git@example.com:owner/repo.git",
        ] {
            assert_eq!(
                with("arbor://clone", "url", ok),
                Some(OpenRequest::Clone { url: ok.into() }),
                "{ok}"
            );
        }
        for bad in [
            "file:///etc",
            "ext::sh -c touch% /tmp/x",
            "-uhelp",
            "/local/repo",
            "http://example.com/x",
        ] {
            assert_eq!(with("arbor://clone", "url", bad), None, "{bad}");
        }
    }

    #[test]
    fn ignores_other_links() {
        assert_eq!(link("arbor://delete?path=/x"), None);
        assert_eq!(link("https://open?path=/x"), None);
    }

    #[test]
    fn reads_folders_and_links_from_arguments() {
        let dir = std::env::temp_dir();
        let args = vec![
            "arbor".to_string(),
            "--flag".into(),
            ".".into(),
            "no-such-folder-here".into(),
        ];
        assert_eq!(
            parse_args(&args, &dir),
            vec![OpenRequest::Open {
                path: dir
                    .components()
                    .collect::<std::path::PathBuf>()
                    .to_string_lossy()
                    .into_owned(),
                from_link: false,
            },]
        );
        // A link launch reads only its links.
        let link_launch = vec![
            "arbor".to_string(),
            "arbor://clone?url=https%3A%2F%2Fexample.com%2Fr.git".into(),
            ".".into(),
            "--other".into(),
        ];
        assert_eq!(
            parse_args(&link_launch, &dir),
            vec![OpenRequest::Clone {
                url: "https://example.com/r.git".into()
            }]
        );
        // Network paths are refused unread.
        let network = vec![
            "arbor".to_string(),
            "\\\\attacker\\share".into(),
            "//attacker/share".into(),
            "file://attacker/share/repo".into(),
        ];
        assert_eq!(parse_args(&network, &dir), vec![]);
        let folder = Url::from_directory_path(&dir).unwrap();
        assert!(matches!(from_url(&folder), Some(OpenRequest::Open { .. })));
    }
}
