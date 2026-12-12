//! The "Ask an agent" bar the Diagrams and Screens pages share (drawn by
//! `ui/lib/ask.js`): where a request goes — a live session, a new task, or
//! a quick one-shot job by the default agent — and what the bar shows.

use crate::state::{AppState, UiRequest};
use crate::ui::*;
use gpui_kit::*;
use serde::Serialize;

/// Where a request from the bar goes.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum AskTarget {
    Run(String),
    NewTask,
    Quick,
}

impl AskTarget {
    /// The target the bar names (`quick`, `new`, `run:<id>`); anything else
    /// is a new task.
    pub fn from_key(key: &str) -> Self {
        match key {
            "quick" => AskTarget::Quick,
            "new" => AskTarget::NewTask,
            other => other.strip_prefix("run:").map(|id| AskTarget::Run(id.to_string())).unwrap_or(AskTarget::NewTask),
        }
    }

    fn key(&self) -> String {
        match self {
            AskTarget::Run(id) => format!("run:{id}"),
            AskTarget::NewTask => "new".into(),
            AskTarget::Quick => "quick".into(),
        }
    }
}

#[derive(Serialize)]
pub(crate) struct AskRun {
    id: String,
    agent: String,
    title: String,
}

#[derive(Serialize)]
pub(crate) struct AskSnap {
    /// The field's round (a sent request clears it).
    n: u64,
    agent: String,
    target: String,
    runs: Vec<AskRun>,
    placeholder: String,
    /// The quick target's words, when the page has its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    quick_label: Option<String>,
}

/// What the bar shows: the live sessions to send to, the chosen target and
/// its agent.
pub(crate) fn snap(state: &Entity<AppState>, target: &AskTarget, n: u64, placeholder: String, quick_label: Option<String>, cx: &App) -> AskSnap {
    let st = state.read(cx);
    let runs: Vec<_> = st.runs.iter().filter(|r| r.state.is_live()).collect();
    let default_agent = st.config.oneshot_provider().kind;
    let agent = match target {
        AskTarget::Run(id) => runs.iter().find(|r| r.id == *id).map(|r| r.agent).unwrap_or(default_agent),
        _ => default_agent,
    };
    AskSnap {
        n,
        agent: agent.id().to_string(),
        target: target.key(),
        runs: runs.iter().map(|r| AskRun { id: r.id.clone(), agent: r.agent.id().to_string(), title: r.title.clone() }).collect(),
        placeholder,
        quick_label,
    }
}

/// Hand a request to an agent: into a live session (`Run`) or the New task
/// launcher, filled in (`NewTask`). The quick target is the page's own job.
pub(crate) fn hand_off(state: &Entity<AppState>, target: &AskTarget, text: String, cx: &mut App) {
    match target {
        AskTarget::Run(run) => state.update(cx, |s, cx| {
            match s.send_to_run(run, &text) {
                Ok(()) => s.toast(t("diagrams.sent"), false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
        }),
        AskTarget::NewTask => state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(text));
            cx.notify();
        }),
        AskTarget::Quick => {}
    }
}

/// Where one item of a "Generate" stands (a diagram kind, a screen's device).
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ItemState {
    Queued,
    Generating,
    /// Saved under this key.
    Done(String),
    Failed(String),
    Cancelled,
}

#[derive(Serialize)]
pub(crate) struct BatchItem {
    icon: &'static str,
    label: String,
    /// A second line under the label.
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
    state: &'static str,
    status: &'static str,
    state_label: String,
    color: &'static str,
    error: Option<String>,
    /// What a click on the row opens (a finished item's key).
    open: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct BatchSnap {
    running: bool,
    title: String,
    progress: String,
    can_cancel: bool,
    items: Vec<BatchItem>,
}

/// Progress of a "Generate": one row per item (`icon`, label, detail,
/// state); the rest can be cancelled while some wait.
pub(crate) fn batch_snap(title: String, running: bool, cancel: bool, rows: Vec<(&'static str, String, Option<String>, &ItemState)>) -> BatchSnap {
    let total = rows.len();
    let finished = rows.iter().filter(|r| !matches!(r.3, ItemState::Queued | ItemState::Generating)).count();
    let queued = rows.iter().any(|r| *r.3 == ItemState::Queued);
    let items = rows
        .into_iter()
        .map(|(icon, label, detail, st)| {
            let (state, status, state_label, color) = match st {
                ItemState::Queued => ("queued", "idle", t("diagrams.item_queued"), "fg3"),
                ItemState::Generating => ("generating", "working", t("diagrams.item_generating"), "fg2"),
                ItemState::Done(_) => ("done", "done", t("diagrams.item_done"), "fg2"),
                ItemState::Failed(_) => ("failed", "error", t("diagrams.item_failed"), "st_err"),
                ItemState::Cancelled => ("cancelled", "idle", t("diagrams.item_cancelled"), "fg3"),
            };
            BatchItem {
                icon,
                label,
                detail,
                state,
                status,
                state_label,
                color,
                error: match st {
                    ItemState::Failed(e) => Some(e.chars().take(240).collect()),
                    _ => None,
                },
                open: match st {
                    ItemState::Done(key) => Some(key.clone()),
                    _ => None,
                },
            }
        })
        .collect();
    BatchSnap {
        running,
        title,
        progress: tf("diagrams.batch_progress", &[("done", &finished.to_string()), ("n", &total.to_string())]),
        can_cancel: running && queued && !cancel,
        items,
    }
}
