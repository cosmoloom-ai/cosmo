//! Where the UI scripts come from.
//!
//! Every build carries `ui/**/*.js` inside the binary (`build.rs` lists them
//! in `ui_bundle.rs`). The script runtime loads an application from a folder
//! (every static import is read while loading), so the app keeps this
//! build's scripts in a folder of its own, `ui-staging/build-<hash>` in the
//! user's Cosmo folder ([`keep`]): at start a thread checks that every file
//! there holds exactly the built-in text, replaces any that does not, and on
//! Windows keeps them open so that no other program can change them while
//! the app runs (elsewhere each load checks its files first). Without that
//! folder (the tests, or when it cannot be made) a load writes the scripts
//! its entry needs into a fresh private folder and removes it again. Either
//! way what runs is always what was built in: an edited script is replaced,
//! never loaded. Scripts never use dynamic `import()`.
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

/// A folder holding the scripts for one load: the build's kept folder
/// ([`keep`]), or one of the load's own, removed when this is dropped.
pub struct Staged {
    pub dir: PathBuf,
    _own: Option<Folder>,
}

/// A load's own folder of staged scripts, removed when dropped.
struct Folder {
    dir: PathBuf,
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

static NEXT: AtomicU64 = AtomicU64::new(0);

/// The scripts of `source` that `entry` (a path below `ui/`) needs, ready
/// to load.
pub fn stage(source: &Source, entry: &str) -> anyhow::Result<Staged> {
    match source {
        Source::Dev(dir) => Ok(Staged { dir: dir.clone(), _own: None }),
        Source::Embedded => {
            if let Some(dir) = kept(entry) {
                return Ok(Staged { dir, _own: None });
            }
            stage_in(&staging_base(), &needed(entry))
        }
    }
}

fn staging_base() -> PathBuf {
    cosmo_core::config::AppConfig::dir().join("ui-staging")
}

/// The build's kept folder: being checked, ready, or not usable (loads
/// stage their own).
enum Kept {
    Checking(std::thread::JoinHandle<anyhow::Result<KeptFolder>>),
    Ready(KeptFolder),
    Unusable,
}

/// The kept folder and (Windows) its files, held open for reading only:
/// no other program may write, replace or remove them while the app runs.
struct KeptFolder {
    dir: PathBuf,
    _locks: Vec<std::fs::File>,
}

static KEPT: Mutex<Option<Kept>> = Mutex::new(None);

/// The app's start (never the tests'): make sure every embedded script is
/// in this build's kept folder (`ui-staging/build-<hash>`), each exactly as
/// built in, on a thread of its own. Loads then read their scripts from
/// there instead of writing their own: a new file is scanned by the system
/// when the engine first opens it, and writing, scanning and removing a
/// load's files was most of what a load cost on the thread that draws.
/// A file that differs from the built-in one (edited, damaged, an older
/// build's) is replaced; on Windows the files stay locked against writes
/// while the app runs, elsewhere each load checks its files first.
pub fn keep() {
    let mut slot = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_some() {
        return;
    }
    let base = staging_base();
    let spawned = std::thread::Builder::new().name("ui-scripts".into()).spawn(move || {
        let kept = keep_in(&base, embedded());
        cosmo_core::perf::phase("ui: scripts kept");
        kept
    });
    *slot = Some(match spawned {
        Ok(handle) => Kept::Checking(handle),
        Err(_) => Kept::Unusable,
    });
}

/// The kept folder when `entry`'s scripts can be loaded from it (waits for
/// [`keep`]'s check the first time).
fn kept(entry: &str) -> Option<PathBuf> {
    let mut slot = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(Kept::Checking(_)) = &*slot {
        let Some(Kept::Checking(handle)) = slot.take() else { unreachable!() };
        let _p = cosmo_core::perf::probe("fs", || "ui scripts kept (wait)".into());
        *slot = Some(match handle.join() {
            Ok(Ok(folder)) => Kept::Ready(folder),
            Ok(Err(e)) => {
                cosmo_core::store::log_warn(&format!("ui scripts: kept folder: {e:#}"));
                Kept::Unusable
            }
            Err(_) => Kept::Unusable,
        });
    }
    let Some(Kept::Ready(folder)) = &*slot else { return None };
    // Unlocked files (not Windows): the load's own are checked first.
    if !cfg!(windows) && !needed(entry).iter().all(|(rel, text)| std::fs::File::open(folder.dir.join(rel)).is_ok_and(|mut f| same(&mut f, text))) {
        cosmo_core::store::log_warn("ui scripts: a kept script changed; loads stage their own");
        *slot = Some(Kept::Unusable);
        return None;
    }
    Some(folder.dir.clone())
}

/// This build's kept folder below `base`, holding `files` exactly.
fn keep_in(base: &Path, files: &[(&str, &str)]) -> anyhow::Result<KeptFolder> {
    private_dir_all(base)?;
    let name = kept_name(files);
    sweep(base, &name);
    let dir = base.join(&name);
    real_dir(&dir)?;
    let mut locks = vec![];
    for (rel, text) in files {
        anyhow::ensure!(!rel.split('/').any(|c| c.is_empty() || c == "." || c == ".."), "bad script path {rel}");
        let mut at = dir.clone();
        for part in rel.split('/').collect::<Vec<_>>().split_last().map(|(_, dirs)| dirs.to_vec()).unwrap_or_default() {
            at.push(part);
            real_dir(&at)?;
        }
        let path = dir.join(rel);
        // A file that differs is closed again before it is replaced.
        let held = match open_locked(&path) {
            Ok(mut f) => same(&mut f, text).then_some(f),
            Err(_) => None,
        };
        let f = match held {
            Some(f) => f,
            None => {
                replace(&path, text)?;
                let mut f = open_locked(&path)?;
                anyhow::ensure!(same(&mut f, text), "kept script {rel} changed while written");
                f
            }
        };
        if cfg!(windows) {
            locks.push(f);
        }
    }
    Ok(KeptFolder { dir, _locks: locks })
}

/// `build-<hash of every script>`: a new build gets a folder of its own.
fn kept_name(files: &[(&str, &str)]) -> String {
    use std::hash::{Hash as _, Hasher as _};
    // SipHash with fixed keys: the same scripts give the same name in every run.
    #[allow(deprecated)]
    let mut h = std::hash::SipHasher::new();
    files.hash(&mut h);
    format!("build-{:016x}", h.finish())
}

/// `dir` as a folder of its own (made owner-only when missing), never a
/// link to somewhere else.
fn real_dir(dir: &Path) -> anyhow::Result<()> {
    match std::fs::symlink_metadata(dir) {
        Ok(m) => anyhow::ensure!(m.file_type().is_dir() && !m.file_type().is_symlink(), "{} is not a folder", dir.display()),
        Err(_) => match new_private_dir(dir) {
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return real_dir(dir),
            other => other?,
        },
    }
    Ok(())
}

/// Open `path` for reading; on Windows others may then only read it too.
fn open_locked(path: &Path) -> std::io::Result<std::fs::File> {
    let mut o = std::fs::OpenOptions::new();
    o.read(true);
    #[cfg(windows)]
    std::os::windows::fs::OpenOptionsExt::share_mode(&mut o, 1 /* FILE_SHARE_READ */);
    o.open(path)
}

/// Whether the file holds exactly `text`.
fn same(f: &mut std::fs::File, text: &str) -> bool {
    use std::io::Read as _;
    let mut got = Vec::with_capacity(text.len());
    f.read_to_end(&mut got).is_ok() && got == text.as_bytes()
}

/// Put `text` at `path`: written to a new file beside it, then moved over
/// whatever was there (a link is replaced, never written through).
fn replace(path: &Path, text: &str) -> anyhow::Result<()> {
    use std::io::Write as _;
    let tmp = path.with_extension(format!("{:016x}.tmp", unguessable()));
    let written = (|| {
        let mut f = std::fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        f.write_all(text.as_bytes())?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    Ok(written?)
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
        sweep(base, &kept_name(embedded()));
    }
    let dir = base.join(format!("{}-{:016x}", std::process::id(), unguessable()));
    new_private_dir(&dir)?;
    // Removed on drop from here on, also when a write below fails.
    let staged = Staged { dir: dir.clone(), _own: Some(Folder { dir }) };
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

/// Remove staged folders older than a day (a process that crashed mid-load,
/// an older build's kept folder), never `kept` (this build's).
fn sweep(base: &Path, kept: &str) {
    let Ok(rd) = std::fs::read_dir(base) else { return };
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|a| a.as_secs() > 86_400);
        if old && e.file_name() != kept && e.file_type().is_ok_and(|t| t.is_dir()) {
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

    /// The kept folder: made with every script, used again as it is the
    /// next time, an edited file replaced; on Windows locked against writes
    /// while it is held; the sweep leaves it alone.
    #[test]
    fn the_kept_folder_holds_exactly_the_built_in_scripts() {
        let base = std::env::temp_dir().join(format!("cosmo-jsui-test-{}", unguessable()));
        let files: &[(&str, &str)] = &[("lib/a.js", "export const a = 1;\n"), ("surfaces/b.js", "import { a } from \"../lib/a.js\";\n")];
        let kept = keep_in(&base, files).unwrap();
        let dir = kept.dir.clone();
        assert_eq!(dir, base.join(kept_name(files)));
        assert_eq!(std::fs::read_to_string(dir.join("surfaces/b.js")).unwrap(), files[1].1, "others may read");
        #[cfg(windows)]
        {
            assert!(std::fs::OpenOptions::new().write(true).open(dir.join("lib/a.js")).is_err(), "locked against writes");
            assert!(std::fs::remove_file(dir.join("lib/a.js")).is_err(), "and removal");
        }
        drop(kept);
        std::fs::write(dir.join("lib/a.js"), "evil()").unwrap();
        let kept = keep_in(&base, files).unwrap();
        assert_eq!(kept.dir, dir, "the same folder again");
        assert_eq!(std::fs::read_to_string(dir.join("lib/a.js")).unwrap(), files[0].1, "an edited script is replaced");
        assert!(std::fs::read_dir(dir.join("lib")).unwrap().count() == 1, "no temporary file left");
        assert_ne!(kept_name(files), kept_name(&files[..1]), "another build, another folder");
        let old = base.join("1-old");
        std::fs::create_dir_all(&old).unwrap();
        let day_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 86_400);
        for d in [&old, &dir] {
            let mut o = std::fs::OpenOptions::new();
            #[cfg(windows)]
            std::os::windows::fs::OpenOptionsExt::custom_flags(o.write(true), 0x0200_0000 /* FILE_FLAG_BACKUP_SEMANTICS: a folder */);
            #[cfg(not(windows))]
            o.read(true);
            o.open(d).and_then(|f| f.set_modified(day_ago)).unwrap();
        }
        sweep(&base, &kept_name(files));
        assert!(!old.exists(), "an old staged folder goes");
        assert!(dir.join("surfaces/b.js").is_file(), "this build's folder stays");
        drop(kept);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// No script imports dynamically: a staged folder is gone after the load.
    #[test]
    fn scripts_never_import_dynamically() {
        for (name, text) in embedded() {
            assert!(!text.contains("import("), "{name} uses dynamic import()");
        }
    }
}
