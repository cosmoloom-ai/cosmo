//! `cosmo computer`: computer use.
//! An agent reads a desktop app window as an accessibility tree (and a
//! screenshot), then acts on one element by its index: click, set a value,
//! type, press keys, scroll, perform a secondary action; then reads again.
//!
//! Rules:
//! - element indexes belong to the latest `get-app-state` of that window;
//!   an action re-reads the tree and refuses a stale index (the element at
//!   that index changed) instead of acting on something else;
//! - action results carry only the tree lines that changed (`~` changed,
//!   `+` added, `-` removed) unless `--full-tree`;
//! - semantic actions go through the accessibility API without moving the
//!   pointer or the keyboard; anything that needs the real pointer or keys
//!   (coordinate clicks, typing without an element, keys) is refused while
//!   the window is not in front unless `--restore-window`;
//! - shortcuts that close the app, lock or end the session are refused
//!   (`system_shortcut_blocked`) unless `--allow-system-shortcut`.
//!
//! Windows uses UI Automation (see `computer/win.rs`); macOS (AX) and Linux
//! (AT-SPI) answer `unsupported_platform`.
//!
//! Cosmo adds one gate (the app checks it before anything runs): only an
//! agent session the user turned **Allow computer use** on for may call
//! it; it is off for every session until then ([`session_allowed`]).

use crate::config::AppConfig;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;

#[cfg(windows)]
mod win;

/// An error with the code (`stale_element`, `system_shortcut_blocked`…).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error {
    pub code: String,
    pub message: String,
}

impl Error {
    pub fn new(code: &str, message: impl Into<String>) -> Error {
        Error { code: code.into(), message: message.into() }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// The commands, as `computer.<name>` control methods.
pub const COMMANDS: &[&str] = &[
    "permissions",
    "capabilities",
    "list-apps",
    "list-windows",
    "get-app-state",
    "click",
    "set-value",
    "type-text",
    "press-key",
    "hotkey",
    "scroll",
    "perform-secondary-action",
    "wait",
];

// ---- the per-session gate -------------------------------------------------------

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Allowed {
    sessions: Vec<String>,
}

fn allowed_file() -> PathBuf {
    AppConfig::dir().join("computer-use.json")
}

/// Did the user turn on Allow computer use for this session?
pub fn session_allowed(run_id: &str) -> bool {
    !run_id.is_empty() && crate::store::read_json::<Allowed>(&allowed_file()).sessions.iter().any(|s| s == run_id)
}

/// [`session_allowed`] for what is drawn every frame (a session's header):
/// the file is read again only when it changed (its modification time and
/// size: two writes within one clock tick of the file system keep the time).
pub fn session_allowed_cached(run_id: &str) -> bool {
    use std::sync::Mutex;
    type Stamp = Option<(std::time::SystemTime, u64)>;
    static CACHE: Mutex<Option<(Stamp, Vec<String>)>> = Mutex::new(None);
    if run_id.is_empty() {
        return false;
    }
    let path = allowed_file();
    let modified: Stamp = std::fs::metadata(&path).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
    let Ok(mut cache) = CACHE.lock() else { return session_allowed(run_id) };
    if cache.as_ref().is_none_or(|(at, _)| *at != modified) {
        *cache = Some((modified, crate::store::read_json::<Allowed>(&path).sessions));
    }
    cache.as_ref().is_some_and(|(_, list)| list.iter().any(|s| s == run_id))
}

/// Turn Allow computer use on or off for one session.
pub fn set_session_allowed(run_id: &str, on: bool) -> anyhow::Result<()> {
    crate::store::update_json(&allowed_file(), |a: &mut Allowed| {
        a.sessions.retain(|s| s != run_id);
        if on {
            a.sessions.push(run_id.to_string());
        }
    })
}

// ---- the tree ------------------------------------------------------------------

/// One element of a snapshot.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Record {
    pub index: usize,
    pub role: String,
    pub name: String,
    pub value: String,
    pub disabled: bool,
    pub actions: Vec<String>,
    /// Screen rectangle: left, top, right, bottom.
    pub rect: [i32; 4],
    pub parent: Option<usize>,
}

const NOISY_ACTIONS: &[&str] = &["Invoke", "ScrollToVisible", "ShowMenu"];

pub fn meaningful_actions(actions: &[String]) -> Vec<String> {
    actions.iter().filter(|a| !NOISY_ACTIONS.contains(&a.as_str())).cloned().collect()
}

fn clean(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A generic container that is left out (its children move up a level).
pub fn is_skipped_container(role: &str, title: &str, value: &str, actions: &[String], children: usize) -> bool {
    matches!(role.to_lowercase().as_str(), "pane" | "group" | "custom" | "unknown") && title.trim().is_empty() && value.trim().is_empty() && meaningful_actions(actions).is_empty() && children <= 1
}

/// Labelled controls whose children are not listed.
pub fn suppresses_children(role: &str, title: &str, value: &str) -> bool {
    let labelled = !title.trim().is_empty() || !clean(value).is_empty();
    labelled && matches!(role.to_lowercase().as_str(), "button" | "check box" | "combo box" | "heading" | "hyperlink" | "link" | "menu item" | "radio button" | "tab item")
}

/// One tree line: `12 button (disabled) Save, Value: x,
/// Secondary Actions: Toggle`.
pub fn render_line(r: &Record) -> String {
    let traits = if r.disabled { " (disabled)" } else { "" };
    let title = clean(&r.name);
    let mut line = format!("{} {}{} {}", r.index, r.role, traits, title).trim_end().to_string();
    let v = clean(&r.value);
    let key = r.role.to_lowercase();
    if !v.is_empty() && v != title {
        if matches!(key.as_str(), "text" | "edit" | "document" | "scroll bar" | "progress bar") {
            line.push(' ');
            line.push_str(&v);
        } else {
            line.push_str(&format!(", Value: {v}"));
        }
    }
    let acts = meaningful_actions(&r.actions);
    if !acts.is_empty() {
        line.push_str(&format!(", Secondary Actions: {}", acts.join(", ")));
    }
    line
}

/// The header and lines of a snapshot.
pub fn tree_text(app: &str, pid: u32, window_title: &str, root: Option<usize>, lines: &[String]) -> String {
    let mut out = vec![format!("App={app} (pid {pid})"), format!("Window: \"{}\", App: {}.", window_title.replace(['\n', '\r'], " "), app)];
    if let Some(r) = root {
        out.push(format!("Showing element {r} and its descendants."));
    }
    out.push(String::new());
    out.extend(lines.iter().cloned());
    out.join("\n")
}

fn line_index(line: &str) -> Option<usize> {
    line.trim_start_matches('\t').split(' ').next()?.parse().ok()
}

/// Tree diff: `~` changed, `+` added, `-` removed lines, by index.
pub fn diff_lines(before: &[String], after: &[String]) -> Vec<String> {
    use std::collections::HashMap;
    let map = |v: &[String]| v.iter().filter_map(|l| Some((line_index(l)?, l.clone()))).collect::<HashMap<_, _>>();
    let (b, a) = (map(before), map(after));
    let mut out = vec![];
    for l in after {
        let Some(i) = line_index(l) else { continue };
        match b.get(&i) {
            None => out.push(format!("+ {}", l.trim_start_matches('\t'))),
            Some(old) if old != l => out.push(format!("~ {}", l.trim_start_matches('\t'))),
            _ => {}
        }
    }
    for l in before {
        if let Some(i) = line_index(l)
            && !a.contains_key(&i)
        {
            out.push(format!("- {}", l.trim_start_matches('\t')));
        }
    }
    out
}

/// Lines matching `query` (case-insensitive) and their ancestors.
pub fn query_lines(lines: &[String], query: &str) -> Vec<String> {
    let q = query.to_lowercase();
    let depth = |l: &str| l.chars().take_while(|c| *c == '\t').count();
    let mut keep = vec![false; lines.len()];
    for (i, l) in lines.iter().enumerate() {
        if l.to_lowercase().contains(&q) {
            keep[i] = true;
            let mut d = depth(l);
            for j in (0..i).rev() {
                if d == 0 {
                    break;
                }
                if depth(&lines[j]) < d {
                    keep[j] = true;
                    d = depth(&lines[j]);
                }
            }
        }
    }
    lines.iter().zip(keep).filter(|(_, k)| *k).map(|(l, _)| l.clone()).collect()
}

// ---- keys -----------------------------------------------------------------------

/// A parsed key spec (`CmdOrCtrl+Shift+A`, `Return`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeySpec {
    /// Canonical modifiers: `ctrl`, `alt`, `shift`, `win`.
    pub modifiers: Vec<String>,
    /// Canonical key, lower case (`a`, `return`, `f4`, `escape`).
    pub key: String,
}

/// Parse a key spec with Windows' modifier names (rules).
pub fn parse_key(spec: &str) -> Result<KeySpec> {
    let parts: Vec<&str> = spec.split('+').map(str::trim).collect();
    let (last, mods) = parts.split_last().ok_or_else(|| Error::new("invalid_argument", "empty key"))?;
    if last.is_empty() {
        return Err(Error::new("invalid_argument", format!("no key in `{spec}`")));
    }
    let mut modifiers = vec![];
    for m in mods {
        let c = match m.to_lowercase().as_str() {
            "ctrl" | "control" | "cmdorctrl" | "commandorcontrol" => "ctrl",
            "meta" | "super" | "win" | "cmd" | "command" => "win",
            "alt" | "option" => "alt",
            "shift" => "shift",
            other => return Err(Error::new("invalid_argument", format!("unknown modifier `{other}`"))),
        };
        if !modifiers.iter().any(|x| x == c) {
            modifiers.push(c.to_string());
        }
    }
    let key = match last.to_lowercase().as_str() {
        "esc" => "escape".to_string(),
        "enter" => "return".to_string(),
        k => k.to_string(),
    };
    Ok(KeySpec { modifiers, key })
}

/// Blocked combos on Windows: what they would do, if blocked.
pub fn blocked_combo(k: &KeySpec) -> Option<&'static str> {
    let has = |m: &str| k.modifiers.iter().any(|x| x == m);
    let only = |ms: &[&str]| ms.len() == k.modifiers.len() && ms.iter().all(|m| has(m));
    match k.key.as_str() {
        "f4" if only(&["alt"]) => Some("close the app"),
        "l" if only(&["win"]) => Some("lock Windows"),
        "escape" if only(&["ctrl", "shift"]) => Some("open Task Manager"),
        _ => None,
    }
}

/// Check a key spec for `press-key` / `hotkey`.
pub fn check_key(spec: &str, allow_system: bool) -> Result<KeySpec> {
    let k = parse_key(spec)?;
    if let Some(effect) = blocked_combo(&k)
        && !allow_system
    {
        return Err(Error::new("system_shortcut_blocked", format!("{spec} would {effect}; pass --allow-system-shortcut only if the user asked for it")));
    }
    Ok(k)
}

// ---- requests -------------------------------------------------------------------

/// The parameters every command reads (JSON from the CLI).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Params {
    pub app: Option<String>,
    pub window_id: Option<i64>,
    pub window_index: Option<usize>,
    pub element_index: Option<usize>,
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub text: Option<String>,
    pub value: Option<String>,
    pub key: Option<String>,
    pub direction: Option<String>,
    pub pages: Option<u32>,
    pub action: Option<String>,
    pub query: Option<String>,
    pub max_elements: Option<usize>,
    pub no_screenshot: bool,
    pub restore_window: bool,
    pub allow_system_shortcut: bool,
    pub full_tree: bool,
    pub timeout: Option<u64>,
    pub enabled: Option<String>,
    pub window_title: Option<String>,
}

/// Where screenshots and the last snapshot of each window go.
pub fn state_dir() -> PathBuf {
    AppConfig::dir().join("computer")
}

/// Run one command (`list-apps`, `click`…). Blocking: UI Automation calls.
pub fn execute(command: &str, params: &Value) -> Result<Value> {
    let p: Params = serde_json::from_value(params.clone()).map_err(|e| Error::new("invalid_argument", e.to_string()))?;
    match command {
        "capabilities" => Ok(capabilities()),
        "permissions" => Ok(permissions()),
        _ if !COMMANDS.contains(&command) => Err(Error::new("unknown_command", format!("unknown `cosmo computer {command}`"))),
        _ => platform(command, &p),
    }
}

pub fn capabilities() -> Value {
    let supported = cfg!(windows);
    json!({
        "platform": std::env::consts::OS,
        "provider": if supported { "uia" } else { "none" },
        "supported": supported,
        "supports": {
            "apps": { "list": supported, "launch": false },
            "windows": { "list": supported },
            "observation": { "tree": supported, "screenshot": supported, "disabledState": supported, "query": supported },
            "actions": {
                "click": supported, "setValue": supported, "typeText": supported, "pressKey": supported, "hotkey": supported,
                "scroll": supported, "secondaryAction": supported, "wait": supported, "drag": false, "pasteText": false
            }
        }
    })
}

pub fn permissions() -> Value {
    if cfg!(windows) {
        json!({ "accessibility": "granted", "screenRecording": "not_required", "missing": [] })
    } else {
        json!({ "accessibility": "unsupported", "screenRecording": "unsupported", "missing": ["platform"], "message": unsupported_message() })
    }
}

fn unsupported_message() -> &'static str {
    if cfg!(target_os = "macos") {
        "computer use on macOS needs the Accessibility (AX) API, which Cosmo does not drive yet; it works on Windows"
    } else {
        "computer use on Linux needs AT-SPI, which Cosmo does not drive yet; it works on Windows"
    }
}

#[cfg(windows)]
fn platform(command: &str, p: &Params) -> Result<Value> {
    win::run(command, p)
}

#[cfg(not(windows))]
fn platform(_command: &str, _p: &Params) -> Result<Value> {
    Err(Error::new("unsupported_platform", unsupported_message()))
}

/// A process image name as the Windows provider names apps.
pub fn app_name_from_path(path: &str) -> String {
    let file = path.rsplit(['\\', '/']).next().unwrap_or(path);
    file.strip_suffix(".exe").or_else(|| file.strip_suffix(".EXE")).unwrap_or(file).to_string()
}

/// Does `--app` select this app? `pid:N`, the exe name with or without
/// `.exe`, its full path, or its name, case-insensitive.
pub fn app_matches(selector: &str, pid: u32, path: &str) -> bool {
    let s = selector.trim();
    if let Some(n) = s.strip_prefix("pid:") {
        return n.trim().parse::<u32>().is_ok_and(|n| n == pid);
    }
    let s = s.to_lowercase();
    let path_l = path.to_lowercase();
    let name = app_name_from_path(&path_l);
    s == path_l || s == name || s == format!("{name}.exe") || s.strip_suffix(".exe").is_some_and(|x| x == name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_parse_and_system_shortcuts_are_blocked() {
        let k = parse_key("CmdOrCtrl+Shift+A").unwrap();
        assert_eq!(k.modifiers, vec!["ctrl", "shift"]);
        assert_eq!(k.key, "a");
        assert_eq!(parse_key("Enter").unwrap().key, "return");
        assert_eq!(parse_key("Esc").unwrap().key, "escape");
        assert!(parse_key("Hyper+X").is_err() && parse_key("Ctrl+").is_err());
        assert_eq!(check_key("Alt+F4", false).unwrap_err().code, "system_shortcut_blocked");
        assert_eq!(check_key("Win+L", false).unwrap_err().code, "system_shortcut_blocked");
        assert_eq!(check_key("Ctrl+Shift+Esc", false).unwrap_err().code, "system_shortcut_blocked");
        assert!(check_key("Alt+F4", true).is_ok());
        assert!(check_key("Ctrl+Alt+F4", false).is_ok(), "only the exact combo");
        assert!(check_key("Ctrl+S", false).is_ok());
    }

    #[test]
    fn tree_lines_read_well() {
        let r = Record { index: 3, role: "button".into(), name: "Save\n now".into(), actions: vec!["Invoke".into(), "Toggle".into()], ..Default::default() };
        assert_eq!(render_line(&r), "3 button Save now, Secondary Actions: Toggle");
        let e = Record { index: 4, role: "edit".into(), name: "Name".into(), value: "Ada".into(), disabled: true, ..Default::default() };
        assert_eq!(render_line(&e), "4 edit (disabled) Name Ada");
        let c = Record { index: 5, role: "combo box".into(), name: "Size".into(), value: "Large".into(), ..Default::default() };
        assert_eq!(render_line(&c), "5 combo box Size, Value: Large");
        assert!(is_skipped_container("pane", "", "", &["Invoke".into()], 1));
        assert!(!is_skipped_container("pane", "", "", &[], 2));
        assert!(suppresses_children("Button", "OK", ""));
        assert!(!suppresses_children("list", "Files", ""));
        let t = tree_text("notepad", 7, "a\nb", Some(2), &["0 window".into()]);
        assert_eq!(t, "App=notepad (pid 7)\nWindow: \"a b\", App: notepad.\nShowing element 2 and its descendants.\n\n0 window");
    }

    #[test]
    fn diffs_and_queries() {
        let before: Vec<String> = ["0 window W", "\t1 button A", "\t2 edit E x"].iter().map(|s| s.to_string()).collect();
        let after: Vec<String> = ["0 window W", "\t2 edit E xy", "\t3 button B"].iter().map(|s| s.to_string()).collect();
        assert_eq!(diff_lines(&before, &after), vec!["~ 2 edit E xy", "+ 3 button B", "- 1 button A"]);
        let lines: Vec<String> = ["0 window W", "\t1 group G", "\t\t2 button Save", "\t3 button Open"].iter().map(|s| s.to_string()).collect();
        assert_eq!(query_lines(&lines, "save"), vec!["0 window W", "\t1 group G", "\t\t2 button Save"]);
    }

    #[test]
    fn apps_and_params() {
        assert_eq!(app_name_from_path(r"C:\Windows\notepad.exe"), "notepad");
        assert!(app_matches("Notepad", 1, r"C:\Windows\notepad.exe"));
        assert!(app_matches("notepad.exe", 1, r"C:\Windows\notepad.exe"));
        assert!(app_matches("pid:42", 42, ""));
        assert!(!app_matches("pid:4", 42, "") && !app_matches("note", 1, r"C:\Windows\notepad.exe"));
        let p: Params = serde_json::from_value(json!({ "app": "x", "element_index": 3, "no_screenshot": true })).unwrap();
        assert_eq!((p.app.as_deref(), p.element_index, p.no_screenshot, p.restore_window), (Some("x"), Some(3), true, false));
        assert_eq!(execute("nope", &json!({})).unwrap_err().code, "unknown_command");
        assert_eq!(capabilities()["supported"], json!(cfg!(windows)));
    }

    #[test]
    fn the_session_gate_is_off_until_turned_on() {
        let id = crate::model::new_id("run");
        assert!(!session_allowed(&id) && !session_allowed(""));
        assert!(!session_allowed_cached(&id));
        set_session_allowed(&id, true).unwrap();
        assert!(session_allowed(&id));
        assert!(session_allowed_cached(&id), "the cached answer follows the file");
        set_session_allowed(&id, false).unwrap();
        assert!(!session_allowed(&id));
        assert!(!session_allowed_cached(&id));
    }
}
