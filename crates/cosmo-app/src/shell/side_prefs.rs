//! What the sidebar remembers across restarts (in `app.json`, under
//! `sidebar`): folded groups and whether it was open, its width (drag to resize, min/max), the filter
//! menu's hide toggles (sidebar filters), workspace display names
//! (workspace rename), the external editors of the Open in menu
//! (Settings › General › Open in menu) and pinned / renamed agents
//! (agent list pin, `agent rename`).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Expanded width bounds, in pixels here.
pub const MIN_WIDTH: f32 = 200.;
pub const MAX_WIDTH: f32 = 420.;
pub const DEFAULT_WIDTH: f32 = 264.;

/// Hide toggles in the sidebar filter menu.
pub const HIDE_DEFAULT_BRANCH: &str = "default_branch";
pub const HIDE_CLI: &str = "cli";
pub const HIDE_DETACHED: &str = "detached";
pub const HIDE_IDLE: &str = "idle";
pub const HIDE_ALL: [&str; 4] = [HIDE_DEFAULT_BRANCH, HIDE_CLI, HIDE_DETACHED, HIDE_IDLE];

/// How the agent rows of a worktree are ordered: as started, or most urgent first.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSort {
    #[default]
    Spaces,
    Priority,
}

/// Worktree card style ("Card style" next to the Projects header,
/// also in Settings › Appearance): PR focused cards carry a second line with
/// the pull request (number, draft, review state, failing checks), status,
/// links and checkpoint comment; Minimal cards are one line.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CardStyle {
    /// Existing profiles keep the detailed cards they had.
    #[default]
    PrFocused,
    Minimal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SidebarPrefs {
    /// Folded groups (a workspace root, or root|worktree path).
    pub folded: Vec<String>,
    pub width: f32,
    /// The sidebar was hidden when the app last ran.
    pub hidden: bool,
    /// Hide toggles that are on ([`HIDE_ALL`]).
    pub hide: Vec<String>,
    /// Workspace display names by root.
    pub ws_names: HashMap<String, String>,
    /// Repository icon: an emoji by root (else the logo file found
    /// in the repository), and its badge colour (`#rrggbb`).
    pub ws_icons: HashMap<String, String>,
    pub ws_colors: HashMap<String, String>,
    /// Editor ids shown in the Open in menu; empty: every one found.
    pub open_in: Vec<String>,
    /// Pinned agents (run ids), on top of their worktree.
    pub pinned_runs: Vec<String>,
    /// Agents' display names by run id.
    pub run_names: HashMap<String, String>,
    pub agent_sort: AgentSort,
    /// `ui.status_indicators = "symbols"`: distinct shapes per state.
    pub status_symbols: bool,
    pub card_style: CardStyle,
}

impl Default for SidebarPrefs {
    fn default() -> Self {
        Self {
            folded: vec![],
            width: DEFAULT_WIDTH,
            hidden: false,
            hide: vec![],
            ws_names: HashMap::new(),
            ws_icons: HashMap::new(),
            ws_colors: HashMap::new(),
            open_in: vec![],
            pinned_runs: vec![],
            run_names: HashMap::new(),
            agent_sort: AgentSort::Spaces,
            status_symbols: false,
            card_style: CardStyle::PrFocused,
        }
    }
}

/// Preset badge colours.
pub const BADGE_COLORS: [&str; 8] = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899"];

/// A logo file in the repository (auto-detected repository icon).
pub fn find_logo(root: &std::path::Path) -> Option<std::path::PathBuf> {
    const NAMES: [&str; 14] = [
        "favicon.png",
        "favicon.svg",
        "logo.png",
        "logo.svg",
        "icon.png",
        "public/favicon.png",
        "public/favicon.svg",
        "public/logo.png",
        "public/logo.svg",
        "static/favicon.png",
        "assets/logo.png",
        "assets/icon.png",
        ".github/logo.png",
        "docs/logo.png",
    ];
    NAMES.iter().map(|n| root.join(n)).find(|p| p.metadata().is_ok_and(|m| m.is_file() && m.len() < 2 * 1024 * 1024))
}

/// `#rgb` / `#rrggbb` → 0xrrggbb.
pub fn parse_hex(c: &str) -> Option<u32> {
    let h = c.trim().strip_prefix('#')?;
    match h.len() {
        6 => u32::from_str_radix(h, 16).ok(),
        3 => {
            let v = u32::from_str_radix(h, 16).ok()?;
            let (r, g, b) = ((v >> 8) & 0xf, (v >> 4) & 0xf, v & 0xf);
            Some((r * 17) << 16 | (g * 17) << 8 | (b * 17))
        }
        _ => None,
    }
}

impl SidebarPrefs {
    pub fn clamp_width(w: f32) -> f32 {
        w.clamp(MIN_WIDTH, MAX_WIDTH)
    }

    pub fn hides(&self, id: &str) -> bool {
        self.hide.iter().any(|h| h == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_partial_section_keeps_defaults() {
        let p: SidebarPrefs = serde_json::from_str(r#"{"width": 9000, "hide": ["cli"]}"#).unwrap();
        assert_eq!(SidebarPrefs::clamp_width(p.width), MAX_WIDTH);
        assert!(p.hides(HIDE_CLI) && !p.hides(HIDE_DETACHED));
        assert_eq!(p.agent_sort, AgentSort::Spaces);
        assert_eq!(p.card_style, CardStyle::PrFocused);
        let m: SidebarPrefs = serde_json::from_str(r#"{"card_style": "minimal"}"#).unwrap();
        assert_eq!(m.card_style, CardStyle::Minimal);
        assert_eq!(SidebarPrefs::default().width, DEFAULT_WIDTH);
        assert_eq!(parse_hex("#3b82f6"), Some(0x3b82f6));
        assert_eq!(parse_hex("#fff"), Some(0xffffff));
        assert_eq!(parse_hex("blue"), None);
    }
}
