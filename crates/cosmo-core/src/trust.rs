//! Agent folder trust, recorded before an agent starts.
//!
//! Most agent CLIs open with a "do you trust this folder?" menu the first
//! time they run somewhere. If Cosmo typed a message into that menu it would
//! be taken as the answer (often "no, exit"), so for folders of workspaces
//! the user trusted in Cosmo ([`crate::config::workspace_trust`]) the
//! agent's own trust record is written up front, in the place and form the
//! agent documents.
//!
//! The agents' files are theirs, so every write is cautious: a file that
//! does not parse or has another shape is left alone; nothing is written
//! when the folder is trusted already; the first time Cosmo changes an
//! existing file a copy of it is kept as `<file>.cosmo-backup`; files are
//! replaced atomically, through symlinks, keeping their permissions; a
//! file someone else changed meanwhile is not overwritten; Claude's config
//! is written only under Claude's own lock and never created; Codex's TOML
//! is edited in place. A home folder, a drive or a root is never trusted in
//! advance for agents whose trust covers subfolders. Whenever trust cannot
//! be written the agent asks by itself.

use crate::providers::TrustPreset;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

/// The result of one trust write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Trust was recorded.
    Granted,
    /// The folder was trusted already; nothing written.
    Unchanged,
    /// The agent's settings do not exist yet; the agent will ask.
    MissingConfig,
    /// Someone else is writing the file right now.
    Locked,
    /// The file cannot be read or has an unexpected shape; left alone.
    Unreadable,
    /// A root, a home or a folder above a home.
    TooBroad,
    /// The user has not trusted this workspace in Cosmo.
    NotTrusted,
}

/// The environment variables the agent will see.
#[derive(Clone, Debug, Default)]
pub struct TrustEnv {
    set: HashMap<String, String>,
    inherit: bool,
}

impl TrustEnv {
    /// `launch` on top of this process's environment.
    pub fn for_launch(launch: &[(String, String)]) -> TrustEnv {
        TrustEnv { set: launch.iter().cloned().collect(), inherit: true }
    }

    /// Exactly these variables, nothing inherited (tests).
    pub fn only(vars: &[(&str, &Path)]) -> TrustEnv {
        TrustEnv { set: vars.iter().map(|(k, p)| (k.to_string(), p.display().to_string())).collect(), inherit: false }
    }

    fn var(&self, name: &str) -> Option<String> {
        let value = match self.set.get(name) {
            Some(v) => Some(v.clone()),
            None if self.inherit => std::env::var(name).ok(),
            None => None,
        };
        value.filter(|v| !v.trim().is_empty())
    }

    fn var_path(&self, name: &str) -> Option<PathBuf> {
        self.var(name).map(PathBuf::from)
    }

    /// The folder `~` stands for in the agent: the one set for it, else
    /// the user's ([`crate::home`], which a test run moves).
    fn home(&self) -> Option<PathBuf> {
        let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        if let Some(v) = self.set.get(key).filter(|v| !v.trim().is_empty()) {
            return Some(PathBuf::from(v));
        }
        if !self.inherit {
            return None;
        }
        if crate::home::is_redirected() { crate::home::dir() } else { self.var_path(key).or_else(crate::home::dir) }
    }

    /// Every folder that might be the user's home.
    fn all_homes(&self) -> Vec<PathBuf> {
        let mut out: Vec<PathBuf> = ["HOME", "USERPROFILE"].iter().filter_map(|k| self.var_path(k)).collect();
        if self.inherit {
            out.extend(crate::home::dir());
            out.extend(dirs::home_dir());
        }
        out
    }
}

/// Record `preset`'s trust for `folder`, the folder the agent starts in.
pub fn grant(preset: TrustPreset, folder: &Path, env: &TrustEnv) -> Outcome {
    use TrustPreset as P;
    let guarded = matches!(preset, P::Claude | P::Copilot | P::Qoder | P::QoderCn | P::QwenCode | P::Kimi);
    if guarded && too_broad(folder, &env.all_homes()) {
        return Outcome::TooBroad;
    }
    let Some(home) = env.home() else { return Outcome::MissingConfig };
    let real = real_path(folder);
    let trust_list = |file: PathBuf, keys: &[&str]| add_to_trust_list(&file, keys, &real);
    match preset {
        P::Claude => claude::grant(&claude_config_file(env, &home), &claude::places(folder, &env.all_homes())),
        P::Codex => codex::grant(&codex_config_file(env, &home), &real),
        P::Cursor => cursor_marker(&home, &real),
        P::Copilot => {
            let base = env.var_path("COPILOT_HOME").filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".copilot"));
            trust_list(base.join("config.json"), &["trustedFolders"])
        }
        P::Qoder => trust_list(home.join(".qoder").join("settings.json"), &["permissions", "trustDirectories"]),
        P::QoderCn => trust_list(home.join(".qoder-cn").join("settings.json"), &["permissions", "trustDirectories"]),
        P::QwenCode => trust_list(qwen_dir(env, &home).join("settings.json"), &["permissions", "trustDirectories"]),
        P::Antigravity => trust_list(home.join(".gemini").join("antigravity-cli").join("settings.json"), &["trustedWorkspaces"]),
        P::Kimi => {
            let kimi_home = env.var_path("KIMI_CODE_HOME").unwrap_or_else(|| home.join(".kimi-code"));
            // Kimi uses its working folder as is on Windows, resolved elsewhere.
            kimi_marker(&kimi_home, &if cfg!(windows) { lexical(folder) } else { real })
        }
    }
}

/// Is `folder` inside a workspace the user trusted (directly, or as a
/// linked worktree of a trusted repository)?
pub fn user_trusts(folder: &Path) -> bool {
    crate::config::workspace_trust::covers(folder, &repository_places(folder))
}

/// [`grant`] for a folder the user trusts, waited for at most `limit` on a
/// helper thread (`None`: no answer in time). Otherwise `NotTrusted`.
pub fn grant_within(preset: TrustPreset, folder: &Path, env: &TrustEnv, limit: Duration) -> Option<Outcome> {
    if !user_trusts(folder) {
        return Some(Outcome::NotTrusted);
    }
    let (done, answer) = std::sync::mpsc::sync_channel(1);
    let (folder, env) = (folder.to_owned(), env.clone());
    std::thread::spawn(move || done.send(grant(preset, &folder, &env)));
    answer.recv_timeout(limit).ok()
}

/// How long an agent's start waits for its trust write.
pub fn deadline(preset: TrustPreset) -> Duration {
    match preset {
        // Codex's file is also written by hook installs, which queue up.
        TrustPreset::Codex => Duration::from_secs(20),
        _ => Duration::from_millis(1500),
    }
}

/// A log line about a trust write.
pub fn describe(preset: TrustPreset, outcome: Option<Outcome>, started: Instant) -> String {
    match outcome {
        None => format!("workspace trust ({preset:?}): no answer in time; the agent will ask"),
        Some(o) => format!("workspace trust ({preset:?}): {o:?} in {} ms", started.elapsed().as_millis()),
    }
}

// ---- path forms --------------------------------------------------------------

/// Drop Windows' `\\?\` (and `\\?\UNC\`) prefix.
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{unc}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Absolute, with `.` and `..` resolved by name.
fn lexical(path: &Path) -> PathBuf {
    let base = if path.is_absolute() { PathBuf::new() } else { std::env::current_dir().unwrap_or_default() };
    let mut out = base;
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// The real path when it exists, else [`lexical`].
fn real_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).map(|p| plain(&p)).unwrap_or_else(|_| lexical(path))
}

/// A form for comparing paths: `/` separators, Windows drive and UNC paths
/// lower-cased, no trailing separator (except on a drive root).
fn comparable(path: &Path) -> String {
    let mut s = plain(path).to_string_lossy().replace('\\', "/");
    if s.as_bytes().get(1) == Some(&b':') || s.starts_with("//") {
        s = s.to_lowercase();
    }
    while s.len() > 1 && s.ends_with('/') && !s.ends_with(":/") {
        s.pop();
    }
    s
}

fn is_root(form: &str) -> bool {
    let drive = form.as_bytes().get(1) == Some(&b':') && form.len() <= 3;
    let share = form.strip_prefix("//").is_some_and(|rest| rest.split('/').filter(|p| !p.is_empty()).count() <= 2);
    form == "/" || drive || share
}

/// A root, a home, or a folder containing a home.
fn too_broad(folder: &Path, homes: &[PathBuf]) -> bool {
    let home_forms: Vec<String> = homes.iter().flat_map(|h| [comparable(h), comparable(&real_path(h))]).collect();
    [folder.to_path_buf(), lexical(folder), real_path(folder)].iter().map(|f| comparable(f)).any(|form| {
        let prefix = format!("{}/", form.trim_end_matches('/'));
        is_root(&form) || home_forms.iter().any(|h| *h == form || h.starts_with(&prefix))
    })
}

/// The repository around `folder`: the nearest folder with a `.git`, and
/// for a linked worktree (`.git` is a file) its main repository.
fn repository_places(folder: &Path) -> Vec<PathBuf> {
    let Some(top) = folder.ancestors().find(|dir| dir.join(".git").exists()) else { return Vec::new() };
    let mut places = vec![top.to_path_buf()];
    if let Some(main) = main_repository(&top.join(".git"))
        && places.iter().all(|p| real_path(p) != real_path(&main))
    {
        places.push(main);
    }
    places
}

/// `.git` file → `gitdir:` → `commondir` → the folder holding that `.git`.
///
/// Anyone can write a `.git` file naming some other repository, so the
/// main repository only counts when the link is real both ways, as `git
/// worktree add` leaves it: the gitdir lies in `<main>/.git/worktrees/`
/// and its own `gitdir` file points back at this `.git`. Otherwise a
/// folder could borrow a trusted repository's trust.
pub(crate) fn main_repository(dot_git: &Path) -> Option<PathBuf> {
    if !dot_git.symlink_metadata().ok()?.is_file() {
        return None;
    }
    let pointer = std::fs::read_to_string(dot_git).ok()?;
    let named = pointer.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
    let gitdir = std::fs::canonicalize(dot_git.parent()?.join(named)).ok()?;
    let common = std::fs::canonicalize(gitdir.join(std::fs::read_to_string(gitdir.join("commondir")).ok()?.trim())).ok()?;
    if common.file_name()? != ".git" || !gitdir.starts_with(common.join("worktrees")) {
        return None;
    }
    // Git writes the back-pointer absolute, or relative to the gitdir
    // (`worktree.useRelativePaths`); `join` handles both.
    let back = std::fs::read_to_string(gitdir.join("gitdir")).ok()?;
    let back = std::fs::canonicalize(gitdir.join(back.trim())).ok()?;
    (back == std::fs::canonicalize(dot_git).ok()?).then(|| common.parent().map(plain)).flatten()
}

// ---- careful file access -----------------------------------------------------

/// Where a settings file really is.
pub(crate) enum Located {
    /// An existing regular file (a symlink's target).
    At(PathBuf),
    Absent,
    Broken,
}

pub(crate) fn locate(path: &Path) -> Located {
    let link = match std::fs::symlink_metadata(path) {
        Ok(m) => m.file_type().is_symlink(),
        Err(e) if e.kind() == ErrorKind::NotFound => return Located::Absent,
        Err(_) => return Located::Broken,
    };
    let target = if link {
        match std::fs::canonicalize(path) {
            Ok(t) => t,
            Err(e) if e.kind() == ErrorKind::NotFound => return Located::Absent,
            Err(_) => return Located::Broken,
        }
    } else {
        path.to_path_buf()
    };
    if std::fs::metadata(&target).is_ok_and(|m| m.is_file()) { Located::At(target) } else { Located::Broken }
}

/// The bytes and their text (byte-order mark removed). `Ok(None)`: no file.
fn read_utf8(path: &Path) -> Result<Option<(Vec<u8>, String)>, ()> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let text = std::str::from_utf8(&bytes).map_err(drop)?;
            let text = text.strip_prefix('\u{feff}').unwrap_or(text).to_string();
            Ok(Some((bytes, text)))
        }
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => Ok(None),
        Err(_) => Err(()),
    }
}

/// A file's original bytes and its JSON object.
type RawObject = (Vec<u8>, Map<String, Value>);

/// A JSON object file: `Ok(None)` when absent.
fn read_object(path: &Path) -> Result<Option<RawObject>, Outcome> {
    match read_utf8(path) {
        Ok(Some((raw, text))) => match serde_json::from_str(&text) {
            Ok(Value::Object(map)) => Ok(Some((raw, map))),
            _ => Err(Outcome::Unreadable),
        },
        Ok(None) => Ok(None),
        Err(()) => Err(Outcome::Unreadable),
    }
}

/// Two-space JSON and a final newline.
fn json_bytes(value: &Value) -> Vec<u8> {
    let mut out = serde_json::to_vec_pretty(value).unwrap_or_default();
    out.push(b'\n');
    out
}

/// `<file>.cosmo-backup`, the agent's file as it was before Cosmo's first
/// change to it.
pub fn backup_path(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(".cosmo-backup");
    name.into()
}

/// Keep a copy of `file` unless one exists. Owner-only on Unix (configs may
/// hold credentials).
pub(crate) fn keep_original(file: &Path) -> std::io::Result<()> {
    use std::io::Write;
    let copy = backup_path(file);
    if copy.exists() {
        return Ok(());
    }
    let original = match std::fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut out = match options.open(&copy) {
        Ok(f) => f,
        Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(()),
        Err(e) => return Err(e),
    };
    out.write_all(&original).and_then(|()| out.sync_all()).inspect_err(|_| {
        let _ = std::fs::remove_file(&copy);
    })
}

#[cfg(unix)]
fn set_file_mode(file: &std::fs::File, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    file.set_permissions(std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_file_mode(_: &std::fs::File, _: u32) -> std::io::Result<()> {
    Ok(())
}

/// Atomically put `bytes` at `target` (temp file beside it, renamed over
/// it). With `unchanged_from`, only if the target still holds exactly
/// those bytes: `Ok(false)` when it does not. A new file gets `mode`.
pub(crate) fn swap_in(target: &Path, bytes: &[u8], unchanged_from: Option<&[u8]>, mode: u32) -> std::io::Result<bool> {
    use std::io::Write;
    let stem = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let temp = target.with_file_name(format!(".{stem}.{}.cosmo-tmp", crate::session::new_uuid()));
    let attempt = || -> std::io::Result<bool> {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&temp)?;
        match std::fs::metadata(target) {
            Ok(existing) => f.set_permissions(existing.permissions())?,
            Err(_) => set_file_mode(&f, mode)?,
        }
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        if let Some(before) = unchanged_from
            && std::fs::read(target).ok().as_deref() != Some(before)
        {
            return Ok(false);
        }
        keep_original(target)?;
        // Windows may briefly refuse while another process has it open.
        let mut waited = 0;
        loop {
            match std::fs::rename(&temp, target) {
                Ok(()) => return Ok(true),
                Err(e) if waited >= 200 => return Err(e),
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(10));
                    waited += 10;
                }
            }
        }
    };
    let result = attempt();
    let _ = std::fs::remove_file(&temp);
    result
}

/// A brand-new file with its folders.
fn create_marker(file: &Path, bytes: &[u8], mode: u32) -> Outcome {
    let made = file.parent().map(std::fs::create_dir_all);
    match made {
        Some(Ok(())) if swap_in(file, bytes, None, mode).is_ok() => Outcome::Granted,
        _ => Outcome::Unreadable,
    }
}

// ---- Claude Code ------------------------------------------------------------

/// Claude's global config file: the legacy `.config.json` in
/// `$CLAUDE_CONFIG_DIR` (or `~/.claude`) when present, else `.claude.json`
/// (`.claude-custom-oauth.json` with a custom OAuth URL) in
/// `$CLAUDE_CONFIG_DIR` or the home folder.
pub fn claude_config_file(env: &TrustEnv, home: &Path) -> PathBuf {
    let custom_dir = env.var_path("CLAUDE_CONFIG_DIR");
    let legacy = custom_dir.as_deref().map_or_else(|| home.join(".claude"), Path::to_path_buf).join(".config.json");
    if legacy.exists() {
        return legacy;
    }
    let name = if env.var("CLAUDE_CODE_CUSTOM_OAUTH_URL").is_some() { ".claude-custom-oauth.json" } else { ".claude.json" };
    custom_dir.unwrap_or_else(|| home.to_path_buf()).join(name)
}

/// How Claude names a folder under `projects`: its absolute path, with `/`
/// separators on Windows.
pub fn claude_trust_key(path: &Path) -> String {
    let text = lexical(&plain(path)).to_string_lossy().into_owned();
    if cfg!(windows) { text.replace('\\', "/") } else { text }
}

mod claude {
    use super::*;

    const FLAG: &str = "hasTrustDialogAccepted";

    /// The places Claude checks, each as the keys it may be stored under
    /// (as given and resolved): the folder, then its repository's top level
    /// and a worktree's main repository (Claude trusts whole repositories),
    /// leaving out places too broad to trust.
    pub(super) fn places(folder: &Path, homes: &[PathBuf]) -> Vec<Vec<String>> {
        let keys = |p: &Path| {
            let (given, resolved) = (claude_trust_key(p), claude_trust_key(&real_path(p)));
            if given == resolved { vec![given] } else { vec![given, resolved] }
        };
        let mut out = vec![keys(folder)];
        for place in repository_places(&real_path(folder)).into_iter().filter(|p| !too_broad(p, homes)) {
            let k = keys(&place);
            if !out.iter().flatten().any(|existing| k.contains(existing)) {
                out.push(k);
            }
        }
        out
    }

    /// The config with every untrusted place marked; `Ok(None)` when all
    /// are trusted, `Err` when `projects` is not an object.
    pub(super) fn marked(config: &Map<String, Value>, places: &[Vec<String>]) -> Result<Option<Map<String, Value>>, ()> {
        let mut projects = match config.get("projects") {
            Some(Value::Object(p)) => p.clone(),
            Some(_) => return Err(()),
            None => Map::new(),
        };
        let accepted = |key: &String| projects.get(key).and_then(|p| p.get(FLAG)).and_then(Value::as_bool) == Some(true);
        let todo: Vec<String> = places.iter().filter(|keys| !keys.iter().any(accepted)).flatten().cloned().collect();
        if todo.is_empty() {
            return Ok(None);
        }
        for key in todo {
            match projects.get_mut(&key) {
                Some(Value::Object(entry)) => {
                    entry.insert(FLAG.into(), Value::Bool(true));
                }
                _ => {
                    projects.insert(key, json!({ FLAG: true }));
                }
            }
        }
        let mut out = config.clone();
        out.insert("projects".into(), Value::Object(projects));
        Ok(Some(out))
    }

    /// Claude's own lock on its config: a `<config>.lock` folder. A held lock
    /// is respected, never broken.
    struct Lock(PathBuf);

    impl Lock {
        fn acquire(config: &Path) -> Option<Lock> {
            let mut name = config.as_os_str().to_os_string();
            name.push(".lock");
            let dir = PathBuf::from(name);
            for pause in [50u64, 100, 200, 250] {
                if std::fs::create_dir(&dir).is_ok() {
                    return Some(Lock(dir));
                }
                std::thread::sleep(Duration::from_millis(pause));
            }
            std::fs::create_dir(&dir).ok().map(|()| Lock(dir))
        }
    }

    impl Drop for Lock {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir(&self.0);
        }
    }

    fn load(file: &Path) -> Result<(PathBuf, Map<String, Value>), Outcome> {
        let real = match locate(file) {
            Located::At(p) => p,
            Located::Absent => return Err(Outcome::MissingConfig),
            Located::Broken => return Err(Outcome::Unreadable),
        };
        match read_object(&real)? {
            Some((_, map)) => Ok((real, map)),
            None => Err(Outcome::MissingConfig),
        }
    }

    pub(super) fn grant(file: &Path, places: &[Vec<String>]) -> Outcome {
        static ONE_WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _turn = ONE_WRITER.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        // A first look without the lock: most starts need no write at all.
        let first_real = match load(file).and_then(|(real, map)| marked(&map, places).map(|m| (real, m)).map_err(|()| Outcome::Unreadable)) {
            Err(o) => return o,
            Ok((_, None)) => return Outcome::Unchanged,
            Ok((real, Some(_))) => real,
        };
        let Some(_lock) = Lock::acquire(file) else { return Outcome::Locked };
        let (real, map) = match load(file) {
            Ok(found) => found,
            Err(o) => return o,
        };
        if first_real != real {
            return Outcome::Unreadable;
        }
        match marked(&map, places) {
            Err(()) => Outcome::Unreadable,
            Ok(None) => Outcome::Unchanged,
            Ok(Some(next)) => match swap_in(&real, &json_bytes(&Value::Object(next)), None, 0o600) {
                Ok(_) => Outcome::Granted,
                Err(_) => Outcome::Unreadable,
            },
        }
    }
}

// ---- Codex ----------------------------------------------------------------------

/// Codex's `config.toml`: in `$CODEX_HOME`, else `~/.codex`.
pub fn codex_config_file(env: &TrustEnv, home: &Path) -> PathBuf {
    env.var_path("CODEX_HOME").unwrap_or_else(|| home.join(".codex")).join("config.toml")
}

mod codex {
    use super::*;
    use toml_edit::{DocumentMut, Item, Table, value};

    /// Windows paths match regardless of case and separator.
    fn same_project(a: &str, b: &str) -> bool {
        let fold = |s: &str| {
            let windows = s.contains('\\') || s.as_bytes().get(1) == Some(&b':');
            if windows { s.replace('\\', "/").to_lowercase() } else { s.to_string() }
        };
        fold(a) == fold(b)
    }

    /// `text` with the project trusted; the same text when it already was;
    /// `None` when the TOML does not parse or `projects` is not a table.
    pub(super) fn trusted_toml(text: &str, project: &str) -> Option<String> {
        let mut doc: DocumentMut = text.parse().ok()?;
        let inline = doc.get("projects").is_some_and(Item::is_inline_table);
        if doc.get("projects").is_none() {
            let mut t = Table::new();
            t.set_implicit(true);
            doc.insert("projects", Item::Table(t));
        }
        let projects = doc.get_mut("projects")?.as_table_like_mut()?;
        let existing = projects.iter().map(|(k, _)| k.to_string()).find(|k| same_project(k, project));
        if let Some(key) = existing {
            let entry = projects.get_mut(&key)?.as_table_like_mut()?;
            if entry.get("trust_level").and_then(Item::as_str) == Some("trusted") {
                return Some(text.to_string());
            }
            entry.insert("trust_level", value("trusted"));
        } else {
            let mut entry = Table::new();
            entry.insert("trust_level", value("trusted"));
            // A `[projects."…"]` table, or an inline entry in `projects = { … }`.
            let item = if inline { Item::Value(toml_edit::Value::InlineTable(entry.into_inline_table())) } else { Item::Table(entry) };
            projects.insert(project, item);
        }
        let out = doc.to_string();
        Some(if text.contains("\r\n") { out.replace("\r\n", "\n").replace('\n', "\r\n") } else { out })
    }

    pub(super) fn grant(file: &Path, project: &Path) -> Outcome {
        let project = project.to_string_lossy().into_owned();
        let target = match locate(file) {
            Located::At(p) => p,
            // A new config only where Codex has its folder.
            Located::Absent if file.parent().is_some_and(Path::is_dir) => file.to_path_buf(),
            Located::Absent => return Outcome::MissingConfig,
            Located::Broken => return Outcome::Unreadable,
        };
        for _ in 0..3 {
            let (before, text) = match read_utf8(&target) {
                Ok(Some((raw, text))) => (Some(raw), text),
                Ok(None) => (None, String::new()),
                Err(()) => return Outcome::Unreadable,
            };
            let Some(next) = trusted_toml(&text, &project) else { return Outcome::Unreadable };
            if before.is_some() && next == text {
                return Outcome::Unchanged;
            }
            let wrote = match &before {
                Some(raw) => swap_in(&target, next.as_bytes(), Some(raw), 0o600),
                None => create_only(&target, next.as_bytes()),
            };
            match wrote {
                Ok(true) => return Outcome::Granted,
                Ok(false) => continue, // changed under us: redo on the new text
                Err(_) => return Outcome::Unreadable,
            }
        }
        Outcome::Locked
    }

    /// Write a file that must not exist yet (`Ok(false)` if it appeared).
    fn create_only(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
        use std::io::Write;
        match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
            Ok(mut f) => f.write_all(bytes).map(|()| true),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(e),
        }
    }
}

// ---- trust lists in JSON settings -------------------------------------------

/// Qwen Code's settings folder: `QWEN_CONFIG_DIR`, `QWEN_CLI_HOME/.qwen`,
/// `QWEN_HOME`, else `~/.qwen` (a leading `~` means the home folder).
fn qwen_dir(env: &TrustEnv, home: &Path) -> PathBuf {
    let expand = |v: String| match v.strip_prefix('~') {
        Some(rest) => home.join(rest.trim_start_matches(['/', '\\'])),
        None => PathBuf::from(v),
    };
    if let Some(d) = env.var("QWEN_CONFIG_DIR") {
        return expand(d);
    }
    if let Some(d) = env.var("QWEN_CLI_HOME") {
        return expand(d).join(".qwen");
    }
    env.var("QWEN_HOME").map(expand).unwrap_or_else(|| home.join(".qwen"))
}

/// Append `folder` to the string list at `keys` (`a.b.list`) in a JSON
/// settings file, creating the file when missing.
fn add_to_trust_list(file: &Path, keys: &[&str], folder: &Path) -> Outcome {
    let (target, before, mut root) = match locate(file) {
        Located::At(p) => match read_object(&p) {
            Ok(Some((raw, map))) => (p, Some(raw), map),
            Ok(None) => return Outcome::MissingConfig,
            Err(o) => return o,
        },
        Located::Absent => (file.to_path_buf(), None, Map::new()),
        Located::Broken => return Outcome::Unreadable,
    };
    let Some((list_key, parents)) = keys.split_last() else { return Outcome::Unreadable };
    let mut node = &mut root;
    for key in parents {
        match node.entry(*key).or_insert_with(|| Value::Object(Map::new())) {
            Value::Object(child) => node = child,
            _ => return Outcome::Unreadable,
        }
    }
    let Value::Array(list) = node.entry(*list_key).or_insert_with(|| Value::Array(Vec::new())) else { return Outcome::Unreadable };
    let wanted = comparable(folder);
    let listed = list.iter().filter_map(Value::as_str).any(|s| comparable(Path::new(s)) == wanted || comparable(&real_path(Path::new(s))) == wanted);
    if listed {
        return Outcome::Unchanged;
    }
    list.retain(Value::is_string);
    list.push(Value::String(folder.to_string_lossy().into_owned()));
    if before.is_none() && target.parent().is_some_and(|d| std::fs::create_dir_all(d).is_err()) {
        return Outcome::Unreadable;
    }
    match swap_in(&target, &json_bytes(&Value::Object(root)), before.as_deref(), 0o600) {
        Ok(true) => Outcome::Granted,
        Ok(false) => Outcome::Locked,
        Err(_) => Outcome::Unreadable,
    }
}

// ---- marker files -------------------------------------------------------------

/// Cursor's folder name for a project: alphanumerics kept, every other run
/// of characters one `-`, none at the ends.
fn cursor_slug(path: &Path) -> String {
    let text = path.to_string_lossy();
    let words: Vec<&str> = text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    words.join("-")
}

/// `~/.cursor/projects/<slug>/.workspace-trusted`.
fn cursor_marker(home: &Path, folder: &Path) -> Outcome {
    let slug = cursor_slug(folder);
    if slug.is_empty() {
        return Outcome::Unchanged;
    }
    let marker = home.join(".cursor").join("projects").join(slug).join(".workspace-trusted");
    if marker.exists() {
        return Outcome::Unchanged;
    }
    let body = json!({ "trustedAt": utc_timestamp(crate::session::now_ms()), "workspacePath": folder.to_string_lossy() });
    create_marker(&marker, &json_bytes(&body), 0o644)
}

/// `<kimi home>/workspace-trust/<key>`.
fn kimi_marker(kimi_home: &Path, root: &Path) -> Outcome {
    let root = root.to_string_lossy().into_owned();
    let marker = kimi_home.join("workspace-trust").join(kimi_trust_key(&root));
    if marker.exists() {
        return Outcome::Unchanged;
    }
    let body = json!({ "root": root, "trustedAt": crate::session::now_ms() });
    create_marker(&marker, body.to_string().as_bytes(), 0o600)
}

/// Kimi's name for a trusted folder: `wd_<slug>_<12 hex digits>`, the slug
/// from the folder's last part and the digits from the SHA-256 of the
/// normalised path.
pub fn kimi_trust_key(root: &str) -> String {
    use sha2::{Digest, Sha256};
    let forward = root.replace('\\', "/");
    let bytes = forward.as_bytes();
    let windows = forward.starts_with("//") || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":/");
    let trimmed = forward.trim_end_matches('/');
    let normal = if windows { trimmed.to_lowercase() } else { trimmed.to_string() };
    let last = normal.rsplit('/').next().unwrap_or_default().to_lowercase();
    let allowed = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-');
    let dashed = last.split(|c: char| !allowed(c)).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let short: String = dashed.trim_matches('-').chars().take(40).collect();
    let slug = match short.trim_matches('-') {
        "" | "." | ".." => "workspace",
        s => s,
    };
    let digest = Sha256::digest(normal.as_bytes());
    let hex: String = digest[..6].iter().map(|b| format!("{b:02x}")).collect();
    format!("wd_{slug}_{hex}")
}

/// Unix milliseconds as `YYYY-MM-DDTHH:MM:SS.mmmZ`.
fn utc_timestamp(ms: i64) -> String {
    let ms = ms.max(0);
    let (mut days, day_ms) = (ms / 86_400_000, ms % 86_400_000);
    let mut year = 1970;
    let leap = |y: i64| (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    while days >= if leap(year) { 366 } else { 365 } {
        days -= if leap(year) { 366 } else { 365 };
        year += 1;
    }
    let lengths = [31, if leap(year) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut month = 0;
    while days >= lengths[month] {
        days -= lengths[month];
        month += 1;
    }
    let secs = day_ms / 1000;
    format!("{year:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z", month + 1, days + 1, secs / 3600, secs / 60 % 60, secs % 60, day_ms % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A temp folder standing in for every home and config folder.
    fn sandbox(name: &str) -> (PathBuf, TrustEnv) {
        let root = std::env::temp_dir().join(crate::model::new_id(name));
        let home = root.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let env = TrustEnv::only(&[("HOME", &home), ("USERPROFILE", &home), ("CLAUDE_CONFIG_DIR", &root.join("claude")), ("CODEX_HOME", &root.join("codex"))]);
        (root, env)
    }

    fn project(root: &Path) -> PathBuf {
        let p = root.join("work").join("repo");
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn read_json(path: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    /// Make `wt` a linked worktree of `repo`.
    fn link_worktree(repo: &Path, wt: &Path) {
        let gitdir = repo.join(".git").join("worktrees").join("wt");
        std::fs::create_dir_all(&gitdir).unwrap();
        std::fs::create_dir_all(wt).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        std::fs::write(gitdir.join("commondir"), "../..\n").unwrap();
        std::fs::write(gitdir.join("gitdir"), format!("{}\n", wt.join(".git").display())).unwrap();
    }

    #[test]
    fn a_fake_git_file_does_not_borrow_a_repositorys_trust() {
        let (root, _env) = sandbox("cosmo-trust-fake-wt");
        let repo = project(&root);
        let wt = root.join("work").join("wt");
        link_worktree(&repo, &wt);
        let main = Some(real_path(&repo));
        assert_eq!(main_repository(&wt.join(".git")), main, "a real worktree");

        // Another folder naming the same worktree folder: the back-pointer
        // names `wt`, not it.
        let fake = root.join("download");
        std::fs::create_dir_all(&fake).unwrap();
        let gitdir = repo.join(".git").join("worktrees").join("wt");
        std::fs::write(fake.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        assert_eq!(main_repository(&fake.join(".git")), None);
        assert_eq!(repository_places(&fake), vec![fake.clone()]);

        // A gitdir of its own whose `commondir` leads to the repository:
        // not inside the repository's `worktrees`.
        let own = fake.join("gd");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("commondir"), format!("{}\n", repo.join(".git").display())).unwrap();
        std::fs::write(own.join("gitdir"), format!("{}\n", fake.join(".git").display())).unwrap();
        std::fs::write(fake.join(".git"), "gitdir: gd\n").unwrap();
        assert_eq!(main_repository(&fake.join(".git")), None);

        // A relative back-pointer (`worktree.useRelativePaths`) still counts.
        std::fs::write(gitdir.join("gitdir"), "../../../../wt/.git\n").unwrap();
        assert_eq!(main_repository(&wt.join(".git")), main);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn claude_trust_covers_the_repository_and_a_worktrees_main_repo() {
        let (root, env) = sandbox("cosmo-trust-claude-repo");
        let repo = project(&root);
        let sub = repo.join("crates").join("app");
        std::fs::create_dir_all(&sub).unwrap();
        let wt = root.join("work").join("wt");
        link_worktree(&repo, &wt);
        let file = claude_config_file(&env, &env.home().unwrap());
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        // The subfolder was trusted before (older Claude asked per folder).
        std::fs::write(&file, json!({ "projects": { claude_trust_key(&sub): { FLAG_NAME: true } } }).to_string()).unwrap();
        assert_eq!(grant(TrustPreset::Claude, &sub, &env), Outcome::Granted);
        let after = read_json(&file);
        assert_eq!(after["projects"][claude_trust_key(&real_path(&repo))][FLAG_NAME], json!(true), "{after}");
        assert_eq!(grant(TrustPreset::Claude, &sub, &env), Outcome::Unchanged);
        let groups = claude::places(&wt, &env.all_homes());
        assert_eq!(groups.len(), 2, "{groups:?}");
        assert!(groups[1].contains(&claude_trust_key(&real_path(&repo))), "{groups:?}");
        std::fs::remove_dir_all(root).ok();
    }

    const FLAG_NAME: &str = "hasTrustDialogAccepted";

    #[test]
    fn claude_trust_is_added_keeping_everything_else() {
        let (root, env) = sandbox("cosmo-trust-claude");
        let folder = project(&root);
        let home = env.home().unwrap();
        let file = claude_config_file(&env, &home);
        assert_eq!(file, root.join("claude").join(".claude.json"));
        assert_eq!(grant(TrustPreset::Claude, &folder, &env), Outcome::MissingConfig);
        assert!(!file.exists(), "never created");

        let key = claude_trust_key(&folder);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let other = json!({ "numStartups": 7, "projects": { key.clone(): { "allowedTools": ["Bash"] }, "/elsewhere": { "x": 1 } }, "zeta": true });
        std::fs::write(&file, other.to_string()).unwrap();
        assert_eq!(grant(TrustPreset::Claude, &folder, &env), Outcome::Granted);
        let after = read_json(&file);
        assert_eq!(after["projects"][&key][FLAG_NAME], json!(true));
        assert_eq!(after["projects"][&key]["allowedTools"], json!(["Bash"]));
        assert_eq!(after["projects"]["/elsewhere"], json!({ "x": 1 }));
        assert_eq!(after.as_object().unwrap().keys().collect::<Vec<_>>(), ["numStartups", "projects", "zeta"], "key order kept");
        if cfg!(windows) {
            assert!(key.contains('/') && !key.contains('\\'), "{key}");
        }
        let stamp = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(grant(TrustPreset::Claude, &folder, &env), Outcome::Unchanged);
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), stamp, "nothing written");

        for text in ["{ not json", r#"{"projects": [1, 2]}"#, "[]"] {
            std::fs::write(&file, text).unwrap();
            assert_eq!(grant(TrustPreset::Claude, &folder, &env), Outcome::Unreadable);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        }

        std::fs::write(&file, "{}").unwrap();
        let lock = root.join("claude").join(".claude.json.lock");
        std::fs::create_dir(&lock).unwrap();
        assert_eq!(grant(TrustPreset::Claude, &folder, &env), Outcome::Locked);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{}");
        std::fs::remove_dir(&lock).unwrap();
        assert_eq!(grant(TrustPreset::Claude, &folder, &env), Outcome::Granted);
        assert!(!lock.exists(), "the lock is released");

        assert_eq!(grant(TrustPreset::Claude, &home, &env), Outcome::TooBroad);
        assert_eq!(grant(TrustPreset::Claude, &root, &env), Outcome::TooBroad);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn claude_legacy_and_custom_oauth_files() {
        let (root, env) = sandbox("cosmo-trust-claude-files");
        let home = env.home().unwrap();
        let oauth = TrustEnv::only(&[("USERPROFILE", &home), ("HOME", &home), ("CLAUDE_CODE_CUSTOM_OAUTH_URL", Path::new("https://example.test"))]);
        assert_eq!(claude_config_file(&oauth, &home), home.join(".claude-custom-oauth.json"));
        std::fs::create_dir_all(root.join("claude")).unwrap();
        std::fs::write(root.join("claude").join(".config.json"), "{}").unwrap();
        assert_eq!(claude_config_file(&env, &home), root.join("claude").join(".config.json"));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn nothing_is_pre_trusted_outside_trusted_workspaces() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let (root, env) = sandbox("cosmo-trust-gate");
        let repo = project(&root);
        let wt = root.join("elsewhere").join("wt");
        link_worktree(&repo, &wt);
        let file = claude_config_file(&env, &env.home().unwrap());
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "{}").unwrap();
        let wait = Duration::from_secs(5);
        assert_eq!(grant_within(TrustPreset::Claude, &repo, &env, wait), Some(Outcome::NotTrusted));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{}");
        assert!(!backup_path(&file).exists());
        crate::config::workspace_trust::set_trusted(&repo, true).unwrap();
        assert_eq!(grant_within(TrustPreset::Claude, &wt, &env, wait), Some(Outcome::Granted), "a worktree of a trusted repository");
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), "{}", "the first state is kept");
        crate::config::workspace_trust::set_trusted(&repo, false).unwrap();
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn codex_trust_edits_config_toml_in_place() {
        let (root, env) = sandbox("cosmo-trust-codex");
        let folder = project(&root);
        let file = codex_config_file(&env, &env.home().unwrap());
        assert!(file.starts_with(&root));
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::MissingConfig);
        assert!(!file.parent().unwrap().exists());

        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let original = "# my settings\r\nmodel = \"gpt-5\"   # pinned\r\n\r\n[mcp_servers.docs]\r\ncommand = \"docs\"\r\n";
        std::fs::write(&file, original).unwrap();
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::Granted);
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.starts_with(original), "the rest stays as it was:\n{text}");
        assert!(!text.replace("\r\n", "").contains('\n'), "line endings kept");
        let doc: toml_edit::DocumentMut = text.parse().unwrap();
        let real = real_path(&folder).to_string_lossy().to_string();
        assert_eq!(doc["projects"][real.as_str()]["trust_level"].as_str(), Some("trusted"), "{text}");
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::Unchanged);
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), original);

        let key = if cfg!(windows) { real.replace('\\', "/").to_uppercase() } else { real.clone() };
        let untrusted = format!("[projects.'{key}']\ntrust_level = \"untrusted\"\nnote = 1\n");
        std::fs::write(&file, &untrusted).unwrap();
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::Granted);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), untrusted.replace("untrusted", "trusted"));
        assert_eq!(std::fs::read_to_string(backup_path(&file)).unwrap(), original, "the first backup stays");

        std::fs::write(&file, "not = [valid").unwrap();
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::Unreadable);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "not = [valid");
        std::fs::write(&file, "projects = 3\n").unwrap();
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::Unreadable);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn codex_inline_projects_and_new_file() {
        let inline = codex::trusted_toml("projects = { \"/a\" = { trust_level = \"trusted\" } }\n", "/b").unwrap();
        let doc: toml_edit::DocumentMut = inline.parse().unwrap();
        assert_eq!(doc["projects"]["/b"]["trust_level"].as_str(), Some("trusted"), "{inline}");
        let fresh = codex::trusted_toml("", "/w").unwrap();
        assert!(fresh.contains("[projects.\"/w\"]") && fresh.contains("trust_level = \"trusted\""), "{fresh}");
        let (root, env) = sandbox("cosmo-trust-codex-new");
        let folder = project(&root);
        std::fs::create_dir_all(root.join("codex")).unwrap();
        assert_eq!(grant(TrustPreset::Codex, &folder, &env), Outcome::Granted, "created inside an existing Codex folder");
        assert!(!backup_path(&root.join("codex").join("config.toml")).exists());
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn list_presets_and_markers() {
        let (root, env) = sandbox("cosmo-trust-others");
        let folder = project(&root);
        let home = env.home().unwrap();
        let ag = home.join(".gemini").join("antigravity-cli").join("settings.json");
        assert_eq!(grant(TrustPreset::Antigravity, &folder, &env), Outcome::Granted);
        assert_eq!(grant(TrustPreset::Antigravity, &folder, &env), Outcome::Unchanged);
        std::fs::write(&ag, r#"{"theme":"dark","trustedWorkspaces":["/x", 4]}"#).unwrap();
        assert_eq!(grant(TrustPreset::Antigravity, &folder, &env), Outcome::Granted);
        let v = read_json(&ag);
        assert_eq!(v["theme"], json!("dark"));
        assert_eq!(v["trustedWorkspaces"].as_array().unwrap().len(), 2, "non-strings dropped: {v}");
        let q = home.join(".qoder").join("settings.json");
        std::fs::create_dir_all(q.parent().unwrap()).unwrap();
        std::fs::write(&q, "{ // mine\n}").unwrap();
        assert_eq!(grant(TrustPreset::Qoder, &folder, &env), Outcome::Unreadable);
        assert_eq!(std::fs::read_to_string(&q).unwrap(), "{ // mine\n}");
        std::fs::write(&q, r#"{"permissions": {"allow": ["x"]}}"#).unwrap();
        assert_eq!(grant(TrustPreset::Qoder, &folder, &env), Outcome::Granted);
        assert_eq!(read_json(&q)["permissions"]["allow"], json!(["x"]));
        assert_eq!(read_json(&q)["permissions"]["trustDirectories"].as_array().unwrap().len(), 1);
        assert_eq!(grant(TrustPreset::Copilot, &folder, &env), Outcome::Granted);
        assert_eq!(read_json(&home.join(".copilot").join("config.json"))["trustedFolders"].as_array().unwrap().len(), 1);
        assert_eq!(grant(TrustPreset::Cursor, &folder, &env), Outcome::Granted);
        assert_eq!(grant(TrustPreset::Cursor, &folder, &env), Outcome::Unchanged);
        assert_eq!(grant(TrustPreset::Kimi, &folder, &env), Outcome::Granted);
        assert_eq!(home.join(".kimi-code").join("workspace-trust").read_dir().unwrap().count(), 1);
        assert_eq!(grant(TrustPreset::Kimi, &home, &env), Outcome::TooBroad);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn qwen_folder_variables() {
        let home = PathBuf::from("/h");
        let env = |k: &str, v: &str| TrustEnv::only(&[(k, Path::new(v))]);
        assert_eq!(qwen_dir(&TrustEnv::only(&[]), &home), home.join(".qwen"));
        assert_eq!(qwen_dir(&env("QWEN_CONFIG_DIR", "~/cfg"), &home), home.join("cfg"));
        assert_eq!(qwen_dir(&env("QWEN_CLI_HOME", "/q"), &home), PathBuf::from("/q").join(".qwen"));
        assert_eq!(qwen_dir(&env("QWEN_HOME", "/qh"), &home), PathBuf::from("/qh"));
    }

    #[test]
    fn keys_slugs_and_times() {
        assert_eq!(cursor_slug(Path::new("/Users/me/my repo")), "Users-me-my-repo");
        assert_eq!(kimi_trust_key(r"C:\Work\My Repo\"), kimi_trust_key("c:/work/my repo"));
        assert!(kimi_trust_key("/srv/App").starts_with("wd_app_"));
        assert_eq!(kimi_trust_key("/srv/App").len(), "wd_app_".len() + 12);
        assert!(kimi_trust_key("/").starts_with("wd_workspace_"));
        assert!(too_broad(Path::new("/"), &[]));
        assert!(is_root("c:/") && is_root("//server/share") && !is_root("//server/share/x"));
        assert_eq!(utc_timestamp(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(utc_timestamp(951_782_400_123), "2000-02-29T00:00:00.123Z");
        assert_eq!(utc_timestamp(1_796_000_000_000), "2026-11-30T00:53:20.000Z");
    }
}
