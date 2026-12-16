//! Agents (home): the selected agent session. A 64 px header (avatar,
//! title, one meta line; Chat / Terminal, changes, stop), the
//! session body (chat, the agent's terminal framed inside the sheet, or both
//! side by side with a drag handle), the code viewer, and the Changes panel.
//!
//! The view is the `session` script (`ui/surfaces/session.js`, with
//! `ui/session/*`); this entity is its controller: it keeps the session's
//! state, builds what the script draws ([`model`]) and does what it asks
//! ([`Op`]). Rust draws the natives ([`natives`]): the composer's text area
//! with its keys, the agent's terminal, the code viewer and the Changes
//! panel, selectable text, the annotation canvas.

mod annotate;
pub mod changes;
mod chat;
mod chat_extras;
mod composer;
mod model;
pub(crate) mod natives;

pub use chat::diff_list_shared;
pub(crate) use chat::bind_keys;
pub mod code;
pub mod highlight;

use crate::jsui;
use crate::prefs::SessionView;
use crate::state::{AppState, UiRequest};
use crate::ui::terminal::TerminalView;
use crate::ui::*;
use changes::{ChangesEvent, ChangesPanel};
use code::{CodeEvent, CodeViewer};
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::providers::Permission;
use cosmo_core::term::TermSession;
use gpui_kit::component::input::{InputEvent, TextareaState};
use gpui_kit::*;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub struct AgentsView {
    state: Entity<AppState>,
    /// The number the script and the natives know this view by.
    v: u64,
    focus: FocusHandle,
    /// The shown run's terminal view, with the terminal it draws: a
    /// restarted run has a new terminal, and its old view would show the
    /// dead one.
    terminals: HashMap<String, (Arc<TermSession>, Entity<TerminalView>)>,
    composer: Entity<TextareaState>,
    /// What each other session's composer held when the view left it (the
    /// composer is one field, the draft is the session's).
    drafts: HashMap<String, String>,
    /// An Enter of the message box is being handled: one key press reaches
    /// the field twice (its action propagates and a second binding of the
    /// same key takes it again), and the second must not act on the
    /// emptied box (Ctrl+Enter there steers the first queued message).
    entering: bool,
    /// The view each session shows now (Chat / Terminal).
    views: HashMap<String, SessionView>,
    changes: Entity<ChangesPanel>,
    code: Option<Entity<CodeViewer>>,
    /// The open code viewer's events (one at a time, not one per opening).
    code_sub: Option<Subscription>,
    /// Runs whose earlier chat steps are unfolded.
    unfolded: HashSet<String>,
    /// Tool cards unfolded: (run, item index).
    open_tools: HashSet<(String, usize)>,
    shown_run: Option<String>,
    /// The composer's current placeholder (set only when it changes).
    placeholder: String,
    /// The composer's width when last drawn: a narrow one gets the short
    /// placeholder (without the agent's name), not one cut at its edge.
    pub(super) composer_width: std::rc::Rc<std::cell::Cell<f32>>,
    /// Developer aid for screenshots: `COSMO_START_VIEW=chat|terminal`
    /// and `COSMO_START_CODE=<path>[:<from>-<to>]` (opens the code viewer).
    dev_view: Option<SessionView>,
    dev_code: Option<String>,
    /// (run, item count) last drawn: new items scroll the chat down.
    chat_seen: (String, usize),
    /// Moves the chat to its end (a count the script follows).
    bottom_n: u64,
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
    /// The composer's `@` / `/` picker.
    picker: Option<composer::Picker>,
    /// Scroll the picker to its chosen row (a count the script follows):
    /// after ↑/↓ or a new list, not on every draw, so the wheel can move it.
    picker_follow: u64,
    /// Workspace files for `@` (per folder), and `/` rows (per agent and
    /// folder), with when they were read (a picker opened later reads them
    /// again: new files and skills show up).
    mention_files: HashMap<std::path::PathBuf, (std::time::Instant, Vec<(String, bool)>)>,
    slash_rows: HashMap<(String, std::path::PathBuf), (std::time::Instant, Vec<cosmo_core::session::composer::SlashItem>)>,
    /// A queued message being edited in the composer: (run, its id).
    editing_queued: Option<(String, u64)>,
    /// Replying to a message: (run, chat item, quote).
    reply: Option<(String, usize, String)>,
    /// Up / Down recall: the sent prompt shown now (index into them).
    recall: Option<usize>,
    /// Text Cosmo put in the composer itself (its change is not typing).
    programmatic: Option<String>,
    /// Find in chat (Ctrl+F): the query (`Some` while the bar is open), the
    /// current match, and a count that gives the field the keyboard.
    find: Option<String>,
    find_at: usize,
    find_focus: u64,
    /// Long messages unfolded, and runs of steps opened: (run, item index).
    open_msgs: HashSet<(String, usize)>,
    open_steps: HashSet<(String, usize)>,
    /// The plan panel above the composer is folded.
    plan_folded: bool,
    /// Scroll the chat to this item (find, the reply strip): the item, and
    /// a count the script follows.
    jump: Option<usize>,
    jump_n: u64,
    /// The last scroll asked for: (its count, the row).
    jump_to: (u64, usize),
    /// Renaming the session in the header.
    renaming: bool,
    /// A Claude subagent's transcript shown over the chat: (run, title, turns).
    subagent: Option<(String, String, Vec<cosmo_core::session::history::Turn>)>,
    /// Fork / rewind asks, Mermaid pictures, image annotation ([`chat_extras`]).
    extras: chat_extras::ChatExtras,
    /// Always this session (a tab of `places::tabs`), not the selected one.
    pinned: Option<String>,
    /// The printed log of the shown session without a terminal, and what
    /// it was read for (see `run_log`).
    log_cache: Option<(LogKey, Vec<String>)>,
    /// The chat's item rows as last made (see `model::RowsMemo`).
    rows_memo: Option<model::RowsMemo>,
    _subs: Vec<Subscription>,
}

/// What a printed log was read for: the session, its state, when it
/// ended and its last line (see `model::run_log`).
type LogKey = (String, cosmo_core::orchestrator::RunState, Option<i64>, String);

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

/// What the session script asks for (`emit("op", { op, ... })`).
#[derive(Deserialize, Debug, Clone)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Op {
    // The header.
    View { chat: bool },
    ChangesToggle,
    Stop,
    Restart,
    Handoff { agent: String },
    LookSize { larger: bool },
    LookWidth { i: usize },
    LookReset,
    Computer,
    RenameStart,
    RenameSave { text: String },
    RenameCancel,
    NewSession,
    NewTask,
    // The conversation.
    Unfold,
    Steps { ix: usize },
    Tool { ix: usize },
    Fold { ix: usize },
    Decide { ix: usize, allow: bool },
    Answer { ix: usize, opt: usize },
    SubOpen { ix: usize },
    SubBack,
    LimitSkip,
    OpenTerminal,
    Copy { text: String },
    DiagramCode { key: String },
    /// A chat diff card's whole file, in the code viewer.
    OpenDiff { ix: usize },
    Fork { ix: usize },
    Rewind { ix: usize },
    RewindFiles,
    RewindCancel,
    RewindGo,
    Menu { x: f32, y: f32, ix: Option<usize> },
    MenuCopy,
    MenuAdd,
    MenuReply,
    MenuCopyMsg,
    FindQuery { text: String },
    FindStep { back: bool },
    FindClose,
    SignIn,
    // The composer.
    Send,
    Attach,
    Model { id: String },
    Access { i: usize },
    /// `None`: the System default account.
    Account { id: Option<String> },
    StripClose,
    StripJump,
    /// `id`: the queued message's id (0 for Send all and Resume).
    Queue {
        action: String,
        #[serde(default)]
        id: u64,
    },
    PlanFold,
    Pick { i: usize },
    Unattach { path: String },
    Annotate { path: String },
    // Annotating an image.
    AnTool { boxed: bool },
    AnNote { id: u64, text: String },
    AnRemove { id: u64 },
    AnClose,
    AnDone,
}

impl AgentsView {
    /// The chat's text size (Settings › chat look; 13 px by default): the
    /// messages, the composer and what is attached to it.
    pub(super) fn chat_text(&self, cx: &App) -> f32 {
        self.state.read(cx).prefs.chat.text_size
    }

    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::register(cx);
        let v = natives::next_id();
        let me = cx.entity().downgrade();
        natives::add_session(cx, v, me);
        // Several lines: Enter sends, Shift+Enter starts a new one (chat::bind_keys).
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
                InputEvent::PressEnter { secondary, shift } if *secondary || !*shift => {
                    if this.entering {
                        return;
                    }
                    this.entering = true;
                    cx.defer_in(window, |this, _, _| this.entering = false);
                    this.send(*secondary, window, cx);
                }
                InputEvent::Change => this.composer_changed(window, cx),
                // The card's focus ring follows the field.
                InputEvent::Focus | InputEvent::Blur => cx.notify(),
                _ => {}
            }),
            cx.subscribe_in(&changes, window, |this, _, ev: &ChangesEvent, window, cx| match ev {
                ChangesEvent::Open(path) => this.open_code(Some(path.clone()), true, window, cx),
                ChangesEvent::Close => this.set_changes_open(false, cx),
            }),
        ];
        let mut this = Self {
            state,
            v,
            focus: cx.focus_handle(),
            terminals: HashMap::new(),
            composer,
            drafts: HashMap::new(),
            entering: false,
            views: HashMap::new(),
            changes,
            code: None,
            code_sub: None,
            unfolded: HashSet::new(),
            open_tools: HashSet::new(),
            shown_run: None,
            placeholder: String::new(),
            composer_width: Default::default(),
            chat_seen: (String::new(), 0),
            bottom_n: 0,
            chat_known: HashMap::new(),
            chat_new: HashMap::new(),
            inline_term: None,
            chat_menu: None,
            picker: None,
            picker_follow: 0,
            mention_files: HashMap::new(),
            slash_rows: HashMap::new(),
            editing_queued: None,
            reply: None,
            recall: None,
            programmatic: None,
            find: None,
            find_at: 0,
            find_focus: 0,
            open_msgs: HashSet::new(),
            open_steps: HashSet::new(),
            plan_folded: false,
            jump: None,
            jump_n: 0,
            jump_to: (0, 0),
            renaming: false,
            subagent: None,
            extras: Default::default(),
            dev_view: std::env::var("COSMO_START_VIEW").ok().and_then(|v| match v.as_str() {
                "chat" => Some(SessionView::Chat),
                "terminal" => Some(SessionView::Terminal),
                _ => None,
            }),
            dev_code: std::env::var("COSMO_START_CODE").ok().filter(|v| !v.is_empty()),
            pinned: None,
            log_cache: None,
            rows_memo: None,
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
    pub(super) fn retarget(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let run = self.run(cx);
        let id = run.as_ref().map(|r| r.id.clone());
        if id != self.shown_run {
            // The composer's draft stays with its session; one being a
            // queued message's edit is dropped (the message stays queued),
            // never sent to the next session.
            let draft = self.composer.read(cx).value().to_string();
            if let Some(old) = self.shown_run.take()
                && self.editing_queued.is_none()
                && !draft.trim().is_empty()
            {
                self.drafts.insert(old, draft.clone());
            }
            let next = id.as_ref().and_then(|id| self.drafts.remove(id)).unwrap_or_default();
            if next != draft {
                self.set_composer(next, window, cx);
            }
            self.shown_run = id.clone();
            self.code = None;
            self.picker = None;
            self.editing_queued = None;
            self.reply = None;
            self.recall = None;
            self.renaming = false;
            self.subagent = None;
            self.find = None;
            self.chat_menu = None;
            self.extras.annotate = None;
        }
        self.prune(id.as_deref(), cx);
        // The run's folder moves to its worktree once that exists.
        let ws_root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let base = self.state.read(cx).base.clone();
        self.changes.update(cx, |c, cx| c.show(run.as_ref().map(|r| (r.id.clone(), r.cwd.clone())), ws_root, base, cx));
        if let Some(r) = &run {
            // A finished session resumes when it gets a message. A narrow
            // composer says it without the agent's name (the header has it).
            let full = tf("chat.reply_to", &[("agent", short_agent(r))]);
            let fs = self.state.read(cx).prefs.chat.text_size;
            let room = self.composer_width.get();
            let text = if room > 0. && full.chars().count() as f32 * fs * 0.55 > room - 12. { t("chat.reply") } else { full };
            if self.placeholder != text {
                self.placeholder = text.clone();
                self.composer.update(cx, |s, cx| s.set_placeholder(text, window, cx));
            }
        }
    }

    /// Forget what is kept per session for sessions that are gone, and
    /// every terminal view but the shown session's: each one polls its
    /// terminal every frame while it lives.
    fn prune(&mut self, shown: Option<&str>, cx: &App) {
        self.terminals.retain(|id, _| Some(id.as_str()) == shown);
        let live: HashSet<&str> = self.state.read(cx).runs.iter().map(|r| r.id.as_str()).collect();
        self.views.retain(|id, _| live.contains(id.as_str()));
        self.unfolded.retain(|id| live.contains(id.as_str()));
        self.drafts.retain(|id, _| live.contains(id.as_str()));
        self.chat_known.retain(|id, _| live.contains(id.as_str()));
        self.chat_new.retain(|(id, _), _| live.contains(id.as_str()));
        self.extras.attachments.retain(|id, _| live.contains(id.as_str()));
        for set in [&mut self.open_tools, &mut self.open_msgs, &mut self.open_steps] {
            set.retain(|(id, _)| live.contains(id.as_str()));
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
                self.code_sub = Some(cx.subscribe_in(&v, window, |this, _, ev: &CodeEvent, _, cx| match ev {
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
            // Ctrl+Enter on an empty draft steers the first queued message.
            if steer && let Some(first) = self.state.update(cx, |s, _| s.chat(&run.id).and_then(|c| c.queued_ids.first().copied())) {
                self.queue_action(&run.id, composer::QueueAction::Steer(first), window, cx);
            }
            return;
        }
        let draft = self.composer.read(cx).value().to_string();
        self.set_composer(String::new(), window, cx);
        self.recall = None;
        if let Some((rid, qid)) = self.editing_queued.take()
            && rid == run.id
        {
            let edited = self.state.update(cx, |s, cx| {
                let edited = s.orch.as_mut().is_some_and(|o| o.edit_queued(&rid, qid, &text));
                if !edited {
                    // Sent (or merged) while it was being edited: the edit
                    // goes back in the box, never lost and never sent unasked.
                    s.toast(t("chat.queued_edit_sent"), false);
                }
                s.changed();
                cx.notify();
                edited
            });
            if !edited {
                if !attached.is_empty() {
                    self.extras.attachments.insert(run.id.clone(), attached);
                }
                self.set_composer(draft, window, cx);
            }
            return;
        }
        let reply = self.reply.take();
        let text = match &reply {
            Some((rid, _, quote)) if *rid == run.id => format!("{quote}\n\n{text}"),
            _ => text,
        };
        let question = self.state.read(cx).inbox.iter().find(|i| {
            i.run_id.as_deref() == Some(&run.id) && i.state == cosmo_core::inbox::InboxState::Open && i.kind == cosmo_core::inbox::InboxKind::Question
        });
        let qid = question.map(|q| q.id.clone());
        let sent = self.state.update(cx, |s, cx| {
            // An open question takes the reply; otherwise the session gets it
            // (a finished one resumes).
            let res = match (qid, s.orch.as_mut()) {
                (Some(q), _) => s.answer(&q, &text),
                (None, Some(o)) => o.send_from_chat(&run.id, &text, steer),
                (None, None) => Err(anyhow::anyhow!("no workspace")),
            };
            s.changed();
            if let Err(e) = &res {
                s.toast(format!("{e}"), true);
            }
            cx.notify();
            res.is_ok()
        });
        if !sent {
            // Nothing went: the message, its images and the reply come back
            // to try again, rather than being lost with the emptied box.
            self.set_composer(draft, window, cx);
            if !attached.is_empty() {
                self.extras.attachments.entry(run.id.clone()).or_default().splice(0..0, attached);
            }
            self.reply = reply;
        }
    }

    fn terminal_for(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> Option<Entity<TerminalView>> {
        let session = self.state.read(cx).orch.as_ref().and_then(|o| o.terminal(&r.id))?;
        let live = r.state.is_live();
        // A view of an earlier terminal of the run (Restart, a resume) is
        // replaced: it would show the dead one.
        let view = match self.terminals.get(&r.id) {
            Some((drawn, view)) if Arc::ptr_eq(drawn, &session) => view.clone(),
            _ => {
                let view = cx.new(|cx| {
                    let mut v = TerminalView::new(session.clone(), live, window, cx);
                    // Paths the agent prints resolve against its folder (links).
                    v.set_cwd(r.cwd.clone());
                    v
                });
                self.terminals.insert(r.id.clone(), (session, view.clone()));
                view
            }
        };
        view.update(cx, |v, _| v.set_live(live));
        Some(view)
    }

    fn start_rename(&mut self, cx: &mut Context<Self>) {
        self.renaming = true;
        cx.notify();
    }

    /// Enter in the title field: the new name; Esc or a click away: none.
    fn end_rename(&mut self, name: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if !self.renaming {
            return;
        }
        self.renaming = false;
        window.focus(&self.focus, cx);
        if let (Some(name), Some(r)) = (name, self.run(cx)) {
            let name = name.trim().to_string();
            self.state.update(cx, |s, cx| {
                if let Some(o) = s.orch.as_mut()
                    && let Err(e) = o.rename(&r.id, &name)
                {
                    s.toast(format!("{e}"), true);
                }
                s.changed();
                cx.notify();
            });
        }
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

    fn toast(&self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    /// Give the keyboard to the composer.
    fn focus_composer(&self, window: &mut Window, cx: &mut Context<Self>) {
        let focus = self.composer.read(cx).focus_handle(cx);
        window.focus(&focus, cx);
    }

    /// What the script asked for.
    fn op(&mut self, op: Op, window: &mut Window, cx: &mut Context<Self>) {
        let Some(r) = self.run(cx) else {
            match op {
                Op::NewSession => self.state.update(cx, |s, cx| {
                    s.request(UiRequest::Launch(crate::state::LaunchOpts { session: true, ..Default::default() }));
                    cx.notify();
                }),
                Op::NewTask => self.state.update(cx, |s, cx| {
                    s.request(UiRequest::NewTask(String::new()));
                    cx.notify();
                }),
                _ => {}
            }
            return;
        };
        match op {
            Op::View { chat } => self.set_view(&r, if chat { SessionView::Chat } else { SessionView::Terminal }, cx),
            Op::ChangesToggle => {
                let open = self.state.read(cx).prefs.changes_open;
                self.set_changes_open(!open, cx);
            }
            Op::Stop => self.stop(r.id.clone(), cx),
            Op::Restart => self.restart(r.id.clone(), cx),
            Op::Handoff { agent } => {
                if let Some(k) = cosmo_core::providers::AgentKind::from_id(&agent) {
                    self.handoff(r.id.clone(), k, cx);
                }
            }
            Op::LookSize { larger } => self.set_look(|l| l.text_size = if larger { (l.text_size + 1.).min(20.) } else { (l.text_size - 1.).max(11.) }, cx),
            Op::LookWidth { i } => {
                if let Some(w) = crate::prefs::ChatWidth::ALL.get(i).copied() {
                    self.set_look(|l| l.width = w, cx);
                }
            }
            Op::LookReset => self.set_look(|l| *l = crate::prefs::ChatLook::default(), cx),
            Op::Computer => {
                let on = cosmo_core::computer::session_allowed(&r.id);
                if let Err(e) = cosmo_core::computer::set_session_allowed(&r.id, !on) {
                    cosmo_core::store::log_warn(&format!("computer use setting: {e:#}"));
                }
                cx.notify();
            }
            Op::RenameStart => self.start_rename(cx),
            Op::RenameSave { text } => self.end_rename(Some(text), window, cx),
            Op::RenameCancel => self.end_rename(None, window, cx),
            Op::NewSession | Op::NewTask => {}
            Op::Unfold => {
                self.unfolded.insert(r.id.clone());
                cx.notify();
            }
            Op::Steps { ix } => toggle(&mut self.open_steps, (r.id.clone(), ix), cx),
            Op::Tool { ix } => {
                // A drag that selected some of the line is not a click.
                if !gpui_kit::base::TextSelection::has_selection(window, cx) {
                    toggle(&mut self.open_tools, (r.id.clone(), ix), cx);
                }
            }
            Op::Fold { ix } => toggle(&mut self.open_msgs, (r.id.clone(), ix), cx),
            Op::Decide { ix, allow } => {
                let answer = self.state.update(cx, |s, _| s.chat(&r.id).and_then(|c| c.entries.get(ix).and_then(|e| chat::open_approval(&r.id, e))));
                if let Some(a) = answer {
                    self.decide(a, allow, cx);
                }
            }
            Op::Answer { ix, opt } => self.answer_option(&r, ix, opt, cx),
            Op::SubOpen { ix } => {
                let call = self.state.update(cx, |s, _| {
                    s.chat(&r.id).and_then(|c| match c.entries.get(ix).map(|e| &e.item) {
                        Some(cosmo_core::session::ChatItem::ToolCall { id, input, .. }) => Some((id.clone(), input.clone())),
                        _ => None,
                    })
                });
                if let Some((call, title)) = call {
                    self.open_subagent(&r, &call, title, cx);
                }
            }
            Op::SubBack => {
                self.subagent = None;
                cx.notify();
            }
            Op::LimitSkip => self.state.update(cx, |s, cx| {
                if let Some(o) = s.orch.as_mut() {
                    o.skip_continue(&r.id);
                }
                s.changed();
                cx.notify();
            }),
            Op::OpenTerminal => self.set_view(&r, SessionView::Terminal, cx),
            Op::Copy { text } => {
                cx.write_to_clipboard(ClipboardItem::new_string(text));
                self.toast(t("chat.copied"), false, cx);
            }
            Op::DiagramCode { key } => {
                self.extras.show_code(&key);
                cx.notify();
            }
            Op::OpenDiff { ix } => {
                let file = self.state.update(cx, |s, _| {
                    s.chat(&r.id).and_then(|c| match c.entries.get(ix).map(|e| &e.item) {
                        Some(cosmo_core::session::ChatItem::Diff { file, .. }) => Some(file.clone()),
                        _ => None,
                    })
                });
                if let Some(file) = file {
                    self.open_code(Some(shown_path(&file, &r.cwd)), true, window, cx);
                }
            }
            Op::Fork { ix } => self.fork_from(&r.id, Some(ix), None, cx),
            Op::Rewind { ix } => self.ask_rewind(&r.id, ix, cx),
            Op::RewindFiles => {
                self.extras.toggle_rewind_files();
                cx.notify();
            }
            Op::RewindCancel => {
                self.extras.cancel_rewind();
                cx.notify();
            }
            Op::RewindGo => self.do_rewind(window, cx),
            Op::Menu { x, y, ix } => {
                let text = gpui_kit::base::TextSelection::selected_text(window, cx);
                if !text.trim().is_empty() || ix.is_some() {
                    let at = point(px(x), px(y));
                    let entries = self.chat_menu_entries(&r, &text, ix, cx);
                    self.chat_menu = Some((at, text, ix));
                    crate::ui::context_menu::open(at, entries, window, cx);
                }
            }
            Op::MenuCopy | Op::MenuAdd | Op::MenuReply | Op::MenuCopyMsg => self.menu_pick(&r, op, window, cx),
            Op::FindQuery { text } => {
                self.find = Some(text);
                self.find_at = 0;
                self.jump_to_match();
                cx.notify();
            }
            Op::FindStep { back } => {
                self.find_at = if back { self.find_at.wrapping_sub(1) } else { self.find_at.wrapping_add(1) };
                self.jump_to_match();
                cx.notify();
            }
            Op::FindClose => self.close_find(window, cx),
            Op::SignIn => {
                let config = self.state.read(cx).config.clone();
                crate::overlays::agent_login::sign_in(r.agent, cosmo_core::agent_auth::Action::Login, &config, cx);
            }
            Op::Send => self.send(false, window, cx),
            Op::Attach => self.attach(window, cx),
            Op::Model { id } => self.change_session(&r.id, chat::SessionChange::Model(id), cx),
            Op::Access { i } => {
                if let Some(a) = Permission::LEADER.get(i).copied() {
                    self.change_session(&r.id, chat::SessionChange::Access(a), cx);
                }
            }
            Op::Account { id } => self.change_session(&r.id, chat::SessionChange::Account(id), cx),
            Op::StripClose => {
                self.composer_escape(window, cx);
            }
            Op::StripJump => {
                if let Some((_, ix, _)) = self.reply.as_ref() {
                    self.jump = Some(*ix);
                    self.jump_n += 1;
                    cx.notify();
                }
            }
            Op::Queue { action, id } => {
                let a = match action.as_str() {
                    "steer" => composer::QueueAction::Steer(id),
                    "edit" => composer::QueueAction::Edit(id),
                    "delete" => composer::QueueAction::Delete(id),
                    "up" => composer::QueueAction::Up(id),
                    "down" => composer::QueueAction::Down(id),
                    "send_all" => composer::QueueAction::SendAll,
                    _ => composer::QueueAction::Resume,
                };
                self.queue_action(&r.id, a, window, cx);
            }
            Op::PlanFold => {
                self.plan_folded = !self.plan_folded;
                cx.notify();
            }
            Op::Pick { i } => self.pick(Some(i), window, cx),
            Op::Unattach { path } => {
                if let Some(list) = self.extras.attachments.get_mut(&r.id) {
                    list.retain(|a| a.path != std::path::Path::new(&path));
                }
                cx.notify();
            }
            Op::Annotate { path } => self.open_annotation(path, cx),
            Op::AnTool { boxed } => self.annotation_tool(boxed, cx),
            Op::AnNote { id, text } => self.annotation_note(id, text),
            Op::AnRemove { id } => self.annotation_remove(id, cx),
            Op::AnClose => {
                self.extras.annotate = None;
                cx.notify();
            }
            Op::AnDone => self.finish_annotation(window, cx),
        }
    }
}

/// Add `key` to `set`, or take it out when it is there.
fn toggle(set: &mut HashSet<(String, usize)>, key: (String, usize), cx: &mut Context<AgentsView>) {
    if !set.remove(&key) {
        set.insert(key);
    }
    cx.notify();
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
        let props = jsui::prof::time("session.model", || self.model(window, cx));
        let me = cx.entity().downgrade();
        jsui::surface("session", ("session-surface", self.v as usize)).props_value(props).on("op", move |p, window, cx| match serde_json::from_value::<Op>(p) {
            Ok(op) => {
                let _ = me.update(cx, |this, cx| this.op(op, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("session script: {e}")),
        })
    }
}
