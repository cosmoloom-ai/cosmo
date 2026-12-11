//! A broadcast from the Agents place reaches every running session (typed
//! once each agent is ready) and leaves finished sessions alone. The fake
//! agents run in real PTYs; no real agent CLI is started.

mod common;

use cosmo_core::config::AppConfig;
use cosmo_core::crew::Seat;
use cosmo_core::orchestrator::{Orchestrator, RunSpec, RunState};
use cosmo_core::providers::AgentKind;
use cosmo_core::session::ChatItem;
use cosmo_core::tasks::Placement;
use cosmo_core::workspace::Workspace;
use std::time::{Duration, Instant};

#[test]
fn broadcast_reaches_every_live_session_and_no_finished_one() {
    let exe = if cfg!(windows) { "cosmo.exe" } else { "cosmo" };
    let me = std::env::current_exe().unwrap();
    let Some(bin) = me.ancestors().find(|d| d.join(exe).is_file()).map(|d| d.to_path_buf()) else {
        eprintln!("skipping: build cosmo-cli first (cargo build -p cosmo-cli)");
        return;
    };
    common::redirect_temp();
    let home = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-bc-home"));
    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-bc"));
    std::fs::create_dir_all(&root).unwrap();
    // SAFETY: set before this test process starts any agent (one test here).
    unsafe {
        std::env::set_var("COSMO_CONFIG_DIR", home.join("config"));
        std::env::set_var("COSMO_HOME_DIR", home.join("home"));
        std::env::set_var("CLAUDE_CONFIG_DIR", home.join("claude"));
        std::env::set_var("CODEX_HOME", home.join("codex"));
        std::env::set_var("COSMO_CLI_DIR", &bin);
    }
    // A fake Claude: its SessionStart hook marks it ready, then it records
    // every line typed into it.
    let (file, body) = if cfg!(windows) {
        (
            "agent.cmd",
            "@echo off\r\nsetlocal EnableDelayedExpansion\r\ncosmo hook claude < \"%~dp0start.json\" >nul\r\n:loop\r\nset \"LINE=\"\r\nset /p LINE=\r\nif not defined LINE goto loop\r\necho !LINE!>> \"%~dp0%COSMO_RUN_ID%.typed.txt\"\r\ngoto loop\r\n",
        )
    } else {
        (
            "agent.sh",
            "#!/bin/sh\nd=$(dirname \"$0\")\ncosmo hook claude < \"$d/start.json\" > /dev/null\nwhile IFS= read -r LINE; do\n  [ -z \"$LINE\" ] && continue\n  echo \"$LINE\" >> \"$d/$COSMO_RUN_ID.typed.txt\"\ndone\n",
        )
    };
    let script = root.join(file);
    std::fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    std::fs::write(root.join("start.json"), r#"{"hook_event_name":"SessionStart","source":"startup"}"#).unwrap();

    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    config.trust_workspaces = false;
    let mut orch = Orchestrator::new(ws, config);
    let spec = |title: &str| RunSpec { title: title.into(), seat: Seat::default(), placement: Placement::Main, is_leader: true, plain: true, ..RunSpec::default() };
    let a = orch.start(spec("a"));
    let b = orch.start(spec("b"));
    let finished = orch.start(spec("finished"));
    orch.stop(&finished);

    let mut targets = orch.broadcast_targets(None);
    targets.sort();
    let mut live = vec![a.clone(), b.clone()];
    live.sort();
    assert_eq!(targets, live, "only the running sessions");
    assert_eq!(orch.broadcast("hello everyone", None).unwrap(), 2);

    let typed = |run: &str| std::fs::read_to_string(root.join(format!("{run}.typed.txt"))).unwrap_or_default();
    let deadline = Instant::now() + Duration::from_secs(60);
    while !(typed(&a).contains("hello everyone") && typed(&b).contains("hello everyone")) {
        orch.tick();
        assert!(Instant::now() < deadline, "timed out:\n{}\n---\n{}", orch.log(&a).join("\n"), orch.log(&b).join("\n"));
        std::thread::sleep(Duration::from_millis(150));
    }
    let said = |run: &str| orch.chat(run).unwrap().entries.iter().any(|e| matches!(&e.item, ChatItem::UserMessage { text } if text == "hello everyone"));
    assert!(said(&a) && said(&b), "each chat shows it as the user's message");
    assert!(!said(&finished) && orch.chat(&finished).unwrap().queued.is_empty(), "the finished session got nothing");
    let state = orch.runs().into_iter().find(|r| r.id == finished).unwrap().state;
    assert_eq!(state, RunState::Stopped, "and was not resumed");
    assert!(typed(&finished).is_empty());
    drop(orch);
    common::remove(root);
}
