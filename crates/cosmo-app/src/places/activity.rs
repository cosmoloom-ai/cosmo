//! Agents › Activity: what the agents did and when, newest first, across
//! every session (`cosmo_core::activity`): starts, messages, bus messages
//! between agents, tool calls, edits, permission requests and answers,
//! questions, reports, and how each session ended. Filter by agent or
//! session; a row opens its session.
//!
//! Collected off the UI thread whenever a session or a chat moved (one job
//! at a time), capped at `activity::MAX` rows and drawn as a uniform list.

use crate::state::{AppState, HubTab, Place};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::activity::{self, Entry, Kind};
use cosmo_core::model::ago;
use cosmo_core::providers::AgentKind;
use cosmo_core::session::PermissionState;
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::hash::{Hash, Hasher};
use std::ops::Range;

#[derive(Clone, Debug, PartialEq, Eq)]
enum Filter {
    All,
    Agent(AgentKind),
    Run(String),
}

pub struct ActivityView {
    state: Entity<AppState>,
    entries: Vec<Entry>,
    /// Indexes into `entries` that pass the filter.
    shown: Vec<usize>,
    filter: Filter,
    menu: bool,
    /// What `entries` were collected from (sessions, states, chat revisions).
    key: Option<u64>,
    loading: bool,
    scroll: UniformListScrollHandle,
    _sub: Subscription,
}

/// Moves whenever a session, its state or its chat changed.
fn sources_key(s: &AppState) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for r in &s.runs {
        (&r.id, r.state.key(), r.chat_revision, r.ended).hash(&mut h);
    }
    h.finish()
}

impl ActivityView {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, state, cx| {
            if state.read(cx).place == Place::Hub(HubTab::Activity) {
                this.reload(cx);
            }
            cx.notify();
        });
        let mut this = Self { state, entries: vec![], shown: vec![], filter: Filter::All, menu: false, key: None, loading: false, scroll: UniformListScrollHandle::new(), _sub: sub };
        this.reload(cx);
        this
    }

    /// Collect again on a background thread if the sessions moved.
    fn reload(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let key = sources_key(s);
        if self.loading || self.key == Some(key) {
            return;
        }
        let Some(sources) = s.orch.as_ref().map(|o| o.activity_sources()) else {
            self.entries.clear();
            self.shown.clear();
            self.key = Some(key);
            return;
        };
        self.loading = true;
        let job = blocking(cx, move || activity::collect(&sources));
        cx.spawn(async move |this, cx| {
            let entries = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                this.key = Some(key);
                this.entries = entries;
                this.refilter();
                // Sessions may have moved meanwhile.
                this.reload(cx);
                cx.notify();
            });
        })
        .detach();
    }

    fn refilter(&mut self) {
        let f = &self.filter;
        self.shown = self
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| match f {
                Filter::All => true,
                Filter::Agent(k) => e.agent == *k,
                Filter::Run(id) => &e.run == id,
            })
            .map(|(i, _)| i)
            .collect();
    }

    fn set_filter(&mut self, f: Filter, cx: &mut Context<Self>) {
        self.filter = f;
        self.menu = false;
        self.refilter();
        cx.notify();
    }

    fn open_run(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if s.run(&id).is_some() {
                s.selected_run = Some(id);
                s.place = Place::Agents;
            }
            cx.notify();
        });
    }

    fn filter_label(&self, cx: &App) -> String {
        match &self.filter {
            Filter::All => t("activity.all"),
            Filter::Agent(k) => k.label().to_string(),
            Filter::Run(id) => self.state.read(cx).run(id).map(|r| r.title.clone()).unwrap_or_else(|| id.clone()),
        }
    }

    fn filter_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let runs = self.state.read(cx).runs.clone();
        let mut agents: Vec<AgentKind> = Vec::new();
        for r in &runs {
            if !agents.contains(&r.agent) {
                agents.push(r.agent);
            }
        }
        let mut items: Vec<AnyElement> =
            vec![menu_item("act-f-all", t("activity.all"), self.filter == Filter::All, cx).on_click(cx.listener(|this, _, _, cx| this.set_filter(Filter::All, cx))).into_any_element()];
        if agents.len() > 1 {
            items.push(menu_label(t("activity.agents"), cx));
            for k in agents {
                let f = Filter::Agent(k);
                items.push(
                    menu_row(SharedString::from(format!("act-f-agent-{}", k.id())), Some(agent_glyph(k, 14., cx)), k.label(), None, self.filter == f, cx)
                        .on_click(cx.listener(move |this, _, _, cx| this.set_filter(f.clone(), cx)))
                        .into_any_element(),
                );
            }
        }
        items.push(menu_label(t("hub.sessions"), cx));
        for r in runs.iter().take(40) {
            let f = Filter::Run(r.id.clone());
            items.push(
                menu_row(SharedString::from(format!("act-f-run-{}", r.id)), Some(status_dot(Status::of_run(r), cx).into_any_element()), r.title.clone(), None, self.filter == f, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.set_filter(f.clone(), cx)))
                    .into_any_element(),
            );
        }
        menu_w(items, 260., cx.listener(|this, _, _, cx| {
            this.menu = false;
            cx.notify();
        }), cx)
        .into_any_element()
    }

    fn rows(&mut self, range: Range<usize>, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let p = pal(cx);
        range
            .filter_map(|ix| {
                let e = self.entries.get(*self.shown.get(ix)?)?;
                let (icon, color) = kind_icon(e, &p);
                let mut what = t(e.kind.key());
                if let Some(from) = &e.from {
                    what = format!("{what} \u{b7} {from} \u{2192} {}", e.role);
                }
                if let Some(state) = e.state.and_then(state_key) {
                    what = format!("{what} \u{b7} {}", t(state));
                }
                let id = e.run.clone();
                Some(
                    hit(SharedString::from(format!("act-row-{ix}")))
                        .h(px(36.))
                        .px(px(12.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(10.))
                        .rounded(px(6.))
                        .cursor_pointer()
                        .hover(|s| s.bg(p.hover))
                        .child(div().w(px(36.)).flex_none().text_size(px(12.)).text_color(p.fg3).child(ago(e.ts / 1000)))
                        .child(ico(icon, 14., color))
                        .child(div().size(px(16.)).flex_none().flex().items_center().justify_center().child(agent_glyph(e.agent, 14., cx)))
                        .child(div().w(px(180.)).flex_none().truncate().text_size(px(12.)).text_color(p.fg3).child(e.title.clone()))
                        .child(div().flex_none().text_size(px(13.)).text_color(p.fg2).child(what))
                        .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(e.text.clone()))
                        .on_click(cx.listener(move |this, _, _, cx| this.open_run(id.clone(), cx)))
                        .into_any_element(),
                )
            })
            .collect()
    }
}

fn state_key(s: PermissionState) -> Option<&'static str> {
    match s {
        PermissionState::Pending => Some("activity.pending"),
        PermissionState::Allowed => Some("chat.allowed_once"),
        PermissionState::Denied => Some("chat.denied"),
        PermissionState::Answered => Some("chat.answered"),
        PermissionState::Expired => Some("chat.expired"),
    }
}

fn kind_icon(e: &Entry, p: &crate::theme::Pal) -> (IconName, Hsla) {
    match e.kind {
        Kind::Started => (IconName::Play, p.accent_text),
        Kind::Message => (IconName::User, p.fg3),
        Kind::Received => (IconName::MessagesSquare, p.t_blue),
        Kind::Replied => (IconName::MessageSquare, p.fg3),
        Kind::Tool => (IconName::Wrench, p.fg3),
        Kind::Edit => (IconName::FilePen, p.fg3),
        Kind::Permission | Kind::Asked if e.state == Some(PermissionState::Pending) => (IconName::Shield, p.st_wait_text),
        Kind::Permission => (IconName::Shield, p.fg3),
        Kind::Asked => (IconName::MessageCircleQuestionMark, p.fg3),
        Kind::Reported => (IconName::ClipboardList, p.fg3),
        Kind::Error | Kind::Failed => (IconName::TriangleAlert, p.st_err),
        Kind::Done => (IconName::CircleCheck, p.st_done),
        Kind::Stopped => (IconName::CircleStop, p.fg3),
    }
}

impl Render for ActivityView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.reload(cx);
        let p = pal(cx);
        if self.entries.is_empty() {
            return col().id("activity").size_full().child(empty(IconName::Activity, t("activity.empty"), "", cx));
        }
        let picker = col()
            .child(select("act-filter", self.filter_label(cx), None, self.menu, cx).w(px(240.)).on_click(cx.listener(|this, _, _, cx| {
                this.menu = !this.menu;
                cx.notify();
            })))
            .when(self.menu, |d| d.child(self.filter_menu(cx)));
        let bar = row()
            .flex_none()
            .w_full()
            .max_w(px(1080.))
            .mx_auto()
            .px(px(16.))
            .pt(px(12.))
            .pb(px(8.))
            .gap(px(8.))
            .child(picker)
            .child(div().flex_1())
            .child(div().text_size(px(12.)).text_color(p.fg3).child(tf("activity.count", &[("n", &self.shown.len().to_string())])));
        let list = uniform_list("activity-rows", self.shown.len(), cx.processor(|this, range: Range<usize>, _window, cx| this.rows(range, cx)))
            .track_scroll(&self.scroll)
            .size_full();
        col()
            .id("activity")
            .size_full()
            .child(bar)
            .child(div().flex_1().min_h_0().w_full().max_w(px(1080.)).mx_auto().px(px(16.)).pb(px(12.)).child(list))
    }
}
