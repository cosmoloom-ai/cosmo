//! Reading an agent's state off its terminal screen.
//!
//! Every agent Cosmo knows has a *rule set* (`detect/rules/<agent>.toml`):
//! a list of rules, each saying "when the screen looks like this, the agent
//! is working / waiting for the user / idle". A rule's `when` is a small
//! boolean expression over parts of the screen ([`places`], [`expr`]):
//!
//! ```toml
//! agent = "claude"
//! names = ["claude-code"]
//! revision = "2026.12.11"
//!
//! [[rule]]
//! id = "permission-dialog"
//! state = "blocked"        # working | blocked | idle | hold | unsure
//! rank = 80                # the matching rule with the highest rank wins
//! shows = true             # the screen itself shows that state
//! in = "tail(12)"          # where tests without a place look (default: screen)
//! when = 'has "do you want to proceed?" and line /^\s*❯?\s*1\.\s*Yes/'
//! ```
//!
//! `hold` means the screen shows something that says nothing about the state
//! (a transcript viewer, a picker): the terminal keeps what it had. `unsure`
//! wins over lower rules but leaves the decision to the terminal's other
//! signals. When no rule matches there is no verdict at all.
//!
//! **Local rule files**: `<config>/screen-rules/<agent>.toml` replaces the
//! built-in set of that agent. A file that cannot be read or compiled, or that
//! is written for another agent, is ignored with a warning. Files are read at
//! the first lookup and again on [`reload`] (`cosmo agent manifests --reload`).
//!
//! **Explain** ([`explain`], `cosmo agent explain`): every rule checked, the
//! winner, where the rules came from, and why nothing decided.

mod expr;
pub mod places;

use places::Place;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

/// The rule language version this engine understands (`needs_engine`).
pub const ENGINE: u32 = 1;

/// Most rules in one set.
const MAX_RULES: usize = 128;

/// What a rule says the agent is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Idle,
    Working,
    Blocked,
    Unknown,
}

impl State {
    pub fn label(self) -> &'static str {
        match self {
            State::Idle => "idle",
            State::Working => "working",
            State::Blocked => "blocked",
            State::Unknown => "unknown",
        }
    }
}

/// What a rule reads: the screen text and the terminal's OSC strings.
#[derive(Clone, Copy, Debug, Default)]
pub struct Screen<'a> {
    /// The active lines, joined with `\n`.
    pub text: &'a str,
    /// The window title (OSC 0 / 2).
    pub title: &'a str,
    /// The last progress report (OSC 9;4), empty when there is none.
    pub progress: &'a str,
}

/// The rule that decided.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Verdict<'r> {
    pub state: State,
    pub rule: &'r str,
    /// Keep the previous state: the screen says nothing about it.
    pub hold: bool,
    /// The screen shows the state itself (a dialog, a working footer).
    pub shows: bool,
}

// ---- rule files -----------------------------------------------------------------

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileSet {
    agent: String,
    #[serde(default)]
    names: Vec<String>,
    revision: Option<String>,
    needs_engine: Option<u32>,
    #[serde(default)]
    rule: Vec<FileRule>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileRule {
    id: String,
    state: String,
    #[serde(default)]
    rank: i32,
    #[serde(default)]
    shows: bool,
    #[serde(rename = "in")]
    place: Option<String>,
    when: String,
}

/// One compiled rule.
#[derive(Debug)]
struct Rule {
    id: String,
    state: State,
    hold: bool,
    rank: i32,
    shows: bool,
    when: expr::Node,
    /// The expression as written (for explain).
    source: String,
    places: Vec<Place>,
}

/// A compiled rule set.
#[derive(Debug)]
pub struct RuleSet {
    /// The agent label (`claude`, `agy`, …).
    pub agent: String,
    /// Other names the agent goes by.
    pub names: Vec<String>,
    pub revision: Option<String>,
    rules: Vec<Rule>,
    /// Rule indexes, highest rank first (file order among equal ranks).
    order: Vec<usize>,
}

/// `tail(12)` and the like, as written in a rule's `in`.
fn parse_place(spec: &str) -> Result<Place, String> {
    let s = spec.trim();
    match s.split_once('(') {
        Some((word, rest)) => {
            let n = rest.strip_suffix(')').and_then(|n| n.trim().parse::<u16>().ok()).ok_or_else(|| format!("bad place `{s}`"))?;
            Place::parse(word.trim(), Some(n))
        }
        None => Place::parse(s, None),
    }
}

/// Parse and compile a rule file.
pub fn compile(text: &str) -> Result<RuleSet, String> {
    let file: FileSet = toml::from_str(text).map_err(|e| e.to_string())?;
    if let Some(v) = file.needs_engine.filter(|v| *v > ENGINE) {
        return Err(format!("the rules need engine {v}; this is engine {ENGINE}"));
    }
    if file.agent.trim().is_empty() {
        return Err("`agent` must name the agent".into());
    }
    if file.rule.is_empty() {
        return Err("a rule set needs at least one [[rule]]".into());
    }
    if file.rule.len() > MAX_RULES {
        return Err(format!("{} rules; at most {MAX_RULES}", file.rule.len()));
    }
    let mut rules = Vec::with_capacity(file.rule.len());
    for r in file.rule {
        let id = r.id.trim().to_string();
        if id.is_empty() {
            return Err("a rule needs an `id`".into());
        }
        if rules.iter().any(|x: &Rule| x.id == id) {
            return Err(format!("two rules are called {id}"));
        }
        let fail = |e: String| format!("rule {id}: {e}");
        let (state, hold) = match r.state.as_str() {
            "working" => (State::Working, false),
            "blocked" => (State::Blocked, false),
            "idle" => (State::Idle, false),
            "unsure" => (State::Unknown, false),
            "hold" => (State::Unknown, true),
            other => return Err(fail(format!("unknown state `{other}`: working, blocked, idle, hold or unsure"))),
        };
        if r.shows && state == State::Unknown {
            return Err(fail("only a working, blocked or idle rule can `show` its state".into()));
        }
        let default = match &r.place {
            Some(p) => parse_place(p).map_err(fail)?,
            None => Place::Screen,
        };
        let when = expr::compile(&r.when, default).map_err(fail)?;
        let mut used = vec![];
        when.places(&mut used);
        rules.push(Rule { id, state, hold, rank: r.rank, shows: r.shows, when, source: r.when.split_whitespace().collect::<Vec<_>>().join(" "), places: used });
    }
    let mut order: Vec<usize> = (0..rules.len()).collect();
    order.sort_by_key(|&i| std::cmp::Reverse(rules[i].rank));
    Ok(RuleSet { agent: file.agent.trim().to_string(), names: file.names, revision: file.revision, rules, order })
}

/// One rule as explain reports it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checked {
    pub id: String,
    pub rank: i32,
    pub state: State,
    pub hold: bool,
    pub shows: bool,
    pub hit: bool,
    pub when: String,
    /// (place, bytes, excerpt) for each place the rule reads.
    pub seen: Vec<(String, usize, String)>,
}

impl RuleSet {
    /// Whether the set answers to `label`.
    pub fn answers_to(&self, label: &str) -> bool {
        self.agent == label || self.names.iter().any(|n| n == label)
    }

    /// The deciding rule for `screen`, or `None` when no rule matches.
    pub fn read(&self, screen: Screen<'_>) -> Option<Verdict<'_>> {
        let mut view = expr::View::new(screen);
        let rule = self.order.iter().map(|&i| &self.rules[i]).find(|r| r.when.eval(&mut view))?;
        Some(Verdict { state: rule.state, rule: &rule.id, hold: rule.hold, shows: rule.shows })
    }

    /// Every rule checked against `screen`, in file order.
    pub fn check_all(&self, screen: Screen<'_>) -> Vec<Checked> {
        let mut view = expr::View::new(screen);
        self.rules
            .iter()
            .map(|r| Checked {
                id: r.id.clone(),
                rank: r.rank,
                state: r.state,
                hold: r.hold,
                shows: r.shows,
                hit: r.when.eval(&mut view),
                when: r.source.clone(),
                seen: r.places.iter().map(|p| { let t = view.text(*p); (p.name(), t.len(), excerpt(t)) }).collect(),
            })
            .collect()
    }
}

/// The last 200 characters of a text, marked when cut.
fn excerpt(text: &str) -> String {
    let n = text.chars().count();
    if n <= 200 {
        return text.to_string();
    }
    let tail: String = text.chars().skip(n - 200).collect();
    format!("…{tail}")
}

// ---- the built-in sets -------------------------------------------------------------

const BUILT_IN: &[(&str, &str)] = &[
    ("agy", include_str!("detect/rules/antigravity.toml")),
    ("amp", include_str!("detect/rules/amp.toml")),
    ("claude", include_str!("detect/rules/claude.toml")),
    ("cline", include_str!("detect/rules/cline.toml")),
    ("codex", include_str!("detect/rules/codex.toml")),
    ("copilot", include_str!("detect/rules/copilot.toml")),
    ("cursor", include_str!("detect/rules/cursor.toml")),
    ("devin", include_str!("detect/rules/devin.toml")),
    ("droid", include_str!("detect/rules/droid.toml")),
    ("gemini", include_str!("detect/rules/gemini.toml")),
    ("grok", include_str!("detect/rules/grok.toml")),
    ("hermes", include_str!("detect/rules/hermes.toml")),
    ("kilo", include_str!("detect/rules/kilo.toml")),
    ("kimi", include_str!("detect/rules/kimi.toml")),
    ("kiro", include_str!("detect/rules/kiro.toml")),
    ("letta", include_str!("detect/rules/letta.toml")),
    ("maki", include_str!("detect/rules/maki.toml")),
    ("muse", include_str!("detect/rules/muse.toml")),
    ("opencode", include_str!("detect/rules/opencode.toml")),
    ("pi", include_str!("detect/rules/pi.toml")),
    ("qodercli", include_str!("detect/rules/qodercli.toml")),
    ("qwen", include_str!("detect/rules/qwen.toml")),
];

fn built_ins() -> &'static [RuleSet] {
    static SETS: OnceLock<Vec<RuleSet>> = OnceLock::new();
    SETS.get_or_init(|| {
        BUILT_IN
            .iter()
            .map(|(label, text)| {
                let set = compile(text).unwrap_or_else(|e| panic!("built-in screen rules for {label}: {e}"));
                assert_eq!(set.agent, *label, "built-in screen rules filed under the wrong agent");
                set
            })
            .collect()
    })
}

/// The built-in set for an agent label or one of its other names.
pub fn built_in(label: &str) -> Option<&'static RuleSet> {
    built_ins().iter().find(|s| s.answers_to(label))
}

/// The agent label of a Cosmo catalogue id (`AgentSpec::id`).
pub fn catalogue_label(agent_id: &str) -> Option<&'static str> {
    const MAP: &[(&str, &[&str])] = &[
        ("claude", &["claude_code", "claude_agent_teams"]),
        ("codex", &["codex"]),
        ("gemini", &["gemini"]),
        ("agy", &["antigravity"]),
        ("copilot", &["copilot"]),
        ("cursor", &["cursor"]),
        ("opencode", &["opencode", "opencode2"]),
        ("grok", &["grok"]),
        ("kimi", &["kimi"]),
        ("qwen", &["qwen_code"]),
        ("kiro", &["kiro"]),
        ("amp", &["amp"]),
        ("kilo", &["kilocode"]),
        ("cline", &["cline"]),
        ("droid", &["droid"]),
        ("devin", &["devin"]),
        ("qodercli", &["qoder", "qoder_cn"]),
        ("pi", &["pi"]),
        ("muse", &["muse"]),
        ("hermes", &["hermes"]),
    ];
    MAP.iter().find(|(_, ids)| ids.contains(&agent_id)).map(|(label, _)| *label)
}

// ---- local rule files ----------------------------------------------------------------

/// Where an agent's active rules come from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Origin {
    BuiltIn,
    /// A local file in the override folder.
    File(PathBuf),
}

impl Origin {
    /// `built-in`, or the file's path.
    pub fn label(&self) -> String {
        match self {
            Origin::BuiltIn => "built-in".into(),
            Origin::File(p) => p.display().to_string(),
        }
    }
}

/// An agent's active rules.
#[derive(Clone, Debug)]
pub struct Active {
    pub agent: String,
    pub rules: &'static RuleSet,
    pub origin: Origin,
    /// Why a local file was not used.
    pub warning: Option<String>,
}

#[derive(Default)]
struct Table {
    /// The override folder (`None`: the one in Cosmo's config folder).
    folder: Option<PathBuf>,
    /// Active sets by agent label; empty until first read.
    by_agent: HashMap<String, Active>,
}

fn table() -> &'static RwLock<Table> {
    static T: OnceLock<RwLock<Table>> = OnceLock::new();
    T.get_or_init(Default::default)
}

/// The folder local rule files are read from. Tests never read the user's.
pub fn override_dir() -> PathBuf {
    let chosen = table().read().ok().and_then(|t| t.folder.clone());
    chosen.unwrap_or_else(|| if cfg!(test) { std::env::temp_dir().join("cosmo-test-no-screen-rules") } else { crate::config::AppConfig::dir().join("screen-rules") })
}

/// Read local files from `dir` from now on (tests, a second config) and
/// load them.
pub fn set_override_dir(dir: &Path) -> Vec<Active> {
    if let Ok(mut t) = table().write() {
        t.folder = Some(dir.to_path_buf());
    }
    reload()
}

/// A local file's rules for `agent`, or why they are not used.
fn local(agent: &str, path: &Path) -> Result<&'static RuleSet, String> {
    let shown = path.display();
    let text = std::fs::read_to_string(path).map_err(|e| format!("{shown} was not used: it could not be read ({e})"))?;
    let set = compile(&text).map_err(|e| format!("{shown} was not used: it does not compile ({e})"))?;
    if !set.answers_to(agent) {
        return Err(format!("{shown} was not used: it is written for {}, not {agent}", set.agent));
    }
    // Reloads are rare; a terminal still holding the old set keeps a valid one.
    Ok(Box::leak(Box::new(set)))
}

/// Read the override folder again. Returns every agent's active rules.
pub fn reload() -> Vec<Active> {
    let dir = override_dir();
    let mut by_agent = HashMap::new();
    for set in built_ins() {
        let file = dir.join(format!("{}.toml", set.agent));
        let mut active = Active { agent: set.agent.clone(), rules: set, origin: Origin::BuiltIn, warning: None };
        if file.is_file() {
            match local(&set.agent, &file) {
                Ok(mine) => {
                    active.rules = mine;
                    active.origin = Origin::File(file);
                }
                Err(why) => active.warning = Some(why),
            }
        }
        by_agent.insert(set.agent.clone(), active);
    }
    if let Ok(mut t) = table().write() {
        t.by_agent = by_agent;
    }
    list()
}

/// Every agent's active rules, sorted by agent.
pub fn list() -> Vec<Active> {
    loaded();
    let mut v: Vec<Active> = table().read().map(|t| t.by_agent.values().cloned().collect()).unwrap_or_default();
    v.sort_by(|a, b| a.agent.cmp(&b.agent));
    v
}

fn loaded() {
    if table().read().is_ok_and(|t| t.by_agent.is_empty()) {
        reload();
    }
}

/// The active rules for an agent label or one of its other names.
pub fn active(label: &str) -> Option<Active> {
    let agent = built_in(label)?.agent.clone();
    loaded();
    table().read().ok()?.by_agent.get(&agent).cloned()
}

/// The set to read with now for one picked earlier: that agent's active set
/// (a local file edited since, or the built-in one again).
pub fn latest(set: &'static RuleSet) -> &'static RuleSet {
    active(&set.agent).map_or(set, |a| a.rules)
}

/// The active rules for a Cosmo catalogue id.
pub fn for_agent(agent_id: &str) -> Option<&'static RuleSet> {
    active(catalogue_label(agent_id)?).map(|a| a.rules)
}

/// The active rules for an agent label (`claude`, `agy`).
pub fn for_label(label: &str) -> Option<&'static RuleSet> {
    active(label).map(|a| a.rules)
}

// ---- explain --------------------------------------------------------------------------

/// The reason given when a known agent's screen matched no rule.
pub const NO_RULE_MATCHED: &str = "no rule matched: a known agent reads as idle";

/// Why `label`'s screen reads as it does, as JSON.
pub fn explain(label: &str, screen: Screen<'_>) -> Value {
    let Some(a) = active(label) else {
        return json!({
            "agent": label,
            "verdict": "unknown",
            "rules": null,
            "winner": null,
            "shows": false,
            "hold": false,
            "fallback": null,
            "warning": format!("Cosmo has no screen rules for {label}"),
            "checked": [],
        });
    };
    let checked = a.rules.check_all(screen);
    // The highest rank wins; the first one on a tie.
    let winner = checked.iter().filter(|c| c.hit).fold(None::<&Checked>, |best, c| match best {
        Some(b) if b.rank >= c.rank => Some(b),
        _ => Some(c),
    });
    let verdict = winner.map_or(State::Idle, |w| w.state);
    let rows: Vec<Value> = checked
        .iter()
        .map(|c| {
            json!({
                "id": c.id,
                "rank": c.rank,
                "state": if c.hold { "hold" } else { c.state.label() },
                "hit": c.hit,
                "when": c.when,
                "seen": c.seen.iter().map(|(p, n, x)| json!({ "place": p, "bytes": n, "excerpt": x })).collect::<Vec<_>>(),
            })
        })
        .collect();
    json!({
        "agent": a.agent,
        "verdict": verdict.label(),
        "rules": { "origin": a.origin.label(), "revision": a.rules.revision },
        "winner": winner.map(|w| json!({ "id": w.id, "rank": w.rank, "state": if w.hold { "hold" } else { w.state.label() }, "when": w.when })),
        "shows": winner.is_some_and(|w| w.shows),
        "hold": winner.is_some_and(|w| w.hold),
        "fallback": winner.is_none().then_some(NO_RULE_MATCHED),
        "warning": a.warning,
        "checked": rows,
    })
}

/// Explain as text; `verbose` lists every rule checked.
pub fn explain_text(e: &Value, verbose: bool) -> String {
    let get = |k: &str| e[k].as_str().unwrap_or_default().to_string();
    let mut out = vec![format!("agent: {}", e["agent"].as_str().unwrap_or("?"))];
    let decided = e["decided_by"].as_str().map(|d| format!("  (decided by {d})")).unwrap_or_default();
    out.push(format!("verdict: {}{decided}", e["verdict"].as_str().unwrap_or("unknown")));
    if let Some(r) = e["report"].as_object() {
        let field = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or("?").to_string();
        out.push(format!("reported by {}: {}", field("source"), field("state")));
    }
    match e["rules"].as_object() {
        Some(r) => out.push(format!("rules: {} (revision {})", r.get("origin").and_then(Value::as_str).unwrap_or("?"), r.get("revision").and_then(Value::as_str).unwrap_or("-"))),
        None => out.push("rules: none".into()),
    }
    match e["winner"].as_object() {
        Some(w) => {
            let id = w.get("id").and_then(Value::as_str).unwrap_or("?");
            out.push(format!("winner: {id}  rank {} → {}", w.get("rank").and_then(Value::as_i64).unwrap_or(0), w.get("state").and_then(Value::as_str).unwrap_or("?")));
            out.push(format!("  when: {}", w.get("when").and_then(Value::as_str).unwrap_or("")));
            let seen = e["checked"].as_array().into_iter().flatten().find(|c| c["id"] == id).and_then(|c| c["seen"][0]["excerpt"].as_str());
            if let Some(s) = seen {
                out.push(format!("  saw: {s:?}"));
            }
        }
        None => out.push("winner: none".into()),
    }
    for k in ["fallback", "screen_skipped", "warning"] {
        let v = get(k);
        if !v.is_empty() {
            out.push(format!("{k}: {v}"));
        }
    }
    if verbose {
        let yes = |k: &str| if e[k].as_bool() == Some(true) { "yes" } else { "no" };
        out.push(format!("shows: {}  hold: {}", yes("shows"), yes("hold")));
        if let Some(rows) = e["checked"].as_array().filter(|r| !r.is_empty()) {
            out.push("checked:".into());
            for r in rows {
                out.push(format!(
                    "  {} {}  rank {}  {}",
                    if r["hit"].as_bool() == Some(true) { "+" } else { "-" },
                    r["id"].as_str().unwrap_or("?"),
                    r["rank"].as_i64().unwrap_or(0),
                    r["state"].as_str().unwrap_or("?"),
                ));
            }
        }
    }
    out.join("\n")
}

#[cfg(test)]
mod tests;
