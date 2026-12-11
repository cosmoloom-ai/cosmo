//! Notification history (the persistent bell): every
//! "needs you", "finished" and failure notice of every workspace, newest
//! first, kept in `notifications.json` in the config folder (the last 200).
//! The bell in the strip shows how many are unread; its panel lists them,
//! a click jumps to the session (and marks it read), right-click (or the
//! dot) marks one unread again. Opening a session marks its notices read.
//!
//! The bell is drawn by the strip script (`ui/surfaces/strip.js`), the
//! panel by `ui/surfaces/bell_panel.js`; Rust keeps the history, the
//! `notices` topic and the `notices.*` actions.

use crate::i18n::t;
use crate::jsui::bridge;
use cosmo_core::config::AppConfig;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FILE: &str = "notifications.json";
const KEEP: usize = 200;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeKind {
    #[default]
    NeedsYou,
    Finished,
    Failed,
    /// `cosmo notification show` and other plain notices.
    Info,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Entry {
    pub id: String,
    /// Unix seconds.
    pub at: i64,
    pub kind: NoticeKind,
    pub title: String,
    pub sub: String,
    pub root: Option<PathBuf>,
    pub run_id: Option<String>,
    pub unread: bool,
}

/// The history (an entity the bell and its panel read).
#[derive(Default)]
pub struct History {
    pub entries: Vec<Entry>,
    file: Option<PathBuf>,
}

impl History {
    /// Read the history from the config folder.
    pub fn load() -> History {
        let file = AppConfig::dir().join(FILE);
        let entries: Vec<Entry> = cosmo_core::store::read_json(&file);
        History { entries, file: Some(file) }
    }

    /// A history that is never written (tests).
    #[cfg(test)]
    pub fn in_memory() -> History {
        History::default()
    }

    fn save(&self) {
        if let Some(f) = &self.file
            && let Err(e) = cosmo_core::store::write_json(f, &self.entries)
        {
            cosmo_core::store::log_warn(&format!("notifications not saved: {e:#}"));
        }
    }

    pub fn push(&mut self, kind: NoticeKind, title: String, sub: String, root: Option<PathBuf>, run_id: Option<String>) {
        let e = Entry { id: cosmo_core::model::new_id("n"), at: cosmo_core::model::now(), kind, title, sub, root, run_id, unread: true };
        self.entries.insert(0, e);
        self.entries.truncate(KEEP);
        self.save();
    }

    pub fn unread(&self) -> usize {
        self.entries.iter().filter(|e| e.unread).count()
    }

    pub fn set_unread(&mut self, id: &str, unread: bool) {
        if let Some(e) = self.entries.iter_mut().find(|e| e.id == id)
            && e.unread != unread
        {
            e.unread = unread;
            self.save();
        }
    }

    pub fn mark_all_read(&mut self) {
        if self.entries.iter().any(|e| e.unread) {
            self.entries.iter_mut().for_each(|e| e.unread = false);
            self.save();
        }
    }

    /// A session was opened: its notices are read.
    pub fn visited(&mut self, root: &Path, run_id: &str) -> bool {
        let mut changed = false;
        for e in self.entries.iter_mut().filter(|e| e.unread && e.run_id.as_deref() == Some(run_id) && e.root.as_deref().is_some_and(|r| cosmo_core::git::same_path(r, root))) {
            e.unread = false;
            changed = true;
        }
        if changed {
            self.save();
        }
        changed
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.save();
    }

    /// The newest unread notice that leads somewhere (open target).
    pub fn latest_target(&self) -> Option<&Entry> {
        self.entries.iter().find(|e| e.unread && e.root.is_some())
    }
}

/// "3 min ago" style age.
pub fn age(at: i64, now: i64) -> String {
    let s = (now - at).max(0);
    match s {
        0..=59 => t("notices.just_now"),
        60..=3599 => crate::i18n::tf("notices.minutes", &[("n", &(s / 60).to_string())]),
        3600..=86_399 => crate::i18n::tf("notices.hours", &[("n", &(s / 3600).to_string())]),
        _ => crate::i18n::tf("notices.days", &[("n", &(s / 86_400).to_string())]),
    }
}

pub enum PanelEvent {
    /// Open the entry's session (workspace root, run).
    Jump(PathBuf, Option<String>),
    Close,
}

impl EventEmitter<PanelEvent> for NoticePanel {}

/// One notice, ready to show (the `notices` topic).
#[derive(Serialize, PartialEq)]
struct Row {
    id: String,
    /// The status dot: "waiting", "unseen", "error" or "done".
    status: &'static str,
    title: String,
    sub: String,
    unread: bool,
    age: String,
}

#[derive(Serialize, PartialEq)]
struct Snapshot {
    /// The newest 60.
    entries: Vec<Row>,
}

fn snapshot(h: &History) -> Snapshot {
    let now = cosmo_core::model::now();
    let entries = h
        .entries
        .iter()
        .take(60)
        .map(|e| Row {
            id: e.id.clone(),
            status: match e.kind {
                NoticeKind::NeedsYou => "waiting",
                NoticeKind::Finished => "unseen",
                NoticeKind::Failed => "error",
                NoticeKind::Info => "done",
            },
            title: e.title.clone(),
            sub: e.sub.clone(),
            unread: e.unread,
            age: age(e.at, now),
        })
        .collect();
    Snapshot { entries }
}

#[derive(Deserialize)]
struct Mark {
    id: String,
    unread: bool,
}

/// Publish the `notices` topic and the `notices.*` actions.
fn register(history: &Entity<History>, cx: &mut App) {
    let h = history.clone();
    bridge::topic(cx, "notices", move |cx| snapshot(h.read(cx)));
    bridge::watch(cx, "notices", history);
    let h = history.clone();
    bridge::action(cx, "notices.read", move |m: Mark, _, cx| {
        h.update(cx, |h, cx| {
            h.set_unread(&m.id, m.unread);
            cx.notify();
        });
    });
    let h = history.clone();
    bridge::action(cx, "notices.all_read", move |(): (), _, cx| {
        h.update(cx, |h, cx| {
            h.mark_all_read();
            cx.notify();
        });
    });
    let h = history.clone();
    bridge::action(cx, "notices.clear", move |(): (), _, cx| {
        h.update(cx, |h, cx| {
            h.clear();
            cx.notify();
        });
    });
}

/// The bell's panel (`ui/surfaces/bell_panel.js`).
pub struct NoticePanel {
    history: Entity<History>,
    /// Keeps the ages ("3 min ago") current while the panel is open.
    _ages: Task<()>,
}

impl NoticePanel {
    pub fn new(history: Entity<History>, cx: &mut Context<Self>) -> Self {
        register(&history, cx);
        let ages = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(std::time::Duration::from_secs(20)).await;
                if this.update(cx, |_, cx| bridge::changed(cx, "notices")).is_err() {
                    break;
                }
            }
        });
        Self { history, _ages: ages }
    }
}

#[derive(Deserialize)]
struct Jump {
    id: String,
}

impl Render for NoticePanel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // Never past the window's bottom edge (it opens 44 px down).
        let max_h = (f32::from(window.viewport_size().height) - 60.).clamp(160., 520.);
        let (me, me2, history) = (cx.entity().downgrade(), cx.entity().downgrade(), self.history.clone());
        crate::jsui::surface("bell_panel", "bell-panel")
            .props(serde_json::json!({ "max_h": max_h }))
            .on("jump", move |p, _, cx| {
                let Ok(j) = serde_json::from_value::<Jump>(p) else { return };
                let target = history.read(cx).entries.iter().find(|e| e.id == j.id).and_then(|e| Some((e.root.clone()?, e.run_id.clone())));
                if let Some((root, run)) = target {
                    let _ = me.update(cx, |_, cx| cx.emit(PanelEvent::Jump(root, run)));
                }
            })
            .on("close", move |_, _, cx| {
                let _ = me2.update(cx, |_, cx| cx.emit(PanelEvent::Close));
            })
    }
}

#[cfg(test)]
mod tests {
    // Not `super::*`: GPUI's `test` macro would shadow Rust's `#[test]`.
    use super::{History, KEEP, NoticeKind, age};
    use crate::i18n::t;
    use std::path::PathBuf;

    #[test]
    fn history_counts_marks_and_visits() {
        let mut h = History::in_memory();
        let root = PathBuf::from("/w/shop");
        h.push(NoticeKind::Finished, "Claude finished".into(), String::new(), Some(root.clone()), Some("r1".into()));
        h.push(NoticeKind::NeedsYou, "Codex needs you".into(), String::new(), Some(root.clone()), Some("r2".into()));
        h.push(NoticeKind::Info, "Build done".into(), String::new(), None, None);
        assert_eq!(h.unread(), 3);
        assert_eq!(h.latest_target().unwrap().run_id.as_deref(), Some("r2"), "newest with a target");
        assert!(h.visited(&root, "r2"));
        assert!(!h.visited(&root, "r2"));
        assert_eq!(h.unread(), 2);
        let id = h.entries[2].id.clone();
        h.set_unread(&id, false);
        h.set_unread(&id, true);
        assert_eq!(h.unread(), 2);
        h.mark_all_read();
        assert_eq!(h.unread(), 0);
        for i in 0..250 {
            h.push(NoticeKind::Info, format!("{i}"), String::new(), None, None);
        }
        assert_eq!(h.entries.len(), KEEP);
        assert_eq!(h.entries[0].title, "249");
    }

    #[test]
    fn ages_read_naturally() {
        assert_eq!(age(100, 110), t("notices.just_now"));
        assert!(age(0, 3 * 60).contains('3'));
        assert!(age(0, 2 * 3600).contains('2'));
    }
}
