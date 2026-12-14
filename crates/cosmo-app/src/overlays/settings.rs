//! Settings (modal, Ctrl+,): General (session view, worktrees, notices),
//! Agents (default agent; how Cosmo reaches each agent: subscription or API
//! key, command, models), Skills and Plugins (installed on this computer
//! for every agent, see `extensions`), Repositories (which projects are
//! trusted, see `repo_trust`), Appearance and Shortcuts; plus the
//! Notifications and Project (secrets & environment) panes and Settings
//! search (`settings_extra`).
//!
//! Drawn by the UI script `ui/surfaces/settings.js` (one pane module per
//! section in `ui/settings/`). This entity is the controller: it keeps the
//! section, the search, the panes' Rust state and the text fields, publishes
//! each pane as a topic (`set.<pane>`, built only while the pane is read)
//! and runs the panes' actions (`set.<pane>` with an `op`). The dialog's
//! box, its text fields and embedded views are natives (`settings/natives.rs`).

mod natives;

pub(crate) use natives::register_common as register_natives;

use crate::jsui::{self, bridge};
use crate::prefs::SessionView;
use crate::state::AppState;
use crate::theme;
use crate::ui::agent_picker::{AgentPicker, install_tip};
use crate::ui::*;
use cosmo_core::config::{ThemePref, secrets};
use cosmo_core::i18n::LOCALES;
use cosmo_core::providers::{AgentKind, AuthMode, Level, detect, models};
use gpui_kit::*;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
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
    /// The Lucide icon the nav shows.
    fn icon(self) -> &'static str {
        match self {
            Section::General => "settings",
            Section::Agents => "users",
            Section::Skills => "sparkles",
            Section::Plugins => "puzzle",
            Section::Mcp => "server",
            Section::Integrations => "plug",
            Section::Repositories => "shield-check",
            Section::Project => "key-round",
            Section::Notifications => "bell",
            Section::Appearance => "sun",
            Section::Terminal => "square-terminal",
            Section::Machines => "server",
            Section::Cleanup => "trash",
            Section::Shortcuts => "keyboard",
        }
    }
    fn from_key(key: &str) -> Option<Section> {
        Section::ALL.into_iter().find(|s| s.key() == key)
    }
}

/// A tone as the script's `tag` names it.
pub(crate) fn tone(t: Tone) -> &'static str {
    match t {
        Tone::Neutral => "neutral",
        Tone::Accent => "accent",
        Tone::Ok => "ok",
        Tone::Err => "err",
        Tone::Info => "info",
    }
}

/// An agent's fields: whether a key is stored, and a counter that sets the
/// fields again (the key field clears after a save).
#[derive(Default)]
struct ProviderFields {
    has_key: bool,
    rev: u64,
}

pub struct SettingsModal {
    state: Entity<AppState>,
    section: Section,
    providers: HashMap<AgentKind, ProviderFields>,
    /// The default agent's picker (a Rust view the Agents pane places).
    _default_agent: Entity<AgentPicker>,
    show_all: bool,
    /// Settings → Repositories, made when first shown.
    repo_trust: Option<Entity<super::repo_trust::RepoTrust>>,
    /// Settings → Skills and → Plugins, made when first shown.
    skills: Option<Entity<super::extensions::SkillsSettings>>,
    plugins: Option<Entity<super::extensions::PluginsSettings>>,
    /// Settings → MCP servers (`mcp`), made when first shown.
    mcp: Option<Entity<super::mcp::McpSettings>>,
    /// The dialog's keyboard (when no field has it: Escape, shortcuts).
    focus: FocusHandle,
    /// Settings search, and the panes of `settings_extra`.
    query: String,
    notifications: Option<Entity<super::settings_extra::NotificationsSettings>>,
    shortcuts: Option<Entity<super::settings_extra::ShortcutsSettings>>,
    project: Option<Entity<super::settings_extra::ProjectSettings>>,
    general_extra: Option<Entity<super::settings_extra::GeneralExtras>>,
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
        natives::view(cx, "default_agent", default_agent.clone().into());
        let me = cx.weak_entity();
        register(&me, &state, cx);
        natives::register(&me, cx);
        // The topics follow this dialog too (it exists once `new` returned):
        // its own choices (a section's local state, the agents shown).
        cx.defer(move |cx| {
            if let Some(this) = me.upgrade() {
                for topic in TOPICS {
                    bridge::watch(cx, topic, &this);
                }
            }
        });
        let mut this = Self {
            state,
            section: Section::General,
            providers: HashMap::new(),
            _default_agent: default_agent,
            show_all: false,
            repo_trust: None,
            skills: None,
            plugins: None,
            mcp: None,
            focus: cx.focus_handle(),
            query: String::new(),
            notifications: None,
            shortcuts: None,
            project: None,
            general_extra: None,
            terminal: None,
            machines: None,
            cleanup: None,
            integrations: None,
            updates: None,
            accounts: None,
            size_dirty: false,
            resize_from: None,
            _subs: vec![],
        };
        // Developer aid for screenshots: `COSMO_START_SECTION=<pane>`
        // (`terminal`, `mcp`, …) opens that pane first.
        let dev = std::env::var("COSMO_START_SECTION").ok().and_then(|k| Section::from_key(&format!("settings.{k}")));
        let first = if super::integrations::take_open_next() { Section::Integrations } else { dev.unwrap_or(Section::General) };
        this.show(first, cx);
        this
    }

    /// Does a section have something for the search words (its name or
    /// one of its settings)?
    fn section_matches(&self, s: Section) -> bool {
        let q = self.query.trim();
        q.is_empty() || super::settings_extra::matches(&t(s.key()), q) || super::settings_extra::section_words(s.key()).iter().any(|w| super::settings_extra::matches(w, q))
    }

    /// Settings search typed: rows without the words go; the pane on
    /// screen has nothing for them: show one that does.
    fn search(&mut self, text: String, cx: &mut Context<Self>) {
        self.query = text;
        if !self.query.trim().is_empty()
            && !self.section_matches(self.section)
            && let Some(s) = Section::ALL.iter().copied().find(|s| self.section_matches(*s))
        {
            self.show(s, cx);
        }
        let q = self.query.clone();
        if let Some(c) = &self.cleanup {
            c.update(cx, |c, cx| {
                c.query = q;
                cx.notify();
            });
        }
        cx.notify();
    }

    /// Show `s`, making its pane the first time.
    fn show(&mut self, s: Section, cx: &mut Context<Self>) {
        self.section = s;
        self.ensure(s, cx);
        if s == Section::Agents {
            self.state.update(cx, |st, cx| st.refresh_models(None, false, cx));
            self.prepare_agents(cx);
        }
        cx.notify();
    }

    /// The pane of `s` exists (and its topic follows it).
    fn ensure(&mut self, s: Section, cx: &mut Context<Self>) {
        let state = self.state.clone();
        match s {
            Section::General => {
                if self.general_extra.is_none() {
                    let e = cx.new(|cx| super::settings_extra::GeneralExtras::new(state.clone(), cx));
                    bridge::watch(cx, "set.general", &e);
                    self.general_extra = Some(e);
                }
                if self.updates.is_none() {
                    let u = cx.new(|cx| crate::updater::UpdatesSettings::new(state, cx));
                    bridge::watch(cx, "set.general", &u);
                    self.updates = Some(u);
                }
                changed(cx, "set.general");
            }
            Section::Agents => {
                if self.accounts.is_none() {
                    let a = cx.new(|_| super::accounts::AccountsSettings::new(state));
                    bridge::watch(cx, "set.agents", &a);
                    self.accounts = Some(a);
                }
                changed(cx, "set.agents");
            }
            Section::Skills => made(&mut self.skills, "set.skills", cx, |cx| super::extensions::SkillsSettings::new(state, cx)),
            Section::Plugins => made(&mut self.plugins, "set.plugins", cx, |cx| super::extensions::PluginsSettings::new(state, cx)),
            Section::Mcp => made(&mut self.mcp, "set.mcp", cx, |cx| super::mcp::McpSettings::new(state, cx)),
            Section::Integrations => made(&mut self.integrations, "set.integrations", cx, |_| super::integrations::IntegrationsSettings::new(state)),
            Section::Machines => made(&mut self.machines, "set.machines", cx, |cx| super::machines::MachinesSettings::new(state, cx)),
            Section::Repositories => made(&mut self.repo_trust, "set.repos", cx, |cx| super::repo_trust::RepoTrust::new(state, cx)),
            Section::Project => made(&mut self.project, "set.project", cx, |cx| super::settings_extra::ProjectSettings::new(state, cx)),
            Section::Notifications => made(&mut self.notifications, "set.notifications", cx, |cx| super::settings_extra::NotificationsSettings::new(state, cx)),
            Section::Shortcuts => made(&mut self.shortcuts, "set.shortcuts", cx, super::settings_extra::ShortcutsSettings::new),
            Section::Terminal => made(&mut self.terminal, "set.terminal", cx, |cx| super::terminal_settings::TerminalSettingsPane::new(state, cx)),
            Section::Appearance => changed(cx, "set.appearance"),
            Section::Cleanup => {
                if self.cleanup.is_none() {
                    let q = self.query.clone();
                    let c = cx.new(|cx| {
                        let mut c = super::cleanup::CleanupSettings::new(state, cx);
                        c.query = q;
                        c.titled = false;
                        c
                    });
                    natives::view(cx, "cleanup", c.clone().into());
                    self.cleanup = Some(c);
                }
            }
        }
    }

    fn prefs(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut crate::prefs::UiPrefs)) {
        self.state.update(cx, |s, cx| {
            f(&mut s.prefs);
            s.save_prefs();
            cx.notify();
        });
    }

    // ---- General ---------------------------------------------------------

    fn general_snapshot(&self, cx: &App) -> Value {
        let s = self.state.read(cx);
        let prefs = &s.prefs;
        json!({
            "chat": prefs.session_view == SessionView::Chat,
            "remember": prefs.remember_view,
            "new_worktree": prefs.new_worktree,
            "folder": home_short(&s.config.worktree_base()),
            "open_last": prefs.open_last,
            "updates": self.updates.as_ref().map(|u| u.read(cx).snapshot(cx)),
            "extras": self.general_extra.as_ref().map(|e| e.read(cx).snapshot(cx)),
        })
    }

    fn general_act(&mut self, op: GeneralOp, window: &mut Window, cx: &mut Context<Self>) {
        match op {
            GeneralOp::View { chat } => self.prefs(cx, |p| p.session_view = if chat { SessionView::Chat } else { SessionView::Terminal }),
            GeneralOp::Remember => self.prefs(cx, |p| p.remember_view = !p.remember_view),
            GeneralOp::NewWorktree { on } => {
                self.prefs(cx, |p| p.new_worktree = on);
                self.state.update(cx, |s, _| {
                    s.config.worktree_by_default = on;
                    s.save_config();
                });
            }
            GeneralOp::ChooseFolder => self.choose_worktree_dir(window, cx),
            GeneralOp::OpenLast => self.prefs(cx, |p| p.open_last = !p.open_last),
            GeneralOp::Onboarding => window.dispatch_action(Box::new(crate::ShowOnboarding), cx),
        }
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

    // ---- Appearance ------------------------------------------------------

    fn appearance_snapshot(&self, cx: &App) -> Value {
        let s = self.state.read(cx);
        let cfg = &s.config;
        let prefs = &s.prefs;
        let theme = match cfg.theme {
            ThemePref::Light => "light",
            ThemePref::Dark => "dark",
            ThemePref::System => "system",
        };
        // Language: System, then each language in its own name.
        let mut langs = vec![json!({ "code": cosmo_core::i18n::SYSTEM, "name": t("settings.language_system") })];
        langs.extend(LOCALES.iter().map(|(code, name, _)| json!({ "code": code, "name": name })));
        // The accent swatches: the default (none chosen), then the others.
        let current = prefs.look.accent.as_deref().and_then(theme::parse_color);
        let accents: Vec<Value> = std::iter::once(None)
            .chain(theme::ACCENTS.iter().skip(1).map(|c| Some(*c)))
            .map(|c| json!({ "id": c.unwrap_or(0), "color": format!("#{:06x}ff", c.unwrap_or(theme::ACCENTS[0])), "value": c.map(|v| format!("#{v:06x}")), "on": current == c }))
            .collect();
        let named = |dark: bool| -> Vec<Value> {
            let current = if dark { prefs.look.dark_theme.clone() } else { prefs.look.light_theme.clone() };
            std::iter::once(None)
                .chain(theme::named_for(dark).into_iter().map(Some))
                .map(|n| json!({ "id": n.unwrap_or("cosmo"), "name": n, "label": n.map(str::to_string).unwrap_or_else(|| t("settings.theme_cosmo")), "on": current.as_deref() == n }))
                .collect()
        };
        json!({
            "theme": theme,
            "locale": cfg.locale,
            "langs": langs,
            "reduce_motion": prefs.reduce_motion,
            "pet": prefs.pet,
            "blur": prefs.window_blur,
            "status_bar": prefs.status_bar,
            "accents": accents,
            "dark_themes": named(true),
            "light_themes": named(false),
        })
    }

    fn appearance_act(&mut self, op: AppearanceOp, window: &mut Window, cx: &mut Context<Self>) {
        match op {
            AppearanceOp::Theme { pref } => {
                let pref = match pref.as_str() {
                    "light" => ThemePref::Light,
                    "dark" => ThemePref::Dark,
                    _ => ThemePref::System,
                };
                self.state.update(cx, |s, _| {
                    s.config.theme = pref;
                    s.save_config();
                });
                theme::apply(pref, Some(window), cx);
            }
            AppearanceOp::Locale { code } => {
                crate::i18n::apply(&code);
                self.state.update(cx, |s, cx| {
                    s.config.locale = code;
                    s.save_config();
                    cx.notify();
                });
                window.refresh();
                cx.refresh_windows();
            }
            AppearanceOp::ReduceMotion => {
                self.prefs(cx, |p| p.reduce_motion = !p.reduce_motion);
                let on = self.state.read(cx).prefs.reduce_motion;
                crate::ui::motion::apply_reduce_motion(on, cx);
            }
            AppearanceOp::Pet => self.prefs(cx, |p| p.pet = !p.pet),
            AppearanceOp::Blur => {
                self.prefs(cx, |p| p.window_blur = !p.window_blur);
                let on = self.state.read(cx).prefs.window_blur;
                crate::theme::set_blur(on);
                window.set_background_appearance(crate::theme::window_background(on));
                cx.refresh_windows();
            }
            AppearanceOp::StatusBar => self.prefs(cx, |p| p.status_bar = !p.status_bar),
            AppearanceOp::Accent { value } => self.set_look(window, cx, |l| l.accent = value),
            AppearanceOp::Named { dark, name } => self.set_look(window, cx, |l| {
                if dark {
                    l.dark_theme = name;
                } else {
                    l.light_theme = name;
                }
            }),
        }
        cx.notify();
    }

    /// A colour choice: saved, then the palette made again (it fades).
    fn set_look(&mut self, window: &mut Window, cx: &mut Context<Self>, f: impl FnOnce(&mut theme::Look)) {
        self.prefs(cx, |p| f(&mut p.look));
        let s = self.state.read(cx);
        theme::set_look(&s.prefs.look);
        let pref = s.config.theme;
        theme::apply(pref, Some(window), cx);
        cx.refresh_windows();
    }

    // ---- Agents ----------------------------------------------------------

    /// Fields for every agent shown, and each installed one's sign-in, read
    /// once when first shown.
    fn prepare_agents(&mut self, cx: &mut Context<Self>) {
        for k in self.shown(cx) {
            self.ensure_fields(k);
            if detect::installed(k) == Some(true) {
                self.check_sign_in(k, false, cx);
            }
        }
        changed(cx, "set.agents");
    }

    fn ensure_fields(&mut self, kind: AgentKind) {
        self.providers.entry(kind).or_insert_with(|| ProviderFields { has_key: kind.key_name().is_some() && secrets::get(kind).is_some(), rev: 0 });
    }

    fn shown(&self, cx: &App) -> Vec<AgentKind> {
        let cfg = &self.state.read(cx).config;
        AgentKind::all()
            .filter(|&k| self.show_all || detect::installed(k) == Some(true) || k.level() == Level::Deep || k == cfg.default_agent || cfg.provider(k).auth == AuthMode::ApiKey)
            // Another installed agent under a second name: only with "show all".
            .filter(|&k| self.show_all || k == cfg.default_agent || !detect::hidden(k))
            .collect()
    }

    fn save_provider(&mut self, kind: AgentKind, f: SaveArgs, cx: &mut Context<Self>) {
        let command = f.command.trim().to_string();
        let models: Vec<String> = f.models.split(',').map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
        let env = parse_env_text(&f.env);
        let mut local_port = None;
        if kind == AgentKind::OLLAMA {
            if f.local_model.as_deref().is_some_and(|name| !name.trim().is_empty() && !cosmo_core::session::ollama::local_tag(name.trim())) {
                self.state.update(cx, |s, _| s.toast(t("settings.ollama_local_only"), true));
                return;
            }
            if !f.local_port.trim().is_empty() {
                let Ok(port) = f.local_port.trim().parse::<std::num::NonZeroU16>() else {
                    self.state.update(cx, |s, _| s.toast(t("settings.ollama_bad_port"), true));
                    return;
                };
                local_port = Some(port);
            }
        }
        self.state.update(cx, |s, _| {
            let p = s.config.provider_mut(kind);
            if !command.is_empty() {
                p.command = command.clone();
            }
            if kind == AgentKind::OLLAMA
                && let Some(model) = f.local_model.as_deref()
            {
                if p.ollama_port != local_port {
                    p.listed = None;
                    p.ollama_port = local_port;
                }
                let model = model.trim();
                p.default_model = if model.is_empty() { "default".into() } else { model.into() };
            }
            if kind != AgentKind::OLLAMA {
                p.extra_models = models;
                p.env = env;
            }
            s.save_config();
            detect::refresh(&s.config);
        });
        let fields = self.providers.entry(kind).or_default();
        if kind == AgentKind::OLLAMA {
            fields.rev += 1;
        }
        let res = if f.key.trim().is_empty() {
            Ok(t("settings.saved"))
        } else {
            // The key goes to the keychain; its field clears.
            fields.rev += 1;
            fields.has_key = true;
            secrets::set(kind, &f.key).map(|_| t("settings.key_saved"))
        };
        self.state.update(cx, |s, cx| {
            match res {
                Ok(m) => s.toast(m, false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
        });
        if kind == AgentKind::OLLAMA {
            self.state.update(cx, |s, cx| s.refresh_models(Some(kind), true, cx));
            changed(cx, "set.agents");
        } else {
            self.check_sign_in(kind, true, cx);
        }
    }

    /// Read `kind`'s sign-in status again (`force`), or the first time.
    fn check_sign_in(&mut self, kind: AgentKind, force: bool, cx: &mut Context<Self>) {
        use cosmo_core::agent_auth as auth;
        if kind == AgentKind::OLLAMA {
            return;
        }
        if !force && (auth::cached(kind, None).is_some() || auth::checking(kind, None)) {
            return;
        }
        let settings = self.state.read(cx).config.provider(kind);
        let key = secrets::cached(kind).flatten().is_some() || self.providers.get(&kind).is_some_and(|f| f.has_key);
        auth::refresh(auth::Probe::new(kind, &settings, None, key));
        // The status arrives later: read it again while it is being checked.
        let me = cx.weak_entity();
        cx.spawn(async move |_, cx| {
            for _ in 0..240 {
                cx.background_executor().timer(std::time::Duration::from_millis(250)).await;
                let done = cx.update(|cx| {
                    changed(cx, "set.agents");
                    !auth::checking(kind, None)
                });
                if done || me.upgrade().is_none() {
                    break;
                }
            }
        })
        .detach();
        cx.notify();
    }

    /// Agent integrations (`cosmo_core::agent_integrations`): a hook or
    /// plugin in the agent's own configuration that reports its state to the
    /// terminal it runs in. Written only when the user clicks Install;
    /// Uninstall removes exactly those files.
    fn integration_snapshot(kind: AgentKind) -> Option<Value> {
        use cosmo_core::agent_integrations::{self as ai, Home, Status, Target};
        let target = Target::for_agent(kind.id())?;
        let status = ai::status(target, &Home::current());
        let (label, tn) = match &status {
            Status::NoAgent => (t("integ.no_agent"), Tone::Neutral),
            Status::Missing => (t("integ.missing"), Tone::Neutral),
            Status::Installed => (t("integ.installed"), Tone::Ok),
            Status::Outdated { .. } => (t("integ.outdated"), Tone::Info),
        };
        let install = match status {
            Status::Missing => Some(t("integ.install")),
            Status::Outdated { .. } => Some(t("integ.update")),
            _ => None,
        };
        Some(json!({
            "label": label,
            "tone": tone(tn),
            "what": if target.reports_state() { t("integ.what_state") } else { t("integ.what_session") },
            "install": install,
            "uninstall": matches!(status, Status::Installed | Status::Outdated { .. }),
        }))
    }

    fn integration_act(&mut self, kind: AgentKind, install: bool, cx: &mut Context<Self>) {
        use cosmo_core::agent_integrations::{self as ai, Home, Target};
        let Some(target) = Target::for_agent(kind.id()) else { return };
        let home = Home::current();
        let res = if install { ai::install(target, &home) } else { ai::uninstall(target, &home) };
        self.state.update(cx, |s, cx| {
            match res {
                Ok(_) => s.toast(tf(if install { "integ.done_install" } else { "integ.done_uninstall" }, &[("agent", kind.label())]), false),
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
    }

    /// Sign-in (`agent_login`): the agent's sign-in status, read without
    /// starting a session, and Sign in / Sign out in Cosmo's own terminal.
    fn sign_in_snapshot(kind: AgentKind) -> Option<Value> {
        use cosmo_core::agent_auth::{self as auth, Action, AuthState};
        if kind == AgentKind::OLLAMA || detect::installed(kind) != Some(true) {
            return None;
        }
        let status = auth::cached(kind, None);
        let checking = auth::checking(kind, None);
        let (text, tn) = match &status {
            _ if checking && status.is_none() => (t("login.checking"), Tone::Neutral),
            Some(s) => super::agent_login::status_text(s),
            None => (t("login.unknown"), Tone::Neutral),
        };
        let state = status.as_ref().map(|s| s.state).unwrap_or_default();
        let api_key = status.as_ref().is_some_and(|s| s.api_key);
        let signed_out = state != AuthState::SignedIn;
        Some(json!({
            "text": text,
            "tone": tone(tn),
            "checking": checking,
            "login": !api_key && auth::supports(kind, Action::Login),
            "login_primary": signed_out,
            "device": !api_key && signed_out && auth::supports(kind, Action::DeviceLogin),
            "logout": !api_key && state == AuthState::SignedIn && status.as_ref().is_some_and(|s| s.via_env.is_none()) && auth::supports(kind, Action::Logout),
        }))
    }

    fn provider_snapshot(&self, kind: AgentKind, cx: &App) -> Value {
        let prov = self.state.read(cx).config.provider(kind);
        let installed = detect::installed(kind);
        let key_env = kind.key_env();
        // Where the pickers' models come from, and a way to ask the CLI again.
        let listing = models::can_list(kind).then(|| {
            let choices = prov.model_choices();
            let from_cli = prov.listed.as_ref().is_some_and(|l| !l.models.is_empty());
            let busy = models::running(kind);
            json!({
                "text": if busy { t("models.refreshing") } else if kind == AgentKind::OLLAMA { t("settings.ollama_models") } else if from_cli { tf("models.listed", &[("count", &choices.len().to_string())]) } else { t("models.catalogue") },
                "names": choices.iter().map(|m| m.label.as_str()).collect::<Vec<_>>().join(", "),
                "busy": busy,
                "refresh": installed == Some(true),
            })
        });
        json!({
            "id": kind.id(),
            "label": kind.label(),
            "command": prov.command,
            "models": prov.extra_models.join(", "),
            "local_tags": if kind == AgentKind::OLLAMA { prov.model_choices().into_iter().map(|m| m.id).collect::<Vec<_>>() } else { vec![] },
            "local_port": prov.ollama_port.map(|p| p.to_string()).unwrap_or_default(),
            "local_model": if prov.default_model == "default" { "" } else { &prov.default_model },
            "env": env_text(&prov.env),
            "rev": self.providers.get(&kind).map(|f| f.rev).unwrap_or(0),
            "installed": match installed { Some(true) => "yes", Some(false) => "no", None => "checking" },
            "install_tip": (installed == Some(false)).then(|| install_tip(kind)),
            "key_env": key_env.is_some(),
            "api_key": prov.auth == AuthMode::ApiKey,
            "has_key": self.providers.get(&kind).is_some_and(|f| f.has_key),
            "key_hint": key_env.map(|var| tf("login.key_env", &[("agent", kind.label()), ("var", var)])),
            "fields": self.providers.contains_key(&kind),
            "sign_in": Self::sign_in_snapshot(kind),
            "integration": Self::integration_snapshot(kind),
            "listing": listing,
        })
    }

    fn agents_snapshot(&self, cx: &App) -> Value {
        json!({
            "show_all": self.show_all,
            "total": AgentKind::all().count(),
            "providers": self.shown(cx).into_iter().map(|k| self.provider_snapshot(k, cx)).collect::<Vec<_>>(),
            "accounts": self.accounts.as_ref().map(|a| a.read(cx).snapshot(cx)),
        })
    }

    fn agents_act(&mut self, op: AgentsOp, cx: &mut Context<Self>) {
        use cosmo_core::agent_auth::Action;
        let kind = |id: &str| AgentKind::from_id(id);
        match op {
            AgentsOp::ShowAll => {
                self.show_all = !self.show_all;
                self.prepare_agents(cx);
            }
            AgentsOp::Auth { agent, key } => {
                let Some(k) = kind(&agent) else { return };
                self.state.update(cx, |s, cx| {
                    s.config.provider_mut(k).auth = if key { AuthMode::ApiKey } else { AuthMode::Subscription };
                    s.save_config();
                    cx.notify();
                });
                self.check_sign_in(k, true, cx);
            }
            AgentsOp::Save { agent, fields } => {
                if let Some(k) = kind(&agent) {
                    self.save_provider(k, fields, cx);
                }
            }
            AgentsOp::Forget { agent } => {
                let Some(k) = kind(&agent) else { return };
                let res = secrets::set(k, "");
                if let Some(f) = self.providers.get_mut(&k) {
                    f.has_key = false;
                }
                self.state.update(cx, |s, cx| {
                    match res {
                        Ok(()) => s.toast(t("settings.key_removed"), false),
                        Err(e) => s.toast(format!("{e}"), true),
                    }
                    cx.notify();
                });
                self.check_sign_in(k, true, cx);
            }
            AgentsOp::Check { agent } => {
                if let Some(k) = kind(&agent) {
                    self.check_sign_in(k, true, cx);
                }
            }
            AgentsOp::Login { agent, action } => {
                let Some(k) = kind(&agent) else { return };
                let action = match action.as_str() {
                    "device" => Action::DeviceLogin,
                    "logout" => Action::Logout,
                    _ => Action::Login,
                };
                let config = self.state.read(cx).config.clone();
                super::agent_login::open(super::agent_login::LoginRequest { kind: k, account: None, account_label: None, action, settings: config.provider(k) }, cx);
            }
            AgentsOp::Integration { agent, install } => {
                if let Some(k) = kind(&agent) {
                    self.integration_act(k, install, cx);
                }
            }
            AgentsOp::Models { agent } => {
                if let Some(k) = kind(&agent) {
                    self.state.update(cx, |s, cx| s.refresh_models(Some(k), true, cx));
                }
            }
        }
        cx.notify();
    }

    // ---- The dialog ------------------------------------------------------

    fn props(&self) -> Value {
        json!({
            "section": self.section.key(),
            "query": self.query,
            "sections": Section::ALL.iter().map(|s| json!({ "key": s.key(), "label": t(s.key()), "icon": s.icon(), "shown": self.section_matches(*s) })).collect::<Vec<_>>(),
        })
    }
}

/// A topic may have changed. Said after the current update: its snapshot
/// reads this dialog, which may be the entity being updated now.
fn changed(cx: &mut App, topic: &'static str) {
    cx.defer(move |cx| bridge::changed(cx, topic));
}

/// A pane's entity, made once; its topic follows it from then on.
fn made<T: 'static>(slot: &mut Option<Entity<T>>, topic: &'static str, cx: &mut Context<SettingsModal>, f: impl FnOnce(&mut Context<T>) -> T) {
    if slot.is_none() {
        let e = cx.new(f);
        bridge::watch(cx, topic, &e);
        *slot = Some(e);
    }
    changed(cx, topic);
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum GeneralOp {
    View { chat: bool },
    Remember,
    NewWorktree { on: bool },
    ChooseFolder,
    OpenLast,
    Onboarding,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum AppearanceOp {
    Theme { pref: String },
    Locale { code: String },
    ReduceMotion,
    Pet,
    Blur,
    StatusBar,
    Accent { value: Option<String> },
    Named { dark: bool, name: Option<String> },
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum AgentsOp {
    ShowAll,
    Auth { agent: String, key: bool },
    Save {
        agent: String,
        #[serde(flatten)]
        fields: SaveArgs,
    },
    Forget { agent: String },
    Check { agent: String },
    Login { agent: String, action: String },
    Integration { agent: String, install: bool },
    Models { agent: String },
}

/// What an agent's fields hold when Save is clicked.
#[derive(Deserialize, Default)]
#[serde(default)]
struct SaveArgs {
    key: String,
    command: String,
    models: String,
    local_model: Option<String>,
    local_port: String,
    env: String,
}

#[derive(Deserialize)]
struct SectionArg {
    key: String,
}

#[derive(Deserialize)]
struct TextArg {
    text: String,
}

/// An action on the dialog itself.
fn on<P: DeserializeOwned + 'static>(cx: &mut App, me: &WeakEntity<SettingsModal>, name: &'static str, f: impl Fn(&mut SettingsModal, P, &mut Window, &mut Context<SettingsModal>) + 'static) {
    let me = me.clone();
    bridge::action(cx, name, move |p: P, window, cx| {
        let _ = me.update(cx, |this, cx| f(this, p, window, cx));
    });
}

/// An action on one pane's entity (made first if it is not yet).
fn on_pane<P: DeserializeOwned + 'static, T: 'static>(
    cx: &mut App,
    me: &WeakEntity<SettingsModal>,
    name: &'static str,
    section: Section,
    get: fn(&SettingsModal) -> Option<Entity<T>>,
    f: impl Fn(&mut T, P, &mut Window, &mut Context<T>) + 'static,
) {
    let me = me.clone();
    let f = std::rc::Rc::new(f);
    bridge::action(cx, name, move |p: P, window, cx| {
        let f = f.clone();
        let _ = me.update(cx, |this, cx| {
            this.ensure(section, cx);
            if let Some(pane) = get(this) {
                pane.update(cx, |pane, cx| f(pane, p, window, cx));
            }
        });
    });
}

/// A pane's topic: its snapshot, built from the dialog (null while closed).
fn pane_topic(cx: &mut App, me: &WeakEntity<SettingsModal>, state: &Entity<AppState>, name: &'static str, f: fn(&SettingsModal, &App) -> Value) {
    let me = me.clone();
    bridge::topic(cx, name, move |cx| me.upgrade().map(|m| f(m.read(cx), cx)).unwrap_or(Value::Null));
    bridge::watch(cx, name, state);
}

fn snap<T: 'static>(slot: &Option<Entity<T>>, cx: &App, f: fn(&T, &App) -> Value) -> Value {
    slot.as_ref().map(|e| f(e.read(cx), cx)).unwrap_or(Value::Null)
}

/// Every pane's topic.
const TOPICS: [&str; 13] = ["set.general", "set.agents", "set.appearance", "set.skills", "set.plugins", "set.mcp", "set.integrations", "set.machines", "set.repos", "set.project", "set.notifications", "set.shortcuts", "set.terminal"];

/// Topics and actions of every pane.
fn register(me: &WeakEntity<SettingsModal>, state: &Entity<AppState>, cx: &mut App) {
    pane_topic(cx, me, state, "set.general", |m, cx| m.general_snapshot(cx));
    pane_topic(cx, me, state, "set.agents", |m, cx| m.agents_snapshot(cx));
    pane_topic(cx, me, state, "set.appearance", |m, cx| m.appearance_snapshot(cx));
    pane_topic(cx, me, state, "set.skills", |m, cx| snap(&m.skills, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.plugins", |m, cx| snap(&m.plugins, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.mcp", |m, cx| snap(&m.mcp, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.integrations", |m, cx| snap(&m.integrations, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.machines", |m, cx| snap(&m.machines, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.repos", |m, cx| snap(&m.repo_trust, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.project", |m, cx| snap(&m.project, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.notifications", |m, cx| snap(&m.notifications, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.shortcuts", |m, cx| snap(&m.shortcuts, cx, |p, cx| p.snapshot(cx)));
    pane_topic(cx, me, state, "set.terminal", |m, cx| snap(&m.terminal, cx, |p, cx| p.snapshot(cx)));

    on(cx, me, "set.section", |this, a: SectionArg, _, cx| {
        if let Some(s) = Section::from_key(&a.key) {
            this.show(s, cx);
        }
    });
    on(cx, me, "set.search", |this, a: TextArg, _, cx| this.search(a.text, cx));
    on(cx, me, "set.general", |this, op: GeneralOp, window, cx| this.general_act(op, window, cx));
    on(cx, me, "set.appearance", |this, op: AppearanceOp, window, cx| this.appearance_act(op, window, cx));
    on(cx, me, "set.agents", |this, op: AgentsOp, _, cx| this.agents_act(op, cx));
    on_pane(cx, me, "set.extras", Section::General, |m| m.general_extra.clone(), |p, op, window, cx| p.act(op, window, cx));
    on_pane(cx, me, "set.updates", Section::General, |m| m.updates.clone(), |p, op, window, cx| p.act(op, window, cx));
    on_pane(cx, me, "set.accounts", Section::Agents, |m| m.accounts.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.skills", Section::Skills, |m| m.skills.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.plugins", Section::Plugins, |m| m.plugins.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.mcp", Section::Mcp, |m| m.mcp.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.integrations", Section::Integrations, |m| m.integrations.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.machines", Section::Machines, |m| m.machines.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.repos", Section::Repositories, |m| m.repo_trust.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.project", Section::Project, |m| m.project.clone(), |p, op, window, cx| p.act(op, window, cx));
    on_pane(cx, me, "set.notifications", Section::Notifications, |m| m.notifications.clone(), |p, op, window, cx| p.act(op, window, cx));
    on_pane(cx, me, "set.shortcuts", Section::Shortcuts, |m| m.shortcuts.clone(), |p, op, _, cx| p.act(op, cx));
    on_pane(cx, me, "set.terminal", Section::Terminal, |m| m.terminal.clone(), |p, op, _, cx| p.act(op, cx));
}

impl Render for SettingsModal {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        jsui::surface("settings", "settings-surface").props(self.props()).on("close", move |_, _, cx| {
            let _ = me.update(cx, |_, cx| cx.emit(SettingsEvent::Close));
        })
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
    let home = cosmo_core::home::dir().map(|h| h.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string());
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
