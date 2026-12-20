//! Development bridge: exposes `Core::dispatch` over HTTP on 127.0.0.1:1421 so the UI can run in a
//! normal browser / Playwright. Not part of the shipped app.
//!
//! POST /rpc    {cmd, args} → {ok:true, result} | {ok:false, error}
//! POST /stream NetRequest  → upstream status, headers and raw streamed body
//! GET  /health

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Request, State};
use axum::http::{header, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use bytes::Bytes;
use gotham_core::{CancellationToken, Core, CoreError, CoreOptions, NetRequest, StreamEvent};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use tower_http::cors::{AllowOrigin, CorsLayer};

const ADDR: &str = "127.0.0.1:1421";
/// Another loopback port for a second instance (tests next to the shared bridge): GOTHAM_DEV_PORT=1436.
/// The UI always talks to 1421.
fn addr() -> String {
    match std::env::var("GOTHAM_DEV_PORT").ok().and_then(|p| p.trim().parse::<u16>().ok()) {
        Some(port) => format!("127.0.0.1:{port}"),
        None => ADDR.to_string(),
    }
}
const ORIGINS: &[&str] = &[
    "http://localhost:1420",
    "http://127.0.0.1:1420",
    "http://localhost:1430",
    "http://127.0.0.1:1430",
];

#[derive(Deserialize)]
struct RpcBody {
    cmd: String,
    #[serde(default)]
    args: Value,
}

async fn rpc(State(core): State<Core>, Json(body): Json<RpcBody>) -> Json<Value> {
    match core.dispatch(&body.cmd, body.args).await {
        Ok(result) => Json(json!({ "ok": true, "result": result })),
        Err(error) => Json(json!({ "ok": false, "error": error })),
    }
}

async fn health(State(core): State<Core>) -> Json<Value> {
    Json(json!({ "ok": true, "dataDir": core.data_dir().display().to_string() }))
}

fn error_response(status: StatusCode, e: &CoreError) -> Response {
    (status, Json(json!({ "ok": false, "error": e }))).into_response()
}

async fn stream(State(core): State<Core>, Json(req): Json<NetRequest>) -> Response {
    type Head = Result<(u16, std::collections::BTreeMap<String, String>), CoreError>;
    let (head_tx, head_rx) = tokio::sync::oneshot::channel::<Head>();
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Result<Bytes, std::io::Error>>();
    let cancel = CancellationToken::new();
    let c2 = cancel.clone();
    tokio::spawn(async move {
        let mut head_tx = Some(head_tx);
        let tx_cb = tx.clone();
        let cancel_cb = c2.clone();
        let res = core
            .stream_http(req, c2, |ev| match ev {
                StreamEvent::Head { status, headers } => {
                    if let Some(h) = head_tx.take() {
                        let _ = h.send(Ok((status, headers)));
                    }
                }
                StreamEvent::Chunk(b) => {
                    if tx_cb.send(Ok(b)).is_err() {
                        cancel_cb.cancel(); // client went away
                    }
                }
                StreamEvent::End => {}
            })
            .await;
        if let Err(e) = res {
            match head_tx.take() {
                Some(h) => {
                    let _ = h.send(Err(e));
                }
                None => {
                    let _ = tx.send(Err(std::io::Error::other(e.message)));
                }
            }
        }
    });
    let guard = cancel.clone().drop_guard();
    match head_rx.await {
        Ok(Ok((status, headers))) => {
            let body = Body::from_stream(futures_util::stream::unfold((rx, guard), |(mut rx, g)| async move {
                rx.recv().await.map(|item| (item, (rx, g)))
            }));
            let mut resp = Response::new(body);
            *resp.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
            for (k, v) in headers {
                if matches!(k.as_str(), "content-length" | "content-encoding" | "transfer-encoding" | "connection" | "keep-alive" | "set-cookie")
                    || k.starts_with("access-control-")
                {
                    continue;
                }
                if let (Ok(n), Ok(val)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(&v)) {
                    resp.headers_mut().append(n, val);
                }
            }
            resp
        }
        Ok(Err(e)) => error_response(StatusCode::BAD_GATEWAY, &e),
        Err(_) => error_response(StatusCode::INTERNAL_SERVER_ERROR, &CoreError::internal("stream task ended unexpectedly")),
    }
}

/// Reject requests whose Host header is not localhost/127.0.0.1 (DNS rebinding protection).
async fn host_guard(req: Request, next: Next) -> Response {
    let host = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let name = host.rsplit_once(':').map(|(h, _)| h).unwrap_or(host);
    if !matches!(name, "localhost" | "127.0.0.1") {
        return (StatusCode::FORBIDDEN, "forbidden host").into_response();
    }
    next.run(req).await
}

fn data_dir() -> PathBuf {
    match std::env::var("GOTHAM_DATA_DIR") {
        Ok(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join(".devdata"),
    }
}

#[tokio::main]
async fn main() {
    let dir = data_dir();
    let _ = std::fs::create_dir_all(&dir);
    let dir = std::fs::canonicalize(&dir).unwrap_or(dir);
    let dir = PathBuf::from(dir.display().to_string().trim_start_matches(r"\\?\"));
    let mut opts = CoreOptions::new(&dir);
    opts.runtime = "devserver".into();
    let core = match Core::open_with(opts) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("gotham-dev: cannot open data dir {}: {e}", dir.display());
            std::process::exit(1);
        }
    };
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(ORIGINS.iter().map(|o| HeaderValue::from_static(o))))
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([header::CONTENT_TYPE])
        .expose_headers(tower_http::cors::Any)
        .max_age(std::time::Duration::from_secs(600));
    let app = Router::new()
        .route("/rpc", post(rpc))
        .route("/stream", post(stream))
        .route("/health", get(health))
        .layer(DefaultBodyLimit::max(256 * 1024 * 1024))
        .layer(cors)
        .layer(middleware::from_fn(host_guard))
        .with_state(core.clone());
    let addr = addr();
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("gotham-dev: cannot bind {addr}: {e}");
            std::process::exit(1);
        }
    };
    println!("gotham-dev listening on http://{addr} (data: {})", dir.display());
    core.log("info", "devserver", &format!("listening on {addr}"));
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    if let Err(e) = axum::serve(listener, app).with_graceful_shutdown(shutdown).await {
        eprintln!("gotham-dev: server error: {e}");
    }
}
