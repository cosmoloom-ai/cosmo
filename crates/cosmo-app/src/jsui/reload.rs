//! Hot reload of a dev scripts folder (debug builds, `COSMO_UI_DEV`): a
//! save makes every surface load its script again; a script that fails to
//! load keeps the view that worked, with the error shown over it.

use super::JsUi;
use gpui_kit::*;
use std::path::PathBuf;
use std::time::Duration;

pub fn start(dir: PathBuf, cx: &mut App) {
    let mut last = super::bundle::newest_change(&dir);
    cx.spawn(async move |cx| {
        loop {
            cx.background_executor().timer(Duration::from_millis(400)).await;
            let now = super::bundle::newest_change(&dir);
            if now == last {
                continue;
            }
            last = now;
            cx.update(|cx| {
                if let Some(ui) = cx.try_global::<JsUi>() {
                    let generation = ui.generation + 1;
                    cx.global_mut::<JsUi>().generation = generation;
                    cx.refresh_windows();
                }
            });
        }
    })
    .detach();
}
