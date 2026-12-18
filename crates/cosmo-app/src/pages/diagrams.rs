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
//!
//! Drawn by the UI script `ui/surfaces/diagrams.js`; this entity is its
//! controller. The canvas is the native `diagram_canvas` ([`canvas`]); the
//! chrome over it, the inspector and the creator are the script's, and so
//! are their text fields (what is typed comes back with the callbacks).

mod canvas;
mod create;
mod export;
mod inspector;

use super::{report, ws};
use crate::jsui;
use crate::places::natives::{self, on};
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::config::AppConfig;
use cosmo_core::manifest::platform;
use cosmo_core::diagrams::import::Format;
use cosmo_core::diagrams::layout::{self, ArrangeMode};
use cosmo_core::diagrams::scene::{self, Scene};
use cosmo_core::diagrams::{self, Diagram, Edge, Kind, Node, icons};
use cosmo_core::{pipeline, providers};
use gpui_kit::*;
use serde::Deserialize;
use serde_json::Value;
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

pub(crate) enum Drag {
    Move { mouse: Point<Pixels>, start: Vec<(String, diagrams::Pos)>, moved: bool, before: Box<Diagram> },
    Pan { mouse: Point<Pixels>, start: Point<f32> },
    Marquee { from: (f32, f32), to: (f32, f32), add: bool },
    Connect { from: String, pin: Option<String>, to: (f32, f32) },
}

pub(crate) use super::ask::AskTarget;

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

/// A generated diagram (not saved yet) and the platform notice, if it
/// strayed from the Manifest's platform.
pub(crate) type Generated = anyhow::Result<(Diagram, Option<String>)>;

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
    // inspector
    /// The inspector's round: a new selection or a change outside it starts
    /// its fields again from the drawing.
    insp_n: u64,
    /// Bumped to put the keyboard into the label field (a double-click).
    label_focus: u64,
    show_doc: bool,
    // ask an agent
    /// The ask field's round (a sent request clears it).
    ask_n: u64,
    ask_target: AskTarget,
    // creator
    /// The kinds picked (several generate one after another).
    kinds: Vec<Kind>,
    /// "Generate" with its progress per kind.
    pub(crate) batch: Option<create::Batch>,
    /// The creator's fields (the script's): the subject and a pasted
    /// source; `fields_n` starts them again (a file opened into the paste box).
    subject: String,
    paste: String,
    fields_n: u64,
    paste_format: Option<Format>,
    paste_note: Option<(String, bool)>,
    busy: Option<SharedString>,
    source_mode: bool,
    /// The source editor's text when it opened, and its round.
    source_text: String,
    source_n: u64,
    icons: Rc<Icons>,
    save_gen: u64,
    /// When the diagrams on disk are read again: on a change among them
    /// (the design domain), not on every save in the project.
    watch: super::skills::Watch,
    /// Moves on with every read of the list: only the latest one is kept.
    loads: u64,
    _subs: Vec<Subscription>,
}

/// The diagrams on disk, and the open one's file: its text, or whether it
/// still exists when it cannot be read.
#[derive(Default)]
struct DiagramsRead {
    list: Vec<(diagrams::Key, Diagram)>,
    file: Option<Result<String, bool>>,
}

fn read_diagrams(store: &cosmo_core::store::Store, open: Option<String>) -> DiagramsRead {
    let file = open.and_then(|k| diagrams::path_of(store, &k).ok()).map(|p| std::fs::read_to_string(&p).map_err(|_| p.exists()));
    DiagramsRead { list: diagrams::list(store), file }
}

pub fn kind_icon(k: Kind) -> &'static str {
    match k {
        Kind::UmlUsecase => "user-round",
        Kind::UmlClass => "braces",
        Kind::UmlSequence => "arrow-right-left",
        Kind::UmlState => "circle-dot",
        Kind::UmlActivity => "workflow",
        Kind::UmlComponent => "component",
        Kind::UmlPackage => "package",
        Kind::UmlDeployment => "server",
        Kind::C4Context => "globe",
        Kind::C4Container => "container",
        Kind::C4Component => "boxes",
        Kind::HighLevel => "cloud",
        Kind::Microservice => "hexagon",
        Kind::Erd => "table-2",
        Kind::Dataflow => "waypoints",
        Kind::UxFlow => "mouse-pointer-click",
        Kind::NnArchitecture => "brain-circuit",
        Kind::HwSchematic => "circuit-board",
        Kind::FpgaBlock => "microchip",
        Kind::Freeform => "pen-tool",
    }
}

pub fn node_icon(t: &str) -> &'static str {
    match t {
        "person" => "user",
        "system" | "participant" => "box",
        "external-system" | "external-entity" => "globe",
        "container" => "container",
        "component" => "component",
        "database" | "datastore" => "database",
        "queue" => "rows-3",
        "class" => "braces",
        "interface" => "circle-dashed",
        "enum" => "list-ordered",
        "package" => "package",
        "actor" => "user-round",
        "entity" => "table-2",
        "screen" | "client" => "monitor",
        "action" => "play",
        "note" => "sticky-note",
        "node" => "server",
        "artifact" => "file-box",
        "api-gateway" => "router",
        "service" | "process" => "cog",
        "broker" => "radio",
        "layer" => "layers",
        "block" => "boxes",
        "part" => "cpu",
        "ip" => "grid-3x3",
        "zone" => "frame",
        "trust-boundary" => "shield-check",
        "state" => "circle-dot",
        "usecase" => "circle",
        "decision" | "choice" | "merge" | "diamond" => "diamond",
        "box" => "square",
        "rounded" => "rectangle-horizontal",
        "ellipse" => "circle",
        "text" => "type",
        _ => "square",
    }
}

impl DiagramsPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let watch = super::skills::Watch::new(cosmo_core::events::Domain::Design, state.read(cx));
        let subs = vec![cx.observe(&state, |this, state, cx| {
            if this.watch.moved(state.read(cx)) {
                this.refresh(cx);
            }
        })];
        canvas::register(&cx.weak_entity(), cx);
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
            insp_n: 0,
            label_focus: 0,
            show_doc: false,
            ask_n: 0,
            ask_target: AskTarget::NewTask,
            kinds: vec![Kind::C4Container],
            batch: None,
            subject: String::new(),
            paste: String::new(),
            fields_n: 0,
            paste_format: None,
            paste_note: None,
            busy: None,
            source_mode: false,
            source_text: String::new(),
            source_n: 0,
            icons: Rc::new(Icons::default()),
            save_gen: 0,
            watch,
            loads: 0,
            _subs: subs,
        };
        let _ = window;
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

    /// Read the list again now (after the page's own save or delete, which
    /// open what they wrote at once); the open diagram is replaced when its
    /// file changed on disk.
    fn reload(&mut self, cx: &mut Context<Self>) {
        self.loads += 1;
        let key = self.selected.clone();
        let read = ws(&self.state, cx).map(|w| read_diagrams(&w.store, key.clone()));
        self.take_read(key, read, cx);
    }

    /// [`Self::reload`] in the background: for changes on disk, which come
    /// while agents write (a large folder of diagrams is not parsed on the
    /// UI thread).
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.loads += 1;
        let n = self.loads;
        let key = self.selected.clone();
        let Some(store) = ws(&self.state, cx).map(|w| w.store.clone()) else {
            self.take_read(key, None, cx);
            return;
        };
        let job = blocking(cx, {
            let key = key.clone();
            move || read_diagrams(&store, key)
        });
        cx.spawn(async move |this, cx| {
            let Some(read) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                if this.loads == n {
                    this.take_read(key, Some(read), cx);
                }
            });
        })
        .detach();
    }

    /// Put a read of the diagrams on the page. `key` is the diagram that was
    /// open when it was read: its file's text counts only if it still is.
    fn take_read(&mut self, key: Option<String>, read: Option<DiagramsRead>, cx: &mut Context<Self>) {
        let (list, file) = read.map(|r| (r.list, r.file)).unwrap_or_default();
        self.list = list;
        if let Some(key) = key.filter(|k| self.selected.as_ref() == Some(k)) {
            match file {
                Some(Ok(text)) if text != self.last_text && self.drag.is_none() => {
                    if let Some((_, d)) = self.list.iter().find(|(k, _)| *k == key).cloned() {
                        self.last_text = text;
                        self.show(d, false);
                        self.insp_n += 1;
                    }
                }
                // The open diagram's file is gone.
                Some(Err(false)) => {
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
        if field.is_none() {
            self.insp_n += 1;
        }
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
        self.insp_n += 1;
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
        self.insp_n += 1;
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
        } else if bw > 0. {
            // An empty drawing keeps the view it has: the first shape drawn
            // must stay where it was put, not bring a zoom with it.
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

    /// Intent, requirements, the Manifest's platform and rules.
    fn context(&self, cx: &App) -> String {
        ws(&self.state, cx).map(|w| pipeline::design_context(&w.store)).unwrap_or_default()
    }

    /// A platform notice from a generated diagram, shown as an error toast.
    pub(crate) fn platform_notice(&self, warning: Option<String>, cx: &mut App) {
        if let Some(w) = warning {
            self.state.update(cx, |s, cx| {
                s.toast(w, true);
                cx.notify();
            });
        }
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
        let _ = cx;
        let subject = self.subject.clone();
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

    /// A blank canvas under `name`, opened at once: the user draws it by hand.
    pub(crate) fn create_canvas(&mut self, name: String, window: &mut Window, cx: &mut Context<Self>) {
        let title = if name.trim().is_empty() { t("dkind.freeform") } else { name.trim().to_string() };
        self.add_diagram(diagrams::empty_canvas(&title), &title, window, cx);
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
    /// UI thread (the diagram is returned, not saved), kept on the
    /// Manifest's platform; the notice says where it strayed.
    pub(crate) fn generate_one(&self, kind: Kind, cx: &mut Context<Self>) -> Option<Task<Option<Generated>>> {
        let w = ws(&self.state, cx)?;
        let (subject, _) = self.subject_name(kind, cx);
        let title = if subject.trim().is_empty() { t(&kind.key()) } else { subject.clone() };
        let settings = self.state.read(cx).config.oneshot_ready();
        let prompt = diagrams::prompt(kind, &subject, &self.context(cx), None);
        Some(blocking(cx, move || {
            let reply = providers::complete(&settings?, "default", &prompt, &w.root)?;
            let mut d = diagrams::parse_reply(&reply, kind)?;
            if d.title.trim().is_empty() {
                d.title = title;
            }
            let platforms = platform::platforms(&w.store);
            let warning = platform::fit_diagram(&mut d, &platforms, None).warning(&platforms).map(|m| format!("{}: {m}", d.title));
            Ok::<_, anyhow::Error>((layout::arrange_all(&d), warning))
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

    pub(crate) fn send_ask(&mut self, request: String, target: AskTarget, cx: &mut Context<Self>) {
        if request.trim().is_empty() {
            self.ask_target = target;
            cx.notify();
            return;
        }
        self.ask_target = target.clone();
        match target {
            AskTarget::Quick => self.revise_quick(request, cx),
            AskTarget::Run(_) | AskTarget::NewTask => {
                let Some(text) = self.ask_prompt(&request, cx) else { return };
                super::ask::hand_off(&self.state, &target, text, cx);
            }
        }
        self.ask_n += 1;
        cx.notify();
    }

    /// One-shot revise with the default agent (no session).
    fn revise_quick(&mut self, request: String, cx: &mut Context<Self>) {
        let (Some(w), Some(doc)) = (ws(&self.state, cx), self.doc.clone()) else { return };
        let settings = match self.state.read(cx).config.oneshot_ready() {
            Ok(s) => s,
            Err(e) => {
                self.state.update(cx, |s, cx| {
                    s.toast(format!("{e}"), true);
                    cx.notify();
                });
                return;
            }
        };
        self.busy = Some(tf("flow.thinking", &[("agent", settings.kind.label())]).into());
        cx.notify();
        let kind = doc.kind();
        let focus = if self.sel.is_empty() { String::new() } else { format!(" (only the elements {})", self.sel.nodes.join(", ")) };
        let prompt = diagrams::prompt(kind, &format!("{request}{focus}"), &self.context(cx), Some(&doc));
        let job = blocking(cx, move || {
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let mut d = diagrams::parse_reply(&reply, kind)?;
            let platforms = platform::platforms(&w.store);
            let warning = platform::fit_diagram(&mut d, &platforms, None).warning(&platforms);
            Ok::<_, anyhow::Error>((layout::place_missing(&d), warning))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                if let Some((d, warning)) = report(&this.state, res, Some(t("diagrams.revised")), cx) {
                    this.commit(d, None, cx);
                    this.platform_notice(warning, cx);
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
        cx.notify();
    }

    pub(crate) fn add_node(&mut self, node_type: &'static str, window: &mut Window, cx: &mut Context<Self>) {
        self.add_node_at(node_type, None, window, cx);
    }

    /// A new node centred on `at` (diagram units), else on the view's centre.
    pub(crate) fn add_node_at(&mut self, node_type: &'static str, at: Option<(f32, f32)>, window: &mut Window, cx: &mut Context<Self>) {
        let b = self.bounds.get();
        let (zoom, pan) = (self.zoom, self.pan);
        let Some(mut doc) = self.doc.clone() else { return };
        // A shape placed by hand stays where it was put: the view is the
        // user's now (the inspector opening beside the canvas must not fit
        // the drawing again, a single shape at 150%).
        self.user_view = true;
        self.fit_pending = false;
        let taken = doc.taken_ids();
        let id = diagrams::unique_id(node_type, &taken);
        let mut n = Node { id: id.clone(), node_type: node_type.into(), label: tf("diagrams.new_node", &[("type", &t(&format!("dnode.{node_type}")).to_lowercase())]), ..Default::default() };
        diagrams::size::seed_data(&mut n);
        // A new screen or client is on the Manifest's platform (the file's own when it names one).
        if let Some(w) = ws(&self.state, cx) {
            let mut one = Diagram { nodes: vec![n], ..Default::default() };
            platform::fill_missing(&mut one, &platform::platforms(&w.store), self.selected.as_deref().and_then(platform::from_key));
            n = one.nodes.remove(0);
        }
        if node_type == "process" {
            n.data.number = Some((doc.nodes.iter().filter(|x| x.node_type == "process").count() + 1).to_string());
        }
        if node_type == "datastore" {
            n.data.number = Some(format!("D{}", doc.nodes.iter().filter(|x| x.node_type == "datastore").count() + 1));
        }
        if doc.kind() == Kind::Freeform {
            // a hand-drawn canvas: a shape says what it is by its outline
            n.label = t(&format!("dnode.{node_type}"));
        }
        let s = diagrams::size::node_size(&n);
        let (mx, my) = at.unwrap_or(((f32::from(b.size.width) / 2. - pan.x) / zoom, (f32::from(b.size.height) / 2. - pan.y) / zoom));
        let (cxv, cyv) = (mx - s.w / 2., my - s.h / 2.);
        n.position = Some(diagrams::Pos { x: snap(cxv, 8.), y: snap(cyv, 8.) });
        if matches!(node_type, "zone" | "trust-boundary") {
            n.data.size = Some(diagrams::Size { w: 420., h: 260. });
        }
        doc.nodes.push(n);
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
        self.reload(cx);
        match self.list.first().map(|d| d.0.clone()) {
            Some(n) => self.open(n, window, cx),
            None => self.creating = true,
        }
    }

    fn save_source(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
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

    pub(crate) fn key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.creating || self.source_mode || self.doc.is_none() {
            return;
        }
        // Keys typed into a field over the canvas (the ask bar) stay there.
        if !self.focus.is_focused(window) {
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

    /// Import an icon pack (a vendor ZIP, or a folder) into the shared store.
    fn import_icons(&mut self, folder: bool, cx: &mut Context<Self>) {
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

    /// Start a new diagram (the creator shows in place of the canvas).
    pub(crate) fn start_new(&mut self, cx: &mut Context<Self>) {
        // A finished batch makes way for the creator.
        if self.batch.as_ref().is_some_and(|b| !b.running) {
            self.batch = None;
        }
        self.creating = true;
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

#[derive(serde::Serialize)]
struct HeaderSnap {
    title: Option<String>,
    kind_tag: String,
    problems: Vec<String>,
    export_scope: String,
    mermaid_label: String,
    can_undo: bool,
    can_redo: bool,
    show_doc: bool,
    source_mode: bool,
}

#[derive(serde::Serialize)]
struct AddType {
    r#type: &'static str,
    icon: &'static str,
    label: String,
}

#[derive(serde::Serialize)]
struct Banner {
    kind: &'static str,
    label: String,
}

#[derive(serde::Serialize)]
struct EditorSnap {
    tool: &'static str,
    seq: bool,
    /// A blank canvas: its shapes are a palette over the canvas.
    free: bool,
    empty: bool,
    zoom: String,
    add_types: Vec<AddType>,
    can_undo: bool,
    banner: Option<Banner>,
    ask: super::ask::AskSnap,
    inspector: Option<inspector::InspectorSnap>,
}

#[derive(serde::Serialize)]
struct SourceSnap {
    n: u64,
    text: String,
}

#[derive(serde::Serialize)]
struct Props {
    mode: &'static str,
    header: HeaderSnap,
    busy: Option<String>,
    batch: Option<create::BatchSnap>,
    creator: Option<create::CreatorSnap>,
    editor: Option<EditorSnap>,
    source: Option<SourceSnap>,
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

#[derive(Deserialize)]
struct Ask {
    text: String,
    target: String,
}

#[derive(Deserialize)]
struct ToolArg {
    tool: String,
}

#[derive(Deserialize)]
struct ZoomArg {
    by: String,
}

#[derive(Deserialize)]
struct TypeArg {
    r#type: String,
}

#[derive(Deserialize)]
struct FormatArg {
    format: String,
}

#[derive(Deserialize)]
struct Subject {
    subject: String,
}

#[derive(Deserialize)]
struct KeyArg {
    key: String,
}

impl DiagramsPage {
    fn header_snap(&self) -> HeaderSnap {
        let doc = self.doc.as_ref().filter(|_| !self.creating);
        HeaderSnap {
            title: doc.map(|d| DiagramsPage::title_of(self.selected.as_deref().unwrap_or_default(), d)),
            kind_tag: doc.map(|d| d.kind().tag().to_string()).unwrap_or_default(),
            problems: doc.map(|d| d.problems()).unwrap_or_default(),
            export_scope: if self.sel.nodes.is_empty() { t("diagrams.export_all") } else { t("diagrams.export_selection") },
            mermaid_label: if doc.is_some_and(|d| cosmo_core::diagrams::mermaid::native(d.kind())) { t("diagrams.mermaid_file") } else { t("diagrams.mermaid_flowchart") },
            can_undo: !self.undo.is_empty(),
            can_redo: !self.redo.is_empty(),
            show_doc: self.show_doc,
            source_mode: self.source_mode,
        }
    }

    fn editor_snap(&self, cx: &App) -> EditorSnap {
        let kind = self.doc.as_ref().map(|d| d.kind()).unwrap_or(Kind::HighLevel);
        let banner = if let Some(b) = &self.busy {
            Some(Banner { kind: "busy", label: b.to_string() })
        } else if let Some((mode, _)) = &self.auto {
            Some(Banner { kind: "auto", label: if *mode == ArrangeMode::Full { t("diagrams.auto_full") } else { t("diagrams.auto_frames") } })
        } else if self.tool == Tool::Connect {
            Some(Banner { kind: "connect", label: String::new() })
        } else {
            None
        };
        EditorSnap {
            tool: match self.tool {
                Tool::Select => "select",
                Tool::Hand => "hand",
                Tool::Connect => "connect",
            },
            seq: kind == Kind::UmlSequence,
            free: kind == Kind::Freeform,
            empty: self.doc.as_ref().is_some_and(|d| d.nodes.is_empty()),
            zoom: format!("{:.0}%", self.zoom * 100.),
            add_types: kind.rules().0.iter().map(|&nt| AddType { r#type: nt, icon: node_icon(nt), label: t(&format!("dnode.{nt}")) }).collect(),
            can_undo: !self.undo.is_empty(),
            banner,
            ask: super::ask::snap(&self.state, &self.ask_target, self.ask_n, if self.sel.is_empty() { t("diagrams.ask_placeholder") } else { t("diagrams.ask_selection") }, None, cx),
            inspector: self.inspector_snap(&crate::theme::pal(cx)),
        }
    }

    fn props(&self, cx: &App) -> Props {
        let base = Props { mode: "editor", header: self.header_snap(), busy: None, batch: None, creator: None, editor: None, source: None };
        if self.creating || self.doc.is_none() {
            return match self.busy.clone() {
                Some(b) => Props { mode: "busy", busy: Some(b.to_string()), ..base },
                None if self.batch.is_some() => Props { mode: "batch", batch: self.batch_snap(), ..base },
                None => Props { mode: "creator", creator: Some(self.creator_snap()), ..base },
            };
        }
        if self.source_mode {
            return Props { mode: "source", source: Some(SourceSnap { n: self.source_n, text: self.source_text.clone() }), ..base };
        }
        Props { editor: Some(self.editor_snap(cx)), ..base }
    }

    fn open_source(&mut self, cx: &mut Context<Self>) {
        self.source_mode = !self.source_mode;
        if self.source_mode {
            self.source_text = self.doc.as_ref().and_then(|d| serde_json::to_string_pretty(d).ok()).unwrap_or_default();
            self.source_n += 1;
        }
        cx.notify();
    }
}

/// The diagram list lives in the Project navigation; this view is one
/// header plus the canvas (or the creator).
impl Render for DiagramsPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        jsui::surface("diagrams", "diagrams-page")
            .props(self.props(cx))
            // header
            .on("export", on(&me, |this, p: FormatArg, _, cx| {
                let f = match p.format.as_str() {
                    "png" => export::Format::Png,
                    "svg" => export::Format::Svg,
                    _ => export::Format::Mermaid,
                };
                this.export(f, cx);
            }))
            .on("copy_mermaid", on(&me, |this, _: Value, _, cx| this.copy_mermaid(cx)))
            .on("undo", on(&me, |this, _: Value, _, cx| this.undo(cx)))
            .on("redo", on(&me, |this, _: Value, _, cx| this.redo(cx)))
            .on("arrange", on(&me, |this, _: Value, _, cx| this.arrange(cx)))
            .on("props", on(&me, |this, _: Value, window, cx| {
                this.show_doc = !this.show_doc;
                this.sel = Sel::default();
                this.sync_inspector(window, cx);
                cx.notify();
            }))
            .on("source", on(&me, |this, _: Value, _, cx| this.open_source(cx)))
            .on("icons", on(&me, |this, _: Value, _, cx| this.import_icons(false, cx)))
            .on("icons_dir", on(&me, |this, _: Value, _, cx| this.import_icons(true, cx)))
            .on("delete_diagram", on(&me, |this, _: Value, window, cx| this.delete_diagram(window, cx)))
            // canvas chrome
            .on("tool", on(&me, |this, p: ToolArg, _, cx| {
                this.tool = match p.tool.as_str() {
                    "hand" => Tool::Hand,
                    "connect" => Tool::Connect,
                    _ => Tool::Select,
                };
                cx.notify();
            }))
            .on("add_node", on(&me, |this, p: TypeArg, window, cx| {
                let kind = this.doc.as_ref().map(|d| d.kind()).unwrap_or(Kind::HighLevel);
                if let Some(&nt) = kind.rules().0.iter().chain(["note"].iter()).find(|t| **t == p.r#type) {
                    this.add_node(nt, window, cx);
                }
            }))
            .on("add_message", on(&me, |this, _: Value, window, cx| this.add_message(window, cx)))
            .on("zoom", on(&me, |this, p: ZoomArg, _, cx| match p.by.as_str() {
                "in" => this.zoom_at(1.2, None, cx),
                "out" => this.zoom_at(1. / 1.2, None, cx),
                "fit" => this.fit(cx),
                _ => {
                    let z = 1. / this.zoom;
                    this.zoom_at(z, None, cx);
                }
            }))
            .on("keep_arranged", on(&me, |this, _: Value, _, cx| this.keep_arranged(cx)))
            .on("original", on(&me, |this, _: Value, _, cx| {
                if let Some((_, original)) = this.auto.take() {
                    this.doc = Some(original);
                    this.rebuild();
                    this.fit_pending = true;
                }
                cx.notify();
            }))
            .on("ask", on(&me, |this, p: Ask, _, cx| this.send_ask(p.text, AskTarget::from_key(&p.target), cx)))
            // inspector
            .on("field", on(&me, |this, p: inspector::FieldArg, _, cx| this.apply_field(&p.key, &p.text, cx)))
            .on("choice", on(&me, |this, p: inspector::ChoiceArg, window, cx| this.set_choice(&p.key, p.value, window, cx)))
            .on("button", on(&me, |this, p: KeyArg, window, cx| match p.key.as_str() {
                "seq-left" | "seq-up" => this.move_seq(-1, window, cx),
                "seq-right" | "seq-down" => this.move_seq(1, window, cx),
                _ => this.reverse_edge(cx),
            }))
            .on("align", on(&me, |this, p: Value, _, cx| {
                let how = p.get("how").and_then(|h| h.as_u64()).unwrap_or(0) as u8;
                this.align(how, cx);
            }))
            .on("delete_selected", on(&me, |this, _: Value, window, cx| this.delete_selected(window, cx)))
            .on("close_inspector", on(&me, |this, _: Value, window, cx| {
                this.show_doc = false;
                this.select(Sel::default(), window, cx);
            }))
            // source
            .on("source_cancel", on(&me, |this, _: Value, _, cx| {
                this.source_mode = false;
                cx.notify();
            }))
            .on("source_apply", on(&me, |this, p: Text, window, cx| this.save_source(p.text, window, cx)))
            // creator
            .on("toggle_kind", on(&me, |this, p: Value, _, cx| {
                if let Some(k) = p.get("id").and_then(|v| v.as_str()).and_then(|id| Kind::ALL.into_iter().find(|k| k.id() == id)) {
                    this.toggle_kind(k, cx);
                }
            }))
            .on("subject", on(&me, |this, p: Text, _, _| this.subject = p.text))
            .on("canvas", on(&me, |this, p: Text, window, cx| this.create_canvas(p.text, window, cx)))
            .on("blank", on(&me, |this, p: Subject, window, cx| {
                this.subject = p.subject;
                this.create_blank(window, cx);
            }))
            .on("ask_new", on(&me, |this, p: Subject, _, cx| {
                this.subject = p.subject;
                this.ask_new(cx);
            }))
            .on("generate", on(&me, |this, p: Subject, window, cx| {
                this.subject = p.subject;
                this.create_ai(window, cx);
            }))
            .on("format", on(&me, |this, p: Value, _, cx| {
                let i = p.get("i").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                if let Some(&f) = Format::ALL.get(i) {
                    this.paste_format = Some(f);
                }
                cx.notify();
            }))
            .on("open_file", on(&me, |this, _: Value, window, cx| this.open_source_file(window, cx)))
            .on("paste", on(&me, |this, p: Text, _, cx| {
                this.paste_format = diagrams::import::detect(&p.text);
                this.paste = p.text;
                this.paste_note = None;
                cx.notify();
            }))
            .on("import", on(&me, |this, p: Text, window, cx| {
                this.paste = p.text;
                this.run_import(window, cx);
            }))
            .on("batch_cancel", on(&me, |this, _: Value, _, cx| {
                if let Some(b) = this.batch.as_mut() {
                    b.cancel = true;
                }
                cx.notify();
            }))
            .on("batch_close", on(&me, |this, _: Value, window, cx| this.close_batch(window, cx)))
            .on("open", on(&me, |this, p: KeyArg, window, cx| {
                this.batch = None;
                this.open(p.key, window, cx);
            }))
    }
}

