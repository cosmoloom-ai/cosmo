//! Remote machines: saved SSH hosts and WSL distros, and the workspaces on them.
//!
//! How a workspace on a machine works:
//! - Cosmo's core does not run on the machine (it is part of the desktop
//!   app, which has no build for servers). The workspace's terminals and
//!   agents are `ssh -t <destination> …` in local terminals, kept by
//!   Cosmo's background core so they outlive the window; whatever ssh asks
//!   (passphrase, host key, one-time code) is answered in that terminal.
//! - A WSL workspace is a `\\wsl.localhost\<distro>\…` folder of a distro
//!   saved as a machine: Cosmo reads its files and git through the share,
//!   and runs its terminals and agents in Linux (`wsl.exe -d … --cd …`).
//! - An SSH workspace is a local stand-in folder,
//!   `<config>/remote/<machine id>/<name>`, whose `.cosmo/remote.json` says
//!   which machine and which folder there it stands for. Its own file tree
//!   and git are the stand-in's (empty), not the machine's.

pub mod machines;
pub mod ssh;
pub mod ssh_config;
pub mod wsl;

pub use machines::{Forward, Kind, Machine, MachineStore};

use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// Counts changes to the machines and stand-ins, so cached answers expire.
static CHANGES: AtomicU64 = AtomicU64::new(1);

pub(crate) fn bump() {
    CHANGES.fetch_add(1, Ordering::Relaxed);
}

pub fn generation() -> u64 {
    CHANGES.load(Ordering::Relaxed)
}

/// `.cosmo/remote.json` of a stand-in.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Marker {
    /// The machine's id.
    pub machine: String,
    /// The folder on the machine (absolute or under `~`). Earlier stand-ins
    /// wrote it as `path`.
    #[serde(rename = "folder", alias = "path")]
    pub path: String,
}

const MARKER: &str = ".cosmo/remote.json";

/// Where a folder of this computer really is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Place {
    /// On a saved SSH machine, at `path` there.
    Ssh { machine: Machine, path: String },
    /// Inside a WSL distro, at the Linux folder `path`.
    Wsl { distro: String, path: String },
}

impl Place {
    /// The machine as badges and agent rows name it.
    pub fn label(&self) -> String {
        match self {
            Place::Ssh { machine, .. } => machine.label.clone(),
            Place::Wsl { distro, .. } => format!("WSL · {distro}"),
        }
    }

    pub fn path(&self) -> &str {
        match self {
            Place::Ssh { path, .. } | Place::Wsl { path, .. } => path,
        }
    }
}

/// `rel` (a local relative path) added under the POSIX folder `base`.
fn join_posix(base: &str, rel: &Path) -> String {
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    let base = base.trim_end_matches('/');
    match (base.is_empty(), parts.is_empty()) {
        (true, true) => "/".to_string(),
        (_, true) => base.to_string(),
        _ => format!("{base}/{}", parts.join("/")),
    }
}

fn read_marker(file: &Path) -> Option<Marker> {
    let m: Marker = crate::store::read_json(file);
    (!m.machine.is_empty() && !m.path.is_empty()).then_some(m)
}

/// The stand-in that holds `dir` (the folder with the marker), if any.
fn stand_in_of(dir: &Path) -> Option<(&Path, Marker)> {
    dir.ancestors().find_map(|d| {
        let file = d.join(MARKER);
        if file.is_file() { read_marker(&file).map(|m| (d, m)) } else { None }
    })
}

/// Where `dir` is, with the machines of `store`: a share of a WSL distro
/// saved (and in use) as a machine, a folder in an SSH stand-in (its
/// subfolders are the same subfolders on the machine), or `None` for this
/// computer. A `\\wsl.localhost` folder is an ordinary Windows folder
/// until its distro is added; a machine removed or not in use makes its
/// workspaces local again.
pub fn place_of_in(dir: &Path, store: &MachineStore) -> Option<Place> {
    if let Some((distro, path)) = wsl::split_unc(dir) {
        let known = store.list().iter().any(|m| m.is_wsl() && m.enabled && m.distro.eq_ignore_ascii_case(&distro));
        return known.then_some(Place::Wsl { distro, path });
    }
    let (root, marker) = stand_in_of(dir)?;
    let machine = store.find(&marker.machine).filter(|m| m.enabled && m.kind == Kind::Ssh)?;
    let rel = dir.strip_prefix(root).unwrap_or(Path::new(""));
    Some(Place::Ssh { machine, path: join_posix(&marker.path, rel) })
}

/// [`place_of_in`] with the user's machines. Ordinary folders cost no
/// file reads: only WSL shares and folders under the stand-in base can be
/// remote.
pub fn place_of(dir: &Path) -> Option<Place> {
    if wsl::split_unc(dir).is_some() || is_within(dir, &stand_in_base()) {
        place_of_in(dir, &MachineStore::user())
    } else {
        None
    }
}

/// `dir` is `base` or below it. On Windows case, separators and the
/// `\\?\` prefix do not matter (canonical paths and the config variable
/// may spell the same folder differently).
fn is_within(dir: &Path, base: &Path) -> bool {
    if !cfg!(windows) {
        return dir.starts_with(base);
    }
    let spell = |p: &Path| {
        let s = p.to_string_lossy().replace('/', "\\");
        s.strip_prefix(r"\\?\").unwrap_or(&s).trim_end_matches('\\').to_lowercase()
    };
    let (d, b) = (spell(dir), spell(base));
    d.strip_prefix(&b).is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
}

/// `<config>/remote`.
pub fn stand_in_base() -> PathBuf {
    crate::config::AppConfig::dir().join("remote")
}

/// The stand-ins below `dir`, at most `depth` folders down.
fn stand_ins_below(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, Marker)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let p = e.path();
        if !p.is_dir() {
            continue;
        }
        match read_marker(&p.join(MARKER)) {
            Some(m) => out.push((p, m)),
            None if depth > 1 => stand_ins_below(&p, depth - 1, out),
            None => {}
        }
    }
}

/// A folder name for the last part of a folder on a machine.
fn folder_name(path: &str) -> String {
    let last = path.split('/').rfind(|s| !s.is_empty() && *s != "~").unwrap_or("home");
    let name: String = last.chars().map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ') { c } else { '_' }).collect();
    match name.trim_matches(['.', ' ']) {
        "" => "folder".to_string(),
        n => n.to_string(),
    }
}

/// The stand-in for folder `path` on `machine`, made with its marker the
/// first time (one per machine and folder). It opens as a workspace.
pub fn stand_in(base: &Path, machine: &Machine, path: &str) -> anyhow::Result<PathBuf> {
    let path = path.trim();
    if path.is_empty() {
        anyhow::bail!("type the folder on {} to open", machine.label);
    }
    if !path.starts_with(['/', '~']) {
        anyhow::bail!("a folder on {} starts with / or ~", machine.label);
    }
    let home = base.join(&machine.id);
    let same = |m: &Marker| m.machine == machine.id && m.path.trim_end_matches('/') == path.trim_end_matches('/');
    // Earlier stand-ins sat one folder deeper; both are found.
    let mut known = vec![];
    stand_ins_below(&home, 2, &mut known);
    if let Some((dir, _)) = known.into_iter().find(|(_, m)| same(m)) {
        return Ok(dir);
    }
    let name = folder_name(path);
    let root = std::iter::once(name.clone())
        .chain((2..).map(|n| format!("{name}-{n}")))
        .map(|n| home.join(n))
        .find(|p| !p.exists())
        .unwrap_or_else(|| home.join(&name));
    std::fs::create_dir_all(root.join(".cosmo"))?;
    crate::store::write_json(&root.join(MARKER), &Marker { machine: machine.id.clone(), path: path.to_string() })?;
    bump();
    Ok(root)
}

/// The shell of a new terminal in `cwd` when `cwd` is on a machine.
pub fn shell_command(cwd: &Path) -> Option<(String, Vec<String>)> {
    match place_of(cwd)? {
        Place::Wsl { distro, path } => Some(wsl::shell_argv(&distro, &path)),
        Place::Ssh { machine, path } => {
            ssh::forwards::ensure_saved(&machine);
            Some(ssh::shell_argv(&machine, &path))
        }
    }
}

/// Parts of variable names that mark a secret.
const SECRET_PARTS: &[&str] = &["KEY", "TOKEN", "SECRET", "PASS", "AUTH", "CRED", "COOKIE", "PRIVATE"];

/// The launch variables that go along to the machine: settings the agent
/// reads, never anything whose name looks like a credential (secrets are
/// not sent to other machines).
pub fn passable_env(env: &[(String, String)]) -> Vec<(String, String)> {
    let secret = |name: &str| {
        let upper = name.to_ascii_uppercase();
        SECRET_PARTS.iter().any(|p| upper.contains(p))
    };
    env.iter().filter(|(k, _)| !secret(k)).cloned().collect()
}

/// The program to run on the machine: a Windows path or launcher
/// (`C:\…\claude.cmd`) becomes its bare name (`claude`).
pub fn remote_program(program: &str) -> String {
    let file = program.rsplit(['\\', '/']).next().unwrap_or(program);
    let windows_ext = [".exe", ".cmd", ".bat", ".ps1"];
    match file.rfind('.') {
        Some(dot) if windows_ext.iter().any(|e| file[dot..].eq_ignore_ascii_case(e)) => file[..dot].to_string(),
        _ => file.to_string(),
    }
}

/// An agent's launch when `cwd` is on a machine: its command line, run
/// there through the user's login shell.
pub fn agent_command(cwd: &Path, program: &str, args: &[String], env: &[(String, String)]) -> Option<(String, Vec<String>)> {
    let place = place_of(cwd)?;
    let line = ssh::command_line(&remote_program(program), args, &passable_env(env));
    match place {
        Place::Wsl { distro, path } => Some(wsl::exec_argv(&distro, &path, &line)),
        Place::Ssh { machine, path } => {
            ssh::forwards::ensure_saved(&machine);
            Some(ssh::exec_argv(&machine, &path, &line))
        }
    }
}

/// The machine to name beside a workspace (`None`: this computer), kept per
/// root until the machines change.
pub fn badge_of(root: &Path) -> Option<String> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    struct Cache {
        generation: u64,
        labels: HashMap<PathBuf, Option<String>>,
    }
    static CACHE: Mutex<Option<Cache>> = Mutex::new(None);
    let now = generation();
    let mut guard = CACHE.lock().ok()?;
    let cache = guard.get_or_insert_with(|| Cache { generation: now, labels: HashMap::new() });
    if cache.generation != now {
        *cache = Cache { generation: now, labels: HashMap::new() };
    }
    if let Some(known) = cache.labels.get(root) {
        return known.clone();
    }
    let label = place_of(root).map(|p| p.label());
    cache.labels.insert(root.to_path_buf(), label.clone());
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stand_ins_map_onto_the_machine() {
        let d = std::env::temp_dir().join(format!("cosmo-remote-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = MachineStore::at(&d.join("machines.json"));
        let m = store.add_ssh("dev@build:2222", Some("build"), &[]).unwrap();
        let base = d.join("remote");
        assert!(stand_in(&base, &m, "srv/app").is_err());
        assert!(stand_in(&base, &m, "  ").is_err());
        let root = stand_in(&base, &m, "/srv/web app/").unwrap();
        assert_eq!(root, base.join(&m.id).join("web app"));
        assert_eq!(stand_in(&base, &m, "/srv/web app").unwrap(), root, "the same folder is the same stand-in");
        let other = stand_in(&base, &m, "/opt/web app").unwrap();
        assert_eq!(other, base.join(&m.id).join("web app-2"));
        assert_eq!(stand_in(&base, &m, "~").unwrap().file_name().unwrap(), "home");

        let sub = root.join("api").join("src");
        std::fs::create_dir_all(&sub).unwrap();
        assert_eq!(place_of_in(&sub, &store), Some(Place::Ssh { machine: store.find(&m.id).unwrap(), path: "/srv/web app/api/src".into() }));
        assert_eq!(place_of_in(&root, &store).map(|p| p.path().to_string()), Some("/srv/web app".into()));
        assert_eq!(place_of_in(&d, &store), None);
        store.set_enabled(&m.id, false).unwrap();
        assert_eq!(place_of_in(&root, &store), None, "a machine not in use makes it local");

        // A stand-in of the earlier layout (one level deeper, `path` key) still works.
        store.set_enabled(&m.id, true).unwrap();
        let old = base.join(&m.id).join("1").join("legacy");
        std::fs::create_dir_all(old.join(".cosmo")).unwrap();
        std::fs::write(old.join(MARKER), format!(r#"{{"machine": "{}", "path": "/legacy"}}"#, m.id)).unwrap();
        assert_eq!(place_of_in(&old, &store).map(|p| p.path().to_string()), Some("/legacy".into()));
        assert_eq!(stand_in(&base, &m, "/legacy/").unwrap(), old);

        let share = Path::new(r"\\wsl.localhost\Ubuntu\home\me\proj");
        assert_eq!(place_of_in(share, &store), None, "until the distro is a machine");
        store.add_wsl("Ubuntu", None).unwrap();
        assert_eq!(place_of_in(share, &store), Some(Place::Wsl { distro: "Ubuntu".into(), path: "/home/me/proj".into() }));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn what_goes_to_the_machine() {
        assert_eq!(remote_program(r"C:\Users\me\AppData\Roaming\npm\claude.CMD"), "claude");
        assert_eq!(remote_program("/usr/local/bin/codex"), "codex");
        assert_eq!(remote_program("tool.v2"), "tool.v2");
        assert_eq!(remote_program("opencode"), "opencode");
        let env: Vec<(String, String)> = [("OPENAI_API_KEY", "s"), ("GH_TOKEN", "t"), ("DB_PASSWORD", "p"), ("CLAUDE_CODE_MODEL", "opus"), ("COSMO_RUN_ID", "r1"), ("PATH_EXTRA", "x")]
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        let kept: Vec<String> = passable_env(&env).into_iter().map(|(k, _)| k).collect();
        assert_eq!(kept, ["CLAUDE_CODE_MODEL", "COSMO_RUN_ID", "PATH_EXTRA"]);
        assert_eq!(join_posix("~", Path::new("a/b")), "~/a/b");
        assert_eq!(join_posix("/srv/", Path::new("")), "/srv");
        assert_eq!(join_posix("/", Path::new("")), "/");
        assert_eq!(join_posix("/", Path::new("x")), "/x");
        assert_eq!(folder_name("/srv/a:b/"), "a_b");
        assert_eq!(folder_name("~/.."), "folder");
        assert!(is_within(Path::new("/a/b/c"), Path::new("/a/b")) && !is_within(Path::new("/a/bc"), Path::new("/a/b")));
    }
}
