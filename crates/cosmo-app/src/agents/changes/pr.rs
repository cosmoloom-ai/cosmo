//! The branch's pull request page, as the PR view and Checks panel have
//! it: the actions (merge with an allowed method, auto-merge or the merge
//! queue, mark ready, close / reopen, copy link), the stack map and "Merge
//! through #N", checks whose job log expands inline with Fix broken
//! checks, the Files tab with Viewed, the Timeline with GitHub's eight
//! reactions and a comment box, replies in any review thread, the linked
//! work items of the checkout, and an in-app notice when the checks turn
//! red. Every `gh` call runs off the UI thread.

use super::scm::Tab;
use super::ChangesPanel;
use crate::ui::*;
use cosmo_core::gh::{CheckState, CommentGroup, GhError};
use cosmo_core::gh_actions::{self as gha, MergeOptions, Method, PrFile, Stack, TimelineItem};
use cosmo_core::git::{DiffLine, parse_diff};
use cosmo_core::sc_ai::{self, Action};
use cosmo_core::work_items::{self, Reference};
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
    pub merge: Option<Got<MergeOptions>>,
    pub merge_menu: bool,
    pub acting: Option<&'static str>,
    pub stack: Option<Stack>,
    pub stack_open: bool,
    pub files: Option<Got<(String, Vec<PrFile>)>>,
    patch: Option<String>,
    pub file_sel: Option<String>,
    pub file_diff: Vec<DiffLine>,
    pub timeline: Option<Got<Vec<TimelineItem>>>,
    pub logs: HashMap<String, Got<String>>,
    pub expanded: HashSet<String>,
    /// The comment group being answered (its key).
    pub reply_to: Option<String>,
    /// The reply and the new comment as typed; a count that moves when
    /// Rust empties them (the fields follow).
    pub reply: String,
    pub comment: String,
    pub texts_rev: u64,
    pub react_for: Option<u64>,
    /// (PR number, failed checks) last seen, for the red-checks notice.
    seen_failed: Option<(u64, usize)>,
    pub refs: Vec<Reference>,
    pub ref_input: String,
    pub ref_adding: bool,
}

impl PrState {
    pub fn new() -> PrState {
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
            reply: String::new(),
            comment: String::new(),
            texts_rev: 0,
            react_for: None,
            seen_failed: None,
            refs: vec![],
            ref_input: String::new(),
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

pub(super) fn check_key(i: usize, label: &str) -> String {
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

    pub(super) fn set_sub(&mut self, sub: Sub, cx: &mut Context<Self>) {
        self.pr.sub = sub;
        self.load_pr_page(false, cx);
        cx.notify();
    }

    pub(super) fn pr_select_file(&mut self, path: String, cx: &mut Context<Self>) {
        self.pr.file_diff = self.pr.patch.as_deref().map(|p| parse_diff(&gha::file_patch(p, &path))).unwrap_or_default();
        self.pr.file_sel = Some(path);
        cx.notify();
    }

    /// Run a `gh` write for the PR, then reload it.
    pub(super) fn pr_act(&mut self, busy: &'static str, done: &'static str, work: impl FnOnce(&std::path::Path) -> cosmo_core::gh::Result<()> + Send + 'static, cx: &mut Context<Self>) {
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

    pub(super) fn merge_now(&mut self, method: Method, cx: &mut Context<Self>) {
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
    pub(super) fn fix_checks(&mut self, cx: &mut Context<Self>) {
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
    pub(super) fn toggle_log(&mut self, key: String, url: String, cx: &mut Context<Self>) {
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

    pub(super) fn send_reply(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(number) = self.pr.for_number else { return };
        let Some(key) = self.pr.reply_to.clone() else { return };
        let body = self.pr.reply.trim().to_string();
        if body.is_empty() {
            return;
        }
        let thread = match &self.scm.comments_ok() {
            Some(groups) => groups.iter().find(|g| g.key() == key).and_then(|g| match g {
                CommentGroup::Thread { thread_id, .. } => Some(thread_id.clone()),
                CommentGroup::Standalone(_) => None,
            }),
            None => None,
        };
        let _ = window;
        self.pr.reply.clear();
        self.pr.texts_rev += 1;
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

    pub(super) fn send_comment(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(number) = self.pr.for_number else { return };
        let _ = window;
        let body = self.pr.comment.trim().to_string();
        if body.is_empty() {
            return;
        }
        self.pr.comment.clear();
        self.pr.texts_rev += 1;
        self.pr_act("pr.commenting", "pr.commented", move |cwd| gha::comment_pr(cwd, number, &body), cx);
    }

    // ---- linked work items (G29) -------------------------------------------------

    pub(super) fn load_refs(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        self.pr.refs = work_items::list(&ws.store, &cwd);
    }

    pub(super) fn add_ref(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        let urls: Vec<String> = self.pr.ref_input.split_whitespace().map(str::to_string).collect();
        if urls.is_empty() {
            return;
        }
        match work_items::add(&ws.store, &cwd, &urls) {
            Ok(_) => {
                let _ = window;
                self.pr.ref_input.clear();
                self.pr.ref_adding = false;
            }
            Err(e) => self.toast(format!("{e:#}"), true, cx),
        }
        self.load_refs(cx);
        cx.notify();
    }

    pub(super) fn remove_ref(&mut self, url: String, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        if let Err(e) = work_items::remove(&ws.store, &cwd, &url) {
            self.toast(format!("{e:#}"), true, cx);
        }
        self.load_refs(cx);
        cx.notify();
    }

}

/// "commented", "labeled"… as the timeline shows them.
pub(super) fn event_label(event: &str) -> String {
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
