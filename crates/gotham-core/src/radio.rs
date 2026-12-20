//! World radio (package RADIO): plays stations of the Radio Browser directory (radio-browser.info) through the core.
//!
//! Why through the core: the web view's CSP names concrete hosts, radio stations live on thousands of them, and a custom URI
//! scheme cannot carry an endless body (wry hands WebView2 one finished buffer per answer, `SHCreateMemStream`). So the core
//! fetches the sound and the UI pulls it with `radio.read` into a MediaSource, whose `blob:` address `media-src` already allows.
//!
//! Rules:
//! - Only stations the core looked up itself in the directory by their UUID are played; the UI never names an address.
//! - https on every hop, no credentials in addresses, public addresses only (the resolver drops private, local and reserved
//!   ones while connecting, so every redirect target is checked as well), at most 5 redirects.
//! - The answer must be MP3 or AAC (ADTS): checked by content type and by two consecutive frames. HTML, playlists, Ogg refused.
//! - At most 64 KiB/s after a 1 MiB start (512 kbit/s, above the 320 kbit/s of the best MP3 streams), at most 6 hours,
//!   one stream at a time (opening a station ends the others), a stream nobody reads for 30 s is closed.
//!
//! The directory rules of Radio Browser (api.radio-browser.info): server list instead of a fixed server, chosen at random,
//! a speaking user agent (`net::USER_AGENT`), one `/json/url/<uuid>` per station the user starts; answers are cached.
//! Server list, admission rules for entries and click counting follow God's Eye View (MIT, (c) 2026 Bilawal Sidhu), rewritten;
//! see THIRD_PARTY_NOTICES.md.

use crate::error::{CoreError, Result};
use crate::net::{self, NetRequest};
use crate::util::b64_encode;
use bytes::BytesMut;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::net::IpAddr;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

pub const SOURCE_ID: &str = "radio-browser";
/// Server list of the directory (all servers answer under this name too, by DNS round robin).
pub const SERVERS_URL: &str = "https://all.api.radio-browser.info/json/servers";
/// When the server list cannot be read: servers that answered on 18.12.2026 (nl1, at1 and fr1 did not).
pub const FALLBACK_MIRRORS: [&str; 3] = ["de1.api.radio-browser.info", "fi1.api.radio-browser.info", "de2.api.radio-browser.info"];
const MIRRORS_TTL: Duration = Duration::from_secs(6 * 3600);
const SERVERS_CACHE_SEC: i64 = 6 * 3600;
const STATION_CACHE_SEC: i64 = 600;
const DIRECTORY_TIMEOUT_MS: u64 = 15_000;
const DIRECTORY_ATTEMPTS: usize = 3;

pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);
/// Connection, answer and the first audio frames together; longer counts as "the station does not answer".
pub const FIRST_AUDIO_TIMEOUT: Duration = Duration::from_secs(15);
/// No byte from the station for this long while playing.
pub const STALL_TIMEOUT: Duration = Duration::from_secs(20);
/// Nobody called `radio.read` for this long (window closed, app ended).
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
pub const MAX_RUNTIME: Duration = Duration::from_secs(6 * 3600);
pub const RATE_BYTES_PER_SEC: u64 = 64 * 1024;
pub const BURST_BYTES: u64 = 1024 * 1024;
/// Audio the core holds for the UI; beyond it the core stops reading from the station.
const BUFFER_MAX: usize = 1024 * 1024;
/// Audio looked at to recognise the format.
const SNIFF_MAX: usize = 64 * 1024;
const READ_DEFAULT: usize = 256 * 1024;
const READ_MAX: usize = 1024 * 1024;
const WAIT_MAX_MS: u64 = 5_000;
const MAX_REDIRECTS: usize = 5;
const METAINT_MAX: usize = 1 << 20;
const TICK: Duration = Duration::from_millis(500);

static UUID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap());
static MIRROR_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9-]+\.api\.radio-browser\.info$").unwrap());
/// Codecs a MediaSource in WebView2 takes as a plain byte stream (audio/mpeg, audio/aac).
static CODEC_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:MP3|AAC(?:\+|-LC|-HE)?|HE-AAC)$").unwrap());

// ───────────────────────────── directory ─────────────────────────────

/// A station as the directory describes it; `url` is the address the core will play.
#[derive(Debug, Clone)]
pub struct Station {
    pub uuid: String,
    pub name: String,
    pub url: url::Url,
    pub homepage: Option<String>,
    pub codec: String,
    pub bitrate: Option<u32>,
    pub country_code: Option<String>,
}

/// Station UUID in lower case, or `invalid`.
pub fn normalize_uuid(s: &str) -> Result<String> {
    let u = s.trim().to_ascii_lowercase();
    if UUID_RE.is_match(&u) { Ok(u) } else { Err(CoreError::invalid("not a station UUID of the Radio Browser directory")) }
}

/// Directory text without control characters and runs of spaces, at most `max` characters.
pub fn clean_text(s: &str, max: usize) -> String {
    let t: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect::<String>().trim().to_string()
}

/// Puts `stage` (and more) into the detail of an error: "directory" or "stream" tell the UI who failed.
fn staged(mut e: CoreError, stage: &str, extra: Value) -> CoreError {
    let mut d = match e.detail.take() {
        Some(Value::Object(o)) => o,
        _ => serde_json::Map::new(),
    };
    d.insert("stage".into(), json!(stage));
    if let Value::Object(x) = extra {
        d.extend(x);
    }
    e.detail = Some(Value::Object(d));
    e
}

fn unsupported(message: impl Into<String>, reason: &str) -> CoreError {
    staged(CoreError::unsupported(message), "directory", json!({ "reason": reason }))
}

/// May the core open this address? https only (tests: http to a loopback IP), no credentials, no private address literal
/// or localhost. Names are checked by the resolver when connecting.
pub fn check_stream_url(u: &url::Url, allow_private: bool) -> Result<()> {
    let refuse = |m: String, reason: &str| staged(CoreError::forbidden_host(m), "stream", json!({ "reason": reason }));
    let loopback_test = allow_private
        && u.scheme() == "http"
        && match u.host() {
            Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
            Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
            _ => false,
        };
    if u.scheme() != "https" && !loopback_test {
        return Err(refuse(format!("{}: only https streams are played", u.scheme()), "insecure"));
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err(refuse("credentials in stream addresses are not allowed".into(), "credentials"));
    }
    match u.host() {
        None => Err(staged(CoreError::invalid("stream address has no host"), "stream", json!({ "reason": "address" }))),
        Some(url::Host::Ipv4(ip)) if !allow_private && net::is_forbidden_ip(IpAddr::V4(ip)) => {
            Err(refuse(format!("{ip} is a private, local or reserved address"), "private"))
        }
        Some(url::Host::Ipv6(ip)) if !allow_private && net::is_forbidden_ip(IpAddr::V6(ip)) => {
            Err(refuse(format!("{ip} is a private, local or reserved address"), "private"))
        }
        Some(url::Host::Domain(d)) if !allow_private && (d.eq_ignore_ascii_case("localhost") || d.to_ascii_lowercase().ends_with(".localhost")) => {
            Err(refuse("localhost is not reachable".into(), "private"))
        }
        _ => Ok(()),
    }
}

/// The station `uuid` from a directory answer (`/json/stations/byuuid/<uuid>`), if the core may play it.
pub fn station_from_directory(body: &Value, uuid: &str, allow_private: bool) -> Result<Station> {
    let rows = body.as_array().ok_or_else(|| staged(CoreError::invalid("directory answer is not a list"), "directory", json!({ "reason": "json" })))?;
    let row = rows
        .iter()
        .find(|r| r.get("stationuuid").and_then(Value::as_str).is_some_and(|s| s.eq_ignore_ascii_case(uuid)))
        .ok_or_else(|| staged(CoreError::not_found(format!("station {uuid} is not in the directory")), "directory", json!({ "reason": "unknown_station" })))?;
    let text = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or("");
    let int = |k: &str| row.get(k).and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())));
    let name = Some(clean_text(text("name"), 140)).filter(|n| !n.is_empty()).unwrap_or_else(|| uuid.to_string());
    if int("hls") == Some(1) {
        return Err(unsupported(format!("{name} is an HLS stream"), "hls"));
    }
    let codec = clean_text(text("codec"), 16).to_ascii_uppercase();
    if !CODEC_RE.is_match(&codec) {
        return Err(staged(CoreError::unsupported(format!("{name}: codec {codec} cannot be played here (MP3 and AAC only)")), "directory", json!({ "reason": "codec", "codec": codec })));
    }
    if int("lastcheckok") != Some(1) {
        return Err(unsupported(format!("{name} failed the last check of the directory"), "broken"));
    }
    let raw = Some(text("url_resolved").trim()).filter(|s| !s.is_empty()).unwrap_or(text("url").trim());
    let url = url::Url::parse(raw).map_err(|_| unsupported(format!("{name} has no valid stream address"), "address"))?;
    if url.scheme() != "https" && check_stream_url(&url, allow_private).is_err() {
        return Err(unsupported(format!("{name} streams without https only"), "insecure"));
    }
    check_stream_url(&url, allow_private).map_err(|e| staged(e, "directory", json!({})))?;
    let homepage = Some(text("homepage").trim())
        .filter(|h| h.len() <= 500)
        .and_then(|h| url::Url::parse(h).ok())
        .filter(|h| matches!(h.scheme(), "https" | "http") && h.username().is_empty() && h.password().is_none())
        .map(|h| h.to_string());
    let bitrate = int("bitrate").filter(|b| (1..=1024).contains(b)).map(|b| b as u32);
    let country_code = Some(clean_text(text("countrycode"), 2).to_ascii_uppercase()).filter(|c| c.len() == 2);
    Ok(Station { uuid: uuid.to_string(), name, url, homepage, codec, bitrate, country_code })
}

/// Server names from `/json/servers`, only names of the directory's own domain, each once.
pub fn mirrors_from_servers(body: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for row in body.as_array().into_iter().flatten() {
        let Some(name) = row.get("name").and_then(Value::as_str) else { continue };
        let name = name.trim().trim_end_matches('.').to_ascii_lowercase();
        if MIRROR_RE.is_match(&name) && !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

// ───────────────────────────── audio format ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Mp3,
    Aac,
}

impl Format {
    pub fn mime(self) -> &'static str {
        match self {
            Format::Mp3 => "audio/mpeg",
            Format::Aac => "audio/aac",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Format::Mp3 => "mp3",
            Format::Aac => "aac",
        }
    }
}

/// Length of the MPEG audio frame (layer II or III) starting at `b`.
pub fn mpeg_frame_len(b: &[u8]) -> Option<usize> {
    if b.len() < 4 || b[0] != 0xFF || b[1] & 0xE0 != 0xE0 {
        return None;
    }
    let version = (b[1] >> 3) & 3; // 0: 2.5, 1: reserved, 2: MPEG-2, 3: MPEG-1
    let layer = (b[1] >> 1) & 3; // 1: III, 2: II, 3: I
    let bitrate_idx = (b[2] >> 4) as usize;
    let rate_idx = ((b[2] >> 2) & 3) as usize;
    let padding = ((b[2] >> 1) & 1) as usize;
    if version == 1 || !(layer == 1 || layer == 2) || bitrate_idx == 0 || bitrate_idx == 15 || rate_idx == 3 {
        return None;
    }
    const V1_L3: [usize; 15] = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const V1_L2: [usize; 15] = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
    const V2: [usize; 15] = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    let kbps = match (version, layer) {
        (3, 1) => V1_L3[bitrate_idx],
        (3, _) => V1_L2[bitrate_idx],
        _ => V2[bitrate_idx],
    };
    let rate = [44_100, 48_000, 32_000][rate_idx] >> match version {
        3 => 0,
        2 => 1,
        _ => 2,
    };
    let per = if layer == 1 && version != 3 { 72 } else { 144 };
    Some(per * kbps * 1000 / rate + padding)
}

/// Length of the ADTS frame (AAC) starting at `b`.
pub fn adts_frame_len(b: &[u8]) -> Option<usize> {
    if b.len() < 7 || b[0] != 0xFF || b[1] & 0xF6 != 0xF0 {
        return None;
    }
    if (b[2] >> 2) & 0x0F >= 13 {
        return None; // sampling frequency index
    }
    let len = (((b[3] & 0x03) as usize) << 11) | ((b[4] as usize) << 3) | ((b[5] >> 5) as usize);
    (len >= 7).then_some(len)
}

/// Format and start of the first frame that is followed by a second one. `None`: no audio in `buf` (yet).
pub fn sniff(buf: &[u8]) -> Option<(Format, usize)> {
    let mut start = 0;
    // an ID3 tag at the start of a stream is skipped
    if buf.len() >= 10 && &buf[..3] == b"ID3" {
        let size = buf[6..10].iter().fold(0usize, |n, b| (n << 7) | (*b as usize & 0x7F));
        start = 10 + size;
    }
    let mut i = start;
    while i + 7 <= buf.len() {
        for (format, len) in [(Format::Aac, adts_frame_len(&buf[i..])), (Format::Mp3, mpeg_frame_len(&buf[i..]))] {
            let Some(len) = len else { continue };
            let next = &buf[(i + len).min(buf.len())..];
            let again = match format {
                Format::Aac => adts_frame_len(next).is_some(),
                Format::Mp3 => mpeg_frame_len(next).is_some_and(|_| next[1] & 0xFE == buf[i + 1] & 0xFE),
            };
            if again {
                return Some((format, i));
            }
        }
        i += 1;
    }
    None
}

// ───────────────────────────── ICY metadata ─────────────────────────────

/// Removes the metadata blocks Shoutcast and Icecast put into the stream every `metaint` bytes (`Icy-MetaData: 1`).
#[derive(Debug)]
pub struct Icy {
    metaint: usize,
    left: usize,
    meta_left: Option<usize>,
    meta: Vec<u8>,
}

impl Icy {
    /// `metaint` 0: the stream has no metadata.
    pub fn new(metaint: usize) -> Icy {
        Icy { metaint, left: metaint, meta_left: None, meta: vec![] }
    }

    /// Appends the audio of `input` to `audio`. Returns the title when a metadata block names one ("" = no title).
    pub fn feed(&mut self, mut input: &[u8], audio: &mut Vec<u8>) -> Option<String> {
        if self.metaint == 0 {
            audio.extend_from_slice(input);
            return None;
        }
        let mut title = None;
        while !input.is_empty() {
            match self.meta_left {
                None if self.left > 0 => {
                    let n = self.left.min(input.len());
                    audio.extend_from_slice(&input[..n]);
                    input = &input[n..];
                    self.left -= n;
                }
                None => {
                    let len = input[0] as usize * 16;
                    input = &input[1..];
                    if len == 0 {
                        self.left = self.metaint;
                    } else {
                        self.meta.clear();
                        self.meta_left = Some(len);
                    }
                }
                Some(rest) => {
                    let n = rest.min(input.len());
                    self.meta.extend_from_slice(&input[..n]);
                    input = &input[n..];
                    if rest == n {
                        self.meta_left = None;
                        self.left = self.metaint;
                        if let Some(t) = stream_title(&self.meta) {
                            title = Some(t);
                        }
                    } else {
                        self.meta_left = Some(rest - n);
                    }
                }
            }
        }
        title
    }
}

/// `StreamTitle='…';` of a metadata block, UTF-8 or else Windows-1252, cleaned and at most 200 characters.
pub fn stream_title(meta: &[u8]) -> Option<String> {
    let end = meta.iter().rposition(|b| *b != 0).map_or(0, |i| i + 1);
    let text = match std::str::from_utf8(&meta[..end]) {
        Ok(t) => t.to_string(),
        Err(_) => encoding_rs::WINDOWS_1252.decode(&meta[..end]).0.into_owned(),
    };
    let start = text.find("StreamTitle='")? + "StreamTitle='".len();
    let rest = &text[start..];
    let stop = rest.find("';").or_else(|| rest.rfind('\'')).unwrap_or(rest.len());
    Some(clean_text(&rest[..stop], 200))
}

/// How long to wait before reading more, so that the stream stays within `BURST_BYTES` plus `RATE_BYTES_PER_SEC`.
pub fn rate_wait(total: u64, elapsed: Duration) -> Option<Duration> {
    let allowance = BURST_BYTES as f64 + RATE_BYTES_PER_SEC as f64 * elapsed.as_secs_f64();
    let over = total as f64 - allowance;
    (over > 0.0).then(|| Duration::from_secs_f64(over / RATE_BYTES_PER_SEC as f64))
}

// ───────────────────────────── connection ─────────────────────────────

/// DNS resolver that keeps public addresses only (the same guard as `net.fetch`): it runs for every hop.
struct Resolver {
    allow_private: bool,
}

impl reqwest::dns::Resolve for Resolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        let allow = self.allow_private;
        Box::pin(async move {
            let ok = net::guarded_lookup(&host, allow).await?;
            Ok(Box::new(ok.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

fn stream_err(e: reqwest::Error, host: &str) -> CoreError {
    let mut src: Option<&(dyn std::error::Error + 'static)> = Some(&e);
    while let Some(s) = src {
        if let Some(b) = s.downcast_ref::<net::SsrfBlocked>() {
            return staged(CoreError::forbidden_host(b.0.clone()), "stream", json!({ "reason": "private", "host": host }));
        }
        src = s.source();
    }
    let (timeout, connect) = (e.is_timeout(), e.is_connect());
    let msg: String = e.without_url().to_string().chars().take(300).collect();
    let (err, reason) = if timeout {
        (CoreError::timeout(format!("{host} does not answer: {msg}")), "timeout")
    } else if connect {
        (CoreError::network(format!("no connection to {host}: {msg}")), "connect")
    } else {
        (CoreError::network(format!("{host}: {msg}")), "transfer")
    };
    staged(err, "stream", json!({ "reason": reason, "host": host }))
}

fn media_type(headers: &reqwest::header::HeaderMap) -> String {
    headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(|v| v.trim().to_ascii_lowercase())
        .unwrap_or_default()
}

/// What a content type promises. Err: certainly no stream the app can play.
pub fn check_media_type(ct: &str) -> std::result::Result<(), &'static str> {
    const PLAYLISTS: [&str; 8] = [
        "audio/x-mpegurl", "audio/mpegurl", "application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/x-scpls", "application/pls+xml",
        "video/x-ms-asf", "audio/x-ms-wax",
    ];
    if PLAYLISTS.contains(&ct) {
        return Err("playlist");
    }
    if matches!(ct, "application/ogg" | "audio/ogg" | "audio/opus" | "audio/flac" | "audio/x-flac" | "audio/webm" | "audio/wav" | "audio/x-wav")
        || ct.starts_with("video/")
    {
        return Err("codec");
    }
    if ct.starts_with("text/") || ct.contains("html") || ct.contains("json") || ct.contains("xml") || ct.starts_with("image/") {
        return Err("not_audio");
    }
    Ok(())
}

/// A station that answered with audio, before the pump takes over.
struct Opened {
    resp: reqwest::Response,
    host: String,
    format: Format,
    icy: Icy,
    first: Vec<u8>,
    title: Option<String>,
    icy_name: Option<String>,
    received: u64,
}

// ───────────────────────────── sessions ─────────────────────────────

struct Shared {
    buf: BytesMut,
    title: Option<String>,
    title_seq: u64,
    ended: Option<CoreError>,
    total: u64,
    last_read: Instant,
    last_data: Instant,
}

struct Session {
    id: String,
    cancel: CancellationToken,
    shared: Mutex<Shared>,
    /// pump → reader: audio arrived or the stream ended
    data: Notify,
    /// reader → pump: room in the buffer
    space: Notify,
}

impl Session {
    fn new() -> Session {
        let now = Instant::now();
        Session {
            id: crate::util::uuid(),
            cancel: CancellationToken::new(),
            shared: Mutex::new(Shared { buf: BytesMut::new(), title: None, title_seq: 0, ended: None, total: 0, last_read: now, last_data: now }),
            data: Notify::new(),
            space: Notify::new(),
        }
    }

    /// Ends the stream with `why` (the first reason counts) and wakes the reader.
    fn end(&self, why: CoreError) {
        {
            let mut s = self.shared.lock();
            if s.ended.is_none() {
                s.ended = Some(why);
            }
        }
        self.cancel.cancel();
        self.data.notify_one();
    }

    fn ended(&self) -> Option<CoreError> {
        self.shared.lock().ended.clone()
    }
}

fn cancelled(reason: &str, message: &str) -> CoreError {
    CoreError::new("cancelled", message).with_detail(json!({ "stage": "stream", "reason": reason }))
}

pub struct Radio {
    client: reqwest::Client,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    /// Server names in the order they are tried, and when they were read.
    mirrors: Mutex<Option<(Vec<String>, Instant)>>,
    /// Tests only: base address of a directory mock instead of the Radio Browser servers.
    directory: Option<String>,
    allow_private: bool,
}

impl Radio {
    pub fn new(allow_private: bool, directory: Option<String>) -> Result<Radio> {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .user_agent(net::USER_AGENT)
            // the bytes as the station sends them: compressed audio is no audio for the MediaSource
            .gzip(false)
            .brotli(false)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .pool_max_idle_per_host(0)
            .no_proxy()
            .dns_resolver(Resolver { allow_private })
            .build()
            .map_err(|e| CoreError::internal(format!("radio client: {e}")))?;
        Ok(Radio { client, sessions: Mutex::new(HashMap::new()), mirrors: Mutex::new(None), directory: directory.map(|d| d.trim_end_matches('/').to_string()), allow_private })
    }

    fn session(&self, id: &str) -> Option<Arc<Session>> {
        self.sessions.lock().get(id).cloned()
    }

    /// Removes the session if it is still this one.
    fn forget(&self, s: &Arc<Session>) {
        let mut m = self.sessions.lock();
        if m.get(&s.id).is_some_and(|x| Arc::ptr_eq(x, s)) {
            m.remove(&s.id);
        }
    }

    /// A server that failed goes to the end of the list.
    fn demote(&self, base: &str) {
        if let Some((list, _)) = self.mirrors.lock().as_mut()
            && let Some(i) = list.iter().position(|h| base.ends_with(h.as_str()))
        {
            let h = list.remove(i);
            list.push(h);
        }
    }

    /// Number of open sessions (tests, status).
    pub fn open_sessions(&self) -> usize {
        self.sessions.lock().len()
    }
}

fn shuffle(list: &mut [String]) {
    for i in (1..list.len()).rev() {
        let r = u32::from_le_bytes(crate::util::random_bytes::<4>()) as usize % (i + 1);
        list.swap(i, r);
    }
}

fn directory_request(url: String, cache_ttl_sec: i64) -> NetRequest {
    NetRequest {
        url,
        headers: BTreeMap::from([("accept".to_string(), "application/json".to_string())]),
        response_type: Some("json".into()),
        expect: Some("json".into()),
        timeout_ms: Some(DIRECTORY_TIMEOUT_MS),
        retries: Some(0),
        cache_ttl_sec: Some(cache_ttl_sec),
        stale_if_error: Some(cache_ttl_sec > 0),
        source_id: Some(SOURCE_ID.into()),
        ..Default::default()
    }
}

impl crate::Core {
    /// Base addresses of the directory in the order they are tried: the server list in random order (kept for 6 hours),
    /// then the known servers that are missing from it.
    async fn radio_bases(&self) -> Vec<String> {
        let radio = &self.inner.radio;
        if let Some(d) = &radio.directory {
            return vec![d.clone()];
        }
        let kept = radio.mirrors.lock().as_ref().filter(|(_, at)| at.elapsed() < MIRRORS_TTL).map(|(l, _)| l.clone());
        let names = match kept {
            Some(l) => l,
            None => {
                let mut names = match self.net_fetch(directory_request(SERVERS_URL.into(), SERVERS_CACHE_SEC)).await {
                    Ok(r) => mirrors_from_servers(&r.body),
                    Err(e) => {
                        self.inner.logs.log("warn", "radio", &format!("server list of Radio Browser not read ({}), using the known servers", e.code));
                        vec![]
                    }
                };
                shuffle(&mut names);
                for f in FALLBACK_MIRRORS {
                    if !names.iter().any(|n| n == f) {
                        names.push(f.to_string());
                    }
                }
                *radio.mirrors.lock() = Some((names.clone(), Instant::now()));
                names
            }
        };
        names.into_iter().map(|n| format!("https://{n}")).collect()
    }

    /// The station as the directory knows it now (cached for 10 minutes).
    pub async fn radio_lookup(&self, uuid: &str) -> Result<Station> {
        let uuid = normalize_uuid(uuid)?;
        let mut last: Option<CoreError> = None;
        for base in self.radio_bases().await.into_iter().take(DIRECTORY_ATTEMPTS) {
            match self.net_fetch(directory_request(format!("{base}/json/stations/byuuid/{uuid}"), STATION_CACHE_SEC)).await {
                Ok(r) => return station_from_directory(&r.body, &uuid, self.inner.radio.allow_private),
                Err(e) if matches!(e.code.as_str(), "network" | "timeout" | "http_status" | "rate_limited" | "blocked" | "invalid") => {
                    self.inner.radio.demote(&base);
                    last = Some(e);
                }
                Err(e) => return Err(staged(e, "directory", json!({}))),
            }
        }
        Err(staged(last.unwrap_or_else(|| CoreError::network("no server of the Radio Browser directory answered")), "directory", json!({})))
    }

    /// Connects to the station and reads until two audio frames are recognised.
    async fn radio_connect(&self, station: &Station) -> Result<Opened> {
        let radio = &self.inner.radio;
        let mut url = station.url.clone();
        let mut hop = 0;
        let (mut resp, host) = loop {
            check_stream_url(&url, radio.allow_private)?;
            let host = url.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
            let resp = radio
                .client
                .get(url.clone())
                .header("icy-metadata", "1")
                .header(reqwest::header::ACCEPT, "audio/mpeg, audio/aac, audio/aacp, audio/*;q=0.8, */*;q=0.1")
                .header(reqwest::header::ACCEPT_ENCODING, "identity")
                .send()
                .await
                .map_err(|e| stream_err(e, &host))?;
            let status = resp.status().as_u16();
            if matches!(status, 301 | 302 | 303 | 307 | 308)
                && let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok())
            {
                if hop == MAX_REDIRECTS {
                    return Err(staged(CoreError::network(format!("{host}: too many redirects")), "stream", json!({ "reason": "redirects", "host": host })));
                }
                url = url.join(loc).map_err(|_| staged(CoreError::network(format!("{host}: invalid redirect")), "stream", json!({ "reason": "redirects", "host": host })))?;
                hop += 1;
                continue;
            }
            break (resp, host);
        };
        let status = resp.status().as_u16();
        let headers: BTreeMap<String, String> =
            resp.headers().iter().map(|(k, v)| (k.as_str().to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned())).collect();
        if status != 200 {
            let mut head = Vec::new();
            let peek = async {
                while head.len() < 8192 {
                    match resp.chunk().await {
                        Ok(Some(b)) => head.extend_from_slice(&b),
                        _ => break,
                    }
                }
            };
            let _ = tokio::time::timeout(Duration::from_secs(3), peek).await;
            if net::inspect(&head, &headers) == Some(net::Page::Blocked) {
                return Err(staged(CoreError::new("blocked", format!("{host} answered with a block page (HTTP {status})")), "stream", json!({ "status": status, "host": host })));
            }
            let code = if status == 429 { "rate_limited" } else { "http_status" };
            return Err(staged(CoreError::new(code, format!("{host} answered HTTP {status}")), "stream", json!({ "status": status, "host": host })));
        }
        let ct = media_type(resp.headers());
        let not_audio = |reason: &str, head: &[u8]| -> CoreError {
            if net::inspect(head, &headers) == Some(net::Page::Blocked) {
                return staged(CoreError::new("blocked", format!("{host} answered with a block page instead of sound")), "stream", json!({ "host": host }));
            }
            match reason {
                "playlist" | "codec" => staged(CoreError::unsupported(format!("{host} sends {ct}, which cannot be played here")), "stream", json!({ "reason": reason, "contentType": ct, "host": host })),
                _ => staged(CoreError::invalid(format!("{host} sends no sound ({})", if ct.is_empty() { "no content type" } else { &ct })), "stream", json!({ "reason": "not_audio", "contentType": ct, "host": host })),
            }
        };
        let metaint = match headers.get("icy-metaint").map(|v| v.trim().parse::<usize>()) {
            None => 0,
            Some(Ok(n)) if (1..=METAINT_MAX).contains(&n) => n,
            Some(_) => return Err(staged(CoreError::invalid(format!("{host}: unusable icy-metaint")), "stream", json!({ "reason": "not_audio", "host": host }))),
        };
        let icy_name = headers.get("icy-name").map(|n| clean_text(n, 140)).filter(|n| !n.is_empty());
        let mut icy = Icy::new(metaint);
        let mut audio: Vec<u8> = Vec::new();
        let mut title = None;
        let mut received = 0u64;
        if let Err(reason) = check_media_type(&ct) {
            // read a little: a block page is reported as such
            if let Ok(Ok(Some(b))) = tokio::time::timeout(Duration::from_secs(3), resp.chunk()).await {
                icy.feed(&b, &mut audio);
            }
            return Err(not_audio(reason, &audio));
        }
        loop {
            if let Some((format, at)) = sniff(&audio) {
                audio.drain(..at);
                return Ok(Opened { resp, host, format, icy, first: audio, title, icy_name, received });
            }
            if audio.len() >= SNIFF_MAX {
                return Err(not_audio("not_audio", &audio));
            }
            match resp.chunk().await {
                Ok(Some(b)) => {
                    received += b.len() as u64;
                    if let Some(t) = icy.feed(&b, &mut audio) {
                        title = Some(t);
                    }
                }
                Ok(None) => return Err(not_audio("not_audio", &audio)),
                Err(e) => return Err(stream_err(e, &host)),
            }
        }
    }

    /// Looks the station up, connects, checks the sound and starts the pump.
    async fn radio_start(&self, session: &Arc<Session>, uuid: &str) -> Result<Value> {
        let station = self.radio_lookup(uuid).await?;
        let opened = match tokio::time::timeout(FIRST_AUDIO_TIMEOUT, self.radio_connect(&station)).await {
            Ok(r) => r?,
            Err(_) => {
                let host = station.url.host_str().unwrap_or("").to_string();
                return Err(staged(
                    CoreError::timeout(format!("{} does not answer within {} s", station.name, FIRST_AUDIO_TIMEOUT.as_secs())),
                    "stream",
                    json!({ "reason": "timeout", "host": host }),
                ));
            }
        };
        let Opened { resp, host, format, icy, first, title, icy_name, received } = opened;
        {
            let mut s = session.shared.lock();
            s.buf.extend_from_slice(&first);
            s.total = received;
            s.last_data = Instant::now();
            s.last_read = Instant::now();
            if let Some(t) = title.filter(|t| !t.is_empty()) {
                s.title = Some(t);
                s.title_seq = 1;
            }
        }
        self.inner.logs.log("info", "radio", &format!("{} ({}) plays from {host} as {}", station.name, station.uuid, format.name()));
        self.radio_pump(session.clone(), resp, icy, host.clone());
        self.radio_count_click(&station.uuid);
        Ok(json!({
            "session": session.id,
            "uuid": station.uuid,
            "name": station.name,
            "homepage": station.homepage,
            "codec": station.codec,
            "bitrate": station.bitrate,
            "countryCode": station.country_code,
            "format": format.name(),
            "mime": format.mime(),
            "streamHost": host,
            "icyName": icy_name,
            "limits": { "maxRuntimeSec": MAX_RUNTIME.as_secs(), "bytesPerSec": RATE_BYTES_PER_SEC, "idleSec": IDLE_TIMEOUT.as_secs() },
        }))
    }

    /// Radio Browser asks for one `/json/url/<uuid>` per station a user starts (counts popularity). Errors do not matter.
    fn radio_count_click(&self, uuid: &str) {
        let core = self.clone();
        let uuid = uuid.to_string();
        tokio::spawn(async move {
            if let Some(base) = core.radio_bases().await.into_iter().next() {
                let _ = core.net_fetch(directory_request(format!("{base}/json/url/{uuid}"), 0)).await;
            }
        });
    }

    fn radio_pump(&self, session: Arc<Session>, mut resp: reqwest::Response, mut icy: Icy, host: String) {
        let core = self.clone();
        tokio::spawn(async move {
            let started = Instant::now();
            let why = pump(&session, &mut resp, &mut icy, &host, started).await;
            session.end(why);
            let why = session.ended().unwrap_or_else(|| cancelled("closed", "closed"));
            let total = session.shared.lock().total;
            let level = if matches!(why.code.as_str(), "cancelled" | "ended" | "time_limit") { "info" } else { "warn" };
            core.inner.logs.log(level, "radio", &format!("stream from {host} ended after {} s, {} KiB: {}", started.elapsed().as_secs(), total / 1024, why.message));
            // nobody will read the rest after a cancel; otherwise the reader removes the session once it got the end,
            // or it goes after the idle time when nobody asks any more
            if why.code != "cancelled" {
                tokio::time::sleep(IDLE_TIMEOUT).await;
            }
            core.inner.radio.forget(&session);
        });
    }

    /// Plays a station of the directory: one at a time, every other stream ends (`cancelled`, reason `replaced`).
    pub async fn radio_open(&self, uuid: &str) -> Result<Value> {
        let uuid = normalize_uuid(uuid)?;
        let session = Arc::new(Session::new());
        let replaced: Vec<Arc<Session>> = {
            let mut m = self.inner.radio.sessions.lock();
            let old = m.drain().map(|(_, s)| s).collect();
            m.insert(session.id.clone(), session.clone());
            old
        };
        for s in replaced {
            s.end(cancelled("replaced", "another station was started"));
        }
        let res = tokio::select! {
            biased;
            _ = session.cancel.cancelled() => Err(session.ended().unwrap_or_else(|| cancelled("closed", "closed"))),
            r = self.radio_start(&session, &uuid) => r,
        };
        if let Err(e) = &res {
            session.end(e.clone());
            self.inner.radio.forget(&session);
        }
        res
    }

    /// Audio of a session as base64. Waits up to `wait` until at least `min_bytes` are there or the stream ended.
    pub async fn radio_read(&self, id: &str, min_bytes: usize, max_bytes: usize, wait: Duration) -> Result<Value> {
        let radio = &self.inner.radio;
        let session = radio
            .session(id)
            .ok_or_else(|| CoreError::not_found("radio session is unknown or has ended").with_detail(json!({ "stage": "stream", "reason": "session" })))?;
        session.shared.lock().last_read = Instant::now();
        let min_bytes = min_bytes.clamp(1, max_bytes);
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            {
                let s = session.shared.lock();
                if s.buf.len() >= min_bytes || s.ended.is_some() {
                    break;
                }
            }
            if tokio::time::timeout_at(deadline, session.data.notified()).await.is_err() {
                break;
            }
        }
        let (data, title, title_seq, ended, total, left) = {
            let mut s = session.shared.lock();
            s.last_read = Instant::now();
            let n = s.buf.len().min(max_bytes);
            let data = s.buf.split_to(n);
            let ended = if s.buf.is_empty() { s.ended.clone() } else { None };
            (data, s.title.clone(), s.title_seq, ended, s.total, s.buf.len())
        };
        session.space.notify_one();
        if ended.is_some() {
            radio.forget(&session);
        }
        Ok(json!({
            "dataBase64": b64_encode(&data),
            "bytes": data.len(),
            "title": title,
            "titleSeq": title_seq,
            "ended": ended,
            "totalBytes": total,
            "bufferedBytes": left,
        }))
    }

    /// Ends a session. `false`: there was none (already ended or never opened).
    pub fn radio_close(&self, id: &str) -> bool {
        let s = self.inner.radio.sessions.lock().remove(id);
        match s {
            Some(s) => {
                s.end(cancelled("closed", "closed by the app"));
                true
            }
            None => false,
        }
    }

    /// Arguments of `radio.read` with their limits.
    pub fn radio_read_limits(min_bytes: Option<usize>, max_bytes: Option<usize>, wait_ms: Option<u64>) -> (usize, usize, Duration) {
        let max = max_bytes.unwrap_or(READ_DEFAULT).clamp(1, READ_MAX);
        (min_bytes.unwrap_or(1), max, Duration::from_millis(wait_ms.unwrap_or(1_000).min(WAIT_MAX_MS)))
    }
}

/// Reads the station into the session until it ends; returns why.
async fn pump(session: &Session, resp: &mut reqwest::Response, icy: &mut Icy, host: &str, started: Instant) -> CoreError {
    loop {
        let (full, total) = {
            let s = session.shared.lock();
            if s.ended.is_some() {
                return s.ended.clone().unwrap_or_else(|| cancelled("closed", "closed"));
            }
            if s.last_read.elapsed() > IDLE_TIMEOUT {
                return cancelled("idle", "nobody listened for 30 s");
            }
            if started.elapsed() > MAX_RUNTIME {
                return CoreError::new("time_limit", format!("stopped after {} hours", MAX_RUNTIME.as_secs() / 3600))
                    .with_detail(json!({ "stage": "stream", "reason": "time_limit" }));
            }
            if s.last_data.elapsed() > STALL_TIMEOUT {
                return staged(CoreError::timeout(format!("{host} stopped sending")), "stream", json!({ "reason": "stalled", "host": host }));
            }
            (s.buf.len() >= BUFFER_MAX, s.total)
        };
        if full {
            tokio::select! {
                _ = session.cancel.cancelled() => {}
                _ = session.space.notified() => {}
                _ = tokio::time::sleep(TICK) => {}
            }
            // while the UI does not take the sound, the station is not the one that stalls
            session.shared.lock().last_data = Instant::now();
            continue;
        }
        if let Some(wait) = rate_wait(total, started.elapsed()) {
            tokio::select! {
                _ = session.cancel.cancelled() => {}
                _ = tokio::time::sleep(wait.min(TICK)) => {}
            }
            continue;
        }
        tokio::select! {
            biased;
            _ = session.cancel.cancelled() => {}
            _ = tokio::time::sleep(TICK) => {}
            chunk = resp.chunk() => match chunk {
                Ok(Some(bytes)) => {
                    let mut audio = Vec::with_capacity(bytes.len());
                    let title = icy.feed(&bytes, &mut audio);
                    {
                        let mut s = session.shared.lock();
                        s.total += bytes.len() as u64;
                        s.last_data = Instant::now();
                        s.buf.extend_from_slice(&audio);
                        if let Some(t) = title {
                            let t = Some(t).filter(|t| !t.is_empty());
                            if t != s.title {
                                s.title = t;
                                s.title_seq += 1;
                            }
                        }
                    }
                    session.data.notify_one();
                }
                Ok(None) => {
                    return CoreError::new("ended", format!("{host} ended the stream")).with_detail(json!({ "stage": "stream", "reason": "ended", "host": host }));
                }
                Err(e) => return stream_err(e, host),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mp3_frame() -> Vec<u8> {
        // MPEG-1 layer III, 128 kbit/s, 44.1 kHz, no padding: 417 bytes
        let mut f = vec![0u8; 417];
        f[..4].copy_from_slice(&[0xFF, 0xFB, 0x90, 0x64]);
        f
    }

    fn adts_frame(len: usize) -> Vec<u8> {
        let mut f = vec![0u8; len];
        f[0] = 0xFF;
        f[1] = 0xF1;
        f[2] = 0x4C; // AAC LC, 48 kHz
        f[3] = 0x80 | ((len >> 11) as u8 & 0x03);
        f[4] = (len >> 3) as u8;
        f[5] = ((len as u8 & 0x07) << 5) | 0x1F;
        f[6] = 0xFC;
        f
    }

    #[test]
    fn frames_are_recognised() {
        assert_eq!(mpeg_frame_len(&mp3_frame()), Some(417));
        assert_eq!(adts_frame_len(&adts_frame(372)), Some(372));
        // the first bytes of Deutschlandfunk (MP3 and AAC) on 18.12.2026
        assert!(mpeg_frame_len(&[0xFF, 0xFB, 0x94, 0x64]).is_some());
        assert!(adts_frame_len(&[0xFF, 0xF1, 0x4C, 0x80, 0x3E, 0xE1, 0x8C]).is_some());
        assert_eq!(mpeg_frame_len(b"<htm"), None);
        assert_eq!(mpeg_frame_len(&[0xFF, 0xFB, 0xF0, 0x64]), None, "bitrate index 15");
    }

    #[test]
    fn sniff_needs_two_frames_and_skips_junk() {
        let mut mp3 = vec![0x00, 0x11, 0xFF, 0x00];
        mp3.extend(mp3_frame());
        mp3.extend(mp3_frame());
        assert_eq!(sniff(&mp3), Some((Format::Mp3, 4)));
        let mut aac = adts_frame(300);
        aac.extend(adts_frame(310));
        assert_eq!(sniff(&aac), Some((Format::Aac, 0)));
        assert_eq!(sniff(&mp3_frame()), None, "one frame is no proof yet");
        assert_eq!(sniff(b"<!DOCTYPE html><html><head><title>Not Found</title></head></html>"), None);
        assert_eq!(sniff("{\"error\":\"x\"}".repeat(100).as_bytes()), None);
        let mut id3 = b"ID3\x04\x00\x00\x00\x00\x00\x05abcde".to_vec();
        id3.extend(mp3_frame());
        id3.extend(mp3_frame());
        assert_eq!(sniff(&id3), Some((Format::Mp3, 15)));
    }

    #[test]
    fn icy_metadata_is_removed_and_read() {
        let meta = b"StreamTitle='Nachrichten';StreamUrl='';";
        let blocks = meta.len().div_ceil(16);
        let mut stream = vec![1u8; 8];
        stream.push(blocks as u8);
        stream.extend(meta);
        stream.extend(vec![0u8; blocks * 16 - meta.len()]);
        stream.extend(vec![2u8; 8]);
        stream.push(0);
        stream.extend(vec![3u8; 4]);
        // in pieces of every size
        for piece in [1, 3, 7, 64] {
            let mut icy = Icy::new(8);
            let mut audio = vec![];
            let mut titles = vec![];
            for c in stream.chunks(piece) {
                if let Some(t) = icy.feed(c, &mut audio) {
                    titles.push(t);
                }
            }
            assert_eq!(audio, [vec![1u8; 8], vec![2u8; 8], vec![3u8; 4]].concat(), "piece {piece}");
            assert_eq!(titles, ["Nachrichten"]);
        }
        let mut plain = Icy::new(0);
        let mut audio = vec![];
        assert_eq!(plain.feed(b"abc", &mut audio), None);
        assert_eq!(audio, b"abc");
    }

    #[test]
    fn titles_are_cleaned() {
        assert_eq!(stream_title(b"StreamTitle='Rock \x0a am\x00 Ring';\x00\x00").as_deref(), Some("Rock am Ring"));
        assert_eq!(stream_title(b"StreamTitle='Don't Stop';StreamUrl='x';").as_deref(), Some("Don't Stop"));
        assert_eq!(stream_title(b"StreamTitle='M\xfcller';").as_deref(), Some("Müller"), "Windows-1252");
        assert_eq!(stream_title(b"StreamTitle='';").as_deref(), Some(""));
        assert_eq!(stream_title(b"StreamUrl='x';"), None);
    }

    #[test]
    fn bandwidth_is_limited_after_the_start() {
        assert_eq!(rate_wait(BURST_BYTES, Duration::ZERO), None);
        assert_eq!(rate_wait(BURST_BYTES + RATE_BYTES_PER_SEC, Duration::from_secs(1)), None);
        let w = rate_wait(BURST_BYTES + 2 * RATE_BYTES_PER_SEC, Duration::from_secs(1)).unwrap();
        assert!((w.as_secs_f64() - 1.0).abs() < 0.01, "{w:?}");
        // a 320 kbit/s station (40 KB/s) is never slowed down
        assert_eq!(rate_wait(40_000 * 3600, Duration::from_secs(3600)), None);
    }

    #[test]
    fn stream_addresses() {
        let ok = |u: &str, private: bool| check_stream_url(&url::Url::parse(u).unwrap(), private).map_err(|e| e.detail.unwrap()["reason"].as_str().unwrap().to_string());
        assert_eq!(ok("https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3", false), Ok(()));
        assert_eq!(ok("https://radio.example:8443/live", false), Ok(()));
        assert_eq!(ok("http://st01.example/stream.mp3", false), Err("insecure".into()));
        assert_eq!(ok("https://user:pw@radio.example/x", false), Err("credentials".into()));
        for private in ["https://127.0.0.1/x", "https://10.0.0.5/x", "https://[::1]/x", "https://169.254.169.254/x", "https://localhost/x", "https://a.localhost/x"] {
            assert_eq!(ok(private, false), Err("private".into()), "{private}");
        }
        assert_eq!(ok("http://127.0.0.1:9/x", true), Ok(()), "test cores reach their mock");
        assert_eq!(ok("http://radio.example/x", true), Err("insecure".into()), "http only to a loopback literal");
    }

    #[test]
    fn directory_rows() {
        let uuid = "1c3e8be2-5b14-4933-bad3-87cbc227cba4";
        let row = json!({ "stationuuid": uuid, "name": " Deutschlandfunk | DLF\n| MP3 128k ", "url": "http://x.example/a.m3u",
            "url_resolved": "https://st01.sslstream.dlf.de/dlf/01/128/mp3/stream.mp3?aggregator=web", "homepage": "https://www.deutschlandfunk.de/",
            "codec": "MP3", "bitrate": 128, "hls": 0, "lastcheckok": 1, "countrycode": "DE" });
        let s = station_from_directory(&json!([row]), uuid, false).unwrap();
        assert_eq!(s.name, "Deutschlandfunk | DLF | MP3 128k");
        assert_eq!(s.url.host_str(), Some("st01.sslstream.dlf.de"), "url_resolved before url");
        assert_eq!((s.codec.as_str(), s.bitrate, s.country_code.as_deref()), ("MP3", Some(128), Some("DE")));
        let reason = |patch: Value| {
            let mut r = row.clone();
            for (k, v) in patch.as_object().unwrap() {
                r[k] = v.clone();
            }
            let e = station_from_directory(&json!([r]), uuid, false).unwrap_err();
            (e.code.clone(), e.detail.unwrap()["reason"].as_str().unwrap_or("").to_string())
        };
        assert_eq!(reason(json!({ "hls": 1 })), ("unsupported".into(), "hls".into()));
        assert_eq!(reason(json!({ "codec": "OGG" })), ("unsupported".into(), "codec".into()));
        assert_eq!(reason(json!({ "lastcheckok": 0 })), ("unsupported".into(), "broken".into()));
        assert_eq!(reason(json!({ "url_resolved": "http://plain.example/live" })), ("unsupported".into(), "insecure".into()));
        assert_eq!(reason(json!({ "url_resolved": "https://192.168.1.2/live" })), ("forbidden_host".into(), "private".into()));
        let e = station_from_directory(&json!([]), uuid, false).unwrap_err();
        assert_eq!((e.code.as_str(), e.detail.unwrap()["stage"].as_str()), ("not_found", Some("directory")));
        assert!(normalize_uuid(" 1C3E8BE2-5B14-4933-BAD3-87CBC227CBA4 ").is_ok());
        assert!(normalize_uuid("https://evil.example/").is_err());
    }

    #[test]
    fn server_names_stay_in_the_directory_domain() {
        let body = json!([{ "ip": "91.98.4.78", "name": "de1.api.radio-browser.info" }, { "name": "DE1.api.radio-browser.info." },
            { "name": "evil.example" }, { "name": "x.api.radio-browser.info.evil.example" }, { "name": "fi1.api.radio-browser.info" }, { "ip": "1.2.3.4" }]);
        assert_eq!(mirrors_from_servers(&body), ["de1.api.radio-browser.info", "fi1.api.radio-browser.info"]);
        assert!(mirrors_from_servers(&json!({ "a": 1 })).is_empty());
    }

    #[test]
    fn content_types() {
        assert_eq!(check_media_type("audio/mpeg"), Ok(()));
        assert_eq!(check_media_type("audio/aacp"), Ok(()));
        assert_eq!(check_media_type("application/octet-stream"), Ok(()));
        assert_eq!(check_media_type(""), Ok(()));
        assert_eq!(check_media_type("audio/x-mpegurl"), Err("playlist"));
        assert_eq!(check_media_type("application/ogg"), Err("codec"));
        assert_eq!(check_media_type("text/html"), Err("not_audio"));
    }
}
