//! Repository files that shape every new worktree:
//!
//! - `cosmo.yaml` — `scripts.setup`, `scripts.archive`,
//!   `setupAgentStartupPolicy`, `defaultTabs`, `worktree.sharedDirectories`.
//!   The file is all-or-nothing: a YAML error, a duplicate key or a size
//!   over 256 KiB makes Cosmo ignore it (and log why). Single text fields
//!   longer than 64 KiB are ignored.
//! - `.worktreeinclude` — literal git-ignored paths to copy, one per line.
//! - `conductor.json` — its `setup` / `archive` scripts as a fallback.
//!
//! `.cosmo/worktree.json` has the last word on scripts; lists from all
//! sources are combined. Shared directories are linked (junction on
//! Windows, symlink elsewhere), include entries copied.

use crate::git::WorktreeConfig;
use crate::yaml_lite::{self, Node};
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const FILE_LIMIT: usize = 256 * 1024;
const FIELD_LIMIT: usize = 64 * 1024;
const TAB_LIMIT: usize = 256;
const SHARED_LIMIT: usize = 100;
const INCLUDE_LIMIT: usize = 1000;
const BUDGET_ENTRIES: usize = 50_000;
const BUDGET_BYTES: u64 = 2 << 30;

/// A terminal tab every new worktree opens once (`defaultTabs`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct DefaultTab {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub command: String,
    /// `#RGB` or `#RRGGBB`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// The settings `cosmo.yaml` provides.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RepoSettings {
    pub setup: Option<String>,
    pub archive: Option<String>,
    pub wait_for_setup: bool,
    pub tabs: Vec<DefaultTab>,
    pub shared: Vec<String>,
}

fn too_large(text: &str, limit: usize) -> bool {
    text.len() > limit || text.encode_utf16().count() > limit
}

/// A nonblank, trimmed text value within the field limit.
fn text_value(node: Option<&Node>) -> Option<String> {
    node.and_then(Node::text).filter(|s| !too_large(s, FIELD_LIMIT)).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

fn is_hex_colour(value: &str) -> bool {
    value.strip_prefix('#').is_some_and(|h| matches!(h.len(), 3 | 6) && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Read the text of a `cosmo.yaml`. An error means the file is ignored.
pub fn parse_cosmo_yaml(text: &str) -> Result<RepoSettings> {
    if too_large(text, FILE_LIMIT) {
        bail!("cosmo.yaml is larger than 256 KiB");
    }
    let doc = yaml_lite::parse(text)?;
    if doc == Node::Null {
        return Ok(RepoSettings::default());
    }
    if !doc.is_map() {
        bail!("cosmo.yaml must be a mapping");
    }
    let scripts = doc.field("scripts").filter(|s| s.is_map());
    let tabs = doc.field("defaultTabs").and_then(Node::items).filter(|t| t.len() <= TAB_LIMIT).unwrap_or_default();
    let mut shared: Vec<String> = Vec::new();
    let dirs = doc.field("worktree").filter(|w| w.is_map()).and_then(|w| w.field("sharedDirectories")).and_then(Node::items).unwrap_or_default();
    for dir in dirs.iter().take(SHARED_LIMIT).filter_map(Node::text).filter_map(normalize_rel) {
        push_new(&mut shared, dir);
    }
    Ok(RepoSettings {
        setup: scripts.and_then(|s| text_value(s.field("setup"))),
        archive: scripts.and_then(|s| text_value(s.field("archive"))),
        wait_for_setup: doc.field("setupAgentStartupPolicy").and_then(Node::text).is_some_and(|p| p.trim() == "wait-for-setup"),
        tabs: tabs
            .iter()
            .filter(|t| t.is_map())
            .map(|t| DefaultTab { title: text_value(t.field("title")).unwrap_or_default(), command: text_value(t.field("command")).unwrap_or_default(), color: text_value(t.field("color")).filter(|c| is_hex_colour(c)) })
            .filter(|t| *t != DefaultTab::default())
            .collect(),
        shared,
    })
}

fn push_new(list: &mut Vec<String>, item: String) {
    if !list.contains(&item) {
        list.push(item);
    }
}

/// A path inside the repository in canonical form (`a/b`), or `None` for
/// anything that could leave the checkout or touch `.git`.
pub fn normalize_rel(path: &str) -> Option<String> {
    let unified = path.trim().replace('\\', "/");
    let mut rest = unified.as_str();
    while let Some(r) = rest.strip_prefix("./") {
        rest = r;
    }
    let rest = rest.trim_end_matches('/');
    let absolute = rest.starts_with('/') || rest.as_bytes().get(1) == Some(&b':');
    let bad_part = |p: &str| p.is_empty() || p == "." || p == ".." || p.eq_ignore_ascii_case(".git");
    (!rest.is_empty() && !absolute && !rest.split('/').any(bad_part)).then(|| rest.to_string())
}

/// The literal entries of a `.worktreeinclude` file.
pub fn parse_worktreeinclude(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let literal = text.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with(['#', '!']) && !l.contains(['*', '?']));
    for path in literal.filter_map(normalize_rel) {
        push_new(&mut out, path);
        if out.len() == INCLUDE_LIMIT {
            break;
        }
    }
    out
}

/// Read a settings file of the checkout when it exists and is small enough.
fn read_small(dir: &Path, name: &str) -> Result<Option<String>> {
    let path = dir.join(name);
    let Ok(meta) = std::fs::metadata(&path) else { return Ok(None) };
    if !meta.is_file() {
        return Ok(None);
    }
    if meta.len() > FILE_LIMIT as u64 {
        bail!("{name} is larger than 256 KiB");
    }
    Ok(Some(std::fs::read_to_string(&path)?))
}

/// `setup` and `archive` of a `conductor.json` (under `scripts` or at the top).
fn conductor_scripts(dir: &Path) -> (Option<String>, Option<String>) {
    let json: serde_json::Value = match read_small(dir, "conductor.json") {
        Ok(Some(text)) => serde_json::from_str(&text).unwrap_or_default(),
        _ => return (None, None),
    };
    let script = |name: &str| {
        let value = json.get("scripts").and_then(|s| s.get(name)).or_else(|| json.get(name))?;
        let s = value.as_str()?.trim();
        (!s.is_empty()).then(|| s.to_string())
    };
    (script("setup"), script("archive"))
}

/// The commands that run a multi-line script: one `set -e` shell script on
/// Unix; on Windows each non-comment line on its own.
pub fn script_commands(script: &str) -> Vec<String> {
    if !cfg!(windows) {
        return vec![format!("set -e\n{}", script.trim_end())];
    }
    let is_comment = |l: &str| l.starts_with("::") || l.starts_with('#') || l.to_ascii_lowercase().starts_with("rem ");
    script.lines().map(str::trim).filter(|l| !l.is_empty() && !is_comment(l)).map(String::from).collect()
}

/// Fold the repository's own files in `root` into the worktree settings.
pub fn merge_repo_files(cfg: &mut WorktreeConfig, root: &Path) {
    let repo = read_small(root, "cosmo.yaml").and_then(|text| text.map(|t| parse_cosmo_yaml(&t)).transpose()).unwrap_or_else(|e| {
        crate::store::log_warn(&format!("cosmo.yaml in {} ignored: {e:#}", root.display()));
        None
    });
    let repo = repo.unwrap_or_default();
    let (conductor_setup, conductor_archive) = conductor_scripts(root);
    for (slot, candidate) in [(&mut cfg.setup, repo.setup.or(conductor_setup)), (&mut cfg.archive, repo.archive.or(conductor_archive))] {
        if slot.is_empty()
            && let Some(script) = candidate
        {
            *slot = script_commands(&script);
        }
    }
    cfg.wait_for_setup = cfg.wait_for_setup || repo.wait_for_setup;
    if cfg.tabs.is_empty() {
        cfg.tabs = repo.tabs;
    }
    repo.shared.into_iter().for_each(|s| push_new(&mut cfg.shared, s));
    let include = read_small(root, ".worktreeinclude").ok().flatten().map(|t| parse_worktreeinclude(&t)).unwrap_or_default();
    include.into_iter().for_each(|i| push_new(&mut cfg.include, i));
}

/// Tab commands come with the repository (`defaultTabs` in `cosmo.yaml` or
/// `.cosmo/worktree.json`), so, like its setup scripts, they only run once
/// the user trusted the workspace at `root`; until then the tabs open as
/// plain terminals.
pub fn drop_untrusted_tab_commands(cfg: &mut WorktreeConfig, root: &Path) {
    if cfg.tabs.iter().all(|t| t.command.is_empty()) || crate::config::workspace_trust::is_trusted(root) {
        return;
    }
    crate::store::log_warn(&format!("skipping defaultTabs commands in {}: the workspace is not trusted", root.display()));
    cfg.tabs.iter_mut().for_each(|t| t.command.clear());
}

/// Environment for setup and archive scripts: Cosmo's names and the
/// aliases other worktree tools' scripts expect.
pub fn setup_env(root: &Path, worktree: &Path) -> Vec<(String, String)> {
    let root = root.display().to_string();
    let path = worktree.display().to_string();
    let name = worktree.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    [
        ("COSMO_ROOT_PATH", &root),
        ("COSMO_WORKTREE_PATH", &path),
        ("COSMO_WORKSPACE_NAME", &name),
        ("CONDUCTOR_ROOT_PATH", &root),
        ("CONDUCTOR_WORKSPACE_PATH", &path),
        ("CONDUCTOR_WORKSPACE_NAME", &name),
        ("GHOSTX_ROOT_PATH", &root),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.clone()))
    .collect()
}

fn git_ignores(root: &Path, rel: &str) -> bool {
    crate::process::run("git", &["check-ignore", "-q", "--", rel], root).is_ok()
}

/// Something (even a broken link) already sits at `path`.
fn occupied(path: &Path) -> bool {
    path.symlink_metadata().is_ok()
}

fn is_link(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink())
}

/// Make `to` point at the directory `from` (a junction, or a symlink when
/// junctions fail).
#[cfg(windows)]
pub(crate) fn link_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    junction::create(from, to).or_else(|_| std::os::windows::fs::symlink_dir(from, to))
}

/// Make `to` point at the directory `from`.
#[cfg(not(windows))]
pub(crate) fn link_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(from, to)
}

/// Link the main checkout's shared, git-ignored directories into `worktree`.
/// Returns what was linked.
pub fn link_shared(root: &Path, worktree: &Path, shared: &[String]) -> Vec<String> {
    shared
        .iter()
        .filter_map(|s| normalize_rel(s))
        .filter(|rel| root.join(rel).is_dir() && !occupied(&worktree.join(rel)) && git_ignores(root, rel))
        .filter(|rel| {
            let target = worktree.join(rel);
            if let Some(parent) = target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            link_dir(&root.join(rel), &target).map_err(|e| crate::store::log_warn(&format!("could not link {}: {e}", target.display()))).is_ok()
        })
        .collect()
}

/// How much copying is still allowed.
struct Budget {
    entries: usize,
    bytes: u64,
}

impl Budget {
    /// Entries and bytes under `path`; gives up early once past the budget.
    fn size_of(&self, path: &Path) -> (usize, u64) {
        let mut stack = vec![path.to_path_buf()];
        let (mut entries, mut bytes) = (0usize, 0u64);
        while let Some(p) = stack.pop() {
            if entries > self.entries || bytes > self.bytes {
                break;
            }
            entries += 1;
            if is_link(&p) && p != path {
                continue;
            }
            match std::fs::metadata(&p) {
                Ok(m) if m.is_file() => bytes += m.len(),
                Ok(m) if m.is_dir() => stack.extend(std::fs::read_dir(&p).into_iter().flatten().flatten().map(|e| e.path())),
                _ => {}
            }
        }
        (entries, bytes)
    }

    fn take(&mut self, (entries, bytes): (usize, u64)) -> bool {
        let fits = entries <= self.entries && bytes <= self.bytes;
        if fits {
            self.entries -= entries;
            self.bytes -= bytes;
        }
        fits
    }
}

fn copy_link(src: &Path, dst: &Path) {
    let Ok(target) = std::fs::read_link(src) else { return };
    #[cfg(windows)]
    let _ = if src.is_dir() { std::os::windows::fs::symlink_dir(&target, dst) } else { std::os::windows::fs::symlink_file(&target, dst) };
    #[cfg(not(windows))]
    let _ = std::os::unix::fs::symlink(&target, dst);
}

/// Copy a file or a directory tree; links inside are recreated, not followed.
fn copy_entry(src: &Path, dst: &Path) -> std::io::Result<()> {
    if !src.is_dir() {
        if let Some(parent) = dst.parent() {
            std::fs::create_dir_all(parent)?;
        }
        return std::fs::copy(src, dst).map(drop);
    }
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)?.flatten() {
        let (from, to) = (entry.path(), dst.join(entry.file_name()));
        if is_link(&from) { copy_link(&from, &to) } else { copy_entry(&from, &to)? }
    }
    Ok(())
}

/// Copy include entries from `root` into `worktree` within the budget of
/// 50,000 entries and 2 GiB. Entries already present are skipped; entries
/// for which `must_be_ignored` holds also have to be git-ignored.
/// Returns the copied entries and warnings.
pub fn copy_includes(root: &Path, worktree: &Path, include: &[String], must_be_ignored: impl Fn(&str) -> bool) -> (Vec<String>, Vec<String>) {
    let mut budget = Budget { entries: BUDGET_ENTRIES, bytes: BUDGET_BYTES };
    let (mut copied, mut warnings) = (Vec::new(), Vec::new());
    for entry in include {
        // `.cosmo/worktree.json` comes with the repository: an entry such as
        // `../../.ssh` must not reach outside either checkout.
        let Some(rel) = normalize_rel(entry) else {
            warnings.push(format!("{entry} not copied: not a path inside the repository"));
            continue;
        };
        let rel = &rel;
        let (src, dst) = (root.join(rel), worktree.join(rel));
        if !src.exists() || occupied(&dst) || (must_be_ignored(rel) && !git_ignores(root, rel)) {
            continue;
        }
        if !budget.take(budget.size_of(&src)) {
            warnings.push(format!("{rel} not copied: over the copy budget (50,000 entries, 2 GiB)"));
            continue;
        }
        match copy_entry(&src, &dst) {
            Ok(()) => copied.push(rel.clone()),
            Err(e) => warnings.push(format!("{rel} not copied: {e}")),
        }
    }
    (copied, warnings)
}

/// Words that start a cmd.exe built-in or control line, which must not be
/// prefixed with `call`.
const CMD_BUILTINS: &[&str] = &["if ", "for ", "(", ")", "rem ", "::", ":", "set ", "cd ", "echo", "exit", "goto ", "call ", "@"];

/// `line` made safe to print with `echo` in cmd.exe.
fn cmd_echo_safe(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    for c in line.chars() {
        match c {
            '%' => out.push_str("%%"),
            '&' | '|' | '<' | '>' | '^' | '(' | ')' => {
                out.push('^');
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    out
}

fn sh_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', r"'\''"))
}

/// Write a setup script for a visible terminal into `dir` and return its
/// path and the command line that runs it. The script exports `env`, echoes
/// each command and stops at the first failure.
pub fn write_runner(dir: &Path, name: &str, commands: &[String], env: &[(String, String)]) -> Result<(PathBuf, String)> {
    std::fs::create_dir_all(dir)?;
    let (path, body, run) = if cfg!(windows) {
        let path = dir.join(format!("{name}.cmd"));
        let mut out = vec!["@echo off".to_string()];
        out.extend(env.iter().map(|(k, v)| format!("set \"{k}={v}\"")));
        for line in commands.iter().flat_map(|c| c.lines()).map(str::trim).filter(|l| !l.is_empty()) {
            out.push(format!("echo $ {}", cmd_echo_safe(line)));
            let lower = line.to_ascii_lowercase();
            out.push(if CMD_BUILTINS.iter().any(|b| lower.starts_with(b)) { line.to_string() } else { format!("call {line}") });
            out.push("if errorlevel 1 (echo Setup failed: %errorlevel% & exit /b %errorlevel%)".into());
        }
        out.push("echo Setup finished.".into());
        let run = format!("cmd /d /c \"{}\"", path.display());
        (path, out.join("\r\n") + "\r\n", run)
    } else {
        let path = dir.join(format!("{name}.sh"));
        let mut out = vec!["#!/usr/bin/env bash".to_string(), "set -e".to_string()];
        out.extend(env.iter().map(|(k, v)| format!("export {k}={}", sh_quote(v))));
        out.push("trap 'code=$?; [ $code -ne 0 ] && echo \"Setup failed: $code\"' EXIT".into());
        out.extend(commands.iter().map(|c| c.strip_prefix("set -e\n").unwrap_or(c).to_string()));
        out.push("echo 'Setup finished.'".into());
        let run = format!("bash {}", sh_quote(&path.display().to_string()));
        (path, out.join("\n") + "\n", run)
    };
    std::fs::write(&path, body)?;
    Ok((path, run))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(crate::model::new_id(tag));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn cosmo_yaml_fields_limits_and_rejections() {
        let y = parse_cosmo_yaml("scripts:\n  setup: |\n    pnpm install\n  archive: '  '\nsetupAgentStartupPolicy: wait-for-setup\ndefaultTabs:\n  - title: Agent\n  - command: git status --short\n    color: '#zzz'\n  - {}\n  - plain\nworktree:\n  sharedDirectories:\n    - ./node_modules/\n    - ../escape\n    - .git/hooks\n    - C:/abs\n    - node_modules\n").unwrap();
        assert_eq!(y.setup.as_deref(), Some("pnpm install"));
        assert_eq!(y.archive, None, "blank scripts are dropped");
        assert!(y.wait_for_setup);
        assert_eq!(y.tabs.len(), 2);
        assert_eq!(y.tabs[1].command, "git status --short");
        assert_eq!(y.tabs[1].color, None, "a bad colour is dropped, the tab stays");
        assert_eq!(y.shared, vec!["node_modules".to_string()]);
        assert!(parse_cosmo_yaml("scripts:\n  setup: a\nscripts:\n  setup: b\n").is_err(), "duplicate key rejects the file");
        assert!(parse_cosmo_yaml("- a\n- b\n").is_err(), "the root must be a mapping");
        assert_eq!(parse_cosmo_yaml("").unwrap(), RepoSettings::default());
        assert!(parse_cosmo_yaml(&format!("a: {}\n", "x".repeat(FILE_LIMIT))).is_err(), "too large");
        let long = parse_cosmo_yaml(&format!("scripts:\n  setup: {}\n", "y".repeat(FIELD_LIMIT + 1))).unwrap();
        assert_eq!(long.setup, None, "an oversized field is ignored");
        let ok = parse_cosmo_yaml("defaultTabs:\n  - color: '#AbC'\n").unwrap();
        assert_eq!(ok.tabs[0].color.as_deref(), Some("#AbC"));
    }

    #[test]
    fn relative_paths_are_normalised_or_refused() {
        assert_eq!(normalize_rel(" ./.vscode\\settings.json ").as_deref(), Some(".vscode/settings.json"));
        assert_eq!(normalize_rel("a/b/").as_deref(), Some("a/b"));
        for bad in ["", ".", "/etc", "C:/x", "a//b", "a/../b", ".GIT/config", "./"] {
            assert_eq!(normalize_rel(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn worktreeinclude_is_literal() {
        let v = parse_worktreeinclude("# secrets\n.env\n\n./.env.local\n.vscode\\settings.json\n*.log\n!keep\n.env\n../x\n");
        assert_eq!(v, vec![".env", ".env.local", ".vscode/settings.json"]);
        let many: String = (0..1500).map(|i| format!("f{i}\n")).collect();
        assert_eq!(parse_worktreeinclude(&many).len(), INCLUDE_LIMIT);
    }

    #[test]
    fn local_scripts_win_and_lists_join() {
        let dir = scratch("cosmo-repo-yaml");
        std::fs::write(dir.join("cosmo.yaml"), "scripts:\n  setup: npm ci\n  archive: echo bye\ndefaultTabs:\n  - title: Server\n    command: npm run dev\nworktree:\n  sharedDirectories: [node_modules]\n").unwrap();
        std::fs::write(dir.join(".worktreeinclude"), ".env\n").unwrap();
        std::fs::write(dir.join("conductor.json"), r#"{"scripts":{"setup":"bun install","archive":"x"}}"#).unwrap();
        let mut cfg = WorktreeConfig { setup: vec!["make".into()], include: vec![".env".into(), "local.cfg".into()], ..Default::default() };
        merge_repo_files(&mut cfg, &dir);
        assert_eq!(cfg.setup, vec!["make".to_string()], "the local hook wins");
        assert_eq!(cfg.archive, script_commands("echo bye"));
        assert_eq!(cfg.include, vec![".env".to_string(), "local.cfg".to_string()]);
        assert_eq!(cfg.shared, vec!["node_modules".to_string()]);
        assert_eq!(cfg.tabs[0].title, "Server");
        // Without cosmo.yaml, conductor.json supplies the scripts.
        std::fs::remove_file(dir.join("cosmo.yaml")).unwrap();
        let mut cfg = WorktreeConfig::default();
        merge_repo_files(&mut cfg, &dir);
        assert_eq!(cfg.setup, script_commands("bun install"));
        assert_eq!(cfg.archive, script_commands("x"));
        // A broken cosmo.yaml contributes nothing, the fallback still applies.
        std::fs::write(dir.join("cosmo.yaml"), "scripts:\n  setup: a\n  setup: b\n").unwrap();
        let mut cfg = WorktreeConfig::default();
        merge_repo_files(&mut cfg, &dir);
        assert_eq!(cfg.setup, script_commands("bun install"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn windows_script_lines_skip_comments() {
        if cfg!(windows) {
            assert_eq!(script_commands("npm ci\n:: note\nREM x\n\n# y\nnpm test\n"), vec!["npm ci", "npm test"]);
        } else {
            assert_eq!(script_commands("npm ci\nnpm test\n\n"), vec!["set -e\nnpm ci\nnpm test"]);
        }
    }

    fn git_ok(dir: &Path, args: &[&str]) {
        crate::process::run("git", args, dir).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    /// Shared directories are linked (only ignored, existing ones), include
    /// entries copied (directories too), and a linked path is not copied.
    #[test]
    fn shared_dirs_link_and_includes_copy() {
        let base = scratch("cosmo-wt-share");
        let root = base.join("repo");
        crate::git::trust_for_test(&base);
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::create_dir_all(root.join("tracked")).unwrap();
        std::fs::create_dir_all(root.join(".vscode")).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        std::fs::write(root.join(".gitignore"), "node_modules/\n.env\n.vscode/\n").unwrap();
        std::fs::write(root.join("node_modules/pkg/index.js"), "x").unwrap();
        std::fs::write(root.join("tracked/a.txt"), "a").unwrap();
        std::fs::write(root.join(".env"), "S=1").unwrap();
        std::fs::write(root.join(".vscode/settings.json"), "{}").unwrap();
        let wt = base.join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        let linked = link_shared(&root, &wt, &["node_modules".into(), "tracked".into(), "missing".into()]);
        assert_eq!(linked, vec!["node_modules".to_string()]);
        assert!(wt.join("node_modules/pkg/index.js").is_file(), "reads through the link");
        assert!(!wt.join("tracked").exists(), "tracked directories are not shared");
        let (copied, warnings) = copy_includes(&root, &wt, &[".env".into(), ".vscode".into(), "node_modules".into(), "tracked/a.txt".into()], |_| true);
        assert_eq!(copied, vec![".env".to_string(), ".vscode".to_string()]);
        assert!(warnings.is_empty());
        assert!(wt.join(".vscode/settings.json").is_file());
        let (copied, _) = copy_includes(&root, &wt, &["tracked/a.txt".into()], |_| false);
        assert_eq!(copied, vec!["tracked/a.txt".to_string()], "worktree.json entries need not be ignored");
        std::fs::create_dir_all(base.join("secret")).unwrap();
        std::fs::write(base.join("secret").join("key"), "k").unwrap();
        let (copied, warnings) = copy_includes(&root, &wt.join("deeper"), &["../secret/key".into(), "/etc/hosts".into(), ".git/config".into()], |_| false);
        assert!(copied.is_empty() && warnings.len() == 3, "{warnings:?}");
        assert!(!wt.join("secret").exists() && !wt.join("deeper").exists(), "nothing reaches outside the checkouts");
        // Removing the worktree's link leaves the main checkout's folder.
        #[cfg(windows)]
        let _ = junction::delete(wt.join("node_modules")).and_then(|_| std::fs::remove_dir(wt.join("node_modules")));
        #[cfg(not(windows))]
        let _ = std::fs::remove_file(wt.join("node_modules"));
        assert!(root.join("node_modules/pkg/index.js").is_file());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn tab_commands_wait_for_trust() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = scratch("cosmo-wt-tabs");
        let tabs = vec![DefaultTab { title: "Server".into(), command: "npm run dev".into(), color: None }];
        let mut cfg = WorktreeConfig { tabs: tabs.clone(), ..Default::default() };
        drop_untrusted_tab_commands(&mut cfg, &root);
        assert_eq!(cfg.tabs[0].title, "Server", "the tab still opens");
        assert!(cfg.tabs[0].command.is_empty(), "but runs nothing");
        crate::config::workspace_trust::set_trusted(&root, true).unwrap();
        let mut cfg = WorktreeConfig { tabs: tabs.clone(), ..Default::default() };
        drop_untrusted_tab_commands(&mut cfg, &root);
        assert_eq!(cfg.tabs, tabs);
        crate::config::workspace_trust::set_trusted(&root, false).unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn budget_refuses_what_does_not_fit() {
        let dir = scratch("cosmo-budget");
        for i in 0..5 {
            std::fs::write(dir.join(format!("f{i}")), "1234").unwrap();
        }
        let mut b = Budget { entries: 3, bytes: 1000 };
        assert!(!b.take(b.size_of(&dir)), "six entries do not fit in three");
        assert!(b.take(b.size_of(&dir.join("f0"))));
        assert_eq!((b.entries, b.bytes), (2, 996));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn runner_sets_variables_and_stops_on_failure() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-runner"));
        let env = setup_env(Path::new("/r"), Path::new("/w/feat"));
        assert!(env.iter().any(|(k, v)| k == "COSMO_WORKSPACE_NAME" && v == "feat"));
        assert!(env.iter().any(|(k, _)| k == "CONDUCTOR_ROOT_PATH"));
        let (path, run) = write_runner(&dir, "setup", &["npm install".into(), "echo a & b".into()], &env).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        if cfg!(windows) {
            assert!(text.contains("call npm install") && text.contains("if errorlevel 1") && run.starts_with("cmd /d /c"));
            assert!(text.contains("set \"COSMO_ROOT_PATH=/r\""));
            assert!(text.contains("echo $ echo a ^& b\r\necho a & b\r\n"), "built-ins run without call: {text}");
        } else {
            assert!(text.contains("set -e") && text.contains("export COSMO_ROOT_PATH='/r'") && run.starts_with("bash "));
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
