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
mod field;
mod natives;
mod reload;
mod surface;
#[cfg(test)]
mod tests;
mod values;

pub use surface::{JsUi, surface};

/// One line of numbers for the perf notes: runtime start, surface loads,
/// script renders and the bridge's work so far.
#[cfg_attr(not(test), allow(dead_code))]
pub fn perf_line(cx: &gpui_kit::App) -> String {
    let Some(ui) = cx.try_global::<JsUi>() else { return "no script runtime".into() };
    let m = ui.runtime.read_metrics();
    let loads: Vec<String> = ui.loads.iter().map(|d| format!("{:.1}", d.as_secs_f64() * 1000.)).collect();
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

/// Process start, before Cosmo binds its keys: the runtime's base layer
/// (style tables, base controls) binds its own keys first, so Cosmo's win.
pub fn init(cx: &mut gpui_kit::App) {
    gpui_shell::init(cx);
    natives::register(cx);
}
