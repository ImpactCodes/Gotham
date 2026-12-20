//! Live object detection on embedded players (YouTube, Windy, video without CORS): the page cannot read their pixels, so the
//! app captures what its **own** WebView currently shows and hands the JPEG back to the page, which cuts out the player and runs
//! the local detector. WebView2 renders the picture through `Page.captureScreenshot` (DevTools protocol, own page only): never
//! the screen, never another window, no capture border. The player keeps playing in the official player; no stream is read.
//!
//! Deliberately without `clip`: Chromium implements a clipped screenshot by emulating a viewport of the clip's size, which
//! lays the whole page out anew for every frame, and overlapping calls can leave that emulation in place (seen in the FIX6
//! probe: the app stuck at 428 × 241 CSS pixels). The full viewport needs no emulation; the page crops.

use base64::{Engine, engine::general_purpose::STANDARD};
use gotham_core::{CoreError, Result};
use serde_json::{Value, json};
use std::time::Duration;
use tauri::WebviewWindow;
use tauri::ipc::Response;
use tokio::sync::oneshot;

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(5);

/// Parameters for `Page.captureScreenshot`: the visible viewport as JPEG, nothing that changes the page's emulation.
fn params(quality: Option<u8>) -> Value {
    json!({
        "format": "jpeg",
        "quality": quality.unwrap_or(85).clamp(30, 95),
        "fromSurface": true,
        "captureBeyondViewport": false,
    })
}

/// Reads the JPEG out of the DevTools answer `{"data": "<base64>"}`.
fn decode_answer(answer: &str) -> Result<Vec<u8>> {
    let v: Value = serde_json::from_str(answer).map_err(|e| CoreError::internal(format!("capture answer is not JSON: {e}")))?;
    let data = v.get("data").and_then(Value::as_str).ok_or_else(|| CoreError::internal("capture answer has no image"))?;
    let bytes = STANDARD.decode(data).map_err(|e| CoreError::internal(format!("capture image is not base64: {e}")))?;
    if bytes.len() < 4 || bytes[..3] != [0xff, 0xd8, 0xff] {
        return Err(CoreError::internal("capture is not a JPEG"));
    }
    Ok(bytes)
}

/// Captures the calling window's own page as shown right now, as JPEG bytes (binary IPC answer).
#[tauri::command]
pub async fn capture_view(window: WebviewWindow, quality: Option<u8>) -> Result<Response> {
    let (tx, rx) = oneshot::channel::<Result<String>>();
    start_capture(&window, params(quality).to_string(), tx).map_err(|e| CoreError::unsupported(format!("window cannot be captured: {e}")))?;
    let answer = match tokio::time::timeout(CAPTURE_TIMEOUT, rx).await {
        Ok(Ok(result)) => result?,
        Ok(Err(_)) => return Err(CoreError::internal("capture was aborted")),
        Err(_) => return Err(CoreError::timeout("capture did not finish in time")),
    };
    Ok(Response::new(decode_answer(&answer)?))
}

type Done = oneshot::Sender<Result<String>>;

#[cfg(windows)]
fn start_capture(window: &WebviewWindow, params: String, done: Done) -> tauri::Result<()> {
    use std::sync::{Arc, Mutex, PoisonError};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    window.with_webview(move |webview| {
        let done = Arc::new(Mutex::new(Some(done)));
        let finish = {
            let done = done.clone();
            move |result: Result<String>| {
                if let Some(tx) = done.lock().unwrap_or_else(PoisonError::into_inner).take() {
                    let _ = tx.send(result); // receiver is gone after a timeout
                }
            }
        };
        let on_complete = finish.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, answer| {
            on_complete(match status {
                Ok(()) => Ok(answer),
                Err(e) => Err(CoreError::io(format!("WebView2 capture failed: {e}"))),
            });
            Ok(())
        }));
        let method = HSTRING::from("Page.captureScreenshot");
        let params = HSTRING::from(params.as_str());
        // SAFETY: runs on the thread that owns the webview; all COM objects are valid for the call.
        let started = unsafe {
            (|| -> windows::core::Result<()> {
                webview.controller().CoreWebView2()?.CallDevToolsProtocolMethod(&method, &params, &handler)
            })()
        };
        if let Err(e) = started {
            finish(Err(CoreError::unsupported(format!("WebView2 cannot capture: {e}"))));
        }
    })
}

#[cfg(not(windows))]
fn start_capture(_window: &WebviewWindow, _params: String, done: Done) -> tauri::Result<()> {
    let _ = done.send(Err(CoreError::unsupported("capturing the own window needs WebView2")));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_for_the_visible_viewport_without_emulation() {
        let p = params(None);
        assert_eq!(p["format"], "jpeg");
        assert_eq!(p["quality"], 85);
        assert_eq!(p["captureBeyondViewport"], false);
        // A clip would make Chromium emulate a viewport of its size and lay the app out anew
        assert!(p.get("clip").is_none());
        assert_eq!(params(Some(100))["quality"], 95);
        assert_eq!(params(Some(1))["quality"], 30);
    }

    #[test]
    fn reads_only_jpeg_answers() {
        let jpeg = STANDARD.encode([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
        assert_eq!(decode_answer(&format!(r#"{{"data":"{jpeg}"}}"#)).unwrap()[..3], [0xff, 0xd8, 0xff]);
        assert!(decode_answer(r#"{"data":"iVBORw0KGgo="}"#).is_err());
        assert!(decode_answer(r#"{"error":"x"}"#).is_err());
        assert!(decode_answer("kein json").is_err());
    }
}
