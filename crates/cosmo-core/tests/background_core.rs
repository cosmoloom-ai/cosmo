//! End-to-end: agents and terminals keep running in the background core
//! when the window goes, and the next start attaches to them warm. The
//! core runs in a thread of this test (or, to be killed, in a process of
//! its own), in a temp folder (never the user's core); the programs are
//! fake (a shell, a batch/sh script), never a real agent.
//!
//! Attaching never waits for the screen, and terminals start off the
//! caller's thread: what is checked right after a start is waited for.

mod common;

use cosmo_core::config::AppConfig;
use cosmo_core::crew::Seat;
use cosmo_core::orchestrator::{Orchestrator, RunSpec, RunState};
use cosmo_core::providers::AgentKind;
use cosmo_core::session::ChatItem;
use cosmo_core::shells::Shells;
use cosmo_core::tasks::Placement;
use cosmo_core::term::{self, TermSession};
use cosmo_core::workspace::Workspace;
use std::path::{Path, PathBuf};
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

/// A folder for a core.
fn core_dir() -> PathBuf {
    // A Unix socket path must fit in about 104 bytes, and macOS's temp
    // folder (/var/folders/…/T/cosmo-tests/run-…) leaves no room for it.
    if cfg!(unix) {
        let dir = PathBuf::from("/tmp").join(cosmo_core::model::new_id("cosmo-bg"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    } else {
        temp("cosmo-bg-core")
    }
}

/// A core in a thread, used by `term` from now on.
fn core() -> (PathBuf, Arc<cosmo_core::ptyd::server::Core>) {
    let dir = core_dir();
    let core = cosmo_core::ptyd::server::spawn_in_thread(&dir).unwrap();
    term::set_background_dir(&dir);
    term::set_background(true, None);
    (dir, core)
}

/// Where [`core_process`] runs its core (set only for that process).
const CORE_PROCESS_DIR: &str = "COSMO_TEST_CORE_PROCESS_DIR";

/// Not a test of its own: the core of the test that kills one, in a
/// process of its own (this test binary again), so it can die as a crashed
/// core does. Without the variable it does nothing.
#[test]
fn core_process() {
    if let Some(dir) = std::env::var_os(CORE_PROCESS_DIR) {
        let _ = cosmo_core::ptyd::server::run(Path::new(&dir));
    }
}

/// Terminal `id`'s shell once it has started (it starts off this thread
/// and comes with a tick).
fn started(shells: &mut Shells, id: &str) -> Arc<TermSession> {
    let mut found = None;
    wait_for("the terminal's shell", Duration::from_secs(30), || {
        shells.tick();
        found = shells.get(id).and_then(|s| s.session.clone());
        found.is_some()
    });
    found.unwrap()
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
    assert!(shells.starting(&id), "listed at once, its shell on the way");
    let t = started(&mut shells, &id);
    assert!(t.is_kept(), "background mode puts the shell in the core");
    t.input(echo("before-close").as_bytes());
    wait_for("the shell's answer", Duration::from_secs(30), || screen(&t).contains("before-close"));
    drop(t);

    // The window closes: the shell keeps running in the core.
    shells.detach();
    drop(shells);
    let kept = term::kept_sessions();
    assert!(kept.iter().any(|s| s.key == id && s.exited.is_none()), "{kept:?}");

    // The next start attaches to the same shell, screen and all (the
    // screen comes a moment after).
    let mut shells = Shells::restore(&ws.store);
    let t = started(&mut shells, &id);
    assert!(t.is_kept() && t.try_wait().is_none());
    wait_for("the screen it had", Duration::from_secs(30), || screen(&t).contains("before-close"));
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
    wait_for("the screen it had", Duration::from_secs(30), || {
        orch.tick();
        screen(&t).contains("agent-is-up")
    });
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
    let t = started(&mut shells, &id);
    assert!(!t.is_kept());
    t.input(echo("saved-screen").as_bytes());
    wait_for("the shell's answer", Duration::from_secs(30), || screen(&t).contains("saved-screen"));
    drop(t);
    // Background mode off: the shell ends with the app; its screen is saved.
    shells.shutdown();
    drop(shells);

    let mut shells = Shells::restore(&ws.store);
    let t = started(&mut shells, &id);
    assert!(screen(&t).contains("saved-screen"), "the new shell shows the saved screen: {}", screen(&t));

    // Turned off: saved screens go, and new shells start empty.
    cosmo_core::shells::set_history(false);
    shells.save_history();
    assert!(!ws.store.runs_dir().join("terminal-history").exists());
    drop(t);
    drop(shells);
    common::remove(&root);
}

/// The background core dies (crashes, is killed) with an agent running in
/// it: the agent did not fail. Its session stops as interrupted (it comes
/// back with the next start), says why, and no "run failed" event fires.
#[test]
fn a_core_that_dies_leaves_its_agents_interrupted() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    isolate();
    let dir = core_dir();
    let mut core = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["core_process", "--exact", "--test-threads=1"])
        .env(CORE_PROCESS_DIR, &dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .unwrap();
    wait_for("the core process", Duration::from_secs(30), || cosmo_core::ptyd::info_path(&dir).exists());
    term::set_background_dir(&dir);
    term::set_background(true, None);

    let root = temp("cosmo-bg-lost");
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
    // A workspace plugin notes the runs' events in `.cosmo/runs/hooks.log`.
    let plugin = ws.store.plugins_dir().join("watch");
    std::fs::create_dir_all(&plugin).unwrap();
    let manifest = r#"{"id":"watch","name":"Watch","version":"1","hooks":[{"event":"run_started","command":"echo started"},{"event":"run_failed","command":"echo failed"}]}"#;
    std::fs::write(plugin.join("plugin.json"), manifest).unwrap();
    cosmo_core::plugins::set_enabled(&ws.store, "watch", true).unwrap();
    cosmo_core::config::workspace_trust::set_trusted(&root, true).unwrap();
    let hooks = ws.store.runs_dir().join("hooks.log");
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script_path.display().to_string();
    config.trust_workspaces = false;

    let mut orch = Orchestrator::new(ws.clone(), config);
    let run = orch.start(RunSpec {
        title: "lost".into(),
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
    wait_for("the start event's hook", Duration::from_secs(30), || std::fs::read_to_string(&hooks).is_ok_and(|l| l.contains("[run_started]")));

    // The core dies, taking the agent with it; the window gives up on it
    // after trying to reach it again for a few seconds.
    core.kill().unwrap();
    let _ = core.wait();
    wait_for("the session to stop", Duration::from_secs(60), || {
        orch.tick();
        orch.runs().iter().any(|r| r.id == run && !r.state.is_live())
    });
    let state = orch.runs().into_iter().find(|r| r.id == run).unwrap().state;
    assert_eq!(state, RunState::Stopped, "the agent did not fail");
    let chat: Vec<ChatItem> = orch.chat(&run).unwrap().entries.iter().map(|e| e.item.clone()).collect();
    let lost = cosmo_core::i18n::t("chat.core_lost");
    assert!(chat.iter().any(|i| matches!(i, ChatItem::Status { text } if *text == lost)), "says why: {chat:?}");
    assert!(!chat.iter().any(|i| matches!(i, ChatItem::Error { .. })), "no error: {chat:?}");
    // Interrupted, as a session running when Cosmo quit: it comes back.
    assert_eq!(orch.resume_interrupted(), 1);
    std::thread::sleep(Duration::from_millis(1500));
    let log = std::fs::read_to_string(&hooks).unwrap_or_default();
    assert!(!log.contains("[run_failed]"), "no run_failed event: {log}");
    orch.shutdown();

    cosmo_core::config::workspace_trust::set_trusted(&root, false).unwrap();
    term::set_background(false, None);
    common::remove(&root);
    common::remove(&dir);
}

/// A terminal restored with its saved screen in background mode: the core
/// keeps that screen, so the start after (attaching to the same shell) and
/// any fresh connection still show it.
#[test]
fn restored_screens_stay_with_the_core() {
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    isolate();
    cosmo_core::shells::set_history(true);
    let (dir, _core) = core();
    let root = temp("cosmo-bg-restored");
    let ws = Workspace::open(&root).unwrap();
    let mut shells = Shells::restore(&ws.store);
    let id = shells.open(&root).unwrap();
    let t = started(&mut shells, &id);
    assert!(t.is_kept());
    t.input(echo("saved-screen").as_bytes());
    wait_for("the shell's answer", Duration::from_secs(30), || screen(&t).contains("saved-screen"));
    drop(t);
    shells.save_history();
    shells.detach();
    drop(shells);
    // The core goes (the computer restarted), its shell with it.
    term::quit_completely();

    // The next start: a new shell, in a new core, below the saved screen.
    let (dir2, _core2) = core();
    let mut shells = Shells::restore(&ws.store);
    let t = started(&mut shells, &id);
    assert!(t.is_kept());
    assert!(screen(&t).contains("saved-screen"), "{}", screen(&t));
    t.input(echo("after-restore").as_bytes());
    wait_for("the new shell's answer", Duration::from_secs(30), || screen(&t).contains("after-restore"));
    drop(t);
    shells.detach();
    drop(shells);

    // The start after attaches to that shell: its screen comes from the
    // core, the saved part included.
    let mut shells = Shells::restore(&ws.store);
    let t = started(&mut shells, &id);
    wait_for("the screen from the core", Duration::from_secs(30), || {
        let s = screen(&t);
        s.contains("saved-screen") && s.contains("after-restore")
    });
    let s = screen(&t);
    assert!(s.find("saved-screen") < s.rfind("after-restore"), "{s}");
    drop(t);

    shells.close(&id);
    term::quit_completely();
    term::set_background(false, None);
    cosmo_core::shells::set_history(false);
    common::remove(&root);
    common::remove(&dir);
    common::remove(&dir2);
}

/// A theme change never waits for the background core: with a core that
/// does not answer, it returns at once, and live terminals take it.
#[test]
fn theme_changes_never_wait_for_the_core() {
    use cosmo_core::ptyd::{Info, PROTOCOL, info_path, ipc};
    use cosmo_core::vt::Theme;
    let _one = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    isolate();
    // A core that is listed and listens, but never answers.
    let dir = core_dir();
    let info = Info { pid: std::process::id(), protocol: PROTOCOL, version: "test".into(), token: "0".repeat(64) };
    std::fs::write(info_path(&dir), serde_json::to_vec(&info).unwrap()).unwrap();
    let _listening = ipc::Listener::bind(&dir).unwrap();
    term::set_background_dir(&dir);

    let (program, args): (&str, Vec<String>) = if cfg!(windows) { ("cmd.exe", vec!["/q".into()]) } else { ("/bin/sh", vec![]) };
    let root = temp("cosmo-bg-theme");
    let t = TermSession::spawn(program, &args, &root, &[], 80, 24).unwrap();
    for theme in [Theme::dark(), Theme::light()] {
        let start = Instant::now();
        term::set_theme(&theme);
        assert!(start.elapsed() < Duration::from_secs(1), "waited {:?}", start.elapsed());
        assert_eq!(t.with(|vt| vt.theme().bg), Some(theme.bg));
    }
    t.kill();
    drop(t);
    common::remove(&root);
    common::remove(&dir);
}
