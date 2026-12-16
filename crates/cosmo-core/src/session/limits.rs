//! Usage limits and rate-limit windows, read from the agents' own local
//! records:
//!
//! - Claude's limit line, sent as the reply of a turn the limit cut off:
//!   older builds' `Claude AI usage limit reached|<epoch s>`, and
//!   `You've hit your session limit · resets 3pm (America/New_York)`, whose
//!   reset is `3pm` / `3:30pm` within a day, else `Nov 20, 3pm`.
//! - Codex's `token_count` events, which carry `rate_limits` with a
//!   `primary` (5 h) and `secondary` (weekly) window: `used_percent`,
//!   `window_minutes` and `resets_at` / `resets_in_seconds` (Codex
//!   rate-limit window mapper).
//!
//! A chat that stopped on a limit with a known reset is continued after
//! the reset with [`CONTINUE_MESSAGE`] (auto-continue, on by
//! default), unless the reset is more than [`MAX_OVERDUE_SECS`] old.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// What is sent when a usage limit has reset.
pub const CONTINUE_MESSAGE: &str = "Continue where you left off. Retry with the same models you were using, including for subagents.";

/// A reset older than this is not continued by itself (the user decides).
pub const MAX_OVERDUE_SECS: i64 = 24 * 60 * 60;

/// A usage limit an agent hit.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageLimit {
    /// `session` (5 h) or `weekly`, when the agent named it.
    pub window: Option<String>,
    /// Unix seconds when the limit resets, when known.
    pub resets_at: Option<i64>,
}

/// Claude's limit line, if `text` is one (never prose that mentions limits).
pub fn claude_limit_line(text: &str, now: i64) -> Option<UsageLimit> {
    let t = text.trim();
    if let Some(rest) = t.strip_prefix("Claude AI usage limit reached|") {
        let secs: i64 = rest.trim().parse().ok()?;
        return Some(UsageLimit { window: None, resets_at: Some(secs) });
    }
    let lower = t.to_ascii_lowercase().replace('\u{2019}', "'");
    let rest = lower.strip_prefix("you've hit your ")?;
    let head = rest.split(" limit").next()?;
    if head.len() == rest.len() {
        return None;
    }
    let window = if head.split_whitespace().any(|w| w == "session") {
        Some("session".to_string())
    } else if head.split_whitespace().any(|w| w == "weekly") {
        Some("weekly".to_string())
    } else {
        None
    };
    Some(UsageLimit { window, resets_at: reset_at(t, now) })
}

/// "resets 3pm", "resets 3:30pm (Europe/Istanbul)", "resets Nov 20, 3pm",
/// "resets Nov 20, 2027, 3pm" as Unix seconds: read in the zone it names,
/// else this machine's (the CLI's own).
fn reset_at(text: &str, now: i64) -> Option<i64> {
    let re = regex::Regex::new(r"(?i)\bresets (?:([A-Z][a-z]{2}) (\d{1,2}), (?:(\d{4}), )?)?(\d{1,2})(?::(\d{2}))? ?(am|pm)\b(?: \(([^)]+)\))?").ok()?;
    let c = re.captures(text)?;
    let num = |i: usize| c.get(i).and_then(|m| m.as_str().parse::<i64>().ok());
    let pm = c.get(6).is_some_and(|m| m.as_str().eq_ignore_ascii_case("pm"));
    let hour = (num(4)? % 12) + if pm { 12 } else { 0 };
    let minute = num(5).unwrap_or(0);
    if hour > 23 || minute > 59 {
        return None;
    }
    let tz = match c.get(7) {
        Some(z) => jiff::tz::TimeZone::get(z.as_str()).ok()?,
        None => jiff::tz::TimeZone::system(),
    };
    let today = jiff::Timestamp::from_second(now).ok()?.to_zoned_datetime(tz.clone()).date();
    let at = |date: jiff::civil::Date| -> Option<i64> {
        let dt = jiff::civil::DateTime::new(date.year(), date.month(), date.day(), hour as i8, minute as i8, 0, 0).ok()?;
        Some(dt.to_zoned_datetime(tz.clone()).ok()?.timestamp().as_second())
    };
    match c.get(1) {
        None => {
            // A time alone: its next occurrence.
            let t = at(today)?;
            if t > now { Some(t) } else { at(today.tomorrow().ok()?) }
        }
        Some(m) => {
            const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
            let month = MONTHS.iter().position(|x| x.eq_ignore_ascii_case(m.as_str()))? as i8 + 1;
            let year = num(3).map(|y| y as i16).unwrap_or(today.year());
            at(jiff::civil::Date::new(year, month, num(2)? as i8).ok()?)
        }
    }
}

/// A usage limit an agent reported as an error (Codex's
/// `usage_limit_exceeded`, Antigravity's exhausted quota), never another
/// error: "You've hit your usage limit … try again in 2 hours 5 minutes",
/// "… try again at 3:05 PM", "Your quota will reset after 2h5m3s". The
/// reset is read when the text names one.
pub fn error_limit(text: &str, now: i64) -> Option<UsageLimit> {
    let lower = text.to_ascii_lowercase().replace('\u{2019}', "'");
    const SIGNS: [&str; 9] =
        ["usage limit", "hit your limit", "resource_exhausted", "resource exhausted", "exhausted your capacity", "quota exceeded", "exceeded your quota", "quota will reset", "quota reached"];
    if !SIGNS.iter().any(|s| lower.contains(s)) {
        return None;
    }
    let window = if lower.contains("weekly") {
        Some("weekly".to_string())
    } else if lower.contains("5-hour") || lower.contains("5 hour") || lower.contains("session limit") {
        Some("session".to_string())
    } else {
        None
    };
    let resets_at = reset_after(&lower).map(|secs| now + secs).or_else(|| reset_at(&lower.replace("try again at", "resets"), now));
    Some(UsageLimit { window, resets_at })
}

/// "try again in 2 days 3 hours 5 minutes", "reset after 2h5m3s",
/// "resets in 41m" as seconds.
fn reset_after(lower: &str) -> Option<i64> {
    let head = regex::Regex::new(r"(?:try again in|reset(?:s)? (?:after|in))\s+").ok()?;
    let rest = &lower[head.find(lower)?.end()..];
    let part = regex::Regex::new(r"^\s*(?:and\s+)?(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b,?").ok()?;
    let (mut at, mut total, mut any) = (0, 0i64, false);
    while let Some(c) = part.captures(&rest[at..]) {
        let n: i64 = c[1].parse().ok()?;
        total += n * match c[2].chars().next()? {
            'd' => 86_400,
            'h' => 3_600,
            'm' => 60,
            _ => 1,
        };
        any = true;
        at += c.get(0)?.end();
    }
    // "2h5m3s" runs its parts together.
    if !any {
        let packed = regex::Regex::new(r"^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?").ok()?;
        let c = packed.captures(rest)?;
        let n = |i: usize, unit: i64| c.get(i).and_then(|m| m.as_str().parse::<i64>().ok()).map(|v| v * unit);
        let parts = [n(1, 86_400), n(2, 3_600), n(3, 60), n(4, 1)];
        any = parts.iter().any(Option::is_some);
        total = parts.iter().flatten().sum();
    }
    (any && total > 0).then_some(total)
}

/// A time as this machine's clock shows it: `15:30`, or `Dec 12 15:30`
/// when it is not today.
pub fn clock(at: i64) -> String {
    let tz = jiff::tz::TimeZone::system();
    let Ok(t) = jiff::Timestamp::from_second(at) else { return String::new() };
    let z = t.to_zoned_datetime(tz.clone());
    let today = jiff::Timestamp::now().to_zoned_datetime(tz).date();
    if z.date() == today { format!("{:02}:{:02}", z.hour(), z.minute()) } else { format!("{} {:02}:{:02}", z.date(), z.hour(), z.minute()) }
}

/// A limit from one Claude transcript line: the reply of a turn the limit
/// cut off (or a reply that is only the limit line).
pub fn claude_limit_record(line: &str, now: i64) -> Option<UsageLimit> {
    if !line.contains("limit") {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    if v["type"] != "assistant" || v["isSidechain"].as_bool() == Some(true) {
        return None;
    }
    v["message"]["content"].as_array()?.iter().find_map(|b| claude_limit_line(b["text"].as_str()?, now))
}

/// One rate-limit window of a provider.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Window {
    /// `5h`, `weekly`, or the window's length.
    pub label: String,
    pub used_percent: f64,
    /// Unix seconds.
    pub resets_at: Option<i64>,
}

/// A provider's rate-limit windows as last seen, and when.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RateLimits {
    pub provider: String,
    pub windows: Vec<Window>,
    /// Unix seconds of the record they came from.
    pub seen_at: i64,
    /// A limit hit recently (Claude: its limit line).
    pub limit: Option<UsageLimit>,
}

impl RateLimits {
    /// The tightest window's used share (for the 80 % warning).
    pub fn max_used(&self) -> f64 {
        self.windows.iter().map(|w| w.used_percent).fold(0., f64::max)
    }
}

/// Window names: 300 minutes is the 5-hour window, 10080 the week.
fn window_label(minutes: i64) -> String {
    match minutes {
        300 => "5h".into(),
        10080 => "weekly".into(),
        m if m % 1440 == 0 => format!("{}d", m / 1440),
        m if m % 60 == 0 => format!("{}h", m / 60),
        m => format!("{m}m"),
    }
}

/// Codex's windows from one rollout line (`token_count` with `rate_limits`);
/// `seen` is the record's time (Unix seconds).
pub fn codex_rate_limits(line: &str, seen: i64) -> Option<Vec<Window>> {
    if !line.contains("rate_limits") {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    let rl = &v["payload"]["rate_limits"];
    if !rl.is_object() {
        return None;
    }
    let mut out = Vec::new();
    for key in ["primary", "secondary"] {
        let w = &rl[key];
        let Some(used) = w["used_percent"].as_f64() else { continue };
        let minutes = w["window_minutes"].as_i64().unwrap_or(if key == "primary" { 300 } else { 10080 });
        let resets_at = w["resets_at"].as_i64().or_else(|| w["resets_in_seconds"].as_i64().map(|s| seen + s));
        out.push(Window { label: window_label(minutes), used_percent: used, resets_at });
    }
    (!out.is_empty()).then_some(out)
}

/// The record's time: `timestamp` (RFC 3339) as Unix seconds.
pub fn record_time(v: &Value) -> Option<i64> {
    v["timestamp"].as_str()?.parse::<jiff::Timestamp>().ok().map(|t| t.as_second())
}

/// Codex's latest windows: the newest `token_count` in the rollouts written
/// in the last week under `sessions`.
pub fn codex_latest(sessions: &Path) -> Option<RateLimits> {
    let mut files = super::history::files_newer(sessions, crate::model::now() - 7 * 86_400, 4);
    files.sort_by_key(|(_, m)| std::cmp::Reverse(*m));
    for (f, modified) in files.into_iter().take(20) {
        // An unreadable rollout (or one with a cut-off character) is
        // skipped; it does not end the search.
        let Ok(bytes) = std::fs::read(&f) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines().rev() {
            // Only `token_count` lines carry windows: the rest are not parsed.
            if !line.contains("rate_limits") {
                continue;
            }
            let seen = serde_json::from_str::<Value>(line).ok().and_then(|v| record_time(&v)).unwrap_or(modified);
            if let Some(windows) = codex_rate_limits(line, seen) {
                return Some(RateLimits { provider: "codex".into(), windows, seen_at: seen, limit: None });
            }
        }
    }
    None
}

/// Claude's latest limit: a limit line in a transcript written since the
/// reset could still be ahead (the last 7 days), whose reset has not passed.
pub fn claude_latest(projects: &Path, now: i64) -> Option<RateLimits> {
    let mut files = super::history::files_newer(projects, now - 7 * 86_400, 2);
    files.sort_by_key(|(_, m)| std::cmp::Reverse(*m));
    for (f, modified) in files.into_iter().take(40) {
        let Ok(bytes) = std::fs::read(&f) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        for line in text.lines().rev() {
            if let Some(limit) = claude_limit_record(line, modified)
                && limit.resets_at.is_none_or(|r| r > now)
            {
                return Some(RateLimits { provider: "claude".into(), windows: vec![], seen_at: modified, limit: Some(limit) });
            }
        }
    }
    None
}

/// Where each provider's records live (for [`collect`]).
#[derive(Clone, Debug)]
pub struct Roots {
    pub claude_projects: PathBuf,
    pub codex_sessions: PathBuf,
}

impl Roots {
    pub fn user() -> Roots {
        Roots { claude_projects: super::claude::config_dir().join("projects"), codex_sessions: super::codex::sessions_dir() }
    }
}

/// Every provider's latest windows / limit (file I/O: off the UI thread).
pub fn collect(roots: &Roots) -> Vec<RateLimits> {
    let now = crate::model::now();
    let mut out: Vec<RateLimits> = [codex_latest(&roots.codex_sessions), claude_latest(&roots.claude_projects, now)].into_iter().flatten().collect();
    out.sort_by(|a, b| b.max_used().total_cmp(&a.max_used()));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_reported_as_errors_are_read() {
        let now = 1_000_000;
        let codex = error_limit("You've hit your usage limit. Upgrade to Pro or try again in 2 hours 5 minutes.", now).unwrap();
        assert_eq!(codex.resets_at, Some(now + 2 * 3600 + 5 * 60));
        let agy = error_limit("RESOURCE_EXHAUSTED: You have exhausted your capacity on this model. Your quota will reset after 2h5m3s.", now).unwrap();
        assert_eq!(agy.resets_at, Some(now + 2 * 3600 + 5 * 60 + 3));
        // agy 1.5.30's own words, as it printed them.
        let agy = error_limit("Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 8m45s.", now).unwrap();
        assert_eq!(agy.resets_at, Some(now + 8 * 60 + 45));
        let weekly = error_limit("You've hit your weekly usage limit, try again in 3 days", now).unwrap();
        assert_eq!((weekly.window.as_deref(), weekly.resets_at), (Some("weekly"), Some(now + 3 * 86_400)));
        assert_eq!(error_limit("Quota exceeded for this project", now).unwrap().resets_at, None);
        assert!(error_limit("context window exceeded", now).is_none());
        assert!(error_limit("stream disconnected before completion", now).is_none());
        let at = error_limit("You've hit your usage limit. Try again at 3:05 PM.", now).unwrap();
        assert!(at.resets_at.is_some_and(|t| t > now && t <= now + 86_400));
    }

    #[test]
    fn claude_limit_lines_are_read() {
        let now = 1_765_000_000;
        let legacy = claude_limit_line("Claude AI usage limit reached|1765003600", now).unwrap();
        assert_eq!(legacy.resets_at, Some(1_765_003_600));
        let hit = claude_limit_line("You've hit your session limit · resets 3pm (UTC)", now).unwrap();
        assert_eq!(hit.window.as_deref(), Some("session"));
        let at = hit.resets_at.unwrap();
        assert!(at > now && at - now <= 86_400, "the next 3pm");
        assert_eq!(at.rem_euclid(86_400), 15 * 3600);
        let weekly = claude_limit_line("You\u{2019}ve hit your weekly limit · resets Dec 12, 9:30am (UTC)", now).unwrap();
        assert_eq!(weekly.window.as_deref(), Some("weekly"));
        assert_eq!(weekly.resets_at.unwrap().rem_euclid(86_400), 9 * 3600 + 1800);
        assert!(claude_limit_line("We should add a rate limit to the API.", now).is_none());
        let rec = r#"{"type":"assistant","isApiErrorMessage":true,"message":{"content":[{"type":"text","text":"Claude AI usage limit reached|1765003600"}]}}"#;
        assert_eq!(claude_limit_record(rec, now).unwrap().resets_at, Some(1_765_003_600));
    }

    #[test]
    fn codex_windows_come_from_token_count() {
        let line = r#"{"timestamp":"2025-12-06T10:00:00.000Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":42.0,"window_minutes":300,"resets_in_seconds":600},"secondary":{"used_percent":81.5,"window_minutes":10080,"resets_at":1765500000}}}}"#;
        let v: Value = serde_json::from_str(line).unwrap();
        let seen = record_time(&v).unwrap();
        let w = codex_rate_limits(line, seen).unwrap();
        assert_eq!(w[0].label, "5h");
        assert_eq!(w[0].resets_at, Some(seen + 600));
        assert_eq!(w[1].label, "weekly");
        let rl = RateLimits { provider: "codex".into(), windows: w, seen_at: seen, limit: None };
        assert!((rl.max_used() - 81.5).abs() < 1e-9);
    }

    #[test]
    fn latest_codex_windows_are_found_on_disk() {
        let dir = std::env::temp_dir().join(format!("cosmo-limits-{}", super::super::new_uuid()));
        let day = dir.join("2025").join("12").join("06");
        std::fs::create_dir_all(&day).unwrap();
        let rollout = [
            r#"{"type":"session_meta","payload":{"id":"x","cwd":"/w"}}"#,
            r#"{"timestamp":"2025-12-06T10:00:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":10.0,"window_minutes":300,"resets_in_seconds":60}}}}"#,
            r#"{"timestamp":"2025-12-06T10:05:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":12.0,"window_minutes":300,"resets_in_seconds":60}}}}"#,
        ];
        std::fs::write(day.join("rollout-2025-12-06T10-00-00-x.jsonl"), rollout.join("\n")).unwrap();
        let got = codex_latest(&dir).expect("found");
        assert!((got.windows[0].used_percent - 12.0).abs() < 1e-9, "the newest record wins");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
