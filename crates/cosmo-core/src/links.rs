//! Links in terminal text, after Ghostty's link pattern:
//! URLs with a scheme, and file paths with an optional place in the file
//! (`src/main.rs:42`, `:42:7`, `:3-9`, `#L12`, `#L12-L20`). A path counts
//! only when it exists, relative paths against the terminal's folder.
//!
//! Ghostty's pattern needs look-around, which the `regex` crate lacks, so
//! the same rules are a small scanner here: the run of link characters
//! around the pointer, a scheme anywhere in it starts a URL, otherwise a
//! path when it is rooted (`/`, `./`, `../`, `~/`, `$VAR/`, `C:\`) or has a
//! folder with a dot after it (`src/lib.rs`); trailing `.` `,` `:` and
//! unbalanced brackets are not part of it. Bare file names count too,
//! with a line (`main.rs:42`), which resolve against the folder.

use std::ops::Range;
use std::path::{Path, PathBuf};

const SCHEMES: &[&str] = &[
    "https://", "http://", "mailto:", "ftp://", "file:", "ssh://", "ssh:", "git://", "tel:", "magnet:", "ipfs://", "ipns://", "gemini://", "gopher://", "news:", "cursor://", "vscode://",
];

/// What a link opens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Url(String),
    /// A file that exists, and the line (and column) the link names.
    File { path: PathBuf, line: Option<u32>, column: Option<u32> },
    /// A Cosmo task or session id (`t-…`, `r-…`; clickable task
    /// ids): the app opens that task's or worker's session.
    Id(String),
}

/// A Cosmo task or session id at byte `at` (`t-` or `r-` and at least six
/// lowercase letters or digits, as `model::new_id` makes them), standing
/// alone (not inside a word or path).
pub fn find_id(text: &str, at: usize) -> Option<Range<usize>> {
    if at >= text.len() || !text.is_char_boundary(at) {
        return None;
    }
    let part = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    if !text[at..].chars().next().is_some_and(part) {
        return None;
    }
    let start = text[..at].char_indices().rev().find(|(_, c)| !part(*c)).map_or(0, |(i, c)| i + c.len_utf8());
    let end = text[at..].char_indices().find(|(_, c)| !part(*c)).map_or(text.len(), |(i, _)| at + i);
    let before = text[..start].chars().next_back();
    let after = text[end..].chars().next();
    if before.is_some_and(|c| c.is_alphanumeric() || "/\\._".contains(c)) || after.is_some_and(|c| c.is_alphanumeric() || "/\\_".contains(c)) {
        return None;
    }
    let token = &text[start..end];
    let rest = token.strip_prefix("t-").or_else(|| token.strip_prefix("r-"))?;
    (rest.len() >= 6 && rest.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()) && rest.chars().any(|c| c.is_ascii_digit())).then_some(start..end)
}

/// A link of any kind at `at`: a URL or path ([`find`]), else an id ([`find_id`]).
pub fn find_any(text: &str, at: usize) -> Option<Range<usize>> {
    find(text, at).or_else(|| find_id(text, at))
}

/// Whether `text` is a whole task or session id.
pub fn is_id(text: &str) -> bool {
    find_id(text, 0).is_some_and(|r| r == (0..text.len()))
}

/// Characters a link may hold (Ghostty's `[\w\-.~:/?#@!$&*+,;=%]`, brackets,
/// and `\` for Windows paths).
fn link_char(c: char) -> bool {
    c.is_alphanumeric() || "-._~:/?#@!$&*+,;=%()[]\\'".contains(c)
}

/// The link in `text` that covers byte `at` (a URL or a path-shaped run; a
/// path still has to [`resolve`] to count).
pub fn find(text: &str, at: usize) -> Option<Range<usize>> {
    if at >= text.len() || !text.is_char_boundary(at) {
        return None;
    }
    if !text[at..].chars().next().is_some_and(link_char) {
        return None;
    }
    let start = text[..at].char_indices().rev().find(|(_, c)| !link_char(*c)).map_or(0, |(i, c)| i + c.len_utf8());
    let end = text[at..].char_indices().find(|(_, c)| !link_char(*c)).map_or(text.len(), |(i, _)| at + i);
    let token = &text[start..end];
    // A URL starts at its scheme (not inside a word: `xhttp://` is not one).
    let scheme = SCHEMES.iter().filter_map(|s| find_ci(token, s)).filter(|&i| i == 0 || !token[..i].chars().next_back().is_some_and(char::is_alphanumeric)).min();
    let (from, url) = match scheme {
        Some(i) => (start + i, true),
        None => (start, false),
    };
    let mut range = from..end;
    if !url {
        // Quotes and brackets in front of a path are not part of it.
        while range.start < range.end && text[range.start..].starts_with(['(', '[', '\'']) {
            range.start += 1;
        }
    }
    trim_link(text, &mut range, url);
    if !url {
        if !path_like(&text[range.clone()]) {
            return None;
        }
    } else if range.len() <= SCHEMES.iter().find(|s| text[range.clone()].to_ascii_lowercase().starts_with(*s)).map_or(0, |s| s.len()) {
        return None;
    }
    (range.start <= at && at < range.end).then_some(range)
}

fn find_ci(hay: &str, needle: &str) -> Option<usize> {
    hay.to_ascii_lowercase().find(needle)
}

/// Drop what follows a link in prose: `.` `,` `;` `!` `?` `'`, a `:` not
/// followed by digits, and a closing bracket without its opening one.
fn trim_link(text: &str, range: &mut Range<usize>, url: bool) {
    loop {
        let s = &text[range.clone()];
        let Some(last) = s.chars().next_back() else { return };
        let drop = match last {
            '.' | ',' | ';' | '!' | '?' | '\'' | ':' => true,
            ')' => s.matches('(').count() < s.matches(')').count(),
            ']' => s.matches('[').count() < s.matches(']').count(),
            '(' | '[' => true,
            '#' if !url => true,
            _ => false,
        };
        if !drop {
            return;
        }
        range.end -= last.len_utf8();
    }
}

/// A run that names a file: rooted, a folder with a dotted name after it,
/// or a dotted file name with a line (`main.rs:42`).
fn path_like(s: &str) -> bool {
    if s.is_empty() || s.contains("://") {
        return false;
    }
    let rooted = s.starts_with('/') && !s.starts_with("//")
        || s.starts_with("./")
        || s.starts_with("../")
        || s.starts_with("~/")
        || s.starts_with(".\\")
        || s.starts_with("..\\")
        || s.starts_with('$') && s.contains('/')
        || drive(s);
    if rooted {
        return s.len() > 1;
    }
    let bare = without_place(s).0;
    let first = bare.chars().next().is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '.');
    let dotted = bare.rsplit(['/', '\\']).next().is_some_and(|name| name.contains('.') && !name.ends_with('.'));
    if bare.contains('/') || bare.contains('\\') {
        return first && dotted;
    }
    // A bare file name only with a place in it (`main.rs:42`).
    first && dotted && bare.len() < s.len()
}

fn drive(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() > 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

fn number(s: &str) -> Option<u32> {
    (!s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())).then(|| s.parse().ok()).flatten().filter(|n| *n > 0)
}

/// `5`, `5-12` or `5-L12`: the first line of a range.
fn line_range(s: &str) -> Option<u32> {
    let (start, end) = s.split_once('-').unwrap_or((s, "1"));
    number(end.strip_prefix('L').unwrap_or(end))?;
    number(start)
}

/// The path and the place after it: `a.rs:12:4` → (`a.rs`, 12, 4),
/// `a.rs:3-9` and `a.rs#L3-L9` → (`a.rs`, 3), `a.rs:` → (`a.rs`).
pub fn without_place(s: &str) -> (&str, Option<u32>, Option<u32>) {
    let s = s.strip_suffix('.').unwrap_or(s);
    if let Some((head, lines)) = s.rsplit_once("#L")
        && let Some(line) = line_range(lines)
    {
        return (head, Some(line), None);
    }
    if let Some((head, tail)) = s.rsplit_once(':')
        && tail.contains('-')
        && let Some(line) = line_range(tail)
    {
        return (head, Some(line), None);
    }
    // `:line:col`, `:line`; never the `:` of a Windows drive.
    let mut parts: Vec<u32> = Vec::new();
    let mut bare = s;
    for _ in 0..2 {
        match bare.rsplit_once(':') {
            Some((head, n)) if number(n).is_some() && !(head.len() == 1 && head.as_bytes()[0].is_ascii_alphabetic()) => {
                parts.insert(0, number(n).unwrap_or(1));
                bare = head;
            }
            _ => break,
        }
    }
    (bare, parts.first().copied(), parts.get(1).copied())
}

/// What `link` opens: a URL (any scheme) as it is, a `file://` URL or a path
/// as the file it names when that exists (relative to `cwd`). `None` for a
/// path that names nothing here.
pub fn resolve(link: &str, cwd: Option<&Path>) -> Option<Target> {
    let lower = link.to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("file://").map(|_| &link[7..]) {
        let rest = rest.strip_prefix("localhost").unwrap_or(rest);
        let path = rest.split(['?', '#']).next().unwrap_or(rest);
        let decoded = percent_decode(path)?;
        // `/C:/Users/...` names `C:\Users\...`.
        let file = if cfg!(windows) && drive(decoded.get(1..).unwrap_or_default()) { PathBuf::from(&decoded[1..]) } else { PathBuf::from(&decoded) };
        return file.exists().then_some(Target::File { path: file, line: None, column: None }).or(Some(Target::Url(link.to_string())));
    }
    if SCHEMES.iter().any(|s| lower.starts_with(s)) {
        return Some(Target::Url(link.to_string()));
    }
    let (bare, line, column) = without_place(link);
    let expanded = expand(bare, cwd)?;
    // Windows ignores a trailing period when checking a path.
    if expanded.exists() && !(cfg!(windows) && bare.ends_with('.')) {
        return Some(Target::File { path: expanded, line, column });
    }
    None
}

fn expand(path: &str, cwd: Option<&Path>) -> Option<PathBuf> {
    let p = if let Some(rest) = path.strip_prefix("~/") {
        crate::term_settings::home()?.join(rest)
    } else if let Some(var) = path.strip_prefix('$') {
        let (name, rest) = var.split_once('/').unwrap_or((var, ""));
        let base = match name {
            "PWD" => cwd?.to_path_buf(),
            "HOME" => crate::term_settings::home()?,
            _ => PathBuf::from(std::env::var_os(name)?),
        };
        base.join(rest)
    } else {
        PathBuf::from(path)
    };
    Some(if p.is_absolute() { p } else { cwd?.join(p) })
}

/// `%xx` escapes decoded (`None`: not valid UTF-8 afterwards, or a broken escape).
pub fn percent_decode(s: &str) -> Option<String> {
    let mut out = Vec::with_capacity(s.len());
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            out.push(u8::from_str_radix(s.get(i + 1..i + 3)?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The text of a `file://` URL in a terminal's OSC 7 report (`file://host/path`),
/// or a bare path (OSC 9 / 1337): the folder it names.
pub fn pwd_path(raw: &str) -> Option<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let path = match raw.strip_prefix("file://") {
        Some(rest) => {
            let at = rest.find('/')?;
            percent_decode(&rest[at..])?
        }
        None => raw.to_string(),
    };
    let path = if cfg!(windows) && drive(path.get(1..).unwrap_or_default()) { path[1..].to_string() } else { path };
    let p = PathBuf::from(path);
    p.is_dir().then_some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(text: &str, needle: &str) -> Option<String> {
        let i = text.find(needle).unwrap();
        find(text, i).map(|r| text[r].to_string())
    }

    #[test]
    fn urls_end_where_prose_does() {
        assert_eq!(at("see https://example.com/a?b=1.", "example").as_deref(), Some("https://example.com/a?b=1"));
        assert_eq!(at("(https://en.wikipedia.org/wiki/Rust_(language)) ok", "wiki").as_deref(), Some("https://en.wikipedia.org/wiki/Rust_(language)"));
        assert_eq!(at("(see https://x.dev/docs)", "x.dev").as_deref(), Some("https://x.dev/docs"));
        assert_eq!(at("\"http://localhost:3000\",", "local").as_deref(), Some("http://localhost:3000"));
        assert_eq!(at("mailto:me@x.org!", "me@").as_deref(), Some("mailto:me@x.org"));
        assert_eq!(at("just words here", "words"), None);
        assert_eq!(at("https:// alone", "https"), None);
        // The scheme starts the URL, not the word before it.
        assert_eq!(at("url=https://a.io/x", "a.io").as_deref(), Some("https://a.io/x"));
    }

    #[test]
    fn paths_and_their_places() {
        assert_eq!(at("error at src/main.rs:42:7: oops", "main").as_deref(), Some("src/main.rs:42:7"));
        assert_eq!(at("open ./a/b.txt.", "b.txt").as_deref(), Some("./a/b.txt"));
        assert_eq!(at("in main.rs:42 here", "main").as_deref(), Some("main.rs:42"));
        assert_eq!(at("see main.rs here", "main"), None, "a bare name needs a line");
        assert_eq!(at("C:\\work\\app\\lib.rs:9", "lib").as_deref(), Some("C:\\work\\app\\lib.rs:9"));
        assert_eq!(at("[docs/guide.md#L12-L20]", "guide").as_deref(), Some("docs/guide.md#L12-L20"));
        assert_eq!(at("v1.2 and e.g. this", "v1"), None);
        assert_eq!(without_place("a.rs:12:4"), ("a.rs", Some(12), Some(4)));
        assert_eq!(without_place("a.rs:3-9"), ("a.rs", Some(3), None));
        assert_eq!(without_place("a.rs#L5-L8"), ("a.rs", Some(5), None));
        assert_eq!(without_place("C:\\x\\a.rs"), ("C:\\x\\a.rs", None, None));
        assert_eq!(without_place("C:7"), ("C:7", None, None), "a drive letter is not a file");
    }

    #[test]
    fn task_and_session_ids_stand_alone() {
        let id = |text: &str, needle: &str| find_any(text, text.find(needle).unwrap()).map(|r| text[r].to_string());
        assert_eq!(id("worker r-mxghy4a21q is done", "mxg").as_deref(), Some("r-mxghy4a21q"));
        assert_eq!(id("task t-mx1abc9 (Fix login)", "t-").as_deref(), Some("t-mx1abc9"));
        assert_eq!(id("a.t-mx1abc9", "mx1"), None, "inside a path or name");
        assert_eq!(id("see t-shirt-sizes", "shirt"), None);
        assert_eq!(id("r-abc", "abc"), None, "too short");
        assert!(is_id("r-mxghy4a21q") && !is_id("r-mxghy4a21q.log") && !is_id("hello"));
    }

    #[test]
    fn paths_resolve_only_when_they_exist() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-links"));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src").join("main.rs"), "fn main() {}\n").unwrap();
        let file = dir.join("src").join("main.rs");
        assert_eq!(resolve("src/main.rs:42:7", Some(&dir)), Some(Target::File { path: file.clone(), line: Some(42), column: Some(7) }));
        assert_eq!(resolve("./src/main.rs#L3", Some(&dir)), Some(Target::File { path: dir.join("./src/main.rs"), line: Some(3), column: None }));
        assert_eq!(resolve("src/nope.rs:1", Some(&dir)), None);
        assert_eq!(resolve("src/main.rs", None), None, "relative needs a folder");
        let abs = file.display().to_string();
        assert_eq!(resolve(&format!("{abs}:5"), None), Some(Target::File { path: file.clone(), line: Some(5), column: None }));
        assert_eq!(resolve("https://x.io", None), Some(Target::Url("https://x.io".into())));
        let url = if cfg!(windows) { format!("file:///{}", abs.replace('\\', "/")) } else { format!("file://{abs}") };
        assert!(matches!(resolve(&url, None), Some(Target::File { .. })), "{url}");
        assert_eq!(pwd_path(&dir.display().to_string()), Some(dir.clone()));
        let osc7 = if cfg!(windows) { format!("file://host/{}", dir.display().to_string().replace('\\', "/")) } else { format!("file://host{}", dir.display()) };
        assert!(pwd_path(&osc7).is_some_and(|p| p.is_dir()), "{osc7}");
        assert_eq!(pwd_path(""), None);
        std::fs::remove_dir_all(&dir).ok();
    }
}
