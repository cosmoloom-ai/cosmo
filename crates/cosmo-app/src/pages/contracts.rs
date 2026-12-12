//! API Contracts: the workspace's OpenAPI and AsyncAPI files
//! (`contracts/`, see `cosmo_core::contracts`), listed under Diagrams in the
//! Project column. The open one shows readable: HTTP operations by tag
//! (method, path, summary, parameters, request and response schemas) or
//! event operations by channel (messages and their payloads), then the
//! shared schemas; "Source" shows the file itself, coloured, read-only.
//!
//! Drawn by the UI script `ui/surfaces/contracts.js`; this entity is its
//! controller. The parsed contract travels in the `contracts.doc` topic
//! (built once per file change, not per frame: a big contract is thousands
//! of rows); the source is the `contract_source` native (the code editor).

use super::ws;
use crate::editor::highlighter::{self, Colors};
use crate::jsui::{self, bridge};
use crate::places::natives::on;
use crate::state::AppState;
use crate::theme::pal;
use cosmo_core::contracts::{self, ContractFile, Doc};
use cosmo_core::events::Domain;
use gpui_kit::component::input::{Editor, EditorState};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cell::RefCell;
use std::rc::Rc;
use std::time::SystemTime;

pub enum ContractsEvent {
    /// Edit the file in the code viewer (workspace-relative path).
    OpenCode(String),
}

impl EventEmitter<ContractsEvent> for ContractsPage {}

pub struct ContractsPage {
    state: Entity<AppState>,
    pub(crate) list: Vec<ContractFile>,
    pub(crate) selected: Option<String>,
    /// The open file read (or why it could not be), as the topic carries
    /// it. Shared with the topic: it is rebuilt while this page updates,
    /// when the page itself cannot be read.
    doc: Rc<RefCell<Value>>,
    /// When the open file was read (a change on disk reads it again).
    read_at: Option<SystemTime>,
    raw: bool,
    source: Entity<EditorState>,
    /// The open file's text, for the source view at the next render.
    pending_text: Option<String>,
    rev: (u64, u64),
    _subs: Vec<Subscription>,
}

#[derive(Serialize)]
struct FileSnap {
    rel: String,
    name: String,
    spec: contracts::Spec,
}

#[derive(Serialize)]
struct Props {
    files: usize,
    file: Option<FileSnap>,
    raw: bool,
}

#[derive(Deserialize)]
struct Pick {
    rel: String,
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum DocSnap {
    Ok { rel: String, doc: Doc },
    Error { rel: String, error: String },
}

fn modified(path: &std::path::Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

impl ContractsPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::places::natives::ensure(cx);
        let colors = Colors::of(&pal(cx));
        let source = cx.new(|cx| EditorState::new(window, cx).folding(false).soft_wrap(false).line_number(true));
        source.update(cx, |e, cx| {
            e.set_highlighter_factory(highlighter::factory(colors), cx);
            e.set_highlighter("yaml".to_string(), cx);
        });
        // The files change when the Plan's API step or an agent writes them.
        let sub = cx.observe(&state, |this: &mut Self, state, cx| {
            let s = state.read(cx);
            let rev = (s.revision, s.domain(Domain::Git));
            if rev != this.rev {
                this.rev = rev;
                this.reload(cx);
            }
        });
        let doc = Rc::new(RefCell::new(Value::Null));
        let me = cx.weak_entity();
        bridge::native(cx, "contract_source", move |_, _, _, cx| match me.upgrade() {
            Some(page) => {
                let editor = page.read(cx).source.clone();
                div().size_full().min_h_0().child(Editor::new(&editor).bordered(false).readonly(true).font_family(crate::fonts::MONO).text_size(px(12.5)).size_full()).into_any_element()
            }
            None => Empty.into_any_element(),
        });
        let mut this = Self { state, list: vec![], selected: None, doc, read_at: None, raw: false, source, pending_text: None, rev: (0, 0), _subs: vec![sub] };
        this.reload(cx);
        this.load(window, cx);
        this
    }

    fn root(&self, cx: &App) -> Option<std::path::PathBuf> {
        ws(&self.state, cx).map(|w| w.root)
    }

    /// Re-list the files; the open one is read again when it changed.
    fn reload(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        self.list = contracts::list(&root);
        if self.selected.as_ref().is_none_or(|s| !self.list.iter().any(|f| f.rel == *s)) {
            self.selected = self.list.first().map(|f| f.rel.clone());
            self.read_at = None;
        }
        let stale = self.selected.as_ref().is_some_and(|rel| modified(&root.join(rel)) != self.read_at) || (self.selected.is_none() && !self.doc.borrow().is_null());
        if stale {
            self.read_open(cx);
        }
        cx.notify();
    }

    /// Read the open file into the topic and the source view.
    fn read_open(&mut self, cx: &mut Context<Self>) {
        let (Some(root), Some(rel)) = (self.root(cx), self.selected.clone()) else {
            *self.doc.borrow_mut() = Value::Null;
            self.read_at = None;
            bridge::changed(cx, "contracts.doc");
            return;
        };
        let path = root.join(&rel);
        self.read_at = modified(&path);
        let (text, snap) = match contracts::read(&path) {
            Ok((text, doc)) => (text, DocSnap::Ok { rel, doc }),
            Err(e) => (std::fs::read_to_string(&path).unwrap_or_default(), DocSnap::Error { rel, error: e.to_string() }),
        };
        *self.doc.borrow_mut() = serde_json::to_value(snap).unwrap_or(Value::Null);
        self.pending_text = Some(text);
        bridge::changed(cx, "contracts.doc");
    }

    /// The source view takes the new text at the next render (it needs the window).
    fn load(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(text) = self.pending_text.take() {
            self.source.update(cx, |e, cx| {
                e.set_value(text, window, cx);
                e.set_selected_range(0..0, cx);
            });
        }
    }

    pub(crate) fn open(&mut self, rel: String, cx: &mut Context<Self>) {
        if self.selected.as_deref() == Some(rel.as_str()) {
            return;
        }
        self.selected = Some(rel);
        self.read_open(cx);
        cx.notify();
    }
}

thread_local! {
    /// The page whose file the `contracts.doc` topic carries (one per open
    /// workspace; the one on screen takes the topic).
    static TOPIC_OWNER: std::cell::Cell<Option<EntityId>> = const { std::cell::Cell::new(None) };
}

impl Render for ContractsPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if TOPIC_OWNER.get() != Some(cx.entity_id()) {
            TOPIC_OWNER.set(Some(cx.entity_id()));
            let shared = self.doc.clone();
            bridge::topic(cx, "contracts.doc", move |_| shared.borrow().clone());
        }
        self.load(window, cx);
        let file = self.selected.as_ref().and_then(|rel| self.list.iter().find(|f| f.rel == *rel)).map(|f| FileSnap { rel: f.rel.clone(), name: f.name.clone(), spec: f.spec });
        let me = cx.entity().downgrade();
        jsui::surface("contracts", "contracts-page")
            .props(Props { files: self.list.len(), file, raw: self.raw })
            .on("raw", on(&me, |this, _: Value, _, cx| {
                this.raw = !this.raw;
                cx.notify();
            }))
            .on("open", on(&me, |this, p: Pick, _, cx| this.open(p.rel, cx)))
            .on("edit", on(&me, |this, _: Value, _, cx| {
                if let Some(rel) = this.selected.clone() {
                    cx.emit(ContractsEvent::OpenCode(rel));
                }
            }))
    }
}
