//! In-memory ring buffer plus a rotating log file with redaction of secret-looking values.

use parking_lot::Mutex;
use regex::Regex;
use serde::Serialize;
use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::sync::LazyLock;

const RING: usize = 2000;
const MAX_FILE: u64 = 4 * 1024 * 1024;
const KEEP_FILES: usize = 3;

#[derive(Debug, Clone, Serialize)]
pub struct LogEntry {
    pub at: i64,
    pub level: String,
    pub scope: String,
    pub message: String,
}

pub struct Logger {
    ring: Mutex<VecDeque<LogEntry>>,
    file: Mutex<Option<(PathBuf, Option<std::fs::File>, u64)>>,
    /// Exact secret values seen at runtime (substituted into requests); always masked.
    known: Mutex<Vec<String>>,
}

static PATTERNS: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    vec![
        (Regex::new(r"sk-ant-[A-Za-z0-9_\-]{4,}").unwrap(), "sk-ant-***"),
        (Regex::new(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=\-]{8,}").unwrap(), "$1 ***"),
        (
            Regex::new(
                r#"(?i)\b((?:api[_-]?key|apikey|access[_-]?key|key|token|access_token|refresh_token|id_token|client_secret|secret|password|passwd|pwd|appname|auth|authorization|signature|sig|x-api-key|x-goog-api-key)\s*[=:]\s*"?)([^&\s"',;}]{3,})"#,
            )
            .unwrap(),
            "$1***",
        ),
    ]
});

/// Redact secret-looking substrings (`sk-ant-…`, `key=…`, `token=…`, bearer tokens).
pub fn redact_patterns(s: &str) -> String {
    let mut out = s.to_string();
    for (re, rep) in PATTERNS.iter() {
        if re.is_match(&out) {
            out = re.replace_all(&out, *rep).into_owned();
        }
    }
    out
}

impl Default for Logger {
    fn default() -> Self {
        Self::new()
    }
}

impl Logger {
    pub fn new() -> Self {
        Self { ring: Mutex::new(VecDeque::with_capacity(RING)), file: Mutex::new(None), known: Mutex::new(Vec::new()) }
    }

    pub fn set_file(&self, dir: PathBuf) {
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("gotham.log");
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let f = std::fs::OpenOptions::new().create(true).append(true).open(&path).ok();
        *self.file.lock() = Some((path, f, size));
    }

    /// Register an exact secret value so it is masked wherever it appears.
    pub fn register_secret(&self, value: &str) {
        if value.len() < 4 {
            return;
        }
        let mut k = self.known.lock();
        if !k.iter().any(|v| v == value) {
            k.push(value.to_string());
            if k.len() > 256 {
                k.remove(0);
            }
        }
    }

    pub fn redact(&self, s: &str) -> String {
        let mut out = s.to_string();
        for v in self.known.lock().iter() {
            if out.contains(v.as_str()) {
                out = out.replace(v.as_str(), "***");
            }
            // also catch the URL-encoded form
            let enc: String = url::form_urlencoded::byte_serialize(v.as_bytes()).collect();
            if enc != *v && out.contains(enc.as_str()) {
                out = out.replace(enc.as_str(), "***");
            }
        }
        redact_patterns(&out)
    }

    pub fn log(&self, level: &str, scope: &str, message: &str) {
        let level = match level {
            "warn" | "error" | "info" | "debug" => level,
            _ => "info",
        };
        let entry = LogEntry {
            at: crate::util::now_ms(),
            level: level.to_string(),
            scope: self.redact(&truncate(scope, 64)),
            message: self.redact(&truncate(message, 4000)),
        };
        {
            let mut r = self.ring.lock();
            if r.len() >= RING {
                r.pop_front();
            }
            r.push_back(entry.clone());
        }
        self.write_file(&entry);
        if cfg!(debug_assertions) && level != "debug" {
            eprintln!("[{}] {}: {}", entry.level, entry.scope, entry.message);
        }
    }

    fn write_file(&self, e: &LogEntry) {
        let mut guard = self.file.lock();
        let Some((path, file, size)) = guard.as_mut() else { return };
        let ts = chrono::DateTime::from_timestamp_millis(e.at)
            .map(|d| d.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
            .unwrap_or_default();
        let line = format!("{ts} {:5} [{}] {}\n", e.level.to_uppercase(), e.scope, e.message.replace('\n', " "));
        if *size + line.len() as u64 > MAX_FILE {
            *file = None;
            for i in (1..KEEP_FILES).rev() {
                let from = path.with_extension(format!("log.{i}"));
                let to = path.with_extension(format!("log.{}", i + 1));
                let _ = std::fs::rename(&from, &to);
            }
            let _ = std::fs::rename(&*path, path.with_extension("log.1"));
            *file = std::fs::OpenOptions::new().create(true).append(true).open(&*path).ok();
            *size = 0;
        }
        if let Some(f) = file.as_mut()
            && f.write_all(line.as_bytes()).is_ok() {
                *size += line.len() as u64;
            }
    }

    /// Release the file handle (needed before encrypting or swapping the data directory).
    pub fn close_file(&self) -> Option<PathBuf> {
        let mut g = self.file.lock();
        let dir = g.as_ref().and_then(|(p, _, _)| p.parent().map(|d| d.to_path_buf()));
        *g = None;
        dir
    }

    pub fn recent(&self, limit: usize) -> Vec<LogEntry> {
        let r = self.ring.lock();
        let n = r.len();
        r.iter().skip(n.saturating_sub(limit)).cloned().collect()
    }
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts() {
        let l = Logger::new();
        l.register_secret("supersecretvalue123");
        let s = l.redact("GET https://x/?api_key=abcdef123&q=1 Authorization: Bearer abcdefghijkl sk-ant-api03-XYZ supersecretvalue123");
        assert!(!s.contains("abcdef123"), "{s}");
        assert!(!s.contains("abcdefghijkl"), "{s}");
        assert!(!s.contains("XYZ"), "{s}");
        assert!(!s.contains("supersecretvalue123"), "{s}");
        assert!(s.contains("q=1"));
    }
}
