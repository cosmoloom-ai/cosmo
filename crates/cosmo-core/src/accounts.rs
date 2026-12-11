//! AI Provider Accounts for Claude Code and Codex.
//!
//! - **Add Account** makes a separate, isolated account: its own config
//!   folder (`CLAUDE_CONFIG_DIR` for Claude, `CODEX_HOME` for Codex) under
//!   `<cosmo config>/accounts/<provider>/<id>/home`. The account signs in
//!   there with the agent's own login (`claude auth login`, `codex login`,
//!   see [`crate::agent_auth`]) in Cosmo's sign-in panel, so adding one
//!   never signs another out.
//!   Cosmo never reads, copies or moves credentials: each home's login
//!   files are written by the agent itself and stay where it wrote them.
//! - **System default** is the normal login (`~/.claude`, `~/.codex`, or
//!   what `CLAUDE_CONFIG_DIR` / `CODEX_HOME` say); it is never changed.
//! - The **active** account of a provider is used by new sessions; a
//!   session keeps the account it started with ("Terminal sessions
//!   already running keep their original account until restarted").
//! - **Switch accounts automatically** (off by default): when
//!   a session stops on a confirmed usage limit, that account cools down
//!   until its reset and the next eligible saved account becomes active
//!   ([`Accounts::next_lane`]); the limited session moves to it and goes on.
//! - A new Claude home shares the default folder's directories (commands,
//!   skills, agents, plugins…) through links, and imports its `CLAUDE.md`
//!   (`@~/.claude/CLAUDE.md`); files
//!   that may hold secrets or per-login state (`settings.json`,
//!   `.claude.json`, `.credentials.json`, history, projects) are not shared.
//!   A Codex home gets a copy of the default `config.toml` before each
//!   launch (config mirror); `auth.json` never is.

use crate::providers::AgentKind;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// A provider whose accounts Cosmo can keep apart.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    #[default]
    Claude,
    Codex,
}

impl Provider {
    pub const ALL: [Provider; 2] = [Provider::Claude, Provider::Codex];

    pub fn of(kind: AgentKind) -> Option<Provider> {
        match kind {
            AgentKind::CLAUDE_CODE => Some(Provider::Claude),
            AgentKind::CODEX => Some(Provider::Codex),
            _ => None,
        }
    }

    pub fn agent(self) -> AgentKind {
        match self {
            Provider::Claude => AgentKind::CLAUDE_CODE,
            Provider::Codex => AgentKind::CODEX,
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Provider::Claude => "claude",
            Provider::Codex => "codex",
        }
    }

    /// The variable that points the agent at its config folder.
    pub fn env_var(self) -> &'static str {
        match self {
            Provider::Claude => "CLAUDE_CONFIG_DIR",
            Provider::Codex => "CODEX_HOME",
        }
    }

    /// The normal login's folder (System default).
    pub fn system_home(self) -> PathBuf {
        match self {
            Provider::Claude => crate::session::claude::config_dir(),
            Provider::Codex => std::env::var_os("CODEX_HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".codex")),
        }
    }

    /// The agent's own login, run in a terminal with [`Provider::env_var`]
    /// set to the account's home (sign-in commands).
    pub fn login_args(self) -> &'static [&'static str] {
        match self {
            Provider::Claude => &["auth", "login", "--claudeai"],
            Provider::Codex => &["login"],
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

/// The environment a launch of `agent` under `account` gets: the config
/// folder variable for a saved account, nothing for the System default.
pub fn launch_env(agent: AgentKind, account: Option<&str>) -> Option<(String, String)> {
    let provider = Provider::of(agent)?;
    let a = get().get(account?).cloned().filter(|a| a.provider == provider)?;
    let home = home(&a);
    Some((provider.env_var().to_string(), home.display().to_string()))
}

static CACHE: Mutex<Option<Accounts>> = Mutex::new(None);

/// The saved accounts (read once, then kept in memory; every change in
/// this process goes through [`update`]).
pub fn get() -> Accounts {
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    c.get_or_insert_with(|| crate::store::read_json(&file())).clone()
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
    *c = Some(fresh);
    out.ok_or_else(|| anyhow::anyhow!("accounts not updated"))
}

// ---- homes ------------------------------------------------------------------------

/// Entries of the default Claude folder that stay with each login
/// (runtime state and unshared names): never linked.
const CLAUDE_PRIVATE: &[&str] = &[
    "projects", "sessions", "todos", "statsig", "shell-snapshots", "file-history", "ide", "logs", "debug", "cache", "plans", "history.jsonl", "backups",
    "downloads", "image-cache", "paste-cache", "session-env", "state", "telemetry", "teams", "tasks", "usage-data", "local", "remote", "jobs", "traces",
    "uploads", "scratch", "daemon", "chrome", "bridge-spawn", "api-dumps", "ccr", "feedback", "feedback-bundles", "file-transfers", "local-settings",
    "mcp-discovery-cache", "mcp-skill-archives", "project-settings", "remote-control", "seed-admin", "shares", "startup-perf", "storage-v2", "systemd",
    "dump-prompts",
];

/// Make an account's home: the folder, and for Claude the shared
/// directories of the default folder linked in and its memory imported.
/// Never copies a file that may hold a login.
pub fn prepare_home(account: &Account, home: &Path, system_home: &Path) -> anyhow::Result<()> {
    std::fs::create_dir_all(home)?;
    if account.provider != Provider::Claude {
        return Ok(());
    }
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
        let import = if same_dir(system_home, &dirs::home_dir().unwrap_or_default().join(".claude")) {
            "@~/.claude/CLAUDE.md\n".to_string()
        } else {
            format!("@{}\n", system_home.join("CLAUDE.md").display().to_string().replace('\\', "/"))
        };
        std::fs::write(memory, import)?;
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

/// Before a Codex launch under a saved account: the default `config.toml`
/// mirrored into its home (the last good copy stays when the source
/// is missing or empty).
pub fn mirror_codex_config(system_home: &Path, home: &Path) {
    let src = system_home.join("config.toml");
    let Ok(text) = std::fs::read(&src) else { return };
    if text.iter().all(u8::is_ascii_whitespace) {
        return;
    }
    let dst = home.join("config.toml");
    if std::fs::read(&dst).ok().as_deref() != Some(text.as_slice()) {
        let _ = std::fs::create_dir_all(home);
        if let Err(e) = crate::store::write_atomic(&dst, &text) {
            crate::store::log_warn(&format!("account home: config.toml not mirrored: {e:#}"));
        }
    }
}

/// Remove an account's folder. Links to shared folders are removed as
/// links first, so nothing they point at is touched.
pub fn delete_home(home: &Path) -> anyhow::Result<()> {
    if let Ok(rd) = std::fs::read_dir(home) {
        for e in rd.flatten() {
            let p = e.path();
            let link = p.symlink_metadata().map(|m| m.file_type().is_symlink() || is_junction(&p)).unwrap_or(false);
            if link {
                // A junction or directory symlink goes with remove_dir; a file symlink with remove_file.
                if std::fs::remove_dir(&p).is_err() {
                    std::fs::remove_file(&p)?;
                }
            }
        }
    }
    // The account folder is `<id>/home`: remove `<id>`.
    let dir = home.parent().filter(|p| p.file_name().is_some()).unwrap_or(home);
    if dir.exists() {
        std::fs::remove_dir_all(dir)?;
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
/// `auth.json`.
pub fn signed_in(account: &Account, home: &Path) -> bool {
    match account.provider {
        Provider::Claude => home.join(".credentials.json").is_file() || claude_email(home).is_some(),
        Provider::Codex => home.join("auth.json").is_file(),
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
        assert!(!h1.join("projects").exists(), "conversations stay with each login");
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
        assert_eq!(std::fs::read_to_string(hx.join("config.toml")).unwrap(), "model = \"gpt-5\"\n");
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
        assert!(launch_env(AgentKind::CLAUDE_CODE, None).is_none(), "System default adds nothing");
        let acct = update(|a| a.add(Provider::Codex, "x")).unwrap();
        let (k, v) = launch_env(AgentKind::CODEX, Some(&acct.id)).unwrap();
        assert_eq!(k, "CODEX_HOME");
        assert!(PathBuf::from(v).ends_with(PathBuf::from("codex").join(&acct.id).join("home")));
        assert!(launch_env(AgentKind::CLAUDE_CODE, Some(&acct.id)).is_none(), "a Codex account never reaches Claude");
        update(|a| a.remove(&acct.id)).unwrap();
    }
}
