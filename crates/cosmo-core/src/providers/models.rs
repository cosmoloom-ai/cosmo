//! Which models an agent offers. Agents whose CLI can print its models are
//! asked (off the UI thread, time-limited) and the answer is cached in the
//! agent's settings ([`ProviderSettings::listed`]); the others offer the
//! catalogue's list.

use super::{AgentKind, Effort, api_key_env, resolve_command};
use crate::config::ProviderSettings;
use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// A model as pickers show it: `id` goes to the CLI, `label` on screen.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelEntry {
    pub id: String,
    pub label: String,
}

impl ModelEntry {
    pub fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self { id: id.into(), label: label.into() }
    }
}

/// The models a CLI listed last and when (Unix seconds).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ListedModels {
    pub at: u64,
    pub models: Vec<ModelEntry>,
}

/// The command that lists an agent's models (arguments after the
/// executable) and the shape of what it prints.
#[derive(Clone, Copy, Debug)]
pub struct ModelListing {
    pub args: &'static [&'static str],
    pub reply: Reply,
}

/// Shapes of model listings.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reply {
    /// One id per line.
    IdPerLine,
    /// `id<TAB>label` rows (Antigravity).
    TabSeparated,
    /// `id - Name`, maybe marked `(current, default)` (Cursor).
    DashLabelled,
    /// A whitespace table: provider, model and four more columns (Pi).
    Table,
    /// `*`/`-` bullets below `Available models:` (Grok).
    Bulleted,
    /// `{"models":[{selector | provider+id, name}]}` (OMP).
    OmpJson,
    /// `provider/model` lines, each maybe followed by a JSON block.
    IdThenJson,
    /// `{"models":[{"model_id"}]}` (Kiro).
    KiroJson,
    /// `Display Name (id)` or a bare id (Qwen Code, Qoder CN).
    NameThenId,
    /// Claude Code's `list_models` control request.
    ClaudeControl,
    /// Codex's app-server `model/list`.
    CodexRpc,
}

const TIME_LIMIT: Duration = Duration::from_secs(30);
/// Cached listings older than this are refreshed when a picker opens.
pub const MAX_AGE_SECS: u64 = 86_400;
/// A failed listing waits this long before Cosmo tries again by itself.
const RETRY_PAUSE: Duration = Duration::from_secs(3600);

pub fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

// ---- picker choices ----------------------------------------------------------

impl ProviderSettings {
    /// What pickers offer ("default" not included): the last listing
    /// (Antigravity's levels folded into families), else the catalogue's
    /// models; then the user's extra ids.
    pub fn model_choices(&self) -> Vec<ModelEntry> {
        let mut out = match self.listed.as_ref().map(|l| &l.models).filter(|m| !m.is_empty()) {
            Some(models) if self.kind == AgentKind::ANTIGRAVITY => antigravity_choices(models),
            Some(models) => models.clone(),
            None => self.kind.spec().models.iter().map(|&(id, label)| ModelEntry::new(id, label)).collect(),
        };
        for tag in &self.local_tags {
            out.push(ModelEntry::new(format!("ollama:{tag}"), format!("Ollama · {tag}")));
        }
        for extra in self.extra_models.iter().filter(|e| *e != "default") {
            if out.iter().all(|m| &m.id != extra) {
                out.push(ModelEntry::new(extra.clone(), label_from_id(extra)));
            }
        }
        out
    }

    /// The name shown for a model id.
    pub fn model_label(&self, id: &str) -> String {
        let chosen = self.model_choices().into_iter().find(|m| m.id == id).map(|m| m.label);
        let listed = || self.listed.as_ref()?.models.iter().find(|m| m.id == id).map(|m| m.label.clone());
        chosen.or_else(listed).unwrap_or_else(|| label_from_id(id))
    }

    /// No listing yet, an empty one, or one older than [`MAX_AGE_SECS`].
    pub fn listing_stale(&self, now: u64) -> bool {
        match &self.listed {
            Some(l) if !l.models.is_empty() => now.saturating_sub(l.at) > MAX_AGE_SECS,
            _ => true,
        }
    }
}

/// Cosmo lists models only for agents with a listing command and a model
/// flag that are available on this system.
pub fn can_list(kind: AgentKind) -> bool {
    let spec = kind.spec();
    (kind == AgentKind::OLLAMA || spec.list_models.is_some()) && spec.model_flag.is_some() && spec.available_here()
}

// ---- one listing per agent at a time ----------------------------------------

#[derive(Default, Clone, Copy)]
struct Run {
    active: bool,
    started: Option<Instant>,
}

fn runs() -> std::sync::MutexGuard<'static, HashMap<AgentKind, Run>> {
    static RUNS: OnceLock<Mutex<HashMap<AgentKind, Run>>> = OnceLock::new();
    RUNS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Reserve a listing run. Refused while one runs, and (without `force`) when
/// the cache is fresh or the last try was within the hour. Never in tests
/// (or with `COSMO_NO_MODEL_LISTING`): real CLIs must not start there.
pub fn begin(settings: &ProviderSettings, force: bool) -> bool {
    if cfg!(test) || std::env::var_os("COSMO_NO_MODEL_LISTING").is_some() || !can_list(settings.kind) {
        return false;
    }
    if !force && !settings.listing_stale(now_secs()) {
        return false;
    }
    let mut all = runs();
    let run = all.entry(settings.kind).or_default();
    let recent = run.started.is_some_and(|t| t.elapsed() < RETRY_PAUSE);
    if run.active || (recent && !force) {
        return false;
    }
    *run = Run { active: true, started: Some(Instant::now()) };
    true
}

/// Release what [`begin`] reserved.
pub fn finish(kind: AgentKind) {
    runs().entry(kind).or_default().active = false;
}

pub fn running(kind: AgentKind) -> bool {
    runs().get(&kind).is_some_and(|r| r.active)
}

// ---- asking the CLI ------------------------------------------------------------

/// What Claude Code reads on stdin to answer with its models.
pub const CLAUDE_LIST_STDIN: &str = "{\"type\":\"control_request\",\"request_id\":\"cosmo-model-discovery\",\"request\":{\"subtype\":\"list_models\"}}\n";

/// Resolve a blank selection off the UI thread. Codex otherwise tries to
/// pull its own default model, even if a different local model is installed.
pub(crate) fn local_default(settings: &ProviderSettings, model: &str) -> Result<String> {
    if settings.kind != AgentKind::OLLAMA || (!model.is_empty() && model != "default") {
        return Ok(model.to_owned());
    }
    list(settings)?.into_iter().next().map(|m| m.id).context("No local Ollama model installed")
}

/// Run the agent's listing (blocking, up to 30 s). The executable is found
/// on PATH and started with fixed arguments, no shell involved.
pub fn list(settings: &ProviderSettings) -> Result<Vec<ModelEntry>> {
    let kind = settings.kind;
    if kind == AgentKind::OLLAMA {
        let models = crate::session::ollama::tags(settings.local_port())?;
        if models.is_empty() {
            bail!("No local models found. Download one with ollama pull.");
        }
        return Ok(models.into_iter().map(|name| ModelEntry::new(&name, &name)).collect());
    }
    let Some(listing) = kind.spec().list_models else { bail!("{} cannot list its models", kind.label()) };
    let program = resolve_command(settings);
    if crate::process::which(&program).is_none() {
        bail!("{} is not installed", kind.label());
    }
    // Outside any project, so no project config changes the answer.
    let folder = crate::home::dir().unwrap_or_else(std::env::temp_dir);
    let env = api_key_env(kind, settings);
    let env_pairs: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let found = match listing.reply {
        Reply::CodexRpc => codex::list(&program, listing.args, &folder, &env)?,
        Reply::ClaudeControl => {
            // Hooks are switched off through a settings file (no JSON in argv).
            let settings_file = std::env::temp_dir().join("cosmo-claude-list-models.json");
            std::fs::write(&settings_file, r#"{"disableAllHooks":true}"#).context("writing a temporary settings file")?;
            let settings_arg = settings_file.to_string_lossy().into_owned();
            let args: Vec<&str> = listing.args.iter().copied().chain(["--strict-mcp-config", "--settings", settings_arg.as_str()]).collect();
            let out = crate::process::run_limited_input(&program, &args, &folder, &env_pairs, Some(CLAUDE_LIST_STDIN), TIME_LIMIT)?;
            parse(Reply::ClaudeControl, &out)
        }
        reply => parse(reply, &crate::process::run_limited(&program, listing.args, &folder, &env_pairs, TIME_LIMIT)?),
    };
    if found.is_empty() {
        bail!("{} listed no models", kind.label());
    }
    Ok(found)
}

/// Read a listing's output (not for [`Reply::CodexRpc`], which is a dialogue).
pub fn parse(reply: Reply, out: &str) -> Vec<ModelEntry> {
    let found = match reply {
        Reply::IdPerLine => out.lines().map(str::trim).filter(|l| !l.is_empty() && !l.contains(char::is_whitespace)).map(generated).collect(),
        Reply::TabSeparated => read::tab_separated(out),
        Reply::DashLabelled => out.lines().filter_map(read::dash_labelled).collect(),
        Reply::Table => out.lines().filter_map(read::table_row).collect(),
        Reply::Bulleted => read::bulleted(out),
        Reply::OmpJson => read::omp(out),
        Reply::IdThenJson => read::id_then_json(out),
        Reply::KiroJson => read::kiro(out),
        Reply::NameThenId => out.lines().filter_map(read::name_then_id).collect(),
        Reply::ClaudeControl => claude::models(out),
        Reply::CodexRpc => Vec::new(),
    };
    distinct(found)
}

/// Without empty ids and repeats (the first one stays).
fn distinct(models: Vec<ModelEntry>) -> Vec<ModelEntry> {
    let mut seen = HashSet::new();
    models.into_iter().filter(|m| !m.id.is_empty() && seen.insert(m.id.clone())).collect()
}

fn generated(id: &str) -> ModelEntry {
    ModelEntry::new(id, label_from_id(id))
}

// ---- generated labels ------------------------------------------------------

/// A readable name for a model id: words capitalised, version numbers
/// joined with dots (`claude-opus-5-5` → `Claude Opus 5.5`), `gpt` as `GPT`,
/// a context suffix spelled out (`opus[1m]` → `Opus (1M context)`). Runs of
/// two-digit numbers (dates) stay separate.
pub fn label_from_id(id: &str) -> String {
    let (base, suffix) = match id.strip_suffix(']').and_then(|s| s.rsplit_once('[')) {
        Some((base, size)) if is_context_size(size) => (base, format!(" ({} context)", size.to_uppercase())),
        _ => (id, String::new()),
    };
    let tokens: Vec<&str> = base.split(['/', '-']).filter(|t| !t.is_empty()).collect();
    let mut words = Vec::new();
    let mut rest = tokens.as_slice();
    while let Some((&first, tail)) = rest.split_first() {
        words.push(capitalised(first));
        rest = tail;
        if first.bytes().all(|b| b.is_ascii_alphabetic()) {
            let version_len = rest.iter().take_while(|t| is_version_number(t)).count();
            let version = &rest[..version_len];
            if version_len >= 2 && !version.iter().all(|t| t.len() == 2) {
                words.push(version.join("."));
                rest = &rest[version_len..];
            }
        }
    }
    words.join(" ") + &suffix
}

/// `200k`, `1m` and the like.
fn is_context_size(s: &str) -> bool {
    let Some(unit) = s.chars().last() else { return false };
    let digits = &s[..s.len() - unit.len_utf8()];
    "kKmM".contains(unit) && !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
}

/// `5` or `12` (not `05`).
fn is_version_number(t: &str) -> bool {
    t.bytes().all(|b| b.is_ascii_digit()) && matches!(t.len(), 1 | 2) && !(t.len() == 2 && t.starts_with('0'))
}

fn capitalised(token: &str) -> String {
    if token.eq_ignore_ascii_case("gpt") {
        return "GPT".to_string();
    }
    if token.len() <= 3 && token.starts_with(|c: char| c.is_ascii_digit()) {
        return token.to_uppercase();
    }
    let mut chars = token.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// `Claude Opus 5.5` → `Opus 5.5`; `Claude 3.5 Sonnet` stays.
fn drop_vendor(label: &str) -> String {
    label.strip_prefix("Claude ").filter(|rest| rest.starts_with(|c: char| c.is_ascii_alphabetic())).unwrap_or(label).to_string()
}

// ---- line readers ------------------------------------------------------------

mod read {
    use super::{ModelEntry, Value, generated};

    pub(super) fn tab_separated(out: &str) -> Vec<ModelEntry> {
        let mut found = Vec::new();
        for line in out.lines().map(str::trim).filter(|l| !l.is_empty()) {
            match line.split_once('\t') {
                Some((id, label)) => {
                    let (id, label) = (id.trim(), label.trim());
                    let header = id.eq_ignore_ascii_case("id") || id.eq_ignore_ascii_case("model");
                    if !id.is_empty() && !label.is_empty() && !header && !id.contains(char::is_whitespace) {
                        found.push(ModelEntry::new(id, label));
                    }
                }
                // Older builds print display names only.
                None if names_a_level(line) => found.push(ModelEntry::new(line, line)),
                None => {}
            }
        }
        found
    }

    /// `Gemini 3 Pro (High)` and the like.
    fn names_a_level(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        ["low", "medium", "high", "thinking"].iter().any(|level| lower.strip_suffix(&format!(" ({level})")).is_some_and(|front| !front.is_empty()))
    }

    pub(super) fn dash_labelled(raw: &str) -> Option<ModelEntry> {
        let mut line = raw.trim();
        if let Some(front) = line.strip_suffix(')')
            && let Some((head, marks)) = front.rsplit_once(" (")
            && !marks.trim().is_empty()
            && marks.split(',').all(|m| matches!(m.trim().to_ascii_lowercase().as_str(), "current" | "default"))
        {
            line = head.trim_end();
        }
        match line.split_once(char::is_whitespace) {
            Some((id, rest)) => {
                let name = rest.trim_start().strip_prefix('-').filter(|n| n.starts_with(char::is_whitespace))?.trim();
                (!name.is_empty()).then(|| ModelEntry::new(id, name))
            }
            None => {
                let edge_ok = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
                let plain = line.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
                (plain && edge_ok(line.chars().next()) && edge_ok(line.chars().last())).then(|| ModelEntry::new(line, line))
            }
        }
    }

    pub(super) fn table_row(line: &str) -> Option<ModelEntry> {
        let cells: Vec<&str> = line.split_whitespace().collect();
        if cells.len() < 6 || cells[0] == "provider" {
            return None;
        }
        let (provider, model) = (cells[0], cells[1]);
        Some(ModelEntry::new(format!("{provider}/{model}"), format!("{} {}", super::label_from_id(provider), super::label_from_id(model))))
    }

    pub(super) fn bulleted(out: &str) -> Vec<ModelEntry> {
        let mut lines = out.lines().skip_while(|l| l.trim() != "Available models:").skip(1);
        let mut found: Vec<ModelEntry> = Vec::new();
        for line in lines.by_ref() {
            if line.trim().is_empty() {
                if found.is_empty() {
                    continue;
                }
                break;
            }
            let t = line.trim_start();
            let Some(after) = t.strip_prefix(['*', '-']).filter(|a| a.starts_with(char::is_whitespace)) else { continue };
            let id: String = after.trim_start().chars().take_while(|c| !c.is_whitespace() && *c != '(').collect();
            if !id.is_empty() {
                found.push(generated(&id));
            }
        }
        found
    }

    /// The JSON object in a CLI's output, notices around it allowed.
    pub(super) fn json_in(out: &str) -> Option<Value> {
        let t = out.trim();
        if let Ok(v) = serde_json::from_str(t) {
            return Some(v);
        }
        let (open, close) = (t.find('{')?, t.rfind('}')?);
        if close <= open {
            return None;
        }
        serde_json::from_str(&t[open..=close]).ok()
    }

    pub(super) fn string(v: &Value) -> Option<String> {
        Some(v.as_str()?.trim()).filter(|s| !s.is_empty()).map(String::from)
    }

    pub(super) fn omp(out: &str) -> Vec<ModelEntry> {
        let Some(doc) = json_in(out) else { return Vec::new() };
        let rows = doc["models"].as_array().map(Vec::as_slice).unwrap_or_default();
        rows.iter()
            .filter_map(|row| {
                let id = string(&row["selector"]).or_else(|| Some(format!("{}/{}", string(&row["provider"])?, string(&row["id"])?)))?;
                let label = string(&row["name"]).unwrap_or_else(|| super::label_from_id(&id));
                Some(ModelEntry::new(id, label))
            })
            .collect()
    }

    fn provider_and_model(line: &str) -> Option<(&str, &str)> {
        // MiMo adds ` — window 1M, compacts at 900K`.
        let id = line.split(" — ").next()?.trim();
        if id.starts_with('{') || id.contains(char::is_whitespace) {
            return None;
        }
        let (provider, model) = id.split_once('/')?;
        (!provider.is_empty() && !model.is_empty()).then_some((id, provider))
    }

    pub(super) fn id_then_json(out: &str) -> Vec<ModelEntry> {
        let lines: Vec<&str> = out.lines().collect();
        let mut found = Vec::new();
        let mut at = 0;
        while at < lines.len() {
            let Some((id, provider)) = provider_and_model(lines[at]) else {
                at += 1;
                continue;
            };
            at += 1;
            let mut name = None;
            if lines.get(at).is_some_and(|l| l.starts_with('{')) {
                // The block ends at a line that is just `}` (or is `{}` itself).
                let block_end = if lines[at].trim_end() == "{}" { at } else { (at..lines.len()).find(|&i| lines[i].trim_end() == "}").unwrap_or(lines.len() - 1) };
                let block = lines[at..=block_end].join("\n");
                name = serde_json::from_str::<Value>(&block).ok().and_then(|v| string(&v["name"]));
                at = block_end + 1;
            }
            found.push(ModelEntry::new(id, name.map_or_else(|| id.to_string(), |n| format!("{provider}/{n}"))));
        }
        found
    }

    pub(super) fn kiro(out: &str) -> Vec<ModelEntry> {
        let Ok(doc) = serde_json::from_str::<Value>(out.trim()) else { return Vec::new() };
        doc["models"].as_array().into_iter().flatten().filter_map(|row| string(&row["model_id"])).map(|id| generated(&id)).collect()
    }

    /// The text without ANSI escape sequences.
    fn plain_text(s: &str) -> String {
        let mut out = String::new();
        let mut chars = s.chars();
        while let Some(c) = chars.next() {
            if c != '\u{1b}' {
                out.push(c);
            } else if chars.next() == Some('[') {
                // Parameters until the final byte in `@`..=`~`.
                for n in chars.by_ref() {
                    if ('@'..='~').contains(&n) {
                        break;
                    }
                }
            }
        }
        out
    }

    pub(super) fn name_then_id(raw: &str) -> Option<ModelEntry> {
        let cleaned = plain_text(raw);
        let line = cleaned.trim();
        if line.is_empty() || line == "MODEL" || line.bytes().all(|b| b == b'-') {
            return None;
        }
        if let Some(front) = line.strip_suffix(')')
            && let Some((name, id)) = front.rsplit_once('(')
            && name.ends_with(char::is_whitespace)
            && !name.trim().is_empty()
            && !id.is_empty()
            && !id.contains(['(', ')'])
            && !id.contains(char::is_whitespace)
        {
            return (!id.starts_with('-') && !id.ends_with('…')).then(|| ModelEntry::new(id, name.trim_end()));
        }
        let sentence = line.contains(char::is_whitespace) || line.ends_with([':', '.', ',', ';']);
        (!sentence && !line.starts_with('-') && !line.ends_with('…')).then(|| ModelEntry::new(line, line))
    }
}

// ---- Claude Code --------------------------------------------------------------

mod claude {
    use super::read::string;
    use super::{ModelEntry, Value, drop_vendor, label_from_id};

    /// `claude-opus-5-5-20261001` → `Opus 5.5`.
    pub(super) fn name_of(id: &str) -> String {
        let undated = match id.rsplit_once('-') {
            Some((front, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => front,
            _ => id,
        };
        drop_vendor(&label_from_id(undated))
    }

    struct Row {
        value: String,
        label: String,
        runs: Option<String>,
    }

    fn row(v: &Value) -> Option<Row> {
        if v["disabled"] == true {
            return None;
        }
        let value = string(&v["value"])?;
        let label = match string(&v["displayName"]) {
            // `Claude Fable 5.2` → `Fable 5.2`, `Claude 3.5 Sonnet` stays.
            Some(d) if d.strip_prefix("Claude ").and_then(|r| r.split(' ').nth(1)).is_some_and(|w| w.starts_with(|c: char| c.is_ascii_digit())) => drop_vendor(&d),
            Some(d) => d,
            None => value.clone(),
        };
        Some(Row { value, label, runs: string(&v["resolvedModel"]) })
    }

    pub(super) fn models(out: &str) -> Vec<ModelEntry> {
        out.lines().map(str::trim).filter(|l| l.starts_with('{') && l.contains("control_response")).find_map(from_response).unwrap_or_default()
    }

    fn from_response(line: &str) -> Option<Vec<ModelEntry>> {
        let v: Value = serde_json::from_str(line).ok()?;
        if v["type"] != "control_response" || v["response"]["subtype"] != "success" {
            return None;
        }
        let rows: Vec<Row> = v["response"]["response"]["models"].as_array()?.iter().filter_map(row).collect();
        let (defaults, named): (Vec<&Row>, Vec<&Row>) = rows.iter().partition(|r| r.value == "default");
        let mut out: Vec<ModelEntry> = Vec::new();
        // Each row under the model it runs.
        for r in named.iter().chain(&defaults) {
            let key = r.runs.clone().unwrap_or_else(|| r.value.clone());
            if key == "default" || out.iter().any(|m| m.id == key) {
                continue;
            }
            let label = if key != r.value { name_of(&key) } else { r.label.clone() };
            out.push(ModelEntry::new(key, label));
        }
        // Aliases (`opus`) keep a row of their own, with a label not used yet.
        for r in &named {
            if out.iter().any(|m| m.id == r.value) {
                continue;
            }
            let used = |l: &str| out.iter().any(|m| m.label == l);
            let label = [r.label.clone(), name_of(&r.value)].into_iter().find(|l| !used(l)).unwrap_or_else(|| format!("{} ({})", name_of(&r.value), r.value));
            out.push(ModelEntry::new(r.value.clone(), label));
        }
        (!out.is_empty()).then_some(out)
    }
}

// ---- Codex app-server ------------------------------------------------------------

/// One `model/list` result: its visible models and the next page's cursor.
pub fn parse_codex_page(result: &Value) -> (Vec<ModelEntry>, Option<String>) {
    use read::string;
    let rows = result["data"].as_array().map(Vec::as_slice).unwrap_or_default();
    let models = rows
        .iter()
        .filter(|r| r["hidden"] != true)
        .filter_map(|r| {
            let id = string(&r["model"]).or_else(|| string(&r["id"]))?;
            Some(ModelEntry::new(id.clone(), string(&r["displayName"]).unwrap_or(id)))
        })
        .collect();
    (models, read::string(&result["nextCursor"]))
}

mod codex {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::process::{ChildStdin, Stdio};
    use std::sync::mpsc::Receiver;

    /// A JSON-RPC conversation over the app-server's stdio.
    struct Session {
        input: ChildStdin,
        lines: Receiver<String>,
        next_id: u64,
        until: Instant,
    }

    impl Session {
        fn notify(&mut self, method: &str) -> Result<()> {
            writeln!(self.input, "{}", serde_json::json!({ "method": method }))?;
            Ok(self.input.flush()?)
        }

        fn call(&mut self, method: &str, params: Value) -> Result<Value> {
            self.next_id += 1;
            let id = self.next_id;
            writeln!(self.input, "{}", serde_json::json!({ "method": method, "id": id, "params": params }))?;
            self.input.flush()?;
            loop {
                let left = self.until.checked_duration_since(Instant::now()).ok_or_else(|| anyhow!("timed out"))?;
                let line = self.lines.recv_timeout(left).map_err(|_| anyhow!("no answer to {method}"))?;
                let Ok(msg) = serde_json::from_str::<Value>(&line) else { continue };
                if msg["id"] != id {
                    continue; // notifications and other replies
                }
                if let Some(err) = msg.get("error") {
                    bail!("{method}: {}", read::string(&err["message"]).unwrap_or_else(|| err.to_string()));
                }
                return Ok(msg["result"].clone());
            }
        }

        fn all_models(&mut self) -> Result<Vec<ModelEntry>> {
            self.call("initialize", serde_json::json!({ "clientInfo": { "name": "cosmo", "title": "Cosmo", "version": env!("CARGO_PKG_VERSION") } }))?;
            self.notify("initialized")?;
            let mut found = Vec::new();
            let mut cursor: Option<String> = None;
            for _page in 0..20 {
                let mut params = serde_json::json!({ "limit": 100, "includeHidden": false });
                if let Some(c) = cursor.take() {
                    params["cursor"] = Value::String(c);
                }
                let (models, next) = parse_codex_page(&self.call("model/list", params)?);
                found.extend(models);
                match next {
                    Some(n) => cursor = Some(n),
                    None => break,
                }
            }
            Ok(distinct(found))
        }
    }

    pub(super) fn list(program: &str, args: &[&str], folder: &std::path::Path, env: &[(String, String)]) -> Result<Vec<ModelEntry>> {
        let mut child = crate::process::command(program)
            .args(args)
            .current_dir(folder)
            .envs(env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .with_context(|| format!("could not start {program}"))?;
        let tree = crate::process::ProcessTree::contain(child.id());
        let output = child.stdout.take().context("no stdout")?;
        let (send, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(std::result::Result::ok) {
                if send.send(line).is_err() {
                    break;
                }
            }
        });
        let mut session = Session { input: child.stdin.take().context("no stdin")?, lines, next_id: 0, until: Instant::now() + TIME_LIMIT };
        let result = session.all_models();
        // Closing stdin ends the server; it rewrites its model cache on the
        // way, so it gets a moment before it is stopped.
        drop(session);
        let grace = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < grace && matches!(child.try_wait(), Ok(None)) {
            std::thread::sleep(Duration::from_millis(50));
        }
        if let Some(t) = tree {
            t.kill();
        } else {
            let _ = child.kill();
        }
        let _ = child.wait();
        result
    }
}

// ---- Antigravity: one row per model family ---------------------------------------

/// agy's effort levels, lowest first.
const LEVELS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// A levelled id split into family, separator (`-`, or `:` in gateway ids)
/// and level: `gemini-4-neon-high` → (`gemini-4-neon`, '-', `high`).
fn split_level(id: &str) -> Option<(&str, char, &str)> {
    let at = id.rfind(['-', ':'])?;
    let (family, level) = (&id[..at], &id[at + 1..]);
    (!family.is_empty() && LEVELS.contains(&level)).then(|| (family, char::from(id.as_bytes()[at]), level))
}

fn level_rank(level: &str) -> usize {
    LEVELS.iter().position(|l| *l == level).unwrap_or_default()
}

/// The picker rows for agy's models: a family listed at two or more levels
/// becomes one row (`Gemini 4 Neon`); the effort picker chooses the level.
pub fn antigravity_choices(models: &[ModelEntry]) -> Vec<ModelEntry> {
    let grouped = |family: &str, sep: char| {
        let count = models.iter().filter(|m| split_level(&m.id).is_some_and(|(f, s, _)| f == family && s == sep)).count();
        count >= 2 && (sep == ':' || models.iter().all(|m| m.id != family))
    };
    let mut rows: Vec<ModelEntry> = Vec::new();
    for m in models {
        let row = match split_level(&m.id) {
            Some((family, sep, level)) if grouped(family, sep) => {
                let label = match m.label.strip_suffix(')').and_then(|l| l.rsplit_once(" (")) {
                    Some((name, _)) => name.to_string(),
                    None => m.label.strip_suffix(&format!("{sep}{level}")).unwrap_or(&m.label).to_string(),
                };
                ModelEntry::new(family, label)
            }
            _ => m.clone(),
        };
        if rows.iter().all(|r| r.id != row.id) {
            rows.push(row);
        }
    }
    rows
}

/// The `--model` and `--effort` values for an Antigravity run. A family
/// row runs its listed id for the chosen level (Max: the family's highest;
/// no effort: the first listed level); a level the family lacks runs the
/// family with `--effort`; a levelled id picked with another level runs as
/// its family, so agy does not ignore the effort.
pub fn antigravity_launch(listed: &[ModelEntry], model: &str, effort: Effort) -> (Option<String>, Option<String>) {
    let effort_word = match effort {
        Effort::Default => None,
        Effort::Low => Some("low"),
        Effort::Medium => Some("medium"),
        Effort::High => Some("high"),
        Effort::Max => Some("max"),
    };
    if model.is_empty() || model == "default" {
        return (None, effort_word.map(String::from));
    }
    // The listed `-` levels of a family, in listing order.
    let family_levels = |family: &str| -> Vec<(String, String)> {
        listed.iter().filter_map(|m| split_level(&m.id).filter(|(f, s, _)| *f == family && *s == '-').map(|(_, _, l)| (m.id.clone(), l.to_string()))).collect()
    };
    let top = |levels: &[(String, String)]| levels.iter().max_by_key(|(_, l)| level_rank(l)).map(|(_, l)| l.clone());

    let levels = family_levels(model);
    if listed.iter().all(|m| m.id != model) && !levels.is_empty() {
        // A family row.
        let wanted = if effort == Effort::Max { top(&levels) } else { effort_word.map(String::from) };
        return match wanted {
            None => (Some(levels[0].0.clone()), None),
            Some(level) => match levels.iter().find(|(_, l)| *l == level) {
                Some((id, _)) => (Some(id.clone()), Some(level)),
                None => (Some(model.to_string()), Some(level)),
            },
        };
    }
    match split_level(model) {
        Some((family, '-', own)) => {
            let wanted = if effort == Effort::Max { top(&family_levels(family)).or_else(|| Some("max".into())) } else { effort_word.map(String::from) };
            match wanted {
                Some(level) if level != own => (Some(family.to_string()), Some(level)),
                other => (Some(model.to_string()), other),
            }
        }
        _ => (Some(model.to_string()), effort_word.map(String::from)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(m: &[ModelEntry]) -> Vec<&str> {
        m.iter().map(|m| m.id.as_str()).collect()
    }

    fn pairs(m: &[ModelEntry]) -> Vec<(&str, &str)> {
        m.iter().map(|m| (m.id.as_str(), m.label.as_str())).collect()
    }

    const AGY: &str = "Fetching available models...\n\
gemini-4-neon-high\tGemini 4 Neon (High)\n\
gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\n\
gemini-4-neon-medium\tGemini 4 Neon (Medium)\n\
gemini-4-neon-low\tGemini 4 Neon (Low)\n\
gemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n\
gemini-4-carbon-high\tGemini 4 Carbon (High)\n\
gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n\
gemini-pro-orchestrator\tOrchestrator (Carbon)\n\
claude-opus-5-5-low\tClaude Opus 5.5 (Low)\n\
claude-opus-5-5-high\tClaude Opus 5.5 (High)\n";

    #[test]
    fn labels_from_ids() {
        assert_eq!(label_from_id("claude-opus-5-5"), "Claude Opus 5.5");
        assert_eq!(label_from_id("gpt-5.4-mini"), "GPT 5.4 Mini");
        assert_eq!(label_from_id("grok-4-1-fast"), "Grok 4.1 Fast");
        assert_eq!(label_from_id("opencode/big-pickle"), "Opencode Big Pickle");
        assert_eq!(label_from_id("gemini-2.5-pro-preview-05-20"), "Gemini 2.5 Pro Preview 05 20");
        assert_eq!(label_from_id("opus[1m]"), "Opus (1M context)");
        assert_eq!(label_from_id("sonnet[x]"), "Sonnet[x]");
        assert_eq!(claude::name_of("claude-opus-5-5-20261001"), "Opus 5.5");
    }

    #[test]
    fn antigravity_listing_and_families() {
        let listed = parse(Reply::TabSeparated, AGY);
        assert_eq!(listed.len(), 10);
        assert_eq!(listed[0], ModelEntry::new("gemini-4-neon-high", "Gemini 4 Neon (High)"));
        assert_eq!(
            pairs(&antigravity_choices(&listed)),
            vec![
                ("gemini-4-neon", "Gemini 4 Neon"),
                ("gemini-4-carbon", "Gemini 4 Carbon"),
                ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
                ("gemini-pro-orchestrator", "Orchestrator (Carbon)"),
                ("claude-opus-5-5", "Claude Opus 5.5"),
            ]
        );
        assert_eq!(ids(&parse(Reply::TabSeparated, "Gemini 3 Pro (High)\nLoading\n")), vec!["Gemini 3 Pro (High)"], "older agy: display names");
    }

    #[test]
    fn antigravity_model_and_effort_compose() {
        let listed = parse(Reply::TabSeparated, AGY);
        let run = |m: &str, e: Effort| {
            let (m, e) = antigravity_launch(&listed, m, e);
            (m.unwrap_or_default(), e.unwrap_or_default())
        };
        assert_eq!(run("gemini-4-neon", Effort::Medium), ("gemini-4-neon-medium".into(), "medium".into()));
        assert_eq!(run("gemini-4-neon", Effort::Max), ("gemini-4-neon-xhigh".into(), "xhigh".into()));
        assert_eq!(run("gemini-4-carbon", Effort::Max), ("gemini-4-carbon-high".into(), "high".into()));
        assert_eq!(run("gemini-4-neon", Effort::Default), ("gemini-4-neon-high".into(), String::new()));
        assert_eq!(run("gemini-4-carbon", Effort::Low), ("gemini-4-carbon".into(), "low".into()));
        assert_eq!(run("gemini-4-neon-high", Effort::Low), ("gemini-4-neon".into(), "low".into()));
        assert_eq!(run("gemini-4-neon-high", Effort::High), ("gemini-4-neon-high".into(), "high".into()));
        assert_eq!(run("gemini-4-neon-high", Effort::Default), ("gemini-4-neon-high".into(), String::new()));
        assert_eq!(run("gemini-4-neon-low", Effort::Max), ("gemini-4-neon".into(), "xhigh".into()));
        assert_eq!(run("gemini-pro-orchestrator", Effort::Max), ("gemini-pro-orchestrator".into(), "max".into()));
        assert_eq!(antigravity_launch(&listed, "default", Effort::High), (None, Some("high".into())));
    }

    #[test]
    fn line_cursor_pi_and_grok_listings() {
        let lines = parse(Reply::IdPerLine, "opencode/big-pickle\nopencode/gpt-5.4-mini\n\nsome notice here\nopencode/big-pickle\n");
        assert_eq!(ids(&lines), vec!["opencode/big-pickle", "opencode/gpt-5.4-mini"]);
        let cursor = parse(Reply::DashLabelled, "Available models\n\nauto - Auto (current, default)\ngpt-5.4 - GPT-5.4\nsonnet-5\nLoading...\n");
        assert_eq!(pairs(&cursor), vec![("auto", "Auto"), ("gpt-5.4", "GPT-5.4"), ("sonnet-5", "sonnet-5")]);
        let pi = parse(Reply::Table, "provider  model         context  max-out  thinking  images\nanthropic claude-opus-5-5 200K 64K yes yes\n");
        assert_eq!(pairs(&pi), vec![("anthropic/claude-opus-5-5", "Anthropic Claude Opus 5.5")]);
        let grok = parse(Reply::Bulleted, "Default: grok-9\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.6\n\nUse --model to pick.\n  * grok-x\n");
        assert_eq!(ids(&grok), vec!["grok-4.7", "grok-4.6"]);
    }

    #[test]
    fn json_and_parenthesized_listings() {
        let omp = parse(Reply::OmpJson, "Update available\n{\"models\":[{\"provider\":\"anthropic\",\"id\":\"claude-opus-5-5\",\"name\":\"Claude Opus 5.5\"},{\"selector\":\"openai/gpt-5.5\"}]}");
        assert_eq!(pairs(&omp), vec![("anthropic/claude-opus-5-5", "Claude Opus 5.5"), ("openai/gpt-5.5", "Openai GPT 5.5")]);
        let kiro = parse(Reply::KiroJson, r#"{"models":[{"model_id":"auto"},{"model_id":"claude-sonnet-5"}],"default_model":"auto"}"#);
        assert_eq!(ids(&kiro), vec!["auto", "claude-sonnet-5"]);
        let qwen = parse(Reply::NameThenId, "MODEL\n-----\n\u{1b}[1mQwen3 Coder Plus\u{1b}[0m (qwen/qwen3-coder-plus)\nbare-model\nWarning: sign in.\nVery Long Name (provider/abcdefgh…)\n");
        assert_eq!(pairs(&qwen), vec![("qwen/qwen3-coder-plus", "Qwen3 Coder Plus"), ("bare-model", "bare-model")]);
        let verbose = parse(Reply::IdThenJson, "kilo/gpt-5.5\n{\n  \"name\": \"GPT 5.5\",\n  \"variants\": {}\n}\nmimo/flash — window 1M, compacts at 900K\n{}\n");
        assert_eq!(pairs(&verbose), vec![("kilo/gpt-5.5", "kilo/GPT 5.5"), ("mimo/flash", "mimo/flash")]);
    }

    #[test]
    fn claude_control_listing() {
        let out = r#"{"type":"system","subtype":"init"}
{"type":"control_response","response":{"subtype":"success","request_id":"cosmo-model-discovery","response":{"models":[
{"value":"default","displayName":"Default (recommended)","resolvedModel":"claude-sonnet-5-5"},
{"value":"opus","displayName":"Opus","resolvedModel":"claude-opus-5-5"},
{"value":"claude-fable-5-2","displayName":"Claude Fable 5.2"},
{"value":"cc-update-required-1","displayName":"Update","disabled":true},
{"value":"claude-3-5-sonnet-20241022","displayName":"Claude 3.5 Sonnet"}]}}}"#
            .replace('\n', "")
            .replacen("}{", "}\n{", 1);
        assert_eq!(
            pairs(&parse(Reply::ClaudeControl, &out)),
            vec![
                ("claude-opus-5-5", "Opus 5.5"),
                ("claude-fable-5-2", "Fable 5.2"),
                ("claude-3-5-sonnet-20241022", "Claude 3.5 Sonnet"),
                ("claude-sonnet-5-5", "Sonnet 5.5"),
                ("opus", "Opus"),
            ]
        );
        assert!(parse(Reply::ClaudeControl, r#"{"type":"control_response","response":{"subtype":"error"}}"#).is_empty());
    }

    #[test]
    fn codex_model_list_page() {
        let page: Value = serde_json::from_str(r#"{"data":[{"model":"gpt-5.6-terra","displayName":"GPT-5.6 Terra","isDefault":true},{"id":"gpt-5.5"},{"model":"secret","hidden":true}],"nextCursor":"abc"}"#).unwrap();
        let (models, next) = parse_codex_page(&page);
        assert_eq!(pairs(&models), vec![("gpt-5.6-terra", "GPT-5.6 Terra"), ("gpt-5.5", "gpt-5.5")]);
        assert_eq!(next.as_deref(), Some("abc"));
    }
}
