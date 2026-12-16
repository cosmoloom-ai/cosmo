//! Settings → Repositories: which projects are trusted, with what each one
//! would run. Follows the repository settings: the `cosmo.yaml` scripts
//! row (Approved / Needs approval, Approve shows the commands, Revoke) and
//! agent workspace trust (pre-trust vs "Let agents ask", global switch in
//! Agents pane). In Cosmo one trust covers both: until a project is
//! trusted its `.cosmo/worktree.json` scripts and plugin hooks do not run,
//! Cosmo runs no git there by itself (`cosmo_core::git::may_read`), and
//! agents' own folder-trust prompts are not pre-answered
//! (`cosmo_core::config::workspace_trust`).
//!
//! The Rust half of `ui/settings/repos.js`: the list (read off the UI
//! thread), a `snapshot` and an `act`.

use crate::state::AppState;
use crate::ui::*;
use cosmo_core::config::workspace_trust;
use cosmo_core::git::same_path;
use cosmo_core::workspace::RepoCode;
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Clone)]
struct Row {
    root: PathBuf,
    name: String,
    /// Open in this window now.
    open: bool,
    trusted: bool,
    code: RepoCode,
}

pub struct RepoTrust {
    state: Entity<AppState>,
    rows: Vec<Row>,
    loading: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ReposOp {
    Pretrust,
    Trust { root: String },
    Revoke { root: String },
}

impl RepoTrust {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self { state, rows: vec![], loading: false };
        this.load(cx);
        this
    }

    /// Open projects (with their commands) and every other trusted one;
    /// files are read off the UI thread.
    fn load(&mut self, cx: &mut Context<Self>) {
        if self.loading {
            return;
        }
        self.loading = true;
        // A few small files per open project (once per load, not per frame).
        let open: Vec<(PathBuf, String, RepoCode)> = self.state.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.name(), w.ws.repo_code())).collect();
        let job = blocking(cx, move || {
            let mut rows: Vec<Row> = open.into_iter().map(|(root, name, code)| Row { trusted: workspace_trust::is_trusted(&root), code, root, name, open: true }).collect();
            for p in workspace_trust::entries() {
                if rows.iter().any(|r| same_path(&r.root, &p)) {
                    continue;
                }
                let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.display().to_string());
                rows.push(Row { root: p, name, open: false, trusted: true, code: RepoCode::default() });
            }
            rows
        });
        cx.spawn(async move |this, cx| {
            let rows = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                this.rows = rows;
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn set(&mut self, root: &str, trust: bool, cx: &mut Context<Self>) {
        let Some(row) = self.rows.iter().find(|r| r.root.display().to_string() == root).cloned() else { return };
        let res = workspace_trust::set_trusted(&row.root, trust);
        self.state.update(cx, |s, cx| {
            match res {
                Ok(()) => {
                    if trust {
                        // Sessions it left running come back, as after "Trust …?".
                        s.resume_trusted(&row.root);
                    }
                    // Its git shows now, or goes.
                    s.trust_changed(&row.root);
                    s.toast(tf(if trust { "rt.trusted_toast" } else { "rt.revoked_toast" }, &[("name", &row.name)]), false);
                }
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
        self.load(cx);
    }

    pub fn snapshot(&self, cx: &App) -> Value {
        let short = |c: &str| {
            let c = c.trim();
            if c.chars().count() > 160 { format!("{}…", c.chars().take(160).collect::<String>()) } else { c.to_string() }
        };
        let rows: Vec<Value> = self
            .rows
            .iter()
            .map(|r| {
                let mut lines: Vec<String> = vec![];
                lines.extend(r.code.setup.iter().map(|c| tf("trust.setup", &[("cmd", &short(c))])));
                lines.extend(r.code.archive.iter().map(|c| tf("trust.archive", &[("cmd", &short(c))])));
                lines.extend(r.code.hooks.iter().map(|(id, ev, c)| tf("trust.hook", &[("plugin", id), ("event", ev), ("cmd", &short(c))])));
                json!({ "name": r.name, "root": r.root.display().to_string(), "open": r.open, "trusted": r.trusted, "no_code": r.open && lines.is_empty(), "lines": lines })
            })
            .collect();
        json!({ "pretrust": self.state.read(cx).config.trust_workspaces, "loading": self.loading, "rows": rows })
    }

    pub fn act(&mut self, op: ReposOp, cx: &mut Context<Self>) {
        match op {
            ReposOp::Pretrust => self.state.update(cx, |s, cx| {
                s.config.trust_workspaces = !s.config.trust_workspaces;
                s.save_config();
                cx.notify();
            }),
            ReposOp::Trust { root } => self.set(&root, true, cx),
            ReposOp::Revoke { root } => self.set(&root, false, cx),
        }
        cx.notify();
    }
}
