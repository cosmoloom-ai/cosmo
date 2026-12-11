//! Token stats from the agents' own records, with an estimated cost from a
//! local price table (Stats page).
//!
//! Claude: every assistant record's `message.usage`, counted once per
//! `message.id` + `requestId` (a reply is split into a record per block).
//! Codex: every `token_count` event's `last_token_usage`, priced with the
//! model of the turn (`turn_context`). Costs are estimates (USD per
//! million tokens, standard rates; long-context premiums are not applied)
//! and models missing from the table stay unpriced.

use super::history::{HistoryAgent, Roots, files_newer};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

/// Token counts of some requests.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

impl Tokens {
    pub fn total(&self) -> u64 {
        self.input + self.output + self.cache_read + self.cache_write
    }

    fn add(&mut self, o: &Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
    }
}

/// USD per million tokens.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Rates {
    input: f64,
    output: f64,
    cache_read: f64,
    cache_write: f64,
}

const fn r(input: f64, output: f64, cache_read: f64, cache_write: f64) -> Rates {
    Rates { input, output, cache_read, cache_write }
}

/// Claude table (5-minute cache-write rate).
const CLAUDE: &[(&str, Rates)] = &[
    ("claude-fable-5-2", r(8., 40., 0.2, 10.)),
    ("claude-mythos-5-2", r(8., 40., 0.2, 10.)),
    ("claude-fable-5-1", r(10., 50., 0.25, 12.5)),
    ("claude-mythos-5-1", r(10., 50., 0.25, 12.5)),
    ("claude-fable-5", r(10., 50., 1., 12.5)),
    ("claude-mythos-5", r(10., 50., 1., 12.5)),
    ("claude-opus-5-5", r(4., 20., 0.2, 5.)),
    ("claude-opus-5", r(5., 25., 0.5, 6.25)),
    ("claude-sonnet-5-5", r(2., 10., 0.1, 2.5)),
    ("claude-sonnet-5", r(2., 10., 0.2, 2.5)),
    ("claude-opus-4-8", r(5., 25., 0.5, 6.25)),
    ("claude-opus-4-7", r(5., 25., 0.5, 6.25)),
    ("claude-opus-4-6", r(5., 25., 0.5, 6.25)),
    ("claude-opus-4-5", r(5., 25., 0.5, 6.25)),
    ("claude-opus-4-1", r(15., 75., 1.5, 18.75)),
    ("claude-opus-4", r(15., 75., 1.5, 18.75)),
    ("claude-sonnet-4-6", r(3., 15., 0.3, 3.75)),
    ("claude-sonnet-4-5", r(3., 15., 0.3, 3.75)),
    ("claude-sonnet-4", r(3., 15., 0.3, 3.75)),
    ("claude-sonnet-3-7", r(3., 15., 0.3, 3.75)),
    ("claude-sonnet-3-5", r(3., 15., 0.3, 3.75)),
    ("claude-haiku-5-5", r(0.1, 0.5, 0.01, 0.125)),
    ("claude-haiku-4-5", r(1., 5., 0.1, 1.25)),
    ("claude-haiku-3-5", r(0.8, 4., 0.08, 1.)),
    ("claude-haiku-3", r(0.25, 1.25, 0.03, 0.3)),
];

/// Codex table (cached input is `cache_read`).
const CODEX: &[(&str, Rates)] = &[
    ("gpt-5", r(1.25, 10., 0.125, 0.)),
    ("gpt-5.1", r(1.25, 10., 0.125, 0.)),
    ("gpt-5.1-codex", r(1.25, 10., 0.125, 0.)),
    ("gpt-5.1-codex-max", r(1.25, 10., 0.125, 0.)),
    ("gpt-5.2", r(1.75, 14., 0.175, 0.)),
    ("gpt-5.2-pro", r(21., 168., 21., 0.)),
    ("gpt-5.2-codex", r(1.75, 14., 0.175, 0.)),
    ("gpt-5.3", r(1.75, 14., 0.175, 0.)),
    ("gpt-5.3-codex", r(1.75, 14., 0.175, 0.)),
    ("gpt-5.3-codex-spark", r(1.75, 14., 0.175, 0.)),
    ("gpt-5.4-mini", r(0.75, 4.5, 0.075, 0.)),
    ("gpt-5.4-nano", r(0.2, 1.25, 0.02, 0.)),
    ("gpt-5.4-pro", r(30., 180., 30., 0.)),
    ("gpt-5.4", r(2.5, 15., 0.25, 0.)),
    ("gpt-5.5-pro", r(30., 180., 30., 0.)),
    ("gpt-5.5", r(5., 30., 0.5, 0.)),
    ("gpt-5.6-sol", r(4., 20., 0.4, 0.)),
    ("gpt-5.6-terra", r(2., 12., 0.2, 0.)),
    ("gpt-5.6-luna", r(0.2, 1.2, 0.02, 0.)),
    ("gpt-6-astra", r(10., 50., 1., 0.)),
    ("gpt-6-sol", r(2., 10., 0.2, 0.)),
    ("gpt-6.1-sol", r(2., 10., 0.1, 0.)),
    ("gpt-6.1-terra", r(1., 5., 0.05, 0.)),
    ("gpt-6.2-astra", r(8., 40., 0.4, 0.)),
    ("gpt-6.2-sol", r(2., 10., 0.1, 0.)),
    ("gpt-6-luna", r(0.1, 0.5, 0.01, 0.)),
];

/// A Claude model id as its price-table key: `claude-opus-4-5-20251101`
/// and `claude-opus-4.5` → `claude-opus-4-5`; `claude-3-5-sonnet-…` →
/// `claude-sonnet-3-5`; a `.0` / `-0` minor names the major release.
pub fn claude_price_key(model: &str) -> Option<&'static str> {
    let m = model.to_ascii_lowercase().replace('.', "-");
    let parts: Vec<&str> = m.split(|c: char| !c.is_ascii_alphanumeric()).filter(|p| !p.is_empty()).collect();
    let fam = |p: &str| ["fable", "mythos", "opus", "sonnet", "haiku"].contains(&p);
    let small = |p: &str| !p.is_empty() && p.len() <= 2 && p.chars().all(|c| c.is_ascii_digit());
    let key = if let Some(i) = parts.iter().position(|p| fam(p)).filter(|&i| parts.get(i + 1).is_some_and(|p| small(p))) {
        let (major, minor) = (parts[i + 1], parts.get(i + 2).copied().filter(|p| small(p)));
        match minor {
            Some(n) if n != "0" => format!("claude-{}-{major}-{n}", parts[i]),
            _ => format!("claude-{}-{major}", parts[i]),
        }
    } else {
        // Version first: claude-3-5-sonnet-20241022.
        let i = parts.iter().position(|p| fam(p))?;
        let nums: Vec<&str> = parts[..i].iter().copied().filter(|p| small(p)).collect();
        match nums.as_slice() {
            [major] => format!("claude-{}-{major}", parts[i]),
            [.., major, minor] if *minor != "0" => format!("claude-{}-{major}-{minor}", parts[i]),
            [.., major, _] => format!("claude-{}-{major}", parts[i]),
            [] => return None,
        }
    };
    CLAUDE.iter().find(|(k, _)| *k == key).map(|(k, _)| *k)
}

/// A Codex model as its price-table key: reasoning tiers (`-high`,
/// `(medium)`) dropped, then the longest table name it is or starts with.
pub fn codex_price_key(model: &str) -> Option<&'static str> {
    let mut m = model.trim().to_ascii_lowercase();
    if let Some((base, tier)) = m.strip_suffix(')').and_then(|r| r.rsplit_once('(')) {
        if !["minimal", "low", "medium", "high", "xhigh", "auto", "none", "max", "ultra"].contains(&tier.trim()) {
            return None;
        }
        m = base.trim().to_string();
    }
    for _ in 0..4 {
        match ["minimal", "low", "medium", "high", "xhigh", "auto", "none"].iter().find(|t| m.ends_with(&format!("-{t}"))) {
            Some(t) => m.truncate(m.len() - t.len() - 1),
            None => break,
        }
    }
    if m == "gpt-5-codex" {
        return Some("gpt-5");
    }
    CODEX.iter().filter(|(k, _)| m == *k || m.starts_with(&format!("{k}-"))).max_by_key(|(k, _)| k.len()).map(|(k, _)| *k)
}

/// Estimated USD for `tokens` of `model`; `None` when the model is not priced.
pub fn estimate_cost(agent: HistoryAgent, model: &str, t: &Tokens) -> Option<f64> {
    let rates = match agent {
        HistoryAgent::Claude => CLAUDE.iter().find(|(k, _)| Some(*k) == claude_price_key(model))?.1,
        HistoryAgent::Codex => CODEX.iter().find(|(k, _)| Some(*k) == codex_price_key(model))?.1,
    };
    Some((t.input as f64 * rates.input + t.output as f64 * rates.output + t.cache_read as f64 * rates.cache_read + t.cache_write as f64 * rates.cache_write) / 1_000_000.)
}

/// Tokens of one model of one agent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelRow {
    pub agent: HistoryAgent,
    pub model: String,
    pub tokens: Tokens,
    /// `None`: the model is not in the price table.
    pub cost: Option<f64>,
}

/// Tokens of one day (local date `YYYY-MM-DD`) of one agent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DayRow {
    pub day: String,
    pub agent: HistoryAgent,
    pub tokens: Tokens,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Stats {
    /// Oldest first.
    pub days: Vec<DayRow>,
    /// Most tokens first.
    pub models: Vec<ModelRow>,
}

impl Stats {
    /// Priced total, and whether some models were left out.
    pub fn total_cost(&self) -> (f64, bool) {
        let cost = self.models.iter().filter_map(|m| m.cost).sum();
        (cost, self.models.iter().any(|m| m.cost.is_none()))
    }

    pub fn total_tokens(&self) -> u64 {
        self.models.iter().map(|m| m.tokens.total()).sum()
    }
}

/// The local date of a record (`YYYY-MM-DD`).
fn day_of(v: &Value, fallback: i64, tz: &jiff::tz::TimeZone) -> String {
    let secs = super::limits::record_time(v).unwrap_or(fallback);
    jiff::Timestamp::from_second(secs).map(|t| t.to_zoned_datetime(tz.clone()).date().to_string()).unwrap_or_default()
}

#[derive(Default)]
struct Acc {
    days: BTreeMap<(String, HistoryAgent), Tokens>,
    models: BTreeMap<(HistoryAgent, String), Tokens>,
}

impl Acc {
    fn add(&mut self, day: String, agent: HistoryAgent, model: &str, t: Tokens) {
        self.days.entry((day, agent)).or_default().add(&t);
        self.models.entry((agent, model.to_string())).or_default().add(&t);
    }
}

fn read_claude(path: &Path, modified: i64, since: i64, tz: &jiff::tz::TimeZone, seen: &mut HashSet<String>, acc: &mut Acc) {
    let Ok(text) = std::fs::read_to_string(path) else { return };
    for line in text.lines().filter(|l| l.contains("\"usage\"")) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let Some(u) = super::claude::usage_of(&v) else { continue };
        if super::limits::record_time(&v).unwrap_or(modified) < since {
            continue;
        }
        let key = format!("{}:{}", v["message"]["id"].as_str().unwrap_or_default(), v["requestId"].as_str().unwrap_or_default());
        if key != ":" && !seen.insert(key) {
            continue;
        }
        let t = Tokens { input: u.input, output: u.output, cache_read: u.cache_read, cache_write: u.cache_write };
        acc.add(day_of(&v, modified, tz), HistoryAgent::Claude, &u.model, t);
    }
}

fn read_codex(path: &Path, modified: i64, since: i64, tz: &jiff::tz::TimeZone, acc: &mut Acc) {
    let Ok(text) = std::fs::read_to_string(path) else { return };
    let mut model = String::from("unknown");
    for line in text.lines() {
        if !line.contains("turn_context") && !line.contains("token_count") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let p = &v["payload"];
        if v["type"] == "turn_context" {
            if let Some(m) = p["model"].as_str() {
                model = m.to_string();
            }
            continue;
        }
        let last = &p["info"]["last_token_usage"];
        if p["type"] != "token_count" || !last.is_object() || super::limits::record_time(&v).unwrap_or(modified) < since {
            continue;
        }
        let n = |k: &str| last[k].as_u64().unwrap_or(0);
        let cached = n("cached_input_tokens");
        let t = Tokens { input: n("input_tokens").saturating_sub(cached), output: n("output_tokens"), cache_read: cached, cache_write: 0 };
        acc.add(day_of(&v, modified, tz), HistoryAgent::Codex, &model, t);
    }
}

/// Tokens per day and per model over the last `days` days (file I/O: off
/// the UI thread).
pub fn collect(roots: &Roots, days: i64) -> Stats {
    let since = crate::model::now() - days * 86_400;
    let tz = jiff::tz::TimeZone::system();
    let mut acc = Acc::default();
    let mut seen = HashSet::new();
    // Subagent transcripts count too (they are billed).
    for (p, m) in files_newer(&roots.claude_projects, since, 1) {
        read_claude(&p, m, since, &tz, &mut seen, &mut acc);
        if let Some(stem) = p.file_stem() {
            for s in super::history::files_newer(&p.with_file_name(stem).join("subagents"), since, 0) {
                read_claude(&s.0, s.1, since, &tz, &mut seen, &mut acc);
            }
        }
    }
    for (p, m) in files_newer(&roots.codex_sessions, since, 3) {
        read_codex(&p, m, since, &tz, &mut acc);
    }
    let mut models: Vec<ModelRow> = acc
        .models
        .into_iter()
        .map(|((agent, model), tokens)| ModelRow { agent, cost: estimate_cost(agent, &model, &tokens), model, tokens })
        .collect();
    models.sort_by_key(|m| std::cmp::Reverse(m.tokens.total()));
    Stats { days: acc.days.into_iter().map(|((day, agent), tokens)| DayRow { day, agent, tokens }).collect(), models }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_ids_find_their_prices() {
        assert_eq!(claude_price_key("claude-opus-4-5-20251101"), Some("claude-opus-4-5"));
        assert_eq!(claude_price_key("claude-sonnet-4-20250514"), Some("claude-sonnet-4"));
        assert_eq!(claude_price_key("claude-opus-4.0"), Some("claude-opus-4"));
        assert_eq!(claude_price_key("claude-3-5-sonnet-20241022"), Some("claude-sonnet-3-5"));
        assert_eq!(claude_price_key("claude-opus-5-5"), Some("claude-opus-5-5"));
        assert_eq!(claude_price_key("claude-unknown-9"), None);
        assert_eq!(codex_price_key("gpt-5.1-codex-max-high"), Some("gpt-5.1-codex-max"));
        assert_eq!(codex_price_key("gpt-5.5 (medium)"), Some("gpt-5.5"));
        assert_eq!(codex_price_key("gpt-5-codex"), Some("gpt-5"));
        assert_eq!(codex_price_key("o3"), None);
        let t = Tokens { input: 1_000_000, output: 1_000_000, cache_read: 0, cache_write: 0 };
        assert_eq!(estimate_cost(HistoryAgent::Claude, "claude-opus-4-5", &t), Some(30.));
        assert_eq!(estimate_cost(HistoryAgent::Claude, "mystery", &t), None);
    }

    #[test]
    fn stats_count_each_request_once() {
        let base = std::env::temp_dir().join(format!("cosmo-stats-{}", super::super::new_uuid()));
        let bucket = base.join("claude").join("p");
        std::fs::create_dir_all(&bucket).unwrap();
        let now = jiff::Timestamp::now().to_string();
        let rec = |id: &str, out: u64| {
            format!(r#"{{"type":"assistant","timestamp":"{now}","requestId":"r-{id}","message":{{"id":"m-{id}","model":"claude-opus-4-5","usage":{{"input_tokens":1000,"output_tokens":{out},"cache_read_input_tokens":0,"cache_creation_input_tokens":0}},"content":[]}}}}"#)
        };
        // One reply split into two records, and a second reply.
        std::fs::write(bucket.join("s.jsonl"), [rec("a", 10), rec("a", 10), rec("b", 20)].join("\n")).unwrap();
        let day = base.join("codex").join("2026").join("12").join("09");
        std::fs::create_dir_all(&day).unwrap();
        let codex = [
            r#"{"type":"turn_context","payload":{"model":"gpt-5.5"}}"#.to_string(),
            format!(r#"{{"timestamp":"{now}","type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"input_tokens":500,"cached_input_tokens":200,"output_tokens":50}}}}}}}}"#),
        ];
        std::fs::write(day.join("rollout-x.jsonl"), codex.join("\n")).unwrap();
        let s = collect(&Roots { claude_projects: base.join("claude"), codex_sessions: base.join("codex") }, 2);
        let claude = s.models.iter().find(|m| m.agent == HistoryAgent::Claude).unwrap();
        assert_eq!(claude.tokens, Tokens { input: 2000, output: 30, cache_read: 0, cache_write: 0 });
        let codex = s.models.iter().find(|m| m.agent == HistoryAgent::Codex).unwrap();
        assert_eq!((codex.model.as_str(), codex.tokens.input, codex.tokens.cache_read), ("gpt-5.5", 300, 200));
        assert_eq!(s.total_tokens(), 2030 + 550);
        assert!(!s.total_cost().1, "both models are priced");
        assert_eq!(s.days.len(), 2);
        let _ = std::fs::remove_dir_all(&base);
    }
}
