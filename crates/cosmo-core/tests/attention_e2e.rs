//! End-to-end: two fake agents finish their work; the one the user was
//! looking at stays seen and gives no toast, the other one is "done,
//! unseen" with a "finished" notice until the user opens it (done
//! state, see `cosmo_core::attention`). The fake agents run in a real PTY.

mod common;

use cosmo_core::attention::{self, Level, NoticeKind};
use cosmo_core::config::AppConfig;
use cosmo_core::crew::Seat;
use cosmo_core::orchestrator::{Orchestrator, RunSpec, RunState};
use cosmo_core::providers::AgentKind;
use cosmo_core::tasks::Placement;
use cosmo_core::workspace::Workspace;
use std::time::{Duration, Instant};

/// Settings, log and the agents' folders in a temp folder (once per process).
fn isolate() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        common::redirect_temp();
        let home = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-att-home"));
        std::fs::create_dir_all(&home).unwrap();
        // SAFETY: set once, before this process starts any agent.
        unsafe {
            std::env::set_var("COSMO_CONFIG_DIR", home.join("config"));
            std::env::set_var("COSMO_HOME_DIR", home.join("home"));
            std::env::set_var("CLAUDE_CONFIG_DIR", home.join("claude"));
            std::env::set_var("CODEX_HOME", home.join("codex"));
        }
    });
}

/// The folder holding the built `cosmo` CLI.
fn target_dir() -> std::path::PathBuf {
    let name = if cfg!(windows) { "cosmo.exe" } else { "cosmo" };
    let exe = std::env::current_exe().unwrap();
    exe.ancestors().find(|d| d.join(name).is_file()).unwrap_or(exe.parent().unwrap()).to_path_buf()
}

fn spec(title: &str) -> RunSpec {
    RunSpec { title: title.into(), prompt: "test".into(), seat: Seat::default(), placement: Placement::Main, is_leader: true, ..RunSpec::default() }
}

#[test]
fn finished_in_the_background_is_unseen_until_opened() {
    isolate();
    let bin = target_dir();
    if !bin.join(if cfg!(windows) { "cosmo.exe" } else { "cosmo" }).exists() {
        eprintln!("skipping: build cosmo-cli first (cargo build -p cosmo-cli)");
        return;
    }
    // SAFETY: test setup before spawning processes.
    unsafe { std::env::set_var("COSMO_CLI_DIR", &bin) };
    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-att"));
    std::fs::create_dir_all(&root).unwrap();
    // Works a few seconds (prints, so the screen says it is busy), then reports.
    let (file, body) = if cfg!(windows) {
        ("agent.cmd", "@echo off\r\necho working\r\nping -n 4 127.0.0.1 >nul\r\ncosmo done \"finished\"\r\n")
    } else {
        ("agent.sh", "#!/bin/sh\necho working\nsleep 3\ncosmo done \"finished\"\n")
    };
    let script = root.join(file);
    std::fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let mut orch = Orchestrator::new(ws, config);
    let shown = orch.start(spec("on screen"));
    let background = orch.start(spec("in the background"));

    let mut notices = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        // The user looks at the first session the whole time.
        orch.set_viewing(Some(&shown), true);
        orch.tick();
        notices.extend(orch.take_notices());
        let runs = orch.runs();
        let finished = |id: &str| runs.iter().any(|r| r.id == id && r.state == RunState::Done);
        if finished(&shown) && finished(&background) {
            break;
        }
        for r in &runs {
            assert!(r.state != RunState::Failed, "run failed:\n{}", orch.log(&r.id).join("\n"));
        }
        assert!(Instant::now() < deadline, "timed out:\n{}", orch.log(&background).join("\n"));
        std::thread::sleep(Duration::from_millis(150));
    }

    let runs = orch.runs();
    let run = |id: &str| runs.iter().find(|r| r.id == id).unwrap().clone();
    assert!(!run(&shown).unseen, "the session on screen stays seen");
    assert!(run(&background).unseen, "the background session is done, unseen");
    assert_eq!(Level::of(&run(&background)), Level::Unseen);
    // The group shows the unseen one (done-unseen beats idle).
    assert_eq!(attention::rollup(&runs), Some(Level::Unseen));

    let finished: Vec<_> = notices.iter().filter(|n| n.kind == NoticeKind::Finished).collect();
    let bg = finished.iter().find(|n| n.run_id == background).expect("a finished notice for the background session");
    assert!(bg.toast() && bg.sound());
    if let Some(n) = finished.iter().find(|n| n.run_id == shown) {
        assert!(!n.toast() && !n.sound(), "no toast or sound for the session on screen");
    }

    // Opening it marks it seen.
    assert!(orch.set_viewing(Some(&background), true));
    let runs = orch.runs();
    assert!(runs.iter().all(|r| !r.unseen));
    assert_eq!(attention::rollup(&runs), Some(Level::Done));
    drop(orch);
    common::remove(root);
}
