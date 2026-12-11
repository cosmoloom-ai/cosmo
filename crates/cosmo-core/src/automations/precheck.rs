//! The precheck of a scheduled run: one shell command, run in the run's
//! folder before the agent starts. Exit code 0 lets the run go ahead; any
//! other code, a command that cannot be started or one that outlives its
//! time limit skips the run. Run now never runs it.
//!
//! The command gets no input. Its process tree is ended at the time limit
//! and again once it exited (a background child it left would otherwise
//! keep the output pipes open). Of each output stream only the end is
//! kept, and only that much is ever held in memory.

use super::PrecheckResult;
use std::collections::VecDeque;
use std::io::Read;
use std::path::Path;
use std::process::{Child, ExitStatus, Stdio};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const DEFAULT_TIMEOUT_SECS: u32 = 120;
pub const MAX_TIMEOUT_SECS: u32 = 1800;
/// Bytes kept from the end of each output stream.
pub const OUTPUT_TAIL_BYTES: usize = 8 * 1024;

/// A time limit the precheck may have (at least a second, at most [`MAX_TIMEOUT_SECS`]).
pub fn clamp_timeout(secs: u32) -> u32 {
    secs.clamp(1, MAX_TIMEOUT_SECS)
}

/// The newest [`OUTPUT_TAIL_BYTES`] bytes of a stream, and whether older
/// ones were let go.
#[derive(Default)]
struct Tail {
    bytes: VecDeque<u8>,
    dropped: bool,
}

impl Tail {
    fn push(&mut self, chunk: &[u8]) {
        self.bytes.extend(chunk);
        let over = self.bytes.len().saturating_sub(OUTPUT_TAIL_BYTES);
        if over > 0 {
            self.bytes.drain(..over);
            self.dropped = true;
        }
    }

    /// The kept bytes as text, starting at a whole character.
    fn text(self) -> (String, bool) {
        let mut bytes: Vec<u8> = self.bytes.into();
        if self.dropped {
            let start = bytes.iter().position(|b| (*b as i8) >= -0x40).unwrap_or(bytes.len());
            bytes.drain(..start);
        }
        (String::from_utf8_lossy(&bytes).into_owned(), self.dropped)
    }
}

/// Read `pipe` to its end on a thread of its own, keeping the tail.
fn collect(pipe: Option<impl Read + Send + 'static>) -> JoinHandle<Tail> {
    std::thread::spawn(move || {
        let mut tail = Tail::default();
        let Some(mut pipe) = pipe else { return tail };
        let mut buf = [0u8; 4096];
        while let Ok(n) = pipe.read(&mut buf) {
            if n == 0 {
                break;
            }
            tail.push(&buf[..n]);
        }
        tail
    })
}

/// How the wait for the command ended.
enum Ending {
    Exited(ExitStatus),
    OutOfTime,
    Lost(String),
}

/// Wait for `child` until `deadline`, looking more slowly the longer it runs.
fn wait_until(child: &mut Child, deadline: Instant) -> Ending {
    let mut pause = Duration::from_millis(5);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ending::Exited(status),
            Err(e) => return Ending::Lost(e.to_string()),
            Ok(None) => {}
        }
        let now = Instant::now();
        if now >= deadline {
            return Ending::OutOfTime;
        }
        std::thread::sleep(pause.min(deadline - now));
        pause = (pause * 2).min(Duration::from_millis(100));
    }
}

/// Run `command` in `cwd` with `env` added. Blocks until it ends or its
/// time is up: call it off the UI thread.
pub fn run(command: &str, cwd: &Path, env: &[(String, String)], timeout_secs: u32) -> PrecheckResult {
    let began = Instant::now();
    let mut out = PrecheckResult { command: command.to_string(), started_at: crate::model::now(), ..PrecheckResult::default() };
    let spawned = crate::plugins::shell_command(command)
        .current_dir(cwd)
        .envs(env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => {
            out.error = Some(e.to_string());
            out.completed_at = crate::model::now();
            return out;
        }
    };
    let tree = crate::process::ProcessTree::contain(child.id());
    let readers = (collect(child.stdout.take()), collect(child.stderr.take()));
    let limit = Duration::from_secs(u64::from(clamp_timeout(timeout_secs)));
    let ending = wait_until(&mut child, began + limit);
    // Whatever is still running of it goes now: on time out the command
    // itself, after an exit what it left behind.
    match &tree {
        Some(t) => t.kill(),
        None => {
            if !matches!(ending, Ending::Exited(_)) {
                let _ = child.kill();
            }
        }
    }
    let _ = child.wait();
    match ending {
        Ending::Exited(status) => out.exit_code = status.code(),
        Ending::OutOfTime => out.timed_out = true,
        Ending::Lost(e) => out.error = Some(e),
    }
    (out.stdout, out.stdout_truncated) = readers.0.join().unwrap_or_default().text();
    (out.stderr, out.stderr_truncated) = readers.1.join().unwrap_or_default().text();
    out.duration_ms = u64::try_from(began.elapsed().as_millis()).unwrap_or(u64::MAX);
    out.completed_at = crate::model::now();
    out
}

impl PrecheckResult {
    /// The run may start.
    pub fn passed(&self) -> bool {
        self.exit_code == Some(0) && !self.timed_out && self.error.is_none()
    }

    /// Why the run was skipped, as the history shows it.
    pub fn failure(&self) -> String {
        if self.timed_out {
            let secs = (self.duration_ms / 1000).max(1);
            format!("The precheck ran out of time after {secs}s.")
        } else if let Some(e) = &self.error {
            format!("The precheck could not run: {e}")
        } else if let Some(code) = self.exit_code {
            format!("The precheck exited with code {code}.")
        } else {
            "The precheck was stopped before it exited.".to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exit_code_zero_passes() {
        let here = std::env::temp_dir();
        let yes = run("echo go-ahead", &here, &[], 20);
        assert!(yes.passed(), "{yes:?}");
        assert!(yes.stdout.contains("go-ahead"));
        let env = run(if cfg!(windows) { "echo %PRECHECK_PROBE%" } else { "echo $PRECHECK_PROBE" }, &here, &[("PRECHECK_PROBE".into(), "seen".into())], 20);
        assert!(env.stdout.contains("seen"), "{env:?}");
        let no = run("exit 4", &here, &[], 20);
        assert_eq!((no.passed(), no.exit_code), (false, Some(4)));
        assert_eq!(no.failure(), "The precheck exited with code 4.");
        let gone = run("echo x", &here.join("no-such-folder-for-cosmo"), &[], 20);
        assert!(!gone.passed() && gone.error.is_some());
        assert!(gone.failure().starts_with("The precheck could not run"));
    }

    #[test]
    fn the_time_limit_ends_it() {
        let here = std::env::temp_dir();
        let slow = if cfg!(windows) { "ping -n 40 127.0.0.1 >NUL" } else { "sleep 40" };
        let r = run(slow, &here, &[], 1);
        assert!(r.timed_out && !r.passed(), "{r:?}");
        assert!(r.duration_ms < 15_000, "{}", r.duration_ms);
        assert!(r.failure().contains("ran out of time"));
    }

    #[test]
    fn only_the_tail_is_kept() {
        let mut t = Tail::default();
        t.push(&vec![b'a'; OUTPUT_TAIL_BYTES]);
        t.push("é-end".as_bytes());
        let (text, cut) = t.text();
        assert!(cut && text.ends_with("é-end"));
        assert!(text.len() <= OUTPUT_TAIL_BYTES);
        // A character cut in half at the start is left out whole.
        let mut t = Tail::default();
        t.push(&[0xa9]);
        t.dropped = true;
        assert_eq!(t.text().0, "");
        assert_eq!((clamp_timeout(0), clamp_timeout(99_999)), (1, MAX_TIMEOUT_SECS));
    }
}
