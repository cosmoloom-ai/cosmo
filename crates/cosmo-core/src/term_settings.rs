//! The terminals' settings (Settings › Terminal), kept in `terminal.json`
//! next to `config.json` (`AppConfig::dir()`, which honours
//! `COSMO_CONFIG_DIR`). Every terminal reads the one shared copy
//! ([`get`]); a change is saved and seen by the next frame ([`set`],
//! [`generation`]).
//!
//! What it holds: the font, its size and line height, the cursor shape;
//! copying on select and the "Copied" notice; whether programs may write
//! the clipboard (OSC 52) or show inline images; the scrollback length;
//! the wheel speed; macOS Option as Alt; the veil over unfocused split
//! panes; what a click on a link does; which shell starts, with which
//! arguments, as a login shell or not, and in which folder; the
//! running-terminal limit; the floating terminal's folder; the colour
//! theme (built in or imported) and saved Quick Commands.

use crate::config::AppConfig;
use crate::store::{read_json, replace_json};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, OnceLock, RwLock};

/// The cursor's look: the program's choice (`Default`) or always one shape.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CursorStyle {
    #[default]
    Default,
    Block,
    Bar,
    Underline,
}

/// Which shell a new terminal runs (Default shell list).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShellChoice {
    /// Policy: `$SHELL` (else `/bin/sh`); on Windows `pwsh.exe` on
    /// PATH, else `powershell.exe`.
    #[default]
    System,
    PowerShell,
    Cmd,
    Wsl,
    /// [`TerminalSettings::custom_shell`] with [`TerminalSettings::shell_args`].
    Custom,
}

/// Login shells: `Auto` = on macOS only.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShellMode {
    #[default]
    Auto,
    Login,
    NonLogin,
}

/// Where a new terminal starts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NewCwd {
    /// The focused terminal's folder for a split, else the workspace (or the
    /// worktree it was opened for).
    #[default]
    Follow,
    /// The home folder.
    Home,
    /// The workspace root, always.
    Workspace,
    /// [`TerminalSettings::cwd_path`].
    Path,
}

/// A saved command (Quick Commands): run in a new terminal, or typed
/// into the current one.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct QuickCommand {
    pub label: String,
    pub command: String,
    /// Press Enter after typing it ("append Enter", on).
    pub enter: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TerminalSettings {
    /// Empty: the bundled JetBrains Mono.
    pub font_family: String,
    pub font_size: f32,
    /// Cell height multiplier, 0.8..2.
    pub line_height: f32,
    pub cursor_style: CursorStyle,
    pub copy_on_select: bool,
    /// The "Copied" notice after a copy.
    pub copied_toast: bool,
    /// Programs may set the clipboard (OSC 52 writes; reads are never answered).
    pub clipboard_write: bool,
    /// Programs may show images: Kitty graphics, Sixel and iTerm2 files
    /// ("Inline Images", on).
    /// Off, terminals stop advertising image support. New terminals.
    pub inline_images: bool,
    pub scrollback_lines: u32,
    /// Wheel and trackpad multiplier, 0.1..5.
    pub scroll_speed: f32,
    /// macOS: Option is Alt (Meta) instead of typing characters (á, €).
    pub option_as_alt: bool,
    /// Unfocused panes of a split are faded (a veil).
    pub pane_veil: bool,
    /// A plain click on a link shows Open / Copy link; Ctrl/Cmd+click
    /// always opens it.
    pub link_actions: bool,
    /// Web links open in Cosmo's browser pane (a tab) instead of the
    /// system's browser; Shift with the click does it either way.
    pub links_in_cosmo: bool,
    /// Right-clicks go to a program that tracks the mouse instead of the
    /// menu ("Send right-clicks to pane").
    pub right_click_to_programs: bool,
    pub shell: ShellChoice,
    pub custom_shell: String,
    /// Arguments for a custom shell, one per line (`-l` by default).
    pub shell_args: Vec<String>,
    pub shell_mode: ShellMode,
    pub new_cwd: NewCwd,
    pub cwd_path: String,
    /// Most terminals running at once on this computer (0: automatic).
    pub max_terminals: u32,
    /// The floating terminal's folder (`~` by default).
    pub floating_cwd: String,
    /// The terminal colour theme by name; empty: Cosmo's own (follows the app).
    pub theme: String,
    /// Themes imported from Ghostty or Warp.
    pub imported_themes: Vec<crate::term_themes::NamedTheme>,
    pub quick_commands: Vec<QuickCommand>,
    /// Terminal text zoom (Ctrl/Cmd + `+` / `-` / `0`).
    pub zoom: f32,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            font_family: String::new(),
            font_size: 13.0,
            line_height: 1.0,
            cursor_style: CursorStyle::Default,
            copy_on_select: true,
            copied_toast: true,
            clipboard_write: true,
            inline_images: true,
            scrollback_lines: 10_000,
            scroll_speed: 1.0,
            option_as_alt: false,
            pane_veil: true,
            link_actions: true,
            links_in_cosmo: false,
            right_click_to_programs: false,
            shell: ShellChoice::System,
            custom_shell: String::new(),
            shell_args: vec!["-l".into()],
            shell_mode: ShellMode::Auto,
            new_cwd: NewCwd::Follow,
            cwd_path: String::new(),
            max_terminals: 0,
            floating_cwd: "~".into(),
            theme: String::new(),
            imported_themes: Vec::new(),
            quick_commands: Vec::new(),
            zoom: 1.0,
        }
    }
}

pub const MIN_FONT: f32 = 6.0;
pub const MAX_FONT: f32 = 48.0;
pub const MIN_SCROLLBACK: u32 = 100;
pub const MAX_SCROLLBACK: u32 = 1_000_000;

impl TerminalSettings {
    /// Values inside their ranges (a hand-edited file can hold anything).
    pub fn clamped(mut self) -> Self {
        let fin = |v: f32, d: f32| if v.is_finite() { v } else { d };
        self.font_size = fin(self.font_size, 13.0).clamp(MIN_FONT, MAX_FONT);
        self.line_height = fin(self.line_height, 1.0).clamp(0.8, 2.0);
        self.scroll_speed = fin(self.scroll_speed, 1.0).clamp(0.1, 5.0);
        self.zoom = fin(self.zoom, 1.0).clamp(0.5, 3.0);
        self.scrollback_lines = self.scrollback_lines.clamp(MIN_SCROLLBACK, MAX_SCROLLBACK);
        self
    }

    /// The font size terminals draw at: the setting times the zoom.
    pub fn text_size(&self) -> f32 {
        (self.font_size * self.zoom).clamp(MIN_FONT, MAX_FONT * 2.0)
    }

    /// Running-terminal limit (half the system's, at most 4096; 256
    /// when unknown). 0 in the file means that automatic value.
    pub fn terminal_limit(&self) -> usize {
        if self.max_terminals > 0 {
            return self.max_terminals as usize;
        }
        256
    }

    /// The folder a new terminal starts in, for `follow` (the focused
    /// terminal's folder or the workspace's) and `workspace` (the root).
    pub fn start_dir(&self, follow: &Path, workspace: &Path) -> PathBuf {
        match self.new_cwd {
            NewCwd::Follow => follow.to_path_buf(),
            NewCwd::Workspace => workspace.to_path_buf(),
            NewCwd::Home => home().unwrap_or_else(|| follow.to_path_buf()),
            NewCwd::Path => {
                let p = expand_home(self.cwd_path.trim());
                if p.as_os_str().is_empty() || !p.is_dir() { follow.to_path_buf() } else { p }
            }
        }
    }
}

/// The user's home folder ([`crate::home`]).
pub fn home() -> Option<PathBuf> {
    crate::home::dir().filter(|p| !p.as_os_str().is_empty())
}

/// `~` and `~/x` as the home folder.
pub fn expand_home(path: &str) -> PathBuf {
    match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => match home() {
            Some(h) => h.join(rest.trim_start_matches(['/', '\\'])),
            None => PathBuf::from(path),
        },
        _ => PathBuf::from(path),
    }
}

fn file() -> PathBuf {
    AppConfig::dir().join("terminal.json")
}

fn cell() -> &'static RwLock<TerminalSettings> {
    static CELL: OnceLock<RwLock<TerminalSettings>> = OnceLock::new();
    CELL.get_or_init(|| RwLock::new(read_json::<TerminalSettings>(&file()).clamped()))
}

static GENERATION: AtomicU64 = AtomicU64::new(1);

/// The current settings.
pub fn get() -> TerminalSettings {
    cell().read().map(|s| s.clone()).unwrap_or_default()
}

/// The chosen terminal theme, if one is (read every frame, so without a
/// copy of the whole settings, and with the built-in themes made once
/// rather than all of them per lookup). Imported themes come first, as in
/// [`crate::term_themes::find`].
pub fn chosen_theme() -> Option<crate::term_themes::NamedTheme> {
    static BUILTIN: LazyLock<Vec<crate::term_themes::NamedTheme>> = LazyLock::new(crate::term_themes::builtin);
    let s = cell().read().ok()?;
    if s.theme.is_empty() {
        return None;
    }
    s.imported_themes.iter().chain(BUILTIN.iter()).find(|t| t.name == s.theme).cloned()
}

/// macOS: Option is Alt (read on every key, so without a copy).
pub fn option_as_alt() -> bool {
    cell().read().map(|s| s.option_as_alt).unwrap_or(false)
}

/// Changes whenever the settings change: a view re-reads them when it moves.
pub fn generation() -> u64 {
    GENERATION.load(Ordering::Relaxed)
}

/// Change the settings and save them.
pub fn set(f: impl FnOnce(&mut TerminalSettings)) {
    let saved = match cell().write() {
        Ok(mut s) => {
            f(&mut s);
            *s = s.clone().clamped();
            s.clone()
        }
        Err(_) => return,
    };
    GENERATION.fetch_add(1, Ordering::Relaxed);
    if let Err(e) = replace_json(&file(), &saved) {
        crate::store::log_warn(&format!("terminal settings not saved: {e:#}"));
    }
}

/// A workspace's own Quick Commands (Project scope), in
/// `.cosmo/quick-commands.json`.
pub fn project_commands(cosmo_dir: &Path) -> Vec<QuickCommand> {
    read_json(&cosmo_dir.join("quick-commands.json"))
}

pub fn save_project_commands(cosmo_dir: &Path, list: &[QuickCommand]) -> anyhow::Result<()> {
    crate::store::write_json(&cosmo_dir.join("quick-commands.json"), &list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_or_partial_files_keep_defaults_and_values_are_clamped() {
        let s: TerminalSettings = serde_json::from_str(r#"{"font_size": 99, "line_height": 0.1, "scrollback_lines": 5}"#).unwrap();
        let s = s.clamped();
        assert_eq!((s.font_size, s.line_height, s.scrollback_lines), (MAX_FONT, 0.8, MIN_SCROLLBACK));
        assert!(s.copy_on_select && s.clipboard_write && s.copied_toast);
        assert_eq!(s.shell, ShellChoice::System);
        assert_eq!(s.floating_cwd, "~");
        let s: TerminalSettings = serde_json::from_str(r#"{"shell":"wsl","new_cwd":"home","cursor_style":"bar"}"#).unwrap();
        assert_eq!((s.shell, s.new_cwd, s.cursor_style), (ShellChoice::Wsl, NewCwd::Home, CursorStyle::Bar));
    }

    #[test]
    fn start_folder_follows_the_policy() {
        let dir = std::env::temp_dir();
        let ws = dir.join("ws-root");
        let mut s = TerminalSettings::default();
        assert_eq!(s.start_dir(&dir, &ws), dir);
        s.new_cwd = NewCwd::Workspace;
        assert_eq!(s.start_dir(&dir, &ws), ws);
        s.new_cwd = NewCwd::Path;
        s.cwd_path = "/definitely/not/here".into();
        assert_eq!(s.start_dir(&dir, &ws), dir, "a missing folder falls back");
        s.cwd_path = dir.display().to_string();
        assert_eq!(s.start_dir(&ws, &ws), dir);
        assert_eq!(TerminalSettings { zoom: 2.0, ..Default::default() }.text_size(), 26.0);
    }
}
