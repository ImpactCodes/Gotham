//! Retention, VACUUM, EFS encryption of the data directory and the benchmark seeder.

use crate::error::{CoreError, Result};
use crate::index::{put_doc, SearchDoc};
use crate::util::{norm_name, now_ms, uuid};
use crate::Inner;
use rusqlite::params;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

/// Retention per table. A period that is missing, 0 or negative leaves its table untouched.
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PruneArgs {
    pub aviation_hours: f64,
    pub maritime_hours: f64,
    pub events_days: f64,
    pub news_days: f64,
    pub log_days: f64,
}

/// Delete what is older than the given periods: positions by `seen_at`, events by their own time (else the
/// last fetch), articles by publication, logs and search history by their time. Events and articles a case holds or a
/// finding (`evidence`) cites stay: a statement must not lose what it rests on (AK 22).
/// `deleted` names only the tables a period was given for. Expired cache entries go after a week in any case.
pub fn prune(i: &Inner, a: PruneArgs) -> Result<Value> {
    let now = now_ms();
    let h = 3_600_000.0;
    let d = 86_400_000.0;
    let cut = |v: f64, unit: f64| -> Option<i64> { (v > 0.0 && v.is_finite()).then(|| now - (v * unit) as i64) };
    let deleted = i.db.write(|c| {
        let tx = c.transaction()?;
        let mut m = serde_json::Map::new();
        if let Some(t) = cut(a.aviation_hours, h) {
            m.insert("aviation_records".into(), json!(tx.execute("DELETE FROM aviation_records WHERE seen_at < ?", [t])?));
        }
        if let Some(t) = cut(a.maritime_hours, h) {
            m.insert("maritime_records".into(), json!(tx.execute("DELETE FROM maritime_records WHERE seen_at < ?", [t])?));
        }
        if let Some(t) = cut(a.events_days, d) {
            m.insert(
                "events".into(),
                json!(tx.execute(
                    "DELETE FROM events WHERE COALESCE(event_time, published_at, fetched_at) < ?
                       AND id NOT IN (SELECT ref_id FROM case_items WHERE kind = 'event' AND ref_id IS NOT NULL)
                       AND id NOT IN (SELECT event_id FROM evidence WHERE event_id IS NOT NULL)",
                    [t]
                )?),
            );
        }
        if let Some(t) = cut(a.news_days, d) {
            m.insert(
                "news_articles".into(),
                json!(tx.execute(
                    "DELETE FROM news_articles WHERE published_at < ?
                       AND id NOT IN (SELECT ref_id FROM case_items WHERE kind = 'article' AND ref_id IS NOT NULL)
                       AND id NOT IN (SELECT article_id FROM evidence WHERE article_id IS NOT NULL)",
                    [t]
                )?),
            );
        }
        if let Some(t) = cut(a.log_days, d) {
            m.insert("source_log".into(), json!(tx.execute("DELETE FROM source_log WHERE at < ?", [t])?));
            m.insert("search_history".into(), json!(tx.execute("DELETE FROM search_history WHERE at < ?", [t])?));
        }
        m.insert("http_cache".into(), json!(tx.execute("DELETE FROM http_cache WHERE expires_at < ?", [now - 7 * 86_400_000])?));
        tx.commit()?;
        Ok(m)
    })?;
    i.logs.log("info", "maintenance", &format!("prune: {}", Value::Object(deleted.clone())));
    Ok(json!({ "deleted": deleted }))
}

pub fn vacuum(i: &Inner) -> Result<Value> {
    let path = i.db.path().to_path_buf();
    let before = crate::sys::db_size(&path);
    i.db.write(|c| {
        c.execute_batch(
            "INSERT INTO search_fts(search_fts) VALUES('optimize');
             INSERT INTO search_tri(search_tri) VALUES('optimize');
             INSERT INTO chunks_fts(chunks_fts) VALUES('optimize');
             PRAGMA wal_checkpoint(TRUNCATE);
             VACUUM;
             PRAGMA wal_checkpoint(TRUNCATE);
             PRAGMA optimize;",
        )?;
        Ok(())
    })?;
    let after = crate::sys::db_size(&path);
    Ok(json!({ "before": before, "after": after }))
}

#[cfg(windows)]
fn efs(path: &Path, enable: bool) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{DecryptFileW, EncryptFileW};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    // SAFETY: NUL-terminated UTF-16 path that outlives the call.
    let ok = unsafe { if enable { EncryptFileW(wide.as_ptr()) } else { DecryptFileW(wide.as_ptr(), 0) } };
    if ok == 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(not(windows))]
fn efs(_path: &Path, _enable: bool) -> std::io::Result<()> {
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "EFS is only available on Windows"))
}

fn walk(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                walk(&p, out);
                out.push(p);
            } else {
                out.push(p);
            }
        }
    }
}

/// Windows EFS on the data directory (directory attribute + every existing file).
pub fn encrypt_at_rest(i: &Inner, enable: bool) -> Result<Value> {
    // EFS binds the files to this Windows account; the portable folder could then not be opened on another PC.
    if enable && i.portable {
        return Err(CoreError::unsupported(
            "EFS encryption is not available in the portable version: it would bind the data to this Windows account, so other PCs could no longer open it. Keep the folder on an encrypted drive instead (e.g. VeraCrypt).",
        ));
    }
    let dir = i.data_dir.clone();
    let log_dir = i.logs.close_file();
    let res = i.db.with_closed(|_| {
        // directory first so new files inherit the attribute, then the existing content
        let mut items = vec![dir.clone()];
        walk(&dir, &mut items);
        if !enable {
            items.reverse();
        }
        for p in &items {
            if let Err(e) = efs(p, enable) {
                let code = e.raw_os_error().unwrap_or(0);
                // 50 ERROR_NOT_SUPPORTED, 6006 ERROR_UNABLE_TO_DECRYPT? 6007 ERROR_NO_RECOVERY_POLICY,
                // 6008 ERROR_NO_EFS, 6011 ERROR_ENCRYPTION_FAILED-ish, 1 ERROR_INVALID_FUNCTION (filesystem)
                return Err(if matches!(code, 1 | 50 | 6007 | 6008 | 6010 | 6013) || e.kind() == std::io::ErrorKind::Unsupported {
                    CoreError::unsupported(format!("the file system refused encryption (EFS): {e}"))
                        .with_detail(json!({ "osError": code, "path": p.display().to_string() }))
                } else {
                    CoreError::io(format!("EFS failed for {}: {e}", p.display())).with_detail(json!({ "osError": code }))
                });
            }
        }
        Ok(())
    });
    if let Some(d) = log_dir {
        i.logs.set_file(d);
    }
    res?;
    let encrypted = crate::sys::is_encrypted(i.db.path());
    i.logs.log("info", "maintenance", &format!("encryption at rest {}", if encrypted { "enabled" } else { "disabled" }));
    Ok(json!({ "encrypted": encrypted }))
}

const FIRST: &[&str] = &["Anna", "Ben", "Clara", "David", "Elena", "Felix", "Greta", "Hannes", "Ida", "Jonas", "Klara", "Lukas", "Mia", "Noah", "Olga", "Paul"];
const LAST: &[&str] = &["Müller", "Schmidt", "Schneider", "Fischer", "Weber", "Meyer", "Wagner", "Becker", "Schulz", "Hoffmann", "Koch", "Richter"];
const ORG: &[&str] = &["Holding", "Logistik", "Energie", "Handel", "Consulting", "Shipping", "Capital", "Industries", "Bau", "Medien"];
const SUFFIX: &[&str] = &["GmbH", "AG", "Ltd", "S.A.", "Inc.", "e.V."];

/// Deterministic synthetic graph for benchmarks (only for a data dir ending in "bench").
pub fn bench_seed(i: &Inner, entities: usize, relationships: usize) -> Result<Value> {
    let env_ok = std::env::var("GOTHAM_DATA_DIR").map(|d| d.trim_end_matches(['/', '\\']).to_lowercase().ends_with("bench")).unwrap_or(false);
    let dir_ok = i.data_dir.to_string_lossy().trim_end_matches(['/', '\\']).to_lowercase().ends_with("bench");
    if !(env_ok && dir_ok) {
        return Err(CoreError::invalid("bench.seed only runs when GOTHAM_DATA_DIR ends with \"bench\""));
    }
    if entities > 2_000_000 || relationships > 10_000_000 {
        return Err(CoreError::invalid("too many rows requested"));
    }
    let t = std::time::Instant::now();
    let now = now_ms();
    i.db.write(|c| {
        let tx = c.transaction()?;
        let mut ids = Vec::with_capacity(entities);
        {
            let mut ins = tx.prepare(
                "INSERT INTO entities (id, type, name, norm_name, country, origin, created_at, updated_at) VALUES (?,?,?,?,?,'import',?,?)",
            )?;
            let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
            let mut rnd = || {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                x
            };
            for k in 0..entities {
                let id = uuid();
                let (ty, name) = if k % 3 == 0 {
                    ("organization", format!("{} {} {} {}", LAST[rnd() as usize % LAST.len()], ORG[rnd() as usize % ORG.len()], k, SUFFIX[rnd() as usize % SUFFIX.len()]))
                } else {
                    ("person", format!("{} {} {}", FIRST[rnd() as usize % FIRST.len()], LAST[rnd() as usize % LAST.len()], k))
                };
                let country = ["DE", "FR", "GB", "US", "NL", "PL"][rnd() as usize % 6];
                ins.execute(params![id, ty, name, norm_name(&name), country, now, now])?;
                put_doc(
                    &tx,
                    &SearchDoc {
                        kind: "entity",
                        ref_id: id.clone(),
                        title: name,
                        type_: Some(ty.into()),
                        source: Some("import".into()),
                        country: Some(country.into()),
                        at: Some(now),
                        at_kind: Some("updated"),
                        ..Default::default()
                    },
                )?;
                ids.push(id);
            }
            if !ids.is_empty() {
                let mut rel = tx.prepare(
                    "INSERT INTO relationships (id, from_id, to_id, type, status, origin, created_at, updated_at) VALUES (?,?,?,?,'confirmed','import',?,?)",
                )?;
                for _ in 0..relationships {
                    let a = rnd() as usize % ids.len();
                    let b = rnd() as usize % ids.len();
                    if a == b {
                        continue;
                    }
                    let ty = ["owns", "director_of", "related_to", "employs"][rnd() as usize % 4];
                    rel.execute(params![uuid(), ids[a], ids[b], ty, now, now])?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    })?;
    Ok(json!({ "tookMs": t.elapsed().as_millis() as i64 }))
}
