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
mod model;
mod natives;
mod notes;
mod ops;
mod pr;
mod recipes;
mod scm;

use gpui_kit::base::ElementExt as _;
use crate::jsui;
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::events::Domain;
use cosmo_core::git::{self, DiffLine, FileChange, numstat, since_for};
use cosmo_core::git_ops::{self, LineTotals};
use diffview::{DiffOpts, ImageMode, ImagePair};
use gpui_kit::*;
use std::path::PathBuf;
use std::rc::Rc;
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
    /// The number the script and the natives know this panel by.
    p: u64,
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
    /// Shared with the diff as drawn ([`natives::DrawnDiff`]), which is
    /// made again only when this (or what it is drawn with) changes.
    diff: Rc<[DiffLine]>,
    /// The selected file's diff laid out for drawing, and the list that
    /// draws only its rows on screen.
    drawn: Option<Rc<natives::DrawnDiff>>,
    diff_list: ListState,
    /// Counts the diffs asked for (a file picked): only the latest is shown.
    select_n: u64,
    /// Move when the review notes or the AI attribution are read again
    /// (the drawn diff shows them).
    notes_rev: u64,
    ai_rev: u64,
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
    change_ix: usize,
    focus: FocusHandle,
    ask: Option<Ask>,
    /// The AI action recipes editor, when open.
    recipes: Option<recipes::RecipeEdit>,
    /// Review notes of this checkout (notes shelf).
    notes: Vec<cosmo_core::review_notes::Note>,
    /// A note being written: file, line, the line's text.
    note_draft: Option<(String, u32, String)>,
    /// The note as typed, and a count that moves when Rust empties it.
    note_text: String,
    note_rev: u64,
    notes_menu: bool,
    loading: bool,
    loaded_at: Option<Instant>,
    rev: (u64, u64, u64),
    /// What the panel shows moved since it was drawn: the next draw reloads.
    stale: bool,
    /// A reload is scheduled (changes came in while throttled or loading).
    pending: bool,
    /// Asked to reload while a load ran: load again when it ends.
    again: bool,
    /// Git › Changes: the full page (files and commit area on the left,
    /// the diff beside them) instead of the column beside a session.
    wide: bool,
    /// The checkout is in a workspace not trusted: Cosmo reads no git there
    /// by itself, so the panel offers "Trust …?" instead of its changes.
    untrusted: bool,
    /// Conflict review, when open (see [`conflicts`]).
    conflicts: Option<conflicts::Review>,
    /// Lines agents wrote here (AI attribution, see [`attribution`]).
    ai: cosmo_core::attribution::AgentLines,
    /// The chats `ai` was gathered from: (run, chat revision) each.
    ai_from: Vec<(String, u64)>,
    /// Counts the gatherings started: only the latest one's result is kept.
    ai_gen: u64,
    /// A multi-repo task folder's members (unified Source Control).
    members: Option<members::Members>,
    _subs: Vec<Subscription>,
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
        // git, the chats of this checkout's sessions (tool calls, diffs) or
        // the runs move, at most every 2 s, and only while the panel is
        // drawn (`render` reloads a stale one): each session view has a
        // panel, and hidden ones reloaded git on every agent's keystroke.
        let sub = cx.observe(&state, |this, state, cx| {
            let rev = this.sources_rev(state.read(cx));
            if rev != this.rev {
                this.rev = rev;
                this.stale = true;
                cx.notify();
            }
        });
        let _ = window;
        let scm = scm::Scm::new();
        let pr = pr::PrState::new();
        natives::register(cx);
        let p = super::natives::next_id();
        let me = cx.entity().downgrade();
        natives::add_panel(cx, p, me);
        let this = Self {
            state,
            p,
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
            diff: Vec::new().into(),
            drawn: None,
            diff_list: ListState::new(0, ListAlignment::Top, px(400.)),
            select_n: 0,
            notes_rev: 0,
            ai_rev: 0,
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
            change_ix: 0,
            focus: cx.focus_handle(),
            ask: None,
            recipes: None,
            notes: vec![],
            note_draft: None,
            note_text: String::new(),
            note_rev: 0,
            notes_menu: false,
            loading: false,
            loaded_at: None,
            rev: (0, 0, 0),
            stale: false,
            pending: false,
            again: false,
            wide: false,
            untrusted: false,
            conflicts: None,
            ai: Default::default(),
            ai_from: vec![],
            ai_gen: 0,
            members: None,
            _subs: vec![sub],
        };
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
        self.diff = Vec::new().into();
        self.image = None;
        self.selected = None;
        self.since = None;
        self.since_known = false;
        self.compare = None;
        self.ctx = None;
        self.ask = None;
        self.notes.clear();
        self.notes_rev += 1;
        self.note_draft = None;
        self.conflicts = None;
        self.ai = Default::default();
        self.ai_rev += 1;
        // A gathering still running for the checkout left is dropped.
        self.ai_from.clear();
        self.ai_gen += 1;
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

    /// What a reload follows: git, the chats of the sessions working in this
    /// checkout (not every chat: another session's reply is not a change
    /// here) and the runs.
    fn sources_rev(&self, s: &AppState) -> (u64, u64, u64) {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        if let (Some(cwd), Some(o)) = (&self.cwd, s.orch.as_ref()) {
            for r in s.runs.iter().filter(|r| git::same_path(&r.cwd, cwd) || r.cwd.starts_with(cwd)) {
                (&r.id, o.chat_revision(&r.id)).hash(&mut h);
            }
        }
        (s.domain(Domain::Git), h.finish(), s.domain(Domain::Runs))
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

    /// "Trust this workspace": the app's "Trust …?" for the active one.
    fn ask_trust(&mut self, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if let Some(root) = s.ws.as_ref().map(|w| w.root.clone()) {
                s.request(crate::state::UiRequest::Trust(root));
                cx.notify();
            }
        });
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
        // Trust given or taken back moves the repository's revision: looked
        // at again on every reload. Not trusted: nothing read from git stays.
        let untrusted = !git::may_read(&cwd);
        if untrusted {
            if !self.untrusted {
                self.forget();
            }
            self.untrusted = true;
            cx.notify();
            return;
        }
        self.untrusted = false;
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
        let pick = keep.clone();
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
            let sel = pick.filter(|k| files.iter().any(|f| &f.change.path == k) || status.iter().any(|c| &c.path == k)).or_else(|| status.first().map(|c| c.path.clone())).or_else(|| files.first().map(|f| f.change.path.clone()));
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
                    // A file clicked while this load ran keeps its place
                    // (its own diff is on the way); the load's pick is older.
                    if this.selected == keep {
                        if this.selected != sel {
                            this.change_ix = 0;
                        }
                        this.selected = sel;
                        this.diff = diff.into();
                        this.image = image.map(image_pair);
                        // An older pick's diff still on the way is not shown.
                        this.select_n += 1;
                    }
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

    pub(super) fn select(&mut self, path: String, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        let Some(change) = self.change_of(&path) else { return };
        self.selected = Some(path.clone());
        self.change_ix = 0;
        self.select_n += 1;
        let n = self.select_n;
        let since = self.measure();
        let context = self.opts.context();
        let for_cwd = cwd.clone();
        let job = blocking(cx, move || {
            let diff = git::diff_since_ctx(&cwd, since.as_deref(), &change, context).unwrap_or_default();
            (diff, image_bytes(&cwd, since.as_deref(), &change))
        });
        cx.spawn(async move |this, cx| {
            if let Some((diff, image)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    // Another file (or checkout) picked meanwhile, or a newer
                    // diff of this one came: this one is not shown.
                    if this.select_n != n || this.selected.as_deref() != Some(path.as_str()) || this.cwd.as_ref() != Some(&for_cwd) {
                        return;
                    }
                    this.diff = diff.into();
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
        // Changes came in while the panel was hidden (or since its last draw).
        if std::mem::take(&mut self.stale) {
            cx.defer_in(window, |this, _, cx| this.reload_soon(cx));
        }
        let props = jsui::prof::time("changes.model", || self.model(window, cx));
        let me = cx.entity().downgrade();
        let surface = jsui::surface("changes", ("changes-surface", self.p as usize)).props_value(props).on("op", move |p, window, cx| match serde_json::from_value::<ops::Op>(p) {
            Ok(op) => {
                let _ = me.update(cx, |this, cx| this.op(op, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("changes script: {e}")),
        });
        // Its text is its own: a press here clears the window's text
        // selection (the chat's) and a drag starts none there.
        let frame = if self.wide { div().size_full() } else { div().h_full().flex_none() };
        // What the panel asks before doing: the app's own confirmation.
        let ask = self.ask.as_ref().map(|ask| {
            let (title, body, action) = match ask {
                Ask::Discard(path) => (t("sc.discard_title"), tf("sc.discard_body", &[("path", path)]), t("sc.discard")),
                Ask::AmendPushed => (t("sc.amend_title"), t("sc.amend_pushed_body"), t("sc.amend")),
                Ask::ClosePr(n) => (tf("pr.close_title", &[("n", &n.to_string())]), t("pr.close_body"), t("pr.close")),
            };
            let (cancel, ok) = (cx.entity().downgrade(), cx.entity().downgrade());
            crate::ui::confirm::confirm_dialog(
                crate::ui::confirm::Confirm { title, body, action, danger: true },
                move |_, window, cx| {
                    let _ = cancel.update(cx, |this, cx| this.op(ops::Op::AskCancel, window, cx));
                },
                move |_, window, cx| {
                    let _ = ok.update(cx, |this, cx| this.op(ops::Op::AskOk, window, cx));
                },
                window,
                cx,
            )
        });
        frame
            .flex()
            .child(surface)
            .children(ask)
            .keep_text_selection("changes-keep-selection")
            .on_mouse_down(MouseButton::Left, |_, window, cx| gpui_kit::base::TextSelection::clear(window, cx))
            .debug_selector(|| "changes-panel".into())
    }
}
