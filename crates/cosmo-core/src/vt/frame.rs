//! Drawing the viewport: libghostty-vt's render state is brought up to
//! date, its rows and cells are read as [`Raw`] values (all the FFI is
//! here), and each is then painted into a [`Cell`] by a pure function that
//! applies reverse video, the selection, the image placeholder rule and the
//! minimum-contrast net. Only the rows the render state calls dirty are
//! read again: a clean row is the last frame's row, shared ([`Row`]).

use super::color::{FAINT_OPACITY, Rgb, is_graphics, legible};
use super::ffi::{expect_ok, fetch, ptr_mut, sized};
use super::search::SearchSpan;
use super::{Scrollbar, Vt};
use ghostty_sys::*;
use std::sync::Arc;

/// One cell as it should be drawn: colours resolved (reverse video and the
/// selection applied), text empty for blanks and for a wide character's tail.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cell {
    pub text: String,
    pub fg: Rgb,
    /// `None` = the terminal background.
    pub bg: Option<Rgb>,
    pub bold: bool,
    pub italic: bool,
    pub faint: bool,
    pub underline: Option<Underline>,
    /// The underline's own colour (SGR 58); `None` draws it in the text's.
    pub underline_color: Option<Rgb>,
    pub strike: bool,
    /// Takes two columns; the next cell is its empty tail.
    pub wide: bool,
    pub selected: bool,
}

/// How a cell is underlined (SGR 4, 4:1 to 4:5, 21).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Underline {
    Single,
    Double,
    Curly,
    Dotted,
    Dashed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CursorShape {
    Block,
    Bar,
    Underline,
    Hollow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cursor {
    pub col: u16,
    pub row: u16,
    pub shape: CursorShape,
    pub blinking: bool,
    pub color: Rgb,
}

/// One viewport row's cells. A row the terminal left alone since the last
/// frame is the same shared row as then (`Arc::ptr_eq`), so a view can
/// keep what it made of it.
pub type Row = Arc<[Cell]>;

/// What to draw: the viewport's rows.
#[derive(Clone, Debug, Default)]
pub struct Frame {
    pub cols: u16,
    pub rows: Vec<Row>,
    /// The cursor when it shows on the viewport.
    pub cursor: Option<Cursor>,
    /// The cursor's cell even when the program hides it (agents draw their
    /// own): where an input method puts its candidate window.
    pub cursor_cell: Option<(u16, u16)>,
    pub fg: Rgb,
    pub bg: Rgb,
    pub alt_screen: bool,
    pub scrollbar: Scrollbar,
    /// Search matches on the viewport.
    pub search_spans: Vec<SearchSpan>,
    /// The program holds the screen (synchronized output): this is the
    /// last finished frame, shown until it lets go (or the hold times out,
    /// which only a later frame notices).
    pub held: bool,
}

impl Frame {
    /// Each row as plain text, trailing blanks trimmed.
    pub fn text_rows(&self) -> Vec<String> {
        self.rows
            .iter()
            .map(|row| {
                let mut line = String::with_capacity(row.len());
                let mut after_wide = false;
                for cell in row.iter() {
                    // The empty cell after a wide character belongs to it.
                    let tail = after_wide && cell.text.is_empty();
                    after_wide = cell.wide;
                    if !tail {
                        line.push_str(if cell.text.is_empty() { " " } else { &cell.text });
                    }
                }
                line.truncate(line.trim_end().len());
                line
            })
            .collect()
    }
}

/// How much of the grid a cell occupies.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Span {
    #[default]
    Single,
    /// The first of two columns.
    Double,
    /// The second column of a wide character, or the padding a wide
    /// character that did not fit leaves at a row's end.
    Spacer,
}

/// A colour as a style names it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum StyleColor {
    #[default]
    Unset,
    Indexed(u8),
    Direct(Rgb),
}

/// A viewport cell as libghostty-vt reports it, before any drawing policy.
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Raw {
    pub text: String,
    pub span: Span,
    /// Explicit colours, palette already resolved.
    pub fg: Option<Rgb>,
    pub bg: Option<Rgb>,
    pub bold: bool,
    pub italic: bool,
    pub faint: bool,
    pub inverse: bool,
    pub invisible: bool,
    pub strike: bool,
    pub underline: Option<Underline>,
    pub underline_color: StyleColor,
    pub selected: bool,
}

/// What every cell of a frame is painted against.
pub(super) struct Pen<'a> {
    pub fg: Rgb,
    pub bg: Rgb,
    pub palette: &'a [GhosttyColorRgb; 256],
    pub selection: Rgb,
    pub minimum_contrast: f32,
}

/// Everything a painted row depends on besides its cells: the pen and the
/// row's width. Rows painted with another are never reused.
#[derive(Clone, Debug, PartialEq)]
struct PenKey {
    fg: Rgb,
    bg: Rgb,
    palette: [Rgb; 256],
    selection: Rgb,
    minimum_contrast: f32,
    width: usize,
}

impl PenKey {
    fn of(pen: &Pen, width: usize) -> PenKey {
        PenKey { fg: pen.fg, bg: pen.bg, palette: pen.palette.map(Rgb::from), selection: pen.selection, minimum_contrast: pen.minimum_contrast, width }
    }
}

/// Kitty's Unicode image placeholder: the cell shows part of an image,
/// never text or text decoration.
const IMAGE_PLACEHOLDER: char = '\u{10EEEE}';

/// The cell to draw for `raw`.
pub(super) fn paint(raw: &Raw, pen: &Pen) -> Cell {
    let placeholder = raw.text.starts_with(IMAGE_PLACEHOLDER);
    let text = if raw.span == Span::Spacer || raw.invisible || placeholder { String::new() } else { raw.text.clone() };
    let underline = raw.underline.filter(|_| !placeholder);
    let strike = raw.strike && !placeholder;

    let mut fg = raw.fg.unwrap_or(pen.fg);
    let mut bg = raw.bg;
    if raw.inverse {
        // The text takes the cell's background (the terminal's when it has
        // none) and the cell the text's colour.
        let back = bg.unwrap_or(pen.bg);
        bg = Some(fg);
        fg = back;
    }
    if raw.selected {
        bg = Some(pen.selection);
    }
    // The underline's own colour is not swapped by reverse video.
    let underline_color = underline.and(match raw.underline_color {
        StyleColor::Unset => None,
        StyleColor::Indexed(i) => Some(pen.palette[i as usize].into()),
        StyleColor::Direct(c) => Some(c),
    });
    let inked = !text.is_empty() || underline.is_some() || strike;
    if inked && !is_graphics(&text) {
        let alpha = if raw.faint { FAINT_OPACITY } else { 1.0 };
        fg = legible(fg, bg.unwrap_or(pen.bg), pen.minimum_contrast, alpha);
    }
    Cell {
        text,
        fg,
        bg,
        bold: raw.bold,
        italic: raw.italic,
        faint: raw.faint,
        underline,
        underline_color,
        strike,
        wide: raw.span == Span::Double,
        selected: raw.selected,
    }
}

fn underline_of(sgr: i32) -> Option<Underline> {
    match sgr as GhosttySgrUnderline {
        GHOSTTY_SGR_UNDERLINE_NONE => None,
        GHOSTTY_SGR_UNDERLINE_DOUBLE => Some(Underline::Double),
        GHOSTTY_SGR_UNDERLINE_CURLY => Some(Underline::Curly),
        GHOSTTY_SGR_UNDERLINE_DOTTED => Some(Underline::Dotted),
        GHOSTTY_SGR_UNDERLINE_DASHED => Some(Underline::Dashed),
        _ => Some(Underline::Single),
    }
}

fn style_color(c: &GhosttyStyleColor) -> StyleColor {
    // SAFETY: the tag says which union arm is set.
    unsafe {
        match c.tag {
            GHOSTTY_STYLE_COLOR_PALETTE => StyleColor::Indexed(c.value.palette),
            GHOSTTY_STYLE_COLOR_RGB => StyleColor::Direct(c.value.rgb.into()),
            _ => StyleColor::Unset,
        }
    }
}

fn shape_of(style: GhosttyRenderStateCursorVisualStyle) -> CursorShape {
    match style {
        GHOSTTY_RENDER_STATE_CURSOR_VISUAL_STYLE_BAR => CursorShape::Bar,
        GHOSTTY_RENDER_STATE_CURSOR_VISUAL_STYLE_UNDERLINE => CursorShape::Underline,
        GHOSTTY_RENDER_STATE_CURSOR_VISUAL_STYLE_BLOCK_HOLLOW => CursorShape::Hollow,
        _ => CursorShape::Block,
    }
}

/// The render state and the iterators a frame is read through, made once
/// per terminal and reused.
pub(super) struct Renderer {
    state: GhosttyRenderState,
    rows: GhosttyRenderStateRowIterator,
    cells: GhosttyRenderStateRowCells,
    /// Scratch space for a cell's UTF-8 text.
    utf8: Vec<u8>,
    /// The last frame's rows and what they were painted with: a row the
    /// render state calls clean since then is taken from here.
    painted: Vec<Row>,
    painted_with: Option<PenKey>,
}

impl Renderer {
    pub fn new() -> Renderer {
        let null = std::ptr::null();
        let (mut state, mut rows, mut cells) = (std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
        unsafe {
            expect_ok(ghostty_render_state_new(null, &mut state), "render state");
            expect_ok(ghostty_render_state_row_iterator_new(null, &mut rows), "row iterator");
            expect_ok(ghostty_render_state_row_cells_new(null, &mut cells), "row cells");
        }
        Renderer { state, rows, cells, utf8: vec![0; 64], painted: Vec::new(), painted_with: None }
    }

    /// # Safety
    /// Called once; the handles are unusable afterwards.
    pub unsafe fn release(&mut self) {
        unsafe {
            ghostty_render_state_row_cells_free(self.cells);
            ghostty_render_state_row_iterator_free(self.rows);
            ghostty_render_state_free(self.state);
        }
    }

    fn cell_get(&self, data: GhosttyRenderStateRowCellsData, out: *mut std::ffi::c_void) -> GhosttyResult {
        unsafe { ghostty_render_state_row_cells_get(self.cells, data, out) }
    }

    /// The current cell's grapheme cluster.
    fn cell_text(&mut self) -> String {
        loop {
            let mut buf = GhosttyBuffer { ptr: self.utf8.as_mut_ptr(), cap: self.utf8.len(), len: 0 };
            match self.cell_get(GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_GRAPHEMES_UTF8, ptr_mut(&mut buf)) {
                GHOSTTY_SUCCESS => return String::from_utf8_lossy(&self.utf8[..buf.len.min(self.utf8.len())]).into_owned(),
                GHOSTTY_OUT_OF_SPACE if buf.len > self.utf8.len() => self.utf8.resize(buf.len, 0),
                _ => return String::new(),
            }
        }
    }

    /// The current cell, read.
    fn read_cell(&mut self) -> Raw {
        let mut raw_cell: GhosttyCell = 0;
        let (mut selected, mut styled) = (false, false);
        let keys = [GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_RAW, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_SELECTED, GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_HAS_STYLING];
        let mut outs = [ptr_mut(&mut raw_cell), ptr_mut(&mut selected), ptr_mut(&mut styled)];
        unsafe { ghostty_render_state_row_cells_get_multi(self.cells, keys.len(), keys.as_ptr(), outs.as_mut_ptr(), std::ptr::null_mut()) };
        let wide = fetch(GHOSTTY_CELL_WIDE_NARROW, |p| unsafe { ghostty_cell_get(raw_cell, GHOSTTY_CELL_DATA_WIDE, p) }).unwrap_or(GHOSTTY_CELL_WIDE_NARROW);
        let span = match wide {
            GHOSTTY_CELL_WIDE_WIDE => Span::Double,
            GHOSTTY_CELL_WIDE_SPACER_TAIL | GHOSTTY_CELL_WIDE_SPACER_HEAD => Span::Spacer,
            _ => Span::Single,
        };
        let color = |data| fetch(GhosttyColorRgb::default(), |p| self.cell_get(data, p)).map(Rgb::from);
        let (fg, bg) = (color(GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_FG_COLOR), color(GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_BG_COLOR));
        let mut raw = Raw { span, fg, bg, selected, ..Raw::default() };
        if styled && let Some(style) = fetch(sized!(GhosttyStyle), |p| self.cell_get(GHOSTTY_RENDER_STATE_ROW_CELLS_DATA_STYLE, p)) {
            raw.bold = style.bold;
            raw.italic = style.italic;
            raw.faint = style.faint;
            raw.inverse = style.inverse;
            raw.invisible = style.invisible;
            raw.strike = style.strikethrough;
            raw.underline = underline_of(style.underline);
            raw.underline_color = style_color(&style.underline_color);
        }
        if span != Span::Spacer {
            raw.text = self.cell_text();
        }
        raw
    }

    /// Every viewport row, painted with `pen`. A row the render state
    /// calls clean (since the last frame) is the last frame's row again,
    /// unless the pen or the grid's width changed meanwhile; a full redraw
    /// (a scroll, a resize, a new selection, colours) reads every row.
    fn rows(&mut self, pen: &Pen, width: usize) -> Vec<Row> {
        let key = PenKey::of(pen, width);
        let count = fetch(0u16, |p| unsafe { ghostty_render_state_get(self.state, GHOSTTY_RENDER_STATE_DATA_ROWS, p) }).unwrap_or(0) as usize;
        let partial = fetch(GHOSTTY_RENDER_STATE_DIRTY_FULL, |p| unsafe { ghostty_render_state_get(self.state, GHOSTTY_RENDER_STATE_DATA_DIRTY, p) }).is_some_and(|d| d != GHOSTTY_RENDER_STATE_DIRTY_FULL);
        let reuse = partial && self.painted_with.as_ref() == Some(&key) && self.painted.len() == count;
        let mut out = Vec::with_capacity(count);
        unsafe {
            if ghostty_render_state_get(self.state, GHOSTTY_RENDER_STATE_DATA_ROW_ITERATOR, ptr_mut(&mut self.rows)) != GHOSTTY_SUCCESS {
                self.painted.clear();
                self.painted_with = None;
                return out;
            }
            while ghostty_render_state_row_iterator_next(self.rows) {
                let clean = reuse && fetch(true, |p| ghostty_render_state_row_get(self.rows, GHOSTTY_RENDER_STATE_ROW_DATA_DIRTY, p)) == Some(false);
                if clean && let Some(row) = self.painted.get(out.len()) {
                    out.push(row.clone());
                    continue;
                }
                let mut row = Vec::with_capacity(width);
                if ghostty_render_state_row_get(self.rows, GHOSTTY_RENDER_STATE_ROW_DATA_CELLS, ptr_mut(&mut self.cells)) == GHOSTTY_SUCCESS {
                    while ghostty_render_state_row_cells_next(self.cells) {
                        row.push(paint(&self.read_cell(), pen));
                    }
                }
                out.push(Row::from(row));
            }
        }
        self.painted.clone_from(&out);
        self.painted_with = Some(key);
        out
    }

    /// Forget the painted rows: the next frame reads every row (tests
    /// compare a frame with one read whole).
    #[cfg(test)]
    pub(super) fn forget_rows(&mut self) {
        self.painted.clear();
        self.painted_with = None;
    }

    /// The cursor if it shows, and its cell whenever it is on the viewport.
    fn read_cursor(&self, color: Rgb) -> (Option<Cursor>, Option<(u16, u16)>) {
        let Some(c) = fetch(sized!(GhosttyRenderStateCursor), |p| unsafe { ghostty_render_state_get(self.state, GHOSTTY_RENDER_STATE_DATA_CURSOR, p) }) else { return (None, None) };
        if !c.viewport_has_value {
            return (None, None);
        }
        // On a wide character's second column the cursor covers the whole
        // character, from its first column.
        let col = if c.wide_tail { c.viewport_x.saturating_sub(1) } else { c.viewport_x };
        let cursor = c.visible.then_some(Cursor { col, row: c.viewport_y, shape: shape_of(c.visual_style), blinking: c.blinking, color });
        (cursor, Some((col, c.viewport_y)))
    }
}

/// DEC private mode 2026: synchronized output.
const MODE_SYNC_OUTPUT: GhosttyMode = 2026;
/// A program holding the screen longer than this is let go: a crash or a
/// forgotten reset would freeze it.
const HOLD_LIMIT: std::time::Duration = std::time::Duration::from_secs(1);

impl Vt {
    /// The viewport as cells to draw, with the cursor and colours. While
    /// the program holds the screen (synchronized output) it is the frame
    /// it left before it began drawing the next one, never a half-drawn one.
    pub fn frame(&mut self) -> Frame {
        let term = self.term;
        // Drawn from now on: holds capture their frame (see `callbacks`).
        self.inbox.capture.get_or_insert(self.renderer.state);
        if self.inbox.hold.is_some_and(|at| at.elapsed() >= HOLD_LIMIT) {
            // Setting the mode directly does not call back.
            let off = GhosttyTerminalModeConfig { mode: MODE_SYNC_OUTPUT, value: false };
            unsafe { ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_MODE, super::ffi::ptr(&off)) };
            self.inbox.hold = None;
        }
        let held = self.inbox.hold.is_some();
        let renderer = &mut self.renderer;
        if !held {
            unsafe { ghostty_render_state_update(renderer.state, term) };
        }
        let colors = fetch(sized!(GhosttyRenderStateColors), |p| unsafe { ghostty_render_state_get(renderer.state, GHOSTTY_RENDER_STATE_DATA_COLORS, p) }).unwrap_or_default();
        let pen = Pen { fg: colors.foreground.into(), bg: colors.background.into(), palette: &colors.palette, selection: self.theme.selection_bg, minimum_contrast: self.theme.minimum_contrast };
        let rows = renderer.rows(&pen, self.cols as usize);
        let cursor_color = if colors.cursor_has_value { colors.cursor.into() } else { self.theme.cursor };
        let (cursor, cursor_cell) = renderer.read_cursor(cursor_color);
        unsafe { ghostty_render_state_clean(renderer.state) };
        Frame {
            cols: self.cols,
            rows,
            cursor,
            cursor_cell,
            fg: pen.fg,
            bg: pen.bg,
            alt_screen: self.alt_screen(),
            scrollbar: self.scrollbar(),
            search_spans: self.finder.spans().to_vec(),
            held,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pen(palette: &[GhosttyColorRgb; 256]) -> Pen<'_> {
        Pen { fg: Rgb(200, 200, 200), bg: Rgb(20, 20, 20), palette, selection: Rgb(0, 0, 200), minimum_contrast: 1.0 }
    }

    #[test]
    fn painting_applies_reverse_video_selection_and_placeholders() {
        let mut palette = [GhosttyColorRgb::default(); 256];
        palette[9] = GhosttyColorRgb { r: 9, g: 9, b: 9 };
        let pen = pen(&palette);
        let plain = Raw { text: "a".into(), ..Raw::default() };
        assert_eq!(paint(&plain, &pen), Cell { text: "a".into(), fg: pen.fg, ..Cell::default() });
        // Reverse video without a background: the terminal's becomes the ink.
        let rev = paint(&Raw { inverse: true, ..plain.clone() }, &pen);
        assert_eq!((rev.fg, rev.bg), (pen.bg, Some(pen.fg)));
        // The selection paints over any background; the underline keeps its
        // own (palette) colour.
        let sel = paint(&Raw { selected: true, bg: Some(Rgb(1, 1, 1)), underline: Some(Underline::Curly), underline_color: StyleColor::Indexed(9), ..plain.clone() }, &pen);
        assert_eq!((sel.bg, sel.selected, sel.underline_color), (Some(pen.selection), true, Some(Rgb(9, 9, 9))));
        // No underline, no underline colour.
        assert_eq!(paint(&Raw { underline_color: StyleColor::Direct(Rgb(1, 2, 3)), ..plain.clone() }, &pen).underline_color, None);
        // Spacers, invisible text and image placeholders show no text.
        assert_eq!(paint(&Raw { span: Span::Spacer, ..plain.clone() }, &pen).text, "");
        assert_eq!(paint(&Raw { invisible: true, ..plain.clone() }, &pen).text, "");
        let image = paint(&Raw { text: "\u{10EEEE}\u{305}".into(), underline: Some(Underline::Single), strike: true, ..Raw::default() }, &pen);
        assert_eq!((image.text.as_str(), image.underline, image.strike), ("", None, false));
        assert!(paint(&Raw { span: Span::Double, ..plain }, &pen).wide);
    }

    #[test]
    fn painting_rescues_vanishing_ink_but_not_drawings() {
        let palette = [GhosttyColorRgb::default(); 256];
        let pen = Pen { minimum_contrast: 2.0, ..pen(&palette) };
        let dark_on_dark = Raw { text: "x".into(), fg: Some(Rgb(25, 25, 25)), ..Raw::default() };
        assert_ne!(paint(&dark_on_dark, &pen).fg, Rgb(25, 25, 25));
        let line = Raw { text: "\u{2500}".into(), ..dark_on_dark.clone() };
        assert_eq!(paint(&line, &pen).fg, Rgb(25, 25, 25));
        // A blank cell has no ink to rescue.
        assert_eq!(paint(&Raw { text: String::new(), ..dark_on_dark }, &pen).fg, Rgb(25, 25, 25));
    }

    #[test]
    fn wide_tails_are_not_doubled_in_text_rows() {
        let cell = |t: &str, wide: bool| Cell { text: t.into(), wide, ..Cell::default() };
        let frame = Frame { rows: vec![Row::from([cell("a", false), cell("界", true), cell("", false), cell("", false), cell("b", false), cell(" ", false)])], ..Frame::default() };
        assert_eq!(frame.text_rows(), ["a界 b"]);
    }
}
