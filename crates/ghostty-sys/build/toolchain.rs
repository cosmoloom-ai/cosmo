//! Finding the Zig compiler that builds libghostty-vt, and naming the Rust
//! target in Zig's terms.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// libghostty-vt's build files are written for this Zig release line.
pub const ZIG_LINE: &str = "0.16.";

/// A Zig executable and the version it reports.
pub struct Zig {
    pub exe: PathBuf,
    pub version: String,
}

impl Zig {
    pub fn command(&self) -> Command {
        Command::new(&self.exe)
    }

    /// Zig's own library folder (`zig env`'s `lib_dir`), where it keeps the
    /// clang builtin headers.
    #[cfg_attr(not(feature = "regenerate-bindings"), allow(dead_code))]
    pub fn lib_dir(&self) -> Option<PathBuf> {
        let out = self.command().arg("env").stderr(Stdio::null()).output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        // `zig env` prints a ZON struct: `.lib_dir = "C:\\zig\\lib",`.
        let line = text.lines().map(str::trim).find(|l| l.starts_with(".lib_dir"))?;
        let quoted = line.split_once('=')?.1.trim().trim_end_matches(',');
        let raw = quoted.strip_prefix('"')?.strip_suffix('"')?;
        Some(PathBuf::from(raw.replace("\\\\", "\\")))
    }
}

/// What `zig version` prints for `exe`, if it runs at all.
fn version_of(exe: &Path) -> Option<String> {
    let out = Command::new(exe).arg("version").stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned()).filter(|v| !v.is_empty())
}

fn exe_name() -> &'static str {
    if cfg!(windows) { "zig.exe" } else { "zig" }
}

/// Zig releases unpacked under `~/.local/zig/` (one folder per release, as
/// the release archives unpack), highest folder name first.
fn unpacked_releases() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    let Some(root) = home.map(|h| PathBuf::from(h).join(".local").join("zig")) else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(&root) else { return Vec::new() };
    let mut found: Vec<PathBuf> = entries.filter_map(Result::ok).map(|e| e.path().join(exe_name())).filter(|p| p.is_file()).collect();
    found.sort_by(|a, b| b.cmp(a));
    found
}

/// The Zig to build with: `$ZIG` when set (it must be the right release),
/// else the first Zig of the right release among the unpacked ones and the
/// one on PATH.
pub fn locate() -> Result<Zig, String> {
    const HELP: &str = "install Zig 0.16 and point ZIG at its zig executable (docs/development.md, Build)";
    if let Some(explicit) = std::env::var_os("ZIG").filter(|v| !v.is_empty()).map(PathBuf::from) {
        let version = version_of(&explicit).ok_or_else(|| format!("ZIG={} does not run; {HELP}", explicit.display()))?;
        if !version.starts_with(ZIG_LINE) {
            return Err(format!("ZIG={} is Zig {version}, libghostty-vt needs {ZIG_LINE}x; {HELP}", explicit.display()));
        }
        return Ok(Zig { exe: explicit, version });
    }
    let mut seen = Vec::new();
    for exe in unpacked_releases().into_iter().chain([PathBuf::from("zig")]) {
        match version_of(&exe) {
            Some(version) if version.starts_with(ZIG_LINE) => return Ok(Zig { exe, version }),
            Some(version) => seen.push(format!("{} ({version})", exe.display())),
            None => {}
        }
    }
    let seen = if seen.is_empty() { "no Zig found".to_owned() } else { format!("found only {}", seen.join(", ")) };
    Err(format!("libghostty-vt needs Zig {ZIG_LINE}x: {seen}; {HELP}"))
}

/// The Zig target for Cargo's `CARGO_CFG_TARGET_{ARCH,OS,ENV}`. Always given
/// explicitly: left to itself Zig compiles for the build machine's own CPU
/// (instructions older CPUs lack) and never for another system.
pub fn zig_target(arch: &str, os: &str, env: &str) -> Result<String, String> {
    let arch = match arch {
        "x86_64" | "aarch64" => arch,
        other => return Err(format!("ghostty-sys: CPU architecture {other} is not supported")),
    };
    let system = match (os, env) {
        ("linux", "gnu") => "linux-gnu",
        ("macos", _) => "macos",
        ("windows", "msvc") => "windows-msvc",
        (os, env) => return Err(format!("ghostty-sys: target {arch}-{os}-{env} is not supported")),
    };
    Ok(format!("{arch}-{system}"))
}
