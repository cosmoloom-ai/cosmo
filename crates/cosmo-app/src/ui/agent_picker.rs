//! Agent picker, after the launch picker: one popup to choose the agent
//! (with its logo), the model (list, search or a typed custom model), the
//! effort and the permission. "Default" entries follow Settings → Default agent.
//! Every agent of the catalogue is listed; installed ones first, the others
//! dimmed with their install command as a tooltip.

//!
//! Drawn by the UI script `ui/surfaces/agent_picker.js`; the search and
//! custom model fields are Rust's (the picker focuses the search when it
//! opens).

use crate::i18n::{t, tf};
use crate::state::AppState;
use cosmo_core::crew::Seat;
use cosmo_core::providers::{AgentKind, Effort, Permission, detect};
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
use serde::Serialize;

/// Whether the agent's CLI has a flag for this permission mode.
pub fn supports_permission(kind: AgentKind, perm: Permission) -> bool {
    let f = &kind.spec().permissions;
    match perm {
        Permission::Inherit | Permission::Cli => true,
        Permission::Plan => f.plan.is_some() || f.ask.is_some(),
        Permission::Auto => f.accept_edits.is_some() || f.auto.is_some(),
        Permission::Full => f.full.is_some() || f.full_env.is_some(),
    }
}

/// Tooltip for an agent that is not installed (or not checked yet).
pub fn install_tip(kind: AgentKind) -> String {
    let spec = kind.spec();
    if !spec.available_here() {
        return t("agents.unavailable_os");
    }
    match spec.install_hint() {
        Some(cmd) => tf("agents.install_with", &[("cmd", &cmd)]),
        None => tf("agents.install_from", &[("url", spec.homepage)]),
    }
}

/// Installed agents the user did not turn off ("Installed agents"
/// switches): what launch menus offer.
pub fn enabled_agents(config: &cosmo_core::config::AppConfig) -> Vec<AgentKind> {
    AgentKind::all().filter(|k| detect::installed(*k) == Some(true) && !config.provider(*k).disabled && !detect::hidden(*k)).collect()
}

/// A permission mode's icon (Lucide name).
pub fn permission_icon(p: Permission) -> &'static str {
    match p {
        Permission::Inherit => "corner-down-right",
        Permission::Cli => "terminal",
        Permission::Plan => "clipboard-list",
        Permission::Auto => "zap",
        Permission::Full => "shield-alert",
    }
}

pub struct AgentPicker {
    state: Entity<AppState>,
    id: SharedString,
    pub value: Seat,
    /// Permissions offered; empty hides the column.
    permissions: Vec<Permission>,
    /// Label for `Permission::Inherit` ("Default" or "Same as leader").
    inherit_label: String,
    open: bool,
    search: Entity<InputState>,
    custom: Entity<InputState>,
    _subs: Vec<Subscription>,
}

impl AgentPicker {
    fn new(state: Entity<AppState>, id: impl Into<SharedString>, value: Seat, window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("picker.search")));
        let custom = cx.new(|cx| InputState::new(window, cx).placeholder(t("picker.custom_model")));
        let subs = vec![
            cx.subscribe(&search, |_, _, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Change) {
                    cx.notify();
                }
            }),
            cx.subscribe_in(&custom, window, |this, _, ev: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { .. } = ev {
                    let m = this.custom.read(cx).value().trim().to_string();
                    if !m.is_empty() {
                        this.value.model = m;
                        this.custom.update(cx, |s, cx| s.set_value("", window, cx));
                        this.changed(cx);
                    }
                }
            }),
        ];
        let permissions = Permission::LEADER.to_vec();
        Self { state, id: id.into(), value, permissions, inherit_label: t("picker.default"), open: false, search, custom, _subs: subs }
    }

    fn changed(&mut self, cx: &mut Context<Self>) {
        // The picker edits Settings › Default agent directly.
        let v = self.value.clone();
        self.state.update(cx, |s, cx| {
            s.config.default_agent = v.agent;
            let p = s.config.provider_mut(v.agent);
            p.default_model = if v.model.is_empty() { "default".into() } else { v.model.clone() };
            p.default_effort = v.effort;
            p.default_permission = v.permission;
            s.save_config();
            cx.notify();
        });
        cx.notify();
    }

    /// A picker that shows and edits the default agent.
    pub fn defaults(state: Entity<AppState>, id: impl Into<SharedString>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let value = state.read(cx).config.default_seat("default");
        let obs = cx.observe(&state, |this: &mut Self, state, cx| {
            let fresh = state.read(cx).config.default_seat("default");
            if fresh.agent != this.value.agent || fresh.model != this.value.model || fresh.effort != this.value.effort || fresh.permission != this.value.permission {
                this.value = fresh;
                cx.notify();
            }
        });
        let mut this = Self::new(state, id, value, window, cx);
        this._subs.push(obs);
        this
    }

    fn model_label(&self, cx: &App) -> String {
        let m = &self.value.model;
        if m.is_empty() || m == "default" {
            return t("picker.cli_default");
        }
        self.state.read(cx).config.provider(self.value.agent).model_label(m)
    }

    fn summary(&self, cx: &App) -> String {
        let mut parts = vec![self.model_label(cx)];
        if self.value.effort != Effort::Default {
            parts.push(t(self.value.effort.key()));
        }
        if !self.permissions.is_empty() && self.value.permission != Permission::Inherit {
            parts.push(t(self.value.permission.key()));
        }
        parts.join(" \u{b7} ")
    }

    fn set_open(&mut self, open: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.open = open;
        if open {
            let h = self.search.read(cx).focus_handle(cx);
            window.focus(&h, cx);
            let agent = self.value.agent;
            self.state.update(cx, |s, cx| s.refresh_models(Some(agent), false, cx));
        }
        cx.notify();
    }

    fn handle(&mut self, msg: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            Msg::Toggle => return self.set_open(!self.open, window, cx),
            Msg::Close => return self.set_open(false, window, cx),
            Msg::Agent { id } => {
                let Some(k) = AgentKind::from_id(&id) else { return };
                if self.value.agent != k {
                    self.value.agent = k;
                    self.value.model = self.state.read(cx).config.provider(k).default_model;
                    self.state.update(cx, |s, cx| s.refresh_models(Some(k), false, cx));
                }
            }
            Msg::Model { id } => self.value.model = id,
            Msg::Effort { ix } => {
                let Some(e) = Effort::ALL.get(ix) else { return };
                self.value.effort = *e;
            }
            Msg::Perm { ix } => {
                let Some(p) = self.permissions.get(ix) else { return };
                self.value.permission = *p;
            }
            Msg::Account { id } => {
                if let Some(provider) = cosmo_core::accounts::Provider::of(self.value.agent)
                    && let Err(e) = cosmo_core::accounts::update(|a| a.set_active(provider, id.as_deref()))
                {
                    self.state.update(cx, |s, _| s.toast(format!("{e:#}"), true));
                }
                return cx.notify();
            }
        }
        self.changed(cx);
    }

    fn props(&self, cx: &App) -> Props {
        let id = self.id.to_string();
        let current = self.value.agent;
        let mut p = Props {
            id: id.clone(),
            open: self.open,
            agent: current.id().to_string(),
            label: current.label().to_string(),
            summary: self.summary(cx),
            agents: vec![],
            models: vec![],
            takes_model: current.spec().model_flag.is_some(),
            efforts: vec![],
            accounts: vec![],
            permissions: vec![],
        };
        if !self.open {
            return p;
        }
        let q = self.search.read(cx).value().to_lowercase();
        let cfg = &self.state.read(cx).config;
        // Installed agents first, then the rest in catalogue order. Agents
        // turned off in the catalogue are not offered (the current one stays).
        let mut kinds: Vec<AgentKind> = AgentKind::all()
            .filter(|k| *k == current || (!cfg.provider(*k).disabled && !detect::hidden(*k)))
            .filter(|k| {
                let s = k.spec();
                q.is_empty() || [s.name, s.vendor, s.id].iter().any(|v| v.to_lowercase().contains(&q))
            })
            .collect();
        kinds.sort_by_key(|k| detect::installed(*k) != Some(true));
        p.agents = kinds
            .into_iter()
            .map(|k| {
                let installed = detect::installed(k) == Some(true);
                AgentOpt { key: format!("{id}-ag-{k:?}"), id: k.id().to_string(), label: k.label().to_string(), selected: k == current, installed, tip: if installed { String::new() } else { install_tip(k) } }
            })
            .collect();
        let provider = cfg.provider(current);
        let is_default = self.value.model.is_empty() || self.value.model == "default";
        p.models.push(Opt { key: format!("{id}-m-default"), id: "default".into(), label: t("picker.cli_default"), selected: is_default, icon: "", tip: String::new(), dim: false });
        if p.takes_model {
            let mut listed = provider.model_choices();
            if !is_default && !listed.iter().any(|m| m.id == self.value.model) {
                listed.push(cosmo_core::providers::models::ModelEntry::new(self.value.model.clone(), provider.model_label(&self.value.model)));
            }
            for m in listed.into_iter().filter(|m| q.is_empty() || m.label.to_lowercase().contains(&q) || m.id.to_lowercase().contains(&q)) {
                p.models.push(Opt { key: format!("{id}-m-{}", m.id), selected: self.value.model == m.id, id: m.id, label: m.label, icon: "", tip: String::new(), dim: false });
            }
        }
        let takes_effort = current.spec().effort.is_some();
        p.efforts = Effort::ALL
            .iter()
            .enumerate()
            .filter(|(_, e)| takes_effort || **e == Effort::Default)
            .map(|(i, &e)| Opt { key: format!("{id}-e-{e:?}"), id: i.to_string(), label: if e == Effort::Default { t("picker.cli_default") } else { t(e.key()) }, selected: self.value.effort == e, icon: "gauge", tip: String::new(), dim: false })
            .collect();
        // Account switcher: the account new sessions of this agent use.
        if let Some(provider) = cosmo_core::accounts::Provider::of(current) {
            let all = cosmo_core::accounts::get();
            if all.of(provider).next().is_some() {
                let active = all.active(provider).map(|a| a.id.clone());
                p.accounts = std::iter::once((None, t("accounts.system_default")))
                    .chain(all.of(provider).map(|a| (Some(a.id.clone()), a.label.clone())))
                    .map(|(aid, label)| Opt { key: format!("{id}-acct-{}", aid.as_deref().unwrap_or("system")), selected: active == aid, icon: if aid.is_some() { "user-round" } else { "circle-user" }, id: aid.unwrap_or_default(), label, tip: String::new(), dim: false })
                    .collect();
            }
        }
        p.permissions = self
            .permissions
            .iter()
            .enumerate()
            .map(|(i, &perm)| {
                let supported = supports_permission(current, perm);
                Opt {
                    key: format!("{id}-p-{perm:?}"),
                    id: i.to_string(),
                    label: if perm == Permission::Inherit { self.inherit_label.clone() } else { t(perm.key()) },
                    selected: self.value.permission == perm,
                    icon: permission_icon(perm),
                    tip: match (perm, supported) {
                        (Permission::Inherit, _) => String::new(),
                        (_, false) => t("perm.unsupported"),
                        _ => t(&format!("{}.desc", perm.key())),
                    },
                    dim: !supported,
                }
            })
            .collect();
        p
    }
}

/// What the picker's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Toggle,
    Close,
    Agent { id: String },
    Model { id: String },
    Effort { ix: usize },
    Perm { ix: usize },
    /// `None`: the system's own account.
    Account { id: Option<String> },
}

#[derive(Serialize)]
struct AgentOpt {
    /// The row's selector.
    key: String,
    id: String,
    label: String,
    selected: bool,
    installed: bool,
    /// How to install it (not installed).
    tip: String,
}

#[derive(Serialize)]
struct Opt {
    key: String,
    id: String,
    label: String,
    selected: bool,
    /// Leading icon (Lucide), or none.
    icon: &'static str,
    tip: String,
    /// Offered but not supported by this agent.
    dim: bool,
}

#[derive(Serialize)]
struct Props {
    /// The picker's id (the stem of its selectors and fields).
    id: String,
    open: bool,
    agent: String,
    label: String,
    summary: String,
    agents: Vec<AgentOpt>,
    models: Vec<Opt>,
    /// The agent has a model flag (else its own config picks the model).
    takes_model: bool,
    efforts: Vec<Opt>,
    accounts: Vec<Opt>,
    permissions: Vec<Opt>,
}

impl Render for AgentPicker {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put(format!("{}-search", self.id), &self.search);
        crate::overlays::task_natives::put(format!("{}-custom", self.id), &self.custom);
        let me = cx.entity().downgrade();
        crate::jsui::surface("agent_picker", SharedString::from(format!("{}-surface", self.id))).props(self.props(cx)).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("agent picker: {e}")),
        })
    }
}
