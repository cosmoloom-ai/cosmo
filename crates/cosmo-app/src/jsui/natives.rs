//! Rust elements every script may place with `Native.new(id, { kind, ... })`.
//! A heavy view a surface needs (terminal, editor, diff) is registered the
//! same way by the code that owns it ([`super::bridge::native`]).

use super::bridge;
use gpui_kit::*;
use gpui_shell::HostValue;

fn num(p: &HostValue, key: &str, default: f32) -> f32 {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32).unwrap_or(default)
}

fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

fn color(p: &HostValue, key: &str) -> Option<Hsla> {
    let s = text(p, key);
    let h = s.strip_prefix('#')?;
    let v = u32::from_str_radix(h, 16).ok()?;
    Some(match h.len() {
        6 => rgb(v).into(),
        8 => rgba(v).into(),
        _ => return None,
    })
}

pub fn register(cx: &mut App) {
    // An agent's logo: `{ agent: "<agent id>", size }`.
    bridge::native(cx, "agent_glyph", |p, _, _, cx| match cosmo_core::providers::AgentKind::from_id(&text(p, "agent")) {
        Some(k) => crate::ui::agent_glyph(k, num(p, "size", 18.), cx),
        None => Empty.into_any_element(),
    });
    // A crew's badge: `{ crew: "<crew id>", size }`.
    bridge::native(cx, "crew_glyph", |p, _, _, cx| crate::ui::crew_glyph(crate::ui::crew_badge(&text(p, "crew")), num(p, "size", 18.), cx));
    // Text cut after `lines` lines with an ellipsis:
    // `{ text, lines, size, line_height, color, weight }`.
    bridge::native(cx, "clamp", |p, _, _, cx| {
        let fg = color(p, "color").unwrap_or(crate::theme::pal(cx).fg);
        let lines = num(p, "lines", 2.).max(1.) as usize;
        div()
            .w_full()
            .min_w_0()
            .text_size(px(num(p, "size", 13.)))
            .line_height(px(num(p, "line_height", 19.)))
            .text_color(fg)
            .font_weight(FontWeight(num(p, "weight", 400.)))
            .whitespace_normal()
            .line_clamp(lines)
            .text_ellipsis()
            .child(text(p, "text"))
            .into_any_element()
    });
    // Swallows the mouse over its parent (Rust's `occlude`); kit.js `shield`.
    bridge::native(cx, "shield", |_, _, _, _| div().absolute().inset_0().occlude().into_any_element());
    // Its parent floats over the page: web views under it make room.
    bridge::native(cx, "float_marker", |_, _, _, _| crate::ui::webview::float_marker().into_any_element());
    // A modal is on screen: web views hide while it is.
    bridge::native(cx, "cover", |_, _, _, _| {
        crate::ui::webview::note_cover();
        Empty.into_any_element()
    });
}
