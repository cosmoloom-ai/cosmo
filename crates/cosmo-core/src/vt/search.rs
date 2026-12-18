//! Find in the terminal: Ghostty's incremental search over the screen and
//! its history. The search is advanced a bounded step at a time (feed to
//! copy what changed, tick to look through it), so the UI thread never
//! waits on a long history; the matches on screen become highlight spans.

use super::Vt;
use super::ffi::{ptr, ptr_mut, sized};
use super::grid::{Width, width_at};
use ghostty_sys::*;

/// A highlighted match on one viewport row: first and last column
/// (inclusive), and whether it is the selected match.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchSpan {
    pub row: u16,
    pub start: u16,
    pub end: u16,
    pub selected: bool,
}

/// How far a search got: matches so far, the selected one (0 = newest),
/// and whether it has caught up with the terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SearchProgress {
    pub total: usize,
    pub selected: Option<usize>,
    pub complete: bool,
}

impl Default for SearchProgress {
    fn default() -> Self {
        SearchProgress { total: 0, selected: None, complete: true }
    }
}

/// One terminal's search: the Ghostty handle (made on first use) and what
/// was last read from it.
#[derive(Default)]
pub(super) struct Finder {
    handle: Option<GhosttySearch>,
    /// A needle is set.
    looking: bool,
    progress: SearchProgress,
    spans: Vec<SearchSpan>,
}

/// Split a match from `(x0, y0)` to `(x1, y1)` (viewport cells, inclusive,
/// ordered) into one span per visible row.
fn row_spans(from: (u16, u32), to: (u16, u32), cols: u16, rows: u16, selected: bool) -> Vec<SearchSpan> {
    let last_col = cols.saturating_sub(1);
    let bottom = to.1.min(u32::from(rows).saturating_sub(1));
    (from.1..=bottom)
        .filter_map(|y| {
            let start = if y == from.1 { from.0 } else { 0 };
            let end = if y == to.1 { to.0 } else { last_col };
            (start <= end && start < cols).then(|| SearchSpan { row: y as u16, start, end: end.min(last_col), selected })
        })
        .collect()
}

impl Finder {
    pub fn spans(&self) -> &[SearchSpan] {
        &self.spans
    }

    /// The handle while a search runs.
    fn live(&self) -> Option<GhosttySearch> {
        self.handle.filter(|_| self.looking)
    }

    fn status(search: GhosttySearch) -> GhosttySearchStatus {
        let mut status = GHOSTTY_SEARCH_STATUS_COMPLETE;
        unsafe { ghostty_search_get(search, GHOSTTY_SEARCH_DATA_STATUS, ptr_mut(&mut status)) };
        status
    }

    /// # Safety
    /// Called once, before the terminal is freed.
    pub unsafe fn release(&mut self) {
        if let Some(search) = self.handle.take() {
            unsafe { ghostty_search_free(search) };
        }
    }
}

impl Vt {
    /// Search the screen and its history for `needle` (literal; ASCII
    /// letters match either case). An empty needle ends the search.
    pub fn set_search(&mut self, needle: &str) {
        if needle.is_empty() {
            if let Some(search) = self.finder.handle {
                unsafe { ghostty_search_set(search, GHOSTTY_SEARCH_OPT_NEEDLE, std::ptr::null()) };
            }
            self.finder.looking = false;
            self.finder.progress = SearchProgress::default();
            self.finder.spans.clear();
            return;
        }
        if self.finder.handle.is_none() {
            let mut search: GhosttySearch = std::ptr::null_mut();
            if unsafe { ghostty_search_new(std::ptr::null(), &mut search, self.term) } != GHOSTTY_SUCCESS || search.is_null() {
                return;
            }
            self.finder.handle = Some(search);
        }
        let Some(search) = self.finder.handle else { return };
        let text = GhosttyString { ptr: needle.as_ptr(), len: needle.len() };
        if unsafe { ghostty_search_set(search, GHOSTTY_SEARCH_OPT_NEEDLE, ptr(&text)) } != GHOSTTY_SUCCESS {
            return;
        }
        self.finder.looking = true;
        self.feed_search();
        self.progress_search();
    }

    pub fn search_progress(&self) -> SearchProgress {
        self.finder.progress
    }

    /// One bounded step of the search (never Ghostty's blocking run).
    /// Returns whether the count, selection or highlights changed.
    pub fn progress_search(&mut self) -> bool {
        let Some(search) = self.finder.live() else { return false };
        let before = (self.finder.progress, self.finder.spans.clone());
        if Finder::status(search) == GHOSTTY_SEARCH_STATUS_FEED_REQUIRED {
            self.feed_search();
        }
        let mut status = GHOSTTY_SEARCH_STATUS_COMPLETE;
        if unsafe { ghostty_search_tick(search, &mut status) } == GHOSTTY_SUCCESS {
            self.read_search(search, status);
        }
        before.0 != self.finder.progress || before.1 != self.finder.spans
    }

    /// Select the next older match (`previous`: the next newer one),
    /// scrolling to it. Only once the search caught up (Ghostty would
    /// otherwise catch up synchronously, on the UI thread).
    pub fn search_navigate(&mut self, previous: bool) -> bool {
        let Some(search) = self.finder.live().filter(|_| self.finder.progress.complete) else { return false };
        let step = if previous { GHOSTTY_SEARCH_OPT_SELECT_PREV } else { GHOSTTY_SEARCH_OPT_SELECT_NEXT };
        if unsafe { ghostty_search_set(search, step, std::ptr::null()) } != GHOSTTY_SUCCESS {
            return false;
        }
        self.feed_search();
        // Ghostty brings the match to the viewport's top row, under the
        // find box: show a few lines before it too (fewer on a short screen,
        // where the match must stay in view).
        let lines = (self.rows / 4).min(3);
        if lines > 0 && self.finder.spans.iter().any(|s| s.selected && s.row < 2) {
            self.scroll(-(lines as isize));
            self.feed_search();
        }
        true
    }

    /// Let the search see the terminal as it is now (after output, a
    /// resize or a scroll), then re-read what it reports.
    pub(super) fn feed_search(&mut self) {
        let Some(search) = self.finder.live() else { return };
        if unsafe { ghostty_search_feed(search) } == GHOSTTY_SUCCESS {
            self.read_search(search, Finder::status(search));
        }
    }

    /// Count, selection and the highlight spans, read right away: match
    /// snapshots are only valid until the terminal changes.
    fn read_search(&mut self, search: GhosttySearch, status: GhosttySearchStatus) {
        let mut total = 0usize;
        unsafe { ghostty_search_get(search, GHOSTTY_SEARCH_DATA_TOTAL_MATCHES, ptr_mut(&mut total)) };
        let mut index = 0usize;
        let has_index = unsafe { ghostty_search_get(search, GHOSTTY_SEARCH_DATA_SELECTED_INDEX, ptr_mut(&mut index)) } == GHOSTTY_SUCCESS;
        self.finder.progress = SearchProgress { total, selected: has_index.then_some(index), complete: status == GHOSTTY_SEARCH_STATUS_COMPLETE };

        let matches = viewport_matches(search);
        let mut chosen = sized!(GhosttySelection);
        let has_chosen = unsafe { ghostty_search_get(search, GHOSTTY_SEARCH_DATA_SELECTED_MATCH, ptr_mut(&mut chosen)) } == GHOSTTY_SUCCESS;
        let mut spans = Vec::new();
        for m in matches.unwrap_or_default() {
            let selected = has_chosen && {
                let mut same = false;
                unsafe { ghostty_terminal_selection_equal(self.term, &m, &chosen, &mut same) };
                same
            };
            let (Some(a), Some(b)) = (self.point_of(&m.start, GHOSTTY_POINT_TAG_VIEWPORT), self.point_of(&m.end, GHOSTTY_POINT_TAG_VIEWPORT)) else { continue };
            // Order the ends; the later one decides about a wide character.
            let ((first, _), (mut last, last_ref)) = if (a.y, a.x) <= (b.y, b.x) { ((a, &m.start), (b, &m.end)) } else { ((b, &m.end), (a, &m.start)) };
            if width_at(last_ref) == Width::Wide {
                last.x += 1;
            }
            if first.y >= u32::from(self.rows) {
                continue;
            }
            spans.extend(row_spans((first.x, first.y), (last.x, last.y), self.cols, self.rows, selected));
        }
        self.finder.spans = spans;
    }
}

/// The matches on the pages the viewport shows (capacity asked first).
fn viewport_matches(search: GhosttySearch) -> Option<Vec<GhosttySelection>> {
    let mut buffer = GhosttySelectionBuffer { ptr: std::ptr::null_mut(), cap: 0, len: 0 };
    match unsafe { ghostty_search_get(search, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, ptr_mut(&mut buffer)) } {
        GHOSTTY_SUCCESS => return Some(Vec::new()),
        GHOSTTY_OUT_OF_SPACE => {}
        _ => return None,
    }
    let mut matches = vec![sized!(GhosttySelection); buffer.len];
    buffer = GhosttySelectionBuffer { ptr: matches.as_mut_ptr(), cap: matches.len(), len: 0 };
    if unsafe { ghostty_search_get(search, GHOSTTY_SEARCH_DATA_VIEWPORT_MATCHES, ptr_mut(&mut buffer)) } != GHOSTTY_SUCCESS {
        return None;
    }
    matches.truncate(buffer.len);
    Some(matches)
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn a_match_splits_into_row_spans() {
        assert_eq!(row_spans((3, 0), (5, 0), 10, 4, false), vec![SearchSpan { row: 0, start: 3, end: 5, selected: false }]);
        let spans = row_spans((8, 1), (2, 3), 10, 3, true);
        assert_eq!(spans.iter().map(|s| (s.row, s.start, s.end)).collect::<Vec<_>>(), vec![(1, 8, 9), (2, 0, 9)], "rows past the viewport are cut");
        assert!(row_spans((12, 0), (13, 0), 10, 3, false).is_empty(), "past the last column");
    }
}
