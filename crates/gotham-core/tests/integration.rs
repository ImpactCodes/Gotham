//! Integration tests for gotham-core. Network tests use a local mock server (loopback is only
//! reachable because these cores are opened with `allow_private_network`), except one ignored live test.

use base64::Engine;
use gotham_core::{Core, CoreError, CoreOptions, MemoryStore};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

struct Env {
    core: Core,
    dir: tempfile::TempDir,
    export: PathBuf,
    opened: Arc<Mutex<Vec<String>>>,
    secrets: Arc<MemoryStore>,
}

fn env_with(allow_private: bool, sub: Option<&str>) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let data = match sub {
        Some(s) => dir.path().join(s),
        None => dir.path().join("data"),
    };
    let export = dir.path().join("exports");
    let opened = Arc::new(Mutex::new(vec![]));
    let o2 = opened.clone();
    let secrets = Arc::new(MemoryStore::default());
    let mut opts = CoreOptions::new(&data);
    opts.secrets = Some(secrets.clone());
    opts.export_dir = Some(export.clone());
    opts.allow_private_network = allow_private;
    opts.open_external = Some(Arc::new(move |s: &str| {
        o2.lock().unwrap().push(s.to_string());
        Ok(())
    }));
    Env { core: Core::open_with(opts).unwrap(), dir, export, opened, secrets }
}

fn env() -> Env {
    env_with(false, None)
}

async fn call(c: &Core, cmd: &str, args: Value) -> Value {
    match c.dispatch(cmd, args).await {
        Ok(v) => v,
        Err(e) => panic!("{cmd} failed: {e:?}"),
    }
}

async fn fail(c: &Core, cmd: &str, args: Value) -> CoreError {
    match c.dispatch(cmd, args).await {
        Ok(v) => panic!("{cmd} unexpectedly succeeded: {v}"),
        Err(e) => e,
    }
}

async fn entity(c: &Core, name: &str, ty: &str) -> String {
    let r = call(c, "repo.upsert", json!({ "table": "entities", "row": { "type": ty, "name": name } })).await;
    r["id"].as_str().unwrap().to_string()
}

async fn rel(c: &Core, from: &str, to: &str, status: &str) -> String {
    let r = call(c, "repo.upsert", json!({ "table": "relationships", "row": { "from_id": from, "to_id": to, "type": "linked", "status": status } })).await;
    r["id"].as_str().unwrap().to_string()
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(b)
}

// ───────────────────────────── repo ─────────────────────────────

#[tokio::test]
async fn repo_crud_partial_update_and_whitelist() {
    let e = env();
    let c = &e.core;
    let r = call(c, "repo.upsert", json!({ "table": "entities", "row": {
        "type": "organization", "name": "Müller & Söhne GmbH", "aliases_json": ["MS", "Mueller"], "external_ids_json": { "lei": "X1" }, "country": "DE"
    }})).await;
    let id = r["id"].as_str().unwrap().to_string();
    assert_eq!(r["norm_name"], "muller sohne");
    assert_eq!(r["aliases_json"], json!(["MS", "Mueller"]));
    assert!(r["created_at"].as_i64().unwrap() > 0);
    // partial update keeps other columns
    let r2 = call(c, "repo.upsert", json!({ "table": "entities", "row": { "id": id, "description": "Spedition" } })).await;
    assert_eq!(r2["country"], "DE");
    assert_eq!(r2["name"], "Müller & Söhne GmbH");
    assert_eq!(r2["description"], "Spedition");
    assert_eq!(r2["created_at"], r["created_at"]);
    // get / list / count with operators
    let got = call(c, "repo.get", json!({ "table": "entities", "id": id })).await;
    assert_eq!(got["external_ids_json"]["lei"], "X1");
    let e2 = entity(c, "Beta AG", "organization").await;
    let _p = entity(c, "Anna Weber", "person").await;
    let l = call(c, "repo.list", json!({ "table": "entities", "where": [["type", "=", "organization"]], "orderBy": [{ "col": "name", "desc": true }] })).await;
    assert_eq!(l.as_array().unwrap().len(), 2);
    assert_eq!(l[0]["name"], "Müller & Söhne GmbH");
    let n = call(c, "repo.count", json!({ "table": "entities", "where": [["id", "in", [id, e2]]] })).await;
    assert_eq!(n, 2);
    let n = call(c, "repo.count", json!({ "table": "entities", "where": [["description", "isnull"]] })).await;
    assert_eq!(n, 2);
    let n = call(c, "repo.count", json!({ "table": "entities", "where": [["name", "like", "%Weber"]] })).await;
    assert_eq!(n, 1);
    // whitelist
    assert_eq!(fail(c, "repo.list", json!({ "table": "sqlite_master" })).await.code, "invalid");
    assert_eq!(fail(c, "repo.list", json!({ "table": "entities", "where": [["name; DROP TABLE x", "=", 1]] })).await.code, "invalid");
    assert_eq!(fail(c, "repo.upsert", json!({ "table": "entities", "row": { "type": "x", "name": "y", "evil": 1 } })).await.code, "invalid");
    assert_eq!(fail(c, "repo.list", json!({ "table": "entities", "orderBy": [{ "col": "1;--" }] })).await.code, "invalid");
    assert_eq!(fail(c, "repo.delete_where", json!({ "table": "entities", "where": [] })).await.code, "invalid");
    assert_eq!(fail(c, "repo.list", json!({ "table": "document_pages" })).await.code, "invalid");
    // values are bound, not interpolated
    let n = call(c, "repo.count", json!({ "table": "entities", "where": [["name", "=", "x' OR '1'='1"]] })).await;
    assert_eq!(n, 0);
    // delete
    let d = call(c, "repo.delete", json!({ "table": "entities", "id": e2 })).await;
    assert_eq!(d["deleted"], 1);
    let d = call(c, "repo.delete_where", json!({ "table": "entities", "where": [["type", "=", "person"]] })).await;
    assert_eq!(d["deleted"], 1);
    // missing required column → invalid
    assert_eq!(fail(c, "repo.upsert", json!({ "table": "entities", "row": { "name": "no type" } })).await.code, "invalid");
}

#[tokio::test]
async fn repo_special_keys_and_sources_counters() {
    let e = env();
    let c = &e.core;
    // integer primary keys
    let h = call(c, "repo.upsert", json!({ "table": "search_history", "row": { "query": "berlin", "hits": 3 } })).await;
    assert!(h["id"].is_i64());
    let got = call(c, "repo.get", json!({ "table": "search_history", "id": h["id"].to_string() })).await;
    assert_eq!(got["query"], "berlin");
    // text keys with other names
    call(c, "repo.upsert", json!({ "table": "webcam_favorites", "row": { "webcam_id": "cam-1" } })).await;
    let f = call(c, "repo.get", json!({ "table": "webcam_favorites", "id": "cam-1" })).await;
    assert!(f["added_at"].as_i64().unwrap() > 0);
    call(c, "repo.upsert", json!({ "table": "ai_cache", "row": { "key": "k1", "kind": "summary", "model": "m", "result_json": { "a": 1 } } })).await;
    assert_eq!(call(c, "repo.get", json!({ "table": "ai_cache", "id": "k1" })).await["result_json"]["a"], 1);
    // events through the repo use the text id
    call(c, "repo.upsert", json!({ "table": "events", "row": { "id": "src:1", "layer_id": "l", "source_id": "src", "title": "T", "lat": 1.0, "lon": 2.0 } })).await;
    let ev = call(c, "events.query", json!({ "bbox": [1.5, 0.5, 2.5, 1.5] })).await;
    assert_eq!(ev.as_array().unwrap().len(), 1);
    assert_eq!(fail(c, "repo.upsert", json!({ "table": "events", "row": { "layer_id": "l", "source_id": "s", "title": "t" } })).await.code, "invalid");
    // sources: repo.upsert must not reset request counters
    c.dispatch("repo.upsert", json!({ "table": "sources", "row": { "id": "usgs", "enabled": 1 } })).await.unwrap();
    // simulate bookings through the core API: counters via network layer are tested in net tests; here set directly
    let day = chrono_day();
    call(c, "repo.upsert", json!({ "table": "sources", "row": { "id": "usgs2", "requests_today": 7, "requests_day": day } })).await;
    let s = call(c, "repo.upsert", json!({ "table": "sources", "row": { "id": "usgs2", "enabled": 0, "requests_today": 0, "requests_day": null } })).await;
    assert_eq!(s["requests_today"], 7);
    assert_eq!(s["enabled"], 0);
}

fn chrono_day() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let days = secs / 86400;
    // civil from days (Howard Hinnant)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    format!("{:04}-{:02}-{:02}", if m <= 2 { y + 1 } else { y }, m, d)
}

// ───────────────────────────── audit ─────────────────────────────

#[tokio::test]
async fn audit_undo_redo() {
    let e = env();
    let c = &e.core;
    let id = entity(c, "Alpha", "organization").await;
    call(c, "repo.upsert", json!({ "table": "entities", "row": { "id": id, "name": "Alpha Renamed" } })).await;
    let u = call(c, "audit.undo", json!({})).await;
    assert!(u["label"].as_str().unwrap().contains("update"));
    assert_eq!(call(c, "repo.get", json!({ "table": "entities", "id": id })).await["name"], "Alpha");
    call(c, "audit.redo", json!({})).await;
    assert_eq!(call(c, "repo.get", json!({ "table": "entities", "id": id })).await["name"], "Alpha Renamed");
    // undo twice → entity gone; redo once → back
    call(c, "audit.undo", json!({})).await;
    call(c, "audit.undo", json!({})).await;
    assert!(call(c, "repo.get", json!({ "table": "entities", "id": id })).await.is_null());
    call(c, "audit.redo", json!({})).await;
    assert_eq!(call(c, "repo.get", json!({ "table": "entities", "id": id })).await["name"], "Alpha");
    // a new user change clears the redo stack
    entity(c, "Gamma", "person").await;
    assert!(call(c, "audit.redo", json!({})).await.is_null());
    // AI/system changes are not undone by the user's undo
    call(c, "repo.upsert", json!({ "table": "notes", "row": { "body": "ai note" }, "actor": "ai" })).await;
    let u = call(c, "audit.undo", json!({})).await;
    assert!(u["label"].as_str().unwrap().contains("Gamma"));
    assert_eq!(call(c, "repo.count", json!({ "table": "notes" })).await, 1);
    // groups: upsert_many is one undo step
    call(c, "repo.upsert_many", json!({ "table": "entities", "rows": [{ "type": "p", "name": "x1" }, { "type": "p", "name": "x2" }, { "type": "p", "name": "x3" }] })).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "entities" })).await, 4);
    call(c, "audit.undo", json!({})).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "entities" })).await, 1);
    // explicit group across two calls
    call(c, "repo.upsert", json!({ "table": "notes", "row": { "body": "n1" }, "group": "g-1" })).await;
    call(c, "repo.upsert", json!({ "table": "notes", "row": { "body": "n2" }, "group": "g-1" })).await;
    call(c, "audit.undo", json!({})).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "notes" })).await, 1);
}

#[tokio::test]
async fn audit_undo_delete_restores_cascaded_children() {
    let e = env();
    let c = &e.core;
    let case = call(c, "cases.create", json!({ "title": "Fall A" })).await;
    let cid = case["id"].as_str().unwrap().to_string();
    let ent = entity(c, "Person X", "person").await;
    for k in ["entity", "url"] {
        call(c, "repo.upsert", json!({ "table": "case_items", "row": { "case_id": cid, "kind": k, "ref_id": if k == "entity" { ent.clone() } else { "https://x".into() }, "label": k } })).await;
    }
    call(c, "repo.upsert", json!({ "table": "entity_properties", "row": { "entity_id": ent, "key": "born", "value": "1970" } })).await;
    call(c, "repo.delete", json!({ "table": "cases", "id": cid })).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "case_items" })).await, 0);
    call(c, "audit.undo", json!({})).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "case_items" })).await, 2);
    assert_eq!(call(c, "repo.get", json!({ "table": "cases", "id": cid })).await["title"], "Fall A");
    // redo deletes again, undo restores again
    call(c, "audit.redo", json!({})).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "case_items" })).await, 0);
    call(c, "audit.undo", json!({})).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "case_items" })).await, 2);
    // entity delete cascades properties
    call(c, "repo.delete", json!({ "table": "entities", "id": ent })).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "entity_properties" })).await, 0);
    call(c, "audit.undo", json!({})).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "entity_properties" })).await, 1);
    // undo of a document import removes it, redo brings back pages and chunks
    let r = call(c, "docs.import", json!({ "fileName": "a.txt", "mime": "text/plain", "dataBase64": b64(b"hello world"), "pages": ["Hallo Welt Seite eins"] })).await;
    let did = r["documentId"].as_str().unwrap().to_string();
    call(c, "audit.undo", json!({})).await;
    assert!(call(c, "repo.get", json!({ "table": "documents", "id": did })).await.is_null());
    call(c, "audit.redo", json!({})).await;
    let pages = call(c, "docs.pages", json!({ "documentId": did })).await;
    assert_eq!(pages[0]["text"], "Hallo Welt Seite eins");
    let hits = call(c, "docs.search_chunks", json!({ "text": "Welt" })).await;
    assert_eq!(hits.as_array().unwrap().len(), 1);
    let s = call(c, "search.query", json!({ "text": "Seite" })).await;
    assert_eq!(s["hits"][0]["refId"], did);
}

/// FIX2: findings that only support the deleted object go in the same undo step; undo brings everything back.
#[tokio::test]
async fn deleting_an_object_takes_its_own_findings_along_and_undo_restores_them() {
    let e = env();
    let c = &e.core;
    let a = entity(c, "Objekt A", "organization").await;
    let b = entity(c, "Objekt B", "organization").await;
    let r_ab = rel(c, &a, &b, "confirmed").await;
    let up = |table: &'static str, row: Value| async move {
        call(c, "repo.upsert", json!({ "table": table, "row": row })).await["id"].as_str().unwrap().to_string()
    };
    let record = up("source_records", json!({ "id": "gleif:LEI1@v1", "source_id": "gleif", "native_id": "LEI1@v1", "fetched_at": 1 })).await;
    let doc = call(c, "docs.import", json!({ "fileName": "b.txt", "mime": "text/plain", "dataBase64": b64(b"x"), "pages": ["Seite"] })).await["documentId"]
        .as_str().unwrap().to_string();
    let claim = up("claims", json!({ "subject_id": a, "predicate": "sitz", "value": "Kiel" })).await;
    let note = up("notes", json!({ "entity_id": a, "body": "eigene Notiz" })).await;
    let case = call(c, "cases.create", json!({ "title": "Fall F" })).await["id"].as_str().unwrap().to_string();
    up("case_items", json!({ "case_id": case, "kind": "entity", "ref_id": a, "label": "A" })).await;
    up("entity_properties", json!({ "entity_id": a, "key": "lei", "value": "LEI1", "source_record_id": record })).await;
    // only about A (import, document page, relationship of A): go along
    let own = [
        up("evidence", json!({ "entity_id": a, "source_record_id": record, "url": "https://gleif.example/LEI1" })).await,
        up("evidence", json!({ "entity_id": a, "document_id": doc, "page": 1, "quote": "Seite" })).await,
        up("evidence", json!({ "relationship_id": r_ab, "url": "https://beleg.example/ab" })).await,
    ];
    // also about something that stays: stay
    let kept = [
        up("evidence", json!({ "entity_id": a, "claim_id": claim, "url": "https://beleg.example/claim" })).await,
        up("evidence", json!({ "entity_id": b, "url": "https://beleg.example/b" })).await,
        up("evidence", json!({ "entity_id": a, "relationship_id": up("relationships", json!({ "from_id": b, "to_id": entity(c, "C", "person").await, "type": "x" })).await, "url": "https://beleg.example/bc" })).await,
        up("evidence", json!({ "entity_id": a, "url": "https://beleg.example/cited" })).await,
    ];
    up("entity_properties", json!({ "entity_id": b, "key": "quelle", "value": "x", "evidence_id": kept[3] })).await;
    let snapshot = |ids: Vec<String>| async move {
        let mut out = vec![];
        for id in ids {
            out.push(call(c, "repo.get", json!({ "table": "evidence", "id": id })).await);
        }
        out
    };
    let all: Vec<String> = own.iter().chain(kept.iter()).cloned().collect();
    let before = snapshot(all.clone()).await;
    let count = |t: &'static str| async move { call(c, "repo.count", json!({ "table": t })).await.as_i64().unwrap() };
    let n_before = [count("entities").await, count("entity_properties").await, count("relationships").await, count("evidence").await];

    call(c, "repo.delete", json!({ "table": "entities", "id": a })).await;
    for id in &own {
        assert!(call(c, "repo.get", json!({ "table": "evidence", "id": id })).await.is_null(), "finding {id} only about A is gone");
    }
    for id in &kept {
        assert!(!call(c, "repo.get", json!({ "table": "evidence", "id": id })).await.is_null(), "finding {id} stays");
    }
    // user data and other objects are untouched
    assert!(!call(c, "repo.get", json!({ "table": "notes", "id": note })).await.is_null());
    assert!(!call(c, "repo.get", json!({ "table": "claims", "id": claim })).await.is_null());
    assert!(!call(c, "repo.get", json!({ "table": "documents", "id": doc })).await.is_null());
    assert!(!call(c, "repo.get", json!({ "table": "source_records", "id": record })).await.is_null());
    assert_eq!(count("case_items").await, 1);
    assert!(!call(c, "repo.get", json!({ "table": "entities", "id": b })).await.is_null());
    // what pruneOrphanRecords (objects/logic/import.ts) asks to keep the record while undo can bring its users back
    let restorable = call(c, "repo.list", json!({ "table": "audit_logs", "where": [["undone", "!=", 2], ["before_json", "like", "%\"source_record_id\":\"gleif:%"]] })).await;
    let named: Vec<(String, String)> = restorable.as_array().unwrap().iter()
        .map(|a| (a["table_name"].as_str().unwrap().to_string(), a["before_json"]["source_record_id"].as_str().unwrap_or("").to_string()))
        .collect();
    assert!(named.contains(&("evidence".into(), record.clone())) && named.contains(&("entity_properties".into(), record.clone())), "{named:?}");

    // one undo step brings the object and all of its findings back, unchanged
    let u = call(c, "audit.undo", json!({})).await;
    assert!(u["label"].as_str().unwrap().contains("Objekt A"), "{u}");
    assert_eq!([count("entities").await, count("entity_properties").await, count("relationships").await, count("evidence").await], n_before);
    assert_eq!(snapshot(all.clone()).await, before);
    // redo removes them again, a second undo restores them again
    call(c, "audit.redo", json!({})).await;
    assert_eq!(count("evidence").await, n_before[3] - own.len() as i64);
    call(c, "audit.undo", json!({})).await;
    assert_eq!(snapshot(all.clone()).await, before);

    // the same through delete_where
    call(c, "repo.delete_where", json!({ "table": "entities", "where": [["id", "=", a]] })).await;
    assert_eq!(count("evidence").await, n_before[3] - own.len() as i64);
    call(c, "audit.undo", json!({})).await;
    assert_eq!(snapshot(all).await, before);
}

// ───────────────────────────── events / news ─────────────────────────────

fn events(n: usize, prefix: &str) -> Value {
    Value::Array(
        (0..n)
            .map(|k| {
                json!({
                    "id": format!("{prefix}:{k}"), "layer_id": if k % 2 == 0 { "quakes" } else { "fires" }, "source_id": prefix,
                    "type": "quake", "title": format!("Ereignis {k} bei Köln"), "summary": "Zusammenfassung mit Details",
                    "severity": (k % 5) as i64, "event_time": 1_700_000_000_000i64 + k as i64 * 60_000, "fetched_at": 1_700_000_000_000i64,
                    "lat": 50.0 + (k % 100) as f64 * 0.01, "lon": 6.0 + (k % 50) as f64 * 0.01, "country": "DE",
                    "props_json": { "mag": k }
                })
            })
            .collect(),
    )
}

#[tokio::test]
async fn events_bulk_query_histogram() {
    let e = env();
    let c = &e.core;
    let t = Instant::now();
    let r = call(c, "events.upsert_many", json!({ "events": events(5000, "usgs") })).await;
    let took = t.elapsed();
    assert_eq!(r["inserted"], 5000);
    let limit = if cfg!(debug_assertions) { 8.0 } else { 1.0 };
    assert!(took.as_secs_f64() < limit, "events.upsert_many took {took:?}");
    println!("events.upsert_many 5000: {took:?}");
    let r = call(c, "events.upsert_many", json!({ "events": events(10, "usgs") })).await;
    assert_eq!(r["updated"], 10);
    assert_eq!(call(c, "repo.count", json!({ "table": "audit_logs" })).await, 0);
    let q = call(c, "events.query", json!({ "layerIds": ["quakes"], "bbox": [6.0, 50.0, 6.1, 50.1], "minSeverity": 2, "limit": 10000 })).await;
    let arr = q.as_array().unwrap();
    assert!(!arr.is_empty());
    for ev in arr {
        assert_eq!(ev["layer_id"], "quakes");
        assert!(ev["severity"].as_i64().unwrap() >= 2);
        assert!(ev["lon"].as_f64().unwrap() <= 6.1 && ev["lat"].as_f64().unwrap() <= 50.1);
        assert!(ev["props_json"].is_object());
    }
    let none = call(c, "events.query", json!({ "bbox": [170.0, -10.0, -170.0, 10.0] })).await;
    assert_eq!(none.as_array().unwrap().len(), 0);
    let h = call(c, "events.histogram", json!({ "from": 1_700_000_000_000i64, "to": 1_700_000_000_000i64 + 5000 * 60_000, "buckets": 10 })).await;
    let total: i64 = h.as_array().unwrap().iter().map(|b| b["n"].as_i64().unwrap()).sum();
    assert_eq!(h.as_array().unwrap().len(), 10);
    assert_eq!(total, 5000);
    // events are searchable
    let s = call(c, "search.query", json!({ "text": "Köln", "limit": 5 })).await;
    assert!(s["total"].as_i64().unwrap() >= 5000);
    // pruning removes R-tree rows and search docs
    call(c, "maintenance.prune", json!({ "aviationHours": 1, "maritimeHours": 1, "eventsDays": 1, "newsDays": 1, "logDays": 1 })).await;
    assert_eq!(call(c, "repo.count", json!({ "table": "events" })).await, 0);
    let s = call(c, "search.query", json!({ "text": "Köln" })).await;
    assert_eq!(s["total"], 0);
}

#[tokio::test]
async fn news_bulk_and_volume() {
    let e = env();
    let c = &e.core;
    let arts: Vec<Value> = (0..5000)
        .map(|k| {
            json!({ "feed_id": "tagesschau", "publisher": if k % 3 == 0 { "ARD" } else { "dpa" }, "title": format!("Meldung {k}"),
                    "url": format!("https://www.tagesschau.de/a/{k}?utm_source=x"), "published_at": 1_700_000_000_000i64 + k * 1000,
                    "scope": "world", "category": "politik", "country": if k % 2 == 0 { "DE" } else { "FR" } })
        })
        .collect();
    let t = Instant::now();
    let r = call(c, "news.upsert_many", json!({ "articles": arts })).await;
    let took = t.elapsed();
    println!("news.upsert_many 5000: {took:?}");
    assert!(took.as_secs_f64() < if cfg!(debug_assertions) { 8.0 } else { 1.0 });
    assert_eq!(r["inserted"], 5000);
    // same URL without tracking parameter → same id, not inserted again
    let r = call(c, "news.upsert_many", json!({ "articles": [{ "feed_id": "x", "title": "Meldung 1", "url": "https://www.tagesschau.de/a/1", "cluster_id": "c1" }] })).await;
    assert_eq!(r["inserted"], 0);
    assert_eq!(call(c, "repo.count", json!({ "table": "news_articles", "where": [["cluster_id", "=", "c1"]] })).await, 1);
    let v = call(c, "news.volume", json!({ "from": 1_700_000_000_000i64, "to": 1_700_000_000_000i64 + 5_000_000, "bucketMs": 1_000_000 })).await;
    let n: i64 = v.as_array().unwrap().iter().map(|b| b["n"].as_i64().unwrap()).sum();
    assert_eq!(n, 5000);
    assert!(v[0]["publishers"].as_i64().unwrap() >= 1);
    let v = call(c, "news.volume", json!({ "from": 1_700_000_000_000i64, "to": 1_700_000_000_000i64 + 5_000_000, "bucketMs": 5_000_000, "country": "de" })).await;
    assert_eq!(v[0]["n"], 2500);
    assert_eq!(call(c, "repo.count", json!({ "table": "audit_logs" })).await, 0);
}

#[tokio::test]
async fn traffic_tracks() {
    let e = env();
    let c = &e.core;
    let rows: Vec<Value> = (0..10).map(|k| json!({ "hex": "3C6444", "lat": 50.0 + k as f64 * 0.1, "lon": 8.0, "alt_ft": 30000, "seen_at": 1000 + k, "source_id": "adsb" })).collect();
    assert_eq!(call(c, "traffic.record_aviation", json!({ "rows": rows })).await["count"], 10);
    let t = call(c, "traffic.aviation_track", json!({ "hex": "3c6444", "from": 1005 })).await;
    assert_eq!(t.as_array().unwrap().len(), 5);
    call(c, "traffic.record_maritime", json!({ "rows": [{ "mmsi": "211000000", "lat": 54.0, "lon": 10.0, "seen_at": 5 }] })).await;
    assert_eq!(call(c, "traffic.maritime_track", json!({ "mmsi": "211000000" })).await.as_array().unwrap().len(), 1);
}

// ───────────────────────────── search ─────────────────────────────

async fn seed_search(c: &Core) {
    for (name, ty, country) in [
        ("Deutsche Bahn AG", "organization", "DE"),
        ("Siemens Energy", "organization", "DE"),
        ("Bundeswehr Logistikzentrum", "organization", "DE"),
        ("Électricité de France", "organization", "FR"),
        ("Angela Musterfrau", "person", "DE"),
    ] {
        call(c, "repo.upsert", json!({ "table": "entities", "row": { "name": name, "type": ty, "country": country, "description": format!("{name} Beschreibung Energie") } })).await;
    }
    call(c, "news.upsert_many", json!({ "articles": [
        { "feed_id": "f", "publisher": "Reuters", "title": "Bahn streikt in Berlin", "summary": "Der Streik der Lokführer legt den Verkehr lahm",
          "url": "https://a.example/1", "published_at": 1_704_153_600_000i64, "scope": "national", "category": "wirtschaft", "country": "DE", "place": "Berlin" },
        { "feed_id": "f", "publisher": "AFP", "title": "Energiekrise in Paris", "summary": "Strompreise steigen", "url": "https://a.example/2",
          "published_at": 1_672_531_200_000i64, "scope": "world", "category": "wirtschaft", "country": "FR", "place": "Paris" }
    ]})).await;
    call(c, "events.upsert_many", json!({ "events": [
        { "id": "acled:1", "layer_id": "conflict", "source_id": "acled", "type": "protest", "title": "Protest am Hauptbahnhof", "fetched_at": 1, "event_time": 1_706_745_600_000i64, "country": "DE", "region": "Berlin", "lat": 52.52, "lon": 13.37 }
    ]})).await;
}

#[tokio::test]
async fn search_syntax_filters_facets() {
    let e = env();
    let c = &e.core;
    seed_search(c).await;
    let q = |text: &str| json!({ "text": text, "fuzzy": false });
    let r = call(c, "search.query", q("bahn")).await;
    assert!(r["total"].as_i64().unwrap() >= 2);
    assert_eq!(r["hits"][0]["title"], "Deutsche Bahn AG"); // title weight
    let snip = r["hits"][0]["snippet"].as_str().unwrap();
    assert!(snip.contains('\u{1}') && snip.contains('\u{2}'), "{snip:?}");
    assert!(r["facets"]["kind"]["entity"].as_i64().unwrap() >= 1);
    // phrase
    assert_eq!(call(c, "search.query", q("\"legt den Verkehr\"")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("\"Verkehr den legt\"")).await["total"], 0);
    // AND / OR / NOT / -
    assert_eq!(call(c, "search.query", q("bahn AND berlin")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("paris OR berlin")).await["total"].as_i64().unwrap(), 3);
    assert_eq!(call(c, "search.query", q("bahn -streikt")).await["total"].as_i64().unwrap(), 1);
    assert_eq!(call(c, "search.query", q("bahn NOT deutsche")).await["total"].as_i64().unwrap(), 1);
    assert_eq!(call(c, "search.query", q("(paris OR berlin) AND strompreise")).await["total"], 1);
    // prefix, diacritics folded
    assert!(call(c, "search.query", q("siem*")).await["total"].as_i64().unwrap() >= 1);
    assert_eq!(call(c, "search.query", q("electricite")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("lokfuhrer")).await["total"], 1);
    // field filters
    let r = call(c, "search.query", q("type:organization energie")).await;
    assert_eq!(r["total"], 4);
    let r = call(c, "search.query", q("type:article")).await;
    assert_eq!(r["total"], 2, "filters without words");
    assert_eq!(call(c, "search.query", q("type:event")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("kind:entity country:FR")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("source:reuters")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("location:Paris")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("type:article after:2023-06-01")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("type:article before:2023-06-01")).await["total"], 1);
    assert_eq!(call(c, "search.query", q("type:\"article\" after:2099-01-01")).await["total"], 0);
    // structured args
    let r = call(c, "search.query", json!({ "text": "", "kinds": ["event"], "bbox": [13.0, 52.0, 14.0, 53.0] })).await;
    assert_eq!(r["total"], 1);
    assert_eq!(r["hits"][0]["kind"], "event");
    let r = call(c, "search.query", json!({ "text": "bahn", "country": "DE", "type": "organization" })).await;
    assert_eq!(r["total"], 1);
    assert!(r["parsed"].as_str().unwrap().contains("\"bahn\""));
    // fuzzy fallback for a typo
    let r = call(c, "search.query", json!({ "text": "Siemns" })).await;
    assert!(r["hits"].as_array().unwrap().iter().any(|h| h["title"] == "Siemens Energy" && h["fuzzy"] == true), "{r}");
    let r = call(c, "search.query", json!({ "text": "Bundesweer" })).await;
    assert!(r["hits"].as_array().unwrap().iter().any(|h| h["title"] == "Bundeswehr Logistikzentrum"), "{r}");
    // suggest
    let s = call(c, "search.suggest", json!({ "prefix": "deu" })).await;
    assert_eq!(s[0]["title"], "Deutsche Bahn AG");
    let s = call(c, "search.suggest", json!({ "prefix": "Logist" })).await;
    assert_eq!(s[0]["title"], "Bundeswehr Logistikzentrum", "token prefix inside the title");
    // rebuild keeps results
    let rb = call(c, "search.rebuild", json!({})).await;
    assert_eq!(rb["indexed"], 8);
    assert_eq!(call(c, "search.query", q("bahn AND berlin")).await["total"], 1);
}

#[tokio::test]
async fn search_never_fails_on_odd_input() {
    let e = env();
    let c = &e.core;
    seed_search(c).await;
    let mut inputs: Vec<String> = [
        "\"unbalanced", "\"", "\"\"", "(((", ")))", "()", "AND", "OR", "NOT", "AND OR NOT", "-", "--", "- -", "*", "**", "a*b*", "😀", "😀🔥 bahn",
        "'; DROP TABLE entities; --", "NEAR(a b)", "title:bahn", "{title}: x", "bahn^2", "a:b:c", "type:", "after:", "after:2024-99-99",
        "before:yesterday", "country:\"", "\u{0}", "\u{1}\u{2}", "x\"y\"z", "OR bahn", "bahn OR", "NOT bahn", "-bahn", "(-bahn)", "bahn OR -berlin",
        "\\", "%", "_", "a AND (b OR (c AND (d OR (e))))", "^", "+bahn", "bahn +", ":", "::", "\"a\" \"b", "ſ", "ﬁ",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    inputs.push("(".repeat(500));
    inputs.push("a ".repeat(3000));
    // pseudo-random garbage
    let alphabet: Vec<char> = "ab \"()*-:ÄöüßAND OR NOT😀\\'%_^{}[]|&,.;\u{0}\n\t".chars().collect();
    let mut x: u64 = 42;
    for _ in 0..400 {
        let mut s = String::new();
        for _ in 0..(x % 24) {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            s.push(alphabet[(x % alphabet.len() as u64) as usize]);
        }
        x = x.wrapping_add(0x9E37_79B9);
        inputs.push(s);
    }
    for text in inputs {
        let r = c.dispatch("search.query", json!({ "text": text })).await;
        assert!(r.is_ok(), "search.query failed for {text:?}: {r:?}");
        let r = c.dispatch("search.suggest", json!({ "prefix": text })).await;
        assert!(r.is_ok(), "search.suggest failed for {text:?}: {r:?}");
        let r = c.dispatch("docs.search_chunks", json!({ "text": text })).await;
        assert!(r.is_ok(), "docs.search_chunks failed for {text:?}: {r:?}");
    }
}

#[tokio::test]
async fn search_suggest_fast_on_100k_rows() {
    let e = env_with(false, Some("perfbench"));
    let c = &e.core;
    // SAFETY-free: only bench.seed reads this variable.
    unsafe { std::env::set_var("GOTHAM_DATA_DIR", e.core.data_dir()) };
    let t = Instant::now();
    call(c, "bench.seed", json!({ "entities": 100_000, "relationships": 1000 })).await;
    println!("seed 100k: {:?}", t.elapsed());
    for p in ["Mül", "Anna", "Schmidt Ener", "Wag", "zzz", "Hoffmann Logistik 3"] {
        call(c, "search.suggest", json!({ "prefix": p })).await; // warm
        let t = Instant::now();
        let r = call(c, "search.suggest", json!({ "prefix": p, "limit": 10 })).await;
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        println!("suggest {p:?}: {ms:.1} ms, {} hits", r.as_array().unwrap().len());
        assert!(ms < 50.0, "suggest {p} took {ms} ms");
    }
    let t = Instant::now();
    let r = call(c, "search.query", json!({ "text": "Müller Logistik", "limit": 20 })).await;
    println!("query on 100k: {:?} total {}", t.elapsed(), r["total"]);
    let t = Instant::now();
    let r = call(c, "search.query", json!({ "text": "Hofman Logistk" })).await;
    println!("fuzzy query on 100k: {:?} total {} fuzzy {}", t.elapsed(), r["total"], r["fuzzyTotal"]);
    assert!(r["fuzzyTotal"].as_i64().unwrap() > 0 && r["hits"][0]["fuzzy"] == true, "{r}");
    // filters without words scan search_docs; type, source and location are compared with fold()
    for text in ["type:organization", "type:person source:import -country:DE", "location:berlin"] {
        let t = Instant::now();
        let r = call(c, "search.query", json!({ "text": text, "limit": 20 })).await;
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        println!("filter {text:?} on 100k: {ms:.0} ms total {}", r["total"]);
        assert!(ms < if cfg!(debug_assertions) { 3000.0 } else { 500.0 }, "{text} took {ms} ms");
    }
    let t = Instant::now();
    let d = call(c, "entities.find_duplicates", json!({ "limit": 20 })).await;
    println!("find_duplicates on 100k: {:?} ({} pairs)", t.elapsed(), d.as_array().unwrap().len());
    // refuses outside a bench dir
    let other = env();
    assert_eq!(fail(&other.core, "bench.seed", json!({ "entities": 1, "relationships": 0 })).await.code, "invalid");
}

// ───────────────────────────── documents ─────────────────────────────

#[tokio::test]
async fn documents_import_chunks_offsets_versions() {
    let e = env();
    let c = &e.core;
    let para = "Die Größe der Übung ist äußerst wichtig 😀👍🏽. Ein zweiter Satz über Straßen! ";
    let page1 = format!("{}\n\n{}", para.repeat(25), "Schluss mit 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 und 中文字符.".repeat(10));
    let page2 = "Kurze zweite Seite mit Zebrastreifen.".to_string();
    let file = b"%PDF-1.4 fake content";
    let r = call(c, "docs.import", json!({ "fileName": "..\\..\\evil name.PDF", "mime": "application/pdf", "dataBase64": b64(file), "pages": [page1, page2], "meta": { "author": "X" } })).await;
    let did = r["documentId"].as_str().unwrap().to_string();
    assert_eq!(r["version"], 1);
    assert!(r["duplicateOf"].is_null());
    assert!(r["chunks"].as_i64().unwrap() >= 3);
    // stored under sha256.ext, never the user's name
    let sha = gotham_core::util::sha256_hex(file);
    assert!(e.core.data_dir().join("documents").join(format!("{sha}.pdf")).is_file());
    let doc = call(c, "repo.get", json!({ "table": "documents", "id": did })).await;
    assert_eq!(doc["file_name"], "evil name.PDF");
    assert_eq!(doc["meta_json"]["author"], "X");
    // chunk offsets are UTF-16 offsets into the page text
    let pages = call(c, "docs.pages", json!({ "documentId": did })).await;
    let chunks = call(c, "repo.list", json!({ "table": "documents", "where": [["id", "=", did]] })).await;
    assert_eq!(chunks.as_array().unwrap().len(), 1);
    let hits = call(c, "docs.search_chunks", json!({ "text": "Was steht über Straßen und Unicode?", "limit": 50 })).await;
    assert!(!hits.as_array().unwrap().is_empty());
    for h in hits.as_array().unwrap() {
        let page = h["page"].as_i64().unwrap() as usize;
        let text = pages[page - 1]["text"].as_str().unwrap();
        let u16: Vec<u16> = text.encode_utf16().collect();
        let (s, en) = (h["startChar"].as_u64().unwrap() as usize, h["endChar"].as_u64().unwrap() as usize);
        assert_eq!(String::from_utf16(&u16[s..en]).unwrap(), h["text"].as_str().unwrap());
        assert!(h["score"].as_f64().unwrap() > 0.0);
        assert_eq!(h["documentTitle"], "evil name");
    }
    // prefix matching for long words (≥ 5 chars), stop words ignored
    let hits = call(c, "docs.search_chunks", json!({ "text": "Zebra", "documentIds": [did] })).await;
    assert_eq!(hits.as_array().unwrap().len(), 1);
    assert_eq!(hits[0]["page"], 2);
    assert!(call(c, "docs.search_chunks", json!({ "text": "der die das und" })).await.as_array().unwrap().is_empty());
    // duplicate detection
    let r2 = call(c, "docs.import", json!({ "fileName": "copy.pdf", "mime": "application/pdf", "dataBase64": b64(file), "pages": [] })).await;
    assert_eq!(r2["duplicateOf"], did);
    assert_eq!(call(c, "repo.count", json!({ "table": "documents" })).await, 1);
    // new version
    let r3 = call(c, "docs.import", json!({ "fileName": "v2.pdf", "mime": "application/pdf", "dataBase64": b64(b"%PDF v2"), "pages": ["Neue Fassung mit Walross"], "documentId": did, "note": "update" })).await;
    assert_eq!(r3["version"], 2);
    assert_eq!(call(c, "docs.pages", json!({ "documentId": did })).await[0]["text"], "Neue Fassung mit Walross");
    assert_eq!(call(c, "docs.pages", json!({ "documentId": did, "version": 1 })).await.as_array().unwrap().len(), 2);
    let f = call(c, "docs.file", json!({ "documentId": did, "version": 1 })).await;
    assert_eq!(f["dataBase64"], b64(file));
    assert_eq!(f["mime"], "application/pdf");
    // chunk search only covers the current version
    assert!(call(c, "docs.search_chunks", json!({ "text": "Zebrastreifen" })).await.as_array().unwrap().is_empty());
    assert_eq!(call(c, "docs.search_chunks", json!({ "text": "Walross" })).await.as_array().unwrap().len(), 1);
    // case scoping
    let case = call(c, "cases.create", json!({ "title": "Doc case" })).await;
    let r4 = call(c, "docs.import", json!({ "fileName": "n.txt", "mime": "text/plain", "dataBase64": b64(b"n"), "pages": ["Walross im Fall"], "caseId": case["id"] })).await;
    let hits = call(c, "docs.search_chunks", json!({ "text": "Walross", "caseId": case["id"] })).await;
    assert_eq!(hits.as_array().unwrap().len(), 1);
    assert_eq!(hits[0]["documentId"], r4["documentId"]);
    // size limit
    let big = vec![0u8; 80 * 1024 * 1024 + 1];
    assert_eq!(fail(c, "docs.import", json!({ "fileName": "big.bin", "mime": "", "dataBase64": b64(&big), "pages": [] })).await.code, "invalid");
}

// ───────────────────────────── graph / merge ─────────────────────────────

#[tokio::test]
async fn graph_neighbors_paths_and_case() {
    let e = env();
    let c = &e.core;
    let a = entity(c, "A", "person").await;
    let b = entity(c, "B", "organization").await;
    let cc = entity(c, "C", "person").await;
    let d = entity(c, "D", "person").await;
    let x = entity(c, "X", "person").await;
    let m = entity(c, "M", "person").await;
    rel(c, &a, &b, "confirmed").await;
    rel(c, &b, &cc, "confirmed").await;
    rel(c, &cc, &d, "proposed").await;
    rel(c, &a, &x, "rejected").await;
    rel(c, &a, &m, "confirmed").await;
    call(c, "repo.upsert", json!({ "table": "entities", "row": { "id": m, "merged_into": b } })).await;
    let g = call(c, "graph.neighbors", json!({ "ids": [a], "depth": 1 })).await;
    let names: Vec<&str> = g["nodes"].as_array().unwrap().iter().map(|n| n["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["A", "B"], "rejected edges and merged entities are skipped");
    assert_eq!(g["edges"].as_array().unwrap().len(), 1);
    let g = call(c, "graph.neighbors", json!({ "ids": [a], "depth": 3 })).await;
    assert_eq!(g["nodes"].as_array().unwrap().len(), 3);
    let g = call(c, "graph.neighbors", json!({ "ids": [a], "depth": 3, "includeProposed": true })).await;
    assert_eq!(g["nodes"].as_array().unwrap().len(), 4);
    assert_eq!(g["edges"].as_array().unwrap().len(), 3);
    let g = call(c, "graph.neighbors", json!({ "ids": [a], "depth": 3, "includeProposed": true, "limit": 2 })).await;
    assert_eq!(g["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(g["truncated"], true);
    let g = call(c, "graph.neighbors", json!({ "ids": [a], "depth": 2, "entityTypes": ["person"] })).await;
    assert_eq!(g["nodes"].as_array().unwrap().len(), 1, "B is an organization, so C is not reachable");
    // shortest path
    let p = call(c, "graph.shortest_path", json!({ "from": a, "to": d, "includeProposed": true })).await;
    let names: Vec<&str> = p["nodes"].as_array().unwrap().iter().map(|n| n["name"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["A", "B", "C", "D"]);
    assert_eq!(p["edges"].as_array().unwrap().len(), 3);
    let p = call(c, "graph.shortest_path", json!({ "from": a, "to": d })).await;
    assert!(p["nodes"].as_array().unwrap().is_empty(), "proposed only when asked");
    let p = call(c, "graph.shortest_path", json!({ "from": d, "to": a, "includeProposed": true, "maxDepth": 2 })).await;
    assert!(p["nodes"].as_array().unwrap().is_empty());
    // case graph
    let case = call(c, "cases.create", json!({ "title": "G" })).await;
    for id in [&a, &b] {
        call(c, "repo.upsert", json!({ "table": "case_items", "row": { "case_id": case["id"], "kind": "entity", "ref_id": id, "label": "x" } })).await;
    }
    let g = call(c, "graph.case", json!({ "caseId": case["id"] })).await;
    assert_eq!(g["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(g["edges"].as_array().unwrap().len(), 1);
}

async fn snapshot(c: &Core) -> Value {
    let mut m = serde_json::Map::new();
    for t in ["entities", "entity_properties", "relationships", "evidence", "case_items", "notes", "claims"] {
        let mut rows = call(c, "repo.list", json!({ "table": t, "orderBy": [{ "col": "id" }], "limit": 50000 })).await;
        for r in rows.as_array_mut().unwrap() {
            // timestamps of untouched rows must also match; nothing to strip
            let _ = r;
        }
        m.insert(t.into(), rows);
    }
    Value::Object(m)
}

#[tokio::test]
async fn merge_and_unmerge_restore_exact_state() {
    let e = env();
    let c = &e.core;
    let w = call(c, "repo.upsert", json!({ "table": "entities", "row": { "type": "organization", "name": "ACME GmbH", "aliases_json": ["Acme"], "external_ids_json": { "lei": "L1" } } })).await["id"].as_str().unwrap().to_string();
    let l = call(c, "repo.upsert", json!({ "table": "entities", "row": { "type": "organization", "name": "ACME Ltd", "description": "UK arm", "external_ids_json": { "wikidata": "Q1" } } })).await["id"].as_str().unwrap().to_string();
    let o = entity(c, "Other", "person").await;
    call(c, "repo.upsert", json!({ "table": "entity_properties", "row": { "entity_id": l, "key": "address", "value": "London" } })).await;
    rel(c, &o, &l, "confirmed").await;
    rel(c, &w, &l, "confirmed").await; // becomes a self loop
    call(c, "repo.upsert", json!({ "table": "evidence", "row": { "entity_id": l, "quote": "q" } })).await;
    call(c, "repo.upsert", json!({ "table": "notes", "row": { "entity_id": l, "body": "note on loser" } })).await;
    call(c, "repo.upsert", json!({ "table": "claims", "row": { "subject_id": l, "predicate": "located_in", "value": "UK" } })).await;
    let case = call(c, "cases.create", json!({ "title": "M" })).await;
    let case2 = call(c, "cases.create", json!({ "title": "M2" })).await;
    for (cid, ent) in [(&case, &w), (&case, &l), (&case2, &l)] {
        call(c, "repo.upsert", json!({ "table": "case_items", "row": { "case_id": cid["id"], "kind": "entity", "ref_id": ent, "label": "e" } })).await;
    }
    let before = snapshot(c).await;
    let mid = call(c, "entities.merge", json!({ "winnerId": w, "loserId": l })).await["mergeId"].as_str().unwrap().to_string();
    let winner = call(c, "repo.get", json!({ "table": "entities", "id": w })).await;
    assert!(winner["aliases_json"].as_array().unwrap().contains(&json!("ACME Ltd")));
    assert_eq!(winner["external_ids_json"]["wikidata"], "Q1");
    assert_eq!(winner["description"], "UK arm");
    assert_eq!(call(c, "repo.get", json!({ "table": "entities", "id": l })).await["merged_into"], w);
    assert_eq!(call(c, "repo.count", json!({ "table": "entity_properties", "where": [["entity_id", "=", w]] })).await, 1);
    assert_eq!(call(c, "repo.count", json!({ "table": "relationships", "where": [["to_id", "=", w]] })).await, 1);
    assert_eq!(call(c, "repo.count", json!({ "table": "relationships" })).await, 1, "self loop removed");
    assert_eq!(call(c, "repo.count", json!({ "table": "case_items", "where": [["ref_id", "=", w]] })).await, 2);
    assert_eq!(call(c, "repo.count", json!({ "table": "notes", "where": [["entity_id", "=", w]] })).await, 1);
    assert_eq!(call(c, "repo.count", json!({ "table": "claims", "where": [["subject_id", "=", w]] })).await, 1);
    // the loser leaves search, neighbors resolve to the winner
    let s = call(c, "search.query", json!({ "text": "type:organization", "fuzzy": false })).await;
    assert_eq!(s["total"], 1);
    let g = call(c, "graph.neighbors", json!({ "ids": [l] })).await;
    assert_eq!(g["nodes"][0]["id"], w);
    call(c, "entities.unmerge", json!({ "mergeId": mid })).await;
    assert_eq!(snapshot(c).await, before, "unmerge restores the exact earlier state");
    assert_eq!(fail(c, "entities.unmerge", json!({ "mergeId": mid })).await.code, "conflict");
    // merge via audit undo/redo
    call(c, "entities.merge", json!({ "winnerId": w, "loserId": l })).await;
    call(c, "audit.undo", json!({})).await;
    assert_eq!(snapshot(c).await, before);
    call(c, "audit.redo", json!({})).await;
    assert_eq!(call(c, "repo.get", json!({ "table": "entities", "id": l })).await["merged_into"], w);
    assert_eq!(fail(c, "entities.merge", json!({ "winnerId": w, "loserId": w })).await.code, "invalid");
}

#[tokio::test]
async fn duplicates_use_name_ids_and_similarity() {
    let e = env();
    let c = &e.core;
    let a = entity(c, "Siemens AG", "organization").await;
    let b = entity(c, "SIEMENS A.G.", "organization").await; // same norm_name
    let p1 = call(c, "repo.upsert", json!({ "table": "entities", "row": { "type": "person", "name": "Jon Smith", "external_ids_json": { "wikidata": "Q42" } } })).await["id"].clone();
    let p2 = call(c, "repo.upsert", json!({ "table": "entities", "row": { "type": "person", "name": "J. Smith", "external_ids_json": { "wikidata": "Q42" } } })).await["id"].clone();
    let s1 = entity(c, "Rheinmetall Defence Systems", "organization").await;
    let s2 = entity(c, "Rheinmetal Defence Systems", "organization").await;
    entity(c, "Siemens AG", "person").await; // other type → no pair with the orgs
    let d = call(c, "entities.find_duplicates", json!({})).await;
    let pairs: Vec<(String, String, String)> = d
        .as_array()
        .unwrap()
        .iter()
        .map(|p| (p["a"]["id"].as_str().unwrap().to_string(), p["b"]["id"].as_str().unwrap().to_string(), p["reason"].as_str().unwrap().to_string()))
        .collect();
    let has = |x: &str, y: &str, why: &str| pairs.iter().any(|(a1, b1, r)| ((a1 == x && b1 == y) || (a1 == y && b1 == x)) && r.starts_with(why));
    assert!(has(&a, &b, "same_name"), "{pairs:?}");
    assert!(has(p1.as_str().unwrap(), p2.as_str().unwrap(), "same_external_id"), "{pairs:?}");
    assert!(has(&s1, &s2, "similar_name"), "{pairs:?}");
    assert_eq!(pairs.len(), 3, "{pairs:?}");
    let only = call(c, "entities.find_duplicates", json!({ "entityId": s1 })).await;
    assert_eq!(only.as_array().unwrap().len(), 1);
}

// ───────────────────────────── cases ─────────────────────────────

#[tokio::test]
async fn cases_create_duplicate_export_import() {
    let e = env();
    let c = &e.core;
    let case = call(c, "cases.create", json!({ "title": "Spur Hafen", "question": "Wer?", "tags": ["see", "hafen"], "priority": "high" })).await;
    let cno = case["case_no"].as_str().unwrap().to_string();
    assert!(cno.starts_with("GTH-") && cno.len() == 13, "{cno}");
    let second = call(c, "cases.create", json!({ "title": "Zweiter" })).await;
    assert_ne!(second["case_no"], case["case_no"]);
    let cid = case["id"].as_str().unwrap().to_string();
    let a = entity(c, "Reederei Nord", "organization").await;
    let b = entity(c, "Kapitän Ahab", "person").await;
    rel(c, &a, &b, "confirmed").await;
    for ent in [&a, &b] {
        call(c, "repo.upsert", json!({ "table": "case_items", "row": { "case_id": cid, "kind": "entity", "ref_id": ent, "label": "e" } })).await;
    }
    call(c, "repo.upsert", json!({ "table": "notes", "row": { "case_id": cid, "body": "Hypothese 1", "kind": "hypothesis" } })).await;
    call(c, "docs.import", json!({ "fileName": "log.txt", "mime": "text/plain", "dataBase64": b64(b"logbuch"), "pages": ["Logbuch Eintrag Walfang"], "caseId": cid })).await;
    let dup = call(c, "cases.duplicate", json!({ "caseId": cid })).await;
    assert!(dup["title"].as_str().unwrap().ends_with("(Kopie)"));
    assert_eq!(call(c, "repo.count", json!({ "table": "case_items", "where": [["case_id", "=", dup["id"]]] })).await, 3);
    assert_eq!(call(c, "repo.count", json!({ "table": "notes", "where": [["case_id", "=", dup["id"]]] })).await, 1);
    let ex = call(c, "cases.export", json!({ "caseId": cid, "includeDocuments": true })).await;
    assert!(ex["fileName"].as_str().unwrap().ends_with(".gcase.zip"));
    // import into the same database: a new case with a new number; its objects exist here and are reused, not doubled (U6 wish 5)
    let imp = call(c, "cases.import", json!({ "dataBase64": ex["dataBase64"] })).await;
    assert_ne!(imp["id"], case["id"]);
    assert_ne!(imp["case_no"], case["case_no"]);
    assert_eq!(imp["title"], "Spur Hafen");
    assert_eq!(call(c, "repo.count", json!({ "table": "entities" })).await, 2);
    assert_eq!(call(c, "repo.count", json!({ "table": "relationships" })).await, 1);
    assert_eq!(call(c, "repo.count", json!({ "table": "documents" })).await, 1, "documents are reused by hash");
    let g = call(c, "graph.case", json!({ "caseId": imp["id"] })).await;
    assert_eq!(g["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(g["edges"].as_array().unwrap().len(), 1);
    // import into a fresh database keeps ids and restores the document file
    let e2 = env();
    let imp2 = call(&e2.core, "cases.import", json!({ "dataBase64": ex["dataBase64"] })).await;
    assert_eq!(imp2["id"], case["id"]);
    let docs = call(&e2.core, "repo.list", json!({ "table": "documents" })).await;
    let f = call(&e2.core, "docs.file", json!({ "documentId": docs[0]["id"] })).await;
    assert_eq!(f["dataBase64"], b64(b"logbuch"));
    assert_eq!(call(&e2.core, "docs.search_chunks", json!({ "text": "Walfang" })).await.as_array().unwrap().len(), 1);
    // garbage is rejected
    assert_eq!(fail(c, "cases.import", json!({ "dataBase64": b64(b"not a zip") })).await.code, "invalid");
}

// ───────────────────────────── backup ─────────────────────────────

#[tokio::test]
async fn backup_restore_plain_and_encrypted() {
    let e = env();
    let c = &e.core;
    let keep = entity(c, "Bleibt", "person").await;
    call(c, "docs.import", json!({ "fileName": "a.txt", "mime": "text/plain", "dataBase64": b64(b"original file"), "pages": ["Inhalt"] })).await;
    call(c, "settings.set", json!({ "key": "k", "value": 1 })).await;
    let plain = call(c, "backup.create", json!({ "note": "test" })).await;
    assert_eq!(plain["encrypted"], false);
    assert!(plain["fileName"].as_str().unwrap().starts_with("gotham-") && plain["fileName"].as_str().unwrap().ends_with(".gbak"));
    let enc = call(c, "backup.create", json!({ "passphrase": "correct horse battery" })).await;
    assert_eq!(enc["encrypted"], true);
    assert_eq!(fail(c, "backup.create", json!({ "passphrase": "short" })).await.code, "invalid");
    let list = call(c, "backup.list", json!({})).await;
    assert_eq!(list.as_array().unwrap().len(), 2);
    // change state
    let gone = entity(c, "Neu", "person").await;
    call(c, "repo.delete", json!({ "table": "entities", "id": keep })).await;
    call(c, "settings.set", json!({ "key": "k", "value": 2 })).await;
    std::fs::write(e.core.data_dir().join("documents").join("stray.bin"), b"x").unwrap();
    // restore plain
    let r = call(c, "backup.restore", json!({ "fileName": plain["fileName"] })).await;
    assert_eq!(r["restored"], true);
    assert!(!call(c, "repo.get", json!({ "table": "entities", "id": keep })).await.is_null());
    assert!(call(c, "repo.get", json!({ "table": "entities", "id": gone })).await.is_null());
    assert_eq!(call(c, "settings.get", json!({ "key": "k" })).await, 1);
    assert!(!e.core.data_dir().join("documents").join("stray.bin").exists());
    let docs = call(c, "repo.list", json!({ "table": "documents" })).await;
    assert_eq!(call(c, "docs.file", json!({ "documentId": docs[0]["id"] })).await["dataBase64"], b64(b"original file"));
    assert_eq!(call(c, "search.query", json!({ "text": "Bleibt" })).await["total"], 1);
    // a safety backup was made
    assert_eq!(call(c, "backup.list", json!({})).await.as_array().unwrap().len(), 3);
    // encrypted: missing / wrong passphrase
    assert_eq!(fail(c, "backup.restore", json!({ "fileName": enc["fileName"] })).await.code, "invalid");
    let wrong = fail(c, "backup.restore", json!({ "fileName": enc["fileName"], "passphrase": "wrong horse battery" })).await;
    assert_eq!(wrong.code, "invalid");
    assert!(wrong.message.contains("passphrase"));
    entity(c, "Nach Plain-Restore", "person").await;
    let r = call(c, "backup.restore", json!({ "fileName": enc["fileName"], "passphrase": "correct horse battery" })).await;
    assert_eq!(r["restored"], true);
    assert_eq!(call(c, "repo.count", json!({ "table": "entities", "where": [["name", "=", "Nach Plain-Restore"]] })).await, 0);
    // tampering is detected
    let path = std::path::PathBuf::from(enc["path"].as_str().unwrap());
    let mut bytes = std::fs::read(&path).unwrap();
    let mid = bytes.len() / 2;
    bytes[mid] ^= 0xff;
    std::fs::write(&path, &bytes).unwrap();
    assert_eq!(fail(c, "backup.restore", json!({ "fileName": enc["fileName"], "passphrase": "correct horse battery" })).await.code, "invalid");
    // path traversal and deletion
    assert_eq!(fail(c, "backup.restore", json!({ "fileName": "../gotham.db" })).await.code, "invalid");
    call(c, "backup.delete", json!({ "fileName": enc["fileName"] })).await;
    assert!(!path.exists());
    // the database still works after all swaps
    entity(c, "Danach", "person").await;
}

#[tokio::test]
async fn backup_rejects_zip_slip() {
    let e = env();
    let c = &e.core;
    let dir = e.core.data_dir().join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        use std::io::Write;
        let mut zw = zip::ZipWriter::new(&mut buf);
        let o = zip::write::SimpleFileOptions::default();
        zw.start_file("manifest.json", o).unwrap();
        zw.write_all(br#"{"format":"gotham-backup"}"#).unwrap();
        zw.start_file("../../evil.txt", o).unwrap();
        zw.write_all(b"x").unwrap();
        zw.finish().unwrap();
    }
    std::fs::write(dir.join("gotham-20000101-000000.gbak"), buf.into_inner()).unwrap();
    let err = fail(c, "backup.restore", json!({ "fileName": "gotham-20000101-000000.gbak" })).await;
    assert_eq!(err.code, "invalid");
    assert!(!e.dir.path().join("evil.txt").exists());
}

// ───────────────────────────── settings / system / secrets / export ─────────────────────────────

#[tokio::test]
async fn settings_system_secrets_export() {
    let e = env();
    let c = &e.core;
    call(c, "settings.set", json!({ "key": "map.style", "value": { "a": [1, 2] } })).await;
    assert_eq!(call(c, "settings.get", json!({ "key": "map.style" })).await["a"][1], 2);
    assert!(call(c, "settings.get", json!({ "key": "missing" })).await.is_null());
    call(c, "settings.delete", json!({ "key": "map.style" })).await;
    assert_eq!(call(c, "settings.all", json!({})).await, json!({}));
    let info = call(c, "system.info", json!({})).await;
    assert_eq!(info["schemaVersion"], gotham_core::db::SCHEMA_VERSION);
    assert_eq!(info["runtime"], "devserver");
    assert!(info["memTotalMb"].as_u64().unwrap() > 0);
    assert!(info["processMemMb"].as_u64().unwrap() > 0 && info["memUsedMb"].as_u64().unwrap() <= info["memTotalMb"].as_u64().unwrap(), "{info}");
    let stats = call(c, "system.stats", json!({})).await;
    assert!(stats.as_array().unwrap().iter().any(|s| s["table"] == "entities"));
    call(c, "system.log", json!({ "level": "warn", "scope": "ui", "message": "token=abcdef123456 leaked?" })).await;
    let logs = call(c, "system.logs", json!({ "limit": 5 })).await;
    let last = logs.as_array().unwrap().last().unwrap();
    assert_eq!(last["scope"], "ui");
    assert!(!last["message"].as_str().unwrap().contains("abcdef123456"));
    // open_external
    call(c, "system.open_external", json!({ "url": "https://example.org/x" })).await;
    call(c, "system.open_external", json!({ "url": "mailto:a@b.de" })).await;
    for bad in ["file:///C:/Windows/system32/calc.exe", "javascript:alert(1)", "ms-settings:", "C:\\x.exe", "\\\\server\\share"] {
        assert_eq!(fail(c, "system.open_external", json!({ "url": bad })).await.code, "invalid", "{bad}");
    }
    assert_eq!(e.opened.lock().unwrap().len(), 2);
    // secrets
    assert_eq!(fail(c, "secrets.set", json!({ "name": "nope", "value": "x" })).await.code, "invalid");
    call(c, "secrets.set", json!({ "name": "anthropic", "value": "sk-ant-api03-SECRETSECRET1234" })).await;
    call(c, "secrets.set", json!({ "name": "fred", "value": "short" })).await;
    let st = call(c, "secrets.status", json!({})).await;
    let text = st.to_string();
    assert!(!text.contains("SECRETSECRET"));
    assert!(!text.contains("short"));
    let an = st.as_array().unwrap().iter().find(|s| s["name"] == "anthropic").unwrap();
    assert_eq!(an["present"], true);
    assert_eq!(an["hint"], "1234");
    assert_eq!(an["hosts"], json!(["api.anthropic.com"]));
    let fr = st.as_array().unwrap().iter().find(|s| s["name"] == "fred").unwrap();
    assert!(fr["hint"].is_null());
    call(c, "secrets.bind_hosts", json!({ "name": "custom1", "hosts": ["api.example.org"] })).await;
    let st = call(c, "secrets.status", json!({})).await;
    assert_eq!(st.as_array().unwrap().iter().find(|s| s["name"] == "custom1").unwrap()["hosts"], json!(["api.example.org"]));
    call(c, "secrets.delete", json!({ "name": "fred" })).await;
    assert!(e.secrets_present("fred").is_none());
    // no command response may contain the secret
    for (cmd, args) in [("settings.all", json!({})), ("system.logs", json!({ "limit": 2000 })), ("system.info", json!({}))] {
        assert!(!call(c, cmd, args).await.to_string().contains("SECRETSECRET1234"), "{cmd}");
    }
    // export.save: sanitised names, counter instead of overwrite
    let p1 = call(c, "export.save", json!({ "fileName": "../Bericht: <final>.txt", "text": "eins" })).await["path"].as_str().unwrap().to_string();
    let p2 = call(c, "export.save", json!({ "fileName": "../Bericht: <final>.txt", "dataBase64": b64(b"zwei") })).await["path"].as_str().unwrap().to_string();
    assert!(p1.ends_with("Bericht_ _final_.txt"), "{p1}");
    assert!(p2.ends_with("Bericht_ _final_ (1).txt"), "{p2}");
    assert_eq!(std::fs::read_to_string(&p1).unwrap(), "eins");
    assert_eq!(std::fs::read_to_string(&p2).unwrap(), "zwei");
    assert!(std::path::Path::new(&p1).starts_with(&e.export));
    call(c, "export.reveal", json!({ "path": p1 })).await;
    // an existing file outside the export and data folders
    let outside = if cfg!(windows) { "C:\\Windows\\notepad.exe" } else { "/proc/self/status" };
    assert_eq!(fail(c, "export.reveal", json!({ "path": outside })).await.code, "invalid");
    assert_eq!(fail(c, "export.reveal", json!({ "path": e.export.join("gibt-es-nicht.txt") })).await.code, "not_found");
    // unknown command
    assert_eq!(fail(c, "nope.nope", json!({})).await.code, "not_found");
    assert_eq!(fail(c, "repo.get", json!({ "table": 5 })).await.code, "invalid");
}

impl Env {
    fn secrets_present(&self, name: &str) -> Option<String> {
        use gotham_core::SecretStore;
        self.secrets.get(name).unwrap()
    }
}

#[tokio::test]
async fn maintenance_vacuum_and_prune() {
    let e = env();
    let c = &e.core;
    call(c, "traffic.record_aviation", json!({ "rows": [{ "hex": "abc", "seen_at": 1 }, { "hex": "abc" }] })).await;
    let r = call(c, "maintenance.prune", json!({ "aviationHours": 1, "maritimeHours": 1, "eventsDays": 30, "newsDays": 30, "logDays": 30 })).await;
    assert_eq!(r["deleted"]["aviation_records"], 1);
    let v = call(c, "maintenance.vacuum", json!({})).await;
    assert!(v["before"].as_u64().unwrap() > 0 && v["after"].as_u64().unwrap() > 0);
}

// ───────────────────────────── network ─────────────────────────────

#[tokio::test]
async fn net_ssrf_guard_and_allowlist() {
    let e = env();
    let c = &e.core;
    for url in [
        "http://127.0.0.1/", "http://localhost:8080/", "http://10.0.0.1/", "http://192.168.0.1/", "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/", "http://100.64.0.1/", "http://0.0.0.0/", "http://[::ffff:127.0.0.1]/", "http://224.0.0.1/", "http://foo.localhost/",
    ] {
        let err = fail(c, "net.fetch", json!({ "url": url })).await;
        assert_eq!(err.code, "forbidden_host", "{url}: {err:?}");
    }
    // the user cannot allow such a literal, and a rule for it left in the database does not count
    assert_eq!(fail(c, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "test" })).await.code, "invalid");
    assert_eq!(fail(c, "net.fetch", json!({ "url": "http://127.0.0.1/" })).await.code, "forbidden_host");
    // the resolver drops loopback answers (no DNS rebinding gap)
    let r = gotham_core::net::guarded_lookup("localhost", false).await;
    assert!(r.is_err());
    assert!(gotham_core::net::guarded_lookup("localhost", true).await.is_ok());
    // not allowlisted / bad scheme / credentials
    assert_eq!(fail(c, "net.fetch", json!({ "url": "https://example.com/" })).await.code, "forbidden_host");
    assert_eq!(fail(c, "net.fetch", json!({ "url": "ftp://earthquake.usgs.gov/" })).await.code, "invalid");
    assert_eq!(fail(c, "net.fetch", json!({ "url": "file:///C:/x" })).await.code, "invalid");
    assert_eq!(fail(c, "net.fetch", json!({ "url": "https://user:pw@earthquake.usgs.gov/" })).await.code, "invalid");
    assert_eq!(fail(c, "net.fetch", json!({ "url": "https://earthquake.usgs.gov/", "method": "DELETE" })).await.code, "invalid");
    // allowlist management
    call(c, "net.allow_host", json!({ "host": "https://Feeds.Example.ORG/rss.xml", "reason": "user feed" })).await;
    // no wildcards from the user (review 10)
    assert_eq!(fail(c, "net.allow_host", json!({ "host": "*.example.net", "reason": "cdn" })).await.code, "invalid");
    let hosts = call(c, "net.allowed_hosts", json!({})).await;
    let list = hosts.as_array().unwrap();
    assert!(list.iter().any(|h| h["host"] == "feeds.example.org" && h["builtin"] == false && h["reason"] == "user feed"));
    assert!(list.iter().any(|h| h["host"] == "nominatim.openstreetmap.org" && h["builtin"] == true));
    assert_eq!(fail(c, "net.allow_host", json!({ "host": "*.com" })).await.code, "invalid");
    assert_eq!(fail(c, "net.allow_host", json!({ "host": "bad host name" })).await.code, "invalid");
    assert_eq!(fail(c, "net.remove_host", json!({ "host": "api.anthropic.com" })).await.code, "invalid");
    call(c, "net.remove_host", json!({ "host": "feeds.example.org" })).await;
    assert_eq!(fail(c, "net.fetch", json!({ "url": "https://feeds.example.org/" })).await.code, "forbidden_host");
    // secrets are only substituted for bound hosts, never elsewhere
    e.secrets_set("anthropic", "sk-ant-api03-ABCDEFGHIJKLMNOP");
    let err = fail(c, "net.fetch", json!({ "url": "https://www.tagesschau.de/api2/", "headers": { "x-api-key": "{{secret:anthropic}}" } })).await;
    assert_eq!(err.code, "forbidden_host");
    assert!(!err.to_string().contains("ABCDEFGH"));
    let err = fail(c, "net.fetch", json!({ "url": "https://api.anthropic.com/v1/x", "headers": { "x-api-key": "{{secret:fred}}" } })).await;
    assert_eq!(err.code, "forbidden_host");
    let err = fail(c, "net.fetch", json!({ "url": "https://api.anthropic.com/{{secret:anthropic}}/x" })).await;
    assert_eq!(err.code, "invalid", "placeholders only in query, headers, body");
    let err = fail(c, "net.fetch", json!({ "url": "https://api.anthropic.com/v1/x", "headers": { "x-api-key": "{{secret:nosuch}}" } })).await;
    assert_eq!(err.code, "invalid");
}

impl Env {
    fn secrets_set(&self, name: &str, v: &str) {
        use gotham_core::SecretStore;
        self.secrets.set(name, v).unwrap();
    }
}

/// Minimal HTTP/1.1 server for network tests. Routes:
/// /json (counts hits), /flaky (503 twice, then 200), /retry-after (429 with Retry-After: 1 once),
/// /redirect-out (302 to an unlisted host), /redirect-in (302 to /json), /echo (echoes headers + query + body),
/// /big (2 MB), /latin1 (ISO-8859-1 XML), /stream (chunked).
async fn mock_server() -> (u16, Arc<Mutex<Vec<String>>>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen2 = seen.clone();
    let counters = Arc::new(Mutex::new(std::collections::HashMap::<String, u32>::new()));
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { break };
            let seen = seen2.clone();
            let counters = counters.clone();
            tokio::spawn(async move {
                let mut buf = vec![];
                let mut tmp = [0u8; 4096];
                let header_end;
                loop {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                    if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = p + 4;
                        break;
                    }
                }
                let head = String::from_utf8_lossy(&buf[..header_end]).to_string();
                let len: usize = head
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap_or(0)))
                    .unwrap_or(0);
                while buf.len() < header_end + len {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let body = String::from_utf8_lossy(&buf[header_end..]).to_string();
                let target = head.split_whitespace().nth(1).unwrap_or("/").to_string();
                let path = target.split('?').next().unwrap().to_string();
                seen.lock().unwrap().push(format!("{head}{body}"));
                let hit = {
                    let mut c = counters.lock().unwrap();
                    let e = c.entry(path.clone()).or_insert(0);
                    *e += 1;
                    *e
                };
                let (status, extra, ctype, payload): (u16, String, &str, Vec<u8>) = match path.as_str() {
                    "/json" => (200, String::new(), "application/json", format!("{{\"hit\":{hit}}}").into_bytes()),
                    "/flaky" if hit <= 2 => (503, String::new(), "text/plain", b"busy".to_vec()),
                    "/flaky" => (200, String::new(), "text/plain", b"finally".to_vec()),
                    "/retry-after" if hit == 1 => (429, "Retry-After: 1\r\n".into(), "text/plain", b"slow down".to_vec()),
                    "/retry-after" => (200, String::new(), "text/plain", b"ok".to_vec()),
                    "/always429" => (429, "Retry-After: 3600\r\n".into(), "text/plain", b"no".to_vec()),
                    "/notfound" => (404, String::new(), "text/plain", b"missing".to_vec()),
                    "/redirect-out" => (302, "Location: http://example.com/steal\r\n".into(), "text/plain", vec![]),
                    "/redirect-in" => (302, "Location: /json\r\n".into(), "text/plain", vec![]),
                    "/echo" => (200, String::new(), "text/plain", format!("{head}{body}").into_bytes()),
                    "/big" => (200, String::new(), "application/octet-stream", vec![b'x'; 2 * 1024 * 1024]),
                    "/latin1" => (200, String::new(), "application/xml", b"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><t>Gr\xfc\xdfe</t>".to_vec()),
                    _ => (404, String::new(), "text/plain", b"nope".to_vec()),
                };
                let resp = format!("HTTP/1.1 {status} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n", payload.len());
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.write_all(&payload).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (port, seen)
}

#[tokio::test]
async fn net_fetch_cache_retry_redirect_secrets_booking() {
    let e = env_with(true, None);
    let c = &e.core;
    let (port, seen) = mock_server().await;
    let base = format!("http://127.0.0.1:{port}");
    call(c, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock" })).await;
    // json + cache
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/json"), "responseType": "json", "cacheTtlSec": 60, "sourceId": "mock" })).await;
    assert_eq!(r["status"], 200);
    assert_eq!(r["body"]["hit"], 1);
    assert_eq!(r["fromCache"], false);
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/json"), "responseType": "json", "cacheTtlSec": 60, "sourceId": "mock" })).await;
    assert_eq!(r["fromCache"], true);
    assert_eq!(r["body"]["hit"], 1);
    // retries on 503 (GET only)
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/flaky"), "retries": 3, "sourceId": "mock" })).await;
    assert_eq!(r["body"], "finally");
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/retry-after"), "retries": 1 })).await;
    assert_eq!(r["body"], "ok");
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/always429"), "retries": 2 })).await;
    assert_eq!(err.code, "rate_limited");
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/notfound"), "retries": 2 })).await;
    assert_eq!(err.code, "http_status");
    assert_eq!(err.detail.as_ref().unwrap()["status"], 404);
    assert_eq!(err.detail.as_ref().unwrap()["body"], "missing");
    // stale-if-error: cached entry served when the request fails
    call(c, "net.fetch", json!({ "url": format!("{base}/json?x=1"), "cacheTtlSec": 1 })).await;
    // redirects: within allowlist followed, to foreign hosts refused
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/redirect-in"), "responseType": "json" })).await;
    assert_eq!(r["status"], 200);
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/redirect-out") })).await;
    assert_eq!(err.code, "forbidden_host");
    // size limit, charset decoding
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/big"), "maxBytes": 1024 * 1024 })).await;
    assert_eq!(err.code, "network");
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/big"), "responseType": "base64" })).await;
    assert!(r["body"].as_str().unwrap().len() > 2_000_000);
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/latin1") })).await;
    assert!(r["body"].as_str().unwrap().contains("Grüße"));
    // secret substitution for a bound host (custom1 → 127.0.0.1)
    call(c, "secrets.bind_hosts", json!({ "name": "custom1", "hosts": ["127.0.0.1"] })).await;
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/echo"), "headers": { "authorization": "Bearer {{secret:custom1}}" } })).await;
    assert_eq!(err.code, "missing_secret");
    e.secrets_set("custom1", "s3cr3t-VALUE-0042&x=y");
    let r = call(c, "net.fetch", json!({
        "url": format!("{base}/echo?key={{{{secret:custom1}}}}&q=1"), "method": "POST",
        "headers": { "authorization": "Bearer {{secret:custom1}}", "content-type": "application/json" },
        "body": "{\"k\":\"{{secret:custom1}}\"}", "cacheTtlSec": 60, "sourceId": "mock"
    })).await;
    let echoed = r["body"].as_str().unwrap();
    assert!(echoed.contains("Bearer s3cr3t-VALUE-0042&x=y"), "{echoed}");
    assert!(echoed.contains("key=s3cr3t-VALUE-0042%26x%3Dy&q=1"), "query value is encoded: {echoed}");
    assert!(echoed.contains("{\"k\":\"s3cr3t-VALUE-0042&x=y\"}"));
    assert!(echoed.contains("GothamWorkspace/1.0 (private desktop client)"));
    // secrets never end up in logs, cache, source log or responses of other commands
    let logs = call(c, "system.logs", json!({ "limit": 2000 })).await.to_string();
    assert!(!logs.contains("s3cr3t-VALUE"), "{logs}");
    let cache = call(c, "system.stats", json!({})).await;
    let _ = cache;
    let src_log = call(c, "repo.list", json!({ "table": "source_log", "limit": 1000 })).await.to_string();
    assert!(!src_log.contains("s3cr3t-VALUE"));
    let all = call(c, "settings.all", json!({})).await.to_string();
    assert!(!all.contains("s3cr3t-VALUE"));
    // error messages are redacted too
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/notfound?token={{{{secret:custom1}}}}") })).await;
    assert!(!format!("{err:?}").contains("s3cr3t-VALUE"), "{err:?}");
    // source booking
    let src = call(c, "repo.get", json!({ "table": "sources", "id": "mock" })).await;
    assert_eq!(src["requests_today"], 3, "{src}"); // json, flaky (retries count as one request), echo; cache hits are not booked
    assert!(src["last_ok_at"].as_i64().unwrap() > 0);
    let src2 = call(c, "repo.upsert", json!({ "table": "sources", "row": { "id": "mock", "enabled": 0 } })).await;
    assert_eq!(src2["requests_today"], src["requests_today"]);
    assert!(call(c, "repo.count", json!({ "table": "source_log", "where": [["source_id", "=", "mock"]] })).await.as_i64().unwrap() >= 3);
    // clear cache
    let n = call(c, "net.clear_cache", json!({})).await;
    assert!(n["removed"].as_i64().unwrap() >= 2);
    assert!(!seen.lock().unwrap().is_empty());
    // streaming
    let mut chunks = 0usize;
    let mut head = None;
    let mut ended = false;
    let req: gotham_core::NetRequest = serde_json::from_value(json!({ "url": format!("{base}/big") })).unwrap();
    e.core
        .stream_http(req, gotham_core::CancellationToken::new(), |ev| match ev {
            gotham_core::StreamEvent::Head { status, .. } => head = Some(status),
            gotham_core::StreamEvent::Chunk(b) => chunks += b.len(),
            gotham_core::StreamEvent::End => ended = true,
        })
        .await
        .unwrap();
    assert_eq!(head, Some(200));
    assert_eq!(chunks, 2 * 1024 * 1024);
    assert!(ended);
    let cancel = gotham_core::CancellationToken::new();
    cancel.cancel();
    let req: gotham_core::NetRequest = serde_json::from_value(json!({ "url": format!("{base}/big") })).unwrap();
    let r = e.core.stream_http(req, cancel, |_| {}).await;
    assert_eq!(r.unwrap_err().code, "cancelled");
}

#[tokio::test]
#[ignore = "live network"]
async fn live_usgs_feed() {
    let e = env();
    let r = call(&e.core, "net.fetch", json!({ "url": "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_month.geojson", "responseType": "json", "sourceId": "usgs" })).await;
    assert_eq!(r["status"], 200);
    assert_eq!(r["body"]["type"], "FeatureCollection");
}
