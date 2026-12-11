//! Feature tips (`feature-tips/`): one small card at a time about a
//! feature that is easy to miss (the jump palette, every command in the
//! palette, searching old sessions, the `cosmo` command), shown once a
//! workspace is open and dismissed for good with "Got it" (ids kept in
//! `UiPrefs::tips_seen`).

use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use gpui_kit::assets::IconName;
use gpui_kit::*;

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

fn keys_of(id: &str) -> Option<String> {
    let e = crate::keymap::entries().into_iter().find(|e| e.id == id)?;
    let chords = crate::keymap::effective(&e);
    (!chords.is_empty()).then(|| crate::keymap::shown(&chords))
}

/// The card, bottom left over the page (`show`: nothing else is in the way).
pub fn card(state: &Entity<AppState>, show: bool, cx: &App) -> Option<AnyElement> {
    if !show || cfg!(test) {
        return None;
    }
    let tip = next(&state.read(cx).prefs.tips_seen)?;
    let p = pal(cx);
    let keys = tip.keys.and_then(keys_of);
    let body = match &keys {
        Some(k) => tf(tip.body, &[("keys", k)]),
        None => t(tip.body),
    };
    let id = tip.id;
    let st = state.clone();
    Some(
        // Bottom centre, clear of the sidebar and of the toasts.
        div()
            .absolute()
            .left_0()
            .right_0()
            .bottom(px(44.))
            .flex()
            .justify_center()
            .child(
                col()
                    .id("feature-tip")
                    .w(px(300.))
                    .p(px(12.))
                    .gap(px(6.))
                    .rounded(px(10.))
                    .bg(p.sheet)
                    .border_1()
                    .border_color(p.line_strong)
                    .shadow(p.sheet_shadow())
                    // A web view under the tip (the screens canvas) makes room.
                    .child(crate::ui::webview::float_marker())
                    .child(
                        row()
                            .gap(px(8.))
                            .child(ico(IconName::Sparkles, 13., p.accent_text))
                            .child(div().flex_1().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t(tip.title)))
                            .when_some(keys, |d, k| d.child(kbd(k, cx))),
                    )
                    .child(div().text_size(px(12.)).text_color(p.fg2).whitespace_normal().child(body))
                    .child(row().child(div().flex_1()).child(btn("tip-ok", t("tips.got_it"), Btn::Secondary, true, cx).on_click(move |_, _, cx| {
                        st.update(cx, |s, cx| {
                            if !s.prefs.tips_seen.iter().any(|x| x == id) {
                                s.prefs.tips_seen.push(id.to_string());
                            }
                            s.save_prefs();
                            cx.notify();
                        });
                    }))),
            )
            .into_any_element(),
    )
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
