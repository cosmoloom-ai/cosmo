#![allow(dead_code)]

//! The agent terminal on its own, for working on it without starting an
//! agent: `cargo run -p cosmo-app --example terminal -- [light|dark] [program args…]`
//! (default: your shell). Uses the app's real `ui/terminal.rs` and theme.

#[path = "../src/fonts.rs"]
mod fonts;
#[path = "../src/i18n.rs"]
mod i18n;
#[path = "../src/theme.rs"]
mod theme;
#[path = "../src/ui/terminal.rs"]
mod terminal;
// At the top level: a `#[path]` inside `mod ui` would go through
// `examples/ui/`, a folder that does not exist (only Windows resolves that).
#[path = "../src/ui/motion.rs"]
mod motion;
#[path = "../src/ui/system.rs"]
mod system;
/// No surface scripts here: the `terminal` native is registered with nothing.
mod jsui {
    pub mod bridge {
        pub fn native(_: &mut gpui_kit::App, _: &'static str, _: impl Fn(&gpui_shell::HostValue, Vec<gpui_kit::AnyElement>, &mut gpui_kit::Window, &mut gpui_kit::App) -> gpui_kit::AnyElement + 'static) {}
    }
}
/// No installed plugins here: links open, the menu has no plugin actions.
mod plugin_host {
    pub fn link_clicked(_url: &str, _cx: &mut gpui_kit::App) -> bool {
        false
    }
    pub fn run_action(_id: &str, _source: &str, _selected: Option<String>, _cx: &mut gpui_kit::App) {}
    pub fn menu_actions(_context: cosmo_core::plugins::ActionContext, _cx: &mut gpui_kit::App) -> Vec<(String, String)> {
        vec![]
    }
}
/// Where `theme.rs` finds the terminal theme in the app, and the few
/// design-system pieces the terminal's menu and find bar use (the same
/// look as `ui/mod.rs`, which needs the whole app).
mod ui {
    pub(crate) use super::motion;
    pub(crate) use super::system;
    pub(crate) use super::terminal;
    use crate::theme::pal;
    use gpui_kit::assets::IconName;
    use gpui_kit::component::input::{Input, InputState};
    use gpui_kit::component::{Icon, Sizable as _};
    use gpui_kit::*;
    pub use gpui_kit::prelude::FluentBuilder;

    pub fn ico(name: IconName, size: f32, color: Hsla) -> Icon {
        Icon::new(name).size(px(size)).text_color(color)
    }

    pub fn icon_button_sized(id: impl Into<ElementId>, name: IconName, _tip: impl Into<SharedString>, size: f32, icon_size: f32, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        div().id(id).size(px(size)).flex().items_center().justify_center().rounded(px(6.)).cursor_pointer().text_color(p.fg2).hover(|s| s.bg(p.hover)).child(Icon::new(name).size(px(icon_size)))
    }

    pub fn menu_row(id: impl Into<ElementId>, lead: Option<AnyElement>, label: impl Into<SharedString>, trail: Option<AnyElement>, selected: bool, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        div().id(id).h(px(32.)).mx(px(4.)).px(px(8.)).flex().flex_row().items_center().gap(px(10.)).rounded(px(6.)).cursor_pointer().text_size(px(13.)).text_color(p.fg).hover(|s| s.bg(p.hover)).when(selected, |d| d.bg(p.sel)).children(lead).child(div().flex_1().child(label.into())).children(trail)
    }

    pub fn menu_sep(cx: &App) -> AnyElement {
        div().h(px(1.)).my(px(4.)).bg(pal(cx).line).into_any_element()
    }

    pub fn menu_label(text: impl Into<SharedString>, cx: &App) -> AnyElement {
        div().px(px(12.)).pt(px(8.)).pb(px(4.)).text_size(px(11.)).text_color(pal(cx).fg3).child(text.into()).into_any_element()
    }

    pub fn menu_at(position: Point<Pixels>, items: Vec<AnyElement>, width: f32, on_close: impl Fn(&MouseDownEvent, &mut Window, &mut App) + 'static, cx: &App) -> impl IntoElement {
        let p = pal(cx);
        deferred(anchored().position(position).snap_to_window_with_margin(px(8.)).child(div().id("ctx-menu").flex().flex_col().min_w(px(width)).py(px(4.)).bg(p.raised).rounded(px(10.)).occlude().on_mouse_down_out(on_close).children(items))).with_priority(2)
    }

    pub fn text_field(state: &Entity<InputState>, _focused: bool, cx: &App) -> Div {
        let p = pal(cx);
        div().flex().flex_row().items_center().h(px(32.)).px(px(4.)).rounded(px(6.)).bg(p.sheet).child(div().flex_1().min_w_0().child(Input::new(state).appearance(false).small()))
    }

    /// No sessions here: nothing to send to.
    pub mod context_menu {
        use gpui_kit::*;
        pub fn can_send(_: &App) -> bool {
            false
        }
        pub fn fenced(_: Option<&str>, text: &str) -> String {
            text.to_string()
        }
        pub fn open_send(_: Point<Pixels>, _: String, _: bool, _: &mut Window, _: &mut App) {}
    }

    /// No browser pane here: links go to the system's browser.
    pub mod browser {
        pub fn open(url: &str, cx: &mut gpui_kit::App) {
            cx.open_url(url);
        }
        pub fn open_link(url: &str, _: bool, cx: &mut gpui_kit::App) {
            cx.open_url(url);
        }
    }

    pub mod webview {
        pub fn web_page(_: &str) -> bool {
            false
        }
    }
}

use cosmo_core::config::ThemePref;
use cosmo_core::term::TermSession;
use gpui_kit::*;

struct Demo {
    term: Entity<terminal::TerminalView>,
}

impl Render for Demo {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        // Laid out like the Agents page: a header above the terminal.
        div()
            .size_full()
            .flex()
            .flex_col()
            .child(div().h(px(48.)).flex_none().border_b_1().border_color(rgb(0x808080)))
            .child(self.term.clone())
    }
}

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let pref = match args.first().map(String::as_str) {
        Some("light") => ThemePref::Light,
        Some("dark") => ThemePref::Dark,
        _ => ThemePref::System,
    };
    if matches!(args.first().map(String::as_str), Some("light" | "dark")) {
        args.remove(0);
    }
    if args.is_empty() {
        args.push(if cfg!(windows) { "powershell.exe".into() } else { std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()) });
    }
    let (program, rest) = args.split_first().expect("a program");
    let cwd = std::env::current_dir().expect("cwd");
    let session = TermSession::spawn(program, rest, &cwd, &[], 100, 30).expect("could not start the program");

    gpui_kit::application().run(move |cx| {
        gpui_kit::init(cx);
        fonts::register(cx);
        theme::apply(pref, None, cx);
        cx.bind_keys([KeyBinding::new("ctrl-k", NoAction {}, Some("Terminal"))]);
        let bounds = Bounds::centered(None, size(px(980.), px(620.)), cx);
        let options = WindowOptions { window_bounds: Some(WindowBounds::Windowed(bounds)), ..Default::default() };
        gpui_kit::open_window(options, cx, move |window, cx| {
            let term = cx.new(|cx| terminal::TerminalView::new(session, true, window, cx));
            window.focus(&term.focus_handle(cx), cx);
            cx.new(|_| Demo { term })
        })
        .detach();
    });
}
