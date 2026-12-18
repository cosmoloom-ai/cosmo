//! Starting external programs (agent CLIs, git, gh) portably.
//! On Windows, npm installs CLIs as `.cmd` shims that `Command::new` cannot
//! find by name, so we resolve the real file through PATH/PATHEXT first. A
//! known npm/pnpm shim is replaced by what it runs (`node <script>` or the
//! `.exe`): a batch file
//! runs through cmd.exe, which reads `%VAR%`, `&`, `|`… in its arguments
//! again, so text in them could run commands.
//!
//! [`ProcessTree`] keeps a program and everything it starts together, so
//! stopping it (or Cosmo exiting) never leaves grandchildren behind: a Job
//! Object with kill-on-close on Windows (catches `cmd /C` shims and the node
//! processes behind them), the process group on Unix.

use anyhow::{Context, Result, bail};
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

/// Find an executable on PATH (honours PATHEXT on Windows; on Unix only
/// files with an execute bit count, as in a shell).
pub fn which(program: &str) -> Option<PathBuf> {
    let p = Path::new(program);
    if p.components().count() > 1 {
        return p.exists().then(|| p.to_path_buf());
    }
    let exts: Vec<String> = if cfg!(windows) {
        std::env::var("PATHEXT")
            .unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into())
            .split(';')
            .map(|e| e.to_ascii_lowercase())
            .collect()
    } else {
        vec![String::new()]
    };
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for ext in &exts {
            let candidate = dir.join(format!("{program}{ext}"));
            if is_program(&candidate) {
                return Some(candidate);
            }
        }
        if cfg!(windows) && dir.join(program).is_file() && Path::new(program).extension().is_some() {
            return Some(dir.join(program));
        }
    }
    None
}

#[cfg(unix)]
fn is_program(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_program(p: &Path) -> bool {
    p.is_file()
}

/// How to start a program: see [`resolve`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Resolved {
    /// The file to start (the name as given when it is not on PATH).
    pub exe: PathBuf,
    /// Arguments that go before the caller's (the script an npm shim runs).
    pub prefix: Vec<OsString>,
    /// Environment the shim itself would have set (pnpm's `NODE_PATH`).
    pub env: Vec<(String, String)>,
    /// Still a batch file (`.cmd` / `.bat`): Windows starts it through
    /// cmd.exe, which expands `%VAR%` and splits on `&`, `|`… in its
    /// arguments. Free text must not go in them ([`batch_arg_safe`]).
    pub batch: bool,
}

/// Resolve `program` through PATH; on Windows, a known npm / pnpm `.cmd`
/// shim becomes the `node.exe` + script (or `.exe`) it would run, so
/// arguments reach the program as they are. `env` is the child's
/// environment over Cosmo's (its `PATH` finds `node`, its `NODE_PATH` is
/// extended for pnpm shims).
pub fn resolve(program: &str, env: &[(String, String)]) -> Resolved {
    let Some(found) = which(program) else {
        return Resolved { exe: PathBuf::from(program), ..Resolved::default() };
    };
    // Only Windows runs a file through cmd.exe for its extension.
    if !cfg!(windows) || !is_batch(&found) {
        return Resolved { exe: found, ..Resolved::default() };
    }
    resolve_cmd_shim(&found, env).unwrap_or(Resolved { exe: found, batch: true, ..Resolved::default() })
}

fn is_batch(p: &Path) -> bool {
    p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).is_some_and(|e| e == "cmd" || e == "bat")
}

/// Whether cmd.exe, running a batch file, passes `arg` on unchanged once it
/// is quoted the usual way (in `"…"` when it has a space or tab).
/// `%VAR%` and `!VAR!` expand even inside quotes and a `"` ends them, so
/// text with those, a caret or a control character never is; without
/// quotes, `& | < > ( )` are commands.
pub fn batch_arg_safe(arg: &str) -> bool {
    if arg.chars().any(|c| matches!(c, '%' | '!' | '"' | '^') || c.is_control()) {
        return false;
    }
    let quoted = arg.is_empty() || arg.contains([' ', '\t']);
    quoted || !arg.contains(['&', '|', '<', '>', '(', ')'])
}

/// The first of `args` cmd.exe would not pass on unchanged
/// ([`batch_arg_safe`]): a batch file is never started with it.
pub fn unsafe_batch_arg<S: AsRef<str>>(args: &[S]) -> Option<&str> {
    args.iter().map(AsRef::as_ref).find(|a| !batch_arg_safe(a))
}

/// A recognised shim's target, as spelled in it (relative to its folder).
#[derive(Clone, Debug, PartialEq, Eq)]
enum Shim {
    /// `node <script>`, with pnpm's `NODE_PATH` prefix if it sets one.
    Node { script: String, node_path: Option<String> },
    /// A program the shim starts as it is.
    Direct { target: String },
}

/// Recognise exactly the shims npm's and pnpm's `cmd-shim` write;
/// anything else stays a batch file.
fn parse_cmd_shim(contents: &str) -> Option<Shim> {
    use regex::Regex;
    use std::sync::OnceLock;
    const DP0: &str = r"(?:%~dp0|%dp0%)\\?";
    const ECHO_OFF: &str = r"@echo off\n";
    const FIND_DP0: &str = r"GOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n";
    const PATHEXT_STRIP: &str = r"SET PATHEXT=%PATHEXT:;\.JS;=;%";
    const NODE_PATH_BLOCK: &str = r#"(?:@IF NOT DEFINED NODE_PATH \(\n@SET "NODE_PATH=(?P<node_path>[^"\r\n]*)"\n\) ELSE \(\n@SET "NODE_PATH=(?P<node_path_else>[^"\r\n]*)"\n\)\n)?"#;
    static PATTERNS: OnceLock<[Regex; 4]> = OnceLock::new();
    let [prog, branched, npm_direct, pnpm_direct] = PATTERNS.get_or_init(|| {
        let node_exe = format!(r#""{DP0}node\.exe""#);
        let path = |group: &str| format!(r#""{DP0}(?P<{group}>[^"\r\n]+)""#);
        let re = |s: String| Regex::new(&format!("(?i)^{s}$")).expect("shim pattern");
        [
            // Modern npm: the interpreter through %_prog%.
            re(format!(
                r#"{ECHO_OFF}{FIND_DP0}IF EXIST {node_exe} \(\nSET "_prog={DP0}node\.exe"\n\) ELSE \(\nSET "_prog=node"\n{PATHEXT_STRIP}\n\)\nendLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +{} +%\*"#,
                path("script")
            )),
            // Older npm and pnpm: the script in both branches.
            re(format!(
                r#"(?:@SETLOCAL\n)?{NODE_PATH_BLOCK}@?IF EXIST {node_exe} \(\n{node_exe} +{} +%\*\n\) ELSE \(\n(?:@?SETLOCAL\n)?@?{PATHEXT_STRIP}\nnode +{} +%\*\n\)"#,
                path("script"),
                path("script_else")
            )),
            // npm shims of native programs.
            re(format!(r"{ECHO_OFF}(?:{FIND_DP0})?{} +%\*", path("target"))),
            re(format!(r"(?:@SETLOCAL\n)?@?{} +%\*", path("target"))),
        ]
    });
    let canonical = contents
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    // Drive-relative paths and alternate streams (`D:x.js`, `a.js:s`) too.
    let plain = |p: &str| !p.contains(['%', '^', '&', '|', '<', '>', '"', ':', '\r', '\n']) && !p.starts_with(['\\', '/']);
    if let Some(c) = prog.captures(&canonical) {
        let script = &c["script"];
        return plain(script).then(|| Shim::Node { script: script.to_string(), node_path: None });
    }
    if let Some(c) = branched.captures(&canonical) {
        let script = &c["script"];
        if script != &c["script_else"] || !plain(script) {
            return None;
        }
        return match (c.name("node_path"), c.name("node_path_else")) {
            (None, _) => Some(Shim::Node { script: script.to_string(), node_path: None }),
            // Only an exact prepend, with nothing to expand.
            (Some(p), Some(e)) if !p.as_str().contains('%') && e.as_str() == format!("{};%NODE_PATH%", p.as_str()) => {
                Some(Shim::Node { script: script.to_string(), node_path: Some(p.as_str().to_string()) })
            }
            _ => None,
        };
    }
    for re in [npm_direct, pnpm_direct] {
        if let Some(c) = re.captures(&canonical) {
            let target = &c["target"];
            return plain(target).then(|| Shim::Direct { target: target.to_string() });
        }
    }
    None
}

/// The value of `name` in the child's environment (case-insensitive, as on
/// Windows), else Cosmo's own.
fn env_value(env: &[(String, String)], name: &str) -> Option<String> {
    env.iter()
        .rev()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.clone())
        .or_else(|| std::env::var(name).ok())
}

/// What a recognised shim at `shim` runs, when its target exists.
fn resolve_cmd_shim(shim: &Path, env: &[(String, String)]) -> Option<Resolved> {
    const MAX_SHIM_BYTES: u64 = 64 * 1024;
    if !shim.is_absolute() || shim.metadata().ok()?.len() > MAX_SHIM_BYTES {
        return None;
    }
    let parsed = parse_cmd_shim(&std::fs::read_to_string(shim).ok()?)?;
    let dir = shim.parent()?;
    match parsed {
        Shim::Direct { target } => {
            // An extensionless or batch target needs cmd's own lookup.
            let target = dir.join(target);
            let ext = target.extension().map(|e| e.to_string_lossy().to_ascii_lowercase());
            (matches!(ext.as_deref(), Some("exe" | "com")) && target.is_file()).then(|| Resolved { exe: target, ..Resolved::default() })
        }
        Shim::Node { script, node_path } => {
            let script = dir.join(script);
            if !script.is_file() {
                return None;
            }
            let node = shim_node(dir, env)?;
            let env = node_path
                .map(|prefix| {
                    let value = match env_value(env, "NODE_PATH").filter(|v| !v.is_empty()) {
                        Some(existing) => format!("{prefix};{existing}"),
                        None => prefix,
                    };
                    vec![("NODE_PATH".to_string(), value)]
                })
                .unwrap_or_default();
            Some(Resolved { exe: node, prefix: vec![script.into_os_string()], env, batch: false })
        }
    }
}

/// The `node` a shim would run: `node.exe` next to it, else the first
/// `node` on PATH in PATHEXT order, if that is an `.exe` (relative PATH
/// entries depend on the child's folder and are skipped).
fn shim_node(dir: &Path, env: &[(String, String)]) -> Option<PathBuf> {
    let sibling = dir.join("node.exe");
    if sibling.is_file() {
        return Some(sibling);
    }
    let pathext = env_value(env, "PATHEXT")
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC".into());
    let exts: Vec<String> = pathext.split(';').map(|e| e.trim().to_ascii_lowercase()).filter(|e| e.starts_with('.')).collect();
    let path = env_value(env, "PATH").unwrap_or_default();
    for entry in path.split(';') {
        let entry = entry.trim().trim_matches('"');
        if entry.is_empty() || !Path::new(entry).is_absolute() {
            continue;
        }
        for ext in &exts {
            let candidate = Path::new(entry).join(format!("node{ext}"));
            if candidate.is_file() {
                // The first match is what cmd would run: node.com before node.exe.
                return (ext == ".exe").then_some(candidate);
            }
        }
    }
    None
}

/// Variables this process set for itself only (on X11, the renderer's
/// Vulkan drivers: `cosmo-app`'s `linux_gpu`), kept from what it starts
/// while they are set.
static OWN_ENV: std::sync::Mutex<Vec<&'static str>> = std::sync::Mutex::new(Vec::new());

/// `var` was set for this process only: programs it starts do not get it.
pub fn keep_env_to_self(var: &'static str) {
    if let Ok(mut v) = OWN_ENV.lock() {
        v.push(var);
    }
}

/// `var` is no longer set for this process only.
pub fn release_env(var: &str) {
    if let Ok(mut v) = OWN_ENV.lock() {
        v.retain(|k| *k != var);
    }
}

/// Take the variables kept to this process out of `cmd`'s environment.
pub fn scrub_own_env(cmd: &mut Command) {
    if let Ok(v) = OWN_ENV.lock() {
        for k in v.iter() {
            cmd.env_remove(k);
        }
    }
}

/// Build a `Command` for `program` ([`resolve`]d: a known shim runs its
/// target; any other batch file goes through the standard library, which
/// quotes its arguments for cmd.exe), hiding the console window on
/// Windows.
pub fn command(program: &str) -> Command {
    crate::perf::note_spawn(program);
    #[cfg(test)]
    if starts_git(program) {
        GIT_STARTS.with(|n| n.set(n.get() + 1));
    }
    let r = resolve(program, &[]);
    let mut cmd = Command::new(&r.exe);
    scrub_own_env(&mut cmd);
    cmd.args(&r.prefix);
    cmd.envs(r.env.iter().map(|(k, v)| (k, v)));
    if program == "git" {
        // Cosmo reads the repository all the time (status, diff…) while the
        // user and agents write to it: a read must not take the index lock
        // to refresh git's stat cache, or a `git add` or commit that starts
        // at that moment fails with "index.lock: File exists".
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
        // Nobody reads git's terminal: a credential prompt (a fetch, an LFS
        // filter) would wait on the terminal Cosmo was started from, or
        // forever, instead of failing.
        cmd.env("GIT_TERMINAL_PROMPT", "0");
    }
    hide_window(&mut cmd);
    own_group(&mut cmd);
    cmd
}

/// Unix: start the program as the leader of its own process group, so the
/// whole group can be stopped together ([`ProcessTree`]).
#[cfg(unix)]
fn own_group(cmd: &mut Command) {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
}

#[cfg(not(unix))]
fn own_group(_: &mut Command) {}

#[cfg(windows)]
fn hide_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_window(_: &mut Command) {}

/// `program` is git, or `gh` / `glab` (which run git in the repository
/// they are started in, to find it).
fn starts_git(program: &str) -> bool {
    let name = Path::new(program).file_stem().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
    matches!(name.as_str(), "git" | "gh" | "glab")
}

/// The one gate every git start passes: in a folder of a workspace the
/// user has not trusted, git (and gh, glab) start only for what the user asked
/// for ([`crate::git::may_run`]). Everything that starts git here calls
/// this first; code that builds its own [`command`] for git does too.
pub fn git_gate(program: &str, cwd: &Path) -> std::result::Result<(), crate::git::NotTrusted> {
    if starts_git(program) && !crate::git::may_run(cwd) {
        return Err(crate::git::NotTrusted(cwd.to_path_buf()));
    }
    Ok(())
}

#[cfg(test)]
thread_local! {
    /// Git (and gh) processes built on this thread ([`command`]).
    static GIT_STARTS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// How many git (and gh) processes this thread has built so far.
#[cfg(test)]
pub(crate) fn git_starts() -> usize {
    GIT_STARTS.with(std::cell::Cell::get)
}

/// Run to completion and return stdout; fails with stderr on non-zero exit.
pub fn run(program: &str, args: &[&str], cwd: &Path) -> Result<String> {
    git_gate(program, cwd)?;
    let _p = crate::perf::probe("run", || format!("{program} {}", args.join(" ")));
    let out = command(program)
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("could not start {program}"))?;
    if !out.status.success() {
        bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// How a bounded run ([`run_limited`]) ended badly.
#[derive(Debug)]
pub enum RunError {
    /// The program is not installed (or could not start).
    NotStarted(String),
    /// Still running after the time limit; it (and its children) were killed.
    TimedOut,
    /// It exited non-zero: its exit code and stderr (or stdout when stderr is empty).
    Failed { code: Option<i32>, stderr: String },
    /// Not started: git in a workspace the user has not trusted ([`git_gate`]).
    NotTrusted(crate::git::NotTrusted),
}

impl RunError {
    /// As an `anyhow` error, its text as [`std::fmt::Display`] gives it; a
    /// [`RunError::NotTrusted`] stays recognisable
    /// ([`crate::git::is_not_trusted`]).
    pub fn into_error(self) -> anyhow::Error {
        match self {
            RunError::NotTrusted(e) => anyhow::Error::new(e),
            e => anyhow::anyhow!("{e}"),
        }
    }
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::NotStarted(e) => write!(f, "could not start: {e}"),
            RunError::TimedOut => f.write_str("timed out"),
            RunError::Failed { stderr, .. } => f.write_str(stderr.trim()),
            RunError::NotTrusted(e) => e.fmt(f),
        }
    }
}

impl std::error::Error for RunError {}

/// Run to completion with a time limit and extra environment; returns
/// stdout. The program and everything it starts are killed at the limit.
/// Blocking: call it off the UI thread.
pub fn run_limited(program: &str, args: &[&str], cwd: &Path, env: &[(&str, &str)], limit: Duration) -> std::result::Result<String, RunError> {
    run_limited_input(program, args, cwd, env, None, limit)
}

/// [`run_limited`] with `input` written to stdin (then closed).
pub fn run_limited_input(
    program: &str,
    args: &[&str],
    cwd: &Path,
    env: &[(&str, &str)],
    input: Option<&str>,
    limit: Duration,
) -> std::result::Result<String, RunError> {
    stdout_of(run_captured(program, args, cwd, env, input, limit)?)
}

/// [`run_limited`] that also ends early once `cancel` is set (a Cancel
/// button), killing the program and everything it started; it then fails
/// with "cancelled".
pub fn run_cancellable(program: &str, args: &[&str], cwd: &Path, env: &[(&str, &str)], limit: Duration, cancel: &AtomicBool) -> std::result::Result<String, RunError> {
    stdout_of(captured(program, args, cwd, env, None, limit, Bounds { cancel: Some(cancel), ..Bounds::default() })?)
}

/// [`run_limited`] keeping only the last `keep` bytes of what the program
/// prints, from a line's start (a long log's end), however much it prints.
pub fn run_limited_tail(program: &str, args: &[&str], cwd: &Path, env: &[(&str, &str)], limit: Duration, keep: usize) -> std::result::Result<String, RunError> {
    stdout_of(captured(program, args, cwd, env, None, limit, Bounds { tail: Some(keep), ..Bounds::default() })?)
}

/// What else bounds a run besides its time limit.
#[derive(Clone, Copy, Default)]
struct Bounds<'a> {
    /// End it early once this is set.
    cancel: Option<&'a AtomicBool>,
    /// Keep only this many bytes at the end of each output.
    tail: Option<usize>,
}

/// Everything `reader` gives, or with `keep` only its last `keep` bytes,
/// starting at a line (memory stays near `keep` however long it is).
pub fn read_tail(mut reader: impl Read, keep: Option<usize>) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    let Some(keep) = keep else {
        reader.read_to_end(&mut buf)?;
        return Ok(buf);
    };
    let mut chunk = vec![0u8; 64 * 1024];
    let mut cut = false;
    loop {
        let n = match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > keep.saturating_mul(2) {
            buf.drain(..buf.len() - keep);
            cut = true;
        }
    }
    if buf.len() > keep {
        buf.drain(..buf.len() - keep);
        cut = true;
    }
    if cut && let Some(nl) = buf.iter().position(|b| *b == b'\n') {
        buf.drain(..=nl);
    }
    Ok(buf)
}

/// Standard output of a run that succeeded; a failure with its stderr (or
/// stdout when stderr is empty).
fn stdout_of(c: Captured) -> std::result::Result<String, RunError> {
    if !c.success {
        let stderr = if c.stderr.trim().is_empty() { c.stdout } else { c.stderr };
        return Err(RunError::Failed { code: c.code, stderr });
    }
    Ok(c.stdout)
}

/// [`run_limited_input`] keeping both outputs and the exit code whatever
/// it was (a status probe reads all three). `Err` only when it could not
/// start or ran past the limit.
pub fn run_captured(
    program: &str,
    args: &[&str],
    cwd: &Path,
    env: &[(&str, &str)],
    input: Option<&str>,
    limit: Duration,
) -> std::result::Result<Captured, RunError> {
    captured(program, args, cwd, env, input, limit, Bounds::default())
}

fn captured(
    program: &str,
    args: &[&str],
    cwd: &Path,
    env: &[(&str, &str)],
    input: Option<&str>,
    limit: Duration,
    bounds: Bounds<'_>,
) -> std::result::Result<Captured, RunError> {
    let raw = captured_raw(program, args, cwd, env, input, limit, bounds)?;
    let text = |b: Vec<u8>| String::from_utf8_lossy(&b).into_owned();
    Ok(Captured { code: raw.status.code(), success: raw.status.success(), stdout: text(raw.stdout), stderr: text(raw.stderr) })
}

/// [`run_limited`] returning standard output's bytes as they are (a file
/// at a revision: an image is no text).
pub fn run_limited_bytes(program: &str, args: &[&str], cwd: &Path, env: &[(&str, &str)], limit: Duration) -> std::result::Result<Vec<u8>, RunError> {
    let raw = captured_raw(program, args, cwd, env, None, limit, Bounds::default())?;
    if !raw.status.success() {
        let said = if raw.stderr.iter().all(u8::is_ascii_whitespace) { raw.stdout } else { raw.stderr };
        return Err(RunError::Failed { code: raw.status.code(), stderr: String::from_utf8_lossy(&said).into_owned() });
    }
    Ok(raw.stdout)
}

/// How a bounded run exited and what it printed, as bytes.
struct Raw {
    status: std::process::ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn captured_raw(
    program: &str,
    args: &[&str],
    cwd: &Path,
    env: &[(&str, &str)],
    input: Option<&str>,
    limit: Duration,
    bounds: Bounds<'_>,
) -> std::result::Result<Raw, RunError> {
    git_gate(program, cwd).map_err(RunError::NotTrusted)?;
    let _p = crate::perf::probe("run", || format!("{program} {}", args.join(" ")));
    use std::time::Instant;
    let mut child = command(program)
        .args(args)
        .current_dir(cwd)
        .envs(env.iter().copied())
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| RunError::NotStarted(e.to_string()))?;
    let tree = ProcessTree::contain(child.id());
    // Both pipes are drained on their own threads so a chatty program never
    // blocks, and stdin is written on a third: a program that answers while
    // it reads (or never reads) cannot stall Cosmo past the limit.
    fn drain(pipe: Option<impl Read + Send + 'static>, keep: Option<usize>) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || pipe.and_then(|p| read_tail(p, keep).ok()).unwrap_or_default())
    }
    let out = drain(child.stdout.take(), bounds.tail);
    let err = drain(child.stderr.take(), bounds.tail);
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        let text = text.to_string();
        // A program that exits without reading closes the pipe; that is not an error here.
        std::thread::spawn(move || {
            let _ = stdin.write_all(text.as_bytes());
        });
    }
    let deadline = Instant::now() + limit;
    let cancelled = || bounds.cancel.is_some_and(|c| c.load(Ordering::Relaxed));
    let Some(status) = wait_bounded(child, tree.as_ref(), deadline, bounds.cancel)? else {
        return Err(if cancelled() { RunError::Failed { code: None, stderr: "cancelled".into() } } else { RunError::TimedOut });
    };
    // Whatever it left running would hold the pipes open (and the reads
    // with them); what it wrote stays readable.
    if let Some(t) = &tree {
        t.kill();
    }
    Ok(Raw { status, stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default() })
}

/// How often a run with a Cancel flag looks at it.
const CANCEL_CHECK: Duration = Duration::from_millis(20);

/// Wait for `child` until `deadline` or until `cancel` is set. Its exit
/// status, or `None` when it was stopped first: then it and everything it
/// started were killed, and it was reaped (no zombie).
///
/// The wait blocks on a thread of its own, so a program that ends at once
/// is answered at once (a read of git takes a few milliseconds; looking
/// every 20 ms would add up to 20 to each). It is killed through `tree`,
/// which needs no hold of the child; without one (it could not be made)
/// the child stays here and is looked at every [`CANCEL_CHECK`] instead.
fn wait_bounded(
    mut child: std::process::Child,
    tree: Option<&ProcessTree>,
    deadline: std::time::Instant,
    cancel: Option<&AtomicBool>,
) -> std::result::Result<Option<std::process::ExitStatus>, RunError> {
    use std::sync::mpsc::{RecvTimeoutError, channel};
    use std::time::Instant;
    let cancelled = || cancel.is_some_and(|c| c.load(Ordering::Relaxed));
    let Some(tree) = tree else {
        loop {
            match child.try_wait() {
                Ok(Some(s)) => return Ok(Some(s)),
                Ok(None) if Instant::now() >= deadline || cancelled() => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Ok(None);
                }
                Ok(None) => std::thread::sleep(CANCEL_CHECK),
                Err(e) => return Err(RunError::NotStarted(e.to_string())),
            }
        }
    };
    let (tx, rx) = channel();
    std::thread::Builder::new()
        .name("process-wait".into())
        .spawn(move || {
            let _ = tx.send(child.wait());
        })
        .map_err(|e| RunError::NotStarted(e.to_string()))?;
    let exited = |r: std::io::Result<std::process::ExitStatus>| r.map(Some).map_err(|e| RunError::NotStarted(e.to_string()));
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let slice = if cancel.is_some() { left.min(CANCEL_CHECK) } else { left };
        match rx.recv_timeout(slice) {
            Ok(r) => return exited(r),
            Err(RecvTimeoutError::Disconnected) => return Err(RunError::NotStarted("the wait for the program ended without its status".into())),
            Err(RecvTimeoutError::Timeout) if Instant::now() >= deadline || cancelled() => {
                // It may have ended just now: that is an exit, not a stop.
                if let Ok(r) = rx.try_recv() {
                    return exited(r);
                }
                tree.kill();
                // The waiting thread reaps it; should the kill not take, it
                // still does once the program ends.
                let _ = rx.recv_timeout(Duration::from_secs(5));
                return Ok(None);
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

/// What a bounded run ([`run_captured`]) printed and how it exited.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Captured {
    pub code: Option<i32>,
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

/// A process and all its descendants. Dropping it kills whatever is still
/// running (Windows: closing the job; Unix: the process group).
pub struct ProcessTree {
    #[cfg(windows)]
    job: usize,
    #[cfg(unix)]
    pgid: i32,
    /// Unix: the group was signalled once its leader was gone. Once the
    /// group is empty its id may be handed to a new process (another
    /// agent's), so it is never signalled again.
    #[cfg(unix)]
    spent: std::sync::atomic::AtomicBool,
    #[cfg(not(any(windows, unix)))]
    _pid: u32,
}

impl ProcessTree {
    /// Hold `pid` and every process it starts from now on. On Unix `pid`
    /// must lead its own process group (a PTY child, which `setsid`s, or a
    /// [`command`]).
    pub fn contain(pid: u32) -> Option<ProcessTree> {
        #[cfg(windows)]
        {
            win::contain(pid).map(|job| ProcessTree { job })
        }
        #[cfg(unix)]
        {
            let pgid = i32::try_from(pid).ok().filter(|&p| p > 0)?;
            Some(ProcessTree { pgid, spent: std::sync::atomic::AtomicBool::new(false) })
        }
        #[cfg(not(any(windows, unix)))]
        {
            Some(ProcessTree { _pid: pid })
        }
    }

    /// Kill the process and all its descendants now.
    pub fn kill(&self) {
        #[cfg(windows)]
        win::terminate(self.job);
        #[cfg(unix)]
        self.kill_group();
    }

    /// The process itself has exited (and was reaped). Unix: what it left
    /// in its group goes now, while the group id is still theirs (the
    /// kernel hangs up the PTY's foreground group then anyway). Windows:
    /// the job holds them until the tree is killed or dropped.
    pub fn leader_exited(&self) {
        #[cfg(unix)]
        self.kill_group();
    }

    #[cfg(unix)]
    fn kill_group(&self) {
        if !self.spent.swap(true, std::sync::atomic::Ordering::AcqRel) {
            // SAFETY: plain syscall on a process group id we own.
            unsafe {
                libc::killpg(self.pgid, libc::SIGKILL);
            }
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        #[cfg(windows)]
        win::close(self.job);
        #[cfg(unix)]
        self.kill_group();
    }
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject, TerminateJobObject,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    /// A new kill-on-close job holding `pid`; the job handle as an integer.
    pub fn contain(pid: u32) -> Option<usize> {
        // SAFETY: Win32 calls with valid arguments; every handle we open is
        // closed on every path (the job handle by `close`).
        unsafe {
            let job: HANDLE = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            let assigned = ok != 0 && !process.is_null() && AssignProcessToJobObject(job, process) != 0;
            if !process.is_null() {
                CloseHandle(process);
            }
            if !assigned {
                CloseHandle(job);
                return None;
            }
            Some(job as usize)
        }
    }

    pub fn terminate(job: usize) {
        // SAFETY: `job` is a live job handle owned by a ProcessTree.
        unsafe {
            TerminateJobObject(job as HANDLE, 1);
        }
    }

    pub fn close(job: usize) {
        // SAFETY: closing the handle we own; kill-on-close ends the tree.
        unsafe {
            CloseHandle(job as HANDLE);
        }
    }
}

/// Run with text on stdin and return stdout, within `limit` (the program
/// and everything it started are killed then).
pub fn run_with_stdin(program: &str, args: &[String], cwd: &Path, env: &[(String, String)], input: &str, limit: Duration) -> Result<String> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let env: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    match run_limited_input(program, &args, cwd, &env, Some(input), limit) {
        Ok(out) => Ok(out),
        Err(RunError::NotStarted(e)) => Err(anyhow::anyhow!(e)).with_context(|| format!("could not start {program}")),
        Err(RunError::TimedOut) => bail!("{program} did not finish within {} s", limit.as_secs()),
        Err(e) => Err(e.into_error()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    /// Cosmo's git reads never take the index lock (a commit or `git add`
    /// at the same moment would fail); other programs' environments are
    /// left alone.
    #[test]
    fn git_runs_without_optional_locks() {
        let env = |p: &str| command(p).get_envs().find(|(k, _)| *k == "GIT_OPTIONAL_LOCKS").and_then(|(_, v)| v.map(|v| v.to_os_string()));
        assert_eq!(env("git"), Some("0".into()));
        assert_eq!(env("cargo"), None);
        let prompt = command("git").get_envs().find(|(k, _)| *k == "GIT_TERMINAL_PROMPT").and_then(|(_, v)| v.map(|v| v.to_os_string()));
        assert_eq!(prompt, Some("0".into()), "git never waits on a terminal prompt");
    }

    fn crlf(lines: &[&str]) -> String {
        lines.iter().map(|l| format!("{l}\r\n")).collect()
    }

    /// Verbatim Windows 11 shims (fixtures): npm's for a node script.
    fn npm_codex_cmd() -> String {
        crlf(&[
            "@ECHO off",
            "GOTO start",
            ":find_dp0",
            "SET dp0=%~dp0",
            "EXIT /b",
            ":start",
            "SETLOCAL",
            "CALL :find_dp0",
            "",
            "IF EXIST \"%dp0%\\node.exe\" (",
            "  SET \"_prog=%dp0%\\node.exe\"",
            ") ELSE (",
            "  SET \"_prog=node\"",
            "  SET PATHEXT=%PATHEXT:;.JS;=;%",
            ")",
            "",
            "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*",
        ])
    }

    #[test]
    fn known_shims_are_seen_through() {
        assert_eq!(
            parse_cmd_shim(&npm_codex_cmd()),
            Some(Shim::Node { script: r"node_modules\@openai\codex\bin\codex.js".into(), node_path: None })
        );
        // npm's shim of a native program.
        let direct = crlf(&["@ECHO off", r#""%~dp0node_modules\agent-browser\bin\agent-browser-win32-x64.exe" %*"#]);
        assert_eq!(parse_cmd_shim(&direct), Some(Shim::Direct { target: r"node_modules\agent-browser\bin\agent-browser-win32-x64.exe".into() }));
        // pnpm: the script in both branches, with its NODE_PATH.
        let pnpm = crlf(&[
            "@SETLOCAL",
            "@IF NOT DEFINED NODE_PATH (",
            r#"  @SET "NODE_PATH=C:\r\node_modules\.pnpm\node_modules""#,
            ") ELSE (",
            r#"  @SET "NODE_PATH=C:\r\node_modules\.pnpm\node_modules;%NODE_PATH%""#,
            ")",
            r#"@IF EXIST "%~dp0\node.exe" ("#,
            r#"  "%~dp0\node.exe"  "%~dp0\..\vitest\vitest.mjs" %*"#,
            ") ELSE (",
            "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
            r#"  node  "%~dp0\..\vitest\vitest.mjs" %*"#,
            ")",
        ]);
        assert_eq!(
            parse_cmd_shim(&pnpm),
            Some(Shim::Node { script: r"..\vitest\vitest.mjs".into(), node_path: Some(r"C:\r\node_modules\.pnpm\node_modules".into()) })
        );
        // A bare alias, a shim whose target would be read by cmd, any other script: not shims.
        assert_eq!(parse_cmd_shim(&crlf(&["@echo off", "pnpm %*"])), None);
        assert_eq!(parse_cmd_shim(&npm_codex_cmd().replace(r"node_modules\@openai", r"node_modules\a&b")), None);
        assert_eq!(parse_cmd_shim(&npm_codex_cmd().replace(r"%dp0%\node_modules", r"%dp0%\C:\node_modules")), None);
        assert_eq!(parse_cmd_shim(&crlf(&["@echo off", "echo %* >> args.txt"])), None);
    }

    #[test]
    fn batch_arguments_cmd_would_change_are_not_safe() {
        assert!(batch_arg_safe("fix the login bug"));
        assert!(batch_arg_safe(r"Read the Cosmo task brief at C:\Users\a b\R&D (x)\.cosmo\runs\r-1.prompt.md and follow it."));
        assert!(batch_arg_safe("--model=opus"));
        // Expanded even in quotes, or ending them.
        assert!(!batch_arg_safe("echo %PATH% please"));
        assert!(!batch_arg_safe("hi! there"));
        assert!(!batch_arg_safe(r#"say "hi" & calc"#));
        assert!(!batch_arg_safe("a ^ b"));
        assert!(!batch_arg_safe("two\nlines"));
        // Unquoted (no space), these are commands.
        assert!(!batch_arg_safe("a&calc"));
        assert!(!batch_arg_safe("x|more"));
        assert!(!batch_arg_safe("f(x)"));
        // Every argument counts, not only the prompt.
        assert_eq!(unsafe_batch_arg(&["--resume", "4f1c-9a", "--", "fix it"]), None);
        assert_eq!(unsafe_batch_arg(&["--resume", "x&calc", "--", "fix it"]), Some("x&calc"));
    }

    #[cfg(windows)]
    #[test]
    fn an_npm_shim_runs_its_node_script_directly() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-shim"));
        let script = dir.join(r"node_modules\@openai\codex\bin\codex.js");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, "").unwrap();
        std::fs::write(dir.join("node.exe"), "").unwrap();
        let shim = dir.join("codex.cmd");
        std::fs::write(&shim, npm_codex_cmd()).unwrap();
        let r = resolve(&shim.display().to_string(), &[]);
        assert_eq!(r.exe, dir.join("node.exe"));
        assert_eq!(r.prefix, vec![script.into_os_string()]);
        assert!(!r.batch && r.env.is_empty());
        // Any other batch file stays one.
        let other = dir.join("agent.cmd");
        std::fs::write(&other, crlf(&["@echo off", "echo %*"])).unwrap();
        let r = resolve(&other.display().to_string(), &[]);
        assert!(r.batch && r.exe == other && r.prefix.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A batch file run through `command` gets its arguments as they are:
    /// `%VAR%` is not expanded and `&` starts nothing.
    #[cfg(windows)]
    #[test]
    fn batch_files_get_their_arguments_literally() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-bat"));
        std::fs::create_dir_all(&dir).unwrap();
        let bat = dir.join("echo-args.cmd");
        // Like an npm shim, it passes `%*` on.
        std::fs::write(&bat, crlf(&["@echo off", "echo %*"])).unwrap();
        let out = command(&bat.display().to_string())
            .arg("%COSMO_TEST_SECRET% & echo INJECTED")
            .env("COSMO_TEST_SECRET", "leaked")
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&out.stdout);
        assert!(!out.contains("leaked") && !out.lines().any(|l| l.trim() == "INJECTED"), "{out}");
        assert!(out.contains("%COSMO_TEST_SECRET% & echo INJECTED"), "{out}");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A program that sleeps (Windows: through cmd, so a child holds the pipes too).
    fn sleeper() -> (&'static str, Vec<&'static str>) {
        if cfg!(windows) { ("cmd", vec!["/C", "ping -n 30 127.0.0.1 >NUL"]) } else { ("sh", vec!["-c", "sleep 30"]) }
    }

    #[test]
    fn a_hung_program_is_killed_at_the_limit() {
        let (program, args) = sleeper();
        let started = Instant::now();
        let r = run_limited(program, &args, &std::env::temp_dir(), &[], Duration::from_millis(500));
        assert!(matches!(r, Err(RunError::TimedOut)), "{r:?}");
        assert!(started.elapsed() < Duration::from_secs(10));

        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        let started = Instant::now();
        let r = run_with_stdin(program, &args, &std::env::temp_dir(), &[], "never read", Duration::from_millis(500));
        assert!(r.is_err_and(|e| e.to_string().contains("did not finish")));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    /// A program that ends at once is answered at once: no wait in steps
    /// (each used to cost up to 20 ms, and nearly every run paid it all).
    #[cfg(unix)]
    #[test]
    fn a_quick_program_is_answered_at_once() {
        let mut took: Vec<Duration> = (0..21)
            .map(|_| {
                let started = Instant::now();
                assert_eq!(run_limited("sh", &["-c", "echo hi"], &std::env::temp_dir(), &[], Duration::from_secs(30)).unwrap(), "hi\n");
                started.elapsed()
            })
            .collect();
        took.sort();
        // The median: other tests share the machine.
        assert!(took[10] < Duration::from_millis(12), "{took:?}");
        // Cancellable runs too, with the flag never set.
        let cancel = AtomicBool::new(false);
        let started = Instant::now();
        assert!(run_cancellable("sh", &["-c", "exit 3"], &std::env::temp_dir(), &[], Duration::from_secs(30), &cancel).is_err_and(|e| matches!(e, RunError::Failed { code: Some(3), .. })));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    /// A process id that is gone for good: not running, and not left
    /// unreaped (a zombie still answers signal 0).
    #[cfg(unix)]
    fn gone(pid: i32) -> bool {
        // SAFETY: signal 0 only checks that the process exists.
        unsafe { libc::kill(pid, 0) == -1 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) }
    }

    /// Past the limit, or cancelled, the program and what it started are
    /// killed, and the program is reaped.
    #[cfg(unix)]
    #[test]
    fn a_stopped_program_and_its_children_are_killed_and_reaped() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-stop"));
        std::fs::create_dir_all(&dir).unwrap();
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        for how in ["limit", "cancel"] {
            let pids = dir.join(format!("{how}.pids"));
            let script = format!("sleep 30 & echo $$ $! > '{}'; wait", pids.display());
            let flag = cancel.clone();
            if how == "cancel" {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(400));
                    flag.store(true, Ordering::Relaxed);
                });
            }
            let started = Instant::now();
            let r = match how {
                "limit" => run_limited("sh", &["-c", &script], &dir, &[], Duration::from_millis(400)),
                _ => run_cancellable("sh", &["-c", &script], &dir, &[], Duration::from_secs(60), &cancel),
            };
            assert!(started.elapsed() < Duration::from_secs(10), "{how}");
            match how {
                "limit" => assert!(matches!(r, Err(RunError::TimedOut)), "{r:?}"),
                _ => assert!(matches!(&r, Err(RunError::Failed { stderr, .. }) if stderr == "cancelled"), "{r:?}"),
            }
            let text = std::fs::read_to_string(&pids).unwrap();
            let ids: Vec<i32> = text.split_whitespace().map(|p| p.parse().unwrap()).collect();
            assert!(gone(ids[0]), "{how}: the program was reaped");
            // The orphaned child is reaped by the system, a moment later.
            let until = Instant::now() + Duration::from_secs(5);
            while !gone(ids[1]) && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(20));
            }
            assert!(gone(ids[1]), "{how}: what it started was killed");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_tail_keeps_whole_last_lines() {
        let text: String = (0..10_000).map(|i| format!("line {i}\n")).collect();
        let all = read_tail(text.as_bytes(), None).unwrap();
        assert_eq!(all.len(), text.len());
        let tail = String::from_utf8(read_tail(text.as_bytes(), Some(100)).unwrap()).unwrap();
        assert!(tail.len() <= 100 && tail.starts_with("line ") && tail.ends_with("line 9999\n"), "{tail}");
        assert_eq!(read_tail("short\n".as_bytes(), Some(100)).unwrap(), b"short\n");
    }

    #[test]
    fn a_cancelled_run_stops_at_once() {
        let (program, args) = sleeper();
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            flag.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let r = run_cancellable(program, &args, &std::env::temp_dir(), &[], Duration::from_secs(60), &cancel);
        assert!(matches!(&r, Err(RunError::Failed { stderr, .. }) if stderr == "cancelled"), "{r:?}");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    /// A program that answers while it reads: with stdin written before
    /// its output was drained, both pipes filled and neither side moved.
    #[test]
    fn large_input_and_output_do_not_deadlock() {
        let (program, args): (&str, &[&str]) = if cfg!(windows) { ("findstr", &["/R", "."]) } else { ("cat", &[]) };
        let input: String = (0..40_000).map(|i| format!("line {i} of the input\n")).collect();
        let started = Instant::now();
        let out = run_limited_input(program, args, &std::env::temp_dir(), &[], Some(&input), Duration::from_secs(60)).unwrap();
        assert!(started.elapsed() < Duration::from_secs(30));
        assert_eq!(out.lines().count(), 40_000);
        assert!(out.lines().last().is_some_and(|l| l.trim() == "line 39999 of the input"));
    }
}
