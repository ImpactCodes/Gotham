//! Undo/redo on top of audit_logs. Undo reverts the newest not-undone user group; a new user change
//! marks the redo stack as discarded (undone = 2). Undo of an insert remembers rows removed by
//! ON DELETE CASCADE so that redo can restore them.

use crate::error::{CoreError, Result};
use crate::repo::{collect_cascade, delete_raw, put_raw};
use crate::schema::Schema;
use crate::util::Obj;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

struct Entry {
    id: i64,
    at: i64,
    action: String,
    table: String,
    before: Option<Value>,
    after: Option<Value>,
    label: Option<String>,
}

fn load_group(conn: &Connection, group: &str, undone: i64, desc: bool) -> Result<Vec<Entry>> {
    let sql = format!(
        "SELECT id, action, table_name, before_json, after_json, label, at FROM audit_logs WHERE group_id = ? AND undone = ? ORDER BY id {}",
        if desc { "DESC" } else { "ASC" }
    );
    let mut stmt = conn.prepare_cached(&sql)?;
    let rows = stmt.query_map(params![group, undone], |r| {
        let b: Option<String> = r.get(3)?;
        let a: Option<String> = r.get(4)?;
        Ok(Entry {
            id: r.get(0)?,
            action: r.get(1)?,
            table: r.get(2)?,
            before: b.and_then(|s| serde_json::from_str(&s).ok()),
            after: a.and_then(|s| serde_json::from_str(&s).ok()),
            label: r.get(5)?,
            at: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn obj(v: &Option<Value>) -> Result<&Obj> {
    v.as_ref().and_then(|v| v.as_object()).ok_or_else(|| CoreError::db("audit entry lacks row data"))
}

/// A row recorded while its entity was merged into another points to the winner. Once that merge has been
/// undone the row belongs to the loser again, and writing the recorded state back must not move it:
/// a note edited after a merge and then separated stays with its entity when the edit is undone or redone.
fn after_unmerge(conn: &Connection, table: &str, row: &Obj, recorded_at: i64) -> Result<Obj> {
    let mut out = row.clone();
    let Some((list, _, refs)) = crate::graph::MERGE_REFS.iter().find(|(_, t, _)| *t == table) else { return Ok(out) };
    let Some(id) = row.get("id").and_then(|v| v.as_str()) else { return Ok(out) };
    for col in *refs {
        let Some(winner) = row.get(*col).and_then(|v| v.as_str()) else { continue };
        // merges into this entity that were in effect when the row was recorded and have been undone since
        let mut st = conn.prepare_cached(
            "SELECT loser_id, snapshot_json FROM merge_log WHERE winner_id = ?1 AND undone_at IS NOT NULL AND at <= ?2 AND undone_at >= ?2 ORDER BY at DESC",
        )?;
        let merges: Vec<(String, String)> = st.query_map(params![winner, recorded_at], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        for (loser, snapshot) in merges {
            let snapshot: Value = serde_json::from_str(&snapshot).unwrap_or(Value::Null);
            let came_from_loser = snapshot.get(*list).and_then(|v| v.as_array()).into_iter().flatten().any(|old| {
                old.get("id").and_then(|v| v.as_str()) == Some(id) && old.get(*col).and_then(|v| v.as_str()) == Some(loser.as_str())
            });
            if !came_from_loser {
                continue;
            }
            // where the loser's rows are today: itself, or the entity it has been merged into since (again)
            let owner = crate::graph::resolve_merged(conn, &loser)?.unwrap_or(loser);
            out.insert((*col).to_string(), json!(owner));
            break;
        }
    }
    Ok(out)
}

fn group_label(entries: &[Entry]) -> String {
    // The entry with the lowest id carries the label of the primary action for inserts/updates,
    // for deletes the parent is logged last; prefer a label that appears most.
    let mut labels: Vec<&str> = entries.iter().filter_map(|e| e.label.as_deref()).collect();
    labels.dedup();
    match labels.len() {
        0 => "change".into(),
        1 => labels[0].to_string(),
        n => format!("{} (+{})", labels[0], n - 1),
    }
}

pub fn undo(conn: &Connection, schema: &Schema) -> Result<Option<String>> {
    let group: Option<String> = conn
        .query_row(
            "SELECT group_id FROM audit_logs WHERE actor = 'user' AND undone = 0 AND group_id IS NOT NULL ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let Some(group) = group else { return Ok(None) };
    let entries = load_group(conn, &group, 0, true)?;
    for e in &entries {
        match e.action.as_str() {
            "insert" => {
                let after = obj(&e.after)?;
                let meta = schema.any_table(&e.table)?;
                if let Some(key) = after.get(&meta.key) {
                    let mut kids = Vec::new();
                    if let Some(current) = crate::repo::get_row(conn, meta, &crate::schema::key_to_sql(meta, key)?)? {
                        collect_cascade(conn, schema, &e.table, &current, &mut kids)?;
                    }
                    if !kids.is_empty() {
                        let snapshot: Vec<Value> = kids.into_iter().map(|(t, r)| json!([t, r])).collect();
                        conn.execute(
                            "UPDATE audit_logs SET before_json = ? WHERE id = ?",
                            params![json!({ "__cascade": snapshot }).to_string(), e.id],
                        )?;
                    }
                    delete_raw(conn, schema, &e.table, key)?;
                }
            }
            "update" | "delete" => put_raw(conn, schema, &e.table, &after_unmerge(conn, &e.table, obj(&e.before)?, e.at)?)?,
            "merge" => {
                let mid = e.before.as_ref().and_then(|b| b.get("mergeId")).and_then(|v| v.as_str()).unwrap_or("");
                crate::graph::unmerge_tx(conn, schema, mid)?;
            }
            _ => {}
        }
    }
    conn.execute("UPDATE audit_logs SET undone = 1 WHERE group_id = ? AND undone = 0", [&group])?;
    reindex_touched(conn, schema, &group)?;
    Ok(Some(group_label(&entries)))
}

pub fn redo(conn: &Connection, schema: &Schema) -> Result<Option<String>> {
    let group: Option<String> = conn
        .query_row(
            "SELECT group_id FROM audit_logs WHERE actor = 'user' AND undone = 1 AND group_id IS NOT NULL ORDER BY id ASC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let Some(group) = group else { return Ok(None) };
    let entries = load_group(conn, &group, 1, false)?;
    for e in &entries {
        match e.action.as_str() {
            "insert" => {
                put_raw(conn, schema, &e.table, obj(&e.after)?)?;
                if let Some(c) = e.before.as_ref().and_then(|b| b.get("__cascade")).and_then(|c| c.as_array()) {
                    // stored deepest-first; restore parents before children
                    for item in c.iter().rev() {
                        if let (Some(t), Some(r)) = (item.get(0).and_then(|t| t.as_str()), item.get(1).and_then(|r| r.as_object())) {
                            put_raw(conn, schema, t, r)?;
                        }
                    }
                    conn.execute("UPDATE audit_logs SET before_json = NULL WHERE id = ?", [e.id])?;
                }
            }
            "update" => put_raw(conn, schema, &e.table, &after_unmerge(conn, &e.table, obj(&e.after)?, e.at)?)?,
            "delete" => {
                let before = obj(&e.before)?;
                let meta = schema.any_table(&e.table)?;
                if let Some(k) = before.get(&meta.key) {
                    delete_raw(conn, schema, &e.table, k)?;
                }
            }
            "merge" => {
                let after = e.after.clone().unwrap_or(Value::Null);
                let winner = after.get("winnerId").and_then(|v| v.as_str()).unwrap_or("");
                let loser = after.get("loserId").and_then(|v| v.as_str()).unwrap_or("");
                // the user decided on contradictions when the merge was first made
                let mid = crate::graph::merge_tx(conn, schema, winner, loser, true)?.id;
                conn.execute(
                    "UPDATE audit_logs SET before_json = ? WHERE id = ?",
                    params![json!({ "mergeId": mid }).to_string(), e.id],
                )?;
            }
            _ => {}
        }
    }
    conn.execute("UPDATE audit_logs SET undone = 0 WHERE group_id = ? AND undone = 1", [&group])?;
    reindex_touched(conn, schema, &group)?;
    Ok(Some(group_label(&entries)))
}

/// Re-index rows touched by an undo/redo once all of them are back (documents need their pages).
pub fn reindex_touched(conn: &Connection, schema: &Schema, group: &str) -> Result<()> {
    let mut stmt = conn.prepare("SELECT DISTINCT table_name, before_json, after_json FROM audit_logs WHERE group_id = ?")?;
    let rows: Vec<(String, Option<String>, Option<String>)> =
        stmt.query_map([group], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    let mut docs = std::collections::BTreeSet::new();
    for (t, b, a) in rows {
        let v: Option<Value> = a.or(b).and_then(|s| serde_json::from_str(&s).ok());
        let id = v.as_ref().and_then(|v| v.get(if t == "documents" { "id" } else { "document_id" })).and_then(|x| x.as_str());
        if matches!(t.as_str(), "documents" | "document_pages")
            && let Some(id) = id {
                docs.insert(id.to_string());
            }
    }
    let meta = schema.any_table("documents")?;
    for d in docs {
        if let Some(row) = crate::repo::get_row(conn, meta, &rusqlite::types::Value::Text(d))? {
            crate::index::after_write(conn, meta, &row)?;
        }
    }
    Ok(())
}
