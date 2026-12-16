//! `cosmo machine add|list|rename|disable|enable|remove|status` and
//! `cosmo --machine <label|id> <command…>` (saved-machine routing): the command runs on the machine through the
//! system `ssh` (or `wsl.exe -d` for a WSL machine), with the `cosmo` CLI
//! installed there. Cosmo installs nothing on the host; a missing `cosmo`
//! fails visibly.

use anyhow::{Result, anyhow, bail};
use cosmo_core::remote::{MachineStore, machines::Machine, ssh, ssh_config, wsl};

pub const USAGE: &str = "usage: cosmo machine list [--json]
       cosmo machine add <ssh-target> [--label TEXT]   (alias, user@host, user@host:2222, ssh://user@host:2222)
       cosmo machine add --wsl <distro> [--label TEXT]
       cosmo machine rename <id|label> <new label>
       cosmo machine enable|disable <id|label>
       cosmo machine remove <id|label>
       cosmo machine status [<id|label>] [--json]      checks now, never prompts
       cosmo machine hosts [--json]                    hosts of ~/.ssh/config (read only)
       cosmo machine wsl [--json]                      WSL distros (Windows)
       cosmo machine ports <id|label> [--json]         listening ports on the machine
       cosmo machine forward <id|label> <remote-port> [--local PORT] | unforward <id|label> <local-port>
       cosmo --machine <id|label> <command…>           run a cosmo command on the machine";

fn json(m: &Machine) -> serde_json::Value {
    serde_json::json!({
        "id": m.id, "label": m.label, "kind": m.kind, "target": m.describe(), "enabled": m.enabled,
        "forwards": m.forwards.iter().map(|f| serde_json::json!({ "remote_port": f.remote_port, "local_port": f.local_port })).collect::<Vec<_>>(),
    })
}

fn opt(rest: &[String], flag: &str) -> Option<String> {
    rest.iter().position(|a| a == flag).and_then(|i| rest.get(i + 1)).cloned()
}

/// The words that are not `--flag value` pairs (flags in `with_value`) or bare flags.
fn positional<'a>(rest: &'a [String], with_value: &[&str]) -> Vec<&'a str> {
    let mut out = vec![];
    let mut i = 0;
    while i < rest.len() {
        let w = rest[i].as_str();
        if with_value.contains(&w) {
            i += 2;
            continue;
        }
        if !w.starts_with("--") {
            out.push(w);
        }
        i += 1;
    }
    out
}

fn find(store: &MachineStore, key: &str) -> Result<Machine> {
    store.find(key).ok_or_else(|| anyhow!("no machine {key:?}; see `cosmo machine list`"))
}

fn status_json(s: &ssh::Status) -> serde_json::Value {
    serde_json::to_value(s).unwrap_or_default()
}

pub fn run(rest: &[String], json_out: bool) -> Result<()> {
    let store = MachineStore::user();
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let args = rest.get(1..).unwrap_or_default();
    let pos = positional(args, &["--label", "--wsl", "--local"]);
    match sub {
        "list" | "ls" => {
            let list = store.list();
            if json_out {
                println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "machines": list.iter().map(json).collect::<Vec<_>>() }))?);
            } else if list.is_empty() {
                println!("No saved machines. Add one with `cosmo machine add <ssh-target>`.");
            } else {
                for m in list {
                    println!("{}\t{}\t{}{}", m.id, m.label, m.describe(), if m.enabled { "" } else { "\t(disabled)" });
                }
            }
            Ok(())
        }
        "add" => {
            let label = opt(args, "--label");
            let m = if let Some(d) = opt(args, "--wsl") {
                store.add_wsl(&d, label.as_deref())?
            } else {
                let Some(target) = pos.first() else { bail!("{USAGE}") };
                let blocks = ssh_config::user_config().map(|p| ssh_config::parse_file(&p)).unwrap_or_default();
                store.add_ssh(target, label.as_deref(), &blocks)?
            };
            if json_out {
                println!("{}", serde_json::to_string_pretty(&json(&m))?);
            } else {
                println!("Saved {} ({}) as {}.", m.label, m.describe(), m.id);
            }
            Ok(())
        }
        "rename" => {
            let [key, label, ..] = pos[..] else { bail!("{USAGE}") };
            let m = store.rename(key, label)?;
            println!("Renamed to {}.", m.label);
            Ok(())
        }
        "enable" | "disable" => {
            let Some(key) = pos.first() else { bail!("{USAGE}") };
            let m = store.set_enabled(key, sub == "enable")?;
            println!("{} {}.", m.label, if m.enabled { "enabled" } else { "disabled" });
            Ok(())
        }
        "remove" | "rm" => {
            let Some(key) = pos.first() else { bail!("{USAGE}") };
            let m = store.remove(key)?;
            println!("Removed {}. Its sessions on the host keep running.", m.label);
            Ok(())
        }
        "status" => {
            let list: Vec<Machine> = match pos.first() {
                Some(k) => vec![find(&store, k)?],
                None => store.list().into_iter().filter(|m| m.enabled).collect(),
            };
            let mut out = vec![];
            for m in &list {
                let s = if m.is_wsl() {
                    match wsl::distros().into_iter().find(|d| d.name.eq_ignore_ascii_case(&m.distro)) {
                        Some(d) if d.running => ssh::Status::Online,
                        Some(_) => ssh::Status::Error("stopped".into()),
                        None => ssh::Status::Error("no such distro".into()),
                    }
                } else {
                    ssh::probe(m)
                };
                if !json_out {
                    let text = match &s {
                        ssh::Status::Online => "reachable".to_string(),
                        ssh::Status::Auth(d) => format!("! auth: {d} (run `ssh {}` in a terminal, or ssh-add your key)", m.target),
                        ssh::Status::HostKey(d) => format!("! host key: {d} (verify it with `ssh {}` in a terminal)", m.target),
                        ssh::Status::Error(d) => format!("! error: {d}"),
                    };
                    println!("{}\t{text}", m.label);
                }
                out.push(serde_json::json!({ "id": m.id, "label": m.label, "status": status_json(&s) }));
            }
            if json_out {
                println!("{}", serde_json::to_string_pretty(&serde_json::json!({ "machines": out }))?);
            }
            Ok(())
        }
        "hosts" => {
            let hosts = ssh_config::user_hosts();
            if json_out {
                println!("{}", serde_json::to_string_pretty(&hosts)?);
            } else {
                for h in hosts {
                    let user = h.user.map(|u| format!("{u}@")).unwrap_or_default();
                    let port = h.port.map(|p| format!(":{p}")).unwrap_or_default();
                    let jump = h.proxy_jump.map(|j| format!(" via {j}")).unwrap_or_default();
                    println!("{}\t{user}{}{port}{jump}", h.alias, h.hostname);
                }
            }
            Ok(())
        }
        "wsl" => {
            let list = wsl::distros();
            if json_out {
                println!("{}", serde_json::to_string_pretty(&list)?);
            } else if list.is_empty() {
                println!("No WSL distros.");
            } else {
                for d in list {
                    println!("{}{}\tWSL {}\t{}", d.name, if d.default { " (default)" } else { "" }, d.version, if d.running { "running" } else { "stopped" });
                }
            }
            Ok(())
        }
        "ports" => {
            let Some(key) = pos.first() else { bail!("{USAGE}") };
            let m = find(&store, key)?;
            if m.is_wsl() {
                bail!("WSL ports reach this computer on localhost without a forward");
            }
            let ports = ssh::listeners(&m)?;
            if json_out {
                println!("{}", serde_json::to_string_pretty(&ports)?);
            } else {
                for p in ports {
                    println!("{}\t{}", p.port, p.address);
                }
            }
            Ok(())
        }
        "forward" => {
            let [key, remote, ..] = pos[..] else { bail!("{USAGE}") };
            let remote: u16 = remote.parse().map_err(|_| anyhow!("not a port: {remote}"))?;
            let local = match opt(args, "--local") {
                Some(l) => l.parse().map_err(|_| anyhow!("not a port: {l}"))?,
                None => ssh::local_port_for(remote),
            };
            let m = store.add_forward(key, cosmo_core::remote::Forward { remote_port: remote, local_port: local, label: None })?;
            println!("Saved: localhost:{local} → {}:{remote}. It starts with the app's next terminal or agent on {}.", m.label, m.label);
            Ok(())
        }
        "unforward" => {
            let [key, local, ..] = pos[..] else { bail!("{USAGE}") };
            let local: u16 = local.parse().map_err(|_| anyhow!("not a port: {local}"))?;
            store.remove_forward(key, local)?;
            println!("Removed the forward on localhost:{local}.");
            Ok(())
        }
        _ => bail!("{USAGE}"),
    }
}

/// `cosmo --machine <key> <command…>` anywhere before the command: the
/// argv to run on the machine (`None` when not asked).
pub fn route_argv(args: &[String], store: &MachineStore) -> Option<Result<(Machine, Vec<String>)>> {
    let i = args.iter().position(|a| a == "--machine" || a.starts_with("--machine="))?;
    let (key, skip) = match args[i].strip_prefix("--machine=") {
        Some(k) => (k.to_string(), 1),
        None => match args.get(i + 1) {
            Some(k) => (k.clone(), 2),
            None => return Some(Err(anyhow!("usage: cosmo --machine <id|label> <command…>"))),
        },
    };
    let rest: Vec<String> = args[..i].iter().chain(args[i + skip..].iter()).cloned().collect();
    if rest.is_empty() {
        return Some(Err(anyhow!("usage: cosmo --machine <id|label> <command…>")));
    }
    Some(match store.find(&key) {
        Some(m) if !m.enabled => Err(anyhow!("{} is disabled; `cosmo machine enable {}`", m.label, m.label)),
        Some(m) => Ok((m, rest)),
        None => Err(anyhow!("no machine {key:?}; see `cosmo machine list`")),
    })
}

/// The program and arguments that run `cosmo <rest>` on the machine.
pub fn remote_command(m: &Machine, rest: &[String], tty: bool) -> (String, Vec<String>) {
    let line = format!("cosmo {}", rest.iter().map(|a| ssh::sh_quote(a)).collect::<Vec<_>>().join(" "));
    if m.is_wsl() {
        ("wsl.exe".into(), vec!["-d".into(), m.distro.clone(), "--exec".into(), "/bin/sh".into(), "-c".into(), "exec \"${SHELL:-/bin/sh}\" -lc \"$0\"".into(), line])
    } else {
        let mut a = ssh::args(m, ssh::Opts { tty, ..Default::default() });
        // The user's login shell finds `cosmo` on its PATH. ssh hands this
        // line to that shell, which may not read POSIX (fish, csh): `/bin/sh`
        // runs it.
        a.push(ssh::remote_command(&format!("exec \"${{SHELL:-/bin/sh}}\" -lc {}", ssh::sh_quote(&line))));
        (ssh::program(), a)
    }
}

/// Run a routed command with this terminal's stdio; exits with its code.
pub fn route(args: &[String]) -> Option<Result<()>> {
    let (m, rest) = match route_argv(args, &MachineStore::user())? {
        Ok(x) => x,
        Err(e) => return Some(Err(e)),
    };
    use std::io::IsTerminal;
    let (program, argv) = remote_command(&m, &rest, std::io::stdin().is_terminal() && std::io::stdout().is_terminal());
    let status = std::process::Command::new(&program).args(&argv).status();
    Some(match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => std::process::exit(s.code().unwrap_or(1)),
        Err(e) => Err(anyhow!("could not start {program}: {e}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use cosmo_core::remote::machines::Kind;

    #[test]
    fn routing_and_remote_commands() {
        let a: Vec<String> = ["--machine", "box", "agent", "list", "--json"].iter().map(|s| s.to_string()).collect();
        let dir = std::env::temp_dir().join(format!("cosmo-cli-machines-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = MachineStore::at(&dir.join("machines.json"));
        // An unknown machine is a clear error, not a local run.
        assert!(route_argv(&a, &store).unwrap().is_err());
        store.add_ssh("you@server", Some("box"), &[]).unwrap();
        let (m, rest) = route_argv(&a, &store).unwrap().unwrap();
        assert_eq!((m.label.as_str(), rest), ("box", vec!["agent".to_string(), "list".into(), "--json".into()]));
        let eq: Vec<String> = ["agent", "--machine=box", "list"].iter().map(|s| s.to_string()).collect();
        assert_eq!(route_argv(&eq, &store).unwrap().unwrap().1, ["agent", "list"]);
        store.set_enabled("box", false).unwrap();
        assert!(route_argv(&a, &store).unwrap().is_err());
        assert!(route_argv(&["agent".to_string(), "list".to_string()], &store).is_none());
        assert!(route_argv(&["--machine".to_string()], &store).unwrap().is_err());
        let _ = std::fs::remove_dir_all(&dir);

        let m = Machine { id: "m1".into(), label: "box".into(), kind: Kind::Ssh, target: "you@server".into(), port: Some(2222), enabled: true, ..Default::default() };
        let (p, argv) = remote_command(&m, &["agent".into(), "send".into(), "ws1.agent1".into(), "it's done".into()], false);
        assert!(p.to_lowercase().contains("ssh"));
        assert!(argv.windows(2).any(|w| w == ["-p", "2222"]));
        assert_eq!(argv[argv.len() - 2], "you@server");
        // Through `/bin/sh`, whatever the login shell there is.
        assert_eq!(argv.last().unwrap(), &ssh::remote_command(r#"exec "${SHELL:-/bin/sh}" -lc 'cosmo agent send ws1.agent1 '\''it'\''\'\'''\''s done'\'''"#));
        let w = Machine { kind: Kind::Wsl, distro: "Ubuntu".into(), target: String::new(), port: None, ..m };
        let (p, argv) = remote_command(&w, &["agent".into(), "list".into()], false);
        assert_eq!(p, "wsl.exe");
        assert_eq!(argv[..2], ["-d", "Ubuntu"]);
        assert_eq!(argv.last().unwrap(), "cosmo agent list");
    }

    #[test]
    fn positional_words() {
        let a: Vec<String> = ["box", "--label", "Build", "--json", "x"].iter().map(|s| s.to_string()).collect();
        assert_eq!(positional(&a, &["--label"]), ["box", "x"]);
    }
}
