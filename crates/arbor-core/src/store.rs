//! Local persistence (SQLite): recent repositories and settings documents (open tabs,
//! per-repository UI state, preferences).

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::{Error, Result};

const MIGRATIONS: &[&str] = &[
    // v1
    "CREATE TABLE recent_repos (
        path        TEXT PRIMARY KEY NOT NULL,
        name        TEXT NOT NULL,
        last_opened INTEGER NOT NULL,
        pinned      INTEGER NOT NULL DEFAULT 0
    );",
    // v2: small JSON documents (open tabs, per-repository UI state, preferences).
    "CREATE TABLE settings (
        key   TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
    );",
    // v3: project folders group repositories in the repository manager. Repositories found
    // by a folder scan but never opened have `last_opened = 0`.
    "ALTER TABLE recent_repos ADD COLUMN folder TEXT;",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RecentRepo {
    pub path: PathBuf,
    pub name: String,
    /// Unix time in milliseconds.
    pub last_opened: i64,
    pub pinned: bool,
    /// `false` when the folder no longer exists on disk.
    pub exists: bool,
    /// Project folder in the repository manager, if any.
    pub folder: Option<String>,
}

fn recent_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<RecentRepo> {
    let path: String = r.get(0)?;
    Ok(RecentRepo {
        exists: Path::new(&path).exists(),
        path: PathBuf::from(path),
        name: r.get(1)?,
        last_opened: r.get(2)?,
        pinned: r.get::<_, i64>(3)? != 0,
        folder: r.get(4)?,
    })
}

pub struct Store {
    conn: Connection,
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Error::Storage(e.to_string())
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

impl Store {
    /// Opens (or creates) the database file and applies pending migrations.
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
            conn.execute_batch(sql)?;
            conn.pragma_update(None, "user_version", (i + 1) as i64)?;
        }
        Ok(Self { conn })
    }

    /// Stores a setting (a JSON document, opaque to the store).
    pub fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Inserts or refreshes a recent repository entry.
    pub fn touch_recent(&self, path: &Path, name: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO recent_repos (path, name, last_opened) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET name = excluded.name, last_opened = excluded.last_opened",
            params![path.to_string_lossy(), name, now_ms()],
        )?;
        Ok(())
    }

    /// Pinned first, then most recently opened.
    pub fn list_recent(&self, limit: usize) -> Result<Vec<RecentRepo>> {
        let mut stmt = self.conn.prepare(
            "SELECT path, name, last_opened, pinned, folder FROM recent_repos
             ORDER BY pinned DESC, last_opened DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], recent_from_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Records a repository without marking it as opened (e.g. found by a folder scan).
    /// Returns `false` when it was already known.
    pub fn add_known(&self, path: &Path, name: &str, folder: Option<&str>) -> Result<bool> {
        let n = self.conn.execute(
            "INSERT INTO recent_repos (path, name, last_opened, folder) VALUES (?1, ?2, 0, ?3)
             ON CONFLICT(path) DO NOTHING",
            params![path.to_string_lossy(), name, folder],
        )?;
        Ok(n > 0)
    }

    /// Moves a repository into a project folder (`None` takes it out).
    pub fn set_folder(&self, path: &Path, folder: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE recent_repos SET folder = ?2 WHERE path = ?1",
            params![path.to_string_lossy(), folder],
        )?;
        Ok(())
    }

    /// Renames a project folder, or dissolves it when `to` is `None`.
    pub fn rename_folder(&self, from: &str, to: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE recent_repos SET folder = ?2 WHERE folder = ?1",
            params![from, to],
        )?;
        Ok(())
    }

    pub fn remove_recent(&self, path: &Path) -> Result<bool> {
        let n = self.conn.execute(
            "DELETE FROM recent_repos WHERE path = ?1",
            params![path.to_string_lossy()],
        )?;
        Ok(n > 0)
    }

    pub fn set_pinned(&self, path: &Path, pinned: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE recent_repos SET pinned = ?2 WHERE path = ?1",
            params![path.to_string_lossy(), pinned as i64],
        )?;
        Ok(())
    }

    pub fn get_recent(&self, path: &Path) -> Result<Option<RecentRepo>> {
        Ok(self
            .conn
            .query_row(
                "SELECT path, name, last_opened, pinned, folder FROM recent_repos WHERE path = ?1",
                params![path.to_string_lossy()],
                recent_from_row,
            )
            .optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_survive_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("arbor.db");
        {
            let store = Store::open(&db).unwrap();
            assert_eq!(store.get_setting("tabs").unwrap(), None);
            store.set_setting("tabs", r#"{"a":1}"#).unwrap();
            store.set_setting("tabs", r#"{"a":2}"#).unwrap();
        }
        let store = Store::open(&db).unwrap();
        assert_eq!(
            store.get_setting("tabs").unwrap().as_deref(),
            Some(r#"{"a":2}"#)
        );
    }

    #[test]
    fn recent_roundtrip() {
        let store = Store::open_in_memory().unwrap();
        store.touch_recent(Path::new("/a"), "a").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(3));
        store.touch_recent(Path::new("/b"), "b").unwrap();
        let list = store.list_recent(10).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "b");

        // Re-opening updates rather than duplicates.
        std::thread::sleep(std::time::Duration::from_millis(3));
        store.touch_recent(Path::new("/a"), "a").unwrap();
        let list = store.list_recent(10).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].name, "a");

        // Pinned entries come first.
        store.set_pinned(Path::new("/b"), true).unwrap();
        assert_eq!(store.list_recent(10).unwrap()[0].name, "b");

        assert!(store.remove_recent(Path::new("/a")).unwrap());
        assert_eq!(store.list_recent(10).unwrap().len(), 1);
        assert!(store.get_recent(Path::new("/a")).unwrap().is_none());
    }

    #[test]
    fn project_folders_and_scanned_repositories() {
        let store = Store::open_in_memory().unwrap();
        store.touch_recent(Path::new("/a"), "a").unwrap();
        // A scanned repository is listed, never opened, and not duplicated.
        assert!(store.add_known(Path::new("/b"), "b", Some("work")).unwrap());
        assert!(!store.add_known(Path::new("/a"), "a", None).unwrap());
        let b = store.get_recent(Path::new("/b")).unwrap().unwrap();
        assert_eq!((b.last_opened, b.folder.as_deref()), (0, Some("work")));
        assert_eq!(
            store.list_recent(10).unwrap()[0].name,
            "a",
            "opened ones first"
        );

        store.set_folder(Path::new("/a"), Some("work")).unwrap();
        store.rename_folder("work", Some("job")).unwrap();
        let folders: Vec<_> = store
            .list_recent(10)
            .unwrap()
            .into_iter()
            .map(|r| r.folder)
            .collect();
        assert_eq!(folders, [Some("job".to_string()), Some("job".to_string())]);
        store.rename_folder("job", None).unwrap();
        assert!(store
            .list_recent(10)
            .unwrap()
            .iter()
            .all(|r| r.folder.is_none()));
    }

    #[test]
    fn migrations_are_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("arbor.db");
        Store::open(&db)
            .unwrap()
            .touch_recent(Path::new("/x"), "x")
            .unwrap();
        let again = Store::open(&db).unwrap();
        assert_eq!(again.list_recent(5).unwrap().len(), 1);
    }
}
