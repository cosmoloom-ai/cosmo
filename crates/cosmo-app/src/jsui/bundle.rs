//! Where the UI scripts come from.
//!
//! Every build carries `ui/**/*.js` inside the binary (`build.rs` lists them
//! in `ui_bundle.rs`). The script runtime loads an application from a folder,
//! so a load writes the scripts its entry needs (the entry and everything it
//! imports, directly or not) into a fresh private folder, loads them (every
//! static import is read while loading) and removes the folder again: what
//! runs is always what was built in, and nothing is left on disk for anyone
//! to edit. Scripts never use dynamic `import()`.
//!
//! Debug builds only: `COSMO_UI_DEV=1` loads straight from this crate's
//! `ui/` folder (or `COSMO_UI_DEV=<folder>`) and reloads on save
//! ([`super::reload`]). Release builds never read scripts from anywhere else.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

include!(concat!(env!("OUT_DIR"), "/ui_bundle.rs"));

/// The scripts built into this binary: (path below `ui/`, text).
pub fn embedded() -> &'static [(&'static str, &'static str)] {
    FILES
}

/// Where scripts are loaded from.
#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    /// The scripts in the binary (always, in release builds).
    Embedded,
    /// A source folder, read on every load (debug builds, `COSMO_UI_DEV`).
    /// Never made in a release build, where the scripts are always the
    /// embedded ones.
    #[cfg_attr(not(any(debug_assertions, test)), allow(dead_code))]
    Dev(PathBuf),
}

impl Source {
    /// The embedded scripts, unless a debug build was started with
    /// `COSMO_UI_DEV`.
    pub fn from_env() -> Source {
        #[cfg(debug_assertions)]
        if let Some(v) = std::env::var_os("COSMO_UI_DEV").filter(|v| !v.is_empty() && v != "0") {
            let dir = if v == "1" { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("ui") } else { PathBuf::from(v) };
            return Source::Dev(dir);
        }
        Source::Embedded
    }

    pub fn is_dev(&self) -> bool {
        matches!(self, Source::Dev(_))
    }
}

/// A folder holding the scripts for one load; an embedded one is removed
/// when this is dropped.
pub struct Staged {
    pub dir: PathBuf,
    temporary: bool,
}

impl Drop for Staged {
    fn drop(&mut self) {
        if self.temporary {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}

static NEXT: AtomicU64 = AtomicU64::new(0);

/// The scripts of `source` that `entry` (a path below `ui/`) needs, ready
/// to load.
pub fn stage(source: &Source, entry: &str) -> anyhow::Result<Staged> {
    match source {
        Source::Dev(dir) => Ok(Staged { dir: dir.clone(), temporary: false }),
        Source::Embedded => stage_in(&cosmo_core::config::AppConfig::dir().join("ui-staging"), &needed(entry)),
    }
}

/// The embedded scripts a load of `entry` reads: the entry and every script
/// it imports, directly or through others. Writing only these (not the whole
/// bundle) is most of what a load costs: every file is created, scanned by
/// the system and removed again. Worked out once per entry.
fn needed(entry: &str) -> Vec<(&'static str, &'static str)> {
    static CACHE: OnceLock<Mutex<HashMap<String, Vec<usize>>>> = OnceLock::new();
    let files = embedded();
    let mut cache = CACHE.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    let list = cache.entry(entry.to_string()).or_insert_with(|| closure(files, entry));
    list.iter().map(|&i| files[i]).collect()
}

/// Indexes of `entry` and every file it imports in `files`, transitively.
/// An import that names no file of the bundle is left to the load (which
/// says what is missing).
fn closure(files: &[(&str, &str)], entry: &str) -> Vec<usize> {
    let index: HashMap<&str, usize> = files.iter().enumerate().map(|(i, (name, _))| (*name, i)).collect();
    let mut out = vec![];
    let mut todo: Vec<String> = vec![entry.to_string()];
    let mut seen = std::collections::HashSet::new();
    while let Some(name) = todo.pop() {
        let Some(&i) = index.get(name.as_str()) else { continue };
        if !seen.insert(i) {
            continue;
        }
        out.push(i);
        let dir = name.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
        todo.extend(relative_imports(files[i].1).filter_map(|spec| join(dir, spec)));
    }
    out.sort_unstable();
    out
}

/// The specifiers of a script's static imports and re-exports that name
/// another script of the bundle (`"./x.js"`, `"../lib/kit.js"`): the string
/// after `from` or a bare `import`. Built-in modules (`"cosmo"`, `"gpui-kit"`)
/// are not files.
fn relative_imports(text: &str) -> impl Iterator<Item = &str> {
    ["from", "import"].into_iter().flat_map(move |kw| {
        text.match_indices(kw).filter_map(move |(at, _)| {
            let before = text[..at].chars().next_back();
            if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$' || c == '.') {
                return None;
            }
            let rest = text[at + kw.len()..].trim_start();
            let quote = rest.chars().next().filter(|c| *c == '"' || *c == '\'')?;
            let spec = &rest[1..rest[1..].find(quote)? + 1];
            (spec.starts_with("./") || spec.starts_with("../")).then_some(spec)
        })
    })
}

/// `spec` relative to the folder `dir` (both `/` separated, below `ui/`);
/// `None` when it climbs out of the bundle.
fn join(dir: &str, spec: &str) -> Option<String> {
    let mut parts: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    for part in spec.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}

/// Write `files` into a fresh folder below `base` (the user's own Cosmo
/// folder, never the shared temp folder). The folder gets an unguessable
/// name and is created new (owner-only on Unix): nothing that was there
/// before, a link included, is ever written through or read.
fn stage_in(base: &Path, files: &[(&str, &str)]) -> anyhow::Result<Staged> {
    let first = NEXT.fetch_add(1, Ordering::Relaxed) == 0;
    private_dir_all(base)?;
    if first {
        sweep(base);
    }
    let dir = base.join(format!("{}-{:016x}", std::process::id(), unguessable()));
    new_private_dir(&dir)?;
    // Removed on drop from here on, also when a write below fails.
    let staged = Staged { dir, temporary: true };
    for (rel, text) in files {
        anyhow::ensure!(!rel.split('/').any(|c| c.is_empty() || c == "." || c == ".."), "bad script path {rel}");
        let path = staged.dir.join(rel);
        // Sub-folders are new too (inside a folder only this process made).
        let mut at = staged.dir.clone();
        for part in rel.split('/').collect::<Vec<_>>().split_last().map(|(_, dirs)| dirs.to_vec()).unwrap_or_default() {
            at.push(part);
            if !at.is_dir() {
                new_private_dir(&at)?;
            }
        }
        use std::io::Write as _;
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
        f.write_all(text.as_bytes())?;
    }
    Ok(staged)
}

/// 64 random bits (the OS seeds each `RandomState`), mixed with the time.
fn unguessable() -> u64 {
    use std::hash::{BuildHasher as _, Hasher as _};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default());
    h.write_u64(NEXT.load(Ordering::Relaxed));
    h.finish()
}

/// Create `dir` (it must not exist), owner-only on Unix.
fn new_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut b = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

/// `dir` and its parents, the last one owner-only on Unix.
fn private_dir_all(dir: &Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match new_private_dir(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && dir.is_dir() => Ok(()),
        other => other,
    }
}

/// Remove staged folders older than a day (a process that crashed mid-load).
fn sweep(base: &Path) {
    let Ok(rd) = std::fs::read_dir(base) else { return };
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() > 86_400);
        if old && e.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// The newest modification time of the scripts in a dev folder (hot reload).
pub fn newest_change(dir: &Path) -> Option<std::time::SystemTime> {
    fn walk(dir: &Path, best: &mut Option<std::time::SystemTime>, depth: usize) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            let p = e.path();
            let name = e.file_name();
            let name = name.to_string_lossy();
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            if p.is_dir() && depth < 8 {
                walk(&p, best, depth + 1);
            } else if name.ends_with(".js")
                && let Ok(t) = e.metadata().and_then(|m| m.modified())
            {
                *best = Some(best.map_or(t, |b| b.max(t)));
            }
        }
    }
    let mut best = None;
    walk(dir, &mut best, 0);
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bundle_carries_the_surfaces_and_stages_without_leftovers() {
        let names: Vec<&str> = embedded().iter().map(|(n, _)| *n).collect();
        for want in ["lib/kit.js", "lib/surface.js"] {
            assert!(names.contains(&want), "{want} in {names:?}");
        }
        // Scripts only: a dev run writes editor declarations (`gpui-kit.d.ts`) beside them.
        let on_disk = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/ui/surfaces")).map(|rd| rd.flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".js")).count()).unwrap_or(0);
        assert_eq!(names.iter().filter(|n| n.starts_with("surfaces/")).count(), on_disk, "every surface script is built in");
        assert!(names.iter().all(|n| !n.contains('\\')), "paths use /");
        let base = std::env::temp_dir().join(format!("cosmo-jsui-test-{}", unguessable()));
        let dir = {
            let s = stage_in(&base, embedded()).unwrap();
            assert!(s.dir.join("lib/kit.js").is_file());
            assert!(s.dir.starts_with(&base));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                assert_eq!(std::fs::metadata(&s.dir).unwrap().permissions().mode() & 0o777, 0o700, "owner-only");
            }
            s.dir.clone()
        };
        assert!(!dir.exists(), "a staged folder goes away after the load");
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Staging never writes into anything that was already there: a fresh
    /// folder each time, files created new, odd paths refused.
    #[test]
    fn staging_refuses_existing_paths() {
        let base = std::env::temp_dir().join(format!("cosmo-jsui-test-{}", unguessable()));
        std::fs::create_dir_all(&base).unwrap();
        let taken = base.join("taken");
        std::fs::create_dir(&taken).unwrap();
        assert!(new_private_dir(&taken).is_err(), "an existing folder is not reused");
        let a = stage_in(&base, &[("a.js", "1")]).unwrap();
        let b = stage_in(&base, &[("a.js", "2")]).unwrap();
        assert_ne!(a.dir, b.dir, "unguessable, new names");
        assert_eq!(std::fs::read_to_string(b.dir.join("a.js")).unwrap(), "2");
        assert!(stage_in(&base, &[("../evil.js", "x")]).is_err());
        assert!(!base.join("evil.js").exists());
        // A file already there is never written through (create_new).
        assert!(std::fs::OpenOptions::new().write(true).create_new(true).open(a.dir.join("a.js")).is_err());
        drop((a, b));
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A surface's load stages its own script and everything it imports,
    /// nothing else; every relative import names a script of the bundle.
    #[test]
    fn a_load_stages_the_scripts_its_entry_imports() {
        let files = embedded();
        let names: Vec<&str> = files.iter().map(|(n, _)| *n).collect();
        for (name, text) in files {
            let dir = name.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
            for spec in relative_imports(text) {
                let target = join(dir, spec).unwrap_or_else(|| panic!("{name}: {spec} leaves the bundle"));
                assert!(names.contains(&target.as_str()), "{name} imports {spec}, which is not in the bundle");
            }
        }
        let confirm: Vec<&str> = needed("surfaces/confirm.js").iter().map(|(n, _)| *n).collect();
        for want in ["surfaces/confirm.js", "lib/surface.js", "lib/kit.js", "lib/kit/base.js"] {
            assert!(confirm.contains(&want), "{want} in {confirm:?}");
        }
        assert!(!confirm.iter().any(|n| n.starts_with("settings/") || *n == "surfaces/app.js"), "only what confirm imports: {confirm:?}");
        let app: Vec<&str> = needed("surfaces/app.js").iter().map(|(n, _)| *n).collect();
        assert!(app.contains(&"surfaces/toasts.js") && app.contains(&"lib/app.js"), "{app:?}");
        assert!(app.len() < files.len(), "{} of {}", app.len(), files.len());
        let rel: Vec<&str> = relative_imports("import { a } from \"./a.js\";\nexport * from '../b.js';\nimport \"./c.js\";\nimport { t } from \"cosmo\";\nconst from_x = 1; x.from(\"./no.js\");").collect();
        assert_eq!(rel, vec!["./a.js", "../b.js", "./c.js"]);
        assert_eq!(join("surfaces", "../lib/kit.js").as_deref(), Some("lib/kit.js"));
        assert_eq!(join("", "../x.js"), None);
    }

    /// No script imports dynamically: a staged folder is gone after the load.
    #[test]
    fn scripts_never_import_dynamically() {
        for (name, text) in embedded() {
            assert!(!text.contains("import("), "{name} uses dynamic import()");
        }
    }
}
