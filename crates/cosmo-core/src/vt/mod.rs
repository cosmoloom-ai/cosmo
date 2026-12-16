//! Cosmo's terminal emulator: Ghostty's libghostty-vt (https://ghostty.org,
//! MIT) behind a small safe API. It parses everything a program prints,
//! keeps the screen and its scrollback, answers the program's queries, and
//! encodes keys, mouse, paste and focus the way the program asked for them.
//!
//! The parts:
//! - [`callbacks`]: what the terminal reports while parsing (replies, title,
//!   status, size/attribute/colour-scheme questions, clipboard writes);
//! - [`frame`]: the viewport through libghostty-vt's render state, cells
//!   painted with reverse video, the selection and the contrast net;
//! - [`color`]: WCAG contrast and the minimum-contrast net;
//! - [`selection`]: mouse gestures (double/triple click) and selections;
//! - [`mouse`], [`input`]: mouse reports, keys, paste and focus;
//! - [`grid`], [`links`], [`search`], [`images`]: reading the screen and
//!   its history, links under the pointer, find, Kitty images.

mod callbacks;
mod color;
mod ffi;
mod frame;
mod grid;
mod images;
mod input;
mod links;
mod mouse;
mod search;
mod selection;
mod theme;

#[cfg(test)]
mod tests;

pub use color::{FAINT_OPACITY, MINIMUM_CONTRAST, Rgb, contrast};
pub use frame::{Cell, Cursor, CursorShape, Frame, Row, Underline};
pub use grid::INPUT_MODE_GROUND;
pub use images::{ImageLayer, Placement};
pub use input::Mods;
pub use links::{LinkHit, Spans};
pub use mouse::{MouseAction, MouseButton};
pub use search::{SearchProgress, SearchSpan};
pub use selection::SelectStep;
pub use theme::{Theme, app_theme, set_app_theme};

use callbacks::Inbox;
use ffi::{expect_ok, fetch, ptr, sized, text_of};
use ghostty_sys::*;

/// Rows of the scrollable area: total, the viewport's offset into it, and
/// the viewport's length.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Scrollbar {
    pub total: u64,
    pub offset: u64,
    pub len: u64,
}

impl Scrollbar {
    pub fn at_bottom(&self) -> bool {
        self.offset + self.len >= self.total
    }
}

/// What a program reports about itself (OSC 7501).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProgramState {
    Idle,
    Working,
    Done,
    Blocked,
    Error,
}

impl ProgramState {
    /// The OSC 7501 word for the state.
    fn word(self) -> &'static str {
        match self {
            ProgramState::Idle => "idle",
            ProgramState::Working => "working",
            ProgramState::Done => "done",
            ProgramState::Blocked => "blocked",
            ProgramState::Error => "error",
        }
    }
}

/// DEC private modes read here.
const MODE_DECCKM: GhosttyMode = 1;
const MODE_FOCUS_EVENTS: GhosttyMode = 1004;
const MODE_ALT_SCROLL: GhosttyMode = 1007;
const MODE_BRACKETED_PASTE: GhosttyMode = 2004;
/// Grapheme clustering, on from the start as in Ghostty itself: a VS16
/// sequence such as ✍️ takes two cells.
const MODE_GRAPHEME_CLUSTER: GhosttyMode = 2027;
/// The program wants a report when the colour scheme flips (`CSI ? 997 ;
/// 1 n` dark, `; 2 n` light).
const MODE_COLOR_SCHEME_REPORT: GhosttyMode = 2031;

/// Scrollback is bounded in bytes as well as lines: at least this much,
/// more for long line limits (a row takes up to about 1.6 KB).
const SCROLLBACK_FLOOR_BYTES: usize = 16_000_000;
const SCROLLBACK_BYTES_PER_LINE: usize = 1600;

/// What a terminal's screens, history and images take ([`Vt::memory`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Memory {
    /// Physical memory in use now: the figure to budget against.
    pub resident: u64,
    /// Address space set aside (at least the screens' resident part).
    pub reserved: u64,
    /// The part of `resident` that is compressed history.
    pub compressed: u64,
    /// History can be compressed on this system ([`Vt::compress_step`]).
    pub compressible: bool,
}

/// One terminal. Not thread-safe by itself; `TermSession` keeps it behind a
/// mutex.
pub struct Vt {
    term: GhosttyTerminal,
    renderer: frame::Renderer,
    keyboard: input::Keyboard,
    mouse: mouse::MouseEncoder,
    gestures: selection::Gestures,
    /// Where the callbacks write; boxed so its address stays fixed.
    inbox: Box<Inbox>,
    cols: u16,
    rows: u16,
    theme: Theme,
    /// Ghostty's default 256-colour palette; the theme replaces the first 16.
    base_palette: [GhosttyColorRgb; 256],
    /// Whether the program (Windows' ConPTY) asked for win32 key events.
    win32: input::Win32Watch,
    finder: search::Finder,
    /// Sixel and iTerm2 images, handed to Ghostty as Kitty images (None:
    /// inline images are off).
    images: Option<crate::inline_images::StreamImages>,
    /// When the history is compressed ([`Vt::compress_when_idle`]).
    squeeze: Squeeze,
}

/// History is compressed once a terminal has been left alone this long
/// (no output, scrolling or search): rows read back meanwhile come back
/// whole, at once.
pub const COMPRESS_IDLE: std::time::Duration = std::time::Duration::from_millis(if cfg!(test) { 300 } else { 5000 });

/// Compression of one terminal's history: what it was doing when last
/// looked at, since when, and the memory it took when a pass finished.
#[derive(Clone, Copy, Debug)]
struct Squeeze {
    activity: u64,
    since: std::time::Instant,
    done: Option<u64>,
}

/// History read back whole (a copy of it, a save) grows the memory by more
/// than this before it is compressed again: reading is not activity.
const REGROWN: u64 = 1 << 20;

/// Bound a terminal's history to `lines` rows, and in bytes as well: at
/// least the floor, more for long limits.
///
/// # Safety
/// `term` must be a live terminal.
unsafe fn set_history_lines(term: GhosttyTerminal, lines: usize) {
    let bytes = SCROLLBACK_FLOOR_BYTES.max(lines.saturating_mul(SCROLLBACK_BYTES_PER_LINE));
    unsafe {
        expect_ok(ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_BYTES, ptr(&bytes)), "scrollback bytes");
        expect_ok(ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES, ptr(&lines)), "scrollback lines");
    }
}

// SAFETY: libghostty-vt has no thread affinity; a terminal must only not be
// used from two threads at once, which `&mut self` (and the session's mutex)
// guarantees. The callbacks only touch the inbox and (the render hold) the
// renderer's render state, both owned by the same `Vt` and only reached
// through a write, which takes `&mut self` too.
unsafe impl Send for Vt {}

impl Vt {
    /// A terminal with inline images as Settings › Terminal has them.
    pub fn new(cols: u16, rows: u16) -> Vt {
        Self::with_images(cols, rows, crate::term_settings::get().inline_images)
    }

    /// A terminal with inline images (Kitty graphics, Sixel, iTerm2) on or off.
    pub fn with_images(cols: u16, rows: u16, images: bool) -> Vt {
        let (cols, rows) = (cols.max(1), rows.max(1));
        let settings = crate::term_settings::get();
        let theme = app_theme();
        let mut term = std::ptr::null_mut();
        expect_ok(unsafe { ghostty_terminal_new(std::ptr::null(), &mut term, cols, rows) }, "terminal");
        let mut inbox = Box::new(Inbox { grid: (cols, rows), dark: theme.is_dark(), clipboard_allowed: settings.clipboard_write, sixel: images, ..Inbox::default() });
        let clustering = GhosttyTerminalModeConfig { mode: MODE_GRAPHEME_CLUSTER, value: true };
        unsafe {
            callbacks::attach(term, &mut inbox);
            ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_MODE_DEFAULT, ptr(&clustering));
            set_history_lines(term, settings.scrollback_lines as usize);
            callbacks::configure_images(term, images);
        }
        let mut base_palette = [GhosttyColorRgb::default(); 256];
        unsafe { ghostty_color_palette_default(base_palette.as_mut_ptr()) };
        let mut vt = Vt {
            term,
            renderer: frame::Renderer::new(),
            keyboard: input::Keyboard::new(),
            mouse: mouse::MouseEncoder::new(),
            gestures: selection::Gestures::new(),
            inbox,
            cols,
            rows,
            theme,
            base_palette,
            win32: input::Win32Watch::default(),
            finder: search::Finder::default(),
            images: images.then(crate::inline_images::StreamImages::default),
            squeeze: Squeeze { activity: 0, since: std::time::Instant::now(), done: None },
        };
        vt.apply_theme();
        vt
    }

    pub fn size(&self) -> (u16, u16) {
        (self.cols, self.rows)
    }

    /// Feed program output.
    pub fn write(&mut self, bytes: &[u8]) {
        self.win32.scan(bytes);
        let term = self.term;
        let mut parse = |b: &[u8]| unsafe { ghostty_terminal_vt_write(term, b.as_ptr(), b.len()) };
        match self.images.as_mut() {
            Some(images) => {
                // Until the view says, a cell is taken to be 8×16 pixels.
                let (w, h) = self.inbox.cell_px;
                let geometry = crate::inline_images::Geometry { cols: self.cols, rows: self.rows, cell_w: if w == 0 { 8 } else { w }, cell_h: if h == 0 { 16 } else { h } };
                images.feed(bytes, geometry, &mut parse);
            }
            None => parse(bytes),
        }
        self.feed_search();
    }

    /// What the terminal answers the program since the last call.
    pub fn take_replies(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.inbox.replies)
    }

    /// The window title, once the program has set one.
    pub fn title(&self) -> String {
        let raw = fetch(GhosttyString::default(), |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_TITLE, p) });
        raw.and_then(|s| unsafe { text_of(s) }).unwrap_or_default()
    }

    /// Whether the title changed since the last call.
    pub fn take_title_changed(&mut self) -> bool {
        std::mem::take(&mut self.inbox.title_changed)
    }

    /// The program's own status report (OSC 7501), if it sent one.
    pub fn program_status(&self) -> Option<ProgramState> {
        self.inbox.status
    }

    /// Use `theme` from now on. When it turns dark to light or back, a
    /// program that asked for colour-scheme reports (mode 2031) is told, once
    /// the new colours answer its queries (the report is in `take_replies`).
    pub fn set_theme(&mut self, theme: &Theme) {
        if &self.theme == theme {
            return;
        }
        self.theme = theme.clone();
        self.apply_theme();
        let dark = theme.is_dark();
        let flipped = std::mem::replace(&mut self.inbox.dark, dark) != dark;
        if flipped && self.mode(MODE_COLOR_SCHEME_REPORT) {
            let scheme = if dark { GHOSTTY_COLOR_SCHEME_DARK } else { GHOSTTY_COLOR_SCHEME_LIGHT };
            let mut report = [0u8; 16];
            let mut len = 0usize;
            if unsafe { ghostty_color_scheme_report_encode(scheme, report.as_mut_ptr() as *mut _, report.len(), &mut len) } == GHOSTTY_SUCCESS {
                self.inbox.replies.extend_from_slice(&report[..len]);
            }
        }
    }

    pub fn theme(&self) -> &Theme {
        &self.theme
    }

    fn apply_theme(&mut self) {
        let mut palette = self.base_palette;
        for (slot, c) in palette.iter_mut().zip(self.theme.palette16) {
            *slot = c.into();
        }
        let [fg, bg, cursor]: [GhosttyColorRgb; 3] = [self.theme.fg.into(), self.theme.bg.into(), self.theme.cursor.into()];
        unsafe {
            ghostty_terminal_set(self.term, GHOSTTY_TERMINAL_OPT_COLOR_FOREGROUND, ptr(&fg));
            ghostty_terminal_set(self.term, GHOSTTY_TERMINAL_OPT_COLOR_BACKGROUND, ptr(&bg));
            ghostty_terminal_set(self.term, GHOSTTY_TERMINAL_OPT_COLOR_CURSOR, ptr(&cursor));
            ghostty_terminal_set(self.term, GHOSTTY_TERMINAL_OPT_COLOR_PALETTE, palette.as_ptr() as *const std::ffi::c_void);
        }
    }

    /// Resize the grid (text reflows) and tell size reports the cell size in pixels.
    pub fn resize(&mut self, cols: u16, rows: u16, cell_w: u32, cell_h: u32) {
        if cols == 0 || rows == 0 {
            return;
        }
        let cell_px = (cell_w.max(1), cell_h.max(1));
        if (cols, rows) == (self.cols, self.rows) && cell_px == self.inbox.cell_px {
            return;
        }
        (self.cols, self.rows) = (cols, rows);
        self.inbox.grid = (cols, rows);
        self.inbox.cell_px = cell_px;
        unsafe { ghostty_terminal_resize(self.term, cols, rows, cell_px.0, cell_px.1) };
        self.feed_search();
    }

    fn mode(&self, mode: GhosttyMode) -> bool {
        fetch(GhosttyTerminalModeConfig { mode, value: false }, |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_MODE, p) }).is_some_and(|m| m.value)
    }

    fn flag(&self, data: GhosttyTerminalData) -> bool {
        fetch(false, |p| unsafe { ghostty_terminal_get(self.term, data, p) }).unwrap_or(false)
    }

    pub fn app_cursor(&self) -> bool {
        self.mode(MODE_DECCKM)
    }

    pub fn bracketed_paste(&self) -> bool {
        self.mode(MODE_BRACKETED_PASTE)
    }

    /// The kitty keyboard protocol flags the program pushed (0: legacy keys).
    pub fn kitty_keyboard_flags(&self) -> u8 {
        fetch(0u8, |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_KITTY_KEYBOARD_FLAGS, p) }).unwrap_or(0)
    }

    /// Windows' ConPTY asked for win32 key events (see `input::Win32Watch`).
    pub fn win32_input(&self) -> bool {
        self.win32.on()
    }

    /// The program reports mouse events (it asked for any tracking mode).
    pub fn mouse_tracking(&self) -> bool {
        self.flag(GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING)
    }

    /// In the alternate screen the wheel becomes arrow keys (xterm's
    /// alternate scroll, on unless the program turned mode 1007 off).
    pub fn wheel_sends_arrows(&self) -> bool {
        self.alt_screen() && !self.mouse_tracking() && self.mode(MODE_ALT_SCROLL)
    }

    pub fn alt_screen(&self) -> bool {
        fetch(GHOSTTY_TERMINAL_SCREEN_PRIMARY, |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, p) }) == Some(GHOSTTY_TERMINAL_SCREEN_ALTERNATE)
    }

    pub fn scrollbar(&self) -> Scrollbar {
        let sb = fetch(GhosttyTerminalScrollbar::default(), |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_SCROLLBAR, p) }).unwrap_or_default();
        Scrollbar { total: sb.total, offset: sb.offset, len: sb.len }
    }

    /// The memory the screens, their history and images take, in bytes.
    pub fn memory(&self) -> Memory {
        let m = fetch(sized!(GhosttyTerminalMemoryUsage), |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_MEMORY_USAGE, p) }).unwrap_or_default();
        Memory {
            resident: m.primary_resident_bytes + m.alternate_resident_bytes + m.primary_image_bytes + m.alternate_image_bytes,
            reserved: m.primary_virtual_bytes + m.alternate_virtual_bytes,
            compressed: m.primary_compressed_bytes + m.alternate_compressed_bytes,
            compressible: m.compression_supported,
        }
    }

    /// Compress the history a little (a bounded step, for idle moments):
    /// the rows stay as they are, read back on demand, in less memory.
    /// True while there is more to do; false when done (until output
    /// comes) or where compression is not supported.
    pub fn compress_step(&mut self) -> bool {
        let mut result = GHOSTTY_TERMINAL_COMPRESSION_RESULT_UNSUPPORTED;
        let ok = unsafe { ghostty_terminal_compress(self.term, GHOSTTY_TERMINAL_COMPRESSION_MODE_INCREMENTAL, &mut result) };
        ok == GHOSTTY_SUCCESS && result == GHOSTTY_TERMINAL_COMPRESSION_RESULT_PENDING
    }

    /// Changes whenever the terminal did something that compression has to
    /// look at again (new history, a scroll, a search).
    pub fn compression_activity(&self) -> u64 {
        let mut token = 0;
        unsafe { ghostty_terminal_compression_activity(self.term, &mut token) };
        token
    }

    /// Call now and then (a few times a second): once the terminal has
    /// been left alone for [`COMPRESS_IDLE`], each call compresses a
    /// little of its history, until a pass is done or it is used again.
    /// True when it compressed.
    pub fn compress_when_idle(&mut self) -> bool {
        let activity = self.compression_activity();
        let now = std::time::Instant::now();
        let restart = match self.squeeze.done {
            _ if activity != self.squeeze.activity => true,
            Some(resident) => self.memory().resident > resident + REGROWN,
            None => false,
        };
        if restart {
            self.squeeze = Squeeze { activity, since: now, done: None };
            return false;
        }
        if self.squeeze.done.is_some() || now.duration_since(self.squeeze.since) < COMPRESS_IDLE {
            return false;
        }
        // A step is bounded work (a page or so); a few keep a pass short
        // without holding the terminal long.
        for _ in 0..4 {
            if !self.compress_step() {
                self.squeeze.done = Some(self.memory().resident);
                break;
            }
        }
        // Compressing is not using: what it changed is not new activity.
        self.squeeze.activity = self.compression_activity();
        true
    }

    fn scroll_viewport(&mut self, how: GhosttyTerminalScrollViewport) {
        unsafe { ghostty_terminal_scroll_viewport(self.term, how) };
        self.feed_search();
    }

    /// Move the viewport by `delta` rows (negative = back into history).
    pub fn scroll(&mut self, delta: isize) {
        let mut how = GhosttyTerminalScrollViewport { tag: GHOSTTY_SCROLL_VIEWPORT_DELTA, ..Default::default() };
        how.value.delta = delta;
        self.scroll_viewport(how);
    }

    pub fn scroll_to_bottom(&mut self) {
        self.scroll_viewport(GhosttyTerminalScrollViewport { tag: GHOSTTY_SCROLL_VIEWPORT_BOTTOM, ..Default::default() });
    }

    /// Scroll so screen row `row` (from the top of the history) is the
    /// viewport's first.
    pub fn scroll_to_row(&mut self, row: usize) {
        let mut how = GhosttyTerminalScrollViewport { tag: GHOSTTY_SCROLL_VIEWPORT_ROW, ..Default::default() };
        how.value.row = row;
        self.scroll_viewport(how);
    }

    /// The folder the shell reported last (OSC 7, OSC 9;9, OSC 1337
    /// CurrentDir), when it is one here.
    pub fn pwd(&self) -> Option<std::path::PathBuf> {
        let raw = fetch(GhosttyString::default(), |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_PWD, p) })?;
        crate::links::pwd_path(&unsafe { text_of(raw) }?)
    }

    /// Let programs write the clipboard (OSC 52) or not.
    pub fn allow_clipboard_write(&mut self, allow: bool) {
        self.inbox.clipboard_allowed = allow;
    }

    /// The program's clipboard writes since the last call: the clipboard,
    /// and (Linux) the primary selection. `Some("")` clears it.
    pub fn take_clipboard(&mut self) -> [Option<String>; 2] {
        std::mem::take(&mut self.inbox.clipboard)
    }
}

impl Drop for Vt {
    fn drop(&mut self) {
        // Everything that refers to the terminal goes before it. A render
        // hold ending as it goes would find no render state to capture into.
        self.inbox.capture = None;
        unsafe {
            self.finder.release();
            self.gestures.release(self.term);
            self.mouse.release();
            self.keyboard.release();
            self.renderer.release();
            ghostty_terminal_free(self.term);
        }
    }
}
