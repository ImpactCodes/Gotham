//! Generic commands: the RPC bridge and desktop notifications.

use crate::Paths;
use gotham_core::{Core, CoreError, Result};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

#[tauri::command]
pub async fn rpc(core: State<'_, Core>, cmd: String, args: Option<Value>) -> Result<Value> {
    core.dispatch(&cmd, args.unwrap_or(Value::Null)).await
}

#[tauri::command]
pub async fn notify(app: AppHandle, title: String, body: Option<String>) -> Result<()> {
    let title = clip(&title, 120);
    if title.is_empty() {
        return Err(CoreError::invalid("notification needs a title"));
    }
    // The page then shows the message inside the app instead.
    if !app.state::<Paths>().desktop_notifications {
        return Err(CoreError::unsupported("desktop notifications are off in the portable version: Windows would keep their text on this PC"));
    }
    let mut builder = app.notification().builder().title(title);
    if let Some(body) = body.map(|b| clip(&b, 400)).filter(|b| !b.is_empty()) {
        builder = builder.body(body);
    }
    builder.show().map_err(|e| CoreError::io(format!("notification failed: {e}")))
}

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max - 1).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::clip;

    #[test]
    fn clip_counts_characters() {
        assert_eq!(clip("  äöü ", 3), "äöü");
        assert_eq!(clip("äöüß", 3), "äö…");
    }
}
