//! The little language of a rule's `when`.
//!
//! ```text
//! when  := any
//! any   := all ("or" all)*
//! all   := unary ("and" unary)*
//! unary := "not" unary | "(" any ")" | test
//! test  := [place] "has" STRING     -- the place contains the text, any case
//!        | [place] "~" REGEX        -- the regex matches the place
//!        | [place] "line" REGEX     -- the regex matches one of its lines
//! place := screen | title | progress | footer | box | above_box
//!        | last_above_box | after_prompt | before_prompt
//!        | tail(N) | rows(N) | head(N)
//! ```
//!
//! STRING is `"…"` (`\"` and `\\` are escapes; other backslashes stay).
//! REGEX is `/…/` (`\/` is a slash; everything else goes to the regex
//! engine as written). A test without a place looks at the rule's `in`.

use super::places::Place;
use super::Screen;
use regex::Regex;

/// Longest text or pattern in a test.
pub const MAX_LITERAL: usize = 512;
/// Most nodes in one `when`.
pub const MAX_NODES: usize = 256;
/// Deepest nesting of `not` / parentheses.
const MAX_DEPTH: usize = 16;

#[derive(Debug)]
pub enum Node {
    Has { place: Place, lower: String },
    Re { place: Place, re: Regex },
    Line { place: Place, re: Regex },
    Not(Box<Node>),
    All(Vec<Node>),
    Any(Vec<Node>),
}

impl Node {
    /// Whether a match needs something to be present (a rule made only of
    /// `not …` would match an empty screen).
    pub fn positive(&self) -> bool {
        match self {
            Node::Has { .. } | Node::Re { .. } | Node::Line { .. } => true,
            Node::Not(_) => false,
            Node::All(xs) => xs.iter().any(Node::positive),
            Node::Any(xs) => xs.iter().all(Node::positive),
        }
    }

    /// Every place the expression reads, in first-use order.
    pub fn places(&self, out: &mut Vec<Place>) {
        match self {
            Node::Has { place, .. } | Node::Re { place, .. } | Node::Line { place, .. } => {
                if !out.contains(place) {
                    out.push(*place);
                }
            }
            Node::Not(x) => x.places(out),
            Node::All(xs) | Node::Any(xs) => xs.iter().for_each(|x| x.places(out)),
        }
    }

    pub fn eval(&self, v: &mut View<'_>) -> bool {
        match self {
            Node::Has { place, lower } => v.lower(*place).contains(lower.as_str()),
            Node::Re { place, re } => re.is_match(v.text(*place)),
            Node::Line { place, re } => v.text(*place).split('\n').any(|l| re.is_match(l.strip_suffix('\r').unwrap_or(l))),
            Node::Not(x) => !x.eval(v),
            Node::All(xs) => xs.iter().all(|x| x.eval(v)),
            Node::Any(xs) => xs.iter().any(|x| x.eval(v)),
        }
    }
}

/// A screen and the places cut from it so far (each is cut once per read).
pub struct View<'a> {
    screen: Screen<'a>,
    cut: Vec<(Place, &'a str)>,
    lowered: Vec<(Place, String)>,
}

impl<'a> View<'a> {
    pub fn new(screen: Screen<'a>) -> View<'a> {
        View { screen, cut: Vec::new(), lowered: Vec::new() }
    }

    pub fn text(&mut self, p: Place) -> &'a str {
        if let Some((_, t)) = self.cut.iter().find(|(q, _)| *q == p) {
            return t;
        }
        let t = p.cut(&self.screen);
        self.cut.push((p, t));
        t
    }

    fn lower(&mut self, p: Place) -> &str {
        if let Some(i) = self.lowered.iter().position(|(q, _)| *q == p) {
            return &self.lowered[i].1;
        }
        let low = self.text(p).to_lowercase();
        self.lowered.push((p, low));
        &self.lowered.last().expect("just pushed").1
    }
}

// ---- reading the text ----------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Word(String),
    Count(u16),
    Open,
    Close,
    Tilde,
    Str(String),
    Re(String),
}

fn tokens(src: &str) -> Result<Vec<Tok>, String> {
    let mut out = Vec::new();
    let mut it = src.chars().peekable();
    while let Some(&c) = it.peek() {
        match c {
            c if c.is_whitespace() => {
                it.next();
            }
            '(' => {
                it.next();
                // `tail(12)`: a count right after a place name.
                let mut digits = String::new();
                while let Some(d) = it.peek().filter(|d| d.is_ascii_digit()) {
                    digits.push(*d);
                    it.next();
                }
                if digits.is_empty() {
                    out.push(Tok::Open);
                } else {
                    if it.next() != Some(')') {
                        return Err(format!("expected `)` after `({digits}`"));
                    }
                    out.push(Tok::Count(digits.parse().map_err(|_| format!("line count {digits} is too large"))?));
                }
            }
            ')' => {
                it.next();
                out.push(Tok::Close);
            }
            '~' => {
                it.next();
                out.push(Tok::Tilde);
            }
            '"' | '/' => {
                it.next();
                let mut lit = String::new();
                let mut closed = false;
                while let Some(ch) = it.next() {
                    if ch == c {
                        closed = true;
                        break;
                    }
                    if ch == '\\' {
                        match it.peek() {
                            Some(&n) if n == c || (c == '"' && n == '\\') => {
                                lit.push(n);
                                it.next();
                                continue;
                            }
                            _ => {}
                        }
                    }
                    lit.push(ch);
                }
                if !closed {
                    return Err(format!("unclosed {}", if c == '"' { "text" } else { "pattern" }));
                }
                if lit.chars().count() > MAX_LITERAL {
                    return Err(format!("a text or pattern is longer than {MAX_LITERAL} characters"));
                }
                out.push(if c == '"' { Tok::Str(lit) } else { Tok::Re(lit) });
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                let mut w = String::new();
                while let Some(ch) = it.peek().filter(|ch| ch.is_ascii_alphanumeric() || **ch == '_') {
                    w.push(*ch);
                    it.next();
                }
                out.push(Tok::Word(w));
            }
            other => return Err(format!("unexpected `{other}`")),
        }
    }
    Ok(out)
}

struct Parser {
    toks: Vec<Tok>,
    at: usize,
    default: Place,
    nodes: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Tok> {
        self.toks.get(self.at)
    }

    fn keyword(&self, k: &str) -> bool {
        matches!(self.peek(), Some(Tok::Word(w)) if w == k)
    }

    fn bump(&mut self) -> Option<Tok> {
        let t = self.toks.get(self.at).cloned();
        self.at += 1;
        t
    }

    fn count(&mut self) -> Result<(), String> {
        self.nodes += 1;
        if self.nodes > MAX_NODES {
            return Err(format!("the expression has more than {MAX_NODES} parts"));
        }
        Ok(())
    }

    fn any(&mut self, depth: usize) -> Result<Node, String> {
        let mut parts = vec![self.all(depth)?];
        while self.keyword("or") {
            self.bump();
            parts.push(self.all(depth)?);
        }
        self.count()?;
        Ok(if parts.len() == 1 { parts.pop().expect("one part") } else { Node::Any(parts) })
    }

    fn all(&mut self, depth: usize) -> Result<Node, String> {
        let mut parts = vec![self.unary(depth)?];
        while self.keyword("and") {
            self.bump();
            parts.push(self.unary(depth)?);
        }
        Ok(if parts.len() == 1 { parts.pop().expect("one part") } else { Node::All(parts) })
    }

    fn unary(&mut self, depth: usize) -> Result<Node, String> {
        if depth > MAX_DEPTH {
            return Err(format!("nested deeper than {MAX_DEPTH} levels"));
        }
        self.count()?;
        if self.keyword("not") {
            self.bump();
            return Ok(Node::Not(Box::new(self.unary(depth + 1)?)));
        }
        if self.peek() == Some(&Tok::Open) {
            self.bump();
            let inner = self.any(depth + 1)?;
            return match self.bump() {
                Some(Tok::Close) => Ok(inner),
                _ => Err("expected `)`".into()),
            };
        }
        self.test()
    }

    fn test(&mut self) -> Result<Node, String> {
        // An optional place, then the operator.
        let place = match self.peek() {
            Some(Tok::Word(w)) if !matches!(w.as_str(), "has" | "line") => {
                let w = w.clone();
                self.bump();
                let n = match self.peek() {
                    Some(Tok::Count(n)) => {
                        let n = *n;
                        self.bump();
                        Some(n)
                    }
                    _ => None,
                };
                Place::parse(&w, n)?
            }
            _ => self.default,
        };
        let compile = |p: String| Regex::new(&p).map_err(|e| format!("bad pattern /{p}/: {e}"));
        match (self.bump(), self.bump()) {
            (Some(Tok::Word(op)), Some(Tok::Str(s))) if op == "has" => {
                if s.is_empty() {
                    return Err("`has` needs a text".into());
                }
                Ok(Node::Has { place, lower: s.to_lowercase() })
            }
            (Some(Tok::Tilde), Some(Tok::Re(p))) => Ok(Node::Re { place, re: compile(p)? }),
            (Some(Tok::Word(op)), Some(Tok::Re(p))) if op == "line" => Ok(Node::Line { place, re: compile(p)? }),
            _ => Err(format!("expected `has \"…\"`, `~ /…/` or `line /…/` after {}", place.name())),
        }
    }
}

/// Compile a `when`; tests without a place look at `default`.
pub fn compile(src: &str, default: Place) -> Result<Node, String> {
    let mut p = Parser { toks: tokens(src)?, at: 0, default, nodes: 0 };
    if p.toks.is_empty() {
        return Err("`when` is empty".into());
    }
    let node = p.any(0)?;
    if let Some(t) = p.peek() {
        return Err(format!("unexpected {t:?} after a complete expression"));
    }
    if !node.positive() {
        return Err("the expression must look for something (not only `not …`)".into());
    }
    Ok(node)
}
