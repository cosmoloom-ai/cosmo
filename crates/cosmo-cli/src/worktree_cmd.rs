//! `cosmo worktree current|set`: worktree checkpoints. An agent reads the worktree's
//! comment first, then publishes a short status snapshot and, when the
//! phase changes, the card status (`todo`, `in-progress`, `in-review`,
//! `completed`, or a custom id). Both show on the worktree in the sidebar.

use anyhow::{Result, anyhow, bail};
use cosmo_core::store::Store;
use cosmo_core::worktree_meta::{self, Meta};
use std::path::{Path, PathBuf};

pub const HELP: &str = "  cosmo worktree current [--json]   this worktree's name, branch, comment and status
  cosmo worktree set [--worktree active|PATH] [--comment TEXT] [--workspace-status todo|in-progress|in-review|completed|ID]
                     [--name TEXT] [--json]
                                     publish a checkpoint comment / card status (read `current` first)
";

fn value(rest: &[String], flag: &str) -> Option<String> {
    let i = rest.iter().position(|a| a == flag)?;
    rest.get(i + 1).cloned()
}

/// The worktree (`--worktree PATH`, else the one the current folder is in)
/// and the store of its repository's main checkout.
fn target(rest: &[String]) -> Result<(PathBuf, Store)> {
    let cwd = std::env::current_dir()?;
    let start = match value(rest, "--worktree").filter(|w| w != "active") {
        Some(p) => PathBuf::from(p),
        None => cwd,
    };
    let wt = worktree_meta::worktree_of(&start).ok_or_else(|| anyhow!("{} is not in a git worktree", start.display()))?;
    let main = std::env::var("COSMO_WORKSPACE")
        .ok()
        .map(PathBuf::from)
        .filter(|w| worktree_meta::main_checkout(&wt).is_some_and(|m| same(&m, w)))
        .or_else(|| worktree_meta::main_checkout(&wt))
        .ok_or_else(|| anyhow!("no main checkout for {}", wt.display()))?;
    Ok((wt, Store::new(&main)))
}

fn same(a: &Path, b: &Path) -> bool {
    worktree_meta::key(&a.canonicalize().unwrap_or_else(|_| a.to_path_buf())) == worktree_meta::key(&b.canonicalize().unwrap_or_else(|_| b.to_path_buf()))
}

fn branch(wt: &Path) -> Option<String> {
    cosmo_core::git::current_branch(wt).filter(|b| !b.is_empty() && b != "HEAD")
}

fn print(wt: &Path, m: &Meta, json: bool) {
    let b = branch(wt);
    let name = worktree_meta::display_name(m, b.as_deref(), wt);
    if json {
        let v = serde_json::json!({
            "name": name,
            "path": wt.display().to_string(),
            "branch": b,
            "comment": m.comment,
            "workspaceStatus": m.status,
        });
        println!("{v}");
        return;
    }
    println!("name: {name}");
    println!("path: {}", wt.display());
    if let Some(b) = b {
        println!("branch: {b}");
    }
    println!("status: {}", m.status.as_deref().unwrap_or("-"));
    if m.comment.is_empty() {
        println!("comment: -");
    } else {
        println!("comment:\n{}", m.comment);
    }
}

pub fn run(rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("current");
    let args = rest.get(1..).unwrap_or_default();
    let json = args.iter().any(|a| a == "--json");
    match sub {
        "current" | "show" => {
            let (wt, store) = target(args)?;
            let m = worktree_meta::load(&store).get(&wt);
            print(&wt, &m, json);
            Ok(())
        }
        "set" => {
            let comment = value(args, "--comment");
            let status = value(args, "--workspace-status").or_else(|| value(args, "--status"));
            let name = value(args, "--name");
            if comment.is_none() && status.is_none() && name.is_none() {
                bail!("usage: cosmo worktree set [--comment TEXT] [--workspace-status ID] [--name TEXT]");
            }
            let status = match status {
                Some(s) => Some(worktree_meta::parse_status(&s).ok_or_else(|| anyhow!("empty status"))?),
                None => None,
            };
            let (wt, store) = target(args)?;
            let m = worktree_meta::update(&store, &wt, |m| {
                if let Some(c) = &comment {
                    m.comment = c.trim().to_string();
                    m.comment_at = worktree_meta::now();
                }
                if let Some(s) = &status {
                    m.status = Some(s.clone());
                }
                if let Some(n) = &name {
                    m.name = Some(n.trim().to_string()).filter(|n| !n.is_empty());
                }
                m.clone()
            })?;
            print(&wt, &m, json);
            Ok(())
        }
        other => bail!("unknown `cosmo worktree {other}`; use current or set"),
    }
}
