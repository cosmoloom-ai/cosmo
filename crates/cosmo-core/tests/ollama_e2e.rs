//! Optional live smoke test. Uses the bundled cosmo CLI and a downloaded model.
//! COSMO_TEST_OLLAMA_MODEL=cosmo-qwen3:1.7b cargo test -p cosmo-core --test ollama_e2e -- --ignored
mod common;

use cosmo_core::config::AppConfig;
use cosmo_core::orchestrator::{Orchestrator, RunSpec};
use cosmo_core::providers::{AgentKind, Permission, models};
use cosmo_core::session::ChatItem;
use cosmo_core::tasks::Placement;
use cosmo_core::workspace::Workspace;
use std::time::{Duration, Instant};

#[test]
#[ignore = "requires the built cosmo CLI, a local Ollama server and an installed model"]
fn local_reply_reaches_chat() {
    let model = std::env::var("COSMO_TEST_OLLAMA_MODEL").expect("set COSMO_TEST_OLLAMA_MODEL to a local tag");
    common::redirect_temp();
    let base = std::env::temp_dir().join(cosmo_core::model::new_id("ollama"));
    let root = base.join("workspace");
    let bin = std::env::current_exe().unwrap().ancestors().find(|p| p.join(if cfg!(windows) { "cosmo.exe" } else { "cosmo" }).is_file()).expect("cargo build -p cosmo-cli first").to_path_buf();
    std::fs::create_dir_all(base.join("home")).unwrap();
    std::fs::create_dir_all(&root).unwrap();
    // SAFETY: this integration test runs alone, before any agent starts.
    unsafe {
        std::env::set_var("COSMO_CONFIG_DIR", base.join("config"));
        std::env::set_var("COSMO_HOME_DIR", base.join("home"));
        std::env::set_var("COSMO_CLI_DIR", bin);
    }
    let kind = AgentKind::OLLAMA;
    let mut config = AppConfig { default_agent: kind, cosmo_mcp_server: false, ..Default::default() };
    let settings = config.provider_mut(kind);
    settings.default_model = model.clone();
    settings.default_permission = Permission::Plan;
    let listed = models::list(settings).unwrap();
    assert!(listed.iter().any(|m| m.id == model), "model missing from local listing");
    let seat = config.default_seat("agent");
    let mut orch = Orchestrator::new(Workspace::open(&root).unwrap(), config);
    let id = orch.start(RunSpec {
        title: "Local smoke test".into(),
        prompt: "Reply with just the word Hello. Do not use tools.".into(),
        seat,
        placement: Placement::Main,
        is_leader: true,
        plain: true,
        ..Default::default()
    });
    let deadline = Instant::now() + Duration::from_secs(120);
    let result = loop {
        orch.tick();
        if let Some(reply) = orch.chat(&id).unwrap().entries.iter().find_map(|entry| match &entry.item {
            ChatItem::AgentText { text } if !text.trim().is_empty() => Some(Ok(text.clone())),
            ChatItem::Error { text } => Some(Err(text.clone())),
            _ => None,
        }) {
            break reply;
        }
        if Instant::now() >= deadline || orch.live_count() == 0 {
            break Err(orch.log(&id).join("\n"));
        }
        std::thread::sleep(Duration::from_millis(150));
    };
    assert!(root.join(format!(".cosmo/runs/{id}.ollama.jsonl")).is_file());
    orch.stop(&id);
    drop(orch);
    common::remove(base);
    eprintln!("Local reply via Chat: {}", result.expect("no Ollama response in chat"));
}
