//! Diagrams on a native canvas (design v2): one header (title, kind,
//! Export, more), a dot-grid canvas with a floating tool strip, a zoom pill
//! and an "Ask an agent" bar, and an inspector for the selection. Created
//! only when the user asks: pick one of the 19 kinds, let an agent draw it,
//! start blank or import a hardware source / model summary.
//!
//! The drawing comes from `cosmo_core::diagrams` (layout, routing, scene);
//! this page paints it, edits it (drag with snapping, multi-select,
//! connect, undo / redo) and saves it. A file whose boxes overlap is shown
//! arranged but written only when the user keeps it or edits.

mod canvas;
mod create;
mod export;
mod inspector;

use super::{report, ws};
use crate::state::{AppState, UiRequest};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::config::AppConfig;
use cosmo_core::diagrams::import::Format;
use cosmo_core::diagrams::layout::{self, ArrangeMode};
use cosmo_core::diagrams::scene::{self, Scene};
use cosmo_core::diagrams::{self, Diagram, Edge, Kind, Node, icons};
use cosmo_core::{pipeline, providers};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, TextareaState};
use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// What is selected on the canvas.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Sel {
    pub nodes: Vec<String>,
    pub edges: Vec<usize>,
}

impl Sel {
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty() && self.edges.is_empty()
    }
    pub fn node(id: &str) -> Self {
        Sel { nodes: vec![id.to_string()], edges: vec![] }
    }
    pub fn edge(ix: usize) -> Self {
        Sel { nodes: vec![], edges: vec![ix] }
    }
    /// The one selected node, when exactly one thing is selected.
    pub fn single_node(&self) -> Option<&str> {
        (self.nodes.len() == 1 && self.edges.is_empty()).then(|| self.nodes[0].as_str())
    }
    pub fn single_edge(&self) -> Option<usize> {
        (self.edges.len() == 1 && self.nodes.is_empty()).then(|| self.edges[0])
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tool {
    Select,
    Hand,
    Connect,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Menu {
    Add,
    Export,
    More,
    Ask,
    Problems,
    /// An inspector dropdown by field key.
    Field(&'static str),
}

pub(crate) enum Drag {
    Move { mouse: Point<Pixels>, start: Vec<(String, diagrams::Pos)>, moved: bool, before: Box<Diagram> },
    Pan { mouse: Point<Pixels>, start: Point<f32> },
    Marquee { from: (f32, f32), to: (f32, f32), add: bool },
    Connect { from: String, pin: Option<String>, to: (f32, f32) },
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum AskTarget {
    Run(String),
    NewTask,
    Quick,
}

/// The installed cloud icon packs and the icons already matched.
#[derive(Default)]
pub(crate) struct Icons {
    pub packs: Vec<icons::Pack>,
    cache: RefCell<HashMap<String, Option<PathBuf>>>,
}

impl Icons {
    pub fn resolve(&self, n: &Node) -> Option<PathBuf> {
        let provider = n.data.provider.as_deref()?;
        if self.packs.is_empty() {
            return None;
        }
        let key = format!("{provider}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}", n.data.service.as_deref().unwrap_or(""), n.data.icon.as_deref().unwrap_or(""), n.node_type, n.data.scope.as_deref().unwrap_or(""), n.data.exposure.as_deref().unwrap_or(""));
        if let Some(hit) = self.cache.borrow().get(&key) {
            return hit.clone();
        }
        let hit = icons::resolve(&self.packs, n);
        self.cache.borrow_mut().insert(key, hit.clone());
        hit
    }
}

pub fn icons_dir() -> PathBuf {
    AppConfig::dir().join("cloud-icons")
}

pub struct DiagramsPage {
    state: Entity<AppState>,
    pub(crate) list: Vec<(String, Diagram)>,
    pub(crate) selected: Option<String>,
    pub(crate) creating: bool,
    /// The drawing on screen (arranged when the file needed it).
    doc: Option<Diagram>,
    /// File text last read or written: a reload ignores our own writes.
    last_text: String,
    /// Arranged for view, not saved yet: (how, the file's own drawing).
    auto: Option<(ArrangeMode, Diagram)>,
    undo: Vec<Diagram>,
    redo: Vec<Diagram>,
    /// Coalesces typing in one inspector field into one undo step.
    last_edit: Option<(&'static str, Instant)>,
    scene: Rc<Scene>,
    zoom: f32,
    pan: Point<f32>,
    fit_pending: bool,
    /// The user moved the view: a resize keeps it (else the drawing is fitted again).
    user_view: bool,
    fitted: (f32, f32),
    tool: Tool,
    sel: Sel,
    drag: Option<Drag>,
    /// Alignment guides while moving: (vertical, position in diagram units).
    guides: Vec<(bool, f32)>,
    space_down: bool,
    bounds: Rc<Cell<Bounds<Pixels>>>,
    focus: FocusHandle,
    menu: Option<Menu>,
    // inspector
    inputs: HashMap<&'static str, Entity<InputState>>,
    areas: HashMap<&'static str, Entity<TextareaState>>,
    syncing: bool,
    /// The drawing changed outside the inspector: refill its fields on the next render.
    needs_sync: bool,
    show_doc: bool,
    // ask an agent
    ask: Entity<InputState>,
    ask_target: AskTarget,
    // creator
    /// The kinds picked (several generate one after another).
    kinds: Vec<Kind>,
    /// "Generate" with its progress per kind.
    pub(crate) batch: Option<create::Batch>,
    subject: Entity<InputState>,
    paste: Entity<TextareaState>,
    paste_format: Option<Format>,
    paste_note: Option<(String, bool)>,
    busy: Option<SharedString>,
    source_mode: bool,
    source: Entity<TextareaState>,
    icons: Rc<Icons>,
    save_gen: u64,
    rev: u64,
    _subs: Vec<Subscription>,
}

pub fn kind_icon(k: Kind) -> IconName {
    match k {
        Kind::UmlUsecase => IconName::UserRound,
        Kind::UmlClass => IconName::Braces,
        Kind::UmlSequence => IconName::ArrowRightLeft,
        Kind::UmlState => IconName::CircleDot,
        Kind::UmlActivity => IconName::Workflow,
        Kind::UmlComponent => IconName::Component,
        Kind::UmlPackage => IconName::Package,
        Kind::UmlDeployment => IconName::Server,
        Kind::C4Context => IconName::Globe,
        Kind::C4Container => IconName::Container,
        Kind::C4Component => IconName::Boxes,
        Kind::HighLevel => IconName::Cloud,
        Kind::Microservice => IconName::Hexagon,
        Kind::Erd => IconName::Table2,
        Kind::Dataflow => IconName::Waypoints,
        Kind::UxFlow => IconName::MousePointerClick,
        Kind::NnArchitecture => IconName::BrainCircuit,
        Kind::HwSchematic => IconName::CircuitBoard,
        Kind::FpgaBlock => IconName::Microchip,
    }
}

pub fn node_icon(t: &str) -> IconName {
    match t {
        "person" => IconName::User,
        "system" | "participant" => IconName::Box,
        "external-system" | "external-entity" => IconName::Globe,
        "container" => IconName::Container,
        "component" => IconName::Component,
        "database" | "datastore" => IconName::Database,
        "queue" => IconName::Rows3,
        "class" => IconName::Braces,
        "interface" => IconName::CircleDashed,
        "enum" => IconName::ListOrdered,
        "package" => IconName::Package,
        "actor" => IconName::UserRound,
        "entity" => IconName::Table2,
        "screen" | "client" => IconName::Monitor,
        "action" => IconName::Play,
        "note" => IconName::StickyNote,
        "node" => IconName::Server,
        "artifact" => IconName::FileBox,
        "api-gateway" => IconName::Router,
        "service" | "process" => IconName::Cog,
        "broker" => IconName::Radio,
        "layer" => IconName::Layers,
        "block" => IconName::Boxes,
        "part" => IconName::Cpu,
        "ip" => IconName::Grid3x3,
        "zone" => IconName::Frame,
        "trust-boundary" => IconName::ShieldCheck,
        "state" => IconName::CircleDot,
        "usecase" => IconName::Circle,
        "decision" | "choice" | "merge" => IconName::Diamond,
        _ => IconName::Square,
    }
}

impl DiagramsPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let subject = cx.new(|cx| InputState::new(window, cx).placeholder(t("diagrams.subject_placeholder")));
        let ask = cx.new(|cx| InputState::new(window, cx).placeholder(t("diagrams.ask_placeholder")));
        let source = cx.new(|cx| TextareaState::new(window, cx).auto_grow(20, 400));
        let paste = cx.new(|cx| TextareaState::new(window, cx).auto_grow(6, 16).placeholder(t("diagrams.paste_placeholder")));
        let mut subs = vec![cx.observe(&state, |this, state, cx| {
            if state.read(cx).revision != this.rev {
                this.reload(cx);
            }
        })];
        subs.push(cx.subscribe_in(&ask, window, |this, _, ev: &InputEvent, window, cx| {
            if let InputEvent::PressEnter { .. } = ev {
                let target = this.ask_target.clone();
                this.send_ask(target, window, cx);
            }
        }));
        subs.push(cx.subscribe(&paste, |this, input, ev: &InputEvent, cx| {
            if matches!(ev, InputEvent::Change) {
                let text = input.read(cx).value().to_string();
                this.paste_format = diagrams::import::detect(&text);
                this.paste_note = None;
                cx.notify();
            }
        }));
        let mut this = Self {
            state,
            list: vec![],
            selected: None,
            creating: false,
            doc: None,
            last_text: String::new(),
            auto: None,
            undo: vec![],
            redo: vec![],
            last_edit: None,
            scene: Rc::new(Scene::default()),
            zoom: 1.,
            pan: point(0., 0.),
            fit_pending: false,
            user_view: false,
            fitted: (0., 0.),
            tool: Tool::Select,
            sel: Sel::default(),
            drag: None,
            guides: vec![],
            space_down: false,
            bounds: Rc::new(Cell::new(Bounds::default())),
            focus: cx.focus_handle(),
            menu: None,
            inputs: HashMap::new(),
            areas: HashMap::new(),
            syncing: false,
            needs_sync: false,
            show_doc: false,
            ask,
            ask_target: AskTarget::NewTask,
            kinds: vec![Kind::C4Container],
            batch: None,
            subject,
            paste,
            paste_format: None,
            paste_note: None,
            busy: None,
            source_mode: false,
            source,
            icons: Rc::new(Icons::default()),
            save_gen: 0,
            rev: 0,
            _subs: subs,
        };
        this.load_icons(cx);
        this.reload(cx);
        this.creating = this.list.is_empty();
        // developer aid for screenshots: open a diagram by key or title
        let wanted = std::env::var("COSMO_START_DIAGRAM").ok();
        let first = wanted
            .and_then(|w| this.list.iter().find(|(k, d)| k.contains(&w) || d.title.eq_ignore_ascii_case(&w)).map(|d| d.0.clone()))
            .or_else(|| this.list.first().map(|d| d.0.clone()));
        if let Some(first) = first {
            this.open(first, window, cx);
        }
        this
    }

    fn load_icons(&mut self, cx: &mut Context<Self>) {
        let job = blocking(cx, || icons::list_packs(&icons_dir()));
        cx.spawn(async move |this, cx| {
            let packs = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.icons = Rc::new(Icons { packs, cache: RefCell::new(HashMap::new()) });
                this.rebuild();
                cx.notify();
            });
        })
        .detach();
    }

    /// Re-read the list; the open diagram is replaced when its file changed on disk.
    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        self.list = ws(&self.state, cx).map(|w| diagrams::list(&w.store)).unwrap_or_default();
        if let (Some(key), Some(w)) = (self.selected.clone(), ws(&self.state, cx))
            && let Ok(path) = diagrams::path_of(&w.store, &key)
        {
            match std::fs::read_to_string(&path) {
                Ok(text) if text != self.last_text && self.drag.is_none() => {
                    if let Some((_, d)) = self.list.iter().find(|(k, _)| *k == key).cloned() {
                        self.last_text = text;
                        self.show(d, false);
                        self.needs_sync = true;
                    }
                }
                Err(_) if !path.exists() => {
                    self.doc = None;
                    self.selected = None;
                    self.creating = self.list.is_empty();
                }
                _ => {}
            }
        }
        cx.notify();
    }

    /// Put a file's diagram on screen (arranged for view when it needs it).
    fn show(&mut self, d: Diagram, fresh: bool) {
        let (view, mode) = layout::arrange_for_view(&d);
        self.auto = (mode != ArrangeMode::None).then(|| (mode, layout::place_missing(&d)));
        self.doc = Some(view);
        if fresh {
            self.undo.clear();
            self.redo.clear();
            self.fit_pending = true;
            self.user_view = false;
        }
        let valid = |s: &Sel, d: &Diagram| Sel { nodes: s.nodes.iter().filter(|id| d.node(id).is_some()).cloned().collect(), edges: s.edges.iter().copied().filter(|&i| i < d.edges.len()).collect() };
        if let Some(doc) = &self.doc {
            self.sel = valid(&self.sel, doc);
        }
        self.rebuild();
    }

    pub(crate) fn open(&mut self, key: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, d)) = self.list.iter().find(|(k, _)| *k == key).cloned() else { return };
        self.last_text = ws(&self.state, cx).and_then(|w| diagrams::path_of(&w.store, &key).ok()).and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
        self.selected = Some(key);
        self.creating = false;
        self.source_mode = false;
        self.show_doc = false;
        self.sel = Sel::default();
        self.menu = None;
        self.show(d, true);
        self.sync_inspector(window, cx);
        cx.notify();
    }

    /// Rebuild the drawing (fast routes while dragging).
    pub(crate) fn rebuild(&mut self) {
        let fast = matches!(self.drag, Some(Drag::Move { moved: true, .. }));
        let icons = self.icons.clone();
        self.scene = Rc::new(match &self.doc {
            Some(d) => scene::build(d, &scene::Opts { fast, pack_icon: &|n| icons.resolve(n) }),
            None => Scene::default(),
        });
    }

    /// A change by the user: undo point, the new drawing, a (debounced) save.
    pub(crate) fn commit(&mut self, next: Diagram, field: Option<&'static str>, cx: &mut Context<Self>) {
        let Some(prev) = self.doc.clone() else { return };
        let coalesce = field.is_some() && self.last_edit.is_some_and(|(k, at)| Some(k) == field && at.elapsed() < Duration::from_millis(1500));
        if !coalesce {
            self.undo.push(prev);
            if self.undo.len() > 200 {
                self.undo.remove(0);
            }
        }
        self.last_edit = field.map(|f| (f, Instant::now()));
        self.needs_sync |= field.is_none();
        self.redo.clear();
        self.auto = None;
        self.doc = Some(next);
        self.rebuild();
        self.schedule_save(cx);
        cx.notify();
    }

    /// The arranged drawing becomes the file's.
    fn keep_arranged(&mut self, cx: &mut Context<Self>) {
        self.auto = None;
        self.schedule_save(cx);
        cx.notify();
    }

    fn undo(&mut self, cx: &mut Context<Self>) {
        let (Some(prev), Some(cur)) = (self.undo.pop(), self.doc.clone()) else { return };
        self.redo.push(cur);
        self.needs_sync = true;
        self.doc = Some(prev);
        self.last_edit = None;
        self.auto = None;
        self.rebuild();
        self.schedule_save(cx);
        cx.notify();
    }

    fn redo(&mut self, cx: &mut Context<Self>) {
        let (Some(next), Some(cur)) = (self.redo.pop(), self.doc.clone()) else { return };
        self.undo.push(cur);
        self.needs_sync = true;
        self.doc = Some(next);
        self.last_edit = None;
        self.auto = None;
        self.rebuild();
        self.schedule_save(cx);
        cx.notify();
    }

    fn schedule_save(&mut self, cx: &mut Context<Self>) {
        self.save_gen += 1;
        let gen_ = self.save_gen;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(350)).await;
            let _ = this.update(cx, |this, cx| {
                if this.save_gen == gen_ {
                    this.save_now(cx);
                }
            });
        })
        .detach();
    }

    fn save_now(&mut self, cx: &mut Context<Self>) {
        let (Some(w), Some(key), Some(doc)) = (ws(&self.state, cx), self.selected.clone(), self.doc.clone()) else { return };
        match diagrams::save(&w.store, &key, &doc) {
            Ok(saved) => {
                self.last_text = diagrams::path_of(&w.store, &saved).ok().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
                if let Some(entry) = self.list.iter_mut().find(|(k, _)| *k == key) {
                    entry.0 = saved.clone();
                    entry.1 = doc;
                }
                self.selected = Some(saved);
            }
            Err(e) => self.state.update(cx, |s, cx| {
                s.toast(format!("{e}"), true);
                cx.notify();
            }),
        }
    }

    /// Full layout, with undo.
    fn arrange(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = self.doc.clone() else { return };
        self.commit(layout::arrange_all(&doc), None, cx);
        self.fit_pending = true;
    }

    pub(crate) fn fit(&mut self, cx: &mut Context<Self>) {
        let b = self.bounds.get();
        let (bw, bh) = (f32::from(b.size.width), f32::from(b.size.height));
        let e = self.scene.extent;
        if bw > 0. && e.w > 0. {
            // room for the tool strip on the left and the bars at the bottom
            let (left, bottom) = (64., 80.);
            self.zoom = ((bw - left - 40.) / e.w).min((bh - bottom - 40.) / e.h).clamp(0.1, 1.5);
            self.pan = point(left + (bw - left - e.w * self.zoom) / 2. - e.x * self.zoom, 24. + (bh - bottom - 24. - e.h * self.zoom) / 2. - e.y * self.zoom);
            self.fit_pending = false;
        }
        cx.notify();
    }

    pub(crate) fn zoom_at(&mut self, factor: f32, anchor: Option<Point<f32>>, cx: &mut Context<Self>) {
        let b = self.bounds.get();
        let a = anchor.unwrap_or(point(f32::from(b.size.width) / 2., f32::from(b.size.height) / 2.));
        let z0 = self.zoom;
        let z1 = (z0 * factor).clamp(0.08, 4.);
        self.user_view = true;
        // keep the point under the anchor still
        self.pan = point(a.x - (a.x - self.pan.x) * z1 / z0, a.y - (a.y - self.pan.y) * z1 / z0);
        self.zoom = z1;
        cx.notify();
    }

    // ---- create / revise ----------------------------------------------------

    fn context(&self, cx: &App) -> String {
        ws(&self.state, cx)
            .map(|w| format!("{}\n\nRequirements:\n{}", pipeline::intent(&w.store), serde_json::to_string_pretty(&pipeline::requirements(&w.store)).unwrap_or_default()))
            .unwrap_or_default()
    }

    /// Save a new diagram and open it.
    pub(crate) fn add_diagram(&mut self, d: Diagram, name: &str, window: &mut Window, cx: &mut Context<Self>) {
        match self.save_new(d, name, cx) {
            Ok(saved) => self.open(saved, window, cx),
            Err(e) => {
                report::<()>(&self.state, Err(e), None, cx);
            }
        }
    }

    /// Save a new diagram (arranged when it needs it) without opening it.
    pub(crate) fn save_new(&mut self, mut d: Diagram, name: &str, cx: &mut Context<Self>) -> anyhow::Result<String> {
        let w = ws(&self.state, cx).ok_or_else(|| anyhow::anyhow!("no workspace"))?;
        if d.nodes.iter().any(|n| n.position.is_none()) {
            d = layout::arrange_all(&d);
        }
        let key = diagrams::new_key(&w.store, name);
        let saved = diagrams::save(&w.store, &key, &d)?;
        report(&self.state, Ok(()), None, cx);
        self.reload(cx);
        Ok(saved)
    }

    /// The subject typed in the creator and the file name for a kind.
    pub(crate) fn subject_name(&self, kind: Kind, cx: &App) -> (String, String) {
        let subject = self.subject.read(cx).value().to_string();
        let name = format!("{} {}", kind.id(), subject);
        (subject, name)
    }

    /// The picked kinds in the order the creator lists them.
    pub(crate) fn picked_kinds(&self) -> Vec<Kind> {
        Kind::ALL.into_iter().filter(|k| self.kinds.contains(k)).collect()
    }

    pub(crate) fn toggle_kind(&mut self, k: Kind, cx: &mut Context<Self>) {
        if let Some(i) = self.kinds.iter().position(|x| *x == k) {
            self.kinds.remove(i);
        } else {
            self.kinds.push(k);
        }
        cx.notify();
    }

    pub(crate) fn create_blank(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let kinds = self.picked_kinds();
        if kinds.is_empty() {
            report::<()>(&self.state, Err(anyhow::anyhow!(t("diagrams.pick_kind"))), None, cx);
            return;
        }
        // One blank diagram per kind; the first one opens.
        let mut first = None;
        for kind in kinds {
            let (subject, name) = self.subject_name(kind, cx);
            let title = if subject.trim().is_empty() { t(&kind.key()) } else { subject };
            match self.save_new(diagrams::blank(kind, &title), &name, cx) {
                Ok(key) => {
                    first.get_or_insert(key);
                }
                Err(e) => {
                    report::<()>(&self.state, Err(e), None, cx);
                }
            }
        }
        if let Some(key) = first {
            self.open(key, window, cx);
        }
    }

    /// One-shot generation of one diagram with the default agent, off the
    /// UI thread (the diagram is returned, not saved).
    pub(crate) fn generate_one(&self, kind: Kind, cx: &mut Context<Self>) -> Option<Task<Option<anyhow::Result<Diagram>>>> {
        let w = ws(&self.state, cx)?;
        let (subject, _) = self.subject_name(kind, cx);
        let title = if subject.trim().is_empty() { t(&kind.key()) } else { subject.clone() };
        let settings = self.state.read(cx).config.oneshot_provider();
        let prompt = diagrams::prompt(kind, &subject, &self.context(cx), None);
        Some(blocking(cx, move || {
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let mut d = diagrams::parse_reply(&reply, kind)?;
            if d.title.trim().is_empty() {
                d.title = title;
            }
            Ok::<Diagram, anyhow::Error>(layout::arrange_all(&d))
        }))
    }

    /// The text an agent gets to change the open diagram (or its selection).
    fn ask_prompt(&self, request: &str, cx: &App) -> Option<String> {
        let doc = self.doc.as_ref()?;
        let key = self.selected.clone()?;
        let root = ws(&self.state, cx).map(|w| w.root.display().to_string()).unwrap_or_default();
        let focus = if self.sel.is_empty() {
            String::new()
        } else {
            let nodes: Vec<String> = self.sel.nodes.iter().filter_map(|id| doc.node(id)).map(|n| format!("{} ({})", n.id, n.label)).collect();
            let edges: Vec<String> = self.sel.edges.iter().filter_map(|&i| doc.edges.get(i)).map(|e| format!("{} ({} → {})", e.id, e.source, e.target)).collect();
            format!("\nFocus on the selected elements: {}.", nodes.into_iter().chain(edges).collect::<Vec<_>>().join(", "))
        };
        Some(format!(
            "Revise the {} diagram in `{key}` (workspace {root}).{focus}\n\nRequest: {request}\n\n\
The file is a Cosmo diagram (format v1: nodes with id, type, label, description, data, optional position; edges with id, source, target, type, label, data). \
Edit it in place: keep every id and every existing position, change only what the request asks, add new nodes without a position. \
Allowed node types: {}. Allowed edge types: {}.",
            t(&doc.kind().key()),
            doc.kind().rules().0.join(", "),
            doc.kind().rules().1.join(", ")
        ))
    }

    pub(crate) fn send_ask(&mut self, target: AskTarget, window: &mut Window, cx: &mut Context<Self>) {
        let request = self.ask.read(cx).value().to_string();
        if request.trim().is_empty() {
            return;
        }
        self.ask_target = target.clone();
        self.menu = None;
        match target {
            AskTarget::Quick => self.revise_quick(request, cx),
            AskTarget::Run(run) => {
                let Some(text) = self.ask_prompt(&request, cx) else { return };
                self.state.update(cx, |s, cx| {
                    match s.send_to_run(&run, &text) {
                        Ok(()) => s.toast(t("diagrams.sent"), false),
                        Err(e) => s.toast(format!("{e}"), true),
                    }
                    cx.notify();
                });
            }
            AskTarget::NewTask => {
                let Some(text) = self.ask_prompt(&request, cx) else { return };
                self.state.update(cx, |s, cx| {
                    s.request(UiRequest::NewTask(text));
                    cx.notify();
                });
            }
        }
        self.ask.update(cx, |s, cx| s.set_value("", window, cx));
        cx.notify();
    }

    /// One-shot revise with the default agent (no session).
    fn revise_quick(&mut self, request: String, cx: &mut Context<Self>) {
        let (Some(w), Some(doc)) = (ws(&self.state, cx), self.doc.clone()) else { return };
        let settings = self.state.read(cx).config.oneshot_provider();
        self.busy = Some(tf("flow.thinking", &[("agent", settings.kind.label())]).into());
        cx.notify();
        let kind = doc.kind();
        let focus = if self.sel.is_empty() { String::new() } else { format!(" (only the elements {})", self.sel.nodes.join(", ")) };
        let prompt = diagrams::prompt(kind, &format!("{request}{focus}"), &self.context(cx), Some(&doc));
        let job = blocking(cx, move || {
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let d = diagrams::parse_reply(&reply, kind)?;
            Ok::<Diagram, anyhow::Error>(layout::place_missing(&d))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                if let Some(d) = report(&this.state, res, Some(t("diagrams.revised")), cx) {
                    this.commit(d, None, cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    // ---- editing --------------------------------------------------------------

    pub(crate) fn select(&mut self, sel: Sel, window: &mut Window, cx: &mut Context<Self>) {
        if sel != self.sel {
            self.sel = sel;
            self.last_edit = None;
            self.sync_inspector(window, cx);
        }
        if !matches!(self.menu, Some(Menu::Ask) | Some(Menu::Export) | Some(Menu::More)) {
            self.menu = None;
        }
        cx.notify();
    }

    pub(crate) fn add_node(&mut self, node_type: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        let b = self.bounds.get();
        let (zoom, pan) = (self.zoom, self.pan);
        let Some(mut doc) = self.doc.clone() else { return };
        let taken = doc.taken_ids();
        let id = diagrams::unique_id(node_type, &taken);
        let mut n = Node { id: id.clone(), node_type: node_type.into(), label: tf("diagrams.new_node", &[("type", &t(&format!("dnode.{node_type}")).to_lowercase())]), ..Default::default() };
        diagrams::size::seed_data(&mut n);
        if node_type == "process" {
            n.data.number = Some((doc.nodes.iter().filter(|x| x.node_type == "process").count() + 1).to_string());
        }
        if node_type == "datastore" {
            n.data.number = Some(format!("D{}", doc.nodes.iter().filter(|x| x.node_type == "datastore").count() + 1));
        }
        let s = diagrams::size::node_size(&n);
        let cxv = (f32::from(b.size.width) / 2. - pan.x) / zoom - s.w / 2.;
        let cyv = (f32::from(b.size.height) / 2. - pan.y) / zoom - s.h / 2.;
        n.position = Some(diagrams::Pos { x: snap(cxv, 8.), y: snap(cyv, 8.) });
        if matches!(node_type, "zone" | "trust-boundary") {
            n.data.size = Some(diagrams::Size { w: 420., h: 260. });
        }
        doc.nodes.push(n);
        self.menu = None;
        self.tool = Tool::Select;
        self.commit(doc, None, cx);
        self.select(Sel::node(&id), window, cx);
    }

    /// Sequence diagrams: a message from the first to the second participant, last.
    pub(crate) fn add_message(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut doc) = self.doc.clone() else { return };
        let parts: Vec<String> = doc.nodes.iter().filter(|n| n.node_type != "note").map(|n| n.id.clone()).collect();
        if parts.is_empty() {
            return;
        }
        let taken = doc.taken_ids();
        let id = diagrams::unique_id("m", &taken);
        let order = doc.edges.len() as f64 + 1.;
        let mut e = Edge { id, source: parts[0].clone(), target: parts.get(1).unwrap_or(&parts[0]).clone(), edge_type: "message".into(), label: Some(t("diagrams.default_message")), ..Default::default() };
        e.data.order = Some(diagrams::Num(order));
        e.data.message_type = Some("sync".into());
        doc.edges.push(e);
        let ix = doc.edges.len() - 1;
        diagrams::renumber(&mut doc);
        self.commit(doc, None, cx);
        self.select(Sel::edge(ix), window, cx);
    }

    pub(crate) fn connect(&mut self, from: String, to: String, from_pin: Option<String>, to_pin: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut doc) = self.doc.clone() else { return };
        if from == to && doc.kind() != Kind::UmlSequence && doc.kind() != Kind::UmlState {
            return;
        }
        let taken = doc.taken_ids();
        let id = diagrams::unique_id(&format!("{from}-{to}"), &taken);
        let mut e = Edge { id, source: from, target: to, edge_type: doc.kind().rules().1[0].into(), ..Default::default() };
        e.data.source_pin = from_pin;
        e.data.target_pin = to_pin;
        if doc.kind() == Kind::UmlSequence {
            e.data.order = Some(diagrams::Num(doc.edges.len() as f64 + 1.));
            e.data.message_type = Some("sync".into());
        }
        doc.edges.push(e);
        let ix = doc.edges.len() - 1;
        self.commit(doc, None, cx);
        self.select(Sel::edge(ix), window, cx);
    }

    pub(crate) fn delete_selected(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sel.is_empty() {
            return;
        }
        let Some(mut doc) = self.doc.clone() else { return };
        let nodes = self.sel.nodes.clone();
        let mut edges = self.sel.edges.clone();
        edges.sort_unstable();
        for i in edges.into_iter().rev() {
            if i < doc.edges.len() {
                doc.edges.remove(i);
            }
        }
        doc.nodes.retain(|n| !nodes.contains(&n.id));
        doc.edges.retain(|e| !nodes.contains(&e.source) && !nodes.contains(&e.target));
        for n in doc.nodes.iter_mut() {
            if let Some(c) = n.data.contains.as_mut() {
                c.retain(|x| !nodes.contains(x));
            }
        }
        if doc.kind() == Kind::UmlSequence {
            diagrams::renumber(&mut doc);
        }
        self.commit(doc, None, cx);
        self.select(Sel::default(), window, cx);
    }

    fn select_all(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        let sel = Sel { nodes: doc.nodes.iter().map(|n| n.id.clone()).collect(), edges: vec![] };
        self.select(sel, window, cx);
    }

    /// Move the selected nodes by (dx, dy) diagram units.
    fn nudge(&mut self, dx: f32, dy: f32, cx: &mut Context<Self>) {
        let Some(mut doc) = self.doc.clone() else { return };
        let mut ids = self.sel.nodes.clone();
        for id in self.sel.nodes.clone() {
            if doc.node(&id).is_some_and(diagrams::is_container) {
                ids.extend(diagrams::members_of(&doc, &id));
            }
        }
        if ids.is_empty() {
            return;
        }
        for n in doc.nodes.iter_mut().filter(|n| ids.contains(&n.id)) {
            let p = n.position.unwrap_or_default();
            n.position = Some(diagrams::Pos { x: p.x + dx, y: p.y + dy });
        }
        self.commit(doc, Some("nudge"), cx);
    }

    fn delete_diagram(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(w), Some(key)) = (ws(&self.state, cx), self.selected.take()) else { return };
        report(&self.state, diagrams::delete(&w.store, &key), None, cx);
        self.doc = None;
        self.menu = None;
        self.reload(cx);
        match self.list.first().map(|d| d.0.clone()) {
            Some(n) => self.open(n, window, cx),
            None => self.creating = true,
        }
    }

    fn save_source(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.source.read(cx).value().to_string();
        let res = serde_json::from_str::<Diagram>(&text).map_err(anyhow::Error::from).map(|mut d| {
            d.migrate();
            layout::place_missing(&d)
        });
        match res {
            Ok(d) => {
                self.source_mode = false;
                self.commit(d, None, cx);
                self.select(Sel::default(), window, cx);
            }
            Err(e) => self.state.update(cx, |s, cx| {
                s.toast(format!("{e}"), true);
                cx.notify();
            }),
        }
    }

    fn key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.creating || self.source_mode || self.doc.is_none() {
            return;
        }
        // typing in a field: the field gets the keys
        let typing = self.inputs.values().any(|i| i.read(cx).focus_handle(cx).is_focused(window))
            || self.areas.values().any(|a| a.read(cx).focus_handle(cx).is_focused(window))
            || self.ask.read(cx).focus_handle(cx).is_focused(window);
        if typing {
            return;
        }
        let k = &ev.keystroke;
        let ctrl = k.modifiers.control || k.modifiers.platform;
        let step = if k.modifiers.shift { 10. } else { 1. };
        match k.key.as_str() {
            "z" if ctrl && k.modifiers.shift => self.redo(cx),
            "z" if ctrl => self.undo(cx),
            "y" if ctrl => self.redo(cx),
            "a" if ctrl => self.select_all(window, cx),
            "delete" | "backspace" => self.delete_selected(window, cx),
            "escape" => {
                self.tool = Tool::Select;
                self.drag = None;
                self.menu = None;
                self.select(Sel::default(), window, cx);
            }
            "v" if !ctrl => self.tool = Tool::Select,
            "h" if !ctrl => self.tool = Tool::Hand,
            "c" if !ctrl => self.tool = Tool::Connect,
            "=" | "+" => self.zoom_at(1.2, None, cx),
            "-" => self.zoom_at(1. / 1.2, None, cx),
            "0" if !ctrl => {
                let z = 1. / self.zoom;
                self.zoom_at(z, None, cx);
            }
            "1" if k.modifiers.shift => self.fit(cx),
            "left" => self.nudge(-step, 0., cx),
            "right" => self.nudge(step, 0., cx),
            "up" => self.nudge(0., -step, cx),
            "down" => self.nudge(0., step, cx),
            "space" => {
                self.space_down = true;
            }
            _ => return,
        }
        cx.stop_propagation();
        cx.notify();
    }

    // ---- rendering --------------------------------------------------------------

    pub(crate) fn close_menu(cx: &mut Context<Self>) -> impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static {
        cx.listener(|this, _: &MouseDownEvent, _, cx| {
            this.menu = None;
            cx.notify();
        })
    }

    fn toggle_menu(&mut self, m: Menu, cx: &mut Context<Self>) {
        self.menu = if self.menu.as_ref() == Some(&m) { None } else { Some(m) };
        cx.notify();
    }

    fn header(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(doc) = self.doc.as_ref().filter(|_| !self.creating) else {
            return panel_header(t("diagrams.new"), None, div(), cx).into_any_element();
        };
        let title = DiagramsPage::title_of(self.selected.as_deref().unwrap_or_default(), doc);
        let problems = doc.problems();
        let kind_tag = div()
            .h(px(22.))
            .px(px(7.))
            .flex()
            .items_center()
            .rounded(px(4.))
            .border_1()
            .border_color(p.line_strong)
            .text_size(px(11.5))
            .font_weight(FontWeight::MEDIUM)
            .text_color(p.fg2)
            .child(doc.kind().tag());
        let mut meta = row().gap(px(8.)).child(kind_tag);
        if !problems.is_empty() {
            let items: Vec<AnyElement> = problems.iter().enumerate().map(|(i, pr)| menu_row(("problem", i), Some(ico(IconName::TriangleAlert, 13., p.st_wait).into_any_element()), pr.clone(), None, false, cx).into_any_element()).collect();
            meta = meta.child(
                col()
                    .child(
                        chip("problems", tf("diagrams.problems", &[("n", &problems.len().to_string())]), Some(IconName::TriangleAlert), ChipKind::Ghost, cx)
                            .text_color(p.st_wait_text)
                            .on_click(cx.listener(|this, _, _, cx| this.toggle_menu(Menu::Problems, cx))),
                    )
                    .when(self.menu == Some(Menu::Problems), |d| d.child(menu_w(items, 420., Self::close_menu(cx), cx))),
            );
        }
        let actions = row()
            .gap(px(2.))
            .child(col().child(btn_icon("export", IconName::Share, t("diagrams.export"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.toggle_menu(Menu::Export, cx)))).when(self.menu == Some(Menu::Export), |d| d.child(self.export_menu(cx))))
            .child(col().child(icon_button("more", IconName::Ellipsis, t("diagrams.more"), cx).on_click(cx.listener(|this, _, _, cx| this.toggle_menu(Menu::More, cx)))).when(self.menu == Some(Menu::More), |d| d.child(self.more_menu(cx))));
        panel_header(title, Some(meta.into_any_element()), actions, cx).into_any_element()
    }

    fn more_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let lead = |i: IconName| Some(ico(i, 14., p.fg3).into_any_element());
        let can_undo = !self.undo.is_empty();
        let can_redo = !self.redo.is_empty();
        let items = vec![
            menu_row("m-undo", lead(IconName::Undo2), t("diagrams.undo"), Some(kbd("Ctrl Z", cx).into_any_element()), false, cx)
                .when(!can_undo, |d| d.opacity(0.45))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.menu = None;
                    this.undo(cx)
                }))
                .into_any_element(),
            menu_row("m-redo", lead(IconName::Redo2), t("diagrams.redo"), Some(kbd("Ctrl Y", cx).into_any_element()), false, cx)
                .when(!can_redo, |d| d.opacity(0.45))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.menu = None;
                    this.redo(cx)
                }))
                .into_any_element(),
            menu_row("m-arrange", lead(IconName::WandSparkles), t("diagrams.arrange"), None, false, cx)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.menu = None;
                    this.arrange(cx)
                }))
                .into_any_element(),
            menu_sep(cx),
            menu_row("m-props", lead(IconName::SlidersHorizontal), t("diagrams.properties"), None, self.show_doc, cx)
                .on_click(cx.listener(|this, _, window, cx| {
                    this.menu = None;
                    this.show_doc = !this.show_doc;
                    this.sel = Sel::default();
                    this.sync_inspector(window, cx);
                    cx.notify();
                }))
                .into_any_element(),
            menu_row("m-source", lead(IconName::Code), t("diagrams.source"), None, self.source_mode, cx)
                .on_click(cx.listener(|this, _, window, cx| {
                    this.menu = None;
                    this.source_mode = !this.source_mode;
                    if this.source_mode {
                        let text = this.doc.as_ref().and_then(|d| serde_json::to_string_pretty(d).ok()).unwrap_or_default();
                        this.source.update(cx, |s, cx| s.set_value(text, window, cx));
                    }
                    cx.notify();
                }))
                .into_any_element(),
            menu_row("m-icons", lead(IconName::Cloud), t("diagrams.import_icons"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.import_icons(false, cx))).into_any_element(),
            menu_row("m-icons-dir", lead(IconName::FolderOpen), t("diagrams.import_icons_folder"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.import_icons(true, cx))).into_any_element(),
            menu_sep(cx),
            menu_row("m-delete", Some(ico(IconName::Trash, 14., p.st_err).into_any_element()), t("diagrams.delete"), None, false, cx)
                .text_color(p.st_err)
                .on_click(cx.listener(|this, _, w, cx| this.delete_diagram(w, cx)))
                .into_any_element(),
        ];
        menu_w(items, 240., Self::close_menu(cx), cx).into_any_element()
    }

    /// Import an icon pack (a vendor ZIP, or a folder) into the shared store.
    fn import_icons(&mut self, folder: bool, cx: &mut Context<Self>) {
        self.menu = None;
        let rx = cx.prompt_for_paths(PathPromptOptions { files: !folder, directories: folder, multiple: false, prompt: Some(t("diagrams.import_icons").into()) });
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(path) = paths.into_iter().next() else { return };
            let job = cx.update(|cx| {
                blocking(cx, move || -> Result<usize, String> {
                    let dir = icons_dir();
                    if path.is_dir() {
                        icons::import_folder(&path, &dir, None).map(|v| v.iter().map(|i| i.index.icons.len()).sum()).map_err(|e| e.to_string())
                    } else {
                        icons::import_zip(&path, &dir, None).map(|i| i.index.icons.len()).map_err(|e| e.to_string())
                    }
                })
            });
            let res = job.await.unwrap_or_else(|| Err("interrupted".into()));
            let _ = this.update(cx, |this, cx| {
                match res {
                    Ok(n) => {
                        this.state.update(cx, |s, cx| {
                            s.toast(tf("diagrams.icons_imported", &[("n", &n.to_string())]), false);
                            cx.notify();
                        });
                        this.load_icons(cx);
                    }
                    Err(e) => this.state.update(cx, |s, cx| {
                        s.toast(e, true);
                        cx.notify();
                    }),
                }
            });
        })
        .detach();
    }

    fn editor(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if self.source_mode {
            return col()
                .size_full()
                .child(scroll("source").flex_1().p(px(16.)).font_family("JetBrains Mono").child(gpui_kit::component::input::Textarea::new(&self.source)))
                .child(
                    row()
                        .p(px(12.))
                        .gap(px(8.))
                        .justify_end()
                        .border_t_1()
                        .border_color(p.sheet_line)
                        .child(btn("cancel-source", t("common.cancel"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.source_mode = false;
                            cx.notify();
                        })))
                        .child(btn("apply-source", t("diagrams.apply"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, w, cx| this.save_source(w, cx)))),
                )
                .into_any_element();
        }
        let canvas = self.canvas_view(window, cx);
        let inspector = self.inspector(window, cx);
        row().size_full().items_start().child(div().flex_1().h_full().min_w_0().child(canvas)).children(inspector).into_any_element()
    }

    /// Start a new diagram (the creator shows in place of the canvas).
    pub(crate) fn start_new(&mut self, cx: &mut Context<Self>) {
        // A finished batch makes way for the creator.
        if self.batch.as_ref().is_some_and(|b| !b.running) {
            self.batch = None;
        }
        self.creating = true;
        self.menu = None;
        cx.notify();
    }

    /// Title shown for a diagram in lists.
    pub(crate) fn title_of(name: &str, d: &Diagram) -> String {
        if d.title.trim().is_empty() {
            let file = name.rsplit('/').next().unwrap_or(name);
            file.trim_end_matches(".json").trim_end_matches(".cosmo").trim_end_matches(".orqen").to_string()
        } else {
            d.title.clone()
        }
    }
}

pub(crate) fn snap(v: f32, grid: f32) -> f32 {
    (v / grid).round() * grid
}

/// The diagram list lives in the Project navigation; this view is one
/// header plus the canvas (or the creator).
impl Render for DiagramsPage {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.needs_sync {
            self.needs_sync = false;
            self.sync_inspector(window, cx);
        }
        let main: AnyElement = if self.creating || self.doc.is_none() {
            match self.busy.clone() {
                Some(b) => div().p(px(28.)).child(busy(b, cx)).into_any_element(),
                None if self.batch.is_some() => self.batch_view(cx),
                None => self.creator(window, cx),
            }
        } else {
            self.editor(window, cx)
        };
        col()
            .size_full()
            .track_focus(&self.focus)
            .key_context("Diagrams")
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| this.key(ev, window, cx)))
            .on_key_up(cx.listener(|this, ev: &KeyUpEvent, _, cx| {
                if ev.keystroke.key == "space" {
                    this.space_down = false;
                    cx.notify();
                }
            }))
            .child(self.header(cx))
            .child(div().flex_1().min_h_0().child(main))
    }
}
