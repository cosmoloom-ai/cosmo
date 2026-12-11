//! The sign-in panel: an agent's own sign-in (or sign-out) runs in a
//! terminal inside Cosmo, so nobody has to open a terminal for it
//! ([`cosmo_core::agent_auth`] says which command). The link the agent
//! prints gets an "Open in browser" button and a device code a "Copy code"
//! button; an agent that signs in only inside its own UI starts here with a
//! button that types its slash command. When the command ends (or the panel
//! closes) the agent's sign-in status is read again.
//!
//! Opened from Settings → Agents, Settings → Agents → Accounts and a chat
//! whose agent asks to sign in; drawn above every dialog (`app.rs`).

use crate::theme::pal;
use crate::ui::terminal::TerminalView;
use crate::ui::*;
use serde::Serialize;
use cosmo_core::agent_auth::{self as auth, Action, AuthLaunch, AuthState, Prompted};
use cosmo_core::config::ProviderSettings;
use cosmo_core::providers::AgentKind;
use cosmo_core::term::{self, TermSession};
use gpui_kit::*;
use std::sync::Arc;
use std::time::Duration;

/// What to run, for whom.
#[derive(Clone, Debug)]
pub struct LoginRequest {
    pub kind: AgentKind,
    /// A saved account (Claude, Codex); `None` = the normal sign-in.
    pub account: Option<String>,
    /// The account's name, shown in the title.
    pub account_label: Option<String>,
    pub action: Action,
    pub settings: ProviderSettings,
}

#[derive(Default)]
struct Panels {
    panel: Option<Entity<AgentLogin>>,
    pending: Option<LoginRequest>,
}

impl Global for Panels {}

/// Open the panel (it replaces one that is open).
pub fn open(req: LoginRequest, cx: &mut App) {
    cx.default_global::<Panels>().pending = Some(req);
    cx.refresh_windows();
}

/// The panel for `kind`'s sign-in, with the settings and the active saved
/// account (Claude, Codex) from `config`.
pub fn sign_in(kind: AgentKind, action: Action, config: &cosmo_core::config::AppConfig, cx: &mut App) {
    let account = cosmo_core::accounts::Provider::of(kind).and_then(|p| cosmo_core::accounts::get().active(p).cloned());
    open(LoginRequest { kind, account: account.as_ref().map(|a| a.id.clone()), account_label: account.map(|a| a.label), action, settings: config.provider(kind) }, cx);
}

/// Is the panel on screen?
pub fn shown(cx: &App) -> bool {
    cx.try_global::<Panels>().is_some_and(|p| p.panel.is_some() || p.pending.is_some())
}

/// The panel and its scrim, when open.
pub fn render(window: &mut Window, cx: &mut App) -> Option<AnyElement> {
    if let Some(req) = cx.default_global::<Panels>().pending.take() {
        if let Some(old) = cx.global_mut::<Panels>().panel.take() {
            old.update(cx, |p, _| p.stop());
        }
        register_natives(cx);
        let panel = cx.new(|cx| AgentLogin::new(req, window, cx));
        cx.global_mut::<Panels>().panel = Some(panel);
    }
    let panel = cx.global::<Panels>().panel.clone()?;
    if panel.read(cx).closed {
        cx.global_mut::<Panels>().panel = None;
        return None;
    }
    Some(overlay(cx).child(div().id("login-scrim").absolute().inset_0()).child(div().pt(px(72.)).child(panel)).into_any_element())
}

pub struct AgentLogin {
    req: LoginRequest,
    launch: Option<AuthLaunch>,
    session: Option<Arc<TermSession>>,
    view: Option<Entity<TerminalView>>,
    error: Option<String>,
    /// The link and code seen last (kept when they scroll away).
    found: Prompted,
    /// `Some(success)` once the command ended.
    exit: Option<bool>,
    seen: u64,
    /// "Copied" feedback for the link or the code.
    copied: Option<&'static str>,
    /// The status was being read at the last poll (its end redraws).
    was_checking: bool,
    focus_pending: bool,
    /// What had the keyboard before the panel took it (Settings, the app):
    /// it gets it back when the panel closes.
    back: Option<FocusHandle>,
    closed: bool,
    _poll: Task<()>,
}

impl AgentLogin {
    fn new(req: LoginRequest, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut this = AgentLogin {
            req,
            launch: None,
            session: None,
            view: None,
            error: None,
            found: Prompted::default(),
            exit: None,
            seen: 0,
            copied: None,
            was_checking: false,
            focus_pending: true,
            back: window.focused(cx),
            closed: false,
            _poll: Task::ready(()),
        };
        this.start(window, cx);
        this._poll = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(250)).await;
                if this.update(cx, |this, cx| this.poll(cx)).is_err() {
                    break;
                }
            }
        });
        this
    }

    /// Start the command in a terminal.
    fn start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let req = &self.req;
        // A saved account signs in in its own folder (made first).
        if let Some(account) = req.account.as_deref().and_then(|id| cosmo_core::accounts::get().get(id).cloned()) {
            let home = cosmo_core::accounts::home(&account);
            if let Err(e) = cosmo_core::accounts::prepare_home(&account, &home, &account.provider.system_home()) {
                self.error = Some(format!("{e:#}"));
                return;
            }
        }
        let program = cosmo_core::providers::resolve_command(&req.settings);
        let env = auth::command_env(req.kind, &req.settings, req.account.as_deref());
        let Some(launch) = auth::launch(req.kind, req.action, &program, env) else {
            self.error = Some(t("login.unsupported"));
            return;
        };
        let cwd = dirs_home().filter(|d| d.is_dir()).unwrap_or_else(std::env::temp_dir);
        let (cols, rows) = term::start_size();
        match TermSession::spawn(&launch.program, &launch.args, &cwd, &launch.env, cols, rows) {
            Ok(session) => {
                let view = cx.new(|cx| {
                    let mut v = TerminalView::new(session.clone(), true, window, cx);
                    v.set_cwd(cwd.clone());
                    v
                });
                self.session = Some(session);
                self.view = Some(view);
            }
            Err(e) => self.error = Some(tf("login.not_started", &[("agent", req.kind.label()), ("error", &format!("{e:#}"))])),
        }
        self.launch = Some(launch);
    }

    /// New output: look for the link and the code; the end: read the status again.
    fn poll(&mut self, cx: &mut Context<Self>) {
        let checking = auth::checking(self.req.kind, self.req.account.as_deref());
        if std::mem::replace(&mut self.was_checking, checking) != checking {
            settings_changed(cx);
            cx.notify();
        }
        let Some(session) = self.session.clone() else { return };
        let generation = session.generation();
        if generation != self.seen {
            self.seen = generation;
            let cols = session.with(|vt| vt.size().0 as usize).unwrap_or(80);
            let found = auth::scan(&session.lines(), cols);
            let mut changed = false;
            if found.url.is_some() && found.url != self.found.url {
                self.found.url = found.url;
                changed = true;
            }
            if found.code.is_some() && found.code != self.found.code {
                self.found.code = found.code;
                changed = true;
            }
            if changed {
                cx.notify();
            }
        }
        if self.exit.is_none()
            && let Some(ok) = session.try_wait()
        {
            self.exit = Some(ok);
            self.check_again();
            cx.notify();
        }
    }

    fn check_again(&self) {
        let key = cosmo_core::config::secrets::cached(self.req.kind).flatten().is_some();
        auth::refresh(auth::Probe::new(self.req.kind, &self.req.settings, self.req.account.as_deref(), key));
    }

    /// End the command (if it still runs).
    fn stop(&mut self) {
        if let Some(s) = &self.session
            && s.try_wait().is_none()
        {
            s.kill();
        }
    }

    fn close(&mut self, cx: &mut Context<Self>) {
        self.stop();
        self.check_again();
        settings_changed(cx);
        self.closed = true;
        cx.refresh_windows();
        cx.notify();
    }

    fn copy(&mut self, what: &'static str, text: String, cx: &mut Context<Self>) {
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        self.copied = Some(what);
        cx.notify();
    }

    fn title(&self) -> String {
        let agent = self.req.kind.label();
        let who = match &self.req.account_label {
            Some(a) => format!("{agent} · {a}"),
            None => agent.to_string(),
        };
        match self.req.action {
            Action::Logout => tf("login.title_out", &[("agent", &who)]),
            _ => tf("login.title", &[("agent", &who)]),
        }
    }

    /// What to do, in one line.
    fn hint(&self) -> String {
        let agent = self.req.kind.label();
        match (self.req.action, self.launch.as_ref().and_then(|l| l.in_agent.clone())) {
            (Action::Logout, Some(slash)) if !slash.is_empty() => tf("login.hint_agent_out", &[("agent", agent), ("command", &slash)]),
            (_, Some(slash)) if !slash.is_empty() => tf("login.hint_agent", &[("agent", agent), ("command", &slash)]),
            (_, Some(_)) => tf("login.hint_agent_asks", &[("agent", agent)]),
            (Action::Logout, None) => tf("login.hint_out", &[("agent", agent)]),
            (Action::DeviceLogin, None) => t("login.hint_device"),
            (Action::Login, None) => t("login.hint"),
        }
    }
}

/// Settings › Agents and its Accounts show the status read here.
fn settings_changed(cx: &mut App) {
    cx.defer(|cx| {
        crate::jsui::bridge::changed(cx, "set.agents");
    });
}

/// A status as a tag: its words and tone.
pub fn status_text(s: &auth::AuthStatus) -> (String, Tone) {
    match s.state {
        _ if s.api_key => (t("login.api_key_used"), Tone::Ok),
        AuthState::SignedIn => match (&s.who, &s.method, &s.via_env) {
            (Some(who), Some(m), _) => (tf("login.signed_in_as_how", &[("who", who), ("how", m)]), Tone::Ok),
            (Some(who), None, _) => (tf("login.signed_in_as", &[("who", who)]), Tone::Ok),
            (None, _, Some(var)) => (tf("login.signed_in_env", &[("var", var)]), Tone::Ok),
            (None, Some(m), None) => (tf("login.signed_in_how", &[("how", m)]), Tone::Ok),
            (None, None, None) => (t("login.signed_in"), Tone::Ok),
        },
        AuthState::SignedOut => (t("login.signed_out"), Tone::Err),
        AuthState::Unknown => (t("login.unknown"), Tone::Neutral),
    }
}

fn dirs_home() -> Option<std::path::PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from)
}

/// What the panel's script shows (`ui/surfaces/login.js`).
#[derive(Serialize)]
struct Props {
    title: String,
    agent: &'static str,
    hint: String,
    /// The slash command an agent signs in with inside its own UI.
    slash: Option<String>,
    url: Option<String>,
    code: Option<String>,
    copied: Option<&'static str>,
    error: Option<String>,
    terminal: bool,
    running: bool,
    /// The line under the terminal: working, or the status read.
    busy: Option<String>,
    status: Option<(String, &'static str)>,
    ended_error: bool,
}

impl AgentLogin {
    fn props(&self) -> Props {
        let kind = self.req.kind;
        let account = self.req.account.as_deref();
        let running = self.exit.is_none() && self.session.is_some();
        let checking = auth::checking(kind, account);
        let busy = if running {
            Some(t("login.running"))
        } else if checking {
            Some(t("login.checking"))
        } else {
            None
        };
        let status = busy.is_none().then(|| {
            let (text, tone) = status_text(&auth::cached(kind, account).unwrap_or_default());
            (text, super::settings::tone(tone))
        });
        Props {
            title: self.title(),
            agent: kind.id(),
            hint: self.hint(),
            slash: self.launch.as_ref().and_then(|l| l.in_agent.clone()).filter(|s| !s.is_empty() && self.exit.is_none()),
            url: self.found.url.clone(),
            code: self.found.code.clone(),
            copied: self.copied,
            error: self.error.clone(),
            terminal: self.view.is_some(),
            running,
            busy,
            status,
            ended_error: self.exit == Some(false),
        }
    }
}

/// The panel's terminal (Rust: it paints itself and owns its keys).
fn register_natives(cx: &mut App) {
    super::settings::register_natives(cx);
    crate::jsui::bridge::native(cx, "login_terminal", |_, _, _, cx| {
        let view = cx.try_global::<Panels>().and_then(|p| p.panel.clone()).and_then(|p| p.read(cx).view.clone());
        let Some(v) = view else { return Empty.into_any_element() };
        let p = pal(cx);
        hit("login-terminal").size_full().rounded(px(8.)).bg(p.term_bg).border_1().border_color(p.card_line).overflow_hidden().flex().child(div().flex_1().min_h_0().flex().child(v)).into_any_element()
    });
}

impl Render for AgentLogin {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if self.focus_pending
            && let Some(v) = &self.view
        {
            self.focus_pending = false;
            let h = v.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        let me = cx.entity().downgrade();
        let on = |f: fn(&mut AgentLogin, &mut Context<AgentLogin>)| {
            let me = me.clone();
            move |_: serde_json::Value, _: &mut Window, cx: &mut App| {
                let _ = me.update(cx, f);
            }
        };
        crate::jsui::surface("login", "login")
            .props(self.props())
            .on("close", {
                let me = me.clone();
                move |_, window, cx| {
                    let _ = me.update(cx, |this, cx| {
                        this.close(cx);
                        // The terminal had the keyboard: what had it before
                        // takes it back (or no shortcut works until a click).
                        if let Some(h) = this.back.clone() {
                            window.focus(&h, cx);
                        }
                    });
                }
            })
            .on("type", on(|this, _| {
                let slash = this.launch.as_ref().and_then(|l| l.in_agent.clone());
                if let (Some(s), Some(slash)) = (&this.session, slash) {
                    s.send_message(&slash);
                }
            }))
            .on("open_url", on(|this, cx| {
                if let Some(url) = &this.found.url {
                    cx.open_url(url);
                }
            }))
            .on("copy_url", on(|this, cx| {
                if let Some(url) = this.found.url.clone() {
                    this.copy("url", url, cx);
                }
            }))
            .on("copy_code", on(|this, cx| {
                if let Some(code) = this.found.code.clone() {
                    this.copy("code", code, cx);
                }
            }))
            .on("recheck", on(|this, cx| {
                this.check_again();
                cx.notify();
            }))
    }
}
