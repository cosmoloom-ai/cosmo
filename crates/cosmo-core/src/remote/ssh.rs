//! Reaching SSH machines through the system's OpenSSH client (`ssh`);
//! Cosmo carries no SSH implementation of its own.
//!
//! - A terminal or an agent on a machine is `ssh -t <destination>
//!   '<script>'` in a local terminal: host-key questions, passphrases and
//!   one-time codes are asked and answered there, and nothing is kept.
//! - Screen traffic is compressed (`-C`). When the user's configuration
//!   sets no keepalive, Cosmo adds its own so a dead link is noticed.
//! - Checks in the background never ask anything (`BatchMode=yes`); a key
//!   behind a passphrase must be in the agent, else the check says
//!   "authentication" and the user connects once in a terminal. On Linux
//!   and macOS these share a private ControlMaster connection; Windows'
//!   OpenSSH has none, and interactive terminals never use one.
//! - A port forward is `ssh -N -L 127.0.0.1:<local>:localhost:<remote>`,
//!   a child of the app that stops with it. Ports below 1024 of the
//!   machine are forwarded to a port above 20000 here.

use super::machines::Machine;
use std::path::{Path, PathBuf};

/// Seconds between keepalive probes Cosmo adds, and how many may go
/// unanswered.
const KEEPALIVE_SECS: u32 = 20;
const KEEPALIVE_MISSES: u32 = 4;
/// How long a shared background connection outlives its last use.
const SHARED_LINGER_SECS: u32 = 300;
/// Where privileged ports of a machine land here: `p` → `PRIVILEGED_SHIFT + p`.
const PRIVILEGED_SHIFT: u16 = 20000;

/// The `ssh` program: from PATH, else Windows' own copy in System32\OpenSSH.
pub fn program() -> String {
    if let Some(found) = crate::process::which("ssh") {
        return found.display().to_string();
    }
    if cfg!(windows)
        && let Some(root) = std::env::var_os("SystemRoot")
    {
        let builtin = PathBuf::from(root).join("System32").join("OpenSSH").join("ssh.exe");
        if builtin.is_file() {
            return builtin.display().to_string();
        }
    }
    "ssh".to_string()
}

/// `s` as one word for a POSIX shell: as it is when it is plainly safe,
/// else in single quotes (`'` written as `'\''`).
pub fn sh_quote(s: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '=' | '@' | '%' | '+' | ',');
    if !s.is_empty() && s.chars().all(plain) {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        if c == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// A folder on the machine for `cd`: a leading `~` stays outside the
/// quotes, so the remote shell turns it into the home folder.
pub fn sh_path(p: &str) -> String {
    match p.strip_prefix('~') {
        _ if p.is_empty() => "~".into(),
        Some("") | Some("/") => "~".into(),
        Some(rest) if rest.starts_with('/') => format!("~/{}", sh_quote(&rest[1..])),
        _ => sh_quote(p),
    }
}

/// What a terminal on the machine runs: go to `path`, then the user's login
/// shell, or `command` (already a shell line) through it so the user's PATH
/// applies. When the folder is missing on the machine the user is told and
/// the shell starts in the home folder.
pub fn script(path: &str, command: Option<&str>) -> String {
    let cd = format!("cd {}", sh_path(path));
    let login = "\"${SHELL:-/bin/sh}\"";
    match command {
        Some(line) => format!("{cd} && exec {login} -lc {}", sh_quote(line)),
        None => {
            let shown: String = path.chars().filter(|c| !matches!(c, '"' | '\\' | '$' | '`')).collect();
            format!("{cd} 2>/dev/null || echo \"cosmo: there is no {shown} on this machine; starting in your home folder\" >&2; exec {login} -l")
        }
    }
}

/// A shell line that runs `program` with `args` and `env` set for it.
/// Variables whose names a shell would not take are left out.
pub fn command_line(program: &str, args: &[String], env: &[(String, String)]) -> String {
    let good_name = |k: &str| !k.is_empty() && !k.starts_with(|c: char| c.is_ascii_digit()) && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let assignments = env.iter().filter(|(k, _)| good_name(k)).map(|(k, v)| format!("{k}={}", sh_quote(v)));
    let words = std::iter::once(program).chain(args.iter().map(String::as_str)).map(sh_quote);
    assignments.chain(words).collect::<Vec<_>>().join(" ")
}

/// How an `ssh` run is made.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Opts {
    /// A terminal on the machine (`-t`).
    pub tty: bool,
    /// Never ask anything (background checks).
    pub batch: bool,
    /// Compress (`-C`).
    pub compress: bool,
    /// Give up connecting after this many seconds.
    pub timeout_secs: Option<u32>,
}

/// The folder of the shared background connections (Linux, macOS).
fn shared_dir() -> Option<PathBuf> {
    (!cfg!(windows)).then(|| crate::config::AppConfig::dir().join("ssh"))
}

/// Everything before the remote command. `own_keepalive`: the user's
/// configuration already sets one; `shared`: the folder of the shared
/// connection to use, if any.
pub fn args_with(m: &Machine, o: Opts, own_keepalive: bool, shared: Option<&Path>) -> Vec<String> {
    let mut a: Vec<String> = vec![];
    let mut option = |kv: String| {
        a.push("-o".into());
        a.push(kv);
    };
    if o.batch {
        option("BatchMode=yes".into());
    }
    if let Some(secs) = o.timeout_secs {
        option(format!("ConnectTimeout={secs}"));
    }
    if !own_keepalive {
        option(format!("ServerAliveInterval={KEEPALIVE_SECS}"));
        option(format!("ServerAliveCountMax={KEEPALIVE_MISSES}"));
    }
    if let Some(dir) = shared {
        option("ControlMaster=auto".into());
        // `%C` is a hash of the connection's endpoints (ssh_config(5)).
        option(format!("ControlPath={}", dir.join("%C").display()));
        option(format!("ControlPersist={SHARED_LINGER_SECS}"));
    }
    let mut flags: Vec<String> = vec![];
    if o.tty {
        flags.push("-t".into());
    }
    if o.compress {
        flags.push("-C".into());
    }
    flags.extend(a);
    if let Some(p) = m.port {
        flags.push("-p".into());
        flags.push(p.to_string());
    }
    // Nothing after `--` is read as an option, whatever the destination says.
    flags.push("--".into());
    flags.push(m.target.clone());
    flags
}

/// [`args_with`] for this computer: the keepalive question answered from
/// the user's configuration; background runs share a connection,
/// interactive ones never do.
pub fn args(m: &Machine, o: Opts) -> Vec<String> {
    let own_keepalive = super::ssh_config::user_resolve(m.host()).keepalive;
    let shared = if o.batch { shared_dir().filter(|d| std::fs::create_dir_all(d).is_ok()) } else { None };
    args_with(m, o, own_keepalive, shared.as_deref())
}

fn terminal(m: &Machine, path: &str, command: Option<&str>) -> (String, Vec<String>) {
    let mut a = args(m, Opts { tty: true, compress: true, ..Opts::default() });
    a.push(script(path, command));
    (program(), a)
}

/// A login shell in `path` on the machine.
pub fn shell_argv(m: &Machine, path: &str) -> (String, Vec<String>) {
    terminal(m, path, None)
}

/// The shell line `cmdline` in `path` on the machine, in a terminal.
pub fn exec_argv(m: &Machine, path: &str, cmdline: &str) -> (String, Vec<String>) {
    terminal(m, path, Some(cmdline))
}

/// Run `cmdline` on the machine without a terminal or questions and give
/// its output. Blocks (at most `secs` plus a little).
pub fn run(m: &Machine, cmdline: &str, secs: u32) -> Result<String, crate::process::RunError> {
    let mut a = args(m, Opts { batch: true, timeout_secs: Some(secs.min(30)), ..Opts::default() });
    a.push(cmdline.to_string());
    let words: Vec<&str> = a.iter().map(String::as_str).collect();
    crate::process::run_limited(&program(), &words, &std::env::temp_dir(), &[], std::time::Duration::from_secs(u64::from(secs) + 5))
}

/// Whether a machine can be reached.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", content = "detail", rename_all = "lowercase")]
pub enum Status {
    Online,
    /// Signing in failed or needs an answer (passphrase, password, code).
    Auth(String),
    /// The machine's host key is unknown or changed: check it in a terminal.
    HostKey(String),
    Error(String),
}

/// What OpenSSH says when it fails, by kind (lower-case pieces of its messages).
const HOST_KEY_SIGNS: &[&str] = &["host key verification failed", "remote host identification has changed", "no matching host key", "host key for"];
const AUTH_SIGNS: &[&str] = &["permission denied", "authentication", "passphrase", "too many authentication failures"];

/// The [`Status`] that a failed `ssh` run's error output tells of.
pub fn classify(stderr: &str) -> Status {
    let lower = stderr.to_ascii_lowercase();
    let last = stderr.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or("").to_string();
    let says = |signs: &[&str]| signs.iter().any(|s| lower.contains(s));
    if says(HOST_KEY_SIGNS) {
        Status::HostKey(last)
    } else if says(AUTH_SIGNS) {
        Status::Auth(last)
    } else if last.is_empty() {
        Status::Error("ssh failed without saying why".into())
    } else {
        Status::Error(last)
    }
}

/// Try the machine now with a command that does nothing. Blocks (about
/// 15 seconds at most).
pub fn probe(m: &Machine) -> Status {
    use crate::process::RunError;
    match run(m, "true", 10) {
        Ok(_) => Status::Online,
        Err(RunError::Failed { stderr, .. }) => classify(&stderr),
        Err(RunError::TimedOut) => Status::Error("no answer in time".into()),
        Err(e) => Status::Error(e.to_string()),
    }
}

/// Lists the machine's listening TCP sockets: `ss` (Linux), else `netstat`
/// (older Linux, macOS, BSD), whose LISTEN rows are picked out.
pub const LISTENERS_CMD: &str = "ss -Hltn 2>/dev/null || netstat -an 2>/dev/null";

/// A port a program listens on, on the machine.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct RemotePort {
    pub port: u16,
    pub address: String,
}

/// `addr:port`, `[v6]:port`, `*:port`, or BSD's `addr.port` / `*.port`.
fn split_endpoint(local: &str) -> Option<(String, u16)> {
    let (addr, port) = local.rsplit_once(':').or_else(|| local.rsplit_once('.'))?;
    let port: u16 = port.parse().ok().filter(|p| *p != 0)?;
    let addr = addr.trim_start_matches('[').trim_end_matches(']');
    // A zone (`%lo`, `%eth0`) is not part of the address.
    let addr = addr.split('%').next().unwrap_or_default();
    Some((addr.to_string(), port))
}

/// The listening ports in `ss -Hltn` or `netstat` output, each once, in
/// order. In all of them the local address is the fourth column of a TCP
/// row in the LISTEN state.
pub fn parse_listeners(text: &str) -> Vec<RemotePort> {
    let mut found: std::collections::BTreeMap<u16, String> = Default::default();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        let listening = cols.iter().any(|c| c.eq_ignore_ascii_case("listen"));
        let udp = cols.first().is_some_and(|c| c.to_ascii_lowercase().starts_with("udp"));
        if cols.len() < 5 || !listening || udp {
            continue;
        }
        if let Some((address, port)) = split_endpoint(cols[3]) {
            found.entry(port).or_insert(address);
        }
    }
    found.into_iter().map(|(port, address)| RemotePort { port, address }).collect()
}

/// The machine's listening ports. Blocks.
pub fn listeners(m: &Machine) -> anyhow::Result<Vec<RemotePort>> {
    let text = run(m, LISTENERS_CMD, 15).map_err(|e| anyhow::anyhow!("{e}"))?;
    Ok(parse_listeners(&text))
}

/// The port here for a port of the machine: the same, except that ports
/// only an administrator may open here are moved up.
pub fn local_port_for(remote: u16) -> u16 {
    if remote < 1024 { PRIVILEGED_SHIFT + remote } else { remote }
}

/// The arguments of a forward: no remote command, fail when either end
/// cannot be bound, never ask anything.
pub fn forward_args_with(m: &Machine, local: u16, remote: u16, own_keepalive: bool, shared: Option<&Path>) -> Vec<String> {
    let mut a: Vec<String> = ["-N", "-o", "ExitOnForwardFailure=yes", "-L"].map(String::from).to_vec();
    a.push(format!("127.0.0.1:{local}:localhost:{remote}"));
    a.extend(args_with(m, Opts { batch: true, timeout_secs: Some(15), ..Opts::default() }, own_keepalive, shared));
    a
}

pub mod forwards {
    //! The forwards running now: `ssh -N -L` children of the app, ended
    //! when it quits ([`stop_all`]).

    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    /// Lines of ssh's error output kept per forward.
    const LAST_WORDS: usize = 6;

    struct Tunnel {
        local: u16,
        remote: u16,
        machine: String,
        child: std::process::Child,
        said: Arc<Mutex<VecDeque<String>>>,
    }

    impl Tunnel {
        fn alive(&mut self) -> bool {
            matches!(self.child.try_wait(), Ok(None))
        }

        fn end(mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    static TUNNELS: Mutex<Vec<Tunnel>> = Mutex::new(Vec::new());

    fn with<R>(f: impl FnOnce(&mut Vec<Tunnel>) -> R) -> Option<R> {
        TUNNELS.lock().ok().map(|mut t| f(&mut t))
    }

    /// How a forward is doing.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub enum State {
        Running,
        /// It ended; the last thing ssh said.
        Failed(String),
        Stopped,
    }

    /// Forward local port `local` to `remote` on the machine (one already
    /// on `local` is replaced).
    pub fn start(m: &Machine, local: u16, remote: u16) -> anyhow::Result<()> {
        stop(local);
        let own_keepalive = crate::remote::ssh_config::user_resolve(m.host()).keepalive;
        let shared = shared_dir().filter(|d| std::fs::create_dir_all(d).is_ok());
        let mut child = crate::process::command(&program())
            .args(forward_args_with(m, local, remote, own_keepalive, shared.as_deref()))
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| anyhow::anyhow!("ssh could not be started: {e}"))?;
        let said = Arc::new(Mutex::new(VecDeque::new()));
        if let Some(pipe) = child.stderr.take() {
            let sink = said.clone();
            std::thread::spawn(move || {
                use std::io::BufRead;
                for line in std::io::BufReader::new(pipe).lines().map_while(Result::ok) {
                    if let Ok(mut s) = sink.lock() {
                        if s.len() == LAST_WORDS {
                            s.pop_front();
                        }
                        s.push_back(line);
                    }
                }
            });
        }
        let tunnel = Tunnel { local, remote, machine: m.id.clone(), child, said };
        match TUNNELS.lock() {
            Ok(mut t) => t.push(tunnel),
            // Nobody could ever stop it: end it now.
            Err(_) => tunnel.end(),
        }
        Ok(())
    }

    /// The forward on local port `local`.
    pub fn state(local: u16) -> State {
        with(|t| {
            let Some(tunnel) = t.iter_mut().find(|x| x.local == local) else { return State::Stopped };
            if tunnel.alive() {
                return State::Running;
            }
            let said = tunnel.said.lock().map(|s| s.iter().rev().find(|l| !l.trim().is_empty()).cloned()).ok().flatten();
            State::Failed(said.map_or_else(|| "ssh ended".to_string(), |l| l.trim().to_string()))
        })
        .unwrap_or(State::Stopped)
    }

    /// (local, remote) of the forwards running for `machine`, in order.
    pub fn running_for(machine: &str) -> Vec<(u16, u16)> {
        let mut out = with(|t| t.iter_mut().filter(|x| x.machine == machine).filter_map(|x| x.alive().then_some((x.local, x.remote))).collect::<Vec<_>>()).unwrap_or_default();
        out.sort_unstable();
        out
    }

    /// End the forward on `local`, if there is one.
    pub fn stop(local: u16) {
        let gone = with(|t| t.iter().position(|x| x.local == local).map(|i| t.remove(i))).flatten();
        if let Some(tunnel) = gone {
            tunnel.end();
        }
    }

    /// Start every saved forward of the machine that is not running (they
    /// come back after a reconnect or a restart of the app).
    pub fn ensure_saved(m: &Machine) {
        for f in m.forwards.iter().filter(|f| state(f.local_port) != State::Running) {
            let _ = start(m, f.local_port, f.remote_port);
        }
    }

    /// End every forward (the app quits).
    pub fn stop_all() {
        let all = with(std::mem::take).unwrap_or_default();
        for tunnel in all {
            tunnel.end();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::machines::Kind;

    fn machine(target: &str, port: Option<u16>) -> Machine {
        Machine { id: "m-t".into(), label: "t".into(), kind: Kind::Ssh, target: target.into(), port, enabled: true, ..Machine::default() }
    }

    #[test]
    fn shell_words_and_scripts() {
        assert_eq!(sh_quote("codex"), "codex");
        assert_eq!(sh_quote("a=b,c@d:e%f+g"), "a=b,c@d:e%f+g");
        assert_eq!(sh_quote("don't"), r"'don'\''t'");
        assert_eq!(sh_quote(""), "''");
        assert_eq!(sh_quote("$PATH *"), "'$PATH *'");
        assert_eq!(sh_path("~"), "~");
        assert_eq!(sh_path("~/"), "~");
        assert_eq!(sh_path(""), "~");
        assert_eq!(sh_path("~/two words"), "~/'two words'");
        assert_eq!(sh_path("~other"), "'~other'");
        assert_eq!(sh_path("/opt/app"), "/opt/app");
        let s = script("/opt/my app", None);
        assert!(s.starts_with("cd '/opt/my app' 2>/dev/null || echo"), "{s}");
        assert!(s.ends_with("exec \"${SHELL:-/bin/sh}\" -l"), "{s}");
        let line = command_line("codex", &["--model".into(), "gpt 5".into()], &[("MODE".into(), "x y".into()), ("1BAD".into(), "n".into()), ("A-B".into(), "n".into())]);
        assert_eq!(line, "MODE='x y' codex --model 'gpt 5'");
        assert_eq!(script("~/w", Some(&line)), r#"cd ~/w && exec "${SHELL:-/bin/sh}" -lc 'MODE='\''x y'\'' codex --model '\''gpt 5'\'''"#);
    }

    #[test]
    fn ssh_arguments() {
        let m = machine("ops@db", Some(2200));
        let a = args_with(&m, Opts { tty: true, compress: true, ..Opts::default() }, false, None);
        assert_eq!(a, ["-t", "-C", "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=4", "-p", "2200", "--", "ops@db"]);
        let b = args_with(&machine("alias", None), Opts { batch: true, timeout_secs: Some(8), ..Opts::default() }, true, Some(Path::new("/tmp/c")));
        assert_eq!(b[..4], ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8"]);
        assert!(!b.iter().any(|x| x.starts_with("ServerAlive")), "the user's own keepalive stands");
        assert!(b.contains(&"ControlMaster=auto".to_string()) && b.contains(&format!("ControlPersist={SHARED_LINGER_SECS}")));
        assert!(b.iter().any(|x| x.starts_with("ControlPath=") && x.ends_with("%C")));
        assert_eq!(b[b.len() - 2..], ["--", "alias"]);
        let f = forward_args_with(&m, 20080, 80, false, None);
        assert_eq!(f[..5], ["-N", "-o", "ExitOnForwardFailure=yes", "-L", "127.0.0.1:20080:localhost:80"]);
        assert!(f.contains(&"BatchMode=yes".to_string()));
        assert_eq!(f.last().map(String::as_str), Some("ops@db"));
        assert_eq!((local_port_for(22), local_port_for(1023), local_port_for(1024), local_port_for(5173)), (20022, 21023, 1024, 5173));
    }

    #[test]
    fn listening_ports_from_ss_and_netstat() {
        let ss = "LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*\nLISTEN 0 128 0.0.0.0:22 0.0.0.0:*\nLISTEN 0 511 [::]:3000 [::]:*\nLISTEN 0 128 [::]:22 [::]:*\n";
        let p = parse_listeners(ss);
        assert_eq!(p.iter().map(|x| x.port).collect::<Vec<_>>(), [22, 53, 3000]);
        assert_eq!((p[0].address.as_str(), p[1].address.as_str(), p[2].address.as_str()), ("0.0.0.0", "127.0.0.53", "::"));
        let linux = "Active Internet connections (only servers)\nProto Recv-Q Send-Q Local Address Foreign Address State\ntcp 0 0 0.0.0.0:8080 0.0.0.0:* LISTEN\ntcp6 0 0 :::9090 :::* LISTEN\nudp 0 0 0.0.0.0:68 0.0.0.0:* LISTEN\n";
        assert_eq!(parse_listeners(linux), [RemotePort { port: 8080, address: "0.0.0.0".into() }, RemotePort { port: 9090, address: "::".into() }]);
        let mac = "tcp4 0 0 *.5173 *.* LISTEN\ntcp46 0 0 *.22 *.* LISTEN\ntcp4 0 0 127.0.0.1.5432 *.* LISTEN\ntcp4 0 0 10.0.0.2.50000 1.2.3.4.443 ESTABLISHED\n";
        let p = parse_listeners(mac);
        assert_eq!(p.iter().map(|x| x.port).collect::<Vec<_>>(), [22, 5173, 5432]);
        assert_eq!((p[1].address.as_str(), p[2].address.as_str()), ("*", "127.0.0.1"));
        assert!(parse_listeners("garbage\n\n").is_empty());
    }

    #[test]
    fn failures_by_kind() {
        assert!(matches!(classify("ops@db: Permission denied (publickey)."), Status::Auth(_)));
        assert!(matches!(classify("Enter passphrase for key '/k':"), Status::Auth(_)));
        let changed = classify("@@@@@@@\n@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.\n");
        assert_eq!(changed, Status::HostKey("Host key verification failed.".into()));
        assert!(matches!(classify("ssh: connect to host db port 22: Connection refused"), Status::Error(ref s) if s.contains("refused")));
        assert!(matches!(classify("  \n"), Status::Error(_)));
    }
}
