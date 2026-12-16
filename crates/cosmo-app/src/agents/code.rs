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
use gpui_kit::component::input::{
    Editor, EditorState, GutterDecoration, GutterDecorationCollection, Input, InputEvent, InputState, Position, RopeExt as _,
};
use gpui_kit::component::text::{TextView, TextViewState};
use serde::Serialize;
use crate::agents::changes::status_letter;
use crate::editor::tree::{DragGhost, DraggedEntry};
use gpui_kit::*;
use gpui_kit::assets::IconName;
use std::collections::HashSet;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub enum CodeEvent {
    Close,
    Sent,
}

impl EventEmitter<CodeEvent> for CodeViewer {}

/// Saved after a short idle.
const AUTOSAVE_AFTER: Duration = Duration::from_millis(1000);
/// How often the open file is compared with the disk.
const DISK_POLL: Duration = Duration::from_millis(1500);
/// Text files larger than this are not opened as text.
const MAX_TEXT: u64 = 5 * 1024 * 1024;
/// Listings a save or a git change asks for come at most this often: each
/// one walks the whole folder and runs git over it, and an autosave (and the
/// watcher's git change it causes) would otherwise ask for one every second.
const LIST_EVERY: Duration = Duration::from_secs(2);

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
    /// The name it starts from (a rename's current name).
    pub value: String,
    /// Which one it is (the script's field key).
    pub n: u64,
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

/// The table as drawn. Shared (`Rc`): the grid's virtual list keeps the
/// rows for its frame, and a copy of a whole table per draw would cost as
/// much as the table is large.
pub(crate) struct CsvTable {
    pub rows: Rc<Vec<Vec<String>>>,
    pub more: bool,
    pub order: Rc<Vec<usize>>,
}

/// An image (or a drawn Mermaid file) and its size at 100 %.
type Picture = (Arc<Image>, Option<(u32, u32)>);
/// The tree's right-click menu: the entry (`None`: empty space) and where.
pub(crate) type TreeMenu = (Option<(String, bool)>, Point<Pixels>);
/// The formatter dialog: the command and the include globs it opens with,
/// and which opening it is (its fields' keys).
type FormatterDialog = (String, String, u64);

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
    /// Give the note field the keyboard (a counter: the field takes it
    /// whenever this moves on).
    note_focus: u64,
    focus_editor: bool,
    /// The text may differ from the disk: set by every edit without
    /// looking (comparing would copy the whole text per keystroke); a save
    /// and a change on disk compare exactly ([`CodeViewer::differs`]).
    dirty: bool,
    saving: bool,
    edit_gen: u64,
    /// Autosave is paused (the user kept their edits over a changed disk).
    paused: bool,
    /// The text on disk when it changed under unsaved edits (the banner).
    banner: Option<String>,
    /// Shared with the list that draws them (not copied on every draw).
    compare: Option<std::rc::Rc<[DiffLine]>>,
    diff: std::rc::Rc<[DiffLine]>,
    settings: EditorSettings,
    more_menu: bool,
    formatter: Option<FormatterDialog>,
    formatter_n: u64,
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
    /// The table's rows and columns scroll with scrollbars (kept across draws).
    csv_rows_scroll: UniformListScrollHandle,
    csv_cols_scroll: ScrollHandle,
    /// The table toolbar's open menu (rows, columns, sort).
    csv_menu: Option<CsvMenu>,
    /// A notebook: its editor (made at the next frame, it needs the window)
    /// and its latest text, which is what gets saved.
    nb: Option<(Entity<NotebookView>, Subscription)>,
    nb_text: Option<String>,
    nb_pending: bool,
    /// A PDF's text per page (shared with the pages' list while it draws).
    pdf: Option<Result<Rc<[String]>, PdfError>>,
    /// The PDF's pages as a list that lays out only those on screen (a long
    /// document's every page took a layout each frame).
    pdf_list: ListState,
    // Tree operations.
    pub(crate) menu: Option<TreeMenu>,
    pub(crate) inline: Option<Inline>,
    pub(crate) inline_n: u64,
    pub(crate) confirm_delete: Option<String>,
    // Quick Open and Search.
    quick: Option<Entity<QuickOpenView>>,
    search: Option<Entity<SearchPanel>>,
    pub(crate) side: Side,
    history: Vec<String>,
    // Sending lines.
    sel: Option<(u32, u32)>,
    /// The note typed in the send box (the script's field reports it), and
    /// which box it is (a new one starts empty).
    note: String,
    note_n: u64,
    send_menu: bool,
    target: Option<String>,
    sent: bool,
    pub(crate) focus: FocusHandle,
    pub(crate) git_rev: u64,
    /// The file list and changes are being read (one listing at a time, so
    /// an older one never lands over a newer one).
    lists_loading: bool,
    /// Asked to list again while a listing ran: list once more after it.
    lists_again: bool,
    /// When the last listing ended, and whether a throttled one waits
    /// ([`CodeViewer::load_lists_soon`]).
    lists_at: Option<Instant>,
    lists_pending: bool,
    /// Serializes the plain save made when leaving a file with the next
    /// file's read: a file opened again at once is read after it is written.
    io: Arc<std::sync::Mutex<()>>,
    /// The file alone, without the tree (a tab in `places::tabs`).
    bare: bool,
    _subs: Vec<Subscription>,
}

/// A plain save (no formatting) made when leaving a file: written off the
/// UI thread, only if the disk still has the text the editor started from.
struct PlainSave {
    file: PathBuf,
    known: String,
    bytes: String,
}

impl PlainSave {
    fn write(self) {
        if read_text_at(&self.file).map(|(t, _, _)| t).as_ref() != Some(&self.known) {
            return;
        }
        if let Err(e) = std::fs::write(&self.file, self.bytes) {
            cosmo_core::store::log_warn(&format!("save {}: {e}", self.file.display()));
        }
    }
}

impl CodeViewer {
    pub fn new(state: Entity<AppState>, run_id: Option<String>, root: PathBuf, since: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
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
            cx.subscribe(&editor, |this, _, ev: &InputEvent, cx| match ev {
                InputEvent::Change => this.edited(cx),
                InputEvent::Blur => this.save(false, cx),
                _ => {}
            }),
        ];
        // The tree follows the disk (the workspace watcher's git domain),
        // at most every [`LIST_EVERY`].
        subs.push(cx.observe(&state, |this, state, cx| {
            let rev = state.read(cx).domain(cosmo_core::events::Domain::Git);
            if rev != this.git_rev {
                this.git_rev = rev;
                this.load_lists_soon(cx);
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
            note_focus: 0,
            focus_editor: false,
            dirty: false,
            saving: false,
            edit_gen: 0,
            paused: false,
            banner: None,
            compare: None,
            diff: Vec::new().into(),
            settings,
            more_menu: false,
            formatter: None,
            formatter_n: 0,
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
            csv_rows_scroll: UniformListScrollHandle::new(),
            csv_cols_scroll: ScrollHandle::new(),
            csv_menu: None,
            nb: None,
            nb_text: None,
            nb_pending: false,
            pdf: None,
            pdf_list: ListState::new(0, ListAlignment::Top, px(800.)),
            menu: None,
            inline: None,
            inline_n: 0,
            confirm_delete: None,
            quick: None,
            search: None,
            side: Side::Files,
            history: vec![],
            sel: None,
            note: String::new(),
            note_n: 0,
            send_menu: false,
            target: None,
            sent: false,
            focus: cx.focus_handle(),
            git_rev: 0,
            lists_loading: false,
            lists_again: false,
            lists_at: None,
            lists_pending: false,
            io: Default::default(),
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

    /// List the files and the changes again (off the UI thread). One
    /// listing runs at a time; asked meanwhile, another follows it.
    pub(crate) fn load_lists(&mut self, cx: &mut Context<Self>) {
        if self.lists_loading {
            self.lists_again = true;
            return;
        }
        self.lists_loading = true;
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
            // The tree is built here too: a large folder's took a frame.
            let tree = Dir::build(&entries);
            let paths: Vec<String> = entries.into_iter().filter(|e| !e.dir).map(|e| e.path).collect();
            (tree, paths, changed)
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.lists_loading = false;
                this.lists_at = Some(Instant::now());
                if let Some((tree, paths, changed)) = res {
                    this.tree = tree;
                    this.entries = Arc::new(paths);
                    // Quick Open opened before the files were listed (Ctrl+P from another place).
                    if let Some(q) = this.quick.clone() {
                        let files = this.entries.clone();
                        q.update(cx, |q, cx| q.set_files(files, cx));
                    }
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
                }
                if std::mem::take(&mut this.lists_again) {
                    this.load_lists(cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// List again now, or — within [`LIST_EVERY`] of the last listing —
    /// once that time is up (after a save, a git change): a change that
    /// comes in between is never dropped, only folded into one listing.
    fn load_lists_soon(&mut self, cx: &mut Context<Self>) {
        let wait = self.lists_at.map(|t| LIST_EVERY.saturating_sub(t.elapsed())).unwrap_or_default();
        if wait.is_zero() && !self.lists_loading {
            self.load_lists(cx);
            return;
        }
        if self.lists_pending {
            return;
        }
        self.lists_pending = true;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(wait.max(Duration::from_millis(200))).await;
            let _ = this.update(cx, |this, cx| {
                this.lists_pending = false;
                this.load_lists_soon(cx);
            });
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
        // Leaving a file saves it first (save on blur), written by the job
        // below before it reads the next file.
        let save = if same { None } else { self.plain_save(cx) };
        if !same {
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
        let io = self.io.clone();
        let job = blocking(cx, move || {
            // Held while writing the file left and reading this one: a
            // file opened again right away waits for its own save.
            let _io = io.lock();
            if let Some(save) = save {
                save.write();
            }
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
                    this.diff = diff.into();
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
            Loaded::Pdf(pages) => {
                // A new document starts at its first page.
                self.pdf_list.reset(pages.as_ref().map_or(0, Vec::len));
                self.pdf = Some(pages.map(Rc::from));
            }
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
        self.csv = Some(CsvTable { rows: Rc::new(rows), more, order: Rc::new(order) });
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

    /// Whether the text really differs from the disk now: the exact
    /// compare (a copy of the whole text), made only where it decides
    /// something — a save, a change on disk — and never per keystroke.
    fn differs(&self, cx: &App) -> bool {
        self.dirty && self.doc.as_ref().is_some_and(|d| self.text(cx) != d.disk)
    }

    fn edited(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        if doc.unreadable || doc.large {
            return;
        }
        // An edit may have changed the text (or put it back as it was):
        // the save that follows compares.
        self.dirty = true;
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
        // Edited back to what is on disk: nothing to write.
        if !manual && text == doc.disk {
            self.dirty = false;
            cx.notify();
            return;
        }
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

    /// The save without formatting made when leaving a file: what to
    /// write, for a job to write off the UI thread (only when nothing
    /// changed on disk meanwhile, [`PlainSave::write`]). The file is being
    /// left, so it counts as saved from here on.
    fn plain_save(&mut self, cx: &App) -> Option<PlainSave> {
        let doc = self.doc.as_ref()?;
        if !self.dirty || self.paused || doc.unreadable || doc.large {
            return None;
        }
        let text = self.text(cx);
        if text == doc.disk {
            self.dirty = false;
            return None;
        }
        let eol = doc.eol.unwrap_or_else(|| files::default_eol(self.settings.eol, &doc.path));
        let out = files::text_for_save(&text, eol, self.settings.insert_final_newline);
        let bytes = if doc.bom { format!("\u{feff}{out}") } else { out };
        let save = PlainSave { file: self.root.join(&doc.path), known: doc.disk.clone(), bytes };
        self.dirty = false;
        Some(save)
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
                    if this.differs(cx) {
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

    /// The gutter's change marks again (after a save or a reload): the open
    /// file's diff now; the tree's statuses with the next listing, which
    /// autosaves share ([`CodeViewer::load_lists_soon`]) rather than walk
    /// the whole folder once each.
    fn refresh_marks(&mut self, cx: &mut Context<Self>) {
        if let Some(p) = self.path.clone() {
            let diff = self.diff_mode;
            self.open(p, diff, cx);
        }
        self.load_lists_soon(cx);
    }

    fn banner_action(&mut self, action: u8, cx: &mut Context<Self>) {
        let Some(disk) = self.banner.clone() else { return };
        match action {
            // Compare.
            0 => {
                self.compare = if self.compare.is_some() { None } else { Some(files::compare(&disk, &self.text(cx)).into()) };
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

    fn open_formatter(&mut self, cx: &mut Context<Self>) {
        let f = self.settings.formatter(&self.root).cloned().unwrap_or_default();
        let include = if f.include.is_empty() { editor_settings::DEFAULT_INCLUDE.to_string() } else { f.include.join(", ") };
        self.formatter_n += 1;
        self.formatter = Some((f.command.clone(), include, self.formatter_n));
        self.more_menu = false;
        cx.notify();
    }

    fn save_formatter(&mut self, command: String, include: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.formatter.take().is_none() {
            return;
        }
        let command = command.trim().to_string();
        let include: Vec<String> = cosmo_core::search::split_globs(&include);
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
        self.sel = Some(self.editor_lines(cx));
        self.send_menu = false;
        self.note_focus += 1;
        let _ = window;
        cx.notify();
    }

    /// The editor's selected lines, 1-based (the cursor's line without a
    /// selection).
    fn editor_lines(&self, cx: &App) -> (u32, u32) {
        let e = self.editor.read(cx);
        let r = e.selected_range();
        let a = e.text().offset_to_position(r.start).line + 1;
        let mut b = e.text().offset_to_position(r.end).line + 1;
        // A selection that ends at the start of a line does not take it.
        if r.end > r.start && e.text().offset_to_position(r.end).character == 0 && b > a {
            b -= 1;
        }
        (a, b)
    }

    /// The right-click menu's Send to Agent / Crew: the editor's lines go
    /// straight to `target`, as the send box would send them without a note.
    pub(crate) fn send_selection_to(&mut self, target: crate::ui::context_menu::Target, window: &mut Window, cx: &mut Context<Self>) {
        use crate::ui::context_menu::Target;
        self.sel = Some(self.editor_lines(cx));
        self.send_menu = false;
        self.note.clear();
        match target {
            Target::Run(id) => self.send_to_run(id, window, cx),
            Target::Crew(id) => self.send_to_crew(id, window, cx),
            Target::NewTask => self.send_to_new_task(window, cx),
        }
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
        self.note.clear();
        self.note_n += 1;
        let h = self.editor.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        cx.notify();
    }

    fn send_to_run(&mut self, run_id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(quote) = self.quote(cx) else { return };
        let note = self.note.clone();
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
        let note = self.note.clone();
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(quote.prompt(&note)));
            cx.notify();
        });
        self.clear_selection(window, cx);
    }

    fn send_to_crew(&mut self, crew_id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(quote) = self.quote(cx) else { return };
        let note = self.note.clone();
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
                self.note_focus += 1;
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

    // ---- what the script draws ------------------------------------------------------------

    /// A cheap fingerprint of what the tree shows: the script asks for the
    /// rows again (`code.tree`) only when it changes.
    fn tree_sig(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (Arc::as_ptr(&self.entries) as usize).hash(&mut h);
        self.entries.len().hash(&mut h);
        let mut open: Vec<&String> = self.open_dirs.iter().collect();
        open.sort();
        open.hash(&mut h);
        self.picked.hash(&mut h);
        self.path.hash(&mut h);
        for c in &self.changed {
            c.change.path.hash(&mut h);
            status_letter(&c.change).hash(&mut h);
        }
        if let Some(i) = &self.inline {
            i.n.hash(&mut h);
        }
        h.finish()
    }

    /// The tree's visible rows, in order (folders first, natural order).
    pub(crate) fn tree_rows(&self) -> Vec<TreeRow> {
        let mut out = Vec::new();
        if let Some(i) = self.inline.as_ref().filter(|i| !matches!(i.kind, InlineKind::Rename) && i.target.is_empty()) {
            out.push(i.row(0));
        }
        self.tree_level(&self.tree, "", 0, &mut out);
        out
    }

    fn tree_level(&self, dir: &Dir, prefix: &str, depth: usize, out: &mut Vec<TreeRow>) {
        let renaming = self.inline.as_ref().filter(|i| matches!(i.kind, InlineKind::Rename));
        for (name, sub) in &dir.dirs {
            let full = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let open = self.open_dirs.contains(&full);
            match renaming.filter(|i| i.target == full) {
                Some(i) => out.push(i.row(depth)),
                None => out.push(TreeRow::Dir { path: full.clone(), name: name.clone(), depth, open, picked: self.picked.as_ref().is_some_and(|(p, d)| *d && *p == full) }),
            }
            if open {
                if let Some(i) = self.inline.as_ref().filter(|i| !matches!(i.kind, InlineKind::Rename) && i.target == full) {
                    out.push(i.row(depth + 1));
                }
                self.tree_level(sub, &full, depth + 1, out);
            }
        }
        for f in &dir.files {
            if let Some(i) = renaming.filter(|i| i.target == *f) {
                out.push(i.row(depth));
                continue;
            }
            let status = self.changed.iter().find(|c| &c.change.path == f).map(|c| status_letter(&c.change));
            out.push(TreeRow::File {
                path: f.clone(),
                name: f.rsplit('/').next().unwrap_or(f).to_string(),
                depth,
                sel: self.path.as_deref() == Some(f.as_str()),
                status: status.map(|l| l.to_string()),
                tone: status.map(status_tone),
            });
        }
    }

    fn props(&mut self, window: &mut Window, cx: &mut Context<Self>) -> CodeProps {
        let owner = cx.entity_id().as_u64();
        let path = self.path.clone().unwrap_or_default();
        let picture = matches!(self.kind, DocKind::Image | DocKind::Notebook | DocKind::Pdf) || (self.kind == DocKind::Mermaid && self.md_preview && self.image.is_some());
        let diff_mode = self.diff_mode;
        let side = (!self.sent && !self.bare).then(|| match (self.side, &self.search) {
            (Side::Search, Some(s)) => {
                let key = format!("code-{owner}-search");
                crate::overlays::task_natives::put_view(key.clone(), s.clone().into());
                SideProps { search: Some(key), tree_sig: 0 }
            }
            _ => SideProps { search: None, tree_sig: self.tree_sig() },
        });
        let quick = self.quick.as_ref().map(|q| {
            let key = format!("code-{owner}-quick");
            crate::overlays::task_natives::put_view(key.clone(), q.clone().into());
            key
        });
        let bar = self.path.as_ref().map(|_| {
            let md = (self.kind == DocKind::Markdown || (self.kind == DocKind::Mermaid && (self.image.is_some() || !self.md_preview))) && !diff_mode;
            let csv = self.kind == DocKind::Csv && !diff_mode && !self.doc.as_ref().is_some_and(|d| d.large);
            let image = self.kind == DocKind::Image || (self.kind == DocKind::Mermaid && self.md_preview && self.image.is_some());
            BarProps {
                root: self.root.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default(),
                parts: path.split('/').map(str::to_string).collect(),
                full: self.root.join(&path).display().to_string(),
                md: md.then_some(self.md_preview),
                csv: csv.then_some(self.csv_raw),
                zoom: image.then(|| match self.zoom {
                    None => t("code.fit"),
                    Some(z) => format!("{}%", (z * 100.).round()),
                }),
                stat: self.changed.iter().find(|c| c.change.path == path).map(|c| (c.added, c.removed)),
                diff: diff_mode,
            }
        });
        let banner = self.banner.as_ref().map(|_| self.compare.is_some());
        let body = self.body_props(owner, cx);
        let status = (self.path.is_some() && !diff_mode && !picture).then(|| {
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
            let blame = self.blame.as_ref().and_then(|(_, _, b)| b.clone()).filter(|_| !self.dirty).map(|b| BlameProps {
                text: if b.uncommitted { t("code.blame_uncommitted") } else { format!("{}, {}", b.author, cosmo_core::model::ago(b.time)) },
                tip: if b.uncommitted { String::new() } else { format!("{} \u{b7} {}", &b.sha[..b.sha.len().min(8)], b.summary) },
                sha: b.sha.clone(),
            });
            StatusProps { blame, paused: self.paused, pos: tf("code.ln_col", &[("ln", &(pos.line + 1).to_string()), ("col", &(pos.character + 1).to_string())]), eol, wrap: self.settings.word_wrap }
        });
        let more = self.more_menu.then(|| {
            let s = &self.settings;
            MoreProps { wrap: s.word_wrap, final_newline: s.insert_final_newline, eol: format!("{:?}", s.eol).to_lowercase(), format_on_save: s.format_on_save, reveal: t(reveal_key()) }
        });
        let send = self.send_props(window, cx);
        let menu = self.menu.clone().map(|(entry, pos)| TreeMenuProps {
            path: entry.as_ref().map(|(p, _)| p.clone()),
            dir: entry.as_ref().is_none_or(|(_, d)| *d),
            x: f32::from(pos.x),
            y: f32::from(pos.y),
            reveal: t(reveal_key()),
        });
        CodeProps {
            owner,
            in_session: self.run_id.is_some(),
            side,
            bar,
            banner,
            body,
            status,
            more,
            send,
            menu,
            formatter: self.formatter.clone().map(|(command, include, n)| FormatterProps { command, include, n }),
            confirm: self.confirm_delete.is_some(),
            quick,
            mac: cfg!(target_os = "macos"),
        }
    }

    fn body_props(&self, owner: u64, cx: &App) -> Body {
        let _ = cx;
        if self.path.is_none() {
            return Body::Empty;
        }
        if self.diff_mode || self.compare.is_some() {
            return Body::Diff;
        }
        if self.doc.as_ref().is_some_and(|d| d.unreadable) {
            return Body::Unreadable;
        }
        match self.kind {
            DocKind::Image | DocKind::Mermaid if self.image.is_some() && (self.kind == DocKind::Image || self.md_preview) => Body::Image,
            DocKind::Image => Body::Blank,
            DocKind::Markdown if self.md_preview => match &self.md {
                Some(_) => Body::Markdown {
                    front: self.doc.as_ref().is_some_and(|d| viewers::front_matter_len(&d.disk).is_some()).then_some(self.md_front),
                    toc: if self.toc.len() < 2 {
                        vec![]
                    } else {
                        let min = self.toc.iter().map(|h| h.level).min().unwrap_or(1);
                        self.toc.iter().map(|h| TocRow { text: h.text.clone(), indent: h.level - min }).collect()
                    },
                },
                None => Body::Blank,
            },
            DocKind::Csv if !self.csv_raw || self.doc.as_ref().is_some_and(|d| d.large) => Body::Csv(self.csv_props()),
            DocKind::Notebook => match &self.nb {
                Some((nb, _)) => {
                    let key = format!("code-{owner}-nb");
                    crate::overlays::task_natives::put_view(key.clone(), nb.clone().into());
                    Body::View { key }
                }
                None => Body::Blank,
            },
            DocKind::Pdf => match &self.pdf {
                None => Body::Blank,
                Some(Err(e)) => Body::PdfError {
                    key: match e {
                        PdfError::NotPdf => "pdf.not_pdf",
                        PdfError::Encrypted => "pdf.encrypted",
                    },
                },
                Some(Ok(pages)) => Body::Pdf { pages: pages.len(), text: pages.iter().any(|t| !t.trim().is_empty()) },
            },
            _ => Body::Editor,
        }
    }

    fn csv_props(&self) -> CsvProps {
        let cols = self.csv.as_ref().map(|t| t.rows.iter().map(Vec::len).max().unwrap_or(0)).unwrap_or(0);
        let editable = self.csv_doc.is_some();
        let sel = self.csv_sel;
        let sc = sel.map(|(_, c)| c).unwrap_or(0);
        CsvProps {
            editable,
            sel: sel.is_some(),
            sel_label: sel.map(|(r, c)| tf("csv.cell", &[("row", &r.to_string()), ("column", &(c + 1).to_string())])),
            sorted: self.csv_sort.is_some(),
            preview: (self.doc.as_ref().is_some_and(|d| d.large) || self.csv.as_ref().is_some_and(|t| t.more)).then(|| tf("code.csv_preview", &[("n", &viewers::CSV_PREVIEW_ROWS.to_string())])),
            delim: self.csv_delim.key(),
            delims: Delimiter::ALL.iter().map(|d| d.key()).collect(),
            delim_menu: self.csv_delim_menu,
            menu: self.csv_menu.map(|m| match m {
                CsvMenu::Rows => "rows",
                CsvMenu::Columns => "columns",
                CsvMenu::Sort => "sort",
            }),
            row_delete: editable && sel.is_some_and(|(r, _)| r > 0),
            col_left: editable && sc > 0,
            col_right: editable && sc + 1 < cols,
            col_delete: editable && sel.is_some(),
        }
    }

    /// The send box under the selected lines.
    fn send_props(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> Option<SendProps> {
        let (a, b) = self.sel?;
        let path = self.path.clone()?;
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        // Under the selection when the editor knows where it is.
        let at = {
            let e = self.editor.read(cx);
            let t = e.text();
            let n = t.lines_len();
            if n == 0 {
                None
            } else {
                let end = t.line_end_offset((b as usize - 1).min(n - 1));
                let start = t.line_start_offset((b as usize - 1).min(n - 1));
                e.range_to_bounds(&(start..end)).map(|r| (f32::from(r.left().max(px(300.))), f32::from(r.bottom() + px(6.))))
            }
        };
        let s = self.state.read(cx);
        let run = self.target.as_ref().or(self.run_id.as_ref()).and_then(|id| s.run(id)).cloned();
        let current = self.target.clone().or_else(|| self.run_id.clone()).unwrap_or_default();
        let menu = self.send_menu.then(|| {
            let crews = s.ws.as_ref().map(|w| cosmo_core::crew::load(&w.store)).unwrap_or_default();
            crate::ui::note_crews(&crews);
            SendMenu {
                runs: s.runs.iter().filter(|r| r.state.is_live()).map(|r| RunRow { id: r.id.clone(), title: r.title.clone(), status: crate::overlays::task_natives::status_name(Status::of_run(r)), agent: r.agent.id(), current: r.id == current }).collect(),
                crews: crews.iter().map(|c| CrewRow { id: c.id.clone(), name: c.name.clone() }).collect(),
            }
        });
        // Web views under the box make room for it.
        crate::ui::webview::note_cover();
        Some(SendProps {
            label: format!("{name} \u{b7} {}", if a == b { a.to_string() } else { format!("{a}-{b}") }),
            agent: run.as_ref().map(|r| r.agent.id()),
            send: match &run {
                Some(r) => tf("code.send_to", &[("agent", r.agent.label().split_whitespace().next().unwrap_or(""))]),
                None => t("code.send_to_label"),
            },
            x: at.map(|a| a.0),
            y: at.map(|a| a.1),
            note_n: self.note_n,
            note_focus: self.note_focus,
            menu,
        })
    }

    /// What the script asked for (`emit("do", { op, ... })`).
    fn handle(&mut self, m: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match m {
            Msg::Chat => cx.emit(CodeEvent::Close),
            Msg::Md { preview } => {
                if self.md_preview != preview {
                    self.toggle_md(cx);
                }
            }
            Msg::Front => {
                self.md_front = !self.md_front;
                let text = self.text(cx);
                self.set_markdown(&text, cx);
            }
            Msg::Toc { i } => {
                if let (Some(md), Some(h)) = (self.md.clone(), self.toc.get(i).cloned()) {
                    md.update(cx, |m, cx| {
                        if let Some(r) = m.rendered_text().range_for_source(h.range.clone()) {
                            let _ = m.reveal_range(r.start..r.start, cx);
                        }
                    });
                }
            }
            Msg::Csv { raw } => {
                self.csv_raw = raw;
                if raw {
                    self.focus_editor = true;
                } else {
                    let text = self.text(cx);
                    if let Some(p) = self.path.clone() {
                        self.parse_csv(&text, &p, false);
                    }
                }
            }
            Msg::Zoom { by } => {
                self.zoom = match by {
                    0 => {
                        if self.zoom.is_none() {
                            Some(1.)
                        } else {
                            None
                        }
                    }
                    b if b > 0 => Some((self.zoom.unwrap_or(1.) * 1.25).min(32.)),
                    _ => Some((self.zoom.unwrap_or(1.) / 1.25).max(0.05)),
                }
            }
            Msg::Diff { on } => {
                if let Some(p) = self.path.clone() {
                    self.open(p, on, cx);
                }
            }
            Msg::External => {
                if let Some(p) = &self.path {
                    crate::ui::system::open(&self.root.join(p), cx);
                }
            }
            Msg::More => self.more_menu = !self.more_menu,
            Msg::MoreClose => self.more_menu = false,
            Msg::Setting { which } => {
                self.change_settings(
                    move |s| match which.as_str() {
                        "wrap" => s.word_wrap = !s.word_wrap,
                        "final" => s.insert_final_newline = !s.insert_final_newline,
                        "format" => s.format_on_save = !s.format_on_save,
                        "eol_lf" => s.eol = EolPref::Lf,
                        "eol_crlf" => s.eol = EolPref::Crlf,
                        _ => s.eol = EolPref::Auto,
                    },
                    window,
                    cx,
                );
            }
            Msg::Formatter => self.open_formatter(cx),
            Msg::FormatterSave { command, include } => self.save_formatter(command, include, window, cx),
            Msg::FormatterClose => self.formatter = None,
            Msg::CopyPath { relative } => {
                self.more_menu = false;
                self.copy_path(None, relative, cx);
            }
            Msg::Reveal => {
                self.more_menu = false;
                if let Some(p) = &self.path {
                    crate::ui::system::reveal(&self.root.join(p), cx);
                }
            }
            Msg::Banner { action } => self.banner_action(action, cx),
            Msg::Blame { sha } => {
                cx.write_to_clipboard(ClipboardItem::new_string(sha));
                self.state.update(cx, |s, cx| {
                    s.toast(t("code.sha_copied"), false);
                    cx.notify();
                });
            }
            Msg::Note { text } => self.note = text,
            Msg::Send { note } => {
                self.note = note;
                self.send_default(window, cx);
            }
            Msg::SendMenu => self.send_menu = !self.send_menu,
            Msg::SendMenuClose => self.send_menu = false,
            Msg::SendTo { run, note } => {
                self.note = note;
                self.target = Some(run.clone());
                self.send_menu = false;
                self.send_to_run(run, window, cx);
            }
            Msg::SendCrew { crew, note } => {
                self.note = note;
                self.send_to_crew(crew, window, cx);
            }
            Msg::SendNew { note } => {
                self.note = note;
                self.send_to_new_task(window, cx);
            }
            Msg::ClearSel => self.clear_selection(window, cx),
            Msg::CsvMenu { which } => {
                self.csv_commit(cx);
                let m = match which.as_str() {
                    "rows" => Some(CsvMenu::Rows),
                    "columns" => Some(CsvMenu::Columns),
                    "sort" => Some(CsvMenu::Sort),
                    _ => None,
                };
                self.csv_menu = if self.csv_menu == m { None } else { m };
                self.csv_delim_menu = false;
            }
            Msg::CsvDelimMenu => {
                self.csv_delim_menu = !self.csv_delim_menu;
                self.csv_menu = None;
            }
            Msg::CsvMenusClose => {
                self.csv_menu = None;
                self.csv_delim_menu = false;
            }
            Msg::CsvDelim { i } => {
                if let Some(d) = Delimiter::ALL.get(i).copied() {
                    self.csv_delim = d;
                    self.csv_delim_menu = false;
                    let text = match &self.doc {
                        Some(doc) if doc.large => doc.disk.clone(),
                        _ => self.text(cx),
                    };
                    let large = self.doc.as_ref().is_some_and(|d| d.large);
                    if let Some(p) = self.path.clone() {
                        self.parse_csv(&text, &p, large);
                    }
                }
            }
            Msg::CsvEditCell => {
                if let Some((r, c)) = self.csv_sel {
                    self.csv_start_edit(r, c, None, window, cx);
                }
            }
            Msg::CsvOp { what } => self.csv_op(&what, cx),
            Msg::TreeNew { folder } => {
                let dir = self.target_dir();
                self.start_inline(if folder { InlineKind::NewFolder } else { InlineKind::NewFile }, dir, window, cx);
            }
            Msg::Search => {
                let scope = self.picked.as_ref().filter(|(_, d)| *d).map(|(p, _)| p.clone());
                self.find_in_files(scope, window, cx);
            }
            Msg::Refresh => self.load_lists(cx),
            Msg::Collapse => self.open_dirs.clear(),
            Msg::Dir { path } => {
                if !self.open_dirs.remove(&path) {
                    self.open_dirs.insert(path.clone());
                }
                self.picked = Some((path, true));
            }
            Msg::File { path } => self.open(path, false, cx),
            Msg::TreeMenu { path, dir, x, y } => {
                if let Some(p) = &path {
                    self.picked = Some((p.clone(), dir));
                }
                self.menu = Some((path.map(|p| (p, dir)), point(px(x), px(y))));
            }
            Msg::TreeMenuClose => self.menu = None,
            Msg::Tree { what } => self.tree_op(&what, window, cx),
            Msg::InlineDone { text } => self.commit_inline(text, window, cx),
            Msg::InlineCancel => self.inline = None,
            Msg::ConfirmDelete { ok } => self.confirm_delete_done(ok, cx),
        }
        cx.notify();
    }

    /// A row, column or sort item of the table's menus, on the picked cell.
    fn csv_op(&mut self, op: &str, cx: &mut Context<Self>) {
        self.csv_menu = None;
        let (r, c) = self.csv_sel.unwrap_or((0, 0));
        let cols = self.csv.as_ref().map(|t| t.rows.iter().map(Vec::len).max().unwrap_or(0)).unwrap_or(0);
        let editable = self.csv_doc.is_some();
        match op {
            // Rows go below the header.
            "row_above" if editable => self.csv_apply(cx, |d| {
                d.insert_row(r.max(1));
                true
            }),
            "row_below" if editable => self.csv_apply(cx, |d| {
                d.insert_row(r + 1);
                true
            }),
            "row_delete" if editable && self.csv_sel.is_some_and(|(r, _)| r > 0) => {
                self.csv_sel = None;
                self.csv_apply(cx, |d| d.delete_row(r));
            }
            "col_before" if editable => {
                let label = tf("csv.new_column", &[("n", &(self.csv_doc.as_ref().map_or(0, |d| d.columns()) + 1).to_string())]);
                self.csv_apply(cx, |d| {
                    d.insert_column(c, &label);
                    true
                });
            }
            "col_after" if editable => {
                let n = self.csv_doc.as_ref().map_or(0, |d| d.columns());
                let label = tf("csv.new_column", &[("n", &(n + 1).to_string())]);
                self.csv_apply(cx, |d| {
                    d.insert_column((c + 1).min(n), &label);
                    true
                });
            }
            "col_left" if editable && c > 0 => {
                self.csv_apply(cx, |d| d.move_column(c, c - 1));
                self.csv_sel = Some((r, c - 1));
            }
            "col_right" if editable && c + 1 < cols => {
                self.csv_apply(cx, |d| d.move_column(c, c + 1));
                self.csv_sel = Some((r, c + 1));
            }
            "col_delete" if editable && self.csv_sel.is_some() => {
                self.csv_sel = None;
                self.csv_apply(cx, |d| d.delete_column(c));
            }
            // Sort the view only: the file keeps its order.
            "sort_asc" | "sort_desc" => {
                let desc = op == "sort_desc";
                self.csv_sort = Some((c, desc));
                if let Some(t) = self.csv.as_mut() {
                    t.order = Rc::new(viewers::sorted_order(&t.rows, c, desc));
                }
            }
            "sort_none" => {
                self.csv_sort = None;
                if let Some(t) = self.csv.as_mut() {
                    t.order = Rc::new((0..t.rows.len()).collect());
                }
            }
            _ => {}
        }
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
        self.csv = Some(CsvTable { rows: Rc::new(rows), more: false, order: Rc::new(order) });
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

    /// The table (CSV/TSV) grid: the header, the rows (virtual), the cell
    /// being edited (the `code_csv` native; its toolbar is the script's).
    fn csv_grid(this: &Entity<Self>, cx: &mut App) -> AnyElement {
        let p = pal(cx);
        let v = this.read(cx);
        let Some(table) = &v.csv else { return div().into_any_element() };
        let cols = table.rows.iter().map(Vec::len).max().unwrap_or(0);
        let w = 160.;
        // Shared with the virtual list, not copied: a frame takes only the
        // rows on screen.
        let order = table.order.clone();
        let rows = table.rows.clone();
        let header = rows.first().cloned().unwrap_or_default();
        let editable = v.csv_doc.is_some();
        let sel = v.csv_sel;
        let edit = v.csv_edit.as_ref().map(|e| (e.row, e.col, e.input.clone()));
        let (rows_scroll, cols_scroll) = (v.csv_rows_scroll.clone(), v.csv_cols_scroll.clone());
        let weak = this.downgrade();
        // One cell: picked with a click, edited with a double click.
        let cell = move |r: usize, c: usize, value: String, head: bool, cx: &App| -> AnyElement {
            let p = pal(cx);
            let picked = sel == Some((r, c));
            if let Some((_, _, input)) = edit.as_ref().filter(|(er, ec, _)| *er == r && *ec == c) {
                return div().w(px(w)).flex_none().h_full().px(px(4.)).flex().items_center().border_1().border_color(p.accent).bg(p.sheet).child(div().flex_1().min_w_0().child(gpui_kit::component::Sizable::small(Input::new(input).appearance(false).context_menu(crate::ui::context_menu::text_menu(input))))).into_any_element();
            }
            let weak = weak.clone();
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
                .when(!picked, |d| d.hover(|s| s.bg(p.hover)))
                .child(div().flex_1().min_w_0().truncate().child(value.replace('\n', " ")))
                .on_click(move |ev: &ClickEvent, window, cx| {
                    let double = ev.click_count() > 1;
                    let _ = weak.update(cx, |v, cx| {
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
        .track_scroll(&rows_scroll)
        .flex_1()
        .min_w(px(48. + cols as f32 * w));
        // Wide tables scroll sideways (Shift+wheel, the scrollbar), long ones
        // down (the wheel); both show a scrollbar, the rows' at the right
        // edge of the view (outside what scrolls sideways).
        div()
            .size_full()
            .min_h_0()
            .relative()
            .child(
                div()
                    .id("csv-scroll")
                    .size_full()
                    .overflow_x_scroll()
                    .restrict_scroll_to_axis()
                    .track_scroll(&cols_scroll)
                    .child(col().h_full().min_w(px(48. + cols as f32 * w)).child(head).child(list))
                    .horizontal_scrollbar(&cols_scroll),
            )
            .vertical_scrollbar(&rows_scroll)
            .into_any_element()
    }
}

/// A row of the file tree as the script draws it.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum TreeRow {
    Dir { path: String, name: String, depth: usize, open: bool, picked: bool },
    File { path: String, name: String, depth: usize, sel: bool, status: Option<String>, tone: Option<&'static str> },
    /// A name being typed in place: a new file or folder, or a rename.
    Inline { depth: usize, folder: bool, rename: bool, value: String, n: u64 },
}

/// A git status letter's colour, by palette name (`changes::status_color`).
fn status_tone(code: char) -> &'static str {
    match code {
        'A' | 'U' | '?' => "add",
        'D' => "del",
        '!' => "st_err",
        _ => "st_wait_text",
    }
}

#[derive(Serialize)]
struct SideProps {
    /// Search in files instead of the tree: its view's key.
    search: Option<String>,
    /// The tree's fingerprint (the script reads the rows again when it moves).
    tree_sig: u64,
}

#[derive(Serialize)]
struct BarProps {
    root: String,
    parts: Vec<String>,
    full: String,
    /// Markdown or Mermaid: whether the preview shows.
    md: Option<bool>,
    /// A table: whether its source shows.
    csv: Option<bool>,
    /// An image: the zoom's label.
    zoom: Option<String>,
    stat: Option<(u32, u32)>,
    diff: bool,
}

#[derive(Serialize)]
struct TocRow {
    text: String,
    indent: usize,
}

#[derive(Serialize)]
struct CsvProps {
    editable: bool,
    sel: bool,
    sel_label: Option<String>,
    sorted: bool,
    preview: Option<String>,
    delim: &'static str,
    delims: Vec<&'static str>,
    delim_menu: bool,
    menu: Option<&'static str>,
    row_delete: bool,
    col_left: bool,
    col_right: bool,
    col_delete: bool,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Body {
    /// No file picked yet.
    Empty,
    Blank,
    Unreadable,
    Diff,
    Image,
    Markdown { front: Option<bool>, toc: Vec<TocRow> },
    Csv(CsvProps),
    View { key: String },
    Pdf { pages: usize, text: bool },
    PdfError { key: &'static str },
    Editor,
}

#[derive(Serialize)]
struct BlameProps {
    text: String,
    tip: String,
    sha: String,
}

#[derive(Serialize)]
struct StatusProps {
    blame: Option<BlameProps>,
    paused: bool,
    pos: String,
    eol: String,
    wrap: bool,
}

#[derive(Serialize)]
struct MoreProps {
    wrap: bool,
    final_newline: bool,
    eol: String,
    format_on_save: bool,
    reveal: String,
}

#[derive(Serialize)]
struct RunRow {
    id: String,
    title: String,
    status: &'static str,
    agent: &'static str,
    current: bool,
}

#[derive(Serialize)]
struct CrewRow {
    id: String,
    name: String,
}

#[derive(Serialize)]
struct SendMenu {
    runs: Vec<RunRow>,
    crews: Vec<CrewRow>,
}

#[derive(Serialize)]
struct SendProps {
    label: String,
    agent: Option<&'static str>,
    send: String,
    x: Option<f32>,
    y: Option<f32>,
    note_n: u64,
    note_focus: u64,
    menu: Option<SendMenu>,
}

#[derive(Serialize)]
struct TreeMenuProps {
    path: Option<String>,
    dir: bool,
    x: f32,
    y: f32,
    reveal: String,
}

#[derive(Serialize)]
struct FormatterProps {
    command: String,
    include: String,
    n: u64,
}

#[derive(Serialize)]
struct CodeProps {
    owner: u64,
    in_session: bool,
    side: Option<SideProps>,
    bar: Option<BarProps>,
    banner: Option<bool>,
    body: Body,
    status: Option<StatusProps>,
    more: Option<MoreProps>,
    send: Option<SendProps>,
    menu: Option<TreeMenuProps>,
    formatter: Option<FormatterProps>,
    confirm: bool,
    quick: Option<String>,
    mac: bool,
}

/// What the script asks for.
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Chat,
    Md { preview: bool },
    Front,
    Toc { i: usize },
    Csv { raw: bool },
    Zoom { by: i32 },
    Diff { on: bool },
    External,
    More,
    MoreClose,
    Setting { which: String },
    Formatter,
    FormatterSave { command: String, include: String },
    FormatterClose,
    CopyPath { relative: bool },
    Reveal,
    Banner { action: u8 },
    Blame { sha: String },
    Note { text: String },
    Send { note: String },
    SendMenu,
    SendMenuClose,
    SendTo { run: String, note: String },
    SendCrew { crew: String, note: String },
    SendNew { note: String },
    ClearSel,
    CsvMenu { which: String },
    CsvDelimMenu,
    CsvMenusClose,
    CsvDelim { i: usize },
    CsvEditCell,
    CsvOp { what: String },
    TreeNew { folder: bool },
    Search,
    Refresh,
    Collapse,
    Dir { path: String },
    File { path: String },
    TreeMenu { path: Option<String>, dir: bool, x: f32, y: f32 },
    TreeMenuClose,
    Tree { what: String },
    InlineDone { text: String },
    InlineCancel,
    ConfirmDelete { ok: bool },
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
    read_text_at(&root.join(rel))
}

fn read_text_at(path: &std::path::Path) -> Option<(String, Option<&'static str>, bool)> {
    if std::fs::metadata(path).ok()?.len() > MAX_TEXT {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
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
/// The code editor's right-click rows around the edit rows: the selected
/// lines (the cursor's line without a selection) to a session or a crew,
/// with a note (the send box); after, the file's own rows.
fn editor_menu(me: &WeakEntity<CodeViewer>, cx: &mut App) -> (Vec<crate::ui::context_menu::Entry>, Vec<crate::ui::context_menu::Entry>) {
    use crate::ui::context_menu::{Entry, Lead};
    let Some(this) = me.upgrade() else { return (vec![], vec![]) };
    let v = this.read(cx);
    let focus = v.editor.read(cx).focus_handle(cx);
    let act = |action: Box<dyn Action>| {
        let focus = focus.clone();
        move |window: &mut Window, cx: &mut App| focus.dispatch_action(action.as_ref(), window, cx)
    };
    let mut before = vec![];
    if v.path.is_some() {
        let weak = me.clone();
        before = crate::ui::context_menu::send_entries(
            &v.state,
            move |target, window, cx| {
                let _ = weak.update(cx, |v, cx| v.send_selection_to(target, window, cx));
            },
            cx,
        );
        before.push(Entry::item("ctx-send-note", Lead::Icon(IconName::MessageSquare), t("ctx.send_with_note"), act(Box::new(ed::SendSelection))));
    }
    let mac = crate::keymap::modifier();
    let after = vec![
        Entry::item("ctx-find", Lead::Icon(IconName::Search), t("code.find_in_files"), act(Box::new(ed::FindInFiles))).keys(format!("{mac} Shift F")),
        Entry::Sep,
        Entry::item("ctx-copy-path", Lead::Icon(IconName::Copy), t("code.copy_path"), act(Box::new(ed::CopyPath))).enabled(v.path.is_some()),
        Entry::item("ctx-copy-rel", Lead::Icon(IconName::Copy), t("code.copy_relative_path"), act(Box::new(ed::CopyRelativePath))).keys(format!("{mac} Alt Shift C")).enabled(v.path.is_some()),
        Entry::item("ctx-reveal", Lead::Icon(IconName::FolderOpen), t(reveal_key()), act(Box::new(ed::RevealFile))).enabled(v.path.is_some()),
    ];
    (before, after)
}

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
        let me = cx.entity().downgrade();
        register_natives(&me, cx);
        self.apply_pending(window, cx);
        self.want_blame(cx);
        let props = self.props(window, cx);
        crate::jsui::surface("code", SharedString::from(format!("code-surface-{}", cx.entity_id().as_u64()))).props(props).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("code viewer: {e}")),
        })
    }
}

// ---- natives ------------------------------------------------------------------------
//
// What the code viewer's script (`ui/surfaces/code.js`) places but Rust
// draws: `code_frame` (the viewer's focus, keys and editor actions),
// `code_editor` (the editable editor), `code_markdown` (the rendered
// Markdown), `code_image`, `code_diff` (a file's diff, or the disk's
// version against the editor's), `code_csv` (the table's grid with its cell
// editor), `pdf` (a PDF's text, page by page, selectable), `code_confirm`
// (delete for good?), and the tree's `tree_drag` (an entry that drags and
// takes drops, also files from the system) and `tree_root` (the tree's
// empty space, the checkout's root).

struct Natives;
impl Global for Natives {}

thread_local! {
    static VIEWERS: std::cell::RefCell<std::collections::HashMap<u64, WeakEntity<CodeViewer>>> = std::cell::RefCell::new(std::collections::HashMap::new());
}

fn owner(p: &gpui_shell::HostValue) -> Option<Entity<CodeViewer>> {
    let id = p.get("owner").and_then(|v| v.as_number())? as u64;
    VIEWERS.with(|m| m.borrow().get(&id).and_then(|w| w.upgrade()))
}

fn prop(p: &gpui_shell::HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

#[derive(serde::Deserialize)]
struct OwnerArg {
    owner: u64,
}

fn register_natives(me: &WeakEntity<CodeViewer>, cx: &mut App) {
    let id = me.entity_id().as_u64();
    VIEWERS.with(|m| {
        let mut m = m.borrow_mut();
        m.retain(|_, w| w.upgrade().is_some());
        m.insert(id, me.clone());
    });
    if cx.has_global::<Natives>() {
        return;
    }
    cx.set_global(Natives);
    crate::overlays::task_natives::register(cx);

    // The tree's rows (asked again when `tree_sig` moves on).
    crate::jsui::bridge::query(cx, "code.tree", |a: OwnerArg, cx| VIEWERS.with(|m| m.borrow().get(&a.owner).and_then(|w| w.upgrade())).map(|v| v.read(cx).tree_rows()).unwrap_or_default());

    crate::jsui::bridge::native(cx, "code_frame", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().size_full().children(children).into_any_element() };
        let focus = this.read(cx).focus.clone();
        let me = this.downgrade();
        macro_rules! on {
            ($d:expr, $f:path, $a:ty) => {{
                let me = me.clone();
                $d.on_action(move |a: &$a, window: &mut Window, cx: &mut App| {
                    let _ = me.update(cx, |this, cx| $f(this, a, window, cx));
                })
            }};
        }
        let k = me.clone();
        let mut d = div()
            .id("code-viewer")
            .size_full()
            .flex()
            .flex_row()
            .track_focus(&focus)
            .key_context(ed::CONTEXT)
            .on_key_down(move |ev: &KeyDownEvent, window, cx| {
                let _ = k.update(cx, |this, cx| this.key(ev, window, cx));
            });
        d = on!(d, CodeViewer::quick_action, ed::QuickOpen);
        d = on!(d, CodeViewer::find_action, ed::FindInFiles);
        d = on!(d, CodeViewer::toggle_wrap, ed::ToggleWordWrap);
        d = on!(d, CodeViewer::save_action, ed::SaveFile);
        d = on!(d, CodeViewer::send_action, ed::SendSelection);
        d = on!(d, CodeViewer::copy_path_action, ed::CopyPath);
        d = on!(d, CodeViewer::copy_rel_action, ed::CopyRelativePath);
        d = on!(d, CodeViewer::reveal_action, ed::RevealFile);
        d = on!(d, CodeViewer::md_action, ed::ToggleMarkdownPreview);
        d.children(children)
            // The editor selects its own text: a press here clears the
            // window's text selection (the chat's) and a drag starts none.
            .keep_text_selection("code-keep-selection")
            .on_mouse_down(MouseButton::Left, |_, window, cx| gpui_kit::base::TextSelection::clear(window, cx))
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "code_editor", |p, _, _, cx| {
        let Some(this) = owner(p) else { return Empty.into_any_element() };
        let me = this.downgrade();
        let v = this.read(cx);
        let readonly = v.doc.as_ref().is_some_and(|d| d.unreadable || d.large);
        div()
            .debug_selector(|| "code-editor".into())
            .size_full()
            .min_h_0()
            .child(
                Editor::new(&v.editor)
                    .bordered(false)
                    .readonly(readonly)
                    .font_family(crate::fonts::MONO)
                    .text_size(px(12.5))
                    .size_full()
                    // Cosmo's menu, not the system's: the selection to a
                    // session or a crew, the edit rows, the file's own.
                    .context_menu(crate::ui::context_menu::text_menu_with(&v.editor, move |_, cx| editor_menu(&me, cx))),
            )
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "code_markdown", |p, _, _, cx| {
        let Some(this) = owner(p) else { return Empty.into_any_element() };
        let Some(md) = this.read(cx).md.clone() else { return Empty.into_any_element() };
        let label = this.read(cx).path.clone();
        div()
            .size_full()
            .min_w_0()
            .on_mouse_down(MouseButton::Right, move |ev, window, cx| crate::ui::context_menu::selection_menu(ev.position, label.clone(), window, cx))
            .child(TextView::new(&md).markdown_extensions(viewers::extensions()).scrollable(true).selectable(true).size_full().px(px(32.)).py(px(20.)))
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "code_image", |p, _, _, cx| {
        let Some(this) = owner(p) else { return Empty.into_any_element() };
        let v = this.read(cx);
        match &v.image {
            Some((img, size)) => viewers::image_view(img, v.zoom, *size, cx),
            None => Empty.into_any_element(),
        }
    });

    crate::jsui::bridge::native(cx, "code_diff", |p, _, _, cx| {
        let Some(this) = owner(p) else { return Empty.into_any_element() };
        let v = this.read(cx);
        let list = if v.diff_mode {
            super::chat::diff_list_shared("cv-diffs", v.diff.clone())
        } else {
            match &v.compare {
                Some(d) => super::chat::diff_list_shared("cv-compare", d.clone()),
                None => Empty.into_any_element(),
            }
        };
        // Right-click on selected lines: Cosmo's menu (Copy, Send to Agent / Crew).
        let label = v.path.clone();
        div()
            .size_full()
            .min_h_0()
            .flex()
            .flex_col()
            .on_mouse_down(MouseButton::Right, move |ev, window, cx| crate::ui::context_menu::selection_menu(ev.position, label.clone(), window, cx))
            .child(list)
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "code_csv", |p, _, _, cx| match owner(p) {
        Some(this) => CodeViewer::csv_grid(&this, cx),
        None => Empty.into_any_element(),
    });

    // A PDF's text, page by page (`editor::pdf`), each page selectable. A
    // list of pages of any height that lays out only those on screen.
    crate::jsui::bridge::native(cx, "pdf", |p, _, _, cx| {
        let Some(this) = owner(p) else { return Empty.into_any_element() };
        let pl = pal(cx);
        let v = this.read(cx);
        let Some(Ok(pages)) = &v.pdf else { return Empty.into_any_element() };
        let pages = pages.clone();
        let state = v.pdf_list.clone();
        if state.item_count() != pages.len() {
            state.reset(pages.len());
        }
        let label = v.path.clone();
        let pages_list = list(state.clone(), move |i, _window, cx| {
            let pl = pal(cx);
            let text = &pages[i];
            // 16 px above the first page and under each one (between pages).
            let page = col()
                .w_full()
                .max_w(px(900.))
                .mx_auto()
                .px(px(24.))
                .pt(px(if i == 0 { 16. } else { 0. }))
                .pb(px(16.))
                .gap(px(8.))
                .child(div().text_size(px(11.)).font_weight(FontWeight::SEMIBOLD).text_color(pl.fg4).child(tf("pdf.page", &[("n", &(i + 1).to_string())])))
                .child(div().p(px(16.)).rounded(px(8.)).border_1().border_color(pl.sheet_line).bg(pl.sheet).text_size(px(13.)).line_height(px(20.)).text_color(pl.fg).child(selectable(SharedString::from(format!("pdf-page-{i}")), if text.trim().is_empty() { t("pdf.empty_page") } else { text.clone() }, cx)));
            div().w_full().child(page).into_any_element()
        })
        .size_full();
        div()
            .id("pdf-pages")
            .relative()
            .size_full()
            .min_h_0()
            .bg(pl.bg_sunk)
            .on_mouse_down(MouseButton::Right, move |ev, window, cx| crate::ui::context_menu::selection_menu(ev.position, label.clone(), window, cx))
            .child(pages_list)
            .vertical_scrollbar(&state)
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "code_confirm", |p, _, window, cx| {
        let Some(this) = owner(p) else { return Empty.into_any_element() };
        let Some(path) = this.read(cx).confirm_delete.clone() else { return Empty.into_any_element() };
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        let (m1, m2) = (this.downgrade(), this.downgrade());
        confirm_dialog(
            Confirm { title: tf("code.delete_title", &[("name", &name)]), body: t("code.delete_body"), action: t("code.delete_forever"), danger: true },
            move |_, _, cx| {
                let _ = m1.update(cx, |this, cx| this.confirm_delete_done(false, cx));
            },
            move |_, _, cx| {
                let _ = m2.update(cx, |this, cx| this.confirm_delete_done(true, cx));
            },
            window,
            cx,
        )
        .into_any_element()
    });

    // A tree entry: it drags (onto a folder: moved there), and takes
    // entries and files from the system (into the folder it is, or holds).
    crate::jsui::bridge::native(cx, "tree_drag", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().children(children).into_any_element() };
        let path = prop(p, "path");
        let is_dir = p.get("dir").and_then(|v| v.as_bool()).unwrap_or(false);
        let into = if is_dir { path.clone() } else { path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default() };
        let label: SharedString = path.rsplit('/').next().unwrap_or(&path).to_string().into();
        let soft = pal(cx).accent_soft;
        let (m1, m2) = (this.downgrade(), this.downgrade());
        let (i1, i2) = (into.clone(), into);
        div()
            .id(SharedString::from(format!("tree-drag-{path}")))
            .w_full()
            .on_drag(DraggedEntry { path }, move |_, _, _, cx| cx.new(|_| DragGhost(label.clone())))
            .when(is_dir, |d| d.drag_over::<DraggedEntry>(move |s, _, _, _| s.bg(soft).rounded(px(6.))).drag_over::<ExternalPaths>(move |s, _, _, _| s.bg(soft).rounded(px(6.))))
            .on_drop(move |d: &DraggedEntry, _, cx| {
                cx.stop_propagation();
                let _ = m1.update(cx, |this, cx| this.move_entry(d.path.clone(), i1.clone(), cx));
            })
            .on_drop(move |paths: &ExternalPaths, _, cx| {
                cx.stop_propagation();
                let _ = m2.update(cx, |this, cx| this.import(paths, i2.clone(), cx));
            })
            .children(children)
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "tree_root", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().children(children).into_any_element() };
        let hover = pal(cx).hover;
        let (m1, m2) = (this.downgrade(), this.downgrade());
        div()
            .id("cv-tree-drop")
            .size_full()
            .min_h_0()
            .flex()
            .flex_col()
            .drag_over::<DraggedEntry>(move |s, _, _, _| s.bg(hover))
            .drag_over::<ExternalPaths>(move |s, _, _, _| s.bg(hover))
            .on_drop(move |d: &DraggedEntry, _, cx| {
                let _ = m1.update(cx, |this, cx| this.move_entry(d.path.clone(), String::new(), cx));
            })
            .on_drop(move |paths: &ExternalPaths, _, cx| {
                let _ = m2.update(cx, |this, cx| this.import(paths, String::new(), cx));
            })
            .children(children)
            .into_any_element()
    });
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
