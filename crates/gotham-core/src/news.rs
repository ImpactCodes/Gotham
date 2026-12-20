//! News articles (bulk upsert, volume buckets) and live traffic records.

use crate::error::{CoreError, Result};
use crate::index::{put_doc, SearchDoc};
use crate::schema::{json_to_sql, sql_to_json};
use crate::util::{now_ms, sha1_hex, Obj};
use crate::Inner;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Debug, Deserialize)]
pub struct UpsertArgs {
    pub articles: Vec<Obj>,
}

/// Normalised URL (lowercase host, no fragment, no tracking parameters, no trailing slash).
pub fn normalize_url(raw: &str) -> String {
    match url::Url::parse(raw.trim()) {
        Ok(mut u) => {
            u.set_fragment(None);
            let pairs: Vec<(String, String)> = u
                .query_pairs()
                .filter(|(k, _)| {
                    let k = k.to_ascii_lowercase();
                    !(k.starts_with("utm_") || matches!(k.as_str(), "fbclid" | "gclid" | "mc_cid" | "mc_eid" | "at_medium" | "at_campaign" | "wt_mc" | "ref"))
                })
                .map(|(k, v)| (k.into_owned(), v.into_owned()))
                .collect();
            if pairs.is_empty() {
                u.set_query(None);
            } else {
                u.query_pairs_mut().clear().extend_pairs(pairs);
            }
            let mut s = u.to_string();
            if s.ends_with('/') && u.path() != "/" && u.query().is_none() {
                s.pop();
            }
            if u.path() == "/" && u.query().is_none() {
                s = s.trim_end_matches('/').to_string();
            }
            s
        }
        Err(_) => raw.trim().to_string(),
    }
}

pub fn article_id(url: &str) -> String {
    sha1_hex(normalize_url(url).as_bytes())
}

fn s(o: &Obj, k: &str) -> Option<String> {
    o.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from)
}

fn set_default(r: &mut Obj, k: &str, v: Value) {
    if r.get(k).is_none_or(|x| x.is_null()) {
        r.insert(k.into(), v);
    }
}

pub fn upsert_many(i: &Inner, a: UpsertArgs) -> Result<Value> {
    let schema = i.schema();
    let meta = schema.any_table("news_articles")?.clone();
    let now = now_ms();
    let mut prepared: Vec<Obj> = Vec::with_capacity(a.articles.len());
    for mut r in a.articles {
        for k in r.keys() {
            crate::schema::validate_ident(&meta, k)?;
        }
        let url = s(&r, "url").ok_or_else(|| CoreError::invalid("news article without url"))?;
        if s(&r, "title").is_none() {
            return Err(CoreError::invalid("news article without title"));
        }
        if s(&r, "id").is_none() {
            r.insert("id".into(), Value::String(article_id(&url)));
        }
        prepared.push(r);
    }
    let (inserted, ids) = i.db.write(|c| {
        let tx = c.transaction()?;
        let mut ids = vec![];
        {
            let mut find = tx.prepare_cached("SELECT 1 FROM news_articles WHERE id = ?")?;
            for mut r in prepared {
                let id = s(&r, "id").unwrap();
                let exists: Option<i64> = find.query_row([&id], |x| x.get(0)).optional()?;
                if exists.is_none() {
                    // required columns get their default when missing or null
                    let feed = s(&r, "feed_id").unwrap_or_else(|| "manual".into());
                    set_default(&mut r, "feed_id", json!(feed.clone()));
                    set_default(&mut r, "publisher", json!(feed));
                    set_default(&mut r, "fetched_at", json!(now));
                    set_default(&mut r, "scope", json!("general"));
                    set_default(&mut r, "category", json!("general"));
                    set_default(&mut r, "priority", json!(0));
                    let fetched = r["fetched_at"].clone();
                    set_default(&mut r, "published_at", fetched);
                }
                let mut cols = vec![];
                let mut params: Vec<SqlValue> = vec![];
                for (k, v) in &r {
                    cols.push(format!("\"{k}\""));
                    params.push(json_to_sql(meta.col(k).unwrap(), v)?);
                }
                if exists.is_none() {
                    let sql = format!("INSERT INTO news_articles ({}) VALUES ({})", cols.join(","), vec!["?"; cols.len()].join(","));
                    tx.prepare_cached(&sql)?.execute(params_from_iter(params))?;
                    ids.push(id.clone());
                } else {
                    // Partial update. Null in a required column means "not delivered" and leaves the stored value;
                    // it used to fail the NOT NULL check and roll back the whole batch (finding 22).
                    let mut sets: Vec<String> = vec![];
                    let mut p2: Vec<SqlValue> = vec![];
                    for (k, v) in r.iter().filter(|(k, _)| k.as_str() != "id") {
                        let col = meta.col(k).unwrap();
                        if v.is_null() && col.notnull {
                            continue;
                        }
                        sets.push(format!("\"{k}\" = ?"));
                        p2.push(json_to_sql(col, v)?);
                    }
                    if !sets.is_empty() {
                        p2.push(SqlValue::Text(id.clone()));
                        tx.prepare_cached(&format!("UPDATE news_articles SET {} WHERE id = ?", sets.join(", ")))?.execute(params_from_iter(p2))?;
                    }
                }
                // re-read the row to index the stored state
                let row = crate::repo::get_row(&tx, &meta, &SqlValue::Text(id.clone()))?.unwrap_or_default();
                put_doc(
                    &tx,
                    &SearchDoc {
                        kind: "article",
                        ref_id: id,
                        title: s(&row, "title").unwrap_or_default(),
                        body: s(&row, "summary").unwrap_or_default(),
                        ai: s(&row, "ai_summary").unwrap_or_default(),
                        type_: s(&row, "category"),
                        source: s(&row, "publisher"),
                        country: s(&row, "country"),
                        place: s(&row, "place").or_else(|| s(&row, "region")),
                        at: row.get("published_at").and_then(|v| v.as_i64()),
                        at_kind: Some("published"),
                        lat: row.get("lat").and_then(|v| v.as_f64()),
                        lon: row.get("lon").and_then(|v| v.as_f64()),
                        ..Default::default()
                    },
                )?;
            }
        }
        tx.commit()?;
        Ok((ids.len(), ids))
    })?;
    Ok(json!({ "inserted": inserted, "insertedIds": ids }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeArgs {
    pub from: i64,
    pub to: i64,
    pub bucket_ms: i64,
    pub country: Option<String>,
    /// false: one row per bucket instead of one per bucket and country (default true)
    pub by_country: Option<bool>,
}

pub fn volume(i: &Inner, a: VolumeArgs) -> Result<Value> {
    if a.bucket_ms <= 0 || a.to <= a.from {
        return Err(CoreError::invalid("news.volume needs from < to and bucketMs > 0"));
    }
    if (a.to - a.from) / a.bucket_ms > 100_000 {
        return Err(CoreError::invalid("too many buckets (max 100000)"));
    }
    let mut params = vec![SqlValue::Integer(a.from), SqlValue::Integer(a.bucket_ms), SqlValue::Integer(a.from), SqlValue::Integer(a.to)];
    let mut extra = String::new();
    if let Some(c) = &a.country {
        extra = " AND upper(country) = upper(?)".into();
        params.push(SqlValue::Text(c.clone()));
    }
    // `n` counts articles, `stories` what they report: syndicated copies of one agency report share a
    // cluster_id and are one story (docs/ARCHITECTURE.md, "Zeit, Vertrauen, Herkunft"; finding 10).
    let by_country = a.by_country.unwrap_or(true);
    let (country_col, group) = if by_country { ("country", "b, country") } else { ("NULL", "b") };
    let sql = format!(
        "SELECT (published_at - ?) / ? AS b, {country_col}, count(*), count(DISTINCT publisher), count(DISTINCT COALESCE(cluster_id, id))
         FROM news_articles WHERE published_at >= ? AND published_at < ?{extra} GROUP BY {group} ORDER BY {group}"
    );
    i.db.read(|c| {
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(params), |r| {
            let b: i64 = r.get(0)?;
            Ok(json!({
                "t": a.from + b * a.bucket_ms, "country": r.get::<_, Option<String>>(1)?, "n": r.get::<_, i64>(2)?,
                "publishers": r.get::<_, i64>(3)?, "stories": r.get::<_, i64>(4)?,
            }))
        })?;
        Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
    })
}

// ───────────────────────────── traffic ─────────────────────────────

#[derive(Debug, Deserialize)]
pub struct TrafficRows {
    pub rows: Vec<Obj>,
}

const AVIATION: &[&str] = &["hex", "flight", "reg", "type", "lat", "lon", "alt_ft", "gs_kt", "track", "vr_fpm", "squawk", "seen_at", "source_id"];
const MARITIME: &[&str] = &["mmsi", "name", "lat", "lon", "sog_kt", "cog", "heading", "nav_status", "seen_at", "source_id"];

fn scalar(v: Option<&Value>) -> SqlValue {
    match v {
        None | Some(Value::Null) => SqlValue::Null,
        Some(Value::Number(n)) => n.as_i64().map(SqlValue::Integer).unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap_or(0.0))),
        Some(Value::String(s)) => SqlValue::Text(s.clone()),
        Some(Value::Bool(b)) => SqlValue::Integer(*b as i64),
        Some(other) => SqlValue::Text(other.to_string()),
    }
}

pub fn record_traffic(i: &Inner, aviation: bool, a: TrafficRows) -> Result<Value> {
    let (table, cols, key) = if aviation { ("aviation_records", AVIATION, "hex") } else { ("maritime_records", MARITIME, "mmsi") };
    let now = now_ms();
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({})",
        cols.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(","),
        vec!["?"; cols.len()].join(",")
    );
    let n = i.db.write(|c| {
        let tx = c.transaction()?;
        let mut n = 0;
        {
            let mut st = tx.prepare_cached(&sql)?;
            for r in &a.rows {
                let k = match r.get(key) {
                    Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_ascii_lowercase(),
                    Some(Value::Number(x)) => x.to_string(),
                    _ => continue,
                };
                let vals: Vec<SqlValue> = cols
                    .iter()
                    .map(|col| match *col {
                        c if c == key => SqlValue::Text(k.clone()),
                        "seen_at" => match scalar(r.get("seen_at")) {
                            SqlValue::Integer(x) => SqlValue::Integer(x),
                            SqlValue::Real(x) => SqlValue::Integer(x as i64),
                            _ => SqlValue::Integer(now),
                        },
                        "source_id" => match scalar(r.get("source_id")) {
                            SqlValue::Text(t) => SqlValue::Text(t),
                            _ => SqlValue::Text(String::new()),
                        },
                        other => scalar(r.get(other)),
                    })
                    .collect();
                st.execute(params_from_iter(vals))?;
                n += 1;
            }
        }
        tx.commit()?;
        Ok(n)
    })?;
    Ok(json!({ "count": n }))
}

pub fn track(i: &Inner, aviation: bool, key: &str, from: Option<i64>) -> Result<Value> {
    let (table, cols, kcol) = if aviation { ("aviation_records", AVIATION, "hex") } else { ("maritime_records", MARITIME, "mmsi") };
    let mut all = vec!["id"];
    all.extend_from_slice(cols);
    let sql = format!(
        "SELECT {} FROM {table} WHERE {kcol} = ? AND seen_at >= ? ORDER BY seen_at LIMIT 50000",
        all.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(",")
    );
    i.db.read(|c| {
        let mut st = c.prepare_cached(&sql)?;
        let rows = st.query_map(rusqlite::params![key.trim().to_ascii_lowercase(), from.unwrap_or(0)], |r| {
            let mut o = Obj::new();
            for (k, name) in all.iter().enumerate() {
                o.insert(name.to_string(), sql_to_json(r.get_ref(k)?, false));
            }
            Ok(Value::Object(o))
        })?;
        Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
    })
}
