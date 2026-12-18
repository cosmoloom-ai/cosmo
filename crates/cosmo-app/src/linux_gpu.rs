//! Linux on X11 with only software Vulkan (Mesa's lavapipe: a computer or
//! virtual machine without a GPU driver, WSL) shows an empty window: the
//! software swapchain puts its image at depth 24, and the app's window has
//! a 32-bit visual (it can be see-through), so the X server refuses every
//! frame. OpenGL draws there.
//!
//! Before the window opens, the Vulkan loader is given every driver but
//! lavapipe (`VK_ICD_FILENAMES`): a real GPU still draws through Vulkan,
//! and with none the renderer falls back to OpenGL. Once the window's
//! renderer is made the variable goes again ([`restore`]); nothing the app
//! starts inherits it (`cosmo_core::process::keep_env_to_self`). Wayland is not touched (software Vulkan works
//! there), nor a choice the user made with the loader's own variables.
//! `COSMO_SOFTWARE_VULKAN=1` keeps lavapipe.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

const VAR: &str = "VK_ICD_FILENAMES";
/// The loader's own variables: set, they are the user's choice.
const USER_VARS: [&str; 4] = ["VK_ICD_FILENAMES", "VK_DRIVER_FILES", "VK_ADD_DRIVER_FILES", "COSMO_SOFTWARE_VULKAN"];
/// A driver list with nothing in it (the loader then finds no Vulkan).
const NONE: &str = "/nonexistent/cosmo-no-software-vulkan.json";

static SET: AtomicBool = AtomicBool::new(false);

/// Hide lavapipe from Vulkan when the window will be an X11 one. Call
/// before any thread starts.
pub fn hide_software_vulkan() {
    if !cfg!(target_os = "linux") {
        return;
    }
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    // Wayland is used whenever it is named (gpui's choice), X11 otherwise.
    if set("WAYLAND_DISPLAY") || !set("DISPLAY") || USER_VARS.iter().any(|k| set(k)) {
        return;
    }
    let drivers: Vec<(PathBuf, String)> = driver_dirs().iter().flat_map(|d| manifests(d)).collect();
    let Some(list) = without_software(&drivers) else { return };
    // SAFETY: called at the start of `run`, before the app starts threads
    // (as `import_login_shell_path` is).
    unsafe { std::env::set_var(VAR, list) };
    SET.store(true, Ordering::Relaxed);
    // The background core may start before the window: it and what it
    // runs never get it.
    cosmo_core::process::keep_env_to_self(VAR);
}

/// The window's renderer is made: the variable goes, children of the app
/// see the loader's own drivers.
pub fn restore() {
    if SET.swap(false, Ordering::Relaxed) {
        // SAFETY: removing a variable never moves the environment's
        // storage (glibc's unsetenv shifts entries in place).
        unsafe { std::env::remove_var(VAR) };
        cosmo_core::process::release_env(VAR);
    }
}

/// The driver list without lavapipe, `None` when there is no lavapipe to
/// hide. With nothing else, a list that names no driver.
fn without_software(drivers: &[(PathBuf, String)]) -> Option<String> {
    let software = |(p, text): &(PathBuf, String)| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("lvp_")) || text.contains("libvulkan_lvp");
    if !drivers.iter().any(software) {
        return None;
    }
    let rest: Vec<String> = drivers.iter().filter(|d| !software(d)).map(|(p, _)| p.to_string_lossy().to_string()).collect();
    Some(if rest.is_empty() { NONE.to_string() } else { rest.join(":") })
}

/// Where the Vulkan loader looks for driver manifests, in its order.
fn driver_dirs() -> Vec<PathBuf> {
    let var = |k: &str, default: &str| std::env::var(k).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| default.to_string());
    let mut dirs: Vec<PathBuf> = var("XDG_CONFIG_DIRS", "/etc/xdg").split(':').map(|d| Path::new(d).join("vulkan/icd.d")).collect();
    dirs.push(PathBuf::from("/etc/vulkan/icd.d"));
    if let Some(home) = std::env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| Path::new(&h).join(".local/share"))) {
        dirs.push(home.join("vulkan/icd.d"));
    }
    dirs.extend(var("XDG_DATA_DIRS", "/usr/local/share:/usr/share").split(':').map(|d| Path::new(d).join("vulkan/icd.d")));
    dirs.dedup();
    dirs
}

/// The `.json` driver manifests in `dir`, with their text.
fn manifests(dir: &Path) -> Vec<(PathBuf, String)> {
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<(PathBuf, String)> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .map(|p| {
            let text = std::fs::read_to_string(&p).unwrap_or_default();
            (p, text)
        })
        .collect();
    out.sort();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(path: &str, lib: &str) -> (PathBuf, String) {
        (PathBuf::from(path), format!(r#"{{"ICD": {{"library_path": "{lib}"}}}}"#))
    }

    #[test]
    fn only_lavapipe_is_hidden() {
        let intel = d("/usr/share/vulkan/icd.d/intel_icd.x86_64.json", "/usr/lib/x86_64-linux-gnu/libvulkan_intel.so");
        let lvp = d("/usr/share/vulkan/icd.d/lvp_icd.x86_64.json", "/usr/lib/x86_64-linux-gnu/libvulkan_lvp.so");
        let renamed = d("/etc/vulkan/icd.d/software.json", "libvulkan_lvp.so");
        assert_eq!(without_software(&[intel.clone(), lvp.clone()]).as_deref(), Some("/usr/share/vulkan/icd.d/intel_icd.x86_64.json"));
        assert_eq!(without_software(std::slice::from_ref(&intel)), None, "nothing to hide: left alone");
        assert_eq!(without_software(&[lvp, renamed]).as_deref(), Some(NONE), "software only: no Vulkan, OpenGL draws");
    }
}
