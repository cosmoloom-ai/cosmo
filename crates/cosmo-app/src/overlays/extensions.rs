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

use crate::pages::report;
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::skill_places::{self, Action, Mode, Plan, Reason, Scope};
use cosmo_core::skills::{self, SkillSource};
use cosmo_core::plugins::PreviewKind;
use cosmo_core::user_plugins::{self, Prepared, UserPlugin};
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputState};
use gpui_kit::component::switch::Switch;
use gpui_kit::*;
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

    fn review_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let Some((plan, replace)) = &self.review else { return div().into_any_element() };
        let p = pal(cx);
        let pending = plan.pending() + replace.len();
        let sections = plan_sections(
            plan,
            replace,
            |this: &mut Self, path, on, _| {
                if let Some((_, set)) = this.review.as_mut() {
                    if on {
                        set.insert(path);
                    } else {
                        set.remove(&path);
                    }
                }
            },
            cx,
        );
        col()
            .gap(px(16.))
            .child(div().text_size(px(13.)).text_color(p.fg2).whitespace_normal().child(t("skills.review_intro")))
            .children(sections)
            .child(
                row()
                    .gap(px(8.))
                    .pt(px(4.))
                    .child(div().flex_1().text_size(px(12.)).text_color(p.fg3).child(if pending == 0 { t("skills.nothing_to_do") } else { tf("skills.changes_n", &[("n", &pending.to_string())]) }))
                    .child(button("skills-review-cancel", t("common.cancel"), None, false, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.review = None;
                        cx.notify();
                    })))
                    .child(button("skills-review-apply", t("skills.apply"), Some(IconName::Check), true, cx).when(pending == 0, |b| b.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                        if pending > 0 {
                            this.apply(cx);
                        }
                    }))),
            )
            .into_any_element()
    }
}

impl Render for SkillsSettings {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        if self.review.is_some() {
            return col().p(px(24.)).child(self.review_view(cx)).into_any_element();
        }
        let status = if !self.installed {
            t("skills.global_not_installed")
        } else if self.updates > 0 {
            tf("skills.global_updates_n", &[("n", &self.updates.to_string())])
        } else {
            t("skills.global_current")
        };
        let primary = if !self.installed {
            button("skills-install", t("skills.global_install"), Some(IconName::Download), true, cx).on_click(cx.listener(|this, _, _, cx| this.open_review(Mode::Install, cx)))
        } else {
            button("skills-update", t("skills.global_update"), Some(IconName::RefreshCw), self.updates > 0, cx).on_click(cx.listener(|this, _, _, cx| this.open_review(Mode::Install, cx)))
        };
        let folders: Vec<AnyElement> = self
            .destinations
            .iter()
            .map(|d| {
                let label = skill_places::home().and_then(|h| d.root.strip_prefix(&h).ok().map(|r| format!("~/{}", r.display().to_string().replace('\\', "/")))).unwrap_or_else(|| d.root.display().to_string());
                col()
                    .gap(px(2.))
                    .py(px(6.))
                    .child(row().gap(px(8.)).child(ico(if d.shared { IconName::Folder } else { IconName::Link }, 13., p.fg3)).child(div().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(label)))
                    .child(div().pl(px(21.)).text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(if d.agents.is_empty() { t("skills.no_agent_here") } else { d.agents.join(", ") }))
                    .into_any_element()
            })
            .collect();
        col()
            .p(px(24.))
            .gap(px(16.))
            .child(div().text_size(px(13.)).text_color(p.fg2).whitespace_normal().child(t("skills.settings_intro")))
            .child(
                row()
                    .gap(px(10.))
                    .child(div().flex_1().text_size(px(13.)).text_color(if self.updates > 0 { p.st_wait_text } else { p.fg }).child(status))
                    .when(self.busy, |r| r.child(busy(t("skills.planning"), cx)))
                    .when(self.installed, |r| r.child(button("skills-uninstall", t("skills.global_uninstall"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.uninstall(cx)))))
                    .child(primary),
            )
            .child(col().child(section_label(t("skills.where"), cx)).children(folders))
            .into_any_element()
    }
}

// ---- Settings → Plugins ---------------------------------------------------------

pub struct PluginsSettings {
    state: Entity<AppState>,
    /// Installed plugins with the names of the skills each one adds.
    plugins: Vec<(UserPlugin, Vec<String>)>,
    source: Entity<InputState>,
    preview: Option<Prepared>,
    busy: bool,
    /// Checking the `cosmo-plugins` repository for a newer catalog.
    catalog_busy: bool,
}

impl PluginsSettings {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let source = cx.new(|cx| InputState::new(window, cx).placeholder(t("plugins.add_placeholder")));
        let mut this = Self { state, plugins: vec![], source, preview: None, busy: false, catalog_busy: false };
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
    fn add(&mut self, cx: &mut Context<Self>) {
        let source = self.source.read(cx).value().trim().to_string();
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

    /// Fetch an installed plugin's source again and preview the update.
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

    /// Cosmo's own plugins: the catalog in use, where it came from, and
    /// Check for updates (and, after an update, Use built-in).
    fn catalog_card(&self, cx: &mut Context<Self>) -> AnyElement {
        use cosmo_core::plugin_catalog::Origin;
        let p = pal(cx);
        let c = cosmo_core::plugin_catalog::current();
        let updated = matches!(c.origin, Origin::Updated { .. });
        card(cx)
            .p(px(14.))
            .gap(px(8.))
            .child(
                row()
                    .gap(px(8.))
                    .child(ico(IconName::Package, 15., p.accent))
                    .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(t("plugins.catalog_title")))
                    .child(code(format!("v{}", c.version), cx))
                    .child(div().flex_1())
                    .when(updated && !self.catalog_busy, |r| r.child(btn("catalog-reset", t("plugins.catalog_reset"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.reset_catalog(cx)))))
                    .child(if self.catalog_busy {
                        busy(t("plugins.catalog_checking"), cx).into_any_element()
                    } else {
                        btn("catalog-update", t("plugins.catalog_check"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.update_catalog(cx))).into_any_element()
                    }),
            )
            .child(div().text_size(px(12.)).text_color(p.fg3).child(t(if updated { "plugins.catalog_from_update" } else { "plugins.catalog_from_build" })))
            .child(row().gap(px(6.)).flex_wrap().children(c.plugins.iter().map(|m| tag(m.name.clone(), Tone::Neutral, cx))))
            .into_any_element()
    }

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
    fn install(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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
        self.source.update(cx, |s, cx| s.set_value("", window, cx));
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

    fn toggle(&mut self, id: String, on: bool, cx: &mut Context<Self>) {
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
    fn preview_view(&self, pr: &Prepared, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let m = &pr.manifest;
        let fact = |label: String, value: String, cx: &App| {
            row()
                .gap(px(10.))
                .items_start()
                .child(div().w(px(100.)).flex_none().text_size(px(12.)).text_color(p.fg3).child(label))
                .child(div().flex_1().min_w_0().text_size(px(12.5)).text_color(pal(cx).fg).whitespace_normal().child(value))
        };
        let mut facts = vec![fact(t("plugins.field_id"), m.id.clone(), cx), fact(t("plugins.field_version"), m.version.clone(), cx)];
        match pr.source.github() {
            Some(gh) => {
                facts.push(fact(t("plugins.field_source"), gh.display(), cx));
                if let Some(r) = &pr.source.requested_ref {
                    facts.push(fact(t("plugins.field_ref"), r.clone(), cx));
                }
                if let Some(c) = &pr.source.resolved_commit {
                    facts.push(fact(t("plugins.field_commit"), c.clone(), cx));
                }
            }
            None => facts.push(fact(t("plugins.field_folder"), pr.root.display().to_string(), cx)),
        }
        if let Some(r) = &pr.replaces {
            facts.push(fact(t("plugins.field_replaces"), format!("{} {}", r.name, r.version), cx));
        }
        let skills: Vec<AnyElement> = if pr.skills.is_empty() {
            vec![muted(t("plugins.no_skills"), cx).into_any_element()]
        } else {
            pr.skills.iter().map(|s| row().gap(px(8.)).child(code(s.name.clone(), cx)).child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(p.fg2).child(s.description.clone())).into_any_element()).collect()
        };
        // Install preview: build commands, startup hooks, actions,
        // event hooks, panes and link handlers, each with what it runs.
        let lines = pr.preview();
        let link = pr.is_link();
        let commands: Vec<AnyElement> = if lines.is_empty() {
            vec![muted(t("plugins.no_commands"), cx).into_any_element()]
        } else {
            lines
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
                    let label = if l.supported { label } else { format!("{label} · {}", t("plugins.skipped_here")) };
                    col()
                        .gap(px(2.))
                        .child(div().text_size(px(12.)).text_color(p.fg3).child(label))
                        .child(div().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).whitespace_normal().child(l.command.clone()))
                        .into_any_element()
                })
                .collect()
        };
        let section = |title: String, body: Vec<AnyElement>, cx: &App| col().gap(px(6.)).child(section_label(title, cx)).children(body);
        let (title, action) = if pr.is_update() {
            ("plugins.preview_update", "plugins.update")
        } else if pr.is_link() {
            ("plugins.preview_link", "plugins.link")
        } else {
            ("plugins.preview_install", "plugins.install")
        };
        col()
            .p(px(24.))
            .gap(px(16.))
            .child(div().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(format!("{} · {}", t(title), m.name)))
            .when(!m.description.is_empty(), |c| c.child(div().text_size(px(13.)).text_color(p.fg2).whitespace_normal().child(m.description.clone())))
            .child(col().gap(px(4.)).children(facts))
            .child(section(t("plugins.skills_added"), skills, cx))
            .child(section(t("plugins.commands"), commands, cx))
            .children(pr.warnings.iter().map(|w| div().text_size(px(12.)).text_color(p.warn).whitespace_normal().child(tf("plugins.warning", &[("text", w)]))))
            .child(div().p(px(10.)).rounded(px(8.)).bg(p.st_wait_soft).text_size(px(12.)).line_height(px(18.)).text_color(p.st_wait_text).whitespace_normal().child(t("plugins.trust_warning")))
            .child(
                row()
                    .gap(px(8.))
                    .child(div().flex_1())
                    .child(button("plugin-preview-cancel", t("common.cancel"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.cancel(cx))))
                    .child(button("plugin-preview-install", t(action), Some(IconName::Check), true, cx).on_click(cx.listener(|this, _, w, cx| this.install(w, cx)))),
            )
            .into_any_element()
    }
}

impl Render for PluginsSettings {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        if let Some(pr) = &self.preview {
            return self.preview_view(pr, cx);
        }
        let mut cards: Vec<AnyElement> = vec![];
        for (i, (up, skills)) in self.plugins.iter().enumerate() {
            let e = &up.entry;
            let name = up.manifest.as_ref().map(|m| m.name.clone()).unwrap_or_else(|| e.name.clone());
            let description = up.manifest.as_ref().map(|m| m.description.clone()).unwrap_or_default();
            let hooks = up.manifest.as_ref().map(|m| m.hooks.len() + m.startup.len()).unwrap_or(0);
            let actions = up.manifest.as_ref().map(|m| m.actions.len()).unwrap_or(0);
            let panes = up.manifest.as_ref().map(|m| m.panes.len()).unwrap_or(0);
            let source = match e.source.github_label() {
                Some(label) => tf("plugins.source_github", &[("source", &label)]),
                None => tf("plugins.source_linked", &[("path", &e.root.display().to_string())]),
            };
            let id = e.id.clone();
            let switch = Switch::new(SharedString::from(format!("upl-{}", e.id))).checked(e.enabled).on_click(cx.listener(move |this, on: &bool, _, cx| this.toggle(id.clone(), *on, cx)));
            let github = e.source.kind == user_plugins::SourceKind::Github;
            let (uid, rid) = (e.id.clone(), e.id.clone());
            cards.push(
                card(cx)
                    .p(px(14.))
                    .gap(px(8.))
                    .child(
                        row()
                            .gap(px(8.))
                            .child(ico(IconName::Puzzle, 15., if e.enabled { p.accent } else { p.faint }))
                            .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(name))
                            .child(code(format!("v{}", e.version), cx))
                            .child(div().flex_1())
                            .when(github, |r| r.child(btn(("pl-update", i), t("plugins.update"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.update(uid.clone(), cx)))))
                            .child(btn(("pl-remove", i), t("common.remove"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.remove(rid.clone(), cx))))
                            .child(switch),
                    )
                    .child(div().text_size(px(12.)).text_color(p.fg3).truncate().child(source))
                    .when(!description.is_empty(), |d| d.child(muted(description, cx)))
                    .child(
                        row()
                            .gap(px(6.))
                            .flex_wrap()
                            .children(skills.iter().map(|s| tag(s.clone(), Tone::Neutral, cx)))
                            .when(hooks > 0, |d| d.child(row().gap(px(4.)).child(ico(IconName::Zap, 12., p.warn)).child(muted(tf("plugins.hooks", &[("n", &hooks.to_string())]), cx))))
                            .when(actions > 0, |d| d.child(row().gap(px(4.)).child(ico(IconName::Play, 12., p.fg3)).child(muted(tf("plugins.actions_n", &[("n", &actions.to_string())]), cx))))
                            .when(panes > 0, |d| d.child(row().gap(px(4.)).child(ico(IconName::SquareTerminal, 12., p.fg3)).child(muted(tf("plugins.panes_n", &[("n", &panes.to_string())]), cx)))),
                    )
                    .children(up.warnings.iter().map(|w| div().text_size(px(12.)).text_color(p.warn).whitespace_normal().child(tf("plugins.warning", &[("text", w)]))))
                    .into_any_element(),
            );
        }
        let catalog = self.catalog_card(cx);
        col()
            .p(px(24.))
            .gap(px(12.))
            .child(catalog)
            .child(div().text_size(px(13.)).text_color(p.fg2).whitespace_normal().child(t("plugins.settings_intro")))
            .child(
                row()
                    .gap(px(8.))
                    .child(div().flex_1().child(Input::new(&self.source)))
                    .child(if self.busy {
                        busy(t("plugins.fetching"), cx).into_any_element()
                    } else {
                        button("add-plugin", t("plugins.add_button"), Some(IconName::Plus), true, cx).on_click(cx.listener(|this, _, _, cx| this.add(cx))).into_any_element()
                    }),
            )
            .child(muted(t("plugins.add_hint"), cx))
            .when(cards.is_empty(), |c| c.child(div().py(px(12.)).text_size(px(13.)).text_color(p.fg3).child(t("plugins.none_installed"))))
            .children(cards)
            .into_any_element()
    }
}
