//! Cases: creation with case numbers, duplication, export to a zip with manifest.json and import
//! with fresh ids on collision.

use crate::error::{CoreError, Result};
use crate::repo::{self, Ctx};
use crate::schema::{read_row, Schema};
use crate::util::{b64_decode, b64_encode, now_ms, uuid, Obj};
use crate::Inner;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};

const MAX_IMPORT: usize = 400 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub struct CreateArgs {
    pub title: String,
    pub description: Option<String>,
    pub question: Option<String>,
    pub priority: Option<String>,
    pub tags: Option<Vec<String>>,
}

/// Highest case number ever given, per year (`{"2026": 17}`). A number is never given twice, also after its case
/// was deleted (L-RES wish 2). Kept in `application_settings`; `settings.*` cannot touch `core.*` keys.
const CASE_COUNTER_KEY: &str = "core.case_no_counter";

fn read_counter(c: &Connection) -> Result<serde_json::Map<String, Value>> {
    let raw: Option<String> = c.query_row("SELECT value_json FROM application_settings WHERE key = ?", [CASE_COUNTER_KEY], |r| r.get(0)).optional()?;
    Ok(match raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
        Some(Value::Object(o)) => o,
        _ => serde_json::Map::new(),
    })
}

/// Raises the counter of the number's year to at least this number.
fn note_case_no(c: &Connection, case_no: &str) -> Result<()> {
    let Some((year, n)) = parse_case_no(case_no) else { return Ok(()) };
    let mut counter = read_counter(c)?;
    if counter.get(&year).and_then(|v| v.as_u64()).unwrap_or(0) >= u64::from(n) {
        return Ok(());
    }
    counter.insert(year, json!(n));
    c.execute(
        "INSERT INTO application_settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
        params![CASE_COUNTER_KEY, Value::Object(counter).to_string(), now_ms()],
    )?;
    Ok(())
}

/// "GTH-2026-0042" → ("2026", 42)
fn parse_case_no(case_no: &str) -> Option<(String, u32)> {
    let rest = case_no.strip_prefix("GTH-")?;
    let (year, n) = rest.split_once('-')?;
    (year.len() == 4 && year.chars().all(|c| c.is_ascii_digit())).then_some(())?;
    Some((year.to_string(), n.parse().ok()?))
}

/// Next case number of the current year: above every number in use and every number given before. Call inside the
/// transaction that writes the case; the counter moves with it.
pub fn next_case_no(c: &Connection) -> Result<String> {
    let year = chrono::Utc::now().format("%Y").to_string();
    let prefix = format!("GTH-{year}-");
    let mut st = c.prepare_cached("SELECT case_no FROM cases WHERE case_no LIKE ?")?;
    let in_use = st
        .query_map([format!("{prefix}%")], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .filter_map(|s| s[prefix.len()..].parse::<u32>().ok())
        .max()
        .unwrap_or(0);
    let given = read_counter(c)?.get(&year).and_then(|v| v.as_u64()).and_then(|v| u32::try_from(v).ok()).unwrap_or(0);
    let no = format!("{prefix}{:04}", in_use.max(given) + 1);
    note_case_no(c, &no)?;
    Ok(no)
}

pub fn create(i: &Inner, a: CreateArgs) -> Result<Value> {
    if a.title.trim().is_empty() {
        return Err(CoreError::invalid("case title is empty"));
    }
    let s = i.schema();
    let row = i.db.write(|c| {
        let tx = c.transaction()?;
        let ctx = Ctx::new(&s, Some("user"), None);
        let mut row = Obj::new();
        row.insert("case_no".into(), json!(next_case_no(&tx)?));
        row.insert("title".into(), json!(a.title.trim()));
        row.insert("description".into(), json!(a.description));
        row.insert("question".into(), json!(a.question));
        row.insert("priority".into(), json!(a.priority.unwrap_or_else(|| "normal".into())));
        row.insert("tags_json".into(), json!(a.tags.unwrap_or_default()));
        let r = repo::upsert(&tx, &ctx, "cases", row)?;
        tx.commit()?;
        Ok(r)
    })?;
    Ok(Value::Object(row))
}

fn select_rows(c: &Connection, s: &Schema, table: &str, cond: &str, params: &[&dyn rusqlite::ToSql]) -> Result<Vec<Obj>> {
    let meta = s.any_table(table)?;
    let sql = format!("SELECT {} FROM \"{table}\" WHERE {cond}", meta.select_list());
    let mut st = c.prepare(&sql)?;
    let rows = st.query_map(params, |r| read_row(meta, r))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn rows_in(c: &Connection, s: &Schema, table: &str, col: &str, ids: &[String]) -> Result<Vec<Obj>> {
    let meta = s.any_table(table)?;
    let mut out = vec![];
    for chunk in ids.chunks(400) {
        let sql = format!("SELECT {} FROM \"{table}\" WHERE \"{col}\" IN ({})", meta.select_list(), vec!["?"; chunk.len()].join(","));
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(rusqlite::params_from_iter(chunk.iter()), |r| read_row(meta, r))?;
        for r in rows {
            out.push(r?);
        }
    }
    Ok(out)
}

fn ids_of(rows: &[Obj], col: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    rows.iter().filter_map(|r| r.get(col).and_then(|v| v.as_str()).map(String::from)).filter(|x| seen.insert(x.clone())).collect()
}

pub fn duplicate(i: &Inner, case_id: &str) -> Result<Value> {
    let s = i.schema();
    let row = i.db.write(|c| {
        let tx = c.transaction()?;
        let ctx = Ctx::new(&s, Some("user"), None);
        let case = repo::get(&tx, &s, "cases", &json!(case_id))?.ok_or_else(|| CoreError::not_found("case not found"))?;
        let mut n = case.clone();
        let new_id = uuid();
        n.insert("id".into(), json!(new_id));
        n.insert("case_no".into(), json!(next_case_no(&tx)?));
        n.insert("title".into(), json!(format!("{} (Kopie)", case.get("title").and_then(|v| v.as_str()).unwrap_or(""))));
        n.insert("status".into(), json!("open"));
        n.insert("archived_at".into(), Value::Null);
        n.remove("created_at");
        n.remove("updated_at");
        let created = repo::upsert(&tx, &ctx, "cases", n)?;
        for mut it in select_rows(&tx, &s, "case_items", "case_id = ?1", &[&case_id])? {
            it.insert("id".into(), json!(uuid()));
            it.insert("case_id".into(), json!(new_id));
            repo::upsert(&tx, &ctx, "case_items", it)?;
        }
        for mut nt in select_rows(&tx, &s, "notes", "case_id = ?1", &[&case_id])? {
            nt.insert("id".into(), json!(uuid()));
            nt.insert("case_id".into(), json!(new_id));
            nt.remove("created_at");
            nt.remove("updated_at");
            repo::upsert(&tx, &ctx, "notes", nt)?;
        }
        tx.commit()?;
        Ok(created)
    })?;
    Ok(Value::Object(row))
}

/// Ids of the rows' `col` values and, when given, of the `ref_id` of case items of `kind`.
fn refs(rows: &[Obj], col: &str, items: &[Obj], kind: Option<&str>) -> Vec<String> {
    let mut out = ids_of(rows, col);
    if let Some(k) = kind {
        out.extend(items.iter().filter(|r| r.get("kind").and_then(|v| v.as_str()) == Some(k)).filter_map(|r| r.get("ref_id").and_then(|v| v.as_str()).map(String::from)));
    }
    out.sort();
    out.dedup();
    out
}

/// Zip with manifest.json (format "gotham-case", version 2) and, with `include_documents`, the original files.
/// Version 2 also carries what the case's statements rest on (AK 22, L-RES wish 1): the source records of properties and
/// findings, and the articles and events in the case or cited by a finding. A version 1 reader ignores these tables.
pub fn export(i: &Inner, case_id: &str, include_documents: bool) -> Result<Value> {
    let s = i.schema();
    let (manifest, files, case_no) = i.db.read(|c| {
        let case = repo::get(c, &s, "cases", &json!(case_id))?.ok_or_else(|| CoreError::not_found("case not found"))?;
        let items = select_rows(c, &s, "case_items", "case_id = ?1", &[&case_id])?;
        let claims = select_rows(c, &s, "claims", "case_id = ?1", &[&case_id])?;
        let mut entity_ids: Vec<String> = items
            .iter()
            .filter(|r| r.get("kind").and_then(|v| v.as_str()) == Some("entity"))
            .filter_map(|r| r.get("ref_id").and_then(|v| v.as_str()).map(String::from))
            .collect();
        entity_ids.extend(ids_of(&claims, "subject_id"));
        entity_ids.extend(ids_of(&claims, "object_id"));
        entity_ids.sort();
        entity_ids.dedup();
        let entities = rows_in(c, &s, "entities", "id", &entity_ids)?;
        let ent_set: HashSet<String> = ids_of(&entities, "id").into_iter().collect();
        let relationships: Vec<Obj> = rows_in(c, &s, "relationships", "from_id", &entity_ids)?
            .into_iter()
            .filter(|r| r.get("to_id").and_then(|v| v.as_str()).is_some_and(|t| ent_set.contains(t)))
            .collect();
        let props = rows_in(c, &s, "entity_properties", "entity_id", &entity_ids)?;
        let mut evidence = rows_in(c, &s, "evidence", "claim_id", &ids_of(&claims, "id"))?;
        evidence.extend(rows_in(c, &s, "evidence", "relationship_id", &ids_of(&relationships, "id"))?);
        let mut record_ids = refs(&props, "source_record_id", &[], None);
        record_ids.extend(refs(&evidence, "source_record_id", &[], None));
        record_ids.sort();
        record_ids.dedup();
        let records = rows_in(c, &s, "source_records", "id", &record_ids)?;
        let articles = rows_in(c, &s, "news_articles", "id", &refs(&evidence, "article_id", &items, Some("article")))?;
        let events = rows_in(c, &s, "events", "id", &refs(&evidence, "event_id", &items, Some("event")))?;
        let notes = select_rows(c, &s, "notes", "case_id = ?1", &[&case_id])?;
        let locations = select_rows(c, &s, "locations", "case_id = ?1", &[&case_id])?;
        let reports = select_rows(c, &s, "reports", "case_id = ?1", &[&case_id])?;
        let graph_layouts = select_rows(c, &s, "graph_layouts", "case_id = ?1", &[&case_id])?;
        let map_layouts = select_rows(c, &s, "map_layouts", "case_id = ?1", &[&case_id])?;
        let mut tables = serde_json::Map::new();
        let mut files = vec![];
        if include_documents {
            let doc_ids: Vec<String> = items
                .iter()
                .filter(|r| r.get("kind").and_then(|v| v.as_str()) == Some("document"))
                .filter_map(|r| r.get("ref_id").and_then(|v| v.as_str()).map(String::from))
                .collect();
            let docs = rows_in(c, &s, "documents", "id", &doc_ids)?;
            // a version whose stored name is not one the core writes cannot be read (review 3) and is left out,
            // so that the archive stays importable
            let (versions, broken): (Vec<Obj>, Vec<Obj>) = rows_in(c, &s, "document_versions", "document_id", &doc_ids)?
                .into_iter()
                .partition(|v| v.get("stored_name").and_then(|x| x.as_str()).is_some_and(crate::docs::valid_stored_name));
            if !broken.is_empty() {
                i.logs.log("warn", "cases", &format!("export: {} document version(s) with an invalid stored file name left out", broken.len()));
            }
            files.extend(versions.iter().filter_map(|v| v.get("stored_name").and_then(|x| x.as_str()).map(String::from)));
            tables.insert("documents".into(), json!(docs));
            tables.insert("document_versions".into(), json!(versions));
            tables.insert("document_pages".into(), json!(rows_in(c, &s, "document_pages", "document_id", &doc_ids)?));
            tables.insert("annotations".into(), json!(rows_in(c, &s, "annotations", "document_id", &doc_ids)?));
        }
        tables.insert("source_records".into(), json!(records));
        tables.insert("news_articles".into(), json!(articles));
        tables.insert("events".into(), json!(events));
        tables.insert("entities".into(), json!(entities));
        tables.insert("entity_properties".into(), json!(props));
        tables.insert("relationships".into(), json!(relationships));
        tables.insert("claims".into(), json!(claims));
        tables.insert("evidence".into(), json!(evidence));
        tables.insert("notes".into(), json!(notes));
        tables.insert("locations".into(), json!(locations));
        tables.insert("reports".into(), json!(reports));
        tables.insert("graph_layouts".into(), json!(graph_layouts));
        tables.insert("map_layouts".into(), json!(map_layouts));
        tables.insert("case_items".into(), json!(items));
        let case_no = case.get("case_no").and_then(|v| v.as_str()).unwrap_or("case").to_string();
        let manifest = json!({
            "format": "gotham-case",
            "version": 2,
            "schemaVersion": crate::db::SCHEMA_VERSION,
            "exportedAt": now_ms(),
            "includeDocuments": include_documents,
            "case": case,
            "tables": tables,
        });
        Ok((manifest, files, case_no))
    })?;
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zw.start_file("manifest.json", opts)?;
        zw.write_all(serde_json::to_vec_pretty(&manifest)?.as_slice())?;
        let mut done = HashSet::new();
        for f in files {
            if !done.insert(f.clone()) || !crate::docs::valid_stored_name(&f) {
                continue;
            }
            let p = i.data_dir.join("documents").join(&f);
            if let Ok(bytes) = std::fs::read(&p) {
                zw.start_file(format!("documents/{f}"), opts)?;
                zw.write_all(&bytes)?;
            }
        }
        zw.finish()?;
    }
    let file_name = format!("{}.gcase.zip", crate::util::sanitize_file_name(&case_no));
    Ok(json!({ "fileName": file_name, "dataBase64": b64_encode(&buf.into_inner()) }))
}

const IMPORT_ORDER: &[&str] = &[
    "source_records", "news_articles", "events", "entities", "entity_properties", "relationships", "claims", "evidence", "documents",
    "document_versions", "document_pages", "annotations", "notes", "locations", "reports", "graph_layouts", "map_layouts", "case_items",
];

/// Rows that exist once, whatever case refers to them. One with the same id in this database is the same row: it is
/// reused as it is there, never copied or overwritten (U6 wish 5). Everything else belongs to the case and is copied for
/// it, with fresh ids where they collide. Findings (`evidence`) count as shared unless they hang on a statement of the case.
const SHARED: &[&str] = &["source_records", "news_articles", "events", "entities", "entity_properties", "relationships"];

fn is_ref_col(k: &str) -> bool {
    k == "id" || k.ends_with("_id") || k == "merged_into"
}

fn str_of<'a>(r: &'a Value, k: &str) -> Option<&'a str> {
    r.get(k).and_then(|v| v.as_str())
}

/// Does the row belong to the case (copied) rather than to the shared research data (reused)?
fn case_bound(table: &str, row: &Value) -> bool {
    if table == "evidence" {
        return str_of(row, "claim_id").is_some();
    }
    !SHARED.contains(&table)
}

pub fn import(i: &Inner, data_b64: &str) -> Result<Value> {
    let bytes = b64_decode(data_b64)?;
    if bytes.len() > MAX_IMPORT {
        return Err(CoreError::invalid("case archive too large"));
    }
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
    let mut manifest: Option<Value> = None;
    let mut files: Vec<(String, Vec<u8>)> = vec![];
    let mut total = 0u64;
    for k in 0..zip.len() {
        let mut f = zip.by_index(k)?;
        if f.is_dir() {
            continue;
        }
        let Some(path) = f.enclosed_name() else { return Err(CoreError::invalid("unsafe path in archive")) };
        let name = path.to_string_lossy().replace('\\', "/");
        total += f.size();
        if total > 2 * MAX_IMPORT as u64 {
            return Err(CoreError::invalid("archive expands too much"));
        }
        let mut data = vec![];
        f.by_ref().take(MAX_IMPORT as u64 + 1).read_to_end(&mut data)?;
        if name == "manifest.json" {
            manifest = Some(serde_json::from_slice(&data)?);
        } else if let Some(n) = name.strip_prefix("documents/")
            && crate::docs::valid_stored_name(n)
            && crate::util::sha256_hex(&data).eq_ignore_ascii_case(&n[..64])
        {
            files.push((n.to_string(), data));
        }
    }
    let manifest = manifest.ok_or_else(|| CoreError::invalid("archive has no manifest.json"))?;
    if manifest.get("format").and_then(|v| v.as_str()) != Some("gotham-case") {
        return Err(CoreError::invalid("not a GOTHAM case export"));
    }
    let case = manifest.get("case").and_then(|v| v.as_object()).cloned().ok_or_else(|| CoreError::invalid("manifest without case"))?;
    let tables = manifest.get("tables").and_then(|v| v.as_object()).cloned().unwrap_or_default();
    // checked before anything is written: a stored name is a path in the documents folder (review 3)
    if let Some(Value::Array(versions)) = tables.get("document_versions") {
        for v in versions {
            crate::docs::check_stored_name(str_of(v, "stored_name").unwrap_or(""))?;
        }
    }
    for (n, data) in &files {
        let p = i.data_dir.join("documents").join(n);
        if !p.exists() {
            std::fs::write(&p, data)?;
        }
    }
    let s = i.schema();
    let created = i.db.write(|c| {
        let tx = c.transaction()?;
        let ctx = Ctx::new(&s, Some("user"), None);
        // old id → id in this database: fresh ids for case rows that collide, existing rows found by content
        let mut remap: HashMap<String, String> = HashMap::new();
        // ids of shared rows that already exist here: not written again
        let mut reused: HashSet<String> = HashSet::new();
        let exists = |table: &str, key: &str, id: &str| -> Result<bool> {
            Ok(tx.query_row(&format!("SELECT 1 FROM \"{table}\" WHERE \"{key}\" = ?"), [id], |_| Ok(())).optional()?.is_some())
        };
        // documents already present by hash are reused instead of duplicated
        let mut skip_docs: HashSet<String> = HashSet::new();
        if let Some(Value::Array(docs)) = tables.get("documents") {
            for d in docs {
                if let (Some(id), Some(sha)) = (str_of(d, "id"), str_of(d, "sha256")) {
                    let found: Option<String> = tx.query_row("SELECT id FROM documents WHERE sha256 = ?", [sha], |r| r.get(0)).optional()?;
                    if let Some(f) = found {
                        remap.insert(id.to_string(), f);
                        skip_docs.insert(id.to_string());
                    }
                }
            }
        }
        let case_old = case.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if exists("cases", "id", &case_old)? {
            remap.insert(case_old.clone(), uuid());
        }
        for t in IMPORT_ORDER {
            let meta = s.any_table(t)?;
            if !meta.repo || meta.key_is_int {
                continue;
            }
            let Some(Value::Array(rows)) = tables.get(*t) else { continue };
            for r in rows {
                let Some(id) = str_of(r, &meta.key) else { continue };
                if remap.contains_key(id) || reused.contains(id) {
                    continue;
                }
                if case_bound(t, r) {
                    if exists(t, &meta.key, id)? {
                        remap.insert(id.to_string(), uuid());
                    }
                } else if exists(t, &meta.key, id)? {
                    reused.insert(id.to_string());
                } else if *t == "source_records"
                    && let (Some(src), Some(native)) = (str_of(r, "source_id"), str_of(r, "native_id"))
                {
                    // the same record of the provider under another id (unique per source and native id)
                    let found: Option<String> =
                        tx.query_row("SELECT id FROM source_records WHERE source_id = ? AND native_id = ?", [src, native], |x| x.get(0)).optional()?;
                    if let Some(f) = found {
                        remap.insert(id.to_string(), f);
                        reused.insert(id.to_string());
                    }
                }
            }
        }
        let fix = |row: &Obj, meta: &crate::schema::TableMeta| -> Obj {
            let mut o = Obj::new();
            for (k, v) in row {
                if !meta.has(k) {
                    continue;
                }
                let nv = match v.as_str() {
                    Some(sv) if is_ref_col(k) => remap.get(sv).map(|x| Value::String(x.clone())).unwrap_or_else(|| v.clone()),
                    _ => v.clone(),
                };
                o.insert(k.clone(), nv);
            }
            o
        };
        // case
        let cmeta = s.any_table("cases")?;
        let mut crow = fix(&case, cmeta);
        let case_no = crow.get("case_no").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if case_no.is_empty() || exists("cases", "case_no", &case_no)? {
            crow.insert("case_no".into(), json!(next_case_no(&tx)?));
        } else {
            note_case_no(&tx, &case_no)?;
        }
        let created = repo::upsert(&tx, &ctx, "cases", crow)?;
        let is_reused = |r: &Value, k: &str| str_of(r, k).is_some_and(|id| reused.contains(id));
        // rows left out because they hang on existing objects; findings about them are left out as well
        let mut dropped: HashSet<String> = HashSet::new();
        let mut docs_to_index = vec![];
        for t in IMPORT_ORDER {
            let meta = s.any_table(t)?;
            let Some(Value::Array(rows)) = tables.get(*t) else { continue };
            for r in rows {
                let Some(ro) = r.as_object() else { continue };
                if matches!(*t, "documents" | "document_versions" | "document_pages" | "annotations") {
                    let did = if *t == "documents" { ro.get("id") } else { ro.get("document_id") };
                    if did.and_then(|v| v.as_str()).is_some_and(|d| skip_docs.contains(d)) {
                        continue;
                    }
                }
                if !case_bound(t, r) {
                    if is_reused(r, &meta.key) {
                        continue;
                    }
                    // what hangs on objects that exist here already: the state in this database wins
                    let on_existing = match *t {
                        "entity_properties" => is_reused(r, "entity_id"),
                        "relationships" => is_reused(r, "from_id") && is_reused(r, "to_id"),
                        "evidence" => {
                            is_reused(r, "relationship_id") || is_reused(r, "entity_id") || str_of(r, "relationship_id").is_some_and(|x| dropped.contains(x))
                        }
                        _ => false,
                    };
                    if on_existing {
                        if let Some(id) = str_of(r, &meta.key) {
                            dropped.insert(id.to_string());
                        }
                        continue;
                    }
                }
                let mut row = fix(ro, meta);
                match *t {
                    "entities" => {
                        row.insert("merged_into".into(), Value::Null);
                    }
                    // the row id of another database means nothing here
                    "events" => {
                        row.remove("rid");
                    }
                    _ => {}
                }
                if meta.repo {
                    let row = if meta.audited {
                        repo::upsert(&tx, &ctx, t, row)?
                    } else {
                        repo::put_raw(&tx, &s, t, &row)?;
                        row
                    };
                    if *t == "documents" {
                        docs_to_index.push(row);
                    }
                } else {
                    repo::put_raw(&tx, &s, t, &row)?;
                }
            }
        }
        // chunks + search text for imported documents
        let dmeta = s.any_table("documents")?;
        for d in docs_to_index {
            let id = d.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let mut st = tx.prepare("SELECT version, page, text FROM document_pages WHERE document_id = ? ORDER BY version, page")?;
            let pages: Vec<(i64, i64, String)> = st.query_map([&id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
            drop(st);
            let mut idx = 0i64;
            for (v, p, text) in pages {
                for ch in crate::docs::chunk_text(&text, crate::docs::CHUNK_TARGET, crate::docs::CHUNK_OVERLAP) {
                    tx.execute(
                        "INSERT INTO document_chunks (id, document_id, version, page, idx, start_char, end_char, text) VALUES (?,?,?,?,?,?,?,?)",
                        params![uuid(), id, v, p, idx, ch.start as i64, ch.end as i64, ch.text],
                    )?;
                    idx += 1;
                }
            }
            if let Some(row) = repo::get_row(&tx, dmeta, &rusqlite::types::Value::Text(id))? {
                crate::index::after_write(&tx, dmeta, &row)?;
            }
        }
        tx.commit()?;
        Ok(created)
    })?;
    i.logs.log("info", "cases", "case imported");
    Ok(Value::Object(created))
}
