//! The Changes panel beside a session: Source Control for one
//! checkout. The commit area (stage → commit → push → Create PR, amend,
//! force push with lease, the branch picker, the conflict row; see
//! [`scm`]), the changed files in groups (Staged Changes, Changes,
//! Committed; tree or list; per-file stage / unstage / discard; Copy Path;
//! see [`files`]), the selected file's diff with the viewer options (see
//! [`diffview`]), and — once the branch has a pull request — its page:
//! actions, checks with inline job logs, files with Viewed, the timeline
//! and review feedback (see [`pr`]). A worktree run is measured from its
//! branch point, a main-checkout run by uncommitted changes, or against any
//! ref the user picks. Git and gh run off the UI thread.

mod attribution;
mod conflicts;
mod diffview;
mod files;
mod members;
mod notes;
mod pr;
mod recipes;
mod scm;

use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::base::ElementExt as _;
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::events::Domain;
use cosmo_core::git::{self, DiffLine, FileChange, numstat, since_for};
use cosmo_core::git_ops::{self, LineTotals};
use diffview::{DiffOpts, ImageMode, ImagePair};
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::path::PathBuf;
use std::time::{Duration, Instant};

pub enum ChangesEvent {
    /// Open this file in the code viewer.
    Open(String),
    Close,
}

impl EventEmitter<ChangesEvent> for ChangesPanel {}

#[derive(Clone)]
pub struct Changed {
    pub change: FileChange,
    pub added: u32,
    pub removed: u32,
}

/// What the panel asks before doing.
pub(super) enum Ask {
    /// Discard a file's working-tree changes.
    Discard(String),
    /// Amend a commit that is already pushed.
    AmendPushed,
    /// Close the pull request.
    ClosePr(u64),
}

/// An image's two versions, as bytes (made into images on the UI thread).
type ImageBytes = (Option<Vec<u8>>, Option<Vec<u8>>, ImageFormat);

pub struct ChangesPanel {
    state: Entity<AppState>,
    scm: scm::Scm,
    pr: pr::PrState,
    run: Option<String>,
    cwd: Option<PathBuf>,
    root: Option<PathBuf>,
    base: String,
    since: Option<String>,
    since_known: bool,
    files: Vec<Changed>,
    /// Uncommitted files (`git status`, `.cosmo/` left out): the Staged
    /// Changes and Changes sections.
    status: Vec<FileChange>,
    /// The branch's +/− against its merge base with the Code breakdown.
    totals: Option<LineTotals>,
    selected: Option<String>,
    diff: Vec<DiffLine>,
    image: Option<ImagePair>,
    image_mode: ImageMode,
    image_amount: f32,
    opts: DiffOpts,
    /// Files as a folder tree instead of a list.
    tree: bool,
    /// The right-click menu of a file: where, which file.
    ctx: Option<(Point<Pixels>, String)>,
    diff_menu: bool,
    /// Compare against this ref instead of the branch point.
    compare: Option<String>,
    compare_refs: Vec<String>,
    compare_menu: bool,
    diff_scroll: ScrollHandle,
    change_ix: usize,
    focus: FocusHandle,
    ask: Option<Ask>,
    /// The AI action recipes editor, when open.
    recipes: Option<recipes::RecipeEdit>,
    /// Review notes of this checkout (notes shelf).
    notes: Vec<cosmo_core::review_notes::Note>,
    /// A note being written: file, line, the line's text.
    note_draft: Option<(String, u32, String)>,
    note_input: Entity<gpui_kit::component::input::TextareaState>,
    notes_menu: bool,
    loading: bool,
    loaded_at: Option<Instant>,
    rev: (u64, u64, u64),
    /// A reload is scheduled (changes came in while throttled or loading).
    pending: bool,
    /// Asked to reload while a load ran: load again when it ends.
    again: bool,
    /// Git › Changes: the full page (files and commit area on the left,
    /// the diff beside them) instead of the column beside a session.
    wide: bool,
    /// Conflict review, when open (see [`conflicts`]).
    conflicts: Option<conflicts::Review>,
    /// Lines agents wrote here (AI attribution, see [`attribution`]).
    ai: cosmo_core::attribution::AgentLines,
    /// A multi-repo task folder's members (unified Source Control).
    members: Option<members::Members>,
    _subs: Vec<Subscription>,
}

/// Colour of a status letter (M amber, A green, D red).
pub fn status_color(code: char, cx: &App) -> Hsla {
    let p = pal(cx);
    match code {
        'A' | 'U' | '?' => p.add,
        'D' => p.del,
        '!' => p.st_err,
        _ => p.st_wait_text,
    }
}

pub fn status_letter(c: &FileChange) -> char {
    if git_ops::is_conflict(&c.code) {
        return '!';
    }
    match c.glyph() {
        'U' | '?' => 'A',
        g => g,
    }
}

/// Load an image change's two versions (bytes; `None` when that side does not exist).
fn image_bytes(cwd: &std::path::Path, since: Option<&str>, change: &FileChange) -> Option<ImageBytes> {
    if !git_ops::is_image_path(&change.path) {
        return None;
    }
    let format = crate::editor::viewers::image_format(&change.path)?;
    let added = change.code == "??" || change.code.starts_with('A');
    let old = if added { None } else { git_ops::show_bytes(cwd, since.unwrap_or("HEAD"), &change.path) };
    let new = std::fs::read(cwd.join(&change.path)).ok();
    Some((old, new, format))
}

fn image_pair(b: ImageBytes) -> ImagePair {
    let (old, new, format) = b;
    ImagePair { old: old.map(|x| std::sync::Arc::new(Image::from_bytes(format, x))), new: new.map(|x| std::sync::Arc::new(Image::from_bytes(format, x))) }
}

impl ChangesPanel {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        // Agents edit worktrees outside the watched repository: reload when
        // git, the chat (tool calls, diffs) or the runs move, at most every 2 s.
        let sub = cx.observe(&state, |this, state, cx| {
            let s = state.read(cx);
            let rev = (s.domain(Domain::Git), s.domain(Domain::Chat), s.domain(Domain::Runs));
            if rev != this.rev {
                this.rev = rev;
                this.reload_soon(cx);
            }
        });
        let scm = scm::Scm::new(window, cx);
        let pr = pr::PrState::new(window, cx);
        let mut this = Self {
            state,
            scm,
            pr,
            run: None,
            cwd: None,
            root: None,
            base: String::new(),
            since: None,
            since_known: false,
            files: vec![],
            status: vec![],
            totals: None,
            selected: None,
            diff: vec![],
            image: None,
            image_mode: ImageMode::default(),
            image_amount: 0.5,
            opts: DiffOpts::load(),
            tree: false,
            ctx: None,
            diff_menu: false,
            compare: None,
            compare_refs: vec![],
            compare_menu: false,
            diff_scroll: ScrollHandle::new(),
            change_ix: 0,
            focus: cx.focus_handle(),
            ask: None,
            recipes: None,
            notes: vec![],
            note_draft: None,
            note_input: cx.new(|cx| gpui_kit::component::input::TextareaState::new(window, cx).auto_grow(2, 6).placeholder(t("notes.placeholder"))),
            notes_menu: false,
            loading: false,
            loaded_at: None,
            rev: (0, 0, 0),
            pending: false,
            again: false,
            wide: false,
            conflicts: None,
            ai: Default::default(),
            members: None,
            _subs: vec![sub],
        };
        let watch = scm::watch_inputs(&this, cx);
        this._subs.push(watch);
        // PR checks are polled while a pull request is shown (K4).
        Self::poll_checks(cx);
        this
    }

    /// The Git › Changes page (Source Control for the checkout).
    pub fn new_wide(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self { wide: true, ..Self::new(state, window, cx) }
    }

    fn forget(&mut self) {
        self.files.clear();
        self.status.clear();
        self.totals = None;
        self.diff.clear();
        self.image = None;
        self.selected = None;
        self.since = None;
        self.since_known = false;
        self.compare = None;
        self.ctx = None;
        self.ask = None;
        self.notes.clear();
        self.note_draft = None;
        self.conflicts = None;
        self.ai = Default::default();
        self.scm.reset();
        self.pr.reset();
    }

    /// Follow a folder rather than a session (Git › Changes).
    pub fn show_dir(&mut self, cwd: PathBuf, root: PathBuf, base: String, cx: &mut Context<Self>) {
        if self.run.is_none() && (self.cwd.as_ref() == Some(&cwd) || self.follows_task_folder(Some(&cwd))) {
            return;
        }
        self.run = None;
        self.cwd = Some(cwd);
        self.root = Some(root);
        self.base = base;
        self.forget();
        self.enter_task_folder(cx);
        self.reload(cx);
    }

    /// Reload now, or — within 2 s of the last load — once those 2 s are
    /// up: a change that comes in between is never dropped.
    fn reload_soon(&mut self, cx: &mut Context<Self>) {
        let wait = self.loaded_at.map(|t| Duration::from_secs(2).saturating_sub(t.elapsed())).unwrap_or_default();
        if wait.is_zero() && !self.loading {
            self.reload(cx);
            return;
        }
        if self.pending {
            return;
        }
        self.pending = true;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(wait.max(Duration::from_millis(200))).await;
            let _ = this.update(cx, |this, cx| {
                this.pending = false;
                this.reload_soon(cx);
            });
        })
        .detach();
    }

    pub fn since(&self) -> Option<String> {
        self.since.clone()
    }

    pub fn totals(&self) -> (u32, u32) {
        self.files.iter().fold((0, 0), |(a, r), f| (a + f.added, r + f.removed))
    }

    /// Follow another run (`None` = nothing to show).
    pub fn show(&mut self, run: Option<(String, PathBuf)>, root: Option<PathBuf>, base: String, cx: &mut Context<Self>) {
        let (id, cwd) = match run {
            Some((id, cwd)) => (Some(id), Some(cwd)),
            None => (None, None),
        };
        if id == self.run && (cwd == self.cwd || self.follows_task_folder(cwd.as_deref())) {
            return;
        }
        self.run = id;
        self.cwd = cwd;
        self.root = root;
        self.base = base;
        self.forget();
        self.enter_task_folder(cx);
        self.reload(cx);
    }

    pub fn reload(&mut self, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else {
            cx.notify();
            return;
        };
        self.refresh_ai(cx);
        if self.loading {
            // Load again when this one is done (another run, newer files).
            self.again = true;
            return;
        }
        self.loading = true;
        let (root, base, known, since) = (self.root.clone(), self.base.clone(), self.since_known, self.since.clone());
        let compare = self.compare.clone();
        let repo = root.clone().unwrap_or_else(|| cwd.clone());
        let keep = self.selected.clone();
        let context = self.opts.context();
        let job = blocking(cx, move || {
            if !cwd.join(".git").exists() {
                return None;
            }
            // What the run's changes are measured against (git, so off the UI thread).
            let branch_point = if known {
                since
            } else {
                root.as_ref().and_then(|root| {
                    let base = if base.is_empty() { git::current_branch(root).unwrap_or_else(|| "main".into()) } else { base };
                    since_for(&cwd, root, &base)
                })
            };
            let measure = compare.clone().or_else(|| branch_point.clone());
            let changes = git::session_changes(&cwd, measure.as_deref()).unwrap_or_default();
            let counts = numstat(&cwd, measure.as_deref());
            let files: Vec<Changed> = changes
                .into_iter()
                .map(|c| {
                    let (added, removed) = counts.get(&c.path).copied().unwrap_or((0, 0));
                    Changed { change: c, added, removed }
                })
                .collect();
            let status: Vec<FileChange> = git::status(&cwd).unwrap_or_default().into_iter().filter(|c| !git::is_cosmo_state(&c.path)).collect();
            let sel = keep.filter(|k| files.iter().any(|f| &f.change.path == k) || status.iter().any(|c| &c.path == k)).or_else(|| status.first().map(|c| c.path.clone())).or_else(|| files.first().map(|f| f.change.path.clone()));
            let change = sel.as_ref().and_then(|s| files.iter().map(|f| &f.change).chain(status.iter()).find(|c| &c.path == s)).cloned();
            let diff = change.as_ref().map(|c| git::diff_since_ctx(&cwd, measure.as_deref(), c, context).unwrap_or_default()).unwrap_or_default();
            let image = change.as_ref().and_then(|c| image_bytes(&cwd, measure.as_deref(), c));
            let branch = cosmo_core::source_control::branch_state(&cwd, &repo);
            // +/− against the fork point: the run's branch point, or (a branch
            // in the main checkout) its merge base with the default base.
            let fork = branch_point.clone().or_else(|| branch.base.as_deref().filter(|_| branch.branch.is_some() && !branch.on_base()).and_then(|b| git::merge_base(&cwd, b)));
            let totals = if compare.is_none() { fork.as_deref().and_then(|b| git_ops::line_totals(&cwd, b)) } else { None };
            Some((branch_point, files, status, sel, diff, image, totals, branch))
        });
        let for_cwd = self.cwd.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                this.loaded_at = Some(Instant::now());
                if let Some((since, files, status, sel, diff, image, totals, branch)) = res
                    && this.cwd == for_cwd
                {
                    this.since = since;
                    this.since_known = true;
                    this.files = files;
                    this.status = status;
                    if this.selected != sel {
                        this.change_ix = 0;
                    }
                    this.selected = sel;
                    this.diff = diff;
                    this.image = image.map(image_pair);
                    this.totals = totals;
                    this.scm.branch = Some(branch);
                    // The pull request is looked up when the branch is new to the panel.
                    this.load_pr(false, cx);
                    this.load_refs(cx);
                    this.load_notes(cx);
                }
                if std::mem::take(&mut this.again) || this.cwd != for_cwd {
                    this.reload(cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// The selected file's change (a committed file or a status entry).
    fn change_of(&self, path: &str) -> Option<FileChange> {
        self.status.iter().find(|c| c.path == path).cloned().or_else(|| self.files.iter().find(|f| f.change.path == path).map(|f| f.change.clone()))
    }

    /// What the diff is measured against now.
    fn measure(&self) -> Option<String> {
        self.compare.clone().or_else(|| self.since.clone())
    }

    fn select(&mut self, path: String, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        let Some(change) = self.change_of(&path) else { return };
        self.selected = Some(path);
        self.change_ix = 0;
        let since = self.measure();
        let context = self.opts.context();
        let job = blocking(cx, move || {
            let diff = git::diff_since_ctx(&cwd, since.as_deref(), &change, context).unwrap_or_default();
            (diff, image_bytes(&cwd, since.as_deref(), &change))
        });
        cx.spawn(async move |this, cx| {
            if let Some((diff, image)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.diff = diff;
                    this.image = image.map(image_pair);
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    /// Reload the selected file's diff (the options changed).
    fn reselect(&mut self, cx: &mut Context<Self>) {
        if let Some(p) = self.selected.clone() {
            self.select(p, cx);
        }
    }
}

impl Render for ChangesPanel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let (added, removed) = self.totals();
        let pr_chip = self.pr_chip(cx);
        let header = row()
            .h(px(40.))
            .flex_none()
            .pl(px(16.))
            .pr(px(8.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("changes.title")))
            .child(nums(added, removed, cx))
            .child(div().flex_1())
            .children(pr_chip)
            .child(icon_button_sized("ch-tree", if self.tree { IconName::List } else { IconName::FolderTree }, if self.tree { t("sc.view_list") } else { t("sc.view_tree") }, 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                this.tree = !this.tree;
                cx.notify();
            })))
            .child(icon_button_sized("ch-refresh", IconName::RefreshCw, t("common.refresh"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                this.reload(cx);
                this.load_pr(true, cx);
            })))
            .when(!self.wide, |d| d.child(icon_button_sized("ch-open", IconName::ExternalLink, t("session.open_code"), 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| {
                let path = this.selected.clone().unwrap_or_default();
                cx.emit(ChangesEvent::Open(path));
            })))
            .child(icon_button_sized("ch-close", IconName::X, format!("{} · Ctrl \\", t("common.close")), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(ChangesEvent::Close)))));
        let empty_list = self.files.is_empty() && self.status.is_empty();
        let body: AnyElement = if empty_list {
            let msg = if self.loading { t("git.loading_changes") } else { t("changes.none") };
            div().flex_1().child(empty(IconName::GitCommitHorizontal, msg, "", cx)).into_any_element()
        } else {
            let files = self.files_view(cx);
            if self.wide {
                div().id("ch-files").flex_1().min_h_0().overflow_y_scrollbar().child(files).into_any_element()
            } else {
                col()
                    .flex_1()
                    .min_h_0()
                    .child(div().id("ch-files").max_h(px(260.)).flex_none().overflow_y_scrollbar().border_b_1().border_color(p.sheet_line).child(files))
                    .child(self.diff_view(cx))
                    .into_any_element()
            }
        };
        let tabs = self.tabs(cx);
        let members_bar = self.members_bar(cx);
        let body = if let Some(all) = self.members_overview(cx) {
            all
        } else if self.scm.tab == scm::Tab::Pr && self.scm.pr_detail.is_some() {
            self.pr_view(cx)
        } else if let Some(composer) = self.composer_view(cx) {
            composer
        } else {
            col().flex_1().min_h_0().children(self.commit_area(cx)).children(self.conflict_row(cx)).children(self.refs_view(cx)).children(self.notes_shelf(cx)).child(body).into_any_element()
        };
        let overlays = (self.ask_view(window, cx).or_else(|| self.recipes_view(window, cx)), self.ctx_menu(cx));
        if self.wide {
            let showing_pr = self.scm.tab == scm::Tab::Pr && self.scm.pr_detail.is_some();
            let diff: AnyElement = if showing_pr {
                self.pr_side(cx)
            } else if empty_list {
                div().into_any_element()
            } else {
                div().flex_1().min_w_0().h_full().flex().flex_col().child(self.diff_view(cx)).into_any_element()
            };
            let left = col().w(px(380.)).h_full().flex_none().border_r_1().border_color(p.sheet_line).child(header).children(members_bar).children(tabs).child(body);
            return row().size_full().items_start().bg(p.sheet).child(left).child(diff).children(overlays.0).children(overlays.1).children(self.conflicts_view(window, cx)).keep_text_selection("changes-keep-selection").on_mouse_down(MouseButton::Left, |_, window, cx| gpui_kit::base::TextSelection::clear(window, cx)).debug_selector(|| "changes-panel".into()).into_any_element();
        }
        // Its text is its own (the diff draws it): a press here clears the
        // window's text selection (the chat's) and a drag starts none there.
        col().w(px(336.)).h_full().flex_none().border_l_1().border_color(p.sheet_line).bg(p.sheet).child(header).children(members_bar).children(tabs).child(body).children(overlays.0).children(overlays.1).children(self.conflicts_view(window, cx)).keep_text_selection("changes-keep-selection").on_mouse_down(MouseButton::Left, |_, window, cx| gpui_kit::base::TextSelection::clear(window, cx)).debug_selector(|| "changes-panel".into()).into_any_element()
    }
}
