//! Arbor desktop shell. Thin layer: IPC commands translate to `arbor_core` calls.

mod commands;
mod launch;
mod snap;
mod state;
mod update;

use tauri::Manager;
use tauri_specta::{collect_commands, collect_events, Builder};

pub use commands::{AiText, OpEvent, RepoChanged, TerminalExit, TerminalOutput};

/// Single source of truth for the IPC surface, shared by the app and the bindings export.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            commands::git_info,
            commands::global_identity,
            commands::set_global_identity,
            commands::remove_index_lock,
            commands::trust_directory,
            commands::open_demo_repository,
            commands::list_recent_repos,
            commands::remove_recent_repo,
            commands::set_recent_repo_pinned,
            commands::scan_for_repositories,
            commands::set_recent_repo_folder,
            commands::rename_project_folder,
            commands::open_repository,
            commands::init_repository,
            commands::clone_destination_free,
            commands::clone_repository,
            commands::cancel_operation,
            commands::pick_folder,
            commands::load_graph,
            commands::graph_rows,
            commands::working_status,
            commands::stage_paths,
            commands::stage_all,
            commands::unstage_paths,
            commands::unstage_all,
            commands::discard_paths,
            commands::create_commit,
            commands::commit_details,
            commands::range_files,
            commands::commit_stats,
            commands::list_authors,
            commands::list_worktrees,
            commands::agent_clis,
            commands::agent_sessions,
            commands::create_agent_session,
            commands::agent_launch,
            commands::remove_agent_session,
            commands::add_worktree,
            commands::remove_worktree,
            commands::list_submodules,
            commands::update_submodule,
            commands::add_submodule,
            commands::remove_submodule,
            commands::lfs_status,
            commands::lfs_install,
            commands::lfs_track,
            commands::lfs_pull,
            commands::flow_config,
            commands::flow_init,
            commands::flow_start,
            commands::flow_finish,
            commands::compare_files,
            commands::worktree_files,
            commands::branch_tracking,
            commands::file_diff,
            commands::file_images,
            commands::apply_lines,
            commands::save_worktree_file,
            commands::fetch_remote,
            commands::last_fetch,
            commands::external_tools,
            commands::open_in_tool,
            commands::open_diff_in_tool,
            commands::watch_repository,
            commands::unwatch_repository,
            commands::terminal_shells,
            commands::terminal_open,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_close,
            commands::pull,
            commands::push,
            commands::push_tag,
            commands::pull_branch,
            commands::hosting_providers,
            commands::hosting_token_url,
            commands::hosting_accounts,
            commands::hosting_sign_in_token,
            commands::hosting_device_start,
            commands::hosting_device_poll,
            commands::hosting_device_cancel,
            commands::hosting_sign_out,
            commands::hosting_repos,
            commands::hosting_add_ssh_key,
            commands::hosted_repo,
            commands::pull_requests,
            commands::create_pull_request,
            commands::fetch_pull_request,
            commands::pull_request_detail,
            commands::review_pull_request,
            commands::comment_pull_request,
            commands::merge_pull_request,
            commands::merged_pull_branches,
            commands::delete_remote_branch_at,
            commands::retarget_pull_request,
            commands::nearest_pull_base,
            commands::stale_stack_base,
            commands::restack_onto,
            commands::issue_tracker,
            commands::issues,
            commands::create_issue,
            commands::link_issue,
            commands::jira_projects,
            commands::set_jira_project,
            commands::inbox,
            commands::repo_summaries,
            commands::team_activity,
            commands::ai_host_scope,
            commands::ai_status,
            commands::ai_pull_model,
            commands::ai_latency,
            commands::ai_commit_message,
            commands::ai_write,
            commands::compose_changes,
            commands::ai_compose,
            commands::compose_commits,
            commands::ai_suggestions,
            commands::snap_overlay,
            commands::issue_links,
            commands::delete_remote_branch,
            commands::create_branch,
            commands::checkout,
            commands::delete_branch,
            commands::delete_branches,
            commands::rename_branch,
            commands::set_upstream,
            commands::reset_preview,
            commands::reset_branch,
            commands::save_patch,
            commands::apply_patch_file,
            commands::add_ignore,
            commands::ignore_preview,
            commands::commit_signature,
            commands::list_hooks,
            commands::list_profiles,
            commands::save_profile,
            commands::delete_profile,
            commands::set_active_profile,
            commands::signing_config,
            commands::set_signing_config,
            commands::signing_keys,
            commands::generate_ssh_key,
            commands::stash_push,
            commands::stash_apply,
            commands::stash_drop,
            commands::stash_rename,
            commands::list_restore_points,
            commands::restore_point_to_stash,
            commands::restore_point_branch,
            commands::restore_point_content,
            commands::delete_restore_point,
            commands::create_tag,
            commands::delete_tag,
            commands::list_remotes,
            commands::add_remote,
            commands::rename_remote,
            commands::set_remote_url,
            commands::remove_remote,
            commands::journal_state,
            commands::undo,
            commands::redo,
            commands::search_graph,
            commands::startup_repositories,
            commands::get_setting,
            commands::set_setting,
            commands::reopen_repositories,
            commands::merge_preview,
            commands::paused_operation,
            commands::merge_branch,
            commands::rebase_onto,
            commands::rebase_plan,
            commands::interactive_rebase,
            commands::file_history,
            commands::blame_file,
            commands::conflict_file,
            commands::resolve_conflict,
            commands::mark_conflict_resolved,
            commands::take_conflict_side,
            commands::open_conflict_in_tool,
            commands::cherry_pick,
            commands::cherry_pick_file,
            commands::revert_commit,
            commands::resume_operation,
            update::updates_available,
            update::check_for_update,
            update::install_update,
            launch::take_open_requests,
        ])
        .events(collect_events![
            OpEvent,
            RepoChanged,
            TerminalOutput,
            TerminalExit,
            AiText,
            launch::OpenRequested
        ])
}

/// Writes `apps/desktop/src/ipc/bindings.ts`.
pub fn export_bindings(builder: &Builder<tauri::Wry>) {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/ipc/bindings.ts");
    builder
        .export(
            specta_typescript::Typescript::default()
                .bigint(specta_typescript::BigIntExportBehavior::Number)
                .header("// @ts-nocheck\n/* eslint-disable */\n// Generated by tauri-specta. Do not edit."),
            path,
        )
        .expect("failed to export TypeScript bindings");
}

/// Process start, used to report startup time (first IPC call from the frontend).
pub(crate) static STARTED: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

pub fn run() {
    STARTED.get_or_init(std::time::Instant::now);
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,arbor=debug".into()),
        )
        .init();

    let builder = specta_builder();
    #[cfg(debug_assertions)]
    export_bindings(&builder);

    tauri::Builder::default()
        // First: a second launch (a folder from the file explorer, an `arbor://` link) hands
        // its arguments to the running app instead of opening another window.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            launch::push(app, launch::parse_args(&args, std::path::Path::new(&cwd)));
        }))
        .manage(launch::Pending::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            // Only builds given the update key carry the updater's configuration.
            if update::configured(app.handle()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let config_dir = app.path().app_config_dir()?;
            app.manage(state::AppState::new(&config_dir)?);
            let args: Vec<String> = std::env::args().collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            launch::push(app.handle(), launch::parse_args(&args, &cwd));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Arbor")
        .run(|_app, _event| {
            // macOS hands folders ("Open With") and `arbor://` links to the running app.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                launch::push(_app, urls.iter().filter_map(launch::from_url).collect());
            }
        });
}
