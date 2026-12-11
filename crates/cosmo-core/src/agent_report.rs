//! Agents telling Cosmo about themselves (`cosmo pane report-agent`,
//! `report-agent-session`, `release-agent`, and the `agent.report` /
//! `agent.release` control methods).
//!
//! An agent's hook or plugin (an *integration*, named by a stable `source`
//! such as `cosmo:pi`) reports the state of the agent running in a terminal.
//! The first source to report *holds* the terminal: what it says beats what
//! the screen rules read, and no other source is listened to until the
//! holder releases the terminal (or the shell comes back to its prompt, which
//! means the agent is gone even if it never said so).
//!
//! Reports may carry a sequence number. Numbers must keep growing per source:
//! a report that is not newer than the last numbered one is dropped, so a
//! slow hook cannot overwrite what a later one said. Once a source has sent a
//! number, its unnumbered reports are dropped too.
//!
//! A known agent's name is normalised (`Claude-Code` → `claude`); a report
//! that names a known agent other than the one found running in the terminal
//! is dropped. A session report only records the agent's own session id.
//! Sources starting with `cosmo:` are Cosmo's own integrations
//! ([`crate::agent_integrations`]); that is a naming convention, not a check.

use std::collections::HashMap;
use std::time::Instant;

/// A reported state.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReportState {
    Idle,
    Working,
    Blocked,
    Unknown,
}

/// Every spelling a report may use, and what it means.
const SPELLINGS: &[(&str, ReportState)] = &[
    ("idle", ReportState::Idle),
    // A finished turn waits for the next prompt.
    ("done", ReportState::Idle),
    ("working", ReportState::Working),
    ("busy", ReportState::Working),
    ("blocked", ReportState::Blocked),
    ("waiting", ReportState::Blocked),
    ("unknown", ReportState::Unknown),
];

impl ReportState {
    pub fn parse(s: &str) -> Option<ReportState> {
        let word = s.trim().to_ascii_lowercase();
        SPELLINGS.iter().find(|(w, _)| *w == word).map(|(_, st)| *st)
    }

    pub fn label(self) -> &'static str {
        match self {
            ReportState::Idle => "idle",
            ReportState::Working => "working",
            ReportState::Blocked => "blocked",
            ReportState::Unknown => "unknown",
        }
    }
}

/// The source holding a terminal and its latest word.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Authority {
    pub source: String,
    pub agent: String,
    pub state: ReportState,
    pub message: Option<String>,
    pub session_id: Option<String>,
    pub at: Instant,
}

/// A report refused outright (answered with an error, unlike a report that
/// is merely dropped).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    InvalidSource(String),
    InvalidAgent,
}

impl Refused {
    pub fn code(&self) -> &'static str {
        match self {
            Refused::InvalidSource(_) => "invalid_source",
            Refused::InvalidAgent => "invalid_agent",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Refused::InvalidSource(why) => why.clone(),
            Refused::InvalidAgent => "agent must not be empty".into(),
        }
    }
}

/// Longest source name, in characters.
const SOURCE_LIMIT: usize = 80;

/// Whether `source` names one of Cosmo's own integrations.
pub fn official_source(source: &str) -> bool {
    source.starts_with("cosmo:")
}

fn source_name(raw: &str) -> Result<String, Refused> {
    let name = raw.trim();
    match name.chars().count() {
        0 => Err(Refused::InvalidSource("source must not be empty".into())),
        n if n > SOURCE_LIMIT => Err(Refused::InvalidSource(format!("source must be at most {SOURCE_LIMIT} characters"))),
        _ => Ok(name.to_string()),
    }
}

/// The label a report's agent name stands for: a known agent's canonical
/// label, else the name itself; `None` when it is blank.
pub fn normalize_agent(agent: &str) -> Option<String> {
    let name = agent.trim();
    if name.is_empty() {
        return None;
    }
    Some(match crate::foreground::lookup(name) {
        Some(label) => label.to_string(),
        None => name.to_string(),
    })
}

/// A session id reported without a state.
#[derive(Clone, Debug, Default)]
struct LooseSession {
    id: String,
}

/// Everything one terminal has been told.
#[derive(Clone, Debug, Default)]
pub struct Reports {
    /// Highest sequence number accepted, per source.
    high_water: HashMap<String, u64>,
    holder: Option<Authority>,
    loose: Option<LooseSession>,
}

impl Reports {
    /// Whether a report numbered `seq` (or unnumbered) from `source` would be
    /// taken now.
    pub fn is_newer(&self, source: &str, seq: Option<u64>) -> bool {
        match (self.high_water.get(source), seq) {
            (None, _) => true,
            (Some(mark), Some(n)) => n > *mark,
            (Some(_), None) => false,
        }
    }

    /// Take a report's number if it is newer; `false` drops the report.
    fn admit(&mut self, source: &str, seq: Option<u64>) -> bool {
        let fresh = self.is_newer(source, seq);
        if let (true, Some(n)) = (fresh, seq) {
            self.high_water.insert(source.to_string(), n);
        }
        fresh
    }

    fn held_by_other(&self, source: &str) -> bool {
        self.holder.as_ref().is_some_and(|h| h.source != source)
    }

    /// A state report. `detected` is the agent found running in the terminal,
    /// if any. `Ok(true)`: taken; `Ok(false)`: dropped (older, another holder,
    /// a contradicting agent).
    #[allow(clippy::too_many_arguments)]
    pub fn report(&mut self, source: &str, agent: &str, state: ReportState, message: Option<&str>, session_id: Option<&str>, seq: Option<u64>, detected: Option<&str>) -> Result<bool, Refused> {
        let source = source_name(source)?;
        let agent = normalize_agent(agent).ok_or(Refused::InvalidAgent)?;
        if self.held_by_other(&source) {
            return Ok(false);
        }
        let contradicts = match (detected, crate::foreground::lookup(&agent)) {
            (Some(running), Some(named)) => running != named,
            _ => false,
        };
        if contradicts || !self.admit(&source, seq) {
            return Ok(false);
        }
        let given = session_id.filter(|s| !s.is_empty()).map(str::to_string);
        // Keep the id the same agent reported earlier when this report has none.
        let kept = self.holder.as_ref().filter(|h| h.agent == agent).and_then(|h| h.session_id.clone());
        self.holder = Some(Authority {
            source,
            agent,
            state,
            message: message.filter(|m| !m.is_empty()).map(str::to_string),
            session_id: given.or(kept),
            at: Instant::now(),
        });
        Ok(true)
    }

    /// The agent's own session id, without a state.
    pub fn report_session(&mut self, source: &str, agent: &str, session_id: &str, seq: Option<u64>) -> Result<bool, Refused> {
        let source = source_name(source)?;
        let agent = normalize_agent(agent).ok_or(Refused::InvalidAgent)?;
        if session_id.trim().is_empty() || !self.admit(&source, seq) {
            return Ok(false);
        }
        if let Some(h) = self.holder.as_mut()
            && h.source == source
            && h.agent == agent
        {
            h.session_id = Some(session_id.to_string());
        }
        self.loose = Some(LooseSession { id: session_id.to_string() });
        Ok(true)
    }

    /// The holder lets go of the terminal. Returns whether it did.
    pub fn release(&mut self, source: &str, agent: &str, seq: Option<u64>) -> bool {
        let source = source.trim();
        let Some(agent) = normalize_agent(agent) else { return false };
        let holds = matches!(&self.holder, Some(h) if h.source == source && h.agent == agent);
        if !holds || !self.admit(source, seq) {
            return false;
        }
        self.clear()
    }

    /// The shell is back at its prompt: whatever agent held the terminal is
    /// gone. Returns whether one did.
    pub fn shell_returned(&mut self) -> bool {
        self.clear()
    }

    fn clear(&mut self) -> bool {
        self.loose = None;
        self.holder.take().is_some()
    }

    pub fn authority(&self) -> Option<&Authority> {
        self.holder.as_ref()
    }

    /// The agent's own session id, from a state or a session report.
    pub fn session_id(&self) -> Option<&str> {
        self.holder.as_ref().and_then(|h| h.session_id.as_deref()).or_else(|| self.loose.as_ref().map(|l| l.id.as_str()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ReportState::*;

    #[test]
    fn numbers_only_move_forward_per_source() {
        let mut r = Reports::default();
        let say = |r: &mut Reports, st, seq| r.report("hook", "bot", st, None, None, seq, None);
        assert_eq!(say(&mut r, Working, Some(10)), Ok(true));
        assert_eq!(say(&mut r, Idle, Some(9)), Ok(false), "older");
        assert_eq!(say(&mut r, Idle, Some(10)), Ok(false), "same number");
        assert_eq!(say(&mut r, Idle, None), Ok(false), "unnumbered after numbered");
        assert_eq!(r.authority().map(|a| a.state), Some(Working));
        assert_eq!(r.report("hook", "bot", Blocked, Some("approve deploy"), None, Some(11), None), Ok(true));
        assert_eq!(r.authority().and_then(|a| a.message.as_deref()), Some("approve deploy"));
        assert!(!r.release("hook", "bot", Some(11)), "a release needs a newer number too");
        assert!(r.release("hook", "bot", Some(12)));
        assert!(r.authority().is_none());
        assert_eq!(say(&mut r, Idle, Some(12)), Ok(false), "the mark survives a release");
        assert_eq!(say(&mut r, Idle, Some(13)), Ok(true));
        // A source that never numbers its reports is always heard.
        let mut u = Reports::default();
        assert_eq!(u.report("plain", "bot", Working, None, None, None, None), Ok(true));
        assert_eq!(u.report("plain", "bot", Idle, None, None, None, None), Ok(true));
        assert!(u.is_newer("plain", None) && u.is_newer("other", Some(0)));
    }

    #[test]
    fn one_holder_at_a_time() {
        let mut r = Reports::default();
        assert_eq!(r.report("a", "bot", Working, None, None, Some(1), None), Ok(true));
        assert_eq!(r.report("b", "bot", Idle, None, None, Some(1), None), Ok(false));
        assert!(!r.release("b", "bot", Some(2)), "only the holder releases");
        assert!(!r.release("a", "someone-else", Some(2)), "and only for its agent");
        assert!(r.release(" a ", "bot", Some(2)));
        assert_eq!(r.report("b", "bot", Idle, None, None, Some(1), None), Ok(true));
        assert!(r.shell_returned(), "the shell prompt ends an unreleased agent");
        assert!(r.authority().is_none() && r.session_id().is_none());
        assert!(!r.shell_returned());
    }

    #[test]
    fn refusals_and_agent_names() {
        let mut r = Reports::default();
        let long = "s".repeat(SOURCE_LIMIT + 1);
        assert_eq!(r.report(&long, "pi", Working, None, None, None, None).unwrap_err().code(), "invalid_source");
        assert_eq!(r.report("  ", "pi", Working, None, None, None, None).unwrap_err().code(), "invalid_source");
        assert_eq!(r.report("x", "", Working, None, None, None, None), Err(Refused::InvalidAgent));
        assert_eq!(Refused::InvalidAgent.message(), "agent must not be empty");
        assert!(official_source("cosmo:pi") && !official_source("pi"));
        assert_eq!(r.report("cosmo:pi", "pi", Working, None, Some("s-1"), Some(1), Some("pi")), Ok(true));
        assert_eq!(r.session_id(), Some("s-1"));
        // The same agent keeps its session id when a later report has none.
        assert_eq!(r.report("cosmo:pi", "pi", Idle, None, None, Some(2), Some("pi")), Ok(true));
        assert_eq!(r.session_id(), Some("s-1"));
        let mut q = Reports::default();
        assert_eq!(q.report("x", "claude-code", Working, None, None, None, Some("codex")), Ok(false), "contradicts the running agent");
        assert_eq!(q.report("x", "Claude-Code", Working, None, None, None, Some("claude")), Ok(true));
        assert_eq!(q.authority().unwrap().agent, "claude");
        assert_eq!(normalize_agent("  my-bot "), Some("my-bot".into()));
        assert_eq!(normalize_agent(" "), None);
    }

    #[test]
    fn session_reports_leave_the_state_alone() {
        let mut r = Reports::default();
        r.report("cosmo:kimi", "kimi", Working, None, None, Some(1), None).unwrap();
        assert_eq!(r.report_session("cosmo:kimi", "kimi", "abc", Some(2)), Ok(true));
        assert_eq!(r.authority().map(|a| (a.state, a.session_id.as_deref())), Some((Working, Some("abc"))));
        assert_eq!(r.report_session("cosmo:kimi", "kimi", " ", Some(3)), Ok(false));
        // Without a holder the id is still remembered.
        let mut s = Reports::default();
        assert_eq!(s.report_session("cosmo:grok", "grok", "g-7", None), Ok(true));
        assert!(s.authority().is_none());
        assert_eq!(s.session_id(), Some("g-7"));
    }

    #[test]
    fn state_spellings() {
        for (word, want) in [("done", Idle), (" IDLE ", Idle), ("busy", Working), ("waiting", Blocked), ("unknown", Unknown)] {
            assert_eq!(ReportState::parse(word), Some(want), "{word}");
        }
        assert_eq!(ReportState::parse("nope"), None);
        assert_eq!(Blocked.label(), "blocked");
    }
}
