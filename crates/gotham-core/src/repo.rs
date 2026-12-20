//! Generic repository over whitelisted tables: bound parameters only, partial upserts,
//! audit entries (before/after) for research tables, cascade capture for undo, search-index upkeep.

use crate::error::{CoreError, Result};
use crate::schema::{json_to_sql, key_to_sql, read_row, scalar_to_sql, validate_ident, Schema, TableMeta};
use crate::util::{now_ms, norm_name, uuid, Obj};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::cell::Cell;

pub const DEFAULT_LIMIT: i64 = 500;
pub const MAX_LIMIT: i64 = 50_000;

#[derive(Debug, Deserialize)]
pub struct OrderBy {
    pub col: String,
    #[serde(default)]
    pub desc: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListQuery {
    pub table: String,
    #[serde(default, rename = "where")]
    pub where_: Vec<Value>,
    #[serde(default)]
    pub order_by: Vec<OrderBy>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// Write context: who changes what, grouped for undo.
pub struct Ctx<'a> {
    pub schema: &'a Schema,
    pub actor: String,
    pub group: String,
    /// write audit entries for audited tables
    pub audit: bool,
    redo_cleared: Cell<bool>,
}

impl<'a> Ctx<'a> {
    pub fn new(schema: &'a Schema, actor: Option<&str>, group: Option<&str>) -> Ctx<'a> {
        let actor = match actor {
            Some("ai") => "ai",
            Some("system") => "system",
            _ => "user",
        };
        Ctx {
            schema,
            actor: actor.to_string(),
            group: group.filter(|g| !g.is_empty()).map(|g| g.to_string()).unwrap_or_else(uuid),
            audit: true,
            redo_cleared: Cell::new(false),
        }
    }
    pub fn system(schema: &'a Schema) -> Ctx<'a> {
        let mut c = Ctx::new(schema, Some("system"), None);
        c.audit = false;
        c
    }
}

pub fn build_where(meta: &TableMeta, wh: &[Value]) -> Result<(String, Vec<SqlValue>)> {
    let mut parts = Vec::new();
    let mut params = Vec::new();
    for w in wh {
        let arr = w.as_array().ok_or_else(|| CoreError::invalid("where entries must be [column, op, value?]"))?;
        let col = arr.first().and_then(|v| v.as_str()).ok_or_else(|| CoreError::invalid("where: column missing"))?;
        let op = arr.get(1).and_then(|v| v.as_str()).ok_or_else(|| CoreError::invalid("where: operator missing"))?;
        validate_ident(meta, col)?;
        let val = arr.get(2).cloned().unwrap_or(Value::Null);
        let c = format!("\"{col}\"");
        match op.to_ascii_lowercase().as_str() {
            o @ ("=" | "!=" | "<" | "<=" | ">" | ">=") => {
                if val.is_null() {
                    parts.push(if o == "!=" { format!("{c} IS NOT NULL") } else if o == "=" { format!("{c} IS NULL") } else { "0".into() });
                } else {
                    parts.push(format!("{c} {o} ?"));
                    params.push(where_value(&val)?);
                }
            }
            "like" => {
                parts.push(format!("{c} LIKE ?"));
                params.push(where_value(&val)?);
            }
            "in" => {
                let list = val.as_array().ok_or_else(|| CoreError::invalid("where 'in' expects an array"))?;
                if list.len() > 10_000 {
                    return Err(CoreError::invalid("where 'in' list too long (max 10000)"));
                }
                if list.is_empty() {
                    parts.push("0".into());
                } else {
                    parts.push(format!("{c} IN ({})", vec!["?"; list.len()].join(",")));
                    for v in list {
                        params.push(where_value(v)?);
                    }
                }
            }
            "isnull" => parts.push(format!("{c} IS NULL")),
            "notnull" => parts.push(format!("{c} IS NOT NULL")),
            other => return Err(CoreError::invalid(format!("unknown operator {other}"))),
        }
    }
    let sql = if parts.is_empty() { String::new() } else { format!(" WHERE {}", parts.join(" AND ")) };
    Ok((sql, params))
}

fn where_value(v: &Value) -> Result<SqlValue> {
    match v {
        Value::Array(_) | Value::Object(_) => Ok(SqlValue::Text(serde_json::to_string(v)?)),
        _ => scalar_to_sql(v).map_err(CoreError::invalid),
    }
}

pub fn list(conn: &Connection, schema: &Schema, q: &ListQuery) -> Result<Vec<Value>> {
    let meta = schema.table(&q.table)?;
    let (wsql, params) = build_where(meta, &q.where_)?;
    let mut order = Vec::new();
    for o in &q.order_by {
        validate_ident(meta, &o.col)?;
        order.push(format!("\"{}\" {}", o.col, if o.desc { "DESC" } else { "ASC" }));
    }
    let limit = q.limit.unwrap_or(DEFAULT_LIMIT).clamp(0, MAX_LIMIT);
    let offset = q.offset.unwrap_or(0).max(0);
    let sql = format!(
        "SELECT {} FROM \"{}\"{}{} LIMIT {} OFFSET {}",
        meta.select_list(),
        meta.name,
        wsql,
        if order.is_empty() { String::new() } else { format!(" ORDER BY {}", order.join(", ")) },
        limit,
        offset
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(params_from_iter(params), |r| read_row(meta, r))?;
    let mut out = Vec::new();
    for r in rows {
        out.push(Value::Object(r?));
    }
    Ok(out)
}

pub fn count(conn: &Connection, schema: &Schema, table: &str, wh: &[Value]) -> Result<i64> {
    let meta = schema.table(table)?;
    let (wsql, params) = build_where(meta, wh)?;
    let sql = format!("SELECT count(*) FROM \"{}\"{}", meta.name, wsql);
    Ok(conn.query_row(&sql, params_from_iter(params), |r| r.get(0))?)
}

pub fn get_row(conn: &Connection, meta: &TableMeta, key: &SqlValue) -> Result<Option<Obj>> {
    let sql = format!("SELECT {} FROM \"{}\" WHERE \"{}\" = ?", meta.select_list(), meta.name, meta.key);
    let mut stmt = conn.prepare_cached(&sql)?;
    let mut rows = stmt.query([key])?;
    match rows.next()? {
        Some(r) => Ok(Some(read_row(meta, r)?)),
        None => Ok(None),
    }
}

pub fn get(conn: &Connection, schema: &Schema, table: &str, id: &Value) -> Result<Option<Obj>> {
    let meta = schema.table(table)?;
    get_row(conn, meta, &key_to_sql(meta, id)?)
}

/// Human-readable label of a row for audit entries.
pub fn display_of(row: &Obj) -> String {
    for k in ["name", "title", "label", "case_no", "quote", "key", "predicate", "type", "id"] {
        if let Some(s) = row.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            let mut s: String = s.chars().take(80).collect();
            if s.len() < row.get(k).and_then(|v| v.as_str()).map(|x| x.len()).unwrap_or(0) {
                s.push('…');
            }
            return s;
        }
    }
    String::new()
}

fn case_id_of(meta: &TableMeta, row: &Obj) -> Option<String> {
    if meta.name == "cases" {
        return row.get("id").and_then(|v| v.as_str()).map(String::from);
    }
    row.get("case_id").and_then(|v| v.as_str()).map(String::from)
}

#[allow(clippy::too_many_arguments)]
pub fn write_audit(
    conn: &Connection,
    ctx: &Ctx,
    action: &str,
    meta: &TableMeta,
    row_id: &str,
    label: &str,
    before: Option<&Value>,
    after: Option<&Value>,
    case_id: Option<String>,
) -> Result<()> {
    if ctx.actor == "user" && !ctx.redo_cleared.get() {
        // A new user change invalidates the redo stack.
        conn.prepare_cached("UPDATE audit_logs SET undone = 2 WHERE undone = 1")?.execute([])?;
        ctx.redo_cleared.set(true);
    }
    conn.prepare_cached(
        "INSERT INTO audit_logs (at, actor, action, table_name, row_id, case_id, label, before_json, after_json, group_id)
         VALUES (?,?,?,?,?,?,?,?,?,?)",
    )?
    .execute(rusqlite::params![
        now_ms(),
        ctx.actor,
        action,
        meta.name,
        row_id,
        case_id,
        label,
        before.map(|v| v.to_string()),
        after.map(|v| v.to_string()),
        ctx.group
    ])?;
    Ok(())
}

fn row_key_string(meta: &TableMeta, row: &Obj) -> String {
    if meta.name == "document_pages" {
        return format!(
            "{}:{}:{}",
            row.get("document_id").and_then(|v| v.as_str()).unwrap_or(""),
            row.get("version").cloned().unwrap_or(Value::Null),
            row.get("page").cloned().unwrap_or(Value::Null)
        );
    }
    match row.get(&meta.key) {
        Some(Value::String(s)) => s.clone(),
        Some(v) => v.to_string(),
        None => String::new(),
    }
}

/// Values `relationships.status` may hold. The graph queries only know these; anything else would hide the row.
pub const RELATIONSHIP_STATUS: &[&str] = &["confirmed", "proposed", "rejected"];

/// Rules for writing a relationship (N10):
/// - `status` must be one of `RELATIONSHIP_STATUS`.
/// - An end that names an entity merged into another one is moved to that entity, where the graph looks for it.
///   If both ends are the same entity only because of that, the write is refused.
/// - A new relationship without `origin` gets that of its writer (`ai`, `import` for the system, else `manual`), and
///   without `status` only one made by hand counts as confirmed. The column defaults would call everything
///   "confirmed by hand".
fn prepare_relationship(conn: &Connection, ctx: &Ctx, row: &mut Obj, existing: Option<&Obj>) -> Result<()> {
    if let Some(status) = row.get("status").filter(|v| !v.is_null())
        && !status.as_str().is_some_and(|s| RELATIONSHIP_STATUS.contains(&s)) {
            return Err(CoreError::invalid(format!("relationship status must be one of {}, not {status}", RELATIONSHIP_STATUS.join(", "))));
        }
    let mut moved = false;
    for end in ["from_id", "to_id"] {
        let Some(id) = row.get(end).and_then(|v| v.as_str()).map(String::from) else { continue };
        if let Some(survivor) = crate::graph::resolve_merged(conn, &id)?.filter(|s| *s != id) {
            row.insert(end.into(), Value::String(survivor));
            moved = true;
        }
    }
    if moved {
        let end = |k: &str| row.get(k).or_else(|| existing.and_then(|e| e.get(k))).and_then(|v| v.as_str());
        if let (Some(from), Some(to)) = (end("from_id"), end("to_id"))
            && from == to {
                return Err(CoreError::conflict("both ends of the relationship are the same entity since they were merged").with_detail(json!({ "entityId": from })));
            }
    }
    if existing.is_none() {
        let given = |k: &str| row.get(k).and_then(|v| v.as_str()).map(String::from);
        let origin = given("origin").unwrap_or_else(|| {
            match ctx.actor.as_str() {
                "ai" => "ai",
                "system" => "import",
                _ => "manual",
            }
            .to_string()
        });
        if given("status").is_none() {
            row.insert("status".into(), json!(if origin == "manual" { "confirmed" } else { "proposed" }));
        }
        row.insert("origin".into(), Value::String(origin));
    }
    Ok(())
}

/// Columns whose values the core uses as file names: only the form the core writes itself (review 3).
fn check_file_columns(table: &str, row: &Obj) -> Result<()> {
    if table == "document_versions"
        && let Some(v) = row.get("stored_name")
    {
        crate::docs::check_stored_name(v.as_str().unwrap_or(""))?;
    }
    Ok(())
}

/// Insert or partially update a row. Returns the full stored row.
pub fn upsert(conn: &Connection, ctx: &Ctx, table: &str, mut row: Obj) -> Result<Obj> {
    let meta = ctx.schema.table(table)?;
    for k in row.keys() {
        validate_ident(meta, k)?;
    }
    check_file_columns(table, &row)?;
    let now = now_ms();
    let key_val = row.get(&meta.key).filter(|v| !v.is_null()).cloned();
    let existing = match &key_val {
        Some(k) => get_row(conn, meta, &key_to_sql(meta, k)?)?,
        None => None,
    };
    if meta.name == "entities"
        && let Some(name) = row.get("name").and_then(|v| v.as_str()) {
            let n = norm_name(name);
            row.insert("norm_name".into(), Value::String(n));
        }
    if meta.name == "relationships" {
        prepare_relationship(conn, ctx, &mut row, existing.as_ref())?;
    }
    if meta.name == "sources" && meta.has("enabled_by") && row.contains_key("enabled") && !row.contains_key("enabled_by") {
        // Who switched the source (migration 004): a user's choice stays, anything else follows the app's default
        row.insert("enabled_by".into(), Value::String(ctx.actor.clone()));
    }
    if let Some(ex) = &existing {
        // ---- partial update
        row.remove(&meta.key);
        if meta.name == "sources" {
            // request counters are owned by the network layer
            row.remove("requests_today");
            row.remove("requests_day");
        }
        for k in ["created_at", "added_at"] {
            row.remove(k);
        }
        if meta.has("updated_at") {
            row.insert("updated_at".into(), json!(now));
        }
        let key_sql = key_to_sql(meta, key_val.as_ref().unwrap())?;
        if !row.is_empty() {
            let mut sets = Vec::new();
            let mut params = Vec::new();
            for (k, v) in &row {
                let col = meta.col(k).unwrap();
                sets.push(format!("\"{k}\" = ?"));
                params.push(json_to_sql(col, v)?);
            }
            params.push(key_sql.clone());
            let sql = format!("UPDATE \"{}\" SET {} WHERE \"{}\" = ?", meta.name, sets.join(", "), meta.key);
            conn.prepare_cached(&sql)?.execute(params_from_iter(params))?;
        }
        let after = get_row(conn, meta, &key_sql)?.ok_or_else(|| CoreError::db("row vanished during update"))?;
        if ctx.audit && meta.audited && &after != ex {
            let label = format!("update {}: {}", meta.name, display_of(&after));
            write_audit(
                conn,
                ctx,
                "update",
                meta,
                &row_key_string(meta, &after),
                &label,
                Some(&Value::Object(ex.clone())),
                Some(&Value::Object(after.clone())),
                case_id_of(meta, &after),
            )?;
        }
        crate::index::after_write(conn, meta, &after)?;
        Ok(after)
    } else {
        // ---- insert
        if key_val.is_none() && !meta.key_is_int {
            if meta.name == "events" {
                return Err(CoreError::invalid("events need an id \"<source_id>:<native_id>\""));
            }
            row.insert(meta.key.clone(), Value::String(uuid()));
        }
        for c in &meta.columns {
            if matches!(c.name.as_str(), "created_at" | "updated_at" | "added_at" | "at" | "fetched_at")
                && c.notnull
                && !c.has_default
                && row.get(&c.name).is_none_or(|v| v.is_null())
            {
                row.insert(c.name.clone(), json!(now));
            }
        }
        if meta.name == "events" && row.get("first_seen_at").is_none_or(|v| v.is_null()) {
            // the first sighting is the first fetch (see events::upsert_many)
            let fetched = row.get("fetched_at").cloned().unwrap_or(json!(now));
            row.insert("first_seen_at".into(), fetched);
        }
        if meta.name == "events" && row.get("last_seen_at").is_none_or(|v| v.is_null()) {
            let fetched = row.get("fetched_at").cloned().unwrap_or(json!(now));
            row.insert("last_seen_at".into(), fetched);
        }
        let mut cols = Vec::new();
        let mut params = Vec::new();
        for (k, v) in &row {
            let col = meta.col(k).unwrap();
            cols.push(format!("\"{k}\""));
            params.push(json_to_sql(col, v)?);
        }
        let sql = format!(
            "INSERT INTO \"{}\" ({}) VALUES ({})",
            meta.name,
            cols.join(", "),
            vec!["?"; cols.len()].join(", ")
        );
        conn.prepare_cached(&sql)?.execute(params_from_iter(params))?;
        let key_sql = match row.get(&meta.key) {
            Some(k) => key_to_sql(meta, k)?,
            None => SqlValue::Integer(conn.last_insert_rowid()),
        };
        let after = get_row(conn, meta, &key_sql)?.ok_or_else(|| CoreError::db("inserted row not found"))?;
        if ctx.audit && meta.audited {
            let label = format!("create {}: {}", meta.name, display_of(&after));
            write_audit(
                conn,
                ctx,
                "insert",
                meta,
                &row_key_string(meta, &after),
                &label,
                None,
                Some(&Value::Object(after.clone())),
                case_id_of(meta, &after),
            )?;
        }
        crate::index::after_write(conn, meta, &after)?;
        Ok(after)
    }
}

/// Rows that `ON DELETE CASCADE` would remove together with `row`, deepest descendants first.
pub fn collect_cascade(conn: &Connection, schema: &Schema, table: &str, row: &Obj, out: &mut Vec<(String, Obj)>) -> Result<()> {
    let Some(children) = schema.cascades.get(table) else { return Ok(()) };
    for ch in children {
        let Some(pv) = row.get(&ch.parent_column) else { continue };
        let Ok(cmeta) = schema.any_table(&ch.table) else { continue };
        let sql = format!("SELECT {} FROM \"{}\" WHERE \"{}\" = ?", cmeta.select_list(), cmeta.name, ch.column);
        let mut stmt = conn.prepare_cached(&sql)?;
        let rows: Vec<Obj> = stmt
            .query_map([scalar_to_sql(pv).map_err(CoreError::invalid)?], |r| read_row(cmeta, r))?
            .collect::<rusqlite::Result<_>>()?;
        for r in rows {
            collect_cascade(conn, schema, &ch.table, &r, out)?;
            out.push((ch.table.clone(), r));
        }
    }
    Ok(())
}

pub fn delete(conn: &Connection, ctx: &Ctx, table: &str, id: &Value) -> Result<usize> {
    let meta = ctx.schema.table(table)?;
    let key = key_to_sql(meta, id)?;
    delete_by_key(conn, ctx, meta, &key)
}

/// Findings (`evidence`) that lose their purpose when the entity `id` goes, with the relationships that cascade with it:
/// every target a finding names (`entity_id`, `relationship_id`, `claim_id`) is among the deleted rows, and no property
/// of another object cites it as its evidence. Where a finding was found (document, article, event, source record, url)
/// is no target; documents, claims, notes and cases stay as they are. Must run before the entity row is deleted.
fn orphaned_evidence(conn: &Connection, schema: &Schema, id: &SqlValue) -> Result<Vec<Obj>> {
    let meta = schema.table("evidence")?;
    let sql = format!(
        "SELECT {cols} FROM evidence
         WHERE claim_id IS NULL
           AND (entity_id IS NOT NULL OR relationship_id IS NOT NULL)
           AND (entity_id IS NULL OR entity_id = ?1)
           AND (relationship_id IS NULL OR relationship_id IN (SELECT id FROM relationships WHERE from_id = ?1 OR to_id = ?1))
           AND NOT EXISTS (SELECT 1 FROM entity_properties p WHERE p.evidence_id = evidence.id AND p.entity_id IS NOT ?1)
         ORDER BY rowid",
        cols = meta.select_list()
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map([id], |r| read_row(meta, r))?.collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

fn delete_by_key(conn: &Connection, ctx: &Ctx, meta: &TableMeta, key: &SqlValue) -> Result<usize> {
    let Some(before) = get_row(conn, meta, key)? else { return Ok(0) };
    // FIX2: an object's own findings go with it, in the same undo step
    let findings = if meta.name == "entities" { orphaned_evidence(conn, ctx.schema, key)? } else { Vec::new() };
    let emeta = if findings.is_empty() { None } else { Some(ctx.schema.table("evidence")?) };
    if ctx.audit && meta.audited {
        let mut kids = Vec::new();
        collect_cascade(conn, ctx.schema, &meta.name, &before, &mut kids)?;
        let label = format!("delete {}: {}", meta.name, display_of(&before));
        for (t, r) in &kids {
            let cm = ctx.schema.any_table(t)?;
            write_audit(conn, ctx, "delete", cm, &row_key_string(cm, r), &label, Some(&Value::Object(r.clone())), None, case_id_of(cm, r))?;
        }
        if let Some(em) = emeta {
            for r in &findings {
                write_audit(conn, ctx, "delete", em, &row_key_string(em, r), &label, Some(&Value::Object(r.clone())), None, None)?;
            }
        }
        write_audit(
            conn,
            ctx,
            "delete",
            meta,
            &row_key_string(meta, &before),
            &label,
            Some(&Value::Object(before.clone())),
            None,
            case_id_of(meta, &before),
        )?;
    }
    if let Some(em) = emeta {
        let mut stmt = conn.prepare_cached("DELETE FROM evidence WHERE id = ?")?;
        for r in &findings {
            stmt.execute([key_to_sql(em, r.get("id").unwrap_or(&Value::Null))?])?;
        }
    }
    let n = conn
        .prepare_cached(&format!("DELETE FROM \"{}\" WHERE \"{}\" = ?", meta.name, meta.key))?
        .execute([key])?;
    Ok(n)
}

pub fn delete_where(conn: &Connection, ctx: &Ctx, table: &str, wh: &[Value]) -> Result<usize> {
    if wh.is_empty() {
        return Err(CoreError::invalid("delete_where needs at least one condition"));
    }
    let meta = ctx.schema.table(table)?;
    let (wsql, params) = build_where(meta, wh)?;
    // entities always go one by one: their own findings go along (see `orphaned_evidence`)
    if (ctx.audit && meta.audited) || meta.name == "entities" {
        let sql = format!("SELECT \"{}\" FROM \"{}\"{}", meta.key, meta.name, wsql);
        let keys: Vec<SqlValue> = conn
            .prepare(&sql)?
            .query_map(params_from_iter(params), |r| r.get::<_, SqlValue>(0))?
            .collect::<rusqlite::Result<_>>()?;
        let mut n = 0;
        for k in keys {
            n += delete_by_key(conn, ctx, meta, &k)?;
        }
        Ok(n)
    } else {
        let sql = format!("DELETE FROM \"{}\"{}", meta.name, wsql);
        Ok(conn.execute(&sql, params_from_iter(params))?)
    }
}

/// Write a complete row as-is (used by undo/redo, unmerge, imports). Unknown columns are ignored.
pub fn put_raw(conn: &Connection, schema: &Schema, table: &str, row: &Obj) -> Result<()> {
    let meta = schema.any_table(table)?;
    check_file_columns(table, row)?;
    let mut cols = Vec::new();
    let mut params = Vec::new();
    for c in &meta.columns {
        if let Some(v) = row.get(&c.name) {
            cols.push(format!("\"{}\"", c.name));
            params.push(json_to_sql(c, v)?);
        }
    }
    if cols.is_empty() {
        return Ok(());
    }
    let conflict = if meta.repo {
        let updates: Vec<String> = cols
            .iter()
            .filter(|c| c.trim_matches('"') != meta.key)
            .map(|c| format!("{c} = excluded.{c}"))
            .collect();
        if updates.is_empty() {
            format!(" ON CONFLICT(\"{}\") DO NOTHING", meta.key)
        } else {
            format!(" ON CONFLICT(\"{}\") DO UPDATE SET {}", meta.key, updates.join(", "))
        }
    } else {
        " ON CONFLICT DO NOTHING".to_string()
    };
    let sql = format!(
        "INSERT INTO \"{}\" ({}) VALUES ({}){}",
        meta.name,
        cols.join(", "),
        vec!["?"; cols.len()].join(", "),
        conflict
    );
    conn.prepare_cached(&sql)?.execute(params_from_iter(params))?;
    if let Some(after) = get_row(conn, meta, &row_key_sql(meta, row)?)? {
        crate::index::after_write(conn, meta, &after)?;
    }
    Ok(())
}

fn row_key_sql(meta: &TableMeta, row: &Obj) -> Result<SqlValue> {
    let v = row.get(&meta.key).ok_or_else(|| CoreError::invalid(format!("row for {} lacks key {}", meta.name, meta.key)))?;
    if meta.repo {
        key_to_sql(meta, v)
    } else {
        scalar_to_sql(v).map_err(CoreError::invalid)
    }
}

/// Delete one row by key without auditing (undo/redo internals).
pub fn delete_raw(conn: &Connection, schema: &Schema, table: &str, key: &Value) -> Result<usize> {
    let meta = schema.any_table(table)?;
    let k = if meta.repo { key_to_sql(meta, key)? } else { scalar_to_sql(key).map_err(CoreError::invalid)? };
    Ok(conn
        .prepare_cached(&format!("DELETE FROM \"{}\" WHERE \"{}\" = ?", meta.name, meta.key))?
        .execute([k])?)
}
