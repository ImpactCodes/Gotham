//! Upkeep of the unified search index (`search_docs` + FTS5/trigram via triggers) and the events R-tree.

use crate::error::Result;
use crate::schema::TableMeta;
use crate::util::Obj;
use rusqlite::{params, Connection};
use serde_json::Value;

/// Bytes of text one search document holds. Longer documents are marked `truncated`; the search then reads
/// their chunks as well (search.rs, `deep_documents`), so nothing is unsearchable.
const MAX_BODY: usize = 400_000;

pub fn kind_of_table(table: &str) -> Option<&'static str> {
    Some(match table {
        "entities" => "entity",
        "documents" => "document",
        "news_articles" => "article",
        "events" => "event",
        "cases" => "case",
        "notes" => "note",
        "locations" => "location",
        "reports" => "report",
        _ => return None,
    })
}

#[derive(Default)]
pub struct SearchDoc {
    pub kind: &'static str,
    pub ref_id: String,
    pub title: String,
    /// Original text only.
    pub body: String,
    /// AI-written text (summaries). Indexed in its own column so that a hit in it can be told apart.
    pub ai: String,
    /// `body` holds only the beginning of the text.
    pub truncated: bool,
    /// What `at` is: "event", "published", "seen" (first fetch), "updated" or "created".
    pub at_kind: Option<&'static str>,
    pub type_: Option<String>,
    pub source: Option<String>,
    pub country: Option<String>,
    pub place: Option<String>,
    pub at: Option<i64>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

fn s(o: &Obj, k: &str) -> Option<String> {
    match o.get(k) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}
fn i(o: &Obj, k: &str) -> Option<i64> {
    o.get(k).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
}
fn f(o: &Obj, k: &str) -> Option<f64> {
    o.get(k).and_then(|v| v.as_f64())
}

/// Collect all string leaves of a JSON value (for report/alias bodies).
pub fn json_text(v: &Value, out: &mut String) {
    match v {
        Value::String(s) => {
            if !out.is_empty() {
                out.push(' ');
            }
            out.push_str(s);
        }
        Value::Array(a) => a.iter().for_each(|x| json_text(x, out)),
        Value::Object(o) => o.values().for_each(|x| json_text(x, out)),
        _ => {}
    }
}

fn join(parts: &[Option<String>]) -> String {
    parts.iter().flatten().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join("\n")
}

/// Cut to MAX_BODY bytes on a character boundary. True when something was cut off.
fn cap(mut s: String) -> (String, bool) {
    let cut = s.len() > MAX_BODY;
    if cut {
        let mut end = MAX_BODY;
        while !s.is_char_boundary(end) {
            end -= 1;
        }
        s.truncate(end);
    }
    (s, cut)
}

/// Time of an event for search and time axis: when it happened, else when it was published, else when it
/// was first seen. Never the latest fetch, which moves with every refresh.
pub fn event_time(event: Option<i64>, published: Option<i64>, first_seen: Option<i64>) -> (Option<i64>, Option<&'static str>) {
    match (event, published, first_seen) {
        (Some(t), _, _) => (Some(t), Some("event")),
        (None, Some(t), _) => (Some(t), Some("published")),
        (None, None, Some(t)) => (Some(t), Some("seen")),
        (None, None, None) => (None, None),
    }
}

pub fn doc_for(conn: &Connection, table: &str, r: &Obj) -> Result<Option<SearchDoc>> {
    let Some(kind) = kind_of_table(table) else { return Ok(None) };
    let id = s(r, "id").unwrap_or_default();
    let d = match kind {
        "entity" => {
            if r.get("merged_into").is_some_and(|v| !v.is_null()) {
                return Ok(None);
            }
            let mut aliases = String::new();
            if let Some(a) = r.get("aliases_json") {
                json_text(a, &mut aliases);
            }
            let mut ext = String::new();
            if let Some(a) = r.get("external_ids_json") {
                json_text(a, &mut ext);
            }
            SearchDoc {
                kind,
                ref_id: id,
                title: s(r, "name").unwrap_or_default(),
                body: join(&[Some(aliases), s(r, "description"), Some(ext)]),
                ai: s(r, "ai_summary").unwrap_or_default(),
                type_: s(r, "type"),
                source: s(r, "origin"),
                country: s(r, "country"),
                at: i(r, "updated_at"),
                at_kind: Some("updated"),
                lat: f(r, "lat"),
                lon: f(r, "lon"),
                ..Default::default()
            }
        }
        "document" => {
            let version = i(r, "current_version").unwrap_or(1);
            let mut body = String::new();
            let mut stmt = conn.prepare_cached("SELECT text FROM document_pages WHERE document_id = ? AND version = ? ORDER BY page")?;
            let mut rows = stmt.query(params![id, version])?;
            while let Some(row) = rows.next()? {
                let t: String = row.get(0)?;
                body.push_str(&t);
                body.push('\n');
                if body.len() > MAX_BODY {
                    break; // the cut below marks the document; reading further pages would only cost memory
                }
            }
            let mut tags = String::new();
            if let Some(t) = r.get("tags_json") {
                json_text(t, &mut tags);
            }
            let (body, truncated) = cap(join(&[Some(tags), s(r, "file_name"), Some(body)]));
            SearchDoc {
                kind,
                ref_id: id,
                title: s(r, "title").unwrap_or_default(),
                body,
                ai: s(r, "ai_summary").unwrap_or_default(),
                truncated,
                type_: s(r, "mime"),
                source: s(r, "file_name"),
                at: i(r, "created_at"),
                at_kind: Some("created"),
                ..Default::default()
            }
        }
        "article" => SearchDoc {
            kind,
            ref_id: id,
            title: s(r, "title").unwrap_or_default(),
            body: s(r, "summary").unwrap_or_default(),
            ai: s(r, "ai_summary").unwrap_or_default(),
            type_: s(r, "category"),
            source: s(r, "publisher"),
            country: s(r, "country"),
            place: s(r, "place").or_else(|| s(r, "region")),
            at: i(r, "published_at"),
            at_kind: Some("published"),
            lat: f(r, "lat"),
            lon: f(r, "lon"),
            ..Default::default()
        },
        "event" => {
            let (at, at_kind) = event_time(i(r, "event_time"), i(r, "published_at"), i(r, "first_seen_at").or_else(|| i(r, "fetched_at")));
            SearchDoc {
                kind,
                ref_id: id,
                title: s(r, "title").unwrap_or_default(),
                body: s(r, "summary").unwrap_or_default(),
                type_: s(r, "type"),
                source: s(r, "source_id"),
                country: s(r, "country"),
                place: s(r, "region"),
                at,
                at_kind,
                lat: f(r, "lat"),
                lon: f(r, "lon"),
                ..Default::default()
            }
        }
        "case" => {
            let mut tags = String::new();
            if let Some(t) = r.get("tags_json") {
                json_text(t, &mut tags);
            }
            SearchDoc {
                kind,
                ref_id: id,
                title: s(r, "title").unwrap_or_default(),
                body: join(&[s(r, "case_no"), s(r, "description"), s(r, "question"), Some(tags)]),
                type_: s(r, "status"),
                at: i(r, "updated_at"),
                at_kind: Some("updated"),
                ..Default::default()
            }
        }
        "note" => {
            let body = s(r, "body").unwrap_or_default();
            let title = s(r, "title").unwrap_or_else(|| body.chars().take(80).collect());
            SearchDoc {
                kind,
                ref_id: id,
                title,
                body,
                type_: s(r, "kind"),
                at: i(r, "updated_at"),
                at_kind: Some("updated"),
                ..Default::default()
            }
        }
        "location" => SearchDoc {
            kind,
            ref_id: id,
            title: s(r, "name").unwrap_or_default(),
            body: join(&[s(r, "address"), s(r, "note")]),
            type_: s(r, "kind"),
            place: s(r, "address"),
            at: i(r, "updated_at"),
            at_kind: Some("updated"),
            lat: f(r, "lat"),
            lon: f(r, "lon"),
            ..Default::default()
        },
        "report" => {
            let mut body = String::new();
            if let Some(c) = r.get("content_json") {
                json_text(c, &mut body);
            }
            let (body, truncated) = cap(body);
            SearchDoc {
                kind,
                ref_id: id,
                title: s(r, "title").unwrap_or_default(),
                body,
                // reports have no chunk index behind them: the mark only says that the end is not searchable
                truncated,
                at: i(r, "updated_at"),
                at_kind: Some("updated"),
                ..Default::default()
            }
        }
        _ => return Ok(None),
    };
    Ok(Some(d))
}

pub fn put_doc(conn: &Connection, d: &SearchDoc) -> Result<()> {
    conn.prepare_cached(
        "INSERT INTO search_docs (kind, ref_id, title, body, type, source, country, place, at, lat, lon, ai, truncated, at_kind)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)
         ON CONFLICT(kind, ref_id) DO UPDATE SET title=excluded.title, body=excluded.body, type=excluded.type,
           source=excluded.source, country=excluded.country, place=excluded.place, at=excluded.at, lat=excluded.lat, lon=excluded.lon,
           ai=excluded.ai, truncated=excluded.truncated, at_kind=excluded.at_kind",
    )?
    .execute(params![d.kind, d.ref_id, d.title, d.body, d.type_, d.source, d.country, d.place, d.at, d.lat, d.lon, d.ai, d.truncated, d.at_kind])?;
    Ok(())
}

pub fn remove(conn: &Connection, kind: &str, ref_id: &str) -> Result<()> {
    conn.prepare_cached("DELETE FROM search_docs WHERE kind = ? AND ref_id = ?")?.execute(params![kind, ref_id])?;
    Ok(())
}

/// Keep derived structures in sync after a row was written (search document, events R-tree).
pub fn after_write(conn: &Connection, meta: &TableMeta, row: &Obj) -> Result<()> {
    if meta.name == "events"
        && let Some(rid) = i(row, "rid") {
            sync_rtree(conn, rid, f(row, "lat"), f(row, "lon"), row.get("geometry_json"))?;
        }
    if let Some(kind) = kind_of_table(&meta.name) {
        match doc_for(conn, &meta.name, row)? {
            Some(d) => put_doc(conn, &d)?,
            None => remove(conn, kind, row.get("id").and_then(|v| v.as_str()).unwrap_or(""))?,
        }
    }
    Ok(())
}

/// Bounding box of a GeoJSON geometry (any nesting of coordinate arrays).
pub fn geometry_bbox(g: &Value) -> Option<(f64, f64, f64, f64)> {
    fn walk(v: &Value, bb: &mut Option<(f64, f64, f64, f64)>) {
        match v {
            Value::Array(a) if a.len() >= 2 && a[0].is_number() && a[1].is_number() => {
                let (x, y) = (a[0].as_f64().unwrap(), a[1].as_f64().unwrap());
                if x.is_finite() && y.is_finite() {
                    *bb = Some(match *bb {
                        None => (x, x, y, y),
                        Some((a0, a1, b0, b1)) => (a0.min(x), a1.max(x), b0.min(y), b1.max(y)),
                    });
                }
            }
            Value::Array(a) => a.iter().for_each(|x| walk(x, bb)),
            Value::Object(o) => {
                if let Some(c) = o.get("coordinates") {
                    walk(c, bb)
                }
                if let Some(gs) = o.get("geometries") {
                    walk(gs, bb)
                }
                if let Some(g) = o.get("geometry") {
                    walk(g, bb)
                }
                if let Some(fs) = o.get("features") {
                    walk(fs, bb)
                }
            }
            _ => {}
        }
    }
    let mut bb = None;
    walk(g, &mut bb);
    bb
}

pub fn sync_rtree(conn: &Connection, rid: i64, lat: Option<f64>, lon: Option<f64>, geom: Option<&Value>) -> Result<()> {
    let bbox = match (lat, lon) {
        (Some(la), Some(lo)) if la.is_finite() && lo.is_finite() => Some((lo, lo, la, la)),
        _ => geom.filter(|g| !g.is_null()).and_then(geometry_bbox),
    };
    match bbox {
        Some((x0, x1, y0, y1)) => {
            conn.prepare_cached("INSERT OR REPLACE INTO events_rtree (rid, min_lon, max_lon, min_lat, max_lat) VALUES (?,?,?,?,?)")?
                .execute(params![rid, x0, x1, y0, y1])?;
        }
        None => {
            conn.prepare_cached("DELETE FROM events_rtree WHERE rid = ?")?.execute([rid])?;
        }
    }
    Ok(())
}

/// Rebuild the whole search index from the source tables.
pub fn rebuild(conn: &Connection, schema: &crate::schema::Schema) -> Result<usize> {
    conn.execute("DELETE FROM search_docs", [])?;
    let mut n = 0;
    for table in ["entities", "documents", "news_articles", "events", "cases", "notes", "locations", "reports"] {
        let meta = schema.any_table(table)?;
        let sql = format!("SELECT {} FROM \"{}\"", meta.select_list(), table);
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| crate::schema::read_row(meta, r))?;
        for r in rows {
            let r = r?;
            if let Some(d) = doc_for(conn, table, &r)? {
                put_doc(conn, &d)?;
                n += 1;
            }
        }
    }
    conn.execute("INSERT INTO search_fts(search_fts) VALUES('rebuild')", [])?;
    conn.execute("INSERT INTO search_tri(search_tri) VALUES('rebuild')", [])?;
    Ok(n)
}
