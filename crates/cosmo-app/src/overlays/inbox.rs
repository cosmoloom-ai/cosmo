//! Inbox drawer: everything agents need from the user — approvals,
//! questions, reports, failures — answered inline, from every open
//! workspace (with several open, each item names its workspace). Answering
//! here or in the chat clears both: they read the same item. Open decision
//! gates (`gate-create`) are listed too and can be resolved here; the first
//! answer wins.
//!
//! Drawn by the UI script `ui/surfaces/inbox.js`. Rust keeps the logic: the
//! `inbox` topic (every item, ready to show) and the `inbox.*` actions.

use crate::jsui::bridge;
use crate::state::{AppState, Place, UiRequest};
use crate::ui::{t, tf};
use cosmo_core::inbox::{self, InboxItem, InboxKind, InboxState};
use cosmo_core::model::ago;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::providers::AgentKind;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// How an item's mark is drawn.
#[derive(Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Glyph {
    Error,
    Agent { agent: String },
    Crew { crew: String },
    Bot,
}

/// One item, ready to show.
#[derive(Serialize, PartialEq)]
struct Item {
    id: String,
    root: String,
    kind: &'static str,
    open: bool,
    /// Who: the agent (or crew role).
    name: String,
    /// Workspace (when several are open) and branch.
    place: String,
    text: String,
    /// The whole item, for the tooltip when `text` is cut short.
    full: Option<String>,
    reply: Option<String>,
    ago: String,
    glyph: Glyph,
    /// A question's ready answers (`- option` lines of its body).
    options: Vec<String>,
    run: Option<String>,
    /// For "Fix with agent" on a failure.
    prompt: String,
    /// An approval's two answers.
    approve: &'static str,
    deny: &'static str,
}

#[derive(Serialize, PartialEq)]
struct GateItem {
    id: String,
    root: String,
    from: String,
    question: String,
    options: Vec<String>,
}

/// The `inbox` topic.
#[derive(Serialize, PartialEq)]
struct Snapshot {
    open: Vec<Item>,
    /// Answered, newest first (20 at most).
    earlier: Vec<Item>,
    gates: Vec<GateItem>,
}

fn kind_name(k: InboxKind) -> &'static str {
    match k {
        InboxKind::Question => "question",
        InboxKind::Approval => "approval",
        InboxKind::Report => "report",
        InboxKind::Error => "error",
    }
}

fn glyph(item: &InboxItem, run: Option<&RunInfo>) -> Glyph {
    if item.kind == InboxKind::Error {
        return Glyph::Error;
    }
    if let Some(r) = run {
        if let Some(crew) = r.crew_id.as_deref().filter(|_| r.parent.is_none()) {
            return Glyph::Crew { crew: crew.to_string() };
        }
        return Glyph::Agent { agent: r.agent.id().to_string() };
    }
    match AgentKind::all().find(|k| item.from.contains(k.label())) {
        Some(k) => Glyph::Agent { agent: k.id().to_string() },
        None => Glyph::Bot,
    }
}

/// An answer the app wrote itself (stored in English) in the language
/// shown; what the user typed stays as typed.
fn reply_text(r: &str) -> String {
    match r {
        "Allowed once" => t("chat.allowed_once"),
        "Denied" => t("chat.denied"),
        "Answered in the terminal" => t("inbox.answered_in_terminal"),
        _ => r.to_string(),
    }
}

fn item(root: &Path, ws: &str, i: &InboxItem, run: Option<&RunInfo>) -> Item {
    let name = run.map(|r| if r.crew_id.is_some() && r.parent.is_none() { r.role.clone() } else { r.agent.label().to_string() }).unwrap_or_else(|| i.from.split(" \u{b7} ").last().unwrap_or(&i.from).to_string());
    let place = [ws.to_string(), run.and_then(|r| r.branch.clone()).unwrap_or_default()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" \u{b7} ");
    let title_only = (i.kind == InboxKind::Approval && !i.title.is_empty()) || i.body.trim().is_empty();
    let text = if title_only { i.title.clone() } else { format!("{} \u{b7} {}", i.title, i.body.lines().next().unwrap_or("")) };
    let full = if i.body.trim().is_empty() { i.title.clone() } else { format!("{}\n\n{}", i.title, cosmo_core::session::clip(&i.body, 2000)) };
    let long = full.len() > 200 || full.lines().count() > 4;
    Item {
        id: i.id.clone(),
        root: root.display().to_string(),
        kind: kind_name(i.kind),
        open: i.state == InboxState::Open,
        name,
        place,
        text,
        full: long.then_some(full),
        reply: i.reply.as_deref().map(reply_text),
        ago: ago(i.created),
        glyph: glyph(i, run),
        options: i.body.lines().filter_map(|l| l.trim().strip_prefix("- ").map(str::to_string)).take(4).collect(),
        run: i.run_id.clone(),
        prompt: format!("{}\n\n{}", i.title, i.body),
        approve: cosmo_core::session::APPROVE,
        deny: cosmo_core::session::DENY,
    }
}

fn snapshot(s: &AppState) -> Snapshot {
    let list = s.open_list();
    let several = list.len() > 1;
    let mut all: Vec<(i64, InboxState, Item)> = list
        .iter()
        .flat_map(|w| {
            let ws = if several { w.ws.name() } else { String::new() };
            w.inbox.iter().map(move |i| (i.created, i.state, item(w.root(), &ws, i, i.run_id.as_deref().and_then(|id| w.run(id)))))
        })
        .collect();
    all.sort_by_key(|(created, _, _)| std::cmp::Reverse(*created));
    let several_order = s.order.len() > 1;
    let gates = list
        .iter()
        .flat_map(|w| {
            let ws = w.ws.name();
            cosmo_core::gates::load(&w.ws.store).into_iter().filter(|g| g.is_open()).map(move |g| GateItem {
                id: g.id.clone(),
                root: w.root().display().to_string(),
                from: [if several_order { ws.clone() } else { String::new() }, g.from.clone(), g.task.clone().map(|t| tf("gates.task", &[("task", &t)])).unwrap_or_default()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" \u{b7} "),
                question: g.question.clone(),
                options: g.options.clone(),
            })
        })
        .collect();
    let mut open = vec![];
    let mut earlier = vec![];
    for (_, st, i) in all {
        match st {
            InboxState::Open => open.push(i),
            InboxState::Answered if earlier.len() < 20 => earlier.push(i),
            _ => {}
        }
    }
    Snapshot { open, earlier, gates }
}

#[derive(Deserialize)]
struct Answer {
    id: String,
    reply: String,
}

#[derive(Deserialize)]
struct GateAnswer {
    root: PathBuf,
    id: String,
    answer: String,
}

#[derive(Deserialize)]
struct Delete {
    /// One item (`root` + `id`), or every item of every open workspace.
    root: Option<PathBuf>,
    id: Option<String>,
}

#[derive(Deserialize)]
struct OpenRun {
    root: PathBuf,
    run: Option<String>,
}

#[derive(Deserialize)]
struct Fix {
    root: PathBuf,
    prompt: String,
}

/// Publish the `inbox` topic and its actions (once per app window).
pub fn register(state: &Entity<AppState>, cx: &mut App) {
    let st = state.clone();
    bridge::topic(cx, "inbox", move |cx| snapshot(st.read(cx)));
    bridge::watch(cx, "inbox", state);

    let st = state.clone();
    bridge::action(cx, "inbox.answer", move |a: Answer, _, cx| {
        st.update(cx, |s, cx| {
            match s.answer(&a.id, &a.reply) {
                Ok(()) => s.toast(t("inbox.sent"), false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
        });
    });
    let st = state.clone();
    bridge::action(cx, "inbox.gate", move |a: GateAnswer, _, cx| {
        let res = cosmo_core::gates::resolve(&cosmo_core::store::Store::new(&a.root), &a.id, &a.answer, "user");
        st.update(cx, |s, cx| {
            match res {
                Ok(_) => s.toast(t("inbox.sent"), false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
        });
    });
    let st = state.clone();
    bridge::action(cx, "inbox.delete", move |d: Delete, _, cx| {
        let stores: Vec<(PathBuf, cosmo_core::store::Store)> = st.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.store.clone())).collect();
        for (root, store) in stores {
            let _ = match (&d.root, &d.id) {
                (Some(r), Some(id)) if cosmo_core::git::same_path(r, &root) => inbox::remove_where(&store, |i| i.id == *id),
                (Some(_), _) => continue,
                (None, _) => inbox::remove_where(&store, |_| true),
            };
        }
        st.update(cx, |s, cx| {
            s.reload_inboxes();
            cx.notify();
        });
    });
    let st = state.clone();
    bridge::action(cx, "inbox.archive_answered", move |(): (), _, cx| {
        let stores: Vec<(cosmo_core::store::Store, Vec<String>)> =
            st.read(cx).open_list().iter().map(|w| (w.ws.store.clone(), w.inbox.iter().filter(|i| i.state == InboxState::Answered).map(|i| i.id.clone()).collect())).collect();
        for (store, ids) in stores {
            for id in ids {
                let _ = inbox::update(&store, &id, |i| i.state = InboxState::Archived);
            }
        }
        st.update(cx, |s, cx| {
            s.reload_inboxes();
            cx.notify();
        });
    });
    let st = state.clone();
    bridge::action(cx, "inbox.open_run", move |o: OpenRun, _, cx| {
        st.update(cx, |s, cx| {
            s.activate(&o.root);
            if let Some(r) = o.run {
                s.selected_run = Some(r);
            }
            s.place = Place::Agents;
            cx.notify();
        });
    });
    let st = state.clone();
    bridge::action(cx, "inbox.fix", move |f: Fix, _, cx| {
        st.update(cx, |s, cx| {
            // The fix runs in the failing workspace.
            s.activate(&f.root);
            s.request(UiRequest::NewTask(f.prompt));
            cx.notify();
        });
    });
}
