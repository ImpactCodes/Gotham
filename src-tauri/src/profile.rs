//! Where this instance keeps its data. Installed: `%APPDATA%\Palantir GOTHAM`. Isolated: the folder in `GOTHAM_DATA_DIR`
//! (tests, a second profile). Portable: `portable.txt` lies next to the EXE, the data folder is `<EXE folder>\data`, keys
//! are kept in `data\secrets.json` and on the first start the data of an installed copy on this PC can be taken over.
//! `GOTHAM_DATA_DIR` wins over the marker.

use gotham_core::portable::{self, ImportReport, Offer};
use gotham_core::{CoreError, FileStore, KeyringStore};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use tauri::utils::config::AppDirectoriesOverride;

pub const APP_NAME: &str = "Palantir GOTHAM";
/// Marker next to the EXE that switches to the portable version.
pub const PORTABLE_MARKER: &str = "portable.txt";
pub const PORTABLE_DATA: &str = "data";
/// Replaces the takeover question for automated runs: `yes` or `no`.
const IMPORT_ENV: &str = "GOTHAM_PORTABLE_IMPORT";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Installed,
    /// `GOTHAM_DATA_DIR`
    Isolated,
    Portable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub dir: PathBuf,
    pub kind: Kind,
}

fn non_empty(v: Option<OsString>) -> Option<OsString> {
    v.filter(|d| !d.to_string_lossy().trim().is_empty())
}

/// `%APPDATA%\Palantir GOTHAM`, the data folder of the installed version.
pub fn installed_dir(appdata: Option<OsString>) -> Option<PathBuf> {
    non_empty(appdata).map(|base| PathBuf::from(base).join(APP_NAME))
}

/// 64-bit FNV-1a: stable across Rust versions, unlike `DefaultHasher`.
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3))
}

impl Profile {
    pub fn resolve() -> Result<Profile, CoreError> {
        Self::resolve_from(std::env::var_os("GOTHAM_DATA_DIR"), std::env::var_os("APPDATA"), std::env::current_exe().ok())
    }

    fn resolve_from(env_dir: Option<OsString>, appdata: Option<OsString>, exe: Option<PathBuf>) -> Result<Profile, CoreError> {
        if let Some(dir) = non_empty(env_dir) {
            return Ok(Profile { dir: std::path::absolute(PathBuf::from(dir))?, kind: Kind::Isolated });
        }
        if let Some(exe_dir) = exe.as_deref().and_then(Path::parent)
            && exe_dir.join(PORTABLE_MARKER).is_file()
        {
            return Ok(Profile { dir: std::path::absolute(exe_dir.join(PORTABLE_DATA))?, kind: Kind::Portable });
        }
        match installed_dir(appdata) {
            Some(dir) => Ok(Profile { dir, kind: Kind::Installed }),
            None => Err(CoreError::io("APPDATA is not set")),
        }
    }

    pub fn isolated(&self) -> bool {
        self.kind != Kind::Installed
    }

    pub fn portable(&self) -> bool {
        self.kind == Kind::Portable
    }

    /// Tauri identifier. It names the single-instance lock, so the portable version derives its own from the path of
    /// its data folder: installed and portable copies run side by side, two starts of the same copy stay one instance.
    pub fn identifier(&self, base: &str) -> String {
        if !self.portable() {
            return base.to_string();
        }
        let dir = std::fs::canonicalize(&self.dir).unwrap_or_else(|_| self.dir.clone());
        format!("{base}.portable-{:016x}", fnv1a(dir.to_string_lossy().to_lowercase().as_bytes()))
    }

    /// Points Tauri's own app folders into the data folder of an isolated profile, so that nothing (such as the
    /// window-state plugin, which creates its config folder on exit) writes to `%APPDATA%` or `%LOCALAPPDATA%`.
    pub fn apply<R: tauri::Runtime>(&self, context: &mut tauri::Context<R>) {
        let config = context.config_mut();
        config.identifier = self.identifier(&config.identifier);
        if self.isolated() {
            config.app.app_directories_override = Some(AppDirectoriesOverride::Root(self.dir.clone()));
        }
    }

    pub fn webview_dir(&self) -> Option<PathBuf> {
        self.isolated().then(|| self.dir.join("webview"))
    }

    /// Short-lived files (PDF output). The portable version keeps them on the stick as well.
    pub fn temp_dir(&self) -> PathBuf {
        if self.portable() { self.dir.join("tmp") } else { std::env::temp_dir() }
    }
}

/// `GOTHAM_PORTABLE_IMPORT`: `Some(true)` for yes, `Some(false)` for no, `None` to ask.
fn preset_answer(value: Option<OsString>) -> Option<bool> {
    match value?.to_string_lossy().trim().to_ascii_lowercase().as_str() {
        "yes" | "ja" | "1" | "true" => Some(true),
        "no" | "nein" | "0" | "false" => Some(false),
        _ => None,
    }
}

fn size_text(bytes: u64) -> String {
    let mb = bytes as f64 / 1_048_576.0;
    if mb < 1.0 { "unter 1 MB".into() } else { format!("{mb:.0} MB") }
}

fn question(offer: &Offer, dir: &Path) -> String {
    let mut items = vec![];
    if let Some(bytes) = offer.database {
        items.push(format!("• Datenbank mit Fällen, Objekten, Meldungen und Einstellungen ({})", size_text(bytes)));
        if offer.documents > 0 {
            items.push(format!("• {} importierte Dokumente", offer.documents));
        }
    }
    if !offer.secrets.is_empty() {
        items.push(format!("• {} API-Schlüssel aus dem Windows-Anmeldespeicher", offer.secrets.len()));
    }
    let mut text = format!(
        "Daten und Schlüssel von diesem PC übernehmen?\n\n\
         Auf diesem PC gibt es eine installierte Version von Palantir GOTHAM mit:\n{}\n\n\
         Ja: Kopie in den Datenordner dieser portablen Version:\n{}\n\
         Die installierte Version und ihre Daten bleiben unverändert.",
        items.join("\n"),
        dir.display()
    );
    if offer.database.is_some() {
        text.push_str(" Auf einem USB-Stick kann das Kopieren einige Minuten dauern; das Fenster erscheint danach.");
    }
    if !offer.secrets.is_empty() {
        text.push_str(&format!(
            "\nDie Schlüssel liegen danach im Klartext in {}\\{}. Den Ordner nur auf verschlüsselten Datenträgern aufbewahren.",
            PORTABLE_DATA,
            portable::SECRETS_FILE
        ));
    }
    text.push_str("\n\nNein: Leer starten. Die Frage kommt dann nicht wieder.");
    text
}

fn failure_text(error: &CoreError) -> String {
    format!(
        "Die Übernahme ist fehlgeschlagen:\n{}\n\n\
         Es wurde nichts übernommen; die installierte Version ist unverändert.\n\n\
         Ja: Leer starten. Die Frage kommt dann nicht wieder.\n\
         Nein: Beenden. Beim nächsten Start wird erneut gefragt, zum Beispiel nachdem die installierte Version geschlossen wurde.",
        error.message
    )
}

fn problems_text(report: &ImportReport) -> String {
    let mut done = vec![];
    if report.database {
        done.push("Datenbank".to_string());
        done.push(format!("{} Dokumente", report.documents));
    }
    done.push(format!("{} Schlüssel", report.secrets));
    let mut list: Vec<String> = report.problems.iter().take(12).map(|p| format!("• {p}")).collect();
    if report.problems.len() > list.len() {
        list.push(format!("• … und {} weitere", report.problems.len() - list.len()));
    }
    format!(
        "Übernommen: {}.\n\nNicht übernommen:\n{}\n\nFehlende Schlüssel lassen sich in der App neu eintragen (Einstellungen → Datenquellen).",
        done.join(", "),
        list.join("\n")
    )
}

#[cfg(windows)]
mod dialog {
    use ::windows::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_ICONQUESTION, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MB_YESNO, MESSAGEBOX_STYLE, MessageBoxW,
    };
    use ::windows::core::HSTRING;

    const TITLE: &str = "Palantir GOTHAM Portable";

    fn show(text: &str, style: MESSAGEBOX_STYLE) -> bool {
        // SAFETY: both strings outlive the modal call; no owner window exists yet.
        unsafe { MessageBoxW(None, &HSTRING::from(text), &HSTRING::from(TITLE), style | MB_SETFOREGROUND) == IDYES }
    }

    pub fn ask(text: &str) -> bool {
        show(text, MB_YESNO | MB_ICONQUESTION)
    }

    pub fn ask_warning(text: &str) -> bool {
        show(text, MB_YESNO | MB_ICONWARNING)
    }

    pub fn warn(text: &str) {
        show(text, MB_OK | MB_ICONWARNING);
    }

    /// Held while the first start checks and copies, so that a second start in the meantime waits instead of
    /// asking again or opening a half-copied folder. Released on drop or when the process ends.
    pub struct Guard(::windows::Win32::Foundation::HANDLE);

    impl Guard {
        pub fn acquire(identifier: &str) -> Option<Guard> {
            use ::windows::Win32::System::Threading::{CreateMutexW, INFINITE, WaitForSingleObject};
            use ::windows::Win32::Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0};
            // SAFETY: plain Win32 calls; the handle is closed in Drop.
            unsafe {
                let handle = CreateMutexW(None, false, &HSTRING::from(format!("Local\\{identifier}-first-start"))).ok()?;
                let waited = WaitForSingleObject(handle, INFINITE);
                if waited == WAIT_OBJECT_0 || waited == WAIT_ABANDONED {
                    Some(Guard(handle))
                } else {
                    let _ = ::windows::Win32::Foundation::CloseHandle(handle);
                    None
                }
            }
        }
    }

    impl Drop for Guard {
        fn drop(&mut self) {
            // SAFETY: this thread owns the mutex since `acquire`.
            unsafe {
                let _ = ::windows::Win32::System::Threading::ReleaseMutex(self.0);
                let _ = ::windows::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(not(windows))]
mod dialog {
    pub fn ask(_: &str) -> bool {
        false
    }
    pub fn ask_warning(_: &str) -> bool {
        true
    }
    pub fn warn(_: &str) {}
    pub struct Guard;
    impl Guard {
        pub fn acquire(_: &str) -> Option<Guard> {
            Some(Guard)
        }
    }
}

/// Outcome of the first start, for the core log once it is open.
pub enum Takeover {
    Done(ImportReport),
    Failed(String),
}

/// First start of the portable version: offers the data of an installed copy and copies it before anything opens the
/// database. Returns `None` when there was nothing to offer or the user declined. Ends the process when the copy
/// failed and the user chose to quit (the folder then stays without a database, so the next start asks again).
pub fn first_start(profile: &Profile, identifier: &str, keys: &FileStore) -> Option<Takeover> {
    if !profile.portable() {
        return None;
    }
    let installed = installed_dir(std::env::var_os("APPDATA"))?;
    let _guard = dialog::Guard::acquire(identifier);
    let offer = portable::offer(&profile.dir, &installed, &KeyringStore)?;
    let preset = preset_answer(std::env::var_os(IMPORT_ENV));
    if !preset.unwrap_or_else(|| dialog::ask(&question(&offer, &profile.dir))) {
        return None;
    }
    match portable::import(&profile.dir, &installed, &KeyringStore, keys) {
        Ok(report) => {
            if !report.problems.is_empty() {
                let text = problems_text(&report);
                eprintln!("{APP_NAME}: {text}");
                if preset.is_none() {
                    dialog::warn(&text);
                }
            }
            Some(Takeover::Done(report))
        }
        Err(e) => {
            eprintln!("{APP_NAME}: takeover failed: {}", e.message);
            if preset.is_none() && !dialog::ask_warning(&failure_text(&e)) {
                std::process::exit(1);
            }
            Some(Takeover::Failed(e.message))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exe_in(dir: &Path) -> Option<PathBuf> {
        Some(dir.join("Palantir GOTHAM.exe"))
    }

    #[test]
    fn marker_next_to_the_exe_switches_to_portable() {
        let tmp = tempfile::tempdir().unwrap();
        let appdata = Some(OsString::from(r"C:\Users\x\AppData\Roaming"));
        let installed = Profile::resolve_from(None, appdata.clone(), exe_in(tmp.path())).unwrap();
        assert_eq!(installed, Profile { dir: PathBuf::from(r"C:\Users\x\AppData\Roaming\Palantir GOTHAM"), kind: Kind::Installed });
        assert!(installed.webview_dir().is_none());

        std::fs::write(tmp.path().join(PORTABLE_MARKER), "portable").unwrap();
        let portable = Profile::resolve_from(None, appdata.clone(), exe_in(tmp.path())).unwrap();
        assert_eq!(portable, Profile { dir: tmp.path().join("data"), kind: Kind::Portable });
        assert_eq!(portable.webview_dir(), Some(tmp.path().join("data").join("webview")));
        assert_eq!(portable.temp_dir(), tmp.path().join("data").join("tmp"));
        // works without APPDATA too (another PC, odd environment)
        assert!(Profile::resolve_from(None, None, exe_in(tmp.path())).unwrap().portable());

        // GOTHAM_DATA_DIR wins over the marker
        let isolated = Profile::resolve_from(Some(tmp.path().join("other").into()), appdata, exe_in(tmp.path())).unwrap();
        assert_eq!(isolated.kind, Kind::Isolated);
        assert_eq!(isolated.dir, tmp.path().join("other"));
        assert!(Profile::resolve_from(Some(OsString::from("  ")), None, None).is_err(), "blank variable, no APPDATA");
    }

    #[test]
    fn a_folder_named_like_the_marker_does_not_count() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join(PORTABLE_MARKER)).unwrap();
        let p = Profile::resolve_from(None, Some(OsString::from(r"C:\A")), exe_in(tmp.path())).unwrap();
        assert_eq!(p.kind, Kind::Installed);
    }

    #[test]
    fn portable_copies_get_their_own_single_instance_key() {
        let base = "local.gotham.workspace";
        let at = |dir: &str, kind| Profile { dir: PathBuf::from(dir), kind };
        assert_eq!(at(r"C:\x", Kind::Installed).identifier(base), base);
        assert_eq!(at(r"C:\x", Kind::Isolated).identifier(base), base);
        let a = at(r"E:\Palantir GOTHAM Portable\data", Kind::Portable).identifier(base);
        assert!(a.starts_with("local.gotham.workspace.portable-") && a.len() == base.len() + ".portable-".len() + 16, "{a}");
        assert!(!a.contains('\\'), "mutex names must not contain a backslash");
        assert_eq!(a, at(r"e:\palantir gotham portable\DATA", Kind::Portable).identifier(base), "same copy, same key");
        assert_ne!(a, at(r"F:\Palantir GOTHAM Portable\data", Kind::Portable).identifier(base), "another copy");
    }

    #[test]
    fn isolated_profiles_move_tauri_folders_into_the_data_folder() {
        let context = || {
            let mut c = tauri::test::mock_context::<tauri::test::MockRuntime, _>(tauri::test::noop_assets());
            c.config_mut().identifier = "local.gotham.workspace".into();
            c
        };
        let mut ctx = context();
        let base = ctx.config().identifier.clone();
        let portable = Profile { dir: PathBuf::from(r"E:\P\data"), kind: Kind::Portable };
        portable.apply(&mut ctx);
        assert_eq!(ctx.config().identifier, portable.identifier(&base));
        assert_eq!(ctx.config().app.app_directories_override, Some(AppDirectoriesOverride::Root(PathBuf::from(r"E:\P\data"))));

        let mut ctx = context();
        Profile { dir: PathBuf::from(r"C:\A\Palantir GOTHAM"), kind: Kind::Installed }.apply(&mut ctx);
        assert_eq!(ctx.config().identifier, base, "the installed version keeps its identifier");
        assert_eq!(ctx.config().app.app_directories_override, None);
    }

    #[test]
    fn preset_answer_for_automated_runs() {
        assert_eq!(preset_answer(Some("yes".into())), Some(true));
        assert_eq!(preset_answer(Some(" NEIN ".into())), Some(false));
        assert_eq!(preset_answer(Some("maybe".into())), None);
        assert_eq!(preset_answer(None), None);
    }

    #[test]
    fn texts_name_counts_and_the_plain_text_file() {
        let offer = Offer { database: Some(246_226_944), documents: 5, secrets: vec!["windy".into(), "geoapify".into()] };
        let q = question(&offer, Path::new(r"E:\P\data"));
        assert!(q.starts_with("Daten und Schlüssel von diesem PC übernehmen?"), "{q}");
        assert!(q.contains("235 MB") && q.contains("5 importierte Dokumente") && q.contains("2 API-Schlüssel"), "{q}");
        assert!(q.contains(r"data\secrets.json") && q.contains("Klartext"), "{q}");
        assert!(!q.contains("windy"), "no key names needed in the question");
        let only_keys = question(&Offer { database: None, documents: 0, secrets: vec!["windy".into()] }, Path::new("D"));
        assert!(!only_keys.contains("Datenbank") && !only_keys.contains("Minuten"), "{only_keys}");

        let report = ImportReport { database: true, documents: 5, secrets: 6, problems: vec!["key fred: credential store: x".into()] };
        let p = problems_text(&report);
        assert!(p.contains("Datenbank, 5 Dokumente, 6 Schlüssel") && p.contains("key fred"), "{p}");
        assert!(failure_text(&CoreError::io("disk full")).contains("disk full"));
    }
}
