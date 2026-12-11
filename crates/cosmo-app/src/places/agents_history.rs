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

use crate::state::{AppState, Place};
use crate::theme::{alpha, pal};
use crate::ui::*;
use cosmo_core::model::ago;
use cosmo_core::session::history::{self, HistoryAgent, Roots, SearchHit, SearchOptions, SessionSummary};
use cosmo_core::session::{limits, stats};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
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
    search: Entity<InputState>,
    sessions: Option<Vec<SessionSummary>>,
    hits: Option<Vec<SearchHit>>,
    searching: bool,
    inside: bool,
    scope: Scope,
    agent: Option<HistoryAgent>,
    open: Option<PathBuf>,
    _subs: Vec<Subscription>,
}

impl HistoryView {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("history.filter")));
        let subs = vec![cx.subscribe_in(&search, window, |this: &mut Self, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::Change => {
                this.hits = None;
                cx.notify();
            }
            InputEvent::PressEnter { .. } if this.inside => this.run_search(cx),
            _ => {}
        })];
        let mut this = Self { state, search, sessions: None, hits: None, searching: false, inside: false, scope: Scope::Workspace, agent: None, open: None, _subs: subs };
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

    /// Full-text search inside the sessions (Enter, with the switch on).
    fn run_search(&mut self, cx: &mut Context<Self>) {
        let q = self.search.read(cx).value().trim().to_string();
        if q.is_empty() {
            self.hits = None;
            cx.notify();
            return;
        }
        let opts = SearchOptions { agent: self.agent, folder: self.folder(cx), limit: 100, ..Default::default() };
        self.searching = true;
        let job = blocking(cx, move || history::search(&Roots::user(), &q, &opts));
        cx.spawn(async move |this, cx| {
            let hits = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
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

    fn row(&self, i: usize, s: &SessionSummary, snippet: Option<&str>, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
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
        let path = s.path.clone();
        let head = div()
            .id(("hist", i))
            .h(px(44.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .cursor_pointer()
            .hover(|st| st.bg(p.hover))
            .when(open, |d| d.bg(p.active))
            .child(div().size(px(20.)).flex_none().flex().items_center().justify_center().child(agent_glyph(kind, 16., cx)))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(px(13.)).text_color(p.fg).child(s.title.clone()))
                    .child(div().truncate().text_size(px(12.)).text_color(p.fg3).child(snippet.map(str::to_string).unwrap_or_else(|| meta.join(" \u{b7} ")))),
            )
            .child(div().w(px(52.)).flex_none().text_right().text_size(px(12.)).text_color(p.fg3).child(ago(s.updated)))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.open = if this.open.as_ref() == Some(&path) { None } else { Some(path.clone()) };
                cx.notify();
            }));
        if !open {
            return head.into_any_element();
        }
        let s2 = s.clone();
        let (cmd, sid, first) = (s.resume_command(), s.id.clone(), s.first_prompt.clone());
        let dir = s.path.parent().map(|d| d.to_path_buf());
        let can_resume = s.agent.is_some() && std::path::Path::new(&s.cwd).is_dir();
        let prompt = |label: String, text: String, cx: &App| {
            col()
                .gap(px(2.))
                .child(div().text_size(px(11.)).text_color(p.fg3).child(label))
                .child(div().text_size(px(12.)).line_height(px(18.)).text_color(p.fg2).whitespace_normal().child(selectable(SharedString::from(text.clone()), cosmo_core::session::clip(&text, 600), cx)))
        };
        col()
            .child(head)
            .child(
                col()
                    .ml(px(44.))
                    .mr(px(12.))
                    .mb(px(8.))
                    .gap(px(8.))
                    .child(prompt(t("history.first_prompt"), s.first_prompt.clone(), cx))
                    .when(s.last_prompt != s.first_prompt, |d| d.child(prompt(t("history.last_prompt"), s.last_prompt.clone(), cx)))
                    .child(div().text_size(px(11.)).text_color(p.fg3).child(s.cwd.clone()))
                    .child(
                        row()
                            .gap(px(6.))
                            .when(can_resume, |d| {
                                d.child(btn_icon(("h-resume", i), IconName::Play, t("history.resume"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.resume(&s2, cx))))
                            })
                            .child(btn_icon(("h-cmd", i), IconName::SquareTerminal, t("history.copy_command"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.copy(cmd.clone(), cx))))
                            .child(btn_icon(("h-id", i), IconName::Copy, t("history.copy_id"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.copy(sid.clone(), cx))))
                            .child(btn_icon(("h-first", i), IconName::TextQuote, t("history.copy_prompt"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.copy(first.clone(), cx))))
                            .when_some(dir, |d, dir| d.child(btn_icon(("h-log", i), IconName::FolderOpen, t("history.show_log"), Btn::Ghost, true, cx).on_click(move |_, _, cx| cx.open_url(&format!("file:///{}", dir.display().to_string().replace('\\', "/").trim_start_matches('/')))))),
                    ),
            )
            .into_any_element()
    }
}

impl Render for HistoryView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let q = self.search.read(cx).value().trim().to_string();
        let folder = self.folder(cx);
        let all = self.sessions.clone().unwrap_or_default();
        let in_scope: Vec<&SessionSummary> = all.iter().filter(|s| folder.as_ref().is_none_or(|f| s.inside(f)) && self.agent.is_none_or(|a| s.agent == Some(a))).collect();
        let shown: Vec<&SessionSummary> = in_scope.iter().copied().filter(|s| q.is_empty() || self.inside || s.matches(&q)).collect();
        let scope_seg = |id: &'static str, key: &str, which: Scope, cx: &mut Context<Self>| {
            seg(id, t(key), self.scope == which, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.scope = which;
                this.hits = None;
                cx.notify();
            }))
        };
        let agent_seg = |id: &'static str, label: String, which: Option<HistoryAgent>, cx: &mut Context<Self>| {
            seg(id, label, self.agent == which, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.agent = which;
                this.hits = None;
                cx.notify();
            }))
        };
        let focused = is_focused(&self.search, window, cx);
        let inside = self.inside;
        let controls = col()
            .gap(px(8.))
            .px(px(12.))
            .pb(px(8.))
            .child(
                row()
                    .gap(px(8.))
                    .child(div().flex_1().min_w_0().child(text_field(&self.search, focused, cx)))
                    .child(
                        row()
                            .id("h-inside")
                            .gap(px(6.))
                            .cursor_pointer()
                            .text_size(px(12.))
                            .text_color(p.fg2)
                            .child(switch("h-inside-sw", inside, cx))
                            .child(t("history.inside"))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.inside = !this.inside;
                                this.hits = None;
                                cx.notify();
                            })),
                    )
                    .child(icon_button_sized("h-reload", IconName::RefreshCw, t("history.reload"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.reload(cx)))),
            )
            .child(
                row()
                    .gap(px(8.))
                    .child(segmented(cx).child(scope_seg("h-ws", "history.scope_workspace", Scope::Workspace, cx)).child(scope_seg("h-all", "history.scope_all", Scope::All, cx)))
                    .child(
                        segmented(cx)
                            .child(agent_seg("h-any", t("history.all_agents"), None, cx))
                            .child(agent_seg("h-claude", "Claude Code".into(), Some(HistoryAgent::Claude), cx))
                            .child(agent_seg("h-codex", "Codex".into(), Some(HistoryAgent::Codex), cx)),
                    )
                    .child(div().flex_1())
                    .child(div().text_size(px(12.)).text_color(p.fg3).child(tf("history.count", &[("shown", &shown.len().to_string()), ("total", &all.len().to_string())]))),
            )
            .when(inside && !q.is_empty() && self.hits.is_none() && !self.searching, |d| d.child(div().text_size(px(12.)).text_color(p.fg3).child(t("history.press_enter"))));
        let mut list = col().w_full().gap(px(2.));
        if self.sessions.is_none() || self.searching {
            list = list.child(div().p(px(12.)).child(busy(t("history.loading"), cx)));
        } else if let Some(hits) = self.hits.as_ref().filter(|_| inside) {
            if hits.is_empty() {
                list = list.child(div().p(px(12.)).text_size(px(13.)).text_color(p.fg3).child(t("history.no_hits")));
            }
            for (i, h) in hits.iter().enumerate() {
                let snippet = format!("{}{} ({})", if h.user { "\u{203a} " } else { "" }, h.snippet, h.count);
                list = list.child(self.row(i, &h.session, Some(&snippet), cx));
            }
        } else {
            if shown.is_empty() {
                list = list.child(div().p(px(12.)).text_size(px(13.)).text_color(p.fg3).child(t("history.none")));
            }
            for (i, s) in shown.into_iter().take(200).enumerate() {
                list = list.child(self.row(i, s, None, cx));
            }
        }
        col()
            .size_full()
            .child(col().w_full().max_w(px(880.)).mx_auto().pt(px(16.)).px(px(16.)).child(controls))
            .child(scroll("hist-list").flex_1().min_h_0().w_full().child(col().w_full().max_w(px(880.)).mx_auto().px(px(16.)).pb(px(16.)).child(list)))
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

fn bar(fraction: f32, color: Hsla, cx: &App) -> Div {
    let p = pal(cx);
    div().h(px(6.)).w_full().rounded_full().bg(alpha(p.fg4, 0.25)).child(div().h_full().rounded_full().bg(color).w(relative(fraction.clamp(0., 1.))))
}

impl Render for UsageView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let mut body = col().w_full().max_w(px(880.)).mx_auto().p(px(16.)).gap(px(16.));
        body = body.child(
            row()
                .gap(px(8.))
                .child(div().flex_1().child(section_label(t("usage.limits"), cx)))
                .child(icon_button_sized("u-reload", IconName::RefreshCw, t("history.reload"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.reload(cx)))),
        );
        match &self.limits {
            None => body = body.child(busy(t("history.loading"), cx)),
            Some(l) if l.is_empty() => body = body.child(div().text_size(px(13.)).text_color(p.fg3).child(t("usage.no_limits"))),
            Some(l) => {
                for rl in l {
                    let kind = HistoryAgent::parse(&rl.provider).map(|a| a.kind()).unwrap_or(cosmo_core::providers::AgentKind::CLAUDE_CODE);
                    let warn = rl.max_used() >= 80.;
                    let mut card_body = col()
                        .gap(px(8.))
                        .child(
                            row()
                                .gap(px(8.))
                                .child(agent_glyph(kind, 16., cx))
                                .child(div().flex_1().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(kind.label()))
                                .when(warn, |d| d.child(tag(t("usage.warning"), Tone::Err, cx)))
                                .child(div().text_size(px(11.)).text_color(p.fg3).child(tf("usage.seen", &[("when", &ago(rl.seen_at))]))),
                        );
                    for w in &rl.windows {
                        let color = if w.used_percent >= 90. { p.st_err } else if w.used_percent >= 80. { p.st_wait } else { p.accent };
                        card_body = card_body.child(
                            col()
                                .gap(px(4.))
                                .child(
                                    row()
                                        .text_size(px(12.))
                                        .text_color(p.fg2)
                                        .child(div().flex_1().child(format!("{} \u{b7} {:.0}%", w.label, w.used_percent)))
                                        .when_some(w.resets_at, |d, at| d.child(div().text_color(p.fg3).child(tf("usage.resets", &[("time", &limits::clock(at))])))),
                                )
                                .child(bar((w.used_percent / 100.) as f32, color, cx)),
                        );
                    }
                    if let Some(limit) = &rl.limit {
                        let text = match limit.resets_at {
                            Some(at) => tf("usage.limit_hit_resets", &[("time", &limits::clock(at))]),
                            None => t("usage.limit_hit"),
                        };
                        card_body = card_body.child(row().gap(px(6.)).text_size(px(12.)).text_color(p.st_wait_text).child(ico(IconName::Hourglass, 12., p.st_wait_text)).child(text));
                    }
                    body = body.child(card(cx).p(px(12.)).child(card_body));
                }
            }
        }
        body = body.child(section_label(tf("usage.stats", &[("days", &STATS_DAYS.to_string())]), cx));
        match &self.stats {
            None => body = body.child(busy(t("history.loading"), cx)),
            Some(st) if st.models.is_empty() => body = body.child(div().text_size(px(13.)).text_color(p.fg3).child(t("usage.no_stats"))),
            Some(st) => {
                let (cost, partial) = st.total_cost();
                body = body.child(
                    row()
                        .gap(px(24.))
                        .child(col().child(div().text_size(px(11.)).text_color(p.fg3).child(t("usage.tokens"))).child(div().text_size(px(20.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(tokens(st.total_tokens()))))
                        .child(
                            col()
                                .child(div().text_size(px(11.)).text_color(p.fg3).child(t("usage.cost")))
                                .child(div().text_size(px(20.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(format!("${cost:.2}")))
                                .child(div().text_size(px(11.)).text_color(p.fg3).child(t(if partial { "usage.cost_partial" } else { "usage.cost_note" }))),
                        ),
                );
                // Tokens per day (both agents), the last two weeks.
                let mut days: Vec<(String, u64, u64)> = Vec::new();
                for d in &st.days {
                    let slot = match days.iter_mut().find(|(k, _, _)| *k == d.day) {
                        Some(s) => s,
                        None => {
                            days.push((d.day.clone(), 0, 0));
                            days.last_mut().unwrap()
                        }
                    };
                    match d.agent {
                        HistoryAgent::Claude => slot.1 += d.tokens.total(),
                        HistoryAgent::Codex => slot.2 += d.tokens.total(),
                    }
                }
                let recent: Vec<(String, u64, u64)> = days.into_iter().rev().take(14).collect::<Vec<_>>().into_iter().rev().collect();
                let max = recent.iter().map(|(_, a, b)| a + b).max().unwrap_or(1).max(1);
                let chart = row().h(px(120.)).items_end().gap(px(6.)).children(recent.iter().enumerate().map(|(i, (day, claude, codex))| {
                    let total = claude + codex;
                    let h = 100. * total as f32 / max as f32;
                    let tip = format!("{day}: {} (Claude Code {}, Codex {})", tokens(total), tokens(*claude), tokens(*codex));
                    col()
                        .id(("day", i))
                        .flex_1()
                        .items_center()
                        .gap(px(4.))
                        .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
                        .child(
                            col()
                                .w_full()
                                .h(px(h.max(2.)))
                                .rounded(px(3.))
                                .overflow_hidden()
                                .child(div().w_full().flex_grow(*codex as f32).bg(alpha(p.accent, 0.45)))
                                .child(div().w_full().flex_grow(*claude as f32).bg(p.accent)),
                        )
                        .child(div().text_size(px(10.)).text_color(p.fg4).child(day.get(5..).unwrap_or(day).to_string()))
                }));
                body = body.child(card(cx).p(px(12.)).child(chart));
                let mut table = col().gap(px(2.));
                for (i, m) in st.models.iter().enumerate() {
                    table = table.child(
                        row()
                            .id(("model", i))
                            .h(px(32.))
                            .px(px(8.))
                            .gap(px(12.))
                            .text_size(px(12.))
                            .child(agent_glyph(m.agent.kind(), 14., cx))
                            .child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_color(p.fg).child(m.model.clone()))
                            .child(div().w(px(80.)).text_right().text_color(p.fg2).child(tokens(m.tokens.total())))
                            .child(div().w(px(80.)).text_right().text_color(p.fg2).child(m.cost.map(|c| format!("${c:.2}")).unwrap_or_else(|| t("usage.unpriced")))),
                    );
                }
                body = body.child(card(cx).p(px(4.)).child(table));
            }
        }
        scroll("usage").size_full().child(body)
    }
}
