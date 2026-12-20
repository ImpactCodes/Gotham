//! Backups: consistent SQLite copy (backup API) + documents folder in one zip (`.gbak`), optionally
//! encrypted with Argon2id + XChaCha20-Poly1305 in 1 MiB chunks. Restore validates first (zip-slip,
//! integrity_check, schema version), makes a safety backup, swaps files and reopens the pool.

use crate::error::{CoreError, Result};
use crate::util::{now_ms, random_bytes, uuid};
use crate::Inner;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

const MAGIC: &[u8; 8] = b"GBAKENC1";
const CHUNK: usize = 1024 * 1024;
const HEADER_LEN: usize = 8 + 16 + 12 + 19 + 4;
const ARGON_M_KIB: u32 = 19 * 1024;
const ARGON_T: u32 = 2;
const ARGON_P: u32 = 1;

pub fn backups_dir(i: &Inner) -> PathBuf {
    i.data_dir.join("backups")
}

fn derive_key(pass: &str, salt: &[u8], m: u32, t: u32, p: u32) -> Result<[u8; 32]> {
    if m > 1024 * 1024 || t > 50 || p > 16 {
        return Err(CoreError::invalid("backup header has implausible key parameters"));
    }
    let params = argon2::Params::new(m, t, p, Some(32)).map_err(|e| CoreError::invalid(format!("argon2 params: {e}")))?;
    let a = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = [0u8; 32];
    a.hash_password_into(pass.as_bytes(), salt, &mut key).map_err(|e| CoreError::internal(format!("argon2: {e}")))?;
    Ok(key)
}

fn nonce(prefix: &[u8; 19], counter: u32, last: bool) -> XNonce {
    let mut n = [0u8; 24];
    n[..19].copy_from_slice(prefix);
    n[19..23].copy_from_slice(&counter.to_be_bytes());
    n[23] = last as u8;
    XNonce::from(n)
}

/// Read up to `buf.len()` bytes (fewer only at EOF).
fn read_full(r: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

/// Stream-encrypt `src` into `dst`.
pub fn encrypt_file(src: &Path, dst: &Path, pass: &str) -> Result<()> {
    let salt: [u8; 16] = random_bytes();
    let prefix: [u8; 19] = random_bytes();
    let key = derive_key(pass, &salt, ARGON_M_KIB, ARGON_T, ARGON_P)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key).map_err(|_| CoreError::internal("key length"))?;
    let mut header = Vec::with_capacity(HEADER_LEN);
    header.extend_from_slice(MAGIC);
    header.extend_from_slice(&salt);
    header.extend_from_slice(&ARGON_M_KIB.to_le_bytes());
    header.extend_from_slice(&ARGON_T.to_le_bytes());
    header.extend_from_slice(&ARGON_P.to_le_bytes());
    header.extend_from_slice(&prefix);
    header.extend_from_slice(&(CHUNK as u32).to_le_bytes());
    let mut r = BufReader::new(File::open(src)?);
    let mut w = BufWriter::new(File::create(dst)?);
    w.write_all(&header)?;
    let mut cur = vec![0u8; CHUNK];
    let mut next = vec![0u8; CHUNK];
    let mut n_cur = read_full(&mut r, &mut cur)?;
    let mut counter: u32 = 0;
    loop {
        let n_next = if n_cur == CHUNK { read_full(&mut r, &mut next)? } else { 0 };
        let last = n_next == 0;
        let ct = cipher
            .encrypt(&nonce(&prefix, counter, last), Payload { msg: &cur[..n_cur], aad: &header })
            .map_err(|_| CoreError::internal("encryption failed"))?;
        w.write_all(&ct)?;
        if last {
            break;
        }
        std::mem::swap(&mut cur, &mut next);
        n_cur = n_next;
        counter = counter.checked_add(1).ok_or_else(|| CoreError::invalid("backup too large"))?;
    }
    w.flush()?;
    w.get_ref().sync_all()?;
    Ok(())
}

pub fn is_encrypted_file(p: &Path) -> bool {
    let mut b = [0u8; 8];
    File::open(p).and_then(|mut f| f.read_exact(&mut b)).is_ok() && &b == MAGIC
}

/// Stream-decrypt; a wrong passphrase or tampering fails on the first chunk.
pub fn decrypt_file(src: &Path, dst: &Path, pass: &str) -> Result<()> {
    let mut r = BufReader::new(File::open(src)?);
    let mut header = [0u8; HEADER_LEN];
    r.read_exact(&mut header).map_err(|_| CoreError::invalid("backup file is truncated"))?;
    if &header[..8] != MAGIC {
        return Err(CoreError::invalid("not an encrypted backup"));
    }
    let salt = &header[8..24];
    let m = u32::from_le_bytes(header[24..28].try_into().unwrap());
    let t = u32::from_le_bytes(header[28..32].try_into().unwrap());
    let p = u32::from_le_bytes(header[32..36].try_into().unwrap());
    let prefix: [u8; 19] = header[36..55].try_into().unwrap();
    let chunk = u32::from_le_bytes(header[55..59].try_into().unwrap()) as usize;
    if chunk == 0 || chunk > 64 * 1024 * 1024 {
        return Err(CoreError::invalid("backup header is damaged"));
    }
    let key = derive_key(pass, salt, m, t, p)?;
    let cipher = XChaCha20Poly1305::new_from_slice(&key).map_err(|_| CoreError::internal("key length"))?;
    let mut w = BufWriter::new(File::create(dst)?);
    let block = chunk + 16;
    let mut cur = vec![0u8; block];
    let mut next = vec![0u8; block];
    let mut n_cur = read_full(&mut r, &mut cur)?;
    let mut counter: u32 = 0;
    let bad = || CoreError::invalid("wrong passphrase or damaged backup");
    loop {
        if n_cur < 16 {
            return Err(bad());
        }
        let n_next = if n_cur == block { read_full(&mut r, &mut next)? } else { 0 };
        let last = n_next == 0;
        let pt = cipher.decrypt(&nonce(&prefix, counter, last), Payload { msg: &cur[..n_cur], aad: &header }).map_err(|_| bad())?;
        w.write_all(&pt)?;
        if last {
            break;
        }
        std::mem::swap(&mut cur, &mut next);
        n_cur = n_next;
        counter = counter.checked_add(1).ok_or_else(bad)?;
    }
    w.flush()?;
    Ok(())
}

fn unique_name(dir: &Path) -> String {
    let base = format!("gotham-{}", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let mut name = format!("{base}.gbak");
    let mut n = 2;
    while dir.join(&name).exists() {
        name = format!("{base}-{n}.gbak");
        n += 1;
    }
    name
}

fn add_dir_to_zip<W: Write + std::io::Seek>(zw: &mut zip::ZipWriter<W>, dir: &Path, prefix: &str) -> Result<()> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Ok(()) };
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if p.is_file() && !name.starts_with('.') {
            zw.start_file(format!("{prefix}{name}"), opts)?;
            let mut f = File::open(&p)?;
            std::io::copy(&mut f, zw)?;
        }
    }
    Ok(())
}

fn entry(p: &Path) -> Value {
    let meta = std::fs::metadata(p).ok();
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    let created = name
        .strip_prefix("gotham-")
        .and_then(|s| s.get(..15))
        .and_then(|s| chrono::NaiveDateTime::parse_from_str(s, "%Y%m%d-%H%M%S").ok())
        .and_then(|d| d.and_local_timezone(chrono::Local).single())
        .map(|d| d.timestamp_millis())
        .or_else(|| meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64))
        .unwrap_or(0);
    json!({
        "fileName": name,
        "path": p.display().to_string(),
        "size": meta.map(|m| m.len()).unwrap_or(0),
        "createdAt": created,
        "encrypted": is_encrypted_file(p),
    })
}

pub fn create(i: &Inner, passphrase: Option<&str>, note: Option<&str>) -> Result<Value> {
    let pass = passphrase.filter(|p| !p.is_empty());
    if let Some(p) = pass
        && p.chars().count() < 8 {
            return Err(CoreError::invalid("passphrase must have at least 8 characters"));
        }
    let dir = backups_dir(i);
    std::fs::create_dir_all(&dir)?;
    let tmp = dir.join(format!(".tmp-{}", uuid()));
    std::fs::create_dir_all(&tmp)?;
    let result = (|| -> Result<Value> {
        let db_copy = tmp.join("gotham.db");
        i.db.write(|c| {
            c.backup(rusqlite::MAIN_DB, &db_copy, None::<fn(rusqlite::backup::Progress)>)?;
            Ok(())
        })?;
        let zip_path = tmp.join("archive.zip");
        {
            let mut zw = zip::ZipWriter::new(BufWriter::new(File::create(&zip_path)?));
            let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
            zw.start_file("manifest.json", opts)?;
            zw.write_all(
                serde_json::to_vec_pretty(&json!({
                    "format": "gotham-backup",
                    "version": 1,
                    "schemaVersion": crate::db::SCHEMA_VERSION,
                    "appVersion": env!("CARGO_PKG_VERSION"),
                    "createdAt": now_ms(),
                    "note": note,
                }))?
                .as_slice(),
            )?;
            zw.start_file("gotham.db", opts)?;
            std::io::copy(&mut File::open(&db_copy)?, &mut zw)?;
            add_dir_to_zip(&mut zw, &i.data_dir.join("documents"), "documents/")?;
            zw.finish()?.flush()?;
        }
        let name = unique_name(&dir);
        let final_path = dir.join(&name);
        match pass {
            Some(p) => encrypt_file(&zip_path, &final_path, p)?,
            None => std::fs::rename(&zip_path, &final_path)?,
        }
        Ok(entry(&final_path))
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    if let Ok(v) = &result {
        i.logs.log("info", "backup", &format!("backup created: {}", v["fileName"].as_str().unwrap_or("")));
    }
    result
}

pub fn list(i: &Inner) -> Result<Value> {
    let dir = backups_dir(i);
    let mut items: Vec<PathBuf> = match std::fs::read_dir(&dir) {
        Ok(rd) => rd.flatten().map(|e| e.path()).filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "gbak")).collect(),
        Err(_) => vec![],
    };
    items.sort();
    items.reverse();
    Ok(Value::Array(items.iter().map(|p| entry(p)).collect()))
}

fn backup_path(i: &Inner, file_name: &str) -> Result<PathBuf> {
    let ok = !file_name.is_empty()
        && file_name.ends_with(".gbak")
        && !file_name.starts_with('.')
        && file_name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !file_name.contains("..");
    if !ok {
        return Err(CoreError::invalid("invalid backup file name"));
    }
    let p = backups_dir(i).join(file_name);
    if !p.is_file() {
        return Err(CoreError::not_found("backup not found"));
    }
    Ok(p)
}

pub fn delete(i: &Inner, file_name: &str) -> Result<()> {
    let p = backup_path(i, file_name)?;
    std::fs::remove_file(p)?;
    Ok(())
}

/// Extract and validate a backup into `staging` (gotham.db + documents/).
fn stage(archive: &Path, staging: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(BufReader::new(File::open(archive)?)).map_err(|_| CoreError::invalid("backup is not a valid archive"))?;
    let mut has_db = false;
    let mut manifest_ok = false;
    std::fs::create_dir_all(staging.join("documents"))?;
    for k in 0..zip.len() {
        let mut f = zip.by_index(k)?;
        if f.is_dir() {
            continue;
        }
        let Some(rel) = f.enclosed_name() else { return Err(CoreError::invalid("backup contains an unsafe path")) };
        let parts: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect();
        let target = match parts.iter().map(|s| s.as_str()).collect::<Vec<_>>().as_slice() {
            ["manifest.json"] => {
                let mut s = String::new();
                f.by_ref().take(1024 * 1024).read_to_string(&mut s)?;
                let m: Value = serde_json::from_str(&s).map_err(|_| CoreError::invalid("backup manifest is damaged"))?;
                if m.get("format").and_then(|v| v.as_str()) != Some("gotham-backup") {
                    return Err(CoreError::invalid("not a GOTHAM backup"));
                }
                manifest_ok = true;
                continue;
            }
            ["gotham.db"] => {
                has_db = true;
                staging.join("gotham.db")
            }
            ["documents", name] => {
                if crate::util::sanitize_file_name(name) != *name {
                    return Err(CoreError::invalid("backup contains an unsafe document name"));
                }
                staging.join("documents").join(name)
            }
            _ => return Err(CoreError::invalid("backup contains unexpected files")),
        };
        let mut out = BufWriter::new(File::create(&target)?);
        std::io::copy(&mut f, &mut out)?;
        out.flush()?;
    }
    if !manifest_ok || !has_db {
        return Err(CoreError::invalid("backup is incomplete (manifest or database missing)"));
    }
    // database checks
    let conn = rusqlite::Connection::open_with_flags(staging.join("gotham.db"), rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let check: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0)).map_err(|_| CoreError::invalid("backup database cannot be read"))?;
    if check != "ok" {
        return Err(CoreError::invalid(format!("backup database failed integrity_check: {check}")));
    }
    let v = crate::db::user_version(&conn)?;
    if !(1..=crate::db::SCHEMA_VERSION).contains(&v) {
        return Err(CoreError::invalid(format!("backup schema version {v} is not supported (current {})", crate::db::SCHEMA_VERSION)));
    }
    conn.execute_batch("PRAGMA journal_mode=DELETE;")?;
    drop(conn);
    Ok(())
}

fn move_db_files(from: &Path, to_dir: &Path) -> Result<()> {
    std::fs::create_dir_all(to_dir)?;
    for suffix in ["", "-wal", "-shm"] {
        let p = PathBuf::from(format!("{}{suffix}", from.display()));
        if p.exists() {
            std::fs::rename(&p, to_dir.join(format!("gotham.db{suffix}")))?;
        }
    }
    Ok(())
}

/// Removes the database files (`gotham.db`, `-wal`, `-shm`) at `db_path`.
fn remove_db_files(db_path: &Path) -> std::io::Result<()> {
    for suffix in ["", "-wal", "-shm"] {
        let p = PathBuf::from(format!("{}{suffix}", db_path.display()));
        if p.exists() {
            std::fs::remove_file(&p)?;
        }
    }
    Ok(())
}

/// Puts the staged database and documents in place; the current ones go to `old`. If a step fails, everything done so
/// far is undone, so that the current database and documents are where they were (review 11).
fn swap_in(db_path: &Path, staging: &Path, docs: &Path, old: &Path) -> Result<()> {
    let data_dir = db_path.parent().unwrap_or(Path::new("."));
    move_db_files(db_path, old)?;
    if let Err(e) = std::fs::rename(staging.join("gotham.db"), db_path) {
        move_db_files(&old.join("gotham.db"), data_dir)?;
        return Err(e.into());
    }
    // from here on the restored database is in place: on failure it goes back to the staging folder
    let undo_db = || -> Result<()> {
        std::fs::rename(db_path, staging.join("gotham.db"))?;
        move_db_files(&old.join("gotham.db"), data_dir)?;
        Ok(())
    };
    let docs_moved = docs.exists();
    if docs_moved && let Err(e) = std::fs::rename(docs, old.join("documents")) {
        undo_db()?;
        return Err(e.into());
    }
    if let Err(e) = std::fs::rename(staging.join("documents"), docs) {
        if docs_moved {
            std::fs::rename(old.join("documents"), docs)?;
        }
        undo_db()?;
        return Err(e.into());
    }
    Ok(())
}

/// Undoes a completed `swap_in` (the restored database could not be opened): the restored files go back to `staging`,
/// the previous database and documents return from `old`.
fn swap_back(db_path: &Path, docs: &Path, old: &Path, staging: &Path) -> Result<()> {
    let data_dir = db_path.parent().unwrap_or(Path::new("."));
    // an open attempt may have left a WAL behind; the restored copy is still in the backup file
    remove_db_files(db_path)?;
    move_db_files(&old.join("gotham.db"), data_dir)?;
    if old.join("documents").exists() {
        if docs.exists() {
            std::fs::rename(docs, staging.join("documents-restored"))?;
        }
        std::fs::rename(old.join("documents"), docs)?;
    }
    Ok(())
}

pub fn restore(i: &Inner, file_name: &str, passphrase: Option<&str>) -> Result<Value> {
    let src = backup_path(i, file_name)?;
    let staging = i.data_dir.join(format!(".restore-{}", uuid()));
    std::fs::create_dir_all(&staging)?;
    let res = (|| -> Result<Value> {
        let archive = if is_encrypted_file(&src) {
            let pass = passphrase.filter(|p| !p.is_empty()).ok_or_else(|| CoreError::invalid("this backup is encrypted: passphrase required"))?;
            let out = staging.join("archive.zip");
            decrypt_file(&src, &out, pass)?;
            out
        } else {
            src.clone()
        };
        stage(&archive, &staging)?;
        // safety backup of the current state
        create(i, None, Some("automatic safety backup before restore"))?;
        let old = i.data_dir.join(format!(".restore-old-{}", uuid()));
        let docs = i.data_dir.join("documents");
        let swapped = i.db.with_closed_or_undo(|db_path| swap_in(db_path, &staging, &docs, &old), |db_path| swap_back(db_path, &docs, &old, &staging));
        if let Err(e) = swapped {
            // Only an empty `old` goes: if putting things back failed, the previous database is still in there.
            if !old.join("gotham.db").exists() && !old.join("documents").exists() {
                let _ = std::fs::remove_dir_all(&old);
            } else {
                i.logs.log("error", "backup", &format!("restore failed and the previous data could not be put back; it is in {}", old.display()));
            }
            return Err(e);
        }
        i.reload_schema()?;
        let _ = std::fs::remove_dir_all(&old);
        Ok(json!({ "restored": true }))
    })();
    let _ = std::fs::remove_dir_all(&staging);
    match &res {
        Ok(_) => i.logs.log("info", "backup", &format!("restored {file_name}")),
        Err(e) => i.logs.log("warn", "backup", &format!("restore of {file_name} failed: {}", e.message)),
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(p: &Path, text: &str) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    /// Review 11: when the documents cannot be moved in, the current database and documents are back in place.
    #[test]
    fn a_failed_swap_puts_database_and_documents_back() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let (db, docs, staging, old) = (data.join("gotham.db"), data.join("documents"), data.join(".restore-x"), data.join(".restore-old-x"));
        write(&db, "aktuelle Datenbank");
        write(&docs.join("a.txt"), "aktuelles Dokument");
        write(&staging.join("gotham.db"), "Datenbank der Sicherung");
        // no staging/documents: the last step fails
        assert!(swap_in(&db, &staging, &docs, &old).is_err());
        assert_eq!(std::fs::read_to_string(&db).unwrap(), "aktuelle Datenbank");
        assert_eq!(std::fs::read_to_string(docs.join("a.txt")).unwrap(), "aktuelles Dokument");
        assert!(!old.join("gotham.db").exists() && !old.join("documents").exists(), "nothing is left behind in {old:?}");
        // and the swap itself works
        write(&staging.join("documents").join("b.txt"), "Dokument der Sicherung");
        swap_in(&db, &staging, &docs, &old).unwrap();
        assert_eq!(std::fs::read_to_string(&db).unwrap(), "Datenbank der Sicherung");
        assert!(docs.join("b.txt").exists() && !docs.join("a.txt").exists());
        assert_eq!(std::fs::read_to_string(old.join("gotham.db")).unwrap(), "aktuelle Datenbank");
        // undo after a database that could not be opened
        swap_back(&db, &docs, &old, &staging).unwrap();
        assert_eq!(std::fs::read_to_string(&db).unwrap(), "aktuelle Datenbank");
        assert_eq!(std::fs::read_to_string(docs.join("a.txt")).unwrap(), "aktuelles Dokument");
        assert!(!docs.join("b.txt").exists());
    }
}
