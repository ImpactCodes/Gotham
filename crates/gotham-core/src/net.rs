//! Outbound HTTP for the whole app: host allowlist, SSRF guard (custom resolver, no rebinding gap),
//! manual redirects with allowlist/secret re-checks, per-host pacing and concurrency, retries,
//! response cache, secret substitution and per-source booking.

use crate::error::{CoreError, Result};
use crate::util::{b64_encode, now_ms, sha256_hex};
use crate::Inner;
use parking_lot::Mutex;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;

pub const USER_AGENT: &str = "GothamWorkspace/1.0 (private desktop client)";
/// Connection setup including TLS. The TLS handshake of api.gdeltproject.org took 10.2 s on 18.12.2026 (LIVE); the
/// request timeout (`timeoutMs`) still limits the whole request.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_REDIRECTS: usize = 5;
const PER_HOST_PARALLEL: usize = 4;
const DEFAULT_MAX_BYTES: u64 = 40 * 1024 * 1024;
pub const SETTING_HOSTS: &str = "net.allowed_hosts";
pub const SETTING_CUSTOM_SECRET_HOSTS: &str = "secrets.custom_hosts";

// ───────────────────────────── request / response types ─────────────────────────────

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NetRequest {
    pub url: String,
    pub method: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub body: Option<String>,
    pub response_type: Option<String>,
    pub timeout_ms: Option<u64>,
    pub retries: Option<u32>,
    pub cache_ttl_sec: Option<i64>,
    pub stale_if_error: Option<bool>,
    pub max_bytes: Option<u64>,
    pub source_id: Option<String>,
    /// What the caller expects: json | xml | csv | text | bytes | image. With it an HTML or empty answer, or one
    /// that cannot be of the expected kind, is an error instead of content (see `check_answer`). Block pages are
    /// refused whatever is expected.
    pub expect: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetResponse {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Value,
    pub from_cache: bool,
    pub stale: bool,
    pub fetched_at: i64,
    pub duration_ms: i64,
    /// Address that answered, after redirects, without fragment and with secrets masked.
    pub final_url: String,
    pub redirected: bool,
    /// Set together with `stale`: why the fresh request failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stale_reason: Option<StaleReason>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StaleReason {
    /// Error code of the failed request: http_status, rate_limited, timeout, network, blocked, invalid
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub message: String,
}

/// Events emitted by [`crate::Core::stream_http`].
#[derive(Debug, Clone)]
pub enum StreamEvent {
    Head { status: u16, headers: BTreeMap<String, String> },
    Chunk(bytes::Bytes),
    End,
}

// ───────────────────────────── allowlist ─────────────────────────────

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRule {
    pub host: String,
    #[serde(default)]
    pub min_interval_ms: u64,
    #[serde(default)]
    pub reason: Option<String>,
    /// Only addresses below one of these paths are allowed (one string or a list). For hosts that serve
    /// many customers under one name, such as path-style S3 buckets: the host alone would open all of them.
    /// Empty: the whole host.
    #[serde(default, deserialize_with = "one_or_many", skip_serializing_if = "Vec::is_empty")]
    pub path_prefix: Vec<String>,
    /// Talk HTTP/1.1 only. For servers that negotiate HTTP/2 and then abort every stream (FRED, LIVE 18.12.2026).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub http1_only: bool,
    #[serde(default, skip_deserializing)]
    pub builtin: bool,
}

pub fn one_or_many<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Prefixes {
        One(String),
        Many(Vec<String>),
    }
    Ok(match Option::<Prefixes>::deserialize(d)? {
        None => vec![],
        Some(Prefixes::One(p)) => vec![p],
        Some(Prefixes::Many(v)) => v,
    })
}

impl HostRule {
    /// Is this path of the host allowed? `path` is the path of a parsed URL: dot segments are already
    /// resolved there ("/a/../b" and "/a/%2e%2e/b" are "/b"), an encoded slash stays encoded and does not match.
    /// A prefix ending in "/" covers everything below it, one without names a whole segment
    /// ("/bucket" allows "/bucket" and "/bucket/x", not "/bucket-2"). Anything else in the list matches nothing.
    /// Below a path limit an encoded slash, backslash, dot or percent sign is refused (review 9): a server that decodes
    /// before it normalises would turn "/bucket/..%2F..%2Fx" into "/x", which this check never saw.
    pub fn allows_path(&self, path: &str) -> bool {
        if self.path_prefix.is_empty() {
            return true;
        }
        let lower = path.to_ascii_lowercase();
        if ["%2f", "%5c", "%2e", "%25"].iter().any(|x| lower.contains(x)) {
            return false;
        }
        self.path_prefix.iter().any(|p| {
            p.starts_with('/') && path.starts_with(p.as_str()) && (p.ends_with('/') || path.len() == p.len() || path.as_bytes()[p.len()] == b'/')
        })
    }
}

/// A path limit as `hosts.json` and `net.allow_host` accept it: "/" and at least one whole segment of unreserved
/// characters, no dot segments, no empty segments, no escapes ("/bucket-a/", "/Published/").
pub fn valid_path_prefix(p: &str) -> bool {
    let Some(rest) = p.strip_prefix('/') else { return false };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    !rest.is_empty()
        && rest.split('/').all(|seg| {
            !seg.is_empty() && seg != "." && seg != ".." && seg.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '~' | '-'))
        })
}

/// A host the user names (own feed, own stream, host of a custom secret): normalised, exact (no wildcard, review 10:
/// without the public suffix list "*.co.uk" or "*.github.io" would open whole registries), and no private, local or
/// reserved address unless the core runs for tests.
pub fn normalize_user_host(input: &str, allow_private: bool) -> Result<String> {
    let h = normalize_host_input(input)?;
    if h.starts_with("*.") {
        return Err(CoreError::invalid(format!("{h}: wildcards are not allowed for hosts you add; name each host")));
    }
    if !allow_private {
        if h.parse::<IpAddr>().is_ok_and(is_forbidden_ip) {
            return Err(CoreError::invalid(format!("{h} is a private, local or reserved address")));
        }
        if h == "localhost" || h.ends_with(".localhost") {
            return Err(CoreError::invalid("localhost is not reachable through net.fetch"));
        }
    }
    Ok(h)
}

pub static BUILTIN_HOSTS: LazyLock<Vec<HostRule>> = LazyLock::new(|| {
    let mut v: Vec<HostRule> = serde_json::from_str(include_str!("../hosts.json")).expect("hosts.json is valid");
    for r in &mut v {
        r.host = r.host.trim().to_ascii_lowercase();
        r.builtin = true;
    }
    v
});

pub fn rule_matches(rule: &str, host: &str) -> bool {
    match rule.strip_prefix("*.") {
        Some(base) => host.len() > base.len() + 1 && host.ends_with(base) && host.as_bytes()[host.len() - base.len() - 1] == b'.',
        None => rule == host,
    }
}

/// Most specific matching rule (exact host beats wildcard, longer wildcard beats shorter).
pub fn find_rule<'a>(rules: &'a [HostRule], host: &str) -> Option<&'a HostRule> {
    rules
        .iter()
        .filter(|r| rule_matches(&r.host, host))
        .max_by_key(|r| if r.host.starts_with("*.") { r.host.len() } else { usize::MAX })
}

/// Normalise a user supplied host ("https://Example.org/x" → "example.org", "*.example.org" kept).
pub fn normalize_host_input(input: &str) -> Result<String> {
    let mut h = input.trim().to_ascii_lowercase();
    if let Some(i) = h.find("://") {
        h = h[i + 3..].to_string();
    }
    if let Some(i) = h.find(['/', '?', '#']) {
        h.truncate(i);
    }
    if let Some(i) = h.rfind('@') {
        h = h[i + 1..].to_string();
    }
    // strip port (not for bracketed IPv6)
    if !h.starts_with('[')
        && let Some(i) = h.rfind(':')
            && h[i + 1..].chars().all(|c| c.is_ascii_digit()) && h[..i].matches(':').count() == 0 {
                h.truncate(i);
            }
    let h = h.trim_end_matches('.').to_string();
    let (wild, base) = match h.strip_prefix("*.") {
        Some(b) => (true, b.to_string()),
        None => (false, h.clone()),
    };
    if base.is_empty() || base.len() > 253 {
        return Err(CoreError::invalid("empty or too long host"));
    }
    let base_trim = base.trim_start_matches('[').trim_end_matches(']');
    if base_trim.parse::<IpAddr>().is_ok() {
        if wild {
            return Err(CoreError::invalid("wildcards are not allowed for IP addresses"));
        }
        return Ok(base_trim.to_string());
    }
    let labels: Vec<&str> = base.split('.').collect();
    let valid = labels.iter().all(|l| {
        !l.is_empty() && l.len() <= 63 && !l.starts_with('-') && !l.ends_with('-') && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    });
    if !valid {
        return Err(CoreError::invalid(format!("invalid host name: {input}")));
    }
    if wild && labels.len() < 2 {
        return Err(CoreError::invalid("wildcard must cover a registrable domain (e.g. *.example.org)"));
    }
    if labels.len() < 2 && !wild && base != "localhost" {
        return Err(CoreError::invalid("host must be a fully qualified domain name"));
    }
    Ok(if wild { format!("*.{base}") } else { base })
}

// ───────────────────────────── SSRF guard ─────────────────────────────

fn v4_forbidden(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || o[0] == 0
        || (o[0] == 100 && (o[1] & 0xC0) == 64) // 100.64.0.0/10 CGNAT
        || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24 IETF
        || (o[0] == 198 && (o[1] & 0xFE) == 18) // 198.18.0.0/15 benchmarking
        || o[0] >= 240 // reserved + broadcast
}

/// True for loopback, private, link-local, CGNAT, multicast and other non-public addresses.
pub fn is_forbidden_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4_forbidden(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4_forbidden(v4);
            }
            let s = v6.segments();
            v6.is_unspecified()
                || v6.is_loopback()
                || v6.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // unique local fc00::/7
                || (s[0] & 0xffc0) == 0xfe80 // link-local
                || (s[0] & 0xffc0) == 0xfec0 // site-local (deprecated)
                || (s[0] == 0x2001 && s[1] == 0x0db8) // documentation
                || (s[0] == 0x2001 && s[1] == 0) // Teredo
                || (s[0] == 0x0064 && s[1] == 0xff9b && v4_forbidden(Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8))) // NAT64
                || (s[0] == 0x2002 && v4_forbidden(Ipv4Addr::new((s[1] >> 8) as u8, s[1] as u8, (s[2] >> 8) as u8, s[2] as u8))) // 6to4
                || (s[0..6].iter().all(|x| *x == 0) && !v6.is_loopback() && !v6.is_unspecified()) // IPv4-compatible ::a.b.c.d
                || (s[0] == 0x0100 && s[1..4].iter().all(|x| *x == 0)) // discard-only 100::/64
        }
    }
}

#[derive(Debug)]
pub struct SsrfBlocked(pub String);
impl std::fmt::Display for SsrfBlocked {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for SsrfBlocked {}

/// Resolve a host name and keep only public addresses (error when none remain).
pub async fn guarded_lookup(host: &str, allow_private: bool) -> std::result::Result<Vec<SocketAddr>, Box<dyn std::error::Error + Send + Sync>> {
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, 0)).await?.collect();
    let ok: Vec<SocketAddr> = addrs.into_iter().filter(|a| allow_private || !is_forbidden_ip(a.ip())).collect();
    if ok.is_empty() {
        return Err(Box::new(SsrfBlocked(format!("{host} resolves only to private, local or reserved addresses"))));
    }
    Ok(ok)
}

/// DNS resolver that drops non-public addresses; the connection only ever uses what it returns.
struct GuardedResolver {
    allow_private: bool,
}

impl reqwest::dns::Resolve for GuardedResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        let allow = self.allow_private;
        Box::pin(async move {
            let ok = guarded_lookup(&host, allow).await?;
            Ok(Box::new(ok.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

// ───────────────────────────── per-host gate ─────────────────────────────

struct HostGate {
    sem: Arc<Semaphore>,
    next: Mutex<Instant>,
}

pub struct Net {
    client: reqwest::Client,
    /// The same, but HTTP/1.1 only (rules with `http1Only`).
    client_h1: reqwest::Client,
    gates: Mutex<HashMap<String, Arc<HostGate>>>,
    pub allow_private: bool,
}

/// An access token fetched by the core (review 6).
#[derive(Clone)]
pub struct Token {
    pub value: String,
    pub until: Instant,
}

/// A token is renewed this long before it expires, so that it does not run out on the way.
const TOKEN_MARGIN: Duration = Duration::from_secs(60);

impl Net {
    pub fn new(allow_private: bool) -> Result<Net> {
        // ring keeps the build free of CMake/NASM requirements; TLS 1.2/1.3 with classic key exchange.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let build = |http1_only: bool| {
            let b = reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .gzip(true)
                .brotli(true)
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(CONNECT_TIMEOUT)
                .pool_idle_timeout(Duration::from_secs(60))
                // No proxy from the environment or the system (review 8): a proxy resolves names itself, and the
                // guard against private addresses (`GuardedResolver`) would never see them.
                .no_proxy()
                .dns_resolver(GuardedResolver { allow_private });
            let b = if http1_only { b.http1_only() } else { b };
            b.build().map_err(|e| CoreError::internal(format!("http client: {e}")))
        };
        Ok(Net { client: build(false)?, client_h1: build(true)?, gates: Mutex::new(HashMap::new()), allow_private })
    }

    fn client(&self, http1_only: bool) -> &reqwest::Client {
        if http1_only { &self.client_h1 } else { &self.client }
    }

    async fn acquire(&self, host: &str, min_interval_ms: u64) -> OwnedSemaphorePermit {
        let gate = {
            let mut g = self.gates.lock();
            g.entry(host.to_string())
                .or_insert_with(|| Arc::new(HostGate { sem: Arc::new(Semaphore::new(PER_HOST_PARALLEL)), next: Mutex::new(Instant::now()) }))
                .clone()
        };
        let permit = gate.sem.clone().acquire_owned().await.expect("semaphore closed");
        if min_interval_ms > 0 {
            let wait = {
                let mut next = gate.next.lock();
                let now = Instant::now();
                let start = (*next).max(now);
                *next = start + Duration::from_millis(min_interval_ms);
                start - now
            };
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
        }
        permit
    }
}

// ───────────────────────────── secrets in requests ─────────────────────────────

static SECRET_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{secret:([A-Za-z0-9_]+)\}\}").unwrap());

/// Where a secret is inserted; decides how its value has to be written there.
#[derive(Clone, Copy, PartialEq)]
enum Place {
    /// Query string or `application/x-www-form-urlencoded` body: percent-encoded, so "&", "=", "+" and "%"
    /// in a key stay part of the value.
    Form,
    /// JSON body: escaped like the inside of a JSON string.
    Json,
    /// Headers and bodies of any other type: unchanged.
    Plain,
}

fn body_place(headers: &BTreeMap<String, String>) -> Place {
    let content_type = headers.iter().find(|(k, _)| k.trim().eq_ignore_ascii_case("content-type")).map(|(_, v)| v.trim().to_ascii_lowercase());
    let media = content_type.as_deref().and_then(|v| v.split(';').next()).map(str::trim).unwrap_or("");
    if media == "application/x-www-form-urlencoded" {
        Place::Form
    } else if media == "application/json" || media.ends_with("+json") {
        Place::Json
    } else {
        Place::Plain
    }
}

struct Prepared {
    url: url::Url,
    /// URL with placeholders (never contains secret values) for logs, cache and errors.
    display_url: String,
    /// The same without fragment: what `finalUrl` reports when nothing redirected.
    display_target: String,
    method: reqwest::Method,
    headers: HeaderMap,
    body: Option<String>,
    secret_names: Vec<String>,
    secrets_in_body: bool,
    cache_key: String,
}

fn redact_url_for_log(u: &str) -> String {
    crate::logs::redact_patterns(u)
}

fn host_of(u: &url::Url) -> Result<String> {
    let h = u.host_str().ok_or_else(|| CoreError::invalid("URL has no host"))?;
    Ok(h.trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase())
}

/// Host, pacing and protocol of an allowed address.
struct Allowed {
    host: String,
    min_interval_ms: u64,
    http1_only: bool,
}

/// May a secret travel to this address? Only over https (review 1). The single exception is the local test server of
/// a core opened with `allow_private_network` (tests only): an IP literal of the loopback interface never leaves the machine.
fn secure_for_secrets(u: &url::Url, allow_private: bool) -> bool {
    u.scheme() == "https"
        || (allow_private
            && match u.host() {
                Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
                Some(url::Host::Ipv6(ip)) => ip.is_loopback(),
                _ => false,
            })
}

/// Headers that carry credentials. They do not follow a redirect to another host or from https to http.
fn is_credential_header(name: &HeaderName, value: &HeaderValue) -> bool {
    value.is_sensitive() || matches!(name.as_str(), "authorization" | "cookie" | "x-api-key" | "proxy-authorization")
}

/// Before the next hop of a redirect: drop credentials when the host changes or https falls back to http.
fn strip_credentials_for_hop(headers: &mut HeaderMap, from: &url::Url, to: &url::Url) {
    let other_host = host_of(from).ok() != host_of(to).ok();
    let downgrade = from.scheme() == "https" && to.scheme() != "https";
    if other_host || downgrade {
        let drop: Vec<HeaderName> = headers.iter().filter(|(k, v)| is_credential_header(k, v)).map(|(k, _)| k.clone()).collect();
        for k in drop {
            headers.remove(k);
        }
    }
}

/// Placeholders `{{secret:name}}` in a request (query, headers, body), names in lower case.
fn placeholder_names(req: &NetRequest) -> Vec<String> {
    let url = req.url.replace("%7B%7Bsecret:", "{{secret:").replace("%7D%7D", "}}");
    let mut texts: Vec<&str> = vec![url.as_str()];
    texts.extend(req.headers.values().map(String::as_str));
    if let Some(b) = &req.body {
        texts.push(b);
    }
    let mut out: Vec<String> = vec![];
    for t in texts {
        for cap in SECRET_RE.captures_iter(t) {
            let n = cap[1].to_ascii_lowercase();
            if !out.contains(&n) {
                out.push(n);
            }
        }
    }
    out
}

impl Inner {
    /// Built-in rules plus those the user added. User rules are checked again on every read (review 2): what an
    /// older version or a changed database holds counts only if `net.allow_host` would accept it today.
    pub fn host_rules(&self) -> Result<Vec<HostRule>> {
        let mut rules = BUILTIN_HOSTS.clone();
        if let Some(Value::Array(user)) = self.setting(SETTING_HOSTS)? {
            for u in user {
                let Ok(mut r) = serde_json::from_value::<HostRule>(u) else { continue };
                let Ok(host) = normalize_user_host(&r.host, self.net.allow_private) else { continue };
                if !r.path_prefix.iter().all(|p| valid_path_prefix(p)) {
                    continue;
                }
                r.host = host;
                r.builtin = false;
                r.http1_only = false;
                if !rules.iter().any(|b| b.host == r.host) {
                    rules.push(r);
                }
            }
        }
        Ok(rules)
    }

    fn check_host(&self, rules: &[HostRule], u: &url::Url) -> Result<Allowed> {
        match u.scheme() {
            "http" | "https" => {}
            s => return Err(CoreError::invalid(format!("scheme {s} is not allowed (http/https only)"))),
        }
        if !u.username().is_empty() || u.password().is_some() {
            return Err(CoreError::invalid("credentials in URLs are not allowed"));
        }
        let host = host_of(u)?;
        if let Ok(ip) = host.parse::<IpAddr>()
            && !self.net.allow_private && is_forbidden_ip(ip) {
                return Err(CoreError::forbidden_host(format!("{host} is a private, local or reserved address")));
            }
        if (host == "localhost" || host.ends_with(".localhost"))
            && !self.net.allow_private {
                return Err(CoreError::forbidden_host("localhost is not reachable through net.fetch"));
            }
        let rule = find_rule(rules, &host).ok_or_else(|| {
            CoreError::forbidden_host(format!("host {host} is not on the allowlist")).with_detail(json!({ "host": host }))
        })?;
        // called for the first address and for every redirect target: a redirect cannot leave the allowed paths
        if !rule.allows_path(u.path()) {
            return Err(CoreError::forbidden_host(format!("path {} of host {host} is not on the allowlist", u.path()))
                .with_detail(json!({ "host": host, "path": u.path(), "allowed": rule.path_prefix })));
        }
        Ok(Allowed { min_interval_ms: rule.min_interval_ms, http1_only: rule.http1_only, host })
    }

    /// Is `name` a known secret or token that may go to `host`?
    fn check_binding(&self, name: &str, host: &str) -> Result<()> {
        if self.secret_def(name).is_none() {
            return Err(CoreError::invalid(format!("unknown secret {name}")));
        }
        if !self.secret_hosts(name)?.iter().any(|h| h == host) {
            return Err(CoreError::forbidden_host(format!("secret {name} is not bound to host {host}")).with_detail(json!({ "secret": name, "host": host })));
        }
        Ok(())
    }

    /// Value of a stored secret, or of a token the core fetched before (`Core::ensure_tokens`).
    fn secret_value(&self, name: &str) -> Result<String> {
        if self.secret_def(name).is_some_and(|d| d.is_token()) {
            return self
                .tokens
                .lock()
                .get(name)
                .filter(|t| t.until > Instant::now())
                .map(|t| t.value.clone())
                .ok_or_else(|| CoreError::missing_secret(format!("access token {name} is not available")).with_detail(json!({ "secret": name })));
        }
        self.secrets
            .get(name)?
            .filter(|v| !v.is_empty())
            .ok_or_else(|| CoreError::missing_secret(format!("secret {name} is not set")).with_detail(json!({ "secret": name })))
    }

    fn substitute(&self, text: &str, host: &str, used: &mut Vec<String>, place: Place) -> Result<String> {
        if !text.contains("{{secret:") {
            return Ok(text.to_string());
        }
        let mut out = String::with_capacity(text.len());
        let mut last = 0;
        for cap in SECRET_RE.captures_iter(text) {
            let m = cap.get(0).unwrap();
            let name = cap[1].to_ascii_lowercase();
            self.check_binding(&name, host)?;
            let value = self.secret_value(&name)?;
            self.logs.register_secret(&value);
            out.push_str(&text[last..m.start()]);
            match place {
                Place::Form => out.extend(url::form_urlencoded::byte_serialize(value.as_bytes())),
                Place::Json => {
                    // the value as the inside of a JSON string
                    let quoted = serde_json::to_string(&value)?;
                    out.push_str(&quoted[1..quoted.len() - 1]);
                }
                Place::Plain => out.push_str(&value),
            }
            last = m.end();
            if !used.contains(&name) {
                used.push(name);
            }
        }
        out.push_str(&text[last..]);
        Ok(out)
    }

    fn prepare(&self, req: &NetRequest, rules: &[HostRule]) -> Result<Prepared> {
        let method = match req.method.as_deref().unwrap_or("GET").to_ascii_uppercase().as_str() {
            "GET" => reqwest::Method::GET,
            "POST" => reqwest::Method::POST,
            "HEAD" => reqwest::Method::HEAD,
            m => return Err(CoreError::invalid(format!("method {m} is not supported"))),
        };
        let template = url::Url::parse(req.url.trim()).map_err(|e| CoreError::invalid(format!("invalid URL: {e}")))?;
        let host = self.check_host(rules, &template)?.host;
        // placeholders are only accepted in query values
        let mut path_part = template.clone();
        path_part.set_query(None);
        path_part.set_fragment(None);
        if path_part.as_str().contains("%7B%7Bsecret:") || path_part.as_str().contains("{{secret:") {
            return Err(CoreError::invalid("secret placeholders are only allowed in query values, headers and body"));
        }
        if !placeholder_names(req).is_empty() && !secure_for_secrets(&template, self.net.allow_private) {
            return Err(CoreError::invalid(format!("secrets are only sent over https, not to {}", redact_url_for_log(template.as_str()))));
        }
        // A placeholder in a body is written for the body's type (form, JSON); without a type that cannot be known (review 7)
        if req.body.as_deref().is_some_and(|b| b.contains("{{secret:"))
            && !req.headers.iter().any(|(k, v)| k.trim().eq_ignore_ascii_case("content-type") && !v.trim().is_empty())
        {
            return Err(CoreError::invalid("a request body with a secret placeholder needs a Content-Type header"));
        }
        let mut used = Vec::new();
        let mut url = template.clone();
        url.set_fragment(None);
        if let Some(q) = template.query() {
            // url::Url percent-encodes `{` `}` in queries; decode only the placeholder braces.
            let raw = q.replace("%7B%7Bsecret:", "{{secret:").replace("%7D%7D", "}}");
            if raw.contains("{{secret:") {
                let q2 = self.substitute(&raw, &host, &mut used, Place::Form)?;
                url.set_query(Some(&q2));
            }
        }
        let mut headers = HeaderMap::new();
        let mut key_headers = Vec::new();
        for (k, v) in &req.headers {
            let name = HeaderName::from_bytes(k.trim().as_bytes()).map_err(|_| CoreError::invalid(format!("invalid header name {k}")))?;
            let lname = name.as_str().to_string();
            if matches!(lname.as_str(), "host" | "content-length" | "connection" | "transfer-encoding" | "upgrade" | "te") {
                continue;
            }
            let secret_header = v.contains("{{secret:");
            let val = self.substitute(v, &host, &mut used, Place::Plain)?;
            let mut hv = HeaderValue::from_str(&val).map_err(|_| CoreError::invalid(format!("invalid value for header {k}")))?;
            if secret_header || matches!(lname.as_str(), "authorization" | "cookie" | "x-api-key" | "proxy-authorization") {
                hv.set_sensitive(true);
            }
            // The value as written by the caller (placeholders, not secrets) is part of the cache key: an answer
            // for one credential is never served for another. A changed secret value empties the cache for its
            // hosts instead (`forget_cached_for_secret`), so nothing derived from the secret is stored.
            key_headers.push(format!("{lname}:{v}"));
            headers.insert(name, hv);
        }
        let mut secrets_in_body = false;
        let body = match &req.body {
            Some(b) => {
                if b.contains("{{secret:") {
                    secrets_in_body = true;
                }
                Some(self.substitute(b, &host, &mut used, body_place(&req.headers))?)
            }
            None => None,
        };
        key_headers.sort();
        let cache_key = sha256_hex(
            format!("{}\n{}\n{}\n{}", method, template.as_str(), req.body.as_deref().unwrap_or(""), key_headers.join("\n")).as_bytes(),
        );
        let display_url = redact_url_for_log(template.as_str());
        let mut target = template.clone();
        target.set_fragment(None);
        let display_target = redact_url_for_log(target.as_str());
        Ok(Prepared { url, display_url, display_target, method, headers, body, secret_names: used, secrets_in_body, cache_key })
    }

    fn secrets_allowed_for(&self, names: &[String], host: &str) -> Result<bool> {
        for n in names {
            if !self.secret_hosts(n)?.iter().any(|h| h == host) {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn map_reqwest_err(e: reqwest::Error, display_url: &str) -> CoreError {
    let mut src: Option<&(dyn std::error::Error + 'static)> = Some(&e);
    while let Some(s) = src {
        if let Some(b) = s.downcast_ref::<SsrfBlocked>() {
            return CoreError::forbidden_host(b.0.clone());
        }
        src = s.source();
    }
    let timeout = e.is_timeout();
    let connect = e.is_connect();
    let msg = clip(&e.without_url().to_string(), 300);
    let text = format!("{display_url}: {msg}");
    if timeout {
        CoreError::timeout(text)
    } else if connect {
        CoreError::network(format!("connection failed – {text}"))
    } else {
        CoreError::network(text)
    }
}

/// At most `max` characters. Cutting by bytes panics inside a multi-byte character.
fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn header_map_to_btree(h: &HeaderMap) -> BTreeMap<String, String> {
    let mut out: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in h {
        let val = String::from_utf8_lossy(v.as_bytes()).into_owned();
        out.entry(k.as_str().to_string()).and_modify(|e| {
            e.push_str(", ");
            e.push_str(&val);
        }).or_insert(val);
    }
    out
}

/// Decode a body to text using the charset header, BOM, XML prolog or HTML meta; UTF-8 otherwise.
pub fn decode_text(bytes: &[u8], content_type: Option<&str>) -> String {
    let label = content_type
        .and_then(|ct| ct.split(';').map(str::trim).find_map(|p| p.strip_prefix("charset=").or_else(|| p.strip_prefix("CHARSET="))))
        .map(|s| s.trim_matches('"').to_string())
        .or_else(|| {
            let head = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)]).to_ascii_lowercase();
            if head.trim_start_matches('\u{feff}').trim_start().starts_with("<?xml") {
                let end = head.find("?>").unwrap_or(head.len());
                let prolog = &head[..end];
                prolog.find("encoding=").map(|i| {
                    let rest = &prolog[i + 9..];
                    rest.trim_start_matches(['"', '\'']).split(['"', '\'']).next().unwrap_or("").to_string()
                })
            } else {
                head.find("charset=").map(|i| {
                    head[i + 8..].trim_start_matches(['"', '\'']).split(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_')).next().unwrap_or("").to_string()
                })
            }
        });
    let enc = label.and_then(|l| encoding_rs::Encoding::for_label(l.as_bytes())).unwrap_or(encoding_rs::UTF_8);
    let (text, _, _) = enc.decode(bytes);
    text.into_owned()
}

fn build_body(bytes: &[u8], headers: &BTreeMap<String, String>, response_type: &str) -> Result<Value> {
    let ct = headers.get("content-type").map(|s| s.as_str());
    match response_type {
        "base64" => Ok(Value::String(b64_encode(bytes))),
        "json" => {
            let text = decode_text(bytes, ct);
            if text.trim().is_empty() {
                return Ok(Value::Null); // only reached for 204 and HEAD, see `check_answer`
            }
            serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| {
                CoreError::invalid(format!("response is not valid JSON: {e}"))
                    .with_detail(json!({ "reason": "json", "excerpt": text.chars().take(300).collect::<String>() }))
            })
        }
        _ => Ok(Value::String(decode_text(bytes, ct))),
    }
}

// ───────────────────────────── answers that are not data ─────────────────────────────
// HTTP 200 can be a block page, an error page or nothing at all. The same patterns as `inspectPage` in
// src/core/source.ts. Both sides are held together by tests: tests/fixtures/pages.json is checked here
// (`pages_shared_with_the_frontend`) and in source.test.ts, which also compares the two patterns below
// with its own, character by character. Change both files together.

static HTML_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)^(?:\s|\x{feff}|<\?xml[^>]*\?>|<!--.*?-->)*<(?:!doctype\s+html|html|head|body)\b").unwrap());
/// Scripts and building blocks that only occur on verification and block pages. Cloudflare's
/// `challenge-platform` path alone is not one: its JavaScript detection loads from there on ordinary pages,
/// only the challenge itself (`orchestrate`, `chl_…`) counts.
static CHALLENGE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)cf-chl|cf_chl_opt|challenge-platform/[^"'\s<>]*(?:orchestrate|chl[_-])|enodia|bunny[-_ ]?shield|_incapsula_resource|px-captcha|geo\.captcha-delivery|within\.website/x/cmd/anubis|checking your browser|verify(?:ing)? (?:that )?you are (?:a )?human|verify(?:ing)? your browser|enable javascript and cookies to continue"#).unwrap()
});
static HEADLINE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>|<h1\b[^>]*>(.*?)</h1>").unwrap());
static TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]*>").unwrap());
/// Wordings of block pages. They also appear in articles and therefore only count in a title or headline,
/// as whole words: "Roboter-Fabrik", "DDoS-Angriff auf Behörden" or a person called Myra are news (N5).
/// Tested against one headline at a time, without markup. Word boundaries are those of ASCII, as in JavaScript.
static BLOCK_TITLE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?-u:\b)(?:just a moment|one moment, please|attention required|access (?:denied|forbidden)|zugriff verweigert|403 forbidden|(?:re|h)?captcha|(?:are you|not) a robot|robot (?:check|or human)|bot (?:check|protection|verification)|security check|sicherheits(?:ü|ue)berpr(?:ü|ue)fung|are you (?:a )?human|ddos[- ](?:protection|guard|schutz)|request (?:blocked|unsuccessful)|myra ?(?:security|cloud))(?-u:\b)|^forbidden\.?$").unwrap()
});

#[derive(Debug, PartialEq)]
pub enum Page {
    /// Verification or block page of the provider or its CDN
    Blocked,
    /// Some other HTML page
    Html,
}

/// Recognise HTML and tell block pages from other pages. `None`: not an HTML page.
pub fn inspect(bytes: &[u8], headers: &BTreeMap<String, String>) -> Option<Page> {
    if headers.get("cf-mitigated").is_some_and(|v| v.to_ascii_lowercase().contains("challenge")) {
        return Some(Page::Blocked);
    }
    let head = decode_text(&bytes[..bytes.len().min(60_000)], headers.get("content-type").map(|s| s.as_str()));
    if !HTML_RE.is_match(&head) {
        return None;
    }
    if CHALLENGE_RE.is_match(&head) {
        return Some(Page::Blocked);
    }
    let blocked = HEADLINE_RE.captures_iter(&head).filter_map(|c| c.get(1).or_else(|| c.get(2))).any(|m| {
        let text = TAG_RE.replace_all(m.as_str(), " ");
        BLOCK_TITLE_RE.is_match(&text.split_whitespace().collect::<Vec<_>>().join(" "))
    });
    Some(if blocked { Page::Blocked } else { Page::Html })
}

/// The answer as the caller sees it.
struct Fetched {
    status: u16,
    headers: BTreeMap<String, String>,
    bytes: Vec<u8>,
    /// Address that answered when the request was redirected.
    redirected_to: Option<String>,
}

/// Status, headers and body of an answer, fresh or from the cache.
struct Answer<'a> {
    status: u16,
    headers: &'a BTreeMap<String, String>,
    bytes: &'a [u8],
}

/// Is this an image? Known signatures only; an error text or a JSON object is none of them.
fn looks_like_image(bytes: &[u8], text_start: &str) -> bool {
    let starts = |sig: &[u8]| bytes.starts_with(sig);
    starts(b"\xff\xd8\xff") // JPEG
        || starts(b"\x89PNG\r\n\x1a\n")
        || starts(b"GIF87a")
        || starts(b"GIF89a")
        || (starts(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
        || bytes.get(4..8) == Some(b"ftyp") // AVIF, HEIC
        || starts(b"BM")
        || starts(b"\x00\x00\x01\x00") // ICO
        || starts(b"II*\x00")
        || starts(b"MM\x00*") // TIFF
        || starts(b"\xff\x0a")
        || starts(b"\x00\x00\x00\x0cJXL ") // JPEG XL
        || ((text_start.starts_with("<svg") || text_start.starts_with("<?xml") || text_start.starts_with("<!--") || text_start.starts_with("<!DOCTYPE svg"))
            && text_start.contains("<svg"))
}

/// Refuse answers that are no data although the status says success (findings 6, 20 and N4).
/// Applied to fresh answers and to cache entries alike: what would be refused today is not "the last good copy".
fn check_answer(a: &Answer, response_type: &str, expect: Option<&str>, head_request: bool, url: &str) -> Result<()> {
    let content_type = a.headers.get("content-type").map(|s| s.as_str());
    let detail = |reason: &str| {
        let excerpt: String = decode_text(&a.bytes[..a.bytes.len().min(4000)], content_type).chars().take(300).collect();
        json!({ "status": a.status, "reason": reason, "excerpt": excerpt, "headers": a.headers })
    };
    // without an expectation only the unambiguous header counts: plain callers keep getting what the server sent
    let page = match expect {
        Some(_) => inspect(a.bytes, a.headers),
        None => inspect(&[], a.headers),
    };
    match (page, expect) {
        (Some(Page::Blocked), _) => {
            return Err(CoreError::new("blocked", format!("{url} answered with a block or verification page instead of data (HTTP {})", a.status))
                .with_detail(detail("challenge")));
        }
        (Some(Page::Html), Some(e)) if e != "text" => {
            return Err(CoreError::invalid(format!("{url} answered with an HTML page instead of {e} (HTTP {})", a.status)).with_detail(detail("html")));
        }
        _ => {}
    }
    let empty = a.bytes.iter().all(|b| b.is_ascii_whitespace());
    if empty || a.status == 204 || head_request {
        let must_have_body = response_type == "json" || expect.is_some_and(|e| e != "text");
        if must_have_body && empty && a.status != 204 && !head_request {
            return Err(CoreError::invalid(format!("{url} answered with an empty body (HTTP {})", a.status)).with_detail(detail("empty")));
        }
        return Ok(());
    }
    // The least every format has in common. "Too many requests" or {"error":"quota"} with HTTP 200 is neither a
    // feed nor a table nor a picture. What the content means is left to the caller; `bytes` and `text` promise nothing.
    let Some(e) = expect else { return Ok(()) };
    let head = decode_text(&a.bytes[..a.bytes.len().min(4000)], content_type);
    let start = head.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let fits = match e {
        "xml" => start.starts_with('<'),
        // a table: not markup, not an object, and more than a single line of words
        "csv" => !start.starts_with(['<', '{']) && start.trim_end().contains([',', ';', '\t', '|', '\n']),
        "image" => looks_like_image(a.bytes, start),
        // with responseType json the parser decides when the body is built
        "json" if response_type != "json" => {
            let text = decode_text(a.bytes, content_type);
            serde_json::from_str::<serde::de::IgnoredAny>(text.trim_start_matches('\u{feff}')).is_ok()
        }
        _ => true,
    };
    if !fits {
        return Err(CoreError::invalid(format!("{url} answered with something that is not {e} (HTTP {})", a.status)).with_detail(detail(e)));
    }
    Ok(())
}

fn retry_after(h: &HeaderMap) -> Option<Duration> {
    let v = h.get(reqwest::header::RETRY_AFTER)?.to_str().ok()?.trim().to_string();
    if let Ok(secs) = v.parse::<u64>() {
        return Some(Duration::from_secs(secs));
    }
    let t = chrono::DateTime::parse_from_rfc2822(&v).ok()?;
    let ms = t.timestamp_millis() - now_ms();
    Some(Duration::from_millis(ms.max(0) as u64))
}

struct Sent {
    resp: reqwest::Response,
    _permit: OwnedSemaphorePermit,
    /// Set when at least one redirect was followed: the address that finally answered.
    redirected_to: Option<url::Url>,
}

impl crate::Core {
    /// Send with manual redirects (allowlist, SSRF, secret binding and https for secrets re-checked on every hop).
    async fn send_follow(&self, p: &Prepared, rules: &[HostRule], timeout: Duration) -> Result<Sent> {
        let inner = &self.inner;
        let mut url = p.url.clone();
        let mut method = p.method.clone();
        let mut body = p.body.clone();
        let mut headers = p.headers.clone();
        let mut previous: Option<url::Url> = None;
        for hop in 0..=MAX_REDIRECTS {
            let allowed = inner.check_host(rules, &url)?;
            let host = &allowed.host;
            if hop > 0 && !p.secret_names.is_empty() {
                if !inner.secrets_allowed_for(&p.secret_names, host)? {
                    return Err(CoreError::forbidden_host(format!("redirect to {host} refused: the request carries credentials bound to other hosts")));
                }
                if !secure_for_secrets(&url, inner.net.allow_private) {
                    return Err(CoreError::forbidden_host(format!("redirect to {} refused: the request carries credentials, which only go over https", url.scheme())));
                }
            }
            if let Some(prev) = &previous {
                strip_credentials_for_hop(&mut headers, prev, &url);
            }
            let permit = inner.net.acquire(host, allowed.min_interval_ms).await;
            let mut rb = inner.net.client(allowed.http1_only).request(method.clone(), url.clone()).headers(headers.clone()).timeout(timeout);
            if let Some(b) = &body {
                rb = rb.body(b.clone());
            }
            let resp = rb.send().await.map_err(|e| map_reqwest_err(e, &p.display_url))?;
            let st = resp.status().as_u16();
            if matches!(st, 301 | 302 | 303 | 307 | 308) {
                let Some(loc) = resp.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()) else {
                    return Ok(Sent { resp, _permit: permit, redirected_to: (hop > 0).then_some(url) });
                };
                if hop == MAX_REDIRECTS {
                    return Err(CoreError::network(format!("{}: too many redirects", p.display_url)));
                }
                let next = url.join(loc).map_err(|_| CoreError::network("invalid redirect location"))?;
                if st == 303 || ((st == 301 || st == 302) && method == reqwest::Method::POST) {
                    method = reqwest::Method::GET;
                    body = None;
                    headers.remove(reqwest::header::CONTENT_TYPE);
                }
                previous = Some(std::mem::replace(&mut url, next));
                continue;
            }
            return Ok(Sent { resp, _permit: permit, redirected_to: (hop > 0).then_some(url) });
        }
        Err(CoreError::network("too many redirects"))
    }

    /// Fetches the access tokens a request names (review 6) unless a valid one is kept. Before anything is sent the
    /// target must be one of the token's hosts: the client credentials do not travel for a request that would be refused.
    async fn ensure_tokens(&self, req: &NetRequest) -> Result<()> {
        let names: Vec<String> = placeholder_names(req).into_iter().filter(|n| self.inner.secret_def(n).is_some_and(|d| d.is_token())).collect();
        if names.is_empty() {
            return Ok(());
        }
        let target = url::Url::parse(req.url.trim()).map_err(|e| CoreError::invalid(format!("invalid URL: {e}")))?;
        let host = host_of(&target)?;
        for name in names {
            let (n, h) = (name.clone(), host.clone());
            self.blocking(move |i| i.check_binding(&n, &h)).await?;
            let _one_at_a_time = self.inner.token_fetch.lock().await;
            let kept = self.inner.tokens.lock().get(&name).is_some_and(|t| t.until > Instant::now() + TOKEN_MARGIN);
            if !kept {
                let token = self.fetch_token(&name, req).await?;
                self.inner.tokens.lock().insert(name, token);
            }
        }
        Ok(())
    }

    /// OAuth2 client credentials: the stored id and secret go to the token endpoint of the definition (they must be
    /// bound to its host), the token comes back and stays in memory. Booked and logged like every request.
    async fn fetch_token(&self, name: &str, req: &NetRequest) -> Result<Token> {
        let inner = self.inner.clone();
        let def = inner.secret_def(name).and_then(|d| d.oauth.clone()).ok_or_else(|| CoreError::internal(format!("{name} has no token definition")))?;
        let token_req = NetRequest {
            url: def.token_url.clone(),
            method: Some("POST".into()),
            headers: BTreeMap::from([
                ("content-type".to_string(), "application/x-www-form-urlencoded".to_string()),
                ("accept".to_string(), "application/json".to_string()),
            ]),
            body: Some(format!("grant_type=client_credentials&client_id={{{{secret:{}}}}}&client_secret={{{{secret:{}}}}}", def.client_id, def.client_secret)),
            ..Default::default()
        };
        let started = Instant::now();
        let rules = self.blocking(|i| i.host_rules()).await?;
        let p = {
            let (inner2, rules2, req2) = (inner.clone(), rules.clone(), token_req.clone());
            tokio::task::spawn_blocking(move || inner2.prepare(&req2, &rules2)).await.map_err(|e| CoreError::internal(e.to_string()))??
        };
        let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(20_000).clamp(1_000, 120_000));
        let answer: Result<(u16, Vec<u8>, BTreeMap<String, String>)> = async {
            let mut sent = self.send_follow(&p, &rules, timeout).await?;
            let status = sent.resp.status().as_u16();
            let headers = header_map_to_btree(sent.resp.headers());
            let mut bytes = Vec::new();
            while let Some(chunk) = sent.resp.chunk().await.map_err(|e| map_reqwest_err(e, &p.display_url))? {
                if bytes.len() + chunk.len() > 64 * 1024 {
                    return Err(CoreError::network(format!("{}: token answer exceeds 64 KiB", p.display_url)));
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok((status, bytes, headers))
        }
        .await;
        let duration_ms = started.elapsed().as_millis() as i64;
        let outcome: Result<Token> = match answer {
            Ok((status, bytes, _)) if (200..300).contains(&status) => {
                let parsed: Option<(String, u64)> = serde_json::from_slice::<Value>(&bytes).ok().and_then(|v| {
                    let token = v.get("access_token")?.as_str()?.trim().to_string();
                    let ok = !token.is_empty() && token.len() <= 8192 && token.chars().all(|c| c.is_ascii_graphic());
                    let secs = match v.get("expires_in") {
                        Some(Value::Number(n)) => n.as_f64().map(|f| f as u64),
                        Some(Value::String(s)) => s.trim().parse::<u64>().ok(),
                        _ => None,
                    };
                    ok.then(|| (token, secs.unwrap_or(1800).clamp(30, 86_400)))
                });
                match parsed {
                    Some((value, secs)) => {
                        inner.logs.register_secret(&value);
                        Ok(Token { value, until: Instant::now() + Duration::from_secs(secs) })
                    }
                    None => Err(CoreError::invalid(format!("{} answered without a usable access_token (HTTP {status})", p.display_url))
                        .with_detail(json!({ "status": status, "reason": "json" }))),
                }
            }
            Ok((status, bytes, headers)) => {
                let excerpt: String = decode_text(&bytes, headers.get("content-type").map(|s| s.as_str())).chars().take(500).collect();
                let code = if status == 429 { "rate_limited" } else { "http_status" };
                Err(CoreError::new(code, format!("{} answered HTTP {status}", p.display_url))
                    .with_detail(json!({ "status": status, "body": inner.logs.redact(&excerpt), "headers": headers })))
            }
            Err(e) => Err(e),
        };
        let (ok, status, msg) = match &outcome {
            Ok(_) => (true, Some(200), format!("POST {} → access token for {name}", p.display_url)),
            Err(e) => (false, e.detail.as_ref().and_then(|d| d.get("status")).and_then(|s| s.as_i64()), format!("POST {} failed: {}", p.display_url, e.message)),
        };
        let msg = inner.logs.redact(&msg);
        inner.logs.log(if ok { "info" } else { "warn" }, "net", &format!("{msg} ({duration_ms} ms)"));
        if let Some(sid) = req.source_id.clone().filter(|s| !s.is_empty()) {
            let m = msg.clone();
            let _ = self.blocking(move |i| i.book_source(&sid, ok, status, duration_ms, &m)).await;
        }
        outcome.map_err(|mut e| {
            e.message = inner.logs.redact(&e.message);
            e
        })
    }

    /// A 401 for a request that carried an access token: the token is revoked or expired early, the next request fetches a new one.
    fn forget_rejected_tokens(&self, names: &[String], status: Option<u16>) {
        if status != Some(401) {
            return;
        }
        let mut tokens = self.inner.tokens.lock();
        for n in names.iter().filter(|n| self.inner.secret_def(n).is_some_and(|d| d.is_token())) {
            tokens.remove(n);
        }
    }

    pub async fn net_fetch(&self, req: NetRequest) -> Result<NetResponse> {
        let started = Instant::now();
        let inner = self.inner.clone();
        let expect = match req.expect.as_deref() {
            None => None,
            Some(e @ ("json" | "xml" | "csv" | "text" | "bytes" | "image")) => Some(e.to_string()),
            Some(other) => return Err(CoreError::invalid(format!("expect must be json, xml, csv, text, bytes or image, not {other}"))),
        };
        self.ensure_tokens(&req).await?;
        let rules = self.blocking(|i| i.host_rules()).await?;
        let p = {
            let inner2 = inner.clone();
            let req2 = req.clone();
            let rules2 = rules.clone();
            tokio::task::spawn_blocking(move || inner2.prepare(&req2, &rules2))
                .await
                .map_err(|e| CoreError::internal(e.to_string()))??
        };
        let ttl = req.cache_ttl_sec.unwrap_or(0).max(0);
        let response_type = req.response_type.clone().unwrap_or_else(|| "text".into());
        let stale_if_error = req.stale_if_error.unwrap_or(true);
        let cacheable = !p.secrets_in_body;
        let head_request = p.method == reqwest::Method::HEAD;

        struct Cached {
            status: u16,
            headers: BTreeMap<String, String>,
            body: Vec<u8>,
            fetched_at: i64,
            expires_at: i64,
            final_url: Option<String>,
        }
        let cached: Option<Cached> = if ttl > 0 || stale_if_error {
            let key = p.cache_key.clone();
            self.blocking(move |i| {
                i.db.read(|c| {
                    use rusqlite::OptionalExtension;
                    Ok(c.query_row(
                        "SELECT status, headers_json, body, fetched_at, expires_at, final_url FROM http_cache WHERE key = ?",
                        [key],
                        |r| {
                            Ok(Cached {
                                status: r.get(0)?,
                                headers: serde_json::from_str(&r.get::<_, String>(1)?).unwrap_or_default(),
                                body: r.get(2)?,
                                fetched_at: r.get(3)?,
                                expires_at: r.get(4)?,
                                final_url: r.get(5)?,
                            })
                        },
                    )
                    .optional()?)
                })
            })
            .await?
        } else {
            None
        };
        // An entry that would be refused as a fresh answer is no stand-in either: block pages stored before the
        // core checked answers, or stored for a caller that expected nothing. It stays in the table for that caller.
        let cached = cached.filter(|c| {
            let answer = Answer { status: c.status, headers: &c.headers, bytes: &c.body };
            check_answer(&answer, &response_type, expect.as_deref(), head_request, &p.display_url).is_ok()
        });
        let from_cache = |c: &Cached, stale_reason: Option<StaleReason>, duration_ms: i64| -> Result<NetResponse> {
            Ok(NetResponse {
                status: c.status,
                body: build_body(&c.body, &c.headers, &response_type)?,
                headers: c.headers.clone(),
                from_cache: true,
                stale: stale_reason.is_some(),
                fetched_at: c.fetched_at,
                duration_ms,
                final_url: c.final_url.clone().unwrap_or_else(|| p.display_target.clone()),
                redirected: c.final_url.is_some(),
                stale_reason,
            })
        };
        // Fresh only within the lifetime it was stored with and within the one asked for now: a caller that
        // shortens its interval must not be served by an entry stored for a day (finding 19).
        let now = now_ms();
        if ttl > 0
            && let Some(c) = &cached
            && c.expires_at > now
            && c.fetched_at.saturating_add(ttl.saturating_mul(1000)) > now
            && let Ok(r) = from_cache(c, None, started.elapsed().as_millis() as i64)
        {
            return Ok(r);
        }

        let retries = if p.method == reqwest::Method::GET { req.retries.unwrap_or(1).min(5) } else { 0 };
        let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(20_000).clamp(1_000, 300_000));
        let max_bytes = req.max_bytes.unwrap_or(DEFAULT_MAX_BYTES).min(512 * 1024 * 1024);
        let mut attempt = 0;
        let result: Result<Fetched> = loop {
            let r = async {
                let mut sent = self.send_follow(&p, &rules, timeout).await?;
                let status = sent.resp.status().as_u16();
                let ra = retry_after(sent.resp.headers());
                let headers = header_map_to_btree(sent.resp.headers());
                let mut bytes: Vec<u8> = Vec::new();
                while let Some(chunk) = sent.resp.chunk().await.map_err(|e| map_reqwest_err(e, &p.display_url))? {
                    if bytes.len() as u64 + chunk.len() as u64 > max_bytes {
                        return Err(CoreError::network(format!("{}: response exceeds {} bytes", p.display_url, max_bytes)));
                    }
                    bytes.extend_from_slice(&chunk);
                }
                // the target may repeat a secret from the query: mask it like everything else that leaves the core
                let redirected_to = sent.redirected_to.take().map(|mut u| {
                    u.set_fragment(None);
                    inner.logs.redact(u.as_str())
                });
                Ok::<_, CoreError>((Fetched { status, headers, bytes, redirected_to }, ra))
            }
            .await;
            let retryable = match &r {
                Ok((f, _)) => f.status == 429 || f.status >= 500,
                Err(e) => e.code == "network" || e.code == "timeout",
            };
            if retryable && attempt < retries {
                let wait = match &r {
                    Ok((_, Some(ra))) => *ra,
                    _ => Duration::from_millis(400 * 2u64.pow(attempt) + (now_ms() % 250) as u64),
                };
                if wait <= Duration::from_secs(60) {
                    attempt += 1;
                    tokio::time::sleep(wait).await;
                    continue;
                }
            }
            break r.map(|(f, _)| f);
        };
        let duration_ms = started.elapsed().as_millis() as i64;
        let fetched_at = now_ms();

        // classify
        let outcome: Result<NetResponse> = match result {
            Ok(f) if f.status < 400 => {
                let answer = Answer { status: f.status, headers: &f.headers, bytes: &f.bytes };
                let body = check_answer(&answer, &response_type, expect.as_deref(), head_request, &p.display_url)
                    .and_then(|_| build_body(&f.bytes, &f.headers, &response_type));
                // only a usable answer is stored; a block page must never push out the last good copy (finding 6)
                if let (true, true, Ok(_)) = (ttl > 0 && cacheable, (200..300).contains(&f.status), &body) {
                    let key = p.cache_key.clone();
                    let url = p.display_url.clone();
                    let mut hstore = f.headers.clone();
                    hstore.retain(|k, _| !matches!(k.as_str(), "set-cookie" | "authorization" | "www-authenticate"));
                    let hj = serde_json::to_string(&hstore)?;
                    let (st, bytes2, final_url) = (f.status, f.bytes.clone(), f.redirected_to.clone());
                    let expires_at = fetched_at.saturating_add(ttl.saturating_mul(1000));
                    let _ = self
                        .blocking(move |i| {
                            i.db.write(|c| {
                                c.prepare_cached(
                                    "INSERT INTO http_cache (key, url, status, headers_json, body, fetched_at, expires_at, final_url) VALUES (?,?,?,?,?,?,?,?)
                                     ON CONFLICT(key) DO UPDATE SET url=excluded.url, status=excluded.status, headers_json=excluded.headers_json,
                                       body=excluded.body, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at, final_url=excluded.final_url",
                                )?
                                .execute(rusqlite::params![key, url, st, hj, bytes2, fetched_at, expires_at, final_url])?;
                                Ok(())
                            })
                        })
                        .await;
                }
                body.map(|body| NetResponse {
                    status: f.status,
                    headers: f.headers,
                    body,
                    from_cache: false,
                    stale: false,
                    fetched_at,
                    duration_ms,
                    redirected: f.redirected_to.is_some(),
                    final_url: f.redirected_to.unwrap_or_else(|| p.display_target.clone()),
                    stale_reason: None,
                })
            }
            Ok(f) => {
                let excerpt: String = decode_text(&f.bytes, f.headers.get("content-type").map(|s| s.as_str())).chars().take(2000).collect();
                let code = if f.status == 429 { "rate_limited" } else { "http_status" };
                Err(CoreError::new(code, format!("{} answered HTTP {}", p.display_url, f.status))
                    .with_detail(json!({ "status": f.status, "body": inner.logs.redact(&excerpt), "headers": f.headers })))
            }
            Err(e) => Err(e),
        };
        if let Err(e) = &outcome {
            self.forget_rejected_tokens(&p.secret_names, e.detail.as_ref().and_then(|d| d.get("status")).and_then(|s| s.as_u64()).map(|s| s as u16));
        }
        let outcome = outcome.map_err(|mut e| {
            e.message = inner.logs.redact(&e.message);
            if let Some(x) = e.detail.as_mut().and_then(|d| d.get_mut("excerpt")) {
                *x = json!(inner.logs.redact(x.as_str().unwrap_or("")));
            }
            e
        });

        // The last good copy stands in for a failed request. The failure stays visible: in the answer
        // (`staleReason`), in the log and in the source's status (finding 8).
        let outcome = match outcome {
            Err(e) if stale_if_error && cacheable && e.code != "forbidden_host" && e.code != "missing_secret" => match &cached {
                Some(c) => {
                    let status = e.detail.as_ref().and_then(|d| d.get("status")).and_then(|s| s.as_u64()).map(|s| s as u16);
                    let reason = StaleReason { code: e.code.clone(), status, message: e.message.clone() };
                    from_cache(c, Some(reason), duration_ms).or(Err(e))
                }
                None => Err(e),
            },
            other => other,
        };

        // log + source booking
        let (level, status, msg) = match &outcome {
            Ok(NetResponse { stale_reason: Some(reason), fetched_at, .. }) => {
                let since = chrono::DateTime::from_timestamp_millis(*fetched_at).map(|d| d.format("%Y-%m-%dT%H:%M:%SZ").to_string()).unwrap_or_default();
                ("warn", reason.status.map(i64::from), format!("{} {} failed: {} (serving the copy of {since})", p.method, p.display_url, reason.message))
            }
            Ok(r) => ("info", Some(r.status as i64), format!("{} {} → {}", p.method, p.display_url, r.status)),
            Err(e) => (
                "warn",
                e.detail.as_ref().and_then(|d| d.get("status")).and_then(|s| s.as_i64()),
                format!("{} {} failed: {}", p.method, p.display_url, e.message),
            ),
        };
        let msg = inner.logs.redact(&msg);
        inner.logs.log(level, "net", &format!("{msg} ({duration_ms} ms)"));
        if let Some(sid) = req.source_id.clone().filter(|s| !s.is_empty()) {
            let ok = outcome.as_ref().map(|r| !r.stale).unwrap_or(false);
            let m = msg.clone();
            let _ = self.blocking(move |i| i.book_source(&sid, ok, status, duration_ms, &m)).await;
        }
        outcome
    }

    /// Stream a response (used for AI streaming). Emits Head, Chunk…, End; returns Err for failures
    /// (before or after the head). Cancelling the token aborts the transfer.
    pub async fn stream_http<F>(&self, req: NetRequest, cancel: CancellationToken, mut on_event: F) -> Result<()>
    where
        F: FnMut(StreamEvent) + Send,
    {
        let inner = self.inner.clone();
        let started = Instant::now();
        self.ensure_tokens(&req).await?;
        let rules = self.blocking(|i| i.host_rules()).await?;
        let p = {
            let inner2 = inner.clone();
            let req2 = req.clone();
            let rules2 = rules.clone();
            tokio::task::spawn_blocking(move || inner2.prepare(&req2, &rules2))
                .await
                .map_err(|e| CoreError::internal(e.to_string()))??
        };
        let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(600_000).clamp(1_000, 3_600_000));
        let res: Result<i64> = async {
            let mut sent = tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(CoreError::new("cancelled", "request cancelled")),
                s = self.send_follow(&p, &rules, timeout) => s?,
            };
            let status = sent.resp.status().as_u16();
            on_event(StreamEvent::Head { status, headers: header_map_to_btree(sent.resp.headers()) });
            loop {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Err(CoreError::new("cancelled", "request cancelled")),
                    c = sent.resp.chunk() => match c.map_err(|e| map_reqwest_err(e, &p.display_url))? {
                        Some(b) => on_event(StreamEvent::Chunk(b)),
                        None => break,
                    }
                }
            }
            on_event(StreamEvent::End);
            Ok(status as i64)
        }
        .await;
        if let Ok(st) = &res {
            self.forget_rejected_tokens(&p.secret_names, u16::try_from(*st).ok());
        }
        let duration_ms = started.elapsed().as_millis() as i64;
        let msg = match &res {
            Ok(st) => format!("{} {} → {} (stream)", p.method, p.display_url, st),
            Err(e) => format!("{} {} stream failed: {}", p.method, p.display_url, e.message),
        };
        let msg = inner.logs.redact(&msg);
        inner.logs.log(if res.is_ok() { "info" } else { "warn" }, "net", &format!("{msg} ({duration_ms} ms)"));
        if let Some(sid) = req.source_id.clone().filter(|s| !s.is_empty()) {
            let ok = res.as_ref().map(|s| *s < 400).unwrap_or(false);
            let st = res.as_ref().ok().copied();
            let m = msg.clone();
            let _ = self.blocking(move |i| i.book_source(&sid, ok, st, duration_ms, &m)).await;
        }
        res.map(|_| ()).map_err(|mut e| {
            e.message = inner.logs.redact(&e.message);
            e
        })
    }
}

impl Inner {
    /// Count a request for a source (row created when missing; requests_today resets per UTC day).
    pub fn book_source(&self, source_id: &str, ok: bool, status: Option<i64>, duration_ms: i64, message: &str) -> Result<()> {
        let now = now_ms();
        let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
        self.db.write(|c| {
            let tx = c.transaction()?;
            tx.execute("INSERT INTO sources (id, updated_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING", rusqlite::params![source_id, now])?;
            tx.execute(
                "UPDATE sources SET
                   requests_today = CASE WHEN requests_day = ?2 THEN requests_today + 1 ELSE 1 END,
                   requests_day = ?2,
                   last_ok_at = CASE WHEN ?3 THEN ?4 ELSE last_ok_at END,
                   last_err_at = CASE WHEN ?3 THEN last_err_at ELSE ?4 END,
                   last_error = CASE WHEN ?3 THEN NULL ELSE ?5 END,
                   last_duration_ms = ?6,
                   updated_at = ?4
                 WHERE id = ?1",
                rusqlite::params![source_id, day, ok, now, message, duration_ms],
            )?;
            tx.execute(
                "INSERT INTO source_log (source_id, at, level, status, duration_ms, message) VALUES (?,?,?,?,?,?)",
                rusqlite::params![source_id, now, if ok { "info" } else { "error" }, status, duration_ms, message],
            )?;
            tx.commit()?;
            Ok(())
        })
    }

    /// Forget cached answers of the hosts a secret is bound to. Called when the secret is set or deleted:
    /// the cache key holds the placeholder, not the value, so an answer fetched with the old key would
    /// otherwise be served for the new one, or as "stale" after the key was removed.
    pub fn forget_cached_for_secret(&self, name: &str) -> Result<usize> {
        let hosts = self.secret_hosts(name)?;
        if hosts.is_empty() {
            return Ok(0);
        }
        self.db.write(|c| {
            let mut n = 0;
            let mut st = c.prepare_cached("DELETE FROM http_cache WHERE url = ?1 OR url LIKE ?2 ESCAPE '\\' OR url LIKE ?3 ESCAPE '\\' OR url LIKE ?4 ESCAPE '\\'")?;
            for host in &hosts {
                let escaped: String = host.chars().flat_map(|ch| if matches!(ch, '%' | '_' | '\\') { vec!['\\', ch] } else { vec![ch] }).collect();
                for scheme in ["https", "http"] {
                    let exact = format!("{scheme}://{host}");
                    let like = |tail: &str| format!("{scheme}://{escaped}{tail}%");
                    n += st.execute(rusqlite::params![exact, like("/"), like(":"), like("?")])?;
                }
            }
            Ok(n)
        })
    }

    pub fn allow_host(&self, host: &str, reason: &str) -> Result<()> {
        self.allow_host_with(host, reason, &[])
    }

    /// Adds a host the user named (exact host, see `normalize_user_host`), optionally only below some paths.
    /// A built-in host stays as it is: a user rule cannot widen it.
    pub fn allow_host_with(&self, host: &str, reason: &str, path_prefix: &[String]) -> Result<()> {
        let h = normalize_user_host(host, self.net.allow_private)?;
        if let Some(bad) = path_prefix.iter().find(|p| !valid_path_prefix(p)) {
            return Err(CoreError::invalid(format!("invalid path prefix {bad:?}: \"/\" and at least one whole segment, without escapes or dot segments")));
        }
        if path_prefix.len() > 20 {
            return Err(CoreError::invalid("at most 20 path prefixes per host"));
        }
        if BUILTIN_HOSTS.iter().any(|b| b.host == h) {
            return Ok(());
        }
        let mut list: Vec<Value> = match self.setting(SETTING_HOSTS)? {
            Some(Value::Array(a)) => a,
            _ => vec![],
        };
        list.retain(|v| v.get("host").and_then(|x| x.as_str()) != Some(h.as_str()));
        let mut rule = json!({ "host": h, "reason": reason.chars().take(200).collect::<String>(), "minIntervalMs": 0 });
        if !path_prefix.is_empty() {
            rule["pathPrefix"] = json!(path_prefix);
        }
        list.push(rule);
        self.set_setting(SETTING_HOSTS, &Value::Array(list))
    }

    pub fn remove_host(&self, host: &str) -> Result<()> {
        let h = normalize_host_input(host).unwrap_or_else(|_| host.trim().to_ascii_lowercase());
        if BUILTIN_HOSTS.iter().any(|b| b.host == h) {
            return Err(CoreError::invalid(format!("{h} is built in and cannot be removed")));
        }
        let mut list: Vec<Value> = match self.setting(SETTING_HOSTS)? {
            Some(Value::Array(a)) => a,
            _ => vec![],
        };
        let before = list.len();
        list.retain(|v| v.get("host").and_then(|x| x.as_str()) != Some(h.as_str()));
        if list.len() == before {
            return Err(CoreError::not_found(format!("{h} is not on the user allowlist")));
        }
        self.set_setting(SETTING_HOSTS, &Value::Array(list))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ips() {
        for s in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "224.0.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::"] {
            assert!(is_forbidden_ip(s.parse().unwrap()), "{s}");
        }
        for s in ["8.8.8.8", "1.1.1.1", "2a00:1450:4001::1", "100.128.0.1"] {
            assert!(!is_forbidden_ip(s.parse().unwrap()), "{s}");
        }
    }
    #[test]
    fn rules() {
        assert!(rule_matches("*.example.org", "a.example.org"));
        assert!(rule_matches("*.example.org", "a.b.example.org"));
        assert!(!rule_matches("*.example.org", "example.org"));
        assert!(!rule_matches("*.example.org", "badexample.org"));
        assert!(rule_matches("example.org", "example.org"));
        assert!(!rule_matches("example.org", "a.example.org"));
        assert_eq!(normalize_host_input("https://Feeds.Example.org:443/x?y").unwrap(), "feeds.example.org");
        assert_eq!(normalize_host_input("*.example.org").unwrap(), "*.example.org");
        assert!(normalize_host_input("*.org").is_err());
        assert!(normalize_host_input("bad host").is_err());
    }
    #[test]
    fn clip_keeps_characters_whole() {
        let msg = format!("{}ü{}", "a".repeat(299), "b".repeat(10));
        assert_eq!(clip(&msg, 300), format!("{}ü", "a".repeat(299)));
        assert_eq!(clip("kurz", 300), "kurz");
    }
    #[test]
    fn pages() {
        let none = BTreeMap::new();
        assert_eq!(inspect(b"<?xml version=\"1.0\"?><rss><channel><title>Captcha-Pflicht kommt</title></channel></rss>", &none), None, "a feed about captchas is a feed");
        assert_eq!(inspect(b"\xef\xbb\xbf  <!-- x --><!DOCTYPE html><html><head><title>Startseite</title></head></html>", &none), Some(Page::Html));
        assert_eq!(inspect(b"<html><head><title>Attention Required! | Cloudflare</title></head></html>", &none), Some(Page::Blocked));
        assert_eq!(inspect(b"<html><body><h1 class=\"x\">Zugriff verweigert</h1></body></html>", &none), Some(Page::Blocked));
        assert_eq!(inspect(b"<html><body><p>Unser Bericht zum Thema Captcha und Robot</p></body></html>", &none), Some(Page::Html));
        assert_eq!(inspect(b"{\"a\":1}", &BTreeMap::from([("cf-mitigated".to_string(), "challenge".to_string())])), Some(Page::Blocked));
        assert_eq!(inspect(b"\xff\xd8\xff\xe0 jpeg", &none), None);
    }
    /// The cases `inspectPage` in src/core/source.ts is tested with (source.test.ts reads the same file):
    /// both sides must tell block pages, other pages and data apart in the same way (N5).
    #[test]
    fn pages_shared_with_the_frontend() {
        let cases: Vec<Value> = serde_json::from_str(include_str!("../tests/fixtures/pages.json")).unwrap();
        assert!(cases.len() >= 25);
        for case in cases {
            let headers: BTreeMap<String, String> = serde_json::from_value(case["headers"].clone()).unwrap();
            let expected = match case["expect"].as_str() {
                Some("blocked") => Some(Page::Blocked),
                Some("html") => Some(Page::Html),
                Some(other) => panic!("unknown expectation {other}"),
                None => None,
            };
            assert_eq!(inspect(case["body"].as_str().unwrap().as_bytes(), &headers), expected, "{}", case["name"]);
        }
    }
    #[test]
    fn path_prefixes() {
        let rule = |prefixes: &[&str]| HostRule { host: "h.example".into(), min_interval_ms: 0, reason: None, path_prefix: prefixes.iter().map(|p| p.to_string()).collect(), http1_only: false, builtin: false };
        let shared = rule(&["/bucket-a/", "/bucket-c"]);
        for (path, allowed) in [("/bucket-a/data.json", true), ("/bucket-c", true), ("/bucket-c/x", true), ("/bucket-b/x", false), ("/", false), ("/bucket-a", false),
            ("/bucket-a-evil/x", false), ("/bucket-cc/x", false), ("/Bucket-A/x", false), ("//bucket-a/x", false)] {
            assert_eq!(shared.allows_path(path), allowed, "{path}");
        }
        assert!(rule(&[]).allows_path("/anything"), "no prefix: the whole host");
        assert!(!rule(&[""]).allows_path("/x") && !rule(&["bucket-a/"]).allows_path("/bucket-a/x"), "a malformed prefix allows nothing");
        // what the check sees is the path of the parsed address
        let path_of = |u: &str| url::Url::parse(u).unwrap().path().to_string();
        for u in ["https://h.example/bucket-a/../bucket-b/x", "https://h.example/bucket-a/%2e%2e/bucket-b/x", "https://h.example/bucket-a/%2E%2E/bucket-b/x",
            "https://h.example/bucket-a%2f..%2fbucket-b/x", "https://h.example\\bucket-b/x", "https://h.example/bucket-a/..\\..\\bucket-b/x"] {
            assert!(!shared.allows_path(&path_of(u)), "{u} -> {}", path_of(u));
        }
        // every built-in host of a shared service is limited
        for r in BUILTIN_HOSTS.iter().filter(|r| ["amazonaws.com", "github.io", "arcgis.com"].iter().any(|s| r.host.ends_with(s))) {
            assert!(!r.path_prefix.is_empty() && r.path_prefix.iter().all(|p| p.starts_with('/') && p.len() > 2), "{}", r.host);
        }
        let parsed: HostRule = serde_json::from_str(r#"{ "host": "h.example", "pathPrefix": "/one/" }"#).unwrap();
        assert_eq!(parsed.path_prefix, ["/one/"], "a single prefix may be written as a string");
        assert!(serde_json::from_str::<HostRule>(r#"{ "host": "h.example", "pathPrefix": 5 }"#).is_err(), "a rule that cannot be read is no rule");
    }
    /// Review 9: a server that decodes `%2F` before it normalises the path would turn "/prefix/..%2F..%2Fx" into "/x".
    #[test]
    fn encoded_separators_never_pass_a_path_limit() {
        let rule = HostRule { host: "h.example".into(), path_prefix: vec!["/bucket-a/".into()], ..Default::default() };
        for path in ["/bucket-a/..%2Fbucket-b/x", "/bucket-a/..%2fbucket-b/x", "/bucket-a/..%5Cbucket-b/x", "/bucket-a/%2E%2E%2Fx", "/bucket-a/x%2e%2e/y", "/bucket-a/a%252Fb"] {
            let path = url::Url::parse(&format!("https://h.example{path}")).unwrap().path().to_string();
            assert!(!rule.allows_path(&path), "{path}");
        }
        assert!(rule.allows_path("/bucket-a/data%20file.json"), "other escapes stay allowed");
        let whole = HostRule { path_prefix: vec![], ..rule.clone() };
        assert!(whole.allows_path("/a%2Fb"), "a host without a path limit is not affected");
    }
    /// LIVE 18.12.2026: FRED aborts every HTTP/2 stream, GDELT needs more than 10 s for TLS.
    /// S-DE2 19.12.2026: Wikidata SPARQL refuses the core over HTTP/2.
    #[test]
    fn protocol_and_connect_time_per_live_check() {
        const MEASURED_HTTP1: &[&str] = &["fred.stlouisfed.org", "query.wikidata.org"];
        for host in MEASURED_HTTP1 {
            let r = BUILTIN_HOSTS.iter().find(|r| r.host == *host).unwrap();
            assert!(r.http1_only, "{host}");
            assert!(r.reason.as_deref().is_some_and(|s| s.contains("HTTP/1.1")), "{host}: the reason names the measurement");
        }
        assert!(BUILTIN_HOSTS.iter().filter(|r| r.http1_only).all(|r| MEASURED_HTTP1.contains(&r.host.as_str())), "only where it was measured");
        assert!(CONNECT_TIMEOUT >= Duration::from_secs(20));
        let net = Net::new(false).unwrap();
        assert!(std::ptr::eq(net.client(true), &net.client_h1) && std::ptr::eq(net.client(false), &net.client));
    }
    /// Review 1: credentials do not follow a redirect to another host or from https to http.
    #[test]
    fn credentials_stay_behind_on_a_downgrade_or_another_host() {
        let headers = || {
            let mut h = HeaderMap::new();
            let mut secret = HeaderValue::from_static("Bearer s3cr3t");
            secret.set_sensitive(true);
            h.insert("authorization", secret);
            h.insert("x-api-key", HeaderValue::from_static("k"));
            let mut custom = HeaderValue::from_static("v");
            custom.set_sensitive(true);
            h.insert("x-windy-api-key", custom);
            h.insert("accept", HeaderValue::from_static("application/json"));
            h
        };
        let u = |s: &str| url::Url::parse(s).unwrap();
        for (from, to, kept) in [
            ("https://a.example/x", "https://a.example/y", 4),
            ("https://a.example/x", "http://a.example/y", 1),
            ("https://a.example/x", "https://b.example/y", 1),
            ("http://a.example/x", "http://a.example/y", 4),
        ] {
            let mut h = headers();
            strip_credentials_for_hop(&mut h, &u(from), &u(to));
            assert_eq!(h.len(), kept, "{from} -> {to}");
            assert!(h.contains_key("accept"));
        }
        assert!(secure_for_secrets(&u("https://a.example/"), false));
        assert!(!secure_for_secrets(&u("http://a.example/"), true));
        assert!(!secure_for_secrets(&u("http://127.0.0.1:9/"), false), "the loopback exception is for test cores only");
        assert!(secure_for_secrets(&u("http://127.0.0.1:9/"), true) && secure_for_secrets(&u("http://[::1]:9/"), true));
        assert!(!secure_for_secrets(&u("http://localhost:9/"), true), "a name could resolve elsewhere");
    }
    #[test]
    fn user_hosts_are_exact_and_public() {
        assert_eq!(normalize_user_host("https://Feeds.Example.ORG:443/rss", false).unwrap(), "feeds.example.org");
        for bad in ["*.co.uk", "*.github.io", "*.example.org", "10.1.2.3", "169.254.169.254", "localhost", "a.localhost", "::1", "intranet"] {
            assert!(normalize_user_host(bad, false).is_err(), "{bad}");
        }
        assert_eq!(normalize_user_host("127.0.0.1", true).unwrap(), "127.0.0.1", "test cores reach their mock");
        for (p, ok) in [("/bucket-a/", true), ("/bucket-c", true), ("/Published/", true), ("/a/b.c/", true), ("/", false), ("a/", false), ("/a//b", false), ("/../x", false), ("/a/%2F", false), ("", false), ("/a b/", false)] {
            assert_eq!(valid_path_prefix(p), ok, "{p}");
        }
        for r in BUILTIN_HOSTS.iter() {
            assert!(r.path_prefix.iter().all(|p| valid_path_prefix(p)), "{}", r.host);
        }
    }
    #[test]
    fn charset() {
        let latin1 = b"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><a>\xe4</a>";
        assert!(decode_text(latin1, None).contains('ä'));
        assert!(decode_text(b"\xc3\xa4", Some("text/plain; charset=utf-8")).contains('ä'));
        assert!(decode_text(b"\xe4", Some("text/plain; charset=windows-1252")).contains('ä'));
    }
}
