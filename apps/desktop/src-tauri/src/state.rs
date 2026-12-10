use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use arbor_core::git_exec::{CancelToken, Git};
use arbor_core::graph::Graph;
use arbor_core::journal::Journal;
use arbor_core::store::Store;

/// Undo / redo journals per repository path (shared with blocking tasks).
pub type Journals = Arc<Mutex<HashMap<PathBuf, Journal>>>;

pub struct AppState {
    pub git: Git,
    pub store: Mutex<Store>,
    /// Running cancellable operations, keyed by the frontend-provided op id.
    pub ops: Mutex<HashMap<String, CancelToken>>,
    /// Last laid-out graph per repository path; rows are served from it by range.
    pub graphs: Mutex<HashMap<PathBuf, Arc<Graph>>>,
    pub journals: Journals,
    /// Repositories for which a background commit-graph write was already attempted.
    pub commit_graph_tried: Mutex<HashSet<PathBuf>>,
    /// Paths passed on the command line, consumed by the frontend at startup.
    pub startup_paths: Mutex<Vec<PathBuf>>,
    /// File watchers of open repositories, with how many views use each.
    pub watchers: Mutex<HashMap<PathBuf, (usize, arbor_core::watch::RepoWatcher)>>,
    /// Integrated terminals, by id.
    pub terminals: Mutex<HashMap<u32, arbor_core::terminal::Terminal>>,
    pub next_terminal: std::sync::atomic::AtomicU32,
    /// One write operation at a time per repository.
    write_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl AppState {
    pub fn new(config_dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let store = Store::open(&config_dir.join("arbor.db"))?;
        let git = Git::default();
        // A profile chosen in an earlier session keeps its identity.
        if let Ok(Some(profile)) = store.active_profile() {
            git.set_config_overrides(profile.config_overrides());
        }
        Ok(Self {
            git,
            store: Mutex::new(store),
            ops: Mutex::new(HashMap::new()),
            graphs: Mutex::new(HashMap::new()),
            write_locks: Mutex::new(HashMap::new()),
            watchers: Mutex::new(HashMap::new()),
            terminals: Mutex::new(HashMap::new()),
            next_terminal: std::sync::atomic::AtomicU32::new(1),
            journals: Arc::new(Mutex::new(HashMap::new())),
            commit_graph_tried: Mutex::new(HashSet::new()),
            startup_paths: Mutex::new(
                std::env::args_os()
                    .skip(1)
                    .filter(|a| !a.to_string_lossy().starts_with('-'))
                    .map(PathBuf::from)
                    .collect(),
            ),
        })
    }

    /// Lock serializing write operations on `repo`.
    pub fn write_lock(&self, repo: &Path) -> Arc<Mutex<()>> {
        self.write_locks
            .lock()
            .expect("write locks poisoned")
            .entry(repo.to_path_buf())
            .or_default()
            .clone()
    }
}
