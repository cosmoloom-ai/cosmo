//! AI Provider Accounts for Claude Code, Codex and Antigravity.
//!
//! - **Add Account** makes a separate, isolated account: its own login
//!   store under `<cosmo config>/accounts/<provider>/<id>/home`, which a
//!   launch points the agent at (`CLAUDE_CONFIG_DIR` for Claude,
//!   `CODEX_HOME` for Codex, `HOME` for Antigravity: see [`launch_env`]).
//!   The account signs in there with the agent's own login (`claude auth
//!   login`, `codex login`, `agy login`, see [`crate::agent_auth`]) in
//!   Cosmo's sign-in panel, so adding one never signs another out.
//!   Cosmo never reads, copies or moves credentials: each home's login
//!   files are written by the agent itself and stay where it wrote them.
//! - **System default** is the normal login (`~/.claude`, `~/.codex`,
//!   `~/.gemini`, or what `CLAUDE_CONFIG_DIR` / `CODEX_HOME` say); it is
//!   never changed.
//! - **Conversations are shared**: an account's home links the default
//!   folder's conversation records (Claude's `projects`, Codex's
//!   `sessions`, Antigravity's `brain` and `conversations`, the prompt
//!   histories), so a conversation started on one account goes on on
//!   another, which reads everything it had (see [`prepare_home`]).
//! - The **active** account of a provider is used by new sessions; a
//!   session keeps the account it started with, and the chat can move it
//!   to another one ([`crate::orchestrator::Orchestrator::switch_account`]).
//!   Two sessions can run on two accounts side by side.
//! - **Switch accounts automatically** (off by default): when
//!   a session stops on a confirmed usage limit, that account cools down
//!   until its reset and the next eligible saved account becomes active
//!   ([`Accounts::next_lane`]); the limited session moves to it and goes on.
//! - A new Claude home also shares the default folder's directories
//!   (commands, skills, agents, plugins…) through links, and imports its
//!   `CLAUDE.md` (`@~/.claude/CLAUDE.md`); files that may hold secrets or
//!   per-login state (`settings.json`, `.claude.json`, `.credentials.json`)
//!   are not shared. A Codex home gets a copy of the default `config.toml`
//!   before each launch (config mirror), with its login kept in its own
//!   `auth.json`; `auth.json` itself never is copied.
//! - Antigravity keeps its login in the system keychain under one fixed
//!   name, so an account gets a home folder of its own: every entry of the
//!   user's home is linked in except `.gemini` (rebuilt with its shared
//!   parts linked) and, on macOS, `Library/Keychains`. With no keychain to
//!   reach, `agy` keeps that account's login in a file under it. Not on
//!   Windows, whose credential store does not follow the home folder.

use crate::providers::AgentKind;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// A provider whose accounts Cosmo can keep apart.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    #[default]
    Claude,
    Codex,
    Antigravity,
}

impl Provider {
    pub const ALL: [Provider; 3] = [Provider::Claude, Provider::Codex, Provider::Antigravity];

    /// The providers whose accounts can be kept apart on this system.
    pub fn here() -> impl Iterator<Item = Provider> {
        Provider::ALL.into_iter().filter(|p| p.available())
    }

    /// Antigravity's login does not follow the home folder on Windows.
    pub fn available(self) -> bool {
        !(self == Provider::Antigravity && cfg!(windows))
    }

    pub fn of(kind: AgentKind) -> Option<Provider> {
        match kind {
            AgentKind::CLAUDE_CODE => Some(Provider::Claude),
            AgentKind::CODEX => Some(Provider::Codex),
            AgentKind::ANTIGRAVITY => Some(Provider::Antigravity).filter(|p| p.available()),
            _ => None,
        }
    }

    pub fn agent(self) -> AgentKind {
        match self {
            Provider::Claude => AgentKind::CLAUDE_CODE,
            Provider::Codex => AgentKind::CODEX,
            Provider::Antigravity => AgentKind::ANTIGRAVITY,
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Provider::Claude => "claude",
            Provider::Codex => "codex",
            Provider::Antigravity => "antigravity",
        }
    }

    /// The variable that points the agent at its login store.
    pub fn env_var(self) -> &'static str {
        match self {
            Provider::Claude => "CLAUDE_CONFIG_DIR",
            Provider::Codex => "CODEX_HOME",
            Provider::Antigravity => "HOME",
        }
    }

    /// The normal login's folder (System default): the folder an account's
    /// home stands in for (for Antigravity the user's home itself).
    pub fn system_home(self) -> PathBuf {
        match self {
            Provider::Claude => crate::session::claude::config_dir(),
            Provider::Codex => std::env::var_os("CODEX_HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| crate::home::dir_or_default().join(".codex")),
            Provider::Antigravity => crate::home::dir_or_default(),
        }
    }

    /// The agent's own login, run in a terminal with [`Provider::env_var`]
    /// set to the account's home (sign-in commands).
    pub fn login_args(self) -> &'static [&'static str] {
        match self {
            Provider::Claude => &["auth", "login", "--claudeai"],
            Provider::Codex => &["login"],
            Provider::Antigravity => &["login"],
        }
    }
}

/// One saved account.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Account {
    pub id: String,
    pub provider: Provider,
    /// The name the user gave it (an email once Claude reports one).
    pub label: String,
    /// Unix seconds when it was added.
    pub added: i64,
}

/// Saved accounts and which one each provider uses
/// (`<cosmo config>/accounts.json`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Accounts {
    pub list: Vec<Account>,
    /// The active saved account per provider; missing = System default.
    pub active: BTreeMap<Provider, String>,
    /// "Switch accounts automatically" (off until the user turns it on).
    pub auto_switch: bool,
    /// Lane ([`lane_key`]) → Unix seconds until which it is on a usage limit.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub cooldowns: BTreeMap<String, i64>,
}

/// A usage limit with no known reset keeps its account out this long.
pub const DEFAULT_COOLDOWN_SECS: i64 = 5 * 60 * 60;

/// `claude:system` or `claude:<id>`.
pub fn lane_key(provider: Provider, account: Option<&str>) -> String {
    format!("{}:{}", provider.key(), account.unwrap_or("system"))
}

impl Accounts {
    pub fn of(&self, provider: Provider) -> impl Iterator<Item = &Account> {
        self.list.iter().filter(move |a| a.provider == provider)
    }

    pub fn get(&self, id: &str) -> Option<&Account> {
        self.list.iter().find(|a| a.id == id)
    }

    /// The account new sessions of `provider` use (`None`: System default).
    pub fn active(&self, provider: Provider) -> Option<&Account> {
        self.active.get(&provider).and_then(|id| self.get(id)).filter(|a| a.provider == provider)
    }

    pub fn set_active(&mut self, provider: Provider, id: Option<&str>) {
        match id.filter(|id| self.get(id).is_some_and(|a| a.provider == provider)) {
            Some(id) => {
                self.active.insert(provider, id.to_string());
            }
            None => {
                self.active.remove(&provider);
            }
        }
    }

    /// Add an account (its home is made by [`prepare_home`]).
    pub fn add(&mut self, provider: Provider, label: &str) -> Account {
        let n = self.of(provider).count() + 1;
        let label = if label.trim().is_empty() { format!("{} {n}", provider_label(provider)) } else { label.trim().to_string() };
        let account = Account { id: crate::model::new_id("acct").replace('-', "_"), provider, label, added: crate::model::now() };
        self.list.push(account.clone());
        account
    }

    /// Forget an account; the provider goes back to System default if it was active.
    pub fn remove(&mut self, id: &str) -> Option<Account> {
        let ix = self.list.iter().position(|a| a.id == id)?;
        let a = self.list.remove(ix);
        if self.active.get(&a.provider).is_some_and(|x| x == id) {
            self.active.remove(&a.provider);
        }
        self.cooldowns.remove(&lane_key(a.provider, Some(id)));
        Some(a)
    }

    pub fn rename(&mut self, id: &str, label: &str) {
        if let Some(a) = self.list.iter_mut().find(|a| a.id == id)
            && !label.trim().is_empty()
        {
            a.label = label.trim().to_string();
        }
    }

    /// A lane hit a usage limit: kept out until `until` (Unix seconds).
    pub fn cool_down(&mut self, provider: Provider, account: Option<&str>, until: i64) {
        self.cooldowns.insert(lane_key(provider, account), until);
    }

    pub fn cooling(&self, provider: Provider, account: Option<&str>, now: i64) -> bool {
        self.cooldowns.get(&lane_key(provider, account)).is_some_and(|until| *until > now)
    }

    /// The next eligible lane after `current` (System default first, then
    /// the saved accounts in the order they were added), skipping lanes
    /// still on a usage limit. `None` when no other lane is free, or there
    /// is no saved account at all (switching is only between saved ones
    /// and the System default when there are some).
    pub fn next_lane(&self, provider: Provider, current: Option<&str>, now: i64) -> Option<Option<String>> {
        let saved: Vec<&str> = self.of(provider).map(|a| a.id.as_str()).collect();
        if saved.is_empty() {
            return None;
        }
        let lanes: Vec<Option<&str>> = std::iter::once(None).chain(saved.into_iter().map(Some)).collect();
        let at = lanes.iter().position(|l| *l == current).unwrap_or(0);
        (1..lanes.len()).map(|k| lanes[(at + k) % lanes.len()]).find(|l| !self.cooling(provider, *l, now)).map(|l| l.map(str::to_string))
    }

    /// Drop cooldowns that are over.
    pub fn prune(&mut self, now: i64) {
        self.cooldowns.retain(|_, until| *until > now);
    }
}

pub fn provider_label(p: Provider) -> &'static str {
    match p {
        Provider::Claude => "Claude",
        Provider::Codex => "Codex",
        Provider::Antigravity => "Antigravity",
    }
}

// ---- where accounts live ------------------------------------------------------

/// `<cosmo config>/accounts`.
pub fn root() -> PathBuf {
    crate::config::AppConfig::dir().join("accounts")
}

fn file() -> PathBuf {
    crate::config::AppConfig::dir().join("accounts.json")
}

/// The isolated config folder of an account under `root`.
pub fn home_in(root: &Path, account: &Account) -> PathBuf {
    root.join(account.provider.key()).join(&account.id).join("home")
}

pub fn home(account: &Account) -> PathBuf {
    home_in(&root(), account)
}

/// The config folder a session of `provider` uses with `account`
/// (`None` or an account that is gone: the System default's).
pub fn home_for(provider: Provider, account: Option<&str>) -> PathBuf {
    match account.and_then(|id| get().get(id).cloned()) {
        Some(a) => home(&a),
        None => provider.system_home(),
    }
}

/// The environment a launch of `agent` under `account` gets: the login
/// store variable for a saved account, nothing for the System default.
pub fn launch_env(agent: AgentKind, account: Option<&str>) -> Vec<(String, String)> {
    let Some(provider) = Provider::of(agent) else { return vec![] };
    let Some(a) = account.and_then(|id| get().get(id).cloned()).filter(|a| a.provider == provider) else { return vec![] };
    env_for(provider, &home(&a))
}

/// The variables that point `provider` at the account home `home`.
pub fn env_for(provider: Provider, home: &Path) -> Vec<(String, String)> {
    let mut env = vec![(provider.env_var().to_string(), home.display().to_string())];
    if provider == Provider::Antigravity && cfg!(target_os = "linux") {
        // The Secret Service is reached over the session bus whatever the
        // home folder: without it `agy` keeps the login in the home.
        env.push(("DBUS_SESSION_BUS_ADDRESS".into(), format!("unix:path={}", home.join(".no-session-bus").display())));
    }
    env
}

static CACHE: Mutex<Option<Arc<Accounts>>> = Mutex::new(None);

/// The saved accounts (read once, then kept in memory; every change in
/// this process goes through [`update`]). Shared, not copied: the chat's
/// composer asks on every draw.
pub fn get() -> Arc<Accounts> {
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    c.get_or_insert_with(|| Arc::new(crate::store::read_json(&file()))).clone()
}

/// Change the saved accounts (under the file's lock) and keep the copy in memory.
pub fn update<R>(f: impl FnOnce(&mut Accounts) -> R) -> anyhow::Result<R> {
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = None;
    let mut fresh = Accounts::default();
    crate::store::update_json(&file(), |a: &mut Accounts| {
        out = Some(f(a));
        fresh = a.clone();
    })?;
    *c = Some(Arc::new(fresh));
    out.ok_or_else(|| anyhow::anyhow!("accounts not updated"))
}

// ---- homes ------------------------------------------------------------------------

/// Entries of the default Claude folder that stay with each login
/// (runtime state and unshared names): never linked.
const CLAUDE_PRIVATE: &[&str] = &[
    "sessions",
    "statsig",
    "shell-snapshots",
    "ide",
    "logs",
    "debug",
    "cache",
    "backups",
    "downloads",
    "image-cache",
    "paste-cache",
    "session-env",
    "state",
    "telemetry",
    "teams",
    "tasks",
    "usage-data",
    "local",
    "remote",
    "jobs",
    "traces",
    "uploads",
    "scratch",
    "daemon",
    "chrome",
    "bridge-spawn",
    "api-dumps",
    "ccr",
    "feedback",
    "feedback-bundles",
    "file-transfers",
    "local-settings",
    "mcp-discovery-cache",
    "mcp-skill-archives",
    "project-settings",
    "remote-control",
    "seed-admin",
    "shares",
    "startup-perf",
    "storage-v2",
    "systemd",
    "dump-prompts",
];

/// What every account shares with the default folder so a conversation
/// goes on on another account: folders, then files (`true`: made, empty,
/// when the default folder has none yet, so every account writes to it;
/// `false`: linked only when it is there).
struct Shared {
    dirs: &'static [(&'static str, bool)],
    files: &'static [(&'static str, bool)],
}

/// Claude's conversations (`projects`), the files Rewind restores, its
/// to-do lists and plans, and the prompt history.
const CLAUDE_SHARED: Shared = Shared { dirs: &[("projects", true), ("file-history", true), ("todos", true), ("plans", true)], files: &[("history.jsonl", true)] };

/// Codex's conversations, prompts, rules and skills, and the prompt history.
const CODEX_SHARED: Shared = Shared {
    dirs: &[("sessions", true), ("archived_sessions", true), ("prompts", false), ("rules", false), ("skills", false)],
    files: &[("history.jsonl", true), ("AGENTS.md", false)],
};

/// Antigravity's own folder (`~/.gemini/antigravity-cli`): conversations and
/// their summaries' sources, the prompt history, settings (trusted
/// folders, model), skills, MCP servers, plugins and its runtime parts.
/// The rest (daemon, presence, caches, logs and the login) stays apart.
const AGY_SHARED: Shared = Shared {
    dirs: &[
        ("brain", true),
        ("conversations", true),
        ("annotations", false),
        ("implicit", false),
        ("skills", false),
        ("mcp", false),
        ("builtin", false),
        ("bin", false),
        ("plugin_data", false),
        ("plugin_cli_shims", false),
    ],
    files: &[("history.jsonl", true), ("settings.json", false)],
};

/// Make an account's home (see the module notes): Claude's shares the
/// default folder's directories and conversations and imports its memory,
/// Codex's its conversations, Antigravity's is a home folder of its own.
/// Never copies a file that may hold a login.
pub fn prepare_home(account: &Account, home: &Path, system_home: &Path) -> anyhow::Result<()> {
    std::fs::create_dir_all(home)?;
    match account.provider {
        Provider::Claude => prepare_claude_home(home, system_home),
        Provider::Codex => share_all(&CODEX_SHARED, system_home, home),
        Provider::Antigravity => prepare_antigravity_home(home, system_home),
    }
}

fn prepare_claude_home(home: &Path, system_home: &Path) -> anyhow::Result<()> {
    share_all(&CLAUDE_SHARED, system_home, home)?;
    if let Ok(rd) = std::fs::read_dir(system_home) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            let shared = !name.starts_with('.') && !name.starts_with("daemon") && !name.starts_with("agent-memory") && !CLAUDE_PRIVATE.contains(&name.as_str());
            if !shared || !e.path().is_dir() {
                continue;
            }
            let target = home.join(&name);
            if target.exists() || target.symlink_metadata().is_ok() {
                continue;
            }
            if let Err(err) = link_dir(&e.path(), &target) {
                crate::store::log_warn(&format!("account home: could not link {name}: {err:#}"));
            }
        }
    }
    let memory = home.join("CLAUDE.md");
    if system_home.join("CLAUDE.md").is_file() && !memory.exists() {
        // The default memory is imported instead of copied, so edits
        // there reach every account.
        let import = if same_dir(system_home, &crate::home::dir_or_default().join(".claude")) {
            "@~/.claude/CLAUDE.md\n".to_string()
        } else {
            format!("@{}\n", system_home.join("CLAUDE.md").display().to_string().replace('\\', "/"))
        };
        std::fs::write(memory, import)?;
    }
    Ok(())
}

/// An Antigravity account's home folder: the user's home (`user_home`)
/// linked in entry by entry, except `.gemini`, rebuilt with its shared
/// parts linked, and on macOS `Library/Keychains` (the keychain `agy`
/// would keep the login in, under a name every account would share).
/// Run before each launch: entries new in the user's home are added.
fn prepare_antigravity_home(home: &Path, user_home: &Path) -> anyhow::Result<()> {
    let mac = cfg!(target_os = "macos");
    link_entries(user_home, home, if mac { &[".gemini", "Library"] } else { &[".gemini"] });
    if mac {
        let lib = home.join("Library");
        std::fs::create_dir_all(&lib)?;
        link_entries(&user_home.join("Library"), &lib, &["Keychains"]);
    }
    let gemini = home.join(".gemini");
    std::fs::create_dir_all(&gemini)?;
    link_entries(&user_home.join(".gemini"), &gemini, &["antigravity-cli"]);
    let own = gemini.join("antigravity-cli");
    std::fs::create_dir_all(&own)?;
    share_all(&AGY_SHARED, &user_home.join(".gemini").join("antigravity-cli"), &own)
}

/// Link every entry of `from` into `to` but `except` (one already there,
/// a link or not, is left as it is).
fn link_entries(from: &Path, to: &Path, except: &[&str]) {
    let Ok(rd) = std::fs::read_dir(from) else { return };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let target = to.join(&name);
        if except.contains(&name.as_str()) || target.symlink_metadata().is_ok() {
            continue;
        }
        let made = if e.path().is_dir() { link_dir(&e.path(), &target) } else { link_file(&e.path(), &target) };
        if let Err(err) = made {
            crate::store::log_warn(&format!("account home: could not link {name}: {err:#}"));
        }
    }
}

fn share_all(shared: &Shared, system: &Path, home: &Path) -> anyhow::Result<()> {
    for (name, create) in shared.dirs {
        if !create && !system.join(name).is_dir() {
            continue;
        }
        if let Err(e) = share_dir(system, home, name) {
            crate::store::log_warn(&format!("account home: {name} not shared: {e:#}"));
        }
    }
    for (name, create) in shared.files {
        if let Err(e) = share_file(system, home, name, *create) {
            crate::store::log_warn(&format!("account home: {name} not shared: {e:#}"));
        }
    }
    Ok(())
}

fn is_link(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) || is_junction(p)
}

/// Link the default folder's `name` folder into the account's home (made
/// first when missing). An account folder of that name from before
/// conversations were shared is moved into it first; a file whose name is
/// taken there stays in the account folder, which is then not linked.
fn share_dir(system: &Path, home: &Path, name: &str) -> anyhow::Result<()> {
    let (source, target) = (system.join(name), home.join(name));
    if is_link(&target) {
        return Ok(());
    }
    std::fs::create_dir_all(&source)?;
    if target.is_dir() {
        merge_into(&target, &source)?;
        let _ = std::fs::remove_dir(&target);
        if target.exists() {
            anyhow::bail!("some of its files have the same names as the default folder's");
        }
    } else if target.symlink_metadata().is_ok() {
        anyhow::bail!("a file is in the way");
    }
    link_dir(&source, &target)
}

/// Link the default folder's file `name` into the account's home (an
/// empty one made first when `create`). A history the account kept by
/// itself is added to the shared one first. Not on Windows, where a file
/// link needs a privilege.
fn share_file(system: &Path, home: &Path, name: &str, create: bool) -> anyhow::Result<()> {
    if cfg!(windows) {
        return Ok(());
    }
    let (source, target) = (system.join(name), home.join(name));
    if is_link(&target) {
        return Ok(());
    }
    if !source.exists() {
        if !create {
            return Ok(());
        }
        std::fs::create_dir_all(system)?;
        std::fs::OpenOptions::new().create(true).append(true).open(&source)?;
    }
    if target.is_file() {
        if !name.ends_with(".jsonl") {
            // The account's own copy of a setting stays its own.
            return Ok(());
        }
        let mut own = std::fs::read(&target)?;
        if !own.is_empty() {
            if !own.ends_with(b"\n") {
                own.push(b'\n');
            }
            use std::io::Write;
            std::fs::OpenOptions::new().append(true).open(&source)?.write_all(&own)?;
        }
        std::fs::remove_file(&target)?;
    }
    link_file(&source, &target)
}

/// Move what `from` holds into `to`, folder by folder; a file whose name
/// is taken in `to` stays where it is.
fn merge_into(from: &Path, to: &Path) -> anyhow::Result<()> {
    for e in std::fs::read_dir(from)?.flatten() {
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if src.is_dir() && !is_link(&src) {
            std::fs::create_dir_all(&dst)?;
            merge_into(&src, &dst)?;
            let _ = std::fs::remove_dir(&src);
        } else if dst.symlink_metadata().is_err() && std::fs::rename(&src, &dst).is_err() {
            std::fs::copy(&src, &dst)?;
            std::fs::remove_file(&src)?;
        }
    }
    Ok(())
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    n(a) == n(b)
}

/// A directory link: a junction on Windows (no privilege needed), a
/// symbolic link elsewhere.
fn link_dir(source: &Path, target: &Path) -> anyhow::Result<()> {
    #[cfg(windows)]
    {
        let out = crate::process::command("cmd").args(["/C", "mklink", "/J"]).arg(target).arg(source).output()?;
        if !out.status.success() {
            anyhow::bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
        }
        Ok(())
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, target)?;
        Ok(())
    }
}

/// A file link (unix only: Windows needs a privilege for one).
fn link_file(source: &Path, target: &Path) -> anyhow::Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(source, target)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (source, target);
        anyhow::bail!("file links are not made here")
    }
}

/// Before a Codex launch under a saved account: the default `config.toml`
/// mirrored into its home (the last good copy stays when the source
/// is missing or empty), with the login kept in the home's own
/// `auth.json` (`cli_auth_credentials_store = "file"`), never in the
/// system keyring every account would share.
pub fn mirror_codex_config(system_home: &Path, home: &Path) {
    let dst = home.join("config.toml");
    let text = match std::fs::read_to_string(system_home.join("config.toml")).ok().filter(|t| !t.trim().is_empty()) {
        Some(t) => codex_file_store(&t),
        None if dst.is_file() => return,
        None => codex_file_store(""),
    };
    if std::fs::read_to_string(&dst).ok().as_deref() != Some(text.as_str()) {
        let _ = std::fs::create_dir_all(home);
        if let Err(e) = crate::store::write_atomic(&dst, text.as_bytes()) {
            crate::store::log_warn(&format!("account home: config.toml not mirrored: {e:#}"));
        }
    }
}

/// `config` with Codex's login store set to the home's own file (a
/// top-level key: replaced where it stands, else put first).
fn codex_file_store(config: &str) -> String {
    const LINE: &str = "cli_auth_credentials_store = \"file\"";
    let mut out = String::new();
    let (mut table, mut done) = (false, false);
    for line in config.lines() {
        let t = line.trim_start();
        table |= t.starts_with('[');
        let key = t.strip_prefix("cli_auth_credentials_store").is_some_and(|rest| rest.trim_start().starts_with('='));
        out.push_str(if !table && key { LINE } else { line });
        out.push('\n');
        done |= !table && key;
    }
    if done { out } else { format!("{LINE}\n{out}") }
}

/// Remove an account's folder. Links to shared folders (at any depth:
/// an Antigravity home has them inside its own folders) are removed as
/// links first, so nothing they point at is touched.
pub fn delete_home(home: &Path) -> anyhow::Result<()> {
    unlink_tree(home)?;
    // The account folder is `<id>/home`: remove `<id>`.
    let dir = home.parent().filter(|p| p.file_name().is_some()).unwrap_or(home);
    if dir.exists() {
        std::fs::remove_dir_all(dir)?;
    }
    Ok(())
}

/// Remove every link under `dir`, never following one.
fn unlink_tree(dir: &Path) -> anyhow::Result<()> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Ok(()) };
    for e in rd.flatten() {
        let p = e.path();
        if is_link(&p) {
            // A junction or directory symlink goes with remove_dir; a file symlink with remove_file.
            if std::fs::remove_dir(&p).is_err() {
                std::fs::remove_file(&p)?;
            }
        } else if p.is_dir() {
            unlink_tree(&p)?;
        }
    }
    Ok(())
}

#[cfg(windows)]
fn is_junction(p: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    p.symlink_metadata().map(|m| m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0).unwrap_or(false)
}

#[cfg(not(windows))]
fn is_junction(_: &Path) -> bool {
    false
}

/// Whether the account has signed in, by the files its agent writes there
/// (their presence only; never their contents): Claude's
/// `.credentials.json` (Windows, Linux) or its account record in
/// `.claude.json` (macOS keeps the token in the keychain); Codex's
/// `auth.json`. Antigravity names no file: its last status check
/// (`agy login --status`, [`crate::agent_auth::refresh`]) says.
pub fn signed_in(account: &Account, home: &Path) -> bool {
    match account.provider {
        Provider::Claude => home.join(".credentials.json").is_file() || claude_email(home).is_some(),
        Provider::Codex => home.join("auth.json").is_file(),
        Provider::Antigravity => crate::agent_auth::cached(AgentKind::ANTIGRAVITY, Some(&account.id)).is_some_and(|s| s.state == crate::agent_auth::AuthState::SignedIn),
    }
}

/// The email Claude records for the signed-in account (`oauthAccount` in
/// the account's own `.claude.json`, which holds no token).
pub fn claude_email(home: &Path) -> Option<String> {
    let text = std::fs::read_to_string(home.join(".claude.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v["oauthAccount"]["emailAddress"].as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

/// The line typed into a terminal to sign `provider` in to the account
/// whose home is `home`, for the user's `shell` (the variable set for that
/// command: PowerShell, cmd, or a POSIX shell through `env`).
pub fn login_line(provider: Provider, program: &str, home: &Path, shell: &str) -> String {
    let name = Path::new(shell).file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let var = provider.env_var();
    let args = provider.login_args().join(" ");
    let home = home.display().to_string();
    if name.contains("pwsh") || name.contains("powershell") {
        format!("$env:{var}='{}'; & '{}' {args}", home.replace('\'', "''"), program.replace('\'', "''"))
    } else if name == "cmd" {
        format!("set \"{var}={home}\" && \"{program}\" {args}")
    } else {
        let q = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
        format!("env {var}={} {} {args}", q(&home), q(program))
    }
}

// ---- moving a conversation ---------------------------------------------------------

/// Where `source` (a session file under `from`) sits under `to`: the same
/// path relative to the config folder. `None` when it is not under `from`.
pub fn moved_path(source: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    let rel = source.strip_prefix(from).ok()?;
    Some(to.join(rel))
}

/// Copy a conversation file into another account's folder so the agent
/// can resume it there. An existing copy is kept.
pub fn carry_conversation(source: &Path, from: &Path, to: &Path) -> anyhow::Result<PathBuf> {
    let dest = moved_path(source, from, to).ok_or_else(|| anyhow::anyhow!("{} is not under {}", source.display(), from.display()))?;
    if !dest.is_file() {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(source, &dest)?;
    }
    Ok(dest)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-accounts-{name}-{}", crate::session::new_uuid()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn active_and_lanes() {
        let mut a = Accounts::default();
        assert!(a.active(Provider::Claude).is_none());
        assert_eq!(a.next_lane(Provider::Claude, None, 0), None, "no saved account: nothing to switch to");
        let one = a.add(Provider::Claude, "");
        let two = a.add(Provider::Claude, "work");
        let cx = a.add(Provider::Codex, "");
        assert_eq!(one.label, "Claude 1");
        assert_eq!(two.label, "work");
        a.set_active(Provider::Claude, Some(&cx.id));
        assert!(a.active(Provider::Claude).is_none(), "an account of another provider is never active");
        a.set_active(Provider::Claude, Some(&one.id));
        assert_eq!(a.active(Provider::Claude).map(|x| x.id.clone()), Some(one.id.clone()));
        // System → one → two → System, skipping lanes on a limit.
        assert_eq!(a.next_lane(Provider::Claude, None, 100), Some(Some(one.id.clone())));
        assert_eq!(a.next_lane(Provider::Claude, Some(&one.id), 100), Some(Some(two.id.clone())));
        assert_eq!(a.next_lane(Provider::Claude, Some(&two.id), 100), Some(None));
        a.cool_down(Provider::Claude, None, 200);
        assert_eq!(a.next_lane(Provider::Claude, Some(&two.id), 100), Some(Some(one.id.clone())));
        a.cool_down(Provider::Claude, Some(&one.id), 200);
        assert_eq!(a.next_lane(Provider::Claude, Some(&two.id), 100), None, "every other lane is on a limit");
        assert_eq!(a.next_lane(Provider::Claude, Some(&two.id), 300), Some(None), "limits end");
        a.prune(300);
        assert!(a.cooldowns.is_empty());
        a.remove(&one.id);
        assert!(a.active(Provider::Claude).is_none(), "removing the active account goes back to System default");
    }

    #[test]
    fn homes_are_isolated_per_account() {
        let root = temp("root");
        let mut a = Accounts::default();
        let c1 = a.add(Provider::Claude, "");
        let c2 = a.add(Provider::Claude, "");
        let x = a.add(Provider::Codex, "");
        let (h1, h2, hx) = (home_in(&root, &c1), home_in(&root, &c2), home_in(&root, &x));
        assert_ne!(h1, h2);
        assert!(h1.starts_with(root.join("claude")) && hx.starts_with(root.join("codex")));
        // A default Claude folder with shared and private parts.
        let sys = temp("sys");
        std::fs::create_dir_all(sys.join("commands")).unwrap();
        std::fs::write(sys.join("commands").join("fix.md"), "Fix it").unwrap();
        std::fs::create_dir_all(sys.join("projects").join("p")).unwrap();
        std::fs::write(sys.join(".credentials.json"), "{}").unwrap();
        std::fs::write(sys.join("settings.json"), "{}").unwrap();
        std::fs::write(sys.join("CLAUDE.md"), "be nice").unwrap();
        prepare_home(&c1, &h1, &sys).unwrap();
        assert!(h1.join("commands").join("fix.md").is_file(), "shared folders are linked in");
        assert!(h1.join("projects").join("p").is_dir(), "conversations are shared");
        assert!(!h1.join(".credentials.json").exists(), "a login is never copied");
        assert!(!h1.join("settings.json").exists());
        assert!(std::fs::read_to_string(h1.join("CLAUDE.md")).unwrap().starts_with('@'), "memory is imported, not copied");
        assert!(!signed_in(&c1, &h1));
        // The account's own login lands in its own home only.
        std::fs::write(h1.join(".credentials.json"), "{}").unwrap();
        assert!(signed_in(&c1, &h1));
        prepare_home(&c2, &h2, &sys).unwrap();
        assert!(!signed_in(&c2, &h2));
        // Codex: config mirrored, never auth.
        let sysx = temp("sysx");
        std::fs::write(sysx.join("config.toml"), "model = \"gpt-5\"\n").unwrap();
        std::fs::write(sysx.join("auth.json"), "{}").unwrap();
        prepare_home(&x, &hx, &sysx).unwrap();
        mirror_codex_config(&sysx, &hx);
        assert_eq!(std::fs::read_to_string(hx.join("config.toml")).unwrap(), "cli_auth_credentials_store = \"file\"\nmodel = \"gpt-5\"\n");
        assert!(!hx.join("auth.json").exists());
        assert!(!signed_in(&x, &hx));
        // Removing an account removes its folder, not what its links point at.
        delete_home(&h1).unwrap();
        assert!(!h1.exists());
        assert!(sys.join("commands").join("fix.md").is_file());
        assert!(h2.exists());
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&sys);
        let _ = std::fs::remove_dir_all(&sysx);
    }

    #[test]
    fn conversations_are_shared_and_older_ones_merged() {
        let root = temp("share");
        let sys = root.join("sys");
        let home = root.join("a").join("home");
        // An account from before sharing: its own conversations and history.
        std::fs::create_dir_all(home.join("projects").join("C--w")).unwrap();
        std::fs::write(home.join("projects").join("C--w").join("mine.jsonl"), "a\n").unwrap();
        std::fs::write(home.join("history.jsonl"), "{\"p\":1}\n").unwrap();
        std::fs::create_dir_all(sys.join("projects").join("C--w")).unwrap();
        std::fs::write(sys.join("projects").join("C--w").join("theirs.jsonl"), "b\n").unwrap();
        std::fs::write(sys.join("history.jsonl"), "{\"p\":0}\n").unwrap();
        let mut a = Accounts::default();
        let c = a.add(Provider::Claude, "");
        prepare_home(&c, &home, &sys).unwrap();
        assert!(is_link(&home.join("projects")), "the folder is a link now");
        assert_eq!(std::fs::read_to_string(sys.join("projects").join("C--w").join("mine.jsonl")).unwrap(), "a\n", "moved into the shared folder");
        assert!(home.join("projects").join("C--w").join("theirs.jsonl").is_file(), "the default's are read through it");
        if cfg!(unix) {
            assert!(is_link(&home.join("history.jsonl")));
            assert_eq!(std::fs::read_to_string(sys.join("history.jsonl")).unwrap(), "{\"p\":0}\n{\"p\":1}\n");
        }
        // Run again: nothing changes.
        prepare_home(&c, &home, &sys).unwrap();
        assert!(is_link(&home.join("projects")));
        // Codex: sessions shared, the login file never.
        let (xs, xh) = (root.join("xsys"), root.join("xhome"));
        std::fs::create_dir_all(xs.join("sessions").join("2026")).unwrap();
        std::fs::write(xs.join("auth.json"), "{}").unwrap();
        let x = a.add(Provider::Codex, "");
        prepare_home(&x, &xh, &xs).unwrap();
        assert!(xh.join("sessions").join("2026").is_dir());
        assert!(!xh.join("auth.json").exists());
        delete_home(&home).unwrap();
        assert!(sys.join("projects").join("C--w").join("theirs.jsonl").is_file(), "removing an account keeps the shared conversations");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn an_antigravity_home_links_the_users_home_but_its_login() {
        let root = temp("agy");
        let user = root.join("user");
        let home = root.join("acct").join("home");
        std::fs::create_dir_all(user.join(".ssh")).unwrap();
        std::fs::write(user.join(".gitconfig"), "[user]").unwrap();
        std::fs::create_dir_all(user.join("Library").join("Keychains")).unwrap();
        std::fs::create_dir_all(user.join("Library").join("Caches")).unwrap();
        std::fs::create_dir_all(user.join(".gemini").join("config")).unwrap();
        let own = user.join(".gemini").join("antigravity-cli");
        std::fs::create_dir_all(own.join("brain").join("c1")).unwrap();
        std::fs::create_dir_all(own.join("daemon")).unwrap();
        std::fs::write(own.join("settings.json"), "{}").unwrap();
        let mut a = Accounts::default();
        let g = a.add(Provider::Antigravity, "");
        prepare_home(&g, &home, &user).unwrap();
        assert!(is_link(&home.join(".ssh")) && is_link(&home.join(".gitconfig")), "the home's entries are linked");
        assert!(!is_link(&home.join(".gemini")) && is_link(&home.join(".gemini").join("config")));
        let agy = home.join(".gemini").join("antigravity-cli");
        assert!(agy.join("brain").join("c1").is_dir(), "conversations are shared");
        assert!(is_link(&agy.join("settings.json")));
        assert!(!agy.join("daemon").exists(), "runtime state stays apart");
        if cfg!(target_os = "macos") {
            assert!(home.join("Library").join("Caches").is_dir());
            assert!(!home.join("Library").join("Keychains").exists(), "the keychain is never reached");
        }
        delete_home(&home).unwrap();
        assert!(own.join("brain").join("c1").is_dir() && user.join(".ssh").is_dir());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn codex_logins_stay_in_the_home() {
        assert_eq!(codex_file_store(""), "cli_auth_credentials_store = \"file\"\n");
        assert_eq!(codex_file_store("cli_auth_credentials_store = \"keyring\"\nmodel = \"x\"\n"), "cli_auth_credentials_store = \"file\"\nmodel = \"x\"\n");
        // A key of that name inside a table is another key.
        assert_eq!(codex_file_store("[t]\ncli_auth_credentials_store = 1\n"), "cli_auth_credentials_store = \"file\"\n[t]\ncli_auth_credentials_store = 1\n");
    }

    #[test]
    fn conversations_move_between_homes() {
        let (from, to) = (temp("from"), temp("to"));
        let src = from.join("projects").join("C--w").join("s1.jsonl");
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::write(&src, "{}\n").unwrap();
        let dest = carry_conversation(&src, &from, &to).unwrap();
        assert_eq!(dest, to.join("projects").join("C--w").join("s1.jsonl"));
        assert_eq!(std::fs::read_to_string(&dest).unwrap(), "{}\n");
        assert!(carry_conversation(&to.join("x.jsonl"), &from, &to).is_err());
        let _ = std::fs::remove_dir_all(&from);
        let _ = std::fs::remove_dir_all(&to);
    }

    #[test]
    fn login_lines_set_the_home_for_one_command() {
        let home = Path::new("/h/acct one");
        assert_eq!(login_line(Provider::Claude, "claude", home, "/bin/zsh"), "env CLAUDE_CONFIG_DIR='/h/acct one' 'claude' auth login --claudeai");
        assert_eq!(login_line(Provider::Codex, "codex", home, "C:/Windows/System32/cmd.exe"), "set \"CODEX_HOME=/h/acct one\" && \"codex\" login");
        assert_eq!(login_line(Provider::Codex, "codex", Path::new("C:/it's"), "pwsh.exe"), "$env:CODEX_HOME='C:/it''s'; & 'codex' login");
    }

    #[test]
    fn launch_env_names_the_home() {
        assert_eq!(Provider::Claude.env_var(), "CLAUDE_CONFIG_DIR");
        assert_eq!(Provider::Codex.env_var(), "CODEX_HOME");
        assert!(launch_env(AgentKind::CLAUDE_CODE, None).is_empty(), "System default adds nothing");
        let acct = update(|a| a.add(Provider::Codex, "x")).unwrap();
        let env = launch_env(AgentKind::CODEX, Some(&acct.id));
        let (k, v) = &env[0];
        assert_eq!(k, "CODEX_HOME");
        assert!(PathBuf::from(v).ends_with(PathBuf::from("codex").join(&acct.id).join("home")));
        assert!(launch_env(AgentKind::CLAUDE_CODE, Some(&acct.id)).is_empty(), "a Codex account never reaches Claude");
        update(|a| a.remove(&acct.id)).unwrap();
        if Provider::Antigravity.available() {
            assert_eq!(Provider::of(AgentKind::ANTIGRAVITY), Some(Provider::Antigravity));
            let home = Path::new("/h/agy");
            assert_eq!(env_for(Provider::Antigravity, home)[0], ("HOME".to_string(), "/h/agy".to_string()));
        }
    }
}
