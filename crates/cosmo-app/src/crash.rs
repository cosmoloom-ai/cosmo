//! Crash reports (and the crash-report dialog):
//! when the app panics, the panic hook writes a local report (version,
//! system, thread, message, backtrace and the end of the log) to
//! `crash-report.txt` in the config folder. On the next start the app
//! offers it: copy it for a GitHub issue or open its folder. Nothing is
//! uploaded. The dialog is drawn by the UI script `ui/surfaces/crash.js`.

use crate::i18n::t;
use crate::state::AppState;
use cosmo_core::config::AppConfig;
use gpui_kit::*;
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

/// The crash report dialog, over the whole window: copy the report, show
/// its file, or dismiss it (`done` runs once it is dismissed).
pub fn dialog(path: PathBuf, text: String, state: Entity<AppState>, done: impl Fn(&mut Window, &mut App) + 'static, window: &Window) -> AnyElement {
    let panic = text.lines().find(|l| l.starts_with("panic:")).unwrap_or_default().to_string();
    let size = window.viewport_size();
    let surface = crate::jsui::surface("crash", "crash-surface")
        .props(serde_json::json!({ "panic": panic }))
        .on("dismiss", move |_, window, cx| {
            dismiss();
            done(window, cx);
        })
        .on("folder", move |_, _, cx| crate::ui::system::reveal(&path, cx))
        .on("copy", move |_, _, cx| {
            cx.write_to_clipboard(ClipboardItem::new_string(text.clone()));
            state.update(cx, |s, cx| {
                s.toast(t("crash.copied"), false);
                cx.notify();
            });
        });
    deferred(anchored().position(point(px(0.), px(0.))).child(div().w(size.width).h(size.height).child(surface))).with_priority(3).into_any_element()
}

#[cfg(test)]
mod tests {
    // Not `super::*`: GPUI's `test` macro would shadow Rust's `#[test]`.
    use super::report;

    #[test]
    fn the_report_names_the_panic_and_ends_with_the_log() {
        let log = (1..=200).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let r = report("main", "boom at x.rs:1", "0: main", &log, 42);
        assert!(r.contains("panic: boom at x.rs:1") && r.contains("thread: main") && r.contains("0: main"));
        assert!(r.contains("line 200") && r.contains("line 81") && !r.contains("line 80\n"));
        assert!(r.contains(env!("CARGO_PKG_VERSION")));
    }
}
