//! The Project views that keep their own logic: Diagrams, API Contracts,
//! Screens, Manifest (standards), Memory and Skills. Each renders inside
//! the sheet.

mod ask;
pub mod contracts;
pub mod diagrams;
pub mod memory;
pub mod screens;
pub mod skills;
pub mod standards;

use crate::state::AppState;
use cosmo_core::workspace::Workspace;
use gpui_kit::*;

/// The open workspace (pages only exist while one is open).
pub fn ws(state: &Entity<AppState>, cx: &App) -> Option<Workspace> {
    state.read(cx).ws.clone()
}

/// Show a toast; `Err` values become error toasts.
pub fn report<T>(state: &Entity<AppState>, res: anyhow::Result<T>, ok: Option<String>, cx: &mut App) -> Option<T> {
    match res {
        Ok(v) => {
            state.update(cx, |s, cx| {
                if let Some(msg) = ok {
                    s.toast(msg, false);
                }
                s.changed();
                cx.notify();
            });
            Some(v)
        }
        Err(e) => {
            state.update(cx, |s, cx| {
                s.toast(format!("{e}"), true);
                cx.notify();
            });
            None
        }
    }
}
