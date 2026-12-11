//! The status bar under the sheet (``): the selected
//! session's context use and usage-limit reset (from the chat), the
//! workspace's listening ports (Ports panel, opened from here), the
//! keep-awake toggle (coffee segment) and a slot for an update pill.
//! Settings › Appearance › Status bar hides it.

use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::awake::KeepAwake;
use cosmo_core::ports::WorkspacePort;
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::path::PathBuf;
use std::time::{Duration, Instant};

/// How often the ports are looked at while the bar shows.
const PORTS_EVERY: Duration = Duration::from_secs(15);

pub enum StatusEvent {
    OpenPorts,
}

impl EventEmitter<StatusEvent> for StatusBar {}

pub struct StatusBar {
    state: Entity<AppState>,
    /// The workspace's ports, last scan.
    pub ports: Vec<WorkspacePort>,
    scanning: bool,
    scanned: Option<(Instant, Option<PathBuf>)>,
    /// Update / resume pill (set by an updater; none yet).
    pub pill: Option<SharedString>,
    _sub: Subscription,
}

/// The folders whose processes count as the workspace's: its root and its
/// worktrees. Blocking (git).
pub fn workspace_folders(root: &std::path::Path) -> Vec<PathBuf> {
    let mut folders = vec![root.to_path_buf()];
    folders.extend(cosmo_core::worktrees::list(root).into_iter().filter(|w| !w.is_main).map(|w| w.path));
    folders
}

impl StatusBar {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        // Resource segment (CPU and memory of Cosmo and its sessions).
        if !cfg!(test) {
            crate::overlays::resources::start_status_sampling(state.clone(), cx.entity().downgrade(), cx);
        }
        Self { state, ports: vec![], scanning: false, scanned: None, pill: None, _sub: sub }
    }

    /// Scan the ports again when due (or `now`).
    pub fn refresh_ports(&mut self, now: bool, cx: &mut Context<Self>) {
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let due = match &self.scanned {
            None => true,
            Some((at, r)) => now || *r != root || at.elapsed() > PORTS_EVERY,
        };
        if self.scanning || !due || cfg!(test) {
            return;
        }
        let Some(root) = root else {
            self.ports.clear();
            return;
        };
        self.scanning = true;
        let r2 = root.clone();
        let job = crate::ui::blocking(cx, move || cosmo_core::ports::attribute(cosmo_core::ports::listeners(), &workspace_folders(&r2)));
        cx.spawn(async move |this, cx| {
            let ports = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.scanning = false;
                this.scanned = Some((Instant::now(), Some(root)));
                this.ports = ports;
                cx.notify();
            });
        })
        .detach();
    }

    fn segment(id: &'static str, icon: IconName, text: String, on: bool, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        div()
            .id(id)
            .h(px(22.))
            .px(px(8.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(5.))
            .rounded(px(5.))
            .cursor_pointer()
            .text_size(px(11.))
            .text_color(if on { p.accent_text } else { p.fg3 })
            .hover(|s| s.bg(p.hover))
            .child(ico(icon, 12., if on { p.accent_text } else { p.fg3 }))
            .child(text)
    }
}

impl Render for StatusBar {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.refresh_ports(false, cx);
        let p = pal(cx);
        let (awake_pref, usage, limit) = {
            let s = self.state.read(cx);
            let run = s.current_run().map(|r| r.id.clone());
            let limit = s.current_run().and_then(|r| r.limit_reset);
            (s.prefs.keep_awake, run, limit)
        };
        let usage = usage.and_then(|id| self.state.update(cx, |s, _| s.chat(&id).and_then(|c| c.usage.clone())));
        let held = cosmo_core::awake::held();
        let awake_text = match awake_pref {
            KeepAwake::On => t("status.awake_on"),
            KeepAwake::Agent if held => t("status.awake_agent_now"),
            KeepAwake::Agent => t("status.awake_agent"),
            KeepAwake::Off => t("status.awake_off"),
        };
        let awake = Self::segment("sb-awake", IconName::Coffee, awake_text, held, cx).on_click(cx.listener(|this, _, _, cx| {
            this.state.update(cx, |s, cx| {
                s.prefs.keep_awake = if s.prefs.keep_awake == KeepAwake::Off { KeepAwake::On } else { KeepAwake::Off };
                s.save_prefs();
                cx.notify();
            });
        }));
        let n = self.ports.len();
        let ports_text = if n == 0 { t("status.no_ports") } else { tf("status.ports", &[("n", &n.to_string())]) };
        let ports = Self::segment("sb-ports", IconName::Plug, ports_text, n > 0, cx).on_click(cx.listener(|_, _, _, cx| cx.emit(StatusEvent::OpenPorts)));
        // Resource Manager segment: a click opens it.
        let resources = crate::overlays::resources::last_reading().map(|(cpu, mem)| {
            Self::segment("sb-resources", IconName::Cpu, format!("{cpu:.0}% \u{b7} {}", cosmo_core::resources::human_memory(mem)), false, cx)
                .on_click(|_, window, cx| window.dispatch_action(Box::new(crate::overlays::resources::ShowResources), cx))
        });
        row()
            .id("status-bar")
            .h(px(26.))
            .flex_none()
            .px(px(6.))
            .gap(px(2.))
            .text_color(p.fg3)
            .when_some(usage, |d, u| {
                let pct = (u.fraction() * 100.0).round() as u32;
                d.child(Self::segment("sb-usage", IconName::Gauge, tf("status.context", &[("pct", &pct.to_string())]), false, cx))
            })
            .when_some(limit, |d, at| d.child(Self::segment("sb-limit", IconName::Clock, tf("status.limit_resets", &[("time", &cosmo_core::session::limits::clock(at))]), false, cx)))
            .child(div().flex_1())
            .when_some(self.pill.clone(), |d, pill| d.child(div().px(px(8.)).h(px(20.)).rounded_full().bg(p.accent_soft).text_color(p.accent_text).text_size(px(11.)).flex().items_center().child(pill)))
            // Update pill: "Restart to update" once one is ready (`updater`).
            .when_some(crate::updater::get(cx).and_then(|u| u.read(cx).pill()), |d, (text, action)| {
                d.child(
                    div()
                        .id("sb-update")
                        .px(px(8.))
                        .h(px(20.))
                        .rounded_full()
                        .bg(p.accent_soft)
                        .text_color(p.accent_text)
                        .text_size(px(11.))
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .cursor_pointer()
                        .child(ico(IconName::Download, 11., p.accent_text))
                        .child(text)
                        .on_click(move |_, window, cx| crate::updater::pill_click(action, window, cx)),
                )
            })
            .children(resources)
            .child(ports)
            .child(awake)
    }
}

pub enum PortsEvent {
    Close,
}

impl EventEmitter<PortsEvent> for PortsPanel {}

/// Ports panel: the workspace's listening ports with Open (in the
/// browser) and Stop (the process).
pub struct PortsPanel {
    bar: Entity<StatusBar>,
    state: Entity<AppState>,
    focus: FocusHandle,
    _sub: Subscription,
}

impl PortsPanel {
    pub fn new(bar: Entity<StatusBar>, state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&bar, |_, _, cx| cx.notify());
        bar.update(cx, |b, cx| b.refresh_ports(true, cx));
        Self { bar, state, focus: cx.focus_handle(), _sub: sub }
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for PortsPanel {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let ports = self.bar.read(cx).ports.clone();
        let rows: Vec<AnyElement> = ports
            .iter()
            .enumerate()
            .map(|(i, wp)| {
                let l = &wp.listener;
                let url = l.url();
                let pid = l.pid;
                let owner = match &root {
                    Some(r) if cosmo_core::git::same_path(r, &wp.owner) => t("ports.main"),
                    _ => wp.owner.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                };
                let state = self.state.clone();
                let bar = self.bar.clone();
                row()
                    .h(px(40.))
                    .px(px(14.))
                    .gap(px(10.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(div().w(px(54.)).font_family(crate::fonts::MONO).text_size(px(13.)).text_color(p.fg).child(l.port.to_string()))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(px(12.)).text_color(p.fg).truncate().child(if l.process.is_empty() { t("ports.unknown_process") } else { l.process.clone() }))
                            .child(div().text_size(px(11.)).text_color(p.fg3).truncate().child(format!("{owner} \u{b7} {} \u{b7} pid {}", wp.matched, pid.map(|p| p.to_string()).unwrap_or_else(|| "-".into())))),
                    )
                    .child(icon_button_sized(("port-open", i), IconName::ExternalLink, t("ports.open"), 26., 13., cx).on_click(move |_, _, cx| cx.open_url(&url)))
                    .when_some(pid, |d, pid| {
                        d.child(icon_button_sized(("port-stop", i), IconName::SquareStop, t("ports.stop"), 26., 13., cx).on_click(move |_, _, cx| {
                            let res = cosmo_core::ports::stop(pid);
                            state.update(cx, |s, cx| {
                                match res {
                                    Ok(()) => s.toast(tf("ports.stopped", &[("pid", &pid.to_string())]), false),
                                    Err(e) => s.toast(format!("{e:#}"), true),
                                }
                                cx.notify();
                            });
                            bar.update(cx, |b, cx| b.refresh_ports(true, cx));
                        }))
                    })
                    .into_any_element()
            })
            .collect();
        let empty = rows.is_empty();
        let bar = self.bar.clone();
        modal(cx)
            .id("ports")
            .w(px(560.))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.emit(PortsEvent::Close);
                }
            }))
            .child(modal_header(
                t("ports.title"),
                Some(ico(IconName::Plug, 16., p.accent_text).into_any_element()),
                Some(icon_button_sized("ports-refresh", IconName::RefreshCw, t("ports.refresh"), 28., 14., cx).on_click(move |_, _, cx| bar.update(cx, |b, cx| b.refresh_ports(true, cx))).into_any_element()),
                icon_button_sized("ports-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(PortsEvent::Close))),
                cx,
            ))
            .child(
                div()
                    .id("ports-list")
                    .max_h(px(420.))
                    .overflow_y_scroll()
                    .when(empty, |d| d.child(div().p(px(20.)).text_size(px(13.)).text_color(p.fg3).child(t("ports.none"))))
                    .children(rows),
            )
    }
}
