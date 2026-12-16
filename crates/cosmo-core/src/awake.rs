//! Keep the computer awake (Settings › Agents › Keep computer awake:
//! On / while an agent works / Off). While held, the
//! system does not go to sleep on idle; the screen may still turn off.
//! Windows: `SetThreadExecutionState` on a thread of its own; macOS:
//! `caffeinate -i -w <pid>`; Linux: `systemd-inhibit` (idle and sleep)
//! around `tail --pid=<pid>`. [`hold`] is idempotent; the hold ends with
//! [`hold`]`(false)` or when the app exits, crashes included.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The setting.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeepAwake {
    On,
    /// Only while an agent is working.
    Agent,
    #[default]
    Off,
}

impl KeepAwake {
    /// Should the computer stay awake now?
    pub fn wanted(self, agent_working: bool) -> bool {
        match self {
            KeepAwake::On => true,
            KeepAwake::Agent => agent_working,
            KeepAwake::Off => false,
        }
    }
}

enum Holder {
    #[cfg(windows)]
    Thread(std::sync::mpsc::Sender<()>),
    #[cfg(unix)]
    Child(std::process::Child),
}

struct State {
    holder: Option<Holder>,
    /// When holding last failed: the app asks again on every tick while the
    /// setting wants it, so a failure waits [`RETRY`] before the next try
    /// instead of starting a process and logging a warning each time.
    failed: Option<Instant>,
}

const RETRY: Duration = Duration::from_secs(300);

fn state() -> &'static Mutex<State> {
    static S: Mutex<State> = Mutex::new(State { holder: None, failed: None });
    &S
}

impl Holder {
    /// Whether it stopped holding on its own (its process exited).
    fn gone(&mut self) -> bool {
        match self {
            #[cfg(windows)]
            Holder::Thread(_) => false,
            #[cfg(unix)]
            Holder::Child(c) => !matches!(c.try_wait(), Ok(None)),
        }
    }
}

/// Is the computer being kept awake? A holder process that has exited
/// (no `systemd-inhibit` service, say) counts as a failed hold.
pub fn held() -> bool {
    let Ok(mut s) = state().lock() else { return false };
    if s.holder.as_mut().is_some_and(Holder::gone) {
        s.holder = None;
        s.failed = Some(Instant::now());
        crate::store::log_warn("cannot keep the computer awake: the helper process exited");
    }
    s.holder.is_some()
}

/// Keep the computer awake (`true`) or let it sleep again (`false`).
/// Call `hold(false)` when the app quits, so the hold ends with it.
pub fn hold(on: bool) {
    if cfg!(test) {
        return;
    }
    let Ok(mut s) = state().lock() else { return };
    match (on, s.holder.is_some()) {
        (true, false) => {
            if s.failed.is_some_and(|at| at.elapsed() < RETRY) {
                return;
            }
            match start() {
                Ok(h) => (s.holder, s.failed) = (Some(h), None),
                Err(e) => {
                    s.failed = Some(Instant::now());
                    crate::store::log_warn(&format!("cannot keep the computer awake: {e}"));
                }
            }
        }
        (false, true) => stop(s.holder.take()),
        // Turned off: a later turn-on tries again straight away.
        (false, false) => s.failed = None,
        _ => {}
    }
}

#[cfg(windows)]
fn start() -> Result<Holder, String> {
    use windows_sys::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState};
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("cosmo-keep-awake".into())
        .spawn(move || {
            // SAFETY: plain Win32 calls on this thread; the state is per thread.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            let _ = rx.recv();
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        })
        .map_err(|e| e.to_string())?;
    Ok(Holder::Thread(tx))
}

#[cfg(target_os = "macos")]
fn start() -> Result<Holder, String> {
    std::process::Command::new("caffeinate")
        .args(["-i", "-w", &std::process::id().to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(Holder::Child)
        .map_err(|e| e.to_string())
}

/// The lock lasts as long as the command under `systemd-inhibit` runs:
/// `tail --pid` ends when Cosmo does, so a crash or a quit without
/// [`hold`]`(false)` does not leave the computer held awake for good.
#[cfg(all(unix, not(target_os = "macos")))]
fn start() -> Result<Holder, String> {
    let pid = format!("--pid={}", std::process::id());
    std::process::Command::new("systemd-inhibit")
        .args(["--what=idle:sleep", "--who=Cosmo", "--why=Keep computer awake", "--mode=block", "tail", &pid, "-f", "/dev/null"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(Holder::Child)
        .map_err(|e| e.to_string())
}

fn stop(h: Option<Holder>) {
    match h {
        #[cfg(windows)]
        Some(Holder::Thread(tx)) => {
            let _ = tx.send(());
        }
        #[cfg(unix)]
        Some(Holder::Child(mut c)) => {
            let _ = c.kill();
            let _ = c.wait();
        }
        None => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_setting_says_when_to_stay_awake() {
        assert!(KeepAwake::On.wanted(false));
        assert!(KeepAwake::Agent.wanted(true) && !KeepAwake::Agent.wanted(false));
        assert!(!KeepAwake::Off.wanted(true));
        hold(true);
        assert!(!held(), "tests never hold the computer awake");
    }
}
