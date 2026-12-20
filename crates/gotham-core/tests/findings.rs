//! Regression tests for the findings in docs/review/data-verifier.md (numbers refer to that report).

use gotham_core::{Core, CoreError, CoreOptions, MemoryStore};
use serde_json::{json, Value};
use std::sync::Arc;

struct Env {
    core: Core,
    _dir: tempfile::TempDir,
}

fn env_with(allow_private: bool) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let mut opts = CoreOptions::new(dir.path().join("data"));
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    opts.export_dir = Some(dir.path().join("exports"));
    opts.allow_private_network = allow_private;
    Env { core: Core::open_with(opts).unwrap(), _dir: dir }
}

fn env() -> Env {
    env_with(false)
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

async fn put(c: &Core, table: &str, row: Value) -> String {
    call(c, "repo.upsert", json!({ "table": table, "row": row })).await["id"].as_str().unwrap().to_string()
}

async fn seed_search(c: &Core) {
    for (name, country) in [("Deutsche Bahn AG", Some("DE")), ("Siemens Energy", Some("DE")), ("Électricité de France", Some("FR")), ("Bahn ohne Land", None)] {
        put(c, "entities", json!({ "name": name, "type": "organization", "country": country })).await;
    }
    call(c, "news.upsert_many", json!({ "articles": [
        { "feed_id": "f", "publisher": "Reuters", "title": "Bahn streikt in Berlin", "summary": "Streik der Lokführer", "url": "https://a.example/1",
          "published_at": 1_704_153_600_000i64, "scope": "national", "category": "wirtschaft", "country": "DE", "place": "Berlin" },
        { "feed_id": "f", "publisher": "AFP", "title": "Energiekrise in Paris", "summary": "Strompreise steigen", "url": "https://a.example/2",
          "published_at": 1_672_531_200_000i64, "scope": "world", "category": "wirtschaft", "country": "FR", "place": "Paris" }
    ]})).await;
}

async fn titles(c: &Core, args: Value) -> Vec<String> {
    let r = call(c, "search.query", args).await;
    let mut t: Vec<String> = r["hits"].as_array().unwrap().iter().map(|h| h["title"].as_str().unwrap().to_string()).collect();
    t.sort();
    // exact and fuzzy hits are counted apart (finding 13)
    assert_eq!((r["total"].as_i64().unwrap() + r["fuzzyTotal"].as_i64().unwrap()) as usize, t.len(), "{r}");
    t
}

// ───────────── 1: negated field filters ─────────────

#[tokio::test]
async fn f1_negated_field_filters_exclude() {
    let e = env();
    let c = &e.core;
    seed_search(c).await;
    let q = |text: &str| json!({ "text": text, "fuzzy": false });
    let (paris, berlin) = ("Energiekrise in Paris", "Bahn streikt in Berlin");
    assert_eq!(titles(c, q("type:article -source:reuters")).await, [paris]);
    assert_eq!(titles(c, q("type:article NOT source:Reuters")).await, [paris]);
    assert_eq!(titles(c, q("type:article -country:DE")).await, [paris]);
    assert_eq!(titles(c, q("type:article -(country:DE)")).await, [paris]);
    assert_eq!(titles(c, q("type:article -location:\"Paris\"")).await, [berlin]);
    assert_eq!(titles(c, q("type:article -after:2023-06-01")).await, [paris]);
    assert_eq!(titles(c, q("type:article -before:2023-06-01")).await, [berlin]);
    // rows without a country are not from DE
    assert_eq!(titles(c, q("bahn -country:DE")).await, ["Bahn ohne Land"]);
    assert_eq!(titles(c, q("bahn -type:article")).await, ["Bahn ohne Land", "Deutsche Bahn AG"]);
    assert_eq!(titles(c, q("bahn -kind:entity")).await, [berlin]);
    // a field without a value must not pass its minus on to the next word
    assert_eq!(titles(c, q("bahn -type: berlin")).await, [berlin]);
    let parsed = |r: Value| r["parsed"].as_str().unwrap().to_string();
    assert!(parsed(call(c, "search.query", q("bahn -country:DE")).await).contains("-country:DE"));
    // filters cannot be bound to one OR branch: say so instead of hiding it
    let hint = "field filters apply to the whole query";
    assert!(parsed(call(c, "search.query", q("(berlin country:DE) OR (paris country:FR)")).await).contains(hint));
    assert!(!parsed(call(c, "search.query", q("(berlin OR paris) country:FR")).await).contains(hint));
}

// ───────────── 2: fuzzy fallback keeps exclusions ─────────────

#[tokio::test]
async fn f2_fuzzy_respects_exclusions_and_phrases() {
    let e = env();
    let c = &e.core;
    seed_search(c).await;
    let q = |text: &str| json!({ "text": text });
    let none: [&str; 0] = [];
    assert_eq!(titles(c, q("siemens -energy")).await, none);
    assert_eq!(titles(c, q("siemens NOT (energy OR gas)")).await, none);
    assert_eq!(titles(c, q("(siemens -energy)")).await, none);
    assert_eq!(titles(c, q("siemns -energy")).await, none);
    assert_eq!(titles(c, q("siemns -gas")).await, ["Siemens Energy"], "unrelated exclusions do not block the fallback");
    // a phrase asks for exactly this wording
    assert_eq!(titles(c, q("\"energy siemens\"")).await, none);
}

// ───────────── 5: database errors are not "nothing found" ─────────────

#[tokio::test]
async fn f5_broken_index_is_reported() {
    for table in ["search_fts", "search_tri"] {
        let e = env();
        let c = &e.core;
        seed_search(c).await;
        let db = rusqlite::Connection::open(c.data_dir().join("gotham.db")).unwrap();
        db.execute_batch(&format!("DROP TABLE {table}")).unwrap();
        drop(db);
        assert_eq!(fail(c, "search.query", json!({ "text": "siemns" })).await.code, "db", "{table}");
        if table == "search_fts" {
            assert_eq!(fail(c, "search.query", json!({ "text": "-siemens" })).await.code, "db");
            assert_eq!(fail(c, "search.suggest", json!({ "prefix": "sie" })).await.code, "db");
        }
    }
}

// ───────────── 4: a shared name is only a suspicion ─────────────

async fn org(c: &Core, name: &str, country: Option<&str>, ids: Value) -> String {
    put(c, "entities", json!({ "type": "organization", "name": name, "country": country, "external_ids_json": ids })).await
}

/// (score, reason) of the pair, if it was reported.
fn pair(d: &Value, x: &str, y: &str) -> Option<(f64, String)> {
    d.as_array().unwrap().iter().find_map(|p| {
        let (a, b) = (p["a"]["id"].as_str().unwrap(), p["b"]["id"].as_str().unwrap());
        ((a, b) == (x, y) || (a, b) == (y, x)).then(|| (p["score"].as_f64().unwrap(), p["reason"].as_str().unwrap().to_string()))
    })
}

#[tokio::test]
async fn f4_names_rank_below_ids_and_conflicts_are_excluded() {
    let e = env();
    let c = &e.core;
    let m1 = org(c, "Müller GmbH", Some("DE"), json!({ "lei": "A" })).await;
    let m2 = org(c, "Müller AG", Some("CH"), json!({ "lei": "B" })).await;
    let m3 = org(c, "Müller AG", Some("AT"), json!({})).await;
    let zoo = org(c, "Zoo Berlin", None, json!({})).await;
    let berlin = org(c, "Berlin", None, json!({})).await;
    let ab = put(c, "entities", json!({ "type": "person", "name": "Ab de Villiers" })).await;
    let dv = put(c, "entities", json!({ "type": "person", "name": "de Villiers" })).await;
    let l1 = org(c, "Nordlicht Reederei", Some("DE"), json!({ "lei": "SAME" })).await;
    let l2 = org(c, "NR Shipping", Some("DE"), json!({ "LEI": "same" })).await;
    let s1 = org(c, "Hansa Werke GmbH", Some("DE"), json!({})).await;
    let s2 = org(c, "Hansa Werke GmbH", Some("de"), json!({})).await;
    let s3 = org(c, "Hansa Werke GmbH", None, json!({})).await;
    let d = call(c, "entities.find_duplicates", json!({})).await;
    assert_eq!(pair(&d, &m1, &m2), None, "different LEI: {d}");
    assert_eq!(pair(&d, &m1, &m3), Some((0.5, "same_name;different_legal_form;different_country".into())));
    assert_eq!(pair(&d, &zoo, &berlin), None);
    assert_ne!(pair(&d, &ab, &dv).map(|p| p.1.starts_with("same_name")), Some(true));
    assert_eq!(pair(&d, &l1, &l2), Some((0.99, "same_external_id:lei".into())));
    assert_eq!(pair(&d, &s1, &s2), Some((0.9, "same_name".into())));
    assert_eq!(pair(&d, &s1, &s3), Some((0.75, "same_name;country_unknown".into())));
    assert!(d[0]["reason"].as_str().unwrap().starts_with("same_external_id"), "the shared LEI comes first");
}

#[tokio::test]
async fn f4_focus_compares_against_all() {
    let e = env();
    let c = &e.core;
    let mut last = String::new();
    for _ in 0..120 {
        last = org(c, "Hansa Werke GmbH", Some("DE"), json!({})).await;
    }
    let d = call(c, "entities.find_duplicates", json!({ "entityId": last, "limit": 1000 })).await;
    assert_eq!(d.as_array().unwrap().len(), 119);
}

// ───────────── 3: unmerge keeps later changes ─────────────

async fn merge(c: &Core, winner: &str, loser: &str) -> String {
    call(c, "entities.merge", json!({ "winnerId": winner, "loserId": loser })).await["mergeId"].as_str().unwrap().to_string()
}

async fn get(c: &Core, table: &str, id: &str) -> Value {
    call(c, "repo.get", json!({ "table": table, "id": id })).await
}

async fn delete(c: &Core, table: &str, id: &str) {
    call(c, "repo.delete", json!({ "table": table, "id": id })).await;
}

async fn link(c: &Core, from: &str, to: &str) -> String {
    put(c, "relationships", json!({ "from_id": from, "to_id": to, "type": "linked", "status": "proposed" })).await
}

#[tokio::test]
async fn f3_unmerge_keeps_edits_and_deletions() {
    let e = env();
    let c = &e.core;
    let w = org(c, "Winner", None, json!({})).await;
    let l = put(c, "entities", json!({ "type": "organization", "name": "Loser", "description": "from loser", "country": "DE" })).await;
    let other = org(c, "Other", None, json!({})).await;
    let gone = org(c, "Gone", None, json!({})).await;
    let note = put(c, "notes", json!({ "entity_id": l, "body": "alt" })).await;
    let deleted_note = put(c, "notes", json!({ "entity_id": l, "body": "x" })).await;
    let r = link(c, &other, &l).await;
    let deleted_rel = link(c, &l, &other).await;
    let cascaded_rel = link(c, &l, &gone).await;
    let loop_rel = link(c, &w, &l).await;
    let own_loop = link(c, &w, &w).await;
    let case = call(c, "cases.create", json!({ "title": "K" })).await["id"].as_str().unwrap().to_string();
    for id in [&w, &l] {
        put(c, "case_items", json!({ "case_id": case, "kind": "entity", "ref_id": id, "label": "e" })).await;
    }
    let mid = merge(c, &w, &l).await;
    assert_eq!(get(c, "relationships", &own_loop).await["to_id"], w, "f: the winner's own self reference stays");
    assert!(get(c, "relationships", &loop_rel).await.is_null());
    // changes after the merge
    put(c, "notes", json!({ "id": note, "body": "neu" })).await;
    put(c, "relationships", json!({ "id": r, "status": "confirmed" })).await;
    put(c, "entities", json!({ "id": w, "description": "edited", "aliases_json": ["Loser", "Mine"] })).await;
    delete(c, "notes", &deleted_note).await;
    delete(c, "relationships", &deleted_rel).await;
    delete(c, "entities", &gone).await;
    delete(c, "cases", &case).await;
    call(c, "entities.unmerge", json!({ "mergeId": mid })).await;

    let n = get(c, "notes", &note).await;
    assert_eq!((&n["body"], &n["entity_id"]), (&json!("neu"), &json!(l)), "a");
    let rel = get(c, "relationships", &r).await;
    assert_eq!((&rel["status"], &rel["to_id"]), (&json!("confirmed"), &json!(l)), "b: relationship");
    let win = get(c, "entities", &w).await;
    assert_eq!(win["description"], "edited", "b: winner");
    assert_eq!(win["aliases_json"], json!(["Mine"]), "only the alias added by the merge goes");
    assert!(win["country"].is_null(), "untouched field taken over by the merge is reset");
    for (t, id) in [("notes", &deleted_note), ("relationships", &deleted_rel), ("relationships", &cascaded_rel)] {
        assert!(get(c, t, id).await.is_null(), "c/d: {t} stays deleted");
    }
    let back = get(c, "relationships", &loop_rel).await;
    assert_eq!((&back["from_id"], &back["to_id"]), (&json!(w), &json!(l)), "removed by the merge itself, so it returns");
    assert!(get(c, "entities", &l).await["merged_into"].is_null());
    let log = call(c, "repo.list", json!({ "table": "audit_logs", "where": [["action", "=", "unmerge"]] })).await;
    assert_eq!(log.as_array().unwrap().len(), 1, "{log}");
}

#[tokio::test]
async fn f3_unmerge_refuses_while_a_later_merge_is_open() {
    let e = env();
    let c = &e.core;
    let (a, b, t) = (org(c, "A", None, json!({})).await, org(c, "B", None, json!({})).await, org(c, "C", None, json!({})).await);
    let note = put(c, "notes", json!({ "entity_id": b, "body": "n" })).await;
    let first = merge(c, &a, &b).await;
    let second = merge(c, &t, &a).await;
    let err = fail(c, "entities.unmerge", json!({ "mergeId": first })).await;
    assert_eq!(err.code, "conflict");
    assert_eq!(err.detail.unwrap()["mergeId"], second);
    assert_eq!(get(c, "entities", &a).await["merged_into"], t, "nothing changed");
    call(c, "entities.unmerge", json!({ "mergeId": second })).await;
    call(c, "entities.unmerge", json!({ "mergeId": first })).await;
    assert_eq!(get(c, "notes", &note).await["entity_id"], b);
}

// ═════════════ findings 6 to 23, both "VERMUTET" items and the open points of PROJECT_STATUS.md ═════════════

/// status, extra header lines (each ending in \r\n), content type, body
type Reply = (u16, &'static str, &'static str, Vec<u8>);

/// Minimal HTTP/1.1 server. `route(path, hit, request head)` decides the answer; `hit` counts requests per path from 1.
async fn mock(route: fn(&str, u32, &str) -> Reply) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let counters = Arc::new(std::sync::Mutex::new(std::collections::HashMap::<String, u32>::new()));
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { break };
            let counters = counters.clone();
            tokio::spawn(async move {
                let mut buf = vec![];
                let mut tmp = [0u8; 4096];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                // a request body (POST) belongs to the request head the route sees
                let head_end = buf.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
                let announced = String::from_utf8_lossy(&buf[..head_end])
                    .lines()
                    .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok()))
                    .unwrap_or(0);
                while buf.len() < head_end + announced {
                    let n = sock.read(&mut tmp).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let head = String::from_utf8_lossy(&buf).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap().to_string();
                let hit = {
                    let mut c = counters.lock().unwrap();
                    let e = c.entry(path.clone()).or_insert(0);
                    *e += 1;
                    *e
                };
                let (status, extra, ctype, payload) = route(&path, hit, &head);
                let resp = format!("HTTP/1.1 {status} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n", payload.len());
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.write_all(&payload).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    format!("http://127.0.0.1:{port}")
}

async fn net_env(route: fn(&str, u32, &str) -> Reply) -> (Env, String) {
    let e = env_with(true);
    let base = mock(route).await;
    call(&e.core, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock" })).await;
    (e, base)
}

async fn expire() {
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
}

const CHALLENGE: &str = "<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script src=\"/cdn-cgi/challenge-platform/h/b/orchestrate\"></script></body></html>";
const ERROR_PAGE: &str = "<!doctype html>\n<html><head><title>Wartungsarbeiten</title></head><body><p>Bitte später erneut versuchen.</p></body></html>";

// ───────────── 6: a block page with HTTP 200 is an error and never replaces good data ─────────────

fn route6(path: &str, hit: u32, _: &str) -> Reply {
    match path {
        "/feed" if hit == 1 => (200, "", "application/xml", b"<rss/>".to_vec()),
        "/feed" | "/never" => (200, "", "text/html", CHALLENGE.as_bytes().to_vec()),
        "/mitigated" => (200, "cf-mitigated: challenge\r\n", "application/json", b"{}".to_vec()),
        "/maintenance" | "/page" => (200, "", "text/html", ERROR_PAGE.as_bytes().to_vec()),
        "/image" => (200, "", "image/jpeg", ERROR_PAGE.as_bytes().to_vec()),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn f6_block_page_with_200_is_an_error_and_keeps_the_cache() {
    let (e, base) = net_env(route6).await;
    let c = &e.core;
    let feed = json!({ "url": format!("{base}/feed"), "expect": "xml", "cacheTtlSec": 1, "sourceId": "m6", "retries": 0 });
    let first = call(c, "net.fetch", feed.clone()).await;
    assert_eq!((&first["body"], &first["stale"]), (&json!("<rss/>"), &json!(false)));
    expire().await;
    let r = call(c, "net.fetch", feed.clone()).await;
    assert_eq!(r["body"], "<rss/>", "the old good entry is served: {r}");
    assert_eq!((&r["stale"], &r["fromCache"]), (&json!(true), &json!(true)));
    assert_eq!(r["fetchedAt"], first["fetchedAt"], "time of the good fetch, not of the failed one");
    assert_eq!((&r["staleReason"]["code"], &r["staleReason"]["status"]), (&json!("blocked"), &json!(200)), "{r}");
    let src = get(c, "sources", "m6").await;
    assert!(src["last_err_at"].as_i64().unwrap() > src["last_ok_at"].as_i64().unwrap(), "booked as a failure: {src}");
    assert!(src["last_error"].as_str().unwrap().contains("block"), "{src}");
    // the block page did not get into the cache: a third call still has the feed
    assert_eq!(call(c, "net.fetch", feed).await["body"], "<rss/>");
    // without a cached copy the caller gets the error, also for direct callers of net.fetch
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/never"), "expect": "json", "responseType": "json", "cacheTtlSec": 60 })).await;
    assert_eq!(err.code, "blocked", "{err:?}");
    assert_eq!(err.detail.as_ref().unwrap()["status"], 200);
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/never"), "expect": "text", "cacheTtlSec": 60 })).await;
    assert_eq!(err.code, "blocked", "a challenge is no content, whatever was expected");
    assert_eq!(call(c, "repo.count", json!({ "table": "source_log", "where": [["level", "=", "error"]] })).await, 2, "both failed attempts of the source are booked");
    // the header alone is enough, with or without `expect`
    assert_eq!(fail(c, "net.fetch", json!({ "url": format!("{base}/mitigated"), "responseType": "json" })).await.code, "blocked");
    // an ordinary HTML page instead of data is unusable, but not a block
    for (path, expect, response_type) in [("/maintenance", "json", "json"), ("/maintenance", "csv", "text"), ("/image", "bytes", "base64"), ("/image", "image", "base64")] {
        let err = fail(c, "net.fetch", json!({ "url": format!("{base}{path}"), "expect": expect, "responseType": response_type, "cacheTtlSec": 60 })).await;
        assert_eq!((err.code.as_str(), &err.detail.as_ref().unwrap()["reason"]), ("invalid", &json!("html")), "{path} {expect}: {err:?}");
    }
    // HTML is fine where a page is expected, and callers that expect nothing are not affected
    assert!(call(c, "net.fetch", json!({ "url": format!("{base}/page"), "expect": "text" })).await["body"].as_str().unwrap().contains("Wartungsarbeiten"));
    assert!(call(c, "net.fetch", json!({ "url": format!("{base}/page") })).await["body"].as_str().unwrap().contains("Wartungsarbeiten"));
    assert_eq!(fail(c, "net.fetch", json!({ "url": format!("{base}/page"), "expect": "pdf" })).await.code, "invalid", "unknown expectation");
}

// ───────────── 7: redirects are visible ─────────────

fn route7(path: &str, _: u32, _: &str) -> Reply {
    match path {
        "/artikel/5" => (302, "Location: /login?next=5\r\n", "text/plain", vec![]),
        "/login" => (200, "", "text/html", b"<html><body>Anmelden</body></html>".to_vec()),
        "/direct" => (200, "", "text/plain", b"ok".to_vec()),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn f7_redirect_target_is_reported_and_cached() {
    let (e, base) = net_env(route7).await;
    let c = &e.core;
    let req = json!({ "url": format!("{base}/artikel/5"), "cacheTtlSec": 60 });
    let r = call(c, "net.fetch", req.clone()).await;
    assert_eq!((&r["redirected"], &r["finalUrl"]), (&json!(true), &json!(format!("{base}/login?next=5"))), "{r}");
    let cached = call(c, "net.fetch", req).await;
    assert_eq!(cached["fromCache"], true);
    assert_eq!((&cached["redirected"], &cached["finalUrl"]), (&json!(true), &json!(format!("{base}/login?next=5"))), "{cached}");
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/direct#frag") })).await;
    assert_eq!((&r["redirected"], &r["finalUrl"]), (&json!(false), &json!(format!("{base}/direct"))), "{r}");
}

// ───────────── 8: why data is stale ─────────────

fn route8(path: &str, hit: u32, _: &str) -> Reply {
    match path {
        "/flip" if hit == 1 => (200, "", "text/plain", b"good".to_vec()),
        "/flip" => (503, "", "text/plain", b"maintenance".to_vec()),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn f8_stale_data_carries_the_reason() {
    let (e, base) = net_env(route8).await;
    let c = &e.core;
    let req = json!({ "url": format!("{base}/flip"), "cacheTtlSec": 1, "sourceId": "m8", "retries": 0 });
    call(c, "net.fetch", req.clone()).await;
    expire().await;
    let r = call(c, "net.fetch", req).await;
    assert_eq!((&r["body"], &r["stale"]), (&json!("good"), &json!(true)));
    assert_eq!((&r["staleReason"]["code"], &r["staleReason"]["status"]), (&json!("http_status"), &json!(503)), "{r}");
    assert!(r["staleReason"]["message"].as_str().unwrap().contains("503"));
    let log = call(c, "repo.list", json!({ "table": "source_log", "where": [["source_id", "=", "m8"]], "orderBy": [{ "col": "id", "desc": true }], "limit": 1 })).await;
    assert_eq!((&log[0]["level"], &log[0]["status"]), (&json!("error"), &json!(503)), "{log}");
    let src = get(c, "sources", "m8").await;
    let msg = src["last_error"].as_str().unwrap();
    assert!(msg.contains("503") && !msg.contains("→ 200"), "{msg}");
    // without the fallback the caller gets the error itself
    let strict = json!({ "url": format!("{base}/flip"), "cacheTtlSec": 1, "retries": 0, "staleIfError": false });
    assert_eq!(fail(c, "net.fetch", strict).await.code, "http_status");
}

// ───────────── 19, 20 and the cache key ─────────────

fn route19(path: &str, hit: u32, head: &str) -> Reply {
    let header = |name: &str| head.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix(name).map(|_| l[name.len()..].trim().to_string())).unwrap_or_default();
    match path {
        "/count" => (200, "", "application/json", format!("{{\"hit\":{hit}}}").into_bytes()),
        "/empty" if hit == 1 => (200, "", "application/json", b"{\"ok\":true}".to_vec()),
        "/empty" | "/void" => (200, "", "application/json", vec![]),
        "/nocontent" => (204, "", "application/json", vec![]),
        "/auth" => (200, "", "text/plain", format!("auth={} key={}", header("authorization:"), header("x-api-key:")).into_bytes()),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn f19_shorter_ttl_is_respected() {
    let (e, base) = net_env(route19).await;
    let c = &e.core;
    let req = |ttl: i64| json!({ "url": format!("{base}/count"), "responseType": "json", "cacheTtlSec": ttl });
    assert_eq!(call(c, "net.fetch", req(86_400)).await["body"]["hit"], 1);
    assert_eq!(call(c, "net.fetch", req(86_400)).await["fromCache"], true);
    expire().await;
    let r = call(c, "net.fetch", req(1)).await;
    assert_eq!((&r["body"]["hit"], &r["fromCache"], &r["stale"]), (&json!(2), &json!(false), &json!(false)), "one second was asked for: {r}");
}

#[tokio::test]
async fn f20_empty_body_is_not_a_result() {
    let (e, base) = net_env(route19).await;
    let c = &e.core;
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/void"), "responseType": "json", "cacheTtlSec": 60 })).await;
    assert_eq!((err.code.as_str(), &err.detail.as_ref().unwrap()["reason"]), ("invalid", &json!("empty")), "{err:?}");
    assert_eq!(call(c, "repo.count", json!({ "table": "source_log" })).await, 0);
    assert_eq!(fail(c, "net.fetch", json!({ "url": format!("{base}/void"), "expect": "csv" })).await.code, "invalid");
    assert_eq!(call(c, "net.fetch", json!({ "url": format!("{base}/void") })).await["body"], "", "plain text may be empty");
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/nocontent"), "responseType": "json" })).await;
    assert_eq!((&r["status"], &r["body"]), (&json!(204), &Value::Null));
    // an empty answer does not push out the stored one
    let req = json!({ "url": format!("{base}/empty"), "responseType": "json", "cacheTtlSec": 1, "retries": 0 });
    call(c, "net.fetch", req.clone()).await;
    expire().await;
    let r = call(c, "net.fetch", req).await;
    assert_eq!((&r["body"]["ok"], &r["stale"], &r["staleReason"]["code"]), (&json!(true), &json!(true), &json!("invalid")), "{r}");
}

#[tokio::test]
async fn cache_key_covers_credentials() {
    let (e, base) = net_env(route19).await;
    let c = &e.core;
    call(c, "secrets.bind_hosts", json!({ "name": "custom1", "hosts": ["127.0.0.1"] })).await;
    call(c, "secrets.set", json!({ "name": "custom1", "value": "first-key-0001" })).await;
    let req = json!({ "url": format!("{base}/auth"), "headers": { "authorization": "Bearer {{secret:custom1}}" }, "cacheTtlSec": 3600 });
    assert!(call(c, "net.fetch", req.clone()).await["body"].as_str().unwrap().contains("first-key-0001"));
    assert_eq!(call(c, "net.fetch", req.clone()).await["fromCache"], true);
    call(c, "secrets.set", json!({ "name": "custom1", "value": "second-key-0002" })).await;
    let r = call(c, "net.fetch", req.clone()).await;
    assert_eq!(r["fromCache"], false, "answers fetched with the old key are gone");
    assert!(r["body"].as_str().unwrap().contains("second-key-0002"));
    call(c, "secrets.delete", json!({ "name": "custom1" })).await;
    assert_eq!(fail(c, "net.fetch", req).await.code, "missing_secret", "no stale answer of a removed key");
    // literal credentials are part of the key
    let with = |key: &str| json!({ "url": format!("{base}/auth"), "headers": { "x-api-key": key }, "cacheTtlSec": 3600 });
    assert!(call(c, "net.fetch", with("alpha")).await["body"].as_str().unwrap().contains("key=alpha"));
    let r = call(c, "net.fetch", with("beta")).await;
    assert_eq!((r["fromCache"].clone(), r["body"].as_str().unwrap().contains("key=beta")), (json!(false), true), "{r}");
    assert_eq!(call(c, "net.fetch", with("alpha")).await["fromCache"], true);
    let rows = rusqlite::Connection::open(c.data_dir().join("gotham.db")).unwrap();
    let keys: String = rows.query_row("SELECT group_concat(key || url) FROM http_cache", [], |r| r.get(0)).unwrap();
    assert!(!keys.contains("alpha") && !keys.contains("key-000"), "{keys}");
}

// ───────────── 9: a later fetch with less detail keeps what is known ─────────────

fn ev(id: &str, extra: Value) -> Value {
    let mut e = json!({ "id": id, "layer_id": "quakes", "source_id": "usgs", "title": "Beben" });
    e.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    e
}

#[tokio::test]
async fn f9_refetch_keeps_better_data() {
    let e = env();
    let c = &e.core;
    let full = ev("usgs:1", json!({ "type": "quake", "summary": "M 5", "status": "reviewed", "severity": 3, "event_time": 1000, "fetched_at": 5000,
        "lat": 50.5, "lon": 7.5, "country": "DE", "region": "Eifel", "url": "https://x.example/1", "group_key": "g", "props_json": { "mag": 5 } }));
    assert_eq!(call(c, "events.upsert_many", json!({ "events": [full] })).await["inserted"], 1);
    // the same id from a poorer endpoint: only what it delivers changes (null counts as "not delivered")
    let poor = ev("usgs:1", json!({ "title": "Beben, aktualisiert", "fetched_at": 6000, "summary": null, "lat": null, "lon": null, "severity": null, "props_json": null }));
    let r = call(c, "events.upsert_many", json!({ "events": [poor] })).await;
    assert_eq!((&r["inserted"], &r["updated"]), (&json!(0), &json!(1)));
    let row = get(c, "events", "usgs:1").await;
    assert_eq!(row["title"], "Beben, aktualisiert");
    assert_eq!(row["fetched_at"], 6000);
    for (k, v) in [("lat", json!(50.5)), ("lon", json!(7.5)), ("country", json!("DE")), ("region", json!("Eifel")), ("severity", json!(3)), ("type", json!("quake")),
        ("summary", json!("M 5")), ("status", json!("reviewed")), ("event_time", json!(1000)), ("url", json!("https://x.example/1")), ("group_key", json!("g")), ("props_json", json!({ "mag": 5 }))] {
        assert_eq!(row[k], v, "{k} kept: {row}");
    }
    let on_map = call(c, "events.query", json!({ "bbox": [7.0, 50.0, 8.0, 51.0] })).await;
    assert_eq!(on_map.as_array().unwrap().len(), 1, "the point stays on the map");
    let hit = &call(c, "search.query", json!({ "text": "aktualisiert", "fuzzy": false })).await["hits"][0];
    assert_eq!((&hit["country"], &hit["place"], &hit["lat"]), (&json!("DE"), &json!("Eifel"), &json!(50.5)), "{hit}");
    // an older fetch arriving late changes nothing
    let late = ev("usgs:1", json!({ "title": "veraltet", "severity": 1, "fetched_at": 5500 }));
    let r = call(c, "events.upsert_many", json!({ "events": [late] })).await;
    assert_eq!((&r["inserted"], &r["updated"], &r["skipped"]), (&json!(0), &json!(0), &json!(1)), "{r}");
    let row = get(c, "events", "usgs:1").await;
    assert_eq!((&row["title"], &row["severity"], &row["fetched_at"]), (&json!("Beben, aktualisiert"), &json!(3), &json!(6000)));
    // delivered values win, also 0 and an empty object
    let cleared = ev("usgs:1", json!({ "severity": 0, "props_json": {}, "fetched_at": 7000 }));
    call(c, "events.upsert_many", json!({ "events": [cleared] })).await;
    let row = get(c, "events", "usgs:1").await;
    assert_eq!((&row["severity"], &row["props_json"]), (&json!(0), &json!({})));
    assert_eq!(row["first_seen_at"], 5000);
}

#[tokio::test]
async fn f9_undated_events_stay_where_they_were_first_seen() {
    let e = env();
    let c = &e.core;
    let day = 86_400_000i64;
    let (t1, t2) = (1_700_000_000_000i64, 1_700_000_000_000i64 + 3 * day);
    for t in [t1, t2] {
        call(c, "events.upsert_many", json!({ "events": [ev("nina:1", json!({ "title": "Warnung ohne Zeit", "fetched_at": t })), ev("usgs:2", json!({ "event_time": t1 + 60_000, "fetched_at": t }))] })).await;
    }
    let row = get(c, "events", "nina:1").await;
    assert_eq!((&row["first_seen_at"], &row["fetched_at"]), (&json!(t1), &json!(t2)));
    let ids = |v: Value| v.as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let around = |t: i64| json!({ "from": t - 1000, "to": t + 1000 });
    assert_eq!(ids(call(c, "events.query", around(t1)).await), ["nina:1"], "found at the first sighting");
    assert!(ids(call(c, "events.query", around(t2)).await).is_empty(), "and not moved to the latest fetch");
    let hit = &call(c, "search.query", json!({ "text": "Warnung", "fuzzy": false })).await["hits"][0];
    assert_eq!((&hit["at"], &hit["atKind"]), (&json!(t1), &json!("seen")), "{hit}");
    // open point: the histogram is a time axis, events without a time do not belong on it
    let sum = |v: Value| v.as_array().unwrap().iter().map(|b| b["n"].as_i64().unwrap()).sum::<i64>();
    let range = json!({ "from": t1 - day, "to": t2 + day, "buckets": 5 });
    assert_eq!(sum(call(c, "events.histogram", range.clone()).await), 1, "only the dated event");
    let mut with = range.clone();
    with["includeUndated"] = json!(true);
    let h = call(c, "events.histogram", with).await;
    assert_eq!(sum(h.clone()), 2);
    assert_eq!(h[1]["n"], 2, "on request at the first sighting: {h}");
    // rows written through the generic repository get a first sighting as well
    call(c, "repo.upsert", json!({ "table": "events", "row": { "id": "own:1", "layer_id": "own", "source_id": "own", "title": "Eigener Punkt", "fetched_at": 42 } })).await;
    assert_eq!(get(c, "events", "own:1").await["first_seen_at"], 42);
}

// ───────────── 10: one agency report in ten papers is one story ─────────────

#[tokio::test]
async fn f10_volume_counts_stories() {
    let e = env();
    let c = &e.core;
    let t = 1_700_000_000_000i64;
    let mut arts: Vec<Value> = (0..10)
        .map(|k| json!({ "feed_id": format!("f{k}"), "publisher": format!("Zeitung {k}"), "title": "dpa: Einigung im Tarifstreit", "url": format!("https://z{k}.example/a"),
            "published_at": t + k, "scope": "national", "category": "wirtschaft", "country": if k < 5 { json!("DE") } else { Value::Null }, "cluster_id": "c-dpa" }))
        .collect();
    arts.push(json!({ "feed_id": "x", "publisher": "Blatt", "title": "Eigener Bericht", "url": "https://b.example/a", "published_at": t + 50, "scope": "national", "category": "wirtschaft", "country": "DE" }));
    call(c, "news.upsert_many", json!({ "articles": arts })).await;
    let v = call(c, "news.volume", json!({ "from": t, "to": t + 1000, "bucketMs": 1000, "byCountry": false })).await;
    assert_eq!(v.as_array().unwrap().len(), 1, "{v}");
    assert_eq!((&v[0]["n"], &v[0]["stories"], &v[0]["publishers"], &v[0]["country"]), (&json!(11), &json!(2), &json!(11), &Value::Null), "{v}");
    let v = call(c, "news.volume", json!({ "from": t, "to": t + 1000, "bucketMs": 1000 })).await;
    let de = v.as_array().unwrap().iter().find(|b| b["country"] == "DE").unwrap();
    assert_eq!((&de["n"], &de["stories"]), (&json!(6), &json!(2)), "{v}");
}

// ───────────── 22: partial update with null in a required column ─────────────

#[tokio::test]
async fn f22_null_in_required_columns_is_skipped_on_update() {
    let e = env();
    let c = &e.core;
    let art = json!({ "feed_id": "f", "title": "Ohne Datum", "url": "https://a.example/n", "published_at": null, "summary": "alt" });
    assert_eq!(call(c, "news.upsert_many", json!({ "articles": [art.clone()] })).await["inserted"], 1);
    let before = call(c, "repo.list", json!({ "table": "news_articles" })).await[0].clone();
    let mut again = art;
    again["summary"] = Value::Null;
    again["publisher"] = Value::Null;
    again["title"] = json!("Ohne Datum, neu");
    let r = call(c, "news.upsert_many", json!({ "articles": [again, { "feed_id": "f", "title": "Zweite", "url": "https://a.example/m" }] })).await;
    assert_eq!(r["inserted"], 1, "the batch is not rolled back: {r}");
    let after = get(c, "news_articles", before["id"].as_str().unwrap()).await;
    assert_eq!((&after["published_at"], &after["publisher"], &after["title"]), (&before["published_at"], &before["publisher"], &json!("Ohne Datum, neu")));
    assert!(after["summary"].is_null(), "optional columns can still be cleared");
}

// ───────────── 11: long documents are searchable to the end ─────────────

async fn import(c: &Core, name: &str, pages: Value, extra: Value) -> Value {
    let mut a = json!({ "fileName": name, "mime": "text/plain", "dataBase64": base64(name.as_bytes()), "pages": pages });
    a.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    call(c, "docs.import", a).await
}

fn base64(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(b)
}

#[tokio::test]
async fn f11_long_documents_are_searched_to_the_end() {
    let e = env();
    let c = &e.core;
    let filler = "Füllwort ohne Belang steht hier. ".repeat(500_000 / 33 + 1);
    let long = import(c, "lang.txt", json!([format!("Anfangswort am Beginn. {filler}"), "Auf der letzten Seite steht das Nadelwort neben der Strasse."]), json!({})).await;
    import(c, "kurz.txt", json!(["Ein kurzes Dokument mit Füllwort."]), json!({})).await;
    let q = |text: &str| json!({ "text": text, "fuzzy": false });
    let r = call(c, "search.query", q("Nadelwort")).await;
    assert_eq!(r["total"], 1, "{r}");
    let hit = &r["hits"][0];
    assert_eq!((&hit["kind"], &hit["refId"], &hit["truncated"], &hit["page"]), (&json!("document"), &long["documentId"], &json!(true), &json!(2)), "{hit}");
    assert!(hit["snippet"].as_str().unwrap().contains("\u{1}Nadelwort\u{2}"), "{hit}");
    assert_eq!(r["facets"]["kind"]["document"], 1);
    // the whole document counts, not the single chunk
    assert_eq!(titles(c, q("anfangswort nadelwort")).await, ["lang"]);
    assert_eq!(titles(c, q("füllwort -nadelwort")).await, ["kurz"]);
    assert_eq!(titles(c, q("füllwort")).await, ["kurz", "lang"]);
    assert_eq!(titles(c, q("nadelwort OR kurzes")).await, ["kurz", "lang"]);
    assert_eq!(titles(c, q("\"neben der straße\"")).await, ["lang"]);
    assert_eq!(titles(c, q("nadelwort kind:article")).await.len(), 0);
    assert_eq!(titles(c, q("-füllwort kind:document")).await.len(), 0);
    let r = call(c, "search.query", json!({ "text": "füllwort", "fuzzy": false, "limit": 1, "offset": 1 })).await;
    assert_eq!((r["total"].clone(), r["hits"].as_array().unwrap().len()), (json!(2), 1), "paging covers both kinds of hits");
    // only the current version is searched
    call(c, "docs.import", json!({ "fileName": "lang2.txt", "mime": "text/plain", "dataBase64": base64(b"v2"), "pages": ["Neue kurze Fassung."], "documentId": long["documentId"] })).await;
    assert_eq!(call(c, "search.query", q("Nadelwort")).await["total"], 0);
    assert_eq!(call(c, "search.rebuild", json!({})).await["indexed"], 2);
    assert_eq!(titles(c, q("füllwort")).await, ["kurz"]);
}

// ───────────── 12: AI text is searchable, but marked ─────────────

#[tokio::test]
async fn f12_ai_text_is_marked_as_such() {
    let e = env();
    let c = &e.core;
    put(c, "entities", json!({ "type": "organization", "name": "Baufirma Nord", "description": "Hochbau in Kiel", "ai_summary": "Verdacht auf Geldwäsche laut Modell" })).await;
    call(c, "news.upsert_many", json!({ "articles": [{ "feed_id": "f", "title": "Richtfest in Kiel", "summary": "Die Baufirma feiert", "url": "https://a.example/k", "ai_summary": "Möglicher Bezug zu Geldwäsche" }] })).await;
    let doc = import(c, "vertrag.txt", json!(["Werkvertrag über einen Hochbau."]), json!({})).await;
    call(c, "repo.upsert", json!({ "table": "documents", "row": { "id": doc["documentId"], "ai_summary": "Hinweise auf Geldwäsche" } })).await;
    let r = call(c, "search.query", json!({ "text": "Geldwäsche", "fuzzy": false })).await;
    assert_eq!(r["total"], 3, "{r}");
    for h in r["hits"].as_array().unwrap() {
        assert_eq!(h["matchedIn"], "ai", "{h}");
        assert!(h["snippet"].as_str().unwrap().contains("\u{1}Geldwäsche\u{2}"), "{h}");
    }
    let r = call(c, "search.query", json!({ "text": "Hochbau", "fuzzy": false })).await;
    assert_eq!(r["total"], 2);
    assert!(r["hits"].as_array().unwrap().iter().all(|h| h["matchedIn"] == "text"), "{r}");
    // a hit that only exists because of the AI text is an AI hit, even if one word is in the original
    assert_eq!(call(c, "search.query", json!({ "text": "Kiel Geldwäsche", "fuzzy": false })).await["hits"][0]["matchedIn"], "ai");
    let r = call(c, "search.query", json!({ "text": "Geldwäsche", "includeAi": false })).await;
    assert_eq!((&r["total"], &r["fuzzyTotal"]), (&json!(0), &json!(0)), "{r}");
    assert_eq!(call(c, "search.query", json!({ "text": "Hochbau", "includeAi": false, "fuzzy": false })).await["total"], 2);
}

// ───────────── 13: fuzzy hits are suggestions ─────────────

#[tokio::test]
async fn f13_fuzzy_needs_every_word_and_is_counted_apart() {
    let e = env();
    let c = &e.core;
    for name in ["Irak Institut", "Deutsche Bank Frankfurt", "Siemens Energy", "Bern Tourismus"] {
        org(c, name, None, json!({})).await;
    }
    let q = |text: &str| json!({ "text": text });
    let none: [&str; 0] = [];
    assert_eq!(titles(c, q("Iran")).await, none, "four letters are either right or wrong");
    assert_eq!(titles(c, q("deutsche bank berlin")).await, none, "two of three words are not enough");
    assert_eq!(titles(c, q("Berlin")).await, none, "Bern is another city");
    let r = call(c, "search.query", q("Siemns")).await;
    assert_eq!((&r["total"], &r["fuzzyTotal"], &r["hits"][0]["title"], &r["hits"][0]["fuzzy"]), (&json!(0), &json!(1), &json!("Siemens Energy"), &json!(true)), "{r}");
    assert_eq!(r["facets"]["kind"], json!({}), "facets describe the exact hits");
    assert_eq!(titles(c, q("deutsche bank frankfrut")).await, ["Deutsche Bank Frankfurt"], "a swapped pair of letters");
    assert_eq!(titles(c, q("Frankfurter Bnak")).await, none);
}

// ───────────── 14 to 18: spelling, case, dates, filters ─────────────

#[tokio::test]
async fn f14_decomposed_umlauts_match() {
    let e = env();
    let c = &e.core;
    seed_search(c).await;
    import(c, "streik.txt", json!(["Die Lokführer streiken."]), json!({})).await;
    let decomposed = "Lokfu\u{308}hrer";
    for text in ["Lokführer", decomposed] {
        assert_eq!(titles(c, json!({ "text": text, "fuzzy": false })).await, ["Bahn streikt in Berlin", "streik"], "{text:?}");
        assert_eq!(call(c, "docs.search_chunks", json!({ "text": text })).await.as_array().unwrap().len(), 1, "{text:?}");
    }
    put(c, "entities", json!({ "type": "person", "name": "Jörg Lokführer" })).await;
    let s = call(c, "search.suggest", json!({ "prefix": "Jo\u{308}rg Lokfu\u{308}" })).await;
    assert_eq!(s[0]["title"], "Jörg Lokführer", "{s}");
}

#[tokio::test]
async fn f15_sharp_s_and_double_s_are_the_same() {
    let e = env();
    let c = &e.core;
    put(c, "notes", json!({ "title": "Notiz A", "body": "Treffpunkt Berliner Straße 5, am Schloßplatz" })).await;
    put(c, "notes", json!({ "title": "Notiz B", "body": "Treffpunkt Berliner Strasse 7" })).await;
    import(c, "plan.txt", json!(["Lageplan der Hauptstraße"]), json!({})).await;
    let q = |text: &str| json!({ "text": text, "fuzzy": false });
    for text in ["Strasse", "Straße", "STRASSE", "strass*", "\"berliner strasse\"", "\"Berliner Straße\""] {
        assert_eq!(titles(c, q(text)).await, ["Notiz A", "Notiz B"], "{text}");
    }
    assert_eq!(titles(c, q("schlossplatz")).await, ["Notiz A"]);
    assert_eq!(titles(c, q("strasse -schlossplatz")).await, ["Notiz B"]);
    assert_eq!(call(c, "docs.search_chunks", json!({ "text": "Hauptstrasse" })).await.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn f16_field_filters_ignore_case_beyond_ascii() {
    let e = env();
    let c = &e.core;
    call(c, "news.upsert_many", json!({ "articles": [
        { "feed_id": "f", "publisher": "Süddeutsche Zeitung", "title": "Wahl in Wien", "url": "https://a.example/w", "place": "Österreich", "category": "Überblick" },
        { "feed_id": "f", "publisher": "NZZ", "title": "Wahl in Bern", "url": "https://a.example/b", "place": "Schweiz", "category": "politik" }
    ]})).await;
    let q = |text: &str| json!({ "text": text, "fuzzy": false });
    for text in ["location:österreich", "location:ÖSTERREICH", "location:osterreich", "source:süddeutsche", "source:\"SÜDDEUTSCHE Zeitung\"", "type:überblick"] {
        assert_eq!(titles(c, q(text)).await, ["Wahl in Wien"], "{text}");
    }
    for text in ["wahl -location:österreich", "wahl -source:SÜDDEUTSCHE", "wahl -type:Überblick"] {
        assert_eq!(titles(c, q(text)).await, ["Wahl in Bern"], "{text}");
    }
    assert_eq!(titles(c, json!({ "text": "wahl", "source": "süddeutsche", "fuzzy": false })).await, ["Wahl in Wien"]);
}

#[tokio::test]
async fn f17_dates_follow_the_users_time_zone_and_narrow_each_other() {
    let e = env();
    let c = &e.core;
    // 2024-06-01 00:30 in Berlin (UTC+2) is still May 31 in UTC
    let half_past_midnight = 1_717_194_600_000i64;
    call(c, "news.upsert_many", json!({ "articles": [
        { "feed_id": "f", "title": "Meldung Nacht", "url": "https://a.example/n", "published_at": half_past_midnight },
        { "feed_id": "f", "title": "Meldung Juli", "url": "https://a.example/j", "published_at": half_past_midnight + 40 * 86_400_000i64 }
    ]})).await;
    let q = |text: &str, tz: i64| json!({ "text": text, "fuzzy": false, "tzOffsetMin": tz });
    assert_eq!(titles(c, q("after:2024-06-01 before:2024-06-02", 120)).await, ["Meldung Nacht"]);
    assert_eq!(titles(c, q("after:2024-06-01 before:2024-06-02", 0)).await.len(), 0);
    assert_eq!(titles(c, q("before:2024-06-01", 0)).await, ["Meldung Nacht"], "before: excludes the named day itself");
    let parsed = call(c, "search.query", q("after:2024-06-01", 120)).await["parsed"].as_str().unwrap().to_string();
    assert!(parsed.contains("after:2024-06-01"), "shown as typed: {parsed}");
    // the date in the text narrows the range given by the interface, and the other way round
    let july = half_past_midnight + 30 * 86_400_000i64;
    let both = |text: &str, after: Option<i64>, before: Option<i64>| json!({ "text": text, "fuzzy": false, "tzOffsetMin": 0, "after": after, "before": before });
    assert_eq!(titles(c, both("meldung after:2024-01-01", Some(july), None)).await, ["Meldung Juli"]);
    assert_eq!(titles(c, both("meldung after:2024-07-01", Some(0), None)).await, ["Meldung Juli"]);
    assert_eq!(titles(c, both("meldung before:2030-01-01", None, Some(july))).await, ["Meldung Nacht"]);
    assert_eq!(titles(c, both("meldung before:2024-06-15", None, Some(july * 2))).await, ["Meldung Nacht"]);
    // which time a hit carries
    let id = put(c, "entities", json!({ "type": "organization", "name": "Meldungswerk" })).await;
    let r = call(c, "search.query", json!({ "text": "meldung*", "fuzzy": false })).await;
    for h in r["hits"].as_array().unwrap() {
        assert_eq!(h["atKind"], if h["refId"] == id { "updated" } else { "published" }, "{h}");
    }
}

#[tokio::test]
async fn f18_filters_narrow_never_widen() {
    let e = env();
    let c = &e.core;
    seed_search(c).await;
    let none: [&str; 0] = [];
    assert_eq!(titles(c, json!({ "text": "country:FR", "country": "DE", "fuzzy": false })).await, none);
    assert_eq!(titles(c, json!({ "text": "kind:article", "kinds": ["entity"], "fuzzy": false })).await, none);
    assert_eq!(titles(c, json!({ "text": "type:article", "type": "organization", "fuzzy": false })).await, none);
    assert_eq!(titles(c, json!({ "text": "bahn country:DE", "country": "de", "kinds": ["entity"], "type": "organization", "fuzzy": false })).await, ["Deutsche Bahn AG"]);
    // empty values from the interface are no filter (entities have a source, events without a type exist)
    assert_eq!(titles(c, json!({ "text": "bahn", "country": "", "source": " ", "type": "", "kinds": [], "fuzzy": false })).await.len(), 3);
    // several values of one filter stay alternatives
    assert_eq!(titles(c, json!({ "text": "type:article country:DE|FR", "fuzzy": false })).await.len(), 2);
    assert_eq!(titles(c, json!({ "text": "kind:article kind:entity bahn", "fuzzy": false })).await.len(), 3);
}

// ───────────── 21: merging contradicting records needs a decision ─────────────

#[tokio::test]
async fn f21_merge_reports_contradictions() {
    let e = env();
    let c = &e.core;
    let a = org(c, "Müller GmbH", Some("DE"), json!({ "lei": "LEI-A", "wikidata": "Q1" })).await;
    let b = org(c, "Mueller GmbH", Some("DE"), json!({ "LEI": "lei-b", "wikidata": "Q1", "handelsregister": "HRB 1" })).await;
    let p = put(c, "entities", json!({ "type": "person", "name": "Max Müller" })).await;
    let err = fail(c, "entities.merge", json!({ "winnerId": a, "loserId": b })).await;
    assert_eq!(err.code, "conflict", "{err:?}");
    assert_eq!(err.detail.as_ref().unwrap()["conflicts"], json!([{ "field": "lei", "winner": "LEI-A", "loser": "lei-b" }]), "{err:?}");
    let err = fail(c, "entities.merge", json!({ "winnerId": a, "loserId": p })).await;
    assert_eq!(err.detail.as_ref().unwrap()["conflicts"], json!([{ "field": "type", "winner": "organization", "loser": "person" }]));
    assert!(get(c, "entities", &b).await["merged_into"].is_null(), "nothing happened");
    // the user decides: the winner keeps its id, the loser's stays on the loser's record and returns with an unmerge
    let mid = call(c, "entities.merge", json!({ "winnerId": a, "loserId": b, "force": true })).await["mergeId"].as_str().unwrap().to_string();
    let w = get(c, "entities", &a).await;
    assert_eq!((&w["external_ids_json"]["lei"], &w["external_ids_json"]["handelsregister"]), (&json!("LEI-A"), &json!("HRB 1")));
    assert!(w["external_ids_json"].get("LEI").is_none(), "one register, one key: {w}");
    assert_eq!(get(c, "entities", &b).await["external_ids_json"]["LEI"], "lei-b");
    // undo and redo of a forced merge do not ask again
    assert!(call(c, "audit.undo", json!({})).await["label"].as_str().unwrap().contains("merge"));
    assert!(get(c, "entities", &b).await["merged_into"].is_null());
    call(c, "audit.redo", json!({})).await;
    assert_eq!(get(c, "entities", &b).await["merged_into"], a);
    let _ = mid;
    // without a contradiction nothing changes for callers
    let x = org(c, "Hansa Werke", None, json!({ "lei": "L1" })).await;
    let y = org(c, "Hansa-Werke", None, json!({ "wikidata": "Q5" })).await;
    call(c, "entities.merge", json!({ "winnerId": x, "loserId": y })).await;
}

// ───────────── graph queries (not covered by the first review) ─────────────

#[tokio::test]
async fn graph_path_is_ordered_and_tells_no_path_from_gave_up() {
    let e = env();
    let c = &e.core;
    let mut ids = vec![];
    for k in 0..6 {
        ids.push(put(c, "entities", json!({ "type": "person", "name": format!("N{k}") })).await);
    }
    let island = put(c, "entities", json!({ "type": "person", "name": "Insel" })).await;
    for k in 0..5 {
        // alternate the direction: a path does not care which way a relationship points
        let (f, t) = if k % 2 == 0 { (&ids[k], &ids[k + 1]) } else { (&ids[k + 1], &ids[k]) };
        put(c, "relationships", json!({ "from_id": f, "to_id": t, "type": "linked" })).await;
    }
    let p = call(c, "graph.shortest_path", json!({ "from": ids[0], "to": ids[5] })).await;
    let nodes: Vec<&str> = p["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(nodes, ids.iter().map(String::as_str).collect::<Vec<_>>());
    let edges = p["edges"].as_array().unwrap();
    assert_eq!(edges.len(), 5);
    for (k, edge) in edges.iter().enumerate() {
        let ends = [edge["from_id"].as_str().unwrap(), edge["to_id"].as_str().unwrap()];
        assert!(ends.contains(&nodes[k]) && ends.contains(&nodes[k + 1]), "edge {k} joins node {k} and {}: {p}", k + 1);
    }
    assert_eq!(p["truncated"], false);
    // "no connection" and "not searched far enough" are different answers
    let p = call(c, "graph.shortest_path", json!({ "from": ids[0], "to": ids[5], "maxDepth": 3 })).await;
    assert_eq!((p["nodes"].as_array().unwrap().len(), &p["truncated"]), (0, &json!(true)), "{p}");
    let p = call(c, "graph.shortest_path", json!({ "from": ids[0], "to": island })).await;
    assert_eq!((p["nodes"].as_array().unwrap().len(), &p["truncated"]), (0, &json!(false)), "{p}");
}

// ───────────── open points: undo after unmerge, document versions ─────────────

#[tokio::test]
async fn undo_after_unmerge_keeps_the_note_with_its_entity() {
    let e = env();
    let c = &e.core;
    let w = org(c, "Winner", None, json!({})).await;
    let l = org(c, "Loser", None, json!({})).await;
    let other = org(c, "Other", None, json!({})).await;
    let note = put(c, "notes", json!({ "entity_id": l, "body": "alt" })).await;
    let rel = link(c, &l, &other).await;
    let own = put(c, "notes", json!({ "entity_id": w, "body": "eigene" })).await;
    let mid = merge(c, &w, &l).await;
    put(c, "notes", json!({ "id": note, "body": "neu" })).await;
    put(c, "notes", json!({ "id": own, "body": "eigene, neu" })).await;
    put(c, "relationships", json!({ "id": rel, "label": "bearbeitet" })).await;
    call(c, "entities.unmerge", json!({ "mergeId": mid })).await;
    for _ in 0..3 {
        call(c, "audit.undo", json!({})).await;
    }
    let n = get(c, "notes", &note).await;
    assert_eq!((&n["body"], &n["entity_id"]), (&json!("alt"), &json!(l)), "the edit is undone, the note stays with the unmerged entity");
    assert_eq!(get(c, "notes", &own).await["entity_id"], w, "the winner's own note is not touched");
    let r = get(c, "relationships", &rel).await;
    assert_eq!((&r["label"], &r["from_id"]), (&Value::Null, &json!(l)));
    for _ in 0..3 {
        call(c, "audit.redo", json!({})).await;
    }
    let n = get(c, "notes", &note).await;
    assert_eq!((&n["body"], &n["entity_id"]), (&json!("neu"), &json!(l)), "redo as well");
    assert_eq!(get(c, "relationships", &rel).await["from_id"], l);
}

#[tokio::test]
async fn document_versions_keep_their_own_type_language_and_metadata() {
    let e = env();
    let c = &e.core;
    let first = call(c, "docs.import", json!({ "fileName": "tabelle.xlsx", "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "dataBase64": base64(b"v1"), "pages": ["Blatt eins"], "lang": "de", "meta": { "sheets": ["Januar"] } })).await;
    let id = first["documentId"].as_str().unwrap();
    call(c, "docs.import", json!({ "fileName": "tabelle.pdf", "mime": "application/pdf", "dataBase64": base64(b"v2"), "pages": ["Sheet one"], "lang": "en",
        "meta": { "pages": 1 }, "documentId": id })).await;
    let doc = get(c, "documents", id).await;
    assert_eq!((&doc["mime"], &doc["lang"], &doc["meta_json"]), (&json!("application/pdf"), &json!("en"), &json!({ "pages": 1 })), "the document describes its current version");
    let old = call(c, "docs.file", json!({ "documentId": id, "version": 1 })).await;
    assert_eq!((&old["mime"], &old["fileName"]), (&json!("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), &json!("tabelle.xlsx")));
    assert_eq!(call(c, "docs.file", json!({ "documentId": id })).await["mime"], "application/pdf");
    let versions = call(c, "repo.list", json!({ "table": "document_versions", "where": [["document_id", "=", id]], "orderBy": [{ "col": "version" }] })).await;
    assert_eq!((&versions[0]["lang"], &versions[0]["meta_json"]), (&json!("de"), &json!({ "sheets": ["Januar"] })), "{versions}");
    assert_eq!((&versions[1]["lang"], &versions[1]["meta_json"], &versions[1]["mime"]), (&json!("en"), &json!({ "pages": 1 }), &json!("application/pdf")));
    // a version without own details keeps those of the document
    call(c, "docs.import", json!({ "fileName": "tabelle-3.pdf", "mime": "application/pdf", "dataBase64": base64(b"v3"), "pages": ["Sheet one, again"], "documentId": id })).await;
    let doc = get(c, "documents", id).await;
    assert_eq!((&doc["lang"], &doc["meta_json"], &doc["current_version"]), (&json!("en"), &json!({ "pages": 1 }), &json!(3)));
}

// ───────────── migration 002 ─────────────

#[tokio::test]
async fn schema_1_database_migrates_without_losing_anything() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    {
        let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
        db.execute_batch(gotham_core::db::MIGRATIONS[0]).unwrap();
        db.execute_batch(
            "PRAGMA user_version = 1;
             INSERT INTO entities (id, type, name, norm_name, description, ai_summary, created_at, updated_at)
               VALUES ('e1', 'organization', 'Baufirma Nord', 'baufirma nord', 'Hochbau in Kiel', 'Verdacht auf Geldwäsche', 10, 20);
             INSERT INTO search_docs (kind, ref_id, title, body, type, at) VALUES ('entity', 'e1', 'Baufirma Nord', 'Hochbau in Kiel' || char(10) || 'Verdacht auf Geldwäsche', 'organization', 20);
             INSERT INTO events (id, layer_id, source_id, title, fetched_at, lat, lon, props_json) VALUES ('usgs:1', 'quakes', 'usgs', 'Altes Beben', 5000, 50.0, 7.0, '{\"mag\":4}');
             INSERT INTO events_rtree (rid, min_lon, max_lon, min_lat, max_lat) VALUES (1, 7.0, 7.0, 50.0, 50.0);
             INSERT INTO search_docs (kind, ref_id, title, body, at, lat, lon) VALUES ('event', 'usgs:1', 'Altes Beben', '', 5000, 50.0, 7.0);
             INSERT INTO news_articles (id, feed_id, publisher, title, summary, url, published_at, fetched_at, scope, category, ai_summary)
               VALUES ('n1', 'f', 'Blatt', 'Richtfest', 'Die Firma feiert', 'https://a.example/1', 100, 200, 'national', 'wirtschaft', 'KI: Bezug zu Geldwäsche');
             INSERT INTO documents (id, title, file_name, mime, size, sha256, lang, current_version, page_count, meta_json, created_at, updated_at)
               VALUES ('d1', 'Vertrag', 'vertrag.pdf', 'application/pdf', 3, 'abc', 'de', 2, 1, '{\"author\":\"X\"}', 1, 2);
             INSERT INTO document_versions (id, document_id, version, sha256, file_name, stored_name, size, created_at) VALUES ('v1', 'd1', 1, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'vertrag.docx', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.docx', 3, 1);
             INSERT INTO document_versions (id, document_id, version, sha256, file_name, stored_name, size, created_at) VALUES ('v2', 'd1', 2, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'vertrag.pdf', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.pdf', 3, 2);
             INSERT INTO document_pages (document_id, version, page, text) VALUES ('d1', 2, 1, 'Werkvertrag über einen Hochbau');
             INSERT INTO document_chunks (id, document_id, version, page, idx, start_char, end_char, text) VALUES ('c1', 'd1', 2, 1, 0, 0, 30, 'Werkvertrag über einen Hochbau');
             INSERT INTO http_cache (key, url, status, headers_json, body, fetched_at, expires_at) VALUES ('k', 'https://a.example/x', 200, '{}', x'6f6b', 1, 2);
             INSERT INTO application_settings (key, value_json, updated_at) VALUES ('ui.theme', '\"dark\"', 1);",
        )
        .unwrap();
        std::fs::create_dir_all(data.join("documents")).unwrap();
        std::fs::write(data.join("documents").join(format!("{}.docx", "a".repeat(64))), b"old").unwrap();
    }
    let mut opts = CoreOptions::new(&data);
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    let c = &Core::open_with(opts).unwrap();
    assert_eq!(call(c, "system.info", json!({})).await["schemaVersion"], gotham_core::db::SCHEMA_VERSION);
    assert!(std::fs::read_dir(data.join("backups")).unwrap().flatten().any(|f| f.file_name().to_string_lossy().starts_with("pre-migrate-v1-")), "copy of the old database");
    // every row is still there
    for (table, n) in [("entities", 1), ("events", 1), ("news_articles", 1), ("documents", 1), ("document_versions", 2)] {
        assert_eq!(call(c, "repo.count", json!({ "table": table })).await, n, "{table}");
    }
    assert_eq!(call(c, "settings.get", json!({ "key": "ui.theme" })).await, "dark");
    let ev = get(c, "events", "usgs:1").await;
    assert_eq!((&ev["first_seen_at"], &ev["fetched_at"], &ev["props_json"]["mag"]), (&json!(5000), &json!(5000), &json!(4)), "{ev}");
    assert_eq!((&ev["last_seen_at"], &ev["ended_at"]), (&json!(5000), &Value::Null), "schema 3: last seen at the last fetch, not ended: {ev}");
    assert_eq!(call(c, "events.query", json!({ "bbox": [6.0, 49.0, 8.0, 51.0] })).await.as_array().unwrap().len(), 1);
    let versions = call(c, "repo.list", json!({ "table": "document_versions", "orderBy": [{ "col": "version" }] })).await;
    assert_eq!((&versions[1]["mime"], &versions[1]["lang"], &versions[1]["meta_json"]), (&json!("application/pdf"), &json!("de"), &json!({ "author": "X" })), "{versions}");
    assert!(versions[0]["mime"].is_null(), "unknown for versions that were replaced before the migration");
    let old = call(c, "docs.file", json!({ "documentId": "d1", "version": 1 })).await;
    assert_eq!(old["mime"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "derived from the stored file, not from the current version");
    // the search index was rebuilt: AI text apart, everything findable
    let r = call(c, "search.query", json!({ "text": "Geldwäsche", "fuzzy": false })).await;
    assert_eq!(r["total"], 2, "{r}");
    assert!(r["hits"].as_array().unwrap().iter().all(|h| h["matchedIn"] == "ai"), "{r}");
    let r = call(c, "search.query", json!({ "text": "Hochbau", "fuzzy": false })).await;
    assert_eq!((&r["total"], &r["hits"][0]["matchedIn"]), (&json!(2), &json!("text")), "{r}");
    assert_eq!(call(c, "search.query", json!({ "text": "Baufrma" })).await["hits"][0]["title"], "Baufirma Nord", "trigram index");
    assert_eq!(call(c, "docs.search_chunks", json!({ "text": "Werkvertrag" })).await.as_array().unwrap().len(), 1);
    // and can be rebuilt again
    assert_eq!(call(c, "search.rebuild", json!({})).await["indexed"], 4);
    assert_eq!(call(c, "search.query", json!({ "text": "Geldwäsche", "fuzzy": false })).await["total"], 2);
    // the cache entry survives and counts as not redirected
    let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
    let (url, final_url): (String, Option<String>) = db.query_row("SELECT url, final_url FROM http_cache", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((url.as_str(), final_url), ("https://a.example/x", None));
    // opening again does nothing
    drop(db);
    let mut opts = CoreOptions::new(&data);
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    let again = Core::open_with(opts).unwrap();
    assert_eq!(call(&again, "repo.count", json!({ "table": "entities" })).await, 1);
}

// ═════════════ second review: docs/review/data-verifier-2.md (N3 to N13) ═════════════

fn long_filler() -> String {
    "Füllwort ohne Belang steht hier. ".repeat(500_000 / 33 + 1)
}

// ───────────── N3: the fuzzy fallback knows the whole long document ─────────────

#[tokio::test]
async fn n3_fuzzy_does_not_bring_back_an_excluded_long_document() {
    let e = env();
    let c = &e.core;
    let filler = long_filler();
    import(c, "Siemens Jahresbericht.txt", json!([format!("Konzernlagebericht am Anfang. {filler}"), "Ganz hinten steht die Sparte Energy."]), json!({})).await;
    import(c, "Siemens Chronik.txt", json!([format!("Firmengeschichte am Anfang. {filler}"), "Ganz hinten steht nur die Historie."]), json!({})).await;
    let q = |text: &str| json!({ "text": text });
    // one exact hit, so the fallback runs: it must not return what the query excludes
    assert_eq!(titles(c, q("siemens -energy")).await, ["Siemens Chronik"]);
    let r = call(c, "search.query", q("siemens -energy")).await;
    assert_eq!((&r["total"], &r["fuzzyTotal"]), (&json!(1), &json!(0)), "{r}");
    // a long document can still be a suggestion, as long as nothing in it is excluded
    let r = call(c, "search.query", q("siemns -energy")).await;
    assert_eq!((&r["total"], &r["fuzzyTotal"], &r["hits"][0]["title"], &r["hits"][0]["fuzzy"]), (&json!(0), &json!(1), &json!("Siemens Chronik"), &json!(true)), "{r}");
    // the exclusion is evaluated on the whole document: one word on page 1, the other on the last page
    assert_eq!(titles(c, q("siemns -(konzernlagebericht energy)")).await, ["Siemens Chronik"]);
    assert_eq!(titles(c, q("siemns -(firmengeschichte energy)")).await, ["Siemens Chronik", "Siemens Jahresbericht"]);
    assert_eq!(titles(c, q("siemns -füllwort")).await.len(), 0);
}

// ───────────── N4: an unusable answer without HTML keeps the last good copy ─────────────

const JPEG: &[u8] = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01";

fn route_n4(path: &str, hit: u32, _: &str) -> Reply {
    let text = |t: &str| (200, "", "text/plain", t.as_bytes().to_vec());
    match path {
        "/feed" if hit == 1 => (200, "", "application/xml", b"\xef\xbb\xbf <rss/>".to_vec()),
        "/table" if hit == 1 => (200, "", "text/csv", b"id;name\n1;a\n".to_vec()),
        "/img" if hit == 1 => (200, "", "image/jpeg", JPEG.to_vec()),
        "/feed" | "/table" | "/img" | "/words" => text("Too many requests"),
        "/quota" => (200, "", "application/json", b"{\"error\":\"quota\"}".to_vec()),
        "/one-column" => text("name\nKiel\nBonn\n"),
        "/svg" => (200, "", "image/svg+xml", b"<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>".to_vec()),
        "/old" if hit == 1 => (200, "", "text/html", CHALLENGE.as_bytes().to_vec()),
        "/old" => (503, "", "text/plain", b"down".to_vec()),
        "/oldpage" => (200, "", "text/html", ERROR_PAGE.as_bytes().to_vec()),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn n4_answers_of_the_wrong_kind_never_replace_good_data() {
    let (e, base) = net_env(route_n4).await;
    let c = &e.core;
    for (path, expect, response_type, good) in [("/feed", "xml", "text", json!(" <rss/>")), ("/table", "csv", "text", json!("id;name\n1;a\n")), ("/img", "image", "base64", json!(base64(JPEG)))] {
        let req = json!({ "url": format!("{base}{path}"), "expect": expect, "responseType": response_type, "cacheTtlSec": 1, "sourceId": format!("n4{expect}"), "retries": 0 });
        let first = call(c, "net.fetch", req.clone()).await;
        assert_eq!((&first["body"], &first["stale"]), (&good, &json!(false)), "{path}");
        expire().await;
        let r = call(c, "net.fetch", req.clone()).await;
        assert_eq!((&r["body"], &r["stale"], &r["fromCache"]), (&good, &json!(true), &json!(true)), "{path}: the good copy stays: {r}");
        assert_eq!((&r["staleReason"]["code"], &r["staleReason"]["status"]), (&json!("invalid"), &json!(200)), "{path}: {r}");
        assert_eq!(r["fetchedAt"], first["fetchedAt"]);
        let src = get(c, "sources", &format!("n4{expect}")).await;
        assert!(src["last_err_at"].as_i64().unwrap() > src["last_ok_at"].as_i64().unwrap(), "{path}: booked as a failure: {src}");
        // and it did not get into the cache
        assert_eq!(call(c, "net.fetch", req).await["body"], good, "{path}");
    }
    // without a stored copy the caller gets the error and its reason
    for (path, expect, response_type, reason) in [
        ("/words", "xml", "text", "xml"), ("/quota", "xml", "text", "xml"), ("/quota", "csv", "text", "csv"), ("/words", "csv", "text", "csv"),
        ("/words", "image", "base64", "image"), ("/quota", "image", "base64", "image"), ("/words", "json", "text", "json"),
    ] {
        let err = fail(c, "net.fetch", json!({ "url": format!("{base}{path}"), "expect": expect, "responseType": response_type, "cacheTtlSec": 60 })).await;
        assert_eq!((err.code.as_str(), &err.detail.as_ref().unwrap()["reason"]), ("invalid", &json!(reason)), "{path} as {expect}: {err:?}");
    }
    // real data passes: a table with one column, a vector image, JSON as text
    for (path, expect, response_type) in [("/one-column", "csv", "text"), ("/svg", "image", "base64"), ("/quota", "json", "text"), ("/words", "text", "text"), ("/words", "bytes", "base64")] {
        let r = call(c, "net.fetch", json!({ "url": format!("{base}{path}"), "expect": expect, "responseType": response_type })).await;
        assert_eq!(r["status"], 200, "{path} as {expect}");
    }
}

#[tokio::test]
async fn n4_cached_entries_are_checked_like_fresh_answers() {
    let (e, base) = net_env(route_n4).await;
    let c = &e.core;
    // a block page stored before the core checked answers (here: by a caller that expects nothing)
    let plain = json!({ "url": format!("{base}/old"), "cacheTtlSec": 3600, "retries": 0 });
    assert!(call(c, "net.fetch", plain.clone()).await["body"].as_str().unwrap().contains("Just a moment"));
    assert_eq!(call(c, "net.fetch", plain.clone()).await["fromCache"], true, "the plain caller keeps its copy");
    // it is neither a fresh hit nor "the last good copy" for a caller that expects data
    let feed = json!({ "url": format!("{base}/old"), "expect": "xml", "cacheTtlSec": 3600, "retries": 0 });
    let err = fail(c, "net.fetch", feed).await;
    assert_eq!((err.code.as_str(), err.detail.as_ref().unwrap()["status"].clone()), ("http_status", json!(503)), "{err:?}");
    // the same for an ordinary page where data is expected
    let page = json!({ "url": format!("{base}/oldpage"), "cacheTtlSec": 3600 });
    call(c, "net.fetch", page).await;
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/oldpage"), "expect": "json", "responseType": "json", "cacheTtlSec": 3600 })).await;
    assert_eq!((err.code.as_str(), &err.detail.as_ref().unwrap()["reason"]), ("invalid", &json!("html")), "{err:?}");
}

// ───────────── N12: a host of a shared service is only allowed below its paths ─────────────

fn route_n12(path: &str, _: u32, _: &str) -> Reply {
    match path {
        "/bucket-a/data.json" | "/bucket-b/secret.json" | "/bucket-c" | "/bucket-c/x" => (200, "", "application/json", format!("{{\"path\":\"{path}\"}}").into_bytes()),
        "/bucket-a/moved" => (302, "Location: /bucket-b/secret.json\r\n", "text/plain", vec![]),
        "/bucket-a/stays" => (302, "Location: /bucket-a/data.json\r\n", "text/plain", vec![]),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn n12_path_prefixes_limit_shared_hosts_on_every_hop() {
    let e = env_with(true);
    let c = &e.core;
    let base = mock(route_n12).await;
    call(c, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock", "pathPrefix": ["/bucket-a/", "/bucket-c"] })).await;
    let get_json = |path: &str| json!({ "url": format!("{base}{path}"), "responseType": "json", "retries": 0 });
    assert_eq!(call(c, "net.fetch", get_json("/bucket-a/data.json")).await["body"]["path"], "/bucket-a/data.json");
    assert_eq!(call(c, "net.fetch", get_json("/bucket-a/stays")).await["body"]["path"], "/bucket-a/data.json");
    assert_eq!(call(c, "net.fetch", get_json("/bucket-c")).await["status"], 200, "a prefix without a slash at the end names a whole segment");
    assert_eq!(call(c, "net.fetch", get_json("/bucket-c/x")).await["status"], 200);
    for path in [
        "/bucket-b/secret.json", "/", "/bucket-a", "/bucket-a-evil/x", "/bucket-cc/x", "/bucket-a/../bucket-b/secret.json", "/bucket-a/%2e%2e/bucket-b/secret.json",
        "/bucket-a%2f..%2fbucket-b/secret.json", "/Bucket-A/data.json", "//bucket-a/data.json",
    ] {
        let err = fail(c, "net.fetch", get_json(path)).await;
        assert_eq!(err.code, "forbidden_host", "{path}: {err:?}");
    }
    // a redirect out of the allowed part is refused, although the host stays the same
    let err = fail(c, "net.fetch", get_json("/bucket-a/moved")).await;
    assert_eq!(err.code, "forbidden_host", "{err:?}");
    assert!(err.message.contains("/bucket-b/secret.json"), "{err:?}");
    let listed = call(c, "net.allowed_hosts", json!({})).await;
    let rule = |host: &str| listed.as_array().unwrap().iter().find(|r| r["host"] == host).cloned().unwrap_or(Value::Null);
    assert_eq!(rule("127.0.0.1")["pathPrefix"], json!(["/bucket-a/", "/bucket-c"]), "{listed}");
    // the built-in list: only the buckets the app uses, checked before anything is sent
    assert_eq!(rule("s3.amazonaws.com")["pathPrefix"], json!(["/elevation-tiles-prod/"]));
    assert_eq!(rule("s3-eu-west-1.amazonaws.com")["pathPrefix"], json!(["/jamcams.tfl.gov.uk/"]));
    assert!(rule("www.tagesschau.de").get("pathPrefix").is_none(), "hosts of one provider carry no prefix");
    for url in ["https://s3.amazonaws.com/some-other-bucket/x.json", "https://s3-eu-west-1.amazonaws.com/private-bucket/a.jpg", "https://davidmegginson.github.io/other-repo/x.csv", "https://services9.arcgis.com/OTHERORG/arcgis/rest/services"] {
        let err = fail(c, "net.fetch", json!({ "url": url, "retries": 0 })).await;
        assert_eq!(err.code, "forbidden_host", "{url}: {err:?}");
        assert!(err.message.contains("path"), "{err:?}");
    }
    // a user rule cannot widen a built-in one
    call(c, "net.allow_host", json!({ "host": "s3.amazonaws.com", "reason": "x" })).await;
    assert_eq!(fail(c, "net.fetch", json!({ "url": "https://s3.amazonaws.com/some-other-bucket/x.json", "retries": 0 })).await.code, "forbidden_host");
}

// ───────────── question (a): secrets in a form or JSON body are encoded for that body ─────────────

fn route_body(path: &str, _: u32, request: &str) -> Reply {
    match path {
        "/token" | "/json" | "/raw" => (200, "", "text/plain", request.split("\r\n\r\n").nth(1).unwrap_or("").as_bytes().to_vec()),
        _ => (404, "", "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn secrets_in_a_request_body_are_encoded_for_its_content_type() {
    let (e, base) = net_env(route_body).await;
    let c = &e.core;
    for name in ["custom1", "custom2"] {
        call(c, "secrets.bind_hosts", json!({ "name": name, "hosts": ["127.0.0.1"] })).await;
    }
    call(c, "secrets.set", json!({ "name": "custom1", "value": "id&x=1+2 %ä" })).await;
    call(c, "secrets.set", json!({ "name": "custom2", "value": "pa\"ss\\wort" })).await;
    // OAuth2 client credentials: "&", "=", "+" and "%" in a secret must not change the form
    let form = "grant_type=client_credentials&client_id={{secret:custom1}}&client_secret={{secret:custom2}}";
    for content_type in ["application/x-www-form-urlencoded", "Application/X-WWW-Form-Urlencoded; charset=UTF-8"] {
        let r = call(c, "net.fetch", json!({ "url": format!("{base}/token"), "method": "POST", "headers": { "Content-Type": content_type }, "body": form })).await;
        let sent: Vec<(String, String)> = url::form_urlencoded::parse(r["body"].as_str().unwrap().as_bytes()).into_owned().collect();
        assert_eq!(sent, [("grant_type".to_string(), "client_credentials".to_string()), ("client_id".into(), "id&x=1+2 %ä".into()), ("client_secret".into(), "pa\"ss\\wort".into())], "{content_type}: {r}");
    }
    // a JSON body stays valid JSON
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/json"), "method": "POST", "headers": { "content-type": "application/json" }, "body": "{\"key\":\"{{secret:custom2}}\",\"id\":\"{{secret:custom1}}\"}" })).await;
    let sent: Value = serde_json::from_str(r["body"].as_str().unwrap()).unwrap_or_else(|err| panic!("{err}: {r}"));
    assert_eq!(sent, json!({ "key": "pa\"ss\\wort", "id": "id&x=1+2 %ä" }));
    // any other body gets the value as it is
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/raw"), "method": "POST", "headers": { "content-type": "text/plain" }, "body": "key={{secret:custom1}}" })).await;
    assert_eq!(r["body"], "key=id&x=1+2 %ä");
}

// ───────────── N6: the end of an event, and fields emptied on purpose ─────────────

fn warning(id: &str, source: &str, layer: &str, fetched_at: i64) -> Value {
    json!({ "id": id, "layer_id": layer, "source_id": source, "title": format!("Warnung {id}"), "summary": "Gefahr durch Sturm", "severity": 3, "fetched_at": fetched_at })
}

async fn seen(c: &Core, layer: &str, source: &str, ids: Value, at: i64, complete: bool) -> Value {
    call(c, "events.mark_seen", json!({ "layerId": layer, "groups": [{ "sourceId": source, "ids": ids, "seenAt": at, "complete": complete }] })).await
}

#[tokio::test]
async fn n6_an_event_ends_when_a_complete_fetch_no_longer_lists_it() {
    let e = env();
    let c = &e.core;
    call(c, "events.upsert_many", json!({ "events": [
        warning("dwd:a", "dwd", "warnings", 1000), warning("dwd:b", "dwd", "warnings", 1000),
        warning("nina:c", "nina", "warnings", 1000), warning("dwd:d", "dwd", "other-layer", 1000),
    ] })).await;
    let a = get(c, "events", "dwd:a").await;
    assert_eq!((&a["last_seen_at"], &a["ended_at"]), (&json!(1000), &Value::Null), "{a}");
    // nothing changed at the source: nothing is written again, but the sighting counts
    let r = seen(c, "warnings", "dwd", json!(["dwd:a", "dwd:b"]), 1500, true).await;
    assert_eq!(r, json!({ "seen": 2, "ended": 0, "reopened": 0 }));
    assert_eq!(get(c, "events", "dwd:a").await["last_seen_at"], 1500);
    // the warning was withdrawn: the next complete fetch lists only b
    let r = seen(c, "warnings", "dwd", json!(["dwd:b"]), 2000, true).await;
    assert_eq!(r, json!({ "seen": 1, "ended": 1, "reopened": 0 }));
    let a = get(c, "events", "dwd:a").await;
    assert_eq!((&a["ended_at"], &a["last_seen_at"], &a["severity"], &a["fetched_at"]), (&json!(2000), &json!(1500), &json!(3), &json!(1000)), "ended, its last state kept: {a}");
    for (id, why) in [("dwd:b", "still listed"), ("nina:c", "another source of the layer"), ("dwd:d", "another layer")] {
        assert!(get(c, "events", id).await["ended_at"].is_null(), "{id}: {why}");
    }
    // a fetch that is not complete (failed in part, stale, only a map section) never ends anything
    assert_eq!(seen(c, "warnings", "dwd", json!([]), 3000, false).await["ended"], 0);
    assert!(get(c, "events", "dwd:b").await["ended_at"].is_null());
    // nor does an older fetch that arrives late end what was seen after it
    assert_eq!(seen(c, "warnings", "dwd", json!([]), 1800, true).await["ended"], 0);
    assert!(get(c, "events", "dwd:b").await["ended_at"].is_null());
    // nor does it reopen what ended after it
    assert_eq!(seen(c, "warnings", "dwd", json!(["dwd:a"]), 1900, false).await["reopened"], 0);
    assert_eq!(get(c, "events", "dwd:a").await["ended_at"], 2000);
    // open events only
    let open = call(c, "events.query", json!({ "layerIds": ["warnings"], "open": true })).await;
    let mut ids: Vec<&str> = open.as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap()).collect();
    ids.sort();
    assert_eq!(ids, ["dwd:b", "nina:c"]);
    assert_eq!(call(c, "events.query", json!({ "layerIds": ["warnings"] })).await.as_array().unwrap().len(), 3, "the history keeps ended events");
    // listed again: open again, and an empty complete list ends the rest
    let r = seen(c, "warnings", "dwd", json!(["dwd:a"]), 4000, true).await;
    assert_eq!(r, json!({ "seen": 1, "ended": 1, "reopened": 1 }));
    let (a, b) = (get(c, "events", "dwd:a").await, get(c, "events", "dwd:b").await);
    assert_eq!((&a["ended_at"], &a["last_seen_at"], &b["ended_at"]), (&Value::Null, &json!(4000), &json!(4000)));
    assert_eq!(seen(c, "warnings", "dwd", json!([]), 5000, true).await["ended"], 1, "an empty feed is an answer");
    // delivering an event again reopens it as well
    call(c, "events.upsert_many", json!({ "events": [warning("dwd:b", "dwd", "warnings", 6000)] })).await;
    let b = get(c, "events", "dwd:b").await;
    assert_eq!((&b["ended_at"], &b["last_seen_at"]), (&Value::Null, &json!(6000)), "{b}");
    // One source can feed several layers with the same id; the row belongs to the layer that wrote it last. When that
    // layer no longer lists it and another one does, the other takes it over instead of both ending and reopening it in turns.
    call(c, "events.upsert_many", json!({ "events": [warning("gdacs:x", "gdacs", "floods", 7000)] })).await;
    assert_eq!(seen(c, "floods", "gdacs", json!([]), 8000, true).await["ended"], 1);
    assert_eq!(seen(c, "disasters", "gdacs", json!(["gdacs:x"]), 8100, true).await["reopened"], 1);
    assert_eq!(seen(c, "floods", "gdacs", json!([]), 8200, true).await["ended"], 0);
    let x = get(c, "events", "gdacs:x").await;
    assert_eq!((&x["layer_id"], &x["ended_at"], &x["last_seen_at"]), (&json!("disasters"), &Value::Null, &json!(8100)), "{x}");
    // wrong arguments change nothing
    assert_eq!(fail(c, "events.mark_seen", json!({ "layerId": "", "groups": [] })).await.code, "invalid");
    assert_eq!(fail(c, "events.mark_seen", json!({ "layerId": "warnings", "groups": [{ "sourceId": "dwd", "ids": [], "seenAt": 0, "complete": true }] })).await.code, "invalid");
}

#[tokio::test]
async fn n6_clear_empties_fields_the_source_no_longer_delivers() {
    let e = env();
    let c = &e.core;
    let full = ev("nina:1", json!({ "type": "storm", "title": "Sturmflut", "summary": "Gefahr an der Küste", "status": "actual", "severity": 4, "event_time": 1000, "published_at": 900,
        "fetched_at": 5000, "lat": 54.3, "lon": 10.1, "country": "DE", "region": "Kiel", "url": "https://x.example/1", "group_key": "g", "props_json": { "level": 4 } }));
    call(c, "events.upsert_many", json!({ "events": [full] })).await;
    assert_eq!(call(c, "search.query", json!({ "text": "Gefahr", "fuzzy": false })).await["total"], 1);
    // the all-clear: same id, new title, the danger text is gone at the source
    let all_clear = ev("nina:1", json!({ "title": "Entwarnung", "fetched_at": 6000, "severity": 0, "clear": ["summary", "status", "region", "url", "event_time"] }));
    assert_eq!(call(c, "events.upsert_many", json!({ "events": [all_clear] })).await["updated"], 1);
    let row = get(c, "events", "nina:1").await;
    for k in ["summary", "status", "region", "url", "event_time"] {
        assert!(row[k].is_null(), "{k} emptied: {row}");
    }
    assert_eq!((&row["title"], &row["severity"]), (&json!("Entwarnung"), &json!(0)));
    for (k, v) in [("country", json!("DE")), ("lat", json!(54.3)), ("published_at", json!(900)), ("group_key", json!("g")), ("props_json", json!({ "level": 4 })), ("type", json!("storm"))] {
        assert_eq!(row[k], v, "{k} was not named and stays: {row}");
    }
    assert_eq!(call(c, "search.query", json!({ "text": "Gefahr", "fuzzy": false })).await["total"], 0, "the old text is not found any more");
    let hit = &call(c, "search.query", json!({ "text": "Entwarnung", "fuzzy": false })).await["hits"][0];
    assert_eq!((&hit["place"], &hit["atKind"], &hit["at"]), (&Value::Null, &json!("published"), &json!(900)), "{hit}");
    // a value delivered in the same call wins over `clear`
    call(c, "events.upsert_many", json!({ "events": [ev("nina:1", json!({ "fetched_at": 7000, "summary": "Neuer Text", "clear": ["summary", "country"] }))] })).await;
    let row = get(c, "events", "nina:1").await;
    assert_eq!((&row["summary"], &row["country"]), (&json!("Neuer Text"), &Value::Null));
    // a position is a pair, columns that must hold a value get their empty value
    call(c, "events.upsert_many", json!({ "events": [ev("nina:1", json!({ "fetched_at": 8000, "clear": ["lat", "severity", "props_json", "type", "geometry_json", "published_at", "group_key"] }))] })).await;
    let row = get(c, "events", "nina:1").await;
    assert_eq!((&row["lat"], &row["lon"], &row["severity"], &row["props_json"], &row["type"]), (&Value::Null, &Value::Null, &json!(0), &json!({}), &json!("")), "{row}");
    assert_eq!(call(c, "events.query", json!({ "bbox": [9.0, 54.0, 11.0, 55.0] })).await.as_array().unwrap().len(), 0, "off the map");
    // an older fetch clears nothing, and identity cannot be cleared
    call(c, "events.upsert_many", json!({ "events": [ev("nina:1", json!({ "fetched_at": 7500, "clear": ["summary"] }))] })).await;
    assert_eq!(get(c, "events", "nina:1").await["summary"], "Neuer Text");
    for field in ["title", "id", "fetched_at", "first_seen_at", "nonsense"] {
        let err = fail(c, "events.upsert_many", json!({ "events": [ev("nina:2", json!({ "fetched_at": 9000 })), ev("nina:1", json!({ "fetched_at": 9000, "clear": [field] }))] })).await;
        assert_eq!(err.code, "invalid", "{field}: {err:?}");
    }
    assert!(get(c, "events", "nina:2").await.is_null(), "a refused call writes nothing");
}

// ───────────── migration 003 ─────────────

#[tokio::test]
async fn schema_2_database_migrates_to_3_without_losing_anything() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    {
        let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
        db.execute_batch(gotham_core::db::MIGRATIONS[0]).unwrap();
        db.execute_batch(gotham_core::db::MIGRATIONS[1]).unwrap();
        db.execute_batch(
            "PRAGMA user_version = 2;
             INSERT INTO events (id, layer_id, source_id, title, summary, severity, fetched_at, first_seen_at, lat, lon, props_json)
               VALUES ('dwd:1', 'warnings', 'dwd', 'Sturm', 'Gefahr', 3, 7000, 5000, 54.0, 10.0, '{\"level\":3}');
             INSERT INTO events (id, layer_id, source_id, title, event_time, fetched_at, first_seen_at) VALUES ('usgs:2', 'quakes', 'usgs', 'Beben', 100, 6000, 6000);
             INSERT INTO events_rtree (rid, min_lon, max_lon, min_lat, max_lat) VALUES (1, 10.0, 10.0, 54.0, 54.0);
             INSERT INTO search_docs (kind, ref_id, title, body, at, lat, lon, at_kind) VALUES ('event', 'dwd:1', 'Sturm', 'Gefahr', 5000, 54.0, 10.0, 'seen');
             INSERT INTO entities (id, type, name, norm_name, created_at, updated_at) VALUES ('e1', 'organization', 'Werft Nord', 'werft nord', 10, 20);
             INSERT INTO entities (id, type, name, norm_name, created_at, updated_at) VALUES ('e2', 'person', 'Anna Beispiel', 'anna beispiel', 10, 20);
             INSERT INTO search_docs (kind, ref_id, title, body, type, at, at_kind) VALUES ('entity', 'e1', 'Werft Nord', '', 'organization', 20, 'updated');
             INSERT INTO relationships (id, from_id, to_id, type, status, origin, created_at, updated_at) VALUES ('r1', 'e2', 'e1', 'works_for', 'weird', 'import', 1, 2);
             INSERT INTO http_cache (key, url, status, headers_json, body, fetched_at, expires_at, final_url) VALUES ('k', 'https://a.example/x', 200, '{}', x'6f6b', 1, 2, NULL);
             INSERT INTO application_settings (key, value_json, updated_at) VALUES ('ui.theme', '\"dark\"', 1);",
        )
        .unwrap();
    }
    let mut opts = CoreOptions::new(&data);
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    let c = &Core::open_with(opts).unwrap();
    assert_eq!(call(c, "system.info", json!({})).await["schemaVersion"], gotham_core::db::SCHEMA_VERSION);
    assert!(std::fs::read_dir(data.join("backups")).unwrap().flatten().any(|f| f.file_name().to_string_lossy().starts_with("pre-migrate-v2-")), "copy of the old database");
    for (table, n) in [("events", 2), ("entities", 2), ("relationships", 1)] {
        assert_eq!(call(c, "repo.count", json!({ "table": table })).await, n, "{table}");
    }
    let ev = get(c, "events", "dwd:1").await;
    assert_eq!((&ev["last_seen_at"], &ev["ended_at"], &ev["first_seen_at"], &ev["fetched_at"]), (&json!(7000), &Value::Null, &json!(5000), &json!(7000)), "{ev}");
    assert_eq!((&ev["summary"], &ev["severity"], &ev["props_json"]["level"]), (&json!("Gefahr"), &json!(3), &json!(3)));
    assert_eq!(call(c, "events.query", json!({ "bbox": [9.0, 53.0, 11.0, 55.0], "open": true })).await.as_array().unwrap().len(), 1);
    // derived data was not touched: search index and cache answer as before
    assert_eq!(call(c, "search.query", json!({ "text": "Gefahr", "fuzzy": false })).await["total"], 1);
    assert_eq!(call(c, "search.query", json!({ "text": "Werft", "fuzzy": false })).await["total"], 1);
    assert_eq!(get(c, "relationships", "r1").await["status"], "weird", "rows are not rewritten by the migration");
    assert_eq!(call(c, "settings.get", json!({ "key": "ui.theme" })).await, "dark");
    let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
    assert_eq!(db.query_row("SELECT count(*) FROM http_cache", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    drop(db);
    // the new columns work on migrated rows
    assert_eq!(seen(c, "warnings", "dwd", json!([]), 8000, true).await["ended"], 1);
    assert_eq!(get(c, "events", "dwd:1").await["ended_at"], 8000);
}

// ───────────── migration 004 (FIX3): who switched a source ─────────────

#[tokio::test]
async fn schema_3_database_migrates_to_4_and_marks_every_source_switch_as_legacy() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    {
        let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
        for sql in &gotham_core::db::MIGRATIONS[..3] {
            db.execute_batch(sql).unwrap();
        }
        db.execute_batch(
            "PRAGMA user_version = 3;
             INSERT INTO sources (id, enabled, interval_sec, requests_today, requests_day, imported_count, updated_at)
               VALUES ('foto-webcam', 0, NULL, 0, NULL, 0, 10), ('windy', 1, 600, 12, '2026-12-19', 3, 20);
             INSERT INTO entities (id, type, name, norm_name, created_at, updated_at) VALUES ('e1', 'organization', 'Werft Nord', 'werft nord', 10, 20);",
        )
        .unwrap();
    }
    let mut opts = CoreOptions::new(&data);
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    let c = &Core::open_with(opts).unwrap();
    assert_eq!(call(c, "system.info", json!({})).await["schemaVersion"], 4);
    assert!(std::fs::read_dir(data.join("backups")).unwrap().flatten().any(|f| f.file_name().to_string_lossy().starts_with("pre-migrate-v3-")), "copy of the old database");
    // nothing switched, nothing lost: only the mark that nobody knows who set the value
    let fw = get(c, "sources", "foto-webcam").await;
    assert_eq!((&fw["enabled"], &fw["enabled_by"], &fw["updated_at"]), (&json!(0), &json!("legacy"), &json!(10)), "{fw}");
    let windy = get(c, "sources", "windy").await;
    assert_eq!(
        (&windy["enabled"], &windy["enabled_by"], &windy["interval_sec"], &windy["requests_today"], &windy["imported_count"]),
        (&json!(1), &json!("legacy"), &json!(600), &json!(12), &json!(3)),
        "{windy}"
    );
    assert_eq!(call(c, "repo.count", json!({ "table": "entities" })).await, 1);
}

#[tokio::test]
async fn a_source_switch_records_who_made_it() {
    let e = env();
    let c = &e.core;
    let upsert = |row: Value, actor: Option<&str>| {
        let mut args = json!({ "table": "sources", "row": row });
        if let Some(a) = actor {
            args["actor"] = json!(a);
        }
        args
    };
    // the app creates rows with its default: not a choice
    call(c, "repo.upsert_many", json!({ "table": "sources", "actor": "system", "rows": [{ "id": "a", "enabled": 1 }, { "id": "b", "enabled": 0 }] })).await;
    assert_eq!(get(c, "sources", "a").await["enabled_by"], "system");
    // a switch without actor is the user's (source manager, key dialogs)
    call(c, "repo.upsert", upsert(json!({ "id": "a", "enabled": 0 }), None)).await;
    assert_eq!((get(c, "sources", "a").await["enabled"].clone(), get(c, "sources", "a").await["enabled_by"].clone()), (json!(0), json!("user")));
    // other writes leave the mark alone: bookkeeping, interval, a failed fetch
    call(c, "repo.upsert", upsert(json!({ "id": "a", "interval_sec": 900 }), None)).await;
    call(c, "repo.upsert", upsert(json!({ "id": "a", "last_err_at": 5, "last_error": "x" }), Some("system"))).await;
    assert_eq!(get(c, "sources", "a").await["enabled_by"], "user");
    // the app following a new default marks it as its own; an explicit value wins (one-time resolution of legacy rows)
    call(c, "repo.upsert", upsert(json!({ "id": "b", "enabled": 1 }), Some("system"))).await;
    assert_eq!(get(c, "sources", "b").await["enabled_by"], "system");
    call(c, "repo.upsert", upsert(json!({ "id": "b", "enabled_by": "user" }), Some("system"))).await;
    call(c, "repo.upsert", upsert(json!({ "id": "c", "enabled": 1, "enabled_by": null }), Some("system"))).await;
    assert_eq!((get(c, "sources", "b").await["enabled_by"].clone(), get(c, "sources", "c").await["enabled_by"].clone()), (json!("user"), Value::Null));
    // a row the network layer books before anyone switched has no mark (default applies)
    call(c, "repo.upsert", upsert(json!({ "id": "d", "last_ok_at": 1 }), Some("system"))).await;
    assert_eq!(get(c, "sources", "d").await["enabled_by"], Value::Null);
}

// ───────────── N7: relationships are valid for a time ─────────────

async fn person(c: &Core, name: &str) -> String {
    put(c, "entities", json!({ "type": "person", "name": name })).await
}

async fn rel(c: &Core, from: &str, to: &str, extra: Value) -> String {
    let mut row = json!({ "from_id": from, "to_id": to, "type": "linked" });
    row.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    put(c, "relationships", row).await
}

fn ids_of(v: &Value) -> Vec<String> {
    v.as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap().to_string()).collect()
}

/// 1 January of a year, UTC, in milliseconds
fn year(y: i64) -> i64 {
    let days: i64 = (1970..y).map(|k| if (k % 4 == 0 && k % 100 != 0) || k % 400 == 0 { 366 } else { 365 }).sum();
    days * 86_400_000
}

#[tokio::test]
async fn n7_graph_queries_know_when_a_relationship_was_valid() {
    let e = env();
    let c = &e.core;
    let (a, b, d) = (person(c, "A").await, person(c, "B").await, person(c, "C").await);
    let early = rel(c, &a, &b, json!({ "valid_to": year(2015) })).await;
    let late = rel(c, &b, &d, json!({ "valid_from": year(2023) })).await;
    // the two relationships never held at the same time: the path exists, but says so
    let p = call(c, "graph.shortest_path", json!({ "from": a, "to": d })).await;
    assert_eq!((ids_of(&p["nodes"]), &p["temporalOverlap"]), (vec![a.clone(), b.clone(), d.clone()], &json!(false)), "{p}");
    // at a point in time there is no connection, and that answer is final
    for at in [year(2020), year(2010), year(2024)] {
        let p = call(c, "graph.shortest_path", json!({ "from": a, "to": d, "at": at })).await;
        assert_eq!((p["nodes"].as_array().unwrap().len(), &p["truncated"], &p["exhausted"]), (0, &json!(false), &json!(true)), "{at}: {p}");
        assert!(p.get("temporalOverlap").is_none(), "no path, nothing to say about it");
    }
    // a window keeps every relationship that was valid at some time in it
    let p = call(c, "graph.shortest_path", json!({ "from": a, "to": d, "validFrom": year(2014), "validTo": year(2024) })).await;
    assert_eq!((ids_of(&p["edges"]), &p["temporalOverlap"]), (vec![early.clone(), late.clone()], &json!(false)), "{p}");
    assert_eq!(call(c, "graph.shortest_path", json!({ "from": a, "to": d, "validFrom": year(2016) })).await["nodes"], json!([]));
    // neighbours at a point in time; a relationship without dates always counts
    let x = person(c, "X").await;
    rel(c, &b, &x, json!({})).await;
    let around = |at: Option<i64>| json!({ "ids": [b], "at": at });
    let sorted = |mut v: Vec<String>| {
        v.sort();
        v
    };
    assert_eq!(sorted(ids_of(&call(c, "graph.neighbors", around(None)).await["nodes"])), sorted(vec![a.clone(), b.clone(), d.clone(), x.clone()]));
    assert_eq!(sorted(ids_of(&call(c, "graph.neighbors", around(Some(year(2014)))).await["nodes"])), sorted(vec![a.clone(), b.clone(), x.clone()]));
    assert_eq!(sorted(ids_of(&call(c, "graph.neighbors", around(Some(year(2020)))).await["nodes"])), sorted(vec![b.clone(), x.clone()]));
    let r = call(c, "graph.neighbors", json!({ "ids": [b], "validFrom": year(2022) })).await;
    assert_eq!(sorted(ids_of(&r["nodes"])), sorted(vec![b.clone(), d.clone(), x.clone()]));
    assert!(!ids_of(&r["edges"]).contains(&early), "edges among the nodes obey the same window");
    // a path whose relationships all held at one time
    rel(c, &a, &d, json!({ "valid_from": year(2010), "valid_to": year(2020) })).await;
    let p = call(c, "graph.shortest_path", json!({ "from": a, "to": d })).await;
    assert_eq!((p["edges"].as_array().unwrap().len(), &p["temporalOverlap"]), (1, &json!(true)), "{p}");
    // contradicting arguments are refused, not guessed
    assert_eq!(fail(c, "graph.neighbors", json!({ "ids": [b], "validFrom": year(2024), "validTo": year(2020) })).await.code, "invalid");
    assert_eq!(fail(c, "graph.shortest_path", json!({ "from": a, "to": d, "at": year(2020), "validTo": year(2021) })).await.code, "invalid");
}

// ───────────── N8: limits of graph queries are reported ─────────────

#[tokio::test]
async fn n8_graph_limits_are_reported_and_deterministic() {
    let e = env();
    let c = &e.core;
    let mut chain = vec![];
    for k in 0..8 {
        chain.push(person(c, &format!("K{k}")).await);
    }
    for k in 0..7 {
        rel(c, &chain[k], &chain[k + 1], json!({})).await;
    }
    // depth is capped at 6: say so instead of presenting the cut as the whole neighbourhood
    let r = call(c, "graph.neighbors", json!({ "ids": [chain[0]], "depth": 10 })).await;
    assert_eq!((r["nodes"].as_array().unwrap().len(), &r["truncated"], &r["depthUsed"], &r["limitedBy"]), (7, &json!(true), &json!(6), &json!(["depth"])), "{r}");
    // nothing lies beyond: complete, although more depth was asked for than is searched
    let r = call(c, "graph.neighbors", json!({ "ids": [chain[1]], "depth": 10 })).await;
    assert_eq!((r["nodes"].as_array().unwrap().len(), &r["truncated"], &r["omitted"], &r["limitedBy"]), (8, &json!(false), &json!(0), &json!([])), "{r}");
    let r = call(c, "graph.neighbors", json!({ "ids": [chain[0]], "depth": 2 })).await;
    assert_eq!((r["nodes"].as_array().unwrap().len(), &r["truncated"], &r["depthUsed"]), (3, &json!(false), &json!(2)), "a depth the caller chose is no cut: {r}");
    // at the node limit: always the same neighbours (by id), and the number of those left out
    let hub = person(c, "Hub").await;
    let mut spokes = vec![];
    for k in 0..10 {
        let s = person(c, &format!("S{k}")).await;
        // alternate direction and insert order against id order
        if k % 2 == 0 { rel(c, &hub, &s, json!({})).await } else { rel(c, &s, &hub, json!({})).await };
        spokes.push(s);
    }
    spokes.sort();
    let r = call(c, "graph.neighbors", json!({ "ids": [hub], "limit": 4 })).await;
    assert_eq!(ids_of(&r["nodes"]), [vec![hub.clone()], spokes[..3].to_vec()].concat(), "{r}");
    assert_eq!((&r["truncated"], &r["omitted"], &r["limitedBy"]), (&json!(true), &json!(7), &json!(["limit"])), "{r}");
    assert_eq!(r["edges"].as_array().unwrap().len(), 3);
    assert_eq!(call(c, "graph.neighbors", json!({ "ids": [hub], "limit": 4 })).await["nodes"], r["nodes"]);
    let r = call(c, "graph.neighbors", json!({ "ids": [hub], "limit": 11 })).await;
    assert_eq!((r["nodes"].as_array().unwrap().len(), &r["truncated"], &r["omitted"]), (11, &json!(false), &json!(0)), "{r}");

    // paths: "there is none" and "not found within the depth" are different answers
    let island = person(c, "Insel").await;
    let p = call(c, "graph.shortest_path", json!({ "from": chain[0], "to": island })).await;
    assert_eq!((p["nodes"].as_array().unwrap().len(), &p["exhausted"], &p["truncated"]), (0, &json!(true), &json!(false)), "{p}");
    let p = call(c, "graph.shortest_path", json!({ "from": chain[0], "to": chain[7], "maxDepth": 3 })).await;
    assert_eq!((p["nodes"].as_array().unwrap().len(), &p["exhausted"], &p["truncated"]), (0, &json!(false), &json!(true)), "{p}");
    let p = call(c, "graph.shortest_path", json!({ "from": chain[0], "to": chain[7], "maxDepth": 7 })).await;
    assert_eq!((p["nodes"].as_array().unwrap().len(), &p["exhausted"], &p["truncated"], &p["usesProposed"]), (8, &json!(true), &json!(false), &json!(false)), "{p}");

    // a confirmed path is preferred to a shorter one over unchecked relationships
    let shortcut = rel(c, &chain[0], &chain[3], json!({ "status": "proposed", "origin": "ai" })).await;
    let p = call(c, "graph.shortest_path", json!({ "from": chain[0], "to": chain[3], "includeProposed": true })).await;
    assert_eq!((p["edges"].as_array().unwrap().len(), &p["usesProposed"]), (3, &json!(false)), "{p}");
    // only when no confirmed path is found does a proposed one answer, and it says whether a confirmed one can exist
    rel(c, &island, &chain[7], json!({ "status": "proposed", "origin": "ai" })).await;
    let p = call(c, "graph.shortest_path", json!({ "from": chain[6], "to": island, "includeProposed": true })).await;
    assert_eq!((p["edges"].as_array().unwrap().len(), &p["usesProposed"], &p["confirmedExhausted"]), (2, &json!(true), &json!(true)), "{p}");
    let p = call(c, "graph.shortest_path", json!({ "from": chain[0], "to": chain[7], "includeProposed": true, "maxDepth": 5 })).await;
    assert_eq!((ids_of(&p["edges"])[0].clone(), p["edges"].as_array().unwrap().len(), &p["usesProposed"], &p["confirmedExhausted"]), (shortcut.clone(), 5, &json!(true), &json!(false)),
        "the confirmed path of 7 steps is beyond maxDepth, which is not the same as none: {p}");
    assert_eq!(call(c, "graph.shortest_path", json!({ "from": chain[6], "to": island })).await["nodes"], json!([]));
}

// ───────────── N9: merging keeps and reports differing register values ─────────────

#[tokio::test]
async fn n9_merge_reports_and_keeps_other_register_values() {
    let e = env();
    let c = &e.core;
    let w = org(c, "Hansa Werft GmbH", Some("DE"), json!({ "hrb": "HRB 1234", "vat": "DE1", "lei": "LEI-W" })).await;
    let l = org(c, "Hansa-Werft GmbH", Some("DE"), json!({ "HRB": "HRB 9999", "vat": "de1", "duns": "5" })).await;
    let r = call(c, "entities.merge", json!({ "winnerId": w, "loserId": l })).await;
    assert_eq!(r["kept"], json!([{ "field": "hrb", "winner": "HRB 1234", "loser": "HRB 9999", "storedAs": "hrb#2" }]), "{r}");
    assert_eq!(r["dropped"], json!([]));
    let ids = get(c, "entities", &w).await["external_ids_json"].clone();
    assert_eq!(ids, json!({ "hrb": "HRB 1234", "hrb#2": "HRB 9999", "vat": "DE1", "lei": "LEI-W", "duns": "5" }), "nothing is lost, nothing doubled");
    assert_eq!(call(c, "search.query", json!({ "text": "\"HRB 9999\"", "fuzzy": false })).await["hits"][0]["refId"], w, "the second number is findable at the winner");
    // the second number still identifies the entity
    let twin = org(c, "Ganz anderer Name", None, json!({ "hrb": "hrb 9999" })).await;
    let d = call(c, "entities.find_duplicates", json!({ "entityId": twin })).await;
    assert_eq!(pair(&d, &twin, &w).map(|p| p.1), Some("same_external_id:hrb".to_string()), "{d}");
    // a third value gets the next number; a forced merge names what it left behind
    let third = org(c, "Hansa Werft", Some("DE"), json!({ "hrb": "HRB 7", "lei": "LEI-OTHER" })).await;
    let err = fail(c, "entities.merge", json!({ "winnerId": w, "loserId": third })).await;
    assert_eq!(err.code, "conflict");
    let r = call(c, "entities.merge", json!({ "winnerId": w, "loserId": third, "force": true })).await;
    assert_eq!(r["kept"], json!([{ "field": "hrb", "winner": "HRB 1234", "loser": "HRB 7", "storedAs": "hrb#3" }]), "{r}");
    assert_eq!(r["dropped"], json!([{ "field": "lei", "winner": "LEI-W", "loser": "LEI-OTHER" }]), "{r}");
    assert_eq!(get(c, "entities", &w).await["external_ids_json"]["lei"], "LEI-W");
    // undoing the merges takes the added values out again
    call(c, "entities.unmerge", json!({ "mergeId": r["mergeId"] })).await;
    assert!(get(c, "entities", &w).await["external_ids_json"].get("hrb#3").is_none());
    assert_eq!(get(c, "entities", &w).await["external_ids_json"]["hrb#2"], "HRB 9999");
}

// ───────────── N10: relationships: status, merged ends, evidence ─────────────

#[tokio::test]
async fn n10_relationships_are_not_silently_confirmed_or_lost() {
    let e = env();
    let c = &e.core;
    let (a, b, d) = (person(c, "A").await, person(c, "B").await, person(c, "C").await);
    // whoever writes without a status: only a relationship made by hand counts as checked
    let by_ai = rel(c, &a, &b, json!({ "origin": "ai", "type": "owns" })).await;
    assert_eq!(get(c, "relationships", &by_ai).await["status"], "proposed");
    let by_import = rel(c, &a, &b, json!({ "origin": "import", "type": "funds" })).await;
    assert_eq!(get(c, "relationships", &by_import).await["status"], "proposed");
    let r = call(c, "graph.neighbors", json!({ "ids": [a] })).await;
    assert_eq!((ids_of(&r["nodes"]), r["edges"].as_array().unwrap().len()), (vec![a.clone()], 0), "unchecked relationships are not shown as fact: {r}");
    assert_eq!(call(c, "graph.neighbors", json!({ "ids": [a], "includeProposed": true })).await["edges"].as_array().unwrap().len(), 2);
    let as_ai = call(c, "repo.upsert", json!({ "table": "relationships", "actor": "ai", "row": { "from_id": a, "to_id": b, "type": "knows" } })).await;
    assert_eq!((&as_ai["origin"], &as_ai["status"]), (&json!("ai"), &json!("proposed")), "{as_ai}");
    let as_system = call(c, "repo.upsert", json!({ "table": "relationships", "actor": "system", "row": { "from_id": a, "to_id": b, "type": "listed" } })).await;
    assert_eq!((&as_system["origin"], &as_system["status"]), (&json!("import"), &json!("proposed")), "{as_system}");
    let manual = rel(c, &a, &b, json!({ "type": "married" })).await;
    let row = get(c, "relationships", &manual).await;
    assert_eq!((&row["origin"], &row["status"]), (&json!("manual"), &json!("confirmed")));
    let checked = rel(c, &a, &b, json!({ "origin": "import", "status": "confirmed", "type": "director_of" })).await;
    assert_eq!(get(c, "relationships", &checked).await["status"], "confirmed", "a stated status stands");
    // a status the graph does not know would hide the relationship from every query
    for row in [json!({ "from_id": a, "to_id": b, "type": "x", "status": "weird" }), json!({ "id": manual, "status": "Confirmed" }), json!({ "id": manual, "status": "" })] {
        assert_eq!(fail(c, "repo.upsert", json!({ "table": "relationships", "row": row })).await.code, "invalid");
    }
    assert_eq!(get(c, "relationships", &manual).await["status"], "confirmed");
    put(c, "relationships", json!({ "id": by_ai, "status": "rejected" })).await;

    // writing to an entity that was merged away goes to the entity it became
    merge(c, &b, &d).await;
    let to_loser = rel(c, &a, &d, json!({ "type": "pays" })).await;
    assert_eq!(get(c, "relationships", &to_loser).await["to_id"], b);
    let from_loser = call(c, "repo.upsert_many", json!({ "table": "relationships", "rows": [{ "id": "fixed-id", "from_id": d, "to_id": a, "type": "invoices" }] })).await;
    assert_eq!((&from_loser["count"], &get(c, "relationships", "fixed-id").await["from_id"]), (&json!(1), &json!(b)));
    put(c, "relationships", json!({ "id": manual, "to_id": d })).await;
    assert_eq!(get(c, "relationships", &manual).await["to_id"], b, "also when an existing relationship is moved");
    let r = call(c, "graph.neighbors", json!({ "ids": [a] })).await;
    let types: Vec<&str> = r["edges"].as_array().unwrap().iter().map(|x| x["type"].as_str().unwrap()).collect();
    assert!(types.contains(&"pays") && types.contains(&"invoices"), "visible in the graph: {r}");
    let err = fail(c, "repo.upsert", json!({ "table": "relationships", "row": { "from_id": b, "to_id": d, "type": "self" } })).await;
    assert_eq!(err.code, "conflict", "both ends are one entity since the merge: {err:?}");
    put(c, "relationships", json!({ "from_id": a, "to_id": a, "type": "alias_of" })).await;

    // evidence per relationship: reports that share an origin are one confirmation
    for (k, origin) in [(1, "dpa-1"), (2, "dpa-1"), (3, "own")] {
        put(c, "evidence", json!({ "relationship_id": checked, "url": format!("https://a.example/{k}"), "origin_key": origin })).await;
    }
    put(c, "evidence", json!({ "relationship_id": to_loser, "quote": "ohne Herkunftsschlüssel" })).await;
    let r = call(c, "graph.neighbors", json!({ "ids": [a] })).await;
    let edge = |id: &str| r["edges"].as_array().unwrap().iter().find(|x| x["id"] == id).cloned().unwrap_or(Value::Null);
    assert_eq!((&edge(&checked)["evidenceCount"], &edge(&checked)["evidenceIndependent"]), (&json!(3), &json!(2)), "{r}");
    assert_eq!((&edge(&to_loser)["evidenceCount"], &edge(&to_loser)["evidenceIndependent"]), (&json!(1), &json!(1)));
    assert_eq!((&edge(&manual)["evidenceCount"], &edge(&manual)["status"]), (&json!(0), &json!("confirmed")), "confirmed without evidence can be told");
    let p = call(c, "graph.shortest_path", json!({ "from": a, "to": b })).await;
    assert!(p["edges"][0]["evidenceCount"].is_number(), "{p}");
    let case = call(c, "cases.create", json!({ "title": "K" })).await["id"].as_str().unwrap().to_string();
    for id in [&a, &b] {
        put(c, "case_items", json!({ "case_id": case, "kind": "entity", "ref_id": id, "label": "e" })).await;
    }
    let g = call(c, "graph.case", json!({ "caseId": case })).await;
    assert!(g["edges"].as_array().unwrap().iter().all(|x| x["evidenceCount"].is_number()), "{g}");
}

// ───────────── N13: small points ─────────────

#[tokio::test]
async fn n13_a_failing_migration_does_not_pile_up_backups() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    {
        let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
        db.execute_batch(gotham_core::db::MIGRATIONS[0]).unwrap();
        // migration 2 adds this column: with it already there the migration fails, at every start
        db.execute_batch(
            "PRAGMA journal_mode = WAL; PRAGMA user_version = 1; ALTER TABLE events ADD COLUMN first_seen_at INTEGER;
             INSERT INTO entities (id, type, name, norm_name, created_at, updated_at) VALUES ('e1', 'organization', 'Werft Nord', 'werft nord', 10, 20);",
        )
        .unwrap();
    }
    let open = || {
        let mut opts = CoreOptions::new(&data);
        opts.secrets = Some(Arc::new(MemoryStore::default()));
        Core::open_with(opts)
    };
    let backups = || {
        let mut names: Vec<String> = std::fs::read_dir(data.join("backups")).unwrap().flatten().map(|f| f.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    };
    for attempt in 1..=3 {
        let err = open().err().expect("the migration fails");
        assert!(err.message.contains("migration 2 failed"), "{err:?}");
        assert_eq!(backups().len(), 1, "attempt {attempt}: the copy made before the first attempt is reused: {:?}", backups());
        // file names carry the second: without the pause a second copy would overwrite the first and hide the fault
        tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    }
    assert!(backups()[0].starts_with("pre-migrate-v1-"));
    // the copy really is the database: it opens and holds the row
    let copy = rusqlite::Connection::open(data.join("backups").join(&backups()[0])).unwrap();
    assert_eq!(copy.query_row("SELECT name FROM entities WHERE id = 'e1'", [], |r| r.get::<_, String>(0)).unwrap(), "Werft Nord");
    drop(copy);
    // data changed in between (an older version of the app was used again): that state gets its own copy
    {
        let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
        db.execute("INSERT INTO entities (id, type, name, norm_name, created_at, updated_at) VALUES ('e2', 'person', 'Anna Beispiel', 'anna beispiel', 30, 40)", []).unwrap();
    }
    assert!(open().is_err());
    assert_eq!(backups().len(), 2, "{:?}", backups());
    let newest = rusqlite::Connection::open(data.join("backups").join(backups().last().unwrap())).unwrap();
    assert_eq!(newest.query_row("SELECT count(*) FROM entities", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
    // and the database itself is untouched by the failed attempts
    let db = rusqlite::Connection::open(data.join("gotham.db")).unwrap();
    assert_eq!(db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    assert_eq!(db.query_row("SELECT count(*) FROM entities", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
}

#[tokio::test]
async fn n13_of_two_date_bounds_in_the_text_the_narrower_one_counts() {
    let e = env();
    let c = &e.core;
    let day = 86_400_000i64;
    let june_first = 1_717_200_000_000i64; // 2024-06-01 00:00 UTC
    call(c, "news.upsert_many", json!({ "articles": [
        { "feed_id": "f", "title": "Meldung Mai", "url": "https://a.example/1", "published_at": june_first - 10 * day },
        { "feed_id": "f", "title": "Meldung Juni", "url": "https://a.example/2", "published_at": june_first + 10 * day },
        { "feed_id": "f", "title": "Meldung Juli", "url": "https://a.example/3", "published_at": june_first + 40 * day }
    ]})).await;
    let q = |text: &str| json!({ "text": text, "fuzzy": false, "tzOffsetMin": 0 });
    // whichever comes last in the text: both conditions hold, so the later `after` and the earlier `before` decide
    for text in ["meldung after:2024-06-01 after:2024-05-01", "meldung after:2024-05-01 after:2024-06-01"] {
        assert_eq!(titles(c, q(text)).await, ["Meldung Juli", "Meldung Juni"], "{text}");
    }
    for text in ["meldung before:2024-06-01 before:2024-07-01", "meldung before:2024-07-01 before:2024-06-01"] {
        assert_eq!(titles(c, q(text)).await, ["Meldung Mai"], "{text}");
    }
    assert_eq!(titles(c, q("meldung after:2024-05-01 -before:2024-06-01")).await, ["Meldung Juli", "Meldung Juni"], "not before June 1 is another lower bound");
    let parsed = call(c, "search.query", q("meldung after:2024-06-01 after:2024-05-01")).await["parsed"].as_str().unwrap().to_string();
    assert!(parsed.contains("after:2024-06-01") && !parsed.contains("after:2024-05-01"), "the bound that applies is shown: {parsed}");
}

// ───────────── question (b): retention per table ─────────────

#[tokio::test]
async fn prune_keeps_what_is_not_named_and_applies_each_period_to_its_table() {
    let e = env();
    let c = &e.core;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64;
    let hour = 3_600_000i64;
    let position = |id: &str, age_h: i64| json!({ "hex": id, "mmsi": id, "lat": 54.0, "lon": 10.0, "seen_at": now - age_h * hour, "source_id": "s" });
    call(c, "traffic.record_aviation", json!({ "rows": [position("a1", 1), position("a1", 30), position("a1", 80)] })).await;
    call(c, "traffic.record_maritime", json!({ "rows": [position("m1", 1), position("m1", 30), position("m1", 80)] })).await;
    call(c, "events.upsert_many", json!({ "events": [ev("usgs:alt", json!({ "event_time": now - 100 * 24 * hour, "fetched_at": now }))] })).await;
    // one period only: nothing else is touched (every argument is optional)
    let r = call(c, "maintenance.prune", json!({ "aviationHours": 24 })).await;
    assert_eq!(r["deleted"]["aviation_records"], 2, "{r}");
    assert!(r["deleted"].get("maritime_records").is_none() && r["deleted"].get("events").is_none(), "{r}");
    assert_eq!(call(c, "traffic.maritime_track", json!({ "mmsi": "m1", "from": 0 })).await.as_array().unwrap().len(), 3);
    assert_eq!(call(c, "traffic.aviation_track", json!({ "hex": "a1", "from": 0 })).await.as_array().unwrap().len(), 1);
    // different periods for the two tables in one call; 0 keeps a table as it is
    let r = call(c, "maintenance.prune", json!({ "aviationHours": 0, "maritimeHours": 48, "eventsDays": 0, "newsDays": 0, "logDays": 0 })).await;
    assert_eq!(r["deleted"]["maritime_records"], 1, "{r}");
    assert!(r["deleted"].get("aviation_records").is_none());
    assert_eq!(call(c, "traffic.maritime_track", json!({ "mmsi": "m1", "from": 0 })).await.as_array().unwrap().len(), 2);
    assert_eq!(call(c, "repo.count", json!({ "table": "events" })).await, 1);
    assert_eq!(call(c, "maintenance.prune", json!({ "eventsDays": 30 })).await["deleted"]["events"], 1);
    assert_eq!(fail(c, "maintenance.prune", json!({ "aviationHours": "viel" })).await.code, "invalid");
}
