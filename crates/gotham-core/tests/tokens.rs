//! Review 6 (docs/review/review-nacht.md): access tokens (OAuth2 client credentials) are fetched, kept and masked by the core.
//! Runs against a local mock with a token definition of its own, given through `CoreOptions::secret_defs`.

mod common;
use common::*;
use serde_json::{json, Value};

fn route_token(path: &str, hit: u32, request: &str) -> Reply {
    match path {
        "/token" => {
            let body = request.split("\r\n\r\n").nth(1).unwrap_or("");
            let form: Vec<(String, String)> = url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
            let expected = [("grant_type".to_string(), "client_credentials".to_string()), ("client_id".into(), "client-id".into()), ("client_secret".into(), "client-secret".into())];
            if form != expected {
                return (401, String::new(), "application/json", br#"{"error":"invalid_client"}"#.to_vec());
            }
            (200, String::new(), "application/json", format!(r#"{{"access_token":"tok-geheim-{hit}","expires_in":1800,"token_type":"Bearer"}}"#).into_bytes())
        }
        "/states" => {
            let auth = request.lines().find_map(|l| l.to_ascii_lowercase().starts_with("authorization:").then(|| l[14..].trim().to_string())).unwrap_or_default();
            // the first token is revoked after two uses, later ones stay valid
            if auth == "Bearer tok-geheim-1" && hit <= 2 || auth.starts_with("Bearer tok-geheim-") && auth != "Bearer tok-geheim-1" {
                ok(r#"{"states":[]}"#)
            } else {
                (401, String::new(), "text/plain", format!("unauthorized {auth}").into_bytes())
            }
        }
        _ => (404, String::new(), "text/plain", b"nope".to_vec()),
    }
}

#[tokio::test]
async fn r6_access_tokens_are_fetched_and_kept_in_the_core() {
    let (base, seen) = mock(route_token).await;
    let mut defs: Vec<Value> = serde_json::from_str(include_str!("../secrets.json")).unwrap();
    defs.push(json!({ "name": "test_token", "hosts": ["127.0.0.1"], "oauth": { "tokenUrl": format!("{base}/token"), "clientId": "custom1", "clientSecret": "custom2" } }));
    let e = env_opts(true, |o| o.secret_defs = Some(serde_json::from_value(Value::Array(defs)).unwrap()));
    let c = &e.core;
    call(c, "net.allow_host", json!({ "host": "127.0.0.1", "reason": "mock" })).await;
    let states = json!({ "url": format!("{base}/states"), "headers": { "authorization": "Bearer {{secret:test_token}}" }, "responseType": "json", "retries": 0, "sourceId": "opensky" });
    // without the client credentials there is no token: missing_secret, and nothing was sent
    call(c, "secrets.bind_hosts", json!({ "name": "custom1", "hosts": ["127.0.0.1"] })).await;
    call(c, "secrets.bind_hosts", json!({ "name": "custom2", "hosts": ["127.0.0.1"] })).await;
    assert_eq!(fail(c, "net.fetch", states.clone()).await.code, "missing_secret");
    assert!(seen.lock().unwrap().is_empty());
    call(c, "secrets.set", json!({ "name": "custom1", "value": "client-id" })).await;
    call(c, "secrets.set", json!({ "name": "custom2", "value": "client-secret" })).await;
    // first request: token, then the data; second request: the same token
    assert_eq!(call(c, "net.fetch", states.clone()).await["body"], json!({ "states": [] }));
    assert_eq!(call(c, "net.fetch", states.clone()).await["body"], json!({ "states": [] }));
    let paths = |s: &Seen| s.lock().unwrap().iter().map(|r| r.split_whitespace().nth(1).unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(paths(&seen), ["/token", "/states", "/states"]);
    // a revoked token: 401, the core forgets it and the next request fetches a new one
    let err = fail(c, "net.fetch", states.clone()).await;
    assert_eq!(err.detail.as_ref().unwrap()["status"], 401);
    assert!(!format!("{err:?}").contains("tok-geheim"), "the token is masked like a secret: {err:?}");
    assert_eq!(call(c, "net.fetch", states.clone()).await["body"], json!({ "states": [] }));
    assert_eq!(paths(&seen), ["/token", "/states", "/states", "/states", "/token", "/states"]);
    // the token never leaves the core
    let logs = call(c, "system.logs", json!({ "limit": 2000 })).await.to_string();
    assert!(!logs.contains("tok-geheim"), "{logs}");
    let log = call(c, "repo.list", json!({ "table": "source_log", "limit": 100 })).await.to_string();
    assert!(!log.contains("tok-geheim"));
    // it is no secret of its own: not listed, not settable, and only sent to its hosts
    let status = call(c, "secrets.status", json!({})).await;
    assert!(status.as_array().unwrap().iter().all(|s| s["name"] != "test_token" && s["name"] != "opensky_token"), "{status}");
    assert_eq!(fail(c, "secrets.set", json!({ "name": "test_token", "value": "x" })).await.code, "invalid");
    call(c, "net.allow_host", json!({ "host": "localhost", "reason": "mock" })).await;
    let port = base.rsplit(':').next().unwrap();
    let err = fail(c, "net.fetch", json!({ "url": format!("http://localhost:{port}/states"), "headers": { "authorization": "Bearer {{secret:test_token}}" } })).await;
    assert_eq!(err.code, "forbidden_host", "{err:?}");
    // a changed client secret makes the core fetch a new token
    call(c, "secrets.set", json!({ "name": "custom2", "value": "client-secret" })).await;
    call(c, "net.fetch", states.clone()).await;
    assert_eq!(paths(&seen).iter().filter(|p| *p == "/token").count(), 3);
}

