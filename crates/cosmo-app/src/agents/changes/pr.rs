//! The branch's pull request page, as the PR view and Checks panel have
//! it: the actions (merge with an allowed method, auto-merge or the merge
//! queue, mark ready, close / reopen, copy link), the stack map and "Merge
//! through #N", checks whose job log expands inline with Fix broken
//! checks, the Files tab with Viewed, the Timeline with GitHub's eight
//! reactions and a comment box, replies in any review thread, the linked
//! work items of the checkout, and an in-app notice when the checks turn
//! red. Every `gh` call runs off the UI thread.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::diffview;
use super::scm::Tab;
use super::{Ask, ChangesPanel};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::gh::{CheckState, CommentGroup, GhError};
use cosmo_core::gh_actions::{self as gha, MergeOptions, Method, PrFile, Stack, TimelineItem};
use cosmo_core::git::{DiffLine, parse_diff};
use cosmo_core::sc_ai::{self, Action};
use cosmo_core::work_items::{self, Group, Reference};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputState, Textarea, TextareaState};
use gpui_kit::*;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub(super) enum Sub {
    #[default]
    Overview,
    Files,
    Timeline,
}

/// Something fetched for the PR page.
pub(super) enum Got<T> {
    Loading,
    Ready(T),
    Failed(String),
}

pub(super) struct PrState {
    pub sub: Sub,
    pub for_number: Option<u64>,
    merge: Option<Got<MergeOptions>>,
    merge_menu: bool,
    acting: Option<&'static str>,
    stack: Option<Stack>,
    stack_open: bool,
    files: Option<Got<(String, Vec<PrFile>)>>,
    patch: Option<String>,
    pub file_sel: Option<String>,
    pub file_diff: Vec<DiffLine>,
    timeline: Option<Got<Vec<TimelineItem>>>,
    logs: HashMap<String, Got<String>>,
    expanded: HashSet<String>,
    /// The comment group being answered (its key).
    reply_to: Option<String>,
    reply: Entity<TextareaState>,
    comment: Entity<TextareaState>,
    react_for: Option<u64>,
    /// (PR number, failed checks) last seen, for the red-checks notice.
    seen_failed: Option<(u64, usize)>,
    pub refs: Vec<Reference>,
    ref_input: Entity<InputState>,
    ref_adding: bool,
}

impl PrState {
    pub fn new(window: &mut Window, cx: &mut App) -> PrState {
        PrState {
            sub: Sub::Overview,
            for_number: None,
            merge: None,
            merge_menu: false,
            acting: None,
            stack: None,
            stack_open: false,
            files: None,
            patch: None,
            file_sel: None,
            file_diff: vec![],
            timeline: None,
            logs: HashMap::new(),
            expanded: HashSet::new(),
            reply_to: None,
            reply: cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 6).placeholder(t("pr.reply_placeholder"))),
            comment: cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 8).placeholder(t("pr.comment_placeholder"))),
            react_for: None,
            seen_failed: None,
            refs: vec![],
            ref_input: cx.new(|cx| InputState::new(window, cx).placeholder(t("refs.placeholder"))),
            ref_adding: false,
        }
    }

    /// Another checkout or another pull request: drop what was fetched.
    pub fn reset(&mut self) {
        self.sub = Sub::Overview;
        self.for_number = None;
        self.merge = None;
        self.merge_menu = false;
        self.acting = None;
        self.stack = None;
        self.files = None;
        self.patch = None;
        self.file_sel = None;
        self.file_diff.clear();
        self.timeline = None;
        self.logs.clear();
        self.expanded.clear();
        self.reply_to = None;
        self.react_for = None;
        self.seen_failed = None;
        self.refs.clear();
        self.ref_adding = false;
    }
}

fn check_key(i: usize, label: &str) -> String {
    format!("{i}:{label}")
}

impl ChangesPanel {
    // ---- polling and the red-checks notice (K4) ------------------------------------

    /// Every minute, while an open pull request has pending checks, look
    /// again (a quiet refresh).
    pub(super) fn poll_checks(cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(60)).await;
                let alive = this.update(cx, |this, cx| {
                    let pending = this.scm.pr_detail.as_ref().is_some_and(|d| d.state == "OPEN" && d.check_counts().2 > 0);
                    if pending {
                        this.load_pr(true, cx);
                    }
                });
                if alive.is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    /// After the pull request was (re)loaded: tell the user when its checks
    /// turned red, and refresh what the open sub-tab shows.
    pub(super) fn after_pr_loaded(&mut self, cx: &mut Context<Self>) {
        let Some(d) = self.scm.pr_detail.as_ref() else { return };
        let (number, failed) = (d.number, d.check_counts().1);
        if self.pr.for_number != Some(number) {
            let refs = std::mem::take(&mut self.pr.refs);
            self.pr.reset();
            self.pr.refs = refs;
            self.pr.for_number = Some(number);
        }
        if let Some((n, before)) = self.pr.seen_failed
            && n == number
            && failed > before
        {
            let muted = self.cwd.as_ref().is_some_and(|c| self.state.read(cx).ws.as_ref().is_some_and(|w| cosmo_core::worktree_meta::load(&w.store).get(c).muted));
            if !muted {
                self.toast(tf("pr.checks_failed", &[("n", &number.to_string()), ("count", &failed.to_string())]), true, cx);
            }
        }
        self.pr.seen_failed = Some((number, failed));
        if self.scm.tab == Tab::Pr {
            self.load_pr_page(false, cx);
        }
    }

    /// What the PR tab needs: merge options and the stack, then the open sub-tab.
    pub(super) fn load_pr_page(&mut self, force: bool, cx: &mut Context<Self>) {
        let (Some(cwd), Some(d)) = (self.cwd.clone(), self.scm.pr_detail.clone()) else { return };
        let number = d.number;
        if force || self.pr.merge.is_none() {
            self.pr.merge = Some(Got::Loading);
            let (c2, base) = (cwd.clone(), d.base_ref_name.clone());
            let job = blocking(cx, move || (gha::merge_options(&c2, number, &base), gha::stack(&c2, number).ok().flatten()));
            cx.spawn(async move |this, cx| {
                let res = job.await;
                let _ = this.update(cx, |this, cx| {
                    if this.pr.for_number != Some(number) {
                        return;
                    }
                    let (m, st) = res.unwrap_or((Err(GhError::TimedOut), None));
                    this.pr.merge = Some(match m {
                        Ok(m) => Got::Ready(m),
                        Err(e) => Got::Failed(e.message()),
                    });
                    this.pr.stack = st;
                    cx.notify();
                });
            })
            .detach();
        }
        match self.pr.sub {
            Sub::Files if force || self.pr.files.is_none() => self.load_pr_files(cx),
            Sub::Timeline if force || self.pr.timeline.is_none() => self.load_timeline(cx),
            _ => {}
        }
    }

    fn load_pr_files(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(number)) = (self.cwd.clone(), self.pr.for_number) else { return };
        self.pr.files = Some(Got::Loading);
        cx.notify();
        let job = blocking(cx, move || gha::pr_files(&cwd, number).and_then(|f| gha::pr_diff(&cwd, number).map(|p| (f, p))));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                if this.pr.for_number != Some(number) {
                    return;
                }
                match res {
                    Ok((files, patch)) => {
                        this.pr.files = Some(Got::Ready(files));
                        this.pr.patch = Some(patch);
                        if let Some(sel) = this.pr.file_sel.clone() {
                            this.pr_select_file(sel, cx);
                        }
                    }
                    Err(e) => this.pr.files = Some(Got::Failed(e.message())),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn load_timeline(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(number)) = (self.cwd.clone(), self.pr.for_number) else { return };
        self.pr.timeline = Some(Got::Loading);
        cx.notify();
        let job = blocking(cx, move || gha::timeline(&cwd, number));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                if this.pr.for_number == Some(number) {
                    this.pr.timeline = Some(match res {
                        Ok(v) => Got::Ready(v),
                        Err(e) => Got::Failed(e.message()),
                    });
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn set_sub(&mut self, sub: Sub, cx: &mut Context<Self>) {
        self.pr.sub = sub;
        self.load_pr_page(false, cx);
        cx.notify();
    }

    fn pr_select_file(&mut self, path: String, cx: &mut Context<Self>) {
        self.pr.file_diff = self.pr.patch.as_deref().map(|p| parse_diff(&gha::file_patch(p, &path))).unwrap_or_default();
        self.pr.file_sel = Some(path);
        cx.notify();
    }

    /// Run a `gh` write for the PR, then reload it.
    fn pr_act(&mut self, busy: &'static str, done: &'static str, work: impl FnOnce(&std::path::Path) -> cosmo_core::gh::Result<()> + Send + 'static, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        if self.pr.acting.is_some() {
            return;
        }
        self.pr.acting = Some(busy);
        self.pr.merge_menu = false;
        cx.notify();
        let job = blocking(cx, move || work(&cwd));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(GhError::TimedOut));
            let _ = this.update(cx, |this, cx| {
                this.pr.acting = None;
                match res {
                    Ok(()) => this.toast(t(done), false, cx),
                    Err(e) => this.toast(e.message(), true, cx),
                }
                this.pr.merge = None;
                this.pr.timeline = None;
                this.load_pr(true, cx);
                if this.scm.tab == Tab::Pr {
                    this.reload_comments(cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub(super) fn pr_close(&mut self, n: u64, cx: &mut Context<Self>) {
        self.pr_act("pr.closing", "pr.closed", move |cwd| gha::close_pr(cwd, n), cx);
    }

    fn merge_now(&mut self, method: Method, cx: &mut Context<Self>) {
        let Some(n) = self.pr.for_number else { return };
        // A stack merges through this layer (every PR below it at once).
        if let Some(st) = &self.pr.stack
            && st.through(n).len() > 1
        {
            let queue = matches!(&self.pr.merge, Some(Got::Ready(m)) if m.merge_queue);
            return self.pr_act("pr.merging", "pr.merged", move |cwd| gha::merge_stack(cwd, n, method, queue).map(|_| ()), cx);
        }
        self.pr_act("pr.merging", "pr.merged", move |cwd| gha::merge(cwd, n, method), cx);
    }

    /// Fix broken checks: the failed checks and their logs to an agent.
    fn fix_checks(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(d)) = (self.cwd.clone(), self.scm.pr_detail.clone()) else { return };
        let failed: Vec<(String, String)> = d.status_check_rollup.iter().filter(|c| c.outcome() == CheckState::Failed).map(|c| (c.label(), c.url().to_string())).collect();
        if failed.is_empty() {
            return;
        }
        let logs: String = self.pr.logs.values().filter_map(|l| if let Got::Ready(s) = l { Some(s.as_str()) } else { None }).collect::<Vec<_>>().join("\n");
        let prompt = sc_ai::fix_checks_prompt(d.number, &d.title, &d.url, &cwd, &failed, &logs);
        let title = tf("pr.fix_checks_title", &[("n", &d.number.to_string())]);
        self.hand_to_agent(Action::FixChecks, title, prompt, cx);
    }

    /// Expand a check: load its job log.
    fn toggle_log(&mut self, key: String, url: String, cx: &mut Context<Self>) {
        if !self.pr.expanded.remove(&key) {
            self.pr.expanded.insert(key.clone());
            if !self.pr.logs.contains_key(&key)
                && let Some(cwd) = self.cwd.clone()
            {
                match gha::job_id(&url) {
                    Some(job) => {
                        self.pr.logs.insert(key.clone(), Got::Loading);
                        let task = blocking(cx, move || gha::job_log(&cwd, job));
                        cx.spawn(async move |this, cx| {
                            let res = task.await.unwrap_or(Err(GhError::TimedOut));
                            let _ = this.update(cx, |this, cx| {
                                this.pr.logs.insert(key, res.map_or_else(|e| Got::Failed(e.message()), Got::Ready));
                                cx.notify();
                            });
                        })
                        .detach();
                    }
                    None => {
                        self.pr.logs.insert(key, Got::Failed(t("pr.no_inline_log")));
                    }
                }
            }
        }
        cx.notify();
    }

    fn send_reply(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(number) = self.pr.for_number else { return };
        let Some(key) = self.pr.reply_to.clone() else { return };
        let body = self.pr.reply.read(cx).value().trim().to_string();
        if body.is_empty() {
            return;
        }
        let thread = match &self.scm_comments() {
            Some(groups) => groups.iter().find(|g| g.key() == key).and_then(|g| match g {
                CommentGroup::Thread { thread_id, .. } => Some(thread_id.clone()),
                CommentGroup::Standalone(_) => None,
            }),
            None => None,
        };
        self.pr.reply.update(cx, |s, cx| s.set_value("", window, cx));
        self.pr.reply_to = None;
        self.pr_act(
            "pr.replying",
            "pr.replied",
            move |cwd2| match thread {
                Some(id) => gha::reply_to_thread(cwd2, &id, &body),
                None => gha::comment_pr(cwd2, number, &body),
            },
            cx,
        );
    }

    fn send_comment(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(number) = self.pr.for_number else { return };
        let body = self.pr.comment.read(cx).value().trim().to_string();
        if body.is_empty() {
            return;
        }
        self.pr.comment.update(cx, |s, cx| s.set_value("", window, cx));
        self.pr_act("pr.commenting", "pr.commented", move |cwd| gha::comment_pr(cwd, number, &body), cx);
    }

    // ---- linked work items (G29) -------------------------------------------------

    pub(super) fn load_refs(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        self.pr.refs = work_items::list(&ws.store, &cwd);
    }

    fn add_ref(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        let urls: Vec<String> = self.pr.ref_input.read(cx).value().split_whitespace().map(str::to_string).collect();
        if urls.is_empty() {
            return;
        }
        match work_items::add(&ws.store, &cwd, &urls) {
            Ok(_) => {
                self.pr.ref_input.update(cx, |s, cx| s.set_value("", window, cx));
                self.pr.ref_adding = false;
            }
            Err(e) => self.toast(format!("{e:#}"), true, cx),
        }
        self.load_refs(cx);
        cx.notify();
    }

    fn remove_ref(&mut self, url: String, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        if let Err(e) = work_items::remove(&ws.store, &cwd, &url) {
            self.toast(format!("{e:#}"), true, cx);
        }
        self.load_refs(cx);
        cx.notify();
    }

    /// Linked work: Reviews and Issues & tasks, with a count each.
    pub(super) fn refs_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.cwd.as_ref()?;
        let p = pal(cx);
        let reviews = self.pr.refs.iter().filter(|r| r.group == Group::Review).count();
        let issues = self.pr.refs.len() - reviews;
        let mut c = col().flex_none().px(px(12.)).py(px(6.)).gap(px(4.)).border_b_1().border_color(p.sheet_line).child(
            row()
                .gap(px(6.))
                .child(div().flex_1().child(section_label(tf("refs.title", &[("reviews", &reviews.to_string()), ("issues", &issues.to_string())]), cx)))
                .child(icon_button_sized("refs-add", IconName::Plus, t("refs.add"), 22., 12., cx).on_click(cx.listener(|this, _, window, cx| {
                    this.pr.ref_adding = !this.pr.ref_adding;
                    if this.pr.ref_adding {
                        let h = this.pr.ref_input.read(cx).focus_handle(cx);
                        window.focus(&h, cx);
                    }
                    cx.notify();
                }))),
        );
        if self.pr.refs.is_empty() && !self.pr.ref_adding {
            return Some(c.into_any_element());
        }
        for (i, r) in self.pr.refs.iter().enumerate() {
            let (url, url2) = (r.url.clone(), r.url.clone());
            let icon = if r.group == Group::Review { IconName::GitPullRequest } else { IconName::CircleDot };
            let label = if r.key.is_empty() { r.url.clone() } else { r.key.clone() };
            c = c.child(
                row()
                    .id(("ref", i))
                    .h(px(24.))
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(p.fg2)
                    .cursor_pointer()
                    .child(ico(icon, 12., p.fg3))
                    .child(div().flex_1().min_w_0().truncate().child(label))
                    .on_click(move |_, _, cx| cx.open_url(&url))
                    .child(icon_button_sized(("ref-rm", i), IconName::X, t("refs.remove"), 20., 11., cx).on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.remove_ref(url2.clone(), cx);
                    }))),
            );
        }
        if self.pr.ref_adding {
            c = c.child(
                row()
                    .gap(px(6.))
                    .child(div().flex_1().min_w_0().child(text_field(&self.pr.ref_input, false, cx)))
                    .child(btn("refs-save", t("refs.link"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, window, cx| this.add_ref(window, cx)))),
            );
        }
        Some(c.into_any_element())
    }

    // ---- views ---------------------------------------------------------------------

    fn scm_comments(&self) -> Option<&Vec<CommentGroup>> {
        self.scm.comments_ok()
    }

    /// Merge, auto-merge, ready, close / reopen, copy link.
    pub(super) fn pr_actions(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(d) = self.scm.pr_detail.as_ref() else { return div().into_any_element() };
        let n = d.number;
        let url = d.url.clone();
        let mut r = row().flex_wrap().gap(px(6.));
        if let Some(key) = self.pr.acting {
            return r.child(busy(t(key), cx)).into_any_element();
        }
        let open = d.state == "OPEN";
        match &self.pr.merge {
            Some(Got::Ready(m)) if open => {
                let through = self.pr.stack.as_ref().map(|s| s.through(n)).filter(|v| v.len() > 1);
                if m.can_merge() {
                    let first = m.methods[0];
                    let label = match &through {
                        Some(v) if m.merge_queue => tf("pr.queue_through", &[("n", &n.to_string()), ("count", &v.len().to_string())]),
                        Some(v) => tf("pr.merge_through", &[("n", &n.to_string()), ("count", &v.len().to_string())]),
                        None => t(first.key()),
                    };
                    r = r.child(
                        col()
                            .child(
                                row()
                                    .child(btn_icon("pr-merge", IconName::GitMerge, label, Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.merge_now(first, cx))))
                                    .when(m.methods.len() > 1, |d| {
                                        d.child(icon_button_sized("pr-merge-more", IconName::ChevronDown, t("pr.merge_method"), 26., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                                            this.pr.merge_menu = !this.pr.merge_menu;
                                            cx.notify();
                                        })))
                                    }),
                            )
                            .when(self.pr.merge_menu, |d| {
                                let items: Vec<AnyElement> = m
                                    .methods
                                    .iter()
                                    .enumerate()
                                    .map(|(i, &method)| menu_item(("pr-method", i), t(method.key()), false, cx).on_click(cx.listener(move |this, _, _, cx| this.merge_now(method, cx))).into_any_element())
                                    .collect();
                                d.child(menu_w(items, 220., cx.listener(|this, _, _, cx| {
                                    this.pr.merge_menu = false;
                                    cx.notify();
                                }), cx))
                            }),
                    );
                }
                if m.can_auto_merge() {
                    let method = m.methods.first().copied().unwrap_or(Method::Squash);
                    if m.auto_merge || m.in_queue {
                        r = r.child(btn("pr-auto-off", t("pr.disable_auto"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.pr_act("pr.updating", "pr.auto_disabled", move |cwd| gha::disable_auto_merge(cwd, n), cx))));
                    } else {
                        let label = if m.merge_queue { t("pr.merge_when_ready") } else { t("pr.enable_auto") };
                        r = r.child(btn("pr-auto-on", label, Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.pr_act("pr.updating", "pr.auto_enabled", move |cwd| gha::enable_auto_merge(cwd, n, method), cx))));
                    }
                }
            }
            Some(Got::Loading) if open => r = r.child(busy(t("git.loading"), cx)),
            Some(Got::Failed(e)) if open => r = r.child(div().text_size(px(11.)).text_color(p.fg3).child(e.clone())),
            _ => {}
        }
        if open && d.is_draft {
            r = r.child(btn("pr-ready", t("pr.mark_ready"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.pr_act("pr.updating", "pr.marked_ready", move |cwd| gha::mark_ready(cwd, n), cx))));
        }
        if open {
            r = r.child(btn("pr-close", t("pr.close"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.ask = Some(Ask::ClosePr(n));
                cx.notify();
            })));
        } else if d.state == "CLOSED" {
            r = r.child(btn("pr-reopen", t("pr.reopen"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.pr_act("pr.updating", "pr.reopened", move |cwd| gha::reopen_pr(cwd, n), cx))));
        }
        // Review: GitHub's Files page, where a review is submitted.
        let files_url = format!("{}/files", d.url.trim_end_matches('/'));
        r = r.child(btn("pr-review", t("pr.review"), Btn::Ghost, true, cx).on_click(move |_, _, cx| cx.open_url(&files_url)));
        r = r.child(icon_button_sized("pr-copy-link", IconName::Link, t("pr.copy_link"), 26., 13., cx).on_click(move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(url.clone()))));
        r.into_any_element()
    }

    /// The collapsible stack map.
    pub(super) fn stack_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let st = self.pr.stack.as_ref()?;
        let p = pal(cx);
        let me = self.pr.for_number.unwrap_or_default();
        let pos = st.layers.iter().position(|l| l.number == me).map(|i| i + 1).unwrap_or(0);
        let mut c = col().gap(px(2.)).child(
            row()
                .id("pr-stack")
                .gap(px(6.))
                .cursor_pointer()
                .child(ico(if self.pr.stack_open { IconName::ChevronDown } else { IconName::ChevronRight }, 12., p.fg3))
                .child(ico(IconName::Layers, 13., p.fg3))
                .child(div().text_size(px(12.)).text_color(p.fg2).child(tf("pr.stack", &[("n", &st.number.to_string()), ("pos", &pos.to_string()), ("size", &st.size.to_string()), ("base", &st.base)])))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.pr.stack_open = !this.pr.stack_open;
                    cx.notify();
                })),
        );
        if self.pr.stack_open {
            for (i, l) in st.layers.iter().enumerate().rev() {
                let state = match (l.state.as_str(), l.is_draft, l.checks.as_str(), l.mergeable.as_str(), l.review.as_str()) {
                    ("MERGED", ..) => (Tone::Info, t("git.merged")),
                    ("CLOSED", ..) => (Tone::Neutral, t("git.closed")),
                    (_, true, ..) => (Tone::Neutral, t("git.draft_pr")),
                    (_, _, "FAILURE" | "ERROR", ..) => (Tone::Err, t("pr.checks_failing")),
                    (_, _, "PENDING" | "EXPECTED", ..) => (Tone::Neutral, t("pr.checks_pending")),
                    (_, _, _, "CONFLICTING", _) => (Tone::Err, t("pr.conflicts")),
                    (_, _, _, _, "REVIEW_REQUIRED") => (Tone::Neutral, t("pr.review_needed")),
                    _ => (Tone::Accent, t("git.open")),
                };
                let url = l.url.clone();
                c = c.child(
                    row()
                        .id(("stack-layer", i))
                        .h(px(24.))
                        .pl(px(18.))
                        .gap(px(6.))
                        .text_size(px(12.))
                        .cursor_pointer()
                        .when(l.number == me, |d| d.bg(p.sel).rounded(px(4.)))
                        .child(div().text_color(p.fg3).child(format!("#{}", l.number)))
                        .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(l.title.clone()))
                        .child(tag(state.1, state.0, cx))
                        .on_click(move |_, _, cx| cx.open_url(&url)),
                );
            }
        }
        Some(c.into_any_element())
    }

    /// Overview / Files / Timeline.
    pub(super) fn pr_subtabs(&self, cx: &mut Context<Self>) -> AnyElement {
        let s = self.pr.sub;
        segmented(cx)
            .child(seg("pr-sub-ov", t("pr.overview"), s == Sub::Overview, cx).on_click(cx.listener(|this, _, _, cx| this.set_sub(Sub::Overview, cx))))
            .child(seg("pr-sub-files", t("pr.files"), s == Sub::Files, cx).on_click(cx.listener(|this, _, _, cx| this.set_sub(Sub::Files, cx))))
            .child(seg("pr-sub-tl", t("pr.timeline"), s == Sub::Timeline, cx).on_click(cx.listener(|this, _, _, cx| this.set_sub(Sub::Timeline, cx))))
            .into_any_element()
    }

    /// Checks, each expandable to its job log; Fix broken checks.
    pub(super) fn checks_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(d) = self.scm.pr_detail.as_ref() else { return div().into_any_element() };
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
            let outcome = c.outcome();
            let lead: AnyElement = match outcome {
                CheckState::Passed => ico(IconName::Check, 13., p.st_done).into_any_element(),
                CheckState::Failed => ico(IconName::X, 13., p.st_err).into_any_element(),
                CheckState::Pending => status_dot(Status::Working, cx).into_any_element(),
                CheckState::Skipped => ico(IconName::Minus, 13., p.fg4).into_any_element(),
            };
            let key = check_key(i, &c.label());
            let open = self.pr.expanded.contains(&key);
            let (url, url2) = (c.url().to_string(), c.url().to_string());
            let k2 = key.clone();
            checks = checks.child(
                div()
                    .id(("sc-check", i))
                    .h(px(26.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .px(px(4.))
                    .rounded(px(6.))
                    .text_size(px(12.))
                    .text_color(p.fg)
                    .cursor_pointer()
                    .hover(|s| s.bg(p.hover))
                    .child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 11., p.fg4))
                    .child(div().w(px(14.)).flex().justify_center().child(lead))
                    .child(div().flex_1().min_w_0().truncate().child(c.label()))
                    .when(!url.is_empty(), |d| d.child(icon_button_sized(("sc-check-open", i), IconName::ExternalLink, t("git.open_browser"), 20., 11., cx).on_click(move |_, _, cx| {
                        cx.stop_propagation();
                        cx.open_url(&url2);
                    })))
                    .on_click(cx.listener(move |this, _, _, cx| this.toggle_log(k2.clone(), url.clone(), cx))),
            );
            if open {
                let body: AnyElement = match self.pr.logs.get(&key) {
                    Some(Got::Ready(log)) if !log.trim().is_empty() => {
                        let lines: Vec<&str> = log.lines().collect();
                        let shown = lines[lines.len().saturating_sub(80)..].join("\n");
                        div().rounded(px(6.)).bg(p.term_bg).border_1().border_color(p.card_line).px(px(10.)).py(px(8.)).font_family(crate::fonts::MONO).text_size(px(11.)).line_height(px(16.)).text_color(p.fg2).child(shown).into_any_element()
                    }
                    Some(Got::Ready(_)) => muted(t("git.no_failed_log"), cx).into_any_element(),
                    Some(Got::Failed(e)) => muted(e.clone(), cx).into_any_element(),
                    _ => busy(t("git.loading"), cx).into_any_element(),
                };
                checks = checks.child(div().pl(px(22.)).pb(px(6.)).child(body));
            }
        }
        if failed > 0 {
            checks = checks.child(row().pt(px(4.)).child(btn_icon("pr-fix-checks", IconName::Sparkles, t("pr.fix_checks"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.fix_checks(cx)))));
        }
        checks.into_any_element()
    }

    /// The reply box under a comment group (or a Reply link).
    pub(super) fn reply_box(&self, key: &str, i: usize, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if self.pr.reply_to.as_deref() != Some(key) {
            let k = key.to_string();
            return div()
                .id(("pr-reply-link", i))
                .text_size(px(11.))
                .text_color(p.accent_text)
                .cursor_pointer()
                .child(t("pr.reply"))
                .on_click(cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.pr.reply_to = Some(k.clone());
                    let h = this.pr.reply.read(cx).focus_handle(cx);
                    window.focus(&h, cx);
                    cx.notify();
                }))
                .into_any_element();
        }
        col()
            .gap(px(6.))
            .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.pr.reply)))
            .child(
                row()
                    .gap(px(6.))
                    .child(div().flex_1())
                    .child(btn(("pr-reply-cancel", i), t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.pr.reply_to = None;
                        cx.notify();
                    })))
                    .child(btn(("pr-reply-send", i), t("pr.reply_send"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, window, cx| {
                        cx.stop_propagation();
                        this.send_reply(window, cx);
                    }))),
            )
            .into_any_element()
    }

    /// Files with Viewed.
    pub(super) fn pr_files_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (id, files) = match &self.pr.files {
            Some(Got::Ready((id, f))) => (id.clone(), f),
            Some(Got::Failed(e)) => return muted(e.clone(), cx).into_any_element(),
            _ => return busy(t("git.loading"), cx).into_any_element(),
        };
        let viewed = files.iter().filter(|f| f.viewed).count();
        let mut c = col().gap(px(1.)).child(row().pb(px(4.)).child(section_label(tf("pr.viewed_n", &[("n", &viewed.to_string()), ("total", &files.len().to_string())]), cx)));
        for (i, f) in files.iter().enumerate() {
            let sel = self.pr.file_sel.as_deref() == Some(f.path.as_str());
            let (path, path2) = (f.path.clone(), f.path.clone());
            let (on, id2) = (f.viewed, id.clone());
            c = c.child(
                div()
                    .id(("pr-file", i))
                    .h(px(26.))
                    .px(px(6.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .when(sel, |d| d.bg(p.sel))
                    .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                    .when(f.viewed, |d| d.opacity(0.6))
                    .child(
                        div()
                            .id(("pr-viewed", i))
                            .child(ico(if on { IconName::SquareCheck } else { IconName::Square }, 13., if on { p.accent_text } else { p.fg3 }))
                            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("pr.viewed")).build(w, cx))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                let (id, path) = (id2.clone(), path2.clone());
                                this.pr_act("pr.updating", "pr.viewed_saved", move |cwd| gha::set_viewed(cwd, &id, &path, !on), cx);
                                this.pr.files = None;
                            })),
                    )
                    .child(path_label(&f.path, cx).flex_1().text_size(px(12.)))
                    .child(nums(f.additions, f.deletions, cx))
                    .on_click(cx.listener(move |this, _, _, cx| this.pr_select_file(path.clone(), cx))),
            );
        }
        if !self.wide && self.pr.file_sel.is_some() {
            let r = diffview::render(&self.pr.file_diff, self.opts, None, cx);
            c = c.child(div().pt(px(8.)).children(r.rows));
        }
        c.into_any_element()
    }

    /// Comments and events, oldest first, with reactions; a comment box.
    pub(super) fn timeline_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let items = match &self.pr.timeline {
            Some(Got::Ready(v)) => v,
            Some(Got::Failed(e)) => return muted(e.clone(), cx).into_any_element(),
            _ => return busy(t("git.loading"), cx).into_any_element(),
        };
        let mut c = col().gap(px(10.));
        if items.is_empty() {
            c = c.child(muted(t("pr.no_activity"), cx));
        }
        for (i, it) in items.iter().enumerate() {
            let when = cosmo_core::gh::parse_time(&it.created_at).map(cosmo_core::model::ago).unwrap_or_default();
            let head = row().gap(px(6.)).text_size(px(11.)).text_color(p.fg3).child(person(&it.actor, 16., cx)).child(div().font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(it.actor.clone())).child(event_label(&it.event)).child(div().child(when));
            let mut e = col().gap(px(4.)).child(head);
            if !it.detail.trim().is_empty() {
                let body: String = it.detail.trim().chars().take(1200).collect();
                e = e.child(div().pl(px(22.)).text_size(px(12.)).line_height(px(17.)).text_color(p.fg).whitespace_normal().child(body));
            }
            if let Some(id) = it.comment_id {
                let open = self.pr.react_for == Some(id);
                let mut reacts = row().pl(px(22.)).gap(px(4.)).child(
                    div().id(("pr-react", i)).text_size(px(11.)).text_color(p.fg3).cursor_pointer().child(t("pr.react")).on_click(cx.listener(move |this, _, _, cx| {
                        this.pr.react_for = if this.pr.react_for == Some(id) { None } else { Some(id) };
                        cx.notify();
                    })),
                );
                if open {
                    for (j, (content, glyph)) in gha::REACTIONS.iter().enumerate() {
                        let content = content.to_string();
                        reacts = reacts.child(div().id(("pr-react-pick", i * 10 + j)).px(px(3.)).rounded(px(4.)).cursor_pointer().hover(|s| s.bg(p.hover)).child(glyph.to_string()).on_click(cx.listener(move |this, _, _, cx| {
                            this.pr.react_for = None;
                            let c2 = content.clone();
                            this.pr_act("pr.updating", "pr.reacted", move |cwd| gha::react(cwd, id, &c2), cx);
                        })));
                    }
                }
                e = e.child(reacts);
            }
            c = c.child(e);
        }
        c = c.child(
            col()
                .gap(px(6.))
                .pt(px(6.))
                .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.pr.comment)))
                .child(row().child(div().flex_1()).child(btn("pr-comment-send", t("pr.comment"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, window, cx| this.send_comment(window, cx))))),
        );
        c.into_any_element()
    }

    /// Git › Changes, wide: the PR file's diff beside the page.
    pub(super) fn pr_side(&self, cx: &mut Context<Self>) -> AnyElement {
        if self.pr.sub != Sub::Files || self.pr.file_sel.is_none() {
            return div().into_any_element();
        }
        let r = diffview::render(&self.pr.file_diff, self.opts, None, cx);
        div().id("pr-file-diff").flex_1().min_w_0().h_full().overflow_y_scrollbar().py(px(8.)).children(r.rows).into_any_element()
    }
}

/// "commented", "labeled"… as the timeline shows them.
fn event_label(event: &str) -> String {
    let key = match event {
        "commented" => "tl.commented",
        "reviewed" => "tl.reviewed",
        "closed" => "tl.closed",
        "reopened" => "tl.reopened",
        "merged" => "tl.merged",
        "labeled" => "tl.labeled",
        "unlabeled" => "tl.unlabeled",
        "assigned" => "tl.assigned",
        "unassigned" => "tl.unassigned",
        "renamed" => "tl.renamed",
        "cross-referenced" => "tl.referenced",
        "committed" => "tl.committed",
        "review_requested" => "tl.review_requested",
        "ready_for_review" => "tl.ready",
        "convert_to_draft" => "tl.draft",
        "head_ref_deleted" => "tl.branch_deleted",
        "milestoned" => "tl.milestoned",
        "added_to_project" | "moved_columns_in_project" => "tl.project",
        _ => return event.replace('_', " "),
    };
    t(key)
}
