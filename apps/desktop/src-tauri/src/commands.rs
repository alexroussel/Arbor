//! IPC commands. Every type crossing the boundary derives `specta::Type` so the
//! TypeScript bindings are generated, never written by hand.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use arbor_core::branch::{self, CheckoutKind, CheckoutResult, ResetMode, ResetPreview};
use arbor_core::commit::{self as commit_info, CommitDetails};
use arbor_core::conflict::{self, ConflictFile, Side};
use arbor_core::diff::{self, DiffTarget, FileDiff, LineRef, PartialOp};
use arbor_core::flow;
use arbor_core::git_exec::{CancelToken, MIN_GIT_VERSION};
use arbor_core::graph::{Graph, GraphRef, GraphRow, LayoutOptions};
use arbor_core::history::{self, Blame, HistoryEntry};
use arbor_core::hosting;
use arbor_core::ignore::{self, IgnoreScope};
use arbor_core::journal::{self, Entry, EntrySummary, Head, JournalState};
use arbor_core::lfs;
use arbor_core::merge::{
    self, MergeMode, MergePreview, OpOutcome, OpStatus, PausedAction, PausedState, RebasePlan,
    RebaseStep,
};
use arbor_core::patch::{self, ApplyOutcome};
use arbor_core::recovery::{self, RestorePoint};
use arbor_core::remote::{self, PullMode, PushRequest, RemoteInfo};
use arbor_core::repo::{self, CloneOptions, InitOptions};
use arbor_core::signing::{self, ConfigScope, Signature, SigningConfig, SigningKey};
use arbor_core::status::{self, CommitRequest, WorkingStatus};
use arbor_core::store::Profile;
use arbor_core::worktree::{self, AddWorktree, Submodule, Worktree};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_specta::Event;

use crate::state::AppState;

/// Error returned to the frontend. `code` is stable and maps to a translated message.
#[derive(Debug, Serialize, Type)]
pub struct IpcError {
    pub code: String,
    pub message: String,
    /// A common git failure recognized in git's output, explained and fixable in the UI.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub problem: Option<arbor_core::diagnose::Problem>,
}

impl From<arbor_core::Error> for IpcError {
    fn from(e: arbor_core::Error) -> Self {
        let problem = match &e {
            arbor_core::Error::GitFailed { stderr, .. } => arbor_core::diagnose::diagnose(stderr),
            _ => None,
        };
        Self {
            code: e.code().to_string(),
            message: e.to_string(),
            problem,
        }
    }
}

pub(crate) type IpcResult<T> = Result<T, IpcError>;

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
    /// For a linked worktree: the repository it belongs to (tabs are grouped by it).
    pub worktree_of: Option<String>,
}

impl From<repo::RepoInfo> for RepoInfo {
    fn from(r: repo::RepoInfo) -> Self {
        Self {
            path: r.path.to_string_lossy().into_owned(),
            name: r.name,
            head_branch: r.head_branch,
            is_bare: r.is_bare,
            worktree_of: r.worktree_of.map(|p| p.to_string_lossy().into_owned()),
        }
    }
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecentRepo {
    pub path: String,
    pub name: String,
    /// Unix time in milliseconds; 0 for a repository found by a scan and never opened.
    pub last_opened: i64,
    pub pinned: bool,
    pub exists: bool,
    /// Project folder in the repository manager.
    pub folder: Option<String>,
}

/// Outcome of a folder scan.
#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub found: u32,
    /// Repositories not known before the scan.
    pub added: u32,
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

/// Emitted as `repo-changed` when files of a watched repository change on disk.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanged {
    pub path: String,
    pub change: arbor_core::watch::RepoChange,
}

/// Starts (or shares) the file watcher of a repository. Synchronous on purpose: calls
/// run in order, so a quick watch / unwatch / watch from the UI keeps the count right.
#[tauri::command]
#[specta::specta]
pub fn watch_repository(app: AppHandle, state: State<'_, AppState>, path: String) -> IpcResult<()> {
    let key = PathBuf::from(&path);
    let mut watchers = state.watchers.lock().expect("watchers poisoned");
    if let Some((count, _)) = watchers.get_mut(&key) {
        *count += 1;
        return Ok(());
    }
    let watcher = arbor_core::watch::RepoWatcher::start(state.git.clone(), &key, move |change| {
        let _ = RepoChanged {
            path: path.clone(),
            change,
        }
        .emit(&app);
    })?;
    watchers.insert(key, (1, watcher));
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn unwatch_repository(state: State<'_, AppState>, path: String) {
    let key = PathBuf::from(path);
    let mut watchers = state.watchers.lock().expect("watchers poisoned");
    if let Some((count, _)) = watchers.get_mut(&key) {
        *count -= 1;
        if *count == 0 {
            watchers.remove(&key);
        }
    }
}

/// Emitted as `terminal-output` with text printed by an integrated terminal.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct TerminalOutput {
    pub id: u32,
    pub data: String,
}

/// Emitted as `terminal-exit` once the shell of an integrated terminal ends.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExit {
    pub id: u32,
    pub code: Option<u32>,
}

/// Emitted as `ai-text` with each piece of an AI answer while it is written.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AiText {
    pub op_id: String,
    pub text: String,
}

/// Shells the integrated terminal can run (the choices of the preference).
#[tauri::command]
#[specta::specta]
pub fn terminal_shells() -> Vec<String> {
    arbor_core::terminal::available_shells()
}

/// Starts a shell in the repository `cwd` and returns the terminal id. `shell` must be
/// one of [`terminal_shells`] (the default shell when `None`). Output and exit arrive
/// as events.
#[tauri::command]
#[specta::specta]
pub fn terminal_open(
    app: AppHandle,
    state: State<'_, AppState>,
    cwd: String,
    shell: Option<String>,
    cols: u16,
    rows: u16,
) -> IpcResult<u32> {
    use std::sync::atomic::Ordering;
    let cwd = PathBuf::from(cwd);
    // Terminals open in a repository or worktree (".git" is a file in worktrees).
    if !cwd.join(".git").exists() {
        return Err(arbor_core::Error::NotARepository(cwd).into());
    }
    let id = state.next_terminal.fetch_add(1, Ordering::Relaxed);
    let out = app.clone();
    let exit = app.clone();
    let terminal = arbor_core::terminal::Terminal::spawn(
        &arbor_core::terminal::TerminalOptions {
            cwd,
            shell,
            cols,
            rows,
        },
        move |data| {
            let _ = TerminalOutput { id, data }.emit(&out);
        },
        move |code| {
            if let Some(state) = exit.try_state::<AppState>() {
                state
                    .terminals
                    .lock()
                    .expect("terminals poisoned")
                    .remove(&id);
            }
            let _ = TerminalExit { id, code }.emit(&exit);
        },
    )?;
    state
        .terminals
        .lock()
        .expect("terminals poisoned")
        .insert(id, terminal);
    Ok(id)
}

#[tauri::command]
#[specta::specta]
pub fn terminal_write(state: State<'_, AppState>, id: u32, data: String) -> IpcResult<()> {
    if let Some(t) = state.terminals.lock().expect("terminals poisoned").get(&id) {
        t.write(&data)?;
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn terminal_resize(state: State<'_, AppState>, id: u32, cols: u16, rows: u16) -> IpcResult<()> {
    if let Some(t) = state.terminals.lock().expect("terminals poisoned").get(&id) {
        t.resize(cols, rows)?;
    }
    Ok(())
}

/// Kills the shell of a terminal (closing its tab).
#[tauri::command]
#[specta::specta]
pub fn terminal_close(state: State<'_, AppState>, id: u32) {
    let terminal = state
        .terminals
        .lock()
        .expect("terminals poisoned")
        .remove(&id);
    drop(terminal);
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
        .list_recent(2000)?
        .into_iter()
        .map(|r| RecentRepo {
            path: r.path.to_string_lossy().into_owned(),
            name: r.name,
            last_opened: r.last_opened,
            pinned: r.pinned,
            exists: r.exists,
            folder: r.folder,
        })
        .collect())
}

/// Adds every repository found under `path` (4 levels deep at most) to the repository
/// list, in project folder `folder` when given (repositories already listed keep theirs).
#[tauri::command]
#[specta::specta]
pub async fn scan_for_repositories(
    state: State<'_, AppState>,
    path: String,
    folder: Option<String>,
) -> IpcResult<ScanResult> {
    let found = blocking(move || repo::scan(&PathBuf::from(path), 4, 1000)).await?;
    let store = state.store.lock().expect("store poisoned");
    let mut added = 0;
    for r in &found {
        if store.add_known(&r.path, &r.name, folder.as_deref())? {
            added += 1;
        }
    }
    Ok(ScanResult {
        found: found.len() as u32,
        added,
    })
}

#[tauri::command]
#[specta::specta]
pub fn set_recent_repo_folder(
    state: State<'_, AppState>,
    path: String,
    folder: Option<String>,
) -> IpcResult<()> {
    let store = state.store.lock().expect("store poisoned");
    Ok(store.set_folder(&PathBuf::from(path), folder.as_deref())?)
}

/// Renames a project folder, or dissolves it (its repositories stay listed) when `to` is null.
#[tauri::command]
#[specta::specta]
pub fn rename_project_folder(
    state: State<'_, AppState>,
    from: String,
    to: Option<String>,
) -> IpcResult<()> {
    let store = state.store.lock().expect("store poisoned");
    Ok(store.rename_folder(&from, to.as_deref())?)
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
    if let Err(e) = status::prune_backups(&state.git, &info.path) {
        tracing::warn!(error = %e, "could not prune restore points");
    }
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

/// Whether a clone can go to `path` (it does not exist or is an empty folder).
#[tauri::command]
#[specta::specta]
pub async fn clone_destination_free(path: String) -> IpcResult<bool> {
    blocking(move || Ok(repo::destination_is_free(&PathBuf::from(path)))).await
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
        problem: None,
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

/// Saves commit `sha` as a patch file where the user picks; returns the file, or `None` when
/// the dialog was cancelled.
#[tauri::command]
#[specta::specta]
pub async fn save_patch(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    sha: String,
    title: String,
    file_name: String,
) -> IpcResult<Option<String>> {
    let git = state.git.clone();
    let repo = PathBuf::from(path);
    let patch = {
        let (repo, sha) = (repo.clone(), sha.clone());
        blocking(move || commit_info::format_patch(&git, &repo, &sha)).await?
    };
    let (tx, rx) = tokio_oneshot();
    app.dialog()
        .file()
        .set_title(title)
        .set_directory(&repo)
        .set_file_name(file_name)
        .add_filter("Patch", &["patch", "diff"])
        .save_file(move |file| {
            let _ = tx.send(file.and_then(|f| f.into_path().ok()));
        });
    let Some(target) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    std::fs::write(&target, patch).map_err(arbor_core::Error::from)?;
    Ok(Some(target.to_string_lossy().into_owned()))
}

/// Lets the user pick a patch file and applies it to the working tree (see
/// `arbor_core::patch::apply_patch`); `None` when the dialog was cancelled.
#[tauri::command]
#[specta::specta]
pub async fn apply_patch_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    title: String,
) -> IpcResult<Option<ApplyOutcome>> {
    let (tx, rx) = tokio_oneshot();
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("Patch", &["patch", "diff"])
        .pick_file(move |file| {
            let _ = tx.send(file.and_then(|f| f.into_path().ok()));
        });
    let Some(file) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    write(&state, &path, move |git, repo| {
        patch::apply_patch(git, repo, &file)
    })
    .await
    .map(Some)
}

/// Appends `pattern` to `.gitignore` or `.git/info/exclude`; false when already there.
#[tauri::command]
#[specta::specta]
pub async fn add_ignore(
    state: State<'_, AppState>,
    path: String,
    pattern: String,
    scope: IgnoreScope,
) -> IpcResult<bool> {
    write(&state, &path, move |git, repo| {
        ignore::add_ignore(git, repo, &pattern, scope)
    })
    .await
}

/// Untracked files `pattern` would ignore.
#[tauri::command]
#[specta::specta]
pub async fn ignore_preview(
    state: State<'_, AppState>,
    path: String,
    pattern: String,
) -> IpcResult<Vec<String>> {
    let git = state.git.clone();
    blocking(move || ignore::matching_untracked(&git, Path::new(&path), &pattern)).await
}

/// The signature of commit `sha`, verified with the user's GPG / SSH setup.
#[tauri::command]
#[specta::specta]
pub async fn commit_signature(
    state: State<'_, AppState>,
    path: String,
    sha: String,
) -> IpcResult<Signature> {
    let git = state.git.clone();
    blocking(move || signing::signature(&git, Path::new(&path), &sha)).await
}

/// The signing configuration in effect for `path`, or the global one.
#[tauri::command]
#[specta::specta]
pub async fn signing_config(
    state: State<'_, AppState>,
    path: Option<String>,
) -> IpcResult<SigningConfig> {
    let git = state.git.clone();
    blocking(move || signing::signing_config(&git, path.as_deref().map(Path::new))).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_signing_config(
    state: State<'_, AppState>,
    path: Option<String>,
    scope: ConfigScope,
    config: SigningConfig,
) -> IpcResult<()> {
    let git = state.git.clone();
    blocking(move || {
        signing::set_signing_config(&git, path.as_deref().map(Path::new), scope, &config)
    })
    .await
}

fn ssh_dir(app: &AppHandle) -> IpcResult<PathBuf> {
    use tauri::Manager;
    let home = app.path().home_dir().map_err(|e| IpcError {
        code: "io".into(),
        message: e.to_string(),
        problem: None,
    })?;
    Ok(home.join(".ssh"))
}

/// SSH public keys in `~/.ssh` and GPG secret keys.
#[tauri::command]
#[specta::specta]
pub async fn signing_keys(
    app: AppHandle,
    state: State<'_, AppState>,
) -> IpcResult<Vec<SigningKey>> {
    let git = state.git.clone();
    let dir = ssh_dir(&app)?;
    blocking(move || {
        let mut keys = signing::ssh_keys(&dir);
        keys.extend(signing::gpg_keys(&git));
        Ok(keys)
    })
    .await
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedKey {
    /// The public key file.
    pub path: String,
    /// Its contents, to paste into the hosting service.
    pub public_key: String,
}

/// Generates an Ed25519 key `~/.ssh/<name>`.
#[tauri::command]
#[specta::specta]
pub async fn generate_ssh_key(
    app: AppHandle,
    name: String,
    comment: String,
    passphrase: String,
) -> IpcResult<GeneratedKey> {
    if name.is_empty()
        || name.starts_with('.')
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(arbor_core::Error::InvalidInput(format!("invalid key name: {name}")).into());
    }
    let file = ssh_dir(&app)?.join(name);
    blocking(move || {
        let path = signing::generate_ssh_key(&file, &comment, &passphrase)?;
        let public_key = std::fs::read_to_string(&path)?.trim().to_string();
        Ok(GeneratedKey { path, public_key })
    })
    .await
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Profiles {
    pub profiles: Vec<Profile>,
    /// `None`: git's own configuration decides the identity.
    pub active: Option<u32>,
}

fn profiles_of(state: &AppState) -> IpcResult<Profiles> {
    let store = state.store.lock().expect("store poisoned");
    Ok(Profiles {
        profiles: store.list_profiles()?,
        active: store.active_profile()?.map(|p| p.id),
    })
}

/// Re-reads the active profile and applies its identity to every git command.
fn apply_active_profile(state: &AppState) -> IpcResult<()> {
    let active = state
        .store
        .lock()
        .expect("store poisoned")
        .active_profile()?;
    state
        .git
        .set_config_overrides(active.map(|p| p.config_overrides()).unwrap_or_default());
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn list_profiles(state: State<'_, AppState>) -> IpcResult<Profiles> {
    profiles_of(&state)
}

/// Creates (`id` 0) or updates a profile.
#[tauri::command]
#[specta::specta]
pub fn save_profile(state: State<'_, AppState>, profile: Profile) -> IpcResult<Profiles> {
    state
        .store
        .lock()
        .expect("store poisoned")
        .save_profile(&profile)?;
    apply_active_profile(&state)?;
    profiles_of(&state)
}

#[tauri::command]
#[specta::specta]
pub fn delete_profile(state: State<'_, AppState>, id: u32) -> IpcResult<Profiles> {
    state
        .store
        .lock()
        .expect("store poisoned")
        .delete_profile(id)?;
    apply_active_profile(&state)?;
    profiles_of(&state)
}

/// Switches profile; `None` goes back to git's own configuration.
#[tauri::command]
#[specta::specta]
pub fn set_active_profile(state: State<'_, AppState>, id: Option<u32>) -> IpcResult<Profiles> {
    state
        .store
        .lock()
        .expect("store poisoned")
        .set_active_profile(id)?;
    apply_active_profile(&state)?;
    profiles_of(&state)
}

fn tokio_oneshot<T>() -> (
    futures_channel::oneshot::Sender<T>,
    futures_channel::oneshot::Receiver<T>,
) {
    futures_channel::oneshot::channel()
}

fn internal(e: impl std::fmt::Display) -> IpcError {
    IpcError {
        code: "internal".into(),
        message: e.to_string(),
        problem: None,
    }
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GraphMeta {
    pub total: u32,
    pub max_lanes: u16,
    pub head_row: Option<u32>,
    pub head_branch: Option<String>,
    pub refs: Vec<GraphRef>,
    pub elapsed_ms: u32,
}

/// Walks and lays out the whole history, caches it, and returns its summary.
/// Rows are then fetched with [`graph_rows`].
#[tauri::command]
#[specta::specta]
pub async fn load_graph(
    state: State<'_, AppState>,
    path: String,
    pinned: Option<String>,
    hidden: Vec<String>,
    solo: Vec<String>,
) -> IpcResult<GraphMeta> {
    let key = PathBuf::from(&path);
    let graph = tauri::async_runtime::spawn_blocking(move || {
        Graph::load(
            &PathBuf::from(path),
            &LayoutOptions {
                pinned,
                hidden,
                solo,
            },
        )
    })
    .await
    .map_err(internal)??;
    let meta = GraphMeta {
        total: graph.len() as u32,
        max_lanes: graph.max_lanes,
        head_row: graph.head_row,
        head_branch: graph.head_branch.clone(),
        refs: graph.refs.clone(),
        elapsed_ms: graph.elapsed_ms as u32,
    };
    let large = graph.len() >= arbor_core::graph::COMMIT_GRAPH_THRESHOLD;
    state
        .graphs
        .lock()
        .expect("graphs poisoned")
        .insert(key.clone(), Arc::new(graph));
    // Large histories: write git's commit-graph cache in the background (ADR-012).
    if large
        && state
            .commit_graph_tried
            .lock()
            .expect("poisoned")
            .insert(key.clone())
    {
        let git = state.git.clone();
        tauri::async_runtime::spawn_blocking(move || match arbor_core::graph::ensure_commit_graph(
            &git, &key,
        ) {
            Ok(true) => tracing::info!(repo = %key.display(), "commit-graph written"),
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "commit-graph write failed"),
        });
    }
    Ok(meta)
}

#[tauri::command]
#[specta::specta]
pub async fn graph_rows(
    state: State<'_, AppState>,
    path: String,
    start: u32,
    count: u32,
) -> IpcResult<Vec<GraphRow>> {
    let graph = state
        .graphs
        .lock()
        .expect("graphs poisoned")
        .get(&PathBuf::from(&path))
        .cloned()
        .ok_or_else(|| IpcError {
            code: "graph_not_loaded".into(),
            message: format!("graph not loaded for {path}"),
            problem: None,
        })?;
    if start == 0 {
        if let Some(started) = crate::STARTED.get() {
            tracing::info!(
                elapsed_ms = started.elapsed().as_millis() as u64,
                "first graph rows requested"
            );
        }
    }
    tauri::async_runtime::spawn_blocking(move || graph.rows(start as usize, count as usize))
        .await
        .map_err(internal)?
        .map_err(Into::into)
}

/// Runs a blocking read off the async runtime.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> arbor_core::Result<T> + Send + 'static,
) -> IpcResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(internal)?
        .map_err(Into::into)
}

/// Runs a blocking write while holding the repository's write lock.
async fn write<T: Send + 'static>(
    state: &AppState,
    path: &str,
    f: impl FnOnce(&arbor_core::git_exec::Git, &std::path::Path) -> arbor_core::Result<T>
        + Send
        + 'static,
) -> IpcResult<T> {
    let repo = PathBuf::from(path);
    let lock = state.write_lock(&repo);
    let git = state.git.clone();
    blocking(move || {
        let _guard = lock.lock().expect("write lock poisoned");
        f(&git, &repo)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn working_status(state: State<'_, AppState>, path: String) -> IpcResult<WorkingStatus> {
    let git = state.git.clone();
    blocking(move || status::status(&git, &PathBuf::from(path))).await
}

#[tauri::command]
#[specta::specta]
pub async fn stage_paths(
    state: State<'_, AppState>,
    path: String,
    paths: Vec<String>,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        status::stage(git, repo, &paths)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn stage_all(state: State<'_, AppState>, path: String) -> IpcResult<()> {
    write(&state, &path, status::stage_all).await
}

#[tauri::command]
#[specta::specta]
pub async fn unstage_paths(
    state: State<'_, AppState>,
    path: String,
    paths: Vec<String>,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        status::unstage(git, repo, &paths)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn unstage_all(state: State<'_, AppState>, path: String) -> IpcResult<()> {
    write(&state, &path, status::unstage_all).await
}

#[tauri::command]
#[specta::specta]
pub async fn list_worktrees(state: State<'_, AppState>, path: String) -> IpcResult<Vec<Worktree>> {
    let git = state.git.clone();
    blocking(move || worktree::list(&git, &PathBuf::from(path))).await
}

/// Creates a linked worktree; returns its absolute path.
#[tauri::command]
#[specta::specta]
pub async fn add_worktree(
    state: State<'_, AppState>,
    path: String,
    request: AddWorktree,
) -> IpcResult<String> {
    write(&state, &path, move |git, repo| {
        worktree::add(git, repo, &request)
    })
    .await
}

/// Agent CLIs installed on this machine.
#[tauri::command]
#[specta::specta]
pub async fn agent_clis() -> IpcResult<Vec<arbor_core::agents::AgentCli>> {
    blocking(|| Ok(arbor_core::agents::detect())).await
}

/// The user's global git identity (`user.name`, `user.email`), for the first-run screen.
#[tauri::command]
#[specta::specta]
pub async fn global_identity(
    state: State<'_, AppState>,
) -> IpcResult<arbor_core::onboarding::GitIdentity> {
    let git = state.git.clone();
    blocking(move || arbor_core::onboarding::global_identity(&git, None)).await
}

/// Writes the global git identity (`git config --global`).
#[tauri::command]
#[specta::specta]
pub async fn set_global_identity(
    state: State<'_, AppState>,
    name: String,
    email: String,
) -> IpcResult<arbor_core::onboarding::GitIdentity> {
    let git = state.git.clone();
    blocking(move || {
        arbor_core::onboarding::set_global_identity(&git, None, &name, &email)?;
        arbor_core::onboarding::global_identity(&git, None)
    })
    .await
}

/// Removes `index.lock` left in the repository by a git that stopped. Refuses a lock
/// changed in the last seconds, which a running git may still hold. Returns whether one
/// was there.
#[tauri::command]
#[specta::specta]
pub async fn remove_index_lock(state: State<'_, AppState>, repo: String) -> IpcResult<bool> {
    let repo_path = PathBuf::from(repo);
    let lock = state.write_lock(&repo_path);
    let git = state.git.clone();
    blocking(move || {
        let _guard = lock.lock().expect("write lock poisoned");
        arbor_core::diagnose::remove_stale_index_lock(&git, &repo_path)
    })
    .await
}

/// Marks a folder as safe for git (`safe.directory` in the global configuration), so a
/// repository owned by another user opens.
#[tauri::command]
#[specta::specta]
pub async fn trust_directory(state: State<'_, AppState>, path: String) -> IpcResult<()> {
    let git = state.git.clone();
    blocking(move || arbor_core::diagnose::trust_directory(&git, None, &path)).await
}

/// Builds (or finds) the guided tour's demo repository in the app data folder and opens it.
#[tauri::command]
#[specta::specta]
pub async fn open_demo_repository(
    app: AppHandle,
    state: State<'_, AppState>,
) -> IpcResult<RepoInfo> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(internal)?
        .join("orchard-demo");
    let git = state.git.clone();
    let path = blocking(move || arbor_core::onboarding::create_demo(&git, &dir)).await?;
    open_repository(state, path.to_string_lossy().into_owned()).await
}

/// The agent sessions started from the repository, with the live state of each.
#[tauri::command]
#[specta::specta]
pub async fn agent_sessions(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<arbor_core::agents::AgentCard>> {
    let sessions = state
        .store
        .lock()
        .expect("store poisoned")
        .agent_sessions(&arbor_core::agents::repo_key(&path))?;
    let git = state.git.clone();
    blocking(move || {
        let repo = PathBuf::from(path);
        let list = worktree::list(&git, &repo)?;
        Ok(sessions
            .into_iter()
            .map(|s| arbor_core::agents::card(&git, &repo, s, &list))
            .collect())
    })
    .await
}

/// Creates an agent session: its worktree on a new branch, and the status hooks if asked.
#[tauri::command]
#[specta::specta]
pub async fn create_agent_session(
    state: State<'_, AppState>,
    path: String,
    request: arbor_core::agents::NewAgentSession,
) -> IpcResult<arbor_core::agents::AgentSession> {
    let r = request.clone();
    let created = write(&state, &path, move |git, repo| {
        arbor_core::agents::create(git, repo, &r)
    })
    .await?;
    let session = arbor_core::agents::AgentSession {
        id: 0,
        repo: arbor_core::agents::repo_key(&path),
        worktree: created.worktree,
        branch: request.branch,
        base: created.base,
        title: request.title.trim().to_string(),
        agent: request.agent,
        issue: request.issue,
        status_hooks: request.status_hooks,
        created: 0,
    };
    Ok(state
        .store
        .lock()
        .expect("store poisoned")
        .add_agent_session(&session)?)
}

/// How to start a session's agent: the program found on PATH and its settings file.
#[tauri::command]
#[specta::specta]
pub async fn agent_launch(
    state: State<'_, AppState>,
    id: u32,
) -> IpcResult<arbor_core::agents::AgentLaunch> {
    let session = state
        .store
        .lock()
        .expect("store poisoned")
        .agent_session(id)?
        .ok_or_else(|| arbor_core::Error::InvalidInput(format!("no agent session {id}")))?;
    let git = state.git.clone();
    blocking(move || arbor_core::agents::launch(&git, &session)).await
}

/// Forgets an agent session; with `remove_worktree`, removes its worktree first (git
/// refuses when it holds unsaved work). The branch and its commits always stay.
#[tauri::command]
#[specta::specta]
pub async fn remove_agent_session(
    state: State<'_, AppState>,
    path: String,
    id: u32,
    remove_worktree: bool,
) -> IpcResult<()> {
    let session = state
        .store
        .lock()
        .expect("store poisoned")
        .agent_session(id)?
        .filter(|s| s.repo == arbor_core::agents::repo_key(&path))
        .ok_or_else(|| arbor_core::Error::InvalidInput(format!("no agent session {id}")))?;
    if remove_worktree {
        write(&state, &path, move |git, repo| {
            arbor_core::agents::remove_worktree(git, repo, &session)
        })
        .await?;
    }
    state
        .store
        .lock()
        .expect("store poisoned")
        .delete_agent_session(id)?;
    Ok(())
}

/// Removes a clean linked worktree (git refuses when it holds unsaved work).
#[tauri::command]
#[specta::specta]
pub async fn remove_worktree(
    state: State<'_, AppState>,
    path: String,
    worktree_path: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        worktree::remove(git, repo, &worktree_path)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn list_submodules(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<Submodule>> {
    let git = state.git.clone();
    blocking(move || worktree::submodules(&git, &PathBuf::from(path))).await
}

/// Initializes and checks out a submodule at its recorded commit (may fetch).
#[tauri::command]
#[specta::specta]
pub async fn update_submodule(
    state: State<'_, AppState>,
    path: String,
    submodule: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        worktree::update_submodule(git, repo, &submodule)
    })
    .await
}

/// Clones `url` into `submodule` (a path in the repository) and stages it. Network.
#[tauri::command]
#[specta::specta]
pub async fn add_submodule(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    url: String,
    submodule: String,
) -> IpcResult<()> {
    let label = format!("submodule add {submodule}");
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, p| worktree::add_submodule(git, repo, &url, &submodule, cancel, p),
    )
    .await
}

/// Removes a submodule and stages the removal; its repository stays in `.git/modules`.
#[tauri::command]
#[specta::specta]
pub async fn remove_submodule(
    state: State<'_, AppState>,
    path: String,
    submodule: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        worktree::remove_submodule(git, repo, &submodule)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn lfs_status(state: State<'_, AppState>, path: String) -> IpcResult<lfs::LfsStatus> {
    let git = state.git.clone();
    blocking(move || lfs::status(&git, &PathBuf::from(path))).await
}

/// Sets up LFS for the repository (`git lfs install --local`).
#[tauri::command]
#[specta::specta]
pub async fn lfs_install(state: State<'_, AppState>, path: String) -> IpcResult<()> {
    write(&state, &path, lfs::install).await
}

/// Starts (`track` true) or stops storing files matching `pattern` in LFS.
#[tauri::command]
#[specta::specta]
pub async fn lfs_track(
    state: State<'_, AppState>,
    path: String,
    pattern: String,
    track: bool,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        if track {
            lfs::track(git, repo, &pattern)
        } else {
            lfs::untrack(git, repo, &pattern)
        }
    })
    .await
}

/// Downloads the LFS content of the checkout. Network.
#[tauri::command]
#[specta::specta]
pub async fn lfs_pull(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
) -> IpcResult<()> {
    run_op(
        &app,
        &state,
        op_id,
        "lfs pull".into(),
        &path,
        |git, repo, cancel, p| lfs::pull(git, repo, cancel, p),
    )
    .await
}

/// Git Flow settings, `None` when the repository does not use Git Flow.
#[tauri::command]
#[specta::specta]
pub async fn flow_config(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Option<flow::FlowConfig>> {
    let git = state.git.clone();
    blocking(move || flow::config(&git, &PathBuf::from(path))).await
}

#[tauri::command]
#[specta::specta]
pub async fn flow_init(
    state: State<'_, AppState>,
    path: String,
    config: flow::FlowConfig,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        flow::init(git, repo, &config)
    })
    .await
}

/// Creates and checks out a feature, release or hotfix branch; returns its name.
#[tauri::command]
#[specta::specta]
pub async fn flow_start(
    state: State<'_, AppState>,
    path: String,
    kind: flow::FlowKind,
    name: String,
) -> IpcResult<String> {
    write(&state, &path, move |git, repo| {
        flow::start(git, repo, kind, &name)
    })
    .await
}

/// Merges a feature, release or hotfix branch back, tags releases, deletes the branch.
#[tauri::command]
#[specta::specta]
pub async fn flow_finish(
    state: State<'_, AppState>,
    path: String,
    kind: flow::FlowKind,
    name: String,
    tag_message: Option<String>,
) -> IpcResult<flow::FlowFinish> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let done = flow::finish(git, repo, kind, &name, tag_message.as_deref())?;
        for out in done.merges.iter().chain(done.stopped.iter()) {
            record_outcome(&journals, repo, out);
        }
        Ok(done)
    })
    .await
}

/// People who authored commits in the repository, most active first (co-author suggestions).
#[tauri::command]
#[specta::specta]
pub async fn list_authors(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<commit_info::Author>> {
    let git = state.git.clone();
    blocking(move || commit_info::authors(&git, &PathBuf::from(path))).await
}

/// Line and file counts of commits (graph Changes column).
#[tauri::command]
#[specta::specta]
pub async fn commit_stats(
    state: State<'_, AppState>,
    path: String,
    shas: Vec<String>,
) -> IpcResult<Vec<commit_info::CommitStats>> {
    let git = state.git.clone();
    blocking(move || commit_info::stats(&git, &PathBuf::from(path), &shas)).await
}

/// Combined changed files of the commits `from..=to` (`from` is the oldest one).
#[tauri::command]
#[specta::specta]
pub async fn range_files(
    state: State<'_, AppState>,
    path: String,
    from: String,
    to: String,
) -> IpcResult<Vec<arbor_core::commit::CommitFile>> {
    let git = state.git.clone();
    blocking(move || commit_info::range_files(&git, &PathBuf::from(path), &from, &to)).await
}

/// Files that differ between two commits (`from` → `to`).
/// Tracked files that differ between a commit and the working tree.
#[tauri::command]
#[specta::specta]
pub async fn worktree_files(
    state: State<'_, AppState>,
    path: String,
    from: String,
) -> IpcResult<Vec<arbor_core::commit::CommitFile>> {
    let git = state.git.clone();
    blocking(move || commit_info::worktree_files(&git, &PathBuf::from(path), &from)).await
}

#[tauri::command]
#[specta::specta]
pub async fn compare_files(
    state: State<'_, AppState>,
    path: String,
    from: String,
    to: String,
) -> IpcResult<Vec<arbor_core::commit::CommitFile>> {
    let git = state.git.clone();
    blocking(move || commit_info::compare_files(&git, &PathBuf::from(path), &from, &to)).await
}

/// Ahead/behind counts of local branches against their upstream.
#[tauri::command]
#[specta::specta]
pub async fn branch_tracking(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<branch::BranchTracking>> {
    let git = state.git.clone();
    blocking(move || branch::tracking(&git, &PathBuf::from(path))).await
}

#[tauri::command]
#[specta::specta]
pub async fn commit_details(
    state: State<'_, AppState>,
    path: String,
    sha: String,
) -> IpcResult<CommitDetails> {
    let git = state.git.clone();
    blocking(move || commit_info::details(&git, &PathBuf::from(path), &sha)).await
}

#[tauri::command]
#[specta::specta]
pub async fn file_diff(
    state: State<'_, AppState>,
    path: String,
    target: DiffTarget,
    file: String,
    old_path: Option<String>,
) -> IpcResult<FileDiff> {
    let git = state.git.clone();
    blocking(move || {
        diff::file_diff(
            &git,
            &PathBuf::from(path),
            &target,
            &file,
            old_path.as_deref(),
        )
    })
    .await
}

/// Both versions of an image, as `data:` URLs (`None` for a missing side).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImageSides {
    pub old: Option<String>,
    pub new: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn file_images(
    state: State<'_, AppState>,
    path: String,
    target: DiffTarget,
    file: String,
    old_path: Option<String>,
) -> IpcResult<ImageSides> {
    use base64::Engine;
    let git = state.git.clone();
    blocking(move || {
        let pair = diff::file_images(
            &git,
            &PathBuf::from(path),
            &target,
            &file,
            old_path.as_deref(),
        )?;
        let url = |b: Option<Vec<u8>>| {
            b.map(|b| {
                let data = base64::engine::general_purpose::STANDARD.encode(b);
                format!("data:{};base64,{data}", pair.mime)
            })
        };
        Ok(ImageSides {
            old: url(pair.old),
            new: url(pair.new),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn save_worktree_file(
    state: State<'_, AppState>,
    path: String,
    file: String,
    content: String,
) -> IpcResult<()> {
    write(&state, &path, move |_, repo| {
        diff::save_worktree_file(repo, &file, &content)
    })
    .await
}

type ProgressSink<'a> = &'a mut dyn FnMut(arbor_core::git_exec::Progress);

/// Runs a long, cancellable operation on `repo`: emits `op-event` start/progress/done/error,
/// registers the cancel token under `op_id` and holds the repository write lock.
async fn run_op<T: Send + 'static>(
    app: &AppHandle,
    state: &AppState,
    op_id: String,
    label: String,
    repo: &str,
    f: impl FnOnce(
            &arbor_core::git_exec::Git,
            &std::path::Path,
            &CancelToken,
            ProgressSink<'_>,
        ) -> arbor_core::Result<T>
        + Send
        + 'static,
) -> IpcResult<T> {
    let repo_path = PathBuf::from(repo);
    let lock = state.write_lock(&repo_path);
    let git = state.git.clone();
    run_tracked_op(app, state, op_id, label, move |token, progress| {
        let _guard = lock.lock().expect("write lock poisoned");
        f(&git, &repo_path, token, progress)
    })
    .await
}

/// Runs a long, cancellable operation outside any repository: emits `op-event`
/// start/progress/done/error and registers the cancel token under `op_id`.
async fn run_tracked_op<T: Send + 'static>(
    app: &AppHandle,
    state: &AppState,
    op_id: String,
    label: String,
    f: impl FnOnce(&CancelToken, ProgressSink<'_>) -> arbor_core::Result<T> + Send + 'static,
) -> IpcResult<T> {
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
    emit(OpEventKind::Start { label });
    let progress = emit.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut on_progress = |p: arbor_core::git_exec::Progress| {
            progress(OpEventKind::Progress {
                phase: p.phase,
                percent: p.percent,
                line: p.line,
            })
        };
        f(&token, &mut on_progress)
    })
    .await
    .map_err(internal)?;
    state.ops.lock().expect("ops poisoned").remove(&op_id);
    match result {
        Ok(v) => {
            emit(OpEventKind::Done);
            Ok(v)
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
pub async fn fetch_remote(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    remote: Option<String>,
    prune: bool,
) -> IpcResult<()> {
    let label = format!("fetch {}", remote.as_deref().unwrap_or("--all"));
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, p| remote::fetch(git, repo, remote.as_deref(), prune, cancel, p),
    )
    .await
}

/// The state of several repositories (branch, sync, changes), for a workspace's table.
#[tauri::command]
#[specta::specta]
pub async fn repo_summaries(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> IpcResult<Vec<arbor_core::workspace::RepoSummary>> {
    let git = state.git.clone();
    blocking(move || {
        let paths: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        Ok(arbor_core::workspace::summaries(&git, &paths))
    })
    .await
}

/// Who works on which remote branch updated in the last 30 days, and the files they change
/// that the user changes too (from the fetched branches only, no network).
#[tauri::command]
#[specta::specta]
pub async fn team_activity(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<arbor_core::team::TeamActivity> {
    let git = state.git.clone();
    blocking(move || {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        arbor_core::team::activity(
            &git,
            Path::new(&path),
            Some(now - arbor_core::team::ACTIVE_WINDOW),
        )
    })
    .await
}

/// What an AI server URL points at, judged without any network access (ADR-034).
#[tauri::command]
#[specta::specta]
pub fn ai_host_scope(url: String) -> arbor_core::ai::HostScope {
    arbor_core::ai::host_scope(&url)
}

/// Checks a local AI server and lists its models. Refused unless the host is local.
#[tauri::command]
#[specta::specta]
pub async fn ai_status(
    provider: arbor_core::ai::AiProvider,
) -> IpcResult<arbor_core::ai::AiStatus> {
    blocking(move || arbor_core::ai::status(&provider)).await
}

/// Downloads a model into Ollama, reported as an operation (`op-event`, cancellable).
#[tauri::command]
#[specta::specta]
pub async fn ai_pull_model(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    provider: arbor_core::ai::AiProvider,
    model: String,
) -> IpcResult<()> {
    let label = format!("pull {model}");
    run_tracked_op(&app, &state, op_id, label, move |token, progress| {
        let mut last: Option<(String, Option<u8>)> = None;
        arbor_core::ai::pull(&provider, &model, token, |p| {
            let percent = match (p.completed, p.total) {
                (Some(c), Some(t)) if t > 0 => Some(((c.min(t) * 100) / t) as u8),
                _ => None,
            };
            // Ollama reports many times a second: only forward visible changes.
            let key = (p.status.clone(), percent);
            if last.as_ref() == Some(&key) {
                return;
            }
            last = Some(key);
            let line = match (p.completed, p.total) {
                (Some(c), Some(t)) if t > 0 => {
                    format!("{:.1} / {:.1} GB", c as f64 / 1e9, t as f64 / 1e9)
                }
                _ => String::new(),
            };
            progress(arbor_core::git_exec::Progress {
                phase: p.status,
                percent,
                line,
            });
        })
    })
    .await
}

/// Times a short answer of `model`, reported as an operation so it can be cancelled.
#[tauri::command]
#[specta::specta]
pub async fn ai_latency(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    provider: arbor_core::ai::AiProvider,
    model: String,
) -> IpcResult<arbor_core::ai::LatencyResult> {
    let label = format!("test {model}");
    run_tracked_op(&app, &state, op_id, label, move |token, _| {
        arbor_core::ai::latency(&provider, &model, token)
    })
    .await
}

/// Writes a commit message for the staged changes, streamed as `ai-text` events.
#[tauri::command]
#[specta::specta]
pub async fn ai_commit_message(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    provider: arbor_core::ai::AiProvider,
    model: String,
    amend: bool,
) -> IpcResult<arbor_core::ai_text::CommitMessage> {
    let git = state.git.clone();
    let events = app.clone();
    let id = op_id.clone();
    run_tracked_op(
        &app,
        &state,
        op_id,
        "write commit message".into(),
        move |token, _| {
            arbor_core::ai_text::commit_message(
                &git,
                &PathBuf::from(path),
                &provider,
                &model,
                amend,
                token,
                |text| {
                    let _ = AiText {
                        op_id: id.clone(),
                        text: text.to_string(),
                    }
                    .emit(&events);
                },
            )
        },
    )
    .await
}

/// Writes a stash message, an explanation or a pull request text, streamed as `ai-text`.
#[tauri::command]
#[specta::specta]
pub async fn ai_write(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    provider: arbor_core::ai::AiProvider,
    model: String,
    request: arbor_core::ai_text::AiRequest,
) -> IpcResult<arbor_core::ai_text::AiAnswer> {
    let git = state.git.clone();
    let events = app.clone();
    let id = op_id.clone();
    let label = match &request {
        arbor_core::ai_text::AiRequest::StashMessage => "write stash message",
        arbor_core::ai_text::AiRequest::PullRequest { .. } => "write pull request",
        arbor_core::ai_text::AiRequest::ConflictHunk { .. } => "suggest conflict resolution",
        _ => "explain changes",
    };
    run_tracked_op(&app, &state, op_id, label.into(), move |token, _| {
        arbor_core::ai_text::write(
            &git,
            &PathBuf::from(path),
            &provider,
            &model,
            &request,
            token,
            |text| {
                let _ = AiText {
                    op_id: id.clone(),
                    text: text.to_string(),
                }
                .emit(&events);
            },
        )
    })
    .await
}

/// The uncommitted changes cut into units for the commit composer.
#[tauri::command]
#[specta::specta]
pub async fn compose_changes(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<arbor_core::compose::ComposeChanges> {
    let git = state.git.clone();
    blocking(move || arbor_core::compose::changes(&git, Path::new(&path))).await
}

/// Asks the model how to split the changes `fingerprint` names into commits (streamed as
/// `ai-text`).
#[tauri::command]
#[specta::specta]
pub async fn ai_compose(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    provider: arbor_core::ai::AiProvider,
    model: String,
    fingerprint: String,
) -> IpcResult<Vec<arbor_core::compose::ComposedCommit>> {
    let git = state.git.clone();
    let events = app.clone();
    let id = op_id.clone();
    run_tracked_op(
        &app,
        &state,
        op_id,
        "propose commits".into(),
        move |token, _| {
            let repo = PathBuf::from(path);
            let changes = arbor_core::compose::changes(&git, &repo)?;
            if changes.fingerprint != fingerprint {
                return Err(arbor_core::Error::InvalidInput(
                    "the changes have changed since they were listed: reload them".into(),
                ));
            }
            arbor_core::compose::propose(&git, &repo, &provider, &model, &changes, token, |text| {
                let _ = AiText {
                    op_id: id.clone(),
                    text: text.to_string(),
                }
                .emit(&events);
            })
        },
    )
    .await
}

/// Creates the commits of a composer plan; undoable as one step.
#[tauri::command]
#[specta::specta]
pub async fn compose_commits(
    state: State<'_, AppState>,
    path: String,
    fingerprint: String,
    plan: Vec<arbor_core::compose::ComposedCommit>,
) -> IpcResult<arbor_core::compose::ComposeOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = arbor_core::compose::apply(git, repo, &fingerprint, &plan)?;
        record(
            &journals,
            repo,
            Entry::Composed {
                count: out.commits.len() as u32,
                before: out.before.clone(),
                after: out.after.clone(),
                index: out.backup.clone(),
            },
        );
        Ok(out)
    })
    .await
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AiSuggestions {
    /// Physical memory in bytes, when known.
    pub memory: Option<f64>,
    pub models: Vec<arbor_core::ai::ModelSuggestion>,
}

/// Models to install, sized for this computer's memory. No network access.
#[tauri::command]
#[specta::specta]
pub fn ai_suggestions() -> AiSuggestions {
    let memory = arbor_core::ai::total_memory();
    AiSuggestions {
        memory: memory.map(|m| m as f64),
        models: arbor_core::ai::suggestions(memory),
    }
}

/// Editors, terminals and diff tools installed on this machine.
#[tauri::command]
#[specta::specta]
pub async fn external_tools() -> IpcResult<Vec<arbor_core::tools::ExternalTool>> {
    blocking(|| Ok(arbor_core::tools::detect())).await
}

/// Opens a repository (or one of its files) in an installed tool, chosen by id: the
/// program itself is always resolved here, never taken from the frontend.
#[tauri::command]
#[specta::specta]
pub async fn open_in_tool(path: String, tool: String, file: Option<String>) -> IpcResult<()> {
    blocking(move || {
        let found = arbor_core::tools::detect()
            .into_iter()
            .find(|t| t.id == tool)
            .ok_or_else(|| arbor_core::Error::InvalidInput(format!("tool not found: {tool}")))?;
        arbor_core::tools::launch(&found, &PathBuf::from(path), file.as_deref())
    })
    .await
}

/// Opens both versions of a file in an installed diff tool, chosen by id. Committed versions
/// are written to temporary files; an unstaged file is opened in place, so it can be edited.
#[tauri::command]
#[specta::specta]
pub async fn open_diff_in_tool(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    target: DiffTarget,
    file: String,
    old_path: Option<String>,
    tool: String,
) -> IpcResult<()> {
    use tauri::Manager;
    // The per-user cache folder, never a temp folder shared with other accounts.
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| arbor_core::Error::InvalidInput(format!("no cache folder: {e}")))?
        .join("diff");
    let git = state.git.clone();
    blocking(move || {
        let found = arbor_core::tools::detect()
            .into_iter()
            .find(|t| t.id == tool && t.kind == arbor_core::tools::ToolKind::Diff)
            .ok_or_else(|| arbor_core::Error::InvalidInput(format!("tool not found: {tool}")))?;
        let repo = PathBuf::from(path);
        let versions = diff::file_versions(&git, &repo, &target, &file, old_path.as_deref())?;
        let (old, new) = arbor_core::tools::write_diff_files(
            &root,
            &file,
            versions.old.as_deref(),
            versions.new.as_deref(),
            versions.on_disk,
        )?;
        arbor_core::tools::launch_diff(&found, &repo, &old, &new)
    })
    .await
}

/// When the repository was last fetched (Unix seconds), `None` if never.
#[tauri::command]
#[specta::specta]
pub async fn last_fetch(state: State<'_, AppState>, path: String) -> IpcResult<Option<i64>> {
    let git = state.git.clone();
    blocking(move || remote::last_fetch(&git, &PathBuf::from(path))).await
}

#[tauri::command]
#[specta::specta]
pub async fn push(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    request: PushRequest,
) -> IpcResult<()> {
    let label = if request.force {
        "push --force-with-lease"
    } else {
        "push"
    }
    .to_string();
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, p| remote::push(git, repo, &request, cancel, p),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn push_tag(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    remote_name: String,
    tag: String,
    remove: bool,
) -> IpcResult<()> {
    let label = format!("push tag {tag}");
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, _| remote::push_tag(git, repo, &remote_name, &tag, remove, cancel),
    )
    .await
}

/// Fast-forwards a branch that is not checked out to its upstream.
#[tauri::command]
#[specta::specta]
pub async fn pull_branch(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    name: String,
) -> IpcResult<()> {
    let label = format!("pull {name}");
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, p| remote::pull_branch(git, repo, &name, cancel, p),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_remote_branch(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    name: String,
) -> IpcResult<()> {
    let label = format!("delete {name}");
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, _| remote::delete_remote_branch(git, repo, &name, cancel),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_upstream(
    state: State<'_, AppState>,
    path: String,
    branch_name: String,
    upstream: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        branch::set_upstream(git, repo, &branch_name, &upstream)
    })
    .await
}

/// What resetting the current branch to `target` would change.
#[tauri::command]
#[specta::specta]
pub async fn reset_preview(
    state: State<'_, AppState>,
    path: String,
    target: String,
) -> IpcResult<ResetPreview> {
    let git = state.git.clone();
    blocking(move || branch::reset_preview(&git, &PathBuf::from(path), &target)).await
}

/// Resets the current branch to `target` (journaled; a hard reset keeps a restore point).
#[tauri::command]
#[specta::specta]
pub async fn reset_branch(
    state: State<'_, AppState>,
    path: String,
    target: String,
    mode: ResetMode,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let done = branch::reset(git, repo, &target, mode)?;
        record(
            &journals,
            repo,
            Entry::Reset {
                branch: done.branch,
                mode,
                before: done.before,
                after: done.after,
                backup: done.backup,
            },
        );
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn stash_apply(
    state: State<'_, AppState>,
    path: String,
    index: u32,
    pop: bool,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let entry = branch::stash_apply(git, repo, index, pop)?;
        record(&journals, repo, entry);
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn list_remotes(state: State<'_, AppState>, path: String) -> IpcResult<Vec<RemoteInfo>> {
    let git = state.git.clone();
    blocking(move || remote::list_remotes(&git, &PathBuf::from(path))).await
}

#[tauri::command]
#[specta::specta]
pub async fn add_remote(
    state: State<'_, AppState>,
    path: String,
    name: String,
    url: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        remote::add_remote(git, repo, &name, &url)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn rename_remote(
    state: State<'_, AppState>,
    path: String,
    from: String,
    to: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        remote::rename_remote(git, repo, &from, &to)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_remote_url(
    state: State<'_, AppState>,
    path: String,
    name: String,
    url: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        remote::set_remote_url(git, repo, &name, &url)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn remove_remote(
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        remote::remove_remote(git, repo, &name)
    })
    .await
}

// --- journaled operations ------------------------------------------------------------------

/// Discards unstaged changes; returns the restore point refs.
#[tauri::command]
#[specta::specta]
pub async fn discard_paths(
    state: State<'_, AppState>,
    path: String,
    paths: Vec<String>,
) -> IpcResult<Vec<String>> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let backups = status::discard(git, repo, &paths)?;
        record(
            &journals,
            repo,
            Entry::Discarded {
                paths,
                backups: backups.clone(),
            },
        );
        Ok(backups)
    })
    .await
}

/// Commits the index; returns the new HEAD sha.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommitOutcome {
    pub sha: String,
    /// What the commit hooks printed; empty when none ran or they were silent.
    pub hook_output: String,
}

/// Names of the hooks git runs in this repository.
#[tauri::command]
#[specta::specta]
pub async fn list_hooks(state: State<'_, AppState>, path: String) -> IpcResult<Vec<String>> {
    let git = state.git.clone();
    blocking(move || arbor_core::hooks::active(&git, Path::new(&path))).await
}

#[tauri::command]
#[specta::specta]
pub async fn create_commit(
    state: State<'_, AppState>,
    path: String,
    request: CommitRequest,
) -> IpcResult<CommitOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let before = journal::head_sha(git, repo);
        let (after, hook_output) = status::commit_with_output(git, repo, &request)?;
        record(
            &journals,
            repo,
            Entry::Commit {
                summary: request.summary.trim().to_string(),
                amend: request.amend,
                before,
                after: after.clone(),
            },
        );
        Ok(CommitOutcome {
            sha: after,
            hook_output,
        })
    })
    .await
}

/// Stages, unstages or discards the selected lines of one file.
#[tauri::command]
#[specta::specta]
pub async fn apply_lines(
    state: State<'_, AppState>,
    path: String,
    file: String,
    lines: Vec<LineRef>,
    op: PartialOp,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        if let Some(backup) = diff::apply_lines(git, repo, &file, &lines, op)? {
            let after = journal::file_blob(git, repo, &file).unwrap_or_default();
            record(
                &journals,
                repo,
                Entry::LinesDiscarded {
                    path: file,
                    backup,
                    after,
                },
            );
        }
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn pull(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    mode: PullMode,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    run_op(
        &app,
        &state,
        op_id,
        "pull".into(),
        &path,
        move |git, repo, cancel, p| {
            let head = journal::current_head(git, repo).ok();
            let before = journal::head_sha(git, repo);
            remote::pull(git, repo, mode, cancel, p)?;
            let after = journal::head_sha(git, repo);
            if let (Some(Head::Branch(branch)), Some(before), Some(after)) = (head, before, after) {
                if before != after {
                    record(
                        &journals,
                        repo,
                        Entry::BranchMoved {
                            label: "pull".into(),
                            branch,
                            before,
                            after,
                        },
                    );
                }
            }
            Ok(())
        },
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn create_branch(
    state: State<'_, AppState>,
    path: String,
    name: String,
    start: Option<String>,
    checkout: bool,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let from = journal::current_head(git, repo).ok();
        branch::create_branch(git, repo, &name, start.as_deref(), checkout)?;
        if let Some(sha) = journal::ref_sha(git, repo, &format!("refs/heads/{name}")) {
            record(
                &journals,
                repo,
                Entry::BranchCreated {
                    name: name.clone(),
                    sha,
                },
            );
        }
        if let (true, Some(from)) = (checkout, from) {
            record(
                &journals,
                repo,
                Entry::Checkout {
                    from,
                    to: Head::Branch(name),
                },
            );
        }
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn checkout(
    state: State<'_, AppState>,
    path: String,
    target: String,
    kind: CheckoutKind,
    auto_stash: bool,
) -> IpcResult<CheckoutResult> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let from = journal::current_head(git, repo).ok();
        let result = branch::checkout(git, repo, &target, kind, auto_stash)?;
        if let (Some(from), Ok(to)) = (from, journal::current_head(git, repo)) {
            if from != to {
                record(&journals, repo, Entry::Checkout { from, to });
            }
        }
        Ok(result)
    })
    .await
}

/// Deletes a local branch; returns the restore point ref.
#[tauri::command]
#[specta::specta]
pub async fn delete_branch(
    state: State<'_, AppState>,
    path: String,
    name: String,
    force: bool,
) -> IpcResult<String> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let sha = journal::ref_sha(git, repo, &format!("refs/heads/{name}"));
        let backup = branch::delete_branch(git, repo, &name, force)?;
        if let Some(sha) = sha {
            record(&journals, repo, Entry::BranchDeleted { name, sha });
        }
        Ok(backup)
    })
    .await
}

/// Deletes several local branches at once (undone as one step); returns the restore points.
#[tauri::command]
#[specta::specta]
pub async fn delete_branches(
    state: State<'_, AppState>,
    path: String,
    names: Vec<String>,
) -> IpcResult<Vec<String>> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let deleted = branch::delete_branches(git, repo, &names)?;
        let backups = deleted.iter().map(|d| d.backup.clone()).collect();
        if !deleted.is_empty() {
            let branches = deleted.into_iter().map(|d| (d.name, d.sha)).collect();
            record(&journals, repo, Entry::BranchesDeleted { branches });
        }
        Ok(backups)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn rename_branch(
    state: State<'_, AppState>,
    path: String,
    from: String,
    to: String,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        branch::rename_branch(git, repo, &from, &to)?;
        record(&journals, repo, Entry::BranchRenamed { from, to });
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn stash_push(
    state: State<'_, AppState>,
    path: String,
    message: Option<String>,
    include_untracked: bool,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        branch::stash_push(git, repo, message.as_deref(), include_untracked)?;
        if let Some(sha) = journal::ref_sha(git, repo, "refs/stash") {
            record(&journals, repo, Entry::StashCreated { sha });
        }
        Ok(())
    })
    .await
}

/// Renames a stash entry (it moves to `stash@{0}`).
#[tauri::command]
#[specta::specta]
pub async fn stash_rename(
    state: State<'_, AppState>,
    path: String,
    index: u32,
    message: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        branch::stash_rename(git, repo, index, &message)
    })
    .await
}

/// Drops a stash; returns the restore point ref.
#[tauri::command]
#[specta::specta]
pub async fn stash_drop(state: State<'_, AppState>, path: String, index: u32) -> IpcResult<String> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let spec = format!("stash@{{{index}}}");
        let message = git
            .command(["log", "-1", "-g", "--format=%gs", &spec])
            .cwd(repo)
            .run()
            .map(|o| o.stdout.trim().to_string())
            .unwrap_or_default();
        let sha = journal::ref_sha(git, repo, &spec);
        let backup = branch::stash_drop(git, repo, index)?;
        // Only the top stash can be restored at its place by `git stash store`.
        if let (Some(sha), 0) = (sha, index) {
            record(&journals, repo, Entry::StashDropped { sha, message });
        }
        Ok(backup)
    })
    .await
}

/// Restore points saved before destructive operations, newest first.
#[tauri::command]
#[specta::specta]
pub async fn list_restore_points(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<RestorePoint>> {
    let git = state.git.clone();
    blocking(move || recovery::list(&git, &PathBuf::from(path))).await
}

/// Puts the changes of a restore point back on top of the stash list.
#[tauri::command]
#[specta::specta]
pub async fn restore_point_to_stash(
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        recovery::restore_to_stash(git, repo, &name).map(|_| ())
    })
    .await
}

/// Creates a new branch at the commit of a restore point.
#[tauri::command]
#[specta::specta]
pub async fn restore_point_branch(
    state: State<'_, AppState>,
    path: String,
    name: String,
    branch: String,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let sha = recovery::restore_branch(git, repo, &name, &branch)?;
        record(&journals, repo, Entry::BranchCreated { name: branch, sha });
        Ok(())
    })
    .await
}

/// The file content saved before some lines were discarded.
#[tauri::command]
#[specta::specta]
pub async fn restore_point_content(
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> IpcResult<String> {
    let git = state.git.clone();
    blocking(move || recovery::content(&git, &PathBuf::from(path), &name)).await
}

/// Deletes a restore point for good.
#[tauri::command]
#[specta::specta]
pub async fn delete_restore_point(
    state: State<'_, AppState>,
    path: String,
    name: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        recovery::delete(git, repo, &name)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn create_tag(
    state: State<'_, AppState>,
    path: String,
    name: String,
    target: String,
    message: Option<String>,
) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        branch::create_tag(git, repo, &name, &target, message.as_deref())?;
        if let Some(sha) = journal::ref_sha(git, repo, &format!("refs/tags/{name}")) {
            record(&journals, repo, Entry::TagCreated { name, sha });
        }
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_tag(state: State<'_, AppState>, path: String, name: String) -> IpcResult<()> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let sha = journal::ref_sha(git, repo, &format!("refs/tags/{name}"));
        branch::delete_tag(git, repo, &name)?;
        if let Some(sha) = sha {
            record(&journals, repo, Entry::TagDeleted { name, sha });
        }
        Ok(())
    })
    .await
}

fn record(journals: &crate::state::Journals, repo: &std::path::Path, entry: Entry) {
    journals
        .lock()
        .expect("journals poisoned")
        .entry(repo.to_path_buf())
        .or_default()
        .record(entry);
}

#[tauri::command]
#[specta::specta]
pub fn journal_state(state: State<'_, AppState>, path: String) -> JournalState {
    state
        .journals
        .lock()
        .expect("journals poisoned")
        .get(&PathBuf::from(&path))
        .map(|j| j.state_in(&state.git, Path::new(&path)))
        .unwrap_or(JournalState {
            undo: None,
            redo: None,
            undo_published: None,
        })
}

/// Undoes the last journaled operation; returns what was undone.
#[tauri::command]
#[specta::specta]
pub async fn undo(state: State<'_, AppState>, path: String) -> IpcResult<EntrySummary> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        journals
            .lock()
            .expect("journals poisoned")
            .entry(repo.to_path_buf())
            .or_default()
            .undo(git, repo)
    })
    .await
}

/// Redoes the last undone operation; returns what was redone.
#[tauri::command]
#[specta::specta]
pub async fn redo(state: State<'_, AppState>, path: String) -> IpcResult<EntrySummary> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        journals
            .lock()
            .expect("journals poisoned")
            .entry(repo.to_path_buf())
            .or_default()
            .redo(git, repo)
    })
    .await
}

/// Rows of the cached graph matching a search query (see `arbor_core::search`).
#[tauri::command]
#[specta::specta]
pub async fn search_graph(
    state: State<'_, AppState>,
    path: String,
    query: String,
) -> IpcResult<Vec<u32>> {
    let graph = state
        .graphs
        .lock()
        .expect("graphs poisoned")
        .get(&PathBuf::from(&path))
        .cloned()
        .ok_or_else(|| IpcError {
            code: "graph_not_loaded".into(),
            message: format!("graph not loaded for {path}"),
            problem: None,
        })?;
    let git = state.git.clone();
    blocking(move || {
        let q = arbor_core::search::parse(&query)?;
        arbor_core::search::search(&graph, &git, &PathBuf::from(path), &q)
    })
    .await
}

/// Repositories given on the command line (`arbor /path …`), opened once at startup.
#[tauri::command]
#[specta::specta]
pub async fn startup_repositories(state: State<'_, AppState>) -> IpcResult<Vec<RepoInfo>> {
    let paths: Vec<PathBuf> = std::mem::take(&mut *state.startup_paths.lock().expect("poisoned"));
    let mut repos = Vec::new();
    for path in paths {
        match repo::discover(&path) {
            Ok(info) => {
                remember(&state, &info)?;
                repos.push(info.into());
            }
            Err(e) => {
                tracing::warn!(path = %path.display(), error = %e, "cannot open startup path")
            }
        }
    }
    Ok(repos)
}

/// Reads a settings document (JSON, opaque to the backend).
#[tauri::command]
#[specta::specta]
pub fn get_setting(state: State<'_, AppState>, key: String) -> IpcResult<Option<String>> {
    Ok(state
        .store
        .lock()
        .expect("store poisoned")
        .get_setting(&key)?)
}

#[tauri::command]
#[specta::specta]
pub fn set_setting(state: State<'_, AppState>, key: String, value: String) -> IpcResult<()> {
    Ok(state
        .store
        .lock()
        .expect("store poisoned")
        .set_setting(&key, &value)?)
}

/// Re-opens the repositories of a previous session; folders that are gone are skipped.
#[tauri::command]
#[specta::specta]
pub async fn reopen_repositories(paths: Vec<String>) -> IpcResult<Vec<Option<RepoInfo>>> {
    blocking(move || {
        Ok(paths
            .iter()
            .map(|p| repo::discover(&PathBuf::from(p)).ok().map(RepoInfo::from))
            .collect())
    })
    .await
}

// ---------------------------------------------------------------------------------------
// Merge, rebase, cherry-pick, revert

/// Journals an operation that finished on a branch, so it undoes in one step.
fn record_outcome(journals: &crate::state::Journals, repo: &std::path::Path, out: &OpOutcome) {
    if let (OpStatus::Done, Some(branch)) = (out.status, &out.branch) {
        if out.before != out.after && !out.label.is_empty() {
            record(
                journals,
                repo,
                Entry::BranchMoved {
                    label: out.label.clone(),
                    branch: branch.clone(),
                    before: out.before.clone(),
                    after: out.after.clone(),
                },
            );
        }
    }
}

/// What merging `target` into HEAD would do (conflict prediction), without touching anything.
#[tauri::command]
#[specta::specta]
pub async fn merge_preview(
    state: State<'_, AppState>,
    path: String,
    target: String,
) -> IpcResult<MergePreview> {
    let git = state.git.clone();
    blocking(move || merge::merge_preview(&git, &PathBuf::from(path), &target)).await
}

/// The merge, rebase, cherry-pick or revert git has paused, if any.
#[tauri::command]
#[specta::specta]
pub async fn paused_operation(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Option<PausedState>> {
    let git = state.git.clone();
    blocking(move || merge::paused(&git, &PathBuf::from(path))).await
}

/// Merges `target` into the current branch.
#[tauri::command]
#[specta::specta]
pub async fn merge_branch(
    state: State<'_, AppState>,
    path: String,
    target: String,
    mode: MergeMode,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::merge(git, repo, &target, mode)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

/// Rebases the current branch onto `onto`.
#[tauri::command]
#[specta::specta]
pub async fn rebase_onto(
    state: State<'_, AppState>,
    path: String,
    onto: String,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::rebase(git, repo, &onto)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

/// The commits an interactive rebase of the current branch onto `onto` would replay.
#[tauri::command]
#[specta::specta]
pub async fn rebase_plan(
    state: State<'_, AppState>,
    path: String,
    onto: String,
) -> IpcResult<RebasePlan> {
    let git = state.git.clone();
    blocking(move || merge::rebase_plan(&git, &PathBuf::from(path), &onto)).await
}

/// Runs an interactive rebase onto `onto` with `steps` (oldest first).
#[tauri::command]
#[specta::specta]
pub async fn interactive_rebase(
    state: State<'_, AppState>,
    path: String,
    onto: String,
    steps: Vec<RebaseStep>,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::interactive_rebase(git, repo, &onto, &steps)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

/// Applies `shas` on top of HEAD, oldest first.
#[tauri::command]
#[specta::specta]
pub async fn cherry_pick(
    state: State<'_, AppState>,
    path: String,
    shas: Vec<String>,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::cherry_pick(git, repo, &shas)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

/// Applies one commit's change to one file, staged; returns files left with conflicts.
#[tauri::command]
#[specta::specta]
pub async fn cherry_pick_file(
    state: State<'_, AppState>,
    path: String,
    sha: String,
    file: String,
) -> IpcResult<Vec<String>> {
    write(&state, &path, move |git, repo| {
        merge::cherry_pick_file(git, repo, &sha, &file)
    })
    .await
}

/// Reverts `sha`; a merge commit needs the 1-based `parent` whose side is kept.
#[tauri::command]
#[specta::specta]
pub async fn revert_commit(
    state: State<'_, AppState>,
    path: String,
    sha: String,
    parent: Option<u32>,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::revert(git, repo, &sha, parent)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

/// Continues, skips a step of, or aborts the paused operation.
#[tauri::command]
#[specta::specta]
pub async fn resume_operation(
    state: State<'_, AppState>,
    path: String,
    action: PausedAction,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::resume(git, repo, action)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

/// The versions of a conflicted file and git's merge of them, for the merge tool.
#[tauri::command]
#[specta::specta]
pub async fn conflict_file(
    state: State<'_, AppState>,
    path: String,
    file: String,
) -> IpcResult<ConflictFile> {
    let git = state.git.clone();
    blocking(move || conflict::conflict_file(&git, &PathBuf::from(path), &file)).await
}

/// Writes `content` as the resolution of `file` and stages it.
#[tauri::command]
#[specta::specta]
pub async fn resolve_conflict(
    state: State<'_, AppState>,
    path: String,
    file: String,
    content: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        conflict::resolve(git, repo, &file, &content)
    })
    .await
}

/// Stages `file` as it is on disk (after an external merge tool).
#[tauri::command]
#[specta::specta]
pub async fn mark_conflict_resolved(
    state: State<'_, AppState>,
    path: String,
    file: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        conflict::mark_resolved(git, repo, &file)
    })
    .await
}

/// Settles each of `files` by keeping one side as a whole.
#[tauri::command]
#[specta::specta]
pub async fn take_conflict_side(
    state: State<'_, AppState>,
    path: String,
    files: Vec<String>,
    side: Side,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        conflict::take_side(git, repo, &files, side)
    })
    .await
}

/// Opens conflicted `file` in the external merge tool `tool`, which writes the working file.
#[tauri::command]
#[specta::specta]
pub async fn open_conflict_in_tool(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    file: String,
    tool: String,
) -> IpcResult<()> {
    use tauri::Manager;
    let root = app
        .path()
        .app_cache_dir()
        .map_err(|e| arbor_core::Error::InvalidInput(format!("no cache folder: {e}")))?
        .join("diff");
    let git = state.git.clone();
    blocking(move || {
        let found = arbor_core::tools::detect()
            .into_iter()
            .find(|t| t.id == tool && t.kind == arbor_core::tools::ToolKind::Diff)
            .ok_or_else(|| arbor_core::Error::InvalidInput(format!("tool not found: {tool}")))?;
        let repo = PathBuf::from(path);
        let inputs = conflict::merge_inputs(&git, &repo, &file)?;
        let (base, ours, theirs) = arbor_core::tools::write_merge_files(
            &root,
            &file,
            inputs.base.as_deref(),
            inputs.ours.as_deref(),
            inputs.theirs.as_deref(),
        )?;
        let merged = inputs.merged;
        arbor_core::tools::launch_merge(&found, &repo, &base, &ours, &theirs, &merged)
    })
    .await
}

/// Commits from HEAD that changed a file (following renames) or anything under a folder,
/// newest first, one page at a time.
#[tauri::command]
#[specta::specta]
pub async fn file_history(
    state: State<'_, AppState>,
    path: String,
    file: String,
    folder: bool,
    skip: u32,
    limit: u32,
) -> IpcResult<Vec<HistoryEntry>> {
    let git = state.git.clone();
    blocking(move || history::history(&git, &PathBuf::from(path), &file, folder, skip, limit)).await
}

/// Who last changed each line of a file, in the working tree or in commit `rev`.
#[tauri::command]
#[specta::specta]
pub async fn blame_file(
    state: State<'_, AppState>,
    path: String,
    file: String,
    rev: Option<String>,
) -> IpcResult<Blame> {
    let git = state.git.clone();
    blocking(move || history::blame(&git, &PathBuf::from(path), &file, rev.as_deref())).await
}

// ---------------------------------------------------------------------------------------
// Hosting accounts

/// What the UI needs to offer a provider.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    pub kind: hosting::ProviderKind,
    /// Public instance, `None` when every instance is self-hosted.
    pub default_host: Option<String>,
    /// Another server address can be given (Enterprise, self-managed).
    pub self_hosted: bool,
    /// Browser sign-in (OAuth device flow) exists for this provider.
    pub device_flow: bool,
    /// The build ships an OAuth application for the public instance.
    pub builtin_client_id: bool,
    /// A token sign-in also needs the user name.
    pub token_needs_login: bool,
    /// It hosts repositories (clone, SSH keys); Jira only tracks issues.
    pub hosts_code: bool,
}

#[tauri::command]
#[specta::specta]
pub fn hosting_providers() -> Vec<ProviderInfo> {
    hosting::ProviderKind::ALL
        .into_iter()
        .map(|kind| ProviderInfo {
            kind,
            default_host: kind.default_host().map(str::to_string),
            self_hosted: kind.self_hosted(),
            device_flow: kind.supports_device_flow(),
            builtin_client_id: kind
                .default_host()
                .and_then(|h| kind.builtin_client_id(h))
                .is_some(),
            token_needs_login: kind.token_needs_login(),
            hosts_code: kind.hosts_code(),
        })
        .collect()
}

/// The page where a personal access token is created, for `host` (default instance when `None`).
#[tauri::command]
#[specta::specta]
pub fn hosting_token_url(kind: hosting::ProviderKind, host: Option<String>) -> IpcResult<String> {
    let host = hosting::normalize_host(kind, host.as_deref())?;
    Ok(kind.token_url(&host))
}

#[tauri::command]
#[specta::specta]
pub fn hosting_accounts(state: State<'_, AppState>) -> IpcResult<Vec<hosting::Account>> {
    Ok(hosting::list_accounts(
        &state.store.lock().expect("store poisoned"),
    )?)
}

/// Connects an account with a personal access token. The token goes to the OS keyring only.
#[tauri::command]
#[specta::specta]
pub async fn hosting_sign_in_token(
    state: State<'_, AppState>,
    kind: hosting::ProviderKind,
    host: Option<String>,
    login: Option<String>,
    token: String,
) -> IpcResult<hosting::Account> {
    let agent = state.http.clone();
    let verified = blocking(move || {
        hosting::verify_token(&agent, kind, host.as_deref(), login.as_deref(), &token)
    })
    .await?;
    let store = state.store.lock().expect("store poisoned");
    Ok(hosting::save_account(
        &store,
        state.secrets.as_ref(),
        kind,
        &verified.host,
        verified.user,
        &verified.credential,
        None,
    )?)
}

/// A started browser sign-in: the code the user types, and where.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStart {
    pub flow_id: u32,
    pub user_code: String,
    pub verification_uri: String,
    /// Seconds between two polls.
    pub interval: u32,
    /// Seconds before the code expires.
    pub expires_in: u32,
}

/// Starts a browser sign-in (OAuth device flow). `client_id` is needed when the build ships
/// no OAuth application for this server.
#[tauri::command]
#[specta::specta]
pub async fn hosting_device_start(
    state: State<'_, AppState>,
    kind: hosting::ProviderKind,
    host: Option<String>,
    client_id: Option<String>,
) -> IpcResult<DeviceStart> {
    let host = hosting::normalize_host(kind, host.as_deref())?;
    let client_id = client_id
        .map(|c| c.trim().to_string())
        .filter(|c| !c.is_empty())
        .or_else(|| kind.builtin_client_id(&host).map(str::to_string))
        .ok_or_else(|| {
            IpcError::from(arbor_core::Error::InvalidInput(
                "browser sign-in needs the client id of an OAuth application".into(),
            ))
        })?;
    if client_id.len() > 200 || !client_id.chars().all(|c| c.is_ascii_graphic()) {
        return Err(arbor_core::Error::InvalidInput("invalid client id".into()).into());
    }
    let agent = state.http.clone();
    let (h, c) = (host.clone(), client_id.clone());
    let auth = blocking(move || hosting::start_device_flow(&agent, kind, &h, &c)).await?;
    let flow_id = state
        .next_device_flow
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    state.device_flows.lock().expect("flows poisoned").insert(
        flow_id,
        crate::state::DeviceFlow {
            kind,
            host,
            client_id,
            device_code: auth.device_code,
        },
    );
    Ok(DeviceStart {
        flow_id,
        user_code: auth.user_code,
        verification_uri: auth.verification_uri,
        interval: auth.interval.min(u32::MAX as u64) as u32,
        expires_in: auth.expires_in.min(u32::MAX as u64) as u32,
    })
}

/// Where a browser sign-in stands.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum DeviceStatus {
    Pending,
    SlowDown,
    Expired,
    Denied,
    Done { account: hosting::Account },
}

/// Polls a browser sign-in; the flow is forgotten once it ends.
#[tauri::command]
#[specta::specta]
pub async fn hosting_device_poll(
    state: State<'_, AppState>,
    flow_id: u32,
) -> IpcResult<DeviceStatus> {
    let flow = state
        .device_flows
        .lock()
        .expect("flows poisoned")
        .get(&flow_id)
        .cloned()
        .ok_or_else(|| IpcError::from(arbor_core::Error::InvalidInput("unknown sign-in".into())))?;
    let agent = state.http.clone();
    let f = flow.clone();
    let polled = blocking(move || {
        let poll =
            hosting::poll_device_flow(&agent, f.kind, &f.host, &f.client_id, &f.device_code)?;
        // Ask who signed in before taking the store lock.
        Ok(match poll {
            hosting::DevicePoll::Granted(c) => {
                let user = hosting::fetch_user(&agent, f.kind, &f.host, "", &c.token)?;
                Ok((user, c))
            }
            other => Err(other),
        })
    })
    .await;
    let forget = || {
        state
            .device_flows
            .lock()
            .expect("flows poisoned")
            .remove(&flow_id);
    };
    let polled = match polled {
        Ok(p) => p,
        Err(e) => {
            forget();
            return Err(e);
        }
    };
    Ok(match polled {
        Ok((user, credential)) => {
            forget();
            let store = state.store.lock().expect("store poisoned");
            let account = hosting::save_account(
                &store,
                state.secrets.as_ref(),
                flow.kind,
                &flow.host,
                user,
                &credential,
                Some(&flow.client_id),
            )?;
            DeviceStatus::Done { account }
        }
        Err(hosting::DevicePoll::Pending) => DeviceStatus::Pending,
        Err(hosting::DevicePoll::SlowDown) => DeviceStatus::SlowDown,
        Err(hosting::DevicePoll::Expired) => {
            forget();
            DeviceStatus::Expired
        }
        Err(_) => {
            forget();
            DeviceStatus::Denied
        }
    })
}

#[tauri::command]
#[specta::specta]
pub fn hosting_device_cancel(state: State<'_, AppState>, flow_id: u32) {
    state
        .device_flows
        .lock()
        .expect("flows poisoned")
        .remove(&flow_id);
}

/// Disconnects an account and deletes its token from the keyring.
#[tauri::command]
#[specta::specta]
pub fn hosting_sign_out(state: State<'_, AppState>, id: u32) -> IpcResult<()> {
    let store = state.store.lock().expect("store poisoned");
    Ok(hosting::sign_out(&store, state.secrets.as_ref(), id)?)
}

/// The account and a valid token for it (a GitLab token is refreshed when it expired).
fn account_and_token(state: &AppState, id: u32) -> IpcResult<(hosting::Account, String)> {
    let store = state.store.lock().expect("store poisoned");
    let account = hosting::account(&store, id)?
        .ok_or_else(|| arbor_core::Error::InvalidInput("unknown account".into()))?;
    let token = hosting::token(&store, state.secrets.as_ref(), &state.http, id)?;
    Ok((account, token))
}

/// Open pull requests and issues that concern the user, across the repositories of every
/// connected GitHub, GitLab and Jira account; each points to a local clone when Arbor knows
/// one.
#[tauri::command]
#[specta::specta]
pub async fn inbox(state: State<'_, AppState>) -> IpcResult<arbor_core::inbox::Inbox> {
    use arbor_core::inbox::{self, InboxFailure, LocalRepo};
    let (accounts, recent) = {
        let store = state.store.lock().expect("store poisoned");
        (hosting::list_accounts(&store)?, store.list_recent(500)?)
    };
    // Tokens first (keyring, maybe a refresh), then one thread per account.
    let mut jobs = Vec::new();
    let mut failures = Vec::new();
    for a in accounts.iter().filter(|a| inbox::has_inbox(a.kind)) {
        match account_and_token(&state, a.id) {
            Ok(pair) => jobs.push(pair),
            Err(e) => failures.push(InboxFailure {
                account_id: a.id,
                message: e.message,
            }),
        }
    }
    let git = state.git.clone();
    let agent = state.http.clone();
    blocking(move || {
        let fetches: Vec<_> = jobs
            .into_iter()
            .map(|(account, token)| {
                let agent = agent.clone();
                std::thread::spawn(move || (account.id, inbox::inbox(&agent, &account, &token)))
            })
            .collect();
        let repos: Vec<LocalRepo> = recent
            .into_iter()
            .filter(|r| r.exists)
            .filter_map(|r| {
                let remotes = remote::list_remotes(&git, &r.path).ok()?;
                let jira = arbor_core::issues::jira_link(&git, &r.path).ok().flatten();
                Some(LocalRepo {
                    path: r.path,
                    remotes,
                    jira,
                })
            })
            .collect();
        let mut items = Vec::new();
        for f in fetches {
            match f.join() {
                Ok((_, Ok(found))) => items.extend(found),
                Ok((account_id, Err(e))) => failures.push(InboxFailure {
                    account_id,
                    message: e.to_string(),
                }),
                Err(_) => {}
            }
        }
        inbox::attach_local(&mut items, &accounts, &repos);
        Ok(inbox::Inbox { items, failures })
    })
    .await
}

/// Repositories an account can reach, most recently active first.
#[tauri::command]
#[specta::specta]
pub async fn hosting_repos(
    state: State<'_, AppState>,
    id: u32,
) -> IpcResult<Vec<hosting::RemoteRepo>> {
    let (account, token) = account_and_token(&state, id)?;
    let agent = state.http.clone();
    blocking(move || hosting::list_repos(&agent, &account, &token)).await
}

/// Adds one of the user's SSH public keys (a `.pub` file listed by `signing_keys`) to an
/// account.
#[tauri::command]
#[specta::specta]
pub async fn hosting_add_ssh_key(
    app: AppHandle,
    state: State<'_, AppState>,
    id: u32,
    key_path: String,
    title: String,
) -> IpcResult<()> {
    let dir = ssh_dir(&app)?;
    // Only a public key found in ~/.ssh can be sent: the webview cannot name another file.
    if !signing::ssh_keys(&dir).iter().any(|k| k.id == key_path) {
        return Err(arbor_core::Error::InvalidInput("unknown SSH key".into()).into());
    }
    let (account, token) = account_and_token(&state, id)?;
    let agent = state.http.clone();
    blocking(move || {
        let text = std::fs::read_to_string(&key_path)?;
        hosting::add_ssh_key(&agent, &account, &token, &title, &text)
    })
    .await
}

/// The provider repository behind this repository's remotes, when a connected account
/// reaches it.
fn hosted_repo_of(
    state: &AppState,
    path: &str,
) -> IpcResult<Option<arbor_core::pulls::HostedRepo>> {
    let remotes = remote::list_remotes(&state.git, &PathBuf::from(path))?;
    let accounts = {
        let store = state.store.lock().expect("store poisoned");
        hosting::list_accounts(&store)?
    };
    Ok(arbor_core::pulls::find_hosted_repo(&accounts, &remotes))
}

fn require_hosted(state: &AppState, path: &str) -> IpcResult<arbor_core::pulls::HostedRepo> {
    hosted_repo_of(state, path)?.ok_or_else(|| {
        arbor_core::Error::InvalidInput("no connected account reaches this repository".into())
            .into()
    })
}

/// The GitHub repository of a local repository, if a connected account reaches it.
#[tauri::command]
#[specta::specta]
pub async fn hosted_repo(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Option<arbor_core::pulls::HostedRepo>> {
    hosted_repo_of(&state, &path)
}

/// Open pull requests of the repository's GitHub repository.
#[tauri::command]
#[specta::specta]
pub async fn pull_requests(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<arbor_core::pulls::PullRequest>> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::list_pull_requests(&agent, &account, &token, &repo.owner, &repo.name)
    })
    .await
}

/// Opens a pull request from a pushed branch.
#[tauri::command]
#[specta::specta]
pub async fn create_pull_request(
    state: State<'_, AppState>,
    path: String,
    pull: arbor_core::pulls::NewPull,
) -> IpcResult<arbor_core::pulls::CreatedPull> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::create_pull_request(
            &agent,
            &account,
            &token,
            &repo.owner,
            &repo.name,
            &pull,
        )
    })
    .await
}

/// Fetches a pull request's head into a local branch (for pull requests from forks).
#[tauri::command]
#[specta::specta]
pub async fn fetch_pull_request(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    remote: String,
    number: u32,
    branch: String,
) -> IpcResult<()> {
    let label = format!("fetch pull request #{number}");
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, p| {
            arbor_core::pulls::fetch_pull_request(git, repo, &remote, number, &branch, cancel, p)
        },
    )
    .await
}

/// One pull request in full, for the pull request view.
#[tauri::command]
#[specta::specta]
pub async fn pull_request_detail(
    state: State<'_, AppState>,
    path: String,
    number: u32,
) -> IpcResult<arbor_core::pulls::PullDetail> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::pull_request_detail(
            &agent,
            &account,
            &token,
            &repo.owner,
            &repo.name,
            number,
        )
    })
    .await
}

/// Approves, requests changes on, or comments on a pull request.
#[tauri::command]
#[specta::specta]
pub async fn review_pull_request(
    state: State<'_, AppState>,
    path: String,
    number: u32,
    event: arbor_core::pulls::ReviewEvent,
    body: String,
) -> IpcResult<()> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::review_pull_request(
            &agent,
            &account,
            &token,
            &repo.owner,
            &repo.name,
            number,
            event,
            &body,
        )
    })
    .await
}

/// Adds a comment to a pull request.
#[tauri::command]
#[specta::specta]
pub async fn comment_pull_request(
    state: State<'_, AppState>,
    path: String,
    number: u32,
    body: String,
) -> IpcResult<()> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::comment_pull_request(
            &agent,
            &account,
            &token,
            &repo.owner,
            &repo.name,
            number,
            &body,
        )
    })
    .await
}

/// Merges a pull request if its head is still `head_sha`.
#[tauri::command]
#[specta::specta]
pub async fn merge_pull_request(
    state: State<'_, AppState>,
    path: String,
    number: u32,
    method: arbor_core::pulls::MergeMethod,
    head_sha: String,
) -> IpcResult<()> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::merge_pull_request(
            &agent,
            &account,
            &token,
            &repo.owner,
            &repo.name,
            number,
            method,
            &head_sha,
        )
    })
    .await
}

/// Of (local branch, merged pull request head) pairs, the branches still at that head or
/// behind it: those can be deleted without losing work.
#[tauri::command]
#[specta::specta]
pub async fn merged_pull_branches(
    state: State<'_, AppState>,
    path: String,
    candidates: Vec<(String, String)>,
) -> IpcResult<Vec<String>> {
    let git = state.git.clone();
    blocking(move || {
        arbor_core::pulls::branches_within_heads(&git, &PathBuf::from(path), &candidates)
    })
    .await
}

/// Deletes a branch on its remote only while it still points at `expected_sha`.
#[tauri::command]
#[specta::specta]
pub async fn delete_remote_branch_at(
    app: AppHandle,
    state: State<'_, AppState>,
    op_id: String,
    path: String,
    name: String,
    expected_sha: String,
) -> IpcResult<()> {
    let label = format!("delete {name}");
    run_op(
        &app,
        &state,
        op_id,
        label,
        &path,
        move |git, repo, cancel, _| {
            arbor_core::pulls::delete_remote_branch_at(git, repo, &name, &expected_sha, cancel)
        },
    )
    .await
}

/// Changes the branch a pull request merges into.
#[tauri::command]
#[specta::specta]
pub async fn retarget_pull_request(
    state: State<'_, AppState>,
    path: String,
    number: u32,
    base: String,
) -> IpcResult<()> {
    let repo = require_hosted(&state, &path)?;
    let (account, token) = account_and_token(&state, repo.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::pulls::retarget_pull_request(
            &agent,
            &account,
            &token,
            &repo.owner,
            &repo.name,
            number,
            &base,
        )
    })
    .await
}

/// Of `candidates` (full ref names, default branch first), the one `head` was built on most
/// recently: the base of a new pull request, stacked when it is another pull request's branch.
#[tauri::command]
#[specta::specta]
pub async fn nearest_pull_base(
    state: State<'_, AppState>,
    path: String,
    head: String,
    candidates: Vec<String>,
) -> IpcResult<Option<String>> {
    let git = state.git.clone();
    blocking(move || {
        arbor_core::pulls::nearest_base(&git, &PathBuf::from(path), &head, &candidates)
    })
    .await
}

/// The merged pull request (number, merged head, ref merged into) `branch` must be
/// restacked off, if any.
#[tauri::command]
#[specta::specta]
pub async fn stale_stack_base(
    state: State<'_, AppState>,
    path: String,
    branch: String,
    candidates: Vec<(u32, String, String)>,
) -> IpcResult<Option<u32>> {
    let git = state.git.clone();
    blocking(move || {
        arbor_core::pulls::stale_stack_base(&git, &PathBuf::from(path), &branch, &candidates)
    })
    .await
}

/// Replays the current branch's commits made after `upstream` onto `onto`.
#[tauri::command]
#[specta::specta]
pub async fn restack_onto(
    state: State<'_, AppState>,
    path: String,
    onto: String,
    upstream: String,
) -> IpcResult<OpOutcome> {
    let journals = state.journals.clone();
    write(&state, &path, move |git, repo| {
        let out = merge::rebase_onto_from(git, repo, &onto, &upstream)?;
        record_outcome(&journals, repo, &out);
        Ok(out)
    })
    .await
}

fn issue_tracker_of(
    state: &AppState,
    path: &str,
) -> IpcResult<Option<arbor_core::issues::IssueTracker>> {
    let repo = PathBuf::from(path);
    let remotes = remote::list_remotes(&state.git, &repo)?;
    let jira = arbor_core::issues::jira_link(&state.git, &repo)?;
    let accounts = {
        let store = state.store.lock().expect("store poisoned");
        hosting::list_accounts(&store)?
    };
    Ok(arbor_core::issues::find_tracker(
        &accounts,
        &remotes,
        jira.as_ref(),
    ))
}

/// Where this repository's issues live: its Jira project, else its GitHub or GitLab
/// repository, when a connected account reaches it.
#[tauri::command]
#[specta::specta]
pub async fn issue_tracker(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Option<arbor_core::issues::IssueTracker>> {
    issue_tracker_of(&state, &path)
}

fn require_issue_tracker(
    state: &AppState,
    path: &str,
) -> IpcResult<arbor_core::issues::IssueTracker> {
    issue_tracker_of(state, path)?.ok_or_else(|| {
        arbor_core::Error::InvalidInput("no connected account reaches this repository".into())
            .into()
    })
}

/// Open issues of the repository's tracker.
#[tauri::command]
#[specta::specta]
pub async fn issues(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<arbor_core::issues::Issue>> {
    let tracker = require_issue_tracker(&state, &path)?;
    let (account, token) = account_and_token(&state, tracker.account_id)?;
    let agent = state.http.clone();
    blocking(move || arbor_core::issues::list_issues(&agent, &account, &token, &tracker)).await
}

/// Opens an issue in the repository's tracker.
#[tauri::command]
#[specta::specta]
pub async fn create_issue(
    state: State<'_, AppState>,
    path: String,
    title: String,
    body: String,
) -> IpcResult<arbor_core::issues::Issue> {
    let tracker = require_issue_tracker(&state, &path)?;
    let (account, token) = account_and_token(&state, tracker.account_id)?;
    let agent = state.http.clone();
    blocking(move || {
        arbor_core::issues::create_issue(&agent, &account, &token, &tracker, &title, &body)
    })
    .await
}

/// Records that `branch` was started for issue `key` (`28`, `ORC-12`).
#[tauri::command]
#[specta::specta]
pub async fn link_issue(
    state: State<'_, AppState>,
    path: String,
    branch: String,
    key: String,
) -> IpcResult<()> {
    write(&state, &path, move |git, repo| {
        arbor_core::issues::link_issue(git, repo, &branch, &key)
    })
    .await
}

/// Projects of a connected Jira account.
#[tauri::command]
#[specta::specta]
pub async fn jira_projects(
    state: State<'_, AppState>,
    account_id: u32,
) -> IpcResult<Vec<arbor_core::issues::JiraProject>> {
    let (account, token) = account_and_token(&state, account_id)?;
    let agent = state.http.clone();
    blocking(move || arbor_core::issues::jira_projects(&agent, &account, &token)).await
}

/// Shows the issues of a Jira project of `account_id` in this repository, or its own
/// GitHub or GitLab issues again with `None`.
#[tauri::command]
#[specta::specta]
pub async fn set_jira_project(
    state: State<'_, AppState>,
    path: String,
    account_id: Option<u32>,
    project: Option<String>,
) -> IpcResult<()> {
    let link = match (account_id, project) {
        (Some(id), Some(project)) => {
            let account = {
                let store = state.store.lock().expect("store poisoned");
                hosting::account(&store, id)?
            }
            .filter(|a| a.kind == hosting::ProviderKind::Jira)
            .ok_or_else(|| arbor_core::Error::InvalidInput("unknown Jira account".into()))?;
            Some(arbor_core::issues::JiraLink {
                site: account.host,
                project,
            })
        }
        _ => None,
    };
    write(&state, &path, move |git, repo| {
        arbor_core::issues::set_jira_link(git, repo, link.as_ref())
    })
    .await
}

/// Branch ↔ issue links of the repository.
#[tauri::command]
#[specta::specta]
pub async fn issue_links(
    state: State<'_, AppState>,
    path: String,
) -> IpcResult<Vec<(String, String)>> {
    let git = state.git.clone();
    blocking(move || arbor_core::issues::issue_links(&git, &PathBuf::from(path))).await
}

/// Keeps the native snap layouts overlay over the app-drawn maximize button (Windows 11),
/// or hides it when `rect` is `None`.
#[tauri::command]
#[specta::specta]
pub fn snap_overlay(window: tauri::WebviewWindow, rect: Option<crate::snap::ButtonRect>) {
    crate::snap::place(&window, rect);
}

#[cfg(test)]
mod tests {
    use super::IpcError;

    #[test]
    fn a_recognized_git_failure_carries_its_problem() {
        let e: IpcError = arbor_core::Error::GitFailed {
            code: Some(1),
            stderr: "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nAborting".into(),
        }
        .into();
        let json = serde_json::to_value(&e).unwrap();
        assert_eq!(json["code"], "git_failed");
        assert_eq!(
            json["problem"],
            serde_json::json!({ "kind": "localChangesOverwritten", "files": ["a.txt"] })
        );

        let other: IpcError = arbor_core::Error::GitFailed {
            code: Some(1),
            stderr: "fatal: something new".into(),
        }
        .into();
        assert!(serde_json::to_value(&other)
            .unwrap()
            .get("problem")
            .is_none());
    }
}
