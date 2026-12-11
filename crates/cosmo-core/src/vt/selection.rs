//! Selecting text: mouse gestures run through libghostty-vt's selection
//! gesture state machine (which knows double-click words and triple-click
//! lines), and direct selections for Shift+click, copy mode and Select All.

use super::Vt;
use super::ffi::{expect_ok, fetch, ptr, sized, take_alloc};
use ghostty_sys::*;
use std::sync::OnceLock;
use std::time::Instant;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SelectStep {
    Press,
    Drag,
    Release,
}

/// Gesture positions are whole numbers of "surface units"; a cell is
/// rarely a whole number of pixels, so a pixel is cut into this many.
const UNITS_PER_PIXEL: f64 = 64.0;
/// Clicks closer together than this count as one double or triple click
/// (GPUI does not tell the platform's setting).
const MULTI_CLICK_NS: u64 = 500_000_000;
/// …and no farther apart than this, in pixels.
const MULTI_CLICK_SLOP_PX: f64 = 4.0;

fn units(px: f32) -> f64 {
    f64::from(px) * UNITS_PER_PIXEL
}

/// Nanoseconds on a monotonic clock (what gesture timing wants).
fn now_ns() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_nanos() as u64
}

/// The gesture tracker and one reusable event per step.
pub(super) struct Gestures {
    tracker: GhosttySelectionGesture,
    press: GhosttySelectionGestureEvent,
    drag: GhosttySelectionGestureEvent,
    release: GhosttySelectionGestureEvent,
}

impl Gestures {
    pub fn new() -> Gestures {
        let null = std::ptr::null();
        let event = |kind| {
            let mut e = std::ptr::null_mut();
            expect_ok(unsafe { ghostty_selection_gesture_event_new(null, &mut e, kind) }, "selection gesture event");
            e
        };
        let mut tracker = std::ptr::null_mut();
        expect_ok(unsafe { ghostty_selection_gesture_new(null, &mut tracker) }, "selection gesture");
        Gestures {
            tracker,
            press: event(GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_PRESS),
            drag: event(GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_DRAG),
            release: event(GHOSTTY_SELECTION_GESTURE_EVENT_TYPE_RELEASE),
        }
    }

    /// # Safety
    /// Called once, before `term` is freed.
    pub unsafe fn release(&mut self, term: GhosttyTerminal) {
        unsafe {
            for e in [self.press, self.drag, self.release] {
                ghostty_selection_gesture_event_free(e);
            }
            ghostty_selection_gesture_free(self.tracker, term);
        }
    }
}

impl Vt {
    /// The grid reference of a viewport cell, clamped into the grid.
    fn viewport_ref(&self, col: u16, row: u16) -> Option<GhosttyGridRef> {
        self.grid_ref(GHOSTTY_POINT_TAG_VIEWPORT, col.min(self.cols.saturating_sub(1)), u32::from(row.min(self.rows.saturating_sub(1))))
    }

    /// Make `selection` the terminal's (None: nothing selected).
    fn set_selection(&mut self, selection: Option<&GhosttySelection>) {
        let value = selection.map_or(std::ptr::null(), ptr);
        unsafe { ghostty_terminal_set(self.term, GHOSTTY_TERMINAL_OPT_SELECTION, value) };
    }

    fn current_selection(&self) -> Option<GhosttySelection> {
        fetch(sized!(GhosttySelection), |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_SELECTION, p) })
    }

    /// Select from `start` to `end` (grid references, inclusive).
    fn select_refs(&mut self, start: GhosttyGridRef, end: GhosttyGridRef) {
        let selection = GhosttySelection { size: std::mem::size_of::<GhosttySelection>(), start, end, rectangle: false };
        self.set_selection(Some(&selection));
    }

    /// One step of a mouse selection on viewport cell (`col`, `row`); `x`, `y`
    /// are the pointer's pixels inside the grid, `cell_w` a cell's width and
    /// `grid_h` the grid's height in the same pixels. Double-click selects a
    /// word and triple-click a line (Ghostty's gesture rules).
    #[allow(clippy::too_many_arguments)]
    pub fn select(&mut self, step: SelectStep, col: u16, row: u16, x: f32, y: f32, cell_w: f32, grid_h: f32) {
        let Some(at) = self.viewport_ref(col, row) else { return };
        let g = &self.gestures;
        let event = match step {
            SelectStep::Press => g.press,
            SelectStep::Drag => g.drag,
            SelectStep::Release => g.release,
        };
        let set = |option, value: *const std::ffi::c_void| unsafe { ghostty_selection_gesture_event_set(event, option, value) };
        set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_REF, ptr(&at));
        let position = GhosttySurfacePosition { x: units(x), y: units(y) };
        match step {
            SelectStep::Press => {
                set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_POSITION, ptr(&position));
                set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_TIME_NS, ptr(&now_ns()));
                set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_REPEAT_INTERVAL_NS, ptr(&MULTI_CLICK_NS));
                set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_REPEAT_DISTANCE, ptr(&(MULTI_CLICK_SLOP_PX * UNITS_PER_PIXEL)));
            }
            SelectStep::Drag => {
                let geometry = GhosttySelectionGestureGeometry {
                    columns: u32::from(self.cols),
                    cell_width: units(cell_w.max(1.0)).round() as u32,
                    padding_left: 0,
                    screen_height: units(grid_h.max(1.0)).round() as u32,
                };
                set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_POSITION, ptr(&position));
                set(GHOSTTY_SELECTION_GESTURE_EVENT_OPT_GEOMETRY, ptr(&geometry));
            }
            // A release only records where the pointer let go.
            SelectStep::Release => {}
        }
        let mut selection = sized!(GhosttySelection);
        let result = unsafe { ghostty_selection_gesture_event(g.tracker, self.term, event, &mut selection) };
        if result == GHOSTTY_SUCCESS {
            self.set_selection(Some(&selection));
        } else if step == SelectStep::Press {
            // A single click selects nothing: it clears what was selected.
            self.set_selection(None);
        }
    }

    /// Forget the click sequence (a Shift+click extension bypasses the
    /// gesture, so the next press must not count as its double-click).
    pub fn reset_selection_gesture(&mut self) {
        unsafe { ghostty_selection_gesture_reset(self.gestures.tracker, self.term) };
    }

    /// Move the selection's end to a viewport cell, keeping its start
    /// (Shift+click). False when nothing is selected.
    pub fn extend_selection(&mut self, col: u16, row: u16) -> bool {
        let (Some(current), Some(end)) = (self.current_selection(), self.viewport_ref(col, row)) else { return false };
        self.select_refs(current.start, end);
        true
    }

    /// Select from one viewport cell to another (inclusive).
    pub fn select_cells(&mut self, from: (u16, u16), to: (u16, u16)) {
        let point = |(x, y): (u16, u16)| self.grid_ref(GHOSTTY_POINT_TAG_VIEWPORT, x, u32::from(y));
        if let (Some(start), Some(end)) = (point(from), point(to)) {
            self.select_refs(start, end);
        }
    }

    /// Select from one screen cell to another, rows counted from the top of
    /// the history (keyboard copy mode); `lines` selects whole rows.
    pub fn select_screen(&mut self, from: (u16, u32), to: (u16, u32), lines: bool) {
        let (first, last) = if (from.1, from.0) <= (to.1, to.0) { (from, to) } else { (to, from) };
        let right = self.cols.saturating_sub(1);
        let (x0, x1) = if lines { (0, right) } else { (first.0.min(right), last.0.min(right)) };
        let (Some(start), Some(end)) = (self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, x0, first.1), self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, x1, last.1)) else { return };
        self.select_refs(start, end);
    }

    /// Select the screen and its history.
    pub fn select_all(&mut self) {
        let mut all = sized!(GhosttySelection);
        if unsafe { ghostty_terminal_select_all(self.term, &mut all) } == GHOSTTY_SUCCESS {
            self.set_selection(Some(&all));
        }
    }

    pub fn clear_selection(&mut self) {
        self.set_selection(None);
    }

    pub fn has_selection(&self) -> bool {
        self.current_selection().is_some()
    }

    /// The selected text (soft wraps joined, trailing blanks trimmed).
    pub fn selection_text(&self) -> Option<String> {
        let options = sized!(GhosttyTerminalSelectionFormatOptions { emit: GHOSTTY_FORMATTER_FORMAT_PLAIN, unwrap: true, trim: true });
        let term = self.term;
        take_alloc(|data, len| unsafe { ghostty_terminal_selection_format_alloc(term, std::ptr::null(), options, data, len) }).filter(|t| !t.is_empty())
    }
}
