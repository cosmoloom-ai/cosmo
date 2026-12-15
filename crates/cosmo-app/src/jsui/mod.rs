//! UI scripts: Cosmo's interface written in JavaScript (`ui/`), run by the
//! script runtime on top of GPUI. Rust keeps the logic and the state; a
//! script describes how a surface looks and what its controls do, and the
//! runtime turns that description into GPUI elements (no web view, no DOM).
//!
//! * [`surface()`]: place a script surface in the Rust tree.
//! * [`bridge`]: what scripts read (topics), run (actions, queries), hear
//!   (watched topics) and place (natives).
//! * [`bundle`]: the scripts ship inside the binary; debug builds may load a
//!   source folder with hot reload (`COSMO_UI_DEV=1`).
//!
//! The design is fixed: users change colours only (theme and overrides,
//! which reach scripts through the `theme` topic), never scripts.
//! `docs/ui-scripts.md` describes the architecture.

pub mod bridge;
pub mod bundle;
pub mod field;
mod natives;
mod reload;
mod surface;
#[cfg(test)]
mod tests;
pub(crate) mod values;

pub use surface::{JsUi, surface};

/// One line of numbers for the perf notes: runtime start, surface loads,
/// script renders and the bridge's work so far.
#[cfg(test)]
pub fn perf_line(cx: &gpui_kit::App) -> String {
    let Some(ui) = cx.try_global::<JsUi>() else { return "no script runtime".into() };
    let m = ui.runtime.read_metrics();
    let mut loads: Vec<String> = ui.loads.iter().take(16).map(|d| format!("{:.1}", d.as_secs_f64() * 1000.)).collect();
    if ui.loads.len() > 16 {
        loads.push(format!("… {} in all", ui.loads.len()));
    }
    let b = bridge::stats(cx);
    format!(
        "runtime_start_ms={:.1} surface_loads_ms=[{}] script_renders={} script_render_ms={:.2} slowest_render_ms={:.2} materialize_ms={:.2} materializations={} snapshots_built={} snapshots_unchanged={} refreshes={} actions={}",
        ui.start_time.as_secs_f64() * 1000.,
        loads.join(","),
        m.script_renders(),
        m.script_render_time().as_secs_f64() * 1000.,
        m.slowest_script_render().as_secs_f64() * 1000.,
        m.materialize_time().as_secs_f64() * 1000.,
        m.materializations(),
        b.snapshots_built,
        b.snapshots_unchanged,
        b.refreshes,
        b.actions,
    )
}

/// Time spent per named span (the perf notes in the UI tests): wrap a
/// piece of work in `let _s = prof::span("name");`. Nothing outside tests.
pub mod prof {
    #[cfg(test)]
    thread_local! {
        static SPANS: std::cell::RefCell<std::collections::BTreeMap<&'static str, (u64, std::time::Duration)>> = Default::default();
    }

    #[cfg(test)]
    pub struct Span(&'static str, std::time::Instant);
    #[cfg(not(test))]
    pub struct Span;

    #[inline]
    pub fn span(name: &'static str) -> Span {
        #[cfg(test)]
        return Span(name, std::time::Instant::now());
        #[cfg(not(test))]
        {
            let _ = name;
            Span
        }
    }

    #[cfg(test)]
    impl Drop for Span {
        fn drop(&mut self) {
            let took = self.1.elapsed();
            SPANS.with(|s| {
                let mut s = s.borrow_mut();
                let e = s.entry(self.0).or_default();
                e.0 += 1;
                e.1 += took;
            });
        }
    }

    /// `f`, timed as `name`.
    #[inline]
    pub fn time<R>(name: &'static str, f: impl FnOnce() -> R) -> R {
        let _s = span(name);
        f()
    }

    /// Every span so far as `name=count/total ms`, and forget them.
    #[cfg(test)]
    pub fn take() -> String {
        SPANS.with(|s| std::mem::take(&mut *s.borrow_mut()))
            .into_iter()
            .map(|(k, (n, t))| format!("{k}={n}/{:.1}", t.as_secs_f64() * 1000.))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// Process start, before Cosmo binds its keys: the runtime's base layer
/// (style tables, base controls) binds its own keys first, so Cosmo's win.
pub fn init(cx: &mut gpui_kit::App) {
    gpui_shell::init(cx);
    natives::register(cx);
}
