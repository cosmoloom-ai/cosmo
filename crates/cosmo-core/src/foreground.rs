//! Which agent a shell terminal runs in its foreground: an agent the user
//! started by hand (`claude`, `codex`…) in one of Cosmo's terminals.
//!
//! One process snapshot serves every terminal of every workspace for
//! [`SNAPSHOT_FOR`] (see [`snapshot`]). A process is an
//! agent by its executable name, by the name it was started as (argv[0],
//! which wrappers keep), or by what a runtime or shell runs for it
//! (`node …/cli.js`, `pwsh -File claude.ps1`); see [`identify`].
//!
//! - **Unix** ([`select_job`]): the terminal's foreground process group
//!   (the shell's `tpgid`); the shell's own group means it is at its
//!   prompt. The group leader speaks first, then the other members. With
//!   `COSMO_PROCESS_DETECTION=child-groups` (opt-in, for systems that
//!   report no foreground group) the newest group among the shell's
//!   children stands in.
//! - **Windows** ([`select_tree`], no job control): the agents among the
//!   shell's descendants; the outermost one owns the terminal.
//! - **`COSMO_AGENT=<agent>`** in a wrapper's environment names the agent
//!   (`COSMO_AGENT=claude sandbox-run -- claude`), for that foreground
//!   process only; readable on Linux (`/proc/<pid>/environ`) only.
//!
//! Command lines are read only where needed: the foreground group's
//! members (Unix) and the runtimes and shells below a shell (Windows).

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long one process snapshot answers every probe.
const SNAPSHOT_FOR: Duration = Duration::from_millis(1000);

/// One process as the detector sees it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    /// Process group (Unix); 0 on Windows.
    pub pgid: u32,
    /// The foreground group of its controlling terminal (Unix); 0 when
    /// unknown or on Windows.
    pub tpgid: u32,
    /// Executable name (`claude.exe`, `node`).
    pub name: String,
    /// Its command line, when read.
    pub argv: Option<Vec<String>>,
    /// Start order (larger: started later), when known.
    pub start: u64,
}

/// The agent that owns a terminal's foreground.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    /// Agent label (`claude`, `codex`, `agy`…).
    pub agent: &'static str,
    /// The process that matched.
    pub pid: u32,
    /// What matched: the process name, or the `COSMO_AGENT` hint.
    pub process: String,
    /// Named by `COSMO_AGENT`, not by the process.
    pub hinted: bool,
}

/// What a terminal's shell runs now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Foreground {
    /// The shell itself is at its prompt (nothing runs in it).
    Shell,
    /// An agent owns the foreground.
    Agent(Found),
    /// Something else runs (a build, an editor), or it cannot be told.
    Other,
}

/// The environment variable a wrapper sets to name its agent.
pub const HINT_VAR: &str = "COSMO_AGENT";

/// Agent labels (the screen-rule ids, see `detect::catalogue_label`) and
/// the command names their CLIs install or are commonly started as.
const COMMANDS: &[(&str, &[&str])] = &[
    ("agy", &["agy", "antigravity", "antigravity-cli"]),
    ("amp", &["amp", "amp-local"]),
    ("claude", &["claude", "claude-code"]),
    ("cline", &["cline", ".cline"]),
    ("codex", &["codex"]),
    ("copilot", &["copilot", "github-copilot", "ghcs"]),
    ("cursor", &["cursor-agent", "cursor"]),
    ("devin", &["devin", "devin-cli", "devin cli"]),
    ("droid", &["droid"]),
    ("gemini", &["gemini"]),
    ("grok", &["grok", "grok-build"]),
    ("hermes", &["hermes", "hermes-agent"]),
    ("kilo", &["kilo", "kilo-code", "kilo code"]),
    ("kimi", &["kimi", "kimi-code", "kimi code"]),
    ("kiro", &["kiro-cli", "kiro"]),
    ("letta", &["letta", "letta-code", "letta code"]),
    ("maki", &["maki"]),
    ("mastracode", &["mastracode", "mastra-code", "mastra code"]),
    ("muse", &["muse", "muse-code", "muse-cli"]),
    ("omp", &["omp"]),
    ("opencode", &["opencode", "opencode2", "open-code"]),
    ("pi", &["pi"]),
    ("qodercli", &["qodercli", "qoderclicn", "qoder", "qodercn"]),
    ("qwen", &["qwen", "qwen-code", "qwen code"]),
];

/// npm packages whose entry script is the agent, as the folder names that
/// follow `node_modules` (script extension dropped).
const PACKAGE_ENTRIES: &[(&[&str], &str)] = &[
    (&["@earendil-works", "pi-coding-agent", "dist", "cli"], "pi"),
    (&["@earendil-works", "pi-coding-agent", "dist", "bundle", "cli"], "pi"),
    (&["@oh-my-pi", "pi-coding-agent", "dist", "cli"], "omp"),
    (&["@moonshot-ai", "kimi-code", "dist", "main"], "kimi"),
    (&["@qwen-code", "qwen-code", "dist", "index"], "qwen"),
    (&["mastracode", "dist", "cli"], "mastracode"),
    (&["@letta-ai", "letta-code", "letta"], "letta"),
];

/// Extensions a launcher or script name may carry.
const LAUNCHER_EXTENSIONS: &[&str] = &[".exe", ".cmd", ".bat", ".ps1", ".js", ".mjs", ".cjs"];

/// The last component of a path (either separator).
fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).find(|part| !part.is_empty()).unwrap_or(path)
}

/// A command name as compared: lower case, one launcher extension off.
fn stem(name: &str) -> String {
    let lower = name.trim().to_lowercase();
    match LAUNCHER_EXTENSIONS.iter().find_map(|ext| lower.strip_suffix(ext)) {
        Some(bare) => bare.to_owned(),
        None => lower,
    }
}

/// Every known agent label.
pub fn labels() -> impl Iterator<Item = &'static str> {
    COMMANDS.iter().map(|(label, _)| *label)
}

/// The agent label for a process or command name (`claude.exe`,
/// `/usr/bin/codex`, `Claude-Code`).
pub fn lookup(name: &str) -> Option<&'static str> {
    let wanted = stem(file_name(name));
    // Muse ships versioned binaries (`muse-bin-0.1.0-…`).
    if wanted.strip_prefix("muse-bin-").and_then(|v| v.chars().next()).is_some_and(|c| c.is_ascii_digit()) {
        return Some("muse");
    }
    COMMANDS.iter().find(|(_, names)| names.iter().any(|n| *n == wanted)).map(|(label, _)| *label)
}

/// The agent a path names: by its file name, or as a known package's
/// entry script.
fn agent_at(path: &str) -> Option<&'static str> {
    let path = path.trim_matches(['"', '\'']);
    if path.is_empty() || path.starts_with('-') {
        return None;
    }
    lookup(path).or_else(|| {
        let parts: Vec<String> = path.split(['/', '\\']).filter(|p| !p.is_empty()).map(stem).collect();
        PACKAGE_ENTRIES.iter().find_map(|(entry, agent)| {
            let needle: Vec<&str> = std::iter::once("node_modules").chain(entry.iter().copied()).collect();
            parts.windows(needle.len()).any(|w| w.iter().zip(&needle).all(|(a, b)| a == b)).then_some(*agent)
        })
    })
}

/// Programs that run something else: the agent is what they run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Runner {
    Node,
    Python,
    PosixShell,
    Cmd,
    PowerShell,
    /// A terminal multiplexer: what runs inside is its own process tree.
    Multiplexer,
}

fn runner(name: &str) -> Option<Runner> {
    let n = stem(file_name(name));
    let python = n.strip_prefix("python").is_some_and(|v| v.is_empty() || v.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit())));
    Some(match n.as_str() {
        "node" | "bun" => Runner::Node,
        _ if python => Runner::Python,
        "sh" | "bash" | "zsh" | "fish" => Runner::PosixShell,
        "cmd" => Runner::Cmd,
        "powershell" | "pwsh" => Runner::PowerShell,
        "tmux" => Runner::Multiplexer,
        _ => return None,
    })
}

/// Whether `arg` is one of `flags`, with its value attached
/// (`-cprint(1)`, `--eval=…`) or not.
fn is_flag(arg: &str, flags: &[&str]) -> bool {
    flags.iter().any(|flag| match arg.strip_prefix(flag) {
        Some("") => true,
        Some(rest) if flag.starts_with("--") => rest.starts_with('='),
        Some(_) => !flag.starts_with("--"),
        None => false,
    })
}

/// The agent a runtime's arguments start: the script it runs, never an
/// inline program (`inline`) or a module (`module`). Flags in `valued`
/// take the next argument.
fn script_of(args: &[String], inline: &[&str], module: &[&str], valued: &[&str]) -> Option<&'static str> {
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        if arg == "--" {
            return rest.next().and_then(|a| agent_at(a));
        }
        if is_flag(arg, inline) || is_flag(arg, module) {
            return None;
        }
        if !arg.starts_with('-') {
            return agent_at(arg);
        }
        if valued.contains(&arg.as_str()) {
            rest.next();
        }
    }
    None
}

/// The agent a command line typed for cmd.exe or PowerShell starts: its
/// first word, past `&`, `.` and `call`, quoted or not.
fn command_line_agent(text: &str) -> Option<&'static str> {
    let mut rest = text.trim_start();
    loop {
        let (word, after) = match rest.chars().next()? {
            q @ ('"' | '\'') => match rest[1..].split_once(q) {
                Some((inside, after)) => (inside, after),
                None => (&rest[1..], ""),
            },
            _ => rest.split_at(rest.find(char::is_whitespace).unwrap_or(rest.len())),
        };
        let word = word.trim();
        if !(word == "&" || word == "." || word.eq_ignore_ascii_case("call")) {
            return agent_at(word);
        }
        rest = after.trim_start();
    }
}

fn cmd_agent(args: &[String]) -> Option<&'static str> {
    let at = args.iter().position(|a| matches!(a.trim_matches('"').to_ascii_lowercase().as_str(), "/c" | "/k"))?;
    command_line_agent(args.get(at + 1)?)
}

/// PowerShell parameters that take a value (not a script or command).
const POWERSHELL_VALUED: &[&str] =
    &["-configurationname", "-executionpolicy", "-ep", "-ex", "-inputformat", "-outputformat", "-psconsolefile", "-version", "-windowstyle", "-workingdirectory", "-wd"];

fn powershell_agent(args: &[String]) -> Option<&'static str> {
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        // Windows PowerShell also takes `/File`-style switches; a Unix path
        // (`/usr/bin/x`) is not one.
        let lower = arg.trim_matches('"').to_ascii_lowercase();
        let flag = match lower.strip_prefix('/') {
            Some(switch) if !switch.contains(['/', '\\']) => format!("-{switch}"),
            _ => lower,
        };
        match flag.as_str() {
            "-file" | "-f" => return rest.next().and_then(|p| agent_at(p)),
            "-command" | "-c" => return rest.next().and_then(|c| command_line_agent(c)),
            // Base64 UTF-16 script: not worth decoding to guess.
            "-encodedcommand" | "-enc" | "-e" => return None,
            f if POWERSHELL_VALUED.contains(&f) => {
                rest.next();
            }
            f if f.starts_with('-') => {}
            _ => return agent_at(arg),
        }
    }
    None
}

/// What `runner` runs, given its whole argv.
fn run_by(runner: Runner, argv: &[String]) -> Option<&'static str> {
    let args = argv.get(1..).unwrap_or_default();
    match runner {
        Runner::Node => script_of(args, &["-e", "--eval", "-p", "--print"], &[], &["-r", "--require", "--import", "--loader", "--experimental-loader", "--inspect-port"]),
        Runner::Python => script_of(args, &["-c"], &["-m"], &["-W", "-X"]),
        // `-c` may sit in a cluster of short options (`bash -ic …`, `sh -ec …`).
        Runner::PosixShell if args.iter().take_while(|a| a.starts_with('-') && *a != "--").any(|a| !a.starts_with("--") && a.contains('c')) => None,
        Runner::PosixShell => script_of(args, &["-c"], &[], &["-o", "-O"]),
        Runner::Cmd => cmd_agent(args),
        Runner::PowerShell => powershell_agent(args),
        Runner::Multiplexer => None,
    }
}

/// The agent a process is: what it runs when it is a runtime or shell,
/// else its argv[0] or executable name, else argv[0] as a package path.
pub fn identify(p: &Proc) -> Option<&'static str> {
    let argv0 = p.argv.as_ref().and_then(|a| a.first()).map(String::as_str).filter(|a| !a.is_empty());
    let started_as = argv0.unwrap_or(&p.name);
    if let Some(r) = runner(started_as).or_else(|| runner(&p.name)) {
        return run_by(r, p.argv.as_deref()?);
    }
    lookup(started_as).or_else(|| lookup(&p.name)).or_else(|| argv0.and_then(agent_at))
}

fn found(p: &Proc, agent: &'static str, hinted: bool) -> Found {
    let process = if hinted { format!("{HINT_VAR}={agent}") } else { p.name.clone() };
    Found { agent, pid: p.pid, process, hinted }
}

/// Every process under `root`, breadth first.
pub fn descendants(root: u32, procs: &[Proc]) -> Vec<&Proc> {
    below(root, procs).into_iter().map(|(p, _)| p).collect()
}

/// Every process under `root` with its depth (children are 1), breadth
/// first; cycles in stale parent ids are cut.
fn below(root: u32, procs: &[Proc]) -> Vec<(&Proc, usize)> {
    let mut children: HashMap<u32, Vec<&Proc>> = HashMap::new();
    for p in procs.iter().filter(|p| p.pid != p.ppid) {
        children.entry(p.ppid).or_default().push(p);
    }
    let mut out = Vec::new();
    let mut visited = std::collections::HashSet::from([root]);
    let mut queue = VecDeque::from([(root, 0usize)]);
    while let Some((pid, depth)) = queue.pop_front() {
        for child in children.get(&pid).into_iter().flatten() {
            if visited.insert(child.pid) {
                out.push((*child, depth + 1));
                queue.push_back((child.pid, depth + 1));
            }
        }
    }
    out
}

/// Windows: the agents among the shell's descendants, and of those the
/// outermost, which must have all the others below it (an agent that runs
/// another owns the terminal; two unrelated ones cannot be told apart).
pub fn select_tree(shell_pid: u32, procs: &[Proc]) -> Foreground {
    if !procs.iter().any(|p| p.pid == shell_pid) {
        return Foreground::Other;
    }
    let tree = below(shell_pid, procs);
    if tree.is_empty() {
        return Foreground::Shell;
    }
    let agents: Vec<(&Proc, usize, &'static str)> = tree.iter().filter_map(|(p, depth)| identify(p).map(|a| (*p, *depth, a))).collect();
    let Some(&(top, _, agent)) = agents.iter().min_by_key(|(_, depth, _)| *depth) else { return Foreground::Other };
    let under_top: std::collections::HashSet<u32> = below(top.pid, procs).iter().map(|(p, _)| p.pid).collect();
    if agents.iter().all(|(p, _, _)| p.pid == top.pid || under_top.contains(&p.pid)) { Foreground::Agent(found(top, agent, false)) } else { Foreground::Other }
}

/// The process group in the terminal's foreground, or what the shell's
/// state already says (`Shell` at its prompt, `Other` when unknown).
fn foreground_group(shell: &Proc, procs: &[Proc], child_groups: bool) -> Result<u32, Foreground> {
    let group = if shell.tpgid > 0 {
        shell.tpgid
    } else if child_groups {
        // The newest job the shell started (group ids grow with pids).
        let newest = procs.iter().filter(|p| p.ppid == shell.pid && p.pgid > 0 && p.pgid != shell.pgid).map(|p| p.pgid).max();
        newest.ok_or(Foreground::Shell)?
    } else {
        return Err(Foreground::Other);
    };
    if group == shell.pgid { Err(Foreground::Shell) } else { Ok(group) }
}

/// Unix: the agent in the terminal's foreground process group. Strongest
/// first: the group leader's `COSMO_AGENT`, the leader itself, another
/// member's `COSMO_AGENT`, another member that is an agent (preferring one
/// whose argv[0] differs from its executable — a wrapper's name — then a
/// program over a runtime or shell). `hint` reads a process's `COSMO_AGENT`.
pub fn select_job(shell_pid: u32, procs: &[Proc], child_groups: bool, hint: impl Fn(u32) -> Option<String>) -> Foreground {
    let Some(shell) = procs.iter().find(|p| p.pid == shell_pid) else { return Foreground::Other };
    let group = match foreground_group(shell, procs, child_groups) {
        Ok(group) => group,
        Err(known) => return known,
    };
    let mut best: Option<((u8, u8), Found)> = None;
    for p in procs.iter().filter(|p| p.pgid == group) {
        let leader = p.pid == group;
        let hinted = hint(p.pid).and_then(|h| lookup(&h)).map(|a| (if leader { 3 } else { 1 }, 0, found(p, a, true)));
        let named = || {
            let agent = identify(p)?;
            if leader {
                return Some((2, 0, found(p, agent, false)));
            }
            let argv0 = p.argv.as_ref().and_then(|a| a.first()).map(|a| stem(file_name(a)));
            let rank = if argv0.is_some_and(|a| a != stem(&p.name)) {
                3
            } else if runner(&p.name).is_none() {
                2
            } else {
                1
            };
            Some((0, rank, found(p, agent, false)))
        };
        if let Some((stage, rank, f)) = hinted.or_else(named)
            && best.as_ref().is_none_or(|(score, _)| (stage, rank) > *score)
        {
            best = Some(((stage, rank), f));
        }
    }
    best.map_or(Foreground::Other, |(_, f)| Foreground::Agent(f))
}

/// Whether `COSMO_PROCESS_DETECTION=child-groups` is set (Linux, opt-in).
pub fn child_groups_mode() -> bool {
    std::env::var("COSMO_PROCESS_DETECTION").is_ok_and(|v| v.trim().eq_ignore_ascii_case("child-groups"))
}

/// The `COSMO_AGENT` value in a NUL-separated environment block, when it
/// names a known agent.
pub fn hint_in_environ(environ: &[u8]) -> Option<String> {
    let prefix = format!("{HINT_VAR}=");
    let value = environ.split(|b| *b == 0).find_map(|entry| entry.strip_prefix(prefix.as_bytes()))?;
    let value = std::str::from_utf8(value).ok()?;
    lookup(value).is_some().then(|| value.to_owned())
}

/// The system's processes, shared: each workspace with terminals probes on
/// its own clock, and on macOS a snapshot is a `ps` run, so without sharing
/// every open workspace started its own `ps` twice a second. A snapshot
/// younger than [`SNAPSHOT_FOR`] is reused; the lock is held while a new one
/// is taken, so probes arriving together wait for it instead of each
/// taking their own. Called on probe threads only.
fn snapshot() -> Vec<Proc> {
    static LAST: Mutex<Option<(Instant, Vec<Proc>)>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, procs)) = last.as_ref()
        && at.elapsed() < SNAPSHOT_FOR
    {
        return procs.clone();
    }
    let procs = os::processes();
    *last = Some((Instant::now(), procs.clone()));
    procs
}

/// What every one of `shells` (pids) runs in its foreground, from one
/// snapshot of the system's processes.
pub fn probe(shells: &[u32]) -> HashMap<u32, Foreground> {
    if shells.is_empty() {
        return HashMap::new();
    }
    let mut procs = snapshot();
    let mut out = HashMap::with_capacity(shells.len());
    for &shell in shells {
        // The processes whose command line decides, read once.
        let wanted: Vec<u32> = if cfg!(windows) {
            descendants(shell, &procs).iter().filter(|p| p.argv.is_none() && runner(&p.name).is_some()).map(|p| p.pid).collect()
        } else {
            let group = procs.iter().find(|p| p.pid == shell).and_then(|s| foreground_group(s, &procs, child_groups_mode()).ok());
            procs.iter().filter(|p| p.argv.is_none() && Some(p.pgid) == group).map(|p| p.pid).collect()
        };
        for p in procs.iter_mut().filter(|p| wanted.contains(&p.pid)) {
            p.argv = os::command_line(p.pid);
        }
        let now = if cfg!(windows) { select_tree(shell, &procs) } else { select_job(shell, &procs, child_groups_mode(), os::agent_hint) };
        out.insert(shell, now);
    }
    out
}

#[cfg(target_os = "linux")]
mod os {
    use super::Proc;

    /// `/proc/<pid>/stat` (proc(5)): `pid (comm) state ppid pgrp session
    /// tty_nr tpgid …`, field 22 the start time. The name may itself hold
    /// parentheses, so it ends at the last `)`.
    pub fn parse_stat(pid: u32, stat: &str) -> Option<Proc> {
        let (head, tail) = stat.rsplit_once(')')?;
        let name = head.split_once('(')?.1.to_owned();
        let fields: Vec<&str> = tail.split_whitespace().collect();
        // `fields[0]` is the state, field 3 of the line.
        let field = |n: usize| fields.get(n - 3).and_then(|v| v.parse::<i64>().ok()).map_or(0, |v| v.max(0) as u64);
        Some(Proc { pid, ppid: field(4) as u32, pgid: field(5) as u32, tpgid: field(8) as u32, name, argv: None, start: field(22) })
    }

    pub fn processes() -> Vec<Proc> {
        let Ok(entries) = std::fs::read_dir("/proc") else { return Vec::new() };
        entries
            .filter_map(|e| e.ok()?.file_name().to_str()?.parse::<u32>().ok())
            .filter_map(|pid| parse_stat(pid, &std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?))
            .collect()
    }

    pub fn command_line(pid: u32) -> Option<Vec<String>> {
        // Reading the command line of a process in uninterruptible sleep can
        // block (seen on WSL); zombies and dead ones have none.
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let state = stat.rsplit_once(')')?.1.split_whitespace().next()?;
        if matches!(state, "D" | "Z" | "X") {
            return None;
        }
        let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        let argv: Vec<String> = raw.split(|b| *b == 0).filter(|a| !a.is_empty()).map(|a| String::from_utf8_lossy(a).into_owned()).collect();
        (!argv.is_empty()).then_some(argv)
    }

    pub fn agent_hint(pid: u32) -> Option<String> {
        super::hint_in_environ(&std::fs::read(format!("/proc/{pid}/environ")).ok()?)
    }
}

#[cfg(all(unix, not(target_os = "linux")))]
mod os {
    use super::Proc;

    /// One `ps -o pid=,ppid=,pgid=,tpgid=,args=` line.
    pub fn parse_ps_line(line: &str) -> Option<Proc> {
        let mut words = line.split_whitespace();
        let mut id = || words.next()?.parse::<i64>().ok().map(|v| v.max(0) as u32);
        let (pid, ppid, pgid, tpgid) = (id()?, id()?, id()?, id()?);
        let argv: Vec<String> = words.map(str::to_owned).collect();
        let name = argv.first().map(|a| super::file_name(a).to_owned()).unwrap_or_default();
        Some(Proc { pid, ppid, pgid, tpgid, name, argv: Some(argv), start: u64::from(pid) })
    }

    pub fn processes() -> Vec<Proc> {
        let listing = std::process::Command::new("ps")
            .args(["-axww", "-o", "pid=,ppid=,pgid=,tpgid=,args="])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output();
        listing.map(|out| String::from_utf8_lossy(&out.stdout).lines().filter_map(parse_ps_line).collect()).unwrap_or_default()
    }

    /// `ps` already gave every command line.
    pub fn command_line(_pid: u32) -> Option<Vec<String>> {
        None
    }

    /// Another process's environment is not readable here.
    pub fn agent_hint(_pid: u32) -> Option<String> {
        None
    }
}

#[cfg(windows)]
mod os {
    use super::Proc;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, LocalFree};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::Shell::CommandLineToArgvW;

    /// Closes a handle when dropped.
    struct Owned(HANDLE);

    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: the handle was opened by this module and is closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    fn wide_str(buf: &[u16]) -> String {
        String::from_utf16_lossy(&buf[..buf.iter().position(|c| *c == 0).unwrap_or(buf.len())])
    }

    /// Every process, from a toolhelp snapshot (its order is the start order).
    pub fn processes() -> Vec<Proc> {
        // SAFETY: plain Win32 calls on a snapshot handle owned here.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
                return Vec::new();
            }
            let snapshot = Owned(snapshot);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut out = Vec::new();
            let mut more = Process32FirstW(snapshot.0, &mut entry) != 0;
            while more {
                let order = out.len() as u64 + 1;
                out.push(Proc { pid: entry.th32ProcessID, ppid: entry.th32ParentProcessID, name: wide_str(&entry.szExeFile), start: order, ..Proc::default() });
                more = Process32NextW(snapshot.0, &mut entry) != 0;
            }
            out
        }
    }

    /// `UNICODE_STRING`, what the command-line query returns.
    #[repr(C)]
    struct CountedUtf16 {
        bytes: u16,
        capacity: u16,
        text: *const u16,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtQueryInformationProcess(process: HANDLE, class: u32, info: *mut core::ffi::c_void, len: u32, returned: *mut u32) -> i32;
    }

    /// `ProcessCommandLineInformation` (Windows 8.1 on).
    const COMMAND_LINE_CLASS: u32 = 60;

    /// A process's command line, split the way programs split their own
    /// (`CommandLineToArgvW`).
    pub fn command_line(pid: u32) -> Option<Vec<String>> {
        // SAFETY: the handle is checked and owned; the buffer is sized by the
        // first query and 8-byte aligned for the UNICODE_STRING at its start,
        // whose text lies inside the same buffer.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let process = Owned(process);
            let mut size = 0u32;
            NtQueryInformationProcess(process.0, COMMAND_LINE_CLASS, std::ptr::null_mut(), 0, &mut size);
            if size == 0 || size > 1 << 20 {
                return None;
            }
            let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
            if NtQueryInformationProcess(process.0, COMMAND_LINE_CLASS, buffer.as_mut_ptr().cast(), size, &mut size) < 0 {
                return None;
            }
            let counted = &*(buffer.as_ptr() as *const CountedUtf16);
            if counted.text.is_null() || counted.bytes == 0 {
                return None;
            }
            let mut text = std::slice::from_raw_parts(counted.text, counted.bytes as usize / 2).to_vec();
            text.push(0);
            split_command_line(&text)
        }
    }

    /// # Safety
    /// `text` is NUL-terminated.
    unsafe fn split_command_line(text: &[u16]) -> Option<Vec<String>> {
        let mut count = 0i32;
        unsafe {
            let list = CommandLineToArgvW(text.as_ptr(), &mut count);
            if list.is_null() {
                return None;
            }
            let args = std::slice::from_raw_parts(list, count.max(0) as usize)
                .iter()
                .map(|&arg| {
                    let len = (0..).take_while(|&i| *arg.add(i) != 0).count();
                    String::from_utf16_lossy(std::slice::from_raw_parts(arg, len))
                })
                .collect();
            LocalFree(list.cast());
            Some(args)
        }
    }

    /// Another process's environment is not read on Windows.
    pub fn agent_hint(_pid: u32) -> Option<String> {
        None
    }
}

#[cfg(not(any(unix, windows)))]
mod os {
    use super::Proc;

    pub fn processes() -> Vec<Proc> {
        Vec::new()
    }

    pub fn command_line(_pid: u32) -> Option<Vec<String>> {
        None
    }

    pub fn agent_hint(_pid: u32) -> Option<String> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32, name: &str) -> Proc {
        Proc { pid, ppid, name: name.into(), ..Proc::default() }
    }

    fn argv(mut x: Proc, a: &[&str]) -> Proc {
        x.argv = Some(a.iter().map(|s| s.to_string()).collect());
        x
    }

    #[test]
    fn process_names_are_looked_up() {
        assert_eq!(lookup("claude.exe"), Some("claude"));
        assert_eq!(lookup("/usr/local/bin/codex"), Some("codex"));
        assert_eq!(lookup("Cursor-Agent.cmd"), Some("cursor"));
        assert_eq!(lookup("kiro-cli"), Some("kiro"));
        assert_eq!(lookup("C:\\Users\\me\\AppData\\Roaming\\npm\\gemini.ps1"), Some("gemini"));
        assert_eq!(lookup("muse-bin-0.1.0-R708.1"), Some("muse"));
        assert_eq!(lookup("muse-binary"), None);
        assert_eq!(lookup("pwsh.exe"), None);
        assert_eq!(lookup("cargo"), None);
        assert!(labels().all(|l| lookup(l) == Some(l)), "every label is also its own command");
    }

    #[test]
    fn runtimes_name_the_script_they_run() {
        assert_eq!(identify(&argv(p(1, 0, "node"), &["node", "/usr/lib/node_modules/@qwen-code/qwen-code/dist/index.js"])), Some("qwen"));
        assert_eq!(identify(&argv(p(1, 0, "node.exe"), &["node", "C:\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js"])), Some("pi"));
        assert_eq!(identify(&argv(p(1, 0, "node"), &["node", "--no-warnings", "/g/node_modules/@moonshot-ai/kimi-code/dist/main.mjs"])), Some("kimi"));
        assert_eq!(identify(&argv(p(1, 0, "bun"), &["bun", "-r", "./preload.js", "/g/node_modules/mastracode/dist/cli.js", "--yes"])), Some("mastracode"));
        assert_eq!(identify(&argv(p(1, 0, "pwsh.exe"), &["pwsh", "-NoLogo", "-File", "C:\\tools\\claude.ps1"])), Some("claude"));
        assert_eq!(identify(&argv(p(1, 0, "powershell.exe"), &["powershell", "-ExecutionPolicy", "Bypass", "-Command", "& 'C:\\npm\\codex.ps1' --yolo"])), Some("codex"));
        assert_eq!(identify(&argv(p(1, 0, "cmd.exe"), &["cmd", "/d", "/c", "\"codex.cmd\" --yolo"])), Some("codex"));
        assert_eq!(identify(&argv(p(1, 0, "cmd.exe"), &["cmd", "/c", "call gemini"])), Some("gemini"));
        assert_eq!(identify(&argv(p(1, 0, "python3.12"), &["python3.12", "-X", "utf8", "/opt/hermes/hermes-agent", "chat"])), Some("hermes"));
        assert_eq!(identify(&argv(p(1, 0, "bash"), &["bash", "--", "/usr/local/bin/claude"])), Some("claude"));
        // An inline program or a module that mentions an agent is not that agent.
        assert_eq!(identify(&argv(p(1, 0, "node"), &["node", "-e", "require('codex')"])), None);
        assert_eq!(identify(&argv(p(1, 0, "node"), &["node", "--eval=require('codex')"])), None);
        assert_eq!(identify(&argv(p(1, 0, "python3"), &["python3", "-c", "codex"])), None);
        assert_eq!(identify(&argv(p(1, 0, "python3"), &["python3", "-m", "codex"])), None);
        assert_eq!(identify(&argv(p(1, 0, "bash"), &["bash", "-c", "codex"])), None);
        assert_eq!(identify(&argv(p(1, 0, "bash"), &["bash", "-ic", "codex"])), None);
        assert_eq!(identify(&argv(p(1, 0, "pwsh"), &["pwsh", "/usr/local/bin/claude.ps1"])), Some("claude"));
        assert_eq!(identify(&argv(p(1, 0, "powershell.exe"), &["powershell", "/NoProfile", "/File", "claude.ps1"])), Some("claude"));
        assert_eq!(identify(&argv(p(1, 0, "pwsh"), &["pwsh", "-EncodedCommand", "YwBvAGQAZQB4AA=="])), None);
        assert_eq!(identify(&p(1, 0, "bash")), None, "a shell without its command line says nothing");
        assert_eq!(identify(&argv(p(1, 0, "tmux"), &["tmux", "new", "claude"])), None);
        // A wrapper's argv[0] names the agent (nix wrappers).
        assert_eq!(identify(&argv(p(1, 0, ".codex-wrapped"), &["codex", "--yolo"])), Some("codex"));
    }

    #[test]
    fn windows_picks_the_top_agent_below_the_shell() {
        let procs = vec![
            p(10, 1, "pwsh.exe"),
            argv(p(11, 10, "node.exe"), &["node", "C:\\x\\node_modules\\@qwen-code\\qwen-code\\dist\\index.js"]),
            p(12, 11, "claude.exe"),
            p(20, 1, "pwsh.exe"),
            p(21, 20, "cargo.exe"),
            p(30, 1, "cmd.exe"),
            p(40, 1, "pwsh.exe"),
            p(41, 40, "codex.exe"),
            p(42, 40, "gemini.exe"),
        ];
        // The outer agent (qwen) runs the inner one: qwen owns the terminal.
        assert_eq!(select_tree(10, &procs), Foreground::Agent(Found { agent: "qwen", pid: 11, process: "node.exe".into(), hinted: false }));
        assert_eq!(select_tree(20, &procs), Foreground::Other);
        assert_eq!(select_tree(30, &procs), Foreground::Shell);
        assert_eq!(select_tree(99, &procs), Foreground::Other);
        // Two agents side by side: neither owns the terminal.
        assert_eq!(select_tree(40, &procs), Foreground::Other);
        // A parent loop in stale data ends.
        let looped = vec![p(1, 3, "pwsh.exe"), p(2, 1, "x.exe"), p(3, 2, "claude.exe")];
        assert!(matches!(select_tree(1, &looped), Foreground::Agent(Found { agent: "claude", .. })));
    }

    #[test]
    fn unix_reads_the_foreground_group_and_the_wrapper_hint() {
        let shell = Proc { pid: 100, ppid: 1, pgid: 100, tpgid: 200, name: "zsh".into(), ..Proc::default() };
        let wrapper = Proc { pid: 200, ppid: 100, pgid: 200, tpgid: 200, name: "fence".into(), ..Proc::default() };
        let inner = Proc { pid: 201, ppid: 200, pgid: 200, tpgid: 200, name: "codex".into(), ..Proc::default() };
        let procs = vec![shell.clone(), wrapper.clone(), inner];
        // No hint: the member that is an agent.
        assert!(matches!(select_job(100, &procs, false, |_| None), Foreground::Agent(Found { agent: "codex", pid: 201, .. })));
        // COSMO_AGENT on the wrapper wins.
        let hinted = select_job(100, &procs, false, |pid| (pid == 200).then(|| "claude".to_string()));
        assert_eq!(hinted, Foreground::Agent(Found { agent: "claude", pid: 200, process: "COSMO_AGENT=claude".into(), hinted: true }));
        // The shell owns the terminal again.
        let back = vec![Proc { tpgid: 100, ..shell.clone() }, wrapper];
        assert_eq!(select_job(100, &back, false, |_| None), Foreground::Shell);
        // No foreground group: unknown, unless child-groups is on.
        let mut no_tty = procs.clone();
        no_tty[0].tpgid = 0;
        assert_eq!(select_job(100, &no_tty, false, |_| None), Foreground::Other);
        assert!(matches!(select_job(100, &no_tty, true, |_| None), Foreground::Agent(Found { agent: "codex", .. })));
        let alone = vec![Proc { tpgid: 0, ..shell }];
        assert_eq!(select_job(100, &alone, true, |_| None), Foreground::Shell);
    }

    #[test]
    fn unix_prefers_the_leader_then_wrapper_names_then_programs() {
        let shell = Proc { pid: 1, pgid: 1, tpgid: 5, name: "bash".into(), ..Proc::default() };
        let member = |pid: u32, name: &str, args: Option<&[&str]>| Proc { pid, ppid: 5, pgid: 5, tpgid: 5, name: name.into(), argv: args.map(|a| a.iter().map(|s| s.to_string()).collect()), ..Proc::default() };
        // The leader is an agent: it wins over members.
        let procs = vec![shell.clone(), member(5, "gemini", None), member(6, "claude", None)];
        assert!(matches!(select_job(1, &procs, false, |_| None), Foreground::Agent(Found { agent: "gemini", pid: 5, .. })));
        // Leader is a plain program: a member started under another name
        // (a wrapper) beats a program, which beats a runtime.
        let procs = vec![
            shell.clone(),
            member(5, "make", None),
            argv(member(6, "node", None), &["node", "/g/node_modules/@qwen-code/qwen-code/dist/index.js"]),
            member(7, "amp", None),
            argv(member(8, ".claude-wrapped", None), &["claude"]),
        ];
        assert!(matches!(select_job(1, &procs, false, |_| None), Foreground::Agent(Found { agent: "claude", pid: 8, .. })));
        let procs = vec![shell.clone(), member(5, "make", None), argv(member(6, "node", None), &["node", "/g/node_modules/@qwen-code/qwen-code/dist/index.js"]), member(7, "amp", None)];
        assert!(matches!(select_job(1, &procs, false, |_| None), Foreground::Agent(Found { agent: "amp", pid: 7, .. })));
        // Nothing that is an agent: some other program.
        assert_eq!(select_job(1, &[shell.clone(), member(5, "vim", None)], false, |_| None), Foreground::Other);
        // A hint that names no agent is ignored.
        assert_eq!(select_job(1, &[shell, member(5, "vim", None)], false, |_| Some("vim".into())), Foreground::Other);
    }

    #[test]
    fn hints_are_read_from_an_environment_block() {
        assert_eq!(hint_in_environ(b"PATH=/bin\0COSMO_AGENT=claude\0TERM=xterm\0").as_deref(), Some("claude"));
        assert_eq!(hint_in_environ(b"COSMO_AGENT=not-an-agent\0"), None);
        assert_eq!(hint_in_environ(b"HOME=/root\0"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn proc_stat_lines_parse() {
        let p = os::parse_stat(42, "42 (my (odd) name) S 1 42 42 34816 4242 4194560 0 0 0 0 0 0 0 0 20 0 1 0 12345 0 0").unwrap();
        assert_eq!((p.ppid, p.pgid, p.tpgid, p.name.as_str(), p.start), (1, 42, 4242, "my (odd) name", 12345));
    }

    #[cfg(all(unix, not(target_os = "linux")))]
    #[test]
    fn ps_lines_parse() {
        let p = os::parse_ps_line("  812   1  812  900 /usr/local/bin/node /opt/claude/cli.js --resume").unwrap();
        assert_eq!((p.pid, p.ppid, p.pgid, p.tpgid, p.name.as_str()), (812, 1, 812, 900, "node"));
        assert_eq!(p.argv.unwrap(), ["/usr/local/bin/node", "/opt/claude/cli.js", "--resume"]);
    }

    /// A real process named like an agent, started by a real shell, is
    /// found below that shell.
    #[cfg(windows)]
    #[test]
    fn a_fake_agent_below_a_real_shell_is_found() {
        use std::os::windows::process::CommandExt;
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-fg"));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("claude.exe");
        std::fs::copy(r"C:\Windows\System32\PING.EXE", &fake).unwrap();
        let mut shell = std::process::Command::new("cmd.exe")
            .args(["/d", "/c"])
            // cmd.exe reads its own quoting.
            .raw_arg(format!("\"\"{}\" -n 30 127.0.0.1 >NUL\"", fake.display()))
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = shell.id();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut seen = None;
        while std::time::Instant::now() < deadline {
            if let Some(Foreground::Agent(f)) = probe(&[pid]).remove(&pid) {
                seen = Some(f);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = std::process::Command::new("taskkill").args(["/F", "/T", "/PID", &pid.to_string()]).output();
        let _ = shell.wait();
        std::fs::remove_dir_all(&dir).ok();
        let f = seen.expect("the fake agent is found");
        assert_eq!(f.agent, "claude");
        assert!(f.process.eq_ignore_ascii_case("claude.exe"));
    }

    /// The same on Unix, in a real terminal (the foreground group needs one).
    #[cfg(all(unix, feature = "terminal"))]
    #[test]
    fn a_fake_agent_in_a_real_terminal_is_found() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-fg"));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("claude");
        std::fs::copy("/bin/sleep", &fake).unwrap();
        // `set -m`: job control, so the program gets its own foreground group.
        // Where `sleep` is one tool of a multi-call program (uutils coreutils)
        // a copy named `claude` does not run: there the fake is a script, as
        // an agent installed with npm is (`sh …/claude`).
        let plain = std::process::Command::new(&fake).arg("0").status().is_ok_and(|s| s.success());
        if !plain {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(&fake, "#!/bin/sh\nsleep 30\n").unwrap();
            std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let (shell, script) = ("/bin/sh", format!("set -m; '{}' 30; true", fake.display()));
        let t = crate::term::TermSession::spawn(shell, &["-c".into(), script], &dir, &[], 80, 24).unwrap();
        let pid = t.pid().unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut seen = None;
        while std::time::Instant::now() < deadline {
            if let Some(Foreground::Agent(f)) = probe(&[pid]).remove(&pid) {
                seen = Some(f);
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        t.kill();
        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(seen.map(|f| f.agent), Some("claude"));
    }
}
