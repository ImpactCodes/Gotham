//! Streaming HTTP through the core. Message format: `Msg` in `src/core/stream.ts`.

use base64::{Engine, engine::general_purpose::STANDARD};
use gotham_core::{CancellationToken, Core, CoreError, NetRequest, Result, StreamEvent};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, MutexGuard, PoisonError};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewWindow};

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum StreamMsg {
    Head { status: u16, headers: BTreeMap<String, String> },
    Chunk { data_base64: String },
    End,
    Error { error: CoreError },
}

/// Running streams, keyed by window label and the id chosen by the frontend.
#[derive(Default)]
pub struct Streams(Mutex<HashMap<(String, String), CancellationToken>>);

impl Streams {
    fn lock(&self) -> MutexGuard<'_, HashMap<(String, String), CancellationToken>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stop all streams of a window that was closed or reloaded.
    pub fn cancel_window(&self, label: &str) {
        self.lock().iter().filter(|((l, _), _)| l == label).for_each(|(_, token)| token.cancel());
    }
}

// Both commands are synchronous on purpose: they run in call order, so a cancel
// can never arrive before its stream is registered.

#[tauri::command]
pub fn http_stream(
    app: AppHandle,
    window: WebviewWindow,
    core: State<'_, Core>,
    streams: State<'_, Streams>,
    id: String,
    req: NetRequest,
    channel: Channel<StreamMsg>,
) -> Result<()> {
    let key = (window.label().to_string(), id);
    let token = CancellationToken::new();
    {
        let mut running = streams.lock();
        if running.contains_key(&key) {
            return Err(CoreError::conflict("stream id is already in use"));
        }
        running.insert(key.clone(), token.clone());
    }
    let core = core.inner().clone();
    tauri::async_runtime::spawn(async move {
        let on_gone = token.clone();
        let result = core
            .stream_http(req, token, |event| {
                let msg = match event {
                    StreamEvent::Head { status, headers } => StreamMsg::Head { status, headers },
                    StreamEvent::Chunk(bytes) => StreamMsg::Chunk { data_base64: STANDARD.encode(&bytes) },
                    StreamEvent::End => StreamMsg::End,
                };
                if channel.send(msg).is_err() {
                    on_gone.cancel();
                }
            })
            .await;
        app.state::<Streams>().lock().remove(&key);
        if let Err(error) = result {
            // Fails only if the window is already gone; nobody is left to tell.
            let _ = channel.send(StreamMsg::Error { error });
        }
    });
    Ok(())
}

#[tauri::command]
pub fn http_stream_cancel(window: WebviewWindow, streams: State<'_, Streams>, id: String) {
    if let Some(token) = streams.lock().get(&(window.label().to_string(), id)) {
        token.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn messages_match_the_frontend_contract() {
        let v = |m: StreamMsg| serde_json::to_value(m).unwrap();
        assert_eq!(v(StreamMsg::Head { status: 200, headers: BTreeMap::new() }), json!({"type":"head","status":200,"headers":{}}));
        assert_eq!(v(StreamMsg::Chunk { data_base64: "QQ==".into() }), json!({"type":"chunk","dataBase64":"QQ=="}));
        assert_eq!(v(StreamMsg::End), json!({"type":"end"}));
        let error = CoreError::new("cancelled", "x");
        assert_eq!(v(StreamMsg::Error { error }), json!({"type":"error","error":{"code":"cancelled","message":"x"}}));
    }
}
