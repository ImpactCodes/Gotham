//! SQLite access: one writer connection plus a small reader pool, versioned migrations, and an
//! exclusive "closed" mode used by restore and encryption-at-rest to swap files without restarting.

use crate::error::{CoreError, Result};
use parking_lot::{Mutex, RwLock};
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

pub const MIGRATIONS: &[&str] = &[
    include_str!("../migrations/001_init.sql"),
    include_str!("../migrations/002_findings.sql"),
    include_str!("../migrations/003_event_end.sql"),
    include_str!("../migrations/004_source_choice.sql"),
];
pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;
const READERS: usize = 4;

struct Pool {
    writer: Mutex<Connection>,
    readers: Vec<Mutex<Connection>>,
    next: AtomicUsize,
}

pub struct Db {
    path: PathBuf,
    pool: RwLock<Option<Pool>>,
}

fn configure(conn: &Connection, read_only: bool) -> Result<()> {
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;
         PRAGMA cache_size=-32000; PRAGMA recursive_triggers=OFF;",
    )?;
    if read_only {
        conn.execute_batch("PRAGMA query_only=ON;")?;
    }
    conn.set_prepared_statement_cache_capacity(64);
    register_functions(conn)?;
    Ok(())
}

/// SQL functions of the core. `fold(text)`: lower case without diacritics, ß as ss (see `util::fold`);
/// SQLite's own lower() and LIKE only know ASCII.
fn register_functions(conn: &Connection) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    conn.create_scalar_function("fold", 1, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |ctx| {
        Ok(match ctx.get_raw(0) {
            rusqlite::types::ValueRef::Null => None,
            rusqlite::types::ValueRef::Text(t) => Some(crate::util::fold(&String::from_utf8_lossy(t))),
            other => Some(crate::util::fold(&match other {
                rusqlite::types::ValueRef::Integer(i) => i.to_string(),
                rusqlite::types::ValueRef::Real(f) => f.to_string(),
                _ => String::new(),
            })),
        })
    })?;
    Ok(())
}

/// Work a migration cannot do in SQL. Runs inside the migration's transaction.
fn after_migration(conn: &Connection, version: i64) -> Result<()> {
    if version == 2 {
        // search_docs was emptied: AI text gets its own column, long documents their mark
        let schema = crate::schema::Schema::load(conn)?;
        crate::index::rebuild(conn, &schema)?;
    }
    Ok(())
}

pub fn open_conn(path: &Path, read_only: bool) -> Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
        | OpenFlags::SQLITE_OPEN_CREATE
        | OpenFlags::SQLITE_OPEN_NO_MUTEX
        | OpenFlags::SQLITE_OPEN_URI;
    let conn = Connection::open_with_flags(path, flags)?;
    configure(&conn, read_only)?;
    Ok(conn)
}

pub fn user_version(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}

/// Bytes of the database header that differ between a database and its copy although the content is the same:
/// change counter, schema cookie (the backup raises it on purpose), and the SQLite version that wrote last.
const VOLATILE_HEADER: &[std::ops::Range<usize>] = &[24..28, 40..44, 92..100];

/// Same content, byte for byte, apart from `VOLATILE_HEADER`.
fn same_database(a: &Path, b: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    if std::fs::metadata(a)?.len() != std::fs::metadata(b)?.len() {
        return Ok(false);
    }
    let (mut fa, mut fb) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    let (mut ba, mut bb) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    let mut first = true;
    loop {
        // files of equal length: both fill their buffers alike
        let (na, nb) = (read_full(&mut fa, &mut ba)?, read_full(&mut fb, &mut bb)?);
        if na != nb {
            return Ok(false);
        }
        if na == 0 {
            return Ok(true);
        }
        if first {
            for range in VOLATILE_HEADER.iter().filter(|r| r.end <= na) {
                ba[range.clone()].fill(0);
                bb[range.clone()].fill(0);
            }
            first = false;
        }
        if ba[..na] != bb[..nb] {
            return Ok(false);
        }
    }

    fn read_full(f: &mut std::fs::File, buf: &mut [u8]) -> std::io::Result<usize> {
        let mut n = 0;
        while n < buf.len() {
            match f.read(&mut buf[n..])? {
                0 => break,
                k => n += k,
            }
        }
        Ok(n)
    }
}

/// Is there already a copy of exactly this database from an earlier attempt to migrate it (N13)? A migration
/// that fails rolls back and leaves the database as it was; without this every start would add a full copy
/// until the disk is full. Any doubt means "no", and a new copy is made.
fn has_current_backup(conn: &Connection, path: &Path, dir: &Path, version: i64) -> bool {
    // everything into the main file, so that it is the whole database
    let checkpointed = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get::<_, i64>(0)).is_ok_and(|busy| busy == 0);
    let wal = path.with_file_name(format!("{}-wal", path.file_name().and_then(|n| n.to_str()).unwrap_or("")));
    if !checkpointed || std::fs::metadata(&wal).is_ok_and(|m| m.len() > 0) {
        return false;
    }
    let prefix = format!("pre-migrate-v{version}-");
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    let mut copies: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(&prefix) && n.ends_with(".db")))
        .collect();
    copies.sort();
    // the newest one is the candidate: names carry the time of the copy
    copies.last().is_some_and(|copy| same_database(path, copy).unwrap_or(false))
}

/// Apply pending migrations. An existing database is copied to `<dir>/backups/pre-migrate-…` first,
/// unless the copy made before an earlier, failed attempt still is the database.
pub fn migrate(path: &Path) -> Result<()> {
    let mut conn = open_conn(path, false)?;
    let v = user_version(&conn)?;
    if v > SCHEMA_VERSION {
        return Err(CoreError::unsupported(format!(
            "database schema version {v} is newer than this app supports ({SCHEMA_VERSION})"
        )));
    }
    if v == SCHEMA_VERSION {
        return Ok(());
    }
    if v > 0 {
        let dir = path.parent().unwrap_or(Path::new(".")).join("backups");
        std::fs::create_dir_all(&dir)?;
        if !has_current_backup(&conn, path, &dir, v) {
            let ts = chrono::Utc::now().format("%Y%m%d-%H%M%S");
            let dst = dir.join(format!("pre-migrate-v{v}-{ts}.db"));
            conn.backup(rusqlite::MAIN_DB, &dst, None::<fn(rusqlite::backup::Progress)>)?;
        }
    }
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let target = i as i64 + 1;
        if target <= v {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql).map_err(|e| CoreError::db(format!("migration {target} failed: {e}")))?;
        after_migration(&tx, target).map_err(|e| CoreError::db(format!("migration {target} failed: {}", e.message)))?;
        tx.pragma_update(None, "user_version", target)?;
        tx.commit()?;
    }
    Ok(())
}

impl Db {
    pub fn open(path: &Path) -> Result<Db> {
        let db = Db { path: path.to_path_buf(), pool: RwLock::new(None) };
        db.reopen()?;
        Ok(db)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn build_pool(&self) -> Result<Pool> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        migrate(&self.path)?;
        let writer = open_conn(&self.path, false)?;
        let mut readers = Vec::with_capacity(READERS);
        for _ in 0..READERS {
            readers.push(Mutex::new(open_conn(&self.path, true)?));
        }
        Ok(Pool { writer: Mutex::new(writer), readers, next: AtomicUsize::new(0) })
    }

    fn reopen(&self) -> Result<()> {
        let pool = self.build_pool()?;
        *self.pool.write() = Some(pool);
        Ok(())
    }

    /// Run `f` with a reader connection (blocking; call from a blocking thread).
    pub fn read<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let guard = self.pool.read();
        let pool = guard.as_ref().ok_or_else(|| CoreError::db("database is closed"))?;
        for r in &pool.readers {
            if let Some(c) = r.try_lock() {
                return f(&c);
            }
        }
        let i = pool.next.fetch_add(1, Ordering::Relaxed) % pool.readers.len();
        let c = pool.readers[i].lock();
        f(&c)
    }

    /// Run `f` with the single writer connection (blocking).
    pub fn write<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let guard = self.pool.read();
        let pool = guard.as_ref().ok_or_else(|| CoreError::db("database is closed"))?;
        let mut c = pool.writer.lock();
        f(&mut c)
    }

    /// Close every connection (after a WAL checkpoint), run `f` on the bare files, then reopen.
    /// Waits for in-flight operations; new ones wait until the pool is back.
    pub fn with_closed<T>(&self, f: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
        self.with_closed_or_undo(f, |_| Ok(()))
    }

    /// Like `with_closed`, for an `f` that puts another database in place (restore). If that database cannot be
    /// opened (a migration fails, the file is damaged), `undo` puts the previous files back and the previous database is
    /// opened again, so that the app does not stay without a database until it is restarted (review 11).
    pub fn with_closed_or_undo<T>(&self, f: impl FnOnce(&Path) -> Result<T>, undo: impl FnOnce(&Path) -> Result<()>) -> Result<T> {
        let mut guard = self.pool.write();
        if let Some(pool) = guard.as_ref() {
            let w = pool.writer.lock();
            let _ = w.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        *guard = None; // drops all connections
        let result = f(&self.path);
        match self.build_pool() {
            Ok(pool) => {
                *guard = Some(pool);
                result
            }
            Err(open_err) if result.is_ok() => {
                undo(&self.path).map_err(|e| CoreError::db(format!("{}; putting the previous database back failed: {}", open_err.message, e.message)))?;
                *guard = Some(self.build_pool()?);
                Err(CoreError::db(format!("{}; the previous database is open again", open_err.message)))
            }
            Err(open_err) => Err(open_err),
        }
    }
}
