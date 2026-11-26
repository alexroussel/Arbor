use std::collections::HashMap;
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
    /// One write operation at a time per repository.
    write_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl AppState {
    pub fn new(config_dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let store = Store::open(&config_dir.join("arbor.db"))?;
        Ok(Self {
            git: Git::default(),
            store: Mutex::new(store),
            ops: Mutex::new(HashMap::new()),
            graphs: Mutex::new(HashMap::new()),
            write_locks: Mutex::new(HashMap::new()),
            journals: Arc::new(Mutex::new(HashMap::new())),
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
