//! Settings → Skills and Settings → Plugins: what Cosmo installs on this
//! computer, for every agent and every project.
//!
//! - Skills: one copy in
//!   `~/.agents/skills`, linked from each installed agent's own folder; a plan
//!   to review first (install / update / link / left alone, with Replace) and
//!   nothing written before Apply ([`cosmo_core::skill_places`]).
//! - Plugins: GitHub `owner/repo[/subdir]` or a
//!   local folder (linked), a preview of what the plugin adds and every
//!   command it runs, then Install; Update, Remove, on/off
//!   ([`cosmo_core::user_plugins`]).
//!
//! Both panes are drawn by `ui/settings/extensions.js`; here is their Rust
//! half (state, work, `snapshot`, `act`) and the install review rows the
//! Skills page shares (`plan_sections`).

use crate::pages::report;
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::skill_places::{self, Action, Mode, Plan, Reason, Scope};
use cosmo_core::skills::{self, SkillSource};
use cosmo_core::plugins::PreviewKind;
use cosmo_core::user_plugins::{self, Prepared, UserPlugin};
use gpui_kit::component::Sizable as _;
use gpui_kit::component::switch::Switch;
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::PathBuf;

/// How a plan's destination root reads: `.agents/skills` in a project,
/// `~/.agents/skills` on this computer.
fn root_label(plan: &Plan, root: &std::path::Path) -> String {
    match (plan.scope, root.strip_prefix(&plan.base)) {
        (Scope::Project, Ok(rel)) => rel.display().to_string().replace('\\', "/"),
        (Scope::Global, Ok(rel)) => format!("~/{}", rel.display().to_string().replace('\\', "/")),
        _ => root.display().to_string(),
    }
}

fn action_label(a: Action) -> String {
    t(match a {
        Action::Install => "skills.act_install",
        Action::Update => "skills.act_update",
        Action::Link => "skills.act_link",
        Action::NoChange => "skills.act_none",
        Action::Remove => "skills.act_remove",
        Action::LeftAlone(Reason::Changed) => "skills.left_changed",
        Action::LeftAlone(Reason::Other) => "skills.left_other",
    })
}

/// Install review: every location, the agents that read it, and
/// what happens to each skill there; a Replace switch on each copy that is
/// left alone. `toggle` records a Replace choice.
pub fn plan_sections<V: 'static>(plan: &Plan, replace: &BTreeSet<PathBuf>, toggle: impl Fn(&mut V, PathBuf, bool, &mut Context<V>) + Clone + 'static, cx: &mut Context<V>) -> Vec<AnyElement> {
    let p = pal(cx);
    let mut sections: Vec<AnyElement> = vec![];
    for (di, d) in plan.destinations.iter().enumerate() {
        let ops: Vec<_> = plan.at(d).collect();
        if ops.is_empty() {
            continue;
        }
        let same = ops.iter().filter(|o| o.action == Action::NoChange).count();
        let mut rows: Vec<AnyElement> = vec![];
        for (oi, op) in ops.iter().filter(|o| o.action != Action::NoChange).enumerate() {
            let left = matches!(op.action, Action::LeftAlone(_));
            let on = replace.contains(&op.path);
            let path = op.path.clone();
            let toggle = toggle.clone();
            rows.push(
                row()
                    .h(px(30.))
                    .gap(px(10.))
                    .child(div().w(px(190.)).flex_none().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(op.skill.clone()))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(if left { p.st_wait_text } else { p.fg2 }).child(action_label(op.action)))
                    .when(left, |r| {
                        r.child(
                            row()
                                .gap(px(6.))
                                .flex_none()
                                .child(div().text_size(px(12.)).text_color(p.fg3).child(t("skills.replace")))
                                .child(Switch::new(SharedString::from(format!("rep-{di}-{oi}"))).checked(on).with_size(gpui_kit::component::Size::Small).tooltip(t("skills.replace_hint")).on_click(cx.listener(move |this, v: &bool, _, cx| {
                                    toggle(this, path.clone(), *v, cx);
                                    cx.notify();
                                }))),
                        )
                    })
                    .into_any_element(),
            );
        }
        if same > 0 {
            rows.push(div().h(px(26.)).flex().items_center().text_size(px(12.)).text_color(p.fg3).child(tf("skills.up_to_date_n", &[("n", &same.to_string())])).into_any_element());
        }
        sections.push(
            col()
                .gap(px(2.))
                .child(div().font_family(crate::fonts::MONO).text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(root_label(plan, &d.root)))
                .when(!d.agents.is_empty(), |c| c.child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(d.agents.join(", "))))
                .child(col().pt(px(6.)).children(rows))
                .into_any_element(),
        );
    }
    sections
}

/// The toast after applying a plan.
pub fn applied_message(r: &skill_places::Report) -> String {
    let mut m = tf("skills.applied", &[("written", &r.written.to_string()), ("linked", &r.linked.to_string()), ("removed", &r.removed.to_string())]);
    if !r.kept.is_empty() {
        m = format!("{m} · {}", tf("skills.kept", &[("n", &r.kept.len().to_string())]));
    }
    if !r.backed_up.is_empty() {
        m = format!("{m} · {}", tf("skills.backed_up", &[("n", &r.backed_up.len().to_string())]));
    }
    if !r.changed_since_review.is_empty() {
        m = format!("{m} · {}", tf("skills.changed_since", &[("n", &r.changed_since_review.len().to_string())]));
    }
    m
}

// ---- Settings → Skills ----------------------------------------------------------

/// The Rust half of `ui/settings/extensions.js` (Skills).
pub struct SkillsSettings {
    state: Entity<AppState>,
    installed: bool,
    /// Where the skills go on this computer and who reads them.
    destinations: Vec<skill_places::Destination>,
    /// Locations an update would change (a newer Cosmo ships newer skills).
    updates: usize,
    review: Option<(Plan, BTreeSet<PathBuf>)>,
    busy: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SkillsOp {
    Review,
    Uninstall,
    Cancel,
    Apply,
    Replace { path: String, on: bool },
}

impl SkillsSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self { state, installed: skill_places::global_installed(), destinations: vec![], updates: 0, review: None, busy: false };
        this.refresh(cx);
        this
    }

    fn refresh(&mut self, cx: &mut Context<Self>) {
        let job = blocking(cx, || {
            let dests = skill_places::home().map(|h| skill_places::destinations(Scope::Global, &h)).unwrap_or_default();
            (skill_places::global_installed(), dests, skill_places::global_updates())
        });
        cx.spawn(async move |this, cx| {
            if let Some((installed, dests, updates)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.installed = installed;
                    this.destinations = dests;
                    this.updates = updates;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn open_review(&mut self, mode: Mode, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        self.busy = true;
        let job = blocking(cx, move || skill_places::plan_global(mode));
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                if let Some(plan) = report(&state, res, None, cx) {
                    this.review = Some((plan, BTreeSet::new()));
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn apply(&mut self, cx: &mut Context<Self>) {
        let Some((plan, replace)) = self.review.take() else { return };
        self.busy = true;
        let job = blocking(cx, move || skill_places::apply(&plan, &replace));
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                let msg = res.as_ref().ok().map(applied_message);
                report(&state, res, msg, cx);
                this.refresh(cx);
            });
        })
        .detach();
        cx.notify();
    }

    fn uninstall(&mut self, cx: &mut Context<Self>) {
        let job = blocking(cx, skill_places::uninstall_global);
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                let msg = res.as_ref().ok().map(applied_message);
                report(&state, res, msg, cx);
                this.refresh(cx);
            });
        })
        .detach();
    }

    /// Install review: every location, the agents that read it, and what
    /// happens to each skill there; a Replace switch on each copy that is
    /// left alone.
    fn review_snapshot(plan: &Plan, replace: &BTreeSet<PathBuf>) -> Value {
        let mut sections: Vec<Value> = vec![];
        for d in &plan.destinations {
            let ops: Vec<_> = plan.at(d).collect();
            if ops.is_empty() {
                continue;
            }
            let same = ops.iter().filter(|o| o.action == Action::NoChange).count();
            let rows: Vec<Value> = ops
                .iter()
                .filter(|o| o.action != Action::NoChange)
                .map(|op| json!({ "skill": op.skill, "action": action_label(op.action), "left": matches!(op.action, Action::LeftAlone(_)), "path": op.path.display().to_string(), "on": replace.contains(&op.path) }))
                .collect();
            sections.push(json!({ "root": root_label(plan, &d.root), "agents": d.agents.join(", "), "rows": rows, "same": (same > 0).then(|| tf("skills.up_to_date_n", &[("n", &same.to_string())])) }));
        }
        let pending = plan.pending() + replace.len();
        json!({ "sections": sections, "pending": pending, "summary": if pending == 0 { t("skills.nothing_to_do") } else { tf("skills.changes_n", &[("n", &pending.to_string())]) } })
    }

    pub fn snapshot(&self, _cx: &App) -> Value {
        let home = skill_places::home();
        let folders: Vec<Value> = self
            .destinations
            .iter()
            .map(|d| {
                let label = home.as_ref().and_then(|h| d.root.strip_prefix(h).ok().map(|r| format!("~/{}", r.display().to_string().replace('\\', "/")))).unwrap_or_else(|| d.root.display().to_string());
                json!({ "label": label, "shared": d.shared, "agents": if d.agents.is_empty() { t("skills.no_agent_here") } else { d.agents.join(", ") } })
            })
            .collect();
        let status = if !self.installed {
            t("skills.global_not_installed")
        } else if self.updates > 0 {
            tf("skills.global_updates_n", &[("n", &self.updates.to_string())])
        } else {
            t("skills.global_current")
        };
        json!({
            "installed": self.installed,
            "updates": self.updates,
            "status": status,
            "busy": self.busy,
            "folders": folders,
            "review": self.review.as_ref().map(|(plan, replace)| Self::review_snapshot(plan, replace)),
        })
    }

    pub fn act(&mut self, op: SkillsOp, cx: &mut Context<Self>) {
        match op {
            SkillsOp::Review => self.open_review(Mode::Install, cx),
            SkillsOp::Uninstall => self.uninstall(cx),
            SkillsOp::Cancel => self.review = None,
            SkillsOp::Apply => {
                if self.review.as_ref().is_some_and(|(plan, replace)| plan.pending() + replace.len() > 0) {
                    self.apply(cx);
                }
            }
            SkillsOp::Replace { path, on } => {
                if let Some((_, set)) = self.review.as_mut() {
                    let path = PathBuf::from(path);
                    if on {
                        set.insert(path);
                    } else {
                        set.remove(&path);
                    }
                }
            }
        }
        cx.notify();
    }
}

// ---- Settings → Plugins ---------------------------------------------------------

/// The Rust half of `ui/settings/extensions.js` (Plugins).
pub struct PluginsSettings {
    state: Entity<AppState>,
    /// Installed plugins with the names of the skills each one adds.
    plugins: Vec<(UserPlugin, Vec<String>)>,
    /// Bumped when the source field clears (a plugin was installed).
    source_rev: u64,
    preview: Option<Prepared>,
    busy: bool,
    /// Checking the `cosmo-plugins` repository for a newer catalog.
    catalog_busy: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PluginsOp {
    Add { source: String },
    Update { id: String },
    Remove { id: String },
    Toggle { id: String },
    Install,
    Cancel,
    CatalogCheck,
    CatalogReset,
}

impl PluginsSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self { state, plugins: vec![], source_rev: 0, preview: None, busy: false, catalog_busy: false };
        this.reload(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.plugins = user_plugins::Home::user()
            .list()
            .into_iter()
            .map(|up| {
                let names = up.manifest.as_ref().map(|_| skills::read_dir_skills(up.entry.root.join("skills"), SkillSource::Plugin(up.entry.id.clone())).into_iter().map(|s| s.name).collect()).unwrap_or_default();
                (up, names)
            })
            .collect();
        cx.notify();
    }

    /// The open project's agent instructions follow the plugins' skills.
    fn skills_changed(&mut self, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if let Some(w) = s.ws.clone() {
                let _ = skills::write_project_files(&w.store, &w.root, &cosmo_core::plugins::active_skills(&w.store));
            }
            s.changed();
            cx.notify();
        });
    }

    /// "Add": a folder is linked, anything else is GitHub
    /// `owner/repo[/subdir]`. Fetched and checked off the UI thread; nothing
    /// is installed before the preview's Install.
    fn add(&mut self, source: String, cx: &mut Context<Self>) {
        let source = source.trim().to_string();
        if source.is_empty() || self.busy {
            return;
        }
        let job = blocking(cx, move || {
            let home = user_plugins::Home::user();
            let path = std::path::Path::new(&source);
            if path.is_dir() || path.is_file() { home.prepare_link(path) } else { home.prepare_install(&source, None) }
        });
        self.preview_when_ready(job, cx);
    }

    /// Fetch the latest Cosmo plugins catalog and use it when it is newer.
    fn update_catalog(&mut self, cx: &mut Context<Self>) {
        if self.catalog_busy {
            return;
        }
        self.catalog_busy = true;
        let job = blocking(cx, cosmo_core::plugin_catalog::update);
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.catalog_busy = false;
                use cosmo_core::plugin_catalog::Outcome;
                match res {
                    Some(Ok(Outcome::UpToDate { version })) => state.update(cx, |s, _| s.toast(tf("plugins.catalog_up_to_date", &[("version", &version)]), false)),
                    Some(Ok(Outcome::Updated { to, .. })) => state.update(cx, |s, cx| {
                        s.toast(tf("plugins.catalog_updated_to", &[("version", &to)]), false);
                        cx.notify();
                    }),
                    Some(Err(e)) => {
                        report::<()>(&state, Err(e), None, cx);
                    }
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// Back to the catalog this Cosmo was built with.
    fn reset_catalog(&mut self, cx: &mut Context<Self>) {
        let res = cosmo_core::plugin_catalog::reset();
        let version = cosmo_core::plugin_catalog::current().version.clone();
        report(&self.state, res, Some(tf("plugins.catalog_reset_done", &[("version", &version)])), cx);
        self.state.update(cx, |_, cx| cx.notify());
        cx.notify();
    }

    /// Fetch an installed plugin's source again and preview the update.
    fn update(&mut self, id: String, cx: &mut Context<Self>) {
        if self.busy {
            return;
        }
        let job = blocking(cx, move || user_plugins::Home::user().prepare_update(&id).map(|p| p.ok_or(id)));
        self.busy = true;
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                match res {
                    Some(Ok(Ok(p))) => this.preview = Some(p),
                    Some(Ok(Err(id))) => state.update(cx, |s, _| s.toast(tf("plugins.up_to_date", &[("name", &id)]), false)),
                    Some(Err(e)) => {
                        report::<()>(&state, Err(e), None, cx);
                    }
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn preview_when_ready(&mut self, job: Task<Option<anyhow::Result<Prepared>>>, cx: &mut Context<Self>) {
        self.busy = true;
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                if let Some(res) = res {
                    this.preview = report(&state, res, None, cx);
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// The user said yes in the preview.
    fn install(&mut self, cx: &mut Context<Self>) {
        let Some(prepared) = self.preview.take() else { return };
        let key = if prepared.is_update() {
            "plugins.updated_toast"
        } else if prepared.is_link() {
            "plugins.linked_toast"
        } else {
            "plugins.installed_toast"
        };
        let name = prepared.manifest.name.clone();
        let job = blocking(cx, move || prepared.install());
        self.busy = true;
        self.source_rev += 1;
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                if let Some(res) = res {
                    report(&state, res, Some(tf(key, &[("name", &name)])), cx);
                }
                this.reload(cx);
                this.skills_changed(cx);
            });
        })
        .detach();
        cx.notify();
    }

    /// Cancel: the staging checkout is removed off the UI thread.
    fn cancel(&mut self, cx: &mut Context<Self>) {
        if let Some(prepared) = self.preview.take() {
            blocking(cx, move || drop(prepared)).detach();
        }
        cx.notify();
    }

    fn toggle(&mut self, id: String, cx: &mut Context<Self>) {
        let on = !self.plugins.iter().any(|(p, _)| p.entry.id == id && p.entry.enabled);
        report(&self.state, user_plugins::Home::user().set_enabled(&id, on), None, cx);
        self.reload(cx);
        self.skills_changed(cx);
    }

    fn remove(&mut self, id: String, cx: &mut Context<Self>) {
        let job = blocking(cx, move || user_plugins::Home::user().remove(&id));
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                let msg = res.as_ref().ok().map(|p| tf("plugins.removed_toast", &[("name", &p.name)]));
                report(&state, res, msg, cx);
                this.reload(cx);
                this.skills_changed(cx);
            });
        })
        .detach();
    }

    /// Install preview: what the plugin is, where it comes from, the
    /// skills it adds, every command it will run, and the trust warning.
    fn preview_snapshot(pr: &Prepared) -> Value {
        let m = &pr.manifest;
        let fact = |label: &str, value: String| json!({ "label": t(label), "value": value });
        let mut facts = vec![fact("plugins.field_id", m.id.clone()), fact("plugins.field_version", m.version.clone())];
        match pr.source.github() {
            Some(gh) => {
                facts.push(fact("plugins.field_source", gh.display()));
                if let Some(r) = &pr.source.requested_ref {
                    facts.push(fact("plugins.field_ref", r.clone()));
                }
                if let Some(c) = &pr.source.resolved_commit {
                    facts.push(fact("plugins.field_commit", c.clone()));
                }
            }
            None => facts.push(fact("plugins.field_folder", pr.root.display().to_string())),
        }
        if let Some(r) = &pr.replaces {
            facts.push(fact("plugins.field_replaces", format!("{} {}", r.name, r.version)));
        }
        let link = pr.is_link();
        // Build commands, startup hooks, actions, event hooks, panes and
        // link handlers, each with what it runs.
        let commands: Vec<Value> = pr
            .preview()
            .iter()
            .map(|l| {
                let named = |key: &str| {
                    let name = if l.title.is_empty() { l.name.clone() } else { format!("{} ({})", l.name, l.title) };
                    tf(key, &[("name", &name)])
                };
                let label = match l.kind {
                    PreviewKind::Build => tf(if link { "plugins.preview_build_link" } else { "plugins.preview_build" }, &[("name", &l.name)]),
                    PreviewKind::Startup => t("plugins.preview_startup"),
                    PreviewKind::Action => named("plugins.preview_action"),
                    PreviewKind::Event => tf("plugins.on_event", &[("event", &l.name)]),
                    PreviewKind::Pane => named("plugins.preview_pane"),
                    PreviewKind::LinkHandler => named("plugins.preview_link_handler"),
                };
                json!({ "label": if l.supported { label } else { format!("{label} · {}", t("plugins.skipped_here")) }, "command": l.command })
            })
            .collect();
        let (title, action) = if pr.is_update() {
            ("plugins.preview_update", "plugins.update")
        } else if link {
            ("plugins.preview_link", "plugins.link")
        } else {
            ("plugins.preview_install", "plugins.install")
        };
        json!({
            "title": format!("{} · {}", t(title), m.name),
            "description": m.description,
            "facts": facts,
            "skills": pr.skills.iter().map(|s| json!({ "name": s.name, "description": s.description })).collect::<Vec<_>>(),
            "commands": commands,
            "warnings": pr.warnings.iter().map(|w| tf("plugins.warning", &[("text", w)])).collect::<Vec<_>>(),
            "action": t(action),
        })
    }

    pub fn snapshot(&self, _cx: &App) -> Value {
        use cosmo_core::plugin_catalog::Origin;
        let c = cosmo_core::plugin_catalog::current();
        let updated = matches!(c.origin, Origin::Updated { .. });
        let plugins: Vec<Value> = self
            .plugins
            .iter()
            .map(|(up, skills)| {
                let e = &up.entry;
                let m = up.manifest.as_ref();
                json!({
                    "id": e.id,
                    "name": m.map(|m| m.name.clone()).unwrap_or_else(|| e.name.clone()),
                    "version": format!("v{}", e.version),
                    "description": m.map(|m| m.description.clone()).unwrap_or_default(),
                    "source": match e.source.github_label() {
                        Some(label) => tf("plugins.source_github", &[("source", &label)]),
                        None => tf("plugins.source_linked", &[("path", &e.root.display().to_string())]),
                    },
                    "enabled": e.enabled,
                    "github": e.source.kind == user_plugins::SourceKind::Github,
                    "skills": skills,
                    "hooks": m.map(|m| m.hooks.len() + m.startup.len()).unwrap_or(0),
                    "actions": m.map(|m| m.actions.len()).unwrap_or(0),
                    "panes": m.map(|m| m.panes.len()).unwrap_or(0),
                    "warnings": up.warnings.iter().map(|w| tf("plugins.warning", &[("text", w)])).collect::<Vec<_>>(),
                })
            })
            .collect();
        json!({
            "preview": self.preview.as_ref().map(Self::preview_snapshot),
            "busy": self.busy,
            "source_rev": self.source_rev,
            "catalog": {
                "version": format!("v{}", c.version),
                "updated": updated,
                "busy": self.catalog_busy,
                "from": t(if updated { "plugins.catalog_from_update" } else { "plugins.catalog_from_build" }),
                "plugins": c.plugins.iter().map(|m| m.name.clone()).collect::<Vec<_>>(),
            },
            "plugins": plugins,
        })
    }

    pub fn act(&mut self, op: PluginsOp, cx: &mut Context<Self>) {
        match op {
            PluginsOp::Add { source } => self.add(source, cx),
            PluginsOp::Update { id } => self.update(id, cx),
            PluginsOp::Remove { id } => self.remove(id, cx),
            PluginsOp::Toggle { id } => self.toggle(id, cx),
            PluginsOp::Install => self.install(cx),
            PluginsOp::Cancel => self.cancel(cx),
            PluginsOp::CatalogCheck => self.update_catalog(cx),
            PluginsOp::CatalogReset => self.reset_catalog(cx),
        }
        cx.notify();
    }
}
