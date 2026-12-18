//! The agent runtime. Starts agent CLIs for tasks and crew seats, each in
//! its own terminal (see [`crate::term`]), follows their status, routes bus
//! messages between agents, the user (Inbox) and new helper runs, and
//! enforces crew limits.
//!
//! A run is a **session**: it keeps its chat ([`crate::session::Chat`]), is
//! saved to `.cosmo/runs/<id>.run.json` and comes back when the workspace is
//! opened again. A message to a finished session resumes the agent's own
//! conversation (its resume flag and session id) in the same folder; a
//! message to a running one is typed into its terminal.
//!
//! It is driven by [`Orchestrator::tick`], which the UI calls on a timer.
//! Process I/O, worktree setup and reading the agents' session files happen
//! on background threads; `tick` only collects what they found.

use crate::attention::{Attention, Notice};
use crate::bus::{self, Envelope, Kind};
use crate::config::AppConfig;
use crate::crew::{self, Crew, Seat, Workplace};
use crate::events::Domain;
use crate::inbox::{self, InboxItem, InboxKind, InboxState};
use crate::model::{new_id, now, slug};
use crate::plugins::{self, Event};
use crate::providers::{AgentKind, Effort, Permission, PromptMode};
use crate::session::{self, ApprovalKeys, Chat, ChatEntry, ChatItem, ChatSource, PermissionState, Signal, SourceReader};
use crate::tasks::{self, Placement, TaskStatus};
use crate::term::{Activity, TermSession};
use crate::workspace::Workspace;
use crate::{git, manifest, memory, worktrees};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

mod branching;
pub use branching::RewindCheck;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    #[default]
    Queued,
    Working,
    /// Needs the user: a permission request, a question (`cosmo ask`), a
    /// prompt on the agent's screen.
    Waiting,
    /// Waiting for another agent (`cosmo wait`, or its helpers are still
    /// running). Not something for the user to do.
    WaitingOnAgent,
    /// The agent finished its turn; its terminal stays open for more.
    Idle,
    Done,
    Failed,
    Stopped,
}

impl RunState {
    pub fn is_live(self) -> bool {
        matches!(self, RunState::Queued | RunState::Working | RunState::Waiting | RunState::WaitingOnAgent | RunState::Idle)
    }
    /// A real prompt or approval for the user.
    pub fn needs_you(self) -> bool {
        self == RunState::Waiting
    }
    pub fn key(self) -> &'static str {
        match self {
            RunState::Queued => "run.queued",
            RunState::Working => "run.working",
            RunState::Waiting => "run.waiting",
            RunState::WaitingOnAgent => "run.waiting_agent",
            RunState::Idle => "run.idle",
            RunState::Done => "run.done",
            RunState::Failed => "run.failed",
            RunState::Stopped => "run.stopped",
        }
    }
}

/// What to run.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RunSpec {
    pub title: String,
    pub prompt: String,
    pub seat: Seat,
    pub crew_id: Option<String>,
    pub task_id: Option<String>,
    /// (A placement from a newer Cosmo reads as the default, keeping the run.)
    #[serde(deserialize_with = "crate::store::or_default")]
    pub placement: Placement,
    /// Work in this folder (e.g. the parent's worktree) instead of deciding.
    pub cwd: Option<PathBuf>,
    pub parent: Option<String>,
    pub is_leader: bool,
    /// A plain session (no task): the agent starts without Cosmo's task
    /// brief; `prompt`, if any, is its first message.
    pub plain: bool,
}

/// What the UI shows about a run (a session).
#[derive(Clone, Debug)]
pub struct RunInfo {
    pub id: String,
    pub title: String,
    pub role: String,
    pub agent: AgentKind,
    pub model: String,
    pub effort: Effort,
    pub permission: Permission,
    pub state: RunState,
    pub task_id: Option<String>,
    pub crew_id: Option<String>,
    pub parent: Option<String>,
    /// A plain session (no task brief), not a task.
    pub plain: bool,
    pub cwd: PathBuf,
    pub branch: Option<String>,
    pub started: i64,
    pub ended: Option<i64>,
    pub last_line: String,
    /// Set by the stall detector: silent too long or repeating one error.
    pub stalled: Option<Stall>,
    /// The agent's own session id, once known (for resume).
    pub session: Option<String>,
    /// Where the chat comes from: structured (Deep agents) or prompts only.
    pub chat_source: ChatSource,
    /// A follow-up continues the agent's own conversation (it has a resume
    /// flag and its session id is known). Otherwise a follow-up to a
    /// finished session starts a new conversation in the same folder.
    pub resumable: bool,
    /// Moves whenever the chat changes.
    pub chat_revision: u64,
    /// For `WaitingOnAgent`: the roles it waits for (live helpers).
    pub waiting_for: Vec<String>,
    /// The agent's process runs but its own UI is not ready for input yet
    /// (Claude: before its SessionStart hook; Codex / Gemini: before their
    /// session file or a settled screen without a prompt). Messages are held
    /// until it is ([`Orchestrator::send_to_session`]).
    pub starting: bool,
    /// The agent waits for the user at a prompt only its terminal shows
    /// (a start-up dialog, sign-in, a menu): the chat shows the terminal.
    pub screen_prompt: bool,
    /// Finished a turn while the user was not looking; cleared when the
    /// user opens it ([`crate::attention`], "done").
    pub unseen: bool,
    /// Stopped by Cosmo after idling out of sight (hibernation):
    /// opening it brings the agent back ([`Orchestrator::set_viewing`]).
    pub hibernated: bool,
    /// The agent stopped on a usage limit: Cosmo continues it at this time
    /// (Unix seconds) unless told not to ([`Orchestrator::skip_continue`]).
    pub limit_reset: Option<i64>,
    reported: bool,
}

impl RunInfo {
    pub fn needs_you(&self) -> bool {
        self.state.needs_you()
    }

    /// A bare session for tests.
    #[cfg(test)]
    pub(crate) fn test(id: &str, state: RunState, unseen: bool) -> RunInfo {
        Self::bare(id, state, unseen)
    }

    /// A bare session: what notices and roll-ups read of an agent Cosmo did
    /// not start (one started by hand in a terminal, [`crate::shell_agents`]).
    pub fn bare(id: &str, state: RunState, unseen: bool) -> RunInfo {
        RunInfo {
            id: id.to_string(),
            title: id.to_string(),
            role: String::new(),
            agent: AgentKind::CLAUDE_CODE,
            model: String::new(),
            effort: Effort::default(),
            permission: Permission::default(),
            state,
            task_id: None,
            crew_id: None,
            parent: None,
            plain: true,
            cwd: PathBuf::new(),
            branch: None,
            started: 0,
            ended: None,
            last_line: String::new(),
            stalled: None,
            session: None,
            chat_source: ChatSource::of(AgentKind::CLAUDE_CODE),
            resumable: false,
            chat_revision: 0,
            waiting_for: vec![],
            starting: false,
            screen_prompt: false,
            unseen,
            hibernated: false,
            limit_reset: None,
            reported: true,
        }
    }
}

/// A session's chat as the UI draws it: what its chat revision covers
/// ([`Orchestrator::chat_revision`]), so the UI may keep it until that
/// moves. Not the session's state: a turn ends (Stop, a turn-end record)
/// without the chat changing, so the working indicator reads the live
/// [`RunInfo::state`], as the chat reads the live session's status.
#[derive(Clone, Debug)]
pub struct ChatView {
    pub revision: u64,
    /// Shared: the chat view takes it on every frame without a copy.
    pub entries: Arc<[ChatEntry]>,
    pub source: ChatSource,
    /// Messages the agent has not received yet (shown as pending).
    pub queued: Vec<String>,
    /// Their ids, in the same order: the queue's controls name a message
    /// by id ([`Orchestrator::remove_queued`]).
    pub queued_ids: Vec<u64>,
    /// A turn failed: the queue waits for Resume.
    pub queue_paused: bool,
    /// The conversation's context use, as the agent last reported it.
    pub usage: Option<session::ContextUsage>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stall {
    Silent,
    RepeatingError,
}

impl Stall {
    pub fn key(self) -> &'static str {
        match self {
            Stall::Silent => "stall.silent",
            Stall::RepeatingError => "stall.repeating",
        }
    }
}

/// Minutes without output before a working run counts as stuck.
pub const STALL_SILENCE_MINUTES: u64 = 10;
/// The same error line this many times in the recent output counts as stuck.
pub const STALL_REPEATS: usize = 5;

/// Normalise an error line so "error at line 12" and "error at line 13" match.
fn error_signature(line: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    if !(lower.contains("error") || lower.contains("failed") || lower.contains("panic")) {
        return None;
    }
    let sig: String = lower.chars().map(|c| if c.is_ascii_digit() { '#' } else { c }).collect();
    let sig = sig.trim().to_string();
    (sig.len() > 8).then_some(sig)
}

/// Detect a stall from recent output and time since the last line.
pub fn detect_stall(recent: &[String], silent_for: std::time::Duration) -> Option<Stall> {
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for line in recent {
        if let Some(sig) = error_signature(line) {
            *counts.entry(sig).or_default() += 1;
        }
    }
    if counts.values().any(|&n| n >= STALL_REPEATS) {
        return Some(Stall::RepeatingError);
    }
    if silent_for >= std::time::Duration::from_secs(STALL_SILENCE_MINUTES * 60) {
        return Some(Stall::Silent);
    }
    None
}

/// How the next process of a session starts.
#[derive(Clone, Debug)]
enum LaunchMode {
    /// A new conversation from the task brief.
    Fresh,
    /// Continue the agent's conversation `session` with `text`.
    Resume { session: String, text: String },
    /// The agent cannot resume: a new conversation with the brief and `text`.
    Restart { text: String },
}

/// An agent permission request waiting for Allow once / Deny.
#[derive(Clone, Debug)]
struct PendingPerm {
    request: String,
    tool: String,
    /// The Inbox item standing for it.
    item: Option<String>,
    /// A hook holds it: answer through the decision file.
    held: bool,
    /// The hook let go; the agent shows its own prompt: answer with keys.
    released: bool,
}

/// The background thread that follows a session's structured source.
struct Follower {
    stop: Arc<AtomicBool>,
    out: Arc<Mutex<FollowerOut>>,
    /// Set when the thread has read for the last time.
    done: Arc<AtomicBool>,
    /// The thread, woken by [`Follower::finish`] for its last read.
    thread: std::thread::Thread,
}

struct FollowerOut {
    signals: Vec<Signal>,
    position: (Option<PathBuf>, u64),
}

impl Follower {
    fn start(mut reader: Box<dyn SourceReader>, chat: Arc<Mutex<Chat>>) -> Follower {
        let stop = Arc::new(AtomicBool::new(false));
        // Where the reader starts, until its first read says more: taking
        // the position before then must not lose the saved one.
        let out = Arc::new(Mutex::new(FollowerOut { signals: Vec::new(), position: reader.position() }));
        let done = Arc::new(AtomicBool::new(false));
        let (stop2, out2, done2) = (stop.clone(), out.clone(), done.clone());
        let thread = std::thread::spawn(move || {
            loop {
                let last = stop2.load(Ordering::Relaxed);
                let (ops, signals) = reader.poll();
                if !ops.is_empty()
                    && let Ok(mut c) = chat.lock()
                {
                    c.apply(ops);
                }
                if let Ok(mut o) = out2.lock() {
                    o.signals.extend(signals);
                    o.position = reader.position();
                }
                if last {
                    break;
                }
                // 300 ms between reads; a finish ends the wait at once.
                let until = Instant::now() + Duration::from_millis(300);
                while !stop2.load(Ordering::Relaxed) {
                    let left = until.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    std::thread::park_timeout(left);
                }
            }
            done2.store(true, Ordering::Release);
        })
        .thread()
        .clone();
        Follower { stop, out, done, thread }
    }

    fn take(&self) -> (Vec<Signal>, (Option<PathBuf>, u64)) {
        self.out.lock().map(|mut o| (std::mem::take(&mut o.signals), o.position.clone())).unwrap_or_default()
    }

    /// How far the reader has read (its signals stay for [`Follower::take`]).
    fn position(&self) -> Option<(Option<PathBuf>, u64)> {
        self.out.lock().ok().map(|o| o.position.clone())
    }

    /// Read what is left, then end.
    fn finish(&self) {
        self.stop.store(true, Ordering::Relaxed);
        self.thread.unpark();
    }

    fn is_done(&self) -> bool {
        self.done.load(Ordering::Acquire)
    }

    /// Finish these followers and wait (at most 500 ms for all of them
    /// together) for their last reads: what an agent wrote just before it
    /// exited (its SessionStart, its last messages) counts.
    fn finish_and_wait(followers: &[&Follower]) {
        for f in followers {
            f.finish();
        }
        let since = Instant::now();
        while followers.iter().any(|f| !f.is_done()) && since.elapsed() < Duration::from_millis(500) {
            std::thread::sleep(Duration::from_millis(2));
        }
    }
}

/// A session saved in `.cosmo/runs/<id>.run.json`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RunRecord {
    pub id: String,
    pub spec: RunSpec,
    pub state: RunState,
    pub cwd: PathBuf,
    pub branch: Option<String>,
    pub started: i64,
    pub ended: Option<i64>,
    /// The agent's own session id.
    pub session: Option<String>,
    /// The agent's session file and how far Cosmo has read it.
    pub source: Option<PathBuf>,
    pub source_offset: u64,
    /// Program and arguments of the last start (never the environment: it
    /// may hold an API key).
    pub command: Vec<String>,
    pub reported: bool,
    pub task_closed: bool,
    /// The agent's UI was ready at least once (it got past its start-up).
    pub ever_ready: bool,
    /// The user named the session: the agent's own title never replaces it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub renamed: bool,
    /// Hibernated: opening it resumes the agent.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hibernated: bool,
    /// The saved account it runs under ([`crate::accounts`]; none: System default).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    pub chat: Chat,
}

/// Lines of Cosmo's own log a session keeps in memory (worktree setup
/// output can run to thousands of lines; the `.log` file keeps them all).
const LOG_KEPT: usize = 2000;

/// Add a line to a session's log, dropping the oldest past [`LOG_KEPT`].
fn log_line(log: &Mutex<Vec<String>>, line: String) {
    if let Ok(mut l) = log.lock() {
        l.push(line);
        if l.len() > LOG_KEPT {
            let drop = l.len() - LOG_KEPT * 3 / 4;
            l.drain(..drop);
        }
    }
}

/// A run's folder: (folder, branch, a note for its log, whether the
/// worktree was made just now).
type Workdir = (PathBuf, Option<String>, Option<String>, bool);

struct Handle {
    info: RunInfo,
    spec: RunSpec,
    /// More arguments for this session's agent (an automation's extra
    /// agent arguments, [`Orchestrator::start_with_args`]).
    extra_args: Vec<String>,
    /// Log length and time when it last grew (stall detection).
    seen_lines: usize,
    /// Time spent working since the agent started (a crew's time limit
    /// counts only this), and since when it has been counted.
    worked: Duration,
    working_mark: Option<Instant>,
    last_activity: Instant,
    /// Cosmo's own lines (command, worktree setup, errors).
    log: Arc<Mutex<Vec<String>>>,
    /// The agent's terminal, once started.
    term: Arc<Mutex<Option<Arc<TermSession>>>>,
    exit: Arc<Mutex<Option<bool>>>,
    /// Set by `stop` so a run still in worktree setup never starts its agent.
    cancel: Arc<AtomicBool>,
    /// Blocked in `cosmo wait` / `cosmo ask --wait`.
    waiting_on_bus: bool,
    /// When that wait times out at the latest (the CLI says how long it
    /// waits): a wait killed by Esc or Ctrl+C never posts `working`.
    waiting_until: Option<Instant>,
    /// The task went to Review already.
    task_closed: bool,
    chat: Arc<Mutex<Chat>>,
    follower: Option<Follower>,
    source: (Option<PathBuf>, u64),
    /// Open Inbox questions of this run (item ids).
    open_asks: Vec<String>,
    perms: Vec<PendingPerm>,
    /// Hook events arrived: the agent's own permission requests come from them.
    hooks_active: bool,
    /// The turn as the agent's own hooks or records tell it: `true` from
    /// the prompt (UserPromptSubmit, a turn-start record) until the turn
    /// ends (Stop, StopFailure, task_complete). `None` until the agent said
    /// anything.
    in_turn: Option<bool>,
    /// Since when the screen has shown idle without a break.
    screen_idle_since: Option<Instant>,
    /// Ran when the last Cosmo quit: [`Orchestrator::resume_interrupted`]
    /// brings it back, as agent panes are restored.
    interrupted: bool,
    /// Stopped by the user in this process: not reopened by itself.
    user_stopped: bool,
    /// A saved record whose folder is outside the workspace and its git
    /// worktrees (the record came with the workspace folder): its agent is
    /// never started there.
    foreign_cwd: bool,
    idle_since: Option<Instant>,
    blocked_since: Option<Instant>,
    unblocked_since: Option<Instant>,
    /// The agent's own UI is up in this process and takes typed input.
    /// Until then messages wait in the chat's queue.
    ready: bool,
    ever_ready: bool,
    /// Claude got Cosmo's hook settings (its SessionStart marks it ready).
    hooked: bool,
    /// The agent starts with a message (a brief, a first message, a
    /// resume's text): its first turn begins as it starts. Without one it
    /// comes up idle at its prompt, as an agent no turn has started in
    /// (its status is set by the prompt's hook, not the launch).
    opens_turn: bool,
    /// Model / permission mode to type into the agent once its turn ends.
    live_model: Option<String>,
    live_access: Option<Permission>,
    /// Set while Cosmo types a model / mode change: nothing else is typed then.
    live_typing: Arc<AtomicBool>,
    /// The worktree of its first start, being made off the UI thread
    /// (`git branch`, `git worktree add` take a while); the run stays
    /// queued until it is there ([`Orchestrator::pump_queue`]).
    making_workdir: Option<std::sync::mpsc::Receiver<Workdir>>,
    /// That worktree, ready for [`Orchestrator::launch`].
    prepared: Option<Workdir>,
    /// The user asked for this run (the launcher, a menu): the worktree it
    /// needs is made even where Cosmo runs no git by itself
    /// ([`git::user_asked`]). Not for runs an automation or an agent starts.
    asked: bool,
    next: LaunchMode,
    /// Wait this long before starting the agent: automatic restores start
    /// one agent at a time ([`restore_delay`]).
    launch_delay: Duration,
    /// The user named the session ([`Orchestrator::rename`]).
    renamed: bool,
    /// Whether the user said not to continue after the current usage limit.
    limit_skipped: bool,
    command: Arc<Mutex<Vec<String>>>,
    /// The saved account the agent runs under (`None`: System default);
    /// chosen when a conversation starts, kept while it resumes.
    account: Option<String>,
    /// The user picked the account in the chat: a new conversation keeps
    /// it instead of taking the provider's active one.
    account_chosen: bool,
    /// A fork of an agent that cannot fork itself: the earlier conversation
    /// its first message points at ([`Orchestrator::fork`]).
    carry: Option<PathBuf>,
    /// The last prompt (chat seq) a file snapshot was taken for.
    checkpointed: Option<u64>,
    /// Persistence: what was last saved.
    saved: SaveKey,
    /// And the rest of that record ([`meta_print`]).
    saved_print: u64,
    last_save: Instant,
}

impl Handle {
    fn term(&self) -> Option<Arc<TermSession>> {
        self.term.lock().ok().and_then(|t| t.clone())
    }

    /// The terminal, if its process is still running.
    fn live_term(&self) -> Option<Arc<TermSession>> {
        self.term().filter(|t| t.try_wait().is_none())
    }

    fn chat_revision(&self) -> u64 {
        self.chat.lock().unwrap_or_else(PoisonError::into_inner).revision()
    }

    fn record(&self) -> RunRecord {
        // A reader that panicked mid-change leaves the lock poisoned: its
        // chat is still the session's history, never an empty one.
        RunRecord { chat: self.chat.lock().unwrap_or_else(PoisonError::into_inner).clone(), ..self.record_meta() }
    }

    /// The record without its chat.
    fn record_meta(&self) -> RunRecord {
        RunRecord {
            id: self.info.id.clone(),
            spec: self.spec.clone(),
            state: self.info.state,
            cwd: self.info.cwd.clone(),
            branch: self.info.branch.clone(),
            started: self.info.started,
            ended: self.info.ended,
            session: self.info.session.clone(),
            source: self.source.0.clone(),
            source_offset: self.source.1,
            command: self.command.lock().map(|c| c.clone()).unwrap_or_default(),
            reported: self.info.reported,
            task_closed: self.task_closed,
            ever_ready: self.ever_ready,
            renamed: self.renamed,
            hibernated: self.info.hibernated,
            account: self.account.clone(),
            chat: Chat::default(),
        }
    }

    fn new(info: RunInfo, spec: RunSpec, chat: Chat) -> Handle {
        Handle {
            info,
            spec,
            extra_args: Vec::new(),
            seen_lines: 0,
            worked: Duration::ZERO,
            working_mark: None,
            last_activity: Instant::now(),
            log: Arc::new(Mutex::new(Vec::new())),
            term: Arc::new(Mutex::new(None)),
            exit: Arc::new(Mutex::new(None)),
            cancel: Arc::new(AtomicBool::new(false)),
            waiting_on_bus: false,
            waiting_until: None,
            task_closed: false,
            chat: Arc::new(Mutex::new(chat)),
            follower: None,
            source: (None, 0),
            open_asks: Vec::new(),
            perms: Vec::new(),
            hooks_active: false,
            in_turn: None,
            screen_idle_since: None,
            interrupted: false,
            user_stopped: false,
            foreign_cwd: false,
            idle_since: None,
            blocked_since: None,
            unblocked_since: None,
            ready: false,
            ever_ready: false,
            hooked: false,
            opens_turn: true,
            live_model: None,
            live_access: None,
            live_typing: Arc::new(AtomicBool::new(false)),
            making_workdir: None,
            prepared: None,
            asked: false,
            next: LaunchMode::Fresh,
            launch_delay: Duration::ZERO,
            renamed: false,
            limit_skipped: false,
            command: Arc::new(Mutex::new(Vec::new())),
            account: None,
            account_chosen: false,
            carry: None,
            checkpointed: None,
            saved: SaveKey::default(),
            saved_print: 0,
            last_save: Instant::now(),
        }
    }

    /// What decides whether the record must be saved again.
    fn save_key(&self) -> SaveKey {
        (self.info.state, self.chat_revision(), self.info.session.clone(), self.source.clone())
    }

    /// The agent's UI came up: typed input reaches it from now on.
    fn mark_ready(&mut self) {
        self.ready = true;
        self.ever_ready = true;
        self.info.starting = false;
        self.info.screen_prompt = false;
    }

    /// Whether the agent's own conversation exists to resume. Claude
    /// writes its transcript only once it got past its start-up and took a
    /// message; `--resume` with an id it never saved fails.
    fn conversation_exists(&self) -> bool {
        let Some(session) = &self.info.session else { return false };
        if !valid_session_id(session) {
            return false;
        }
        if self.info.agent.spec().resume.is_none() {
            return false;
        }
        match self.info.chat_source {
            ChatSource::ClaudeTranscript => self
                .source
                .0
                .clone()
                .filter(|p| p.is_file())
                .or_else(|| Some(session::claude::transcript_path_in(&self.claude_home(), &self.info.cwd, session)))
                .is_some_and(|p| p.is_file()),
            _ => true,
        }
    }
}

/// (state, chat revision, session id, session file and offset).
type SaveKey = (RunState, u64, Option<String>, (Option<PathBuf>, u64));

/// A fingerprint of a record without its chat: what the save key does not
/// cover (the spec, the account, flags). Quitting writes only the records
/// whose key or fingerprint changed since they were saved.
fn meta_print(record: &mut RunRecord) -> u64 {
    use std::hash::{Hash, Hasher};
    let chat = std::mem::take(&mut record.chat);
    let mut h = std::hash::DefaultHasher::new();
    serde_json::to_vec(&*record).unwrap_or_default().hash(&mut h);
    record.chat = chat;
    h.finish()
}

/// Saved sessions loaded when a workspace opens (the ones written last).
pub const MAX_LOADED_SESSIONS: usize = 200;

/// How long `cosmo wait` / `cosmo ask --wait` block before returning "no
/// message yet": below each agent's shell-tool timeout (Claude's Bash tool
/// stops a command after 2 minutes; Codex's shell after about 10 s). Cosmo
/// also types messages into an agent that ended its turn, so an agent may
/// simply stop waiting.
pub fn wait_secs(kind: AgentKind) -> u64 {
    match kind {
        AgentKind::CLAUDE_CODE => 100,
        AgentKind::CODEX => 8,
        _ => 45,
    }
}

pub struct Orchestrator {
    ws: Workspace,
    config: AppConfig,
    runs: Vec<Handle>,
    outbox_offset: u64,
    /// Session files followed by some run (two runs never share one).
    claimed: Arc<Mutex<HashSet<PathBuf>>>,
    saver: Saver,
    shut_down: bool,
    /// Inbox revision last reconciled with open questions.
    inbox_seen: u64,
    /// Done-unseen sessions and the notices for toasts and sounds.
    attention: Attention,
    /// The session on screen (hibernation leaves it alone).
    on_screen: Option<String>,
}

/// Writes run records on one background thread (latest wins per file).
struct Saver {
    tx: std::sync::mpsc::Sender<SaveMsg>,
}

enum SaveMsg {
    /// A session's record, turned into JSON on the saver's thread: a long
    /// conversation takes tens of milliseconds to serialise, too long for
    /// the UI thread that ticks the orchestrator.
    Save(PathBuf, Box<RunRecord>),
    /// Answered once everything sent before it is written.
    Flush(std::sync::mpsc::Sender<()>),
}

impl Saver {
    fn start() -> Saver {
        let (tx, rx) = std::sync::mpsc::channel::<SaveMsg>();
        std::thread::spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut batch = std::collections::HashMap::new();
                let mut acks = Vec::new();
                let mut msg = Some(first);
                while let Some(m) = msg {
                    match m {
                        SaveMsg::Save(p, record) => {
                            batch.insert(p, record);
                        }
                        SaveMsg::Flush(ack) => acks.push(ack),
                    }
                    msg = rx.try_recv().ok();
                }
                // Only the newest record of each session is written.
                for (p, record) in batch {
                    let Ok(t) = serde_json::to_string(&record) else { continue };
                    if let Err(e) = crate::store::write_atomic(&p, t.as_bytes()) {
                        crate::store::log_warn(&format!("could not save {}: {e:#}", p.display()));
                    }
                }
                for ack in acks {
                    let _ = ack.send(());
                }
            }
        });
        Saver { tx }
    }

    fn save(&self, path: PathBuf, record: RunRecord) {
        let _ = self.tx.send(SaveMsg::Save(path, Box::new(record)));
    }

    /// Wait (briefly) until earlier saves are on disk.
    fn flush(&self) {
        let (tx, rx) = std::sync::mpsc::channel();
        if self.tx.send(SaveMsg::Flush(tx)).is_ok() {
            let _ = rx.recv_timeout(Duration::from_secs(3));
        }
    }
}

impl Drop for Orchestrator {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl Orchestrator {
    pub fn new(ws: Workspace, config: AppConfig) -> Self {
        let outbox_offset = bus::outbox_len(&ws.store);
        let mut o = Self {
            ws,
            config,
            runs: Vec::new(),
            outbox_offset,
            claimed: Arc::new(Mutex::new(HashSet::new())),
            saver: Saver::start(),
            shut_down: false,
            inbox_seen: 0,
            attention: Attention::default(),
            on_screen: None,
        };
        o.load_sessions();
        o
    }

    pub fn set_config(&mut self, config: AppConfig) {
        self.config = config;
    }

    pub fn workspace(&self) -> &Workspace {
        &self.ws
    }

    fn record_path(&self, id: &str) -> PathBuf {
        self.ws.store.runs_dir().join(format!("{id}.run.json"))
    }

    /// Sessions saved by an earlier Cosmo: they come back stopped (their
    /// processes ended with the app) and can be resumed.
    fn load_sessions(&mut self) {
        /// The session records in `files` (those that are records). They
        /// hold whole conversations (megabytes each): read on several
        /// threads, as the workspace opens on the UI thread.
        fn read_records(files: &[PathBuf]) -> Vec<RunRecord> {
            if files.is_empty() {
                return vec![];
            }
            let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8);
            let mut records: Vec<RunRecord> = std::thread::scope(|s| {
                let jobs: Vec<_> = files.chunks(files.len().div_ceil(threads).max(1)).map(|part| s.spawn(move || part.iter().map(|p| crate::store::read_json::<RunRecord>(p)).collect::<Vec<_>>())).collect();
                jobs.into_iter().flat_map(|j| j.join().unwrap_or_default()).collect()
            });
            records.retain(|r| !r.id.is_empty());
            records
        }
        let Ok(rd) = std::fs::read_dir(self.ws.store.runs_dir()) else { return };
        // Only the sessions kept are read (records hold whole conversations,
        // megabytes each): the ones written last, newest first...
        let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".run.json"))
            .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH), e.path()))
            .collect();
        files.sort_by_key(|f| std::cmp::Reverse(f.0));
        // ...and, however old, the ones running when Cosmo last quit: they
        // come back (`resume_known` in the app).
        let known = crate::config::live_runs::get(&self.ws.root);
        let (first, rest): (Vec<PathBuf>, Vec<PathBuf>) = files.into_iter().map(|(_, p)| p).partition(|p| known.iter().any(|id| p.file_name().is_some_and(|n| n.to_string_lossy() == format!("{id}.run.json"))));
        let mut records = read_records(&first);
        let mut rest = rest.as_slice();
        // A file that is not a record (cut short, foreign) leaves room for the next.
        while records.len() < MAX_LOADED_SESSIONS && !rest.is_empty() {
            let (now, later) = rest.split_at((MAX_LOADED_SESSIONS - records.len()).min(rest.len()));
            records.extend(read_records(now));
            rest = later;
        }
        records.sort_by_key(|r| std::cmp::Reverse(r.started));
        // The folders a saved session may run in: the workspace and its git
        // worktrees (listed only when a record points elsewhere).
        let mut places: Option<Vec<PathBuf>> = None;
        // The background core's sessions: listed once for the whole
        // workspace, and only when a saved session may still run there.
        let mut listed: Option<Vec<crate::ptyd::SessionInfo>> = None;
        for mut r in records {
            // As it is on disk, before the changes below.
            let print = meta_print(&mut r);
            let foreign = !git::inside(&r.cwd, &self.ws.root)
                && !places
                    .get_or_insert_with(|| worktrees::list(&self.ws.root).into_iter().filter(|w| !w.prunable).map(|w| w.path).collect())
                    .iter()
                    .any(|p| git::inside(&r.cwd, p));
            // The record comes from the workspace folder (a cloned repository
            // can ship one): an id that is not an agent's session id never
            // reaches the agent's arguments.
            r.session = r.session.filter(|s| valid_session_id(s));
            // Still running in the background core (the window closed, the
            // agent did not): shown again, warm (attached without waiting:
            // its screen comes in a moment later). Otherwise it ended with
            // the app (or the computer) and comes back by resuming.
            let kept = if r.state.is_live() && !foreign {
                listed.get_or_insert_with(crate::term::kept_sessions).iter().find(|s| s.key == r.id).and_then(crate::term::attach_kept_listed)
            } else {
                None
            };
            let interrupted = r.state.is_live() && kept.is_none();
            if interrupted {
                r.state = RunState::Stopped;
                r.ended.get_or_insert(now());
            }
            r.chat.reindex();
            r.chat.settle_all(PermissionState::Expired);
            if let (Some(src), Ok(mut c)) = (&r.source, self.claimed.lock()) {
                c.insert(src.clone());
            }
            let info = RunInfo {
                id: r.id.clone(),
                title: r.spec.title.clone(),
                role: r.spec.seat.role.clone(),
                agent: r.spec.seat.agent,
                model: r.spec.seat.model.clone(),
                effort: r.spec.seat.effort,
                permission: r.spec.seat.permission,
                state: r.state,
                task_id: r.spec.task_id.clone(),
                crew_id: r.spec.crew_id.clone(),
                parent: r.spec.parent.clone(),
                plain: r.spec.plain,
                cwd: r.cwd.clone(),
                branch: r.branch.clone(),
                started: r.started,
                ended: r.ended,
                last_line: String::new(),
                stalled: None,
                session: r.session.clone(),
                chat_source: ChatSource::of(r.spec.seat.agent),
                resumable: false,
                chat_revision: r.chat.revision(),
                waiting_for: vec![],
                starting: false,
                screen_prompt: false,
                unseen: false,
                hibernated: false,
                limit_reset: None,
                reported: true,
            };
            let mut h = Handle::new(info, r.spec.clone(), r.chat);
            h.source = (r.source, r.source_offset);
            h.task_closed = r.task_closed;
            h.ever_ready = r.ever_ready;
            h.renamed = r.renamed;
            h.info.hibernated = r.hibernated;
            h.account = r.account.clone();
            // Prompts of earlier processes got their snapshots then.
            h.checkpointed = h.chat.lock().ok().and_then(|c| c.entries().last().map(|e| e.seq));
            if let Ok(mut c) = h.command.lock() {
                *c = r.command;
            }
            h.info.resumable = h.conversation_exists();
            h.interrupted = interrupted;
            h.foreign_cwd = foreign;
            h.saved = h.save_key();
            h.saved_print = print;
            self.runs.push(h);
            if let Some(term) = kept {
                self.reattach(self.runs.len() - 1, term);
            }
        }
    }

    /// A session the background core kept running while no window was
    /// open: its terminal shows again and its records are followed from
    /// where they were read, as if the window had never closed.
    fn reattach(&mut self, ix: usize, term: Arc<TermSession>) {
        let hooks = self.ws.store.runs_dir().join(format!("{}.hooks.jsonl", self.runs[ix].info.id));
        let claimed = self.claimed.clone();
        let h = &mut self.runs[ix];
        term.set_agent(h.info.agent.id());
        if let Ok(mut slot) = h.term.lock() {
            *slot = Some(term.clone());
        }
        let home = crate::accounts::Provider::of(h.info.agent).filter(|_| h.account.is_some()).map(|p| crate::accounts::home_for(p, h.account.as_deref()));
        let ctx = session::ReaderContext {
            cwd: h.info.cwd.clone(),
            started: h.info.started,
            session: h.info.session.clone(),
            source: h.source.0.clone(),
            offset: h.source.1,
            hooks: Some(hooks),
            claimed,
            home,
        };
        h.follower = session::reader_with_settings(&self.config.provider(h.info.agent), ctx).map(|r| Follower::start(r, h.chat.clone()));
        h.mark_ready();
        h.opens_turn = false;
        h.hooked = h.info.agent == AgentKind::CLAUDE_CODE;
        h.info.resumable = h.conversation_exists();
        let exit = h.exit.clone();
        std::thread::spawn(move || wait_exit(&term, &exit));
    }

    pub fn runs(&self) -> Vec<RunInfo> {
        let mut v: Vec<RunInfo> = self
            .runs
            .iter()
            .map(|h| {
                let mut i = h.info.clone();
                i.chat_revision = h.chat_revision();
                i.unseen = self.attention.is_unseen(&i.id);
                i
            })
            .collect();
        v.sort_by_key(|r| std::cmp::Reverse(r.started));
        v
    }

    pub fn live_count(&self) -> usize {
        self.runs.iter().filter(|h| h.info.state.is_live()).count()
    }

    /// Cosmo's lines for a run followed by the agent's visible screen.
    pub fn log(&self, id: &str) -> Vec<String> {
        let Some(h) = self.runs.iter().find(|h| h.info.id == id) else { return vec![] };
        let mut lines = h.log.lock().map(|l| l.clone()).unwrap_or_default();
        match h.term() {
            Some(t) => lines.extend(t.lines()),
            // A session from an earlier Cosmo: what it saved (Cosmo's lines
            // and the agent's last screen).
            None if lines.is_empty() => {
                let saved = std::fs::read_to_string(self.ws.store.runs_dir().join(format!("{id}.log"))).unwrap_or_default();
                lines.extend(saved.lines().map(str::to_string));
            }
            None => {}
        }
        lines
    }

    fn handle(&self, id: &str) -> Option<&Handle> {
        self.runs.iter().find(|h| h.info.id == id)
    }

    fn ix(&self, id: &str) -> Option<usize> {
        self.runs.iter().position(|h| h.info.id == id)
    }

    fn term_of(&self, id: &str) -> Option<Arc<TermSession>> {
        self.handle(id).and_then(|h| h.term())
    }

    /// The agent's terminal, once it has started: the UI draws it and sends
    /// it the user's keys, mouse and pastes.
    pub fn terminal(&self, id: &str) -> Option<Arc<TermSession>> {
        self.term_of(id)
    }

    /// Whether the run has a terminal the user can type into.
    pub fn has_terminal(&self, id: &str) -> bool {
        self.term_of(id).is_some()
    }

    /// Keys or text typed by the user into a run's terminal.
    pub fn input(&mut self, id: &str, bytes: &[u8]) {
        if let Some(t) = self.term_of(id) {
            t.write(bytes);
        }
    }

    pub fn paste(&mut self, id: &str, text: &str) {
        if let Some(t) = self.term_of(id) {
            t.paste(text);
        }
    }

    /// Arrow keys use application mode (`ESC O A`) when the agent asked for it.
    pub fn app_cursor(&self, id: &str) -> bool {
        self.term_of(id).is_some_and(|t| t.app_cursor())
    }

    pub fn resize(&mut self, id: &str, cols: u16, rows: u16) {
        if let Some(t) = self.term_of(id) {
            t.resize(cols, rows);
        }
    }

    // ---- chat --------------------------------------------------------------

    /// A session's chat (clone it only when [`Orchestrator::chat_revision`] moved).
    pub fn chat(&self, id: &str) -> Option<ChatView> {
        let h = self.handle(id)?;
        let c = h.chat.lock().ok()?;
        Some(ChatView {
            revision: c.revision(),
            entries: c.entries().into(),
            source: h.info.chat_source,
            queued: c.queued().iter().map(|q| q.text.clone()).collect(),
            queued_ids: c.queued().iter().map(|q| q.id).collect(),
            queue_paused: c.queue_paused(),
            usage: c.usage().cloned(),
        })
    }

    pub fn chat_revision(&self, id: &str) -> u64 {
        self.handle(id).map(|h| h.chat_revision()).unwrap_or_default()
    }

    /// Send `text` to a session: typed into its terminal when its agent is
    /// ready, held in the chat's queue while it starts (never typed into a
    /// start-up screen such as a folder-trust dialog), or — when it has
    /// ended — the agent's own conversation is resumed with it (a new
    /// conversation in the same folder if there is none to resume). Line
    /// notes and code selections use this too (see [`session::note_message`]).
    pub fn send_to_session(&mut self, id: &str, text: &str) -> anyhow::Result<()> {
        let text = text.trim();
        if text.is_empty() {
            anyhow::bail!("empty message");
        }
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        // A carried fork's first message points at its earlier conversation.
        let carried = self.with_carry(ix, text);
        let h = &mut self.runs[ix];
        if h.info.state.is_live() {
            match h.live_term().filter(|_| h.ready && !h.live_typing.load(Ordering::Relaxed)) {
                Some(t) => {
                    if let Ok(mut c) = h.chat.lock() {
                        match &carried {
                            Some(typed) => c.message("you", text, typed),
                            None => c.user_message(text),
                        }
                    }
                    t.send_message(carried.as_deref().unwrap_or(text));
                    if h.info.state == RunState::Idle {
                        h.info.state = RunState::Working;
                        h.idle_since = None;
                    }
                }
                None => {
                    if let Ok(mut c) = h.chat.lock() {
                        c.queue(carried.as_deref().unwrap_or(text));
                    }
                }
            }
            self.ws.events.bump(Domain::Chat);
            return Ok(());
        }
        self.continue_session(ix, carried.as_deref().unwrap_or(text))
    }

    /// Send `text` to every member of a crew: the latest session of each
    /// seat (running ones get it typed; finished ones resume). Returns how
    /// many sessions got it.
    pub fn send_to_crew(&mut self, crew_id: &str, text: &str) -> anyhow::Result<usize> {
        let mut latest: Vec<(String, String, i64)> = Vec::new();
        for h in self.runs.iter().filter(|h| h.info.crew_id.as_deref() == Some(crew_id)) {
            let role = h.info.role.to_ascii_lowercase();
            match latest.iter_mut().find(|(r, _, _)| *r == role) {
                Some(slot) if slot.2 >= h.info.started => {}
                Some(slot) => *slot = (role, h.info.id.clone(), h.info.started),
                None => latest.push((role, h.info.id.clone(), h.info.started)),
            }
        }
        if latest.is_empty() {
            anyhow::bail!("no sessions in this crew yet");
        }
        for (_, id, _) in &latest {
            self.send_to_session(id, text)?;
        }
        Ok(latest.len())
    }

    /// The sessions a broadcast reaches: every running one (working, needs
    /// you, idle, still starting or queued; crew leaders and members alike),
    /// only one crew's when `crew` is given. Finished sessions are left out:
    /// a message would resume them.
    pub fn broadcast_targets(&self, crew: Option<&str>) -> Vec<String> {
        self.runs
            .iter()
            .filter(|h| h.info.state.is_live() && crew.is_none_or(|c| h.info.crew_id.as_deref() == Some(c)))
            .map(|h| h.info.id.clone())
            .collect()
    }

    /// Send `text` to every running session (of one crew), each through
    /// [`Orchestrator::send_to_session`]: typed into an agent that is ready,
    /// held until one still starting is. Each chat shows it as the user's
    /// message. Returns how many sessions got it.
    pub fn broadcast(&mut self, text: &str, crew: Option<&str>) -> anyhow::Result<usize> {
        if text.trim().is_empty() {
            anyhow::bail!("empty message");
        }
        let ids = self.broadcast_targets(crew);
        if ids.is_empty() {
            anyhow::bail!("no running sessions");
        }
        for id in &ids {
            self.send_to_session(id, text)?;
        }
        Ok(ids.len())
    }

    /// Every session with its chat, for [`crate::activity::collect`] (which
    /// may run on another thread).
    pub fn activity_sources(&self) -> Vec<crate::activity::Source> {
        self.runs
            .iter()
            .map(|h| {
                let mut info = h.info.clone();
                info.chat_revision = h.chat_revision();
                crate::activity::Source { info, chat: h.chat.clone() }
            })
            .collect()
    }

    /// A finished session gets a follow-up: resume its agent's conversation,
    /// or start the agent afresh when there is none to resume (it cannot
    /// resume, or it never got past its start-up). Messages still queued
    /// from a start that failed go first.
    fn continue_session(&mut self, ix: usize, text: &str) -> anyhow::Result<()> {
        if let Some(why) = self.cannot_relaunch(ix) {
            self.refuse(ix, &why);
            anyhow::bail!(why);
        }
        let h = &mut self.runs[ix];
        let resume = h.info.session.clone().filter(|_| h.conversation_exists());
        let note = match &resume {
            Some(_) => crate::i18n::t("chat.resumed"),
            None if !h.ever_ready => crate::i18n::tf("chat.started_again", &[("agent", h.info.agent.label())]),
            None => crate::i18n::t("chat.new_conversation"),
        };
        let mut parts = Vec::new();
        if let Ok(mut c) = h.chat.lock() {
            c.push(ChatItem::Status { text: note });
            for earlier in c.take_queued() {
                c.user_message(&earlier);
                parts.push(earlier);
            }
            c.user_message(text);
        }
        parts.push(text.to_string());
        let text = parts.join("\n\n");
        let mode = match resume {
            Some(session) => LaunchMode::Resume { session, text },
            None => LaunchMode::Restart { text },
        };
        self.relaunch(ix, mode);
        Ok(())
    }

    /// Why a session's agent cannot start again in its folder: the folder
    /// is gone, or it is outside the workspace and its git worktrees.
    fn cannot_relaunch(&self, ix: usize) -> Option<String> {
        let h = &self.runs[ix];
        let path = h.info.cwd.display().to_string();
        if !h.info.cwd.is_dir() {
            return Some(crate::i18n::tf("chat.folder_missing", &[("path", &path)]));
        }
        if h.foreign_cwd {
            return Some(crate::i18n::tf("chat.folder_outside", &[("path", &path)]));
        }
        None
    }

    /// A start refused: the reason in the session's chat and log.
    fn refuse(&mut self, ix: usize, why: &str) {
        let h = &self.runs[ix];
        if let Ok(mut c) = h.chat.lock() {
            c.push(ChatItem::Status { text: why.to_string() });
        }
        log_line(&h.log, format!("✕ {why}"));
        self.ws.events.bump(Domain::Chat);
    }

    /// Bring a finished session's agent back without a message, so its
    /// terminal is live again: the agent resumes its own conversation (no
    /// prompt, so no turn is spent). A plain session that cannot resume
    /// starts its agent afresh; a task that cannot resume stays as it is
    /// (starting it again would rerun its brief). Returns whether it was
    /// started.
    pub fn reopen(&mut self, id: &str) -> bool {
        let Some(ix) = self.ix(id) else { return false };
        if self.runs[ix].info.state.is_live() || self.runs[ix].info.state == RunState::Queued {
            return false;
        }
        if let Some(why) = self.cannot_relaunch(ix) {
            self.refuse(ix, &why);
            return false;
        }
        let h = &mut self.runs[ix];
        let mode = match h.info.session.clone().filter(|_| h.conversation_exists()) {
            Some(session) => LaunchMode::Resume { session, text: String::new() },
            None if h.spec.plain => LaunchMode::Restart { text: String::new() },
            None => return false,
        };
        h.user_stopped = false;
        h.interrupted = false;
        if let Ok(mut c) = h.chat.lock() {
            c.push(ChatItem::Status { text: crate::i18n::t("chat.reopened") });
        }
        self.relaunch(ix, mode);
        true
    }

    /// Whether opening this session should bring its agent back by itself:
    /// it ended but the user did not stop it here.
    pub fn wants_reopen(&self, id: &str) -> bool {
        self.handle(id).is_some_and(|h| !h.user_stopped && !h.info.state.is_live() && h.info.state != RunState::Queued)
    }

    /// Sessions that were running when the last Cosmo quit come back.
    /// Returns how many were started.
    /// Off with `resume_agents_on_restore = false`: they stay
    /// stopped. They start one at a time ([`RESTORE_STAGGER`]).
    pub fn resume_interrupted(&mut self) -> usize {
        if !self.config.resume_agents_on_restore {
            return 0;
        }
        let ids: Vec<String> = self.runs.iter().filter(|h| h.interrupted).map(|h| h.info.id.clone()).collect();
        let mut started = 0;
        for id in ids {
            let Some(ix) = self.ix(&id) else { continue };
            self.runs[ix].launch_delay = restore_delay();
            if self.reopen(&id) {
                started += 1;
            } else if let Some(ix) = self.ix(&id) {
                self.runs[ix].launch_delay = Duration::ZERO;
            }
        }
        started
    }

    /// Start a session's agent again in `mode` (state reset, queued).
    fn relaunch(&mut self, ix: usize, mode: LaunchMode) {
        let h = &mut self.runs[ix];
        h.next = mode;
        h.spec.cwd = Some(h.info.cwd.clone());
        h.info.state = RunState::Queued;
        h.info.ended = None;
        h.info.stalled = None;
        h.info.reported = false;
        h.worked = Duration::ZERO;
        h.working_mark = None;
        h.term = Arc::new(Mutex::new(None));
        h.exit = Arc::new(Mutex::new(None));
        h.cancel = Arc::new(AtomicBool::new(false));
        h.waiting_on_bus = false;
        h.waiting_until = None;
        h.open_asks.clear();
        h.perms.clear();
        h.hooks_active = false;
        h.in_turn = None;
        h.screen_idle_since = None;
        h.ready = false;
        h.live_model = None;
        h.live_access = None;
        self.pump_queue();
        self.ws.events.bump(Domain::Runs);
    }

    /// Allow once / Deny for an agent's permission request (a chat card or
    /// its Inbox item; both clear).
    pub fn answer_permission(&mut self, run_id: &str, request: &str, allow: bool) -> anyhow::Result<()> {
        let ix = self.ix(run_id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let Some(pos) = self.runs[ix].perms.iter().position(|p| p.request == request) else {
            anyhow::bail!("this request was already answered");
        };
        let p = self.runs[ix].perms.remove(pos);
        let h = &self.runs[ix];
        if p.held && !p.released {
            bus::write_decision(&self.ws.store, run_id, request, allow)?;
        } else if let Some(t) = h.live_term() {
            let keys: ApprovalKeys = session::approval_keys(h.info.agent);
            t.write(if allow { keys.allow } else { keys.deny });
        }
        if let Ok(mut c) = h.chat.lock() {
            c.set_permission(request, if allow { PermissionState::Allowed } else { PermissionState::Denied });
        }
        if let Some(item) = &p.item {
            let reply = if allow { "Allowed once" } else { "Denied" };
            let _ = inbox::update(&self.ws.store, item, |i| {
                i.state = InboxState::Answered;
                i.reply = Some(reply.into());
            });
        }
        self.ws.events.bump(Domain::Chat);
        self.ws.events.bump(Domain::Inbox);
        Ok(())
    }

    /// Start a task with the default agent or with a crew's leader.
    pub fn start_task(&mut self, task_id: &str) -> anyhow::Result<String> {
        let task = tasks::load(&self.ws.store)
            .into_iter()
            .find(|t| t.id == task_id)
            .ok_or_else(|| anyhow::anyhow!("task not found"))?;
        let crew = task.crew.as_ref().and_then(|cid| crew::load(&self.ws.store).into_iter().find(|c| &c.id == cid));
        let seat = match &crew {
            Some(c) => c.leader.clone(),
            None => task.agent.clone().unwrap_or_else(|| self.config.default_seat("agent")),
        };
        let mut prompt = task.detail.clone();
        if !task.requirements.is_empty() {
            prompt.push_str(&format!("\n\nImplements: {}", task.requirements.join(", ")));
        }
        tasks::set_status(&self.ws.store, &task.id, TaskStatus::Doing)?;
        Ok(self.start(RunSpec {
            title: task.title.clone(),
            prompt,
            seat,
            crew_id: crew.map(|c| c.id),
            task_id: Some(task.id.clone()),
            placement: task.placement,
            cwd: None,
            parent: None,
            is_leader: true,
            plain: false,
        }))
    }

    pub fn start(&mut self, spec: RunSpec) -> String {
        self.start_with(spec, |_| {})
    }

    /// [`Orchestrator::start`] with more arguments for the agent, after its
    /// own (an automation's extra agent arguments, checked by
    /// [`crate::automations::extra_args`]).
    pub fn start_with_args(&mut self, spec: RunSpec, extra_args: Vec<String>) -> String {
        self.start_with(spec, |h| h.extra_args = extra_args)
    }

    /// [`Orchestrator::start`], with the new session's handle prepared
    /// before its agent launches.
    fn start_with(&mut self, spec: RunSpec, prep: impl FnOnce(&mut Handle)) -> String {
        let id = new_id("r");
        let info = RunInfo {
            id: id.clone(),
            title: spec.title.clone(),
            role: spec.seat.role.clone(),
            agent: spec.seat.agent,
            model: spec.seat.model.clone(),
            effort: spec.seat.effort,
            permission: spec.seat.permission,
            state: RunState::Queued,
            task_id: spec.task_id.clone(),
            crew_id: spec.crew_id.clone(),
            parent: spec.parent.clone(),
            plain: spec.plain,
            cwd: self.ws.root.clone(),
            branch: None,
            started: now(),
            ended: None,
            last_line: String::new(),
            stalled: None,
            session: None,
            chat_source: ChatSource::of(spec.seat.agent),
            resumable: false,
            chat_revision: 0,
            waiting_for: vec![],
            starting: false,
            screen_prompt: false,
            unseen: false,
            hibernated: false,
            limit_reset: None,
            reported: false,
        };
        let mut chat = Chat::new();
        let shown = if spec.prompt.trim().is_empty() && !spec.plain { spec.title.clone() } else { spec.prompt.clone() };
        if !shown.trim().is_empty() {
            chat.push(ChatItem::UserMessage { text: shown.trim().to_string() });
        }
        let mut h = Handle::new(info, spec, chat);
        h.asked = git::asking();
        prep(&mut h);
        self.runs.push(h);
        self.pump_queue();
        self.ws.events.bump(Domain::Runs);
        id
    }

    pub fn stop(&mut self, id: &str) {
        if let Some(h) = self.runs.iter_mut().find(|h| h.info.id == id) {
            h.user_stopped = true;
            h.interrupted = false;
            h.cancel.store(true, Ordering::Relaxed);
            if let Some(t) = h.term() {
                t.kill();
            }
            h.info.starting = false;
            h.info.screen_prompt = false;
            if h.info.state.is_live() {
                h.info.state = RunState::Stopped;
                h.info.ended = Some(now());
                if let Ok(mut c) = h.chat.lock() {
                    c.settle_all(PermissionState::Expired);
                    c.push(ChatItem::Status { text: crate::i18n::t("chat.stopped") });
                }
            }
            if let Some(f) = &h.follower {
                f.finish();
            }
        }
        self.ws.events.bump(Domain::Runs);
    }

    /// Remove a session from the list for good, with its crew members (runs
    /// whose `parent` it is): stop the ones still running (process tree and
    /// terminal end), forget them and delete their files in `.cosmo/runs/`
    /// (record with the chat, log, brief, hook log, messages) and
    /// `.cosmo/bus/` (mailbox, permission answers). Worktrees,
    /// branches, tasks and the agent's own conversation files stay. Returns
    /// the ids removed (empty when `id` is unknown).
    pub fn remove(&mut self, id: &str) -> Vec<String> {
        let ids: Vec<String> = self.runs.iter().filter(|h| h.info.id == id || h.info.parent.as_deref() == Some(id)).map(|h| h.info.id.clone()).collect();
        if ids.is_empty() {
            return ids;
        }
        let was_live = self.runs.iter().any(|h| ids.contains(&h.info.id) && h.info.state.is_live());
        for x in &ids {
            self.stop(x);
        }
        let mut sources = Vec::new();
        // Their file snapshots go too (Rewind to here).
        let snapshots: Vec<(PathBuf, String)> = self.runs.iter().filter(|h| ids.contains(&h.info.id) && h.checkpointed.is_some()).map(|h| (h.info.cwd.clone(), h.info.id.clone())).collect();
        if !snapshots.is_empty() {
            std::thread::spawn(move || snapshots.iter().for_each(|(cwd, id)| crate::checkpoints::forget(cwd, id)));
        }
        self.runs.retain(|h| {
            let gone = ids.contains(&h.info.id);
            if gone && let Some(src) = &h.source.0 {
                sources.push(src.clone());
            }
            !gone
        });
        if let Ok(mut c) = self.claimed.lock() {
            for s in &sources {
                c.remove(s);
            }
        }
        for x in &ids {
            self.attention.forget(x);
        }
        // Its open questions and approvals have no one to answer any more.
        let closed = inbox::update_where(
            &self.ws.store,
            |i| i.state == InboxState::Open && i.run_id.as_ref().is_some_and(|r| ids.contains(r)),
            |i| i.state = InboxState::Archived,
        );
        if closed.is_ok_and(|n| n > 0) {
            self.ws.events.bump(Domain::Inbox);
        }
        // A save queued before this must not bring a record back.
        self.saver.flush();
        remove_run_files(&self.ws.store, &ids);
        if was_live {
            // The agent's watcher may still note its exit in the log.
            let (store, ids) = (self.ws.store.clone(), ids.clone());
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(2));
                remove_run_files(&store, &ids);
            });
        }
        self.ws.events.bump(Domain::Runs);
        ids
    }

    /// End every agent's process (and its tree) and save every session. Call
    /// when the app quits or the workspace closes; dropping does it too.
    /// Unlike [`Orchestrator::stop`], the sessions are not stopped: they are
    /// saved as they were, so the next Cosmo finds them live, marks them
    /// interrupted and brings them back with the agent's own session id
    /// ([`Orchestrator::resume_interrupted`]) after a restart.
    pub fn shutdown(&mut self) {
        self.close(false);
    }

    /// The window closes with the background core on: agents it runs keep
    /// running (the next start attaches to them again); the rest end as in
    /// [`Orchestrator::shutdown`]. Sessions are saved either way.
    pub fn detach(&mut self) {
        self.close(true);
    }

    fn close(&mut self, keep: bool) {
        if self.shut_down {
            return;
        }
        self.shut_down = true;
        for h in self.runs.iter().filter(|h| h.info.state.is_live()) {
            // A run still in worktree setup never starts its agent.
            h.cancel.store(true, Ordering::Relaxed);
            if let Some(t) = h.term()
                && !(keep && t.is_kept())
            {
                t.kill();
            }
        }
        // Their last reads, then how far they got: the offset saved with a
        // chat is where its reader stopped, so the next start does not read
        // (and show) the same records again.
        let live: Vec<usize> = (0..self.runs.len()).filter(|&ix| self.runs[ix].info.state.is_live()).collect();
        Follower::finish_and_wait(&live.iter().filter_map(|&ix| self.runs[ix].follower.as_ref()).collect::<Vec<_>>());
        for &ix in &live {
            if let Some(position) = self.runs[ix].follower.as_ref().and_then(Follower::position) {
                self.runs[ix].source = position;
            }
        }
        // Synchronously, after anything still queued: the saver thread may
        // not outlive the app. A record already saved as it is now is not
        // written again (each holds a whole conversation).
        self.saver.flush();
        for h in self.runs.iter().filter(|h| h.save_key() != h.saved || meta_print(&mut h.record_meta()) != h.saved_print) {
            if let Ok(text) = serde_json::to_string(&h.record()) {
                let _ = crate::store::write_atomic(&self.record_path(&h.info.id), text.as_bytes());
            }
        }
    }

    /// The user answered an inbox item; wake the waiting agent. A permission
    /// item takes "allow"/"approve"/"yes" or anything else as deny.
    pub fn answer(&mut self, item_id: &str, reply: &str) -> anyhow::Result<()> {
        let current = inbox::load(&self.ws.store).into_iter().find(|i| i.id == item_id);
        if let Some(item) = &current
            && let (Some(request), Some(run)) = (&item.permission, &item.run_id)
        {
            return self.answer_permission(run, request, is_allow(reply));
        }
        let item = inbox::update(&self.ws.store, item_id, |i| {
            i.state = InboxState::Answered;
            i.reply = Some(reply.to_string());
        })?;
        if let Some(item) = item
            && let Some(run) = item.run_id.as_deref()
        {
            let mut env = Envelope::new(Kind::Reply, "user", reply);
            env.reply_to = item.ref_id.clone();
            bus::deliver(&self.ws.store, run, &env)?;
            if let Some(h) = self.runs.iter_mut().find(|h| h.info.id == run) {
                h.open_asks.retain(|i| i != item_id);
                if let Ok(mut c) = h.chat.lock() {
                    let approval = item.kind == InboxKind::Approval;
                    let state = match (approval, is_allow(reply)) {
                        (false, _) => PermissionState::Answered,
                        (true, true) => PermissionState::Allowed,
                        (true, false) => PermissionState::Denied,
                    };
                    c.set_ask(item_id, state, Some(reply));
                    // A question's answer reads as the user's message; an
                    // approval's settled card says enough.
                    if !approval {
                        c.push(ChatItem::Message { from: "you".into(), text: reply.trim().to_string() });
                    }
                }
                if h.info.state == RunState::Waiting && h.open_asks.is_empty() && h.perms.is_empty() {
                    h.info.state = RunState::Working;
                }
            }
        }
        self.ws.events.bump(Domain::Inbox);
        Ok(())
    }

    /// Advance everything. Returns true when something visible changed.
    pub fn tick(&mut self) -> bool {
        let before = self.runs.iter().map(|h| (h.info.state, h.chat_revision(), h.info.last_line.len())).collect::<Vec<_>>();
        self.reconcile_inbox();
        let mut changed = self.drain_outbox();
        changed |= self.reap();
        changed |= self.enforce_time_limits();
        changed |= self.detect_stalls();
        changed |= self.pump_queue();
        changed |= self.follow_sessions();
        changed |= self.follow_terminals();
        self.deliver_typed();
        self.apply_live_changes();
        changed |= self.adopt_titles();
        changed |= self.hibernate_idle();
        changed |= self.continue_after_limits();
        changed |= self.coordinator_answers();
        self.checkpoint_prompts();
        self.persist(false);
        for h in &self.runs {
            self.attention.observe(&h.info.id, h.info.state);
        }
        let after = self.runs.iter().map(|h| (h.info.state, h.chat_revision(), h.info.last_line.len())).collect::<Vec<_>>();
        if before.len() != after.len() || before.iter().zip(&after).any(|(a, b)| a.0 != b.0 || a.2 != b.2) {
            self.ws.events.bump(Domain::Runs);
            changed = true;
        }
        if before.iter().zip(&after).any(|(a, b)| a.1 != b.1) {
            self.ws.events.bump(Domain::Chat);
            changed = true;
        }
        changed
    }

    /// The session on screen (`None`: none of this workspace's is) and
    /// whether the app's window has the focus; the one on screen in a
    /// focused window is seen ([`crate::attention`]). Returns whether a
    /// session stopped being unseen.
    pub fn set_viewing(&mut self, id: Option<&str>, focused: bool) -> bool {
        self.on_screen = id.map(str::to_string);
        // A hibernated session comes back when it is opened.
        if let Some(id) = id
            && self.handle(id).is_some_and(|h| h.info.hibernated && !h.info.state.is_live())
        {
            self.wake(id);
        }
        let changed = self.attention.set_viewing(id, focused);
        if changed {
            self.ws.events.bump(Domain::Runs);
        }
        changed
    }

    /// Sessions that started needing the user or finished a turn since
    /// the last call (for the app's toasts and sounds).
    pub fn take_notices(&mut self) -> Vec<Notice> {
        self.attention.take_notices()
    }

    // ---- the chat's composer: queue, steer, names, restart, hand off -------

    /// A message from the chat's composer (queued follow-ups): while
    /// the agent works on a turn or waits at a prompt it waits as a queued
    /// card and goes in when the turn ends ([`Orchestrator::deliver_typed`]);
    /// `steer` (Ctrl+Enter) types it into the running turn now. Otherwise it
    /// is [`Orchestrator::send_to_session`].
    pub fn send_from_chat(&mut self, id: &str, text: &str, steer: bool) -> anyhow::Result<()> {
        let text = text.trim();
        if text.is_empty() {
            anyhow::bail!("empty message");
        }
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let busy = matches!(self.runs[ix].info.state, RunState::Working | RunState::Waiting);
        if busy && !steer {
            if let Ok(mut c) = self.runs[ix].chat.lock() {
                c.queue(text);
            }
            self.ws.events.bump(Domain::Chat);
            return Ok(());
        }
        if steer && self.type_now(ix, text) {
            return Ok(());
        }
        self.send_to_session(id, text)
    }

    /// Type `text` into a ready agent now (as the user's message). False when
    /// it cannot take input.
    fn type_now(&mut self, ix: usize, text: &str) -> bool {
        let h = &mut self.runs[ix];
        if !h.info.state.is_live() || !h.ready || h.live_typing.load(Ordering::Relaxed) {
            return false;
        }
        let Some(t) = h.live_term() else { return false };
        if let Ok(mut c) = h.chat.lock() {
            c.user_message(text);
        }
        t.send_message(text);
        if h.info.state == RunState::Idle {
            h.info.state = RunState::Working;
            h.idle_since = None;
        }
        self.ws.events.bump(Domain::Chat);
        true
    }

    fn with_chat<T>(&mut self, id: &str, f: impl FnOnce(&mut Chat) -> T) -> Option<T> {
        let ix = self.ix(id)?;
        let out = self.runs[ix].chat.lock().ok().map(|mut c| f(&mut c));
        self.ws.events.bump(Domain::Chat);
        out
    }

    /// Change queued message `qid` (an empty text deletes it). A message
    /// no longer queued (sent while it was being edited) is left alone: false.
    pub fn edit_queued(&mut self, id: &str, qid: u64, text: &str) -> bool {
        self.with_chat(id, |c| c.edit_queued(qid, text)).unwrap_or(false)
    }

    /// Delete queued message `qid` (its id, [`ChatView::queued_ids`]). A
    /// message no longer queued (sent meanwhile) is left alone: false.
    pub fn remove_queued(&mut self, id: &str, qid: u64) -> bool {
        self.with_chat(id, |c| c.remove_queued(qid).is_some()).unwrap_or(false)
    }

    /// Move queued message `qid` `by` places (negative: up, toward the next
    /// to send). False when it is no longer queued or cannot move.
    pub fn move_queued(&mut self, id: &str, qid: u64, by: isize) -> bool {
        self.with_chat(id, |c| c.move_queued(qid, by)).unwrap_or(false)
    }

    /// Steer queued message `qid` into the running turn now (it leaves the
    /// queue); one the agent cannot take yet stays queued where it was. One
    /// no longer queued (sent meanwhile) is left alone.
    pub fn steer_queued(&mut self, id: &str, qid: u64) -> anyhow::Result<()> {
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let Some((at, q)) = self.runs[ix].chat.lock().ok().and_then(|mut c| c.remove_queued(qid)) else { return Ok(()) };
        if self.type_now(ix, &q.text) {
            return Ok(());
        }
        if self.runs[ix].info.state.is_live() {
            if let Ok(mut c) = self.runs[ix].chat.lock() {
                c.restore_queued(at, q);
            }
            self.ws.events.bump(Domain::Chat);
            anyhow::bail!(crate::i18n::t("chat.not_ready"));
        }
        self.send_to_session(id, &q.text)
    }

    /// Send all: the queue, in order, as one message; it goes in
    /// when the agent can take it (now, when it is idle or finished).
    pub fn send_all_queued(&mut self, id: &str) -> anyhow::Result<()> {
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        if let Ok(mut c) = self.runs[ix].chat.lock() {
            c.merge_queued();
        }
        self.resume_queue(id)
    }

    /// Resume a queue a failed turn paused: the next message goes in when
    /// the agent can take it (a finished session resumes with it).
    pub fn resume_queue(&mut self, id: &str) -> anyhow::Result<()> {
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        if let Ok(mut c) = self.runs[ix].chat.lock() {
            c.set_queue_paused(false);
        }
        self.ws.events.bump(Domain::Chat);
        if !self.runs[ix].info.state.is_live() && self.runs[ix].info.state != RunState::Queued {
            let next = self.runs[ix].chat.lock().ok().and_then(|mut c| c.take_queued_at(0));
            if let Some(text) = next {
                return self.continue_session(ix, &text);
            }
        }
        Ok(())
    }

    /// Name a session (rename): kept over the agent's own title.
    pub fn rename(&mut self, id: &str, title: &str) -> anyhow::Result<()> {
        let title = title.trim();
        if title.is_empty() {
            anyhow::bail!("empty name");
        }
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let h = &mut self.runs[ix];
        h.spec.title = title.to_string();
        h.info.title = title.to_string();
        h.renamed = true;
        h.saved = SaveKey::default();
        self.persist(false);
        self.ws.events.bump(Domain::Runs);
        Ok(())
    }

    /// Plain sessions take the name their agent gave the conversation
    /// (Claude's own title; the user's `/rename` there), unless the user
    /// named them here.
    fn adopt_titles(&mut self) -> bool {
        let mut changed = false;
        for h in self.runs.iter_mut().filter(|h| h.spec.plain && !h.renamed) {
            let title = h.chat.lock().ok().and_then(|c| c.agent_title().map(|(t, _)| t.to_string()));
            if let Some(t) = title.filter(|t| *t != h.info.title) {
                h.info.title = t.clone();
                h.spec.title = t;
                h.saved = SaveKey::default();
                changed = true;
            }
        }
        if changed {
            self.ws.events.bump(Domain::Runs);
        }
        changed
    }

    /// Restart chip: start a session's agent again in the same folder
    /// (its conversation resumes when it can; otherwise it starts afresh).
    pub fn restart(&mut self, id: &str) -> anyhow::Result<()> {
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        if self.runs[ix].info.state.is_live() || self.runs[ix].info.state == RunState::Queued {
            anyhow::bail!("the agent is running");
        }
        self.runs[ix].info.hibernated = false;
        if self.reopen(id) {
            return Ok(());
        }
        if let Some(why) = self.cannot_relaunch(ix) {
            anyhow::bail!(why);
        }
        let h = &mut self.runs[ix];
        h.user_stopped = false;
        h.interrupted = false;
        if let Ok(mut c) = h.chat.lock() {
            c.push(ChatItem::Status { text: crate::i18n::tf("chat.started_again", &[("agent", h.info.agent.label())]) });
        }
        self.relaunch(ix, LaunchMode::Restart { text: String::new() });
        Ok(())
    }

    /// Bring a hibernated session back (it was opened).
    fn wake(&mut self, id: &str) {
        let Some(ix) = self.ix(id) else { return };
        self.runs[ix].info.hibernated = false;
        self.runs[ix].saved = SaveKey::default();
        self.reopen(id);
    }

    /// Agent hibernation: a session whose agent finished its turn,
    /// is not on screen and stayed untouched for the configured minutes is
    /// stopped (resumable, not "stopped by the user"); opening it resumes it.
    fn hibernate_idle(&mut self) -> bool {
        let mins = self.config.hibernate_after_mins;
        if mins == 0 {
            return false;
        }
        let after = Duration::from_secs(mins as u64 * 60);
        let mut slept = Vec::new();
        for (ix, h) in self.runs.iter().enumerate() {
            let quiet = h.info.state == RunState::Idle
                && h.ready
                && !h.waiting_on_bus
                && h.perms.is_empty()
                && h.open_asks.is_empty()
                && h.idle_since.is_some_and(|t| t.elapsed() >= after)
                && self.on_screen.as_deref() != Some(h.info.id.as_str())
                && h.chat.lock().map(|c| c.queued().is_empty()).unwrap_or(false)
                && h.conversation_exists();
            // Helpers still at work need their lead.
            let busy_children = self.runs.iter().any(|c| c.info.parent.as_deref() == Some(h.info.id.as_str()) && c.info.state.is_live());
            if quiet && !busy_children {
                slept.push(ix);
            }
        }
        self.put_to_sleep(&slept);
        !slept.is_empty()
    }

    /// "Sleep" on a workspace: every running agent in `folder` (or
    /// below it) stops now, its conversation kept; opening a session
    /// resumes it. Returns how many were put to sleep.
    pub fn sleep_in(&mut self, folder: &std::path::Path) -> usize {
        let ix: Vec<usize> = self
            .runs
            .iter()
            .enumerate()
            .filter(|(_, h)| h.info.state.is_live() && git::inside(&h.info.cwd, folder))
            .map(|(i, _)| i)
            .collect();
        // One that cannot resume its conversation is stopped as by the user.
        let (resumable, other): (Vec<usize>, Vec<usize>) = ix.into_iter().partition(|&i| self.runs[i].conversation_exists());
        for i in other {
            let id = self.runs[i].info.id.clone();
            self.stop(&id);
        }
        self.put_to_sleep(&resumable);
        resumable.len()
    }

    /// Stop these sessions' agents as hibernated (resumable, reopened when
    /// shown).
    fn put_to_sleep(&mut self, slept: &[usize]) {
        for &ix in slept {
            let h = &mut self.runs[ix];
            h.info.hibernated = true;
            h.info.state = RunState::Stopped;
            h.info.ended = Some(now());
            h.info.starting = false;
            h.interrupted = false;
            h.saved = SaveKey::default();
            if let Some(t) = h.term() {
                t.kill();
            }
            if let Ok(mut c) = h.chat.lock() {
                c.push(ChatItem::Status { text: crate::i18n::t("chat.hibernated") });
            }
            if let Some(f) = &h.follower {
                f.finish();
            }
        }
        if !slept.is_empty() {
            self.ws.events.bump(Domain::Runs);
        }
    }

    /// Continue sessions whose usage limit has reset (auto-continue):
    /// the continuation goes in once the agent can take it; a reset more
    /// than a day old is left to the user.
    fn continue_after_limits(&mut self) -> bool {
        let now = now();
        let due: Vec<(usize, i64)> = self
            .runs
            .iter()
            .enumerate()
            .filter_map(|(ix, h)| h.info.limit_reset.filter(|at| now >= *at + 30 && !h.limit_skipped).map(|at| (ix, at)))
            .collect();
        let mut any = false;
        for (ix, at) in due {
            let state = self.runs[ix].info.state;
            if matches!(state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent | RunState::Queued) {
                // The user carried on already.
                self.runs[ix].info.limit_reset = None;
                continue;
            }
            self.runs[ix].info.limit_reset = None;
            if now - at > session::limits::MAX_OVERDUE_SECS {
                continue;
            }
            let id = self.runs[ix].info.id.clone();
            any |= self.send_to_session(&id, session::limits::CONTINUE_MESSAGE).is_ok();
        }
        any
    }

    /// "Don't continue" on a usage-limit notice.
    pub fn skip_continue(&mut self, id: &str) {
        if let Some(ix) = self.ix(id) {
            self.runs[ix].limit_skipped = true;
            self.runs[ix].info.limit_reset = None;
            self.ws.events.bump(Domain::Runs);
        }
    }

    /// The user's and the agent's turns of a session's chat, oldest first.
    pub fn turns(&self, id: &str) -> Vec<session::history::Turn> {
        let Some(h) = self.handle(id) else { return vec![] };
        let Ok(c) = h.chat.lock() else { return vec![] };
        let mut out: Vec<session::history::Turn> = Vec::new();
        for e in c.entries() {
            let (user, text) = match &e.item {
                ChatItem::UserMessage { text } => (true, text),
                ChatItem::Message { from, text } if from == "you" => (true, text),
                ChatItem::AgentText { text } => (false, text),
                _ => continue,
            };
            match out.last_mut() {
                Some(last) if !user && !last.user => {
                    last.text.push_str("\n\n");
                    last.text.push_str(text);
                }
                _ => out.push(session::history::Turn { user, text: text.clone() }),
            }
        }
        out
    }

    /// "Hand off to agent": a new session of `agent` in the same
    /// folder, seeded with a bounded prompt built from this conversation;
    /// the original stays as it is. Returns the new session's id.
    pub fn handoff(&mut self, id: &str, agent: AgentKind) -> anyhow::Result<String> {
        let h = self.handle(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let turns = self.turns(id);
        if turns.is_empty() {
            anyhow::bail!(crate::i18n::t("handoff.empty"));
        }
        let prompt = session::history::handoff_prompt(&h.info.cwd.display().to_string(), h.info.branch.as_deref(), &turns, 12_000);
        let mut seat = h.spec.seat.clone();
        if seat.agent != agent {
            seat.model = "default".into();
            seat.effort = Effort::Default;
        }
        seat.agent = agent;
        seat.role = "lead".into();
        let spec = RunSpec {
            title: crate::i18n::tf("handoff.title", &[("title", &h.info.title)]),
            prompt,
            seat,
            cwd: Some(h.info.cwd.clone()),
            is_leader: true,
            plain: true,
            ..RunSpec::default()
        };
        Ok(self.start(spec))
    }

    /// Start a session that resumes a conversation an agent keeps on disk
    /// (session history Resume): its chat is read from `source` from
    /// the start, then followed.
    pub fn start_resumed(&mut self, agent: AgentKind, session_id: &str, source: PathBuf, cwd: PathBuf, title: &str) -> anyhow::Result<String> {
        if !valid_session_id(session_id) {
            anyhow::bail!("not a session id: {session_id}");
        }
        if agent.spec().resume.is_none() {
            anyhow::bail!("{} cannot resume a conversation", agent.label());
        }
        let seat = crate::crew::Seat { agent, ..crate::crew::Seat::default() };
        let spec = RunSpec { title: title.to_string(), seat, cwd: Some(cwd), is_leader: true, plain: true, ..RunSpec::default() };
        let session = session_id.to_string();
        Ok(self.start_with(spec, move |h| {
            h.info.session = Some(session.clone());
            h.source = (Some(source), 0);
            h.next = LaunchMode::Resume { session, text: String::new() };
        }))
    }

    /// Save sessions that changed (at most once a second each; `all` = now).
    fn persist(&mut self, all: bool) {
        for ix in 0..self.runs.len() {
            let h = &self.runs[ix];
            let key = h.save_key();
            if key == h.saved || (!all && h.last_save.elapsed() < Duration::from_secs(1) && key.0 == h.saved.0) {
                continue;
            }
            let mut record = h.record();
            let print = meta_print(&mut record);
            self.saver.save(self.record_path(&h.info.id), record);
            let h = &mut self.runs[ix];
            h.saved = key;
            h.saved_print = print;
            h.last_save = Instant::now();
        }
    }

    /// Collect what the session followers found: session ids, permission
    /// requests, turn ends.
    fn follow_sessions(&mut self) -> bool {
        let mut changed = false;
        for ix in 0..self.runs.len() {
            let Some(f) = &self.runs[ix].follower else { continue };
            let (signals, position) = f.take();
            self.runs[ix].source = position;
            for s in signals {
                changed = true;
                self.on_signal(ix, s);
            }
        }
        changed
    }

    fn on_signal(&mut self, ix: usize, s: Signal) {
        let run_id = self.runs[ix].info.id.clone();
        // A hook event (Claude) or the agent's own session file (Codex,
        // Gemini) means its UI got past its start-up screens.
        if !matches!(s, Signal::SourcePath(_)) && !self.runs[ix].ready {
            self.runs[ix].mark_ready();
        }
        match s {
            Signal::Ready => {
                let h = &mut self.runs[ix];
                h.hooks_active |= h.info.chat_source == ChatSource::ClaudeTranscript;
            }
            Signal::SessionId(id) if !valid_session_id(&id) => {}
            Signal::SessionId(id) => {
                let h = &mut self.runs[ix];
                h.info.session = Some(id);
                h.info.resumable = h.conversation_exists();
            }
            Signal::SourcePath(p) => {
                if let Ok(mut c) = self.claimed.lock() {
                    c.insert(p.clone());
                }
                self.runs[ix].source.0 = Some(p);
            }
            Signal::PermissionAsked { request, tool, detail, held } => {
                self.runs[ix].hooks_active = true;
                self.ask_permission(ix, &request, &tool, &detail, held);
            }
            Signal::PermissionReleased { request } => {
                if let Some(p) = self.runs[ix].perms.iter_mut().find(|p| p.request == request) {
                    p.released = true;
                }
            }
            Signal::UsageLimit(limit) => {
                if self.after_limit(ix, &limit) {
                    return;
                }
                let h = &mut self.runs[ix];
                h.limit_skipped = false;
                h.info.limit_reset = limit.resets_at.filter(|_| self.config.auto_continue_after_limit);
                if let Ok(mut c) = h.chat.lock() {
                    let text = match limit.resets_at {
                        Some(at) => crate::i18n::tf("chat.limit_resets", &[("time", &session::limits::clock(at))]),
                        None => crate::i18n::t("chat.limit_reached"),
                    };
                    c.push(ChatItem::Status { text });
                }
            }
            Signal::ToolFinished(tool) => {
                self.runs[ix].hooks_active = true;
                // The tool ran: its open request was answered (in the terminal).
                if let Some(p) = self.runs[ix].perms.iter().find(|p| p.tool == tool).cloned() {
                    self.settle(ix, &p.request);
                }
            }
            Signal::TurnStarted | Signal::TurnEnded | Signal::TurnFailed(_) => {
                let h = &mut self.runs[ix];
                h.hooks_active |= h.info.chat_source == ChatSource::ClaudeTranscript;
                h.in_turn = turn_after(&s);
                if matches!(s, Signal::TurnStarted) {
                    // A new turn: the queue goes on after it (a failure holds it again).
                    if let Ok(mut c) = h.chat.lock() {
                        c.set_queue_paused(false);
                    }
                    h.info.limit_reset = None;
                }
                let ended = h.in_turn == Some(false);
                // A turn that ended is not inside `cosmo wait` any more.
                if ended {
                    h.waiting_on_bus = false;
                    h.waiting_until = None;
                }
                let open: Vec<String> = h.perms.iter().map(|p| p.request.clone()).collect();
                for r in open {
                    self.settle(ix, &r);
                }
                if let Ok(mut c) = self.runs[ix].chat.lock() {
                    if ended {
                        c.finish_running_tools();
                    }
                    if let Signal::TurnFailed(msg) = s {
                        c.push(ChatItem::Error { text: msg });
                        // Queued follow-ups wait instead of going into the same failure.
                        c.set_queue_paused(true);
                    }
                }
            }
        }
        let _ = run_id;
    }

    /// A new permission request: a chat card and an Inbox approval.
    fn ask_permission(&mut self, ix: usize, request: &str, tool: &str, detail: &str, held: bool) {
        if self.runs[ix].perms.iter().any(|p| p.request == request) {
            return;
        }
        let label = self.label(Some(&self.runs[ix].info.id.clone()), &self.runs[ix].info.role.clone());
        let h = &mut self.runs[ix];
        if let Ok(mut c) = h.chat.lock() {
            c.push(session::claude::permission_item(request, tool, detail));
        }
        let mut item = InboxItem::new(InboxKind::Approval, label, format!("{tool}: {}", detail.lines().next().unwrap_or_default()), detail);
        item.run_id = Some(h.info.id.clone());
        item.permission = Some(request.to_string());
        let item_id = item.id.clone();
        let _ = inbox::push(&self.ws.store, item);
        h.perms.push(PendingPerm { request: request.into(), tool: tool.into(), item: Some(item_id), held, released: false });
        h.info.state = RunState::Waiting;
        plugins::fire(&self.ws.store, &self.ws.root, Event::InboxNew, &[("run_id", &h.info.id)]);
        self.ws.events.bump(Domain::Inbox);
        // The coordinator may answer its worker's prompt too.
        if self.config.coordinators_approve
            && let Some(parent) = self.runs[ix].info.parent.clone()
            && self.runs.iter().any(|p| p.info.id == parent && p.info.state.is_live())
        {
            let h = &self.runs[ix];
            let worker = format!("{} ({})", h.info.role, h.info.agent.label());
            let id = crate::coordinator::prompt_id(&h.info.id, request);
            let mut env = bus::Envelope::new(bus::Kind::Send, h.info.role.clone(), crate::coordinator::message(&worker, tool, detail, &id));
            env.from_run = Some(h.info.id.clone());
            env.to = Some(parent.clone());
            let _ = bus::deliver(&self.ws.store, &parent, &env);
        }
    }

    /// Coordinators' answers to their workers' prompts (setting):
    /// taken while the prompt is still open; the first answer wins.
    fn coordinator_answers(&mut self) -> bool {
        if !self.config.coordinators_approve {
            return false;
        }
        let mut found = vec![];
        for h in &self.runs {
            for p in &h.perms {
                if let Some(d) = crate::coordinator::take(&self.ws.store, &h.info.id, &p.request) {
                    found.push((h.info.id.clone(), p.request.clone(), d));
                }
            }
        }
        let any = !found.is_empty();
        for (run, request, d) in found {
            if self.answer_permission(&run, &request, d.allow).is_ok() && !d.allow && !d.reason.trim().is_empty() {
                let mut env = bus::Envelope::new(bus::Kind::Send, d.by.clone(), format!("Your permission request was denied: {}", d.reason.trim()));
                env.to = Some(run.clone());
                let _ = bus::deliver(&self.ws.store, &run, &env);
            }
        }
        any
    }

    /// A request was answered somewhere else (the terminal): close the card
    /// and its Inbox item.
    fn settle(&mut self, ix: usize, request: &str) {
        let h = &mut self.runs[ix];
        let Some(pos) = h.perms.iter().position(|p| p.request == request) else { return };
        let p = h.perms.remove(pos);
        if let Ok(mut c) = h.chat.lock() {
            c.set_permission(request, PermissionState::Answered);
        }
        if let Some(item) = p.item {
            let _ = inbox::update(&self.ws.store, &item, |i| {
                if i.state == InboxState::Open {
                    i.state = InboxState::Answered;
                    i.reply = Some("Answered in the terminal".into());
                }
            });
            self.ws.events.bump(Domain::Inbox);
        }
    }

    /// The Inbox changed on disk: questions answered or archived elsewhere
    /// no longer hold their runs as "needs you".
    fn reconcile_inbox(&mut self) {
        let rev = self.ws.events.get(Domain::Inbox);
        if rev == self.inbox_seen {
            return;
        }
        self.inbox_seen = rev;
        if self.runs.iter().all(|h| h.open_asks.is_empty() && h.perms.is_empty()) {
            return;
        }
        let items = inbox::load(&self.ws.store);
        let open: HashSet<&str> = items.iter().filter(|i| i.state == InboxState::Open).map(|i| i.id.as_str()).collect();
        for h in self.runs.iter_mut() {
            // Their chat cards settle too, with the reply given there.
            let closed: Vec<&String> = h.open_asks.iter().filter(|i| !open.contains(i.as_str())).collect();
            if !closed.is_empty()
                && let Ok(mut c) = h.chat.lock()
            {
                for id in closed {
                    let item = items.iter().find(|i| &i.id == id);
                    let reply = item.and_then(|i| i.reply.as_deref());
                    let state = match (item.map(|i| i.kind), reply) {
                        (Some(InboxKind::Approval), Some(r)) if is_allow(r) => PermissionState::Allowed,
                        (Some(InboxKind::Approval), Some(_)) => PermissionState::Denied,
                        (_, Some(_)) => PermissionState::Answered,
                        // Archived or deleted without an answer.
                        (_, None) => PermissionState::Expired,
                    };
                    c.set_ask(id, state, reply);
                }
            }
            h.open_asks.retain(|i| open.contains(i.as_str()));
            for p in h.perms.iter_mut() {
                if p.item.as_ref().is_some_and(|i| !open.contains(i.as_str())) {
                    p.item = None;
                }
            }
        }
    }

    /// Status and last line from each live agent's terminal; terminal-only
    /// permission prompts become cards.
    fn follow_terminals(&mut self) -> bool {
        let mut changed = false;
        let live_children: Vec<(String, String)> = self
            .runs
            .iter()
            .filter(|h| holds_parent(h.info.state))
            .filter_map(|h| h.info.parent.clone().map(|p| (p, h.info.role.clone())))
            .collect();
        for ix in 0..self.runs.len() {
            if !self.runs[ix].info.state.is_live() {
                continue;
            }
            let term = self.runs[ix].term();
            {
                let h = &mut self.runs[ix];
                let last = match &term {
                    Some(t) => status_line(&t.lines()),
                    None => h.log.lock().ok().and_then(|l| l.iter().rev().find(|l| !l.trim().is_empty()).cloned()),
                };
                if let Some(last) = last
                    && last != h.info.last_line
                {
                    h.info.last_line = last;
                    changed = true;
                }
            }
            let Some(t) = term else { continue };
            if self.runs[ix].info.state == RunState::Queued {
                continue;
            }
            let (activity, shown) = t.reading();
            if !self.runs[ix].ready {
                changed |= self.follow_start(ix, activity, &t);
                if !self.runs[ix].ready {
                    continue;
                }
            }
            self.terminal_prompt(ix, activity, &t);
            let h = &mut self.runs[ix];
            let waiting_for: Vec<String> =
                live_children.iter().filter(|(p, _)| *p == h.info.id).map(|(_, r)| r.clone()).collect();
            // Only idle the screen shows (the prompt box, the title): the
            // fallback when nothing shows (unmatched screen) waits for quiet.
            let screen_idle = match activity {
                Activity::Idle if shown => Some(h.screen_idle_since.get_or_insert_with(Instant::now).elapsed()),
                _ => {
                    h.screen_idle_since = None;
                    None
                }
            };
            // How long it has looked idle: quiet, or showing idle for longer.
            let idle_for = if activity == Activity::Idle { t.quiet_for().max(screen_idle) } else { None };
            if h.waiting_on_bus && bus_wait_over(h.waiting_until, idle_for, Instant::now()) {
                h.waiting_on_bus = false;
                h.waiting_until = None;
            }
            let state = if !h.open_asks.is_empty() || !h.perms.is_empty() {
                RunState::Waiting
            } else if h.waiting_on_bus {
                RunState::WaitingOnAgent
            } else {
                match turn_activity(h.in_turn, activity, idle_for) {
                    Activity::Blocked => RunState::Waiting,
                    Activity::Working => RunState::Working,
                    // Turn over but its helpers still work: it waits on them.
                    Activity::Idle if !waiting_for.is_empty() => RunState::WaitingOnAgent,
                    Activity::Idle => RunState::Idle,
                }
            };
            // Claude reports its permission requests through hooks; a
            // blocked screen without one is a prompt only its terminal shows
            // (sign-in, a menu). Other agents get a card for it.
            let screen_prompt = state == RunState::Waiting && h.hooks_active && h.perms.is_empty() && h.open_asks.is_empty();
            if screen_prompt != h.info.screen_prompt {
                h.info.screen_prompt = screen_prompt;
                changed = true;
            }
            if state == RunState::Idle {
                h.idle_since.get_or_insert_with(Instant::now);
            } else {
                h.idle_since = None;
            }
            if h.info.waiting_for != waiting_for {
                h.info.waiting_for = waiting_for;
                changed = true;
            }
            if state != h.info.state {
                h.info.state = state;
                changed = true;
            }
        }
        changed
    }

    /// A run whose agent is not ready yet: is it now? Claude says so with
    /// its SessionStart hook ([`Signal::Ready`]); agents without a start
    /// signal are ready once their screen settles without a prompt (Claude
    /// too, if its hook never comes). Until then the run reads as needing
    /// the user while a start-up prompt (folder trust, sign-in, a menu) is on
    /// screen, else as working when it starts with a message (idle when
    /// it has none: [`start_state`]), and gets no permission cards: the chat shows
    /// the agent's own terminal instead. Returns whether anything changed.
    fn follow_start(&mut self, ix: usize, activity: Activity, t: &TermSession) -> bool {
        const QUIET: Duration = Duration::from_millis(1200);
        const SETTLE_AT_LATEST: Duration = Duration::from_secs(20);
        const HOOK_GRACE: Duration = Duration::from_secs(30);
        let asks = activity == Activity::Blocked || t.asks();
        let h = &mut self.runs[ix];
        // Codex keeps its first composer editable while it starts (a
        // message typed there is sent once it is up) and animates it, so
        // its screen never goes quiet: the composer on screen is enough.
        let composer = h.info.agent == AgentKind::CODEX && t.shows_composer();
        let settled = !asks && (composer || t.quiet_for().is_some_and(|q| q >= QUIET) || t.age() >= SETTLE_AT_LATEST);
        if settled && (!h.hooked || t.age() >= HOOK_GRACE) {
            h.mark_ready();
            return true;
        }
        let state = if !h.open_asks.is_empty() || !h.perms.is_empty() || asks {
            RunState::Waiting
        } else if h.waiting_on_bus {
            RunState::WaitingOnAgent
        } else {
            start_state(h.opens_turn)
        };
        h.idle_since = None;
        let changed = !h.info.starting || h.info.screen_prompt != asks || h.info.state != state;
        h.info.starting = true;
        h.info.screen_prompt = asks;
        h.info.state = state;
        changed
    }

    /// Agents without permission hooks show their prompts only on screen:
    /// after a moment on a blocked screen, a card with the screen text; when
    /// the screen moves on, the card closes.
    fn terminal_prompt(&mut self, ix: usize, activity: Activity, t: &TermSession) {
        let h = &mut self.runs[ix];
        if h.hooks_active || h.waiting_on_bus {
            return;
        }
        let blocked = activity == Activity::Blocked;
        if blocked {
            h.unblocked_since = None;
            let since = *h.blocked_since.get_or_insert_with(Instant::now);
            if h.perms.is_empty() && since.elapsed() >= Duration::from_millis(700) {
                let lines: Vec<String> = t.lines().into_iter().filter(|l| !l.trim().is_empty()).collect();
                let start = lines.len().saturating_sub(10);
                let detail = lines[start..].join("\n");
                let request = new_id("screen");
                let tool = format!("{} is waiting for you", h.info.agent.label());
                self.ask_permission(ix, &request, &tool, &detail, false);
            }
        } else {
            h.blocked_since = None;
            let screen_perms: Vec<String> = h.perms.iter().filter(|p| !p.held).map(|p| p.request.clone()).collect();
            if !screen_perms.is_empty() && h.unblocked_since.get_or_insert_with(Instant::now).elapsed() >= Duration::from_millis(1500) {
                h.unblocked_since = None;
                for r in screen_perms {
                    self.settle(ix, &r);
                }
            }
        }
    }

    /// Messages for agents that ended their turn (not inside `cosmo wait`)
    /// are typed in as a new prompt, so no agent has to poll.
    fn deliver_typed(&mut self) {
        for h in self.runs.iter_mut() {
            if !h.ready || h.info.state != RunState::Idle || h.waiting_on_bus || h.live_typing.load(Ordering::Relaxed) {
                continue;
            }
            if !h.idle_since.is_some_and(|t| t.elapsed() >= Duration::from_millis(1500)) {
                continue;
            }
            let Some(t) = h.live_term() else { continue };
            let mut parts: Vec<String> = Vec::new();
            if let Ok(mut c) = h.chat.lock()
                && !c.queue_paused()
            {
                for text in c.take_queued() {
                    c.user_message(&text);
                    parts.push(text);
                }
            }
            if bus::has_unread(&self.ws.store, &h.info.id) {
                for m in bus::take_mailbox(&self.ws.store, &h.info.id) {
                    let rendered = m.render();
                    if let Ok(mut c) = h.chat.lock() {
                        let from = if m.kind == Kind::Reply { "you".to_string() } else { m.from_role.clone() };
                        c.message(&from, &m.body, &rendered);
                    }
                    parts.push(rendered);
                }
            }
            if parts.is_empty() {
                continue;
            }
            t.send_message(&parts.join("\n\n"));
            h.info.state = RunState::Working;
            h.idle_since = None;
        }
    }

    /// Route every message agents have posted so far.
    fn drain_outbox(&mut self) -> bool {
        let (msgs, next) = bus::read_outbox(&self.ws.store, self.outbox_offset);
        self.outbox_offset = bus::compact_outbox(&self.ws.store, next);
        let any = !msgs.is_empty();
        for env in msgs {
            self.route(env);
        }
        any
    }

    // ---- model and access mid-run -----------------------------------------

    /// What a session can change while its agent runs, typed into the
    /// agent's own UI (Claude Code: `/model`, Shift+Tab modes). Anything
    /// else is saved for the session's next start or resume.
    pub fn can_change_live(&self, id: &str) -> LiveChange {
        let Some(h) = self.handle(id) else { return LiveChange::default() };
        if !h.info.state.is_live() || !h.ready || h.live_term().is_none() {
            return LiveChange::default();
        }
        let c = session::live_controls(h.info.agent);
        LiveChange { model: c.model_command.is_some(), access: c.mode_cycle.is_some() }
    }

    /// Change a session's model: typed into the running agent when it can
    /// switch in-session (as soon as its turn ends), and kept for every
    /// later resume either way.
    pub fn set_model(&mut self, id: &str, model: &str) -> anyhow::Result<Applied> {
        let model = model.trim();
        if model.is_empty() || model.contains(char::is_whitespace) {
            anyhow::bail!("not a model name");
        }
        let live = self.can_change_live(id).model;
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let h = &mut self.runs[ix];
        h.spec.seat.model = model.to_string();
        let applied = if live {
            h.live_model = Some(model.to_string());
            h.info.model = model.to_string();
            Applied::Live
        } else {
            if let Ok(mut c) = h.chat.lock() {
                c.push(ChatItem::Status { text: crate::i18n::tf("chat.model_next_resume", &[("model", model)]) });
            }
            Applied::NextResume
        };
        self.ws.events.bump(Domain::Runs);
        self.ws.events.bump(Domain::Chat);
        Ok(applied)
    }

    /// Change a session's permission mode: cycled in the running agent when
    /// its UI can (checked on its screen; a mode its cycle does not offer is
    /// left for the next resume), and kept for every later resume.
    pub fn set_access(&mut self, id: &str, access: Permission) -> anyhow::Result<Applied> {
        let live = self.can_change_live(id).access
            && self.handle(id).and_then(|h| session::live_controls(h.info.agent).mode_cycle).is_some_and(|c| c.knows(access));
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let h = &mut self.runs[ix];
        h.spec.seat.permission = access;
        let applied = if live {
            h.live_access = Some(access);
            // Shown at once, so a second Shift+Tab moves on from it.
            h.info.permission = access;
            Applied::Live
        } else {
            if let Ok(mut c) = h.chat.lock() {
                c.push(ChatItem::Status { text: crate::i18n::tf("chat.access_next_resume", &[("access", &access_name(access))]) });
            }
            Applied::NextResume
        };
        self.ws.events.bump(Domain::Runs);
        self.ws.events.bump(Domain::Chat);
        Ok(applied)
    }

    /// Type pending model / mode changes into agents: a model command at
    /// the prompt (it is a message), the mode key at the prompt or while
    /// the agent works, as the Claude keys offer Shift+Tab in both
    /// never over a dialog.
    fn apply_live_changes(&mut self) {
        for h in self.runs.iter_mut() {
            let (model_due, access_due) = live_changes_due(h.info.state, h.live_model.is_some(), h.live_access.is_some());
            if !(model_due || access_due) || h.waiting_on_bus || h.live_typing.load(Ordering::Relaxed) {
                continue;
            }
            let Some(t) = h.live_term() else { continue };
            let controls = session::live_controls(h.info.agent);
            let model = if model_due { h.live_model.take() } else { None };
            let model = model.and_then(|m| controls.model_command.map(|c| (m.clone(), c.replace("{model}", &m))));
            let access = if access_due { h.live_access.take() } else { None };
            let access = access.zip(controls.mode_cycle);
            let (chat, events, typing) = (h.chat.clone(), self.ws.events.clone(), h.live_typing.clone());
            typing.store(true, Ordering::Relaxed);
            if let Some((target, _)) = access {
                h.info.permission = target;
            }
            // Keys go in one after another, each after the agent reacted.
            std::thread::spawn(move || {
                let note = |text: String| {
                    if let Ok(mut c) = chat.lock() {
                        c.push(ChatItem::Status { text });
                    }
                    events.bump(Domain::Chat);
                };
                if let Some((name, command)) = model {
                    t.write(command.as_bytes());
                    std::thread::sleep(Duration::from_millis(150));
                    t.write(b"\r");
                    std::thread::sleep(Duration::from_millis(600));
                    note(crate::i18n::tf("chat.model_switched", &[("model", &name)]));
                }
                if let Some((target, cycle)) = access {
                    if cycle_mode(&t, cycle, target) {
                        note(crate::i18n::tf("chat.access_switched", &[("access", &access_name(target))]));
                    } else {
                        note(crate::i18n::tf("chat.access_not_switched", &[("access", &access_name(target))]));
                    }
                }
                typing.store(false, Ordering::Relaxed);
            });
        }
    }

    // ---- lifecycle -------------------------------------------------------

    fn crew(&self, id: Option<&str>) -> Option<Crew> {
        let id = id?;
        crew::load(&self.ws.store).into_iter().find(|c| c.id == id)
    }

    fn pump_queue(&mut self) -> bool {
        let mut started = false;
        let queued: Vec<usize> =
            self.runs.iter().enumerate().filter(|(_, h)| h.info.state == RunState::Queued).map(|(i, _)| i).collect();
        for ix in queued {
            if !self.may_start(ix) {
                continue;
            }
            if !self.workdir_ready(ix) {
                continue;
            }
            self.launch(ix);
            started = true;
        }
        started
    }

    /// Whether run `ix` has its folder: a worktree its first start needs
    /// is made on a thread of its own first (this returns false until it
    /// is there), so the UI thread never waits on git.
    fn workdir_ready(&mut self, ix: usize) -> bool {
        let h = &mut self.runs[ix];
        if h.prepared.is_some() {
            return true;
        }
        if let Some(rx) = &h.making_workdir {
            return match rx.try_recv() {
                Ok(w) => {
                    h.prepared = Some(w);
                    h.making_workdir = None;
                    true
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => false,
                // The thread died: `launch` makes it here.
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    h.making_workdir = None;
                    true
                }
            };
        }
        let mut spec = h.spec.clone();
        spec.seat = self.config.resolve(&spec.seat);
        let Some(job) = self.workdir_job(&spec) else { return true };
        let (tx, rx) = std::sync::mpsc::channel();
        let (events, asked) = (self.ws.events.clone(), self.runs[ix].asked);
        std::thread::spawn(move || {
            let _ = tx.send(git::asked_if(asked, job));
            // The next tick picks it up.
            events.bump(Domain::Runs);
        });
        let h = &mut self.runs[ix];
        h.making_workdir = Some(rx);
        h.info.starting = true;
        false
    }

    /// Whether queued run `ix` gets a slot now. A crew's leader always
    /// does; its members obey the crew's `max_parallel`, counted among
    /// members only (whether the leader works or waits for them). Helpers
    /// outside a crew (`cosmo send claude …` from a plain session or a
    /// task) obey the same limit, a crew's default, counted among the
    /// helpers under the same top session.
    fn may_start(&self, ix: usize) -> bool {
        let busy = |h: &Handle| matches!(h.info.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent);
        let run = &self.runs[ix];
        if let Some(c) = self.crew(run.info.crew_id.as_deref()) {
            if run.spec.is_leader {
                return true;
            }
            let members_live = self.runs.iter().filter(|h| h.info.crew_id == run.info.crew_id && !h.spec.is_leader && busy(h)).count();
            return members_live < c.limits.max_parallel.max(1) as usize;
        }
        if run.info.parent.is_none() {
            return true;
        }
        let root = self.root_of(ix);
        let helpers_live = (0..self.runs.len())
            .filter(|&i| i != ix && self.runs[i].info.parent.is_some() && busy(&self.runs[i]))
            .filter(|&i| self.root_of(i) == root)
            .count();
        helpers_live < crew::Limits::default().max_parallel.max(1) as usize
    }

    /// The id of the top session above run `ix` (following `parent`; the
    /// run itself when it has none).
    fn root_of(&self, ix: usize) -> String {
        let mut id = self.runs[ix].info.id.clone();
        let mut parent = self.runs[ix].info.parent.clone();
        // A cycle cannot come from `spawn_for`, but a hand-edited record could.
        for _ in 0..self.runs.len() {
            let Some(p) = parent else { break };
            parent = self.handle(&p).and_then(|h| h.info.parent.clone());
            id = p;
        }
        id
    }

    /// Folder (and branch) for a run. Worktrees go outside the repository
    /// (see [`crate::worktrees`]); an existing worktree of the branch is reused.
    fn workdir(&self, spec: &RunSpec) -> Workdir {
        if let Some(job) = self.workdir_job(spec) {
            return job();
        }
        if let Some(cwd) = &spec.cwd {
            return (cwd.clone(), git::head_branch(cwd), None, false);
        }
        if self.wants_worktree(spec) {
            return (self.ws.root.clone(), None, Some("Not a git repository; running in the main folder.".into()), false);
        }
        (self.ws.root.clone(), git::head_branch(&self.ws.root), None, false)
    }

    fn wants_worktree(&self, spec: &RunSpec) -> bool {
        let member_worktree = !spec.is_leader && self.crew(spec.crew_id.as_deref()).is_some_and(|c| c.workplace == Workplace::Worktree);
        spec.placement == Placement::Worktree || member_worktree
    }

    /// The slow part of [`Self::workdir`], to run on another thread:
    /// choosing the branch and making (or finding) its worktree. `None`
    /// when the run needs no worktree made.
    fn workdir_job(&self, spec: &RunSpec) -> Option<impl FnOnce() -> Workdir + Send + 'static> {
        if spec.cwd.is_some() || !self.wants_worktree(spec) || !self.ws.is_git() {
            return None;
        }
        let crew = self.crew(spec.crew_id.as_deref());
        let member_worktree = crew.as_ref().is_some_and(|c| c.workplace == Workplace::Worktree) && !spec.is_leader;
        let fixed = match (&crew, member_worktree) {
            (Some(c), true) => Some(format!("cosmo/{}/{}", slug(&c.name), slug(&spec.seat.role))),
            _ => None,
        };
        // The branch an earlier run of the same task used (if it still exists).
        let earlier = spec.task_id.as_ref().and_then(|task| {
            self.runs
                .iter()
                .filter(|h| h.spec.is_leader && h.spec.task_id.as_ref() == Some(task))
                .max_by_key(|h| h.info.started)
                .and_then(|h| h.info.branch.clone())
                .filter(|b| b.starts_with("cosmo/"))
        });
        let (root, base, title) = (self.ws.root.clone(), self.config.worktree_base(), spec.title.clone());
        Some(move || {
            let branch = fixed.unwrap_or_else(|| {
                let existing = git::branches(&root);
                earlier.filter(|b| existing.contains(b)).unwrap_or_else(|| worktrees::task_branch_name(&title, &existing))
            });
            if let Some(existing) = worktrees::find_branch(&root, &branch) {
                return (existing.path, Some(branch), None, false);
            }
            // A folder another branch's worktree (or something else) took
            // is skipped: git would reuse it for this branch.
            let path = worktrees::free_path_for(&base, &root, &branch);
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            match git::ensure_worktree(&root, &path, &branch) {
                Ok(fresh) => (path, Some(branch), None, fresh),
                Err(e) => (root.clone(), None, Some(format!("{e}; running in the main folder.")), false),
            }
        })
    }

    /// Cosmo's arguments and environment for an agent: Claude's per-run
    /// settings (hooks, `Bash(cosmo:*)` allowed, `.cosmo` readable) and
    /// session id; Codex's writable `.cosmo`; Gemini's allowed `cosmo`
    /// command. `fresh_session` = the id a new Claude session gets.
    fn agent_extras(&self, id: &str, agent: AgentKind, cwd: &std::path::Path, fresh_session: Option<&str>) -> (Vec<String>, Vec<(String, String)>) {
        let cosmo_dir = self.ws.store.root().to_path_buf();
        let outside = !cosmo_dir.starts_with(cwd);
        let hold = self.config.permission_hold_secs;
        let mut args = Vec::new();
        let env = vec![
            ("COSMO_PERMISSION_HOLD".to_string(), hold.to_string()),
            ("COSMO_WAIT_SECS".to_string(), wait_secs(agent).to_string()),
        ];
        match agent {
            AgentKind::CLAUDE_CODE => {
                let file = self.ws.store.runs_dir().join(format!("{id}.claude.json"));
                let settings = session::claude::settings(&cosmo_cli_path(), hold, std::slice::from_ref(&cosmo_dir));
                if crate::store::write_json(&file, &settings).is_ok() {
                    args.extend(["--settings".to_string(), file.display().to_string()]);
                }
                if let Some(s) = fresh_session {
                    args.extend(["--session-id".to_string(), s.to_string()]);
                }
            }
            AgentKind::CODEX if outside => args.extend(["--add-dir".to_string(), cosmo_dir.display().to_string()]),
            _ => {}
        }
        (args, env)
    }

    fn launch(&mut self, ix: usize) {
        let id = self.runs[ix].info.id.clone();
        let mode = std::mem::replace(&mut self.runs[ix].next, LaunchMode::Fresh);
        let mut spec = self.runs[ix].spec.clone();
        spec.seat = self.config.resolve(&spec.seat);
        // A model or effort in an automation's extra arguments replaces the
        // agent's default one, so the flag is not given twice.
        let extras = &self.runs[ix].extra_args;
        let extra_model = extras.iter().position(|a| matches!(a.as_str(), "--model" | "-m")).and_then(|i| extras.get(i + 1)).cloned();
        if extra_model.is_some() {
            spec.seat.model = "default".into();
        }
        if extras.iter().any(|a| matches!(a.as_str(), "--effort" | "--reasoning-effort" | "--thinking") || a.starts_with("model_reasoning_effort=")) {
            spec.seat.effort = Effort::Default;
        }
        self.runs[ix].info.model = extra_model.unwrap_or_else(|| spec.seat.model.clone());
        self.runs[ix].info.permission = spec.seat.permission;
        let (cwd, branch, note, fresh) = match self.runs[ix].prepared.take() {
            Some(w) => w,
            None => git::asked_if(self.runs[ix].asked, || self.workdir(&spec)),
        };
        let setup = fresh.then(|| git::worktree_config(&self.ws.store));
        let asked = self.runs[ix].asked;
        let root = self.ws.root.clone();
        let _ = std::fs::create_dir_all(self.ws.store.runs_dir());
        let agent = spec.seat.agent;
        // The full brief goes in a file; the agent gets one plain line, so
        // argv limits, quoting and typed newlines are never a problem.
        let brief = self.ws.store.runs_dir().join(format!("{id}.prompt.md"));
        let (prompt_line, resume, fresh_session) = match &mode {
            // A plain session: no brief; the typed text (if any) is the first message.
            LaunchMode::Fresh if spec.plain => {
                let line = if spec.prompt.trim().is_empty() { String::new() } else { self.message_line(&id, spec.prompt.trim(), agent) };
                (line, None, (agent == AgentKind::CLAUDE_CODE).then(session::new_uuid))
            }
            LaunchMode::Fresh => {
                let _ = std::fs::write(&brief, self.compose_prompt(&spec, &id, None));
                let session = (agent == AgentKind::CLAUDE_CODE).then(session::new_uuid);
                (format!("Read the Cosmo task brief at {} and follow it.", brief.display()), None, session)
            }
            LaunchMode::Resume { session, text } => (self.message_line(&id, text, agent), Some(session.clone()), None),
            // A plain session starting again (it never got going, or cannot
            // resume): the message is its first one, still without a brief.
            LaunchMode::Restart { text } if spec.plain => {
                (self.message_line(&id, text, agent), None, (agent == AgentKind::CLAUDE_CODE).then(session::new_uuid))
            }
            LaunchMode::Restart { text } => {
                let _ = std::fs::write(&brief, self.compose_prompt(&spec, &id, Some(text)));
                let session = (agent == AgentKind::CLAUDE_CODE).then(session::new_uuid);
                (format!("Read the Cosmo task brief at {} and follow it.", brief.display()), None, session)
            }
        };
        let (mut extra, extra_env) = self.agent_extras(&id, agent, &cwd, fresh_session.as_deref());
        extra.extend(self.runs[ix].extra_args.iter().cloned());
        // The saved account it runs under (isolated account homes).
        let (account_home, account_env) = self.launch_account(ix, !matches!(mode, LaunchMode::Resume { .. }));
        let trust = agent.spec().trust.filter(|_| self.config.trust_workspaces);
        let settings = self.config.provider(agent);
        let mut seat = spec.seat.clone();
        let mut env: Vec<(String, String)> = vec![
            ("COSMO_WORKSPACE".into(), self.ws.root.display().to_string()),
            ("COSMO_RUN_ID".into(), id.clone()),
            ("COSMO_ROLE".into(), spec.seat.role.clone()),
        ];
        env.extend(extra_env);
        env.extend(account_env);
        if let Some(p) = &spec.parent {
            env.push(("COSMO_PARENT".into(), p.clone()));
        }
        if let Some(path) = path_with_cosmo_cli() {
            env.push(("PATH".into(), path));
        }

        // Follow the agent's own session file from now on.
        {
            let h = &mut self.runs[ix];
            if let Some(f) = h.follower.take() {
                f.finish();
            }
            let session_id = fresh_session.clone().or(resume.clone()).or(h.info.session.clone());
            if fresh_session.is_some() {
                h.info.session = fresh_session.clone();
                h.source = (None, 0);
            }
            let ctx = session::ReaderContext {
                cwd: cwd.clone(),
                started: now(),
                session: session_id,
                source: if matches!(mode, LaunchMode::Resume { .. }) { h.source.0.clone() } else { None },
                offset: h.source.1,
                hooks: Some(self.ws.store.runs_dir().join(format!("{id}.hooks.jsonl"))),
                claimed: self.claimed.clone(),
                home: account_home,
            };
            if let Ok(mut c) = h.chat.lock()
                && !prompt_line.is_empty()
            {
                c.expect_echo(&prompt_line);
            }
            h.follower = session::reader_with_settings(&settings, ctx).map(|r| Follower::start(r, h.chat.clone()));
            h.info.resumable = h.conversation_exists();
            // Agents without a structured source have no start signal: they
            // take input as soon as their terminal is up.
            h.ready = ChatSource::of(agent) == ChatSource::Terminal;
            h.hooked = agent == AgentKind::CLAUDE_CODE && extra.iter().any(|a| a == "--settings");
            h.opens_turn = !prompt_line.is_empty();
            h.info.starting = !h.ready;
            h.info.screen_prompt = false;
        }

        let log_path = self.ws.store.runs_dir().join(format!("{id}.log"));
        let h = &mut self.runs[ix];
        h.info.cwd = cwd.clone();
        h.info.branch = branch;
        h.info.state = start_state(h.opens_turn);
        h.info.started = now();
        let log = h.log.clone();
        let push = move |line: String| {
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log_path) {
                let _ = writeln!(f, "{line}");
            }
            log_line(&log, line);
        };
        if let Some(n) = note {
            push(format!("⚠ {n}"));
        }

        let (term_slot, exit, cancel, command) = (h.term.clone(), h.exit.clone(), h.cancel.clone(), h.command.clone());
        // The background core keeps the agent running when the window
        // closes (`term::spawn_kept`, under the run's id).
        let (key, delay) = (id.clone(), std::mem::take(&mut h.launch_delay));
        let meta = serde_json::json!({ "kind": "agent", "workspace": root, "title": h.info.title, "agent": h.info.agent.id() });
        // MCP servers for this agent and workspace (`mcp::launch`): read
        // from the keychain in the thread below, so the UI never waits on it.
        let (mcp_dir, mcp_run, cosmo_mcp) = (self.ws.store.runs_dir(), id.clone(), self.config.cosmo_mcp_server);
        // Setup, spawn and wait off the UI thread: worktree setup (npm install…)
        // can take minutes, and resolving the executable scans PATH.
        std::thread::spawn(move || {
            let fail = |exit: &Arc<Mutex<Option<bool>>>| {
                if let Ok(mut x) = exit.lock() {
                    *x = Some(false);
                }
            };
            if let Some(cfg) = setup {
                if !cfg.setup.is_empty() || !cfg.include.is_empty() {
                    push("⚙ Preparing worktree (.cosmo/worktree.json)".into());
                }
                if !git::asked_if(asked, || git::prepare_worktree(&root, &cwd, &cfg, &push)) {
                    return fail(&exit);
                }
            }
            if cancel.load(Ordering::Relaxed) {
                return fail(&exit);
            }
            if let Some(s) = resume.as_deref().filter(|s| !valid_session_id(s)) {
                push(format!("✕ Not resuming: {s:?} is not a session id"));
                return fail(&exit);
            }
            if agent == AgentKind::OLLAMA && !extra.iter().any(|arg| matches!(arg.as_str(), "--model" | "-m")) {
                match crate::providers::models::local_default(&settings, &seat.model) {
                    Ok(model) => seat.model = model,
                    Err(e) => {
                        push(format!("✕ Ollama: {e:#}"));
                        return fail(&exit);
                    }
                }
            }
            // Project variables and secrets, resolved at spawn time
            // (`project_env`), here: a keychain read or a 1Password / AWS
            // lookup can take seconds. Cosmo's own variables win.
            let project = crate::project_env::resolve(&root);
            env.splice(0..0, project.into_iter().filter(|(k, _)| !k.starts_with("COSMO_")));
            let mcp = {
                let mut base = env.clone();
                base.extend(settings.env.iter().map(|(k, v)| (k.clone(), v.clone())));
                // The model where the agent takes it in its config (OpenCode 2),
                // so the servers are merged into the same config.
                let model_env = seat.agent.config_env(&settings, &seat.model, seat.effort, &base);
                base.extend(model_env);
                crate::mcp::launch::for_launch(seat.agent, seat.agent.opencode_v2(&settings), cosmo_mcp, &root, &mcp_dir, &mcp_run, &cosmo_cli_path(), &base)
            };
            for s in &mcp.skipped {
                push(format!("⚠ MCP: {s}"));
            }
            let extra: Vec<String> = extra.iter().cloned().chain(mcp.args).collect();
            // OpenCode's inline config already merges the one the agent's settings give.
            let mcp_keys: Vec<String> = mcp.env.iter().map(|(k, _)| k.clone()).collect();
            env.extend(mcp.env);
            let mut launch = seat.agent.launch_with(&settings, &seat.model, seat.effort, seat.permission, &prompt_line, &extra, resume.as_deref());
            // A batch file Cosmo cannot see through gets its arguments read
            // again by cmd.exe: a prompt line it would change (a `%` or `!`
            // in the workspace's path) is typed once the agent is up
            // instead, after the start.
            if !prompt_line.is_empty()
                && launch.typed.is_none()
                && !crate::process::batch_arg_safe(&prompt_line)
                && crate::process::resolve(&launch.program, &env).batch
            {
                launch = seat.agent.launch_with(&settings, &seat.model, seat.effort, seat.permission, "", &extra, resume.as_deref());
                launch.typed = Some(prompt_line.clone());
            }
            push(format!("$ {} {}", launch.program, launch.args.join(" ")));
            if let Ok(mut c) = command.lock() {
                *c = std::iter::once(launch.program.clone()).chain(launch.args.iter().cloned()).collect();
            }
            env.extend(launch.env.iter().filter(|(k, _)| !mcp_keys.contains(k)).cloned());
            // The agent's folder trusted in its own settings first, so no
            // first-launch trust menu waits for (and takes) a typed message.
            // Best effort within a short deadline; otherwise the agent asks
            // and the chat shows its terminal.
            if let Some(preset) = trust {
                let started = Instant::now();
                let outcome = crate::trust::grant_within(preset, &cwd, &crate::trust::TrustEnv::for_launch(&env), crate::trust::deadline(preset));
                if !matches!(outcome, Some(crate::trust::Outcome::Granted | crate::trust::Outcome::Unchanged | crate::trust::Outcome::MissingConfig | crate::trust::Outcome::NotTrusted)) {
                    crate::store::log_warn(&crate::trust::describe(preset, outcome, started));
                }
            }
            if !delay.is_zero() {
                std::thread::sleep(delay);
                if cancel.load(Ordering::Relaxed) {
                    return fail(&exit);
                }
            }
            let (cols, rows) = crate::term::start_size();
            // A workspace on a saved machine runs its agent there (`remote`).
            let (program, args) = crate::remote::agent_command(&cwd, &launch.program, &launch.args, &launch.env).unwrap_or_else(|| (launch.program.clone(), launch.args.clone()));
            let term = match crate::term::spawn_kept(&key, meta, &program, &args, &cwd, &env, cols, rows, &[]) {
                Ok(t) => t,
                Err(e) => {
                    push(format!("✕ Could not start {}: {e:#}", launch.program));
                    return fail(&exit);
                }
            };
            term.set_agent(seat.agent.id());
            if let Ok(mut slot) = term_slot.lock() {
                *slot = Some(term.clone());
            }
            if let Some(text) = launch.typed {
                type_when_ready(&term, &text, &cancel);
            }
            wait_exit(&term, &exit);
        });
        plugins::fire(&self.ws.store, &self.ws.root, Event::RunStarted, &[("run_id", &id), ("role", &spec.seat.role)]);
    }

    /// A follow-up as one prompt line: short single-line text as it is,
    /// anything else through a file. Also through a file whenever `agent`
    /// would get the text in a batch file's arguments ([`Self::text_fits_argv`]).
    fn message_line(&self, id: &str, text: &str, agent: AgentKind) -> String {
        if text.trim().is_empty() {
            return String::new();
        }
        if !text.contains('\n') && text.len() <= 1000 && self.text_fits_argv(agent) {
            return text.to_string();
        }
        let file = self.ws.store.runs_dir().join(format!("{id}.message-{}.md", now()));
        match std::fs::write(&file, text) {
            Ok(()) => format!("Read the message from the user at {} and follow it.", file.display()),
            Err(_) => text.replace('\n', " "),
        }
    }

    /// Whether the user's text may go in `agent`'s arguments. Not on Windows
    /// when its command is a batch file Cosmo cannot see through (a `.cmd`
    /// that is not a known npm shim, [`crate::process::resolve`]): cmd.exe
    /// reads its arguments again, so `&`, `|`, `%VAR%` in a message would run
    /// as commands. A prompt the agent gets typed never is in them.
    fn text_fits_argv(&self, agent: AgentKind) -> bool {
        if !cfg!(windows) || agent.spec().prompt == PromptMode::Type {
            return true;
        }
        let program = crate::providers::resolve_command(&self.config.provider(agent));
        !crate::process::resolve(&program, &[]).batch
    }

    /// The task of a finished top-level run goes to Review, once.
    fn close_task(&mut self, ix: usize) {
        let h = &mut self.runs[ix];
        if h.task_closed || h.info.parent.is_some() {
            return;
        }
        let (Some(task), run) = (h.info.task_id.clone(), h.info.id.clone()) else { return };
        h.task_closed = true;
        let _ = tasks::set_status(&self.ws.store, &task, TaskStatus::Review);
        plugins::fire(&self.ws.store, &self.ws.root, Event::TaskDone, &[("task_id", &task), ("run_id", &run)]);
    }

    /// Collect finished processes.
    fn reap(&mut self) -> bool {
        let mut finished = Vec::new();
        let mut lost = Vec::new();
        for (ix, h) in self.runs.iter_mut().enumerate() {
            let exit = h.exit.lock().ok().and_then(|x| *x);
            let Some(ok) = exit else { continue };
            if matches!(h.info.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent | RunState::Idle) {
                // The background core went away (crashed, was killed) and
                // took the agent with it: the agent did not fail. As for a
                // session running when Cosmo quit, it is interrupted:
                // stopped, its conversation resumable, nothing reported.
                if !ok && h.term().is_some_and(|t| t.lost()) {
                    h.info.state = RunState::Stopped;
                    h.interrupted = true;
                    lost.push(ix);
                } else {
                    h.info.state = if ok { RunState::Done } else { RunState::Failed };
                    finished.push(ix);
                }
                h.info.ended = Some(now());
            } else if h.info.ended.is_none() {
                h.info.ended = Some(now());
            }
            if let Some(f) = &h.follower {
                f.finish();
            }
        }
        // One wait for the last reads of every run that ended this tick (the
        // followers wake at once to read; this runs on the UI thread).
        Follower::finish_and_wait(&finished.iter().chain(&lost).filter_map(|&ix| self.runs[ix].follower.as_ref()).collect::<Vec<_>>());
        if !lost.is_empty() {
            self.follow_sessions();
        }
        for &ix in &lost {
            let h = &mut self.runs[ix];
            h.perms.clear();
            h.open_asks.clear();
            h.info.starting = false;
            h.info.screen_prompt = false;
            h.info.resumable = h.conversation_exists();
            if let Ok(mut c) = h.chat.lock() {
                c.settle_all(PermissionState::Expired);
                c.finish_running_tools();
                c.push(ChatItem::Status { text: crate::i18n::t("chat.core_lost") });
            }
        }
        if !finished.is_empty() {
            // A process may post `cosmo done` and exit between two ticks:
            // route its last messages before deciding whether to auto-report.
            self.drain_outbox();
        }
        if !finished.is_empty() {
            // Signals the agent sent just before it ended (its SessionStart).
            self.follow_sessions();
        }
        for &ix in &finished {
            let info = self.runs[ix].info.clone();
            let log = self.log(&info.id);
            let tail = {
                // Keep the agent's last screen next to Cosmo's lines on disk.
                let path = self.ws.store.runs_dir().join(format!("{}.log", info.id));
                if let (Some(t), Ok(mut f)) = (self.runs[ix].term(), OpenOptions::new().create(true).append(true).open(path)) {
                    let _ = writeln!(f, "{}", t.lines().join("\n"));
                }
                let start = log.len().saturating_sub(25);
                log[start..].join("\n")
            };
            let ok = info.state == RunState::Done;
            {
                let h = &mut self.runs[ix];
                h.perms.clear();
                h.open_asks.clear();
                h.info.starting = false;
                h.info.screen_prompt = false;
                if let Ok(mut c) = h.chat.lock() {
                    c.settle_all(PermissionState::Expired);
                    c.finish_running_tools();
                    // The agent's own `cosmo done` already closed the chat.
                    let reported = matches!(c.entries().last().map(|e| &e.item), Some(ChatItem::Done { .. }));
                    if ok && !reported {
                        c.push(ChatItem::Done { summary: String::new(), ok: true });
                    } else if !ok {
                        let said = exit_message(&log);
                        let text = if said.is_empty() {
                            "The agent exited with an error.".to_string()
                        } else {
                            format!("{} exited with an error:\n{said}", info.agent.label())
                        };
                        c.push(ChatItem::Error { text });
                    }
                }
            }
            // A message sent just as a working agent ended: continue with it.
            // One that never got past its start-up keeps its messages for the
            // next start (the user may have declined its start-up prompt).
            let pending = if self.runs[ix].ready { self.runs[ix].chat.lock().map(|mut c| c.take_queued()).unwrap_or_default() } else { vec![] };
            if !info.reported {
                let body = if ok { tail.clone() } else { format!("The run failed.\n\n{tail}") };
                self.report(&info, &body, ok);
            }
            if ok {
                self.close_task(ix);
            }
            let ev = if ok { Event::RunFinished } else { Event::RunFailed };
            plugins::fire(&self.ws.store, &self.ws.root, ev, &[("run_id", &info.id), ("role", &info.role)]);
            if !pending.is_empty() {
                let _ = self.continue_session(ix, &pending.join("\n\n"));
            }
        }
        if !finished.is_empty() || !lost.is_empty() {
            self.persist(true);
        }
        !finished.is_empty() || !lost.is_empty()
    }

    /// Mark runs that stopped making progress and tell the user once.
    fn detect_stalls(&mut self) -> bool {
        let mut newly = Vec::new();
        for h in self.runs.iter_mut() {
            if h.info.state != RunState::Working {
                // Waiting on the user or another agent is not a stall.
                h.last_activity = Instant::now();
                continue;
            }
            let found = if let Some(t) = h.term() {
                let lines = t.lines();
                let start = lines.len().saturating_sub(40);
                detect_stall(&lines[start..], t.quiet_for().unwrap_or_else(|| t.age()))
            } else {
                let Ok(log) = h.log.lock() else { continue };
                if log.len() != h.seen_lines {
                    h.seen_lines = log.len();
                    h.last_activity = Instant::now();
                }
                let start = log.len().saturating_sub(40);
                detect_stall(&log[start..], h.last_activity.elapsed())
            };
            if found != h.info.stalled {
                if let (Some(stall), None) = (found, h.info.stalled) {
                    newly.push((h.info.clone(), stall));
                }
                h.info.stalled = found;
            }
        }
        let any = !newly.is_empty();
        for (info, stall) in newly {
            let mut item = InboxItem::new(
                InboxKind::Error,
                self.label(Some(&info.id), &info.role),
                crate::i18n::tf("stall.title", &[("title", &info.title)]),
                crate::i18n::t(stall.key()),
            );
            item.run_id = Some(info.id.clone());
            let _ = inbox::push(&self.ws.store, item);
            self.ws.events.bump(Domain::Inbox);
        }
        any
    }

    /// A crew's runs end after the crew's time limit (`max_minutes`, 0 =
    /// none), counted over the time they work: waiting for the user or for
    /// other agents, or idling at the prompt, does not count. Other
    /// sessions have no limit: an interactive agent is not ended on a
    /// timer.
    fn enforce_time_limits(&mut self) -> bool {
        let now = Instant::now();
        for h in self.runs.iter_mut() {
            if h.info.state == RunState::Working {
                if let Some(mark) = h.working_mark {
                    h.worked += now.saturating_duration_since(mark);
                }
                h.working_mark = Some(now);
            } else {
                h.working_mark = None;
            }
        }
        if !self.runs.iter().any(|h| h.info.state == RunState::Working && h.info.crew_id.is_some()) {
            return false;
        }
        let crews = crew::load(&self.ws.store);
        let overdue: Vec<String> = self
            .runs
            .iter()
            .filter(|h| h.info.state == RunState::Working)
            .filter(|h| {
                let crew = h.info.crew_id.as_ref().and_then(|id| crews.iter().find(|c| &c.id == id));
                time_limit(crew).is_some_and(|limit| h.worked >= limit)
            })
            .map(|h| h.info.id.clone())
            .collect();
        for id in &overdue {
            if let Some(h) = self.runs.iter().find(|h| &h.info.id == id) {
                log_line(&h.log, "⏱ Time limit reached; stopping.".into());
            }
            self.stop(id);
        }
        !overdue.is_empty()
    }

    // ---- messaging -------------------------------------------------------

    fn label(&self, run: Option<&str>, fallback_role: &str) -> String {
        match run.and_then(|r| self.runs.iter().find(|h| h.info.id == r)) {
            Some(h) => format!("{} · {}", h.info.role, h.info.agent.label()),
            None => fallback_role.to_string(),
        }
    }

    fn report(&mut self, info: &RunInfo, body: &str, ok: bool) {
        let parent_live = info
            .parent
            .as_ref()
            .and_then(|p| self.runs.iter().find(|h| &h.info.id == p))
            .is_some_and(|h| h.info.state.is_live());
        if let (Some(parent), true) = (&info.parent, parent_live) {
            let mut env = Envelope::new(Kind::Done, info.role.clone(), body);
            env.from_run = Some(info.id.clone());
            let _ = bus::deliver(&self.ws.store, parent, &env);
        } else {
            let kind = if ok { InboxKind::Report } else { InboxKind::Error };
            let mut item = InboxItem::new(kind, self.label(Some(&info.id), &info.role), info.title.clone(), body);
            item.run_id = Some(info.id.clone());
            let _ = inbox::push(&self.ws.store, item);
            plugins::fire(&self.ws.store, &self.ws.root, Event::InboxNew, &[("run_id", &info.id)]);
            self.ws.events.bump(Domain::Inbox);
        }
        if let Some(h) = self.runs.iter_mut().find(|h| h.info.id == info.id) {
            h.info.reported = true;
        }
    }

    fn route(&mut self, env: Envelope) {
        let sender_ix = env.from_run.as_ref().and_then(|r| self.runs.iter().position(|h| &h.info.id == r));
        // An agent running `cosmo …` is past its start-up screens.
        if let Some(ix) = sender_ix
            && !self.runs[ix].ready
            && self.runs[ix].info.state.is_live()
        {
            self.runs[ix].mark_ready();
        }
        match env.kind {
            Kind::Ask => {
                let kind = if env.approval { InboxKind::Approval } else { InboxKind::Question };
                let title: String = env.body.lines().next().unwrap_or_default().chars().take(90).collect();
                let mut item = InboxItem::new(kind, self.label(env.from_run.as_deref(), &env.from_role), title, env.body.clone());
                item.run_id = env.from_run.clone();
                item.ref_id = Some(env.id.clone());
                let item_id = item.id.clone();
                let _ = inbox::push(&self.ws.store, item);
                if let Some(ix) = sender_ix {
                    let h = &mut self.runs[ix];
                    h.info.state = RunState::Waiting;
                    if let Ok(mut c) = h.chat.lock() {
                        c.push(session::ask_item(&item_id, &env.body, env.approval));
                    }
                    h.open_asks.push(item_id);
                }
                plugins::fire(&self.ws.store, &self.ws.root, Event::InboxNew, &[]);
                self.ws.events.bump(Domain::Inbox);
            }
            Kind::Status => {
                if let Some(ix) = sender_ix {
                    let h = &mut self.runs[ix];
                    if h.info.state.is_live() {
                        // `waiting [secs]` = blocked in `cosmo wait` / `ask
                        // --wait` (for at most `secs`): waiting on agents
                        // unless a question is open.
                        let wait = bus_wait(&env.body);
                        let waiting = wait.is_some();
                        h.waiting_on_bus = waiting;
                        h.waiting_until = wait.flatten().map(|d| Instant::now() + d + WAIT_GRACE);
                        h.info.state = if !h.open_asks.is_empty() || !h.perms.is_empty() {
                            RunState::Waiting
                        } else if waiting {
                            RunState::WaitingOnAgent
                        } else {
                            RunState::Working
                        };
                    }
                }
            }
            Kind::Done => {
                if let Some(ix) = sender_ix {
                    let info = self.runs[ix].info.clone();
                    self.report(&info, &env.body, true);
                    self.close_task(ix);
                    // Interactive agents stay open after reporting.
                    let h = &mut self.runs[ix];
                    if let Ok(mut c) = h.chat.lock() {
                        c.push(ChatItem::Done { summary: env.body.trim().to_string(), ok: true });
                    }
                    if matches!(h.info.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent) {
                        h.info.state = RunState::Idle;
                    }
                } else {
                    let item = InboxItem::new(InboxKind::Report, env.from_role.clone(), "Report", env.body.clone());
                    let _ = inbox::push(&self.ws.store, item);
                    self.ws.events.bump(Domain::Inbox);
                }
            }
            Kind::Send => {
                let to = env.to.clone().unwrap_or_else(|| "user".into());
                if to == "user" {
                    let title: String = env.body.lines().next().unwrap_or_default().chars().take(90).collect();
                    let mut item = InboxItem::new(InboxKind::Report, self.label(env.from_run.as_deref(), &env.from_role), title, env.body.clone());
                    item.run_id = env.from_run.clone();
                    let _ = inbox::push(&self.ws.store, item);
                    self.ws.events.bump(Domain::Inbox);
                } else if crate::groups::is_group(&to) {
                    // Group addresses (`@all`, `@idle`, `@claude`,
                    // `@worktree:<id>`): every live crew mate it names.
                    let crew = sender_ix.and_then(|ix| self.runs[ix].info.crew_id.clone());
                    let targets: Vec<String> = self
                        .runs
                        .iter()
                        .filter(|h| {
                            let i = &h.info;
                            let m = crate::groups::Member {
                                id: &i.id,
                                agent_id: i.agent.id(),
                                agent_label: i.agent.label(),
                                live: i.state.is_live(),
                                idle: i.state == RunState::Idle,
                                cwd: &i.cwd,
                                branch: i.branch.as_deref(),
                                crew: i.crew_id.as_deref(),
                            };
                            crate::groups::matches(&to, &m, env.from_run.as_deref(), crew.as_deref())
                        })
                        .map(|h| h.info.id.clone())
                        .collect();
                    if targets.is_empty() {
                        let mut item = InboxItem::new(InboxKind::Error, env.from_role.clone(), format!("Nobody matches {to}"), env.body.clone());
                        item.run_id = env.from_run.clone();
                        let _ = inbox::push(&self.ws.store, item);
                        self.ws.events.bump(Domain::Inbox);
                    }
                    for t in targets {
                        let _ = bus::deliver(&self.ws.store, &t, &env);
                    }
                } else if let Some(target) = self.resolve_live(&to, sender_ix) {
                    let _ = bus::deliver(&self.ws.store, &target, &env);
                } else {
                    // Nobody with that role is running: start one if the crew has the seat.
                    self.spawn_for(&to, &env, sender_ix);
                }
            }
            Kind::Spawn => {
                let to = env.to.clone().unwrap_or_default();
                self.spawn_for(&to, &env, sender_ix);
            }
            Kind::Reply => {}
        }
    }

    fn resolve_live(&self, to: &str, sender_ix: Option<usize>) -> Option<String> {
        if let Some(h) = self.runs.iter().find(|h| h.info.id == to && h.info.state.is_live()) {
            return Some(h.info.id.clone());
        }
        let crew = sender_ix.and_then(|ix| self.runs[ix].info.crew_id.clone());
        let to = to.to_ascii_lowercase();
        self.runs
            .iter()
            .filter(|h| h.info.state.is_live() && h.info.role.to_ascii_lowercase() == to)
            .find(|h| crew.is_none() || h.info.crew_id == crew)
            .map(|h| h.info.id.clone())
    }

    fn spawn_for(&mut self, to: &str, env: &Envelope, sender_ix: Option<usize>) {
        let sender = sender_ix.map(|ix| (self.runs[ix].info.clone(), self.runs[ix].spec.clone()));
        let crew = sender.as_ref().and_then(|(i, _)| self.crew(i.crew_id.as_deref()));
        let leader_perm = sender.as_ref().map(|(_, s)| s.seat.permission).unwrap_or_default();
        let seat = crew.as_ref().and_then(|c| c.seat(to).map(|s| c.effective(s))).or_else(|| {
            // An agent id or name ("claude", "qwen-code", "Kimi Code")
            // starts a helper of that agent.
            let kind = agent_by_name(to)?;
            Some(Seat { role: to.to_string(), agent: kind, permission: leader_perm, ..Seat::default() })
        });
        let Some(mut seat) = seat else {
            let mut item = InboxItem::new(InboxKind::Error, env.from_role.clone(), format!("Unknown recipient: {to}"), env.body.clone());
            item.run_id = env.from_run.clone();
            let _ = inbox::push(&self.ws.store, item);
            self.ws.events.bump(Domain::Inbox);
            return;
        };
        seat.permission = seat.permission.clamp_to(leader_perm.max_rank_for_unknown());
        let shared = crew.as_ref().is_none_or(|c| c.workplace == Workplace::Shared);
        let title: String = env.body.lines().next().unwrap_or_default().chars().take(80).collect();
        if let Some(ix) = sender_ix
            && let Ok(mut c) = self.runs[ix].chat.lock()
        {
            c.push(ChatItem::Status { text: crate::i18n::tf("chat.started_member", &[("to", to), ("title", &title)]) });
        }
        self.start(RunSpec {
            title,
            prompt: format!("{}\n\nWhen finished, report with `cosmo done \"<summary>\"`.", env.body),
            seat,
            crew_id: sender.as_ref().and_then(|(i, _)| i.crew_id.clone()),
            task_id: sender.as_ref().and_then(|(i, _)| i.task_id.clone()),
            placement: Placement::Main,
            cwd: if shared { sender.as_ref().map(|(i, _)| i.cwd.clone()) } else { None },
            parent: env.from_run.clone(),
            is_leader: false,
            plain: false,
        });
    }

    fn compose_prompt(&self, spec: &RunSpec, id: &str, follow_up: Option<&str>) -> String {
        let store = &self.ws.store;
        let mut p = String::new();
        p.push_str(&format!(
            "# Cosmo run {id}\n\nYou are the `{}` agent ({}) in the workspace `{}`.\n",
            spec.seat.role,
            spec.seat.agent.label(),
            self.ws.name()
        ));
        if let Some(c) = self.crew(spec.crew_id.as_deref()) {
            p.push_str(&format!("You belong to the crew \"{}\".\n", c.name));
            if spec.is_leader && !c.members.is_empty() {
                p.push_str("\nYou lead it. Members you can delegate to:\n");
                for m in &c.members {
                    p.push_str(&format!("- `{}` — {} {}\n", m.role, m.agent.label(), if m.model == "default" { "" } else { &m.model }));
                }
                p.push_str("\nSplit the task, start members with `cosmo spawn <role> \"<task>\"`, wait for their reports with `cosmo wait` (or end your turn: their reports are delivered to you as a new message), integrate, then report with `cosmo done`.\n");
            }
        }
        if !spec.seat.instructions.trim().is_empty() {
            p.push_str(&format!("\n## Standing instructions\n{}\n", spec.seat.instructions.trim()));
        }
        p.push_str(&format!("\n## Shared memory\n{}\n", memory::prompt_preamble(store)));
        // Only the rules of the projects this task touches.
        if let Some(rules) = manifest::prompt_section(store, &format!("{}\n{}", spec.title, spec.prompt)) {
            p.push_str(&format!("\n{rules}\n"));
        }
        // A UI task gets the designed screens as its specification.
        if let Some(screens) = crate::screens::agent_brief(store, &format!("{}\n{}\n{}", spec.title, spec.prompt, follow_up.unwrap_or_default())) {
            p.push_str(&format!("\n{screens}"));
        }
        let skills = plugins::active_skills(store);
        if !skills.is_empty() {
            p.push_str("\n## Skills\nOpen and follow a skill when it fits your job:\n");
            for s in &skills {
                p.push_str(&format!("- `{}` — {} (`{}`)\n", s.name, s.description, s.path_hint()));
            }
        }
        p.push_str(
            "\n## Talking to the user and other agents\nUse the `cosmo` command: `cosmo ask --wait \"question\"`, \
`cosmo send <role> \"message\"`, `cosmo spawn <role> \"task\"`, `cosmo wait`, `cosmo done \"summary\"`. \
`cosmo wait` and `cosmo ask --wait` return after a short while with \"no message yet\": call them again, or end your \
turn — Cosmo delivers new messages and answers to you as a new prompt. \
Never guess a decision that belongs to the user. Always finish with `cosmo done`.\n",
        );
        p.push_str(&format!("\n## Task: {}\n\n{}\n", spec.title, spec.prompt));
        if let Some(text) = follow_up {
            p.push_str(&format!(
                "\n## Follow-up from the user\nYou worked on this task before in this folder (see the files and git history). Now:\n\n{}\n",
                text.trim()
            ));
        }
        p
    }
}

/// Inbox replies that mean "allow".
fn is_allow(reply: &str) -> bool {
    let r = reply.trim().to_ascii_lowercase();
    ["allow", "approve", "yes", "y", "ok", "go ahead"].iter().any(|w| r.starts_with(w))
}

trait PermExt {
    fn max_rank_for_unknown(self) -> Self;
}
impl PermExt for Permission {
    /// Helpers started without a crew get at most the sender's permission;
    /// a top-level sender with `Inherit` counts as the agent's own setting.
    fn max_rank_for_unknown(self) -> Self {
        match self {
            Permission::Inherit => Permission::Cli,
            p => p,
        }
    }
}

/// Type the first prompt once the agent's UI has settled (output went quiet
/// after it started), or after 20 s at the latest; never while a prompt or
/// menu is on its screen (a folder-trust dialog would take the Enter).
/// Wait for the agent's process to end and note how; its last words reach
/// the screen first (they explain a failure). A background core's session
/// then leaves the core.
fn wait_exit(term: &TermSession, exit: &Mutex<Option<bool>>) {
    loop {
        if let Some(ok) = term.try_wait() {
            let ended = Instant::now();
            while ended.elapsed() < Duration::from_secs(1) && !term.quiet_for().is_none_or(|q| q >= Duration::from_millis(200)) {
                std::thread::sleep(Duration::from_millis(50));
            }
            if let Ok(mut x) = exit.lock() {
                *x = Some(ok);
            }
            term.forget();
            return;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Automatic restores start one agent at a time, this far apart (the
/// first at once), so a dozen agents don't all start in one instant.
pub const RESTORE_STAGGER: Duration = Duration::from_millis(100);

/// How long the next automatically restored agent waits: one slot after
/// the last (across workspaces), never in the past.
fn restore_delay() -> Duration {
    static NEXT: Mutex<Option<Instant>> = Mutex::new(None);
    let now = Instant::now();
    let Ok(mut next) = NEXT.lock() else { return Duration::ZERO };
    let slot = next.filter(|t| *t > now).unwrap_or(now);
    *next = Some(slot + RESTORE_STAGGER);
    slot - now
}

fn type_when_ready(term: &TermSession, text: &str, cancel: &AtomicBool) {
    let deadline = Duration::from_secs(20);
    loop {
        if cancel.load(Ordering::Relaxed) || term.try_wait().is_some() {
            return;
        }
        let asks = term.asks();
        if !asks && (term.age() >= deadline || term.quiet_for().is_some_and(|q| q >= Duration::from_millis(1200))) {
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    term.write(text.as_bytes());
    std::thread::sleep(Duration::from_millis(150));
    term.write(b"\r");
}

/// A screen idle this long inside a turn means the turn is over.
const IDLE_AFTER: Duration = Duration::from_secs(5);

/// The agent's activity with its own turn signals (Claude's hooks, the
/// turn records of Codex, Antigravity, Copilot…) over the screen reading:
/// a dialog on screen still means it waits for you; after the
/// turn ended it is idle whatever the screen shows (a footer or a reply can
/// look like work); inside a turn it works, unless its screen has looked
/// idle for a while (`idle_for`: no output, or an idle reading such as the
/// prompt box, the longer of the two). That covers turns that end without
/// an end signal: interrupted with Esc (no Stop), an agent whose records
/// only mark the turn's start, a redraw that keeps the output going.
pub fn turn_activity(in_turn: Option<bool>, screen: Activity, idle_for: Option<Duration>) -> Activity {
    match (in_turn, screen) {
        (_, Activity::Blocked) | (None, _) => screen,
        (Some(false), _) => Activity::Idle,
        (Some(true), Activity::Idle) if idle_for.is_some_and(|q| q >= IDLE_AFTER) => Activity::Idle,
        (Some(true), _) => Activity::Working,
    }
}

/// A starting agent's state while nothing on its screen asks for the user:
/// working when it starts with a message (its first turn is under way),
/// idle when it has none. Agent status comes from the turn's own
/// hooks (UserPromptSubmit, Antigravity's PreInvocation…), never from the
/// launch, and its chat keeps the empty state for a session no turn has
/// started in.
fn start_state(opens_turn: bool) -> RunState {
    if opens_turn { RunState::Working } else { RunState::Idle }
}

/// Whether the agent is in a turn after `s`: a failed turn (Claude's
/// StopFailure, a Codex error) ended it as much as Stop does.
fn turn_after(s: &Signal) -> Option<bool> {
    match s {
        Signal::TurnStarted => Some(true),
        Signal::TurnEnded | Signal::TurnFailed(_) => Some(false),
        _ => None,
    }
}

/// Past a `cosmo wait`'s own timeout, this long before Cosmo counts it as
/// gone (process start, the outbox poll).
const WAIT_GRACE: Duration = Duration::from_secs(10);

/// A `cosmo status` body: `Some(timeout)` for `waiting [secs]`, `None`
/// for anything else (`working`).
fn bus_wait(body: &str) -> Option<Option<Duration>> {
    let mut words = body.split_whitespace();
    (words.next() == Some("waiting")).then(|| words.next().and_then(|s| s.parse().ok()).map(Duration::from_secs))
}

/// Whether a `cosmo wait` / `cosmo status waiting` no longer holds the
/// run: past the wait's own timeout (it was killed: Esc, Ctrl+C, a tool
/// timeout), or, for a `waiting` without one, once the agent sits idle at
/// its prompt (it is not blocked in a command, so it polls nothing).
fn bus_wait_over(until: Option<Instant>, idle_for: Option<Duration>, now: Instant) -> bool {
    match until {
        Some(t) => now >= t,
        None => idle_for.is_some_and(|d| d >= IDLE_AFTER),
    }
}

/// Whether `id` has the shape of an agent's session id (Claude's and
/// Codex's UUIDs, other agents' slugs): letters, digits, `.`, `_`, `-`,
/// starting with a letter or digit, at most 128 long. Saved records come
/// from the workspace folder, so anything else never becomes a `--resume`
/// argument.
fn valid_session_id(id: &str) -> bool {
    id.len() <= 128
        && id.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// The working time a run of `crew` gets: its crew's limit, if it set one.
fn time_limit(crew: Option<&Crew>) -> Option<Duration> {
    crew.map(|c| c.limits.max_minutes).filter(|&m| m > 0).map(|m| Duration::from_secs(u64::from(m) * 60))
}

/// A child session its parent waits on: live and not done with its turn
/// (a helper that reported and sits idle holds no one).
fn holds_parent(state: RunState) -> bool {
    state.is_live() && state != RunState::Idle
}

/// Delete every file of these runs in the runs folder (`<id>.run.json`,
/// `<id>.log`, `<id>.prompt.md`, `<id>.hooks.jsonl`, `<id>.message-*.md`…)
/// and the bus folder (mailbox, read cursor, permission answers).
fn remove_run_files(store: &crate::store::Store, ids: &[String]) {
    if let Ok(rd) = std::fs::read_dir(store.runs_dir()) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if ids.iter().any(|id| name.starts_with(&format!("{id}."))) && e.path().is_file() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    for id in ids {
        bus::forget_run(store, id);
        crate::coordinator::forget_run(store, id);
    }
}

/// What an agent said last before it exited: the last block of meaningful
/// lines of its output (escape sequences removed, box drawing and empty
/// lines dropped), at most six lines. E.g. "Claude Code didn't start because
/// this folder isn't trusted." Empty when it printed nothing useful.
pub fn exit_message(lines: &[String]) -> String {
    const MAX_LINES: usize = 6;
    let clean = |l: &str| -> String {
        let text = strip_ansi(l);
        let text: String = text.chars().map(|c| if matches!(c as u32, 0x2500..=0x259f) { ' ' } else { c }).collect();
        let text = text.trim();
        // Only decoration and prompt glyphs left: not something it said.
        if text.chars().all(|c| c.is_whitespace() || "-=_*~|+.:·•>❯›".contains(c)) { String::new() } else { text.to_string() }
    };
    let mut block: Vec<String> = Vec::new();
    for line in lines.iter().rev() {
        let line = clean(line);
        if line.is_empty() {
            if block.is_empty() {
                continue;
            }
            break;
        }
        block.push(session::clip(&line, 200));
        if block.len() == MAX_LINES {
            break;
        }
    }
    block.reverse();
    block.join("\n")
}

/// Remove terminal escape sequences (CSI, OSC and two-byte ones).
fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\x1b' {
            if !c.is_control() || c == '\t' {
                out.push(c);
            }
            continue;
        }
        match chars.next() {
            // CSI: parameters, then one final byte in @..~.
            Some('[') => {
                for c in chars.by_ref() {
                    if ('@'..='~').contains(&c) {
                        break;
                    }
                }
            }
            // OSC: up to BEL or ST (ESC \).
            Some(']') => {
                while let Some(c) = chars.next() {
                    if c == '\x07' || (c == '\x1b' && chars.next_if_eq(&'\\').is_some()) {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// What a session can change while its agent runs ([`Orchestrator::can_change_live`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LiveChange {
    pub model: bool,
    pub access: bool,
}

/// When a model or access change takes effect.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Applied {
    /// Typed into the running agent (as soon as its turn ends).
    Live,
    /// Saved for the session's next start or resume.
    NextResume,
}

fn access_name(p: Permission) -> String {
    crate::i18n::t(match p {
        Permission::Inherit => "chat.access_inherit",
        Permission::Cli => "chat.access_cli",
        Permission::Plan => "chat.access_plan",
        Permission::Auto => "chat.access_auto",
        Permission::Full => "chat.access_full",
    })
}

/// Press the agent's mode key until its footer shows `target`. Gives up when
/// the screen does not react or the cycle comes back to where it started.
/// Which pending live changes go in now: a model command only at the
/// prompt; the mode key at the prompt or while the agent works (Claude takes
/// Shift+Tab in both); neither over a dialog.
fn live_changes_due(state: RunState, model: bool, access: bool) -> (bool, bool) {
    let idle = state == RunState::Idle;
    (model && idle, access && (idle || state == RunState::Working))
}

fn cycle_mode(t: &TermSession, cycle: session::ModeCycle, target: Permission) -> bool {
    let start = cycle.current(&t.lines());
    let mut now = start;
    for _ in 0..6 {
        if now == target {
            return true;
        }
        t.write(cycle.key);
        let pressed = Instant::now();
        let before = now;
        while now == before && pressed.elapsed() < Duration::from_millis(1500) {
            std::thread::sleep(Duration::from_millis(100));
            now = cycle.current(&t.lines());
        }
        if now == before || now == start {
            return now == target;
        }
    }
    now == target
}

/// Find an agent by id, name or catalogue id, ignoring case, `-`/`_` and spaces.
pub fn agent_by_name(name: &str) -> Option<AgentKind> {
    let norm = |s: &str| s.to_ascii_lowercase().replace(['-', '_', ' '], "");
    let n = norm(name);
    if n == "claude" {
        return Some(AgentKind::CLAUDE_CODE);
    }
    AgentKind::all().find(|k| {
        let s = k.spec();
        norm(s.id) == n || norm(s.name) == n || norm(s.catalog_id) == n
    })
}

/// The folder holding the `cosmo` CLI: `COSMO_CLI_DIR`, else next to the
/// running executable.
fn cosmo_cli_dir() -> Option<PathBuf> {
    std::env::var_os("COSMO_CLI_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok()?.parent().map(|p| p.to_path_buf()))
}

/// The `cosmo` CLI's full path (or plain `cosmo` when it is not there).
pub fn cosmo_cli_path() -> PathBuf {
    let name = if cfg!(windows) { "cosmo.exe" } else { "cosmo" };
    cosmo_cli_dir().map(|d| d.join(name)).filter(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("cosmo"))
}

/// PATH with the folder of the Cosmo executable first, so agents find the
/// `cosmo` CLI that ships next to the app.
fn path_with_cosmo_cli() -> Option<String> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let mut parts = vec![dir];
    if let Some(extra) = std::env::var_os("COSMO_CLI_DIR") {
        parts.insert(0, extra.into());
    }
    if let Some(path) = std::env::var_os("PATH") {
        parts.extend(std::env::split_paths(&path));
    }
    std::env::join_paths(parts).ok().map(|p| p.to_string_lossy().to_string())
}

/// What an agent's terminal says it is doing: its last line that is not the
/// program's own frame (the prompt box, its rules, the footer with the
/// permission mode and key hints), without the "esc to interrupt" hint.
pub fn status_line(lines: &[String]) -> Option<String> {
    const CHROME: &[&str] = &["shift+tab", "? for shortcuts", "accept edits on", "bypass permissions on", "plan mode on", "auto-accept edits", "ctrl+t to", "ctrl-t to", "⏎ send"];
    let frame = |l: &str| {
        let t = l.trim();
        let lower = t.to_lowercase();
        t.is_empty()
            || crate::detect::places::is_rule(t)
            || t.chars().all(|c| matches!(c, '─' | '━' | '═' | '-' | '╭' | '╮' | '╰' | '╯' | '│' | ' '))
            || t.starts_with(['❯', '>', '›', '│', '╭', '╰', '┃'])
            || t.starts_with("⏵⏵")
            || t.starts_with("▸▸")
            || t.starts_with('⏸')
            || CHROME.iter().any(|c| lower.contains(c))
    };
    let line = lines.iter().rev().find(|l| !frame(l))?;
    let mut t = line.trim().to_string();
    for hint in [" · esc to interrupt", "· esc to interrupt", " • esc to interrupt", "• esc to interrupt", ", esc to interrupt", "esc to interrupt"] {
        t = t.replace(hint, "");
    }
    let t = t.replace("()", "").trim().to_string();
    (!t.is_empty()).then_some(t)
}

#[cfg(test)]
mod status_line_tests {
    use super::status_line;

    fn lines(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn the_working_line_skips_the_agents_own_frame() {
        let claude = lines(&["> say hi", "", "✻ Thinking… (12s · ↓ 300 tokens · esc to interrupt)", "", "────────", "❯ ", "────────", "  ⏵⏵ accept edits on (shift+tab to cycle) · esc to interrupt"]);
        assert_eq!(status_line(&claude).as_deref(), Some("✻ Thinking… (12s · ↓ 300 tokens)"));
        // Windows draws the footer's arrows another way.
        let windows = lines(&["✻ Pondering…", "────", "> ", "────", "  ▸▸ accept edits on (shift+tab to cycle) · esc to interrupt · ← …"]);
        assert_eq!(status_line(&windows).as_deref(), Some("✻ Pondering…"));
        // A plain program's output is its last line.
        assert_eq!(status_line(&lines(&["building", "compiling foo", ""])).as_deref(), Some("compiling foo"));
        assert_eq!(status_line(&lines(&["────", "❯ "])), None);
        assert_eq!(status_line(&lines(&["• Working (12s • esc to interrupt)", "", "› "])).as_deref(), Some("• Working (12s)"));
    }
}

#[cfg(test)]
mod stall_tests {
    use super::*;
    use std::time::Duration;

    /// A session's log in memory stays bounded and keeps its newest lines;
    /// its length still moves with every line (stall detection reads it).
    #[test]
    fn session_log_keeps_its_newest_lines() {
        let log = Mutex::new(Vec::new());
        let mut lens = std::collections::HashSet::new();
        for i in 0..10_000 {
            log_line(&log, format!("npm line {i}"));
            let l = log.lock().unwrap();
            assert!(l.len() <= LOG_KEPT);
            lens.insert(l.len());
        }
        let l = log.lock().unwrap();
        assert_eq!(l.last().map(String::as_str), Some("npm line 9999"));
        assert!(lens.len() > LOG_KEPT / 4);
    }

    #[test]
    fn repeated_error_is_a_stall_but_varied_output_is_not() {
        let same: Vec<String> = (0..6).map(|i| format!("error: build failed at line {i}")).collect();
        assert_eq!(detect_stall(&same, Duration::ZERO), Some(Stall::RepeatingError));
        let varied: Vec<String> = (0..6).map(|i| format!("compiling crate {i}")).collect();
        assert_eq!(detect_stall(&varied, Duration::ZERO), None);
        assert_eq!(detect_stall(&varied, Duration::from_secs(STALL_SILENCE_MINUTES * 60)), Some(Stall::Silent));
    }

    #[test]
    fn turn_signals_beat_the_screen_except_dialogs() {
        let s = |n| Some(Duration::from_secs(n));
        // Claude sent Stop: idle even if its footer reads like work.
        assert_eq!(turn_activity(Some(false), Activity::Working, s(0)), Activity::Idle);
        // A permission dialog on screen always waits for the user.
        assert_eq!(turn_activity(Some(false), Activity::Blocked, s(0)), Activity::Blocked);
        assert_eq!(turn_activity(Some(true), Activity::Blocked, s(0)), Activity::Blocked);
        // Inside a turn: working through a quiet moment, idle once interrupted.
        assert_eq!(turn_activity(Some(true), Activity::Idle, s(1)), Activity::Working);
        assert_eq!(turn_activity(Some(true), Activity::Idle, s(9)), Activity::Idle);
        // No signal yet: the screen decides.
        assert_eq!(turn_activity(None, Activity::Working, s(0)), Activity::Working);
    }

    #[test]
    fn interrupted_turn_ends_while_the_screen_still_redraws() {
        let s = |n| Some(Duration::from_secs(n));
        // Esc sends no Stop; a status line keeps repainting, so the terminal
        // is never quiet, but the prompt box has shown for 6 s: idle.
        let idle_for = Some(Duration::from_millis(200)).max(s(6));
        assert_eq!(turn_activity(Some(true), Activity::Idle, idle_for), Activity::Idle);
        // A moment between two steps of a turn is not the end of it.
        assert_eq!(turn_activity(Some(true), Activity::Idle, Some(Duration::from_millis(200)).max(s(2))), Activity::Working);
    }

    #[test]
    fn a_failed_turn_is_over() {
        // Claude's StopFailure (an API error) comes instead of Stop.
        assert_eq!(turn_after(&Signal::TurnFailed("overloaded".into())), Some(false));
        assert_eq!(turn_after(&Signal::TurnEnded), Some(false));
        assert_eq!(turn_after(&Signal::TurnStarted), Some(true));
        assert_eq!(turn_after(&Signal::Ready), None);
        let after = turn_after(&Signal::TurnFailed("overloaded".into()));
        assert_eq!(turn_activity(after, Activity::Working, None), Activity::Idle);
    }

    #[test]
    fn a_killed_wait_lets_go() {
        assert_eq!(bus_wait("waiting 60"), Some(Some(Duration::from_secs(60))));
        assert_eq!(bus_wait("waiting"), Some(None));
        assert_eq!(bus_wait("working"), None);
        let now = Instant::now();
        let until = Some(now + Duration::from_secs(70));
        // `cosmo wait` blocks with a quiet screen: still waiting until its timeout.
        assert!(!bus_wait_over(until, Some(Duration::from_secs(30)), now));
        // Killed with Esc or Ctrl+C, it never posts `working`: over after it.
        assert!(bus_wait_over(until, None, now + Duration::from_secs(71)));
        // `cosmo status waiting` without a timeout: over once the agent idles at its prompt.
        assert!(!bus_wait_over(None, None, now));
        assert!(!bus_wait_over(None, Some(Duration::from_secs(1)), now));
        assert!(bus_wait_over(None, Some(Duration::from_secs(6)), now));
    }

    #[test]
    fn idle_helpers_do_not_hold_their_parent() {
        assert!(!holds_parent(RunState::Idle));
        assert!(!holds_parent(RunState::Done));
        assert!(!holds_parent(RunState::Stopped));
        assert!(holds_parent(RunState::Working));
        assert!(holds_parent(RunState::Queued));
        assert!(holds_parent(RunState::Waiting));
        assert!(holds_parent(RunState::WaitingOnAgent));
    }

    /// An orchestrator over a temp workspace with one live session (no
    /// process), for driving signals and bus messages by hand.
    fn one_session() -> (Orchestrator, String) {
        let root = std::env::temp_dir().join(new_id("cosmo-turn"));
        std::fs::create_dir_all(&root).unwrap();
        let ws = Workspace::open(&root).unwrap();
        let mut o = Orchestrator::new(ws, AppConfig::default());
        // No agent processes to stop when it drops.
        o.shut_down = true;
        let id = add_session(&mut o, None, RunState::Working);
        (o, id)
    }

    /// Add a session (no process) under `parent`, in `state`.
    fn add_session(o: &mut Orchestrator, parent: Option<&str>, state: RunState) -> String {
        let id = new_id("run");
        let info = RunInfo {
            id: id.clone(),
            title: "t".into(),
            role: if parent.is_some() { "claude" } else { "lead" }.into(),
            agent: AgentKind::CLAUDE_CODE,
            model: String::new(),
            effort: Effort::default(),
            permission: Permission::default(),
            state,
            task_id: None,
            crew_id: None,
            parent: parent.map(str::to_string),
            plain: parent.is_none(),
            cwd: o.ws.root.clone(),
            branch: None,
            started: now(),
            ended: None,
            last_line: String::new(),
            stalled: None,
            session: None,
            chat_source: ChatSource::ClaudeTranscript,
            resumable: false,
            chat_revision: 0,
            waiting_for: vec![],
            starting: false,
            screen_prompt: false,
            unseen: false,
            hibernated: false,
            limit_reset: None,
            reported: true,
        };
        let spec = RunSpec { parent: parent.map(str::to_string), plain: parent.is_none(), ..RunSpec::default() };
        let mut h = Handle::new(info, spec, Chat::default());
        h.ready = true;
        o.runs.push(h);
        id
    }

    /// A reader that adds one chat item per read and is as far as it read.
    struct Counter(u64);

    impl SourceReader for Counter {
        fn poll(&mut self) -> (Vec<session::ChatOp>, Vec<Signal>) {
            self.0 += 1;
            (vec![session::ChatOp::Upsert(Some(format!("k{}", self.0)), ChatItem::AgentText { text: self.0.to_string() })], vec![])
        }

        fn position(&self) -> (Option<PathBuf>, u64) {
            (Some(PathBuf::from("r.jsonl")), self.0)
        }
    }

    /// Quitting saves where the reader stopped with the chat it made, so
    /// the next start does not read the same records again; a record that
    /// did not change since it was saved is not written again.
    #[test]
    fn quitting_saves_the_readers_last_position_with_its_chat() {
        let (mut o, id) = one_session();
        let idle = add_session(&mut o, None, RunState::Stopped);
        o.persist(true);
        o.saver.flush();
        let idle_path = o.record_path(&idle);
        std::fs::remove_file(&idle_path).unwrap();
        o.runs[0].follower = Some(Follower::start(Box::new(Counter(0)), o.runs[0].chat.clone()));
        std::thread::sleep(Duration::from_millis(50));
        o.shut_down = false;
        o.shutdown();
        let saved: RunRecord = crate::store::read_json(&o.record_path(&id));
        assert!(saved.source_offset > 0);
        assert_eq!(saved.source_offset, saved.chat.entries().len() as u64);
        assert!(!idle_path.exists(), "saved already, not written again");
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// Quitting ends the agents but not their sessions: the next Cosmo
    /// finds them interrupted and brings them back; a session the user stopped stays stopped.
    #[test]
    fn quitting_keeps_running_sessions_for_the_next_start() {
        let (mut o, running) = one_session();
        o.runs[0].info.session = Some("s-1".into());
        let stopped = add_session(&mut o, None, RunState::Working);
        o.stop(&stopped);
        o.shut_down = false;
        o.shutdown();
        let saved: RunRecord = crate::store::read_json(&o.record_path(&running));
        assert_eq!(saved.state, RunState::Working, "saved as it ran");
        assert_eq!(saved.session.as_deref(), Some("s-1"));

        let mut next = Orchestrator::new(o.ws.clone(), AppConfig::default());
        next.shut_down = true;
        let h = next.handle(&running).expect("came back");
        assert!(h.interrupted, "resume_interrupted brings it back");
        assert_eq!(h.info.state, RunState::Stopped, "no process until it is resumed");
        assert!(next.wants_reopen(&running));
        let h = next.handle(&stopped).unwrap();
        assert!(!h.interrupted);
        assert_eq!(h.info.state, RunState::Stopped);
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// A workspace that opens reads only the sessions it keeps
    /// ([`MAX_LOADED_SESSIONS`], the ones written last), and always those
    /// running when Cosmo last quit, however old.
    #[test]
    fn opening_reads_only_the_sessions_it_keeps() {
        let (mut o, first) = one_session();
        let mut ids = vec![first];
        for _ in 0..MAX_LOADED_SESSIONS + 2 {
            ids.push(add_session(&mut o, None, RunState::Stopped));
        }
        o.shut_down = false;
        o.shutdown();
        // Written in order, the first longest ago; the first ran when Cosmo quit.
        let base = std::time::SystemTime::now() - std::time::Duration::from_secs(100_000);
        for (i, id) in ids.iter().enumerate() {
            let f = std::fs::File::options().write(true).open(o.record_path(id)).unwrap();
            f.set_modified(base + std::time::Duration::from_secs(i as u64)).unwrap();
        }
        crate::config::live_runs::set(&o.ws.root, std::slice::from_ref(&ids[0])).unwrap();
        // A file that is not a record, written last, leaves room for the next.
        std::fs::write(o.ws.store.runs_dir().join("broken.run.json"), "{").unwrap();

        let mut next = Orchestrator::new(o.ws.clone(), AppConfig::default());
        next.shut_down = true;
        assert_eq!(next.runs().len(), MAX_LOADED_SESSIONS);
        assert!(next.handle(&ids[0]).is_some_and(|h| h.interrupted), "running when Cosmo quit: back, however old");
        assert!(ids[1..4].iter().all(|id| next.handle(id).is_none()), "the oldest others stay on disk");
        assert!(ids[4..].iter().all(|id| next.handle(id).is_some()));
        crate::config::live_runs::set(&o.ws.root, &[]).unwrap();
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// A saved session never starts its agent in a folder that is gone, nor
    /// in one outside the workspace and its worktrees (a record can come
    /// with the workspace folder): reopening and messages are refused with
    /// the reason in its chat.
    #[test]
    fn sessions_never_start_in_a_missing_or_foreign_folder() {
        let (mut o, gone) = one_session();
        let sub = o.ws.root.join("gone");
        std::fs::create_dir_all(&sub).unwrap();
        o.runs[0].info.cwd = sub.clone();
        o.runs[0].info.state = RunState::Stopped;
        let elsewhere = std::env::temp_dir().join(new_id("cosmo-elsewhere"));
        std::fs::create_dir_all(&elsewhere).unwrap();
        let foreign = add_session(&mut o, None, RunState::Stopped);
        o.runs[1].info.cwd = elsewhere.clone();
        let fine = add_session(&mut o, None, RunState::Stopped);
        o.shut_down = false;
        o.shutdown();
        std::fs::remove_dir_all(&sub).unwrap();

        let mut next = Orchestrator::new(o.ws.clone(), AppConfig::default());
        next.shut_down = true;
        assert!(!next.handle(&fine).unwrap().foreign_cwd, "the workspace itself is fine");
        assert!(next.cannot_relaunch(next.ix(&fine).unwrap()).is_none());
        for (id, why) in [(&gone, "no longer exists"), (&foreign, "outside this workspace")] {
            assert!(!next.reopen(id));
            let err = next.send_to_session(id, "hello").unwrap_err();
            assert!(err.to_string().contains(why), "{err}");
            let h = next.handle(id).unwrap();
            assert_eq!(h.info.state, RunState::Stopped, "nothing started");
            let chat = next.chat(id).unwrap();
            assert!(chat.entries.iter().any(|e| matches!(&e.item, ChatItem::Status { text } if text.contains(why))));
        }
        std::fs::remove_dir_all(&o.ws.root).ok();
        std::fs::remove_dir_all(&elsewhere).ok();
    }

    /// Only a crew's own limit ends a run, and only working time counts.
    #[test]
    fn time_limits_count_working_time_of_crew_runs_only() {
        let (mut o, id) = one_session();
        // A session without a crew runs as long as it likes.
        o.runs[0].info.started = now() - 10 * 3600;
        o.runs[0].worked = Duration::from_secs(10 * 3600);
        o.enforce_time_limits();
        assert_eq!(o.runs[0].info.state, RunState::Working);

        let c = Crew { limits: crew::Limits { max_parallel: 3, max_minutes: 1 }, ..Crew::default() };
        crew::upsert(&o.ws.store, c.clone()).unwrap();
        o.runs[0].info.crew_id = Some(c.id.clone());
        // Hours since its start, but under a minute of work.
        o.runs[0].worked = Duration::from_secs(30);
        o.enforce_time_limits();
        assert_eq!(o.runs[0].info.state, RunState::Working);
        // Waiting for the user does not count.
        o.runs[0].info.state = RunState::Waiting;
        o.runs[0].worked = Duration::from_secs(61);
        o.enforce_time_limits();
        assert_eq!(o.runs[0].info.state, RunState::Waiting);
        // Working past it does.
        o.runs[0].info.state = RunState::Working;
        o.enforce_time_limits();
        assert_eq!(o.runs[0].info.state, RunState::Stopped);
        assert!(o.log(&id).iter().any(|l| l.contains("Time limit")));
        // Working time accumulates between ticks while it works.
        o.runs[0].info.state = RunState::Working;
        o.runs[0].info.crew_id = None;
        o.runs[0].worked = Duration::ZERO;
        o.enforce_time_limits();
        std::thread::sleep(Duration::from_millis(30));
        o.enforce_time_limits();
        assert!(o.runs[0].worked >= Duration::from_millis(30));
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// Helpers started by agent name outside a crew obey a crew's default
    /// parallel limit, counted under the same top session.
    #[test]
    fn helpers_outside_a_crew_are_capped() {
        let (mut o, root) = one_session();
        let cap = crew::Limits::default().max_parallel as usize;
        let first = add_session(&mut o, Some(&root), RunState::Working);
        for _ in 1..cap - 1 {
            add_session(&mut o, Some(&root), RunState::Working);
        }
        // A helper's own helper counts under the same top session.
        add_session(&mut o, Some(&first), RunState::WaitingOnAgent);
        let queued = add_session(&mut o, Some(&root), RunState::Queued);
        let ix = o.ix(&queued).unwrap();
        assert!(!o.may_start(ix), "{cap} helpers already run");
        // Another session's helpers have their own slots.
        let other = add_session(&mut o, None, RunState::Working);
        let elsewhere = add_session(&mut o, Some(&other), RunState::Queued);
        assert!(o.may_start(o.ix(&elsewhere).unwrap()));
        // A helper done with its turn frees its slot.
        let first_ix = o.ix(&first).unwrap();
        o.runs[first_ix].info.state = RunState::Idle;
        assert!(o.may_start(ix));
        // A top-level session is never held back.
        let top = add_session(&mut o, None, RunState::Queued);
        assert!(o.may_start(o.ix(&top).unwrap()));
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    #[test]
    fn session_ids_have_an_agents_shape() {
        assert!(valid_session_id("27000edd-8c7b-4ac5-a076-8c92e8d63fb7"));
        assert!(valid_session_id("rollout_2026.12.09-abc"));
        assert!(!valid_session_id(""));
        assert!(!valid_session_id("x & calc"));
        assert!(!valid_session_id("%COMSPEC%"));
        assert!(!valid_session_id("--dangerously-skip-permissions"));
        assert!(!valid_session_id(".."));
        assert!(!valid_session_id(&"a".repeat(129)));
    }

    /// A record shipped in a cloned repository's `.cosmo/runs` cannot put
    /// its session id in an agent's arguments: it is dropped on load, and
    /// one an agent's session file names is ignored.
    #[test]
    fn a_planted_session_id_never_reaches_the_arguments() {
        let (mut o, id) = one_session();
        o.runs[0].info.session = Some("s-1 & calc".into());
        o.shut_down = false;
        o.shutdown();
        let next = Orchestrator::new(o.ws.clone(), AppConfig::default());
        let h = next.handle(&id).unwrap();
        assert_eq!(h.info.session, None);
        assert!(!h.conversation_exists() && !h.info.resumable);
        let mut next = next;
        next.shut_down = true;
        let ix = next.ix(&id).unwrap();
        next.on_signal(ix, Signal::SessionId("%PATH%".into()));
        assert_eq!(next.runs[ix].info.session, None);
        next.on_signal(ix, Signal::SessionId("27000edd-8c7b-4ac5-a076-8c92e8d63fb7".into()));
        assert_eq!(next.runs[ix].info.session.as_deref(), Some("27000edd-8c7b-4ac5-a076-8c92e8d63fb7"));
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// The user's text never goes in the arguments of a batch file Cosmo
    /// cannot see through (Windows): it goes through a message file.
    #[test]
    fn messages_for_a_batch_file_agent_go_through_a_file() {
        let (mut o, id) = one_session();
        let text = "fix it & calc %PATH%";
        let bat = o.ws.root.join("agent.cmd");
        std::fs::write(&bat, "@echo off\r\necho %*\r\n").unwrap();
        o.config.provider_mut(AgentKind::CLAUDE_CODE).command = bat.display().to_string();
        let line = o.message_line(&id, text, AgentKind::CLAUDE_CODE);
        if cfg!(windows) {
            let file = line.strip_prefix("Read the message from the user at ").and_then(|l| l.strip_suffix(" and follow it.")).expect(&line);
            assert_eq!(std::fs::read_to_string(file).unwrap(), text);
        } else {
            assert_eq!(line, text);
        }
        // A program (not a batch file) gets it as it is.
        o.config.provider_mut(AgentKind::CLAUDE_CODE).command = std::env::current_exe().unwrap().display().to_string();
        assert_eq!(o.message_line(&id, text, AgentKind::CLAUDE_CODE), text);
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// A session started without a message comes up idle: no turn has
    /// begun (working comes from the turn's hooks, not the launch).
    #[test]
    fn only_a_session_started_with_a_message_starts_working() {
        assert_eq!(start_state(false), RunState::Idle);
        assert_eq!(start_state(true), RunState::Working);
    }

    #[test]
    fn mode_key_goes_in_while_working_model_only_at_the_prompt() {
        assert_eq!(live_changes_due(RunState::Idle, true, true), (true, true));
        assert_eq!(live_changes_due(RunState::Working, true, true), (false, true));
        assert_eq!(live_changes_due(RunState::Waiting, true, true), (false, false));
        assert_eq!(live_changes_due(RunState::WaitingOnAgent, false, true), (false, false));
        assert_eq!(live_changes_due(RunState::Idle, false, false), (false, false));
    }

    #[test]
    fn stop_failure_ends_the_turn() {
        let (mut o, _) = one_session();
        o.on_signal(0, Signal::TurnStarted);
        assert_eq!(o.runs[0].in_turn, Some(true));
        o.on_signal(0, Signal::TurnFailed("API Error: overloaded".into()));
        assert_eq!(o.runs[0].in_turn, Some(false));
        let c = o.runs[0].chat.lock().unwrap();
        assert!(c.entries().iter().any(|e| matches!(&e.item, ChatItem::Error { text } if text.contains("overloaded"))));
    }

    #[test]
    fn wait_status_is_not_sticky() {
        let (mut o, id) = one_session();
        let status = |body: &str| {
            let mut env = Envelope::new(Kind::Status, "lead", body);
            env.from_run = Some(id.clone());
            env
        };
        o.route(status("waiting 60"));
        assert!(o.runs[0].waiting_on_bus);
        assert!(o.runs[0].waiting_until.is_some());
        assert_eq!(o.runs[0].info.state, RunState::WaitingOnAgent);
        // The wait was interrupted and the agent's turn ended (Stop).
        o.on_signal(0, Signal::TurnEnded);
        assert!(!o.runs[0].waiting_on_bus);
        assert!(o.runs[0].waiting_until.is_none());
        // An older CLI's bare `waiting` still waits, with no deadline.
        o.route(status("waiting"));
        assert!(o.runs[0].waiting_on_bus);
        assert!(o.runs[0].waiting_until.is_none());
        o.route(status("working"));
        assert!(!o.runs[0].waiting_on_bus);
        assert_eq!(o.runs[0].info.state, RunState::Working);
    }

    #[test]
    fn exit_message_is_the_last_thing_the_agent_said() {
        let screen: Vec<String> = [
            "$ claude --session-id 1",
            "────────────────────",
            " Quick safety check: Is this a project you created or one you trust?",
            " ❯ No, exit",
            "   Yes, I trust this folder and its repository",
            "",
            " Enter to confirm · Esc to cancel",
            "",
            "\x1b[31mClaude Code didn't start because this folder isn't trusted.\x1b[0m",
            "Run claude again and choose Yes, or run it in another folder.",
            "",
            "",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(
            exit_message(&screen),
            "Claude Code didn't start because this folder isn't trusted.\nRun claude again and choose Yes, or run it in another folder."
        );
        assert_eq!(exit_message(&["╭──╮".to_string(), "│ > │".to_string(), String::new()]), "");
    }

    #[test]
    fn allow_replies() {
        assert!(is_allow("Approved. Go ahead."));
        assert!(is_allow("allow"));
        assert!(!is_allow("Denied. Do not do this."));
    }

    /// The chat's composer queues while the agent works (queued
    /// follow-ups): cards can be edited, moved, deleted and sent all at
    /// once; a failed turn pauses the queue until a new turn starts.
    #[test]
    fn composer_queues_while_the_agent_works() {
        let (mut o, id) = one_session();
        o.send_from_chat(&id, "first", false).unwrap();
        o.send_from_chat(&id, "second", false).unwrap();
        o.send_from_chat(&id, "third", false).unwrap();
        assert_eq!(o.chat(&id).unwrap().queued, ["first", "second", "third"]);
        let &[first, second, third] = o.chat(&id).unwrap().queued_ids.as_slice() else { panic!("three ids") };
        assert!(o.edit_queued(&id, second, "second, edited"));
        assert!(o.move_queued(&id, third, -2));
        assert!(o.remove_queued(&id, first));
        assert_eq!(o.chat(&id).unwrap().queued, ["third", "second, edited"]);
        // Steering with no terminal to type into keeps it queued, in its place.
        assert!(o.steer_queued(&id, third).is_err());
        assert_eq!(o.chat(&id).unwrap().queued, ["third", "second, edited"]);
        assert_eq!(o.chat(&id).unwrap().queued_ids, [third, second]);
        o.on_signal(0, Signal::TurnFailed("API Error".into()));
        assert!(o.chat(&id).unwrap().queue_paused, "a failure holds the queue");
        o.on_signal(0, Signal::TurnStarted);
        assert!(!o.chat(&id).unwrap().queue_paused, "a new turn lets it go on");
        o.send_all_queued(&id).unwrap();
        assert_eq!(o.chat(&id).unwrap().queued, ["third\n\nsecond, edited"]);
        // Controls drawn before the queue changed name messages that are
        // gone (sent, merged): they do nothing to the one now in their place.
        assert!(!o.remove_queued(&id, first) && !o.remove_queued(&id, third));
        assert!(!o.move_queued(&id, second, -1) && !o.edit_queued(&id, second, "late edit"));
        o.steer_queued(&id, third).unwrap();
        assert_eq!(o.chat(&id).unwrap().queued, ["third\n\nsecond, edited"]);
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// A plain session takes its agent's own title until the user names it.
    #[test]
    fn sessions_take_the_agents_title_until_renamed() {
        let (mut o, id) = one_session();
        if let Ok(mut c) = o.runs[0].chat.lock() {
            c.apply(vec![session::ChatOp::Title { text: "Fix the login flow".into(), custom: false }]);
        }
        assert!(o.adopt_titles());
        assert_eq!(o.runs().iter().find(|r| r.id == id).unwrap().title, "Fix the login flow");
        o.rename(&id, "Login").unwrap();
        if let Ok(mut c) = o.runs[0].chat.lock() {
            c.apply(vec![session::ChatOp::Title { text: "Something else".into(), custom: false }]);
        }
        assert!(!o.adopt_titles());
        assert_eq!(o.runs()[0].title, "Login");
        o.saver.flush();
        let saved: RunRecord = crate::store::read_json(&o.record_path(&id));
        assert!(saved.renamed && saved.spec.title == "Login");
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// Finished agents out of sight stop after the idle window (resumable,
    /// not stopped by the user); the one on screen and busy ones stay.
    #[test]
    fn idle_hidden_agents_hibernate() {
        let (mut o, id) = one_session();
        let other = add_session(&mut o, None, RunState::Idle);
        let transcript = o.ws.root.join("t.jsonl");
        std::fs::write(&transcript, "{}\n").unwrap();
        for h in o.runs.iter_mut() {
            h.info.state = RunState::Idle;
            h.info.session = Some("0b70fa4c-ff1e-4bb6-bbe2-ede92377ef40".into());
            h.source = (Some(transcript.clone()), 0);
            h.idle_since = Some(Instant::now() - Duration::from_secs(31 * 60));
        }
        o.on_screen = Some(other.clone());
        assert!(o.hibernate_idle());
        let runs = o.runs();
        let slept = runs.iter().find(|r| r.id == id).unwrap();
        assert!(slept.hibernated && slept.state == RunState::Stopped);
        assert!(o.wants_reopen(&id), "not stopped by the user: opening resumes it");
        assert!(!runs.iter().find(|r| r.id == other).unwrap().hibernated, "the one on screen stays");
        // Sleeping the workspace takes the rest, working or not.
        o.runs[1].info.state = RunState::Working;
        assert_eq!(o.sleep_in(&o.ws.root.clone()), 1);
        assert!(o.runs().iter().all(|r| r.hibernated && !r.state.is_live()));
        o.config.hibernate_after_mins = 0;
        assert!(!o.hibernate_idle());
        std::fs::remove_dir_all(&o.ws.root).ok();
    }

    /// Hand off builds a bounded prompt from the user's and agent's turns.
    #[test]
    fn handoff_uses_the_conversation() {
        let (o, id) = one_session();
        if let Ok(mut c) = o.runs[0].chat.lock() {
            c.user_message("Add dark mode");
            c.push(ChatItem::ToolCall { id: "t".into(), name: "Bash".into(), input: "ls".into(), output: None, status: session::ToolStatus::Ok });
            c.push(ChatItem::AgentText { text: "Added a toggle.".into() });
            c.push(ChatItem::AgentText { text: "Tests pass.".into() });
        }
        let turns = o.turns(&id);
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[1].text, "Added a toggle.\n\nTests pass.");
        let (empty_o, empty) = one_session();
        let mut empty_o = empty_o;
        assert!(empty_o.handoff(&empty, AgentKind::CODEX).is_err(), "nothing to hand off");
        std::fs::remove_dir_all(&o.ws.root).ok();
        std::fs::remove_dir_all(&empty_o.ws.root).ok();
    }

    /// A usage limit with a reset continues the session after it; "Don't
    /// continue" and an old reset do not.
    #[test]
    fn usage_limits_continue_after_the_reset() {
        let (mut o, id) = one_session();
        let limit = session::limits::UsageLimit { window: Some("session".into()), resets_at: Some(now() + 3600) };
        o.on_signal(0, Signal::UsageLimit(limit));
        assert!(o.runs()[0].limit_reset.is_some());
        o.skip_continue(&id);
        assert!(o.runs()[0].limit_reset.is_none());
        // A reset more than a day old is left to the user.
        o.runs[0].info.limit_reset = Some(now() - 2 * 86_400);
        o.runs[0].info.state = RunState::Idle;
        o.runs[0].limit_skipped = false;
        assert!(!o.continue_after_limits());
        assert!(o.runs()[0].limit_reset.is_none());
        std::fs::remove_dir_all(&o.ws.root).ok();
    }
}
