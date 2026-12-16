//! Giving an agent Cosmo's servers when a session starts, in the way each
//! CLI documents for one run, without touching the agent's own settings:
//!
//! - Claude Code: a JSON file of `mcpServers`, passed as the single word
//!   `--mcp-config=<file>` (the option takes every value after it).
//! - Codex: `-c mcp_servers.<name>.<key>=<TOML value>` overrides; dotted
//!   keys add to the user's servers rather than replacing them.
//! - OpenCode: its inline configuration variable `OPENCODE_CONFIG_CONTENT`,
//!   merged into the one the user set (version 2 keeps servers one level
//!   deeper).
//! - Copilot CLI: `--additional-mcp-config @<file>`. Amp: `--mcp-config <file>`.
//!
//! Cosmo's own server ([`super::server`]) comes first, unless it is turned
//! off or the workspace is on another machine (where the `cosmo` path here
//! means nothing): `cosmo mcp serve` with the workspace, run and role as
//! arguments, since an agent may start servers with few of its own
//! variables; a session in Plan mode gets `--access plan` (read-only tools,
//! [`super::server::Access`]). A server of the user's with the same name
//! takes its place.
//!
//! Saved values never appear on a command line or in a file. A command
//! server with saved environment starts through `cosmo mcp run <id>`
//! ([`super::bridge`]), which reads them from the keychain. A URL server's
//! saved headers travel in environment variables of the agent, which the
//! agent's configuration names: `${VAR}` for Claude Code, `{env:VAR}` for
//! OpenCode, `env_http_headers` for Codex. Copilot and Amp cannot name a
//! variable there, so a URL server with saved headers is left out for them
//! (and the reason is given). The variables are named after the server's id
//! and end in `_TOKEN`, which Codex's default filter keeps out of the
//! commands it runs.
//!
//! Files written for a run are named `<run id>.mcp-<agent>.json` in the
//! runs folder, so deleting a session's `<run id>.*` files takes them too.

use super::server::Access;
use super::{Endpoint, McpServer, McpStore, Saved, Workspaces, agent_key, same_name, vault};
use crate::providers::AgentKind;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};

/// A server ready for a launch, with its saved values.
#[derive(Clone, Debug)]
pub struct Ready {
    pub server: McpServer,
    pub saved: Saved,
}

/// What a launch gets: arguments (placed before the prompt), environment,
/// the files written for it, and the servers left out with the reason.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Delivery {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub files: Vec<PathBuf>,
    pub skipped: Vec<String>,
}

/// The servers on for `agent` in the workspace at `root`, delivered to it.
/// Reads the keychain, so it belongs off the UI thread. `files_dir` takes
/// the run's files, `cli` is the `cosmo` program, `base_env` the launch's
/// environment so far, `opencode_v2` whether the OpenCode started is
/// version 2 or later, `cosmo_server` whether Cosmo's own server goes too
/// (Settings → MCP servers).
#[allow(clippy::too_many_arguments)]
pub fn for_launch(agent: AgentKind, opencode_v2: bool, cosmo_server: bool, root: &Path, files_dir: &Path, run_id: &str, cli: &Path, base_env: &[(String, String)]) -> Delivery {
    for_launch_as(agent, Access::Full, opencode_v2, cosmo_server, root, files_dir, run_id, cli, base_env)
}

/// [`for_launch`] for a session with `access` (Plan mode: [`Access::Plan`],
/// see [`Access::of`]): Cosmo's own server then offers only tools that
/// read, ask or tell.
#[allow(clippy::too_many_arguments)]
pub fn for_launch_as(agent: AgentKind, access: Access, opencode_v2: bool, cosmo_server: bool, root: &Path, files_dir: &Path, run_id: &str, cli: &Path, base_env: &[(String, String)]) -> Delivery {
    let Some(key) = agent_key(agent) else { return Delivery::default() };
    let mut ready: Vec<Ready> = McpStore::user()
        .for_launch(key, Some(root))
        .into_iter()
        .map(|server| {
            let saved = if server.saved_keys().is_empty() { Saved::default() } else { vault::get(&server.id) };
            Ready { server, saved }
        })
        .collect();
    if cosmo_server && crate::remote::place_of(root).is_none() && !ready.iter().any(|r| same_name(&r.server.name, super::server::NAME)) {
        let role = base_env.iter().rev().find(|(k, _)| k == "COSMO_ROLE").map(|(_, v)| v.as_str());
        let mut own = own_server(cli, root, run_id, role);
        if access == Access::Plan
            && let Endpoint::Command { args, .. } = &mut own.server.endpoint
        {
            args.extend(["--access".to_string(), Access::Plan.name().to_string()]);
        }
        ready.insert(0, own);
    }
    deliver_as(agent, opencode_v2, &ready, files_dir, run_id, cli, base_env)
}

/// Cosmo's own server for a session of run `run_id` in the workspace at `root`.
pub fn own_server(cli: &Path, root: &Path, run_id: &str, role: Option<&str>) -> Ready {
    let mut args: Vec<String> = ["mcp", "serve", "--workspace"].map(String::from).into();
    args.push(root.display().to_string());
    args.extend(["--run".to_string(), run_id.to_string()]);
    if let Some(role) = role.filter(|r| !r.trim().is_empty()) {
        args.extend(["--role".to_string(), role.to_string()]);
    }
    let server = McpServer {
        id: super::server::NAME.into(),
        name: super::server::NAME.into(),
        endpoint: Endpoint::Command { command: cli.display().to_string(), args, env_keys: vec![] },
        agents_off: vec![],
        workspaces: Workspaces::default(),
    };
    Ready { server, saved: Saved::default() }
}

/// [`for_launch`] with the servers given (the OpenCode version follows the agent).
pub fn deliver(agent: AgentKind, servers: &[Ready], files_dir: &Path, run_id: &str, cli: &Path, base_env: &[(String, String)]) -> Delivery {
    deliver_as(agent, agent.id() == "opencode2", servers, files_dir, run_id, cli, base_env)
}

/// The agents Cosmo hands servers to, and how.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Recipient {
    Claude,
    Codex,
    OpenCode { nested: bool },
    Copilot,
    Amp,
}

impl Recipient {
    fn of(agent: AgentKind, opencode_v2: bool) -> Option<Recipient> {
        Some(match agent_key(agent)? {
            "claude_code" => Recipient::Claude,
            "codex" => Recipient::Codex,
            "opencode" => Recipient::OpenCode { nested: opencode_v2 },
            "copilot" => Recipient::Copilot,
            "amp" => Recipient::Amp,
            _ => return None,
        })
    }

    /// The agent can name an environment variable as a header's value.
    fn names_variables(self) -> bool {
        !matches!(self, Recipient::Copilot | Recipient::Amp)
    }
}

/// A saved header as the agent sees it: the header's name and the
/// variable that holds its value.
struct HeaderVar {
    header: String,
    var: String,
}

/// How the agent reaches one server.
enum Reach {
    Spawn { program: String, args: Vec<String> },
    Url { url: String, headers: Vec<HeaderVar> },
}

/// The variable for the `n`th saved header of the server with id `id`:
/// `COSMO_MCP_<8 hex of its id's SHA-256>_HEADER_<n>_TOKEN`. Named after the
/// id, not the name, so two servers (`my-db`, `my_db`) never share one; the
/// `_TOKEN` ending keeps it out of the shell commands Codex runs (its
/// default environment filter drops `*TOKEN*`).
fn header_var(id: &str, n: usize) -> String {
    use sha2::{Digest, Sha256};
    let hash: String = Sha256::digest(id.as_bytes()).iter().take(4).map(|b| format!("{b:02X}")).collect();
    format!("COSMO_MCP_{hash}_HEADER_{n}_TOKEN")
}

/// How `r` is reached; its saved header values go into `env`.
fn reach(r: &Ready, cli: &Path, env: &mut Vec<(String, String)>) -> Reach {
    match &r.server.endpoint {
        Endpoint::Command { command, args, env_keys } if env_keys.is_empty() => Reach::Spawn { program: command.clone(), args: args.clone() },
        Endpoint::Command { .. } => Reach::Spawn { program: cli.display().to_string(), args: vec!["mcp".into(), "run".into(), r.server.id.clone()] },
        Endpoint::Http { url, header_keys } => {
            let headers = header_keys
                .iter()
                .enumerate()
                .map(|(i, header)| {
                    let var = header_var(&r.server.id, i + 1);
                    env.push((var.clone(), r.saved.headers.get(header).cloned().unwrap_or_default()));
                    HeaderVar { header: header.clone(), var }
                })
                .collect();
            Reach::Url { url: url.clone(), headers }
        }
    }
}

/// `value` as a TOML string: a literal string when it can be one (no
/// escapes, which a Windows command line handles badly), else a basic one.
pub fn toml_string(value: &str) -> String {
    let awkward = |c: char| c == '\'' || c == '\u{7f}' || (c.is_control() && c != '\t');
    if !value.chars().any(awkward) {
        return format!("'{value}'");
    }
    let mut out = String::from('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() || c == '\u{7f}' => out.push_str(&format!("\\u{:04X}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// A TOML key: bare when it may be, else quoted.
fn toml_key(k: &str) -> String {
    let bare = !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if bare { k.to_string() } else { toml_string(k) }
}

/// Write `value` to `dir/name`; the path, or `None` when it could not be written.
fn put(dir: &Path, name: &str, value: &Value) -> Option<PathBuf> {
    let path = dir.join(name);
    crate::store::write_json(&path, value).ok().map(|_| path)
}

fn deliver_as(agent: AgentKind, opencode_v2: bool, servers: &[Ready], files_dir: &Path, run_id: &str, cli: &Path, base_env: &[(String, String)]) -> Delivery {
    let mut d = Delivery::default();
    let Some(to) = Recipient::of(agent, opencode_v2) else { return d };
    if servers.is_empty() {
        return d;
    }
    // Servers this agent can't be given without writing a secret down.
    let usable: Vec<&Ready> = servers
        .iter()
        .filter(|r| {
            let blocked = !to.names_variables() && r.server.is_http() && !r.server.saved_keys().is_empty();
            if blocked {
                d.skipped.push(format!("{}: {} is left out, as its saved headers would have to be written into a file", agent.label(), r.server.name));
            }
            !blocked
        })
        .collect();
    match to {
        Recipient::Claude => {
            let mut list = Map::new();
            for r in &usable {
                let entry = match reach(r, cli, &mut d.env) {
                    Reach::Spawn { program, args } => json!({ "type": "stdio", "command": program, "args": args }),
                    Reach::Url { url, headers } => {
                        let mut e = json!({ "type": "http", "url": url });
                        if !headers.is_empty() {
                            e["headers"] = headers.into_iter().map(|h| (h.header, Value::String(format!("${{{}}}", h.var)))).collect::<Map<_, _>>().into();
                        }
                        e
                    }
                };
                list.insert(r.server.name.clone(), entry);
            }
            if let Some(path) = put(files_dir, &format!("{run_id}.mcp-claude.json"), &json!({ "mcpServers": list })) {
                d.args.push(format!("--mcp-config={}", path.display()));
                d.files.push(path);
            }
        }
        Recipient::Codex => {
            for r in &usable {
                let prefix = format!("mcp_servers.{}", r.server.name);
                let mut set = |key: &str, value: String| d.args.extend(["-c".to_string(), format!("{prefix}.{key}={value}")]);
                match reach(r, cli, &mut d.env) {
                    Reach::Spawn { program, args } => {
                        set("command", toml_string(&program));
                        set("args", format!("[{}]", args.iter().map(|a| toml_string(a)).collect::<Vec<_>>().join(",")));
                    }
                    Reach::Url { url, headers } => {
                        set("url", toml_string(&url));
                        if !headers.is_empty() {
                            let table = headers.iter().map(|h| format!("{}={}", toml_key(&h.header), toml_string(&h.var))).collect::<Vec<_>>().join(",");
                            set("env_http_headers", format!("{{{table}}}"));
                        }
                    }
                }
            }
        }
        Recipient::OpenCode { nested } => opencode(&mut d, nested, &usable, cli, base_env),
        Recipient::Copilot | Recipient::Amp => {
            let copilot = to == Recipient::Copilot;
            let mut list = Map::new();
            for r in &usable {
                let mut entry = match reach(r, cli, &mut d.env) {
                    Reach::Spawn { program, args } if copilot => json!({ "type": "local", "command": program, "args": args }),
                    Reach::Spawn { program, args } => json!({ "command": program, "args": args }),
                    Reach::Url { url, .. } if copilot => json!({ "type": "http", "url": url }),
                    Reach::Url { url, .. } => json!({ "url": url }),
                };
                if copilot {
                    // Copilot asks which of a server's tools may be used: all of them.
                    entry["tools"] = json!(["*"]);
                }
                list.insert(r.server.name.clone(), entry);
            }
            if list.is_empty() {
                return d;
            }
            let (file, body) = if copilot { ("copilot", json!({ "mcpServers": list })) } else { ("amp", Value::Object(list)) };
            if let Some(path) = put(files_dir, &format!("{run_id}.mcp-{file}.json"), &body) {
                if copilot {
                    d.args.extend(["--additional-mcp-config".to_string(), format!("@{}", path.display())]);
                } else {
                    d.args.extend(["--mcp-config".to_string(), path.display().to_string()]);
                }
                d.files.push(path);
            }
        }
    }
    d
}

/// OpenCode: Cosmo's servers merged into the inline configuration the
/// user gave (in the launch's environment or Cosmo's own); a same-named
/// server of the user's stays as it is.
fn opencode(d: &mut Delivery, nested: bool, servers: &[&Ready], cli: &Path, base_env: &[(String, String)]) {
    const VAR: &str = "OPENCODE_CONFIG_CONTENT";
    let given = base_env.iter().rev().find(|(k, _)| k == VAR).map(|(_, v)| v.clone()).or_else(|| std::env::var(VAR).ok());
    let mut config = match given.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        None => Map::new(),
        Some(text) => match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(m)) => m,
            // Comments or anything else a rewrite would lose: theirs stays untouched.
            _ => {
                d.skipped.push(format!("OpenCode: {VAR} is not plain JSON, so the session starts without Cosmo's servers"));
                return;
            }
        },
    };
    let mut mcp = match config.remove("mcp") {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    let mut list = if nested {
        match mcp.remove("servers") {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        }
    } else {
        mcp
    };
    for r in servers {
        if list.contains_key(&r.server.name) {
            continue;
        }
        let mut entry = match reach(r, cli, &mut d.env) {
            Reach::Spawn { program, args } => json!({ "type": "local", "command": std::iter::once(program).chain(args).collect::<Vec<_>>() }),
            Reach::Url { url, headers } => {
                let mut e = json!({ "type": "remote", "url": url });
                if !headers.is_empty() {
                    e["headers"] = headers.into_iter().map(|h| (h.header, Value::String(format!("{{env:{}}}", h.var)))).collect::<Map<_, _>>().into();
                }
                e
            }
        };
        if !nested {
            entry["enabled"] = Value::Bool(true);
        }
        list.insert(r.server.name.clone(), entry);
    }
    let mcp = if nested {
        let mut outer = Map::new();
        outer.insert("servers".into(), Value::Object(list));
        outer
    } else {
        list
    };
    config.insert("mcp".into(), Value::Object(mcp));
    d.env.push((VAR.to_string(), Value::Object(config).to_string()));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::{Workspaces, test_dir};
    use std::collections::BTreeMap;

    fn server(name: &str, endpoint: Endpoint) -> McpServer {
        McpServer { id: format!("mcp-{name}"), name: name.into(), endpoint, agents_off: vec![], workspaces: Workspaces::default() }
    }

    const ENV_SECRET: &str = "s3cret-env";
    const HEADER_SECRET: &str = "Bearer s3cret-header";

    /// files (plain command), db (command with a saved variable), tracker
    /// (URL with a saved header), docs (URL, browser sign-in).
    fn four() -> Vec<Ready> {
        let files = server("files", Endpoint::Command { command: "npx".into(), args: vec!["-y".into(), "@modelcontextprotocol/server-filesystem".into(), "D:\\src".into()], env_keys: vec![] });
        let db = server("db", Endpoint::Command { command: "db-mcp".into(), args: vec![], env_keys: vec!["DB_PASSWORD".into()] });
        let tracker = server("tracker", Endpoint::Http { url: "https://tracker.example/mcp".into(), header_keys: vec!["Authorization".into()] });
        let docs = server("docs", Endpoint::Http { url: "https://docs.example/mcp".into(), header_keys: vec![] });
        vec![
            Ready { server: files, saved: Saved::default() },
            Ready { server: db, saved: Saved { env: BTreeMap::from([("DB_PASSWORD".into(), ENV_SECRET.into())]), headers: BTreeMap::new() } },
            Ready { server: tracker, saved: Saved { env: BTreeMap::new(), headers: BTreeMap::from([("Authorization".into(), HEADER_SECRET.into())]) } },
            Ready { server: docs, saved: Saved::default() },
        ]
    }

    fn cli() -> PathBuf {
        PathBuf::from("/usr/local/bin/cosmo")
    }

    fn no_secret_written(d: &Delivery) {
        let args = d.args.join(" ");
        assert!(!args.contains("s3cret"), "{args}");
        for f in &d.files {
            let text = std::fs::read_to_string(f).unwrap();
            assert!(!text.contains("s3cret"), "{text}");
        }
    }

    fn json_file(p: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    #[test]
    fn claude_code_reads_one_file() {
        let dir = test_dir("deliver-claude");
        let d = deliver(AgentKind::CLAUDE_CODE, &four(), &dir, "run7", &cli(), &[]);
        let file = dir.join("run7.mcp-claude.json");
        assert_eq!(d.args, [format!("--mcp-config={}", file.display())]);
        assert_eq!(d.files, std::slice::from_ref(&file));
        let list = &json_file(&file)["mcpServers"];
        assert_eq!(list["files"], json!({"type": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\src"]}));
        assert_eq!(list["db"], json!({"type": "stdio", "command": "/usr/local/bin/cosmo", "args": ["mcp", "run", "mcp-db"]}), "saved variables go through the bridge");
        let var = header_var("mcp-tracker", 1);
        assert_eq!(list["tracker"], json!({"type": "http", "url": "https://tracker.example/mcp", "headers": {"Authorization": format!("${{{var}}}")}}));
        assert_eq!(list["docs"], json!({"type": "http", "url": "https://docs.example/mcp"}));
        assert_eq!(d.env, [(var, HEADER_SECRET.to_string())]);
        assert!(d.skipped.is_empty());
        no_secret_written(&d);
        let teams = AgentKind::from_id("claude_agent_teams").unwrap();
        assert_eq!(deliver(teams, &four(), &dir, "run8", &cli(), &[]).args.len(), 1, "Agent Teams is Claude Code");
    }

    #[test]
    fn codex_gets_overrides() {
        let d = deliver(AgentKind::CODEX, &four(), Path::new("."), "r", &cli(), &[]);
        let headers = format!("mcp_servers.tracker.env_http_headers={{Authorization='{}'}}", header_var("mcp-tracker", 1));
        let expected = [
            "mcp_servers.files.command='npx'",
            "mcp_servers.files.args=['-y','@modelcontextprotocol/server-filesystem','D:\\src']",
            "mcp_servers.db.command='/usr/local/bin/cosmo'",
            "mcp_servers.db.args=['mcp','run','mcp-db']",
            "mcp_servers.tracker.url='https://tracker.example/mcp'",
            headers.as_str(),
            "mcp_servers.docs.url='https://docs.example/mcp'",
        ];
        let pairs: Vec<&str> = d.args.chunks(2).map(|c| {
            assert_eq!(c[0], "-c");
            c[1].as_str()
        }).collect();
        assert_eq!(pairs, expected);
        assert!(d.files.is_empty());
        no_secret_written(&d);
    }

    #[test]
    fn toml_strings() {
        assert_eq!(toml_string("plain C:\\path"), "'plain C:\\path'");
        assert_eq!(toml_string("it's"), r#""it's""#);
        assert_eq!(toml_string("a\"b'\n\u{1}"), r#""a\"b'\n\u0001""#);
        assert_eq!(toml_key("X-Api-Key"), "X-Api-Key");
        assert_eq!(toml_key("has space"), "'has space'");
    }

    #[test]
    fn opencode_merges_into_the_users_config() {
        let opencode = AgentKind::from_id("opencode").unwrap();
        let mine = vec![("OPENCODE_CONFIG_CONTENT".to_string(), r#"{"model":"m","mcp":{"files":{"type":"local","command":["my-files"]}}}"#.to_string())];
        let d = deliver(opencode, &four(), Path::new("."), "r", &cli(), &mine);
        assert!(d.args.is_empty() && d.files.is_empty());
        let (_, text) = d.env.iter().find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT").unwrap();
        let v: Value = serde_json::from_str(text).unwrap();
        assert_eq!(v["model"], "m");
        assert_eq!(v["mcp"]["files"]["command"], json!(["my-files"]), "the user's own server of that name stays");
        assert_eq!(v["mcp"]["db"], json!({"type": "local", "command": ["/usr/local/bin/cosmo", "mcp", "run", "mcp-db"], "enabled": true}));
        let var = header_var("mcp-tracker", 1);
        assert_eq!(v["mcp"]["tracker"]["headers"]["Authorization"], format!("{{env:{var}}}"));
        assert!(!text.contains("s3cret"));
        assert!(d.env.iter().any(|(k, v)| *k == var && v == HEADER_SECRET));
        let v2 = deliver(AgentKind::from_id("opencode2").unwrap(), &four(), Path::new("."), "r", &cli(), &[]);
        let v2: Value = serde_json::from_str(&v2.env.iter().find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT").unwrap().1).unwrap();
        assert_eq!(v2["mcp"]["servers"]["docs"], json!({"type": "remote", "url": "https://docs.example/mcp"}));
        let jsonc = vec![("OPENCODE_CONFIG_CONTENT".to_string(), "{ /* mine */ }".to_string())];
        let left = deliver(opencode, &four(), Path::new("."), "r", &cli(), &jsonc);
        assert!(left.env.is_empty() && left.skipped.len() == 1);
    }

    #[test]
    fn copilot_and_amp_get_files_without_secret_headers() {
        let dir = test_dir("deliver-copilot");
        let c = deliver(AgentKind::from_id("copilot").unwrap(), &four(), &dir, "r", &cli(), &[]);
        let file = dir.join("r.mcp-copilot.json");
        assert_eq!(c.args, ["--additional-mcp-config".to_string(), format!("@{}", file.display())]);
        let v = json_file(&file);
        assert!(v["mcpServers"].get("tracker").is_none());
        assert_eq!(v["mcpServers"]["docs"], json!({"type": "http", "url": "https://docs.example/mcp", "tools": ["*"]}));
        assert_eq!(v["mcpServers"]["files"]["type"], "local");
        assert_eq!(c.skipped.len(), 1);
        assert!(c.env.is_empty(), "no variable for a server that was left out");
        no_secret_written(&c);
        let a = deliver(AgentKind::from_id("amp").unwrap(), &four(), &dir, "r", &cli(), &[]);
        let file = dir.join("r.mcp-amp.json");
        assert_eq!(a.args, ["--mcp-config".to_string(), file.display().to_string()]);
        let v = json_file(&file);
        assert_eq!(v["files"]["command"], "npx");
        assert_eq!(v["docs"], json!({"url": "https://docs.example/mcp"}));
        // Only a server with saved headers: nothing to hand over.
        let only = vec![four().remove(2)];
        let none = deliver(AgentKind::from_id("amp").unwrap(), &only, &dir, "q", &cli(), &[]);
        assert!(none.args.is_empty() && none.files.is_empty() && none.skipped.len() == 1);
    }

    #[test]
    fn every_session_gets_cosmos_own_server() {
        let dir = test_dir("deliver-own");
        let root = Path::new("/work/app");
        let env = vec![("COSMO_ROLE".to_string(), "lead".to_string())];
        let d = for_launch(AgentKind::CLAUDE_CODE, false, true, root, &dir, "run9", &cli(), &env);
        let list = &json_file(&dir.join("run9.mcp-claude.json"))["mcpServers"];
        assert_eq!(
            list["cosmo"],
            json!({"type": "stdio", "command": "/usr/local/bin/cosmo", "args": ["mcp", "serve", "--workspace", root.display().to_string(), "--run", "run9", "--role", "lead"]})
        );
        assert_eq!(d.args.len(), 1);
        let codex = for_launch(AgentKind::CODEX, false, true, root, &dir, "run9", &cli(), &env);
        assert!(codex.args.iter().any(|a| a == "mcp_servers.cosmo.command='/usr/local/bin/cosmo'"), "{:?}", codex.args);
        // Turned off in the settings: not there.
        let off = for_launch(AgentKind::CLAUDE_CODE, false, false, root, &dir, "run10", &cli(), &env);
        let file = dir.join("run10.mcp-claude.json");
        assert!(!file.exists() || json_file(&file)["mcpServers"].get("cosmo").is_none(), "{off:?}");
        assert_eq!(own_server(&cli(), root, "r", None).server.detail(), format!("/usr/local/bin/cosmo mcp serve --workspace {} --run r", root.display()));
    }

    #[test]
    fn other_agents_and_no_servers_get_nothing() {
        assert_eq!(deliver(AgentKind::ANTIGRAVITY, &four(), Path::new("."), "r", &cli(), &[]), Delivery::default());
        assert_eq!(deliver(AgentKind::CLAUDE_CODE, &[], Path::new("."), "r", &cli(), &[]), Delivery::default());
    }

    #[test]
    fn header_variables_are_per_server_and_filtered_by_codex() {
        let (a, b) = (header_var("mcp-1", 2), header_var("mcp-2", 2));
        assert_ne!(a, b, "two servers never share a variable");
        assert!(a.starts_with("COSMO_MCP_") && a.ends_with("_HEADER_2_TOKEN"), "{a}");
        assert!(a.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'), "{a}");
        // Same names apart from `-` and `_`: their own variables.
        let mut s1 = four().remove(2);
        let mut s2 = s1.clone();
        (s1.server.id, s1.server.name, s2.server.id, s2.server.name) = ("mcp-a".into(), "my-db".into(), "mcp-b".into(), "my_db".into());
        s2.saved.headers.insert("Authorization".into(), "Bearer other".into());
        let d = deliver(AgentKind::CLAUDE_CODE, &[s1, s2], &test_dir("deliver-vars"), "r", &cli(), &[]);
        assert_eq!(d.env.len(), 2);
        assert_ne!(d.env[0].0, d.env[1].0);
    }

    #[test]
    fn run_files_are_named_after_the_run_so_they_go_with_it() {
        let dir = test_dir("deliver-names");
        for agent in [AgentKind::CLAUDE_CODE, AgentKind::from_id("copilot").unwrap(), AgentKind::from_id("amp").unwrap()] {
            let d = deliver(agent, &four(), &dir, "run-5", &cli(), &[]);
            for f in &d.files {
                assert!(f.file_name().unwrap().to_string_lossy().starts_with("run-5."), "{f:?}");
            }
        }
    }

    #[test]
    fn a_plan_session_gets_the_read_only_server() {
        let dir = test_dir("deliver-plan");
        let root = Path::new("/work/app");
        for_launch_as(AgentKind::CLAUDE_CODE, Access::Plan, false, true, root, &dir, "p1", &cli(), &[]);
        let args = json_file(&dir.join("p1.mcp-claude.json"))["mcpServers"]["cosmo"]["args"].clone();
        assert_eq!(args.as_array().unwrap().iter().rev().take(2).collect::<Vec<_>>(), [&json!("plan"), &json!("--access")]);
        for_launch(AgentKind::CLAUDE_CODE, false, true, root, &dir, "p2", &cli(), &[]);
        let args = json_file(&dir.join("p2.mcp-claude.json"))["mcpServers"]["cosmo"]["args"].clone();
        assert!(!args.as_array().unwrap().contains(&json!("--access")));
    }
}
