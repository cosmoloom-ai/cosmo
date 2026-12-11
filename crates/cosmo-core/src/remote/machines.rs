//! Saved machines: SSH hosts and WSL distros, in `<config>/machines.json`.
//!
//! A machine is a name, where it is (an SSH destination as `ssh` takes it,
//! or a distro), whether it is in use, and its saved port forwards.
//! Nothing secret is ever kept: passwords, keys and passphrases stay with
//! OpenSSH and the user's agent. Two targets that reach the same user, host,
//! port and jump host once the SSH configuration is applied are one
//! machine, so the second is refused.
//!
//! The file (format 2) is `{"version": 2, "machines": [{"id", "name",
//! "ssh": {"destination", "port"}} | {…, "wsl": {"distro"}}, "enabled",
//! "forwards": [{"local", "remote", "note"}]}]}`. The earlier file, a plain
//! list, is read with the same meaning. An entry this Cosmo cannot read is
//! kept as it is and not used; a newer file is not changed.

use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    #[default]
    Ssh,
    Wsl,
}

/// A saved forward: a port of the machine reachable at a port here.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Forward {
    pub remote_port: u16,
    pub local_port: u16,
    pub label: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Machine {
    pub id: String,
    pub label: String,
    pub kind: Kind,
    /// SSH: the destination as typed (an alias or `[user@]host`), no port.
    pub target: String,
    pub port: Option<u16>,
    /// WSL: the distro.
    pub distro: String,
    pub enabled: bool,
    pub forwards: Vec<Forward>,
}

fn not_a_target(s: &str) -> anyhow::Error {
    anyhow!("{s:?} is not an SSH destination (try host, user@host, user@host:port or an alias from ~/.ssh/config)")
}

/// An SSH destination as typed (`alias`, `user@host`, `user@host:2222`,
/// `ssh://user@host:2222/`, `[::1]:22`, a bare IPv6 address) → the
/// destination `ssh` is given and the port.
pub fn parse_target(s: &str) -> Result<(String, Option<u16>)> {
    let typed = s.trim();
    let mut rest = typed;
    if rest.len() > 6 && rest[..6].eq_ignore_ascii_case("ssh://") {
        rest = rest[6..].trim_end_matches('/');
    }
    if rest.is_empty() || rest.starts_with('-') || rest.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(not_a_target(typed));
    }
    let (user, host) = match rest.rfind('@') {
        Some(i) => (Some(&rest[..i]), &rest[i + 1..]),
        None => (None, rest),
    };
    if user == Some("") || host.is_empty() {
        return Err(not_a_target(typed));
    }
    let port_of = |p: &str| p.parse::<u16>().ok().filter(|p| *p > 0).ok_or_else(|| anyhow!("{p:?} in {typed:?} is not a port"));
    let (host, port) = if let Some(inner) = host.strip_prefix('[') {
        let (addr, after) = inner.split_once(']').ok_or_else(|| not_a_target(typed))?;
        match after {
            "" => (addr, None),
            _ => (addr, Some(port_of(after.strip_prefix(':').ok_or_else(|| not_a_target(typed))?)?)),
        }
    } else {
        match host.split(':').count() {
            1 => (host, None),
            2 => {
                let (h, p) = host.split_once(':').unwrap_or((host, ""));
                (h, Some(port_of(p)?))
            }
            // Several colons: an IPv6 address without a port.
            _ => (host, None),
        }
    };
    if host.is_empty() {
        return Err(not_a_target(typed));
    }
    let destination = user.map_or_else(|| host.to_string(), |u| format!("{u}@{host}"));
    Ok((destination, port))
}

impl Machine {
    pub fn is_wsl(&self) -> bool {
        self.kind == Kind::Wsl
    }

    /// The host of the SSH destination (without `user@`): the default name.
    pub fn host(&self) -> &str {
        self.target.rfind('@').map_or(self.target.as_str(), |i| &self.target[i + 1..])
    }

    /// `user@host:port` or `WSL · distro`.
    pub fn describe(&self) -> String {
        match (self.kind, self.port) {
            (Kind::Wsl, _) => format!("WSL · {}", self.distro),
            (Kind::Ssh, Some(p)) => format!("{}:{p}", self.target),
            (Kind::Ssh, None) => self.target.clone(),
        }
    }

    /// Where it really goes once the SSH configuration is applied: user,
    /// host (lower case), port (22 by default) and jump.
    pub fn endpoint(&self, blocks: &[super::ssh_config::Block]) -> (Option<String>, String, u16, Option<String>) {
        let user = self.target.rfind('@').map(|i| self.target[..i].to_string());
        let seen = super::ssh_config::resolve(blocks, self.host());
        let jump = seen.proxy_jump.or(seen.proxy_command);
        (user.or(seen.user), seen.hostname.to_ascii_lowercase(), self.port.or(seen.port).unwrap_or(22), jump)
    }
}

// ------------------------------------------------------------- the file

const FORMAT: u32 = 2;

#[derive(Serialize, Deserialize)]
struct SshAt {
    destination: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    port: Option<u16>,
}

#[derive(Serialize, Deserialize)]
struct WslAt {
    distro: String,
}

#[derive(Serialize, Deserialize)]
struct ForwardEntry {
    local: u16,
    remote: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

/// A machine as format 2 writes it: exactly one of `ssh` and `wsl`.
#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ssh: Option<SshAt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wsl: Option<WslAt>,
    enabled: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    forwards: Vec<ForwardEntry>,
}

impl Entry {
    fn of(m: &Machine) -> Entry {
        Entry {
            id: m.id.clone(),
            name: m.label.clone(),
            ssh: (m.kind == Kind::Ssh).then(|| SshAt { destination: m.target.clone(), port: m.port }),
            wsl: (m.kind == Kind::Wsl).then(|| WslAt { distro: m.distro.clone() }),
            enabled: m.enabled,
            forwards: m.forwards.iter().map(|f| ForwardEntry { local: f.local_port, remote: f.remote_port, note: f.label.clone() }).collect(),
        }
    }

    fn machine(self) -> Option<Machine> {
        let mut m = Machine { id: self.id, label: self.name, enabled: self.enabled, ..Machine::default() };
        match (self.ssh, self.wsl) {
            (Some(s), None) => {
                m.target = s.destination;
                m.port = s.port;
            }
            (None, Some(w)) => {
                m.kind = Kind::Wsl;
                m.distro = w.distro;
            }
            _ => return None,
        }
        m.forwards = self.forwards.into_iter().map(|f| Forward { remote_port: f.remote, local_port: f.local, label: f.note }).collect();
        (!m.id.is_empty()).then_some(m)
    }
}

/// A machine as the earlier plain list held it.
#[derive(Deserialize)]
struct EarlierEntry {
    id: String,
    label: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    target: String,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    distro: String,
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    forwards: Vec<EarlierForward>,
}

#[derive(Deserialize)]
struct EarlierForward {
    remote_port: u16,
    local_port: u16,
    #[serde(default)]
    label: Option<String>,
}

impl EarlierEntry {
    fn machine(self) -> Option<Machine> {
        let kind = match self.kind.as_deref() {
            None | Some("ssh") => Kind::Ssh,
            Some("wsl") => Kind::Wsl,
            Some(_) => return None,
        };
        Some(Machine {
            id: self.id,
            label: self.label,
            kind,
            target: self.target,
            port: self.port,
            distro: self.distro,
            // That list's default was "in use".
            enabled: self.enabled.unwrap_or(true),
            forwards: self.forwards.into_iter().map(|f| Forward { remote_port: f.remote_port, local_port: f.local_port, label: f.label }).collect(),
        })
    }
}

/// The whole file: what was read, and what was kept unread.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "Value", into = "Value")]
struct Roster {
    machines: Vec<Machine>,
    unread: Vec<Value>,
    /// The file's format when it is newer than this Cosmo's.
    newer: Option<u32>,
}

impl From<Value> for Roster {
    fn from(v: Value) -> Roster {
        let mut r = Roster::default();
        let (entries, earlier) = match v {
            Value::Array(list) => (list, true),
            Value::Object(mut map) => {
                let version = map.get("version").and_then(Value::as_u64).map_or(1, |v| u32::try_from(v).unwrap_or(u32::MAX));
                let list = match map.remove("machines") {
                    Some(Value::Array(list)) => list,
                    _ => vec![],
                };
                if version > FORMAT {
                    r.newer = Some(version);
                    r.unread = list;
                    return r;
                }
                (list, false)
            }
            _ => (vec![], false),
        };
        for raw in entries {
            let read = if earlier {
                serde_json::from_value::<EarlierEntry>(raw.clone()).ok().and_then(EarlierEntry::machine)
            } else {
                serde_json::from_value::<Entry>(raw.clone()).ok().and_then(Entry::machine)
            };
            match read {
                Some(m) => r.machines.push(m),
                None => r.unread.push(raw),
            }
        }
        r
    }
}

impl From<Roster> for Value {
    fn from(r: Roster) -> Value {
        let mut list: Vec<Value> = r.machines.iter().map(|m| serde_json::to_value(Entry::of(m)).unwrap_or(Value::Null)).collect();
        list.extend(r.unread);
        serde_json::json!({ "version": r.newer.unwrap_or(FORMAT), "machines": list })
    }
}

/// The saved machines of one file.
#[derive(Clone, Debug)]
pub struct MachineStore {
    path: PathBuf,
}

impl MachineStore {
    /// `<config>/machines.json`.
    pub fn user() -> Self {
        Self::at(&crate::config::AppConfig::dir().join("machines.json"))
    }

    pub fn at(path: &Path) -> Self {
        Self { path: path.to_path_buf() }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The machines this Cosmo can use (none from a newer file).
    pub fn list(&self) -> Vec<Machine> {
        crate::store::read_json::<Roster>(&self.path).machines
    }

    /// Change the file under its lock.
    fn edit<R>(&self, f: impl FnOnce(&mut Vec<Machine>) -> Result<R>) -> Result<R> {
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let out = crate::store::update_json(&self.path, |r: &mut Roster| match r.newer {
            Some(v) => Err(anyhow!("{} was written by a newer Cosmo (format {v}); update Cosmo to change machines", self.path.display())),
            None => f(&mut r.machines),
        })??;
        super::bump();
        Ok(out)
    }

    /// By id, else by name (any case), as `--machine <name|id>` takes it.
    pub fn find(&self, key: &str) -> Option<Machine> {
        let list = self.list();
        let at = index_of(&list, key)?;
        list.into_iter().nth(at)
    }

    /// Add an SSH machine; `blocks` is the user's SSH configuration, to
    /// refuse a destination that reaches a machine already saved.
    pub fn add_ssh(&self, target: &str, label: Option<&str>, blocks: &[super::ssh_config::Block]) -> Result<Machine> {
        let (target, port) = parse_target(target)?;
        let mut m = Machine { id: crate::model::new_id("m"), kind: Kind::Ssh, target, port, enabled: true, ..Machine::default() };
        let reaches = m.endpoint(blocks);
        self.edit(|list| {
            if let Some(same) = list.iter().find(|o| o.kind == Kind::Ssh && o.endpoint(blocks) == reaches) {
                bail!("{} reaches the same host as {}, which is already saved", m.describe(), same.label);
            }
            m.label = unique_label(list, label, m.host());
            list.push(m.clone());
            Ok(m)
        })
    }

    /// Add a WSL distro (each distro once).
    pub fn add_wsl(&self, distro: &str, label: Option<&str>) -> Result<Machine> {
        let distro = distro.trim();
        if distro.is_empty() || distro.contains(['\\', '/']) || distro.chars().any(char::is_control) {
            bail!("{distro:?} is not the name of a WSL distro");
        }
        self.edit(|list| {
            if let Some(same) = list.iter().find(|o| o.is_wsl() && o.distro.eq_ignore_ascii_case(distro)) {
                bail!("WSL {distro} is already saved as {}", same.label);
            }
            let m = Machine { id: crate::model::new_id("m"), label: unique_label(list, label, distro), kind: Kind::Wsl, distro: distro.to_string(), enabled: true, ..Machine::default() };
            list.push(m.clone());
            Ok(m)
        })
    }

    /// Change the machine `key` names; `f` also sees the others.
    fn change(&self, key: &str, f: impl FnOnce(&mut Machine, &[Machine]) -> Result<()>) -> Result<Machine> {
        self.edit(|list| {
            let at = index_of(list, key).ok_or_else(|| anyhow!("there is no machine {key:?}"))?;
            let mut m = list.remove(at);
            let done = f(&mut m, list);
            list.insert(at, m.clone());
            done.map(|_| m)
        })
    }

    /// Give a machine another name (nothing reconnects).
    pub fn rename(&self, key: &str, label: &str) -> Result<Machine> {
        let label = label.trim();
        if label.is_empty() {
            bail!("a machine needs a name");
        }
        self.change(key, |m, others| {
            if others.iter().any(|o| o.label.eq_ignore_ascii_case(label)) {
                bail!("another machine is already called {label}");
            }
            m.label = label.to_string();
            Ok(())
        })
    }

    /// Use or stop using a machine (it stays saved).
    pub fn set_enabled(&self, key: &str, on: bool) -> Result<Machine> {
        self.change(key, |m, _| {
            m.enabled = on;
            Ok(())
        })
    }

    /// Forget a machine (what runs on it keeps running).
    pub fn remove(&self, key: &str) -> Result<Machine> {
        self.edit(|list| {
            let at = index_of(list, key).ok_or_else(|| anyhow!("there is no machine {key:?}"))?;
            Ok(list.remove(at))
        })
    }

    /// Save a forward; a local port is forwarded once across all machines.
    pub fn add_forward(&self, key: &str, fwd: Forward) -> Result<Machine> {
        self.change(key, |m, others| {
            if m.is_wsl() {
                bail!("ports of a WSL distro already reach this computer");
            }
            let taken = std::iter::once(&*m).chain(others).flat_map(|o| o.forwards.iter()).any(|f| f.local_port == fwd.local_port);
            if taken {
                bail!("local port {} is forwarded already", fwd.local_port);
            }
            m.forwards.push(fwd);
            Ok(())
        })
    }

    pub fn remove_forward(&self, key: &str, local_port: u16) -> Result<Machine> {
        self.change(key, |m, _| {
            m.forwards.retain(|f| f.local_port != local_port);
            Ok(())
        })
    }
}

/// The machine `key` names: its id, else its name in any case.
fn index_of(list: &[Machine], key: &str) -> Option<usize> {
    list.iter().position(|m| m.id == key).or_else(|| list.iter().position(|m| m.label.eq_ignore_ascii_case(key)))
}

/// The name a new machine gets: the one asked for (else `fallback`), with
/// ` (2)`, ` (3)`… when another machine has it.
fn unique_label(list: &[Machine], asked: Option<&str>, fallback: &str) -> String {
    let base = asked.map(str::trim).filter(|l| !l.is_empty()).unwrap_or(fallback).to_string();
    let free = |l: &str| !list.iter().any(|m| m.label.eq_ignore_ascii_case(l));
    if free(&base) {
        return base;
    }
    (2..).map(|n| format!("{base} ({n})")).find(|l| free(l)).unwrap_or(base)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(tag: &str) -> (MachineStore, PathBuf) {
        let d = std::env::temp_dir().join(format!("cosmo-machines-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        (MachineStore::at(&d.join("machines.json")), d)
    }

    #[test]
    fn destinations() {
        assert_eq!(parse_target("workbox").unwrap(), ("workbox".into(), None));
        assert_eq!(parse_target(" ops@db.example:2222 ").unwrap(), ("ops@db.example".into(), Some(2222)));
        assert_eq!(parse_target("SSH://ops@db.example:2222/").unwrap(), ("ops@db.example".into(), Some(2222)));
        assert_eq!(parse_target("me@[fe80::2]:2022").unwrap(), ("me@fe80::2".into(), Some(2022)));
        assert_eq!(parse_target("[::1]").unwrap(), ("::1".into(), None));
        assert_eq!(parse_target("2001:db8::7").unwrap(), ("2001:db8::7".into(), None));
        assert_eq!(parse_target("a@b@host").unwrap(), ("a@b@host".into(), None), "the last @ separates the user");
        for bad in ["", "-oProxyCommand=x", "two words", "@host", "user@", "h:notaport", "h:0", "h:70000", "[::1", "[::1]x", "ssh://"] {
            assert!(parse_target(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn saving_naming_and_forwards() {
        let (s, dir) = fresh("crud");
        let conf = dir.join("ssh");
        std::fs::create_dir_all(&conf).unwrap();
        std::fs::write(conf.join("config"), "Host builder\n  HostName ci.example.org\n  User ci\n").unwrap();
        let blocks = super::super::ssh_config::parse_file_in(&conf.join("config"), &conf);

        let a = s.add_ssh("builder", None, &blocks).unwrap();
        assert_eq!((a.label.as_str(), a.enabled, a.id.starts_with("m-")), ("builder", true, true));
        assert!(s.add_ssh("ci@CI.example.org:22", None, &blocks).unwrap_err().to_string().contains("already saved"));
        let b = s.add_ssh("other@ci.example.org", Some("Builder"), &blocks).unwrap();
        assert_eq!((b.label.as_str(), b.host()), ("Builder (2)", "ci.example.org"));
        let w = s.add_wsl("Debian", None).unwrap();
        assert!(w.is_wsl() && s.add_wsl("debian", None).is_err());
        assert!(s.add_wsl("a/b", None).is_err());
        assert_eq!(w.describe(), "WSL · Debian");
        assert_eq!(b.describe(), "other@ci.example.org");

        assert_eq!(s.find("BUILDER").unwrap().id, a.id);
        assert_eq!(s.find(&b.id).unwrap().label, "Builder (2)");
        assert!(s.rename(&b.id, "builder").is_err());
        assert!(s.rename(&b.id, "  ").is_err());
        assert_eq!(s.rename(&b.id, "Night builds").unwrap().label, "Night builds");
        assert!(!s.set_enabled("night builds", false).unwrap().enabled);

        s.add_forward(&a.id, Forward { remote_port: 8080, local_port: 8080, label: Some("api".into()) }).unwrap();
        assert!(s.add_forward(&b.id, Forward { remote_port: 9000, local_port: 8080, label: None }).is_err(), "8080 is taken");
        assert!(s.add_forward(&w.id, Forward { remote_port: 80, local_port: 8081, label: None }).is_err());
        assert_eq!(s.find(&a.id).unwrap().forwards, [Forward { remote_port: 8080, local_port: 8080, label: Some("api".into()) }]);
        assert!(s.remove_forward(&a.id, 8080).unwrap().forwards.is_empty());

        s.remove("Night builds").unwrap();
        assert_eq!(s.list().len(), 2);
        assert!(s.remove("ghost").is_err());
        let text = std::fs::read_to_string(s.path()).unwrap();
        assert!(text.contains("\"version\": 2") && !text.to_lowercase().contains("password"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_earlier_list_keeps_its_meaning() {
        let (s, dir) = fresh("earlier");
        std::fs::create_dir_all(&dir).unwrap();
        let earlier = r#"[
            {"id": "m-1", "label": "box", "kind": "ssh", "target": "you@server", "port": 2222, "enabled": false,
             "forwards": [{"remote_port": 80, "local_port": 10080}]},
            {"id": "m-2", "label": "Ubuntu", "kind": "wsl", "distro": "Ubuntu"},
            {"id": "m-3", "label": "plain", "target": "plain.example"},
            {"id": "m-4", "label": "odd", "kind": "telnet", "target": "old.example"}
        ]"#;
        std::fs::write(s.path(), earlier).unwrap();
        let list = s.list();
        assert_eq!(list.len(), 3, "an unknown kind is not used");
        assert_eq!((list[0].port, list[0].enabled, list[0].forwards[0].local_port), (Some(2222), false, 10080));
        assert_eq!((list[1].kind, list[1].distro.as_str(), list[1].enabled), (Kind::Wsl, "Ubuntu", true));
        assert_eq!((list[2].kind, list[2].enabled), (Kind::Ssh, true));
        // The first change writes format 2 and keeps the unread entry as it was.
        s.rename("plain", "Plain").unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(s.path()).unwrap()).unwrap();
        assert_eq!(v["version"], 2);
        assert_eq!(v["machines"][3]["kind"], "telnet");
        assert_eq!(v["machines"][0]["ssh"]["port"], 2222);
        assert_eq!(s.list().len(), 3);
        // A newer file is not changed.
        std::fs::write(s.path(), r#"{"version": 7, "machines": [{"id": "m-9"}]}"#).unwrap();
        assert!(s.list().is_empty());
        assert!(s.add_wsl("Arch", None).unwrap_err().to_string().contains("newer Cosmo"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
