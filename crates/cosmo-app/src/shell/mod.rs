//! The v2 shell: a full-height sidebar on the backdrop, a 40 px strip
//! (breadcrumb, bell and Inbox with their counts, window controls) and the
//! content as an inset sheet. There is no separate title bar. The strip is
//! drawn by the UI script `ui/surfaces/strip.js`.

pub mod side_prefs;
pub mod sidebar;

use crate::theme::pal;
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

/// The Cosmo mark (ink + teal layers, so it follows the theme), drawn from
/// vectors cropped to the mark: `size` is the mark's own height. For the
/// Rust views still drawing it (sidebar, onboarding, welcome screen);
/// scripts use `logo` in `ui/lib/shell.js`.
pub fn logo(size: f32, cx: &App) -> impl IntoElement {
    let p = pal(cx);
    div()
        .relative()
        .size(px(size))
        .flex_none()
        .child(svg().path("brand/mark-ink-tight.svg").absolute().inset_0().size(px(size)).text_color(p.fg))
        .child(svg().path("brand/mark-accent-tight.svg").absolute().inset_0().size(px(size)).text_color(p.accent))
}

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
    /// Unread notices (the bell) and whether its panel is open.
    pub unread: usize,
    pub bell_open: bool,
    /// Open Inbox items of every workspace and whether the drawer is open.
    pub inbox: usize,
    pub inbox_open: bool,
}

#[derive(Serialize)]
struct Props {
    #[serde(flatten)]
    strip: StripProps,
    os: &'static str,
    maximized: bool,
    bell_keys: Option<String>,
    inbox_keys: Option<String>,
}

/// A click in the strip the app answers.
#[derive(Clone, Copy)]
pub enum StripEvent {
    ShowSidebar,
    Bell,
    Inbox,
}

/// The strip over the sheet (or over the welcome screen), with its window
/// controls; `on` answers its buttons.
pub fn strip(strip: StripProps, window: &Window, on: impl Fn(StripEvent, &mut Window, &mut App) + 'static) -> AnyElement {
    let id = if strip.welcome { "welcome-strip" } else { "strip" };
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    };
    let props = Props {
        strip,
        os,
        maximized: window.is_maximized(),
        bell_keys: crate::tips::keys_of("notifications.toggle"),
        inbox_keys: crate::tips::keys_of("inbox.toggle"),
    };
    let on = std::rc::Rc::new(on);
    let (a, b, c) = (on.clone(), on.clone(), on);
    crate::jsui::surface("strip", id)
        .props(props)
        .on("show_side", move |_, window, cx| a(StripEvent::ShowSidebar, window, cx))
        .on("bell", move |_, window, cx| b(StripEvent::Bell, window, cx))
        .on("inbox", move |_, window, cx| c(StripEvent::Inbox, window, cx))
        // Linux: the close button asks first while agents or terminals run (the app's handler).
        .on("close", |_, window, cx| window.dispatch_action(Box::new(crate::CloseWindow), cx))
        .into_any_element()
}
