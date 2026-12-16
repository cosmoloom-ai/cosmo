//! Settings › General › CLI ("Register the CLI on PATH"): make the
//! bundled `cosmo` command reachable from the user's own shells. Agents
//! started by Cosmo already find it (their PATH gets the app's folder);
//! this is for terminals outside Cosmo. Only on the user's click:
//! - Windows: the CLI's folder is added to the user's `Path` (registry,
//!   `HKCU\Environment`, kept as `REG_EXPAND_SZ`; running programs are told);
//! - macOS / Linux: a symlink `~/.local/bin/cosmo` to the bundled command
//!   (a different `cosmo` already there is never replaced).

use anyhow::{Result, bail};
use std::path::{Path, PathBuf};

/// Where things stand.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum State {
    /// No bundled CLI next to the app (a development build without it).
    NoCli,
    Registered(PathBuf),
    NotRegistered(PathBuf),
    /// Something else is in the way (another `cosmo`).
    Blocked(PathBuf),
}

/// Does a `;` / `:` separated PATH value hold `dir`?
pub fn path_has(path_value: &str, dir: &Path, windows: bool) -> bool {
    let norm = |s: &str| {
        let s = s.trim().trim_end_matches(['\\', '/']).replace('\\', "/");
        if windows { s.to_lowercase() } else { s }
    };
    let want = norm(&dir.to_string_lossy());
    path_value.split(if windows { ';' } else { ':' }).any(|p| !p.trim().is_empty() && norm(p) == want)
}

/// The PATH value with `dir` added at the end (unchanged when there).
pub fn path_with(path_value: &str, dir: &Path, windows: bool) -> String {
    if path_has(path_value, dir, windows) {
        return path_value.to_string();
    }
    let sep = if windows { ';' } else { ':' };
    let base = path_value.trim_end_matches(sep);
    if base.is_empty() { dir.display().to_string() } else { format!("{base}{sep}{}", dir.display()) }
}

#[cfg(not(windows))]
fn link_path() -> Option<PathBuf> {
    crate::home::dir().map(|h| h.join(".local").join("bin").join("cosmo"))
}

#[cfg(windows)]
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

/// `HKCU\Environment\Path` read with the given `RegGetValueW` flags;
/// `Ok(None)` when the user has no `Path` value at all. A failed read is
/// an error, not an empty value, so [`register`] never writes a `Path`
/// that holds only Cosmo's folder.
#[cfg(windows)]
fn read_user_path(flags: u32) -> Result<Option<String>> {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RegGetValueW};
    let (key, name) = (wide("Environment"), wide("Path"));
    let mut buf: Vec<u16> = vec![0; 4096];
    // An expanded value can come out longer than the size first asked for.
    for _ in 0..4 {
        let mut bytes = (buf.len() * 2) as u32;
        // SAFETY: the key and value names are NUL-terminated; `bytes` is the
        // buffer's size in bytes, and the call writes at most that much.
        let err = unsafe { RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), flags, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut bytes) };
        match err {
            ERROR_SUCCESS => {
                let n = (bytes as usize / 2).min(buf.len());
                let text = String::from_utf16_lossy(&buf[..n]);
                return Ok(Some(text.trim_end_matches('\0').trim().to_string()));
            }
            ERROR_MORE_DATA => buf = vec![0; bytes as usize / 2 + 512],
            ERROR_FILE_NOT_FOUND => return Ok(None),
            e => bail!("could not read the user Path (error {e})"),
        }
    }
    bail!("could not read the user Path (it kept growing)")
}

/// The user's `Path` (`HKCU\Environment`, `%VARS%` expanded), read from the
/// registry: the sidebar's setup guide asks every half minute, and starting
/// PowerShell for it each time cost a fifth of a second of a core.
#[cfg(windows)]
fn user_path() -> String {
    use windows_sys::Win32::System::Registry::RRF_RT_REG_SZ;
    read_user_path(RRF_RT_REG_SZ).ok().flatten().unwrap_or_default()
}

/// Store the user's `Path` as `REG_EXPAND_SZ` (the type Windows gives it),
/// then tell running programs (Explorer, and the terminals it starts) that
/// the environment changed.
#[cfg(windows)]
fn write_user_path(value: &str) -> Result<()> {
    use windows_sys::Win32::Foundation::{ERROR_SUCCESS, LPARAM};
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_EXPAND_SZ, RegSetKeyValueW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE};
    let (key, name, data) = (wide("Environment"), wide("Path"), wide(value));
    // SAFETY: the key and value names are NUL-terminated; `data` is the
    // value with its NUL, and the size given is its length in bytes.
    let err = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), REG_EXPAND_SZ, data.as_ptr().cast(), (data.len() * 2) as u32) };
    if err != ERROR_SUCCESS {
        bail!("could not write the user Path (error {err})");
    }
    let area = wide("Environment");
    let mut result = 0usize;
    // SAFETY: `area` is NUL-terminated and outlives the call; a window that
    // does not answer is skipped after a second (`SMTO_ABORTIFHUNG`).
    unsafe { SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0, area.as_ptr() as LPARAM, SMTO_ABORTIFHUNG, 1000, &mut result) };
    Ok(())
}

/// Where things stand now (blocking: on Windows it reads the user PATH).
pub fn state() -> State {
    let Some(cli) = crate::doctor::cosmo_cli().filter(|p| std::env::current_exe().ok().and_then(|e| e.parent().map(|d| p.starts_with(d))).unwrap_or(false)) else {
        return State::NoCli;
    };
    #[cfg(windows)]
    {
        let dir = cli.parent().map(Path::to_path_buf).unwrap_or_default();
        if path_has(&user_path(), &dir, true) { State::Registered(dir) } else { State::NotRegistered(dir) }
    }
    #[cfg(not(windows))]
    {
        let Some(link) = link_path() else { return State::NoCli };
        match std::fs::read_link(&link) {
            Ok(target) if target == cli => State::Registered(link),
            Ok(_) => State::Blocked(link),
            Err(_) if link.exists() => State::Blocked(link),
            Err(_) => State::NotRegistered(link),
        }
    }
}

/// Register the CLI (the user clicked). Returns where it now is.
pub fn register() -> Result<PathBuf> {
    let Some(cli) = crate::doctor::cosmo_cli() else { bail!("the cosmo command is not next to the app") };
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Registry::{RRF_NOEXPAND, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ};
        let dir = cli.parent().map(Path::to_path_buf).unwrap_or_default();
        // Already reachable, perhaps through a `%VAR%` entry: nothing to write.
        if path_has(&user_path(), &dir, true) {
            return Ok(dir);
        }
        // The folder is added to the value as stored, `%VARS%` unexpanded:
        // writing back the expanded text would freeze every
        // `%USERPROFILE%`-style entry at today's value.
        let raw = read_user_path(RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND)?.unwrap_or_default();
        write_user_path(&path_with(&raw, &dir, true))?;
        Ok(dir)
    }
    #[cfg(not(windows))]
    {
        let Some(link) = link_path() else { bail!("no home folder") };
        if std::fs::read_link(&link).is_ok_and(|t| t == cli) {
            return Ok(link);
        }
        if link.exists() || std::fs::symlink_metadata(&link).is_ok() {
            bail!("{} already exists and is not Cosmo's", link.display());
        }
        if let Some(parent) = link.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::os::unix::fs::symlink(&cli, &link)?;
        Ok(link)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_values_are_compared_and_extended_per_system() {
        let dir = Path::new(r"C:\Program Files\Cosmo");
        assert!(path_has(r"C:\Windows;c:\program files\cosmo\;D:\x", dir, true));
        assert!(!path_has(r"C:\Windows;C:\Program Files\Cosmo2", dir, true));
        assert_eq!(path_with(r"C:\Windows;", dir, true), r"C:\Windows;C:\Program Files\Cosmo");
        assert_eq!(path_with("", dir, true), r"C:\Program Files\Cosmo");
        let unix = Path::new("/opt/cosmo/bin");
        assert!(path_has("/usr/bin:/opt/cosmo/bin/", unix, false));
        assert!(!path_has("/usr/bin:/OPT/cosmo/bin", unix, false));
        assert_eq!(path_with("/usr/bin", unix, false), "/usr/bin:/opt/cosmo/bin");
        assert_eq!(path_with("/usr/bin:/opt/cosmo/bin", unix, false), "/usr/bin:/opt/cosmo/bin");
    }

    /// The registry read gives what PowerShell's `GetEnvironmentVariable`
    /// gave (the user's `Path`, variables expanded).
    #[cfg(windows)]
    #[test]
    fn the_user_path_reads_as_powershell_reads_it() {
        let shell = crate::process::run_limited(
            "powershell.exe",
            &["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "[Environment]::GetEnvironmentVariable('Path','User')"],
            &std::env::temp_dir(),
            &[],
            std::time::Duration::from_secs(20),
        );
        if let Ok(out) = shell {
            assert_eq!(super::user_path(), out.trim());
        }
    }
}
