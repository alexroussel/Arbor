//! IPC commands. Every type crossing the boundary derives `specta::Type` so the
//! TypeScript bindings are generated, never written by hand.

use std::path::PathBuf;

use arbor_core::git_exec::{CancelToken, MIN_GIT_VERSION};
use arbor_core::repo::{self, CloneOptions, InitOptions};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use tauri_specta::Event;

use crate::state::AppState;

/// Error returned to the frontend. `code` is stable and maps to a translated message.
#[derive(Debug, Serialize, Type)]
pub struct IpcError {
    pub code: String,
    pub message: String,
}

impl From<arbor_core::Error> for IpcError {
    fn from(e: arbor_core::Error) -> Self {
        Self {
            code: e.code().to_string(),
            message: e.to_string(),
        }
    }
}

type IpcResult<T> = Result<T, IpcError>;

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GitInfo {
    /// `None` when git was not found.
    pub version: Option<String>,
    pub minimum: String,
    pub supported: bool,
    pub program: String,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
    pub head_branch: Option<String>,
    pub is_bare: bool,
}

impl From<repo::RepoInfo> for RepoInfo {
    fn from(r: repo::RepoInfo) -> Self {
        Self {
            path: r.path.to_string_lossy().into_owned(),
            name: r.name,
            head_branch: r.head_branch,
            is_bare: r.is_bare,
        }
    }
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    pub name: String,
    /// Unix time in milliseconds.
    pub last_opened: i64,
    pub pinned: bool,
    pub exists: bool,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InitRequest {
    pub path: String,
    pub initial_branch: Option<String>,
    pub gitignore: Option<String>,
    pub license: Option<String>,
}

#[derive(Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CloneRequest {
    /// Frontend-generated id used for progress events and cancellation.
    pub op_id: String,
    pub url: String,
    pub destination: String,
    pub depth: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OpEventKind {
    Start {
        label: String,
    },
    Progress {
        phase: String,
        percent: Option<u8>,
        line: String,
    },
    Done,
    Error {
        code: String,
        message: String,
    },
}

/// Emitted as `op-event` for every long-running operation.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct OpEvent {
    pub op_id: String,
    pub event: OpEventKind,
}

#[tauri::command]
#[specta::specta]
pub fn git_info(state: State<'_, AppState>) -> GitInfo {
    if let Some(started) = crate::STARTED.get() {
        tracing::info!(
            elapsed_ms = started.elapsed().as_millis() as u64,
            "frontend ready (first IPC call)"
        );
    }
    let program = state.git.program().to_string_lossy().into_owned();
    match state.git.version() {
        Ok(v) => GitInfo {
            version: Some(v.to_string()),
            minimum: MIN_GIT_VERSION.to_string(),
            supported: v >= MIN_GIT_VERSION,
            program,
        },
        Err(_) => GitInfo {
            version: None,
            minimum: MIN_GIT_VERSION.to_string(),
            supported: false,
            program,
        },
    }
}

#[tauri::command]
#[specta::specta]
pub fn list_recent_repos(state: State<'_, AppState>) -> IpcResult<Vec<RecentRepo>> {
    let store = state.store.lock().expect("store poisoned");
    Ok(store
        .list_recent(200)?
        .into_iter()
        .map(|r| RecentRepo {
            path: r.path.to_string_lossy().into_owned(),
            name: r.name,
            last_opened: r.last_opened,
            pinned: r.pinned,
            exists: r.exists,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub fn remove_recent_repo(state: State<'_, AppState>, path: String) -> IpcResult<bool> {
    let store = state.store.lock().expect("store poisoned");
    Ok(store.remove_recent(&PathBuf::from(path))?)
}

#[tauri::command]
#[specta::specta]
pub fn set_recent_repo_pinned(
    state: State<'_, AppState>,
    path: String,
    pinned: bool,
) -> IpcResult<()> {
    let store = state.store.lock().expect("store poisoned");
    Ok(store.set_pinned(&PathBuf::from(path), pinned)?)
}

fn remember(state: &AppState, info: &repo::RepoInfo) -> IpcResult<()> {
    let store = state.store.lock().expect("store poisoned");
    store.touch_recent(&info.path, &info.name)?;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn open_repository(state: State<'_, AppState>, path: String) -> IpcResult<RepoInfo> {
    let info = repo::discover(&PathBuf::from(path))?;
    remember(&state, &info)?;
    Ok(info.into())
}

#[tauri::command]
#[specta::specta]
pub async fn init_repository(
    state: State<'_, AppState>,
    request: InitRequest,
) -> IpcResult<RepoInfo> {
    let info = repo::init(
        &state.git,
        &PathBuf::from(&request.path),
        &InitOptions {
            initial_branch: request.initial_branch,
            gitignore: request.gitignore,
            license: request.license,
        },
    )?;
    remember(&state, &info)?;
    Ok(info.into())
}

#[tauri::command]
#[specta::specta]
pub async fn clone_repository(
    app: AppHandle,
    state: State<'_, AppState>,
    request: CloneRequest,
) -> IpcResult<RepoInfo> {
    let op_id = request.op_id.clone();
    let token = CancelToken::new();
    state
        .ops
        .lock()
        .expect("ops poisoned")
        .insert(op_id.clone(), token.clone());

    let emit = {
        let app = app.clone();
        let op_id = op_id.clone();
        move |event: OpEventKind| {
            let _ = OpEvent {
                op_id: op_id.clone(),
                event,
            }
            .emit(&app);
        }
    };
    emit(OpEventKind::Start {
        label: format!("clone {}", request.url),
    });

    let git = state.git.clone();
    let progress_emit = emit.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        repo::clone(
            &git,
            &request.url,
            &PathBuf::from(&request.destination),
            &CloneOptions {
                depth: request.depth,
            },
            &token,
            |p| {
                progress_emit(OpEventKind::Progress {
                    phase: p.phase,
                    percent: p.percent,
                    line: p.line,
                })
            },
        )
    })
    .await
    .map_err(|e| IpcError {
        code: "internal".into(),
        message: e.to_string(),
    })?;

    state.ops.lock().expect("ops poisoned").remove(&op_id);

    match result {
        Ok(info) => {
            remember(&state, &info)?;
            emit(OpEventKind::Done);
            Ok(info.into())
        }
        Err(e) => {
            let err = IpcError::from(e);
            emit(OpEventKind::Error {
                code: err.code.clone(),
                message: err.message.clone(),
            });
            Err(err)
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn cancel_operation(state: State<'_, AppState>, op_id: String) -> bool {
    match state.ops.lock().expect("ops poisoned").get(&op_id) {
        Some(token) => {
            token.cancel();
            true
        }
        None => false,
    }
}

/// Native folder picker. Returns `None` when the user cancels.
#[tauri::command]
#[specta::specta]
pub async fn pick_folder(app: AppHandle, title: String) -> Option<String> {
    let (tx, rx) = tokio_oneshot();
    app.dialog()
        .file()
        .set_title(title)
        .pick_folder(move |folder| {
            let _ = tx.send(folder.and_then(|f| f.into_path().ok()));
        });
    rx.await
        .ok()
        .flatten()
        .map(|p| p.to_string_lossy().into_owned())
}

fn tokio_oneshot<T>() -> (
    futures_channel::oneshot::Sender<T>,
    futures_channel::oneshot::Receiver<T>,
) {
    futures_channel::oneshot::channel()
}
