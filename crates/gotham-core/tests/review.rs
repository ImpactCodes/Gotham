//! Regression tests for R2d: findings of docs/review/review-nacht.md (numbers refer to that review), the core wishes of
//! docs/handover/LIVE.md, U6.md (5, 6) and L-RES.md (1, 2), and what the retention service relies on.

use gotham_core::Core;
use serde_json::{json, Value};
use std::io::{Read, Write};

mod common;
use common::*;


// ───────────── review 1: secrets only over https ─────────────

fn route_r1(path: &str, _: u32, request: &str) -> Reply {
    match path {
        "/echo" => ok("echo"),
        "/to-localhost" => (302, format!("Location: http://localhost:{}/echo\r\n", port_of(request)), "text/plain", vec![]),
        _ => (404, String::new(), "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn r1_secrets_only_travel_over_https() {
    let e = env_with(true);
    let c = &e.core;
    let (base, seen) = mock(route_r1).await;
    let port = base.rsplit(':').next().unwrap().to_string();
    for host in ["127.0.0.1", "localhost"] {
        call(c, "net.allow_host", json!({ "host": host, "reason": "mock" })).await;
    }
    raw_setting(c, "secrets.custom_hosts", json!({ "custom1": ["127.0.0.1", "localhost"] }));
    call(c, "secrets.set", json!({ "name": "custom1", "value": "geheim-WERT-4711" })).await;
    let local = format!("http://localhost:{port}");
    // http with a secret in the query or a header: refused before anything is sent
    let err = fail(c, "net.fetch", json!({ "url": format!("{local}/echo?k={{{{secret:custom1}}}}"), "retries": 0 })).await;
    assert_eq!(err.code, "invalid", "{err:?}");
    assert!(err.message.contains("https"), "{err:?}");
    let err = fail(c, "net.fetch", json!({ "url": format!("{local}/echo"), "headers": { "x-api-key": "{{secret:custom1}}" }, "retries": 0 })).await;
    assert_eq!(err.code, "invalid", "{err:?}");
    assert!(seen.lock().unwrap().iter().all(|r| !r.contains("geheim-WERT-4711")), "nothing reached the server");
    // without a secret http stays possible
    assert_eq!(call(c, "net.fetch", json!({ "url": format!("{local}/echo") })).await["body"], "echo");
    // the local test server of a core opened for tests (loopback address, allow_private_network) is the only exception
    assert_eq!(call(c, "net.fetch", json!({ "url": format!("{base}/echo?k={{{{secret:custom1}}}}") })).await["body"], "echo");
    // a redirect to plain http is refused on every hop, also when the secret is bound to the new host
    let before = seen.lock().unwrap().len();
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/to-localhost?k={{{{secret:custom1}}}}"), "retries": 0 })).await;
    assert_eq!(err.code, "forbidden_host", "{err:?}");
    assert_eq!(seen.lock().unwrap().len(), before + 1, "the redirect target was not requested");
    assert!(!format!("{err:?}").contains("geheim-WERT-4711"));
}

// ───────────── review 2: settings.set cannot reach net.* and secrets.* ─────────────

#[tokio::test]
async fn r2_hosts_and_secret_bindings_only_through_checked_commands() {
    let e = env();
    let c = &e.core;
    for key in ["net.allowed_hosts", "secrets.custom_hosts", "net.anything", "Secrets.custom_hosts", " net.allowed_hosts", "core.case_no_counter"] {
        let err = fail(c, "settings.set", json!({ "key": key, "value": [{ "host": "*.com" }] })).await;
        assert_eq!(err.code, "invalid", "{key}: {err:?}");
        assert_eq!(fail(c, "settings.delete", json!({ "key": key })).await.code, "invalid", "{key}");
        assert_eq!(fail(c, "settings.get", json!({ "key": key })).await.code, "invalid", "{key}");
    }
    // ordinary settings are unaffected
    call(c, "settings.set", json!({ "key": "network.ui", "value": 1 })).await;
    assert_eq!(call(c, "settings.get", json!({ "key": "network.ui" })).await, 1);

    // custom secrets get their hosts through secrets.bind_hosts, normalised and checked
    let r = call(c, "secrets.bind_hosts", json!({ "name": "custom1", "hosts": ["https://API.Example.org/x", "feeds.example.org", "api.example.org"] })).await;
    assert_eq!(r, json!({ "name": "custom1", "hosts": ["api.example.org", "feeds.example.org"] }));
    let status = call(c, "secrets.status", json!({})).await;
    let custom1 = status.as_array().unwrap().iter().find(|s| s["name"] == "custom1").unwrap();
    assert_eq!(custom1["hosts"], json!(["api.example.org", "feeds.example.org"]));
    for (name, hosts) in [
        ("anthropic", json!(["api.example.org"])), ("nosuch", json!(["api.example.org"])), ("custom2", json!(["*.example.org"])),
        ("custom2", json!(["*.com"])), ("custom2", json!(["bad host"])), ("custom2", json!(["10.0.0.1"])), ("custom2", json!(["localhost"])),
        ("custom2", json!(["example"])), ("custom2", json!(["169.254.169.254"])),
    ] {
        let err = fail(c, "secrets.bind_hosts", json!({ "name": name, "hosts": hosts })).await;
        assert_eq!(err.code, "invalid", "{name} {hosts}: {err:?}");
    }
    assert_eq!(call(c, "secrets.bind_hosts", json!({ "name": "custom1", "hosts": [] })).await["hosts"], json!([]));
    // settings.all shows neither the host list nor the bindings
    call(c, "net.allow_host", json!({ "host": "feeds.example.org", "reason": "feed" })).await;
    let all = call(c, "settings.all", json!({})).await;
    assert!(all.get("net.allowed_hosts").is_none() && all.get("secrets.custom_hosts").is_none(), "{all}");

    // a path prefix for a user host goes through net.allow_host
    call(c, "net.allow_host", json!({ "host": "files.example.org", "reason": "bucket", "pathPrefix": ["/bucket-a/", "/bucket-c"] })).await;
    let listed = call(c, "net.allowed_hosts", json!({})).await;
    let rule = listed.as_array().unwrap().iter().find(|r| r["host"] == "files.example.org").unwrap();
    assert_eq!(rule["pathPrefix"], json!(["/bucket-a/", "/bucket-c"]));
    for prefix in [json!(["a/"]), json!(["/a/%2F"]), json!(["/../x"]), json!(["/"]), json!(["/a//b"]), json!([""])] {
        let err = fail(c, "net.allow_host", json!({ "host": "files2.example.org", "reason": "x", "pathPrefix": prefix })).await;
        assert_eq!(err.code, "invalid", "{prefix}");
    }

    // rules an older version or a manipulated database left behind are normalised or ignored when read (with review 10)
    raw_setting(c, "net.allowed_hosts", json!([
        { "host": "*.invalid" }, { "host": "*.co.uk" }, { "host": "EVIL.example.org." }, { "host": "bad host" },
        { "host": "gotham-test.invalid", "pathPrefix": "x/" }
    ]));
    let listed = call(c, "net.allowed_hosts", json!({})).await;
    let hosts: Vec<&str> = listed.as_array().unwrap().iter().filter(|r| r["builtin"] == false).map(|r| r["host"].as_str().unwrap()).collect();
    assert_eq!(hosts, ["evil.example.org"], "{listed}");
    let err = fail(c, "net.fetch", json!({ "url": "https://a.gotham.invalid/", "retries": 0 })).await;
    assert_eq!(err.code, "forbidden_host", "{err:?}");
}

// ───────────── review 3: stored file names stay inside the documents folder ─────────────

const OUTSIDE: &str = "C:Cargo.toml"; // drive-relative on Windows: the package folder of the test run

async fn one_document(c: &Core, case: Option<&str>) -> (String, String) {
    let r = call(c, "docs.import", json!({ "fileName": "a.txt", "mime": "text/plain", "dataBase64": b64(b"inhalt"), "pages": ["Inhalt"], "caseId": case })).await;
    let doc = r["documentId"].as_str().unwrap().to_string();
    let v = call(c, "repo.list", json!({ "table": "document_versions", "where": [["document_id", "=", doc]] })).await;
    (doc, v[0]["id"].as_str().unwrap().to_string())
}

#[tokio::test]
async fn r3_stored_names_cannot_leave_the_documents_folder() {
    let e = env();
    let c = &e.core;
    let case = call(c, "cases.create", json!({ "title": "Fall" })).await["id"].as_str().unwrap().to_string();
    let (doc, version) = one_document(c, Some(&case)).await;
    // writing such a name through the repository is refused
    for bad in [OUTSIDE, "..\\gotham.db", "../gotham.db", "a/b.txt", "", "x.txt", "C:\\Windows\\win.ini"] {
        let err = fail(c, "repo.upsert", json!({ "table": "document_versions", "row": { "id": version, "stored_name": bad } })).await;
        assert_eq!(err.code, "invalid", "{bad:?}: {err:?}");
    }
    // a name already in the database (older version, manipulated file) is not read
    let db = rusqlite::Connection::open(c.data_dir().join("gotham.db")).unwrap();
    db.execute("UPDATE document_versions SET stored_name = ?1 WHERE id = ?2", rusqlite::params![OUTSIDE, version]).unwrap();
    drop(db);
    let err = fail(c, "docs.file", json!({ "documentId": doc })).await;
    assert_eq!(err.code, "invalid", "{err:?}");
    // and does not end up in an export
    let ex = call(c, "cases.export", json!({ "caseId": case, "includeDocuments": true })).await;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(unb64(ex["dataBase64"].as_str().unwrap()))).unwrap();
    let names: Vec<String> = (0..zip.len()).map(|k| zip.by_index(k).unwrap().name().unwrap().to_string()).collect();
    assert_eq!(names, ["manifest.json"], "{names:?}");
}

/// Export with one document, then `edit` changes the manifest.
fn edited_archive(data_b64: &str, edit: impl FnOnce(&mut Value)) -> String {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(unb64(data_b64))).unwrap();
    let mut out = std::io::Cursor::new(Vec::new());
    let mut edit = Some(edit);
    {
        let mut zw = zip::ZipWriter::new(&mut out);
        let opts = zip::write::SimpleFileOptions::default();
        for k in 0..zip.len() {
            let mut f = zip.by_index(k).unwrap();
            let name = f.name().unwrap().to_string();
            let mut data = vec![];
            f.read_to_end(&mut data).unwrap();
            if name == "manifest.json" {
                let mut m: Value = serde_json::from_slice(&data).unwrap();
                if let Some(edit) = edit.take() {
                    edit(&mut m);
                }
                data = serde_json::to_vec(&m).unwrap();
            }
            zw.start_file(name, opts).unwrap();
            zw.write_all(&data).unwrap();
        }
        zw.finish().unwrap();
    }
    b64(&out.into_inner())
}

#[tokio::test]
async fn r3_an_imported_case_cannot_point_outside_the_documents_folder() {
    let e = env();
    let c = &e.core;
    let case = call(c, "cases.create", json!({ "title": "Fall" })).await["id"].as_str().unwrap().to_string();
    one_document(c, Some(&case)).await;
    let ex = call(c, "cases.export", json!({ "caseId": case, "includeDocuments": true })).await;
    let bad = edited_archive(ex["dataBase64"].as_str().unwrap(), |m| m["tables"]["document_versions"][0]["stored_name"] = json!(OUTSIDE));
    let fresh = env();
    let err = fail(&fresh.core, "cases.import", json!({ "dataBase64": bad })).await;
    assert_eq!(err.code, "invalid", "{err:?}");
    assert_eq!(count(&fresh.core, "cases").await, 0, "nothing of the archive was written");
    assert_eq!(count(&fresh.core, "documents").await, 0);
}

// ───────────── review 6: the OpenSky token (the run against a mock is in tests/tokens.rs) ─────────────

#[tokio::test]
async fn r6_opensky_token_definition() {
    let e = env();
    let c = &e.core;
    // the API host of OpenSky gets the token, the credentials only go to the token endpoint
    let err = fail(c, "net.fetch", json!({ "url": "https://opensky-network.org/api/states/all", "headers": { "authorization": "Bearer {{secret:opensky_token}}" }, "retries": 0 })).await;
    assert_eq!(err.code, "missing_secret", "no client id stored: {err:?}");
    let err = fail(c, "net.fetch", json!({ "url": "https://api.adsb.lol/v2/point/1/2/3", "headers": { "authorization": "Bearer {{secret:opensky_token}}" }, "retries": 0 })).await;
    assert_eq!(err.code, "forbidden_host", "{err:?}");
}

// ───────────── review 7: a secret in a body needs its content type ─────────────

fn route_body(path: &str, _: u32, request: &str) -> Reply {
    match path {
        "/raw" => ok(request.split("\r\n\r\n").nth(1).unwrap_or("")),
        _ => (404, String::new(), "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn r7_a_secret_in_a_body_needs_a_content_type() {
    let e = env_with(true);
    let c = &e.core;
    let (base, seen) = mock(route_body).await;
    call(c, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock" })).await;
    raw_setting(c, "secrets.custom_hosts", json!({ "custom1": ["127.0.0.1"] }));
    call(c, "secrets.set", json!({ "name": "custom1", "value": "pa\"ss\\wort" })).await;
    let err = fail(c, "net.fetch", json!({ "url": format!("{base}/raw"), "method": "POST", "body": "{\"key\":\"{{secret:custom1}}\"}" })).await;
    assert_eq!(err.code, "invalid", "{err:?}");
    assert!(err.message.to_lowercase().contains("content-type"), "{err:?}");
    assert!(seen.lock().unwrap().is_empty());
    // with a content type it goes out, written for that type
    let r = call(c, "net.fetch", json!({ "url": format!("{base}/raw"), "method": "POST", "headers": { "Content-Type": "application/json" }, "body": "{\"key\":\"{{secret:custom1}}\"}" })).await;
    assert_eq!(serde_json::from_str::<Value>(r["body"].as_str().unwrap()).unwrap(), json!({ "key": "pa\"ss\\wort" }));
    // a body without a placeholder needs nothing
    assert_eq!(call(c, "net.fetch", json!({ "url": format!("{base}/raw"), "method": "POST", "body": "plain" })).await["body"], "plain");
}

// ───────────── review 9 and LIVE: path limits, encoded separators, the two new shared hosts ─────────────

fn route_r9(path: &str, _: u32, _: &str) -> Reply {
    match path {
        "/bucket-a/data.json" => ok("a"),
        _ => (404, String::new(), "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn r9_encoded_separators_do_not_pass_a_path_limit() {
    let e = env_with(true);
    let c = &e.core;
    let (base, seen) = mock(route_r9).await;
    call(c, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock", "pathPrefix": ["/bucket-a/"] })).await;
    assert_eq!(call(c, "net.fetch", json!({ "url": format!("{base}/bucket-a/data.json") })).await["body"], "a");
    for path in ["/bucket-a/..%2Fbucket-b/x", "/bucket-a/..%2fbucket-b/x", "/bucket-a/..%5Cbucket-b/x", "/bucket-a/%2E%2E%2Fbucket-b/x", "/bucket-a/x%2e%2e/y"] {
        let err = fail(c, "net.fetch", json!({ "url": format!("{base}{path}"), "retries": 0 })).await;
        assert_eq!(err.code, "forbidden_host", "{path}: {err:?}");
    }
    assert_eq!(seen.lock().unwrap().len(), 1);
    // the hosts the sanctions lists redirect to (LIVE): only below the published paths
    let listed = call(c, "net.allowed_hosts", json!({})).await;
    let rule = |host: &str| listed.as_array().unwrap().iter().find(|r| r["host"] == host).cloned().unwrap_or(Value::Null);
    assert_eq!(rule("unsolprodfiles.blob.core.windows.net")["pathPrefix"], json!(["/publiclegacyxmlfiles/"]));
    assert_eq!(rule("wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com")["pathPrefix"], json!(["/Published/"]));
    for url in ["https://unsolprodfiles.blob.core.windows.net/other/x.xml", "https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com/private/x"] {
        assert_eq!(fail(c, "net.fetch", json!({ "url": url, "retries": 0 })).await.code, "forbidden_host", "{url}");
    }
}

// ───────────── review 10: no wildcard rules from the user ─────────────

#[tokio::test]
async fn r10_user_rules_take_no_wildcards() {
    let e = env();
    let c = &e.core;
    for host in ["*.co.uk", "*.github.io", "*.example.net", "*.com"] {
        let err = fail(c, "net.allow_host", json!({ "host": host, "reason": "cdn" })).await;
        assert_eq!(err.code, "invalid", "{host}");
    }
    let listed = call(c, "net.allowed_hosts", json!({})).await;
    assert!(listed.as_array().unwrap().iter().all(|r| r["builtin"] == true), "{listed}");
}

// ───────────── review 11: a restore that cannot open the database puts the old one back ─────────────

/// A backup of the current database in which `edit` was applied to the copy.
fn crafted_backup(c: &Core, file_name: &str, edit: impl FnOnce(&rusqlite::Connection)) {
    let tmp = tempfile::tempdir().unwrap();
    let copy = tmp.path().join("gotham.db");
    let src = rusqlite::Connection::open(c.data_dir().join("gotham.db")).unwrap();
    src.execute("VACUUM INTO ?1", [copy.to_string_lossy().to_string()]).unwrap();
    drop(src);
    let conn = rusqlite::Connection::open(&copy).unwrap();
    edit(&conn);
    drop(conn);
    let dir = c.data_dir().join("backups");
    std::fs::create_dir_all(&dir).unwrap();
    let mut zw = zip::ZipWriter::new(std::fs::File::create(dir.join(file_name)).unwrap());
    let opts = zip::write::SimpleFileOptions::default();
    zw.start_file("manifest.json", opts).unwrap();
    zw.write_all(br#"{"format":"gotham-backup","version":1,"schemaVersion":3}"#).unwrap();
    zw.start_file("gotham.db", opts).unwrap();
    zw.write_all(&std::fs::read(&copy).unwrap()).unwrap();
    zw.finish().unwrap();
}

#[tokio::test]
async fn r11_a_backup_whose_migration_fails_leaves_the_current_database_open() {
    let e = env();
    let c = &e.core;
    put(c, "entities", json!({ "type": "person", "name": "Vorher" })).await;
    call(c, "docs.import", json!({ "fileName": "a.txt", "mime": "text/plain", "dataBase64": b64(b"jetzt"), "pages": ["Jetzt"] })).await;
    // claims schema version 2 although its tables are already those of version 3: migration 3 fails on the copy
    crafted_backup(c, "gotham-20000101-000001.gbak", |db| db.execute_batch("PRAGMA user_version = 2;").unwrap());
    put(c, "entities", json!({ "type": "person", "name": "Danach" })).await;
    let err = fail(c, "backup.restore", json!({ "fileName": "gotham-20000101-000001.gbak" })).await;
    assert_eq!(err.code, "db", "{err:?}");
    // the database is open again, and it is the current one with its documents
    assert_eq!(count(c, "entities").await, 2);
    let docs = call(c, "repo.list", json!({ "table": "documents" })).await;
    assert_eq!(call(c, "docs.file", json!({ "documentId": docs[0]["id"] })).await["dataBase64"], b64(b"jetzt"));
    put(c, "entities", json!({ "type": "person", "name": "Weiter" })).await;
    assert_eq!(call(c, "system.info", json!({})).await["schemaVersion"], gotham_core::db::SCHEMA_VERSION);
}

// ───────────── LIVE: FRED over HTTP/1.1 ─────────────

#[tokio::test]
#[ignore = "live network: one request to fred.stlouisfed.org"]
async fn live_fred_over_http1() {
    let e = env();
    let r = call(&e.core, "net.fetch", json!({ "url": "https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500&cosd=2026-12-01", "expect": "csv", "retries": 0, "timeoutMs": 30000 })).await;
    assert_eq!(r["status"], 200);
    assert!(r["body"].as_str().unwrap().contains("SP500"), "{r}");
}

// ───────────── U6 wish 6: same name, different Wikidata id: doubtful, not missing ─────────────

fn pair(d: &Value, x: &str, y: &str) -> Option<(f64, String)> {
    d.as_array().unwrap().iter().find_map(|p| {
        let (a, b) = (p["a"]["id"].as_str().unwrap(), p["b"]["id"].as_str().unwrap());
        ((a, b) == (x, y) || (a, b) == (y, x)).then(|| (p["score"].as_f64().unwrap(), p["reason"].as_str().unwrap().to_string()))
    })
}

#[tokio::test]
async fn u6_same_name_with_different_wikidata_ids_is_doubtful() {
    let e = env();
    let c = &e.core;
    let org = |name: &'static str, country: Option<&'static str>, ids: Value| put(c, "entities", json!({ "type": "organization", "name": name, "country": country, "external_ids_json": ids }));
    let a = org("Hansa Kontor", None, json!({ "wikidata": "Q101" })).await;
    let b = org("Hansa Kontor", None, json!({ "wikidata": "Q102" })).await;
    let other_country = org("Nordwerk", Some("DE"), json!({ "wikidata": "Q201" })).await;
    let other_country2 = org("Nordwerk", Some("FR"), json!({ "wikidata": "Q202" })).await;
    let d = call(c, "entities.find_duplicates", json!({})).await;
    let (score, reason) = pair(&d, &a, &b).unwrap_or_else(|| panic!("pair missing: {d}"));
    assert!(reason.starts_with("same_name") && reason.contains("conflicting_external_id:wikidata"), "{reason}");
    assert!(score <= 0.3, "ranks below every other suspicion: {score}");
    assert_eq!(pair(&d, &other_country, &other_country2), None, "a second difference: no suspicion");
    let focused = call(c, "entities.find_duplicates", json!({ "entityId": a })).await;
    assert!(pair(&focused, &a, &b).is_some());
    // merging still needs a decision
    let err = fail(c, "entities.merge", json!({ "winnerId": a, "loserId": b })).await;
    assert_eq!(err.code, "conflict");
}

// ───────────── U6 wish 5 and L-RES wish 1: export and import of a case ─────────────

struct Fixture {
    case: String,
    a: String,
    b: String,
    record: String,
    article: String,
    event: String,
}

async fn case_fixture(c: &Core) -> Fixture {
    let case = call(c, "cases.create", json!({ "title": "Spur Hafen" })).await["id"].as_str().unwrap().to_string();
    let a = put(c, "entities", json!({ "type": "organization", "name": "Reederei Nord", "external_ids_json": { "lei": "LEI1" } })).await;
    let b = put(c, "entities", json!({ "type": "person", "name": "Kapitän Ahab" })).await;
    let record = put(c, "source_records", json!({ "source_id": "gleif", "native_id": "LEI1@2026-12-01", "url": "https://api.gleif.org/x", "title": "GLEIF LEI1", "fetched_at": 5 })).await;
    put(c, "entity_properties", json!({ "entity_id": a, "key": "lei", "value": "LEI1", "source_record_id": record, "origin": "import" })).await;
    put(c, "relationships", json!({ "from_id": a, "to_id": b, "type": "employs", "status": "confirmed" })).await;
    let claim = put(c, "claims", json!({ "subject_id": a, "predicate": "sitz", "value": "Kiel", "case_id": case, "status": "supported" })).await;
    put(c, "evidence", json!({ "claim_id": claim, "source_record_id": record, "url": "https://api.gleif.org/x" })).await;
    let inserted = call(c, "news.upsert_many", json!({ "articles": [{ "id": "art1", "feed_id": "f", "publisher": "Blatt", "title": "Reederei Nord verkauft", "url": "https://a.example/1",
        "published_at": 1000, "scope": "national", "category": "wirtschaft" }] })).await;
    let article = inserted["insertedIds"][0].as_str().unwrap_or("art1").to_string();
    call(c, "events.upsert_many", json!({ "events": [{ "id": "src:ev1", "layer_id": "l", "source_id": "src", "title": "Havarie", "lat": 54.3, "lon": 10.1, "event_time": 2000, "fetched_at": 2000 }] })).await;
    for (kind, id) in [("entity", &a), ("entity", &b), ("article", &article), ("event", &"src:ev1".to_string())] {
        put(c, "case_items", json!({ "case_id": case, "kind": kind, "ref_id": id, "label": "x" })).await;
    }
    put(c, "notes", json!({ "case_id": case, "body": "Hypothese 1", "kind": "hypothesis" })).await;
    Fixture { case, a, b, record, article, event: "src:ev1".into() }
}

#[tokio::test]
async fn u6_importing_a_case_into_the_same_database_reuses_its_objects() {
    let e = env();
    let c = &e.core;
    let f = case_fixture(c).await;
    let ex = call(c, "cases.export", json!({ "caseId": f.case })).await;
    let before: Vec<i64> = futures_util::future::join_all(["entities", "entity_properties", "relationships", "source_records", "news_articles", "events"].map(|t| count(c, t))).await;
    let imp = call(c, "cases.import", json!({ "dataBase64": ex["dataBase64"] })).await;
    assert_ne!(imp["id"], json!(f.case));
    let after: Vec<i64> = futures_util::future::join_all(["entities", "entity_properties", "relationships", "source_records", "news_articles", "events"].map(|t| count(c, t))).await;
    assert_eq!(after, before, "objects, their properties, relationships and sources exist once");
    // what belongs to the case is copied for the new case
    assert_eq!(count(c, "claims").await, 2);
    assert_eq!(count(c, "evidence").await, 2);
    assert_eq!(count(c, "notes").await, 2);
    let items = call(c, "repo.list", json!({ "table": "case_items", "where": [["case_id", "=", imp["id"]], ["kind", "=", "entity"]] })).await;
    let mut refs: Vec<&str> = items.as_array().unwrap().iter().map(|i| i["ref_id"].as_str().unwrap()).collect();
    refs.sort();
    let mut expected = [f.a.as_str(), f.b.as_str()];
    expected.sort();
    assert_eq!(refs, expected);
    let g = call(c, "graph.case", json!({ "caseId": imp["id"] })).await;
    assert_eq!((g["nodes"].as_array().unwrap().len(), g["edges"].as_array().unwrap().len()), (2, 1));
}

#[tokio::test]
async fn lres_an_exported_case_carries_its_sources() {
    let e = env();
    let c = &e.core;
    let f = case_fixture(c).await;
    let ex = call(c, "cases.export", json!({ "caseId": f.case })).await;
    let fresh = env();
    let d = &fresh.core;
    call(d, "cases.import", json!({ "dataBase64": ex["dataBase64"] })).await;
    let record = call(d, "repo.get", json!({ "table": "source_records", "id": f.record })).await;
    assert_eq!((&record["source_id"], &record["native_id"]), (&json!("gleif"), &json!("LEI1@2026-12-01")), "{record}");
    let props = call(d, "repo.list", json!({ "table": "entity_properties", "where": [["entity_id", "=", f.a]] })).await;
    assert_eq!(props[0]["source_record_id"], json!(f.record));
    let ev = call(d, "repo.list", json!({ "table": "evidence" })).await;
    assert_eq!(ev[0]["source_record_id"], json!(f.record));
    assert_eq!(call(d, "repo.get", json!({ "table": "news_articles", "id": f.article })).await["title"], "Reederei Nord verkauft");
    let events = call(d, "events.query", json!({ "bbox": [10.0, 54.0, 10.5, 54.5] })).await;
    assert_eq!(events.as_array().unwrap().iter().map(|e| e["id"].clone()).collect::<Vec<_>>(), [json!(f.event)], "with its place in the map index");
    assert_eq!(call(d, "search.query", json!({ "text": "Havarie", "fuzzy": false })).await["total"], 1);
    // a source record that exists under another id is reused, not doubled
    let other = env();
    let o = &other.core;
    let mine = put(o, "source_records", json!({ "source_id": "gleif", "native_id": "LEI1@2026-12-01", "fetched_at": 9 })).await;
    call(o, "cases.import", json!({ "dataBase64": ex["dataBase64"] })).await;
    assert_eq!(count(o, "source_records").await, 1);
    let props = call(o, "repo.list", json!({ "table": "entity_properties", "where": [["entity_id", "=", f.a]] })).await;
    assert_eq!(props[0]["source_record_id"], json!(mine));
}

// ───────────── L-RES wish 2: case numbers are never given twice ─────────────

#[tokio::test]
async fn lres_case_numbers_are_not_reused_after_deletion() {
    let e = env();
    let c = &e.core;
    let first = call(c, "cases.create", json!({ "title": "A" })).await;
    call(c, "repo.delete", json!({ "table": "cases", "id": first["id"] })).await;
    let second = call(c, "cases.create", json!({ "title": "B" })).await;
    let no = |v: &Value| v["case_no"].as_str().unwrap()[9..].parse::<u32>().unwrap();
    assert_eq!((no(&first), no(&second)), (1, 2));
    let dup = call(c, "cases.duplicate", json!({ "caseId": second["id"] })).await;
    assert_eq!(no(&dup), 3);
    call(c, "repo.delete", json!({ "table": "cases", "id": dup["id"] })).await;
    // an imported case keeps its number if it is free, and that number is not given again either
    let ex = call(c, "cases.export", json!({ "caseId": second["id"] })).await;
    call(c, "repo.delete", json!({ "table": "cases", "id": second["id"] })).await;
    let imp = call(c, "cases.import", json!({ "dataBase64": ex["dataBase64"] })).await;
    assert_eq!(no(&imp), 2, "its own number was free again");
    call(c, "repo.delete", json!({ "table": "cases", "id": imp["id"] })).await;
    assert_eq!(no(&call(c, "cases.create", json!({ "title": "C" })).await), 4);
}

// ───────────── retention: what a case or a finding refers to stays ─────────────

#[tokio::test]
async fn prune_keeps_events_and_articles_that_cases_and_findings_refer_to() {
    let e = env();
    let c = &e.core;
    let case = call(c, "cases.create", json!({ "title": "K" })).await["id"].as_str().unwrap().to_string();
    let ev = |id: &str| json!({ "id": id, "layer_id": "l", "source_id": "s", "title": id, "event_time": 1, "fetched_at": 1 });
    call(c, "events.upsert_many", json!({ "events": [ev("s:in-case"), ev("s:evidence"), ev("s:free")] })).await;
    let art = |id: &str| json!({ "id": id, "feed_id": "f", "publisher": "p", "title": id, "url": format!("https://a.example/{id}"), "published_at": 1, "scope": "national", "category": "x" });
    call(c, "news.upsert_many", json!({ "articles": [art("a-case"), art("a-evidence"), art("a-free")] })).await;
    put(c, "case_items", json!({ "case_id": case, "kind": "event", "ref_id": "s:in-case", "label": "x" })).await;
    put(c, "case_items", json!({ "case_id": case, "kind": "article", "ref_id": "a-case", "label": "x" })).await;
    let claim = put(c, "claims", json!({ "predicate": "p", "case_id": case })).await;
    put(c, "evidence", json!({ "claim_id": claim, "event_id": "s:evidence", "article_id": "a-evidence" })).await;
    let r = call(c, "maintenance.prune", json!({ "eventsDays": 1, "newsDays": 1 })).await;
    assert_eq!((&r["deleted"]["events"], &r["deleted"]["news_articles"]), (&json!(1), &json!(1)), "{r}");
    for id in ["s:in-case", "s:evidence"] {
        assert!(!call(c, "repo.get", json!({ "table": "events", "id": id })).await.is_null(), "{id}");
    }
    for id in ["a-case", "a-evidence"] {
        assert!(!call(c, "repo.get", json!({ "table": "news_articles", "id": id })).await.is_null(), "{id}");
    }
}
