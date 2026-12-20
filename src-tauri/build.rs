fn main() {
    // Listing the commands here makes tauri-build generate an `allow-<command>` permission for each,
    // so that only windows with a matching capability can call them.
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "rpc",
            "http_stream",
            "http_stream_cancel",
            "open_view_window",
            "list_monitors",
            "set_fullscreen",
            "close_window",
            "window_ready",
            "notify",
            "print_pdf",
            "toggle_devtools",
            "open_web_window",
            "discord_presence",
            "capture_view",
        ])),
    )
    .expect("tauri build script failed");
}
