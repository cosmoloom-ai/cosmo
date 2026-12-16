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
//!
//! Typed text is never dropped silently: opening another note (or a new
//! one) saves the open one first, and so does leaving the page; when that
//! save is refused the page asks before dropping the edits. Delete moves the
//! note to the system trash (asked first only when there is none).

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
use std::path::PathBuf;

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

/// A question the page asks before going on.
enum Ask {
    /// The edits could not be saved (`why`): open `to` and drop them?
    Discard { to: Option<String>, why: String },
    /// The note could not go to the trash: delete it for good?
    Delete(String),
}

/// A name for a new note saved without one: its first line, without the
/// heading marks.
fn title_of(body: &str) -> Option<String> {
    let line = body.lines().map(|l| l.trim().trim_start_matches('#').trim()).find(|l| !l.is_empty())?;
    Some(line.chars().take(60).collect())
}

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
    /// Where the notes are (`None` without a workspace). Kept: the page
    /// belongs to one workspace, and the save as it closes must not land in
    /// the next one.
    dir: Option<PathBuf>,
    ask: Option<Ask>,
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
        let dir = ws(&state, cx).map(|w| if jot { w.store.notes_dir() } else { w.store.memory_dir() });
        // Leaving the page (another workspace, the window closing) keeps what was typed.
        cx.on_release(|this, _| {
            if this.dirty()
                && let Some(Err(e)) = this.write()
            {
                cosmo_core::store::log_warn(&format!("note not saved on close: {e:#}"));
            }
        })
        .detach();
        let mut this = Self {
            state,
            jot,
            notes: vec![],
            selected: None,
            name: String::new(),
            body: String::new(),
            name_rev: 0,
            body_rev: 0,
            loaded: String::new(),
            pending: None,
            mem_rev: u64::MAX,
            dir,
            ask: None,
            _subs: vec![sub],
        };
        this.reload(cx);
        if let Some(first) = this.notes.first().map(|n| n.name.clone()) {
            this.open(Some(first), cx);
        }
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.mem_rev = ws(&self.state, cx).map(|w| w.events.get(Domain::Memory)).unwrap_or_default();
        self.notes = self.dir.as_deref().map(memory::list_in).unwrap_or_default();
        // Follow the open note on disk unless it has unsaved edits.
        if let Some(note) = self.selected.as_ref().and_then(|n| self.notes.iter().find(|x| &x.name == n))
            && note.body != self.loaded
            && self.body == self.loaded
        {
            self.pending = Some(note.body.clone());
        }
        cx.notify();
    }

    /// The editor holds text that is not on disk: edits to the open note
    /// (or a new name for it), or a new note with text.
    fn dirty(&self) -> bool {
        match &self.selected {
            Some(n) => {
                let typed = self.name.trim();
                // The same file name, as `memory::save_in` decides it.
                let renamed = !typed.is_empty() && typed != n && memory::note_name(typed).to_lowercase() != n.to_lowercase();
                self.body != self.loaded || renamed
            }
            None => !self.body.trim().is_empty(),
        }
    }

    /// Open a note (`None`: a new one). Unsaved edits are saved first; when
    /// the save is refused, the page asks before dropping them.
    fn select(&mut self, name: Option<String>, cx: &mut Context<Self>) {
        if self.dirty()
            && let Err(why) = self.save(cx)
        {
            self.ask = Some(Ask::Discard { to: name, why });
            cx.notify();
            return;
        }
        self.open(name, cx);
    }

    /// Show a note in the editor (what the editor held is dropped).
    fn open(&mut self, name: Option<String>, cx: &mut Context<Self>) {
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

    /// Write the editor's note; the file name it was saved under. Refused
    /// when the name belongs to another note or the open note changed on
    /// disk since it was loaded; a rename writes the new file before
    /// removing the old one. A note without a name keeps the open note's,
    /// or a new one is named after its first line. `None`: nothing to write.
    fn write(&self) -> Option<anyhow::Result<String>> {
        let dir = self.dir.as_ref()?;
        let typed = self.name.trim();
        let name = if typed.is_empty() { self.selected.clone().or_else(|| title_of(&self.body))? } else { typed.to_string() };
        let opened = self.selected.as_deref().map(|n| memory::Opened { name: n, loaded: &self.loaded });
        Some(memory::save_in(dir, &name, &self.body, opened))
    }

    /// Save the open note; `Err` says why it was refused.
    fn save(&mut self, cx: &mut Context<Self>) -> Result<(), String> {
        let body = self.body.clone();
        let Some(res) = self.write() else { return Ok(()) };
        let saved = match res {
            Ok(saved) => saved,
            Err(e) => return Err(format!("{e:#}")),
        };
        report(&self.state, Ok(()), Some(t(if self.jot { "jot.saved" } else { "memory.saved" })), cx);
        if self.name.trim().is_empty() {
            self.name = saved.clone();
            self.name_rev += 1;
        }
        self.selected = Some(saved);
        self.loaded = body;
        self.reload(cx);
        Ok(())
    }

    /// Move the open note to the system trash; without one, ask before
    /// deleting it for good.
    fn delete(&mut self, cx: &mut Context<Self>) {
        let (Some(dir), Some(name)) = (self.dir.clone(), self.selected.clone()) else { return };
        let job = blocking(cx, {
            let name = name.clone();
            move || memory::trash_in(&dir, &name).map_err(|e| e.to_string())
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| match res {
                Some(Ok(())) => {
                    report(&this.state, Ok(()), None, cx);
                    this.deleted(&name, cx);
                }
                Some(Err(_)) => {
                    this.ask = Some(Ask::Delete(name));
                    cx.notify();
                }
                None => {}
            });
        })
        .detach();
    }

    fn delete_for_good(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(dir) = self.dir.clone() else { return };
        if report(&self.state, memory::delete_in(&dir, &name), None, cx).is_some() {
            self.deleted(&name, cx);
        }
    }

    /// A note went: the list without it, and an empty editor unless another
    /// note was opened meanwhile.
    fn deleted(&mut self, name: &str, cx: &mut Context<Self>) {
        self.reload(cx);
        if self.selected.as_deref() == Some(name) {
            self.open(None, cx);
        }
    }

    fn ask_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let c = match self.ask.as_ref()? {
            Ask::Discard { why, .. } => Confirm { title: t("sc.discard_title"), body: why.clone(), action: t("sc.discard"), danger: true },
            Ask::Delete(name) => Confirm { title: tf("code.delete_title", &[("name", name)]), body: t("code.delete_body"), action: t("code.delete_forever"), danger: true },
        };
        let cancel = cx.listener(|this, _, _, cx| {
            this.ask = None;
            cx.notify();
        });
        let ok = cx.listener(|this, _, _, cx| {
            match this.ask.take() {
                Some(Ask::Discard { to, .. }) => this.open(to, cx),
                Some(Ask::Delete(name)) => this.delete_for_good(name, cx),
                None => {}
            }
            cx.notify();
        });
        Some(confirm_dialog(c, cancel, ok, window, cx).into_any_element())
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
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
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
        let surface = jsui::surface("memory", if self.jot { "notes-page" } else { "memory-page" })
            .props(props)
            .on("select", on(&me, |this, p: Pick, _, cx| this.select(p.name, cx)))
            .on("text", on(&me, |this, p: Typed, _, _| match p.which.as_str() {
                "name" => this.name = p.text,
                _ => this.body = p.text,
            }))
            .on("save", on(&me, |this, _: Value, _, cx| {
                if let Err(e) = this.save(cx) {
                    report(&this.state, Err::<(), _>(anyhow::anyhow!(e)), None, cx);
                }
            }))
            .on("delete", on(&me, |this, _: Value, _, cx| this.delete(cx)))
            .on("link", on(&me, |this, _: Value, _, cx| this.link_agents(cx)))
            .on("send", on(&me, |this, _: Value, window, cx| this.send(window, cx)));
        match self.ask_view(window, cx) {
            Some(ask) => div().size_full().child(surface).child(ask).into_any_element(),
            None => surface.into_any_element(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::title_of;

    #[test]
    fn a_new_note_is_named_after_its_first_line() {
        assert_eq!(title_of("\n## Ideas for Q3 \nmore").as_deref(), Some("Ideas for Q3"));
        assert_eq!(title_of(&"x".repeat(100)).map(|t| t.len()), Some(60));
        assert_eq!(title_of(" \n#\n"), None);
    }
}
