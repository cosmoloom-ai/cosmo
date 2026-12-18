//! Agent terminals. Every agent run gets a real PTY (portable-pty) and its
//! own interactive UI. The screen is Ghostty's terminal
//! emulator (`crate::vt`, libghostty-vt), which also answers the program's
//! queries (cursor position, device attributes, colours, the OSC 7501
//! capability query). Cosmo reads the agent's status from its own signals:
//!
//! 1. OSC 7501 program status (`ESC ] 7501 ; state=working ST`), the
//!    protocol read (spec: superlogical.com/rex/docs/build/program-status);
//! 2. the agent's screen rules (`crate::detect`, per agent:
//!    its permission dialogs, working footers, prompt box, title), for
//!    agents with screen rules;
//! 3. the window title the agent sets (OSC 0/2): the marks agents put
//!    there ([`title_activity`]: spinners while working, a resting mark,
//!    a raised hand for an approval) or plain state words;
//! 4. only for agents without screen rules, output heuristics: recent output =
//!    working, quiet = idle, a y/n prompt or menu on screen = needs you
//!    ([`screen_asks`]). The rules know which footers mean work (Gemini and
//!    Antigravity show "esc to cancel" while they work), so the generic
//!    patterns would misread those agents; and an agent it knows that shows
//!    none of its signs is idle (fallback): output alone, such as an
//!    idle repaint of a status line, is not work.

use crate::detect::{self, RuleSet};
use crate::vt::{Frame, ProgramState, Theme, Vt};
use anyhow::{Context, Result};
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

/// What an agent is doing, from its own signals.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Activity {
    Working,
    /// Waiting for the user (permission, question, sign-in).
    Blocked,
    /// At rest: finished its turn.
    Idle,
}

impl From<ProgramState> for Activity {
    fn from(s: ProgramState) -> Self {
        match s {
            ProgramState::Working => Activity::Working,
            ProgramState::Blocked => Activity::Blocked,
            ProgramState::Idle | ProgramState::Done | ProgramState::Error => Activity::Idle,
        }
    }
}

impl Activity {
    /// Which of two signals wins when a title shows both: a question for
    /// the user over work, work over rest.
    fn urgency(self) -> u8 {
        match self {
            Activity::Blocked => 2,
            Activity::Working => 1,
            Activity::Idle => 0,
        }
    }
}

/// Characters agents put in their window title (OSC 0/2) and what each
/// says, as the agents print them: animated spinners while a turn runs, a
/// resting mark between turns, a hand when an answer is needed.
const TITLE_GLYPHS: &[(char, char, Activity)] = &[
    // Braille dots: the frames of the usual terminal spinners (Claude
    // Code, Gemini CLI and most Node CLIs animate one in the title).
    ('\u{2800}', '\u{28FF}', Activity::Working),
    // ◐ ◑ ◒ ◓: a quarter-circle spinner.
    ('\u{25D0}', '\u{25D3}', Activity::Working),
    // ✦ and ⏲, shown while a request runs.
    ('\u{2726}', '\u{2726}', Activity::Working),
    ('\u{23F2}', '\u{23F2}', Activity::Working),
    // ✳: Claude Code at rest.
    ('\u{2733}', '\u{2733}', Activity::Idle),
    // ◇: Gemini CLI at rest.
    ('\u{25C7}', '\u{25C7}', Activity::Idle),
    // ✋: Gemini CLI waiting for a tool approval.
    ('\u{270B}', '\u{270B}', Activity::Blocked),
];

/// Plain words in a title, for agents that write their state out. Whole
/// words only, so `ready-made` or `src/done.rs` say nothing.
const TITLE_WORDS: &[(&str, Activity)] = &[
    ("permission", Activity::Blocked),
    ("waiting", Activity::Blocked),
    ("working", Activity::Working),
    ("thinking", Activity::Working),
    ("running", Activity::Working),
    ("ready", Activity::Idle),
    ("idle", Activity::Idle),
    ("done", Activity::Idle),
];

/// The most urgent of `signals`.
fn most_urgent(signals: impl Iterator<Item = Activity>) -> Option<Activity> {
    signals.max_by_key(|a| a.urgency())
}

/// Status from a window title, if the title says anything: its marks
/// first ([`TITLE_GLYPHS`]), else "Action Required" or its words
/// ([`TITLE_WORDS`]).
pub fn title_activity(title: &str) -> Option<Activity> {
    let glyph = |c: char| TITLE_GLYPHS.iter().find(|(lo, hi, _)| (*lo..=*hi).contains(&c)).map(|g| g.2);
    if let Some(found) = most_urgent(title.chars().filter_map(glyph)) {
        return Some(found);
    }
    let lower = title.to_lowercase();
    if lower.contains("action required") {
        return Some(Activity::Blocked);
    }
    let words = lower.split_whitespace().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()));
    most_urgent(words.filter_map(|w| TITLE_WORDS.iter().find(|(word, _)| *word == w).map(|t| t.1)))
}

/// A confirmation prompt or a menu on the last lines of the screen: y/n
/// questions, "Enter to confirm" footers (Claude's folder-trust and other
/// start-up dialogs), "Press enter to continue" (Codex's), and numbered
/// option lists with a selection marker (`❯ 1. Yes` / `2. No`). Not "esc to
/// cancel": Gemini and Antigravity show it while they work.
/// Codex's composer: `›`, then what is typed in it (or its hint). A
/// menu's cursor (`› 1. Yes`) is not one.
fn is_composer_line(line: &str) -> bool {
    let Some(rest) = line.trim_start().strip_prefix('›') else { return false };
    let numbered = rest.trim_start().split_once(". ").is_some_and(|(n, _)| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()));
    (rest.is_empty() || rest.starts_with(' ')) && !numbered
}

pub fn screen_asks(lines: &[String]) -> bool {
    const PATTERNS: &[&str] = &[
        "(y/n)",
        "[y/n]",
        "(yes/no)",
        "do you want to",
        "allow this",
        "approve this",
        "enter to confirm",
        "press enter to continue",
        "enter to select",
        "do you trust",
    ];
    const MARKS: [char; 4] = ['❯', '›', '▸', '●'];
    let recent: Vec<String> = lines.iter().rev().filter(|l| !l.trim().is_empty()).take(8).map(|l| l.to_lowercase()).collect();
    if recent.iter().any(|l| PATTERNS.iter().any(|p| l.contains(p))) {
        return true;
    }
    // "❯ 1. Yes" next to "2. No".
    let numbered = |l: &str| {
        let mut c = l.chars();
        c.next().is_some_and(|d| d.is_ascii_digit()) && c.next() == Some('.')
    };
    let marked = recent.iter().any(|l| {
        let t = l.trim_start();
        MARKS.iter().any(|m| t.strip_prefix(*m).is_some_and(|r| numbered(r.trim_start())))
    });
    marked && recent.iter().filter(|l| numbered(l.trim_start().trim_start_matches(MARKS).trim_start())).count() >= 2
}

/// Dropped (or copied) files as the terminal's shell reads them: each path
/// quoted when it needs it, separated by spaces, with a trailing space and
/// never Enter (`quote_paths`). PowerShell's quoting on Windows,
/// POSIX shells' elsewhere. `None` when a path can't be pasted safely: a
/// newline would be Enter in an unbracketed paste, even inside quotes.
pub fn quote_paths(paths: &[String], windows: bool) -> Option<String> {
    if paths.is_empty() || paths.iter().any(|p| p.is_empty() || p.chars().any(char::is_control)) {
        return None;
    }
    let quote = |p: &String| {
        if p.chars().all(|c| c.is_ascii_alphanumeric() || "/._-+=:@%~".contains(c) || (!windows && c == ',')) {
            return p.clone();
        }
        if windows {
            // PowerShell ends a single-quoted string at any of its quote
            // characters (', ‘, ’, ‚, ‛): each is doubled to stay text.
            let mut q = String::with_capacity(p.len() + 2);
            q.push('\'');
            for c in p.chars() {
                if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201a}' | '\u{201b}') {
                    q.push(c);
                }
                q.push(c);
            }
            q.push('\'');
            q
        } else {
            format!("'{}'", p.replace('\'', "'\\''"))
        }
    };
    let mut out = paths.iter().map(quote).collect::<Vec<_>>().join(" ");
    out.push(' ');
    Some(out)
}

/// Output this recent counts as working when the agent gives no signal.
const QUIET_AFTER: Duration = Duration::from_secs(3);

/// Combine the signals, strongest first: program status, the agent's
/// screen rules, the title, a prompt on screen; then idle for an agent
/// with rules (`known`), else output age.
pub fn decide(
    program: Option<Activity>,
    screen: Option<Activity>,
    title: Option<Activity>,
    asks: bool,
    known: bool,
    since_output: Option<Duration>,
) -> Activity {
    if let Some(a) = program.or(screen).or(title) {
        return a;
    }
    if asks {
        return Activity::Blocked;
    }
    if known {
        return Activity::Idle;
    }
    match since_output {
        Some(d) if d >= QUIET_AFTER => Activity::Idle,
        _ => Activity::Working,
    }
}

// ---- PTY session ------------------------------------------------------------

/// The environment every pane's program starts with, on top of Cosmo's
/// own: what the terminal is, what it can do, and which inherited
/// variables would mislead the program.
struct PaneEnv {
    /// Always set.
    set: Vec<(&'static str, String)>,
    /// Set unless the environment already has a value (the user's wins).
    fallback: Vec<(&'static str, String)>,
    /// Never passed on.
    strip: &'static [&'static [&'static str]],
}

/// Inherited variables a pane must not see, by why.
const STRIPPED: &[&[&str]] = &[
    // The terminal Cosmo itself was started from (iTerm2, WezTerm, kitty,
    // Windows Terminal) and multiplexers around it (tmux, GNU screen,
    // zellij): programs would talk to that terminal instead of this pane.
    &["ITERM_SESSION_ID", "LC_TERMINAL", "LC_TERMINAL_VERSION", "WEZTERM_PANE", "KITTY_WINDOW_ID", "WT_SESSION"],
    &["TMUX", "TMUX_PANE", "STY", "ZELLIJ", "ZELLIJ_SESSION_NAME", "ZELLIJ_PANE_ID"],
    // Markers coding agents put in the shells they run: Cosmo started from
    // inside one must not make every pane look like that agent's child.
    &["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_MESSAGING_TOKEN", "CODEX_THREAD_ID", "OMPCODE"],
];

impl PaneEnv {
    fn new() -> PaneEnv {
        let mut set = vec![("TERM_PROGRAM", "cosmo".to_owned()), ("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION").to_owned()), ("FORCE_HYPERLINK", "1".to_owned())];
        if !cfg!(windows) {
            set.push(("TERM", "xterm-256color".to_owned()));
            set.push(("COLORTERM", "truecolor".to_owned()));
        }
        // Light or dark, for programs that choose colours at start-up
        // without asking the terminal (OSC 11 is answered by `Vt`).
        set.push(("COLORFGBG", crate::vt::app_theme().colorfgbg().to_owned()));
        let images = if crate::term_settings::get().inline_images { "1" } else { "0" };
        let fallback = vec![
            // fish repaints its prompt on resize itself; Cosmo reflows, so
            // the two together would leave copies of the prompt.
            ("fish_handle_reflow", "0".to_owned()),
            // Claude Code draws images only in terminals it recognises; this
            // tells it whether the pane shows them (Inline Images).
            ("CLAUDE_CODE_FORCE_TERMINAL_IMAGES", images.to_owned()),
        ];
        PaneEnv { set, fallback, strip: STRIPPED }
    }

    fn apply(&self, cmd: &mut CommandBuilder) {
        let present: std::collections::HashSet<String> = cmd.iter_full_env_as_str().map(|(k, _)| k.to_owned()).collect();
        for (key, value) in &self.set {
            cmd.env(key, value);
        }
        for (key, value) in self.fallback.iter().filter(|(k, _)| !present.contains(*k)) {
            cmd.env(key, value);
        }
        for key in self.strip.iter().flat_map(|group| group.iter()) {
            cmd.env_remove(key);
        }
    }
}

/// The grid size the UI last laid a terminal out at (`cols << 16 | rows`).
static LAST_SIZE: AtomicU32 = AtomicU32::new(0);

/// The size to start a new terminal at: the size the UI last gave one, so a
/// new agent starts at its real size. Resizing right after the start makes
/// Windows' ConPTY repaint its screen, which can drop lines from the history.
/// Never smaller than 60×12: the last one laid out may be a narrow pane
/// (a split), and a shell that starts that small says so (PowerShell turns
/// its predictions off under 50×5).
pub fn start_size() -> (u16, u16) {
    match LAST_SIZE.load(Ordering::Relaxed) {
        0 => (120, 36),
        v => (((v >> 16) as u16).max(60), (v as u16).max(12)),
    }
}

struct Shared {
    vt: Vt,
    last_output: Option<Instant>,
    /// A session in the background core: `Some(success)` once its program
    /// ended (a local one asks its child).
    exit: Option<bool>,
    /// The agent's screen rules ([`TermSession::set_agent`]).
    manifest: Option<&'static RuleSet>,
    /// The last status read, kept while the screen says nothing about it
    /// (a `hold` rule: a transcript viewer, a picker).
    last_activity: Activity,
    /// What an agent reported about itself (`pane report-agent`):
    /// the reporting source's state wins over the screen until it releases.
    reports: crate::agent_report::Reports,
    /// The active area as lines, and the generation it was read at: the
    /// status is read several times a second and the screen of an idle
    /// agent does not change.
    lines: Option<(u64, Vec<String>)>,
    /// A kept session whose background core went away (it did not answer
    /// again): its program ended with the core, not by itself.
    lost: bool,
}

impl Shared {
    /// The active area as plain lines ([`Vt::active_lines`]), read again
    /// only when the screen may have changed. `generation` is read under
    /// the lock: output is fed in before the generation moves, so a cached
    /// copy is never older than its number.
    fn active_lines(&mut self, generation: &AtomicU64) -> Vec<String> {
        let generation = generation.load(Ordering::Relaxed);
        if let Some((at, lines)) = &self.lines
            && *at == generation
        {
            return lines.clone();
        }
        let lines = self.vt.active_lines();
        self.lines = Some((generation, lines.clone()));
        lines
    }
}

/// What the signals say at one moment.
struct Reading {
    program: Option<Activity>,
    /// The state an agent reported about itself (already in `program`).
    reported: Option<Activity>,
    /// The screen rules' verdict; `None` without rules or when none matched.
    screen: Option<Activity>,
    title: Option<Activity>,
    has_manifest: bool,
    lines: Vec<String>,
    since: Option<Duration>,
}

/// One agent (or shell) in a PTY: in this process, or in the background
/// core ([`crate::ptyd`]), which keeps it running when the window closes.
pub struct TermSession {
    shared: Arc<Mutex<Shared>>,
    started: Instant,
    /// Bumped whenever the screen may have changed: a view redraws when it moves.
    generation: Arc<AtomicU64>,
    backend: Backend,
}

enum Backend {
    Local(Local),
    /// Owned by the background core; this process shows it.
    Kept(Kept),
}

/// A PTY of this process.
struct Local {
    /// Bytes to the program (typed input, the emulator's replies), written
    /// by the session's own thread: a program that stops reading fills the
    /// PTY, and a write would then block whoever made it (the UI).
    input: mpsc::Sender<Vec<u8>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    child: Arc<Mutex<Box<dyn portable_pty::Child + Send + Sync>>>,
    /// The agent and everything it started: killed together on stop, on
    /// drop and when Cosmo exits (Windows job object, Unix process group).
    tree: Option<Arc<crate::process::ProcessTree>>,
}

struct Kept {
    client: crate::ptyd::Client,
    key: String,
    /// Where its output goes here: detaching removes this one only (another
    /// session here may show the same key by now).
    sink: Arc<dyn crate::ptyd::Sink>,
    /// Its program's process id in the core (from the start or the attach).
    pid: Option<u32>,
}

/// How long a program has after the hangup to end by itself (a shell
/// passes the hangup on to its jobs first) before what is left is killed.
pub(crate) const HANGUP_GRACE: Duration = Duration::from_millis(250);

/// Stop a PTY's program, step one, as closing a terminal window does: a
/// hangup (SIGHUP) to the program and to the terminal's foreground job. A
/// shell passes it on to its jobs, which killing its group outright would
/// never let it do (the jobs run in groups of their own and would keep the
/// terminal open). Returns the foreground job's group for [`kill_rest`],
/// read now, while the program still owns the terminal. Quick: no waiting.
/// Windows has no hangup: [`kill_rest`] does it all.
pub(crate) fn hang_up(child: &mut dyn portable_pty::Child, master: &dyn MasterPty, tree: Option<&crate::process::ProcessTree>) -> Option<i32> {
    #[cfg(unix)]
    {
        let foreground = master.process_group_leader().filter(|g| *g > 0);
        match child.try_wait() {
            // SAFETY: plain syscall; not reaped yet, so the id is still ours.
            Ok(None) => {
                if let Some(pid) = child.process_id().and_then(|p| i32::try_from(p).ok()).filter(|p| *p > 0) {
                    unsafe { libc::kill(pid, libc::SIGHUP) };
                }
            }
            // Gone already: what it left in its group goes now, while the
            // group id is still theirs (`ProcessTree::leader_exited`).
            _ => {
                if let Some(t) = tree {
                    t.leader_exited();
                }
            }
        }
        if let Some(g) = foreground.filter(|g| Some(*g as u32) != child.process_id()) {
            // SAFETY: plain syscall on the terminal's foreground group, read
            // just above.
            unsafe { libc::killpg(g, libc::SIGHUP) };
        }
        foreground
    }
    #[cfg(not(unix))]
    {
        let _ = (child, master, tree);
        None
    }
}

/// Stop a PTY's program, step two, [`HANGUP_GRACE`] after [`hang_up`]:
/// whatever is left is killed: the foreground job found then (unless it is
/// the program's own group), the program's group (`tree`), the program.
/// Quick: no waiting (the caller may hold the session's lock).
pub(crate) fn kill_rest(child: &mut dyn portable_pty::Child, tree: Option<&crate::process::ProcessTree>, foreground: Option<i32>) {
    // No foreground job to find apart on Windows: the job object holds them all.
    #[cfg(not(unix))]
    let _ = foreground;
    #[cfg(unix)]
    if let Some(g) = foreground.filter(|g| Some(*g as u32) != child.process_id()) {
        // SAFETY: plain syscall. The group led the terminal a moment ago;
        // its id stays taken while any of its processes lives.
        unsafe { libc::killpg(g, libc::SIGKILL) };
    }
    if let Some(t) = tree {
        t.kill();
    }
    if matches!(child.try_wait(), Ok(None)) {
        #[cfg(unix)]
        if let Some(pid) = child.process_id().and_then(|p| i32::try_from(p).ok()).filter(|p| *p > 0) {
            // SAFETY: plain syscall; not reaped, so the id is still ours.
            // (portable-pty's own kill would wait for it under our lock.)
            unsafe { libc::kill(pid, libc::SIGKILL) };
        }
        #[cfg(not(unix))]
        let _ = child.kill();
    }
}

/// A started PTY: what the session (here or in the core) reads and writes.
pub(crate) struct Pty {
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn portable_pty::Child + Send + Sync>,
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    pub tree: Option<crate::process::ProcessTree>,
}

/// Start `program` in a new PTY of `cols`×`rows`, with the pane's
/// environment ([`PaneEnv`]) under the caller's `env`.
pub(crate) fn open_pty(program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16) -> Result<Pty> {
    let size = PtySize { rows, cols, pixel_width: 0, pixel_height: 0 };
    let pair = native_pty_system().openpty(size).context("could not open a terminal")?;
    // Resolve through PATH/PATHEXT ourselves: npm puts an extensionless
    // shell script next to the `.cmd` shim on Windows. A known npm shim
    // runs as the `node` + script behind it, so cmd.exe never reads the
    // arguments (see `process::resolve`).
    let resolved = crate::process::resolve(program, env);
    // A batch file Cosmo cannot see through gets its arguments read again
    // by cmd.exe: one it would change (`%VAR%`, `&`, a `"`) is refused,
    // whatever put it there (a message, a saved session id, a path).
    if resolved.batch
        && let Some(arg) = crate::process::unsafe_batch_arg(args)
    {
        anyhow::bail!("refused to start {program}: cmd.exe would read the argument {arg:?} as commands or variables");
    }
    let mut cmd = CommandBuilder::new(&resolved.exe);
    cmd.args(&resolved.prefix);
    cmd.args(args);
    cmd.cwd(cwd);
    PaneEnv::new().apply(&mut cmd);
    for (k, v) in env.iter().chain(&resolved.env) {
        cmd.env(k, v);
    }
    let child = pair.slave.spawn_command(cmd).with_context(|| format!("could not start {program}"))?;
    drop(pair.slave);
    let tree = child.process_id().and_then(crate::process::ProcessTree::contain);
    let reader = pair.master.try_clone_reader()?;
    let writer = pair.master.take_writer()?;
    Ok(Pty { master: pair.master, child, reader, writer, tree })
}

/// Every live session, so [`kill_all`] can end them when the app quits.
fn registry() -> &'static Mutex<Vec<std::sync::Weak<TermSession>>> {
    static REG: std::sync::OnceLock<Mutex<Vec<std::sync::Weak<TermSession>>>> = std::sync::OnceLock::new();
    REG.get_or_init(|| Mutex::new(Vec::new()))
}

/// Terminals whose program still runs, on this computer (running
/// terminal limit counts them).
pub fn live_count() -> usize {
    registry().lock().map(|r| r.iter().filter_map(|w| w.upgrade()).filter(|s| s.try_wait().is_none()).count()).unwrap_or(0)
}

/// Sessions shown here that the background core runs (they keep running
/// when the window closes).
pub fn kept_live_count() -> usize {
    registry().lock().map(|r| r.iter().filter_map(|w| w.upgrade()).filter(|s| s.is_kept() && s.try_wait().is_none()).count()).unwrap_or(0)
}

/// Terminals whose program runs in this process (not in the background
/// core): they end when the app quits.
pub fn local_live_count() -> usize {
    registry().lock().map(|r| r.iter().filter_map(|w| w.upgrade()).filter(|s| !s.is_kept() && s.try_wait().is_none()).count()).unwrap_or(0)
}

/// Kill every terminal of this process and its process tree (call when the
/// app quits). Sessions of the background core keep running
/// ([`quit_completely`] ends them too).
pub fn kill_all() {
    kill_all_now(false);
}

/// The app's terminal theme changed: new terminals start in it, and every
/// live one (agents and plain shells, shown or not) switches now, so its
/// colour queries are answered right and a program that asked for
/// colour-scheme reports (mode 2031) hears about it at once.
pub fn set_theme(theme: &Theme) {
    crate::vt::set_app_theme(theme);
    let sessions: Vec<Arc<TermSession>> =
        registry().lock().map(|r| r.iter().filter_map(|w| w.upgrade()).collect()).unwrap_or_default();
    for s in sessions {
        let replies = s.with(|vt| {
            vt.set_theme(theme);
            vt.take_replies()
        });
        // The core answers for its sessions (it gets the theme below).
        if let (Some(r), Backend::Local(l)) = (replies, &s.backend)
            && !r.is_empty()
        {
            let _ = l.input.send(r);
        }
        s.generation.fetch_add(1, Ordering::Relaxed);
    }
    // Only a connection this process already has (one being made again
    // keeps the theme for when it is back): connecting, to a core that may
    // not answer, would hold up the caller, the UI thread. A connection
    // made later sends the app theme, set above.
    if let Some(c) = BACKGROUND.lock().ok().and_then(|b| b.client.clone()) {
        c.set_theme(theme);
    }
}

impl Drop for TermSession {
    fn drop(&mut self) {
        match &self.backend {
            // Hung up, then killed a moment later off this thread; the
            // process tree goes with its last handle (ProcessTree's drop).
            Backend::Local(_) => {
                if self.try_wait().is_none() {
                    self.kill();
                }
            }
            // Detach: the core keeps it running.
            Backend::Kept(k) => k.client.detach(&k.key, &k.sink),
        }
    }
}

fn new_shared(cols: u16, rows: u16) -> Arc<Mutex<Shared>> {
    let shared = Arc::new(Mutex::new(Shared {
        vt: Vt::new(cols, rows),
        last_output: None,
        exit: None,
        manifest: None,
        last_activity: Activity::Idle,
        reports: Default::default(),
        lines: None,
        lost: false,
    }));
    compress_when_idle(&shared);
    shared
}

/// How often this process's screens are looked at for history to compress.
const COMPRESS_TICK: Duration = Duration::from_millis(500);

/// Every screen this process holds, for [`compress_when_idle`].
fn screens() -> &'static Mutex<Vec<std::sync::Weak<Mutex<Shared>>>> {
    static SCREENS: std::sync::OnceLock<Mutex<Vec<std::sync::Weak<Mutex<Shared>>>>> = std::sync::OnceLock::new();
    SCREENS.get_or_init(|| Mutex::new(Vec::new()))
}

/// Compress `shared`'s history whenever its terminal is left alone
/// ([`Vt::compress_when_idle`]), off the UI thread, while it lives: a
/// kept session's history is in the core too, and a long one takes a
/// tenth of the memory compressed.
fn compress_when_idle(shared: &Arc<Mutex<Shared>>) {
    static STARTED: std::sync::Once = std::sync::Once::new();
    if let Ok(mut all) = screens().lock() {
        all.retain(|w| w.strong_count() > 0);
        all.push(Arc::downgrade(shared));
    }
    STARTED.call_once(|| {
        let _ = std::thread::Builder::new().name("term-compress".into()).spawn(|| {
            loop {
                std::thread::sleep(COMPRESS_TICK);
                let all = screens().lock().map(|all| all.clone()).unwrap_or_default();
                for screen in all.iter().filter_map(std::sync::Weak::upgrade) {
                    if let Ok(mut s) = screen.lock() {
                        s.vt.compress_when_idle();
                    }
                }
            }
        });
    });
}

fn register(session: &Arc<TermSession>) {
    if let Ok(mut r) = registry().lock() {
        r.retain(|w| w.strong_count() > 0);
        r.push(Arc::downgrade(session));
    }
}

/// Where a kept session's output goes: this process's copy of its screen.
/// The core answers the program's queries, so replies here are dropped.
struct KeptSink {
    shared: Arc<Mutex<Shared>>,
    generation: Arc<AtomicU64>,
}

impl crate::ptyd::Sink for KeptSink {
    fn output(&self, bytes: &[u8]) {
        if let Ok(mut s) = self.shared.lock() {
            s.vt.write(bytes);
            s.last_output = Some(Instant::now());
            let _ = s.vt.take_replies();
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    /// The screen whole: on attaching, and again after this process missed
    /// output (it fell behind, or the connection was made again). A
    /// snapshot rebuilds a fresh emulator, so the screen starts over in
    /// one, keeping what the view set (cell size, colours).
    fn snapshot(&self, cols: u16, rows: u16, bytes: &[u8], exited: Option<bool>) {
        if let Ok(mut s) = self.shared.lock() {
            // Until the view lays it out, a cell is taken to be 8×16 pixels.
            let (cell_w, cell_h) = match s.vt.cell_size() {
                (0, _) | (_, 0) => (8, 16),
                size => size,
            };
            let theme = s.vt.theme().clone();
            let mut vt = Vt::new(cols, rows);
            vt.set_theme(&theme);
            vt.resize(cols, rows, cell_w, cell_h);
            s.vt = vt;
            s.vt.write(bytes);
            let _ = s.vt.take_replies();
            let _ = s.vt.take_title_changed();
            // Not fresh output: the screen was already there.
            s.last_output = Instant::now().checked_sub(Duration::from_secs(3600));
            if exited.is_some() {
                s.exit = exited;
            }
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    fn exited(&self, success: bool) {
        if let Ok(mut s) = self.shared.lock() {
            s.exit.get_or_insert(success);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    fn lost(&self) {
        if let Ok(mut s) = self.shared.lock() {
            s.lost = s.exit.is_none();
            s.exit.get_or_insert(false);
        }
        self.generation.fetch_add(1, Ordering::Relaxed);
    }
}

// ---- the background core ----------------------------------------------------

struct Background {
    /// Settings › General "Keep agents running in the background".
    enabled: bool,
    /// The program started as the core (`<app> --pty-daemon`); `None`:
    /// attach to a running core only.
    program: Option<PathBuf>,
    /// The core's folder (tests use their own).
    dir: Option<PathBuf>,
    client: Option<crate::ptyd::Client>,
    /// After a failed start, the next try waits (sessions run here meanwhile).
    retry_at: Option<Instant>,
}

static BACKGROUND: Mutex<Background> = Mutex::new(Background { enabled: false, program: None, dir: None, client: None, retry_at: None });

/// Keep new agents and terminals running in the background core
/// (`program` is the app itself, started as `--pty-daemon`). Off: they
/// run in this process and end with it. Sessions already in the core stay
/// there either way.
pub fn set_background(enabled: bool, program: Option<PathBuf>) {
    if let Ok(mut b) = BACKGROUND.lock() {
        b.enabled = enabled;
        if program.is_some() {
            b.program = program;
        }
        b.retry_at = None;
    }
}

/// Use the core in `dir` instead of `<config dir>/ptyd` (tests).
pub fn set_background_dir(dir: &Path) {
    if let Ok(mut b) = BACKGROUND.lock() {
        b.dir = Some(dir.to_path_buf());
        b.client = None;
    }
}

/// Whether new sessions go to the background core.
pub fn background_enabled() -> bool {
    BACKGROUND.lock().is_ok_and(|b| b.enabled)
}

/// The core's client: connected now, or (`start`) the core started first
/// when background mode is on.
fn background_client(start: bool) -> Option<crate::ptyd::Client> {
    // Connecting (or starting the core) happens outside the lock: the UI
    // asks `background_attached` meanwhile.
    let (dir, program) = {
        let mut b = BACKGROUND.lock().ok()?;
        if let Some(c) = b.client.as_ref().filter(|c| c.alive()) {
            return Some(c.clone());
        }
        b.client = None;
        let may_start = start && b.enabled && b.retry_at.is_none_or(|t| Instant::now() >= t);
        (b.dir.clone().unwrap_or_else(crate::ptyd::default_dir), b.program.clone().filter(|_| may_start))
    };
    // One start at a time in this process (the warm-up and a first
    // terminal may ask together).
    static STARTING: Mutex<()> = Mutex::new(());
    let _one = program.is_some().then(|| STARTING.lock());
    let client = match crate::ptyd::Client::connect(&dir) {
        Ok(c) => c,
        Err(_) => {
            let program = program?;
            match crate::ptyd::Client::start(&dir, &program) {
                Ok(c) => c,
                Err(e) => {
                    crate::store::log_warn(&format!("background core: {e:#} (sessions run in the app)"));
                    if let Ok(mut b) = BACKGROUND.lock() {
                        b.retry_at = Some(Instant::now() + Duration::from_secs(60));
                    }
                    return None;
                }
            }
        }
    };
    let mut b = BACKGROUND.lock().ok()?;
    // Another thread got there first: one connection per process.
    if let Some(c) = b.client.as_ref().filter(|c| c.alive()) {
        return Some(c.clone());
    }
    client.set_theme(&crate::vt::app_theme());
    b.client = Some(client.clone());
    Some(client)
}

/// Start (or attach to) the background core ahead of the first session,
/// off the UI thread.
pub fn warm_background() {
    if background_enabled() {
        std::thread::spawn(|| {
            background_client(true);
        });
    }
}

/// Whether the background core is running and this process is attached.
pub fn background_attached() -> bool {
    BACKGROUND.lock().is_ok_and(|b| b.client.as_ref().is_some_and(|c| c.alive()))
}

/// Start a session that keeps running when the window closes: in the
/// background core under `key` (a run's or terminal's id) when background
/// mode is on and the core is there, else in this process. `meta` notes
/// what it is (its workspace, kind) for listings; `history` is a saved
/// screen shown above what the program prints (see [`TermSession::preload`]).
#[allow(clippy::too_many_arguments)]
pub fn spawn_kept(key: &str, meta: serde_json::Value, program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16, history: &[u8]) -> Result<Arc<TermSession>> {
    if let Some(client) = background_client(true) {
        let shared = new_shared(cols, rows);
        if let Ok(mut s) = shared.lock() {
            preload_vt(&mut s.vt, history);
        }
        let generation = Arc::new(AtomicU64::new(1));
        let sink: Arc<dyn crate::ptyd::Sink> = Arc::new(KeptSink { shared: shared.clone(), generation: generation.clone() });
        // The core keeps the saved screen too: it comes back whole with
        // every attach (a reconnect, the next start).
        let pid = client.spawn_with_history(key, program, args, cwd, env, cols, rows, meta, history, sink.clone())?;
        let session = Arc::new(TermSession { shared, started: Instant::now(), generation, backend: Backend::Kept(Kept { client, key: key.to_string(), sink, pid }) });
        register(&session);
        return Ok(session);
    }
    TermSession::spawn_with(program, args, cwd, env, cols, rows, history)
}

/// Saved screen history first on a new terminal's screen; nothing reaches
/// the program, whose own modes start fresh below it. The core does the
/// same with the history a kept session starts with.
pub(crate) fn preload_vt(vt: &mut Vt, bytes: &[u8]) {
    if bytes.is_empty() {
        return;
    }
    vt.write(bytes);
    vt.reset_input_modes();
    vt.write(b"\x1b[0m\r\n");
    let _ = vt.take_replies();
    let _ = vt.take_title_changed();
}

/// The session `key` the background core still has (running, or ended
/// while no window was attached): attached again, its screen as it is.
/// `None` when there is no core or it has no such session.
pub fn attach_kept(key: &str) -> Option<Arc<TermSession>> {
    let client = background_client(false)?;
    let (shared, generation, sink) = kept_parts();
    let attached = client.attach_info(key, sink.clone()).ok()?;
    let session = Arc::new(TermSession { shared, started: Instant::now(), generation, backend: Backend::Kept(Kept { client, key: key.to_string(), sink, pid: attached.pid }) });
    register(&session);
    Some(session)
}

/// [`attach_kept`] without waiting for the screen: `info` is the session
/// as [`kept_sessions`] listed it (one listing serves a whole workspace).
/// Returns at once; the screen comes in from the core's own thread a
/// moment later (until then the terminal is empty). Should the session be
/// gone by then, it reads as ended with the core ([`TermSession::lost`]).
pub fn attach_kept_listed(info: &crate::ptyd::SessionInfo) -> Option<Arc<TermSession>> {
    let client = background_client(false)?;
    let (shared, generation, sink) = kept_parts();
    if let Ok(mut s) = shared.lock() {
        s.exit = info.exited;
    }
    client.attach_soon(&info.key, sink.clone());
    let session = Arc::new(TermSession { shared, started: Instant::now(), generation, backend: Backend::Kept(Kept { client, key: info.key.clone(), sink, pid: info.pid }) });
    register(&session);
    Some(session)
}

/// A kept session's screen, its generation and the sink that feeds them.
fn kept_parts() -> (Arc<Mutex<Shared>>, Arc<AtomicU64>, Arc<dyn crate::ptyd::Sink>) {
    let (cols, rows) = start_size();
    let shared = new_shared(cols, rows);
    let generation = Arc::new(AtomicU64::new(1));
    let sink: Arc<dyn crate::ptyd::Sink> = Arc::new(KeptSink { shared: shared.clone(), generation: generation.clone() });
    (shared, generation, sink)
}

/// The sessions the background core runs (an empty list without a core).
pub fn kept_sessions() -> Vec<crate::ptyd::SessionInfo> {
    background_client(false).and_then(|c| c.list().ok()).unwrap_or_default()
}

/// "Quit Completely": every session ends, in this process and in
/// the background core, and the core stops.
pub fn quit_completely() {
    kill_all_now(true);
    if let Some(c) = background_client(false) {
        let _ = c.shutdown();
    }
    if let Ok(mut b) = BACKGROUND.lock() {
        b.client = None;
    }
}

/// Stop the agent or shell of every session; `kept` too: also those of the
/// background core (the core stops them). The app is quitting: the ones
/// here all hang up together and what is left is killed before this
/// returns (no thread would outlive the process).
fn kill_all_now(kept: bool) {
    let sessions: Vec<Arc<TermSession>> =
        registry().lock().map(|r| r.iter().filter_map(|w| w.upgrade()).collect()).unwrap_or_default();
    let mut hung = Vec::new();
    for s in sessions.iter().filter(|s| kept || !s.is_kept()) {
        match &s.backend {
            Backend::Local(l) => hung.push((l, l.hang_up())),
            Backend::Kept(_) => s.kill(),
        }
    }
    if !hung.is_empty() {
        std::thread::sleep(HANGUP_GRACE);
    }
    for (l, foreground) in hung {
        l.kill_rest(foreground);
    }
}

impl Local {
    fn hang_up(&self) -> Option<i32> {
        let (Ok(mut c), Ok(m)) = (self.child.lock(), self.master.lock()) else { return None };
        hang_up(&mut **c, &**m, self.tree.as_deref())
    }

    fn kill_rest(&self, foreground: Option<i32>) {
        if let Ok(mut c) = self.child.lock() {
            kill_rest(&mut **c, self.tree.as_deref(), foreground);
        }
    }
}

impl TermSession {
    /// Start `program` in a new PTY of `cols`×`rows`, in this process (it
    /// ends with the app; [`spawn_kept`] for one that keeps running).
    pub fn spawn(program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16) -> Result<Arc<TermSession>> {
        Self::spawn_with(program, args, cwd, env, cols, rows, &[])
    }

    fn spawn_with(program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16, history: &[u8]) -> Result<Arc<TermSession>> {
        let pty = open_pty(program, args, cwd, env, cols, rows)?;
        let mut reader = pty.reader;
        let (input, input_rx) = mpsc::channel::<Vec<u8>>();
        let mut writer = pty.writer;
        std::thread::Builder::new().name("pty-input".into()).spawn(move || {
            for bytes in input_rx {
                if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                    break;
                }
            }
        })?;
        let shared = new_shared(cols, rows);
        if let Ok(mut s) = shared.lock() {
            preload_vt(&mut s.vt, history);
        }
        let generation = Arc::new(AtomicU64::new(1));
        let replies_to = input.clone();
        let session = Arc::new(TermSession {
            shared: shared.clone(),
            started: Instant::now(),
            generation: generation.clone(),
            backend: Backend::Local(Local { input, master: Arc::new(Mutex::new(pty.master)), child: Arc::new(Mutex::new(pty.child)), tree: pty.tree.map(Arc::new) }),
        });
        register(&session);
        // Only a weak hold on the screen: it goes with the session, even
        // while a process the program started (one that ignored the hangup)
        // keeps the terminal open and this read waiting.
        let shared = Arc::downgrade(&shared);
        std::thread::Builder::new().name("pty-output".into()).spawn(move || {
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let Some(shared) = shared.upgrade() else { break };
                let replies = match shared.lock() {
                    Ok(mut s) => {
                        s.vt.write(&buf[..n]);
                        s.last_output = Some(Instant::now());
                        s.vt.take_replies()
                    }
                    Err(_) => break,
                };
                generation.fetch_add(1, Ordering::Relaxed);
                if !replies.is_empty() {
                    let _ = replies_to.send(replies);
                }
            }
        })?;
        Ok(session)
    }

    /// Run `f` on the terminal emulator (frames, selection, scrollback,
    /// encoding input). `None` only if a panic poisoned it.
    pub fn with<R>(&self, f: impl FnOnce(&mut Vt) -> R) -> Option<R> {
        self.shared.lock().ok().map(|mut s| f(&mut s.vt))
    }

    /// Changes whenever output arrived or the grid was resized: a view
    /// redraws when it moves (its own changes it redraws itself).
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    /// Raw bytes to the program (queued: never waits for it to read).
    pub fn write(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        match &self.backend {
            Backend::Local(l) => {
                let _ = l.input.send(bytes.to_vec());
            }
            Backend::Kept(k) => k.client.input(&k.key, bytes),
        }
    }

    /// Whether the background core runs it (it keeps running when the
    /// window closes).
    pub fn is_kept(&self) -> bool {
        matches!(self.backend, Backend::Kept(_))
    }

    /// The program's process id, when known (a kept session's runs in the
    /// core, which said so when it started or was attached).
    pub fn pid(&self) -> Option<u32> {
        match &self.backend {
            Backend::Local(l) => l.child.lock().ok().and_then(|c| c.process_id()),
            Backend::Kept(k) => k.pid,
        }
    }

    /// Show `bytes` (saved screen history) on the screen; nothing reaches
    /// the program (pane history replay into a new shell).
    pub fn preload(&self, bytes: &[u8]) {
        self.with(|vt| preload_vt(vt, bytes));
        self.generation.fetch_add(1, Ordering::Relaxed);
    }

    /// Input the user typed: jumps back to the live screen, like any terminal.
    pub fn input(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.with(|vt| {
            vt.clear_selection();
            vt.scroll_to_bottom();
        });
        self.write(bytes);
    }

    /// Paste text, bracketed when the agent asked for it.
    pub fn paste(&self, text: &str) {
        let bytes = self.with(|vt| vt.encode_paste(text)).unwrap_or_default();
        self.input(&bytes);
    }

    pub fn app_cursor(&self) -> bool {
        self.with(|vt| vt.app_cursor()).unwrap_or(false)
    }

    /// Resize to `cols`×`rows` cells of `cell_w`×`cell_h` pixels.
    pub fn resize_px(&self, cols: u16, rows: u16, cell_w: u32, cell_h: u32) {
        let (cols, rows) = (cols.max(20), rows.max(5));
        LAST_SIZE.store((cols as u32) << 16 | rows as u32, Ordering::Relaxed);
        // A new cell size counts too: images are sized in pixels, and the
        // core's emulator must place them as this one does.
        let changed = self.with(|vt| {
            let before = (vt.size(), vt.cell_size());
            vt.resize(cols, rows, cell_w, cell_h);
            before != (vt.size(), vt.cell_size())
        });
        if changed == Some(true) {
            // Text reflowed: redraw even before the program answers SIGWINCH.
            self.generation.fetch_add(1, Ordering::Relaxed);
            match &self.backend {
                Backend::Local(l) => {
                    if let Ok(m) = l.master.lock() {
                        let px = |cells: u16, cell: u32| (cells as u32 * cell).min(u16::MAX as u32) as u16;
                        let _ = m.resize(PtySize { rows, cols, pixel_width: px(cols, cell_w), pixel_height: px(rows, cell_h) });
                    }
                }
                Backend::Kept(k) => k.client.resize(&k.key, cols, rows, cell_w, cell_h),
            }
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        self.resize_px(cols, rows, 8, 16);
    }

    /// Stop the agent and everything it started. Returns at once: the
    /// program is hung up now and what is left killed a moment later
    /// ([`hang_up`]); a kept session's core does the same.
    pub fn kill(&self) {
        match &self.backend {
            Backend::Local(l) => {
                let foreground = l.hang_up();
                let (child, tree) = (l.child.clone(), l.tree.clone());
                let _ = std::thread::Builder::new().name("pty-kill".into()).spawn(move || {
                    std::thread::sleep(HANGUP_GRACE);
                    if let Ok(mut c) = child.lock() {
                        kill_rest(&mut **c, tree.as_deref(), foreground);
                    }
                });
            }
            Backend::Kept(k) => k.client.kill_soon(&k.key),
        }
    }

    /// The session's program ended for good: a kept one leaves the core.
    pub fn forget(&self) {
        if let Backend::Kept(k) = &self.backend {
            k.client.forget(&k.key);
        }
    }

    /// Type `text` as a message: pasted (bracketed when the agent asked for
    /// it, so newlines do not send early), then Enter a moment later so the
    /// agent's UI has taken the paste. Returns at once.
    pub fn send_message(self: &Arc<Self>, text: &str) {
        let me = self.clone();
        let text = text.replace("\r\n", "\n");
        std::thread::spawn(move || {
            me.paste(&text);
            std::thread::sleep(Duration::from_millis(120));
            me.write(b"\r");
        });
    }

    /// `Some(success)` once the process has exited. A kept session's
    /// program has exited when the core says so, or when the core itself
    /// went away (see [`Self::lost`]); a connection that dropped and came
    /// back is no exit.
    pub fn try_wait(&self) -> Option<bool> {
        let l = match &self.backend {
            Backend::Local(l) => l,
            Backend::Kept(_) => return self.shared.lock().ok()?.exit,
        };
        let mut c = l.child.lock().ok()?;
        let ok = c.try_wait().ok().flatten().map(|s| s.success())?;
        // Unix: its group is signalled now, never later, when its id may
        // belong to another process (`ProcessTree::leader_exited`).
        if let Some(t) = &l.tree {
            t.leader_exited();
        }
        Some(ok)
    }

    /// The viewport to draw, in `theme`'s colours.
    pub fn frame(&self, theme: &Theme) -> Frame {
        self.with(|vt| {
            vt.set_theme(theme);
            vt.frame()
        })
        .unwrap_or_default()
    }

    /// Whether this kept session ended because its background core went
    /// away (crashed, was killed) rather than its program exiting: the
    /// terminal may start over (its screen is still here).
    pub fn lost(&self) -> bool {
        self.shared.lock().is_ok_and(|s| s.lost)
    }

    /// Change the screen with `f` (clear, reset) and redraw: what reads the
    /// screen sees the change before the program prints again.
    pub fn edit<R>(&self, f: impl FnOnce(&mut Vt) -> R) -> Option<R> {
        let r = self.with(f);
        self.generation.fetch_add(1, Ordering::Relaxed);
        r
    }

    /// The live screen as plain lines (trailing blanks trimmed).
    pub fn lines(&self) -> Vec<String> {
        self.shared.lock().map(|mut s| s.active_lines(&self.generation)).unwrap_or_default()
    }

    /// Whether a composer of Codex's kind (a line starting with `›`) is on
    /// screen.
    pub fn shows_composer(&self) -> bool {
        self.lines().iter().any(|l| is_composer_line(l))
    }

    pub fn title(&self) -> String {
        self.with(|vt| vt.title()).unwrap_or_default()
    }

    /// Time since the last output; `None` before any output.
    pub fn quiet_for(&self) -> Option<Duration> {
        self.shared.lock().ok()?.last_output.map(|t| t.elapsed())
    }

    pub fn age(&self) -> Duration {
        self.started.elapsed()
    }

    /// Read the agent's screen with the rules for `agent_id` (a catalogue
    /// id, `AgentSpec::id`), when Cosmo has screen rules for that agent.
    /// Without one (and for plain shells) the generic signals decide.
    pub fn set_agent(&self, agent_id: &str) {
        if let Ok(mut s) = self.shared.lock() {
            s.manifest = detect::for_agent(agent_id);
        }
    }

    /// Read the screen with `manifest` (a hand-started agent's, found in a
    /// shell's foreground), or with none again.
    pub fn set_manifest(&self, manifest: Option<&'static RuleSet>) {
        if let Ok(mut s) = self.shared.lock() {
            s.manifest = manifest;
        }
    }

    /// A copy of the agent's own reports ([`crate::agent_report`]).
    pub fn reports(&self) -> crate::agent_report::Reports {
        self.shared.lock().map(|s| s.reports.clone()).unwrap_or_default()
    }

    /// Change the agent's own reports (the view redraws).
    pub fn with_reports<R>(&self, f: impl FnOnce(&mut crate::agent_report::Reports) -> R) -> Option<R> {
        let r = self.shared.lock().ok().map(|mut s| f(&mut s.reports));
        self.generation.fetch_add(1, Ordering::Relaxed);
        r
    }

    /// Why the terminal reads as it does (`agent explain`): the screen
    /// rules' verdict for `label` with every rule checked, plus which of
    /// Cosmo's signals decided (`decided_by`): the agent's own report, its
    /// program status (OSC 7501), the screen rules, the title, a prompt on
    /// screen, the known-agent fallback or the output's age.
    pub fn explain(&self, label: &str) -> serde_json::Value {
        let (screen, title, report) = {
            let Ok(mut s) = self.shared.lock() else { return serde_json::Value::Null };
            (s.active_lines(&self.generation).join("\n"), s.vt.title(), s.reports.authority().cloned())
        };
        let mut e = detect::explain(label, detect::Screen { text: &screen, title: &title, progress: "" });
        let decided_by = match self.read() {
            Some(r) if r.reported.is_some() => "agent report",
            Some(r) if r.program.is_some() => "program status",
            Some(r) if r.screen.is_some() => "screen rules",
            Some(r) if r.title.is_some() => "window title",
            Some(r) if !r.has_manifest && screen_asks(&r.lines) => "prompt on screen",
            Some(r) if r.has_manifest => "known agent at rest",
            _ => "output age",
        };
        e["decided_by"] = decided_by.into();
        if let Some(a) = report {
            e["verdict"] = a.state.label().into();
            e["screen_skipped"] = "an integration reports this agent's state".into();
            e["report"] = serde_json::json!({ "source": a.source, "agent": a.agent, "state": a.state.label(), "message": a.message, "session": a.session_id });
        }
        e
    }

    fn read(&self) -> Option<Reading> {
        // Copy what the rules read, then match outside the lock (the
        // reader thread feeds the emulator under it).
        let (program, title_text, lines, manifest, last, since, reported) = {
            let mut s = self.shared.lock().ok()?;
            let since = s.last_output.map(|t| t.elapsed());
            let reported = s.reports.authority().and_then(|a| match a.state {
                crate::agent_report::ReportState::Working => Some(Activity::Working),
                crate::agent_report::ReportState::Blocked => Some(Activity::Blocked),
                crate::agent_report::ReportState::Idle => Some(Activity::Idle),
                crate::agent_report::ReportState::Unknown => None,
            });
            // An override reloaded since the manifest was picked reads now.
            let lines = s.active_lines(&self.generation);
            (s.vt.program_status().map(Activity::from), s.vt.title(), lines, s.manifest.map(detect::latest), s.last_activity, since, reported)
        };
        let screen = manifest.and_then(|m| {
            let text = lines.join("\n");
            let d = m.read(detect::Screen { text: &text, title: &title_text, progress: "" })?;
            match d.state {
                _ if d.hold => Some(last),
                detect::State::Working => Some(Activity::Working),
                detect::State::Blocked => Some(Activity::Blocked),
                detect::State::Idle => Some(Activity::Idle),
                detect::State::Unknown => None,
            }
        });
        // A self-report is the program's own word, like OSC 7501.
        Some(Reading { program: reported.or(program), screen, title: title_activity(&title_text), has_manifest: manifest.is_some(), lines, since, reported })
    }

    /// What the agent is doing now.
    pub fn activity(&self) -> Activity {
        self.reading().0
    }

    /// What the agent is doing now, and whether its screen shows it (its
    /// program status, a manifest rule, the title, a prompt) rather than
    /// the fallback (no sign of anything, output age).
    pub fn reading(&self) -> (Activity, bool) {
        let Some(r) = self.read() else { return (Activity::Idle, false) };
        let asks = !r.has_manifest && r.program.is_none() && r.title.is_none() && screen_asks(&r.lines);
        let shown = asks || r.program.or(r.screen).or(r.title).is_some();
        let a = decide(r.program, r.screen, r.title, asks, r.has_manifest, r.since);
        if let Ok(mut s) = self.shared.lock() {
            s.last_activity = a;
        }
        (a, shown)
    }

    /// Whether a prompt or menu on screen would take typed input: the
    /// agent is blocked, or — while starting, before the agent's rules have
    /// said anything — the generic patterns see a dialog (a sign-in or
    /// folder-trust menu the manifest does not know). Used before typing the
    /// first prompt and to decide when a starting agent is ready.
    pub fn asks(&self) -> bool {
        let Some(r) = self.read() else { return false };
        if r.program == Some(Activity::Blocked) || r.screen == Some(Activity::Blocked) {
            return true;
        }
        if r.program.is_some() || r.screen.is_some() {
            return false;
        }
        r.title == Some(Activity::Blocked) || screen_asks(&r.lines)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// This process's copy of a screen compresses its history once the
    /// terminal is left alone; it reads back unchanged.
    #[test]
    fn quiet_screens_compress_their_history() {
        let (program, args): (&str, Vec<String>) = if cfg!(windows) { ("cmd.exe", vec!["/q".into()]) } else { ("/bin/sh", vec![]) };
        let t = TermSession::spawn(program, &args, &std::env::temp_dir(), &[], 100, 30).unwrap();
        let mut history = String::new();
        for i in 0..4000 {
            history.push_str(&format!("kept line {i} padded with some words to fill the row\r\n"));
        }
        t.preload(history.as_bytes());
        if !t.with(|vt| vt.memory().compressible).unwrap_or(false) {
            t.kill();
            return;
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        while t.with(|vt| vt.memory().compressed).unwrap_or(0) == 0 {
            assert!(Instant::now() < deadline, "never compressed");
            std::thread::sleep(Duration::from_millis(50));
        }
        let text = t.with(|vt| vt.history_text()).unwrap_or_default();
        assert!(text.contains("kept line 0 padded") && text.contains("kept line 3999 padded"));
        t.kill();
    }

    #[test]
    fn titles_and_heuristics() {
        assert_eq!(title_activity("⠋ Claude Code"), Some(Activity::Working));
        assert_eq!(title_activity("✳ Claude Code"), Some(Activity::Idle));
        assert_eq!(title_activity("✋ Gemini"), Some(Activity::Blocked));
        assert_eq!(title_activity("Action Required"), Some(Activity::Blocked));
        assert_eq!(title_activity("~/src/cosmo"), None);
        assert_eq!(title_activity("ready-made"), None);
        // The more urgent signal wins; marks beat words.
        assert_eq!(title_activity("✋ ⠙ Gemini"), Some(Activity::Blocked));
        assert_eq!(title_activity("◇ Ready (cosmo)"), Some(Activity::Idle));
        assert_eq!(title_activity("◐ done soon"), Some(Activity::Working));
        assert_eq!(title_activity("Done, waiting for you"), Some(Activity::Blocked));
        assert_eq!(title_activity("codex: thinking…"), Some(Activity::Working));
        assert_eq!(title_activity("src/done.rs"), None);

        // Program status beats the manifest, the manifest the title; then a
        // prompt on screen; then output age.
        assert_eq!(decide(Some(Activity::Idle), None, Some(Activity::Working), false, false, None), Activity::Idle);
        assert_eq!(decide(None, Some(Activity::Working), Some(Activity::Idle), true, false, None), Activity::Working);
        assert_eq!(decide(None, None, None, true, false, Some(Duration::from_secs(9))), Activity::Blocked);
        assert_eq!(decide(None, None, None, false, false, Some(Duration::from_millis(200))), Activity::Working);
        assert_eq!(decide(None, None, None, false, false, Some(Duration::from_secs(9))), Activity::Idle);
        assert!(screen_asks(&["Edit main.rs?".into(), "Do you want to make this edit?".into(), "".into()]));
        // Claude's folder-trust dialog and a numbered menu; a normal prompt is not one.
        assert!(screen_asks(&[" ❯ No, exit".into(), "   Yes, I trust this folder".into(), "".into(), " Enter to confirm · Esc to cancel".into()]));
        assert!(screen_asks(&["› 1. Yes, allow".into(), "  2. No, ask me".into()]));
        assert!(!screen_asks(&["> 1. fix the bug".into(), "  ? for shortcuts".into()]));
        // Gemini's and Antigravity's working footer is not a question.
        assert!(!screen_asks(&["⠙ Thinking".into(), "──────".into(), "> ".into(), "──────".into(), "  esc to cancel".into()]));
    }

    #[test]
    fn codex_composer_is_told_from_its_menus() {
        assert!(is_composer_line("›"));
        assert!(is_composer_line("› Ask Codex to do anything"));
        assert!(is_composer_line("  › fix the bug"));
        // A menu's cursor, a quote and other text are not the composer.
        assert!(!is_composer_line("› 1. Yes, allow"));
        assert!(!is_composer_line("  › 2. No, ask me"));
        assert!(!is_composer_line("›› nested"));
        assert!(!is_composer_line("> fix the bug"));
    }

    /// A batch file is never started with an argument cmd.exe would read
    /// as commands or variables.
    #[cfg(windows)]
    #[test]
    fn batch_files_are_refused_unsafe_arguments() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-term-bat"));
        std::fs::create_dir_all(&dir).unwrap();
        let bat = dir.join("agent.cmd");
        std::fs::write(&bat, "@echo off\r\necho %*\r\n").unwrap();
        let program = bat.display().to_string();
        let refused = TermSession::spawn(&program, &["--resume".into(), "x&calc".into()], &dir, &[], 80, 24);
        assert!(refused.is_err_and(|e| e.to_string().contains("refused")));
        let started = TermSession::spawn(&program, &["--resume".into(), "27000edd-8c7b".into()], &dir, &[], 80, 24).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while started.try_wait().is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        drop(started);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Through Windows' ConPTY a console program sees Shift+Enter with its
    /// Shift and a lone Escape as Escape (win32-input-mode, which ConPTY
    /// asks for at start).
    #[cfg(windows)]
    #[test]
    fn conpty_gets_enter_modifiers_and_a_lone_escape() {
        use crate::vt::Mods;
        let dir = std::env::temp_dir();
        let script = "$k=[Console]::ReadKey($true); Write-Host \"K1=$($k.Key)/$($k.Modifiers)\"; $k=[Console]::ReadKey($true); Write-Host \"K2=$($k.Key)/$($k.Modifiers)\"";
        let args: Vec<String> = ["-NoLogo", "-NoProfile", "-Command", script].map(String::from).to_vec();
        let s = TermSession::spawn("powershell.exe", &args, &dir, &[], 80, 24).unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        // ConPTY's start-up request arrives with its first output. Older
        // ConPTYs (Windows Server 2022, Windows 10) never ask for
        // win32-input-mode; keys then go as plain VT and this case does not
        // apply.
        let asked = Instant::now() + Duration::from_secs(8);
        while !s.with(|vt| vt.win32_input()).unwrap_or(false) && Instant::now() < asked {
            std::thread::sleep(Duration::from_millis(50));
        }
        if !s.with(|vt| vt.win32_input()).unwrap_or(false) {
            eprintln!("skipped: this ConPTY does not ask for win32-input-mode");
            return;
        }
        std::thread::sleep(Duration::from_millis(1500));
        let shift_enter = s.with(|vt| vt.encode_key("enter", None, Mods { shift: true, ..Mods::default() })).unwrap();
        s.input(&shift_enter);
        std::thread::sleep(Duration::from_millis(300));
        let escape = s.with(|vt| vt.encode_key("escape", None, Mods::default())).unwrap();
        s.input(&escape);
        let text = || s.lines().join("\n");
        while !text().contains("K2=") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let out = text();
        assert!(out.contains("K1=Enter/Shift"), "{out}");
        assert!(out.contains("K2=Escape/0"), "{out}");
    }

    #[test]
    fn known_agent_without_signs_is_idle() {
        // Claude repaints its status line while idle at its prompt: with a
        // manifest and no rule or title saying work, that output is not work.
        assert_eq!(decide(None, None, None, false, true, Some(Duration::from_millis(200))), Activity::Idle);
        assert_eq!(decide(None, None, None, false, true, None), Activity::Idle);
        // Its working signs still count.
        assert_eq!(decide(None, None, Some(Activity::Working), false, true, Some(Duration::from_secs(9))), Activity::Working);
        assert_eq!(decide(None, Some(Activity::Working), None, false, true, Some(Duration::from_secs(9))), Activity::Working);
    }

    #[test]
    fn dropped_paths_are_quoted_for_the_shell() {
        let p = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(quote_paths(&p(&["/work/a.png"]), false).as_deref(), Some("/work/a.png "));
        assert_eq!(quote_paths(&p(&["/work/O'Brien notes.txt", "/b"]), false).as_deref(), Some("'/work/O'\\''Brien notes.txt' /b "));
        assert_eq!(quote_paths(&p(&[r"C:\Users\me\shot 1.png"]), true).as_deref(), Some(r"'C:\Users\me\shot 1.png' "));
        assert_eq!(quote_paths(&p(&[r"C:\it's.txt"]), true).as_deref(), Some(r"'C:\it''s.txt' "));
        // PowerShell's typographic quotes end a quoted string too: a name
        // with one must not break out and run what follows.
        let evil = "C:\\x\u{2019}; calc; \u{2018}.png";
        assert_eq!(quote_paths(&p(&[evil]), true).as_deref(), Some("'C:\\x\u{2019}\u{2019}; calc; \u{2018}\u{2018}.png' "));
        for q in ['\u{201a}', '\u{201b}'] {
            let name = format!("a{q}b");
            assert_eq!(quote_paths(&[name], true), Some(format!("'a{q}{q}b' ")));
        }
        // POSIX shells quote only with ': typographic quotes are plain text there.
        assert_eq!(quote_paths(&p(&["/x\u{2019}y"]), false).as_deref(), Some("'/x\u{2019}y' "));
        assert_eq!(quote_paths(&p(&["a\nrm -rf /"]), false), None);
        assert_eq!(quote_paths(&[], false), None);
    }

    #[test]
    fn panes_say_who_draws_them_and_drop_outer_markers() {
        let mut cmd = CommandBuilder::new("sh");
        cmd.env("CLAUDECODE", "1");
        cmd.env("TMUX", "/tmp/tmux-1/default,1,0");
        cmd.env("WT_SESSION", "x");
        cmd.env("KEEP", "yes");
        PaneEnv::new().apply(&mut cmd);
        assert_eq!(cmd.get_env("TERM_PROGRAM").and_then(|v| v.to_str()), Some("cosmo"));
        assert_eq!(cmd.get_env("FORCE_HYPERLINK").and_then(|v| v.to_str()), Some("1"));
        assert_eq!(cmd.get_env("fish_handle_reflow").and_then(|v| v.to_str()), Some("0"));
        assert!(cmd.get_env("CLAUDECODE").is_none() && cmd.get_env("TMUX").is_none() && cmd.get_env("WT_SESSION").is_none());
        assert!(cmd.get_env("COLORFGBG").is_some());
        assert!(cmd.get_env("CLAUDE_CODE_FORCE_TERMINAL_IMAGES").is_some());
        assert_eq!(cmd.get_env("KEEP").and_then(|v| v.to_str()), Some("yes"));
        let mut own = CommandBuilder::new("fish");
        own.env("fish_handle_reflow", "1");
        PaneEnv::new().apply(&mut own);
        assert_eq!(own.get_env("fish_handle_reflow").and_then(|v| v.to_str()), Some("1"), "a user's value stays");
    }

    #[test]
    fn program_states_map_to_activity() {
        assert_eq!(Activity::from(ProgramState::Blocked), Activity::Blocked);
        assert_eq!(Activity::from(ProgramState::Done), Activity::Idle);
        assert_eq!(Activity::from(ProgramState::Working), Activity::Working);
    }
}
