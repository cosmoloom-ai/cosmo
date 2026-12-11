//! The control protocol against the running app (`control_panes`): tabs
//! and terminals made, split, swapped, resized, exported and applied; a
//! command run in a shell and its output waited for; keys checked before
//! anything is typed; display notes; events; an agent started by name (the
//! fake agent script), prompted, waited on, renamed and read; an agent's
//! own reports. Requests go straight to the handler (the test app has no
//! control socket); waits are finished by the same tick the app runs.

use super::*;
use cosmo_core::control::{ErrorBody, Request};
use serde_json::{Value, json};

static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// One request; waits are ticked until they answer (or `secs` pass).
fn call(ui: &mut Ui, root: &Path, method: &str, params: Value) -> Result<Value, ErrorBody> {
    let id = format!("t{}", N.fetch_add(1, std::sync::atomic::Ordering::SeqCst));
    let req = Request { id: id.clone(), method: method.into(), params, workspace: Some(root.to_path_buf()) };
    let state = ui.state();
    let reply = state.update(&mut ui.cx, |s, _| crate::control_api::answer(s, &req))?;
    match reply {
        crate::control_api::Reply::Value(v) => Ok(v),
        crate::control_api::Reply::App(_) => panic!("{method} needs the window"),
        crate::control_api::Reply::Later => {
            let deadline = Instant::now() + Duration::from_secs(60);
            loop {
                ui.pump(100);
                let (done, _) = state.update(&mut ui.cx, |s, _| crate::control_panes::tick(s, false));
                if let Some(r) = done.into_iter().find(|r| r.id == id) {
                    return match r.error {
                        Some(e) => Err(e),
                        None => Ok(r.result.unwrap_or_default()),
                    };
                }
                assert!(Instant::now() < deadline, "{method} never answered");
            }
        }
    }
}

fn ok(ui: &mut Ui, root: &Path, method: &str, params: Value) -> Value {
    call(ui, root, method, params).unwrap_or_else(|e| panic!("{method}: {} ({})", e.message, e.code))
}

fn code(r: Result<Value, ErrorBody>) -> String {
    r.err().map(|e| e.code).unwrap_or_else(|| "ok".into())
}

#[test]
fn workspace_tab_pane_and_agent_commands() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let wt_base = temp("cosmo-ui-wt");
    let mut ui = Ui::open(config(&fake_agent(&tools), &wt_base), &root);

    // Workspaces.
    let list = ok(&mut ui, &root, "workspace.list", json!({}));
    let ws = list["workspaces"][0].clone();
    let wid = ws["handle"].as_str().unwrap().to_string();
    assert!(wid.starts_with("ws") && ws["active"] == true, "{ws}");
    assert!(ws.get("type").is_none(), "records carry no type tag");
    let renamed = ok(&mut ui, &root, "workspace.rename", json!({ "workspace": wid, "name": "shop" }));
    assert_eq!(renamed["name"], "shop");
    assert_eq!(code(call(&mut ui, &root, "workspace.get", json!({ "workspace": "ws999" }))), "not_found");

    // A tab with one terminal, split right; the geometry knows both.
    let made = ok(&mut ui, &root, "tab.create", json!({ "name": "dev" }));
    let tab = made["tab"]["handle"].as_str().unwrap().to_string();
    let t1 = made["terminal"]["handle"].as_str().unwrap().to_string();
    assert_eq!(made["tab"]["name"], "dev");
    assert!(t1.starts_with(&format!("{wid}.term")), "{t1}");
    let t2 = ok(&mut ui, &root, "pane.split", json!({ "terminal": t1, "direction": "right", "ratio": 0.6 }))["handle"].as_str().unwrap().to_string();
    let geo = ok(&mut ui, &root, "pane.geometry", json!({ "terminal": t1 }));
    assert_eq!(geo["layout"]["terminals"].as_array().unwrap().len(), 2);
    assert_eq!(geo["neighbors"]["right"], t2.as_str());
    assert_eq!((geo["edges"]["left"].as_bool(), geo["edges"]["right"].as_bool()), (Some(true), Some(false)));
    let tree = ok(&mut ui, &root, "layout.get", json!({ "tab": tab }));
    let share = tree["tree"]["parts"][0]["weight"].as_f64().unwrap();
    assert!((share - 0.6).abs() < 0.02, "the split keeps its ratio: {share}");
    assert_eq!(ok(&mut ui, &root, "pane.resize", json!({ "terminal": t1, "direction": "right", "amount": 0.1 }))["changed"], true);
    assert_eq!(ok(&mut ui, &root, "pane.swap", json!({ "terminal": t1, "direction": "right" }))["changed"], true);
    let tree = ok(&mut ui, &root, "layout.get", json!({ "tab": tab }));
    assert_eq!(tree["tree"]["parts"][0]["terminal"]["handle"], t2.as_str(), "swapped places");
    let again = ok(&mut ui, &root, "pane.swap", json!({ "terminal": t1, "direction": "right" }));
    assert_eq!(again["changed"], false);
    assert!(again["reason"].is_string());

    // Run a command, wait for its output, read it back.
    // The shell first draws its prompt (run commands at the prompt).
    let deadline = Instant::now() + Duration::from_secs(60);
    while ok(&mut ui, &root, "pane.read", json!({ "terminal": t1, "source": "visible" }))["text"].as_str().unwrap_or_default().trim().is_empty() {
        assert!(Instant::now() < deadline, "the shell never drew anything");
        ui.pump(200);
    }
    ui.pump(1000);
    // `$((40+2))` is 42 in POSIX shells and PowerShell alike; the typed
    // command line itself never matches.
    ok(&mut ui, &root, "pane.input", json!({ "terminal": t1, "text": "echo cosmo-$((40+2))-ok", "keys": ["enter"] }));
    let m = call(&mut ui, &root, "pane.wait", json!({ "terminal": t1, "regex": "^cosmo-42-ok$", "timeout_ms": 60000 }));
    let m = m.unwrap_or_else(|e| panic!("{e:?}\n{}", ok(&mut ui, &root, "pane.read", json!({ "terminal": t1, "source": "recent" }))["text"]));
    assert_eq!(m["line"], "cosmo-42-ok");
    assert_eq!(m["terminal"], t1.as_str());
    let read = ok(&mut ui, &root, "pane.read", json!({ "terminal": t1, "source": "recent", "lines": 50 }));
    assert!(read["text"].as_str().unwrap().contains("cosmo-42-ok"));
    assert_eq!(code(call(&mut ui, &root, "pane.wait", json!({ "terminal": t2, "text": "never-printed", "timeout_ms": 500 }))), "timeout");
    assert_eq!(code(call(&mut ui, &root, "pane.input", json!({ "terminal": t1, "keys": ["enter", "hyper+q"] }))), "invalid_key");
    assert_eq!(code(call(&mut ui, &root, "pane.input", json!({ "terminal": t1 }))), "invalid_params");
    ok(&mut ui, &root, "pane.input", json!({ "terminal": t1, "keys": ["C-c"] }));
    ok(&mut ui, &root, "pane.input", json!({ "terminal": t2, "text": "typed-not-run" }));

    // Notes stay display-only.
    let noted = ok(&mut ui, &root, "pane.annotate", json!({ "terminal": t2, "source": "user:test", "title": "Tests", "tokens": { "branch": "main" } }));
    assert_eq!(noted["notes"]["title"], "Tests");
    assert_eq!(noted["notes"]["tokens"]["branch"], "main");
    assert_eq!(noted["status"], "unknown");

    // An integration's report holds the terminal until it lets go.
    let reported = ok(&mut ui, &root, "agent.report", json!({ "terminal": t2, "source": "cosmo:test", "agent": "mybot", "state": "working", "session": "s-1", "seq": 5 }));
    assert_eq!(reported["applied"], true);
    assert_eq!(ok(&mut ui, &root, "agent.report", json!({ "terminal": t2, "source": "cosmo:test", "agent": "mybot", "state": "idle", "seq": 4 }))["applied"], false, "older");
    assert_eq!(ok(&mut ui, &root, "agent.report", json!({ "terminal": t2, "source": "other", "agent": "mybot", "state": "idle" }))["applied"], false, "held");
    assert_eq!(code(call(&mut ui, &root, "agent.report", json!({ "terminal": t2, "source": "cosmo:test", "agent": "mybot" }))), "invalid_params");
    assert_eq!(ok(&mut ui, &root, "agent.release", json!({ "terminal": t2, "source": "cosmo:test", "agent": "mybot", "seq": 6 }))["applied"], true);

    // Events: the differences between ticks after a subscription.
    let state = ui.state();
    assert_eq!(code(call(&mut ui, &root, "events.subscribe", json!({ "subscriptions": [{ "event": "pane.bogus" }] }))), "invalid_params");
    ok(&mut ui, &root, "events.subscribe", json!({ "subscriptions": [{ "event": "tab.opened" }] }));
    let applied = ok(
        &mut ui,
        &root,
        "layout.apply",
        json!({ "tree": { "split": "column", "parts": [{ "terminal": { "name": "editor" } }, { "terminal": { "name": "logs", "cwd": root } }] } }),
    );
    assert_eq!(applied["tree"]["split"], "column");
    assert_eq!(applied["tree"]["parts"][0]["terminal"]["name"], "editor");
    let (_, events) = state.update(&mut ui.cx, |s, _| crate::control_panes::tick(s, true));
    assert!(events.iter().any(|e| e["event"] == "tab.opened"), "{events:?}");
    assert!(events.iter().filter(|e| e["event"] == "terminal.opened").count() >= 2, "{events:?}");
    assert_eq!(ok(&mut ui, &root, "tab.list", json!({}))["tabs"].as_array().unwrap().len(), 2);
    let snap = ok(&mut ui, &root, "app.snapshot", json!({}));
    assert_eq!(snap["terminals"].as_array().unwrap().len(), 4);
    assert_eq!(snap["protocol"], 2);

    // An agent started by name, ready for input before the answer.
    assert_eq!(code(call(&mut ui, &root, "agent.start", json!({ "name": "Bad Name", "kind": "claude" }))), "invalid_params");
    let started = ok(&mut ui, &root, "agent.start", json!({ "name": "rev", "kind": "claude", "timeout_ms": 60000 }));
    assert_eq!(started["agent"]["name"], "rev");
    assert_eq!(started["agent"]["ready"], true);
    let cwd = PathBuf::from(started["agent"]["cwd"].as_str().unwrap());
    assert!(cosmo_core::git::same_path(&cwd, &root), "where it was started, no worktree: {}", cwd.display());
    assert_eq!(code(call(&mut ui, &root, "agent.start", json!({ "name": "rev", "kind": "claude" }))), "name_taken");
    let got = ok(&mut ui, &root, "agent.get", json!({ "agent": "rev" }));
    let agent_term = got["handle"].as_str().unwrap().to_string();
    assert!(agent_term.contains(".agent"), "{agent_term}");
    ok(&mut ui, &root, "agent.prompt", json!({ "agent": "rev", "text": "hello agent" }));
    let typed = |run: &str| std::fs::read_to_string(root.join(format!(".cosmo/runs/{run}.typed.txt"))).unwrap_or_default();
    let run = got["id"].as_str().unwrap().to_string();
    ui.wait("the prompt to reach the fake agent", 60, |_| typed(&run).contains("hello agent"));
    let waited = ok(&mut ui, &root, "agent.wait", json!({ "agent": "rev", "until": ["working", "idle", "done"], "timeout_ms": 30000 }));
    assert_eq!(waited["id"], run.as_str());
    assert_eq!(code(call(&mut ui, &root, "agent.wait", json!({ "agent": "rev", "until": ["blocked"], "timeout_ms": 600 }))), "timeout");
    assert_eq!(code(call(&mut ui, &root, "agent.wait", json!({ "agent": "rev", "until": ["busy"] }))), "invalid_params");
    let read = ok(&mut ui, &root, "pane.read", json!({ "terminal": agent_term, "source": "recent" }));
    assert!(read["text"].as_str().unwrap().contains("FAKE AGENT"), "{read}");
    let explained = ok(&mut ui, &root, "agent.explain", json!({ "agent": "rev" }));
    assert_eq!(explained["agent"], "claude");
    assert!(explained["decided_by"].is_string() && explained["session_status"].is_string(), "{explained}");
    assert_eq!(ok(&mut ui, &root, "agent.rename", json!({ "agent": "rev", "name": "reviewer" }))["name"], "reviewer");
    assert_eq!(code(call(&mut ui, &root, "agent.get", json!({ "agent": "rev" }))), "agent_not_found");
    ok(&mut ui, &root, "agent.input", json!({ "agent": "reviewer", "keys": ["enter"] }));
    let agents = ok(&mut ui, &root, "agent.list", json!({}));
    assert!(agents["agents"].as_array().unwrap().iter().any(|a| a["name"] == "reviewer"));
    let rules = ok(&mut ui, &root, "detect.rules", json!({}));
    assert!(rules["agents"].as_array().unwrap().iter().any(|a| a["agent"] == "claude" && a["origin"] == "built-in"));

    // Closing.
    assert_eq!(ok(&mut ui, &root, "pane.close", json!({ "terminal": t2 }))["closed"], true);
    assert_eq!(code(call(&mut ui, &root, "pane.get", json!({ "terminal": t2 }))), "not_found");
    ok(&mut ui, &root, "tab.close", json!({ "tab": tab }));
    assert_eq!(ok(&mut ui, &root, "tab.list", json!({}))["tabs"].as_array().unwrap().len(), 1);
    let status = ok(&mut ui, &root, "app.status", json!({}));
    assert_eq!(status["pid"], std::process::id());
    assert!(ui.close());
}
