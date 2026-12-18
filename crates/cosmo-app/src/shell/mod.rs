//! The v2 shell: a full-height sidebar on the backdrop, a 40 px strip
//! (breadcrumb, bell and Inbox with their counts, window controls) and the
//! content as an inset sheet. There is no separate title bar. The strip is
//! drawn by the UI script `ui/surfaces/strip.js`, a part of the window's
//! script (`ui/surfaces/app.js`).

pub mod side_prefs;
pub mod sidebar;

use gpui_kit::*;
use serde::Serialize;

actions!(
    cosmo,
    [
        /// Worktree Jump Palette (Ctrl+Shift+J, Cmd+J on macOS).
        ToggleJump,
        /// Ctrl+Shift+Backspace: delete the worktree under the pointer (asks first).
        DeleteHoveredWorktree
    ]
);

/// What the strip shows (`ui/surfaces/strip.js`).
#[derive(Serialize, Default)]
pub struct StripProps {
    /// The welcome screen's strip: the drag area and the window controls.
    pub welcome: bool,
    pub crumbs: Vec<String>,
    /// The sidebar is hidden: the mark and "Show sidebar" lead the strip
    /// (they slide in once per hide, `side_toggles`).
    pub side_hidden: bool,
    pub side_toggles: u32,
    /// The sidebar is sliding in or out: the mark and "Show sidebar" take
    /// or give back their room alongside it, so the breadcrumb never jumps.
    pub side_sliding: bool,
    /// Unread notices (the bell) and whether its panel is open.
    pub unread: usize,
    pub bell_open: bool,
    /// Open Inbox items of every workspace and whether the drawer is open.
    pub inbox: usize,
    pub inbox_open: bool,
}

/// The strip as the window's script draws it (`ui/surfaces/strip.js`,
/// a part of `ui/surfaces/app.js`): the app's data with the window's.
#[derive(Serialize)]
pub struct StripView {
    #[serde(flatten)]
    strip: StripProps,
    os: &'static str,
    maximized: bool,
    /// The app draws minimise / maximise / close: not on Linux when the
    /// window manager decorates the window itself (X11, a Wayland
    /// compositor with server-side decorations), which has its own.
    controls: bool,
    bell_keys: Option<String>,
    inbox_keys: Option<String>,
}

/// The operating system the window chrome is drawn for.
pub fn os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    }
}

/// What the strip shows over the sheet (or over the welcome screen).
pub fn strip_view(strip: StripProps, window: &Window) -> StripView {
    StripView {
        strip,
        os: os(),
        maximized: window.is_maximized(),
        controls: !(cfg!(target_os = "linux") && matches!(window.window_decorations(), gpui_kit::Decorations::Server)),
        bell_keys: crate::tips::keys_of("notifications.toggle"),
        inbox_keys: crate::tips::keys_of("inbox.toggle"),
    }
}
