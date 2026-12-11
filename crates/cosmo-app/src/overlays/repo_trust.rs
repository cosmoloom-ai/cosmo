//! Settings → Repositories: which projects are trusted, with what each one
//! would run. Follows the repository settings: the `cosmo.yaml` scripts
//! row (Approved / Needs approval, Approve shows the commands, Revoke) and
//! agent workspace trust (pre-trust vs "Let agents ask", global switch in
//! Agents pane). In Cosmo one trust covers both: until a project is
//! trusted its `.cosmo/worktree.json` scripts and plugin hooks do not run
//! and agents' own folder-trust prompts are not pre-answered
//! (`cosmo_core::config::workspace_trust`).

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::config::workspace_trust;
use cosmo_core::git::same_path;
use cosmo_core::workspace::RepoCode;
use gpui_kit::*;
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
    }

    fn set(&mut self, row: Row, trust: bool, cx: &mut Context<Self>) {
        let res = workspace_trust::set_trusted(&row.root, trust);
        self.state.update(cx, |s, cx| {
            match res {
                Ok(()) => {
                    if trust {
                        // Sessions it left running come back, as after "Trust …?".
                        s.resume_trusted(&row.root);
                    }
                    s.toast(tf(if trust { "rt.trusted_toast" } else { "rt.revoked_toast" }, &[("name", &row.name)]), false);
                }
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
        self.load(cx);
    }

    fn row(&self, i: usize, r: &Row, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let short = |c: &str| {
            let c = c.trim();
            if c.chars().count() > 160 { format!("{}…", c.chars().take(160).collect::<String>()) } else { c.to_string() }
        };
        let mut lines: Vec<String> = vec![];
        lines.extend(r.code.setup.iter().map(|c| tf("trust.setup", &[("cmd", &short(c))])));
        lines.extend(r.code.archive.iter().map(|c| tf("trust.archive", &[("cmd", &short(c))])));
        lines.extend(r.code.hooks.iter().map(|(id, ev, c)| tf("trust.hook", &[("plugin", id), ("event", ev), ("cmd", &short(c))])));
        let status = if r.trusted { tag(t("rt.trusted"), Tone::Ok, cx) } else { tag(t("rt.not_trusted"), Tone::Neutral, cx) };
        let item = r.clone();
        let action = if r.trusted {
            btn(("rt-revoke", i), t("rt.revoke"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.set(item.clone(), false, cx)))
        } else {
            btn(("rt-trust", i), t("rt.trust"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.set(item.clone(), true, cx)))
        };
        col()
            .px(px(24.))
            .py(px(12.))
            .gap(px(6.))
            .border_b_1()
            .border_color(p.line)
            .child(
                row()
                    .gap(px(10.))
                    .child(col().flex_1().min_w_0().gap(px(2.)).child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).truncate().child(r.name.clone())).child(div().text_size(px(11.)).font_family(crate::fonts::MONO).text_color(p.fg3).truncate().child(r.root.display().to_string())))
                    .when(!r.open, |d| d.child(tag(t("rt.not_open"), Tone::Neutral, cx)))
                    .child(status)
                    .child(action),
            )
            .when(r.open && lines.is_empty(), |d| d.child(muted(t("rt.no_code"), cx)))
            .children(lines.into_iter().map(|l| div().text_size(px(12.)).line_height(px(17.)).text_color(p.fg2).whitespace_normal().child(l)))
            .into_any_element()
    }
}

impl Render for RepoTrust {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let pretrust = self.state.read(cx).config.trust_workspaces;
        let switch_el = switch("rt-agents", pretrust, cx).on_click(cx.listener(|this, _, _, cx| {
            this.state.update(cx, |s, cx| {
                s.config.trust_workspaces = !s.config.trust_workspaces;
                s.save_config();
                cx.notify();
            });
            cx.notify();
        }));
        let rows: Vec<AnyElement> = self.rows.clone().iter().enumerate().map(|(i, r)| self.row(i, r, cx)).collect();
        col()
            .child(div().px(px(24.)).py(px(14.)).border_b_1().border_color(p.line).text_size(px(12.)).line_height(px(18.)).text_color(p.fg2).whitespace_normal().child(t("rt.intro")))
            .child(
                row()
                    .px(px(24.))
                    .py(px(12.))
                    .gap(px(16.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(col().flex_1().gap(px(2.)).child(div().text_size(px(13.)).text_color(p.fg).child(t("rt.agents_pretrust"))).child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("rt.agents_pretrust_hint"))))
                    .child(switch_el),
            )
            .when(rows.is_empty() && !self.loading, |d| d.child(div().p(px(24.)).child(muted(t("rt.none"), cx))))
            .children(rows)
    }
}
