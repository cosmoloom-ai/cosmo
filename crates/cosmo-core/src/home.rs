//! The user's home folder, the one place every read and write under it
//! starts from: agents' own settings (MCP servers, skills, sign-in status
//! files, transcripts), `~/.ssh`, the default worktree folder, terminal
//! themes in the per-user application data folders.
//!
//! Debug and test builds honour `COSMO_HOME_DIR`: the UI tests and manual
//! QA point it at a scratch folder, so nothing reads or changes the user's
//! real files (on Windows the home comes from the system, not `HOME`, so
//! setting `HOME` or `USERPROFILE` alone is not enough). The application
//! data folders then sit inside it as on Windows (`AppData\Roaming`,
//! `AppData\Local`). Unit tests of this crate use a temp folder of their
//! own when it is not set. Release builds ignore it.

use std::path::PathBuf;

/// The variable that moves the home folder (debug and test builds).
pub const VAR: &str = "COSMO_HOME_DIR";

/// The home folder in place of the user's own, when one is set.
fn redirected() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    if let Some(dir) = std::env::var_os(VAR).filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(dir));
    }
    // Unit tests never read the user's files.
    cfg!(test).then(|| std::env::temp_dir().join(format!("cosmo-test-home-{}", std::process::id())))
}

/// Whether the home folder is moved (`COSMO_HOME_DIR`).
pub fn is_redirected() -> bool {
    redirected().is_some()
}

/// The user's home folder (`COSMO_HOME_DIR` in debug and test builds).
pub fn dir() -> Option<PathBuf> {
    redirected().or_else(dirs::home_dir)
}

/// The home folder, or an empty path when there is none.
pub fn dir_or_default() -> PathBuf {
    dir().unwrap_or_default()
}

/// The per-user roaming application data folder (`%APPDATA%` on Windows),
/// inside the moved home when it is moved.
pub fn app_data() -> Option<PathBuf> {
    match redirected() {
        Some(h) => Some(h.join("AppData").join("Roaming")),
        None => std::env::var_os("APPDATA").filter(|v| !v.is_empty()).map(PathBuf::from),
    }
}

/// The per-user local application data folder (`%LOCALAPPDATA%` on
/// Windows), inside the moved home when it is moved.
pub fn local_app_data() -> Option<PathBuf> {
    match redirected() {
        Some(h) => Some(h.join("AppData").join("Local")),
        None => std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()).map(PathBuf::from),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn unit_tests_never_see_the_real_home() {
        let real = dirs::home_dir();
        let home = super::dir().unwrap();
        assert!(super::is_redirected());
        assert_ne!(Some(home.clone()), real);
        assert!(super::app_data().unwrap().starts_with(&home));
        assert!(super::local_app_data().unwrap().starts_with(&home));
    }
}
