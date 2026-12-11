//! WSL distros as machines (Windows). A WSL workspace is a folder of the
//! distro's `\\wsl.localhost\<distro>\…` share: Cosmo's files and git read
//! it from Windows, while its terminals and agents run inside Linux through
//! `wsl.exe -d <distro> --cd <folder>`.
//!
//! The distros are listed read-only with `wsl.exe --list --verbose` and
//! `--list --running --quiet`. The state column of the verbose list is in
//! the system's language, so whether a distro runs comes from the second
//! list. `wsl.exe` writes UTF-16 unless `WSL_UTF8=1` is set; both are read.

use std::path::{Path, PathBuf};

/// A distro registered with WSL.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Distro {
    pub name: String,
    pub default: bool,
    pub running: bool,
    /// WSL 1 or 2; 0 when the list did not say.
    pub version: u8,
}

/// `wsl.exe` output as plain text: NUL bytes of UTF-16 read as UTF-8 and
/// byte-order marks removed.
pub fn clean(text: &str) -> String {
    text.replace(['\0', '\u{feff}'], "")
}

/// One row of `wsl -l -v`: `[*] NAME STATE VERSION`, where the name may
/// hold spaces and the state is one word in any language.
fn verbose_row(line: &str) -> Option<Distro> {
    let line = line.trim();
    let (default, line) = match line.strip_prefix('*') {
        Some(rest) => (true, rest.trim_start()),
        None => (false, line),
    };
    let (rest, version) = line.rsplit_once(char::is_whitespace)?;
    let (name, _state) = rest.trim_end().rsplit_once(char::is_whitespace)?;
    let name = name.trim();
    (!name.is_empty()).then(|| Distro { name: name.to_string(), default, running: false, version: version.trim().parse().unwrap_or(0) })
}

/// `wsl -l -v`: a heading, then one row per distro.
pub fn parse_verbose(text: &str) -> Vec<Distro> {
    clean(text).lines().skip(1).filter_map(verbose_row).collect()
}

/// `wsl -l -q` or `wsl -l --running -q`: a name per line.
pub fn parse_quiet(text: &str) -> Vec<String> {
    clean(text).lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

/// Run `wsl.exe` briefly (Windows only), its output.
fn ask_wsl(args: &[&str]) -> Option<String> {
    if !cfg!(windows) {
        return None;
    }
    crate::process::run_limited("wsl.exe", args, &std::env::temp_dir(), &[("WSL_UTF8", "1")], std::time::Duration::from_secs(8)).ok()
}

/// The registered distros with the running ones marked; none without WSL.
/// Blocks.
pub fn distros() -> Vec<Distro> {
    let Some(table) = ask_wsl(&["--list", "--verbose"]) else { return vec![] };
    let running = ask_wsl(&["--list", "--running", "--quiet"]).map(|t| parse_quiet(&t)).unwrap_or_default();
    parse_verbose(&table)
        .into_iter()
        .map(|d| Distro { running: running.iter().any(|r| r.eq_ignore_ascii_case(&d.name)), ..d })
        .collect()
}

/// `\\wsl.localhost\Ubuntu\home\me\proj` (also `\\wsl$\…`, the
/// `\\?\UNC\wsl.localhost\…` form and forward slashes) → (`Ubuntu`,
/// `/home/me/proj`). Anything else → `None`.
pub fn split_unc(path: &Path) -> Option<(String, String)> {
    let text = path.to_string_lossy().replace('/', "\\");
    let after = [r"\\?\UNC\", r"UNC\", r"\\"].iter().find_map(|p| text.strip_prefix(p))?;
    let mut parts = after.split('\\');
    let server = parts.next()?;
    if !["wsl.localhost", "wsl$"].iter().any(|s| server.eq_ignore_ascii_case(s)) {
        return None;
    }
    let distro = parts.next().filter(|d| !d.is_empty())?;
    let inside: Vec<&str> = parts.filter(|p| !p.is_empty()).collect();
    Some((distro.to_string(), format!("/{}", inside.join("/"))))
}

/// The share path of the Linux folder `linux` of `distro`.
pub fn unc(distro: &str, linux: &str) -> PathBuf {
    let inside = linux.split('/').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("\\");
    PathBuf::from(format!(r"\\wsl.localhost\{distro}\{inside}"))
}

/// A shell in the distro, in `linux` (wsl.exe starts the user's own shell).
pub fn shell_argv(distro: &str, linux: &str) -> (String, Vec<String>) {
    ("wsl.exe".to_string(), ["-d", distro, "--cd", linux].map(String::from).to_vec())
}

/// The shell line `cmdline` in `linux`, through the distro user's login
/// shell so its PATH finds the agent. `/bin/sh` passes the line on as `$0`.
pub fn exec_argv(distro: &str, linux: &str, cmdline: &str) -> (String, Vec<String>) {
    let login = "exec \"${SHELL:-/bin/sh}\" -lc \"$0\"";
    ("wsl.exe".to_string(), ["-d", distro, "--cd", linux, "--exec", "/bin/sh", "-c", login, cmdline].map(String::from).to_vec())
}

/// The distro user's home folder (what `~` is in a folder typed for a WSL
/// workspace). Blocks, and starts the distro.
pub fn home(distro: &str) -> Option<String> {
    let out = ask_wsl(&["-d", distro, "--exec", "/bin/sh", "-c", "printf '%s' \"$HOME\""])?;
    let home = clean(&out).trim().to_string();
    home.starts_with('/').then_some(home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distro_lists_in_either_encoding() {
        let table = "  NAME                   STATE           VERSION\r\n* Ubuntu-24.04           Running         2\r\n  Debian GNU Linux       Beendet         1\r\n  docker-desktop         Stopped         2\r\n";
        let wide: String = table.chars().flat_map(|c| [c, '\0']).collect();
        for text in [table.to_string(), format!("\u{feff}{wide}")] {
            let l = parse_verbose(&text);
            assert_eq!(l.len(), 3);
            assert_eq!(l[0], Distro { name: "Ubuntu-24.04".into(), default: true, running: false, version: 2 });
            assert_eq!((l[1].name.as_str(), l[1].default, l[1].version), ("Debian GNU Linux", false, 1));
            assert_eq!(l[2].name, "docker-desktop");
        }
        assert_eq!(parse_quiet("Ubuntu\r\n\r\n docker-desktop \r\n"), ["Ubuntu", "docker-desktop"]);
        assert!(parse_verbose("NAME STATE VERSION\n\n   \n").is_empty());
    }

    #[test]
    fn share_paths() {
        assert_eq!(split_unc(Path::new(r"\\wsl.localhost\Ubuntu\home\me\proj")), Some(("Ubuntu".into(), "/home/me/proj".into())));
        assert_eq!(split_unc(Path::new(r"\\WSL$\Ubuntu")), Some(("Ubuntu".into(), "/".into())));
        assert_eq!(split_unc(Path::new(r"\\?\UNC\wsl.localhost\Debian\srv\")), Some(("Debian".into(), "/srv".into())));
        assert_eq!(split_unc(Path::new("//wsl.localhost/Ubuntu/tmp/x")), Some(("Ubuntu".into(), "/tmp/x".into())));
        assert_eq!(split_unc(Path::new(r"\\wsl.localhost\")), None);
        assert_eq!(split_unc(Path::new(r"\\fileserver\share\x")), None);
        assert_eq!(split_unc(Path::new(r"D:\work")), None);
        assert_eq!(unc("Ubuntu", "/home/me/proj"), PathBuf::from(r"\\wsl.localhost\Ubuntu\home\me\proj"));
        assert_eq!(unc("Ubuntu", "/"), PathBuf::from(r"\\wsl.localhost\Ubuntu\"));
    }

    #[test]
    fn command_lines() {
        assert_eq!(shell_argv("Ubuntu", "/home/me").1, ["-d", "Ubuntu", "--cd", "/home/me"]);
        let (program, a) = exec_argv("Ubuntu", "/srv", "codex --model 'a b'");
        assert_eq!(program, "wsl.exe");
        assert_eq!(a[..6], ["-d", "Ubuntu", "--cd", "/srv", "--exec", "/bin/sh"]);
        assert_eq!(a.last().map(String::as_str), Some("codex --model 'a b'"));
    }
}
