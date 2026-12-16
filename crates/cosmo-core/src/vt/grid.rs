//! Reading the terminal's grid directly (not through the render state):
//! cells and rows by grid reference, the active area, history rows, text
//! dumps through Ghostty's formatter, the snapshot that rebuilds a
//! terminal elsewhere, and the two emulator-only resets (clear, ground).

use super::Vt;
use super::ffi::sized;
use super::input::WIN32_MODE_ON;
use ghostty_sys::*;
use std::sync::LazyLock;

/// The Kitty Unicode placeholder: a cell standing for part of an image.
pub(super) const PLACEHOLDER: char = '\u{10EEEE}';

/// How much of a wide character a cell holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Width {
    Narrow,
    /// The first cell of a two-cell character.
    Wide,
    /// The second half of a wide character, or the gap left at a row's
    /// end when a wide character wrapped: no text of its own.
    Spacer,
}

impl Width {
    pub fn columns(self) -> u16 {
        if self == Width::Wide { 2 } else { 1 }
    }
}

/// The width class of the cell at `r`.
pub(super) fn width_at(r: &GhosttyGridRef) -> Width {
    let mut cell: GhosttyCell = Default::default();
    let mut wide = GHOSTTY_CELL_WIDE_NARROW;
    unsafe {
        ghostty_grid_ref_cell(r, &mut cell);
        ghostty_cell_get(cell, GHOSTTY_CELL_DATA_WIDE, (&mut wide as *mut GhosttyCellWide).cast());
    }
    match wide {
        GHOSTTY_CELL_WIDE_WIDE => Width::Wide,
        GHOSTTY_CELL_WIDE_SPACER_TAIL | GHOSTTY_CELL_WIDE_SPACER_HEAD => Width::Spacer,
        _ => Width::Narrow,
    }
}

/// `f` on the codepoints of the cell at `r` (base character and combining
/// marks; empty when it has none or cannot be read). Read into a buffer on
/// the stack: screen reads visit every cell, and nearly all hold one
/// codepoint; only a longer cluster goes to the heap.
pub(super) fn with_codepoints<R>(r: &GhosttyGridRef, f: impl FnOnce(&[u32]) -> R) -> R {
    let mut stack = [0u32; 16];
    let mut len = 0usize;
    match unsafe { ghostty_grid_ref_graphemes(r, stack.as_mut_ptr(), stack.len(), &mut len) } {
        GHOSTTY_SUCCESS => f(&stack[..len.min(stack.len())]),
        GHOSTTY_OUT_OF_SPACE => {
            let mut heap = vec![0u32; len];
            if unsafe { ghostty_grid_ref_graphemes(r, heap.as_mut_ptr(), heap.len(), &mut len) } == GHOSTTY_SUCCESS {
                heap.truncate(len);
                f(&heap)
            } else {
                f(&[])
            }
        }
        _ => f(&[]),
    }
}

/// The codepoints of the cell at `r` (base character and combining marks).
pub(super) fn codepoints_at(r: &GhosttyGridRef) -> Vec<u32> {
    with_codepoints(r, <[u32]>::to_vec)
}

/// Add the text of the cell at `r` to `out` (placeholder cells show
/// none); whether it had any.
pub(super) fn push_text_at(r: &GhosttyGridRef, out: &mut String) -> bool {
    with_codepoints(r, |cps| {
        let before = out.len();
        out.extend(cps.iter().filter_map(|c| char::from_u32(*c)).filter(|c| *c != PLACEHOLDER));
        out.len() > before
    })
}

/// The text of the cell at `r`; placeholder cells show none.
pub(super) fn text_at(r: &GhosttyGridRef) -> String {
    let mut text = String::new();
    push_text_at(r, &mut text);
    text
}

/// The row of `r`, and one of its flags.
fn row_flag(r: &GhosttyGridRef, data: GhosttyRowData) -> bool {
    let mut row: GhosttyRow = Default::default();
    let mut flag = false;
    unsafe { ghostty_grid_ref_row(r, &mut row) == GHOSTTY_SUCCESS && ghostty_row_get(row, data, (&mut flag as *mut bool).cast()) == GHOSTTY_SUCCESS && flag }
}

/// Whether the row of `r` soft-wraps onto the next row.
pub(super) fn soft_wraps(r: &GhosttyGridRef) -> bool {
    row_flag(r, GHOSTTY_ROW_DATA_WRAP)
}

/// Whether the row of `r` holds Kitty placeholder cells.
pub(super) fn has_placeholders(r: &GhosttyGridRef) -> bool {
    row_flag(r, GHOSTTY_ROW_DATA_KITTY_VIRTUAL_PLACEHOLDER)
}

/// Bytes a libghostty-vt `*_alloc` call produced (freed here).
fn alloc_bytes(call: impl FnOnce(*mut *mut u8, *mut usize) -> GhosttyResult) -> Option<Vec<u8>> {
    let mut ptr: *mut u8 = std::ptr::null_mut();
    let mut len = 0usize;
    if call(&mut ptr, &mut len) != GHOSTTY_SUCCESS {
        return None;
    }
    if ptr.is_null() {
        return Some(Vec::new());
    }
    // SAFETY: the library handed over `len` bytes at `ptr`; freed right after.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
    unsafe { ghostty_free(std::ptr::null(), ptr, len) };
    Some(bytes)
}

/// Text from a formatter result: lossy UTF-8, trailing whitespace off.
fn trimmed_text(bytes: Option<Vec<u8>>) -> String {
    bytes.map(|b| String::from_utf8_lossy(&b).trim_end().to_owned()).unwrap_or_default()
}

/// The modes a full-screen or otherwise demanding program can leave on,
/// in the order Reset Terminal turns them off. Each entry is one VT
/// sequence; only the emulator sees them.
const GROUND_STEPS: &[&str] = &[
    "\x1b[?2026l", // synchronized output off
    "\x1b[<99u",   // pop the kitty keyboard stack
    "\x1b[=0u",    // kitty keyboard flags cleared
    "\x1b7",       // keep the cursor while leaving the alternate screen
    "\x1b[?1049l", // back to the main screen
    "\x1b[?9l",    // X10 mouse
    "\x1b[?1000l", // mouse press/release
    "\x1b[?1002l", // mouse drag
    "\x1b[?1003l", // mouse motion
    "\x1b[?1006l", // SGR mouse encoding
    "\x1b[?1016l", // SGR pixel mouse encoding
    "\x1b[?1005l", // UTF-8 mouse encoding
    "\x1b[?1015l", // urxvt mouse encoding
    "\x1b[?1004l", // focus reports
    "\x1b[?2004l", // bracketed paste
    "\x1b[?1l",    // application cursor keys
    "\x1b[?66l",   // application keypad
    "\x1b[?25h",   // cursor shown
    "\x1b[0 q",    // default cursor shape
    "\x1b[<99u",   // the stack of the other screen too
    "\x1b[=0u",
    "\x1b[>4m",    // modifyOtherKeys reset
    "\x1b[0m",     // default pen
    "\x1b7",       // the restored cursor saved again
];

/// What Reset Terminal writes to the emulator: every input mode a program
/// can leave behind back at the shell's defaults ([`GROUND_STEPS`]).
pub static INPUT_MODE_GROUND: LazyLock<String> = LazyLock::new(|| GROUND_STEPS.concat());

impl Vt {
    /// A grid reference for a point (`tag` says how rows are counted).
    pub(super) fn grid_ref(&self, tag: GhosttyPointTag, x: u16, y: u32) -> Option<GhosttyGridRef> {
        let mut point = GhosttyPoint { tag, ..Default::default() };
        point.value.coordinate = GhosttyPointCoordinate { x, y };
        let mut out = sized!(GhosttyGridRef);
        (unsafe { ghostty_terminal_grid_ref(self.term, point, &mut out) } == GHOSTTY_SUCCESS).then_some(out)
    }

    /// A grid reference converted to coordinates counted as `tag` says.
    pub(super) fn point_of(&self, r: &GhosttyGridRef, tag: GhosttyPointTag) -> Option<GhosttyPointCoordinate> {
        let mut p = GhosttyPointCoordinate::default();
        (unsafe { ghostty_terminal_point_from_grid_ref(self.term, r, tag, &mut p) } == GHOSTTY_SUCCESS).then_some(p)
    }

    /// The cells of one row, column by column, until the grid ends.
    fn row_cells(&self, tag: GhosttyPointTag, y: u32) -> impl Iterator<Item = (GhosttyGridRef, Width)> + '_ {
        (0..self.cols).map_while(move |x| self.grid_ref(tag, x, y)).map(|r| {
            let w = width_at(&r);
            (r, w)
        })
    }

    /// The active area (what the program drew last, wherever the view is
    /// scrolled) as plain lines, trailing blanks and empty rows trimmed.
    pub fn active_lines(&self) -> Vec<String> {
        let mut lines: Vec<String> = (0..u32::from(self.rows))
            .map(|y| {
                let mut line = String::new();
                for (r, width) in self.row_cells(GHOSTTY_POINT_TAG_ACTIVE, y) {
                    if !push_text_at(&r, &mut line) && width != Width::Spacer {
                        line.push(' ');
                    }
                }
                line.truncate(line.trim_end().len());
                line
            })
            .collect();
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        lines
    }

    /// The viewport's first row, counted from the top of the history.
    pub fn viewport_top(&self) -> Option<u32> {
        let r = self.grid_ref(GHOSTTY_POINT_TAG_VIEWPORT, 0, 0)?;
        self.point_of(&r, GHOSTTY_POINT_TAG_SCREEN).map(|p| p.y)
    }

    /// Rows of the history and the screen together.
    pub fn screen_rows(&self) -> u32 {
        u32::try_from(self.scrollbar().total).unwrap_or(u32::MAX)
    }

    /// Screen row `y` (from the top of the history) as one string per
    /// column ("" for a blank cell or a wide character's second half), and
    /// whether it soft-wraps onto the next row.
    pub fn screen_row(&self, y: u32) -> Option<(Vec<String>, bool)> {
        let first = self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, 0, y)?;
        let cells = self.row_cells(GHOSTTY_POINT_TAG_SCREEN, y).map(|(r, width)| if width == Width::Spacer { String::new() } else { text_at(&r) }).collect();
        Some((cells, soft_wraps(&first)))
    }

    /// The cursor's (column, row), the row counted from the top of the history.
    pub fn cursor_screen(&self) -> Option<(u16, u32)> {
        let (x, y) = self.cursor_active();
        let r = self.grid_ref(GHOSTTY_POINT_TAG_ACTIVE, x.min(self.cols.saturating_sub(1)), u32::from(y))?;
        self.point_of(&r, GHOSTTY_POINT_TAG_SCREEN).map(|p| (p.x, p.y))
    }

    /// The cursor in the active area.
    fn cursor_active(&self) -> (u16, u16) {
        let read = |data| super::ffi::fetch(0u16, |p| unsafe { ghostty_terminal_get(self.term, data, p) }).unwrap_or(0);
        (read(GHOSTTY_TERMINAL_DATA_CURSOR_X), read(GHOSTTY_TERMINAL_DATA_CURSOR_Y))
    }

    /// The text of a selection through Ghostty's formatter.
    fn format_selection(&self, selection: &GhosttySelection, emit: GhosttyFormatterFormat, unwrap: bool) -> String {
        let options = sized!(GhosttyTerminalSelectionFormatOptions { emit: emit, unwrap: unwrap, trim: true, selection: selection as *const GhosttySelection });
        trimmed_text(alloc_bytes(|ptr, len| unsafe { ghostty_terminal_selection_format_alloc(self.term, std::ptr::null(), options, ptr, len) }))
    }

    /// The history and the screen as plain text, soft wraps joined,
    /// trailing blanks trimmed (edit-scrollback dump, Copy Context).
    pub fn history_text(&self) -> String {
        let mut all = sized!(GhosttySelection);
        if unsafe { ghostty_terminal_select_all(self.term, &mut all) } != GHOSTTY_SUCCESS {
            return String::new();
        }
        self.format_selection(&all, GHOSTTY_FORMATTER_FORMAT_PLAIN, true)
    }

    /// Rows `from..=to` of the history and the screen (counted from the top
    /// of the history, see [`Self::screen_rows`]) as plain text or with VT
    /// styles (`ansi`), soft wraps joined (`unwrap`) or kept as rows,
    /// trailing blanks trimmed (`pane read`).
    pub fn rows_text(&self, from: u32, to: u32, ansi: bool, unwrap: bool) -> String {
        let start = self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, 0, from);
        let end = self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, self.cols.saturating_sub(1), to.max(from));
        let (Some(start), Some(end)) = (start, end) else { return String::new() };
        let span = sized!(GhosttySelection { start: start, end: end, rectangle: false });
        self.format_selection(&span, if ansi { GHOSTTY_FORMATTER_FORMAT_VT } else { GHOSTTY_FORMATTER_FORMAT_PLAIN }, unwrap)
    }

    /// The whole terminal as VT bytes through Ghostty's terminal formatter:
    /// history and screen with styles and links, the cursor, the program's
    /// modes, scrolling region, tab stops, folder and keyboard state. Not
    /// the palette: colours are the app's.
    fn formatted_terminal(&self) -> Vec<u8> {
        let screen = sized!(GhosttyFormatterScreenExtra { cursor: true, style: true, hyperlink: true, protection: true, kitty_keyboard: true, charsets: true });
        let extra = sized!(GhosttyFormatterTerminalExtra { palette: false, modes: true, scrolling_region: true, tabstops: true, pwd: true, keyboard: true, screen: screen });
        let options = sized!(GhosttyFormatterTerminalOptions { emit: GHOSTTY_FORMATTER_FORMAT_VT, unwrap: false, trim: false, extra: extra, selection: std::ptr::null() });
        let mut formatter: GhosttyFormatter = std::ptr::null_mut();
        if unsafe { ghostty_formatter_terminal_new(std::ptr::null(), &mut formatter, self.term, options) } != GHOSTTY_SUCCESS || formatter.is_null() {
            return Vec::new();
        }
        let bytes = alloc_bytes(|ptr, len| unsafe { ghostty_formatter_format_alloc(formatter, std::ptr::null(), ptr, len) });
        unsafe { ghostty_formatter_free(formatter) };
        bytes.unwrap_or_default()
    }

    /// VT bytes that rebuild this terminal in a fresh `Vt` of the same
    /// size: Windows' win32-input request, the formatted terminal, the
    /// title and the program's status. The background core sends it to a
    /// window that attaches; saved, it is a terminal's screen history.
    pub fn snapshot(&self) -> Vec<u8> {
        let mut out = Vec::new();
        if self.win32_input() {
            out.extend_from_slice(WIN32_MODE_ON);
        }
        out.extend(self.formatted_terminal());
        let title = self.title();
        if !title.is_empty() && !title.chars().any(char::is_control) {
            out.extend_from_slice(b"\x1b]2;");
            out.extend_from_slice(title.as_bytes());
            out.extend_from_slice(b"\x1b\\");
        }
        if let Some(state) = self.program_status() {
            out.extend_from_slice(b"\x1b]7501;state=");
            out.extend_from_slice(state.word().as_bytes());
            out.extend_from_slice(b"\x1b\\");
        }
        out
    }

    /// Clear pane: the history and the screen go except the line the
    /// cursor is on (with the rows it wrapped from), which moves to the
    /// top. Not in a full-screen program (alternate screen): false. Only
    /// the emulator changes; the program hears nothing.
    pub fn clear_keep_line(&mut self) -> bool {
        if self.alt_screen() {
            return false;
        }
        let (_, cursor_row) = self.cursor_active();
        let continues = |y: u16| self.grid_ref(GHOSTTY_POINT_TAG_ACTIVE, 0, u32::from(y)).is_some_and(|r| soft_wraps(&r));
        let line_start = (0..cursor_row).rev().take_while(|y| continues(*y)).last().unwrap_or(cursor_row);
        let mut seq = String::new();
        if line_start > 0 {
            // Scroll the rows above into the history, follow with the cursor.
            seq.push_str(&format!("\x1b[{line_start}S\x1b[{line_start}A"));
        }
        // Then drop the history.
        seq.push_str("\x1b[3J");
        self.write(seq.as_bytes());
        self.scroll_to_bottom();
        true
    }

    /// Reset Terminal: modes a program left on (mouse reporting,
    /// bracketed paste, kitty keys, the alternate screen…) go back to the
    /// shell's defaults, without restarting anything.
    pub fn reset_input_modes(&mut self) {
        let ground = INPUT_MODE_GROUND.as_bytes().to_vec();
        self.write(&ground);
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn the_ground_sequence_is_well_formed() {
        assert!(GROUND_STEPS.iter().all(|s| s.starts_with('\x1b')));
        assert!(INPUT_MODE_GROUND.contains("\x1b[?2004l") && INPUT_MODE_GROUND.contains("\x1b[?1000l"));
        assert_eq!(Width::Wide.columns(), 2);
        assert_eq!(Width::Spacer.columns(), 1);
    }
}
