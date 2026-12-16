//! Git: Changes (Source Control — the checkout's changed files,
//! commit → push → Create PR), then branches and tags, History (graph +
//! commit detail with files and diffs; Check out, Cherry-pick, Revert),
//! Pull requests (list + detail with checks and reviews; merge, auto-merge,
//! ready, close / reopen, copy link), Issues (list + detail with its
//! Activity; edit, comment, close / reopen, "Start task" with the
//! repository's issue command) and CI (runs + failed log, "Fix with
//! agent"); the GitHub API budget in the toolbar.
//!
//! Everything comes from `cosmo_core::git` / `cosmo_core::gh` off the UI
//! thread; `gh` calls are time-limited, and a missing or signed-out `gh`
//! shows one quiet line.
//!
//! Drawn by the UI script `ui/surfaces/git.js` from the `git` topic (the
//! history can be long); this entity is its controller. Changes and the
//! other forges are Rust views placed in it (`git-changes`,
//! `git-sources`); the commit's diff is the native `git_diff`.

use super::natives::{self, on};
use crate::agents::changes::ChangesPanel;
use crate::jsui::{self, bridge};
use crate::state::{AppState, GitView, Place, UiRequest};
use crate::ui::confirm::{Confirm, confirm_dialog};
use crate::ui::*;
use cosmo_core::gh::{self, CheckState, GhError, IssueDetail, PullDetail, Run};
use cosmo_core::gh_actions::{self as gha, MergeOptions, RateLimit, TimelineItem};
use cosmo_core::git::{self, BranchInfo, Commit, CommitDetail, DiffLine};
use cosmo_core::git_ops;
use cosmo_core::model::ago;
use cosmo_core::providers::AgentKind;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const LANE_W: f32 = 16.;
/// Commits drawn in the graph.
const LOG_LIMIT: usize = 400;

/// Something fetched from GitHub on demand.
enum Fetch<T> {
    Loading,
    Ready(T),
    Failed(GhError),
}

#[derive(Default)]
struct Remote {
    loaded: bool,
    loading: bool,
    data: gh::Overview,
    /// The API budget (`gh api rate_limit`), read with the lists.
    budget: Option<RateLimit>,
}

/// A write the page asks about first.
enum GitAsk {
    Checkout(String, String),
    CherryPick(String, String),
    Revert(String, String),
    ClosePr(u64),
    CloseIssue(u64),
}

/// An issue being edited, commented or read (its Activity).
struct IssueEdit {
    editing: bool,
    /// The edit fields' text when editing began, and their round.
    title: String,
    body: String,
    edit_n: u64,
    /// The comment field's round (a sent comment clears it).
    comment_n: u64,
    activity: Option<(u64, Fetch<Vec<TimelineItem>>)>,
}

pub struct GitPlace {
    state: Entity<AppState>,
    is_repo: bool,
    /// The workspace is trusted: Cosmo may run git there by itself
    /// ([`git::may_read`]). Otherwise the page says so and offers "Trust …?".
    trusted: bool,
    branch: String,
    branches: Vec<BranchInfo>,
    tags: Vec<String>,
    commits: Vec<Commit>,
    selected: Option<String>,
    detail: Option<CommitDetail>,
    file: Option<String>,
    /// Shared with the list that draws it: a draw does not copy the diff.
    diff: std::rc::Rc<[DiffLine]>,
    only_branch: Option<String>,
    /// Commits reachable from `only_branch`.
    branch_hashes: Option<std::collections::HashSet<String>>,
    /// The history filter (the script's field) and its round.
    search: String,
    search_n: u64,
    searching: bool,
    remote: Remote,
    /// The open pull request / issue / CI run and what was fetched for it.
    pull: Option<(u64, Fetch<PullDetail>)>,
    issue: Option<(u64, Fetch<IssueDetail>)>,
    run: Option<(u64, Fetch<String>)>,
    /// The open pull request's merge options.
    merge: Option<(u64, Fetch<MergeOptions>)>,
    acting: Option<&'static str>,
    ask: Option<GitAsk>,
    issue_edit: IssueEdit,
    /// The app's and the repository's revisions last loaded for
    /// (`AppState::revision`, `Domain::Git`).
    rev: (u64, u64),
    /// The history is being read; `log_again`: the repository moved
    /// meanwhile, so it is read once more when this read ends (one read at
    /// a time: an older one never lands after a newer one).
    log_loading: bool,
    log_again: bool,
    changes: Entity<ChangesPanel>,
    /// Linear, Jira, GitHub Projects and the other forges (`sources`).
    sources: Entity<crate::places::sources::Sources>,
    _subs: Vec<Subscription>,
}

/// An agent that wrote a commit, from its author name.
fn author_agent(author: &str) -> Option<AgentKind> {
    let a = author.to_ascii_lowercase();
    AgentKind::all().find(|k| {
        let id = k.id().split('_').next().unwrap_or("");
        !id.is_empty() && a.contains(id)
    })
}

/// "3d" from a GitHub timestamp.
fn when(ts: &str) -> String {
    gh::parse_time(ts).map(ago).unwrap_or_default()
}

/// Draft / Approved / Changes requested / Merged / Closed / Open.
fn pull_state(state: &str, draft: bool, review: &str) -> (Tone, String) {
    match (state, draft, review) {
        ("MERGED", _, _) => (Tone::Info, t("git.merged")),
        ("CLOSED", _, _) => (Tone::Neutral, t("git.closed")),
        (_, true, _) => (Tone::Neutral, t("git.draft_pr")),
        (_, _, "APPROVED") => (Tone::Ok, t("git.approved")),
        (_, _, "CHANGES_REQUESTED") => (Tone::Err, t("git.changes_requested")),
        _ => (Tone::Accent, t("git.open")),
    }
}

impl GitPlace {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let weak = cx.weak_entity();
        bridge::topic(cx, "git", move |cx| weak.upgrade().map(|v| v.read(cx).snapshot(cx)));
        let me = cx.weak_entity();
        cx.defer(move |cx| {
            if let Some(this) = me.upgrade() {
                bridge::watch(cx, "git", &this);
            }
        });
        let me = cx.weak_entity();
        // The open commit's diff.
        bridge::native(cx, "git_diff", move |_, _, _, cx| match me.upgrade() {
            Some(this) => crate::agents::diff_list_shared("commit-diff", this.read(cx).diff.clone()),
            None => Empty.into_any_element(),
        });
        let issue_edit = IssueEdit { editing: false, title: String::new(), body: String::new(), edit_n: 0, comment_n: 0, activity: None };
        let changes = cx.new(|cx| ChangesPanel::new_wide(state.clone(), window, cx));
        let sources = cx.new(|cx| crate::places::sources::Sources::new(state.clone(), window, cx));
        let subs = vec![
            cx.observe(&sources, |_, _, cx| cx.notify()),
            cx.observe(&state, |this, state, cx| {
                if Self::revs(state.read(cx)) != this.rev {
                    this.reload(cx);
                }
                cx.notify();
            }),
        ];
        let mut this = Self {
            state,
            is_repo: false,
            trusted: false,
            branch: String::new(),
            branches: vec![],
            tags: vec![],
            commits: vec![],
            selected: None,
            detail: None,
            file: None,
            diff: Vec::new().into(),
            only_branch: None,
            branch_hashes: None,
            search: String::new(),
            search_n: 0,
            searching: false,
            remote: Remote::default(),
            pull: None,
            issue: None,
            run: None,
            merge: None,
            acting: None,
            ask: None,
            issue_edit,
            rev: (0, 0),
            log_loading: false,
            log_again: false,
            changes,
            sources,
            _subs: subs,
        };
        this.reload(cx);
        this
    }

    fn view(&self, cx: &App) -> GitView {
        match self.state.read(cx).place {
            Place::Git(v) => v,
            _ => GitView::Changes,
        }
    }

    fn root(&self, cx: &App) -> Option<std::path::PathBuf> {
        self.state.read(cx).ws.as_ref().map(|w| w.root.clone())
    }

    /// What the page reloads on: files the app wrote (`revision`) and the
    /// repository (`Domain::Git`, which `revision` leaves out).
    fn revs(s: &AppState) -> (u64, u64) {
        (s.revision, s.domain(cosmo_core::events::Domain::Git))
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = Self::revs(self.state.read(cx));
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        self.is_repo = w.is_git();
        // Trust changes bump the repository's revision (`trust_changed`):
        // looked at again on every reload.
        self.trusted = git::may_read(&w.root);
        if !self.is_repo || !self.trusted {
            self.forget();
            cx.notify();
            return;
        }
        self.load_log(cx);
        if !matches!(self.view(cx), GitView::History | GitView::Changes) && !self.remote.loaded {
            self.load_remote(cx);
        }
    }

    /// The branch, history, branches and tags, off the UI thread.
    fn load_log(&mut self, cx: &mut Context<Self>) {
        if self.log_loading {
            self.log_again = true;
            return;
        }
        let Some(root) = self.root(cx) else { return };
        self.log_loading = true;
        let job = blocking(cx, move || {
            let branch = git::current_branch(&root).unwrap_or_default();
            let commits = git::log(&root, LOG_LIMIT).unwrap_or_default();
            let branches = git::branch_infos(&root, &branch);
            (branch, commits, branches, git::tags(&root))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.log_loading = false;
                if let Some((branch, commits, branches, tags)) = res {
                    this.branch = branch;
                    this.commits = commits;
                    this.branches = branches;
                    this.tags = tags;
                    if this.selected.is_none()
                        && let Some(first) = this.commits.first().map(|c| c.hash.clone())
                    {
                        this.select(first, cx);
                    }
                }
                if std::mem::take(&mut this.log_again) {
                    this.load_log(cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn load_remote(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        // Not trusted: gh (which runs git) is not started by itself there.
        if self.remote.loading || !self.trusted {
            return;
        }
        self.remote.loading = true;
        cx.notify();
        let job = blocking(cx, move || (gh::overview(&root), gha::rate_limit(&root).ok()));
        cx.spawn(async move |this, cx| {
            let (data, budget) = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.remote = Remote { loaded: true, loading: false, data, budget };
                cx.notify();
            });
        })
        .detach();
    }

    fn set_view(&mut self, v: GitView, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.place = Place::Git(v);
            cx.notify();
        });
        if !matches!(v, GitView::History | GitView::Changes) && !self.remote.loaded {
            self.load_remote(cx);
        }
    }

    fn select(&mut self, hash: String, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        self.selected = Some(hash.clone());
        let job = blocking(cx, move || {
            let d = git::commit_detail(&root, &hash);
            let first = d.files.first().map(|f| f.path.clone());
            let diff = first.as_ref().map(|f| git::commit_file_diff(&root, &hash, f)).unwrap_or_default();
            (d, first, diff)
        });
        cx.spawn(async move |this, cx| {
            if let Some((d, first, diff)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if this.selected.as_deref() == Some(d.hash.as_str()) || this.selected.as_deref().is_some_and(|s| d.hash.starts_with(s)) {
                        this.detail = Some(d);
                        this.file = first;
                        this.diff = diff.into();
                    }
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    /// Show only commits reachable from `branch` (None = all branches).
    fn set_branch(&mut self, branch: Option<String>, cx: &mut Context<Self>) {
        self.only_branch = branch.clone();
        self.branch_hashes = None;
        cx.notify();
        let (Some(b), Some(root)) = (branch, self.root(cx)) else { return };
        let job = blocking(cx, move || git::reachable(&root, &b, LOG_LIMIT));
        cx.spawn(async move |this, cx| {
            if let Some(set) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if this.only_branch.is_some() {
                        this.branch_hashes = Some(set);
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn select_file(&mut self, path: String, cx: &mut Context<Self>) {
        let (Some(root), Some(hash)) = (self.root(cx), self.selected.clone()) else { return };
        self.file = Some(path.clone());
        let job = blocking(cx, move || git::commit_file_diff(&root, &hash, &path));
        cx.spawn(async move |this, cx| {
            if let Some(diff) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.diff = diff.into();
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    fn open_pull(&mut self, number: u64, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        self.pull = Some((number, Fetch::Loading));
        cx.notify();
        self.merge = Some((number, Fetch::Loading));
        let job = blocking(cx, move || {
            let d = gh::pull_request(&root, number);
            let m = match &d {
                Ok(d) if d.state == "OPEN" => gha::merge_options(&root, number, &d.base_ref_name),
                Ok(_) => Err(GhError::Other(String::new())),
                Err(e) => Err(e.clone()),
            };
            (d, m)
        });
        cx.spawn(async move |this, cx| {
            let (res, merge) = job.await.unwrap_or((Err(GhError::TimedOut), Err(GhError::TimedOut)));
            let _ = this.update(cx, |this, cx| {
                if this.pull.as_ref().is_some_and(|(n, _)| *n == number) {
                    this.pull = Some((number, res.map_or_else(Fetch::Failed, Fetch::Ready)));
                    this.merge = Some((number, merge.map_or_else(Fetch::Failed, Fetch::Ready)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn open_issue(&mut self, number: u64, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        self.issue = Some((number, Fetch::Loading));
        cx.notify();
        self.issue_edit.editing = false;
        self.issue_edit.activity = Some((number, Fetch::Loading));
        let job = blocking(cx, move || (gh::issue(&root, number), gha::timeline(&root, number)));
        cx.spawn(async move |this, cx| {
            let (res, activity) = job.await.unwrap_or((Err(GhError::TimedOut), Err(GhError::TimedOut)));
            let _ = this.update(cx, |this, cx| {
                if this.issue.as_ref().is_some_and(|(n, _)| *n == number) {
                    this.issue = Some((number, res.map_or_else(Fetch::Failed, Fetch::Ready)));
                    this.issue_edit.activity = Some((number, activity.map_or_else(Fetch::Failed, Fetch::Ready)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Select a CI run; a failed one loads its failing log.
    fn open_run(&mut self, run: &Run, cx: &mut Context<Self>) {
        let id = run.database_id;
        if !run.failed() {
            self.run = Some((id, Fetch::Ready(String::new())));
            cx.notify();
            return;
        }
        let Some(root) = self.root(cx) else { return };
        self.run = Some((id, Fetch::Loading));
        cx.notify();
        let job = blocking(cx, move || gh::failed_log(&root, id));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                if this.run.as_ref().is_some_and(|(n, _)| *n == id) {
                    this.run = Some((id, res.map_or_else(Fetch::Failed, Fetch::Ready)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Nothing read from git stays on screen (trust was taken back).
    fn forget(&mut self) {
        self.branch.clear();
        self.branches.clear();
        self.tags.clear();
        self.commits.clear();
        self.selected = None;
        self.detail = None;
        self.file = None;
        self.diff = Vec::new().into();
        self.remote = Remote::default();
        self.pull = None;
        self.issue = None;
        self.run = None;
        self.merge = None;
    }

    /// "Trust this workspace": the app's "Trust …?" for it.
    fn ask_trust(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::Trust(root));
            cx.notify();
        });
    }

    fn new_task(&mut self, prompt: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(prompt));
            cx.notify();
        });
    }

    /// Start task from an issue: the repository's issue command when it has
    /// one (`{{artifact_url}}`, `{{issue}}`), else the issue as the brief.
    fn start_issue(&mut self, number: u64, url: String, prompt: String, cx: &mut Context<Self>) {
        let template = self.root(cx).and_then(|r| cosmo_core::work_items::issue_command(&r));
        let prompt = match template {
            Some(t) => cosmo_core::work_items::render_issue_command(&t, &url, number),
            None => prompt,
        };
        self.new_task(prompt, cx);
    }

    /// A git write from the graph, then reload everything.
    fn graph_act(&mut self, busy: &'static str, done: &'static str, work: impl FnOnce(&std::path::Path) -> anyhow::Result<()> + Send + 'static, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        if self.acting.is_some() {
            return;
        }
        self.acting = Some(busy);
        cx.notify();
        let job = blocking(cx, move || work(&root));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.acting = None;
                this.state.update(cx, |s, cx| {
                    match res {
                        Ok(()) => s.toast(t(done), false),
                        Err(e) => s.toast(format!("{e:#}"), true),
                    }
                    s.files_changed();
                    cx.notify();
                });
                this.reload(cx);
                cx.notify();
            });
        })
        .detach();
    }

    /// A `gh` write, then reload the open item.
    fn gh_act(&mut self, busy: &'static str, done: &'static str, work: impl FnOnce(&std::path::Path) -> gh::Result<()> + Send + 'static, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        if self.acting.is_some() {
            return;
        }
        self.acting = Some(busy);
        cx.notify();
        let job = blocking(cx, move || work(&root));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                this.acting = None;
                let ok = res.is_ok();
                this.state.update(cx, |s, cx| {
                    match res {
                        Ok(()) => s.toast(t(done), false),
                        Err(e) => s.toast(e.message(), true),
                    }
                    cx.notify();
                });
                if ok {
                    this.remote.loaded = false;
                    this.load_remote(cx);
                }
                if let Some((n, _)) = this.pull {
                    this.open_pull(n, cx);
                }
                if let Some((n, _)) = this.issue {
                    this.open_issue(n, cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn save_issue(&mut self, number: u64, title: String, body: String, cx: &mut Context<Self>) {
        let title = title.trim().to_string();
        self.issue_edit.editing = false;
        self.gh_act("issue.saving", "issue.saved", move |root| gha::edit_issue(root, number, &title, &body), cx);
    }

    fn comment_issue(&mut self, number: u64, text: String, cx: &mut Context<Self>) {
        let body = text.trim().to_string();
        if body.is_empty() {
            return;
        }
        self.issue_edit.comment_n += 1;
        self.gh_act("pr.commenting", "pr.commented", move |root| gha::comment_issue(root, number, &body), cx);
    }

    fn edit_issue(&mut self, d: &IssueDetail, cx: &mut Context<Self>) {
        self.issue_edit.editing = true;
        (self.issue_edit.title, self.issue_edit.body) = (d.title.clone(), d.body.clone());
        self.issue_edit.edit_n += 1;
        cx.notify();
    }

    /// Refresh: the checkout, the open view's lists and the open item.
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.remote.loaded = false;
        self.reload(cx);
        if self.view(cx) == GitView::Changes {
            self.changes.update(cx, |c, cx| c.reload(cx));
        } else if self.view(cx) != GitView::History {
            self.load_remote(cx);
        }
        if let Some((n, _)) = self.pull {
            self.open_pull(n, cx);
        }
        if let Some((n, _)) = self.issue {
            self.open_issue(n, cx);
        }
    }

    fn ask_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let ask = self.ask.as_ref()?;
        let c = match ask {
            GitAsk::Checkout(_, short) => Confirm { title: tf("graph.checkout_title", &[("hash", short)]), body: t("graph.checkout_body"), action: t("graph.checkout"), danger: false },
            GitAsk::CherryPick(_, short) => Confirm { title: tf("graph.cherry_pick_title", &[("hash", short)]), body: t("graph.cherry_pick_body"), action: t("graph.cherry_pick"), danger: false },
            GitAsk::Revert(_, short) => Confirm { title: tf("graph.revert_title", &[("hash", short)]), body: t("graph.revert_body"), action: t("graph.revert"), danger: true },
            GitAsk::ClosePr(n) => Confirm { title: tf("pr.close_title", &[("n", &n.to_string())]), body: t("pr.close_body"), action: t("pr.close"), danger: true },
            GitAsk::CloseIssue(n) => Confirm { title: tf("issue.close_title", &[("n", &n.to_string())]), body: t("issue.close_body"), action: t("issue.close"), danger: true },
        };
        let cancel = cx.listener(|this, _, _, cx| {
            this.ask = None;
            cx.notify();
        });
        let ok = cx.listener(|this, _, _, cx| {
            match this.ask.take() {
                Some(GitAsk::Checkout(h, _)) => this.graph_act("graph.checking_out", "graph.checked_out", move |r| git_ops::checkout(r, &h), cx),
                Some(GitAsk::CherryPick(h, _)) => this.graph_act("graph.cherry_picking", "graph.cherry_picked", move |r| git_ops::cherry_pick(r, &h), cx),
                Some(GitAsk::Revert(h, _)) => this.graph_act("graph.reverting", "graph.reverted", move |r| git_ops::revert(r, &h), cx),
                Some(GitAsk::ClosePr(n)) => this.gh_act("pr.closing", "pr.closed", move |r| gha::close_pr(r, n), cx),
                Some(GitAsk::CloseIssue(n)) => this.gh_act("issue.closing", "issue.closed", move |r| gha::close_issue(r, n), cx),
                None => {}
            }
            cx.notify();
        });
        Some(confirm_dialog(c, cancel, ok, window, cx).into_any_element())
    }

    /// "Fix with agent": New task with the run's failing log (fetched now
    /// unless it is already shown).
    fn fix_ci(&mut self, run: Run, cx: &mut Context<Self>) {
        if let Some((id, Fetch::Ready(log))) = &self.run
            && *id == run.database_id
            && !log.is_empty()
        {
            let prompt = run.fix_prompt(log);
            return self.new_task(prompt, cx);
        }
        let Some(root) = self.root(cx) else { return };
        let id = run.database_id;
        let job = blocking(cx, move || gh::failed_log(&root, id));
        cx.spawn(async move |this, cx| {
            let log = match job.await {
                Some(Ok(log)) => log,
                Some(Err(e)) => format!("(The failing log could not be read: {e}. Use `gh run view {id} --log-failed`.)"),
                None => String::new(),
            };
            let _ = this.update(cx, |this, cx| this.new_task(run.fix_prompt(&log), cx));
        })
        .detach();
    }

    // ---- the `git` topic ----------------------------------------------------------

    fn side_snap(&self, cx: &App) -> SideSnap {
        let s = self.state.read(cx);
        let runs = &s.runs;
        SideSnap {
            name: s.ws.as_ref().map(|w| w.name()).unwrap_or_default(),
            branches: self
                .branches
                .iter()
                .map(|b| {
                    let status = runs.iter().filter(|r| r.branch.as_deref() == Some(b.name.as_str())).map(Status::of_run).max_by_key(|s| s.urgency());
                    let mut ab = Vec::new();
                    if b.ahead > 0 {
                        ab.push(format!("\u{2191}{}", b.ahead));
                    }
                    if b.behind > 0 {
                        ab.push(format!("\u{2193}{}", b.behind));
                    }
                    BranchSnap { name: b.name.clone(), status: status.map(natives::status_key), current: b.current, sel: self.only_branch.as_deref() == Some(b.name.as_str()), ab: ab.join(" ") }
                })
                .collect(),
            tags: self.tags.iter().take(10).cloned().collect(),
        }
    }

    fn budget_snap(&self) -> Option<BudgetSnap> {
        let b = self.remote.budget?;
        let reset = |ts: i64| {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
            ((ts - now).max(0) / 60).to_string()
        };
        let line = |name: &str, l: &gha::Bucket| tf("gh.budget_line", &[("name", &t(name)), ("left", &l.remaining.to_string()), ("limit", &l.limit.to_string()), ("min", &reset(l.reset))]);
        Some(BudgetSnap {
            text: tf("gh.budget", &[("left", &b.core.remaining.to_string()), ("limit", &b.core.limit.to_string())]),
            tip: [line("gh.budget_rest", &b.core), line("gh.budget_search", &b.search), line("gh.budget_graphql", &b.graphql)].join("\n"),
            low: (b.core.limit > 0 && b.core.remaining * 10 < b.core.limit) || (b.graphql.limit > 0 && b.graphql.remaining * 10 < b.graphql.limit),
        })
    }

    fn history_snap(&self) -> HistorySnap {
        let q = self.search.to_lowercase();
        let max_lanes = self.commits.iter().map(|c| c.through.iter().chain(std::iter::once(&c.lane)).max().copied().unwrap_or(0) + 1).max().unwrap_or(1).min(8);
        let mut rows = Vec::new();
        let mut prev_through: Vec<usize> = vec![];
        for (i, c) in self.commits.iter().enumerate() {
            let shown = (q.is_empty() || c.subject.to_lowercase().contains(&q) || c.author.to_lowercase().contains(&q) || c.hash.starts_with(&q)) && self.branch_hashes.as_ref().is_none_or(|set| set.contains(&c.hash));
            let through = c.through.clone();
            if !shown {
                prev_through = through;
                continue;
            }
            let g = GraphSnap {
                top: prev_through.iter().copied().filter(|&l| l < max_lanes).collect(),
                bottom: c.through.iter().copied().filter(|&l| l < max_lanes).collect(),
                cross: c.parent_lanes.iter().copied().filter(|&pl| pl != c.lane && pl < max_lanes).map(|pl| (c.lane.min(pl), c.lane.max(pl), pl)).collect(),
                dot: c.lane.min(max_lanes - 1),
                merge: c.parents.len() > 1,
            };
            prev_through = through;
            let refs = c.refs.split(", ").filter(|r| !r.is_empty() && *r != "HEAD").map(|r| r.replace("HEAD -> ", "").replace("tag: ", "")).take(2).map(|r| RefSnap { head: r == self.branch, name: r }).collect();
            rows.push(CommitSnap {
                i,
                hash: c.hash.clone(),
                refs,
                subject: c.subject.clone(),
                author: c.author.clone(),
                agent: author_agent(&c.author).map(|k| k.id().to_string()),
                ago: ago(c.time),
                sel: self.selected.as_deref() == Some(c.hash.as_str()),
                g,
            });
        }
        HistorySnap { gw: max_lanes as f32 * LANE_W + 8., rows }
    }

    fn detail_snap(&self) -> Option<DetailSnap> {
        let d = self.detail.as_ref()?;
        Some(DetailSnap {
            subject: d.subject.clone(),
            body: d.body.chars().take(600).collect(),
            author: d.author.clone(),
            agent: author_agent(&d.author).map(|k| k.id().to_string()),
            ago: ago(d.time),
            short: d.hash.chars().take(7).collect(),
            hash: d.hash.clone(),
            acting: self.acting.map(t),
            files: d
                .files
                .iter()
                .map(|f| {
                    let (dir, name) = split_path(&f.path);
                    FileSnap {
                        path: f.path.clone(),
                        dir,
                        name,
                        code: f.code.to_string(),
                        color: match f.code {
                            'A' => "add",
                            'D' => "del",
                            _ => "st_wait_text",
                        },
                        added: f.added,
                        removed: f.removed,
                        sel: self.file.as_deref() == Some(f.path.as_str()),
                    }
                })
                .collect(),
        })
    }

    fn list_state<T, R>(&self, list: &gh::Result<Vec<T>>, f: impl Fn(usize, &T) -> R) -> ListSnap<R> {
        if self.remote.loading || !self.remote.loaded {
            return ListSnap { state: "loading", message: String::new(), rows: vec![] };
        }
        match list {
            Ok(v) => ListSnap { state: "ready", message: String::new(), rows: v.iter().enumerate().map(|(i, x)| f(i, x)).collect() },
            Err(e) => ListSnap { state: "error", message: e.message(), rows: vec![] },
        }
    }

    fn comment_snap(author: &str, ts: &str, body: &str) -> CommentSnap {
        CommentSnap { author: author.to_string(), ago: when(ts), body: body.trim().chars().take(4000).collect() }
    }

    fn panel_snap(&self, v: GitView) -> Option<PanelSnap> {
        let fetch_state = |f: &dyn FetchInfo| -> Option<PanelSnap> {
            match f.state() {
                (true, _) => Some(PanelSnap::Loading),
                (_, Some(msg)) => Some(PanelSnap::Failed { message: msg }),
                _ => None,
            }
        };
        match v {
            GitView::Pulls => {
                let (_, f) = self.pull.as_ref()?;
                if let Some(s) = fetch_state(f) {
                    return Some(s);
                }
                let Fetch::Ready(d) = f else { return None };
                let (tone, label) = pull_state(&d.state, d.is_draft, &d.review_decision);
                let open = d.state == "OPEN";
                let mut actions = PrActions { merge: None, auto: None, ready: open && d.is_draft, close: open, reopen: !open && d.state == "CLOSED" };
                if open && let Some((_, Fetch::Ready(m))) = &self.merge {
                    if m.can_merge() {
                        actions.merge = Some(MergeSnap { label: t(m.methods[0].key()), methods: m.methods.iter().map(|x| t(x.key())).collect() });
                    }
                    if m.can_auto_merge() {
                        actions.auto = Some(if m.auto_merge || m.in_queue {
                            AutoSnap { id: "gp-auto-off", label: t("pr.disable_auto") }
                        } else {
                            AutoSnap { id: "gp-auto-on", label: if m.merge_queue { t("pr.merge_when_ready") } else { t("pr.enable_auto") } }
                        });
                    }
                }
                let (passed, failed, pending) = d.check_counts();
                Some(PanelSnap::Pr {
                    number: d.number,
                    title: d.title.clone(),
                    url: d.url.clone(),
                    state: label,
                    tone: tone_key(tone),
                    author: d.author.login.clone(),
                    head: d.head_ref_name.clone(),
                    base: d.base_ref_name.clone(),
                    add: d.additions,
                    del: d.deletions,
                    acting: self.acting.map(t),
                    actions,
                    body: d.body.trim().chars().take(4000).collect(),
                    checks: ChecksSnap {
                        passed,
                        failed,
                        pending,
                        rows: d
                            .status_check_rollup
                            .iter()
                            .map(|c| CheckSnap {
                                label: c.label().to_string(),
                                outcome: match c.outcome() {
                                    CheckState::Passed => "passed",
                                    CheckState::Failed => "failed",
                                    CheckState::Pending => "pending",
                                    CheckState::Skipped => "skipped",
                                },
                                url: c.url().to_string(),
                            })
                            .collect(),
                    },
                    reviews: d
                        .latest_reviews()
                        .into_iter()
                        .map(|r| {
                            let (badge, tone) = match r.state.as_str() {
                                "APPROVED" => (t("git.approved"), "ok"),
                                "CHANGES_REQUESTED" => (t("git.changes_requested"), "err"),
                                "DISMISSED" => (t("git.dismissed"), "neutral"),
                                _ => (t("git.commented"), "neutral"),
                            };
                            let c = Self::comment_snap(&r.author.login, &r.submitted_at, &r.body);
                            ReviewSnap { author: c.author, ago: c.ago, body: c.body, badge, tone }
                        })
                        .collect(),
                    comments: d.comments[d.comments.len().saturating_sub(30)..].iter().map(|m| Self::comment_snap(&m.author.login, &m.created_at, &m.body)).collect(),
                })
            }
            GitView::Issues => {
                let (_, f) = self.issue.as_ref()?;
                if let Some(s) = fetch_state(f) {
                    return Some(s);
                }
                let Fetch::Ready(d) = f else { return None };
                let activity = self.issue_edit.activity.as_ref().map(|(_, f)| match f {
                    Fetch::Loading => ActivitySnap { state: "loading", message: String::new(), items: vec![] },
                    Fetch::Failed(e) => ActivitySnap { state: "error", message: e.message(), items: vec![] },
                    Fetch::Ready(items) => ActivitySnap {
                        state: "ready",
                        message: String::new(),
                        items: items[items.len().saturating_sub(60)..]
                            .iter()
                            .map(|it| {
                                if it.event == "commented" {
                                    EventSnap { comment: Some(Self::comment_snap(&it.actor, &it.created_at, &it.detail)), actor: String::new(), what: String::new(), ago: String::new() }
                                } else {
                                    let what = if it.detail.is_empty() { it.event.replace(['_', '-'], " ") } else { format!("{} {}", it.event.replace(['_', '-'], " "), it.detail) };
                                    EventSnap { comment: None, actor: it.actor.clone(), what, ago: when(&it.created_at) }
                                }
                            })
                            .collect(),
                    },
                });
                Some(PanelSnap::Issue {
                    number: d.number,
                    title: d.title.clone(),
                    url: d.url.clone(),
                    author: d.author.login.clone(),
                    ago: when(&d.created_at),
                    labels: d.labels.iter().take(4).map(|l| l.name.clone()).collect(),
                    open: d.state.eq_ignore_ascii_case("OPEN"),
                    acting: self.acting.map(t),
                    editing: self.issue_edit.editing,
                    edit_n: self.issue_edit.edit_n,
                    edit_title: self.issue_edit.title.clone(),
                    edit_body: self.issue_edit.body.clone(),
                    body: d.body.trim().chars().take(4000).collect(),
                    activity,
                    comments: d.comments[d.comments.len().saturating_sub(30)..].iter().map(|m| Self::comment_snap(&m.author.login, &m.created_at, &m.body)).collect(),
                    comment_n: self.issue_edit.comment_n,
                })
            }
            GitView::Ci => {
                let (id, f) = self.run.as_ref()?;
                let run = self.remote.data.runs.as_ref().ok()?.iter().find(|r| r.database_id == *id)?.clone();
                let (tone, label) = if !run.finished() {
                    ("neutral", t("git.running"))
                } else if run.failed() {
                    ("err", t("git.failed"))
                } else {
                    ("ok", t("git.passed"))
                };
                let failed = run.failed();
                let log = match f {
                    _ if !failed => LogSnap { kind: "muted", text: t("git.no_failed_log") },
                    Fetch::Loading => LogSnap { kind: "busy", text: String::new() },
                    Fetch::Failed(e) => LogSnap { kind: "muted", text: e.message() },
                    Fetch::Ready(log) if log.trim().is_empty() => LogSnap { kind: "muted", text: t("git.no_failed_log") },
                    Fetch::Ready(log) => {
                        let lines: Vec<&str> = log.lines().collect();
                        LogSnap { kind: "log", text: lines[lines.len().saturating_sub(120)..].join("\n") }
                    }
                };
                Some(PanelSnap::Run {
                    id: run.database_id,
                    title: run.display_title.clone(),
                    url: run.url.clone(),
                    state: label,
                    tone,
                    workflow: run.workflow_name.clone(),
                    branch: run.head_branch.clone(),
                    event: run.event.clone(),
                    ago: when(&run.created_at),
                    failed,
                    log,
                })
            }
            _ => None,
        }
    }

    fn snapshot(&self, cx: &App) -> GitSnap {
        let v = self.view(cx);
        let data = &self.remote.data;
        let loaded = self.remote.loaded;
        let open_pull = self.pull.as_ref().map(|(n, _)| *n);
        let open_issue = self.issue.as_ref().map(|(n, _)| *n);
        let open_run = self.run.as_ref().map(|(n, _)| *n);
        GitSnap {
            repo: self.is_repo,
            trust_hint: self.is_repo && !self.trusted,
            view: match v {
                GitView::Changes => "changes",
                GitView::History => "history",
                GitView::Pulls => "pulls",
                GitView::Issues => "issues",
                GitView::Ci => "ci",
            },
            sources_take_over: self.sources.read(cx).takes_over(v, cx),
            side: self.side_snap(cx),
            toolbar: ToolbarSnap {
                pulls: if loaded { data.pulls.as_ref().map_or(0, Vec::len) } else { 0 },
                issues: if loaded { data.issues.as_ref().map_or(0, Vec::len) } else { 0 },
                failing: data.runs.as_ref().is_ok_and(|runs| runs.iter().any(|r| r.failed())),
                budget: self.budget_snap(),
                branch_label: self.only_branch.clone().unwrap_or_else(|| t("git.all_branches")),
                branches: self.branches.iter().map(|b| b.name.clone()).collect(),
                only_branch: self.only_branch.clone(),
                searching: self.searching,
                search_n: self.search_n,
            },
            history: if v == GitView::History { self.history_snap() } else { HistorySnap { gw: 0., rows: vec![] } },
            detail: if v == GitView::History { self.detail_snap() } else { None },
            pulls: self.list_state(&data.pulls, |i, pr| {
                let (tone, label) = pull_state(&pr.state, pr.is_draft, &pr.review_decision);
                PullRow { i, number: pr.number, title: pr.title.clone(), state: label, tone: tone_key(tone), head: pr.head_ref_name.clone(), author: pr.author.login.clone(), ago: when(&pr.updated_at), sel: open_pull == Some(pr.number) }
            }),
            issues: self.list_state(&data.issues, |i, is| IssueRow { i, number: is.number, title: is.title.clone(), labels: is.labels.iter().take(3).map(|l| l.name.clone()).collect(), ago: when(&is.updated_at), sel: open_issue == Some(is.number) }),
            ci: self.list_state(&data.runs, |i, r| RunRow {
                i,
                id: r.database_id,
                title: r.display_title.clone(),
                workflow: r.workflow_name.clone(),
                branch: r.head_branch.clone(),
                ago: when(&r.created_at),
                status: if !r.finished() {
                    "running"
                } else if r.failed() {
                    "failed"
                } else {
                    "passed"
                },
                sel: open_run == Some(r.database_id),
            }),
            panel: self.panel_snap(v),
        }
    }
}

/// Loading / failed, for the panel of any fetch.
trait FetchInfo {
    fn state(&self) -> (bool, Option<String>);
}

impl<T> FetchInfo for Fetch<T> {
    fn state(&self) -> (bool, Option<String>) {
        match self {
            Fetch::Loading => (true, None),
            Fetch::Failed(e) => (false, Some(e.message())),
            Fetch::Ready(_) => (false, None),
        }
    }
}

fn tone_key(t: Tone) -> &'static str {
    match t {
        Tone::Neutral => "neutral",
        Tone::Accent => "accent",
        Tone::Ok => "ok",
        Tone::Err => "err",
        Tone::Info => "info",
    }
}

#[derive(Serialize)]
struct BranchSnap {
    name: String,
    status: Option<&'static str>,
    current: bool,
    sel: bool,
    ab: String,
}

#[derive(Serialize)]
struct SideSnap {
    name: String,
    branches: Vec<BranchSnap>,
    tags: Vec<String>,
}

#[derive(Serialize)]
struct BudgetSnap {
    text: String,
    tip: String,
    low: bool,
}

#[derive(Serialize)]
struct ToolbarSnap {
    pulls: usize,
    issues: usize,
    failing: bool,
    budget: Option<BudgetSnap>,
    branch_label: String,
    branches: Vec<String>,
    only_branch: Option<String>,
    searching: bool,
    search_n: u64,
}

#[derive(Serialize)]
struct GraphSnap {
    top: Vec<usize>,
    bottom: Vec<usize>,
    /// (from lane, to lane, colour lane)
    cross: Vec<(usize, usize, usize)>,
    dot: usize,
    merge: bool,
}

#[derive(Serialize)]
struct RefSnap {
    name: String,
    head: bool,
}

#[derive(Serialize)]
struct CommitSnap {
    i: usize,
    hash: String,
    refs: Vec<RefSnap>,
    subject: String,
    author: String,
    agent: Option<String>,
    ago: String,
    sel: bool,
    g: GraphSnap,
}

#[derive(Serialize)]
struct HistorySnap {
    gw: f32,
    rows: Vec<CommitSnap>,
}

#[derive(Serialize)]
struct FileSnap {
    path: String,
    dir: String,
    name: String,
    code: String,
    color: &'static str,
    added: u32,
    removed: u32,
    sel: bool,
}

#[derive(Serialize)]
struct DetailSnap {
    subject: String,
    body: String,
    author: String,
    agent: Option<String>,
    ago: String,
    short: String,
    hash: String,
    acting: Option<String>,
    files: Vec<FileSnap>,
}

#[derive(Serialize)]
struct ListSnap<R> {
    state: &'static str,
    message: String,
    rows: Vec<R>,
}

#[derive(Serialize)]
struct PullRow {
    i: usize,
    number: u64,
    title: String,
    state: String,
    tone: &'static str,
    head: String,
    author: String,
    ago: String,
    sel: bool,
}

#[derive(Serialize)]
struct IssueRow {
    i: usize,
    number: u64,
    title: String,
    labels: Vec<String>,
    ago: String,
    sel: bool,
}

#[derive(Serialize)]
struct RunRow {
    i: usize,
    id: u64,
    title: String,
    workflow: String,
    branch: String,
    ago: String,
    status: &'static str,
    sel: bool,
}

#[derive(Serialize)]
struct CommentSnap {
    author: String,
    ago: String,
    body: String,
}

#[derive(Serialize)]
struct ReviewSnap {
    author: String,
    ago: String,
    body: String,
    badge: String,
    tone: &'static str,
}

#[derive(Serialize)]
struct CheckSnap {
    label: String,
    outcome: &'static str,
    url: String,
}

#[derive(Serialize)]
struct ChecksSnap {
    passed: usize,
    failed: usize,
    pending: usize,
    rows: Vec<CheckSnap>,
}

#[derive(Serialize)]
struct MergeSnap {
    label: String,
    methods: Vec<String>,
}

#[derive(Serialize)]
struct AutoSnap {
    id: &'static str,
    label: String,
}

#[derive(Serialize)]
struct PrActions {
    merge: Option<MergeSnap>,
    auto: Option<AutoSnap>,
    ready: bool,
    close: bool,
    reopen: bool,
}

#[derive(Serialize)]
struct EventSnap {
    comment: Option<CommentSnap>,
    actor: String,
    what: String,
    ago: String,
}

#[derive(Serialize)]
struct ActivitySnap {
    state: &'static str,
    message: String,
    items: Vec<EventSnap>,
}

#[derive(Serialize)]
struct LogSnap {
    kind: &'static str,
    text: String,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PanelSnap {
    Loading,
    Failed {
        message: String,
    },
    Pr {
        number: u64,
        title: String,
        url: String,
        state: String,
        tone: &'static str,
        author: String,
        head: String,
        base: String,
        add: u32,
        del: u32,
        acting: Option<String>,
        actions: PrActions,
        body: String,
        checks: ChecksSnap,
        reviews: Vec<ReviewSnap>,
        comments: Vec<CommentSnap>,
    },
    Issue {
        number: u64,
        title: String,
        url: String,
        author: String,
        ago: String,
        labels: Vec<String>,
        open: bool,
        acting: Option<String>,
        editing: bool,
        edit_n: u64,
        edit_title: String,
        edit_body: String,
        body: String,
        activity: Option<ActivitySnap>,
        comments: Vec<CommentSnap>,
        comment_n: u64,
    },
    Run {
        id: u64,
        title: String,
        url: String,
        state: String,
        tone: &'static str,
        workflow: String,
        branch: String,
        event: String,
        ago: String,
        failed: bool,
        log: LogSnap,
    },
}

/// The `git` topic.
#[derive(Serialize)]
struct GitSnap {
    repo: bool,
    /// Not trusted: no git information, a "Trust …?" button instead.
    trust_hint: bool,
    view: &'static str,
    sources_take_over: bool,
    side: SideSnap,
    toolbar: ToolbarSnap,
    history: HistorySnap,
    detail: Option<DetailSnap>,
    pulls: ListSnap<PullRow>,
    issues: ListSnap<IssueRow>,
    ci: ListSnap<RunRow>,
    panel: Option<PanelSnap>,
}

#[derive(Deserialize)]
struct ViewArg {
    view: String,
}

#[derive(Deserialize)]
struct NameArg {
    name: Option<String>,
}

#[derive(Deserialize)]
struct HashArg {
    hash: String,
}

#[derive(Deserialize)]
struct PathArg {
    path: String,
}

#[derive(Deserialize)]
struct TextArg {
    text: String,
}

#[derive(Deserialize)]
struct NumArg {
    n: u64,
}

#[derive(Deserialize)]
struct IdArg {
    id: u64,
}

#[derive(Deserialize)]
struct AskArg {
    what: String,
    hash: Option<String>,
    n: Option<u64>,
}

#[derive(Deserialize)]
struct MergeArg {
    n: u64,
    i: usize,
}

#[derive(Deserialize)]
struct SaveArg {
    n: u64,
    title: String,
    body: String,
}

#[derive(Deserialize)]
struct CommentArg {
    n: u64,
    text: String,
}

#[derive(Deserialize)]
struct UrlArg {
    url: String,
}

impl Render for GitPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let v = self.view(cx);
        if v == GitView::Changes && self.is_repo && self.trusted {
            // The checkout's changes against its base, as the Source Control.
            let (root, base) = {
                let s = self.state.read(cx);
                (s.ws.as_ref().map(|w| w.root.clone()), s.base.clone())
            };
            if let Some(root) = root {
                self.changes.update(cx, |c, cx| c.show_dir(root.clone(), root, base, cx));
            }
        }
        natives::put_view("git-changes", self.changes.clone());
        natives::put_view("git-sources", self.sources.clone());
        let me = cx.entity().downgrade();
        let surface = jsui::surface("git", "git-place")
            .on("view", on(&me, |this, p: ViewArg, _, cx| {
                let v = match p.view.as_str() {
                    "history" => GitView::History,
                    "pulls" => GitView::Pulls,
                    "issues" => GitView::Issues,
                    "ci" => GitView::Ci,
                    _ => GitView::Changes,
                };
                this.set_view(v, cx);
            }))
            .on("branch", on(&me, |this, p: NameArg, _, cx| this.set_branch(p.name, cx)))
            .on("select", on(&me, |this, p: HashArg, _, cx| this.select(p.hash, cx)))
            .on("file", on(&me, |this, p: PathArg, _, cx| this.select_file(p.path, cx)))
            .on("search_toggle", on(&me, |this, _: Value, _, cx| {
                this.searching = !this.searching;
                if !this.searching {
                    this.search.clear();
                }
                this.search_n += 1;
                cx.notify();
            }))
            .on("search", on(&me, |this, p: TextArg, _, cx| {
                this.search = p.text;
                cx.notify();
            }))
            .on("refresh", on(&me, |this, _: Value, _, cx| this.refresh(cx)))
            .on("trust", on(&me, |this, _: Value, _, cx| this.ask_trust(cx)))
            .on("pull", on(&me, |this, p: NumArg, _, cx| this.open_pull(p.n, cx)))
            .on("issue", on(&me, |this, p: NumArg, _, cx| this.open_issue(p.n, cx)))
            .on("run", on(&me, |this, p: IdArg, _, cx| {
                if let Some(r) = this.remote.data.runs.as_ref().ok().and_then(|runs| runs.iter().find(|r| r.database_id == p.id).cloned()) {
                    this.open_run(&r, cx);
                }
            }))
            .on("fix_ci", on(&me, |this, p: IdArg, _, cx| {
                if let Some(r) = this.remote.data.runs.as_ref().ok().and_then(|runs| runs.iter().find(|r| r.database_id == p.id).cloned()) {
                    this.fix_ci(r, cx);
                }
            }))
            .on("start_issue", on(&me, |this, p: NumArg, _, cx| {
                let found = this.remote.data.issues.as_ref().ok().and_then(|l| l.iter().find(|i| i.number == p.n)).map(|i| (i.url.clone(), i.task_prompt()));
                let found = found.or_else(|| match &this.issue {
                    Some((n, Fetch::Ready(d))) if *n == p.n => Some((d.url.clone(), d.task_prompt())),
                    _ => None,
                });
                if let Some((url, prompt)) = found {
                    this.start_issue(p.n, url, prompt, cx);
                }
            }))
            .on("ask", on(&me, |this, p: AskArg, _, cx| {
                let short = |h: &str| h.chars().take(7).collect::<String>();
                this.ask = match (p.what.as_str(), p.hash, p.n) {
                    ("checkout", Some(h), _) => Some(GitAsk::Checkout(h.clone(), short(&h))),
                    ("cherry_pick", Some(h), _) => Some(GitAsk::CherryPick(h.clone(), short(&h))),
                    ("revert", Some(h), _) => Some(GitAsk::Revert(h.clone(), short(&h))),
                    ("close_pr", _, Some(n)) => Some(GitAsk::ClosePr(n)),
                    ("close_issue", _, Some(n)) => Some(GitAsk::CloseIssue(n)),
                    _ => None,
                };
                cx.notify();
            }))
            .on("merge", on(&me, |this, p: MergeArg, _, cx| {
                let method = match &this.merge {
                    Some((_, Fetch::Ready(m))) => m.methods.get(p.i).copied(),
                    _ => None,
                };
                if let Some(method) = method {
                    let n = p.n;
                    this.gh_act("pr.merging", "pr.merged", move |root| gha::merge(root, n, method), cx);
                }
            }))
            .on("auto", on(&me, |this, p: NumArg, _, cx| {
                let Some((_, Fetch::Ready(m))) = &this.merge else { return };
                let n = p.n;
                if m.auto_merge || m.in_queue {
                    this.gh_act("pr.updating", "pr.auto_disabled", move |root| gha::disable_auto_merge(root, n), cx);
                } else {
                    let method = m.methods.first().copied().unwrap_or(gha::Method::Squash);
                    this.gh_act("pr.updating", "pr.auto_enabled", move |root| gha::enable_auto_merge(root, n, method), cx);
                }
            }))
            .on("ready", on(&me, |this, p: NumArg, _, cx| {
                let n = p.n;
                this.gh_act("pr.updating", "pr.marked_ready", move |root| gha::mark_ready(root, n), cx);
            }))
            .on("reopen_pr", on(&me, |this, p: NumArg, _, cx| {
                let n = p.n;
                this.gh_act("pr.updating", "pr.reopened", move |root| gha::reopen_pr(root, n), cx);
            }))
            .on("reopen_issue", on(&me, |this, p: NumArg, _, cx| {
                let n = p.n;
                this.gh_act("issue.reopening", "issue.reopened", move |root| gha::reopen_issue(root, n), cx);
            }))
            .on("issue_edit", on(&me, |this, _: Value, _, cx| {
                if let Some((_, Fetch::Ready(d))) = &this.issue {
                    let d = d.clone();
                    this.edit_issue(&d, cx);
                }
            }))
            .on("issue_edit_cancel", on(&me, |this, _: Value, _, cx| {
                this.issue_edit.editing = false;
                cx.notify();
            }))
            .on("issue_save", on(&me, |this, p: SaveArg, _, cx| this.save_issue(p.n, p.title, p.body, cx)))
            .on("comment", on(&me, |this, p: CommentArg, _, cx| this.comment_issue(p.n, p.text, cx)))
            .on("copy", on(&me, |_, p: TextArg, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(p.text))))
            .on("open_url", on(&me, |_, p: UrlArg, _, cx| cx.open_url(&p.url)));
        // The asking dialog is the app's confirm (a script surface too).
        div().size_full().child(surface).children(self.ask_view(window, cx))
    }
}
