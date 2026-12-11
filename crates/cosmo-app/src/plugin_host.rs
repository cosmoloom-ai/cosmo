//! Installed plugins, seen from the window (`cosmo_core::plugin_runtime`):
//!
//! - the invocation context (`COSMO_PLUGIN_CONTEXT_JSON`) built from what is
//!   on screen: the active workspace, the terminal or agent session shown,
//!   its folder and worktree, its agent and status;
//! - actions run from the palette, a key, a terminal's or a session's menu,
//!   and link handlers for URLs clicked in a terminal;
//! - plugin panes, beside the active terminal or in the floating terminal;
//! - the `plugin.*` control requests;
//! - startup hooks once the last session's workspaces are back, and the
//!   lifecycle events (`workspace.created|closed|focused`,
//!   `pane.created|closed`, `pane.agent_status_changed`) found by comparing
//!   each tick with the one before.

use crate::state::{AppState, Place};
use cosmo_core::attention::Level;
use cosmo_core::control::{ErrorBody, Request};
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::plugin_runtime::{self, Context, PluginAction, TerminalInfo, Worktree};
use cosmo_core::plugins::{self, ActionContext, Event, PanePlacement};
use cosmo_core::user_plugins::Home;
use gpui_kit::{App, Global};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// What one workspace had open at the last tick: each terminal (by id) and
/// agent session (by run id) with the session's status.
type Seen = HashMap<String, Option<&'static str>>;

struct Host {
    state: gpui_kit::WeakEntity<AppState>,
    opened_at: Instant,
    /// Workspaces of the last session: opening them again at start is a
    /// restore, not a new workspace.
    restoring: Vec<PathBuf>,
    startup_ran: bool,
    open: Vec<PathBuf>,
    active: Option<PathBuf>,
    seen: HashMap<PathBuf, Seen>,
    /// Runnable actions for menus, with when they were read.
    menu_cache: Option<(Instant, Vec<PluginAction>)>,
}

impl Global for Host {}

/// Once, when the window opens (before the last session's workspaces open again).
pub fn install(state: &gpui_kit::Entity<AppState>, cx: &mut App) {
    let restoring = state.read(cx).prefs.open_workspaces.clone().unwrap_or_default();
    cx.set_global(Host { state: state.downgrade(), opened_at: Instant::now(), restoring, startup_ran: false, open: vec![], active: None, seen: HashMap::new(), menu_cache: None });
}

/// A session's status as plugins see it.
fn status_word(level: Level) -> &'static str {
    match level {
        Level::Idle => "idle",
        Level::Working => "working",
        Level::NeedsYou => "blocked",
        Level::Done | Level::Unseen | Level::Error => "done",
    }
}

/// The terminal part of a context for an agent session.
fn session_info(r: &RunInfo) -> TerminalInfo {
    TerminalInfo { id: r.id.clone(), cwd: Some(r.cwd.display().to_string()), agent: Some(r.agent.id().to_string()), status: Some(status_word(Level::of(r)).to_string()) }
}

/// A folder outside the workspace's own checkout (or a named branch) is one
/// of its worktrees.
fn worktree_of(root: &Path, dir: &Path, branch: Option<String>) -> Option<Worktree> {
    (branch.is_some() || !cosmo_core::git::inside(dir, root)).then(|| Worktree::of(root, dir, branch))
}

fn fresh(c: Context) -> Context {
    Context { request_id: Some(cosmo_core::model::new_id("plugin")), ..c }
}

/// The context of what is on screen.
pub fn context(s: &AppState, source: &str) -> Context {
    let Some(ws) = s.ws.as_ref() else { return Context::default().source(source) };
    let mut c = Context::for_workspace(&ws.root).source(source);
    let shown: Option<(TerminalInfo, PathBuf, Option<String>)> = match s.place {
        Place::Terminal => s.selected_shell.as_deref().and_then(|id| s.shells.as_ref()?.get(id)).map(|sh| {
            let dir = sh.entry.cwd.clone();
            (TerminalInfo { id: sh.id().to_string(), cwd: Some(dir.display().to_string()), ..TerminalInfo::default() }, dir, None)
        }),
        _ => s.selected_run.as_deref().and_then(|id| s.run(id)).map(|r| (session_info(r), r.cwd.clone(), r.branch.clone())),
    };
    if let Some((info, dir, branch)) = shown {
        c = c.at_terminal(info).inside(&dir, worktree_of(&ws.root, &dir, branch));
    }
    fresh(c)
}

/// The context of an agent session (its menu in the sidebar).
fn session_context(s: &AppState, root: &Path, run_id: &str, source: &str) -> Context {
    let mut c = Context::for_workspace(root).source(source);
    let open = s.open_list();
    let run = open.iter().find(|w| cosmo_core::git::same_path(w.root(), root)).and_then(|w| w.runs.iter().find(|r| r.id == run_id));
    if let Some(r) = run {
        c = c.at_terminal(session_info(r)).inside(&r.cwd, worktree_of(root, &r.cwd, r.branch.clone()));
    }
    fresh(c)
}

/// Runnable actions for menus, read again at most every two seconds.
pub fn cached_actions(cx: &mut App) -> Vec<PluginAction> {
    let Some(host) = cx.try_global::<Host>() else { return vec![] };
    if let Some((at, list)) = &host.menu_cache
        && at.elapsed() < Duration::from_secs(2)
    {
        return list.clone();
    }
    let list = plugin_runtime::runnable_actions(&Home::user());
    cx.global_mut::<Host>().menu_cache = Some((Instant::now(), list.clone()));
    list
}

/// (qualified id, title) of the actions a menu of `place` offers.
pub fn menu_actions(place: ActionContext, cx: &mut App) -> Vec<(String, String)> {
    cached_actions(cx).into_iter().filter(|a| a.offered_in(place)).map(|a| (a.qualified_id(), a.action.title)).collect()
}

fn toast(state: &gpui_kit::Entity<AppState>, text: String, error: bool, cx: &mut App) {
    state.update(cx, |s, cx| {
        s.toast(text, error);
        cx.notify();
    });
}

/// Start action `id` with `context`; a toast says it started or why not.
fn start(state: &gpui_kit::Entity<AppState>, id: &str, context: impl FnOnce(&AppState) -> Context, cx: &mut App) {
    match plugin_runtime::find_action(&Home::user(), None, id) {
        Ok(action) => {
            plugin_runtime::invoke(&action, context(state.read(cx)));
            toast(state, crate::i18n::tf("plugins.action_started", &[("name", &action.action.title)]), false, cx);
        }
        Err(e) => toast(state, format!("{e:#}"), true, cx),
    }
}

/// Run action `id` (qualified, or bare when only one plugin has it) about
/// what is on screen.
pub fn invoke(state: &gpui_kit::Entity<AppState>, id: &str, source: &str, selected_text: Option<String>, cx: &mut App) {
    start(state, id, |s| Context { selection: selected_text.filter(|t| !t.is_empty()), ..context(s, source) }, cx);
}

/// Run action `id` about an agent session (its menu in the sidebar).
pub fn invoke_for_run(state: &gpui_kit::Entity<AppState>, root: &Path, run_id: &str, id: &str, cx: &mut App) {
    start(state, id, |s| session_context(s, root, run_id, "menu"), cx);
}

fn app_state(cx: &App) -> Option<gpui_kit::Entity<AppState>> {
    cx.try_global::<Host>()?.state.upgrade()
}

/// [`invoke`] from a view without a handle on the app state (a terminal's menu).
pub fn run_action(id: &str, source: &str, selected_text: Option<String>, cx: &mut App) {
    if let Some(state) = app_state(cx) {
        invoke(&state, id, source, selected_text, cx);
    }
}

/// A link clicked in a terminal: `true` when a plugin's handler took it.
pub fn link_clicked(url: &str, cx: &mut App) -> bool {
    app_state(cx).is_some_and(|state| handle_link(&state, url, cx))
}

/// A clicked URL: a plugin's link handler takes it (`true`), or the caller
/// opens it.
pub fn handle_link(state: &gpui_kit::Entity<AppState>, url: &str, cx: &mut App) -> bool {
    let ctx = context(state.read(cx), "link_click");
    plugin_runtime::handle_link(&Home::user(), url, ctx).is_some()
}

/// Open a plugin's pane. `split`: beside the terminal on screen (a terminal
/// pane that `cosmo plugin pane exec` turns into the plugin's command with
/// its variables); everything else, and a split with no terminal on screen,
/// in the floating terminal.
pub fn open_pane(state: &gpui_kit::Entity<AppState>, plugin: &str, entrypoint: &str, placement: Option<PanePlacement>, cx: &mut App) -> anyhow::Result<PanePlacement> {
    let ctx = context(state.read(cx), "pane");
    let launch = plugin_runtime::pane_launch(&Home::user(), plugin, entrypoint, placement, &ctx)?;
    let placement = launch.placement;
    if placement == PanePlacement::Split
        && let Some(cli) = cosmo_core::doctor::cosmo_cli()
    {
        let beside = state.update(cx, |s, cx| {
            let target = s.selected_shell.clone().filter(|_| s.place == Place::Terminal)?;
            let argv = vec!["plugin".into(), "pane".into(), "exec".into(), launch.plugin_id.clone(), launch.entrypoint.clone()];
            let new = s.shells.as_mut()?.split_in(&target, cosmo_core::panes::Axis::Row, Some(&launch.cwd), Some((cli.display().to_string(), argv))).ok()?;
            s.selected_shell = Some(new);
            s.changed();
            cx.notify();
            Some(())
        });
        if beside.is_some() {
            return Ok(placement);
        }
    }
    crate::ui::floating_terminal::open_plugin_pane(launch, cx);
    Ok(placement)
}

/// The `plugin.*` control requests (`cosmo plugin pane open`, `plugin action …`).
pub fn answer(state: &gpui_kit::Entity<AppState>, req: &Request, cx: &mut App) -> Result<Value, ErrorBody> {
    let fail = |code: &str, message: String| ErrorBody { code: code.into(), message };
    let p = &req.params;
    match req.method.as_str() {
        "plugin.pane.open" => {
            let plugin = cosmo_core::control::param_str(p, "plugin_id")?;
            let entrypoint = cosmo_core::control::param_str(p, "entrypoint")?;
            let placement = p.get("placement").and_then(Value::as_str).map(|raw| PanePlacement::parse(raw).ok_or_else(|| fail("invalid_params", format!("unknown placement {raw}")))).transpose()?;
            let placed = open_pane(state, plugin, entrypoint, placement, cx).map_err(|e| fail("plugin_pane_failed", format!("{e:#}")))?;
            Ok(json!({ "plugin_id": plugin, "entrypoint": entrypoint, "placement": placed.name() }))
        }
        "plugin.action.list" => Ok(plugin_runtime::actions(&Home::user()).iter().map(|a| json!({ "id": a.qualified_id(), "title": a.action.title, "enabled": a.enabled, "command": a.action.command.display() })).collect()),
        "plugin.action.invoke" => {
            let id = cosmo_core::control::param_str(p, "action_id")?;
            let action = plugin_runtime::find_action(&Home::user(), p.get("plugin_id").and_then(Value::as_str), id).map_err(|e| fail("plugin_action_failed", format!("{e:#}")))?;
            let ctx = Context { selection: p.get("selected_text").and_then(Value::as_str).map(str::to_string), ..context(state.read(cx), "api") };
            let command = plugin_runtime::invoke(&action, ctx.clone());
            Ok(json!({ "action": action.qualified_id(), "command": command, "context": ctx }))
        }
        other => Err(fail("not_found", format!("unknown method {other}"))),
    }
}

/// An event to fire: the workspace, its store, the event and its variables.
type Fired = (PathBuf, cosmo_core::store::Store, Event, Vec<(String, String)>);

/// What one workspace has open now.
fn seen_now(w: &crate::state::OpenWs) -> Seen {
    let terminals = w.shells.map(|x| x.list()).unwrap_or_default().iter().map(|sh| (sh.id().to_string(), None));
    let sessions = w.runs.iter().map(|r| (r.id.clone(), Some(status_word(Level::of(r)))));
    terminals.chain(sessions).collect()
}

/// The pane events of one workspace between two ticks.
fn pane_events(w: &crate::state::OpenWs, before: &Seen, now: &Seen) -> Vec<(Event, Vec<(&'static str, String)>)> {
    let mut out = Vec::new();
    for (id, status) in now {
        let run = w.runs.iter().find(|r| &r.id == id);
        match before.get(id) {
            None => {
                let cwd = run.map(|r| r.cwd.clone()).or_else(|| w.shells.and_then(|x| x.get(id)).map(|sh| sh.entry.cwd.clone())).unwrap_or_default();
                let mut vars = vec![("pane_id", id.clone()), ("kind", if run.is_some() { "agent" } else { "terminal" }.to_string()), ("cwd", cwd.display().to_string())];
                vars.extend(run.map(|r| ("agent", r.agent.id().to_string())));
                out.push((Event::PaneCreated, vars));
            }
            Some(old) if old != status && status.is_some() => {
                let mut vars = vec![("pane_id", id.clone()), ("agent_status", status.unwrap_or_default().to_string())];
                if let Some(r) = run {
                    vars.extend([("agent", r.agent.id().to_string()), ("title", r.title.clone()), ("cwd", r.cwd.display().to_string())]);
                }
                out.push((Event::PaneAgentStatusChanged, vars));
            }
            Some(_) => {}
        }
    }
    for (id, status) in before.iter().filter(|(id, _)| !now.contains_key(*id)) {
        out.push((Event::PaneClosed, vec![("pane_id", id.clone()), ("kind", if status.is_some() { "agent" } else { "terminal" }.to_string())]));
    }
    out
}

/// Once per tick: startup hooks once the last session is back, and the
/// lifecycle events since the last tick.
pub fn observe(s: &AppState, cx: &mut App) {
    if cfg!(test) || cx.try_global::<Host>().is_none() {
        return;
    }
    let host = cx.global_mut::<Host>();
    if !host.startup_ran && (host.restoring.iter().all(|r| s.is_open(r)) || host.opened_at.elapsed() > Duration::from_secs(10)) {
        host.startup_ran = true;
        let ctx = context(s, "startup");
        std::thread::spawn(move || plugin_runtime::run_startup(&Home::user(), &ctx));
    }
    let same = cosmo_core::git::same_path;
    let open = s.open_list();
    let was_open = std::mem::take(&mut host.open);
    let mut fired: Vec<Fired> = Vec::new();
    for w in &open {
        let root = w.root().to_path_buf();
        let fire = |e: Event, vars: Vec<(&str, String)>| (root.clone(), w.ws.store.clone(), e, vars.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
        if !was_open.iter().any(|r| same(r, &root)) {
            // A workspace of the last session coming back is not new.
            match host.restoring.iter().position(|r| same(r, &root)) {
                Some(i) => {
                    host.restoring.remove(i);
                }
                None => fired.push(fire(Event::WorkspaceCreated, vec![("label", w.ws.name())])),
            }
        }
        let now = seen_now(w);
        // A workspace seen for the first time is taken as it is.
        if let Some(before) = host.seen.get(&root) {
            fired.extend(pane_events(w, before, &now).into_iter().map(|(e, vars)| fire(e, vars)));
        }
        host.seen.insert(root, now);
    }
    for gone in was_open.iter().filter(|r| !open.iter().any(|w| same(w.root(), r))) {
        host.seen.remove(gone);
        fired.push((gone.clone(), cosmo_core::store::Store::new(gone), Event::WorkspaceClosed, vec![]));
    }
    let active = s.ws.as_ref().map(|w| w.root.clone());
    if let (Some(now), Some(before)) = (&active, &host.active)
        && !same(now, before)
        && was_open.iter().any(|r| same(r, now))
        && let Some(w) = open.iter().find(|w| same(w.root(), now))
    {
        fired.push((now.clone(), w.ws.store.clone(), Event::WorkspaceFocused, vec![]));
    }
    host.open = open.iter().map(|w| w.root().to_path_buf()).collect();
    host.active = active;
    for (root, store, event, vars) in fired {
        let vars: Vec<(&str, &str)> = vars.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        plugins::fire(&store, &root, event, &vars);
    }
}
