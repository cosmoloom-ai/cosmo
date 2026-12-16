//! The status bar under the sheet: the selected session's context use and
//! usage-limit reset (from the chat), the workspace's listening ports
//! (Ports panel, opened from here), the keep-awake toggle (coffee segment)
//! and a slot for an update pill. Settings › Appearance › Status bar hides
//! it.
//!
//! Drawn by the UI scripts `ui/surfaces/status_bar.js` (a part of the
//! window's script, which `CosmoApp` gives [`StatusBar::props`]) and
//! `ui/surfaces/ports.js`. Rust keeps the logic: the port scan, the `ports`
//! topic and the `ports.*` actions.

use crate::i18n::{t, tf};
use crate::jsui::bridge;
use crate::state::AppState;
use cosmo_core::awake::KeepAwake;
use cosmo_core::ports::WorkspacePort;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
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

    /// Scan the ports again when due (or `now`). Not while the app is in the
    /// background: the next look after it comes back is due at once.
    pub fn refresh_ports(&mut self, now: bool, cx: &mut Context<Self>) {
        if !now && !crate::app::app_active(cx) {
            return;
        }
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
        if now {
            // The Ports panel shows that a look is under way.
            cx.notify();
        }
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
}

/// What the status bar shows (`ui/surfaces/status_bar.js`, drawn by the
/// window's script as part of it).
#[derive(Serialize)]
pub struct BarProps {
    /// The selected session's context use, in percent.
    usage: Option<u32>,
    /// When its usage limit resets (clock time).
    limit: Option<String>,
    pill: Option<String>,
    /// The updater's pill text.
    update: Option<String>,
    /// "12% · 340 MB": Cosmo and its sessions.
    resources: Option<String>,
    ports: usize,
    awake: Awake,
    /// Shells of the hidden floating terminal (0: none, or it shows).
    floating: usize,
}

#[derive(Serialize)]
struct Awake {
    text: String,
    on: bool,
}

/// A click in the status bar.
#[derive(Clone, Copy)]
pub enum BarClick {
    Awake,
    Ports,
    Resources,
    Update,
    Floating,
}

impl StatusBar {
    /// What the bar shows now (the ports are looked at again when due).
    pub fn props(&mut self, cx: &mut Context<Self>) -> BarProps {
        self.refresh_ports(false, cx);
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
        let update = crate::updater::get(cx).and_then(|u| u.read(cx).pill());
        BarProps {
            usage: usage.map(|u| (u.fraction() * 100.0).round() as u32),
            limit: limit.map(cosmo_core::session::limits::clock),
            pill: self.pill.as_ref().map(|p| p.to_string()),
            update: update.map(|(text, _)| text),
            resources: crate::overlays::resources::last_reading().map(|(cpu, mem)| format!("{cpu:.0}% \u{b7} {}", cosmo_core::resources::human_memory(mem))),
            ports: self.ports.len(),
            awake: Awake { text: awake_text, on: held },
            floating: crate::ui::floating_terminal::hidden_shells(cx),
        }
    }

    /// A segment was clicked.
    pub fn click(&mut self, what: BarClick, window: &mut Window, cx: &mut Context<Self>) {
        match what {
            BarClick::Awake => self.state.update(cx, |s, cx| {
                s.prefs.keep_awake = if s.prefs.keep_awake == KeepAwake::Off { KeepAwake::On } else { KeepAwake::Off };
                s.save_prefs();
                cx.notify();
            }),
            BarClick::Ports => cx.emit(StatusEvent::OpenPorts),
            BarClick::Resources => window.dispatch_action(Box::new(crate::overlays::resources::ShowResources), cx),
            BarClick::Floating => window.dispatch_action(Box::new(crate::ui::floating_terminal::ToggleFloatingTerminal), cx),
            BarClick::Update => {
                if let Some((_, a)) = crate::updater::get(cx).and_then(|u| u.read(cx).pill()) {
                    crate::updater::pill_click(a, window, cx);
                }
            }
        }
    }
}

pub enum PortsEvent {
    Close,
}

impl EventEmitter<PortsEvent> for PortsPanel {}

/// Ports panel (`ui/surfaces/ports.js`): the workspace's listening ports
/// with Open (in the browser) and Stop (the process).
pub struct PortsPanel {
    _bar: Entity<StatusBar>,
}

/// One port, ready to show (the `ports` topic).
#[derive(Serialize, PartialEq)]
struct PortRow {
    port: u16,
    process: String,
    /// "main checkout" or the worktree's folder name.
    owner: String,
    /// The folder the process was matched by.
    matched: String,
    pid: Option<u32>,
    url: String,
}

#[derive(Serialize, PartialEq)]
struct PortsSnapshot {
    rows: Vec<PortRow>,
    /// A look is under way.
    scanning: bool,
}

fn ports_snapshot(bar: &StatusBar, s: &AppState) -> PortsSnapshot {
    let root = s.ws.as_ref().map(|w| w.root.clone());
    let rows = bar
        .ports
        .iter()
        .map(|wp| {
            let l = &wp.listener;
            let owner = match &root {
                Some(r) if cosmo_core::git::same_path(r, &wp.owner) => t("ports.main"),
                _ => wp.owner.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
            };
            PortRow { port: l.port, process: l.process.clone(), owner, matched: wp.matched.to_string(), pid: l.pid, url: l.url() }
        })
        .collect();
    PortsSnapshot { rows, scanning: bar.scanning }
}

#[derive(Deserialize)]
struct OpenUrl {
    url: String,
}

#[derive(Deserialize)]
struct Stop {
    pid: u32,
}

/// Publish the `ports` topic and the `ports.*` actions.
fn register(bar: &Entity<StatusBar>, state: &Entity<AppState>, cx: &mut App) {
    let (b, st) = (bar.clone(), state.clone());
    bridge::topic(cx, "ports", move |cx| ports_snapshot(b.read(cx), st.read(cx)));
    bridge::watch(cx, "ports", bar);
    bridge::action(cx, "ports.open", |o: OpenUrl, _, cx| cx.open_url(&o.url));
    bridge::action(cx, "ports.browse", |o: OpenUrl, _, cx| crate::ui::browser::open(&o.url, cx));
    let (b, st) = (bar.clone(), state.clone());
    bridge::action(cx, "ports.stop", move |o: Stop, _, cx| {
        let res = cosmo_core::ports::stop(o.pid);
        st.update(cx, |s, cx| {
            match res {
                Ok(()) => s.toast(tf("ports.stopped", &[("pid", &o.pid.to_string())]), false),
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
        b.update(cx, |b, cx| b.refresh_ports(true, cx));
    });
    let b = bar.clone();
    bridge::action(cx, "ports.refresh", move |(): (), _, cx| b.update(cx, |b, cx| b.refresh_ports(true, cx)));
}

impl PortsPanel {
    pub fn new(bar: Entity<StatusBar>, state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        register(&bar, &state, cx);
        bar.update(cx, |b, cx| b.refresh_ports(true, cx));
        Self { _bar: bar }
    }
}

impl Render for PortsPanel {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        crate::jsui::surface("ports", "ports").on("close", move |_, _, cx| {
            let _ = me.update(cx, |_, cx| cx.emit(PortsEvent::Close));
        })
    }
}
