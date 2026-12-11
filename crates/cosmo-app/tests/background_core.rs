//! The real background core: `cosmo-desktop --pty-daemon` started as its
//! own process (as the app starts it), in a temp folder so the user's core
//! is never touched. A shell runs in it; the client goes away and a new
//! one attaches warm, types, kills; "quit completely" ends the process.

use cosmo_core::ptyd::{Client, Sink, read_info};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Screen {
    bytes: Mutex<Vec<u8>>,
    exited: Mutex<Option<bool>>,
}

impl Sink for Screen {
    fn output(&self, bytes: &[u8]) {
        self.bytes.lock().unwrap().extend_from_slice(bytes);
    }
    fn snapshot(&self, _cols: u16, _rows: u16, bytes: &[u8], exited: Option<bool>) {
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
    fn text(&self) -> String {
        let mut vt = cosmo_core::vt::Vt::new(120, 30);
        vt.write(&self.bytes.lock().unwrap());
        vt.history_text()
    }
}

fn wait_for(what: &str, limit: Duration, mut f: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !f() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn line(word: &str) -> String {
    let (a, b) = word.split_at(word.len() / 2);
    if cfg!(windows) { format!("echo {a}^{b}\r") } else { format!("echo {a}\"\"{b}\r") }
}

fn process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        unsafe extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        unsafe { kill(pid as i32, 0) == 0 }
    }
    #[cfg(windows)]
    {
        let out = std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH"]).output();
        out.is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()))
    }
}

#[test]
fn the_core_process_keeps_sessions_across_clients() {
    let exe = std::path::PathBuf::from(env!("CARGO_BIN_EXE_cosmo-desktop"));
    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-core-proc"));
    let dir = root.join("ptyd");
    std::fs::create_dir_all(&root).unwrap();
    // The core reads settings and logs in the test's own config folder.
    // SAFETY: before this test starts any process or thread.
    unsafe { std::env::set_var("COSMO_CONFIG_DIR", root.join("config")) };
    unsafe { std::env::set_var("COSMO_HOME_DIR", root.join("home")) };
    let (program, args): (String, Vec<String>) = if cfg!(windows) { ("cmd.exe".into(), vec!["/q".into()]) } else { ("/bin/sh".into(), vec![]) };

    // The app starts the core on demand.
    let client = Client::connect_or_start(&dir, &exe).unwrap();
    let pid = read_info(&dir).unwrap().pid;
    assert_ne!(pid, std::process::id(), "the core is its own process");
    let screen = Arc::new(Screen::default());
    client.spawn("shell-1", &program, &args, &root, &[], 120, 30, serde_json::Value::Null, screen.clone()).unwrap();
    client.input("shell-1", line("first-word").as_bytes());
    wait_for("the shell to answer", Duration::from_secs(30), || screen.text().contains("first-word"));

    // The window goes (its connection closes); the shell keeps running.
    drop(client);
    std::thread::sleep(Duration::from_millis(500));
    assert!(process_alive(pid));

    // A second start attaches to the same core and shell, warm.
    let client = Client::connect_or_start(&dir, &exe).unwrap();
    assert_eq!(read_info(&dir).unwrap().pid, pid, "no second core");
    let list = client.list().unwrap();
    assert_eq!(list.iter().map(|s| s.key.as_str()).collect::<Vec<_>>(), ["shell-1"]);
    let back = Arc::new(Screen::default());
    assert_eq!(client.attach("shell-1", back.clone()).unwrap(), None);
    assert!(back.text().contains("first-word"), "{}", back.text());
    client.input("shell-1", line("second-word").as_bytes());
    wait_for("the same shell to answer", Duration::from_secs(30), || back.text().contains("second-word"));

    // Quit completely: the shell and the core end.
    client.shutdown().unwrap();
    wait_for("the core to exit", Duration::from_secs(20), || !process_alive(pid));
    assert!(read_info(&dir).is_none());
    assert!(Client::connect(&dir).is_err());
    std::fs::remove_dir_all(&root).ok();
}
