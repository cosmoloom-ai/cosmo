//! Task sources and forges beside GitHub, laid out as the Tasks page:
//! a source bar over the Issues tab (the repository's own issues — GitHub
//! or GitLab — then GitHub **Projects**, **Linear** and **Jira**; the
//! choice is remembered per repository), each with its list, filters,
//! search, `Load more`, **New issue** and a detail panel that edits the
//! issue (status / transitions, assignee, priority), comments on it, starts
//! a task from it or creates a worktree from it (Linear's own branch name).
//! GitHub Projects show as a kanban board whose drop writes the Status
//! field.
//!
//! When the checkout's remote is GitLab, Bitbucket Cloud, Azure DevOps or
//! Gitea, the Pull requests and CI tabs show that forge instead: merge /
//! pull requests with their checks and discussion (GitLab: Draft → Ready,
//! Close / Reopen), GitLab pipelines with their jobs (bridge jobs too) and
//! a job's trace.
//!
//! The Git place embeds this view ([`Sources::takes_over`]); everything
//! here comes from `cosmo_core::integrations` off the UI thread.
//!
//! Drawn by the UI script `ui/surfaces/sources.js` from the `sources`
//! topic; this entity is its controller. A board card drags with the
//! natives `sources_card` / `sources_drop`.

use super::natives::{self, on};
use crate::jsui::{self, bridge};
use crate::state::{AppState, GitView, Place, UiRequest};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::integrations::forge::{self, CheckState, Forge, Pipeline, Repo, Review, ReviewDetail, ReviewState};
use cosmo_core::integrations::gh_projects::{self, Board, CardKind, Project};
use cosmo_core::integrations::{self as integ, Integrations, Keychain, Provider, Ureq, jira, linear};
use cosmo_core::model::ago;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const PAGE: usize = 50;

/// Something fetched on demand.
enum Fetch<T> {
    Idle,
    Loading,
    Ready(T),
    Failed(String),
}

impl<T> Fetch<T> {
    fn ready(&self) -> Option<&T> {
        match self {
            Fetch::Ready(v) => Some(v),
            _ => None,
        }
    }

    fn from(r: Option<Result<T, String>>) -> Self {
        match r {
            Some(Ok(v)) => Fetch::Ready(v),
            Some(Err(e)) => Fetch::Failed(e),
            None => Fetch::Failed("interrupted".into()),
        }
    }
}

/// Where the Issues tab reads from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// The repository's own issues (GitHub, or GitLab).
    Repo,
    Projects,
    Linear,
    Jira,
}

impl Source {
    fn id(self) -> &'static str {
        match self {
            Source::Repo => "repo",
            Source::Projects => "projects",
            Source::Linear => "linear",
            Source::Jira => "jira",
        }
    }

    fn parse(s: &str) -> Source {
        [Source::Projects, Source::Linear, Source::Jira].into_iter().find(|x| x.id() == s).unwrap_or(Source::Repo)
    }
}

/// A card being dragged on the Projects board.
#[derive(Clone)]
struct CardDrag {
    item: String,
    title: SharedString,
}

struct DragGhost(SharedString);

impl Render for DragGhost {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        div().max_w(px(260.)).px(px(10.)).py(px(6.)).rounded(px(6.)).bg(p.raised).shadow(p.pop_shadow()).text_size(px(12.)).text_color(p.fg).truncate().child(self.0.clone())
    }
}

/// The New issue form (Linear: team; Jira: project + type). Kept while
/// dismissed in this session, as a draft.
struct NewIssue {
    open: bool,
    /// The draft (the script's fields; `n` starts them again after a create).
    title: String,
    body: String,
    n: u64,
    /// Linear team id / Jira project key.
    target: Option<String>,
    jira_projects: Vec<jira::Project>,
    jira_types: Vec<String>,
}

/// A Jira issue with its transitions and the site's priorities.
type JiraDetail = (jira::IssueDetail, Vec<jira::Transition>, Vec<String>);

pub struct Sources {
    state: Entity<AppState>,
    root: Option<PathBuf>,
    seen_gen: u64,
    all: Integrations,
    forge: Option<Repo>,
    forge_read: bool,
    source: Source,
    acting: bool,
    /// The search field's text (the script's field).
    search: String,
    /// The comment field's round (a sent comment clears it).
    comment_n: u64,
    new_issue: NewIssue,
    // Linear
    lin_filter: linear::Filter,
    lin_team: Option<String>,
    lin_teams: Vec<linear::Team>,
    lin_list: Fetch<Vec<linear::Issue>>,
    lin_next: Option<String>,
    lin_open: Option<(String, Fetch<linear::IssueDetail>)>,
    // Jira
    jira_site: usize,
    jira_filter: jira::Filter,
    jira_list: Fetch<Vec<jira::Issue>>,
    jira_note: Option<String>,
    jira_open: Option<(String, Fetch<JiraDetail>)>,
    // GitHub Projects
    projects: Fetch<Vec<Project>>,
    project: Option<String>,
    board: Fetch<Board>,
    board_repo: Option<String>,
    // Other forges
    reviews: Fetch<Vec<Review>>,
    review: Option<(u64, Fetch<ReviewDetail>)>,
    fissues: Fetch<Vec<forge::Issue>>,
    fissue: Option<(u64, Fetch<forge::IssueDetail>)>,
    mine: bool,
    pipelines: Fetch<Vec<Pipeline>>,
    pipeline: Option<(u64, Fetch<Vec<forge::Check>>)>,
    trace: Option<(u64, Fetch<String>)>,
    _subs: Vec<Subscription>,
}

fn when(ts: &str) -> String {
    cosmo_core::gh::parse_time(ts).map(ago).unwrap_or_default()
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// `{{artifact_url}}` / `{{issue}}` issue command of the repository, else the brief.
fn task_prompt(root: Option<&PathBuf>, url: &str, number: u64, brief: String) -> String {
    match root.and_then(|r| cosmo_core::work_items::issue_command(r)) {
        Some(t) => cosmo_core::work_items::render_issue_command(&t, url, number),
        None => brief,
    }
}

impl Sources {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let _ = window;
        let weak = cx.weak_entity();
        bridge::topic(cx, "sources", move |cx| weak.upgrade().map(|v| v.read(cx).snapshot(cx)));
        let me = cx.weak_entity();
        cx.defer(move |cx| {
            if let Some(this) = me.upgrade() {
                bridge::watch(cx, "sources", &this);
            }
        });
        register_drag(&cx.weak_entity(), cx);
        let new_issue = NewIssue { open: false, title: String::new(), body: String::new(), n: 0, target: None, jira_projects: vec![], jira_types: vec![] };
        let subs = vec![cx.observe(&state, |this, _, cx| {
            if this.sync(cx) {
                cx.notify();
            }
        })];
        let mut this = Self {
            state,
            root: None,
            seen_gen: u64::MAX,
            all: Integrations::default(),
            forge: None,
            forge_read: false,
            source: Source::Repo,
            acting: false,
            search: String::new(),
            comment_n: 0,
            new_issue,
            lin_filter: linear::Filter::Assigned,
            lin_team: None,
            lin_teams: vec![],
            lin_list: Fetch::Idle,
            lin_next: None,
            lin_open: None,
            jira_site: 0,
            jira_filter: jira::Filter::Assigned,
            jira_list: Fetch::Idle,
            jira_note: None,
            jira_open: None,
            projects: Fetch::Idle,
            project: None,
            board: Fetch::Idle,
            board_repo: None,
            reviews: Fetch::Idle,
            review: None,
            fissues: Fetch::Idle,
            fissue: None,
            mine: false,
            pipelines: Fetch::Idle,
            pipeline: None,
            trace: None,
            _subs: subs,
        };
        this.sync(cx);
        this
    }

    fn view(&self, cx: &App) -> GitView {
        match self.state.read(cx).place {
            Place::Git(v) => v,
            _ => GitView::Changes,
        }
    }

    /// Follow the workspace and the saved connections; `true` when it moved.
    fn sync(&mut self, cx: &mut Context<Self>) -> bool {
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let seen_gen = integ::generation();
        if root == self.root && seen_gen == self.seen_gen {
            return false;
        }
        let moved_root = root != self.root;
        self.root = root.clone();
        self.seen_gen = seen_gen;
        self.all = Integrations::load();
        if moved_root {
            self.source = root.as_ref().and_then(|r| self.all.source(r)).map(|s| Source::parse(&s)).unwrap_or(Source::Repo);
            self.forge = None;
            self.forge_read = false;
            self.reset_lists();
            if let Some(r) = root {
                let job = blocking(cx, move || forge::detect(&r));
                cx.spawn(async move |this, cx| {
                    let repo = job.await.flatten();
                    let _ = this.update(cx, |this, cx| {
                        this.forge = repo;
                        this.forge_read = true;
                        cx.notify();
                    });
                })
                .detach();
            }
        } else {
            // A connection came or went: read again.
            self.reset_lists();
        }
        true
    }

    fn reset_lists(&mut self) {
        self.lin_list = Fetch::Idle;
        self.lin_open = None;
        self.jira_list = Fetch::Idle;
        self.jira_open = None;
        self.projects = Fetch::Idle;
        self.board = Fetch::Idle;
        self.reviews = Fetch::Idle;
        self.review = None;
        self.fissues = Fetch::Idle;
        self.fissue = None;
        self.pipelines = Fetch::Idle;
        self.pipeline = None;
        self.trace = None;
    }

    fn other_forge(&self) -> Option<&Repo> {
        self.forge.as_ref().filter(|r| r.forge != Forge::GitHub)
    }

    /// Does this view replace the Git place's own (GitHub) content?
    pub fn takes_over(&self, v: GitView, _cx: &App) -> bool {
        match v {
            GitView::Pulls | GitView::Ci => self.other_forge().is_some(),
            GitView::Issues => self.source != Source::Repo || self.other_forge().is_some(),
            _ => false,
        }
    }

    fn set_source(&mut self, s: Source, cx: &mut Context<Self>) {
        self.source = s;
        if let Some(r) = &self.root {
            let mut all = Integrations::load();
            all.set_source(r, s.id());
            let _ = all.save();
            self.seen_gen = integ::generation();
        }
        cx.notify();
    }

    fn ensure_loaded(&mut self, v: GitView, cx: &mut Context<Self>) {
        match v {
            GitView::Issues => match self.source {
                Source::Linear if matches!(self.lin_list, Fetch::Idle) => self.load_linear(false, cx),
                Source::Jira if matches!(self.jira_list, Fetch::Idle) => self.load_jira(cx),
                Source::Projects if matches!(self.projects, Fetch::Idle) => self.load_projects(cx),
                Source::Repo if self.other_forge().is_some_and(|r| r.forge == Forge::GitLab) && matches!(self.fissues, Fetch::Idle) => self.load_forge_issues(cx),
                _ => {}
            },
            GitView::Pulls if self.other_forge().is_some() && matches!(self.reviews, Fetch::Idle) => self.load_reviews(cx),
            GitView::Ci if self.other_forge().is_some_and(|r| r.forge == Forge::GitLab) && matches!(self.pipelines, Fetch::Idle) => self.load_pipelines(cx),
            _ => {}
        }
    }

    fn reload_source(&mut self, cx: &mut Context<Self>) {
        match self.view(cx) {
            GitView::Issues => match self.source {
                Source::Linear => self.load_linear(false, cx),
                Source::Jira => self.load_jira(cx),
                Source::Projects => {
                    self.load_projects(cx);
                    if let Some(id) = self.project.clone() {
                        self.load_board(id, cx);
                    }
                }
                Source::Repo => self.load_forge_issues(cx),
            },
            GitView::Pulls => self.load_reviews(cx),
            GitView::Ci => self.load_pipelines(cx),
            _ => {}
        }
    }

    // ---- Linear ----------------------------------------------------------------

    fn load_linear(&mut self, more: bool, cx: &mut Context<Self>) {
        let (filter, team, after) = (self.lin_filter, self.lin_team.clone(), if more { self.lin_next.clone() } else { None });
        let query = self.search.trim().to_string();
        if !more {
            self.lin_list = Fetch::Loading;
        }
        let need_teams = self.lin_teams.is_empty();
        cx.notify();
        let job = blocking(cx, move || {
            let cred = integ::credential(&Keychain, Provider::Linear).map_err(err)?;
            let c = linear::Client::new(&Ureq, &cred.secret);
            let teams = if need_teams { c.teams().unwrap_or_default() } else { vec![] };
            let page = if query.is_empty() {
                c.issues(filter, team.as_deref(), PAGE, after.as_deref()).map_err(err)?
            } else {
                linear::Page { issues: c.search(&query, PAGE).map_err(err)?, next: None }
            };
            Ok::<_, String>((page, teams))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                match res {
                    Some(Ok((page, teams))) => {
                        if !teams.is_empty() {
                            this.lin_teams = teams;
                        }
                        this.lin_next = page.next;
                        match (&mut this.lin_list, more) {
                            (Fetch::Ready(list), true) => list.extend(page.issues),
                            _ => this.lin_list = Fetch::Ready(page.issues),
                        }
                    }
                    other => this.lin_list = Fetch::from(other.map(|r| r.map(|_| vec![]))),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn open_linear(&mut self, id: String, cx: &mut Context<Self>) {
        self.lin_open = Some((id.clone(), Fetch::Loading));
        cx.notify();
        let key = id.clone();
        let job = blocking(cx, move || {
            let cred = integ::credential(&Keychain, Provider::Linear).map_err(err)?;
            linear::Client::new(&Ureq, &cred.secret).issue(&key).map_err(err)
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.lin_open.as_ref().is_some_and(|(i, _)| *i == id) {
                    this.lin_open = Some((id, Fetch::from(res)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// A Linear write, then the issue and the list again.
    fn linear_act(&mut self, work: impl FnOnce(&linear::Client) -> integ::Result<()> + Send + 'static, cx: &mut Context<Self>) {
        let Some(id) = self.lin_open.as_ref().map(|(i, _)| i.clone()) else { return };
        if self.acting {
            return;
        }
        self.acting = true;
        cx.notify();
        let job = blocking(cx, move || {
            let cred = integ::credential(&Keychain, Provider::Linear)?;
            work(&linear::Client::new(&Ureq, &cred.secret))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(integ::Error::Network("interrupted".into())));
            let _ = this.update(cx, |this, cx| {
                this.acting = false;
                this.toast(res.as_ref().err().map(|e| e.message()), "int.saved", cx);
                this.open_linear(id, cx);
                this.load_linear(false, cx);
            });
        })
        .detach();
    }

    fn toast(&mut self, error: Option<String>, ok_key: &str, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            match error {
                Some(e) => s.toast(e, true),
                None => s.toast(t(ok_key), false),
            }
            cx.notify();
        });
    }

    // ---- Jira ------------------------------------------------------------------

    fn jira_cred(site: usize) -> Result<integ::Credential, String> {
        let creds = integ::credentials(&Keychain, Provider::Jira);
        creds.get(site).or(creds.first()).cloned().ok_or_else(|| integ::Error::NotConnected.message())
    }

    fn load_jira(&mut self, cx: &mut Context<Self>) {
        let (site, filter) = (self.jira_site, self.jira_filter);
        let query = self.search.trim().to_string();
        self.jira_list = Fetch::Loading;
        self.jira_note = None;
        cx.notify();
        let job = blocking(cx, move || {
            let cred = Self::jira_cred(site)?;
            let c = jira::Client::new(&Ureq, &cred.conn, &cred.secret);
            if query.is_empty() { c.list(filter, PAGE).map(|v| (v, None)).map_err(err) } else { jira::search_input(&c, &query, PAGE).map_err(err) }
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                match res {
                    Some(Ok((list, note))) => {
                        this.jira_list = Fetch::Ready(list);
                        this.jira_note = note;
                    }
                    other => this.jira_list = Fetch::from(other.map(|r| r.map(|_| vec![]))),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn open_jira(&mut self, key: String, cx: &mut Context<Self>) {
        self.jira_open = Some((key.clone(), Fetch::Loading));
        cx.notify();
        let site = self.jira_site;
        let k = key.clone();
        let job = blocking(cx, move || {
            let cred = Self::jira_cred(site)?;
            let c = jira::Client::new(&Ureq, &cred.conn, &cred.secret);
            let d = c.issue(&k).map_err(err)?;
            Ok((d, c.transitions(&k).unwrap_or_default(), c.priorities().unwrap_or_default()))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.jira_open.as_ref().is_some_and(|(i, _)| *i == key) {
                    this.jira_open = Some((key, Fetch::from(res)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn jira_act(&mut self, work: impl FnOnce(&jira::Client, &str) -> integ::Result<()> + Send + 'static, cx: &mut Context<Self>) {
        let Some(key) = self.jira_open.as_ref().map(|(k, _)| k.clone()) else { return };
        if self.acting {
            return;
        }
        self.acting = true;
        cx.notify();
        let site = self.jira_site;
        let k = key.clone();
        let job = blocking(cx, move || {
            let cred = Self::jira_cred(site).map_err(integ::Error::Api)?;
            work(&jira::Client::new(&Ureq, &cred.conn, &cred.secret), &k)
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(integ::Error::Network("interrupted".into())));
            let _ = this.update(cx, |this, cx| {
                this.acting = false;
                this.toast(res.as_ref().err().map(|e| e.message()), "int.saved", cx);
                this.open_jira(key, cx);
                this.load_jira(cx);
            });
        })
        .detach();
    }

    // ---- GitHub Projects ----------------------------------------------------------

    fn load_projects(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        self.projects = Fetch::Loading;
        cx.notify();
        let job = blocking(cx, move || {
            let (owner, name) = gh_projects::repo_of(&root).ok_or_else(|| t("int.projects_no_github"))?;
            gh_projects::projects(&root, &owner, &name).map_err(|e| e.message())
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.projects = Fetch::from(res);
                if this.project.is_none()
                    && let Some(first) = this.projects.ready().and_then(|l| l.first()).map(|p| p.id.clone())
                {
                    this.load_board(first, cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn load_board(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        self.project = Some(id.clone());
        self.board = Fetch::Loading;
        self.board_repo = None;
        cx.notify();
        let job = blocking(cx, move || gh_projects::board(&root, &id).map_err(|e| e.message()));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.board = Fetch::from(res);
                cx.notify();
            });
        })
        .detach();
    }

    /// The drop: move the card now, write the Status field, undo on failure.
    fn move_card(&mut self, item: String, to: Option<String>, cx: &mut Context<Self>) {
        let (Some(root), Fetch::Ready(board)) = (self.root.clone(), &mut self.board) else { return };
        let Some(field) = board.field.as_ref().map(|f| f.id.clone()) else { return };
        let before = board.cards.iter().find(|c| c.id == item).and_then(|c| c.status.clone());
        if before == to {
            return;
        }
        board.set_status(&item, to.clone());
        let project = board.project.id.clone();
        cx.notify();
        let it = item.clone();
        let job = blocking(cx, move || gh_projects::move_card(&root, &project, &it, &field, to.as_deref()).map_err(|e| e.message()));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err("interrupted".into()));
            let _ = this.update(cx, |this, cx| {
                if let Err(e) = res {
                    if let Fetch::Ready(b) = &mut this.board {
                        b.set_status(&item, before);
                    }
                    this.toast(Some(e), "", cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    // ---- other forges ----------------------------------------------------------------

    fn forge_job<T: Send + 'static>(&self, cx: &App, work: impl FnOnce(&forge::Client) -> integ::Result<T> + Send + 'static) -> Option<Task<Option<Result<T, String>>>> {
        let repo = self.other_forge()?.clone();
        let root = self.root.clone()?;
        Some(blocking(cx, move || {
            let c = forge::client_for(&Ureq, &Keychain, &repo, &root).map_err(err)?;
            work(&c).map_err(err)
        }))
    }

    fn load_reviews(&mut self, cx: &mut Context<Self>) {
        let Some(job) = self.forge_job(cx, |c| c.reviews()) else { return };
        self.reviews = Fetch::Loading;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.reviews = Fetch::from(res);
                cx.notify();
            });
        })
        .detach();
    }

    fn open_review(&mut self, n: u64, cx: &mut Context<Self>) {
        let Some(job) = self.forge_job(cx, move |c| c.review(n)) else { return };
        self.review = Some((n, Fetch::Loading));
        self.trace = None;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.review.as_ref().is_some_and(|(x, _)| *x == n) {
                    this.review = Some((n, Fetch::from(res)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn load_forge_issues(&mut self, cx: &mut Context<Self>) {
        let mine = self.mine;
        let Some(job) = self.forge_job(cx, move |c| c.issues(mine)) else { return };
        self.fissues = Fetch::Loading;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.fissues = Fetch::from(res);
                cx.notify();
            });
        })
        .detach();
    }

    fn open_forge_issue(&mut self, n: u64, cx: &mut Context<Self>) {
        let Some(job) = self.forge_job(cx, move |c| c.issue(n)) else { return };
        self.fissue = Some((n, Fetch::Loading));
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.fissue.as_ref().is_some_and(|(x, _)| *x == n) {
                    this.fissue = Some((n, Fetch::from(res)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn load_pipelines(&mut self, cx: &mut Context<Self>) {
        let Some(job) = self.forge_job(cx, |c| c.pipelines()) else { return };
        self.pipelines = Fetch::Loading;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.pipelines = Fetch::from(res);
                cx.notify();
            });
        })
        .detach();
    }

    fn open_pipeline(&mut self, id: u64, cx: &mut Context<Self>) {
        let Some(job) = self.forge_job(cx, move |c| c.jobs(id)) else { return };
        self.pipeline = Some((id, Fetch::Loading));
        self.trace = None;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.pipeline.as_ref().is_some_and(|(x, _)| *x == id) {
                    this.pipeline = Some((id, Fetch::from(res)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn open_trace(&mut self, job_id: u64, cx: &mut Context<Self>) {
        if self.trace.as_ref().is_some_and(|(j, _)| *j == job_id) {
            self.trace = None;
            return cx.notify();
        }
        let Some(job) = self.forge_job(cx, move |c| c.job_trace(job_id)) else { return };
        self.trace = Some((job_id, Fetch::Loading));
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.trace.as_ref().is_some_and(|(x, _)| *x == job_id) {
                    this.trace = Some((job_id, Fetch::from(res)));
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// A forge write, then the open review / issue again.
    fn forge_act(&mut self, work: impl FnOnce(&forge::Client) -> integ::Result<()> + Send + 'static, cx: &mut Context<Self>) {
        if self.acting {
            return;
        }
        let Some(job) = self.forge_job(cx, work) else { return };
        self.acting = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err("interrupted".into()));
            let _ = this.update(cx, |this, cx| {
                this.acting = false;
                this.toast(res.err(), "int.saved", cx);
                if let Some((n, _)) = this.review {
                    this.open_review(n, cx);
                    this.load_reviews(cx);
                }
                if let Some((n, _)) = this.fissue {
                    this.open_forge_issue(n, cx);
                }
            });
        })
        .detach();
    }

    // ---- shared actions ----------------------------------------------------------------

    fn start_task(&mut self, prompt: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(prompt));
            cx.notify();
        });
    }

    /// Create-from-issue: the New worktree dialog with the issue's
    /// name; the tracker's branch and the issue link apply on create.
    fn create_worktree(&mut self, name: String, branch: String, url: String, cx: &mut Context<Self>) {
        cosmo_core::worktree_create::prefer_issue_branch(&name, &branch, &url);
        crate::overlays::worktree::set_next_name(Some(name));
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::NewWorktree);
            cx.notify();
        });
    }

    fn open_settings(&mut self, cx: &mut Context<Self>) {
        crate::overlays::integrations::open_next();
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::Settings);
            cx.notify();
        });
    }

    fn open_new_issue(&mut self, cx: &mut Context<Self>) {
        self.new_issue.open = true;
        match self.source {
            Source::Linear => {
                if self.new_issue.target.is_none() {
                    self.new_issue.target = self.lin_team.clone().or_else(|| self.lin_teams.first().map(|t| t.id.clone()));
                }
            }
            Source::Jira => {
                let site = self.jira_site;
                let job = blocking(cx, move || {
                    let cred = Self::jira_cred(site)?;
                    jira::Client::new(&Ureq, &cred.conn, &cred.secret).projects().map_err(err)
                });
                cx.spawn(async move |this, cx| {
                    if let Some(Ok(projects)) = job.await {
                        let _ = this.update(cx, |this, cx| {
                            if this.new_issue.target.is_none() {
                                this.new_issue.target = projects.first().map(|p| p.key.clone());
                            }
                            this.new_issue.jira_projects = projects;
                            this.load_issue_types(cx);
                            cx.notify();
                        });
                    }
                })
                .detach();
            }
            _ => {}
        }
        cx.notify();
    }

    fn load_issue_types(&mut self, cx: &mut Context<Self>) {
        let (Some(project), site) = (self.new_issue.target.clone(), self.jira_site) else { return };
        let job = blocking(cx, move || Self::jira_cred(site).map(|cred| jira::Client::new(&Ureq, &cred.conn, &cred.secret).issue_types(&project)));
        cx.spawn(async move |this, cx| {
            if let Some(Ok(types)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.new_issue.jira_types = types;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn create_issue(&mut self, cx: &mut Context<Self>) {
        let title = self.new_issue.title.trim().to_string();
        let body = self.new_issue.body.clone();
        let Some(target) = self.new_issue.target.clone() else { return };
        if title.is_empty() || self.acting {
            return;
        }
        let source = self.source;
        let site = self.jira_site;
        let kind = self.new_issue.jira_types.first().cloned().unwrap_or_else(|| "Task".into());
        self.acting = true;
        cx.notify();
        let job = blocking(cx, move || -> Result<String, String> {
            match source {
                Source::Linear => {
                    let cred = integ::credential(&Keychain, Provider::Linear).map_err(err)?;
                    let i = linear::Client::new(&Ureq, &cred.secret).create(&linear::NewIssue { team: target, title, description: body, ..Default::default() }).map_err(err)?;
                    Ok(i.identifier)
                }
                _ => {
                    let cred = Self::jira_cred(site)?;
                    jira::Client::new(&Ureq, &cred.conn, &cred.secret).create(&target, &kind, &title, &body).map_err(err)
                }
            }
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err("interrupted".into()));
            let _ = this.update(cx, |this, cx| {
                this.acting = false;
                match res {
                    Ok(key) => {
                        // Drafts clear after a successful create.
                        this.new_issue.title.clear();
                        this.new_issue.body.clear();
                        this.new_issue.n += 1;
                        this.new_issue.open = false;
                        this.state.update(cx, |s, cx| {
                            s.toast(tf("int.created", &[("key", &key)]), false);
                            cx.notify();
                        });
                        this.reload_source(cx);
                    }
                    Err(e) => this.toast(Some(e), "", cx),
                }
                cx.notify();
            });
        })
        .detach();
    }

    // ---- the `sources` topic -------------------------------------------------------

    fn dd(&self, key: &'static str, label: String, width: f32, items: Vec<Item>) -> Dd {
        let _ = self;
        Dd { key, label, width, items }
    }

    fn bar_snap(&self, v: GitView, cx: &App) -> BarSnap {
        let mut b = BarSnap { segs: None, forge: None, dropdowns: vec![], gl: None, searchable: false };
        if v == GitView::Issues {
            let github = self.forge.as_ref().is_none_or(|r| r.forge == Forge::GitHub);
            let repo_label = self.forge.as_ref().map(|r| r.forge.label()).unwrap_or("GitHub");
            let seg = |id: &'static str, icon: &'static str, label: String, s: Source| SegSnap { id, icon, label, on: self.source == s, source: s.id() };
            let mut segs = vec![seg("src-repo", if github { "github" } else { "git-merge" }, repo_label.to_string(), Source::Repo)];
            if github {
                segs.push(seg("src-projects", "kanban", t("int.projects"), Source::Projects));
            }
            segs.push(seg("src-linear", "list-todo", "Linear".into(), Source::Linear));
            segs.push(seg("src-jira", "layers", "Jira".into(), Source::Jira));
            b.segs = Some(segs);
        } else if let Some(r) = self.other_forge() {
            b.forge = Some(format!("{} \u{b7} {}", r.forge.label(), r.path));
        }
        if !self.takes_over(v, cx) {
            return b;
        }
        let item = |id: String, label: String, on: bool, op: &'static str, arg: String| Item { id, label, on, op, arg };
        match (v, self.source) {
            (GitView::Issues, Source::Linear) if self.all.get(Provider::Linear).is_some() => {
                let label = |f: linear::Filter| t(&format!("int.linear_{}", f.id()));
                let filters = linear::Filter::ALL.into_iter().map(|f| item(format!("lf-{}", f.id()), label(f), self.lin_filter == f, "lin_filter", f.id().to_string())).collect();
                let mut teams = vec![item("lt-all".into(), t("int.all_teams"), self.lin_team.is_none(), "lin_team", String::new())];
                teams.extend(self.lin_teams.iter().map(|tm| item(format!("lt-{}", tm.id), format!("{} \u{b7} {}", tm.key, tm.name), self.lin_team.as_deref() == Some(tm.id.as_str()), "lin_team", tm.id.clone())));
                let team_label = self.lin_team.as_ref().and_then(|id| self.lin_teams.iter().find(|t| &t.id == id)).map(|t| t.key.clone()).unwrap_or_else(|| t("int.all_teams"));
                b.dropdowns.push(self.dd("LinearFilter", label(self.lin_filter), 200., filters));
                b.dropdowns.push(self.dd("LinearTeam", team_label, 240., teams));
            }
            (GitView::Issues, Source::Jira) if self.all.get(Provider::Jira).is_some() => {
                let label = |f: jira::Filter| t(&format!("int.jira_{}", f.id()));
                let filters = jira::Filter::ALL.into_iter().map(|f| item(format!("jf-{}", f.id()), label(f), self.jira_filter == f, "jira_filter", f.id().to_string())).collect();
                b.dropdowns.push(self.dd("JiraFilter", label(self.jira_filter), 200., filters));
                let sites: Vec<String> = self.all.all(Provider::Jira).iter().map(|c| integ::host_of(&c.url)).collect();
                if sites.len() > 1 {
                    let items = sites.iter().enumerate().map(|(i, s)| item(format!("js-{i}"), s.clone(), self.jira_site == i, "jira_site", i.to_string())).collect();
                    b.dropdowns.push(self.dd("JiraSite", sites.get(self.jira_site).cloned().unwrap_or_default(), 260., items));
                }
            }
            (GitView::Issues, Source::Projects) => {
                if let Some(list) = self.projects.ready() {
                    let items = list
                        .iter()
                        .map(|pr| {
                            let label = if pr.closed { format!("{} ({})", pr.title, t("git.closed")) } else { pr.title.clone() };
                            item(format!("pj-{}", pr.id), format!("{label} \u{b7} {}", pr.owner), self.project.as_deref() == Some(pr.id.as_str()), "project", pr.id.clone())
                        })
                        .collect();
                    let current = self.project.as_ref().and_then(|id| list.iter().find(|p| &p.id == id)).map(|p| p.title.clone()).unwrap_or_else(|| t("int.pick_project"));
                    b.dropdowns.push(self.dd("Project", current, 300., items));
                    if let Some(board) = self.board.ready() {
                        let repos = board.repos();
                        if repos.len() > 1 {
                            let mut items = vec![item("pr-all".into(), t("int.all_repos"), self.board_repo.is_none(), "project_repo", String::new())];
                            items.extend(repos.iter().map(|rp| item(format!("pr-{rp}"), rp.clone(), self.board_repo.as_deref() == Some(rp.as_str()), "project_repo", rp.clone())));
                            b.dropdowns.push(self.dd("ProjectRepo", self.board_repo.clone().unwrap_or_else(|| t("int.all_repos")), 260., items));
                        }
                    }
                }
            }
            (GitView::Issues, Source::Repo) if self.other_forge().is_some_and(|r| r.forge == Forge::GitLab) => b.gl = Some(GlSnap { mine: self.mine }),
            _ => {}
        }
        b.searchable = v == GitView::Issues && matches!(self.source, Source::Linear | Source::Jira);
        b
    }

    fn placeholder<T>(f: &Fetch<T>, icon: &'static str) -> Option<Body> {
        match f {
            Fetch::Idle | Fetch::Loading => Some(Body::Loading),
            Fetch::Failed(e) => Some(Body::Failed { icon, message: e.clone() }),
            Fetch::Ready(_) => None,
        }
    }

    fn body_snap(&self, v: GitView) -> Body {
        let text = |s: String| Meta { kind: "text", text: s, tone: "" };
        let mono = |s: String| Meta { kind: "mono", text: s, tone: "" };
        let tagm = |s: String, tone: Tone| Meta { kind: "tag", text: s, tone: tone_key(tone) };
        let refm = |s: String| Meta { kind: "ref", text: s, tone: "" };
        let empty_list = |icon: &'static str, key: &str| Body::Empty { icon, title: t(key), hint: String::new() };
        match (v, self.source) {
            (GitView::Issues, Source::Linear) if self.all.get(Provider::Linear).is_none() => Body::Connect { icon: "list-todo", title: tf("int.connect_title", &[("provider", Provider::Linear.label())]), button: tf("int.connect_provider", &[("provider", Provider::Linear.label())]) },
            (GitView::Issues, Source::Jira) if self.all.get(Provider::Jira).is_none() => Body::Connect { icon: "layers", title: tf("int.connect_title", &[("provider", Provider::Jira.label())]), button: tf("int.connect_provider", &[("provider", Provider::Jira.label())]) },
            (GitView::Issues, Source::Linear) => {
                if let Some(ph) = Self::placeholder(&self.lin_list, "list-todo") {
                    return ph;
                }
                let list = self.lin_list.ready().map(Vec::as_slice).unwrap_or_default();
                if list.is_empty() {
                    return empty_list("list-todo", "int.no_issues");
                }
                let open = self.lin_open.as_ref().map(|(i, _)| i.clone());
                let rows = list
                    .iter()
                    .enumerate()
                    .map(|(i, is)| {
                        let mut meta = vec![mono(is.identifier.clone())];
                        if !is.state_name().is_empty() {
                            meta.push(tagm(is.state_name().to_string(), if is.state.as_ref().is_some_and(|s| s.kind == "started") { Tone::Accent } else { Tone::Neutral }));
                        }
                        if is.priority > 0 {
                            meta.push(tagm(linear::priority_label(is.priority).to_string(), priority_tone(is.priority)));
                        }
                        meta.extend(is.labels.iter().take(2).map(|l| tagm(l.name.clone(), Tone::Neutral)));
                        if !is.assignee_name().is_empty() {
                            meta.push(text(is.assignee_name().to_string()));
                        }
                        meta.push(text(when(&is.updated_at)));
                        Row { id: format!("lin-{i}"), sel: open.as_deref() == Some(is.id.as_str()), icon: "circle-dot", color: "fg3", title: is.title.clone(), meta, op: "open_lin", arg: is.id.clone() }
                    })
                    .collect();
                Body::List { id: "lin-list", note: None, rows, more: self.lin_next.is_some() }
            }
            (GitView::Issues, Source::Jira) => {
                if let Some(ph) = Self::placeholder(&self.jira_list, "layers") {
                    return ph;
                }
                let list = self.jira_list.ready().map(Vec::as_slice).unwrap_or_default();
                let note = self.jira_note.as_ref().map(|n| tf("int.jql_rejected", &[("reason", n)]));
                if list.is_empty() && note.is_none() {
                    return empty_list("layers", "int.no_issues");
                }
                let open = self.jira_open.as_ref().map(|(k, _)| k.clone());
                let rows = list
                    .iter()
                    .enumerate()
                    .map(|(i, is)| {
                        let tone = match is.category.as_str() {
                            "done" => Tone::Ok,
                            "indeterminate" => Tone::Accent,
                            _ => Tone::Neutral,
                        };
                        let mut meta = vec![mono(is.key.clone()), tagm(is.status.clone(), tone)];
                        if !is.priority.is_empty() {
                            meta.push(text(is.priority.clone()));
                        }
                        if !is.assignee.is_empty() {
                            meta.push(text(is.assignee.clone()));
                        }
                        meta.push(text(when(&is.updated)));
                        Row { id: format!("jira-{i}"), sel: open.as_deref() == Some(is.key.as_str()), icon: "circle-dot", color: "fg3", title: is.summary.clone(), meta, op: "open_jira", arg: is.key.clone() }
                    })
                    .collect();
                Body::List { id: "jira-list", note, rows, more: false }
            }
            (GitView::Issues, Source::Projects) => {
                if let Some(ph) = Self::placeholder(&self.projects, "kanban") {
                    return ph;
                }
                if self.projects.ready().is_some_and(|l| l.is_empty()) {
                    return Body::Empty { icon: "kanban", title: t("int.no_projects"), hint: t("int.no_projects_hint") };
                }
                if let Some(ph) = Self::placeholder(&self.board, "kanban") {
                    return ph;
                }
                let Some(board) = self.board.ready() else { return Body::Loading };
                let repo = self.board_repo.as_deref();
                let mut cols = vec![];
                for (ci, col_opt) in board.columns().into_iter().enumerate() {
                    let status = col_opt.as_ref().map(|o| o.id.clone());
                    let name = col_opt.as_ref().map(|o| o.name.clone()).unwrap_or_else(|| t("int.no_status"));
                    let cards = board.cards_in(status.as_deref(), repo);
                    if col_opt.is_none() && cards.is_empty() && board.field.is_some() {
                        continue;
                    }
                    let cards = cards
                        .iter()
                        .enumerate()
                        .map(|(k, c)| {
                            let (icon, color) = match (c.kind, c.state.as_str()) {
                                (CardKind::PullRequest, "MERGED") => ("git-merge", "t_blue"),
                                (CardKind::PullRequest, _) => ("git-pull-request", if c.draft_pr { "fg3" } else { "st_done" }),
                                (CardKind::DraftIssue, _) => ("circle-dashed", "fg3"),
                                (_, "CLOSED") => ("circle-check", "t_blue"),
                                _ => ("circle-dot", "st_done"),
                            };
                            let meta = [if c.repo.is_empty() { String::new() } else { format!("{}#{}", c.repo, c.number) }, if c.draft_pr { t("git.draft_pr") } else { String::new() }].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" \u{b7} ");
                            Card { item: c.id.clone(), sel: format!("pcard-{ci}-{k}"), title: c.title.clone(), icon, color, meta, url: c.url.clone(), wt: c.kind == CardKind::Issue && c.state != "CLOSED" }
                        })
                        .collect();
                    cols.push(Column { i: ci, status, name, cards });
                }
                Body::Board { cols }
            }
            (GitView::Issues, Source::Repo) => {
                if self.other_forge().is_some_and(|r| r.forge != Forge::GitLab) {
                    return empty_list("circle-dot", "int.forge_no_issues");
                }
                if let Some(ph) = Self::placeholder(&self.fissues, "circle-dot") {
                    return ph;
                }
                let list = self.fissues.ready().map(Vec::as_slice).unwrap_or_default();
                if list.is_empty() {
                    return empty_list("circle-dot", "git.no_issues");
                }
                let open = self.fissue.as_ref().map(|(n, _)| *n);
                let rows = list
                    .iter()
                    .enumerate()
                    .map(|(i, is)| {
                        let mut meta = vec![text(format!("#{}", is.number))];
                        meta.extend(is.labels.iter().take(3).map(|l| tagm(l.clone(), Tone::Neutral)));
                        meta.push(text(when(&is.updated)));
                        Row { id: format!("fiss-{i}"), sel: open == Some(is.number), icon: "circle-dot", color: "st_done", title: is.title.clone(), meta, op: "open_fissue", arg: is.number.to_string() }
                    })
                    .collect();
                Body::List { id: "f-issues", note: None, rows, more: false }
            }
            (GitView::Pulls, _) => {
                if let Some(ph) = Self::placeholder(&self.reviews, "git-pull-request") {
                    return ph;
                }
                let list = self.reviews.ready().map(Vec::as_slice).unwrap_or_default();
                if list.is_empty() {
                    return empty_list("git-pull-request", "git.no_prs");
                }
                let open = self.review.as_ref().map(|(n, _)| *n);
                let gitlab = self.other_forge().is_some_and(|r| r.forge == Forge::GitLab);
                let rows = list
                    .iter()
                    .enumerate()
                    .map(|(i, r)| {
                        let (tone, label) = review_state(r.state);
                        let meta = vec![text(format!("{}{}", if gitlab { "!" } else { "#" }, r.number)), refm(r.source.clone()), tagm(label, tone), text(r.author.clone()), text(when(&r.updated))];
                        Row { id: format!("frev-{i}"), sel: open == Some(r.number), icon: "git-pull-request", color: "st_done", title: r.title.clone(), meta, op: "open_review", arg: r.number.to_string() }
                    })
                    .collect();
                Body::List { id: "f-reviews", note: None, rows, more: false }
            }
            (GitView::Ci, _) => {
                if self.other_forge().is_some_and(|r| r.forge != Forge::GitLab) {
                    return empty_list("play", "int.forge_no_ci");
                }
                if let Some(ph) = Self::placeholder(&self.pipelines, "play") {
                    return ph;
                }
                let list = self.pipelines.ready().map(Vec::as_slice).unwrap_or_default();
                if list.is_empty() {
                    return empty_list("play", "git.no_runs");
                }
                let open = self.pipeline.as_ref().map(|(n, _)| *n);
                let rows = list
                    .iter()
                    .enumerate()
                    .map(|(i, pl)| {
                        let (icon, color) = check_icon(pl.state);
                        let meta = vec![text(format!("#{}", pl.id)), refm(pl.reference.clone()), mono(pl.sha.chars().take(8).collect()), text(pl.source.clone()), text(when(&pl.updated))];
                        Row { id: format!("fpipe-{i}"), sel: open == Some(pl.id), icon, color, title: pl.status.clone(), meta, op: "open_pipeline", arg: pl.id.to_string() }
                    })
                    .collect();
                Body::List { id: "f-pipes", note: None, rows, more: false }
            }
            _ => Body::Empty { icon: "circle-dot", title: String::new(), hint: String::new() },
        }
    }

    fn checks_snap(&self, checks: &[forge::Check]) -> Option<Vec<CheckSnap>> {
        if checks.is_empty() {
            return None;
        }
        Some(
            checks
                .iter()
                .map(|ch| CheckSnap {
                    id: ch.id,
                    label: if ch.stage.is_empty() { ch.name.clone() } else { format!("{} \u{b7} {}", ch.stage, ch.name) },
                    state: match ch.state {
                        CheckState::Pass => "pass",
                        CheckState::Fail => "fail",
                        CheckState::Pending => "pending",
                        CheckState::Skipped => "skipped",
                    },
                    bridge: ch.bridge,
                    url: ch.url.clone(),
                    trace: self.trace.as_ref().filter(|(j, _)| *j == ch.id).map(|(_, f)| match f {
                        Fetch::Ready(log) => Trace { kind: "log", text: if log.trim().is_empty() { t("int.no_trace") } else { log.clone() } },
                        Fetch::Failed(e) => Trace { kind: "muted", text: e.clone() },
                        _ => Trace { kind: "busy", text: String::new() },
                    }),
                })
                .collect(),
        )
    }

    fn panel_state<T>(f: &Fetch<T>) -> Option<Panel> {
        match f {
            Fetch::Idle | Fetch::Loading => Some(Panel::Loading),
            Fetch::Failed(e) => Some(Panel::Failed { message: e.clone() }),
            Fetch::Ready(_) => None,
        }
    }

    fn notes(list: Vec<(String, String, String)>) -> Vec<Note> {
        let skip = list.len().saturating_sub(30);
        list.into_iter().skip(skip).map(|(author, ts, body)| Note { author, ago: when(&ts), body: body.trim().chars().take(4000).collect() }).collect()
    }

    fn act(id: &'static str, label: String, icon: Option<&'static str>, kind: &'static str, op: &'static str, arg: String) -> Act {
        Act { id, label, icon, kind, op, arg }
    }

    fn panel_snap(&self, v: GitView) -> Option<Panel> {
        let text = |s: String| Meta { kind: "text", text: s, tone: "" };
        let mono = |s: String| Meta { kind: "mono", text: s, tone: "" };
        let tagm = |s: String, tone: Tone| Meta { kind: "tag", text: s, tone: tone_key(tone) };
        let refm = |s: String| Meta { kind: "ref", text: s, tone: "" };
        let item = |id: String, label: String, on: bool, op: &'static str, arg: String| Item { id, label, on, op, arg };
        let base = |id: &'static str, title: String, url: String, meta: Vec<Meta>| Detail { id, title, url, meta, dropdowns: vec![], extra: vec![], branch: None, actions: vec![], text: String::new(), checks: None, notes: vec![], composer: None };
        match (v, self.source) {
            (GitView::Issues, Source::Linear) => {
                let (_, f) = self.lin_open.as_ref()?;
                if let Some(s) = Self::panel_state(f) {
                    return Some(s);
                }
                let d = f.ready()?;
                let is = &d.issue;
                let mut meta = vec![mono(is.identifier.clone())];
                meta.extend(is.team.as_ref().map(|tm| text(tm.name.clone())));
                meta.extend(is.project.as_ref().map(|pr| text(pr.name.clone())));
                let mut p = base("lin-detail", is.title.clone(), is.url.clone(), meta);
                let statuses = d.states.iter().map(|s| item(format!("ls-{}", s.id), s.name.clone(), is.state.as_ref().is_some_and(|x| x.id == s.id), "lin_state", s.id.clone())).collect();
                let mut assignees = vec![item("la-none".into(), t("int.unassigned"), is.assignee.is_none(), "lin_assignee", String::new())];
                assignees.extend(d.members.iter().map(|m| item(format!("la-{}", m.id), m.display_name.clone(), is.assignee.as_ref().is_some_and(|a| a.id == m.id), "lin_assignee", m.id.clone())));
                let priorities = [1u8, 2, 3, 4, 0].into_iter().map(|pr| item(format!("lp-{pr}"), linear::priority_label(pr).to_string(), is.priority == pr, "lin_priority", pr.to_string())).collect();
                p.dropdowns = vec![
                    self.dd("LinearStatus", if is.state_name().is_empty() { t("int.status") } else { is.state_name().to_string() }, 200., statuses),
                    self.dd("LinearAssignee", if is.assignee_name().is_empty() { t("int.unassigned") } else { is.assignee_name().to_string() }, 220., assignees),
                    self.dd("LinearPriority", linear::priority_label(is.priority).to_string(), 180., priorities),
                ];
                let branch = linear::branch_name(is);
                p.branch = Some(branch.clone());
                p.actions = vec![
                    Self::act("lin-start", t("git.start_task"), None, "primary", "start", String::new()),
                    Self::act("lin-wt", t("int.create_worktree"), Some("git-branch"), "secondary", "worktree", String::new()),
                    Self::act("lin-copy-branch", t("int.copy_branch"), Some("copy"), "icon", "copy", branch),
                ];
                p.text = d.description.trim().chars().take(4000).collect();
                p.notes = Self::notes(d.comments.iter().map(|c| (c.user.as_ref().map(|u| u.display_name.clone()).unwrap_or_default(), c.created_at.clone(), c.body.clone())).collect());
                p.composer = Some("lin-comment");
                Some(Panel::Detail(Box::new(p)))
            }
            (GitView::Issues, Source::Jira) => {
                let (_, f) = self.jira_open.as_ref()?;
                if let Some(s) = Self::panel_state(f) {
                    return Some(s);
                }
                let (d, transitions, priorities) = f.ready()?;
                let is = &d.issue;
                let meta = vec![mono(is.key.clone()), text(is.issue_type.clone()), text(if is.assignee.is_empty() { t("int.unassigned") } else { is.assignee.clone() })];
                let mut p = base("jira-detail", is.summary.clone(), is.url.clone(), meta);
                let trans = transitions
                    .iter()
                    .map(|tr| item(format!("jt-{}", tr.id), if tr.to.is_empty() || tr.to == tr.name { tr.name.clone() } else { format!("{} \u{2192} {}", tr.name, tr.to) }, false, "jira_transition", tr.id.clone()))
                    .collect();
                p.dropdowns.push(self.dd("JiraTransition", is.status.clone(), 240., trans));
                if !priorities.is_empty() {
                    let prios = priorities.iter().map(|name| item(format!("jp-{name}"), name.clone(), *name == is.priority, "jira_priority", name.clone())).collect();
                    p.dropdowns.push(self.dd("JiraPriority", if is.priority.is_empty() { t("int.priority") } else { is.priority.clone() }, 180., prios));
                }
                p.extra = vec![Self::act("jira-me", t("int.assign_me"), None, "ghost", "jira_me", String::new())];
                p.actions = vec![Self::act("jira-start", t("git.start_task"), None, "primary", "start", String::new()), Self::act("jira-wt", t("int.create_worktree"), Some("git-branch"), "secondary", "worktree", String::new())];
                p.text = d.description.trim().chars().take(4000).collect();
                p.notes = Self::notes(d.comments.iter().map(|c| (c.author.clone(), c.created.clone(), c.body.clone())).collect());
                p.composer = Some("jira-comment");
                Some(Panel::Detail(Box::new(p)))
            }
            (GitView::Issues, Source::Repo) => {
                let (_, f) = self.fissue.as_ref()?;
                if let Some(s) = Self::panel_state(f) {
                    return Some(s);
                }
                let d = f.ready()?;
                let is = &d.issue;
                let mut meta = vec![text(format!("#{}", is.number)), tagm(t(if is.open { "git.open" } else { "git.closed" }), if is.open { Tone::Ok } else { Tone::Neutral }), text(is.author.clone())];
                meta.extend(is.labels.iter().take(4).map(|l| tagm(l.clone(), Tone::Neutral)));
                let mut p = base("fi-detail", is.title.clone(), is.url.clone(), meta);
                p.actions = vec![Self::act("fi-start", t("git.start_task"), None, "primary", "start", String::new()), Self::act("fi-wt", t("int.create_worktree"), Some("git-branch"), "secondary", "worktree", String::new())];
                p.text = d.body.trim().chars().take(4000).collect();
                p.notes = Self::notes(d.notes.iter().map(|x| (x.author.clone(), x.created.clone(), x.body.clone())).collect());
                p.composer = Some("fi-comment");
                Some(Panel::Detail(Box::new(p)))
            }
            (GitView::Pulls, _) => {
                let (_, f) = self.review.as_ref()?;
                if let Some(s) = Self::panel_state(f) {
                    return Some(s);
                }
                let d = f.ready()?;
                let r = &d.review;
                let (tone, label) = review_state(r.state);
                let mut p = base("rev-detail", r.title.clone(), r.url.clone(), vec![tagm(label, tone), refm(r.source.clone()), text("\u{2192}".into()), refm(r.target.clone()), text(r.author.clone())]);
                if self.other_forge().is_some_and(|x| x.forge == Forge::GitLab) {
                    if r.state == ReviewState::Draft {
                        p.actions.push(Self::act("mr-ready", t("int.mark_ready"), None, "secondary", "mr_ready", String::new()));
                    }
                    let open = matches!(r.state, ReviewState::Open | ReviewState::Draft);
                    if r.state != ReviewState::Merged {
                        p.actions.push(Self::act("mr-close", t(if open { "pr.close" } else { "int.reopen" }), None, "ghost", "mr_close", String::new()));
                    }
                }
                p.text = d.body.trim().chars().take(4000).collect();
                p.checks = self.checks_snap(&d.checks);
                p.notes = Self::notes(d.notes.iter().map(|x| (x.author.clone(), x.created.clone(), x.body.clone())).collect());
                p.composer = Some("rev-comment");
                Some(Panel::Detail(Box::new(p)))
            }
            (GitView::Ci, _) => {
                let (id, f) = self.pipeline.as_ref()?;
                if let Some(s) = Self::panel_state(f) {
                    return Some(s);
                }
                let jobs = f.ready()?;
                let pl = self.pipelines.ready().and_then(|l| l.iter().find(|p| p.id == *id)).cloned().unwrap_or_default();
                let mut p = base("pipe-detail", tf("int.pipeline", &[("n", &id.to_string())]), pl.url.clone(), vec![refm(pl.reference.clone()), text(pl.status.clone())]);
                p.checks = self.checks_snap(jobs);
                Some(Panel::Detail(Box::new(p)))
            }
            _ => None,
        }
    }

    fn form_snap(&self) -> Option<FormSnap> {
        if !self.new_issue.open {
            return None;
        }
        let item = |id: String, label: String, on: bool, op: &'static str, arg: String| Item { id, label, on, op, arg };
        let (picker, kind) = match self.source {
            Source::Linear => {
                let items = self.lin_teams.iter().map(|tm| item(format!("nt-{}", tm.id), format!("{} \u{b7} {}", tm.key, tm.name), self.new_issue.target.as_deref() == Some(tm.id.as_str()), "new_target", tm.id.clone())).collect();
                let label = self.new_issue.target.as_ref().and_then(|id| self.lin_teams.iter().find(|t| &t.id == id)).map(|t| t.key.clone()).unwrap_or_else(|| t("int.pick_team"));
                (self.dd("NewTeam", label, 240., items), None)
            }
            _ => {
                let items = self.new_issue.jira_projects.iter().map(|pr| item(format!("np-{}", pr.key), format!("{} \u{b7} {}", pr.key, pr.name), self.new_issue.target.as_deref() == Some(pr.key.as_str()), "new_target", pr.key.clone())).collect();
                let label = self.new_issue.target.clone().unwrap_or_else(|| t("int.pick_project"));
                (self.dd("NewProject", label, 280., items), Some(self.new_issue.jira_types.first().cloned().unwrap_or_else(|| "Task".into())))
            }
        };
        Some(FormSnap { n: self.new_issue.n, picker, kind, title: self.new_issue.title.clone(), body: self.new_issue.body.clone() })
    }

    fn snapshot(&self, cx: &App) -> SrcSnap {
        let v = self.view(cx);
        let takes = self.takes_over(v, cx);
        let mode = if takes {
            "full"
        } else if v == GitView::Issues {
            "bar"
        } else {
            "hidden"
        };
        SrcSnap {
            mode,
            bar: self.bar_snap(v, cx),
            connect_hint: takes && matches!(self.reviews, Fetch::Failed(_)) && v == GitView::Pulls && self.other_forge().and_then(|r| r.forge.provider()).is_some_and(|p| self.all.get(p).is_none()),
            form: if takes && v == GitView::Issues { self.form_snap() } else { None },
            body: if takes { self.body_snap(v) } else { Body::Loading },
            panel: if takes { self.panel_snap(v) } else { None },
            acting: self.acting,
            comment_n: self.comment_n,
        }
    }

    /// What the open item's Start task / Create worktree use:
    /// (prompt, worktree name, branch, link).
    fn open_task(&self, v: GitView) -> Option<(String, String, String, String)> {
        match (v, self.source) {
            (GitView::Issues, Source::Linear) => {
                let d = self.lin_open.as_ref()?.1.ready()?;
                let is = &d.issue;
                Some((task_prompt(self.root.as_ref(), &is.url, 0, linear::task_prompt(d)), linear::workspace_name(is), linear::branch_name(is), is.url.clone()))
            }
            (GitView::Issues, Source::Jira) => {
                let (d, _, _) = self.jira_open.as_ref()?.1.ready()?;
                let is = &d.issue;
                let name = jira::workspace_name(is);
                let number = is.key.rsplit('-').next().and_then(|n| n.parse().ok()).unwrap_or(0);
                Some((task_prompt(self.root.as_ref(), &is.url, number, jira::task_prompt(d)), name.clone(), cosmo_core::worktree_create::branch_from_name(&name), is.url.clone()))
            }
            (GitView::Issues, Source::Repo) => {
                let d = self.fissue.as_ref()?.1.ready()?;
                let is = &d.issue;
                let comments: Vec<(String, String)> = d.notes.iter().map(|x| (x.author.clone(), x.body.clone())).collect();
                let brief = integ::issue_prompt("GitLab", &format!("#{}", is.number), &is.title, &is.url, &d.body, &comments);
                let name = integ::workspace_slug(&is.title);
                Some((task_prompt(self.root.as_ref(), &is.url, is.number, brief), name.clone(), cosmo_core::worktree_create::branch_from_name(&name), is.url.clone()))
            }
            _ => None,
        }
    }

    /// A control of the script (`do({ op, arg })`).
    fn run_op(&mut self, op: &str, arg: String, cx: &mut Context<Self>) {
        let v = self.view(cx);
        let num = |a: &str| a.parse::<u64>().unwrap_or(0);
        match op {
            "source" => self.set_source(Source::parse(&arg), cx),
            "gl_mine" => {
                self.mine = arg == "1";
                self.load_forge_issues(cx);
            }
            "lin_filter" => {
                if let Some(f) = linear::Filter::ALL.into_iter().find(|f| f.id() == arg) {
                    self.lin_filter = f;
                    self.load_linear(false, cx);
                }
            }
            "lin_team" => {
                self.lin_team = (!arg.is_empty()).then_some(arg);
                self.load_linear(false, cx);
            }
            "jira_filter" => {
                if let Some(f) = jira::Filter::ALL.into_iter().find(|f| f.id() == arg) {
                    self.jira_filter = f;
                    self.load_jira(cx);
                }
            }
            "jira_site" => {
                self.jira_site = num(&arg) as usize;
                self.jira_open = None;
                self.load_jira(cx);
            }
            "project" => self.load_board(arg, cx),
            "project_repo" => {
                self.board_repo = (!arg.is_empty()).then_some(arg);
                cx.notify();
            }
            "new_issue" => self.open_new_issue(cx),
            "refresh" => self.reload_source(cx),
            "connect" => self.open_settings(cx),
            "lin_more" => self.load_linear(true, cx),
            "open_lin" => self.open_linear(arg, cx),
            "open_jira" => self.open_jira(arg, cx),
            "open_fissue" => self.open_forge_issue(num(&arg), cx),
            "open_review" => self.open_review(num(&arg), cx),
            "open_pipeline" => self.open_pipeline(num(&arg), cx),
            "trace" => {
                let id = num(&arg);
                if self.other_forge().is_some_and(|r| r.forge == Forge::GitLab) && !ch_bridge(self, id) {
                    self.open_trace(id, cx);
                }
            }
            "lin_state" | "lin_assignee" | "lin_priority" => {
                let Some(iid) = self.lin_open.as_ref().map(|(i, _)| i.clone()) else { return };
                let change = match op {
                    "lin_state" => linear::Change { state: Some(arg), ..Default::default() },
                    "lin_assignee" => linear::Change { assignee: Some((!arg.is_empty()).then_some(arg)), ..Default::default() },
                    _ => linear::Change { priority: arg.parse().ok(), ..Default::default() },
                };
                self.linear_act(move |c| c.update(&iid, &change).map(|_| ()), cx);
            }
            "jira_transition" => self.jira_act(move |c, k| c.transition(k, &arg), cx),
            "jira_priority" => self.jira_act(move |c, k| c.set_priority(k, &arg), cx),
            "jira_me" => self.jira_act(|c, k| c.assign_to_me(k), cx),
            "start" => {
                if let Some((prompt, ..)) = self.open_task(v) {
                    self.start_task(prompt, cx);
                }
            }
            "worktree" => {
                if let Some((_, name, branch, url)) = self.open_task(v) {
                    self.create_worktree(name, branch, url, cx);
                }
            }
            "card_wt" => {
                let card = self.board.ready().and_then(|b| b.cards.iter().find(|c| c.id == arg)).map(|c| (c.title.clone(), c.url.clone()));
                if let Some((title, url)) = card {
                    let name = integ::workspace_slug(&title);
                    let branch = cosmo_core::worktree_create::branch_from_name(&name);
                    self.create_worktree(name, branch, url, cx);
                }
            }
            "copy" => cx.write_to_clipboard(ClipboardItem::new_string(arg)),
            "open_url" => cx.open_url(&arg),
            "mr_ready" | "mr_close" => {
                let Some(d) = self.review.as_ref().and_then(|(_, f)| f.ready()) else { return };
                let (n, title, state) = (d.review.number, d.review.title.clone(), d.review.state);
                if op == "mr_ready" {
                    self.forge_act(move |c| c.mark_ready(n, &title), cx);
                } else {
                    let open = matches!(state, ReviewState::Open | ReviewState::Draft);
                    self.forge_act(move |c| c.set_review_open(n, !open), cx);
                }
            }
            "new_target" => {
                self.new_issue.target = Some(arg);
                if self.source != Source::Linear {
                    self.load_issue_types(cx);
                }
                cx.notify();
            }
            "ni_cancel" => {
                // The draft stays for the next open.
                self.new_issue.open = false;
                cx.notify();
            }
            _ => {}
        }
    }

    /// Send a comment to the open item.
    fn send_comment(&mut self, text: String, cx: &mut Context<Self>) {
        let text = text.trim().to_string();
        if text.is_empty() {
            return;
        }
        self.comment_n += 1;
        match (self.view(cx), self.source) {
            (GitView::Issues, Source::Linear) => {
                let Some(iid) = self.lin_open.as_ref().map(|(i, _)| i.clone()) else { return };
                self.linear_act(move |c| c.comment(&iid, &text), cx);
            }
            (GitView::Issues, Source::Jira) => self.jira_act(move |c, k| c.comment(k, &text), cx),
            (GitView::Issues, Source::Repo) => {
                let Some(n) = self.fissue.as_ref().map(|(n, _)| *n) else { return };
                self.forge_act(move |c| c.comment_issue(n, &text), cx);
            }
            (GitView::Pulls, _) => {
                let Some(n) = self.review.as_ref().map(|(n, _)| *n) else { return };
                self.forge_act(move |c| c.comment_review(n, &text), cx);
            }
            _ => {}
        }
    }
}

fn priority_tone(pr: u8) -> Tone {
    match pr {
        1 => Tone::Err,
        2 => Tone::Accent,
        _ => Tone::Neutral,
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

/// Is this check a bridge job (no trace of its own)?
fn ch_bridge(this: &Sources, id: u64) -> bool {
    let in_review = this.review.as_ref().and_then(|(_, f)| f.ready()).is_some_and(|d| d.checks.iter().any(|c| c.id == id && c.bridge));
    let in_pipe = this.pipeline.as_ref().and_then(|(_, f)| f.ready()).is_some_and(|j| j.iter().any(|c| c.id == id && c.bridge));
    in_review || in_pipe
}

fn review_state(s: ReviewState) -> (Tone, String) {
    match s {
        ReviewState::Open => (Tone::Accent, t("git.open")),
        ReviewState::Draft => (Tone::Neutral, t("git.draft_pr")),
        ReviewState::Merged => (Tone::Info, t("git.merged")),
        ReviewState::Closed => (Tone::Neutral, t("git.closed")),
    }
}

/// A check's icon and palette colour.
fn check_icon(s: CheckState) -> (&'static str, &'static str) {
    match s {
        CheckState::Pass => ("circle-check", "st_done"),
        CheckState::Fail => ("circle-x", "st_err"),
        CheckState::Pending => ("circle-dashed", "st_wait_text"),
        CheckState::Skipped => ("minus", "fg3"),
    }
}

#[derive(Serialize)]
struct Item {
    id: String,
    label: String,
    on: bool,
    op: &'static str,
    arg: String,
}

#[derive(Serialize)]
struct Dd {
    key: &'static str,
    label: String,
    width: f32,
    items: Vec<Item>,
}

#[derive(Serialize)]
struct SegSnap {
    id: &'static str,
    icon: &'static str,
    label: String,
    on: bool,
    source: &'static str,
}

#[derive(Serialize)]
struct GlSnap {
    mine: bool,
}

#[derive(Serialize)]
struct BarSnap {
    segs: Option<Vec<SegSnap>>,
    forge: Option<String>,
    dropdowns: Vec<Dd>,
    gl: Option<GlSnap>,
    searchable: bool,
}

#[derive(Serialize)]
struct Meta {
    kind: &'static str,
    text: String,
    tone: &'static str,
}

#[derive(Serialize)]
struct Row {
    id: String,
    sel: bool,
    icon: &'static str,
    color: &'static str,
    title: String,
    meta: Vec<Meta>,
    op: &'static str,
    arg: String,
}

#[derive(Serialize)]
struct Card {
    item: String,
    sel: String,
    title: String,
    icon: &'static str,
    color: &'static str,
    meta: String,
    url: String,
    wt: bool,
}

#[derive(Serialize)]
struct Column {
    i: usize,
    status: Option<String>,
    name: String,
    cards: Vec<Card>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Body {
    Loading,
    Failed { icon: &'static str, message: String },
    Empty { icon: &'static str, title: String, hint: String },
    Connect { icon: &'static str, title: String, button: String },
    List { id: &'static str, note: Option<String>, rows: Vec<Row>, more: bool },
    Board { cols: Vec<Column> },
}

#[derive(Serialize)]
struct Trace {
    kind: &'static str,
    text: String,
}

#[derive(Serialize)]
struct CheckSnap {
    id: u64,
    label: String,
    state: &'static str,
    bridge: bool,
    url: String,
    trace: Option<Trace>,
}

#[derive(Serialize)]
struct Note {
    author: String,
    ago: String,
    body: String,
}

#[derive(Serialize)]
struct Act {
    id: &'static str,
    label: String,
    icon: Option<&'static str>,
    kind: &'static str,
    op: &'static str,
    arg: String,
}

#[derive(Serialize)]
struct Detail {
    id: &'static str,
    title: String,
    url: String,
    meta: Vec<Meta>,
    dropdowns: Vec<Dd>,
    extra: Vec<Act>,
    branch: Option<String>,
    actions: Vec<Act>,
    text: String,
    checks: Option<Vec<CheckSnap>>,
    notes: Vec<Note>,
    composer: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Panel {
    Loading,
    Failed { message: String },
    Detail(Box<Detail>),
}

#[derive(Serialize)]
struct FormSnap {
    n: u64,
    picker: Dd,
    kind: Option<String>,
    title: String,
    body: String,
}

/// The `sources` topic.
#[derive(Serialize)]
struct SrcSnap {
    mode: &'static str,
    bar: BarSnap,
    connect_hint: bool,
    form: Option<FormSnap>,
    body: Body,
    panel: Option<Panel>,
    acting: bool,
    comment_n: u64,
}

#[derive(Deserialize)]
struct OpArg {
    op: String,
    arg: String,
}

#[derive(Deserialize)]
struct TextArg {
    text: String,
}

#[derive(Deserialize)]
struct DraftArg {
    which: String,
    text: String,
}

#[derive(Deserialize)]
struct CreateArg {
    title: String,
    body: String,
}

impl Render for Sources {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.sync(cx);
        let v = self.view(cx);
        if self.takes_over(v, cx) {
            self.ensure_loaded(v, cx);
        }
        let me = cx.entity().downgrade();
        jsui::surface("sources", "git-sources")
            .on("do", on(&me, |this, p: OpArg, _, cx| this.run_op(&p.op, p.arg, cx)))
            .on("search", on(&me, |this, p: TextArg, _, _| this.search = p.text))
            .on("draft", on(&me, |this, p: DraftArg, _, _| match p.which.as_str() {
                "title" => this.new_issue.title = p.text,
                _ => this.new_issue.body = p.text,
            }))
            .on("create", on(&me, |this, p: CreateArg, _, cx| {
                this.new_issue.title = p.title;
                this.new_issue.body = p.body;
                this.create_issue(cx);
            }))
            .on("comment", on(&me, |this, p: TextArg, _, cx| this.send_comment(p.text, cx)))
    }
}

/// A board card that drags (`{ item, title }`) and a column that takes it
/// (`{ status, none }`): the drop writes the Status field.
fn register_drag(me: &WeakEntity<Sources>, cx: &mut App) {
    bridge::native(cx, "sources_card", |p, children, _, _| {
        let item = natives::text(p, "item");
        let drag = CardDrag { item: item.clone(), title: natives::text(p, "title").into() };
        div().id(SharedString::from(format!("pcard-drag-{item}"))).w_full().on_drag(drag, |d, _, _, cx| cx.new(|_| DragGhost(d.title.clone()))).children(children).into_any_element()
    });
    let me = me.clone();
    bridge::native(cx, "sources_drop", move |p, children, _, cx| {
        let status = natives::text(p, "status");
        let target = (!status.is_empty()).then_some(status.clone());
        let accent = pal(cx).accent_soft;
        let me = me.clone();
        div()
            .id(SharedString::from(format!("pdrop-{status}")))
            .h_full()
            .flex_none()
            .rounded(px(8.))
            .drag_over::<CardDrag>(move |s, _, _, _| s.bg(accent))
            .on_drop(move |d: &CardDrag, _, cx| {
                let (item, to) = (d.item.clone(), target.clone());
                let _ = me.update(cx, |this, cx| this.move_card(item, to, cx));
            })
            .children(children)
            .into_any_element()
    });
}
