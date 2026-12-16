//! What the Changes script asks for (`emit("op", { op, ... })`), done by
//! the panel's methods (the same ones its Rust view called).

use super::conflicts::Review;
use super::diffview::ImageMode;
use super::pr::Sub;
use super::scm::Tab;
use super::{Ask, ChangesEvent, ChangesPanel};
use cosmo_core::gh_actions as gha;
use cosmo_core::merge_conflicts::Choice;
use cosmo_core::providers::{AgentKind, Effort};
use cosmo_core::review_notes;
use cosmo_core::sc_ai::Action;
use cosmo_core::source_control::Kind;
use gpui_kit::*;
use serde::Deserialize;

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(super) enum Op {
    // Header and tabs.
    Tree,
    Refresh,
    /// "Trust this workspace" (git is not read where it is not trusted).
    Trust,
    Open,
    Close,
    Tab { pr: bool },
    // The commit area.
    Message { text: String },
    Primary,
    More,
    MenuClose,
    CommitPush,
    Push,
    Pull,
    Fetch,
    Amend,
    Force,
    CreatePr,
    Recipes,
    Draft,
    Branches,
    BranchesClose,
    BranchQuery { text: String },
    BranchEnter,
    BranchCreate { name: String },
    BranchSwitch { name: String },
    FailDetails,
    FixAi,
    ResolveAi,
    ReviewConflicts { path: Option<String> },
    Continue,
    Abort,
    // Create PR.
    PrTitle { text: String },
    PrBody { text: String },
    BaseMenu,
    BaseMenuClose,
    Base { name: String },
    Generate,
    DraftToggle,
    StackToggle,
    PrCancel,
    PrSubmit,
    // The pull request page.
    Url { url: String },
    CopyLink { url: String },
    CommentsRefresh,
    Pick { key: String },
    ShowResolved,
    SendComments,
    ReplyOpen { key: String },
    ReplyText { text: String },
    ReplyCancel,
    ReplySend,
    Merge { i: usize },
    MergeMenu,
    MergeMenuClose,
    AutoOn,
    AutoOff,
    Ready,
    ClosePr,
    Reopen,
    StackOpen,
    Sub { which: String },
    Check { i: usize },
    FixChecks,
    Viewed { path: String },
    PrFile { path: String },
    ReactOpen { id: u64 },
    React { id: u64, content: String },
    CommentText { text: String },
    CommentSend,
    // Linked work.
    RefsAdd,
    RefText { text: String },
    RefLink,
    RefRemove { url: String },
    // Review notes.
    NotesMenu,
    NotesMenuClose,
    NotesTo { run: Option<String> },
    NotesClear,
    NoteResolve { id: String, done: bool },
    NoteRemove { id: String },
    NoteText { text: String },
    NoteCancel,
    NoteSave,
    // The files.
    Select { path: String },
    OpenFile { path: String },
    Stage { path: String },
    Unstage { path: String },
    Discard { path: String },
    StageAll,
    UnstageAll,
    Ctx { x: f32, y: f32, path: String },
    CtxClose,
    CopyPath { relative: bool },
    AskOk,
    AskCancel,
    // The diff.
    DiffMenu,
    DiffMenuClose,
    DiffOpt { name: String },
    ExportAi,
    CompareMenu,
    CompareMenuClose,
    Compare { r: Option<String> },
    Prev,
    Next,
    ImageMode { mode: String },
    ImageStep { more: bool },
    // A multi-repo task folder.
    Member { id: Option<String>, select: Option<String> },
    MemberToggle { id: String },
    Batch { commit: bool, only: Option<String> },
    // Conflict review.
    CfSelect { path: String },
    CfAccept { block: Option<usize>, choice: String },
    CfResolved,
    CfPrev,
    CfNext,
    CfClose,
    CfRefresh,
    CfEdit,
    // Action recipes.
    RcpAction { i: usize },
    RcpScope { repo: bool },
    RcpAgentMenu,
    RcpAgentMenuClose,
    RcpAgent { id: Option<String> },
    RcpEffort { i: Option<usize> },
    RcpModel { text: String },
    RcpTemplate { text: String },
    RcpSave,
    RcpClose,
}

impl ChangesPanel {
    pub(super) fn op(&mut self, op: Op, window: &mut Window, cx: &mut Context<Self>) {
        match op {
            Op::Tree => self.tree = !self.tree,
            Op::Refresh => {
                self.reload(cx);
                self.load_pr(true, cx);
            }
            Op::Open => cx.emit(ChangesEvent::Open(self.selected.clone().unwrap_or_default())),
            Op::Close => cx.emit(ChangesEvent::Close),
            Op::Trust => self.ask_trust(cx),
            Op::Tab { pr } => self.set_tab(if pr { Tab::Pr } else { Tab::Changes }, cx),
            Op::Message { text } => self.scm.message = text,
            Op::Primary => {
                if let Some(state) = self.scm.branch.clone() {
                    let busy = self.scm.busy.is_some() || self.scm.drafting;
                    let pri = cosmo_core::source_control::primary(&state, !self.message_text(cx).is_empty(), busy, self.scm.pr);
                    if pri.enabled {
                        self.primary_action(pri.kind, window, cx);
                    }
                }
            }
            Op::More => self.scm.menu = !self.scm.menu,
            Op::MenuClose => self.scm.menu = false,
            Op::CommitPush => self.commit_and_push(window, cx),
            Op::Push => {
                let kind = if self.scm.branch.as_ref().is_some_and(|b| b.upstream.is_some()) { Kind::Push } else { Kind::Publish };
                self.primary_action(kind, window, cx);
            }
            Op::Pull => self.primary_action(Kind::Pull, window, cx),
            Op::Fetch => self.fetch(window, cx),
            Op::Amend => self.start_amend(window, cx),
            Op::Force => self.force_push(window, cx),
            Op::CreatePr => {
                self.scm.menu = false;
                self.create_pr(window, cx);
            }
            Op::Recipes => self.open_recipes(window, cx),
            Op::Draft => self.draft_message(window, cx),
            Op::Branches => self.open_branches(window, cx),
            Op::BranchesClose => self.scm.branch_menu = false,
            Op::BranchQuery { text } => self.scm.branch_query = text,
            Op::BranchEnter => {
                let q = self.scm.branch_query.trim().to_string();
                if !q.is_empty() && !self.scm.branch_list.contains(&q) {
                    self.create_branch(q, cx);
                }
            }
            Op::BranchCreate { name } => self.create_branch(name, cx),
            Op::BranchSwitch { name } => self.switch_branch(name, cx),
            Op::FailDetails => {
                if let Some(f) = self.scm.failure.as_mut() {
                    f.open = !f.open;
                }
            }
            Op::FixAi => self.fix_commit(cx),
            Op::ResolveAi => self.resolve_conflicts(cx),
            Op::ReviewConflicts { path } => self.open_conflicts(path, cx),
            Op::Continue => {
                let can = self.scm.branch.as_ref().is_some_and(|b| b.conflicts == 0) && self.scm.busy.is_none();
                if can {
                    self.continue_op(window, cx);
                }
            }
            Op::Abort => self.abort_op(window, cx),
            Op::PrTitle { text } => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.title = text;
                }
            }
            Op::PrBody { text } => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.body = text;
                }
            }
            Op::BaseMenu => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.base_menu = !c.base_menu;
                }
            }
            Op::BaseMenuClose => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.base_menu = false;
                }
            }
            Op::Base { name } => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.base = name;
                    c.base_menu = false;
                }
                self.find_stack_parent(cx);
            }
            Op::Generate => self.generate_pr(window, cx),
            Op::DraftToggle => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.draft = !c.draft;
                }
            }
            Op::StackToggle => {
                if let Some(c) = self.scm.composer.as_mut() {
                    c.stack = !c.stack;
                }
            }
            Op::PrCancel => self.scm.composer = None,
            Op::PrSubmit => {
                let ok = self.scm.composer.as_ref().is_some_and(|c| {
                    let head = self.scm.branch.as_ref().and_then(|s| s.branch.clone()).unwrap_or_default();
                    !c.generating && !c.submitting && !c.title.trim().is_empty() && !c.base.is_empty() && c.base != head
                });
                if ok {
                    self.submit_pr(cx);
                }
            }
            Op::Url { url } => cx.open_url(&url),
            Op::CopyLink { url } => cx.write_to_clipboard(ClipboardItem::new_string(url)),
            Op::CommentsRefresh => self.reload_comments(cx),
            Op::Pick { key } => {
                if !self.scm.picked.remove(&key) {
                    self.scm.picked.insert(key);
                }
            }
            Op::ShowResolved => self.scm.show_resolved = !self.scm.show_resolved,
            Op::SendComments => self.send_comments(cx),
            Op::ReplyOpen { key } => self.pr.reply_to = Some(key),
            Op::ReplyText { text } => self.pr.reply = text,
            Op::ReplyCancel => self.pr.reply_to = None,
            Op::ReplySend => self.send_reply(window, cx),
            Op::Merge { i } => {
                let method = match &self.pr.merge {
                    Some(super::pr::Got::Ready(m)) => m.methods.get(i).copied(),
                    _ => None,
                };
                if let Some(m) = method {
                    self.merge_now(m, cx);
                }
            }
            Op::MergeMenu => self.pr.merge_menu = !self.pr.merge_menu,
            Op::MergeMenuClose => self.pr.merge_menu = false,
            Op::AutoOn | Op::AutoOff | Op::Ready | Op::Reopen => {
                let Some(n) = self.pr.for_number else { return };
                match op {
                    Op::AutoOn => {
                        let method = match &self.pr.merge {
                            Some(super::pr::Got::Ready(m)) => m.methods.first().copied().unwrap_or(gha::Method::Squash),
                            _ => gha::Method::Squash,
                        };
                        self.pr_act("pr.updating", "pr.auto_enabled", move |cwd| gha::enable_auto_merge(cwd, n, method), cx);
                    }
                    Op::AutoOff => self.pr_act("pr.updating", "pr.auto_disabled", move |cwd| gha::disable_auto_merge(cwd, n), cx),
                    Op::Ready => self.pr_act("pr.updating", "pr.marked_ready", move |cwd| gha::mark_ready(cwd, n), cx),
                    _ => self.pr_act("pr.updating", "pr.reopened", move |cwd| gha::reopen_pr(cwd, n), cx),
                }
            }
            Op::ClosePr => {
                if let Some(n) = self.pr.for_number {
                    self.ask = Some(Ask::ClosePr(n));
                }
            }
            Op::StackOpen => self.pr.stack_open = !self.pr.stack_open,
            Op::Sub { which } => self.set_sub(
                match which.as_str() {
                    "files" => Sub::Files,
                    "timeline" => Sub::Timeline,
                    _ => Sub::Overview,
                },
                cx,
            ),
            Op::Check { i } => {
                let check = self.scm.pr_detail.as_ref().and_then(|d| d.status_check_rollup.get(i)).map(|c| (super::pr::check_key(i, &c.label()), c.url().to_string()));
                if let Some((key, url)) = check {
                    self.toggle_log(key, url, cx);
                }
            }
            Op::FixChecks => self.fix_checks(cx),
            Op::Viewed { path } => {
                let file = match &self.pr.files {
                    Some(super::pr::Got::Ready((id, files))) => files.iter().find(|f| f.path == path).map(|f| (id.clone(), f.viewed)),
                    _ => None,
                };
                if let Some((id, on)) = file {
                    self.pr_act("pr.updating", "pr.viewed_saved", move |cwd| gha::set_viewed(cwd, &id, &path, !on), cx);
                    self.pr.files = None;
                }
            }
            Op::PrFile { path } => self.pr_select_file(path, cx),
            Op::ReactOpen { id } => self.pr.react_for = if self.pr.react_for == Some(id) { None } else { Some(id) },
            Op::React { id, content } => {
                self.pr.react_for = None;
                self.pr_act("pr.updating", "pr.reacted", move |cwd| gha::react(cwd, id, &content), cx);
            }
            Op::CommentText { text } => self.pr.comment = text,
            Op::CommentSend => self.send_comment(window, cx),
            Op::RefsAdd => self.pr.ref_adding = !self.pr.ref_adding,
            Op::RefText { text } => self.pr.ref_input = text,
            Op::RefLink => self.add_ref(window, cx),
            Op::RefRemove { url } => self.remove_ref(url, cx),
            Op::NotesMenu => {
                if self.notes.iter().any(|n| !n.resolved) {
                    self.notes_menu = !self.notes_menu;
                }
            }
            Op::NotesMenuClose => self.notes_menu = false,
            Op::NotesTo { run } => self.send_notes(run, cx),
            Op::NotesClear => self.with_notes(cx, |store, wt| review_notes::clear(store, wt, true)),
            Op::NoteResolve { id, done } => self.with_notes(cx, |store, wt| review_notes::set_resolved(store, wt, &id, !done)),
            Op::NoteRemove { id } => self.with_notes(cx, |store, wt| review_notes::remove(store, wt, &id)),
            Op::NoteText { text } => self.note_text = text,
            Op::NoteCancel => self.note_draft = None,
            Op::NoteSave => self.save_note(window, cx),
            Op::Select { path } => self.select(path, cx),
            Op::OpenFile { path } => {
                self.ctx = None;
                cx.emit(ChangesEvent::Open(path));
            }
            Op::Stage { path } => self.stage_paths(vec![path], window, cx),
            Op::Unstage { path } => self.unstage_paths(vec![path], window, cx),
            Op::Discard { path } => self.ask = Some(Ask::Discard(path)),
            Op::StageAll => self.stage_all_files(window, cx),
            Op::UnstageAll => self.unstage_all_files(window, cx),
            Op::Ctx { x, y, path } => self.ctx = Some((point(px(x), px(y)), path)),
            Op::CtxClose => self.ctx = None,
            Op::CopyPath { relative } => {
                if let (Some((_, path)), Some(cwd)) = (self.ctx.take(), self.cwd.clone()) {
                    let text = if relative { path } else { cwd.join(&path).to_string_lossy().to_string() };
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                }
            }
            Op::AskOk => match self.ask.take() {
                Some(Ask::Discard(path)) => self.discard_path(path, window, cx),
                Some(Ask::AmendPushed) => self.amend(true, window, cx),
                Some(Ask::ClosePr(n)) => self.pr_close(n, cx),
                None => {}
            },
            Op::AskCancel => self.ask = None,
            Op::DiffMenu => {
                self.diff_menu = !self.diff_menu;
                self.compare_menu = false;
            }
            Op::DiffMenuClose => self.diff_menu = false,
            Op::DiffOpt { name } => self.set_opts(
                |o| match name.as_str() {
                    "split" => o.split = !o.split,
                    "nums" => o.line_numbers = !o.line_numbers,
                    "ws" => o.whitespace = !o.whitespace,
                    "wrap" => o.wrap = !o.wrap,
                    _ => o.collapse = !o.collapse,
                },
                cx,
            ),
            Op::ExportAi => self.export_ai(cx),
            Op::CompareMenu => self.open_compare_menu(cx),
            Op::CompareMenuClose => self.compare_menu = false,
            Op::Compare { r } => self.set_compare(r, cx),
            Op::Prev => self.jump_change(true, cx),
            Op::Next => self.jump_change(false, cx),
            Op::ImageMode { mode } => {
                self.image_mode = match mode.as_str() {
                    "swipe" => ImageMode::Swipe,
                    "onion" => ImageMode::Onion,
                    _ => ImageMode::SideBySide,
                }
            }
            Op::ImageStep { more } => self.image_amount = (self.image_amount + if more { 0.1 } else { -0.1 }).clamp(0.0, 1.0),
            Op::Member { id, select } => self.focus_member(id, select, cx),
            Op::MemberToggle { id } => {
                if let Some(m) = self.members.as_mut()
                    && !m.excluded.remove(&id)
                {
                    m.excluded.insert(id);
                }
            }
            Op::Batch { commit, only } => {
                if !self.members.as_ref().is_some_and(|m| m.busy) {
                    self.batch(commit, only, window, cx);
                }
            }
            Op::CfSelect { path } => self.select_conflict(path, cx),
            Op::CfAccept { block, choice } => {
                let choice = match choice.as_str() {
                    "current" => Choice::Current,
                    "incoming" => Choice::Incoming,
                    _ => Choice::Both,
                };
                self.accept(block, choice, cx);
            }
            Op::CfResolved => self.mark_conflict_resolved(cx),
            Op::CfPrev => self.jump_conflict(true, cx),
            Op::CfNext => self.jump_conflict(false, cx),
            Op::CfClose => self.close_conflicts(cx),
            Op::CfRefresh => {
                let keep = self.conflicts.as_ref().and_then(|r: &Review| r.selected.clone());
                self.reload(cx);
                self.open_conflicts(keep, cx);
            }
            Op::CfEdit => {
                if let Some(open) = self.conflicts.as_ref().and_then(|r| r.selected.clone()) {
                    self.conflicts = None;
                    self.select(open.clone(), cx);
                    cx.emit(ChangesEvent::Open(open));
                }
            }
            Op::RcpAction { i } => {
                if let (Some(e), Some(a)) = (self.recipes.as_mut(), Action::ALL.get(i).copied()) {
                    e.action = a;
                }
                self.load_recipe(window, cx);
            }
            Op::RcpScope { repo } => {
                if let Some(e) = self.recipes.as_mut() {
                    e.repo = repo;
                }
                self.load_recipe(window, cx);
            }
            Op::RcpAgentMenu => {
                if let Some(e) = self.recipes.as_mut() {
                    e.agent_menu = !e.agent_menu;
                }
            }
            Op::RcpAgentMenuClose => {
                if let Some(e) = self.recipes.as_mut() {
                    e.agent_menu = false;
                }
            }
            Op::RcpAgent { id } => {
                if let Some(e) = self.recipes.as_mut() {
                    e.agent = id.and_then(|id| AgentKind::from_id(&id));
                    e.agent_menu = false;
                }
            }
            Op::RcpEffort { i } => {
                if let Some(e) = self.recipes.as_mut() {
                    e.effort = i.and_then(|i| Effort::ALL.get(i).copied());
                }
            }
            Op::RcpModel { text } => {
                if let Some(e) = self.recipes.as_mut() {
                    e.model = text;
                }
            }
            Op::RcpTemplate { text } => {
                if let Some(e) = self.recipes.as_mut() {
                    e.template = text;
                }
            }
            Op::RcpSave => self.save_recipe(cx),
            Op::RcpClose => self.recipes = None,
        }
        cx.notify();
    }
}
