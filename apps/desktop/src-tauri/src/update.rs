//! Updates (ADR-047): checked only when the user asks, or at startup when they opted in.
//! Release builds signed with the updater key carry the plugin's configuration; other
//! builds (development, forks without the key) report updates as unavailable.

use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Runtime};
use tauri_plugin_updater::UpdaterExt;
use tauri_specta::Event;

use crate::commands::{IpcError, IpcResult, OpEvent, OpEventKind};

/// Whether this build was given an update key and where it looks for updates.
pub fn configured<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|c| c.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// The running version.
    pub current: String,
    /// `None` when the running version is the latest.
    pub available: Option<AvailableUpdate>,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    /// Release date, RFC 3339, when the release gives one.
    pub date: Option<String>,
    /// Release notes as written on the release (Markdown).
    pub notes: Option<String>,
}

fn update_error(e: impl std::fmt::Display) -> IpcError {
    IpcError {
        code: "update_failed".into(),
        message: e.to_string(),
        problem: None,
    }
}

fn not_configured() -> IpcError {
    IpcError {
        code: "updates_unavailable".into(),
        message: "this build does not check for updates".into(),
        problem: None,
    }
}

/// Whether this build can update itself.
#[tauri::command]
#[specta::specta]
pub fn updates_available(app: AppHandle) -> bool {
    configured(&app)
}

/// Asks the release server for a newer version. Never downloads it.
#[tauri::command]
#[specta::specta]
pub async fn check_for_update(app: AppHandle) -> IpcResult<UpdateInfo> {
    if !configured(&app) {
        return Err(not_configured());
    }
    let update = app
        .updater()
        .map_err(update_error)?
        .check()
        .await
        .map_err(update_error)?;
    Ok(UpdateInfo {
        current: app.package_info().version.to_string(),
        available: update.map(|u| AvailableUpdate {
            version: u.version,
            date: u.date.map(|d| d.to_string()),
            notes: u.body,
        }),
    })
}

/// Downloads the newer version, checks its signature, installs it and restarts.
#[tauri::command]
#[specta::specta]
pub async fn install_update(app: AppHandle, op_id: String) -> IpcResult<()> {
    if !configured(&app) {
        return Err(not_configured());
    }
    let emit = |event: OpEventKind| {
        let _ = OpEvent {
            op_id: op_id.clone(),
            event,
        }
        .emit(&app);
    };
    let update = app
        .updater()
        .map_err(update_error)?
        .check()
        .await
        .map_err(update_error)?
        .ok_or_else(|| update_error("no newer version"))?;
    emit(OpEventKind::Start {
        label: format!("update to {}", update.version),
    });
    let mut received = 0u64;
    let result = update
        .download_and_install(
            |chunk, total| {
                received += chunk as u64;
                emit(OpEventKind::Progress {
                    phase: "download".into(),
                    percent: total.map(|t| (received * 100 / t.max(1)).min(100) as u8),
                    line: String::new(),
                });
            },
            || {},
        )
        .await;
    match result {
        Ok(()) => {
            emit(OpEventKind::Done);
            app.restart()
        }
        Err(e) => {
            emit(OpEventKind::Error {
                code: "update_failed".into(),
                message: e.to_string(),
            });
            Err(update_error(e))
        }
    }
}
