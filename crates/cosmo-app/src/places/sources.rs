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

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::state::{AppState, GitView, Place, UiRequest};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::integrations::forge::{self, CheckState, Forge, Pipeline, Repo, Review, ReviewDetail, ReviewState};
use cosmo_core::integrations::gh_projects::{self, Board, CardKind, Project};
use cosmo_core::integrations::{self as integ, Integrations, Keychain, Provider, Ureq, jira, linear};
use cosmo_core::model::ago;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::*;
use std::path::PathBuf;

const PANEL_W: f32 = 400.;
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

/// A dropdown that is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Menu {
    LinearFilter,
    LinearTeam,
    LinearStatus,
    LinearAssignee,
    LinearPriority,
    JiraFilter,
    JiraSite,
    JiraTransition,
    JiraPriority,
    Project,
    ProjectRepo,
    NewTeam,
    NewProject,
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
    title: Entity<InputState>,
    body: Entity<TextareaState>,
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
    menu: Option<Menu>,
    acting: bool,
    search: Entity<InputState>,
    comment: Entity<TextareaState>,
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
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("int.search")));
        let comment = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 8).placeholder(t("pr.comment_placeholder")));
        let new_issue = NewIssue {
            open: false,
            title: cx.new(|cx| InputState::new(window, cx).placeholder(t("issue.title"))),
            body: cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 12).placeholder(t("issue.body"))),
            target: None,
            jira_projects: vec![],
            jira_types: vec![],
        };
        let subs = vec![
            cx.subscribe_in(&search, window, |this, _, ev: &InputEvent, _, cx| {
                if matches!(ev, InputEvent::PressEnter { .. }) {
                    this.reload_source(cx);
                }
            }),
            cx.observe(&state, |this, _, cx| {
                if this.sync(cx) {
                    cx.notify();
                }
            }),
        ];
        let mut this = Self {
            state,
            root: None,
            seen_gen: u64::MAX,
            all: Integrations::default(),
            forge: None,
            forge_read: false,
            source: Source::Repo,
            menu: None,
            acting: false,
            search,
            comment,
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
        self.menu = None;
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
        let query = self.search.read(cx).value().trim().to_string();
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
        self.menu = None;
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
        self.menu = None;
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
        let query = self.search.read(cx).value().trim().to_string();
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
        self.menu = None;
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
        self.menu = None;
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
        self.menu = None;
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

    fn take_comment(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<String> {
        let body = self.comment.read(cx).value().trim().to_string();
        if body.is_empty() {
            return None;
        }
        self.comment.update(cx, |s, cx| s.set_value("", window, cx));
        Some(body)
    }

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
        self.menu = None;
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

    fn create_issue(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let title = self.new_issue.title.read(cx).value().trim().to_string();
        let body = self.new_issue.body.read(cx).value().to_string();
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
        let (title_in, body_in) = (self.new_issue.title.clone(), self.new_issue.body.clone());
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or(Err("interrupted".into()));
            let _ = this.update_in(cx, |this, window, cx| {
                this.acting = false;
                match res {
                    Ok(key) => {
                        // Drafts clear after a successful create.
                        title_in.update(cx, |s, cx| s.set_value("", window, cx));
                        body_in.update(cx, |s, cx| s.set_value("", window, cx));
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

    // ---- views ---------------------------------------------------------------------------

    fn source_bar(&self, v: GitView, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut bar = row().h(px(44.)).flex_none().px(px(16.)).gap(px(8.)).border_b_1().border_color(p.sheet_line);
        let repo_label = self.forge.as_ref().map(|r| r.forge.label()).unwrap_or("GitHub");
        if v == GitView::Issues {
            let github = self.forge.as_ref().is_none_or(|r| r.forge == Forge::GitHub);
            let mut segs = segmented(cx).child(
                seg_icon("src-repo", Some(if github { IconName::Github } else { IconName::GitMerge }), repo_label, self.source == Source::Repo, cx).on_click(cx.listener(|this, _, _, cx| this.set_source(Source::Repo, cx))),
            );
            if github {
                segs = segs.child(seg_icon("src-projects", Some(IconName::Kanban), t("int.projects"), self.source == Source::Projects, cx).on_click(cx.listener(|this, _, _, cx| this.set_source(Source::Projects, cx))));
            }
            segs = segs
                .child(seg_icon("src-linear", Some(IconName::ListTodo), "Linear", self.source == Source::Linear, cx).on_click(cx.listener(|this, _, _, cx| this.set_source(Source::Linear, cx))))
                .child(seg_icon("src-jira", Some(IconName::Layers), "Jira", self.source == Source::Jira, cx).on_click(cx.listener(|this, _, _, cx| this.set_source(Source::Jira, cx))));
            bar = bar.child(segs);
        } else if let Some(r) = self.other_forge() {
            bar = bar.child(row().gap(px(6.)).text_size(px(13.)).text_color(p.fg2).child(ico(IconName::GitMerge, 14., p.fg3)).child(format!("{} · {}", r.forge.label(), r.path)));
        }
        if !self.takes_over(v, cx) {
            return bar.child(div().flex_1()).into_any_element();
        }
        // Filters of the source on screen.
        match (v, self.source) {
            (GitView::Issues, Source::Linear) if self.all.get(Provider::Linear).is_some() => {
                bar = bar.child(self.linear_filters(cx));
            }
            (GitView::Issues, Source::Jira) if self.all.get(Provider::Jira).is_some() => {
                bar = bar.child(self.jira_filters(cx));
            }
            (GitView::Issues, Source::Projects) => bar = bar.child(self.project_filters(cx)),
            (GitView::Issues, Source::Repo) if self.other_forge().is_some_and(|r| r.forge == Forge::GitLab) => {
                bar = bar.child(
                    segmented(cx)
                        .child(seg("gl-open", t("int.open_issues"), !self.mine, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.mine = false;
                            this.load_forge_issues(cx);
                        })))
                        .child(seg("gl-mine", t("int.assigned_to_me"), self.mine, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.mine = true;
                            this.load_forge_issues(cx);
                        }))),
                );
            }
            _ => {}
        }
        bar = bar.child(div().flex_1());
        let searchable = v == GitView::Issues && matches!(self.source, Source::Linear | Source::Jira);
        if searchable {
            bar = bar.child(div().w(px(220.)).child(text_field(&self.search, is_focused(&self.search, window, cx), cx)));
            bar = bar.child(btn_icon("src-new", IconName::Plus, t("int.new_issue"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.open_new_issue(cx))));
        }
        bar.child(icon_button_sized("src-refresh", IconName::RefreshCw, t("common.refresh"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.reload_source(cx)))).into_any_element()
    }

    fn dropdown_menu(&self, which: Menu, label: String, items: Vec<AnyElement>, width: f32, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let open = self.menu == Some(which);
        col()
            .child(chip(SharedString::from(format!("dd-{which:?}")), label, None, ChipKind::Outline, cx).child(ico(IconName::ChevronDown, 12., p.fg4)).on_click(cx.listener(move |this, _, _, cx| {
                this.menu = if this.menu == Some(which) { None } else { Some(which) };
                cx.notify();
            })))
            .when(open, |d| {
                d.child(menu_w(
                    items,
                    width,
                    cx.listener(|this, _, _, cx| {
                        this.menu = None;
                        cx.notify();
                    }),
                    cx,
                ))
            })
            .into_any_element()
    }

    fn linear_filters(&self, cx: &mut Context<Self>) -> AnyElement {
        let label = |f: linear::Filter| t(&format!("int.linear_{}", f.id()));
        let filters = linear::Filter::ALL
            .into_iter()
            .map(|f| {
                menu_item(SharedString::from(format!("lf-{}", f.id())), label(f), self.lin_filter == f, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.lin_filter = f;
                        this.menu = None;
                        this.load_linear(false, cx);
                    }))
                    .into_any_element()
            })
            .collect();
        let mut teams = vec![menu_item("lt-all", t("int.all_teams"), self.lin_team.is_none(), cx)
            .on_click(cx.listener(|this, _, _, cx| {
                this.lin_team = None;
                this.menu = None;
                this.load_linear(false, cx);
            }))
            .into_any_element()];
        for tm in &self.lin_teams {
            let id = tm.id.clone();
            teams.push(
                menu_item(SharedString::from(format!("lt-{}", tm.id)), format!("{} · {}", tm.key, tm.name), self.lin_team.as_deref() == Some(tm.id.as_str()), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.lin_team = Some(id.clone());
                        this.menu = None;
                        this.load_linear(false, cx);
                    }))
                    .into_any_element(),
            );
        }
        let team_label = self.lin_team.as_ref().and_then(|id| self.lin_teams.iter().find(|t| &t.id == id)).map(|t| t.key.clone()).unwrap_or_else(|| t("int.all_teams"));
        row().gap(px(6.)).child(self.dropdown_menu(Menu::LinearFilter, label(self.lin_filter), filters, 200., cx)).child(self.dropdown_menu(Menu::LinearTeam, team_label, teams, 240., cx)).into_any_element()
    }

    fn jira_filters(&self, cx: &mut Context<Self>) -> AnyElement {
        let label = |f: jira::Filter| t(&format!("int.jira_{}", f.id()));
        let filters = jira::Filter::ALL
            .into_iter()
            .map(|f| {
                menu_item(SharedString::from(format!("jf-{}", f.id())), label(f), self.jira_filter == f, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.jira_filter = f;
                        this.menu = None;
                        this.load_jira(cx);
                    }))
                    .into_any_element()
            })
            .collect();
        let sites: Vec<String> = self.all.all(Provider::Jira).iter().map(|c| integ::host_of(&c.url)).collect();
        let mut r = row().gap(px(6.)).child(self.dropdown_menu(Menu::JiraFilter, label(self.jira_filter), filters, 200., cx));
        if sites.len() > 1 {
            let items = sites
                .iter()
                .enumerate()
                .map(|(i, s)| {
                    menu_item(SharedString::from(format!("js-{i}")), s.clone(), self.jira_site == i, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.jira_site = i;
                            this.menu = None;
                            this.jira_open = None;
                            this.load_jira(cx);
                        }))
                        .into_any_element()
                })
                .collect();
            r = r.child(self.dropdown_menu(Menu::JiraSite, sites.get(self.jira_site).cloned().unwrap_or_default(), items, 260., cx));
        }
        r.into_any_element()
    }

    fn project_filters(&self, cx: &mut Context<Self>) -> AnyElement {
        let Some(list) = self.projects.ready() else { return div().into_any_element() };
        let items = list
            .iter()
            .map(|pr| {
                let id = pr.id.clone();
                let label = if pr.closed { format!("{} ({})", pr.title, t("git.closed")) } else { pr.title.clone() };
                menu_item(SharedString::from(format!("pj-{}", pr.id)), format!("{label} · {}", pr.owner), self.project.as_deref() == Some(pr.id.as_str()), cx).on_click(cx.listener(move |this, _, _, cx| this.load_board(id.clone(), cx))).into_any_element()
            })
            .collect();
        let current = self.project.as_ref().and_then(|id| list.iter().find(|p| &p.id == id)).map(|p| p.title.clone()).unwrap_or_else(|| t("int.pick_project"));
        let mut r = row().gap(px(6.)).child(self.dropdown_menu(Menu::Project, current, items, 300., cx));
        if let Some(b) = self.board.ready() {
            let repos = b.repos();
            if repos.len() > 1 {
                let mut items = vec![menu_item("pr-all", t("int.all_repos"), self.board_repo.is_none(), cx)
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.board_repo = None;
                        this.menu = None;
                        cx.notify();
                    }))
                    .into_any_element()];
                for rp in repos {
                    let r2 = rp.clone();
                    items.push(
                        menu_item(SharedString::from(format!("pr-{rp}")), rp.clone(), self.board_repo.as_deref() == Some(rp.as_str()), cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.board_repo = Some(r2.clone());
                                this.menu = None;
                                cx.notify();
                            }))
                            .into_any_element(),
                    );
                }
                r = r.child(self.dropdown_menu(Menu::ProjectRepo, self.board_repo.clone().unwrap_or_else(|| t("int.all_repos")), items, 260., cx));
            }
        }
        r.into_any_element()
    }

    fn not_connected(&self, p: Provider, cx: &mut Context<Self>) -> AnyElement {
        col()
            .size_full()
            .items_center()
            .justify_center()
            .gap(px(12.))
            .child(empty(crate::overlays::integrations::provider_icon(p), tf("int.connect_title", &[("provider", p.label())]), t("int.connect_hint"), cx))
            .child(btn("src-connect", tf("int.connect_provider", &[("provider", p.label())]), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.open_settings(cx))))
            .into_any_element()
    }

    fn fetch_placeholder<T>(f: &Fetch<T>, icon: IconName, cx: &App) -> Option<AnyElement> {
        match f {
            Fetch::Idle | Fetch::Loading => Some(div().p(px(24.)).child(busy(t("git.loading"), cx)).into_any_element()),
            Fetch::Failed(e) => Some(empty(icon, e.clone(), "", cx).into_any_element()),
            Fetch::Ready(_) => None,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn list_row(id: (&'static str, usize), selected: bool, lead: AnyElement, title: String, meta: Vec<AnyElement>, trailing: Vec<AnyElement>, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        div()
            .id(id)
            .min_h(px(52.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .px(px(20.))
            .py(px(8.))
            .border_b_1()
            .border_color(p.sheet_line)
            .cursor_pointer()
            .when(selected, |d| d.bg(p.sel))
            .when(!selected, |d| d.hover(|s| s.bg(p.hover)))
            .child(lead)
            .child(col().flex_1().min_w_0().gap(px(2.)).child(div().text_size(px(13.)).text_color(p.fg).truncate().child(title)).child(row().gap(px(6.)).text_size(px(12.)).text_color(p.fg3).children(meta)))
            .children(trailing)
    }

    fn priority_tone(pr: u8) -> Tone {
        match pr {
            1 => Tone::Err,
            2 => Tone::Accent,
            _ => Tone::Neutral,
        }
    }

    fn new_issue_form(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        if !self.new_issue.open {
            return None;
        }
        let p = pal(cx);
        let picker: AnyElement = match self.source {
            Source::Linear => {
                let items = self
                    .lin_teams
                    .iter()
                    .map(|tm| {
                        let id = tm.id.clone();
                        menu_item(SharedString::from(format!("nt-{}", tm.id)), format!("{} · {}", tm.key, tm.name), self.new_issue.target.as_deref() == Some(tm.id.as_str()), cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.new_issue.target = Some(id.clone());
                                this.menu = None;
                                cx.notify();
                            }))
                            .into_any_element()
                    })
                    .collect();
                let label = self.new_issue.target.as_ref().and_then(|id| self.lin_teams.iter().find(|t| &t.id == id)).map(|t| t.key.clone()).unwrap_or_else(|| t("int.pick_team"));
                self.dropdown_menu(Menu::NewTeam, label, items, 240., cx)
            }
            _ => {
                let items = self
                    .new_issue
                    .jira_projects
                    .iter()
                    .map(|pr| {
                        let key = pr.key.clone();
                        menu_item(SharedString::from(format!("np-{}", pr.key)), format!("{} · {}", pr.key, pr.name), self.new_issue.target.as_deref() == Some(pr.key.as_str()), cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.new_issue.target = Some(key.clone());
                                this.menu = None;
                                this.load_issue_types(cx);
                                cx.notify();
                            }))
                            .into_any_element()
                    })
                    .collect();
                let label = self.new_issue.target.clone().unwrap_or_else(|| t("int.pick_project"));
                let kind = self.new_issue.jira_types.first().cloned().unwrap_or_else(|| "Task".into());
                row().gap(px(6.)).child(self.dropdown_menu(Menu::NewProject, label, items, 280., cx)).child(tag(kind, Tone::Neutral, cx)).into_any_element()
            }
        };
        Some(
            col()
                .flex_none()
                .m(px(12.))
                .p(px(12.))
                .gap(px(8.))
                .rounded(px(8.))
                .border_1()
                .border_color(p.line_strong)
                .bg(p.bg_side)
                .child(row().gap(px(8.)).child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("int.new_issue"))).child(picker))
                .child(text_field(&self.new_issue.title, is_focused(&self.new_issue.title, window, cx), cx))
                .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.new_issue.body)))
                .child(
                    row()
                        .gap(px(6.))
                        .child(div().flex_1())
                        .child(btn("ni-cancel", t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                            // The draft stays for the next open.
                            this.new_issue.open = false;
                            cx.notify();
                        })))
                        .child(btn("ni-create", t("int.create"), Btn::Primary, true, cx).when(self.acting, |d| d.opacity(0.5)).on_click(cx.listener(|this, _, window, cx| this.create_issue(window, cx)))),
                )
                .into_any_element(),
        )
    }

    fn linear_list(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Some(ph) = Self::fetch_placeholder(&self.lin_list, IconName::ListTodo, cx) {
            return ph;
        }
        let list = self.lin_list.ready().map(Vec::as_slice).unwrap_or_default();
        if list.is_empty() {
            return empty(IconName::ListTodo, t("int.no_issues"), "", cx).into_any_element();
        }
        let p = pal(cx);
        let open = self.lin_open.as_ref().map(|(i, _)| i.clone());
        let mut rows: Vec<AnyElement> = list
            .iter()
            .enumerate()
            .map(|(i, is)| {
                let mut meta = vec![div().font_family(crate::fonts::MONO).child(is.identifier.clone()).into_any_element()];
                if !is.state_name().is_empty() {
                    meta.push(tag(is.state_name().to_string(), if is.state.as_ref().is_some_and(|s| s.kind == "started") { Tone::Accent } else { Tone::Neutral }, cx).into_any_element());
                }
                if is.priority > 0 {
                    meta.push(tag(linear::priority_label(is.priority), Self::priority_tone(is.priority), cx).into_any_element());
                }
                meta.extend(is.labels.iter().take(2).map(|l| tag(l.name.clone(), Tone::Neutral, cx).into_any_element()));
                if !is.assignee_name().is_empty() {
                    meta.push(div().child(is.assignee_name().to_string()).into_any_element());
                }
                meta.push(div().child(when(&is.updated_at)).into_any_element());
                let id = is.id.clone();
                Self::list_row(("lin", i), open.as_deref() == Some(is.id.as_str()), ico(IconName::CircleDot, 16., p.fg3).into_any_element(), is.title.clone(), meta, vec![], cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.open_linear(id.clone(), cx)))
                    .into_any_element()
            })
            .collect();
        if self.lin_next.is_some() {
            rows.push(row().p(px(12.)).justify_center().child(btn("lin-more", t("int.load_more"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.load_linear(true, cx)))).into_any_element());
        }
        div().id("lin-list").size_full().overflow_y_scrollbar().children(rows).into_any_element()
    }

    fn jira_list(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Some(ph) = Self::fetch_placeholder(&self.jira_list, IconName::Layers, cx) {
            return ph;
        }
        let list = self.jira_list.ready().map(Vec::as_slice).unwrap_or_default();
        let p = pal(cx);
        let note = self.jira_note.as_ref().map(|n| {
            row().px(px(20.)).py(px(8.)).gap(px(6.)).border_b_1().border_color(p.sheet_line).child(ico(IconName::Info, 12., p.fg3)).child(div().text_size(px(12.)).text_color(p.fg3).child(tf("int.jql_rejected", &[("reason", n)]))).into_any_element()
        });
        if list.is_empty() {
            return col().size_full().children(note).child(empty(IconName::Layers, t("int.no_issues"), "", cx)).into_any_element();
        }
        let open = self.jira_open.as_ref().map(|(k, _)| k.clone());
        let rows: Vec<AnyElement> = list
            .iter()
            .enumerate()
            .map(|(i, is)| {
                let tone = match is.category.as_str() {
                    "done" => Tone::Ok,
                    "indeterminate" => Tone::Accent,
                    _ => Tone::Neutral,
                };
                let mut meta = vec![div().font_family(crate::fonts::MONO).child(is.key.clone()).into_any_element(), tag(is.status.clone(), tone, cx).into_any_element()];
                if !is.priority.is_empty() {
                    meta.push(div().child(is.priority.clone()).into_any_element());
                }
                if !is.assignee.is_empty() {
                    meta.push(div().child(is.assignee.clone()).into_any_element());
                }
                meta.push(div().child(when(&is.updated)).into_any_element());
                let key = is.key.clone();
                Self::list_row(("jira", i), open.as_deref() == Some(is.key.as_str()), ico(IconName::CircleDot, 16., p.fg3).into_any_element(), is.summary.clone(), meta, vec![], cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.open_jira(key.clone(), cx)))
                    .into_any_element()
            })
            .collect();
        div().id("jira-list").size_full().overflow_y_scroll().children(note).children(rows).into_any_element()
    }

    fn board_view(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Some(ph) = Self::fetch_placeholder(&self.projects, IconName::Kanban, cx) {
            return ph;
        }
        if self.projects.ready().is_some_and(|l| l.is_empty()) {
            return empty(IconName::Kanban, t("int.no_projects"), t("int.no_projects_hint"), cx).into_any_element();
        }
        if let Some(ph) = Self::fetch_placeholder(&self.board, IconName::Kanban, cx) {
            return ph;
        }
        let Some(board) = self.board.ready() else { return div().into_any_element() };
        let p = pal(cx);
        let repo = self.board_repo.as_deref();
        let mut cols = Vec::new();
        for (ci, col_opt) in board.columns().into_iter().enumerate() {
            let status = col_opt.as_ref().map(|o| o.id.clone());
            let name = col_opt.as_ref().map(|o| o.name.clone()).unwrap_or_else(|| t("int.no_status"));
            let cards = board.cards_in(status.as_deref(), repo);
            if col_opt.is_none() && cards.is_empty() && board.field.is_some() {
                continue;
            }
            let target = status.clone();
            let mut column = col()
                .id(("pcol", ci))
                .w(px(260.))
                .flex_none()
                .h_full()
                .rounded(px(8.))
                .bg(p.bg_side)
                .p(px(8.))
                .gap(px(6.))
                .drag_over::<CardDrag>(move |s, _, _, _| s.bg(p.accent_soft))
                .on_drop(cx.listener(move |this, d: &CardDrag, _, cx| this.move_card(d.item.clone(), target.clone(), cx)))
                .child(row().gap(px(6.)).px(px(4.)).pb(px(4.)).child(div().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(name)).child(div().text_size(px(12.)).text_color(p.fg3).child(cards.len().to_string())));
            for (k, c) in cards.iter().enumerate() {
                let (icon, color) = match (c.kind, c.state.as_str()) {
                    (CardKind::PullRequest, "MERGED") => (IconName::GitMerge, p.t_blue),
                    (CardKind::PullRequest, _) => (IconName::GitPullRequest, if c.draft_pr { p.fg3 } else { p.st_done }),
                    (CardKind::DraftIssue, _) => (IconName::CircleDashed, p.fg3),
                    (_, "CLOSED") => (IconName::CircleCheck, p.t_blue),
                    _ => (IconName::CircleDot, p.st_done),
                };
                let url = c.url.clone();
                let drag = CardDrag { item: c.id.clone(), title: c.title.clone().into() };
                let wt = (c.kind == CardKind::Issue && c.state != "CLOSED").then(|| {
                    let name = integ::workspace_slug(&c.title);
                    let (n2, u2) = (name.clone(), c.url.clone());
                    icon_button_sized(SharedString::from(format!("pc-wt-{}", c.id)), IconName::GitBranch, t("int.create_worktree"), 22., 12., cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            let branch = cosmo_core::worktree_create::branch_from_name(&n2);
                            this.create_worktree(n2.clone(), branch, u2.clone(), cx);
                        }))
                        .into_any_element()
                });
                let meta = [if c.repo.is_empty() { String::new() } else { format!("{}#{}", c.repo, c.number) }, if c.draft_pr { t("git.draft_pr") } else { String::new() }].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
                column = column.child(
                    div()
                        .id(SharedString::from(format!("pcard-{ci}-{k}")))
                        .p(px(8.))
                        .rounded(px(6.))
                        .bg(p.sheet)
                        .border_1()
                        .border_color(p.line)
                        .cursor_pointer()
                        .hover(|s| s.border_color(p.line_strong))
                        .on_drag(drag, |d, _, _, cx| cx.new(|_| DragGhost(d.title.clone())))
                        .when(!url.is_empty(), |d| d.on_click(move |_, _, cx| cx.open_url(&url)))
                        .child(
                            row()
                                .items_start()
                                .gap(px(6.))
                                .child(div().pt(px(2.)).child(ico(icon, 13., color)))
                                .child(col().flex_1().min_w_0().gap(px(2.)).child(div().text_size(px(12.)).line_height(px(17.)).text_color(p.fg).whitespace_normal().child(c.title.clone())).when(!meta.is_empty(), |d| d.child(div().text_size(px(11.)).text_color(p.fg3).truncate().child(meta))))
                                .children(wt),
                        ),
                );
            }
            cols.push(column.into_any_element());
        }
        div().id("board").size_full().overflow_x_scroll().child(row().h_full().items_start().gap(px(10.)).p(px(12.)).children(cols)).into_any_element()
    }

    fn reviews_list(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Some(ph) = Self::fetch_placeholder(&self.reviews, IconName::GitPullRequest, cx) {
            return ph;
        }
        let list = self.reviews.ready().map(Vec::as_slice).unwrap_or_default();
        if list.is_empty() {
            return empty(IconName::GitPullRequest, t("git.no_prs"), "", cx).into_any_element();
        }
        let p = pal(cx);
        let open = self.review.as_ref().map(|(n, _)| *n);
        let gitlab = self.other_forge().is_some_and(|r| r.forge == Forge::GitLab);
        div()
            .id("f-reviews")
            .size_full()
            .overflow_y_scroll()
            .children(list.iter().enumerate().map(|(i, r)| {
                let (tone, label) = review_state(r.state);
                let n = r.number;
                let meta = vec![
                    div().child(format!("{}{}", if gitlab { "!" } else { "#" }, r.number)).into_any_element(),
                    ref_chip(r.source.clone(), false, cx).into_any_element(),
                    tag(label, tone, cx).into_any_element(),
                    div().child(r.author.clone()).into_any_element(),
                    div().child(when(&r.updated)).into_any_element(),
                ];
                Self::list_row(("frev", i), open == Some(n), ico(IconName::GitPullRequest, 16., p.st_done).into_any_element(), r.title.clone(), meta, vec![], cx).on_click(cx.listener(move |this, _, _, cx| this.open_review(n, cx)))
            }))
            .into_any_element()
    }

    fn forge_issues_list(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.other_forge().is_some_and(|r| r.forge != Forge::GitLab) {
            return empty(IconName::CircleDot, t("int.forge_no_issues"), "", cx).into_any_element();
        }
        if let Some(ph) = Self::fetch_placeholder(&self.fissues, IconName::CircleDot, cx) {
            return ph;
        }
        let list = self.fissues.ready().map(Vec::as_slice).unwrap_or_default();
        if list.is_empty() {
            return empty(IconName::CircleDot, t("git.no_issues"), "", cx).into_any_element();
        }
        let p = pal(cx);
        let open = self.fissue.as_ref().map(|(n, _)| *n);
        div()
            .id("f-issues")
            .size_full()
            .overflow_y_scroll()
            .children(list.iter().enumerate().map(|(i, is)| {
                let n = is.number;
                let mut meta = vec![div().child(format!("#{n}")).into_any_element()];
                meta.extend(is.labels.iter().take(3).map(|l| tag(l.clone(), Tone::Neutral, cx).into_any_element()));
                meta.push(div().child(when(&is.updated)).into_any_element());
                Self::list_row(("fiss", i), open == Some(n), ico(IconName::CircleDot, 16., p.st_done).into_any_element(), is.title.clone(), meta, vec![], cx).on_click(cx.listener(move |this, _, _, cx| this.open_forge_issue(n, cx)))
            }))
            .into_any_element()
    }

    fn pipelines_list(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.other_forge().is_some_and(|r| r.forge != Forge::GitLab) {
            return empty(IconName::Play, t("int.forge_no_ci"), "", cx).into_any_element();
        }
        if let Some(ph) = Self::fetch_placeholder(&self.pipelines, IconName::Play, cx) {
            return ph;
        }
        let list = self.pipelines.ready().map(Vec::as_slice).unwrap_or_default();
        if list.is_empty() {
            return empty(IconName::Play, t("git.no_runs"), "", cx).into_any_element();
        }
        let open = self.pipeline.as_ref().map(|(n, _)| *n);
        div()
            .id("f-pipes")
            .size_full()
            .overflow_y_scroll()
            .children(list.iter().enumerate().map(|(i, pl)| {
                let id = pl.id;
                let sha: String = pl.sha.chars().take(8).collect();
                let meta = vec![div().child(format!("#{id}")).into_any_element(), ref_chip(pl.reference.clone(), false, cx).into_any_element(), div().font_family(crate::fonts::MONO).child(sha).into_any_element(), div().child(pl.source.clone()).into_any_element(), div().child(when(&pl.updated)).into_any_element()];
                Self::list_row(("fpipe", i), open == Some(id), check_icon(pl.state, cx), pl.status.clone(), meta, vec![], cx).on_click(cx.listener(move |this, _, _, cx| this.open_pipeline(id, cx)))
            }))
            .into_any_element()
    }

    // ---- detail panels ----------------------------------------------------------------

    fn panel(id: &'static str, header: AnyElement, body: Vec<AnyElement>, cx: &App) -> AnyElement {
        let p = pal(cx);
        col()
            .w(px(PANEL_W))
            .h_full()
            .flex_none()
            .border_l_1()
            .border_color(p.sheet_line)
            .child(col().flex_none().px(px(20.)).pt(px(16.)).pb(px(12.)).gap(px(8.)).border_b_1().border_color(p.sheet_line).child(header))
            .child(div().id(id).flex_1().min_h_0().overflow_y_scroll().child(col().px(px(20.)).py(px(12.)).gap(px(16.)).children(body)))
            .into_any_element()
    }

    fn panel_state<T>(f: &Fetch<T>, cx: &App) -> Option<AnyElement> {
        let frame = || col().w(px(PANEL_W)).h_full().flex_none().border_l_1().border_color(pal(cx).sheet_line);
        match f {
            Fetch::Idle | Fetch::Loading => Some(frame().p(px(20.)).child(busy(t("git.loading"), cx)).into_any_element()),
            Fetch::Failed(e) => Some(frame().child(empty(IconName::CircleAlert, e.clone(), "", cx)).into_any_element()),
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
                    .when(!url.is_empty(), |d| d.child(icon_button_sized("src-open", IconName::ExternalLink, t("git.open_browser"), 24., 13., cx).on_click(move |_, _, cx| cx.open_url(&url)))),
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

    fn notes(list: &[(String, String, String)], cx: &App) -> Option<AnyElement> {
        if list.is_empty() {
            return None;
        }
        let p = pal(cx);
        let mut c = col().gap(px(10.)).child(section_label(t("git.comments"), cx));
        for (author, ts, body) in &list[list.len().saturating_sub(30)..] {
            c = c.child(
                col()
                    .gap(px(6.))
                    .child(row().gap(px(8.)).text_size(px(12.)).child(person(author, 18., cx)).child(div().font_weight(FontWeight::MEDIUM).text_color(p.fg).child(author.clone())).child(div().text_color(p.fg3).child(when(ts))))
                    .children(Self::text_block(body, cx)),
            );
        }
        Some(c.into_any_element())
    }

    fn composer(&self, id: &'static str, on: impl Fn(&mut Self, String, &mut Context<Self>) + 'static, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        col()
            .gap(px(6.))
            .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.comment)))
            .child(row().child(div().flex_1()).child(btn(id, t("pr.comment"), Btn::Primary, true, cx).when(self.acting, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, window, cx| {
                if let Some(body) = this.take_comment(window, cx) {
                    on(this, body, cx);
                }
            }))))
            .into_any_element()
    }

    fn linear_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.lin_open.as_ref()?;
        if let Some(s) = Self::panel_state(f, cx) {
            return Some(s);
        }
        let d = f.ready()?;
        let is = &d.issue;
        let p = pal(cx);
        let mut meta = vec![div().font_family(crate::fonts::MONO).child(is.identifier.clone()).into_any_element()];
        if let Some(tm) = &is.team {
            meta.push(div().child(tm.name.clone()).into_any_element());
        }
        if let Some(pr) = &is.project {
            meta.push(div().child(pr.name.clone()).into_any_element());
        }
        // Status, assignee and priority menus (drawer fields).
        let issue_id = is.id.clone();
        let statuses = d
            .states
            .iter()
            .map(|s| {
                let (sid, iid) = (s.id.clone(), issue_id.clone());
                menu_item(SharedString::from(format!("ls-{}", s.id)), s.name.clone(), is.state.as_ref().is_some_and(|x| x.id == s.id), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let (sid, iid) = (sid.clone(), iid.clone());
                        this.linear_act(move |c| c.update(&iid, &linear::Change { state: Some(sid), ..Default::default() }).map(|_| ()), cx)
                    }))
                    .into_any_element()
            })
            .collect();
        let mut assignees = vec![{
            let iid = issue_id.clone();
            menu_item("la-none", t("int.unassigned"), is.assignee.is_none(), cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    let iid = iid.clone();
                    this.linear_act(move |c| c.update(&iid, &linear::Change { assignee: Some(None), ..Default::default() }).map(|_| ()), cx)
                }))
                .into_any_element()
        }];
        for m in &d.members {
            let (uid, iid) = (m.id.clone(), issue_id.clone());
            assignees.push(
                menu_item(SharedString::from(format!("la-{}", m.id)), m.display_name.clone(), is.assignee.as_ref().is_some_and(|a| a.id == m.id), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let (uid, iid) = (uid.clone(), iid.clone());
                        this.linear_act(move |c| c.update(&iid, &linear::Change { assignee: Some(Some(uid)), ..Default::default() }).map(|_| ()), cx)
                    }))
                    .into_any_element(),
            );
        }
        let priorities = [1u8, 2, 3, 4, 0]
            .into_iter()
            .map(|pr| {
                let iid = issue_id.clone();
                menu_item(SharedString::from(format!("lp-{pr}")), linear::priority_label(pr), is.priority == pr, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let iid = iid.clone();
                        this.linear_act(move |c| c.update(&iid, &linear::Change { priority: Some(pr), ..Default::default() }).map(|_| ()), cx)
                    }))
                    .into_any_element()
            })
            .collect();
        let fields = row()
            .flex_wrap()
            .gap(px(6.))
            .child(self.dropdown_menu(Menu::LinearStatus, if is.state_name().is_empty() { t("int.status") } else { is.state_name().to_string() }, statuses, 200., cx))
            .child(self.dropdown_menu(Menu::LinearAssignee, if is.assignee_name().is_empty() { t("int.unassigned") } else { is.assignee_name().to_string() }, assignees, 220., cx))
            .child(self.dropdown_menu(Menu::LinearPriority, linear::priority_label(is.priority).to_string(), priorities, 180., cx));
        let branch = linear::branch_name(is);
        let name = linear::workspace_name(is);
        let url = is.url.clone();
        let prompt = task_prompt(self.root.as_ref(), &url, 0, linear::task_prompt(d));
        let (b1, u1, b2) = (branch.clone(), url.clone(), branch.clone());
        let actions = row()
            .flex_wrap()
            .gap(px(6.))
            .child(btn("lin-start", t("git.start_task"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.start_task(prompt.clone(), cx))))
            .child(btn_icon("lin-wt", IconName::GitBranch, t("int.create_worktree"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.create_worktree(name.clone(), b1.clone(), u1.clone(), cx))))
            .child(icon_button_sized("lin-copy-branch", IconName::Copy, t("int.copy_branch"), 24., 13., cx).on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(b2.clone()))));
        let header = col()
            .gap(px(10.))
            .child(Self::title_block(&is.title, is.url.clone(), meta, cx))
            .child(fields)
            .child(row().gap(px(6.)).text_size(px(11.)).text_color(p.fg3).child(ico(IconName::GitBranch, 11., p.fg3)).child(div().font_family(crate::fonts::MONO).truncate().child(branch)))
            .child(actions)
            .into_any_element();
        let mut body: Vec<AnyElement> = vec![];
        body.extend(Self::text_block(&d.description, cx));
        let notes: Vec<(String, String, String)> = d.comments.iter().map(|c| (c.user.as_ref().map(|u| u.display_name.clone()).unwrap_or_default(), c.created_at.clone(), c.body.clone())).collect();
        body.extend(Self::notes(&notes, cx));
        let iid = issue_id.clone();
        body.push(self.composer(
            "lin-comment",
            move |this, text, cx| {
                let iid = iid.clone();
                this.linear_act(move |c| c.comment(&iid, &text), cx)
            },
            cx,
        ));
        Some(Self::panel("lin-detail", header, body, cx))
    }

    fn jira_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.jira_open.as_ref()?;
        if let Some(s) = Self::panel_state(f, cx) {
            return Some(s);
        }
        let (d, transitions, priorities) = f.ready()?;
        let is = &d.issue;
        let meta = vec![
            div().font_family(crate::fonts::MONO).child(is.key.clone()).into_any_element(),
            div().child(is.issue_type.clone()).into_any_element(),
            div().child(if is.assignee.is_empty() { t("int.unassigned") } else { is.assignee.clone() }).into_any_element(),
        ];
        let trans = transitions
            .iter()
            .map(|tr| {
                let id = tr.id.clone();
                let label = if tr.to.is_empty() || tr.to == tr.name { tr.name.clone() } else { format!("{} → {}", tr.name, tr.to) };
                menu_item(SharedString::from(format!("jt-{}", tr.id)), label, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        this.jira_act(move |c, k| c.transition(k, &id), cx)
                    }))
                    .into_any_element()
            })
            .collect();
        let prios = priorities
            .iter()
            .map(|name| {
                let n = name.clone();
                menu_item(SharedString::from(format!("jp-{name}")), name.clone(), *name == is.priority, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let n = n.clone();
                        this.jira_act(move |c, k| c.set_priority(k, &n), cx)
                    }))
                    .into_any_element()
            })
            .collect();
        let fields = row()
            .flex_wrap()
            .gap(px(6.))
            .child(self.dropdown_menu(Menu::JiraTransition, is.status.clone(), trans, 240., cx))
            .when(!priorities.is_empty(), |d| d.child(self.dropdown_menu(Menu::JiraPriority, if is.priority.is_empty() { t("int.priority") } else { is.priority.clone() }, prios, 180., cx)))
            .child(btn("jira-me", t("int.assign_me"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.jira_act(|c, k| c.assign_to_me(k), cx))));
        let name = jira::workspace_name(is);
        let branch = cosmo_core::worktree_create::branch_from_name(&name);
        let url = is.url.clone();
        let number = is.key.rsplit('-').next().and_then(|n| n.parse().ok()).unwrap_or(0);
        let prompt = task_prompt(self.root.as_ref(), &url, number, jira::task_prompt(d));
        let actions = row()
            .gap(px(6.))
            .child(btn("jira-start", t("git.start_task"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.start_task(prompt.clone(), cx))))
            .child(btn_icon("jira-wt", IconName::GitBranch, t("int.create_worktree"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.create_worktree(name.clone(), branch.clone(), url.clone(), cx))));
        let header = col().gap(px(10.)).child(Self::title_block(&is.summary, is.url.clone(), meta, cx)).child(fields).child(actions).into_any_element();
        let mut body: Vec<AnyElement> = vec![];
        body.extend(Self::text_block(&d.description, cx));
        let notes: Vec<(String, String, String)> = d.comments.iter().map(|c| (c.author.clone(), c.created.clone(), c.body.clone())).collect();
        body.extend(Self::notes(&notes, cx));
        body.push(self.composer("jira-comment", move |this, text, cx| this.jira_act(move |c, k| c.comment(k, &text), cx), cx));
        Some(Self::panel("jira-detail", header, body, cx))
    }

    fn checks_block(&self, checks: &[forge::Check], cx: &mut Context<Self>) -> Option<AnyElement> {
        if checks.is_empty() {
            return None;
        }
        let p = pal(cx);
        let gitlab = self.other_forge().is_some_and(|r| r.forge == Forge::GitLab);
        let mut c = col().gap(px(4.)).child(section_label(t("int.checks"), cx));
        for (i, ch) in checks.iter().enumerate() {
            let id = ch.id;
            let url = ch.url.clone();
            let label = if ch.stage.is_empty() { ch.name.clone() } else { format!("{} · {}", ch.stage, ch.name) };
            let open = self.trace.as_ref().is_some_and(|(j, _)| *j == id);
            c = c.child(
                div()
                    .id(("chk", i))
                    .h(px(28.))
                    .px(px(6.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .hover(|s| s.bg(p.hover))
                    .child(check_icon(ch.state, cx))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(p.fg).child(label))
                    .when(ch.bridge, |d| d.child(tag(t("int.child_pipeline"), Tone::Neutral, cx)))
                    .when(!url.is_empty(), |d| d.child(icon_button_sized(SharedString::from(format!("chk-open-{i}")), IconName::ExternalLink, t("git.open_browser"), 22., 12., cx).on_click(move |_, _, cx| cx.open_url(&url))))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        // GitLab jobs load their trace inline (Checks panel).
                        if gitlab && !ch_bridge(this, id) {
                            this.open_trace(id, cx);
                        }
                    })),
            );
            if open && let Some((_, f)) = &self.trace {
                c = c.child(match f {
                    Fetch::Ready(log) => div()
                        .id(("trace", i))
                        .max_h(px(320.))
                        .overflow_y_scroll()
                        .p(px(8.))
                        .rounded(px(6.))
                        .bg(p.bg_sunk)
                        .font_family(crate::fonts::MONO)
                        .text_size(px(11.))
                        .text_color(p.fg2)
                        .whitespace_normal()
                        .child(if log.trim().is_empty() { t("int.no_trace") } else { log.clone() })
                        .into_any_element(),
                    Fetch::Failed(e) => muted(e.clone(), cx).into_any_element(),
                    _ => busy(t("git.loading"), cx).into_any_element(),
                });
            }
        }
        Some(c.into_any_element())
    }

    fn review_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.review.as_ref()?;
        if let Some(s) = Self::panel_state(f, cx) {
            return Some(s);
        }
        let d = f.ready()?;
        let r = &d.review;
        let (tone, label) = review_state(r.state);
        let meta = vec![tag(label, tone, cx).into_any_element(), ref_chip(r.source.clone(), false, cx).into_any_element(), div().child("→").into_any_element(), ref_chip(r.target.clone(), false, cx).into_any_element(), div().child(r.author.clone()).into_any_element()];
        let gitlab = self.other_forge().is_some_and(|x| x.forge == Forge::GitLab);
        let n = r.number;
        let title = r.title.clone();
        let mut actions = row().gap(px(6.));
        if gitlab {
            if r.state == ReviewState::Draft {
                actions = actions.child(btn("mr-ready", t("int.mark_ready"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    let title = title.clone();
                    this.forge_act(move |c| c.mark_ready(n, &title), cx)
                })));
            }
            let open = matches!(r.state, ReviewState::Open | ReviewState::Draft);
            if r.state != ReviewState::Merged {
                actions = actions.child(btn("mr-close", t(if open { "pr.close" } else { "int.reopen" }), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.forge_act(move |c| c.set_review_open(n, !open), cx))));
            }
        }
        let header = col().gap(px(10.)).child(Self::title_block(&r.title, r.url.clone(), meta, cx)).child(actions).into_any_element();
        let mut body: Vec<AnyElement> = vec![];
        body.extend(Self::text_block(&d.body, cx));
        body.extend(self.checks_block(&d.checks, cx));
        let notes: Vec<(String, String, String)> = d.notes.iter().map(|x| (x.author.clone(), x.created.clone(), x.body.clone())).collect();
        body.extend(Self::notes(&notes, cx));
        body.push(self.composer("rev-comment", move |this, text, cx| this.forge_act(move |c| c.comment_review(n, &text), cx), cx));
        Some(Self::panel("rev-detail", header, body, cx))
    }

    fn forge_issue_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (_, f) = self.fissue.as_ref()?;
        if let Some(s) = Self::panel_state(f, cx) {
            return Some(s);
        }
        let d = f.ready()?;
        let is = &d.issue;
        let mut meta = vec![div().child(format!("#{}", is.number)).into_any_element(), tag(t(if is.open { "git.open" } else { "git.closed" }), if is.open { Tone::Ok } else { Tone::Neutral }, cx).into_any_element(), div().child(is.author.clone()).into_any_element()];
        meta.extend(is.labels.iter().take(4).map(|l| tag(l.clone(), Tone::Neutral, cx).into_any_element()));
        let n = is.number;
        let url = is.url.clone();
        let comments: Vec<(String, String)> = d.notes.iter().map(|x| (x.author.clone(), x.body.clone())).collect();
        let brief = integ::issue_prompt("GitLab", &format!("#{n}"), &is.title, &url, &d.body, &comments);
        let prompt = task_prompt(self.root.as_ref(), &url, n, brief);
        let name = integ::workspace_slug(&is.title);
        let branch = cosmo_core::worktree_create::branch_from_name(&name);
        let actions = row()
            .gap(px(6.))
            .child(btn("fi-start", t("git.start_task"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.start_task(prompt.clone(), cx))))
            .child(btn_icon("fi-wt", IconName::GitBranch, t("int.create_worktree"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.create_worktree(name.clone(), branch.clone(), url.clone(), cx))));
        let header = col().gap(px(10.)).child(Self::title_block(&is.title, is.url.clone(), meta, cx)).child(actions).into_any_element();
        let mut body: Vec<AnyElement> = vec![];
        body.extend(Self::text_block(&d.body, cx));
        let notes: Vec<(String, String, String)> = d.notes.iter().map(|x| (x.author.clone(), x.created.clone(), x.body.clone())).collect();
        body.extend(Self::notes(&notes, cx));
        body.push(self.composer("fi-comment", move |this, text, cx| this.forge_act(move |c| c.comment_issue(n, &text), cx), cx));
        Some(Self::panel("fi-detail", header, body, cx))
    }

    fn pipeline_panel(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (id, f) = self.pipeline.as_ref()?;
        if let Some(s) = Self::panel_state(f, cx) {
            return Some(s);
        }
        let jobs = f.ready()?;
        let pl = self.pipelines.ready().and_then(|l| l.iter().find(|p| p.id == *id)).cloned().unwrap_or_default();
        let header = Self::title_block(&tf("int.pipeline", &[("n", &id.to_string())]), pl.url.clone(), vec![ref_chip(pl.reference.clone(), false, cx).into_any_element(), div().child(pl.status.clone()).into_any_element()], cx);
        let body: Vec<AnyElement> = self.checks_block(jobs, cx).into_iter().collect();
        Some(Self::panel("pipe-detail", header, body, cx))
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

fn check_icon(s: CheckState, cx: &App) -> AnyElement {
    let p = pal(cx);
    match s {
        CheckState::Pass => ico(IconName::CircleCheck, 14., p.st_done),
        CheckState::Fail => ico(IconName::CircleX, 14., p.st_err),
        CheckState::Pending => ico(IconName::CircleDashed, 14., p.st_wait_text),
        CheckState::Skipped => ico(IconName::Minus, 14., p.fg3),
    }
    .into_any_element()
}

impl Render for Sources {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.sync(cx);
        let v = self.view(cx);
        let bar = self.source_bar(v, window, cx);
        if !self.takes_over(v, cx) {
            // Only the source bar, over the Git place's GitHub issues.
            return if v == GitView::Issues { div().w_full().flex_none().child(bar).into_any_element() } else { div().into_any_element() };
        }
        self.ensure_loaded(v, cx);
        let (body, panel): (AnyElement, Option<AnyElement>) = match (v, self.source) {
            (GitView::Issues, Source::Linear) if self.all.get(Provider::Linear).is_none() => (self.not_connected(Provider::Linear, cx), None),
            (GitView::Issues, Source::Jira) if self.all.get(Provider::Jira).is_none() => (self.not_connected(Provider::Jira, cx), None),
            (GitView::Issues, Source::Linear) => (self.linear_list(cx), self.linear_panel(cx)),
            (GitView::Issues, Source::Jira) => (self.jira_list(cx), self.jira_panel(cx)),
            (GitView::Issues, Source::Projects) => (self.board_view(cx), None),
            (GitView::Issues, Source::Repo) => (self.forge_issues_list(cx), self.forge_issue_panel(cx)),
            (GitView::Pulls, _) => (self.reviews_list(cx), self.review_panel(cx)),
            (GitView::Ci, _) => (self.pipelines_list(cx), self.pipeline_panel(cx)),
            _ => (div().into_any_element(), None),
        };
        let needs_connect = matches!(self.reviews, Fetch::Failed(_)) && v == GitView::Pulls && self.other_forge().and_then(|r| r.forge.provider()).is_some_and(|p| self.all.get(p).is_none());
        let connect_hint = needs_connect.then(|| {
            let p = pal(cx);
            row()
                .px(px(20.))
                .py(px(8.))
                .gap(px(8.))
                .border_b_1()
                .border_color(p.sheet_line)
                .child(div().flex_1().text_size(px(12.)).text_color(p.fg3).child(t("int.forge_connect_hint")))
                .child(btn("src-forge-connect", t("int.open_integrations"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.open_settings(cx))))
        });
        let form = if v == GitView::Issues { self.new_issue_form(window, cx) } else { None };
        col()
            .size_full()
            .child(bar)
            .child(row().flex_1().min_h_0().items_start().child(col().flex_1().min_w_0().h_full().children(connect_hint).children(form).child(div().flex_1().min_h_0().child(body))).children(panel))
            .into_any_element()
    }
}
