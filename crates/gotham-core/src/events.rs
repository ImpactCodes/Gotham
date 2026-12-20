//! Map events: bulk upsert (fast path, no audit), R-tree backed queries, time histogram.

use crate::error::{CoreError, Result};
use crate::index::{after_write, event_time, put_doc, sync_rtree, SearchDoc};
use crate::repo::get_row;
use crate::schema::read_row;
use crate::util::now_ms;
use crate::Inner;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

/// One event as delivered by a source. Everything except id, layer, source and title is optional:
/// a field that is missing or null was "not delivered" and never overwrites a stored value.
/// `clear` names the fields the source has stopped delivering on purpose (N6): they are emptied.
#[derive(Debug, Deserialize)]
pub struct EventInput {
    pub id: String,
    pub layer_id: String,
    pub source_id: String,
    #[serde(rename = "type")]
    pub type_: Option<String>,
    pub title: String,
    pub summary: Option<String>,
    pub status: Option<String>,
    pub severity: Option<f64>,
    pub event_time: Option<f64>,
    pub published_at: Option<f64>,
    pub fetched_at: Option<f64>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub geometry_json: Option<Value>,
    pub country: Option<String>,
    pub region: Option<String>,
    pub url: Option<String>,
    pub group_key: Option<String>,
    pub props_json: Option<Value>,
    #[serde(default)]
    pub clear: Vec<String>,
}

/// Fields `clear` may name, with the statement that empties each. Columns that must hold a value get their
/// empty one; a position is a pair. Identity, title and the times kept by the core cannot be cleared.
const CLEARABLE: &[(&str, &str)] = &[
    ("summary", "UPDATE events SET summary = NULL WHERE rid = ?1"),
    ("status", "UPDATE events SET status = NULL WHERE rid = ?1"),
    ("severity", "UPDATE events SET severity = 0 WHERE rid = ?1"),
    ("type", "UPDATE events SET type = '' WHERE rid = ?1"),
    ("event_time", "UPDATE events SET event_time = NULL WHERE rid = ?1"),
    ("published_at", "UPDATE events SET published_at = NULL WHERE rid = ?1"),
    ("lat", "UPDATE events SET lat = NULL, lon = NULL WHERE rid = ?1"),
    ("lon", "UPDATE events SET lat = NULL, lon = NULL WHERE rid = ?1"),
    ("geometry_json", "UPDATE events SET geometry_json = NULL WHERE rid = ?1"),
    ("country", "UPDATE events SET country = NULL WHERE rid = ?1"),
    ("region", "UPDATE events SET region = NULL WHERE rid = ?1"),
    ("url", "UPDATE events SET url = NULL WHERE rid = ?1"),
    ("group_key", "UPDATE events SET group_key = NULL WHERE rid = ?1"),
    ("props_json", "UPDATE events SET props_json = '{}' WHERE rid = ?1"),
];

impl EventInput {
    /// Did this call deliver a value for the field? Then the value stands and `clear` does not apply.
    fn delivers(&self, field: &str) -> bool {
        match field {
            "summary" => self.summary.is_some(),
            "status" => self.status.is_some(),
            "severity" => self.severity.is_some_and(|s| s.is_finite()),
            "type" => self.type_.as_deref().is_some_and(|t| !t.is_empty()),
            "event_time" => self.event_time.is_some(),
            "published_at" => self.published_at.is_some(),
            "lat" | "lon" => coord(self.lat, 90.0).is_some() && coord(self.lon, 180.0).is_some(),
            "geometry_json" => self.geometry_json.as_ref().is_some_and(|g| !g.is_null()),
            "country" => self.country.is_some(),
            "region" => self.region.is_some(),
            "url" => self.url.is_some(),
            "group_key" => self.group_key.is_some(),
            "props_json" => self.props_json.as_ref().is_some_and(|g| !g.is_null()),
            _ => false,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct UpsertArgs {
    pub events: Vec<EventInput>,
}

fn coord(v: Option<f64>, lim: f64) -> Option<f64> {
    v.filter(|x| x.is_finite() && x.abs() <= lim)
}

/// Insert new events and refresh known ones.
/// - A refresh only changes what the source delivered this time (finding 9): a poorer answer for the same id
///   keeps place, country, severity and properties. Clearing a field on purpose goes through `repo.upsert`.
/// - A fetch older than the stored one changes nothing (`skipped`), except that it can move `first_seen_at` back.
/// - `first_seen_at` is set once; undated events are placed there, not at the latest fetch.
/// - `clear` empties the named fields unless the same call delivers a value for them. Without it a field can
///   only gain a value through this path, never lose one.
/// - A delivered event was seen: `last_seen_at` follows, and an event that had ended is open again.
pub fn upsert_many(i: &Inner, a: UpsertArgs) -> Result<Value> {
    for e in &a.events {
        if e.id.trim().is_empty() || e.layer_id.is_empty() || e.source_id.is_empty() {
            return Err(CoreError::invalid("events need id, layer_id and source_id"));
        }
        if let Some(bad) = e.clear.iter().find(|f| !CLEARABLE.iter().any(|(name, _)| name == f)) {
            let known: Vec<&str> = CLEARABLE.iter().map(|(name, _)| *name).collect();
            return Err(CoreError::invalid(format!("event {}: field {bad} cannot be cleared (allowed: {})", e.id, known.join(", "))));
        }
    }
    let now = now_ms();
    let schema = i.schema();
    let meta = schema.any_table("events")?;
    let (ins, upd, skipped) = i.db.write(|c| {
        let tx = c.transaction()?;
        let (mut ins, mut upd, mut skipped) = (0, 0, 0);
        {
            let mut find = tx.prepare_cached("SELECT rid, fetched_at FROM events WHERE id = ?")?;
            let mut insert = tx.prepare_cached(
                "INSERT INTO events (id, layer_id, source_id, type, title, summary, status, severity, event_time, published_at,
                   fetched_at, lat, lon, geometry_json, country, region, url, group_key, props_json, first_seen_at, last_seen_at)
                 VALUES (?1,?2,?3,COALESCE(?4,''),?5,?6,?7,COALESCE(?8,0),?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,COALESCE(?19,'{}'),?11,?11)",
            )?;
            let mut update = tx.prepare_cached(
                "UPDATE events SET layer_id=?2, source_id=?3, type=COALESCE(?4,type), title=?5, summary=COALESCE(?6,summary),
                   status=COALESCE(?7,status), severity=COALESCE(?8,severity), event_time=COALESCE(?9,event_time),
                   published_at=COALESCE(?10,published_at), fetched_at=?11, lat=COALESCE(?12,lat), lon=COALESCE(?13,lon),
                   geometry_json=COALESCE(?14,geometry_json), country=COALESCE(?15,country), region=COALESCE(?16,region),
                   url=COALESCE(?17,url), group_key=COALESCE(?18,group_key), props_json=COALESCE(?19,props_json),
                   first_seen_at=min(COALESCE(first_seen_at, fetched_at), ?11),
                   last_seen_at=max(COALESCE(last_seen_at, fetched_at), ?11),
                   ended_at=CASE WHEN ended_at <= ?11 THEN NULL ELSE ended_at END
                 WHERE rid = ?1",
            )?;
            let mut seen_earlier =
                tx.prepare_cached("UPDATE events SET first_seen_at = ?2 WHERE rid = ?1 AND COALESCE(first_seen_at, fetched_at) > ?2")?;
            for e in &a.events {
                // a position is a pair: half of one is not a position
                let (lat, lon) = match (coord(e.lat, 90.0), coord(e.lon, 180.0)) {
                    (Some(la), Some(lo)) => (Some(la), Some(lo)),
                    _ => (None, None),
                };
                let geom = e.geometry_json.as_ref().filter(|g| !g.is_null()).map(|g| g.to_string());
                let props = e.props_json.as_ref().filter(|g| !g.is_null()).map(|g| g.to_string());
                let sev = e.severity.filter(|s| s.is_finite()).map(|s| s.round() as i64);
                let et = e.event_time.map(|t| t as i64);
                let pa = e.published_at.map(|t| t as i64);
                let fa = e.fetched_at.map(|t| t as i64).unwrap_or(now);
                let ty = e.type_.as_deref().filter(|t| !t.is_empty());
                let existing: Option<(i64, i64)> = find.query_row([&e.id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
                match existing {
                    Some((rid, stored)) if fa < stored => {
                        skipped += 1;
                        if seen_earlier.execute(params![rid, fa])? == 0 {
                            continue; // nothing changed, the index is up to date
                        }
                    }
                    Some((rid, _)) => {
                        update.execute(params![
                            rid, e.layer_id, e.source_id, ty, e.title, e.summary, e.status, sev, et, pa, fa, lat, lon, geom, e.country,
                            e.region, e.url, e.group_key, props
                        ])?;
                        for (field, sql) in CLEARABLE {
                            if e.clear.iter().any(|f| f == field) && !e.delivers(field) {
                                tx.prepare_cached(sql)?.execute([rid])?;
                            }
                        }
                        upd += 1;
                    }
                    None => {
                        insert.execute(params![
                            e.id, e.layer_id, e.source_id, ty, e.title, e.summary, e.status, sev, et, pa, fa, lat, lon, geom, e.country,
                            e.region, e.url, e.group_key, props
                        ])?;
                        ins += 1;
                        // a new row is exactly what was delivered: index it without reading it back (bulk path)
                        let rid = tx.last_insert_rowid();
                        sync_rtree(&tx, rid, lat, lon, e.geometry_json.as_ref())?;
                        let (at, at_kind) = event_time(et, pa, Some(fa));
                        put_doc(
                            &tx,
                            &SearchDoc {
                                kind: "event",
                                ref_id: e.id.clone(),
                                title: e.title.clone(),
                                body: e.summary.clone().unwrap_or_default(),
                                type_: ty.map(String::from),
                                source: Some(e.source_id.clone()),
                                country: e.country.clone(),
                                place: e.region.clone(),
                                at,
                                at_kind,
                                lat,
                                lon,
                                ..Default::default()
                            },
                        )?;
                        continue;
                    }
                }
                // R-tree and search document follow the stored row, which may know more than this delivery
                if let Some(row) = get_row(&tx, meta, &SqlValue::Text(e.id.clone()))? {
                    after_write(&tx, meta, &row)?;
                }
            }
        }
        tx.commit()?;
        Ok((ins, upd, skipped))
    })?;
    Ok(json!({ "inserted": ins, "updated": upd, "skipped": skipped }))
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EventQuery {
    pub layer_ids: Option<Vec<String>>,
    pub from: Option<i64>,
    pub to: Option<i64>,
    pub bbox: Option<[f64; 4]>,
    pub min_severity: Option<i64>,
    pub country: Option<String>,
    pub group_key: Option<String>,
    pub limit: Option<i64>,
    /// true: only events that have not ended (`ended_at` is not set)
    pub open: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenGroup {
    pub source_id: String,
    /// Events of this source the fetch contained.
    pub ids: Vec<String>,
    /// Time of the fetch the list comes from.
    pub seen_at: f64,
    /// The list is everything the source currently has for this layer: the fetch succeeded, is not a stale
    /// copy and was not limited to a map section or a time window. Only then a missing event has ended.
    #[serde(default)]
    pub complete: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenArgs {
    pub layer_id: String,
    pub groups: Vec<SeenGroup>,
}

/// Book what a fetch listed (N6). Events are only written again when they change, so without this nothing
/// records that a warning is still in force, or that it has gone.
/// - Listed events: `last_seen_at` moves to the fetch, an ended event is open again and belongs to the layer
///   that lists it (several layers can show the same event of one source; whoever still has it keeps it).
/// - `complete` groups: open events of the layer and source that are not listed and were last seen before
///   this fetch get `ended_at`. Their last state stays as it is.
/// - A fetch older than what is stored changes nothing: it neither ends what was seen after it nor reopens
///   what ended after it.
pub fn mark_seen(i: &Inner, a: SeenArgs) -> Result<Value> {
    if a.layer_id.trim().is_empty() {
        return Err(CoreError::invalid("events.mark_seen needs a layerId"));
    }
    for g in &a.groups {
        if g.source_id.trim().is_empty() || !g.seen_at.is_finite() || g.seen_at < 1.0 {
            return Err(CoreError::invalid("events.mark_seen: every group needs a sourceId and the time of its fetch (seenAt)"));
        }
    }
    let (seen, ended, reopened) = i.db.write(|c| {
        let tx = c.transaction()?;
        let (mut seen, mut ended, mut reopened) = (0, 0, 0);
        {
            let mut reopen = tx.prepare_cached(
                "UPDATE events SET ended_at = NULL, layer_id = ?3 WHERE ended_at IS NOT NULL AND ended_at <= ?2 AND id IN (SELECT value FROM json_each(?1))",
            )?;
            let mut sight = tx.prepare_cached(
                "UPDATE events SET last_seen_at = ?2 WHERE COALESCE(last_seen_at, fetched_at) < ?2 AND id IN (SELECT value FROM json_each(?1))",
            )?;
            let mut end = tx.prepare_cached(
                "UPDATE events SET ended_at = ?2 WHERE layer_id = ?3 AND source_id = ?4 AND ended_at IS NULL
                   AND COALESCE(last_seen_at, fetched_at) < ?2 AND id NOT IN (SELECT value FROM json_each(?1))",
            )?;
            for g in &a.groups {
                let ids = serde_json::to_string(&g.ids)?;
                let at = g.seen_at as i64;
                reopened += reopen.execute(params![ids, at, a.layer_id])?;
                seen += sight.execute(params![ids, at])?;
                if g.complete {
                    ended += end.execute(params![ids, at, a.layer_id, g.source_id])?;
                }
            }
        }
        tx.commit()?;
        Ok((seen, ended, reopened))
    })?;
    Ok(json!({ "seen": seen, "ended": ended, "reopened": reopened }))
}

/// Place of an event on the time axis. Undated events sit at their first sighting; `fetched_at` only covers
/// rows written before `first_seen_at` existed.
const T: &str = "COALESCE(e.event_time, e.published_at, e.first_seen_at, e.fetched_at)";
/// The same for events that carry a time of their own.
const T_DATED: &str = "COALESCE(e.event_time, e.published_at)";

/// SQL fragment restricting events to a bbox via the R-tree (handles the antimeridian).
pub fn bbox_clause(b: &[f64; 4], params: &mut Vec<SqlValue>) -> Result<String> {
    let [w, s, e, n] = *b;
    if !(w.is_finite() && s.is_finite() && e.is_finite() && n.is_finite()) || s > n {
        return Err(CoreError::invalid("bbox must be [west, south, east, north]"));
    }
    let mut ranges = vec![];
    if w <= e {
        ranges.push((w, e));
    } else {
        ranges.push((w, 180.0));
        ranges.push((-180.0, e));
    }
    let mut parts = vec![];
    for (a, b2) in ranges {
        parts.push("(max_lon >= ? AND min_lon <= ? AND max_lat >= ? AND min_lat <= ?)".to_string());
        params.extend([SqlValue::Real(a), SqlValue::Real(b2), SqlValue::Real(s), SqlValue::Real(n)]);
    }
    Ok(format!("e.rid IN (SELECT rid FROM events_rtree WHERE {})", parts.join(" OR ")))
}

pub fn query(i: &Inner, q: EventQuery) -> Result<Value> {
    let schema = i.schema();
    let meta = schema.any_table("events")?;
    let mut conds = vec![];
    let mut params: Vec<SqlValue> = vec![];
    if let Some(l) = &q.layer_ids {
        if l.is_empty() {
            return Ok(json!([]));
        }
        conds.push(format!("e.layer_id IN ({})", vec!["?"; l.len()].join(",")));
        params.extend(l.iter().map(|x| SqlValue::Text(x.clone())));
    }
    if let Some(f) = q.from {
        conds.push(format!("{T} >= ?"));
        params.push(SqlValue::Integer(f));
    }
    if let Some(t) = q.to {
        conds.push(format!("{T} <= ?"));
        params.push(SqlValue::Integer(t));
    }
    if let Some(b) = &q.bbox {
        let c = bbox_clause(b, &mut params)?;
        conds.push(c);
    }
    if let Some(s) = q.min_severity {
        conds.push("e.severity >= ?".into());
        params.push(SqlValue::Integer(s));
    }
    if let Some(c) = &q.country {
        conds.push("upper(e.country) = upper(?)".into());
        params.push(SqlValue::Text(c.clone()));
    }
    if let Some(g) = &q.group_key {
        conds.push("e.group_key = ?".into());
        params.push(SqlValue::Text(g.clone()));
    }
    if q.open == Some(true) {
        conds.push("e.ended_at IS NULL".into());
    }
    let limit = q.limit.unwrap_or(5000).clamp(1, 50_000);
    let cols = meta.columns.iter().map(|c| format!("e.\"{}\"", c.name)).collect::<Vec<_>>().join(", ");
    let sql = format!(
        "SELECT {cols} FROM events e{} ORDER BY {T} DESC LIMIT {limit}",
        if conds.is_empty() { String::new() } else { format!(" WHERE {}", conds.join(" AND ")) }
    );
    i.db.read(|c| {
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(params), |r| read_row(meta, r))?;
        let mut out = vec![];
        for r in rows {
            out.push(Value::Object(r?));
        }
        Ok(Value::Array(out))
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistArgs {
    pub layer_ids: Option<Vec<String>>,
    pub from: i64,
    pub to: i64,
    pub buckets: i64,
    /// Also count events without event or publication time, at their first sighting. Off by default:
    /// the histogram is a time axis, and the fetch time is not when something happened.
    #[serde(default)]
    pub include_undated: bool,
}

pub fn histogram(i: &Inner, a: HistArgs) -> Result<Value> {
    if a.to <= a.from {
        return Err(CoreError::invalid("histogram: to must be greater than from"));
    }
    let buckets = a.buckets.clamp(1, 5000);
    let width = ((a.to - a.from) as f64 / buckets as f64).ceil().max(1.0) as i64;
    let mut params: Vec<SqlValue> = vec![SqlValue::Integer(a.from), SqlValue::Integer(width), SqlValue::Integer(a.from), SqlValue::Integer(a.to)];
    let mut layer = String::new();
    if let Some(l) = &a.layer_ids {
        if l.is_empty() {
            layer = " AND 0".into();
        } else {
            layer = format!(" AND e.layer_id IN ({})", vec!["?"; l.len()].join(","));
            params.extend(l.iter().map(|x| SqlValue::Text(x.clone())));
        }
    }
    let t = if a.include_undated { T } else { T_DATED };
    let sql = format!("SELECT ({t} - ?) / ? AS b, count(*) FROM events e WHERE {t} >= ? AND {t} < ?{layer} GROUP BY b");
    let counts: Vec<(i64, i64)> = i.db.read(|c| {
        let mut st = c.prepare(&sql)?;
        let rows = st.query_map(params_from_iter(params), |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    })?;
    let mut out: Vec<i64> = vec![0; buckets as usize];
    for (b, n) in counts {
        if b >= 0 && (b as usize) < out.len() {
            out[b as usize] += n;
        }
    }
    Ok(Value::Array(out.iter().enumerate().map(|(k, n)| json!({ "t": a.from + k as i64 * width, "n": n })).collect()))
}
