//! The code editor's settings (Settings › General › Editor), kept in
//! `editor.json` next to `config.json` (`AppConfig::dir()`, which honours
//! `COSMO_CONFIG_DIR`): word wrap (on by default), Insert Final Newline
//! (off), End of Line (Auto), Format on Save (off) with a formatter per
//! project (command + include patterns), and inline git blame (off).
//!
//! Also here: running a formatter (the text on
//! stdin, the formatted text on stdout, `${file}` / `${relativeFile}` in its
//! arguments, never `--write`) and git blame for one line (blame
//! status item).

use crate::config::AppConfig;
use crate::files::EolPref;
use crate::store::{read_json, replace_json};
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::Duration;

/// The files a project formatter is run on when the project names none:
/// the web and config formats such formatters handle.
pub const DEFAULT_INCLUDE: &str = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json,css,scss,less,html,md,yaml,yml}";

/// A project's formatter.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Formatter {
    pub command: String,
    /// Glob patterns of the files it formats.
    #[serde(default)]
    pub include: Vec<String>,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct EditorSettings {
    #[serde(default = "yes")]
    pub word_wrap: bool,
    #[serde(default)]
    pub insert_final_newline: bool,
    #[serde(default)]
    pub eol: EolPref,
    #[serde(default)]
    pub format_on_save: bool,
    #[serde(default)]
    pub inline_blame: bool,
    /// Per project, keyed by its folder ([`project_key`]).
    #[serde(default)]
    pub formatters: BTreeMap<String, Formatter>,
}

impl Default for EditorSettings {
    fn default() -> Self {
        Self { word_wrap: true, insert_final_newline: false, eol: EolPref::Auto, format_on_save: false, inline_blame: false, formatters: BTreeMap::new() }
    }
}

pub fn path() -> PathBuf {
    AppConfig::dir().join("editor.json")
}

fn cell() -> &'static RwLock<EditorSettings> {
    static CELL: OnceLock<RwLock<EditorSettings>> = OnceLock::new();
    CELL.get_or_init(|| RwLock::new(read_json(&path())))
}

/// The settings (one shared copy, read once).
pub fn get() -> EditorSettings {
    cell().read().map(|s| s.clone()).unwrap_or_default()
}

/// Change and save the settings.
pub fn update(f: impl FnOnce(&mut EditorSettings)) -> Result<()> {
    let mut s = cell().write().map_err(|_| anyhow!("editor settings lock"))?;
    f(&mut s);
    replace_json(&path(), &*s)
}

/// The key of a project folder in [`EditorSettings::formatters`].
pub fn project_key(root: &Path) -> String {
    let s = root.to_string_lossy().replace('\\', "/");
    let s = s.trim_end_matches('/');
    if cfg!(windows) { s.to_lowercase() } else { s.to_string() }
}

impl EditorSettings {
    pub fn formatter(&self, root: &Path) -> Option<&Formatter> {
        self.formatters.get(&project_key(root)).filter(|f| !f.command.trim().is_empty())
    }
}

/// Split a command line into arguments: whitespace separates, single and
/// double quotes group, a backslash escapes outside Windows.
pub fn tokenize(command: &str) -> Result<Vec<String>> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut has = false;
    let mut quote: Option<char> = None;
    let mut chars = command.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some('"'), '\\') if !cfg!(windows) && matches!(chars.peek(), Some('"') | Some('\\')) => cur.push(chars.next().unwrap_or('\\')),
            (Some(_), c) => cur.push(c),
            (None, '"' | '\'') => {
                quote = Some(c);
                has = true;
            }
            (None, '\\') if !cfg!(windows) => {
                if let Some(n) = chars.next() {
                    cur.push(n);
                    has = true;
                }
            }
            (None, c) if c.is_whitespace() => {
                if has || !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            (None, c) => cur.push(c),
        }
    }
    if quote.is_some() {
        bail!(crate::i18n::t("editor.formatter_quote"));
    }
    if has || !cur.is_empty() {
        out.push(cur);
    }
    Ok(out)
}

/// The formatter's argv for a file.
pub fn formatter_argv(command: &str, file: &Path, rel: &str) -> Result<Vec<String>> {
    let tokens = tokenize(command)?;
    if tokens.first().is_none_or(|t| t.is_empty()) {
        bail!(crate::i18n::t("editor.formatter_missing"));
    }
    if tokens.iter().any(|t| t == "--write" || t == "-w") {
        bail!(crate::i18n::t("editor.formatter_write"));
    }
    let file = file.to_string_lossy();
    Ok(tokens.into_iter().map(|t| t.replace("${file}", &file).replace("${relativeFile}", rel)).collect())
}

/// Whether the formatter's include patterns cover `rel`.
pub fn includes(f: &Formatter, root: &Path, rel: &str) -> bool {
    let pats: Vec<&str> = if f.include.is_empty() { vec![DEFAULT_INCLUDE] } else { f.include.iter().map(String::as_str).collect() };
    let mut b = ignore::overrides::OverrideBuilder::new(root);
    for p in pats {
        if b.add(p).is_err() {
            return false;
        }
    }
    b.build().is_ok_and(|o| o.matched(root.join(rel), false).is_whitelist())
}

/// Run the formatter on `text`; `Ok(None)` when it does not cover the file.
///
/// The formatter must read the text on stdin and print the result. One that
/// rewrites the file `${file}` names instead (`rustfmt ${file}`,
/// `black ${file}`) prints nothing, and saving that would empty the file, so
/// its result is refused: no output for text that is not blank, or a file on
/// disk that changed while it ran (the file is put back as it was).
pub fn format(f: &Formatter, root: &Path, rel: &str, text: &str) -> Result<Option<String>> {
    if !includes(f, root, rel) {
        return Ok(None);
    }
    let path = root.join(rel);
    let argv = formatter_argv(&f.command, &path, rel)?;
    let before = std::fs::read(&path).ok();
    let out = crate::process::run_with_stdin(&argv[0], &argv[1..], root, &[], text, Duration::from_secs(15));
    if std::fs::read(&path).ok() != before {
        // In place (not a new file): the file keeps its permissions.
        if let Some(b) = &before {
            let _ = std::fs::write(&path, b);
        }
        bail!(crate::i18n::t("editor.formatter_write"));
    }
    let out = out?;
    if out.trim().is_empty() && !text.trim().is_empty() {
        bail!(crate::i18n::t("editor.formatter_write"));
    }
    Ok(Some(out))
}

// ---- git blame -------------------------------------------------------------------

/// Who last changed a line.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Blame {
    pub sha: String,
    pub author: String,
    /// Unix seconds.
    pub time: i64,
    pub summary: String,
    /// The line is not committed yet.
    pub uncommitted: bool,
}

/// Parse `git blame --porcelain` output for one line.
pub fn parse_blame(out: &str) -> Option<Blame> {
    let mut lines = out.lines();
    let sha = lines.next()?.split_whitespace().next()?.to_string();
    let mut b = Blame { uncommitted: sha.chars().all(|c| c == '0'), sha, ..Default::default() };
    for l in lines {
        if let Some(v) = l.strip_prefix("author ") {
            b.author = v.to_string();
        } else if let Some(v) = l.strip_prefix("author-time ") {
            b.time = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = l.strip_prefix("summary ") {
            b.summary = v.to_string();
        } else if l.starts_with('\t') {
            break;
        }
    }
    Some(b)
}

/// Blame line `line` (1-based) of `rel`; `None` outside git or for a new file.
pub fn blame_line(root: &Path, rel: &str, line: u32) -> Option<Blame> {
    let range = format!("{line},{line}");
    // Shown as the cursor moves: no program a repository's config names
    // (a filesystem monitor, a text conversion) starts for it.
    let out = crate::git::read_within(root, &["blame", "--porcelain", "-L", &range, "--", rel], Duration::from_secs(10)).ok()?;
    parse_blame(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenizer_and_argv() {
        assert_eq!(tokenize("prettier --stdin-filepath ${file}").unwrap(), vec!["prettier", "--stdin-filepath", "${file}"]);
        assert_eq!(tokenize("a \"b c\" 'd e' \"\"").unwrap(), vec!["a", "b c", "d e", ""]);
        assert!(tokenize("a \"b").is_err());
        let argv = formatter_argv("fmt --path ${relativeFile}", Path::new("/r/x.ts"), "x.ts").unwrap();
        assert_eq!(argv, vec!["fmt", "--path", "x.ts"]);
        assert!(formatter_argv("prettier --write ${file}", Path::new("/r/x"), "x").is_err());
        assert!(formatter_argv("   ", Path::new("/r/x"), "x").is_err());
    }

    #[test]
    fn include_patterns() {
        let root = std::env::temp_dir();
        let f = Formatter { command: "x".into(), include: vec![] };
        assert!(includes(&f, &root, "src/a.ts"));
        assert!(!includes(&f, &root, "src/a.rs"));
        let f = Formatter { command: "x".into(), include: vec!["**/*.rs".into()] };
        assert!(includes(&f, &root, "src/a.rs"));
    }

    /// A formatter that prints nothing, or rewrites the file itself, never
    /// hands back text that would empty the file.
    #[cfg(unix)]
    #[test]
    fn formatter_output_is_guarded() {
        let root = std::env::temp_dir().join(format!("cosmo-fmt-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.md"), "on disk\n").unwrap();
        let run = |command: &str| format(&Formatter { command: command.into(), include: vec![] }, &root, "a.md", "typed\n");
        assert_eq!(run("cat").unwrap().as_deref(), Some("typed\n"));
        assert!(run("sh -c 'cat > /dev/null'").is_err(), "no output");
        assert!(run("sh -c 'cat > /dev/null; printf formatted > \"$1\"' sh ${file}").is_err(), "rewrote the file");
        assert_eq!(std::fs::read_to_string(root.join("a.md")).unwrap(), "on disk\n", "put back");
        assert_eq!(format(&Formatter { command: "sh -c 'cat > /dev/null'".into(), include: vec![] }, &root, "a.md", " \n").unwrap().as_deref(), Some(""));
        assert_eq!(run("sh -c 'cat > /dev/null; printf x'").unwrap().as_deref(), Some("x"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn blame_porcelain() {
        let out = "abc123 3 3 1\nauthor Ada\nauthor-mail <a@x>\nauthor-time 1700000000\nsummary Fix it\nfilename a.rs\n\tlet x = 1;\n";
        let b = parse_blame(out).unwrap();
        assert_eq!((b.sha.as_str(), b.author.as_str(), b.time, b.summary.as_str(), b.uncommitted), ("abc123", "Ada", 1_700_000_000, "Fix it", false));
        assert!(parse_blame("0000000000 1 1 1\nauthor Not Committed Yet\n").unwrap().uncommitted);
    }

    #[test]
    fn editor_defaults_hold() {
        let s: EditorSettings = serde_json::from_str("{}").unwrap();
        assert!(s.word_wrap && !s.insert_final_newline && !s.format_on_save && s.eol == EolPref::Auto);
    }
}
