//! Agent providers: every CLI coding agent Cosmo can run, as one
//! data-driven registry (`providers/catalog.rs`).
//!
//! Every agent runs the way run it: its own interactive UI in
//! a real terminal (PTY), started with its plain command plus only the flags
//! the user picked (permission, model, effort). Agents at [`Level::Deep`]
//! additionally have a headless mode Cosmo uses for one-shot text jobs
//! (requirements, tasks, diagrams); with an API key those jobs can also call
//! the vendor HTTP API directly.

mod catalog;
pub mod models;

use crate::config::{ProviderSettings, secrets};
use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{OnceLock, RwLock};

// ---- registry types ---------------------------------------------------------

/// How deeply Cosmo integrates an agent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    /// Interactive terminal run, plus a headless mode whose output Cosmo
    /// parses (one-shot design jobs).
    Deep,
    /// Interactive terminal run only; status comes from the agent's terminal
    /// signals (OSC 7501, window title) and output heuristics.
    Terminal,
}

/// How the first prompt reaches an interactive run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PromptMode {
    /// A positional argument; `separator` puts `--` before it.
    Arg { separator: bool },
    /// `<flag> <prompt>`.
    Flag(&'static str),
    /// `<flag><prompt>` as one argument (e.g. `--query=`).
    Joined(&'static str),
    /// Typed into the running UI once it is ready, then Enter.
    Type,
}

/// Flags per permission mode. `None` = the CLI has no such mode; the run then
/// gets no flag and the agent follows its own settings.
#[derive(Clone, Copy, Debug)]
pub struct PermissionFlags {
    pub plan: Option<&'static [&'static str]>,
    /// Ask before every action (used for "Plan" when there is no plan mode).
    pub ask: Option<&'static [&'static str]>,
    pub accept_edits: Option<&'static [&'static str]>,
    /// Approves safe actions, asks on risky ones.
    pub auto: Option<&'static [&'static str]>,
    /// Bypass every prompt.
    pub full: Option<&'static [&'static str]>,
    /// Environment variable that bypasses every prompt.
    pub full_env: Option<(&'static str, &'static str)>,
}

/// How an agent takes a reasoning-effort level.
#[derive(Clone, Copy, Debug)]
pub enum EffortFlag {
    /// `<flag> low|medium|high|<max>`.
    Value { flag: &'static str, max: &'static str },
    /// Codex: `-c model_reasoning_effort=<level>`.
    CodexConfig { max: &'static str },
}

/// Vendor HTTP API usable for one-shot jobs with an API key.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Api {
    Anthropic,
    OpenAi,
    Gemini,
}

/// One agent of the catalogue.
#[derive(Debug)]
pub struct AgentSpec {
    /// Stable id stored in settings and workspace files.
    pub id: &'static str,
    /// The agent's id in the source catalogue (provenance only).
    pub catalog_id: &'static str,
    pub name: &'static str,
    pub vendor: &'static str,
    pub level: Level,
    /// Executable name (Windows `.cmd`/`.exe` shims are found through PATHEXT).
    pub command: &'static str,
    /// Other executable names of the same agent.
    pub aliases: &'static [&'static str],
    /// Other executables that must be installed too.
    pub requires: &'static [&'static str],
    /// Arguments that always follow the executable.
    pub launch_args: &'static [&'static str],
    pub prompt: PromptMode,
    pub permissions: PermissionFlags,
    pub model_flag: Option<&'static str>,
    pub effort: Option<EffortFlag>,
    /// Resume arguments; `{id}` is the agent's session id.
    pub resume: Option<&'static str>,
    /// Environment variable the CLI reads an API key from.
    pub key_env: Option<&'static str>,
    /// Keychain entry for that key (agents of one vendor share it).
    pub key_slot: Option<&'static str>,
    pub api: Option<Api>,
    /// Install command (POSIX shell).
    pub install: Option<&'static str>,
    /// Official PowerShell installer URL.
    pub install_windows: Option<&'static str>,
    pub homepage: &'static str,
    /// Not available on Windows.
    pub unix_only: bool,
    /// Models offered in pickers (id, label) when the CLI cannot list its
    /// own (or has not yet): documented values only.
    pub models: &'static [(&'static str, &'static str)],
    /// How the CLI lists the models of the signed-in account
    /// ([`models::list`]); `None` = no documented listing.
    pub list_models: Option<models::ModelListing>,
    /// How Cosmo marks the agent's folder trusted before it starts, so its
    /// first-launch trust menu never takes a message as its answer
    /// (see [`crate::trust`]).
    pub trust: Option<TrustPreset>,
}

/// Where an agent keeps "this folder is trusted" ([`crate::trust`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrustPreset {
    /// `projects[<folder>].hasTrustDialogAccepted` in Claude's global config.
    Claude,
    /// `[projects."<folder>"] trust_level = "trusted"` in `config.toml`.
    Codex,
    /// `~/.cursor/projects/<slug>/.workspace-trusted`.
    Cursor,
    /// `trustedFolders` in `~/.copilot/config.json`.
    Copilot,
    /// `permissions.trustDirectories` in `~/.qoder/settings.json`.
    Qoder,
    /// The same in `~/.qoder-cn/settings.json`.
    QoderCn,
    /// `permissions.trustDirectories` in Qwen Code's `settings.json`.
    QwenCode,
    /// `trustedWorkspaces` in `~/.gemini/antigravity-cli/settings.json`.
    Antigravity,
    /// `~/.kimi-code/workspace-trust/<key>`.
    Kimi,
}

impl AgentSpec {
    /// Arguments to resume a session, if the CLI documents a way.
    pub fn resume_args(&self, session: &str) -> Option<Vec<String>> {
        self.resume.map(|r| r.split(' ').map(|w| w.replace("{id}", session)).collect())
    }

    /// The install command for this OS, if one is documented.
    pub fn install_hint(&self) -> Option<String> {
        if cfg!(windows) {
            if let Some(url) = self.install_windows {
                return Some(format!(r#"powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm {url} | iex""#));
            }
            // curl … | bash does not run on Windows; npm does.
            return self.install.filter(|c| c.starts_with("npm ")).map(str::to_string);
        }
        self.install.map(str::to_string)
    }

    pub fn available_here(&self) -> bool {
        !(self.unix_only && cfg!(windows))
    }
}

impl ProviderSettings {
    pub fn local_port(&self) -> u16 {
        self.ollama_port.map_or(11434, |port| port.get())
    }
}

// ---- AgentKind --------------------------------------------------------------

/// A handle to one catalogue entry. Stored as the entry's `id` string.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct AgentKind(u8);

impl AgentKind {
    pub const CLAUDE_CODE: AgentKind = AgentKind(0);
    pub const CODEX: AgentKind = AgentKind(1);
    pub const ANTIGRAVITY: AgentKind = AgentKind(2);
    pub const OLLAMA: AgentKind = AgentKind(3);

    /// Every agent, in catalogue order.
    pub fn all() -> impl Iterator<Item = AgentKind> {
        (0..catalog::AGENTS.len()).map(|i| AgentKind(i as u8))
    }

    pub fn from_id(id: &str) -> Option<AgentKind> {
        catalog::AGENTS.iter().position(|a| a.id == id).map(|i| AgentKind(i as u8))
    }

    pub fn spec(self) -> &'static AgentSpec {
        &catalog::AGENTS[self.0 as usize]
    }

    pub fn id(self) -> &'static str {
        self.spec().id
    }

    pub fn label(self) -> &'static str {
        self.spec().name
    }

    pub fn level(self) -> Level {
        self.spec().level
    }

    /// Keychain entry name for this agent's API key, if it takes one.
    pub fn key_name(self) -> Option<&'static str> {
        self.spec().key_slot
    }

    /// Environment variable the CLI reads its API key from.
    pub fn key_env(self) -> Option<&'static str> {
        self.spec().key_env
    }

    pub fn default_settings(self) -> ProviderSettings {
        let spec = self.spec();
        ProviderSettings {
            kind: self,
            auth: AuthMode::Subscription,
            command: spec.command.into(),
            extra_args: vec![],
            extra_models: vec![],
            legacy_models: vec![],
            listed: None,
            default_model: "default".into(),
            ollama_port: None,
            local_tags: vec![],
            // The CLI's own effort and permission settings unless the user picks.
            default_effort: Effort::Default,
            default_permission: Permission::Cli,
            env: Default::default(),
            disabled: false,
        }
    }

    /// Arguments for a headless one-shot run (Deep agents only). The prompt
    /// is sent on stdin, so long prompts never hit command-line limits.
    pub fn run_args(self, model: &str, effort: Effort, permission: Permission) -> Vec<String> {
        let mut a: Vec<String> = Vec::new();
        let model = (!model.is_empty() && model != "default").then(|| model.to_string());
        match self {
            AgentKind::CLAUDE_CODE => {
                a.extend(["-p".into(), "--output-format".into(), "text".into()]);
                if let Some(m) = model {
                    a.extend(["--model".into(), m]);
                }
                let mode = match permission {
                    Permission::Plan => Some("plan"),
                    Permission::Auto | Permission::Inherit => Some("acceptEdits"),
                    Permission::Full => Some("bypassPermissions"),
                    Permission::Cli => None,
                };
                if let Some(mode) = mode {
                    a.extend(["--permission-mode".into(), mode.into()]);
                }
            }
            AgentKind::CODEX => {
                a.push("exec".into());
                a.extend(self.spec().launch_args.iter().map(|s| s.to_string()));
                if let Some(m) = model {
                    a.extend(["--model".into(), m]);
                }
                if effort != Effort::Default {
                    let e = match effort {
                        Effort::Low => "low",
                        Effort::Medium => "medium",
                        _ => "high",
                    };
                    a.extend(["-c".into(), format!("model_reasoning_effort={e}")]);
                }
                match permission {
                    Permission::Plan => a.extend(["--sandbox".into(), "read-only".into()]),
                    Permission::Auto | Permission::Inherit => a.extend(["--sandbox".into(), "workspace-write".into()]),
                    Permission::Full => a.push("--dangerously-bypass-approvals-and-sandbox".into()),
                    Permission::Cli => {}
                }
                a.push("--skip-git-repo-check".into());
                a.push("-".into());
            }
            _ => {}
        }
        a
    }

    /// Extra environment for a headless run: API key (when chosen) and the
    /// Claude thinking budget.
    pub fn run_env(self, settings: &ProviderSettings, effort: Effort) -> Vec<(String, String)> {
        let mut env = api_key_env(self, settings);
        if self == AgentKind::CLAUDE_CODE {
            let budget = match effort {
                Effort::Default => None,
                Effort::Low => Some("4000"),
                Effort::Medium => Some("10000"),
                Effort::High => Some("32000"),
                Effort::Max => Some("63999"),
            };
            if let Some(b) = budget {
                env.push(("MAX_THINKING_TOKENS".into(), b.into()));
            }
        }
        env
    }

    /// The interactive (terminal) launch: plain command, the launch
    /// arguments the CLI needs, and only the flags the user picked.
    /// `prompt_line` is a one-line prompt (Cosmo points it at a brief file).
    pub fn launch(self, settings: &ProviderSettings, model: &str, effort: Effort, permission: Permission, prompt_line: &str) -> Launch {
        self.launch_with(settings, model, effort, permission, prompt_line, &[], None)
    }

    /// [`AgentKind::launch`] with Cosmo's own arguments for this agent
    /// (`extra`, placed before the prompt) and, to continue a conversation,
    /// the agent's session id (its resume flag from the catalogue; a
    /// subcommand-style resume such as `codex resume <id>` goes first).
    /// `None` resume for an agent without a resume flag starts fresh.
    #[allow(clippy::too_many_arguments)]
    pub fn launch_with(
        self,
        settings: &ProviderSettings,
        model: &str,
        effort: Effort,
        permission: Permission,
        prompt_line: &str,
        extra: &[String],
        resume: Option<&str>,
    ) -> Launch {
        let spec = self.spec();
        let resume_args = resume.and_then(|id| spec.resume_args(id)).unwrap_or_default();
        let subcommand = resume_args.first().is_some_and(|a| !a.starts_with('-'));
        let mut args: Vec<String> = Vec::new();
        if subcommand {
            args.extend(resume_args.iter().cloned());
        }
        args.extend(spec.launch_args.iter().map(|s| s.to_string()));
        if !subcommand {
            args.extend(resume_args.iter().cloned());
        }
        let (perm_args, mut env) = permission_flags(spec, permission);
        args.extend(perm_args);
        let local = if matches!(self.id(), "codex" | "aider") { model.strip_prefix("ollama:") } else { None };
        let (model, level) = if let Some(tag) = local {
            let host = format!("http://127.0.0.1:{}", settings.local_port());
            if self == Self::CODEX {
                args.extend(["--oss".into(), "--local-provider".into(), "ollama".into()]);
                env.push(("CODEX_OSS_BASE_URL".into(), format!("{host}/v1")));
                env.push(("OLLAMA_HOST".into(), host));
                (Some(tag.to_string()), None)
            } else {
                env.push(("OLLAMA_API_BASE".into(), host));
                (Some(format!("ollama_chat/{tag}")), None)
            }
        } else {
            launch_choice(self, settings, model, effort)
        };
        if self == Self::OLLAMA {
            args.extend(["--port".into(), settings.local_port().to_string()]);
        }
        // OpenCode 2's main command has no `--model`: the model goes in its
        // inline config instead ([`AgentKind::config_env`]).
        let opencode2 = self.opencode_v2(settings);
        if let (Some(flag), Some(model)) = (spec.model_flag, model.clone())
            && !opencode2
        {
            args.extend([flag.to_string(), model]);
        }
        if let (Some(e), Some(level)) = (spec.effort, level) {
            match e {
                EffortFlag::Value { flag, .. } => args.extend([flag.to_string(), level]),
                EffortFlag::CodexConfig { .. } => args.extend(["-c".to_string(), format!("model_reasoning_effort={level}")]),
            }
        }
        args.extend(settings.extra_args.iter().cloned());
        args.extend(extra.iter().cloned());
        for (key, value) in &settings.env {
            let key = key.trim();
            if key.is_empty() || (local.is_some() && env.iter().any(|(k, _)| k.eq_ignore_ascii_case(key))) {
                continue;
            }
            env.push((key.to_string(), value.clone()));
        }
        if opencode2 && let Some(model) = model {
            env.extend(opencode_model_config(&env, &model));
        }
        let mut typed = None;
        // An empty prompt (a plain session) adds nothing: the agent just starts.
        match spec.prompt {
            _ if prompt_line.is_empty() => {}
            PromptMode::Arg { separator } => {
                if separator {
                    args.push("--".into());
                }
                args.push(prompt_line.into());
            }
            PromptMode::Flag(flag) => args.extend([flag.to_string(), prompt_line.to_string()]),
            PromptMode::Joined(flag) => args.push(format!("{flag}{prompt_line}")),
            PromptMode::Type => typed = Some(prompt_line.to_string()),
        }
        if local.is_none() {
            env.extend(api_key_env(self, settings));
        }
        Launch { program: resolve_command(settings), args, env, typed }
    }
}

impl AgentKind {
    /// Is this OpenCode 2 (the `opencode2` entry, or an `opencode` command
    /// that reports version 2 or later)? Asks the CLI once ([`opencode_major`]).
    pub fn opencode_v2(self, settings: &ProviderSettings) -> bool {
        match self.id() {
            "opencode2" => true,
            "opencode" => opencode_major(&resolve_command(settings)).is_some_and(|m| m >= 2),
            _ => false,
        }
    }

    /// Environment a launch needs for its model on top of its arguments: for
    /// OpenCode 2 the model in `OPENCODE_CONFIG_CONTENT`, merged with the one
    /// `base` (or Cosmo's own environment) already sets. Given to MCP delivery
    /// first, which merges its servers into the same variable.
    pub fn config_env(self, settings: &ProviderSettings, model: &str, effort: Effort, base: &[(String, String)]) -> Vec<(String, String)> {
        if !self.opencode_v2(settings) {
            return vec![];
        }
        match launch_choice(self, settings, model, effort).0 {
            Some(model) => opencode_model_config(base, &model).into_iter().collect(),
            None => vec![],
        }
    }
}

/// `OPENCODE_CONFIG_CONTENT` with `model` set: the variable's JSON from `env`
/// (the last one) or Cosmo's environment, or a new object. `None` when it
/// holds something a rewrite would lose (JSONC): the user's config stays and
/// OpenCode starts with its own default model.
fn opencode_model_config(env: &[(String, String)], model: &str) -> Option<(String, String)> {
    const KEY: &str = "OPENCODE_CONFIG_CONTENT";
    let given = env.iter().rev().find(|(k, _)| k == KEY).map(|(_, v)| v.clone()).or_else(|| std::env::var(KEY).ok());
    let mut config = match given.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        None => serde_json::Map::new(),
        Some(text) => match serde_json::from_str::<serde_json::Value>(text) {
            Ok(serde_json::Value::Object(m)) => m,
            _ => {
                crate::store::log_warn("OpenCode: OPENCODE_CONFIG_CONTENT isn't plain JSON, so the chosen model is not given");
                return None;
            }
        },
    };
    config.insert("model".into(), serde_json::Value::String(model.to_string()));
    Some((KEY.into(), serde_json::Value::Object(config).to_string()))
}

fn opencode_versions() -> &'static RwLock<HashMap<String, u32>> {
    static CACHE: OnceLock<RwLock<HashMap<String, u32>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// The major version of an OpenCode CLI (`opencode --version`: `opencode
/// v2.4.5`, `1.14.2`), asked once per command and kept; `None` when it cannot
/// be told (not installed, no answer within a few seconds). Blocking: called
/// off the UI thread (launches, [`detect::refresh`]).
pub fn opencode_major(command: &str) -> Option<u32> {
    if let Some(v) = opencode_versions().read().ok().and_then(|c| c.get(command).copied()) {
        return Some(v);
    }
    let out = crate::process::run_limited(command, &["--version"], &std::env::temp_dir(), &[], std::time::Duration::from_secs(10)).ok()?;
    let major = version_major(&out)?;
    if let Ok(mut c) = opencode_versions().write() {
        c.insert(command.to_string(), major);
    }
    Some(major)
}

/// Tests: what `command --version` would say, without running it.
#[cfg(test)]
pub(crate) fn seed_opencode_major(command: &str, major: u32) {
    if let Ok(mut c) = opencode_versions().write() {
        c.insert(command.to_string(), major);
    }
}

/// The major number of the first `x.y…` word (`v` before it allowed).
fn version_major(text: &str) -> Option<u32> {
    text.split_whitespace().find_map(|w| {
        let w = w.trim_start_matches(['v', 'V']);
        let (major, rest) = w.split_once('.')?;
        rest.starts_with(|c: char| c.is_ascii_digit()).then(|| major.parse().ok()).flatten()
    })
}

impl Default for AgentKind {
    fn default() -> Self {
        AgentKind::CLAUDE_CODE
    }
}

impl std::fmt::Debug for AgentKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.id())
    }
}

impl Serialize for AgentKind {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(self.id())
    }
}

impl<'de> Deserialize<'de> for AgentKind {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        let id = String::deserialize(d)?;
        // An id from a newer Cosmo must not make the whole file unreadable.
        Ok(AgentKind::from_id(&id).unwrap_or_default())
    }
}

/// A ready-to-spawn interactive run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Launch {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// Text to type once the agent's UI is ready (then Enter).
    pub typed: Option<String>,
}

/// Flags and environment for a permission choice. `Cli` adds nothing; a
/// mode the CLI lacks also adds nothing.
pub fn permission_flags(spec: &AgentSpec, permission: Permission) -> (Vec<String>, Vec<(String, String)>) {
    let p = &spec.permissions;
    let flags = match permission {
        Permission::Cli | Permission::Inherit => None,
        Permission::Plan => p.plan.or(p.ask),
        Permission::Auto => p.accept_edits.or(p.auto),
        Permission::Full => p.full,
    };
    let args = flags.unwrap_or(&[]).iter().map(|s| s.to_string()).collect();
    let env = match (permission, p.full_env) {
        (Permission::Full, Some((k, v))) => vec![(k.to_string(), v.to_string())],
        _ => vec![],
    };
    (args, env)
}

/// The model and effort level a run passes. Antigravity's levelled model
/// ids and its effort are chosen together ([`models::antigravity_launch`]).
fn launch_choice(kind: AgentKind, settings: &ProviderSettings, model: &str, effort: Effort) -> (Option<String>, Option<String>) {
    let spec = kind.spec();
    if kind == AgentKind::ANTIGRAVITY {
        let listed = settings.listed.as_ref().map(|l| l.models.as_slice()).unwrap_or_default();
        let (model, level) = models::antigravity_launch(listed, model, effort);
        return (model, level.filter(|_| spec.effort.is_some()));
    }
    let model = (!model.is_empty() && model != "default").then(|| model.to_string());
    (model, effort_level(spec, effort))
}

fn effort_level(spec: &AgentSpec, effort: Effort) -> Option<String> {
    let max = match spec.effort? {
        EffortFlag::Value { max, .. } | EffortFlag::CodexConfig { max } => max,
    };
    let level = match effort {
        Effort::Default => return None,
        Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
        Effort::Max => max,
    };
    Some(level.to_string())
}

fn api_key_env(kind: AgentKind, settings: &ProviderSettings) -> Vec<(String, String)> {
    if settings.auth != AuthMode::ApiKey {
        return vec![];
    }
    match (kind.key_env(), secrets::get(kind)) {
        (Some(var), Some(key)) => vec![(var.to_string(), key)],
        _ => vec![],
    }
}

/// The executable to start: the configured command, or an alias of the
/// agent that is installed when the configured default is not.
pub fn resolve_command(settings: &ProviderSettings) -> String {
    if settings.kind == AgentKind::OLLAMA {
        #[cfg(feature = "terminal")]
        return crate::orchestrator::cosmo_cli_path().display().to_string();
        #[cfg(not(feature = "terminal"))]
        return "cosmo".into();
    }
    let spec = settings.kind.spec();
    if settings.command != spec.command || crate::process::which(&settings.command).is_some() {
        return settings.command.clone();
    }
    spec.aliases
        .iter()
        .find(|a| crate::process::which(a).is_some())
        .map(|a| a.to_string())
        .unwrap_or_else(|| settings.command.clone())
}

// ---- auth, effort, permission ----------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthMode {
    /// Use the login the CLI already has (Claude Pro/Max, ChatGPT, Google).
    #[default]
    Subscription,
    /// Use an API key from the OS keychain.
    ApiKey,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effort {
    /// The agent's own setting (no flag).
    #[default]
    Default,
    Low,
    Medium,
    High,
    Max,
}

impl Effort {
    pub const ALL: [Effort; 5] = [Effort::Default, Effort::Low, Effort::Medium, Effort::High, Effort::Max];
    pub fn key(self) -> &'static str {
        match self {
            Effort::Default => "effort.default",
            Effort::Low => "effort.low",
            Effort::Medium => "effort.medium",
            Effort::High => "effort.high",
            Effort::Max => "effort.max",
        }
    }
}

/// How much an agent may do without asking.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    /// Members only: same as the leader.
    Inherit,
    /// No permission flag: the agent's own settings.
    #[default]
    Cli,
    /// Read and plan; no edits.
    Plan,
    /// Edits files; asks before anything risky.
    Auto,
    /// Everything, no prompts.
    Full,
}

impl Permission {
    pub const LEADER: [Permission; 4] = [Permission::Cli, Permission::Plan, Permission::Auto, Permission::Full];
    pub const MEMBER: [Permission; 5] =
        [Permission::Inherit, Permission::Cli, Permission::Plan, Permission::Auto, Permission::Full];
    pub fn key(self) -> &'static str {
        match self {
            Permission::Inherit => "perm.inherit",
            Permission::Cli => "perm.cli",
            Permission::Plan => "perm.plan",
            Permission::Auto => "perm.auto",
            Permission::Full => "perm.full",
        }
    }
    fn rank(self) -> u8 {
        match self {
            Permission::Inherit => 0,
            Permission::Plan => 1,
            Permission::Cli => 2,
            Permission::Auto => 3,
            Permission::Full => 4,
        }
    }
    /// A member never gets more than the session that started it.
    pub fn clamp_to(self, leader: Permission) -> Permission {
        match self {
            Permission::Inherit => leader,
            p if p.rank() > leader.rank() => leader,
            p => p,
        }
    }
}

// ---- installed agents (checked off the UI thread, cached) --------------------

pub mod detect {
    //! Which agent CLIs are on PATH. [`refresh`] checks on a background
    //! thread; readers get the last result and a generation counter to
    //! notice updates.

    use super::*;
    use crate::config::AppConfig;

    fn cache() -> &'static RwLock<HashMap<AgentKind, bool>> {
        static CACHE: OnceLock<RwLock<HashMap<AgentKind, bool>>> = OnceLock::new();
        CACHE.get_or_init(|| RwLock::new(HashMap::new()))
    }

    static GENERATION: AtomicU64 = AtomicU64::new(0);

    /// `Some(true)` installed, `Some(false)` missing, `None` not checked yet.
    pub fn installed(kind: AgentKind) -> Option<bool> {
        cache().read().ok()?.get(&kind).copied()
    }

    /// Bumped whenever a check finishes (or cached keys were read).
    pub fn generation() -> u64 {
        GENERATION.load(Ordering::Relaxed)
    }

    pub(crate) fn bump() {
        GENERATION.fetch_add(1, Ordering::Relaxed);
    }

    /// Is this agent installed, given its settings? (Blocking; PATH scan.)
    pub fn check(settings: &ProviderSettings) -> bool {
        let spec = settings.kind.spec();
        if !spec.available_here() {
            return false;
        }
        let which = |p: &str| crate::process::which(p).is_some();
        let found = which(&settings.command) || (settings.command == spec.command && spec.aliases.iter().any(|a| which(a)));
        found && spec.requires.iter().all(|r| which(r))
    }

    fn hidden_cache() -> &'static RwLock<Vec<AgentKind>> {
        static HIDDEN: OnceLock<RwLock<Vec<AgentKind>>> = OnceLock::new();
        HIDDEN.get_or_init(|| RwLock::new(Vec::new()))
    }

    /// Is this agent left out of the lists, being another installed one under
    /// a second name? OpenCode 2 is, once the `opencode` command is version 2
    /// itself (its package installs both commands).
    pub fn hidden(kind: AgentKind) -> bool {
        hidden_cache().read().is_ok_and(|h| h.contains(&kind))
    }

    /// The agents to offer: every one but the [`hidden`] ones.
    pub fn listed() -> impl Iterator<Item = AgentKind> {
        AgentKind::all().filter(|k| !hidden(*k))
    }

    /// Re-check every agent on a background thread.
    pub fn refresh(config: &AppConfig) {
        let settings: Vec<ProviderSettings> = AgentKind::all().map(|k| config.provider(k)).collect();
        std::thread::spawn(move || {
            let results: HashMap<AgentKind, bool> = settings.iter().map(|s| (s.kind, check(s))).collect();
            let opencode = settings.iter().find(|s| s.kind.id() == "opencode");
            let mut hidden = Vec::new();
            if let (Some(s), Some(v2)) = (opencode, AgentKind::from_id("opencode2"))
                && results.get(&s.kind) == Some(&true)
                && s.kind.opencode_v2(s)
            {
                hidden.push(v2);
            }
            if let Ok(mut h) = hidden_cache().write() {
                *h = hidden;
            }
            if let Ok(mut c) = cache().write() {
                *c = results;
            }
            GENERATION.fetch_add(1, Ordering::Relaxed);
        });
    }
}

// ---- one-shot completions ---------------------------------------------------

/// One-shot completion used by the design flow. Prefers the HTTP API when an
/// API key is set (fast, no tools), otherwise runs the agent's CLI headless
/// (read-only) where it has such a mode, and in a session the user sees
/// ([`crate::oneshot`]) where it has none.
pub fn complete(settings: &ProviderSettings, model: &str, prompt: &str, cwd: &std::path::Path) -> Result<String> {
    let kind = settings.kind;
    // "default" = this agent's default model from Settings.
    let model = if model.is_empty() || model == "default" { settings.default_model.as_str() } else { model };
    if kind == AgentKind::OLLAMA {
        let tag = models::local_default(settings, model)?;
        return crate::session::ollama::complete(settings.local_port(), &tag, prompt);
    }
    if matches!(kind.id(), "codex" | "aider")
        && let Some(tag) = model.strip_prefix("ollama:")
    {
        return crate::session::ollama::complete(settings.local_port(), tag, prompt);
    }
    if settings.auth == AuthMode::ApiKey
        && let (Some(api), Some(key)) = (kind.spec().api, secrets::get(kind)) {
            return api_complete(api, &key, model, prompt);
        }
    if kind == AgentKind::ANTIGRAVITY {
        return antigravity_complete(settings, model, prompt, cwd);
    }
    if kind.id() == "opencode" {
        return headless(settings, &opencode_run_args(model, &settings.extra_args), prompt, cwd);
    }
    if kind.level() != Level::Deep {
        return crate::oneshot::ask(kind, model, prompt, cwd);
    }
    let mut args = kind.run_args(model, Effort::Default, Permission::Plan);
    args.extend(settings.extra_args.iter().cloned());
    let env = kind.run_env(settings, Effort::Default);
    let out = crate::process::run_with_stdin(&resolve_command(settings), &args, cwd, &env, prompt, COMPLETE_LIMIT)
        .with_context(|| format!("{} is not available. Install it or set an API key in Settings.", kind.label()))?;
    if out.trim().is_empty() {
        bail!("{} returned nothing", kind.label());
    }
    Ok(out)
}

/// Whether an agent answers a one-shot prompt headless: the Deep agents,
/// Antigravity through its print mode and OpenCode through `run`.
pub fn answers_headless(kind: AgentKind) -> bool {
    kind.level() == Level::Deep || kind == AgentKind::ANTIGRAVITY || kind.id() == "opencode"
}

/// A headless run with the prompt on stdin; the answer is what it prints.
fn headless(settings: &ProviderSettings, args: &[String], prompt: &str, cwd: &std::path::Path) -> Result<String> {
    let kind = settings.kind;
    let env = kind.run_env(settings, Effort::Default);
    let out = crate::process::run_with_stdin(&resolve_command(settings), args, cwd, &env, prompt, COMPLETE_LIMIT)
        .with_context(|| format!("{} is not available. Install it or set an API key in Settings.", kind.label()))?;
    if out.trim().is_empty() {
        bail!("{} returned nothing", kind.label());
    }
    Ok(out)
}

/// `opencode run` with its read-only `plan` agent; the session is archived
/// so one-shot jobs stay out of the session list. The prompt comes on
/// stdin, the answer on stdout (the model line goes to stderr).
fn opencode_run_args(model: &str, extra: &[String]) -> Vec<String> {
    let mut args: Vec<String> = ["run", "--agent", "plan", "--archived"].map(String::from).to_vec();
    if !model.is_empty() && model != "default" {
        args.extend(["--model".into(), model.into()]);
    }
    args.extend(extra.iter().cloned());
    args
}

/// Antigravity's print mode, read-only (`--mode plan`). The prompt goes on
/// the flag itself (`--print=<prompt>`): agy takes the next argument as the
/// prompt otherwise. A command line has a size limit (Windows' is 32 767
/// characters), so a longer prompt is refused before agy starts.
fn antigravity_complete(settings: &ProviderSettings, model: &str, prompt: &str, cwd: &std::path::Path) -> Result<String> {
    const LIMIT: usize = if cfg!(windows) { 30_000 } else { 120_000 };
    let kind = AgentKind::ANTIGRAVITY;
    if prompt.len() > LIMIT {
        bail!("The request is too long for {} ({} KB); choose Claude Code or Codex as the default agent for it.", kind.label(), prompt.len() / 1024);
    }
    headless(settings, &antigravity_print_args(model, &settings.extra_args, prompt), "", cwd)
}

fn antigravity_print_args(model: &str, extra: &[String], prompt: &str) -> Vec<String> {
    let mut args: Vec<String> = vec!["--mode".into(), "plan".into()];
    if !model.is_empty() && model != "default" {
        args.extend(["--model".into(), model.into()]);
    }
    args.extend(extra.iter().cloned());
    args.push(format!("--print={prompt}"));
    args
}

/// How long a one-shot completion may take (a headless CLI run, or the
/// API's answer), so a hung agent or connection never blocks the design
/// flow for good.
const COMPLETE_LIMIT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// HTTP for [`api_complete`]: a connection must open within 30 s, and the
/// whole request ends within [`COMPLETE_LIMIT`].
fn http() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(std::time::Duration::from_secs(30)).timeout(COMPLETE_LIMIT).build()
}

fn api_complete(api: Api, key: &str, model: &str, prompt: &str) -> Result<String> {
    let http = http();
    let pick = |fallback: &str| {
        if model.is_empty() || model == "default" { fallback.to_string() } else { model.to_string() }
    };
    match api {
        Api::Anthropic => {
            let body = serde_json::json!({
                "model": pick("claude-sonnet-5-5"),
                "max_tokens": 8000,
                "messages": [{"role": "user", "content": prompt}],
            });
            let v: serde_json::Value = http.post("https://api.anthropic.com/v1/messages")
                .set("x-api-key", key)
                .set("anthropic-version", "2023-06-01")
                .send_json(body)?
                .into_json()?;
            let text = v["content"]
                .as_array()
                .map(|blocks| blocks.iter().filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join(""))
                .unwrap_or_default();
            Ok(text)
        }
        Api::OpenAi => {
            let body = serde_json::json!({
                "model": pick("gpt-5"),
                "messages": [{"role": "user", "content": prompt}],
            });
            let v: serde_json::Value = http.post("https://api.openai.com/v1/chat/completions")
                .set("Authorization", &format!("Bearer {key}"))
                .send_json(body)?
                .into_json()?;
            v["choices"][0]["message"]["content"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| anyhow!("unexpected OpenAI response"))
        }
        Api::Gemini => {
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                pick("gemini-2.5-pro")
            );
            let body = serde_json::json!({"contents": [{"parts": [{"text": prompt}]}]});
            let v: serde_json::Value = http.post(&url).set("x-goog-api-key", key).send_json(body)?.into_json()?;
            v["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .map(str::to_string)
                .ok_or_else(|| anyhow!("unexpected Gemini response"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(kind: AgentKind) -> ProviderSettings {
        kind.default_settings()
    }

    /// OpenCode settings whose command reports `major` (never run).
    fn opencode(command: &str, major: u32) -> (AgentKind, ProviderSettings) {
        let k = AgentKind::from_id("opencode").unwrap();
        let mut s = settings(k);
        s.command = command.into();
        seed_opencode_major(command, major);
        (k, s)
    }

    #[test]
    fn opencode_versions_are_read() {
        assert_eq!(version_major("opencode v2.4.5\n"), Some(2));
        assert_eq!(version_major("1.14.2"), Some(1));
        assert_eq!(version_major("v10.0.1-beta"), Some(10));
        assert_eq!(version_major("unknown"), None);
        assert_eq!(version_major("version 2"), None);
    }

    /// OpenCode 1 takes `--model`; OpenCode 2's main command has none, so
    /// the model goes in its inline config, next to what the user put there.
    #[test]
    fn opencode_gets_its_model_as_its_version_takes_it() {
        let (k, v1) = opencode("opencode-test-one", 1);
        let l = k.launch(&v1, "anthropic/claude-sonnet-5-5", Effort::Default, Permission::Cli, "go");
        assert!(l.args.windows(2).any(|w| w == ["--model", "anthropic/claude-sonnet-5-5"]), "{:?}", l.args);
        assert!(!l.env.iter().any(|(k, _)| k == "OPENCODE_CONFIG_CONTENT"));

        let (k, mut v2) = opencode("opencode-test-two", 2);
        v2.env.insert("OPENCODE_CONFIG_CONTENT".into(), r#"{"theme":"mine"}"#.into());
        let l = k.launch(&v2, "anthropic/claude-sonnet-5-5", Effort::Default, Permission::Cli, "go");
        assert!(!l.args.iter().any(|a| a == "--model" || a == "-m"), "{:?}", l.args);
        let (_, text) = l.env.iter().rev().find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT").expect("inline config");
        let v: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!((v["model"].as_str(), v["theme"].as_str()), (Some("anthropic/claude-sonnet-5-5"), Some("mine")));
        // MCP delivery gets the same variable first, to merge its servers in.
        let base = vec![("OPENCODE_CONFIG_CONTENT".to_string(), r#"{"theme":"mine"}"#.to_string())];
        let pre = k.config_env(&v2, "anthropic/claude-sonnet-5-5", Effort::Default, &base);
        assert_eq!(pre.len(), 1);
        assert!(pre[0].1.contains("\"model\":\"anthropic/claude-sonnet-5-5\"") && pre[0].1.contains("mine"));
        assert!(k.config_env(&v1, "anthropic/claude-sonnet-5-5", Effort::Default, &[]).is_empty());

        // A config a rewrite would lose (JSONC) stays as it is: no model then.
        v2.env.insert("OPENCODE_CONFIG_CONTENT".into(), "{ // mine\n}".into());
        let l = k.launch(&v2, "anthropic/claude-sonnet-5-5", Effort::Default, Permission::Cli, "go");
        assert!(!l.args.iter().any(|a| a == "--model"));
        assert_eq!(l.env.iter().rev().find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT").map(|(_, v)| v.as_str()), Some("{ // mine\n}"));

        // The opencode2 entry is OpenCode 2 whatever it reports.
        let k2 = AgentKind::from_id("opencode2").unwrap();
        let l = k2.launch(&settings(k2), "anthropic/claude-sonnet-5-5", Effort::Default, Permission::Cli, "go");
        assert!(!l.args.iter().any(|a| a == "--model"));
    }

    #[test]
    fn per_agent_environment_reaches_the_launch() {
        let mut s = settings(AgentKind::CLAUDE_CODE);
        s.env.insert("ANTHROPIC_BASE_URL".into(), "http://localhost:1".into());
        s.env.insert("  ".into(), "ignored".into());
        let l = AgentKind::CLAUDE_CODE.launch(&s, "default", Effort::Default, Permission::Cli, "");
        assert!(l.env.iter().any(|(k, v)| k == "ANTHROPIC_BASE_URL" && v == "http://localhost:1"));
        assert!(!l.env.iter().any(|(k, _)| k.trim().is_empty()));
    }

    #[test]
    fn member_permission_never_exceeds_leader() {
        assert_eq!(Permission::Full.clamp_to(Permission::Plan), Permission::Plan);
        assert_eq!(Permission::Inherit.clamp_to(Permission::Auto), Permission::Auto);
        assert_eq!(Permission::Plan.clamp_to(Permission::Full), Permission::Plan);
        assert_eq!(Permission::Full.clamp_to(Permission::Cli), Permission::Cli);
    }

    #[test]
    fn claude_headless_args_map_plan_mode() {
        let a = AgentKind::CLAUDE_CODE.run_args("claude-opus-5-5", Effort::High, Permission::Plan);
        assert!(a.windows(2).any(|w| w[0] == "--permission-mode" && w[1] == "plan"));
        assert!(a.windows(2).any(|w| w[0] == "--model" && w[1] == "claude-opus-5-5"));
    }

    #[test]
    fn catalogue_is_consistent() {
        // The constants point at the entries they name.
        assert_eq!(AgentKind::CLAUDE_CODE.id(), "claude_code");
        assert_eq!(AgentKind::OLLAMA.id(), "ollama");
        assert_eq!(AgentKind::CODEX.id(), "codex");
        assert_eq!(AgentKind::ANTIGRAVITY.id(), "antigravity");
        let mut ids: Vec<&str> = AgentKind::all().map(|k| k.id()).collect();
        let n = ids.len();
        assert!(n >= 40, "catalogue has {n} agents");
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), n, "agent ids are unique");
        for k in AgentKind::all() {
            let s = k.spec();
            assert!(!s.command.is_empty() && !s.name.is_empty() && !s.homepage.is_empty(), "{}", s.id);
            assert_eq!(s.key_env.is_some(), s.key_slot.is_some(), "{}", s.id);
        }
    }

    #[test]
    fn catalogue_delivers_each_prompt_exactly_once() {
        for kind in AgentKind::all() {
            let mut s = settings(kind);
            // Avoid probing real CLIs during the catalogue test.
            if kind.id() == "opencode" {
                s.command = "cosmo-test-opencode-v1".into();
                seed_opencode_major(&s.command, 1);
            }
            for prompt in ["", "Read /tmp/space here/ö.md"] {
                let l = kind.launch(&s, "default", Effort::Default, Permission::Cli, prompt);
                assert!(!l.program.is_empty(), "{}", kind.id());
                if prompt.is_empty() {
                    assert!(l.typed.is_none() && !l.args.iter().any(String::is_empty), "{}", kind.id());
                } else {
                    let copies = l.args.iter().chain(l.typed.iter()).filter(|a| a.contains(prompt)).count();
                    assert_eq!(copies, 1, "{}", kind.id());
                }
            }
        }
    }

    #[test]
    fn local_sessions_use_the_bundled_cli() {
        let k = AgentKind::OLLAMA;
        let mut s = settings(k);
        s.ollama_port = std::num::NonZeroU16::new(12345);
        let l = k.launch_with(&s, "qwen3:1.7b", Effort::Default, Permission::Plan, "hello", &[], Some("r1"));
        assert!(l.program.ends_with("cosmo") || l.program.ends_with("cosmo.exe"));
        assert_eq!(l.args, ["ollama", "--resume", "r1", "--read-only", "--port", "12345", "--model", "qwen3:1.7b", "--", "hello"]);
        assert_eq!(crate::session::ChatSource::of(k), crate::session::ChatSource::Ollama);
        // Auto writes without asking, Full also runs commands; the CLI's own mode asks for both.
        let mode = |p| k.launch(&s, "qwen3:1.7b", Effort::Default, p, "").args;
        assert!(mode(Permission::Auto).contains(&"--auto-edit".to_string()));
        assert!(mode(Permission::Full).contains(&"--allow-all".to_string()));
        assert!(!mode(Permission::Cli).iter().any(|a| a.starts_with("--auto") || a.starts_with("--allow") || a == "--read-only"));
    }

    #[test]
    fn local_models_are_optional_in_external_agents() {
        let mut cfg = crate::config::AppConfig::default();
        let p = cfg.provider_mut(AgentKind::OLLAMA);
        p.listed = Some(models::ListedModels { at: 0, models: vec![models::ModelEntry::new("qwen:7b", "Qwen")] });
        p.ollama_port = std::num::NonZeroU16::new(12345);
        for id in ["codex", "aider"] {
            let k = AgentKind::from_id(id).unwrap();
            let s = cfg.provider(k);
            let m = s.model_choices().pop().unwrap();
            assert_eq!(m.id, "ollama:qwen:7b");
            let l = k.launch(&s, &m.id, Effort::Default, Permission::Cli, "hello");
            assert!(l.env.iter().any(|(_, v)| v.contains("127.0.0.1:12345")));
            assert!(l.args.iter().any(|a| a == if id == "codex" { "--oss" } else { "ollama_chat/qwen:7b" }));
            let normal = k.launch(&s, "default", Effort::Default, Permission::Cli, "hello");
            assert!(!normal.args.iter().any(|a| a == "--oss"));
        }
    }

    #[test]
    fn default_launch_is_the_plain_command() {
        let s = settings(AgentKind::CLAUDE_CODE);
        let l = AgentKind::CLAUDE_CODE.launch(&s, "default", Effort::Default, Permission::Cli, "Read brief.md");
        assert_eq!(l.args, vec!["--", "Read brief.md"]);
        assert!(l.env.is_empty() && l.typed.is_none());
    }

    #[test]
    fn launch_adds_only_the_picked_flags() {
        let k = AgentKind::from_id("grok").unwrap();
        let l = k.launch(&settings(k), "grok-4.7", Effort::Max, Permission::Full, "go");
        assert_eq!(
            l.args,
            vec!["--permission-mode", "bypassPermissions", "--model", "grok-4.7", "--effort", "xhigh", "--", "go"]
        );

        let codex = AgentKind::CODEX.launch(&settings(AgentKind::CODEX), "default", Effort::Low, Permission::Plan, "go");
        assert_eq!(codex.args[..6], ["-a", "on-request", "-s", "read-only", "-c", "approvals_reviewer=user"]);
        assert!(codex.args.windows(2).any(|w| w[0] == "-c" && w[1] == "model_reasoning_effort=low"));

        // Aider takes its model on argv and its prompt in the terminal.
        let aider = AgentKind::from_id("aider").unwrap();
        let l = aider.launch(&settings(aider), "x", Effort::High, Permission::Auto, "go");
        assert_eq!(l.args, ["--model", "x"]);
        assert_eq!(l.typed.as_deref(), Some("go"));

        // Goose bypasses through the environment; Hermes joins its flag.
        let goose = AgentKind::from_id("goose").unwrap();
        let l = goose.launch(&settings(goose), "default", Effort::Default, Permission::Full, "go");
        assert_eq!(l.env, vec![("GOOSE_MODE".to_string(), "auto".to_string())]);
        let hermes = AgentKind::from_id("hermes").unwrap();
        let l = hermes.launch(&settings(hermes), "default", Effort::Default, Permission::Cli, "go");
        assert_eq!(l.args, vec!["chat", "--tui", "--query=go"]);
    }

    #[test]
    fn antigravity_runs_a_listed_family_at_the_chosen_level() {
        use models::{ListedModels, ModelEntry};
        let agy = AgentKind::ANTIGRAVITY;
        let mut s = settings(agy);
        s.listed = Some(ListedModels {
            at: 0,
            models: ["high", "medium", "low"].iter().map(|l| ModelEntry::new(format!("gemini-4-neon-{l}"), l.to_string())).collect(),
        });
        let l = agy.launch(&s, "gemini-4-neon", Effort::Low, Permission::Cli, "");
        assert_eq!(l.args, vec!["--model", "gemini-4-neon-low", "--effort", "low"]);
        let l = agy.launch(&s, "gemini-4-neon", Effort::Default, Permission::Cli, "");
        assert_eq!(l.args, vec!["--model", "gemini-4-neon-high"]);
    }

    #[test]
    fn an_empty_prompt_adds_no_prompt_arguments() {
        let claude = AgentKind::CLAUDE_CODE;
        let l = claude.launch(&settings(claude), "default", Effort::Default, Permission::Cli, "");
        assert!(l.args.is_empty() && l.typed.is_none(), "{:?}", l.args);
        let aider = AgentKind::from_id("aider").unwrap();
        assert!(aider.launch(&settings(aider), "default", Effort::Default, Permission::Cli, "").typed.is_none());
    }

    #[test]
    fn resume_flags_go_where_the_cli_wants_them() {
        let extra = vec!["--settings".to_string(), "s.json".to_string()];
        let claude = AgentKind::CLAUDE_CODE;
        let l = claude.launch_with(&settings(claude), "default", Effort::Default, Permission::Cli, "more", &extra, Some("abc"));
        assert_eq!(l.args, vec!["--resume", "abc", "--settings", "s.json", "--", "more"]);
        let codex = AgentKind::CODEX;
        let l = codex.launch_with(&settings(codex), "default", Effort::Default, Permission::Cli, "more", &[], Some("abc"));
        assert_eq!(l.args, vec!["resume", "abc", "--", "more"]);
        // No resume flag: a fresh start.
        let aider = AgentKind::from_id("aider").unwrap();
        let l = aider.launch_with(&settings(aider), "default", Effort::Default, Permission::Cli, "more", &[], Some("abc"));
        assert!(l.args.is_empty());
    }

    #[test]
    fn agent_ids_round_trip_and_unknown_ids_fall_back() {
        let v = serde_json::to_string(&AgentKind::from_id("qwen_code").unwrap()).unwrap();
        assert_eq!(v, "\"qwen_code\"");
        let k: AgentKind = serde_json::from_str("\"antigravity\"").unwrap();
        assert_eq!(k, AgentKind::ANTIGRAVITY);
        let k: AgentKind = serde_json::from_str("\"from-the-future\"").unwrap();
        assert_eq!(k, AgentKind::CLAUDE_CODE);
    }

    /// Antigravity answers one-shot prompts through its print mode, read
    /// only, with the prompt fixed to the flag (agy takes the next argument
    /// as the prompt otherwise).
    #[test]
    fn antigravity_answers_in_print_mode() {
        assert!(answers_headless(AgentKind::ANTIGRAVITY) && answers_headless(AgentKind::CLAUDE_CODE));
        let args = antigravity_print_args("gemini-3-pro", &["--sandbox".into()], "List the --mode flags");
        assert_eq!(args, ["--mode", "plan", "--model", "gemini-3-pro", "--sandbox", "--print=List the --mode flags"]);
        assert_eq!(antigravity_print_args("default", &[], "hi"), ["--mode", "plan", "--print=hi"]);
        let opencode = AgentKind::from_id("opencode").unwrap();
        assert!(answers_headless(opencode));
        assert_eq!(opencode_run_args("anthropic/claude-sonnet-5", &[]), ["run", "--agent", "plan", "--archived", "--model", "anthropic/claude-sonnet-5"]);
        assert_eq!(opencode_run_args("default", &[]), ["run", "--agent", "plan", "--archived"]);
    }
}
