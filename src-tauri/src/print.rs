//! HTML → PDF through WebView2. The HTML is shown in a hidden window without IPC, scripts or network access.

use crate::Paths;
use base64::{Engine, engine::general_purpose::STANDARD};
use gotham_core::{Core, CoreError, Result};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::http::{Request, Response, StatusCode, header};
use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, State, UriSchemeContext, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};
use tokio::sync::oneshot;

pub const SCHEME: &str = "gotham-print";
const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
const PRINT_TIMEOUT: Duration = Duration::from_secs(90);
const PRINT_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/// HTML waiting to be printed, keyed by the label of its print window.
#[derive(Default)]
pub struct PrintJobs {
    next: AtomicU64,
    html: Mutex<HashMap<String, Vec<u8>>>,
}

impl PrintJobs {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Vec<u8>>> {
        self.html.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Protocol handler: every print window only ever receives its own document.
pub fn serve(ctx: UriSchemeContext<'_, Wry>, _req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let html = ctx.app_handle().state::<PrintJobs>().lock().get(ctx.webview_label()).cloned();
    let status = if html.is_some() { StatusCode::OK } else { StatusCode::NOT_FOUND };
    let mut response = Response::new(html.unwrap_or_default());
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert(header::CONTENT_SECURITY_POLICY, header::HeaderValue::from_static(PRINT_CSP));
    headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    response
}

/// Prints `html` as A4 and saves it in the export folder. Returns `{ path }`.
#[tauri::command]
pub async fn print_pdf(app: AppHandle, core: State<'_, Core>, jobs: State<'_, PrintJobs>, html: String, file_name: String) -> Result<Value> {
    if html.trim().is_empty() {
        return Err(CoreError::invalid("nothing to print"));
    }
    let label = format!("print-{}", jobs.next.fetch_add(1, Ordering::Relaxed));
    let temp_dir = app.state::<Paths>().temp_dir.clone();
    tokio::fs::create_dir_all(&temp_dir).await?;
    let temp = temp_dir.join(format!("gotham-{}-{label}.pdf", std::process::id()));
    jobs.lock().insert(label.clone(), html.into_bytes());
    let printed = render(&app, &label, &temp).await;
    jobs.lock().remove(&label);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.destroy();
    }
    let bytes = match printed {
        Ok(()) => tokio::fs::read(&temp).await.map_err(CoreError::from),
        Err(e) => Err(e),
    };
    let _ = tokio::fs::remove_file(&temp).await; // missing if printing failed
    let bytes = bytes?;
    if !bytes.starts_with(b"%PDF") {
        return Err(CoreError::internal("WebView2 did not produce a PDF"));
    }
    let name = if file_name.to_ascii_lowercase().ends_with(".pdf") { file_name } else { format!("{file_name}.pdf") };
    // export.save sanitises the name and never overwrites existing files.
    core.dispatch("export.save", json!({ "fileName": name, "dataBase64": STANDARD.encode(&bytes) })).await
}

async fn render(app: &AppHandle, label: &str, target: &Path) -> Result<()> {
    let failed = |e: tauri::Error| CoreError::internal(format!("print window: {e}"));
    let url = Url::parse(&format!("{SCHEME}://localhost/")).map_err(|e| CoreError::internal(e.to_string()))?;
    let (loaded_tx, loaded_rx) = oneshot::channel();
    let loaded_tx = Arc::new(Mutex::new(Some(loaded_tx)));
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
        .title("PDF")
        .inner_size(794.0, 1123.0)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .on_navigation(|url| url.scheme() == SCHEME || url.host_str() == Some("gotham-print.localhost"))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished
                && let Some(tx) = loaded_tx.lock().unwrap_or_else(PoisonError::into_inner).take()
            {
                let _ = tx.send(()); // receiver is gone after a timeout
            }
        });
    if let Some(dir) = &app.state::<Paths>().webview_dir {
        builder = builder.data_directory(dir.clone());
    }
    let window = builder.build().map_err(failed)?;
    match tokio::time::timeout(LOAD_TIMEOUT, loaded_rx).await {
        Ok(Ok(())) => {}
        Ok(Err(_)) => return Err(CoreError::internal("print window was closed")),
        Err(_) => return Err(CoreError::timeout("print page did not load in time")),
    }
    let (done_tx, done_rx) = oneshot::channel();
    start_print(&window, target, done_tx).map_err(failed)?;
    match tokio::time::timeout(PRINT_TIMEOUT, done_rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(CoreError::internal("printing was aborted")),
        Err(_) => Err(CoreError::timeout("printing did not finish in time")),
    }
}

type Done = oneshot::Sender<Result<()>>;

#[cfg(windows)]
fn start_print(window: &WebviewWindow, target: &Path, done: Done) -> tauri::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2_7, ICoreWebView2Environment6};
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{HSTRING, Interface};

    let target = HSTRING::from(target.as_os_str());
    window.with_webview(move |webview| {
        let done = Arc::new(Mutex::new(Some(done)));
        let finish = {
            let done = done.clone();
            move |result: Result<()>| {
                if let Some(tx) = done.lock().unwrap_or_else(PoisonError::into_inner).take() {
                    let _ = tx.send(result); // receiver is gone after a timeout
                }
            }
        };
        let on_complete = finish.clone();
        let handler = PrintToPdfCompletedHandler::create(Box::new(move |status, ok| {
            on_complete(match status {
                Ok(()) if ok => Ok(()),
                Ok(()) => Err(CoreError::io("WebView2 could not write the PDF")),
                Err(e) => Err(CoreError::io(format!("WebView2 print failed: {e}"))),
            });
            Ok(())
        }));
        // SAFETY: runs on the thread that owns the webview; all COM objects are valid for the call.
        let started = unsafe {
            (|| -> windows::core::Result<()> {
                let settings = webview.environment().cast::<ICoreWebView2Environment6>()?.CreatePrintSettings()?;
                settings.SetPageWidth(8.27)?; // A4 in inches
                settings.SetPageHeight(11.69)?;
                settings.SetShouldPrintBackgrounds(true)?;
                settings.SetShouldPrintHeaderAndFooter(false)?;
                webview.controller().CoreWebView2()?.cast::<ICoreWebView2_7>()?.PrintToPdf(&target, &settings, &handler)
            })()
        };
        if let Err(e) = started {
            finish(Err(CoreError::unsupported(format!("WebView2 cannot print to PDF: {e}"))));
        }
    })
}

#[cfg(not(windows))]
fn start_print(_window: &WebviewWindow, _target: &Path, done: Done) -> tauri::Result<()> {
    let _ = done.send(Err(CoreError::unsupported("PDF output needs WebView2")));
    Ok(())
}
