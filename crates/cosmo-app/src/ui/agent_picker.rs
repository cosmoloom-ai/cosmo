//! Agent picker, after the launch picker: one popup to choose the agent
//! (with its logo), the model (list, search or a typed custom model), the
//! effort and the permission. "Default" entries follow Settings → Default agent.
//! Every agent of the catalogue is listed; installed ones first, the others
//! dimmed with their install command as a tooltip.

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::crew::Seat;
use cosmo_core::providers::{AgentKind, Effort, Permission, detect};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;

/// An agent's logo (see [`crate::ui::agent_glyph`]).
pub fn agent_logo(kind: AgentKind, size: f32, cx: &App) -> AnyElement {
    agent_glyph(kind, size, cx)
}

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

pub fn permission_icon(p: Permission) -> IconName {
    match p {
        Permission::Inherit => IconName::CornerDownRight,
        Permission::Cli => IconName::Terminal,
        Permission::Plan => IconName::ClipboardList,
        Permission::Auto => IconName::Zap,
        Permission::Full => IconName::ShieldAlert,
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
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("picker.search")));
        let custom = cx.new(|cx| InputState::new(window, cx).placeholder(t("picker.custom_model")));
        let subs = vec![
            cx.observe(&search, |_, _, cx| cx.notify()),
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
        Self {
            state,
            id: id.into(),
            value,
            permissions,
            inherit_label: t("picker.default"),
            open: false,
            search,
            custom,
            _subs: subs,
        }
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
        parts.join(" · ")
    }

    fn option(&self, id: impl Into<ElementId>, label: impl Into<SharedString>, selected: bool, lead: Option<AnyElement>, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        clickable(id, selected, cx)
            .px(px(8.))
            .py(px(6.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(8.))
            .text_size(px(12.5))
            .text_color(if selected { p.fg } else { p.muted })
            .when(selected, |d| d.font_weight(FontWeight::MEDIUM))
            .children(lead)
            .child(div().flex_1().min_w_0().truncate().child(label.into()))
            .when(selected, |d| d.child(icon(IconName::Check).size(px(13.)).text_color(p.accent)))
    }

    fn column(title: String, body: Vec<AnyElement>, width: f32, cx: &App) -> Div {
        let p = pal(cx);
        let scroll_key = SharedString::from(format!("col-scroll-{title}"));
        col()
            .w(px(width))
            .flex_none()
            .h_full()
            .border_r_1()
            .border_color(p.border)
            .child(div().px(px(12.)).pt(px(10.)).pb(px(6.)).child(section_label(title, cx)))
            .child(
                div()
                    .id(SharedString::from(format!("col-{width}-{}", body.len())))
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scrollbar()
                    // One call site makes every column: each keeps its own place.
                    .id(scroll_key)
                    .px(px(6.))
                    .pb(px(6.))
                    .children(body),
            )
    }

    fn popup(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let q = self.search.read(cx).value().to_lowercase();
        let cfg = self.state.read(cx).config.clone();
        let current = self.value.agent;

        // Installed agents first, then the rest in catalogue order.
        // Agents turned off in the catalogue are not offered (the current one stays).
        let mut kinds: Vec<AgentKind> = AgentKind::all()
            .filter(|k| *k == current || (!cfg.provider(*k).disabled && !detect::hidden(*k)))
            .filter(|k| {
                let s = k.spec();
                q.is_empty() || [s.name, s.vendor, s.id].iter().any(|v| v.to_lowercase().contains(&q))
            })
            .collect();
        kinds.sort_by_key(|k| detect::installed(*k) != Some(true));
        let agents: Vec<AnyElement> = kinds
            .into_iter()
            .map(|k| {
                let installed = detect::installed(k) == Some(true);
                let lead = row().gap(px(8.)).child(agent_logo(k, 16., cx)).into_any_element();
                let tip = install_tip(k);
                self.option(SharedString::from(format!("{}-ag-{k:?}", self.id)), k.label(), k == current, Some(lead), cx)
                    .when(!installed, |d| d.opacity(0.6).tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx)))
                    .child(dot(if installed { p.ok } else { p.faint }, 6.))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if this.value.agent != k {
                            this.value.agent = k;
                            this.value.model = this.state.read(cx).config.provider(k).default_model;
                            this.state.update(cx, |s, cx| s.refresh_models(Some(k), false, cx));
                        }
                        this.changed(cx);
                    }))
                    .into_any_element()
            })
            .collect();

        let provider = cfg.provider(current);
        let mut models: Vec<AnyElement> = Vec::new();
        let default_label = t("picker.cli_default");
        let is_default = self.value.model.is_empty() || self.value.model == "default";
        models.push(
            self.option(SharedString::from(format!("{}-m-default", self.id)), default_label, is_default, None, cx)
                .on_click(cx.listener(|this, _, _, cx| {
                    this.value.model = "default".into();
                    this.changed(cx);
                }))
                .into_any_element(),
        );
        // Agents without a model flag use the model set in their own config.
        let takes_model = current.spec().model_flag.is_some();
        let mut listed = if takes_model { provider.model_choices() } else { vec![] };
        if takes_model && !is_default && !listed.iter().any(|m| m.id == self.value.model) {
            listed.push(cosmo_core::providers::models::ModelEntry::new(self.value.model.clone(), provider.model_label(&self.value.model)));
        }
        for m in listed.into_iter().filter(|m| q.is_empty() || m.label.to_lowercase().contains(&q) || m.id.to_lowercase().contains(&q)) {
            let sel = self.value.model == m.id;
            let id = m.id.clone();
            models.push(
                self.option(SharedString::from(format!("{}-m-{}", self.id, m.id)), m.label, sel, None, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.value.model = id.clone();
                        this.changed(cx);
                    }))
                    .into_any_element(),
            );
        }
        if takes_model {
            models.push(div().pt(px(6.)).child(Input::new(&self.custom).prefix(icon(IconName::Pencil).size(px(12.)).text_color(p.faint))).into_any_element());
        } else {
            models.push(div().px(px(8.)).pt(px(6.)).text_size(px(11.5)).text_color(p.faint).child(t("picker.no_model_flag")).into_any_element());
        }

        let takes_effort = current.spec().effort.is_some();
        let efforts: Vec<AnyElement> = Effort::ALL
            .iter()
            .filter(|e| takes_effort || **e == Effort::Default)
            .map(|&e| {
                let label = if e == Effort::Default { t("picker.cli_default") } else { t(e.key()) };
                self.option(SharedString::from(format!("{}-e-{e:?}", self.id)), label, self.value.effort == e, Some(icon(IconName::Gauge).size(px(13.)).text_color(p.faint).into_any_element()), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.value.effort = e;
                        this.changed(cx);
                    }))
                    .into_any_element()
            })
            .collect();

        let mut columns = row()
            .h(px(300.))
            .items_start()
            .child(Self::column(t("picker.agent"), agents, 190., cx))
            .child(Self::column(t("picker.model"), models, 230., cx))
            .child(Self::column(t("picker.effort"), efforts, 140., cx));
        // Account switcher: the account new sessions of this agent use.
        if let Some(provider) = cosmo_core::accounts::Provider::of(current) {
            let all = cosmo_core::accounts::get();
            if all.of(provider).next().is_some() {
                let active = all.active(provider).map(|a| a.id.clone());
                let lanes: Vec<(Option<String>, String)> = std::iter::once((None, t("accounts.system_default"))).chain(all.of(provider).map(|a| (Some(a.id.clone()), a.label.clone()))).collect();
                let accts: Vec<AnyElement> = lanes
                    .into_iter()
                    .map(|(id, label)| {
                        let sel = active == id;
                        let lead = icon(if id.is_some() { IconName::UserRound } else { IconName::CircleUser }).size(px(13.)).text_color(p.faint).into_any_element();
                        self.option(SharedString::from(format!("{}-acct-{}", self.id, id.as_deref().unwrap_or("system"))), label, sel, Some(lead), cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let id = id.clone();
                                if let Err(e) = cosmo_core::accounts::update(|a| a.set_active(provider, id.as_deref())) {
                                    this.state.update(cx, |s, _| s.toast(format!("{e:#}"), true));
                                }
                                cx.notify();
                            }))
                            .into_any_element()
                    })
                    .collect();
                columns = columns.child(Self::column(t("picker.account"), accts, 170., cx));
            }
        }
        if !self.permissions.is_empty() {
            let perms: Vec<AnyElement> = self
                .permissions
                .iter()
                .map(|&perm| {
                    let label = if perm == Permission::Inherit { self.inherit_label.clone() } else { t(perm.key()) };
                    let supported = supports_permission(current, perm);
                    let tip = match (perm, supported) {
                        (Permission::Inherit, _) => String::new(),
                        (_, false) => t("perm.unsupported"),
                        _ => t(&format!("{}.desc", perm.key())),
                    };
                    self.option(SharedString::from(format!("{}-p-{perm:?}", self.id)), label, self.value.permission == perm, Some(icon(permission_icon(perm)).size(px(13.)).text_color(p.faint).into_any_element()), cx)
                        .when(!supported, |d| d.opacity(0.55))
                        .when(!tip.is_empty(), |d| d.tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx)))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.value.permission = perm;
                            this.changed(cx);
                        }))
                        .into_any_element()
                })
                .collect();
            columns = columns.child(Self::column(t("picker.permission"), perms, 160., cx));
        }

        crate::ui::webview::note_cover();
        deferred(
            anchored().snap_to_window_with_margin(px(8.)).child(
                col()
                    .id(SharedString::from(format!("{}-popup", self.id)))
                    .mt(px(4.))
                    .bg(p.panel)
                    .border_1()
                    .border_color(p.border)
                    .rounded(px(10.))
                    .shadow_lg()
                    .overflow_hidden()
                    // The wheel scrolls its lists, not the page under it.
                    .occlude()
                    .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                        this.open = false;
                        cx.notify();
                    }))
                    .child(div().p(px(8.)).border_b_1().border_color(p.border).child(Input::new(&self.search).prefix(icon(IconName::Search).size(px(13.)).text_color(p.faint))))
                    .child(columns)
                    // Drops in from just under its trigger, like the menus.
                    .with_animation(SharedString::from(format!("{}-popup-in", self.id)), crate::ui::motion::animation(crate::ui::motion::QUICK), |d, v| d.opacity(v).mt(px(4. - 4. * (1. - v)))),
            ),
        )
        .with_priority(3)
        .into_any_element()
    }
}

impl Render for AgentPicker {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let open = self.open;
        let summary = self.summary(cx);
        let trigger = div()
            .id(SharedString::from(format!("{}-trigger", self.id)))
            .h(px(32.))
            .px(px(10.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(8.))
            .rounded(px(8.))
            .bg(p.panel)
            .border_1()
            .border_color(if open { p.accent } else { p.border })
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .child(agent_logo(self.value.agent, 16., cx))
            .child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).text_color(p.fg).flex_none().child(self.value.agent.label()))
            .child(div().text_size(px(12.)).text_color(p.muted).truncate().child(summary))
            .child(icon(IconName::ChevronDown).size(px(13.)).text_color(p.faint))
            .on_click(cx.listener(|this, _, window, cx| {
                this.open = !this.open;
                if this.open {
                    let h = this.search.read(cx).focus_handle(cx);
                    window.focus(&h, cx);
                    let agent = this.value.agent;
                    this.state.update(cx, |s, cx| s.refresh_models(Some(agent), false, cx));
                }
                cx.notify();
            }));
        let _ = window;
        // The popup floats absolutely: a zero-height line puts it under the trigger.
        col().child(trigger).when(open, |d| d.child(div().w_full().h_0().child(self.popup(cx))))
    }
}
