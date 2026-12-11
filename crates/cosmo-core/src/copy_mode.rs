//! Keyboard copy mode: a cursor moved over the screen and its history with
//! vi's motion keys, a selection that follows it, and a copy. The motions
//! work on a plain grid of characters, so they are tested without a
//! terminal; the view reads rows from the emulator (`Vt::screen_row`).
//!
//! Motions (as vi defines them): h/j/k/l and the arrows; w/b/e over words
//! (letters, digits and `_`, or runs of other punctuation) and W/B/E over
//! anything between blanks, across rows; 0, ^ and $; g and G; { and }
//! (blank rows); PageUp/PageDown, Ctrl+B / Ctrl+F (a page) and Ctrl+U /
//! Ctrl+D (half a page).

use std::collections::HashMap;

/// A cell: (column, row), rows counted from the top of the history.
pub type Pos = (u16, u32);

/// What a character is to the word motions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Blank,
    Word,
    Punct,
}

/// The grid the motions read: its size, and each row's characters (one
/// per column; a blank or a wide character's second half is a space),
/// read on demand and kept.
pub struct Text<F: FnMut(u32) -> Option<Vec<char>>> {
    rows: u32,
    cols: u16,
    read: F,
    seen: HashMap<u32, Vec<char>>,
}

impl<F: FnMut(u32) -> Option<Vec<char>>> Text<F> {
    pub fn new(rows: u32, cols: u16, read: F) -> Self {
        Text { rows: rows.max(1), cols: cols.max(1), read, seen: HashMap::new() }
    }

    fn char_at(&mut self, (x, y): Pos) -> char {
        let read = &mut self.read;
        let row = self.seen.entry(y).or_insert_with(|| read(y).unwrap_or_default());
        row.get(usize::from(x)).copied().unwrap_or(' ')
    }

    /// Blanks, word characters and punctuation; with `big` every character
    /// that isn't blank is a word character.
    fn kind(&mut self, p: Pos, big: bool) -> Kind {
        match self.char_at(p) {
            c if c.is_whitespace() || c == '\0' => Kind::Blank,
            c if big || c.is_alphanumeric() || c == '_' => Kind::Word,
            _ => Kind::Punct,
        }
    }

    /// One cell on in reading order (`ahead`) or back, wrapping between
    /// rows; `None` past either end of the grid.
    fn step(&self, (x, y): Pos, ahead: bool) -> Option<Pos> {
        let last_col = self.cols - 1;
        match (ahead, x) {
            (true, x) if x < last_col => Some((x + 1, y)),
            (true, _) => (y + 1 < self.rows).then_some((0, y + 1)),
            (false, 0) => y.checked_sub(1).map(|up| (last_col, up)),
            (false, x) => Some((x - 1, y)),
        }
    }

    /// The far end, that way, of the run of same-kind cells `p` is in,
    /// within its row (a row's end ends every run).
    fn run_edge(&mut self, p: Pos, ahead: bool, big: bool) -> Pos {
        let kind = self.kind(p, big);
        let mut edge = p;
        while let Some(n) = self.step(edge, ahead).filter(|n| n.1 == edge.1) {
            if self.kind(n, big) != kind {
                break;
            }
            edge = n;
        }
        edge
    }

    /// From `p`, the first cell that way that isn't blank (`p` itself if
    /// it isn't); the grid's end when only blanks follow.
    fn skip_blanks(&mut self, mut p: Pos, ahead: bool, big: bool) -> Pos {
        while self.kind(p, big) == Kind::Blank {
            match self.step(p, ahead) {
                Some(n) => p = n,
                None => break,
            }
        }
        p
    }

    /// The start of the next word (`w`, `W`): past the end of this run,
    /// then past any blanks.
    pub fn word_forward(&mut self, from: Pos, big: bool) -> Pos {
        let end = self.run_edge(from, true, big);
        match self.step(end, true) {
            Some(after) => self.skip_blanks(after, true, big),
            None => end,
        }
    }

    /// The start of this word, or of the one before (`b`, `B`).
    pub fn word_back(&mut self, from: Pos, big: bool) -> Pos {
        let Some(before) = self.step(from, false) else { return from };
        let word = self.skip_blanks(before, false, big);
        self.run_edge(word, false, big)
    }

    /// The end of this word, or of the next one (`e`, `E`).
    pub fn word_end(&mut self, from: Pos, big: bool) -> Pos {
        let Some(after) = self.step(from, true) else { return from };
        let word = self.skip_blanks(after, true, big);
        self.run_edge(word, true, big)
    }

    fn row_text(&mut self, y: u32) -> Vec<char> {
        (0..self.cols).map(|x| self.char_at((x, y))).collect()
    }

    /// The row's last character that isn't blank (`$`).
    pub fn line_end(&mut self, y: u32) -> u16 {
        self.row_text(y).iter().rposition(|c| !c.is_whitespace()).map_or(0, |x| x as u16)
    }

    /// The row's first character that isn't blank (`^`).
    pub fn line_start(&mut self, y: u32) -> u16 {
        self.row_text(y).iter().position(|c| !c.is_whitespace()).map_or(0, |x| x as u16)
    }

    fn blank_row(&mut self, y: u32) -> bool {
        self.row_text(y).iter().all(|c| c.is_whitespace())
    }

    /// The next (`forward`) or previous blank row past the text after `y`
    /// (`}`, `{`); the grid's edge row when there is none.
    pub fn paragraph(&mut self, y: u32, forward: bool) -> u32 {
        let rows: Vec<u32> = if forward { (y..self.rows).collect() } else { (0..=y).rev().collect() };
        // Blank rows at the start belong to no paragraph: skip them first.
        let text_from = rows.iter().position(|r| !self.blank_row(*r));
        let Some(text_from) = text_from else { return *rows.last().unwrap_or(&y) };
        rows[text_from..].iter().copied().find(|r| self.blank_row(*r)).unwrap_or(*rows.last().unwrap_or(&y))
    }

    /// The first cell of the last row (`G`).
    pub fn bottom(&self) -> Pos {
        (0, self.rows - 1)
    }
}

/// Move `by` rows (negative: up), staying inside `total_rows`.
pub fn move_rows(p: Pos, by: i64, total_rows: u32) -> Pos {
    let last = i64::from(total_rows.saturating_sub(1));
    (p.0, (i64::from(p.1) + by).clamp(0, last) as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(lines: &[&str], cols: u16) -> Text<impl FnMut(u32) -> Option<Vec<char>>> {
        let rows: Vec<Vec<char>> = lines.iter().map(|l| format!("{l:<width$}", width = cols as usize).chars().collect()).collect();
        let n = rows.len() as u32;
        Text::new(n, cols, move |y| rows.get(y as usize).cloned())
    }

    #[test]
    fn word_motions_follow_vi() {
        let mut t = text(&["foo.bar baz", "  qux-1 end"], 12);
        assert_eq!(t.word_forward((0, 0), false), (3, 0), "foo → .");
        assert_eq!(t.word_forward((3, 0), false), (4, 0), ". → bar");
        assert_eq!(t.word_forward((0, 0), true), (8, 0), "big word: foo.bar → baz");
        assert_eq!(t.word_forward((8, 0), false), (2, 1), "across the row");
        assert_eq!(t.word_forward((11, 0), false), (2, 1), "from a blank");
        assert_eq!(t.word_back((2, 1), false), (8, 0));
        assert_eq!(t.word_back((6, 0), false), (4, 0), "back to bar's start");
        assert_eq!(t.word_back((8, 0), true), (0, 0));
        assert_eq!(t.word_back((0, 0), false), (0, 0), "nothing before the start");
        assert_eq!(t.word_end((0, 0), false), (2, 0));
        assert_eq!(t.word_end((2, 0), true), (6, 0));
        assert_eq!(t.word_end((8, 0), false), (10, 0));
        assert_eq!(t.word_end((10, 0), false), (4, 1));
    }

    #[test]
    fn lines_paragraphs_and_edges() {
        let mut t = text(&["  one two  ", "", "three", "four", "", "five"], 11);
        assert_eq!((t.line_start(0), t.line_end(0)), (2, 8));
        assert_eq!(t.line_end(1), 0);
        assert_eq!(t.paragraph(0, true), 1);
        assert_eq!(t.paragraph(1, true), 4);
        assert_eq!(t.paragraph(5, false), 4);
        assert_eq!(t.paragraph(3, false), 1);
        assert_eq!(t.paragraph(5, true), 5, "the last row stays");
        assert_eq!(t.paragraph(1, false), 0, "only blanks and text above: the top");
        assert_eq!(t.bottom(), (0, 5));
        assert_eq!(move_rows((3, 1), -5, 6), (3, 0));
        assert_eq!(move_rows((3, 1), 50, 6), (3, 5));
        // At the very end nothing moves past it.
        assert_eq!(t.word_forward((0, 5), false), (10, 5));
        assert_eq!(t.word_end((10, 5), false), (10, 5));
    }
}
