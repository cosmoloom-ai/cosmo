//! MCP servers (Settings → MCP servers): one list per computer, set up
//! once and handed to every new agent session.
//!
//! - A server is a command Cosmo's agents start (stdio: program,
//!   arguments, environment) or a URL (streamable HTTP, with headers). SSE
//!   isn't spoken, so an SSE entry in an agent's config stays there.
//! - Each server can be switched off per agent, and limited to some
//!   workspaces ([`Workspaces`]).
//! - Secret values (environment and header values) are kept in the OS
//!   keychain ([`vault`]); the list holds only their names, and no agent
//!   config or command line ever carries them ([`launch`]).
//! - At launch an agent gets the servers on for it in that workspace, in
//!   the form its CLI takes for one run ([`launch`]). Changes apply to new
//!   sessions.
//! - Cosmo's own server ([`server`], `cosmo mcp serve`) is handed to every
//!   session too, unless Settings → MCP servers turns it off; it lets the
//!   agent use the app and the workspace's files as tools.
//! - Servers already set up in the agents' own configs can be copied or
//!   moved into the list ([`agent_configs`]); a repository's own files are
//!   shown read-only.

pub mod agent_configs;
pub mod bridge;
pub mod catalog;
pub mod launch;
pub mod paste;
pub mod server;

use crate::config::AppConfig;
use crate::providers::AgentKind;
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Longest server name.
const NAME_MAX: usize = 64;

fn name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '-' || c == '_'
}

/// A server name every agent config takes as a key (Codex's TOML
/// `mcp_servers.<name>` too): ASCII letters, digits, `-` and `_`, starting
/// with a letter or digit, at most 64 long.
pub fn valid_name(name: &str) -> bool {
    name.len() <= NAME_MAX && name.starts_with(|c: char| c.is_ascii_alphanumeric()) && name.chars().all(name_char)
}

/// The nearest valid name: other characters become single dashes, the
/// ends trimmed (`My Server.v2` → `My-Server-v2`); empty when nothing is left.
pub fn clean_name(raw: &str) -> String {
    let mut words: Vec<String> = Vec::new();
    let mut word = String::new();
    for c in raw.chars() {
        if name_char(c) {
            word.push(c);
        } else if !word.is_empty() {
            words.push(std::mem::take(&mut word));
        }
    }
    words.push(word);
    let joined = words.into_iter().filter(|w| !w.is_empty()).collect::<Vec<_>>().join("-");
    let start = joined.find(|c: char| c.is_ascii_alphanumeric()).unwrap_or(joined.len());
    let capped: String = joined[start..].chars().take(NAME_MAX).collect();
    capped.trim_end_matches('-').to_owned()
}

/// How a server is reached. Only the names of secret values are here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "transport", rename_all = "lowercase")]
pub enum Endpoint {
    /// A program the agent starts (stdio).
    Command {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        /// Environment variables whose values are in the keychain.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        env_keys: Vec<String>,
    },
    /// Streamable HTTP. With no headers the agent's own CLI signs in to it.
    Http {
        url: String,
        /// Headers whose values are in the keychain.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        header_keys: Vec<String>,
    },
}

/// The workspaces a server is on in: by default every one (`default_on`),
/// except the workspaces listed, which have the opposite. "Only a and b"
/// is `default_on: false, except: [a, b]`. Keys are [`workspace_key`]s.
///
/// Read from either stored shape (see [`StoredWorkspaces`]); a shape Cosmo
/// doesn't know reads as on nowhere, never as on everywhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "StoredWorkspaces")]
pub struct Workspaces {
    pub default_on: bool,
    pub except: Vec<String>,
}

/// A server's workspace choice as files hold it: the current shape, the
/// earlier one (`later` with `on` / `off` lists: a listed workspace is on
/// or off whatever `later` says, the rest follow `later`), or something
/// else, which is taken as on nowhere (fail closed).
#[derive(Deserialize)]
#[serde(untagged)]
enum StoredWorkspaces {
    Current {
        default_on: bool,
        #[serde(default)]
        except: Vec<String>,
    },
    Earlier {
        later: bool,
        #[serde(default)]
        on: Vec<String>,
        #[serde(default)]
        off: Vec<String>,
    },
    Unknown(#[allow(dead_code)] serde::de::IgnoredAny),
}

impl From<StoredWorkspaces> for Workspaces {
    fn from(stored: StoredWorkspaces) -> Self {
        match stored {
            StoredWorkspaces::Current { default_on, except } => Workspaces { default_on, except },
            // The listed workspaces that differ from `later` are its exceptions.
            StoredWorkspaces::Earlier { later, on, off } => {
                let mut except: Vec<String> = if later { off } else { on };
                except.dedup();
                Workspaces { default_on: later, except }
            }
            StoredWorkspaces::Unknown(_) => Workspaces::only(Vec::new()),
        }
    }
}

impl Default for Workspaces {
    fn default() -> Self {
        Workspaces { default_on: true, except: Vec::new() }
    }
}

impl Workspaces {
    /// On only in the given workspaces.
    pub fn only(keys: Vec<String>) -> Self {
        Workspaces { default_on: false, except: keys }
    }

    /// On everywhere.
    pub fn is_all(&self) -> bool {
        self.default_on && self.except.is_empty()
    }

    /// Whether the workspace `key` has it; a session in no workspace
    /// (`None`) follows the default.
    pub fn is_on(&self, key: Option<&str>) -> bool {
        let listed = key.is_some_and(|k| self.except.iter().any(|e| e == k));
        self.default_on != listed
    }

    /// One workspace's checkbox.
    pub fn set(&mut self, key: &str, on: bool) {
        self.except.retain(|e| e != key);
        if on != self.default_on {
            self.except.push(key.to_owned());
        }
    }

    /// The "workspaces added later" checkbox (the default); the workspaces
    /// in `known` keep what they have now.
    pub fn set_later(&mut self, later: bool, known: &[String]) {
        if later == self.default_on {
            return;
        }
        let keep: Vec<(&String, bool)> = known.iter().map(|k| (k, self.is_on(Some(k)))).collect();
        *self = Workspaces { default_on: later, except: Vec::new() };
        for (key, on) in keep {
            self.set(key, on);
        }
    }
}

/// A workspace's key: its folder with `/` separators and no trailing one
/// (lower case on Windows, whose paths ignore case).
pub fn workspace_key(path: &Path) -> String {
    let unified = path.display().to_string().replace('\\', "/");
    let key = match unified.trim_end_matches('/') {
        "" => "/",
        k => k,
    };
    if cfg!(windows) { key.to_lowercase() } else { key.to_owned() }
}

/// One server of the list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpServer {
    /// Stays when the server is renamed.
    pub id: String,
    pub name: String,
    #[serde(flatten)]
    pub endpoint: Endpoint,
    /// Agents ([`agent_key`]s) it is switched off for.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents_off: Vec<String>,
    #[serde(default)]
    pub workspaces: Workspaces,
}

impl McpServer {
    /// Its URL, or the command line that starts it.
    pub fn detail(&self) -> String {
        endpoint_detail(&self.endpoint)
    }

    pub fn is_http(&self) -> bool {
        matches!(self.endpoint, Endpoint::Http { .. })
    }

    /// The names of its secret values.
    pub fn saved_keys(&self) -> &[String] {
        match &self.endpoint {
            Endpoint::Command { env_keys: keys, .. } | Endpoint::Http { header_keys: keys, .. } => keys,
        }
    }

    pub fn is_on_for_agent(&self, agent: &str) -> bool {
        self.agents_off.iter().all(|a| a != agent)
    }

    /// Whether `agent` gets it in the workspace `key`.
    pub fn is_on_for(&self, agent: &str, key: Option<&str>) -> bool {
        self.is_on_for_agent(agent) && self.workspaces.is_on(key)
    }

    /// What makes two definitions the same server.
    pub fn merge_key(&self) -> String {
        merge_key(&self.endpoint)
    }

    /// What is wrong with it, as far as Cosmo can tell without starting
    /// it: a program that isn't on this computer.
    pub fn problem(&self) -> Option<Problem> {
        let Endpoint::Command { command, .. } = &self.endpoint else { return None };
        crate::process::which(command).is_none().then_some(Problem::CommandNotFound)
    }
}

/// What a server's row shows in place of its line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Problem {
    CommandNotFound,
}

fn endpoint_detail(e: &Endpoint) -> String {
    match e {
        Endpoint::Http { url, .. } => url.clone(),
        Endpoint::Command { command, args, .. } => std::iter::once(command).chain(args).map(|w| quote_word(w)).collect::<Vec<_>>().join(" "),
    }
}

/// Two definitions with the same key are one server: the URL (without a
/// trailing slash), or the program and its arguments.
pub fn merge_key(e: &Endpoint) -> String {
    match e {
        Endpoint::Http { url, .. } => format!("url {}", url.trim_end_matches('/')),
        Endpoint::Command { command, args, .. } => {
            let mut key = format!("run {command}");
            for a in args {
                key.push('\u{0}');
                key.push_str(a);
            }
            key
        }
    }
}

/// A command-line word as it would be typed (quoted when it has spaces or
/// quotes, or is empty).
pub fn quote_word(w: &str) -> String {
    let plain = !w.is_empty() && w.chars().all(|c| !c.is_whitespace() && c != '"' && c != '\'');
    if plain { w.to_owned() } else { format!("\"{}\"", w.replace('"', "\\\"")) }
}

// ---- adding and editing -------------------------------------------------------

/// A server as given (typed, pasted or read from an agent's config),
/// secret values included.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Draft {
    pub name: String,
    pub kind: DraftKind,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DraftKind {
    Command { command: String, args: Vec<String>, env: Vec<(String, String)> },
    Http { url: String, headers: Vec<(String, String)> },
}

impl Draft {
    pub fn command(name: &str, command: &str, args: &[&str]) -> Self {
        Draft { name: name.to_owned(), kind: DraftKind::Command { command: command.to_owned(), args: args.iter().map(|a| (*a).to_owned()).collect(), env: Vec::new() } }
    }

    pub fn http(name: &str, url: &str) -> Self {
        Draft { name: name.to_owned(), kind: DraftKind::Http { url: url.to_owned(), headers: Vec::new() } }
    }

    /// The secret pairs: environment or headers.
    fn pairs(&self) -> &[(String, String)] {
        match &self.kind {
            DraftKind::Command { env: pairs, .. } | DraftKind::Http { headers: pairs, .. } => pairs,
        }
    }

    /// How it is stored (the values go to the keychain).
    pub fn endpoint(&self) -> Endpoint {
        let names = self.pairs().iter().map(|(k, _)| k.clone()).collect();
        match &self.kind {
            DraftKind::Command { command, args, .. } => Endpoint::Command { command: command.clone(), args: args.clone(), env_keys: names },
            DraftKind::Http { url, .. } => Endpoint::Http { url: url.clone(), header_keys: names },
        }
    }

    /// Its secret values.
    pub fn values(&self) -> Saved {
        let map: BTreeMap<String, String> = self.pairs().iter().cloned().collect();
        match self.kind {
            DraftKind::Command { .. } => Saved { env: map, headers: BTreeMap::new() },
            DraftKind::Http { .. } => Saved { env: BTreeMap::new(), headers: map },
        }
    }

    pub fn detail(&self) -> String {
        endpoint_detail(&self.endpoint())
    }

    /// Refuse what no agent could use.
    fn validate(&self) -> Result<()> {
        if !valid_name(&self.name) {
            bail!("“{}” can't be a server name: use letters, digits, - and _ (up to {NAME_MAX})", self.name);
        }
        let bad_key = |k: &str, forbidden: &dyn Fn(char) -> bool| k.trim().is_empty() || k.chars().any(forbidden);
        match &self.kind {
            DraftKind::Command { command, env, .. } => {
                if command.trim().is_empty() {
                    bail!("a command server needs the command that starts it");
                }
                if let Some((k, _)) = env.iter().find(|(k, _)| bad_key(k, &|c| c == '=' || c == '\0')) {
                    bail!("“{k}” can't be an environment variable name");
                }
            }
            DraftKind::Http { url, headers } => {
                let scheme_ok = ["https://", "http://"].iter().any(|s| url.trim().get(..s.len()).is_some_and(|p| p.eq_ignore_ascii_case(s)));
                if !scheme_ok {
                    bail!("a server URL starts with https:// or http://");
                }
                if let Some((k, _)) = headers.iter().find(|(k, _)| bad_key(k, &|c| c == ':' || c.is_whitespace())) {
                    bail!("“{k}” can't be a header name");
                }
            }
        }
        if self.pairs().iter().any(|(_, v)| v.contains('\0')) {
            bail!("a saved value can't hold a NUL character");
        }
        Ok(())
    }
}

/// A server's secret values (environment or header values); only ever in
/// the keychain.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub headers: BTreeMap<String, String>,
}

impl Saved {
    pub fn is_empty(&self) -> bool {
        self.env.is_empty() && self.headers.is_empty()
    }

    /// Values left empty take `old`'s value for the same name (an edit
    /// that doesn't retype a secret keeps it).
    fn keeping_blanks_from(mut self, old: &Saved) -> Saved {
        let fill = |new: &mut BTreeMap<String, String>, old: &BTreeMap<String, String>| {
            for (k, v) in new.iter_mut().filter(|(_, v)| v.is_empty()) {
                if let Some(prev) = old.get(k) {
                    v.clone_from(prev);
                }
            }
        };
        fill(&mut self.env, &old.env);
        fill(&mut self.headers, &old.headers);
        self
    }
}

/// Secret values in the OS keychain: one entry per server under the
/// service `cosmo`, as Cosmo keeps its other secrets. The first read may
/// block; call it off the UI thread. Tests keep them in memory.
pub mod vault {
    use super::Saved;
    use anyhow::Result;

    fn account(id: &str) -> String {
        format!("mcp-server:{id}")
    }

    /// The server's values (empty when none or unreadable).
    pub fn get(id: &str) -> Saved {
        backend::read(&account(id)).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    pub fn set(id: &str, saved: &Saved) -> Result<()> {
        let text = if saved.is_empty() { None } else { Some(serde_json::to_string(saved)?) };
        backend::write(&account(id), text.as_deref())
    }

    pub fn delete(id: &str) {
        let _ = backend::write(&account(id), None);
    }

    #[cfg(not(test))]
    mod backend {
        pub fn read(account: &str) -> Option<String> {
            let _p = crate::perf::probe("keychain", || account.to_owned());
            keyring::Entry::new("cosmo", account).ok()?.get_password().ok()
        }

        pub fn write(account: &str, value: Option<&str>) -> anyhow::Result<()> {
            let entry = keyring::Entry::new("cosmo", account)?;
            match value {
                Some(v) => entry.set_password(v)?,
                None => drop(entry.delete_credential()),
            }
            Ok(())
        }
    }

    #[cfg(test)]
    mod backend {
        use std::collections::HashMap;
        use std::sync::{Mutex, OnceLock};

        fn shelf() -> &'static Mutex<HashMap<String, String>> {
            static SHELF: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
            SHELF.get_or_init(Default::default)
        }

        pub fn read(account: &str) -> Option<String> {
            shelf().lock().ok()?.get(account).cloned()
        }

        pub fn write(account: &str, value: Option<&str>) -> anyhow::Result<()> {
            let mut shelf = shelf().lock().map_err(|_| anyhow::anyhow!("keychain stand-in poisoned"))?;
            match value {
                Some(v) => shelf.insert(account.to_owned(), v.to_owned()),
                None => shelf.remove(account),
            };
            Ok(())
        }
    }
}

// ---- agents -----------------------------------------------------------------

/// The agents Cosmo hands its servers to at launch, in Settings' order.
/// Other agents read only their own MCP files, which Cosmo leaves alone.
pub const AGENT_KEYS: [&str; 5] = ["claude_code", "codex", "opencode", "copilot", "amp"];

/// The switch an agent's sessions follow: Claude Agent Teams runs Claude
/// Code, OpenCode 2 is OpenCode; `None` for an agent that takes no servers
/// from Cosmo.
pub fn agent_key(kind: AgentKind) -> Option<&'static str> {
    let id = match kind.id() {
        "claude_agent_teams" => "claude_code",
        "opencode2" => "opencode",
        id => id,
    };
    AGENT_KEYS.into_iter().find(|k| *k == id)
}

/// The agents with a switch, as catalogue entries.
pub fn agents() -> Vec<AgentKind> {
    AGENT_KEYS.into_iter().filter_map(AgentKind::from_id).collect()
}

// ---- the list -----------------------------------------------------------------

#[derive(Default, Serialize, Deserialize)]
struct ListFile {
    #[serde(default)]
    servers: Vec<McpServer>,
}

/// This computer's list: `mcp-servers.json` in Cosmo's config folder.
#[derive(Clone, Debug)]
pub struct McpStore {
    dir: PathBuf,
}

fn gone() -> anyhow::Error {
    anyhow!("this server is no longer in the list")
}

fn same_name(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

impl McpStore {
    pub fn user() -> Self {
        McpStore { dir: AppConfig::dir() }
    }

    pub fn at(dir: impl Into<PathBuf>) -> Self {
        McpStore { dir: dir.into() }
    }

    pub fn file(&self) -> PathBuf {
        self.dir.join("mcp-servers.json")
    }

    pub fn list(&self) -> Vec<McpServer> {
        crate::store::read_json::<ListFile>(&self.file()).servers
    }

    /// A server by id, else by name (any case).
    pub fn get(&self, id_or_name: &str) -> Option<McpServer> {
        let all = self.list();
        let by_id = all.iter().position(|s| s.id == id_or_name);
        let at = by_id.or_else(|| all.iter().position(|s| same_name(&s.name, id_or_name)))?;
        all.into_iter().nth(at)
    }

    /// Change the list under its file lock.
    fn with_list<R>(&self, change: impl FnOnce(&mut Vec<McpServer>) -> Result<R>) -> Result<R> {
        crate::store::update_json::<ListFile, Result<R>>(&self.file(), |file| change(&mut file.servers))?
    }

    /// Change one server under the lock; returns it as changed.
    fn with_server(&self, id: &str, change: impl FnOnce(&mut McpServer)) -> Result<McpServer> {
        self.with_list(|all| {
            let server = all.iter_mut().find(|s| s.id == id).ok_or_else(gone)?;
            change(server);
            Ok(server.clone())
        })
    }

    /// `name` when no server has it, else `name-2`, `name-3`…
    pub fn free_name(&self, name: &str) -> String {
        let all = self.list();
        let free = |candidate: &str| all.iter().all(|s| !same_name(&s.name, candidate));
        if free(name) {
            return name.to_owned();
        }
        let stem: String = name.chars().take(NAME_MAX - 4).collect();
        (2..10_000).map(|n| format!("{stem}-{n}")).find(|c| free(c)).unwrap_or_default()
    }

    pub fn add(&self, draft: &Draft) -> Result<McpServer> {
        self.add_with(draft, Vec::new(), Workspaces::default())
    }

    /// Add with its switches set (an import keeps an agent's choices). The
    /// values reach the keychain before the list names them.
    pub fn add_with(&self, draft: &Draft, agents_off: Vec<String>, workspaces: Workspaces) -> Result<McpServer> {
        draft.validate()?;
        let server = McpServer { id: crate::model::new_id("mcp"), name: draft.name.clone(), endpoint: draft.endpoint(), agents_off, workspaces };
        let values = draft.values();
        let has_values = !values.is_empty();
        if has_values {
            vault::set(&server.id, &values)?;
        }
        let entry = server.clone();
        let added = self.with_list(move |all| {
            if all.iter().any(|s| same_name(&s.name, &entry.name)) {
                bail!("there is already a server named {}", entry.name);
            }
            all.push(entry);
            Ok(())
        });
        if added.is_err() && has_values {
            vault::delete(&server.id);
        }
        added.map(|()| server)
    }

    /// Save an edit of a server's name and endpoint. A value left empty for
    /// a name that has one keeps it.
    pub fn update(&self, id: &str, draft: &Draft) -> Result<McpServer> {
        draft.validate()?;
        let current = self.get(id).filter(|s| s.id == id).ok_or_else(gone)?;
        let old = if current.saved_keys().is_empty() { Saved::default() } else { vault::get(id) };
        let values = draft.values().keeping_blanks_from(&old);
        if values != old {
            vault::set(id, &values)?;
        }
        let (name, endpoint) = (draft.name.clone(), draft.endpoint());
        self.with_list(|all| {
            if all.iter().any(|s| s.id != id && same_name(&s.name, &name)) {
                bail!("there is already a server named {name}");
            }
            let server = all.iter_mut().find(|s| s.id == id).ok_or_else(gone)?;
            server.name = name;
            server.endpoint = endpoint;
            Ok(server.clone())
        })
    }

    /// Remove a server and its secret values.
    pub fn remove(&self, id: &str) -> Result<McpServer> {
        let removed = self.with_list(|all| {
            let at = all.iter().position(|s| s.id == id).ok_or_else(gone)?;
            Ok(all.remove(at))
        })?;
        vault::delete(&removed.id);
        Ok(removed)
    }

    /// One agent's switch.
    pub fn set_agent(&self, id: &str, agent: &str, on: bool) -> Result<McpServer> {
        self.with_server(id, |s| {
            s.agents_off.retain(|a| a != agent);
            if !on {
                s.agents_off.push(agent.to_owned());
            }
        })
    }

    /// Every agent's switch (`cosmo mcp enable|disable`).
    pub fn set_all_agents(&self, id: &str, on: bool) -> Result<McpServer> {
        let off: Vec<String> = if on { Vec::new() } else { AGENT_KEYS.iter().map(|a| (*a).to_owned()).collect() };
        self.with_server(id, move |s| s.agents_off = off)
    }

    /// One workspace's checkbox.
    pub fn set_workspace(&self, id: &str, key: &str, on: bool) -> Result<McpServer> {
        self.with_server(id, |s| s.workspaces.set(key, on))
    }

    /// The default for workspaces added later; `known` keep what they have.
    pub fn set_later(&self, id: &str, later: bool, known: &[String]) -> Result<McpServer> {
        self.with_server(id, |s| s.workspaces.set_later(later, known))
    }

    /// The servers `agent` gets in the workspace at `root` (`None`: no
    /// workspace), in list order.
    pub fn for_launch(&self, agent: &str, root: Option<&Path>) -> Vec<McpServer> {
        let key = root.map(workspace_key);
        self.list().into_iter().filter(|s| s.is_on_for(agent, key.as_deref())).collect()
    }
}

#[cfg(test)]
pub(crate) fn test_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(crate::model::new_id(&format!("cosmo-mcp-{tag}")));
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        assert!(valid_name("github") && valid_name("my_server-2") && valid_name("9x"));
        assert!(!valid_name("-x") && !valid_name("my.server") && !valid_name("") && !valid_name(&"a".repeat(65)));
        assert_eq!(clean_name("My Server.v2"), "My-Server-v2");
        assert_eq!(clean_name("@scope/pkg"), "scope-pkg");
        assert_eq!(clean_name("__x__"), "x__");
        assert_eq!(clean_name("..."), "");
        let long = clean_name(&"ab ".repeat(40));
        assert!(long.len() <= NAME_MAX && !long.ends_with('-') && valid_name(&long));
        assert_eq!(clean_name(&"abc ".repeat(20)).len(), NAME_MAX - 1, "a dash at the cut goes");
    }

    #[test]
    fn workspace_choices() {
        let mut w = Workspaces::default();
        assert!(w.is_all() && w.is_on(Some("a")) && w.is_on(None));
        w.set("a", false);
        assert_eq!(w.except, vec!["a".to_string()]);
        assert!(!w.is_on(Some("a")) && w.is_on(Some("b")) && !w.is_all());
        // Turning the default off keeps every known workspace as it was: "only b".
        w.set_later(false, &["a".into(), "b".into()]);
        assert_eq!(w, Workspaces::only(vec!["b".into()]));
        assert!(!w.is_on(Some("c")) && !w.is_on(None));
        w.set("b", false);
        assert!(w.except.is_empty() && !w.default_on);
        // The earlier stored shape keeps its meaning.
        let only: Workspaces = serde_json::from_str(r#"{"later":false,"on":["x"],"off":[]}"#).unwrap();
        assert_eq!(only, Workspaces::only(vec!["x".into()]));
        assert!(only.is_on(Some("x")) && !only.is_on(Some("y")) && !only.is_on(None));
        let all_but: Workspaces = serde_json::from_str(r#"{"later":true,"on":[],"off":["x"]}"#).unwrap();
        assert!(!all_but.is_on(Some("x")) && all_but.is_on(Some("y")));
        // A shape Cosmo doesn't know is on nowhere, never everywhere.
        for odd in [r#"{"mystery":true}"#, r#"{}"#, r#""all""#, r#"{"later":"yes"}"#] {
            let w: Workspaces = serde_json::from_str(odd).unwrap();
            assert!(!w.is_on(Some("x")) && !w.is_on(None), "{odd}");
        }
        // Round trip, and a whole saved server in the earlier shape.
        let back: Workspaces = serde_json::from_str(&serde_json::to_string(&only).unwrap()).unwrap();
        assert_eq!(back, only);
        let server: McpServer = serde_json::from_str(r#"{"id":"m","name":"x","transport":"http","url":"https://x","workspaces":{"later":false,"on":["/w/a"],"off":[]}}"#).unwrap();
        assert!(server.is_on_for("codex", Some("/w/a")) && !server.is_on_for("codex", Some("/w/b")));
        let bare: McpServer = serde_json::from_str(r#"{"id":"m","name":"x","transport":"http","url":"https://x"}"#).unwrap();
        assert!(bare.workspaces.is_all(), "no choice saved: every workspace, as always");
        assert_eq!(workspace_key(Path::new("/w/x/")), "/w/x");
    }

    #[test]
    fn values_live_in_the_vault_and_switches_apply() {
        let store = McpStore::at(test_dir("store"));
        let mut d = Draft::command("pg", "npx", &["-y", "@modelcontextprotocol/server-postgres"]);
        if let DraftKind::Command { env, .. } = &mut d.kind {
            env.push(("PGPASSWORD".into(), "hunter2".into()));
        }
        let s = store.add(&d).unwrap();
        let text = std::fs::read_to_string(store.file()).unwrap();
        assert!(text.contains("PGPASSWORD") && !text.contains("hunter2"), "only the name is in the file: {text}");
        assert_eq!(vault::get(&s.id).env.get("PGPASSWORD").map(String::as_str), Some("hunter2"));
        assert!(store.add(&Draft::http("PG", "https://x.example/mcp")).is_err(), "names are unique, any case");
        assert!(store.add(&Draft::http("web", "ftp://x")).is_err());
        assert_eq!(store.free_name("pg"), "pg-2");
        assert_eq!(store.get("PG").map(|x| x.id), Some(s.id.clone()));

        store.set_agent(&s.id, "codex", false).unwrap();
        let root = Path::new("/work/shop");
        assert_eq!(store.for_launch("claude_code", Some(root)).len(), 1);
        assert!(store.for_launch("codex", Some(root)).is_empty());
        store.set_workspace(&s.id, &workspace_key(root), false).unwrap();
        assert!(store.for_launch("claude_code", Some(root)).is_empty());
        assert_eq!(store.for_launch("claude_code", Some(Path::new("/work/other"))).len(), 1);

        // An edit leaving the value empty keeps the saved one.
        let mut e = Draft::command("postgres", "npx", &["-y", "@modelcontextprotocol/server-postgres"]);
        if let DraftKind::Command { env, .. } = &mut e.kind {
            env.push(("PGPASSWORD".into(), String::new()));
        }
        assert_eq!(store.update(&s.id, &e).unwrap().name, "postgres");
        assert_eq!(vault::get(&s.id).env.get("PGPASSWORD").map(String::as_str), Some("hunter2"));
        store.set_all_agents(&s.id, false).unwrap();
        assert!(store.for_launch("opencode", Some(Path::new("/work/other"))).is_empty());
        store.remove(&s.id).unwrap();
        assert!(store.list().is_empty());
        assert!(vault::get(&s.id).is_empty(), "values leave with the server");
    }

    #[test]
    fn agent_switches() {
        assert_eq!(agent_key(AgentKind::CLAUDE_CODE), Some("claude_code"));
        assert_eq!(AgentKind::from_id("claude_agent_teams").and_then(agent_key), Some("claude_code"));
        assert_eq!(AgentKind::from_id("opencode2").and_then(agent_key), Some("opencode"));
        assert_eq!(agent_key(AgentKind::ANTIGRAVITY), None);
        assert_eq!(agents().len(), AGENT_KEYS.len());
    }

    #[test]
    fn details_and_keys() {
        let d = Draft::command("x", "my tool", &["a b", "c"]);
        assert_eq!(d.detail(), "\"my tool\" \"a b\" c");
        assert_eq!(merge_key(&Draft::http("x", "https://a/mcp/").endpoint()), merge_key(&Draft::http("y", "https://a/mcp").endpoint()));
        assert_ne!(merge_key(&Draft::command("x", "a", &["b c"]).endpoint()), merge_key(&Draft::command("x", "a", &["b", "c"]).endpoint()));
    }
}
