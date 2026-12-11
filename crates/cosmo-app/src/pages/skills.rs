//! Project › Skills: this project's plugins (built-in and its own) and
//! skills, and "Sync to project", which puts the active skills where every
//! agent reads them in this project after the plan was reviewed. Installing
//! skills and plugins for every project is in Settings → Skills / Plugins.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::{report, ws};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::plugins::{self, Plugin};
use cosmo_core::skill_places::{self, Plan, Scope};
use cosmo_core::skills::{self, Skill, SkillSource};
use std::collections::BTreeSet;
use std::path::PathBuf;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use gpui_kit::component::switch::Switch;
use gpui_kit::component::Disableable as _;
use gpui_kit::*;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Plugins,
    Skills,
}

pub struct SkillsPage {
    state: Entity<AppState>,
    tab: Tab,
    plugins: Vec<Plugin>,
    skills: Vec<Skill>,
    selected: Option<String>,
    editing: bool,
    name: Entity<InputState>,
    description: Entity<InputState>,
    body: Entity<TextareaState>,
    plugin_name: Entity<InputState>,
    /// Locations a project sync would change.
    project_pending: usize,
    /// Install review: the plan and the left-alone copies to replace.
    review: Option<(Plan, BTreeSet<PathBuf>)>,
    rev: u64,
    _subs: Vec<Subscription>,
}

impl SkillsPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let name = cx.new(|cx| InputState::new(window, cx).placeholder(t("skills.name")));
        let description = cx.new(|cx| InputState::new(window, cx).placeholder(t("skills.description")));
        let body = cx.new(|cx| TextareaState::new(window, cx).auto_grow(14, 60).placeholder(t("skills.body_placeholder")));
        let plugin_name = cx.new(|cx| InputState::new(window, cx).placeholder(t("plugins.name_placeholder")));
        let sub = cx.observe(&state, |this, state, cx| {
            if state.read(cx).revision != this.rev {
                this.reload(cx);
            }
        });
        let mut this = Self {
            state,
            tab: Tab::Plugins,
            plugins: vec![],
            skills: vec![],
            selected: None,
            editing: false,
            name,
            description,
            body,
            plugin_name,
            project_pending: 0,
            review: None,
            rev: 0,
            _subs: vec![sub],
        };
        this.reload(cx);
        this.count_pending(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        if let Some(w) = ws(&self.state, cx) {
            self.plugins = plugins::load(&w.store);
            self.skills = plugins::active_skills(&w.store);
        }
        cx.notify();
    }

    /// The skills changed (a plugin, a workspace skill): refresh Cosmo's own
    /// copies and the agent instructions, then see what a sync would change.
    /// The agents' folders change only after the user reviewed the plan.
    fn sync(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let res = skills::write_project_files(&w.store, &w.root, &plugins::active_skills(&w.store));
        report(&self.state, res, None, cx);
        self.count_pending(cx);
    }

    /// What syncing this project and updating this computer would change.
    fn count_pending(&mut self, cx: &mut Context<Self>) {
        let Some((root, skills)) = ws(&self.state, cx).map(|w| (w.root.clone(), plugins::active_skills(&w.store))) else { return };
        // Only a project whose agent folders already hold Cosmo's skills counts.
        let job = blocking(cx, move || skill_places::plan(Scope::Project, &root, &skills, skill_places::Mode::Update).pending());
        cx.spawn(async move |this, cx| {
            if let Some(n) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.project_pending = n;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// Plan putting the skills in this project's agent folders and show the
    /// plan; nothing is written until Apply.
    fn open_review(&mut self, cx: &mut Context<Self>) {
        let Some((root, skills)) = ws(&self.state, cx).map(|w| (w.root.clone(), plugins::active_skills(&w.store))) else { return };
        let job = blocking(cx, move || skill_places::plan(Scope::Project, &root, &skills, skill_places::Mode::Install));
        cx.spawn(async move |this, cx| {
            if let Some(plan) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.review = Some((plan, BTreeSet::new()));
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn apply_review(&mut self, cx: &mut Context<Self>) {
        let Some((plan, replace)) = self.review.take() else { return };
        let Some((store, root, skills)) = ws(&self.state, cx).map(|w| (w.store.clone(), w.root.clone(), plugins::active_skills(&w.store))) else { return };
        let state = self.state.clone();
        let job = blocking(cx, move || {
            skills::write_project_files(&store, &root, &skills)?;
            skill_places::apply(&plan, &replace)
        });
        cx.notify();
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                let msg = res.as_ref().ok().map(crate::overlays::extensions::applied_message);
                report(&state, res, msg, cx);
                this.count_pending(cx);
            });
        })
        .detach();
    }

    fn review_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (plan, replace) = self.review.as_ref()?;
        let p = pal(cx);
        let sections = crate::overlays::extensions::plan_sections(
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
        let pending = plan.pending() + replace.len();
        let close = icon_button("review-close", IconName::X, t("common.close"), cx).on_click(cx.listener(|this, _, _, cx| {
            this.review = None;
            cx.notify();
        }));
        let summary = if pending == 0 { t("skills.nothing_to_do") } else { tf("skills.changes_n", &[("n", &pending.to_string())]) };
        let footer = modal_footer(
            div().text_size(px(12.)).text_color(p.fg3).child(summary),
            row()
                .gap(px(8.))
                .child(button("review-cancel", t("common.cancel"), None, false, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.review = None;
                    cx.notify();
                })))
                .child(button("review-apply", t("skills.apply"), Some(IconName::Check), true, cx).when(pending == 0, |b| b.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                    if pending > 0 {
                        this.apply_review(cx);
                    }
                }))),
            cx,
        );
        Some(
            overlay(cx)
                .justify_center()
                .on_mouse_down(MouseButton::Left, cx.listener(|this, _, _, cx| {
                    this.review = None;
                    cx.notify();
                }))
                .child(
                    modal(cx)
                        .w(px(720.))
                        .max_h(px(620.))
                        .child(modal_header(t("skills.review_project"), None, None, close, cx))
                        .child(div().id("skills-review").flex_1().min_h_0().overflow_y_scrollbar().px(px(20.)).py(px(16.)).child(col().gap(px(18.)).children(sections)))
                        .child(footer),
                )
                .into_any_element(),
        )
    }

    fn toggle_plugin(&mut self, id: String, on: bool, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        report(&self.state, plugins::set_enabled(&w.store, &id, on), None, cx);
        self.reload(cx);
        self.sync(cx);
    }

    fn new_plugin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let name = self.plugin_name.read(cx).value().to_string();
        if name.trim().is_empty() {
            return;
        }
        if let Some(id) = report(&self.state, plugins::scaffold(&w.store, &name), Some(t("plugins.created")), cx) {
            crate::ui::system::reveal(&w.store.plugins_dir().join(id).join("plugin.json"), cx);
        }
        self.plugin_name.update(cx, |s, cx| s.set_value("", window, cx));
        self.reload(cx);
    }

    fn edit_skill(&mut self, skill: Option<Skill>, window: &mut Window, cx: &mut Context<Self>) {
        let (n, d, b) = skill.map(|s| (s.name, s.description, s.body)).unwrap_or_default();
        self.name.update(cx, |s, cx| s.set_value(n, window, cx));
        self.description.update(cx, |s, cx| s.set_value(d, window, cx));
        self.body.update(cx, |s, cx| s.set_value(b, window, cx));
        self.editing = true;
        cx.notify();
    }

    fn save_skill(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let (n, d, b) = (self.name.read(cx).value().to_string(), self.description.read(cx).value().to_string(), self.body.read(cx).value().to_string());
        if n.trim().is_empty() {
            return;
        }
        if let Some(name) = report(&self.state, skills::save_workspace_skill(&w.store, &n, &d, &b), Some(t("common.saved")), cx) {
            self.selected = Some(name);
            self.editing = false;
        }
        self.reload(cx);
        self.sync(cx);
    }

    fn delete_skill(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        report(&self.state, skills::delete_workspace_skill(&w.store, &name), None, cx);
        self.selected = None;
        self.reload(cx);
        self.sync(cx);
    }

    /// One plugin card: icon, name, version, source tags, switch, extra
    /// actions; description, skills and hooks below.
    #[allow(clippy::too_many_arguments)]
    fn plugin_card(&self, manifest: &cosmo_core::plugins::PluginManifest, enabled: bool, tags: Vec<AnyElement>, switch: AnyElement, actions: Vec<AnyElement>, skills: Vec<String>, warnings: &[String], cx: &mut Context<Self>) -> Div {
        let p = pal(cx);
        card(cx)
            .p(px(16.))
            .gap(px(10.))
            .child(
                row()
                    .gap(px(10.))
                    .child(ico(IconName::Puzzle, 16., if enabled { p.accent } else { p.faint }))
                    .child(div().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).child(manifest.name.clone()))
                    .child(code(format!("v{}", manifest.version), cx))
                    .children(tags)
                    .child(div().flex_1())
                    .children(actions)
                    .child(switch),
            )
            .when(!manifest.description.is_empty(), |d| d.child(muted(manifest.description.clone(), cx)))
            .child(
                row()
                    .gap(px(6.))
                    .flex_wrap()
                    .children(skills.into_iter().map(|s| tag(s, Tone::Neutral, cx)))
                    .when(!manifest.hooks.is_empty(), |d| {
                        d.child(row().gap(px(4.)).child(ico(IconName::Zap, 12., p.warn)).child(muted(tf("plugins.hooks", &[("n", &manifest.hooks.len().to_string())]), cx)))
                    }),
            )
            .children(warnings.iter().map(|w| div().text_size(px(12.)).text_color(p.warn).whitespace_normal().child(tf("plugins.warning", &[("text", w)]))))
    }

    fn plugins_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let mut cards: Vec<AnyElement> = vec![];
        for pl in &self.plugins {
            let id = pl.manifest.id.clone();
            let locked = pl.manifest.id == "cosmo-core";
            let source = if pl.built_in { tag(t("plugins.built_in"), Tone::Accent, cx) } else { tag(t("plugins.this_project"), Tone::Info, cx) };
            let switch = Switch::new(SharedString::from(format!("pl-{id}"))).checked(pl.enabled).disabled(locked).on_click(cx.listener(move |this, on: &bool, _, cx| this.toggle_plugin(id.clone(), *on, cx)));
            cards.push(self.plugin_card(&pl.manifest, pl.enabled, vec![source.into_any_element()], switch.into_any_element(), vec![], pl.manifest.skills.clone(), &[], cx).into_any_element());
        }
        // Installing plugins for every project lives in Settings → Plugins.
        let elsewhere = card(cx)
            .p(px(16.))
            .gap(px(10.))
            .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(t("plugins.add")))
            .child(muted(t("plugins.in_settings"), cx))
            .child(row().child(button("open-plugin-settings", t("plugins.open_settings"), Some(IconName::Settings), false, cx).on_click(cx.listener(|this, _, _, cx| {
                this.state.update(cx, |s, cx| {
                    s.request(crate::state::UiRequest::Settings);
                    cx.notify();
                });
            }))));
        let list = scroll("plugins").child(
            col()
                .max_w(px(900.))
                .w_full()
                .mx_auto()
                .p(px(24.))
                .gap(px(12.))
                .child(muted(t("plugins.intro"), cx))
                .children(cards)
                .child(elsewhere)
                .child(
                    card(cx)
                        .p(px(16.))
                        .gap(px(10.))
                        .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(t("plugins.create")))
                        .child(muted(t("plugins.create_hint"), cx))
                        .child(
                            row()
                                .gap(px(8.))
                                .child(div().flex_1().child(Input::new(&self.plugin_name)))
                                .child(button("create-plugin", t("plugins.create_button"), Some(IconName::Plus), true, cx).on_click(cx.listener(|this, _, w, cx| this.new_plugin(w, cx)))),
                        ),
                ),
        );
        list.into_any_element()
    }

    fn skills_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let list = scroll("skill-list").p(px(8.)).children(self.skills.iter().map(|s| {
            let name = s.name.clone();
            let (src, tone) = match &s.source {
                SkillSource::BuiltIn => (t("skills.src_builtin"), Tone::Accent),
                SkillSource::Workspace => (t("skills.src_workspace"), Tone::Info),
                SkillSource::Plugin(id) => (id.clone(), Tone::Neutral),
            };
            clickable(SharedString::from(format!("sk-{}", s.name)), self.selected.as_deref() == Some(&s.name) && !self.editing, cx)
                .p(px(10.))
                .mb(px(2.))
                .child(
                    col()
                        .gap(px(4.))
                        .child(row().gap(px(8.)).child(ico(IconName::ScrollText, 14., p.muted)).child(div().flex_1().text_size(px(13.)).child(s.name.clone())).child(tag(src, tone, cx)))
                        .child(div().pl(px(22.)).text_size(px(11.5)).text_color(p.faint).line_clamp(2).text_ellipsis().child(s.description.clone())),
                )
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.selected = Some(name.clone());
                    this.editing = false;
                    cx.notify();
                }))
        }));
        let detail: AnyElement = if self.editing {
            col()
                .size_full()
                .child(
                    row()
                        .px(px(20.))
                        .py(px(10.))
                        .gap(px(8.))
                        .border_b_1()
                        .border_color(p.border)
                        .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(t("skills.edit")))
                        .child(div().flex_1())
                        .child(button("cancel-skill", t("common.cancel"), None, false, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.editing = false;
                            cx.notify();
                        })))
                        .child(button("save-skill", t("common.save"), Some(IconName::Check), true, cx).on_click(cx.listener(|this, _, _, cx| this.save_skill(cx)))),
                )
                .child(
                    scroll("skill-edit").child(
                        col()
                            .p(px(20.))
                            .gap(px(12.))
                            .child(field(t("skills.name"), Input::new(&self.name), cx))
                            .child(field(t("skills.description"), Input::new(&self.description), cx))
                            .child(field(t("skills.body"), Textarea::new(&self.body), cx)),
                    ),
                )
                .into_any_element()
        } else if let Some(s) = self.selected.as_ref().and_then(|n| self.skills.iter().find(|s| &s.name == n)).cloned() {
            let editable = s.source == SkillSource::Workspace;
            let name = s.name.clone();
            let sk = s.clone();
            col()
                .size_full()
                .child(
                    row()
                        .px(px(20.))
                        .py(px(10.))
                        .gap(px(8.))
                        .border_b_1()
                        .border_color(p.border)
                        .child(col().flex_1().min_w_0().child(div().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).child(s.name.clone())).child(muted(s.description.clone(), cx)))
                        .when(editable, |d| {
                            d.child(danger_button("del-skill", t("common.delete"), cx).on_click(cx.listener(move |this, _, _, cx| this.delete_skill(name.clone(), cx))))
                                .child(button("edit-skill", t("common.edit"), Some(IconName::Pencil), false, cx).on_click(cx.listener(move |this, _, w, cx| this.edit_skill(Some(sk.clone()), w, cx))))
                        }),
                )
                .when(!s.references.is_empty(), |d| {
                    d.child(
                        row()
                            .px(px(20.))
                            .pt(px(10.))
                            .gap(px(6.))
                            .flex_wrap()
                            .child(muted(t("skills.references"), cx))
                            .children(s.references.iter().map(|r| code(format!("references/{r}.md"), cx))),
                    )
                })
                .child(scroll("skill-body").p(px(20.)).child(div().font_family("monospace").text_size(px(12.)).line_height(px(19.)).text_color(p.fg).child(s.body.clone())))
                .into_any_element()
        } else {
            empty(IconName::ScrollText, t("skills.pick"), t("skills.pick_hint"), cx).into_any_element()
        };
        row()
            .size_full()
            .items_start()
            .child(col().w(px(320.)).h_full().flex_none().border_r_1().border_color(p.border).child(list))
            .child(div().flex_1().h_full().min_w_0().child(detail))
            .into_any_element()
    }
}

impl Render for SkillsPage {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let tab = self.tab;
        let actions = row()
            .gap(px(10.))
            .child(
                segmented(cx)
                    .child(seg("tab-plugins", t("skills.tab_plugins"), tab == Tab::Plugins, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.tab = Tab::Plugins;
                        cx.notify();
                    })))
                    .child(seg("tab-skills", format!("{} · {}", t("skills.tab_skills"), self.skills.len()), tab == Tab::Skills, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.tab = Tab::Skills;
                        cx.notify();
                    }))),
            )
            .when(tab == Tab::Skills, |d| {
                d.child(button("new-skill", t("skills.new"), Some(IconName::Plus), false, cx).on_click(cx.listener(|this, _, w, cx| this.edit_skill(None, w, cx))))
            })
            .child(
                button(
                    "sync",
                    if self.project_pending > 0 { format!("{} · {}", t("skills.sync"), self.project_pending) } else { t("skills.sync") },
                    Some(IconName::RefreshCw),
                    true,
                    cx,
                )
                .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("skills.sync_hint")).build(w, cx))
                .on_click(cx.listener(|this, _, _, cx| this.open_review(cx))),
            )
            .into_any_element();
        let body = match tab {
            Tab::Plugins => self.plugins_view(cx),
            Tab::Skills => self.skills_view(cx),
        };
        let review = self.review_view(cx);
        div().size_full().relative().child(page("skills", t("nav.skills"), actions, body, cx)).children(review)
    }
}
