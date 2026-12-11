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
//!
//! The Rust half of `ui/settings/machines.js`: state, checks, forwards,
//! a `snapshot` and an `act`.

use super::settings::tone;
use crate::pages::report;
use crate::state::{AppState, UiRequest};
use crate::ui::*;
use cosmo_core::remote::ssh::{self, RemotePort, Status, forwards};
use cosmo_core::remote::ssh_config::{self, HostEntry};
use cosmo_core::remote::wsl::{self, Distro};
use cosmo_core::remote::{self, Forward, Machine, MachineStore};
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};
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
    /// Bumped when the add fields clear (a machine was added).
    add_rev: u64,
    ports: HashMap<String, Ports>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum MachinesOp {
    Reload,
    Check { id: String },
    Toggle { id: String },
    Terminal { id: String },
    Ports { id: String },
    Remove { id: String },
    Open { id: String, path: String },
    Detect { id: String },
    Forward { id: String, port: u16 },
    ManualForward { id: String, port: String },
    FwdToggle { id: String, local: u16, remote: u16, on: bool },
    FwdOpen { local: u16 },
    FwdRemove { id: String, local: u16 },
    Add { target: String, label: String },
    AddHost { alias: String },
    AddWsl { name: String },
}

/// A WSL distro that is not running (shown as Stopped, not an error).
fn stopped(s: &Status) -> bool {
    matches!(s, Status::Error(d) if *d == t("machines.stopped"))
}

/// The status tag of a machine: words, tone, and whether a click checks again.
fn status_tag(s: Option<&Option<Status>>, enabled: bool) -> Option<(String, Tone)> {
    if !enabled {
        return Some((t("machines.disabled"), Tone::Neutral));
    }
    Some(match s? {
        Some(st) if stopped(st) => (t("machines.stopped"), Tone::Neutral),
        None => (t("machines.checking"), Tone::Info),
        Some(Status::Online) => (t("machines.online"), Tone::Ok),
        Some(Status::Auth(_)) => (t("machines.auth"), Tone::Err),
        Some(Status::HostKey(_)) => (t("machines.host_key"), Tone::Err),
        Some(Status::Error(_)) => (t("machines.error"), Tone::Err),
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
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self {
            state,
            store: MachineStore::user(),
            machines: vec![],
            hosts: vec![],
            blocks: vec![],
            distros: None,
            status: HashMap::new(),
            add_rev: 0,
            ports: HashMap::new(),
        };
        this.reload(cx);
        this.load_sources(cx);
        // Saved machines are checked (never prompting) when they are shown.
        this.check_all(cx);
        this
    }

    /// The saved list again.
    fn reload(&mut self, cx: &mut Context<Self>) {
        self.machines = self.store.list();
        cx.notify();
    }

    fn check_all(&mut self, cx: &mut Context<Self>) {
        let ids: Vec<String> = self.machines.iter().filter(|m| m.enabled).map(|m| m.id.clone()).collect();
        for id in ids {
            self.check(id, cx);
        }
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

    fn add(&mut self, target: String, label: Option<String>, cx: &mut Context<Self>) {
        let res = self.store.add_ssh(&target, label.as_deref(), &self.blocks);
        let msg = res.as_ref().ok().map(|m| tf("machines.added", &[("name", &m.label)]));
        if let Some(m) = report(&self.state, res, msg, cx) {
            self.add_rev += 1;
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
    fn open_folder(&mut self, m: Machine, path: String, cx: &mut Context<Self>) {
        let path = path.trim().to_string();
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

    fn ports_snapshot(&self, m: &Machine) -> Value {
        let running = forwards::running_for(&m.id);
        // Saved forwards.
        let saved: Vec<Value> = m
            .forwards
            .iter()
            .map(|f| {
                let state = forwards::state(f.local_port);
                let (tn, text) = match &state {
                    forwards::State::Running => (Tone::Ok, t("machines.fwd_running")),
                    forwards::State::Failed(why) => (Tone::Err, why.clone()),
                    forwards::State::Stopped => (Tone::Neutral, t("machines.fwd_stopped")),
                };
                json!({
                    "text": format!("localhost:{} → {}:{}", f.local_port, m.label, f.remote_port),
                    "state": text,
                    "tone": tone(tn),
                    "on": state == forwards::State::Running,
                    "local": f.local_port,
                    "remote": f.remote_port,
                })
            })
            .collect();
        // Detected ports.
        let panel = self.ports.get(&m.id);
        let detected = panel.and_then(|p| p.detected.as_ref()).map(|d| match d {
            Ok(list) => json!({
                "ports": list.iter().map(|port| json!({
                    "port": port.port,
                    "address": port.address,
                    "forwarded": running.iter().any(|(_, r)| *r == port.port) || m.forwards.iter().any(|f| f.remote_port == port.port),
                })).collect::<Vec<_>>(),
            }),
            Err(e) => json!({ "error": e }),
        });
        json!({ "saved": saved, "loading": panel.is_some_and(|p| p.loading), "detected": detected })
    }

    pub fn snapshot(&self, _cx: &App) -> Value {
        let machines: Vec<Value> = self
            .machines
            .iter()
            .enumerate()
            .map(|(ix, m)| {
                let st = self.status.get(&m.id);
                let tag = status_tag(st, m.enabled).map(|(text, tn)| json!({ "text": text, "tone": tone(tn) }));
                let detail = st.and_then(|s| s.as_ref()).and_then(|s| status_detail(s, m));
                let ports_open = self.ports.contains_key(&m.id) && m.enabled;
                json!({
                    "ix": ix,
                    "id": m.id,
                    "label": m.label,
                    "describe": m.describe(),
                    "wsl": m.is_wsl(),
                    "folder_hint": if m.is_wsl() { t("machines.folder_wsl") } else { t("machines.folder_ssh") },
                    "enabled": m.enabled,
                    "status": tag,
                    "detail": detail,
                    "ports": ports_open.then(|| self.ports_snapshot(m)),
                })
            })
            .collect();
        // ~/.ssh/config hosts.
        let saved = |alias: &str| {
            let probe = Machine { target: alias.to_string(), ..Default::default() };
            let here = probe.endpoint(&self.blocks);
            self.machines.iter().any(|m| !m.is_wsl() && m.endpoint(&self.blocks) == here)
        };
        let hosts: Vec<Value> = self
            .hosts
            .iter()
            .map(|h| {
                let user = h.user.as_ref().map(|u| format!("{u}@")).unwrap_or_default();
                let port = h.port.map(|p| format!(":{p}")).unwrap_or_default();
                let jump = h.proxy_jump.as_ref().map(|j| format!(" · {}", tf("machines.via", &[("host", j)]))).unwrap_or_default();
                json!({ "alias": h.alias, "line": format!("{user}{}{port}{jump}", h.hostname), "in_cosmo": saved(&h.alias) })
            })
            .collect();
        // WSL distros.
        let distros: Option<Vec<Value>> = self.distros.as_ref().map(|list| {
            list.iter()
                .map(|d| {
                    let mut info = vec![format!("WSL {}", d.version), if d.running { t("machines.running") } else { t("machines.stopped") }];
                    if d.default {
                        info.push(t("machines.default"));
                    }
                    json!({ "name": d.name, "info": info.join(" · "), "in_cosmo": self.machines.iter().any(|m| m.is_wsl() && m.distro.eq_ignore_ascii_case(&d.name)) })
                })
                .collect()
        });
        json!({ "machines": machines, "hosts": hosts, "windows": cfg!(windows), "distros": distros, "add_rev": self.add_rev })
    }

    pub fn act(&mut self, op: MachinesOp, cx: &mut Context<Self>) {
        let find = |this: &Self, id: &str| this.machines.iter().find(|m| m.id == id).cloned();
        match op {
            MachinesOp::Reload => {
                self.reload(cx);
                self.load_sources(cx);
                self.check_all(cx);
            }
            MachinesOp::Check { id } => self.check(id, cx),
            MachinesOp::Toggle { id } => {
                let enabled = find(self, &id).is_some_and(|m| m.enabled);
                let res = self.store.set_enabled(&id, !enabled);
                report(&self.state, res, None, cx);
                self.reload(cx);
            }
            MachinesOp::Terminal { id } => {
                if let Some(m) = find(self, &id) {
                    self.open_terminal(&m, cx);
                }
            }
            MachinesOp::Ports { id } => {
                if self.ports.remove(&id).is_none() {
                    self.ports.insert(id, Ports::default());
                }
            }
            MachinesOp::Remove { id } => {
                let res = self.store.remove(&id);
                let msg = res.as_ref().ok().map(|m| tf("machines.removed", &[("name", &m.label)]));
                if let Some(m) = report(&self.state, res, msg, cx) {
                    for f in &m.forwards {
                        forwards::stop(f.local_port);
                    }
                }
                self.reload(cx);
            }
            MachinesOp::Open { id, path } => {
                if let Some(m) = find(self, &id) {
                    self.open_folder(m, path, cx);
                }
            }
            MachinesOp::Detect { id } => {
                if let Some(m) = find(self, &id) {
                    self.detect_ports(m, cx);
                }
            }
            MachinesOp::Forward { id, port } => {
                if let Some(m) = find(self, &id) {
                    self.forward(&m, port, cx);
                }
            }
            MachinesOp::ManualForward { id, port } => {
                let Some(m) = find(self, &id) else { return };
                match port.trim().parse::<u16>() {
                    Ok(port) if port > 0 => self.forward(&m, port, cx),
                    _ => {
                        report::<()>(&self.state, Err(anyhow::anyhow!(t("machines.bad_port"))), None, cx);
                    }
                }
            }
            MachinesOp::FwdToggle { id, local, remote, on } => {
                if on {
                    forwards::stop(local);
                } else if let Some(m) = find(self, &id) {
                    let res = forwards::start(&m, local, remote);
                    report(&self.state, res, None, cx);
                    self.refresh_soon(cx);
                }
            }
            MachinesOp::FwdOpen { local } => cx.open_url(&format!("http://localhost:{local}")),
            MachinesOp::FwdRemove { id, local } => {
                forwards::stop(local);
                let res = self.store.remove_forward(&id, local);
                report(&self.state, res, None, cx);
                self.reload(cx);
            }
            MachinesOp::Add { target, label } => {
                let label = Some(label.trim().to_string()).filter(|l| !l.is_empty());
                self.add(target.trim().to_string(), label, cx);
            }
            MachinesOp::AddHost { alias } => self.add(alias, None, cx),
            MachinesOp::AddWsl { name } => self.add_wsl(name, cx),
        }
        cx.notify();
    }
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
