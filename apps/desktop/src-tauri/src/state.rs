use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use arbor_core::git_exec::{CancelToken, Git};
use arbor_core::store::Store;

pub struct AppState {
    pub git: Git,
    pub store: Mutex<Store>,
    /// Running cancellable operations, keyed by the frontend-provided op id.
    pub ops: Mutex<HashMap<String, CancelToken>>,
}

impl AppState {
    pub fn new(config_dir: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let store = Store::open(&config_dir.join("arbor.db"))?;
        Ok(Self {
            git: Git::default(),
            store: Mutex::new(store),
            ops: Mutex::new(HashMap::new()),
        })
    }
}
