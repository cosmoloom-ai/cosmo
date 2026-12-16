//! Agents › History and Usage.
//!
//! History is the "Agent Session History": every conversation Claude
//! Code and Codex keep on disk (not only Cosmo's own sessions), newest
//! first, with the header count ("12 shown · 47 recent"), a filter over
//! title, folder, branch, model and prompts, scope This workspace / All,
//! an agent filter, and "Search inside sessions" (full text over the user's
//! and the agent's turns). A row opens its details: the first and latest
//! prompt, and Resume (a Cosmo session that resumes the agent's own
//! conversation in its folder), Copy resume command, Copy session ID and
//! Show log.
//!
//! Usage is the usage tracking and Stats: each provider's rate-limit
//! windows from its own local records (Codex's `rate_limits`, Claude's
//! limit line) with the 80 % warning, and tokens per day and per model with
//! an estimated cost from a local price table.

//!
//! Drawn by the UI scripts `ui/surfaces/history.js` (from the `history`
//! topic: the list can be long) and `ui/surfaces/usage.js` (props); these
//! entities are their controllers. The filter field is the script's: its
//! text comes back with `query`.

use super::natives::{self, on};
use crate::jsui::{self, bridge};
use crate::state::{AppState, Place};
use crate::ui::*;
use cosmo_core::model::ago;
use cosmo_core::session::history::{self, HistoryAgent, Roots, SearchHit, SearchOptions, SessionSummary};
use cosmo_core::session::{limits, stats};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

/// Days of history listed, and how many sessions at most.
const HISTORY_DAYS: i64 = 90;
const HISTORY_LIMIT: usize = 500;
/// Days the stats cover.
const STATS_DAYS: i64 = 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scope {
    Workspace,
    All,
}

pub struct HistoryView {
    state: Entity<AppState>,
    /// The filter field's text (the script's field).
    query: String,
    sessions: Option<Vec<SessionSummary>>,
    hits: Option<Vec<SearchHit>>,
    searching: bool,
    /// Counts the searches started and the changes that make a running
    /// one's hits stale (the query, the scope): only the latest is shown.
    search_n: u64,
    inside: bool,
    scope: Scope,
    agent: Option<HistoryAgent>,
    open: Option<PathBuf>,
}

#[derive(Serialize)]
struct Detail {
    first: String,
    last: Option<String>,
    cwd: String,
    can_resume: bool,
    has_dir: bool,
}

#[derive(Serialize)]
struct HistRow {
    path: PathBuf,
    title: String,
    sub: String,
    ago: String,
    agent: String,
    open: bool,
    detail: Option<Detail>,
}

/// The `history` topic.
#[derive(Serialize)]
struct HistorySnap {
    loading: bool,
    inside: bool,
    all: bool,
    agent: Option<&'static str>,
    count: String,
    press_enter: bool,
    hits: bool,
    rows: Vec<HistRow>,
}

#[derive(Deserialize)]
struct Query {
    text: String,
}

#[derive(Deserialize)]
struct All {
    all: bool,
}

#[derive(Deserialize)]
struct AgentArg {
    agent: Option<String>,
}

#[derive(Deserialize)]
struct PathArg {
    path: PathBuf,
}

#[derive(Deserialize)]
struct CopyArg {
    what: String,
    path: PathBuf,
}

impl HistoryView {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let weak = cx.weak_entity();
        bridge::topic(cx, "history", move |cx| weak.upgrade().map(|v| v.read(cx).snapshot(cx)));
        let me = cx.weak_entity();
        cx.defer(move |cx| {
            if let Some(this) = me.upgrade() {
                bridge::watch(cx, "history", &this);
            }
        });
        let mut this = Self { state, query: String::new(), sessions: None, hits: None, searching: false, search_n: 0, inside: false, scope: Scope::Workspace, agent: None, open: None };
        this.reload(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        let job = blocking(cx, || history::scan(&Roots::user(), HISTORY_DAYS, HISTORY_LIMIT));
        cx.spawn(async move |this, cx| {
            let list = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.sessions = Some(list);
                cx.notify();
            });
        })
        .detach();
    }

    fn folder(&self, cx: &App) -> Option<PathBuf> {
        match self.scope {
            Scope::Workspace => self.state.read(cx).ws.as_ref().map(|w| w.root.clone()),
            Scope::All => None,
        }
    }

    /// The hits shown are no longer the query's: drop them, and any search
    /// still running.
    fn clear_hits(&mut self) {
        self.hits = None;
        self.searching = false;
        self.search_n += 1;
    }

    /// Full-text search inside the sessions (Enter, with the switch on).
    fn run_search(&mut self, cx: &mut Context<Self>) {
        self.clear_hits();
        let q = self.query.trim().to_string();
        if q.is_empty() {
            cx.notify();
            return;
        }
        let opts = SearchOptions { agent: self.agent, folder: self.folder(cx), limit: 100, ..Default::default() };
        self.searching = true;
        let n = self.search_n;
        let job = blocking(cx, move || history::search(&Roots::user(), &q, &opts));
        cx.spawn(async move |this, cx| {
            let hits = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                // A slower, older search does not replace a newer one's hits.
                if this.search_n != n {
                    return;
                }
                this.hits = Some(hits);
                this.searching = false;
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    fn resume(&mut self, s: &SessionSummary, cx: &mut Context<Self>) {
        let Some(agent) = s.agent else { return };
        let (id, path, cwd, title) = (s.id.clone(), s.path.clone(), PathBuf::from(&s.cwd), s.title.clone());
        self.state.update(cx, |st, cx| {
            let res = match st.orch.as_mut() {
                Some(o) => o.start_resumed(agent.kind(), &id, path, cwd, &title),
                None => Err(anyhow::anyhow!("no workspace")),
            };
            match res {
                Ok(run) => {
                    st.selected_run = Some(run);
                    st.place = Place::Agents;
                }
                Err(e) => st.toast(format!("{e}"), true),
            }
            st.changed();
            cx.notify();
        });
    }

    fn copy(&mut self, text: String, cx: &mut Context<Self>) {
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        self.state.update(cx, |s, _| s.toast(t("chat.copied"), false));
        cx.notify();
    }

    fn find(&self, path: &PathBuf) -> Option<SessionSummary> {
        let in_hits = self.hits.as_ref().and_then(|h| h.iter().find(|h| &h.session.path == path).map(|h| h.session.clone()));
        in_hits.or_else(|| self.sessions.as_ref()?.iter().find(|s| &s.path == path).cloned())
    }

    fn row(&self, s: &SessionSummary, snippet: Option<String>) -> HistRow {
        let open = self.open.as_ref() == Some(&s.path);
        let kind = s.agent.map(|a| a.kind()).unwrap_or(cosmo_core::providers::AgentKind::CLAUDE_CODE);
        let folder = std::path::Path::new(&s.cwd).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| s.cwd.clone());
        let mut meta = vec![folder];
        if let Some(b) = &s.branch {
            meta.push(b.clone());
        }
        if let Some(m) = &s.model {
            meta.push(crate::agents::pretty_model(m));
        }
        if s.subagents > 0 {
            meta.push(tf("history.subagents", &[("n", &s.subagents.to_string())]));
        }
        let detail = open.then(|| Detail {
            first: cosmo_core::session::clip(&s.first_prompt, 600),
            last: (s.last_prompt != s.first_prompt).then(|| cosmo_core::session::clip(&s.last_prompt, 600)),
            cwd: s.cwd.clone(),
            can_resume: s.agent.is_some() && std::path::Path::new(&s.cwd).is_dir(),
            has_dir: s.path.parent().is_some(),
        });
        HistRow { path: s.path.clone(), title: s.title.clone(), sub: snippet.unwrap_or_else(|| meta.join(" \u{b7} ")), ago: ago(s.updated), agent: kind.id().to_string(), open, detail }
    }

    fn snapshot(&self, cx: &App) -> HistorySnap {
        let q = self.query.trim().to_string();
        let folder = self.folder(cx);
        // Read in place: the list is up to `HISTORY_LIMIT` sessions.
        let all: &[SessionSummary] = self.sessions.as_deref().unwrap_or_default();
        let in_scope: Vec<&SessionSummary> = all.iter().filter(|s| folder.as_ref().is_none_or(|f| s.inside(f)) && self.agent.is_none_or(|a| s.agent == Some(a))).collect();
        let shown: Vec<&SessionSummary> = in_scope.iter().copied().filter(|s| q.is_empty() || self.inside || s.matches(&q)).collect();
        let hits = self.hits.as_ref().filter(|_| self.inside);
        let rows = match hits {
            Some(hits) => hits.iter().map(|h: &SearchHit| self.row(&h.session, Some(format!("{}{} ({})", if h.user { "\u{203a} " } else { "" }, h.snippet, h.count)))).collect(),
            None => shown.iter().take(200).map(|s| self.row(s, None)).collect(),
        };
        HistorySnap {
            loading: self.sessions.is_none() || self.searching,
            inside: self.inside,
            all: self.scope == Scope::All,
            agent: self.agent.map(|a| a.id()),
            count: tf("history.count", &[("shown", &shown.len().to_string()), ("total", &all.len().to_string())]),
            press_enter: self.inside && !q.is_empty() && self.hits.is_none() && !self.searching,
            hits: hits.is_some(),
            rows,
        }
    }

    fn open_log(path: &std::path::Path, cx: &mut App) {
        if let Some(dir) = path.parent() {
            cx.open_url(&format!("file:///{}", dir.display().to_string().replace('\\', "/").trim_start_matches('/')));
        }
    }
}

impl Render for HistoryView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        jsui::surface("history", "history")
            .on("query", on(&me, |this, p: Query, _, cx| {
                this.query = p.text;
                this.clear_hits();
                cx.notify();
            }))
            .on("search", on(&me, |this, _: Value, _, cx| {
                if this.inside {
                    this.run_search(cx);
                }
            }))
            .on("inside", on(&me, |this, _: Value, _, cx| {
                this.inside = !this.inside;
                this.clear_hits();
                cx.notify();
            }))
            .on("reload", on(&me, |this, _: Value, _, cx| this.reload(cx)))
            .on("scope", on(&me, |this, p: All, _, cx| {
                this.scope = if p.all { Scope::All } else { Scope::Workspace };
                this.clear_hits();
                cx.notify();
            }))
            .on("agent", on(&me, |this, p: AgentArg, _, cx| {
                this.agent = p.agent.as_deref().and_then(HistoryAgent::parse);
                this.clear_hits();
                cx.notify();
            }))
            .on("toggle", on(&me, |this, p: PathArg, _, cx| {
                this.open = if this.open.as_ref() == Some(&p.path) { None } else { Some(p.path) };
                cx.notify();
            }))
            .on("resume", on(&me, |this, p: PathArg, _, cx| {
                if let Some(s) = this.find(&p.path) {
                    this.resume(&s, cx);
                }
            }))
            .on("copy", on(&me, |this, p: CopyArg, _, cx| {
                if let Some(s) = this.find(&p.path) {
                    let text = match p.what.as_str() {
                        "command" => s.resume_command(),
                        "id" => s.id.clone(),
                        _ => s.first_prompt.clone(),
                    };
                    this.copy(text, cx);
                }
            }))
            .on("log", on(&me, |_, p: PathArg, _, cx| Self::open_log(&p.path, cx)))
    }
}

/// Agents › Usage: rate-limit windows and token stats.
pub struct UsageView {
    limits: Option<Vec<limits::RateLimits>>,
    stats: Option<stats::Stats>,
}

impl UsageView {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let mut this = Self { limits: None, stats: None };
        this.reload(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.limits = None;
        self.stats = None;
        let job = blocking(cx, || {
            let roots = Roots::user();
            let lim = limits::collect(&limits::Roots { claude_projects: roots.claude_projects.clone(), codex_sessions: roots.codex_sessions.clone() });
            (lim, stats::collect(&roots, STATS_DAYS))
        });
        cx.spawn(async move |this, cx| {
            if let Some((lim, st)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.limits = Some(lim);
                    this.stats = Some(st);
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }
}

fn tokens(n: u64) -> String {
    match n {
        0..=999 => n.to_string(),
        1000..=999_999 => format!("{:.1}k", n as f64 / 1e3),
        1_000_000..=999_999_999 => format!("{:.1}M", n as f64 / 1e6),
        _ => format!("{:.2}B", n as f64 / 1e9),
    }
}

#[derive(Serialize)]
struct WindowSnap {
    label: String,
    used: f32,
    resets: Option<String>,
}

#[derive(Serialize)]
struct LimitSnap {
    agent: String,
    label: String,
    warn: bool,
    seen: String,
    windows: Vec<WindowSnap>,
    limit: Option<String>,
}

#[derive(Serialize)]
struct DaySnap {
    label: String,
    total: u64,
    claude: u64,
    codex: u64,
    tip: String,
}

#[derive(Serialize)]
struct ModelSnap {
    agent: String,
    model: String,
    tokens: String,
    cost: String,
}

#[derive(Serialize)]
struct StatsSnap {
    tokens: String,
    cost: String,
    cost_note: String,
    chart: Vec<DaySnap>,
    models: Vec<ModelSnap>,
}

#[derive(Serialize)]
struct UsageProps {
    days: i64,
    limits: Option<Vec<LimitSnap>>,
    stats: Option<StatsSnap>,
}

impl UsageView {
    fn props(&self) -> UsageProps {
        let limits = self.limits.as_ref().map(|l| {
            l.iter()
                .map(|rl| {
                    let kind = HistoryAgent::parse(&rl.provider).map(|a| a.kind()).unwrap_or(cosmo_core::providers::AgentKind::CLAUDE_CODE);
                    LimitSnap {
                        agent: kind.id().to_string(),
                        label: kind.label().to_string(),
                        warn: rl.max_used() >= 80.,
                        seen: tf("usage.seen", &[("when", &ago(rl.seen_at))]),
                        windows: rl
                            .windows
                            .iter()
                            .map(|w| WindowSnap { label: format!("{} \u{b7} {:.0}%", w.label, w.used_percent), used: w.used_percent as f32, resets: w.resets_at.map(|at| tf("usage.resets", &[("time", &limits::clock(at))])) })
                            .collect(),
                        limit: rl.limit.as_ref().map(|limit| match limit.resets_at {
                            Some(at) => tf("usage.limit_hit_resets", &[("time", &limits::clock(at))]),
                            None => t("usage.limit_hit"),
                        }),
                    }
                })
                .collect()
        });
        let stats = self.stats.as_ref().map(|st| {
            let (cost, partial) = st.total_cost();
            // Tokens per day (both agents), the last two weeks.
            let mut days: Vec<(String, u64, u64)> = Vec::new();
            for d in &st.days {
                let slot = match days.iter_mut().position(|(k, _, _)| *k == d.day) {
                    Some(i) => &mut days[i],
                    None => {
                        days.push((d.day.clone(), 0, 0));
                        days.last_mut().expect("just pushed")
                    }
                };
                match d.agent {
                    HistoryAgent::Claude => slot.1 += d.tokens.total(),
                    HistoryAgent::Codex => slot.2 += d.tokens.total(),
                }
            }
            let recent: Vec<(String, u64, u64)> = days.into_iter().rev().take(14).collect::<Vec<_>>().into_iter().rev().collect();
            StatsSnap {
                tokens: tokens(st.total_tokens()),
                cost: format!("${cost:.2}"),
                cost_note: t(if partial { "usage.cost_partial" } else { "usage.cost_note" }),
                chart: recent
                    .into_iter()
                    .map(|(day, claude, codex)| DaySnap {
                        label: day.get(5..).unwrap_or(&day).to_string(),
                        tip: format!("{day}: {} (Claude Code {}, Codex {})", tokens(claude + codex), tokens(claude), tokens(codex)),
                        total: claude + codex,
                        claude,
                        codex,
                    })
                    .collect(),
                models: st
                    .models
                    .iter()
                    .map(|m| ModelSnap { agent: m.agent.kind().id().to_string(), model: m.model.clone(), tokens: tokens(m.tokens.total()), cost: m.cost.map(|c| format!("${c:.2}")).unwrap_or_else(|| t("usage.unpriced")) })
                    .collect(),
            }
        });
        UsageProps { days: STATS_DAYS, limits, stats }
    }
}

impl Render for UsageView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        jsui::surface("usage", "usage").props(self.props()).on("reload", on(&me, |this, _: Value, _, cx| this.reload(cx)))
    }
}
