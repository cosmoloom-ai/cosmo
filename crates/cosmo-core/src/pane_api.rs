//! The workspace / tab / terminal / agent part of Cosmo's control protocol,
//! the parts of it that need no window: the method list, handles, key
//! names, reads, output waits, display notes, layouts and events. The app
//! answers the methods in `cosmo-app/src/control_panes.rs`; the CLI words
//! are in `cosmo-cli/src/pane_cmd.rs`.
//!
//! Results are plain records, never wrapped in a type tag: a method about
//! one thing answers with that thing's record, a list answers with
//! `{<things>: [...]}`.
//!
//! **Handles** ([`Handle`]) are short names handed out once per app run:
//! `ws1` (a workspace), `ws1.tab2` (a terminal layout), `ws1.term3` (a shell
//! terminal) and `ws1.agent1` (an agent session's own terminal). A raw
//! terminal id, run id or workspace folder works wherever a handle does.

use crate::control::{ErrorBody, Method};
use crate::panes::{Axis, Dir, Node, Pane, Rect};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

fn bad(code: &str, message: impl Into<String>) -> ErrorBody {
    ErrorBody { code: code.into(), message: message.into() }
}

fn invalid(message: impl Into<String>) -> ErrorBody {
    bad("invalid_params", message)
}

// ---- methods ---------------------------------------------------------------------

type Param = (&'static str, &'static str, bool, &'static str);

const TERM: Param = ("terminal", "string", true, "terminal handle (ws1.term2), agent terminal (ws1.agent1) or terminal id");
const TERM_OPT: Param = ("terminal", "string", false, "terminal handle; default: the calling terminal, else the active one");
const WS_OPT: Param = ("workspace", "string", false, "workspace handle (ws1) or folder; default: the caller's");
const AGENT: Param = ("agent", "string", true, "agent name, its terminal (ws1.agent1) or its session id");
const TIMEOUT: Param = ("timeout_ms", "integer", false, "give up with `timeout` after this long; default: no limit");
const DIRECTION: Param = ("direction", "string", true, "left | right | up | down");

/// The methods (`cosmo api schema`).
pub const METHODS: &[Method] = &[
    Method { name: "app.snapshot", summary: "Everything open at once: workspaces, tabs, terminals, layouts and agents.", params: &[], returns: "{version, protocol, active, workspaces, tabs, terminals, layouts, agents}" },
    Method { name: "app.tree", summary: "The workspaces with their tabs, terminals and agents nested.", params: &[], returns: "{workspaces: [workspace + {tabs: [tab + {terminals}], agents}]}" },
    Method { name: "app.status", summary: "What the window shows.", params: &[], returns: "{version, pid, window_active, place, workspace, terminal, agent, agents, inbox, socket}" },
    Method { name: "workspace.list", summary: "Open workspaces.", params: &[], returns: "{workspaces}" },
    Method { name: "workspace.create", summary: "Open a folder as a workspace with a first terminal.", params: &[("cwd", "string", false, "folder"), ("name", "string", false, "display name"), ("focus", "boolean", false, "show it")], returns: "{workspace, tab, terminal}" },
    Method { name: "workspace.get", summary: "One workspace.", params: &[("workspace", "string", true, "ws1 or a folder")], returns: "workspace" },
    Method { name: "workspace.focus", summary: "Show a workspace.", params: &[("workspace", "string", true, "ws1")], returns: "workspace" },
    Method { name: "workspace.rename", summary: "Name a workspace (empty: its folder's name).", params: &[("workspace", "string", true, "ws1"), ("name", "string", false, "")], returns: "workspace" },
    Method { name: "workspace.close", summary: "Close a workspace; its agents and terminals stop.", params: &[("workspace", "string", true, "ws1")], returns: "{closed}" },
    Method { name: "workspace.annotate", summary: "Display-only tokens on a workspace.", params: &[("workspace", "string", true, "ws1"), ("source", "string", true, "who writes them"), ("tokens", "object", false, "name → text (null removes)"), ("seq", "integer", false, "older numbers are ignored"), ("ttl_ms", "integer", false, "forget after")], returns: "workspace" },
    Method { name: "tab.list", summary: "A workspace's terminal layouts.", params: &[WS_OPT], returns: "{tabs}" },
    Method { name: "tab.create", summary: "A new layout with one terminal.", params: &[WS_OPT, ("cwd", "string", false, "folder"), ("name", "string", false, ""), ("focus", "boolean", false, "show it")], returns: "{tab, terminal}" },
    Method { name: "tab.get", summary: "One tab.", params: &[("tab", "string", true, "ws1.tab1")], returns: "tab" },
    Method { name: "tab.focus", summary: "Show a tab.", params: &[("tab", "string", true, "ws1.tab1")], returns: "tab" },
    Method { name: "tab.rename", summary: "Name a tab (its first terminal's name; empty clears).", params: &[("tab", "string", true, "ws1.tab1"), ("name", "string", false, "")], returns: "tab" },
    Method { name: "tab.close", summary: "Close every terminal of a tab.", params: &[("tab", "string", true, "ws1.tab1")], returns: "{closed}" },
    Method { name: "pane.list", summary: "Shell terminals (of one workspace, or of all).", params: &[WS_OPT], returns: "{terminals}" },
    Method { name: "pane.get", summary: "One terminal (default: the caller's, else the active one).", params: &[TERM_OPT, ("caller", "string", false, "COSMO_PANE_ID of the calling terminal")], returns: "terminal" },
    Method { name: "pane.geometry", summary: "A terminal's tab layout, which sides touch the edge, and its neighbours.", params: &[TERM_OPT], returns: "{terminal, edges, neighbors, layout}" },
    Method { name: "pane.focus", summary: "Show a terminal, or move the focus in a direction from one.", params: &[TERM_OPT, ("direction", "string", false, "left | right | up | down")], returns: "{changed, terminal, reason?}" },
    Method { name: "pane.split", summary: "Open a terminal beside one (never steals focus unless asked).", params: &[TERM_OPT, ("direction", "string", false, "right | down"), ("ratio", "number", false, "the existing terminal's share"), ("cwd", "string", false, "folder"), ("focus", "boolean", false, "show it")], returns: "terminal" },
    Method { name: "pane.resize", summary: "Move the divider on one side of a terminal.", params: &[TERM_OPT, DIRECTION, ("amount", "number", false, "share, default 0.05")], returns: "{changed, layout, reason?}" },
    Method { name: "pane.swap", summary: "Swap two terminals of a tab (by direction or by handle).", params: &[TERM_OPT, ("direction", "string", false, "left | right | up | down"), ("with", "string", false, "the other terminal")], returns: "{changed, layout, reason?}" },
    Method { name: "pane.rename", summary: "Name a terminal (empty clears).", params: &[TERM, ("name", "string", false, "")], returns: "terminal" },
    Method { name: "pane.close", summary: "Close a terminal (its shell ends).", params: &[TERM], returns: "{closed}" },
    Method { name: "pane.read", summary: "A terminal's text.", params: &[TERM, ("source", "string", false, "visible | recent | recent-unwrapped | detection"), ("lines", "integer", false, "rows"), ("format", "string", false, "text | ansi")], returns: "{terminal, source, format, text, revision, truncated}" },
    Method { name: "pane.input", summary: "Type text (pasted) and then press keys, in one write.", params: &[TERM, ("text", "string", false, "text"), ("keys", "array", false, "key names: enter, esc, ctrl+c, up, shift+tab, f1…")], returns: "{}" },
    Method { name: "pane.wait", summary: "Wait until a line matches (output already shown counts).", params: &[TERM, ("text", "string", false, "a line containing this"), ("regex", "string", false, "or a line matching this"), ("source", "string", false, "visible | recent"), ("lines", "integer", false, "rows searched, default 80"), TIMEOUT], returns: "{terminal, line, revision, text}" },
    Method { name: "pane.annotate", summary: "Display-only notes on a terminal or agent: title, agent label, status texts, tokens.", params: &[TERM, ("source", "string", true, "who writes them"), ("for_agent", "string", false, "notes apply only while this agent runs there"), ("title", "string", false, ""), ("agent_label", "string", false, ""), ("status_text", "object", false, "status → text"), ("tokens", "object", false, "name → text (null removes)"), ("clear", "array", false, "title | agent_label | status_text"), ("seq", "integer", false, ""), ("ttl_ms", "integer", false, "")], returns: "terminal or agent" },
    Method { name: "layout.get", summary: "A tab's layout as Cosmo's split tree.", params: &[("tab", "string", false, "tab"), TERM_OPT], returns: "{tab, workspace, active, tree}" },
    Method { name: "layout.apply", summary: "A new tab from a split tree (replacing `tab` when given).", params: &[WS_OPT, ("tab", "string", false, "tab to replace"), ("tree", "object", true, "{split, parts} / {terminal}"), ("focus", "boolean", false, "show it")], returns: "{tab, workspace, active, tree}" },
    Method { name: "layout.ratio", summary: "Set the share on one side of a divider.", params: &[("tab", "string", true, "tab"), ("split", "array", false, "path of part indexes to the split; default: the top one"), ("divider", "integer", false, "divider index, default 0"), ("ratio", "number", true, "0.1 – 0.9")], returns: "{tab, workspace, active, tree}" },
    Method { name: "agent.list", summary: "Agent sessions (of one workspace, or of all).", params: &[WS_OPT], returns: "{agents}" },
    Method { name: "agent.get", summary: "One agent session.", params: &[AGENT], returns: "agent" },
    Method { name: "agent.start", summary: "Start an agent; answers once it takes input.", params: &[("name", "string", true, "[a-z][a-z0-9_-]{0,31}"), ("kind", "string", true, "claude, codex, …"), ("terminal", "string", false, "start in this terminal's folder"), ("cwd", "string", false, "folder"), ("prompt", "string", false, "first message"), ("args", "array", false, "extra arguments"), ("timeout_ms", "integer", false, "default 30000")], returns: "{agent, argv}" },
    Method { name: "agent.prompt", summary: "Send a prompt (refused while it waits for an answer); optionally wait.", params: &[AGENT, ("text", "string", true, "prompt"), ("wait", "object", false, "{until: [status], timeout_ms}")], returns: "agent" },
    Method { name: "agent.wait", summary: "Wait for a status (default: idle, done or blocked).", params: &[AGENT, ("until", "array", false, "idle | working | blocked | done | unknown"), TIMEOUT], returns: "agent" },
    Method { name: "agent.input", summary: "Press keys in the agent's terminal.", params: &[AGENT, ("keys", "array", true, "key names")], returns: "{}" },
    Method { name: "agent.rename", summary: "Give an agent an addressable name (none clears).", params: &[AGENT, ("name", "string", false, "[a-z][a-z0-9_-]{0,31}")], returns: "agent" },
    Method { name: "agent.explain", summary: "Why an agent shows its state: the signal that decided and every screen rule checked.", params: &[("agent", "string", true, "agent, its terminal, or a shell terminal with an agent in it")], returns: "explain" },
    Method { name: "agent.report", summary: "An agent (its hook or plugin) reports its state and/or session; the reporting source holds the terminal until it releases it.", params: &[TERM, ("source", "string", true, "the integration's stable id"), ("agent", "string", true, "the agent's name"), ("state", "string", false, "idle | working | blocked | unknown; none: a session report"), ("session", "string", false, "the agent's own session id"), ("message", "string", false, "why it waits"), ("seq", "integer", false, "must grow per source")], returns: "{applied}" },
    Method { name: "agent.release", summary: "The reporting source lets go of the terminal (its agent quit).", params: &[TERM, ("source", "string", true, ""), ("agent", "string", true, ""), ("seq", "integer", false, "")], returns: "{applied}" },
    Method { name: "detect.rules", summary: "Every agent's screen rules: built in or a local file, with warnings; `reload` reads the files again.", params: &[("reload", "boolean", false, "read <config>/screen-rules again")], returns: "{dir, agents: [{agent, origin, revision, warning}]}" },
    Method { name: "events.subscribe", summary: "Stream events (socket only).", params: &[("subscriptions", "array", true, "[{event, terminal?, status?}]")], returns: "{subscribed}, then one event per line" },
];

/// The events `events.subscribe` streams, and the fields each carries.
pub const EVENTS: &[&str] = &[
    "workspace.opened",
    "workspace.closed",
    "workspace.activated",
    "workspace.renamed",
    "tab.opened",
    "tab.closed",
    "tab.activated",
    "tab.renamed",
    "terminal.opened",
    "terminal.closed",
    "terminal.exited",
    "terminal.activated",
    "agent.appeared",
    "agent.left",
    "agent.status",
    "layout.changed",
];

/// Check an `events.subscribe` request.
pub fn check_subscriptions(params: &Value) -> Result<Vec<Value>, ErrorBody> {
    let subs = params["subscriptions"].as_array().filter(|a| !a.is_empty()).ok_or_else(|| invalid("`subscriptions` is required"))?;
    for s in subs {
        let name = s["event"].as_str().unwrap_or_default();
        if !EVENTS.contains(&name) {
            return Err(invalid(format!("unknown event `{name}`")));
        }
        if let Some(st) = s.get("status").and_then(Value::as_str)
            && !STATUSES.contains(&st)
        {
            return Err(invalid(format!("unknown status `{st}`")));
        }
    }
    Ok(subs.clone())
}

// ---- handles -------------------------------------------------------------------------

/// A parsed handle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Handle {
    Workspace(u32),
    Tab(u32, u32),
    Terminal(u32, u32),
    Agent(u32, u32),
}

impl Handle {
    /// `ws1`, `ws1.tab2`, `ws1.term3`, `ws1.agent4`; anything else is `None`.
    pub fn parse(s: &str) -> Option<Handle> {
        let (ws, rest) = match s.split_once('.') {
            Some((a, b)) => (a, Some(b)),
            None => (s, None),
        };
        let w: u32 = ws.strip_prefix("ws")?.parse().ok()?;
        let Some(rest) = rest else { return Some(Handle::Workspace(w)) };
        let num = |prefix: &str| rest.strip_prefix(prefix).and_then(|n| n.parse::<u32>().ok());
        if let Some(n) = num("tab") {
            Some(Handle::Tab(w, n))
        } else if let Some(n) = num("term") {
            Some(Handle::Terminal(w, n))
        } else {
            num("agent").map(|n| Handle::Agent(w, n))
        }
    }

    pub fn workspace(self) -> u32 {
        match self {
            Handle::Workspace(w) | Handle::Tab(w, _) | Handle::Terminal(w, _) | Handle::Agent(w, _) => w,
        }
    }
}

impl std::fmt::Display for Handle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Handle::Workspace(w) => write!(f, "ws{w}"),
            Handle::Tab(w, n) => write!(f, "ws{w}.tab{n}"),
            Handle::Terminal(w, n) => write!(f, "ws{w}.term{n}"),
            Handle::Agent(w, n) => write!(f, "ws{w}.agent{n}"),
        }
    }
}

// ---- names and statuses ------------------------------------------------------------------

/// Agent statuses, least urgent first.
pub const STATUSES: &[&str] = &["unknown", "idle", "working", "done", "blocked"];

/// An agent name: a lowercase letter, then up to 31 lowercase letters,
/// digits, `_` or `-`.
pub fn valid_agent_name(name: &str) -> bool {
    let mut it = name.chars();
    let first_ok = it.next().is_some_and(|c| c.is_ascii_lowercase());
    first_ok && name.len() <= 32 && it.all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_' | '-'))
}

/// The statuses a wait ends on; none given: idle, done or blocked.
pub fn until_states(v: &Value) -> Result<Vec<String>, ErrorBody> {
    let given: Vec<String> = match v {
        Value::Null => Vec::new(),
        Value::String(s) => vec![s.clone()],
        Value::Array(items) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => return Err(invalid("`until` is a list of statuses")),
    };
    if let Some(odd) = given.iter().find(|s| !STATUSES.contains(&s.as_str())) {
        return Err(invalid(format!("unknown status `{odd}`: idle, working, blocked, done or unknown")));
    }
    Ok(if given.is_empty() { ["idle", "done", "blocked"].map(String::from).to_vec() } else { given })
}

/// A session's status: `blocked` waits for the user, `done` finished a turn
/// nobody looked at yet, `idle` waits for a prompt (a finished session too:
/// a prompt resumes it), `unknown` before it starts.
#[cfg(feature = "terminal")]
pub fn status(state: crate::orchestrator::RunState, unseen: bool) -> &'static str {
    use crate::orchestrator::RunState as S;
    match state {
        S::Queued => "unknown",
        S::Working | S::WaitingOnAgent => "working",
        S::Waiting => "blocked",
        S::Idle | S::Done | S::Failed | S::Stopped => {
            if unseen {
                "done"
            } else {
                "idle"
            }
        }
    }
}

/// The most urgent of some statuses (`unknown` for none).
pub fn rollup<'a>(statuses: impl IntoIterator<Item = &'a str>) -> &'static str {
    let rank = |s: &str| STATUSES.iter().position(|x| *x == s).unwrap_or(0);
    let top = statuses.into_iter().map(rank).max().unwrap_or(0);
    STATUSES[top]
}

// ---- keys --------------------------------------------------------------------------------

/// One key press: the key name the terminal encoder knows, the text it
/// types (none for chords and named keys) and its modifiers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeyPress {
    pub key: String,
    pub text: Option<String>,
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
}

/// Named keys that type nothing themselves.
const NAMED: &[(&[&str], &str)] = &[
    (&["enter", "return"], "enter"),
    (&["esc", "escape"], "escape"),
    (&["tab"], "tab"),
    (&["backspace", "bs"], "backspace"),
    (&["left"], "left"),
    (&["right"], "right"),
    (&["up"], "up"),
    (&["down"], "down"),
];

/// Punctuation by name.
const PUNCTUATION: &[(&str, char)] = &[
    ("space", ' '),
    ("minus", '-'),
    ("plus", '+'),
    ("comma", ','),
    ("period", '.'),
    ("slash", '/'),
    ("backslash", '\\'),
    ("quote", '\''),
    ("double_quote", '"'),
    ("double-quote", '"'),
    ("semicolon", ';'),
    ("colon", ':'),
    ("percent", '%'),
    ("ampersand", '&'),
    ("backtick", '`'),
];

/// A key name: modifiers (`ctrl`/`control`, `alt`/`option`/`meta`, `shift`)
/// joined with `+` to a key (`enter`, `esc`, `tab`, arrows, `f1`–`f24`,
/// named punctuation, `space`, or one character; an uppercase letter means
/// shift). `C-c` is `ctrl+c`. `None`: not a key.
pub fn parse_key(s: &str) -> Option<KeyPress> {
    let s = s.trim();
    let s = if s.eq_ignore_ascii_case("c-c") { "ctrl+c" } else { s };
    // The last `+`-separated word is the key; `ctrl++` and `+` mean the plus key.
    let (mods, key): (Vec<&str>, &str) = if s == "+" {
        (vec![], "plus")
    } else if let Some(m) = s.strip_suffix("++") {
        (m.split('+').collect(), "plus")
    } else {
        let mut words: Vec<&str> = s.split('+').collect();
        let key = words.pop()?;
        (words, key)
    };
    let mut press = KeyPress { key: String::new(), text: None, shift: false, ctrl: false, alt: false };
    for m in mods {
        match m.trim().to_ascii_lowercase().as_str() {
            "ctrl" | "control" => press.ctrl = true,
            "alt" | "option" | "meta" => press.alt = true,
            "shift" => press.shift = true,
            _ => return None,
        }
    }
    let key = key.trim();
    let lower = key.to_lowercase();
    if let Some((_, name)) = NAMED.iter().find(|(words, _)| words.contains(&lower.as_str())) {
        press.key = name.to_string();
    } else if let Some((_, c)) = PUNCTUATION.iter().find(|(w, _)| *w == lower) {
        press.key = if *c == ' ' { "space".into() } else { c.to_string() };
        press.text = Some(c.to_string());
    } else if let Some(n) = lower.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()).filter(|n| (1..=24).contains(n)) {
        press.key = format!("f{n}");
    } else {
        let mut chars = key.chars();
        let (Some(c), None) = (chars.next(), chars.next()) else { return None };
        if c.is_ascii_uppercase() {
            press.shift = true;
        }
        press.key = c.to_ascii_lowercase().to_string();
        press.text = Some(c.to_string());
    }
    // A chord's bytes come from the encoder, not from its text.
    if press.ctrl || press.alt {
        press.text = None;
    }
    Some(press)
}

/// Every key checked before any is pressed.
pub fn parse_keys(keys: &[String]) -> Result<Vec<KeyPress>, ErrorBody> {
    if keys.is_empty() {
        return Err(invalid("`keys` is required"));
    }
    keys.iter().map(|k| parse_key(k).ok_or_else(|| bad("invalid_key", format!("unknown key `{k}`")))).collect()
}

/// The `keys` parameter as strings (one string or a list).
pub fn keys_param(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => vec![s.clone()],
        Value::Array(items) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// The bytes for `keys` in the terminal's current keyboard modes.
#[cfg(feature = "terminal")]
pub fn encode_keys(vt: &mut crate::vt::Vt, keys: &[KeyPress]) -> Vec<u8> {
    keys.iter()
        .flat_map(|k| {
            let mods = crate::vt::Mods { shift: k.shift, ctrl: k.ctrl, alt: k.alt, super_key: false };
            vt.encode_key(&k.key, k.text.as_deref(), mods)
        })
        .collect()
}

// ---- reads ---------------------------------------------------------------------------------

/// What part of a terminal a read returns.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadSource {
    /// The screen as drawn.
    Visible,
    /// The last rows of history and screen, soft wraps kept.
    Recent,
    /// The same rows with soft wraps joined (logs).
    RecentUnwrapped,
    /// The text the screen rules read.
    Detection,
}

const SOURCES: &[(&str, ReadSource)] = &[
    ("visible", ReadSource::Visible),
    ("recent", ReadSource::Recent),
    ("recent-unwrapped", ReadSource::RecentUnwrapped),
    ("recent_unwrapped", ReadSource::RecentUnwrapped),
    ("detection", ReadSource::Detection),
];

impl ReadSource {
    /// A source by name; none: `recent`.
    pub fn parse(s: Option<&str>) -> Result<ReadSource, ErrorBody> {
        let want = s.unwrap_or("recent");
        SOURCES.iter().find(|(n, _)| *n == want).map(|(_, r)| *r).ok_or_else(|| invalid(format!("unknown source `{want}`: visible, recent, recent-unwrapped or detection")))
    }

    pub fn name(self) -> &'static str {
        match self {
            ReadSource::Visible => "visible",
            ReadSource::Recent => "recent",
            ReadSource::RecentUnwrapped => "recent-unwrapped",
            ReadSource::Detection => "detection",
        }
    }
}

/// Rows a recent read covers by default.
pub const RECENT_ROWS: u32 = 80;

/// A read's text and whether rows above it were left out.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReadText {
    pub text: String,
    pub truncated: bool,
}

/// The last `n` lines of `text` (all of it without `n`).
pub fn last_lines(text: &str, n: Option<u32>) -> ReadText {
    let lines: Vec<&str> = text.lines().collect();
    match n.map(|n| n as usize).filter(|n| *n < lines.len()) {
        Some(n) => ReadText { text: lines[lines.len() - n..].join("\n"), truncated: true },
        None => ReadText { text: text.to_string(), truncated: false },
    }
}

/// Read a terminal. A full-screen program (alternate screen) has no
/// history, so every source reads its screen.
#[cfg(feature = "terminal")]
pub fn read(vt: &crate::vt::Vt, source: ReadSource, lines: Option<u32>, ansi: bool) -> ReadText {
    let rows = vt.size().1 as u32;
    let total = vt.screen_rows().max(1);
    let top_of_screen = total.saturating_sub(rows);
    if matches!(source, ReadSource::Visible | ReadSource::Detection) {
        let text = if ansi && source == ReadSource::Visible { vt.rows_text(top_of_screen, total - 1, true, false) } else { vt.active_lines().join("\n") };
        return last_lines(text.trim_end(), lines);
    }
    // Count up from the last row in use (the cursor's, or the last with
    // text), not from blank rows under short output.
    let last_used = top_of_screen + (vt.active_lines().len() as u32).max(1) - 1;
    let bottom = vt.cursor_screen().map_or(0, |(_, y)| y).max(last_used).min(total - 1);
    let first = (bottom + 1).saturating_sub(lines.unwrap_or(RECENT_ROWS).max(1));
    ReadText { text: vt.rows_text(first, bottom, ansi, source == ReadSource::RecentUnwrapped), truncated: first > 0 }
}

/// What `pane.wait` looks for, one line at a time.
pub enum Matcher {
    Text(String),
    Pattern(regex::Regex),
}

impl Matcher {
    /// From `text` or `regex` in a request.
    pub fn from_params(p: &Value) -> Result<Matcher, ErrorBody> {
        let get = |k: &str| p[k].as_str().filter(|s| !s.is_empty());
        match (get("text"), get("regex")) {
            (Some(t), None) => Ok(Matcher::Text(t.to_string())),
            (None, Some(r)) => regex::Regex::new(r).map(Matcher::Pattern).map_err(|e| invalid(format!("bad regex: {e}"))),
            _ => Err(invalid("give one of `text` or `regex`")),
        }
    }

    /// The first line of `text` that matches.
    pub fn find<'a>(&self, text: &'a str) -> Option<&'a str> {
        text.lines().find(|line| match self {
            Matcher::Text(t) => line.contains(t.as_str()),
            Matcher::Pattern(re) => re.is_match(line),
        })
    }
}

// ---- display notes ----------------------------------------------------------------------------

/// A reporter's name: up to 80 ASCII letters, digits, `:`, `.`, `_`, `-`.
pub fn valid_source(s: &str) -> bool {
    (1..=80).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b":._-".contains(&b))
}

fn valid_token(s: &str) -> bool {
    (1..=32).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Display text: control characters become spaces, runs of space collapse,
/// at most 80 characters.
pub fn clean_text(s: &str) -> String {
    let spaced: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    spaced.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect()
}

/// A value that may expire.
#[derive(Clone, Debug)]
struct Expiring<T> {
    value: T,
    until: Option<Instant>,
}

impl<T> Expiring<T> {
    fn alive(&self, now: Instant) -> bool {
        self.until.is_none_or(|u| now < u)
    }
}

/// Limits on notes.
const MAX_TOKENS: usize = 32;
const MAX_TOKENS_PER_CALL: usize = 16;
const MAX_SOURCES: usize = 32;
const MAX_TTL_MS: u64 = 24 * 3600 * 1000;

/// Display-only notes on a terminal, agent or workspace (`*.annotate`):
/// they are shown, never read as the agent's state.
#[derive(Clone, Debug, Default)]
pub struct Notes {
    title: Option<Expiring<String>>,
    agent_label: Option<Expiring<String>>,
    status_text: Option<Expiring<BTreeMap<String, String>>>,
    tokens: BTreeMap<String, Expiring<String>>,
    /// Last number taken, per source.
    seen: HashMap<String, u64>,
}

impl Notes {
    /// Apply an annotate request. With `labels` false only tokens change
    /// (the title, agent label and status texts are refused silently).
    /// Returns whether anything changed; a stale numbered call changes
    /// nothing.
    pub fn annotate(&mut self, p: &Value, labels: bool, now: Instant) -> Result<bool, ErrorBody> {
        let source = p["source"].as_str().unwrap_or_default();
        if !valid_source(source) {
            return Err(invalid("`source`: 1 to 80 letters, digits, `:`, `.`, `_` or `-`"));
        }
        let until = match p["ttl_ms"].as_u64() {
            None => None,
            Some(ms) if (1..=MAX_TTL_MS).contains(&ms) => Some(now + Duration::from_millis(ms)),
            Some(_) => return Err(invalid(format!("`ttl_ms` is 1 to {MAX_TTL_MS}"))),
        };
        let tokens: Vec<(String, Option<String>)> = p["tokens"].as_object().map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().map(clean_text).filter(|v| !v.is_empty()))).collect()).unwrap_or_default();
        if tokens.len() > MAX_TOKENS_PER_CALL {
            return Err(invalid(format!("at most {MAX_TOKENS_PER_CALL} tokens per call")));
        }
        if let Some((odd, _)) = tokens.iter().find(|(k, _)| !valid_token(k)) {
            return Err(invalid(format!("token `{odd}`: 1 to 32 letters, digits, `_` or `-`")));
        }
        let texts: BTreeMap<String, String> = p["status_text"].as_object().map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), clean_text(v.as_str()?)))).collect()).unwrap_or_default();
        if let Some(odd) = texts.keys().find(|k| !STATUSES.contains(&k.as_str())) {
            return Err(invalid(format!("status_text `{odd}`: idle, working, blocked, done or unknown")));
        }
        if let Some(n) = p["seq"].as_u64() {
            match self.seen.get(source) {
                Some(last) if n <= *last => return Ok(false),
                None if self.seen.len() >= MAX_SOURCES => return Err(invalid("too many numbered sources")),
                _ => {}
            }
            self.seen.insert(source.to_string(), n);
        }
        let clears: Vec<&str> = p["clear"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        let mut changed = false;
        if labels {
            for (field, slot) in [("title", &mut self.title), ("agent_label", &mut self.agent_label)] {
                if clears.contains(&field) {
                    changed |= slot.take().is_some();
                } else if let Some(v) = p[field].as_str() {
                    let v = clean_text(v);
                    *slot = (!v.is_empty()).then_some(Expiring { value: v, until });
                    changed = true;
                }
            }
            if clears.contains(&"status_text") {
                changed |= self.status_text.take().is_some();
            } else if !texts.is_empty() {
                self.status_text = Some(Expiring { value: texts, until });
                changed = true;
            }
        }
        for (name, value) in tokens {
            changed = true;
            match value {
                None => {
                    self.tokens.remove(&name);
                }
                Some(v) => {
                    if !self.tokens.contains_key(&name) && self.tokens.len() >= MAX_TOKENS {
                        return Err(invalid(format!("at most {MAX_TOKENS} tokens")));
                    }
                    self.tokens.insert(name, Expiring { value: v, until });
                }
            }
        }
        Ok(changed)
    }

    /// Forget what expired; whether anything did.
    pub fn expire(&mut self, now: Instant) -> bool {
        let before = self.count();
        if self.title.as_ref().is_some_and(|x| !x.alive(now)) {
            self.title = None;
        }
        if self.agent_label.as_ref().is_some_and(|x| !x.alive(now)) {
            self.agent_label = None;
        }
        if self.status_text.as_ref().is_some_and(|x| !x.alive(now)) {
            self.status_text = None;
        }
        self.tokens.retain(|_, t| t.alive(now));
        before != self.count()
    }

    fn count(&self) -> usize {
        self.title.is_some() as usize + self.agent_label.is_some() as usize + self.status_text.is_some() as usize + self.tokens.len()
    }

    pub fn is_empty(&self) -> bool {
        self.count() == 0
    }

    /// The notes as a record field (`None` when there are none).
    pub fn as_json(&self) -> Option<Value> {
        if self.is_empty() {
            return None;
        }
        let mut o = Map::new();
        if let Some(t) = &self.title {
            o.insert("title".into(), json!(t.value));
        }
        if let Some(t) = &self.agent_label {
            o.insert("agent_label".into(), json!(t.value));
        }
        if let Some(t) = &self.status_text {
            o.insert("status_text".into(), json!(t.value));
        }
        if !self.tokens.is_empty() {
            o.insert("tokens".into(), self.tokens.iter().map(|(k, v)| (k.clone(), json!(v.value))).collect::<Map<_, _>>().into());
        }
        Some(Value::Object(o))
    }
}

// ---- layouts ----------------------------------------------------------------------------------

/// A direction as the API spells it.
pub fn dir(s: &str) -> Result<Dir, ErrorBody> {
    match s {
        "left" => Ok(Dir::Left),
        "right" => Ok(Dir::Right),
        "up" => Ok(Dir::Up),
        "down" => Ok(Dir::Down),
        other => Err(invalid(format!("direction `{other}`: left, right, up or down"))),
    }
}

/// Where a split puts the new terminal: `right` (side by side) or `down`.
pub fn split_axis(s: &str) -> Result<Axis, ErrorBody> {
    match s {
        "right" => Ok(Axis::Row),
        "down" => Ok(Axis::Column),
        other => Err(invalid(format!("direction `{other}`: right or down"))),
    }
}

fn axis_word(a: Axis) -> &'static str {
    match a {
        Axis::Row => "row",
        Axis::Column => "column",
    }
}

fn round3(x: f32) -> f64 {
    (x as f64 * 1000.0).round() / 1000.0
}

/// A layout as Cosmo's split tree: `{split: row|column, parts: [{weight,
/// …}]}` over `{terminal: {…}}` leaves; `leaf` describes a terminal.
pub fn export_tree(p: &Pane, leaf: &dyn Fn(&str) -> Value) -> Value {
    match &p.node {
        Node::Terminal(id) => json!({ "terminal": leaf(id) }),
        Node::Split { axis, children } => {
            let total: f32 = children.iter().map(|c| c.weight).sum::<f32>().max(f32::EPSILON);
            let parts: Vec<Value> = children
                .iter()
                .map(|c| {
                    let mut v = export_tree(c, leaf);
                    v["weight"] = json!(round3(c.weight / total));
                    v
                })
                .collect();
            json!({ "split": axis_word(*axis), "parts": parts })
        }
    }
}

/// A terminal a plan asks for.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct PlannedTerminal {
    pub name: Option<String>,
    pub cwd: Option<String>,
    /// Typed into the shell once it is up.
    pub command: Option<Vec<String>>,
}

/// A layout to build (`layout.apply`).
#[derive(Clone, Debug, PartialEq)]
pub enum Plan {
    Terminal(PlannedTerminal),
    Split { axis: Axis, parts: Vec<(f32, Plan)> },
}

const MAX_PLAN_DEPTH: usize = 32;

impl Plan {
    pub fn parse(v: &Value) -> Result<Plan, ErrorBody> {
        Plan::parse_at(v, 0)
    }

    fn parse_at(v: &Value, depth: usize) -> Result<Plan, ErrorBody> {
        if depth > MAX_PLAN_DEPTH {
            return Err(invalid("the layout is nested too deep"));
        }
        if let Some(t) = v.get("terminal") {
            let command = match &t["command"] {
                Value::Null => None,
                Value::Array(words) => Some(words.iter().map(|w| w.as_str().map(str::to_string).ok_or_else(|| invalid("`command` is a list of strings"))).collect::<Result<Vec<_>, _>>()?),
                _ => return Err(invalid("`command` is a list of strings")),
            };
            let text = |k: &str| t[k].as_str().map(str::to_string);
            return Ok(Plan::Terminal(PlannedTerminal { name: text("name"), cwd: text("cwd"), command: command.filter(|c| !c.is_empty()) }));
        }
        let axis = match v["split"].as_str() {
            Some("row") => Axis::Row,
            Some("column") => Axis::Column,
            _ => return Err(invalid("a layout node is {terminal: …} or {split: row|column, parts: […]}")),
        };
        let parts = v["parts"].as_array().filter(|p| p.len() >= 2).ok_or_else(|| invalid("a split has at least two `parts`"))?;
        let parts = parts
            .iter()
            .map(|part| {
                let w = part["weight"].as_f64().unwrap_or(1.0) as f32;
                if !(w.is_finite() && w > 0.0) {
                    return Err(invalid("a part's `weight` is a positive number"));
                }
                Ok((w, Plan::parse_at(part, depth + 1)?))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Plan::Split { axis, parts })
    }

    /// The terminals, in reading order.
    pub fn terminals(&self) -> Vec<&PlannedTerminal> {
        match self {
            Plan::Terminal(t) => vec![t],
            Plan::Split { parts, .. } => parts.iter().flat_map(|(_, p)| p.terminals()).collect(),
        }
    }

    /// Cosmo's tree with `ids` (one per terminal, in [`Plan::terminals`] order).
    pub fn build(&self, ids: &mut impl Iterator<Item = String>) -> Option<Pane> {
        match self {
            Plan::Terminal(_) => Some(Pane::terminal(ids.next()?)),
            Plan::Split { axis, parts } => {
                let mut children = Vec::with_capacity(parts.len());
                for (w, p) in parts {
                    let mut c = p.build(ids)?;
                    c.weight = *w;
                    children.push(c);
                }
                Some(Pane { weight: 1.0, node: Node::Split { axis: *axis, children } })
            }
        }
    }
}

/// Where each terminal of a layout sits, in cells (`cols` × `rows`), and
/// every divider (`split`: the path to its split, `index`: the part before it).
pub fn geometry(p: &Pane, cols: u16, rows: u16, handle: &dyn Fn(&str) -> String) -> (Vec<Value>, Vec<Value>) {
    let cells = |r: Rect| json!({ "x": r.x.round() as u16, "y": r.y.round() as u16, "width": r.w.round() as u16, "height": r.h.round() as u16 });
    let whole = Rect { x: 0.0, y: 0.0, w: cols as f32, h: rows as f32 };
    let terminals = p.rects(whole).into_iter().map(|(id, r)| json!({ "terminal": handle(&id), "cells": cells(r) })).collect();
    let mut dividers = Vec::new();
    let mut stack: Vec<(&Pane, Rect, Vec<usize>)> = vec![(p, whole, vec![])];
    while let Some((node, area, path)) = stack.pop() {
        let Node::Split { axis, children } = &node.node else { continue };
        let total: f32 = children.iter().map(|c| c.weight).sum::<f32>().max(f32::EPSILON);
        let mut offset = 0.0;
        for (i, child) in children.iter().enumerate() {
            let share = child.weight / total;
            let r = match axis {
                Axis::Row => Rect { x: area.x + area.w * offset, y: area.y, w: area.w * share, h: area.h },
                Axis::Column => Rect { x: area.x, y: area.y + area.h * offset, w: area.w, h: area.h * share },
            };
            if i + 1 < children.len() {
                dividers.push(json!({ "split": path, "index": i, "axis": axis_word(*axis), "ratio": round3(share / (share + children[i + 1].weight / total)) }));
            }
            offset += share;
            let mut sub = path.clone();
            sub.push(i);
            stack.push((child, r, sub));
        }
    }
    (terminals, dividers)
}

/// A command as words typed into a shell (quoted when needed).
pub fn command_line(argv: &[String]) -> String {
    let quote = |a: &String| {
        if !a.is_empty() && !a.chars().any(|c| c.is_whitespace() || c == '"' || c == '\'') {
            a.clone()
        } else {
            format!("\"{}\"", a.replace('"', "\\\""))
        }
    };
    argv.iter().map(quote).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests;
