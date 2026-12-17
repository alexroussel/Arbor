//! Pure Git logic for Arbor.
//!
//! This crate never depends on Tauri. Reads go through `gix`; every write or network
//! operation goes through [`git_exec`], which drives the system `git` binary.

pub mod agents;
pub mod ai;
pub mod ai_text;
pub mod branch;
pub mod commit;
pub mod compose;
pub mod conflict;
pub mod diagnose;
pub mod diff;
pub mod error;
pub mod flow;
pub mod git_exec;
pub mod graph;
pub mod history;
pub mod hooks;
pub mod hosting;
pub mod ignore;
pub mod inbox;
pub mod issues;
pub mod journal;
pub mod lfs;
pub mod merge;
pub mod onboarding;
pub mod patch;
pub mod pulls;
pub mod recovery;
pub mod remote;
pub mod repo;
pub mod search;
pub mod signing;
pub mod status;
pub mod store;
pub mod team;
pub mod terminal;
pub mod tools;
pub mod watch;
pub mod workspace;
pub mod worktree;

pub use error::{Error, Result};

/// Product name. Change it here (and in `apps/desktop/src/app/brand.ts`) to rename the app.
pub const APP_NAME: &str = "Arbor";
