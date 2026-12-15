//! Shared memory: the Markdown notes every agent reads (`.cosmo/memory`).
//! Refreshes quietly when the notes change on disk (an agent ran
//! `cosmo memory add`): the list updates, and the open note follows the
//! file unless you have unsaved edits in it.
//!
//! The same page shows the user's own notes (Project › Notes,
//! `.cosmo/notes`, [`MemoryPage::notes`]): agents do not read them; the
//! selected text (or the whole note) is sent to an agent or a crew.
//!
//! Drawn by the UI script `ui/surfaces/memory.js`; this entity is its
//! controller. The name and text fields are the script's: what is typed
//! comes back with `text`, and Rust sets them again (`*_rev`) when another
//! note opens or the open one changed on disk.

use super::{report, ws};
use crate::jsui;
use crate::places::natives::on;
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::events::Domain;
use cosmo_core::memory::{self, Note};
use cosmo_core::model::ago;
use cosmo_core::{plugins, skills};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize)]
struct NoteRow {
    name: String,
    ago: String,
    /// The first line of text that is not a heading.
    first: String,
    readme: bool,
}

#[derive(Serialize)]
struct Props {
    /// The user's notes rather than the shared memory.
    jot: bool,
    notes: Vec<NoteRow>,
    selected: Option<String>,
    name: String,
    name_rev: u64,
    body: String,
    body_rev: u64,
}

#[derive(Deserialize)]
struct Pick {
    name: Option<String>,
}

#[derive(Deserialize)]
struct Typed {
    which: String,
    text: String,
}

/// The share name of the notes' text field (`jsui::field::selection`).
const BODY: &str = "jot-body";

pub struct MemoryPage {
    state: Entity<AppState>,
    /// The user's notes (`.cosmo/notes`) rather than the shared memory.
    jot: bool,
    notes: Vec<Note>,
    selected: Option<String>,
    /// The fields' text (the script's fields; set again when `*_rev` moves).
    name: String,
    body: String,
    name_rev: u64,
    body_rev: u64,
    /// The text last loaded into the editor (unsaved edits differ from it).
    loaded: String,
    /// A newer version of the open note, applied at the next render.
    pending: Option<String>,
    /// Memory revision of the workspace's file watcher.
    mem_rev: u64,
    _subs: Vec<Subscription>,
}

impl MemoryPage {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::make(state, false, cx)
    }

    /// The user's own notes (Project › Notes).
    pub fn notes(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::make(state, true, cx)
    }

    fn make(state: Entity<AppState>, jot: bool, cx: &mut Context<Self>) -> Self {
        crate::places::natives::ensure(cx);
        let sub = cx.observe(&state, |this, state, cx| {
            if this.jot {
                return;
            }
            let rev = state.read(cx).ws.as_ref().map(|w| w.events.get(Domain::Memory)).unwrap_or_default();
            if rev != this.mem_rev {
                this.reload(cx);
            }
        });
        let mut this = Self { state, jot, notes: vec![], selected: None, name: String::new(), body: String::new(), name_rev: 0, body_rev: 0, loaded: String::new(), pending: None, mem_rev: u64::MAX, _subs: vec![sub] };
        this.reload(cx);
        if let Some(first) = this.notes.first().map(|n| n.name.clone()) {
            this.select(Some(first), cx);
        }
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        let w = ws(&self.state, cx);
        self.mem_rev = w.as_ref().map(|w| w.events.get(Domain::Memory)).unwrap_or_default();
        self.notes = w.map(|w| memory::list_in(&self.dir(&w))).unwrap_or_default();
        // Follow the open note on disk unless it has unsaved edits.
        if let Some(note) = self.selected.as_ref().and_then(|n| self.notes.iter().find(|x| &x.name == n))
            && note.body != self.loaded
            && self.body == self.loaded
        {
            self.pending = Some(note.body.clone());
        }
        cx.notify();
    }

    fn select(&mut self, name: Option<String>, cx: &mut Context<Self>) {
        self.selected = name.clone();
        let body = name.as_ref().and_then(|n| self.notes.iter().find(|x| &x.name == n)).map(|n| n.body.clone()).unwrap_or_default();
        self.name = name.unwrap_or_default();
        self.name_rev += 1;
        self.loaded = body.clone();
        self.pending = None;
        self.body = body;
        self.body_rev += 1;
        cx.notify();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let (name, body) = (self.name.clone(), self.body.clone());
        if name.trim().is_empty() {
            return;
        }
        // Refused (and shown) when the name belongs to another note or the open note changed on
        // disk since it was loaded; a rename writes the new file before removing the old one.
        let opened = self.selected.as_deref().map(|n| memory::Opened { name: n, loaded: &self.loaded });
        let res = memory::save_in(&self.dir(&w), &name, &body, opened);
        if let Some(saved) = report(&self.state, res, Some(t(if self.jot { "jot.saved" } else { "memory.saved" })), cx) {
            self.selected = Some(saved);
            self.loaded = body;
        }
        self.reload(cx);
    }

    fn delete(&mut self, cx: &mut Context<Self>) {
        let (Some(w), Some(name)) = (ws(&self.state, cx), self.selected.clone()) else { return };
        report(&self.state, memory::delete_in(&self.dir(&w), &name), None, cx);
        self.reload(cx);
        self.select(None, cx);
    }

    /// Where the notes are.
    fn dir(&self, w: &cosmo_core::workspace::Workspace) -> std::path::PathBuf {
        if self.jot { w.store.notes_dir() } else { w.store.memory_dir() }
    }

    /// Send the selected text, or the whole note, to an agent or a crew:
    /// the two lists open under the pointer.
    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let selected = jsui::field::selection(BODY, cx).filter(|s| !s.trim().is_empty());
        let text = selected.unwrap_or_else(|| self.body.clone());
        if text.trim().is_empty() {
            self.state.update(cx, |s, cx| {
                s.toast(t("jot.empty"), false);
                cx.notify();
            });
            return;
        }
        let entries = crate::ui::context_menu::send_text_entries(&self.state, text, cx);
        crate::ui::context_menu::open(window.mouse_position(), entries, window, cx);
    }

    fn link_agents(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let res = skills::sync(&w.store, &w.root, &plugins::active_skills(&w.store)).map(|_| ());
        report(&self.state, res, Some(t("memory.linked")), cx);
    }
}

impl Render for MemoryPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if let Some(body) = self.pending.take() {
            self.loaded = body.clone();
            self.body = body;
            self.body_rev += 1;
        }
        let notes = self
            .notes
            .iter()
            .map(|n| NoteRow {
                name: n.name.clone(),
                ago: ago(n.modified),
                first: n.body.lines().find(|l| !l.trim().is_empty() && !l.starts_with('#')).unwrap_or_default().to_string(),
                readme: n.name == "README",
            })
            .collect();
        let props = Props { jot: self.jot, notes, selected: self.selected.clone(), name: self.name.clone(), name_rev: self.name_rev, body: self.body.clone(), body_rev: self.body_rev };
        let me = cx.entity().downgrade();
        jsui::surface("memory", if self.jot { "notes-page" } else { "memory-page" })
            .props(props)
            .on("select", on(&me, |this, p: Pick, _, cx| this.select(p.name, cx)))
            .on("text", on(&me, |this, p: Typed, _, _| match p.which.as_str() {
                "name" => this.name = p.text,
                _ => this.body = p.text,
            }))
            .on("save", on(&me, |this, _: Value, _, cx| this.save(cx)))
            .on("delete", on(&me, |this, _: Value, _, cx| this.delete(cx)))
            .on("link", on(&me, |this, _: Value, _, cx| this.link_agents(cx)))
            .on("send", on(&me, |this, _: Value, window, cx| this.send(window, cx)))
    }
}
