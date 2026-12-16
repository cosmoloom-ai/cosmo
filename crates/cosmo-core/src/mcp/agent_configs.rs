//! MCP servers already set up in the agents' own config files ("In your
//! agents"): read, merged across agents into one row per server, and
//! brought into Cosmo's list by Copy (the agents keep theirs) or Move (taken
//! out of the agents that get Cosmo's list, each edited file backed up to
//! `<file>.bak` first). A repository's own files are listed read-only.
//!
//! Reading never writes; only Move, on the user's click, edits a file. An
//! entry Cosmo can't hand on faithfully (SSE, a `${VAR}` value, tool
//! filters, OAuth client settings and other keys it doesn't know) is left
//! out, so it stays with its agent.
//!
//! The file locations and entry layouts are the agents' documented ones.

use super::{Draft, DraftKind, McpServer, McpStore, Workspaces, clean_name, merge_key, workspace_key};
use anyhow::{Context as _, Result, anyhow, bail};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

/// How a config file writes its server entries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Spelling {
    /// An `mcpServers` object: Claude Code, Cursor, Copilot, Droid, Amp,
    /// Antigravity.
    McpServers,
    /// An `mcpServers` block pasted from any client's docs (Cline's
    /// `streamableHttp`, per-tool `autoApprove` lists).
    Pasted,
    /// Gemini CLI: a plain `url` is SSE, `httpUrl` streamable HTTP.
    Gemini,
    /// OpenCode: `type: local|remote`, the command as one array, `environment`.
    OpenCode,
    /// Codex's `[mcp_servers.<name>]` tables (`http_headers`).
    CodexToml,
    /// Grok's `[mcp_servers.<name>]` tables (`headers`).
    GrokToml,
}

/// The keys of an entry Cosmo reads, and the ones it may drop without
/// changing what the server does. Any other key leaves the entry out.
struct Vocabulary {
    read: &'static [&'static str],
    droppable: &'static [&'static str],
}

impl Spelling {
    fn vocabulary(self) -> Vocabulary {
        const JSON_READ: &[&str] = &["command", "args", "env", "url", "httpUrl", "serverUrl", "headers"];
        match self {
            Spelling::McpServers => Vocabulary { read: JSON_READ, droppable: &["type", "transport", "enabled", "disabled", "timeout", "description"] },
            Spelling::Pasted => Vocabulary { read: JSON_READ, droppable: &["type", "transport", "enabled", "disabled", "timeout", "description", "autoApprove", "alwaysAllow"] },
            Spelling::Gemini => Vocabulary { read: &["command", "args", "env", "url", "httpUrl", "headers"], droppable: &["type", "timeout", "description", "trust"] },
            Spelling::OpenCode => Vocabulary { read: &["command", "environment", "url", "headers"], droppable: &["type", "enabled", "disabled", "timeout"] },
            Spelling::CodexToml => Vocabulary { read: &["command", "args", "env", "url", "http_headers"], droppable: &["enabled", "startup_timeout_sec", "startup_timeout_ms", "tool_timeout_sec"] },
            Spelling::GrokToml => Vocabulary { read: &["command", "args", "env", "url", "headers"], droppable: &["type", "enabled", "startup_timeout_sec", "tool_timeout_sec", "tool_timeouts"] },
        }
    }

    /// Transport names that mean streamable HTTP here (none given counts).
    fn is_streamable(self, transport: Option<&str>) -> bool {
        match transport {
            None | Some("http" | "streamable-http") => true,
            Some("streamableHttp" | "streamable_http") => self == Spelling::Pasted,
            _ => false,
        }
    }

    /// A value the agent fills in when it starts the server.
    fn fills_in(self, value: &str) -> bool {
        if ["${", "{env:", "{file:"].iter().any(|m| value.contains(m)) {
            return true;
        }
        // Gemini also expands a bare `$NAME`.
        self == Spelling::Gemini && value.split('$').skip(1).any(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_'))
    }
}

/// One entry, read into Cosmo's terms.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    /// Its key in the file.
    pub config_name: String,
    pub draft: Draft,
    /// The agent keeps it but doesn't start it.
    pub disabled: bool,
}

/// An entry's fields, read with the file's spelling.
struct Fields<'a> {
    map: &'a Map<String, Value>,
    spelling: Spelling,
}

impl<'a> Fields<'a> {
    fn text(&self, key: &str) -> Option<&'a str> {
        self.map.get(key).and_then(Value::as_str)
    }

    fn has(&self, key: &str) -> bool {
        self.map.contains_key(key)
    }

    /// A list of strings; absent is empty, anything else `None`.
    fn strings(&self, key: &str) -> Option<Vec<String>> {
        match self.map.get(key) {
            None => Some(Vec::new()),
            Some(Value::Array(items)) => items.iter().map(|v| v.as_str().map(str::to_owned)).collect(),
            Some(_) => None,
        }
    }

    /// A string-to-string object; absent is empty, anything else `None`.
    fn pairs(&self, key: &str) -> Option<Vec<(String, String)>> {
        match self.map.get(key) {
            None => Some(Vec::new()),
            Some(Value::Object(m)) => m.iter().map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_owned()))).collect(),
            Some(_) => None,
        }
    }

    /// Only keys Cosmo reads or may drop (Copilot's `tools: ["*"]`, "every
    /// tool", is one it may drop).
    fn all_known(&self) -> bool {
        let words = self.spelling.vocabulary();
        self.map.iter().all(|(k, v)| words.read.contains(&k.as_str()) || words.droppable.contains(&k.as_str()) || (k == "tools" && *v == serde_json::json!(["*"])))
    }

    fn transport(&self) -> Option<&'a str> {
        self.text("type").or_else(|| self.text("transport"))
    }

    fn program(&self, env_key: &str) -> Option<DraftKind> {
        Some(DraftKind::Command { command: self.text("command")?.to_owned(), args: self.strings("args")?, env: self.pairs(env_key)? })
    }

    fn remote(&self, url_key: &str, headers_key: &str) -> Option<DraftKind> {
        Some(DraftKind::Http { url: self.text(url_key)?.to_owned(), headers: self.pairs(headers_key)? })
    }

    /// The `mcpServers` family (and Gemini's and pasted blocks).
    fn json_kind(&self) -> Option<DraftKind> {
        let transport = self.transport();
        if self.text("command").is_some() {
            // Copilot calls stdio `local`.
            return matches!(transport, None | Some("stdio" | "local")).then(|| self.program("env")).flatten();
        }
        let streamable = self.spelling.is_streamable(transport);
        if self.has("httpUrl") {
            let clear = transport.is_none() || (streamable && (self.spelling == Spelling::Gemini || !(self.has("url") || self.has("serverUrl"))));
            return clear.then(|| self.remote("httpUrl", "headers")).flatten();
        }
        // Gemini's plain `url` is SSE unless typed as HTTP; an untyped pasted
        // entry with per-tool approvals is a Cline SSE server.
        let sse = match self.spelling {
            Spelling::Gemini => transport != Some("http"),
            Spelling::Pasted => transport.is_none() && (self.has("autoApprove") || self.has("alwaysAllow")),
            _ => false,
        };
        if sse || !streamable {
            return None;
        }
        let url_key = if self.has("url") { "url" } else { "serverUrl" };
        self.remote(url_key, "headers")
    }

    fn opencode_kind(&self) -> Option<DraftKind> {
        match self.text("type")? {
            "remote" => self.remote("url", "headers"),
            "local" => {
                let mut line = self.strings("command")?.into_iter();
                let command = line.next()?;
                Some(DraftKind::Command { command, args: line.collect(), env: self.pairs("environment")? })
            }
            _ => None,
        }
    }

    fn toml_kind(&self) -> Option<DraftKind> {
        let transport = self.text("type");
        if self.text("command").is_some() {
            return matches!(transport, None | Some("stdio")).then(|| self.program("env")).flatten();
        }
        let headers = if self.spelling == Spelling::CodexToml { "http_headers" } else { "headers" };
        self.spelling.is_streamable(transport).then(|| self.remote("url", headers)).flatten()
    }

    fn switched_off(&self) -> bool {
        self.map.get("disabled").and_then(Value::as_bool) == Some(true) || self.map.get("enabled").and_then(Value::as_bool) == Some(false)
    }
}

/// Every text a server definition holds (to look for placeholders).
fn texts(kind: &DraftKind) -> Vec<&str> {
    match kind {
        DraftKind::Http { url, headers } => std::iter::once(url.as_str()).chain(headers.iter().map(|(_, v)| v.as_str())).collect(),
        DraftKind::Command { command, args, env } => std::iter::once(command.as_str()).chain(args.iter().map(String::as_str)).chain(env.iter().map(|(_, v)| v.as_str())).collect(),
    }
}

/// One entry as `spelling` writes it, or `None` when Cosmo can't carry it.
pub fn read_entry(name: &str, raw: &Value, spelling: Spelling) -> Option<Entry> {
    let fields = Fields { map: raw.as_object()?, spelling };
    if !fields.all_known() {
        return None;
    }
    let kind = match spelling {
        Spelling::McpServers | Spelling::Pasted | Spelling::Gemini => fields.json_kind(),
        Spelling::OpenCode => fields.opencode_kind(),
        Spelling::CodexToml | Spelling::GrokToml => fields.toml_kind(),
    }?;
    if texts(&kind).into_iter().any(|t| spelling.fills_in(t)) {
        return None;
    }
    let usable = if super::valid_name(name) { name.to_owned() } else { clean_name(name) };
    let usable = if usable.is_empty() {
        match &kind {
            DraftKind::Http { url, .. } => super::paste::name_from_url(url),
            DraftKind::Command { command, args, .. } => super::paste::name_from_command(command, args),
        }
    } else {
        usable
    };
    Some(Entry { config_name: usable.clone(), draft: Draft { name: usable, kind }, disabled: fields.switched_off() })
}

// ---- where the agents keep them ---------------------------------------------------

/// The agent a file belongs to: a Cosmo agent id, or `gemini` (Gemini CLI,
/// read but not run by Cosmo).
pub type AgentId = &'static str;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Json,
    Toml,
}

/// A config file an agent reads servers from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Location {
    pub agent: AgentId,
    pub path: PathBuf,
    pub format: Format,
    /// A repository's own file: the team's, never changed by Cosmo.
    pub project: bool,
}

/// The home folder and the environment the files are found from (tests
/// pass a temporary home).
#[derive(Clone, Debug, Default)]
pub struct Homes {
    pub home: PathBuf,
    pub env: HashMap<String, String>,
}

/// Environment variables that move an agent's config folder or file.
const LOCATION_VARS: [&str; 9] = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "COPILOT_HOME", "CURSOR_CONFIG_DIR", "FACTORY_HOME_OVERRIDE", "GROK_HOME"];

impl Homes {
    /// This user's.
    pub fn user() -> Self {
        let env = LOCATION_VARS.iter().filter_map(|n| Some((n.to_string(), std::env::var(n).ok().filter(|v| !v.trim().is_empty())?))).collect();
        Homes { home: crate::home::dir_or_default(), env }
    }

    fn dir_var(&self, name: &str) -> Option<PathBuf> {
        self.env.get(name).map(|v| PathBuf::from(v.trim()))
    }

    /// `$var`, else the home folder joined with `fallback`.
    fn dir_or(&self, var: &str, fallback: &str) -> PathBuf {
        self.dir_var(var).unwrap_or_else(|| self.home.join(fallback))
    }

    fn xdg_config(&self) -> PathBuf {
        self.dir_or("XDG_CONFIG_HOME", ".config")
    }

    /// Claude Code's user file: under `CLAUDE_CONFIG_DIR`, else its older
    /// `~/.claude/.config.json` when that exists, else `~/.claude.json`.
    fn claude_file(&self) -> PathBuf {
        if let Some(dir) = self.dir_var("CLAUDE_CONFIG_DIR") {
            return dir.join(".claude.json");
        }
        let older = self.home.join(".claude").join(".config.json");
        if older.is_file() { older } else { self.home.join(".claude.json") }
    }
}

fn location(agent: AgentId, path: PathBuf, format: Format, project: bool) -> Location {
    Location { agent, path, format, project }
}

/// The agents' user-level files. Merged rows name agents in this order.
pub fn user_locations(h: &Homes) -> Vec<Location> {
    let json = |agent, path| location(agent, path, Format::Json, false);
    let toml = |agent, path| location(agent, path, Format::Toml, false);
    let opencode_dir = h.dir_var("OPENCODE_CONFIG_DIR").unwrap_or_else(|| h.xdg_config().join("opencode"));
    let mut files = vec![
        json("claude_code", h.claude_file()),
        toml("codex", h.dir_or("CODEX_HOME", ".codex").join("config.toml")),
        json("opencode", opencode_dir.join("opencode.json")),
    ];
    files.extend(h.dir_var("OPENCODE_CONFIG").map(|p| json("opencode", p)));
    files.extend([
        json("copilot", h.dir_or("COPILOT_HOME", ".copilot").join("mcp-config.json")),
        json("amp", h.xdg_config().join("amp").join("settings.json")),
        json("cursor", h.dir_or("CURSOR_CONFIG_DIR", ".cursor").join("mcp.json")),
        json("droid", h.dir_var("FACTORY_HOME_OVERRIDE").unwrap_or_else(|| h.home.clone()).join(".factory").join("mcp.json")),
        toml("grok", h.dir_or("GROK_HOME", ".grok").join("config.toml")),
        json("antigravity", h.home.join(".gemini").join("config").join("mcp_config.json")),
        json("gemini", h.home.join(".gemini").join("settings.json")),
    ]);
    files
}

/// A repository's own files (`.mcp.json` and the like), read-only.
pub fn project_locations(root: &Path) -> Vec<Location> {
    let json = |agent, rel: &[&str]| location(agent, rel.iter().fold(root.to_path_buf(), |p, part| p.join(part)), Format::Json, true);
    vec![
        json("claude_code", &[".mcp.json"]),
        location("codex", root.join(".codex").join("config.toml"), Format::Toml, true),
        json("opencode", &["opencode.json"]),
        json("opencode", &[".opencode", "opencode.json"]),
        json("cursor", &[".cursor", "mcp.json"]),
        json("droid", &[".factory", "mcp.json"]),
        json("gemini", &[".gemini", "settings.json"]),
    ]
}

/// An entry, and where it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub location: Location,
    pub entry: Entry,
    /// The entry's key path in the file.
    pub key_path: Vec<String>,
    /// For Claude's servers of one folder ("local" scope): that folder.
    pub project_path: Option<String>,
}

/// A file as JSON (TOML converted); an empty file is an empty object;
/// `None` when it is missing or doesn't parse (logged).
fn load(path: &Path, format: Format) -> Option<Value> {
    let raw = std::fs::read_to_string(path).ok()?;
    let text = raw.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return Some(Value::Object(Map::new()));
    }
    let parsed = match format {
        Format::Json => serde_json::from_str(text).ok(),
        Format::Toml => toml::from_str::<toml::Table>(text).ok().and_then(|t| serde_json::to_value(t).ok()),
    };
    if parsed.is_none() {
        crate::store::log_warn(&format!("mcp: {} doesn't parse; its servers aren't listed", path.display()));
    }
    parsed
}

/// An object of server entries inside a file.
struct Section {
    path: Vec<String>,
    spelling: Spelling,
    /// The folder its servers are limited to.
    folder: Option<String>,
    /// Names the agent has switched off.
    switched_off: Vec<String>,
}

fn names_in(v: Option<&Value>) -> Vec<String> {
    v.and_then(Value::as_array).map(|a| a.iter().filter_map(|n| n.as_str().map(str::to_owned)).collect()).unwrap_or_default()
}

fn keys(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|p| (*p).to_owned()).collect()
}

/// The sections of servers in a file. Claude Code's user file also keeps
/// servers per folder (`projects.<folder>.mcpServers`, with the names
/// switched off there in `disabledMcpServers`).
fn sections(loc: &Location, doc: &Value) -> Vec<Section> {
    let plain = |path: Vec<String>, spelling| Section { path, spelling, folder: None, switched_off: Vec::new() };
    match loc.agent {
        "claude_code" if !loc.project => {
            let per_folder = doc.get("projects").and_then(Value::as_object).into_iter().flatten().map(|(folder, v)| Section {
                path: vec!["projects".into(), folder.clone(), "mcpServers".into()],
                spelling: Spelling::McpServers,
                folder: Some(folder.clone()),
                switched_off: names_in(v.get("disabledMcpServers")),
            });
            std::iter::once(plain(keys(&["mcpServers"]), Spelling::McpServers)).chain(per_folder).collect()
        }
        "codex" => vec![plain(keys(&["mcp_servers"]), Spelling::CodexToml)],
        "grok" => vec![Section { switched_off: names_in(doc.get("disabled_mcp_servers")), ..plain(keys(&["mcp_servers"]), Spelling::GrokToml) }],
        "gemini" => vec![plain(keys(&["mcpServers"]), Spelling::Gemini)],
        "opencode" => {
            // Newer OpenCode files nest the servers under `mcp.servers`.
            let nested = doc.pointer("/mcp/servers").and_then(Value::as_object).is_some_and(|s| !s.get("type").is_some_and(Value::is_string));
            vec![plain(if nested { keys(&["mcp", "servers"]) } else { keys(&["mcp"]) }, Spelling::OpenCode)]
        }
        // Amp's key has a dot in its name.
        "amp" => vec![plain(keys(&["amp.mcpServers"]), Spelling::McpServers)],
        _ => vec![plain(keys(&["mcpServers"]), Spelling::McpServers)],
    }
}

fn walk<'a>(doc: &'a Value, path: &[String]) -> Option<&'a Value> {
    path.iter().try_fold(doc, |v, k| v.as_object()?.get(k))
}

/// The servers Cosmo can carry in one file (none when it is missing or
/// doesn't parse).
pub fn read_location(loc: &Location) -> Vec<Found> {
    let Some(doc) = load(&loc.path, loc.format) else { return Vec::new() };
    // Grok keeps per-server tool limits apart from the entry; such a server
    // isn't carried.
    let tool_limited: Vec<String> = if loc.agent == "grok" { doc.get("disabled_mcp_tools").and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default() } else { Vec::new() };
    let mut found = Vec::new();
    for section in sections(loc, &doc) {
        let Some(servers) = walk(&doc, &section.path).and_then(Value::as_object) else { continue };
        for (name, raw) in servers.iter().filter(|(n, _)| !tool_limited.contains(n)) {
            let Some(mut entry) = read_entry(name, raw, section.spelling) else { continue };
            entry.disabled |= section.switched_off.contains(name);
            entry.config_name = name.clone();
            let key_path = section.path.iter().cloned().chain([name.clone()]).collect();
            found.push(Found { location: loc.clone(), entry, key_path, project_path: section.folder.clone() });
        }
    }
    found
}

/// A row of "In your agents": one server, merged across agents by name and
/// definition.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Discovered {
    /// Names this row to [`copy`] and [`move_to`].
    pub key: String,
    pub name: String,
    pub detail: String,
    pub http: bool,
    /// The agents that have it, in [`user_locations`]' order.
    pub agents: Vec<AgentId>,
    /// The agents Move takes it out of: the ones whose sessions get Cosmo's
    /// list. The others keep it.
    pub removes_from: Vec<AgentId>,
    pub files: Vec<PathBuf>,
    /// The folders it is limited to (empty: everywhere).
    pub project_names: Vec<String>,
    pub found: Vec<Found>,
}

fn push_new<T: PartialEq>(list: &mut Vec<T>, item: T) {
    if !list.contains(&item) {
        list.push(item);
    }
}

/// Group entries into rows by name and definition, first seen first.
fn rows_of(found: Vec<Found>) -> Vec<Discovered> {
    let mut rows: Vec<Discovered> = Vec::new();
    for f in found {
        let draft = &f.entry.draft;
        let key = format!("{}\u{1}{}", draft.name, merge_key(&draft.endpoint()));
        let at = match rows.iter().position(|r| r.key == key) {
            Some(at) => at,
            None => {
                let http = matches!(draft.kind, DraftKind::Http { .. });
                rows.push(Discovered { key, name: draft.name.clone(), detail: draft.detail(), http, agents: Vec::new(), removes_from: Vec::new(), files: Vec::new(), project_names: Vec::new(), found: Vec::new() });
                rows.len() - 1
            }
        };
        let row = &mut rows[at];
        let agent = f.location.agent;
        push_new(&mut row.agents, agent);
        if super::AGENT_KEYS.contains(&agent) {
            push_new(&mut row.removes_from, agent);
        }
        push_new(&mut row.files, f.location.path.clone());
        if let Some(folder) = &f.project_path {
            push_new(&mut row.project_names, folder.clone());
        }
        row.found.push(f);
    }
    rows
}

/// Servers in the agents' user configs that Cosmo's list doesn't have yet
/// (same name and definition).
pub fn discover(h: &Homes, store: &McpStore) -> Vec<Discovered> {
    let listed: Vec<(String, String)> = store.list().iter().map(|s| (s.name.to_lowercase(), s.merge_key())).collect();
    let rows = rows_of(user_locations(h).iter().flat_map(read_location).collect());
    rows.into_iter().filter(|r| !listed.contains(&(r.name.to_lowercase(), merge_key(&r.found[0].entry.draft.endpoint())))).collect()
}

/// The servers a repository's own files define (read-only).
pub fn repo_servers(root: &Path) -> Vec<Discovered> {
    rows_of(project_locations(root).iter().flat_map(read_location).collect())
}

/// An agent's name for rows (Gemini CLI isn't one of Cosmo's agents).
pub fn agent_label(agent: AgentId) -> &'static str {
    match agent {
        "gemini" => "Gemini CLI",
        _ => crate::providers::AgentKind::from_id(agent).map_or(agent, |k| k.label()),
    }
}

/// The switches a copied server starts with: off for an agent whose every
/// copy is switched off; limited to the folders when every copy is a
/// folder's (Claude's local scope).
fn initial_switches(row: &Discovered) -> (Vec<String>, Workspaces) {
    let mut off: Vec<String> = Vec::new();
    for agent in &row.agents {
        let all_off = row.found.iter().filter(|f| f.location.agent == *agent).all(|f| f.entry.disabled);
        if let Some(key) = crate::providers::AgentKind::from_id(agent).and_then(super::agent_key).filter(|_| all_off) {
            push_new(&mut off, key.to_owned());
        }
    }
    let everywhere = row.found.iter().any(|f| f.project_path.is_none());
    let spaces = if everywhere { Workspaces::default() } else { Workspaces::only(row.project_names.iter().map(|p| workspace_key(Path::new(p))).collect()) };
    (off, spaces)
}

/// Copy to Cosmo: added to the list; the agents keep theirs. A server the
/// list already has under that name and definition is returned as is.
pub fn copy(store: &McpStore, row: &Discovered) -> Result<McpServer> {
    let first = row.found.first().ok_or_else(|| anyhow!("that server is no longer in its agent's settings"))?;
    let mut draft = first.entry.draft.clone();
    let key = merge_key(&draft.endpoint());
    if let Some(same) = store.list().into_iter().find(|s| s.merge_key() == key && s.name.eq_ignore_ascii_case(&draft.name)) {
        return Ok(same);
    }
    draft.name = store.free_name(&draft.name);
    let (off, spaces) = initial_switches(row);
    store.add_with(&draft, off, spaces)
}

/// Move to Cosmo: added first, then taken out of the agents in
/// `removes_from` (each edited file backed up as `<file>.bak`); a failed
/// edit never loses the server. Returns it and the files edited.
pub fn move_to(store: &McpStore, row: &Discovered) -> Result<(McpServer, Vec<PathBuf>)> {
    let server = copy(store, row)?;
    let mut per_file: BTreeMap<&Path, (Format, Vec<&[String]>)> = BTreeMap::new();
    for f in row.found.iter().filter(|f| !f.location.project && row.removes_from.contains(&f.location.agent)) {
        per_file.entry(&f.location.path).or_insert((f.location.format, Vec::new())).1.push(&f.key_path);
    }
    let mut edited = Vec::new();
    for (path, (format, entries)) in per_file {
        cut_entries(path, format, &entries).with_context(|| format!("{} keeps its copy", path.display()))?;
        edited.push(path.to_path_buf());
    }
    Ok((server, edited))
}

fn changed_meanwhile() -> anyhow::Error {
    anyhow!("that server changed in its agent's settings")
}

fn cut_json(doc: &mut Value, key_path: &[String]) -> Result<()> {
    let (last, parents) = key_path.split_last().ok_or_else(changed_meanwhile)?;
    let parent = parents.iter().try_fold(doc, |v, k| v.get_mut(k.as_str())).ok_or_else(changed_meanwhile)?;
    // `shift_remove`: the other keys keep their order in the user's file.
    parent.as_object_mut().and_then(|o| o.shift_remove(last)).map(drop).ok_or_else(changed_meanwhile)
}

fn cut_toml(doc: &mut toml_edit::DocumentMut, key_path: &[String]) -> Result<()> {
    let (last, parents) = key_path.split_last().ok_or_else(changed_meanwhile)?;
    let parent = parents.iter().try_fold(doc.as_item_mut(), |item, k| item.get_mut(k.as_str())).ok_or_else(changed_meanwhile)?;
    parent.as_table_like_mut().and_then(|t| t.remove(last)).map(drop).ok_or_else(changed_meanwhile)
}

/// Take entries out of one file, keeping the rest (TOML with its own
/// formatting and comments; a byte-order mark and final newline kept). A
/// linked file (dotfiles) is changed where it really is, the link stays;
/// the new text replaces it atomically with its permissions, and only if
/// nothing changed it since it was read.
fn cut_entries(path: &Path, format: Format, entries: &[&[String]]) -> Result<()> {
    use crate::trust::Located;
    let target = match crate::trust::locate(path) {
        Located::At(target) => target,
        Located::Absent => return Err(changed_meanwhile()),
        Located::Broken => bail!("cannot read {}", path.display()),
    };
    let raw = std::fs::read(&target)?;
    let original = std::str::from_utf8(&raw).with_context(|| format!("{} is not UTF-8", path.display()))?;
    let bom = original.starts_with('\u{feff}');
    let body = original.trim_start_matches('\u{feff}');
    let mut out = match format {
        Format::Json => {
            let mut doc: Value = serde_json::from_str(body)?;
            for key_path in entries {
                cut_json(&mut doc, key_path)?;
            }
            let mut text = serde_json::to_string_pretty(&doc)?;
            if body.ends_with('\n') {
                text.push('\n');
            }
            text
        }
        Format::Toml => {
            let mut doc: toml_edit::DocumentMut = body.parse()?;
            for key_path in entries {
                cut_toml(&mut doc, key_path)?;
            }
            doc.to_string()
        }
    };
    if bom {
        out.insert(0, '\u{feff}');
    }
    if out.is_empty() && !body.is_empty() {
        bail!("refusing to write an empty file over {}", path.display());
    }
    // The `.bak` copy the UI promises, beside the name the user knows.
    let backup_name = format!("{}.bak", path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default());
    std::fs::copy(&target, path.with_file_name(backup_name)).with_context(|| format!("back up {}", path.display()))?;
    match crate::trust::swap_in(&target, out.as_bytes(), Some(&raw), 0o600) {
        Ok(true) => Ok(()),
        Ok(false) => Err(changed_meanwhile()),
        Err(e) => Err(anyhow::Error::from(e).context(format!("write {}", path.display()))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::test_dir;

    fn homes(tag: &str) -> Homes {
        Homes { home: test_dir(tag), env: HashMap::new() }
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    const CLAUDE: &str = r#"{
  "numStartups": 3,
  "mcpServers": {
    "linear": {"type": "http", "url": "https://mcp.linear.app/mcp"},
    "fs": {"type": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem"], "env": {"TOKEN": "s3cret"}},
    "vars": {"command": "x", "env": {"T": "${TOKEN}"}},
    "sse": {"type": "sse", "url": "https://x.example/sse"}
  },
  "projects": {
    "/work/shop": {"mcpServers": {"db": {"command": "pg-mcp"}}, "disabledMcpServers": ["db"]}
  }
}
"#;

    const CODEX: &str = "# my codex config\nmodel = \"gpt-5.5\"\n\n[mcp_servers.linear]\nurl = \"https://mcp.linear.app/mcp\"\n\n[mcp_servers.docs]\ncommand = \"npx\"\nargs = [\"-y\", \"@upstash/context7-mcp\"]\nenv = { KEY = \"v\" }\n";

    fn entry(spelling: Spelling, json: &str) -> Option<DraftKind> {
        read_entry("x", &serde_json::from_str(json).unwrap(), spelling).map(|e| e.draft.kind)
    }

    #[test]
    fn entries_are_read_or_left_out() {
        assert!(matches!(entry(Spelling::McpServers, r#"{"command":"npx","args":["a"],"env":{"K":"v"}}"#), Some(DraftKind::Command { .. })));
        assert!(matches!(entry(Spelling::McpServers, r#"{"type":"local","command":"npx","tools":["*"]}"#), Some(DraftKind::Command { .. })), "Copilot's spelling");
        assert!(entry(Spelling::McpServers, r#"{"command":"npx","tools":["read"]}"#).is_none(), "a tool filter isn't carried");
        assert!(entry(Spelling::McpServers, r#"{"type":"sse","url":"https://x"}"#).is_none());
        assert!(entry(Spelling::McpServers, r#"{"url":"https://x","oauth":{"clientId":"a"}}"#).is_none(), "unknown keys");
        assert!(entry(Spelling::McpServers, r#"{"command":"x","args":[1]}"#).is_none());
        assert!(entry(Spelling::Gemini, r#"{"url":"https://g/sse"}"#).is_none(), "Gemini's url is SSE");
        assert!(matches!(entry(Spelling::Gemini, r#"{"httpUrl":"https://g/mcp"}"#), Some(DraftKind::Http { .. })));
        assert!(entry(Spelling::Gemini, r#"{"command":"x","env":{"K":"$HOME"}}"#).is_none());
        assert!(entry(Spelling::Pasted, r#"{"url":"https://c/sse","autoApprove":[]}"#).is_none(), "Cline SSE");
        assert!(matches!(entry(Spelling::Pasted, r#"{"type":"streamableHttp","url":"https://c/mcp"}"#), Some(DraftKind::Http { .. })));
        assert!(matches!(entry(Spelling::McpServers, r#"{"serverUrl":"https://w/mcp"}"#), Some(DraftKind::Http { .. })));
        let oc = entry(Spelling::OpenCode, r#"{"type":"local","command":["bun","x.ts"],"environment":{"A":"1"}}"#);
        assert_eq!(oc, Some(DraftKind::Command { command: "bun".into(), args: vec!["x.ts".into()], env: vec![("A".into(), "1".into())] }));
        assert!(entry(Spelling::OpenCode, r#"{"type":"remote","url":"https://o","headers":{"A":"{env:T}"}}"#).is_none());
        assert!(matches!(entry(Spelling::CodexToml, r#"{"url":"https://c","http_headers":{"A":"b"}}"#), Some(DraftKind::Http { .. })));
        let off = read_entry("Bad Name!", &serde_json::json!({"command": "x", "enabled": false}), Spelling::McpServers).unwrap();
        assert!(off.disabled);
        assert_eq!(off.draft.name, "Bad-Name");
    }

    #[test]
    fn reads_claude_codex_and_gemini_files() {
        let h = homes("read");
        write(&h.home.join(".claude.json"), CLAUDE);
        write(&h.home.join(".codex").join("config.toml"), CODEX);
        write(&h.home.join(".gemini").join("settings.json"), r#"{"mcpServers": {"sse": {"url": "https://g.example/sse"}, "web": {"httpUrl": "https://g.example/mcp"}}}"#);
        let found: Vec<Found> = user_locations(&h).iter().flat_map(read_location).collect();
        let names: Vec<(&str, &str)> = found.iter().map(|f| (f.location.agent, f.entry.config_name.as_str())).collect();
        // TOML tables come back sorted by name.
        assert_eq!(names, vec![("claude_code", "linear"), ("claude_code", "fs"), ("claude_code", "db"), ("codex", "docs"), ("codex", "linear"), ("gemini", "web")]);
        let db = &found[2];
        assert!(db.entry.disabled, "Claude's per-folder switch counts");
        assert_eq!(db.project_path.as_deref(), Some("/work/shop"));
        assert_eq!(db.key_path, vec!["projects", "/work/shop", "mcpServers", "db"]);
        let DraftKind::Command { env, .. } = &found[1].entry.draft.kind else { panic!() };
        assert_eq!(env, &vec![("TOKEN".to_string(), "s3cret".to_string())]);
        let DraftKind::Command { env, .. } = &found[3].entry.draft.kind else { panic!() };
        assert_eq!(env, &vec![("KEY".to_string(), "v".to_string())]);

        let store = McpStore::at(test_dir("read-store"));
        let rows = discover(&h, &store);
        let linear = rows.iter().find(|r| r.name == "linear").unwrap();
        assert_eq!(linear.agents, vec!["claude_code", "codex"], "merged across agents");
        assert_eq!(linear.files.len(), 2);
        let web = rows.iter().find(|r| r.name == "web").unwrap();
        assert!(web.removes_from.is_empty(), "Gemini keeps its copy: it doesn't get Cosmo's list");
    }

    #[test]
    fn claude_config_dir_and_older_file() {
        let mut h = homes("claude-dir");
        assert_eq!(h.claude_file(), h.home.join(".claude.json"));
        write(&h.home.join(".claude").join(".config.json"), "{}");
        assert_eq!(h.claude_file(), h.home.join(".claude").join(".config.json"));
        h.env.insert("CLAUDE_CONFIG_DIR".into(), "/elsewhere".into());
        assert_eq!(h.claude_file(), PathBuf::from("/elsewhere").join(".claude.json"));
    }

    #[test]
    fn copy_leaves_the_agents_alone_and_keeps_scope() {
        let h = homes("copy");
        write(&h.home.join(".claude.json"), CLAUDE);
        let before = std::fs::read_to_string(h.home.join(".claude.json")).unwrap();
        let store = McpStore::at(test_dir("copy-store"));
        let rows = discover(&h, &store);
        let fs = copy(&store, rows.iter().find(|r| r.name == "fs").unwrap()).unwrap();
        assert_eq!(fs.saved_keys(), ["TOKEN".to_string()]);
        assert_eq!(super::super::vault::get(&fs.id).env.get("TOKEN").map(String::as_str), Some("s3cret"));
        let db = copy(&store, rows.iter().find(|r| r.name == "db").unwrap()).unwrap();
        assert_eq!(db.workspaces, Workspaces::only(vec![workspace_key(Path::new("/work/shop"))]));
        assert_eq!(db.agents_off, vec!["claude_code".to_string()], "off in Claude stays off for Claude");
        assert_eq!(std::fs::read_to_string(h.home.join(".claude.json")).unwrap(), before, "Copy never writes an agent's file");
        assert!(!discover(&h, &store).iter().any(|r| r.name == "fs"), "a server the list has isn't offered again");
        assert_eq!(copy(&store, rows.iter().find(|r| r.name == "fs").unwrap()).unwrap().id, fs.id, "copying again returns it");
    }

    #[test]
    fn move_takes_it_out_with_a_backup() {
        let h = homes("move");
        write(&h.home.join(".claude.json"), CLAUDE);
        write(&h.home.join(".codex").join("config.toml"), CODEX);
        let store = McpStore::at(test_dir("move-store"));
        let rows = discover(&h, &store);
        let linear = rows.iter().find(|r| r.name == "linear").unwrap();
        let (server, edited) = move_to(&store, linear).unwrap();
        assert_eq!(server.name, "linear");
        assert_eq!(edited.len(), 2);
        let claude: Value = serde_json::from_str(&std::fs::read_to_string(h.home.join(".claude.json")).unwrap()).unwrap();
        assert!(claude["mcpServers"].get("linear").is_none());
        assert!(claude["mcpServers"].get("fs").is_some() && claude["numStartups"] == 3, "the rest stays");
        let codex = std::fs::read_to_string(h.home.join(".codex").join("config.toml")).unwrap();
        assert!(!codex.contains("[mcp_servers.linear]") && codex.contains("# my codex config") && codex.contains("[mcp_servers.docs]"), "{codex}");
        assert_eq!(std::fs::read_to_string(h.home.join(".claude.json.bak")).unwrap(), CLAUDE);
        assert_eq!(std::fs::read_to_string(h.home.join(".codex").join("config.toml.bak")).unwrap(), CODEX);
    }

    #[test]
    fn move_keeps_a_linked_file_its_key_order_and_its_permissions() {
        let h = homes("move-link");
        let real = h.home.join("dotfiles").join("claude.json");
        let order = "{\n  \"zeta\": 1,\n  \"mcpServers\": {\n    \"linear\": {\"type\": \"http\", \"url\": \"https://mcp.linear.app/mcp\"},\n    \"b\": {\"command\": \"b\"},\n    \"a\": {\"command\": \"a\"}\n  },\n  \"alpha\": 2\n}\n";
        write(&real, order);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
            std::os::unix::fs::symlink(&real, h.home.join(".claude.json")).unwrap();
        }
        #[cfg(not(unix))]
        write(&h.home.join(".claude.json"), order);
        let store = McpStore::at(test_dir("move-link-store"));
        let rows = discover(&h, &store);
        move_to(&store, rows.iter().find(|r| r.name == "linear").unwrap()).unwrap();
        let file = h.home.join(".claude.json");
        let text = std::fs::read_to_string(&file).unwrap();
        assert_eq!(text, "{\n  \"zeta\": 1,\n  \"mcpServers\": {\n    \"b\": {\n      \"command\": \"b\"\n    },\n    \"a\": {\n      \"command\": \"a\"\n    }\n  },\n  \"alpha\": 2\n}\n");
        assert_eq!(std::fs::read_to_string(h.home.join(".claude.json.bak")).unwrap(), order);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert!(std::fs::symlink_metadata(&file).unwrap().file_type().is_symlink(), "the link stays a link");
            assert_eq!(std::fs::read_to_string(&real).unwrap(), text);
            assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn move_refuses_a_file_changed_meanwhile() {
        let h = homes("move-race");
        write(&h.home.join(".claude.json"), CLAUDE);
        let store = McpStore::at(test_dir("move-race-store"));
        let rows = discover(&h, &store);
        let linear = rows.iter().find(|r| r.name == "linear").unwrap();
        write(&h.home.join(".claude.json"), "{\"mcpServers\": {}}\n");
        assert!(move_to(&store, linear).is_err(), "the entry is gone: nothing to take out");
        assert_eq!(std::fs::read_to_string(h.home.join(".claude.json")).unwrap(), "{\"mcpServers\": {}}\n");
    }

    #[test]
    fn a_repos_own_file_is_listed() {
        let root = test_dir("repo");
        write(&root.join(".mcp.json"), r#"{"mcpServers": {"playwright": {"command": "npx", "args": ["@playwright/mcp@latest"]}}}"#);
        let rows = repo_servers(&root);
        assert_eq!(rows.len(), 1);
        assert!(rows[0].found[0].location.project);
        assert_eq!(rows[0].detail, "npx @playwright/mcp@latest");
    }
}
