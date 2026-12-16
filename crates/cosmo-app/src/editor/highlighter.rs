//! Cosmo's line colourer (`agents::highlight`) as a highlighter of GPUI
//! Component's code editor, so the editable editor keeps the viewer's
//! colours without a tree-sitter build. The language is the file's
//! extension (`rs`, `ts`…); unknown ones stay plain.

use crate::agents::highlight::{self, Kind, Lang};
use crate::theme::Pal;
use gpui_kit::component::input::{EditorState, FoldRange, HighlightStyleResolver, InputEdit, InputHighlighter, InputHighlighterFactory, Rope, RopeExt as _};
use gpui_kit::*;
use std::ops::Range;
use std::rc::Rc;

/// The colours of the six kinds, taken from the palette.
#[derive(Clone, Copy)]
pub struct Colors {
    keyword: Hsla,
    function: Hsla,
    ty: Hsla,
    string: Hsla,
    number: Hsla,
    comment: Hsla,
}

impl Colors {
    pub fn of(p: &Pal) -> Self {
        Self { keyword: p.t_violet, function: p.t_blue, ty: p.t_teal, string: p.t_green, number: p.t_orange, comment: p.fg3 }
    }

    fn style(&self, k: Kind) -> HighlightStyle {
        let (color, italic) = match k {
            Kind::Keyword => (self.keyword, false),
            Kind::Function => (self.function, false),
            Kind::Type => (self.ty, false),
            Kind::Str => (self.string, false),
            Kind::Number => (self.number, false),
            Kind::Comment => (self.comment, true),
        };
        HighlightStyle { color: Some(color), font_style: italic.then_some(FontStyle::Italic), ..Default::default() }
    }
}

/// Lines longer than this stay plain: a line is coloured again on every
/// edit of it, and a minified file is one line of megabytes.
const MAX_LINE: usize = 20_000;

/// One line's colours.
#[derive(Debug, PartialEq)]
struct Line {
    /// Where it starts in the text (bytes).
    start: usize,
    /// Its length in bytes, without the line break.
    len: usize,
    /// It starts inside a block comment.
    block: bool,
    /// Byte runs from `start`, in order.
    runs: Vec<(Range<usize>, Kind)>,
}

/// Colour one line from the state it starts in; also the state after it.
fn colour(text: &str, start: usize, lang: Option<Lang>, block: bool) -> (Line, bool) {
    let mut after = block;
    let runs = if text.len() > MAX_LINE { vec![] } else { highlight::line(text, lang, &mut after) };
    (Line { start, len: text.len(), block, runs }, after)
}

struct LineColours {
    name: SharedString,
    lang: Option<Lang>,
    colors: Colors,
    lines: Vec<Line>,
}

impl LineColours {
    /// Colour the whole text.
    fn rebuild(&mut self, text: &Rope) {
        self.lines.clear();
        if self.lang.is_none() {
            return;
        }
        let s = text.to_string();
        let (mut start, mut block) = (0, false);
        for line in s.split('\n') {
            let (l, after) = colour(line, start, self.lang, block);
            self.lines.push(l);
            start += line.len() + 1;
            block = after;
        }
    }

    /// Colour again only what an edit (bytes `start..old_end` of the old
    /// text became `start..new_end` of `text`) can change: its lines, then
    /// the lines below until one starts in the state it had (opening or
    /// closing a block comment changes every line under it). Typing in a
    /// large file stays cheap. `false` when the lines are out of step with
    /// the text: the caller colours it whole.
    fn edit(&mut self, start: usize, old_end: usize, new_end: usize, text: &Rope) -> bool {
        if self.lang.is_none() {
            return true;
        }
        let n = self.lines.len();
        if n == 0 || old_end < start {
            return false;
        }
        let line_of = |at: usize| self.lines.partition_point(|l| l.start <= at).saturating_sub(1);
        let (first, old_last) = (line_of(start), line_of(old_end));
        // The lines after the edit are the same lines, as many as before.
        let count = text.lines_len();
        let Some(new_last) = (old_last + count).checked_sub(n) else { return false };
        if new_last < first || new_last >= count {
            return false;
        }
        let mut block = self.lines[first].block;
        let mut fresh = Vec::with_capacity(new_last - first + 1);
        for row in first..=new_last {
            let (l, after) = colour(&text.slice_line(row).to_string(), text.line_start_offset(row), self.lang, block);
            fresh.push(l);
            block = after;
        }
        self.lines.splice(first..=old_last, fresh);
        let moved = new_end.wrapping_sub(old_end);
        for l in &mut self.lines[new_last + 1..] {
            l.start = l.start.wrapping_add(moved);
        }
        for row in new_last + 1..count {
            if self.lines[row].block == block {
                break;
            }
            let (l, after) = colour(&text.slice_line(row).to_string(), self.lines[row].start, self.lang, block);
            self.lines[row] = l;
            block = after;
        }
        self.lines.last().is_some_and(|l| l.start + l.len == text.len())
    }
}

/// The runs that cover `range`: coloured where a run is, default between.
pub fn cover(runs: &[(Range<usize>, HighlightStyle)], range: &Range<usize>) -> Vec<(Range<usize>, HighlightStyle)> {
    let mut out = Vec::new();
    let mut at = range.start;
    let first = runs.partition_point(|(r, _)| r.end <= range.start);
    for (r, style) in &runs[first..] {
        if r.start >= range.end {
            break;
        }
        let s = r.start.max(at);
        let e = r.end.min(range.end);
        if s >= e {
            continue;
        }
        if s > at {
            out.push((at..s, HighlightStyle::default()));
        }
        out.push((s..e, *style));
        at = e;
    }
    if at < range.end {
        out.push((at..range.end, HighlightStyle::default()));
    }
    out
}

impl InputHighlighter for LineColours {
    fn language(&self) -> SharedString {
        self.name.clone()
    }

    fn update(&mut self, edit: Option<InputEdit>, text: &Rope, _folding: bool, _window: &mut Window, _cx: &mut Context<EditorState>) {
        if !edit.is_some_and(|e| self.edit(e.start_byte, e.old_end_byte, e.new_end_byte, text)) {
            self.rebuild(text);
        }
    }

    fn update_batch(&mut self, edits: &[(InputEdit, Rope)], _folding: bool, _window: &mut Window, _cx: &mut Context<EditorState>) {
        // Each edit against the text right after it (several cursors).
        if !edits.iter().all(|(e, text)| self.edit(e.start_byte, e.old_end_byte, e.new_end_byte, text))
            && let Some((_, text)) = edits.last()
        {
            self.rebuild(text);
        }
    }

    fn styles(&self, range: &Range<usize>, _resolver: &dyn HighlightStyleResolver) -> Vec<(Range<usize>, HighlightStyle)> {
        // Asked every frame for the lines on screen: only the lines there.
        let first = self.lines.partition_point(|l| l.start + l.len <= range.start);
        let runs: Vec<(Range<usize>, HighlightStyle)> = self.lines[first..]
            .iter()
            .take_while(|l| l.start < range.end)
            .flat_map(|l| l.runs.iter().map(|(r, k)| (l.start + r.start..l.start + r.end, self.colors.style(*k))))
            .collect();
        cover(&runs, range)
    }

    fn fold_ranges(&self, _text: &Rope) -> Vec<FoldRange> {
        vec![]
    }
}

/// A factory for the editor: the language name is a file extension.
pub fn factory(colors: Colors) -> InputHighlighterFactory {
    Rc::new(move |name: &str| {
        let lang = highlight::lang_for(&format!("x.{name}"));
        Some(Box::new(LineColours { name: SharedString::from(name.to_string()), lang, colors, lines: vec![] }) as Box<dyn InputHighlighter>)
    })
}

/// The language name for a path (its extension, lower-case).
pub fn language_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_else(|| "text".into())
}

#[cfg(test)]
mod tests {
    use super::{Colors, LineColours, cover, language_of};
    use crate::agents::highlight;
    use gpui_kit::HighlightStyle;
    use gpui_kit::component::input::Rope;

    fn colours(text: &str) -> LineColours {
        let c = gpui_kit::red();
        let colors = Colors { keyword: c, function: c, ty: c, string: c, number: c, comment: c };
        let mut lc = LineColours { name: "rs".into(), lang: highlight::lang_for("x.rs"), colors, lines: vec![] };
        lc.rebuild(&Rope::from(text));
        lc
    }

    /// Edits coloured line by line end as the whole text coloured anew,
    /// also when they open or close a block comment above other lines.
    #[test]
    fn edits_colour_like_the_whole_text() {
        let mut text = "fn main() {\n    let x = 1; // one\n    /* not yet */\n    let s = \"two\";\n}\n".to_string();
        let mut lc = colours(&text);
        let edits: &[(std::ops::Range<usize>, &str)] = &[
            (15..15, "y"),       // type in a line
            (0..0, "/*\n"),      // open a comment over everything
            (0..3, ""),          // and close it again
            (12..30, ""),        // delete across lines
            (5..5, "a\nb\nc /*"), // paste lines that open a comment
            (5..10, "struct T;"), // replace over line breaks
        ];
        for (range, insert) in edits {
            let (start, old_end) = (range.start.min(text.len()), range.end.min(text.len()));
            text.replace_range(start..old_end, insert);
            assert!(lc.edit(start, old_end, start + insert.len(), &Rope::from(text.as_str())), "in step after {insert:?}");
            assert_eq!(lc.lines, colours(&text).lines, "after {insert:?} at {start}");
        }
        // Out of step (the text changed without an edit): refused.
        assert!(!lc.edit(0, 0, 1, &Rope::from("x")));
    }

    #[test]
    fn styles_are_the_runs_on_screen() {
        let text = "let a = 1;\nlet b = 2;\n";
        let lc = colours(text);
        let all: Vec<_> = lc.lines.iter().flat_map(|l| l.runs.iter().map(move |(r, _)| l.start + r.start..l.start + r.end)).collect();
        let second = 11..text.len();
        struct NoStyles;
        impl super::HighlightStyleResolver for NoStyles {
            fn style(&self, _: &str) -> Option<HighlightStyle> {
                None
            }
        }
        let styled: Vec<_> = super::InputHighlighter::styles(&lc, &second, &NoStyles).into_iter().filter(|(_, s)| s.color.is_some()).map(|(r, _)| r).collect();
        assert_eq!(styled, all.into_iter().filter(|r| r.start >= 11).collect::<Vec<_>>());
    }

    #[test]
    fn runs_cover_the_range_without_gaps() {
        let red = HighlightStyle { color: Some(gpui_kit::red()), ..Default::default() };
        let runs = vec![(2..4, red), (6..9, red)];
        let c = cover(&runs, &(0..10));
        let ranges: Vec<_> = c.iter().map(|(r, _)| r.clone()).collect();
        assert_eq!(ranges, vec![0..2, 2..4, 4..6, 6..9, 9..10]);
        let c = cover(&runs, &(3..7));
        let ranges: Vec<_> = c.iter().map(|(r, _)| r.clone()).collect();
        assert_eq!(ranges, vec![3..4, 4..6, 6..7]);
    }

    #[test]
    fn language_is_the_extension() {
        assert_eq!(language_of("src/main.RS"), "rs");
        assert_eq!(language_of("Makefile"), "text");
    }

    /// Colouring a large file whole (on open) against one keystroke in it
    /// (`cargo test -p cosmo-app highlight_cost -- --ignored --nocapture`).
    #[test]
    #[ignore]
    fn highlight_cost() {
        let mut src = include_str!("../app.rs").repeat(4);
        let t = std::time::Instant::now();
        let mut lc = colours(&src);
        println!("{} lines: whole file {:.1} ms", lc.lines.len(), t.elapsed().as_secs_f64() * 1000.0);
        let at = src.len() / 2;
        let at = (at..).find(|i| src.is_char_boundary(*i)).unwrap_or(at);
        src.insert(at, 'x');
        let rope = Rope::from(src.as_str());
        let t = std::time::Instant::now();
        assert!(lc.edit(at, at, at + 1, &rope));
        println!("one keystroke: {:.3} ms", t.elapsed().as_secs_f64() * 1000.0);
    }
}
