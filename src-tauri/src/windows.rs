//! Main window, detached view windows and the commands that control them.

use crate::Paths;
use crate::stream::Streams;
use gotham_core::{Core, CoreError, Result};
use serde::Serialize;
use serde_json::json;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::window::Color;
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, Runtime, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

pub const MAIN: &str = "main";
const VIEW_PREFIX: &str = "view-";
const BACKGROUND: Color = Color(0x09, 0x0B, 0x0D, 0xFF);
/// Windows start hidden to avoid a white flash; they appear after this time even without `window_ready`.
const SHOW_FALLBACK: Duration = Duration::from_secs(4);

pub fn is_app_window(label: &str) -> bool {
    label == MAIN || label.starts_with(VIEW_PREFIX)
}

fn shell_error(e: tauri::Error) -> CoreError {
    CoreError::internal(format!("window: {e}"))
}

/// Pages the app windows may show: the bundled frontend or, in development, the Vite server.
fn is_app_url(url: &Url, dev_url: Option<&Url>) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" if url.host_str() == Some("tauri.localhost") => true,
        _ => dev_url.is_some_and(|dev| dev.origin() == url.origin()),
    }
}

fn builder<'a>(app: &'a AppHandle, label: &str, url: WebviewUrl) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let dev_url = if tauri::is_dev() { app.config().build.dev_url.clone() } else { None };
    let nav_app = app.clone();
    let popup_app = app.clone();
    let mut b = WebviewWindowBuilder::new(app, label, url)
        .theme(Some(Theme::Dark))
        .background_color(BACKGROUND)
        .visible(false)
        // Otherwise Tauri swallows dropped files and the page never sees the drop (file import, GeoJSON on the map).
        .disable_drag_drop_handler()
        .on_navigation(move |url| {
            let ok = is_app_url(url, dev_url.as_ref());
            if !ok {
                nav_app.state::<Core>().log("warn", "shell", &format!("blocked navigation to {}", url.host_str().unwrap_or(url.scheme())));
            }
            ok
        })
        .on_new_window(move |url, _features| {
            if matches!(url.scheme(), "http" | "https") {
                let core = popup_app.state::<Core>().inner().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = core.dispatch("system.open_external", json!({ "url": url.as_str() })).await {
                        core.log("error", "shell", &format!("could not open link: {e}"));
                    }
                });
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Started {
                window.state::<Streams>().cancel_window(window.label());
            }
        });
    if let Some(dir) = &app.state::<Paths>().webview_dir {
        b = b.data_directory(dir.clone());
    }
    b
}

/// WebView2 only reports when a page element goes fullscreen (video player, `requestFullscreen`); left alone, the element
/// fills just the window. This makes the window follow and restores its previous state when the element leaves fullscreen.
#[cfg(windows)]
fn follow_element_fullscreen(window: &WebviewWindow) -> tauri::Result<()> {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use webview2_com::ContainsFullScreenElementChangedEventHandler;
    use ::windows::core::BOOL;

    let target = window.clone();
    let core = window.state::<Core>().inner().clone();
    // Set while the window is fullscreen only because of an element, so leaving restores the windowed state.
    let entered = Arc::new(AtomicBool::new(false));
    window.with_webview(move |webview| {
        let log = core.clone();
        let handler = ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(sender) = sender else { return Ok(()) };
            let mut contains = BOOL::default();
            // SAFETY: called by WebView2 on its UI thread with a valid sender.
            unsafe { sender.ContainsFullScreenElement(&mut contains)? };
            // Runs on the main thread, so these calls are applied in event order.
            let result = if contains.as_bool() {
                match target.is_fullscreen() {
                    Ok(false) => target.set_fullscreen(true).map(|()| entered.store(true, Ordering::SeqCst)),
                    other => other.map(|_| ()),
                }
            } else if entered.swap(false, Ordering::SeqCst) {
                target.set_fullscreen(false)
            } else {
                Ok(())
            };
            if let Err(e) = result {
                log.log("warn", "shell", &format!("element fullscreen: {e}"));
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: runs on the thread that owns the webview; the handler is reference counted by WebView2.
        let added = unsafe { webview.controller().CoreWebView2().and_then(|wv| wv.add_ContainsFullScreenElementChanged(&handler, &mut token)) };
        if let Err(e) = added {
            core.log("warn", "shell", &format!("element fullscreen not available: {e}"));
        }
    })
}

#[cfg(not(windows))]
fn follow_element_fullscreen(_window: &WebviewWindow) -> tauri::Result<()> {
    Ok(())
}

/// Taskbar and Alt+Tab ask for the big icon, but Tauri only sets the small one. The big one comes from the icon resource
/// that tauri-build embeds in the EXE, so all places show the same multi-size icon.
#[cfg(windows)]
pub(crate) fn set_big_icon<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    use ::windows::Win32::Foundation::{HINSTANCE, LPARAM, WPARAM};
    use ::windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use ::windows::Win32::UI::WindowsAndMessaging::{ICON_BIG, IMAGE_ICON, LR_DEFAULTSIZE, LR_SHARED, LoadImageW, SendMessageW, WM_SETICON};
    use ::windows::core::PCWSTR;

    let hwnd = window.hwnd()?;
    let id = PCWSTR(usize::from(tauri::utils::platform::WINDOWS_APP_ICON_RESOURCE_ID) as *const u16);
    // SAFETY: Win32 calls on a window of this process. The icon is shared (LR_SHARED) and owned by the system, so it is never freed here.
    let loaded = unsafe {
        GetModuleHandleW(PCWSTR::null())
            .and_then(|module| LoadImageW(Some(HINSTANCE(module.0)), id, IMAGE_ICON, 0, 0, LR_DEFAULTSIZE | LR_SHARED))
    };
    match loaded {
        // SAFETY: as above; WM_SETICON only stores the handle.
        Ok(icon) => unsafe {
            SendMessageW(hwnd, WM_SETICON, Some(WPARAM(ICON_BIG as usize)), Some(LPARAM(icon.0 as isize)));
        },
        Err(e) => {
            if let Some(core) = window.try_state::<Core>() {
                core.log("warn", "shell", &format!("big window icon not loaded: {e}"));
            }
        }
    }
    Ok(())
}

#[cfg(not(windows))]
pub(crate) fn set_big_icon<R: Runtime>(_window: &WebviewWindow<R>) -> tauri::Result<()> {
    Ok(())
}

/// Native setup every app window needs after it was built.
fn prepare(window: &WebviewWindow) -> tauri::Result<()> {
    follow_element_fullscreen(window)?;
    set_big_icon(window)
}

fn show_later(window: &WebviewWindow) {
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SHOW_FALLBACK).await;
        // An error means the window was closed in the meantime.
        if matches!(window.is_visible(), Ok(false)) {
            let _ = window.show();
        }
    });
}

pub fn create_main(app: &AppHandle) -> tauri::Result<()> {
    let first_start = !app.state::<Paths>().window_state.exists();
    let window = builder(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Palantir GOTHAM")
        .inner_size(1600.0, 950.0)
        .min_inner_size(1180.0, 700.0)
        .center()
        .maximized(first_start)
        .build()?;
    prepare(&window)?;
    show_later(&window);
    Ok(())
}

/// Bring an existing window to the front; does nothing if it is gone.
pub fn reveal<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// `panel:live-tv` → `view-panel-live-tv`. Long or unusual names get a hash so that labels stay unique.
fn view_label(view: &str) -> String {
    let slug: String = view.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '-' }).take(60).collect();
    let plain = view.len() <= 60 && view.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'));
    if plain {
        return format!("{VIEW_PREFIX}{slug}");
    }
    let mut h = DefaultHasher::new();
    view.hash(&mut h);
    format!("{VIEW_PREFIX}{slug}-{:016x}", h.finish())
}

fn view_path(view: &str) -> Result<String> {
    let mut url = Url::parse("http://localhost/index.html").map_err(|e| CoreError::internal(e.to_string()))?;
    url.query_pairs_mut().append_pair("window", view);
    Ok(format!("index.html?{}", url.query().unwrap_or_default()))
}

fn monitors(app: &AppHandle) -> Result<Vec<Monitor>> {
    app.available_monitors().map_err(shell_error)
}

/// Top-left corner that centres a window of `size` (physical pixels) in the monitor's work area.
fn centered(monitor: &Monitor, size: (u32, u32)) -> PhysicalPosition<i32> {
    let area = monitor.work_area();
    let offset = |space: u32, used: u32| (space.saturating_sub(used) / 2) as i32;
    PhysicalPosition::new(
        area.position.x + offset(area.size.width, size.0),
        area.position.y + offset(area.size.height, size.1),
    )
}

// Async, because creating a window inside a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_view_window(
    app: AppHandle,
    view: String,
    title: String,
    width: f64,
    height: f64,
    monitor: Option<usize>,
) -> Result<()> {
    let view = view.trim();
    if view.is_empty() || view.len() > 200 {
        return Err(CoreError::invalid("view must have 1 to 200 characters"));
    }
    if !width.is_finite() || !height.is_finite() {
        return Err(CoreError::invalid("width and height must be numbers"));
    }
    let target = match monitor {
        Some(i) => Some(monitors(&app)?.into_iter().nth(i).ok_or_else(|| CoreError::not_found(format!("monitor {i} not found")))?),
        None => None,
    };
    let label = view_label(view);
    let existing = app.get_webview_window(&label);
    let window = match &existing {
        Some(w) => w.clone(),
        None => {
            let window = builder(&app, &label, WebviewUrl::App(view_path(view)?.into()))
                .title(title)
                .inner_size(width.clamp(320.0, 7680.0), height.clamp(240.0, 4320.0))
                .min_inner_size(320.0, 240.0)
                .build()
                .map_err(shell_error)?;
            prepare(&window).map_err(shell_error)?;
            window
        }
    };
    if let Some(m) = &target {
        // Overrides the position restored by the window-state plugin.
        let size = window.outer_size().map_err(shell_error)?;
        window.set_position(centered(m, (size.width, size.height))).map_err(shell_error)?;
    }
    if existing.is_some() {
        reveal(&app, &label);
    } else {
        show_later(&window);
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    /// Value for the `monitor` argument of `open_view_window`.
    index: usize,
    name: Option<String>,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale_factor: f64,
    primary: bool,
}

#[tauri::command]
pub async fn list_monitors(app: AppHandle) -> Result<Vec<MonitorInfo>> {
    let primary = app.primary_monitor().map_err(shell_error)?.map(|m| *m.position());
    Ok(monitors(&app)?
        .iter()
        .enumerate()
        .map(|(index, m)| MonitorInfo {
            index,
            name: m.name().cloned(),
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
            scale_factor: m.scale_factor(),
            primary: primary == Some(*m.position()),
        })
        .collect())
}

#[tauri::command]
pub async fn set_fullscreen(window: WebviewWindow, fullscreen: bool) -> Result<()> {
    window.set_fullscreen(fullscreen).map_err(shell_error)
}

/// Closes the calling window. A page that was asked to save before closing answers with this command; then the close that
/// is already under way finishes (`close.rs`). Otherwise this is a normal close request, which asks the page first.
#[tauri::command]
pub async fn close_window(window: WebviewWindow) -> Result<()> {
    if window.state::<crate::close::CloseGuard>().answered(window.label()) {
        return Ok(());
    }
    window.close().map_err(shell_error)
}

#[tauri::command]
pub async fn window_ready(window: WebviewWindow) -> Result<()> {
    if !window.is_visible().map_err(shell_error)? {
        window.show().map_err(shell_error)?;
        window.set_focus().map_err(shell_error)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn toggle_devtools(window: WebviewWindow) -> Result<()> {
    #[cfg(debug_assertions)]
    {
        if window.is_devtools_open() {
            window.close_devtools();
        } else {
            window.open_devtools();
        }
        Ok(())
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = window;
        Err(CoreError::unsupported("developer tools are only available in debug builds"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_are_valid_and_unique() {
        assert_eq!(view_label("panel:live-tv"), "view-panel-live-tv");
        assert!(is_app_window(&view_label("ops:germany")));
        assert_ne!(view_label("a/b"), view_label("a b"));
        assert!(!is_app_window("print-1"));
    }

    #[test]
    fn view_names_are_encoded() {
        assert_eq!(view_path("view:map&x=1#y").unwrap(), "index.html?window=view%3Amap%26x%3D1%23y");
    }

    #[test]
    fn only_app_pages_are_allowed() {
        let u = |s: &str| Url::parse(s).unwrap();
        let dev = u("http://localhost:1420");
        assert!(is_app_url(&u("http://tauri.localhost/index.html"), None));
        assert!(is_app_url(&u("http://localhost:1420/?window=x"), Some(&dev)));
        for bad in ["http://localhost:1420/", "https://example.org/", "http://tauri.localhost.example.org/", "data:text/html,x", "file:///C:/x"] {
            assert!(!is_app_url(&u(bad), None), "{bad}");
        }
        assert!(!is_app_url(&u("http://localhost:1421/"), Some(&dev)));
    }
}
