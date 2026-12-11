//! Agents (home): the selected agent session. A 64 px header (avatar,
//! title, one meta line; Chat / Terminal, changes, stop), the
//! session body (chat, the agent's terminal framed inside the sheet, or both
//! side by side with a drag handle), the code viewer, and the Changes panel.

mod annotate;
pub mod changes;
mod chat;
mod chat_extras;
mod composer;

pub use chat::diff_list;
pub(crate) use chat::bind_keys;
pub mod code;
pub mod highlight;

use crate::prefs::SessionView;
use crate::state::{AppState, UiRequest};
use crate::theme::pal;
use crate::ui::terminal::TerminalView;
use crate::ui::*;
use changes::{ChangesEvent, ChangesPanel};
use code::{CodeEvent, CodeViewer};
use cosmo_core::model::ago;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::providers::Permission;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, TextareaState};
use gpui_kit::*;
use std::collections::{HashMap, HashSet};

pub struct AgentsView {
    state: Entity<AppState>,
    focus: FocusHandle,
    terminals: HashMap<String, Entity<TerminalView>>,
    composer: Entity<TextareaState>,
    /// The view each session shows now (Chat / Terminal).
    views: HashMap<String, SessionView>,
    changes: Entity<ChangesPanel>,
    code: Option<Entity<CodeViewer>>,
    /// Runs whose earlier chat steps are unfolded.
    unfolded: HashSet<String>,
    /// The composer's model / access menu.
    composer_menu: Option<chat::ComposerMenu>,
    /// Tool cards unfolded: (run, item index).
    open_tools: HashSet<(String, usize)>,
    shown_run: Option<String>,
    chat_scroll: ScrollHandle,
    /// The composer's current placeholder (set only when it changes).
    placeholder: String,
    /// Developer aid for screenshots: `COSMO_START_VIEW=chat|terminal`
    /// and `COSMO_START_CODE=<path>[:<from>-<to>]` (opens the code viewer).
    dev_view: Option<SessionView>,
    dev_code: Option<String>,
    /// (run, item count) last drawn: new items scroll the chat down.
    chat_seen: (String, usize),
    /// Chat items each run had when last drawn, and when later ones arrived:
    /// an item that arrives while the chat is open slides in once.
    chat_known: HashMap<String, usize>,
    chat_new: HashMap<(String, usize), std::time::Instant>,
    /// The run whose terminal the chat shows inline now (it was focused
    /// once when it appeared).
    inline_term: Option<String>,
    /// The chat's right-click menu: where, the text selected then, and the
    /// message it was opened on (chat item index).
    chat_menu: Option<(Point<Pixels>, String, Option<usize>)>,
    /// The message a right-click lands on (set by the message, read by the chat).
    menu_target: Option<usize>,
    /// The composer's `@` / `/` picker.
    picker: Option<composer::Picker>,
    /// Its list's scroll position; `picker_follow`: scroll to the chosen row
    /// on the next draw (after ↑/↓ or a new list), not on every draw, so the
    /// wheel can move the list freely.
    picker_scroll: ScrollHandle,
    picker_follow: std::cell::Cell<bool>,
    /// Workspace files for `@` (per folder), and `/` rows (per agent and folder).
    mention_files: HashMap<std::path::PathBuf, Vec<(String, bool)>>,
    slash_rows: HashMap<(String, std::path::PathBuf), Vec<cosmo_core::session::composer::SlashItem>>,
    /// A queued message being edited in the composer: (run, place in the queue).
    editing_queued: Option<(String, usize)>,
    /// Replying to a message: (run, chat item, quote).
    reply: Option<(String, usize, String)>,
    /// Up / Down recall: the sent prompt shown now (index into them).
    recall: Option<usize>,
    /// Text Cosmo put in the composer itself (its change is not typing).
    programmatic: Option<String>,
    /// Find in chat (Ctrl+F): the query field and the current match.
    find: Option<Entity<InputState>>,
    find_at: usize,
    /// Long messages unfolded, and runs of steps opened: (run, item index).
    open_msgs: HashSet<(String, usize)>,
    open_steps: HashSet<(String, usize)>,
    /// The plan panel above the composer is folded.
    plan_folded: bool,
    /// Scroll the chat to this item on the next draw (find, reply strip).
    scroll_to_entry: Option<usize>,
    /// Renaming the session in the header.
    renaming: Option<Entity<InputState>>,
    /// The header's menus.
    header_menu: Option<HeaderMenu>,
    /// A Claude subagent's transcript shown over the chat: (run, title, turns).
    subagent: Option<(String, String, Vec<cosmo_core::session::history::Turn>)>,
    /// Fork / rewind asks, Mermaid pictures, image annotation ([`chat_extras`]).
    extras: chat_extras::ChatExtras,
    /// Always this session (a tab of `places::tabs`), not the selected one.
    pinned: Option<String>,
    _subs: Vec<Subscription>,
}

/// Menus of the session header.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HeaderMenu {
    Handoff,
    Look,
}

/// Access label for a permission mode (Default / Plan / Accept edits / Full).
pub fn access_label(p: Permission) -> String {
    t(match p {
        Permission::Inherit | Permission::Cli => "access.default",
        Permission::Plan => "access.plan",
        Permission::Auto => "access.accept_edits",
        Permission::Full => "access.full",
    })
}

/// The session's state in words: waiting for other agents is not "needs
/// you" and not plain "working", so it names whom it waits for.
pub fn state_label(r: &RunInfo) -> String {
    match r.state {
        cosmo_core::orchestrator::RunState::WaitingOnAgent if r.waiting_for.is_empty() => t("run.waiting_agent"),
        cosmo_core::orchestrator::RunState::WaitingOnAgent => format!("{}: {}", t("run.waiting_agent"), r.waiting_for.join(", ")),
        cosmo_core::orchestrator::RunState::Stopped | cosmo_core::orchestrator::RunState::Queued => t(r.state.key()),
        _ => t(Status::of_run(r).key()),
    }
}

/// "Claude Code · Opus" (the model only when one was chosen).
pub fn agent_line(r: &RunInfo) -> String {
    if r.model.is_empty() || r.model == "default" { r.agent.label().to_string() } else { format!("{} · {}", r.agent.label(), pretty_model(&r.model)) }
}

/// "claude-opus-4" → "Opus", "gpt-5" → "gpt-5".
pub fn pretty_model(m: &str) -> String {
    for name in ["opus", "sonnet", "haiku", "fable"] {
        if m.to_ascii_lowercase().contains(name) {
            let mut c = name.chars();
            return c.next().map(|f| f.to_ascii_uppercase().to_string() + c.as_str()).unwrap_or_default();
        }
    }
    m.to_string()
}

impl AgentsView {
    /// The chat's text size (Settings › chat look; 13 px by default): the
    /// messages, the composer and what is attached to it.
    pub(super) fn chat_text(&self, cx: &App) -> f32 {
        self.state.read(cx).prefs.chat.text_size
    }

    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        // Several lines: Enter starts a new one, Shift+Enter sends (chat::bind_keys).
        let composer = cx.new(|cx| TextareaState::new(window, cx).auto_grow(1, 8).submit_on_enter(true).placeholder(t("chat.reply")));
        let changes = cx.new(|cx| ChangesPanel::new(state.clone(), window, cx));
        let subs = vec![
            cx.observe_in(&state, window, |this, _, window, cx| {
                this.retarget(window, cx);
                cx.notify();
            }),
            cx.subscribe_in(&composer, window, |this, _, ev: &InputEvent, window, cx| match ev {
                // Enter sends; Ctrl+Enter steers; Shift+Enter starts a new
                // line (the field inserts it and the event is ignored here).
                InputEvent::PressEnter { secondary: true, .. } => this.send(true, window, cx),
                InputEvent::PressEnter { shift: false, .. } => this.send(false, window, cx),
                InputEvent::Change => this.composer_changed(window, cx),
                _ => {}
            }),
            cx.subscribe_in(&changes, window, |this, _, ev: &ChangesEvent, window, cx| match ev {
                ChangesEvent::Open(path) => this.open_code(Some(path.clone()), true, window, cx),
                ChangesEvent::Close => this.set_changes_open(false, cx),
            }),
        ];
        let mut this = Self {
            state,
            focus: cx.focus_handle(),
            terminals: HashMap::new(),
            composer,
            views: HashMap::new(),
            changes,
            code: None,
            unfolded: HashSet::new(),
            composer_menu: None,
            open_tools: HashSet::new(),
            shown_run: None,
            chat_scroll: ScrollHandle::new(),
            placeholder: String::new(),
            chat_seen: (String::new(), 0),
            chat_known: HashMap::new(),
            chat_new: HashMap::new(),
            inline_term: None,
            chat_menu: None,
            menu_target: None,
            picker: None,
            picker_scroll: ScrollHandle::new(),
            picker_follow: std::cell::Cell::new(false),
            mention_files: HashMap::new(),
            slash_rows: HashMap::new(),
            editing_queued: None,
            reply: None,
            recall: None,
            programmatic: None,
            find: None,
            find_at: 0,
            open_msgs: HashSet::new(),
            open_steps: HashSet::new(),
            plan_folded: false,
            scroll_to_entry: None,
            renaming: None,
            header_menu: None,
            subagent: None,
            extras: Default::default(),
            dev_view: std::env::var("COSMO_START_VIEW").ok().and_then(|v| match v.as_str() {
                "chat" => Some(SessionView::Chat),
                "terminal" => Some(SessionView::Terminal),
                _ => None,
            }),
            dev_code: std::env::var("COSMO_START_CODE").ok().filter(|v| !v.is_empty()),
            pinned: None,
            _subs: subs,
        };
        this.retarget(window, cx);
        this
    }

    /// The page of session `run` only (a tab in `places::tabs`).
    pub fn pinned(state: Entity<AppState>, run: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut this = Self::new(state, window, cx);
        this.pinned = Some(run);
        this.retarget(window, cx);
        this
    }

    fn run(&self, cx: &App) -> Option<RunInfo> {
        let s = self.state.read(cx);
        match &self.pinned {
            Some(id) => s.run(id).cloned(),
            None => s.current_run().cloned(),
        }
    }

    /// Point the side panels at the shown run when it changes.
    fn retarget(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let run = self.run(cx);
        let id = run.as_ref().map(|r| r.id.clone());
        let runs: Vec<String> = self.state.read(cx).runs.iter().map(|r| r.id.clone()).collect();
        self.terminals.retain(|id, _| runs.contains(id));
        if id != self.shown_run {
            self.shown_run = id.clone();
            self.composer_menu = None;
            self.code = None;
            self.picker = None;
            self.editing_queued = None;
            self.reply = None;
            self.recall = None;
            self.renaming = None;
            self.header_menu = None;
            self.subagent = None;
            self.find = None;
        }
        // The run's folder moves to its worktree once that exists.
        let ws_root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let base = self.state.read(cx).base.clone();
        self.changes.update(cx, |c, cx| c.show(run.as_ref().map(|r| (r.id.clone(), r.cwd.clone())), ws_root, base, cx));
        if let Some(r) = &run {
            // A finished session resumes when it gets a message.
            let text = tf("chat.reply_to", &[("agent", short_agent(r))]);
            if self.placeholder != text {
                self.placeholder = text.clone();
                self.composer.update(cx, |s, cx| s.set_placeholder(text, window, cx));
            }
        }
    }

    /// The code viewer, when open (headless UI tests).
    #[cfg(test)]
    pub fn code_viewer(&self) -> Option<Entity<CodeViewer>> {
        self.code.clone()
    }

    pub fn view_of(&self, r: &RunInfo, cx: &App) -> SessionView {
        self.views.get(&r.id).copied().or(self.dev_view).unwrap_or_else(|| self.state.read(cx).prefs.view_for(r.agent, !r.chat_source.is_structured()))
    }

    fn set_view(&mut self, r: &RunInfo, v: SessionView, cx: &mut Context<Self>) {
        self.views.insert(r.id.clone(), v);
        let agent = r.agent;
        self.state.update(cx, |s, _| {
            s.prefs.remember(agent, v);
            s.save_prefs();
        });
        self.code = None;
        cx.notify();
    }

    fn set_changes_open(&mut self, open: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.prefs.changes_open = open;
            s.save_prefs();
            cx.notify();
        });
    }

    pub fn open_code(&mut self, path: Option<String>, diff: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(run) = self.run(cx) else { return };
        let root = run.cwd.clone();
        let since = self.changes.read(cx).since();
        let view = match self.code.clone() {
            Some(v) => v,
            None => {
                let state = self.state.clone();
                let run_id = run.id.clone();
                let v = cx.new(|cx| CodeViewer::new(state, Some(run_id), root, since, window, cx));
                self._subs.push(cx.subscribe_in(&v, window, |this, _, ev: &CodeEvent, _, cx| match ev {
                    CodeEvent::Close => {
                        this.code = None;
                        cx.notify();
                    }
                    CodeEvent::Sent => cx.notify(),
                }));
                self.code = Some(v.clone());
                v
            }
        };
        if let Some(path) = path {
            view.update(cx, |v, cx| v.open(path, diff, cx));
        }
        cx.notify();
    }

    fn stop(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if let Some(o) = s.orch.as_mut() {
                o.stop(&id);
            }
            s.changed();
            cx.notify();
        });
    }

    /// Composer: pick in an open picker; save a queued message being
    /// edited; answer an open question; else send to the session (queued
    /// while its agent works, or into the running turn with `steer`,
    /// Ctrl+Enter, which on an empty draft steers the first queued one).
    fn send(&mut self, steer: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.picker.is_some() {
            self.pick(None, window, cx);
            return;
        }
        let text = self.composer.read(cx).value().trim().to_string();
        let Some(run) = self.run(cx) else { return };
        // `/fork`, `/btw …`, `/side …`: a fork beside this chat; `/exit`: the end.
        if self.editing_queued.is_none() && self.fork_command(&run, &text, cx) {
            self.set_composer(String::new(), window, cx);
            return;
        }
        // Pasted images go with the message, after its text.
        let attached = self.extras.attachments.remove(&run.id).unwrap_or_default();
        let text = annotate::with_attachments(&text, &attached);
        if text.is_empty() {
            if steer {
                self.queue_action(&run.id, composer::QueueAction::Steer(0), window, cx);
            }
            return;
        }
        self.set_composer(String::new(), window, cx);
        self.recall = None;
        if let Some((rid, at)) = self.editing_queued.take()
            && rid == run.id
        {
            self.state.update(cx, |s, cx| {
                if let Some(o) = s.orch.as_mut() {
                    o.edit_queued(&rid, at, &text);
                }
                s.changed();
                cx.notify();
            });
            return;
        }
        let text = match self.reply.take() {
            Some((rid, _, quote)) if rid == run.id => format!("{quote}\n\n{text}"),
            _ => text,
        };
        let question = self.state.read(cx).inbox.iter().find(|i| {
            i.run_id.as_deref() == Some(&run.id) && i.state == cosmo_core::inbox::InboxState::Open && i.kind == cosmo_core::inbox::InboxKind::Question
        });
        let qid = question.map(|q| q.id.clone());
        self.state.update(cx, |s, cx| {
            // An open question takes the reply; otherwise the session gets it
            // (a finished one resumes).
            let res = match (qid, s.orch.as_mut()) {
                (Some(q), _) => s.answer(&q, &text),
                (None, Some(o)) => o.send_from_chat(&run.id, &text, steer),
                (None, None) => Err(anyhow::anyhow!("no workspace")),
            };
            s.changed();
            if let Err(e) = res {
                s.toast(format!("{e}"), true);
            }
            cx.notify();
        });
    }

    fn terminal_for(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> Option<Entity<TerminalView>> {
        let session = self.state.read(cx).orch.as_ref().and_then(|o| o.terminal(&r.id))?;
        let live = r.state.is_live();
        let view = self
            .terminals
            .entry(r.id.clone())
            .or_insert_with(|| {
                cx.new(|cx| {
                    let mut v = TerminalView::new(session, live, window, cx);
                    // Paths the agent prints resolve against its folder (links).
                    v.set_cwd(r.cwd.clone());
                    v
                })
            })
            .clone();
        view.update(cx, |v, _| v.set_live(live));
        Some(view)
    }

    // ---- header ---------------------------------------------------------------

    fn header(&mut self, r: &RunInfo, view: SessionView, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let status = Status::of_run(r);
        let glyph = if let Some(crew) = r.crew_id.as_deref().filter(|_| r.parent.is_none()) { crew_glyph(crate::ui::crew_badge(crew), 20., cx) } else { agent_glyph(r.agent, 20., cx) };
        let sep = || div().size(px(3.)).rounded_full().bg(p.fg4).flex_none();
        let access = Some(r.permission);
        let mut meta = row()
            .gap(px(6.))
            .mt(px(1.))
            .text_size(px(12.))
            .line_height(px(18.))
            .text_color(p.fg3)
            .whitespace_nowrap()
            .child(div().font_weight(FontWeight::MEDIUM).text_color(status.text_color(&p)).child(state_label(r)));
        if let Some(b) = &r.branch {
            meta = meta.child(sep()).child(row().gap(px(4.)).child(ico(IconName::GitBranch, 12., p.fg3)).child(b.clone()));
        }
        meta = meta.child(sep()).child(agent_line(r));
        if let Some(a) = access {
            meta = meta.child(sep()).child(row().gap(px(4.)).child(ico(IconName::Shield, 12., p.fg3)).child(access_label(a)));
        }
        meta = meta.child(sep()).child(ago(r.started));
        if r.hibernated {
            meta = meta.child(sep()).child(row().gap(px(4.)).child(ico(IconName::MoonStar, 12., p.fg3)).child(t("session.sleeping")));
        }
        let (added, removed) = self.changes.read(cx).totals();
        let changes_open = self.state.read(cx).prefs.changes_open;
        let r1 = r.clone();
        let r2 = r.clone();
        let id = r.id.clone();
        let segs = segmented(cx)
            .child(seg_icon("v-chat", Some(IconName::MessageSquare), t("session.chat"), view == SessionView::Chat && self.code.is_none(), cx).on_click(cx.listener(move |this, _, _, cx| this.set_view(&r1, SessionView::Chat, cx))))
            .child(seg_icon("v-term", Some(IconName::SquareTerminal), t("session.terminal"), view == SessionView::Terminal && self.code.is_none(), cx).on_click(cx.listener(move |this, _, _, cx| this.set_view(&r2, SessionView::Terminal, cx))));
        let changes_btn = div()
            .id("changes-toggle")
            .debug_selector(|| "changes-toggle".into())
            .h(px(24.))
            .ml(px(8.))
            .px(px(8.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(6.))
            .rounded(px(6.))
            .cursor_pointer()
            .when(changes_open, |d| d.bg(p.active))
            .hover(|s| s.bg(p.hover))
            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(format!("{} · Ctrl \\", t("changes.title"))).build(w, cx))
            .child(ico(IconName::PanelRight, 12., p.fg2))
            .when(added + removed > 0, |d| d.child(nums(added, removed, cx)))
            .on_click(cx.listener(move |this, _, _, cx| this.set_changes_open(!changes_open, cx)));
        row()
            .h(px(64.))
            .flex_none()
            .pl(px(16.))
            .pr(px(12.))
            .gap(px(12.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(avatar(glyph, Some(status), 36., cx))
            .child(
                col()
                    .min_w_0()
                    .flex_1()
                    .child(self.title_view(r, cx))
                    .child(meta),
            )
            .child(
                row()
                    .flex_none()
                    .gap(px(4.))
                    // Restart chip on an agent that exited.
                    .when(!r.state.is_live() && r.state != cosmo_core::orchestrator::RunState::Queued, |d| {
                        let id = r.id.clone();
                        d.child(btn_icon("s-restart", IconName::RotateCw, t("session.restart"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.restart(id.clone(), cx))))
                    })
                    .child(self.header_menu_button(r, HeaderMenu::Handoff, cx))
                    .child(self.header_menu_button(r, HeaderMenu::Look, cx))
                    // Computer use, per session, off until turned on.
                    .child(crate::computer_host::session_toggle(&r.id, cx))
                    .child(segs)
                    .child(changes_btn)
                    .when(r.state.is_live(), |d| {
                        d.child(icon_button_sized("s-stop", IconName::Square, t("agents.stop"), 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| this.stop(id.clone(), cx))))
                    }),
            )
            .into_any_element()
    }

    /// The session's title; a click renames it (Enter keeps, Esc drops).
    fn title_view(&mut self, r: &RunInfo, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if let Some(input) = self.renaming.clone() {
            return div()
                .h(px(20.))
                .text_size(px(14.))
                .font_weight(FontWeight::SEMIBOLD)
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                    if ev.keystroke.key == "escape" {
                        this.renaming = None;
                        cx.notify();
                        cx.stop_propagation();
                    }
                }))
                .child(gpui_kit::component::input::Input::new(&input).appearance(false))
                .into_any_element();
        }
        let (id, title) = (r.id.clone(), r.title.clone());
        div()
            .id("s-title")
            .text_size(px(14.))
            .line_height(px(20.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(p.fg)
            .truncate()
            .cursor_pointer()
            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("session.rename")).build(w, cx))
            .child(r.title.clone())
            .on_click(cx.listener(move |this, _, window, cx| this.start_rename(&id, &title, window, cx)))
            .into_any_element()
    }

    fn start_rename(&mut self, id: &str, title: &str, window: &mut Window, cx: &mut Context<Self>) {
        let input = cx.new(|cx| InputState::new(window, cx).default_value(title.to_string()));
        let id = id.to_string();
        self._subs.push(cx.subscribe_in(&input, window, move |this, input, ev: &InputEvent, _, cx| match ev {
            InputEvent::PressEnter { .. } => {
                let name = input.read(cx).value().trim().to_string();
                this.renaming = None;
                let id = id.clone();
                this.state.update(cx, |s, cx| {
                    if let Some(o) = s.orch.as_mut()
                        && let Err(e) = o.rename(&id, &name)
                    {
                        s.toast(format!("{e}"), true);
                    }
                    s.changed();
                    cx.notify();
                });
            }
            InputEvent::Blur => {
                this.renaming = None;
                cx.notify();
            }
            _ => {}
        }));
        let focus = input.read(cx).focus_handle(cx);
        window.focus(&focus, cx);
        input.update(cx, |s, cx| s.select_all(window, cx));
        self.renaming = Some(input);
        cx.notify();
    }

    fn restart(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if let Some(o) = s.orch.as_mut()
                && let Err(e) = o.restart(&id)
            {
                s.toast(format!("{e}"), true);
            }
            s.changed();
            cx.notify();
        });
    }

    /// Hand off to another agent: a new session seeded from this one.
    fn handoff(&mut self, id: String, agent: cosmo_core::providers::AgentKind, cx: &mut Context<Self>) {
        self.header_menu = None;
        self.state.update(cx, |s, cx| {
            let res = match s.orch.as_mut() {
                Some(o) => o.handoff(&id, agent),
                None => Err(anyhow::anyhow!("no workspace")),
            };
            match res {
                Ok(new) => {
                    s.selected_run = Some(new);
                    s.toast(tf("handoff.started", &[("agent", agent.label())]), false);
                }
                Err(e) => s.toast(format!("{e}"), true),
            }
            s.changed();
            cx.notify();
        });
    }

    fn set_look(&mut self, f: impl FnOnce(&mut crate::prefs::ChatLook), cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            f(&mut s.prefs.chat);
            s.save_prefs();
            cx.notify();
        });
        cx.notify();
    }

    /// The header's Hand off and chat appearance menus.
    fn header_menu_button(&self, r: &RunInfo, which: HeaderMenu, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (id, icon, tip) = match which {
            HeaderMenu::Handoff => ("s-handoff", IconName::ArrowRightLeft, t("handoff.menu")),
            HeaderMenu::Look => ("s-look", IconName::Type, t("chat.look")),
        };
        let open = self.header_menu == Some(which);
        let button = icon_button_sized(id, icon, tip, 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| {
            this.header_menu = if this.header_menu == Some(which) { None } else { Some(which) };
            cx.notify();
        }));
        if !open {
            return button.into_any_element();
        }
        let mut items: Vec<AnyElement> = Vec::new();
        match which {
            HeaderMenu::Handoff => {
                items.push(menu_label(t("handoff.hint"), cx));
                let enabled = crate::ui::agent_picker::enabled_agents(&self.state.read(cx).config);
                for (i, k) in enabled.into_iter().enumerate() {
                    let run = r.id.clone();
                    items.push(
                        menu_row(("handoff-to", i), Some(agent_glyph(k, 14., cx)), k.label(), None, k == r.agent, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.handoff(run.clone(), k, cx)))
                            .into_any_element(),
                    );
                }
            }
            HeaderMenu::Look => {
                let look = self.state.read(cx).prefs.chat;
                items.push(menu_label(t("chat.text_size"), cx));
                items.push(
                    row()
                        .gap(px(6.))
                        .px(px(8.))
                        .py(px(4.))
                        .child(icon_button_sized("look-smaller", IconName::Minus, t("chat.smaller"), 24., 12., cx).on_click(cx.listener(|this, _, _, cx| this.set_look(|l| l.text_size = (l.text_size - 1.).max(11.), cx))))
                        .child(div().w(px(40.)).text_center().text_size(px(12.)).text_color(p.fg2).child(format!("{:.0}px", look.text_size)))
                        .child(icon_button_sized("look-larger", IconName::Plus, t("chat.larger"), 24., 12., cx).on_click(cx.listener(|this, _, _, cx| this.set_look(|l| l.text_size = (l.text_size + 1.).min(20.), cx))))
                        .into_any_element(),
                );
                items.push(menu_label(t("chat.width"), cx));
                for (i, w) in crate::prefs::ChatWidth::ALL.into_iter().enumerate() {
                    items.push(
                        menu_item(("look-width", i), t(w.key()), look.width == w, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.set_look(|l| l.width = w, cx)))
                            .into_any_element(),
                    );
                }
                items.push(menu_sep(cx));
                items.push(
                    menu_item("look-reset", t("chat.look_reset"), false, cx)
                        .on_click(cx.listener(|this, _, _, cx| this.set_look(|l| *l = crate::prefs::ChatLook::default(), cx)))
                        .into_any_element(),
                );
            }
        }
        col()
            .child(button)
            .child(menu_w(items, 220., cx.listener(|this, _, _, cx| {
                this.header_menu = None;
                cx.notify();
            }), cx))
            .into_any_element()
    }

    // ---- terminal -------------------------------------------------------------

    /// The Terminal view: the live terminal, or, when the session has none
    /// (finished or restored), what it printed with the composer under it,
    /// which resumes it.
    fn terminal_view(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let pane = self.terminal_pane(r, window, cx);
        if self.state.read(cx).orch.as_ref().is_some_and(|o| o.has_terminal(&r.id)) {
            return pane;
        }
        let composer = self.composer_card(r, window, cx);
        col()
            .size_full()
            .min_w_0()
            .child(div().flex_1().min_h_0().flex().child(pane))
            .child(div().flex_none().pb(px(16.)).px(px(32.)).child(composer))
            .into_any_element()
    }

    fn terminal_pane(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let term = self.terminal_for(r, window, cx);
        let command = cosmo_core::providers::AgentKind::spec(r.agent).command.to_string();
        let header = row()
            .h(px(32.))
            .flex_none()
            .pl(px(12.))
            .pr(px(8.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.card_line)
            .text_size(px(12.))
            .text_color(p.fg3)
            .child(ico(IconName::ChevronRight, 12., p.fg3))
            .child(command)
            .child(div().flex_1());
        let body: AnyElement = match term {
            Some(t) => div().flex_1().min_h_0().flex().child(t).into_any_element(),
            None => {
                let log = self.state.read(cx).orch.as_ref().map(|o| o.log(&r.id)).unwrap_or_default();
                if log.is_empty() {
                    div().flex_1().child(empty(IconName::SquareTerminal, t("session.no_terminal"), "", cx)).into_any_element()
                } else {
                    scroll("run-log")
                        .flex_1()
                        .p(px(12.))
                        .font_family(crate::fonts::MONO)
                        .text_size(px(12.5))
                        .line_height(px(19.))
                        .text_color(p.t_fg)
                        .children(log.into_iter().rev().take(400).collect::<Vec<_>>().into_iter().rev().map(|l| div().whitespace_nowrap().child(l)))
                        .into_any_element()
                }
            }
        };
        div()
            .flex_1()
            .min_w_0()
            .h_full()
            .p(px(12.))
            .bg(p.sheet)
            .child(
                col()
                    .size_full()
                    .rounded(px(10.))
                    .bg(p.term_bg)
                    .border_1().border_color(p.card_line)
                    .overflow_hidden()
                    .child(header)
                    .child(body),
            )
            .into_any_element()
    }

    fn empty_state(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let has_ws = self.state.read(cx).ws.is_some();
        col()
            .size_full()
            .items_center()
            .justify_center()
            .gap(px(12.))
            .child(ico(IconName::MessageSquare, 20., p.fg4))
            .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(t("agents.none")))
            .when(has_ws, |d| {
                d.child(
                    row()
                        .gap(px(8.))
                        .child(btn("empty-session", t("session.new"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.state.update(cx, |s, cx| {
                                s.request(UiRequest::Launch(crate::state::LaunchOpts { session: true, ..Default::default() }));
                                cx.notify();
                            })
                        })))
                        .child(btn("empty-new", t("task.new"), Btn::Primary, false, cx).child(div().text_size(px(11.)).opacity(0.75).child("Ctrl N")).on_click(cx.listener(|this, _, _, cx| {
                            this.state.update(cx, |s, cx| {
                                s.request(UiRequest::NewTask(String::new()));
                                cx.notify();
                            })
                        }))),
                )
            })
            .into_any_element()
    }
}

pub(crate) fn short_agent(r: &RunInfo) -> &'static str {
    let l = r.agent.label();
    l.split_whitespace().next().unwrap_or(l)
}

impl Focusable for AgentsView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for AgentsView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let Some(r) = self.run(cx) else { return div().size_full().child(self.empty_state(cx)).into_any_element() };
        if let Some(spec) = self.dev_code.take() {
            let (path, lines) = spec.split_once(':').map(|(p, l)| (p.to_string(), Some(l.to_string()))).unwrap_or((spec, None));
            self.open_code(Some(path), false, window, cx);
            if let (Some(code), Some((a, b))) = (self.code.clone(), lines.as_deref().and_then(|l| l.split_once('-'))) {
                let (a, b) = (a.parse().unwrap_or(1), b.parse().unwrap_or(1));
                code.update(cx, |c, cx| c.select_lines(a, b, cx));
            }
        }
        let view = self.view_of(&r, cx);
        let changes_open = self.state.read(cx).prefs.changes_open && self.code.is_none();
        let header = self.header(&r, view, cx);
        let main: AnyElement = if let Some(code) = self.code.clone() {
            let with_chat = code.read(cx).sent_once();
            if with_chat {
                row()
                    .size_full()
                    .child(div().h_full().min_w_0().flex_basis(relative(0.6)).flex_grow(1.).child(code))
                    .child(div().w(px(1.)).h_full().bg(p.sheet_line))
                    .child(div().h_full().min_w_0().flex_basis(relative(0.4)).flex_grow(1.).flex().child(self.chat_column(&r, true, window, cx)))
                    .into_any_element()
            } else {
                code.into_any_element()
            }
        } else {
            match view {
                SessionView::Chat => self.chat_column(&r, false, window, cx),
                SessionView::Terminal => self.terminal_view(&r, window, cx),
            }
        };
        // Opening a session, or switching it to its chat or to code, fades
        // the new content in; the terminal appears at once (never animated).
        let main = div().flex_1().h_full().min_w_0().flex().child(main);
        let motion_key = match (self.code.is_some(), view) {
            (true, _) => Some(format!("sess-code-{}", r.id)),
            // Not while the chat shows the agent's own terminal either.
            (false, SessionView::Chat) if !self.shows_cli(&r, false, cx) => Some(format!("sess-chat-{}", r.id)),
            (false, _) => None,
        };
        let main: AnyElement = match motion_key {
            Some(key) => crate::ui::motion::enter(main, SharedString::from(key), 0., 6., crate::ui::motion::BASE).into_any_element(),
            None => main.into_any_element(),
        };
        let shown = r.id.clone();
        col()
            .id("session")
            .debug_selector(move || format!("session-view-{shown}"))
            .size_full()
            .child(header)
            .child(row().flex_1().min_h_0().items_start().child(main).when(changes_open, |d| d.child(self.changes.clone())))
            .into_any_element()
    }
}
