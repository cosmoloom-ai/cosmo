//! UI-thread watchdog (a development aid). The app marks the thread that
//! draws its windows ([`mark_ui_thread`]); with `COSMO_PERF_TRACE` set,
//! blocking work done on that thread (a process started, a keychain
//! read, a JSON store read, a path resolved on disk) is recorded with its
//! time and the app's call site. `COSMO_PERF_TRACE=<file>` also appends
//! each hit to that file as a line; any other value logs to stderr.
//!
//! Off (the default) a probe is one thread-local read and costs nothing
//! else.

use std::cell::Cell;
use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

thread_local! {
    static UI: Cell<bool> = const { Cell::new(false) };
    /// Timed probes open on this thread (a spawn inside one is not counted twice).
    static DEPTH: Cell<u32> = const { Cell::new(0) };
}

/// One piece of blocking work seen on the UI thread.
#[derive(Clone, Debug)]
pub struct Hit {
    /// `spawn`, `run`, `keychain`, `json`, `fs`.
    pub what: &'static str,
    /// The program, file or key.
    pub detail: String,
    pub took: Duration,
    /// The nearest frames of the app (`file:line`), innermost first.
    pub site: String,
}

fn clock() -> &'static Instant {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now)
}

/// Start the startup clock ([`phase`] times are from here).
pub fn start_clock() {
    clock();
}

/// With tracing on, log how long after [`start_clock`] the app reached `name`.
pub fn phase(name: &str) {
    if target().is_none() {
        return;
    }
    let line = format!("[perf] phase {name} at {:.1} ms", clock().elapsed().as_secs_f64() * 1000.0);
    match target().as_deref() {
        Some(path) if path.contains(['/', '\\']) => {
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(f, "{line}");
            }
        }
        _ => eprintln!("{line}"),
    }
}

/// The calling thread draws windows: blocking work on it is recorded.
pub fn mark_ui_thread() {
    UI.with(|u| u.set(true));
}

pub fn on_ui_thread() -> bool {
    UI.with(Cell::get)
}

fn target() -> &'static Option<String> {
    static T: OnceLock<Option<String>> = OnceLock::new();
    T.get_or_init(|| std::env::var("COSMO_PERF_TRACE").ok().filter(|v| !v.is_empty()))
}

/// Whether hits are recorded (`COSMO_PERF_TRACE` set, or [`force`]).
pub fn enabled() -> bool {
    FORCED.with(Cell::get) || target().is_some()
}

thread_local! {
    static FORCED: Cell<bool> = const { Cell::new(false) };
    static EVERY: Cell<bool> = const { Cell::new(false) };
}

/// Record on this thread regardless of the environment (tests).
pub fn force(on: bool) {
    FORCED.with(|f| f.set(on));
}

/// Record quick file reads too (under 1 ms; tests counting them).
pub fn every_read(on: bool) {
    EVERY.with(|f| f.set(on));
}

/// The most hits kept for [`take_hits`]. Only tests take them; an app run
/// with `COSMO_PERF_TRACE` set records for hours (the file or stderr has
/// them all), so past this the oldest go.
const KEEP: usize = 10_000;

fn hits_store() -> &'static Mutex<VecDeque<Hit>> {
    static H: OnceLock<Mutex<VecDeque<Hit>>> = OnceLock::new();
    H.get_or_init(|| Mutex::new(VecDeque::new()))
}

/// Everything recorded so far, up to the last [`KEEP`] (and forgets it).
pub fn take_hits() -> Vec<Hit> {
    hits_store().lock().map(|mut h| std::mem::take(&mut *h).into()).unwrap_or_default()
}

/// A timed piece of blocking work; recorded when dropped.
pub struct Probe {
    what: &'static str,
    detail: String,
    start: Instant,
}

/// Start timing `what` when on the UI thread with tracing on.
pub fn probe(what: &'static str, detail: impl FnOnce() -> String) -> Option<Probe> {
    if !on_ui_thread() || !enabled() {
        return None;
    }
    DEPTH.with(|d| d.set(d.get() + 1));
    Some(Probe { what, detail: detail(), start: Instant::now() })
}

impl Drop for Probe {
    fn drop(&mut self) {
        DEPTH.with(|d| d.set(d.get().saturating_sub(1)));
        record(self.what, std::mem::take(&mut self.detail), self.start.elapsed());
    }
}

/// A process about to start on the UI thread outside a timed probe (its
/// time is unknown here: the caller waits on it).
pub fn note_spawn(program: &str) {
    if !on_ui_thread() || !enabled() || DEPTH.with(Cell::get) > 0 {
        return;
    }
    record("spawn", program.to_string(), Duration::ZERO);
}

fn record(what: &'static str, detail: String, took: Duration) {
    // Quick file reads are many and cheap; a stack walk each would slow
    // the app far more than they do.
    if matches!(what, "json" | "fs") && took < Duration::from_millis(1) && !EVERY.with(Cell::get) {
        return;
    }
    // A file read names its file; walking the stack (symbols resolved)
    // costs tens of milliseconds, which would swamp what is measured.
    let site = if matches!(what, "json" | "fs") && took < Duration::from_millis(50) { String::new() } else { call_site() };
    let hit = Hit { what, detail, took, site };
    let line = format!("[perf] {:>8.2} ms  {:<8} {}  @ {}", took.as_secs_f64() * 1000.0, hit.what, hit.detail, hit.site);
    match target().as_deref() {
        Some(path) if path.contains(['/', '\\']) => {
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(f, "{line}");
            }
        }
        Some(_) => eprintln!("{line}"),
        None => {}
    }
    if let Ok(mut h) = hits_store().lock() {
        if h.len() >= KEEP {
            h.pop_front();
        }
        h.push_back(hit);
    }
}

/// Where it was called from: the nearest source location under `crates/`
/// (other than this file and the low-level helpers), then the nearest
/// two in the app itself.
fn call_site() -> String {
    let bt = std::backtrace::Backtrace::force_capture().to_string();
    let skip = ["perf.rs", "process.rs", "store.rs", "\\git.rs", "/git.rs"];
    let mut out: Vec<String> = vec![];
    for line in bt.lines() {
        let l = line.trim();
        let Some(at) = l.strip_prefix("at ") else { continue };
        let at = at.replace('\\', "/");
        let Some(i) = at.find("crates/") else { continue };
        let loc = &at[i + "crates/".len()..];
        if skip.iter().any(|s| loc.contains(&s.replace('\\', "/"))) || loc.contains("/vendor/") {
            continue;
        }
        // `file.rs:line:col` → `file.rs:line`
        let loc = match loc.find(".rs:") {
            Some(i) => {
                let rest = &loc[i + 4..];
                &loc[..i + 4 + rest.find(':').unwrap_or(rest.len())]
            }
            None => loc,
        };
        let app = loc.starts_with("cosmo-app/");
        if (out.is_empty() || app) && out.last().is_none_or(|l| l != loc) {
            out.push(loc.to_string());
        }
        if out.len() == 3 {
            break;
        }
    }
    out.join(" < ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_only_on_the_ui_thread() {
        force(true);
        drop(probe("run", || "off".into()));
        assert!(take_hits().iter().all(|h| h.detail != "off"), "not the UI thread yet");
        mark_ui_thread();
        drop(probe("run", || "git status".into()));
        note_spawn("gh");
        let hits = take_hits();
        assert!(hits.iter().any(|h| h.what == "run" && h.detail == "git status"));
        assert!(hits.iter().any(|h| h.what == "spawn" && h.detail == "gh"));
        UI.with(|u| u.set(false));
        force(false);
    }
}
