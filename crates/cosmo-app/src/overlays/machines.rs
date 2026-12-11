//! Settings → Machines (Settings › Machines, saved SSH
//! machines, Settings → SSH and WSL hosts): the saved machines with
//! their status, a folder to open as a workspace there, a terminal on the
//! machine and its port forwards (Ports: detected ports, one-click
//! forward, saved forwards); adding one by target, from `~/.ssh/config`
//! (read only) or, on Windows, a WSL distro.
//!
//! Terminals and agents of a machine's workspace run there through the
//! system `ssh` (or `wsl.exe`) in local terminals; see
//! [`cosmo_core::remote`]. Checks never prompt; prompts (passphrase, host
//! key, MFA) are answered in a terminal. Cosmo stores no password.

use crate::pages::report;
use crate::state::{AppState, UiRequest};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::remote::ssh::{self, RemotePort, Status, forwards};
use cosmo_core::remote::ssh_config::{self, HostEntry};
use cosmo_core::remote::wsl::{self, Distro};
use cosmo_core::remote::{self, Forward, Machine, MachineStore};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::InputState;
use gpui_kit::*;
use std::collections::HashMap;
use std::path::PathBuf;

/// A machine's ports panel.
#[derive(Default)]
struct Ports {
    loading: bool,
    detected: Option<Result<Vec<RemotePort>, String>>,
}

pub struct MachinesSettings {
    state: Entity<AppState>,
    store: MachineStore,
    machines: Vec<Machine>,
    hosts: Vec<HostEntry>,
    blocks: Vec<ssh_config::Block>,
    /// `None` until listed (Windows only).
    distros: Option<Vec<Distro>>,
    status: HashMap<String, Option<Status>>,
    target: Entity<InputState>,
    label: Entity<InputState>,
    folders: HashMap<String, Entity<InputState>>,
    manual_port: HashMap<String, Entity<InputState>>,
    ports: HashMap<String, Ports>,
    /// Settings search words.
    pub query: String,
}

/// A WSL distro that is not running (shown as Stopped, not an error).
fn stopped(s: &Status) -> bool {
    matches!(s, Status::Error(d) if *d == t("machines.stopped"))
}

/// The status tag of a machine.
fn status_tag(s: Option<&Option<Status>>, enabled: bool, cx: &App) -> Option<Div> {
    if !enabled {
        return Some(tag(t("machines.disabled"), Tone::Neutral, cx));
    }
    Some(match s? {
        Some(st) if stopped(st) => tag(t("machines.stopped"), Tone::Neutral, cx),
        None => tag(t("machines.checking"), Tone::Info, cx),
        Some(Status::Online) => tag(t("machines.online"), Tone::Ok, cx),
        Some(Status::Auth(_)) => tag(t("machines.auth"), Tone::Err, cx),
        Some(Status::HostKey(_)) => tag(t("machines.host_key"), Tone::Err, cx),
        Some(Status::Error(_)) => tag(t("machines.error"), Tone::Err, cx),
    })
}

/// The detail line under a failed status: what ssh said and what to do.
fn status_detail(s: &Status, m: &Machine) -> Option<String> {
    match s {
        Status::Online => None,
        s if stopped(s) => None,
        Status::Auth(d) => Some(tf("machines.auth_hint", &[("detail", d), ("target", &m.target)])),
        Status::HostKey(d) => Some(tf("machines.host_key_hint", &[("detail", d), ("target", &m.target)])),
        Status::Error(d) => Some(d.clone()),
    }
}

/// The command typed into a local terminal to reach the machine (prompts
/// are answered there).
fn terminal_command(m: &Machine) -> String {
    if m.is_wsl() {
        return format!("wsl.exe -d \"{}\"", m.distro.replace('"', ""));
    }
    match m.port {
        Some(p) => format!("ssh -p {p} {}", m.target),
        None => format!("ssh {}", m.target),
    }
}

impl MachinesSettings {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let target = cx.new(|cx| InputState::new(window, cx).placeholder(t("machines.target_placeholder")));
        let label = cx.new(|cx| InputState::new(window, cx).placeholder(t("machines.label_placeholder")));
        let mut this = Self {
            state,
            store: MachineStore::user(),
            machines: vec![],
            hosts: vec![],
            blocks: vec![],
            distros: None,
            status: HashMap::new(),
            target,
            label,
            folders: HashMap::new(),
            manual_port: HashMap::new(),
            ports: HashMap::new(),
            query: String::new(),
        };
        this.reload(cx);
        this.load_sources(cx);
        // Saved machines are checked (never prompting) when they are shown.
        let ids: Vec<String> = this.machines.iter().filter(|m| m.enabled).map(|m| m.id.clone()).collect();
        for id in ids {
            this.check(id, cx);
        }
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.machines = self.store.list();
        cx.notify();
    }

    /// `~/.ssh/config` hosts and WSL distros, off the UI thread.
    fn load_sources(&mut self, cx: &mut Context<Self>) {
        let job = blocking(cx, || {
            let blocks = ssh_config::user_config().map(|p| ssh_config::parse_file(&p)).unwrap_or_default();
            let hosts = ssh_config::hosts(&blocks);
            let distros = cfg!(windows).then(wsl::distros);
            (blocks, hosts, distros)
        });
        cx.spawn(async move |this, cx| {
            if let Some((blocks, hosts, distros)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.blocks = blocks;
                    this.hosts = hosts;
                    this.distros = distros;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// `machine status`: a check that never prompts.
    fn check(&mut self, id: String, cx: &mut Context<Self>) {
        let Some(m) = self.machines.iter().find(|m| m.id == id).cloned() else { return };
        self.status.insert(id.clone(), None);
        let job = blocking(cx, move || {
            if m.is_wsl() {
                return match wsl::distros().into_iter().find(|d| d.name.eq_ignore_ascii_case(&m.distro)) {
                    Some(d) if d.running => Status::Online,
                    Some(_) => Status::Error(t("machines.stopped")),
                    None => Status::Error(t("machines.no_distro")),
                };
            }
            ssh::probe(&m)
        });
        cx.spawn(async move |this, cx| {
            if let Some(s) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.status.insert(id, Some(s));
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    fn add(&mut self, target: String, label: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let res = self.store.add_ssh(&target, label.as_deref(), &self.blocks);
        let msg = res.as_ref().ok().map(|m| tf("machines.added", &[("name", &m.label)]));
        if let Some(m) = report(&self.state, res, msg, cx) {
            self.target.update(cx, |s, cx| s.set_value("", window, cx));
            self.label.update(cx, |s, cx| s.set_value("", window, cx));
            self.reload(cx);
            self.check(m.id, cx);
        }
    }

    fn add_wsl(&mut self, distro: String, cx: &mut Context<Self>) {
        let res = self.store.add_wsl(&distro, None);
        let msg = res.as_ref().ok().map(|m| tf("machines.added", &[("name", &m.label)]));
        if report(&self.state, res, msg, cx).is_some() {
            self.reload(cx);
        }
    }

    /// Open a terminal in the workspace on screen that reaches the machine:
    /// a local shell (in the home folder, so never one already on a
    /// machine) with `ssh …` / `wsl.exe -d …` typed in.
    fn open_terminal(&mut self, m: &Machine, cx: &mut Context<Self>) {
        let cmd = terminal_command(m);
        let label = m.label.clone();
        self.state.update(cx, |s, cx| {
            let Some(root) = s.ws.as_ref().map(|w| w.root.clone()) else {
                s.toast(t("machines.need_workspace"), true);
                cx.notify();
                return;
            };
            let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).filter(|h| h.is_dir()).unwrap_or_else(std::env::temp_dir);
            if let Some(id) = s.open_shell_in(&root, &home, Some(cmd)) {
                s.selected_shell = Some(id);
                s.place = crate::state::Place::Terminal;
                s.toast(tf("machines.terminal_opened", &[("name", &label)]), false);
            }
            cx.notify();
        });
    }

    /// Open a folder of the machine as a workspace: the WSL share, or the
    /// SSH machine's stand-in folder.
    fn open_folder(&mut self, m: Machine, cx: &mut Context<Self>) {
        let Some(input) = self.folders.get(&m.id) else { return };
        let path = input.read(cx).value().trim().to_string();
        let job = blocking(cx, move || -> anyhow::Result<PathBuf> {
            if m.is_wsl() {
                let linux = if path.is_empty() || path.starts_with('~') {
                    let home = wsl::home(&m.distro).ok_or_else(|| anyhow::anyhow!(t("machines.no_home")))?;
                    format!("{home}{}", path.trim_start_matches('~'))
                } else {
                    path
                };
                if !linux.starts_with('/') {
                    anyhow::bail!(tf("machines.absolute", &[("path", &linux)]));
                }
                let dir = wsl::unc(&m.distro, &linux);
                if !dir.is_dir() {
                    anyhow::bail!(tf("machines.missing", &[("path", &linux), ("name", &m.label)]));
                }
                Ok(dir)
            } else {
                remote::stand_in(&remote::stand_in_base(), &m, if path.is_empty() { "~" } else { &path })
            }
        });
        let state = self.state.clone();
        cx.spawn(async move |_, cx| {
            if let Some(res) = job.await {
                cx.update(|cx| {
                    if let Some(dir) = report(&state, res, None, cx) {
                        state.update(cx, |s, cx| {
                            s.request(UiRequest::OpenPath(dir));
                            cx.notify();
                        });
                    }
                });
            }
        })
        .detach();
    }

    fn detect_ports(&mut self, m: Machine, cx: &mut Context<Self>) {
        let id = m.id.clone();
        self.ports.entry(id.clone()).or_default().loading = true;
        let job = blocking(cx, move || ssh::listeners(&m).map_err(|e| format!("{e:#}")));
        cx.spawn(async move |this, cx| {
            if let Some(res) = job.await {
                let _ = this.update(cx, |this, cx| {
                    let p = this.ports.entry(id).or_default();
                    p.loading = false;
                    p.detected = Some(res);
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    /// Draw again in a few seconds: a forward that fails says so by then.
    fn refresh_soon(&mut self, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_secs(3)).await;
            let _ = this.update(cx, |_, cx| cx.notify());
        })
        .detach();
    }

    /// Save a forward and start it (one-click Forward).
    fn forward(&mut self, m: &Machine, remote_port: u16, cx: &mut Context<Self>) {
        let local = ssh::local_port_for(remote_port);
        let res = self.store.add_forward(&m.id, Forward { remote_port, local_port: local, label: None });
        let msg = res.as_ref().ok().map(|_| tf("machines.forwarded", &[("local", &local.to_string()), ("remote", &remote_port.to_string()), ("name", &m.label)]));
        if let Some(saved) = report(&self.state, res, msg, cx) {
            let res = forwards::start(&saved, local, remote_port);
            report(&self.state, res, None, cx);
            self.reload(cx);
            self.refresh_soon(cx);
        }
    }

    fn field(&mut self, map: Map, id: &str, placeholder: String, window: &mut Window, cx: &mut Context<Self>) -> Entity<InputState> {
        let m = match map {
            Map::Folder => &mut self.folders,
            Map::Port => &mut self.manual_port,
        };
        m.entry(id.to_string()).or_insert_with(|| cx.new(|cx| InputState::new(window, cx).placeholder(placeholder))).clone()
    }

    fn ports_panel(&mut self, m: &Machine, ix: usize, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let running = forwards::running_for(&m.id);
        let mut rows: Vec<AnyElement> = vec![];
        // Saved forwards.
        for (j, f) in m.forwards.iter().enumerate() {
            let state = forwards::state(f.local_port);
            let (tone, text) = match &state {
                forwards::State::Running => (Tone::Ok, t("machines.fwd_running")),
                forwards::State::Failed(why) => (Tone::Err, why.clone()),
                forwards::State::Stopped => (Tone::Neutral, t("machines.fwd_stopped")),
            };
            let (mm, local, remote_port) = (m.clone(), f.local_port, f.remote_port);
            let on = state == forwards::State::Running;
            rows.push(
                row()
                    .gap(px(8.))
                    .py(px(4.))
                    .child(ico(IconName::ArrowRightLeft, 13., p.fg3))
                    .child(div().flex_none().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(format!("localhost:{local} → {}:{remote_port}", m.label)))
                    .child(tag(text, tone, cx).flex_shrink_1().min_w_0().overflow_hidden())
                    .child(div().flex_1())
                    .when(on, |r| r.child(icon_button(("fwd-open", ix * 100 + j), IconName::Globe, t("machines.fwd_open"), cx).on_click(move |_, _, cx| cx.open_url(&format!("http://localhost:{local}")))))
                    .child(btn(("fwd-toggle", ix * 100 + j), if on { t("machines.fwd_stop") } else { t("machines.fwd_start") }, Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        if on {
                            forwards::stop(local);
                        } else {
                            let res = forwards::start(&mm, local, remote_port);
                            report(&this.state, res, None, cx);
                            this.refresh_soon(cx);
                        }
                        cx.notify();
                    })))
                    .child(icon_button(("fwd-rm", ix * 100 + j), IconName::Trash, t("common.remove"), cx).on_click(cx.listener({
                        let id = m.id.clone();
                        move |this, _, _, cx| {
                            forwards::stop(local);
                            let res = this.store.remove_forward(&id, local);
                            report(&this.state, res, None, cx);
                            this.reload(cx);
                        }
                    })))
                    .into_any_element(),
            );
        }
        // Detected ports.
        let panel = self.ports.get(&m.id);
        let loading = panel.is_some_and(|p| p.loading);
        let detected = panel.and_then(|p| p.detected.clone());
        let mut found: Vec<AnyElement> = vec![];
        match detected {
            Some(Ok(list)) if list.is_empty() => found.push(muted(t("machines.no_ports"), cx).into_any_element()),
            Some(Ok(list)) => {
                for (j, port) in list.iter().enumerate() {
                    let forwarded = running.iter().any(|(_, r)| *r == port.port) || m.forwards.iter().any(|f| f.remote_port == port.port);
                    let (mm, rp) = (m.clone(), port.port);
                    found.push(
                        row()
                            .gap(px(8.))
                            .py(px(3.))
                            .child(div().w(px(64.)).flex_none().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(port.port.to_string()))
                            .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(p.fg3).child(port.address.clone()))
                            .child(if forwarded {
                                tag(t("machines.fwd_saved"), Tone::Ok, cx).into_any_element()
                            } else {
                                btn(("port-fwd", ix * 1000 + j), t("machines.forward"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.forward(&mm, rp, cx))).into_any_element()
                            })
                            .into_any_element(),
                    );
                }
            }
            Some(Err(e)) => found.push(div().text_size(px(12.)).text_color(p.st_err).whitespace_normal().child(e).into_any_element()),
            None => {}
        }
        let port_field = self.field(Map::Port, &m.id, t("machines.remote_port"), window, cx);
        let mm = m.clone();
        let mm2 = m.clone();
        col()
            .gap(px(6.))
            .pl(px(24.))
            .pt(px(4.))
            .child(muted(t("machines.ports_hint"), cx))
            .children(rows)
            .child(
                row()
                    .gap(px(8.))
                    .child(div().w(px(120.)).child(text_field(&port_field, is_focused(&port_field, window, cx), cx)))
                    .child(btn(("port-manual", ix), t("machines.forward"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        let Some(f) = this.manual_port.get(&mm.id) else { return };
                        match f.read(cx).value().trim().parse::<u16>() {
                            Ok(port) if port > 0 => this.forward(&mm, port, cx),
                            _ => {
                                report::<()>(&this.state, Err(anyhow::anyhow!(t("machines.bad_port"))), None, cx);
                            }
                        }
                    })))
                    .child(div().flex_1())
                    .when(loading, |r| r.child(busy(t("machines.detecting"), cx)))
                    .child(btn_icon(("port-detect", ix), IconName::Scan, t("machines.detect"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.detect_ports(mm2.clone(), cx)))),
            )
            .children(found)
            .into_any_element()
    }

    fn machine_row(&mut self, ix: usize, m: &Machine, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let id = m.id.clone();
        let folder = self.field(Map::Folder, &m.id, if m.is_wsl() { t("machines.folder_wsl") } else { t("machines.folder_ssh") }, window, cx);
        let st = self.status.get(&m.id).cloned();
        let st = st.as_ref();
        let detail = st.and_then(|s| s.as_ref()).and_then(|s| status_detail(s, m));
        let ports_open = self.ports.contains_key(&m.id);
        let enabled = m.enabled;
        let (m1, m2, m3) = (m.clone(), m.clone(), m.clone());
        let head = row()
            .gap(px(10.))
            .child(ico(if m.is_wsl() { IconName::Monitor } else { IconName::Server }, 15., if enabled { p.accent } else { p.fg3 }))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(row().gap(px(8.)).child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(m.label.clone())).children(status_tag(st, enabled, cx).map(|badge| {
                        // Clicking `! auth` / `! error` retries.
                        let id = id.clone();
                        div().id(("m-status", ix)).cursor_pointer().child(badge).on_click(cx.listener(move |this, _, _, cx| this.check(id.clone(), cx)))
                    })))
                    .child(div().text_size(px(12.)).text_color(p.fg3).truncate().child(m.describe())),
            )
            .child(switch(("m-on", ix), enabled, cx).on_click(cx.listener({
                let id = id.clone();
                move |this, _, _, cx| {
                    let res = this.store.set_enabled(&id, !enabled);
                    report(&this.state, res, None, cx);
                    this.reload(cx);
                }
            })))
            .child(icon_button(("m-check", ix), IconName::RefreshCw, t("machines.check"), cx).on_click(cx.listener({
                let id = id.clone();
                move |this, _, _, cx| this.check(id.clone(), cx)
            })))
            .child(icon_button(("m-term", ix), IconName::SquareTerminal, t("machines.terminal"), cx).on_click(cx.listener(move |this, _, _, cx| this.open_terminal(&m1, cx))))
            .when(!m.is_wsl(), |r| {
                r.child(icon_button(("m-ports", ix), IconName::ArrowRightLeft, t("machines.ports"), cx).on_click(cx.listener({
                    let id = id.clone();
                    move |this, _, _, cx| {
                        if this.ports.remove(&id).is_none() {
                            this.ports.insert(id.clone(), Ports::default());
                        }
                        cx.notify();
                    }
                })))
            })
            .child(icon_button(("m-rm", ix), IconName::Trash, t("common.remove"), cx).on_click(cx.listener({
                let id = id.clone();
                move |this, _, _, cx| {
                    let res = this.store.remove(&id);
                    let msg = res.as_ref().ok().map(|m| tf("machines.removed", &[("name", &m.label)]));
                    if let Some(m) = report(&this.state, res, msg, cx) {
                        for f in &m.forwards {
                            forwards::stop(f.local_port);
                        }
                    }
                    this.reload(cx);
                }
            })));
        let open = row()
            .gap(px(8.))
            .pl(px(25.))
            .child(div().flex_1().min_w_0().child(text_field(&folder, is_focused(&folder, window, cx), cx)))
            .child(btn_icon(("m-open", ix), IconName::FolderOpen, t("machines.open_folder"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.open_folder(m2.clone(), cx))));
        let mut c = col()
            .gap(px(6.))
            .py(px(8.))
            .child(head)
            .when_some(detail, |c, d| c.child(div().pl(px(25.)).text_size(px(11.5)).line_height(px(16.)).text_color(p.st_err).whitespace_normal().child(d)))
            .when(enabled, |c| c.child(open));
        if ports_open && enabled {
            c = c.child(self.ports_panel(&m3, ix, window, cx));
        }
        c.into_any_element()
    }
}

#[derive(Clone, Copy)]
enum Map {
    Folder,
    Port,
}

impl Render for MachinesSettings {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let machines = self.machines.clone();
        let rows: Vec<AnyElement> = machines.iter().enumerate().map(|(i, m)| self.machine_row(i, m, window, cx)).collect();
        // ~/.ssh/config hosts.
        let saved = |alias: &str, machines: &[Machine], blocks: &[ssh_config::Block]| {
            let probe = Machine { target: alias.to_string(), ..Default::default() };
            let here = probe.endpoint(blocks);
            machines.iter().any(|m| !m.is_wsl() && m.endpoint(blocks) == here)
        };
        let hosts: Vec<AnyElement> = self
            .hosts
            .iter()
            .enumerate()
            .map(|(i, h)| {
                let user = h.user.as_ref().map(|u| format!("{u}@")).unwrap_or_default();
                let port = h.port.map(|p| format!(":{p}")).unwrap_or_default();
                let jump = h.proxy_jump.as_ref().map(|j| format!(" · {}", tf("machines.via", &[("host", j)]))).unwrap_or_default();
                let in_cosmo = saved(&h.alias, &machines, &self.blocks);
                let alias = h.alias.clone();
                row()
                    .gap(px(10.))
                    .py(px(5.))
                    .child(ico(IconName::Server, 13., p.fg3))
                    .child(col().flex_1().min_w_0().child(div().text_size(px(13.)).text_color(p.fg).child(h.alias.clone())).child(div().text_size(px(11.5)).text_color(p.fg3).truncate().child(format!("{user}{}{port}{jump}", h.hostname))))
                    .child(if in_cosmo {
                        tag(t("machines.in_cosmo"), Tone::Ok, cx).into_any_element()
                    } else {
                        btn(("host-add", i), t("machines.add"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, w, cx| this.add(alias.clone(), None, w, cx))).into_any_element()
                    })
                    .into_any_element()
            })
            .collect();
        // WSL distros.
        let distros: Option<Vec<AnyElement>> = self.distros.as_ref().map(|list| {
            list.iter()
                .enumerate()
                .map(|(i, d)| {
                    let in_cosmo = machines.iter().any(|m| m.is_wsl() && m.distro.eq_ignore_ascii_case(&d.name));
                    let name = d.name.clone();
                    let mut info = vec![format!("WSL {}", d.version), if d.running { t("machines.running") } else { t("machines.stopped") }];
                    if d.default {
                        info.push(t("machines.default"));
                    }
                    row()
                        .gap(px(10.))
                        .py(px(5.))
                        .child(ico(IconName::Monitor, 13., p.fg3))
                        .child(col().flex_1().min_w_0().child(div().text_size(px(13.)).text_color(p.fg).child(d.name.clone())).child(div().text_size(px(11.5)).text_color(p.fg3).child(info.join(" · "))))
                        .child(if in_cosmo {
                            tag(t("machines.in_cosmo"), Tone::Ok, cx).into_any_element()
                        } else {
                            btn(("wsl-add", i), t("machines.add"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.add_wsl(name.clone(), cx))).into_any_element()
                        })
                        .into_any_element()
                })
                .collect()
        });
        col()
            .p(px(24.))
            .gap(px(16.))
            .child(div().text_size(px(13.)).line_height(px(19.)).text_color(p.fg2).whitespace_normal().child(t("machines.intro")))
            .child(
                col()
                    .gap(px(6.))
                    .child(row().child(section_label(t("machines.saved"), cx)).child(div().flex_1()).child(icon_button("m-reload", IconName::RefreshCw, t("machines.refresh"), cx).on_click(cx.listener(|this, _, _, cx| {
                        this.reload(cx);
                        this.load_sources(cx);
                        let ids: Vec<String> = this.machines.iter().filter(|m| m.enabled).map(|m| m.id.clone()).collect();
                        for id in ids {
                            this.check(id, cx);
                        }
                    }))))
                    .child(if rows.is_empty() { muted(t("machines.none"), cx).into_any_element() } else { card(cx).px(px(12.)).py(px(4.)).children(rows).into_any_element() }),
            )
            .child(
                col()
                    .gap(px(8.))
                    .child(section_label(t("machines.add_title"), cx))
                    .child(muted(t("machines.add_hint"), cx))
                    .child(
                        row()
                            .gap(px(8.))
                            .child(div().flex_1().min_w_0().child(text_field(&self.target, is_focused(&self.target, window, cx), cx)))
                            .child(div().w(px(160.)).child(text_field(&self.label, is_focused(&self.label, window, cx), cx)))
                            .child(button("m-add", t("machines.add"), Some(IconName::Plus), true, cx).on_click(cx.listener(|this, _, w, cx| {
                                let target = this.target.read(cx).value().trim().to_string();
                                let label = Some(this.label.read(cx).value().trim().to_string()).filter(|l| !l.is_empty());
                                this.add(target, label, w, cx);
                            }))),
                    ),
            )
            .child(
                col()
                    .gap(px(6.))
                    .child(section_label(t("machines.from_config"), cx))
                    .child(if hosts.is_empty() { muted(t("machines.no_hosts"), cx).into_any_element() } else { card(cx).px(px(12.)).py(px(4.)).children(hosts).into_any_element() }),
            )
            .when(cfg!(windows), |c| {
                c.child(
                    col().gap(px(6.)).child(section_label(t("machines.wsl"), cx)).child(muted(t("machines.wsl_hint"), cx)).child(match distros {
                        None => busy(t("machines.listing"), cx).into_any_element(),
                        Some(d) if d.is_empty() => muted(t("machines.no_wsl"), cx).into_any_element(),
                        Some(d) => card(cx).px(px(12.)).py(px(4.)).children(d).into_any_element(),
                    }),
                )
            })
            .into_any_element()
    }
}

/// The machine a workspace is on, as a small badge beside its name in the
/// sidebar (machine groups and `machine` token, Remote
/// badge). `None` on this computer.
pub fn badge(root: &std::path::Path, cx: &App) -> Option<AnyElement> {
    let label = remote::badge_of(root)?;
    let p = pal(cx);
    Some(
        row()
            .flex_none()
            .max_w(px(110.))
            .gap(px(3.))
            .px(px(5.))
            .h(px(16.))
            .rounded(px(4.))
            .bg(p.bg_sunk)
            .child(ico(if label.starts_with("WSL") { IconName::Monitor } else { IconName::Server }, 10., p.fg3))
            .child(div().min_w_0().truncate().text_size(px(10.5)).text_color(p.fg3).child(label))
            .into_any_element(),
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn terminal_commands() {
        use cosmo_core::remote::machines::{Kind, Machine};
        let m = Machine { target: "you@server".into(), port: Some(2222), ..Default::default() };
        assert_eq!(super::terminal_command(&m), "ssh -p 2222 you@server");
        let w = Machine { kind: Kind::Wsl, distro: "Ubuntu".into(), ..Default::default() };
        assert_eq!(super::terminal_command(&w), "wsl.exe -d \"Ubuntu\"");
    }
}
