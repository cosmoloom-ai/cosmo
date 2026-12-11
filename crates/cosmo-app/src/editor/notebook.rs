//! Jupyter notebooks (`.ipynb`), after the notebook editor
//! (`editor/notebook/document`: ipynb-parse, ipynb-cell-mutations,
//! ipynb-source-drafts): the nbformat JSON read into cells and written back
//! the way Jupyter writes it (sorted keys as read, one-space indent, sources
//! and texts as lists of lines, a final newline). Every field Cosmo does not
//! touch (metadata, attachments, ids, unknown keys) is kept as it was.

use serde_json::{Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CellKind {
    Code,
    Markdown,
    Raw,
}

impl CellKind {
    fn name(self) -> &'static str {
        match self {
            CellKind::Code => "code",
            CellKind::Markdown => "markdown",
            CellKind::Raw => "raw",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            CellKind::Code => "nb.code",
            CellKind::Markdown => "nb.markdown",
            CellKind::Raw => "nb.raw",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    /// Stable while the notebook is open (cells move and go).
    pub uid: u64,
    pub kind: CellKind,
    pub source: String,
    pub outputs: Vec<Value>,
    pub execution_count: Option<i64>,
    /// The cell as read (everything else is kept from here).
    raw: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Notebook {
    pub cells: Vec<Cell>,
    root: Map<String, Value>,
    indent: usize,
    next_uid: u64,
}

/// A multi-line string of nbformat: a string or a list of strings.
pub fn join_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().filter_map(Value::as_str).collect(),
        _ => String::new(),
    }
}

/// Jupyter's way of writing a multi-line string: its lines, each with its
/// line break.
pub fn split_lines(s: &str) -> Value {
    Value::Array(s.split_inclusive('\n').map(|l| Value::String(l.to_string())).collect())
}

impl Notebook {
    pub fn parse(text: &str) -> Result<Notebook, String> {
        let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
        let Value::Object(mut root) = v else { return Err("not a notebook".into()) };
        let cells = match root.get_mut("cells") {
            Some(Value::Array(c)) => std::mem::take(c),
            _ => return Err("not a notebook: no cells".into()),
        };
        let mut nb = Notebook { cells: vec![], root, indent: indent_of(text), next_uid: 1 };
        for c in cells {
            let Value::Object(raw) = c else { continue };
            let kind = match raw.get("cell_type").and_then(Value::as_str) {
                Some("code") => CellKind::Code,
                Some("markdown") => CellKind::Markdown,
                _ => CellKind::Raw,
            };
            let source = raw.get("source").map(join_text).unwrap_or_default();
            let outputs = raw.get("outputs").and_then(Value::as_array).cloned().unwrap_or_default();
            let execution_count = raw.get("execution_count").and_then(Value::as_i64);
            let uid = nb.uid();
            nb.cells.push(Cell { uid, kind, source, outputs, execution_count, raw });
        }
        Ok(nb)
    }

    fn uid(&mut self) -> u64 {
        self.next_uid += 1;
        self.next_uid
    }

    /// nbformat 4.5+ cells carry an `id`.
    fn wants_ids(&self) -> bool {
        let major = self.root.get("nbformat").and_then(Value::as_i64).unwrap_or(4);
        let minor = self.root.get("nbformat_minor").and_then(Value::as_i64).unwrap_or(0);
        major > 4 || (major == 4 && minor >= 5)
    }

    /// The kernel's language (`metadata.kernelspec.language` or
    /// `metadata.language_info.name`), lower-case; Python when unsaid.
    pub fn language(&self) -> String {
        let meta = self.root.get("metadata");
        meta.and_then(|m| m.pointer("/kernelspec/language"))
            .or_else(|| meta.and_then(|m| m.pointer("/language_info/name")))
            .and_then(Value::as_str)
            .unwrap_or("python")
            .to_ascii_lowercase()
    }

    pub fn serialize(&self) -> String {
        let mut root = self.root.clone();
        let cells: Vec<Value> = self.cells.iter().map(|c| Value::Object(cell_json(c))).collect();
        root.insert("cells".into(), Value::Array(cells));
        let indent = " ".repeat(self.indent);
        let mut out = Vec::new();
        let fmt = serde_json::ser::PrettyFormatter::with_indent(indent.as_bytes());
        let mut ser = serde_json::Serializer::with_formatter(&mut out, fmt);
        serde::Serialize::serialize(&Value::Object(root), &mut ser).expect("JSON values serialize");
        let mut s = String::from_utf8(out).unwrap_or_default();
        s.push('\n');
        s
    }

    pub fn index_of(&self, uid: u64) -> Option<usize> {
        self.cells.iter().position(|c| c.uid == uid)
    }

    /// A new empty cell at `at` (Add code / Markdown cell).
    pub fn insert(&mut self, at: usize, kind: CellKind) -> u64 {
        let uid = self.uid();
        let mut raw = Map::new();
        raw.insert("cell_type".into(), Value::String(kind.name().into()));
        if kind == CellKind::Code {
            raw.insert("execution_count".into(), Value::Null);
        }
        if self.wants_ids() {
            raw.insert("id".into(), Value::String(new_cell_id(uid)));
        }
        raw.insert("metadata".into(), Value::Object(Map::new()));
        if kind == CellKind::Code {
            raw.insert("outputs".into(), Value::Array(vec![]));
        }
        raw.insert("source".into(), Value::Array(vec![]));
        let at = at.min(self.cells.len());
        self.cells.insert(at, Cell { uid, kind, source: String::new(), outputs: vec![], execution_count: None, raw });
        uid
    }

    pub fn delete(&mut self, uid: u64) -> bool {
        match self.index_of(uid) {
            Some(i) => {
                self.cells.remove(i);
                true
            }
            None => false,
        }
    }

    /// Move a cell up (`-1`) or down (`1`).
    pub fn shift(&mut self, uid: u64, by: isize) -> bool {
        let Some(i) = self.index_of(uid) else { return false };
        let j = i as isize + by;
        if j < 0 || j as usize >= self.cells.len() {
            return false;
        }
        self.cells.swap(i, j as usize);
        true
    }

    pub fn set_source(&mut self, uid: u64, source: &str) -> bool {
        match self.cells.iter_mut().find(|c| c.uid == uid) {
            Some(c) if c.source != source => {
                c.source = source.to_string();
                true
            }
            _ => false,
        }
    }

    /// Turn a cell into code / Markdown / raw (outputs go with code).
    pub fn set_kind(&mut self, uid: u64, kind: CellKind) -> bool {
        let Some(c) = self.cells.iter_mut().find(|c| c.uid == uid) else { return false };
        if c.kind == kind {
            return false;
        }
        c.kind = kind;
        c.raw.insert("cell_type".into(), Value::String(kind.name().into()));
        if kind != CellKind::Code {
            c.outputs.clear();
            c.execution_count = None;
            c.raw.remove("outputs");
            c.raw.remove("execution_count");
        }
        true
    }

    pub fn clear_outputs(&mut self, uid: Option<u64>) -> bool {
        let mut changed = false;
        for c in self.cells.iter_mut().filter(|c| uid.is_none_or(|u| c.uid == u) && c.kind == CellKind::Code) {
            if !c.outputs.is_empty() || c.execution_count.is_some() {
                c.outputs.clear();
                c.execution_count = None;
                changed = true;
            }
        }
        changed
    }

    pub fn cell_mut(&mut self, uid: u64) -> Option<&mut Cell> {
        self.cells.iter_mut().find(|c| c.uid == uid)
    }
}

/// An nbformat cell id (8 lower-case hex characters, as JupyterLab makes).
fn new_cell_id(uid: u64) -> String {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    let mut x = nanos ^ uid.wrapping_mul(0x9e37_79b9_7f4a_7c15);
    x ^= x >> 33;
    x = x.wrapping_mul(0xff51_afd7_ed55_8ccd);
    x ^= x >> 33;
    format!("{:08x}", x as u32)
}

/// The cell as nbformat JSON: the fields read, with source, outputs and
/// count as they are now. Fields keep their place; Jupyter's sorted order
/// for new ones.
fn cell_json(c: &Cell) -> Map<String, Value> {
    let mut m = c.raw.clone();
    let source = match c.raw.get("source") {
        // A source read as one string stays one string.
        Some(Value::String(_)) => Value::String(c.source.clone()),
        _ => split_lines(&c.source),
    };
    m.insert("source".into(), source);
    if c.kind == CellKind::Code {
        m.insert("outputs".into(), Value::Array(c.outputs.clone()));
        m.insert("execution_count".into(), c.execution_count.map_or(Value::Null, Value::from));
        if !m.contains_key("metadata") {
            m.insert("metadata".into(), Value::Object(Map::new()));
        }
    }
    m.sort_keys_if_new(&c.raw);
    m
}

trait SortNew {
    fn sort_keys_if_new(&mut self, raw: &Map<String, Value>);
}

impl SortNew for Map<String, Value> {
    /// When fields were added that the cell did not have, order them as
    /// Jupyter does (sorted) so the file reads like one it wrote.
    fn sort_keys_if_new(&mut self, raw: &Map<String, Value>) {
        if self.keys().all(|k| raw.contains_key(k)) {
            return;
        }
        let mut entries: Vec<(String, Value)> = std::mem::take(self).into_iter().collect();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        self.extend(entries);
    }
}

/// The indentation of the file's first nested line (Jupyter writes one
/// space; other tools two or four).
fn indent_of(text: &str) -> usize {
    text.lines().nth(1).map(|l| l.len() - l.trim_start_matches(' ').len()).filter(|n| (1..=8).contains(n)).unwrap_or(1)
}

// ---- outputs ----------------------------------------------------------------------------

/// What an output shows (IpynbCellOutputs, by MIME preference).
#[derive(Clone, Debug, PartialEq)]
pub enum Shown {
    /// Monospaced text; `error` colours it as an error.
    Text { text: String, error: bool },
    Markdown(String),
    /// Base64 PNG / JPEG / GIF.
    Image { b64: String, format: &'static str },
    Svg(String),
}

pub fn shown(output: &Value) -> Vec<Shown> {
    let kind = output.get("output_type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "stream" => {
            let text = strip_ansi(&output.get("text").map(join_text).unwrap_or_default());
            let error = output.get("name").and_then(Value::as_str) == Some("stderr");
            vec![Shown::Text { text, error }]
        }
        "error" => {
            let tb: Vec<String> = output.get("traceback").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(strip_ansi).collect()).unwrap_or_default();
            let text = if tb.is_empty() {
                format!("{}: {}", output.get("ename").and_then(Value::as_str).unwrap_or(""), output.get("evalue").and_then(Value::as_str).unwrap_or(""))
            } else {
                tb.join("\n")
            };
            vec![Shown::Text { text, error: true }]
        }
        "execute_result" | "display_data" | "update_display_data" => {
            let Some(data) = output.get("data").and_then(Value::as_object) else { return vec![] };
            for (mime, format) in [("image/png", "png"), ("image/jpeg", "jpeg"), ("image/gif", "gif")] {
                if let Some(v) = data.get(mime) {
                    return vec![Shown::Image { b64: join_text(v), format }];
                }
            }
            if let Some(v) = data.get("image/svg+xml") {
                return vec![Shown::Svg(join_text(v))];
            }
            if let Some(v) = data.get("text/markdown") {
                return vec![Shown::Markdown(join_text(v))];
            }
            if let Some(v) = data.get("text/plain") {
                return vec![Shown::Text { text: strip_ansi(&join_text(v)), error: false }];
            }
            if let Some(v) = data.get("text/html") {
                return vec![Shown::Text { text: html_text(&join_text(v)), error: false }];
            }
            if let Some(v) = data.get("application/json") {
                return vec![Shown::Text { text: serde_json::to_string_pretty(v).unwrap_or_default(), error: false }];
            }
            vec![]
        }
        _ => vec![],
    }
}

/// Text without ANSI escape sequences (tracebacks are coloured).
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                for d in chars.by_ref() {
                    if ('@'..='~').contains(&d) {
                        break;
                    }
                }
            } else {
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// HTML shown as its text: tags dropped, common entities decoded, block
/// ends as line breaks (Cosmo draws no HTML).
pub fn html_text(html: &str) -> String {
    let mut out = String::new();
    let mut rest = html;
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        let Some(gt) = rest[lt..].find('>') else {
            rest = &rest[lt..];
            break;
        };
        let tag = rest[lt + 1..lt + gt].trim_start_matches('/').to_ascii_lowercase();
        let name = tag.split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or("");
        if matches!(name, "br" | "p" | "div" | "tr" | "li" | "h1" | "h2" | "h3" | "h4" | "table") && !out.ends_with('\n') {
            out.push('\n');
        } else if matches!(name, "td" | "th") {
            out.push('\t');
        }
        // Style and script bodies are not text.
        if (name == "style" || name == "script") && !rest[lt + 1..].starts_with('/') {
            let close = format!("</{name}");
            rest = match rest[lt..].to_ascii_lowercase().find(&close) {
                Some(c) => &rest[lt + c..],
                None => "",
            };
            continue;
        }
        rest = &rest[lt + gt + 1..];
    }
    out.push_str(rest);
    let out = out.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ").replace("&amp;", "&");
    let lines: Vec<&str> = out.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    lines.join("\n")
}

// ---- kernel messages into outputs ----------------------------------------------------------

/// Add a kernel message (`stream`, `display_data`, `execute_result`,
/// `error`) to a cell's outputs as nbformat outputs; consecutive stream
/// text of the same name joins (as Jupyter does).
pub fn add_output(outputs: &mut Vec<Value>, msg_type: &str, content: &Value) {
    let mut out = Map::new();
    match msg_type {
        "stream" => {
            let name = content.get("name").and_then(Value::as_str).unwrap_or("stdout").to_string();
            let text = content.get("text").map(join_text).unwrap_or_default();
            if let Some(last) = outputs.last_mut()
                && last.get("output_type").and_then(Value::as_str) == Some("stream")
                && last.get("name").and_then(Value::as_str) == Some(name.as_str())
            {
                let joined = last.get("text").map(join_text).unwrap_or_default() + &text;
                last["text"] = split_lines(&joined);
                return;
            }
            out.insert("name".into(), Value::String(name));
            out.insert("output_type".into(), Value::String("stream".into()));
            out.insert("text".into(), split_lines(&text));
        }
        "display_data" | "execute_result" => {
            out.insert("data".into(), lines_in_bundle(content.get("data")));
            if msg_type == "execute_result" {
                out.insert("execution_count".into(), content.get("execution_count").cloned().unwrap_or(Value::Null));
            }
            out.insert("metadata".into(), content.get("metadata").cloned().unwrap_or_else(|| Value::Object(Map::new())));
            out.insert("output_type".into(), Value::String(msg_type.into()));
        }
        "error" => {
            for k in ["ename", "evalue"] {
                out.insert(k.into(), content.get(k).cloned().unwrap_or(Value::String(String::new())));
            }
            out.insert("output_type".into(), Value::String("error".into()));
            out.insert("traceback".into(), content.get("traceback").cloned().unwrap_or(Value::Array(vec![])));
        }
        _ => return,
    }
    outputs.push(Value::Object(out));
}

/// A MIME bundle as nbformat stores it: text types as lists of lines
/// (images and JSON stay as they are).
fn lines_in_bundle(data: Option<&Value>) -> Value {
    let Some(Value::Object(d)) = data else { return Value::Object(Map::new()) };
    let mut m = Map::new();
    for (k, v) in d {
        let text_like = k.starts_with("text/") || k == "image/svg+xml";
        m.insert(k.clone(), if text_like && v.is_string() { split_lines(v.as_str().unwrap_or("")) } else { v.clone() });
    }
    m.sort_keys_if_new(&Map::new());
    Value::Object(m)
}

#[cfg(test)]
mod tests {
    use super::{CellKind, Notebook, Shown, add_output, html_text, shown, strip_ansi};
    use serde_json::json;

    /// As Jupyter writes it: sorted keys, one-space indent, final newline.
    const NB: &str = r##"{
 "cells": [
  {
   "cell_type": "markdown",
   "id": "a1b2c3d4",
   "metadata": {},
   "source": [
    "# Title\n",
    "Some *text* ünïcode"
   ]
  },
  {
   "cell_type": "code",
   "execution_count": 3,
   "id": "e5f6a7b8",
   "metadata": {
    "tags": []
   },
   "outputs": [
    {
     "name": "stdout",
     "output_type": "stream",
     "text": [
      "hi\n"
     ]
    },
    {
     "data": {
      "image/png": "iVBORw0KGgo=\n",
      "text/plain": [
       "<Figure>"
      ]
     },
     "metadata": {},
     "output_type": "display_data"
    }
   ],
   "source": [
    "print('hi')\n",
    "x = 1"
   ]
  }
 ],
 "metadata": {
  "kernelspec": {
   "display_name": "Python 3",
   "language": "python",
   "name": "python3"
  }
 },
 "nbformat": 4,
 "nbformat_minor": 5
}
"##;

    #[test]
    fn a_jupyter_notebook_round_trips_byte_for_byte() {
        let nb = Notebook::parse(NB).unwrap();
        assert_eq!(nb.cells.len(), 2);
        assert_eq!(nb.cells[0].kind, CellKind::Markdown);
        assert_eq!(nb.cells[1].source, "print('hi')\nx = 1");
        assert_eq!(nb.cells[1].execution_count, Some(3));
        assert_eq!(nb.language(), "python");
        assert_eq!(nb.serialize(), NB);
        // Two-space files keep two spaces.
        let two = "{\n  \"cells\": [],\n  \"metadata\": {},\n  \"nbformat\": 4,\n  \"nbformat_minor\": 2\n}\n";
        assert_eq!(Notebook::parse(two).unwrap().serialize(), two);
        assert!(Notebook::parse("[1]").is_err());
        assert!(Notebook::parse("{\"x\": 1}").is_err());
    }

    #[test]
    fn edits_add_move_delete_and_retype_cells() {
        let mut nb = Notebook::parse(NB).unwrap();
        let (md, code) = (nb.cells[0].uid, nb.cells[1].uid);
        assert!(nb.set_source(code, "y = 2\n"));
        let new = nb.insert(2, CellKind::Code);
        nb.set_source(new, "z");
        assert!(nb.shift(new, -1));
        assert!(!nb.shift(md, -1));
        assert_eq!(nb.cells.iter().map(|c| c.uid).collect::<Vec<_>>(), vec![md, new, code]);
        assert!(nb.clear_outputs(Some(code)));
        assert!(nb.set_kind(md, CellKind::Code));
        assert!(nb.delete(new));
        let text = nb.serialize();
        let back = Notebook::parse(&text).unwrap();
        assert_eq!(back.cells.len(), 2);
        assert_eq!(back.cells[0].kind, CellKind::Code);
        assert_eq!(back.cells[1].source, "y = 2\n");
        assert!(back.cells[1].outputs.is_empty() && back.cells[1].execution_count.is_none());
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["cells"][1]["source"], json!(["y = 2\n"]));
        assert_eq!(v["cells"][1]["metadata"], json!({"tags": []}));
        // A new cell has Jupyter's fields (an id from nbformat 4.5).
        let mut nb = Notebook::parse(NB).unwrap();
        nb.insert(0, CellKind::Markdown);
        let v: serde_json::Value = serde_json::from_str(&nb.serialize()).unwrap();
        let keys: Vec<&String> = v["cells"][0].as_object().unwrap().keys().collect();
        assert_eq!(keys, ["cell_type", "id", "metadata", "source"]);
        assert_eq!(v["cells"][0]["id"].as_str().unwrap().len(), 8);
    }

    #[test]
    fn outputs_show_by_mime_and_kernel_messages_become_outputs() {
        let nb = Notebook::parse(NB).unwrap();
        let outs = &nb.cells[1].outputs;
        assert_eq!(shown(&outs[0]), vec![Shown::Text { text: "hi\n".into(), error: false }]);
        assert_eq!(shown(&outs[1]), vec![Shown::Image { b64: "iVBORw0KGgo=\n".into(), format: "png" }]);
        let mut o = vec![];
        add_output(&mut o, "stream", &json!({"name": "stdout", "text": "a\n"}));
        add_output(&mut o, "stream", &json!({"name": "stdout", "text": "b"}));
        add_output(&mut o, "execute_result", &json!({"data": {"text/plain": "42"}, "metadata": {}, "execution_count": 7}));
        add_output(&mut o, "error", &json!({"ename": "ValueError", "evalue": "bad", "traceback": ["\u{1b}[31mValueError\u{1b}[0m: bad"]}));
        assert_eq!(o.len(), 3);
        assert_eq!(o[0]["text"], json!(["a\n", "b"]));
        assert_eq!(o[1], json!({"data": {"text/plain": ["42"]}, "execution_count": 7, "metadata": {}, "output_type": "execute_result"}));
        assert_eq!(shown(&o[2]), vec![Shown::Text { text: "ValueError: bad".into(), error: true }]);
        assert_eq!(strip_ansi("\u{1b}[1;32mok\u{1b}[0m"), "ok");
        assert_eq!(html_text("<style>x{}</style><table><tr><th>a</th></tr><tr><td>1 &amp; 2</td></tr></table>"), "\ta\n\t1 & 2");
    }
}
