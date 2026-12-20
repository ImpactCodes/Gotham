//! Discord status ("Palantir GOTHAM" with the app icon and the elapsed time) through the IPC pipe of the Discord app on
//! this PC. Off by default (setting `discord.presence`); the pipe is only opened after the user switches it on, and
//! switching off clears the status and closes the pipe. The status carries no content: no details, no state, no
//! images, only the start time. Nothing goes to the internet from here; the Discord app shows the status.
//!
//! Protocol: frames of opcode (u32 LE), length (u32 LE) and JSON. Handshake (op 0) with the application ID, then
//! `SET_ACTIVITY` commands (op 1). Discord answers pings (op 3) with pongs (op 4) and ends with close (op 2).

use gotham_core::Core;
use serde_json::{Value, json};
use std::io;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

/// Discord application of Palantir GOTHAM (public, not a secret).
pub const CLIENT_ID: &str = "1583857090886242387";
const OP_HANDSHAKE: u32 = 0;
const OP_FRAME: u32 = 1;
const OP_CLOSE: u32 = 2;
const OP_PING: u32 = 3;
const OP_PONG: u32 = 4;
/// Largest frame accepted from Discord; anything bigger means the stream is out of step.
const MAX_FRAME: usize = 1 << 20;
/// Pause between connection attempts and between checks of an open connection.
const RETRY: Duration = Duration::from_secs(30);
const REPLY_TIMEOUT: Duration = Duration::from_secs(5);
/// How long switching off or quitting waits for the status to be cleared.
const STOP_WAIT: Duration = Duration::from_secs(2);

pub fn encode(op: u32, payload: &Value) -> Vec<u8> {
    let body = payload.to_string().into_bytes();
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend_from_slice(&op.to_le_bytes());
    frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
    frame.extend_from_slice(&body);
    frame
}

/// One frame from the front of `buf`: `Ok(None)` while incomplete, else opcode, payload and bytes used.
pub fn decode(buf: &[u8]) -> io::Result<Option<(u32, Value, usize)>> {
    if buf.len() < 8 {
        return Ok(None);
    }
    let op = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
    let len = u32::from_le_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
    if len > MAX_FRAME {
        return Err(io::Error::new(io::ErrorKind::InvalidData, format!("frame of {len} bytes")));
    }
    if buf.len() < 8 + len {
        return Ok(None);
    }
    let payload = if len == 0 { Value::Null } else { serde_json::from_slice(&buf[8..8 + len]).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))? };
    Ok(Some((op, payload, 8 + len)))
}

/// What Discord shows: the app (name and icon from the application) and how long it has been running. Deliberately
/// nothing else, so no case, search, place or source can ever appear in someone's friend list.
pub fn activity(started_secs: u64) -> Value {
    json!({ "timestamps": { "start": started_secs } })
}

/// A connection to the Discord app. `receive` returns `Ok(None)` when nothing arrived within `timeout`.
pub trait Link: Send {
    fn send(&mut self, frame: &[u8]) -> io::Result<()>;
    fn receive(&mut self, timeout: Duration) -> io::Result<Option<(u32, Value)>>;
}

fn closed(payload: &Value) -> io::Error {
    let message = payload.get("message").and_then(Value::as_str).unwrap_or("closed by Discord");
    io::Error::new(io::ErrorKind::ConnectionAborted, message.to_string())
}

/// Waits for a frame that `accept` takes, answering pings on the way.
fn reply(link: &mut dyn Link, accept: impl Fn(&Value) -> bool) -> io::Result<Value> {
    let deadline = Instant::now() + REPLY_TIMEOUT;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match link.receive(left)? {
            Some((OP_FRAME, v)) if accept(&v) => return Ok(v),
            Some((OP_PING, v)) => link.send(&encode(OP_PONG, &v))?,
            Some((OP_CLOSE, v)) => return Err(closed(&v)),
            Some(_) => {}
            None => return Err(io::Error::new(io::ErrorKind::TimedOut, "Discord did not answer")),
        }
    }
}

fn handshake(link: &mut dyn Link) -> io::Result<()> {
    link.send(&encode(OP_HANDSHAKE, &json!({ "v": 1, "client_id": CLIENT_ID })))?;
    reply(link, |v| v.get("evt").and_then(Value::as_str) == Some("READY")).map(|_| ())
}

/// Sets the status, or clears it with `Value::Null`.
fn set_activity(link: &mut dyn Link, activity: Value, nonce: u64) -> io::Result<()> {
    let nonce = format!("gotham-{nonce}");
    let command = json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": activity }, "nonce": nonce });
    link.send(&encode(OP_FRAME, &command))?;
    let answer = reply(link, |v| v.get("nonce").and_then(Value::as_str) == Some(nonce.as_str()))?;
    if answer.get("evt").and_then(Value::as_str) == Some("ERROR") {
        let message = answer.pointer("/data/message").and_then(Value::as_str).unwrap_or("error");
        return Err(io::Error::other(format!("Discord refused the status: {message}")));
    }
    Ok(())
}

/// Reads what Discord sent in the meantime; false once the connection is gone.
fn alive(link: &mut dyn Link) -> bool {
    loop {
        match link.receive(Duration::ZERO) {
            Ok(None) => return true,
            Ok(Some((OP_PING, v))) => {
                if link.send(&encode(OP_PONG, &v)).is_err() {
                    return false;
                }
            }
            Ok(Some((OP_CLOSE, _))) | Err(_) => return false,
            Ok(Some(_)) => {}
        }
    }
}

pub type Connector = Arc<dyn Fn() -> Option<Box<dyn Link>> + Send + Sync>;
type Log = Arc<dyn Fn(&str, &str) + Send + Sync>;

/// Keeps the status up while running: connects, sets the status, checks the connection every 30 s and reconnects
/// quietly when Discord was closed or started later. On stop it clears the status and closes the pipe.
fn worker(connect: Connector, stop: Receiver<()>, started_secs: u64, retry: Duration, log: Log) {
    let mut link: Option<Box<dyn Link>> = None;
    let mut nonce = 0u64;
    let mut reachable: Option<bool> = None;
    loop {
        if link.is_none() {
            let mut connected = connect();
            if let Some(l) = connected.as_mut() {
                nonce += 1;
                if let Err(e) = handshake(l.as_mut()).and_then(|()| set_activity(l.as_mut(), activity(started_secs), nonce)) {
                    log("warn", &format!("Discord status not set: {e}"));
                    connected = None;
                }
            }
            if reachable != Some(connected.is_some()) {
                reachable = Some(connected.is_some());
                log("info", if connected.is_some() { "Discord status shown" } else { "Discord app not reachable; trying again every 30 s" });
            }
            link = connected;
        }
        match stop.recv_timeout(retry) {
            Err(RecvTimeoutError::Timeout) => {
                if let Some(l) = link.as_mut()
                    && !alive(l.as_mut())
                {
                    link = None;
                    reachable = None;
                }
            }
            // stop, or the owner is gone
            _ => {
                if let Some(mut l) = link.take() {
                    nonce += 1;
                    let _ = set_activity(l.as_mut(), Value::Null, nonce);
                }
                return;
            }
        }
    }
}

struct Running {
    stop: Sender<()>,
    done: Receiver<()>,
}

/// The status switch. Nothing runs and no pipe is opened until `set(true)`.
pub struct Presence {
    running: Mutex<Option<Running>>,
    connect: Connector,
    started_secs: u64,
    retry: Duration,
}

impl Presence {
    pub fn new(connect: Connector, retry: Duration) -> Self {
        let started_secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        Presence { running: Mutex::new(None), connect, started_secs, retry }
    }

    /// Blocks up to two seconds when switching off, so that the status is cleared before a new one can be set.
    fn set(&self, enabled: bool, log: Log) {
        let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
        if enabled {
            if running.is_none() {
                let (stop, stop_rx) = mpsc::channel();
                let (done_tx, done) = mpsc::channel();
                let (connect, started, retry) = (self.connect.clone(), self.started_secs, self.retry);
                let spawned = std::thread::Builder::new().name("discord-presence".into()).spawn(move || {
                    worker(connect, stop_rx, started, retry, log);
                    let _ = done_tx.send(());
                });
                if spawned.is_ok() {
                    *running = Some(Running { stop, done });
                }
            }
        } else if let Some(r) = running.take() {
            let _ = r.stop.send(());
            let _ = r.done.recv_timeout(STOP_WAIT);
        }
    }

    #[cfg(test)]
    fn is_running(&self) -> bool {
        self.running.lock().unwrap_or_else(PoisonError::into_inner).is_some()
    }
}

#[cfg(windows)]
mod pipe {
    use super::{Link, decode};
    use serde_json::Value;
    use std::fs::File;
    use std::io::{self, Read, Write};
    use std::os::windows::io::AsRawHandle;
    use std::time::{Duration, Instant};

    pub struct Pipe {
        file: File,
        buf: Vec<u8>,
    }

    /// The Discord app listens on `discord-ipc-0` to `-9` (several when more than one client runs).
    pub fn open() -> Option<Box<dyn Link>> {
        (0..10).find_map(|i| {
            let file = std::fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{i}")).ok()?;
            Some(Box::new(Pipe { file, buf: Vec::new() }) as Box<dyn Link>)
        })
    }

    impl Pipe {
        /// Bytes waiting in the pipe; an error once Discord closed it.
        fn waiting(&self) -> io::Result<u32> {
            use ::windows::Win32::Foundation::HANDLE;
            use ::windows::Win32::System::Pipes::PeekNamedPipe;
            let mut available = 0u32;
            // SAFETY: the handle belongs to `self.file` and stays open for the call; no buffer is passed.
            unsafe { PeekNamedPipe(HANDLE(self.file.as_raw_handle()), None, 0, None, Some(&mut available), None) }
                .map_err(|e| io::Error::new(io::ErrorKind::BrokenPipe, e.message()))?;
            Ok(available)
        }
    }

    impl Link for Pipe {
        fn send(&mut self, frame: &[u8]) -> io::Result<()> {
            self.file.write_all(frame)?;
            self.file.flush()
        }

        /// Reads only what is waiting, so a silent Discord never blocks the thread.
        fn receive(&mut self, timeout: Duration) -> io::Result<Option<(u32, Value)>> {
            let deadline = Instant::now() + timeout;
            loop {
                if let Some((op, payload, used)) = decode(&self.buf)? {
                    self.buf.drain(..used);
                    return Ok(Some((op, payload)));
                }
                let n = self.waiting()? as usize;
                if n > 0 {
                    let start = self.buf.len();
                    self.buf.resize(start + n, 0);
                    let got = self.file.read(&mut self.buf[start..])?;
                    self.buf.truncate(start + got);
                    if got == 0 {
                        return Err(io::ErrorKind::UnexpectedEof.into());
                    }
                    continue;
                }
                if Instant::now() >= deadline {
                    return Ok(None);
                }
                std::thread::sleep(Duration::from_millis(40));
            }
        }
    }
}

#[cfg(windows)]
fn system_connector() -> Connector {
    Arc::new(pipe::open)
}

#[cfg(not(windows))]
fn system_connector() -> Connector {
    Arc::new(|| None)
}

pub fn presence() -> Presence {
    Presence::new(system_connector(), RETRY)
}

fn core_log(app: &AppHandle) -> Log {
    let app = app.clone();
    Arc::new(move |level: &str, message: &str| {
        if let Some(core) = app.try_state::<Core>() {
            core.log(level, "discord", message);
        }
    })
}

/// Switches the Discord status on or off (setting `discord.presence`).
#[tauri::command]
pub async fn discord_presence(app: AppHandle, presence: State<'_, Arc<Presence>>, enabled: bool) -> gotham_core::Result<()> {
    let presence = presence.inner().clone();
    let log = core_log(&app);
    tauri::async_runtime::spawn_blocking(move || presence.set(enabled, log))
        .await
        .map_err(|e| gotham_core::CoreError::internal(format!("discord: {e}")))
}

/// On exit: clear the status and close the pipe.
pub fn shutdown(app: &AppHandle) {
    if let Some(p) = app.try_state::<Arc<Presence>>() {
        p.set(false, Arc::new(|_: &str, _: &str| {}));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn frames_round_trip() {
        let frame = encode(OP_FRAME, &json!({ "cmd": "SET_ACTIVITY", "n": 1 }));
        assert_eq!(&frame[..4], &1u32.to_le_bytes());
        assert_eq!(u32::from_le_bytes(frame[4..8].try_into().unwrap()) as usize, frame.len() - 8);
        let mut two = frame.clone();
        two.extend(encode(OP_PING, &json!({})));
        let (op, v, used) = decode(&two).unwrap().unwrap();
        assert_eq!((op, v["n"].as_i64(), used), (OP_FRAME, Some(1), frame.len()));
        assert_eq!(decode(&two[used..]).unwrap().unwrap().0, OP_PING);
        assert!(decode(&frame[..frame.len() - 1]).unwrap().is_none(), "incomplete frame waits");
        assert!(decode(&frame[..5]).unwrap().is_none());
        let mut huge = 1u32.to_le_bytes().to_vec();
        huge.extend(u32::MAX.to_le_bytes());
        assert!(decode(&huge).is_err());
        let mut bad = 1u32.to_le_bytes().to_vec();
        bad.extend(3u32.to_le_bytes());
        bad.extend(b"{x}");
        assert!(decode(&bad).is_err());
    }

    #[test]
    fn the_status_carries_no_content() {
        let a = activity(1_766_150_000);
        assert_eq!(a, json!({ "timestamps": { "start": 1_766_150_000u64 } }));
        for key in ["details", "state", "assets", "party", "buttons", "secrets"] {
            assert!(a.get(key).is_none(), "{key}");
        }
    }

    /// Plays Discord: answers the handshake and every command, records what it got.
    struct FakeDiscord {
        sent: Arc<Mutex<Vec<(u32, Value)>>>,
        inbox: VecDeque<(u32, Value)>,
        gone: Arc<std::sync::atomic::AtomicBool>,
    }

    impl Link for FakeDiscord {
        fn send(&mut self, frame: &[u8]) -> io::Result<()> {
            if self.gone.load(Ordering::SeqCst) {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            let (op, v, _) = decode(frame)?.expect("whole frame");
            match op {
                OP_HANDSHAKE => self.inbox.push_back((OP_FRAME, json!({ "cmd": "DISPATCH", "evt": "READY" }))),
                OP_FRAME => self.inbox.push_back((OP_FRAME, json!({ "cmd": v["cmd"], "evt": null, "nonce": v["nonce"] }))),
                _ => {}
            }
            self.sent.lock().unwrap().push((op, v));
            Ok(())
        }
        fn receive(&mut self, _: Duration) -> io::Result<Option<(u32, Value)>> {
            if self.gone.load(Ordering::SeqCst) {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            Ok(self.inbox.pop_front())
        }
    }

    fn quiet() -> Log {
        Arc::new(|_: &str, _: &str| {})
    }

    fn wait_for(what: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !what() {
            assert!(Instant::now() < deadline, "timed out");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn off_by_default_opens_nothing() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let presence = Presence::new(Arc::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
            None
        }), Duration::from_millis(20));
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(attempts.load(Ordering::SeqCst), 0, "no connection attempt before the user switches it on");
        presence.set(false, quiet());
        assert_eq!(attempts.load(Ordering::SeqCst), 0);
        assert!(!presence.is_running());
    }

    #[test]
    fn without_discord_it_retries_quietly_and_stops() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let counter = attempts.clone();
        let presence = Presence::new(Arc::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
            None
        }), Duration::from_millis(20));
        presence.set(true, quiet());
        wait_for(|| attempts.load(Ordering::SeqCst) >= 3);
        presence.set(false, quiet());
        assert!(!presence.is_running());
        let after = attempts.load(Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(100));
        assert_eq!(attempts.load(Ordering::SeqCst), after, "no attempts after switching off");
    }

    #[test]
    fn sets_the_status_reconnects_and_clears_it() {
        let sent = Arc::new(Mutex::new(Vec::new()));
        let gone = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (s, g) = (sent.clone(), gone.clone());
        let presence = Presence::new(
            Arc::new(move || {
                g.store(false, Ordering::SeqCst);
                Some(Box::new(FakeDiscord { sent: s.clone(), inbox: VecDeque::new(), gone: g.clone() }) as Box<dyn Link>)
            }),
            Duration::from_millis(30),
        );
        presence.set(true, quiet());
        presence.set(true, quiet()); // second switch-on does not start a second connection
        wait_for(|| sent.lock().unwrap().len() >= 2);
        {
            let s = sent.lock().unwrap();
            assert_eq!(s[0], (OP_HANDSHAKE, json!({ "v": 1, "client_id": CLIENT_ID })));
            assert_eq!(s[1].0, OP_FRAME);
            assert_eq!(s[1].1["cmd"], "SET_ACTIVITY");
            assert_eq!(s[1].1["args"]["pid"], std::process::id());
            assert_eq!(s[1].1["args"]["activity"], activity(presence.started_secs));
        }
        // Discord quits and comes back: the status is set again.
        gone.store(true, Ordering::SeqCst);
        wait_for(|| sent.lock().unwrap().iter().filter(|(op, _)| *op == OP_HANDSHAKE).count() >= 2);
        wait_for(|| sent.lock().unwrap().iter().filter(|(_, v)| v["cmd"] == "SET_ACTIVITY").count() >= 2);
        presence.set(false, quiet());
        let s = sent.lock().unwrap();
        let last = s.last().unwrap();
        assert_eq!(last.1["cmd"], "SET_ACTIVITY");
        assert_eq!(last.1["args"]["activity"], Value::Null, "switching off clears the status");
        assert!(!presence.is_running());
    }
}
