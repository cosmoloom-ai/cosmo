//! Pop-out windows (workspace window and dashboard pop-out): a worktree's
//! tabs, or the agents board, in an OS window of their own. The window
//! shows the same app state as the main one (the same workspaces, sessions
//! and terminals, and the same tab layout), so both stay in step; it closes
//! with the main window.

use crate::places::agents::AgentsPlace;
use crate::places::tabs::TabsPlace;
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use gpui_kit::*;
use std::path::PathBuf;
use std::time::Duration;

/// A pop-out window's content under its title.
pub struct Popout {
    content: AnyView,
    _watch: Task<()>,
    _active: Subscription,
}

impl Popout {
    fn new(content: AnyView, window: &mut Window, cx: &mut Context<Self>) -> Self {
        // A pop-out in front counts as the app in front (`app::app_active`).
        let active = cx.observe_window_activation(window, |_, window, cx| crate::app::note_window_active(window, cx));
        // Gone with the main window (the app's state goes with it).
        let main = crate::places::tabs::main_window(cx);
        let watch = cx.spawn_in(window, async move |_, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(500)).await;
                let alive = cx.update(|_, cx| main.is_none_or(|m| cx.windows().iter().any(|w| w.window_id() == m.window_id()))).unwrap_or(false);
                if !alive {
                    let _ = cx.update(|window, _| window.remove_window());
                    break;
                }
            }
        });
        Self { content, _watch: watch, _active: active }
    }
}

impl Render for Popout {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // A web view placed here would show while nothing covers it.
        crate::ui::webview::begin_frame(true, window, cx);
        let p = pal(cx);
        div()
            .id("popout")
            .debug_selector(|| "popout".into())
            .capture_key_up(|ev: &KeyUpEvent, _, _| crate::held_keys::released(&ev.keystroke.key))
            .size_full()
            .flex()
            .bg(p.sheet)
            .text_color(p.fg)
            .font_family(crate::fonts::UI)
            .text_size(px(13.))
            .line_height(px(20.))
            .child(self.content.clone())
            .children(crate::ui::context_menu::render(window, cx))
            .child(canvas(|_, window, cx| crate::ui::webview::end_frame(window, cx), |_, _, _, _| {}).absolute().size_0())
    }
}

fn open(title: String, cx: &mut App, build: impl FnOnce(&mut Window, &mut App) -> AnyView + 'static) {
    let bounds = Bounds::centered(None, size(px(1180.), px(820.)), cx);
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        titlebar: Some(TitlebarOptions { title: Some(title.into()), appears_transparent: false, traffic_light_position: None }),
        window_min_size: Some(size(px(700.), px(520.))),
        app_id: Some("dev.cosmo.desktop".into()),
        ..Default::default()
    };
    gpui_kit::open_window(options, cx, move |window, cx| {
        let content = build(window, cx);
        cx.new(|cx| Popout::new(content, window, cx))
    })
    .detach();
}

/// Worktree `folder`'s tabs of workspace `root` in a window of their own.
pub fn open_tabs(state: Entity<AppState>, root: PathBuf, folder: PathBuf, cx: &mut App) {
    let name = folder.file_name().or(root.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    open(format!("{} \u{b7} {name} \u{b7} Cosmo", t("tabs.title")), cx, move |_, cx| cx.new(|cx| TabsPlace::new(state, root, folder, true, cx)).into());
}

/// The agents board (Agents › Sessions) in a window of its own.
pub fn open_board(state: Entity<AppState>, cx: &mut App) {
    open(format!("{} \u{b7} Cosmo", t("nav.agents")), cx, move |_, cx| cx.new(|cx| AgentsPlace::board(state, cx)).into());
}
