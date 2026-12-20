//! Closing app windows only after their page has saved pending changes (FIX5, built in with FIX7).
//!
//! The page writes settings 400 ms and the session 800 ms after a change. It also writes them on `pagehide`, but an IPC
//! request from an unloading WebView2 page can be cut off, so a change made just before closing could be lost. Therefore a
//! close request of an app window is held back first: the page gets the DOM event `gotham:before-close`, saves (settings,
//! and in the main window also the session; `src/core/close-guard.ts`) and answers with `close_window`. Then the window is
//! destroyed. Without an answer it is destroyed after `GRACE` anyway, so a hung or half-loaded page never keeps a window open.
//!
//! Closing the main window ends the app (`lib.rs`), which takes the detached windows (views, Operations window) with it. So a
//! close of the main window asks every app window to save and waits for all answers (or `GRACE`) before the main window
//! goes. A detached window waits only for itself. Web and print windows are not app windows and close at once.

use crate::windows::{MAIN, is_app_window};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Runtime};

/// Longest wait for the pages before a window closes anyway. The page itself gives its tasks 1.2 s (`SAVE_BUDGET_MS`).
pub const GRACE: Duration = Duration::from_millis(1500);
const POLL: Duration = Duration::from_millis(20);
/// Runs in the page; `src/core/close-guard.ts` listens for it.
const NOTIFY: &str = "window.dispatchEvent(new CustomEvent('gotham:before-close'))";

/// Windows being closed and pages whose answer is still missing.
#[derive(Default)]
pub struct CloseGuard {
    inner: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// Windows whose close is under way; a task destroys them.
    closing: HashSet<String>,
    /// Pages asked to save that have not answered yet.
    waiting: HashSet<String>,
}

/// What a close request has to do.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Request {
    /// Pages to ask now (not already asked by another close that is still waiting).
    pub notify: Vec<String>,
    /// Pages whose answer the close waits for.
    pub wait_for: Vec<String>,
}

impl CloseGuard {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        // A panic while holding the lock leaves plain sets behind; they are still usable.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A close request for `label`; `open` lists the open windows. `None`: a close of this window is already under way.
    pub(crate) fn request(&self, label: &str, open: &[String]) -> Option<Request> {
        let mut s = self.state();
        if !s.closing.insert(label.to_string()) {
            return None;
        }
        let mut wait_for: Vec<String> = if label == MAIN {
            let mut all: Vec<String> = open.iter().filter(|l| is_app_window(l)).cloned().collect();
            all.sort();
            all.dedup();
            // the main window first, so its page (session and settings) is asked before the others
            all.sort_by_key(|l| l != MAIN);
            all
        } else {
            Vec::new()
        };
        if !wait_for.iter().any(|l| l == label) {
            wait_for.insert(0, label.to_string());
        }
        let notify = wait_for.iter().filter(|l| s.waiting.insert((*l).clone())).cloned().collect();
        Some(Request { notify, wait_for })
    }

    /// The page of `label` has saved. False if nothing was waiting for it (then `close_window` closes normally).
    pub(crate) fn answered(&self, label: &str) -> bool {
        self.state().waiting.remove(label)
    }

    /// Is any of these pages still saving?
    pub(crate) fn pending(&self, labels: &[String]) -> bool {
        let s = self.state();
        labels.iter().any(|l| s.waiting.contains(l))
    }

    /// The wait is over: pages of `labels` that did not answer are no longer waited for, so a later close asks them again.
    /// Returns them.
    pub(crate) fn expire(&self, labels: &[String]) -> Vec<String> {
        let mut s = self.state();
        labels.iter().filter(|l| s.waiting.remove(l.as_str())).cloned().collect()
    }

    /// The window is gone (destroyed by the guard or otherwise), or destroying it failed.
    pub(crate) fn forget(&self, label: &str) {
        let mut s = self.state();
        s.closing.remove(label);
        s.waiting.remove(label);
    }
}

fn log<R: Runtime>(app: &AppHandle<R>, level: &str, message: &str) {
    if let Some(core) = app.try_state::<gotham_core::Core>() {
        core.log(level, "shell", message);
    }
}

/// Called for `CloseRequested`. True: hold the close back (`prevent_close`); the guard destroys the window later.
pub fn hold<R: Runtime>(app: &AppHandle<R>, label: &str) -> bool {
    if !is_app_window(label) {
        return false;
    }
    let guard = app.state::<CloseGuard>();
    let open: Vec<String> = app.webview_windows().into_keys().collect();
    let Some(request) = guard.request(label, &open) else {
        // Second click on the close button while the page saves: the running close finishes the job.
        return true;
    };
    for target in &request.notify {
        let sent = app.get_webview_window(target).map(|w| w.eval(NOTIFY));
        if !matches!(sent, Some(Ok(()))) {
            // Nobody there to answer: do not wait for it.
            guard.answered(target);
        }
    }
    let app = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn(async move {
        let deadline = Instant::now() + GRACE;
        while Instant::now() < deadline && app.state::<CloseGuard>().pending(&request.wait_for) {
            tokio::time::sleep(POLL).await;
        }
        let guard = app.state::<CloseGuard>();
        let late = guard.expire(&request.wait_for);
        if !late.is_empty() {
            log(&app, "warn", &format!("closing {label} without an answer from {late:?} after {} ms", GRACE.as_millis()));
        }
        match app.get_webview_window(&label) {
            // `destroy` closes without a new `CloseRequested`; `Destroyed` then clears the guard (lib.rs).
            Some(window) => {
                if let Err(e) = window.destroy() {
                    guard.forget(&label);
                    log(&app, "error", &format!("could not close {label}: {e}"));
                }
            }
            None => guard.forget(&label),
        }
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn main_waits_for_every_app_window() {
        let g = CloseGuard::default();
        let open = labels(&["view-panel-live-tv", "main", "view-ops-germany", "web-vesselfinder-1", "print-1"]);
        let r = g.request(MAIN, &open).expect("first request");
        assert_eq!(r.wait_for, labels(&["main", "view-ops-germany", "view-panel-live-tv"]));
        assert_eq!(r.notify, r.wait_for);
        assert!(g.pending(&r.wait_for));
        // a second click while saving starts nothing new
        assert_eq!(g.request(MAIN, &open), None);
        assert!(g.answered("main"));
        assert!(g.answered("view-ops-germany"));
        assert!(g.pending(&r.wait_for), "live TV has not answered");
        assert!(g.answered("view-panel-live-tv"));
        assert!(!g.pending(&r.wait_for));
        // an answer nobody waits for is a normal close
        assert!(!g.answered("view-ops-germany"));
    }

    #[test]
    fn a_detached_window_waits_only_for_itself_and_is_not_asked_twice() {
        let g = CloseGuard::default();
        let open = labels(&["main", "view-ops"]);
        let own = g.request("view-ops", &open).expect("view close");
        assert_eq!(own, Request { notify: labels(&["view-ops"]), wait_for: labels(&["view-ops"]) });
        // the main window closes meanwhile: the detached page was already asked
        let main = g.request(MAIN, &open).expect("main close");
        assert_eq!(main.notify, labels(&["main"]));
        assert_eq!(main.wait_for, labels(&["main", "view-ops"]));
        g.answered("view-ops");
        g.answered("main");
        assert!(!g.pending(&main.wait_for) && !g.pending(&own.wait_for));
    }

    #[test]
    fn a_window_can_be_closed_again_after_it_was_forgotten() {
        let g = CloseGuard::default();
        let open = labels(&["main", "view-map"]);
        assert!(g.request("view-map", &open).is_some());
        g.forget("view-map");
        assert!(!g.pending(&labels(&["view-map"])));
        assert!(g.request("view-map", &open).is_some(), "a reopened window with the same label is guarded again");
    }

    #[test]
    fn main_without_other_windows_waits_for_itself() {
        let g = CloseGuard::default();
        let r = g.request(MAIN, &[]).expect("request");
        assert_eq!(r.wait_for, labels(&["main"]));
        assert_eq!(r.notify, labels(&["main"]));
    }

    #[test]
    fn pages_that_did_not_answer_in_time_are_asked_again_by_a_later_close() {
        let g = CloseGuard::default();
        let open = labels(&["main", "view-map"]);
        // the main window asks both; the view never answers, closing the main window failed and it stays open
        let main = g.request(MAIN, &open).expect("main close");
        assert!(g.answered("main"));
        assert_eq!(g.expire(&main.wait_for), labels(&["view-map"]));
        assert!(!g.pending(&main.wait_for));
        g.forget(MAIN);
        // closing the view later asks its page again instead of waiting for an answer that was never requested
        let own = g.request("view-map", &open).expect("view close");
        assert_eq!(own.notify, labels(&["view-map"]));
        // a late answer to the expired request is a normal close request again
        assert!(g.answered("view-map"));
        assert!(!g.answered("view-map"));
    }

    #[test]
    fn web_and_print_windows_are_not_waited_for() {
        let g = CloseGuard::default();
        let r = g.request(MAIN, &labels(&["main", "web-osm-1", "print-3"])).expect("request");
        assert_eq!(r.wait_for, labels(&["main"]));
    }
}
