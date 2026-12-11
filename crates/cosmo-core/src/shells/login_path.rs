//! Import the PATH of the user's login shell.
//!
//! A desktop app started from Finder, the Dock or a Linux launcher gets the
//! session's minimal PATH, which usually lacks where agent CLIs live
//! (Homebrew, npm and nvm prefixes, `~/.cargo/bin`, `~/.local/bin`). So at
//! start-up Cosmo runs the user's shell once as an interactive login shell,
//! lets it print its environment between two marker strings, and puts that
//! PATH in front of its own.

/// Longest the shell may take to answer.
#[cfg(unix)]
const ANSWER_WITHIN: std::time::Duration = std::time::Duration::from_secs(5);

/// Adopt the login shell's PATH (its entries first, then entries only this
/// process has). Does nothing on Windows, when launched from a terminal
/// (stdin is a tty, so the PATH is already the shell's), or when the shell
/// does not answer within five seconds.
///
/// Changes the process environment: call it at the top of `main`, while no
/// other thread runs.
pub fn import_login_shell_path() {
    #[cfg(unix)]
    {
        use std::io::IsTerminal;
        if std::io::stdin().is_terminal() {
            return;
        }
        let Some(found) = ask_shell(ANSWER_WITHIN) else { return };
        let combined = combine_paths(&found, &std::env::var("PATH").unwrap_or_default());
        // SAFETY: called before any other thread exists (see above); the
        // helper thread of `ask_shell` has finished or only reads a pipe.
        unsafe { std::env::set_var("PATH", combined) };
    }
}

/// The two marker strings framing the environment dump. A per-run token
/// keeps a profile's own output from faking them.
#[cfg(any(unix, test))]
fn markers(token: &str) -> (String, String) {
    (format!("<<cosmo-env-begin-{token}>>"), format!("<<cosmo-env-end-{token}>>"))
}

#[cfg(unix)]
fn ask_shell(within: std::time::Duration) -> Option<String> {
    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::Instant;

    let shell = std::env::var("SHELL").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| (if cfg!(target_os = "macos") { "/bin/zsh" } else { "/bin/bash" }).to_string());
    let token = format!("{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0));
    let (begin, end) = markers(&token);
    // Single-quoted words: the markers hold only [a-z0-9<>-].
    let script = format!("printf '%s' '{begin}'; /usr/bin/env -0; printf '%s' '{end}'");
    let mut command = Command::new(&shell);
    command.arg("-i").arg("-l").arg("-c").arg(&script).env("COSMO_SHELL_ENV_PROBE", "1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    // SAFETY: only setsid, which is async-signal-safe, runs in the child
    // between fork and exec.
    unsafe {
        command.pre_exec(|| if libc::setsid() < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
    let mut child = command.spawn().ok()?;
    let mut pipe = child.stdout.take()?;
    let (send, chunks) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        while let Ok(n) = pipe.read(&mut buf) {
            if n == 0 || send.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
    });
    // Collect output until the end marker shows up; a job the profile left
    // in the background may keep the pipe open past that.
    let give_up = Instant::now() + within;
    let mut seen: Vec<u8> = Vec::new();
    let answer = loop {
        if let Some(path) = path_between_markers(&seen, &token) {
            break Some(path);
        }
        if seen.windows(end.len()).any(|w| w == end.as_bytes()) {
            break None;
        }
        match chunks.recv_timeout(give_up.saturating_duration_since(Instant::now())) {
            Ok(chunk) => seen.extend_from_slice(&chunk),
            Err(_) => break None,
        }
    };
    // Give the shell a moment to exit on its own, then end its session.
    let grace = Instant::now() + std::time::Duration::from_millis(500);
    while child.try_wait().ok().flatten().is_none() && Instant::now() < grace {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    if child.try_wait().ok().flatten().is_none() {
        // SAFETY: the child leads its own process group (setsid above).
        unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
        let _ = child.wait();
    }
    answer
}

/// The `PATH=` entry of the NUL-separated environment framed by the run's
/// markers; `None` without both markers or with an empty PATH.
#[cfg(any(unix, test))]
fn path_between_markers(output: &[u8], token: &str) -> Option<String> {
    let (begin, end) = markers(token);
    let text = String::from_utf8_lossy(output);
    let after_begin = &text[text.find(&begin)? + begin.len()..];
    let dump = &after_begin[..after_begin.find(&end)?];
    let value = dump.split('\0').find_map(|entry| entry.strip_prefix("PATH="))?;
    (!value.is_empty()).then(|| value.to_string())
}

/// `first`'s entries in order, then `second`'s that are new; empty entries
/// and repeats dropped.
#[cfg(any(unix, test))]
fn combine_paths(first: &str, second: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for entry in first.split(':').chain(second.split(':')) {
        if !entry.is_empty() && !out.contains(&entry) {
            out.push(entry);
        }
    }
    out.join(":")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_framed_dump_counts() {
        let (begin, end) = markers("t1");
        let out = format!("Welcome! PATH=/noise\n{begin}HOME=/home/u\0PATH=/opt/homebrew/bin:/usr/bin\0SHLVL=1\0{end}bye");
        assert_eq!(path_between_markers(out.as_bytes(), "t1").as_deref(), Some("/opt/homebrew/bin:/usr/bin"));
        assert_eq!(path_between_markers(out.as_bytes(), "other"), None, "another run's markers do not count");
        assert_eq!(path_between_markers(b"fish: Unknown command", "t1"), None);
        let unfinished = format!("{begin}PATH=/a\0");
        assert_eq!(path_between_markers(unfinished.as_bytes(), "t1"), None);
        let empty = format!("{begin}HOME=/h\0PATH=\0{end}");
        assert_eq!(path_between_markers(empty.as_bytes(), "t1"), None);
    }

    #[test]
    fn shell_entries_come_first() {
        assert_eq!(combine_paths("/opt/homebrew/bin:/usr/bin:/bin", "/usr/bin:/bin:/app/bin"), "/opt/homebrew/bin:/usr/bin:/bin:/app/bin");
        assert_eq!(combine_paths("/a::/a", ""), "/a");
        assert_eq!(combine_paths("", "/x:/y"), "/x:/y");
    }
}
