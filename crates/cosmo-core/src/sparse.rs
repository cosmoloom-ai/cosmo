//! Sparse-checkout presets: named lists of folders a worktree of a
//! repository checks out (git's cone mode), so a large monorepo can be
//! worked on in part. Presets are kept per repository in
//! `sparse-presets.json` beside `config.json` (`AppConfig::dir()`); `cosmo
//! sparse` edits and applies them.
//!
//! A preset's folders are written one per line, relative to the
//! repository; slashes either way, surrounding slashes and blank lines
//! ignored, repeats dropped. Absolute paths, `.` and `..` are refused. A
//! preset's name is required, at most [`NAME_LIMIT`] characters, and
//! unique in its repository ignoring case.

use crate::config::AppConfig;
use crate::i18n::{t, tf};
use crate::store::{read_json, update_json};
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// Longest preset name, in characters.
pub const NAME_LIMIT: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Preset {
    pub id: String,
    pub name: String,
    pub directories: Vec<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

pub fn path() -> PathBuf {
    AppConfig::dir().join("sparse-presets.json")
}

/// The key a repository's presets are filed under: its folder with
/// forward slashes and no trailing one (any case on Windows).
pub fn repo_key(repo: &Path) -> String {
    let key = repo.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_owned();
    if cfg!(windows) { key.to_lowercase() } else { key }
}

/// Every repository's presets, as saved.
#[derive(Default, Serialize, Deserialize)]
#[serde(transparent)]
struct Shelf(BTreeMap<String, Vec<Preset>>);

impl Shelf {
    fn load() -> Shelf {
        read_json(&path())
    }

    /// Change the shelf under its lock: every repository's presets share
    /// the file, and two saves (the app and `cosmo sparse`) must not lose
    /// one another's.
    fn update<R>(f: impl FnOnce(&mut Shelf) -> R) -> Result<R> {
        update_json(&path(), f)
    }

    fn of(&mut self, repo: &Path) -> &mut Vec<Preset> {
        self.0.entry(repo_key(repo)).or_default()
    }
}

/// One line of a folder list: `None` for a blank line, the folder in
/// git's spelling, or an error for a path outside the repository.
fn folder(line: &str) -> Result<Option<String>> {
    let line = line.trim();
    let drive = line.len() >= 2 && line.as_bytes()[0].is_ascii_alphabetic() && line.as_bytes()[1] == b':';
    if line.starts_with(['/', '\\']) || drive {
        bail!(t("sparse.relative"));
    }
    let parts: Vec<&str> = line.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
    if parts.contains(&"..") {
        bail!(t("sparse.relative"));
    }
    let named: Vec<&str> = parts.iter().copied().filter(|p| *p != ".").collect();
    match (named.is_empty(), parts.is_empty()) {
        (true, true) => Ok(None),
        // Only `.`: the repository itself.
        (true, false) => bail!(t("sparse.relative")),
        (false, _) => Ok(Some(named.join("/"))),
    }
}

/// The folders typed for a preset, one per line.
pub fn read_directories(text: &str) -> Result<Vec<String>> {
    let mut folders: Vec<String> = Vec::new();
    for line in text.lines() {
        if let Some(f) = folder(line)?
            && !folders.contains(&f)
        {
            folders.push(f);
        }
    }
    if folders.is_empty() {
        bail!(t("sparse.directory_required"));
    }
    Ok(folders)
}

/// A preset name that may be used in `presets` (by the preset `editing`).
fn valid_name(name: &str, presets: &[Preset], editing: Option<&str>) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        bail!(t("sparse.name_required"));
    }
    if name.chars().count() > NAME_LIMIT {
        bail!(tf("sparse.name_long", &[("max", &NAME_LIMIT.to_string())]));
    }
    let lower = name.to_lowercase();
    if let Some(other) = presets.iter().filter(|p| Some(p.id.as_str()) != editing).find(|p| p.name.to_lowercase() == lower) {
        bail!(tf("sparse.name_exists", &[("name", &other.name)]));
    }
    Ok(name.to_owned())
}

/// The presets of a repository.
pub fn list(repo: &Path) -> Vec<Preset> {
    Shelf::load().0.remove(&repo_key(repo)).unwrap_or_default()
}

/// Save a preset: a new one, or the one with `id`. Returns it as saved.
pub fn save(repo: &Path, id: Option<&str>, name: &str, directories_text: &str) -> Result<Preset> {
    let directories = read_directories(directories_text)?;
    Shelf::update(|shelf| -> Result<Preset> {
        let presets = shelf.of(repo);
        let name = valid_name(name, presets, id)?;
        let now = crate::model::now();
        let saved = match presets.iter_mut().find(|p| id == Some(p.id.as_str())) {
            Some(existing) => {
                existing.name = name;
                existing.directories = directories;
                existing.updated_at = now;
                existing.clone()
            }
            None => {
                let fresh = Preset { id: crate::model::new_id("sparse"), name, directories, created_at: now, updated_at: now };
                presets.push(fresh.clone());
                fresh
            }
        };
        Ok(saved)
    })?
}

pub fn delete(repo: &Path, id: &str) -> Result<()> {
    Shelf::update(|shelf| shelf.of(repo).retain(|p| p.id != id))
}

/// A preset by id, or by name ignoring case.
pub fn find(repo: &Path, id_or_name: &str) -> Option<Preset> {
    let wanted = id_or_name.trim();
    list(repo).into_iter().find(|p| p.id == wanted || p.name.to_lowercase() == wanted.to_lowercase())
}

fn git(worktree: &Path, args: &[&str]) -> Result<String> {
    crate::process::run("git", args, worktree)
}

/// Check out only `directories` in a worktree (git's cone mode).
pub fn apply(worktree: &Path, directories: &[String]) -> Result<()> {
    if directories.is_empty() {
        bail!(t("sparse.directory_required"));
    }
    let with = |head: &[&'static str]| -> Vec<&str> { head.iter().copied().chain(["--"]).chain(directories.iter().map(String::as_str)).collect() };
    // `set --cone` turns sparse checkout on by itself (git 2.35 and later);
    // older git needs `init --cone` first.
    if git(worktree, &with(&["sparse-checkout", "set", "--cone"])).is_err() {
        git(worktree, &["sparse-checkout", "init", "--cone"])?;
        git(worktree, &with(&["sparse-checkout", "set"]))?;
    }
    Ok(())
}

/// The folders a sparse worktree checks out; `None` when it checks out
/// everything.
pub fn current(worktree: &Path) -> Option<Vec<String>> {
    let enabled = git(worktree, &["config", "--bool", "core.sparseCheckout"]).ok()?;
    if enabled.trim() != "true" {
        return None;
    }
    let listed = git(worktree, &["sparse-checkout", "list"]).ok()?;
    Some(listed.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned).collect())
}

/// Check out everything again.
pub fn disable(worktree: &Path) -> Result<()> {
    git(worktree, &["sparse-checkout", "disable"]).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_lists_are_cleaned_and_checked() {
        assert_eq!(read_directories(" src/app/ \r\n\nsrc\\lib\nsrc/app\ndocs//guide/\n").unwrap(), vec!["src/app", "src/lib", "docs/guide"]);
        for bad in ["/abs", "\\abs", "C:\\x", "a/../b", ".", "..", "\n  \n"] {
            assert!(read_directories(bad).is_err(), "{bad:?}");
        }
        assert_eq!(read_directories("./web\nweb/./src").unwrap(), vec!["web", "web/src"], "`.` steps dropped");
    }

    #[test]
    fn names_are_required_short_and_unique() {
        let p = vec![Preset { id: "a".into(), name: "Web".into(), directories: vec![], created_at: 0, updated_at: 0 }];
        assert!(valid_name(" ", &p, None).is_err());
        assert!(valid_name(&"x".repeat(NAME_LIMIT + 1), &p, None).is_err());
        assert_eq!(valid_name(&"x".repeat(NAME_LIMIT), &p, None).unwrap().len(), NAME_LIMIT);
        assert!(valid_name("web", &p, None).is_err());
        assert_eq!(valid_name(" web ", &p, Some("a")).unwrap(), "web", "renaming itself");
        assert!(valid_name("api", &p, None).is_ok());
    }

    #[test]
    fn repository_keys() {
        assert_eq!(repo_key(Path::new("/r/x/")), "/r/x");
        assert_eq!(repo_key(Path::new("C:\\Src\\Repo")), if cfg!(windows) { "c:/src/repo" } else { "C:/Src/Repo" });
    }

    /// Saves at the same time (the app and `cosmo sparse`) all land.
    #[test]
    fn presets_saved_at_once_all_land() {
        let repo = std::env::temp_dir().join(crate::model::new_id("cosmo-sparse-race"));
        let threads: Vec<_> = (0..6)
            .map(|i| {
                let repo = repo.clone();
                std::thread::spawn(move || save(&repo, None, &format!("p{i}"), "src").unwrap())
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(list(&repo).len(), 6);
        for p in list(&repo) {
            delete(&repo, &p.id).unwrap();
        }
        assert!(list(&repo).is_empty());
    }

    #[test]
    fn presets_save_list_and_apply() {
        let repo = std::env::temp_dir().join(format!("cosmo-sparse-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&repo);
        crate::git::trust_for_test(&repo);
        std::fs::create_dir_all(repo.join("web/src")).unwrap();
        std::fs::create_dir_all(repo.join("api")).unwrap();
        std::fs::write(repo.join("web/src/a.txt"), "a").unwrap();
        std::fs::write(repo.join("api/b.txt"), "b").unwrap();
        let saved = save(&repo, None, "Web", "web").unwrap();
        assert_eq!(list(&repo), vec![saved.clone()]);
        assert!(save(&repo, None, "WEB", "api").is_err());
        let edited = save(&repo, Some(&saved.id), "Web only", "web\napi").unwrap();
        assert_eq!(edited.id, saved.id);
        assert_eq!(find(&repo, "web only").map(|p| p.directories), Some(vec!["web".to_string(), "api".to_string()]));
        if crate::process::which("git").is_some() {
            let git = |a: &[&str]| crate::process::run("git", a, &repo).unwrap();
            git(&["init", "-q"]);
            git(&["-c", "user.email=t@t", "-c", "user.name=t", "add", "."]);
            git(&["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"]);
            apply(&repo, &["web".to_string()]).unwrap();
            assert!(repo.join("web/src/a.txt").exists() && !repo.join("api/b.txt").exists());
            assert_eq!(current(&repo), Some(vec!["web".to_string()]));
            disable(&repo).unwrap();
            assert!(repo.join("api/b.txt").exists());
            assert_eq!(current(&repo), None);
        }
        delete(&repo, &edited.id).unwrap();
        assert!(list(&repo).is_empty());
        let _ = std::fs::remove_dir_all(&repo);
    }
}
