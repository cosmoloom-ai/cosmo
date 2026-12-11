//! Manifest: the engineering rules agents follow, picked per project type
//! (Web, Desktop, Library, CLI, Embedded, FPGA, AI/ML), each rule Required
//! or Recommended. Optional: without a manifest agents work like a plain
//! editor. A workspace can hold several projects (folder + presets); agents
//! get the rules of the project their task touches. Nothing is enforced.

use super::{report, ws};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::manifest::{self, Group, Level, Manifest, Preset, Project, Scope};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::component::switch::Switch;
use gpui_kit::*;

pub struct ManifestPage {
    state: Entity<AppState>,
    manifest: Manifest,
    scope: Scope,
    /// Presets ticked in the picker (applied with "Apply").
    pick: Vec<Preset>,
    /// The rule whose instructions and note are open.
    open: Option<&'static str>,
    note: Entity<InputState>,
    name: Entity<InputState>,
    folder: Entity<InputState>,
    /// Load the scope's values into the inputs at the next render.
    load_inputs: bool,
    suggested: Vec<Preset>,
    found: Option<Vec<manifest::scan::Suggestion>>,
    scanning: bool,
    rev: u64,
    _subs: Vec<Subscription>,
}

impl ManifestPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let note = cx.new(|cx| InputState::new(window, cx).placeholder(t("rules.note_placeholder")));
        let name = cx.new(|cx| InputState::new(window, cx).placeholder(t("rules.project_name")));
        let folder = cx.new(|cx| InputState::new(window, cx).placeholder(t("rules.project_folder")));
        let blur_save = |this: &mut Self, ev: &InputEvent, cx: &mut Context<Self>| {
            if matches!(ev, InputEvent::Blur | InputEvent::PressEnter { .. }) {
                this.save_inputs(cx);
            }
        };
        let subs = vec![
            cx.observe(&state, |this, state, cx| {
                if state.read(cx).revision != this.rev {
                    this.reload(cx);
                }
            }),
            cx.subscribe(&note, move |this, _, ev: &InputEvent, cx| blur_save(this, ev, cx)),
            cx.subscribe(&name, move |this, _, ev: &InputEvent, cx| blur_save(this, ev, cx)),
            cx.subscribe(&folder, move |this, _, ev: &InputEvent, cx| blur_save(this, ev, cx)),
        ];
        let mut this = Self {
            state,
            manifest: Manifest::default(),
            scope: None,
            pick: vec![],
            open: None,
            note,
            name,
            folder,
            load_inputs: true,
            suggested: vec![],
            found: None,
            scanning: false,
            rev: 0,
            _subs: subs,
        };
        this.reload(cx);
        this.suggest(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        if let Some(w) = ws(&self.state, cx) {
            let m = manifest::load(&w.store);
            if m != self.manifest {
                self.manifest = m;
                if self.scope.is_some_and(|i| i >= self.manifest.projects.len()) {
                    self.scope = None;
                }
                self.pick = self.manifest.scope_presets(self.scope).to_vec();
                self.load_inputs = true;
            }
        }
        cx.notify();
    }

    /// The presets the workspace's files point at (for the "Suggested" tag).
    fn suggest(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let job = blocking(cx, move || manifest::scan::detect(&w.root, |_| false).root);
        cx.spawn(async move |this, cx| {
            if let Some(root) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.suggested = root;
                    if !this.manifest.in_use() && this.pick.is_empty() {
                        this.pick = this.suggested.clone();
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn find_projects(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let m = self.manifest.clone();
        self.scanning = true;
        cx.notify();
        let job = blocking(cx, move || manifest::scan::detect(&w.root, |p| m.project_for(p).is_some()).projects);
        cx.spawn(async move |this, cx| {
            let found = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.scanning = false;
                if found.is_empty() {
                    report(&this.state, Ok(()), Some(t("rules.no_projects_found")), cx);
                }
                this.found = Some(found);
                cx.notify();
            });
        })
        .detach();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = ws(&self.state, cx)
            && let Err(e) = manifest::save(&w.store, &self.manifest)
        {
            self.state.update(cx, |s, cx| {
                s.toast(format!("{e:#}"), true);
                cx.notify();
            });
        }
        cx.notify();
    }

    fn save_inputs(&mut self, cx: &mut Context<Self>) {
        let note = self.note.read(cx).value().trim().to_string();
        if let Some(code) = self.open {
            let c = self.manifest.choice_in_mut(self.scope, code);
            if c.note != note {
                c.note = note;
                self.save(cx);
            }
        }
        if let Some(i) = self.scope
            && i < self.manifest.projects.len()
        {
            let name = self.name.read(cx).value().trim().to_string();
            let folders: Vec<String> = self.folder.read(cx).value().split(',').map(|s| s.trim().replace('\\', "/")).filter(|s| !s.is_empty()).collect();
            let p = &mut self.manifest.projects[i];
            if (!name.is_empty() && p.name != name) || p.paths != folders {
                if !name.is_empty() {
                    p.name = name;
                }
                p.paths = folders;
                self.save(cx);
            }
        }
    }

    fn select_scope(&mut self, scope: Scope, cx: &mut Context<Self>) {
        self.save_inputs(cx);
        self.scope = scope;
        self.open = None;
        self.pick = self.manifest.scope_presets(scope).to_vec();
        self.load_inputs = true;
        cx.notify();
    }

    fn apply_presets(&mut self, cx: &mut Context<Self>) {
        let presets = self.pick.clone();
        self.manifest.set_presets(self.scope, &presets);
        let names: Vec<String> = presets.iter().map(|p| t(p.key())).collect();
        if let Some(w) = ws(&self.state, cx) {
            report(&self.state, manifest::save(&w.store, &self.manifest), Some(tf("rules.applied", &[("preset", &names.join(", "))])), cx);
        }
        cx.notify();
    }

    fn remove_manifest(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = ws(&self.state, cx) {
            report(&self.state, manifest::clear(&w.store), Some(t("rules.removed")), cx);
        }
        self.manifest = Manifest::default();
        self.scope = None;
        self.pick = self.suggested.clone();
        cx.notify();
    }

    fn add_project(&mut self, name: &str, path: &str, presets: Vec<Preset>, cx: &mut Context<Self>) {
        let taken: Vec<String> = self.manifest.projects.iter().map(|p| p.id.clone()).collect();
        self.manifest.projects.push(Project::new(name, path, presets, &taken));
        let i = self.manifest.projects.len() - 1;
        self.save(cx);
        self.select_scope(Some(i), cx);
    }

    fn delete_project(&mut self, i: usize, cx: &mut Context<Self>) {
        if i < self.manifest.projects.len() {
            self.manifest.projects.remove(i);
            self.save(cx);
        }
        self.select_scope(None, cx);
    }

    // ---- rendering --------------------------------------------------------

    fn rule_card(&self, code_str: &'static str, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let rule = manifest::rule(code_str).expect("catalog rule");
        let scope = self.scope;
        let choice = self.manifest.choice_in(scope, code_str);
        let open = self.open == Some(code_str);
        card(cx)
            .when(!choice.enabled, |d| d.opacity(0.75))
            .child(
                row()
                    .p(px(14.))
                    .gap(px(12.))
                    .items_start()
                    .child(div().pt(px(2.)).child(Switch::new(SharedString::from(format!("sw-{code_str}"))).checked(choice.enabled).on_click(cx.listener(
                        move |this, checked: &bool, _, cx| {
                            this.manifest.choice_in_mut(scope, code_str).enabled = *checked;
                            this.save(cx);
                        },
                    ))))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .gap(px(4.))
                            .child(
                                row()
                                    .gap(px(8.))
                                    .flex_wrap()
                                    .child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(rule.title))
                                    .child(code(rule.code, cx))
                                    .when(!choice.enabled, |d| d.child(tag(t("rules.off"), Tone::Neutral, cx))),
                            )
                            .child(div().text_size(px(12.5)).text_color(p.muted).child(rule.summary)),
                    )
                    .child(
                        segmented(cx)
                            .child(
                                seg(SharedString::from(format!("req-{code_str}")), t("rules.required"), choice.level == Level::Required, cx)
                                    .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("rules.required_hint")).build(w, cx))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.manifest.choice_in_mut(scope, code_str).level = Level::Required;
                                        this.save(cx);
                                    })),
                            )
                            .child(
                                seg(SharedString::from(format!("rec-{code_str}")), t("rules.recommended"), choice.level == Level::Recommended, cx)
                                    .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("rules.recommended_hint")).build(w, cx))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        this.manifest.choice_in_mut(scope, code_str).level = Level::Recommended;
                                        this.save(cx);
                                    })),
                            ),
                    ),
            )
            .child(
                div()
                    .id(SharedString::from(format!("exp-{code_str}")))
                    .px(px(14.))
                    .py(px(8.))
                    .border_t_1()
                    .border_color(p.border)
                    .cursor_pointer()
                    .hover(|s| s.bg(p.hover))
                    .when(!open, |d| d.rounded_b(px(10.)))
                    .child(
                        row()
                            .gap(px(6.))
                            .text_size(px(12.))
                            .text_color(p.muted)
                            .child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 13., p.muted))
                            .child(t("rules.instructions"))
                            .when(!choice.note.trim().is_empty() && !open, |d| d.child(tag(t("rules.has_note"), Tone::Neutral, cx))),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.save_inputs(cx);
                        this.open = if this.open == Some(code_str) { None } else { Some(code_str) };
                        this.load_inputs = true;
                        cx.notify();
                    })),
            )
            .when(open, |d| {
                d.child(
                    col()
                        .px(px(14.))
                        .pb(px(14.))
                        .gap(px(8.))
                        .child(div().text_size(px(12.5)).text_color(p.fg).line_height(px(19.)).child(rule.instructions))
                        .child(field(t("rules.note"), text_field(&self.note, false, cx), cx)),
                )
            })
            .into_any_element()
    }

    fn preset_picker(&self, apply_label: String, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let changed = self.pick != self.manifest.scope_presets(self.scope);
        card(cx)
            .p(px(16.))
            .gap(px(12.))
            .child(row().justify_between().child(div().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(t("rules.preset"))).child(muted(t("rules.preset_hint"), cx)))
            .child(div().grid().grid_cols(2).gap(px(10.)).children(Preset::ALL.iter().map(|&pr| {
                let sel = self.pick.contains(&pr);
                hit(SharedString::from(format!("preset-{pr:?}")))
                    .p(px(12.))
                    .rounded(px(9.))
                    .border_1()
                    .border_color(if sel { p.accent } else { p.border })
                    .when(sel, |d| d.bg(p.accent_soft))
                    .cursor_pointer()
                    .hover(|s| s.border_color(p.accent))
                    .child(
                        row()
                            .items_start()
                            .gap(px(10.))
                            .child(
                                div()
                                    .mt(px(1.))
                                    .size(px(16.))
                                    .flex_none()
                                    .rounded(px(4.))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .when(sel, |d| d.bg(p.accent).child(ico(IconName::Check, 11., p.accent_fg)))
                                    .when(!sel, |d| d.border_1().border_color(p.line_strong)),
                            )
                            .child(
                                col()
                                    .flex_1()
                                    .min_w_0()
                                    .gap(px(4.))
                                    .child(
                                        row()
                                            .gap(px(6.))
                                            .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t(pr.key())))
                                            .when(self.suggested.contains(&pr), |d| d.child(tag(t("rules.suggested"), Tone::Accent, cx))),
                                    )
                                    .child(div().text_size(px(11.5)).text_color(p.muted).child(t(&format!("{}.desc", pr.key())))),
                            ),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(i) = this.pick.iter().position(|x| *x == pr) {
                            this.pick.remove(i);
                        } else {
                            this.pick.push(pr);
                        }
                        cx.notify();
                    }))
            })))
            .child(
                row()
                    .gap(px(10.))
                    .child(
                        btn("apply-preset", apply_label, if changed { Btn::Primary } else { Btn::Secondary }, false, cx)
                            .when(!self.pick.is_empty() || self.manifest.in_use(), |d| d.on_click(cx.listener(|this, _, _, cx| this.apply_presets(cx)))),
                    )
                    .when(self.manifest.in_use(), |d| d.child(muted(t("rules.apply_warning"), cx))),
            )
            .into_any_element()
    }

    fn suggestions(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let found = self.found.as_ref()?;
        if found.is_empty() {
            return None;
        }
        let p = pal(cx);
        let mut c = card(cx).p(px(16.)).gap(px(10.)).child(
            row()
                .gap(px(8.))
                .child(ico(IconName::FolderSearch, 14., p.accent_text))
                .child(div().flex_1().text_size(px(13.5)).font_weight(FontWeight::SEMIBOLD).child(t("rules.found_title")))
                .child(btn("dismiss-found", t("rules.dismiss"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.found = None;
                    cx.notify();
                }))),
        );
        c = c.child(muted(t("rules.found_hint"), cx));
        for (i, s) in found.iter().enumerate() {
            let s2 = s.clone();
            c = c.child(
                row()
                    .gap(px(10.))
                    .py(px(4.))
                    .child(col().flex_1().min_w_0().gap(px(2.)).child(row().gap(px(8.)).child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).child(s.name.clone())).child(code(s.path.clone(), cx))).child(muted(s.markers.join(", "), cx)))
                    .child(row().gap(px(4.)).children(s.presets.iter().map(|pr| tag(t(pr.key()), Tone::Neutral, cx))))
                    .child(btn(("add-found", i), t("rules.add"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(f) = this.found.as_mut() {
                            f.retain(|x| x.path != s2.path);
                        }
                        this.add_project(&s2.name, &s2.path, s2.presets.clone(), cx);
                    }))),
            );
        }
        Some(c.into_any_element())
    }

    fn scopes(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut list = col().w(px(240.)).h_full().flex_none().p(px(8.)).gap(px(1.)).border_r_1().border_color(p.border);
        let item = |id: SharedString, title: String, sub: String, sel: bool, count: usize, cx: &mut Context<Self>, scope: Scope| {
            clickable(id, sel, cx)
                .px(px(10.))
                .py(px(8.))
                .child(
                    col()
                        .gap(px(2.))
                        .child(row().gap(px(8.)).child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(title)).child(div().text_size(px(12.)).text_color(p.fg3).child(count.to_string())))
                        .when(!sub.is_empty(), |d| d.child(div().text_size(px(11.5)).text_color(p.fg3).truncate().child(sub))),
                )
                .on_click(cx.listener(move |this, _, _, cx| this.select_scope(scope, cx)))
        };
        let ws_title = if self.manifest.projects.is_empty() { t("rules.whole_workspace") } else { t("rules.rest_of_workspace") };
        let ws_sub = self.manifest.presets.iter().map(|p| t(p.key())).collect::<Vec<_>>().join(", ");
        list = list.child(div().px(px(10.)).pt(px(6.)).pb(px(4.)).child(section_label(t("rules.scopes"), cx)));
        list = list.child(item("scope-ws".into(), ws_title, ws_sub, self.scope.is_none(), self.manifest.active_count_in(None), cx, None));
        for (i, pr) in self.manifest.projects.iter().enumerate() {
            let sub = if pr.paths.is_empty() { t("rules.no_folder") } else { pr.paths.join(", ") };
            list = list.child(item(SharedString::from(format!("scope-{i}")), pr.name.clone(), sub, self.scope == Some(i), self.manifest.active_count_in(Some(i)), cx, Some(i)));
        }
        list = list.child(
            col()
                .pt(px(8.))
                .gap(px(4.))
                .child(btn_icon("add-project", IconName::Plus, t("rules.add_project"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    let name = t("rules.new_project");
                    this.add_project(&name, "", vec![], cx);
                })))
                .child(
                    btn_icon("find-projects", IconName::FolderSearch, if self.scanning { t("rules.scanning") } else { t("rules.find_projects") }, Btn::Ghost, true, cx)
                        .on_click(cx.listener(|this, _, _, cx| this.find_projects(cx))),
                ),
        );
        list.into_any_element()
    }

    fn scope_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        if self.load_inputs {
            self.load_inputs = false;
            let note = self.open.map(|c| self.manifest.choice_in(self.scope, c).note).unwrap_or_default();
            let (name, folders) = self.scope.and_then(|i| self.manifest.projects.get(i)).map(|p| (p.name.clone(), p.paths.join(", "))).unwrap_or_default();
            self.note.update(cx, |s, cx| s.set_value(note, window, cx));
            self.name.update(cx, |s, cx| s.set_value(name, window, cx));
            self.folder.update(cx, |s, cx| s.set_value(folders, window, cx));
        }
        let p = pal(cx);
        let mut body = col().max_w(px(900.)).w_full().mx_auto().p(px(24.)).gap(px(10.));
        if let Some(s) = self.suggestions(cx) {
            body = body.child(s);
        }
        if let Some(i) = self.scope
            && i < self.manifest.projects.len()
        {
            let name_focused = is_focused(&self.name, window, cx);
            let folder_focused = is_focused(&self.folder, window, cx);
            body = body.child(
                card(cx)
                    .p(px(16.))
                    .gap(px(12.))
                    .child(
                        row()
                            .gap(px(12.))
                            .items_end()
                            .child(div().flex_1().child(field(t("rules.project_name"), text_field(&self.name, name_focused, cx), cx)))
                            .child(div().flex_1().child(field(t("rules.project_folder"), text_field(&self.folder, folder_focused, cx), cx)))
                            .child(btn("del-project", t("rules.remove_project"), Btn::Danger, false, cx).on_click(cx.listener(move |this, _, _, cx| this.delete_project(i, cx)))),
                    )
                    .child(muted(t("rules.project_hint"), cx)),
            );
        }
        let apply = if self.manifest.scope_presets(self.scope).is_empty() { t("rules.use_presets") } else { t("rules.apply") };
        body = body.child(self.preset_picker(apply, cx));
        let presets = self.manifest.scope_presets(self.scope).to_vec();
        let offered = self.manifest.offered(self.scope);
        if presets.is_empty() && self.manifest.active_count_in(self.scope) == 0 {
            body = body.child(div().pt(px(8.)).child(muted(t("rules.pick_first"), cx)));
        } else {
            for group in Group::ALL {
                if !group.offered(&presets) {
                    continue;
                }
                let codes: Vec<&'static str> = offered.iter().filter(|r| r.group == group).map(|r| r.code).collect();
                if codes.is_empty() {
                    continue;
                }
                body = body.child(div().pt(px(8.)).child(section_label(t(group.key()), cx)));
                for c in codes {
                    body = body.child(self.rule_card(c, cx));
                }
            }
        }
        let _ = p;
        scroll("rules").flex_1().min_w_0().h_full().child(body).into_any_element()
    }

    /// First visit: no manifest yet.
    fn intro(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut body = col().max_w(px(900.)).w_full().mx_auto().p(px(24.)).gap(px(12.));
        body = body.child(
            col()
                .gap(px(6.))
                .pb(px(4.))
                .child(row().gap(px(8.)).child(ico(IconName::FileText, 16., p.accent_text)).child(div().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("rules.intro_title"))))
                .child(muted(t("rules.intro_hint"), cx)),
        );
        if let Some(s) = self.suggestions(cx) {
            body = body.child(s);
        }
        body = body.child(self.preset_picker(t("rules.use_presets"), cx));
        body = body.child(
            row()
                .gap(px(8.))
                .child(muted(t("rules.monorepo_hint"), cx))
                .child(btn_icon("find-projects-intro", IconName::FolderSearch, if self.scanning { t("rules.scanning") } else { t("rules.find_projects") }, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.find_projects(cx)))),
        );
        let _ = window;
        scroll("rules-intro").size_full().child(body).into_any_element()
    }
}

impl Render for ManifestPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let in_use = self.manifest.in_use();
        let active = self.manifest.active_count();
        let actions = row()
            .gap(px(8.))
            .when(in_use, |d| {
                d.child(muted(tf("rules.active", &[("n", &active.to_string())]), cx))
                    .child(code(".cosmo/manifest.md", cx))
                    .child(btn("remove-manifest", t("rules.remove"), Btn::Ghost, false, cx).on_click(cx.listener(|this, _, _, cx| this.remove_manifest(cx))))
            })
            .when(!in_use, |d| d.child(muted(t("rules.none"), cx)))
            .into_any_element();
        let body = if in_use {
            let scopes = self.scopes(cx);
            let editor = self.scope_editor(window, cx);
            row().size_full().items_start().child(scopes).child(editor).into_any_element()
        } else {
            self.intro(window, cx)
        };
        page("manifest", t("project.manifest"), actions, body, cx)
    }
}
