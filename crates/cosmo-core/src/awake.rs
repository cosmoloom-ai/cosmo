//! Keep the computer awake (Settings › Agents › Keep computer awake:
//! On / while an agent works / Off). While held, the
//! system does not go to sleep on idle; the screen may still turn off.
//! Windows: `SetThreadExecutionState` on a thread of its own; macOS:
//! `caffeinate -i -w <pid>`; Linux: `systemd-inhibit` (idle and sleep).
//! [`hold`] is idempotent; the hold ends with [`hold`]`(false)` or when the
//! app exits.

use serde::{Deserialize, Serialize};
use std::sync::Mutex;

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

fn state() -> &'static Mutex<Option<Holder>> {
    static S: Mutex<Option<Holder>> = Mutex::new(None);
    &S
}

/// Is the computer being kept awake?
pub fn held() -> bool {
    state().lock().map(|s| s.is_some()).unwrap_or(false)
}

/// Keep the computer awake (`true`) or let it sleep again (`false`).
pub fn hold(on: bool) {
    if cfg!(test) {
        return;
    }
    let Ok(mut s) = state().lock() else { return };
    match (on, s.is_some()) {
        (true, false) => match start() {
            Ok(h) => *s = Some(h),
            Err(e) => crate::store::log_warn(&format!("cannot keep the computer awake: {e}")),
        },
        (false, true) => stop(s.take()),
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

#[cfg(all(unix, not(target_os = "macos")))]
fn start() -> Result<Holder, String> {
    std::process::Command::new("systemd-inhibit")
        .args(["--what=idle:sleep", "--who=Cosmo", "--why=Keep computer awake", "--mode=block", "sleep", "infinity"])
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
