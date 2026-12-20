//! Tauri shell of Palantir GOTHAM: windows, IPC bridge to `gotham-core`, notifications and PDF output.

mod capture;
mod close;
mod commands;
mod discord;
mod print;
mod profile;
mod stream;
mod web;
mod windows;

use gotham_core::portable::SECRETS_FILE;
use gotham_core::{Core, CoreOptions, FileStore, SecretStore};
use profile::{APP_NAME, Profile, Takeover};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_window_state::StateFlags;

const WINDOW_STATE_FILE: &str = "window-state.json";

/// Paths resolved once at startup, before any window exists.
pub(crate) struct Paths {
    /// WebView2 profile; only set when `GOTHAM_DATA_DIR` or the portable version isolates this instance.
    pub webview_dir: Option<PathBuf>,
    pub window_state: PathBuf,
    /// Short-lived files such as PDF output (`%TEMP%`, in the portable version inside its data folder).
    pub temp_dir: PathBuf,
    /// Off in the portable version: Windows keeps the text of shown notifications on the PC.
    pub desktop_notifications: bool,
}

/// The release build has no console, so startup failures must be shown in a dialog.
fn fatal(message: &str) -> ! {
    eprintln!("{APP_NAME}: {message}");
    #[cfg(windows)]
    {
        use ::windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        use ::windows::core::HSTRING;
        let text = HSTRING::from(format!("Palantir GOTHAM konnte nicht gestartet werden.\n\n{message}"));
        // SAFETY: both strings outlive the modal call; no owner window is passed.
        unsafe { MessageBoxW(None, &text, &HSTRING::from(APP_NAME), MB_OK | MB_ICONERROR) };
    }
    std::process::exit(1)
}

pub fn run() {
    let profile = Profile::resolve().unwrap_or_else(|e| fatal(&e.to_string()));
    let dir = profile.dir.clone();
    if let Err(e) = std::fs::create_dir_all(&dir) {
        fatal(&format!("Datenordner {} kann nicht angelegt werden: {e}", dir.display()));
    }
    let mut context = tauri::generate_context!();
    profile.apply(&mut context);
    // Portable: keys in the data folder; on the first start the data of an installed copy can be taken over.
    let key_file = profile.portable().then(|| Arc::new(FileStore::new(dir.join(SECRETS_FILE))));
    let takeover = key_file.as_ref().and_then(|keys| profile::first_start(&profile, &context.config().identifier, keys));
    let paths = Paths {
        webview_dir: profile.webview_dir(),
        window_state: dir.join(WINDOW_STATE_FILE),
        temp_dir: profile.temp_dir(),
        desktop_notifications: !profile.portable(),
    };

    let app = tauri::Builder::default()
        // Must stay first: a second instance exits here, before it can open the database.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| windows::reveal(app, windows::MAIN)))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_filename(paths.window_state.to_string_lossy())
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .with_filter(windows::is_app_window)
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .register_uri_scheme_protocol(print::SCHEME, print::serve)
        .manage(paths)
        .manage(stream::Streams::default())
        .manage(print::PrintJobs::default())
        .manage(close::CloseGuard::default())
        .manage(Arc::new(discord::presence()))
        .invoke_handler(tauri::generate_handler![
            commands::rpc,
            stream::http_stream,
            stream::http_stream_cancel,
            windows::open_view_window,
            windows::list_monitors,
            windows::set_fullscreen,
            windows::close_window,
            windows::window_ready,
            windows::toggle_devtools,
            web::open_web_window,
            commands::notify,
            print::print_pdf,
            capture::capture_view,
            discord::discord_presence,
        ])
        .setup(move |app| {
            let mut opts = CoreOptions::new(&dir);
            opts.runtime = "tauri".into();
            // An isolated instance (tests, second profile, portable) must not write into the user's Downloads folder.
            if profile.isolated() {
                opts.export_dir = Some(dir.join("exports"));
            }
            opts.portable = profile.portable();
            opts.secrets = key_file.clone().map(|k| k as Arc<dyn SecretStore>);
            let core = Core::open_with(opts)
                .unwrap_or_else(|e| fatal(&format!("Datenbank in {} kann nicht geöffnet werden: {e}", dir.display())));
            match &takeover {
                Some(Takeover::Done(r)) => core.log(
                    "info",
                    "portable",
                    &format!("took over from the installed copy: database {}, {} documents, {} keys, {} problems", r.database, r.documents, r.secrets, r.problems.len()),
                ),
                Some(Takeover::Failed(e)) => core.log("warn", "portable", &format!("takeover failed, started empty: {e}")),
                None => {}
            }
            app.manage(core);
            windows::create_main(app.handle())?;
            Ok(())
        })
        .build(context)
        .unwrap_or_else(|e| fatal(&e.to_string()));

    app.run(|app, event| match event {
        // App windows close only after their page has saved pending changes, at most `close::GRACE` later (FIX5/FIX7).
        RunEvent::WindowEvent { label, event: WindowEvent::CloseRequested { api, .. }, .. } => {
            if close::hold(app, &label) {
                api.prevent_close();
            }
        }
        RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } => {
            app.state::<close::CloseGuard>().forget(&label);
            app.state::<stream::Streams>().cancel_window(&label);
            // Detached views depend on the main window; closing it ends the app.
            if label == windows::MAIN {
                app.exit(0);
            }
        }
        RunEvent::Exit => discord::shutdown(app),
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    fn policy(name: &str) -> Vec<(String, Vec<String>)> {
        let conf: Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json is JSON");
        let map = conf["app"]["security"][name].as_object().expect("policy is an object").clone();
        map.into_iter()
            .map(|(k, v)| {
                let sources = match v {
                    Value::String(s) => s.split_whitespace().map(String::from).collect(),
                    Value::Array(a) => a.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
                    other => panic!("{k}: unexpected {other}"),
                };
                (k, sources)
            })
            .collect()
    }

    /// Review finding 4: concrete hosts only. A bare scheme would let the webview load from anywhere.
    #[test]
    fn csp_names_hosts_not_schemes() {
        for name in ["csp", "devCsp"] {
            for (directive, sources) in policy(name) {
                for s in &sources {
                    assert!(!matches!(s.as_str(), "https:" | "http:" | "*" | "ws:" | "wss:"), "{name} {directive}: bare source {s}");
                }
            }
        }
    }

    #[test]
    fn release_csp_keeps_scripts_and_frames_tight() {
        let p = policy("csp");
        let get = |d: &str| p.iter().find(|(k, _)| k == d).map(|(_, v)| v.clone()).unwrap_or_default();
        let script = get("script-src");
        assert!(!script.iter().any(|s| s == "'unsafe-inline'" || s == "'unsafe-eval'" || s == "blob:" || s == "data:"), "{script:?}");
        // Third-party scripts only as one exact file, never a whole host.
        for s in script.iter().filter(|s| s.starts_with("https://")) {
            assert!(s.ends_with(".js"), "script-src must name a file: {s}");
        }
        assert_eq!(get("object-src"), ["'none'"]);
        assert_eq!(get("form-action"), ["'none'"]);
        let frames = get("frame-src");
        // CAM4: BlickFix-Livekameras nur über den Pfad des offiziellen Players.
        let allowed = ["http://tauri.localhost/embed/", "https://www.youtube.com", "https://webcams.windy.com", "https://www.vesselfinder.com", "https://tech.blickfix.eu/player/v1/", "https://g0.ipcamlive.com/player/"];
        assert!(frames.iter().all(|f| allowed.contains(&f.as_str())), "{frames:?}");
        assert!(!get("img-src").iter().any(|s| s.starts_with("http://")), "img-src must not allow plain http");
    }

    /// SEA2: EMODnet density tiles are allowed for the WMS path only, not for the whole host.
    #[test]
    fn sea2_density_tiles_are_path_limited() {
        for name in ["csp", "devCsp"] {
            let p = policy(name);
            let get = |d: &str| p.iter().find(|(k, _)| k == d).map(|(_, v)| v.clone()).unwrap_or_default();
            assert!(get("connect-src").iter().any(|s| s == "https://ows.emodnet-humanactivities.eu/wms"), "{name}");
            for d in ["connect-src", "img-src", "frame-src", "script-src"] {
                for s in get(d) {
                    assert!(!s.starts_with("https://ows.emodnet-humanactivities.eu") || s.ends_with("/wms"), "{name} {d}: {s}");
                }
            }
        }
    }
}
