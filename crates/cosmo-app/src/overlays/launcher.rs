//! New task (Ctrl+N): type the task, pick an agent (model, effort) or a
//! crew, the access mode and where it runs (new worktree or the current
//! branch), Ctrl+Enter starts it. Everything is in this one launcher.
//! As New session it starts a plain session: no task brief, the text is
//! optional (the agent's first message), like opening the agent in a
//! terminal. Started from a worktree row it runs in that worktree.

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::state::{AppState, LaunchOpts};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::crew::{self, Crew, Seat};
use cosmo_core::orchestrator::RunSpec;
use cosmo_core::providers::models::ModelEntry;
use cosmo_core::providers::{AgentKind, Effort, Permission, detect};
use cosmo_core::tasks::Placement;
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;

pub enum LauncherEvent {
    Done,
}

impl EventEmitter<LauncherEvent> for Launcher {}

#[derive(Clone, PartialEq)]
enum Pick {
    Agent(AgentKind),
    Crew(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Menu {
    Model,
    Effort,
}

pub struct Launcher {
    state: Entity<AppState>,
    input: Entity<InputState>,
    crews: Vec<Crew>,
    pick: Pick,
    model: String,
    effort: Effort,
    access: Permission,
    worktree: bool,
    menu: Option<Menu>,
    /// Keyboard row in the list.
    cursor: usize,
    /// Local branches (read once, off the UI thread): the worktree preview
    /// names the branch the run will really get.
    branches: Vec<String>,
    /// A plain session (see the module docs).
    session: bool,
    /// Run in this folder; its branch once read.
    cwd: Option<std::path::PathBuf>,
    cwd_branch: Option<String>,
    _subs: Vec<Subscription>,
}

impl Launcher {
    pub fn new(state: Entity<AppState>, opts: LaunchOpts, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let placeholder = t(if opts.session { "session.placeholder" } else { "task.placeholder" });
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(placeholder).default_value(opts.prefill.clone()));
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::PressEnter { secondary: true, .. } => this.start(cx),
            InputEvent::PressEnter { .. } => this.start(cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        });
        let s = state.read(cx);
        let crews = s.ws.as_ref().map(|w| crew::load(&w.store)).unwrap_or_default();
        crate::ui::note_crews(&crews);
        let agent = opts.agent.unwrap_or(s.config.default_agent);
        let prov = s.config.provider(agent);
        let pick = match &opts.crew {
            Some(id) if crews.iter().any(|c| &c.id == id) => Pick::Crew(id.clone()),
            _ => Pick::Agent(agent),
        };
        let (access, worktree) = (s.prefs.access, s.prefs.new_worktree && s.ws.as_ref().is_some_and(|w| w.is_git()));
        if let Some(root) = s.ws.as_ref().filter(|w| w.is_git()).map(|w| w.root.clone()) {
            let job = blocking(cx, move || cosmo_core::git::branches(&root));
            cx.spawn(async move |this, cx| {
                if let Some(branches) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.branches = branches;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        if let Some(dir) = opts.cwd.clone() {
            let job = blocking(cx, move || cosmo_core::git::current_branch(&dir));
            cx.spawn(async move |this, cx| {
                if let Some(b) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.cwd_branch = b;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        // Model lists older than a day are asked from the CLIs again.
        state.update(cx, |s, cx| s.refresh_models(None, false, cx));
        Self {
            state,
            input,
            crews,
            pick,
            model: prov.default_model,
            effort: prov.default_effort,
            access,
            worktree,
            menu: None,
            cursor: 0,
            branches: vec![],
            session: opts.session,
            cwd: opts.cwd,
            cwd_branch: None,
            _subs: vec![sub],
        }
    }

    /// The title a run gets from the typed text (its first line).
    fn title_of(text: &str) -> String {
        text.trim().lines().next().unwrap_or_default().chars().take(80).collect()
    }

    pub fn focus_target(&self, cx: &App) -> FocusHandle {
        self.input.read(cx).focus_handle(cx)
    }

    /// The agents this menu offers: installed ones not switched off in
    /// Settings (`agent_picker::enabled_agents`), and the one picked now.
    fn installed(&self, cx: &App) -> Vec<AgentKind> {
        let mut v = crate::ui::agent_picker::enabled_agents(&self.state.read(cx).config);
        if let Pick::Agent(k) = &self.pick
            && !v.contains(k)
            && detect::installed(*k) == Some(true)
        {
            v.insert(0, *k);
        }
        v
    }

    fn missing() -> Vec<AgentKind> {
        AgentKind::all().filter(|k| detect::installed(*k) == Some(false) && k.spec().available_here()).take(4).collect()
    }

    fn pick_agent(&mut self, k: AgentKind, cx: &mut Context<Self>) {
        if self.pick != Pick::Agent(k) {
            let prov = self.state.read(cx).config.provider(k);
            self.model = prov.default_model;
            self.effort = prov.default_effort;
        }
        self.pick = Pick::Agent(k);
        cx.notify();
    }

    fn start(&mut self, cx: &mut Context<Self>) {
        let text = self.input.read(cx).value().trim().to_string();
        if text.is_empty() && !self.session {
            return;
        }
        let title = match &self.pick {
            _ if !text.is_empty() => Self::title_of(&text),
            Pick::Agent(k) => tf("session.title", &[("agent", k.label())]),
            Pick::Crew(id) => self.crews.iter().find(|c| &c.id == id).map(|c| c.name.clone()).unwrap_or_default(),
        };
        let placement = if self.worktree { Placement::Worktree } else { Placement::Main };
        let (seat, crew_id) = match &self.pick {
            Pick::Agent(k) => (Seat { role: "agent".into(), agent: *k, model: self.model.clone(), effort: self.effort, permission: self.access, instructions: String::new() }, None),
            Pick::Crew(id) => match self.crews.iter().find(|c| &c.id == id) {
                Some(c) => {
                    let mut lead = c.leader.clone();
                    if lead.permission == Permission::Inherit || lead.permission == Permission::Cli {
                        lead.permission = self.access;
                    }
                    (lead, Some(c.id.clone()))
                }
                None => return,
            },
        };
        let (agent, model, effort, worktree) = (seat.agent, self.model.clone(), self.effort, self.worktree);
        let is_agent = matches!(self.pick, Pick::Agent(_));
        // A crew's leader needs the brief (its members, the protocol).
        let plain = self.session && is_agent;
        let cwd = self.cwd.clone();
        self.state.update(cx, |s, cx| {
            // Remember the choices for next time.
            if is_agent {
                s.config.default_agent = agent;
                let p = s.config.provider_mut(agent);
                p.default_model = model;
                p.default_effort = effort;
                s.save_config();
            }
            s.prefs.access = self.access;
            s.prefs.new_worktree = worktree;
            s.save_prefs();
            s.start_run(RunSpec { title, prompt: text, seat, crew_id, task_id: None, placement, cwd, parent: None, is_leader: true, plain });
            cx.notify();
        });
        cx.emit(LauncherEvent::Done);
    }

    fn key(&mut self, ev: &KeyDownEvent, cx: &mut Context<Self>) {
        let rows: Vec<Pick> = self.installed(cx).into_iter().map(Pick::Agent).chain(self.crews.iter().map(|c| Pick::Crew(c.id.clone()))).collect();
        match ev.keystroke.key.as_str() {
            "escape" => {
                if self.menu.take().is_none() {
                    cx.emit(LauncherEvent::Done);
                }
                cx.notify();
            }
            "down" | "up" if !rows.is_empty() => {
                let cur = rows.iter().position(|r| *r == self.pick).unwrap_or(0);
                let next = if ev.keystroke.key == "down" { (cur + 1) % rows.len() } else { (cur + rows.len() - 1) % rows.len() };
                match rows[next].clone() {
                    Pick::Agent(k) => self.pick_agent(k, cx),
                    p => {
                        self.pick = p;
                        cx.notify();
                    }
                }
                self.cursor = next;
            }
            _ => {}
        }
    }

    fn agent_row(&self, k: AgentKind, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let sel = self.pick == Pick::Agent(k);
        let prov = self.state.read(cx).config.provider(k);
        let meta = {
            let model = if prov.default_model == "default" { String::new() } else { prov.model_label(&prov.default_model) };
            let effort = if prov.default_effort == Effort::Default { String::new() } else { t(prov.default_effort.key()) };
            [model, effort].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" \u{b7} ")
        };
        let mut r = hit(SharedString::from(format!("la-{}", k.id())))
            .h(px(36.))
            .mx(px(8.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .cursor_pointer()
            .when(sel, |d| d.bg(p.sel))
            .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
            .child(div().size(px(20.)).flex().items_center().justify_center().child(agent_glyph(k, 18., cx)))
            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(k.label()))
            .on_click(cx.listener(move |this, _, _, cx| this.pick_agent(k, cx)));
        if sel {
            let takes_model = k.spec().model_flag.is_some();
            let takes_effort = k.spec().effort.is_some();
            let model_label = if self.model == "default" || self.model.is_empty() { t("picker.default") } else { prov.model_label(&self.model) };
            let effort_label = if self.effort == Effort::Default { t("picker.default") } else { t(self.effort.key()) };
            if takes_model {
                r = r.child(col().child(self.menu_chip("la-model", model_label, None, Menu::Model, cx)).when(self.menu == Some(Menu::Model), |d| d.child(self.model_menu(k, cx))));
            }
            if takes_effort {
                r = r.child(col().child(self.menu_chip("la-effort", effort_label, Some(IconName::Gauge), Menu::Effort, cx)).when(self.menu == Some(Menu::Effort), |d| d.child(self.effort_menu(cx))));
            }
        } else {
            r = r.child(div().text_size(px(12.)).text_color(p.fg3).child(meta));
        }
        r.into_any_element()
    }

    fn menu_chip(&self, id: &'static str, label: String, lead: Option<IconName>, which: Menu, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        div()
            .id(id)
            .h(px(24.))
            .px(px(8.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(6.))
            .rounded(px(6.))
            .bg(if p.dark { p.bg_sunk } else { p.sheet })
            .border_1().border_color(p.line)
            .text_size(px(12.))
            .font_weight(FontWeight::MEDIUM)
            .text_color(p.fg2)
            .cursor_pointer()
            .when_some(lead, |d, n| d.child(ico(n, 12., p.fg3)))
            .child(label)
            .child(ico(IconName::ChevronDown, 12., p.fg4))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.menu = if this.menu == Some(which) { None } else { Some(which) };
                cx.stop_propagation();
                cx.notify();
            }))
            .into_any_element()
    }

    fn model_menu(&self, k: AgentKind, cx: &mut Context<Self>) -> AnyElement {
        let prov = self.state.read(cx).config.provider(k);
        let mut models = vec![ModelEntry::new("default", t("picker.default"))];
        models.extend(prov.model_choices());
        if !self.model.is_empty() && !models.iter().any(|m| m.id == self.model) {
            models.push(ModelEntry::new(self.model.clone(), prov.model_label(&self.model)));
        }
        let items = models
            .into_iter()
            .map(|m| {
                let sel = self.model == m.id;
                let id = m.id.clone();
                menu_item(SharedString::from(format!("lm-{}", m.id)), m.label, sel, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.model = id.clone();
                        this.menu = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        menu(items, cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        }), cx)
        .into_any_element()
    }

    fn effort_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let items = Effort::ALL
            .iter()
            .map(|&e| {
                let label = if e == Effort::Default { t("picker.default") } else { t(e.key()) };
                menu_item(SharedString::from(format!("le-{e:?}")), label, self.effort == e, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.effort = e;
                        this.menu = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        menu_w(items, 160., cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        }), cx)
        .into_any_element()
    }
}

impl Render for Launcher {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let text = self.input.read(cx).value().to_string();
        // The branch the run gets (`cosmo/<slug of the title>`, unique).
        let branch = match (&self.cwd, &self.pick) {
            (Some(_), _) => self.cwd_branch.clone().unwrap_or_default(),
            (None, _) if !text.trim().is_empty() => cosmo_core::worktrees::task_branch_name(&Self::title_of(&text), &self.branches),
            (None, Pick::Agent(k)) if self.session => cosmo_core::worktrees::task_branch_name(&tf("session.title", &[("agent", k.label())]), &self.branches),
            _ => String::new(),
        };
        let in_folder = self.cwd.is_some();
        let mut list = col().py(px(4.));
        let installed = self.installed(cx);
        list = list.child(menu_label(t("task.agents"), cx));
        if installed.is_empty() {
            list = list.child(div().px(px(20.)).py(px(8.)).text_size(px(13.)).text_color(p.fg3).child(t("task.no_agents")));
        }
        for k in installed {
            list = list.child(self.agent_row(k, cx));
        }
        if !self.crews.is_empty() {
            list = list.child(menu_label(t("task.crews"), cx));
            for c in self.crews.clone() {
                let sel = self.pick == Pick::Crew(c.id.clone());
                let id = c.id.clone();
                let glyphs = row().gap(px(6.)).children(std::iter::once(&c.leader).chain(c.members.iter()).take(3).map(|s| agent_glyph(s.agent, 14., cx)));
                list = list.child(
                    hit(SharedString::from(format!("lc-{}", c.id)))
                        .h(px(36.))
                        .mx(px(8.))
                        .px(px(12.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(12.))
                        .rounded(px(8.))
                        .cursor_pointer()
                        .when(sel, |d| d.bg(p.sel))
                        .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                        .child(crew_glyph(c.badge(), 20., cx))
                        .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(c.name.clone()))
                        .child(glyphs)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.pick = Pick::Crew(id.clone());
                            cx.notify();
                        })),
                );
            }
        }
        let missing = Self::missing();
        if !missing.is_empty() {
            list = list.child(menu_label(t("task.not_installed"), cx));
            for k in missing {
                let url = k.spec().homepage.to_string();
                let tip = crate::ui::agent_picker::install_tip(k);
                list = list.child(
                    div()
                        .id(SharedString::from(format!("lmiss-{}", k.id())))
                        .h(px(36.))
                        .mx(px(8.))
                        .px(px(12.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(12.))
                        .rounded(px(8.))
                        .text_color(p.fg3)
                        .child(div().size(px(20.)).flex().items_center().justify_center().opacity(0.85).child(agent_glyph(k, 18., cx)))
                        .child(div().flex_1().text_size(px(13.)).child(k.label()))
                        .child(
                            row()
                                .id(SharedString::from(format!("linst-{}", k.id())))
                                .gap(px(6.))
                                .px(px(6.))
                                .h(px(24.))
                                .rounded(px(6.))
                                .cursor_pointer()
                                .text_size(px(12.))
                                .text_color(p.fg2)
                                .hover(|s| s.bg(p.hover))
                                .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
                                .child(ico(IconName::Download, 12., p.fg3))
                                .child(t("task.install"))
                                .on_click(move |_, _, cx| cx.open_url(&url)),
                        ),
                );
            }
        }
        let is_git = self.state.read(cx).ws.as_ref().is_some_and(|w| w.is_git());
        let access = row().p(px(2.)).gap(px(2.)).rounded(px(8.)).bg(p.bg_sunk).border_1().border_color(p.line).children(
            [(Permission::Cli, "access.default", None), (Permission::Auto, "access.accept_edits", Some(IconName::Shield)), (Permission::Full, "access.full", None)].into_iter().map(|(perm, key, lead)| {
                seg_icon(SharedString::from(key), lead, t(key), self.access == perm, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.access = perm;
                    cx.notify();
                }))
            }),
        );
        let place = row()
            .p(px(2.))
            .gap(px(2.))
            .rounded(px(8.))
            .bg(p.bg_sunk)
            .border_1().border_color(p.line)
            .child(seg_icon("pl-wt", Some(IconName::GitBranch), t("task.new_worktree"), self.worktree, cx).on_click(cx.listener(move |this, _, _, cx| {
                if is_git {
                    this.worktree = true;
                    cx.notify();
                }
            })))
            .child(seg("pl-main", t("task.current_branch"), !self.worktree, cx).on_click(cx.listener(|this, _, _, cx| {
                this.worktree = false;
                cx.notify();
            })));
        let can_start = self.session || !text.trim().is_empty();
        let start = btn("la-start", t(if self.session { "session.start" } else { "task.start" }), Btn::Primary, false, cx)
            .when(!can_start, |d| d.opacity(0.6))
            .child(div().text_size(px(11.)).font_weight(FontWeight::MEDIUM).opacity(0.75).child("Ctrl \u{21b5}"))
            .on_click(cx.listener(|this, _, _, cx| this.start(cx)));
        let focused = is_focused(&self.input, window, cx);
        let _ = focused;
        modal(cx)
            .id("launcher")
            .w(px(760.))
            .max_h(px(640.))
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| this.key(ev, cx)))
            .child(
                row()
                    .h(px(60.))
                    .flex_none()
                    .px(px(20.))
                    .gap(px(12.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(ico(if self.session { IconName::SquareTerminal } else { IconName::Sparkles }, 16., p.accent_text))
                    .child(div().flex_1().child(Input::new(&self.input).appearance(false).large()))
                    .child(icon_button_sized("la-attach", IconName::Paperclip, t("chat.attach"), 28., 14., cx).on_click(cx.listener(|this, _, window, cx| {
                        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: None });
                        let input = this.input.clone();
                        cx.spawn_in(window, async move |_, cx| {
                            if let Ok(Ok(Some(paths))) = rx.await {
                                let _ = input.update_in(cx, |s, window, cx| {
                                    let mut v = s.value().to_string();
                                    for p in paths {
                                        v.push_str(&format!(" @{}", p.to_string_lossy()));
                                    }
                                    s.set_value(v, window, cx);
                                });
                            }
                        })
                        .detach();
                    }))),
            )
            .child(div().id("la-list").flex_1().min_h_0().overflow_y_scrollbar().child(list))
            .child(
                row()
                    .flex_none()
                    .gap(px(8.))
                    .px(px(16.))
                    .py(px(12.))
                    .border_t_1()
                    .border_color(p.line)
                    .child(access)
                    .when(is_git && !in_folder, |d| d.child(place))
                    .when(is_git && (self.worktree || in_folder) && !branch.is_empty(), |d| {
                        d.child(row().min_w_0().flex_shrink(1.).gap(px(6.)).ml(px(4.)).font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg3).child(ico(IconName::GitBranch, 12., p.fg3)).child(div().truncate().child(branch)))
                    })
                    .child(div().flex_1())
                    .child(start),
            )
    }
}
