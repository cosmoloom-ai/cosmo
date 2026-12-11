//! Shared memory: the Markdown notes every agent reads (`.cosmo/memory`).
//! Refreshes quietly when the notes change on disk (an agent ran
//! `cosmo memory add`): the list updates, and the open note follows the
//! file unless you have unsaved edits in it.

use super::{report, ws};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::events::Domain;
use cosmo_core::memory::{self, Note};
use cosmo_core::model::ago;
use cosmo_core::{plugins, skills};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use gpui_kit::*;

pub struct MemoryPage {
    state: Entity<AppState>,
    notes: Vec<Note>,
    selected: Option<String>,
    name: Entity<InputState>,
    body: Entity<TextareaState>,
    /// The text last loaded into the editor (unsaved edits differ from it).
    loaded: String,
    /// A newer version of the open note, applied at the next render.
    pending: Option<String>,
    /// Memory revision of the workspace's file watcher.
    mem_rev: u64,
    _subs: Vec<Subscription>,
}

impl MemoryPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let name = cx.new(|cx| InputState::new(window, cx).placeholder(t("memory.topic")));
        let body = cx.new(|cx| TextareaState::new(window, cx).auto_grow(16, 60).placeholder(t("memory.body_placeholder")));
        let sub = cx.observe(&state, |this, state, cx| {
            let rev = state.read(cx).ws.as_ref().map(|w| w.events.get(Domain::Memory)).unwrap_or_default();
            if rev != this.mem_rev {
                this.reload(cx);
            }
        });
        let mut this = Self { state, notes: vec![], selected: None, name, body, loaded: String::new(), pending: None, mem_rev: u64::MAX, _subs: vec![sub] };
        this.reload(cx);
        if let Some(first) = this.notes.first().map(|n| n.name.clone()) {
            this.select(Some(first), window, cx);
        }
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        let w = ws(&self.state, cx);
        self.mem_rev = w.as_ref().map(|w| w.events.get(Domain::Memory)).unwrap_or_default();
        self.notes = w.map(|w| memory::list(&w.store)).unwrap_or_default();
        // Follow the open note on disk unless it has unsaved edits.
        if let Some(note) = self.selected.as_ref().and_then(|n| self.notes.iter().find(|x| &x.name == n))
            && note.body != self.loaded
            && self.body.read(cx).value().as_ref() == self.loaded
        {
            self.pending = Some(note.body.clone());
        }
        cx.notify();
    }

    fn select(&mut self, name: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.selected = name.clone();
        let body = name.as_ref().and_then(|n| self.notes.iter().find(|x| &x.name == n)).map(|n| n.body.clone()).unwrap_or_default();
        self.name.update(cx, |s, cx| s.set_value(name.unwrap_or_default(), window, cx));
        self.loaded = body.clone();
        self.pending = None;
        self.body.update(cx, |s, cx| s.set_value(body, window, cx));
        cx.notify();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let name = self.name.read(cx).value().to_string();
        let body = self.body.read(cx).value().to_string();
        if name.trim().is_empty() {
            return;
        }
        // Refused (and shown) when the name belongs to another note or the open note changed on
        // disk since it was loaded; a rename writes the new file before removing the old one.
        let opened = self.selected.as_deref().map(|n| memory::Opened { name: n, loaded: &self.loaded });
        let res = memory::save(&w.store, &name, &body, opened);
        if let Some(saved) = report(&self.state, res, Some(t("memory.saved")), cx) {
            self.selected = Some(saved);
            self.loaded = body;
        }
        self.reload(cx);
    }

    fn delete(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(w), Some(name)) = (ws(&self.state, cx), self.selected.clone()) else { return };
        report(&self.state, memory::delete(&w.store, &name), None, cx);
        self.reload(cx);
        self.select(None, window, cx);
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
            self.body.update(cx, |s, cx| s.set_value(body, window, cx));
        }
        let p = pal(cx);
        let actions = row()
            .gap(px(8.))
            .child(code(".cosmo/memory", cx))
            .child(
                button("link", t("memory.link_agents"), Some(IconName::Link), false, cx)
                    .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("memory.link_hint")).build(w, cx))
                    .on_click(cx.listener(|this, _, _, cx| this.link_agents(cx))),
            )
            .child(button("new-note", t("memory.new"), Some(IconName::Plus), true, cx).on_click(cx.listener(|this, _, w, cx| this.select(None, w, cx))))
            .into_any_element();
        let list = scroll("notes").p(px(8.)).children(self.notes.iter().map(|n| {
            let sel = self.selected.as_deref() == Some(&n.name);
            let name = n.name.clone();
            let first_line = n.body.lines().find(|l| !l.trim().is_empty() && !l.starts_with('#')).unwrap_or_default().to_string();
            clickable(SharedString::from(format!("note-{}", n.name)), sel, cx)
                .p(px(10.))
                .mb(px(2.))
                .child(
                    col()
                        .gap(px(2.))
                        .child(
                            row()
                                .gap(px(8.))
                                .child(ico(if n.name == "README" { IconName::BookOpen } else { IconName::FileText }, 14., p.muted))
                                .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(n.name.clone()))
                                .child(div().text_size(px(11.)).text_color(p.faint).child(ago(n.modified))),
                        )
                        .child(div().pl(px(22.)).text_size(px(11.5)).text_color(p.faint).truncate().child(first_line)),
                )
                .on_click(cx.listener(move |this, _, w, cx| this.select(Some(name.clone()), w, cx)))
        }));
        let editor = col()
            .size_full()
            .child(
                row()
                    .px(px(20.))
                    .py(px(10.))
                    .gap(px(8.))
                    .border_b_1()
                    .border_color(p.border)
                    .child(hit("note-name").w(px(260.)).child(Input::new(&self.name)))
                    .child(div().flex_1())
                    .when(self.selected.is_some(), |d| d.child(danger_button("del-note", t("common.delete"), cx).on_click(cx.listener(|this, _, w, cx| this.delete(w, cx)))))
                    .child(button("save-note", t("common.save"), Some(IconName::Check), true, cx).on_click(cx.listener(|this, _, _, cx| this.save(cx)))),
            )
            .child(scroll("note-body").debug_selector(|| "note-body".into()).p(px(20.)).child(Textarea::new(&self.body)));
        let body = row()
            .size_full()
            .items_start()
            .child(col().w(px(300.)).h_full().flex_none().border_r_1().border_color(p.border).child(list))
            .child(div().flex_1().h_full().min_w_0().child(editor));
        page("memory", t("nav.memory"), actions, body, cx)
    }
}
