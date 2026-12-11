//! Design-system pieces (design v2) shared by every view. Views compose
//! these instead of styling from scratch, so the app stays consistent:
//! 4 px grid, 13/20 body text, radii 4/6/8/10/12, hairlines, one primary
//! button per group and status shown by shape as well as colour.

pub mod agent_picker;
pub mod confirm;
pub mod floating_terminal;
pub mod motion;
pub mod system;
pub mod terminal;
pub mod webview;

pub use confirm::{Confirm, confirm_dialog};

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::fonts::MONO;
use crate::theme::{Pal, alpha, pal};
use cosmo_core::attention::Level;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::providers::AgentKind;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputState};
use gpui_kit::component::{Icon, Sizable as _};
use gpui_kit::*;

pub use crate::i18n::{t, tf};
pub use gpui_kit::prelude::FluentBuilder;

pub fn icon(name: IconName) -> Icon {
    Icon::new(name)
}

/// Icon at a fixed pixel size with a colour.
pub fn ico(name: IconName, size: f32, color: Hsla) -> Icon {
    Icon::new(name).size(px(size)).text_color(color)
}

pub fn row() -> Div {
    div().flex().flex_row().items_center()
}

pub fn col() -> Div {
    div().flex().flex_col()
}

pub fn scroll(id: impl Into<ElementId>) -> Stateful<Div> {
    hit(id).size_full().overflow_y_scroll()
}

/// Header of a flat panel or a Project view: 48 px, title + numbers + actions.
pub fn panel_header(title: impl Into<SharedString>, meta: Option<AnyElement>, actions: impl IntoElement, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .h(px(48.))
        .flex_none()
        .pl(px(20.))
        .pr(px(12.))
        .gap(px(8.))
        .border_b_1()
        .border_color(p.sheet_line)
        .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title.into()))
        .children(meta)
        .child(div().flex_1())
        .child(row().gap(px(4.)).child(actions))
}

/// Frame of a Project view: header above scrollable content. (Older pages
/// call this `page`.)
pub fn page(id: &'static str, title: impl Into<SharedString>, actions: impl IntoElement, body: impl IntoElement, cx: &App) -> Div {
    col()
        .size_full()
        .min_h_0()
        .child(panel_header(title, None, actions, cx))
        .child(div().id(id).flex_1().min_h_0().child(body))
}

pub fn card(cx: &App) -> Div {
    let p = pal(cx);
    col().bg(p.card).rounded(px(10.)).shadow(p.card_shadow())
}

/// Small group label: 11/16, semibold, sentence case.
pub fn section_label(text: impl Into<SharedString>, cx: &App) -> Div {
    let p = pal(cx);
    div().text_size(px(11.)).line_height(px(16.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg3).child(text.into())
}

pub fn muted(text: impl Into<SharedString>, cx: &App) -> Div {
    div().text_size(px(12.)).line_height(px(18.)).text_color(pal(cx).fg3).child(text.into())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Neutral,
    Accent,
    Ok,
    Err,
    Info,
}

pub fn tone_color(tone: Tone, p: &Pal) -> Hsla {
    match tone {
        Tone::Neutral => p.fg2,
        Tone::Accent => p.accent_text,
        Tone::Ok => p.st_done,
        Tone::Err => p.st_err,
        Tone::Info => p.t_blue,
    }
}

/// Small rounded label (20 px, radius 4).
pub fn tag(text: impl Into<SharedString>, tone: Tone, cx: &App) -> Div {
    let p = pal(cx);
    let c = tone_color(tone, &p);
    let bg = match tone {
        Tone::Neutral => p.bg_sunk,
        Tone::Accent => p.accent_soft,
        Tone::Err => p.st_err_soft,
        _ => alpha(c, 0.12),
    };
    row()
        .h(px(20.))
        .px(px(6.))
        .rounded(px(4.))
        .text_size(px(11.))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(c)
        .bg(bg)
        .flex_none()
        .whitespace_nowrap()
        .child(text.into())
}

/// Priority badge: Must (teal soft) · Should (neutral) · Could (outline).
pub fn badge(text: impl Into<SharedString>, level: u8, cx: &App) -> Div {
    let p = pal(cx);
    let d = row()
        .h(px(20.))
        .px(px(6.))
        .rounded(px(4.))
        .text_size(px(11.))
        .font_weight(FontWeight::SEMIBOLD)
        .flex_none()
        .whitespace_nowrap()
        .child(text.into());
    match level {
        0 => d.bg(p.accent_soft).text_color(p.accent_text),
        1 => d.bg(p.bg_sunk).text_color(p.fg2).border_1().border_color(p.line),
        _ => d.text_color(p.fg3).border_1().border_color(p.line),
    }
}

/// Monospace ref chip (branch, tag, hash). `head` = teal soft.
pub fn ref_chip(text: impl Into<SharedString>, head: bool, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .h(px(20.))
        .px(px(6.))
        .gap(px(4.))
        .rounded(px(4.))
        .font_family(MONO)
        .text_size(px(11.))
        .font_weight(FontWeight::MEDIUM)
        .flex_none()
        .whitespace_nowrap()
        .when(head, |d| d.bg(p.accent_soft).text_color(p.accent_text).border_1().border_color(alpha(p.accent, 0.45)))
        .when(!head, |d| d.text_color(p.fg2).border_1().border_color(p.line_strong))
        .child(ico(IconName::GitBranch, 11., if head { p.accent_text } else { p.fg3 }))
        .child(text.into())
}

/// Monospace code chip, e.g. a rule code.
pub fn code(text: impl Into<SharedString>, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .h(px(20.))
        .px(px(6.))
        .rounded(px(4.))
        .bg(p.bubble)
        .font_family(MONO)
        .text_size(px(11.))
        .text_color(p.fg2)
        .flex_none()
        .whitespace_nowrap()
        .child(text.into())
}

/// Keyboard hint: 18 px, outlined, 11 px.
pub fn kbd(text: impl Into<SharedString>, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .h(px(18.))
        .px(px(5.))
        .rounded(px(4.))
        .flex_none()
        .text_size(px(11.))
        .line_height(px(16.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(p.fg3)
        .whitespace_nowrap()
        .when(!p.dark, |d| d.bg(p.sheet))
        .border_1().border_color(p.line_strong)
        .child(text.into())
}

/// "+12 −3" in mono 11.
pub fn nums(added: u32, removed: u32, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .gap(px(6.))
        .flex_none()
        .font_family(MONO)
        .text_size(px(11.))
        .font_weight(FontWeight::MEDIUM)
        .child(div().text_color(p.add).child(format!("+{added}")))
        .child(div().text_color(p.del).child(format!("\u{2212}{removed}")))
}

pub fn dot(color: Hsla, size: f32) -> Div {
    div().size(px(size)).rounded_full().bg(color).flex_none()
}

/// Where an agent stands; shown by shape and colour.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Status {
    Working,
    Waiting,
    Done,
    /// Done while the user was not looking ("done"; see
    /// `cosmo_core::attention`), until the user opens it.
    Unseen,
    Idle,
    Error,
}

impl Status {
    pub fn of_run(r: &RunInfo) -> Status {
        Status::of_level(Level::of(r))
    }

    pub fn of_level(l: Level) -> Status {
        match l {
            Level::Idle => Status::Idle,
            Level::Done => Status::Done,
            Level::Working => Status::Working,
            Level::Unseen => Status::Unseen,
            Level::Error => Status::Error,
            Level::NeedsYou => Status::Waiting,
        }
    }

    fn level(self) -> Level {
        match self {
            Status::Idle => Level::Idle,
            Status::Done => Level::Done,
            Status::Working => Level::Working,
            Status::Unseen => Level::Unseen,
            Status::Error => Level::Error,
            Status::Waiting => Level::NeedsYou,
        }
    }

    /// Needs you › error › done, unseen › working › done › idle (the
    /// roll-up; a group shows its most urgent session).
    pub fn urgency(self) -> u8 {
        self.level() as u8
    }

    pub fn key(self) -> &'static str {
        match self {
            Status::Working => "agentstate.working",
            Status::Waiting => "agentstate.waiting",
            Status::Done => "agentstate.done",
            Status::Unseen => "agentstate.unseen",
            Status::Idle => "agentstate.idle",
            Status::Error => "agentstate.error",
        }
    }

    pub fn color(self, p: &Pal) -> Hsla {
        match self {
            Status::Working => p.st_run,
            Status::Waiting => p.st_wait,
            Status::Done | Status::Unseen => p.st_done,
            Status::Idle => p.st_idle,
            Status::Error => p.st_err,
        }
    }

    pub fn text_color(self, p: &Pal) -> Hsla {
        match self {
            Status::Working => p.accent_text,
            Status::Waiting => p.st_wait_text,
            Status::Error => p.st_err,
            _ => p.fg3,
        }
    }
}

/// Status dot in a 14 px box: ¾ ring (working), dot + halo (needs you),
/// dot (done), dot + green halo (done, unseen), hollow ring (idle),
/// diamond (error).
pub fn status_dot(s: Status, cx: &App) -> Div {
    let p = pal(cx);
    let boxed = div().size(px(14.)).flex_none().flex().items_center().justify_center().relative();
    match s {
        Status::Working => boxed
            .child(svg().path("ui/ring-track.svg").absolute().top(px(1.5)).left(px(1.5)).size(px(11.)).text_color(p.st_run_track))
            .child(svg().path("ui/ring-arc.svg").absolute().top(px(1.5)).left(px(1.5)).size(px(11.)).text_color(p.st_run)),
        Status::Waiting => boxed.child(div().size(px(14.)).rounded_full().bg(p.st_wait_soft).flex().items_center().justify_center().child(dot(p.st_wait, 8.))),
        Status::Done => boxed.child(dot(p.st_done, 8.)),
        Status::Unseen => boxed.child(div().size(px(14.)).rounded_full().bg(alpha(p.st_done, 0.22)).flex().items_center().justify_center().child(dot(p.st_done, 8.))),
        Status::Idle => boxed.child(div().size(px(8.)).rounded_full().border(px(1.5)).border_color(p.st_idle)),
        Status::Error => boxed.child(svg().path("ui/diamond.svg").size(px(10.)).text_color(p.st_err)),
    }
}

/// One option of a segmented control; chain `.on_click(...)`.
/// A clickable element with id `id`. Headless UI tests find it by that id
/// (`debug_bounds`; recorded only in test builds).
pub fn hit(id: impl Into<ElementId>) -> Stateful<Div> {
    let id: ElementId = id.into();
    let name = id.to_string();
    div().debug_selector(move || name).id(id)
}

pub fn seg(id: impl Into<ElementId>, label: impl Into<SharedString>, selected: bool, cx: &App) -> Stateful<Div> {
    seg_icon(id, None, label, selected, cx)
}

pub fn seg_icon(id: impl Into<ElementId>, lead: Option<IconName>, label: impl Into<SharedString>, selected: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let label: SharedString = label.into();
    hit(id)
        .h(px(24.))
        .px(px(10.))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(6.))
        .rounded(px(6.))
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .whitespace_nowrap()
        .cursor_pointer()
        .when(selected, |d| {
            let mut sh = p.ring(p.seg_on_ring);
            if !p.dark {
                sh.push(BoxShadow { color: alpha(p.fg, 0.06), offset: point(px(0.), px(1.)), blur_radius: px(2.), spread_radius: px(0.), inset: false });
            }
            d.bg(p.seg_on).text_color(p.fg).shadow(sh)
        })
        .when(!selected, |d| d.text_color(p.fg2).hover(|s| s.text_color(p.fg)))
        .when_some(lead, |d, n| d.child(ico(n, 12., if selected { p.fg2 } else { p.fg3 })))
        .when(!label.is_empty(), |d| d.child(label))
}

/// Count shown inside a segment.
pub fn seg_count(n: usize, cx: &App) -> Div {
    div().text_size(px(11.)).font_weight(FontWeight::MEDIUM).text_color(pal(cx).fg3).child(n.to_string())
}

/// Container for [`seg`] items: sunk track, radius 8.
pub fn segmented(cx: &App) -> Div {
    let p = pal(cx);
    row().p(px(2.)).gap(px(2.)).rounded(px(8.)).bg(p.bg_sunk).border_1().border_color(p.line).flex_none()
}

/// A plain clickable row with hover; `selected` uses the soft teal tint.
pub fn clickable(id: impl Into<ElementId>, selected: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    hit(id)
        .cursor_pointer()
        .rounded(px(6.))
        .when(selected, |d| d.bg(p.sel))
        .when(!selected, |d| d.hover(|s| s.bg(p.hover)))
}

/// Square 28 px icon button with a tooltip.
pub fn icon_button(id: impl Into<ElementId>, name: IconName, tip: impl Into<SharedString>, cx: &App) -> Stateful<Div> {
    icon_button_sized(id, name, tip, 28., 16., cx)
}

pub fn icon_button_sized(id: impl Into<ElementId>, name: IconName, tip: impl Into<SharedString>, size: f32, icon_size: f32, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let tip: SharedString = tip.into();
    hit(id)
        .size(px(size))
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(6.))
        .cursor_pointer()
        .text_color(p.fg2)
        .hover(|s| s.bg(p.hover).text_color(p.fg))
        .when(!tip.is_empty(), |d| d.tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx)))
        .child(icon(name).size(px(icon_size)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Btn {
    Primary,
    Secondary,
    Ghost,
    Danger,
}

/// Button, 28 px (or 24 px with `small`): primary teal, secondary outlined,
/// ghost text only, danger red text. One primary per group.
pub fn btn(id: impl Into<ElementId>, label: impl Into<SharedString>, kind: Btn, small: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let label: SharedString = label.into();
    hit(id)
        .h(px(if small { 24. } else { 28. }))
        .px(px(if small { 8. } else { 12. }))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(if small { 6. } else { 8. }))
        .rounded(px(6.))
        .text_size(px(if small { 12. } else { 13. }))
        .font_weight(if kind == Btn::Primary { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .whitespace_nowrap()
        .cursor_pointer()
        .flex_none()
        .map(|d| match kind {
            Btn::Primary => d.bg(p.accent).text_color(p.accent_fg).hover(|s| s.bg(p.accent_hover)),
            Btn::Secondary => d.when(!p.dark, |d| d.bg(p.sheet)).text_color(p.fg).border_1().border_color(p.line_strong).hover(|s| s.bg(p.hover)),
            Btn::Ghost => d.text_color(p.fg2).hover(|s| s.bg(p.hover).text_color(p.fg)),
            Btn::Danger => d.text_color(p.st_err).hover(|s| s.bg(p.st_err_soft)),
        })
        .when(!label.is_empty(), |d| d.child(label))
}

/// [`btn`] with a leading icon.
pub fn btn_icon(id: impl Into<ElementId>, name: IconName, label: impl Into<SharedString>, kind: Btn, small: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let color = match kind {
        Btn::Primary => p.accent_fg,
        Btn::Danger => p.st_err,
        _ => p.fg2,
    };
    let label: SharedString = label.into();
    btn(id, "", kind, small, cx).child(ico(name, if small { 12. } else { 14. }, color)).child(label)
}

/// Older call sites: primary or outlined, with an optional leading icon.
pub fn button(id: impl Into<ElementId>, label: impl Into<SharedString>, name: Option<IconName>, primary: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let kind = if primary { Btn::Primary } else { Btn::Secondary };
    let label: SharedString = label.into();
    hit(id)
        .h(px(28.))
        .px(px(12.))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(8.))
        .rounded(px(6.))
        .text_size(px(13.))
        .font_weight(if primary { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .whitespace_nowrap()
        .cursor_pointer()
        .flex_none()
        .map(|d| match kind {
            Btn::Primary => d.bg(p.accent).text_color(p.accent_fg).hover(|s| s.bg(p.accent_hover)),
            _ => d.when(!p.dark, |d| d.bg(p.sheet)).text_color(p.fg).border_1().border_color(p.line_strong).hover(|s| s.bg(p.hover)),
        })
        .when_some(name, |d, n| d.child(icon(n).size(px(14.)).text_color(if primary { p.accent_fg } else { p.fg2 })))
        .child(label)
}

pub fn danger_button(id: impl Into<ElementId>, label: impl Into<SharedString>, cx: &App) -> Stateful<Div> {
    btn(id, label, Btn::Danger, false, cx)
}

/// Chip, 24 px: outlined or ghost.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum ChipKind {
    Outline,
    Ghost,
}

pub fn chip(id: impl Into<ElementId>, label: impl Into<SharedString>, lead: Option<IconName>, kind: ChipKind, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let (fg, bg, ring) = match kind {
        ChipKind::Outline => (p.fg2, None::<Hsla>, Some(p.line)),
        ChipKind::Ghost => (p.fg2, None, None),
    };
    hit(id)
        .h(px(24.))
        .px(px(8.))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(6.))
        .rounded(px(6.))
        .text_size(px(12.))
        .font_weight(FontWeight::MEDIUM)
        .text_color(fg)
        .whitespace_nowrap()
        .flex_none()
        .cursor_pointer()
        .when_some(bg, |d, b| d.bg(b))
        .when_some(ring, |d, r| d.border_1().border_color(r))
        .hover(|s| s.bg(p.hover))
        .when_some(lead, |d, n| d.child(ico(n, 12., fg)))
        .child(label.into())
}

/// Switch, 32×18, teal when on.
pub fn switch(id: impl Into<ElementId>, on: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    let knob = if on && p.dark { crate::theme::hex(0x062320) } else { crate::theme::hex(0xffffff) };
    hit(id)
        .w(px(32.))
        .h(px(18.))
        .flex_none()
        .rounded(px(9.))
        .relative()
        .cursor_pointer()
        .bg(if on { p.accent } else { p.line_strong })
        .child(
            div()
                .absolute()
                .top(px(2.))
                .left(px(if on { 16. } else { 2. }))
                .size(px(14.))
                .rounded_full()
                .bg(knob)
                .shadow(vec![BoxShadow { color: alpha(crate::theme::hex(0x000000), 0.2), offset: point(px(0.), px(1.)), blur_radius: px(2.), spread_radius: px(0.), inset: false }]),
        )
}

/// A text field drawn as the design's input: 32 px, inset border,
/// focus = teal edge + soft ring.
pub fn text_field(state: &Entity<InputState>, focused: bool, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .h(px(32.))
        .px(px(4.))
        .rounded(px(6.))
        .bg(if p.dark { p.bg_sunk } else { p.sheet })
        .shadow(if focused { p.focus_ring() } else { p.ring(p.line_strong) })
        .child(div().flex_1().min_w_0().child(Input::new(state).appearance(false).small()))
}

/// Whether an input currently has the keyboard.
pub fn is_focused(state: &Entity<InputState>, window: &Window, cx: &App) -> bool {
    state.read(cx).focus_handle(cx).is_focused(window)
}

/// Centered placeholder: one line + one optional button.
pub fn empty(name: IconName, title: impl Into<SharedString>, hint: impl Into<SharedString>, cx: &App) -> Div {
    let p = pal(cx);
    let hint: SharedString = hint.into();
    col()
        .size_full()
        .items_center()
        .justify_center()
        .gap(px(8.))
        .p(px(32.))
        .child(ico(name, 20., p.fg4))
        .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(title.into()))
        .when(!hint.is_empty(), |d| d.child(div().text_size(px(12.)).text_color(p.fg3).max_w(px(360.)).text_center().child(hint)))
}

/// Field label above a control.
pub fn field(label: impl Into<SharedString>, control: impl IntoElement, cx: &App) -> Div {
    col().gap(px(6.)).child(div().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(pal(cx).fg2).child(label.into())).child(control)
}

/// Busy marker: three teal dots + label.
pub fn busy(label: impl Into<SharedString>, cx: &App) -> Div {
    let p = pal(cx);
    row().gap(px(10.)).text_size(px(13.)).text_color(p.fg2).child(working_dots(cx)).child(label.into())
}

/// Three accent dots in a loop: each in turn brightens and lifts a little,
/// left to right (drawn still when motion is reduced).
pub fn working_dots(cx: &App) -> Div {
    let p = pal(cx);
    let accent = p.accent;
    row().h(px(8.)).gap(px(3.)).flex_none().items_center().children((0..3usize).map(move |i| {
        dot(accent, 4.).with_animation(("working-dot", i), Animation::new(std::time::Duration::from_millis(1200)).repeat(), move |d, t| {
            let k = dot_wave(t - i as f32 * 0.18);
            d.opacity(0.3 + 0.7 * k).relative().top(px(-2. * k))
        })
    }))
}

/// 0 → 1 → 0 over the first 60 % of a loop, then rest (`t` in loops).
fn dot_wave(t: f32) -> f32 {
    let ph = t.rem_euclid(1.0);
    if ph < 0.6 { (1.0 - (ph / 0.6 * std::f32::consts::TAU).cos()) / 2.0 } else { 0.0 }
}

/// Run a blocking job on its own thread and resolve on the UI thread.
pub fn blocking<T: Send + 'static>(cx: &App, f: impl FnOnce() -> T + Send + 'static) -> Task<Option<T>> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    let exec = cx.background_executor().clone();
    cx.foreground_executor().spawn(async move {
        loop {
            match rx.try_recv() {
                Ok(v) => return Some(v),
                Err(std::sync::mpsc::TryRecvError::Disconnected) => return None,
                Err(std::sync::mpsc::TryRecvError::Empty) => exec.timer(std::time::Duration::from_millis(30)).await,
            }
        }
    })
}

/// Select trigger: 32 px input look, value + chevron.
pub fn select(id: impl Into<ElementId>, label: impl Into<SharedString>, lead: Option<AnyElement>, open: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    hit(id)
        .h(px(32.))
        .px(px(10.))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(8.))
        .rounded(px(6.))
        .bg(if p.dark { p.bg_sunk } else { p.sheet })
        .shadow(if open { p.focus_ring() } else { p.ring(p.line_strong) })
        .text_size(px(13.))
        .text_color(p.fg)
        .cursor_pointer()
        .children(lead)
        .child(div().flex_1().min_w_0().truncate().child(label.into()))
        .child(ico(IconName::ChevronDown, 12., p.fg4))
}

/// Older trigger name.
pub fn dropdown(id: impl Into<ElementId>, label: impl Into<SharedString>, lead: Option<IconName>, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    select(id, label, lead.map(|n| ico(n, 14., p.fg3).into_any_element()), false, cx)
}

/// Floating menu placed under the element that precedes it in a column.
/// `on_close` fires on a click outside the menu.
#[allow(dead_code)] // No Rust view uses it now; the Rust kit goes with the last of them.
pub fn menu(items: Vec<AnyElement>, on_close: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static, cx: &App) -> impl IntoElement {
    menu_w(items, 200., on_close, cx)
}

pub fn menu_w(items: Vec<AnyElement>, width: f32, on_close: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static, cx: &App) -> impl IntoElement {
    menu_box(items, width, false, on_close, cx)
}

/// The same menu opening upwards, for a trigger at the window's bottom
/// (the composer's chips): put it before the trigger in a column.
pub fn menu_up(items: Vec<AnyElement>, width: f32, on_close: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static, cx: &App) -> impl IntoElement {
    menu_box(items, width, true, on_close, cx)
}

fn menu_box(items: Vec<AnyElement>, width: f32, up: bool, on_close: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static, cx: &App) -> Div {
    webview::note_cover();
    let p = pal(cx);
    let place = anchored().snap_to_window_with_margin(px(8.));
    let place = if up { place.anchor(Anchor::BottomLeft) } else { place };
    // The floating layer is placed absolutely: on its own in the column it
    // would sit at the column's top, over its trigger. A zero-height line
    // next to the trigger puts it just under it (or just over it).
    let line = std::rc::Rc::new(std::cell::Cell::new(Bounds::<Pixels>::default()));
    let seen = line.clone();
    // A press on the trigger itself is left to the trigger (it toggles the
    // menu shut); closing here first would have its click open it again.
    let on_close = move |ev: &MouseDownEvent, window: &mut Window, cx: &mut App| {
        if !on_trigger(seen.get(), up, ev.position) {
            on_close(ev, window, cx);
        }
    };
    div().w_full().h_0().child(canvas({
        let line = line.clone();
        move |bounds, _, _| line.set(bounds)
    }, |_, _, _, _| {}).absolute().size_full()).child(deferred(
        place.child(
            col()
                .debug_selector(|| "menu".into())
                .id("menu")
                .when(up, |d| d.mb(px(4.)))
                .when(!up, |d| d.mt(px(4.)))
                .min_w(px(width))
                // Long menus (a workspace's, a worktree's) show whole; past
                // this they scroll, with a scrollbar.
                .max_h(px(520.))
                .overflow_hidden()
                .py(px(4.))
                .bg(p.raised)
                .rounded(px(10.))
                .shadow(p.pop_shadow())
                // A click on an item must not also reach what lies under the menu.
                .occlude()
                .on_mouse_down_out(on_close)
                .child(menu_items(items))
                // Drops in from just under its trigger (rises from just over it).
                .with_animation("menu-in", motion::animation(motion::QUICK), move |d, v| {
                    let gap = px(4. - 4. * (1. - v));
                    if up { d.opacity(v).mb(gap) } else { d.opacity(v).mt(gap) }
                }),
        ),
    )
    .with_priority(2))
}

/// Is `at` on the trigger of a menu whose placing line is `line`: the
/// band just over it (just under it for a menu that opens upwards)?
fn on_trigger(line: Bounds<Pixels>, up: bool, at: Point<Pixels>) -> bool {
    const BAND: f32 = 32.;
    let (top, bottom) = if up { (line.top(), line.top() + px(BAND)) } else { (line.top() - px(BAND), line.top()) };
    line.size.width > px(0.) && at.x >= line.left() && at.x <= line.right() && at.y >= top && at.y <= bottom
}

/// A menu's rows: they scroll, with a scrollbar, once they are taller than
/// the menu may be (a flex item that can shrink below its content). Inside
/// the menu box, not the box itself: the scroll wrapper's own box would not
/// keep the menu's size in its floating layer.
#[track_caller]
fn menu_items(items: Vec<AnyElement>) -> impl IntoElement {
    div().min_h_0().flex().flex_col().overflow_y_scrollbar().children(items)
}

/// A context menu at `position` (window coordinates, e.g. where the
/// right-click was); `on_close` fires on a click outside it.
pub fn menu_at(position: Point<Pixels>, items: Vec<AnyElement>, width: f32, on_close: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static, cx: &App) -> impl IntoElement {
    webview::note_cover();
    let p = pal(cx);
    deferred(
        anchored().position(position).snap_to_window_with_margin(px(8.)).child(
            col()
                .id("ctx-menu")
                .min_w(px(width))
                // A long menu scrolls, with a scrollbar, instead of running off the window.
                .max_h(px(520.))
                .overflow_hidden()
                .py(px(4.))
                .bg(p.raised)
                .rounded(px(10.))
                .shadow(p.pop_shadow())
                .occlude()
                .on_mouse_down_out(on_close)
                .child(menu_items(items))
                .with_animation("ctx-menu-in", motion::animation(motion::QUICK), |d, v| d.opacity(v)),
        ),
    )
    .with_priority(2)
}

/// Text the mouse can select (drag, double-click a word, triple-click a
/// line) and Ctrl+C / Cmd+C copies: one run in the window's text selection
/// (GPUI Base's, mounted by its `Root`), so a drag goes on across runs.
/// `id` must be unique under the nearest element with an id. It takes the
/// surrounding text style (size, colour, wrapping, truncation).
pub fn selectable(id: impl Into<ElementId>, text: impl Into<SharedString>, cx: &App) -> gpui_kit::base::SelectableText {
    gpui_kit::base::SelectableText::new(id, text).selection_color(selection_color(cx))
}

/// The selected-text tint (the accent, as in text fields and terminals).
pub fn selection_color(cx: &App) -> Hsla {
    alpha(pal(cx).accent, 0.28)
}

/// Menu section label.
pub fn menu_label(text: impl Into<SharedString>, cx: &App) -> AnyElement {
    div().px(px(12.)).pt(px(8.)).pb(px(4.)).child(section_label(text, cx)).into_any_element()
}

pub fn menu_sep(cx: &App) -> AnyElement {
    div().h(px(1.)).my(px(4.)).bg(pal(cx).line).into_any_element()
}

/// One menu row (32 px): optional lead, label, check when selected.
pub fn menu_item(id: impl Into<ElementId>, label: impl Into<SharedString>, selected: bool, cx: &App) -> Stateful<Div> {
    menu_row(id, None, label, None, selected, cx)
}

pub fn menu_row(id: impl Into<ElementId>, lead: Option<AnyElement>, label: impl Into<SharedString>, trail: Option<AnyElement>, selected: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    hit(id)
        .h(px(32.))
        .mx(px(4.))
        .px(px(8.))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(10.))
        .rounded(px(6.))
        .cursor_pointer()
        .text_size(px(13.))
        .text_color(p.fg)
        .whitespace_nowrap()
        .hover(|s| s.bg(p.hover))
        .when(selected, |d| d.bg(p.sel))
        .children(lead)
        .child(div().flex_1().min_w_0().truncate().child(label.into()))
        .children(trail)
        .when(selected, |d| d.child(ico(IconName::Check, 13., p.accent_text)))
}

/// An agent's mark: Claude, Codex and Antigravity have theirs (LobeHub
/// Icons, MIT; THIRD_PARTY_NOTICES.md), others their logo from
/// [`agent_logo`]; every other agent a two-letter tile.
pub fn agent_glyph(kind: AgentKind, size: f32, cx: &App) -> AnyElement {
    let p = pal(cx);
    match kind.id() {
        "claude_code" | "claude_agent_teams" => svg().path("agents/claude.svg").size(px(size)).flex_none().text_color(rgb(0xD97757)).into_any_element(),
        "codex" => svg().path("agents/codex.svg").size(px(size)).flex_none().text_color(p.fg).into_any_element(),
        "antigravity" => img("agents/antigravity.svg").size(px(size)).flex_none().into_any_element(),
        id if let Some(logo) = agent_logo(id) => match logo {
            // One-colour marks take the text colour, so they read on either theme.
            Logo::Mark(file) => svg().path(format!("agents/{file}.svg")).size(px(size)).flex_none().text_color(p.fg).into_any_element(),
            Logo::Colour(file) => img(format!("agents/{file}.svg")).size(px(size)).flex_none().into_any_element(),
            // A project's square picture, rounded like the monogram tiles.
            Logo::Picture(file) => img(format!("agents/{file}.png")).size(px(size)).flex_none().rounded(px(size * 0.25)).into_any_element(),
        },
        id => {
            const COLORS: [u32; 6] = [0x2b2f35, 0x1f2a44, 0x5b4bc4, 0x2f6f68, 0x7a4a2e, 0x4a3f6b];
            let hash = id.bytes().fold(7u32, |h, b| h.wrapping_mul(31).wrapping_add(b as u32));
            let tile = size.max(14.);
            div()
                .size(px(tile))
                .flex_none()
                .rounded(px(tile * 0.25))
                .bg(rgb(COLORS[hash as usize % COLORS.len()]))
                .text_color(rgb(0xFFFFFF))
                .text_size(px((tile * 0.5).max(7.5)))
                .font_weight(FontWeight::BOLD)
                .flex()
                .items_center()
                .justify_center()
                .child(monogram(kind.label()))
                .into_any_element()
        }
    }
}

/// An agent's logo in `assets/agents/`.
enum Logo {
    /// `<file>.svg` in one colour, drawn in the text colour.
    Mark(&'static str),
    /// `<file>.svg` in its own colours.
    Colour(&'static str),
    /// `<file>.png`: the project's own picture (its GitHub organisation's).
    Picture(&'static str),
}

/// An agent's logo. Marks from LobeHub Icons (MIT) and Simple Icons (CC0),
/// pictures from the projects' GitHub organisations; they are their owners'
/// (THIRD_PARTY_NOTICES.md). Agents without one get a monogram.
fn agent_logo(id: &str) -> Option<Logo> {
    use Logo::{Colour, Mark, Picture};
    Some(match id {
        "copilot" => Mark("copilot"),
        "cursor" => Mark("cursor"),
        "opencode" | "opencode2" => Mark("opencode"),
        "grok" => Mark("grok"),
        "kimi" => Mark("kimi"),
        "qwen_code" => Colour("qwen"),
        "kiro" => Colour("kiro"),
        "goose" => Mark("goose"),
        "amp" => Colour("amp"),
        "kilocode" => Mark("kilocode"),
        "cline" => Mark("cline"),
        "devin" => Colour("devin"),
        "mistral_vibe" => Colour("mistral"),
        "qoder" | "qoder_cn" => Mark("qoder"),
        "zcode" => Mark("zai"),
        "codebuddy" => Colour("codebuddy"),
        "command_code" => Mark("commandcode"),
        "pi" => Mark("pi"),
        "minimax_code" => Colour("minimax"),
        "muse" => Colour("meta"),
        "hermes" => Mark("hermes"),
        "rovo_dev" => Mark("atlassian"),
        "openclaw" => Colour("openclaw"),
        "trae" => Colour("trae"),
        "mimo_code" => Mark("mimo"),
        "aider" => Picture("aider"),
        "continue" => Picture("continue"),
        "droid" => Picture("factory"),
        "crush" => Picture("charm"),
        "auggie" => Picture("augment"),
        "codebuff" | "freebuff" => Picture("codebuff"),
        "prime_agent" => Picture("primeintellect"),
        "ante" => Picture("antigma"),
        "autohand" => Picture("autohand"),
        _ => return None,
    })
}

/// "OpenCode" → "OC", "Kimi Code" → "KC", "aider" → "AI".
pub fn monogram(label: &str) -> String {
    let caps: String = label.chars().filter(|c| c.is_ascii_uppercase()).take(2).collect();
    if caps.chars().count() == 2 {
        return caps;
    }
    let words: Vec<&str> = label.split_whitespace().collect();
    if words.len() >= 2 {
        return words.iter().take(2).filter_map(|w| w.chars().next()).collect::<String>().to_uppercase();
    }
    label.chars().filter(|c| c.is_alphanumeric()).take(2).collect::<String>().to_uppercase()
}

/// The icons a crew's badge draws from ([`cosmo_core::crew::Badge::icon`]).
pub const CREW_ICONS: [IconName; cosmo_core::crew::BADGE_ICONS as usize] = [
    IconName::Users,
    IconName::Rocket,
    IconName::Zap,
    IconName::Compass,
    IconName::Flame,
    IconName::Leaf,
    IconName::Atom,
    IconName::Anchor,
    IconName::Gem,
    IconName::Mountain,
    IconName::Telescope,
    IconName::Puzzle,
];

/// A crew badge's colour ([`cosmo_core::crew::Badge::tone`]): the
/// workspace badge colours.
pub fn crew_tone(tone: u8) -> Hsla {
    let hex = crate::shell::side_prefs::BADGE_COLORS[tone as usize % crate::shell::side_prefs::BADGE_COLORS.len()];
    crate::theme::hex(crate::shell::side_prefs::parse_hex(hex).unwrap_or(0x14b8a6))
}

/// The badges of the crews Cosmo has read, by crew id, for rows that know
/// only a run's crew id (the sidebar, the session header, the Inbox).
static CREW_BADGES: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, cosmo_core::crew::Badge>>> = std::sync::LazyLock::new(Default::default);

/// Remember the crews' badges (after reading or saving a workspace's crews).
pub fn note_crews(crews: &[cosmo_core::crew::Crew]) {
    if let Ok(mut m) = CREW_BADGES.lock() {
        for c in crews {
            m.insert(c.id.clone(), c.badge());
        }
    }
}

/// A crew's badge by id: the noted one, else the one its id gives.
pub fn crew_badge(id: &str) -> cosmo_core::crew::Badge {
    CREW_BADGES.lock().ok().and_then(|m| m.get(id).copied()).unwrap_or_else(|| cosmo_core::crew::Badge::derived(id))
}

/// The crew glyph: the crew's own icon on a soft tile of its colour.
pub fn crew_glyph(badge: cosmo_core::crew::Badge, size: f32, cx: &App) -> AnyElement {
    let b = badge.clamped();
    let tone = crew_tone(b.tone);
    let p = pal(cx);
    div()
        .size(px(size))
        .flex_none()
        .rounded(px((size / 4.).max(4.)))
        .bg(alpha(tone, if p.dark { 0.22 } else { 0.16 }))
        .flex()
        .items_center()
        .justify_center()
        .child(ico(CREW_ICONS[b.icon as usize], size * 0.7, tone))
        .into_any_element()
}

/// Agent avatar tile (36 px, radius 10) with a status pip.
pub fn avatar(glyph: AnyElement, status: Option<Status>, size: f32, cx: &App) -> Div {
    let p = pal(cx);
    div()
        .relative()
        .size(px(size))
        .flex_none()
        .rounded(px(if size >= 32. { 10. } else { 8. }))
        .bg(p.bubble)
        .flex()
        .items_center()
        .justify_center()
        .child(glyph)
        .when_some(status, |d, s| {
            d.child(
                div()
                    .absolute()
                    .right(px(-3.))
                    .bottom(px(-3.))
                    .size(px(14.))
                    .rounded_full()
                    .bg(p.sheet)
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(dot(s.color(&p), 8.)),
            )
        })
}

/// Round initials avatar for people (git authors).
pub fn person(name: &str, size: f32, cx: &App) -> Div {
    let _ = cx;
    const COLORS: [u32; 5] = [0x0c7a73, 0x6d5bd0, 0x2f7fd1, 0xc2457a, 0xb45309];
    let hash = name.bytes().fold(7u32, |h, b| h.wrapping_mul(31).wrapping_add(b as u32));
    let initials: String = {
        let words: Vec<&str> = name.split(|c: char| c.is_whitespace() || c == '.' || c == '-' || c == '_').filter(|w| !w.is_empty()).collect();
        let s: String = words.iter().take(2).filter_map(|w| w.chars().next()).collect();
        if s.chars().count() < 2 { name.chars().take(2).collect() } else { s }
    };
    div()
        .size(px(size))
        .flex_none()
        .rounded_full()
        .bg(rgb(COLORS[hash as usize % COLORS.len()]))
        .text_color(rgb(0xffffff))
        .text_size(px(size * 0.45))
        .font_weight(FontWeight::SEMIBOLD)
        .flex()
        .items_center()
        .justify_center()
        .child(initials.to_uppercase())
}

/// Dimmed full-window layer that centres its child (scrim 28% / 52%).
pub fn overlay(cx: &App) -> Div {
    webview::note_cover();
    let p = pal(cx);
    div().absolute().inset_0().bg(p.scrim).flex().flex_col().items_center().occlude()
}

/// Modal surface: raised, radius 12, modal shadow.
pub fn modal(cx: &App) -> Div {
    webview::note_cover();
    let p = pal(cx);
    // Occludes: a click inside must not also reach the scrim behind it
    // (which closes the overlay) or the page under the scrim.
    col().bg(p.raised).rounded(px(12.)).shadow(p.modal_shadow()).overflow_hidden().occlude()
}

/// Modal header: 52 px, title + optional extra + close.
pub fn modal_header(title: impl Into<SharedString>, lead: Option<AnyElement>, extra: Option<AnyElement>, close: Stateful<Div>, cx: &App) -> Div {
    let p = pal(cx);
    row()
        .h(px(52.))
        .flex_none()
        .pl(px(20.))
        .pr(px(12.))
        .gap(px(12.))
        .border_b_1()
        .border_color(p.line)
        .children(lead)
        .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title.into()))
        .child(div().flex_1())
        .children(extra)
        .child(close)
}

/// Modal footer: hairline, right-aligned actions.
pub fn modal_footer(left: impl IntoElement, right: impl IntoElement, cx: &App) -> Div {
    let p = pal(cx);
    row().flex_none().gap(px(8.)).px(px(16.)).py(px(12.)).border_t_1().border_color(p.line).child(left).child(div().flex_1()).child(row().gap(px(8.)).child(right))
}

/// "file:path/to/x.rs" → ("path/to/", "x.rs").
pub fn split_path(path: &str) -> (String, String) {
    // Windows paths from agents use `\`.
    match path.rfind(['/', '\\']) {
        Some(ix) => (path[..=ix].to_string(), path[ix + 1..].to_string()),
        None => (String::new(), path.to_string()),
    }
}

/// A file path as a session shows it: relative to the session's folder
/// when it lies inside it (agents report absolute paths).
pub fn shown_path(path: &str, root: &std::path::Path) -> String {
    match std::path::Path::new(path).strip_prefix(root) {
        Ok(rel) if !rel.as_os_str().is_empty() => rel.to_string_lossy().replace('\\', "/"),
        _ => path.to_string(),
    }
}

/// `text` with the session folder's prefix taken off every path in it.
pub fn strip_root(text: &str, root: &std::path::Path) -> String {
    let r = root.to_string_lossy();
    if r.is_empty() {
        return text.to_string();
    }
    text.replace(&format!("{r}\\"), "").replace(&format!("{r}/"), "")
}

/// Path with the directory in fg-3 and the file name in fg.
pub fn path_label(path: &str, cx: &App) -> Div {
    let p = pal(cx);
    let (dir, name) = split_path(path);
    row().min_w_0().overflow_hidden().whitespace_nowrap().child(div().flex_none().text_color(p.fg3).child(dir)).child(div().truncate().text_color(p.fg).child(name))
}

#[cfg(test)]
mod tests {
    use super::{Status, monogram, on_trigger, shown_path, split_path, strip_root};
    use gpui_kit::{Bounds, point, px, size};

    #[test]
    fn a_press_on_the_trigger_is_left_to_the_trigger() {
        // The placing line sits under a trigger at y 100..124, x 10..110.
        let line = Bounds::new(point(px(10.), px(124.)), size(px(100.), px(0.)));
        assert!(on_trigger(line, false, point(px(50.), px(110.))));
        assert!(!on_trigger(line, false, point(px(50.), px(140.))), "the menu's side");
        assert!(!on_trigger(line, false, point(px(150.), px(110.))), "beside the trigger");
        // Upwards: the trigger is under the line.
        assert!(on_trigger(line, true, point(px(50.), px(130.))));
        assert!(!on_trigger(line, true, point(px(50.), px(110.))));
    }

    #[test]
    fn session_paths_are_relative() {
        let root = std::path::Path::new(if cfg!(windows) { r"C:\w\repo" } else { "/w/repo" });
        let file = if cfg!(windows) { r"C:\w\repo\src\a.rs" } else { "/w/repo/src/a.rs" };
        assert_eq!(shown_path(file, root), "src/a.rs");
        assert_eq!(shown_path("/elsewhere/b.rs", root), "/elsewhere/b.rs");
        assert_eq!(split_path(r"C:\x\y.rs"), (r"C:\x\".to_string(), "y.rs".to_string()));
        assert_eq!(strip_root(&format!("{file} --flag"), root).replace('\\', "/"), "src/a.rs --flag");
    }

    #[test]
    fn monograms() {
        assert_eq!(monogram("OpenCode"), "OC");
        assert_eq!(monogram("Kimi Code"), "KC");
        assert_eq!(monogram("aider"), "AI");
    }

    #[test]
    fn urgency_order() {
        let mut v = [Status::Idle, Status::Done, Status::Waiting, Status::Working, Status::Error];
        v.sort_by_key(|s| std::cmp::Reverse(s.urgency()));
        assert_eq!(v, [Status::Waiting, Status::Error, Status::Working, Status::Done, Status::Idle]);
    }

    #[test]
    fn paths_split() {
        assert_eq!(split_path("a/b/c.rs"), ("a/b/".into(), "c.rs".into()));
        assert_eq!(split_path("c.rs"), (String::new(), "c.rs".into()));
    }
}
