//! "Find sub-projects": a bounded walk of the workspace that turns marker
//! files (package.json, go.mod, pyproject.toml, Cargo.toml, pubspec.yaml,
//! CMakeLists.txt, platformio.ini, *.xpr, *.qpf, HDL sources, notebooks…) into one
//! suggestion per folder with the presets that fit. Suggestions only:
//! nothing is written until the user adds a project.

use super::Preset;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

/// One suggested project.
#[derive(Clone, Debug, PartialEq)]
pub struct Suggestion {
    /// Workspace-relative folder, `/`-separated (never the root).
    pub path: String,
    pub name: String,
    /// Most fitting first.
    pub presets: Vec<Preset>,
    /// The marker files that led to it.
    pub markers: Vec<String>,
}

/// What the walk found: the root's own presets and the sub-projects.
#[derive(Clone, Debug, Default)]
pub struct Detected {
    pub root: Vec<Preset>,
    pub projects: Vec<Suggestion>,
}

const SKIP_DIRS: &[&str] = &[
    "node_modules", "vendor", "dist", "out", "build", "coverage", "target", "testdata", "__pycache__", "venv", "env", "site-packages", "bower_components",
];
const MAX_DEPTH: usize = 4;
const MAX_ENTRIES: usize = 6000;
const MAX_PROJECTS: usize = 40;
/// Folders that are parts of an HDL design: the design's root is above them.
const HDL_PARTS: &[&str] = &["rtl", "hdl", "src", "tb", "sim", "verif", "ip", "hls", "constraints", "xdc", "sources", "design"];
const NOTEBOOK_PARTS: &[&str] = &["notebooks", "notebook", "nb", "experiments", "exploration"];

fn enters(name: &str) -> bool {
    !name.starts_with('.') && !SKIP_DIRS.contains(&name)
}

/// Workspace-relative files (bounded walk, `/`-separated).
pub fn list_files(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new(), 0usize)];
    let mut seen = 0usize;
    while let Some((dir, rel, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            seen += 1;
            if seen > MAX_ENTRIES {
                return out;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if depth < MAX_DEPTH && enters(&name) {
                    stack.push((e.path(), path, depth + 1));
                }
            } else if ft.is_file() {
                out.push(path);
            }
        }
    }
    out
}

fn dir_of(p: &str) -> &str {
    p.rfind('/').map(|i| &p[..i]).unwrap_or("")
}

fn name_of(p: &str) -> &str {
    p.rfind('/').map(|i| &p[i + 1..]).unwrap_or(p)
}

fn under(p: &str, dir: &str) -> bool {
    dir.is_empty() || p == dir || p.starts_with(&format!("{dir}/"))
}

fn root_above<'a>(mut dir: &'a str, parts: &[&str]) -> &'a str {
    while !dir.is_empty() && parts.contains(&name_of(dir).to_ascii_lowercase().as_str()) {
        dir = dir_of(dir);
    }
    dir
}

fn ext(name: &str) -> String {
    name.rfind('.').map(|i| name[i..].to_ascii_lowercase()).unwrap_or_default()
}

/// Whole-word, case-insensitive search for any of `words` in `text`.
fn has_word(text: &str, words: &[&str]) -> bool {
    let lower = text.to_ascii_lowercase();
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    words.iter().any(|w| {
        lower.match_indices(w).any(|(i, _)| {
            let before = lower[..i].chars().next_back();
            let after = lower[i + w.len()..].chars().next();
            before.is_none_or(|c| !is_word(c)) && after.is_none_or(|c| !is_word(c))
        })
    })
}

const ML_WORDS: &[&str] = &[
    "torch", "pytorch", "torchvision", "tensorflow", "tf-keras", "keras", "scikit-learn", "sklearn", "jax", "flax", "xgboost", "lightgbm", "catboost", "transformers",
    "lightning", "pytorch-lightning", "onnxruntime", "mlflow",
];
const WEB_PY: &[&str] = &["fastapi", "django", "flask", "starlette", "aiohttp", "sanic", "litestar"];

/// The presets a package.json points at.
pub fn presets_from_package_json(text: &str) -> Vec<Preset> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return vec![Preset::Library] };
    let mut deps = HashSet::new();
    for k in ["dependencies", "devDependencies", "peerDependencies"] {
        if let Some(o) = v.get(k).and_then(|d| d.as_object()) {
            deps.extend(o.keys().cloned());
        }
    }
    let has = |names: &[&str]| names.iter().any(|n| deps.contains(*n));
    let mut out = vec![];
    if has(&["react-native", "expo", "@capacitor/core", "@ionic/core", "@nativescript/core"]) {
        out.push(Preset::Mobile);
    } else if has(&["electron", "@tauri-apps/api", "@tauri-apps/cli"]) {
        out.push(Preset::Desktop);
    } else if has(&[
        "next", "express", "fastify", "koa", "hono", "@nestjs/core", "nuxt", "@sveltejs/kit", "@remix-run/node", "@angular/core", "vite", "react-dom", "vue", "svelte",
    ]) {
        out.push(Preset::Web);
    } else if v.get("bin").is_some() {
        out.push(Preset::Cli);
    } else {
        out.push(Preset::Library);
    }
    if has(&["@tensorflow/tfjs", "@tensorflow/tfjs-node", "onnxruntime-node", "onnxruntime-web"]) {
        out.push(Preset::Ml);
    }
    out
}

/// The presets a Python manifest points at.
pub fn presets_from_python(text: &str, has_notebook: bool) -> Vec<Preset> {
    let web = has_word(text, WEB_PY);
    let mut out = vec![];
    if has_word(text, ML_WORDS) || (has_notebook && !web) {
        out.push(Preset::Ml);
    }
    if web {
        out.push(Preset::Web);
    }
    if has_word(text, &["cocotb"]) {
        out.push(Preset::Fpga);
    }
    if out.is_empty() {
        out.push(Preset::Library);
    }
    out
}

/// The presets a Cargo.toml points at.
fn presets_from_cargo(text: &str, has_main: bool) -> Vec<Preset> {
    if has_word(text, &["gpui", "tauri", "eframe", "iced", "slint", "winit"]) {
        vec![Preset::Desktop]
    } else if has_word(text, &["axum", "actix-web", "rocket", "warp", "poem", "tide"]) {
        vec![Preset::Web]
    } else if has_word(text, &["cortex-m", "cortex-m-rt", "embassy-executor", "esp-hal", "embedded-hal"]) {
        vec![Preset::Embedded]
    } else if has_main {
        vec![Preset::Cli]
    } else {
        vec![Preset::Library]
    }
}

fn is_python_manifest(name: &str) -> bool {
    matches!(name, "pyproject.toml" | "setup.py" | "Pipfile" | "environment.yml" | "environment.yaml") || (name.starts_with("requirements") && name.ends_with(".txt"))
}

fn is_embedded_marker(name: &str) -> bool {
    name.ends_with(".ioc") || matches!(name, "sdkconfig" | "platformio.ini" | "west.yml" | "prj.conf")
}

fn is_embedded_hint(name: &str) -> bool {
    name.ends_with(".ld") || name == "FreeRTOSConfig.h" || is_embedded_marker(name)
}

fn is_hdl(name: &str) -> bool {
    matches!(ext(name).as_str(), ".v" | ".sv" | ".svh" | ".vh" | ".vhd" | ".vhdl")
}

fn is_fpga_project(name: &str) -> bool {
    matches!(ext(name).as_str(), ".xpr" | ".qpf" | ".qsf") || name == "hls_config.cfg"
}

/// Suggestions from a file list. `read` gives a manifest's text; `taken`
/// says whether a folder already belongs to a project.
pub fn suggest(files: &[String], read: impl Fn(&str) -> Option<String>, taken: impl Fn(&str) -> bool) -> Detected {
    let set: HashSet<&str> = files.iter().map(String::as_str).collect();
    let mut by_dir: BTreeMap<String, (Vec<Preset>, Vec<String>)> = BTreeMap::new();
    fn add_to(by_dir: &mut BTreeMap<String, (Vec<Preset>, Vec<String>)>, dir: &str, presets: &[Preset], marker: String) {
        let e = by_dir.entry(dir.to_string()).or_default();
        for p in presets {
            if !e.0.contains(p) {
                e.0.push(*p);
            }
        }
        if !e.1.contains(&marker) {
            e.1.push(marker);
        }
    }
    let mut add = |dir: &str, presets: &[Preset], marker: String| add_to(&mut by_dir, dir, presets, marker);
    let below = |dir: &str, f: fn(&str) -> bool| files.iter().any(|p| under(p, dir) && p != dir && f(name_of(p)));
    let notebook_dirs: HashSet<String> =
        files.iter().filter(|f| f.to_ascii_lowercase().ends_with(".ipynb")).map(|f| root_above(dir_of(f), NOTEBOOK_PARTS).to_string()).collect();
    let cmake_dirs: Vec<&str> = files.iter().filter(|f| name_of(f) == "CMakeLists.txt").map(|f| dir_of(f)).collect();

    for f in files {
        let (dir, name) = (dir_of(f), name_of(f));
        if name == "package.json" {
            add(dir, &presets_from_package_json(&read(f).unwrap_or_default()), name.into());
        } else if name == "pubspec.yaml" {
            // Flutter is a mobile app first; plain Dart is a library.
            add(dir, &[if has_word(&read(f).unwrap_or_default(), &["flutter"]) { Preset::Mobile } else { Preset::Library }], name.into());
        } else if name == "AndroidManifest.xml" {
            // `app/src/main/AndroidManifest.xml`: the app is the folder above `src`.
            add(root_above(dir, &["main", "src"]), &[Preset::Mobile], name.into());
        } else if name == "go.mod" {
            add(dir, &[Preset::Web], name.into());
        } else if name == "Cargo.toml" {
            let main = if dir.is_empty() { "src/main.rs".to_string() } else { format!("{dir}/src/main.rs") };
            add(dir, &presets_from_cargo(&read(f).unwrap_or_default(), set.contains(main.as_str())), name.into());
        } else if is_python_manifest(name) {
            add(dir, &presets_from_python(&read(f).unwrap_or_default(), notebook_dirs.contains(dir)), name.into());
        } else if name == "CMakeLists.txt" {
            if cmake_dirs.iter().any(|d| *d != dir && under(dir, d)) {
                continue;
            }
            add(dir, &[if below(dir, is_embedded_hint) { Preset::Embedded } else { Preset::Library }], name.into());
        } else if is_embedded_marker(name) {
            add(dir, &[Preset::Embedded], if name.ends_with(".ioc") { "*.ioc".into() } else { name.into() });
        } else if is_fpga_project(name) {
            add(dir, &[Preset::Fpga], if name == "hls_config.cfg" { name.into() } else { format!("*{}", ext(name)) });
        } else if is_hdl(name) {
            add(root_above(dir, HDL_PARTS), &[Preset::Fpga], format!("*{}", ext(name)));
        }
    }
    for d in &notebook_dirs {
        if !by_dir.get(d).is_some_and(|e| e.0.contains(&Preset::Ml)) {
            add_to(&mut by_dir, d, &[Preset::Ml], "*.ipynb".into());
        }
    }
    // C/C++ next to an FPGA design is its HLS or host code, not a library.
    for e in by_dir.values_mut() {
        if e.0.contains(&Preset::Fpga) {
            e.0.retain(|p| *p != Preset::Library);
        }
    }
    let root = by_dir.get("").map(|e| e.0.clone()).unwrap_or_default();
    let mut out: Vec<Suggestion> = Vec::new();
    for (d, (presets, markers)) in by_dir.into_iter().filter(|(d, _)| !d.is_empty()) {
        if let Some(parent) = out.iter_mut().find(|s| under(&d, &s.path)) {
            let hls = parent.presets.contains(&Preset::Fpga) && presets.iter().all(|p| *p == Preset::Library);
            if hls || presets.iter().all(|p| parent.presets.contains(p)) {
                for m in markers {
                    if !parent.markers.contains(&m) {
                        parent.markers.push(m);
                    }
                }
                continue;
            }
        }
        if taken(&d) || presets.is_empty() {
            continue;
        }
        out.push(Suggestion { name: name_of(&d).to_string(), path: d, presets, markers });
    }
    out.truncate(MAX_PROJECTS);
    Detected { root, projects: out }
}

/// Walk the workspace and suggest projects.
pub fn detect(root: &Path, taken: impl Fn(&str) -> bool) -> Detected {
    let files = list_files(root);
    let read = |rel: &str| {
        let name = name_of(rel);
        let wanted = name == "package.json" || name == "Cargo.toml" || name == "pubspec.yaml" || is_python_manifest(name);
        if !wanted {
            return None;
        }
        let path = root.join(rel);
        // Manifests are small; skip anything unusually large.
        if fs::metadata(&path).ok()?.len() > 512 * 1024 {
            return None;
        }
        fs::read_to_string(path).ok()
    };
    suggest(&files, read, taken)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn finds_sub_projects_by_marker() {
        let f = files(&[
            "Cargo.toml",
            "src/main.rs",
            "web/package.json",
            "cloud/go.mod",
            "fw/CMakeLists.txt",
            "fw/linker.ld",
            "fpga/rtl/top.sv",
            "fpga/tb/top_tb.sv",
            "ml/pyproject.toml",
            "ml/notebooks/a.ipynb",
        ]);
        let read = |p: &str| match p {
            "web/package.json" => Some(r#"{"dependencies":{"react-dom":"1"}}"#.to_string()),
            "ml/pyproject.toml" => Some("dependencies = [\"torch\"]".to_string()),
            _ => Some(String::new()),
        };
        let d = suggest(&f, read, |_| false);
        assert_eq!(d.root, vec![Preset::Cli]);
        let find = |p: &str| d.projects.iter().find(|s| s.path == p).map(|s| s.presets.clone());
        assert_eq!(find("web"), Some(vec![Preset::Web]));
        assert_eq!(find("cloud"), Some(vec![Preset::Web]));
        assert_eq!(find("fw"), Some(vec![Preset::Embedded]));
        assert_eq!(find("fpga"), Some(vec![Preset::Fpga]));
        assert_eq!(find("ml"), Some(vec![Preset::Ml]));
        assert!(find("ml/notebooks").is_none(), "notebooks fold into their project");
    }

    #[test]
    fn mobile_apps_are_found() {
        let f = files(&["app/package.json", "flutter_app/pubspec.yaml", "dart_lib/pubspec.yaml", "android/app/src/main/AndroidManifest.xml", "desk/package.json"]);
        let read = |p: &str| match p {
            "app/package.json" => Some(r#"{"dependencies":{"react-native":"0.76","expo":"52"}}"#.to_string()),
            "desk/package.json" => Some(r#"{"devDependencies":{"electron":"33"}}"#.to_string()),
            "flutter_app/pubspec.yaml" => Some("dependencies:\n  flutter:\n    sdk: flutter\n".to_string()),
            _ => Some("name: lib\n".to_string()),
        };
        let d = suggest(&f, read, |_| false);
        let find = |p: &str| d.projects.iter().find(|s| s.path == p).map(|s| s.presets.clone());
        assert_eq!(find("app"), Some(vec![Preset::Mobile]), "React Native is a mobile app, not a desktop one");
        assert_eq!(find("flutter_app"), Some(vec![Preset::Mobile]));
        assert_eq!(find("dart_lib"), Some(vec![Preset::Library]));
        assert_eq!(find("android/app"), Some(vec![Preset::Mobile]));
        assert_eq!(find("desk"), Some(vec![Preset::Desktop]));
    }

    #[test]
    fn taken_folders_are_skipped() {
        let d = suggest(&files(&["api/go.mod"]), |_| None, |p| p == "api");
        assert!(d.projects.is_empty());
    }
}
