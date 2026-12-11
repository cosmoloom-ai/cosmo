use super::*;
use crate::plugins::{CommandEntry, HookCommand, LinkHandler, PluginManifest};
use std::fs;
use std::time::{Duration, Instant};

fn scratch(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(crate::model::new_id(tag));
    fs::create_dir_all(&d).unwrap();
    d
}

/// A command that writes some of its plugin variables to `file` (`;`
/// separated: plugin id, action id, event, clicked URL, link handler,
/// COSMO_PANE_ID) and its context JSON to `file.json`, in the plugin folder.
fn record(file: &str) -> HookCommand {
    if cfg!(windows) {
        HookCommand::Shell(format!("echo %COSMO_PLUGIN_ID%;%COSMO_PLUGIN_ACTION_ID%;%COSMO_PLUGIN_EVENT%;%COSMO_PLUGIN_CLICKED_URL%;%COSMO_PLUGIN_LINK_HANDLER_ID%;%COSMO_PANE_ID%> {file}& echo %COSMO_PLUGIN_CONTEXT_JSON%> {file}.json"))
    } else {
        HookCommand::Shell(format!("echo \"$COSMO_PLUGIN_ID;$COSMO_PLUGIN_ACTION_ID;$COSMO_PLUGIN_EVENT;$COSMO_PLUGIN_CLICKED_URL;$COSMO_PLUGIN_LINK_HANDLER_ID;$COSMO_PANE_ID\" > {file}; printf '%s' \"$COSMO_PLUGIN_CONTEXT_JSON\" > {file}.json"))
    }
}

fn manifest(id: &str) -> PluginManifest {
    PluginManifest {
        id: id.into(),
        name: "Tools".into(),
        version: "0.2.0".into(),
        min_cosmo_version: Some("0.1.0".into()),
        platforms: Some(vec![plugins::Platform::Linux, plugins::Platform::Macos, plugins::Platform::Windows]),
        startup: vec![CommandEntry { command: record("startup.txt"), platforms: None }],
        actions: vec![
            ActionEntry { id: "sync".into(), title: "Sync".into(), description: None, contexts: vec![ActionContext::Workspace], platforms: None, command: record("sync.txt") },
            ActionEntry { id: "open".into(), title: "Open ticket".into(), description: None, contexts: vec![ActionContext::Pane], platforms: None, command: record("open.txt") },
        ],
        panes: vec![PaneEntry {
            id: "dash".into(),
            title: "Dashboard".into(),
            description: None,
            platforms: None,
            placement: PanePlacement::Popup,
            width: Some(PopupSize::Text("70%".into())),
            height: Some(PopupSize::Cells(18)),
            command: HookCommand::Argv(vec!["./bin/dash".into(), "--live".into()]),
        }],
        link_handlers: vec![LinkHandler {
            id: "ticket".into(),
            title: "Ticket".into(),
            pattern: r"^https://tracker\.example/[A-Z]+-[0-9]+$".into(),
            action: "open".into(),
            platforms: None,
        }],
        ..Default::default()
    }
}

/// A plugin folder with `manifest(id)`, linked into a fresh home.
fn installed(id: &str) -> (PathBuf, Home) {
    let plugin = scratch("cosmo-rt-plugin");
    crate::store::write_json(&plugin.join("plugin.json"), &manifest(id)).unwrap();
    let home = Home::at(scratch("cosmo-rt-home"));
    home.link(&plugin).unwrap();
    (plugin, home)
}

fn tidy(plugin: PathBuf, home: Home) {
    let _ = fs::remove_dir_all(plugin);
    let _ = fs::remove_dir_all(home.dir());
}

/// Wait until `path` has text; its `.json` twin is written right after.
fn settled(path: &Path) -> String {
    let until = Instant::now() + Duration::from_secs(30);
    loop {
        if fs::read_to_string(path).is_ok_and(|t| !t.trim().is_empty()) {
            std::thread::sleep(Duration::from_millis(200));
            return fs::read_to_string(path).unwrap();
        }
        assert!(Instant::now() < until, "{} was never written", path.display());
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn fields(text: &str) -> Vec<String> {
    text.trim().trim_matches('"').split(';').map(|s| s.trim().to_string()).collect()
}

#[test]
fn the_context_json_is_nested_and_leaves_out_what_is_unknown() {
    let root = Path::new("/work/shop");
    let c = Context::for_workspace(root).source("menu").at_terminal(TerminalInfo { id: "run-1".into(), agent: Some("claude".into()), ..TerminalInfo::default() });
    let v: serde_json::Value = serde_json::from_str(&c.to_json()).unwrap();
    assert_eq!(v["source"], "menu");
    assert_eq!(v["workspace"]["name"], "shop");
    assert_eq!(v["terminal"]["agent"], "claude");
    assert!(v.get("link").is_none() && v["terminal"].get("status").is_none());
    let wt = Worktree::of(root, Path::new("/work/shop-wt"), Some("fix".into()));
    assert!(wt.linked && wt.repo == "shop");
    let inside = Context::for_workspace(root).inside(Path::new("/work/shop-wt"), Some(wt));
    assert_eq!(inside.workspace.as_ref().unwrap().worktree.as_ref().unwrap().branch.as_deref(), Some("fix"));
    assert_eq!(inside.workspace_id(), Some(root.display().to_string().as_str()));
    assert!(!Worktree::of(root, root, None).linked);
}

#[test]
fn actions_run_with_their_context_and_are_logged() {
    let (plugin, home) = installed("acme.tools");
    let ids: Vec<String> = actions(&home).iter().map(PluginAction::qualified_id).collect();
    assert_eq!(ids, ["acme.tools.open", "acme.tools.sync"]);
    let sync = find_action(&home, None, "sync").unwrap();
    assert!(sync.offered_in(ActionContext::Workspace) && !sync.offered_in(ActionContext::Pane));
    assert_eq!(find_action(&home, Some("acme.tools"), "open").unwrap().action.id, "open");
    assert_eq!(find_action(&home, None, "plugin:acme.tools.sync").unwrap().action.id, "sync");
    assert!(find_action(&home, None, "nope").is_err());
    assert!(find_action(&home, Some("someone.else"), "sync").unwrap_err().to_string().contains("plugin not found"));

    let ws = scratch("cosmo-rt-ws");
    let mut ctx = Context::for_workspace(&ws).source("palette").at_terminal(TerminalInfo { id: "term-7".into(), ..TerminalInfo::default() });
    ctx.selection = Some("hello".into());
    let line = invoke_and_wait(&sync, &ctx);
    assert!(line.contains("[action sync] acme.tools") && line.contains("exit 0"), "{line}");
    let env = fields(&fs::read_to_string(plugin.join("sync.txt")).unwrap());
    assert_eq!((env[0].as_str(), env[1].as_str(), env[5].as_str()), ("acme.tools", "sync", "term-7"));
    let json: serde_json::Value = serde_json::from_str(fs::read_to_string(plugin.join("sync.txt.json")).unwrap().trim()).unwrap();
    assert_eq!(json["source"], "palette");
    assert_eq!(json["selection"], "hello");
    assert_eq!(json["terminal"]["id"], "term-7");
    assert_eq!(json["workspace"]["path"], ws.display().to_string());
    assert!(home.read_log("acme.tools").contains("[action sync]"));

    home.set_enabled("acme.tools", false).unwrap();
    assert!(find_action(&home, None, "sync").unwrap_err().to_string().contains("disabled"));
    assert!(runnable_actions(&home).is_empty());
    let _ = fs::remove_dir_all(ws);
    tidy(plugin, home);
}

#[test]
fn a_matching_link_runs_its_handler() {
    let (plugin, home) = installed("acme.links");
    assert!(link_handler(&home, "https://elsewhere.example/ABC-1").is_none());
    assert!(link_handler(&home, "https://tracker.example/ABC-12/comments").is_none(), "the pattern is anchored");
    let (action, handler) = link_handler(&home, "https://tracker.example/ABC-12").unwrap();
    assert_eq!((action.action.id.as_str(), handler.as_str()), ("open", "ticket"));
    let url = "https://tracker.example/OPS-42";
    assert_eq!(handle_link(&home, url, Context::default()).as_deref(), Some("ticket"));
    let env = fields(&settled(&plugin.join("open.txt")));
    assert_eq!((env[1].as_str(), env[3].as_str(), env[4].as_str()), ("open", url, "ticket"));
    let json: serde_json::Value = serde_json::from_str(settled(&plugin.join("open.txt.json")).trim()).unwrap();
    assert_eq!(json["source"], "link_click");
    assert_eq!(json["link"]["url"], url);
    assert_eq!(json["link"]["handler"], "ticket");
    home.set_enabled("acme.links", false).unwrap();
    assert!(link_handler(&home, url).is_none(), "a disabled plugin handles nothing");
    tidy(plugin, home);
}

#[test]
fn startup_hooks_run_for_enabled_plugins() {
    let (plugin, home) = installed("acme.boot");
    home.set_enabled("acme.boot", false).unwrap();
    assert_eq!(run_startup(&home, &Context::default()), 0);
    home.set_enabled("acme.boot", true).unwrap();
    assert_eq!(run_startup(&home, &Context::default()), 1);
    let env = fields(&settled(&plugin.join("startup.txt")));
    assert_eq!((env[0].as_str(), env[2].as_str()), ("acme.boot", "startup"));
    let until = Instant::now() + Duration::from_secs(20);
    while !home.read_log("acme.boot").contains("[startup]") {
        assert!(Instant::now() < until, "the startup hook was not logged");
        std::thread::sleep(Duration::from_millis(50));
    }
    tidy(plugin, home);
}

#[test]
fn panes_open_with_the_plugin_environment() {
    let (plugin, home) = installed("acme.panes");
    assert_eq!(panes(&home).len(), 1);
    let ctx = Context::default().at_terminal(TerminalInfo { id: "term-1".into(), ..TerminalInfo::default() });
    let l = pane_launch(&home, "acme.panes", "dash", None, &ctx).unwrap();
    assert_eq!((l.placement, l.title.as_str()), (PanePlacement::Popup, "Dashboard"));
    assert!(Path::new(&l.program).ends_with(Path::new("bin").join("dash")), "{}", l.program);
    assert_eq!(l.args, ["--live"]);
    let get = |k: &str| l.env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    assert_eq!(get("COSMO_PLUGIN_ENTRYPOINT_ID").as_deref(), Some("dash"));
    assert_eq!(get("COSMO_PLUGIN_ID").as_deref(), Some("acme.panes"));
    assert!(get("COSMO_PANE_ID").is_none(), "a plugin pane is a terminal of its own");
    let json: serde_json::Value = serde_json::from_str(&get("COSMO_PLUGIN_CONTEXT_JSON").unwrap()).unwrap();
    assert_eq!((json["source"].as_str(), json["terminal"]["id"].as_str()), (Some("pane"), Some("term-1")));
    assert_eq!(pane_launch(&home, "acme.panes", "dash", Some(PanePlacement::Split), &ctx).unwrap().placement, PanePlacement::Split);
    assert!(pane_launch(&home, "acme.panes", "nope", None, &ctx).is_err());
    assert!(home.read_log("acme.panes").contains("[pane dash]"));
    tidy(plugin, home);
}

#[test]
fn popup_sizes_and_placements() {
    assert_eq!(PopupSize::Text("50%".into()).of(200.0, 10.0), Some(100.0));
    assert_eq!(PopupSize::Cells(20).of(200.0, 10.0), Some(200.0));
    assert_eq!(PopupSize::Text("12".into()).of(200.0, 10.0), Some(120.0));
    assert_eq!(PopupSize::Text("wide".into()).of(200.0, 10.0), None);
    assert_eq!(PanePlacement::parse("Zoomed"), Some(PanePlacement::Zoomed));
    assert_eq!(PanePlacement::parse("sideways"), None);
}
