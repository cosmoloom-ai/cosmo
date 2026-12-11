//! Notification history (persistent bell, ``): every
//! "needs you", "finished" and failure notice of every workspace, newest
//! first, kept in `notifications.json` in the config folder (the last 200).
//! The bell in the strip shows how many are unread; its panel lists them,
//! a click jumps to the session (and marks it read), right-click (or the
//! dot) marks one unread again. Opening a session marks its notices read.

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::i18n::t;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::config::AppConfig;
use gpui_kit::assets::IconName;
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

/// The bell's panel.
pub struct NoticePanel {
    history: Entity<History>,
    focus: FocusHandle,
    _sub: Subscription,
}

impl NoticePanel {
    pub fn new(history: Entity<History>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&history, |_, _, cx| cx.notify());
        Self { history, focus: cx.focus_handle(), _sub: sub }
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for NoticePanel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let now = cosmo_core::model::now();
        // Never past the window's bottom edge (it opens 44 px down).
        let max_h = (f32::from(window.viewport_size().height) - 60.).clamp(160., 520.);
        let entries = self.history.read(cx).entries.clone();
        let history = self.history.clone();
        let rows: Vec<AnyElement> = entries
            .iter()
            .take(60)
            .enumerate()
            .map(|(i, e)| {
                let (id, id2, root, run) = (e.id.clone(), e.id.clone(), e.root.clone(), e.run_id.clone());
                let (h1, h2, h3) = (history.clone(), history.clone(), history.clone());
                let dot = match e.kind {
                    NoticeKind::NeedsYou => Status::Waiting,
                    NoticeKind::Finished => Status::Unseen,
                    NoticeKind::Failed => Status::Error,
                    NoticeKind::Info => Status::Done,
                };
                let unread = e.unread;
                row()
                    .id(("notice", i))
                    .items_start()
                    .gap(px(10.))
                    .px(px(12.))
                    .py(px(9.))
                    .rounded(px(8.))
                    .cursor_pointer()
                    .hover(|s| s.bg(p.hover))
                    .when(unread, |d| d.bg(p.accent_soft))
                    .on_click(cx.listener(move |_, _, _, cx| {
                        h1.update(cx, |h, cx| {
                            h.set_unread(&id, false);
                            cx.notify();
                        });
                        if let Some(r) = root.clone() {
                            cx.emit(PanelEvent::Jump(r, run.clone()));
                        }
                    }))
                    // Cut short: the whole text on hover.
                    .when(e.title.len() + e.sub.len() > 90, |d| {
                        let full = if e.sub.is_empty() { e.title.clone() } else { format!("{}\n{}", e.title, e.sub) };
                        d.tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(full.clone()).build(w, cx))
                    })
                    // Right-click › Mark unread.
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |_, _, _, cx| {
                            h2.update(cx, |h, cx| {
                                h.set_unread(&id2, true);
                                cx.notify();
                            });
                        }),
                    )
                    .child(div().flex_none().pt(px(4.)).child(status_dot(dot, cx)))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(px(13.)).line_height(px(19.)).text_color(p.fg).when(unread, |d| d.font_weight(FontWeight::SEMIBOLD)).whitespace_normal().line_clamp(2).text_ellipsis().child(e.title.clone()))
                            .when(!e.sub.is_empty(), |d| d.child(div().text_size(px(12.)).line_height(px(17.)).text_color(p.fg3).whitespace_normal().line_clamp(3).text_ellipsis().child(e.sub.clone())))
                            .child(div().text_size(px(11.)).text_color(p.fg4).child(age(e.at, now))),
                    )
                    .child({
                        let id3 = e.id.clone();
                        icon_button_sized(("notice-read", i), if unread { IconName::CircleCheck } else { IconName::Circle }, t(if unread { "notices.mark_read" } else { "notices.mark_unread" }), 24., 12., cx).on_click(cx.listener(
                            move |_, _, _, cx| {
                                cx.stop_propagation();
                                h3.update(cx, |h, cx| {
                                    h.set_unread(&id3, !unread);
                                    cx.notify();
                                });
                            },
                        ))
                    })
                    .into_any_element()
            })
            .collect();
        let empty = rows.is_empty();
        let (ha, hb) = (self.history.clone(), self.history.clone());
        col()
            .id("notice-panel")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.emit(PanelEvent::Close);
                }
            }))
            .w(px(380.))
            .max_h(px(max_h))
            .overflow_hidden()
            .bg(p.raised)
            .rounded(px(12.))
            .shadow(p.pop_shadow())
            .occlude()
            .child(
                row()
                    .h(px(44.))
                    .flex_none()
                    .px(px(14.))
                    .gap(px(6.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(div().flex_1().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("notices.title")))
                    .child(btn("notices-all-read", t("notices.all_read"), Btn::Ghost, true, cx).on_click(cx.listener(move |_, _, _, cx| {
                        ha.update(cx, |h, cx| {
                            h.mark_all_read();
                            cx.notify();
                        })
                    })))
                    .child(icon_button_sized("notices-clear", IconName::Trash, t("notices.clear"), 26., 13., cx).on_click(cx.listener(move |_, _, _, cx| {
                        hb.update(cx, |h, cx| {
                            h.clear();
                            cx.notify();
                        })
                    })))
                    .child(icon_button_sized("notices-close", IconName::X, t("common.close"), 26., 13., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(PanelEvent::Close)))),
            )
            .child(
                div()
                    .id("notice-list")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scrollbar()
                    .p(px(6.))
                    .when(empty, |d| d.child(div().p(px(20.)).text_size(px(13.)).text_color(p.fg3).child(t("notices.empty"))))
                    .children(rows),
            )
    }
}

/// The bell in the strip, with the unread count.
pub fn bell(unread: usize, open: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    div()
        .relative()
        .child(icon_button_sized("bell", IconName::Bell, t("notices.title"), 28., 14., cx).when(open, |d| d.bg(p.active)))
        .when(unread > 0, |d| {
            d.child(
                div()
                    .absolute()
                    .top(px(1.))
                    .right(px(0.))
                    .min_w(px(15.))
                    .h(px(15.))
                    .px(px(3.))
                    .rounded_full()
                    .bg(p.count_bg)
                    .text_color(p.count_fg)
                    .text_size(px(10.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(if unread > 99 { "99+".to_string() } else { unread.to_string() }),
            )
        })
        .id("bell-wrap")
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
