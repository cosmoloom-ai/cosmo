//! `cosmo integration status | install | uninstall [<agent>]`: the hook and plugin files that let Pi, OpenCode,
//! Kilo, Kimi and Grok report their state to the terminal they run in
//! ([`cosmo_core::agent_integrations`]). Files are written only when asked
//! for, and uninstall removes exactly those.

use crate::Usage;
use anyhow::{Result, bail};
use cosmo_core::agent_integrations::{self as ai, Home, Status, Target};
use serde_json::json;

const USAGE: &str = "usage: cosmo integration status [<agent>] [--outdated-only] | install <agent> | uninstall <agent>
  agents: pi, opencode, kilo, kimi, grok";

fn status_word(s: &Status) -> String {
    match s {
        Status::NoAgent => "agent not found".into(),
        Status::Missing => "not installed".into(),
        Status::Installed => "installed".into(),
        Status::Outdated { installed } => format!("outdated (v{installed})"),
    }
}

fn target(word: Option<&String>) -> Result<Target> {
    let w = word.ok_or_else(|| Usage(USAGE.into()))?;
    Target::parse(w).ok_or_else(|| Usage(format!("unknown integration `{w}`\n{USAGE}")).into())
}

pub fn run(rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).unwrap_or("status");
    let words: Vec<&String> = rest.iter().skip(1).filter(|a| !a.starts_with("--")).collect();
    let home = Home::current();
    match sub {
        "status" | "list" | "ls" => {
            let only = rest.iter().any(|a| a == "--outdated-only");
            let list: Vec<Target> = match words.first() {
                Some(w) => vec![target(Some(w))?],
                None => Target::all().to_vec(),
            };
            let rows: Vec<(Target, Status)> = list.into_iter().map(|t| (t, ai::status(t, &home))).filter(|(_, s)| !only || matches!(s, Status::Outdated { .. })).collect();
            if crate::json_mode() {
                let v: Vec<_> = rows
                    .iter()
                    .map(|(t, s)| json!({ "agent": t.label(), "status": status_word(s), "version": t.version(), "path": t.main_file(&home), "reports_state": t.reports_state() }))
                    .collect();
                return crate::print_json(&json!(v));
            }
            for (t, s) in rows {
                println!("{}\t{}\t{}", t.label(), status_word(&s), t.main_file(&home).display());
            }
            Ok(())
        }
        "install" | "update" => {
            let t = target(words.first().copied())?;
            for f in ai::install(t, &home)? {
                println!("wrote {}", f.display());
            }
            Ok(())
        }
        "uninstall" | "remove" => {
            let t = target(words.first().copied())?;
            let changed = ai::uninstall(t, &home)?;
            if changed.is_empty() {
                println!("nothing to remove");
            }
            for f in changed {
                println!("removed {}", f.display());
            }
            Ok(())
        }
        _ => bail!(Usage(USAGE.into())),
    }
}
