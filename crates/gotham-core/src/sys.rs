//! System information, statistics, external links and exports.

use crate::error::{CoreError, Result};
use crate::util::{b64_decode, sanitize_file_name};
use crate::Inner;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[cfg(windows)]
fn memory() -> (u64, u64, u64) {
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    // SAFETY: plain Win32 calls writing into correctly sized, zero-initialised structs.
    unsafe {
        let mut ms: MEMORYSTATUSEX = std::mem::zeroed();
        ms.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        let (total, used) = if GlobalMemoryStatusEx(&mut ms) != 0 { (ms.ullTotalPhys, ms.ullTotalPhys - ms.ullAvailPhys) } else { (0, 0) };
        let mut pmc: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
        pmc.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
        let proc_mem = if K32GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb) != 0 { pmc.WorkingSetSize as u64 } else { 0 };
        (total, used, proc_mem)
    }
}
/// Value of a "Name:   123 kB" line in /proc/meminfo or /proc/<pid>/status, in bytes.
#[cfg(any(target_os = "linux", test))]
fn proc_kb(text: &str, name: &str) -> Option<u64> {
    let line = text.lines().find(|l| l.strip_prefix(name).is_some_and(|rest| rest.starts_with(':')))?;
    let kb: u64 = line.split(':').nth(1)?.split_whitespace().next()?.parse().ok()?;
    Some(kb * 1024)
}

/// Linux (development and tests; the shipped app runs on Windows): (total, used, this process) in bytes.
#[cfg(target_os = "linux")]
fn memory() -> (u64, u64, u64) {
    let meminfo = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let total = proc_kb(&meminfo, "MemTotal").unwrap_or(0);
    // MemAvailable is what the kernel says a new program could get; MemFree alone ignores the page cache
    let available = proc_kb(&meminfo, "MemAvailable").or_else(|| proc_kb(&meminfo, "MemFree")).unwrap_or(0);
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    (total, total.saturating_sub(available), proc_kb(&status, "VmRSS").unwrap_or(0))
}

#[cfg(not(any(windows, target_os = "linux")))]
fn memory() -> (u64, u64, u64) {
    (0, 0, 0)
}

/// FILE_ATTRIBUTE_ENCRYPTED on a path (Windows EFS).
pub fn is_encrypted(p: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        std::fs::metadata(p).map(|m| m.file_attributes() & 0x4000 != 0).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        let _ = p;
        false
    }
}

fn file_size(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

pub fn db_size(db: &Path) -> u64 {
    let wal = PathBuf::from(format!("{}-wal", db.display()));
    file_size(db) + file_size(&wal)
}

impl Inner {
    pub fn system_info(&self) -> Result<Value> {
        let (total, used, proc_mem) = memory();
        let db_path = self.db.path().to_path_buf();
        let os = format!("{} {}", std::env::consts::OS, std::env::consts::ARCH);
        Ok(json!({
            "appVersion": env!("CARGO_PKG_VERSION"),
            "dataDir": self.data_dir.display().to_string(),
            "dbPath": db_path.display().to_string(),
            "dbSizeBytes": db_size(&db_path),
            "schemaVersion": crate::db::SCHEMA_VERSION,
            "runtime": self.runtime,
            "portable": self.portable,
            "os": os,
            "cpuCount": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
            "memTotalMb": total / 1_048_576,
            "memUsedMb": used / 1_048_576,
            "processMemMb": proc_mem / 1_048_576,
            "encryptedAtRest": is_encrypted(&db_path),
            "startedAt": self.started_at,
        }))
    }

    pub fn stats(&self) -> Result<Value> {
        let mut tables: Vec<&str> = crate::schema::TABLES.to_vec();
        tables.extend(["document_pages", "document_chunks", "aviation_records", "maritime_records", "http_cache", "search_docs", "application_settings"]);
        self.db.read(|c| {
            let mut out = Vec::new();
            for t in tables {
                let n: i64 = c.query_row(&format!("SELECT count(*) FROM \"{t}\""), [], |r| r.get(0))?;
                out.push(json!({ "table": t, "rows": n }));
            }
            Ok(Value::Array(out))
        })
    }

    pub fn open_external_url(&self, raw: &str) -> Result<Value> {
        let u = url::Url::parse(raw.trim()).map_err(|e| CoreError::invalid(format!("invalid URL: {e}")))?;
        match u.scheme() {
            "http" | "https" => {
                if u.host_str().is_none() {
                    return Err(CoreError::invalid("URL has no host"));
                }
            }
            "mailto" | "tel" => {}
            s => return Err(CoreError::invalid(format!("scheme {s} cannot be opened (http, https, mailto, tel only)"))),
        }
        let s = u.as_str().to_string();
        match &self.open_external {
            Some(f) => f(&s)?,
            None => open::that_detached(&s).map_err(|e| CoreError::io(format!("could not open the default handler: {e}")))?,
        }
        Ok(Value::Null)
    }

    pub fn export_dir(&self) -> PathBuf {
        if let Some(d) = &self.export_dir {
            return d.clone();
        }
        match dirs::download_dir() {
            Some(d) => d.join("Palantir GOTHAM"),
            None => self.data_dir.join("exports"),
        }
    }

    pub fn export_save(&self, file_name: &str, data_b64: Option<&str>, text: Option<&str>) -> Result<Value> {
        let bytes = match (data_b64, text) {
            (Some(b), _) => b64_decode(b)?,
            (None, Some(t)) => t.as_bytes().to_vec(),
            (None, None) => return Err(CoreError::invalid("export.save needs dataBase64 or text")),
        };
        let dir = self.export_dir();
        std::fs::create_dir_all(&dir)?;
        let name = sanitize_file_name(file_name);
        let p = Path::new(&name);
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("export").to_string();
        let ext = p.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
        for n in 0..10_000 {
            let candidate = if n == 0 { dir.join(&name) } else { dir.join(format!("{stem} ({n}){ext}")) };
            match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
                Ok(mut f) => {
                    use std::io::Write;
                    f.write_all(&bytes)?;
                    f.sync_all()?;
                    self.logs.log("info", "export", &format!("saved {}", candidate.display()));
                    return Ok(json!({ "path": candidate.display().to_string() }));
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            }
        }
        Err(CoreError::conflict("too many files with this name"))
    }

    /// Show a file in Explorer; only inside the export folder or the data directory.
    pub fn export_reveal(&self, path: &str) -> Result<()> {
        let p = std::fs::canonicalize(path).map_err(|_| CoreError::not_found("file not found"))?;
        let allowed = [self.export_dir(), self.data_dir.clone()];
        let ok = allowed.iter().filter_map(|d| std::fs::canonicalize(d).ok()).any(|d| p.starts_with(&d));
        if !ok {
            return Err(CoreError::invalid("only exported files or files in the data folder can be revealed"));
        }
        if let Some(f) = &self.open_external {
            return f(&p.display().to_string());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let disp = p.display().to_string();
            let disp = disp.strip_prefix(r"\\?\").unwrap_or(&disp).to_string();
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{}\"", disp.replace('"', "")))
                .spawn()
                .map_err(|e| CoreError::io(format!("explorer: {e}")))?;
            Ok(())
        }
        #[cfg(not(windows))]
        {
            open::that_detached(p.parent().unwrap_or(&p)).map_err(|e| CoreError::io(e.to_string()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proc_values() {
        let meminfo = "MemTotal:       16303412 kB\nMemFree:          812000 kB\nMemAvailable:    9000000 kB\nSwapTotal: 0 kB\n";
        assert_eq!(proc_kb(meminfo, "MemTotal"), Some(16_303_412 * 1024));
        assert_eq!(proc_kb(meminfo, "MemAvailable"), Some(9_000_000 * 1024));
        assert_eq!(proc_kb(meminfo, "Mem"), None, "whole names only");
        assert_eq!(proc_kb("VmRSS:\t   52340 kB\n", "VmRSS"), Some(52_340 * 1024));
        assert_eq!(proc_kb("", "MemTotal"), None);
    }
    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn memory_is_reported() {
        let (total, used, process) = memory();
        assert!(total > 0 && used > 0 && used <= total && process > 0, "{total} {used} {process}");
    }
}
