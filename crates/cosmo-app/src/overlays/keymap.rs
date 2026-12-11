//! The keymap overlay (Ctrl+/, Cmd+/ on macOS): every shortcut, grouped.
//! The same list is Settings › Shortcuts (`crate::keymap`). Typing
//! filters it live (`/` starts, Backspace edits, Ctrl+U clears).
//!
//! Drawn by the UI script `ui/surfaces/keymap.js` (it keeps the typed
//! filter); the `keymap.groups` query answers with the filtered list.

use crate::i18n::t;
use crate::jsui::bridge;
use gpui_kit::*;
use serde::{Deserialize, Serialize};

pub enum KeymapEvent {
    Close,
}

impl EventEmitter<KeymapEvent> for KeymapHelp {}

pub struct KeymapHelp;

#[derive(Deserialize)]
struct Filter {
    filter: String,
}

#[derive(Serialize)]
struct Row {
    label: String,
    keys: String,
}

#[derive(Serialize)]
struct Group {
    title: String,
    rows: Vec<Row>,
}

impl KeymapHelp {
    pub fn new(cx: &mut Context<Self>) -> Self {
        bridge::query(cx, "keymap.groups", |f: Filter, _| {
            crate::keymap::filter(crate::keymap::groups(), &f.filter)
                .into_iter()
                .map(|(title, rows)| Group { title: t(title), rows: rows.into_iter().map(|(label, keys)| Row { label, keys }).collect() })
                .collect::<Vec<_>>()
        });
        Self
    }
}

impl Render for KeymapHelp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        // The list fits a short window (its own scroll takes the rest).
        let viewport_h = f32::from(window.viewport_size().height).round();
        crate::jsui::surface("keymap", "keymap").props(serde_json::json!({ "viewport_h": viewport_h })).on("close", move |_, _, cx| {
            let _ = me.update(cx, |_, cx| cx.emit(KeymapEvent::Close));
        })
    }
}
