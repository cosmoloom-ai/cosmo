//! Per-user settings, outside any workspace: `<config dir>/cosmo/config.json`.
//! API keys never go in this file; they live in the OS keychain.

use crate::crew::Seat;
use crate::providers::models::ListedModels;
use crate::providers::{AgentKind, AuthMode, Effort, Permission};
use crate::store::{read_json, replace_json};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThemePref {
    Light,
    #[default]
    Dark,
    System,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct ProviderSettings {
    pub kind: AgentKind,
    pub auth: AuthMode,
    /// Executable name or full path of the agent CLI.
    pub command: String,
    /// Extra arguments appended to every run.
    pub extra_args: Vec<String>,
    /// Models the user added by hand; pickers offer them after the CLI's
    /// listing (or the catalogue's models). See [`ProviderSettings::model_choices`].
    pub extra_models: Vec<String>,
    /// The full model list older versions saved (catalogue defaults
    /// included). Read once by [`AppConfig::migrate`], never written.
    #[serde(rename = "models", skip_serializing)]
    pub(crate) legacy_models: Vec<String>,
    /// What the agent's CLI listed last ([`crate::providers::models`]).
    pub listed: Option<ListedModels>,
    /// Used when a run does not pick its own model / effort / permission.
    pub default_model: String,
    /// Override the local Ollama port for this provider.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ollama_port: Option<std::num::NonZeroU16>,
    #[serde(skip)]
    pub(crate) local_tags: Vec<String>,
    /// (An effort or permission from a newer Cosmo reads as the default,
    /// not as a settings file this build cannot open.)
    #[serde(deserialize_with = "crate::store::or_default")]
    pub default_effort: Effort,
    #[serde(deserialize_with = "crate::store::or_default")]
    pub default_permission: Permission,
    /// Environment for every launch of this agent (`KEY` → `VALUE`), on top
    /// of Cosmo's own (per-agent launch defaults).
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub env: std::collections::BTreeMap<String, String>,
    /// Hidden from launch menus although installed ("Installed
    /// agents" switch).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub disabled: bool,
}

impl Default for ProviderSettings {
    fn default() -> Self {
        AgentKind::CLAUDE_CODE.default_settings()
    }
}

/// Why a one-shot job cannot run on the default agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OneShotGap {
    /// The user never picked a default agent.
    NotChosen,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    pub theme: ThemePref,
    pub locale: String,
    // Older files also have `trusted` (the removed workspace-trust list);
    // serde ignores it.
    pub recent: Vec<PathBuf>,
    pub providers: Vec<ProviderSettings>,
    /// Agent used whenever nothing else is chosen: single-agent tasks,
    /// worktree runs, the design flow, diagrams and UI screens.
    #[serde(alias = "planner")]
    pub default_agent: AgentKind,
    /// Whether the user picked the default agent (Settings, the agent
    /// picker, a launch, or the design flow's question). Until then the
    /// one-shot jobs ask instead of taking `default_agent`'s initial value.
    pub default_agent_chosen: bool,
    /// Default for new tasks: run in a git worktree instead of the main checkout.
    pub worktree_by_default: bool,
    /// Where new worktrees go: `<dir>/<repo>-<hash>/<branch>`. `None` =
    /// `~/.cosmo/worktrees` (outside every repository).
    pub worktree_dir: Option<PathBuf>,
    /// How long Cosmo holds an agent's permission request (Claude Code's
    /// PermissionRequest hook) for an answer from the chat or Inbox before
    /// the agent shows its own prompt in the terminal. 0 = never hold.
    pub permission_hold_secs: u32,
    /// Mark the folder an agent runs in as trusted in that agent's own
    /// settings before it starts (see [`crate::trust`]), so its
    /// first-launch trust menu cannot take a message as its answer. Only in
    /// workspaces the user trusted ([`workspace_trust`]); elsewhere the agent
    /// asks by itself ("Let agents ask").
    pub trust_workspaces: bool,
    /// "Let coordinators approve worker permission prompts": a
    /// worker's prompt also goes to the session that started it, which may
    /// answer it ([`crate::coordinator`]). Off by default.
    pub coordinators_approve: bool,
    /// Minutes a finished agent that is not on screen stays idle before
    /// Cosmo stops it; opening it resumes its conversation (agent
    /// hibernation). 0 = never.
    pub hibernate_after_mins: u32,
    /// Send a continuation when a usage limit an agent stopped on resets
    /// (auto-continue, on by default).
    pub auto_continue_after_limit: bool,
    /// Agents and terminals run in the background core and keep running
    /// when the window closes (on by default). Off: they run in the app and
    /// end with it.
    pub keep_running_in_background: bool,
    /// Agents that were running when Cosmo (or the computer) stopped resume
    /// their own conversations on the next start (on by default).
    pub resume_agents_on_restore: bool,
    /// Terminals that start again after a restart show the screen and
    /// history they had (off by default, as output can hold secrets).
    pub terminal_history: bool,
    /// Hand Cosmo's own MCP server (`cosmo mcp serve`, [`crate::mcp::server`])
    /// to every agent session, so agents can use the app and the
    /// workspace's files as tools (Settings → MCP servers; on by default).
    pub cosmo_mcp_server: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: ThemePref::Dark,
            // Language: System by default (`i18n::resolve`).
            locale: crate::i18n::SYSTEM.into(),
            recent: vec![],
            providers: AgentKind::all().map(|k| k.default_settings()).collect(),
            default_agent: AgentKind::CLAUDE_CODE,
            default_agent_chosen: false,
            worktree_by_default: true,
            worktree_dir: None,
            permission_hold_secs: 90,
            trust_workspaces: true,
            coordinators_approve: false,
            hibernate_after_mins: 30,
            auto_continue_after_limit: true,
            keep_running_in_background: true,
            resume_agents_on_restore: true,
            terminal_history: false,
            cosmo_mcp_server: true,
        }
    }
}

impl AppConfig {
    /// `<config dir>/cosmo`, or `COSMO_CONFIG_DIR` when set (test runs start
    /// empty and never see the user's settings).
    pub fn dir() -> PathBuf {
        if let Some(dir) = std::env::var_os("COSMO_CONFIG_DIR").filter(|v| !v.is_empty()) {
            return PathBuf::from(dir);
        }
        // Unit tests never touch the user's settings or log.
        if cfg!(test) {
            return std::env::temp_dir().join(format!("cosmo-test-config-{}", std::process::id()));
        }
        dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("cosmo")
    }

    /// The folder new worktrees go in (see [`crate::worktrees`]).
    pub fn worktree_base(&self) -> PathBuf {
        self.worktree_dir.clone().unwrap_or_else(crate::worktrees::default_base)
    }

    fn file() -> PathBuf {
        Self::dir().join("config.json")
    }

    pub fn load() -> Self {
        let (mut cfg, warnings): (AppConfig, _) = lenient(&Self::file());
        note_warnings(warnings);
        cfg.migrate();
        cfg
    }

    /// Bring settings written by older versions up to date.
    fn migrate(&mut self) {
        for p in self.providers.iter_mut().filter(|p| p.kind == AgentKind::OLLAMA) {
            p.command = "ollama".into();
        }
        // Older versions ran Antigravity through the Gemini CLI. Gemini is its
        // own agent now and Antigravity is Google's `agy`.
        for p in self.providers.iter_mut().filter(|p| p.kind == AgentKind::ANTIGRAVITY) {
            if p.command == "gemini" {
                let fresh = AgentKind::ANTIGRAVITY.default_settings();
                p.command = fresh.command;
                p.legacy_models.clear();
                p.default_model = fresh.default_model;
            }
        }
        // Older versions saved the whole model list, catalogue defaults
        // included. Only what the user added stays; the rest now comes from
        // the CLI's listing or the current catalogue.
        for p in self.providers.iter_mut() {
            for m in std::mem::take(&mut p.legacy_models) {
                if !OLD_CATALOGUE_MODELS.contains(&m.as_str()) && !p.extra_models.contains(&m) {
                    p.extra_models.push(m);
                }
            }
        }
        // Make sure every known agent has settings, even after upgrades.
        for kind in AgentKind::all() {
            if !self.providers.iter().any(|p| p.kind == kind) {
                self.providers.push(kind.default_settings());
            }
        }
    }

    /// Write the settings, unless `config.json` exists but cannot be read
    /// (see [`replace_json`]): then nothing is written.
    pub fn save(&self) -> Result<()> {
        replace_json(&Self::file(), self)
    }

    pub fn provider(&self, kind: AgentKind) -> ProviderSettings {
        let mut settings = self.providers.iter().find(|p| p.kind == kind).cloned().unwrap_or_else(|| kind.default_settings());
        if matches!(kind.id(), "codex" | "aider")
            && let Some(local) = self.providers.iter().find(|p| p.kind == AgentKind::OLLAMA && !p.disabled)
        {
            settings.ollama_port = local.ollama_port;
            if let Some(listed) = &local.listed {
                settings.local_tags = listed.models.iter().map(|m| m.id.clone()).collect();
            }
        }
        settings
    }

    pub fn provider_mut(&mut self, kind: AgentKind) -> &mut ProviderSettings {
        if let Some(ix) = self.providers.iter().position(|p| p.kind == kind) {
            &mut self.providers[ix]
        } else {
            self.providers.push(kind.default_settings());
            self.providers.last_mut().expect("just pushed")
        }
    }

    /// The default seat: default agent with its default model, effort, permission.
    pub fn default_seat(&self, role: &str) -> Seat {
        let p = self.provider(self.default_agent);
        Seat {
            role: role.into(),
            agent: self.default_agent,
            model: p.default_model,
            effort: p.default_effort,
            permission: p.default_permission,
            instructions: String::new(),
        }
    }

    /// Fill unset choices of a seat ("default" model, default effort,
    /// inherited permission at top level) from its agent's defaults.
    pub fn resolve(&self, seat: &Seat) -> Seat {
        let p = self.provider(seat.agent);
        let mut s = seat.clone();
        if s.model.trim().is_empty() || s.model == "default" {
            s.model = p.default_model;
        }
        if s.effort == Effort::Default {
            s.effort = p.default_effort;
        }
        if s.permission == Permission::Inherit {
            s.permission = p.default_permission;
        }
        s
    }

    /// Model for one-shot jobs (requirements, tasks, diagrams, screens).
    pub fn default_model(&self) -> String {
        self.provider(self.default_agent).default_model
    }

    /// Settings for one-shot jobs (requirements, tasks, diagrams, screens,
    /// commit messages): always the default agent, never another one in its
    /// place. Every agent answers: headless, through its API key, or in a
    /// session ([`crate::oneshot`]).
    pub fn oneshot_provider(&self) -> ProviderSettings {
        self.provider(self.default_agent)
    }

    /// Whether an agent answers through its API, with a key set (no CLI needed).
    pub fn answers_by_key(&self, kind: AgentKind) -> bool {
        self.provider(kind).auth == AuthMode::ApiKey && kind.spec().api.is_some() && secrets::get(kind).is_some()
    }

    /// [`AppConfig::oneshot`] with the reason as an error to show.
    pub fn oneshot_ready(&self) -> Result<ProviderSettings> {
        self.oneshot().map_err(|gap| match gap {
            OneShotGap::NotChosen => anyhow::anyhow!(crate::i18n::t("oneshot.not_chosen")),
        })
    }

    /// The default agent's settings for a one-shot job, or why there is
    /// none yet (the design flow then asks which agent to use).
    pub fn oneshot(&self) -> Result<ProviderSettings, OneShotGap> {
        if !self.default_agent_chosen {
            return Err(OneShotGap::NotChosen);
        }
        Ok(self.provider(self.default_agent))
    }

    /// Put `path` first in the recent folders. Returns whether the list changed.
    pub fn touch_recent(&mut self, path: &Path) -> bool {
        let before = self.recent.clone();
        self.recent.retain(|p| normalize(p) != normalize(path));
        self.recent.insert(0, path.to_path_buf());
        self.recent.truncate(8);
        self.recent != before
    }

    /// Save only the recent folders, leaving every other setting as it is
    /// on disk: switching workspaces never writes back settings another
    /// Cosmo changed meanwhile. A settings file not there yet is written whole.
    pub fn save_recent(&self) -> Result<()> {
        let file = Self::file();
        if !file.exists() {
            return self.save();
        }
        crate::store::set_json_fields(&file, &[("recent", serde_json::to_value(&self.recent)?)])
    }
}

/// Read a settings file forgivingly: a value that is
/// not valid falls back to its default and becomes a warning, instead of
/// the whole file being set aside (`read_json` does that for files that
/// are not JSON at all, which stay an error). Returns the settings and the
/// warnings.
pub fn lenient<T: serde::de::DeserializeOwned + Serialize + Default>(path: &Path) -> (T, Vec<String>) {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let raw = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return (read_json(path), vec![]),
    };
    let text = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let Ok(serde_json::Value::Object(file)) = serde_json::from_str::<serde_json::Value>(text) else {
        // Not JSON (or not an object): the strict reader keeps it aside and warns.
        let v: T = read_json(path);
        return (v, if text.trim().is_empty() { vec![] } else { vec![format!("{name} could not be read; defaults are used")] });
    };
    if let Ok(v) = serde_json::from_value::<T>(serde_json::Value::Object(file.clone())) {
        return (v, vec![]);
    }
    let mut merged = match serde_json::to_value(T::default()) {
        Ok(serde_json::Value::Object(m)) => m,
        _ => serde_json::Map::new(),
    };
    let mut warnings = vec![];
    for (k, v) in file {
        let before = merged.insert(k.clone(), v);
        if serde_json::from_value::<T>(serde_json::Value::Object(merged.clone())).is_err() {
            match before {
                Some(b) => merged.insert(k.clone(), b),
                None => merged.remove(&k),
            };
            warnings.push(format!("{name}: `{k}` has an invalid value; the default is used"));
        }
    }
    (serde_json::from_value(serde_json::Value::Object(merged)).unwrap_or_default(), warnings)
}

fn warnings_slot() -> &'static std::sync::Mutex<Vec<String>> {
    static W: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    &W
}

/// Keep warnings for the app to show once (startup warning).
pub fn note_warnings(list: Vec<String>) {
    if list.is_empty() {
        return;
    }
    for w in &list {
        crate::store::log_warn(w);
    }
    if let Ok(mut w) = warnings_slot().lock() {
        for x in list {
            if !w.contains(&x) {
                w.push(x);
            }
        }
    }
}

/// The warnings noted since the last call.
pub fn take_warnings() -> Vec<String> {
    warnings_slot().lock().map(|mut w| std::mem::take(&mut *w)).unwrap_or_default()
}

/// Every problem in the settings files (`cosmo config check`, reload).
pub fn check_files() -> Vec<String> {
    let dir = AppConfig::dir();
    let mut out = vec![];
    let (_, w): (AppConfig, _) = lenient(&dir.join("config.json"));
    out.extend(w);
    for name in ["app.json", "workspace-trust.json", "project-env.json", "live-runs.json"] {
        let path = dir.join(name);
        if let Ok(text) = std::fs::read_to_string(&path)
            && !text.trim().is_empty()
            && serde_json::from_str::<serde_json::Value>(text.strip_prefix('\u{feff}').unwrap_or(&text)).is_err()
        {
            out.push(format!("{name} is not valid JSON"));
        }
    }
    let known = |_: &str| true;
    out.extend(crate::keybindings::load(&known).diagnostics.into_iter().filter(|d| d.severity == crate::keybindings::Severity::Error).map(|d| d.message));
    out
}

/// The model lists older catalogues copied into every agent's settings.
const OLD_CATALOGUE_MODELS: &[&str] = &[
    "default",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-fable-5-2",
    "gpt-5-codex",
    "gpt-5",
    "gemini-2.5-pro",
    "gemini-2.5-flash",
];

fn normalize(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().replace('\\', "/").to_lowercase().trim_end_matches('/'))
}

/// Workspaces whose repository-supplied code the user trusted, kept in
/// Cosmo's own config folder (`workspace-trust.json`), never in the
/// repository. Modelled on the per-repository trust ("Always trust" for
/// repository scripts, "Trust project" for agent folder trust): until a
/// workspace is trusted, `.cosmo/worktree.json` setup and archive scripts do
/// not run ([`crate::git::worktree_config`]), workspace plugin hooks do not
/// fire ([`crate::plugins::fire`]) and agents' own folder trust is not
/// pre-answered ([`crate::trust::grant_within`]). Trust covers the
/// workspace's folder, its subfolders and its linked worktrees, and later
/// changes to its scripts.
pub mod workspace_trust {
    use super::AppConfig;
    use serde::{Deserialize, Serialize};
    use std::path::{Path, PathBuf};

    const FILE: &str = "workspace-trust.json";

    /// Unit tests share one trust file per process: the ones that change it
    /// take turns.
    #[cfg(test)]
    pub(crate) static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[derive(Default, Serialize, Deserialize)]
    #[serde(default)]
    struct TrustList {
        trusted: Vec<PathBuf>,
    }

    fn file() -> PathBuf {
        AppConfig::dir().join(FILE)
    }

    /// A comparable form: real path, `/` separators, no trailing `/`,
    /// lower case on Windows.
    pub fn key(path: &Path) -> String {
        let real = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        let s = real.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
        let s = s.trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    }

    /// What the trust file looked like when [`list`] last read it: its
    /// path, modification time and size.
    type Stamp = (PathBuf, Option<(std::time::SystemTime, u64)>);

    fn stamp() -> Stamp {
        let f = file();
        let meta = std::fs::metadata(&f).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
        (f, meta)
    }

    /// The last [`list`], kept while the file stays as it was: git may
    /// start only where trust allows ([`crate::git::may_run`]), so every
    /// start asks, and views ask while they draw.
    static LISTED: std::sync::Mutex<Option<(Stamp, Vec<String>)>> = std::sync::Mutex::new(None);

    /// Moves whenever this process changes trust ([`set_trusted`]).
    static CHANGES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    /// A number that moves when trust changes here (views showing git
    /// information refresh, or clear it, then).
    pub fn generation() -> u64 {
        CHANGES.load(std::sync::atomic::Ordering::Relaxed)
    }

    /// Every trusted workspace root, as [`key`]s.
    pub fn list() -> Vec<String> {
        let now = stamp();
        if let Ok(kept) = LISTED.lock()
            && let Some((then, v)) = kept.as_ref()
            && *then == now
        {
            return v.clone();
        }
        let l: TrustList = crate::store::read_json(&now.0);
        let v: Vec<String> = l.trusted.iter().map(|p| key(p)).collect();
        if let Ok(mut kept) = LISTED.lock() {
            *kept = Some((now, v.clone()));
        }
        v
    }

    /// Every trusted workspace root as it was trusted (for Settings).
    pub fn entries() -> Vec<PathBuf> {
        let l: TrustList = crate::store::read_json(&file());
        l.trusted
    }

    /// Is this workspace root trusted?
    pub fn is_trusted(root: &Path) -> bool {
        let k = key(root);
        list().contains(&k)
    }

    /// Does `folder` lie in a trusted workspace (its root or below)? `extra`
    /// are other places that stand for it (a linked worktree's main
    /// repository).
    pub fn covers(folder: &Path, extra: &[PathBuf]) -> bool {
        let trusted = list();
        if trusted.is_empty() {
            return false;
        }
        std::iter::once(folder).chain(extra.iter().map(PathBuf::as_path)).any(|p| {
            let k = key(p);
            trusted.iter().any(|t| k == *t || k.strip_prefix(t.as_str()).is_some_and(|rest| rest.starts_with('/')))
        })
    }

    /// Trust a workspace root, or take the trust back.
    pub fn set_trusted(root: &Path, trusted: bool) -> anyhow::Result<()> {
        let k = key(root);
        // Under the list's lock; a list that cannot be read is never replaced.
        let done = crate::store::update_json(&file(), |l: &mut TrustList| {
            l.trusted.retain(|p| key(p) != k);
            if trusted {
                let real = root.canonicalize().map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\"))).unwrap_or_else(|_| root.to_path_buf());
                l.trusted.push(real);
            }
        });
        // Read again next time, even if the file's time did not move.
        if let Ok(mut kept) = LISTED.lock() {
            *kept = None;
        }
        CHANGES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        done
    }
}

/// Sessions this Cosmo installation saw running, per workspace, kept in
/// Cosmo's own config folder (`live-runs.json`), never in the repository.
/// Run records in `.cosmo/runs/` can come with a cloned repository; only
/// the ones listed here were started by this installation, so only those
/// are brought back by themselves when a (trusted) workspace opens.
pub mod live_runs {
    use super::AppConfig;
    use serde::{Deserialize, Serialize};
    use std::collections::BTreeMap;
    use std::path::{Path, PathBuf};

    const FILE: &str = "live-runs.json";

    #[derive(Default, Serialize, Deserialize)]
    #[serde(default)]
    struct Ledger {
        /// Workspace key ([`super::workspace_trust::key`]) → run ids.
        workspaces: BTreeMap<String, Vec<String>>,
    }

    fn file() -> PathBuf {
        AppConfig::dir().join(FILE)
    }

    /// The runs last seen running in this workspace.
    pub fn get(root: &Path) -> Vec<String> {
        let l: Ledger = crate::store::read_json(&file());
        l.workspaces.get(&super::workspace_trust::key(root)).cloned().unwrap_or_default()
    }

    /// Note the runs running in this workspace now (none: forgotten).
    pub fn set(root: &Path, ids: &[String]) -> anyhow::Result<()> {
        let k = super::workspace_trust::key(root);
        if ids.is_empty() && !file().exists() {
            return Ok(());
        }
        // Under the ledger's lock; a ledger that cannot be read is never replaced.
        crate::store::update_json(&file(), |l: &mut Ledger| {
            if ids.is_empty() {
                l.workspaces.remove(&k);
            } else {
                l.workspaces.insert(k, ids.to_vec());
            }
        })
    }
}

/// API keys, stored in the OS keychain (Windows Credential Manager,
/// macOS Keychain, Secret Service on Linux). Reads go through a small cache:
/// the first read of a key may block on the keychain (do it off the UI thread
/// with `secrets::warm`); later reads do not.
pub mod secrets {

    use crate::providers::AgentKind;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    const SERVICE: &str = "cosmo";

    fn cache() -> &'static Mutex<HashMap<&'static str, Option<String>>> {
        static CACHE: OnceLock<Mutex<HashMap<&'static str, Option<String>>>> = OnceLock::new();
        CACHE.get_or_init(|| Mutex::new(HashMap::new()))
    }

    fn read(slot: &'static str) -> Option<String> {
        let _p = crate::perf::probe("keychain", || slot.to_string());
        keyring::Entry::new(SERVICE, slot).ok()?.get_password().ok().filter(|s| !s.is_empty())
    }

    /// The key for `kind` (cached after the first read).
    pub fn get(kind: AgentKind) -> Option<String> {
        let slot = kind.key_name()?;
        if let Some(v) = cache().lock().ok().and_then(|c| c.get(slot).cloned()) {
            return v;
        }
        let v = read(slot);
        if let Ok(mut c) = cache().lock() {
            c.insert(slot, v.clone());
        }
        v
    }

    /// The cached key without touching the keychain: `None` when unknown yet.
    pub fn cached(kind: AgentKind) -> Option<Option<String>> {
        let slot = kind.key_name()?;
        cache().lock().ok()?.get(slot).cloned()
    }

    /// Read every agent's key on a background thread, so later `get`s are instant.
    pub fn warm() {
        std::thread::spawn(|| {
            for kind in AgentKind::all() {
                let _ = get(kind);
            }
            crate::providers::detect::bump();
        });
    }

    pub fn set(kind: AgentKind, key: &str) -> anyhow::Result<()> {
        let Some(name) = kind.key_name() else {
            anyhow::bail!("{} takes no API key", kind.label());
        };
        let entry = keyring::Entry::new(SERVICE, name)?;
        if key.trim().is_empty() {
            let _ = entry.delete_credential();
        } else {
            entry.set_password(key.trim())?;
        }
        if let Ok(mut c) = cache().lock() {
            c.insert(name, (!key.trim().is_empty()).then(|| key.trim().to_string()));
        }
        Ok(())
    }

    /// `set` on a background thread; `done` gets the result there.
    pub fn set_in_background(kind: AgentKind, key: String, done: impl FnOnce(anyhow::Result<()>) + Send + 'static) {
        std::thread::spawn(move || done(set(kind, &key)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_runs_are_noted_per_workspace_outside_it() {
        let _turn = workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-live-runs"));
        std::fs::create_dir_all(&root).unwrap();
        assert!(live_runs::get(&root).is_empty());
        live_runs::set(&root, &["r-1".into(), "r-2".into()]).unwrap();
        assert_eq!(live_runs::get(&root), vec!["r-1".to_string(), "r-2".to_string()]);
        assert!(!root.join(".cosmo").exists(), "nothing in the workspace");
        live_runs::set(&root, &[]).unwrap();
        assert!(live_runs::get(&root).is_empty());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn workspace_trust_covers_the_root_its_subfolders_and_stand_ins() {
        let _turn = workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-ws-trust"));
        let (repo, sub, other) = (base.join("repo"), base.join("repo").join("src"), base.join("repo-other"));
        for d in [&sub, &other] {
            std::fs::create_dir_all(d).unwrap();
        }
        assert!(!workspace_trust::is_trusted(&repo));
        assert!(!workspace_trust::covers(&sub, &[]));
        workspace_trust::set_trusted(&repo, true).unwrap();
        assert!(workspace_trust::is_trusted(&repo));
        assert!(workspace_trust::covers(&repo, &[]) && workspace_trust::covers(&sub, &[]));
        // A sibling whose name starts the same is not inside it.
        assert!(!workspace_trust::covers(&other, &[]));
        // A worktree elsewhere counts through its main repository.
        assert!(workspace_trust::covers(&other, std::slice::from_ref(&repo)));
        workspace_trust::set_trusted(&repo, false).unwrap();
        assert!(!workspace_trust::is_trusted(&repo) && !workspace_trust::covers(&sub, &[]));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn invalid_values_fall_back_one_by_one() {
        let path = std::env::temp_dir().join(crate::model::new_id("cosmo-lenient")).join("config.json");
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, r#"{"theme":"blue","locale":"en","worktree_by_default":false,"permission_hold_secs":"soon"}"#).unwrap();
        let (cfg, warnings): (AppConfig, _) = lenient(&path);
        assert_eq!(cfg.theme, ThemePref::Dark, "the default");
        assert!(!cfg.worktree_by_default, "good values stay");
        assert_eq!(cfg.permission_hold_secs, 90);
        assert_eq!(warnings.len(), 2, "{warnings:?}");
        assert!(path.exists(), "the file is not set aside");
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn a_providers_effort_or_permission_from_a_newer_cosmo_reads_as_the_default() {
        let p: ProviderSettings = serde_json::from_str(r#"{"kind":"claude_code","default_effort":"ultra","default_permission":"sandboxed","default_model":"opus"}"#).unwrap();
        assert_eq!(p.default_effort, Effort::default());
        assert_eq!(p.default_permission, Permission::default());
        assert_eq!(p.default_model, "opus", "the rest is kept");
    }

    #[test]
    fn old_config_with_trust_list_and_gemini_antigravity_migrates() {
        let old = r#"{"theme":"dark","trusted":["C:/work"],"providers":[
            {"kind":"antigravity","command":"gemini","models":["default","gemini-2.5-pro"],"default_permission":"auto"}
        ],"default_agent":"antigravity"}"#;
        let mut cfg: AppConfig = serde_json::from_str(old).unwrap();
        cfg.migrate();
        let agy = cfg.provider(AgentKind::ANTIGRAVITY);
        assert_eq!(agy.command, "agy");
        // The user's own choices survive.
        assert_eq!(agy.default_permission, Permission::Auto);
        assert_eq!(cfg.providers.len(), AgentKind::all().count());
    }

    #[test]
    fn old_model_lists_keep_only_user_models_and_listings_round_trip() {
        use crate::providers::models::{ListedModels, ModelEntry};
        let old = r#"{"providers":[
            {"kind":"claude_code","models":["default","claude-opus-5-5","claude-sonnet-5-5","my-gateway-model"],"default_model":"claude-opus-5-5"},
            {"kind":"codex","models":["default","gpt-5-codex","gpt-5"]}
        ]}"#;
        let mut cfg: AppConfig = serde_json::from_str(old).unwrap();
        cfg.migrate();
        let claude = cfg.provider(AgentKind::CLAUDE_CODE);
        assert_eq!(claude.extra_models, vec!["my-gateway-model"]);
        assert_eq!(claude.default_model, "claude-opus-5-5");
        assert!(cfg.provider(AgentKind::CODEX).extra_models.is_empty());
        // The catalogue's current models are offered, then the user's own.
        let ids: Vec<String> = claude.model_choices().into_iter().map(|m| m.id).collect();
        assert!(ids.contains(&"claude-fable-5-2".to_string()) && ids.last().unwrap() == "my-gateway-model");

        // A listing is saved, read back, and replaces the catalogue list.
        cfg.provider_mut(AgentKind::ANTIGRAVITY).listed = Some(ListedModels {
            at: 1_800_000_000,
            models: vec![ModelEntry::new("gemini-4-neon-high", "Gemini 4 Neon (High)"), ModelEntry::new("gemini-4-neon-low", "Gemini 4 Neon (Low)")],
        });
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(!json.contains("\"models\":[\"default\""), "the legacy list is never written");
        let mut back: AppConfig = serde_json::from_str(&json).unwrap();
        back.migrate();
        let agy = back.provider(AgentKind::ANTIGRAVITY);
        assert_eq!(agy.listed.as_ref().map(|l| l.at), Some(1_800_000_000));
        let choices = agy.model_choices();
        assert_eq!(choices, vec![ModelEntry::new("gemini-4-neon", "Gemini 4 Neon")]);
        assert_eq!(agy.model_label("gemini-4-neon-low"), "Gemini 4 Neon (Low)");
        assert_eq!(back.provider(AgentKind::CLAUDE_CODE).extra_models, vec!["my-gateway-model"]);
        assert!(agy.listing_stale(1_800_000_000 + 2 * 24 * 3600) && !agy.listing_stale(1_800_000_100));
    }

    /// One-shot jobs use the default agent, whichever it is; one never
    /// picked is a question for the user, not another agent.
    #[test]
    fn one_shot_jobs_take_the_default_agent_or_ask() {
        let mut c = AppConfig::default();
        assert_eq!(c.oneshot().unwrap_err(), OneShotGap::NotChosen);
        c.default_agent_chosen = true;
        assert_eq!(c.oneshot().unwrap().kind, AgentKind::CLAUDE_CODE);
        c.default_agent = AgentKind::ANTIGRAVITY;
        assert_eq!(c.oneshot().unwrap().kind, AgentKind::ANTIGRAVITY);
        c.default_agent = AgentKind::from_id("opencode").unwrap();
        assert!(c.oneshot().is_ok(), "OpenCode answers through `opencode run`");
        let terminal = AgentKind::all().find(|k| !crate::providers::answers_headless(*k) && k.spec().api.is_none()).unwrap();
        c.default_agent = terminal;
        assert_eq!(c.oneshot().unwrap().kind, terminal, "an agent with no headless mode answers in a session");
        assert_eq!(c.oneshot_provider().kind, terminal, "never another agent in its place");
    }
}
