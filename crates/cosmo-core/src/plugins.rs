//! Cosmo plugins: bundles of skills plus hooks that run on Cosmo events
//! (automation). Built-in plugins ship with Cosmo; workspace plugins live in
//! `.cosmo/plugins/<id>/` with their skills under `skills/`; plugins the
//! user installed for every project (from GitHub or a linked folder) are in [`crate::user_plugins`].
//! Which workspace plugins are on is stored in `.cosmo/plugins.json`.
//!
//! Workspace plugins come with the repository, so they are off until turned
//! on, and their hooks never run in a workspace the user has not trusted
//! ([`crate::config::workspace_trust`]): `.cosmo/plugins.json` is in the
//! repository too and cannot vouch for itself. Installed plugins are trusted
//! by the user's install consent, but their hooks do not run in an untrusted
//! workspace either.
//!
//! # Manifest
//!
//! `plugin.json` (Cosmo's first format) or `cosmo-plugin.toml`; both read into [`PluginManifest`]:
//!
//! ```toml
//! id = "example.notify"
//! name = "Notify"
//! version = "0.1.0"
//! min_cosmo_version = "0.1.0"
//! description = "Tell me when a task is done"
//! platforms = ["linux", "macos", "windows"]
//! skills = ["notify-rules"]
//!
//! [[events]]            # or [[hooks]]
//! on = "task_done"      # or event = "task_done"
//! command = ["node", "notify.js"]
//! platforms = ["linux", "macos"]
//! ```
//!
//! A `command` array is argv, run without a shell; a string is a
//! command line run through the shell ([`shell_command`]).

use crate::skills::{self, Skill, SkillSource};
use crate::store::Store;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Events a hook can listen to: Cosmo's own (`run_started`…) and the
/// lifecycle events (`workspace.created`, `worktree.created`,
/// `pane.agent_status_changed`…). In Cosmo a
/// "pane" is a terminal or an agent session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Event {
    #[serde(rename = "run_started")]
    RunStarted,
    #[serde(rename = "run_finished")]
    RunFinished,
    #[serde(rename = "run_failed")]
    RunFailed,
    #[serde(rename = "task_done")]
    TaskDone,
    #[serde(rename = "inbox_new")]
    InboxNew,
    /// A workspace was opened in this Cosmo (not one restored at start).
    #[serde(rename = "workspace.created")]
    WorkspaceCreated,
    #[serde(rename = "workspace.closed")]
    WorkspaceClosed,
    /// Another open workspace came to the front.
    #[serde(rename = "workspace.focused")]
    WorkspaceFocused,
    #[serde(rename = "worktree.created")]
    WorktreeCreated,
    #[serde(rename = "worktree.removed")]
    WorktreeRemoved,
    /// A terminal or agent session opened.
    #[serde(rename = "pane.created")]
    PaneCreated,
    #[serde(rename = "pane.closed")]
    PaneClosed,
    /// An agent's status (idle, working, blocked, done) changed.
    #[serde(rename = "pane.agent_status_changed")]
    PaneAgentStatusChanged,
}

impl Event {
    pub const ALL: [Event; 13] = [
        Event::RunStarted,
        Event::RunFinished,
        Event::RunFailed,
        Event::TaskDone,
        Event::InboxNew,
        Event::WorkspaceCreated,
        Event::WorkspaceClosed,
        Event::WorkspaceFocused,
        Event::WorktreeCreated,
        Event::WorktreeRemoved,
        Event::PaneCreated,
        Event::PaneClosed,
        Event::PaneAgentStatusChanged,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Event::RunStarted => "run_started",
            Event::RunFinished => "run_finished",
            Event::RunFailed => "run_failed",
            Event::TaskDone => "task_done",
            Event::InboxNew => "inbox_new",
            Event::WorkspaceCreated => "workspace.created",
            Event::WorkspaceClosed => "workspace.closed",
            Event::WorkspaceFocused => "workspace.focused",
            Event::WorktreeCreated => "worktree.created",
            Event::WorktreeRemoved => "worktree.removed",
            Event::PaneCreated => "pane.created",
            Event::PaneClosed => "pane.closed",
            Event::PaneAgentStatusChanged => "pane.agent_status_changed",
        }
    }
}

/// The event a hook names: a known one, or a name this Cosmo does not
/// fire (kept, with a warning).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum HookEvent {
    Known(Event),
    Unknown(String),
}

impl From<Event> for HookEvent {
    fn from(e: Event) -> Self {
        HookEvent::Known(e)
    }
}

impl HookEvent {
    pub fn name(&self) -> &str {
        match self {
            HookEvent::Known(e) => e.name(),
            HookEvent::Unknown(s) => s,
        }
    }

    pub fn is(&self, event: Event) -> bool {
        *self == HookEvent::Known(event)
    }
}

/// Where a plugin or one of its hooks runs (`platforms`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Linux,
    Macos,
    Windows,
}

impl Platform {
    pub fn current() -> Self {
        if cfg!(target_os = "linux") {
            Platform::Linux
        } else if cfg!(target_os = "macos") {
            Platform::Macos
        } else {
            Platform::Windows
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Platform::Linux => "linux",
            Platform::Macos => "macos",
            Platform::Windows => "windows",
        }
    }
}

/// Whether something runs on this computer: its own `platforms` when it
/// declares them, else the plugin's; nothing declared means everywhere.
pub fn platform_supported(item: &Option<Vec<Platform>>, plugin: &Option<Vec<Platform>>) -> bool {
    match item.as_ref().or(plugin.as_ref()) {
        Some(systems) => systems.contains(&Platform::current()),
        None => true,
    }
}

/// What a hook runs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum HookCommand {
    /// An argv array, started without a shell (`command = [...]`):
    /// no expansion of `$VAR`, `%VAR%`, `&`, `|`…
    Argv(Vec<String>),
    /// A command line run through the shell ([`shell_command`]).
    Shell(String),
}

impl From<&str> for HookCommand {
    fn from(line: &str) -> Self {
        HookCommand::Shell(line.to_string())
    }
}

impl HookCommand {
    /// For previews and logs: the line, or the argv joined with spaces
    /// (arguments with spaces in quotes).
    pub fn display(&self) -> String {
        match self {
            HookCommand::Shell(line) => line.clone(),
            HookCommand::Argv(argv) => argv
                .iter()
                .map(|a| if a.is_empty() || a.contains(char::is_whitespace) { format!("\"{a}\"") } else { a.clone() })
                .collect::<Vec<_>>()
                .join(" "),
        }
    }

    fn is_valid(&self) -> bool {
        match self {
            HookCommand::Shell(line) => !line.trim().is_empty(),
            HookCommand::Argv(argv) => !argv.is_empty() && argv.iter().all(|a| !a.is_empty()),
        }
    }

    /// The process to start, in `cwd`.
    pub fn command(&self, cwd: &Path) -> Option<std::process::Command> {
        let mut c = match self {
            HookCommand::Shell(line) => shell_command(line),
            HookCommand::Argv(argv) => argv_command(argv, cwd)?,
        };
        c.current_dir(cwd);
        Some(c)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hook {
    #[serde(alias = "on")]
    pub event: HookEvent,
    /// Run in the workspace (workspace plugins) or in the plugin's folder
    /// (installed plugins), with COSMO_*
    /// variables set.
    pub command: HookCommand,
    /// Overrides the plugin's `platforms` for this hook.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<Platform>>,
}

/// A `[[build]]` command (run in the new installation at install and
/// update) or a `[[startup]]` hook (run once when Cosmo starts).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandEntry {
    pub command: HookCommand,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<Platform>>,
}

/// Where an action is offered (`agent`: an agent session's menu).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ActionContext {
    Global,
    Workspace,
    Tab,
    Pane,
    Agent,
    Selection,
}

/// An `[[actions]]` entry: a command the user runs from the palette, a
/// key, a menu, a link handler or `cosmo plugin action invoke`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActionEntry {
    /// Local to the plugin (no dots); qualified as `plugin.id.action`.
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contexts: Vec<ActionContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<Platform>>,
    pub command: HookCommand,
}

/// Pane placements: `overlay` (default) a temporary zoomed pane
/// over the active one, `popup` a modal popup, `split`/`tab`/`zoomed`
/// normal panes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PanePlacement {
    #[default]
    Overlay,
    Popup,
    Split,
    Tab,
    Zoomed,
}

impl PanePlacement {
    pub fn name(self) -> &'static str {
        match self {
            PanePlacement::Overlay => "overlay",
            PanePlacement::Popup => "popup",
            PanePlacement::Split => "split",
            PanePlacement::Tab => "tab",
            PanePlacement::Zoomed => "zoomed",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        serde_json::from_value(serde_json::Value::String(s.trim().to_ascii_lowercase())).ok()
    }
}

/// A popup's width or height: terminal cells, or `"80%"` of the area.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PopupSize {
    Cells(u32),
    Text(String),
}

impl PopupSize {
    /// The share of `total` it asks for (cells count as given).
    pub fn of(&self, total: f32, cell: f32) -> Option<f32> {
        match self {
            PopupSize::Cells(n) => Some(*n as f32 * cell),
            PopupSize::Text(s) => {
                let s = s.trim();
                match s.strip_suffix('%') {
                    Some(p) => p.trim().parse::<f32>().ok().filter(|p| *p > 0.0 && *p <= 100.0).map(|p| total * p / 100.0),
                    None => s.parse::<u32>().ok().map(|n| n as f32 * cell),
                }
            }
        }
    }

    fn is_valid(&self) -> bool {
        self.of(100.0, 1.0).is_some()
    }
}

/// A `[[panes]]` entry: a terminal that runs the plugin's command.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaneEntry {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<Platform>>,
    #[serde(default)]
    pub placement: PanePlacement,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<PopupSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<PopupSize>,
    pub command: HookCommand,
}

/// A `[[link_handlers]]` entry: a clicked URL matching `pattern` (a Rust
/// regular expression) runs `action` of the same plugin instead of the
/// browser.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkHandler {
    pub id: String,
    pub title: String,
    pub pattern: String,
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<Platform>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    /// The oldest Cosmo this plugin works with: newer than this build and
    /// it is not installed or linked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min_cosmo_version: Option<String>,
    /// Where the plugin runs; `None` means not declared.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platforms: Option<Vec<Platform>>,
    /// Names of skills this plugin provides (they live in `skills/<name>/SKILL.md`).
    pub skills: Vec<String>,
    #[serde(alias = "events")]
    pub hooks: Vec<Hook>,
    /// `[[build]]`: run in order at install and update.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub build: Vec<CommandEntry>,
    /// `[[startup]]`: run once when Cosmo starts.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub startup: Vec<CommandEntry>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub actions: Vec<ActionEntry>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub panes: Vec<PaneEntry>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub link_handlers: Vec<LinkHandler>,
}

/// Manifest name, for Cosmo.
pub const MANIFEST_TOML: &str = "cosmo-plugin.toml";
/// Cosmo's first manifest name.
pub const MANIFEST_JSON: &str = "plugin.json";

/// The manifest file in a plugin folder: `cosmo-plugin.toml`, else `plugin.json`.
pub fn manifest_file(dir: &Path) -> Option<PathBuf> {
    [MANIFEST_TOML, MANIFEST_JSON].iter().map(|n| dir.join(n)).find(|p| p.is_file())
}

/// Read a manifest file (TOML or JSON by its extension).
pub fn read_manifest(file: &Path) -> Result<PluginManifest> {
    let text = fs::read_to_string(file).with_context(|| format!("could not read {}", file.display()))?;
    let toml = file.extension().is_some_and(|e| e.eq_ignore_ascii_case("toml"));
    let parsed = if toml { toml::from_str(&text).map_err(anyhow::Error::from) } else { serde_json::from_str(&text).map_err(anyhow::Error::from) };
    parsed.with_context(|| format!("{} is not a valid plugin manifest", file.display()))
}

/// This Cosmo's version, compared with `min_cosmo_version`.
pub const COSMO_VERSION: &str = env!("CARGO_PKG_VERSION");

/// `x.y.z` (a leading `v` and a `-pre`/`+build` suffix are ignored).
fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let core = s.trim().trim_start_matches('v').split(['-', '+']).next()?;
    let mut parts = core.split('.').map(|p| p.parse::<u64>().ok());
    let v = (parts.next()??, parts.next()??, parts.next()??);
    parts.next().is_none().then_some(v)
}

/// Refuse a plugin that needs a newer Cosmo.
pub fn check_min_version(min: Option<&str>) -> Result<()> {
    let Some(min) = min else { return Ok(()) };
    let required = parse_version(min).with_context(|| format!("min_cosmo_version must be a version like {COSMO_VERSION}, not `{min}`"))?;
    let current = parse_version(COSMO_VERSION).unwrap_or((0, 0, 0));
    if required > current {
        bail!("plugin requires Cosmo {} or newer; this Cosmo is {COSMO_VERSION}", min.trim());
    }
    Ok(())
}

/// Plugin ids: ASCII letters, digits and `.`, `:`, `_`, `-`, 1 to 120 long.
fn valid_id(id: &str) -> bool {
    id_chars_ok(id, true)
}

/// Ids of actions, panes and link handlers: as plugin ids without dots,
/// so `<plugin id>.<action id>` can be split at its last dot.
fn valid_local_id(id: &str) -> bool {
    id_chars_ok(id, false)
}

fn id_chars_ok(id: &str, dots: bool) -> bool {
    (1..=120).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '_' | '-') || (dots && c == '.'))
}

/// A named part of a manifest (action, pane, link handler) for the checks
/// they share.
struct Part<'a> {
    kind: &'static str,
    id: &'a str,
    title: &'a str,
}

/// Ids valid and unique within their kind, titles present.
fn check_parts(parts: &[Part]) -> Result<()> {
    let mut seen: Vec<(&str, &str)> = Vec::new();
    for p in parts {
        if !valid_local_id(p.id) {
            bail!("{} id `{}` is not valid: use letters, digits, `:`, `_` and `-` (no dots)", p.kind, p.id);
        }
        if p.title.trim().is_empty() {
            bail!("{} `{}` has no title", p.kind, p.id);
        }
        if seen.contains(&(p.kind, p.id)) {
            bail!("two {}s share the id `{}`", p.kind, p.id);
        }
        seen.push((p.kind, p.id));
    }
    Ok(())
}

/// Every `platforms` list in the manifest, the plugin's own first.
fn platform_lists(m: &PluginManifest) -> impl Iterator<Item = &Option<Vec<Platform>>> {
    std::iter::once(&m.platforms)
        .chain(m.hooks.iter().map(|h| &h.platforms))
        .chain(m.build.iter().chain(&m.startup).map(|c| &c.platforms))
        .chain(m.actions.iter().map(|a| &a.platforms))
        .chain(m.panes.iter().map(|p| &p.platforms))
        .chain(m.link_handlers.iter().map(|l| &l.platforms))
}

/// Check a manifest before it is linked or installed. Returns notes that
/// don't stop it (an unknown event, undeclared platforms or version).
pub fn check_manifest(m: &PluginManifest) -> Result<Vec<String>> {
    if !valid_id(&m.id) {
        bail!("plugin id `{}` is not valid: use letters, digits, `.`, `:`, `_` and `-`", m.id);
    }
    for (field, value) in [("name", &m.name), ("version", &m.version)] {
        if value.trim().is_empty() {
            bail!("the manifest needs a {field}");
        }
    }
    check_min_version(m.min_cosmo_version.as_deref())?;
    if platform_lists(m).any(|p| p.as_ref().is_some_and(Vec::is_empty)) {
        bail!("an empty `platforms` list matches no system; leave it out to mean every system");
    }

    // Commands.
    if let Some(h) = m.hooks.iter().find(|h| !h.command.is_valid()) {
        bail!("the `{}` hook has an empty command", h.event.name());
    }
    if let Some(n) = m.build.iter().position(|b| !b.command.is_valid()) {
        bail!("build step {} has an empty command", n + 1);
    }
    if m.startup.iter().any(|s| !s.command.is_valid()) {
        bail!("a startup command is empty");
    }

    // Actions, panes and link handlers.
    let mut parts: Vec<Part> = Vec::new();
    parts.extend(m.actions.iter().map(|a| Part { kind: "action", id: &a.id, title: &a.title }));
    parts.extend(m.panes.iter().map(|p| Part { kind: "pane", id: &p.id, title: &p.title }));
    parts.extend(m.link_handlers.iter().map(|l| Part { kind: "link handler", id: &l.id, title: &l.title }));
    check_parts(&parts)?;
    if let Some(a) = m.actions.iter().find(|a| !a.command.is_valid()) {
        bail!("action `{}` has an empty command", a.id);
    }
    for p in &m.panes {
        if !p.command.is_valid() {
            bail!("pane `{}` has an empty command", p.id);
        }
        let sized = p.width.is_some() || p.height.is_some();
        if sized && p.placement != PanePlacement::Popup {
            bail!("pane `{}`: width and height apply to popup panes only", p.id);
        }
        if p.width.iter().chain(&p.height).any(|s| !s.is_valid()) {
            bail!("pane `{}`: width and height are a number of cells or a percentage such as \"80%\"", p.id);
        }
    }
    for l in &m.link_handlers {
        let pattern = l.pattern.trim();
        if pattern.is_empty() {
            bail!("link handler `{}` has no pattern", l.id);
        }
        if regex::Regex::new(pattern).is_err() {
            bail!("link handler `{}`: the pattern is not a valid regular expression", l.id);
        }
        if m.actions.iter().all(|a| a.id != l.action.trim()) {
            bail!("link handler `{}` runs `{}`, which the plugin doesn't define", l.id, l.action);
        }
    }

    let mut notes: Vec<String> = m.hooks.iter().filter_map(|h| match &h.event {
        HookEvent::Unknown(name) => Some(format!("event `{name}` is not one Cosmo fires")),
        HookEvent::Known(_) => None,
    }).collect();
    if m.platforms.is_none() {
        notes.push("no `platforms` declared: the systems it supports are unknown".to_owned());
    }
    if m.min_cosmo_version.is_none() {
        notes.push("no `min_cosmo_version` declared".to_owned());
    }
    Ok(notes)
}

/// One hook as a preview shows it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HookLine {
    pub event: String,
    pub command: String,
    /// Runs on this computer's system.
    pub supported: bool,
}

pub fn hook_lines(m: &PluginManifest) -> Vec<HookLine> {
    let line = |h: &Hook| HookLine { event: h.event.name().to_owned(), command: h.command.display(), supported: platform_supported(&h.platforms, &m.platforms) };
    m.hooks.iter().map(line).collect()
}

/// What an install preview line is about, in the order the preview lists
/// them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewKind {
    Build,
    Startup,
    Action,
    Event,
    Pane,
    LinkHandler,
}

impl PreviewKind {
    pub fn name(self) -> &'static str {
        match self {
            PreviewKind::Build => "build",
            PreviewKind::Startup => "startup",
            PreviewKind::Action => "action",
            PreviewKind::Event => "event",
            PreviewKind::Pane => "pane",
            PreviewKind::LinkHandler => "link handler",
        }
    }
}

/// One line of an install preview: something the plugin can run, or a
/// link handler.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewLine {
    pub kind: PreviewKind,
    /// The step (`1/2`), event, or action / pane / link handler id.
    pub name: String,
    /// An action's, pane's or link handler's title.
    pub title: String,
    /// The command; for a link handler `pattern → action`.
    pub command: String,
    /// Runs on this computer's system.
    pub supported: bool,
}

/// Everything a plugin can run, for the user to see before installing:
/// build steps, startup commands, actions, event hooks, panes, then link
/// handlers.
pub fn preview_lines(m: &PluginManifest) -> Vec<PreviewLine> {
    let runs_here = |p: &Option<Vec<Platform>>| platform_supported(p, &m.platforms);
    let mut lines = Vec::new();
    let mut add = |kind, name: String, title: &str, command: String, supported| lines.push(PreviewLine { kind, name, title: title.to_owned(), command, supported });
    let steps = m.build.len();
    for (n, b) in m.build.iter().enumerate() {
        add(PreviewKind::Build, format!("{}/{steps}", n + 1), "", b.command.display(), runs_here(&b.platforms));
    }
    for s in &m.startup {
        add(PreviewKind::Startup, String::new(), "", s.command.display(), runs_here(&s.platforms));
    }
    for a in &m.actions {
        add(PreviewKind::Action, a.id.clone(), &a.title, a.command.display(), runs_here(&a.platforms));
    }
    for h in &m.hooks {
        add(PreviewKind::Event, h.event.name().to_owned(), "", h.command.display(), runs_here(&h.platforms));
    }
    for p in &m.panes {
        add(PreviewKind::Pane, p.id.clone(), &p.title, p.command.display(), runs_here(&p.platforms));
    }
    for l in &m.link_handlers {
        add(PreviewKind::LinkHandler, l.id.clone(), &l.title, format!("{} → {}", l.pattern, l.action), runs_here(&l.platforms));
    }
    lines
}

#[derive(Clone, Debug)]
pub struct Plugin {
    pub manifest: PluginManifest,
    pub built_in: bool,
    pub enabled: bool,
    /// The plugin's folder (empty for built-ins).
    pub dir: PathBuf,
}

/// Cosmo's own plugins: the plugins catalog in use ([`crate::plugin_catalog`]).
fn built_in_manifests() -> Vec<PluginManifest> {
    crate::plugin_catalog::current().plugins.clone()
}

/// Is `id` one of Cosmo's built-in plugins (an installed plugin may not take it)?
pub fn is_built_in_id(id: &str) -> bool {
    built_in_manifests().iter().any(|m| m.id == id)
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct PluginState {
    enabled: BTreeMap<String, bool>,
}

const STATE: &str = "plugins.json";

/// Built-in and workspace plugins (installed ones: [`crate::user_plugins::Home::list`]).
pub fn load(store: &Store) -> Vec<Plugin> {
    let state: PluginState = store.read_json(STATE);
    let mut out: Vec<Plugin> = built_in_manifests()
        .into_iter()
        .map(|manifest| {
            let enabled = manifest.id == "cosmo-core" || *state.enabled.get(&manifest.id).unwrap_or(&true);
            Plugin { manifest, built_in: true, enabled, dir: PathBuf::new() }
        })
        .collect();
    for entry in fs::read_dir(store.plugins_dir()).into_iter().flatten().flatten() {
        let dir = entry.path();
        let Some(file) = manifest_file(&dir) else { continue };
        let Ok(mut manifest) = read_manifest(&file) else { continue };
        if manifest.id.is_empty() {
            manifest.id = entry.file_name().to_string_lossy().to_string();
        }
        // Off unless turned on (a cloned repository's own plugins are not
        // switched on for it).
        let enabled = *state.enabled.get(&manifest.id).unwrap_or(&false);
        out.push(Plugin { manifest, built_in: false, enabled, dir });
    }
    out
}

/// Switch a plugin on or off, under the state file's lock. A state file that
/// cannot be read is left as it is (an error), never replaced by defaults.
pub fn set_enabled(store: &Store, id: &str, enabled: bool) -> Result<()> {
    store.update_json(STATE, |state: &mut PluginState| {
        state.enabled.insert(id.to_string(), enabled);
    })
}

/// Create an empty workspace plugin the user can fill in.
pub fn scaffold(store: &Store, name: &str) -> Result<String> {
    let id = crate::model::slug(name);
    let dir = store.plugins_dir().join(&id);
    let manifest = PluginManifest {
        id: id.clone(),
        name: name.into(),
        version: "0.1.0".into(),
        hooks: vec![Hook { event: Event::TaskDone.into(), command: if cfg!(windows) { "echo task done: %COSMO_TASK_ID%".into() } else { "echo task done: $COSMO_TASK_ID".into() }, platforms: None }],
        ..Default::default()
    };
    crate::store::write_json(&dir.join(MANIFEST_JSON), &manifest)?;
    fs::create_dir_all(dir.join("skills"))?;
    // The user made it here: it is on.
    set_enabled(store, &id, true)?;
    Ok(id)
}

/// The skills of the plugins the user installed for every project
/// (enabled ones; [`crate::user_plugins`]), as [`SkillSource::Plugin`].
pub fn user_plugin_skills() -> Vec<Skill> {
    crate::user_plugins::Home::user().skills()
}

/// Every skill that is currently active: built-ins from enabled plugins,
/// skills of enabled installed plugins ([`user_plugin_skills`]), skills
/// shipped by enabled workspace plugins, and workspace skills.
pub fn active_skills(store: &Store) -> Vec<Skill> {
    let plugins = load(store);
    let builtin = skills::built_in();
    let mut out: Vec<Skill> = Vec::new();
    for p in plugins.iter().filter(|p| p.enabled && p.built_in) {
        out.extend(builtin.iter().filter(|s| p.manifest.skills.contains(&s.name)).cloned());
    }
    out.extend(user_plugin_skills());
    for p in plugins.iter().filter(|p| p.enabled && !p.built_in) {
        out.extend(skills::read_dir_skills(p.dir.join("skills"), SkillSource::Plugin(p.manifest.id.clone())));
    }
    out.extend(skills::workspace(store));
    // One skill per name: sort first so duplicates sit together. The sort is
    // stable, so the earlier source (built-in, then plugins) wins.
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out.dedup_by(|a, b| a.name == b.name);
    out
}

/// Write the active built-in skills into `.cosmo/skills/` (called when a
/// workspace opens).
pub fn install_skills(store: &Store) -> Result<usize> {
    skills::install_built_ins(store, &active_skills(store))
}

/// The hooks of the workspace's enabled plugins: (plugin id, hook). These
/// are commands from the repository (shown when asking to trust it).
pub fn workspace_hooks(store: &Store) -> Vec<(String, Hook)> {
    load(store).into_iter().filter(|p| p.enabled && !p.built_in).flat_map(|p| p.manifest.hooks.into_iter().map(move |h| (p.manifest.id.clone(), h))).collect()
}

/// A shell running one command line: `sh -c <line>` on Unix; on Windows
/// `cmd /S /C "<line>"`, the line handed to cmd as written (Rust's
/// argument quoting isn't cmd's and would break quoted paths; with `/S`
/// cmd strips just the outer quotes).
pub fn shell_command(line: &str) -> std::process::Command {
    #[cfg(windows)]
    let cmd = {
        use std::os::windows::process::CommandExt;
        let mut cmd = crate::process::command("cmd");
        cmd.raw_arg(format!("/S /C \"{line}\""));
        cmd
    };
    #[cfg(not(windows))]
    let cmd = {
        let mut cmd = crate::process::command("sh");
        cmd.args(["-c", line]);
        cmd
    };
    cmd
}

/// An argv command started without a shell, in `cwd` (the program found
/// as [`program_for_cwd`] says).
pub fn argv_command(argv: &[String], cwd: &Path) -> Option<std::process::Command> {
    let (program, args) = argv.split_first()?;
    let mut cmd = crate::process::command(&program_for_cwd(program, cwd));
    cmd.args(args).current_dir(cwd);
    Some(cmd)
}

/// Where a plugin's program is: a relative path with a separator is in
/// `cwd` (on Windows also a bare name of a file in `cwd`, as Windows itself
/// would run it); anything else is left for the PATH lookup (PATHEXT shims
/// such as `npm.cmd` included, [`crate::process::command`]).
pub fn program_for_cwd(program: &str, cwd: &Path) -> String {
    let path = Path::new(program);
    if !path.is_relative() {
        return program.to_owned();
    }
    let separated = program.contains('/') || (cfg!(windows) && program.contains('\\'));
    let local = separated || (cfg!(windows) && cwd.join(path).is_file());
    if !local {
        return program.to_owned();
    }
    let inside = path.strip_prefix(".").unwrap_or(path);
    cwd.join(inside).to_string_lossy().into_owned()
}

impl HookCommand {
    /// Program and arguments for a terminal pane: an argv as it is (its
    /// program found by [`program_for_cwd`]), a command line through the
    /// shell (`cmd /C`, `sh -c`).
    pub fn program_args(&self, cwd: &Path) -> Option<(String, Vec<String>)> {
        if !self.is_valid() {
            return None;
        }
        match self {
            HookCommand::Argv(argv) => Some((program_for_cwd(&argv[0], cwd), argv[1..].to_vec())),
            HookCommand::Shell(line) => {
                let (shell, flag) = if cfg!(windows) { ("cmd", "/C") } else { ("sh", "-c") };
                Some((shell.to_owned(), vec![flag.to_owned(), line.clone()]))
            }
        }
    }
}

/// The `cosmo` CLI for `COSMO_BIN_PATH`: in `COSMO_CLI_DIR`, else beside
/// this program, else whatever `cosmo` PATH finds.
pub fn cosmo_bin_path() -> PathBuf {
    let file = if cfg!(windows) { "cosmo.exe" } else { "cosmo" };
    let from_env = std::env::var_os("COSMO_CLI_DIR").filter(|d| !d.is_empty()).map(PathBuf::from);
    let beside = || std::env::current_exe().ok().and_then(|exe| exe.parent().map(Path::to_path_buf));
    from_env.or_else(beside).map(|dir| dir.join(file)).filter(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("cosmo"))
}

/// One plugin command to run: an event hook, a startup command, an action.
#[derive(Clone, Debug)]
pub(crate) struct HookRun {
    pub plugin: String,
    pub plugin_root: PathBuf,
    pub cwd: PathBuf,
    pub command: HookCommand,
    /// An installed plugin's config and state folders.
    pub dirs: Option<(PathBuf, PathBuf)>,
    pub log: PathBuf,
}

/// The hooks of a workspace's enabled plugins for `event` (they run in
/// the workspace and log to `.cosmo/runs/hooks.log`).
fn workspace_runs(store: &Store, root: &Path, event: Event) -> Vec<HookRun> {
    let log = store.runs_dir().join("hooks.log");
    let mut runs = Vec::new();
    for p in load(store).into_iter().filter(|p| p.enabled && !p.built_in) {
        let m = &p.manifest;
        for h in m.hooks.iter().filter(|h| h.event.is(event) && platform_supported(&h.platforms, &m.platforms)) {
            runs.push(HookRun { plugin: m.id.clone(), plugin_root: p.dir.clone(), cwd: root.to_path_buf(), command: h.command.clone(), dirs: None, log: log.clone() });
        }
    }
    runs
}

/// Run every enabled hook for `event`: the workspace plugins' and the
/// installed plugins' ([`crate::user_plugins::Home::hook_runs`]), one after
/// another on a thread of their own. Never in a workspace the user hasn't
/// trusted. Everything that reads the disk (manifests, the trust list)
/// happens on that thread, so the window's tick never waits for it; with
/// no hook for the event nothing more is read.
pub fn fire(store: &Store, root: &Path, event: Event, vars: &[(&str, &str)]) {
    let (store, root) = (store.clone(), root.to_path_buf());
    let vars: Vec<(String, String)> = vars.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
    let home = crate::user_plugins::Home::user();
    std::thread::spawn(move || {
        let runs: Vec<HookRun> = workspace_runs(&store, &root, event).into_iter().chain(home.hook_runs(event)).collect();
        if runs.is_empty() || !crate::config::workspace_trust::is_trusted(&root) {
            return;
        }
        for run in runs {
            let line = run_hook(&run, event, &root, &vars);
            append_log(&run.log, &line);
        }
    });
}

/// The context of an event: its workspace, and the terminal (a shell or an
/// agent session) it is about.
fn event_context(event: Event, workspace: &Path, vars: &[(String, String)]) -> crate::plugin_runtime::Context {
    let var = |k: &str| vars.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).filter(|v| !v.is_empty());
    let mut c = crate::plugin_runtime::Context::for_workspace(workspace).source("event");
    if let Some(id) = var("pane_id").or_else(|| var("run_id")) {
        c = c.at_terminal(crate::plugin_runtime::TerminalInfo { id, cwd: var("cwd"), agent: var("agent"), status: var("agent_status") });
    }
    if let Some(path) = var("worktree_path") {
        c = c.inside(Path::new(&path), Some(crate::plugin_runtime::Worktree::of(workspace, Path::new(&path), var("branch"))));
    }
    c.request_id = Some(event.name().into());
    c
}

/// Run one event hook and wait for it; returns its log line. Besides
/// [`plugin_env`]: `COSMO_EVENT` and `COSMO_PLUGIN_EVENT` (the event's
/// name), `COSMO_<NAME>` per event variable, `COSMO_WORKSPACE`, and
/// `COSMO_PLUGIN_EVENT_JSON`: `{"event", "data": {workspace, variables}}`
/// with the variables repeated at the top level.
pub(crate) fn run_hook(run: &HookRun, event: Event, workspace: &Path, vars: &[(String, String)]) -> String {
    let workspace_text = workspace.to_string_lossy().into_owned();
    let mut data = serde_json::Map::new();
    data.insert("workspace".to_owned(), workspace_text.clone().into());
    data.extend(vars.iter().map(|(k, v)| (k.clone(), serde_json::Value::from(v.clone()))));
    let mut envelope = data.clone();
    envelope.insert("event".to_owned(), event.name().into());
    envelope.insert("data".to_owned(), serde_json::Value::Object(data));

    let mut env = plugin_env(run, &event_context(event, workspace, vars));
    env.push(("COSMO_EVENT".to_owned(), event.name().to_owned()));
    env.extend(vars.iter().map(|(k, v)| (format!("COSMO_{}", k.to_uppercase()), v.clone())));
    env.push(("COSMO_WORKSPACE".to_owned(), workspace_text));
    env.push(("COSMO_PLUGIN_EVENT".to_owned(), event.name().to_owned()));
    env.push(("COSMO_PLUGIN_EVENT_JSON".to_owned(), serde_json::Value::Object(envelope).to_string()));
    run_logged(run, event.name(), &env)
}

/// What every plugin command finds in its environment: `COSMO_ENV=1`,
/// `COSMO_BIN_PATH`, `COSMO_PLUGIN_ID`, `COSMO_PLUGIN_ROOT`,
/// `COSMO_PLUGIN_CONTEXT_JSON`; an installed plugin's
/// `COSMO_PLUGIN_CONFIG_DIR` and `COSMO_PLUGIN_STATE_DIR` (made if
/// missing); and from the context, when set, `COSMO_WORKSPACE_ID`,
/// `COSMO_PANE_ID`, `COSMO_PLUGIN_CLICKED_URL`, `COSMO_PLUGIN_LINK_HANDLER_ID`.
pub(crate) fn plugin_env(run: &HookRun, context: &crate::plugin_runtime::Context) -> Vec<(String, String)> {
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut env = vec![
        ("COSMO_ENV".to_owned(), "1".to_owned()),
        ("COSMO_BIN_PATH".to_owned(), text(&cosmo_bin_path())),
        ("COSMO_PLUGIN_ID".to_owned(), run.plugin.clone()),
        ("COSMO_PLUGIN_ROOT".to_owned(), text(&run.plugin_root)),
        ("COSMO_PLUGIN_CONTEXT_JSON".to_owned(), context.to_json()),
    ];
    if let Some((config, state)) = &run.dirs {
        for (name, dir) in [("COSMO_PLUGIN_CONFIG_DIR", config), ("COSMO_PLUGIN_STATE_DIR", state)] {
            let _ = fs::create_dir_all(dir);
            env.push((name.to_owned(), text(dir)));
        }
    }
    let optional = [
        ("COSMO_WORKSPACE_ID", context.workspace_id().map(str::to_string)),
        ("COSMO_PANE_ID", context.terminal_id().map(str::to_string)),
        ("COSMO_PLUGIN_CLICKED_URL", context.link.as_ref().map(|l| l.url.clone())),
        ("COSMO_PLUGIN_LINK_HANDLER_ID", context.link.as_ref().map(|l| l.handler.clone())),
    ];
    env.extend(optional.into_iter().filter_map(|(name, value)| Some((name.to_owned(), value?))));
    env
}

/// At most this many plugin commands run at once.
pub const MAX_IN_FLIGHT: usize = 32;

/// How long an event hook, startup command or action may run before it
/// (and everything it started in its process group) is killed: a hung one
/// would otherwise hold one of the [`MAX_IN_FLIGHT`] places for good.
pub const HOOK_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);

/// Of each output stream a plugin command writes, this much (its end) is kept.
pub(crate) const OUTPUT_KEPT: usize = 256 * 1024;

/// How a plugin command run with a time limit ended ([`run_bounded`]).
pub(crate) struct Bounded {
    /// `None` when it was killed at the time limit.
    pub status: Option<std::process::ExitStatus>,
    /// The last [`OUTPUT_KEPT`] bytes of each stream.
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl Bounded {
    /// `exit N`, `killed` (by a signal) or `timed out after N s`.
    pub fn status_text(&self, limit: std::time::Duration) -> String {
        match self.status {
            Some(s) => s.code().map_or_else(|| "killed".to_owned(), |code| format!("exit {code}")),
            None => format!("timed out after {} s", limit.as_secs()),
        }
    }

    pub fn success(&self) -> bool {
        self.status.is_some_and(|s| s.success())
    }
}

/// Run `cmd` (made by [`crate::process::command`], so on Unix it leads its
/// own process group) with stdout and stderr captured, at most `limit`.
/// At the limit the whole process group is killed (Windows: the process
/// tree, with `taskkill /T`). A command that ends in time is not touched
/// further: what it started in the background (an editor an action opens)
/// keeps running, and its pipes are not waited for beyond a moment.
pub(crate) fn run_bounded(mut cmd: std::process::Command, limit: std::time::Duration) -> std::io::Result<Bounded> {
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let out = keep_tail(child.stdout.take());
    let err = keep_tail(child.stderr.take());
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait()? {
            Some(s) => break Some(s),
            None if Instant::now() >= deadline => break None,
            None => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    if status.is_none() {
        kill_tree(&mut child);
        let _ = child.wait();
    }
    let grace = Duration::from_secs(2);
    Ok(Bounded { status, stdout: out.recv_timeout(grace).unwrap_or_default(), stderr: err.recv_timeout(grace).unwrap_or_default() })
}

/// Read a pipe to its end on a thread of its own, keeping its last
/// [`OUTPUT_KEPT`] bytes; they arrive on the channel when it closes.
fn keep_tail(pipe: Option<impl std::io::Read + Send + 'static>) -> std::sync::mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        if let Some(mut pipe) = pipe {
            let mut buf = [0u8; 8192];
            loop {
                match pipe.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        kept.extend_from_slice(&buf[..n]);
                        if kept.len() > 2 * OUTPUT_KEPT {
                            kept.drain(..kept.len() - OUTPUT_KEPT);
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
        }
        if kept.len() > OUTPUT_KEPT {
            kept.drain(..kept.len() - OUTPUT_KEPT);
        }
        let _ = tx.send(kept);
    });
    rx
}

/// Kill a command that ran past its limit, with what it started.
fn kill_tree(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        // The child leads its own group (`process::command`) and is not
        // reaped yet, so the group id is still its own.
        if let Ok(pgid) = i32::try_from(child.id()) {
            // SAFETY: plain syscall on a process group id we own.
            unsafe {
                libc::killpg(pgid, libc::SIGKILL);
            }
        }
    }
    #[cfg(windows)]
    {
        // The process is not waited for yet, so its id still names it.
        let _ = crate::process::command("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).stdin(std::process::Stdio::null()).output();
    }
    let _ = child.kill();
}
static RUNNING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A place among the commands running at once, given back when dropped.
struct RunSlot;

impl RunSlot {
    fn take() -> Option<RunSlot> {
        use std::sync::atomic::Ordering;
        RUNNING.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| (n < MAX_IN_FLIGHT).then_some(n + 1)).ok().map(|_| RunSlot)
    }
}

impl Drop for RunSlot {
    fn drop(&mut self) {
        RUNNING.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Run `run`'s command with `env` and wait for it. Returns the log line
/// `<unix secs> [<label>] <plugin>: <command> → <result>`, the result being
/// `exit N: <stdout>` (with ` | stderr: …` when there is any), `killed`, or
/// `error: …`.
pub(crate) fn run_logged(run: &HookRun, label: &str, env: &[(String, String)]) -> String {
    let head = format!("{} [{label}] {}: {}", unix_secs(), run.plugin, run.command.display());
    let outcome = (|| -> std::result::Result<String, String> {
        let mut cmd = run.command.command(&run.cwd).ok_or("empty command")?;
        let _slot = RunSlot::take().ok_or_else(|| format!("too many plugin commands running at once (at most {MAX_IN_FLIGHT})"))?;
        cmd.stdin(std::process::Stdio::null()).envs(env.iter().map(|(k, v)| (k, v)));
        let out = run_bounded(cmd, HOOK_LIMIT).map_err(|e| e.to_string())?;
        let status = out.status_text(HOOK_LIMIT);
        let stderr = cap_output(&out.stderr);
        let stderr = if stderr.is_empty() { stderr } else { format!(" | stderr: {stderr}") };
        Ok(format!("{status}: {}{stderr}", cap_output(&out.stdout)))
    })();
    match outcome {
        Ok(result) => format!("{head} → {result}\n"),
        Err(e) => format!("{head} → error: {e}\n"),
    }
}

/// Command output for a log line: trimmed, cut after 2000 characters.
pub(crate) fn cap_output(bytes: &[u8]) -> String {
    const LIMIT: usize = 2000;
    let text = String::from_utf8_lossy(bytes);
    let text = text.trim();
    match text.char_indices().nth(LIMIT) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_owned(),
    }
}

pub fn unix_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Append a line to a plugin log. A log past 512 KiB is cut to its last
/// 256 KiB first, from a line start.
pub fn append_log(log: &Path, line: &str) {
    const LIMIT: u64 = 512 * 1024;
    const KEEP: usize = 256 * 1024;
    if let Some(dir) = log.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if fs::metadata(log).is_ok_and(|m| m.len() > LIMIT)
        && let Ok(old) = fs::read(log)
    {
        let tail = &old[old.len().saturating_sub(KEEP)..];
        let from = tail.iter().position(|b| *b == b'\n').map_or(0, |i| i + 1);
        let _ = fs::write(log, &tail[from..]);
    }
    use std::io::Write;
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(log) {
        let _ = file.write_all(line.as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_skills_have_unique_names() {
        let dir = std::env::temp_dir().join(format!("cosmo-plugins-{}", crate::model::new_id("t")));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        // A plugin that ships a skill with a built-in's name, far from it in order.
        let skill_dir = store.plugins_dir().join("extra").join("skills").join("cosmo-protocol");
        crate::store::write_json(&store.plugins_dir().join("extra").join("plugin.json"), &PluginManifest { id: "extra".into(), ..Default::default() }).unwrap();
        crate::store::write_atomic(&skill_dir.join("SKILL.md"), b"---\nname: cosmo-protocol\ndescription: copy\n---\nx").unwrap();
        let all = active_skills(&store);
        let n = all.iter().filter(|s| s.name == "cosmo-protocol").count();
        assert_eq!(n, 1);
        assert_eq!(all.iter().find(|s| s.name == "cosmo-protocol").unwrap().source, SkillSource::BuiltIn);
        let _ = fs::remove_dir_all(dir);
    }

    /// A repository's own plugin is off until turned on, and its hooks run
    /// only once the workspace is trusted.
    #[test]
    fn workspace_plugins_are_off_and_hooks_need_trust() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-plugin-trust"));
        let store = Store::new(&root);
        store.ensure().unwrap();
        let hook = Hook { event: Event::TaskDone.into(), command: "echo ran".into(), platforms: None };
        let manifest = PluginManifest { id: "repo".into(), hooks: vec![hook], ..Default::default() };
        crate::store::write_json(&store.plugins_dir().join("repo").join("plugin.json"), &manifest).unwrap();
        assert!(!load(&store).iter().find(|p| p.manifest.id == "repo").unwrap().enabled, "off by default");
        assert!(workspace_hooks(&store).is_empty());
        // The repository turns it on in its own plugins.json: still no run
        // until the user trusts the workspace.
        set_enabled(&store, "repo", true).unwrap();
        assert_eq!(workspace_hooks(&store).len(), 1);
        let log = store.runs_dir().join("hooks.log");
        fire(&store, &root, Event::TaskDone, &[]);
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!log.exists(), "an untrusted workspace's hook ran");
        crate::config::workspace_trust::set_trusted(&root, true).unwrap();
        fire(&store, &root, Event::TaskDone, &[]);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !fs::read_to_string(&log).is_ok_and(|t| t.contains("ran")) {
            assert!(std::time::Instant::now() < deadline, "the trusted hook did not run");
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        crate::config::workspace_trust::set_trusted(&root, false).unwrap();
        // A plugin the user scaffolds is on.
        let id = scaffold(&store, "Mine").unwrap();
        assert!(load(&store).iter().find(|p| p.manifest.id == id).unwrap().enabled);
        let _ = fs::remove_dir_all(root);
    }

    /// TOML form (`[[events]] on = …`, argv commands, platforms)
    /// and Cosmo's JSON form (string commands) read into one manifest.
    #[test]
    fn toml_and_json_manifests_read_alike() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-plugin-manifest"));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(MANIFEST_TOML),
            "id = \"ex.notify\"\nname = \"Notify\"\nversion = \"0.1.0\"\nmin_cosmo_version = \"0.1.0\"\nplatforms = [\"linux\", \"macos\", \"windows\"]\nskills = [\"a\"]\n\n[[events]]\non = \"task_done\"\ncommand = [\"node\", \"notify.js\"]\nplatforms = [\"linux\"]\n",
        )
        .unwrap();
        let toml = read_manifest(&manifest_file(&dir).unwrap()).unwrap();
        assert_eq!(toml.hooks[0].event, HookEvent::Known(Event::TaskDone));
        assert_eq!(toml.hooks[0].command, HookCommand::Argv(vec!["node".into(), "notify.js".into()]));
        assert_eq!(toml.platforms.as_ref().unwrap().len(), 3);
        assert!(check_manifest(&toml).unwrap().is_empty());
        assert_eq!(hook_lines(&toml)[0].supported, cfg!(target_os = "linux"));
        fs::remove_file(dir.join(MANIFEST_TOML)).unwrap();
        fs::write(dir.join(MANIFEST_JSON), r#"{"id":"ex.old","name":"Old","version":"1","hooks":[{"event":"run_failed","command":"echo x"}]}"#).unwrap();
        let json = read_manifest(&manifest_file(&dir).unwrap()).unwrap();
        assert_eq!(json.hooks[0].command, HookCommand::Shell("echo x".into()));
        assert_eq!(check_manifest(&json).unwrap().len(), 2, "undeclared platforms and min version warn");
        // Invalid: empty argv string, empty platforms, bad id.
        let mut bad = toml.clone();
        bad.hooks[0].command = HookCommand::Argv(vec!["node".into(), String::new()]);
        assert!(check_manifest(&bad).is_err());
        let mut bad = toml.clone();
        bad.platforms = Some(vec![]);
        assert!(check_manifest(&bad).is_err());
        let mut bad = toml;
        bad.id = "has space".into();
        assert!(check_manifest(&bad).is_err());
        let _ = fs::remove_dir_all(dir);
    }

    /// Full manifest: build, startup, actions, events (an unknown one
    /// warns), panes and link handlers.
    #[test]
    fn full_manifest_sections_read_and_check() {
        let text = r#"
id = "example.layout"
name = "Layout"
version = "0.1.0"
min_cosmo_version = "0.1.0"
platforms = ["linux", "macos", "windows"]

[[build]]
command = ["npm", "ci"]

[[build]]
command = ["npm", "run", "build"]
platforms = ["linux", "macos"]

[[startup]]
command = ["node", "dist/restore.js"]

[[actions]]
id = "apply"
title = "Apply layout"
contexts = ["workspace", "agent"]
command = ["node", "dist/apply.js"]

[[events]]
on = "worktree.created"
command = ["cosmo", "worktree", "list"]

[[events]]
on = "tab.renamed"
command = ["true"]

[[panes]]
id = "board"
title = "Project board"
command = ["board"]

[[panes]]
id = "picker"
title = "Picker"
placement = "popup"
width = "80%"
height = 20
command = ["sh", "picker.sh"]

[[link_handlers]]
id = "github-issue"
title = "Open GitHub issue"
pattern = "^https://github\\.com/[^/]+/[^/]+/(issues|pull)/[0-9]+$"
action = "apply"
"#;
        let m: PluginManifest = toml::from_str(text).unwrap();
        assert_eq!(m.build.len(), 2);
        assert_eq!(m.build[1].platforms.as_deref(), Some(&[Platform::Linux, Platform::Macos][..]));
        assert_eq!(m.startup[0].command, HookCommand::Argv(vec!["node".into(), "dist/restore.js".into()]));
        assert_eq!(m.actions[0].contexts, [ActionContext::Workspace, ActionContext::Agent]);
        assert_eq!(m.hooks[0].event, HookEvent::Known(Event::WorktreeCreated));
        assert_eq!(m.hooks[1].event, HookEvent::Unknown("tab.renamed".into()));
        assert_eq!(m.panes[0].placement, PanePlacement::Overlay, "overlay is the default");
        assert_eq!(m.panes[1].width, Some(PopupSize::Text("80%".into())));
        assert_eq!(m.panes[1].height, Some(PopupSize::Cells(20)));
        assert_eq!(m.link_handlers[0].action, "apply");
        let warnings = check_manifest(&m).unwrap();
        assert_eq!(warnings, ["event `tab.renamed` is not one Cosmo fires"]);
        // The preview lists every command in the order.
        let kinds: Vec<PreviewKind> = preview_lines(&m).iter().map(|l| l.kind).collect();
        use PreviewKind as K;
        assert_eq!(kinds, [K::Build, K::Build, K::Startup, K::Action, K::Event, K::Event, K::Pane, K::Pane, K::LinkHandler]);
        assert_eq!(preview_lines(&m)[1].supported, !cfg!(windows));
        // The same manifest as JSON (plugin.json) reads the same.
        let json = serde_json::to_string(&m).unwrap();
        assert_eq!(serde_json::from_str::<PluginManifest>(&json).unwrap(), m);
        // A plain plugin.json still writes no new sections.
        let plain = serde_json::to_value(PluginManifest { id: "x".into(), ..Default::default() }).unwrap();
        assert!(plain.get("actions").is_none() && plain.get("build").is_none());

        // Checks.
        let refuse = |f: &dyn Fn(&mut PluginManifest), why: &str| {
            let mut bad = m.clone();
            f(&mut bad);
            let err = check_manifest(&bad).unwrap_err().to_string();
            assert!(err.contains(why), "{why}: {err}");
        };
        refuse(&|b| b.actions[0].id = "has.dot".into(), "action id `has.dot` is not valid");
        refuse(&|b| b.actions.push(b.actions[0].clone()), "two actions share the id");
        refuse(&|b| b.actions[0].title = " ".into(), "has no title");
        refuse(&|b| b.panes[1].id = "board".into(), "two panes share the id");
        refuse(&|b| b.panes[0].width = Some(PopupSize::Cells(3)), "apply to popup panes only");
        refuse(&|b| b.panes[1].width = Some(PopupSize::Text("wide".into())), "percentage");
        refuse(&|b| b.link_handlers[0].action = "missing".into(), "runs `missing`, which the plugin doesn't define");
        refuse(&|b| b.link_handlers[0].pattern = "(".into(), "not a valid regular expression");
        refuse(&|b| b.build[0].command = HookCommand::Argv(vec![]), "build step 1 has an empty command");
        refuse(&|b| b.startup[0].platforms = Some(vec![]), "empty `platforms` list");
    }

    #[test]
    fn min_version_newer_than_this_build_is_refused() {
        assert!(check_min_version(Some(COSMO_VERSION)).is_ok());
        assert!(check_min_version(Some("0.0.1")).is_ok());
        let err = check_min_version(Some("999.0.0")).unwrap_err().to_string();
        assert!(err.contains("requires Cosmo 999.0.0"), "{err}");
        assert!(check_min_version(Some("not a version")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_hung_command_is_killed_at_its_limit_with_what_it_started() {
        use std::time::{Duration, Instant};
        // The child of the shell holds the pipes too: only killing the
        // group lets the reads end.
        let mut cmd = crate::process::command("sh");
        cmd.args(["-c", "echo started; sleep 30 & sleep 30"]);
        let t = Instant::now();
        let out = run_bounded(cmd, Duration::from_millis(300)).unwrap();
        assert!(t.elapsed() < Duration::from_secs(10), "{:?}", t.elapsed());
        assert!(out.status.is_none() && !out.success());
        assert_eq!(out.status_text(Duration::from_secs(60)), "timed out after 60 s");

        let mut cmd = crate::process::command("sh");
        cmd.args(["-c", "head -c 600000 /dev/zero | tr '\\0' x; echo; echo oops >&2; exit 3"]);
        let out = run_bounded(cmd, Duration::from_secs(30)).unwrap();
        assert_eq!(out.status_text(Duration::from_secs(60)), "exit 3");
        assert_eq!(out.stdout.len(), OUTPUT_KEPT, "only the end is kept");
        assert_eq!(out.stderr, b"oops\n");
    }
}
