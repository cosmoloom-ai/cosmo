//! Coordinators answer their workers' permission prompts (setting
//! "Let coordinators approve worker permission prompts"). When it is on,
//! a worker's prompt is also sent to the session that started it, which
//! answers with `cosmo approve <id>` or `cosmo deny <id> --reason …`. The
//! user still sees Allow / Deny; the first answer wins (the app takes the
//! coordinator's answer only while the prompt is still open).
//!
//! The answer is a small file, `.cosmo/bus/<run>.coord/<request>`, read
//! and removed by the app.

use crate::store::Store;
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Decision {
    pub allow: bool,
    pub reason: String,
    /// The coordinator's run id or role.
    pub by: String,
}

fn answers(store: &Store, run: &str) -> std::path::PathBuf {
    store.bus_dir().join(format!("{run}.coord"))
}

fn path(store: &Store, run: &str, request: &str) -> std::path::PathBuf {
    answers(store, run).join(crate::model::slug(request))
}

/// Delete a run's unread coordinator answers: the run is being removed
/// for good.
pub fn forget_run(store: &Store, run: &str) {
    let _ = std::fs::remove_dir_all(answers(store, run));
}

/// The id a coordinator answers with: `<worker run>:<request>`.
pub fn prompt_id(run: &str, request: &str) -> String {
    format!("{run}:{request}")
}

/// Split a prompt id back into (run, request).
pub fn parse_id(id: &str) -> Result<(&str, &str)> {
    match id.split_once(':') {
        Some((run, req)) if !run.is_empty() && !req.is_empty() => Ok((run, req)),
        _ => bail!("not a prompt id: `{id}` (it looks like <run>:<request>)"),
    }
}

/// The coordinator's answer (the CLI writes it).
pub fn write(store: &Store, id: &str, d: &Decision) -> Result<()> {
    let (run, request) = parse_id(id)?;
    crate::store::write_json(&path(store, run, request), d)
}

/// The coordinator's answer to a prompt, if any; reading it removes it.
pub fn take(store: &Store, run: &str, request: &str) -> Option<Decision> {
    let p = path(store, run, request);
    let text = std::fs::read_to_string(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    serde_json::from_str(&text).ok()
}

/// What the coordinator is told about a worker's prompt.
pub fn message(worker: &str, tool: &str, detail: &str, id: &str) -> String {
    let detail: String = detail.lines().take(12).collect::<Vec<_>>().join("\n");
    format!(
        "{worker} asks for permission: {tool}\n{detail}\n\nAnswer with `cosmo approve {id}` or `cosmo deny {id} --reason \"why\"`. The user can answer too; the first answer counts."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_decision_round_trips_once() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-coord"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let id = prompt_id("r-1", "perm-abc");
        assert_eq!(parse_id(&id).unwrap(), ("r-1", "perm-abc"));
        assert!(parse_id("nope").is_err());
        write(&store, &id, &Decision { allow: false, reason: "not on main".into(), by: "lead".into() }).unwrap();
        let d = take(&store, "r-1", "perm-abc").unwrap();
        assert!(!d.allow && d.reason == "not on main");
        assert!(take(&store, "r-1", "perm-abc").is_none());
        write(&store, &id, &Decision::default()).unwrap();
        forget_run(&store, "r-1");
        assert!(!store.bus_dir().join("r-1.coord").exists());
        assert!(message("tester", "Bash", "rm -rf x", &id).contains("cosmo approve r-1:perm-abc"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
