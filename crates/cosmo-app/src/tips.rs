//! Feature tips (`feature-tips/`): one small card at a time about a
//! feature that is easy to miss (the jump palette, every command in the
//! palette, searching old sessions, the `cosmo` command), shown once a
//! workspace is open and dismissed for good with "Got it" (ids kept in
//! `UiPrefs::tips_seen`). Drawn by the UI script `ui/surfaces/tip.js`.

use crate::i18n::{t, tf};
use crate::state::AppState;
use gpui_kit::*;
use serde::Serialize;

pub struct Tip {
    pub id: &'static str,
    pub title: &'static str,
    pub body: &'static str,
    /// The shortcut entry (`keymap`) whose keys the tip names, if any.
    pub keys: Option<&'static str>,
}

/// In the order they are offered.
pub const TIPS: [Tip; 4] = [
    Tip { id: "palette", title: "tips.palette_title", body: "tips.palette_body", keys: Some("app.palette") },
    Tip { id: "jump", title: "tips.jump_title", body: "tips.jump_body", keys: Some("worktree.jump") },
    Tip { id: "history", title: "tips.history_title", body: "tips.history_body", keys: None },
    Tip { id: "cli", title: "tips.cli_title", body: "tips.cli_body", keys: None },
];

/// The first tip not dismissed yet.
pub fn next(seen: &[String]) -> Option<&'static Tip> {
    TIPS.iter().find(|tip| !seen.iter().any(|s| s == tip.id))
}

/// The keys of a shortcut entry (`keymap`), as the user has them; none
/// when it has no chord.
pub fn keys_of(id: &str) -> Option<String> {
    let e = crate::keymap::entries().into_iter().find(|e| e.id == id)?;
    let chords = crate::keymap::effective(&e);
    (!chords.is_empty()).then(|| crate::keymap::shown(&chords))
}

thread_local! {
    /// The headless UI tests draw no tips (a card over the page would take
    /// their clicks) except in the test about them.
    static SHOWN_IN_TESTS: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The tips' own UI test: tips show on this thread.
#[cfg(test)]
pub fn show_in_tests() {
    SHOWN_IN_TESTS.with(|s| s.set(true));
}

/// What the card shows (`ui/surfaces/tip.js`, drawn by the window's
/// script as part of it).
#[derive(Serialize)]
pub struct Props {
    id: &'static str,
    title: String,
    body: String,
    keys: Option<String>,
}

/// The card, bottom centre over the page, while a tip is left; empty (id
/// "") while something is over the page (`show` false).
pub fn props(state: &Entity<AppState>, show: bool, cx: &App) -> Option<Props> {
    if cfg!(test) && !SHOWN_IN_TESTS.with(std::cell::Cell::get) {
        return None;
    }
    let tip = next(&state.read(cx).prefs.tips_seen)?;
    if !show {
        return Some(Props { id: "", title: String::new(), body: String::new(), keys: None });
    }
    let keys = tip.keys.and_then(keys_of);
    let body = match &keys {
        Some(k) => tf(tip.body, &[("keys", k)]),
        None => t(tip.body),
    };
    Some(Props { id: tip.id, title: t(tip.title), body, keys })
}

/// "Got it": the tip `id` is not offered again.
pub fn dismiss(state: &Entity<AppState>, id: &str, cx: &mut App) {
    let Some(id) = TIPS.iter().find(|t| t.id == id).map(|t| t.id) else { return };
    state.update(cx, |s, cx| {
        if !s.prefs.tips_seen.iter().any(|x| x == id) {
            s.prefs.tips_seen.push(id.to_string());
        }
        s.save_prefs();
        cx.notify();
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn tips_come_one_at_a_time_until_all_are_seen() {
        let mut seen: Vec<String> = vec![];
        let mut order = vec![];
        while let Some(t) = super::next(&seen) {
            order.push(t.id);
            seen.push(t.id.to_string());
        }
        assert_eq!(order, ["palette", "jump", "history", "cli"]);
        assert!(super::next(&seen).is_none());
        // Every tip names a shortcut that exists.
        let ids: Vec<&str> = crate::keymap::entries().iter().map(|e| e.id).collect();
        for t in &super::TIPS {
            if let Some(k) = t.keys {
                assert!(ids.contains(&k), "{k}");
            }
        }
    }
}
