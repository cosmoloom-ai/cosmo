//! The "Open in" menu of a worktree (Settings › General › Open in
//! menu): external editors found on this computer,
//! each opened on the worktree's folder with its command-line launcher.
//! Built-ins are VS Code, Cursor, Zed, Devin Desktop (Windsurf) and
//! Antigravity; JetBrains IDEs are their own launchers (`idea`, `webstorm`…).
//! VS Code's launcher is also looked for where its installer puts it when
//! it is not on PATH (`editor-bundled-cli-paths`).

use anyhow::{Result, anyhow};
use std::path::{Path, PathBuf};

/// (id, label, launcher command).
pub const EDITORS: &[(&str, &str, &str)] = &[
    ("vscode", "VS Code", "code"),
    ("vscode-insiders", "VS Code Insiders", "code-insiders"),
    ("cursor", "Cursor", "cursor"),
    ("zed", "Zed", "zed"),
    ("windsurf", "Windsurf", "windsurf"),
    ("devin-desktop", "Devin Desktop", "devin-desktop"),
    ("antigravity-ide", "Antigravity", "antigravity-ide"),
    ("idea", "IntelliJ IDEA", "idea"),
    ("webstorm", "WebStorm", "webstorm"),
    ("pycharm", "PyCharm", "pycharm"),
    ("rustrover", "RustRover", "rustrover"),
    ("goland", "GoLand", "goland"),
    ("clion", "CLion", "clion"),
    ("rider", "Rider", "rider"),
    ("phpstorm", "PhpStorm", "phpstorm"),
    ("fleet", "Fleet", "fleet"),
    ("sublime", "Sublime Text", "subl"),
];

/// An editor found here.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Editor {
    pub id: &'static str,
    pub label: &'static str,
    pub exe: PathBuf,
}

/// Where VS Code's installers put `code` when PATH lacks it.
fn bundled(command: &str) -> Vec<PathBuf> {
    let mut v = Vec::new();
    if command != "code" && command != "code-insiders" {
        return v;
    }
    let insiders = command == "code-insiders";
    if cfg!(windows) {
        let dir = if insiders { "Microsoft VS Code Insiders" } else { "Microsoft VS Code" };
        let cli = PathBuf::from(dir).join("bin").join(format!("{command}.cmd"));
        for base in [crate::home::local_app_data().map(|l| l.join("Programs")), std::env::var_os("ProgramFiles").map(PathBuf::from)].into_iter().flatten() {
            v.push(base.join(&cli));
        }
    } else if cfg!(target_os = "macos") {
        let app = if insiders { "Visual Studio Code - Insiders.app" } else { "Visual Studio Code.app" };
        v.push(PathBuf::from("/Applications").join(app).join("Contents/Resources/app/bin").join(command));
        if let Some(home) = crate::home::dir() {
            v.push(home.join("Applications").join(app).join("Contents/Resources/app/bin").join(command));
        }
    }
    v
}

/// Every editor of [`EDITORS`] found on this computer. Blocking (PATH scan).
pub fn detect() -> Vec<Editor> {
    EDITORS
        .iter()
        .filter_map(|(id, label, cmd)| {
            let exe = crate::process::which(cmd).or_else(|| bundled(cmd).into_iter().find(|p| p.is_file()))?;
            Some(Editor { id, label, exe })
        })
        .collect()
}

/// Open `path` in an editor (its launcher, detached).
pub fn open(editor: &Editor, path: &Path) -> Result<()> {
    let exe = editor.exe.to_string_lossy().to_string();
    launch(crate::process::command(&exe).arg(path).current_dir(path)).map_err(|e| anyhow!("{}: {e}", editor.label))
}

/// Start an editor's launcher and let it run on its own. Most launchers
/// hand the folder to a running editor and exit at once; a thread waits
/// for each, so none stays behind as a zombie (Unix) until Cosmo quits.
fn launch(cmd: &mut std::process::Command) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    let _ = std::thread::Builder::new().name("open-in".into()).spawn(move || child.wait());
    Ok(())
}

/// "Open a remote workspace": the arguments that make `editor`
/// open `path` on an SSH machine, for editors that open SSH hosts
/// themselves (`vscode-ssh-authority` and `zed-ssh-url`).
/// VS Code, VS Code Insiders and Cursor use Remote-SSH
/// (`--remote ssh-remote+<host> <path>`; a manual target on a port other
/// than 22 needs an alias in the SSH config); Zed its SSH URL
/// (`ssh://[user@]host[:port]/<path>`, an absolute path; a manual target
/// keeps `:22`). A target saved as a bare alias is config-backed: only
/// the alias goes, ssh reads the rest from the config.
pub fn remote_args(editor_id: &str, machine: &crate::remote::Machine, path: &str) -> Result<Vec<String>> {
    let config_backed = !machine.target.contains('@') && machine.port.is_none();
    let target = machine.target.trim();
    if target.is_empty() || target.starts_with('-') || target.chars().any(|c| c.is_control()) {
        return Err(anyhow!("{} has no usable SSH target", machine.label));
    }
    match editor_id {
        "vscode" | "vscode-insiders" | "cursor" => {
            if !config_backed && machine.port.is_some_and(|p| p != 22) {
                return Err(anyhow!("{} uses port {}: add an alias for it to your SSH config to open it in this editor", machine.label, machine.port.unwrap_or(22)));
            }
            Ok(vec!["--remote".into(), format!("ssh-remote+{target}"), path.to_string()])
        }
        "zed" => {
            if !path.starts_with('/') {
                return Err(anyhow!("Zed opens SSH folders by absolute path; {path} is not one"));
            }
            let host = machine.host();
            let host = if host.contains(':') { format!("[{host}]") } else { host.to_string() };
            let user = machine.target.rsplit_once('@').map(|(u, _)| format!("{u}@")).unwrap_or_default();
            let port = if config_backed { String::new() } else { format!(":{}", machine.port.unwrap_or(22)) };
            let path: String = path.split('/').map(url_escape).collect::<Vec<_>>().join("/");
            Ok(vec![format!("ssh://{user}{host}{port}{path}")])
        }
        _ => Err(anyhow!("this editor opens only folders on this computer; VS Code, Cursor and Zed open {} over SSH", machine.label)),
    }
}

/// encodeURIComponent for a path segment.
fn url_escape(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Whether `editor` can open folders of SSH machines ("Remote SSH" badge).
pub fn opens_ssh(editor_id: &str) -> bool {
    matches!(editor_id, "vscode" | "vscode-insiders" | "cursor" | "zed")
}

/// Open `path` in an editor: on its machine for an SSH workspace (an
/// editor that cannot open SSH hosts says so), else locally (WSL shares
/// open as the folders they are).
pub fn open_at(editor: &Editor, path: &Path) -> Result<()> {
    if let Some(crate::remote::Place::Ssh { machine, path: remote }) = crate::remote::place_of(path) {
        let args = remote_args(editor.id, &machine, &remote).map_err(|e| anyhow!("{}: {e}", editor.label))?;
        let exe = editor.exe.to_string_lossy().to_string();
        return launch(crate::process::command(&exe).args(&args)).map_err(|e| anyhow!("{}: {e}", editor.label));
    }
    open(editor, path)
}

#[cfg(test)]
mod tests {
    #[test]
    fn remote_editor_arguments() {
        use crate::remote::{Kind, Machine};
        let m = Machine { id: "m".into(), label: "box".into(), kind: Kind::Ssh, target: "you@server".into(), port: None, ..Default::default() };
        assert_eq!(super::remote_args("cursor", &m, "/srv/app").unwrap(), ["--remote", "ssh-remote+you@server", "/srv/app"]);
        assert_eq!(super::remote_args("zed", &m, "/srv/my app").unwrap(), ["ssh://you@server:22/srv/my%20app"]);
        let odd = Machine { port: Some(2222), ..m.clone() };
        assert!(super::remote_args("vscode", &odd, "/srv").is_err());
        assert_eq!(super::remote_args("zed", &odd, "/srv").unwrap(), ["ssh://you@server:2222/srv"]);
        let alias = Machine { target: "workbox".into(), ..m.clone() };
        assert_eq!(super::remote_args("vscode", &alias, "~/proj").unwrap(), ["--remote", "ssh-remote+workbox", "~/proj"]);
        assert_eq!(super::remote_args("zed", &alias, "/home/me").unwrap(), ["ssh://workbox/home/me"]);
        assert!(super::remote_args("zed", &alias, "~/proj").is_err());
        assert!(super::remote_args("idea", &m, "/srv").is_err());
        assert!(super::opens_ssh("vscode") && !super::opens_ssh("sublime"));
    }

    #[test]
    fn ids_are_unique_and_launchers_plain() {
        let mut ids: Vec<&str> = super::EDITORS.iter().map(|e| e.0).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), super::EDITORS.len());
        assert!(super::EDITORS.iter().all(|e| !e.2.contains(' ')));
        // Detection never panics, whatever is installed.
        let _ = super::detect();
    }
}
