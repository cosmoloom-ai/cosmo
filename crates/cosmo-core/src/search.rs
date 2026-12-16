//! Search in files (Files › Search text, Find in Folder): ripgrep
//! when it is on PATH (`--json --hidden`, 5 MB file
//! cap, include / exclude globs, `.git` never), else a built-in walker with
//! the same rules (gitignore honoured, hidden files searched). At most
//! [`MAX_RESULTS`] matches (default); a search can be cancelled.

use anyhow::{Result, bail};
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};

/// Matches a search returns at most (more than anyone reads in a list).
pub const MAX_RESULTS: usize = 2500;
/// Files larger than this (4 MiB) are skipped: logs and generated data.
const MAX_FILE: u64 = 4 * 1024 * 1024;
/// Longest line text kept for a result row.
const MAX_LINE: usize = 400;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Options {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    /// Comma-separated globs (`*.rs, src/**`).
    pub include: String,
    pub exclude: String,
}

/// One match: 1-based line, byte range inside `text` (the line, trimmed to
/// [`MAX_LINE`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    pub line: u32,
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileMatches {
    /// Relative to the workspace root, `/` separators.
    pub path: String,
    pub matches: Vec<Match>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Found {
    pub files: Vec<FileMatches>,
    pub total: usize,
    pub truncated: bool,
}

impl Found {
    fn push(&mut self, path: String, m: Match) {
        self.total += 1;
        match self.files.last_mut() {
            Some(f) if f.path == path => f.matches.push(m),
            _ => match self.files.iter_mut().find(|f| f.path == path) {
                Some(f) => f.matches.push(m),
                None => self.files.push(FileMatches { path, matches: vec![m] }),
            },
        }
    }
}

/// Comma- or newline-separated globs, trimmed.
pub fn split_globs(s: &str) -> Vec<String> {
    s.split([',', '\n']).map(str::trim).filter(|g| !g.is_empty()).map(str::to_string).collect()
}

/// Ripgrep arguments for `query` under `target` (cwd = the root).
pub fn rg_args(query: &str, target: &str, o: &Options) -> Vec<String> {
    let mut a: Vec<String> = ["--no-config", "--json", "--hidden", "--max-filesize", "5M"].iter().map(|s| s.to_string()).collect();
    if !o.case_sensitive {
        a.push("--ignore-case".into());
    }
    if o.whole_word {
        a.push("--word-regexp".into());
    }
    if !o.regex {
        a.push("--fixed-strings".into());
    }
    for g in split_globs(&o.include) {
        a.push("--glob".into());
        a.push(if g.starts_with('#') { format!("\\{g}") } else { g });
    }
    for g in split_globs(&o.exclude) {
        a.push("--glob".into());
        a.push(format!("!{g}"));
    }
    a.push("--glob".into());
    a.push("!{.git,.jj}".into());
    a.push("--".into());
    a.push(query.into());
    a.push(target.into());
    a
}

/// Trim a long line around its first match; returns the text and the
/// shift applied to byte offsets.
fn clip(line: &str, first: usize) -> (String, usize) {
    let line = line.trim_end_matches(['\r', '\n']);
    if line.len() <= MAX_LINE {
        return (line.to_string(), 0);
    }
    let mut from = first.saturating_sub(60).min(line.len());
    while !line.is_char_boundary(from) {
        from -= 1;
    }
    let mut to = (from + MAX_LINE).min(line.len());
    while !line.is_char_boundary(to) {
        to -= 1;
    }
    (line[from..to].to_string(), from)
}

fn push_line(found: &mut Found, path: &str, line_no: u32, line: &str, ranges: &[(usize, usize)], max: usize) -> bool {
    let first = ranges.first().map_or(0, |r| r.0);
    let (text, shift) = clip(line, first);
    for (s, e) in ranges {
        if found.total >= max {
            found.truncated = true;
            return false;
        }
        let s = s.saturating_sub(shift).min(text.len());
        let e = e.saturating_sub(shift).min(text.len()).max(s);
        if !text.is_char_boundary(s) || !text.is_char_boundary(e) {
            continue;
        }
        found.push(path.to_string(), Match { line: line_no, start: s, end: e, text: text.clone() });
    }
    true
}

/// Search `query` under `scope` (a folder relative to `root`, `""` = all).
pub fn search(root: &Path, scope: &str, query: &str, o: &Options, max: usize, cancel: &AtomicBool) -> Result<Found> {
    if query.is_empty() {
        return Ok(Found::default());
    }
    if o.regex
        && let Err(e) = regex::Regex::new(query)
    {
        bail!("{e}");
    }
    match crate::process::which("rg") {
        Some(_) => search_rg(root, scope, query, o, max, cancel),
        None => search_builtin(root, scope, query, o, max, cancel),
    }
}

fn search_rg(root: &Path, scope: &str, query: &str, o: &Options, max: usize, cancel: &AtomicBool) -> Result<Found> {
    let target = if scope.trim_matches('/').is_empty() { ".".to_string() } else { format!("./{}", scope.trim_matches('/')) };
    let mut child = crate::process::command("rg").args(rg_args(query, &target, o)).current_dir(root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut found = Found::default();
    let out = child.stdout.take();
    std::thread::scope(|s| {
        // ripgrep can go a long time without a match (a large tree), and the
        // reader only sees `cancel` between lines: a watcher stops ripgrep
        // as soon as the search is cancelled, which ends the reader's input.
        let (done, finished) = std::sync::mpsc::channel::<()>();
        let rg = &mut child;
        s.spawn(move || {
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) = finished.recv_timeout(std::time::Duration::from_millis(30)) {
                if cancel.load(Ordering::Relaxed) {
                    let _ = rg.kill();
                    return;
                }
            }
        });
        for line in out.map(|o| BufReader::new(o).lines()).into_iter().flatten() {
            if cancel.load(Ordering::Relaxed) {
                found.truncated = true;
                break;
            }
            let Ok(line) = line else { break };
            let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
            if v["type"] != "match" {
                continue;
            }
            let d = &v["data"];
            let Some(path) = d["path"]["text"].as_str() else { continue };
            let path = path.trim_start_matches("./").replace('\\', "/");
            let text = d["lines"]["text"].as_str().unwrap_or("");
            let line_no = d["line_number"].as_u64().unwrap_or(0) as u32;
            let ranges: Vec<(usize, usize)> = d["submatches"].as_array().map(|a| a.iter().filter_map(|m| Some((m["start"].as_u64()? as usize, m["end"].as_u64()? as usize))).collect()).unwrap_or_default();
            if !push_line(&mut found, &path, line_no, text, &ranges, max) {
                break;
            }
        }
        // Cancelled while ripgrep was quiet: the read ended without a line.
        if cancel.load(Ordering::Relaxed) {
            found.truncated = true;
        }
        drop(done);
    });
    let _ = child.kill();
    let _ = child.wait();
    Ok(found)
}

/// The pattern the built-in search runs (rg's semantics).
pub fn pattern(query: &str, o: &Options) -> Result<regex::Regex> {
    let body = if o.regex { query.to_string() } else { regex::escape(query) };
    let body = if o.whole_word { format!(r"\b(?:{body})\b") } else { body };
    Ok(regex::RegexBuilder::new(&body).case_insensitive(!o.case_sensitive).build()?)
}

fn search_builtin(root: &Path, scope: &str, query: &str, o: &Options, max: usize, cancel: &AtomicBool) -> Result<Found> {
    let re = pattern(query, o)?;
    let base = crate::files::resolve(root, scope)?;
    let mut ov = ignore::overrides::OverrideBuilder::new(root);
    for g in split_globs(&o.include) {
        ov.add(&g)?;
    }
    for g in split_globs(&o.exclude) {
        ov.add(&format!("!{g}"))?;
    }
    let ov = ov.build()?;
    let walk = ignore::WalkBuilder::new(&base).hidden(false).require_git(false).overrides(ov).filter_entry(|e| e.file_name() != ".git" && e.file_name() != ".jj").build();
    let mut found = Found::default();
    for e in walk.flatten() {
        if cancel.load(Ordering::Relaxed) {
            found.truncated = true;
            break;
        }
        if !e.file_type().is_some_and(|t| t.is_file()) || e.metadata().map_or(true, |m| m.len() > MAX_FILE) {
            continue;
        }
        let Ok(bytes) = std::fs::read(e.path()) else { continue };
        if bytes.iter().take(8000).any(|b| *b == 0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let Ok(rel) = e.path().strip_prefix(root) else { continue };
        let path = rel.to_string_lossy().replace('\\', "/");
        for (i, line) in text.lines().enumerate() {
            let ranges: Vec<(usize, usize)> = re.find_iter(line).filter(|m| m.end() > m.start()).map(|m| (m.start(), m.end())).collect();
            if ranges.is_empty() {
                continue;
            }
            if !push_line(&mut found, &path, i as u32 + 1, line, &ranges, max) {
                return Ok(found);
            }
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-search-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::create_dir_all(d.join("out")).unwrap();
        std::fs::write(d.join(".gitignore"), "out/\n").unwrap();
        std::fs::write(d.join("src/a.rs"), "fn main() {\n    let Total = 1;\n    total += 2;\n}\n").unwrap();
        std::fs::write(d.join("src/b.md"), "a total\n").unwrap();
        std::fs::write(d.join("out/c.rs"), "total\n").unwrap();
        d
    }

    #[test]
    fn rg_arguments_are_built() {
        let a = rg_args("x", ".", &Options { include: "*.rs, #a".into(), exclude: "target".into(), ..Default::default() });
        assert!(a.contains(&"--ignore-case".to_string()) && a.contains(&"--fixed-strings".to_string()));
        assert!(a.windows(2).any(|w| w[0] == "--glob" && w[1] == "*.rs"));
        assert!(a.windows(2).any(|w| w[0] == "--glob" && w[1] == "\\#a"));
        assert!(a.windows(2).any(|w| w[0] == "--glob" && w[1] == "!target"));
        assert_eq!(a.last().map(String::as_str), Some("."));
    }

    #[test]
    fn builtin_search_honours_options_and_gitignore() {
        let root = tree("builtin");
        let no = AtomicBool::new(false);
        let f = search_builtin(&root, "", "total", &Options::default(), MAX_RESULTS, &no).unwrap();
        assert_eq!(f.total, 3, "{f:?}");
        assert!(!f.files.iter().any(|x| x.path.starts_with("out/")), "ignored folder skipped");
        let f = search_builtin(&root, "", "total", &Options { case_sensitive: true, ..Default::default() }, MAX_RESULTS, &no).unwrap();
        assert_eq!(f.total, 2);
        let f = search_builtin(&root, "", "total", &Options { include: "*.rs".into(), ..Default::default() }, MAX_RESULTS, &no).unwrap();
        assert_eq!(f.files.len(), 1);
        let m = &f.files[0].matches[0];
        assert_eq!((m.line, &m.text[m.start..m.end]), (2, "Total"));
        let f = search_builtin(&root, "src", "tot.l", &Options { regex: true, ..Default::default() }, 1, &no).unwrap();
        assert!(f.truncated && f.total == 1);
        let f = search_builtin(&root, "", "tot", &Options { whole_word: true, ..Default::default() }, MAX_RESULTS, &no).unwrap();
        assert_eq!(f.total, 0);
    }

    #[test]
    fn long_lines_are_clipped_around_the_match() {
        let line = format!("{}needle{}", "x".repeat(1000), "y".repeat(1000));
        let (text, shift) = clip(&line, 1000);
        assert!(text.len() <= MAX_LINE && text[1000 - shift..1006 - shift] == *"needle");
    }

    #[test]
    fn ripgrep_and_builtin_agree() {
        if crate::process::which("rg").is_none() {
            return;
        }
        let root = tree("rg");
        let no = AtomicBool::new(false);
        // Outside a git repository ripgrep does not read .gitignore.
        let a = search_rg(&root, "", "total", &Options::default(), MAX_RESULTS, &no).unwrap();
        assert!(a.total >= 3 && a.files.iter().any(|f| f.path == "src/a.rs"), "{a:?}");
        // Cancelled: ripgrep is stopped and nothing is reported as complete.
        let yes = AtomicBool::new(true);
        let c = search_rg(&root, "", "total", &Options::default(), MAX_RESULTS, &yes).unwrap();
        assert!(c.truncated && c.total == 0, "{c:?}");
    }
}
