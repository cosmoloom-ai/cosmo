//! Settings (modal, Ctrl+,): General (session view, worktrees, notices),
//! Agents (default agent; how Cosmo reaches each agent: subscription or API
//! key, command, models), Skills and Plugins (installed on this computer
//! for every agent, see `extensions`), Repositories (which projects are
//! trusted, see `repo_trust`), Appearance and Shortcuts; plus the
//! Notifications and Project (secrets & environment) panes and Settings
//! search (`settings_extra`).

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::prefs::SessionView;
use crate::state::AppState;
use crate::theme::{self, pal};
use crate::ui::agent_picker::{AgentPicker, install_tip};
use crate::ui::*;
use cosmo_core::config::{ThemePref, secrets};
use cosmo_core::i18n::LOCALES;
use cosmo_core::providers::{AgentKind, AuthMode, Level, detect, models};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::InputState;
use gpui_kit::*;
use std::collections::HashMap;

pub enum SettingsEvent {
    Close,
}

impl EventEmitter<SettingsEvent> for SettingsModal {}

/// The dialog's size before the user drags it, and the smallest it goes.
const DEFAULT_SIZE: (f32, f32) = (820., 580.);
const MIN_SIZE: (f32, f32) = (640., 420.);
/// The dialog stands this far from the window's top (`app.rs`) and keeps
/// this much room at the other edges.
const TOP: f32 = 120.;
const MARGIN: f32 = 16.;

/// Which edge of the dialog is being dragged.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Edge {
    Right,
    Bottom,
    Corner,
}

#[derive(Clone)]
struct SettingsResize(Edge);

/// Nothing follows the pointer while resizing.
struct NoGhost;

impl Render for NoGhost {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

/// The size kept inside the window (never under [`MIN_SIZE`]).
fn fit_size(size: (f32, f32), viewport: (f32, f32)) -> (f32, f32) {
    let max_w = (viewport.0 - 2. * MARGIN).max(MIN_SIZE.0);
    let max_h = (viewport.1 - TOP - MARGIN).max(MIN_SIZE.1);
    (size.0.clamp(MIN_SIZE.0, max_w), size.1.clamp(MIN_SIZE.1, max_h))
}

/// The size after the pointer moved from `from` to `to` holding `edge`.
/// The dialog is centred across the window, so its width grows on both
/// sides (twice the move); its top stays where it is.
fn dragged_size(edge: Edge, start: (f32, f32), from: (f32, f32), to: (f32, f32)) -> (f32, f32) {
    let w = start.0 + 2. * (to.0 - from.0);
    let h = start.1 + (to.1 - from.1);
    match edge {
        Edge::Right => (w, start.1),
        Edge::Bottom => (start.0, h),
        Edge::Corner => (w, h),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Section {
    General,
    Agents,
    Skills,
    Plugins,
    Mcp,
    Integrations,
    Repositories,
    Project,
    Notifications,
    Appearance,
    Terminal,
    Shortcuts,
    Machines,
    /// Settings › Workspace Cleanup (`cleanup`).
    Cleanup,
}

impl Section {
    const ALL: [Section; 14] = [Section::General, Section::Agents, Section::Skills, Section::Plugins, Section::Mcp, Section::Integrations, Section::Machines, Section::Repositories, Section::Cleanup, Section::Project, Section::Notifications, Section::Appearance, Section::Terminal, Section::Shortcuts];
    fn key(self) -> &'static str {
        match self {
            Section::General => "settings.general",
            Section::Agents => "settings.agents",
            Section::Skills => "settings.skills",
            Section::Plugins => "settings.plugins",
            Section::Mcp => "settings.mcp",
            Section::Integrations => "settings.integrations",
            Section::Repositories => "settings.repositories",
            Section::Project => "settings.project",
            Section::Notifications => "settings.notifications",
            Section::Appearance => "settings.appearance",
            Section::Terminal => "settings.terminal",
            Section::Machines => "settings.machines",
            Section::Cleanup => "settings.cleanup",
            Section::Shortcuts => "settings.shortcuts",
        }
    }
    fn icon(self) -> IconName {
        match self {
            Section::General => IconName::Settings,
            Section::Agents => IconName::Users,
            Section::Skills => IconName::Sparkles,
            Section::Plugins => IconName::Puzzle,
            Section::Mcp => IconName::Server,
            Section::Integrations => IconName::Plug,
            Section::Repositories => IconName::ShieldCheck,
            Section::Project => IconName::KeyRound,
            Section::Notifications => IconName::Bell,
            Section::Appearance => IconName::Sun,
            Section::Terminal => IconName::SquareTerminal,
            Section::Machines => IconName::Server,
            Section::Cleanup => IconName::Trash,
            Section::Shortcuts => IconName::Keyboard,
        }
    }
}

struct ProviderFields {
    key: Entity<InputState>,
    command: Entity<InputState>,
    models: Entity<InputState>,
    /// Per-agent environment (`KEY=VALUE; KEY2=VALUE`).
    env: Entity<InputState>,
    has_key: bool,
}

pub struct SettingsModal {
    state: Entity<AppState>,
    section: Section,
    providers: HashMap<AgentKind, ProviderFields>,
    default_agent: Entity<AgentPicker>,
    show_all: bool,
    /// Settings → Repositories, made when first shown.
    repo_trust: Option<Entity<super::repo_trust::RepoTrust>>,
    /// Settings → Skills and → Plugins, made when first shown.
    skills: Option<Entity<super::extensions::SkillsSettings>>,
    plugins: Option<Entity<super::extensions::PluginsSettings>>,
    /// Settings → MCP servers (`mcp`), made when first shown.
    mcp: Option<Entity<super::mcp::McpSettings>>,
    /// Settings search, and the panes of `settings_extra`.
    search: Entity<InputState>,
    query: String,
    notifications: Option<Entity<super::settings_extra::NotificationsSettings>>,
    shortcuts: Option<Entity<super::settings_extra::ShortcutsSettings>>,
    project: Option<Entity<super::settings_extra::ProjectSettings>>,
    general_extra: Option<Entity<super::settings_extra::GeneralExtras>>,
    appearance_extra: Option<Entity<super::settings_extra::AppearanceExtras>>,
    /// Settings → Terminal (`terminal_settings`), made when first shown.
    terminal: Option<Entity<super::terminal_settings::TerminalSettingsPane>>,
    /// Settings → Machines (`machines`), made when first shown.
    machines: Option<Entity<super::machines::MachinesSettings>>,
    /// Settings → Workspace Cleanup (`cleanup`), made when first shown.
    cleanup: Option<Entity<super::cleanup::CleanupSettings>>,
    /// Settings → Integrations (`integrations`), made when first shown.
    integrations: Option<Entity<super::integrations::IntegrationsSettings>>,
    /// Settings → General → Updates (`crate::updater`), made when first shown.
    updates: Option<Entity<crate::updater::UpdatesSettings>>,
    /// Settings → Agents → Accounts (`accounts`), made when first shown.
    accounts: Option<Entity<super::accounts::AccountsSettings>>,
    /// A resize changed the remembered size; saved when the drag ends.
    size_dirty: bool,
    /// Where a resize drag started: the pointer and the size then.
    resize_from: Option<((f32, f32), (f32, f32))>,
    _subs: Vec<Subscription>,
}

impl SettingsModal {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let default_agent = cx.new(|cx| AgentPicker::defaults(state.clone(), "default-agent", window, cx));
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("settings.search")));
        let typed = cx.subscribe(&search, |this: &mut Self, input, _: &gpui_kit::component::input::InputEvent, cx| {
            this.query = input.read(cx).value().to_string();
            // The pane on screen has nothing for the words: show one that does.
            if !this.query.trim().is_empty()
                && !this.section_matches(this.section)
                && let Some(s) = Section::ALL.iter().copied().find(|s| this.section_matches(*s))
            {
                this.section = s;
            }
            cx.notify();
        });
        Self {
            state,
            section: if super::integrations::take_open_next() { Section::Integrations } else { Section::General },
            providers: HashMap::new(),
            default_agent,
            show_all: false,
            repo_trust: None,
            skills: None,
            plugins: None,
            mcp: None,
            search,
            query: String::new(),
            notifications: None,
            shortcuts: None,
            project: None,
            general_extra: None,
            appearance_extra: None,
            terminal: None,
            machines: None,
            cleanup: None,
            integrations: None,
            updates: None,
            accounts: None,
            size_dirty: false,
            resize_from: None,
            _subs: vec![sub, typed],
        }
    }

    /// Does a section have something for the search words (its name or
    /// one of its settings)?
    fn section_matches(&self, s: Section) -> bool {
        let q = self.query.trim();
        q.is_empty() || super::settings_extra::matches(&t(s.key()), q) || super::settings_extra::section_words(s.key()).iter().any(|w| super::settings_extra::matches(w, q))
    }

    fn prefs(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut crate::prefs::UiPrefs)) {
        self.state.update(cx, |s, cx| {
            f(&mut s.prefs);
            s.save_prefs();
            cx.notify();
        });
    }

    fn row_(&self, label: String, control: impl IntoElement, cx: &App) -> Div {
        let p = pal(cx);
        // Settings search: rows without the words are left out.
        if !self.query.trim().is_empty() && !super::settings_extra::matches(&label, &self.query) && !super::settings_extra::matches(&t(self.section.key()), &self.query) {
            return div();
        }
        row().h(px(56.)).flex_none().px(px(24.)).gap(px(16.)).border_b_1().border_color(p.line).child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(label)).child(control)
    }

    fn general(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let state = self.state.clone();
        let q = self.query.clone();
        let upd_state = self.state.clone();
        let updates = self.updates.get_or_insert_with(|| cx.new(|cx| crate::updater::UpdatesSettings::new(upd_state, cx))).clone();
        updates.update(cx, |u, _| u.query = self.query.clone());
        let extra = self.general_extra.get_or_insert_with(|| cx.new(|cx| super::settings_extra::GeneralExtras::new(state, window, cx))).clone();
        extra.update(cx, |e, _| e.query = q);
        let p = pal(cx);
        let s = self.state.read(cx);
        let prefs = s.prefs.clone();
        let wt_dir = s.config.worktree_base();
        let view = segmented(cx)
            .child(seg_icon("sv-chat", Some(IconName::MessageSquare), t("session.chat"), prefs.session_view == SessionView::Chat, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.session_view = SessionView::Chat))))
            .child(seg_icon("sv-term", Some(IconName::SquareTerminal), t("session.terminal"), prefs.session_view == SessionView::Terminal, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.session_view = SessionView::Terminal))));
        let remember = switch("sw-remember", prefs.remember_view, cx).on_click(cx.listener(move |this, _, _, cx| this.prefs(cx, |p| p.remember_view = !p.remember_view)));
        let place = segmented(cx)
            .child(seg_icon("nt-wt", Some(IconName::GitBranch), t("task.new_worktree"), prefs.new_worktree, cx).on_click(cx.listener(|this, _, _, cx| {
                this.prefs(cx, |p| p.new_worktree = true);
                this.state.update(cx, |s, _| {
                    s.config.worktree_by_default = true;
                    s.save_config();
                });
            })))
            .child(seg("nt-main", t("task.current_branch"), !prefs.new_worktree, cx).on_click(cx.listener(|this, _, _, cx| {
                this.prefs(cx, |p| p.new_worktree = false);
                this.state.update(cx, |s, _| {
                    s.config.worktree_by_default = false;
                    s.save_config();
                });
            })));
        let folder = home_short(&wt_dir);
        let folder_field = row()
            .w(px(260.))
            .h(px(32.))
            .pl(px(10.))
            .pr(px(4.))
            .gap(px(8.))
            .rounded(px(6.))
            .bg(if p.dark { p.bg_sunk } else { p.sheet })
            .border_1().border_color(p.line_strong)
            .child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(folder))
            .child(icon_button_sized("wt-folder", IconName::Folder, t("settings.choose_folder"), 24., 14., cx).on_click(cx.listener(|this, _, window, cx| this.choose_worktree_dir(window, cx))));
        let open_last = switch("sw-open-last", prefs.open_last, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.open_last = !p.open_last)));
        col()
            .child(self.row_(t("settings.session_opens_in"), view, cx))
            .child(self.row_(t("settings.remember_view"), remember, cx))
            .child(self.row_(t("settings.new_tasks_run_in"), place, cx))
            .child(self.row_(t("settings.worktree_folder"), folder_field, cx))
            .child(self.row_(t("settings.open_last"), open_last, cx))
            .child(self.row_(t("onboarding.reopen"), btn("ob-reopen", t("onboarding.reopen_button"), Btn::Secondary, true, cx).on_click(|_, window, cx| window.dispatch_action(Box::new(crate::ShowOnboarding), cx)), cx))
            .children(self.updates.clone())
            .children(self.general_extra.clone())
            .into_any_element()
    }

    fn choose_worktree_dir(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some(t("settings.choose_folder").into()) });
        let state = self.state.clone();
        cx.spawn_in(window, async move |_, cx| {
            if let Ok(Ok(Some(paths))) = rx.await
                && let Some(dir) = paths.into_iter().next()
            {
                state.update(cx, |s, cx| {
                    s.config.worktree_dir = Some(dir);
                    s.save_config();
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn appearance(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let state = self.state.clone();
        let q = self.query.clone();
        let extra = self.appearance_extra.get_or_insert_with(|| cx.new(|cx| super::settings_extra::AppearanceExtras::new(state, cx))).clone();
        extra.update(cx, |e, _| e.query = q);
        let cfg = self.state.read(cx).config.clone();
        let _ = window;
        let theme_row = segmented(cx).children([(ThemePref::Light, "settings.light", IconName::Sun), (ThemePref::Dark, "settings.dark", IconName::Moon), (ThemePref::System, "settings.system", IconName::Monitor)].into_iter().map(|(pref, key, ic)| {
            seg_icon(SharedString::from(key), Some(ic), t(key), cfg.theme == pref, cx).on_click(cx.listener(move |this, _, w, cx| {
                this.state.update(cx, |s, _| {
                    s.config.theme = pref;
                    s.save_config();
                });
                theme::apply(pref, Some(w), cx);
                cx.notify();
            }))
        }));
        // Language: System, then each language in its own name.
        let system = (cosmo_core::i18n::SYSTEM.to_string(), t("settings.language_system"));
        let lang_row = segmented(cx).children(std::iter::once(system).chain(LOCALES.iter().map(|(code, name, _)| (code.to_string(), name.to_string()))).map(|(code, name)| {
            seg(SharedString::from(format!("lang-{code}")), name, cfg.locale == code, cx).on_click(cx.listener(move |this, _, window, cx| {
                crate::i18n::apply(&code);
                let code = code.clone();
                this.state.update(cx, |s, cx| {
                    s.config.locale = code;
                    s.save_config();
                    cx.notify();
                });
                window.refresh();
                cx.refresh_windows();
            }))
        }));
        let reduce = self.state.read(cx).prefs.reduce_motion;
        let motion = switch("sw-reduce-motion", reduce, cx).on_click(cx.listener(|this, _, _, cx| {
            this.prefs(cx, |p| p.reduce_motion = !p.reduce_motion);
            let on = this.state.read(cx).prefs.reduce_motion;
            crate::ui::motion::apply_reduce_motion(on, cx);
        }));
        col()
            .child(self.row_(t("settings.theme"), theme_row, cx))
            .child(self.row_(t("settings.language"), lang_row, cx))
            .child(self.row_(t("settings.reduce_motion"), motion, cx))
            // Pet (off by default) and the window blur.
            .child(self.row_(t("settings.pet"), switch("sw-pet", self.state.read(cx).prefs.pet, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.pet = !p.pet))), cx))
            .child(self.row_(
                t("settings.window_blur"),
                switch("sw-window-blur", self.state.read(cx).prefs.window_blur, cx).on_click(cx.listener(|this, _, window, cx| {
                    this.prefs(cx, |p| p.window_blur = !p.window_blur);
                    let on = this.state.read(cx).prefs.window_blur;
                    crate::theme::set_blur(on);
                    window.set_background_appearance(crate::theme::window_background(on));
                    cx.refresh_windows();
                })),
                cx,
            ))
            .children(self.appearance_extra.clone())
            .into_any_element()
    }

    /// Shortcuts pane: every action, its keys editable
    /// (`settings_extra::ShortcutsSettings`).
    fn shortcuts(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let q = self.query.clone();
        let v = self.shortcuts.get_or_insert_with(|| cx.new(super::settings_extra::ShortcutsSettings::new)).clone();
        v.update(cx, |e, _| e.query = q);
        v.into_any_element()
    }

    fn ensure_fields(&mut self, kind: AgentKind, window: &mut Window, cx: &mut Context<Self>) {
        if self.providers.contains_key(&kind) {
            return;
        }
        let s = self.state.read(cx).config.provider(kind);
        let fields = ProviderFields {
            key: cx.new(|cx| InputState::new(window, cx).masked(true).placeholder(t("settings.key_placeholder"))),
            command: cx.new(|cx| InputState::new(window, cx).default_value(s.command.clone())),
            models: cx.new(|cx| InputState::new(window, cx).default_value(s.extra_models.join(", "))),
            env: cx.new(|cx| InputState::new(window, cx).default_value(env_text(&s.env)).placeholder("KEY=VALUE; OTHER=VALUE")),
            has_key: kind.key_name().is_some() && secrets::get(kind).is_some(),
        };
        self.providers.insert(kind, fields);
    }

    fn shown(&self, cx: &App) -> Vec<AgentKind> {
        let cfg = &self.state.read(cx).config;
        AgentKind::all()
            .filter(|&k| self.show_all || detect::installed(k) == Some(true) || k.level() == Level::Deep || k == cfg.default_agent || cfg.provider(k).auth == AuthMode::ApiKey)
            // Another installed agent under a second name: only with "show all".
            .filter(|&k| self.show_all || k == cfg.default_agent || !detect::hidden(k))
            .collect()
    }

    fn save_provider(&mut self, kind: AgentKind, window: &mut Window, cx: &mut Context<Self>) {
        let Some(f) = self.providers.get(&kind) else { return };
        let key = f.key.read(cx).value().to_string();
        let command = f.command.read(cx).value().trim().to_string();
        let models: Vec<String> = f.models.read(cx).value().split(',').map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
        let env = parse_env_text(&f.env.read(cx).value());
        self.state.update(cx, |s, _| {
            let p = s.config.provider_mut(kind);
            if !command.is_empty() {
                p.command = command.clone();
            }
            p.extra_models = models;
            p.env = env;
            s.save_config();
            detect::refresh(&s.config);
        });
        let f = self.providers.get_mut(&kind).expect("checked above");
        let res = if key.trim().is_empty() {
            Ok(t("settings.saved"))
        } else {
            f.key.update(cx, |s, cx| s.set_value("", window, cx));
            f.has_key = true;
            secrets::set(kind, &key).map(|_| t("settings.key_saved"))
        };
        self.state.update(cx, |s, cx| {
            match res {
                Ok(m) => s.toast(m, false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
        });
        self.check_sign_in(kind, true, cx);
    }

    /// Agent integrations (`cosmo_core::agent_integrations`): a
    /// hook or plugin in the agent's own configuration that reports its
    /// state to the terminal it runs in. Written only when the user clicks
    /// Install; Uninstall removes exactly those files.
    fn integration_row(&self, kind: AgentKind, cx: &mut Context<Self>) -> Option<AnyElement> {
        use cosmo_core::agent_integrations::{self as ai, Home, Status, Target};
        let target = Target::for_agent(kind.id())?;
        let p = pal(cx);
        let home = Home::current();
        let status = ai::status(target, &home);
        let ix = kind.id();
        let (label, tone) = match &status {
            Status::NoAgent => (t("integ.no_agent"), Tone::Neutral),
            Status::Missing => (t("integ.missing"), Tone::Neutral),
            Status::Installed => (t("integ.installed"), Tone::Ok),
            Status::Outdated { .. } => (t("integ.outdated"), Tone::Info),
        };
        let act = move |install: bool| {
            move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
                let home = Home::current();
                let res = if install { ai::install(target, &home) } else { ai::uninstall(target, &home) };
                this.state.update(cx, |s, cx| {
                    match res {
                        Ok(_) => s.toast(tf(if install { "integ.done_install" } else { "integ.done_uninstall" }, &[("agent", kind.label())]), false),
                        Err(e) => s.toast(format!("{e:#}"), true),
                    }
                    cx.notify();
                });
            }
        };
        let what = if target.reports_state() { t("integ.what_state") } else { t("integ.what_session") };
        Some(
            row()
                .gap(px(8.))
                .text_size(px(12.))
                .child(ico(IconName::Plug, 12., p.fg3))
                .child(div().flex_none().text_color(p.fg2).child(t("integ.title")))
                .child(tag(label, tone, cx))
                .child(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(what))
                .when(matches!(status, Status::Missing | Status::Outdated { .. }), |d| {
                    let key = if matches!(status, Status::Outdated { .. }) { "integ.update" } else { "integ.install" };
                    d.child(btn(SharedString::from(format!("integ-install-{ix}")), t(key), Btn::Secondary, true, cx).on_click(cx.listener(act(true))))
                })
                .when(matches!(status, Status::Installed | Status::Outdated { .. }), |d| d.child(btn(SharedString::from(format!("integ-remove-{ix}")), t("integ.uninstall"), Btn::Ghost, true, cx).on_click(cx.listener(act(false)))))
                .into_any_element(),
        )
    }

    /// Sign-in (`agent_login`): the agent's sign-in status, read without
    /// starting a session, and Sign in / Sign out in Cosmo's own terminal.
    fn sign_in_row(&self, kind: AgentKind, cx: &mut Context<Self>) -> Option<AnyElement> {
        use cosmo_core::agent_auth::{self as auth, Action, AuthState};
        if detect::installed(kind) != Some(true) {
            return None;
        }
        let p = pal(cx);
        let ix = kind.id();
        let status = auth::cached(kind, None);
        let checking = auth::checking(kind, None);
        let (text, tone) = match &status {
            _ if checking && status.is_none() => (t("login.checking"), Tone::Neutral),
            Some(s) => super::agent_login::status_text(s),
            None => (t("login.unknown"), Tone::Neutral),
        };
        let state = status.as_ref().map(|s| s.state).unwrap_or_default();
        let api_key = status.as_ref().is_some_and(|s| s.api_key);
        let open = move |action: Action| {
            move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
                let config = this.state.read(cx).config.clone();
                super::agent_login::open(super::agent_login::LoginRequest { kind, account: None, account_label: None, action, settings: config.provider(kind) }, cx);
            }
        };
        let signed_out = state != AuthState::SignedIn;
        Some(
            row()
                .gap(px(8.))
                .text_size(px(12.))
                .child(ico(IconName::LogIn, 12., p.fg3))
                .child(div().flex_none().text_color(p.fg2).child(t("login.row")))
                .child(hit(SharedString::from(format!("auth-status-{ix}"))).child(tag(text, tone, cx)))
                .child(div().flex_1())
                .child(icon_button_sized(SharedString::from(format!("auth-check-{ix}")), IconName::RefreshCw, t("login.check_again"), 24., 13., cx).when(checking, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                    this.check_sign_in(kind, true, cx);
                })))
                .when(!api_key && auth::supports(kind, Action::Login), |d| {
                    d.child(btn_icon(SharedString::from(format!("auth-login-{ix}")), IconName::LogIn, t("login.sign_in"), if signed_out { Btn::Primary } else { Btn::Secondary }, true, cx).on_click(cx.listener(open(Action::Login))))
                })
                .when(!api_key && signed_out && auth::supports(kind, Action::DeviceLogin), |d| {
                    d.child(btn(SharedString::from(format!("auth-device-{ix}")), t("login.device"), Btn::Ghost, true, cx).on_click(cx.listener(open(Action::DeviceLogin))))
                })
                .when(!api_key && state == AuthState::SignedIn && status.as_ref().is_some_and(|s| s.via_env.is_none()) && auth::supports(kind, Action::Logout), |d| {
                    d.child(btn_icon(SharedString::from(format!("auth-logout-{ix}")), IconName::LogOut, t("login.sign_out"), Btn::Ghost, true, cx).on_click(cx.listener(open(Action::Logout))))
                })
                .into_any_element(),
        )
    }

    /// Read `kind`'s sign-in status again (`force`), or the first time.
    fn check_sign_in(&mut self, kind: AgentKind, force: bool, cx: &mut Context<Self>) {
        use cosmo_core::agent_auth as auth;
        if !force && (auth::cached(kind, None).is_some() || auth::checking(kind, None)) {
            return;
        }
        let settings = self.state.read(cx).config.provider(kind);
        let key = secrets::cached(kind).flatten().is_some() || self.providers.get(&kind).is_some_and(|f| f.has_key);
        auth::refresh(auth::Probe::new(kind, &settings, None, key));
        cx.notify();
    }

    fn provider_row(&self, kind: AgentKind, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(f) = self.providers.get(&kind) else { return div().into_any_element() };
        let ix = kind.id();
        let auth = self.state.read(cx).config.provider(kind).auth;
        let installed = detect::installed(kind);
        let key_env = kind.key_env();
        let status = match installed {
            Some(true) => tag(t("settings.cli_found"), Tone::Ok, cx),
            Some(false) => tag(t("settings.cli_missing"), Tone::Neutral, cx),
            None => tag(t("settings.cli_checking"), Tone::Neutral, cx),
        };
        let set_auth = move |mode: AuthMode| {
            move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
                this.state.update(cx, |s, cx| {
                    s.config.provider_mut(kind).auth = mode;
                    s.save_config();
                    cx.notify();
                });
                this.check_sign_in(kind, true, cx);
            }
        };
        let key_focus = is_focused(&f.key, window, cx);
        let cmd_focus = is_focused(&f.command, window, cx);
        let models_focus = is_focused(&f.models, window, cx);
        let env_focus = is_focused(&f.env, window, cx);
        // Where the pickers' models come from, and a way to ask the CLI again.
        let prov = self.state.read(cx).config.provider(kind);
        let listing = models::can_list(kind).then(|| {
            let choices = prov.model_choices();
            let from_cli = prov.listed.as_ref().is_some_and(|l| !l.models.is_empty());
            let source = if from_cli { tf("models.listed", &[("count", &choices.len().to_string())]) } else { t("models.catalogue") };
            let names = choices.iter().map(|m| m.label.as_str()).collect::<Vec<_>>().join(", ");
            let busy = models::running(kind);
            row()
                .gap(px(8.))
                .text_size(px(12.))
                .text_color(p.fg3)
                .child(div().flex_none().child(if busy { t("models.refreshing") } else { source }))
                .child(div().flex_1().min_w_0().truncate().text_color(p.fg4).child(names))
                .when(installed == Some(true), |d| {
                    d.child(icon_button_sized(SharedString::from(format!("models-{ix}")), IconName::RefreshCw, t("models.refresh"), 24., 13., cx).when(busy, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                        this.state.update(cx, |s, cx| s.refresh_models(Some(kind), true, cx));
                    })))
                })
        });
        col()
            .px(px(24.))
            .py(px(16.))
            .gap(px(12.))
            .border_b_1()
            .border_color(p.line)
            .child(
                row()
                    .gap(px(10.))
                    .child(agent_glyph(kind, 18., cx))
                    .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).child(kind.label()))
                    .child(status)
                    .child(div().flex_1())
                    .when(key_env.is_some(), |d| {
                        d.child(
                            segmented(cx)
                                .child(seg(SharedString::from(format!("auth-sub-{ix}")), t("settings.subscription"), auth == AuthMode::Subscription, cx).on_click(cx.listener(set_auth(AuthMode::Subscription))))
                                .child(seg(SharedString::from(format!("auth-key-{ix}")), t("settings.api_key"), auth == AuthMode::ApiKey, cx).on_click(cx.listener(set_auth(AuthMode::ApiKey)))),
                        )
                    }),
            )
            .when(installed == Some(false), |d| d.child(row().gap(px(8.)).child(ico(IconName::Download, 12., p.fg3)).child(div().flex_1().min_w_0().text_size(px(12.)).text_color(p.fg3).child(install_tip(kind)))))
            .children(self.sign_in_row(kind, cx))
            .children(self.integration_row(kind, cx))
            .when(auth == AuthMode::ApiKey && key_env.is_some(), |d| {
                d.child(
                    row()
                        .gap(px(8.))
                        .child(div().flex_1().child(text_field(&f.key, key_focus, cx)))
                        .when(f.has_key, |d| {
                            d.child(tag(t("settings.key_stored"), Tone::Ok, cx)).child(icon_button(SharedString::from(format!("forget-{ix}")), IconName::Trash, t("settings.forget_key"), cx).on_click(cx.listener(move |this, _, _, cx| {
                                let res = secrets::set(kind, "");
                                if let Some(f) = this.providers.get_mut(&kind) {
                                    f.has_key = false;
                                }
                                this.state.update(cx, |s, cx| {
                                    match res {
                                        Ok(()) => s.toast(t("settings.key_removed"), false),
                                        Err(e) => s.toast(format!("{e}"), true),
                                    }
                                    cx.notify();
                                });
                                this.check_sign_in(kind, true, cx);
                            })))
                        }),
                )
                .children(key_env.map(|var| div().text_size(px(11.)).text_color(p.fg3).child(tf("login.key_env", &[("agent", kind.label()), ("var", var)]))))
            })
            .child(
                row()
                    .gap(px(12.))
                    .items_end()
                    .child(div().w(px(160.)).child(field(t("settings.command"), text_field(&f.command, cmd_focus, cx), cx)))
                    .child(div().flex_1().child(field(t("settings.extra_models"), text_field(&f.models, models_focus, cx), cx)))
                    .child(btn(SharedString::from(format!("save-prov-{ix}")), t("common.save"), Btn::Secondary, false, cx).on_click(cx.listener(move |this, _, w, cx| this.save_provider(kind, w, cx)))),
            )
            .child(field(t("settings.agent_env"), text_field(&f.env, env_focus, cx), cx))
            .children(listing)
            .into_any_element()
    }

    fn agents(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let shown = self.shown(cx);
        for &k in &shown {
            self.ensure_fields(k, window, cx);
            // Each installed agent's sign-in, read once when first shown.
            if detect::installed(k) == Some(true) {
                self.check_sign_in(k, false, cx);
            }
        }
        let total = AgentKind::all().count();
        let rows: Vec<AnyElement> = shown.iter().map(|&k| self.provider_row(k, window, cx)).collect();
        let all = switch("sw-all-agents", self.show_all, cx).on_click(cx.listener(|this, _, _, cx| {
            this.show_all = !this.show_all;
            cx.notify();
        }));
        let acct_state = self.state.clone();
        let accounts = self.accounts.get_or_insert_with(|| cx.new(|_| super::accounts::AccountsSettings::new(acct_state))).clone();
        let q = self.query.clone();
        accounts.update(cx, |a, _| a.query = q);
        col()
            .child(self.row_(t("settings.default_agent"), self.default_agent.clone(), cx))
            .child(self.row_(tf("settings.show_all_agents", &[("n", &total.to_string())]), all, cx))
            .children(rows)
            .child(accounts)
            .into_any_element()
    }
}

impl Render for SettingsModal {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let current = self.section;
        let nav = col()
            .w(px(188.))
            .h_full()
            .flex_none()
            .bg(p.bg_side)
            .border_r_1()
            .border_color(p.line)
            .p(px(8.))
            .gap(px(2.))
            .child(div().px(px(8.)).pt(px(8.)).pb(px(8.)).text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("nav.settings")))
            .child(div().pb(px(8.)).child(text_field(&self.search, is_focused(&self.search, window, cx), cx)))
            .children(Section::ALL.iter().filter(|s| self.section_matches(**s)).map(|&s| {
                let on = s == current;
                div()
                    .id(SharedString::from(s.key()))
                    .debug_selector(move || s.key().to_string())
                    .h(px(32.))
                    .px(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(10.))
                    .rounded(px(7.))
                    .cursor_pointer()
                    .text_size(px(13.))
                    .when(on, |d| d.bg(p.lift).shadow(p.lift_shadow()).text_color(p.fg).font_weight(FontWeight::MEDIUM))
                    .when(!on, |d| d.text_color(p.fg2).hover(|s| s.bg(p.hover)))
                    .child(ico(s.icon(), 14., if on { p.accent_text } else { p.fg3 }))
                    .child(t(s.key()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.section = s;
                        if s == Section::Agents {
                            this.state.update(cx, |st, cx| st.refresh_models(None, false, cx));
                        }
                        cx.notify();
                    }))
            }));
        let body = match current {
            Section::General => self.general(window, cx),
            Section::Agents => self.agents(window, cx),
            Section::Skills => {
                let state = self.state.clone();
                self.skills.get_or_insert_with(|| cx.new(|cx| super::extensions::SkillsSettings::new(state, cx))).clone().into_any_element()
            }
            Section::Plugins => {
                let state = self.state.clone();
                self.plugins.get_or_insert_with(|| cx.new(|cx| super::extensions::PluginsSettings::new(state, window, cx))).clone().into_any_element()
            }
            Section::Mcp => {
                let state = self.state.clone();
                self.mcp.get_or_insert_with(|| cx.new(|cx| super::mcp::McpSettings::new(state, window, cx))).clone().into_any_element()
            }
            Section::Repositories => {
                let state = self.state.clone();
                self.repo_trust.get_or_insert_with(|| cx.new(|cx| super::repo_trust::RepoTrust::new(state, cx))).clone().into_any_element()
            }
            Section::Project => {
                let state = self.state.clone();
                let q = self.query.clone();
                let v = self.project.get_or_insert_with(|| cx.new(|cx| super::settings_extra::ProjectSettings::new(state, window, cx))).clone();
                v.update(cx, |e, _| e.query = q);
                v.into_any_element()
            }
            Section::Notifications => {
                let state = self.state.clone();
                let q = self.query.clone();
                let v = self.notifications.get_or_insert_with(|| cx.new(|cx| super::settings_extra::NotificationsSettings::new(state, cx))).clone();
                v.update(cx, |e, _| e.query = q);
                v.into_any_element()
            }
            Section::Appearance => self.appearance(window, cx),
            Section::Terminal => {
                let state = self.state.clone();
                let q = self.query.clone();
                let v = self.terminal.get_or_insert_with(|| cx.new(|cx| super::terminal_settings::TerminalSettingsPane::new(state, window, cx))).clone();
                v.update(cx, |e, _| e.query = q);
                v.into_any_element()
            }
            Section::Integrations => {
                let state = self.state.clone();
                let q = self.query.clone();
                let v = self.integrations.get_or_insert_with(|| cx.new(|cx| super::integrations::IntegrationsSettings::new(state, window, cx))).clone();
                v.update(cx, |e, _| e.query = q);
                v.into_any_element()
            }
            Section::Shortcuts => self.shortcuts(cx),
            Section::Cleanup => {
                let state = self.state.clone();
                let q = self.query.clone();
                let v = self.cleanup.get_or_insert_with(|| cx.new(|cx| super::cleanup::CleanupSettings::new(state, cx))).clone();
                v.update(cx, |e, _| e.query = q);
                v.into_any_element()
            }
            Section::Machines => {
                let state = self.state.clone();
                let q = self.query.clone();
                let v = self.machines.get_or_insert_with(|| cx.new(|cx| super::machines::MachinesSettings::new(state, window, cx))).clone();
                v.update(cx, |e, _| e.query = q);
                v.into_any_element()
            }
        };
        // Dialogs keep their size; this one can be dragged larger or
        // smaller by its right and bottom edges or the corner (remembered;
        // double-click the corner for the default size).
        if self.size_dirty && !cx.has_active_drag() {
            self.size_dirty = false;
            self.state.read(cx).save_prefs();
        }
        let viewport = window.viewport_size();
        let viewport = (f32::from(viewport.width), f32::from(viewport.height));
        let (w, h) = fit_size(self.state.read(cx).prefs.settings_size.unwrap_or(DEFAULT_SIZE), viewport);
        let handle = |id: &'static str, edge: Edge| {
            hit(id)
                .absolute()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &MouseDownEvent, _, _| this.resize_from = Some(((f32::from(ev.position.x), f32::from(ev.position.y)), (w, h)))),
                )
                .on_drag(SettingsResize(edge), |_, _, _, cx| cx.new(|_| NoGhost))
        };
        let handles = [
            handle("settings-resize-right", Edge::Right).top_0().bottom(px(14.)).right_0().w(px(5.)).cursor(CursorStyle::ResizeColumn),
            handle("settings-resize-bottom", Edge::Bottom).left_0().right(px(14.)).bottom_0().h(px(5.)).cursor(CursorStyle::ResizeRow),
            handle("settings-resize-corner", Edge::Corner).right_0().bottom_0().size(px(14.)).cursor(CursorStyle::ResizeUpLeftDownRight).on_click(cx.listener(|this, ev: &ClickEvent, _, cx| {
                if ev.click_count() > 1 {
                    this.state.update(cx, |s, _| {
                        s.prefs.settings_size = None;
                        s.save_prefs();
                    });
                    cx.notify();
                }
            })),
        ];
        modal(cx)
            .id("settings")
            .relative()
            .w(px(w))
            .h(px(h))
            .flex_row()
            .on_drag_move(cx.listener(move |this, ev: &DragMoveEvent<SettingsResize>, _, cx| {
                let edge = ev.drag(cx).0;
                let Some((from, start)) = this.resize_from else { return };
                let pointer = (f32::from(ev.event.position.x), f32::from(ev.event.position.y));
                let size = fit_size(dragged_size(edge, start, from, pointer), viewport);
                this.state.update(cx, |s, _| s.prefs.settings_size = Some(size));
                this.size_dirty = true;
                cx.notify();
            }))
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.emit(SettingsEvent::Close);
                }
            }))
            .child(nav)
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .child(
                        row()
                            .h(px(56.))
                            .flex_none()
                            .pl(px(24.))
                            .pr(px(12.))
                            .border_b_1()
                            .border_color(p.line)
                            .child(div().flex_1().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t(current.key())))
                            .child(icon_button_sized("set-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(SettingsEvent::Close)))),
                    )
                    .child(div().id("settings-body").flex_1().min_h_0().overflow_y_scrollbar().child(body)),
            )
            .children(handles)
    }
}

/// An agent's environment as one line: `KEY=VALUE; KEY2=VALUE`.
fn env_text(env: &std::collections::BTreeMap<String, String>) -> String {
    env.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join("; ")
}

/// The line back into variables (`;` or new lines between pairs).
fn parse_env_text(text: &str) -> std::collections::BTreeMap<String, String> {
    cosmo_core::project_env::parse_dotenv(&text.replace(';', "\n")).into_iter().collect()
}

/// `C:\Users\me\.cosmo\worktrees` → `~/.cosmo/worktrees`.
fn home_short(path: &std::path::Path) -> String {
    let full = path.display().to_string().replace('\\', "/");
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| h.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string());
    match home {
        Some(h) if !h.is_empty() && full.to_lowercase().starts_with(&h.to_lowercase()) => format!("~{}", &full[h.len()..]),
        _ => full,
    }
}

#[cfg(test)]
mod resize_tests {
    use super::{DEFAULT_SIZE, Edge, MIN_SIZE, dragged_size, fit_size};

    #[test]
    fn the_size_stays_inside_the_window_and_above_the_minimum() {
        assert_eq!(fit_size(DEFAULT_SIZE, (1600., 1000.)), DEFAULT_SIZE);
        assert_eq!(fit_size((5000., 5000.), (1600., 1000.)), (1568., 864.));
        assert_eq!(fit_size((10., 10.), (1600., 1000.)), MIN_SIZE);
        // A window smaller than the minimum still gets the minimum.
        assert_eq!(fit_size((900., 700.), (500., 400.)), MIN_SIZE);
    }

    #[test]
    fn dragging_an_edge_follows_the_pointer() {
        let (start, from) = ((820., 580.), (1200., 690.));
        assert_eq!(dragged_size(Edge::Right, start, from, (1290., 999.)), (1000., 580.));
        assert_eq!(dragged_size(Edge::Bottom, start, from, (1300., 810.)), (820., 700.));
        assert_eq!(dragged_size(Edge::Corner, start, from, (1140., 610.)), (700., 500.));
    }
}
