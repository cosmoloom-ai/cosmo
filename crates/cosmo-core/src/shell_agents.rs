//! Agents in plain shell terminals: one the user started by hand (`claude`
//! typed at the prompt) or one that reports itself (`cosmo pane
//! report-agent`), followed with its state like a Cosmo session.
//!
//! Each [`ShellAgents::tick`]:
//! 1. picks up the last process probe if it finished and, every
//!    [`PROBE_INTERVAL`] (slower while nothing changes, at once when a
//!    terminal comes or goes), starts the next on a worker thread
//!    ([`crate::foreground::probe`] over the terminals' shell pids), so the
//!    UI thread never walks the process table;
//! 2. decides each terminal's agent: the reporter holding it, else the
//!    agent in its foreground. A new agent gets its screen rules
//!    ([`crate::detect::for_label`]); no agent clears it. The shell back at
//!    its prompt also releases a reporter that never did (safety net);
//! 3. reads the agent's state from the terminal ([`TermSession::reading`]:
//!    its report, OSC 7501, the screen rules, the title) and feeds
//!    [`crate::attention`], so done-unseen marks, toasts and sounds work as
//!    for sessions; [`ShellAgents::run`] is the bare session notices read.
//!
//! [`TermSession::reading`]: crate::term::TermSession::reading

use crate::attention::{Attention, Level, Notice};
use crate::foreground::{Found, Foreground};
use crate::orchestrator::{RunInfo, RunState};
use crate::providers::AgentKind;
use crate::shells::Shell;
use crate::term::Activity;
use std::collections::HashMap;
use std::sync::mpsc::{Receiver, TryRecvError};
use std::time::{Duration, Instant};

/// How often the process table is read while terminals change.
const PROBE_INTERVAL: Duration = Duration::from_millis(500);
/// The slowest pace, reached step by step while probes find nothing new
/// (an idle or parked workspace): an agent typed at a prompt still shows
/// within a couple of seconds.
const PROBE_INTERVAL_MAX: Duration = Duration::from_millis(1500);

/// An agent in a terminal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShellAgent {
    /// Agent label (`claude`, `agy`), or a reporter's own name.
    pub label: String,
    /// Cosmo's catalogue entry for it, when there is one.
    pub kind: Option<AgentKind>,
    pub state: RunState,
    /// Found in the foreground (its process), else only reported.
    pub process: Option<String>,
    pub pid: Option<u32>,
    /// Named by `COSMO_AGENT` on a wrapper.
    pub hinted: bool,
    /// A source reports for it (`cosmo pane report-agent`).
    pub reporter: Option<String>,
    /// The reporter's message (why it is blocked).
    pub message: Option<String>,
    pub session_id: Option<String>,
    /// The terminal's folder.
    pub cwd: std::path::PathBuf,
}

/// The catalogue entry for an agent label: the agent whose screen rules
/// have that id, else one known by that name.
pub fn kind_of(label: &str) -> Option<AgentKind> {
    AgentKind::all().find(|k| crate::detect::catalogue_label(k.id()) == Some(label)).or_else(|| crate::orchestrator::agent_by_name(label))
}

fn run_state(activity: Activity) -> RunState {
    match activity {
        Activity::Working => RunState::Working,
        Activity::Blocked => RunState::Waiting,
        Activity::Idle => RunState::Idle,
    }
}

/// A probe in flight: the shells it covers (terminal id → shell pid) and
/// where its answer (shell pid → foreground) arrives.
struct Probe {
    shells: HashMap<String, u32>,
    answer: Receiver<HashMap<u32, Foreground>>,
}

/// The agents of a workspace's terminals.
#[derive(Default)]
pub struct ShellAgents {
    agents: HashMap<String, ShellAgent>,
    /// Each terminal's foreground as the last finished probe saw it.
    foreground: HashMap<String, Foreground>,
    attention: Attention,
    in_flight: Option<Probe>,
    last_probe: Option<Instant>,
    /// The terminals (id → shell pid) the last probe covered.
    probed: HashMap<String, u32>,
    /// Probes in a row that changed no terminal's foreground.
    quiet: u32,
    /// Each agent as a bare session ([`ShellAgents::run`]).
    runs: HashMap<String, RunInfo>,
}

impl ShellAgents {
    /// The agent in terminal `id`.
    pub fn get(&self, id: &str) -> Option<&ShellAgent> {
        self.agents.get(id)
    }

    pub fn is_unseen(&self, id: &str) -> bool {
        self.attention.is_unseen(id)
    }

    /// How urgent terminal `id`'s agent is (`None`: no agent).
    pub fn level(&self, id: &str) -> Option<Level> {
        let agent = self.agents.get(id)?;
        Some(Level::of_state(agent.state, self.attention.is_unseen(id)))
    }

    /// The agent of terminal `id` as a bare session, as notices and toasts
    /// read it (agents Cosmo's catalogue knows).
    pub fn run(&self, id: &str) -> Option<&RunInfo> {
        self.runs.get(id)
    }

    /// The terminal on screen (`None`: none of these) and whether the
    /// window has the focus; returns whether an agent became seen.
    pub fn set_viewing(&mut self, id: Option<&str>, focused: bool) -> bool {
        let seen = self.attention.set_viewing(id, focused);
        if seen {
            self.rebuild_runs();
        }
        seen
    }

    pub fn take_notices(&mut self) -> Vec<Notice> {
        self.attention.take_notices()
    }

    /// Follow the terminals; returns whether an agent came, went or changed.
    pub fn tick(&mut self, list: &[Shell]) -> bool {
        self.collect_probe();
        self.start_probe(list);
        let mut next = HashMap::new();
        for shell in list {
            if let Some(agent) = self.observe(shell) {
                next.insert(shell.id().to_owned(), agent);
            }
        }
        let gone: Vec<String> = self.agents.keys().filter(|id| !next.contains_key(*id)).cloned().collect();
        for id in &gone {
            self.attention.forget(id);
        }
        for (id, agent) in &next {
            self.attention.observe(id, agent.state);
        }
        let changed = next != self.agents;
        self.agents = next;
        self.rebuild_runs();
        changed
    }

    /// Take a finished probe's answer.
    fn collect_probe(&mut self) {
        let Some(probe) = &self.in_flight else { return };
        match probe.answer.try_recv() {
            Ok(by_pid) => {
                let now: HashMap<String, Foreground> = probe.shells.iter().filter_map(|(id, pid)| Some((id.clone(), by_pid.get(pid)?.clone()))).collect();
                self.quiet = if now == self.foreground { self.quiet.saturating_add(1) } else { 0 };
                self.foreground = now;
                self.in_flight = None;
            }
            Err(TryRecvError::Disconnected) => self.in_flight = None,
            Err(TryRecvError::Empty) => {}
        }
    }

    /// The wait before the next probe: [`PROBE_INTERVAL`], growing by that
    /// much per quiet probe up to [`PROBE_INTERVAL_MAX`].
    fn interval(&self) -> Duration {
        (PROBE_INTERVAL * self.quiet.saturating_add(1)).min(PROBE_INTERVAL_MAX)
    }

    /// Start the next probe when none runs and one is due: a terminal that
    /// came, went or restarted makes it due at once.
    fn start_probe(&mut self, list: &[Shell]) {
        if self.in_flight.is_some() {
            return;
        }
        let shells: HashMap<String, u32> = list.iter().filter_map(|s| Some((s.id().to_owned(), s.session.as_ref()?.pid()?))).collect();
        if shells != self.probed {
            self.quiet = 0;
        } else if self.last_probe.is_some_and(|at| at.elapsed() < self.interval()) {
            return;
        }
        self.probed = shells.clone();
        let pids: Vec<u32> = shells.values().copied().collect();
        let (send, answer) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = send.send(crate::foreground::probe(&pids));
        });
        self.in_flight = Some(Probe { shells, answer });
        self.last_probe = Some(Instant::now());
    }

    /// The agent in one terminal now, keeping its screen manifest in step.
    fn observe(&self, shell: &Shell) -> Option<ShellAgent> {
        let session = shell.session.as_ref()?;
        let id = shell.id();
        let before = self.agents.get(id);
        let foreground = self.foreground.get(id);
        let mut reports = session.reports();
        if matches!(foreground, Some(Foreground::Shell)) && reports.authority().is_some() {
            // Back at the prompt: a reporter that never released lets go.
            session.with_reports(|r| r.shell_returned());
            reports.shell_returned();
        }
        let report = reports.authority().cloned();
        let process: Option<&Found> = match foreground {
            Some(Foreground::Agent(found)) => Some(found),
            _ => None,
        };
        let Some(label) = report.as_ref().map(|r| r.agent.clone()).or_else(|| process.map(|f| f.agent.to_owned())) else {
            if before.is_some() {
                session.set_manifest(None);
            }
            return None;
        };
        if before.is_none_or(|a| a.label != label) {
            session.set_manifest(crate::detect::for_label(&label));
        }
        Some(ShellAgent {
            kind: kind_of(&label),
            state: run_state(session.reading().0),
            process: process.map(|f| f.process.clone()),
            pid: process.map(|f| f.pid),
            hinted: process.is_some_and(|f| f.hinted),
            reporter: report.as_ref().map(|r| r.source.clone()),
            message: report.as_ref().and_then(|r| r.message.clone()),
            session_id: reports.session_id().map(str::to_owned),
            cwd: shell.entry.cwd.clone(),
            label,
        })
    }

    fn rebuild_runs(&mut self) {
        let attention = &self.attention;
        self.runs = self
            .agents
            .iter()
            .filter_map(|(id, agent)| {
                let mut run = RunInfo::bare(id, agent.state, attention.is_unseen(id));
                run.agent = agent.kind?;
                run.title = agent.message.clone().unwrap_or_else(|| agent.label.clone());
                run.cwd = agent.cwd.clone();
                Some((id.clone(), run))
            })
            .collect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_map_to_the_catalogue() {
        assert_eq!(kind_of("claude"), Some(AgentKind::CLAUDE_CODE));
        assert_eq!(kind_of("agy").map(|k| k.id()), Some("antigravity"));
        assert_eq!(kind_of("qodercli").map(|k| k.id()), Some("qoder"));
        assert_eq!(kind_of("my-own-bot"), None);
        assert_eq!(run_state(Activity::Blocked), RunState::Waiting);
    }

    #[test]
    fn no_terminals_means_no_agents_and_one_probe_at_a_time() {
        let mut agents = ShellAgents::default();
        assert!(!agents.tick(&[]));
        assert!(agents.in_flight.is_some(), "the first tick starts a probe");
        let started = agents.last_probe;
        assert!(!agents.tick(&[]));
        assert!(agents.last_probe == started || agents.in_flight.is_none(), "never two in flight");
        assert!(agents.get("t1").is_none() && agents.level("t1").is_none() && agents.run("t1").is_none());
    }

    #[test]
    fn quiet_probes_slow_down_to_a_limit() {
        let mut agents = ShellAgents::default();
        assert_eq!(agents.interval(), PROBE_INTERVAL);
        agents.quiet = 1;
        assert_eq!(agents.interval(), PROBE_INTERVAL * 2);
        agents.quiet = u32::MAX;
        assert_eq!(agents.interval(), PROBE_INTERVAL_MAX);
    }

    /// A fake `claude.exe` started from a real shell in a real terminal
    /// shows up as that terminal's agent; its own report then decides its
    /// state; the shell back at its prompt clears both.
    #[cfg(windows)]
    #[test]
    fn a_hand_started_agent_in_a_terminal_is_followed() {
        use crate::agent_report::ReportState;
        use crate::shells::ShellEntry;
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-shell-agent"));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("claude.exe");
        std::fs::copy(r"C:\Windows\System32\PING.EXE", &fake).unwrap();
        // The shell runs the agent, then a plain program.
        let script = format!("& '{}' -n 4 127.0.0.1 | Out-Null; ping -n 60 127.0.0.1 | Out-Null", fake.display());
        let args: Vec<String> = ["-NoLogo", "-NoProfile", "-Command", &script].map(String::from).to_vec();
        let t = crate::term::TermSession::spawn("powershell.exe", &args, &dir, &[], 80, 24).unwrap();
        let shell = Shell { entry: ShellEntry { id: "t1".into(), n: 1, cwd: dir.clone(), name: None }, session: Some(t.clone()), error: None, temp: false };
        let list = vec![shell];
        let mut agents = ShellAgents::default();
        let wait = |agents: &mut ShellAgents, want: &dyn Fn(Option<&ShellAgent>) -> bool| {
            let deadline = Instant::now() + Duration::from_secs(15);
            while Instant::now() < deadline {
                agents.tick(&list);
                if want(agents.get("t1")) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            false
        };
        assert!(wait(&mut agents, &|a| a.is_some_and(|a| a.label == "claude")), "the fake agent is found");
        let a = agents.get("t1").unwrap().clone();
        assert_eq!(a.kind, Some(AgentKind::CLAUDE_CODE));
        assert!(a.process.as_deref().is_some_and(|p| p.eq_ignore_ascii_case("claude.exe")));
        assert!(agents.run("t1").is_some_and(|r| r.agent == AgentKind::CLAUDE_CODE && r.cwd == dir));
        // Its own report wins over the screen.
        t.with_reports(|r| r.report("my-hook", "claude", ReportState::Blocked, Some("approve"), None, Some(1), Some("claude")).unwrap());
        assert!(wait(&mut agents, &|a| a.is_some_and(|a| a.state == RunState::Waiting && a.reporter.as_deref() == Some("my-hook"))));
        assert_eq!(agents.level("t1"), Some(Level::NeedsYou));
        // The fake agent ends (the shell runs a plain program): the reporter
        // still holds the terminal until it releases.
        assert!(wait(&mut agents, &|a| a.is_some_and(|a| a.process.is_none() && a.reporter.is_some())));
        assert!(t.with_reports(|r| r.release("my-hook", "claude", Some(2))).unwrap());
        assert!(wait(&mut agents, &|a| a.is_none()));
        t.kill();
        std::fs::remove_dir_all(&dir).ok();
    }
}
