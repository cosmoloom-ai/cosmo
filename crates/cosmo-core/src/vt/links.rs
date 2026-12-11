//! Links under the pointer: hyperlinks a program marked (OSC 8), and URLs
//! or paths a finder sees in the text. A link may run over rows the
//! terminal soft-wrapped, including rows scrolled into the history.

use super::Vt;
use super::grid::{Width, soft_wraps, text_at, width_at};
use ghostty_sys::*;
use std::ops::Range;

/// Where a link shows: (viewport row, first column, last column) per row.
pub type Spans = Vec<(u16, u16, u16)>;

/// A link found in the terminal: what it says, and where it shows.
#[derive(Clone, Debug, PartialEq)]
pub struct LinkHit {
    pub target: String,
    pub spans: Spans,
    /// The program marked it (OSC 8): a link whatever its text says.
    pub marked: bool,
}

/// Rows a wrapped line is followed for in each direction; a "link" longer
/// than that is not one worth finding.
const WRAP_REACH: u32 = 32;

/// One character of a logical line: where it shows (screen row, column,
/// columns it covers), where it starts in the line's text, and the OSC 8
/// target it carries.
#[derive(Clone, Debug)]
struct Glyph {
    row: u32,
    col: u16,
    cols: u16,
    byte: usize,
    uri: Option<String>,
}

impl Glyph {
    fn covers(&self, row: u32, col: u16) -> bool {
        self.row == row && (self.col..self.col + self.cols).contains(&col)
    }
}

/// A logical line: rows the terminal wrapped, as one text, and each
/// character's place on screen.
#[derive(Default)]
struct LineMap {
    text: String,
    glyphs: Vec<Glyph>,
}

/// The OSC 8 target of the cell at `r`, if it has one.
fn hyperlink_at(r: &GhosttyGridRef) -> Option<String> {
    let mut need = 0usize;
    // An empty buffer: no link answers success with nothing, a link asks for room.
    if unsafe { ghostty_grid_ref_hyperlink_uri(r, std::ptr::null_mut(), 0, &mut need) } != GHOSTTY_OUT_OF_SPACE || need == 0 {
        return None;
    }
    let mut uri = vec![0u8; need];
    let mut len = 0usize;
    (unsafe { ghostty_grid_ref_hyperlink_uri(r, uri.as_mut_ptr(), uri.len(), &mut len) } == GHOSTTY_SUCCESS && len > 0).then(|| String::from_utf8_lossy(&uri[..len]).into_owned())
}

/// The glyphs around `at` that satisfy `same`, as an index range.
fn cluster(glyphs: &[Glyph], at: usize, same: impl Fn(&Glyph) -> bool) -> Range<usize> {
    let start = glyphs[..at].iter().rposition(|g| !same(g)).map_or(0, |i| i + 1);
    let end = glyphs[at..].iter().position(|g| !same(g)).map_or(glyphs.len(), |i| at + i);
    start..end
}

/// Viewport spans of `glyphs`, one per row (glyphs off screen dropped).
fn spans_of<'a>(glyphs: impl IntoIterator<Item = &'a Glyph>, top: u32, rows: u16) -> Spans {
    let mut spans = Spans::new();
    for g in glyphs {
        let Some(y) = g.row.checked_sub(top).filter(|y| *y < u32::from(rows)) else { continue };
        let (y, last) = (y as u16, g.col + g.cols - 1);
        match spans.last_mut() {
            Some(span) if span.0 == y => span.2 = last,
            _ => spans.push((y, g.col, last)),
        }
    }
    spans
}

impl Vt {
    /// The link at a viewport cell: one the program marked (OSC 8), else
    /// what `find(text, byte)` sees around that character of the line (a
    /// URL, a path), following soft wraps.
    pub fn link_at(&self, col: u16, row: u16, mut find: impl FnMut(&str, usize) -> Option<Range<usize>>) -> Option<LinkHit> {
        if col >= self.cols || row >= self.rows {
            return None;
        }
        let top = self.viewport_top()?;
        let hovered = top + u32::from(row);
        let line = self.logical_line(hovered);
        let at = line.glyphs.iter().position(|g| g.covers(hovered, col))?;
        if let Some(uri) = line.glyphs[at].uri.clone() {
            let range = cluster(&line.glyphs, at, |g| g.uri.as_deref() == Some(uri.as_str()));
            let spans = spans_of(&line.glyphs[range], top, self.rows);
            return Some(LinkHit { target: uri, spans, marked: true });
        }
        let range = find(&line.text, line.glyphs[at].byte)?;
        let inside = line.glyphs.iter().filter(|g| range.contains(&g.byte));
        Some(LinkHit { target: line.text[range.clone()].to_owned(), spans: spans_of(inside, top, self.rows), marked: false })
    }

    /// Whether screen row `y` exists and soft-wraps onto the next.
    fn row_continues(&self, y: u32) -> bool {
        self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, 0, y).is_some_and(|r| soft_wraps(&r))
    }

    /// The logical line through screen row `y`.
    fn logical_line(&self, y: u32) -> LineMap {
        let first = (y.saturating_sub(WRAP_REACH)..y).rev().take_while(|r| self.row_continues(*r)).last().unwrap_or(y);
        let mut last = y;
        while last - y < WRAP_REACH && self.row_continues(last) && self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, 0, last + 1).is_some() {
            last += 1;
        }
        let mut line = LineMap::default();
        for screen_row in first..=last {
            if !self.append_row(&mut line, screen_row) {
                break;
            }
        }
        line
    }

    /// Add screen row `y`'s characters to `line`; false past the end.
    fn append_row(&self, line: &mut LineMap, y: u32) -> bool {
        if self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, 0, y).is_none() {
            return false;
        }
        for col in 0..self.cols {
            let Some(r) = self.grid_ref(GHOSTTY_POINT_TAG_SCREEN, col, y) else { break };
            let width = width_at(&r);
            if width == Width::Spacer {
                continue;
            }
            let byte = line.text.len();
            match text_at(&r) {
                t if t.is_empty() => line.text.push(' '),
                t => line.text.push_str(&t),
            }
            line.glyphs.push(Glyph { row: y, col, cols: width.columns(), byte, uri: hyperlink_at(&r) });
        }
        true
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    fn g(row: u32, col: u16, byte: usize, uri: Option<&str>) -> Glyph {
        Glyph { row, col, cols: 1, byte, uri: uri.map(str::to_owned) }
    }

    #[test]
    fn clusters_and_spans() {
        let glyphs = vec![g(5, 0, 0, None), g(5, 1, 1, Some("u")), g(5, 2, 2, Some("u")), g(6, 0, 3, Some("u")), g(6, 1, 4, None)];
        assert_eq!(cluster(&glyphs, 2, |x| x.uri.is_some()), 1..4);
        assert_eq!(spans_of(&glyphs[1..4], 5, 3), vec![(0, 1, 2), (1, 0, 0)]);
        assert_eq!(spans_of(&glyphs[1..4], 6, 3), vec![(0, 0, 0)], "rows above the viewport are left out");
    }
}
