//! Helpers shared by the test files of R2d (review.rs, tokens.rs).
#![allow(dead_code)]

use gotham_core::{Core, CoreError, CoreOptions, MemoryStore};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

pub struct Env {
    pub core: Core,
    pub _dir: tempfile::TempDir,
}

pub fn env_with(allow_private: bool) -> Env {
    env_opts(allow_private, |_| {})
}

pub fn env_opts(allow_private: bool, tune: impl FnOnce(&mut CoreOptions)) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let mut opts = CoreOptions::new(dir.path().join("data"));
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    opts.export_dir = Some(dir.path().join("exports"));
    opts.allow_private_network = allow_private;
    tune(&mut opts);
    Env { core: Core::open_with(opts).unwrap(), _dir: dir }
}

pub fn env() -> Env {
    env_with(false)
}

pub async fn call(c: &Core, cmd: &str, args: Value) -> Value {
    match c.dispatch(cmd, args).await {
        Ok(v) => v,
        Err(e) => panic!("{cmd} failed: {e:?}"),
    }
}

pub async fn fail(c: &Core, cmd: &str, args: Value) -> CoreError {
    match c.dispatch(cmd, args).await {
        Ok(v) => panic!("{cmd} unexpectedly succeeded: {v}"),
        Err(e) => e,
    }
}

pub async fn put(c: &Core, table: &str, row: Value) -> String {
    call(c, "repo.upsert", json!({ "table": table, "row": row })).await["id"].as_str().unwrap().to_string()
}

pub async fn count(c: &Core, table: &str) -> i64 {
    call(c, "repo.count", json!({ "table": table })).await.as_i64().unwrap()
}

pub fn b64(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(b)
}

pub fn unb64(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).unwrap()
}

/// Writes a setting straight into the database, as an older app version or a manipulated file would have left it.
pub fn raw_setting(c: &Core, key: &str, value: Value) {
    let db = rusqlite::Connection::open(c.data_dir().join("gotham.db")).unwrap();
    db.execute(
        "INSERT INTO application_settings (key, value_json, updated_at) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
        rusqlite::params![key, value.to_string()],
    )
    .unwrap();
}

/// status, extra header lines (each ending in \r\n), content type, body
pub type Reply = (u16, String, &'static str, Vec<u8>);
pub type Seen = Arc<Mutex<Vec<String>>>;

/// Minimal HTTP/1.1 server. `route(path, hit, request)` decides the answer; `hit` counts requests per path from 1.
/// Every request (head and body) is kept in the returned list.
pub async fn mock(route: fn(&str, u32, &str) -> Reply) -> (String, Seen) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let counters = Arc::new(Mutex::new(std::collections::HashMap::<String, u32>::new()));
    let seen: Seen = Arc::new(Mutex::new(vec![]));
    let seen2 = seen.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { break };
            let counters = counters.clone();
            let seen = seen2.clone();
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
                let request = String::from_utf8_lossy(&buf).to_string();
                seen.lock().unwrap().push(request.clone());
                let path = request.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap().to_string();
                let hit = {
                    let mut c = counters.lock().unwrap();
                    let e = c.entry(path.clone()).or_insert(0);
                    *e += 1;
                    *e
                };
                let (status, extra, ctype, payload) = route(&path, hit, &request);
                let resp = format!("HTTP/1.1 {status} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n", payload.len());
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.write_all(&payload).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (format!("http://127.0.0.1:{port}"), seen)
}

/// Port of the mock from the Host header of a request.
pub fn port_of(request: &str) -> String {
    request.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("host:").map(|h| h.trim().rsplit(':').next().unwrap_or("").to_string())).unwrap_or_default()
}

pub fn ok(body: &str) -> Reply {
    (200, String::new(), "text/plain", body.as_bytes().to_vec())
}
