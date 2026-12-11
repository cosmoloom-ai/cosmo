//! Crash reports (and the crash-report dialog):
//! when the app panics, the panic hook writes a local report (version,
//! system, thread, message, backtrace and the end of the log) to
//! `crash-report.txt` in the config folder. On the next start the app
//! offers it: copy it for a GitHub issue or open its folder. Nothing is
//! uploaded.

use cosmo_core::config::AppConfig;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

const FILE: &str = "crash-report.txt";
/// Lines of the log the report ends with.
const LOG_TAIL: usize = 120;

fn path() -> PathBuf {
    AppConfig::dir().join(FILE)
}

/// The report's text.
pub fn report(thread: &str, message: &str, backtrace: &str, log: &str, now: i64) -> String {
    let tail: Vec<&str> = log.lines().rev().take(LOG_TAIL).collect::<Vec<_>>().into_iter().rev().collect();
    format!(
        "Cosmo crash report\n\nversion: {}\nsystem: {} {}\ntime (unix): {now}\nthread: {thread}\n\npanic: {message}\n\nbacktrace:\n{backtrace}\n\nlog (last {} lines):\n{}\n",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        tail.len(),
        tail.join("\n")
    )
}

/// Write the report (the first panic of this run only).
pub fn record(thread: &str, message: &str, backtrace: &str) {
    static DONE: AtomicBool = AtomicBool::new(false);
    if cfg!(test) || DONE.swap(true, Ordering::SeqCst) {
        return;
    }
    let log = std::fs::read_to_string(cosmo_core::store::log_path()).unwrap_or_default();
    let text = report(thread, message, backtrace, &log, cosmo_core::model::now());
    let _ = std::fs::create_dir_all(AppConfig::dir());
    let _ = std::fs::write(path(), text);
}

/// A report from a crash not shown yet: its path and text.
pub fn pending() -> Option<(PathBuf, String)> {
    let p = path();
    let text = std::fs::read_to_string(&p).ok()?;
    Some((p, text))
}

/// The report was seen: it is kept as `crash-report-<time>.txt`, not offered again.
pub fn dismiss() {
    let p = path();
    if p.exists() {
        let _ = std::fs::rename(&p, AppConfig::dir().join(format!("crash-report-{}.txt", cosmo_core::model::now())));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_report_names_the_panic_and_ends_with_the_log() {
        let log = (1..=200).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let r = report("main", "boom at x.rs:1", "0: main", &log, 42);
        assert!(r.contains("panic: boom at x.rs:1") && r.contains("thread: main") && r.contains("0: main"));
        assert!(r.contains("line 200") && r.contains("line 81") && !r.contains("line 80\n"));
        assert!(r.contains(env!("CARGO_PKG_VERSION")));
    }
}
