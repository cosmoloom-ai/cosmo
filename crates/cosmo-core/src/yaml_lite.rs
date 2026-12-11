//! A small YAML reader for the repository settings file `cosmo.yaml`.
//!
//! Supported: block mappings and sequences (including `- key: value` items
//! and lists written at the same indent as their key), plain / single- /
//! double-quoted scalars, literal (`|`) and folded (`>`) block scalars with
//! chomping indicators, one-line flow lists of scalars, `{}` and comments.
//! Anything outside that subset (anchors, aliases, tags, flow mappings,
//! tab indentation) and any duplicate key makes the whole document an
//! error, so a half-understood file never configures anything.

use anyhow::{Result, anyhow};

/// A parsed YAML value.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Node {
    Null,
    Text(String),
    Seq(Vec<Node>),
    /// Entries keep the order of the file.
    Map(Vec<(String, Node)>),
}

impl Node {
    /// The value stored under `key` when this is a mapping.
    pub fn field(&self, key: &str) -> Option<&Node> {
        let Node::Map(entries) = self else { return None };
        entries.iter().find_map(|(k, v)| (k == key).then_some(v))
    }

    pub fn text(&self) -> Option<&str> {
        if let Node::Text(s) = self { Some(s) } else { None }
    }

    pub fn items(&self) -> Option<&[Node]> {
        if let Node::Seq(v) = self { Some(v) } else { None }
    }

    pub fn is_map(&self) -> bool {
        matches!(self, Node::Map(_))
    }
}

/// Parse a whole document; an empty (or comment-only) one is [`Node::Null`].
pub fn parse(source: &str) -> Result<Node> {
    let mut rows: Vec<Row> = source.split('\n').enumerate().map(|(i, l)| Row::new(i + 1, l.strip_suffix('\r').unwrap_or(l))).collect();
    if let Some(end) = rows.iter().position(|r| r.body == "...") {
        rows.truncate(end);
    }
    if let Some(first) = rows.iter_mut().find(|r| r.has_content())
        && (first.body == "---" || first.body.starts_with("--- "))
    {
        first.body.clear();
    }
    if let Some(bad) = rows.iter().find(|r| r.has_content() && r.tab_indent) {
        return Err(at(bad.no, "tabs are not allowed in indentation"));
    }
    let mut cur = Cursor { rows, pos: 0 };
    let Some(top) = cur.peek() else { return Ok(Node::Null) };
    let indent = cur.rows[top].indent;
    let node = cur.block(indent)?;
    if let Some(left) = cur.peek() {
        return Err(at(cur.rows[left].no, "unexpected indentation"));
    }
    Ok(node)
}

fn at(line: usize, msg: impl std::fmt::Display) -> anyhow::Error {
    anyhow!("line {line}: {msg}")
}

/// One source line, split into its indentation and the rest.
struct Row {
    no: usize,
    indent: usize,
    tab_indent: bool,
    /// The line without its leading whitespace.
    body: String,
}

impl Row {
    fn new(no: usize, line: &str) -> Row {
        let body = line.trim_start();
        let lead = &line[..line.len() - body.len()];
        Row { no, indent: lead.chars().filter(|c| *c == ' ').count(), tab_indent: lead.contains('\t'), body: body.trim_end().to_string() }
    }

    fn has_content(&self) -> bool {
        !self.body.is_empty() && !self.body.starts_with('#')
    }

    fn is_dash(&self) -> bool {
        self.body == "-" || self.body.starts_with("- ")
    }
}

struct Cursor {
    rows: Vec<Row>,
    pos: usize,
}

impl Cursor {
    /// Index of the next row with content.
    fn peek(&self) -> Option<usize> {
        (self.pos..self.rows.len()).find(|&i| self.rows[i].has_content())
    }

    /// The next content row if it is indented deeper than `than`.
    fn deeper(&self, than: usize) -> Option<usize> {
        self.peek().filter(|&i| self.rows[i].indent > than)
    }

    /// A collection whose rows start at `indent`.
    fn block(&mut self, indent: usize) -> Result<Node> {
        match self.peek() {
            Some(i) if self.rows[i].is_dash() => self.sequence(indent),
            Some(_) => self.mapping(indent, None),
            None => Ok(Node::Null),
        }
    }

    /// A mapping at `indent`. `first` is an entry already cut off a
    /// `- key: value` line (its row number and text).
    fn mapping(&mut self, indent: usize, mut first: Option<(usize, String)>) -> Result<Node> {
        let mut entries: Vec<(String, Node)> = Vec::new();
        loop {
            let (no, text) = match first.take() {
                Some(entry) => entry,
                None => {
                    let Some(i) = self.peek() else { break };
                    let row = &self.rows[i];
                    if row.indent < indent || (row.indent == indent && row.is_dash()) {
                        break;
                    }
                    if row.indent > indent {
                        return Err(at(row.no, "unexpected indentation"));
                    }
                    self.pos = i + 1;
                    (row.no, row.body.clone())
                }
            };
            let (key, rest) = key_and_rest(&text).ok_or_else(|| at(no, "expected `key: value`"))?;
            if entries.iter().any(|(k, _)| *k == key) {
                return Err(at(no, format!("duplicate key `{key}`")));
            }
            let value = self.value(rest, indent, no, true)?;
            entries.push((key, value));
        }
        Ok(Node::Map(entries))
    }

    fn sequence(&mut self, indent: usize) -> Result<Node> {
        let mut items = Vec::new();
        while let Some(i) = self.peek() {
            let row = &self.rows[i];
            if row.indent > indent {
                return Err(at(row.no, "unexpected indentation"));
            }
            if row.indent < indent || !row.is_dash() {
                break;
            }
            let (no, after_dash) = (row.no, row.body[1..].to_string());
            self.pos = i + 1;
            let item = after_dash.trim_start();
            let plain_start = !matches!(item.chars().next(), Some('"' | '\'' | '['));
            if plain_start && key_and_rest(without_comment(item)).is_some() {
                // `- key: value`: further keys line up after the dash.
                let column = indent + 1 + (after_dash.len() - item.len());
                items.push(self.mapping(column, Some((no, item.to_string())))?);
            } else {
                items.push(self.value(item, indent, no, false)?);
            }
        }
        Ok(Node::Seq(items))
    }

    /// The value written after `key:` or `-` on row `no` of a block at
    /// `owner` indentation.
    fn value(&mut self, rest: &str, owner: usize, no: usize, after_key: bool) -> Result<Node> {
        let rest = without_comment(rest).trim();
        if rest.is_empty() {
            if let Some(i) = self.deeper(owner) {
                let indent = self.rows[i].indent;
                return self.block(indent);
            }
            if after_key && let Some(i) = self.peek().filter(|&i| self.rows[i].indent == owner && self.rows[i].is_dash()) {
                let indent = self.rows[i].indent;
                return self.sequence(indent);
            }
            return Ok(Node::Null);
        }
        if rest.starts_with('|') || rest.starts_with('>') {
            return self.block_text(rest, owner, no);
        }
        let mut node = inline(rest, no)?;
        let quoted = rest.starts_with('"') || rest.starts_with('\'');
        if let Node::Text(text) = &mut node
            && !quoted
        {
            // A plain value may wrap onto deeper lines; they fold into spaces.
            while let Some(i) = self.deeper(owner) {
                let row = &self.rows[i];
                if row.is_dash() || key_and_rest(&row.body).is_some() {
                    return Err(at(row.no, "unexpected indentation"));
                }
                text.push(' ');
                text.push_str(without_comment(&row.body).trim());
                self.pos = i + 1;
            }
        }
        Ok(node)
    }

    /// A `|` or `>` block scalar whose content is indented deeper than `owner`.
    fn block_text(&mut self, header: &str, owner: usize, no: usize) -> Result<Node> {
        let folded = header.starts_with('>');
        let (mut chomp, mut fixed) = ('=', None);
        for c in header[1..].chars().take_while(|c| !c.is_whitespace()) {
            match c {
                '-' | '+' => chomp = c,
                '1'..='9' => fixed = Some(owner + c.to_digit(10).unwrap_or(0) as usize),
                _ => return Err(at(no, format!("bad block scalar header `{header}`"))),
            }
        }
        let mut lines: Vec<String> = Vec::new();
        let mut content = fixed;
        while let Some(row) = self.rows.get(self.pos) {
            if row.body.is_empty() {
                lines.push(String::new());
                self.pos += 1;
                continue;
            }
            let width = *content.get_or_insert(row.indent);
            if row.indent <= owner || row.indent < width {
                break;
            }
            lines.push(format!("{}{}", " ".repeat(row.indent - width), row.body));
            self.pos += 1;
        }
        let blanks_at_end = lines.iter().rev().take_while(|l| l.is_empty()).count();
        lines.truncate(lines.len() - blanks_at_end);
        let mut text = if folded { fold(&lines) } else { lines.join("\n") };
        if !text.is_empty() {
            match chomp {
                '-' => {}
                '+' => text.push_str(&"\n".repeat(blanks_at_end + 1)),
                _ => text.push('\n'),
            }
        }
        Ok(Node::Text(text))
    }
}

/// Folded block content: neighbouring lines join with a space, a run of
/// blank lines becomes that many line breaks, and more-indented lines keep
/// their breaks.
fn fold(lines: &[String]) -> String {
    let mut out = String::new();
    let (mut blanks, mut started, mut last_indented) = (0usize, false, false);
    for line in lines {
        if line.is_empty() {
            blanks += 1;
            continue;
        }
        let indented = line.starts_with(' ');
        if !started {
            out.push_str(&"\n".repeat(blanks));
        } else {
            let keep_break = indented || last_indented;
            match (blanks, keep_break) {
                (0, false) => out.push(' '),
                (0, true) => out.push('\n'),
                (n, _) => out.push_str(&"\n".repeat(n + usize::from(keep_break))),
            }
        }
        out.push_str(line);
        (blanks, started, last_indented) = (0, true, indented);
    }
    out
}

/// Split `key: rest` (`rest` may be empty). Keys may be quoted.
fn key_and_rest(text: &str) -> Option<(String, &str)> {
    let (key, tail) = match text.chars().next()? {
        q @ ('"' | '\'') => {
            let close = text[1..].find(q)? + 1;
            (text[1..close].to_string(), &text[close + 1..])
        }
        _ => {
            let bytes = text.as_bytes();
            let mut colon = None;
            for (i, b) in bytes.iter().enumerate() {
                if *b == b'#' && (i == 0 || bytes[i - 1] == b' ') {
                    return None;
                }
                if *b == b':' && matches!(bytes.get(i + 1), None | Some(b' ')) {
                    colon = Some(i);
                    break;
                }
            }
            let c = colon?;
            (text[..c].trim_end().to_string(), &text[c..])
        }
    };
    let rest = tail.strip_prefix(':')?;
    (!key.is_empty() && (rest.is_empty() || rest.starts_with(' '))).then_some((key, rest))
}

/// `text` without a trailing ` # comment` (quotes respected).
fn without_comment(text: &str) -> &str {
    let mut open: Option<char> = None;
    let mut after_space = true;
    for (i, c) in text.char_indices() {
        if let Some(q) = open {
            if c == q {
                open = None;
            }
        } else if c == '#' && after_space {
            return &text[..i];
        } else if (c == '"' || c == '\'') && after_space {
            open = Some(c);
        }
        after_space = c.is_whitespace();
    }
    text
}

/// A value written on one line.
fn inline(text: &str, no: usize) -> Result<Node> {
    let t = text.trim();
    match t.chars().next() {
        Some('"') => quoted(&t[1..], no, double_quoted),
        Some('\'') => quoted(&t[1..], no, single_quoted),
        Some('[') => {
            let inner = t[1..].strip_suffix(']').ok_or_else(|| at(no, "unterminated list"))?;
            if inner.contains(['[', '{']) {
                return Err(at(no, "nested flow collections are not supported"));
            }
            inner.split(',').map(str::trim).filter(|p| !p.is_empty()).map(|p| inline(p, no)).collect::<Result<Vec<_>>>().map(Node::Seq)
        }
        Some('{') if t == "{}" => Ok(Node::Map(Vec::new())),
        Some('{' | '&' | '*' | '!') => Err(at(no, "flow mappings, anchors, aliases and tags are not supported")),
        _ if matches!(t, "~" | "null" | "Null" | "NULL") => Ok(Node::Null),
        _ => Ok(Node::Text(t.to_string())),
    }
}

/// Run a quoted-string scanner and make sure nothing follows the string.
fn quoted(body: &str, no: usize, scan: fn(&str) -> std::result::Result<(String, usize), String>) -> Result<Node> {
    let (value, used) = scan(body).map_err(|e| at(no, e))?;
    if !body[used..].trim().is_empty() {
        return Err(at(no, "text after a quoted string"));
    }
    Ok(Node::Text(value))
}

/// Scan a `"…"` body; returns the value and the bytes consumed (closing quote included).
fn double_quoted(body: &str) -> std::result::Result<(String, usize), String> {
    let mut out = String::new();
    let mut it = body.char_indices();
    while let Some((i, c)) = it.next() {
        match c {
            '"' => return Ok((out, i + 1)),
            '\\' => {
                let (_, e) = it.next().ok_or("unterminated string")?;
                out.push(match e {
                    'n' => '\n',
                    't' => '\t',
                    'r' => '\r',
                    '0' => '\0',
                    '"' | '\\' | '/' | ' ' => e,
                    other => return Err(format!("unknown escape \\{other}")),
                });
            }
            _ => out.push(c),
        }
    }
    Err("unterminated string".into())
}

/// Scan a `'…'` body, where `''` stands for one quote.
fn single_quoted(body: &str) -> std::result::Result<(String, usize), String> {
    let mut out = String::new();
    let mut it = body.char_indices().peekable();
    while let Some((i, c)) = it.next() {
        if c != '\'' {
            out.push(c);
        } else if it.peek().is_some_and(|(_, n)| *n == '\'') {
            it.next();
            out.push('\'');
        } else {
            return Ok((out, i + 1));
        }
    }
    Err("unterminated string".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Node {
        Node::Text(s.into())
    }

    #[test]
    fn repository_settings_example() {
        let doc = "# cosmo.yaml\nscripts:\n  setup: |\n    pnpm install\n    echo done # kept inside a block\n  archive: |\n    echo Workspace archived\nsetupAgentStartupPolicy: wait-for-setup  # trailing comment\ndefaultTabs:\n  - title: Agent\n  - title: Git status\n    command: git status --short\n    color: \"#3b82f6\"\nworktree:\n  sharedDirectories:\n    - .cache\n    - 'node_modules'\n";
        let y = parse(doc).unwrap();
        let scripts = y.field("scripts").unwrap();
        assert_eq!(scripts.field("setup").and_then(Node::text), Some("pnpm install\necho done # kept inside a block\n"));
        assert_eq!(y.field("setupAgentStartupPolicy").and_then(Node::text), Some("wait-for-setup"));
        let tabs = y.field("defaultTabs").and_then(Node::items).unwrap();
        assert_eq!(tabs.len(), 2);
        assert_eq!(tabs[1].field("command").and_then(Node::text), Some("git status --short"));
        assert_eq!(tabs[1].field("color").and_then(Node::text), Some("#3b82f6"));
        let dirs = y.field("worktree").and_then(|w| w.field("sharedDirectories")).and_then(Node::items).unwrap();
        assert_eq!(dirs, &[text(".cache"), text("node_modules")]);
    }

    #[test]
    fn same_indent_lists_flow_lists_and_block_scalars() {
        let y = parse("a:\n- x\n- y\nb: [one, \"two\"]\nc: |-\n  keep\n\n  lines\nd: >\n  folded\n  text\ne: >\n  para one\n\n  para two\nf: |+\n  kept\n\ng: ~\n").unwrap();
        assert_eq!(y.field("a").unwrap(), &Node::Seq(vec![text("x"), text("y")]));
        assert_eq!(y.field("b").unwrap(), &Node::Seq(vec![text("one"), text("two")]));
        assert_eq!(y.field("c").and_then(Node::text), Some("keep\n\nlines"));
        assert_eq!(y.field("d").and_then(Node::text), Some("folded text\n"));
        assert_eq!(y.field("e").and_then(Node::text), Some("para one\npara two\n"));
        assert_eq!(y.field("f").and_then(Node::text), Some("kept\n\n"));
        assert_eq!(y.field("g"), Some(&Node::Null));
    }

    #[test]
    fn scalars_quotes_and_continuations() {
        let y = parse("---\nq: \"a\\tb \\\"c\\\"\"\ns: 'it''s'\n'quoted key': v\nlong: first\n  second\nempty:\nmap: {}\n...\nignored: [\n").unwrap();
        assert_eq!(y.field("q").and_then(Node::text), Some("a\tb \"c\""));
        assert_eq!(y.field("s").and_then(Node::text), Some("it's"));
        assert_eq!(y.field("quoted key").and_then(Node::text), Some("v"));
        assert_eq!(y.field("long").and_then(Node::text), Some("first second"));
        assert_eq!(y.field("empty"), Some(&Node::Null));
        assert_eq!(y.field("map"), Some(&Node::Map(vec![])));
        let nested = parse("list:\n  -\n    - a\n  - b: 1\n    c: 2\n").unwrap();
        let items = nested.field("list").and_then(Node::items).unwrap();
        assert_eq!(items[0], Node::Seq(vec![text("a")]));
        assert_eq!(items[1].field("c").and_then(Node::text), Some("2"));
    }

    #[test]
    fn unsupported_or_ambiguous_input_is_rejected() {
        for bad in ["scripts:\n  setup: a\n  setup: b\n", "a: 1\na: 2\n", "a: &x 1\nb: *x\n", "a:\n\t- x\n", "a: \"open\n", "a: 1\n   b: 2\n", "a: \"x\" y\n", "a: \"\\q\"\n", "a: [[1]]\n", "a: {b: 1}\n", "a: !tag x\n", "just text\n"] {
            assert!(parse(bad).is_err(), "{bad:?} should be rejected");
        }
        let err = parse("a: 1\na: 2\n").unwrap_err().to_string();
        assert!(err.contains("line 2"), "{err}");
        assert_eq!(parse("# only a comment\n\n").unwrap(), Node::Null);
        assert_eq!(parse("").unwrap(), Node::Null);
    }
}
