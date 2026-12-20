//! Secret storage (Windows Credential Manager via `keyring`, in the portable version a file in the data folder) behind
//! a trait so tests can use memory. Secrets never leave Rust: commands only report presence, a short hint and the bound hosts.

use crate::error::{CoreError, Result};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

pub const SERVICE: &str = "Palantir GOTHAM";

pub trait SecretStore: Send + Sync {
    fn get(&self, name: &str) -> Result<Option<String>>;
    fn set(&self, name: &str, value: &str) -> Result<()>;
    fn delete(&self, name: &str) -> Result<()>;
}

/// Windows Credential Manager (generic credentials, target "<name>.Palantir GOTHAM").
pub struct KeyringStore;

fn kr_err(e: keyring::Error) -> CoreError {
    CoreError::new("io", format!("credential store: {e}"))
}

impl SecretStore for KeyringStore {
    fn get(&self, name: &str) -> Result<Option<String>> {
        let entry = keyring::Entry::new(SERVICE, name).map_err(kr_err)?;
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(kr_err(e)),
        }
    }
    fn set(&self, name: &str, value: &str) -> Result<()> {
        keyring::Entry::new(SERVICE, name).map_err(kr_err)?.set_password(value).map_err(kr_err)
    }
    fn delete(&self, name: &str) -> Result<()> {
        match keyring::Entry::new(SERVICE, name).map_err(kr_err)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(kr_err(e)),
        }
    }
}

/// In-memory store for tests and the bench data dir.
#[derive(Default)]
pub struct MemoryStore(Mutex<HashMap<String, String>>);

impl SecretStore for MemoryStore {
    fn get(&self, name: &str) -> Result<Option<String>> {
        Ok(self.0.lock().get(name).cloned())
    }
    fn set(&self, name: &str, value: &str) -> Result<()> {
        self.0.lock().insert(name.into(), value.into());
        Ok(())
    }
    fn delete(&self, name: &str) -> Result<()> {
        self.0.lock().remove(name);
        Ok(())
    }
}

/// Note at the top of the key file of the portable version, so nobody mistakes it for something harmless.
pub const FILE_STORE_NOTICE: &str = "Diese Datei enthält die API-Schlüssel von Palantir GOTHAM Portable im KLARTEXT (ohne Passwort, \
     Entscheidung des Nutzers). Den Ordner nur auf verschlüsselten Datenträgern (z. B. VeraCrypt) aufbewahren und nicht weitergeben.";

#[derive(Serialize, Deserialize, Default)]
struct SecretFile {
    #[serde(rename = "hinweis", default)]
    notice: String,
    #[serde(default)]
    secrets: BTreeMap<String, String>,
}

/// Secrets in a JSON file in the data folder (portable version). Plain text by the user's decision: the folder lives
/// on an encrypted drive. Every change replaces the file atomically (temporary file, flush, rename), so a crash or a
/// pulled stick leaves either the old or the new file, never a half-written one. A damaged file is reported, never
/// overwritten, so that the remaining keys are not lost.
pub struct FileStore {
    path: PathBuf,
    /// Loaded on first use; `None` until then.
    cache: Mutex<Option<BTreeMap<String, String>>>,
}

impl FileStore {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        FileStore { path: path.into(), cache: Mutex::new(None) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn load(&self) -> Result<BTreeMap<String, String>> {
        match std::fs::read(&self.path) {
            // Only line and column: serde's own message may quote a value from the file.
            Ok(bytes) => serde_json::from_slice::<SecretFile>(&bytes).map(|f| f.secrets).map_err(|e| {
                CoreError::io(format!("key file {} is damaged (line {}, column {})", self.path.display(), e.line(), e.column()))
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(CoreError::io(format!("key file {} cannot be read: {e}", self.path.display()))),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut BTreeMap<String, String>) -> Result<T>) -> Result<T> {
        let mut cache = self.cache.lock();
        if cache.is_none() {
            *cache = Some(self.load()?);
        }
        f(cache.as_mut().expect("loaded above"))
    }

    fn write(&self, secrets: &BTreeMap<String, String>) -> Result<()> {
        use std::io::Write;
        let file = SecretFile { notice: FILE_STORE_NOTICE.into(), secrets: secrets.clone() };
        let json = serde_json::to_vec_pretty(&file).map_err(|e| CoreError::internal(format!("key file: {e}")))?;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension(format!("json.tmp-{}", std::process::id()));
        let written = (|| -> std::io::Result<()> {
            let mut f = std::fs::File::create(&tmp)?;
            f.write_all(&json)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, &self.path)
        })();
        if let Err(e) = written {
            let _ = std::fs::remove_file(&tmp);
            return Err(CoreError::io(format!("key file {} cannot be written: {e}", self.path.display())));
        }
        Ok(())
    }

    /// Applies a change to a copy and keeps it only once the file was written.
    fn update(&self, change: impl FnOnce(&mut BTreeMap<String, String>) -> bool) -> Result<()> {
        self.with(|current| {
            let mut next = current.clone();
            if change(&mut next) {
                self.write(&next)?;
                *current = next;
            }
            Ok(())
        })
    }
}

impl SecretStore for FileStore {
    fn get(&self, name: &str) -> Result<Option<String>> {
        self.with(|s| Ok(s.get(name).cloned()))
    }
    fn set(&self, name: &str, value: &str) -> Result<()> {
        self.update(|s| s.insert(name.to_string(), value.to_string()).as_deref() != Some(value))
    }
    fn delete(&self, name: &str) -> Result<()> {
        self.update(|s| s.remove(name).is_some())
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct SecretDef {
    pub name: String,
    pub hosts: Vec<String>,
    #[serde(default)]
    pub custom: bool,
    /// An access token the core fetches itself (OAuth2 client credentials) and keeps in memory. It is no stored
    /// secret: not listed by `secrets.status`, not settable, and sent like a secret only to `hosts`.
    #[serde(default)]
    pub oauth: Option<OAuthDef>,
}

/// Where and with which stored secrets an access token is fetched.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthDef {
    pub token_url: String,
    /// Names of the stored secrets that go into the token request; they must be bound to the host of `token_url`.
    pub client_id: String,
    pub client_secret: String,
}

impl SecretDef {
    pub fn is_token(&self) -> bool {
        self.oauth.is_some()
    }
}

pub static SECRET_DEFS: LazyLock<Vec<SecretDef>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../secrets.json")).expect("secrets.json is valid"));

pub fn def(name: &str) -> Option<&'static SecretDef> {
    SECRET_DEFS.iter().find(|d| d.name == name)
}

/// Last 4 characters for values of at least 12 characters, otherwise nothing.
pub fn hint(value: &str) -> Option<String> {
    let n = value.chars().count();
    if n >= 12 { Some(value.chars().skip(n - 4).collect()) } else { None }
}

/// Hosts bound to a secret; custom1..3 come from the setting `secrets.custom_hosts`
/// (either `{ "custom1": ["host", …] }` or `{ "custom1": "host" }`), written by `secrets.bind_hosts`.
pub fn bound_hosts(d: &SecretDef, custom_setting: Option<&serde_json::Value>) -> Vec<String> {
    if !d.custom {
        return d.hosts.clone();
    }
    let Some(v) = custom_setting.and_then(|s| s.get(&d.name)) else { return vec![] };
    let list: Vec<String> = match v {
        serde_json::Value::String(s) => s.split([',', ' ']).map(|x| x.to_string()).collect(),
        serde_json::Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
        _ => vec![],
    };
    list.into_iter()
        .map(|h| h.trim().trim_end_matches('.').to_ascii_lowercase())
        .filter(|h| !h.is_empty() && !h.contains('/') && !h.contains('*'))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_store_reads_writes_and_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let store = FileStore::new(&path);
        assert_eq!(store.get("windy").unwrap(), None, "no file yet means no keys");
        assert!(!path.exists(), "reading must not create the file");
        store.set("windy", "value-one").unwrap();
        store.set("geoapify", "value-two").unwrap();
        // a fresh store sees what the first one wrote
        let again = FileStore::new(&path);
        assert_eq!(again.get("windy").unwrap().as_deref(), Some("value-one"));
        assert_eq!(again.get("geoapify").unwrap().as_deref(), Some("value-two"));
        again.delete("windy").unwrap();
        again.delete("missing").unwrap();
        assert_eq!(FileStore::new(&path).get("windy").unwrap(), None);
        assert_eq!(FileStore::new(&path).get("geoapify").unwrap().as_deref(), Some("value-two"));
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("KLARTEXT") && text.contains("VeraCrypt"), "the file warns about plain text");
    }

    #[test]
    fn file_store_replaces_atomically() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        let store = FileStore::new(&path);
        store.set("windy", "first").unwrap();
        store.set("windy", "second").unwrap();
        let names: Vec<String> =
            std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["secrets.json"], "no temporary file is left behind");
        // A write that fails keeps the old file and the old value in memory.
        std::fs::create_dir(path.with_extension(format!("json.tmp-{}", std::process::id()))).unwrap();
        assert!(store.set("windy", "third").is_err());
        assert_eq!(store.get("windy").unwrap().as_deref(), Some("second"));
        assert_eq!(FileStore::new(&path).get("windy").unwrap().as_deref(), Some("second"));
    }

    #[test]
    fn damaged_file_is_reported_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("secrets.json");
        std::fs::write(&path, r#"{"secrets": {"windy": 12345678901234}}"#).unwrap();
        let store = FileStore::new(&path);
        let err = store.get("windy").unwrap_err();
        assert!(!err.message.contains("12345678901234"), "the error must not quote the file: {}", err.message);
        assert!(store.set("geoapify", "x-value").is_err(), "a damaged file is not replaced");
        assert!(std::fs::read_to_string(&path).unwrap().contains("12345678901234"));
    }
}
