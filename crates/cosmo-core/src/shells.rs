//! Plain shell terminals in a workspace, next to the agent sessions. Each one is the user's own shell in a real PTY ([`TermSession`]),
//! started in the workspace or one of its worktrees.
//!
//! The policy:
//! - the shell is `$SHELL` (then `/bin/sh`) on Unix, a login shell on macOS;
//!   on Windows the first `pwsh.exe` on PATH (PowerShell 7), else the inbox
//!   `powershell.exe`; Settings › Terminal picks another (list:
//!   PowerShell, Command Prompt, WSL, a custom shell with arguments) and the
//!   login-shell mode (`terminal.shell_mode`);
//! - a terminal can carry a name the user gave it (pane rename,
//!   Tab rename), shown instead of "Terminal N";
//! - a shell that exits closes its terminal; closing a terminal kills the
//!   shell and everything it started;
//! - shells run in the background core ([`crate::ptyd`], server)
//!   when background mode is on: closing the window leaves them running and
//!   the next start attaches to them again, screen and all;
//! - the list survives a restart: a terminal whose shell is gone (background
//!   mode off, the core stopped, a reboot) comes back as a new shell in its
//!   saved folder, showing the screen it had when the history setting is on
//!   (opt-in pane history). A folder that is gone keeps the terminal
//!   with an error until it is closed;
//! - shells start off the UI thread (the workspace's secrets can take
//!   seconds, the background core may have to start): a terminal is listed
//!   at once as starting ([`Shells::starting`]) and gets its shell, or its
//!   error, on a later [`Shells::tick`]. What is typed into it meanwhile
//!   ([`Shells::input`] and the like) waits and goes in once it runs.
//!   A workspace restored in the background ([`Shells::restore_waiting`])
//!   attaches the shells the background core still runs; the others start
//!   when it is first shown ([`Shells::wake_all`]) or something needs one.
//!
//! Terminals can be split (panes, "Split terminal right /
//! down"): a split opens a new shell in the same folder beside the focused
//! one, and the terminals split together form one layout ([`Pane`]). Each
//! terminal still has its own entry; a terminal opened on its own is a
//! layout of one.
//!
//! The list lives in `.cosmo/runs/terminals.json` and the layouts in
//! `.cosmo/runs/terminal-panes.json` (runtime, git-ignored).

use crate::panes::{Axis, Pane};
use crate::term_settings::ShellChoice;
use crate::store::Store;
use crate::term::{self, TermSession};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const FILE: &str = "runs/terminals.json";
const LAYOUT_FILE: &str = "runs/terminal-panes.json";

/// A command typed into a shell that just started waits this long, so the
/// shell's prompt comes first.
const PROMPT_WAIT: Duration = Duration::from_millis(400);

/// What is saved of a terminal.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShellEntry {
    pub id: String,
    /// "Terminal 2" is number 2 (the lowest free number when it opened).
    pub n: u32,
    pub cwd: PathBuf,
    /// The name the user gave it; `None`: "Terminal N".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// A terminal: its saved entry and, while it runs, its shell.
pub struct Shell {
    pub entry: ShellEntry,
    pub session: Option<Arc<TermSession>>,
    /// Why the shell could not start (its folder is gone, no shell found).
    pub error: Option<String>,
    /// Not saved: a pane that runs one program and goes with it (the
    /// edit-scrollback editor).
    pub temp: bool,
}

impl Shell {
    pub fn id(&self) -> &str {
        &self.entry.id
    }
}

/// The workspace's terminals.
pub struct Shells {
    store: Store,
    list: Vec<Shell>,
    /// The split layouts: every terminal is in exactly one.
    layouts: Vec<Pane>,
    /// Terminals that just left a split, and the pane that took their place.
    successors: std::collections::HashMap<String, String>,
    /// The app is quitting or the workspace closing: shells that end now
    /// were killed by us and stay saved.
    stopping: bool,
    /// Agents started by hand (or reporting) in these terminals.
    pub agents: crate::shell_agents::ShellAgents,
    /// Terminals whose shell is being started, by id.
    pending: HashMap<String, Pending>,
    /// Where the starts report back (read by [`Self::poll_started`]).
    started: Arc<Mutex<Started>>,
    /// The number of the last start (tells a start from a later one).
    tickets: u64,
    /// Terminals whose new shell waits until the workspace is shown or
    /// something needs it ([`Self::wake`]); they count as starting.
    waiting: std::collections::HashSet<String>,
}

/// Something to do with a terminal's shell once it runs (typed input).
type Queued = Box<dyn FnOnce(&Arc<TermSession>) + Send>;

/// A terminal whose shell is being started.
struct Pending {
    /// Which start it waits for.
    ticket: u64,
    /// Input for it in the meantime, in order.
    queued: Vec<Queued>,
}

/// A start's outcome.
struct Done {
    id: String,
    ticket: u64,
    result: Outcome,
}

enum Outcome {
    /// Its shell runs.
    Up(Arc<TermSession>),
    /// Why it could not start.
    Failed(String),
    /// The background core does not run it, and its new shell waits
    /// ([`Shells::restore_waiting`]).
    Waits,
}

/// What the starts hand back (shared with their threads).
#[derive(Default)]
struct Started {
    done: Vec<Done>,
    /// The workspace closed (`Some(keep)`: the window went with the
    /// background core on): a shell that comes up now is not shown. It ends,
    /// unless it is kept in the core and `keep`.
    closed: Option<bool>,
}

/// One shell to start off the UI thread.
struct Job {
    id: String,
    ticket: u64,
    cwd: PathBuf,
    /// A program to run instead of the shell (temporary panes).
    command: Option<(String, Vec<String>)>,
    /// A kept terminal (saved, in the background core when that is on);
    /// else a temporary pane.
    kept: bool,
    /// Screen history to show above the new shell...
    history: Vec<u8>,
    /// ...or the saved one to read first (a restored terminal).
    history_file: Option<PathBuf>,
    /// Not attached, a new shell starts; else it waits ([`Outcome::Waits`]).
    new: bool,
}

/// The program and arguments of the user's interactive shell (the
/// settings' choice).
pub fn default_shell() -> (String, Vec<String>) {
    shell_command(&crate::term_settings::get(), None)
}

/// The first `pwsh.exe` on PATH (PowerShell 7), else the inbox `powershell.exe`.
#[cfg(windows)]
fn powershell() -> String {
    let pwsh = std::env::var_os("PATH")
        .into_iter()
        .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("pwsh.exe"))
        .find(|c| c.is_file());
    pwsh.map(|p| p.display().to_string()).unwrap_or_else(|| "powershell.exe".into())
}

/// The shell for `choice` (the settings' own when `None`): system
/// policy, or the PowerShell / Command Prompt / WSL / custom shell.
/// Login shells per `shell_mode` (auto: macOS only), for shells
/// that take `-l`.
pub fn shell_command(s: &crate::term_settings::TerminalSettings, choice: Option<ShellChoice>) -> (String, Vec<String>) {
    use crate::term_settings::ShellMode;
    let login = match s.shell_mode {
        ShellMode::Auto => cfg!(target_os = "macos"),
        ShellMode::Login => true,
        ShellMode::NonLogin => false,
    };
    let login_args = |program: &str| {
        let name = Path::new(program).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let takes_l = matches!(name.as_str(), "sh" | "bash" | "zsh" | "ksh" | "dash" | "fish" | "csh" | "tcsh" | "pwsh");
        if login && takes_l && !cfg!(windows) { vec!["-l".to_string()] } else { vec![] }
    };
    match choice.unwrap_or(s.shell) {
        ShellChoice::Custom if !s.custom_shell.trim().is_empty() => {
            (s.custom_shell.trim().to_string(), s.shell_args.iter().map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect())
        }
        #[cfg(windows)]
        ShellChoice::PowerShell => (powershell(), vec!["-NoLogo".into()]),
        #[cfg(not(windows))]
        ShellChoice::PowerShell if crate::process::resolve("pwsh", &[]).exe.is_file() => ("pwsh".into(), login_args("pwsh")),
        #[cfg(windows)]
        ShellChoice::Cmd => ("cmd.exe".into(), vec![]),
        #[cfg(windows)]
        ShellChoice::Wsl => ("wsl.exe".into(), vec![]),
        _ => {
            #[cfg(windows)]
            {
                let _ = login_args;
                (powershell(), vec!["-NoLogo".into()])
            }
            #[cfg(not(windows))]
            {
                let program = std::env::var("SHELL").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
                let args = login_args(&program);
                (program, args)
            }
        }
    }
}

/// The shells this computer offers in Settings › Terminal: WSL only
/// when `wsl.exe --status` succeeds (checked once, in the background:
/// `None` until known).
pub fn shell_choices() -> Vec<(ShellChoice, Option<bool>)> {
    let mut out = vec![(ShellChoice::System, Some(true))];
    if cfg!(windows) {
        out.push((ShellChoice::PowerShell, Some(true)));
        out.push((ShellChoice::Cmd, Some(true)));
        out.push((ShellChoice::Wsl, wsl_available()));
    }
    out.push((ShellChoice::Custom, Some(true)));
    out
}

fn wsl_available() -> Option<bool> {
    #[cfg(windows)]
    {
        use std::sync::atomic::{AtomicU8, Ordering};
        // 0 unknown, 1 checking, 2 no, 3 yes.
        static WSL: AtomicU8 = AtomicU8::new(0);
        match WSL.load(Ordering::Relaxed) {
            2 => return Some(false),
            3 => return Some(true),
            1 => return None,
            _ => {}
        }
        WSL.store(1, Ordering::Relaxed);
        std::thread::spawn(|| {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            let ok = std::process::Command::new("wsl.exe")
                .arg("--status")
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            WSL.store(if ok { 3 } else { 2 }, Ordering::Relaxed);
        });
        None
    }
    #[cfg(not(windows))]
    {
        Some(false)
    }
}

/// Windows: whether Cosmo runs elevated (Administrator mode status:
/// Administrator / Standard user / `None` = unable to determine).
pub fn is_elevated() -> Option<bool> {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
        use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
        use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let mut elevation = TOKEN_ELEVATION { TokenIsElevated: 0 };
        let mut len = 0u32;
        let ok = GetTokenInformation(token, TokenElevation, &mut elevation as *mut _ as *mut _, std::mem::size_of::<TOKEN_ELEVATION>() as u32, &mut len);
        CloseHandle(token);
        (ok != 0).then_some(elevation.TokenIsElevated != 0)
    }
    #[cfg(not(windows))]
    {
        None
    }
}

/// Windows: start Cosmo again elevated (the UAC prompt; "Restart as
/// administrator"). Ok once the new process started; the caller quits.
pub fn relaunch_elevated() -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let exe = std::env::current_exe()?;
        let quoted = exe.display().to_string().replace('\'', "''");
        let status = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &format!("Start-Process -FilePath '{quoted}' -Verb RunAs")])
            .creation_flags(CREATE_NO_WINDOW)
            .status()?;
        if !status.success() {
            anyhow::bail!("{}", crate::i18n::t("term.admin_cancelled"));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        anyhow::bail!("not available on this system")
    }
}

mod login_path;
pub use login_path::import_login_shell_path;

/// Saved terminal screens: off unless the user turns it on.
static HISTORY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Settings › General "Restore terminal screen history".
pub fn set_history(on: bool) {
    HISTORY.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// A saved screen larger than this is not kept.
const HISTORY_MAX_BYTES: usize = 8 * 1024 * 1024;

fn history_dir(store: &Store) -> PathBuf {
    store.runs_dir().join("terminal-history")
}

fn history_file(store: &Store, id: &str) -> PathBuf {
    history_dir(store).join(format!("{id}.vt"))
}

/// What every terminal of a workspace starts with
/// ([`crate::project_env::terminal_env`] with no pane id), for terminal
/// `id`: the same variables, its own `COSMO_PANE_ID`, so the secrets are
/// looked up once, not per terminal.
fn pane_env(base: &[(String, String)], id: &str) -> Vec<(String, String)> {
    base.iter().map(|(k, v)| (k.clone(), if k == "COSMO_PANE_ID" { id.to_string() } else { v.clone() })).collect()
}

/// Whether a new shell may start in `cwd`, with `starting` more on their
/// way: the folder is there and the running-terminal limit (every
/// terminal on this computer) leaves room.
fn may_start(cwd: &Path, starting: usize) -> Result<()> {
    if !cwd.is_dir() {
        anyhow::bail!("{} is missing", cwd.display());
    }
    let limit = crate::term_settings::get().terminal_limit();
    if term::live_count() + starting >= limit {
        anyhow::bail!("{}", crate::i18n::tf("term.limit_reached", &[("n", &limit.to_string())]));
    }
    Ok(())
}

/// A shell (`choice`, else the settings'), or `command` instead, in `cwd`.
/// `env`: pane variables and the project's (see
/// [`crate::project_env::terminal_env`]). With a key it is a kept
/// terminal: in the background core when that is on (with its saved
/// screen history above the new shell). Blocking: run it off the UI thread.
fn start_in(cwd: &Path, command: Option<(String, Vec<String>)>, env: &[(String, String)], kept: Option<(&str, &[u8])>) -> Result<Arc<TermSession>> {
    may_start(cwd, 0)?;
    // A folder on a saved machine (SSH stand-in, WSL share) opens its shell there.
    let (program, args) = command.or_else(|| crate::remote::shell_command(cwd)).unwrap_or_else(default_shell);
    let (cols, rows) = term::start_size();
    match kept {
        Some((key, history)) => term::spawn_kept(key, serde_json::json!({ "kind": "terminal", "cwd": cwd }), &program, &args, cwd, env, cols, rows, history),
        None => TermSession::spawn(&program, &args, cwd, env, cols, rows),
    }
}

/// Start `jobs` in a thread of their own; their shells come back through
/// `started`. `attach`: a terminal the background core still runs (one
/// listing of the core for all of them) is attached again instead.
fn launch(root: PathBuf, jobs: Vec<Job>, attach: bool, started: Arc<Mutex<Started>>) {
    if jobs.is_empty() {
        return;
    }
    std::thread::Builder::new()
        .name("shell-start".into())
        .spawn(move || {
            let listed = if attach { term::kept_sessions() } else { vec![] };
            // The workspace's variables and secrets, resolved once for all
            // these shells (a secret's lookup can take seconds), and only if
            // one starts: an attached shell has its own.
            let mut env: Option<Vec<(String, String)>> = None;
            for job in jobs {
                let attached = listed.iter().find(|s| s.key == job.id).and_then(term::attach_kept_listed);
                let result = match attached {
                    Some(s) => Outcome::Up(s),
                    None if !job.new => Outcome::Waits,
                    None => {
                        let history = match &job.history_file {
                            Some(path) => std::fs::read(path).unwrap_or_default(),
                            None => job.history,
                        };
                        let env = env.get_or_insert_with(|| crate::project_env::terminal_env(&root, ""));
                        let kept = job.kept.then_some((job.id.as_str(), &history[..]));
                        match start_in(&job.cwd, job.command, &pane_env(env, &job.id), kept) {
                            Ok(s) => Outcome::Up(s),
                            Err(e) => Outcome::Failed(format!("{e:#}")),
                        }
                    }
                };
                hand_back(&started, Done { id: job.id, ticket: job.ticket, result });
            }
        })
        .expect("a thread to start shells");
}

/// A start's outcome for the next [`Shells::poll_started`]; a shell that
/// comes up after its workspace closed goes as the others did then.
fn hand_back(started: &Mutex<Started>, done: Done) {
    let Ok(mut s) = started.lock() else { return };
    match s.closed {
        None => s.done.push(done),
        Some(keep) => {
            if let Outcome::Up(t) = &done.result
                && !(keep && t.is_kept())
            {
                t.kill();
            }
        }
    }
}

/// Run what was typed into a terminal before its shell ran, in order.
fn flush(session: &Arc<TermSession>, queued: Vec<Queued>) {
    for f in queued {
        f(session);
    }
}

impl Shells {
    /// The saved terminals: attached again where the background core still
    /// runs their shell, else each started again as a new shell (showing
    /// its saved screen when the history setting is on). Returns at once:
    /// they are all starting, and come up on later ticks.
    pub fn restore(store: &Store) -> Shells {
        Self::restore_with(store, true)
    }

    /// [`Self::restore`] for a workspace that is not shown (opened in the
    /// background at startup): the shells the background core still runs
    /// are attached again; new ones wait ([`Self::waiting`]) until it is
    /// shown ([`Self::wake_all`]) or one is needed ([`Self::wake`]).
    pub fn restore_waiting(store: &Store) -> Shells {
        Self::restore_with(store, false)
    }

    fn restore_with(store: &Store, new: bool) -> Shells {
        let entries: Vec<ShellEntry> = store.read_json(FILE);
        let list: Vec<Shell> = entries.into_iter().filter(|e| !e.id.is_empty()).map(|entry| Shell { entry, session: None, error: None, temp: false }).collect();
        let mut shells = Shells {
            store: store.clone(),
            list,
            layouts: store.read_json(LAYOUT_FILE),
            successors: Default::default(),
            stopping: false,
            agents: Default::default(),
            pending: HashMap::new(),
            started: Default::default(),
            tickets: 0,
            waiting: Default::default(),
        };
        let history = HISTORY.load(std::sync::atomic::Ordering::Relaxed);
        let saved: Vec<(String, PathBuf)> = shells.list.iter().map(|s| (s.entry.id.clone(), s.entry.cwd.clone())).collect();
        let mut jobs = Vec::new();
        for (id, cwd) in saved {
            let ticket = shells.pend(&id);
            let history_file = history.then(|| history_file(store, &id));
            jobs.push(Job { id, ticket, cwd, command: None, kept: true, history: vec![], history_file, new });
        }
        launch(shells.workspace_root(), jobs, true, shells.started.clone());
        shells.tidy_layouts();
        shells
    }

    /// The saved terminal `id`'s new shell, waiting (see
    /// [`Self::restore_waiting`]), starts now. False when it was not waiting.
    pub fn wake(&mut self, id: &str) -> bool {
        if self.stopping || !self.waiting.remove(id) {
            return false;
        }
        let job = self.restart_job(id);
        launch(self.workspace_root(), job.into_iter().collect(), true, self.started.clone());
        true
    }

    /// Every waiting new shell (see [`Self::restore_waiting`]) starts now:
    /// the workspace is shown.
    pub fn wake_all(&mut self) {
        if self.stopping || self.waiting.is_empty() {
            return;
        }
        let ids: Vec<String> = self.waiting.drain().collect();
        let jobs = ids.iter().filter_map(|id| self.restart_job(id)).collect();
        launch(self.workspace_root(), jobs, true, self.started.clone());
    }

    /// A new start of saved terminal `id`'s shell (its saved screen above
    /// it, with the history setting on).
    fn restart_job(&mut self, id: &str) -> Option<Job> {
        let cwd = self.get(id)?.entry.cwd.clone();
        let ticket = self.pend(id);
        let history_file = HISTORY.load(std::sync::atomic::Ordering::Relaxed).then(|| history_file(&self.store, id));
        Some(Job { id: id.to_string(), ticket, cwd, command: None, kept: true, history: vec![], history_file, new: true })
    }

    /// Whether terminal `id`'s new shell waits (see [`Self::restore_waiting`]).
    pub fn waiting(&self, id: &str) -> bool {
        self.waiting.contains(id)
    }

    /// The workspace's folder (what its terminals' variables are about).
    fn workspace_root(&self) -> PathBuf {
        self.store.root().parent().unwrap_or(self.store.root()).to_path_buf()
    }

    /// Terminal `id` waits for a new start of its shell; returns its ticket.
    fn pend(&mut self, id: &str) -> u64 {
        self.tickets += 1;
        let queued = self.pending.remove(id).map(|p| p.queued).unwrap_or_default();
        self.pending.insert(id.to_string(), Pending { ticket: self.tickets, queued });
        self.tickets
    }

    /// Whether terminal `id`'s shell is being started, or waits to be
    /// ([`Self::waiting`]): its pane shows nothing yet; input waits for it.
    pub fn starting(&self, id: &str) -> bool {
        self.pending.contains_key(id) || self.waiting.contains(id)
    }

    /// Whether a start is under way (one that waits is not).
    pub fn any_starting(&self) -> bool {
        !self.pending.is_empty()
    }

    /// Whether terminal `id` is up or on its way: its shell runs, or is
    /// being started (or waits to be, [`Self::waiting`]).
    pub fn live(&self, id: &str) -> bool {
        self.starting(id) || self.get(id).and_then(|s| s.session.as_ref()).is_some_and(|t| t.try_wait().is_none())
    }

    /// Put the shells that finished starting in place, and run what was
    /// typed into them meanwhile. Returns whether any came. [`Self::tick`]
    /// does this too; a view showing a starting terminal may call it more
    /// often.
    pub fn poll_started(&mut self) -> bool {
        if self.stopping {
            return false;
        }
        let done = self.started.lock().map(|mut s| std::mem::take(&mut s.done)).unwrap_or_default();
        let mut any = false;
        let mut wake = Vec::new();
        for d in done {
            let ours = self.pending.get(&d.id).is_some_and(|p| p.ticket == d.ticket);
            let Some(shell) = self.list.iter_mut().find(|s| s.id() == d.id).filter(|_| ours) else {
                // Closed while it started: it ends here.
                if let Outcome::Up(t) = d.result
                    && !self.list.iter().any(|s| s.id() == d.id)
                {
                    t.kill();
                    t.forget();
                }
                continue;
            };
            let queued = self.pending.remove(&d.id).map(|p| p.queued).unwrap_or_default();
            match d.result {
                Outcome::Up(t) => {
                    flush(&t, queued);
                    shell.session = Some(t);
                    shell.error = None;
                }
                Outcome::Failed(e) => {
                    shell.session = None;
                    shell.error = Some(e);
                }
                Outcome::Waits => {
                    self.waiting.insert(d.id.clone());
                    // Something was sent to it meanwhile: it is needed now.
                    if !queued.is_empty() {
                        self.pending.insert(d.id.clone(), Pending { ticket: 0, queued });
                        wake.push(d.id);
                    }
                    continue;
                }
            }
            any = true;
        }
        for id in wake {
            self.wake(&id);
        }
        any
    }

    /// Run `f` with terminal `id`'s shell: now when it runs, else once it
    /// has started (after what was queued before it). False when there is
    /// no such terminal or its shell is not running.
    pub fn with_session(&mut self, id: &str, f: impl FnOnce(&Arc<TermSession>) + Send + 'static) -> bool {
        // A shell that waits is needed now.
        self.wake(id);
        if let Some(p) = self.pending.get_mut(id) {
            p.queued.push(Box::new(f));
            return true;
        }
        match self.get(id).and_then(|s| s.session.clone()) {
            Some(t) => {
                f(&t);
                true
            }
            None => false,
        }
    }

    /// Type `bytes` into terminal `id` (see [`Self::with_session`]).
    pub fn input(&mut self, id: &str, bytes: &[u8]) -> bool {
        let bytes = bytes.to_vec();
        self.with_session(id, move |t| t.input(&bytes))
    }

    /// Paste `text` into terminal `id`, bracketed when its program asked
    /// for it (see [`Self::with_session`]).
    pub fn paste(&mut self, id: &str, text: &str) -> bool {
        let text = text.to_string();
        self.with_session(id, move |t| t.paste(&text))
    }

    /// `text` as a message: pasted, then Enter ([`TermSession::send_message`]).
    pub fn send_message(&mut self, id: &str, text: &str) -> bool {
        let text = text.to_string();
        self.with_session(id, move |t| t.send_message(&text))
    }

    /// Run command `line` in terminal `id`: typed with Enter now, or, while
    /// its shell starts, a moment after it has, so its prompt comes first.
    pub fn run_line(&mut self, id: &str, line: &str) -> bool {
        let typed = format!("{line}\r");
        if !self.starting(id) {
            return self.input(id, typed.as_bytes());
        }
        self.with_session(id, move |t| {
            let t = t.clone();
            std::thread::spawn(move || {
                // Typed input waits in the pty meanwhile.
                std::thread::sleep(PROMPT_WAIT);
                t.input(typed.as_bytes());
            });
        })
    }

    /// Layouts hold exactly the listed terminals: gone ones leave, any not
    /// in a layout get one of their own (and a terminal is in one only).
    fn tidy_layouts(&mut self) {
        let ids: Vec<String> = self.list.iter().map(|s| s.id().to_string()).collect();
        let mut seen = std::collections::HashSet::new();
        let mut layouts = std::mem::take(&mut self.layouts);
        self.successors.clear();
        for l in layouts.iter_mut() {
            for t in l.terminals().into_iter().map(str::to_string).collect::<Vec<_>>() {
                if !ids.contains(&t) || !seen.insert(t.clone()) {
                    // The pane that takes its place: the one before it, else the next.
                    let order = l.terminals();
                    let next = order.iter().position(|x| *x == t).and_then(|i| order.get(i.wrapping_sub(1)).or(order.get(i + 1)));
                    if let Some(next) = next.filter(|n| ids.iter().any(|id| id == *n)) {
                        self.successors.insert(t.clone(), next.to_string());
                    }
                    if !l.remove(&t) {
                        *l = Pane { weight: 0.0, node: crate::panes::Node::Split { axis: Axis::Row, children: vec![] } };
                    }
                }
            }
        }
        layouts.retain(|l| !l.terminals().is_empty());
        for id in ids {
            if !seen.contains(&id) {
                layouts.push(Pane::terminal(id));
            }
        }
        for l in layouts.iter_mut() {
            l.weight = 1.0;
        }
        self.layouts = layouts;
    }

    /// The terminal that took the place of `gone`, a split pane that just
    /// closed (its shell exited): the focus moves there.
    pub fn successor(&self, gone: &str) -> Option<&str> {
        self.successors.get(gone).map(String::as_str).filter(|id| self.get(id).is_some())
    }

    /// The layout terminal `id` is in.
    pub fn layout(&self, id: &str) -> Option<&Pane> {
        self.layouts.iter().find(|l| l.contains(id))
    }

    /// Change terminal `id`'s layout (a divider dragged); [`Self::save`] keeps it.
    pub fn layout_mut(&mut self, id: &str) -> Option<&mut Pane> {
        self.layouts.iter_mut().find(|l| l.contains(id))
    }

    /// Open a new terminal beside `id` (`Axis::Row`: to its right;
    /// `Axis::Column`: below it), in `id`'s folder; returns its id.
    pub fn split(&mut self, id: &str, axis: Axis) -> Result<String> {
        self.split_in(id, axis, None, None)
    }

    /// [`Self::split`] in folder `cwd` (else `id`'s), running `command`
    /// instead of a shell when given (then the pane is temporary: never
    /// saved, gone when its program ends).
    pub fn split_in(&mut self, id: &str, axis: Axis, cwd: Option<&Path>, command: Option<(String, Vec<String>)>) -> Result<String> {
        let Some(own) = self.get(id).map(|s| s.entry.cwd.clone()) else { anyhow::bail!("no terminal {id}") };
        let cwd = cwd.map(Path::to_path_buf).unwrap_or(own);
        let temp = command.is_some();
        let new = self.open_with(&cwd, command, temp)?;
        // `open` gave it a layout of its own: it joins `id`'s instead.
        self.layouts.retain(|l| l.id() != Some(new.as_str()));
        if let Some(l) = self.layout_mut(id) {
            l.split(id, axis, &new);
        } else {
            self.layouts.push(Pane::terminal(new.clone()));
        }
        self.save();
        Ok(new)
    }

    pub fn list(&self) -> &[Shell] {
        &self.list
    }

    pub fn get(&self, id: &str) -> Option<&Shell> {
        self.list.iter().find(|s| s.id() == id)
    }

    /// Write the list and the layouts (temporary panes left out).
    pub fn save(&self) {
        let entries: Vec<&ShellEntry> = self.list.iter().filter(|s| !s.temp).map(|s| &s.entry).collect();
        let temp: Vec<&str> = self.list.iter().filter(|s| s.temp).map(|s| s.id()).collect();
        let layouts: Vec<Pane> = self
            .layouts
            .iter()
            .filter_map(|l| {
                let mut l = l.clone();
                for t in &temp {
                    if !l.remove(t) && l.contains(t) {
                        return None;
                    }
                }
                Some(l)
            })
            .collect();
        let _ = std::fs::create_dir_all(self.store.runs_dir());
        let _ = self.store.write_json(FILE, &entries);
        let _ = self.store.write_json(LAYOUT_FILE, &layouts);
        // Recovery snapshots of the layout (manual restore only).
        crate::store::rolling_snapshot(&self.store.path(FILE));
        crate::store::rolling_snapshot(&self.store.path(LAYOUT_FILE));
    }

    /// Open a new terminal in `cwd`; returns its id.
    pub fn open(&mut self, cwd: &Path) -> Result<String> {
        self.open_with(cwd, None, false)
    }

    /// Open a terminal running `shell` (one of the "+" menu shells) once.
    pub fn open_shell(&mut self, cwd: &Path, shell: ShellChoice) -> Result<String> {
        let cmd = shell_command(&crate::term_settings::get(), Some(shell));
        self.open_with(cwd, Some(cmd), false)
    }

    /// A new terminal, listed at once; its shell starts off this thread
    /// (see [`Self::starting`]). A folder that is gone or the running-
    /// terminal limit refuse it here; other failures show in its pane.
    fn open_with(&mut self, cwd: &Path, command: Option<(String, Vec<String>)>, temp: bool) -> Result<String> {
        may_start(cwd, self.pending.len())?;
        let id = crate::model::new_id("term");
        let n = (1..).find(|n| !self.list.iter().any(|s| s.entry.n == *n)).unwrap_or(1);
        self.list.push(Shell { entry: ShellEntry { id: id.clone(), n, cwd: cwd.to_path_buf(), name: None }, session: None, error: None, temp });
        self.layouts.push(Pane::terminal(id.clone()));
        let ticket = self.pend(&id);
        let job = Job { id: id.clone(), ticket, cwd: cwd.to_path_buf(), command, kept: !temp, history: vec![], history_file: None, new: true };
        launch(self.workspace_root(), vec![job], false, self.started.clone());
        self.save();
        Ok(id)
    }

    /// Name terminal `id` (pane rename); empty or `None` clears it.
    pub fn rename(&mut self, id: &str, name: Option<&str>) {
        if let Some(s) = self.list.iter_mut().find(|s| s.id() == id) {
            s.entry.name = name.map(str::trim).filter(|n| !n.is_empty()).map(str::to_string);
            self.save();
        }
    }

    /// The layouts in the order the sidebar lists them (one per entry, by
    /// the first terminal of each).
    pub fn layouts(&self) -> &[Pane] {
        &self.layouts
    }

    /// Move layout holding `id` one place `by` (move_tab_previous /
    /// next, wrapping).
    pub fn move_layout(&mut self, id: &str, by: isize) -> bool {
        let n = self.layouts.len();
        let Some(i) = self.layouts.iter().position(|l| l.contains(id)) else { return false };
        if n < 2 {
            return false;
        }
        let to = (i as isize + by).rem_euclid(n as isize) as usize;
        let l = self.layouts.remove(i);
        self.layouts.insert(to, l);
        self.save();
        true
    }

    /// `pane move` (process kept): terminal `id` leaves its layout
    /// and goes beside `target` (`(pane, axis, before)`: left of / above it
    /// when `before`) in that pane's layout, or with `None` into a layout of
    /// its own right after the one it left (`--new-tab`). False when nothing
    /// moved.
    pub fn move_pane(&mut self, id: &str, target: Option<(&str, Axis, bool)>) -> bool {
        if self.get(id).is_none() || target.is_some_and(|(t, _, _)| t == id || self.get(t).is_none()) {
            return false;
        }
        let Some(i) = self.layouts.iter().position(|l| l.contains(id)) else { return false };
        let alone = self.layouts[i].terminals().len() == 1;
        if alone && target.is_none() {
            return false;
        }
        let mut at = i + 1;
        if alone {
            self.layouts.remove(i);
            at = i;
        } else {
            self.layouts[i].remove(id);
        }
        match target {
            Some((t, axis, before)) => match self.layout_mut(t) {
                Some(l) => {
                    l.split(t, axis, id);
                    if before {
                        l.swap(t, id);
                    }
                }
                None => self.layouts.push(Pane::terminal(id)),
            },
            None => self.layouts.insert(at.min(self.layouts.len()), Pane::terminal(id)),
        }
        self.save();
        true
    }

    /// Hand terminal `id` over to another workspace (move to
    /// another workspace): it leaves this list and its layout with its
    /// shell still running. See [`Self::adopt`]. Not while its shell starts.
    pub fn take(&mut self, id: &str) -> Option<Shell> {
        if self.starting(id) {
            return None;
        }
        let i = self.list.iter().position(|s| s.id() == id && !s.temp)?;
        let shell = self.list.remove(i);
        let _ = std::fs::remove_file(history_file(&self.store, id));
        self.tidy_layouts();
        self.save();
        Some(shell)
    }

    /// Take in a terminal another workspace handed over ([`Self::take`]):
    /// a layout of its own, the lowest free number. Returns its id.
    pub fn adopt(&mut self, mut shell: Shell) -> String {
        shell.entry.n = (1..).find(|n| !self.list.iter().any(|s| s.entry.n == *n)).unwrap_or(1);
        let id = shell.id().to_string();
        self.list.push(shell);
        self.layouts.push(Pane::terminal(id.clone()));
        self.save();
        id
    }

    /// Close a terminal: its shell and everything it started end now.
    pub fn close(&mut self, id: &str) {
        if let Some(i) = self.list.iter().position(|s| s.id() == id) {
            // A shell still starting ends when it comes (`poll_started`).
            self.pending.remove(id);
            self.waiting.remove(id);
            let shell = self.list.remove(i);
            if let Some(s) = shell.session {
                s.kill();
                s.forget();
            }
            let _ = std::fs::remove_file(history_file(&self.store, id));
            self.tidy_layouts();
            self.save();
        }
    }

    /// Put the shells that finished starting in place ([`Self::poll_started`])
    /// and drop the terminals whose shell exited (the user typed `exit`).
    /// A kept shell that ended because the background core went away did
    /// not exit: it starts over in its terminal (off this thread), below
    /// the screen it had, and its saved history stays. Returns whether the
    /// list changed.
    pub fn tick(&mut self) -> bool {
        if self.stopping {
            return false;
        }
        let came = self.poll_started();
        let mut restart = Vec::new();
        let lost: Vec<usize> = (0..self.list.len()).filter(|&i| !self.list[i].temp && self.list[i].session.as_ref().is_some_and(|t| t.lost())).collect();
        for i in lost {
            let id = self.list[i].id().to_string();
            let ticket = self.pend(&id);
            let s = &mut self.list[i];
            let screen = s.session.take().and_then(|t| t.with(|vt| vt.snapshot())).filter(|b| b.len() <= HISTORY_MAX_BYTES).unwrap_or_default();
            s.error = None;
            restart.push(Job { id, ticket, cwd: s.entry.cwd.clone(), command: None, kept: true, history: screen, history_file: None, new: true });
        }
        let restarted = !restart.is_empty();
        launch(self.workspace_root(), restart, false, self.started.clone());
        let before = self.list.len();
        let (gone, kept): (Vec<Shell>, Vec<Shell>) = std::mem::take(&mut self.list).into_iter().partition(|s| s.session.as_ref().is_some_and(|t| t.try_wait().is_some()));
        self.list = kept;
        for s in gone {
            if let Some(t) = &s.session {
                t.forget();
            }
            let _ = std::fs::remove_file(history_file(&self.store, s.id()));
        }
        let mut changed = self.list.len() != before;
        if changed {
            self.tidy_layouts();
            self.save();
        }
        changed |= restarted || came;
        changed |= self.agents.tick(&self.list);
        changed
    }

    /// The app quits or the workspace closes: end every shell, keep the list.
    pub fn shutdown(&mut self) {
        self.close_all(false);
    }

    /// The window closes with the background core on: its shells keep
    /// running there (the next start attaches again); others end.
    pub fn detach(&mut self) {
        self.close_all(true);
    }

    fn close_all(&mut self, keep: bool) {
        if self.stopping {
            return;
        }
        self.stopping = true;
        // Shells still starting go the same way, now or as they come.
        let came = self.started.lock().map(|mut s| {
            s.closed = Some(keep);
            std::mem::take(&mut s.done)
        });
        for d in came.unwrap_or_default() {
            if let Outcome::Up(t) = d.result
                && !(keep && t.is_kept())
            {
                t.kill();
            }
        }
        self.pending.clear();
        self.waiting.clear();
        self.save_history();
        for s in &self.list {
            if let Some(t) = &s.session
                && !(keep && t.is_kept())
            {
                t.kill();
            }
        }
    }

    /// Keep each terminal's screen and history for the next start (only
    /// with the history setting on; turned off, saved screens go).
    pub fn save_history(&self) {
        let dir = history_dir(&self.store);
        if !HISTORY.load(std::sync::atomic::Ordering::Relaxed) {
            if dir.is_dir() {
                let _ = std::fs::remove_dir_all(&dir);
            }
            return;
        }
        let _ = std::fs::create_dir_all(&dir);
        for s in self.list.iter().filter(|s| !s.temp) {
            let Some(bytes) = s.session.as_ref().and_then(|t| t.with(|vt| vt.snapshot())) else { continue };
            let path = history_file(&self.store, s.id());
            if bytes.len() <= HISTORY_MAX_BYTES {
                let _ = crate::store::write_atomic(&path, &bytes);
            } else {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    /// Wait for every start to come back (each terminal running or failed).
    fn settle(shells: &mut Shells) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !shells.pending.is_empty() {
            assert!(Instant::now() < deadline, "the shells did not start");
            shells.poll_started();
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[cfg(unix)]
    fn wait_for(what: &str, mut f: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !f() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// A terminal is listed at once while its shell starts off this
    /// thread; what is typed into it meanwhile goes in once it runs, in
    /// order (a command line a moment later, after the prompt).
    #[cfg(unix)]
    #[test]
    fn input_waits_for_a_starting_shell() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-shells-start"));
        let store = Store::new(&root);
        std::fs::create_dir_all(store.runs_dir()).unwrap();
        let mut shells = Shells::restore(&store);
        assert!(shells.list().is_empty() && shells.pending.is_empty(), "nothing saved, nothing to start");
        // A folder that is gone is refused at once.
        assert!(shells.open(&root.join("gone")).is_err());
        assert!(shells.list().is_empty());

        let id = shells.open_with(&root, Some(("/bin/cat".into(), vec![])), true).unwrap();
        assert!(shells.starting(&id) && shells.live(&id));
        assert!(shells.get(&id).is_some_and(|s| s.session.is_none() && s.error.is_none()));
        assert!(shells.input(&id, b"one\r"));
        assert!(shells.paste(&id, "two"));
        assert!(shells.run_line(&id, "three"));
        assert!(!shells.input("nope", b"x"), "no such terminal");
        settle(&mut shells);
        let t = shells.get(&id).and_then(|s| s.session.clone()).expect("it started");
        assert!(!shells.starting(&id));
        wait_for("the queued input", || t.lines().join("\n").contains("twothree"));
        let screen = t.lines().join("\n");
        assert!(screen.find("one").is_some_and(|a| screen.find("twothree").is_some_and(|b| a < b)), "in order: {screen}");
        // Now it runs: input goes straight in.
        assert!(shells.run_line(&id, "four"));
        wait_for("the direct input", || t.lines().join("\n").contains("four"));
        shells.close(&id);
        std::fs::remove_dir_all(&root).ok();
    }

    /// A workspace restored in the background attaches what the background
    /// core still runs; its other terminals wait for a new shell until it
    /// is shown, or until something is sent to one.
    #[cfg(unix)]
    #[test]
    fn terminals_of_a_workspace_in_the_background_wait() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-shells-wait"));
        let store = Store::new(&root);
        std::fs::create_dir_all(store.runs_dir()).unwrap();
        let entries: Vec<ShellEntry> = ["a", "b"].iter().enumerate().map(|(i, id)| ShellEntry { id: id.to_string(), n: i as u32 + 1, cwd: root.clone(), name: None }).collect();
        store.write_json(FILE, &entries).unwrap();

        let mut shells = Shells::restore_waiting(&store);
        assert!(shells.list().iter().all(|s| shells.starting(s.id()) && shells.live(s.id())));
        // No background core runs them here: nothing starts.
        settle(&mut shells);
        assert!(shells.waiting("a") && shells.waiting("b") && !shells.any_starting());
        assert!(shells.list().iter().all(|s| s.session.is_none() && s.error.is_none()), "no shell, no error");
        assert!(shells.take("a").is_none(), "not while it waits");
        shells.tick();
        assert_eq!(shells.list().len(), 2, "a terminal that waits is not gone");
        assert!(!shells.wake("nope"));

        // Something sent to one starts it, and goes in once it runs.
        assert!(shells.input("a", b"echo woke-$((40+2))\r"));
        assert!(!shells.waiting("a") && shells.starting("a") && shells.waiting("b"));
        settle(&mut shells);
        let a = shells.get("a").and_then(|s| s.session.clone()).expect("a started");
        wait_for("the input sent while it waited", || a.lines().iter().any(|l| l.trim() == "woke-42"));

        // Shown: the others start.
        shells.wake_all();
        assert!(!shells.waiting("b") && shells.starting("b"));
        settle(&mut shells);
        assert!(shells.get("b").is_some_and(|s| s.session.is_some()), "b started");
        shells.shutdown();
        std::fs::remove_dir_all(&root).ok();
    }

    /// A terminal closed while its shell starts, or a workspace that
    /// closes meanwhile, ends the shell when it comes.
    #[cfg(unix)]
    #[test]
    fn a_shell_that_comes_after_its_terminal_closed_ends() {
        fn alive(pid: &str) -> bool {
            let out = crate::process::run("ps", &["-p", pid, "-o", "stat="], &std::env::temp_dir()).unwrap_or_default();
            !out.trim().is_empty() && !out.trim_start().starts_with('Z')
        }
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-shells-close"));
        let store = Store::new(&root);
        std::fs::create_dir_all(store.runs_dir()).unwrap();
        let mut shells = Shells::restore(&store);
        let sleeper = |name: &str| {
            let pid = root.join(name);
            (pid.clone(), Some(("/bin/sh".to_string(), vec!["-c".to_string(), format!("echo $$ > '{}'; exec sleep 60", pid.display())])))
        };

        let (pid_file, cmd) = sleeper("closed.pid");
        let id = shells.open_with(&root, cmd, true).unwrap();
        shells.close(&id);
        assert!(shells.get(&id).is_none() && !shells.starting(&id));
        wait_for("the start to come back", || shells.started.lock().is_ok_and(|s| !s.done.is_empty()));
        wait_for("the shell to run", || std::fs::read_to_string(&pid_file).is_ok_and(|p| !p.trim().is_empty()));
        let pid = std::fs::read_to_string(&pid_file).unwrap().trim().to_string();
        assert!(!shells.poll_started(), "nothing to show");
        wait_for("the closed terminal's shell to end", || !alive(&pid));

        // The workspace closes while another starts: ended as it comes
        // (perhaps before it wrote its pid; then nothing is left to check).
        let (pid_file, cmd) = sleeper("shutdown.pid");
        shells.open_with(&root, cmd, true).unwrap();
        shells.shutdown();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !pid_file.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        if let Some(pid) = std::fs::read_to_string(&pid_file).ok().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
            wait_for("the shell that came after the shutdown to end", || !alive(&pid));
        }
        std::fs::remove_dir_all(&root).ok();
    }

    /// Saved layouts come back holding exactly the saved terminals: a gone
    /// one leaves its layout, one in no layout gets its own; closing a
    /// terminal takes it out of its layout.
    #[test]
    fn layouts_hold_exactly_the_terminals() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-shells"));
        let store = Store::new(&root);
        std::fs::create_dir_all(store.runs_dir()).unwrap();
        // Folders that are gone: the terminals come back with an error, no shell starts.
        let gone = root.join("gone");
        let entries: Vec<ShellEntry> = ["a", "b", "c", "d"].iter().enumerate().map(|(i, id)| ShellEntry { id: id.to_string(), n: i as u32 + 1, cwd: gone.clone(), name: None }).collect();
        store.write_json(FILE, &entries).unwrap();
        let mut ab = Pane::terminal("a");
        ab.split("a", Axis::Row, "b");
        ab.split("b", Axis::Column, "zz");
        let mut dup = Pane::terminal("b");
        dup.split("b", Axis::Row, "c");
        store.write_json(LAYOUT_FILE, &vec![ab, dup]).unwrap();

        let mut shells = Shells::restore(&store);
        assert!(shells.list().iter().all(|s| shells.starting(s.id())), "listed at once, starting");
        settle(&mut shells);
        assert!(shells.list().iter().all(|s| s.session.is_none() && s.error.is_some()));
        assert_eq!(shells.layout("a").unwrap().terminals(), ["a", "b"]);
        assert_eq!(shells.layout("c").unwrap().terminals(), ["c"], "b is in its first layout only");
        assert_eq!(shells.layout("d").unwrap().terminals(), ["d"]);
        assert!(shells.layout("zz").is_none());

        shells.close("a");
        assert_eq!(shells.layout("b").unwrap(), &Pane::terminal("b"));
        assert_eq!(shells.successor("a"), Some("b"), "b took a's place");
        assert_eq!(shells.successor("d"), None);
        let saved: Vec<Pane> = store.read_json(LAYOUT_FILE);
        assert_eq!(saved.len(), 3);
        assert!(shells.split("nope", Axis::Row).is_err());
        // A name sticks and clears; layouts move with wrapping.
        shells.rename("b", Some("  build  "));
        assert_eq!(shells.get("b").and_then(|s| s.entry.name.as_deref()), Some("build"));
        let saved: Vec<ShellEntry> = store.read_json(FILE);
        assert_eq!(saved.iter().find(|e| e.id == "b").and_then(|e| e.name.as_deref()), Some("build"));
        shells.rename("b", Some(" "));
        assert_eq!(shells.get("b").and_then(|s| s.entry.name.clone()), None);
        let first = shells.layouts()[0].terminals()[0].to_string();
        assert!(shells.move_layout(&first, -1));
        assert_eq!(shells.layouts().last().map(|l| l.terminals()[0].to_string()), Some(first));
        std::fs::remove_dir_all(&root).ok();
    }

    /// `pane move`: into another layout beside a pane, out to a
    /// layout of its own, and over to another workspace (same shell).
    #[test]
    fn panes_move_between_layouts_and_workspaces() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-shells-move"));
        let store = Store::new(&root);
        std::fs::create_dir_all(store.runs_dir()).unwrap();
        let gone = root.join("gone");
        let entries: Vec<ShellEntry> = ["a", "b", "c"].iter().enumerate().map(|(i, id)| ShellEntry { id: id.to_string(), n: i as u32 + 1, cwd: gone.clone(), name: None }).collect();
        store.write_json(FILE, &entries).unwrap();
        let mut ab = Pane::terminal("a");
        ab.split("a", Axis::Row, "b");
        store.write_json(LAYOUT_FILE, &vec![ab, Pane::terminal("c")]).unwrap();
        let mut shells = Shells::restore(&store);
        assert!(shells.take("c").is_none(), "not while it starts");
        settle(&mut shells);

        // b out to a layout of its own, right after a's.
        assert!(shells.move_pane("b", None));
        assert_eq!(shells.layouts().iter().map(|l| l.terminals().join(",")).collect::<Vec<_>>(), ["a", "b", "c"]);
        assert!(!shells.move_pane("b", None), "already alone");
        // c above a: its own layout goes.
        assert!(shells.move_pane("c", Some(("a", Axis::Column, true))));
        assert_eq!(shells.layout("a").unwrap().terminals(), ["c", "a"]);
        assert_eq!(shells.layouts().len(), 2);
        assert!(!shells.move_pane("c", Some(("c", Axis::Row, false))) && !shells.move_pane("zz", None));
        let saved: Vec<Pane> = store.read_json(LAYOUT_FILE);
        assert_eq!(saved.len(), 2);

        // c over to another workspace: it leaves here, arrives there numbered anew.
        let other_root = std::env::temp_dir().join(crate::model::new_id("cosmo-shells-other"));
        let other_store = Store::new(&other_root);
        let mut other = Shells::restore(&other_store);
        let c = shells.take("c").unwrap();
        assert!(shells.get("c").is_none() && shells.layout("a").unwrap().terminals() == ["a"]);
        assert_eq!(other.adopt(c), "c");
        assert_eq!(other.get("c").map(|s| s.entry.n), Some(1));
        let saved: Vec<ShellEntry> = other_store.read_json(FILE);
        assert_eq!(saved.len(), 1);
        std::fs::remove_dir_all(&root).ok();
        std::fs::remove_dir_all(&other_root).ok();
    }

    /// Each terminal gets the workspace's variables with its own pane id.
    #[test]
    fn pane_env_sets_only_the_pane_id() {
        let base = vec![("A".to_string(), "1".to_string()), ("COSMO_PANE_ID".to_string(), String::new()), ("B".to_string(), "2".to_string())];
        let env = pane_env(&base, "term-7");
        assert_eq!(env.iter().find(|(k, _)| k == "COSMO_PANE_ID").map(|(_, v)| v.as_str()), Some("term-7"));
        assert_eq!(env.len(), 3);
        assert_eq!(env[0], base[0]);
    }

    #[test]
    fn shell_choices_follow_the_settings() {
        use crate::term_settings::{ShellMode, TerminalSettings};
        let mut s = TerminalSettings { shell: ShellChoice::Custom, custom_shell: " /opt/fish ".into(), shell_args: vec!["-l".into(), " ".into(), "-i".into()], ..Default::default() };
        assert_eq!(shell_command(&s, None), ("/opt/fish".to_string(), vec!["-l".to_string(), "-i".to_string()]));
        // A custom shell without a program is the system's.
        s.custom_shell.clear();
        assert_eq!(shell_command(&s, None), shell_command(&TerminalSettings::default(), None));
        if cfg!(windows) {
            assert_eq!(shell_command(&s, Some(ShellChoice::Cmd)).0, "cmd.exe");
            assert_eq!(shell_command(&s, Some(ShellChoice::Wsl)).0, "wsl.exe");
            assert!(shell_command(&s, Some(ShellChoice::System)).0.to_lowercase().contains("pwsh") || shell_command(&s, Some(ShellChoice::System)).0 == "powershell.exe");
        } else {
            s.shell_mode = ShellMode::NonLogin;
            assert!(shell_command(&s, Some(ShellChoice::System)).1.is_empty());
        }
    }

}
