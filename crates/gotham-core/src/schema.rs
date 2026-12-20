//! Whitelisted tables and columns, validated against `PRAGMA table_info` at startup,
//! plus conversion between SQLite values and the JSON rows used over RPC.

use crate::error::{CoreError, Result};
use crate::util::{b64_encode, Obj};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::Connection;
use serde_json::{Number, Value};
use std::collections::HashMap;

/// Tables reachable through the generic repository (contracts.ts `TableName`).
pub const TABLES: &[&str] = &[
    "workspaces", "entities", "entity_properties", "relationships", "claims", "evidence", "merge_log", "events",
    "locations", "cases", "case_items", "notes", "documents", "document_versions", "annotations", "sources", "source_log",
    "source_records", "news_articles", "webcam_sources", "webcam_favorites", "camera_walls", "saved_searches",
    "search_history", "graph_layouts", "map_layouts", "map_layers", "watchlists", "alerts", "ai_conversations",
    "ai_messages", "ai_usage", "ai_cache", "ai_proposals", "reports", "audit_logs",
];

/// Research tables whose changes are written to audit_logs (undo/redo, history).
pub const AUDITED: &[&str] = &[
    "entities", "entity_properties", "relationships", "claims", "evidence", "cases", "case_items", "notes", "locations",
    "documents", "annotations", "watchlists", "graph_layouts", "map_layouts", "reports",
];

/// Internal tables that may appear as cascade children (documents → pages/chunks) but are not repo-writable.
const INTERNAL: &[&str] = &["document_pages", "document_chunks"];

/// Logical key column where it differs from the SQLite primary key.
fn key_override(table: &str) -> Option<&'static str> {
    match table {
        "events" => Some("id"),
        _ => None,
    }
}

#[derive(Debug, Clone)]
pub struct Column {
    pub name: String,
    pub notnull: bool,
    pub has_default: bool,
    pub is_json: bool,
}

#[derive(Debug, Clone)]
pub struct TableMeta {
    pub name: String,
    pub key: String,
    pub key_is_int: bool,
    pub columns: Vec<Column>,
    pub audited: bool,
    pub repo: bool,
}

impl TableMeta {
    pub fn has(&self, col: &str) -> bool {
        self.columns.iter().any(|c| c.name == col)
    }
    pub fn col(&self, col: &str) -> Option<&Column> {
        self.columns.iter().find(|c| c.name == col)
    }
    pub fn select_list(&self) -> String {
        self.columns.iter().map(|c| format!("\"{}\"", c.name)).collect::<Vec<_>>().join(", ")
    }
}

/// A child table referencing a parent with ON DELETE CASCADE.
#[derive(Debug, Clone)]
pub struct CascadeChild {
    pub table: String,
    pub column: String,
    pub parent_column: String,
}

#[derive(Debug, Clone)]
pub struct Schema {
    pub tables: HashMap<String, TableMeta>,
    pub cascades: HashMap<String, Vec<CascadeChild>>,
}

impl Schema {
    pub fn load(conn: &Connection) -> Result<Schema> {
        let mut tables = HashMap::new();
        let mut names: Vec<&str> = TABLES.to_vec();
        names.extend_from_slice(INTERNAL);
        for &t in &names {
            let mut stmt = conn.prepare(&format!("PRAGMA table_info(\"{t}\")"))?;
            let mut cols = Vec::new();
            let mut pk = None;
            let mut pk_type = String::new();
            let rows = stmt.query_map([], |r| {
                Ok((
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            })?;
            for row in rows {
                let (name, ty, notnull, default, pkn) = row?;
                if pkn == 1 {
                    pk = Some(name.clone());
                    pk_type = ty.to_ascii_uppercase();
                }
                cols.push(Column { is_json: name.ends_with("_json"), name, notnull: notnull != 0, has_default: default.is_some() });
            }
            if cols.is_empty() {
                return Err(CoreError::db(format!("whitelisted table {t} is missing from the schema")));
            }
            let (key, key_is_int) = match key_override(t) {
                Some(k) => (k.to_string(), false),
                None => {
                    let k = pk.ok_or_else(|| CoreError::db(format!("table {t} has no primary key")))?;
                    (k, pk_type == "INTEGER")
                }
            };
            tables.insert(
                t.to_string(),
                TableMeta {
                    name: t.to_string(),
                    key,
                    key_is_int,
                    columns: cols,
                    audited: AUDITED.contains(&t),
                    repo: TABLES.contains(&t),
                },
            );
        }
        // ON DELETE CASCADE relations between known tables.
        let mut cascades: HashMap<String, Vec<CascadeChild>> = HashMap::new();
        for &t in &names {
            let mut stmt = conn.prepare(&format!("PRAGMA foreign_key_list(\"{t}\")"))?;
            let rows = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, String>(6)?))
            })?;
            for row in rows {
                let (parent, from, to, on_delete) = row?;
                if on_delete.eq_ignore_ascii_case("CASCADE") {
                    let parent_column = to.unwrap_or_else(|| "id".into());
                    cascades.entry(parent).or_default().push(CascadeChild { table: t.to_string(), column: from, parent_column });
                }
            }
        }
        Ok(Schema { tables, cascades })
    }

    /// Repo-visible table (rejects internal tables and unknown names).
    pub fn table(&self, name: &str) -> Result<&TableMeta> {
        self.tables
            .get(name)
            .filter(|m| m.repo)
            .ok_or_else(|| CoreError::invalid(format!("unknown table: {name}")))
    }

    pub fn any_table(&self, name: &str) -> Result<&TableMeta> {
        self.tables.get(name).ok_or_else(|| CoreError::invalid(format!("unknown table: {name}")))
    }
}

/// SQLite value → JSON (json columns parsed, blobs as base64).
pub fn sql_to_json(v: ValueRef<'_>, is_json: bool) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(i.into()),
        ValueRef::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        ValueRef::Text(t) => {
            let s = String::from_utf8_lossy(t);
            if is_json {
                serde_json::from_str(&s).unwrap_or_else(|_| Value::String(s.into_owned()))
            } else {
                Value::String(s.into_owned())
            }
        }
        ValueRef::Blob(b) => Value::String(b64_encode(b)),
    }
}

/// Read a full row selected with `meta.select_list()`.
pub fn read_row(meta: &TableMeta, r: &rusqlite::Row<'_>) -> rusqlite::Result<Obj> {
    let mut o = Obj::with_capacity(meta.columns.len());
    for (i, c) in meta.columns.iter().enumerate() {
        o.insert(c.name.clone(), sql_to_json(r.get_ref(i)?, c.is_json));
    }
    Ok(o)
}

/// JSON → SQLite value for a column.
pub fn json_to_sql(col: &Column, v: &Value) -> Result<SqlValue> {
    if col.is_json {
        return Ok(match v {
            Value::Null => SqlValue::Null,
            other => SqlValue::Text(serde_json::to_string(other)?),
        });
    }
    scalar_to_sql(v).map_err(|m| CoreError::invalid(format!("column {}: {m}", col.name)))
}

pub fn scalar_to_sql(v: &Value) -> std::result::Result<SqlValue, String> {
    Ok(match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else if let Some(f) = n.as_f64() {
                SqlValue::Real(f)
            } else {
                return Err("number out of range".into());
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        Value::Array(_) | Value::Object(_) => return Err("objects/arrays are only allowed in *_json columns".into()),
    })
}

/// Key value as SQL (integer keys parsed from strings).
pub fn key_to_sql(meta: &TableMeta, id: &Value) -> Result<SqlValue> {
    if meta.key_is_int {
        let n = match id {
            Value::Number(n) => n.as_i64(),
            Value::String(s) => s.trim().parse::<i64>().ok(),
            _ => None,
        };
        n.map(SqlValue::Integer).ok_or_else(|| CoreError::invalid(format!("{} expects an integer id", meta.name)))
    } else {
        match id {
            Value::String(s) if !s.is_empty() => Ok(SqlValue::Text(s.clone())),
            Value::Number(n) => Ok(SqlValue::Text(n.to_string())),
            _ => Err(CoreError::invalid(format!("{} expects a non-empty string id", meta.name))),
        }
    }
}

pub fn validate_ident(meta: &TableMeta, col: &str) -> Result<()> {
    if meta.has(col) {
        Ok(())
    } else {
        Err(CoreError::invalid(format!("unknown column {col} in table {}", meta.name)))
    }
}
