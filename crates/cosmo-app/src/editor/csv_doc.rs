//! CSV / TSV table editing (`editor/csv/document`: csv-text-document,
//! csv-text-cell-edits, csv-serialization): the file's records with their
//! source text, so an edit rewrites only the records it changed. Unchanged
//! records keep their bytes; a changed record keeps the original token
//! (quoting included) of every cell whose value is the same, quotes the
//! cells that were quoted, and quotes new values only when they need it.
//! Line endings, a BOM and the final newline stay as they were.

/// One record (row) of the table.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Row {
    pub cells: Vec<String>,
    /// The record as read: its text (`None` once its columns were moved,
    /// inserted or deleted), values and raw tokens.
    src: Option<Src>,
    /// The line ending after it (`""` for a last record without one).
    eol: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Src {
    text: Option<String>,
    cells: Vec<String>,
    tokens: Vec<String>,
}

/// A delimited text file as records.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CsvDoc {
    pub delim: char,
    pub rows: Vec<Row>,
    bom: bool,
    /// The text ended with a line break (an empty text counts as one).
    trailing_newline: bool,
}

impl CsvDoc {
    /// Read delimited text (RFC 4180 quoting: `""` inside quotes is a quote;
    /// line breaks inside quotes stay in the cell).
    pub fn parse(text: &str, delim: char) -> CsvDoc {
        let bom = text.starts_with('\u{feff}');
        let body = text.strip_prefix('\u{feff}').unwrap_or(text);
        let mut rows = Vec::new();
        let mut i = 0;
        while i < body.len() {
            let start = i;
            let mut cells = Vec::new();
            let mut tokens = Vec::new();
            let mut cell = String::new();
            let mut tok_start = i;
            let mut in_quotes = false;
            let mut end = body.len();
            let mut eol = "";
            let mut next = body.len();
            let mut it = body[i..].char_indices().map(|(o, c)| (o + i, c)).peekable();
            while let Some((pos, c)) = it.next() {
                if in_quotes {
                    if c == '"' {
                        if it.peek().map(|(_, n)| *n) == Some('"') {
                            cell.push('"');
                            it.next();
                        } else {
                            in_quotes = false;
                        }
                    } else {
                        cell.push(c);
                    }
                    continue;
                }
                match c {
                    '"' if cell.is_empty() && pos == tok_start => in_quotes = true,
                    c if c == delim => {
                        cells.push(std::mem::take(&mut cell));
                        tokens.push(body[tok_start..pos].to_string());
                        tok_start = pos + c.len_utf8();
                    }
                    '\r' if it.peek().map(|(_, n)| *n) == Some('\n') => {
                        end = pos;
                        eol = "\r\n";
                        next = pos + 2;
                        break;
                    }
                    '\n' => {
                        end = pos;
                        eol = "\n";
                        next = pos + 1;
                        break;
                    }
                    '\r' => {}
                    c => cell.push(c),
                }
            }
            cells.push(cell);
            tokens.push(body[tok_start..end].to_string());
            rows.push(Row { cells: cells.clone(), src: Some(Src { text: Some(body[start..end].to_string()), cells, tokens }), eol: eol.to_string() });
            i = next;
        }
        CsvDoc { delim, rows, bom, trailing_newline: body.is_empty() || body.ends_with('\n') }
    }

    /// The widest row's cell count.
    pub fn columns(&self) -> usize {
        self.rows.iter().map(|r| r.cells.len()).max().unwrap_or(0)
    }

    /// The values of every row (the table view).
    pub fn values(&self) -> Vec<Vec<String>> {
        self.rows.iter().map(|r| r.cells.clone()).collect()
    }

    /// The text: changed records serialized, the rest as they were read.
    pub fn serialize(&self) -> String {
        let default_eol = self.rows.iter().map(|r| r.eol.as_str()).find(|e| !e.is_empty()).unwrap_or("\n");
        let mut out = String::new();
        if self.bom {
            out.push('\u{feff}');
        }
        let n = self.rows.len();
        for (i, row) in self.rows.iter().enumerate() {
            match &row.src {
                Some(Src { text: Some(text), cells, .. }) if *cells == row.cells => out.push_str(text),
                Some(src) => out.push_str(&serialize_record(&row.cells, self.delim, &src.cells, &src.tokens)),
                None => out.push_str(&serialize_record(&row.cells, self.delim, &[], &[])),
            }
            if i + 1 < n || self.trailing_newline {
                out.push_str(if row.eol.is_empty() { default_eol } else { &row.eol });
            }
        }
        out
    }

    /// Set a cell (a short row grows to reach it).
    pub fn set_cell(&mut self, row: usize, col: usize, value: &str) -> bool {
        let Some(r) = self.rows.get_mut(row) else { return false };
        if r.cells.get(col).map(String::as_str) == Some(value) {
            return false;
        }
        if value.is_empty() && col >= r.cells.len() {
            return false;
        }
        while r.cells.len() <= col {
            r.cells.push(String::new());
        }
        r.cells[col] = value.to_string();
        true
    }

    /// A blank row at `at` (Insert row above / below).
    pub fn insert_row(&mut self, at: usize) {
        let at = at.min(self.rows.len());
        let cells = vec![String::new(); self.columns().max(1)];
        self.rows.insert(at, Row { cells, src: None, eol: String::new() });
    }

    pub fn delete_row(&mut self, row: usize) -> bool {
        if row >= self.rows.len() {
            return false;
        }
        let removed = self.rows.remove(row);
        // The last record keeps the file's ending.
        if row == self.rows.len()
            && let Some(last) = self.rows.last_mut()
            && last.eol.is_empty()
        {
            last.eol = removed.eol;
        }
        true
    }

    /// A column at `at`; the header row gets `label` ("Column n").
    pub fn insert_column(&mut self, at: usize, label: &str) {
        for (i, r) in self.rows.iter_mut().enumerate() {
            if i == 0 {
                while r.cells.len() < at {
                    r.cells.push(String::new());
                }
            }
            if at <= r.cells.len() {
                r.cells.insert(at, if i == 0 { label.to_string() } else { String::new() });
            }
            if let Some(src) = r.src.as_mut() {
                src.text = None;
                if at <= src.cells.len() {
                    src.cells.insert(at, String::new());
                    src.tokens.insert(at, String::new());
                }
            }
        }
    }

    pub fn delete_column(&mut self, col: usize) -> bool {
        if col >= self.columns() {
            return false;
        }
        for r in &mut self.rows {
            if col < r.cells.len() {
                r.cells.remove(col);
                // A record needs a field.
                if r.cells.is_empty() {
                    r.cells.push(String::new());
                }
            }
            if let Some(src) = r.src.as_mut() {
                src.text = None;
                if col < src.cells.len() {
                    src.cells.remove(col);
                    src.tokens.remove(col);
                }
            }
        }
        true
    }

    /// Swap a column with its neighbour (Move column left / right).
    pub fn move_column(&mut self, from: usize, to: usize) -> bool {
        let cols = self.columns();
        if from >= cols || to >= cols || from == to {
            return false;
        }
        let (a, b) = (from.min(to), from.max(to));
        for r in &mut self.rows {
            if r.cells.len() <= b {
                r.cells.resize(b + 1, String::new());
            }
            r.cells.swap(a, b);
            if let Some(src) = r.src.as_mut() {
                src.text = None;
                if src.cells.len() > b {
                    src.cells.swap(a, b);
                    src.tokens.swap(a, b);
                } else {
                    // Its tokens no longer line up: serialize afresh.
                    src.cells.clear();
                    src.tokens.clear();
                }
            }
        }
        true
    }
}

/// Quoted when it was, or when it holds a quote,
/// a line break, the delimiter or starts with a BOM.
pub fn serialize_cell(value: &str, delim: char, quoted: bool) -> String {
    if quoted || value.contains(['"', '\r', '\n']) || value.contains(delim) || value.starts_with('\u{feff}') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn valid_token(token: &str) -> bool {
    if let Some(inner) = token.strip_prefix('"') {
        let Some(inner) = inner.strip_suffix('"') else { return false };
        // Quotes inside come in pairs.
        let mut chars = inner.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '"' && chars.next() != Some('"') {
                return false;
            }
        }
        true
    } else {
        !token.contains(['"', '\r', '\n'])
    }
}

/// Unchanged cells keep their token.
pub fn serialize_record(values: &[String], delim: char, original: &[String], tokens: &[String]) -> String {
    let quote_single = |v: &str| values.len() == 1 && (v.is_empty() || v.contains([',', ';', '\t']));
    values
        .iter()
        .enumerate()
        .map(|(i, v)| {
            let token = tokens.get(i).map(String::as_str);
            let was_quoted = token.is_some_and(|t| t.starts_with('"'));
            if let Some(tok) = token
                && original.get(i) == Some(v)
                && valid_token(tok)
                && (was_quoted || !quote_single(v))
            {
                return tok.to_string();
            }
            serialize_cell(v, delim, was_quoted || quote_single(v))
        })
        .collect::<Vec<_>>()
        .join(&delim.to_string())
}

#[cfg(test)]
mod tests {
    use super::{CsvDoc, serialize_cell};

    #[test]
    fn unchanged_text_round_trips() {
        for text in ["a,b\n1,2\n", "a,b\r\n\"x, y\",\"say \"\"hi\"\"\"\r\n", "a;b\n\n\"multi\nline\";2", "", "\u{feff}h\tx\n1\t2\n", "x\n\n"] {
            let delim = if text.contains('\t') {
                '\t'
            } else if text.contains(';') {
                ';'
            } else {
                ','
            };
            assert_eq!(CsvDoc::parse(text, delim).serialize(), text, "{text:?}");
        }
        let doc = CsvDoc::parse("a,b\n\"x, y\",2\n", ',');
        assert_eq!(doc.values(), vec![vec!["a", "b"], vec!["x, y", "2"]]);
    }

    #[test]
    fn editing_a_cell_rewrites_only_its_record_and_keeps_quoting() {
        let text = "name,note\r\n\"Ann\",\"hi\"\r\nBob,plain\r\nCy,'z'\r\n";
        let mut doc = CsvDoc::parse(text, ',');
        assert!(doc.set_cell(1, 1, "a, b"));
        assert!(doc.set_cell(2, 1, "say \"x\""));
        assert!(!doc.set_cell(3, 0, "Cy"));
        assert_eq!(doc.serialize(), "name,note\r\n\"Ann\",\"a, b\"\r\nBob,\"say \"\"x\"\"\"\r\nCy,'z'\r\n");
        // A quoted cell stays quoted even when it no longer needs it.
        let mut doc = CsvDoc::parse("\"a\",b\n", ',');
        doc.set_cell(0, 0, "c");
        doc.set_cell(0, 1, "d");
        assert_eq!(doc.serialize(), "\"c\",d\n");
        // Tabs and semicolons are delimiters too; no final newline stays so.
        let mut doc = CsvDoc::parse("a\tb\n1\t2", '\t');
        doc.set_cell(1, 1, "x\ty");
        assert_eq!(doc.serialize(), "a\tb\n1\t\"x\ty\"");
        assert_eq!(serialize_cell("1;2", ';', false), "\"1;2\"");
        assert_eq!(serialize_cell("1;2", ',', false), "1;2");
    }

    #[test]
    fn rows_and_columns_are_added_removed_and_moved() {
        let mut doc = CsvDoc::parse("a,b\n1,\"2\"\n", ',');
        doc.insert_row(2);
        doc.set_cell(2, 0, "3");
        assert_eq!(doc.serialize(), "a,b\n1,\"2\"\n3,\n");
        doc.insert_column(1, "Column 3");
        assert_eq!(doc.serialize(), "a,Column 3,b\n1,,\"2\"\n3,,\n");
        assert!(doc.move_column(1, 2));
        assert_eq!(doc.serialize(), "a,b,Column 3\n1,\"2\",\n3,,\n");
        assert!(doc.delete_column(2));
        assert!(doc.delete_row(1));
        assert_eq!(doc.serialize(), "a,b\n3,\n");
        // Deleting the last record of a file without a final newline.
        let mut doc = CsvDoc::parse("a\nb", ',');
        doc.delete_row(1);
        assert_eq!(doc.serialize(), "a");
        // A single empty field is written as "" so the row is not a blank line.
        let mut doc = CsvDoc::parse("a\nb\n", ',');
        doc.set_cell(1, 0, "");
        assert_eq!(doc.serialize(), "a\n\"\"\n");
    }
}
