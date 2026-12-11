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
use cosmo_core::agent_auth::{self as auth, Action, AuthLaunch, AuthState, Prompted};
use cosmo_core::config::ProviderSettings;
use cosmo_core::providers::AgentKind;
use cosmo_core::term::{self, TermSession};
use gpui_kit::assets::IconName;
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
    focus_pending: bool,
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
            focus_pending: true,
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

    /// The status line under the terminal.
    fn outcome(&self, cx: &App) -> AnyElement {
        let kind = self.req.kind;
        let account = self.req.account.as_deref();
        let running = self.exit.is_none() && self.session.is_some();
        if running {
            return busy(t("login.running"), cx).into_any_element();
        }
        if auth::checking(kind, account) {
            return busy(t("login.checking"), cx).into_any_element();
        }
        let status = auth::cached(kind, account).unwrap_or_default();
        let (text, tone) = status_text(&status);
        row().gap(px(8.)).child(tag(text, tone, cx)).when(self.exit == Some(false), |d| d.child(muted(t("login.ended_error"), cx))).into_any_element()
    }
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

impl Render for AgentLogin {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        if self.focus_pending
            && let Some(v) = &self.view
        {
            self.focus_pending = false;
            let h = v.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        let close = icon_button("login-close", IconName::X, t("common.close"), cx).on_click(cx.listener(|this, _, _, cx| this.close(cx)));
        let slash = self.launch.as_ref().and_then(|l| l.in_agent.clone()).filter(|s| !s.is_empty() && self.exit.is_none());
        let hint = row()
            .px(px(20.))
            .py(px(10.))
            .gap(px(10.))
            .child(ico(IconName::Info, 14., p.fg3))
            .child(div().flex_1().min_w_0().whitespace_normal().text_size(px(12.)).text_color(p.fg2).child(self.hint()))
            .when_some(slash, |d, slash| {
                let session = self.session.clone();
                d.child(btn_icon("login-type", IconName::Keyboard, tf("login.type", &[("command", &slash)]), Btn::Secondary, true, cx).on_click(move |_, _, _| {
                    if let Some(s) = &session {
                        s.send_message(&slash);
                    }
                }))
            });
        // The link to open and the code to enter.
        let link = self.found.url.clone().map(|url| {
            let (open, copy) = (url.clone(), url.clone());
            row()
                .gap(px(8.))
                .child(ico(IconName::Link, 13., p.fg3))
                .child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(url))
                .child(btn_icon("login-open-url", IconName::ExternalLink, t("login.open_browser"), Btn::Primary, true, cx).on_click(move |_, _, cx| cx.open_url(&open)))
                .child(icon_button_sized("login-copy-url", if self.copied == Some("url") { IconName::Check } else { IconName::Copy }, t("login.copy_link"), 24., 13., cx).on_click(cx.listener(move |this, _, _, cx| this.copy("url", copy.clone(), cx))))
        });
        let code = self.found.code.clone().map(|code| {
            let copy = code.clone();
            row()
                .gap(px(8.))
                .child(ico(IconName::KeyRound, 13., p.fg3))
                .child(div().text_size(px(12.)).text_color(p.fg3).child(t("login.code")))
                .child(hit("login-code").font_family(crate::fonts::MONO).text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(code))
                .child(div().flex_1())
                .child(btn_icon("login-copy-code", if self.copied == Some("code") { IconName::Check } else { IconName::Copy }, if self.copied == Some("code") { t("login.copied") } else { t("login.copy_code") }, Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.copy("code", copy.clone(), cx))))
        });
        let found = (link.is_some() || code.is_some()).then(|| col().mx(px(20.)).mb(px(10.)).p(px(10.)).gap(px(8.)).rounded(px(8.)).bg(p.bg_sunk).children(link).children(code));
        let body: AnyElement = match (&self.error, &self.view) {
            (Some(e), _) => div().px(px(20.)).py(px(16.)).text_size(px(13.)).text_color(p.st_err).whitespace_normal().child(e.clone()).into_any_element(),
            (None, Some(v)) => hit("login-terminal").mx(px(20.)).flex_1().min_h(px(240.)).rounded(px(8.)).bg(p.term_bg).border_1().border_color(p.card_line).overflow_hidden().flex().child(div().flex_1().min_h_0().flex().child(v.clone())).into_any_element(),
            (None, None) => div().into_any_element(),
        };
        let running = self.exit.is_none() && self.session.is_some();
        let footer = modal_footer(
            self.outcome(cx),
            row()
                .gap(px(8.))
                .when(!running, |d| d.child(btn_icon("login-recheck", IconName::RefreshCw, t("login.check_again"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.check_again();
                    cx.notify();
                }))))
                .child(btn("login-done", if running { t("common.cancel") } else { t("login.done") }, if running { Btn::Secondary } else { Btn::Primary }, false, cx).on_click(cx.listener(|this, _, _, cx| this.close(cx)))),
            cx,
        );
        modal(cx)
            .id("login-panel")
            .debug_selector(|| "login-panel".into())
            .w(px(760.))
            .h(px(560.))
            .child(modal_header(self.title(), Some(agent_glyph(self.req.kind, 18., cx)), None, close, cx))
            .child(hint)
            .children(found)
            .child(col().flex_1().min_h_0().pb(px(12.)).child(body))
            .child(footer)
    }
}
