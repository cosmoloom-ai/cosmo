//! `cosmo workspace cleanup preview|report` (automatic workspace cleanup):
//! what the cleanup rules would remove or keep in this repository and why,
//! and the activity of past runs. Running the rules stays in the app
//! (Settings › Workspace Cleanup › Run now): only the app knows which
//! agents and terminals are running in a worktree, which protects it.

use anyhow::{Result, anyhow, bail};
use cosmo_core::cleanup::{self, Evaluation, Live, Settings};
use cosmo_core::store::Store;
use cosmo_core::worktree_meta;

pub const HELP: &str = "  cosmo workspace cleanup preview [--json]   what the cleanup rules would delete or keep here, and why
  cosmo workspace cleanup report [--json]    recent cleanup runs (removed, kept, failed, space reclaimed)
";

fn reason(e: &Evaluation) -> String {
    match e {
        Evaluation::Delete { reason } => format!("delete ({})", cosmo_core::i18n::t(reason.key())),
        Evaluation::Keep { cause, waiting: Some(w), .. } => format!("keep ({}, {} of {} days)", cosmo_core::i18n::t(cause.key()), w.elapsed_days, w.after_days),
        Evaluation::Keep { cause, .. } => format!("keep ({})", cosmo_core::i18n::t(cause.key())),
    }
}

pub fn run(rest: &[String], json: bool) -> Result<()> {
    match rest.first().map(String::as_str).unwrap_or("preview") {
        "preview" => {
            let cwd = std::env::current_dir()?;
            let root = worktree_meta::main_checkout(&cwd).ok_or_else(|| anyhow!("{} is not in a git repository", cwd.display()))?;
            let store = Store::new(&root);
            let mut live = Live { open_prs: cosmo_core::worktree_create::card_prs(&root).into_iter().map(|(b, p)| (b, p.number)).collect(), merged_prs: cleanup::merged_prs(&root), ..Default::default() };
            // Worktrees in use here count as on screen.
            live.active = worktree_meta::worktree_of(&cwd);
            let rows = cleanup::preview(cleanup::scan(&root, &store, &live, true), &cleanup::policy_for(&store), worktree_meta::now());
            if json {
                let v: Vec<serde_json::Value> = rows
                    .iter()
                    .map(|r| serde_json::json!({ "path": r.candidate.path, "name": r.candidate.name, "branch": r.candidate.branch, "size": r.candidate.size, "lastActivity": r.candidate.last_activity, "evaluation": r.evaluation }))
                    .collect();
                println!("{}", serde_json::to_string_pretty(&v)?);
                return Ok(());
            }
            if !Settings::load().rules.any_enabled() {
                println!("No cleanup rule is on (Settings › Workspace Cleanup).");
            }
            for r in rows {
                let size = r.candidate.size.map(cleanup::human_size).unwrap_or_default();
                println!("{:<40} {:>10}  {}", r.candidate.name, size, reason(&r.evaluation));
            }
            Ok(())
        }
        "report" => {
            let s = Settings::load();
            if json {
                println!("{}", serde_json::to_string_pretty(&s.runs)?);
                return Ok(());
            }
            if s.runs.is_empty() {
                println!("No cleanup has run yet.");
            }
            for r in &s.runs {
                println!("{}  {}  removed {} · kept {} · failed {} · {} reclaimed", r.root.display(), cosmo_core::model::ago(r.finished as i64), r.removed, r.kept, r.failed, cleanup::human_size(r.freed));
                for row in r.rows.iter().filter(|x| x.outcome != cleanup::Outcome::Kept) {
                    println!("    {:?} {}{}", row.outcome, row.name, row.error.as_deref().map(|e| format!(": {e}")).unwrap_or_default());
                }
            }
            Ok(())
        }
        "run" => bail!("cleanup rules run from the app (Settings › Workspace Cleanup › Run now), which knows the agents and terminals running in each worktree"),
        other => bail!("unknown cleanup command `{other}`\n{HELP}"),
    }
}
