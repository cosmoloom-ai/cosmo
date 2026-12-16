//! Terminal colour themes (theme library, Settings › Terminal ›
//! Theme) and the importers: a Ghostty config (its colours,
//! `theme =` resolved from Ghostty's theme folders, font and cursor)
//! and Warp YAML themes (Warp's theme folders, or any `.yaml` file).
//!
//! A theme is plain data (hex colours) so it can be saved in the terminal
//! settings; `vt::Theme` is built from it by the app.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct NamedTheme {
    pub name: String,
    pub fg: String,
    pub bg: String,
    pub cursor: String,
    pub selection: String,
    /// ANSI 0-15; an empty entry keeps the app's colour.
    pub palette: Vec<String>,
}

impl NamedTheme {
    /// A colour as `(r, g, b)`.
    pub fn rgb(hex: &str) -> Option<(u8, u8, u8)> {
        let h = hex.trim().trim_start_matches('#');
        let h = if h.len() == 3 { h.chars().flat_map(|c| [c, c]).collect::<String>() } else { h.to_string() };
        if h.len() != 6 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let v = u32::from_str_radix(&h, 16).ok()?;
        Some(((v >> 16) as u8, (v >> 8) as u8, v as u8))
    }

    /// A dark background (light text on it).
    pub fn is_dark(&self) -> bool {
        Self::rgb(&self.bg).is_none_or(|(r, g, b)| (r as u32 * 299 + g as u32 * 587 + b as u32 * 114) / 1000 < 128)
    }

    fn usable(&self) -> bool {
        Self::rgb(&self.bg).is_some() && Self::rgb(&self.fg).is_some()
    }
}

fn theme(name: &str, fg: &str, bg: &str, cursor: &str, selection: &str, palette: [&str; 16]) -> NamedTheme {
    NamedTheme {
        name: name.into(),
        fg: fg.into(),
        bg: bg.into(),
        cursor: cursor.into(),
        selection: selection.into(),
        palette: palette.iter().map(|c| format!("#{c}")).collect(),
    }
}

/// The built-in themes (Ghostty's theme files of the same names).
pub fn builtin() -> Vec<NamedTheme> {
    vec![
        theme(
            "Catppuccin Mocha",
            "#cdd6f4",
            "#1e1e2e",
            "#f5e0dc",
            "#585b70",
            ["45475a", "f38ba8", "a6e3a1", "f9e2af", "89b4fa", "f5c2e7", "94e2d5", "bac2de", "585b70", "f38ba8", "a6e3a1", "f9e2af", "89b4fa", "f5c2e7", "94e2d5", "a6adc8"],
        ),
        theme(
            "Catppuccin Latte",
            "#4c4f69",
            "#eff1f5",
            "#dc8a78",
            "#acb0be",
            ["5c5f77", "d20f39", "40a02b", "df8e1d", "1e66f5", "ea76cb", "179299", "acb0be", "6c6f85", "d20f39", "40a02b", "df8e1d", "1e66f5", "ea76cb", "179299", "bcc0cc"],
        ),
        theme(
            "Dracula",
            "#f8f8f2",
            "#282a36",
            "#f8f8f2",
            "#44475a",
            ["21222c", "ff5555", "50fa7b", "f1fa8c", "bd93f9", "ff79c6", "8be9fd", "f8f8f2", "6272a4", "ff6e6e", "69ff94", "ffffa5", "d6acff", "ff92df", "a4ffff", "ffffff"],
        ),
        theme(
            "Gruvbox Dark",
            "#ebdbb2",
            "#282828",
            "#ebdbb2",
            "#665c54",
            ["282828", "cc241d", "98971a", "d79921", "458588", "b16286", "689d6a", "a89984", "928374", "fb4934", "b8bb26", "fabd2f", "83a598", "d3869b", "8ec07c", "ebdbb2"],
        ),
        theme(
            "Nord",
            "#d8dee9",
            "#2e3440",
            "#eceff4",
            "#434c5e",
            ["3b4252", "bf616a", "a3be8c", "ebcb8b", "81a1c1", "b48ead", "88c0d0", "e5e9f0", "4c566a", "bf616a", "a3be8c", "ebcb8b", "81a1c1", "b48ead", "8fbcbb", "eceff4"],
        ),
        theme(
            "One Dark",
            "#abb2bf",
            "#282c34",
            "#528bff",
            "#3e4451",
            ["282c34", "e06c75", "98c379", "e5c07b", "61afef", "c678dd", "56b6c2", "abb2bf", "5c6370", "e06c75", "98c379", "e5c07b", "61afef", "c678dd", "56b6c2", "ffffff"],
        ),
        theme(
            "Solarized Dark",
            "#839496",
            "#002b36",
            "#93a1a1",
            "#073642",
            ["073642", "dc322f", "859900", "b58900", "268bd2", "d33682", "2aa198", "eee8d5", "002b36", "cb4b16", "586e75", "657b83", "839496", "6c71c4", "93a1a1", "fdf6e3"],
        ),
        theme(
            "Solarized Light",
            "#657b83",
            "#fdf6e3",
            "#586e75",
            "#eee8d5",
            ["073642", "dc322f", "859900", "b58900", "268bd2", "d33682", "2aa198", "eee8d5", "002b36", "cb4b16", "586e75", "657b83", "839496", "6c71c4", "93a1a1", "fdf6e3"],
        ),
        theme(
            "Tokyo Night",
            "#c0caf5",
            "#1a1b26",
            "#c0caf5",
            "#283457",
            ["15161e", "f7768e", "9ece6a", "e0af68", "7aa2f7", "bb9af7", "7dcfff", "a9b1d6", "414868", "f7768e", "9ece6a", "e0af68", "7aa2f7", "bb9af7", "7dcfff", "c0caf5"],
        ),
    ]
}

/// [`builtin`], made once and shared: a lookup by name built every theme
/// anew each time.
pub fn builtin_shared() -> &'static [NamedTheme] {
    static BUILTIN: LazyLock<Vec<NamedTheme>> = LazyLock::new(builtin);
    &BUILTIN
}

/// A theme by name: imported ones first, then the built-in ones.
pub fn find(name: &str, imported: &[NamedTheme]) -> Option<NamedTheme> {
    if name.is_empty() {
        return None;
    }
    imported.iter().chain(builtin_shared()).find(|t| t.name == name).cloned()
}

/// `#rrggbb`, from `rrggbb`, `#rgb` or `#rrggbb`.
fn hex(v: &str) -> Option<String> {
    let (r, g, b) = NamedTheme::rgb(v.trim().trim_matches(['"', '\'']))?;
    Some(format!("#{r:02x}{g:02x}{b:02x}"))
}

// ---- Ghostty ----------------------------------------------------------------

/// What a Ghostty config brings ("Import from Ghostty": theme, font,
/// cursor).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GhosttyImport {
    pub theme: Option<NamedTheme>,
    pub font_family: Option<String>,
    pub font_size: Option<f32>,
    /// `block`, `bar`, `underline` (Ghostty's `cursor-style`).
    pub cursor_style: Option<String>,
}

/// Ghostty's config files, in the order it reads them (discovery):
/// XDG (`$XDG_CONFIG_HOME` or `~/.config`, `%LOCALAPPDATA%` on Windows),
/// then macOS' Application Support; `config` before `config.ghostty`.
pub fn ghostty_config_paths() -> Vec<PathBuf> {
    let Some(home) = crate::term_settings::home() else { return Vec::new() };
    let xdg = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).filter(|p| !p.as_os_str().is_empty());
    let mut dirs = Vec::new();
    if cfg!(windows) {
        dirs.push(xdg.or_else(crate::home::local_app_data).unwrap_or(home.clone()).join("ghostty"));
        if let Some(roaming) = crate::home::app_data() {
            dirs.push(roaming.join("ghostty"));
        }
    } else {
        dirs.push(xdg.unwrap_or_else(|| home.join(".config")).join("ghostty"));
        if cfg!(target_os = "macos") {
            dirs.push(home.join("Library/Application Support/com.mitchellh.ghostty"));
        }
    }
    dirs.into_iter().flat_map(|d| [d.join("config"), d.join("config.ghostty")]).filter(|p| p.is_file()).collect()
}

/// Folders Ghostty looks for a named theme in.
fn ghostty_theme_dirs(config: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(dir) = config.parent() {
        dirs.push(dir.join("themes"));
    }
    if let Some(res) = std::env::var_os("GHOSTTY_RESOURCES_DIR") {
        dirs.push(PathBuf::from(res).join("themes"));
    }
    if cfg!(target_os = "macos") {
        dirs.push(PathBuf::from("/Applications/Ghostty.app/Contents/Resources/ghostty/themes"));
    } else if cfg!(unix) {
        dirs.push(PathBuf::from("/usr/share/ghostty/themes"));
        dirs.push(PathBuf::from("/usr/local/share/ghostty/themes"));
    }
    dirs
}

/// The colour keys of a Ghostty config (or theme file) onto `t`.
fn ghostty_colors(text: &str, t: &mut NamedTheme) {
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim(), value.trim());
        match key {
            "background" => t.bg = hex(value).unwrap_or_default(),
            "foreground" => t.fg = hex(value).unwrap_or_default(),
            "cursor-color" => t.cursor = hex(value).unwrap_or_default(),
            "selection-background" => t.selection = hex(value).unwrap_or_default(),
            "palette" => {
                if let Some((i, c)) = value.split_once('=')
                    && let (Ok(i), Some(c)) = (i.trim().parse::<usize>(), hex(c))
                    && i < 16
                {
                    if t.palette.len() < 16 {
                        t.palette.resize(16, String::new());
                    }
                    t.palette[i] = c;
                }
            }
            _ => {}
        }
    }
}

/// Parse a Ghostty config. `theme = name` (or `light:a,dark:b`, the dark one
/// taken) is read from `theme_dirs`; the config's own colours go over it.
pub fn parse_ghostty(text: &str, name: &str, theme_dirs: &[PathBuf]) -> GhosttyImport {
    let mut out = GhosttyImport::default();
    let mut t = NamedTheme { name: name.to_string(), ..Default::default() };
    for line in text.lines() {
        let line = line.trim();
        let Some((key, value)) = line.split_once('=') else { continue };
        let (key, value) = (key.trim(), value.trim().trim_matches('"'));
        match key {
            "theme" => {
                let pick = value.split(',').map(str::trim).find_map(|p| p.strip_prefix("dark:")).or_else(|| value.split(',').next()).unwrap_or(value);
                let pick = pick.trim_start_matches("light:").trim();
                let file = if Path::new(pick).is_absolute() { Some(PathBuf::from(pick)) } else { theme_dirs.iter().map(|d| d.join(pick)).find(|p| p.is_file()) };
                if let Some(text) = file.and_then(|f| std::fs::read_to_string(f).ok()) {
                    ghostty_colors(&text, &mut t);
                    t.name = format!("{name} ({pick})");
                }
            }
            "font-family" if out.font_family.is_none() && !value.is_empty() => out.font_family = Some(value.to_string()),
            "font-size" => out.font_size = value.parse().ok(),
            "cursor-style" => out.cursor_style = Some(value.trim_end_matches("_hollow").to_string()),
            _ => {}
        }
    }
    ghostty_colors(text, &mut t);
    out.theme = t.usable().then_some(t);
    out
}

/// Read the user's Ghostty config, if there is one.
pub fn import_ghostty() -> Option<GhosttyImport> {
    let files = ghostty_config_paths();
    let last = files.last()?.clone();
    let text = files.iter().filter_map(|f| std::fs::read_to_string(f).ok()).collect::<Vec<_>>().join("\n");
    Some(parse_ghostty(&text, "Ghostty", &ghostty_theme_dirs(&last)))
}

// ---- Warp -------------------------------------------------------------------

/// Warp's theme folders (discovery): `%APPDATA%\warp\Warp\data\themes`,
/// `~/.warp/themes`, `$XDG_DATA_HOME/warp-terminal/themes`.
pub fn warp_theme_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(appdata) = crate::home::app_data() {
        dirs.push(appdata.join("warp").join("Warp").join("data").join("themes"));
    }
    if let Some(home) = crate::term_settings::home() {
        dirs.push(home.join(".warp").join("themes"));
        let data = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".local").join("share"));
        dirs.push(data.join("warp-terminal").join("themes"));
    }
    dirs.into_iter().filter(|d| d.is_dir()).collect()
}

/// Every Warp theme file in those folders (and one level of subfolders).
pub fn warp_theme_files() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for dir in warp_theme_dirs() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                out.extend(std::fs::read_dir(&p).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| is_yaml(p)));
            } else if is_yaml(&p) {
                out.push(p);
            }
        }
    }
    out.sort();
    out
}

fn is_yaml(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("yaml") || e.eq_ignore_ascii_case("yml"))
}

/// Parse a Warp theme (`background`, `foreground`, `accent`,
/// `terminal_colors: { normal: {black…white}, bright: {…} }`). Only the
/// subset of YAML Warp writes: nested `key: value` maps.
pub fn parse_warp(text: &str, name: &str) -> Option<NamedTheme> {
    const NAMES: [&str; 8] = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
    let mut t = NamedTheme { name: name.to_string(), palette: vec![String::new(); 16], ..Default::default() };
    // The path of keys to each value, by indentation.
    let mut stack: Vec<(usize, String)> = Vec::new();
    for raw in text.lines() {
        let line = raw.split(" #").next().unwrap_or(raw);
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indent = line.len() - line.trim_start().len();
        let Some((key, value)) = line.trim().split_once(':') else { continue };
        while stack.last().is_some_and(|(i, _)| *i >= indent) {
            stack.pop();
        }
        let key = key.trim().trim_matches(['"', '\'']).to_string();
        let value = value.trim();
        if value.is_empty() {
            stack.push((indent, key));
            continue;
        }
        let path: Vec<&str> = stack.iter().map(|(_, k)| k.as_str()).chain([key.as_str()]).collect();
        let color = hex(value);
        match path.as_slice() {
            ["background"] | ["background", _] if t.bg.is_empty() => t.bg = color.unwrap_or_default(),
            ["foreground"] => t.fg = color.unwrap_or_default(),
            ["accent"] | ["accent", _] if t.cursor.is_empty() => t.cursor = color.unwrap_or_default(),
            ["terminal_colors", group, c] => {
                if let Some(i) = NAMES.iter().position(|n| n == c) {
                    let at = if *group == "bright" { i + 8 } else { i };
                    t.palette[at] = color.unwrap_or_default();
                }
            }
            ["name"] => t.name = value.trim_matches(['"', '\'']).to_string(),
            _ => {}
        }
    }
    t.usable().then_some(t)
}

pub fn read_warp(path: &Path) -> Option<NamedTheme> {
    let name = path.file_stem().map(|s| s.to_string_lossy().replace(['_', '-'], " ")).unwrap_or_default();
    parse_warp(&std::fs::read_to_string(path).ok()?, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_themes_are_complete() {
        for t in builtin() {
            assert!(t.usable() && NamedTheme::rgb(&t.cursor).is_some() && NamedTheme::rgb(&t.selection).is_some(), "{}", t.name);
            assert_eq!(t.palette.len(), 16);
            assert!(t.palette.iter().all(|c| NamedTheme::rgb(c).is_some()), "{}", t.name);
        }
        assert!(find("Dracula", &[]).is_some_and(|t| t.is_dark()));
        assert!(find("Solarized Light", &[]).is_some_and(|t| !t.is_dark()));
        let mine = NamedTheme { name: "Dracula".into(), bg: "#ffffff".into(), fg: "#000000".into(), ..Default::default() };
        assert_eq!(find("Dracula", std::slice::from_ref(&mine)), Some(mine), "an import wins");
        assert_eq!(find("", &[]), None);
        // Lookups share one list, made once.
        assert!(std::ptr::eq(builtin_shared(), builtin_shared()));
        assert_eq!(builtin_shared(), &builtin()[..]);
    }

    #[test]
    fn ghostty_configs_bring_colours_theme_font_and_cursor() {
        let dir = std::env::temp_dir().join(crate::model::new_id("ghostty-themes"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Night"), "background = 101010\nforeground = #e0e0e0\npalette = 1=#ff0000\n").unwrap();
        let cfg = "# mine\ntheme = light:Day,dark:Night\nfont-family = \"Iosevka Term\"\nfont-size = 15\ncursor-style = bar\npalette = 2=00ff00\n";
        let out = parse_ghostty(cfg, "Ghostty", std::slice::from_ref(&dir));
        let t = out.theme.unwrap();
        assert_eq!((t.bg.as_str(), t.fg.as_str()), ("#101010", "#e0e0e0"));
        assert_eq!((t.palette[1].as_str(), t.palette[2].as_str()), ("#ff0000", "#00ff00"));
        assert_eq!(t.name, "Ghostty (Night)");
        assert_eq!((out.font_family.as_deref(), out.font_size, out.cursor_style.as_deref()), (Some("Iosevka Term"), Some(15.0), Some("bar")));
        assert_eq!(parse_ghostty("font-size = 12", "G", &[]).theme, None, "no colours, no theme");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn warp_yaml_themes_parse() {
        let yaml = "accent: '#ff79c6'\nbackground: '#1d1f21'\nforeground: \"#c5c8c6\"\ndetails: darker\nterminal_colors:\n  normal:\n    black: '#000000'\n    red: '#cc6666'\n  bright:\n    black: '#666666'\n    white: '#ffffff'\n";
        let t = parse_warp(yaml, "base16 tomorrow").unwrap();
        assert_eq!((t.bg.as_str(), t.fg.as_str(), t.cursor.as_str()), ("#1d1f21", "#c5c8c6", "#ff79c6"));
        assert_eq!((t.palette[0].as_str(), t.palette[1].as_str(), t.palette[8].as_str(), t.palette[15].as_str()), ("#000000", "#cc6666", "#666666", "#ffffff"));
        assert!(parse_warp("details: darker\n", "x").is_none());
    }
}
