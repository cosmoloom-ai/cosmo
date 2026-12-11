//! The notebook editor of the Code place (IpynbViewer, cell editor,
//! cell toolbar, outputs and kernel toolbar): Markdown cells drawn, code
//! cells coloured, saved outputs (text, errors, images, SVG, HTML as text);
//! a cell is edited in place (click a code cell, double-click a Markdown
//! one); add, delete, move and retype cells; Run (Shift+Enter runs and moves
//! on, Ctrl+Enter runs in place), Run All, Interrupt, Restart, Clear
//! outputs through the user's own Python and Jupyter (`editor::kernel`),
//! after a trust prompt. Every change is written back as nbformat by the
//! Code place's autosave (`NotebookEvent::Changed`).

use gpui_kit::component::scroll::ScrollableElement as _;
use super::kernel::{self, Frame, Kernel, Python};
use super::notebook::{self, CellKind, Notebook, Shown};
use crate::agents::highlight::{self, Kind};
use crate::theme::{Pal, pal};
use crate::ui::*;
use base64::Engine as _;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Editor, EditorState, InputEvent, RopeExt as _};
use gpui_kit::component::text::{TextView, TextViewState};
use gpui_kit::*;
use std::collections::{HashMap, HashSet, VecDeque};
use std::hash::{Hash, Hasher};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// A decoded output image and its pixel size.
type Picture = (Arc<Image>, Option<(u32, u32)>);

/// The key context around the cell being edited.
pub const CELL_CONTEXT: &str = "NotebookCell";

actions!(
    cosmo_notebook,
    [
        // Jupyter's Ctrl+Enter: run the cell, stay on it.
        RunCell,
        // Jupyter's Shift+Enter: run the cell, go to the next.
        RunCellAdvance,
        // Escape: stop editing the cell.
        StopEditingCell,
    ]
);

pub fn bind_keys(cx: &mut App) {
    let c = Some("NotebookCell > Input");
    cx.bind_keys([
        KeyBinding::new("shift-enter", RunCellAdvance, c),
        KeyBinding::new(if cfg!(target_os = "macos") { "cmd-enter" } else { "ctrl-enter" }, RunCell, c),
        KeyBinding::new("escape", StopEditingCell, c),
    ]);
}

pub enum NotebookEvent {
    /// The notebook's new text (to save).
    Changed(String),
}

impl EventEmitter<NotebookEvent> for NotebookView {}

/// Notebooks the user agreed to run this session (trust prompt).
static TRUSTED: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

fn trusted(path: &PathBuf) -> bool {
    TRUSTED.lock().ok().and_then(|t| t.as_ref().map(|s| s.contains(path))).unwrap_or(false)
}

fn trust(path: PathBuf) {
    if let Ok(mut t) = TRUSTED.lock() {
        t.get_or_insert_with(HashSet::new).insert(path);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum KernelState {
    Off,
    Starting,
    Ready,
}

pub struct NotebookView {
    root: PathBuf,
    /// The notebook's absolute path.
    path: PathBuf,
    nb: Option<Notebook>,
    error: Option<String>,
    selected: Option<u64>,
    editing: Option<u64>,
    editor: Entity<EditorState>,
    /// Text for the cell editor at the next frame (it needs the window).
    apply: Option<String>,
    focus_editor: bool,
    /// Drawn Markdown by the hash of its text.
    md: HashMap<u64, Entity<TextViewState>>,
    images: HashMap<u64, Option<Picture>>,
    edit_gen: u64,
    // Running.
    pythons: Vec<Python>,
    python: usize,
    py_menu: bool,
    kernel: Option<Kernel>,
    kstate: KernelState,
    queue: VecDeque<u64>,
    running: Option<u64>,
    clear_next: bool,
    ask_trust: Option<Vec<u64>>,
    missing: bool,
    installing: bool,
    notice: Option<String>,
    _subs: Vec<Subscription>,
}

impl NotebookView {
    pub fn new(root: PathBuf, rel: &str, text: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let colors = super::highlighter::Colors::of(&pal(cx));
        let editor = cx.new(|cx| EditorState::new(window, cx).folding(false).soft_wrap(true).line_number(false));
        editor.update(cx, |e, cx| {
            e.set_highlighter_factory(super::highlighter::factory(colors), cx);
            e.set_highlighter("py", cx);
        });
        let subs = vec![cx.subscribe(&editor, |this, e, ev: &InputEvent, cx| {
            if let InputEvent::Change = ev
                && let Some(uid) = this.editing
                && this.apply.is_none()
            {
                let text = e.read(cx).value().to_string();
                if this.nb.as_mut().is_some_and(|nb| nb.set_source(uid, &text)) {
                    this.changed(cx);
                }
            }
        })];
        let path = root.join(rel);
        let mut this = Self {
            pythons: kernel::interpreters(&path, &root),
            root,
            path,
            nb: None,
            error: None,
            selected: None,
            editing: None,
            editor,
            apply: None,
            focus_editor: false,
            md: HashMap::new(),
            images: HashMap::new(),
            edit_gen: 0,
            python: 0,
            py_menu: false,
            kernel: None,
            kstate: KernelState::Off,
            queue: VecDeque::new(),
            running: None,
            clear_next: false,
            ask_trust: None,
            missing: false,
            installing: false,
            notice: None,
            _subs: subs,
        };
        this.load(text, cx);
        this
    }

    /// The notebook's text, read anew (opened, or changed on disk).
    pub fn load(&mut self, text: &str, cx: &mut Context<Self>) {
        match Notebook::parse(text) {
            Ok(nb) => {
                let lang = lang_ext(&nb.language());
                self.editor.update(cx, |e, cx| e.set_highlighter(lang, cx));
                // Keep the cell being edited when it is still there (same place).
                let keep = self.editing.and_then(|u| self.nb.as_ref()?.index_of(u));
                let selected = self.selected.and_then(|u| self.nb.as_ref()?.index_of(u));
                self.editing = keep.and_then(|i| nb.cells.get(i).map(|c| c.uid));
                self.selected = selected.and_then(|i| nb.cells.get(i).map(|c| c.uid));
                if let Some(c) = self.editing.and_then(|u| nb.cells.iter().find(|c| c.uid == u)) {
                    self.apply = Some(c.source.clone());
                }
                self.queue.clear();
                self.running = None;
                self.nb = Some(nb);
                self.error = None;
            }
            Err(e) => {
                self.nb = None;
                self.error = Some(e);
            }
        }
        cx.notify();
    }

    /// Tell the Code place soon (typing is batched).
    fn changed(&mut self, cx: &mut Context<Self>) {
        self.edit_gen += 1;
        let g = self.edit_gen;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(250)).await;
            let _ = this.update(cx, |this, cx| {
                if this.edit_gen == g {
                    this.emit_now(cx);
                }
            });
        })
        .detach();
        cx.notify();
    }

    fn emit_now(&mut self, cx: &mut Context<Self>) {
        if let Some(nb) = &self.nb {
            cx.emit(NotebookEvent::Changed(nb.serialize()));
        }
    }

    // ---- editing --------------------------------------------------------------------------

    fn edit(&mut self, uid: u64, cx: &mut Context<Self>) {
        self.selected = Some(uid);
        if self.editing == Some(uid) {
            return;
        }
        let Some(src) = self.nb.as_ref().and_then(|nb| nb.cells.iter().find(|c| c.uid == uid)).map(|c| c.source.clone()) else { return };
        self.editing = Some(uid);
        self.apply = Some(src);
        self.focus_editor = true;
        cx.notify();
    }

    fn stop_editing(&mut self, _: &StopEditingCell, _: &mut Window, cx: &mut Context<Self>) {
        self.editing = None;
        cx.notify();
    }

    fn mutate(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut Notebook) -> bool) {
        if let Some(nb) = self.nb.as_mut()
            && f(nb)
        {
            self.changed(cx);
        }
    }

    fn add_cell(&mut self, kind: CellKind, cx: &mut Context<Self>) {
        let Some(nb) = self.nb.as_mut() else { return };
        let at = self.selected.and_then(|u| nb.index_of(u)).map_or(nb.cells.len(), |i| i + 1);
        let uid = nb.insert(at, kind);
        self.changed(cx);
        self.edit(uid, cx);
    }

    fn delete_cell(&mut self, uid: u64, cx: &mut Context<Self>) {
        if self.editing == Some(uid) {
            self.editing = None;
        }
        self.queue.retain(|u| *u != uid);
        let next = self.nb.as_ref().and_then(|nb| {
            let i = nb.index_of(uid)?;
            nb.cells.get(i + 1).or_else(|| i.checked_sub(1).and_then(|j| nb.cells.get(j))).map(|c| c.uid)
        });
        self.mutate(cx, |nb| nb.delete(uid));
        self.selected = next;
    }

    // ---- running --------------------------------------------------------------------------

    fn run_action(&mut self, _: &RunCell, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(u) = self.editing.or(self.selected) {
            self.run(vec![u], false, cx);
        }
    }

    fn run_advance_action(&mut self, _: &RunCellAdvance, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(u) = self.editing.or(self.selected) {
            self.run(vec![u], true, cx);
        }
    }

    /// Run cells (Markdown cells are just drawn); `advance`: go on to the
    /// next cell, a new code cell after the last (as Jupyter does).
    fn run(&mut self, uids: Vec<u64>, advance: bool, cx: &mut Context<Self>) {
        let Some(nb) = self.nb.as_mut() else { return };
        let code: Vec<u64> = uids.iter().copied().filter(|u| nb.cells.iter().any(|c| c.uid == *u && c.kind == CellKind::Code && !c.source.trim().is_empty())).collect();
        if advance && let Some(last) = uids.last() {
            let i = nb.index_of(*last).unwrap_or(0);
            let next = match nb.cells.get(i + 1) {
                Some(c) => c.uid,
                None => {
                    let u = nb.insert(i + 1, CellKind::Code);
                    self.changed(cx);
                    u
                }
            };
            self.editing = None;
            self.edit(next, cx);
        } else if uids.len() == 1 && self.nb.as_ref().is_some_and(|nb| nb.cells.iter().any(|c| c.uid == uids[0] && c.kind != CellKind::Code)) {
            self.editing = None;
        }
        if code.is_empty() {
            cx.notify();
            return;
        }
        if !trusted(&self.path) {
            self.ask_trust = Some(code);
            cx.notify();
            return;
        }
        self.enqueue(code, cx);
    }

    fn enqueue(&mut self, code: Vec<u64>, cx: &mut Context<Self>) {
        for u in code {
            if !self.queue.contains(&u) && self.running != Some(u) {
                self.queue.push_back(u);
            }
        }
        if self.kernel.is_none() {
            self.start_kernel(cx);
        }
        self.send_next(cx);
        cx.notify();
    }

    fn start_kernel(&mut self, cx: &mut Context<Self>) {
        self.missing = false;
        self.notice = None;
        let Some(py) = self.pythons.get(self.python).cloned() else {
            self.notice = Some(t("nb.no_python"));
            self.queue.clear();
            return;
        };
        let cwd = self.path.parent().map(PathBuf::from).unwrap_or_else(|| self.root.clone());
        match Kernel::start(&py, &cwd) {
            Ok(k) => {
                self.kernel = Some(k);
                self.kstate = KernelState::Starting;
                self.poll_loop(cx);
            }
            Err(e) => {
                self.notice = Some(tf("nb.start_failed", &[("error", &e.to_string())]));
                self.queue.clear();
            }
        }
    }

    fn poll_loop(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(40)).await;
                let alive = this.update(cx, |this, cx| this.poll(cx)).unwrap_or(false);
                if !alive {
                    break;
                }
            }
        })
        .detach();
    }

    /// Take the kernel's frames; `false` once there is no kernel.
    fn poll(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(k) = &self.kernel else { return false };
        let Some(frames) = k.poll() else {
            self.kernel_gone(String::new(), cx);
            return false;
        };
        if frames.is_empty() {
            return true;
        }
        let mut dirty = false;
        for f in frames {
            match f {
                Frame::Ready => self.kstate = KernelState::Ready,
                Frame::Missing => {
                    self.missing = true;
                    self.kernel = None;
                    self.kstate = KernelState::Off;
                    self.queue.clear();
                    self.running = None;
                }
                Frame::Output { msg_type, content } => {
                    let (Some(uid), Some(nb)) = (self.running, self.nb.as_mut()) else { continue };
                    let Some(cell) = nb.cell_mut(uid) else { continue };
                    match msg_type.as_str() {
                        "clear_output" => {
                            if content.get("wait").and_then(|w| w.as_bool()) == Some(true) {
                                self.clear_next = true;
                            } else {
                                cell.outputs.clear();
                            }
                        }
                        "update_display_data" => {}
                        _ => {
                            if std::mem::take(&mut self.clear_next) {
                                cell.outputs.clear();
                            }
                            notebook::add_output(&mut cell.outputs, &msg_type, &content);
                        }
                    }
                    dirty = true;
                }
                Frame::Done { status, execution_count } => {
                    if let (Some(uid), Some(nb)) = (self.running.take(), self.nb.as_mut())
                        && let Some(cell) = nb.cell_mut(uid)
                    {
                        cell.execution_count = execution_count;
                        dirty = true;
                    }
                    self.clear_next = false;
                    // Jupyter stops a run of cells at the first error.
                    if status != "ok" {
                        self.queue.clear();
                    }
                }
                Frame::Exit(detail) => {
                    self.kernel_gone(detail, cx);
                    return false;
                }
            }
        }
        self.send_next(cx);
        if dirty {
            self.changed(cx);
        }
        cx.notify();
        self.kernel.is_some()
    }

    fn kernel_gone(&mut self, detail: String, cx: &mut Context<Self>) {
        let was_running = self.running.is_some() || self.kstate == KernelState::Starting;
        self.kernel = None;
        self.kstate = KernelState::Off;
        self.queue.clear();
        self.running = None;
        if was_running && !self.missing {
            let detail = if detail.is_empty() { t("nb.kernel_died_plain") } else { detail.lines().rev().take(6).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n") };
            self.notice = Some(tf("nb.kernel_died", &[("detail", &detail)]));
        }
        cx.notify();
    }

    fn send_next(&mut self, cx: &mut Context<Self>) {
        if self.kstate != KernelState::Ready || self.running.is_some() {
            return;
        }
        let Some(uid) = self.queue.pop_front() else { return };
        let Some(nb) = self.nb.as_mut() else { return };
        let Some(cell) = nb.cell_mut(uid) else { return };
        cell.outputs.clear();
        cell.execution_count = None;
        let code = cell.source.clone();
        self.running = Some(uid);
        if let Some(k) = self.kernel.as_mut() {
            k.execute(&code);
        }
        self.changed(cx);
    }

    fn interrupt(&mut self, cx: &mut Context<Self>) {
        self.queue.clear();
        if let Some(k) = self.kernel.as_mut() {
            k.interrupt();
        }
        cx.notify();
    }

    fn restart(&mut self, cx: &mut Context<Self>) {
        self.queue.clear();
        self.running = None;
        self.kernel = None;
        self.kstate = KernelState::Off;
        if trusted(&self.path) {
            self.start_kernel(cx);
        }
        cx.notify();
    }

    fn install(&mut self, cx: &mut Context<Self>) {
        let Some(py) = self.pythons.get(self.python).cloned() else { return };
        self.installing = true;
        let job = blocking(cx, move || kernel::install_ipykernel(&py));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.installing = false;
                match res {
                    Some(Ok(())) => {
                        this.missing = false;
                        this.notice = Some(t("nb.installed"));
                    }
                    Some(Err(e)) => this.notice = Some(tf("nb.install_failed", &[("error", &e)])),
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    // ---- views ------------------------------------------------------------------------------

    fn markdown(&mut self, text: &str, cx: &mut Context<Self>) -> Entity<TextViewState> {
        let key = hash(text);
        if let Some(e) = self.md.get(&key) {
            return e.clone();
        }
        let e = cx.new(|cx| TextViewState::markdown(text, cx));
        self.md.insert(key, e.clone());
        e
    }

    fn image(&mut self, b64: &str, format: &str) -> Option<Picture> {
        let key = hash(b64);
        self.images
            .entry(key)
            .or_insert_with(|| {
                let clean: String = b64.chars().filter(|c| !c.is_whitespace()).collect();
                let bytes = if format == "svg" { b64.as_bytes().to_vec() } else { base64::engine::general_purpose::STANDARD.decode(clean).ok()? };
                let fmt = match format {
                    "jpeg" => ImageFormat::Jpeg,
                    "gif" => ImageFormat::Gif,
                    "svg" => ImageFormat::Svg,
                    _ => ImageFormat::Png,
                };
                let size = super::viewers::image_size(&bytes);
                Some((Arc::new(Image::from_bytes(fmt, bytes)), size))
            })
            .clone()
    }

    fn toolbar(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let busy = self.running.is_some() || !self.queue.is_empty();
        let py_label = self.pythons.get(self.python).map(|p| p.label.clone()).unwrap_or_else(|| t("nb.no_python_short"));
        let (dot, status) = match self.kstate {
            KernelState::Off => (p.fg4, t("nb.kernel_off")),
            KernelState::Starting => (p.st_wait, t("nb.kernel_starting")),
            KernelState::Ready if busy => (p.st_wait, t("nb.kernel_busy")),
            KernelState::Ready => (p.st_done, t("nb.kernel_idle")),
        };
        let mut py_items = vec![];
        for (i, py) in self.pythons.iter().enumerate() {
            py_items.push(
                menu_row(("nb-py", i), None, py.label.clone(), None, i == self.python, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.py_menu = false;
                        if this.python != i {
                            this.python = i;
                            this.kernel = None;
                            this.kstate = KernelState::Off;
                            this.queue.clear();
                            this.running = None;
                        }
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        row()
            .h(px(36.))
            .flex_none()
            .px(px(12.))
            .gap(px(4.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(btn_icon("nb-run-all", IconName::Play, t("nb.run_all"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                let all = this.nb.as_ref().map(|nb| nb.cells.iter().map(|c| c.uid).collect()).unwrap_or_default();
                this.run(all, false, cx);
            })))
            .child(icon_button_sized("nb-interrupt", IconName::Square, t("nb.interrupt"), 28., 13., cx).on_click(cx.listener(|this, _, _, cx| this.interrupt(cx))))
            .child(icon_button_sized("nb-restart", IconName::RefreshCw, t("nb.restart"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.restart(cx))))
            .child(btn("nb-clear", t("nb.clear_outputs"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.mutate(cx, |nb| nb.clear_outputs(None)))))
            .child(div().w(px(1.)).h(px(16.)).mx(px(4.)).bg(p.sheet_line))
            .child(btn_icon("nb-add-code", IconName::Plus, t("nb.code"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.add_cell(CellKind::Code, cx))))
            .child(btn_icon("nb-add-md", IconName::Plus, t("nb.markdown"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.add_cell(CellKind::Markdown, cx))))
            .child(div().flex_1())
            .child(row().gap(px(6.)).text_size(px(12.)).text_color(p.fg3).child(dot_el(dot)).child(status))
            .child(
                col().child(dropdown("nb-python", py_label, None, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.pythons = kernel::interpreters(&this.path, &this.root);
                    this.py_menu = !this.py_menu;
                    cx.notify();
                })))
                .when(self.py_menu && !py_items.is_empty(), |d| {
                    d.child(menu_w(
                        py_items,
                        240.,
                        cx.listener(|this, _, _, cx| {
                            this.py_menu = false;
                            cx.notify();
                        }),
                        cx,
                    ))
                }),
            )
            .into_any_element()
    }

    fn banners(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let p = pal(cx);
        let bar = |id: &'static str| row().id(id).flex_none().px(px(16.)).py(px(8.)).gap(px(10.)).bg(p.bg_sunk).border_b_1().border_color(p.sheet_line).text_size(px(12.)).text_color(p.fg2);
        let mut out = vec![];
        if self.ask_trust.is_some() {
            let py = self.pythons.get(self.python).map(|p| p.label.clone()).unwrap_or_default();
            out.push(
                bar("nb-trust")
                    .child(ico(IconName::ShieldCheck, 14., p.st_wait))
                    .child(div().flex_1().child(tf("nb.trust", &[("python", &py)])))
                    .child(btn("nb-trust-no", t("nb.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.ask_trust = None;
                        cx.notify();
                    })))
                    .child(btn("nb-trust-yes", t("nb.trust_run"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                        trust(this.path.clone());
                        if let Some(code) = this.ask_trust.take() {
                            this.enqueue(code, cx);
                        }
                    })))
                    .into_any_element(),
            );
        }
        if self.missing {
            let py = self.pythons.get(self.python).map(|p| p.label.clone()).unwrap_or_default();
            out.push(
                bar("nb-missing")
                    .child(ico(IconName::Info, 14., p.t_blue))
                    .child(div().flex_1().child(tf("nb.missing", &[("python", &py)])))
                    .child(if self.installing { busy(t("nb.installing"), cx).into_any_element() } else { btn("nb-install", t("nb.install"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.install(cx))).into_any_element() })
                    .into_any_element(),
            );
        }
        if let Some(n) = &self.notice {
            out.push(
                bar("nb-notice")
                    .child(div().flex_1().whitespace_normal().child(n.clone()))
                    .child(icon_button_sized("nb-notice-x", IconName::Close, t("nb.dismiss"), 22., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                        this.notice = None;
                        cx.notify();
                    })))
                    .into_any_element(),
            );
        }
        out
    }

    fn cell_view(&mut self, i: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(cell) = self.nb.as_ref().and_then(|nb| nb.cells.get(i)).cloned() else { return div().into_any_element() };
        let n_cells = self.nb.as_ref().map_or(0, |nb| nb.cells.len());
        let uid = cell.uid;
        let selected = self.selected == Some(uid);
        let editing = self.editing == Some(uid);
        let running = self.running == Some(uid);
        let queued = self.queue.contains(&uid);
        let lang = self.nb.as_ref().map(|nb| nb.language()).unwrap_or_else(|| "python".into());
        let gutter = match cell.kind {
            CellKind::Code if running || queued => "[*]:".to_string(),
            CellKind::Code => format!("[{}]:", cell.execution_count.map(|n| n.to_string()).unwrap_or_else(|| " ".into())),
            _ => String::new(),
        };
        let body: AnyElement = if editing {
            let lines = self.editor.read(cx).text().lines_len().max(1);
            div()
                .key_context(CELL_CONTEXT)
                .w_full()
                .h(px(lines as f32 * 20. + 14.))
                .rounded(px(6.))
                .border_1()
                .border_color(p.accent)
                .bg(p.bg_sunk)
                .child(Editor::new(&self.editor).bordered(false).font_family(crate::fonts::MONO).text_size(px(12.5)).size_full())
                .into_any_element()
        } else {
            match cell.kind {
                CellKind::Markdown if cell.source.trim().is_empty() => div().py(px(6.)).text_size(px(12.)).text_color(p.fg4).child(t("nb.empty_markdown")).into_any_element(),
                CellKind::Markdown => {
                    let md = self.markdown(&cell.source, cx);
                    div().w_full().child(TextView::new(&md).markdown_extensions(super::viewers::extensions()).selectable(true).w_full()).into_any_element()
                }
                CellKind::Code => div()
                    .id(("nb-src", uid as usize))
                    .w_full()
                    .px(px(10.))
                    .py(px(7.))
                    .rounded(px(6.))
                    .border_1()
                    .border_color(if selected { p.line_strong } else { p.sheet_line })
                    .bg(p.bg_sunk)
                    .font_family(crate::fonts::MONO)
                    .text_size(px(12.5))
                    .line_height(px(20.))
                    .text_color(p.fg)
                    .cursor_text()
                    .child(code_text(&cell.source, &lang, &p))
                    .on_click(cx.listener(move |this, _, _, cx| this.edit(uid, cx)))
                    .into_any_element(),
                CellKind::Raw => div().w_full().px(px(10.)).py(px(7.)).font_family(crate::fonts::MONO).text_size(px(12.5)).text_color(p.fg2).child(cell.source.clone()).into_any_element(),
            }
        };
        let mut outputs = col().gap(px(6.)).w_full().min_w_0();
        let mut has_out = false;
        for (k, out) in cell.outputs.iter().enumerate() {
            for shown in notebook::shown(out) {
                has_out = true;
                outputs = outputs.child(self.output_view(uid, k, shown, window, cx));
            }
        }
        let tools = row()
            .gap(px(2.))
            .when(cell.kind == CellKind::Code, |d| d.child(icon_button_sized(("nb-run", uid as usize), IconName::Play, t("nb.run"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.run(vec![uid], false, cx)))))
            .child(
                btn(("nb-kind", uid as usize), t(if cell.kind == CellKind::Code { "nb.markdown" } else { "nb.code" }), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    let to = if cell.kind == CellKind::Code { CellKind::Markdown } else { CellKind::Code };
                    this.mutate(cx, |nb| nb.set_kind(uid, to));
                })),
            )
            .when(i > 0, |d| d.child(icon_button_sized(("nb-up", uid as usize), IconName::ArrowUp, t("nb.move_up"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.mutate(cx, |nb| nb.shift(uid, -1))))))
            .when(i + 1 < n_cells, |d| d.child(icon_button_sized(("nb-down", uid as usize), IconName::ArrowDown, t("nb.move_down"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.mutate(cx, |nb| nb.shift(uid, 1))))))
            .child(icon_button_sized(("nb-del", uid as usize), IconName::Delete, t("nb.delete"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.delete_cell(uid, cx))));
        let kind = cell.kind;
        div()
            .id(("nb-cell", uid as usize))
            .group("nb-cell")
            .flex()
            .flex_row()
            .w_full()
            .gap(px(8.))
            .px(px(8.))
            .py(px(6.))
            .rounded(px(8.))
            .border_l_2()
            .border_color(if selected { p.accent } else { gpui_kit::transparent_black() })
            .when(selected, |d| d.bg(crate::theme::alpha(p.accent, 0.04)))
            .on_click(cx.listener(move |this, ev: &ClickEvent, _, cx| {
                this.selected = Some(uid);
                if kind == CellKind::Markdown && ev.click_count() > 1 {
                    this.edit(uid, cx);
                }
                cx.notify();
            }))
            .child(div().w(px(48.)).flex_none().pt(px(8.)).text_right().font_family(crate::fonts::MONO).text_size(px(11.)).text_color(if running { p.st_wait } else { p.fg4 }).child(gutter))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(6.))
                    .child(row().h(px(24.)).gap(px(6.)).text_size(px(11.)).text_color(p.fg4).child(t(kind.key())).child(div().flex_1()).child(div().invisible().group_hover("nb-cell", |s| s.visible()).when(selected, |d| d.visible()).child(tools)))
                    .child(body)
                    .when(has_out, |d| d.child(outputs)),
            )
            .into_any_element()
    }

    fn output_view(&mut self, uid: u64, k: usize, shown: Shown, _window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        match shown {
            Shown::Text { text, error } => {
                // What one output draws is capped.
                let mut lines: Vec<&str> = text.lines().collect();
                let cut = lines.len() > 2000;
                lines.truncate(2000);
                let mut shown = lines.join("\n");
                if cut {
                    shown.push_str("\n…");
                }
                div()
                    .w_full()
                    .px(px(10.))
                    .py(px(4.))
                    .rounded(px(4.))
                    .when(error, |d| d.bg(crate::theme::alpha(p.st_err, 0.08)))
                    .font_family(crate::fonts::MONO)
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(if error { p.st_err } else { p.fg2 })
                    .child(selectable(SharedString::from(format!("nb-out-{uid}-{k}")), shown, cx))
                    .into_any_element()
            }
            Shown::Markdown(text) => {
                let md = self.markdown(&text, cx);
                div().w_full().px(px(10.)).child(TextView::new(&md).markdown_extensions(super::viewers::extensions()).selectable(true).w_full()).into_any_element()
            }
            Shown::Image { b64, format } => self.image_el(&b64, format),
            Shown::Svg(svg) => self.image_el(&svg, "svg"),
        }
    }

    fn image_el(&mut self, data: &str, format: &str) -> AnyElement {
        match self.image(data, format) {
            Some((img_, Some((w, h)))) => {
                let scale = (720. / w.max(1) as f32).min(1.);
                div().px(px(10.)).child(img(img_).w(px(w as f32 * scale)).h(px(h as f32 * scale))).into_any_element()
            }
            Some((img_, None)) => div().px(px(10.)).max_w(px(720.)).child(img(img_).max_w(px(720.))).into_any_element(),
            None => div().into_any_element(),
        }
    }
}

/// A file extension for a notebook language (the colourer's key).
fn lang_ext(lang: &str) -> &'static str {
    match lang {
        "python" | "python3" | "ipython" => "py",
        "r" => "r",
        "julia" => "jl",
        "javascript" => "js",
        "typescript" => "ts",
        "rust" => "rs",
        "go" => "go",
        "c++" | "cpp" => "cpp",
        "java" => "java",
        "scala" => "scala",
        "bash" | "sh" => "sh",
        _ => "text",
    }
}

fn hash(s: &str) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

fn dot_el(color: Hsla) -> Div {
    div().w(px(7.)).h(px(7.)).rounded_full().bg(color)
}

/// A code cell's source, coloured like the editor.
fn code_text(src: &str, lang: &str, p: &Pal) -> AnyElement {
    if src.is_empty() {
        return div().text_color(p.fg4).child(" ").into_any_element();
    }
    let lang = highlight::lang_for(&format!("x.{}", lang_ext(lang)));
    let mut runs = Vec::new();
    let mut offset = 0;
    let mut in_block = false;
    for line in src.split('\n') {
        for (r, k) in highlight::line(line, lang, &mut in_block) {
            let (color, italic) = match k {
                Kind::Keyword => (p.t_violet, false),
                Kind::Function => (p.t_blue, false),
                Kind::Type => (p.t_teal, false),
                Kind::Str => (p.t_green, false),
                Kind::Number => (p.t_orange, false),
                Kind::Comment => (p.fg3, true),
            };
            runs.push((offset + r.start..offset + r.end, HighlightStyle { color: Some(color), font_style: italic.then_some(FontStyle::Italic), ..Default::default() }));
        }
        offset += line.len() + 1;
    }
    StyledText::new(SharedString::from(src.to_string())).with_highlights(runs).into_any_element()
}

impl Render for NotebookView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        if let Some(text) = self.apply.take() {
            self.editor.update(cx, |e, cx| {
                e.set_value(text, window, cx);
                e.set_selected_range(0..0, cx);
            });
        }
        if std::mem::take(&mut self.focus_editor) {
            let h = self.editor.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        let toolbar = self.toolbar(cx);
        let banners = self.banners(cx);
        let body: AnyElement = match (&self.nb, &self.error) {
            (Some(nb), _) => {
                let n = nb.cells.len();
                let mut list = col().w_full().max_w(px(1100.)).mx_auto().px(px(16.)).py(px(12.)).gap(px(4.));
                for i in 0..n {
                    list = list.child(self.cell_view(i, window, cx));
                }
                if n == 0 {
                    list = list.child(empty(IconName::BookOpen, t("nb.empty"), t("nb.empty_hint"), cx));
                }
                div().id("nb-cells").flex_1().min_h_0().overflow_y_scrollbar().child(list).into_any_element()
            }
            (None, Some(e)) => empty(IconName::TriangleAlert, t("nb.unreadable"), e.clone(), cx).into_any_element(),
            (None, None) => div().flex_1().into_any_element(),
        };
        // Drawn Markdown no longer in the notebook goes.
        if self.md.len() > 512 {
            self.md.clear();
        }
        if self.images.len() > 256 {
            self.images.clear();
        }
        col()
            .id("notebook")
            .key_context("Notebook")
            .size_full()
            .bg(p.sheet)
            .on_action(cx.listener(Self::run_action))
            .on_action(cx.listener(Self::run_advance_action))
            .on_action(cx.listener(Self::stop_editing))
            .child(toolbar)
            .children(banners)
            .child(body)
    }
}

#[cfg(test)]
mod tests {
    use super::lang_ext;

    #[test]
    fn notebook_languages_colour_as_their_files() {
        assert_eq!(lang_ext("python"), "py");
        assert_eq!(lang_ext("julia"), "jl");
        assert_eq!(lang_ext("cobol"), "text");
    }
}
