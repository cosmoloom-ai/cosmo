//! The background core: a small process that owns the PTYs of agents and
//! terminals, so they keep running when Cosmo's window closes. The window
//! shows and arranges them; the core runs them.
//!
//! - It is the app's own program started as `cosmo-desktop --pty-daemon`,
//!   on demand, one per user (per config folder): a lock file in
//!   `<config dir>/ptyd/` keeps a second one from starting. On Windows it
//!   runs from a copy in `<config dir>/ptyd/bin`, so an update can replace
//!   the installed program while the core keeps running; the updated app
//!   attaches to it when it speaks the same [`PROTOCOL`].
//! - The app attaches over a local socket ([`ipc`]: a Unix socket, a named
//!   pipe on Windows) after proving it may (a token in `ptyd.json`, a file
//!   only the user can read). Frames carry JSON requests and replies, and
//!   raw terminal output and input.
//! - The core runs a terminal emulator per PTY (the same Ghostty one), so it
//!   answers the programs' queries while no window is attached and hands an
//!   attaching window the screen and history as they are ([`crate::vt::Vt::snapshot`]),
//!   then the live output.
//! - Closing the window detaches; the next start attaches again, warm.
//!   "Quit completely" stops every session and the core. With no
//!   window attached and nothing running it ends by itself after a minute.
//!
//! [`crate::term`] keeps the `TermSession` API: a session is backed by a
//! PTY in this process or by one in the core.

pub mod client;
pub mod ipc;
pub mod server;

pub use client::{Client, Sink};

use crate::vt::{Rgb, Theme};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// The protocol generation. A core of another generation is left running
/// (its sessions are the user's); new sessions then run in the app.
pub const PROTOCOL: u32 = 1;

/// JSON requests, replies and events.
pub const TAG_JSON: u8 = 1;
/// Terminal output (core → app): key, bytes.
pub const TAG_OUTPUT: u8 = 2;
/// Typed input (app → core): key, bytes.
pub const TAG_INPUT: u8 = 3;
/// The screen as it is when a window attaches: key, size, exit, VT bytes.
pub const TAG_SNAPSHOT: u8 = 4;
/// A restored terminal's saved screen (app → core): key, VT bytes. Sent
/// just before the session's [`Op::Spawn`] on the same connection, it is
/// written into the session's emulator before the program's first output:
/// the core keeps it, and a window that attaches later gets it back. A
/// core older than this frame ignores it, as every core ignores a frame it
/// does not know (the window still shows the history it wrote itself).
pub const TAG_HISTORY: u8 = 5;

/// The core's folder: `<config dir>/ptyd`.
pub fn default_dir() -> PathBuf {
    crate::config::AppConfig::dir().join("ptyd")
}

/// What `ptyd.json` says about the running core.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Info {
    pub pid: u32,
    pub protocol: u32,
    pub version: String,
    pub token: String,
}

pub fn info_path(dir: &Path) -> PathBuf {
    dir.join("ptyd.json")
}

pub fn read_info(dir: &Path) -> Option<Info> {
    let text = std::fs::read_to_string(info_path(dir)).ok()?;
    serde_json::from_str(&text).ok()
}

/// A request to the core. `seq` 0 asks for no reply.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Request {
    pub seq: u64,
    #[serde(flatten)]
    pub op: Op,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Hello { token: String, protocol: u32 },
    Spawn { key: String, program: String, args: Vec<String>, cwd: PathBuf, env: Vec<(String, String)>, cols: u16, rows: u16, meta: Value },
    Attach { key: String },
    Detach { key: String },
    Resize { key: String, cols: u16, rows: u16, cell_w: u32, cell_h: u32 },
    Kill { key: String },
    /// Kill if running, then drop the session.
    Forget { key: String },
    List,
    Theme { theme: WireTheme },
    /// Quit completely: every session stops, then the core.
    Shutdown,
}

/// From the core.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Reply {
        seq: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default)]
        data: Value,
    },
    Exited { key: String, success: bool },
}

/// A session the core runs.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionInfo {
    pub key: String,
    pub pid: Option<u32>,
    pub program: String,
    pub cwd: PathBuf,
    /// Unix time it started.
    pub started: i64,
    /// `Some(success)` once its program ended.
    pub exited: Option<bool>,
    /// What the app noted about it (workspace, kind).
    pub meta: Value,
    /// Windows attached now.
    pub attached: usize,
}

/// A terminal theme on the wire.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WireTheme {
    pub fg: [u8; 3],
    pub bg: [u8; 3],
    pub cursor: [u8; 3],
    pub selection_bg: [u8; 3],
    pub palette16: Vec<[u8; 3]>,
    pub minimum_contrast: f32,
}

impl From<&Theme> for WireTheme {
    fn from(t: &Theme) -> Self {
        let c = |r: Rgb| [r.0, r.1, r.2];
        WireTheme {
            fg: c(t.fg),
            bg: c(t.bg),
            cursor: c(t.cursor),
            selection_bg: c(t.selection_bg),
            palette16: t.palette16.iter().map(|r| c(*r)).collect(),
            minimum_contrast: t.minimum_contrast,
        }
    }
}

impl WireTheme {
    pub fn theme(&self) -> Theme {
        let c = |a: [u8; 3]| Rgb(a[0], a[1], a[2]);
        let mut t = Theme::dark();
        t.fg = c(self.fg);
        t.bg = c(self.bg);
        t.cursor = c(self.cursor);
        t.selection_bg = c(self.selection_bg);
        for (i, p) in self.palette16.iter().take(16).enumerate() {
            t.palette16[i] = c(*p);
        }
        t.minimum_contrast = self.minimum_contrast;
        t
    }
}

/// `[u16 key length][key][rest]`.
pub fn keyed(key: &str, rest: &[u8]) -> Vec<u8> {
    let k = key.as_bytes();
    let mut out = Vec::with_capacity(2 + k.len() + rest.len());
    out.extend_from_slice(&(k.len().min(u16::MAX as usize) as u16).to_le_bytes());
    out.extend_from_slice(&k[..k.len().min(u16::MAX as usize)]);
    out.extend_from_slice(rest);
    out
}

/// The key and the rest of a keyed body.
pub fn unkey(body: &[u8]) -> Option<(String, &[u8])> {
    let n = u16::from_le_bytes([*body.first()?, *body.get(1)?]) as usize;
    let key = std::str::from_utf8(body.get(2..2 + n)?).ok()?.to_string();
    Some((key, &body[2 + n..]))
}

/// A secret the app proves it may attach with: 256 bits from the
/// operating system's randomness (std's hash keys are seeded from it).
pub fn new_token() -> String {
    use sha2::{Digest, Sha256};
    use std::hash::{BuildHasher, Hasher};
    let mut h = Sha256::new();
    for i in 0..8u64 {
        let mut s = std::collections::hash_map::RandomState::new().build_hasher();
        s.write_u64(i);
        h.update(s.finish().to_le_bytes());
    }
    h.update(std::process::id().to_le_bytes());
    h.update(format!("{:?}", std::time::SystemTime::now()).as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests;
