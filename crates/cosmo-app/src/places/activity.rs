//! Agents › Activity: what the agents did and when, newest first, across
//! every session (`cosmo_core::activity`): starts, messages, bus messages
//! between agents, tool calls, edits, permission requests and answers,
//! questions, reports, and how each session ended. Filter by agent or
//! session; a row opens its session.
//!
//! Collected off the UI thread whenever a session or a chat moved (one job
//! at a time), capped at `activity::MAX` rows and drawn as a uniform list.
//!
//! Drawn by the UI script `ui/surfaces/activity.js` from the `activity`
//! topic (the rows can be many: built once per change, not per frame).

use super::natives::{self, on};
use crate::jsui::{self, bridge};
use crate::state::{AppState, HubTab, Place};
use crate::ui::*;
use cosmo_core::activity::{self, Entry, Kind};
use cosmo_core::model::ago;
use cosmo_core::providers::AgentKind;
use cosmo_core::session::PermissionState;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use std::hash::{Hash, Hasher};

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
    /// What `entries` were collected from (sessions, states, chat revisions).
    key: Option<u64>,
    /// What the rows read of the sessions and the clock when last drawn
    /// (see [`shown_key`]); `None` while the page is not shown.
    shown_key: Option<u64>,
    loading: bool,
    _sub: Subscription,
}

#[derive(Serialize)]
struct RowSnap {
    ago: String,
    icon: &'static str,
    color: &'static str,
    agent: String,
    title: String,
    what: String,
    text: String,
    run: String,
}

#[derive(Serialize)]
struct FilterSnap {
    kind: &'static str,
    id: String,
    label: String,
}

#[derive(Serialize)]
struct AgentSnap {
    id: String,
    label: String,
}

#[derive(Serialize)]
struct RunSnap {
    id: String,
    title: String,
    status: &'static str,
}

/// The `activity` topic.
#[derive(Serialize)]
struct Snapshot {
    empty: bool,
    filter: FilterSnap,
    rows: Vec<RowSnap>,
    agents: Vec<AgentSnap>,
    runs: Vec<RunSnap>,
}

#[derive(Deserialize)]
struct FilterArg {
    kind: String,
    id: String,
}

#[derive(Deserialize)]
struct OpenArg {
    run: String,
}

/// Moves when what the page shows of the sessions (titles, states, the
/// agents) changed, and every 15 s for the rows' times ("5m ago").
fn shown_key(s: &AppState) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for r in &s.runs {
        (&r.id, &r.title, r.agent, natives::status_key(Status::of_run(r))).hash(&mut h);
    }
    (cosmo_core::model::now() / 15).hash(&mut h);
    h.finish()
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
        // The topic is built again on every notify (up to `activity::MAX`
        // rows): only when the page is shown and what it shows moved.
        let sub = cx.observe(&state, |this, state, cx| {
            if state.read(cx).place != Place::Hub(HubTab::Activity) {
                this.shown_key = None;
                return;
            }
            this.reload(cx);
            let key = shown_key(state.read(cx));
            if this.shown_key != Some(key) {
                this.shown_key = Some(key);
                cx.notify();
            }
        });
        natives::ensure(cx);
        let weak = cx.weak_entity();
        bridge::topic(cx, "activity", move |cx| weak.upgrade().map(|v| v.read(cx).snapshot(cx)));
        let me = cx.weak_entity();
        // The topic follows this entity (it exists once `new` returned).
        cx.defer(move |cx| {
            if let Some(this) = me.upgrade() {
                bridge::watch(cx, "activity", &this);
            }
        });
        let mut this = Self { state, entries: vec![], shown: vec![], filter: Filter::All, key: None, shown_key: None, loading: false, _sub: sub };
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

    fn snapshot(&self, cx: &App) -> Snapshot {
        let runs = &self.state.read(cx).runs;
        let mut agents: Vec<AgentKind> = Vec::new();
        for r in runs {
            if !agents.contains(&r.agent) {
                agents.push(r.agent);
            }
        }
        let (kind, id) = match &self.filter {
            Filter::All => ("all", String::new()),
            Filter::Agent(k) => ("agent", k.id().to_string()),
            Filter::Run(id) => ("run", id.clone()),
        };
        let rows = self
            .shown
            .iter()
            .filter_map(|&i| self.entries.get(i))
            .map(|e| {
                let (icon, color) = kind_icon(e);
                let mut what = t(e.kind.key());
                if let Some(from) = &e.from {
                    what = format!("{what} \u{b7} {from} \u{2192} {}", e.role);
                }
                if let Some(state) = e.state.and_then(state_key) {
                    what = format!("{what} \u{b7} {}", t(state));
                }
                RowSnap { ago: ago(e.ts / 1000), icon, color, agent: e.agent.id().to_string(), title: e.title.clone(), what, text: e.text.clone(), run: e.run.clone() }
            })
            .collect();
        Snapshot {
            empty: self.entries.is_empty(),
            filter: FilterSnap { kind, id, label: self.filter_label(cx) },
            rows,
            agents: agents.into_iter().map(|k| AgentSnap { id: k.id().to_string(), label: k.label().to_string() }).collect(),
            runs: runs.iter().take(40).map(|r| RunSnap { id: r.id.clone(), title: r.title.clone(), status: natives::status_key(Status::of_run(r)) }).collect(),
        }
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

/// A row's icon and its palette colour.
fn kind_icon(e: &Entry) -> (&'static str, &'static str) {
    match e.kind {
        Kind::Started => ("play", "accent_text"),
        Kind::Message => ("user", "fg3"),
        Kind::Received => ("messages-square", "t_blue"),
        Kind::Replied => ("message-square", "fg3"),
        Kind::Tool => ("wrench", "fg3"),
        Kind::Edit => ("file-pen", "fg3"),
        Kind::Permission | Kind::Asked if e.state == Some(PermissionState::Pending) => ("shield", "st_wait_text"),
        Kind::Permission => ("shield", "fg3"),
        Kind::Asked => ("message-circle-question-mark", "fg3"),
        Kind::Reported => ("clipboard-list", "fg3"),
        Kind::Error | Kind::Failed => ("triangle-alert", "st_err"),
        Kind::Done => ("circle-check", "st_done"),
        Kind::Stopped => ("circle-stop", "fg3"),
    }
}

impl Render for ActivityView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.reload(cx);
        let me = cx.entity().downgrade();
        jsui::surface("activity", "activity")
            .on("filter", on(&me, |this, p: FilterArg, _, cx| {
                let f = match p.kind.as_str() {
                    "agent" => AgentKind::from_id(&p.id).map(Filter::Agent).unwrap_or(Filter::All),
                    "run" => Filter::Run(p.id),
                    _ => Filter::All,
                };
                this.set_filter(f, cx);
            }))
            .on("open", on(&me, |this, p: OpenArg, _, cx| this.open_run(p.run, cx)))
    }
}
