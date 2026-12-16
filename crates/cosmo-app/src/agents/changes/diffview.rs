//! The Changes panel's diff viewer with the options:
//! unified or split, line numbers, Show Whitespace, Word Wrap (off by
//! default), Collapse unchanged regions (off by default: the whole file),
//! F7 / Shift+F7 to the next / previous change, and image diffs (side by
//! side, swipe, onion skin). The options are one global setting, kept in
//! `<config dir>/diff-view.json`.

use crate::theme::pal;
use crate::ui::*;
use cosmo_core::git::{DiffLine, LineKind};
use gpui_kit::*;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct DiffOpts {
    pub split: bool,
    pub whitespace: bool,
    pub wrap: bool,
    pub collapse: bool,
    pub line_numbers: bool,
}

impl Default for DiffOpts {
    fn default() -> Self {
        DiffOpts { split: false, whitespace: false, wrap: false, collapse: false, line_numbers: true }
    }
}

const FILE: &str = "diff-view.json";

impl DiffOpts {
    pub fn load() -> DiffOpts {
        std::fs::read_to_string(cosmo_core::config::AppConfig::dir().join(FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    pub fn save(&self) {
        let dir = cosmo_core::config::AppConfig::dir();
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(t) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(dir.join(FILE), t);
        }
    }

    /// Lines of context git is asked for: the whole file unless collapsed.
    pub fn context(&self) -> u32 {
        if self.collapse { 3 } else { 100_000 }
    }
}

/// How an image change is compared.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ImageMode {
    #[default]
    SideBySide,
    Swipe,
    Onion,
}

/// The old and new picture of a changed image.
#[derive(Clone, Default)]
pub struct ImagePair {
    pub old: Option<Arc<Image>>,
    pub new: Option<Arc<Image>>,
}

/// A click on a line number of the new side.
pub type LineClick = Box<dyn Fn(&ClickEvent, &mut Window, &mut App) + 'static>;

/// Review notes in a diff: the notes to show under their lines (line,
/// body, resolved) and what a click on a line number does (leave a note).
pub struct Notes<'a> {
    pub notes: &'a [(u32, String, bool)],
    pub on_line: Option<&'a dyn Fn(u32, String) -> LineClick>,
    /// AI line attribution: per diff line,
    /// the agent that wrote it (`cosmo_core::attribution`), marked in the gutter.
    pub ai: &'a [Option<String>],
}

/// The gutter mark of a line an agent wrote (a thin bar with its name on hover).
fn ai_mark(i: usize, notes: Option<&Notes>, cx: &App) -> AnyElement {
    let agent = notes.and_then(|n| n.ai.get(i)).and_then(|a| a.clone());
    match agent {
        Some(name) => {
            let tip: SharedString = tf("diff.ai_line", &[("agent", &name)]).into();
            hit(("dai", i))
                .w(px(3.))
                .h(px(20.))
                .flex_none()
                .bg(pal(cx).t_violet)
                .tooltip(move |window, cx| crate::ui::webview::clear_tip(gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx), None, window, cx))
                .into_any_element()
        }
        None => div().w(px(3.)).h(px(20.)).flex_none().into_any_element(),
    }
}

/// One row of a drawn diff, as indices into its lines (and notes): what a
/// list draws once the row comes on screen. Laying the rows out builds no
/// elements, so a whole file's diff (the viewer shows the whole file unless
/// Collapse is on) costs only the rows on screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Row {
    /// A hunk header or a meta line.
    Hunk(usize),
    /// A line of the unified view.
    Unified(usize),
    /// A context line, on both sides of the split view.
    Context(usize),
    /// A changed row of the split view: the removed line on the left and
    /// the added one on the right (either may be missing); `start` is the
    /// first line of their run (it names a missing side).
    Pair { left: Option<usize>, right: Option<usize>, start: usize },
    /// A review note's card (index into the notes) under its line.
    Note(usize),
}

/// A diff's rows and, for F7, the row where each change starts.
#[derive(Default)]
pub struct Laid {
    pub rows: Vec<Row>,
    pub changes: Vec<usize>,
}

fn shown(text: &str, whitespace: bool) -> String {
    if whitespace { text.replace(' ', "\u{b7}").replace('\t', "\u{2192}   ") } else { text.to_string() }
}

/// The differing middle of two lines (common prefix and suffix removed).
fn changed_span(a: &str, b: &str) -> (usize, usize) {
    let pre = a.chars().zip(b.chars()).take_while(|(x, y)| x == y).map(|(x, _)| x.len_utf8()).sum::<usize>();
    let suf = a[pre..].chars().rev().zip(b[pre..].chars().rev()).take_while(|(x, y)| x == y).map(|(x, _)| x.len_utf8()).sum::<usize>();
    (pre, a.len() - suf.min(a.len() - pre))
}

/// Indices of the first line of each run of added / removed lines.
pub fn change_starts(lines: &[DiffLine]) -> Vec<usize> {
    let changed = |k: LineKind| matches!(k, LineKind::Added | LineKind::Removed);
    (0..lines.len()).filter(|&i| changed(lines[i].kind) && (i == 0 || !changed(lines[i - 1].kind))).collect()
}

fn num_cell(n: Option<u32>, color: Hsla) -> Div {
    div().w(px(40.)).flex_none().text_right().pr(px(8.)).text_color(color).child(n.map(|n| n.to_string()).unwrap_or_default())
}

fn text_cell(id: (&'static str, usize), text: &str, partner: Option<&str>, kind: LineKind, o: DiffOpts, cx: &App) -> Div {
    let p = pal(cx);
    let strong = if kind == LineKind::Added { p.add_bg_strong } else { p.del_bg_strong };
    let display = shown(text, o.whitespace);
    let hl = match partner {
        Some(other) if kind != LineKind::Context && !o.whitespace => {
            let (a, b) = changed_span(text, other);
            if a < b { vec![(a..b, HighlightStyle { background_color: Some(strong), ..Default::default() })] } else { vec![] }
        }
        _ => vec![],
    };
    let color = if kind == LineKind::Context { p.fg2 } else { p.fg };
    div()
        .flex_1()
        .min_w_0()
        .text_color(color)
        .when(o.wrap, |d| d.whitespace_normal())
        .when(!o.wrap, |d| d.overflow_hidden())
        .child(selectable(id, display, cx).highlights(hl))
}

fn line_row(cx: &App, o: DiffOpts, bg: Option<Hsla>) -> Div {
    row()
        .items_start()
        .font_family(crate::fonts::MONO)
        .font_features(FontFeatures::disable_ligatures())
        .text_size(px(12.))
        .line_height(px(20.))
        .pr(px(12.))
        .when(!o.wrap, |d| d.whitespace_nowrap().overflow_hidden())
        .when_some(bg, |d, b| d.bg(b))
        .text_color(pal(cx).fg4)
}

/// A hunk header. Its space above and below is the outer box's padding,
/// not a margin: a row drawn alone in a list keeps it too.
fn hunk_row(i: usize, text: &str, cx: &App) -> AnyElement {
    let p = pal(cx);
    div()
        .py(px(4.))
        .child(
            div()
                .px(px(16.))
                .bg(p.bg_sunk)
                .font_family(crate::fonts::MONO)
                .text_size(px(12.))
                .line_height(px(20.))
                .text_color(p.fg3)
                .whitespace_nowrap()
                .overflow_hidden()
                .child(selectable(("dh", i), text.to_string(), cx)),
        )
        .into_any_element()
}

fn partner_of(lines: &[DiffLine], i: usize) -> Option<&str> {
    match lines[i].kind {
        LineKind::Removed => lines.get(i + 1).filter(|n| n.kind == LineKind::Added).map(|n| n.text.as_str()),
        LineKind::Added if i > 0 && lines[i - 1].kind == LineKind::Removed => Some(lines[i - 1].text.as_str()),
        _ => None,
    }
}

/// Render a diff with the options (and review notes when given), every
/// row at once (a pull request's file; the Changes panel's own diff draws
/// [`lay_out`]'s rows in a list).
pub fn render(lines: &[DiffLine], o: DiffOpts, notes: Option<&Notes>, cx: &App) -> Vec<AnyElement> {
    let laid = lay_out(lines, o.split, notes.map(|n| n.notes).unwrap_or_default());
    laid.rows.iter().map(|&r| draw_row(r, lines, o, notes, cx)).collect()
}

/// The rows of a diff, unified or split, with the cards of `notes` (line,
/// body, resolved) under their new-side lines, and where each change starts.
pub fn lay_out(lines: &[DiffLine], split: bool, notes: &[(u32, String, bool)]) -> Laid {
    let mut by_line: std::collections::HashMap<u32, Vec<usize>> = std::collections::HashMap::new();
    for (k, (line, _, _)) in notes.iter().enumerate() {
        by_line.entry(*line).or_default().push(k);
    }
    let cards = |rows: &mut Vec<Row>, line: Option<u32>| {
        if let Some(ks) = line.and_then(|n| by_line.get(&n)) {
            rows.extend(ks.iter().map(|&k| Row::Note(k)));
        }
    };
    let mut rows = Vec::with_capacity(lines.len());
    let mut changes = Vec::new();
    if !split {
        let starts = change_starts(lines);
        for (i, l) in lines.iter().enumerate() {
            if starts.binary_search(&i).is_ok() {
                changes.push(rows.len());
            }
            if matches!(l.kind, LineKind::Hunk | LineKind::Meta) {
                rows.push(Row::Hunk(i));
                continue;
            }
            rows.push(Row::Unified(i));
            cards(&mut rows, l.new_no);
        }
        return Laid { rows, changes };
    }
    let mut i = 0;
    while i < lines.len() {
        let l = &lines[i];
        match l.kind {
            LineKind::Hunk | LineKind::Meta => {
                rows.push(Row::Hunk(i));
                i += 1;
            }
            LineKind::Context => {
                rows.push(Row::Context(i));
                cards(&mut rows, l.new_no);
                i += 1;
            }
            LineKind::Removed | LineKind::Added => {
                let start = i;
                let mut removed = Vec::new();
                while i < lines.len() && lines[i].kind == LineKind::Removed {
                    removed.push(i);
                    i += 1;
                }
                let mut added = Vec::new();
                while i < lines.len() && lines[i].kind == LineKind::Added {
                    added.push(i);
                    i += 1;
                }
                changes.push(rows.len());
                for k in 0..removed.len().max(added.len()) {
                    let (left, right) = (removed.get(k).copied(), added.get(k).copied());
                    rows.push(Row::Pair { left, right, start });
                    cards(&mut rows, right.and_then(|a| lines[a].new_no));
                }
            }
        }
    }
    Laid { rows, changes }
}

/// A review note's card under its line (`k` in the notes).
fn note_card(k: usize, notes: Option<&Notes>, cx: &App) -> AnyElement {
    let Some((_, body, resolved)) = notes.and_then(|n| n.notes.get(k)) else { return div().into_any_element() };
    let p = pal(cx);
    // Its space around is the outer box's padding (see `hunk_row`).
    div()
        .px(px(12.))
        .py(px(4.))
        .child(
            row()
                .px(px(10.))
                .py(px(6.))
                .gap(px(8.))
                .rounded(px(6.))
                .border_1()
                .border_color(if *resolved { p.card_line } else { p.accent })
                .bg(p.raised)
                .when(*resolved, |d| d.opacity(0.6))
                .child(ico(gpui_kit::assets::IconName::MessageSquare, 12., p.accent_text))
                .child(div().flex_1().min_w_0().text_size(px(12.)).line_height(px(17.)).text_color(p.fg).whitespace_normal().child(body.clone())),
        )
        .into_any_element()
}

/// The new-side line number, clickable to leave a note.
fn new_num(i: usize, n: Option<u32>, text: &str, color: Hsla, notes: Option<&Notes>, cx: &App) -> AnyElement {
    match (n, notes.and_then(|h| h.on_line)) {
        (Some(line), Some(on_line)) => div()
            .id(("dn", i))
            .w(px(40.))
            .flex_none()
            .text_right()
            .pr(px(8.))
            .text_color(color)
            .cursor_pointer()
            .hover(|s| s.text_color(pal(cx).accent_text))
            .child(line.to_string())
            .on_click(on_line(line, text.to_string()))
            .into_any_element(),
        _ => num_cell(n, color).into_any_element(),
    }
}

/// One side of a split row.
fn half(id: (&'static str, usize), l: Option<&DiffLine>, partner: Option<&str>, left: bool, o: DiffOpts, cx: &App) -> Div {
    let p = pal(cx);
    let Some(l) = l else { return div().flex_1().min_w_0().h_full().bg(p.bg_sunk) };
    let (bg, num) = match l.kind {
        LineKind::Added => (Some(p.add_bg), p.add),
        LineKind::Removed => (Some(p.del_bg), p.del),
        _ => (None, p.fg4),
    };
    let n = if left { l.old_no } else { l.new_no };
    row()
        .flex_1()
        .min_w_0()
        .items_start()
        .when_some(bg, |d, b| d.bg(b))
        .when(o.line_numbers, |d| d.child(num_cell(n, num)))
        .when(!o.line_numbers, |d| d.pl(px(8.)))
        .child(text_cell(id, &l.text, partner, l.kind, o, cx))
}

/// The element of one laid-out row (see [`lay_out`]).
pub fn draw_row(r: Row, lines: &[DiffLine], o: DiffOpts, notes: Option<&Notes>, cx: &App) -> AnyElement {
    let p = pal(cx);
    match r {
        Row::Hunk(i) => hunk_row(i, &lines[i].text, cx),
        Row::Note(k) => note_card(k, notes, cx),
        Row::Unified(i) => {
            let l = &lines[i];
            let (bg, num, sign) = match l.kind {
                LineKind::Added => (Some(p.add_bg), p.add, "+"),
                LineKind::Removed => (Some(p.del_bg), p.del, "-"),
                _ => (None, p.fg4, " "),
            };
            line_row(cx, o, bg)
                .child(ai_mark(i, notes, cx))
                .when(o.line_numbers, |d| d.child(num_cell(l.old_no, num)).child(new_num(i, l.new_no, &l.text, num, notes, cx)))
                .when(!o.line_numbers, |d| d.pl(px(12.)))
                .child(div().w(px(14.)).flex_none().text_color(num).child(sign))
                .child(text_cell(("du", i), &l.text, partner_of(lines, i), l.kind, o, cx))
                .into_any_element()
        }
        Row::Context(i) => {
            let l = &lines[i];
            line_row(cx, o, None).pr(px(0.)).child(half(("dl", i), Some(l), None, true, o, cx)).child(div().w(px(1.)).h_full().bg(p.sheet_line)).child(div().w(px(3.)).flex_none()).child(half(("dr", i), Some(l), None, false, o, cx)).into_any_element()
        }
        Row::Pair { left, right, start } => {
            let (r, a) = (left.map(|x| &lines[x]), right.map(|x| &lines[x]));
            let ids = (left.unwrap_or(start), right.unwrap_or(start));
            line_row(cx, o, None)
                .pr(px(0.))
                .child(half(("dl", ids.0), r, a.map(|x| x.text.as_str()), true, o, cx))
                .child(div().w(px(1.)).h_full().bg(p.sheet_line))
                .child(if right.is_some() { ai_mark(ids.1, notes, cx) } else { div().w(px(3.)).flex_none().into_any_element() })
                .child(half(("dr", ids.1), a, r.map(|x| x.text.as_str()), false, o, cx))
                .into_any_element()
        }
    }
}

/// An image change: old and new, side by side, as a swipe (the new picture
/// over the old up to `amount`), or as an onion skin (the new picture at
/// `amount` opacity over the old).
pub fn image_diff(pair: &ImagePair, mode: ImageMode, amount: f32, cx: &App) -> AnyElement {
    let p = pal(cx);
    let pane = |label: String, image: Option<&Arc<Image>>| {
        col()
            .flex_1()
            .min_w_0()
            .gap(px(6.))
            .child(div().text_size(px(11.)).text_color(p.fg3).child(label))
            .child(
                div().h(px(320.)).rounded(px(6.)).bg(p.bg_sunk).border_1().border_color(p.card_line).flex().items_center().justify_center().overflow_hidden().child(match image {
                    Some(i) => img(i.clone()).size_full().object_fit(ObjectFit::Contain).into_any_element(),
                    None => muted(t("diff.no_image"), cx).into_any_element(),
                }),
            )
    };
    match mode {
        ImageMode::SideBySide => row().items_start().gap(px(12.)).p(px(12.)).child(pane(t("diff.before"), pair.old.as_ref())).child(pane(t("diff.after"), pair.new.as_ref())).into_any_element(),
        ImageMode::Swipe | ImageMode::Onion => {
            let frame = div().relative().h(px(320.)).w_full().rounded(px(6.)).bg(p.bg_sunk).border_1().border_color(p.card_line).overflow_hidden();
            let layer = |i: &Arc<Image>| img(i.clone()).size_full().object_fit(ObjectFit::Contain);
            let mut f = frame;
            if let Some(old) = &pair.old {
                f = f.child(div().absolute().inset_0().child(layer(old)));
            }
            if let Some(new) = &pair.new {
                f = match mode {
                    ImageMode::Onion => f.child(div().absolute().inset_0().opacity(amount).child(layer(new))),
                    _ => f.child(div().absolute().top_0().left_0().bottom_0().w(relative(amount)).overflow_hidden().child(div().h_full().w(relative(1. / amount.max(0.01))).child(layer(new))))
                        .child(div().absolute().top_0().bottom_0().left(relative(amount)).w(px(2.)).bg(p.accent)),
                };
            }
            col().p(px(12.)).gap(px(6.)).child(div().text_size(px(11.)).text_color(p.fg3).child(format!("{} \u{2190} {} \u{2192} {}", t("diff.after"), (amount * 100.).round(), t("diff.before")))).child(f).into_any_element()
        }
    }
}
