//! `cosmo mcp …`: this computer's MCP servers (Settings → MCP servers
//! from the command line). Changes apply to new
//! agent sessions.

use anyhow::{Result, bail};
use cosmo_core::mcp::{self, Draft, DraftKind, McpServer, McpStore, agent_configs, workspace_key};
use std::path::{Path, PathBuf};

pub const USAGE: &str = "usage: cosmo mcp list [--json]
       cosmo mcp add <name> <url> [--header \"Name: value\"]…
       cosmo mcp add <name> [--env KEY=VALUE]… -- <command> [args…]
       cosmo mcp add --paste \"<url | command | mcpServers block | claude/codex mcp add line>\"
       cosmo mcp rm <name>
       cosmo mcp enable|disable <name> [--agent claude_code|codex|opencode|copilot|amp] [--workspace PATH]
       cosmo mcp import [<name>]        list (or copy into Cosmo) servers set up in agents' own configs
       cosmo mcp serve [--workspace PATH] [--run ID] [--role ROLE] [--access full|plan]
                                        Cosmo's own MCP server on stdio (agents get it automatically;
                                        `plan`: only the tools that read and ask)";

fn json_of(s: &McpServer) -> serde_json::Value {
    serde_json::json!({
        "id": s.id,
        "name": s.name,
        "transport": if s.is_http() { "http" } else { "command" },
        "detail": s.detail(),
        "savedValues": s.saved_keys(),
        "agentsOff": s.agents_off,
        "workspaces": { "defaultOn": s.workspaces.default_on, "except": s.workspaces.except },
    })
}

fn find(store: &McpStore, name: &str) -> Result<McpServer> {
    store.get(name).ok_or_else(|| anyhow::anyhow!("no MCP server named {name}; see `cosmo mcp list`"))
}

/// Values after each `flag`, and the words that are not flags or their values.
fn split<'a>(rest: &'a [String], flags: &[&str]) -> (Vec<(&'a str, &'a str)>, Vec<&'a str>, Vec<&'a str>) {
    let mut opts = vec![];
    let mut words = vec![];
    let mut tail = vec![];
    let mut i = 0;
    while i < rest.len() {
        let w = rest[i].as_str();
        if w == "--" {
            tail = rest[i + 1..].iter().map(String::as_str).collect();
            break;
        }
        if flags.contains(&w) {
            if let Some(v) = rest.get(i + 1) {
                opts.push((w, v.as_str()));
            }
            i += 2;
            continue;
        }
        words.push(w);
        i += 1;
    }
    (opts, words, tail)
}

pub fn run(rest: &[String], json: bool) -> Result<()> {
    let store = McpStore::user();
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let rest = if rest.is_empty() { rest } else { &rest[1..] };
    match sub {
        "list" | "ls" => {
            let all = store.list();
            if json {
                println!("{}", serde_json::to_string_pretty(&serde_json::Value::Array(all.iter().map(json_of).collect()))?);
                return Ok(());
            }
            if all.is_empty() {
                println!("No MCP servers yet. Add one with `cosmo mcp add`, or `cosmo mcp import` to see the ones your agents have.");
            }
            for s in all {
                let mut notes = vec![];
                if !s.agents_off.is_empty() {
                    notes.push(format!("off for {}", s.agents_off.join(", ")));
                }
                if !s.workspaces.is_all() {
                    let list = s.workspaces.except.join(", ");
                    notes.push(if s.workspaces.default_on { format!("all workspaces but {list}") } else { format!("only {list}") });
                }
                if !s.saved_keys().is_empty() {
                    notes.push(format!("saved: {}", s.saved_keys().join(", ")));
                }
                let notes = if notes.is_empty() { String::new() } else { format!("  ({})", notes.join("; ")) };
                println!("{:<20} {}{notes}", s.name, s.detail());
            }
            Ok(())
        }
        "add" => {
            let (opts, words, tail) = split(rest, &["--header", "-H", "--env", "-e", "--paste"]);
            let drafts: Vec<Draft> = if let Some((_, text)) = opts.iter().find(|(f, _)| *f == "--paste") {
                mcp::paste::parse(text)?
            } else {
                let [name, more @ ..] = words.as_slice() else { bail!("{USAGE}") };
                let kind = if !tail.is_empty() {
                    let env = opts.iter().filter(|(f, _)| matches!(*f, "--env" | "-e")).map(|(_, v)| v.split_once('=').map(|(k, v)| (k.to_string(), v.to_string())).ok_or_else(|| anyhow::anyhow!("{v}: write the variable as KEY=VALUE"))).collect::<Result<Vec<_>>>()?;
                    DraftKind::Command { command: tail[0].to_string(), args: tail[1..].iter().map(|s| s.to_string()).collect(), env }
                } else if let [url] = more {
                    let headers = opts.iter().filter(|(f, _)| matches!(*f, "--header" | "-H")).map(|(_, v)| v.split_once(':').map(|(k, v)| (k.trim().to_string(), v.trim().to_string())).ok_or_else(|| anyhow::anyhow!("{v}: write the header as \"Name: value\""))).collect::<Result<Vec<_>>>()?;
                    DraftKind::Http { url: url.to_string(), headers }
                } else {
                    bail!("{USAGE}");
                };
                vec![Draft { name: name.to_string(), kind }]
            };
            for d in drafts {
                let s = store.add(&d)?;
                println!("Added {} ({}). New agent sessions get it.", s.name, s.detail());
            }
            Ok(())
        }
        "rm" | "remove" => {
            let [name] = rest else { bail!("{USAGE}") };
            let s = store.remove(&find(&store, name)?.id)?;
            println!("Removed {}.", s.name);
            Ok(())
        }
        "enable" | "disable" => {
            let on = sub == "enable";
            let (opts, words, _) = split(rest, &["--agent", "--workspace"]);
            let [name] = words.as_slice() else { bail!("{USAGE}") };
            let s = find(&store, name)?;
            let agent = opts.iter().find(|(f, _)| *f == "--agent").map(|(_, v)| *v);
            let ws = opts.iter().find(|(f, _)| *f == "--workspace").map(|(_, v)| *v);
            if let Some(a) = agent {
                let key = cosmo_core::providers::AgentKind::from_id(a).and_then(mcp::agent_key).or_else(|| mcp::AGENT_KEYS.iter().copied().find(|k| *k == a));
                let Some(key) = key else { bail!("Cosmo hands MCP servers to {} only", mcp::AGENT_KEYS.join(", ")) };
                store.set_agent(&s.id, key, on)?;
            }
            if let Some(w) = ws {
                // Windows' canonical form starts with \\?\, which workspace keys don't.
                let path = std::fs::canonicalize(w).map(|p| PathBuf::from(p.display().to_string().trim_start_matches(r"\\?\"))).unwrap_or_else(|_| Path::new(w).to_path_buf());
                store.set_workspace(&s.id, &workspace_key(&path), on)?;
            }
            if agent.is_none() && ws.is_none() {
                store.set_all_agents(&s.id, on)?;
            }
            println!("{} {}. New agent sessions follow it.", if on { "Turned on" } else { "Turned off" }, s.name);
            Ok(())
        }
        "import" => {
            let rows = agent_configs::discover(&agent_configs::Homes::user(), &store);
            match rest {
                [] => {
                    if rows.is_empty() {
                        println!("Your agents' own configs have no servers Cosmo doesn't already have.");
                    }
                    for r in &rows {
                        let agents: Vec<&str> = r.agents.iter().map(|a| agent_configs::agent_label(a)).collect();
                        println!("{:<20} {}  (in {})", r.name, r.detail, agents.join(", "));
                    }
                    Ok(())
                }
                [name] => {
                    let Some(r) = rows.iter().find(|r| r.name.eq_ignore_ascii_case(name)) else { bail!("no server named {name} in your agents' configs") };
                    // Copy only: Move (which edits agents' files) is Settings → MCP servers.
                    let s = agent_configs::copy(&store, r)?;
                    println!("Copied {} into Cosmo; your agents keep their own copy.", s.name);
                    Ok(())
                }
                _ => bail!("{USAGE}"),
            }
        }
        // Cosmo's own server. Its workspace, run and role come as arguments
        // (what Cosmo writes into an agent's config), else from the variables
        // of a Cosmo terminal, else from the folder it starts in. `--access
        // plan` (a session in plan mode) leaves out every tool that changes
        // something.
        "serve" => {
            const SERVE_USAGE: &str = "usage: cosmo mcp serve [--workspace PATH] [--run ID] [--role ROLE] [--access full|plan]";
            let (opts, words, _) = split(rest, &["--workspace", "--run", "--role", "--access"]);
            if !words.is_empty() {
                bail!("{SERVE_USAGE}");
            }
            let access = match opts.iter().find(|(f, _)| *f == "--access") {
                Some((_, v)) => mcp::server::Access::parse(v).ok_or_else(|| anyhow::anyhow!("unknown access `{v}`: full or plan\n{SERVE_USAGE}"))?,
                None => mcp::server::Access::Full,
            };
            let get = |flag: &str, var: &str| opts.iter().find(|(f, _)| *f == flag).map(|(_, v)| v.to_string()).or_else(|| std::env::var(var).ok()).filter(|v| !v.trim().is_empty());
            let root = get("--workspace", "COSMO_WORKSPACE")
                .map(|w| std::path::absolute(&w).unwrap_or_else(|_| PathBuf::from(w)))
                .unwrap_or_else(|| cosmo_core::store::find_workspace(&std::env::current_dir().unwrap_or_default()));
            mcp::server::Serve::new(root, get("--run", "COSMO_RUN_ID"), get("--role", "COSMO_ROLE")).with_access(access).run()
        }
        // The bridge agents start a command server with saved values through.
        "run" => {
            let [id] = rest else { bail!("usage: cosmo mcp run <id>") };
            let code = mcp::bridge::run(&store, id)?;
            std::process::exit(code);
        }
        "help" | "--help" | "-h" => {
            println!("{USAGE}");
            Ok(())
        }
        other => bail!("unknown mcp command `{other}`\n{USAGE}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_words_and_the_command_after_two_dashes() {
        let args: Vec<String> = ["pg", "--env", "A=1", "--", "npx", "-y", "--env", "x"].iter().map(|s| s.to_string()).collect();
        let (opts, words, tail) = split(&args, &["--env"]);
        assert_eq!(opts, vec![("--env", "A=1")]);
        assert_eq!(words, vec!["pg"]);
        assert_eq!(tail, vec!["npx", "-y", "--env", "x"]);
    }
}
