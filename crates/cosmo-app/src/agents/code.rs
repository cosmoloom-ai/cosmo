//! The code editor of a session or of the workspace (Project › Code), after
//! Editor and file explorer:
//! - the file tree (gitignore-aware, natural order, git status colours)
//!   with file operations — new file / folder, rename, delete to the
//!   trash, move by drag, files dropped from the OS copied in — and Copy
//!   Path / Copy Relative Path / Reveal in Explorer (`editor::tree`);
//! - an editable editor (GPUI Component's code editor with Cosmo's colours):
//!   autosave after a short idle and on blur (no dirty dot), a
//!   changed-on-disk banner (compare, reload, keep, overwrite) before any
//!   save, find (Ctrl+F), word wrap (Alt+Z), Insert Final Newline, End of
//!   Line, format on save with the project's formatter, change marks in
//!   the gutter, git blame of the cursor line in the status bar;
//! - File / Diff for a changed file, Markdown preview, images, CSV/TSV
//!   (cells edited in the table), Jupyter notebooks, PDF text;
//! - Quick Open (Ctrl+P) and Search in files (Ctrl+Shift+F);
//! - send lines to an agent: select them and choose "Send to agent" from
//!   the right-click menu; one box with a note, "Send to {agent}" and a menu
//!   of other running agents, crews and New task. Sent lines get a "Sent"
//!   mark in the gutter and arrive in the chat as a quote card.

use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::base::ElementExt as _;
use super::changes::Changed;
use crate::editor::highlighter::{self, Colors};
use crate::editor::quick_open::{QuickOpenEvent, QuickOpenView};
use crate::editor::search::{SearchEvent, SearchPanel};
use crate::editor::csv_doc::CsvDoc;
use crate::editor::notebook_view::{NotebookEvent, NotebookView};
use crate::editor::pdf::{self, PdfError};
use crate::editor::viewers::{self, Delimiter, Heading};
use crate::editor::{self as ed, DocKind, doc_kind};
use crate::state::{AppState, UiRequest};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::editor_settings::{self, Blame, EditorSettings};
use cosmo_core::files::{self, EolPref};
use cosmo_core::git::{self, DiffLine, LineKind, numstat};
use cosmo_core::orchestrator::RunSpec;
use cosmo_core::session::Quote;
use cosmo_core::tasks::Placement;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{
    Copy as CopyText, Cut, Editor, EditorState, GutterDecoration, GutterDecorationCollection, Input, InputEvent, InputState, Paste, Position, RopeExt as _, SelectAll,
};
use gpui_kit::component::text::TextViewState;
use gpui_kit::*;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

pub enum CodeEvent {
    Close,
    Sent,
}

impl EventEmitter<CodeEvent> for CodeViewer {}

const BAR_H: f32 = 44.;
/// Saved after a short idle.
const AUTOSAVE_AFTER: Duration = Duration::from_millis(1000);
/// How often the open file is compared with the disk.
const DISK_POLL: Duration = Duration::from_millis(1500);
/// Text files larger than this are not opened as text.
const MAX_TEXT: u64 = 5 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Mark {
    None,
    Added,
    Modified,
}

/// The file tree: folders and files, each in natural order.
#[derive(Default)]
pub(crate) struct Dir {
    pub dirs: Vec<(String, Dir)>,
    pub files: Vec<String>,
}

impl Dir {
    pub fn build(entries: &[files::Entry]) -> Dir {
        #[derive(Default)]
        struct Node {
            dirs: std::collections::HashMap<String, Node>,
            files: Vec<String>,
        }
        let mut root = Node::default();
        for e in entries {
            let parts: Vec<&str> = e.path.split('/').collect();
            let (dirs, last) = if e.dir { (&parts[..], None) } else { (&parts[..parts.len() - 1], Some(e.path.clone())) };
            let mut node = &mut root;
            for part in dirs {
                node = node.dirs.entry(part.to_string()).or_default();
            }
            if let Some(f) = last {
                node.files.push(f);
            }
        }
        fn finish(n: Node) -> Dir {
            let mut dirs: Vec<(String, Dir)> = n.dirs.into_iter().map(|(k, v)| (k, finish(v))).collect();
            dirs.sort_by(|a, b| files::natural_cmp(&a.0, &b.0));
            let mut files = n.files;
            files.sort_by(|a, b| files::natural_cmp(a.rsplit('/').next().unwrap_or(a), b.rsplit('/').next().unwrap_or(b)));
            Dir { dirs, files }
        }
        finish(root)
    }
}

/// The open file as it is on disk.
pub(crate) struct Doc {
    pub path: String,
    /// The text as last read or written (LF line ends, no BOM).
    pub disk: String,
    /// The file's line ending (`None`: no line break yet).
    pub eol: Option<&'static str>,
    pub bom: bool,
    /// Binary or too large: not shown as text.
    pub unreadable: bool,
    /// A CSV/TSV of at least 1 MiB: a read-only preview.
    pub large: bool,
}

/// Text for the editor, applied at the next frame (it needs the window).
pub(crate) struct Apply {
    pub text: String,
    /// Keep the caret where it was (a reload or a formatted save).
    pub keep_cursor: bool,
}

/// A tree entry being named in place (inline input row).
pub(crate) enum InlineKind {
    NewFile,
    NewFolder,
    Rename,
}

pub(crate) struct Inline {
    pub kind: InlineKind,
    /// The folder for a new entry; the entry for a rename.
    pub target: String,
    pub input: Entity<InputState>,
    pub _sub: Subscription,
}

/// A table cell being edited.
pub(crate) struct CsvEdit {
    pub row: usize,
    pub col: usize,
    pub input: Entity<InputState>,
    pub _sub: Subscription,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum CsvMenu {
    Rows,
    Columns,
    Sort,
}

pub(crate) struct CsvTable {
    pub rows: Vec<Vec<String>>,
    pub more: bool,
    pub order: Vec<usize>,
}

/// An image (or a drawn Mermaid file) and its size at 100 %.
type Picture = (Arc<Image>, Option<(u32, u32)>);
/// The tree's right-click menu: the entry (`None`: empty space) and where.
pub(crate) type TreeMenu = (Option<(String, bool)>, Point<Pixels>);
/// The formatter dialog's command and include inputs.
type FormatterInputs = (Entity<InputState>, Entity<InputState>);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Side {
    Files,
    Search,
}

pub struct CodeViewer {
    pub(crate) state: Entity<AppState>,
    /// The session it belongs to (`None`: Project › Code).
    pub(crate) run_id: Option<String>,
    pub(crate) root: PathBuf,
    since: Option<String>,
    pub(crate) entries: Arc<Vec<String>>,
    pub(crate) tree: Dir,
    pub(crate) changed: Vec<Changed>,
    pub(crate) open_dirs: HashSet<String>,
    /// The tree's selected entry (file or folder) and whether it is a folder.
    pub(crate) picked: Option<(String, bool)>,
    pub(crate) path: Option<String>,
    kind: DocKind,
    diff_mode: bool,
    pub(crate) doc: Option<Doc>,
    editor: Entity<EditorState>,
    marks: GutterDecorationCollection,
    /// Lines sent to an agent ("Sent" marks in the gutter).
    sent_marks: GutterDecorationCollection,
    sent_shown: Option<(String, Vec<(u32, u32)>)>,
    colors_dark: bool,
    apply: Option<Apply>,
    pending_marks: Option<Vec<Mark>>,
    pending_sel: Option<(u32, u32)>,
    pending_pos: Option<(u32, u32)>,
    focus_note: bool,
    focus_editor: bool,
    dirty: bool,
    saving: bool,
    edit_gen: u64,
    /// Autosave is paused (the user kept their edits over a changed disk).
    paused: bool,
    /// The text on disk when it changed under unsaved edits (the banner).
    banner: Option<String>,
    compare: Option<Vec<DiffLine>>,
    diff: Vec<DiffLine>,
    settings: EditorSettings,
    more_menu: bool,
    formatter: Option<FormatterInputs>,
    blame: Option<(String, u32, Option<Blame>)>,
    // Viewers.
    image: Option<Picture>,
    zoom: Option<f32>,
    md: Option<Entity<TextViewState>>,
    md_preview: bool,
    md_front: bool,
    toc: Vec<Heading>,
    csv: Option<CsvTable>,
    csv_raw: bool,
    csv_delim: Delimiter,
    csv_sort: Option<(usize, bool)>,
    csv_delim_menu: bool,
    /// The table's records for editing (`None`: a read-only preview).
    csv_doc: Option<CsvDoc>,
    /// The picked cell (record, column) and the one being edited.
    csv_sel: Option<(usize, usize)>,
    csv_edit: Option<CsvEdit>,
    /// The table toolbar's open menu (rows, columns, sort).
    csv_menu: Option<CsvMenu>,
    /// A notebook: its editor (made at the next frame, it needs the window)
    /// and its latest text, which is what gets saved.
    nb: Option<(Entity<NotebookView>, Subscription)>,
    nb_text: Option<String>,
    nb_pending: bool,
    /// A PDF's text per page.
    pdf: Option<Result<Vec<String>, PdfError>>,
    // Tree operations.
    pub(crate) menu: Option<TreeMenu>,
    pub(crate) inline: Option<Inline>,
    pub(crate) confirm_delete: Option<String>,
    // Quick Open and Search.
    quick: Option<Entity<QuickOpenView>>,
    search: Option<Entity<SearchPanel>>,
    pub(crate) side: Side,
    history: Vec<String>,
    // Sending lines.
    sel: Option<(u32, u32)>,
    note: Entity<InputState>,
    send_menu: bool,
    target: Option<String>,
    sent: bool,
    pub(crate) focus: FocusHandle,
    pub(crate) git_rev: u64,
    /// The file alone, without the tree (a tab in `places::tabs`).
    bare: bool,
    _subs: Vec<Subscription>,
}

impl CodeViewer {
    pub fn new(state: Entity<AppState>, run_id: Option<String>, root: PathBuf, since: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let note = cx.new(|cx| InputState::new(window, cx).placeholder(t("code.note")));
        let settings = editor_settings::get();
        let colors = Colors::of(&pal(cx));
        let dark = pal(cx).dark;
        let wrap = settings.word_wrap;
        let editor = cx.new(|cx| EditorState::new(window, cx).folding(false).soft_wrap(wrap).line_number(true));
        let (marks, sent_marks) = editor.update(cx, |e, cx| {
            e.set_highlighter_factory(highlighter::factory(colors), cx);
            (e.create_gutter_decorations_collection(vec![], cx), e.create_gutter_decorations_collection(vec![], cx))
        });
        let mut subs = vec![
            cx.subscribe_in(&note, window, |this, _, ev: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { .. } = ev {
                    this.send_default(window, cx);
                }
            }),
            cx.subscribe(&editor, |this, _, ev: &InputEvent, cx| match ev {
                InputEvent::Change => this.edited(cx),
                InputEvent::Blur => this.save(false, cx),
                _ => {}
            }),
        ];
        // The tree follows the disk (the workspace watcher's git domain).
        subs.push(cx.observe(&state, |this, state, cx| {
            let rev = state.read(cx).domain(cosmo_core::events::Domain::Git);
            if rev != this.git_rev {
                this.git_rev = rev;
                this.load_lists(cx);
            }
        }));
        let mut this = Self {
            state,
            run_id,
            root,
            since,
            entries: Arc::new(vec![]),
            tree: Dir::default(),
            changed: vec![],
            open_dirs: HashSet::new(),
            picked: None,
            path: None,
            kind: DocKind::Text,
            diff_mode: false,
            doc: None,
            editor,
            marks,
            sent_marks,
            sent_shown: None,
            colors_dark: dark,
            apply: None,
            pending_marks: None,
            pending_sel: None,
            pending_pos: None,
            focus_note: false,
            focus_editor: false,
            dirty: false,
            saving: false,
            edit_gen: 0,
            paused: false,
            banner: None,
            compare: None,
            diff: vec![],
            settings,
            more_menu: false,
            formatter: None,
            blame: None,
            image: None,
            zoom: None,
            md: None,
            md_preview: true,
            md_front: true,
            toc: vec![],
            csv: None,
            csv_raw: false,
            csv_delim: Delimiter::Auto,
            csv_sort: None,
            csv_delim_menu: false,
            csv_doc: None,
            csv_sel: None,
            csv_edit: None,
            csv_menu: None,
            nb: None,
            nb_text: None,
            nb_pending: false,
            pdf: None,
            menu: None,
            inline: None,
            confirm_delete: None,
            quick: None,
            search: None,
            side: Side::Files,
            history: vec![],
            sel: None,
            note,
            send_menu: false,
            target: None,
            sent: false,
            focus: cx.focus_handle(),
            git_rev: 0,
            bare: false,
            _subs: subs,
        };
        this.load_lists(cx);
        this.poll_disk(cx);
        this
    }

    /// Show the file alone, without the tree and search side (a tab).
    pub fn set_bare(&mut self, bare: bool) {
        self.bare = bare;
    }

    /// Read the file list and the changes again (Project › Code, when shown).
    pub fn reload(&mut self, cx: &mut Context<Self>) {
        self.load_lists(cx);
        self.check_disk(cx);
    }

    /// Send to the picked agent or the session; without either, offer the
    /// menu of targets.
    fn send_default(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.target.clone().or_else(|| self.run_id.clone()) {
            Some(target) => self.send_to_run(target, window, cx),
            None => {
                self.send_menu = true;
                cx.notify();
            }
        }
    }

    /// The chat stays beside the code once something was sent.
    pub fn sent_once(&self) -> bool {
        self.sent
    }

    pub(crate) fn load_lists(&mut self, cx: &mut Context<Self>) {
        let (root, since) = (self.root.clone(), self.since.clone());
        let job = blocking(cx, move || {
            let entries = files::list(&root);
            let counts = numstat(&root, since.as_deref());
            let changed: Vec<Changed> = git::session_changes(&root, since.as_deref())
                .unwrap_or_default()
                .into_iter()
                .map(|c| {
                    let (added, removed) = counts.get(&c.path).copied().unwrap_or((0, 0));
                    Changed { change: c, added, removed }
                })
                .collect();
            (entries, changed)
        });
        cx.spawn(async move |this, cx| {
            if let Some((entries, changed)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.tree = Dir::build(&entries);
                    this.entries = Arc::new(entries.into_iter().filter(|e| !e.dir).map(|e| e.path).collect());
                    if this.path.is_none()
                        && let Some(first) = changed.first().map(|c| c.change.path.clone())
                    {
                        this.changed = changed;
                        this.open(first, false, cx);
                    } else {
                        // The open file's change status moved: its marks too.
                        let was = this.path.as_ref().and_then(|p| this.changed.iter().find(|c| &c.change.path == p).map(|c| (c.added, c.removed)));
                        let now = this.path.as_ref().and_then(|p| changed.iter().find(|c| &c.change.path == p).map(|c| (c.added, c.removed)));
                        this.changed = changed;
                        if was != now
                            && let Some(p) = this.path.clone()
                        {
                            let diff = this.diff_mode;
                            this.open(p, diff, cx);
                        }
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// Show a file (or its diff).
    pub fn open(&mut self, path: String, diff: bool, cx: &mut Context<Self>) {
        if path.is_empty() {
            return;
        }
        // Unfold the folders that lead to it.
        let mut acc = String::new();
        for part in path.split('/').collect::<Vec<_>>().iter().rev().skip(1).rev() {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(part);
            self.open_dirs.insert(acc.clone());
        }
        let same = self.path.as_deref() == Some(path.as_str());
        if !same {
            // Leaving a file saves it first (save on blur).
            self.save_now_plain(cx);
            self.sel = None;
            self.banner = None;
            self.compare = None;
            self.paused = false;
            self.blame = None;
            self.image = None;
            self.zoom = None;
            self.csv = None;
            self.csv_raw = false;
            self.csv_sort = None;
            self.csv_doc = None;
            self.csv_sel = None;
            self.csv_edit = None;
            self.csv_menu = None;
            self.nb = None;
            self.nb_text = None;
            self.nb_pending = false;
            self.pdf = None;
            self.md_front = true;
            self.history.retain(|h| h != &path);
            self.history.insert(0, path.clone());
            self.history.truncate(100);
        }
        self.picked = Some((path.clone(), false));
        self.path = Some(path.clone());
        self.kind = doc_kind(&path);
        self.diff_mode = diff;
        self.send_menu = false;
        let (root, since) = (self.root.clone(), self.since.clone());
        let change = self.changed.iter().find(|c| c.change.path == path).map(|c| c.change.clone());
        let kind = self.kind;
        let reload_text = !same || self.doc.is_none();
        let job = blocking(cx, move || {
            let diff = change.map(|c| git::diff_since(&root, since.as_deref(), &c).unwrap_or_default()).unwrap_or_default();
            let loaded = reload_text.then(|| load(&root, &path, kind));
            (diff, loaded)
        });
        cx.spawn(async move |this, cx| {
            if let Some((diff, loaded)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if let Some((doc, content)) = loaded {
                        if this.path.as_deref() != Some(doc.path.as_str()) {
                            return;
                        }
                        this.take_loaded(doc, content, cx);
                    }
                    this.pending_marks = Some(marks_from(&diff, this.doc.as_ref().map_or(0, |d| d.disk.lines().count())));
                    this.diff = diff;
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    /// Open a file at a line and column (1-based), from Quick Open or a
    /// search result.
    pub fn open_at(&mut self, path: String, line: Option<u32>, column: Option<u32>, cx: &mut Context<Self>) {
        if self.kind == DocKind::Markdown || doc_kind(&path) == DocKind::Markdown {
            self.md_preview = line.is_none();
        }
        if let Some(l) = line {
            self.pending_pos = Some((l, column.unwrap_or(1)));
        }
        let same = self.path.as_deref() == Some(path.as_str()) && self.doc.is_some();
        self.open(path, false, cx);
        if same {
            cx.notify();
        }
        self.focus_editor = true;
    }

    fn take_loaded(&mut self, doc: Doc, content: Loaded, cx: &mut Context<Self>) {
        match content {
            Loaded::Text(text) => {
                if self.kind == DocKind::Markdown {
                    self.set_markdown(&text, cx);
                }
                if self.kind == DocKind::Csv {
                    self.parse_csv(&text, &doc.path, doc.large);
                }
                if self.kind == DocKind::Mermaid {
                    self.render_mermaid(text.clone(), cx);
                }
                let notebook = self.kind == DocKind::Notebook;
                if notebook {
                    self.nb_text = Some(text.clone());
                    self.nb_pending = true;
                }
                // A large CSV is a read-only preview and a notebook has its
                // own editor: their text stays out of the editor.
                self.apply = Some(Apply { text: if doc.large || notebook { String::new() } else { text }, keep_cursor: false });
                self.sent_shown = None;
            }
            Loaded::Image(img, size) => self.image = Some((img, size)),
            Loaded::Pdf(pages) => self.pdf = Some(pages),
            Loaded::None => self.apply = Some(Apply { text: String::new(), keep_cursor: false }),
        }
        self.doc = Some(doc);
        self.dirty = false;
        self.paused = false;
        self.banner = None;
    }

    fn set_markdown(&mut self, text: &str, cx: &mut Context<Self>) {
        let src = if self.md_front { text.to_string() } else { text[viewers::front_matter_len(text).unwrap_or(0)..].to_string() };
        self.toc = viewers::headings(&src);
        match &self.md {
            Some(md) => md.update(cx, |m, cx| m.set_text(&src, cx)),
            None => self.md = Some(cx.new(|cx| TextViewState::markdown(&src, cx))),
        }
    }

    fn parse_csv(&mut self, text: &str, path: &str, large: bool) {
        let delim = self.csv_delim.resolve(path, text);
        let max = if large { viewers::CSV_PREVIEW_ROWS } else { usize::MAX };
        let (rows, more) = if large {
            self.csv_doc = None;
            viewers::parse_csv(text, delim, max)
        } else {
            let doc = CsvDoc::parse(text, delim);
            let rows = doc.values();
            self.csv_doc = Some(doc);
            (rows, false)
        };
        self.csv_edit = None;
        let order = match self.csv_sort {
            Some((c, desc)) => viewers::sorted_order(&rows, c, desc),
            None => (0..rows.len()).collect(),
        };
        self.csv = Some(CsvTable { rows, more, order });
    }

    /// Draw a Mermaid file in the background (`.mmd` viewer).
    fn render_mermaid(&mut self, text: String, cx: &mut Context<Self>) {
        let dark = pal(cx).dark;
        let path = self.path.clone();
        let job = blocking(cx, move || crate::editor::mermaid::render(&text, dark));
        cx.spawn(async move |this, cx| {
            let res = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                if this.path == path {
                    this.image = res.map(|(img, size)| (img, Some(size)));
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// What gets saved: a notebook's latest text, else the editor's (or
    /// the text about to go into it, after a table edit).
    fn text(&self, cx: &App) -> String {
        if self.kind == DocKind::Notebook {
            return self.nb_text.clone().unwrap_or_default();
        }
        match &self.apply {
            Some(a) => a.text.clone(),
            None => self.editor.read(cx).value().to_string(),
        }
    }

    // ---- editing and saving ---------------------------------------------------------

    fn edited(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        if doc.unreadable || doc.large {
            return;
        }
        self.dirty = self.text(cx) != doc.disk;
        self.edit_gen += 1;
        let g = self.edit_gen;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(AUTOSAVE_AFTER).await;
            let _ = this.update(cx, |this, cx| {
                if this.edit_gen == g {
                    this.save(false, cx);
                }
            });
        })
        .detach();
        cx.notify();
    }

    /// Save the editor's text: checks the disk first (a change there shows
    /// the banner and pauses autosave), formats when Format on Save covers
    /// the file, adds the final newline when asked, keeps the line endings.
    fn save(&mut self, manual: bool, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        if doc.unreadable || doc.large || self.saving || matches!(self.kind, DocKind::Image | DocKind::Pdf) {
            return;
        }
        if !self.dirty && !manual {
            return;
        }
        if self.paused && !manual {
            return;
        }
        let text = self.text(cx);
        let (root, path, known, bom) = (self.root.clone(), doc.path.clone(), doc.disk.clone(), doc.bom);
        // A file keeps its line ending once it has line breaks; one
        // without takes the setting (Auto: the system's).
        let eol = doc.eol.unwrap_or_else(|| files::default_eol(self.settings.eol, &path));
        let settings = self.settings.clone();
        self.saving = true;
        let job = blocking(cx, move || -> Result<Saved, String> {
            let disk = read_text(&root, &path).map(|(t, _, _)| t);
            if let Some(d) = &disk
                && *d != known
            {
                return Ok(Saved::Conflict(d.clone()));
            }
            let mut notice = None;
            let mut body = text.clone();
            if settings.format_on_save
                && let Some(f) = settings.formatter(&root)
            {
                match editor_settings::format(f, &root, &path, &text) {
                    Ok(Some(out)) => body = out.replace("\r\n", "\n"),
                    Ok(None) => {}
                    Err(e) => notice = Some(e.to_string()),
                }
            }
            let out = files::text_for_save(&body, eol, settings.insert_final_newline);
            let lf = out.replace("\r\n", "\n");
            let bytes = if bom { format!("\u{feff}{out}") } else { out };
            std::fs::write(root.join(&path), bytes).map_err(|e| e.to_string())?;
            Ok(Saved::Written { lf, typed: text, notice, eol })
        });
        let path = self.path.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.saving = false;
                if this.path != path {
                    return;
                }
                match res {
                    Some(Ok(Saved::Conflict(disk))) => {
                        this.banner = Some(disk);
                        this.paused = true;
                    }
                    Some(Ok(Saved::Written { lf, typed, notice, eol })) => {
                        if let Some(n) = notice {
                            this.state.update(cx, |s, cx| {
                                s.toast(tf("code.format_failed", &[("error", &n)]), true);
                                cx.notify();
                            });
                        }
                        // A formatted or newline-ended text goes back into the
                        // editor unless the user typed on meanwhile.
                        let now = this.text(cx);
                        if lf != typed && now == typed && this.kind != DocKind::Notebook {
                            this.apply = Some(Apply { text: lf.clone(), keep_cursor: true });
                        }
                        if let Some(d) = this.doc.as_mut() {
                            d.disk = lf.clone();
                            if d.eol.is_none() && lf.contains('\n') {
                                d.eol = Some(eol);
                            }
                        }
                        this.dirty = now != lf && now != typed;
                        this.paused = false;
                        this.banner = None;
                        this.blame = None;
                        this.refresh_marks(cx);
                    }
                    Some(Err(e)) => this.state.update(cx, |s, cx| {
                        s.toast(tf("code.save_failed", &[("error", &e)]), true);
                        cx.notify();
                    }),
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Save synchronously without formatting (leaving a file, dropping the
    /// viewer), only when nothing changed on disk.
    fn save_now_plain(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        if !self.dirty || self.paused || doc.unreadable || doc.large {
            return;
        }
        let text = self.text(cx);
        if read_text(&self.root, &doc.path).map(|(t, _, _)| t).as_ref() != Some(&doc.disk) {
            return;
        }
        let eol = doc.eol.unwrap_or_else(|| files::default_eol(self.settings.eol, &doc.path));
        let out = files::text_for_save(&text, eol, self.settings.insert_final_newline);
        let bytes = if doc.bom { format!("\u{feff}{out}") } else { out };
        if std::fs::write(self.root.join(&doc.path), bytes).is_ok() {
            self.dirty = false;
        }
    }

    /// Compare the open file with the disk now and then: a clean editor
    /// follows the disk; unsaved edits get the banner.
    fn poll_disk(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(DISK_POLL).await;
                if this.update(cx, |this, cx| this.check_disk(cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    fn check_disk(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        if self.saving || doc.unreadable || doc.large || matches!(self.kind, DocKind::Image | DocKind::Pdf) || self.banner.is_some() {
            return;
        }
        let (root, path, known) = (self.root.clone(), doc.path.clone(), doc.disk.clone());
        let job = blocking(cx, move || read_text(&root, &path).map(|(t, _, _)| t).filter(|t| *t != known));
        cx.spawn(async move |this, cx| {
            if let Some(Some(disk)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    // A save may have written this very text meanwhile.
                    if this.saving || this.doc.as_ref().map(|d| &d.path) != this.path.as_ref() || this.doc.as_ref().is_some_and(|d| d.disk == disk) {
                        return;
                    }
                    if this.dirty {
                        this.banner = Some(disk);
                        this.paused = true;
                    } else {
                        this.reload_from_disk(disk, cx);
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn reload_from_disk(&mut self, disk: String, cx: &mut Context<Self>) {
        if let Some(d) = self.doc.as_mut() {
            d.disk = disk.clone();
        }
        if self.kind == DocKind::Markdown {
            self.set_markdown(&disk, cx);
        }
        if self.kind == DocKind::Csv
            && let Some(p) = self.path.clone()
        {
            self.parse_csv(&disk, &p, false);
        }
        if self.kind == DocKind::Notebook {
            self.nb_text = Some(disk.clone());
            match &self.nb {
                Some((nb, _)) => nb.update(cx, |n, cx| n.load(&disk, cx)),
                None => self.nb_pending = true,
            }
        }
        self.apply = Some(Apply { text: if self.kind == DocKind::Notebook { String::new() } else { disk }, keep_cursor: true });
        self.blame = None;
        self.refresh_marks(cx);
        self.dirty = false;
        self.paused = false;
        self.banner = None;
        self.compare = None;
    }

    /// The gutter's change marks again (after a save or a reload).
    fn refresh_marks(&mut self, cx: &mut Context<Self>) {
        if let Some(p) = self.path.clone() {
            let diff = self.diff_mode;
            self.open(p, diff, cx);
        }
        self.load_lists(cx);
    }

    fn banner_action(&mut self, action: u8, cx: &mut Context<Self>) {
        let Some(disk) = self.banner.clone() else { return };
        match action {
            // Compare.
            0 => {
                self.compare = if self.compare.is_some() { None } else { Some(files::compare(&disk, &self.text(cx))) };
            }
            // Reload from disk.
            1 => self.reload_from_disk(disk, cx),
            // Keep my edits: autosave stays paused.
            2 => {
                self.banner = None;
                self.compare = None;
            }
            // Overwrite the disk.
            _ => {
                if let Some(d) = self.doc.as_mut() {
                    d.disk = disk;
                }
                self.banner = None;
                self.compare = None;
                self.paused = false;
                self.dirty = true;
                self.save(true, cx);
            }
        }
        cx.notify();
    }

    // ---- settings -----------------------------------------------------------------------

    fn change_settings(&mut self, f: impl FnOnce(&mut EditorSettings), window: &mut Window, cx: &mut Context<Self>) {
        if let Err(e) = editor_settings::update(f) {
            self.state.update(cx, |s, cx| {
                s.toast(e.to_string(), true);
                cx.notify();
            });
        }
        self.settings = editor_settings::get();
        let wrap = self.settings.word_wrap;
        self.editor.update(cx, |e, cx| e.set_soft_wrap(wrap, window, cx));
        cx.notify();
    }

    fn toggle_wrap(&mut self, _: &ed::ToggleWordWrap, window: &mut Window, cx: &mut Context<Self>) {
        self.change_settings(|s| s.word_wrap = !s.word_wrap, window, cx);
    }

    fn open_formatter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let f = self.settings.formatter(&self.root).cloned().unwrap_or_default();
        let include = if f.include.is_empty() { editor_settings::DEFAULT_INCLUDE.to_string() } else { f.include.join(", ") };
        let cmd = cx.new(|cx| InputState::new(window, cx).placeholder(t("code.formatter_placeholder")).default_value(f.command.clone()));
        let inc = cx.new(|cx| InputState::new(window, cx).default_value(include));
        let h = cmd.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        self.formatter = Some((cmd, inc));
        self.more_menu = false;
        cx.notify();
    }

    fn save_formatter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((cmd, inc)) = self.formatter.take() else { return };
        let command = cmd.read(cx).value().trim().to_string();
        let include: Vec<String> = cosmo_core::search::split_globs(&inc.read(cx).value());
        let key = editor_settings::project_key(&self.root);
        self.change_settings(
            move |s| {
                if command.is_empty() {
                    s.formatters.remove(&key);
                } else {
                    s.formatters.insert(key, editor_settings::Formatter { command, include });
                    s.format_on_save = true;
                }
            },
            window,
            cx,
        );
    }

    // ---- actions --------------------------------------------------------------------------

    fn save_action(&mut self, _: &ed::SaveFile, _: &mut Window, cx: &mut Context<Self>) {
        self.save(true, cx);
    }

    /// Quick Open over this checkout.
    pub fn open_quick(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let view = cx.new(|cx| QuickOpenView::new(self.root.clone(), self.entries.clone(), self.history.clone(), window, cx));
        self._subs.push(cx.subscribe_in(&view, window, |this, _, ev: &QuickOpenEvent, window, cx| {
            match ev {
                QuickOpenEvent::Open(path, line, col) => {
                    let (path, line, col) = (path.clone(), *line, *col);
                    this.quick = None;
                    this.open_at(path, line, col, cx);
                }
                QuickOpenEvent::Dismiss => {
                    this.quick = None;
                    window.focus(&this.focus, cx);
                }
            }
            cx.notify();
        }));
        let h = view.read(cx).input_focus(cx);
        window.focus(&h, cx);
        self.quick = Some(view);
        cx.notify();
    }

    fn quick_action(&mut self, _: &ed::QuickOpen, window: &mut Window, cx: &mut Context<Self>) {
        self.open_quick(window, cx);
    }

    /// Search in files, in `scope` (a folder) or everywhere; seeded with the
    /// editor's selection.
    pub fn find_in_files(&mut self, scope: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let seed = {
            let e = self.editor.read(cx);
            let r = e.selected_range();
            (r.start < r.end).then(|| e.selected_text().to_string())
        };
        let panel = match &self.search {
            Some(p) => p.clone(),
            None => {
                let p = cx.new(|cx| SearchPanel::new(self.root.clone(), window, cx));
                self._subs.push(cx.subscribe_in(&p, window, |this, _, ev: &SearchEvent, window, cx| {
                    match ev {
                        SearchEvent::Open(path, line, col) => {
                            let (path, line, col) = (path.clone(), *line, *col);
                            this.open_at(path, Some(line), Some(col), cx);
                        }
                        SearchEvent::Close => {
                            this.side = Side::Files;
                            window.focus(&this.focus, cx);
                        }
                    }
                    cx.notify();
                }));
                self.search = Some(p.clone());
                p
            }
        };
        let root = self.root.clone();
        panel.update(cx, |p, cx| {
            p.set_root(root);
            p.start(scope.unwrap_or_default(), seed, window, cx);
        });
        self.side = Side::Search;
        cx.notify();
    }

    fn find_action(&mut self, _: &ed::FindInFiles, window: &mut Window, cx: &mut Context<Self>) {
        // With a folder selected in the tree, search that folder.
        let scope = self.picked.as_ref().filter(|(_, dir)| *dir).map(|(p, _)| p.clone());
        self.find_in_files(scope, window, cx);
    }

    fn send_action(&mut self, _: &ed::SendSelection, window: &mut Window, cx: &mut Context<Self>) {
        let (a, b) = {
            let e = self.editor.read(cx);
            let r = e.selected_range();
            let a = e.text().offset_to_position(r.start).line + 1;
            let mut b = e.text().offset_to_position(r.end).line + 1;
            // A selection that ends at the start of a line does not take it.
            if r.end > r.start && e.text().offset_to_position(r.end).character == 0 && b > a {
                b -= 1;
            }
            (a, b)
        };
        self.sel = Some((a, b));
        self.send_menu = false;
        let h = self.note.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        cx.notify();
    }

    pub(crate) fn copy_path(&self, rel: Option<&str>, relative: bool, cx: &mut App) {
        let Some(rel) = rel.or(self.path.as_deref()) else { return };
        let text = if relative { rel.to_string() } else { self.root.join(rel).to_string_lossy().to_string() };
        cx.write_to_clipboard(ClipboardItem::new_string(text));
    }

    fn copy_path_action(&mut self, _: &ed::CopyPath, _: &mut Window, cx: &mut Context<Self>) {
        self.copy_path(None, false, cx);
    }

    fn copy_rel_action(&mut self, _: &ed::CopyRelativePath, _: &mut Window, cx: &mut Context<Self>) {
        let rel = self.picked.as_ref().map(|(p, _)| p.clone());
        self.copy_path(rel.as_deref(), true, cx);
    }

    fn reveal_action(&mut self, _: &ed::RevealFile, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(p) = &self.path {
            crate::ui::system::reveal(&self.root.join(p), cx);
        }
    }

    fn md_action(&mut self, _: &ed::ToggleMarkdownPreview, _: &mut Window, cx: &mut Context<Self>) {
        self.toggle_md(cx);
    }

    fn toggle_md(&mut self, cx: &mut Context<Self>) {
        if !matches!(self.kind, DocKind::Markdown | DocKind::Mermaid) {
            return;
        }
        self.md_preview = !self.md_preview;
        if self.md_preview {
            let text = self.text(cx);
            if self.kind == DocKind::Mermaid {
                self.render_mermaid(text, cx);
            } else {
                self.set_markdown(&text, cx);
            }
        } else {
            self.focus_editor = true;
        }
        cx.notify();
    }

    /// Select lines `a..=b` and open the send box (the screenshot aid and
    /// the UI tests use it).
    pub fn select_lines(&mut self, a: u32, b: u32, cx: &mut Context<Self>) {
        let (a, b) = (a.min(b), a.max(b));
        self.sel = Some((a, b));
        self.pending_sel = Some((a, b));
        cx.notify();
    }

    fn quote(&self, cx: &App) -> Option<Quote> {
        let (a, b) = self.sel?;
        let path = self.path.clone()?;
        let text = self.text(cx);
        let lines = text.lines().skip(a as usize - 1).take((b - a + 1) as usize).map(|l| l.replace('\t', "    ")).collect();
        Some(Quote { path, start: a, end: b, lines })
    }

    fn clear_selection(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.sel = None;
        self.send_menu = false;
        self.note.update(cx, |s, cx| s.set_value("", window, cx));
        let h = self.editor.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        cx.notify();
    }

    fn send_to_run(&mut self, run_id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(quote) = self.quote(cx) else { return };
        let note = self.note.read(cx).value().to_string();
        let text = quote.prompt(&note);
        let ok = self.state.update(cx, |s, cx| {
            let res = s.send_to_run(&run_id, &text);
            match &res {
                Ok(()) => s.feeds.quoted_lines(&quote),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
            res.is_ok()
        });
        if ok {
            let own = self.run_id.as_deref() == Some(run_id.as_str());
            self.sent = own;
            if !own {
                self.state.update(cx, |s, cx| {
                    s.toast(t("code.sent"), false);
                    cx.notify();
                });
            }
            self.clear_selection(window, cx);
            cx.emit(CodeEvent::Sent);
        }
    }

    fn send_to_new_task(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(quote) = self.quote(cx) else { return };
        let note = self.note.read(cx).value().to_string();
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(quote.prompt(&note)));
            cx.notify();
        });
        self.clear_selection(window, cx);
    }

    fn send_to_crew(&mut self, crew_id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(quote) = self.quote(cx) else { return };
        let note = self.note.read(cx).value().to_string();
        // A crew with sessions gets the lines in every session; otherwise
        // the crew starts with them as its task.
        let has_sessions = self.state.read(cx).runs.iter().any(|r| r.crew_id.as_deref() == Some(crew_id.as_str()));
        if has_sessions {
            self.state.update(cx, |s, cx| {
                match s.send_to_crew(&crew_id, &quote.prompt(&note)) {
                    Ok(n) => {
                        s.feeds.quoted_lines(&quote);
                        s.toast(tf("code.sent_crew", &[("n", &n.to_string())]), false);
                    }
                    Err(e) => s.toast(format!("{e}"), true),
                }
                cx.notify();
            });
        } else {
            let Some(ws) = self.state.read(cx).ws.clone() else { return };
            let Some(crew) = cosmo_core::crew::load(&ws.store).into_iter().find(|c| c.id == crew_id) else { return };
            let placement = if self.state.read(cx).prefs.new_worktree { Placement::Worktree } else { Placement::Main };
            let title = if note.trim().is_empty() { format!("{}:{}", quote.path, quote.range()) } else { note.trim().chars().take(80).collect() };
            self.state.update(cx, |s, cx| {
                s.feeds.quoted_lines(&quote);
                s.start_run(RunSpec { title, prompt: quote.prompt(&note), seat: crew.leader.clone(), crew_id: Some(crew.id.clone()), task_id: None, placement, cwd: None, parent: None, is_leader: true, plain: false });
                cx.notify();
            });
        }
        self.clear_selection(window, cx);
    }

    fn key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.csv_key(ev, window, cx) {
            cx.stop_propagation();
            return;
        }
        if ev.keystroke.key.as_str() == "escape" {
            if self.sel.is_some() {
                self.clear_selection(window, cx);
                cx.stop_propagation();
            } else if self.more_menu || self.menu.is_some() || self.inline.is_some() {
                self.more_menu = false;
                self.menu = None;
                self.inline = None;
                cx.notify();
                cx.stop_propagation();
            } else if self.run_id.is_some() && !self.editor.read(cx).focus_handle(cx).is_focused(window) {
                cx.emit(CodeEvent::Close);
                cx.stop_propagation();
            }
        }
    }

    /// Apply what loaded or saved in the background (it needs the window).
    fn apply_pending(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if pal(cx).dark != self.colors_dark {
            self.colors_dark = pal(cx).dark;
            let colors = Colors::of(&pal(cx));
            self.editor.update(cx, |e, cx| e.set_highlighter_factory(highlighter::factory(colors), cx));
        }
        if std::mem::take(&mut self.nb_pending)
            && self.kind == DocKind::Notebook
            && let (Some(path), Some(text)) = (self.path.clone(), self.nb_text.clone())
        {
            match &self.nb {
                Some((nb, _)) => nb.update(cx, |n, cx| n.load(&text, cx)),
                None => {
                    let root = self.root.clone();
                    let view = cx.new(|cx| NotebookView::new(root, &path, &text, window, cx));
                    let sub = cx.subscribe(&view, |this, _, ev: &NotebookEvent, cx| match ev {
                        NotebookEvent::Changed(text) => {
                            this.nb_text = Some(text.clone());
                            this.edited(cx);
                        }
                    });
                    self.nb = Some((view, sub));
                }
            }
        }
        if let Some(a) = self.apply.take() {
            let lang = self.path.as_deref().map(highlighter::language_of).unwrap_or_else(|| "text".into());
            self.editor.update(cx, |e, cx| {
                let cursor = e.cursor();
                if e.language_name().as_ref() != lang.as_str() {
                    e.set_highlighter(lang.clone(), cx);
                    // Slash menu in Markdown files.
                    e.lsp_mut().completion_provider = matches!(lang.as_str(), "md" | "markdown" | "mdx").then(|| std::rc::Rc::new(crate::editor::md_slash::SlashMenu) as std::rc::Rc<dyn gpui_kit::component::input::CompletionProvider>);
                }
                e.set_value(a.text, window, cx);
                if a.keep_cursor {
                    let c = cursor.min(e.text().len());
                    e.set_selected_range(c..c, cx);
                } else {
                    e.set_selected_range(0..0, cx);
                }
            });
        }
        if self.apply.is_none() && self.doc.is_some() {
            if let Some((l, c)) = self.pending_pos.take() {
                self.editor.update(cx, |e, cx| e.set_cursor_position(Position { line: l.saturating_sub(1), character: c.saturating_sub(1) }, window, cx));
            }
            if let Some((a, b)) = self.pending_sel.take() {
                self.editor.update(cx, |e, cx| {
                    let t = e.text();
                    let n = t.lines_len();
                    let s = t.line_start_offset((a as usize - 1).min(n.saturating_sub(1)));
                    let end = t.line_end_offset((b as usize - 1).min(n.saturating_sub(1)));
                    e.set_selected_range(s..end, cx);
                });
                self.focus_note = true;
            }
            if let Some(marks) = self.pending_marks.take() {
                let p = pal(cx);
                let decos: Vec<GutterDecoration> = {
                    let t = self.editor.read(cx).text();
                    let n = t.lines_len();
                    marks
                        .iter()
                        .enumerate()
                        .filter(|(i, m)| **m != Mark::None && *i < n)
                        .map(|(i, m)| GutterDecoration::new(t.line_start_offset(i)..t.line_end_offset(i)).with_color(if *m == Mark::Added { crate::theme::alpha(p.add, 0.8) } else { crate::theme::alpha(p.st_wait, 0.85) }))
                        .collect()
                };
                self.marks.set(decos, cx);
            }
        }
        // The lines already sent from this file.
        if self.apply.is_none()
            && let Some(path) = self.path.clone()
        {
            let sent = self.state.read(cx).feeds.quoted(&path);
            if self.sent_shown.as_ref() != Some(&(path.clone(), sent.clone())) {
                let accent = pal(cx).accent;
                let decos: Vec<GutterDecoration> = {
                    let t = self.editor.read(cx).text();
                    let n = t.lines_len();
                    sent.iter()
                        .filter(|(a, _)| *a >= 1 && (*a as usize) <= n)
                        .map(|(a, b)| GutterDecoration::new(t.line_start_offset(*a as usize - 1)..t.line_end_offset((*b as usize).clamp(1, n) - 1)).with_color(accent))
                        .collect()
                };
                self.sent_marks.set(decos, cx);
                self.sent_shown = Some((path, sent));
            }
        }
        if std::mem::take(&mut self.focus_note) {
            let h = self.note.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        if std::mem::take(&mut self.focus_editor) && self.quick.is_none() {
            let h = self.editor.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
    }

    /// Blame the cursor line (debounced; only for a saved file in git).
    fn want_blame(&mut self, cx: &mut Context<Self>) {
        let (Some(path), false) = (self.path.clone(), self.dirty) else { return };
        if self.kind == DocKind::Image || self.doc.as_ref().is_none_or(|d| d.unreadable) {
            return;
        }
        let line = self.editor.read(cx).cursor_position().line + 1;
        if self.blame.as_ref().is_some_and(|(p, l, _)| *p == path && *l == line) {
            return;
        }
        self.blame = Some((path.clone(), line, None));
        let root = self.root.clone();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(300)).await;
            let still = this.update(cx, |this, _| this.blame.as_ref().is_some_and(|(p, l, _)| *p == path && *l == line)).unwrap_or(false);
            if !still {
                return;
            }
            let Some(job) = this.update(cx, |_, cx| blocking(cx, move || editor_settings::blame_line(&root, &path, line).map(|b| (path, b)))).ok() else { return };
            if let Some(Some((path, b))) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if let Some((p, l, slot)) = this.blame.as_mut()
                        && *p == path
                        && *l == line
                    {
                        *slot = Some(b);
                        cx.notify();
                    }
                });
            }
        })
        .detach();
    }

    // ---- views ----------------------------------------------------------------------------

    fn bar(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let path = self.path.clone().unwrap_or_default();
        let parts: Vec<String> = path.split('/').map(str::to_string).collect();
        let n = parts.len();
        let mut crumb = row().gap(px(4.)).min_w_0().overflow_hidden().text_size(px(13.)).text_color(p.fg3).whitespace_nowrap();
        crumb = crumb.child(self.root.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default());
        for (i, part) in parts.into_iter().enumerate() {
            crumb = crumb.child(ico(IconName::ChevronRight, 12., p.fg4));
            crumb = if i + 1 == n { crumb.child(div().text_color(p.fg).font_weight(FontWeight::MEDIUM).child(part)) } else { crumb.child(part) };
        }
        let stat = self.changed.iter().find(|c| c.change.path == path).map(|c| (c.added, c.removed));
        let diff_mode = self.diff_mode;
        let p1 = path.clone();
        let p2 = path.clone();
        let full = self.root.join(&path);
        let in_session = self.run_id.is_some();
        let md = (self.kind == DocKind::Markdown || (self.kind == DocKind::Mermaid && (self.image.is_some() || !self.md_preview))) && !diff_mode;
        let csv = self.kind == DocKind::Csv && !diff_mode && !self.doc.as_ref().is_some_and(|d| d.large);
        let image = self.kind == DocKind::Image || (self.kind == DocKind::Mermaid && self.md_preview && self.image.is_some());
        row()
            .h(px(BAR_H))
            .flex_none()
            .pl(px(if in_session { 8. } else { 16. }))
            .pr(px(12.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.sheet_line)
            .when(in_session, |d| d.child(icon_button_sized("cv-chat", IconName::MessageSquare, t("session.chat"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(CodeEvent::Close)))))
            .child(div().flex_1().min_w_0().child(crumb))
            .when(md, |d| {
                let preview = self.md_preview;
                d.child(
                    segmented(cx)
                        .child(seg("cv-md-preview", t("code.preview"), preview, cx).on_click(cx.listener(|this, _, _, cx| {
                            if !this.md_preview {
                                this.toggle_md(cx);
                            }
                        })))
                        .child(seg("cv-md-source", t("code.source"), !preview, cx).on_click(cx.listener(|this, _, _, cx| {
                            if this.md_preview {
                                this.toggle_md(cx);
                            }
                        }))),
                )
            })
            .when(csv, |d| {
                let raw = self.csv_raw;
                d.child(
                    segmented(cx)
                        .child(seg("cv-csv-table", t("code.table"), !raw, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.csv_raw = false;
                            let text = this.text(cx);
                            if let Some(p) = this.path.clone() {
                                this.parse_csv(&text, &p, false);
                            }
                            cx.notify();
                        })))
                        .child(seg("cv-csv-raw", t("code.source"), raw, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.csv_raw = true;
                            this.focus_editor = true;
                            cx.notify();
                        }))),
                )
            })
            .when(image, |d| {
                d.child(icon_button_sized("cv-zoom-out", IconName::Minus, t("code.zoom_out"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                    this.zoom = Some((this.zoom.unwrap_or(1.) / 1.25).max(0.05));
                    cx.notify();
                })))
                .child(btn("cv-zoom-fit", if self.zoom.is_none() { t("code.fit") } else { format!("{}%", (self.zoom.unwrap_or(1.) * 100.).round()) }, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.zoom = if this.zoom.is_none() { Some(1.) } else { None };
                    cx.notify();
                })))
                .child(icon_button_sized("cv-zoom-in", IconName::Plus, t("code.zoom_in"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                    this.zoom = Some((this.zoom.unwrap_or(1.) * 1.25).min(32.));
                    cx.notify();
                })))
            })
            .when_some(stat, |d, (a, r)| {
                d.child(nums(a, r, cx)).child(
                    segmented(cx)
                        .child(seg("cv-file", t("code.file"), !diff_mode, cx).on_click(cx.listener(move |this, _, _, cx| this.open(p1.clone(), false, cx))))
                        .child(seg("cv-diff", t("code.diff"), diff_mode, cx).on_click(cx.listener(move |this, _, _, cx| this.open(p2.clone(), true, cx)))),
                )
            })
            .child(icon_button_sized("cv-ext", IconName::ExternalLink, t("code.open_external"), 28., 14., cx).on_click(move |_, _, cx| crate::ui::system::open(&full, cx)))
            .child(
                col().child(icon_button_sized("cv-more", IconName::Ellipsis, t("code.more"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                    this.more_menu = !this.more_menu;
                    cx.notify();
                }))),
            )
            .into_any_element()
    }

    fn more_menu_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let s = &self.settings;
        let check = |id: &'static str, label: String, on: bool, kbd_hint: Option<&'static str>, cx: &mut Context<Self>| menu_row(id, None, label, kbd_hint.map(|k| kbd(k, cx).into_any_element()), on, cx);
        let mut items = vec![
            check("cm-wrap", t("code.word_wrap"), s.word_wrap, Some("Alt Z"), cx).on_click(cx.listener(|this, _, w, cx| this.change_settings(|s| s.word_wrap = !s.word_wrap, w, cx))).into_any_element(),
            check("cm-final", t("code.final_newline"), s.insert_final_newline, None, cx).on_click(cx.listener(|this, _, w, cx| this.change_settings(|s| s.insert_final_newline = !s.insert_final_newline, w, cx))).into_any_element(),
            menu_label(t("code.eol"), cx),
        ];
        for (id, label, v) in [("cm-eol-auto", t("code.eol_auto"), EolPref::Auto), ("cm-eol-lf", "LF".to_string(), EolPref::Lf), ("cm-eol-crlf", "CRLF".to_string(), EolPref::Crlf)] {
            items.push(check(id, label, s.eol == v, None, cx).on_click(cx.listener(move |this, _, w, cx| this.change_settings(move |s| s.eol = v, w, cx))).into_any_element());
        }
        items.push(menu_sep(cx));
        items.push(check("cm-format", t("code.format_on_save"), s.format_on_save, None, cx).on_click(cx.listener(|this, _, w, cx| this.change_settings(|s| s.format_on_save = !s.format_on_save, w, cx))).into_any_element());
        items.push(menu_row("cm-formatter", None, t("code.formatter"), None, false, cx).on_click(cx.listener(|this, _, w, cx| this.open_formatter(w, cx))).into_any_element());
        items.push(menu_sep(cx));
        items.push(menu_row("cm-copy-path", None, t("code.copy_path"), None, false, cx).on_click(cx.listener(|this, _, _, cx| {
            this.more_menu = false;
            this.copy_path(None, false, cx);
            cx.notify();
        })).into_any_element());
        items.push(menu_row("cm-copy-rel", None, t("code.copy_relative_path"), None, false, cx).on_click(cx.listener(|this, _, _, cx| {
            this.more_menu = false;
            this.copy_path(None, true, cx);
            cx.notify();
        })).into_any_element());
        items.push(menu_row("cm-reveal", None, t(reveal_key()), None, false, cx).on_click(cx.listener(|this, _, _, cx| {
            this.more_menu = false;
            if let Some(p) = &this.path {
                crate::ui::system::reveal(&this.root.join(p), cx);
            }
            cx.notify();
        })).into_any_element());
        div()
            .absolute()
            .top(px(BAR_H - 4.))
            .right(px(12.))
            .child(menu_w(
                items,
                240.,
                cx.listener(|this, _, _, cx| {
                    this.more_menu = false;
                    cx.notify();
                }),
                cx,
            ))
            .into_any_element()
    }

    fn banner_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.banner.as_ref()?;
        let p = pal(cx);
        let comparing = self.compare.is_some();
        Some(
            row()
                .h(px(40.))
                .flex_none()
                .px(px(16.))
                .gap(px(8.))
                .bg(p.st_wait_soft)
                .border_b_1()
                .border_color(p.sheet_line)
                .child(ico(IconName::TriangleAlert, 14., p.st_wait_text))
                .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.st_wait_text).child(t("code.changed_on_disk")))
                .child(btn("cv-cmp", if comparing { t("code.hide_compare") } else { t("code.compare") }, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.banner_action(0, cx))))
                .child(btn("cv-reload", t("code.reload"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.banner_action(1, cx))))
                .child(btn("cv-keep", t("code.keep"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.banner_action(2, cx))))
                .child(btn("cv-overwrite", t("code.overwrite"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.banner_action(3, cx))))
                .into_any_element(),
        )
    }

    fn status_bar(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let pos = self.editor.read(cx).cursor_position();
        let eol = match self.doc.as_ref().and_then(|d| d.eol) {
            Some("\r\n") => "CRLF".to_string(),
            Some(_) => "LF".to_string(),
            None => match self.settings.eol {
                EolPref::Lf => "LF".into(),
                EolPref::Crlf => "CRLF".into(),
                EolPref::Auto => files::default_eol(EolPref::Auto, self.path.as_deref().unwrap_or("")).replace("\r\n", "CRLF").replace('\n', "LF"),
            },
        };
        let blame = self.blame.as_ref().and_then(|(_, _, b)| b.clone()).filter(|_| !self.dirty);
        let blame_el = blame.map(|b| {
            let text = if b.uncommitted { t("code.blame_uncommitted") } else { format!("{}, {}", b.author, cosmo_core::model::ago(b.time)) };
            let tip = if b.uncommitted { String::new() } else { format!("{} \u{b7} {}", &b.sha[..b.sha.len().min(8)], b.summary) };
            let sha = b.sha.clone();
            div()
                .id("cv-blame")
                .flex()
                .flex_row()
                .items_center()
                .gap(px(4.))
                .min_w_0()
                .cursor_pointer()
                .hover(|s| s.text_color(p.fg))
                .child(ico(IconName::GitCommitHorizontal, 12., p.fg4))
                .child(div().truncate().child(text))
                .when(!tip.is_empty(), |d| d.tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.write_to_clipboard(ClipboardItem::new_string(sha.clone()));
                    this.state.update(cx, |s, cx| {
                        s.toast(t("code.sha_copied"), false);
                        cx.notify();
                    });
                }))
        });
        let wrap = self.settings.word_wrap;
        row()
            .h(px(24.))
            .flex_none()
            .px(px(12.))
            .gap(px(14.))
            .border_t_1()
            .border_color(p.sheet_line)
            .text_size(px(11.))
            .text_color(p.fg3)
            .whitespace_nowrap()
            .child(div().flex_1().min_w_0().flex().children(blame_el))
            .when(self.paused, |d| d.child(div().text_color(p.st_wait_text).child(t("code.autosave_paused"))))
            .child(div().child(tf("code.ln_col", &[("ln", &(pos.line + 1).to_string()), ("col", &(pos.character + 1).to_string())])))
            .child(div().child(eol))
            .child(div().id("cv-wrap").cursor_pointer().hover(|s| s.text_color(p.fg)).when(wrap, |d| d.text_color(p.fg2)).child(t("code.wrap")).on_click(cx.listener(|this, _, w, cx| this.change_settings(|s| s.word_wrap = !s.word_wrap, w, cx))))
            .into_any_element()
    }

    fn editor_view(&self) -> AnyElement {
        let readonly = self.doc.as_ref().is_some_and(|d| d.unreadable || d.large);
        div()
            .flex_1()
            .min_h_0()
            .child(
                Editor::new(&self.editor)
                    .bordered(false)
                    .readonly(readonly)
                    .font_family(crate::fonts::MONO)
                    .text_size(px(12.5))
                    .size_full()
                    .context_menu(|menu, _, _| {
                        menu.menu(t("code.send_selection"), Box::new(ed::SendSelection))
                            .separator()
                            .menu(t("code.cut"), Box::new(Cut))
                            .menu(t("code.copy"), Box::new(CopyText))
                            .menu(t("code.paste"), Box::new(Paste))
                            .menu(t("code.select_all"), Box::new(SelectAll))
                            .separator()
                            .menu(t("code.find_in_files"), Box::new(ed::FindInFiles))
                            .menu(t("code.copy_path"), Box::new(ed::CopyPath))
                            .menu(t("code.copy_relative_path"), Box::new(ed::CopyRelativePath))
                            .menu(t(reveal_key()), Box::new(ed::RevealFile))
                    }),
            )
            .into_any_element()
    }

    /// Change the table's records (table edits): the new text goes
    /// into the editor and saves like typing.
    fn csv_apply(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut CsvDoc) -> bool) {
        let Some(doc) = self.csv_doc.as_mut() else { return };
        if !f(doc) {
            return;
        }
        let text = doc.serialize();
        let rows = doc.values();
        let order = match self.csv_sort {
            Some((c, d)) => viewers::sorted_order(&rows, c, d),
            None => (0..rows.len()).collect(),
        };
        self.csv = Some(CsvTable { rows, more: false, order });
        self.apply = Some(Apply { text, keep_cursor: true });
        self.edited(cx);
    }

    fn csv_start_edit(&mut self, row: usize, col: usize, initial: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if self.csv_doc.is_none() {
            return;
        }
        self.csv_commit(cx);
        let value = initial.unwrap_or_else(|| self.csv_doc.as_ref().and_then(|d| d.rows.get(row)).and_then(|r| r.cells.get(col)).cloned().unwrap_or_default());
        let input = cx.new(|cx| InputState::new(window, cx).default_value(value));
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, window, cx| match ev {
            InputEvent::PressEnter { .. } => {
                let at = this.csv_edit.as_ref().map(|e| (e.row, e.col));
                this.csv_commit(cx);
                if let Some((r, c)) = at {
                    this.csv_sel = Some((r, c));
                    this.csv_move(1, 0);
                }
                window.focus(&this.focus, cx);
                cx.notify();
            }
            InputEvent::Blur => this.csv_commit(cx),
            _ => {}
        });
        let h = input.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        input.update(cx, |i, cx| {
            let n = i.value().len();
            i.set_selected_range(n..n, cx);
        });
        self.csv_sel = Some((row, col));
        self.csv_edit = Some(CsvEdit { row, col, input, _sub: sub });
        cx.notify();
    }

    fn csv_commit(&mut self, cx: &mut Context<Self>) {
        let Some(e) = self.csv_edit.take() else { return };
        let v = e.input.read(cx).value().to_string();
        self.csv_apply(cx, |d| d.set_cell(e.row, e.col, &v));
        cx.notify();
    }

    fn close_csv_menus(&mut self, _: &MouseDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        self.csv_menu = None;
        self.csv_delim_menu = false;
        cx.notify();
    }

    /// Move the picked cell by rows (in the order shown) and columns.
    fn csv_move(&mut self, dr: isize, dc: isize) {
        let (Some((r, c)), Some(t)) = (self.csv_sel, &self.csv) else { return };
        let cols = t.rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
        let pos = t.order.iter().position(|x| *x == r).unwrap_or(0) as isize;
        let pos = (pos + dr).clamp(0, t.order.len().saturating_sub(1) as isize) as usize;
        let c = (c as isize + dc).clamp(0, cols as isize - 1) as usize;
        self.csv_sel = t.order.get(pos).map(|r| (*r, c));
    }

    /// The table's keys when it has the focus: arrows and Tab move, Enter
    /// or F2 edits, typing replaces, Delete clears (grid keyboard).
    fn csv_key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.kind != DocKind::Csv || self.csv_doc.is_none() || self.csv_raw || self.diff_mode {
            return false;
        }
        if self.csv_edit.is_some() {
            if ev.keystroke.key.as_str() == "escape" {
                self.csv_edit = None;
                window.focus(&self.focus, cx);
                cx.notify();
                return true;
            }
            return false;
        }
        if !self.focus.is_focused(window) {
            return false;
        }
        let Some((r, c)) = self.csv_sel else { return false };
        let m = &ev.keystroke.modifiers;
        if m.control || m.platform || m.alt {
            return false;
        }
        match ev.keystroke.key.as_str() {
            "up" => self.csv_move(-1, 0),
            "down" => self.csv_move(1, 0),
            "left" => self.csv_move(0, -1),
            "right" => self.csv_move(0, 1),
            "tab" => self.csv_move(0, if m.shift { -1 } else { 1 }),
            "enter" | "f2" => self.csv_start_edit(r, c, None, window, cx),
            "delete" | "backspace" => self.csv_apply(cx, |d| d.set_cell(r, c, "")),
            _ => match ev.keystroke.key_char.as_deref() {
                Some(ch) if !ch.is_empty() && !ch.chars().any(char::is_control) => self.csv_start_edit(r, c, Some(ch.to_string()), window, cx),
                _ => return false,
            },
        }
        cx.notify();
        true
    }

    fn csv_view(&self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(table) = &self.csv else { return div().into_any_element() };
        let cols = table.rows.iter().map(Vec::len).max().unwrap_or(0);
        let w = 160.;
        let order = table.order.clone();
        let rows = table.rows.clone();
        let header = rows.first().cloned().unwrap_or_default();
        let large = self.doc.as_ref().is_some_and(|d| d.large);
        let editable = self.csv_doc.is_some();
        let delim = self.csv_delim;
        let sel = self.csv_sel;
        let edit = self.csv_edit.as_ref().map(|e| (e.row, e.col, e.input.clone()));
        let this = cx.entity().downgrade();
        // One cell: picked with a click, edited with a double click.
        let cell = move |r: usize, c: usize, value: String, head: bool, cx: &App| -> AnyElement {
            let p = pal(cx);
            let picked = sel == Some((r, c));
            if let Some((_, _, input)) = edit.as_ref().filter(|(er, ec, _)| *er == r && *ec == c) {
                return div().w(px(w)).flex_none().h_full().px(px(4.)).flex().items_center().border_1().border_color(p.accent).bg(p.sheet).child(div().flex_1().min_w_0().child(gpui_kit::component::Sizable::small(Input::new(input).appearance(false)))).into_any_element();
            }
            let this = this.clone();
            div()
                .id(SharedString::from(format!("csv-c-{r}-{c}")))
                .w(px(w))
                .flex_none()
                .h_full()
                .px(px(8.))
                .flex()
                .items_center()
                .border_r_1()
                .border_color(p.sheet_line)
                .text_size(px(12.))
                .when(head, |d| d.font_weight(FontWeight::SEMIBOLD).text_color(p.fg))
                .when(!head, |d| d.text_color(p.fg2))
                .when(picked, |d| d.border_1().border_color(p.accent).bg(crate::theme::alpha(p.accent, 0.08)))
                .child(div().flex_1().min_w_0().truncate().child(value.replace('\n', " ")))
                .on_click(move |ev: &ClickEvent, window, cx| {
                    let double = ev.click_count() > 1;
                    let _ = this.update(cx, |v, cx| {
                        v.csv_commit(cx);
                        v.csv_sel = Some((r, c));
                        v.csv_menu = None;
                        if double && editable {
                            v.csv_start_edit(r, c, None, window, cx);
                        } else {
                            window.focus(&v.focus, cx);
                        }
                        cx.notify();
                    });
                })
                .into_any_element()
        };
        let cell = std::rc::Rc::new(cell);
        let mut head = row().h(px(30.)).flex_none().bg(p.bg_sunk).border_b_1().border_color(p.sheet_line).child(div().w(px(48.)).flex_none());
        for c in 0..cols {
            head = head.child(cell(0, c, header.get(c).cloned().unwrap_or_default(), true, cx));
        }
        let body_rows = order.len().saturating_sub(1);
        let body_cell = cell.clone();
        let list = uniform_list("csv-rows", body_rows, move |range, _window, cx| {
            let p = pal(cx);
            range
                .map(|i| {
                    let ri = order[i + 1];
                    let r = &rows[ri];
                    let mut line = row().h(px(26.)).border_b_1().border_color(p.sheet_line).child(div().w(px(48.)).flex_none().px(px(8.)).text_right().text_size(px(11.)).text_color(p.fg4).child((i + 1).to_string()));
                    for c in 0..cols {
                        line = line.child(body_cell(ri, c, r.get(c).cloned().unwrap_or_default(), false, cx));
                    }
                    line.into_any_element()
                })
                .collect()
        })
        .flex_1()
        .min_w(px(48. + cols as f32 * w));
        let mut items = vec![];
        for d in Delimiter::ALL {
            items.push(menu_row(SharedString::from(format!("csv-d-{}", d.key())), None, t(d.key()), None, d == delim, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.csv_delim = d;
                this.csv_delim_menu = false;
                let text = match &this.doc {
                    Some(doc) if doc.large => doc.disk.clone(),
                    _ => this.text(cx),
                };
                let large = this.doc.as_ref().is_some_and(|d| d.large);
                if let Some(p) = this.path.clone() {
                    this.parse_csv(&text, &p, large);
                }
                cx.notify();
            })).into_any_element());
        }
        let (sr, sc) = sel.unwrap_or((0, 0));
        let menu_item = |id: &'static str, key: &'static str, enabled: bool, cx: &mut Context<Self>, f: fn(&mut Self, usize, usize, &mut Context<Self>)| {
            menu_row(id, None, t(key), None, false, cx)
                .when(!enabled, |d| d.opacity(0.45))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.csv_menu = None;
                    if enabled {
                        f(this, sr, sc, cx);
                    }
                    cx.notify();
                }))
                .into_any_element()
        };
        let menu_items: Vec<AnyElement> = match self.csv_menu {
            Some(CsvMenu::Rows) => vec![
                menu_item("csv-row-above", "csv.insert_row_above", editable, cx, |v, r, _, cx| {
                    // Rows go below the header.
                    v.csv_apply(cx, |d| {
                        d.insert_row(r.max(1));
                        true
                    })
                }),
                menu_item("csv-row-below", "csv.insert_row_below", editable, cx, |v, r, _, cx| {
                    v.csv_apply(cx, |d| {
                        d.insert_row(r + 1);
                        true
                    })
                }),
                menu_item("csv-row-delete", "csv.delete_row", editable && sel.is_some_and(|(r, _)| r > 0), cx, |v, r, _, cx| {
                    v.csv_sel = None;
                    v.csv_apply(cx, |d| d.delete_row(r))
                }),
            ],
            Some(CsvMenu::Columns) => vec![
                menu_item("csv-col-before", "csv.insert_column_before", editable, cx, |v, _, c, cx| {
                    let label = tf("csv.new_column", &[("n", &(v.csv_doc.as_ref().map_or(0, |d| d.columns()) + 1).to_string())]);
                    v.csv_apply(cx, |d| {
                        d.insert_column(c, &label);
                        true
                    })
                }),
                menu_item("csv-col-after", "csv.insert_column_after", editable, cx, |v, _, c, cx| {
                    let n = v.csv_doc.as_ref().map_or(0, |d| d.columns());
                    let label = tf("csv.new_column", &[("n", &(n + 1).to_string())]);
                    v.csv_apply(cx, |d| {
                        d.insert_column((c + 1).min(n), &label);
                        true
                    })
                }),
                menu_item("csv-col-left", "csv.move_column_left", editable && sc > 0, cx, |v, r, c, cx| {
                    v.csv_apply(cx, |d| d.move_column(c, c - 1));
                    v.csv_sel = Some((r, c - 1));
                }),
                menu_item("csv-col-right", "csv.move_column_right", editable && sc + 1 < cols, cx, |v, r, c, cx| {
                    v.csv_apply(cx, |d| d.move_column(c, c + 1));
                    v.csv_sel = Some((r, c + 1));
                }),
                menu_item("csv-col-delete", "csv.delete_column", editable && sel.is_some(), cx, |v, _, c, cx| {
                    v.csv_sel = None;
                    v.csv_apply(cx, |d| d.delete_column(c))
                }),
            ],
            Some(CsvMenu::Sort) => {
                // Sort the view only: the file keeps its order.
                vec![
                    menu_item("csv-sort-asc", "csv.sort_ascending", true, cx, |v, _, c, _| {
                        v.csv_sort = Some((c, false));
                        if let Some(t) = v.csv.as_mut() {
                            t.order = viewers::sorted_order(&t.rows, c, false);
                        }
                    }),
                    menu_item("csv-sort-desc", "csv.sort_descending", true, cx, |v, _, c, _| {
                        v.csv_sort = Some((c, true));
                        if let Some(t) = v.csv.as_mut() {
                            t.order = viewers::sorted_order(&t.rows, c, true);
                        }
                    }),
                    menu_item("csv-sort-none", "csv.original_order", self.csv_sort.is_some(), cx, |v, _, _, _| {
                        v.csv_sort = None;
                        if let Some(t) = v.csv.as_mut() {
                            t.order = (0..t.rows.len()).collect();
                        }
                    }),
                ]
            }
            None => vec![],
        };
        let menu_btn = |id: &'static str, key: &'static str, which: CsvMenu, cx: &mut Context<Self>| {
            col()
                .child(btn(id, t(key), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.csv_commit(cx);
                    this.csv_menu = if this.csv_menu == Some(which) { None } else { Some(which) };
                    this.csv_delim_menu = false;
                    cx.notify();
                })))
                .into_any_element()
        };
        let open = self.csv_menu;
        let mut rows_btn = menu_btn("csv-rows-menu", "csv.rows", CsvMenu::Rows, cx);
        let mut cols_btn = menu_btn("csv-cols-menu", "csv.columns", CsvMenu::Columns, cx);
        let mut sort_btn = menu_btn("csv-sort-menu", "csv.sort", CsvMenu::Sort, cx);
        if let Some(which) = open {
            let m = menu_w(menu_items, 220., cx.listener(Self::close_csv_menus), cx).into_any_element();
            let wrap = |b: AnyElement, m: AnyElement| col().child(b).child(m).into_any_element();
            match which {
                CsvMenu::Rows => rows_btn = wrap(rows_btn, m),
                CsvMenu::Columns => cols_btn = wrap(cols_btn, m),
                CsvMenu::Sort => sort_btn = wrap(sort_btn, m),
            }
        }
        let sel_label = sel.map(|(r, c)| tf("csv.cell", &[("row", &r.to_string()), ("column", &(c + 1).to_string())]));
        let toolbar = row()
            .h(px(36.))
            .flex_none()
            .px(px(12.))
            .gap(px(6.))
            .border_b_1()
            .border_color(p.sheet_line)
            .text_size(px(12.))
            .text_color(p.fg3)
            .when(editable, |d| {
                d.child(btn("csv-edit-cell", t("csv.edit_cell"), Btn::Ghost, true, cx).when(sel.is_none(), |b| b.opacity(0.45)).on_click(cx.listener(|this, _, window, cx| {
                    if let Some((r, c)) = this.csv_sel {
                        this.csv_start_edit(r, c, None, window, cx);
                    }
                })))
                .child(rows_btn)
                .child(cols_btn)
            })
            .child(sort_btn)
            .child(div().w(px(1.)).h(px(16.)).mx(px(4.)).bg(p.sheet_line))
            .child(div().child(t("code.delimiter")))
            .child(col().child(dropdown("csv-delim", t(delim.key()), None, cx).on_click(cx.listener(|this, _, _, cx| {
                this.csv_delim_menu = !this.csv_delim_menu;
                this.csv_menu = None;
                cx.notify();
            }))).when(self.csv_delim_menu, |d| d.child(menu_w(items, 160., cx.listener(Self::close_csv_menus), cx))))
            .child(div().flex_1())
            .children(sel_label.map(|l| div().text_color(p.fg4).child(l)))
            .when(self.csv_sort.is_some(), |d| d.child(div().text_color(p.fg4).child(t("csv.inspection_only"))))
            .when(large || table.more, |d| d.child(div().child(tf("code.csv_preview", &[("n", &viewers::CSV_PREVIEW_ROWS.to_string())]))));
        let _ = window;
        col()
            .flex_1()
            .min_h_0()
            .child(toolbar)
            .child(div().id("csv-scroll").flex_1().min_h_0().overflow_x_scroll().child(col().h_full().min_w(px(48. + cols as f32 * w)).child(head).child(list)))
            .into_any_element()
    }

    /// A PDF as its text, page by page (see `editor::pdf`).
    fn pdf_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let full = self.path.as_ref().map(|r| self.root.join(r));
        let open_btn = |cx: &mut Context<Self>| {
            let full = full.clone();
            btn_icon("pdf-open", IconName::ExternalLink, t("pdf.open_viewer"), Btn::Primary, true, cx).on_click(move |_, _, cx| {
                if let Some(f) = &full {
                    crate::ui::system::open(f, cx);
                }
            })
        };
        let pages = match &self.pdf {
            None => return div().flex_1().into_any_element(),
            Some(Err(e)) => {
                let key = match e {
                    PdfError::NotPdf => "pdf.not_pdf",
                    PdfError::Encrypted => "pdf.encrypted",
                };
                return empty(IconName::File, t(key), t("pdf.use_viewer"), cx).child(open_btn(cx)).into_any_element();
            }
            Some(Ok(pages)) => pages,
        };
        let has_text = pages.iter().any(|t| !t.trim().is_empty());
        let note = row()
            .flex_none()
            .px(px(16.))
            .py(px(8.))
            .gap(px(10.))
            .bg(p.bg_sunk)
            .border_b_1()
            .border_color(p.sheet_line)
            .text_size(px(12.))
            .text_color(p.fg2)
            .child(ico(IconName::Info, 14., p.t_blue))
            .child(div().flex_1().child(tf("pdf.text_only", &[("n", &pages.len().to_string())])))
            .child(open_btn(cx));
        if !has_text {
            return col().flex_1().min_h_0().child(note).child(empty(IconName::File, t("pdf.no_text"), t("pdf.use_viewer"), cx)).into_any_element();
        }
        let mut list = col().w_full().max_w(px(900.)).mx_auto().px(px(24.)).py(px(16.)).gap(px(16.));
        for (i, text) in pages.iter().enumerate() {
            list = list.child(
                col()
                    .gap(px(8.))
                    .child(div().text_size(px(11.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg4).child(tf("pdf.page", &[("n", &(i + 1).to_string())])))
                    .child(div().p(px(16.)).rounded(px(8.)).border_1().border_color(p.sheet_line).bg(p.sheet).text_size(px(13.)).line_height(px(20.)).text_color(p.fg).child(selectable(SharedString::from(format!("pdf-page-{i}")), if text.trim().is_empty() { t("pdf.empty_page") } else { text.clone() }, cx))),
            );
        }
        col().flex_1().min_h_0().child(note).child(div().id("pdf-pages").flex_1().min_h_0().overflow_y_scrollbar().bg(p.bg_sunk).child(list)).into_any_element()
    }

    fn body(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if self.path.is_none() {
            return empty(IconName::FileCode, t("code.pick"), t("code.pick_hint"), cx).into_any_element();
        }
        if self.diff_mode {
            return super::chat::diff_list("cv-diffs", &self.diff);
        }
        if let Some(d) = &self.compare {
            return super::chat::diff_list("cv-compare", d);
        }
        if self.doc.as_ref().is_some_and(|d| d.unreadable) {
            return empty(IconName::File, t("code.unreadable"), "", cx).into_any_element();
        }
        match self.kind {
            DocKind::Image => match &self.image {
                Some((img, size)) => viewers::image_view(img, self.zoom, *size, cx),
                None => div().flex_1().into_any_element(),
            },
            DocKind::Mermaid if self.md_preview && self.image.is_some() => match &self.image {
                Some((img, size)) => viewers::image_view(img, self.zoom, *size, cx),
                None => div().flex_1().into_any_element(),
            },
            DocKind::Markdown if self.md_preview => match &self.md {
                Some(md) => {
                    let has_front = self.doc.as_ref().is_some_and(|d| viewers::front_matter_len(&d.disk).is_some());
                    let md2 = md.clone();
                    let toc = self.toc.clone();
                    let view = viewers::markdown_view(
                        md,
                        &self.toc,
                        move |i, _, cx| {
                            if let Some(h) = toc.get(i) {
                                md2.update(cx, |m, cx| {
                                    if let Some(r) = m.rendered_text().range_for_source(h.range.clone()) {
                                        let _ = m.reveal_range(r.start..r.start, cx);
                                    }
                                });
                            }
                        },
                        cx,
                    );
                    let front = self.md_front;
                    col()
                        .flex_1()
                        .min_h_0()
                        .when(has_front, |d| {
                            d.child(row().h(px(28.)).flex_none().px(px(16.)).gap(px(6.)).text_size(px(12.)).text_color(p.fg3).child(div().flex_1()).child(btn("cv-front", if front { t("code.hide_front_matter") } else { t("code.show_front_matter") }, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                                this.md_front = !this.md_front;
                                let text = this.text(cx);
                                this.set_markdown(&text, cx);
                                cx.notify();
                            }))))
                        })
                        .child(div().flex_1().min_h_0().child(view))
                        .into_any_element()
                }
                None => div().flex_1().into_any_element(),
            },
            DocKind::Csv if !self.csv_raw || self.doc.as_ref().is_some_and(|d| d.large) => self.csv_view(window, cx),
            DocKind::Notebook => match &self.nb {
                Some((nb, _)) => div().flex_1().min_h_0().child(nb.clone()).into_any_element(),
                None => div().flex_1().into_any_element(),
            },
            DocKind::Pdf => self.pdf_view(cx),
            _ => {
                let _ = window;
                self.editor_view()
            }
        }
    }

    fn selection_box(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let (a, b) = self.sel?;
        let path = self.path.clone()?;
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        // Under the selection when the editor knows where it is.
        let anchor = {
            let e = self.editor.read(cx);
            let t = e.text();
            let n = t.lines_len();
            if n == 0 {
                None
            } else {
                let end = t.line_end_offset((b as usize - 1).min(n - 1));
                let start = t.line_start_offset((b as usize - 1).min(n - 1));
                e.range_to_bounds(&(start..end)).map(|r| point(r.left().max(px(300.)), r.bottom() + px(6.)))
            }
        };
        let run = self.target.as_ref().or(self.run_id.as_ref()).and_then(|id| self.state.read(cx).run(id)).cloned();
        let agent = run.as_ref().map(|r| r.agent.label().split_whitespace().next().unwrap_or("").to_string()).unwrap_or_default();
        let glyph = run.as_ref().map(|r| agent_glyph(r.agent, 14., cx));
        let focused = is_focused(&self.note, window, cx);
        let range = if a == b { a.to_string() } else { format!("{a}-{b}") };
        let main = hit("send-main")
            .h(px(24.))
            .pl(px(8.))
            .pr(px(10.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(6.))
            .rounded_l(px(6.))
            .bg(p.accent)
            .text_color(p.accent_fg)
            .text_size(px(12.))
            .font_weight(FontWeight::SEMIBOLD)
            .cursor_pointer()
            .hover(|s| s.bg(p.accent_hover))
            .children(glyph)
            .child(if run.is_some() { tf("code.send_to", &[("agent", &agent)]) } else { t("code.send_to_label") })
            .child(div().opacity(0.75).font_weight(FontWeight::MEDIUM).child("\u{21b5}"))
            .on_click(cx.listener(|this, _, window, cx| this.send_default(window, cx)));
        let more = hit("send-more")
            .h(px(24.))
            .w(px(24.))
            .ml(px(1.))
            .flex()
            .items_center()
            .justify_center()
            .rounded_r(px(6.))
            .bg(p.accent)
            .text_color(p.accent_fg)
            .cursor_pointer()
            .hover(|s| s.bg(p.accent_hover))
            .child(icon(IconName::ChevronDown).size(px(12.)))
            .on_click(cx.listener(|this, _, _, cx| {
                this.send_menu = !this.send_menu;
                cx.notify();
            }));
        let boxed = col()
            .w(px(360.))
            .p(px(10.))
            .bg(p.raised)
            .rounded(px(10.))
            .shadow(p.pop_shadow())
            .occlude()
            .child(
                row()
                    .gap(px(8.))
                    .mb(px(8.))
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .child(ico(IconName::FileText, 12., p.fg3))
                    .child(div().font_family(crate::fonts::MONO).text_size(px(11.)).child(format!("{name} \u{b7} {range}")))
                    .child(div().flex_1())
                    .child(kbd("Esc", cx)),
            )
            .child(text_field(&self.note, focused, cx))
            .child(row().mt(px(8.)).child(main).child(col().child(more).when(self.send_menu, |d| d.child(self.send_menu_view(cx)))));
        let boxed = crate::ui::motion::enter(boxed, "note-box-in", 0., 4., crate::ui::motion::QUICK);
        crate::ui::webview::note_cover();
        Some(match anchor {
            Some(pos) => deferred(anchored().position(pos).snap_to_window_with_margin(px(8.)).child(boxed)).with_priority(1).into_any_element(),
            None => div().absolute().bottom(px(36.)).left(px(300.)).child(boxed).into_any_element(),
        })
    }

    fn send_menu_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let current = self.target.clone().or_else(|| self.run_id.clone()).unwrap_or_default();
        let runs: Vec<_> = self.state.read(cx).runs.iter().filter(|r| r.state.is_live()).cloned().collect();
        let crews = self.state.read(cx).ws.as_ref().map(|w| cosmo_core::crew::load(&w.store)).unwrap_or_default();
        crate::ui::note_crews(&crews);
        let mut items = vec![menu_label(t("code.send_to_label"), cx)];
        for r in runs {
            let id = r.id.clone();
            let trail = row().gap(px(8.)).child(agent_glyph(r.agent, 14., cx)).into_any_element();
            items.push(
                menu_row(SharedString::from(format!("to-{}", r.id)), Some(status_dot(Status::of_run(&r), cx).into_any_element()), r.title.clone(), Some(trail), r.id == current, cx)
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.target = Some(id.clone());
                        this.send_menu = false;
                        this.send_to_run(id.clone(), window, cx);
                    }))
                    .into_any_element(),
            );
        }
        for c in crews {
            let id = c.id.clone();
            items.push(
                menu_row(SharedString::from(format!("to-crew-{}", c.id)), Some(crew_glyph(c.badge(), 14., cx)), c.name.clone(), None, false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| this.send_to_crew(id.clone(), window, cx)))
                    .into_any_element(),
            );
        }
        items.push(menu_sep(cx));
        items.push(
            menu_row("to-new", Some(ico(IconName::Plus, 14., p.fg3).into_any_element()), t("task.new"), Some(kbd("Ctrl N", cx).into_any_element()), false, cx)
                .on_click(cx.listener(|this, _, window, cx| this.send_to_new_task(window, cx)))
                .into_any_element(),
        );
        menu_w(
            items,
            260.,
            cx.listener(|this, _, _, cx| {
                this.send_menu = false;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    fn formatter_dialog(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (cmd, inc) = self.formatter.as_ref()?;
        let p = pal(cx);
        let size = window.viewport_size();
        let (fc, fi) = (is_focused(cmd, window, cx), is_focused(inc, window, cx));
        crate::ui::webview::note_cover();
        Some(
            deferred(
                anchored().position(point(px(0.), px(0.))).child(crate::ui::motion::fade_in(
                    div()
                        .w(size.width)
                        .h(size.height)
                        .bg(p.scrim)
                        .flex()
                        .flex_col()
                        .items_center()
                        .occlude()
                        .child(crate::ui::motion::enter(
                            modal(cx)
                                .id("formatter-dialog")
                                .mt(px(120.))
                                .w(px(520.))
                                .p(px(20.))
                                .gap(px(12.))
                                .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("code.formatter_title")))
                                .child(div().text_size(px(12.)).text_color(p.fg3).child(t("code.formatter_hint")))
                                .child(field(t("code.formatter_command"), text_field(cmd, fc, cx), cx))
                                .child(field(t("code.formatter_include"), text_field(inc, fi, cx), cx))
                                .child(
                                    row()
                                        .gap(px(8.))
                                        .child(div().flex_1())
                                        .child(btn("fmt-cancel", t("common.cancel"), Btn::Ghost, false, cx).on_click(cx.listener(|this, _, _, cx| {
                                            this.formatter = None;
                                            cx.notify();
                                        })))
                                        .child(btn("fmt-save", t("code.formatter_save"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, w, cx| this.save_formatter(w, cx)))),
                                ),
                            "formatter-in",
                            0.,
                            8.,
                            crate::ui::motion::SLOW,
                        )),
                    "formatter-scrim-in",
                    crate::ui::motion::QUICK,
                )),
            )
            .with_priority(2)
            .into_any_element(),
        )
    }
}

/// What a file loads as.
pub(crate) enum Loaded {
    Text(String),
    Image(Arc<Image>, Option<(u32, u32)>),
    Pdf(Result<Vec<String>, PdfError>),
    None,
}

enum Saved {
    Conflict(String),
    Written { lf: String, typed: String, notice: Option<String>, eol: &'static str },
}

/// A text file: LF text, its line ending, whether it had a BOM. `None`:
/// missing, binary or too large.
fn read_text(root: &std::path::Path, rel: &str) -> Option<(String, Option<&'static str>, bool)> {
    let path = root.join(rel);
    if std::fs::metadata(&path).ok()?.len() > MAX_TEXT {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return None;
    }
    let raw = String::from_utf8_lossy(&bytes);
    let bom = raw.starts_with('\u{feff}');
    let raw = raw.trim_start_matches('\u{feff}');
    Some((raw.replace("\r\n", "\n"), files::detect_eol(raw), bom))
}

fn load(root: &std::path::Path, rel: &str, kind: DocKind) -> (Doc, Loaded) {
    let mut doc = Doc { path: rel.to_string(), disk: String::new(), eol: None, bom: false, unreadable: false, large: false };
    if kind == DocKind::Pdf {
        let path = root.join(rel);
        if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(u64::MAX) > pdf::MAX_PDF {
            doc.unreadable = true;
            return (doc, Loaded::None);
        }
        return match std::fs::read(&path) {
            Ok(bytes) => (doc, Loaded::Pdf(pdf::extract(&bytes))),
            Err(_) => {
                doc.unreadable = true;
                (doc, Loaded::None)
            }
        };
    }
    if kind == DocKind::Image {
        let bytes = std::fs::read(root.join(rel)).unwrap_or_default();
        let fmt = viewers::image_format(rel);
        return match fmt {
            Some(f) if !bytes.is_empty() => {
                let size = viewers::image_size(&bytes);
                (doc, Loaded::Image(Arc::new(Image::from_bytes(f, bytes)), size))
            }
            _ => {
                doc.unreadable = true;
                (doc, Loaded::None)
            }
        };
    }
    match read_text(root, rel) {
        Some((text, eol, bom)) => {
            doc.large = kind == DocKind::Csv && text.len() >= viewers::CSV_PREVIEW_BYTES;
            doc.disk = text.clone();
            doc.eol = eol;
            doc.bom = bom;
            (doc, Loaded::Text(text))
        }
        None => {
            doc.unreadable = true;
            (doc, Loaded::None)
        }
    }
}

/// "Reveal in Finder" on macOS, "Reveal in File Explorer" on Windows,
/// "Open Containing Folder" elsewhere.
pub(crate) fn reveal_key() -> &'static str {
    if cfg!(target_os = "macos") {
        "code.reveal_finder"
    } else if cfg!(windows) {
        "code.reveal_explorer"
    } else {
        "code.reveal_folder"
    }
}

/// Gutter marks for the new file: added lines green, lines that replace
/// removed ones amber.
pub(crate) fn marks_from(diff: &[DiffLine], len: usize) -> Vec<Mark> {
    let mut marks = vec![Mark::None; len];
    let mut removed_run = false;
    for l in diff {
        match l.kind {
            LineKind::Removed => removed_run = true,
            LineKind::Added => {
                if let Some(n) = l.new_no
                    && let Some(m) = marks.get_mut((n as usize).saturating_sub(1))
                {
                    *m = if removed_run { Mark::Modified } else { Mark::Added };
                }
            }
            _ => removed_run = false,
        }
    }
    marks
}

impl Focusable for CodeViewer {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for CodeViewer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        self.apply_pending(window, cx);
        self.want_blame(cx);
        let side = (!self.sent && !self.bare).then(|| match (self.side, &self.search) {
            (Side::Search, Some(s)) => div().id("cv-side").w(px(280.)).h_full().flex_none().border_r_1().border_color(p.sheet_line).child(s.clone()).into_any_element(),
            _ => self.side(window, cx),
        });
        let bar = self.bar(cx);
        let banner = self.banner_view(cx);
        let body = self.body(window, cx);
        let picture = matches!(self.kind, DocKind::Image | DocKind::Notebook | DocKind::Pdf) || (self.kind == DocKind::Mermaid && self.md_preview && self.image.is_some());
        let status = (self.path.is_some() && !self.diff_mode && !picture).then(|| self.status_bar(cx));
        let popup = self.selection_box(window, cx);
        let more = self.more_menu.then(|| self.more_menu_view(cx));
        let quick = self.quick.clone();
        let dialog = self.formatter_dialog(window, cx);
        let tree_menu = self.tree_menu(cx);
        let confirm = self.delete_dialog(window, cx);
        row()
            .id("code-viewer")
            .size_full()
            .bg(p.sheet)
            .track_focus(&self.focus)
            .key_context(ed::CONTEXT)
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| this.key(ev, window, cx)))
            .on_action(cx.listener(Self::quick_action))
            .on_action(cx.listener(Self::find_action))
            .on_action(cx.listener(Self::toggle_wrap))
            .on_action(cx.listener(Self::save_action))
            .on_action(cx.listener(Self::send_action))
            .on_action(cx.listener(Self::copy_path_action))
            .on_action(cx.listener(Self::copy_rel_action))
            .on_action(cx.listener(Self::reveal_action))
            .on_action(cx.listener(Self::md_action))
            .children(side)
            .child(col().flex_1().min_w_0().h_full().relative().child(bar).children(banner).child(div().flex_1().min_h_0().flex().flex_col().child(body)).children(status).children(popup).children(more))
            .children(quick)
            .children(dialog)
            .children(tree_menu)
            .children(confirm)
            // The editor selects its own text: a press here clears the
            // window's text selection (the chat's) and a drag starts none.
            .keep_text_selection("code-keep-selection")
            .on_mouse_down(MouseButton::Left, |_, window, cx| gpui_kit::base::TextSelection::clear(window, cx))
    }
}

#[cfg(test)]
mod tests {
    use super::{Dir, Mark, marks_from};
    use cosmo_core::files::Entry;
    use cosmo_core::git::{DiffLine, LineKind};

    fn dl(kind: LineKind, new_no: Option<u32>) -> DiffLine {
        DiffLine { kind, old_no: None, new_no, text: String::new() }
    }

    #[test]
    fn marks_tell_added_from_modified() {
        let diff = vec![dl(LineKind::Hunk, None), dl(LineKind::Context, Some(1)), dl(LineKind::Removed, None), dl(LineKind::Added, Some(2)), dl(LineKind::Context, Some(3)), dl(LineKind::Added, Some(4))];
        let m = marks_from(&diff, 5);
        assert!(m[1] == Mark::Modified && m[3] == Mark::Added && m[0] == Mark::None);
    }

    #[test]
    fn tree_nests_folders_in_natural_order() {
        let e = |p: &str, dir: bool| Entry { path: p.into(), dir };
        let d = Dir::build(&[e("a", true), e("a/b", true), e("a/b/c.rs", false), e("a/d10.rs", false), e("a/d9.rs", false), e("e.rs", false), e("empty", true)]);
        assert_eq!(d.files, vec!["e.rs".to_string()]);
        assert_eq!(d.dirs.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>(), vec!["a", "empty"]);
        let a = &d.dirs[0].1;
        assert_eq!(a.files, vec!["a/d9.rs".to_string(), "a/d10.rs".to_string()]);
        assert_eq!(a.dirs[0].1.files, vec!["a/b/c.rs".to_string()]);
    }
}
