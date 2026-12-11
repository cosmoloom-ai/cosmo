//! A small, fast syntax colourer for the read-only code viewer: keywords
//! violet, functions blue, types teal, strings green, numbers orange,
//! comments fg-3 italic. Line based, with block-comment state carried from
//! line to line. Good enough to read code; not a parser.

use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Keyword,
    Function,
    Type,
    Str,
    Number,
    Comment,
}

const KEYWORDS: &[&str] = &[
    // Rust
    "as", "async", "await", "break", "const", "continue", "crate", "dyn", "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let", "loop",
    "match", "mod", "move", "mut", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "type", "unsafe", "use", "where",
    "while", "yield",
    // TS / JS / Go / Python / C-family
    "abstract", "case", "catch", "class", "def", "default", "defer", "delete", "do", "elif", "except", "export", "extends", "finally", "from", "func",
    "function", "go", "import", "interface", "lambda", "new", "nil", "None", "null", "package", "pass", "private", "protected", "public", "raise",
    "readonly", "switch", "this", "throw", "try", "typeof", "undefined", "var", "void", "with", "True", "False", "and", "or", "not", "is", "struct",
];

/// Comment syntax for a file name.
#[derive(Clone, Copy, Debug)]
pub struct Lang {
    line: &'static str,
    block: Option<(&'static str, &'static str)>,
    hash_comments: bool,
}

pub fn lang_for(path: &str) -> Option<Lang> {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let c_like = Lang { line: "//", block: Some(("/*", "*/")), hash_comments: false };
    match ext.as_str() {
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "go" | "c" | "h" | "cpp" | "hpp" | "cs" | "java" | "kt" | "swift" | "zig" | "dart" | "scala" | "css" | "scss" => Some(c_like),
        "py" | "sh" | "bash" | "rb" | "toml" | "yaml" | "yml" | "pl" | "r" | "ps1" => Some(Lang { line: "#", block: None, hash_comments: true }),
        "sql" | "lua" => Some(Lang { line: "--", block: None, hash_comments: false }),
        _ => None,
    }
}

/// Colour runs of one line. `in_block` carries an open block comment.
pub fn line(text: &str, lang: Option<Lang>, in_block: &mut bool) -> Vec<(Range<usize>, Kind)> {
    let Some(lang) = lang else { return vec![] };
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    if *in_block {
        let end = lang.block.and_then(|(_, close)| text.find(close).map(|e| e + close.len()));
        match end {
            Some(e) => {
                out.push((0..e, Kind::Comment));
                *in_block = false;
                i = e;
            }
            None => return vec![(0..text.len(), Kind::Comment)],
        }
    }
    while i < b.len() {
        let rest = &text[i..];
        if rest.starts_with(lang.line) || (lang.hash_comments && rest.starts_with('#')) {
            out.push((i..text.len(), Kind::Comment));
            break;
        }
        if let Some((open, close)) = lang.block
            && rest.starts_with(open)
        {
            match rest[open.len()..].find(close) {
                Some(e) => {
                    let end = i + open.len() + e + close.len();
                    out.push((i..end, Kind::Comment));
                    i = end;
                    continue;
                }
                None => {
                    out.push((i..text.len(), Kind::Comment));
                    *in_block = true;
                    break;
                }
            }
        }
        let c = b[i];
        if c == b'"' || c == b'\'' || c == b'`' {
            // A Rust lifetime ('a) is not a string; a char literal ('x') is.
            if c == b'\'' && lang.line == "//" {
                let mut j = i + 1;
                while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_') {
                    j += 1;
                }
                if j > i + 1 && b.get(j) != Some(&b'\'') {
                    i = j;
                    continue;
                }
            }
            let mut j = i + 1;
            while j < b.len() && b[j] != c {
                if b[j] == b'\\' {
                    j += 1;
                }
                j += 1;
            }
            let end = (j + 1).min(b.len());
            out.push((i..end, Kind::Str));
            i = end;
            continue;
        }
        if c.is_ascii_digit() {
            let mut j = i;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'.' || b[j] == b'_') {
                if b[j] == b'.' && b.get(j + 1).is_some_and(|n| !n.is_ascii_digit()) {
                    break;
                }
                j += 1;
            }
            let prev_ident = i > 0 && (b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_');
            if !prev_ident {
                out.push((i..j, Kind::Number));
            }
            i = j.max(i + 1);
            continue;
        }
        if c.is_ascii_alphabetic() || c == b'_' {
            let mut j = i;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_') {
                j += 1;
            }
            let word = &text[i..j];
            let next = text[j..].trim_start().chars().next();
            let kind = if KEYWORDS.contains(&word) {
                Some(Kind::Keyword)
            } else if next == Some('(') || (next == Some('!') && lang.line == "//") {
                Some(Kind::Function)
            } else if word.chars().next().is_some_and(|ch| ch.is_ascii_uppercase()) && word.len() > 1 {
                Some(Kind::Type)
            } else {
                None
            };
            if let Some(k) = kind {
                out.push((i..j, k));
            }
            i = j;
            continue;
        }
        // Advance one UTF-8 character.
        i += text[i..].chars().next().map_or(1, char::len_utf8);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(src: &str) -> Vec<(String, Kind)> {
        let mut st = false;
        line(src, lang_for("a.rs"), &mut st).into_iter().map(|(r, k)| (src[r].to_string(), k)).collect()
    }

    #[test]
    fn rust_line() {
        let k = kinds("let cols = (b.size.width / cell.width).floor() as u16; // grid");
        assert!(k.contains(&("let".into(), Kind::Keyword)));
        assert!(k.contains(&("floor".into(), Kind::Function)));
        assert!(k.contains(&("// grid".into(), Kind::Comment)));
    }

    #[test]
    fn strings_numbers_types_and_lifetimes() {
        let k = kinds("fn f<'a>(x: &'a Size) -> Vec<u8> { \"hi\".len() + 42 }");
        assert!(k.contains(&("\"hi\"".into(), Kind::Str)));
        assert!(k.contains(&("42".into(), Kind::Number)));
        assert!(k.contains(&("Size".into(), Kind::Type)));
        assert!(!k.iter().any(|(t, _)| t.starts_with("'a>")));
    }

    #[test]
    fn block_comments_span_lines() {
        let mut st = false;
        let l = lang_for("x.ts");
        assert_eq!(line("a /* start", l, &mut st).last().map(|r| r.1), Some(Kind::Comment));
        assert!(st);
        assert_eq!(line("still", l, &mut st), vec![(0..5, Kind::Comment)]);
        let v = line("end */ let x", l, &mut st);
        assert!(!st);
        assert_eq!(v[0], (0..6, Kind::Comment));
    }

    #[test]
    fn unknown_files_are_plain() {
        let mut st = false;
        assert!(line("anything", lang_for("README"), &mut st).is_empty());
    }
}
