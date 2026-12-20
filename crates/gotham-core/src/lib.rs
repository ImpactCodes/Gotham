//! PROJECT GOTHAM core: database, network, secrets, search, graph, documents, backup.
//! `Core::dispatch(cmd, args)` implements the RPC contract in `src/core/contracts.ts`.

pub mod audit;
pub mod backup;
pub mod cases;
pub mod db;
pub mod docs;
pub mod error;
pub mod events;
pub mod graph;
pub mod index;
pub mod logs;
pub mod maintenance;
pub mod net;
pub mod news;
pub mod portable;
pub mod radio;
pub mod repo;
pub mod schema;
pub mod search;
pub mod secrets;
pub mod sys;
pub mod util;

pub use error::{CoreError, Result};
pub use net::{NetRequest, NetResponse, StaleReason, StreamEvent};
pub use secrets::{FileStore, KeyringStore, MemoryStore, SecretStore};
pub use tokio_util::sync::CancellationToken;

use parking_lot::RwLock;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub type OpenExternalFn = Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;

/// Options for [`Core::open_with`].
pub struct CoreOptions {
    pub data_dir: PathBuf,
    /// "tauri" or "devserver" (reported by system.info)
    pub runtime: String,
    /// Secret store; defaults to the Windows Credential Manager.
    pub secrets: Option<Arc<dyn SecretStore>>,
    /// Target folder for export.save; defaults to Downloads\Palantir GOTHAM.
    pub export_dir: Option<PathBuf>,
    /// Testing only: allow loopback/private addresses in net.fetch.
    pub allow_private_network: bool,
    /// Override how system.open_external / export.reveal open things (tests, Tauri opener).
    pub open_external: Option<OpenExternalFn>,
    /// Testing only: secret definitions instead of the built-in `secrets.json` (e.g. a token endpoint on a local mock).
    pub secret_defs: Option<Vec<secrets::SecretDef>>,
    /// Testing only: base address of a radio directory mock ("http://127.0.0.1:port") instead of the Radio Browser servers.
    pub radio_directory: Option<String>,
    /// Portable version: the data folder travels between PCs, so nothing may bind it to this one (EFS).
    pub portable: bool,
}

impl CoreOptions {
    pub fn new(data_dir: impl Into<PathBuf>) -> Self {
        CoreOptions {
            data_dir: data_dir.into(),
            runtime: "devserver".into(),
            secrets: None,
            export_dir: None,
            allow_private_network: false,
            open_external: None,
            secret_defs: None,
            radio_directory: None,
            portable: false,
        }
    }
}

/// Setting keys the core manages itself. `settings.*` neither reads nor writes them: the host allowlist and the hosts
/// of custom secrets only change through `net.allow_host`, `net.remove_host` and `secrets.bind_hosts`, which check
/// what they get (review 2); `core.*` holds internal state such as the case number counter.
pub const PROTECTED_SETTING_PREFIXES: &[&str] = &["net.", "secrets.", "core."];

pub fn is_protected_setting(key: &str) -> bool {
    let k = key.trim().to_ascii_lowercase();
    PROTECTED_SETTING_PREFIXES.iter().any(|p| k.starts_with(p))
}

fn refuse_protected(key: &str) -> Result<()> {
    if is_protected_setting(key) {
        return Err(CoreError::invalid(format!(
            "setting {key} is managed by the core (net.allow_host, net.remove_host, secrets.bind_hosts)"
        )));
    }
    Ok(())
}

pub struct Inner {
    pub data_dir: PathBuf,
    pub db: db::Db,
    pub schema: RwLock<Arc<schema::Schema>>,
    pub logs: Arc<logs::Logger>,
    pub secrets: Arc<dyn SecretStore>,
    pub net: net::Net,
    pub runtime: String,
    pub export_dir: Option<PathBuf>,
    pub open_external: Option<OpenExternalFn>,
    pub started_at: i64,
    /// Secret definitions in use (`secrets.json`, in tests possibly others).
    pub secret_defs: Vec<secrets::SecretDef>,
    /// Access tokens the core fetched (review 6). Only in memory, never sent to the UI.
    pub tokens: parking_lot::Mutex<std::collections::HashMap<String, net::Token>>,
    /// One token request at a time, so that parallel requests do not each fetch their own.
    pub token_fetch: tokio::sync::Mutex<()>,
    /// World radio: open streams and the directory servers (`radio.rs`).
    pub radio: radio::Radio,
    /// See [`CoreOptions::portable`].
    pub portable: bool,
}

/// Cheap to clone, Send + Sync.
#[derive(Clone)]
pub struct Core {
    pub(crate) inner: Arc<Inner>,
}

pub(crate) fn parse_args<T: DeserializeOwned>(cmd: &str, args: Value) -> Result<T> {
    let args = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(args).map_err(|e| CoreError::invalid(format!("{cmd}: invalid arguments: {e}")))
}

impl Core {
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Core> {
        Self::open_with(CoreOptions::new(data_dir.as_ref()))
    }

    pub fn open_with(opts: CoreOptions) -> Result<Core> {
        let data_dir = opts.data_dir.clone();
        std::fs::create_dir_all(&data_dir)?;
        std::fs::create_dir_all(data_dir.join("documents"))?;
        let logs = Arc::new(logs::Logger::new());
        logs.set_file(data_dir.join("logs"));
        let db = db::Db::open(&data_dir.join("gotham.db"))?;
        let schema = db.read(schema::Schema::load)?;
        let secrets: Arc<dyn SecretStore> = opts.secrets.unwrap_or_else(|| Arc::new(KeyringStore));
        let inner = Inner {
            data_dir,
            db,
            schema: RwLock::new(Arc::new(schema)),
            logs,
            secrets,
            net: net::Net::new(opts.allow_private_network)?,
            radio: radio::Radio::new(opts.allow_private_network, opts.radio_directory)?,
            runtime: opts.runtime,
            export_dir: opts.export_dir,
            open_external: opts.open_external,
            started_at: util::now_ms(),
            secret_defs: opts.secret_defs.unwrap_or_else(|| secrets::SECRET_DEFS.clone()),
            tokens: parking_lot::Mutex::new(std::collections::HashMap::new()),
            token_fetch: tokio::sync::Mutex::new(()),
            portable: opts.portable,
        };
        inner.logs.log("info", "core", &format!("opened data dir (schema v{})", db::SCHEMA_VERSION));
        Ok(Core { inner: Arc::new(inner) })
    }

    pub fn data_dir(&self) -> &Path {
        &self.inner.data_dir
    }

    pub fn log(&self, level: &str, scope: &str, message: &str) {
        self.inner.logs.log(level, scope, message);
    }

    pub fn redact(&self, s: &str) -> String {
        self.inner.logs.redact(s)
    }

    /// Run blocking work (all database access) on the blocking thread pool.
    pub(crate) async fn blocking<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&Inner) -> Result<T> + Send + 'static,
    {
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || f(&inner)).await.map_err(|e| CoreError::internal(format!("task failed: {e}")))?
    }

    /// Execute one RPC command.
    pub async fn dispatch(&self, cmd: &str, args: Value) -> Result<Value> {
        let res = self.dispatch_inner(cmd, args).await;
        if let Err(e) = &res
            && !matches!(e.code.as_str(), "not_found" | "invalid" | "forbidden_host" | "missing_secret" | "http_status" | "rate_limited" | "cancelled") {
                self.inner.logs.log("warn", cmd, &format!("{}: {}", e.code, e.message));
            }
        res
    }

    async fn dispatch_inner(&self, cmd: &str, args: Value) -> Result<Value> {
        macro_rules! blocking {
            ($f:expr) => {{
                let f = $f;
                self.blocking(move |i| f(i)).await
            }};
        }
        match cmd {
            // ── system
            "system.info" => blocking!(|i: &Inner| i.system_info()),
            "system.log" => {
                #[derive(Deserialize)]
                struct A {
                    level: String,
                    scope: String,
                    message: String,
                }
                let a: A = parse_args(cmd, args)?;
                self.inner.logs.log(&a.level, &a.scope, &a.message);
                Ok(Value::Null)
            }
            "system.logs" => {
                #[derive(Deserialize)]
                struct A {
                    limit: Option<usize>,
                }
                let a: A = parse_args(cmd, args)?;
                Ok(serde_json::to_value(self.inner.logs.recent(a.limit.unwrap_or(500).min(2000)))?)
            }
            "system.open_external" => {
                #[derive(Deserialize)]
                struct A {
                    url: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.open_external_url(&a.url))
            }
            "system.stats" => blocking!(|i: &Inner| i.stats()),

            // ── settings
            "settings.all" => blocking!(|i: &Inner| i.settings_all()),
            "settings.get" => {
                #[derive(Deserialize)]
                struct A {
                    key: String,
                }
                let a: A = parse_args(cmd, args)?;
                refuse_protected(&a.key)?;
                blocking!(move |i: &Inner| Ok(i.setting(&a.key)?.unwrap_or(Value::Null)))
            }
            "settings.set" => {
                #[derive(Deserialize)]
                struct A {
                    key: String,
                    value: Value,
                }
                let a: A = parse_args(cmd, args)?;
                refuse_protected(&a.key)?;
                blocking!(move |i: &Inner| i.set_setting(&a.key, &a.value).map(|_| Value::Null))
            }
            "settings.delete" => {
                #[derive(Deserialize)]
                struct A {
                    key: String,
                }
                let a: A = parse_args(cmd, args)?;
                refuse_protected(&a.key)?;
                blocking!(move |i: &Inner| i.delete_setting(&a.key).map(|_| Value::Null))
            }

            // ── secrets
            "secrets.set" => {
                #[derive(Deserialize)]
                struct A {
                    name: String,
                    value: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.secret_set(&a.name, &a.value).map(|_| Value::Null))
            }
            "secrets.status" => blocking!(|i: &Inner| i.secret_status()),
            "secrets.bind_hosts" => {
                #[derive(Deserialize)]
                struct A {
                    name: String,
                    hosts: Vec<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.bind_secret_hosts(&a.name, &a.hosts))
            }
            "secrets.delete" => {
                #[derive(Deserialize)]
                struct A {
                    name: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.secret_delete(&a.name).map(|_| Value::Null))
            }

            // ── net
            "net.fetch" => {
                let req: NetRequest = parse_args(cmd, args)?;
                Ok(serde_json::to_value(self.net_fetch(req).await?)?)
            }
            "net.allow_host" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    host: String,
                    #[serde(default)]
                    reason: String,
                    /// One path or a list; only addresses below them are allowed (see `HostRule::path_prefix`).
                    #[serde(default, deserialize_with = "net::one_or_many")]
                    path_prefix: Vec<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.allow_host_with(&a.host, &a.reason, &a.path_prefix).map(|_| Value::Null))
            }
            "net.allowed_hosts" => blocking!(|i: &Inner| {
                let rules = i.host_rules()?;
                let row = |r: &net::HostRule| {
                    let mut o = json!({ "host": r.host, "builtin": r.builtin, "reason": r.reason });
                    if !r.path_prefix.is_empty() {
                        o["pathPrefix"] = json!(r.path_prefix);
                    }
                    o
                };
                Ok(Value::Array(rules.iter().map(row).collect()))
            }),
            "net.remove_host" => {
                #[derive(Deserialize)]
                struct A {
                    host: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.remove_host(&a.host).map(|_| Value::Null))
            }
            "net.clear_cache" => blocking!(|i: &Inner| {
                let n = i.db.write(|c| Ok(c.execute("DELETE FROM http_cache", [])?))?;
                Ok(json!({ "removed": n }))
            }),

            // ── world radio (radio.rs): only stations the core looks up in the directory itself
            "radio.open" => {
                #[derive(Deserialize)]
                struct A {
                    uuid: String,
                }
                let a: A = parse_args(cmd, args)?;
                self.radio_open(&a.uuid).await
            }
            "radio.read" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    session: String,
                    min_bytes: Option<usize>,
                    max_bytes: Option<usize>,
                    wait_ms: Option<u64>,
                }
                let a: A = parse_args(cmd, args)?;
                let (min, max, wait) = Core::radio_read_limits(a.min_bytes, a.max_bytes, a.wait_ms);
                self.radio_read(&a.session, min, max, wait).await
            }
            "radio.close" => {
                #[derive(Deserialize)]
                struct A {
                    session: String,
                }
                let a: A = parse_args(cmd, args)?;
                Ok(json!({ "closed": self.radio_close(&a.session) }))
            }

            // ── repo
            "repo.list" => {
                let q: repo::ListQuery = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    Ok(Value::Array(i.db.read(|c| repo::list(c, &s, &q))?))
                })
            }
            "repo.count" => {
                #[derive(Deserialize)]
                struct A {
                    table: String,
                    #[serde(default, rename = "where")]
                    where_: Vec<Value>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    Ok(json!(i.db.read(|c| repo::count(c, &s, &a.table, &a.where_))?))
                })
            }
            "repo.get" => {
                #[derive(Deserialize)]
                struct A {
                    table: String,
                    id: Value,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    Ok(i.db.read(|c| repo::get(c, &s, &a.table, &a.id))?.map(Value::Object).unwrap_or(Value::Null))
                })
            }
            "repo.upsert" => {
                #[derive(Deserialize)]
                struct A {
                    table: String,
                    row: util::Obj,
                    actor: Option<String>,
                    group: Option<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    let row = i.db.write(|c| {
                        let tx = c.transaction()?;
                        let ctx = repo::Ctx::new(&s, a.actor.as_deref(), a.group.as_deref());
                        let r = repo::upsert(&tx, &ctx, &a.table, a.row)?;
                        tx.commit()?;
                        Ok(r)
                    })?;
                    Ok(Value::Object(row))
                })
            }
            "repo.upsert_many" => {
                #[derive(Deserialize)]
                struct A {
                    table: String,
                    rows: Vec<util::Obj>,
                    actor: Option<String>,
                    group: Option<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    let n = i.db.write(|c| {
                        let tx = c.transaction()?;
                        let ctx = repo::Ctx::new(&s, a.actor.as_deref(), a.group.as_deref());
                        let mut n = 0;
                        for r in a.rows {
                            repo::upsert(&tx, &ctx, &a.table, r)?;
                            n += 1;
                        }
                        tx.commit()?;
                        Ok(n)
                    })?;
                    Ok(json!({ "count": n }))
                })
            }
            "repo.delete" => {
                #[derive(Deserialize)]
                struct A {
                    table: String,
                    id: Value,
                    actor: Option<String>,
                    group: Option<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    let n = i.db.write(|c| {
                        let tx = c.transaction()?;
                        let ctx = repo::Ctx::new(&s, a.actor.as_deref(), a.group.as_deref());
                        let n = repo::delete(&tx, &ctx, &a.table, &a.id)?;
                        tx.commit()?;
                        Ok(n)
                    })?;
                    Ok(json!({ "deleted": n }))
                })
            }
            "repo.delete_where" => {
                #[derive(Deserialize)]
                struct A {
                    table: String,
                    #[serde(rename = "where")]
                    where_: Vec<Value>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    let n = i.db.write(|c| {
                        let tx = c.transaction()?;
                        let ctx = repo::Ctx::new(&s, Some("user"), None);
                        let n = repo::delete_where(&tx, &ctx, &a.table, &a.where_)?;
                        tx.commit()?;
                        Ok(n)
                    })?;
                    Ok(json!({ "deleted": n }))
                })
            }

            // ── audit
            "audit.undo" | "audit.redo" => {
                let undo = cmd == "audit.undo";
                blocking!(move |i: &Inner| {
                    let s = i.schema();
                    let label = i.db.write(|c| {
                        let tx = c.transaction()?;
                        let l = if undo { audit::undo(&tx, &s)? } else { audit::redo(&tx, &s)? };
                        tx.commit()?;
                        Ok(l)
                    })?;
                    Ok(label.map(|l| json!({ "label": l })).unwrap_or(Value::Null))
                })
            }

            // ── events / news / traffic
            "events.upsert_many" => {
                let a: events::UpsertArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| events::upsert_many(i, a))
            }
            "events.mark_seen" => {
                let a: events::SeenArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| events::mark_seen(i, a))
            }
            "events.query" => {
                let a: events::EventQuery = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| events::query(i, a))
            }
            "events.histogram" => {
                let a: events::HistArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| events::histogram(i, a))
            }
            "news.upsert_many" => {
                let a: news::UpsertArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| news::upsert_many(i, a))
            }
            "news.volume" => {
                let a: news::VolumeArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| news::volume(i, a))
            }
            "traffic.record_aviation" | "traffic.record_maritime" => {
                let a: news::TrafficRows = parse_args(cmd, args)?;
                let aviation = cmd == "traffic.record_aviation";
                blocking!(move |i: &Inner| news::record_traffic(i, aviation, a))
            }
            "traffic.aviation_track" => {
                #[derive(Deserialize)]
                struct A {
                    hex: String,
                    from: Option<i64>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| news::track(i, true, &a.hex, a.from))
            }
            "traffic.maritime_track" => {
                #[derive(Deserialize)]
                struct A {
                    mmsi: String,
                    from: Option<i64>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| news::track(i, false, &a.mmsi, a.from))
            }

            // ── search
            "search.query" => {
                let q: search::SearchQuery = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| Ok(serde_json::to_value(search::query(i, q)?)?))
            }
            "search.suggest" => {
                #[derive(Deserialize)]
                struct A {
                    prefix: String,
                    limit: Option<usize>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| search::suggest(i, &a.prefix, a.limit.unwrap_or(10)))
            }
            "search.rebuild" => blocking!(|i: &Inner| {
                let t = std::time::Instant::now();
                let s = i.schema();
                let n = i.db.write(|c| {
                    let tx = c.transaction()?;
                    let n = index::rebuild(&tx, &s)?;
                    tx.commit()?;
                    Ok(n)
                })?;
                Ok(json!({ "indexed": n, "tookMs": t.elapsed().as_millis() as i64 }))
            }),

            // ── documents
            "docs.import" => {
                let a: docs::ImportDocument = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| docs::import(i, a))
            }
            "docs.pages" => {
                let a: docs::DocRef = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| docs::pages(i, a))
            }
            "docs.file" => {
                let a: docs::DocRef = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| docs::file(i, a))
            }
            "docs.search_chunks" => {
                let a: docs::ChunkQuery = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| docs::search_chunks(i, a))
            }

            // ── graph & entities
            "graph.neighbors" => {
                let a: graph::NeighborArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| graph::neighbors(i, a))
            }
            "graph.shortest_path" => {
                let a: graph::PathArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| graph::shortest_path(i, a))
            }
            "graph.case" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    case_id: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| graph::case_graph(i, &a.case_id))
            }
            "entities.find_duplicates" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    entity_id: Option<String>,
                    limit: Option<usize>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| graph::find_duplicates(i, a.entity_id.as_deref(), a.limit.unwrap_or(50)))
            }
            "entities.merge" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    winner_id: String,
                    loser_id: String,
                    #[serde(default)]
                    force: bool,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| {
                    let m = graph::merge(i, &a.winner_id, &a.loser_id, a.force)?;
                    Ok(json!({ "mergeId": m.id, "kept": m.kept, "dropped": m.dropped }))
                })
            }
            "entities.unmerge" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    merge_id: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| graph::unmerge(i, &a.merge_id).map(|_| Value::Null))
            }

            // ── cases
            "cases.create" => {
                let a: cases::CreateArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| cases::create(i, a))
            }
            "cases.duplicate" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    case_id: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| cases::duplicate(i, &a.case_id))
            }
            "cases.export" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    case_id: String,
                    #[serde(default)]
                    include_documents: bool,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| cases::export(i, &a.case_id, a.include_documents))
            }
            "cases.import" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    data_base64: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| cases::import(i, &a.data_base64))
            }

            // ── maintenance
            "maintenance.prune" => {
                let a: maintenance::PruneArgs = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| maintenance::prune(i, a))
            }
            "maintenance.vacuum" => blocking!(|i: &Inner| maintenance::vacuum(i)),
            "maintenance.encrypt_at_rest" => {
                #[derive(Deserialize)]
                struct A {
                    enable: bool,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| maintenance::encrypt_at_rest(i, a.enable))
            }

            // ── backup
            "backup.create" => {
                #[derive(Deserialize)]
                struct A {
                    passphrase: Option<String>,
                    note: Option<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| backup::create(i, a.passphrase.as_deref(), a.note.as_deref()))
            }
            "backup.list" => blocking!(|i: &Inner| backup::list(i)),
            "backup.restore" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    file_name: String,
                    passphrase: Option<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| backup::restore(i, &a.file_name, a.passphrase.as_deref()))
            }
            "backup.delete" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    file_name: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| backup::delete(i, &a.file_name).map(|_| Value::Null))
            }

            // ── export
            "export.save" => {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct A {
                    file_name: String,
                    data_base64: Option<String>,
                    text: Option<String>,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.export_save(&a.file_name, a.data_base64.as_deref(), a.text.as_deref()))
            }
            "export.reveal" => {
                #[derive(Deserialize)]
                struct A {
                    path: String,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| i.export_reveal(&a.path).map(|_| Value::Null))
            }

            "bench.seed" => {
                #[derive(Deserialize)]
                struct A {
                    entities: usize,
                    relationships: usize,
                }
                let a: A = parse_args(cmd, args)?;
                blocking!(move |i: &Inner| maintenance::bench_seed(i, a.entities, a.relationships))
            }

            _ => Err(CoreError::not_found(format!("unknown command: {cmd}"))),
        }
    }
}

impl Inner {
    pub fn schema(&self) -> Arc<schema::Schema> {
        self.schema.read().clone()
    }

    pub fn reload_schema(&self) -> Result<()> {
        let s = self.db.read(schema::Schema::load)?;
        *self.schema.write() = Arc::new(s);
        Ok(())
    }

    pub fn setting(&self, key: &str) -> Result<Option<Value>> {
        use rusqlite::OptionalExtension;
        let raw: Option<String> = self.db.read(|c| {
            Ok(c.prepare_cached("SELECT value_json FROM application_settings WHERE key = ?")?
                .query_row([key], |r| r.get(0))
                .optional()?)
        })?;
        Ok(raw.map(|s| serde_json::from_str(&s).unwrap_or(Value::String(s))))
    }

    pub fn set_setting(&self, key: &str, value: &Value) -> Result<()> {
        if key.is_empty() || key.len() > 200 {
            return Err(CoreError::invalid("setting key must be 1–200 characters"));
        }
        let text = serde_json::to_string(value)?;
        if text.len() > 8 * 1024 * 1024 {
            return Err(CoreError::invalid("setting value too large (max 8 MiB)"));
        }
        self.db.write(|c| {
            c.prepare_cached(
                "INSERT INTO application_settings (key, value_json, updated_at) VALUES (?,?,?)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            )?
            .execute(rusqlite::params![key, text, util::now_ms()])?;
            Ok(())
        })
    }

    pub fn delete_setting(&self, key: &str) -> Result<()> {
        self.db.write(|c| {
            c.execute("DELETE FROM application_settings WHERE key = ?", [key])?;
            Ok(())
        })
    }

    pub fn settings_all(&self) -> Result<Value> {
        let rows: Vec<(String, String)> = self.db.read(|c| {
            let mut st = c.prepare("SELECT key, value_json FROM application_settings ORDER BY key")?;
            let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            Ok(rows)
        })?;
        let mut m = serde_json::Map::new();
        for (k, v) in rows.into_iter().filter(|(k, _)| !is_protected_setting(k)) {
            m.insert(k, serde_json::from_str(&v).unwrap_or(Value::String(v)));
        }
        Ok(Value::Object(m))
    }

    pub fn secret_def(&self, name: &str) -> Option<&secrets::SecretDef> {
        self.secret_defs.iter().find(|d| d.name == name)
    }

    /// Hosts a secret or token may be sent to (custom secrets: what `secrets.bind_hosts` stored).
    pub fn secret_hosts(&self, name: &str) -> Result<Vec<String>> {
        let Some(d) = self.secret_def(name) else { return Ok(vec![]) };
        if !d.custom {
            return Ok(d.hosts.clone());
        }
        let custom = self.setting(net::SETTING_CUSTOM_SECRET_HOSTS)?;
        Ok(secrets::bound_hosts(d, custom.as_ref()))
    }

    /// A stored secret (not a token the core derives from others).
    fn stored_secret_name(&self, name: &str) -> Result<String> {
        let name = name.trim().to_ascii_lowercase();
        match self.secret_def(&name) {
            None => Err(CoreError::invalid(format!("unknown secret name {name}"))),
            Some(d) if d.is_token() => Err(CoreError::invalid(format!(
                "{name} is an access token the core fetches itself; store {} instead",
                d.oauth.as_ref().map(|o| format!("{} and {}", o.client_id, o.client_secret)).unwrap_or_default()
            ))),
            Some(_) => Ok(name),
        }
    }

    /// Tokens fetched with this secret are no longer valid once it changes.
    fn forget_tokens_using(&self, secret: &str) {
        let names: Vec<String> = self
            .secret_defs
            .iter()
            .filter(|d| d.oauth.as_ref().is_some_and(|o| o.client_id == secret || o.client_secret == secret))
            .map(|d| d.name.clone())
            .collect();
        let mut tokens = self.tokens.lock();
        for n in names {
            tokens.remove(&n);
        }
    }

    /// Binds a custom secret (custom1..3) to hosts. Each host is normalised like a user host ("https://Api.Example.org/x"
    /// is "api.example.org"); wildcards, private, local and reserved addresses are refused. An empty list unbinds.
    pub fn bind_secret_hosts(&self, name: &str, hosts: &[String]) -> Result<Value> {
        let name = name.trim().to_ascii_lowercase();
        if !self.secret_def(&name).is_some_and(|d| d.custom) {
            return Err(CoreError::invalid(format!("{name} is not a custom secret (custom1 to custom3); built-in secrets have fixed hosts")));
        }
        if hosts.len() > 10 {
            return Err(CoreError::invalid("at most 10 hosts per secret"));
        }
        let mut list: Vec<String> = vec![];
        for h in hosts {
            let n = net::normalize_user_host(h, self.net.allow_private)?;
            if !list.contains(&n) {
                list.push(n);
            }
        }
        list.sort();
        let mut all = match self.setting(net::SETTING_CUSTOM_SECRET_HOSTS)? {
            Some(Value::Object(o)) => o,
            _ => serde_json::Map::new(),
        };
        if list.is_empty() {
            all.remove(&name);
        } else {
            all.insert(name.clone(), json!(list));
        }
        self.set_setting(net::SETTING_CUSTOM_SECRET_HOSTS, &Value::Object(all))?;
        self.logs.log("info", "secrets", &format!("secret {name} bound to {}", if list.is_empty() { "no host".to_string() } else { list.join(", ") }));
        Ok(json!({ "name": name, "hosts": list }))
    }

    pub fn secret_set(&self, name: &str, value: &str) -> Result<()> {
        let name = self.stored_secret_name(name)?;
        let v = value.trim();
        if v.is_empty() {
            return Err(CoreError::invalid("secret value is empty (use secrets.delete to remove it)"));
        }
        if v.len() > 8192 || v.chars().any(|c| c.is_control()) {
            return Err(CoreError::invalid("secret value is too long or contains control characters"));
        }
        self.secrets.set(&name, v)?;
        self.logs.register_secret(v);
        self.forget_tokens_using(&name);
        self.forget_cached_for_secret(&name)?;
        self.logs.log("info", "secrets", &format!("secret {name} stored"));
        Ok(())
    }

    pub fn secret_delete(&self, name: &str) -> Result<()> {
        let name = self.stored_secret_name(name)?;
        self.secrets.delete(&name)?;
        self.forget_tokens_using(&name);
        self.forget_cached_for_secret(&name)?;
        self.logs.log("info", "secrets", &format!("secret {name} deleted"));
        Ok(())
    }

    pub fn secret_status(&self) -> Result<Value> {
        let custom = self.setting(net::SETTING_CUSTOM_SECRET_HOSTS)?;
        let mut out = Vec::new();
        for d in self.secret_defs.iter().filter(|d| !d.is_token()) {
            let v = self.secrets.get(&d.name).unwrap_or(None);
            out.push(json!({
                "name": d.name,
                "present": v.as_deref().is_some_and(|s| !s.is_empty()),
                "hint": v.as_deref().and_then(secrets::hint),
                "hosts": secrets::bound_hosts(d, custom.as_ref()),
            }));
        }
        Ok(Value::Array(out))
    }
}
