//! The parts of an agent's screen a rule can look at.
//!
//! The screen is the terminal's active lines joined with `\n`. Every place
//! is a slice of that text (or the window title / progress report), so a
//! rule's regular expressions see real line breaks.

use super::Screen;

/// Where a test looks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Place {
    /// The whole screen.
    Screen,
    /// The window title (OSC 0 / 2).
    Title,
    /// The last progress report (OSC 9;4), empty when there is none.
    Progress,
    /// From the n-th non-empty line counted from the bottom to the end.
    Tail(u16),
    /// The last n lines, blank ones included.
    Rows(u16),
    /// From the top to the n-th non-empty line.
    Head(u16),
    /// Below the last horizontal rule (all of the screen without one).
    Footer,
    /// Inside the prompt box: between the second-to-last rule and the rule
    /// after it.
    Box,
    /// Everything above the prompt box (all of the screen without one).
    AboveBox,
    /// The last non-empty line above the prompt box.
    LastAboveBox,
    /// Below the last composer line (`›`); all of the screen without one.
    AfterPrompt,
    /// Above the last composer line (`›`); all of the screen without one.
    BeforePrompt,
}

/// The largest line count a place may name.
pub const MAX_LINES: u16 = 10_000;

impl Place {
    /// `screen`, `title`, `tail(12)`, …
    pub fn parse(word: &str, count: Option<u16>) -> Result<Place, String> {
        let needs = |p: fn(u16) -> Place| match count {
            Some(n) if (1..=MAX_LINES).contains(&n) => Ok(p(n)),
            Some(n) => Err(format!("{word}({n}): the count must be 1 to {MAX_LINES}")),
            None => Err(format!("{word} needs a line count, as in {word}(5)")),
        };
        let plain = |p: Place| if count.is_some() { Err(format!("{word} takes no line count")) } else { Ok(p) };
        match word {
            "screen" => plain(Place::Screen),
            "title" => plain(Place::Title),
            "progress" => plain(Place::Progress),
            "footer" => plain(Place::Footer),
            "box" => plain(Place::Box),
            "above_box" => plain(Place::AboveBox),
            "last_above_box" => plain(Place::LastAboveBox),
            "after_prompt" => plain(Place::AfterPrompt),
            "before_prompt" => plain(Place::BeforePrompt),
            "tail" => needs(Place::Tail),
            "rows" => needs(Place::Rows),
            "head" => needs(Place::Head),
            other => Err(format!("unknown place `{other}`")),
        }
    }

    /// The place as rules spell it.
    pub fn name(self) -> String {
        match self {
            Place::Screen => "screen".into(),
            Place::Title => "title".into(),
            Place::Progress => "progress".into(),
            Place::Tail(n) => format!("tail({n})"),
            Place::Rows(n) => format!("rows({n})"),
            Place::Head(n) => format!("head({n})"),
            Place::Footer => "footer".into(),
            Place::Box => "box".into(),
            Place::AboveBox => "above_box".into(),
            Place::LastAboveBox => "last_above_box".into(),
            Place::AfterPrompt => "after_prompt".into(),
            Place::BeforePrompt => "before_prompt".into(),
        }
    }

    /// The text this place covers.
    pub fn cut<'a>(self, s: &Screen<'a>) -> &'a str {
        let text = s.text;
        match self {
            Place::Screen => text,
            Place::Title => s.title,
            Place::Progress => s.progress,
            Place::Tail(n) => Lines::of(text).tail(n as usize),
            Place::Rows(n) => Lines::of(text).rows(n as usize),
            Place::Head(n) => Lines::of(text).head(n as usize),
            Place::Footer => Lines::of(text).footer(),
            Place::Box => Lines::of(text).boxed().unwrap_or(""),
            Place::AboveBox => Lines::of(text).above_box(),
            Place::LastAboveBox => Lines::of(Lines::of(text).above_box()).last_filled(),
            Place::AfterPrompt => Lines::of(text).around_prompt(true),
            Place::BeforePrompt => Lines::of(text).around_prompt(false),
        }
    }
}

/// A text and where each of its lines starts and ends (byte offsets; the end
/// excludes the `\n`).
struct Lines<'a> {
    text: &'a str,
    spans: Vec<(usize, usize)>,
}

impl<'a> Lines<'a> {
    fn of(text: &'a str) -> Lines<'a> {
        let mut spans = Vec::new();
        let mut start = 0;
        for (i, b) in text.bytes().enumerate() {
            if b == b'\n' {
                spans.push((start, i));
                start = i + 1;
            }
        }
        if start < text.len() {
            spans.push((start, text.len()));
        }
        Lines { text, spans }
    }

    fn line(&self, i: usize) -> &'a str {
        let (a, b) = self.spans[i];
        &self.text[a..b]
    }

    fn filled(&self, i: usize) -> bool {
        !self.line(i).trim().is_empty()
    }

    /// Text from line `i` to the end.
    fn starting_at(&self, i: usize) -> &'a str {
        self.spans.get(i).map_or("", |(a, _)| &self.text[*a..])
    }

    /// Text before line `i`.
    fn before_line(&self, i: usize) -> &'a str {
        self.spans.get(i).map_or(self.text, |(a, _)| &self.text[..*a])
    }

    /// Text after line `i` (its line break included in neither part).
    fn after_line(&self, i: usize) -> &'a str {
        let end = self.spans[i].1;
        self.text.get(end + 1..).unwrap_or("")
    }

    fn tail(&self, n: usize) -> &'a str {
        let filled: Vec<usize> = (0..self.spans.len()).rev().filter(|&i| self.filled(i)).take(n).collect();
        filled.last().map_or("", |&i| self.starting_at(i))
    }

    fn rows(&self, n: usize) -> &'a str {
        self.starting_at(self.spans.len().saturating_sub(n))
    }

    fn head(&self, n: usize) -> &'a str {
        let Some(last) = (0..self.spans.len()).filter(|&i| self.filled(i)).take(n).last() else { return "" };
        let end = self.spans[last].1;
        // Keep that line's own line break.
        let end = if self.text.as_bytes().get(end) == Some(&b'\n') { end + 1 } else { end };
        &self.text[..end]
    }

    fn last_filled(&self) -> &'a str {
        (0..self.spans.len()).rev().find(|&i| self.filled(i)).map_or("", |i| self.line(i))
    }

    /// Indexes of the horizontal rules (a line of box-drawing `─`).
    fn rules(&self) -> Vec<usize> {
        (0..self.spans.len()).filter(|&i| is_rule(self.line(i))).collect()
    }

    fn footer(&self) -> &'a str {
        match self.rules().last() {
            Some(&i) => self.after_line(i),
            None => self.text,
        }
    }

    /// The prompt box's top rule: the second rule from the bottom.
    fn box_top(&self) -> Option<usize> {
        let rules = self.rules();
        rules.len().checked_sub(2).map(|k| rules[k])
    }

    fn boxed(&self) -> Option<&'a str> {
        let top = self.box_top()?;
        let bottom = (top + 1..self.spans.len()).find(|&i| is_rule(self.line(i)));
        let start = self.spans.get(top + 1).map_or(self.text.len(), |s| s.0);
        let end = bottom.map_or(self.text.len(), |i| self.spans[i].0);
        Some(&self.text[start..end.max(start)])
    }

    fn above_box(&self) -> &'a str {
        match self.box_top() {
            Some(top) => self.before_line(top),
            None => self.text,
        }
    }

    fn around_prompt(&self, after: bool) -> &'a str {
        let prompt = (0..self.spans.len()).rev().find(|&i| {
            let l = self.line(i);
            l == "›" || l.starts_with("› ")
        });
        match (prompt, after) {
            (Some(i), true) => self.after_line(i),
            (Some(i), false) => self.before_line(i),
            (None, _) => self.text,
        }
    }
}

/// A horizontal rule: a line made of `─` (ignoring blanks around it), or one
/// that starts with at least three of them (a rule with a label in it).
pub fn is_rule(line: &str) -> bool {
    let t = line.trim();
    let run = t.chars().take_while(|&c| c == '─').count();
    run > 0 && (run >= 3 || t.chars().all(|c| c == '─'))
}
