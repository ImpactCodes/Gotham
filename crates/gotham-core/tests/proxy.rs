//! Review 8 (docs/review/review-nacht.md): the core never sends through a proxy from the environment or the system.
//! A proxy resolves names itself; the SSRF guard (`GuardedResolver`) would not see them. Own test binary, because the
//! proxy variables are set for the whole process.

use gotham_core::{Core, CoreOptions, MemoryStore};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Answers every request with `body` and counts them.
async fn server(body: &'static str) -> (u16, Arc<AtomicUsize>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { break };
            let h = h.clone();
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
                h.fetch_add(1, Ordering::SeqCst);
                let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (port, hits)
}

#[tokio::test]
async fn r8_no_proxy_from_the_environment() {
    let (proxy_port, proxy_hits) = server("via proxy").await;
    let (port, hits) = server("direct").await;
    let proxy = format!("http://127.0.0.1:{proxy_port}");
    // SAFETY: this test binary has a single test, nothing else reads the environment at the same time.
    unsafe {
        for var in ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] {
            std::env::set_var(var, &proxy);
        }
        std::env::remove_var("NO_PROXY");
        std::env::remove_var("no_proxy");
    }
    let dir = tempfile::tempdir().unwrap();
    let mut opts = CoreOptions::new(dir.path().join("data"));
    opts.secrets = Some(Arc::new(MemoryStore::default()));
    opts.allow_private_network = true;
    let core = Core::open_with(opts).unwrap();
    core.dispatch("net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock" })).await.unwrap();
    let r = core.dispatch("net.fetch", json!({ "url": format!("http://127.0.0.1:{port}/x"), "retries": 0 })).await.unwrap();
    assert_eq!(r["body"], "direct");
    assert_eq!((hits.load(Ordering::SeqCst), proxy_hits.load(Ordering::SeqCst)), (1, 0));
}
