//! The keymap overlay (Ctrl+/, Cmd+/ on macOS): every shortcut, grouped.
//! The same list is Settings › Shortcuts (`crate::keymap`). Typing
//! filters it live (`/` starts, Backspace edits, Ctrl+U clears).

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::theme::pal;
use crate::ui::*;
use gpui_kit::assets::IconName;
use gpui_kit::*;

pub enum KeymapEvent {
    Close,
}

impl EventEmitter<KeymapEvent> for KeymapHelp {}

pub struct KeymapHelp {
    focus: FocusHandle,
    filter: String,
}

impl KeymapHelp {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self { focus: cx.focus_handle(), filter: String::new() }
    }

    fn key(&mut self, ev: &KeyDownEvent, cx: &mut Context<Self>) {
        let k = &ev.keystroke;
        let m = k.modifiers;
        match k.key.as_str() {
            "escape" if !self.filter.is_empty() => self.filter.clear(),
            "escape" => cx.emit(KeymapEvent::Close),
            "backspace" => {
                self.filter.pop();
            }
            "u" if m.control => self.filter.clear(),
            _ if m.control || m.alt || m.platform => return,
            "/" if self.filter.is_empty() => {}
            "space" => self.filter.push(' '),
            _ => match k.key_char.as_deref() {
                Some(c) if !c.chars().any(char::is_control) => self.filter.push_str(c),
                _ => return,
            },
        }
        cx.notify();
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for KeymapHelp {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let shown = crate::keymap::filter(crate::keymap::groups(), &self.filter);
        let none = shown.is_empty();
        let groups = shown.into_iter().map(|(title, rows)| {
            col()
                .w(px(268.))
                .min_w_0()
                .gap(px(2.))
                .child(div().pb(px(6.)).child(section_label(t(title), cx)))
                .children(rows.into_iter().map(|(label, keys)| {
                    row().h(px(30.)).gap(px(12.)).child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(label)).child(kbd(keys, cx))
                }))
        });
        modal(cx)
            .id("keymap")
            .w(px(920.))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| this.key(ev, cx)))
            .child(modal_header(
                t("keymap.title"),
                Some(ico(IconName::Keyboard, 16., p.accent_text).into_any_element()),
                None,
                icon_button_sized("keymap-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(KeymapEvent::Close))),
                cx,
            ))
            .child(
                row()
                    .h(px(34.))
                    .mx(px(20.))
                    .mt(px(12.))
                    .px(px(10.))
                    .gap(px(8.))
                    .rounded(px(6.))
                    .bg(p.bg_sunk)
                    .child(ico(IconName::Search, 13., p.fg3))
                    .child(div().flex_1().text_size(px(13.)).text_color(if self.filter.is_empty() { p.fg3 } else { p.fg }).child(if self.filter.is_empty() { t("keymap.filter_hint") } else { self.filter.clone() })),
            )
            .when(none, |d| d.child(div().px(px(20.)).pt(px(16.)).text_size(px(13.)).text_color(p.fg3).child(t("keymap.no_match"))))
            .child(div().id("keymap-scroll").max_h(px(520.)).overflow_y_scrollbar().child(row().items_start().flex_wrap().gap(px(32.)).px(px(20.)).pt(px(16.)).pb(px(20.)).children(groups)))
    }
}
