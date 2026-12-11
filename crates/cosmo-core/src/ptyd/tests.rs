//! The core in a thread of the test, in a temp folder (never the user's
//! core): a shell runs in it, the window detaches and attaches again, the
//! output made meanwhile is there, input reaches it, kill and stop work.

use super::*;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What a window would show: the screen rebuilt from the snapshot, then
/// the live output.
#[derive(Default)]
pub(crate) struct Screen {
    bytes: Mutex<Vec<u8>>,
    exited: Mutex<Option<bool>>,
    snapshots: Mutex<usize>,
}

impl Sink for Screen {
    fn output(&self, bytes: &[u8]) {
        self.bytes.lock().unwrap().extend_from_slice(bytes);
    }
    fn snapshot(&self, _cols: u16, _rows: u16, bytes: &[u8], exited: Option<bool>) {
        *self.snapshots.lock().unwrap() += 1;
        self.bytes.lock().unwrap().extend_from_slice(bytes);
        if exited.is_some() {
            *self.exited.lock().unwrap() = exited;
        }
    }
    fn exited(&self, success: bool) {
        *self.exited.lock().unwrap() = Some(success);
    }
}

impl Screen {
    pub(crate) fn text(&self) -> String {
        let mut vt = crate::vt::Vt::new(100, 30);
        vt.write(&self.bytes.lock().unwrap());
        vt.history_text()
    }
}

pub(crate) fn wait_for(what: &str, limit: Duration, mut f: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !f() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// A plain shell, and a line for it that prints `word` after a second
/// without the typed line itself containing `word`.
pub(crate) fn shell() -> (String, Vec<String>) {
    if cfg!(windows) { ("cmd.exe".into(), vec!["/q".into()]) } else { ("/bin/sh".into(), vec![]) }
}

pub(crate) fn later(word: &str) -> String {
    let (a, b) = word.split_at(word.len() / 2);
    if cfg!(windows) { format!("ping -n 2 127.0.0.1 >nul & echo {a}^{b}\r") } else { format!("sleep 1; echo {a}\"\"{b}\r") }
}

pub(crate) fn now(word: &str) -> String {
    let (a, b) = word.split_at(word.len() / 2);
    if cfg!(windows) { format!("echo {a}^{b}\r") } else { format!("echo {a}\"\"{b}\r") }
}

fn temp_dir() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ptyd-test"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn sessions_survive_detach_and_attach_warm() {
    let dir = temp_dir();
    let core = server::spawn_in_thread(&dir).unwrap();
    assert!(server::spawn_in_thread(&dir).is_err(), "one core per folder");
    let info = read_info(&dir).unwrap();
    assert_eq!(info.protocol, PROTOCOL);
    assert_eq!(info.token.len(), 64);

    // A window starts a shell in the core.
    let client = Client::connect(&dir).unwrap();
    let screen = Arc::new(Screen::default());
    let (program, args) = shell();
    let meta = serde_json::json!({ "kind": "terminal" });
    client.spawn("term-1", &program, &args, &dir, &[], 100, 30, meta.clone(), screen.clone()).unwrap();
    client.input("term-1", now("first-marker").as_bytes());
    wait_for("the first marker", Duration::from_secs(20), || screen.text().contains("first-marker"));
    // Something that prints after the window has gone.
    client.input("term-1", later("while-away").as_bytes());
    std::thread::sleep(Duration::from_millis(100));
    drop(client);

    // The window comes back: the shell never stopped, and what it printed
    // meanwhile is on the screen.
    std::thread::sleep(Duration::from_millis(5000));
    let client = Client::connect(&dir).unwrap();
    let list = client.list().unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].key, "term-1");
    assert_eq!(list[0].exited, None);
    assert_eq!(list[0].meta, meta);
    assert_eq!(list[0].attached, 0, "nobody attached while away");
    let back = Arc::new(Screen::default());
    assert_eq!(client.attach("term-1", back.clone()).unwrap(), None);
    assert_eq!(*back.snapshots.lock().unwrap(), 1);
    let text = back.text();
    assert!(text.contains("first-marker") && text.contains("while-away"), "{text}");
    // Typing reaches the same shell.
    client.input("term-1", now("again-marker").as_bytes());
    wait_for("the shell to answer after attaching", Duration::from_secs(20), || back.text().contains("again-marker"));
    client.resize("term-1", 90, 25, 8, 16);
    assert_eq!(client.list().unwrap()[0].attached, 1);

    // A second session, then kill: the window hears that it ended.
    let other = Arc::new(Screen::default());
    client.spawn("term-2", &program, &args, &dir, &[], 80, 24, Value::Null, other.clone()).unwrap();
    assert!(client.spawn("term-2", &program, &args, &dir, &[], 80, 24, Value::Null, other.clone()).is_err(), "a running key is not started twice");
    client.kill("term-2").unwrap();
    wait_for("the killed shell to end", Duration::from_secs(20), || other.exited.lock().unwrap().is_some());
    assert!(client.list().unwrap().iter().any(|s| s.key == "term-2" && s.exited.is_some()));
    client.forget("term-2");
    wait_for("the ended session to go", Duration::from_secs(5), || client.list().unwrap().len() == 1);

    // A wrong token is refused.
    let mut bad = read_info(&dir).unwrap();
    bad.token = "0".repeat(64);
    std::fs::write(info_path(&dir), serde_json::to_vec(&bad).unwrap()).unwrap();
    assert!(Client::connect(&dir).is_err());
    std::fs::write(info_path(&dir), serde_json::to_vec(&info).unwrap()).unwrap();

    // Quit completely: the shell ends and the core stops.
    client.shutdown().unwrap();
    wait_for("the shell to end on shutdown", Duration::from_secs(20), || back.exited.lock().unwrap().is_some());
    assert!(read_info(&dir).is_none());
    assert!(core.session_keys().iter().all(|k| k == "term-1"));
    drop(core);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn frames_and_keys_round_trip() {
    let body = keyed("run-1", b"\x1b[31mhi");
    assert_eq!(unkey(&body), Some(("run-1".to_string(), &b"\x1b[31mhi"[..])));
    assert_eq!(unkey(&[5]), None);
    let mut buf = Vec::new();
    ipc::write_frame(&mut buf, TAG_OUTPUT, &body).unwrap();
    let mut r = &buf[..];
    assert_eq!(ipc::read_frame(&mut r).unwrap(), Some((TAG_OUTPUT, body)));
    assert_eq!(ipc::read_frame(&mut r).unwrap(), None);
    let req = Request { seq: 3, op: Op::Kill { key: "k".into() } };
    let text = serde_json::to_string(&req).unwrap();
    assert_eq!(text, r#"{"seq":3,"op":"kill","key":"k"}"#);
    let theme = crate::vt::Theme::light();
    assert_eq!(WireTheme::from(&theme).theme(), theme);
    assert_ne!(new_token(), new_token());
}
