//! What installed plugins can do besides event hooks.
//!
//! - **Actions** (`[[actions]]`): commands the user runs from the palette, a
//!   key (`plugin:<plugin.id>.<action>` in `keybindings.json`), a menu, a
//!   link handler, or `cosmo plugin action invoke`. An action is named
//!   `plugin.id.action`; the bare action id works when only one plugin has
//!   it. The command gets `COSMO_PLUGIN_ACTION_ID`.
//! - **Panes** (`[[panes]]`): a terminal running the plugin's command, with
//!   `COSMO_PLUGIN_ENTRYPOINT_ID`.
//! - **Startup hooks** (`[[startup]]`): run once when Cosmo has started, in
//!   the background, with `COSMO_PLUGIN_EVENT=startup`; a failure is logged.
//! - **Link handlers** (`[[link_handlers]]`): a clicked URL matching a
//!   handler's pattern runs the handler's action instead of opening the
//!   browser (plugins by id, handlers in manifest order, first match wins).
//!
//! Every command gets what it was invoked about as JSON in
//! `COSMO_PLUGIN_CONTEXT_JSON` ([`Context`]) and is logged in the plugin's
//! log (`cosmo plugin log <id>`). Only enabled plugins whose manifest loads
//! take part.

use crate::plugins::{self, ActionContext, ActionEntry, HookRun, PaneEntry, PanePlacement, PopupSize};
use crate::user_plugins::{Home, UserPlugin};
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

// ---- the invocation context ----------------------------------------------------------------

/// The git checkout an invocation is about, when it is not the workspace's
/// own folder (a linked worktree) or names a branch.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Worktree {
    /// The repository's folder name.
    pub repo: String,
    /// The repository's main checkout.
    pub root: String,
    /// This checkout.
    pub path: String,
    /// It is a linked worktree, not the main checkout.
    pub linked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

impl Worktree {
    pub fn of(repo_root: &Path, checkout: &Path, branch: Option<String>) -> Worktree {
        Worktree {
            repo: folder_name(repo_root),
            root: repo_root.display().to_string(),
            path: checkout.display().to_string(),
            linked: !crate::git::same_path(repo_root, checkout),
            branch,
        }
    }
}

/// The workspace part of a context.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceInfo {
    /// The workspace folder (also its id).
    pub path: String,
    pub name: String,
    /// Where the invocation happened inside it, when that is elsewhere
    /// (a worktree, a terminal's folder).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<Worktree>,
}

/// The terminal (a shell's, or an agent session's) an invocation is about.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalInfo {
    /// A terminal id, or an agent session's run id.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    /// The agent in it (`claude`, `codex`…).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// `idle`, `working`, `blocked` or `done`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

/// A clicked link a handler took.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkInfo {
    pub url: String,
    pub handler: String,
}

/// What a plugin command was invoked about (`COSMO_PLUGIN_CONTEXT_JSON`).
/// Parts that do not apply are left out.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Context {
    /// How it was invoked: `palette`, `keybinding`, `menu`, `link_click`,
    /// `startup`, `event`, `pane`, `cli`, `api`…
    pub source: String,
    /// One id per invocation, for matching log lines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<WorkspaceInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<TerminalInfo>,
    /// Selected text, for actions run on a selection.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<LinkInfo>,
}

impl Context {
    /// About workspace `root`.
    pub fn for_workspace(root: &Path) -> Context {
        Context { workspace: Some(WorkspaceInfo { path: root.display().to_string(), name: folder_name(root), ..WorkspaceInfo::default() }), ..Context::default() }
    }

    /// The `cosmo` CLI's: the workspace and terminal it runs in
    /// (`COSMO_WORKSPACE`, `COSMO_PANE_ID` / `COSMO_RUN_ID`), else the folder
    /// it was started in.
    pub fn from_env() -> Context {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let here = std::env::current_dir().ok();
        let root = var("COSMO_WORKSPACE").map(PathBuf::from).or_else(|| here.clone());
        let mut c = root.as_deref().map(Context::for_workspace).unwrap_or_default();
        if let Some(id) = var("COSMO_PANE_ID").or_else(|| var("COSMO_RUN_ID")) {
            c.terminal = Some(TerminalInfo { id, cwd: here.map(|d| d.display().to_string()), ..TerminalInfo::default() });
        }
        c.source = "cli".into();
        c
    }

    pub fn source(mut self, source: &str) -> Context {
        self.source = source.to_string();
        self
    }

    /// The terminal it is about.
    pub fn at_terminal(mut self, t: TerminalInfo) -> Context {
        self.terminal = Some(t);
        self
    }

    /// Where it happened inside the workspace (a worktree or another folder).
    pub fn inside(mut self, cwd: &Path, worktree: Option<Worktree>) -> Context {
        if let Some(w) = self.workspace.as_mut() {
            w.cwd = Some(cwd.display().to_string());
            w.worktree = worktree;
        }
        self
    }

    /// The workspace folder (`COSMO_WORKSPACE_ID`).
    pub fn workspace_id(&self) -> Option<&str> {
        self.workspace.as_ref().map(|w| w.path.as_str())
    }

    /// The terminal id (`COSMO_PANE_ID`).
    pub fn terminal_id(&self) -> Option<&str> {
        self.terminal.as_ref().map(|t| t.id.as_str())
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_else(|_| "{}".into())
    }
}

fn folder_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.display().to_string())
}

// ---- actions ---------------------------------------------------------------------------------

/// An installed plugin's action.
#[derive(Clone, Debug)]
pub struct PluginAction {
    pub plugin_id: String,
    pub plugin_name: String,
    pub enabled: bool,
    /// It runs on this system.
    pub supported: bool,
    pub action: ActionEntry,
    run: HookRun,
}

impl PluginAction {
    /// `plugin.id.action`.
    pub fn qualified_id(&self) -> String {
        qualified(&self.plugin_id, &self.action.id)
    }

    /// Whether a menu of `place` offers it; an action that names no places
    /// is offered everywhere.
    pub fn offered_in(&self, place: ActionContext) -> bool {
        let wants = &self.action.contexts;
        wants.is_empty() || wants.iter().any(|c| *c == place || *c == ActionContext::Global)
    }

    fn answers_to(&self, id: &str) -> bool {
        self.action.id == id || self.qualified_id() == id
    }
}

pub fn qualified(plugin: &str, local: &str) -> String {
    format!("{plugin}.{local}")
}

fn hook_run(home: &Home, p: &UserPlugin, command: &plugins::HookCommand) -> HookRun {
    let id = &p.entry.id;
    HookRun {
        plugin: id.clone(),
        plugin_root: p.entry.root.clone(),
        cwd: p.entry.root.clone(),
        command: command.clone(),
        dirs: Some((home.config_dir(id), home.state_dir(id))),
        log: home.log_file(id),
    }
}

/// Every action of the installed plugins whose manifest loads, enabled or
/// not, sorted by qualified id (`cosmo plugin action list`).
pub fn actions(home: &Home) -> Vec<PluginAction> {
    let mut all: Vec<PluginAction> = home
        .list()
        .into_iter()
        .filter_map(|p| p.manifest.clone().map(|m| (p, m)))
        .flat_map(|(p, m)| {
            m.actions
                .iter()
                .map(|a| PluginAction {
                    plugin_id: p.entry.id.clone(),
                    plugin_name: m.name.clone(),
                    enabled: p.entry.enabled,
                    supported: plugins::platform_supported(&a.platforms, &m.platforms),
                    action: a.clone(),
                    run: hook_run(home, &p, &a.command),
                })
                .collect::<Vec<_>>()
        })
        .collect();
    all.sort_by_key(PluginAction::qualified_id);
    all
}

/// The actions that can run now: enabled plugins, this system.
pub fn runnable_actions(home: &Home) -> Vec<PluginAction> {
    actions(home).into_iter().filter(|a| a.enabled && a.supported).collect()
}

/// An action by id: qualified, bare (when only one plugin has it), with a
/// `plugin:` prefix, or looked up in `plugin` alone. It must be enabled and
/// run on this system.
pub fn find_action(home: &Home, plugin: Option<&str>, id: &str) -> Result<PluginAction> {
    let id = id.trim().trim_start_matches("plugin:");
    let plugin = plugin.map(str::trim).filter(|p| !p.is_empty());
    if let Some(p) = plugin
        && !home.list().iter().any(|x| x.entry.id == p)
    {
        bail!("plugin not found: {p}");
    }
    let mut found: Vec<PluginAction> = actions(home).into_iter().filter(|a| plugin.is_none_or(|p| a.plugin_id == p) && a.answers_to(id)).collect();
    let action = match found.len() {
        0 => bail!("plugin action not found: {id}"),
        1 => found.remove(0),
        _ => bail!("plugin action id {id} matches more than one action; use plugin.id.action"),
    };
    if !action.enabled {
        bail!("plugin {} is disabled", action.plugin_id);
    }
    if !action.supported {
        bail!("action '{}' does not support the current platform ({})", action.qualified_id(), plugins::Platform::current().name());
    }
    Ok(action)
}

fn action_env(action: &PluginAction, context: &Context) -> Vec<(String, String)> {
    let mut env = plugins::plugin_env(&action.run, context);
    env.push(("COSMO_PLUGIN_ACTION_ID".into(), action.action.id.clone()));
    if let Some(ws) = context.workspace_id() {
        env.push(("COSMO_WORKSPACE".into(), ws.to_string()));
    }
    env
}

/// Run an action and wait for it (the CLI). Returns its log line, which also
/// goes to the plugin's log.
pub fn invoke_and_wait(action: &PluginAction, context: &Context) -> String {
    let line = plugins::run_logged(&action.run, &format!("action {}", action.action.id), &action_env(action, context));
    plugins::append_log(&action.run.log, &line);
    line
}

/// Start an action in the background (the app). Returns the command shown.
pub fn invoke(action: &PluginAction, context: Context) -> String {
    let shown = action.action.command.display();
    let action = action.clone();
    std::thread::spawn(move || invoke_and_wait(&action, &context));
    shown
}

// ---- link handlers ----------------------------------------------------------------------------

/// The handler for a clicked URL: enabled plugins by id, their handlers in
/// manifest order, the first whose pattern matches and whose action runs
/// here. Returns the action and the handler's id.
pub fn link_handler(home: &Home, url: &str) -> Option<(PluginAction, String)> {
    let runnable = runnable_actions(home);
    let mut plugins_by_id: Vec<UserPlugin> = home.list().into_iter().filter(|p| p.entry.enabled).collect();
    plugins_by_id.sort_by(|a, b| a.entry.id.cmp(&b.entry.id));
    plugins_by_id.iter().find_map(|p| {
        let m = p.manifest.as_ref()?;
        m.link_handlers.iter().filter(|h| plugins::platform_supported(&h.platforms, &m.platforms)).find_map(|h| {
            let action = runnable.iter().find(|a| a.plugin_id == p.entry.id && a.action.id == h.action.trim())?;
            let pattern = regex::Regex::new(h.pattern.trim()).ok()?;
            pattern.is_match(url).then(|| (action.clone(), h.id.clone()))
        })
    })
}

/// A clicked URL: when a handler takes it, its action runs with the link in
/// the context (and `COSMO_PLUGIN_CLICKED_URL`, `COSMO_PLUGIN_LINK_HANDLER_ID`);
/// returns the handler's id. `None`: the caller opens the URL itself.
pub fn handle_link(home: &Home, url: &str, context: Context) -> Option<String> {
    let (action, handler) = link_handler(home, url)?;
    let mut context = context.source("link_click");
    context.link = Some(LinkInfo { url: url.to_string(), handler: handler.clone() });
    invoke(&action, context);
    Some(handler)
}

// ---- startup hooks ----------------------------------------------------------------------------

/// Start every enabled plugin's startup hooks for this system, each in the
/// background. Returns how many started.
pub fn run_startup(home: &Home, context: &Context) -> usize {
    let context = context.clone().source("startup");
    let mut started = 0;
    for p in home.list().into_iter().filter(|p| p.entry.enabled) {
        let Some(m) = &p.manifest else { continue };
        for hook in m.startup.iter().filter(|h| plugins::platform_supported(&h.platforms, &m.platforms)) {
            let run = hook_run(home, &p, &hook.command);
            let mut env = plugins::plugin_env(&run, &context);
            env.push(("COSMO_PLUGIN_EVENT".into(), "startup".into()));
            std::thread::spawn(move || plugins::append_log(&run.log, &plugins::run_logged(&run, "startup", &env)));
            started += 1;
        }
    }
    started
}

// ---- panes ------------------------------------------------------------------------------------

/// An installed plugin's pane.
#[derive(Clone, Debug)]
pub struct PluginPane {
    pub plugin_id: String,
    pub plugin_name: String,
    pub pane: PaneEntry,
}

/// The panes of enabled plugins that open on this system.
pub fn panes(home: &Home) -> Vec<PluginPane> {
    home.list()
        .into_iter()
        .filter(|p| p.entry.enabled)
        .filter_map(|p| p.manifest.clone().map(|m| (p, m)))
        .flat_map(|(p, m)| m.panes.iter().filter(|x| plugins::platform_supported(&x.platforms, &m.platforms)).map(|x| PluginPane { plugin_id: p.entry.id.clone(), plugin_name: m.name.clone(), pane: x.clone() }).collect::<Vec<_>>())
        .collect()
}

/// What a terminal needs to open a plugin pane.
#[derive(Clone, Debug)]
pub struct PaneLaunch {
    pub plugin_id: String,
    pub entrypoint: String,
    pub title: String,
    pub placement: PanePlacement,
    pub width: Option<PopupSize>,
    pub height: Option<PopupSize>,
    pub program: String,
    pub args: Vec<String>,
    /// The plugin's folder (its commands run there).
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
}

/// Get pane `entrypoint` of plugin `plugin` ready to open (`plugin.pane.open`):
/// the plugin enabled, the pane for this system, `placement` overriding the
/// manifest's. The pane's process gets the plugin's variables and
/// `COSMO_PLUGIN_ENTRYPOINT_ID`, but no `COSMO_PANE_ID` (it is a terminal of
/// its own). The opening is logged.
pub fn pane_launch(home: &Home, plugin: &str, entrypoint: &str, placement: Option<PanePlacement>, context: &Context) -> Result<PaneLaunch> {
    let plugin = plugin.trim();
    let p = home.list().into_iter().find(|p| p.entry.id == plugin).ok_or_else(|| anyhow!("plugin not found: {plugin}"))?;
    let m = p.manifest.clone().ok_or_else(|| anyhow!("plugin {plugin} manifest is unavailable"))?;
    if !p.entry.enabled {
        bail!("plugin {plugin} is disabled");
    }
    let pane = m.panes.iter().find(|x| x.id == entrypoint.trim()).ok_or_else(|| anyhow!("plugin {plugin} has no pane {entrypoint}"))?;
    if !plugins::platform_supported(&pane.platforms, &m.platforms) {
        bail!("pane '{}' does not support the current platform ({})", pane.id, plugins::Platform::current().name());
    }
    let run = hook_run(home, &p, &pane.command);
    let (program, args) = pane.command.program_args(&run.cwd).ok_or_else(|| anyhow!("pane {} has an empty command", pane.id))?;
    let mut context = context.clone();
    if context.source.is_empty() {
        context.source = "pane".into();
    }
    let mut env: Vec<(String, String)> = plugins::plugin_env(&run, &context).into_iter().filter(|(k, _)| k != "COSMO_PANE_ID").collect();
    env.push(("COSMO_PLUGIN_ENTRYPOINT_ID".into(), pane.id.clone()));
    if let Some(ws) = context.workspace_id() {
        env.push(("COSMO_WORKSPACE".into(), ws.to_string()));
    }
    let placement = placement.unwrap_or(pane.placement);
    plugins::append_log(&run.log, &format!("{} [pane {}] {}: {} → opened ({})\n", plugins::unix_secs(), pane.id, p.entry.id, pane.command.display(), placement.name()));
    Ok(PaneLaunch {
        plugin_id: p.entry.id.clone(),
        entrypoint: pane.id.clone(),
        title: pane.title.clone(),
        placement,
        width: pane.width.clone(),
        height: pane.height.clone(),
        program,
        args,
        cwd: run.cwd,
        env,
    })
}

#[cfg(test)]
mod tests;
