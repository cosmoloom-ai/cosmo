//! Inbox: everything an agent needs from the user — questions, approvals,
//! reports and failures. `.cosmo/inbox.json`.

use crate::model::{new_id, now};
use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InboxKind {
    #[default]
    Question,
    Approval,
    Report,
    Error,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InboxState {
    #[default]
    Open,
    Answered,
    Archived,
}

fn kind_or_report<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<InboxKind, D::Error> {
    Ok(crate::store::lenient(d)?.unwrap_or(InboxKind::Report))
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct InboxItem {
    pub id: String,
    /// (A kind from a newer Cosmo reads as a report: shown, nothing to
    /// answer; a state as open.)
    #[serde(deserialize_with = "kind_or_report")]
    pub kind: InboxKind,
    #[serde(deserialize_with = "crate::store::or_default")]
    pub state: InboxState,
    /// Agent label, e.g. `Lead · Claude Code`.
    pub from: String,
    /// Run that is waiting for the answer, if any.
    pub run_id: Option<String>,
    /// Bus message this item answers (for `cosmo ask --wait`).
    pub ref_id: Option<String>,
    /// The agent's own permission request this approval stands for (its id
    /// in the run's chat). Answer it with `Orchestrator::answer_permission`,
    /// or `Orchestrator::answer` with "allow" / "deny"; the chat card and
    /// this item clear together.
    pub permission: Option<String>,
    pub title: String,
    pub body: String,
    pub reply: Option<String>,
    pub created: i64,
}

impl InboxItem {
    pub fn new(kind: InboxKind, from: impl Into<String>, title: impl Into<String>, body: impl Into<String>) -> Self {
        Self {
            id: new_id("i"),
            kind,
            from: from.into(),
            title: title.into(),
            body: body.into(),
            created: now(),
            ..Default::default()
        }
    }
}

const FILE: &str = "inbox.json";

/// Answered and archived items older than this go when the inbox is compacted.
const KEEP_SECS: i64 = 30 * 86_400;
/// At most this many answered / archived items are kept.
const KEEP_CLOSED: usize = 500;

pub fn load(store: &Store) -> Vec<InboxItem> {
    let mut items: Vec<InboxItem> = store.read_json(FILE);
    items.sort_by_key(|i| std::cmp::Reverse(i.created));
    items
}

pub fn push(store: &Store, item: InboxItem) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<InboxItem>| {
        all.push(item);
        compact(all);
    })
}

pub fn update(store: &Store, id: &str, f: impl FnOnce(&mut InboxItem)) -> Result<Option<InboxItem>> {
    store.update_json(FILE, |all: &mut Vec<InboxItem>| {
        all.iter_mut().find(|i| i.id == id).map(|i| {
            f(i);
            i.clone()
        })
    })
}

/// Change every item matching `pred` (e.g. close all open items of a run).
pub fn update_where(store: &Store, pred: impl Fn(&InboxItem) -> bool, f: impl Fn(&mut InboxItem)) -> Result<usize> {
    store.update_json(FILE, |all: &mut Vec<InboxItem>| {
        let mut n = 0;
        for i in all.iter_mut().filter(|i| pred(i)) {
            f(i);
            n += 1;
        }
        n
    })
}

/// Delete the items `pred` picks (the user's Delete in the Inbox). An
/// agent waiting on a deleted question keeps waiting in its terminal.
pub fn remove_where(store: &Store, pred: impl Fn(&InboxItem) -> bool) -> Result<usize> {
    store.update_json(FILE, |all: &mut Vec<InboxItem>| {
        let before = all.len();
        all.retain(|i| !pred(i));
        before - all.len()
    })
}

/// Drop old closed items so the file stays small; open items always stay.
fn compact(all: &mut Vec<InboxItem>) {
    let cutoff = now() - KEEP_SECS;
    all.retain(|i| i.state == InboxState::Open || i.created >= cutoff);
    let closed = all.iter().filter(|i| i.state != InboxState::Open).count();
    if closed > KEEP_CLOSED {
        let mut drop = closed - KEEP_CLOSED;
        all.sort_by_key(|i| i.created);
        all.retain(|i| {
            if drop > 0 && i.state != InboxState::Open {
                drop -= 1;
                false
            } else {
                true
            }
        });
    }
}

pub fn open_count(store: &Store) -> usize {
    load(store).iter().filter(|i| i.state == InboxState::Open).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Delete takes exactly what it is given, open items included.
    #[test]
    fn items_are_deleted() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-inbox"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let a = InboxItem::new(InboxKind::Question, "Claude", "Which db?", "");
        let b = InboxItem::new(InboxKind::Report, "Codex", "Done", "");
        let (ida, idb) = (a.id.clone(), b.id.clone());
        push(&store, a).unwrap();
        push(&store, b).unwrap();
        assert_eq!(remove_where(&store, |i| i.id == ida).unwrap(), 1);
        assert_eq!(load(&store).iter().map(|i| i.id.clone()).collect::<Vec<_>>(), vec![idb]);
        assert_eq!(remove_where(&store, |_| true).unwrap(), 1);
        assert!(load(&store).is_empty());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn compaction_keeps_open_items() {
        let mut all: Vec<InboxItem> = (0..KEEP_CLOSED + 10)
            .map(|n| InboxItem { state: InboxState::Archived, created: now() - n as i64, ..Default::default() })
            .collect();
        all.push(InboxItem { state: InboxState::Open, created: 0, ..Default::default() });
        all.push(InboxItem { state: InboxState::Answered, created: 0, ..Default::default() });
        compact(&mut all);
        assert_eq!(all.iter().filter(|i| i.state != InboxState::Open).count(), KEEP_CLOSED);
        assert!(all.iter().any(|i| i.state == InboxState::Open), "an old open item stays");
    }

    /// A kind or state from a newer Cosmo reads as something this build
    /// can show; the inbox stays readable.
    #[test]
    fn values_from_a_newer_cosmo_keep_the_inbox_readable() {
        let items: Vec<InboxItem> = serde_json::from_str(r#"[{"id": "a", "kind": "notice", "state": "snoozed"}, {"id": "b", "kind": "approval", "state": "answered"}]"#).unwrap();
        assert_eq!((items[0].kind, items[0].state), (InboxKind::Report, InboxState::Open));
        assert_eq!((items[1].kind, items[1].state), (InboxKind::Approval, InboxState::Answered));
        assert!(serde_json::from_str::<InboxKind>(r#""notice""#).is_err(), "typed input is still checked");
    }
}
