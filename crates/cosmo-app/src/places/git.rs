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

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::agents::changes::ChangesPanel;
use crate::state::{AppState, GitView, Place, UiRequest};
use crate::theme::pal;
use crate::ui::confirm::{Confirm, confirm_dialog};
use crate::ui::*;
use cosmo_core::gh::{self, CheckState, GhError, Issue, IssueDetail, PullDetail, PullRequest, Run};
use cosmo_core::gh_actions::{self as gha, MergeOptions, RateLimit, TimelineItem};
use cosmo_core::git::{self, BranchInfo, Commit, CommitDetail, DiffLine};
use cosmo_core::git_ops;
use cosmo_core::model::ago;
use cosmo_core::providers::AgentKind;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::*;

const ROW_H: f32 = 36.;
const LANE_W: f32 = 16.;
/// Commits drawn in the graph.
const LOG_LIMIT: usize = 400;
/// Width of the detail panels.
const PANEL_W: f32 = 400.;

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
    title: Entity<InputState>,
    body: Entity<TextareaState>,
    comment: Entity<TextareaState>,
    activity: Option<(u64, Fetch<Vec<TimelineItem>>)>,
}

pub struct GitPlace {
    state: Entity<AppState>,
    is_repo: bool,
    branch: String,
    branches: Vec<BranchInfo>,
    tags: Vec<String>,
    commits: Vec<Commit>,
    selected: Option<String>,
    detail: Option<CommitDetail>,
    file: Option<String>,
    diff: Vec<DiffLine>,
    only_branch: Option<String>,
    /// Commits reachable from `only_branch`.
    branch_hashes: Option<std::collections::HashSet<String>>,
    branch_menu: bool,
    search: Entity<InputState>,
    searching: bool,
    remote: Remote,
    /// The open pull request / issue / CI run and what was fetched for it.
    pull: Option<(u64, Fetch<PullDetail>)>,
    issue: Option<(u64, Fetch<IssueDetail>)>,
    run: Option<(u64, Fetch<String>)>,
    /// The open pull request's merge options.
    merge: Option<(u64, Fetch<MergeOptions>)>,
    merge_menu: bool,
    acting: Option<&'static str>,
    ask: Option<GitAsk>,
    issue_edit: IssueEdit,
    rev: u64,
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
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("git.search")));
        let issue_edit = IssueEdit {
            editing: false,
            title: cx.new(|cx| InputState::new(window, cx).placeholder(t("issue.title"))),
            body: cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 14).placeholder(t("issue.body"))),
            comment: cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 8).placeholder(t("pr.comment_placeholder"))),
            activity: None,
        };
        let changes = cx.new(|cx| ChangesPanel::new_wide(state.clone(), window, cx));
        let sources = cx.new(|cx| crate::places::sources::Sources::new(state.clone(), window, cx));
        let subs = vec![
            cx.observe(&sources, |_, _, cx| cx.notify()),
            cx.observe(&state, |this, state, cx| {
                if state.read(cx).revision != this.rev {
                    this.reload(cx);
                }
                cx.notify();
            }),
            cx.subscribe(&search, |_, _, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Change) {
                    cx.notify();
                }
            }),
        ];
        let mut this = Self {
            state,
            is_repo: false,
            branch: String::new(),
            branches: vec![],
            tags: vec![],
            commits: vec![],
            selected: None,
            detail: None,
            file: None,
            diff: vec![],
            only_branch: None,
            branch_hashes: None,
            branch_menu: false,
            search,
            searching: false,
            remote: Remote::default(),
            pull: None,
            issue: None,
            run: None,
            merge: None,
            merge_menu: false,
            acting: None,
            ask: None,
            issue_edit,
            rev: 0,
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

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        self.is_repo = w.is_git();
        if !self.is_repo {
            cx.notify();
            return;
        }
        let root = w.root.clone();
        let job = blocking(cx, move || {
            let branch = git::current_branch(&root).unwrap_or_default();
            let commits = git::log(&root, LOG_LIMIT).unwrap_or_default();
            let branches = git::branch_infos(&root, &branch);
            (branch, commits, branches, git::tags(&root))
        });
        cx.spawn(async move |this, cx| {
            if let Some((branch, commits, branches, tags)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.branch = branch;
                    this.commits = commits;
                    this.branches = branches;
                    this.tags = tags;
                    if this.selected.is_none()
                        && let Some(first) = this.commits.first().map(|c| c.hash.clone())
                    {
                        this.select(first, cx);
                    }
                    cx.notify();
                });
            }
        })
        .detach();
        if !matches!(self.view(cx), GitView::History | GitView::Changes) && !self.remote.loaded {
            self.load_remote(cx);
        }
    }

    fn load_remote(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root(cx) else { return };
        if self.remote.loading {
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
                        this.diff = diff;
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
                    this.diff = diff;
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
        self.merge_menu = false;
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
        self.merge_menu = false;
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

    fn save_issue(&mut self, number: u64, cx: &mut Context<Self>) {
        let title = self.issue_edit.title.read(cx).value().trim().to_string();
        let body = self.issue_edit.body.read(cx).value().to_string();
        self.issue_edit.editing = false;
        self.gh_act("issue.saving", "issue.saved", move |root| gha::edit_issue(root, number, &title, &body), cx);
    }

    fn comment_issue(&mut self, number: u64, window: &mut Window, cx: &mut Context<Self>) {
        let body = self.issue_edit.comment.read(cx).value().trim().to_string();
        if body.is_empty() {
            return;
        }
        self.issue_edit.comment.update(cx, |s, cx| s.set_value("", window, cx));
        self.gh_act("pr.commenting", "pr.commented", move |root| gha::comment_issue(root, number, &body), cx);
    }

    fn edit_issue(&mut self, d: &IssueDetail, window: &mut Window, cx: &mut Context<Self>) {
        self.issue_edit.editing = true;
        let (title, body) = (d.title.clone(), d.body.clone());
        self.issue_edit.title.update(cx, |s, cx| s.set_value(title, window, cx));
        self.issue_edit.body.update(cx, |s, cx| s.set_value(body, window, cx));
        cx.notify();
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

    /// The API budget chip (REST / Search / GraphQL on hover).
    fn budget_chip(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let b = self.remote.budget?;
        let p = pal(cx);
        let reset = |ts: i64| {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
            ((ts - now).max(0) / 60).to_string()
        };
        let tip = [
            tf("gh.budget_line", &[("name", &t("gh.budget_rest")), ("left", &b.core.remaining.to_string()), ("limit", &b.core.limit.to_string()), ("min", &reset(b.core.reset))]),
            tf("gh.budget_line", &[("name", &t("gh.budget_search")), ("left", &b.search.remaining.to_string()), ("limit", &b.search.limit.to_string()), ("min", &reset(b.search.reset))]),
            tf("gh.budget_line", &[("name", &t("gh.budget_graphql")), ("left", &b.graphql.remaining.to_string()), ("limit", &b.graphql.limit.to_string()), ("min", &reset(b.graphql.reset))]),
        ]
        .join("\n");
        let low = (b.core.limit > 0 && b.core.remaining * 10 < b.core.limit) || (b.graphql.limit > 0 && b.graphql.remaining * 10 < b.graphql.limit);
        Some(
            div()
                .id("gh-budget")
                .flex_none()
                .px(px(6.))
                .text_size(px(11.))
                .font_family(crate::fonts::MONO)
                .text_color(if low { p.st_err } else { p.fg3 })
                .child(tf("gh.budget", &[("left", &b.core.remaining.to_string()), ("limit", &b.core.limit.to_string())]))
                .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
                .into_any_element(),
        )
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

    // ---- views ----------------------------------------------------------------

    fn side(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let s = self.state.read(cx);
        let name = s.ws.as_ref().map(|w| w.name()).unwrap_or_default();
        let runs = s.runs.clone();
        let mut c = col().w(px(200.)).h_full().flex_none().p(px(8.)).gap(px(1.)).border_r_1().border_color(p.sheet_line);
        c = c.child(
            row()
                .h(px(32.))
                .mb(px(12.))
                .px(px(10.))
                .gap(px(8.))
                .rounded(px(6.))
                .border_1()
                .border_color(p.line_strong)
                .child(ico(IconName::Folder, 14., p.fg3))
                .child(div().flex_1().truncate().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(name)),
        );
        c = c.child(div().px(px(8.)).pb(px(4.)).child(section_label(t("git.branches"), cx)));
        for (i, b) in self.branches.iter().enumerate() {
            let status = runs.iter().filter(|r| r.branch.as_deref() == Some(b.name.as_str())).map(Status::of_run).max_by_key(|s| s.urgency());
            let sel = self.only_branch.as_deref() == Some(b.name.as_str());
            let name = b.name.clone();
            let mut ab = Vec::new();
            if b.ahead > 0 {
                ab.push(format!("\u{2191}{}", b.ahead));
            }
            if b.behind > 0 {
                ab.push(format!("\u{2193}{}", b.behind));
            }
            c = c.child(
                div()
                    .id(("branch", i))
                    .h(px(28.))
                    .px(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .text_size(px(13.))
                    .when(sel, |d| d.bg(p.sel).text_color(p.fg))
                    .when(!sel, |d| d.text_color(p.fg2).hover(|s| s.bg(p.hover)))
                    .when_some(status, |d, s| d.child(status_dot(s, cx)))
                    .child(div().flex_1().min_w_0().truncate().when(b.current, |d| d.font_weight(FontWeight::MEDIUM).text_color(p.fg)).child(b.name.clone()))
                    .child(div().font_family(crate::fonts::MONO).text_size(px(11.)).text_color(p.fg3).child(ab.join(" ")))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let next = if this.only_branch.as_deref() == Some(name.as_str()) { None } else { Some(name.clone()) };
                        this.set_branch(next, cx);
                    })),
            );
        }
        if !self.tags.is_empty() {
            c = c.child(div().px(px(8.)).pt(px(16.)).pb(px(4.)).child(section_label(t("git.tags"), cx)));
            for tg in self.tags.iter().take(10) {
                c = c.child(row().h(px(28.)).px(px(8.)).text_size(px(13.)).text_color(p.fg2).child(tg.clone()));
            }
        }
        div().id("git-side").h_full().overflow_y_scrollbar().child(c).into_any_element()
    }

    fn toolbar(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let v = self.view(cx);
        let data = &self.remote.data;
        let failing = data.runs.as_ref().is_ok_and(|runs| runs.iter().any(|r| r.failed()));
        let count = |n: usize, cx: &App| (self.remote.loaded && n > 0).then(|| seg_count(n, cx));

        let segs = segmented(cx)
            .child(seg_icon("g-changes", Some(IconName::GitCompare), t("changes.title"), v == GitView::Changes, cx).on_click(cx.listener(|this, _, _, cx| this.set_view(GitView::Changes, cx))))
            .child(seg_icon("g-hist", Some(IconName::GitCommitHorizontal), t("git.history"), v == GitView::History, cx).on_click(cx.listener(|this, _, _, cx| this.set_view(GitView::History, cx))))
            .child(seg_icon("g-prs", Some(IconName::GitPullRequest), t("git.pulls"), v == GitView::Pulls, cx).children(count(data.pulls.as_ref().map_or(0, Vec::len), cx)).on_click(cx.listener(|this, _, _, cx| this.set_view(GitView::Pulls, cx))))
            .child(seg_icon("g-iss", Some(IconName::CircleDot), t("git.issues"), v == GitView::Issues, cx).children(count(data.issues.as_ref().map_or(0, Vec::len), cx)).on_click(cx.listener(|this, _, _, cx| this.set_view(GitView::Issues, cx))))
            .child(seg_icon("g-ci", Some(IconName::Play), t("git.ci"), v == GitView::Ci, cx).when(failing, |d| d.child(ico(IconName::X, 12., p.st_err))).on_click(cx.listener(|this, _, _, cx| this.set_view(GitView::Ci, cx))));
        let branch_label = self.only_branch.clone().unwrap_or_else(|| t("git.all_branches"));
        let mut items = vec![menu_item("gb-all", t("git.all_branches"), self.only_branch.is_none(), cx)
            .on_click(cx.listener(|this, _, _, cx| {
                this.branch_menu = false;
                this.set_branch(None, cx);
            }))
            .into_any_element()];
        for b in &self.branches {
            let n = b.name.clone();
            items.push(
                menu_item(SharedString::from(format!("gb-{}", b.name)), b.name.clone(), self.only_branch.as_deref() == Some(b.name.as_str()), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.branch_menu = false;
                        this.set_branch(Some(n.clone()), cx);
                    }))
                    .into_any_element(),
            );
        }
        let branches = col()
            .child(chip("g-branch", branch_label, Some(IconName::GitBranch), ChipKind::Ghost, cx).child(ico(IconName::ChevronDown, 12., p.fg4)).on_click(cx.listener(|this, _, _, cx| {
                this.branch_menu = !this.branch_menu;
                cx.notify();
            })))
            .when(self.branch_menu, |d| {
                d.child(menu_w(
                    items,
                    220.,
                    cx.listener(|this, _, _, cx| {
                        this.branch_menu = false;
                        cx.notify();
                    }),
                    cx,
                ))
            });
        row()
            .h(px(48.))
            .flex_none()
            .pl(px(16.))
            .pr(px(12.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(segs)
            .child(div().flex_1())
            .when(!matches!(v, GitView::History | GitView::Changes), |d| d.children(self.budget_chip(cx)))
            .when(v == GitView::History, |d| d.child(branches))
            .when(self.searching, |d| d.child(div().w(px(200.)).child(text_field(&self.search, true, cx))))
            .when(v == GitView::History, |d| {
                d.child(icon_button_sized("g-search", IconName::Search, t("git.search"), 28., 14., cx).on_click(cx.listener(|this, _, window, cx| {
                    this.searching = !this.searching;
                    if this.searching {
                        let h = this.search.read(cx).focus_handle(cx);
                        window.focus(&h, cx);
                    }
                    cx.notify();
                })))
            })
            .child(icon_button_sized("g-refresh", IconName::RefreshCw, t("common.refresh"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                this.remote.loaded = false;
                this.reload(cx);
                if this.view(cx) == GitView::Changes {
                    this.changes.update(cx, |c, cx| c.reload(cx));
                } else if this.view(cx) != GitView::History {
                    this.load_remote(cx);
                }
                if let Some((n, _)) = this.pull {
                    this.open_pull(n, cx);
                }
                if let Some((n, _)) = this.issue {
                    this.open_issue(n, cx);
                }
            })))
            .into_any_element()
    }

    fn history(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let q = self.search.read(cx).value().to_lowercase();
        let max_lanes = self.commits.iter().map(|c| c.through.iter().chain(std::iter::once(&c.lane)).max().copied().unwrap_or(0) + 1).max().unwrap_or(1).min(8);
        let lane_color = |l: usize| p.lanes[l % p.lanes.len()];
        let mut rows = Vec::new();
        let mut prev_through: Vec<usize> = vec![];
        for (i, c) in self.commits.iter().enumerate() {
            let shown = (q.is_empty() || c.subject.to_lowercase().contains(&q) || c.author.to_lowercase().contains(&q) || c.hash.starts_with(&q))
                && self.branch_hashes.as_ref().is_none_or(|set| set.contains(&c.hash));
            let through = c.through.clone();
            if !shown {
                prev_through = through;
                continue;
            }
            let gw = max_lanes as f32 * LANE_W + 8.;
            let mut graph = div().relative().w(px(gw)).h(px(ROW_H)).flex_none();
            for &l in prev_through.iter().filter(|&&l| l < max_lanes) {
                graph = graph.child(div().absolute().left(px(l as f32 * LANE_W + 7.)).top_0().w(px(1.5)).h(px(ROW_H / 2.)).bg(lane_color(l)));
            }
            for &l in c.through.iter().filter(|&&l| l < max_lanes) {
                graph = graph.child(div().absolute().left(px(l as f32 * LANE_W + 7.)).top(px(ROW_H / 2.)).w(px(1.5)).h(px(ROW_H / 2.)).bg(lane_color(l)));
            }
            for &pl in c.parent_lanes.iter().filter(|&&pl| pl != c.lane && pl < max_lanes) {
                let (a, b) = (c.lane.min(pl), c.lane.max(pl));
                graph = graph.child(div().absolute().left(px(a as f32 * LANE_W + 7.)).top(px(ROW_H / 2. - 0.75)).w(px((b - a) as f32 * LANE_W + 1.5)).h(px(1.5)).bg(lane_color(pl)));
            }
            let lane = c.lane.min(max_lanes - 1);
            let merge = c.parents.len() > 1;
            graph = graph.child(
                div()
                    .absolute()
                    .left(px(lane as f32 * LANE_W + 3.5))
                    .top(px(ROW_H / 2. - 4.5))
                    .size(px(9.))
                    .rounded_full()
                    .bg(if merge { p.sheet } else { lane_color(lane) })
                    .border(px(1.5))
                    .border_color(lane_color(lane)),
            );
            prev_through = through;
            let refs: Vec<String> = c.refs.split(", ").filter(|r| !r.is_empty() && *r != "HEAD").map(|r| r.replace("HEAD -> ", "").replace("tag: ", "")).collect();
            let sel = self.selected.as_deref() == Some(c.hash.as_str());
            let hash = c.hash.clone();
            let author: AnyElement = match author_agent(&c.author) {
                Some(k) => div().size(px(20.)).flex().items_center().justify_center().child(agent_glyph(k, 16., cx)).into_any_element(),
                None => person(&c.author, 20., cx).into_any_element(),
            };
            let head = self.branch.clone();
            rows.push(
                div()
                    .id(("commit", i))
                    .h(px(ROW_H))
                    .pl(px(12.))
                    .pr(px(16.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .cursor_pointer()
                    .when(sel, |d| d.bg(p.sel))
                    .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                    .child(graph)
                    .children(refs.into_iter().take(2).map(|r| ref_chip(r.clone(), r == head, cx)))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(p.fg).child(c.subject.clone()))
                    .child(author)
                    .child(div().w(px(32.)).flex_none().text_right().text_size(px(12.)).text_color(p.fg3).child(ago(c.time)))
                    .on_click(cx.listener(move |this, _, _, cx| this.select(hash.clone(), cx)))
                    .into_any_element(),
            );
        }
        if rows.is_empty() {
            return empty(IconName::GitCommitHorizontal, t("git.no_commits"), "", cx).into_any_element();
        }
        div().id("graph").size_full().overflow_y_scrollbar().py(px(4.)).children(rows).into_any_element()
    }

    fn detail_panel(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(d) = &self.detail else { return div().into_any_element() };
        let short: String = d.hash.chars().take(7).collect();
        let full = d.hash.clone();
        let author: AnyElement = match author_agent(&d.author) {
            Some(k) => agent_glyph(k, 16., cx),
            None => person(&d.author, 18., cx).into_any_element(),
        };
        let current = self.file.clone();
        let files = col().p(px(8.)).gap(px(1.)).border_b_1().border_color(p.sheet_line).children(d.files.iter().enumerate().map(|(i, f)| {
            let sel = current.as_deref() == Some(f.path.as_str());
            let path = f.path.clone();
            let color = match f.code {
                'A' => p.add,
                'D' => p.del,
                _ => p.st_wait_text,
            };
            div()
                .id(("cf", i))
                .h(px(28.))
                .px(px(8.))
                .flex()
                .flex_row()
                .items_center()
                .gap(px(8.))
                .rounded(px(6.))
                .cursor_pointer()
                .when(sel, |d| d.bg(p.sel))
                .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                .child(div().w(px(14.)).text_center().font_family(crate::fonts::MONO).text_size(px(11.)).font_weight(FontWeight::SEMIBOLD).text_color(color).child(f.code.to_string()))
                .child(path_label(&f.path, cx).flex_1().text_size(px(13.)))
                .child(nums(f.added, f.removed, cx))
                .on_click(cx.listener(move |this, _, _, cx| this.select_file(path.clone(), cx)))
        }));
        col()
            .w(px(336.))
            .h_full()
            .flex_none()
            .border_l_1()
            .border_color(p.sheet_line)
            .child(
                col()
                    .flex_none()
                    .px(px(20.))
                    .pt(px(16.))
                    .pb(px(12.))
                    .gap(px(8.))
                    .border_b_1()
                    .border_color(p.sheet_line)
                    .child(div().text_size(px(15.)).line_height(px(22.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).whitespace_normal().child(d.subject.clone()))
                    .when(!d.body.is_empty(), |c| c.child(div().text_size(px(13.)).line_height(px(20.)).text_color(p.fg2).whitespace_normal().child(d.body.chars().take(600).collect::<String>())))
                    .child(
                        row()
                            .gap(px(8.))
                            .text_size(px(12.))
                            .text_color(p.fg3)
                            .child(author)
                            .child(div().text_color(p.fg).font_weight(FontWeight::MEDIUM).child(d.author.clone()))
                            .child(ago(d.time))
                            .child(div().flex_1())
                            .child(div().font_family(crate::fonts::MONO).text_size(px(11.)).child(short))
                            .child(icon_button_sized("copy-hash", IconName::Copy, t("git.copy_hash"), 22., 12., cx).on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(full.clone())))),
                    )
                    .child(self.graph_actions(&d.hash, cx)),
            )
            .child(files)
            .child(crate::agents::diff_list("commit-diff", &self.diff))
            .into_any_element()
    }

    /// Check out, Cherry-pick, Revert (each confirmed).
    fn graph_actions(&self, hash: &str, cx: &mut Context<Self>) -> AnyElement {
        if let Some(key) = self.acting {
            return busy(t(key), cx).into_any_element();
        }
        let short: String = hash.chars().take(7).collect();
        let (h1, h2, h3) = (hash.to_string(), hash.to_string(), hash.to_string());
        let (s1, s2, s3) = (short.clone(), short.clone(), short);
        row()
            .gap(px(6.))
            .child(btn("graph-checkout", t("graph.checkout"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.ask = Some(GitAsk::Checkout(h1.clone(), s1.clone()));
                cx.notify();
            })))
            .child(btn("graph-cherry", t("graph.cherry_pick"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.ask = Some(GitAsk::CherryPick(h2.clone(), s2.clone()));
                cx.notify();
            })))
            .child(btn("graph-revert", t("graph.revert"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.ask = Some(GitAsk::Revert(h3.clone(), s3.clone()));
                cx.notify();
            })))
            .into_any_element()
    }

    /// Merge (allowed methods), auto-merge / merge queue, ready, close /
    /// reopen, copy link — hidden when they do not apply.
    fn pull_actions(&self, d: &PullDetail, cx: &mut Context<Self>) -> AnyElement {
        if let Some(key) = self.acting {
            return busy(t(key), cx).into_any_element();
        }
        let n = d.number;
        let url = d.url.clone();
        let mut r = row().flex_wrap().gap(px(6.));
        let open = d.state == "OPEN";
        if open && let Some((_, Fetch::Ready(m))) = &self.merge {
            if m.can_merge() {
                let first = m.methods[0];
                r = r.child(
                    col()
                        .child(
                            row()
                                .child(btn_icon("gp-merge", IconName::GitMerge, t(first.key()), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("pr.merging", "pr.merged", move |root| gha::merge(root, n, first), cx))))
                                .when(m.methods.len() > 1, |d| {
                                    d.child(icon_button_sized("gp-merge-more", IconName::ChevronDown, t("pr.merge_method"), 26., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                                        this.merge_menu = !this.merge_menu;
                                        cx.notify();
                                    })))
                                }),
                        )
                        .when(self.merge_menu, |d| {
                            let items: Vec<AnyElement> = m
                                .methods
                                .iter()
                                .enumerate()
                                .map(|(i, &method)| menu_item(("gp-method", i), t(method.key()), false, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("pr.merging", "pr.merged", move |root| gha::merge(root, n, method), cx))).into_any_element())
                                .collect();
                            d.child(menu_w(items, 220., cx.listener(|this, _, _, cx| {
                                this.merge_menu = false;
                                cx.notify();
                            }), cx))
                        }),
                );
            }
            if m.can_auto_merge() {
                let method = m.methods.first().copied().unwrap_or(gha::Method::Squash);
                if m.auto_merge || m.in_queue {
                    r = r.child(btn("gp-auto-off", t("pr.disable_auto"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("pr.updating", "pr.auto_disabled", move |root| gha::disable_auto_merge(root, n), cx))));
                } else {
                    let label = if m.merge_queue { t("pr.merge_when_ready") } else { t("pr.enable_auto") };
                    r = r.child(btn("gp-auto-on", label, Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("pr.updating", "pr.auto_enabled", move |root| gha::enable_auto_merge(root, n, method), cx))));
                }
            }
        }
        if open && d.is_draft {
            r = r.child(btn("gp-ready", t("pr.mark_ready"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("pr.updating", "pr.marked_ready", move |root| gha::mark_ready(root, n), cx))));
        }
        if open {
            r = r.child(btn("gp-close", t("pr.close"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.ask = Some(GitAsk::ClosePr(n));
                cx.notify();
            })));
        } else if d.state == "CLOSED" {
            r = r.child(btn("gp-reopen", t("pr.reopen"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("pr.updating", "pr.reopened", move |root| gha::reopen_pr(root, n), cx))));
        }
        r = r.child(icon_button_sized("gp-copy-link", IconName::Link, t("pr.copy_link"), 26., 13., cx).on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(url.clone()))));
        r.into_any_element()
    }

    /// The issue's Activity: comments interleaved with events, oldest first.
    fn activity(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.issue_edit.activity.as_ref()?;
        let p = pal(cx);
        let mut c = col().gap(px(10.)).child(section_label(t("issue.activity"), cx));
        match f {
            Fetch::Loading => c = c.child(busy(t("git.loading"), cx)),
            Fetch::Failed(e) => c = c.child(muted(e.message(), cx)),
            Fetch::Ready(items) if items.is_empty() => c = c.child(muted(t("pr.no_activity"), cx)),
            Fetch::Ready(items) => {
                for it in &items[items.len().saturating_sub(60)..] {
                    if it.event == "commented" {
                        c = c.child(Self::comment(&it.actor, &it.created_at, &it.detail, None, cx));
                    } else {
                        let what = if it.detail.is_empty() { it.event.replace(['_', '-'], " ") } else { format!("{} {}", it.event.replace(['_', '-'], " "), it.detail) };
                        c = c.child(row().gap(px(6.)).text_size(px(12.)).text_color(p.fg3).child(ico(IconName::Dot, 12., p.fg4)).child(div().font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(it.actor.clone())).child(div().min_w_0().truncate().child(what)).child(div().child(when(&it.created_at))));
                    }
                }
            }
        }
        Some(c.into_any_element())
    }

    /// A GitHub list, or what stands in for it: loading, or the one quiet
    /// line for a missing / signed-out `gh`.
    fn remote_list<'a, T>(&self, list: &'a gh::Result<Vec<T>>, icon: IconName, cx: &App) -> Result<&'a [T], AnyElement> {
        if self.remote.loading || !self.remote.loaded {
            return Err(div().p(px(24.)).child(busy(t("git.loading"), cx)).into_any_element());
        }
        match list {
            Ok(v) => Ok(v),
            Err(e) => Err(empty(icon, e.message(), "", cx).into_any_element()),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn list_row(&self, id: (&'static str, usize), selected: bool, lead: AnyElement, title: String, meta: Vec<AnyElement>, trailing: Vec<AnyElement>, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        div()
            .id(id)
            .min_h(px(56.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .px(px(20.))
            .py(px(10.))
            .border_b_1()
            .border_color(p.sheet_line)
            .cursor_pointer()
            .when(selected, |d| d.bg(p.sel))
            .when(!selected, |d| d.hover(|s| s.bg(p.hover)))
            .child(lead)
            .child(col().flex_1().min_w_0().gap(px(2.)).child(div().text_size(px(13.)).text_color(p.fg).truncate().child(title)).child(row().gap(px(6.)).text_size(px(12.)).text_color(p.fg3).children(meta)))
            .children(trailing)
    }

    fn pulls(&self, cx: &mut Context<Self>) -> AnyElement {
        let pulls: &[PullRequest] = match self.remote_list(&self.remote.data.pulls, IconName::GitPullRequest, cx) {
            Ok(v) => v,
            Err(placeholder) => return placeholder,
        };
        let p = pal(cx);
        if pulls.is_empty() {
            return empty(IconName::GitPullRequest, t("git.no_prs"), "", cx).into_any_element();
        }
        let open = self.pull.as_ref().map(|(n, _)| *n);
        div()
            .id("prs")
            .size_full()
            .overflow_y_scrollbar()
            .children(pulls.iter().enumerate().map(|(i, pr)| {
                let (tone, label) = pull_state(&pr.state, pr.is_draft, &pr.review_decision);
                let number = pr.number;
                let mut meta = vec![div().child(format!("#{}", pr.number)).into_any_element(), ref_chip(pr.head_ref_name.clone(), false, cx).into_any_element(), tag(label, tone, cx).into_any_element()];
                if !pr.author.login.is_empty() {
                    meta.push(div().child(pr.author.login.clone()).into_any_element());
                }
                meta.push(div().child(when(&pr.updated_at)).into_any_element());
                self.list_row(("pr", i), open == Some(number), ico(IconName::GitPullRequest, 16., p.st_done).into_any_element(), pr.title.clone(), meta, vec![], cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.open_pull(number, cx)))
            }))
            .into_any_element()
    }

    fn issues(&self, cx: &mut Context<Self>) -> AnyElement {
        let issues: &[Issue] = match self.remote_list(&self.remote.data.issues, IconName::CircleDot, cx) {
            Ok(v) => v,
            Err(placeholder) => return placeholder,
        };
        let p = pal(cx);
        if issues.is_empty() {
            return empty(IconName::CircleDot, t("git.no_issues"), "", cx).into_any_element();
        }
        let open = self.issue.as_ref().map(|(n, _)| *n);
        div()
            .id("issues")
            .size_full()
            .overflow_y_scrollbar()
            .children(issues.iter().enumerate().map(|(i, issue)| {
                let prompt = issue.task_prompt();
                let number = issue.number;
                let url = issue.url.clone();
                let mut meta = vec![div().child(format!("#{}", issue.number)).into_any_element()];
                meta.extend(issue.labels.iter().take(3).map(|l| tag(l.name.clone(), Tone::Neutral, cx).into_any_element()));
                meta.push(div().child(when(&issue.updated_at)).into_any_element());
                let start = btn(("start-issue", i), t("git.start_task"), Btn::Secondary, true, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.start_issue(number, url.clone(), prompt.clone(), cx);
                    }))
                    .into_any_element();
                self.list_row(("issue", i), open == Some(number), ico(IconName::CircleDot, 16., p.st_done).into_any_element(), issue.title.clone(), meta, vec![start], cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.open_issue(number, cx)))
            }))
            .into_any_element()
    }

    fn ci(&self, cx: &mut Context<Self>) -> AnyElement {
        let runs: &[Run] = match self.remote_list(&self.remote.data.runs, IconName::Play, cx) {
            Ok(v) => v,
            Err(placeholder) => return placeholder,
        };
        let p = pal(cx);
        if runs.is_empty() {
            return empty(IconName::Play, t("git.no_runs"), "", cx).into_any_element();
        }
        let open = self.run.as_ref().map(|(n, _)| *n);
        div()
            .id("ci")
            .size_full()
            .overflow_y_scrollbar()
            .children(runs.iter().enumerate().map(|(i, run)| {
                let lead: AnyElement = if !run.finished() {
                    status_dot(Status::Working, cx).into_any_element()
                } else if run.failed() {
                    ico(IconName::X, 16., p.st_err).into_any_element()
                } else {
                    ico(IconName::Check, 16., p.st_done).into_any_element()
                };
                let mut trailing = vec![];
                if run.failed() {
                    let r = run.clone();
                    trailing.push(
                        btn_icon(("fix-ci", i), IconName::Sparkles, t("git.fix_with_agent"), Btn::Secondary, true, cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.fix_ci(r.clone(), cx);
                            }))
                            .into_any_element(),
                    );
                }
                let r = run.clone();
                self.list_row(
                    ("run", i),
                    open == Some(run.database_id),
                    div().w(px(16.)).flex().justify_center().child(lead).into_any_element(),
                    run.display_title.clone(),
                    vec![div().child(run.workflow_name.clone()).into_any_element(), ref_chip(run.head_branch.clone(), false, cx).into_any_element(), div().child(when(&run.created_at)).into_any_element()],
                    trailing,
                    cx,
                )
                .on_click(cx.listener(move |this, _, _, cx| this.open_run(&r, cx)))
            }))
            .into_any_element()
    }

    // ---- detail panels for GitHub items ------------------------------------------

    fn panel_frame(cx: &App) -> Div {
        col().w(px(PANEL_W)).h_full().flex_none().border_l_1().border_color(pal(cx).sheet_line)
    }

    fn side_panel(id: &'static str, header: AnyElement, body: Vec<AnyElement>, cx: &App) -> AnyElement {
        let p = pal(cx);
        Self::panel_frame(cx)
            .child(col().flex_none().px(px(20.)).pt(px(16.)).pb(px(12.)).gap(px(8.)).border_b_1().border_color(p.sheet_line).child(header))
            .child(div().id(id).flex_1().min_h_0().overflow_y_scrollbar().child(col().px(px(20.)).py(px(12.)).gap(px(16.)).children(body)))
            .into_any_element()
    }

    fn fetch_state<T>(f: &Fetch<T>, cx: &App) -> Option<AnyElement> {
        match f {
            Fetch::Loading => Some(Self::panel_frame(cx).p(px(20.)).child(busy(t("git.loading"), cx)).into_any_element()),
            Fetch::Failed(e) => Some(Self::panel_frame(cx).child(empty(IconName::Github, e.message(), "", cx)).into_any_element()),
            Fetch::Ready(_) => None,
        }
    }

    fn title_block(title: &str, url: String, meta: Vec<AnyElement>, cx: &App) -> AnyElement {
        let p = pal(cx);
        col()
            .gap(px(8.))
            .child(
                row()
                    .items_start()
                    .gap(px(8.))
                    .child(div().flex_1().min_w_0().text_size(px(15.)).line_height(px(22.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).whitespace_normal().child(title.to_string()))
                    .child(icon_button_sized("gh-open", IconName::ExternalLink, t("git.open_browser"), 24., 13., cx).on_click(move |_, _, cx| cx.open_url(&url))),
            )
            .child(row().flex_wrap().gap(px(6.)).text_size(px(12.)).text_color(p.fg3).children(meta))
            .into_any_element()
    }

    fn text_block(text: &str, cx: &App) -> Option<AnyElement> {
        let text = text.trim();
        (!text.is_empty()).then(|| {
            let clipped: String = text.chars().take(4000).collect();
            div().text_size(px(13.)).line_height(px(20.)).text_color(pal(cx).fg2).whitespace_normal().child(clipped).into_any_element()
        })
    }

    fn comment(author: &str, ts: &str, body: &str, badge: Option<AnyElement>, cx: &App) -> AnyElement {
        let p = pal(cx);
        col()
            .gap(px(6.))
            .child(
                row()
                    .gap(px(8.))
                    .text_size(px(12.))
                    .child(person(author, 18., cx))
                    .child(div().font_weight(FontWeight::MEDIUM).text_color(p.fg).child(author.to_string()))
                    .children(badge)
                    .child(div().text_color(p.fg3).child(when(ts))),
            )
            .children(Self::text_block(body, cx))
            .into_any_element()
    }

    fn comments(list: &[gh::Comment], cx: &App) -> Option<AnyElement> {
        if list.is_empty() {
            return None;
        }
        let mut c = col().gap(px(10.)).child(section_label(t("git.comments"), cx));
        for m in &list[list.len().saturating_sub(30)..] {
            c = c.child(Self::comment(&m.author.login, &m.created_at, &m.body, None, cx));
        }
        Some(c.into_any_element())
    }

    fn pull_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.pull.as_ref()?;
        if let Some(s) = Self::fetch_state(f, cx) {
            return Some(s);
        }
        let Fetch::Ready(d) = f else { return None };
        let p = pal(cx);
        let (tone, label) = pull_state(&d.state, d.is_draft, &d.review_decision);
        let meta = vec![
            div().child(format!("#{}", d.number)).into_any_element(),
            tag(label, tone, cx).into_any_element(),
            div().child(d.author.login.clone()).into_any_element(),
            ref_chip(d.head_ref_name.clone(), false, cx).into_any_element(),
            ico(IconName::ArrowRight, 12., p.fg4).into_any_element(),
            ref_chip(d.base_ref_name.clone(), false, cx).into_any_element(),
            nums(d.additions, d.deletions, cx).into_any_element(),
        ];
        let header = col().gap(px(10.)).child(Self::title_block(&d.title, d.url.clone(), meta, cx)).child(self.pull_actions(d, cx)).into_any_element();
        let mut body: Vec<AnyElement> = Vec::new();
        body.extend(Self::text_block(&d.body, cx));
        // Checks.
        let (passed, failed, pending) = d.check_counts();
        let mut checks = col().gap(px(2.)).child(
            row()
                .gap(px(6.))
                .pb(px(4.))
                .child(section_label(t("git.checks"), cx))
                .child(div().flex_1())
                .when(passed > 0, |r| r.child(tag(tf("git.passed_n", &[("n", &passed.to_string())]), Tone::Ok, cx)))
                .when(failed > 0, |r| r.child(tag(tf("git.failed_n", &[("n", &failed.to_string())]), Tone::Err, cx)))
                .when(pending > 0, |r| r.child(tag(tf("git.pending_n", &[("n", &pending.to_string())]), Tone::Neutral, cx))),
        );
        if d.status_check_rollup.is_empty() {
            checks = checks.child(muted(t("git.no_checks"), cx));
        }
        for (i, c) in d.status_check_rollup.iter().enumerate() {
            let lead: AnyElement = match c.outcome() {
                CheckState::Passed => ico(IconName::Check, 14., p.st_done).into_any_element(),
                CheckState::Failed => ico(IconName::X, 14., p.st_err).into_any_element(),
                CheckState::Pending => status_dot(Status::Working, cx).into_any_element(),
                CheckState::Skipped => ico(IconName::Minus, 14., p.fg4).into_any_element(),
            };
            let url = c.url().to_string();
            checks = checks.child(
                div()
                    .id(("check", i))
                    .h(px(28.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .px(px(4.))
                    .rounded(px(6.))
                    .text_size(px(13.))
                    .text_color(p.fg)
                    .when(!url.is_empty(), |r| r.cursor_pointer().hover(|s| s.bg(p.hover)).on_click(move |_, _, cx| cx.open_url(&url)))
                    .child(div().w(px(14.)).flex().justify_center().child(lead))
                    .child(div().flex_1().min_w_0().truncate().child(c.label())),
            );
        }
        body.push(checks.into_any_element());
        // Reviews: each reviewer's latest verdict.
        let mut reviews = col().gap(px(10.)).child(section_label(t("git.reviews"), cx));
        let latest = d.latest_reviews();
        if latest.is_empty() {
            reviews = reviews.child(muted(t("git.no_reviews"), cx));
        }
        for r in latest {
            let badge = match r.state.as_str() {
                "APPROVED" => tag(t("git.approved"), Tone::Ok, cx),
                "CHANGES_REQUESTED" => tag(t("git.changes_requested"), Tone::Err, cx),
                "DISMISSED" => tag(t("git.dismissed"), Tone::Neutral, cx),
                _ => tag(t("git.commented"), Tone::Neutral, cx),
            };
            reviews = reviews.child(Self::comment(&r.author.login, &r.submitted_at, &r.body, Some(badge.into_any_element()), cx));
        }
        body.push(reviews.into_any_element());
        body.extend(Self::comments(&d.comments, cx));
        Some(Self::side_panel("pr-detail", header, body, cx))
    }

    fn issue_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.issue.as_ref()?;
        if let Some(s) = Self::fetch_state(f, cx) {
            return Some(s);
        }
        let Fetch::Ready(d) = f else { return None };
        let mut meta = vec![div().child(format!("#{}", d.number)).into_any_element(), div().child(d.author.login.clone()).into_any_element(), div().child(when(&d.created_at)).into_any_element()];
        meta.extend(d.labels.iter().take(4).map(|l| tag(l.name.clone(), Tone::Neutral, cx).into_any_element()));
        let prompt = d.task_prompt();
        let (number, url, url2) = (d.number, d.url.clone(), d.url.clone());
        let open = d.state.eq_ignore_ascii_case("OPEN");
        let detail = d.clone();
        let mut actions = row().flex_wrap().gap(px(6.)).child(btn("issue-start", t("git.start_task"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.start_issue(number, url.clone(), prompt.clone(), cx))));
        if let Some(key) = self.acting {
            actions = actions.child(busy(t(key), cx));
        } else {
            actions = actions.child(btn("issue-edit", t("issue.edit"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.edit_issue(&detail, window, cx))));
            actions = if open {
                actions.child(btn("issue-close", t("issue.close"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.ask = Some(GitAsk::CloseIssue(number));
                    cx.notify();
                })))
            } else {
                actions.child(btn("issue-reopen", t("issue.reopen"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.gh_act("issue.reopening", "issue.reopened", move |root| gha::reopen_issue(root, number), cx))))
            };
        }
        actions = actions.child(icon_button_sized("issue-copy-link", IconName::Link, t("pr.copy_link"), 26., 13., cx).on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(url2.clone()))));
        let header = col().gap(px(12.)).child(Self::title_block(&d.title, d.url.clone(), meta, cx)).child(actions).into_any_element();
        let p = pal(cx);
        let mut body: Vec<AnyElement> = Vec::new();
        if self.issue_edit.editing {
            body.push(
                col()
                    .gap(px(8.))
                    .child(text_field(&self.issue_edit.title, false, cx))
                    .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.issue_edit.body)))
                    .child(
                        row()
                            .gap(px(6.))
                            .child(div().flex_1())
                            .child(btn("issue-edit-cancel", t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                                this.issue_edit.editing = false;
                                cx.notify();
                            })))
                            .child(btn("issue-edit-save", t("issue.save"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.save_issue(number, cx)))),
                    )
                    .into_any_element(),
            );
        } else {
            body.extend(Self::text_block(&d.body, cx));
        }
        match self.activity(cx) {
            Some(a) => body.push(a),
            None => body.extend(Self::comments(&d.comments, cx)),
        }
        body.push(
            col()
                .gap(px(6.))
                .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.issue_edit.comment)))
                .child(row().child(div().flex_1()).child(btn("issue-comment", t("pr.comment"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.comment_issue(number, window, cx)))))
                .into_any_element(),
        );
        Some(Self::side_panel("issue-detail", header, body, cx))
    }

    fn run_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (id, f) = self.run.as_ref()?;
        let run = self.remote.data.runs.as_ref().ok()?.iter().find(|r| r.database_id == *id)?.clone();
        let p = pal(cx);
        let (tone, label) = if !run.finished() {
            (Tone::Neutral, t("git.running"))
        } else if run.failed() {
            (Tone::Err, t("git.failed"))
        } else {
            (Tone::Ok, t("git.passed"))
        };
        let meta = vec![
            tag(label, tone, cx).into_any_element(),
            div().child(run.workflow_name.clone()).into_any_element(),
            ref_chip(run.head_branch.clone(), false, cx).into_any_element(),
            div().child(run.event.clone()).into_any_element(),
            div().child(when(&run.created_at)).into_any_element(),
        ];
        let failed = run.failed();
        let r = run.clone();
        let header = col()
            .gap(px(12.))
            .child(Self::title_block(&run.display_title, run.url.clone(), meta, cx))
            .when(failed, |c| c.child(row().child(btn_icon("run-fix", IconName::Sparkles, t("git.fix_with_agent"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.fix_ci(r.clone(), cx))))))
            .into_any_element();
        let log: AnyElement = match f {
            _ if !failed => muted(t("git.no_failed_log"), cx).into_any_element(),
            Fetch::Loading => busy(t("git.loading"), cx).into_any_element(),
            Fetch::Failed(e) => muted(e.message(), cx).into_any_element(),
            Fetch::Ready(log) if log.trim().is_empty() => muted(t("git.no_failed_log"), cx).into_any_element(),
            Fetch::Ready(log) => {
                let lines: Vec<&str> = log.lines().collect();
                let shown = lines[lines.len().saturating_sub(120)..].join("\n");
                col()
                    .gap(px(8.))
                    .child(section_label(t("git.failed_log"), cx))
                    .child(
                        div()
                            .rounded(px(8.))
                            .bg(p.term_bg)
                            .border_1()
                            .border_color(p.card_line)
                            .px(px(12.))
                            .py(px(10.))
                            .font_family(crate::fonts::MONO)
                            .text_size(px(11.))
                            .line_height(px(17.))
                            .text_color(p.fg2)
                            .child(shown),
                    )
                    .into_any_element()
            }
        };
        Some(Self::side_panel("run-detail", header, vec![log], cx))
    }
}

impl Render for GitPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.is_repo {
            let p = pal(cx);
            return col()
                .size_full()
                .items_center()
                .justify_center()
                .gap(px(12.))
                .child(ico(IconName::GitBranch, 20., p.fg4))
                .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(t("git.not_repo")))
                .into_any_element();
        }
        let v = self.view(cx);
        if v == GitView::Changes {
            // The checkout's changes against its base, as the Source Control.
            let (root, base) = {
                let s = self.state.read(cx);
                (s.ws.as_ref().map(|w| w.root.clone()), s.base.clone())
            };
            if let Some(root) = root {
                self.changes.update(cx, |c, cx| c.show_dir(root.clone(), root, base, cx));
            }
        }
        let body = match v {
            GitView::Changes => self.changes.clone().into_any_element(),
            GitView::History => self.history(cx),
            GitView::Pulls => self.pulls(cx),
            GitView::Issues => self.issues(cx),
            GitView::Ci => self.ci(cx),
        };
        let side = self.side(cx);
        let toolbar = self.toolbar(cx);
        let detail = match v {
            GitView::Changes => None,
            GitView::History => Some(self.detail_panel(cx)),
            GitView::Pulls => self.pull_panel(cx),
            GitView::Issues => self.issue_panel(cx),
            GitView::Ci => self.run_panel(cx),
        };
        // Other forges and issue trackers take over Pulls / Issues / CI; the
        // Issues tab keeps the source bar over GitHub's own list.
        let (body, detail) = if self.sources.read(cx).takes_over(v, cx) {
            (self.sources.clone().into_any_element(), None)
        } else if v == GitView::Issues {
            (col().size_full().child(self.sources.clone()).child(div().flex_1().min_h_0().child(body)).into_any_element(), detail)
        } else {
            (body, detail)
        };
        row()
            .size_full()
            .items_start()
            .when(v != GitView::Changes, |d| d.child(side))
            .child(col().flex_1().min_w_0().h_full().child(toolbar).child(crate::ui::motion::enter(div().flex_1().min_h_0().child(body), SharedString::from(format!("git-tab-{v:?}")), 0., 4., crate::ui::motion::BASE)))
            .children(detail)
            .children(self.ask_view(window, cx))
            .into_any_element()
    }
}
