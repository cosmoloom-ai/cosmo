//! Shared by the integration tests: temp folders that do not pile up.
//!
//! A test process puts every temp folder it makes, its own and its fake
//! agents' (they inherit the variables), in one folder of its own,
//! `<temp>/cosmo-tests/<id>`, and removes what earlier runs left there.
//! A run's folder outlives the run (a test process has no end hook), so the
//! next run sweeps folders older than an hour (a run still going is younger).

#![allow(dead_code)]

use std::path::Path;
use std::time::Duration;

/// Point the temp folder of this process (and of everything it starts)
/// at a folder of its own. Call first, before anything makes a temp path.
pub fn redirect_temp() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let base = std::env::temp_dir().join("cosmo-tests");
        sweep(&base, Duration::from_secs(3600));
        let dir = base.join(cosmo_core::model::new_id("run"));
        std::fs::create_dir_all(&dir).unwrap();
        // SAFETY: set once, before this process starts any program.
        unsafe {
            std::env::set_var("TMP", &dir);
            std::env::set_var("TEMP", &dir);
            std::env::set_var("TMPDIR", &dir);
        }
    });
}

/// Remove a test folder; on Windows a fake agent that just ended can hold
/// it a moment, so it is tried again for up to two seconds.
pub fn remove(path: impl AsRef<Path>) {
    let path = path.as_ref();
    for _ in 0..20 {
        if std::fs::remove_dir_all(path).is_ok() || !path.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Remove the folders in `base` not changed for `age`.
fn sweep(base: &Path, age: Duration) {
    let Ok(entries) = std::fs::read_dir(base) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d > age);
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}
