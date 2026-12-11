//! Cosmo's line colourer (`agents::highlight`) as a highlighter of GPUI
//! Component's code editor, so the editable editor keeps the viewer's
//! colours without a tree-sitter build. The language is the file's
//! extension (`rs`, `ts`…); unknown ones stay plain.

use crate::agents::highlight::{self, Kind, Lang};
use crate::theme::Pal;
use gpui_kit::component::input::{EditorState, FoldRange, HighlightStyleResolver, InputEdit, InputHighlighter, InputHighlighterFactory, Rope};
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

struct LineColours {
    name: SharedString,
    lang: Option<Lang>,
    colors: Colors,
    /// Absolute byte runs, in order.
    runs: Vec<(Range<usize>, Kind)>,
}

impl LineColours {
    fn rebuild(&mut self, text: &Rope) {
        self.runs.clear();
        if self.lang.is_none() {
            return;
        }
        let s = text.to_string();
        let mut offset = 0;
        let mut in_block = false;
        for line in s.split('\n') {
            for (r, k) in highlight::line(line, self.lang, &mut in_block) {
                self.runs.push((offset + r.start..offset + r.end, k));
            }
            offset += line.len() + 1;
        }
    }
}

/// The runs (in order, not overlapping) that touch `range`.
fn in_range<'a, T>(runs: &'a [(Range<usize>, T)], range: &Range<usize>) -> &'a [(Range<usize>, T)] {
    let first = runs.partition_point(|(r, _)| r.end <= range.start);
    let end = first + runs[first..].partition_point(|(r, _)| r.start < range.end);
    &runs[first..end]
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

    fn update(&mut self, _edit: Option<InputEdit>, text: &Rope, _folding: bool, _window: &mut Window, _cx: &mut Context<EditorState>) {
        self.rebuild(text);
    }

    fn update_batch(&mut self, edits: &[(InputEdit, Rope)], _folding: bool, _window: &mut Window, _cx: &mut Context<EditorState>) {
        if let Some((_, text)) = edits.last() {
            self.rebuild(text);
        }
    }

    fn styles(&self, range: &Range<usize>, _resolver: &dyn HighlightStyleResolver) -> Vec<(Range<usize>, HighlightStyle)> {
        // Asked every frame for the lines on screen: only the runs there
        // (the runs are in order and do not overlap).
        let runs: Vec<(Range<usize>, HighlightStyle)> = in_range(&self.runs, range).iter().map(|(r, k)| (r.clone(), self.colors.style(*k))).collect();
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
        Some(Box::new(LineColours { name: SharedString::from(name.to_string()), lang, colors, runs: vec![] }) as Box<dyn InputHighlighter>)
    })
}

/// The language name for a path (its extension, lower-case).
pub fn language_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_else(|| "text".into())
}

#[cfg(test)]
mod tests {
    use super::{cover, in_range, language_of};
    use gpui_kit::HighlightStyle;

    #[test]
    fn only_the_runs_in_range_are_taken() {
        let runs = vec![(0..2, 'a'), (4..6, 'b'), (8..10, 'c'), (12..14, 'd')];
        let ks = |r: std::ops::Range<usize>| in_range(&runs, &r).iter().map(|(_, k)| *k).collect::<String>();
        assert_eq!(ks(5..9), "bc");
        assert_eq!(ks(2..4), "");
        assert_eq!(ks(0..100), "abcd");
        assert_eq!(ks(13..14), "d");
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
}

#[cfg(test)]
mod bench {
    /// Time of colouring a large file whole (done on every edit) and of
    /// one frame's style query (`cargo test -p cosmo-app highlight_cost -- --ignored --nocapture`).
    #[test]
    #[ignore]
    fn highlight_cost() {
        use crate::agents::highlight;
        let src = include_str!("../app.rs").repeat(4);
        let lang = highlight::lang_for("x.rs");
        let t = std::time::Instant::now();
        let mut runs = vec![];
        let (mut offset, mut in_block) = (0, false);
        for line in src.split('\n') {
            for (r, k) in highlight::line(line, lang, &mut in_block) {
                runs.push((offset + r.start..offset + r.end, k));
            }
            offset += line.len() + 1;
        }
        println!("{} lines, {} runs: whole file {:.1} ms", src.lines().count(), runs.len(), t.elapsed().as_secs_f64() * 1000.0);
        let range = src.len() / 2..src.len() / 2 + 4000;
        let t = std::time::Instant::now();
        for _ in 0..100 {
            std::hint::black_box(super::in_range(&runs, &range).len());
        }
        println!("visible runs: {:.4} ms per query", t.elapsed().as_secs_f64() * 10.0);
        let t = std::time::Instant::now();
        for _ in 0..100 {
            std::hint::black_box(runs.iter().map(|(r, k)| (r.clone(), *k)).collect::<Vec<_>>().len());
        }
        println!("all runs (before): {:.4} ms per query", t.elapsed().as_secs_f64() * 10.0);
    }
}
