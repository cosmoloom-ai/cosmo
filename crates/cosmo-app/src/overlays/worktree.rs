//! New worktree (Ctrl+Shift+N), create composer: a name (blank: a generated one;
//! `:rocket:` shortcodes; a pull request `#123` or URL creates from that
//! pull request), where it starts from (the base ref, a local branch, a
//! remote branch, which is fetched, or a commit; searchable), the parent
//! workspace (lineage), whether setup runs (Settings › Repository: ask),
//! and what opens first (a blank terminal, an agent session, nothing).
//!
//! Submitting closes the dialog at once; the worktree is created in the
//! background with a progress row in the sidebar (Cancel, Retry on
//! failure). When the local base branch has commits its remote lacks, a
//! notice offers Sync (backup branch, then the remote tip) and Undo.
//! The worktree goes outside the repository (Settings >
//! Worktree folder) and nests under its repo in the sidebar.

use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::ui::blocking;
use cosmo_core::worktree_create::{self as wtc, CreateRequest, Divergence, RefChoice, RefKind};
use cosmo_core::worktree_meta::{self, Origin, SetupPolicy};
use cosmo_core::git;
use gpui_kit::*;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

/// What opens once the worktree exists (starting surface).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Start {
    #[default]
    Terminal,
    Session,
    Nothing,
}

static NEXT_PARENT: Mutex<Option<PathBuf>> = Mutex::new(None);
static NEXT_NAME: Mutex<Option<String>> = Mutex::new(None);
static STARTS: Mutex<Option<HashMap<u64, Start>>> = Mutex::new(None);

/// The next New worktree dialog nests under this worktree (a child
/// worktree from a worktree's menu).
pub fn set_next_parent(parent: Option<PathBuf>) {
    if let Ok(mut p) = NEXT_PARENT.lock() {
        *p = parent;
    }
}

/// The next New worktree dialog starts with this name (the jump
/// palette's Create worktree row).
pub fn set_next_name(name: Option<String>) {
    if let Ok(mut n) = NEXT_NAME.lock() {
        *n = name;
    }
}

/// What a finished creation opens first.
pub fn take_start(job: u64) -> Start {
    STARTS.lock().ok().and_then(|mut s| s.as_mut().and_then(|m| m.remove(&job))).unwrap_or_default()
}

fn note_start(job: u64, start: Start) {
    if let Ok(mut s) = STARTS.lock() {
        s.get_or_insert_with(HashMap::new).insert(job, start);
    }
}

pub enum WorktreeEvent {
    Done,
}

impl EventEmitter<WorktreeEvent> for NewWorktree {}

/// The base-branch notice: offered, synced (with Undo), or undone.
#[derive(Clone)]
enum SyncState {
    Offer(Divergence),
    Synced(Divergence, String),
}

pub struct NewWorktree {
    state: Entity<AppState>,
    /// The name typed so far (the script's field reports it), the counter
    /// that sets the field to it again (a picked shortcode), the one that
    /// gives it the keyboard again.
    name: String,
    name_rev: u64,
    name_focus: u64,
    /// The picker's search, and its round: only the latest search's refs
    /// are shown.
    search: String,
    search_gen: u64,
    /// What the app focuses when the dialog opens (the field takes over).
    focus: FocusHandle,
    from: String,
    base: String,
    refs: Vec<RefChoice>,
    menu: bool,
    parent: Option<PathBuf>,
    /// The repository has a setup script, and the policy.
    has_setup: bool,
    policy: SetupPolicy,
    run_setup: bool,
    start: Start,
    sync: Option<SyncState>,
    syncing: bool,
}

impl NewWorktree {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let prefill = NEXT_NAME.lock().ok().and_then(|mut n| n.take()).unwrap_or_default();
        let from = state.read(cx).base.clone();
        let parent = NEXT_PARENT.lock().ok().and_then(|mut p| p.take());
        let mut this = Self {
            state,
            name: prefill,
            name_rev: 0,
            name_focus: 0,
            search: String::new(),
            search_gen: 0,
            focus: cx.focus_handle(),
            from,
            base: String::new(),
            refs: vec![],
            menu: false,
            parent,
            has_setup: false,
            policy: SetupPolicy::Run,
            run_setup: true,
            start: Start::Terminal,
            sync: None,
            syncing: false,
        };
        this.load(cx);
        this
    }

    pub fn focus_target(&self, _cx: &App) -> FocusHandle {
        self.focus.clone()
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        let Some(ws) = self.state.read(cx).ws.clone() else { return };
        let root = ws.root.clone();
        let parent = self.parent.clone();
        let job = blocking(cx, move || {
            // The branch from git's files when git does not run here (a
            // workspace not trusted: no refs are listed then).
            let base = cosmo_core::source_control::default_base_ref(&root).or_else(|| git::head_branch(&root).filter(|b| b != "HEAD")).unwrap_or_else(|| "main".into());
            // A child starts from its parent's branch (stacking).
            let parent_branch = parent.as_deref().and_then(git::head_branch).filter(|b| b != "HEAD");
            let cfg = git::worktree_config(&ws.store);
            let policy = worktree_meta::load(&ws.store).setup;
            (base, parent_branch, wtc::search_refs(&root, ""), !cfg.setup.is_empty(), policy)
        });
        cx.spawn(async move |this, cx| {
            if let Some((base, parent_branch, refs, has_setup, policy)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.base = base.clone();
                    if let Some(b) = parent_branch {
                        this.from = b;
                    } else if this.from.is_empty() {
                        this.from = base;
                    }
                    // Typed into the picker meanwhile: that search's refs stand.
                    if this.search_gen == 0 {
                        this.refs = refs;
                    }
                    this.has_setup = has_setup;
                    this.policy = policy;
                    this.check_sync(cx);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// Base-branch notice: only for a remote start point whose local
    /// branch has commits the remote lacks.
    fn check_sync(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
        if matches!(self.sync, Some(SyncState::Synced(..))) {
            return;
        }
        let from = self.from.clone();
        let job = blocking(cx, move || wtc::base_divergence(&root, &from));
        cx.spawn(async move |this, cx| {
            let d = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                this.sync = d.map(SyncState::Offer);
                cx.notify();
            });
        })
        .detach();
    }

    fn do_sync(&mut self, undo: bool, cx: &mut Context<Self>) {
        let Some(root) = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
        let Some(s) = self.sync.clone() else { return };
        self.syncing = true;
        cx.notify();
        let job = blocking(cx, move || match (s, undo) {
            (SyncState::Offer(d), false) => wtc::sync_base(&root, &d).map(|b| Some(SyncState::Synced(d, b))),
            (SyncState::Synced(d, _), true) => wtc::undo_sync(&root, &d).map(|_| None),
            (other, _) => Ok(Some(other)),
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.syncing = false;
                match res {
                    Ok(next) => {
                        this.sync = next;
                        if this.sync.is_none() {
                            this.check_sync(cx);
                        }
                    }
                    Err(e) => this.state.update(cx, |s, cx| {
                        s.toast(format!("{e:#}"), true);
                        cx.notify();
                    }),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Search the refs once typing pauses (each search runs git); a result
    /// that arrives after a newer search started is dropped.
    fn search_refs(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
        self.search_gen += 1;
        let generation = self.search_gen;
        let q = self.search.clone();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(150)).await;
            let Ok(Some(job)) = this.update(cx, |this, cx| (this.search_gen == generation).then(|| blocking(cx, move || wtc::search_refs(&root, &q)))) else { return };
            let Some(refs) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                if this.search_gen == generation {
                    this.refs = refs;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    fn pick(&mut self, from: String, cx: &mut Context<Self>) {
        self.from = from;
        self.menu = false;
        if !matches!(self.sync, Some(SyncState::Synced(..))) {
            self.sync = None;
        }
        self.check_sync(cx);
        cx.notify();
    }

    /// The pull request the name field names (`#123` or a pull request URL).
    fn pr(&self) -> Option<u64> {
        let v = self.name.trim();
        (v.starts_with('#') || v.contains("/pull/")).then(|| wtc::parse_pr_ref(v)).flatten()
    }

    fn create(&mut self, cx: &mut Context<Self>) {
        let Some(ws) = self.state.read(cx).ws.clone() else { return };
        let pr = self.pr();
        let name = self.name.trim().to_string();
        let base = self.state.read(cx).config.worktree_base();
        let mut cfg = git::worktree_config(&ws.store);
        if self.policy == SetupPolicy::Ask && !self.run_setup {
            cfg.setup.clear();
            cfg.tabs.iter_mut().for_each(|t| t.command.clear());
        }
        let req = CreateRequest {
            root: ws.root.clone(),
            base,
            name: if pr.is_some() { String::new() } else { name },
            from: self.from.clone(),
            pr,
            parent: self.parent.clone(),
            origin: Origin::App,
            cfg,
        };
        let id = wtc::start(req);
        note_start(id, self.start);
        cx.emit(WorktreeEvent::Done);
    }

    fn ref_icon(kind: RefKind) -> &'static str {
        match kind {
            RefKind::Local => "git-branch",
            RefKind::Remote => "cloud",
            RefKind::Commit => "git-commit-horizontal",
        }
    }

    fn handle(&mut self, msg: Msg, _window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            // The search takes the keyboard when the picker opens; the name
            // again when it closes.
            Msg::Menu => {
                self.menu = !self.menu;
                if !self.menu {
                    self.name_focus += 1;
                }
            }
            Msg::MenuClose => {
                self.menu = false;
                self.name_focus += 1;
            }
            Msg::Pick { name } => {
                self.pick(name, cx);
                self.name_focus += 1;
            }
            Msg::PickFirst => {
                if let Some(r) = self.refs.first().cloned() {
                    self.pick(r.name, cx);
                    self.name_focus += 1;
                }
            }
            Msg::Name { text } => self.name = text,
            Msg::Search { text } => {
                self.search = text;
                self.search_refs(cx);
            }
            Msg::NoParent => self.parent = None,
            Msg::Start { v } => {
                self.start = match v.as_str() {
                    "session" => Start::Session,
                    "nothing" => Start::Nothing,
                    _ => Start::Terminal,
                }
            }
            Msg::Setup => self.run_setup = !self.run_setup,
            Msg::Sync => {
                if !self.syncing {
                    let undo = matches!(self.sync, Some(SyncState::Synced(..)));
                    self.do_sync(undo, cx);
                }
            }
            Msg::Shortcode { emoji } => {
                let cut = self.name.rfind(':').unwrap_or(self.name.len());
                self.name = format!("{}{}", &self.name[..cut], emoji);
                self.name_rev += 1;
                self.name_focus += 1;
            }
            Msg::Escape => {
                if std::mem::take(&mut self.menu) {
                    self.name_focus += 1;
                } else {
                    cx.emit(WorktreeEvent::Done);
                }
            }
            Msg::Create => return self.create(cx),
            Msg::Close => return cx.emit(WorktreeEvent::Done),
        }
        cx.notify();
    }

    fn props(&self) -> Props {
        let name = self.name.clone();
        let pr = self.pr();
        let branch = match pr {
            Some(n) => tf("wt.from_pr", &[("n", &n.to_string())]),
            None if name.trim().is_empty() => t("wt.generated_name"),
            None => wtc::branch_from_name(&wtc::expand_shortcodes(name.trim())),
        };
        let refs = self
            .refs
            .iter()
            .take(80)
            .map(|r| RefRow {
                name: r.name.clone(),
                label: if r.kind == RefKind::Commit { format!("{} \u{b7} {}", r.name, r.detail) } else { r.name.clone() },
                detail: if r.name == self.base { t("wt.base_ref") } else if r.kind == RefKind::Commit { String::new() } else { r.detail.clone() },
                icon: Self::ref_icon(r.kind),
                selected: r.name == self.from,
            })
            .collect();
        let sync = self.sync.as_ref().map(|s| match s {
            SyncState::Offer(d) => SyncRow { text: tf("wt.sync_offer", &[("branch", &d.local), ("n", &d.local_only.to_string()), ("remote", &d.remote)]), action: if self.syncing { t("wt.syncing") } else { t("wt.sync") } },
            SyncState::Synced(d, b) => SyncRow { text: tf("wt.synced", &[("branch", &d.local), ("backup", b)]), action: if self.syncing { t("wt.syncing") } else { t("wt.undo") } },
        });
        let shortcodes = wtc::typing_shortcode(&name).map(|q| wtc::shortcode_matches(q, 6).into_iter().map(|(code, emoji)| Shortcode { code: format!(":{code}:"), emoji: emoji.to_string() }).collect()).unwrap_or_default();
        Props {
            from: if self.from.is_empty() { t("wt.head") } else { self.from.clone() },
            menu: self.menu,
            refs,
            pr: pr.is_some(),
            branch,
            parent: self.parent.as_ref().map(|par| par.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()),
            start: match self.start {
                Start::Terminal => "terminal",
                Start::Session => "session",
                Start::Nothing => "nothing",
            },
            setup: self.has_setup.then_some(match self.policy {
                SetupPolicy::Ask => "ask",
                SetupPolicy::Run => "run",
                SetupPolicy::Skip => "skip",
            }),
            run_setup: self.run_setup,
            sync,
            shortcodes,
            name: self.name.clone(),
            name_rev: self.name_rev,
            name_focus: self.name_focus,
            search: self.search.clone(),
        }
    }
}

/// What the dialog's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Menu,
    MenuClose,
    Pick { name: String },
    /// Enter in the search: its first match.
    PickFirst,
    Name { text: String },
    Search { text: String },
    NoParent,
    Start { v: String },
    Setup,
    Sync,
    Shortcode { emoji: String },
    Escape,
    Create,
    Close,
}

#[derive(Serialize)]
struct RefRow {
    name: String,
    label: String,
    detail: String,
    icon: &'static str,
    selected: bool,
}

#[derive(Serialize)]
struct SyncRow {
    text: String,
    action: String,
}

#[derive(Serialize)]
struct Shortcode {
    code: String,
    emoji: String,
}

#[derive(Serialize)]
struct Props {
    /// Where it starts from (the picker's label).
    from: String,
    menu: bool,
    refs: Vec<RefRow>,
    /// The name is a pull request (`#123` or its URL).
    pr: bool,
    /// The branch it will get.
    branch: String,
    parent: Option<String>,
    start: &'static str,
    /// The setup policy when the repository has a setup script.
    setup: Option<&'static str>,
    run_setup: bool,
    sync: Option<SyncRow>,
    shortcodes: Vec<Shortcode>,
    name: String,
    name_rev: u64,
    name_focus: u64,
    search: String,
}

impl Render for NewWorktree {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put_focus("worktree", &self.focus);
        let me = cx.entity().downgrade();
        crate::jsui::surface("worktree", "worktree-surface").props(self.props()).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("new worktree: {e}")),
        })
    }
}
