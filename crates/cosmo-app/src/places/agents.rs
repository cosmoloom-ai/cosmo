//! Agents: every session (running first, then recent), the tasks, the
//! activity log, the crews and the agent catalogue, with New session. A
//! session row opens the session; a crew row opens the crew editor, its
//! Start the launcher with the crew; an installed agent's Start opens New
//! session with that agent. Below the sessions, one message goes to every
//! running session (or a crew's): each gets it as the user's message.

#[path = "agents_history.rs"]
mod history;

use super::activity::ActivityView;
use super::tasks::TasksView;
use crate::agents::{access_label, agent_line, state_label};
use crate::state::{AppState, HubTab, LaunchOpts, Place, UiRequest};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::crew::{self, Crew, Workplace};
use cosmo_core::events::Domain;
use cosmo_core::model::{ago, now};
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::providers::{AgentKind, Level, detect};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;

pub struct AgentsPlace {
    state: Entity<AppState>,
    crews: Vec<Crew>,
    crews_rev: u64,
    tasks: Option<Entity<TasksView>>,
    activity: Option<Entity<ActivityView>>,
    history: Option<Entity<history::HistoryView>>,
    usage: Option<Entity<history::UsageView>>,
    automations: Option<Entity<super::automations::AutomationsView>>,
    /// The message for every running session (made on first show).
    broadcast: Option<Entity<InputState>>,
    /// Only this crew's running sessions get it.
    bc_crew: Option<String>,
    bc_menu: bool,
    /// Always this tab (the board in a pop-out window).
    fixed: Option<HubTab>,
    _subs: Vec<Subscription>,
}

/// "45s", "12m", "2h 5m".
fn duration(secs: i64) -> String {
    let s = secs.max(0);
    match s {
        0..=59 => format!("{s}s"),
        60..=3599 => format!("{}m", s / 60),
        _ => format!("{}h {}m", s / 3600, (s % 3600) / 60),
    }
}

impl AgentsPlace {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, _, cx| {
            this.reload_crews(cx);
            cx.notify();
        });
        let mut this = Self { state, crews: vec![], crews_rev: u64::MAX, tasks: None, activity: None, history: None, usage: None, automations: None, broadcast: None, bc_crew: None, bc_menu: false, fixed: None, _subs: vec![sub] };
        this.reload_crews(cx);
        this
    }

    fn reload_crews(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let rev = s.domain(Domain::Crews).wrapping_add(s.revision);
        if rev == self.crews_rev {
            return;
        }
        self.crews_rev = rev;
        self.crews = s.ws.as_ref().map(|w| crew::load(&w.store)).unwrap_or_default();
        crate::ui::note_crews(&self.crews);
    }

    /// The board (Agents › Sessions) for a window of its own
    /// (dashboard pop-out): it stays on Sessions whatever the main window shows.
    pub fn board(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self::new(state, cx);
        this.fixed = Some(HubTab::Sessions);
        this
    }

    fn tab(&self, cx: &App) -> HubTab {
        if let Some(t) = self.fixed {
            return t;
        }
        match self.state.read(cx).place {
            Place::Hub(t) => t,
            _ => HubTab::Sessions,
        }
    }

    fn request(&mut self, r: UiRequest, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.request(r);
            cx.notify();
        });
    }

    fn open_run(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.selected_run = Some(id);
            s.place = Place::Agents;
            cx.notify();
        });
    }

    fn session_row(&self, r: &RunInfo, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let id = r.id.clone();
        let crew_lead = r.crew_id.as_deref().filter(|_| r.parent.is_none());
        let glyph = if let Some(crew) = crew_lead { crew_glyph(crate::ui::crew_badge(crew), 16., cx) } else { agent_glyph(r.agent, 16., cx) };
        let elapsed = if r.state.is_live() { duration(now() - r.started) } else { r.ended.map(ago).unwrap_or_default() };
        let who = if r.parent.is_some() { format!("{} \u{b7} {}", r.role, agent_line(r)) } else { agent_line(r) };
        hit(SharedString::from(format!("hub-run-{}", r.id)))
            .h(px(44.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .child(status_dot(Status::of_run(r), cx))
            .child(div().size(px(20.)).flex_none().flex().items_center().justify_center().child(glyph))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(px(13.)).text_color(p.fg).child(r.title.clone()))
                    .child(div().truncate().text_size(px(12.)).text_color(p.fg3).child(format!("{} \u{b7} {who}", state_label(r)))),
            )
            .when_some(r.branch.clone(), |d, b| {
                d.child(row().flex_none().max_w(px(220.)).gap(px(4.)).font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg3).child(ico(IconName::GitBranch, 12., p.fg3)).child(div().truncate().child(b)))
            })
            .when(r.task_id.is_some(), |d| d.child(ico(IconName::ListChecks, 14., p.fg3)))
            .child(div().w(px(52.)).flex_none().text_right().text_size(px(12.)).text_color(p.fg3).child(elapsed))
            .on_click(cx.listener(move |this, _, _, cx| this.open_run(id.clone(), cx)))
            .into_any_element()
    }

    fn sessions(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let runs = self.state.read(cx).runs.clone();
        if runs.is_empty() {
            return col()
                .size_full()
                .child(empty(IconName::MessageSquare, t("hub.no_sessions"), "", cx))
                .into_any_element();
        }
        let (live, done): (Vec<&RunInfo>, Vec<&RunInfo>) = runs.iter().partition(|r| r.state.is_live());
        let any_live = !live.is_empty();
        let mut list = col().w_full().max_w(px(880.)).mx_auto().p(px(16.)).gap(px(2.));
        for (key, group) in [("hub.live", live), ("hub.recent", done)] {
            if group.is_empty() {
                continue;
            }
            let mut head = row().px(px(12.)).pt(px(12.)).pb(px(4.)).child(div().flex_1().child(section_label(t(key), cx)));
            if key == "hub.live" {
                // Sleep: stop the workspace's agents, keep their conversations.
                head = head.child(btn_icon("hub-sleep", IconName::MoonStar, t("hub.sleep"), Btn::Ghost, true, cx).tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("hub.sleep_tip")).build(w, cx)).on_click(cx.listener(|this, _, _, cx| {
                    this.state.update(cx, |s, cx| {
                        let root = s.ws.as_ref().map(|w| w.root.clone());
                        if let (Some(o), Some(root)) = (s.orch.as_mut(), root) {
                            let n = o.sleep_in(&root);
                            s.toast(tf("hub.slept", &[("n", &n.to_string())]), false);
                        }
                        s.changed();
                        cx.notify();
                    });
                })));
            }
            list = list.child(head);
            for r in group {
                list = list.child(self.session_row(r, cx));
            }
        }
        col()
            .size_full()
            .child(scroll("hub-sessions").flex_1().min_h_0().w_full().child(list))
            .when(any_live, |d| d.child(self.broadcast_bar(window, cx)))
            .into_any_element()
    }

    // ---- message to every running session -------------------------------

    /// The sessions a broadcast reaches now.
    fn bc_targets(&self, cx: &App) -> Vec<String> {
        self.state.read(cx).orch.as_ref().map(|o| o.broadcast_targets(self.bc_crew.as_deref())).unwrap_or_default()
    }

    fn send_broadcast(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(input) = self.broadcast.clone() else { return };
        let text = input.read(cx).value().trim().to_string();
        if text.is_empty() {
            return;
        }
        let crew = self.bc_crew.clone();
        let mut sent = false;
        self.state.update(cx, |s, cx| {
            match s.broadcast(&text, crew.as_deref()) {
                Ok(n) => {
                    s.toast(tf("code.sent_crew", &[("n", &n.to_string())]), false);
                    sent = true;
                }
                Err(e) => s.toast(e.to_string(), true),
            }
            cx.notify();
        });
        if sent {
            input.update(cx, |s, cx| s.set_value("", window, cx));
        }
    }

    fn broadcast_bar(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let input = match self.broadcast.clone() {
            Some(i) => i,
            None => {
                let i = cx.new(|cx| InputState::new(window, cx).placeholder(t("hub.broadcast_placeholder")));
                self._subs.push(cx.subscribe_in(&i, window, |this, _, ev: &InputEvent, window, cx| match ev {
                    InputEvent::PressEnter { .. } => this.send_broadcast(window, cx),
                    InputEvent::Change => cx.notify(),
                    _ => {}
                }));
                self.broadcast = Some(i.clone());
                i
            }
        };
        let p = pal(cx);
        // Running sessions per crew (for the target menu).
        let mut crews: Vec<(String, usize)> = Vec::new();
        for r in self.state.read(cx).runs.iter().filter(|r| r.state.is_live()) {
            if let Some(c) = &r.crew_id {
                match crews.iter_mut().find(|(id, _)| id == c) {
                    Some(slot) => slot.1 += 1,
                    None => crews.push((c.clone(), 1)),
                }
            }
        }
        if self.bc_crew.as_ref().is_some_and(|c| !crews.iter().any(|(id, _)| id == c)) {
            self.bc_crew = None;
        }
        let crew_name = |id: &str, this: &Self| this.crews.iter().find(|c| c.id == id).map(|c| c.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| t("crew.new_name"));
        let n = self.bc_targets(cx).len();
        let all_n = self.state.read(cx).runs.iter().filter(|r| r.state.is_live()).count();
        let target = match &self.bc_crew {
            Some(c) => crew_name(c, self),
            None => t("hub.all_running"),
        };
        let mut picker = col().child(chip("bc-target", target, Some(if self.bc_crew.is_some() { IconName::Users } else { IconName::Bot }), ChipKind::Outline, cx).on_click(cx.listener(|this, _, _, cx| {
            this.bc_menu = !this.bc_menu;
            cx.notify();
        })));
        if self.bc_menu {
            let count = |n: usize, cx: &App| seg_count(n, cx).into_any_element();
            let mut items = vec![menu_row("bc-all", Some(ico(IconName::Bot, 14., p.fg3).into_any_element()), t("hub.all_running"), Some(count(all_n, cx)), self.bc_crew.is_none(), cx)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.bc_crew = None;
                    this.bc_menu = false;
                    cx.notify();
                }))
                .into_any_element()];
            for (id, k) in &crews {
                let pick = id.clone();
                items.push(
                    menu_row(SharedString::from(format!("bc-crew-{id}")), Some(crew_glyph(crate::ui::crew_badge(id), 14., cx)), crew_name(id, self), Some(count(*k, cx)), self.bc_crew.as_ref() == Some(id), cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.bc_crew = Some(pick.clone());
                            this.bc_menu = false;
                            cx.notify();
                        }))
                        .into_any_element(),
                );
            }
            picker = picker.child(menu_w(items, 240., cx.listener(|this, _, _, cx| {
                this.bc_menu = false;
                cx.notify();
            }), cx));
        }
        let has_text = !input.read(cx).value().trim().is_empty();
        let focused = is_focused(&input, window, cx);
        let reach = if n == 1 { t("hub.broadcast_one") } else { tf("hub.broadcast_n", &[("n", &n.to_string())]) };
        let send = btn_icon("bc-send", IconName::Send, t("hub.send"), if has_text { Btn::Primary } else { Btn::Secondary }, false, cx)
            .on_click(cx.listener(|this, _, window, cx| this.send_broadcast(window, cx)));
        div()
            .flex_none()
            .w_full()
            .border_t_1()
            .border_color(p.sheet_line)
            .child(
                col()
                    .w_full()
                    .max_w(px(880.))
                    .mx_auto()
                    .px(px(28.))
                    .pt(px(10.))
                    .pb(px(12.))
                    .gap(px(6.))
                    .child(row().gap(px(8.)).child(picker).child(div().text_size(px(12.)).text_color(p.fg3).child(reach)))
                    .child(row().gap(px(8.)).child(hit("bc-input").flex_1().min_w_0().child(text_field(&input, focused, cx))).child(send)),
            )
            .into_any_element()
    }

    fn crew_row(&self, c: &Crew, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (edit, start) = (c.id.clone(), c.id.clone());
        let glyphs = row().gap(px(6.)).children(std::iter::once(&c.leader).chain(c.members.iter()).take(5).map(|s| agent_glyph(s.agent, 14., cx)));
        let place = if c.workplace == Workplace::Worktree { t("crew.own_worktree") } else { t("crew.workspace") };
        let meta = format!("{} \u{b7} {} \u{b7} {place}", c.leader.agent.label(), tf("crew.parallel", &[("n", &c.limits.max_parallel.to_string())]));
        hit(SharedString::from(format!("hub-crew-{}", c.id)))
            .h(px(52.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .child(crew_glyph(c.badge(), 20., cx))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(px(13.)).text_color(p.fg).child(if c.name.is_empty() { t("crew.new_name") } else { c.name.clone() }))
                    .child(div().truncate().text_size(px(12.)).text_color(p.fg3).child(meta)),
            )
            .child(glyphs)
            .child(btn_icon(SharedString::from(format!("hub-crew-start-{}", c.id)), IconName::Play, t("hub.start"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.request(UiRequest::Launch(LaunchOpts { crew: Some(start.clone()), ..Default::default() }), cx);
            })))
            .on_click(cx.listener(move |this, _, _, cx| this.request(UiRequest::Crew(Some(edit.clone())), cx)))
            .into_any_element()
    }

    fn crews(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.crews.is_empty() {
            return col()
                .size_full()
                .child(empty(IconName::Users, t("crew.empty"), t("crew.empty_hint"), cx))
                .into_any_element();
        }
        let mut list = col().w_full().max_w(px(880.)).mx_auto().p(px(16.)).gap(px(2.));
        for c in self.crews.clone() {
            list = list.child(self.crew_row(&c, cx));
        }
        scroll("hub-crews").size_full().child(list).into_any_element()
    }

    /// Turn an installed agent off in launch menus, or on again (the
    /// "Installed agents" switch).
    fn toggle_agent(&mut self, k: AgentKind, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            let p = s.config.provider_mut(k);
            p.disabled = !p.disabled;
            s.save_config();
            cx.notify();
        });
    }

    /// Install: the agent's install command runs in a terminal in the
    /// workspace; Check again looks for it on PATH once it is done.
    fn install(&mut self, k: AgentKind, cx: &mut Context<Self>) {
        let Some(cmd) = k.spec().install_hint() else {
            cx.open_url(k.spec().homepage);
            return;
        };
        self.state.update(cx, |s, cx| {
            let Some(root) = s.ws.as_ref().map(|w| w.root.clone()) else { return };
            if let Some(id) = s.open_shell_in(&root, &root, Some(cmd)) {
                s.selected_shell = Some(id);
                s.place = Place::Terminal;
                s.toast(tf("agents.installing", &[("agent", k.label())]), false);
            }
            cx.notify();
        });
    }

    fn agent_row(&self, k: AgentKind, installed: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let prov = self.state.read(cx).config.provider(k);
        let disabled = prov.disabled;
        let model = if prov.default_model == "default" || prov.default_model.is_empty() { t("picker.default") } else { prov.model_label(&prov.default_model) };
        let level = t(if k.level() == Level::Deep { "agents.level_deep" } else { "agents.level_terminal" });
        let meta = format!("{level} \u{b7} {model} \u{b7} {}", access_label(prov.default_permission));
        let mut r = hit(SharedString::from(format!("hub-agent-{}", k.id())))
            .h(px(44.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .hover(|s| s.bg(p.hover))
            .child(div().size(px(20.)).flex_none().flex().items_center().justify_center().when(!installed, |d| d.opacity(0.6)).child(agent_glyph(k, 18., cx)))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(px(13.)).text_color(if installed { p.fg } else { p.fg3 }).child(k.label()))
                    .child(div().truncate().text_size(px(12.)).text_color(p.fg3).child(meta)),
            );
        if installed {
            r = r.child(
                row()
                    .id(SharedString::from(format!("hub-agent-on-{}", k.id())))
                    .gap(px(6.))
                    .cursor_pointer()
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("agents.in_menus_tip")).build(w, cx))
                    .child(switch(SharedString::from(format!("hub-agent-sw-{}", k.id())), !disabled, cx))
                    .child(t("agents.in_menus"))
                    .on_click(cx.listener(move |this, _, _, cx| this.toggle_agent(k, cx))),
            );
            if !disabled {
                r = r.child(btn_icon(SharedString::from(format!("hub-agent-start-{}", k.id())), IconName::Plus, t("session.new"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.request(UiRequest::Launch(LaunchOpts { session: true, agent: Some(k), ..Default::default() }), cx);
                })));
            }
        } else {
            let tip = crate::ui::agent_picker::install_tip(k);
            r = r
                .child(
                    btn_icon(SharedString::from(format!("hub-agent-install-{}", k.id())), IconName::Download, t("task.install"), Btn::Ghost, true, cx)
                        .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
                        .on_click(cx.listener(move |this, _, _, cx| this.install(k, cx))),
                )
                .child(btn_icon(SharedString::from(format!("hub-agent-recheck-{}", k.id())), IconName::RefreshCw, t("agents.check_again"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.state.update(cx, |s, cx| {
                        detect::refresh(&s.config);
                        cx.notify();
                    });
                })));
        }
        r.into_any_element()
    }

    fn catalog(&self, cx: &mut Context<Self>) -> AnyElement {
        let mut installed: Vec<AgentKind> = Vec::new();
        let mut others: Vec<AgentKind> = Vec::new();
        for k in detect::listed() {
            if detect::installed(k) == Some(true) {
                installed.push(k);
            } else if k.spec().available_here() {
                others.push(k);
            }
        }
        let total = installed.len() + others.len();
        let mut list = col()
            .w_full()
            .max_w(px(880.))
            .mx_auto()
            .p(px(16.))
            .gap(px(2.))
            .child(div().px(px(12.)).pb(px(8.)).text_size(px(12.)).text_color(pal(cx).fg3).child(tf("hub.installed", &[("n", &installed.len().to_string()), ("total", &total.to_string())])));
        for k in installed.clone() {
            list = list.child(self.agent_row(k, true, cx));
        }
        if !others.is_empty() {
            list = list.child(div().px(px(12.)).pt(px(12.)).pb(px(4.)).child(section_label(t("task.not_installed"), cx)));
            for k in others {
                list = list.child(self.agent_row(k, false, cx));
            }
        }
        scroll("hub-catalog").size_full().child(list).into_any_element()
    }
}

impl Render for AgentsPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let tab = self.tab(cx);
        let n_runs = self.state.read(cx).runs.len();
        let n_crews = self.crews.len();
        let seg = |id: &'static str, key: &str, which: HubTab, n: Option<usize>, cx: &mut Context<Self>| {
            seg(id, t(key), tab == which, cx)
                .when_some(n.filter(|n| *n > 0), |d, n| d.child(seg_count(n, cx)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.state.update(cx, |s, cx| {
                        s.place = Place::Hub(which);
                        cx.notify();
                    })
                }))
        };
        let tabs = segmented(cx)
            .child(seg("hub-t-sessions", "hub.sessions", HubTab::Sessions, Some(n_runs), cx))
            .child(seg("hub-t-tasks", "hub.tasks", HubTab::Tasks, None, cx))
            .child(seg("hub-t-activity", "hub.activity", HubTab::Activity, None, cx))
            .child(seg("hub-t-crews", "hub.crews", HubTab::Crews, Some(n_crews), cx))
            .child(seg("hub-t-catalog", "hub.catalog", HubTab::Catalog, None, cx))
            .child(seg("hub-t-history", "hub.history", HubTab::History, None, cx))
            .child(seg("hub-t-usage", "hub.usage", HubTab::Usage, None, cx))
            .child(seg("hub-t-automations", "hub.automations", HubTab::Automations, None, cx));
        let mut actions = row().gap(px(8.));
        if tab == HubTab::Crews {
            actions = actions.child(btn_icon("hub-new-crew", IconName::Users, t("crew.new"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.request(UiRequest::Crew(None), cx))));
        }
        if tab == HubTab::Automations {
            let s = self.state.clone();
            let view = self.automations.get_or_insert_with(|| cx.new(|cx| super::automations::AutomationsView::new(s, window, cx))).clone();
            actions = actions.child(super::automations::new_button(&view, cx));
        } else if tab == HubTab::Tasks {
            actions = actions.child(btn_icon("hub-new-task", IconName::Plus, t("task.new"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.request(UiRequest::NewTask(String::new()), cx))));
        } else {
            actions = actions.child(btn_icon("hub-new-session", IconName::Plus, t("session.new"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                this.request(UiRequest::Launch(LaunchOpts { session: true, ..Default::default() }), cx);
            })));
        }
        let p = pal(cx);
        let header = row()
            .h(px(48.))
            .flex_none()
            .pl(px(16.))
            .pr(px(12.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(tabs)
            .child(div().flex_1())
            .child(actions);
        let body = match tab {
            HubTab::Sessions => self.sessions(window, cx),
            HubTab::Tasks => {
                let s = self.state.clone();
                self.tasks.get_or_insert_with(|| cx.new(|cx| TasksView::new(s, cx))).clone().into_any_element()
            }
            HubTab::Activity => {
                let s = self.state.clone();
                self.activity.get_or_insert_with(|| cx.new(|cx| ActivityView::new(s, cx))).clone().into_any_element()
            }
            HubTab::Crews => self.crews(cx),
            HubTab::Catalog => self.catalog(cx),
            HubTab::History => {
                let s = self.state.clone();
                self.history.get_or_insert_with(|| cx.new(|cx| history::HistoryView::new(s, window, cx))).clone().into_any_element()
            }
            HubTab::Usage => self.usage.get_or_insert_with(|| cx.new(history::UsageView::new)).clone().into_any_element(),
            HubTab::Automations => {
                let s = self.state.clone();
                self.automations.get_or_insert_with(|| cx.new(|cx| super::automations::AutomationsView::new(s, window, cx))).clone().into_any_element()
            }
        };
        // A tab switch fades its content in.
        let body = crate::ui::motion::enter(div().flex_1().min_h_0().child(body), SharedString::from(format!("hub-tab-{tab:?}")), 0., 4., crate::ui::motion::BASE);
        col().id("agents-place").size_full().child(header).child(body)
    }
}
