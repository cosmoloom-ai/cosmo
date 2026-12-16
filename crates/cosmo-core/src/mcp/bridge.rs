//! `cosmo mcp run <id>`: how an agent starts a command server that has saved
//! environment values.
//! The agent runs this in place of the server; it reads the values from the
//! keychain, starts the real command with them over the agent's own
//! environment, and passes stdin, stdout and stderr straight through. So the
//! values never reach the agent's command line, environment or config.
//!
//! The agent stops a server by ending the process it started, the bridge:
//! the server must go with it. On Unix the bridge becomes the server
//! (`exec`, same process); on Windows the server runs in a kill-on-close
//! job the bridge holds, so the server (and what it started) ends when the
//! bridge does.

use super::{Endpoint, McpStore, vault};
use anyhow::{Result, bail};
use std::process::{Command, Stdio};

/// The command, its arguments and the environment laid over the agent's.
pub type Plan = (String, Vec<String>, Vec<(String, String)>);

/// What starts the server `id`.
pub fn plan(store: &McpStore, id: &str) -> Result<Plan> {
    let Some(server) = store.list().into_iter().find(|s| s.id == id) else {
        bail!("Cosmo has no MCP server {id} any more; start a new session to get the current list")
    };
    let Endpoint::Command { command, args, env_keys } = server.endpoint else {
        bail!("{} is a URL server, not a command", server.name)
    };
    let saved = if env_keys.is_empty() { Default::default() } else { vault::get(id) };
    let env = env_keys.iter().filter_map(|k| saved.env.get(k).map(|v| (k.clone(), v.clone()))).collect();
    Ok((command, args, env))
}

/// Run the server and return its exit code. On Unix this only returns if
/// the server could not be started (the bridge process becomes the server).
pub fn run(store: &McpStore, id: &str) -> Result<i32> {
    let (command, args, env) = plan(store, id)?;
    // npm's `.cmd` shims on Windows, resolved the way agents are started.
    let resolved = crate::process::resolve(&command, &env);
    if crate::process::which(&command).is_none() {
        bail!("{command} isn't installed on this computer");
    }
    let mut cmd = Command::new(&resolved.exe);
    cmd.args(&resolved.prefix).args(&args).envs(resolved.env.iter().cloned()).envs(env).stdin(Stdio::inherit()).stdout(Stdio::inherit()).stderr(Stdio::inherit());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let e = cmd.exec();
        bail!("could not start {command}: {e}")
    }
    #[cfg(not(unix))]
    {
        let mut child = cmd.spawn()?;
        // Held until the server ends; if the bridge is killed first, closing
        // the job's handle ends the server with it. A process the server
        // starts before it is in the job is not held (a short moment).
        let _job = crate::process::ProcessTree::contain(child.id());
        let status = child.wait()?;
        Ok(status.code().unwrap_or(1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::{Draft, DraftKind, test_dir};

    #[test]
    fn the_plan_has_the_saved_values() {
        let store = McpStore::at(test_dir("bridge"));
        let mut d = Draft::command("pg", "pg-mcp", &["--read-only"]);
        if let DraftKind::Command { env, .. } = &mut d.kind {
            env.push(("PGPASSWORD".into(), "hunter2".into()));
        }
        let s = store.add(&d).unwrap();
        let (command, args, env) = plan(&store, &s.id).unwrap();
        assert_eq!((command.as_str(), args), ("pg-mcp", vec!["--read-only".to_string()]));
        assert_eq!(env, vec![("PGPASSWORD".to_string(), "hunter2".to_string())]);
        assert!(plan(&store, "mcp-gone").is_err());
        let h = store.add(&Draft::http("lin", "https://mcp.linear.app/mcp")).unwrap();
        assert!(plan(&store, &h.id).is_err());
    }
}
