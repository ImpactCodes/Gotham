//! World radio (package RADIO): the core plays only stations it looked up in the directory itself, follows redirects
//! with checks, recognises the sound, strips ICY metadata, ends streams on request and tells failures apart.
//! Directory and stations are a local mock (`CoreOptions::radio_directory`, loopback http only in test cores).

use gotham_core::{Core, CoreError, CoreOptions, MemoryStore};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const DLF: &str = "1c3e8be2-5b14-4933-bad3-87cbc227cba4";
const OTHER: &str = "2d4f9cf3-6c25-4044-8be4-98dcd338dcb5";

/// MPEG-1 layer III, 128 kbit/s, 44.1 kHz: 417 bytes
fn mp3_frame() -> Vec<u8> {
    let mut f = vec![0x55u8; 417];
    f[..4].copy_from_slice(&[0xFF, 0xFB, 0x90, 0x64]);
    f
}

enum Plan {
    Json(Value),
    /// MP3 frames with ICY metadata every `metaint` bytes; `frames` 0 = until the client goes away
    Stream { metaint: usize, frames: usize, content_type: &'static str },
    Redirect(String),
    Page(u16, &'static str, &'static str),
}

type Route = Arc<dyn Fn(&str, u16) -> Plan + Send + Sync>;

struct Mock {
    base: String,
    hits: Arc<std::sync::Mutex<Vec<String>>>,
    open_streams: Arc<AtomicUsize>,
}

async fn mock(route: Route) -> Mock {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hits = Arc::new(std::sync::Mutex::new(vec![]));
    let open_streams = Arc::new(AtomicUsize::new(0));
    let (h, o) = (hits.clone(), open_streams.clone());
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { break };
            let (route, hits, open) = (route.clone(), h.clone(), o.clone());
            tokio::spawn(async move {
                let mut buf = vec![];
                let mut tmp = [0u8; 4096];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    match sock.read(&mut tmp).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => buf.extend_from_slice(&tmp[..n]),
                    }
                }
                let request = String::from_utf8_lossy(&buf).to_string();
                let path = request.split_whitespace().nth(1).unwrap_or("/").to_string();
                hits.lock().unwrap().push(format!("{path} icy={}", request.to_ascii_lowercase().contains("icy-metadata: 1")));
                match route(&path, port) {
                    Plan::Json(v) => {
                        let body = v.to_string();
                        let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.write_all(body.as_bytes()).await;
                    }
                    Plan::Page(status, ctype, body) => {
                        let head = format!("HTTP/1.1 {status} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                        let _ = sock.write_all(head.as_bytes()).await;
                        let _ = sock.write_all(body.as_bytes()).await;
                    }
                    Plan::Redirect(to) => {
                        let head = format!("HTTP/1.1 302 Found\r\nLocation: {to}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        let _ = sock.write_all(head.as_bytes()).await;
                    }
                    Plan::Stream { metaint, frames, content_type } => {
                        open.fetch_add(1, Ordering::SeqCst);
                        let meta_line = if metaint > 0 { format!("icy-metaint: {metaint}\r\n") } else { String::new() };
                        let head = format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nicy-name: Testfunk\r\n{meta_line}Connection: close\r\n\r\n");
                        let mut ok = sock.write_all(head.as_bytes()).await.is_ok();
                        let mut audio_since_meta = 0usize;
                        let mut sent = 0usize;
                        while ok && (frames == 0 || sent < frames) {
                            let frame = mp3_frame();
                            let mut out = vec![];
                            for b in frame {
                                if metaint > 0 && audio_since_meta == metaint {
                                    let meta = b"StreamTitle='Nachrichten um elf';";
                                    let blocks = meta.len().div_ceil(16);
                                    out.push(blocks as u8);
                                    out.extend_from_slice(meta);
                                    out.extend(vec![0u8; blocks * 16 - meta.len()]);
                                    audio_since_meta = 0;
                                }
                                out.push(b);
                                audio_since_meta += 1;
                            }
                            ok = sock.write_all(&out).await.is_ok();
                            sent += 1;
                            if sent > 8 {
                                tokio::time::sleep(Duration::from_millis(20)).await;
                            }
                        }
                        open.fetch_sub(1, Ordering::SeqCst);
                    }
                }
                let _ = sock.shutdown().await;
            });
        }
    });
    Mock { base: format!("http://127.0.0.1:{port}"), hits, open_streams }
}

fn station(uuid: &str, url: &str, codec: &str) -> Value {
    json!([{ "stationuuid": uuid, "name": "Deutschlandfunk | DLF | MP3 128k", "url": url, "url_resolved": url, "homepage": "https://www.deutschlandfunk.de/",
        "codec": codec, "bitrate": 128, "hls": 0, "lastcheckok": 1, "countrycode": "DE", "geo_lat": 52.48, "geo_long": 13.33 }])
}

struct Env {
    core: Core,
    _dir: tempfile::TempDir,
}

async fn env(directory: &str) -> Env {
    let dir = tempfile::tempdir().unwrap();
    let mut opts = CoreOptions::new(dir.path().join("data"));
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    opts.allow_private_network = true;
    opts.radio_directory = Some(directory.to_string());
    let core = Core::open_with(opts).unwrap();
    core.dispatch("net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock" })).await.unwrap();
    Env { core, _dir: dir }
}

async fn open(core: &Core, uuid: &str) -> Result<Value, CoreError> {
    core.dispatch("radio.open", json!({ "uuid": uuid })).await
}

async fn read(core: &Core, session: &str) -> Value {
    core.dispatch("radio.read", json!({ "session": session, "minBytes": 1, "waitMs": 2000 })).await.unwrap()
}

fn unb64(s: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).unwrap()
}

fn reason(e: &CoreError) -> (String, String, String) {
    let d = e.detail.clone().unwrap_or(json!({}));
    (e.code.clone(), d["stage"].as_str().unwrap_or("").to_string(), d["reason"].as_str().unwrap_or("").to_string())
}

/// A station of the mock: everything under /dir is the directory, everything else the station.
async fn world(stations: fn(&str, u16) -> Option<Value>, station_route: fn(&str, u16) -> Plan) -> (Mock, Env) {
    let route: Route = Arc::new(move |path: &str, port: u16| {
        if let Some(rest) = path.strip_prefix("/dir/json/stations/byuuid/") {
            return Plan::Json(stations(rest, port).unwrap_or(json!([])));
        }
        if path.starts_with("/dir/json/url/") {
            return Plan::Json(json!({ "ok": true }));
        }
        station_route(path, port)
    });
    let m = mock(route).await;
    let e = env(&format!("{}/dir", m.base)).await;
    (m, e)
}

#[tokio::test]
async fn plays_a_station_from_the_directory_with_title_and_click() {
    let (m, e) = world(
        |uuid, port| (uuid == DLF).then(|| station(DLF, &format!("http://127.0.0.1:{port}/dlf/stream.mp3?aggregator=web"), "MP3")),
        |path, port| match path {
            "/dlf/stream.mp3?aggregator=web" => Plan::Redirect(format!("http://127.0.0.1:{port}/cdn/stream.mp3?token=abc")),
            "/cdn/stream.mp3?token=abc" => Plan::Stream { metaint: 1000, frames: 0, content_type: "audio/mpeg" },
            _ => Plan::Page(404, "text/plain", "nope"),
        },
    )
    .await;
    let info = open(&e.core, DLF).await.unwrap();
    assert_eq!(info["format"], "mp3");
    assert_eq!(info["mime"], "audio/mpeg");
    assert_eq!(info["name"], "Deutschlandfunk | DLF | MP3 128k");
    assert_eq!(info["homepage"], "https://www.deutschlandfunk.de/");
    assert_eq!(info["streamHost"], "127.0.0.1");
    assert_eq!(info["icyName"], "Testfunk");
    let session = info["session"].as_str().unwrap().to_string();

    let mut audio = vec![];
    let mut title = Value::Null;
    let until = std::time::Instant::now() + Duration::from_secs(15);
    while std::time::Instant::now() < until {
        let r = e.core.dispatch("radio.read", json!({ "session": session, "minBytes": 8192, "waitMs": 2000 })).await.unwrap();
        assert!(r["ended"].is_null(), "{r}");
        audio.extend(unb64(r["dataBase64"].as_str().unwrap()));
        title = r["title"].clone();
        if audio.len() > 20_000 && !title.is_null() {
            break;
        }
    }
    assert!(audio.len() > 20_000, "{} bytes", audio.len());
    assert_eq!(&audio[..4], &[0xFF, 0xFB, 0x90, 0x64], "starts at a frame");
    assert_eq!(title, "Nachrichten um elf");
    // without metadata every frame is whole: 417 bytes, each starting with the sync word
    assert!(audio.chunks(417).take(40).all(|f| f[0] == 0xFF && f[1] == 0xFB), "metadata removed");

    let hits = m.hits.lock().unwrap().clone();
    assert!(hits.iter().any(|h| h == "/cdn/stream.mp3?token=abc icy=true"), "{hits:?}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(m.hits.lock().unwrap().iter().any(|h| h.starts_with(&format!("/dir/json/url/{DLF}"))), "click counted");

    assert_eq!(e.core.dispatch("radio.close", json!({ "session": session })).await.unwrap()["closed"], true);
    let gone = e.core.dispatch("radio.read", json!({ "session": session })).await.unwrap_err();
    assert_eq!(gone.code, "not_found");
    // the station connection is dropped
    for _ in 0..50 {
        if m.open_streams.load(Ordering::SeqCst) == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(m.open_streams.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn a_new_station_ends_the_old_one() {
    let (m, e) = world(
        |uuid, port| match uuid {
            DLF => Some(station(DLF, &format!("http://127.0.0.1:{port}/a"), "MP3")),
            OTHER => Some(station(OTHER, &format!("http://127.0.0.1:{port}/b"), "AAC+")),
            _ => None,
        },
        |_, _| Plan::Stream { metaint: 0, frames: 0, content_type: "audio/mpeg" },
    )
    .await;
    let first = open(&e.core, DLF).await.unwrap()["session"].as_str().unwrap().to_string();
    let second = open(&e.core, OTHER).await.unwrap()["session"].as_str().unwrap().to_string();
    assert_ne!(first, second);
    // the first one may still hand over what it had, then it reports why it ended
    let mut end = Value::Null;
    for _ in 0..10 {
        match e.core.dispatch("radio.read", json!({ "session": first, "maxBytes": 1048576, "waitMs": 200 })).await {
            Ok(r) if !r["ended"].is_null() => {
                end = r["ended"].clone();
                break;
            }
            Ok(_) => continue,
            Err(err) => {
                assert_eq!(err.code, "not_found");
                end = json!({ "code": "cancelled", "detail": { "reason": "replaced" } });
                break;
            }
        }
    }
    assert_eq!(end["code"], "cancelled");
    assert_eq!(end["detail"]["reason"], "replaced");
    assert!(read(&e.core, &second).await["bytes"].as_u64().unwrap() > 0);
    e.core.dispatch("radio.close", json!({ "session": second })).await.unwrap();
    for _ in 0..50 {
        if m.open_streams.load(Ordering::SeqCst) == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(m.open_streams.load(Ordering::SeqCst), 0, "no stream keeps running");
}

#[tokio::test]
async fn failures_are_told_apart() {
    let (_m, e) = world(
        |uuid, port| {
            let path = match uuid {
                "00000000-0000-0000-0000-000000000001" => "/html",
                "00000000-0000-0000-0000-000000000002" => "/missing",
                "00000000-0000-0000-0000-000000000003" => "/blockpage",
                "00000000-0000-0000-0000-000000000004" => "/playlist",
                "00000000-0000-0000-0000-000000000005" => "/to-http",
                "00000000-0000-0000-0000-000000000006" => "/silence-of-text",
                "00000000-0000-0000-0000-000000000007" => return Some(station(uuid, &format!("http://127.0.0.1:{port}/a"), "OGG")),
                "00000000-0000-0000-0000-000000000008" => return Some(station(uuid, "http://127.0.0.1:1/closed", "MP3")),
                _ => return None,
            };
            Some(station(uuid, &format!("http://127.0.0.1:{port}{path}"), "MP3"))
        },
        |path, _| match path {
            "/html" => Plan::Page(200, "text/html", "<!DOCTYPE html><html><head><title>Radio Startseite</title></head><body>Willkommen</body></html>"),
            "/blockpage" => Plan::Page(403, "text/html", "<html><head><title>Access denied</title></head><body>geo</body></html>"),
            "/playlist" => Plan::Page(200, "audio/x-mpegurl", "#EXTM3U\nhttps://example.org/live\n"),
            "/to-http" => Plan::Redirect("http://radio.example/live".into()),
            "/silence-of-text" => Plan::Page(200, "application/octet-stream", "ICY 404 Resource Not Found\r\n"),
            _ => Plan::Page(404, "text/plain", "not here"),
        },
    )
    .await;
    let fail = |n: u8| {
        let core = e.core.clone();
        async move { open(&core, &format!("00000000-0000-0000-0000-00000000000{n}")).await.unwrap_err() }
    };
    assert_eq!(reason(&fail(1).await), ("invalid".into(), "stream".into(), "not_audio".into()));
    let e2 = fail(2).await;
    assert_eq!((e2.code.as_str(), e2.detail.as_ref().unwrap()["status"].as_u64()), ("http_status", Some(404)));
    assert_eq!(e2.detail.as_ref().unwrap()["stage"], "stream");
    assert_eq!(reason(&fail(3).await).0, "blocked");
    assert_eq!(reason(&fail(4).await), ("unsupported".into(), "stream".into(), "playlist".into()));
    assert_eq!(reason(&fail(5).await), ("forbidden_host".into(), "stream".into(), "insecure".into()), "a redirect to http is refused");
    assert_eq!(reason(&fail(6).await), ("invalid".into(), "stream".into(), "not_audio".into()));
    assert_eq!(reason(&fail(7).await), ("unsupported".into(), "directory".into(), "codec".into()));
    let refused = fail(8).await;
    assert_eq!((refused.code.as_str(), refused.detail.as_ref().unwrap()["stage"].as_str()), ("network", Some("stream")), "{refused:?}");
    assert_eq!(reason(&fail(9).await), ("not_found".into(), "directory".into(), "unknown_station".into()));
    let bad = open(&e.core, "https://evil.example/stream.mp3").await.unwrap_err();
    assert_eq!(bad.code, "invalid", "the app never names an address");
    assert_eq!(e.core.dispatch("radio.close", json!({ "session": "nope" })).await.unwrap()["closed"], false);
}

#[tokio::test]
async fn the_end_of_a_stream_is_reported_after_the_last_bytes() {
    let (_m, e) = world(
        |uuid, port| (uuid == DLF).then(|| station(DLF, &format!("http://127.0.0.1:{port}/short"), "MP3")),
        |_, _| Plan::Stream { metaint: 0, frames: 30, content_type: "audio/mpeg" },
    )
    .await;
    let session = open(&e.core, DLF).await.unwrap()["session"].as_str().unwrap().to_string();
    let mut total = 0;
    let mut end = Value::Null;
    for _ in 0..30 {
        let r = read(&e.core, &session).await;
        total += r["bytes"].as_u64().unwrap();
        if !r["ended"].is_null() {
            end = r["ended"].clone();
            break;
        }
    }
    assert_eq!(total, 30 * 417, "every byte arrives before the end");
    assert_eq!(end["code"], "ended");
    assert_eq!(e.core.dispatch("radio.read", json!({ "session": session })).await.unwrap_err().code, "not_found", "gone after the end was read");
}

#[tokio::test]
async fn a_directory_that_does_not_answer_is_not_the_station() {
    let e = env("http://127.0.0.1:1/dir").await;
    let err = open(&e.core, DLF).await.unwrap_err();
    assert_eq!((err.code.as_str(), err.detail.as_ref().unwrap()["stage"].as_str()), ("network", Some("directory")), "{err:?}");
}

/// Live: Deutschlandfunk through the real directory and the real station (network required).
/// `cargo test -p gotham-core --test radio live_deutschlandfunk -- --ignored`
#[tokio::test]
#[ignore]
async fn live_deutschlandfunk() {
    let dir = tempfile::tempdir().unwrap();
    let mut opts = CoreOptions::new(dir.path().join("data"));
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    let core = Core::open_with(opts).unwrap();
    let info = open(&core, DLF).await.unwrap();
    assert_eq!(info["mime"], "audio/mpeg");
    let session = info["session"].as_str().unwrap().to_string();
    let mut bytes = 0;
    for _ in 0..10 {
        bytes += read(&core, &session).await["bytes"].as_u64().unwrap();
    }
    assert!(bytes > 50_000, "{bytes}");
    core.dispatch("radio.close", json!({ "session": session })).await.unwrap();
}
