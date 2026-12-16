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
    lost: std::sync::atomic::AtomicBool,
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
    fn lost(&self) {
        self.lost.store(true, std::sync::atomic::Ordering::Relaxed);
        self.exited(false);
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

/// A session's history shrinks in the core once nobody touches it, and
/// comes back whole to a window that attaches.
#[test]
fn quiet_history_is_compressed_and_reads_back_whole() {
    let dir = temp_dir();
    let core = server::spawn_in_thread(&dir).unwrap();
    let client = Client::connect(&dir).unwrap();
    let screen = Arc::new(Screen::default());
    let (program, args) = shell();
    client.spawn("long", &program, &args, &dir, &[], 100, 30, Value::Null, screen.clone()).unwrap();
    let print = if cfg!(windows) { "for /L %i in (1,1,4000) do @echo history line %i padded with some words to fill the row\r" } else { "i=1; while [ $i -le 4000 ]; do echo \"history line $i padded with some words to fill the row\"; i=$((i+1)); done\r" };
    client.input("long", print.as_bytes());
    wait_for("the last line", Duration::from_secs(60), || screen.text().contains("history line 4000 padded"));
    if !core.memory("long").is_some_and(|m| m.compressible) {
        core.stop();
        return;
    }
    wait_for("the history to be compressed", Duration::from_secs(30), || core.memory("long").is_some_and(|m| m.compressed > 0));
    drop(client);
    let client = Client::connect(&dir).unwrap();
    let back = Arc::new(Screen::default());
    client.attach("long", back.clone()).unwrap();
    let text = back.text();
    assert!(text.contains("history line 2 padded") && text.contains("history line 4000 padded"), "{}", &text[..text.len().min(400)]);
    core.stop();
}

/// A restored terminal's saved screen is kept by the core: a window that
/// attaches later (a new connection, the next start) gets it back, above
/// what the shell printed since. Only the session it was sent for gets it.
#[test]
fn a_saved_screen_stays_with_its_session() {
    let dir = temp_dir();
    let core = server::spawn_in_thread(&dir).unwrap();
    let client = Client::connect(&dir).unwrap();
    let (program, args) = shell();
    let history = b"\x1b[1msaved-line-one\x1b[0m\r\nsaved-line-two\r\n";
    let screen = Arc::new(Screen::default());
    client.spawn_with_history("restored", &program, &args, &dir, &[], 100, 30, Value::Null, history, screen.clone()).unwrap();
    let plain = Arc::new(Screen::default());
    client.spawn("plain", &program, &args, &dir, &[], 100, 30, Value::Null, plain.clone()).unwrap();
    client.input("restored", now("new-marker").as_bytes());
    client.input("plain", now("plain-marker").as_bytes());
    wait_for("the shells' answers", Duration::from_secs(20), || screen.text().contains("new-marker") && plain.text().contains("plain-marker"));
    assert!(!screen.text().contains("saved-line"), "the window that started it shows the saved screen itself");
    drop(client);

    let client = Client::connect(&dir).unwrap();
    let back = Arc::new(Screen::default());
    client.attach("restored", back.clone()).unwrap();
    let text = back.text();
    let (saved, new) = (text.find("saved-line-two"), text.rfind("new-marker"));
    assert!(text.contains("saved-line-one") && saved.is_some() && saved < new, "{text}");
    let other = Arc::new(Screen::default());
    client.attach("plain", other.clone()).unwrap();
    let text = other.text();
    assert!(text.contains("plain-marker") && !text.contains("saved-line"), "{text}");
    core.stop();
}

/// Every core ignores a frame it does not know (a core older than
/// [`TAG_HISTORY`] gets one from a newer app): the connection goes on.
#[test]
fn frames_a_core_does_not_know_are_ignored() {
    let dir = temp_dir();
    let core = server::spawn_in_thread(&dir).unwrap();
    let info = read_info(&dir).unwrap();
    let mut conn = ipc::Conn::connect(&dir).unwrap();
    conn.set_read_timeout(Some(Duration::from_secs(20)));
    let request = |seq, op| serde_json::to_vec(&Request { seq, op }).unwrap();
    ipc::write_frame(&mut conn, TAG_JSON, &request(1, Op::Hello { token: info.token, protocol: PROTOCOL })).unwrap();
    ipc::write_frame(&mut conn, 99, &keyed("x", b"from a newer app")).unwrap();
    ipc::write_frame(&mut conn, TAG_JSON, &request(2, Op::List)).unwrap();
    let mut answered = vec![];
    while answered.len() < 2 {
        let (tag, body) = ipc::read_frame(&mut conn).unwrap().expect("the core answers");
        if tag == TAG_JSON
            && let Ok(Event::Reply { seq, error, .. }) = serde_json::from_slice(&body)
        {
            assert_eq!(error, None);
            answered.push(seq);
        }
    }
    assert_eq!(answered, [1, 2]);
    core.stop();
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

#[cfg(unix)]
fn has(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle)
}

/// A window whose connection drops (as an older core cut off one that fell
/// behind) connects again and is attached again: its sessions never read
/// as ended, their screens come again whole, and typing still reaches them.
#[test]
fn a_dropped_connection_comes_back_without_ending_sessions() {
    let dir = temp_dir();
    let core = server::spawn_in_thread(&dir).unwrap();
    let client = Client::connect(&dir).unwrap();
    let screen = Arc::new(Screen::default());
    let (program, args) = shell();
    client.spawn("kept-1", &program, &args, &dir, &[], 100, 30, Value::Null, screen.clone()).unwrap();
    client.input("kept-1", now("before-drop").as_bytes());
    wait_for("the shell to answer", Duration::from_secs(20), || screen.text().contains("before-drop"));

    core.drop_connections();
    wait_for("the screen to come again", Duration::from_secs(20), || *screen.snapshots.lock().unwrap() >= 1 && client.alive());
    assert_eq!(*screen.exited.lock().unwrap(), None, "a dropped connection is no exit");
    client.input("kept-1", now("after-drop").as_bytes());
    wait_for("the same shell to answer", Duration::from_secs(20), || screen.text().contains("after-drop"));
    assert_eq!(client.list().unwrap().iter().filter(|s| s.key == "kept-1" && s.exited.is_none()).count(), 1);

    // A kill asked for while the connection is down goes once it is back.
    core.drop_connections();
    client.kill_soon("kept-1");
    wait_for("the deferred kill to end the shell", Duration::from_secs(30), || screen.exited.lock().unwrap().is_some());
    assert!(!screen.lost.load(std::sync::atomic::Ordering::Relaxed));

    client.shutdown().unwrap();
    drop(core);
    std::fs::remove_dir_all(&dir).ok();
}

/// A window that stops reading while a program floods its terminal is not
/// cut off: the output it could not take is dropped, and once it reads
/// again it gets the session's screen whole, then the live output.
#[cfg(unix)]
#[test]
fn a_window_that_falls_behind_is_resynced_not_dropped() {
    use std::io::Read as _;
    let dir = temp_dir();
    let core = server::spawn_in_thread(&dir).unwrap();
    let info = read_info(&dir).unwrap();
    let raw = ipc::Conn::connect(&dir).unwrap();
    let mut w = raw.try_clone().unwrap();
    let mut r = raw.try_clone().unwrap();
    let request = |w: &mut ipc::Conn, seq: u64, op: Op| ipc::write_frame(w, TAG_JSON, &serde_json::to_vec(&Request { seq, op }).unwrap()).unwrap();
    request(&mut w, 1, Op::Hello { token: info.token.clone(), protocol: PROTOCOL });
    assert!(matches!(ipc::read_frame(&mut r).unwrap(), Some((TAG_JSON, _))));

    // Far more output than the window's queue (small in tests) holds, while
    // this window reads nothing.
    let script = "yes 0123456789abcdef | head -n 100000; echo flood-''over; sleep 30";
    let op = Op::Spawn { key: "flood".into(), program: "/bin/sh".into(), args: vec!["-c".into(), script.into()], cwd: dir.clone(), env: vec![], cols: 80, rows: 24, meta: Value::Null };
    request(&mut w, 2, op);
    let watcher = Client::connect(&dir).unwrap();
    wait_for("the session to start", Duration::from_secs(20), || watcher.list().unwrap().iter().any(|s| s.key == "flood"));
    let watch = Arc::new(Screen::default());
    watcher.attach("flood", watch.clone()).unwrap();
    wait_for("the flood to end", Duration::from_secs(60), || has(&watch.bytes.lock().unwrap(), b"flood-over"));

    // Reading again: the screen comes whole, and the window is still attached.
    raw.set_read_timeout(Some(Duration::from_secs(20)));
    let mut vt = crate::vt::Vt::new(80, 24);
    let mut snapshots = 0;
    let deadline = Instant::now() + Duration::from_secs(60);
    while !(snapshots > 0 && vt.history_text().contains("flood-over")) {
        assert!(Instant::now() < deadline, "the window never caught up ({snapshots} snapshots)");
        match ipc::read_frame(&mut r).unwrap() {
            Some((TAG_OUTPUT, body)) => vt.write(unkey(&body).unwrap().1),
            Some((TAG_SNAPSHOT, body)) => {
                let (_, rest) = unkey(&body).unwrap();
                vt = crate::vt::Vt::new(u16::from_le_bytes([rest[0], rest[1]]), u16::from_le_bytes([rest[2], rest[3]]));
                vt.write(&rest[5..]);
                snapshots += 1;
            }
            Some(_) => {}
            None => panic!("the core cut the window off"),
        }
    }
    request(&mut w, 3, Op::List);
    let answered = (0..10_000).any(|_| match ipc::read_frame(&mut r).unwrap() {
        Some((TAG_JSON, body)) => matches!(serde_json::from_slice::<Event>(&body), Ok(Event::Reply { seq: 3, .. })),
        Some(_) => false,
        None => panic!("the core cut the window off"),
    });
    assert!(answered, "the window still gets answers");
    let mut rest = Vec::new();
    raw.set_read_timeout(Some(Duration::from_millis(10)));
    let _ = r.read_to_end(&mut rest);

    watcher.shutdown().unwrap();
    drop(core);
    std::fs::remove_dir_all(&dir).ok();
}
