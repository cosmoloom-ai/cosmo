//! End-to-end: agents and terminals keep running in the background core
//! when the window goes, and the next start attaches to them warm. The
//! core runs in a thread of this test, in a
//! temp folder (never the user's core); the programs are fake (a shell, a
//! batch/sh script), never a real agent.

mod common;

use cosmo_core::config::AppConfig;
use cosmo_core::crew::Seat;
use cosmo_core::orchestrator::{Orchestrator, RunSpec, RunState};
use cosmo_core::providers::AgentKind;
use cosmo_core::shells::Shells;
use cosmo_core::tasks::Placement;
use cosmo_core::term::{self, TermSession};
use cosmo_core::workspace::Workspace;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The tests share the process-wide background settings: one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

/// Settings, log, Claude's and Codex's folders in a temp folder (once).
fn isolate() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        common::redirect_temp();
        let home = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-bg-home"));
        std::fs::create_dir_all(&home).unwrap();
        // SAFETY: set once, before this process starts any program.
        unsafe {
            std::env::set_var("COSMO_CONFIG_DIR", home.join("config"));
            std::env::set_var("COSMO_HOME_DIR", home.join("home"));
            std::env::set_var("CLAUDE_CONFIG_DIR", home.join("claude"));
            std::env::set_var("CODEX_HOME", home.join("codex"));
        }
    });
}

fn temp(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(cosmo_core::model::new_id(prefix));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A core in a thread, used by `term` from now on.
fn core() -> (PathBuf, Arc<cosmo_core::ptyd::server::Core>) {
    // A Unix socket path must fit in about 104 bytes, and macOS's temp
    // folder (/var/folders/…/T/cosmo-tests/run-…) leaves no room for it.
    let dir = if cfg!(unix) {
        let dir = PathBuf::from("/tmp").join(cosmo_core::model::new_id("cosmo-bg"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    } else {
        temp("cosmo-bg-core")
    };
    let core = cosmo_core::ptyd::server::spawn_in_thread(&dir).unwrap();
    term::set_background_dir(&dir);
    term::set_background(true, None);
    (dir, core)
}

fn wait_for(what: &str, limit: Duration, mut f: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !f() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn screen(t: &TermSession) -> String {
    t.with(|vt| vt.history_text()).unwrap_or_default()
}

/// Typed into the user's shell (PowerShell on Windows) so the line itself
/// never holds `word`, only the shell's output.
fn echo(word: &str) -> String {
    let (a, b) = word.split_at(word.len() / 2);
    if cfg!(windows) { format!("Write-Output ('{a}'+'{b}')\r") } else { format!("echo {a}\"\"{b}\r") }
}

#[test]
fn terminals_keep_running_and_attach_again() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    isolate();
    let (dir, _core) = core();
    let root = temp("cosmo-bg-ws");
    let ws = Workspace::open(&root).unwrap();

    let mut shells = Shells::restore(&ws.store);
    let id = shells.open(&root).unwrap();
    let t = shells.get(&id).and_then(|s| s.session.clone()).unwrap();
    assert!(t.is_kept(), "background mode puts the shell in the core");
    t.input(echo("before-close").as_bytes());
    wait_for("the shell's answer", Duration::from_secs(30), || screen(&t).contains("before-close"));
    drop(t);

    // The window closes: the shell keeps running in the core.
    shells.detach();
    drop(shells);
    let kept = term::kept_sessions();
    assert!(kept.iter().any(|s| s.key == id && s.exited.is_none()), "{kept:?}");

    // The next start attaches to the same shell, screen and all.
    let mut shells = Shells::restore(&ws.store);
    let t = shells.get(&id).and_then(|s| s.session.clone()).expect("attached again");
    assert!(t.is_kept() && t.try_wait().is_none());
    assert!(screen(&t).contains("before-close"), "{}", screen(&t));
    t.input(echo("after-attach").as_bytes());
    wait_for("the same shell to answer", Duration::from_secs(30), || screen(&t).contains("after-attach"));
    drop(t);

    // Closing the terminal ends the shell and it leaves the core.
    shells.close(&id);
    wait_for("the closed shell to leave the core", Duration::from_secs(20), || !term::kept_sessions().iter().any(|s| s.key == id));

    term::quit_completely();
    term::set_background(false, None);
    common::remove(&root);
    common::remove(&dir);
}

#[test]
fn agents_keep_running_and_attach_again() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    isolate();
    let (dir, _core) = core();
    let root = temp("cosmo-bg-agent");
    // A fake agent: says it is up, waits for a line, answers it, ends.
    let (script, body) = if cfg!(windows) {
        ("agent.cmd", "@echo off\r\necho agent-is-up\r\nset /p line=\r\necho got-%line%\r\n")
    } else {
        ("agent.sh", "#!/bin/sh\necho agent-is-up\nread line\necho got-$line\n")
    };
    let script_path = root.join(script);
    std::fs::write(&script_path, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script_path.display().to_string();
    config.trust_workspaces = false;

    let mut orch = Orchestrator::new(ws.clone(), config.clone());
    let run = orch.start(RunSpec {
        title: "kept".into(),
        prompt: String::new(),
        seat: Seat::default(),
        crew_id: None,
        task_id: None,
        placement: Placement::Main,
        cwd: None,
        parent: None,
        is_leader: true,
        plain: true,
    });
    wait_for("the agent to start", Duration::from_secs(30), || {
        orch.tick();
        orch.terminal(&run).is_some_and(|t| screen(&t).contains("agent-is-up"))
    });
    assert!(orch.terminal(&run).unwrap().is_kept());

    // The window closes: the agent keeps running.
    orch.detach();
    drop(orch);
    assert!(term::kept_sessions().iter().any(|s| s.key == run && s.exited.is_none()));

    // The next start finds it running, not interrupted: no resume, the
    // same process, its screen as it was.
    let mut orch = Orchestrator::new(ws.clone(), config);
    let info = orch.runs().into_iter().find(|r| r.id == run).unwrap();
    assert!(info.state.is_live(), "{:?}", info.state);
    assert_eq!(orch.resume_interrupted(), 0);
    let t = orch.terminal(&run).expect("attached again");
    assert!(t.is_kept());
    assert!(screen(&t).contains("agent-is-up"));
    t.input(b"hello\r");
    wait_for("the agent to answer and end", Duration::from_secs(30), || {
        orch.tick();
        orch.runs().iter().any(|r| r.id == run && r.state == RunState::Done)
    });
    assert!(screen(&t).contains("got-hello"), "{}", screen(&t));
    // An ended agent leaves the core.
    wait_for("the ended agent to leave the core", Duration::from_secs(20), || !term::kept_sessions().iter().any(|s| s.key == run));
    drop(t);
    orch.shutdown();

    term::quit_completely();
    term::set_background(false, None);
    common::remove(&root);
    common::remove(&dir);
}

#[test]
fn restarted_terminals_show_their_saved_screen() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    isolate();
    term::set_background(false, None);
    cosmo_core::shells::set_history(true);
    let root = temp("cosmo-bg-history");
    let ws = Workspace::open(&root).unwrap();
    let mut shells = Shells::restore(&ws.store);
    let id = shells.open(&root).unwrap();
    let t = shells.get(&id).and_then(|s| s.session.clone()).unwrap();
    assert!(!t.is_kept());
    t.input(echo("saved-screen").as_bytes());
    wait_for("the shell's answer", Duration::from_secs(30), || screen(&t).contains("saved-screen"));
    drop(t);
    // Background mode off: the shell ends with the app; its screen is saved.
    shells.shutdown();
    drop(shells);

    let shells = Shells::restore(&ws.store);
    let t = shells.get(&id).and_then(|s| s.session.clone()).unwrap();
    assert!(screen(&t).contains("saved-screen"), "the new shell shows the saved screen: {}", screen(&t));

    // Turned off: saved screens go, and new shells start empty.
    cosmo_core::shells::set_history(false);
    shells.save_history();
    assert!(!ws.store.runs_dir().join("terminal-history").exists());
    drop(t);
    drop(shells);
    common::remove(&root);
}
