//! Listening ports of a workspace's processes (Ports panel): every TCP listener on this computer, with its
//! process, attributed to the workspace (or worktree) whose folder is the
//! process's working directory (`cwd`) or appears in its command line
//! (`command`), two ways of matching. Windows reads `netstat -ano`
//! and the process table; Linux `/proc/net/tcp{,6}` and the socket owners;
//! macOS `lsof`. Blocking: run it off the UI thread.

use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// How long a port scan or kill may take (the commands used on Windows and macOS).
#[cfg(any(windows, target_os = "macos"))]
const LIMIT: std::time::Duration = std::time::Duration::from_secs(8);

/// A listening TCP port.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Listener {
    pub port: u16,
    /// The address it is bound to (`0.0.0.0`, `127.0.0.1`, `::`…).
    pub address: String,
    pub pid: Option<u32>,
    pub process: String,
    pub command: String,
    pub cwd: Option<PathBuf>,
}

/// A port of a workspace: the listener and how it was matched.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct WorkspacePort {
    #[serde(flatten)]
    pub listener: Listener,
    /// The folder it belongs to (the workspace or one of its worktrees).
    pub owner: PathBuf,
    /// `cwd` or `command` (attribution).
    pub matched: &'static str,
}

impl Listener {
    /// The URL to open it in a browser (a wildcard bind is reached on localhost).
    pub fn url(&self) -> String {
        let host = match self.address.as_str() {
            "0.0.0.0" | "::" | "[::]" | "*" | "" => "localhost".to_string(),
            a if a.contains(':') => format!("[{a}]"),
            a => a.to_string(),
        };
        let scheme = if [443, 8443].contains(&self.port) { "https" } else { "http" };
        format!("{scheme}://{host}:{}", self.port)
    }
}

/// `addr:port` with IPv6 in brackets or not (`[::]:3000`, `0.0.0.0:80`, `*.5173`).
fn split_addr(s: &str) -> Option<(String, u16)> {
    let s = s.trim();
    let (host, port) = s.rsplit_once(':').or_else(|| s.rsplit_once('.'))?;
    let port = port.parse().ok()?;
    Some((host.trim_start_matches('[').trim_end_matches(']').to_string(), port))
}

/// Windows `netstat -ano`: TCP rows whose foreign address is a wildcard
/// (the state column is localized, so it is not read).
pub fn parse_netstat(text: &str) -> Vec<Listener> {
    let mut out: Vec<Listener> = vec![];
    for line in text.lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() < 5 || !f[0].eq_ignore_ascii_case("TCP") || !["0.0.0.0:0", "[::]:0"].contains(&f[2]) {
            continue;
        }
        let Some((address, port)) = split_addr(f[1]) else { continue };
        let pid = f.last().and_then(|p| p.parse().ok());
        out.push(Listener { port, address, pid, ..Listener::default() });
    }
    dedupe(out)
}

/// A server bound to "localhost" listens on IPv4 and IPv6: one row per pid and port.
fn dedupe(mut list: Vec<Listener>) -> Vec<Listener> {
    let mut seen = std::collections::HashSet::new();
    list.sort_by_key(|l| (l.port, l.address.contains(':')));
    list.retain(|l| seen.insert((l.pid, l.port)));
    list
}

/// Linux `/proc/net/tcp` (and tcp6): listening rows (state `0A`) with
/// their socket inode.
pub fn parse_proc_net(text: &str) -> Vec<(String, u16, u64)> {
    let mut out = vec![];
    for line in text.lines().skip(1) {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() < 10 || f[3] != "0A" {
            continue;
        }
        let Some((addr, port)) = f[1].split_once(':') else { continue };
        let Ok(port) = u16::from_str_radix(port, 16) else { continue };
        let address = match addr.len() {
            8 => u32::from_str_radix(addr, 16).map(|v| std::net::Ipv4Addr::from(v.swap_bytes()).to_string()).unwrap_or_default(),
            // Four 32-bit words, each in host (little-endian) order.
            32 => {
                let mut bytes = [0u8; 16];
                for (w, chunk) in addr.as_bytes().chunks(8).enumerate() {
                    let word = u32::from_str_radix(std::str::from_utf8(chunk).unwrap_or("0"), 16).unwrap_or(0).swap_bytes();
                    bytes[w * 4..w * 4 + 4].copy_from_slice(&word.to_be_bytes());
                }
                std::net::Ipv6Addr::from(bytes).to_string()
            }
            _ => continue,
        };
        out.push((address, port, f[9].parse().unwrap_or(0)));
    }
    out
}

#[cfg(windows)]
fn scan() -> Vec<Listener> {
    let tmp = std::env::temp_dir();
    let text = crate::process::run_limited("netstat", &["-ano"], &tmp, &[], LIMIT).unwrap_or_default();
    let mut list = parse_netstat(&text);
    let pids: Vec<String> = list.iter().filter_map(|l| l.pid).filter(|p| *p > 4).map(|p| p.to_string()).collect();
    if pids.is_empty() {
        return list;
    }
    // Names and command lines of the listening processes (one CIM call).
    let filter = pids.iter().map(|p| format!("ProcessId={p}")).collect::<Vec<_>>().join(" OR ");
    let script = format!(
        "Get-CimInstance Win32_Process -Filter '{filter}' | ForEach-Object {{ \"$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)\" }}"
    );
    let out = crate::process::run_limited("powershell.exe", &["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", &script], &tmp, &[], LIMIT).unwrap_or_default();
    let meta: HashMap<u32, (String, String)> = out
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(3, '\t');
            Some((p.next()?.trim().parse().ok()?, (p.next()?.to_string(), p.next().unwrap_or_default().trim().to_string())))
        })
        .collect();
    for l in &mut list {
        if let Some((name, cmd)) = l.pid.and_then(|p| meta.get(&p)) {
            l.process = name.clone();
            l.command = cmd.clone();
        }
    }
    list
}

#[cfg(target_os = "linux")]
fn scan() -> Vec<Listener> {
    let mut sockets = vec![];
    for f in ["/proc/net/tcp", "/proc/net/tcp6"] {
        sockets.extend(parse_proc_net(&std::fs::read_to_string(f).unwrap_or_default()));
    }
    // Socket inode → pid, from the processes' open files.
    let mut owner: HashMap<u64, u32> = HashMap::new();
    let wanted: std::collections::HashSet<u64> = sockets.iter().map(|s| s.2).collect();
    for e in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Ok(pid) = e.file_name().to_string_lossy().parse::<u32>() else { continue };
        for fd in std::fs::read_dir(e.path().join("fd")).into_iter().flatten().flatten() {
            if let Ok(target) = std::fs::read_link(fd.path()) {
                let t = target.to_string_lossy();
                if let Some(inode) = t.strip_prefix("socket:[").and_then(|s| s.strip_suffix(']')).and_then(|s| s.parse().ok())
                    && wanted.contains(&inode)
                {
                    owner.insert(inode, pid);
                }
            }
        }
    }
    let list = sockets
        .into_iter()
        .map(|(address, port, inode)| {
            let pid = owner.get(&inode).copied();
            let (process, command, cwd) = pid
                .map(|p| {
                    let base = PathBuf::from(format!("/proc/{p}"));
                    let comm = std::fs::read_to_string(base.join("comm")).unwrap_or_default().trim().to_string();
                    let cmd = std::fs::read(base.join("cmdline")).map(|b| String::from_utf8_lossy(&b).replace('\0', " ").trim().to_string()).unwrap_or_default();
                    (comm, cmd, std::fs::read_link(base.join("cwd")).ok())
                })
                .unwrap_or_default();
            Listener { port, address, pid, process, command, cwd }
        })
        .collect();
    dedupe(list)
}

#[cfg(target_os = "macos")]
fn scan() -> Vec<Listener> {
    let tmp = std::env::temp_dir();
    let text = crate::process::run_limited("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], &tmp, &[], LIMIT).unwrap_or_default();
    let mut list = vec![];
    let (mut pid, mut name) = (None, String::new());
    for line in text.lines() {
        let (tag, value) = line.split_at(line.len().min(1));
        match tag {
            "p" => pid = value.parse().ok(),
            "c" => name = value.to_string(),
            "n" => {
                if let Some((address, port)) = split_addr(value) {
                    list.push(Listener { port, address, pid, process: name.clone(), ..Listener::default() });
                }
            }
            _ => {}
        }
    }
    let pids: Vec<String> = list.iter().filter_map(|l| l.pid).map(|p| p.to_string()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    if !pids.is_empty() {
        let joined = pids.join(",");
        let cwds = crate::process::run_limited("lsof", &["-a", "-p", &joined, "-d", "cwd", "-Fpn"], &tmp, &[], LIMIT).unwrap_or_default();
        let mut map: HashMap<u32, PathBuf> = HashMap::new();
        let mut cur = None;
        for line in cwds.lines() {
            if let Some(p) = line.strip_prefix('p') {
                cur = p.parse().ok();
            } else if let (Some(n), Some(p)) = (line.strip_prefix('n'), cur) {
                map.insert(p, PathBuf::from(n));
            }
        }
        for l in &mut list {
            l.cwd = l.pid.and_then(|p| map.get(&p).cloned());
        }
    }
    dedupe(list)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn scan() -> Vec<Listener> {
    vec![]
}

/// Every TCP listener on this computer.
pub fn listeners() -> Vec<Listener> {
    scan()
}

fn comparable(p: &Path) -> String {
    let s = p.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    let s = s.trim_end_matches('/').to_string();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

/// Whether a command line names `folder` (or a path inside it) as a whole
/// path: `/work/app` is in `node /work/app/server.js` but not in
/// `node /work/app-old/server.js` or `/home/me/work/app`, so Stop never
/// reaches another project's server.
fn names_folder(cmd: &str, folder: &str) -> bool {
    !folder.is_empty()
        && cmd.match_indices(folder).any(|(i, _)| {
            let before = cmd[..i].chars().next_back();
            let after = cmd[i + folder.len()..].chars().next();
            !before.is_some_and(|c| c.is_alphanumeric() || matches!(c, '.' | '-' | '_')) && after.is_none_or(|c| c.is_whitespace() || matches!(c, '/' | '"' | '\'' | ',' | ';' | ':'))
        })
}

/// Attribution: the deepest folder that holds the process's working
/// directory, else the deepest one named in its command line.
pub fn attribute(list: Vec<Listener>, folders: &[PathBuf]) -> Vec<WorkspacePort> {
    let mut keyed: Vec<(String, &PathBuf)> = folders.iter().map(|f| (comparable(f), f)).collect();
    // Deepest first, so a worktree wins over the repository that holds it.
    keyed.sort_by_key(|(k, _)| std::cmp::Reverse(k.len()));
    list.into_iter()
        .filter_map(|l| {
            let cwd = l.cwd.as_deref().map(comparable);
            let by_cwd = cwd.as_ref().and_then(|c| keyed.iter().find(|(k, _)| c == k || c.starts_with(&format!("{k}/"))));
            if let Some((_, f)) = by_cwd {
                return Some(WorkspacePort { owner: (*f).clone(), matched: "cwd", listener: l });
            }
            let cmd = if cfg!(windows) { l.command.replace('\\', "/").to_lowercase() } else { l.command.clone() };
            let by_cmd = keyed.iter().find(|(k, _)| names_folder(&cmd, k));
            by_cmd.map(|(_, f)| WorkspacePort { owner: (*f).clone(), matched: "command", listener: l.clone() })
        })
        .collect()
}

/// Stop the process listening on a port (and what it started).
pub fn stop(pid: u32) -> anyhow::Result<()> {
    if pid == std::process::id() || pid <= 4 {
        anyhow::bail!("not stopping process {pid}");
    }
    #[cfg(windows)]
    {
        crate::process::run_limited("taskkill", &["/PID", &pid.to_string(), "/T", "/F"], &std::env::temp_dir(), &[], LIMIT).map_err(|e| anyhow::anyhow!("{e}"))?;
    }
    #[cfg(unix)]
    {
        // SAFETY: a plain signal to one process.
        if unsafe { libc::kill(pid as i32, libc::SIGTERM) } != 0 {
            anyhow::bail!("{}", std::io::Error::last_os_error());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn netstat_rows_become_listeners() {
        let text = "\nActive Connections\n\n  Proto  Local Address          Foreign Address        State           PID\n  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100\n  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN         4242\n  TCP    [::1]:5173             [::]:0                 LISTENING       4242\n  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     4242\n  UDP    0.0.0.0:500            *:*                                    3000\n";
        let l = parse_netstat(text);
        assert_eq!(l.len(), 2, "{l:?}");
        assert_eq!((l[0].port, l[0].pid), (135, Some(1100)));
        assert_eq!((l[1].port, l[1].address.as_str()), (5173, "127.0.0.1"));
        assert_eq!(l[1].url(), "http://127.0.0.1:5173");
        assert_eq!(Listener { port: 443, address: "::".into(), ..Listener::default() }.url(), "https://localhost:443");
    }

    #[test]
    fn proc_net_rows_are_decoded() {
        let text = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0000000000000000 100 0 0 10 0\n   1: 0100007F:1436 0100007F:9999 01 00000000:00000000 00:00000000 00000000  1000        0 999 1\n";
        assert_eq!(parse_proc_net(text), vec![("127.0.0.1".to_string(), 5173, 12345)]);
    }

    #[test]
    fn ports_go_to_the_deepest_folder_by_cwd_then_command() {
        let repo = PathBuf::from(if cfg!(windows) { r"C:\work\shop" } else { "/work/shop" });
        let wt = PathBuf::from(if cfg!(windows) { r"C:\work\shop-wt\feat" } else { "/work/shop-wt/feat" });
        let l = |port, cwd: Option<PathBuf>, cmd: &str| Listener { port, cwd, command: cmd.into(), ..Listener::default() };
        let cmd_path = if cfg!(windows) { r"node C:\Work\Shop-wt\feat\node_modules\vite\bin\vite.js" } else { "node /work/shop-wt/feat/node_modules/vite/bin/vite.js" };
        let got = attribute(vec![l(3000, Some(repo.join("web")), ""), l(5173, None, cmd_path), l(9000, Some(PathBuf::from("/elsewhere")), "x")], &[repo.clone(), wt.clone()]);
        assert_eq!(got.len(), 2);
        assert_eq!((got[0].listener.port, &got[0].owner, got[0].matched), (3000, &repo, "cwd"));
        assert_eq!((got[1].listener.port, &got[1].owner, got[1].matched), (5173, &wt, "command"));
        // A sibling whose name only starts the same is not inside.
        assert!(attribute(vec![l(1, Some(PathBuf::from(format!("{}x", repo.display()))), "")], std::slice::from_ref(&repo)).is_empty());
    }

    #[test]
    fn a_command_names_a_folder_only_as_a_whole_path() {
        assert!(names_folder("node /work/app/server.js", "/work/app"));
        assert!(names_folder("vite --root \"/work/app\"", "/work/app"));
        assert!(names_folder("serve --dir=/work/app", "/work/app"));
        assert!(names_folder("python -m http.server -d /work/app", "/work/app"));
        assert!(!names_folder("node /work/app-old/server.js", "/work/app"));
        assert!(!names_folder("node /work/apps/server.js", "/work/app"));
        assert!(!names_folder("node /home/me/work/app/server.js", "/work/app"));
        assert!(!names_folder("node /", ""));
        // A later, whole mention still counts.
        assert!(names_folder("node /work/app-old/x.js /work/app/y.js", "/work/app"));
        let app = PathBuf::from(if cfg!(windows) { r"C:\work\app" } else { "/work/app" });
        let cmd = if cfg!(windows) { r"node C:\work\app-old\server.js" } else { "node /work/app-old/server.js" };
        let l = Listener { port: 3000, command: cmd.into(), ..Listener::default() };
        assert!(attribute(vec![l], &[app]).is_empty());
    }

    #[test]
    fn refuses_to_stop_itself() {
        assert!(stop(std::process::id()).is_err());
    }
}
