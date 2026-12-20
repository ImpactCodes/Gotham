//! Windows that show an allow-listed remote site (VesselFinder) without any app rights.
//!
//! Isolation, in order of strength:
//! - **No IPC rights.** No capability names `web-*`, and a remote origin would also need an explicit `remote` capability,
//!   so the ACL refuses every command from such a window (`Webview::on_message` in tauri 2.13, tested below). Tauri still
//!   injects `window.__TAURI_INTERNALS__` with the invoke key into every main frame (`manager/webview.rs`, no switch to
//!   turn it off); without a capability that object can call nothing. Channel data is queued per window label, so the
//!   one command the ACL lets through (`plugin:__TAURI_CHANNEL__|fetch`) only ever returns data sent to this window: none.
//! - **Own browsing data.** A separate WebView2 profile (`profile_identifier`): cookies, storage, cache and permissions of
//!   the site are kept apart from the app's webviews, which share one browser process with it.
//! - **Navigation stays on the allowed hosts and paths.** Other http(s) links and every new window go to the default
//!   browser (at most one every two seconds per window, so a page script cannot flood it); downloads are refused.
//!
//! Opening a window that already exists navigates it to the new address and brings it to the front.

use crate::Paths;
use crate::windows::{reveal, set_big_icon};
use gotham_core::{Core, CoreError, Result};
use serde_json::json;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder};

/// Label prefix of web windows. Distinct from `main`, `view-` (app windows) and `print-` (PDF output).
pub const WEB_PREFIX: &str = "web-";

/// A site that may be shown in a web window.
#[derive(Debug)]
pub struct Site {
    /// Part of the window label (`web-<slug>`): one window per site.
    pub slug: &'static str,
    /// Exact host, https only, default port.
    pub host: &'static str,
    /// Allowed paths. A prefix ending in "/" covers everything below it, one without names a whole segment
    /// ("/aismap" allows "/aismap" and "/aismap/x", not "/aismap2").
    pub paths: &'static [&'static str],
}

/// The fixed list of sites. Adding one is a code change with review, never a runtime setting.
pub const SITES: &[Site] = &[Site { slug: "vesselfinder", host: "www.vesselfinder.com", paths: &["/"] }];

/// WebView2 profile of all web windows (profile name = hex of these bytes).
const PROFILE: [u8; 16] = *b"gotham-web-sites";
const MAX_URL: usize = 2048;
const MAX_TITLE: usize = 120;
/// Minimum time between two links a web window hands to the default browser.
const EXTERNAL_GAP: Duration = Duration::from_secs(2);

fn path_allowed(site: &Site, path: &str) -> bool {
    site.paths.iter().any(|p| {
        p.starts_with('/') && path.starts_with(p) && (p.ends_with('/') || path.len() == p.len() || path.as_bytes()[p.len()] == b'/')
    })
}

/// The site an address belongs to, if a web window may show it: https, no credentials, default port, allowed host and path.
pub fn site_for(url: &Url) -> Option<&'static Site> {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return None;
    }
    let host = url.host_str()?;
    SITES.iter().find(|s| s.host == host && path_allowed(s, url.path()))
}

/// Checks an address the app wants to open in a web window.
pub fn check_url(raw: &str) -> Result<(Url, &'static Site)> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_URL {
        return Err(CoreError::invalid(format!("url must have 1 to {MAX_URL} characters")));
    }
    let url = Url::parse(raw).map_err(|e| CoreError::invalid(format!("invalid URL: {e}")))?;
    match site_for(&url) {
        Some(site) => Ok((url, site)),
        None => {
            let allowed: Vec<&str> = SITES.iter().map(|s| s.host).collect();
            Err(CoreError::forbidden_host(format!(
                "web windows only show https addresses of {}; got {}://{}",
                allowed.join(", "),
                url.scheme(),
                url.host_str().unwrap_or("")
            )))
        }
    }
}

pub fn label_for(site: &Site) -> String {
    format!("{WEB_PREFIX}{}", site.slug)
}

/// Window title: control characters removed, at most 120 characters; the host when nothing is left.
fn window_title(title: Option<&str>, site: &Site) -> String {
    let clean: String = title.unwrap_or_default().chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return site.host.to_string();
    }
    if clean.chars().count() <= MAX_TITLE {
        return clean;
    }
    let mut out: String = clean.chars().take(MAX_TITLE - 1).collect();
    out.push('…');
    out
}

fn is_web_link(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
}

fn log<R: Runtime>(app: &AppHandle<R>, level: &str, message: &str) {
    if let Some(core) = app.try_state::<Core>() {
        core.log(level, "shell", message);
    }
}

/// Opens a link of a web window in the default browser, unless the window handed over another one just before.
fn hand_over<R: Runtime>(app: &AppHandle<R>, gate: &Mutex<Option<Instant>>, url: &Url) {
    let host = url.host_str().unwrap_or("").to_string();
    {
        let mut last = gate.lock().unwrap_or_else(PoisonError::into_inner);
        if last.is_some_and(|t| t.elapsed() < EXTERNAL_GAP) {
            log(app, "warn", &format!("web window: link to {host} not opened, another one was opened just before"));
            return;
        }
        *last = Some(Instant::now());
    }
    let Some(core) = app.try_state::<Core>().map(|c| c.inner().clone()) else { return };
    let target = url.to_string();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = core.dispatch("system.open_external", json!({ "url": target })).await {
            core.log("error", "shell", &format!("web window: could not open link to {host}: {e}"));
        }
    });
}

fn builder<'a, R: Runtime>(app: &'a AppHandle<R>, label: &str, url: Url, title: &str) -> WebviewWindowBuilder<'a, R, AppHandle<R>> {
    let gate = Arc::new(Mutex::new(None::<Instant>));
    let (nav_app, nav_gate) = (app.clone(), gate.clone());
    let (popup_app, popup_gate) = (app.clone(), gate);
    let download_app = app.clone();
    let mut b = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .title(title)
        .inner_size(1280.0, 860.0)
        .min_inner_size(640.0, 480.0)
        .center()
        .profile_identifier(PROFILE)
        .general_autofill_enabled(false)
        .on_navigation(move |u| {
            if site_for(u).is_some() {
                return true;
            }
            if is_web_link(u) {
                hand_over(&nav_app, &nav_gate, u);
            } else {
                log(&nav_app, "warn", &format!("web window: blocked navigation to {}:", u.scheme()));
            }
            false
        })
        .on_new_window(move |u, _features| {
            if is_web_link(&u) {
                hand_over(&popup_app, &popup_gate, &u);
            }
            NewWindowResponse::Deny
        })
        .on_download(move |_, _| {
            log(&download_app, "warn", "web window: download refused");
            false
        });
    // WebView2 needs one environment per data directory; the profile keeps the data apart inside it.
    if let Some(dir) = app.try_state::<Paths>().and_then(|p| p.webview_dir.clone()) {
        b = b.data_directory(dir);
    }
    b
}

/// Opens an allow-listed remote address in its own window without app rights. A second call for the same site navigates
/// the existing window and brings it to the front.
// Async, because creating a window inside a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_web_window<R: Runtime>(app: AppHandle<R>, url: String, title: Option<String>) -> Result<()> {
    let (url, site) = check_url(&url)?;
    let label = label_for(site);
    let title = window_title(title.as_deref(), site);
    let failed = |e: tauri::Error| CoreError::internal(format!("web window: {e}"));
    if let Some(window) = app.get_webview_window(&label) {
        window.navigate(url).map_err(failed)?;
        window.set_title(&title).map_err(failed)?;
        reveal(&app, &label);
        return Ok(());
    }
    let window = builder(&app, &label, url, &title).build().map_err(failed)?;
    set_big_icon(&window).map_err(failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::windows::is_app_window;

    const AISMAP: &str = "https://www.vesselfinder.com/aismap?zoom=11&lat=54.41&lon=10.2&width=100%25&height=600&names=false&track=false&fleet=false&fleet_name=false&fleet_hide_old_positions=false&clicktoact=false&store_pos=false&ra=http%3A%2F%2Ftauri.localhost%2F";

    #[test]
    fn only_allowed_https_addresses_pass() {
        for ok in [AISMAP, "https://www.vesselfinder.com/", "https://WWW.VesselFinder.com/vessels/details/9321483", "  https://www.vesselfinder.com/?imo=9321483#x "] {
            let (url, site) = check_url(ok).unwrap_or_else(|e| panic!("{ok}: {e}"));
            assert_eq!(site.host, "www.vesselfinder.com");
            assert_eq!(url.host_str(), Some("www.vesselfinder.com"));
        }
        for bad in [
            "http://www.vesselfinder.com/",
            "https://vesselfinder.com/",
            "https://static.vesselfinder.net/web/vfmap/index.js",
            "https://www.vesselfinder.com.evil.example/",
            "https://evil.example/?www.vesselfinder.com",
            "https://user:pw@www.vesselfinder.com/",
            "https://x@www.vesselfinder.com/",
            "https://www.vesselfinder.com:8443/",
            "javascript:alert(1)",
            "data:text/html,<p>x</p>",
            "file:///C:/Windows/win.ini",
            "http://tauri.localhost/index.html",
            "https://www.vesselfinder.com%2eevil.example/",
            "",
            "   ",
            "not a url",
        ] {
            assert!(check_url(bad).is_err(), "{bad} must be refused");
        }
        let long = format!("https://www.vesselfinder.com/?q={}", "a".repeat(MAX_URL));
        assert!(check_url(&long).is_err());
    }

    #[test]
    fn host_errors_name_the_allowed_hosts() {
        let e = check_url("https://example.org/").unwrap_err();
        assert_eq!(e.code, "forbidden_host");
        assert!(e.message.contains("www.vesselfinder.com"), "{}", e.message);
        assert_eq!(check_url("::").unwrap_err().code, "invalid");
    }

    #[test]
    fn path_prefixes_cover_whole_segments() {
        let site = Site { slug: "t", host: "example.org", paths: &["/aismap", "/docs/"] };
        for (path, ok) in [("/aismap", true), ("/aismap/x", true), ("/aismap2", false), ("/docs/a", true), ("/docs", false), ("/", false)] {
            assert_eq!(path_allowed(&site, path), ok, "{path}");
        }
        assert!(SITES.iter().all(|s| s.paths.iter().all(|p| p.starts_with('/'))));
    }

    #[test]
    fn labels_never_look_like_app_windows() {
        for site in SITES {
            let label = label_for(site);
            assert!(label.starts_with(WEB_PREFIX), "{label}");
            assert!(!is_app_window(&label), "{label} would get app rights");
            assert!(label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "{label}");
        }
        assert_eq!(label_for(&SITES[0]), "web-vesselfinder");
    }

    #[test]
    fn titles_are_clean_and_short() {
        let site = &SITES[0];
        assert_eq!(window_title(Some("VesselFinder\u{0}\n – Kieler  Förde"), site), "VesselFinder – Kieler Förde");
        assert_eq!(window_title(Some("  "), site), "www.vesselfinder.com");
        assert_eq!(window_title(None, site), "www.vesselfinder.com");
        let long = window_title(Some(&"ä".repeat(300)), site);
        assert_eq!(long.chars().count(), MAX_TITLE);
        assert!(long.ends_with('…'));
    }

    /// No capability may cover web windows, and none may open the IPC to remote pages.
    #[test]
    fn no_capability_reaches_web_windows() {
        fn matches(pattern: &str, label: &str) -> bool {
            match pattern.split_once('*') {
                Some((head, tail)) => label.len() >= head.len() + tail.len() && label.starts_with(head) && label.ends_with(tail),
                None => pattern == label,
            }
        }
        let caps = [include_str!("../capabilities/app-windows.json")];
        for cap in caps {
            let v: serde_json::Value = serde_json::from_str(cap).expect("capability is JSON");
            assert!(v.get("remote").is_none(), "a capability must not open the IPC to remote URLs");
            assert_eq!(v["local"], serde_json::Value::Bool(true));
            for pattern in v["windows"].as_array().expect("windows list").iter().filter_map(|p| p.as_str()) {
                for site in SITES {
                    assert!(!matches(pattern, &label_for(site)), "capability window pattern {pattern} covers {}", label_for(site));
                }
                assert!(!matches(pattern, "web-anything"), "{pattern}");
            }
            assert!(v.get("webviews").is_none(), "webview patterns would need the same check");
        }
    }

    mod acl {
        use super::*;
        use tauri::ipc::{CallbackFn, InvokeBody};
        use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder};
        use tauri::webview::InvokeRequest;

        fn app() -> tauri::App<MockRuntime> {
            mock_builder()
                .invoke_handler(tauri::generate_handler![crate::commands::rpc, open_web_window])
                .build(tauri::generate_context!())
                .expect("mock app")
        }

        fn call(window: &tauri::WebviewWindow<MockRuntime>, cmd: &str, from: &str, body: serde_json::Value) -> std::result::Result<(), String> {
            let request = InvokeRequest {
                cmd: cmd.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: from.parse().expect("url"),
                body: InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.to_string(),
            };
            get_ipc_response(window, request).map(|_| ()).map_err(|e| e.to_string())
        }

        fn denied(r: std::result::Result<(), String>) -> bool {
            r.is_err_and(|e| e.contains("not allowed"))
        }

        #[test]
        fn web_window_cannot_invoke_anything() {
            let app = app();
            let (url, site) = check_url(AISMAP).unwrap();
            let web = builder(app.handle(), &label_for(site), url, "VesselFinder").build().expect("web window");
            let rpc = serde_json::json!({ "cmd": "settings.all", "args": {} });
            let open = serde_json::json!({ "url": "https://www.vesselfinder.com/", "title": "x" });
            for from in [AISMAP, "https://www.vesselfinder.com/", "http://tauri.localhost/index.html"] {
                assert!(denied(call(&web, "rpc", from, rpc.clone())), "rpc from {from}");
                assert!(denied(call(&web, "open_web_window", from, open.clone())), "open_web_window from {from}");
                assert!(denied(call(&web, "plugin:event|listen", from, serde_json::json!({ "event": "x", "target": { "kind": "Any" }, "handler": 1 }))), "event from {from}");
                assert!(denied(call(&web, "plugin:window|set_fullscreen", from, serde_json::json!({ "value": true }))), "window from {from}");
            }
        }

        /// Control: the same request from the app's own page passes the ACL (it then fails only because the test has no core).
        #[test]
        fn app_window_passes_the_acl_but_not_from_remote_pages() {
            let app = app();
            let main = tauri::WebviewWindowBuilder::new(&app, crate::windows::MAIN, Default::default()).build().expect("main");
            let rpc = serde_json::json!({ "cmd": "settings.all", "args": {} });
            let local = call(&main, "rpc", "http://tauri.localhost/index.html", rpc.clone());
            assert!(local.as_ref().is_err_and(|e| e.contains("state not managed")), "{local:?}");
            assert!(denied(call(&main, "rpc", "https://www.youtube.com/embed/x", rpc)), "remote frame in the main window");
        }
    }
}
