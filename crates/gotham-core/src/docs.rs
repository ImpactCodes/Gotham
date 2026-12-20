//! Document import (hash, duplicate detection, versioned storage, page text, chunks with UTF-16
//! offsets, FTS) and chunk retrieval for RAG.

use crate::error::{CoreError, Result};
use crate::repo::{self, Ctx};
use crate::util::{b64_decode, b64_encode, now_ms, safe_ext, sha256_hex, sz_variants, uuid, Obj};
use crate::Inner;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use unicode_normalization::UnicodeNormalization;

pub const MAX_FILE_BYTES: usize = 80 * 1024 * 1024;
pub const CHUNK_TARGET: usize = 1200;
pub const CHUNK_OVERLAP: usize = 150;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDocument {
    pub file_name: String,
    #[serde(default)]
    pub mime: String,
    pub data_base64: String,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub meta: Option<Value>,
    #[serde(default)]
    pub pages: Vec<String>,
    pub document_id: Option<String>,
    pub note: Option<String>,
    pub case_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocRef {
    pub document_id: String,
    pub version: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChunkQuery {
    pub text: String,
    pub document_ids: Option<Vec<String>>,
    pub case_id: Option<String>,
    pub limit: Option<i64>,
}

/// A chunk of a page: UTF-16 offsets [start, end) and the exact text slice.
#[derive(Debug, Clone, PartialEq)]
pub struct Chunk {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

fn is_sentence_end(c: char) -> bool {
    matches!(c, '.' | '!' | '?' | '…' | '。' | '！' | '？' | ';')
}

/// Split page text into ~`target` character chunks on paragraph/sentence/word boundaries with
/// `overlap` characters of overlap. Offsets are UTF-16 code units (JS string indices).
pub fn chunk_text(text: &str, target: usize, overlap: usize) -> Vec<Chunk> {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    // utf16 offset of each char index (n+1 entries)
    let mut u16off = Vec::with_capacity(n + 1);
    let mut acc = 0usize;
    for c in &chars {
        u16off.push(acc);
        acc += c.len_utf16();
    }
    u16off.push(acc);
    let mut out = vec![];
    let mut start = 0usize;
    while start < n {
        // skip leading whitespace
        while start < n && chars[start].is_whitespace() {
            start += 1;
        }
        if start >= n {
            break;
        }
        let hard_end = (start + target).min(n);
        let mut end = hard_end;
        if hard_end < n {
            let min = start + target / 2;
            let mut found = None;
            // paragraph break
            for k in (min..hard_end).rev() {
                if chars[k] == '\n' && k > 0 && chars[k - 1] == '\n' {
                    found = Some(k + 1);
                    break;
                }
            }
            // sentence end followed by whitespace
            if found.is_none() {
                for k in (min..hard_end).rev() {
                    if is_sentence_end(chars[k]) && k + 1 < n && chars[k + 1].is_whitespace() {
                        found = Some(k + 1);
                        break;
                    }
                }
            }
            // single line break / whitespace
            if found.is_none() {
                for k in (min..hard_end).rev() {
                    if chars[k].is_whitespace() {
                        found = Some(k);
                        break;
                    }
                }
            }
            end = found.unwrap_or(hard_end);
        }
        // trim trailing whitespace inside the chunk
        let mut e = end;
        while e > start && chars[e - 1].is_whitespace() {
            e -= 1;
        }
        if e > start {
            out.push(Chunk { start: u16off[start], end: u16off[e], text: chars[start..e].iter().collect() });
        }
        if end >= n {
            break;
        }
        // next chunk starts `overlap` chars before the end, on a word boundary
        let mut next = end.saturating_sub(overlap).max(start + 1);
        if next < end {
            let mut k = next;
            while k < end && !chars[k - 1].is_whitespace() {
                k += 1;
            }
            next = if k < end { k } else { next };
        }
        start = next;
    }
    out
}

fn documents_dir(i: &Inner) -> PathBuf {
    i.data_dir.join("documents")
}

/// The only form of a stored file name: `<sha256>.<ext>` as `store_file` writes it. Anything else could leave the
/// documents folder: under Windows `join("C:x")` replaces the base path (drive-relative path), `..`, `/`, `\` climb (review 3).
pub fn valid_stored_name(n: &str) -> bool {
    let Some((h, e)) = n.split_once('.') else { return false };
    h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()) && !e.is_empty() && e.len() <= 10 && e.chars().all(|c| c.is_ascii_alphanumeric())
}

/// Refuses a stored name that is not `<sha256>.<ext>`.
pub fn check_stored_name(n: &str) -> Result<()> {
    if valid_stored_name(n) {
        Ok(())
    } else {
        Err(CoreError::invalid(format!("invalid stored file name {:?}: expected <sha256>.<ext>", n.chars().take(80).collect::<String>())))
    }
}

/// Store the original file as `<sha256>.<ext>` (atomic write; never uses the user's file name).
fn store_file(i: &Inner, sha: &str, ext: &str, bytes: &[u8]) -> Result<String> {
    let dir = documents_dir(i);
    std::fs::create_dir_all(&dir)?;
    let stored = format!("{sha}.{ext}");
    let path = dir.join(&stored);
    if !path.exists() {
        let tmp = dir.join(format!(".{}.tmp", uuid()));
        std::fs::write(&tmp, bytes)?;
        if let Err(e) = std::fs::rename(&tmp, &path) {
            let _ = std::fs::remove_file(&tmp);
            if !path.exists() {
                return Err(e.into());
            }
        }
    }
    Ok(stored)
}

fn insert_pages_and_chunks(conn: &Connection, doc_id: &str, version: i64, pages: &[String]) -> Result<(usize, usize)> {
    let mut chunks = 0;
    let mut text_len = 0;
    let mut pst = conn.prepare_cached("INSERT OR REPLACE INTO document_pages (document_id, version, page, text) VALUES (?,?,?,?)")?;
    let mut cst = conn.prepare_cached(
        "INSERT INTO document_chunks (id, document_id, version, page, idx, start_char, end_char, text) VALUES (?,?,?,?,?,?,?,?)",
    )?;
    let mut idx = 0i64;
    for (p, text) in pages.iter().enumerate() {
        let page = p as i64 + 1;
        pst.execute(params![doc_id, version, page, text])?;
        text_len += crate::util::utf16_len(text);
        for c in chunk_text(text, CHUNK_TARGET, CHUNK_OVERLAP) {
            cst.execute(params![uuid(), doc_id, version, page, idx, c.start as i64, c.end as i64, c.text])?;
            idx += 1;
            chunks += 1;
        }
    }
    Ok((chunks, text_len))
}

pub fn import(i: &Inner, a: ImportDocument) -> Result<Value> {
    let bytes = b64_decode(&a.data_base64)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(CoreError::invalid(format!("file too large ({} MB, max 80 MB)", bytes.len() / 1_048_576)));
    }
    if a.pages.len() > 20_000 {
        return Err(CoreError::invalid("too many pages (max 20000)"));
    }
    let sha = sha256_hex(&bytes);
    let ext = safe_ext(&a.file_name, &a.mime);
    let file_name: String = crate::util::sanitize_file_name(&a.file_name);
    let mime = if a.mime.trim().is_empty() { "application/octet-stream".to_string() } else { a.mime.trim().to_string() };
    let schema = i.schema();

    // duplicate check before writing anything
    let dup: Option<(String, i64)> = i.db.read(|c| {
        Ok(match &a.document_id {
            None => c
                .query_row("SELECT id, current_version FROM documents WHERE sha256 = ? ORDER BY created_at LIMIT 1", [&sha], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?,
            Some(id) => c
                .query_row("SELECT id, current_version FROM documents WHERE id = ? AND sha256 = ?", params![id, sha], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?,
        })
    })?;
    if let Some((dup_id, ver)) = dup {
        if let Some(case_id) = &a.case_id {
            let title = a.title.clone().unwrap_or_else(|| file_name.clone());
            i.db.write(|c| {
                let tx = c.transaction()?;
                let ctx = Ctx::new(&schema, Some("user"), None);
                add_case_item(&tx, &ctx, case_id, "document", &dup_id, &title)?;
                tx.commit()?;
                Ok(())
            })?;
        }
        return Ok(json!({ "documentId": dup_id, "version": ver, "duplicateOf": dup_id, "chunks": 0 }));
    }

    let stored = store_file(i, &sha, &ext, &bytes)?;
    let now = now_ms();
    let meta_text: Option<String> = a.meta.as_ref().filter(|m| !m.is_null()).map(|m| m.to_string());
    let has_text = a.pages.iter().any(|p| !p.trim().is_empty());
    let (doc_id, version, chunks) = i.db.write(|c| {
        let tx = c.transaction()?;
        let ctx = Ctx::new(&schema, Some("user"), None);
        let (doc_id, version) = match &a.document_id {
            Some(id) => {
                let cur: i64 = tx
                    .query_row("SELECT current_version FROM documents WHERE id = ?", [id], |r| r.get(0))
                    .optional()?
                    .ok_or_else(|| CoreError::not_found(format!("document {id} not found")))?;
                let v = tx.query_row("SELECT max(version) FROM document_versions WHERE document_id = ?", [id], |r| r.get::<_, Option<i64>>(0))?.unwrap_or(cur).max(cur) + 1;
                (id.clone(), v)
            }
            None => (uuid(), 1),
        };
        if version == 1 {
            let mut row = Obj::new();
            row.insert("id".into(), json!(doc_id));
            row.insert("title".into(), json!(a.title.clone().filter(|t| !t.trim().is_empty()).unwrap_or_else(|| {
                std::path::Path::new(&file_name).file_stem().and_then(|s| s.to_str()).unwrap_or(&file_name).to_string()
            })));
            row.insert("file_name".into(), json!(file_name));
            row.insert("mime".into(), json!(mime));
            row.insert("size".into(), json!(bytes.len()));
            row.insert("sha256".into(), json!(sha));
            row.insert("lang".into(), json!(a.lang));
            row.insert("current_version".into(), json!(1));
            row.insert("page_count".into(), json!(a.pages.len()));
            row.insert("status".into(), json!(if has_text { "indexed" } else { "no_text" }));
            row.insert("meta_json".into(), a.meta.clone().unwrap_or(json!({})));
            let created = repo::upsert(&tx, &ctx, "documents", row)?;
            let (chunks, text_len) = insert_pages_and_chunks(&tx, &doc_id, 1, &a.pages)?;
            tx.execute(
                "INSERT INTO document_versions (id, document_id, version, sha256, file_name, stored_name, size, text_len, page_count, note, created_at, mime, lang, meta_json)
                 VALUES (?,?,1,?,?,?,?,?,?,?,?,?,?,?)",
                params![uuid(), doc_id, sha, file_name, stored, bytes.len() as i64, text_len as i64, a.pages.len() as i64, a.note, now, mime, a.lang, meta_text.clone().unwrap_or_else(|| "{}".into())],
            )?;
            // index again now that the page text exists
            crate::index::after_write(&tx, schema.any_table("documents")?, &created)?;
            if let Some(case_id) = &a.case_id {
                let title = created.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
                add_case_item(&tx, &ctx, case_id, "document", &doc_id, &title)?;
            }
            tx.commit()?;
            Ok((doc_id, 1, chunks))
        } else {
            let (chunks, text_len) = insert_pages_and_chunks(&tx, &doc_id, version, &a.pages)?;
            // Type, language and metadata belong to the version. What the import does not say is carried over
            // from the document, so every version row is complete and the document keeps describing its current one.
            let (doc_lang, doc_meta): (Option<String>, Option<String>) =
                tx.query_row("SELECT lang, meta_json FROM documents WHERE id = ?", [&doc_id], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let lang = a.lang.clone().filter(|l| !l.trim().is_empty()).or(doc_lang);
            let meta_text = meta_text.clone().or(doc_meta);
            tx.execute(
                "INSERT INTO document_versions (id, document_id, version, sha256, file_name, stored_name, size, text_len, page_count, note, created_at, mime, lang, meta_json)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                params![uuid(), doc_id, version, sha, file_name, stored, bytes.len() as i64, text_len as i64, a.pages.len() as i64, a.note, now, mime, lang, meta_text],
            )?;
            let mut upd = Obj::new();
            upd.insert("id".into(), json!(doc_id));
            upd.insert("current_version".into(), json!(version));
            upd.insert("sha256".into(), json!(sha));
            upd.insert("size".into(), json!(bytes.len()));
            upd.insert("file_name".into(), json!(file_name));
            upd.insert("mime".into(), json!(mime));
            upd.insert("page_count".into(), json!(a.pages.len()));
            upd.insert("status".into(), json!(if has_text { "indexed" } else { "no_text" }));
            if let Some(l) = a.lang.clone().filter(|l| !l.trim().is_empty()) {
                upd.insert("lang".into(), json!(l));
            }
            if let Some(m) = a.meta.clone().filter(|m| !m.is_null()) {
                upd.insert("meta_json".into(), m);
            }
            if let Some(t) = a.title.clone().filter(|t| !t.trim().is_empty()) {
                upd.insert("title".into(), json!(t));
            }
            repo::upsert(&tx, &ctx, "documents", upd)?;
            if let Some(case_id) = &a.case_id {
                let title: String = tx.query_row("SELECT title FROM documents WHERE id = ?", [&doc_id], |r| r.get(0))?;
                add_case_item(&tx, &ctx, case_id, "document", &doc_id, &title)?;
            }
            tx.commit()?;
            Ok((doc_id, version, chunks))
        }
    })?;
    i.logs.log("info", "docs", &format!("imported document version {version} ({chunks} chunks)"));
    Ok(json!({ "documentId": doc_id, "version": version, "duplicateOf": Value::Null, "chunks": chunks }))
}

/// Add an item to a case unless it is already there (audited).
pub fn add_case_item(conn: &Connection, ctx: &Ctx, case_id: &str, kind: &str, ref_id: &str, label: &str) -> Result<()> {
    let exists: Option<String> = conn
        .query_row("SELECT id FROM case_items WHERE case_id = ? AND kind = ? AND ref_id = ?", params![case_id, kind, ref_id], |r| r.get(0))
        .optional()?;
    if exists.is_some() {
        return Ok(());
    }
    let mut row = Obj::new();
    row.insert("case_id".into(), json!(case_id));
    row.insert("kind".into(), json!(kind));
    row.insert("ref_id".into(), json!(ref_id));
    row.insert("label".into(), json!(label));
    repo::upsert(conn, ctx, "case_items", row)?;
    Ok(())
}

fn resolve_version(c: &Connection, doc: &str, v: Option<i64>) -> Result<i64> {
    match v {
        Some(v) => Ok(v),
        None => c
            .query_row("SELECT current_version FROM documents WHERE id = ?", [doc], |r| r.get(0))
            .optional()?
            .ok_or_else(|| CoreError::not_found(format!("document {doc} not found"))),
    }
}

pub fn pages(i: &Inner, a: DocRef) -> Result<Value> {
    i.db.read(|c| {
        let v = resolve_version(c, &a.document_id, a.version)?;
        let mut st = c.prepare_cached("SELECT page, text FROM document_pages WHERE document_id = ? AND version = ? ORDER BY page")?;
        let rows = st.query_map(params![a.document_id, v], |r| Ok(json!({ "page": r.get::<_, i64>(0)?, "text": r.get::<_, String>(1)? })))?;
        Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
    })
}

/// MIME type for a stored file when the version does not know its own (versions written before schema 2).
fn mime_of_ext(stored_name: &str) -> Option<&'static str> {
    Some(match stored_name.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "html" | "htm" => "text/html",
        "md" => "text/markdown",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "doc" => "application/msword",
        "xls" => "application/vnd.ms-excel",
        "zip" => "application/zip",
        "eml" => "message/rfc822",
        _ => return None,
    })
}

pub fn file(i: &Inner, a: DocRef) -> Result<Value> {
    let (stored, name, version_mime, document_mime, is_current) = i.db.read(|c| {
        let v = resolve_version(c, &a.document_id, a.version)?;
        c.query_row(
            "SELECT v.stored_name, v.file_name, v.mime, d.mime, d.current_version = v.version FROM document_versions v
             JOIN documents d ON d.id = v.document_id WHERE v.document_id = ? AND v.version = ?",
            params![a.document_id, v],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?, r.get::<_, bool>(4)?)),
        )
        .optional()?
        .ok_or_else(|| CoreError::not_found("document version not found"))
    })?;
    // stored names are generated by us, but never trust the DB blindly
    check_stored_name(&stored)?;
    let bytes = std::fs::read(documents_dir(i).join(&stored)).map_err(|_| CoreError::not_found("original file is missing"))?;
    // the type of this version; the document's type is that of its current version only
    let mime = version_mime
        .filter(|m| !m.trim().is_empty())
        .or_else(|| is_current.then(|| document_mime.clone()))
        .or_else(|| mime_of_ext(&stored).map(String::from))
        .unwrap_or_else(|| "application/octet-stream".into());
    Ok(json!({ "fileName": name, "mime": mime, "dataBase64": b64_encode(&bytes) }))
}

const STOP_WORDS: &[&str] = &[
    // German
    "der", "die", "das", "den", "dem", "des", "ein", "eine", "einer", "eines", "einem", "einen", "und", "oder", "aber", "doch", "nicht",
    "kein", "keine", "ist", "sind", "war", "waren", "wird", "werden", "wurde", "wurden", "hat", "haben", "hatte", "hatten", "sein",
    "bin", "bist", "seid", "ich", "du", "er", "sie", "es", "wir", "ihr", "mich", "mir", "dich", "dir", "sich", "uns", "euch", "ihnen",
    "ihm", "ihn", "mit", "von", "vom", "zu", "zum", "zur", "auf", "aus", "bei", "nach", "seit", "über", "unter", "vor", "für", "gegen",
    "ohne", "um", "an", "am", "im", "in", "ins", "als", "wie", "wo", "was", "wer", "wann", "warum", "wieso", "weshalb", "welche",
    "welcher", "welches", "welchen", "dass", "daß", "ob", "wenn", "weil", "auch", "noch", "nur", "schon", "sehr", "so", "dann", "denn",
    "da", "hier", "dort", "diese", "dieser", "dieses", "diesem", "diesen", "jene", "alle", "allem", "allen", "aller", "mehr", "man",
    "kann", "können", "könnte", "muss", "müssen", "soll", "sollen", "sollte", "will", "wollen", "gibt", "gab", "etwa", "bitte",
    "zwischen", "durch", "bis", "sowie", "beim", "habe", "hast", "mein", "meine", "dein", "deine", "unser", "unsere",
    // English
    "the", "a", "an", "and", "or", "but", "not", "no", "is", "are", "was", "were", "be", "been", "being", "has", "have", "had", "do",
    "does", "did", "i", "you", "he", "she", "it", "we", "they", "me", "him", "her", "us", "them", "my", "your", "his", "its", "our",
    "their", "of", "to", "in", "on", "at", "by", "for", "with", "from", "into", "about", "over", "under", "as", "than", "then", "that",
    "this", "these", "those", "what", "which", "who", "whom", "when", "where", "why", "how", "if", "so", "too", "very", "can", "could",
    "should", "would", "will", "shall", "may", "might", "must", "there", "here", "all", "any", "some", "more", "most", "other", "such",
    "only", "own", "same", "just", "also", "please", "tell", "show", "give", "between", "does", "did",
];

/// Question → FTS5 query: stop words dropped, terms OR-combined, prefix match for words ≥ 5 chars.
/// Decomposed umlauts are composed first, ß and ss count as the same letter (findings 14 and 15).
pub fn question_to_fts(text: &str) -> Option<String> {
    let text: String = text.nfc().collect();
    let mut terms: Vec<String> = vec![];
    for w in text.split(|c: char| !c.is_alphanumeric()) {
        let w = w.to_lowercase();
        if w.chars().count() < 2 || STOP_WORDS.contains(&w.as_str()) || terms.iter().any(|t| t == &w) {
            continue;
        }
        terms.push(w);
        if terms.len() >= 32 {
            break;
        }
    }
    if terms.is_empty() {
        return None;
    }
    Some(
        terms
            .iter()
            .flat_map(|t| {
                let star = if t.chars().count() >= 5 { "*" } else { "" };
                sz_variants(t).into_iter().map(move |v| format!("\"{v}\"{star}"))
            })
            .collect::<Vec<_>>()
            .join(" OR "),
    )
}

pub fn search_chunks(i: &Inner, a: ChunkQuery) -> Result<Value> {
    let Some(m) = question_to_fts(&a.text) else { return Ok(json!([])) };
    let limit = a.limit.unwrap_or(8).clamp(1, 200);
    let mut conds = vec!["chunks_fts MATCH ?".to_string()];
    let mut params: Vec<SqlValue> = vec![SqlValue::Text(m)];
    if let Some(ids) = &a.document_ids {
        if ids.is_empty() {
            return Ok(json!([]));
        }
        conds.push(format!("c.document_id IN ({})", vec!["?"; ids.len()].join(",")));
        params.extend(ids.iter().map(|x| SqlValue::Text(x.clone())));
    }
    if let Some(case) = &a.case_id {
        conds.push("c.document_id IN (SELECT ref_id FROM case_items WHERE case_id = ? AND kind = 'document')".into());
        params.push(SqlValue::Text(case.clone()));
    }
    let sql = format!(
        "SELECT c.id, c.document_id, d.title, c.version, c.page, c.start_char, c.end_char, c.text, bm25(chunks_fts) AS s
         FROM chunks_fts JOIN document_chunks c ON c.rid = chunks_fts.rowid
         JOIN documents d ON d.id = c.document_id AND d.current_version = c.version
         WHERE {} ORDER BY s LIMIT {limit}",
        conds.join(" AND ")
    );
    i.db.read(|c| {
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(params), |r| {
            Ok(json!({
                "id": r.get::<_, String>(0)?, "documentId": r.get::<_, String>(1)?, "documentTitle": r.get::<_, String>(2)?,
                "version": r.get::<_, i64>(3)?, "page": r.get::<_, i64>(4)?, "startChar": r.get::<_, i64>(5)?, "endChar": r.get::<_, i64>(6)?,
                "text": r.get::<_, String>(7)?, "score": -r.get::<_, f64>(8)?,
            }))
        })?;
        Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chunks_cover_text() {
        let para = "Das ist ein Satz über Müller. 😀 Noch ein Satz! ".repeat(60);
        let text = format!("{para}\n\n{para}");
        let chunks = chunk_text(&text, 1200, 150);
        assert!(chunks.len() > 2);
        let u16: Vec<u16> = text.encode_utf16().collect();
        for c in &chunks {
            assert_eq!(String::from_utf16(&u16[c.start..c.end]).unwrap(), c.text);
            assert!(c.text.chars().count() <= 1200);
        }
        assert_eq!(chunks.last().unwrap().end, text.trim_end().encode_utf16().count());
    }
    #[test]
    fn question() {
        assert_eq!(question_to_fts("Wer ist der Geschäftsführer der Firma?").unwrap(), "\"geschäftsführer\"* OR \"firma\"*");
        assert!(question_to_fts("der die das").is_none());
        assert_eq!(question_to_fts("Hauptstrasse, Fu\u{308}hrung").unwrap(), "\"hauptstrasse\"* OR \"hauptstraße\"* OR \"führung\"*");
    }
}
