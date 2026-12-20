//! Portable version: on its first start it can take over the database, documents and keys of a copy installed on this
//! PC. The installed copy is only read: its database through a read-only connection and the SQLite backup API (a
//! consistent snapshot, the WAL included, even while the installed app is running), its documents file by file, its
//! keys from the given store. Key values only travel from store to store; reports name keys, never their values.

use crate::error::{CoreError, Result};
use crate::secrets::{SecretStore, SECRET_DEFS};
use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

pub const DB_FILE: &str = "gotham.db";
pub const DOCUMENTS_DIR: &str = "documents";
/// Key file of the portable version inside its data folder.
pub const SECRETS_FILE: &str = "secrets.json";
/// Name of the database copy until it is complete.
const DB_PARTIAL: &str = "gotham.db.import";
/// How long the copy waits while the installed app holds a lock on its database.
const BUSY_LIMIT: Duration = Duration::from_secs(60);

/// What an installed copy offers. Counts and key names only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    /// Size of the database file in bytes (without its WAL), if there is one.
    pub database: Option<u64>,
    pub documents: usize,
    /// Names of the keys present in the installed copy's store.
    pub secrets: Vec<String>,
}

impl Offer {
    pub fn is_empty(&self) -> bool {
        self.database.is_none() && self.secrets.is_empty()
    }
}

/// What was taken over. `problems` lists what could not be copied (single documents or keys).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportReport {
    pub database: bool,
    pub documents: usize,
    pub secrets: usize,
    pub problems: Vec<String>,
}

/// Names of the keys a user stores (tokens the core fetches itself are not stored).
fn stored_names() -> impl Iterator<Item = &'static str> {
    SECRET_DEFS.iter().filter(|d| !d.is_token()).map(|d| d.name.as_str())
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => std::path::absolute(a).ok() == std::path::absolute(b).ok(),
    }
}

fn count_files(dir: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => count_files(&e.path()),
            Ok(t) if t.is_file() => 1,
            _ => 0,
        })
        .sum()
}

/// What could be taken over from `installed` into the portable data folder `target`. `None` when `target` already has
/// a database (not the first start), when both are the same folder, or when the installed copy has neither a
/// database nor keys. Reading the keys only checks their presence; the values are dropped at once.
pub fn offer(target: &Path, installed: &Path, keys: &dyn SecretStore) -> Option<Offer> {
    if target.join(DB_FILE).exists() || same_dir(target, installed) {
        return None;
    }
    let database = std::fs::metadata(installed.join(DB_FILE)).ok().filter(|m| m.is_file()).map(|m| m.len());
    let secrets: Vec<String> =
        stored_names().filter(|name| matches!(keys.get(name), Ok(Some(v)) if !v.is_empty())).map(String::from).collect();
    let documents = if database.is_some() { count_files(&installed.join(DOCUMENTS_DIR)) } else { 0 };
    let offer = Offer { database, documents, secrets };
    (!offer.is_empty()).then_some(offer)
}

fn sidecar(db: &Path, suffix: &str) -> PathBuf {
    PathBuf::from(format!("{}{suffix}", db.display()))
}

fn remove_partial(path: &Path) {
    for suffix in ["", "-journal", "-wal", "-shm"] {
        let _ = std::fs::remove_file(sidecar(path, suffix));
    }
}

/// Size and last write time: if both are unchanged, nobody wrote to the file in between.
fn stamp(path: &Path) -> Result<(u64, std::time::SystemTime)> {
    let m = std::fs::metadata(path)?;
    Ok((m.len(), m.modified()?))
}

/// Byte copy into a new file. Unlike `std::fs::copy` (CopyFileEx) it does not take over file attributes, so an
/// EFS-encrypted source does not become an EFS-encrypted file on the stick that only this PC could open.
fn copy_plain(from: &Path, to: &Path) -> std::io::Result<u64> {
    let mut src = std::fs::File::open(from)?;
    let mut dst = std::fs::OpenOptions::new().write(true).create_new(true).open(to)?;
    let n = std::io::copy(&mut src, &mut dst)?;
    dst.sync_all()?;
    Ok(n)
}

fn check_copy(db: &Connection) -> Result<()> {
    let check: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if check != "ok" {
        return Err(CoreError::db(format!("the copied database failed its check: {check}")));
    }
    Ok(())
}

/// A cleanly closed WAL database (no `-wal` file) is complete in its main file. Copying the bytes avoids opening it
/// with SQLite, which would leave `-wal` and `-shm` next to it. Kept only if nobody wrote to the source meanwhile
/// and the copy passes the check.
fn copy_closed(source: &Path, partial: &Path) -> Result<bool> {
    let before = stamp(source)?;
    copy_plain(source, partial)?;
    let unchanged = stamp(source)? == before && !sidecar(source, "-wal").exists();
    let usable = unchanged && Connection::open(partial).map_err(CoreError::from).and_then(|c| check_copy(&c)).is_ok();
    if !usable {
        remove_partial(partial);
    }
    Ok(usable)
}

/// Backup API over a read-only connection: a consistent snapshot including the WAL while the installed app runs.
fn copy_open(source: &Path, partial: &Path) -> Result<()> {
    let src = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    src.busy_timeout(Duration::from_secs(10))?;
    let mut dst = Connection::open(partial)?;
    {
        let backup = Backup::new(&src, &mut dst)?;
        let deadline = Instant::now() + BUSY_LIMIT;
        // All pages in one step: one read transaction, so writes of the running installed app cannot restart it.
        loop {
            match backup.step(-1)? {
                StepResult::Done => break,
                StepResult::More => {}
                _ if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(250)),
                _ => return Err(CoreError::new("busy", "the installed database stayed locked; close the installed app and try again")),
            }
        }
    }
    check_copy(&dst)?;
    dst.close().map_err(|(_, e)| CoreError::from(e))?;
    src.close().map_err(|(_, e)| CoreError::from(e))?;
    Ok(())
}

/// Copies the database `source` to `target`. The installed database is never written: it is either copied byte by
/// byte (closed) or read through a read-only connection (in use). The copy is complete or not there at all.
pub fn copy_database(source: &Path, target: &Path) -> Result<()> {
    if target.exists() {
        return Err(CoreError::conflict(format!("{} already exists", target.display())));
    }
    let partial = target.with_file_name(DB_PARTIAL);
    remove_partial(&partial);
    let copied = (|| -> Result<()> {
        let closed = !sidecar(source, "-wal").exists() && copy_closed(source, &partial)?;
        if !closed {
            copy_open(source, &partial)?;
        }
        std::fs::rename(&partial, target)?;
        Ok(())
    })();
    if copied.is_err() {
        remove_partial(&partial);
    }
    copied
}

/// Copies files that `to` does not have yet; problems are collected, the rest goes on.
fn copy_tree(from: &Path, to: &Path, copied: &mut usize, problems: &mut Vec<String>) {
    let entries = match std::fs::read_dir(from) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => return problems.push(format!("{}: {e}", from.display())),
    };
    if let Err(e) = std::fs::create_dir_all(to) {
        return problems.push(format!("{}: {e}", to.display()));
    }
    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                problems.push(format!("{}: {e}", from.display()));
                continue;
            }
        };
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        match entry.file_type() {
            Ok(t) if t.is_dir() => copy_tree(&src, &dst, copied, problems),
            Ok(t) if t.is_file() => {
                if dst.exists() {
                    continue;
                }
                match copy_plain(&src, &dst) {
                    Ok(_) => *copied += 1,
                    Err(e) => {
                        let _ = std::fs::remove_file(&dst);
                        problems.push(format!("{}: {e}", src.display()));
                    }
                }
            }
            // links and other special entries are not part of the data
            _ => {}
        }
    }
}

/// Copies the keys `from` has into `to`; keys `to` already has stay as they are. Returns how many were copied.
pub fn copy_secrets(from: &dyn SecretStore, to: &dyn SecretStore, problems: &mut Vec<String>) -> usize {
    let mut copied = 0;
    for name in stored_names() {
        let value = match from.get(name) {
            Ok(Some(v)) if !v.is_empty() => v,
            Ok(_) => continue,
            Err(e) => {
                problems.push(format!("key {name}: {}", e.message));
                continue;
            }
        };
        match to.get(name) {
            Ok(Some(_)) => continue,
            Ok(None) => {}
            Err(e) => {
                problems.push(format!("key {name}: {}", e.message));
                continue;
            }
        }
        match to.set(name, &value) {
            Ok(()) => copied += 1,
            Err(e) => problems.push(format!("key {name}: {}", e.message)),
        }
    }
    copied
}

/// Takes over database, documents and keys of the installed copy in `installed` into `target`. The database comes
/// first: if it cannot be copied, nothing else is and the error is returned (`target` stays without a database, so
/// the next start asks again). Problems with single documents or keys end up in the report.
pub fn import(target: &Path, installed: &Path, from: &dyn SecretStore, to: &dyn SecretStore) -> Result<ImportReport> {
    std::fs::create_dir_all(target)?;
    let mut report = ImportReport::default();
    let source_db = installed.join(DB_FILE);
    if source_db.is_file() {
        copy_database(&source_db, &target.join(DB_FILE))?;
        report.database = true;
        copy_tree(&installed.join(DOCUMENTS_DIR), &target.join(DOCUMENTS_DIR), &mut report.documents, &mut report.problems);
    }
    report.secrets = copy_secrets(from, to, &mut report.problems);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::{FileStore, MemoryStore};

    /// A small installed copy in WAL mode with a row that is still only in the WAL.
    fn installed_copy(dir: &Path) -> Connection {
        std::fs::create_dir_all(dir.join(DOCUMENTS_DIR).join("sub")).unwrap();
        std::fs::write(dir.join(DOCUMENTS_DIR).join("a.txt"), "alpha").unwrap();
        std::fs::write(dir.join(DOCUMENTS_DIR).join("sub").join("b.pdf"), "%PDF-1.4").unwrap();
        let c = Connection::open(dir.join(DB_FILE)).unwrap();
        c.execute_batch(
            "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
             CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT);
             INSERT INTO notes(body) VALUES ('first');",
        )
        .unwrap();
        c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO notes(body) VALUES ('only in the WAL');").unwrap();
        c
    }

    /// Files with size and time. `-shm` is left out: it is SQLite's shared lock index, which every reader of a WAL
    /// database writes to, even a read-only one; it holds no data.
    fn snapshot(dir: &Path) -> Vec<(String, u64, std::time::SystemTime)> {
        let mut out = vec![];
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let m = e.metadata().unwrap();
            if m.is_file() && !e.file_name().to_string_lossy().ends_with("-shm") {
                out.push((e.file_name().to_string_lossy().into_owned(), m.len(), m.modified().unwrap()));
            }
        }
        out.sort();
        out
    }

    #[test]
    fn offer_only_on_first_start_and_with_something_to_take() {
        let tmp = tempfile::tempdir().unwrap();
        let (installed, target) = (tmp.path().join("installed"), tmp.path().join("portable").join("data"));
        std::fs::create_dir_all(&installed).unwrap();
        let keys = MemoryStore::default();
        assert_eq!(offer(&target, &installed, &keys), None, "nothing installed");
        keys.set("windy", "installed-windy-key").unwrap();
        keys.set("not-a-known-name", "ignored").unwrap();
        let o = offer(&target, &installed, &keys).expect("keys alone are worth asking");
        assert_eq!((o.database, o.documents, o.secrets.clone()), (None, 0, vec!["windy".to_string()]));
        let _db = installed_copy(&installed);
        let o = offer(&target, &installed, &keys).unwrap();
        assert!(o.database.is_some_and(|n| n > 0));
        assert_eq!(o.documents, 2);
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join(DB_FILE), b"").unwrap();
        assert_eq!(offer(&target, &installed, &keys), None, "not the first start");
        assert_eq!(offer(&installed, &installed, &keys), None, "same folder");
    }

    #[test]
    fn import_copies_everything_and_leaves_the_installed_copy_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let (installed, target) = (tmp.path().join("installed"), tmp.path().join("data"));
        // The installed app keeps its connection open, as if it were running.
        let running = installed_copy(&installed);
        let before = snapshot(&installed);
        let keychain = MemoryStore::default();
        keychain.set("windy", "installed-windy-key").unwrap();
        keychain.set("geoapify", "installed-geoapify-key").unwrap();
        let file = FileStore::new(target.join(SECRETS_FILE));
        file.set("geoapify", "already-on-the-stick").unwrap();

        let report = import(&target, &installed, &keychain, &file).unwrap();
        assert_eq!(report, ImportReport { database: true, documents: 2, secrets: 1, problems: vec![] });

        let copy = Connection::open(target.join(DB_FILE)).unwrap();
        let bodies: Vec<String> =
            copy.prepare("SELECT body FROM notes ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(bodies, ["first", "only in the WAL"], "the snapshot includes the WAL");
        let mode: String = copy.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
        assert_eq!(mode, "wal");
        assert_eq!(std::fs::read_to_string(target.join(DOCUMENTS_DIR).join("sub").join("b.pdf")).unwrap(), "%PDF-1.4");
        assert!(!target.join(DB_PARTIAL).exists());

        let stick = FileStore::new(target.join(SECRETS_FILE));
        assert_eq!(stick.get("windy").unwrap().as_deref(), Some("installed-windy-key"));
        assert_eq!(stick.get("geoapify").unwrap().as_deref(), Some("already-on-the-stick"), "keys on the stick win");
        assert_eq!(keychain.get("windy").unwrap().as_deref(), Some("installed-windy-key"), "the source keeps its keys");

        // The installed database, its WAL and its documents are unchanged and still usable.
        assert_eq!(snapshot(&installed), before);
        running.execute("INSERT INTO notes(body) VALUES ('after the import')", []).unwrap();
        assert_eq!(std::fs::read_to_string(installed.join(DOCUMENTS_DIR).join("a.txt")).unwrap(), "alpha");
    }

    #[test]
    fn import_from_a_closed_installed_copy_changes_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let (installed, target) = (tmp.path().join("installed"), tmp.path().join("data"));
        drop(installed_copy(&installed));
        let names = |d: &Path| {
            let mut v: Vec<String> = std::fs::read_dir(d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
            v.sort();
            v
        };
        assert_eq!(names(&installed), ["documents", "gotham.db"], "closed cleanly: no WAL left");
        let before = snapshot(&installed);
        let report = import(&target, &installed, &MemoryStore::default(), &FileStore::new(target.join(SECRETS_FILE))).unwrap();
        assert!(report.database);
        assert_eq!(names(&installed), ["documents", "gotham.db"], "no files left next to the installed database");
        assert_eq!(snapshot(&installed), before);
    }

    #[test]
    fn failed_database_copy_leaves_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let (installed, target) = (tmp.path().join("installed"), tmp.path().join("data"));
        std::fs::create_dir_all(&installed).unwrap();
        std::fs::write(installed.join(DB_FILE), b"this is not a database, just text that is long enough").unwrap();
        let keychain = MemoryStore::default();
        keychain.set("windy", "installed-windy-key").unwrap();
        let file = FileStore::new(target.join(SECRETS_FILE));
        assert!(import(&target, &installed, &keychain, &file).is_err());
        let left: Vec<_> = std::fs::read_dir(&target).unwrap().flatten().map(|e| e.file_name()).collect();
        assert!(left.is_empty(), "no partial copy, no documents, no keys: {left:?}");
        assert!(offer(&target, &installed, &keychain).is_some(), "the next start asks again");
    }

    /// The portable core keeps its keys in the file, reports the mode and refuses EFS.
    #[tokio::test]
    async fn portable_core_uses_the_key_file_and_refuses_efs() {
        use serde_json::json;
        let tmp = tempfile::tempdir().unwrap();
        let mut opts = crate::CoreOptions::new(tmp.path());
        opts.secrets = Some(std::sync::Arc::new(FileStore::new(tmp.path().join(SECRETS_FILE))));
        opts.portable = true;
        let core = crate::Core::open_with(opts).unwrap();
        core.dispatch("secrets.set", json!({ "name": "windy", "value": "portable-windy-key-123" })).await.unwrap();
        assert_eq!(FileStore::new(tmp.path().join(SECRETS_FILE)).get("windy").unwrap().as_deref(), Some("portable-windy-key-123"));
        let status = core.dispatch("secrets.status", json!({})).await.unwrap();
        let windy = status.as_array().unwrap().iter().find(|s| s["name"] == "windy").unwrap();
        assert_eq!(windy["present"], true);
        assert!(!status.to_string().contains("portable-windy-key-123"), "status never carries values");
        assert_eq!(core.dispatch("system.info", json!({})).await.unwrap()["portable"], true);
        let err = core.dispatch("maintenance.encrypt_at_rest", json!({ "enable": true })).await.unwrap_err();
        assert_eq!(err.code, "unsupported");
        core.dispatch("secrets.delete", json!({ "name": "windy" })).await.unwrap();
        assert_eq!(FileStore::new(tmp.path().join(SECRETS_FILE)).get("windy").unwrap(), None);
    }

    #[test]
    fn key_problems_are_reported_without_values() {
        struct Broken;
        impl SecretStore for Broken {
            fn get(&self, _: &str) -> Result<Option<String>> {
                Err(CoreError::io("credential store: unavailable"))
            }
            fn set(&self, _: &str, _: &str) -> Result<()> {
                Err(CoreError::io("credential store: unavailable"))
            }
            fn delete(&self, _: &str) -> Result<()> {
                Ok(())
            }
        }
        let from = MemoryStore::default();
        from.set("windy", "secret-value-windy").unwrap();
        let mut problems = vec![];
        assert_eq!(copy_secrets(&from, &Broken, &mut problems), 0);
        assert_eq!(problems, ["key windy: credential store: unavailable"]);
        let mut problems = vec![];
        assert_eq!(copy_secrets(&Broken, &MemoryStore::default(), &mut problems), 0);
        assert!(!problems.is_empty() && problems.iter().all(|p| !p.contains("secret-value")));
    }
}
