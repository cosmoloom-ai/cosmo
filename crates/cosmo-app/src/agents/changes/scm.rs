//! Source control inside the Changes panel: the commit area (the
//! branch row with its picker and +/− chip, message, ✨ draft, one primary
//! button that walks stage → commit → publish / push / pull / force push
//! with lease → Create PR, and a menu with the other steps and Amend), the
//! failed-commit details with Fix with AI, the conflict row of a paused
//! merge / rebase / cherry-pick / revert, the Create PR composer (title,
//! description, base, draft, ✨ draft with AI, Stack this PR above #N) and
//! the branch's pull request (see [`super::pr`] for its page). The
//! decisions and git / gh calls live in `cosmo_core::source_control`,
//! `git_ops`, `gh`, `gh_actions` and `sc_ai` (prompts and action recipes);
//! everything blocking runs off the UI thread.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::pr::Sub;
use super::{Ask, ChangesPanel};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::gh::{self, CommentGroup, GhError, NewPr, PullDetail};
use cosmo_core::gh_actions as gha;
use cosmo_core::git;
use cosmo_core::git_ops;
use cosmo_core::sc_ai::{self, Action, PromptFile, Recipes};
use cosmo_core::source_control::{self as sc, BranchState, Kind, PrFields, PrKnown};
use cosmo_core::work_items::{self, Group};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::*;
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Tab {
    #[default]
    Changes,
    Pr,
}

pub(super) struct Composer {
    title: Entity<InputState>,
    body: Entity<TextareaState>,
    /// The base branch on the host (`main`).
    base: String,
    bases: Vec<String>,
    base_menu: bool,
    draft: bool,
    generating: bool,
    submitting: bool,
    error: Option<String>,
    /// The open PR whose head is the chosen base (number, title): the new
    /// PR can be stacked above it.
    stack_parent: Option<(u64, String)>,
    stack: bool,
}

/// A created pull request (number, URL) and, when it was to be stacked,
/// the stack it joined or why it did not.
type Created = ((u64, String), Option<Result<u64, String>>);

/// A commit git or a hook refused, kept for Fix with AI.
pub(super) struct Failure {
    summary: String,
    output: String,
    message: String,
    files: Vec<PromptFile>,
    open: bool,
}

/// A file step (stage, unstage, discard) clicked while another step ran:
/// it runs next, in order.
type Queued = Box<dyn FnOnce(&mut ChangesPanel, &mut Window, &mut Context<ChangesPanel>)>;

pub(super) struct Scm {
    pub branch: Option<BranchState>,
    pub pr: PrKnown,
    pub pr_detail: Option<PullDetail>,
    /// Why the pull request could not be looked up (`gh` missing, signed out…).
    pub pr_error: Option<String>,
    /// The branch the last lookup was for.
    pr_for: Option<String>,
    pub message: Entity<TextareaState>,
    /// i18n key of the step running now.
    busy: Option<&'static str>,
    /// File steps waiting for it ([`ChangesPanel::file_step`]).
    queued: std::collections::VecDeque<Queued>,
    error: Option<String>,
    menu: bool,
    drafting: bool,
    pub composer: Option<Composer>,
    failure: Option<Failure>,
    branch_menu: bool,
    pub branch_query: Entity<InputState>,
    branch_list: Vec<String>,
    /// Abort is clicked twice (confirmation).
    abort_armed: bool,
    /// The last Continue failed: the row offers Retry.
    continue_failed: bool,
    comments: Option<Result<Vec<CommentGroup>, String>>,
    comments_for: Option<u64>,
    comments_loading: bool,
    picked: HashSet<String>,
    show_resolved: bool,
    pub tab: Tab,
}

impl Scm {
    pub fn new(window: &mut Window, cx: &mut App) -> Scm {
        let message = cx.new(|cx| TextareaState::new(window, cx).auto_grow(1, 6).placeholder(t("sc.message_placeholder")));
        let branch_query = cx.new(|cx| InputState::new(window, cx).placeholder(t("sc.branch_search")));
        Scm {
            branch: None,
            pr: PrKnown::Loading,
            pr_detail: None,
            pr_error: None,
            pr_for: None,
            message,
            busy: None,
            queued: Default::default(),
            error: None,
            menu: false,
            drafting: false,
            composer: None,
            failure: None,
            branch_menu: false,
            branch_query,
            branch_list: vec![],
            abort_armed: false,
            continue_failed: false,
            comments: None,
            comments_for: None,
            comments_loading: false,
            picked: HashSet::new(),
            show_resolved: false,
            tab: Tab::Changes,
        }
    }

    /// The review feedback, once loaded.
    pub fn comments_ok(&self) -> Option<&Vec<CommentGroup>> {
        match &self.comments {
            Some(Ok(v)) => Some(v),
            _ => None,
        }
    }

    /// Another session: forget what was known about the last one.
    pub fn reset(&mut self) {
        self.branch = None;
        self.pr = PrKnown::Loading;
        self.pr_detail = None;
        self.pr_error = None;
        self.pr_for = None;
        self.busy = None;
        self.error = None;
        self.menu = false;
        self.composer = None;
        self.failure = None;
        self.branch_menu = false;
        self.abort_armed = false;
        self.continue_failed = false;
        self.comments = None;
        self.comments_for = None;
        self.picked.clear();
        self.tab = Tab::Changes;
    }
}

/// Watch the branch search so the picker filters as the user types.
pub(super) fn watch_inputs(this: &ChangesPanel, cx: &mut Context<ChangesPanel>) -> Subscription {
    cx.subscribe(&this.scm.branch_query, |this, _, ev: &InputEvent, cx| match ev {
        InputEvent::Change => cx.notify(),
        InputEvent::PressEnter { .. } => {
            let q = this.scm.branch_query.read(cx).value().trim().to_string();
            if !q.is_empty() && !this.scm.branch_list.contains(&q) {
                this.create_branch(q, cx);
            }
        }
        _ => {}
    })
}

/// Short label of a pull request's state, with its tone.
fn pr_state(d: &PullDetail) -> (Tone, String) {
    match (d.state.as_str(), d.is_draft, d.review_decision.as_str()) {
        ("MERGED", _, _) => (Tone::Info, t("git.merged")),
        ("CLOSED", _, _) => (Tone::Neutral, t("git.closed")),
        (_, true, _) => (Tone::Neutral, t("git.draft_pr")),
        (_, _, "APPROVED") => (Tone::Ok, t("git.approved")),
        (_, _, "CHANGES_REQUESTED") => (Tone::Err, t("git.changes_requested")),
        _ => (Tone::Accent, t("git.open")),
    }
}

/// A small check box.
fn check_box(on: bool, cx: &App) -> AnyElement {
    let p = pal(cx);
    ico(if on { IconName::SquareCheck } else { IconName::Square }, 14., if on { p.accent_text } else { p.fg3 }).into_any_element()
}

impl ChangesPanel {
    // ---- loading ----------------------------------------------------------------

    /// Look up the branch's pull request (when the branch is known and moved).
    pub(super) fn load_pr(&mut self, force: bool, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        let Some(branch) = state.branch.clone() else {
            self.scm.pr = PrKnown::None;
            self.scm.pr_detail = None;
            return;
        };
        if !force && self.scm.pr_for.as_deref() == Some(branch.as_str()) {
            return;
        }
        self.scm.pr_for = Some(branch.clone());
        // A refresh of a known pull request stays quiet (no "checking").
        if !(force && self.scm.pr_detail.is_some()) {
            self.scm.pr = PrKnown::Loading;
        }
        cx.notify();
        let job = blocking(cx, move || gh::pr_for_branch(&cwd, &branch));
        let for_cwd = self.cwd.clone();
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                if this.cwd != for_cwd {
                    return;
                }
                match res {
                    Ok(Some(d)) => {
                        this.scm.pr = PrKnown::of_state(&d.state);
                        if this.scm.comments_for != Some(d.number) {
                            this.scm.comments = None;
                            this.scm.picked.clear();
                        }
                        this.scm.pr_detail = Some(d);
                        this.scm.pr_error = None;
                        if this.scm.tab == Tab::Pr {
                            this.load_comments(cx);
                        }
                    }
                    Ok(None) => {
                        this.scm.pr = PrKnown::None;
                        this.scm.pr_detail = None;
                        this.scm.pr_error = None;
                    }
                    Err(e) => {
                        this.scm.pr = PrKnown::Unavailable;
                        this.scm.pr_detail = None;
                        this.scm.pr_error = Some(e.message());
                    }
                }
                if this.scm.pr_detail.is_none() && this.scm.tab == Tab::Pr {
                    this.scm.tab = Tab::Changes;
                }
                this.after_pr_loaded(cx);
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn reload_comments(&mut self, cx: &mut Context<Self>) {
        self.scm.comments = None;
        self.load_comments(cx);
    }

    fn load_comments(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(number)) = (self.cwd.clone(), self.scm.pr_detail.as_ref().map(|d| d.number)) else { return };
        if self.scm.comments_loading {
            return;
        }
        self.scm.comments_loading = true;
        cx.notify();
        let job = blocking(cx, move || gh::review_comments(&cwd, number));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                this.scm.comments_loading = false;
                if this.scm.pr_detail.as_ref().map(|d| d.number) == Some(number) {
                    // Unresolved feedback is picked by default (what the agent should fix).
                    if let Ok(groups) = &res
                        && this.scm.comments_for != Some(number)
                    {
                        this.scm.picked = groups.iter().filter(|g| !g.resolved()).map(|g| g.key()).collect();
                    }
                    this.scm.comments_for = Some(number);
                    this.scm.comments = Some(res.map_err(|e| e.message()));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn set_tab(&mut self, tab: Tab, cx: &mut Context<Self>) {
        self.scm.tab = tab;
        if tab == Tab::Pr {
            if self.scm.comments.is_none() {
                self.load_comments(cx);
            }
            self.load_pr_page(false, cx);
        }
        cx.notify();
    }

    pub(super) fn toast(&self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    // ---- steps --------------------------------------------------------------------

    /// Run a step off the UI thread; when it ends, reload the branch (and its
    /// pull request after remote steps), then `then` runs with the result.
    pub(super) fn run_step(
        &mut self,
        busy: &'static str,
        work: impl FnOnce(&std::path::Path, &BranchState) -> anyhow::Result<()> + Send + 'static,
        then: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>) + 'static,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        if self.scm.busy.is_some() {
            return;
        }
        self.scm.busy = Some(busy);
        self.scm.error = None;
        self.scm.failure = None;
        self.scm.menu = false;
        self.scm.branch_menu = false;
        cx.notify();
        let job = blocking(cx, move || work(&cwd, &state));
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update_in(cx, |this, window, cx| {
                this.scm.busy = None;
                match res {
                    Ok(()) => then(this, window, cx),
                    Err(e) => match e.downcast_ref::<sc::CommitFailure>() {
                        // A refused commit keeps its output for Fix with AI.
                        Some(f) => {
                            let files = this.status.iter().filter(|c| git_ops::in_index(c)).map(|c| PromptFile { path: c.path.clone(), status: c.code.trim().chars().next().unwrap_or('M').to_string(), area: "staged".into() }).collect();
                            this.scm.failure = Some(Failure { summary: f.summary.clone(), output: f.output.clone(), message: this.message_text(cx), files, open: false });
                        }
                        None => this.scm.error = Some(format!("{e:#}")),
                    },
                }
                this.reload(cx);
                this.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
                cx.notify();
                if let Some(next) = this.scm.queued.pop_front() {
                    next(this, window, cx);
                }
            });
        })
        .detach();
    }

    /// A step on files (stage, unstage, discard): one clicked while another
    /// step runs is not dropped but runs after it, in order (the list can
    /// show the new state before the step that made it has finished).
    /// Commit, push and the like stay one at a time ([`Self::run_step`]).
    pub(super) fn file_step(
        &mut self,
        busy: &'static str,
        work: impl FnOnce(&std::path::Path, &BranchState) -> anyhow::Result<()> + Send + 'static,
        then: impl FnOnce(&mut Self, &mut Window, &mut Context<Self>) + 'static,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        const MAX_QUEUED: usize = 32;
        if self.scm.busy.is_none() {
            self.run_step(busy, work, then, window, cx);
        } else if self.scm.queued.len() < MAX_QUEUED {
            self.scm.queued.push_back(Box::new(move |this, window, cx| this.file_step(busy, work, then, window, cx)));
        }
    }

    fn message_text(&self, cx: &App) -> String {
        self.scm.message.read(cx).value().trim().to_string()
    }

    fn clear_message(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.scm.message.update(cx, |s, cx| s.set_value("", window, cx));
    }

    fn primary_action(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
        if kind == Kind::CreatePr {
            return self.create_pr(window, cx);
        }
        let message = self.message_text(cx);
        let busy = match kind {
            Kind::Stage => "sc.staging",
            Kind::ForcePush => "sc.force_pushing",
            Kind::Commit => "sc.committing",
            Kind::Publish => "sc.publishing",
            Kind::Push => "sc.pushing",
            Kind::Pull => "sc.pulling",
            Kind::Sync => "sc.syncing",
            Kind::CreatePr => "sc.preparing",
        };
        self.run_step(
            busy,
            move |cwd, s| sc::run_action(cwd, s, kind, &message),
            move |this, window, cx| {
                match kind {
                    Kind::Stage => return,
                    Kind::Commit => this.clear_message(window, cx),
                    _ => this.scm.pr_for = None,
                }
                let done = match kind {
                    Kind::ForcePush => "sc.force_pushed",
                    Kind::Commit => "sc.committed",
                    Kind::Publish => "sc.published",
                    Kind::Pull => "sc.pulled",
                    Kind::Sync => "sc.synced",
                    _ => "sc.pushed",
                };
                this.toast(t(done), false, cx);
            },
            window,
            cx,
        );
    }

    /// Commit, then publish or push (Commit & Push).
    fn commit_and_push(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let message = self.message_text(cx);
        self.run_step(
            "sc.committing",
            move |cwd, s| {
                sc::commit_all(cwd, &message)?;
                if s.upstream.is_some() { sc::push(cwd) } else { sc::run_action(cwd, s, Kind::Publish, "") }
            },
            |this, window, cx| {
                this.clear_message(window, cx);
                this.scm.pr_for = None;
                this.toast(t("sc.pushed"), false, cx);
            },
            window,
            cx,
        );
    }

    fn fetch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.run_step("sc.fetching", |cwd, _| sc::fetch(cwd), |_, _, _| {}, window, cx);
    }

    /// Commit → Amend. A commit already on the upstream asks first.
    fn start_amend(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        self.scm.menu = false;
        let job = blocking(cx, move || git_ops::head_pushed(&cwd));
        cx.spawn_in(window, async move |this, cx| {
            let pushed = job.await.unwrap_or(true);
            let _ = this.update_in(cx, |this, window, cx| {
                if pushed {
                    this.ask = Some(Ask::AmendPushed);
                    cx.notify();
                } else {
                    this.amend(false, window, cx);
                }
            });
        })
        .detach();
    }

    pub(super) fn amend(&mut self, _confirmed: bool, window: &mut Window, cx: &mut Context<Self>) {
        let message = self.message_text(cx);
        self.run_step(
            "sc.amending",
            move |cwd, _| sc::amend(cwd, &message),
            |this, window, cx| {
                this.clear_message(window, cx);
                this.toast(t("sc.amended"), false, cx);
            },
            window,
            cx,
        );
    }

    pub(super) fn scm_close_menu(&mut self) {
        self.scm.menu = false;
    }

    fn force_push(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.primary_action(Kind::ForcePush, window, cx);
    }

    /// Start an agent in this checkout for a Source Control AI action
    /// (Fix with AI, Resolve with AI, Fix broken checks), with the action's
    /// recipe: its agent, model, effort and prompt template. A repair
    /// prompt only: the agent is told not to commit or push.
    pub(super) fn hand_to_agent(&mut self, action: Action, title: String, base_prompt: String, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        let recipe = Recipes::load().resolve(self.root.as_deref(), action);
        let branch = self.scm.branch.as_ref().and_then(|b| b.branch.clone()).unwrap_or_default();
        let prompt = sc_ai::recipe_prompt(&recipe, &base_prompt, &[("branch", &branch)]);
        self.state.update(cx, |s, cx| {
            let mut seat = s.config.default_seat("agent");
            if let Some(a) = recipe.agent {
                let ps = s.config.provider(a);
                seat = cosmo_core::crew::Seat { agent: a, model: ps.default_model, effort: ps.default_effort, permission: ps.default_permission, ..seat };
            }
            if let Some(m) = recipe.model.filter(|m| !m.trim().is_empty()) {
                seat.model = m;
            }
            if let Some(e) = recipe.effort {
                seat.effort = e;
            }
            s.start_run(cosmo_core::orchestrator::RunSpec {
                title,
                prompt,
                seat,
                crew_id: None,
                task_id: None,
                placement: cosmo_core::tasks::Placement::Main,
                cwd: Some(cwd),
                parent: None,
                is_leader: true,
                plain: true,
            });
            cx.notify();
        });
    }

    /// Fix with AI from a failed commit.
    fn fix_commit(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(f)) = (self.cwd.clone(), self.scm.failure.as_ref()) else { return };
        let prompt = sc_ai::fix_commit_failure_prompt(&cwd, &f.message, &f.output, &f.files);
        let title = t("sc.fix_commit_title");
        self.hand_to_agent(Action::FixCommitFailure, title, prompt, cx);
    }

    /// Resolve with AI: the paused operation and its conflicted files.
    fn resolve_conflicts(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.as_ref()) else { return };
        let Some(op) = state.operation.or((state.conflicts > 0).then_some(git_ops::Operation::Merge)) else { return };
        let conflicts: Vec<(String, &str)> = self.status.iter().filter(|c| git_ops::is_conflict(&c.code)).map(|c| (c.path.clone(), git_ops::conflict_label(&c.code))).collect();
        let prompt = sc_ai::resolve_conflicts_prompt(op, &cwd, &conflicts);
        let title = tf("sc.resolve_title", &[("op", &t(op.key()))]);
        self.hand_to_agent(Action::ResolveConflicts, title, prompt, cx);
    }

    fn continue_op(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(op) = self.scm.branch.as_ref().and_then(|b| b.operation) else { return };
        self.scm.continue_failed = false;
        self.run_step(
            "sc.continuing",
            move |cwd, _| git_ops::continue_operation(cwd, op),
            |this, _, cx| {
                this.scm.continue_failed = false;
                this.toast(t("sc.continued"), false, cx);
            },
            window,
            cx,
        );
        // run_step reports a failure in `error`; the row then offers Retry.
        self.scm.continue_failed = true;
    }

    fn abort_op(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(op) = self.scm.branch.as_ref().and_then(|b| b.operation) else { return };
        if !self.scm.abort_armed {
            self.scm.abort_armed = true;
            cx.notify();
            return;
        }
        self.scm.abort_armed = false;
        self.run_step("sc.aborting", move |cwd, _| git_ops::abort_operation(cwd, op), |this, _, cx| this.toast(t("sc.aborted"), false, cx), window, cx);
    }

    // ---- the branch picker (G9) ----------------------------------------------------

    fn open_branches(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.scm.branch_menu = !self.scm.branch_menu;
        if !self.scm.branch_menu {
            cx.notify();
            return;
        }
        self.scm.branch_query.update(cx, |s, cx| s.set_value("", window, cx));
        let h = self.scm.branch_query.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        if let Some(cwd) = self.cwd.clone() {
            let job = blocking(cx, move || {
                let mut v = git_ops::local_branches(&cwd);
                v.extend(git_ops::remote_branches(&cwd));
                v
            });
            cx.spawn(async move |this, cx| {
                if let Some(list) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.scm.branch_list = list;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        cx.notify();
    }

    fn switch_branch(&mut self, name: String, cx: &mut Context<Self>) {
        self.scm.branch_menu = false;
        self.branch_step("sc.switching", name, false, cx);
    }

    fn create_branch(&mut self, name: String, cx: &mut Context<Self>) {
        self.scm.branch_menu = false;
        self.branch_step("sc.creating_branch", name, true, cx);
    }

    /// Switch or create without a window (the picker's Enter comes from an
    /// input event).
    fn branch_step(&mut self, busy: &'static str, name: String, create: bool, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        if self.scm.busy.is_some() {
            return;
        }
        self.scm.busy = Some(busy);
        self.scm.error = None;
        cx.notify();
        let job = blocking(cx, move || if create { git_ops::create_branch(&cwd, &name) } else { git_ops::switch_branch(&cwd, &name) });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.scm.busy = None;
                match res {
                    Ok(()) => this.scm.pr_for = None,
                    Err(e) => this.scm.error = Some(format!("{e:#}")),
                }
                this.since_known = false;
                this.reload(cx);
                this.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
                cx.notify();
            });
        })
        .detach();
    }

    /// Create PR: ready → the composer; otherwise commit / publish / push
    /// first (create-PR intent), then the composer.
    fn create_pr(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(state) = self.scm.branch.clone() else { return };
        let message = self.message_text(cx);
        if sc::can_create_pr(&state, self.scm.pr) {
            return self.open_composer(window, cx);
        }
        let Some(steps) = sc::create_pr_intent(&state, !message.is_empty(), self.scm.pr) else { return };
        self.run_step(
            "sc.preparing",
            move |cwd, s| sc::prepare(cwd, s, steps, &message),
            move |this, window, cx| {
                if steps.commit {
                    this.clear_message(window, cx);
                }
                this.open_composer(window, cx);
            },
            window,
            cx,
        );
    }

    /// Open the composer, seeded from the branch's commits (GitHub's own
    /// default) or the repository's pull request template.
    fn open_composer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        let root = self.root.clone().unwrap_or_else(|| cwd.clone());
        let base = state.base_branch().unwrap_or_default();
        let base_ref = state.base.clone().unwrap_or_default();
        let branch = state.branch.clone().unwrap_or_default();
        self.scm.composer = Some(Composer {
            title: cx.new(|cx| InputState::new(window, cx).placeholder(t("sc.pr_title"))),
            body: cx.new(|cx| TextareaState::new(window, cx).auto_grow(6, 14).placeholder(t("sc.pr_body"))),
            base,
            bases: vec![],
            base_menu: false,
            draft: false,
            generating: false,
            submitting: false,
            error: None,
            stack_parent: None,
            stack: false,
        });
        cx.notify();
        self.find_stack_parent(cx);
        let job = blocking(cx, move || {
            let (title, mut body) = sc::seed(&branch, &sc::commits_since(&cwd, &base_ref));
            if body.trim().is_empty() {
                body = sc::pr_template(&root).unwrap_or_default();
            }
            let mut bases: Vec<String> = git::start_points(&root).iter().map(|b| sc::normalize_base_ref(b)).filter(|b| !b.is_empty() && *b != branch).collect();
            bases.sort();
            bases.dedup();
            (title, body, bases)
        });
        cx.spawn_in(window, async move |this, cx| {
            let Some((title, body, bases)) = job.await else { return };
            let _ = this.update_in(cx, |this, window, cx| {
                let Some(c) = this.scm.composer.as_mut() else { return };
                c.bases = bases;
                c.title.update(cx, |s, cx| s.set_value(title, window, cx));
                c.body.update(cx, |s, cx| s.set_value(body, window, cx));
                cx.notify();
            });
        })
        .detach();
    }

    /// Does the chosen base have an open PR? Then the new one can stack on it.
    fn find_stack_parent(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(c)) = (self.cwd.clone(), self.scm.composer.as_mut()) else { return };
        c.stack_parent = None;
        c.stack = false;
        let base = c.base.clone();
        if base.is_empty() {
            return;
        }
        let job = blocking(cx, move || gha::open_pr_for_head(&cwd, &base).ok().flatten());
        cx.spawn(async move |this, cx| {
            let found = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                if let Some(c) = this.scm.composer.as_mut() {
                    c.stack_parent = found;
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// ✨ in the composer: an agent drafts base, title, description and draft.
    fn generate_pr(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        let Some(c) = self.scm.composer.as_mut() else { return };
        if c.generating || c.submitting {
            return;
        }
        c.generating = true;
        c.error = None;
        let current = PrFields { base: c.base.clone(), title: c.title.read(cx).value().to_string(), body: c.body.read(cx).value().to_string(), draft: c.draft };
        let base_ref = state.base.clone().filter(|b| sc::normalize_base_ref(b) == current.base).unwrap_or_else(|| format!("origin/{}", current.base));
        let (settings, model, recipe) = self.text_recipe(Action::PullRequest, cx);
        let linked = self.linked_issue();
        let branch = state.branch.clone().unwrap_or_default();
        cx.notify();
        let job = blocking(cx, move || {
            let base = sc::pr_fields_prompt(&cwd, &base_ref, &current);
            let base_branch = sc::normalize_base_ref(&base_ref);
            let prompt = sc_ai::recipe_prompt(&recipe, &base, &[("branch", &branch), ("baseBranch", &base_branch), ("currentTitle", &current.title), ("currentBody", &current.body), ("linkedIssue", &linked)]);
            let reply = cosmo_core::providers::complete(&settings, &model, &prompt, &cwd)?;
            sc::parse_pr_fields(&reply, &current)
        });
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update_in(cx, |this, window, cx| {
                let Some(c) = this.scm.composer.as_mut() else { return };
                c.generating = false;
                match res {
                    Ok(f) => {
                        c.base = sc::normalize_base_ref(&f.base);
                        c.draft = f.draft;
                        c.title.update(cx, |s, cx| s.set_value(f.title, window, cx));
                        c.body.update(cx, |s, cx| s.set_value(f.body, window, cx));
                    }
                    Err(e) => c.error = Some(format!("{e:#}")),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn submit_pr(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        let Some(c) = self.scm.composer.as_mut() else { return };
        if c.submitting {
            return;
        }
        let pr = NewPr { base: c.base.clone(), head: state.branch.clone().unwrap_or_default(), title: c.title.read(cx).value().trim().to_string(), body: c.body.read(cx).value().to_string(), draft: c.draft };
        let parent = c.stack.then(|| c.stack_parent.as_ref().map(|(n, _)| *n)).flatten();
        c.submitting = true;
        c.error = None;
        cx.notify();
        let job = blocking(cx, move || {
            let created = gh::create_pr(&cwd, &pr)?;
            // Stack this PR above #N (a stack failure keeps the new PR).
            let stacked = parent.map(|p| gha::register_stack(&cwd, p, created.0).map_err(|e| e.message()));
            Ok((created, stacked))
        });
        cx.spawn(async move |this, cx| {
            let res: Result<Created, gh::CreateError> = job.await.unwrap_or(Err(gh::CreateError::Unconfirmed));
            let _ = this.update(cx, |this, cx| {
                match res {
                    Ok(((n, url), stacked)) => {
                        this.scm.composer = None;
                        match stacked {
                            Some(Err(e)) => this.toast(tf("pr.stack_failed", &[("n", &n.to_string()), ("err", &e)]), true, cx),
                            _ => this.toast(tf("sc.pr_created", &[("n", &n.to_string())]), false, cx),
                        }
                        cx.open_url(&url);
                    }
                    Err(gh::CreateError::Exists(Some((n, _)))) => {
                        this.scm.composer = None;
                        this.toast(tf("sc.pr_exists", &[("n", &n.to_string())]), false, cx);
                    }
                    Err(e) => {
                        if let Some(c) = this.scm.composer.as_mut() {
                            c.submitting = false;
                            c.error = Some(e.message());
                        }
                    }
                }
                this.load_pr(true, cx);
                cx.notify();
            });
        })
        .detach();
    }

    /// ✨ in the commit area: an agent drafts the commit message.
    fn draft_message(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        if self.scm.drafting {
            return;
        }
        self.scm.drafting = true;
        self.scm.error = None;
        let (settings, model, recipe) = self.text_recipe(Action::CommitMessage, cx);
        let linked = self.linked_issue();
        let branch = self.scm.branch.as_ref().and_then(|b| b.branch.clone()).unwrap_or_default();
        cx.notify();
        let job = blocking(cx, move || {
            let base = sc::commit_message_prompt(&cwd);
            let prompt = sc_ai::recipe_prompt(&recipe, &base, &[("branch", &branch), ("linkedIssue", &linked)]);
            cosmo_core::providers::complete(&settings, &model, &prompt, &cwd).map(|r| sc::clean_commit_message(&r))
        });
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update_in(cx, |this, window, cx| {
                this.scm.drafting = false;
                match res {
                    Ok(m) => this.scm.message.update(cx, |s, cx| s.set_value(m, window, cx)),
                    Err(e) => this.scm.error = Some(format!("{e:#}")),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// The agent, model and recipe of a text action (commit message, PR
    /// details): the recipe's agent when it names one, else the one-shot
    /// default.
    fn text_recipe(&self, action: Action, cx: &App) -> (cosmo_core::config::ProviderSettings, String, sc_ai::Recipe) {
        let recipe = Recipes::load().resolve(self.root.as_deref(), action);
        let config = &self.state.read(cx).config;
        let settings = recipe.agent.map(|a| config.provider(a)).unwrap_or_else(|| config.oneshot_provider());
        let model = recipe.model.clone().filter(|m| !m.trim().is_empty()).unwrap_or_else(|| "default".into());
        (settings, model, recipe)
    }

    /// The workspace-linked GitHub issue number (`{linkedIssue}`), or "".
    fn linked_issue(&self) -> String {
        self.pr.refs.iter().find(|r| r.group == Group::Issue && r.source == work_items::Source::GitHub).and_then(|r| r.key.rsplit('#').next().map(str::to_string)).unwrap_or_default()
    }

    /// The picked review feedback, as the prompt, to the agent of this
    /// session (or a new agent here when the page follows a folder).
    fn send_comments(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(d)) = (self.cwd.clone(), self.scm.pr_detail.clone()) else { return };
        let Some(Ok(groups)) = &self.scm.comments else { return };
        let picked: Vec<&CommentGroup> = groups.iter().filter(|g| self.scm.picked.contains(&g.key())).collect();
        if picked.is_empty() {
            return;
        }
        let n = picked.len();
        let base = gh::comments_prompt(d.number, &d.title, &d.url, &picked, &cwd);
        let Some(run) = self.run.clone() else {
            let title = tf("sc.resolve_comments_title", &[("n", &d.number.to_string())]);
            return self.hand_to_agent(Action::ResolveComments, title, base, cx);
        };
        let recipe = Recipes::load().resolve(self.root.as_deref(), Action::ResolveComments);
        let prompt = sc_ai::recipe_prompt(&recipe, &base, &[]);
        self.state.update(cx, |s, cx| {
            match s.send_to_run(&run, &prompt) {
                Ok(()) => s.toast(tf("sc.comments_sent", &[("n", &n.to_string())]), false),
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
    }

    // ---- views --------------------------------------------------------------------

    /// The `#12` chip in the panel's header (opens the pull request tab).
    pub(super) fn pr_chip(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let d = self.scm.pr_detail.as_ref()?;
        let (tone, _) = pr_state(d);
        let (passed, failed, pending) = d.check_counts();
        let checks: Option<AnyElement> = if failed > 0 {
            Some(ico(IconName::X, 12., p.st_err).into_any_element())
        } else if pending > 0 {
            Some(status_dot(Status::Working, cx).into_any_element())
        } else if passed > 0 {
            Some(ico(IconName::Check, 12., p.st_done).into_any_element())
        } else {
            None
        };
        Some(
            chip("sc-pr-chip", format!("#{}", d.number), Some(IconName::GitPullRequest), ChipKind::Outline, cx)
                .text_color(tone_color(tone, &p))
                .children(checks)
                .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("sc.pr_tab")).build(w, cx))
                .on_click(cx.listener(|this, _, _, cx| this.set_tab(Tab::Pr, cx)))
                .into_any_element(),
        )
    }

    /// Changes / Pull request, once the branch has one.
    pub(super) fn tabs(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.scm.pr_detail.as_ref()?;
        let tab = self.scm.tab;
        Some(
            row()
                .flex_none()
                .px(px(12.))
                .py(px(8.))
                .child(
                    segmented(cx)
                        .child(seg("sc-tab-changes", t("changes.title"), tab == Tab::Changes, cx).on_click(cx.listener(|this, _, _, cx| this.set_tab(Tab::Changes, cx))))
                        .child(seg("sc-tab-pr", t("sc.pr_tab"), tab == Tab::Pr, cx).on_click(cx.listener(|this, _, _, cx| this.set_tab(Tab::Pr, cx)))),
                )
                .into_any_element(),
        )
    }

    /// Message, ✨, the primary button with its menu, and the last error.
    pub(super) fn commit_area(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let state = self.scm.branch.as_ref()?;
        let message = self.message_text(cx);
        let busy = self.scm.busy.is_some() || self.scm.drafting;
        let pri = sc::primary(state, !message.is_empty(), busy, self.scm.pr);
        let intent = sc::create_pr_intent(state, !message.is_empty(), self.scm.pr);
        let label = match (self.scm.busy, pri.kind) {
            (Some(key), _) => t(key),
            (None, Kind::Stage) => t("sc.stage_all"),
            (None, Kind::ForcePush) => tf("sc.force_push_n", &[("n", &pri.ahead.to_string())]),
            (None, Kind::Commit) => t("sc.commit"),
            (None, Kind::Publish) => t("sc.publish"),
            (None, Kind::Push) => tf("sc.push_n", &[("n", &pri.ahead.to_string())]),
            (None, Kind::Pull) => tf("sc.pull_n", &[("n", &pri.behind.to_string())]),
            (None, Kind::Sync) => tf("sc.sync_n", &[("ahead", &pri.ahead.to_string()), ("behind", &pri.behind.to_string())]),
            (None, Kind::CreatePr) => t("sc.create_pr"),
        };
        let lead = match pri.kind {
            Kind::Stage => IconName::Plus,
            Kind::ForcePush => IconName::ArrowUpFromLine,
            Kind::Commit => IconName::Check,
            Kind::Publish => IconName::CloudUpload,
            Kind::Push => IconName::ArrowUp,
            Kind::Pull => IconName::ArrowDown,
            Kind::Sync => IconName::ArrowUpDown,
            Kind::CreatePr => IconName::GitPullRequest,
        };
        let kind = pri.kind;
        let enabled = pri.enabled;
        let tip = match (pri.kind, &state.upstream) {
            (Kind::ForcePush, Some(u)) => tf("sc.force_push_title", &[("n", &u.ahead.to_string()), ("behind", &u.behind.to_string()), ("upstream", &u.name)]),
            _ => t(pri.reason),
        };
        let primary = hit("sc-primary")
            .flex_1()
            .min_w_0()
            .h(px(28.))
            .px(px(10.))
            .flex()
            .flex_row()
            .items_center()
            .justify_center()
            .gap(px(6.))
            .rounded_l(px(6.))
            .border_1()
            .border_color(p.line_strong)
            .text_size(px(12.))
            .font_weight(FontWeight::MEDIUM)
            .text_color(p.fg)
            .when(!enabled, |d| d.opacity(0.5))
            .when(enabled, |d| d.cursor_pointer().hover(|s| s.bg(p.hover)))
            .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
            .child(if self.scm.busy.is_some() { status_dot(Status::Working, cx).into_any_element() } else { ico(lead, 13., p.fg2).into_any_element() })
            .child(div().min_w_0().truncate().child(label))
            .on_click(cx.listener(move |this, _, window, cx| {
                if enabled {
                    this.primary_action(kind, window, cx);
                }
            }));
        let chevron = hit("sc-more")
            .w(px(28.))
            .h(px(28.))
            .flex()
            .items_center()
            .justify_center()
            .rounded_r(px(6.))
            .border_1()
            .border_l_0()
            .border_color(p.line_strong)
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("sc.more")).build(w, cx))
            .child(ico(IconName::ChevronDown, 13., p.fg2))
            .on_click(cx.listener(|this, _, _, cx| {
                this.scm.menu = !this.scm.menu;
                cx.notify();
            }));
        // The menu: the steps the primary button does not show now.
        let has_changes = state.changes > 0;
        let item = |id: &'static str, label: String, on: bool, cx: &mut Context<Self>| {
            menu_row(id, None, label, None, false, cx).when(!on, |d| d.opacity(0.45))
        };
        let mut items: Vec<AnyElement> = Vec::new();
        let can_commit_push = has_changes && !message.is_empty() && !busy && (state.upstream.is_some() || (state.remote.is_some() && state.branch.is_some()));
        items.push(item("sc-m-commit-push", t("sc.commit_push"), can_commit_push, cx).on_click(cx.listener(move |this, _, window, cx| {
            if can_commit_push {
                this.commit_and_push(window, cx);
            }
        })).into_any_element());
        let push_kind = if state.upstream.is_some() { Kind::Push } else { Kind::Publish };
        let can_push = !busy && match &state.upstream {
            Some(u) => u.ahead > 0 && u.behind == 0,
            None => state.remote.is_some() && state.branch.is_some(),
        };
        items.push(item("sc-m-push", if push_kind == Kind::Push { t("sc.push") } else { t("sc.publish") }, can_push, cx).on_click(cx.listener(move |this, _, window, cx| {
            if can_push {
                this.primary_action(push_kind, window, cx);
            }
        })).into_any_element());
        let can_pull = !busy && state.upstream.as_ref().is_some_and(|u| u.behind > 0);
        items.push(item("sc-m-pull", t("sc.pull"), can_pull, cx).on_click(cx.listener(move |this, _, window, cx| {
            if can_pull {
                this.primary_action(Kind::Pull, window, cx);
            }
        })).into_any_element());
        let can_fetch = !busy && state.remote.is_some();
        items.push(item("sc-m-fetch", t("sc.fetch"), can_fetch, cx).on_click(cx.listener(move |this, _, window, cx| {
            if can_fetch {
                this.fetch(window, cx);
            }
        })).into_any_element());
        // Commit → Amend: explicit, a pushed commit asks first.
        let can_amend = !busy && state.branch.is_some() && state.conflicts == 0;
        items.push(item("sc-m-amend", t("sc.amend"), can_amend, cx).on_click(cx.listener(move |this, _, window, cx| {
            if can_amend {
                this.start_amend(window, cx);
            }
        })).into_any_element());
        // Force push with lease: separate, never a fallback for Push.
        let can_force = !busy && state.upstream.as_ref().is_some_and(|u| u.ahead > 0 || u.behind > 0);
        let force_label = match &state.upstream {
            Some(u) if state.force_lease => tf("sc.force_push_title", &[("n", &u.ahead.to_string()), ("behind", &u.behind.to_string()), ("upstream", &u.name)]),
            _ => t("sc.force_push"),
        };
        items.push(item("sc-m-force", force_label, can_force, cx).on_click(cx.listener(move |this, _, window, cx| {
            if can_force {
                this.force_push(window, cx);
            }
        })).into_any_element());
        items.push(menu_sep(cx));
        let can_pr = !busy && (sc::can_create_pr(state, self.scm.pr) || intent.is_some());
        let pr_label = match intent {
            Some(s) if s.commit => t("sc.commit_create_pr"),
            Some(_) => t("sc.push_create_pr"),
            None => t("sc.create_pr"),
        };
        items.push(item("sc-m-pr", pr_label, can_pr, cx).on_click(cx.listener(move |this, _, window, cx| {
            this.scm.menu = false;
            if can_pr {
                this.create_pr(window, cx);
            }
        })).into_any_element());
        items.push(menu_sep(cx));
        items.push(item("sc-m-recipes", t("recipe.open"), true, cx).on_click(cx.listener(|this, _, window, cx| this.open_recipes(window, cx))).into_any_element());
        let menu = self.scm.menu.then(|| {
            div().child(menu_w(
                items,
                220.,
                cx.listener(|this, _, _, cx| {
                    this.scm.menu = false;
                    cx.notify();
                }),
                cx,
            ))
        });
        let draft_tip = if self.scm.drafting { t("sc.drafting") } else { t("sc.draft_message") };
        let can_draft = has_changes && message.is_empty() && !busy;
        let draft = icon_button_sized("sc-draft", IconName::Sparkles, draft_tip, 24., 13., cx)
            .when(!can_draft, |d| d.opacity(0.4))
            .on_click(cx.listener(move |this, _, window, cx| {
                if can_draft {
                    this.draft_message(window, cx);
                }
            }));
        let field = div()
            .debug_selector(|| "sc-message".into())
            .relative()
            .rounded(px(6.))
            .bg(if p.dark { p.bg_sunk } else { p.sheet })
            .border_1()
            .border_color(p.line_strong)
            .pr(px(28.))
            .child(Textarea::new(&self.scm.message))
            .child(div().absolute().top(px(4.)).right(px(4.)).child(draft));
        // The branch row: click the name to switch or create a branch; the
        // chip is +/− against the merge base with its Code breakdown.
        let mut s_line = state.branch.clone().unwrap_or_else(|| t("sc.detached"));
        if let Some(u) = &state.upstream {
            s_line.push_str(&format!(" → {}", u.name));
        }
        let totals_chip = self.totals.map(|tot| {
            let src = tot.source();
            let mut tip = format!("{}\n{} +{} −{}", t("sc.code_breakdown"), t("sc.source"), src.added, src.removed);
            tip.push_str(&format!("\n{} +{} −{}", t("sc.tests"), tot.tests.added, tot.tests.removed));
            if tot.generated.added + tot.generated.removed > 0 {
                tip.push_str(&format!("\n{} +{} −{}", t("sc.generated"), tot.generated.added, tot.generated.removed));
            }
            div().id("sc-totals").flex_none().child(nums(tot.total.added, tot.total.removed, cx)).tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
        });
        let branch_line = col()
            .child(
                row()
                    .gap(px(6.))
                    .text_size(px(11.))
                    .text_color(p.fg3)
                    .child(
                        hit("sc-branch")
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(6.))
                            .min_w_0()
                            .flex_1()
                            .cursor_pointer()
                            .hover(|s| s.text_color(p.fg))
                            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("sc.switch_branch")).build(w, cx))
                            .child(ico(IconName::GitBranch, 11., p.fg3))
                            .child(div().min_w_0().truncate().child(s_line))
                            .child(ico(IconName::ChevronDown, 10., p.fg4))
                            .on_click(cx.listener(|this, _, window, cx| this.open_branches(window, cx))),
                    )
                    .children(totals_chip),
            )
            .when(self.scm.branch_menu, |d| d.child(self.branch_menu(cx)));
        let failure = self.failure_view(cx);
        Some(
            col()
                .flex_none()
                .px(px(12.))
                .pt(px(10.))
                .pb(px(10.))
                .gap(px(6.))
                .border_b_1()
                .border_color(p.sheet_line)
                .child(branch_line)
                .child(field)
                .child(col().child(row().child(primary).child(chevron)).children(menu))
                .when_some(self.scm.error.clone(), |d, e| d.child(div().text_size(px(12.)).line_height(px(17.)).text_color(p.st_err).whitespace_normal().child(e)))
                .children(failure)
                .into_any_element(),
        )
    }

    /// The branch picker: search, local and remote branches, Create.
    fn branch_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let q = self.scm.branch_query.read(cx).value().trim().to_string();
        let ql = q.to_lowercase();
        let current = self.scm.branch.as_ref().and_then(|b| b.branch.clone()).unwrap_or_default();
        let mut items: Vec<AnyElement> = vec![div().px(px(8.)).py(px(4.)).child(text_field(&self.scm.branch_query, true, cx)).into_any_element()];
        let shown: Vec<&String> = self.scm.branch_list.iter().filter(|b| ql.is_empty() || b.to_lowercase().contains(&ql)).take(40).collect();
        if !q.is_empty() && !self.scm.branch_list.contains(&q) {
            let name = q.clone();
            items.push(
                menu_row("sc-br-create", Some(ico(IconName::Plus, 13., p.fg3).into_any_element()), tf("sc.create_branch", &[("name", &q)]), None, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.create_branch(name.clone(), cx)))
                    .into_any_element(),
            );
        }
        for (i, b) in shown.into_iter().enumerate() {
            let name = b.clone();
            items.push(menu_item(("sc-br", i), b.clone(), *b == current, cx).on_click(cx.listener(move |this, _, _, cx| this.switch_branch(name.clone(), cx))).into_any_element());
        }
        menu_w(items, 260., cx.listener(|this, _, _, cx| {
            this.scm.branch_menu = false;
            cx.notify();
        }), cx)
        .into_any_element()
    }

    /// A refused commit: its summary, the output on demand, Fix with AI.
    fn failure_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let f = self.scm.failure.as_ref()?;
        let output: String = f.output.lines().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
        Some(
            col()
                .gap(px(6.))
                .p(px(8.))
                .rounded(px(6.))
                .border_1()
                .border_color(p.st_err)
                .child(row().gap(px(6.)).child(ico(IconName::CircleX, 13., p.st_err)).child(div().flex_1().min_w_0().text_size(px(12.)).text_color(p.st_err).child(f.summary.clone())))
                .when(f.open, |d| d.child(div().id("sc-fail-out").max_h(px(180.)).overflow_y_scrollbar().rounded(px(4.)).bg(p.term_bg).px(px(8.)).py(px(6.)).font_family(crate::fonts::MONO).text_size(px(11.)).line_height(px(16.)).text_color(p.fg2).child(output)))
                .child(
                    row()
                        .gap(px(6.))
                        .child(btn("sc-fail-details", if f.open { t("sc.hide_details") } else { t("sc.show_details") }, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                            if let Some(f) = this.scm.failure.as_mut() {
                                f.open = !f.open;
                            }
                            cx.notify();
                        })))
                        .child(div().flex_1())
                        .child(btn_icon("sc-fix-ai", IconName::Sparkles, t("sc.fix_with_ai"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.fix_commit(cx)))),
                )
                .into_any_element(),
        )
    }

    /// A paused merge / rebase / cherry-pick / revert: what it is and its
    /// next step — Resolve with AI, Review conflicts, Continue (or Retry),
    /// Abort (clicked twice).
    pub(super) fn conflict_row(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let state = self.scm.branch.as_ref()?;
        if state.operation.is_none() && state.conflicts == 0 {
            return None;
        }
        let op = state.operation.map(|o| t(o.key())).unwrap_or_else(|| t("sc.op_conflicts"));
        let line = if state.conflicts > 0 { tf("sc.op_conflicts_n", &[("op", &op), ("n", &state.conflicts.to_string())]) } else { tf("sc.op_ready", &[("op", &op)]) };
        let busy = self.scm.busy.is_some();
        let first = self.status.iter().find(|c| git_ops::is_conflict(&c.code)).map(|c| c.path.clone());
        let mut actions = row().flex_wrap().gap(px(6.));
        actions = actions.child(btn_icon("sc-resolve-ai", IconName::Sparkles, t("sc.resolve_ai"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.resolve_conflicts(cx))));
        if let Some(path) = first {
            // Review conflicts: the three-way conflict review.
            actions = actions.child(btn("sc-review-conflicts", t("sc.review_conflicts"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.open_conflicts(Some(path.clone()), cx))));
        }
        if state.operation.is_some() {
            let can = state.conflicts == 0 && !busy;
            let label = if self.scm.continue_failed && self.scm.error.is_some() { t("sc.retry") } else { t("sc.continue") };
            actions = actions.child(btn("sc-continue", label, Btn::Primary, true, cx).when(!can, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, window, cx| {
                if can {
                    this.continue_op(window, cx);
                }
            })));
            let abort = if self.scm.abort_armed { t("sc.abort_confirm") } else { tf("sc.abort", &[("op", &op)]) };
            actions = actions.child(btn("sc-abort", abort, if self.scm.abort_armed { Btn::Danger } else { Btn::Ghost }, true, cx).on_click(cx.listener(|this, _, window, cx| this.abort_op(window, cx))));
        }
        Some(
            col()
                .flex_none()
                .mx(px(12.))
                .my(px(8.))
                .p(px(8.))
                .gap(px(6.))
                .rounded(px(6.))
                .border_1()
                .border_color(p.st_wait_text)
                .child(row().gap(px(6.)).child(ico(IconName::GitMerge, 13., p.st_wait_text)).child(div().flex_1().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(line)))
                .child(actions)
                .into_any_element(),
        )
    }

    /// The Create PR composer (in place of the file list).
    pub(super) fn composer_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let c = self.scm.composer.as_ref()?;
        let head = self.scm.branch.as_ref().and_then(|s| s.branch.clone()).unwrap_or_default();
        let bases: Vec<AnyElement> = c
            .bases
            .iter()
            .map(|b| {
                let b2 = b.clone();
                menu_item(SharedString::from(format!("sc-base-{b}")), b.clone(), *b == c.base, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(c) = this.scm.composer.as_mut() {
                            c.base = b2.clone();
                            c.base_menu = false;
                        }
                        this.find_stack_parent(cx);
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let base_pick = col()
            .child(select("sc-base", if c.base.is_empty() { t("sc.pick_base") } else { c.base.clone() }, Some(ico(IconName::GitBranch, 13., p.fg3).into_any_element()), c.base_menu, cx).on_click(cx.listener(|this, _, _, cx| {
                if let Some(c) = this.scm.composer.as_mut() {
                    c.base_menu = !c.base_menu;
                }
                cx.notify();
            })))
            .when(c.base_menu, |d| {
                d.child(menu_w(bases, 220., cx.listener(|this, _, _, cx| {
                    if let Some(c) = this.scm.composer.as_mut() {
                        c.base_menu = false;
                    }
                    cx.notify();
                }), cx))
            });
        let same = !c.base.is_empty() && c.base == head;
        let draft = c.draft;
        let busy = c.generating || c.submitting;
        let title_ok = !c.title.read(cx).value().trim().is_empty();
        let can_submit = !busy && title_ok && !c.base.is_empty() && !same;
        let gen_label = if c.generating { t("sc.generating") } else { t("sc.generate") };
        Some(
            div()
                .id("sc-composer")
                .flex_1()
                .min_h_0()
                .overflow_y_scrollbar()
                .child(
                    col()
                        .p(px(12.))
                        .gap(px(10.))
                        .child(row().gap(px(8.)).child(ico(IconName::GitPullRequest, 14., p.accent_text)).child(div().flex_1().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("sc.create_pr"))).child(
                            btn_icon("sc-generate", IconName::Sparkles, gen_label, Btn::Ghost, true, cx).when(busy, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, window, cx| {
                                if !busy {
                                    this.generate_pr(window, cx);
                                }
                            })),
                        ))
                        .child(text_field(&c.title, false, cx))
                        .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&c.body)))
                        .child(
                            row()
                                .gap(px(8.))
                                .text_size(px(12.))
                                .text_color(p.fg3)
                                .child(div().flex_none().child(t("sc.base")))
                                .child(div().flex_1().min_w_0().child(base_pick))
                                .child(div().flex_none().child(ico(IconName::ArrowLeft, 12., p.fg4)))
                                .child(div().flex_none().max_w(px(110.)).truncate().font_family(crate::fonts::MONO).child(head)),
                        )
                        .when(same, |d| d.child(muted(t("sc.same_base"), cx)))
                        .child(
                            hit("sc-draft-toggle")
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap(px(8.))
                                .cursor_pointer()
                                .text_size(px(12.))
                                .text_color(p.fg2)
                                .child(check_box(draft, cx))
                                .child(t("sc.draft"))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if let Some(c) = this.scm.composer.as_mut() {
                                        c.draft = !c.draft;
                                    }
                                    cx.notify();
                                })),
                        )
                        .when_some(c.stack_parent.clone(), |d, (n, title)| {
                            let on = c.stack;
                            d.child(
                                hit("sc-stack-toggle")
                                    .flex()
                                    .flex_row()
                                    .items_center()
                                    .gap(px(8.))
                                    .cursor_pointer()
                                    .text_size(px(12.))
                                    .text_color(p.fg2)
                                    .child(check_box(on, cx))
                                    .child(div().min_w_0().truncate().child(tf("pr.stack_above", &[("n", &n.to_string()), ("title", &title)])))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        if let Some(c) = this.scm.composer.as_mut() {
                                            c.stack = !c.stack;
                                        }
                                        cx.notify();
                                    })),
                            )
                        })
                        .when_some(c.error.clone(), |d, e| d.child(div().text_size(px(12.)).line_height(px(17.)).text_color(p.st_err).whitespace_normal().child(e)))
                        .child(
                            row()
                                .gap(px(8.))
                                .child(div().flex_1())
                                .child(btn("sc-pr-cancel", t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                                    this.scm.composer = None;
                                    cx.notify();
                                })))
                                .child(btn("sc-pr-submit", if c.submitting { t("sc.creating_pr") } else if c.stack && c.stack_parent.is_some() { if c.draft { t("pr.create_draft_in_stack") } else { t("pr.create_in_stack") } } else { t("sc.create_pr") }, Btn::Primary, true, cx).when(!can_submit, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                                    if can_submit {
                                        this.submit_pr(cx);
                                    }
                                }))),
                        ),
                )
                .into_any_element(),
        )
    }

    /// The pull request tab: state and actions, the stack map, then
    /// Overview (checks, review feedback to send), Files or Timeline.
    pub(super) fn pr_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(d) = self.scm.pr_detail.as_ref() else { return div().into_any_element() };
        let (tone, label) = pr_state(d);
        let url = d.url.clone();
        let header = col()
            .gap(px(6.))
            .child(
                row()
                    .items_start()
                    .gap(px(8.))
                    .child(div().flex_1().min_w_0().text_size(px(13.)).line_height(px(19.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).whitespace_normal().child(d.title.clone()))
                    .child(icon_button_sized("sc-pr-open", IconName::ExternalLink, t("git.open_browser"), 24., 13., cx).on_click(move |_, _, cx| cx.open_url(&url))),
            )
            .child(
                row()
                    .flex_wrap()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .child(format!("#{}", d.number))
                    .child(tag(label, tone, cx))
                    .child(ref_chip(d.base_ref_name.clone(), false, cx))
                    .child(nums(d.additions, d.deletions, cx)),
            )
            .child(self.pr_actions(cx))
            .children(self.stack_view(cx))
            .child(row().pt(px(4.)).child(self.pr_subtabs(cx)));
        let sub = self.pr.sub;
        let body: AnyElement = match sub {
            Sub::Files => self.pr_files_view(cx),
            Sub::Timeline => self.timeline_view(cx),
            Sub::Overview => {
                // Review feedback.
                let mut comments = col().gap(px(8.)).child(
                    row()
                        .gap(px(6.))
                        .child(section_label(t("sc.feedback"), cx))
                        .child(div().flex_1())
                        .child(icon_button_sized("sc-comments-refresh", IconName::RefreshCw, t("common.refresh"), 22., 12., cx).on_click(cx.listener(|this, _, _, cx| this.reload_comments(cx)))),
                );
                match &self.scm.comments {
                    _ if self.scm.comments_loading => comments = comments.child(busy(t("git.loading"), cx)),
                    None => {}
                    Some(Err(e)) => comments = comments.child(muted(e.clone(), cx)),
                    Some(Ok(groups)) => {
                        let resolved = groups.iter().filter(|g| g.resolved()).count();
                        let shown: Vec<&CommentGroup> = groups.iter().filter(|g| self.scm.show_resolved || !g.resolved()).collect();
                        if shown.is_empty() {
                            comments = comments.child(muted(t("sc.no_feedback"), cx));
                        }
                        for (i, g) in shown.into_iter().enumerate() {
                            comments = comments.child(self.comment_row(i, g, cx));
                        }
                        if resolved > 0 {
                            let label = if self.scm.show_resolved { t("sc.hide_resolved") } else { tf("sc.show_resolved", &[("n", &resolved.to_string())]) };
                            comments = comments.child(btn("sc-resolved", label, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                                this.scm.show_resolved = !this.scm.show_resolved;
                                cx.notify();
                            })));
                        }
                    }
                }
                col().gap(px(16.)).child(self.checks_view(cx)).child(comments).into_any_element()
            }
        };
        let n = match &self.scm.comments {
            Some(Ok(groups)) => groups.iter().filter(|g| self.scm.picked.contains(&g.key())).count(),
            _ => 0,
        };
        let send = (sub == Sub::Overview).then(|| {
            row().flex_none().px(px(12.)).py(px(10.)).border_t_1().border_color(p.sheet_line).child(div().flex_1()).child(
                btn_icon("sc-send-comments", IconName::Send, tf("sc.send_comments", &[("n", &n.to_string())]), Btn::Primary, true, cx)
                    .when(n == 0, |d| d.opacity(0.5))
                    .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("sc.send_comments_tip")).build(w, cx))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if n > 0 {
                            this.send_comments(cx);
                        }
                    })),
            )
        });
        col()
            .flex_1()
            .min_h_0()
            .child(div().id("sc-pr").flex_1().min_h_0().overflow_y_scrollbar().child(col().p(px(12.)).gap(px(12.)).child(header).child(body)))
            .children(send)
            .into_any_element()
    }

    fn comment_row(&self, i: usize, g: &CommentGroup, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let key = g.key();
        let on = self.scm.picked.contains(&key);
        let c = g.root();
        let place = c.path.as_ref().map(|path| {
            let file = path.rsplit('/').next().unwrap_or(path);
            match (c.start_line, c.line) {
                (Some(s), Some(l)) if s != l => format!("{file}:L{s}-L{l}"),
                (_, Some(l)) => format!("{file}:L{l}"),
                _ => file.to_string(),
            }
        });
        let replies = match g {
            CommentGroup::Thread { replies, .. } => replies.len(),
            _ => 0,
        };
        let body: String = c.body.trim().chars().take(600).collect();
        let reply = self.reply_box(&key, i, cx);
        div()
            .id(("sc-comment", i))
            .flex()
            .flex_row()
            .items_start()
            .gap(px(8.))
            .p(px(8.))
            .rounded(px(8.))
            .border_1()
            .border_color(if on { p.accent } else { p.card_line })
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .child(div().pt(px(2.)).child(check_box(on, cx)))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(4.))
                    .child(
                        row()
                            .gap(px(6.))
                            .text_size(px(11.))
                            .text_color(p.fg3)
                            .child(div().font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(c.author.clone()))
                            .when_some(place, |d, pl| d.child(div().min_w_0().truncate().font_family(crate::fonts::MONO).child(pl)))
                            .when(c.is_outdated, |d| d.child(tag(t("sc.outdated"), Tone::Neutral, cx)))
                            .when(g.resolved(), |d| d.child(tag(t("sc.resolved"), Tone::Ok, cx))),
                    )
                    .child(div().text_size(px(12.)).line_height(px(17.)).text_color(p.fg).whitespace_normal().child(body))
                    .when(replies > 0, |d| d.child(div().text_size(px(11.)).text_color(p.fg3).child(tf("sc.replies", &[("n", &replies.to_string())]))))
                    .child(reply),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                if !this.scm.picked.remove(&key) {
                    this.scm.picked.insert(key.clone());
                }
                cx.notify();
            }))
            .into_any_element()
    }
}
