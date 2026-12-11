//! "Custom server": reading what the user pastes into servers. Taken are
//! a server's URL, the command line that starts a server (variables first
//! if it needs them), a JSON block as other tools keep servers in
//! (`mcpServers`, `servers`, a bare name → entry map, or one entry), and
//! the agents' own add commands: `claude mcp add`, `claude mcp add-json`
//! and `codex mcp add` (any number of lines; other lines are ignored).

use super::agent_configs::{Spelling, read_entry};
use super::{Draft, DraftKind, clean_name};
use anyhow::{Result, anyhow, bail};
use serde_json::{Map, Value};

/// The servers in `text`, in order; an error says why none could be read.
pub fn parse(text: &str) -> Result<Vec<Draft>> {
    let text = text.trim();
    if text.is_empty() {
        bail!("paste a server's URL, the command that starts it, a JSON block of servers, or `claude mcp add` / `codex mcp add` lines");
    }
    if text.starts_with('{') {
        return from_json(text);
    }
    let add_lines: Vec<&str> = text.lines().map(str::trim).filter(|l| AddLine::kind_of(l).is_some()).collect();
    if !add_lines.is_empty() {
        return add_lines.into_iter().map(AddLine::read).collect();
    }
    if is_url(text) && !text.contains(char::is_whitespace) {
        return Ok(vec![Draft { name: name_from_url(text), kind: DraftKind::Http { url: text.to_string(), headers: vec![] } }]);
    }
    from_command_line(text)
}

fn is_url(s: &str) -> bool {
    ["https://", "http://"].iter().any(|p| s.get(..p.len()).is_some_and(|h| h.eq_ignore_ascii_case(p)))
}

/// A word that sets a variable: `NAME=value` with a shell-valid name.
fn assignment(word: &str) -> Option<(String, String)> {
    let (name, value) = word.split_once('=')?;
    let ok = name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    ok.then(|| (name.to_string(), value.to_string()))
}

/// `NAME=value … program args…`.
fn from_command_line(text: &str) -> Result<Vec<Draft>> {
    let words = crate::editor_settings::tokenize(text)?;
    let split = words.iter().position(|w| assignment(w).is_none()).ok_or_else(|| anyhow!("only variables, no command to start"))?;
    let env: Vec<(String, String)> = words[..split].iter().filter_map(|w| assignment(w)).collect();
    let command = words[split].clone();
    let args = words[split + 1..].to_vec();
    Ok(vec![Draft { name: name_from_command(&command, &args), kind: DraftKind::Command { command, args, env } }])
}

/// The JSON block's servers (see the module doc).
fn from_json(text: &str) -> Result<Vec<Draft>> {
    let v: Value = serde_json::from_str(text).map_err(|e| anyhow!("that block is not valid JSON ({e})"))?;
    let obj = v.as_object().ok_or_else(|| anyhow!("that block is not a JSON object"))?;
    let one_entry = ["command", "url", "httpUrl", "serverUrl"].iter().any(|k| obj.contains_key(*k));
    let servers: Map<String, Value> = match ["mcpServers", "servers"].iter().find_map(|k| obj.get(*k).and_then(Value::as_object)) {
        Some(list) => list.clone(),
        None if one_entry => Map::from_iter([(String::new(), v.clone())]),
        None => obj.clone(),
    };
    let mut drafts = vec![];
    let mut refused = vec![];
    for (name, entry) in &servers {
        match read_entry(name, entry, Spelling::Pasted) {
            Some(found) => drafts.push(found.draft),
            None if name.is_empty() => refused.push("the server".to_string()),
            None => refused.push(name.clone()),
        }
    }
    match (drafts.is_empty(), refused.is_empty()) {
        (true, true) => bail!("that block lists no servers"),
        (true, false) => bail!("Cosmo can't take {} as written: an SSE server, a value filled in from a variable, or a setting Cosmo doesn't pass on", refused.join(", ")),
        _ => Ok(drafts),
    }
}

/// One `claude mcp add…` / `codex mcp add` line.
struct AddLine {
    words: Vec<String>,
    /// The next word to read.
    at: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AddKind {
    Claude,
    ClaudeJson,
    Codex,
}

impl AddLine {
    fn kind_of(line: &str) -> Option<AddKind> {
        let mut w = line.split_whitespace();
        match (w.next()?, w.next()?, w.next()?) {
            ("claude", "mcp", "add") => Some(AddKind::Claude),
            ("claude", "mcp", "add-json") => Some(AddKind::ClaudeJson),
            ("codex", "mcp", "add") => Some(AddKind::Codex),
            _ => None,
        }
    }

    fn read(line: &str) -> Result<Draft> {
        let kind = Self::kind_of(line).ok_or_else(|| anyhow!("{line}: not an add command"))?;
        let mut cur = AddLine { words: crate::editor_settings::tokenize(line)?, at: 3 };
        match kind {
            AddKind::ClaudeJson => cur.json(),
            AddKind::Claude | AddKind::Codex => cur.options(kind == AddKind::Codex),
        }
    }

    fn next(&mut self) -> Option<String> {
        let w = self.words.get(self.at).cloned();
        self.at += 1;
        w
    }

    /// The value of option `flag`: attached (`--flag=v`) or the next word.
    fn value(&mut self, flag: &str, attached: Option<String>) -> Result<String> {
        attached.or_else(|| self.next()).ok_or_else(|| anyhow!("{flag} needs a value"))
    }

    /// `claude mcp add-json <name> '<json>'`.
    fn json(&mut self) -> Result<Draft> {
        let (Some(name), Some(json)) = (self.next(), self.next()) else { bail!("write it as: claude mcp add-json <name> '<json>'") };
        let v: Value = serde_json::from_str(&json).map_err(|e| anyhow!("the JSON of {name} is not valid ({e})"))?;
        read_entry(&name, &v, Spelling::Pasted).map(|f| f.draft).ok_or_else(|| anyhow!("Cosmo can't take {name} as written"))
    }

    /// `claude mcp add [options] <name> <url | command> [args…]` (a `--`
    /// may come before the command) or `codex mcp add <name> [--env K=V]…
    /// (--url <url> | -- <command> [args…])`.
    fn options(&mut self, codex: bool) -> Result<Draft> {
        let mut env = vec![];
        let mut headers = vec![];
        let mut transport: Option<String> = None;
        let mut url: Option<String> = None;
        let mut rest: Vec<String> = vec![];
        while let Some(word) = self.next() {
            if word == "--" {
                rest.extend(self.words[self.at.min(self.words.len())..].iter().cloned());
                break;
            }
            // Once the command has begun, its own options are its business.
            let command_started = rest.len() >= 2;
            if !word.starts_with('-') || command_started {
                rest.push(word);
                continue;
            }
            let (flag, attached) = match word.split_once('=') {
                Some((f, v)) if f.starts_with("--") => (f.to_string(), Some(v.to_string())),
                _ => (word, None),
            };
            match (flag.as_str(), codex) {
                ("-t" | "--transport", false) => transport = Some(self.value(&flag, attached)?.to_ascii_lowercase()),
                ("-e" | "--env", _) => {
                    let pair = self.value(&flag, attached)?;
                    env.push(assignment(&pair).ok_or_else(|| anyhow!("{pair}: write a variable as NAME=value"))?);
                }
                ("-H" | "--header", false) => {
                    let line = self.value(&flag, attached)?;
                    let (k, v) = line.split_once(':').ok_or_else(|| anyhow!("{line}: write a header as \"Name: value\""))?;
                    headers.push((k.trim().to_string(), v.trim().to_string()));
                }
                ("--url", true) => url = Some(self.value(&flag, attached)?),
                // Options that take a value Cosmo has no use for.
                ("-s" | "--scope" | "--client-id" | "--callback-port", false) | ("--bearer-token-env-var", true) => {
                    self.value(&flag, attached)?;
                }
                // Switches Cosmo has no use for.
                _ => {}
            }
        }
        let mut rest = rest.into_iter();
        let name = clean_name(&rest.next().ok_or_else(|| anyhow!("the line names no server"))?);
        if name.is_empty() {
            bail!("the line's server name has no letters or digits");
        }
        if transport.as_deref() == Some("sse") {
            bail!("{name} is an SSE server; Cosmo's servers speak streamable HTTP");
        }
        let rest: Vec<String> = rest.collect();
        let by_url = url.is_some() || transport.as_deref() == Some("http") || (rest.len() == 1 && is_url(&rest[0]));
        if by_url {
            let url = url.or_else(|| rest.first().cloned()).ok_or_else(|| anyhow!("{name}: the URL is missing"))?;
            return Ok(Draft { name, kind: DraftKind::Http { url, headers } });
        }
        let (command, args) = rest.split_first().ok_or_else(|| anyhow!("{name}: the command is missing"))?;
        Ok(Draft { name, kind: DraftKind::Command { command: command.clone(), args: args.to_vec(), env } })
    }
}

/// Labels of a host name that say nothing about whose server it is.
const GENERIC_LABELS: &[&str] = &["mcp", "api", "www", "ai", "server", "app"];

/// A name for the server at `url`: the catalogue's when it lists the URL,
/// else the main part of the host (`https://mcp.example.com/mcp` →
/// `example`).
pub fn name_from_url(url: &str) -> String {
    if let Some(e) = super::catalog::entry_for(url) {
        return e.id.to_string();
    }
    let after_scheme = url.split_once("://").map_or(url, |(_, r)| r);
    let authority = after_scheme.split(['/', '?', '#']).next().unwrap_or_default();
    let host = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let host = host.split(':').next().unwrap_or_default();
    if host.parse::<std::net::Ipv4Addr>().is_ok() {
        return "server".into();
    }
    let mut labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    if labels.len() > 1 {
        labels.pop();
    }
    let pick = labels.iter().rev().find(|l| !GENERIC_LABELS.contains(&l.to_ascii_lowercase().as_str())).or(labels.last()).copied().unwrap_or("server");
    or_server(clean_name(pick))
}

fn or_server(name: String) -> String {
    if name.is_empty() { "server".into() } else { name }
}

/// Programs that start a package named in their arguments.
const RUNNERS: &[&str] = &["npx", "bunx", "pnpx", "uvx", "pipx", "pnpm", "yarn", "bun", "uv", "docker", "podman", "node", "deno", "python", "python3", "py"];
/// Words of runners that come before the package.
const RUNNER_WORDS: &[&str] = &["dlx", "exec", "x", "run", "tool", "-y", "--yes"];
/// Runner options whose value is the next word.
const RUNNER_VALUE_OPTIONS: &[&str] = &["-e", "--env", "--env-file", "-v", "--volume", "--mount", "--name", "--network", "-p", "--publish", "-w", "--workdir", "--entrypoint", "--from", "--with", "--package"];

/// A name for the server `command args…` starts:
/// `npx -y @modelcontextprotocol/server-postgres` → `postgres`,
/// `uvx mcp-server-fetch` → `fetch`, `docker run -i --rm -e K mcp/github` → `github`.
pub fn name_from_command(command: &str, args: &[String]) -> String {
    let program = std::path::Path::new(command).file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    let mut subject = command;
    if RUNNERS.contains(&program.as_str()) {
        let mut words = args.iter().map(String::as_str);
        while let Some(w) = words.next() {
            if RUNNER_VALUE_OPTIONS.contains(&w) {
                words.next();
            } else if !w.starts_with('-') && !RUNNER_WORDS.contains(&w) && !w.contains('=') {
                subject = w;
                break;
            }
        }
    }
    let mut base = subject.rsplit(['/', '\\']).next().unwrap_or(subject);
    // `pkg@1.2.3`, `image:tag`, `server.py`.
    base = base.split('@').find(|s| !s.is_empty()).unwrap_or(base);
    base = base.split(':').next().unwrap_or(base);
    for ext in [".js", ".mjs", ".cjs", ".ts", ".py", ".exe"] {
        base = base.strip_suffix(ext).unwrap_or(base);
    }
    let mut name = base.to_ascii_lowercase();
    if let Some(r) = ["mcp-server-", "server-", "mcp-"].iter().find_map(|p| name.strip_prefix(p)).filter(|r| !r.is_empty()) {
        name = r.to_string();
    }
    if let Some(r) = ["-mcp-server", "-mcp", "_mcp", "-server"].iter().find_map(|s| name.strip_suffix(s)).filter(|r| !r.is_empty()) {
        name = r.to_string();
    }
    or_server(clean_name(&name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command_of(d: &Draft) -> (&str, Vec<&str>, Vec<(&str, &str)>) {
        match &d.kind {
            DraftKind::Command { command, args, env } => (command.as_str(), args.iter().map(String::as_str).collect(), env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()),
            DraftKind::Http { .. } => panic!("{d:?} is not a command"),
        }
    }

    #[test]
    fn urls_and_command_lines() {
        let d = parse("https://mcp.linear.app/mcp").unwrap();
        assert_eq!(d, [Draft::http("linear", "https://mcp.linear.app/mcp")]);
        assert_eq!(parse("https://mcp.example.com/mcp").unwrap()[0].name, "example");
        assert_eq!(parse("http://localhost:3333/mcp").unwrap()[0].name, "localhost");
        assert_eq!(parse("http://127.0.0.1:3333/mcp").unwrap()[0].name, "server");
        let d = parse("PGHOST=db PGPORT=5433 npx -y @modelcontextprotocol/server-postgres postgresql://localhost/app").unwrap();
        assert_eq!(d[0].name, "postgres");
        assert_eq!(command_of(&d[0]), ("npx", vec!["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/app"], vec![("PGHOST", "db"), ("PGPORT", "5433")]));
        assert!(parse("ONLY=vars").is_err());
        assert!(parse("   ").is_err());
    }

    #[test]
    fn names_from_commands() {
        let n = |c: &str, a: &[&str]| name_from_command(c, &a.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(n("uvx", &["mcp-server-fetch"]), "fetch");
        assert_eq!(n("npx", &["-y", "@upstash/context7-mcp@latest"]), "context7");
        assert_eq!(n("pnpm", &["dlx", "airtable-mcp-server"]), "airtable");
        assert_eq!(n("docker", &["run", "-i", "--rm", "-e", "GITHUB_TOKEN", "ghcr.io/github/github-mcp-server:main"]), "github");
        assert_eq!(n("python3", &["/opt/tools/weather_mcp.py"]), "weather");
        assert_eq!(n("C:\\tools\\notes-server.exe", &[]), "notes");
        assert_eq!(n("npx", &[]), "npx");
        assert_eq!(n("!!!", &[]), "server");
    }

    #[test]
    fn json_blocks() {
        let text = r#"{"mcpServers": {
            "files": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"], "env": {"LOG": "1"}},
            "remote": {"type": "http", "url": "https://x.example/mcp", "headers": {"Authorization": "Bearer t"}},
            "legacy": {"type": "sse", "url": "https://y.example/sse"}
        }}"#;
        let d = parse(text).unwrap();
        assert_eq!(d.len(), 2, "the SSE server is left out");
        assert_eq!(command_of(&d[0]).2, vec![("LOG", "1")]);
        assert_eq!(d[1].kind, DraftKind::Http { url: "https://x.example/mcp".into(), headers: vec![("Authorization".into(), "Bearer t".into())] });
        assert_eq!(parse(r#"{"servers": {"gh": {"url": "https://api.githubcopilot.com/mcp/"}}}"#).unwrap()[0].name, "gh");
        assert_eq!(parse(r#"{"command": "uvx", "args": ["mcp-server-git"]}"#).unwrap()[0].name, "git");
        assert_eq!(parse(r#"{"a": {"command": "x"}, "b": {"url": "https://b.example/mcp"}}"#).unwrap().len(), 2);
        let refused = parse(r#"{"mcpServers": {"vault": {"command": "x", "env": {"T": "${TOKEN}"}}}}"#).unwrap_err().to_string();
        assert!(refused.contains("vault"), "{refused}");
        assert!(parse(r#"{"mcpServers": {}}"#).unwrap_err().to_string().contains("no servers"));
        assert!(parse("{ not json").is_err());
    }

    #[test]
    fn agent_add_lines() {
        let text = "# from the docs\n\
                    claude mcp add --transport http sentry https://mcp.sentry.dev/mcp\n\
                    claude mcp add -e API_KEY=abc -s user airtable -- npx -y airtable-mcp-server\n\
                    claude mcp add --transport=http --header \"Authorization: Bearer xyz\" gh https://api.githubcopilot.com/mcp/\n\
                    claude mcp add tool node server.js --port 3\n\
                    codex mcp add ctx --env K=V -- npx -y @upstash/context7-mcp\n\
                    codex mcp add lin --url https://mcp.linear.app/mcp --bearer-token-env-var LINEAR\n\
                    claude mcp add-json weather '{\"type\":\"http\",\"url\":\"https://w.example/mcp\"}'";
        let d = parse(text).unwrap();
        assert_eq!(d.len(), 7);
        assert_eq!(d[0], Draft::http("sentry", "https://mcp.sentry.dev/mcp"));
        assert_eq!(command_of(&d[1]), ("npx", vec!["-y", "airtable-mcp-server"], vec![("API_KEY", "abc")]));
        assert_eq!(d[2].kind, DraftKind::Http { url: "https://api.githubcopilot.com/mcp/".into(), headers: vec![("Authorization".into(), "Bearer xyz".into())] });
        assert_eq!(command_of(&d[3]), ("node", vec!["server.js", "--port", "3"], vec![]), "the command's own options stay");
        assert_eq!(command_of(&d[4]), ("npx", vec!["-y", "@upstash/context7-mcp"], vec![("K", "V")]));
        assert_eq!(d[5], Draft::http("lin", "https://mcp.linear.app/mcp"));
        assert_eq!(d[6], Draft::http("weather", "https://w.example/mcp"));
        assert!(parse("claude mcp add -t sse s https://x/sse").unwrap_err().to_string().contains("SSE"));
        assert!(parse("claude mcp add").is_err());
        assert!(parse("claude mcp add -e NOEQUALS s cmd").is_err());
        assert!(parse("codex mcp add only-a-name").is_err());
    }
}
