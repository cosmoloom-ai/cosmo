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

use super::{Ask, ChangesPanel};
use crate::ui::*;
use cosmo_core::gh::{self, CommentGroup, GhError, NewPr, PullDetail};
use cosmo_core::gh_actions as gha;
use cosmo_core::git;
use cosmo_core::git_ops;
use cosmo_core::sc_ai::{self, Action, PromptFile, Recipes};
use cosmo_core::source_control::{self as sc, BranchState, Kind, PrFields, PrKnown};
use cosmo_core::work_items::{self, Group};
use gpui_kit::*;
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Tab {
    #[default]
    Changes,
    Pr,
}

pub(super) struct Composer {
    pub(super) title: String,
    pub(super) body: String,
    /// Moves when Rust sets the title and description (the fields follow).
    pub(super) rev: u64,
    /// The base branch on the host (`main`).
    pub(super) base: String,
    pub(super) bases: Vec<String>,
    pub(super) base_menu: bool,
    pub(super) draft: bool,
    pub(super) generating: bool,
    pub(super) submitting: bool,
    pub(super) error: Option<String>,
    /// The open PR whose head is the chosen base (number, title): the new
    /// PR can be stacked above it.
    pub(super) stack_parent: Option<(u64, String)>,
    pub(super) stack: bool,
}

/// A created pull request (number, URL) and, when it was to be stacked,
/// the stack it joined or why it did not.
type Created = ((u64, String), Option<Result<u64, String>>);

/// A commit git or a hook refused, kept for Fix with AI.
pub(super) struct Failure {
    pub(super) summary: String,
    pub(super) output: String,
    message: String,
    files: Vec<PromptFile>,
    pub(super) open: bool,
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
    /// The commit message as typed, and a count that moves when Rust sets it.
    pub message: String,
    pub message_rev: u64,
    /// i18n key of the step running now.
    pub busy: Option<&'static str>,
    /// File steps waiting for it ([`ChangesPanel::file_step`]).
    queued: std::collections::VecDeque<Queued>,
    pub error: Option<String>,
    pub menu: bool,
    pub drafting: bool,
    pub composer: Option<Composer>,
    pub failure: Option<Failure>,
    pub branch_menu: bool,
    pub branch_query: String,
    pub branch_list: Vec<String>,
    /// Abort is clicked twice (confirmation).
    pub abort_armed: bool,
    /// The last Continue failed: the row offers Retry.
    pub continue_failed: bool,
    pub comments: Option<Result<Vec<CommentGroup>, String>>,
    comments_for: Option<u64>,
    pub comments_loading: bool,
    pub picked: HashSet<String>,
    pub show_resolved: bool,
    pub tab: Tab,
}

impl Scm {
    pub fn new() -> Scm {
        Scm {
            branch: None,
            pr: PrKnown::Loading,
            pr_detail: None,
            pr_error: None,
            pr_for: None,
            message: String::new(),
            message_rev: 0,
            busy: None,
            queued: Default::default(),
            error: None,
            menu: false,
            drafting: false,
            composer: None,
            failure: None,
            branch_menu: false,
            branch_query: String::new(),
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

/// Short label of a pull request's state, with its tone.
pub(super) fn pr_state(d: &PullDetail) -> (Tone, String) {
    match (d.state.as_str(), d.is_draft, d.review_decision.as_str()) {
        ("MERGED", _, _) => (Tone::Info, t("git.merged")),
        ("CLOSED", _, _) => (Tone::Neutral, t("git.closed")),
        (_, true, _) => (Tone::Neutral, t("git.draft_pr")),
        (_, _, "APPROVED") => (Tone::Ok, t("git.approved")),
        (_, _, "CHANGES_REQUESTED") => (Tone::Err, t("git.changes_requested")),
        _ => (Tone::Accent, t("git.open")),
    }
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

    pub(super) fn set_tab(&mut self, tab: Tab, cx: &mut Context<Self>) {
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

    pub(super) fn message_text(&self, _cx: &App) -> String {
        self.scm.message.trim().to_string()
    }

    /// Set the commit message (the field follows).
    pub(super) fn set_message(&mut self, text: String) {
        self.scm.message = text;
        self.scm.message_rev += 1;
    }

    fn clear_message(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {
        self.set_message(String::new());
    }

    pub(super) fn primary_action(&mut self, kind: Kind, window: &mut Window, cx: &mut Context<Self>) {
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
    pub(super) fn commit_and_push(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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

    pub(super) fn fetch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.run_step("sc.fetching", |cwd, _| sc::fetch(cwd), |_, _, _| {}, window, cx);
    }

    /// Commit → Amend. A commit already on the upstream asks first.
    pub(super) fn start_amend(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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

    pub(super) fn force_push(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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
    pub(super) fn fix_commit(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(f)) = (self.cwd.clone(), self.scm.failure.as_ref()) else { return };
        let prompt = sc_ai::fix_commit_failure_prompt(&cwd, &f.message, &f.output, &f.files);
        let title = t("sc.fix_commit_title");
        self.hand_to_agent(Action::FixCommitFailure, title, prompt, cx);
    }

    /// Resolve with AI: the paused operation and its conflicted files.
    pub(super) fn resolve_conflicts(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.as_ref()) else { return };
        let Some(op) = state.operation.or((state.conflicts > 0).then_some(git_ops::Operation::Merge)) else { return };
        let conflicts: Vec<(String, &str)> = self.status.iter().filter(|c| git_ops::is_conflict(&c.code)).map(|c| (c.path.clone(), git_ops::conflict_label(&c.code))).collect();
        let prompt = sc_ai::resolve_conflicts_prompt(op, &cwd, &conflicts);
        let title = tf("sc.resolve_title", &[("op", &t(op.key()))]);
        self.hand_to_agent(Action::ResolveConflicts, title, prompt, cx);
    }

    pub(super) fn continue_op(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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

    pub(super) fn abort_op(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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

    pub(super) fn open_branches(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.scm.branch_menu = !self.scm.branch_menu;
        if !self.scm.branch_menu {
            cx.notify();
            return;
        }
        let _ = window;
        self.scm.branch_query.clear();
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

    pub(super) fn switch_branch(&mut self, name: String, cx: &mut Context<Self>) {
        self.scm.branch_menu = false;
        self.branch_step("sc.switching", name, false, cx);
    }

    pub(super) fn create_branch(&mut self, name: String, cx: &mut Context<Self>) {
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
    pub(super) fn create_pr(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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
            title: String::new(),
            body: String::new(),
            rev: 0,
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
            let _ = this.update_in(cx, |this, _window, cx| {
                let Some(c) = this.scm.composer.as_mut() else { return };
                c.bases = bases;
                c.title = title;
                c.body = body;
                c.rev += 1;
                cx.notify();
            });
        })
        .detach();
    }

    /// Does the chosen base have an open PR? Then the new one can stack on it.
    pub(super) fn find_stack_parent(&mut self, cx: &mut Context<Self>) {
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
    pub(super) fn generate_pr(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        let Some(c) = self.scm.composer.as_mut() else { return };
        if c.generating || c.submitting {
            return;
        }
        c.generating = true;
        c.error = None;
        let current = PrFields { base: c.base.clone(), title: c.title.clone(), body: c.body.clone(), draft: c.draft };
        let base_ref = state.base.clone().filter(|b| sc::normalize_base_ref(b) == current.base).unwrap_or_else(|| format!("origin/{}", current.base));
        let (settings, model, recipe) = self.text_recipe(Action::PullRequest, cx);
        let linked = self.linked_issue();
        let branch = state.branch.clone().unwrap_or_default();
        cx.notify();
        let job = blocking(cx, move || {
            let base = sc::pr_fields_prompt(&cwd, &base_ref, &current);
            let base_branch = sc::normalize_base_ref(&base_ref);
            let prompt = sc_ai::recipe_prompt(&recipe, &base, &[("branch", &branch), ("baseBranch", &base_branch), ("currentTitle", &current.title), ("currentBody", &current.body), ("linkedIssue", &linked)]);
            let reply = cosmo_core::providers::complete(&settings?, &model, &prompt, &cwd)?;
            sc::parse_pr_fields(&reply, &current)
        });
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update_in(cx, |this, _window, cx| {
                let Some(c) = this.scm.composer.as_mut() else { return };
                c.generating = false;
                match res {
                    Ok(f) => {
                        c.base = sc::normalize_base_ref(&f.base);
                        c.draft = f.draft;
                        c.title = f.title;
                        c.body = f.body;
                        c.rev += 1;
                    }
                    Err(e) => c.error = Some(format!("{e:#}")),
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn submit_pr(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(state)) = (self.cwd.clone(), self.scm.branch.clone()) else { return };
        let Some(c) = self.scm.composer.as_mut() else { return };
        if c.submitting {
            return;
        }
        let pr = NewPr { base: c.base.clone(), head: state.branch.clone().unwrap_or_default(), title: c.title.trim().to_string(), body: c.body.clone(), draft: c.draft };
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
    pub(super) fn draft_message(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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
            cosmo_core::providers::complete(&settings?, &model, &prompt, &cwd).map(|r| sc::clean_commit_message(&r))
        });
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update_in(cx, |this, _window, cx| {
                this.scm.drafting = false;
                match res {
                    Ok(m) => this.set_message(m),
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
    fn text_recipe(&self, action: Action, cx: &App) -> (anyhow::Result<cosmo_core::config::ProviderSettings>, String, sc_ai::Recipe) {
        let recipe = Recipes::load().resolve(self.root.as_deref(), action);
        let config = &self.state.read(cx).config;
        let settings = match recipe.agent {
            Some(a) => Ok(config.provider(a)),
            None => config.oneshot_ready(),
        };
        let model = recipe.model.clone().filter(|m| !m.trim().is_empty()).unwrap_or_else(|| "default".into());
        (settings, model, recipe)
    }

    /// The workspace-linked GitHub issue number (`{linkedIssue}`), or "".
    fn linked_issue(&self) -> String {
        self.pr.refs.iter().find(|r| r.group == Group::Issue && r.source == work_items::Source::GitHub).and_then(|r| r.key.rsplit('#').next().map(str::to_string)).unwrap_or_default()
    }

    /// The picked review feedback, as the prompt, to the agent of this
    /// session (or a new agent here when the page follows a folder).
    pub(super) fn send_comments(&mut self, cx: &mut Context<Self>) {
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
}
