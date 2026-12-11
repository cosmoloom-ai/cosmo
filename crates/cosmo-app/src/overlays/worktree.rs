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

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::worktree_create::{self as wtc, CreateRequest, Divergence, RefChoice, RefKind};
use cosmo_core::worktree_meta::{self, Origin, SetupPolicy};
use cosmo_core::git;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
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
    name: Entity<InputState>,
    /// The picker's search field.
    search: Entity<InputState>,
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
    _subs: Vec<Subscription>,
}

impl NewWorktree {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let prefill = NEXT_NAME.lock().ok().and_then(|mut n| n.take()).unwrap_or_default();
        let name = cx.new(|cx| InputState::new(window, cx).placeholder(t("wt.new_placeholder_blank")).default_value(prefill));
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("wt.from_search")));
        let sub = cx.subscribe_in(&name, window, |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::PressEnter { .. } => this.create(cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        });
        let sub2 = cx.subscribe_in(&search, window, |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::Change => this.search_refs(cx),
            InputEvent::PressEnter { .. } => {
                if let Some(r) = this.refs.first().cloned() {
                    this.pick(r.name, cx);
                }
            }
            _ => {}
        });
        let from = state.read(cx).base.clone();
        let parent = NEXT_PARENT.lock().ok().and_then(|mut p| p.take());
        let mut this = Self {
            state,
            name,
            search,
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
            _subs: vec![sub, sub2],
        };
        this.load(cx);
        this
    }

    pub fn focus_target(&self, cx: &App) -> FocusHandle {
        self.name.read(cx).focus_handle(cx)
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        let Some(ws) = self.state.read(cx).ws.clone() else { return };
        let root = ws.root.clone();
        let parent = self.parent.clone();
        let job = blocking(cx, move || {
            let base = cosmo_core::source_control::default_base_ref(&root).or_else(|| git::current_branch(&root)).unwrap_or_else(|| "main".into());
            // A child starts from its parent's branch (stacking).
            let parent_branch = parent.as_deref().and_then(git::current_branch);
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
                    this.refs = refs;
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

    fn search_refs(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
        let q = self.search.read(cx).value().to_string();
        let job = blocking(cx, move || wtc::search_refs(&root, &q));
        cx.spawn(async move |this, cx| {
            if let Some(refs) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.refs = refs;
                    cx.notify();
                });
            }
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
    fn pr(&self, cx: &App) -> Option<u64> {
        let v = self.name.read(cx).value().to_string();
        let v = v.trim();
        (v.starts_with('#') || v.contains("/pull/")).then(|| wtc::parse_pr_ref(v)).flatten()
    }

    fn create(&mut self, cx: &mut Context<Self>) {
        let Some(ws) = self.state.read(cx).ws.clone() else { return };
        let pr = self.pr(cx);
        let name = self.name.read(cx).value().trim().to_string();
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

    fn ref_icon(kind: RefKind) -> IconName {
        match kind {
            RefKind::Local => IconName::GitBranch,
            RefKind::Remote => IconName::Cloud,
            RefKind::Commit => IconName::GitCommitHorizontal,
        }
    }

    fn picker(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let focused = is_focused(&self.search, window, cx);
        let mut items: Vec<AnyElement> = vec![div().px(px(8.)).pb(px(4.)).child(text_field(&self.search, focused, cx).h(px(28.))).into_any_element()];
        for (i, r) in self.refs.iter().take(80).enumerate() {
            let name = r.name.clone();
            let label = if r.kind == RefKind::Commit { format!("{} \u{b7} {}", r.name, r.detail) } else { r.name.clone() };
            let is_base = r.name == self.base;
            items.push(
                menu_row(
                    ("from", i),
                    Some(ico(Self::ref_icon(r.kind), 14., p.fg3).into_any_element()),
                    label,
                    Some(div().text_size(px(11.)).text_color(p.fg3).child(if is_base { t("wt.base_ref") } else if r.kind == RefKind::Commit { String::new() } else { r.detail.clone() }).into_any_element()),
                    r.name == self.from,
                    cx,
                )
                .on_click(cx.listener(move |this, _, _, cx| this.pick(name.clone(), cx)))
                .into_any_element(),
            );
        }
        if self.refs.is_empty() {
            items.push(menu_label(t("palette.no_results"), cx));
        }
        menu_w(
            items,
            420.,
            cx.listener(|this, _, _, cx| {
                this.menu = false;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    fn sync_notice(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let s = self.sync.as_ref()?;
        let (text, action, undo) = match s {
            SyncState::Offer(d) => (tf("wt.sync_offer", &[("branch", &d.local), ("n", &d.local_only.to_string()), ("remote", &d.remote)]), t("wt.sync"), false),
            SyncState::Synced(d, b) => (tf("wt.synced", &[("branch", &d.local), ("backup", b)]), t("wt.undo"), true),
        };
        Some(
            row()
                .gap(px(10.))
                .px(px(12.))
                .py(px(8.))
                .rounded(px(8.))
                .bg(p.st_wait_soft)
                .child(ico(IconName::Info, 14., p.st_wait_text))
                .child(div().flex_1().min_w_0().text_size(px(12.)).line_height(px(17.)).text_color(p.fg2).child(text))
                .child(btn("wt-sync", if self.syncing { t("wt.syncing") } else { action }, Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    if !this.syncing {
                        this.do_sync(undo, cx);
                    }
                })))
                .into_any_element(),
        )
    }

    /// The name field's `:shortcode` suggestions.
    fn shortcodes(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let value = self.name.read(cx).value().to_string();
        let q = wtc::typing_shortcode(&value)?;
        let found = wtc::shortcode_matches(q, 6);
        if found.is_empty() {
            return None;
        }
        let items: Vec<AnyElement> = found
            .into_iter()
            .enumerate()
            .map(|(i, (code, emoji))| {
                let emoji = emoji.to_string();
                menu_row(("wt-sc", i), Some(div().w(px(18.)).child(emoji.clone()).into_any_element()), format!(":{code}:"), None, false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| {
                        let v = this.name.read(cx).value().to_string();
                        let cut = v.rfind(':').unwrap_or(v.len());
                        let next = format!("{}{}", &v[..cut], emoji);
                        this.name.update(cx, |s, cx| {
                            s.set_value(next, window, cx);
                            s.focus(window, cx);
                        });
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let p = pal(cx);
        Some(col().mt(px(4.)).py(px(2.)).rounded(px(8.)).bg(p.raised).shadow(p.pop_shadow()).children(items).into_any_element())
    }
}

impl Render for NewWorktree {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let focused = is_focused(&self.name, window, cx);
        let name = self.name.read(cx).value().to_string();
        let pr = self.pr(cx);
        let branch = match pr {
            Some(n) => tf("wt.from_pr", &[("n", &n.to_string())]),
            None if name.trim().is_empty() => t("wt.generated_name"),
            None => wtc::branch_from_name(&wtc::expand_shortcodes(name.trim())),
        };
        let from_label = if self.from.is_empty() { t("wt.head") } else { self.from.clone() };
        let from = col()
            .child(select("wt-from", from_label, Some(ico(IconName::GitBranch, 14., p.fg3).into_any_element()), self.menu, cx).on_click(cx.listener(|this, _, window, cx| {
                this.menu = !this.menu;
                if this.menu {
                    this.search.update(cx, |s, cx| s.focus(window, cx));
                }
                cx.notify();
            })))
            .when(self.menu, |d| d.child(self.picker(window, cx)));
        let parent = self.parent.as_ref().map(|par| {
            let label = par.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            row()
                .gap(px(8.))
                .child(ico(IconName::ListTree, 14., p.fg3))
                .child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(label))
                .child(icon_button_sized("wt-parent-x", IconName::X, t("side.no_parent"), 22., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                    this.parent = None;
                    cx.notify();
                })))
        });
        let start = segmented(cx)
            .child(seg("wt-start-term", t("wt.start_terminal"), self.start == Start::Terminal, cx).on_click(cx.listener(|this, _, _, cx| {
                this.start = Start::Terminal;
                cx.notify();
            })))
            .child(seg("wt-start-session", t("wt.start_session"), self.start == Start::Session, cx).on_click(cx.listener(|this, _, _, cx| {
                this.start = Start::Session;
                cx.notify();
            })))
            .child(seg("wt-start-none", t("wt.start_nothing"), self.start == Start::Nothing, cx).on_click(cx.listener(|this, _, _, cx| {
                this.start = Start::Nothing;
                cx.notify();
            })));
        let setup = self.has_setup.then(|| match self.policy {
            SetupPolicy::Ask => row()
                .id("wt-run-setup")
                .gap(px(8.))
                .cursor_pointer()
                .child(switch("wt-setup-switch", self.run_setup, cx))
                .child(div().text_size(px(13.)).text_color(p.fg).child(t("wt.run_setup")))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.run_setup = !this.run_setup;
                    cx.notify();
                }))
                .into_any_element(),
            SetupPolicy::Run => div().text_size(px(12.)).text_color(p.fg3).child(t("wt.setup_runs")).into_any_element(),
            SetupPolicy::Skip => div().text_size(px(12.)).text_color(p.fg3).child(t("wt.setup_skipped")).into_any_element(),
        });
        let shortcodes = self.shortcodes(cx);
        let sync = self.sync_notice(cx);
        modal(cx)
            .id("new-worktree")
            .w(px(500.))
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    if !std::mem::take(&mut this.menu) {
                        cx.emit(WorktreeEvent::Done);
                    }
                    cx.notify();
                }
            }))
            .child(modal_header(
                t("sidebar.new_worktree"),
                Some(ico(IconName::GitBranch, 16., p.accent_text).into_any_element()),
                None,
                icon_button_sized("wt-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(WorktreeEvent::Done))),
                cx,
            ))
            .child(
                col()
                    .p(px(20.))
                    .gap(px(16.))
                    .child(field(t("wt.name"), col().child(text_field(&self.name, focused, cx)).children(shortcodes), cx))
                    .when(pr.is_none(), |d| d.child(field(t("wt.branch_from"), from, cx)))
                    .children(sync)
                    .children(parent.map(|par| field(t("side.parent"), par, cx)))
                    .child(field(t("wt.start_with"), start, cx))
                    .children(setup)
                    .child(row().gap(px(6.)).font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg3).child(ico(if pr.is_some() { IconName::GitPullRequest } else { IconName::GitBranch }, 12., p.fg3)).child(branch)),
            )
            .child(modal_footer(
                div().text_size(px(12.)).text_color(p.fg3).child(t("wt.background_hint")),
                row()
                    .gap(px(8.))
                    .child(btn("wt-cancel", t("common.cancel"), Btn::Ghost, false, cx).on_click(cx.listener(|_, _, _, cx| cx.emit(WorktreeEvent::Done))))
                    .child(btn("wt-create", t("wt.create"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.create(cx)))),
                cx,
            ))
    }
}
