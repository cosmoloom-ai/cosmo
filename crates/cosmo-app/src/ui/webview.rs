//! A web page inside a GPUI window: Chromium (CEF, [`web_engine`]) on every
//! platform, its native view placed as a child of the window over an area a
//! page lays out (an NSView on macOS, a child HWND on Windows, an X11 child
//! window on Linux). A Linux Wayland session has no child windows: there
//! Chromium draws off-screen and the area paints its picture ([`web_osr`];
//! the rest of this module's hiding is for native views only). Where
//! Chromium cannot run ([`supported`] is false: the headless tests, a copy
//! without it) callers show something else.
//!
//! A native view is always drawn above GPUI's content, so it must not show
//! while anything is meant to be on top of it: each window's root decides
//! every frame whether web views may show at all ([`begin_frame`]); a page
//! shows its own only while it is laid out ([`WebPane::place`]), and one
//! not laid out in a frame of its window hides at the frame's end (its page
//! went away, its tab is in the background). Anything drawn over
//! the window — a dialog, a menu, a floating panel — says so while it
//! renders ([`note_cover`]), from whichever view draws it, and web views
//! hide for that frame ([`end_frame`]): no dialog can end up under one.
//! Small things that float over a page and stay a while — toasts, a
//! feature tip, the pet — tell where they are ([`note_float`]) and a web
//! view under them gives up that strip, so they stay visible.

use super::{web_engine, web_osr};
use gpui_kit::*;
use std::rc::{Rc, Weak};

/// Whether a web view can be made here (not in the headless UI tests,
/// which have no real window to put one in).
pub fn supported() -> bool {
    web_engine::available()
}

/// What a web view loads: a page from the `cosmo://localhost/` scheme,
/// whose files `serve` returns (body and content type; `None` is 404).
pub use web_engine::Serve;

/// The web views of the app, to hide them when they may not show.
#[derive(Default)]
struct Registry {
    panes: Vec<Weak<WebPane>>,
    allowed: bool,
    /// Where floating things (toasts, a tip, the pet) are this frame.
    floats: Vec<Bounds<Pixels>>,
    /// Those laid out after the window's frame ended (in a layer drawn
    /// last), and those of the frame before: they count this frame too.
    late: Vec<Bounds<Pixels>>,
    late_before: Vec<Bounds<Pixels>>,
}

impl Global for Registry {}

thread_local! {
    /// Something is drawn over the window this frame.
    static COVERED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// How many things were drawn over the window this frame and the last.
    static COVERS: std::cell::Cell<(u32, u32)> = const { std::cell::Cell::new((0, 0)) };
    /// Counts the frames in which more was drawn over the window than in
    /// the one before (a dialog, a menu or a panel came up).
    static COVER_GEN: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    /// Where the menus and pickers open now are (laid out this frame).
    static MENUS: std::cell::RefCell<Vec<Bounds<Pixels>>> = const { std::cell::RefCell::new(Vec::new()) };
    /// The window being drawn (between [`begin_frame`] and [`end_frame`]):
    /// a web view placed now belongs to it.
    static DRAWING: std::cell::Cell<Option<WindowId>> = const { std::cell::Cell::new(None) };
}

/// A menu or picker floating over the window was laid out at `bounds` this
/// frame (the `float` native): while one is open, the hover labels of what
/// lies outside it do not show ([`outside_menu`]).
pub fn note_menu(bounds: Bounds<Pixels>) {
    MENUS.with(|m| m.borrow_mut().push(bounds));
}

/// A menu is open and `at` is not on it: a hover label there would cover
/// the menu (a tab's label over its own context menu).
pub fn outside_menu(at: Point<Pixels>) -> bool {
    MENUS.with(|m| {
        let m = m.borrow();
        !m.is_empty() && !m.iter().any(|b| b.contains(&at))
    })
}

/// Something is being drawn over the window this frame (a scrim, a modal, a
/// menu, a floating panel): web views stay hidden. Called while views
/// render, which in a frame is after [`begin_frame`] and before any page
/// places its web view or [`end_frame`] runs.
pub fn note_cover() {
    COVERED.with(|c| c.set(true));
    COVERS.with(|c| {
        let (now, before) = c.get();
        if now + 1 > before {
            COVER_GEN.with(|g| g.set(g.get() + 1));
        }
        c.set((now + 1, before));
    });
}

/// Something was drawn over the window in the frame before this one (a
/// dialog, a menu, a layer of a page such as Quick Open).
pub fn covered_last_frame() -> bool {
    COVERS.with(|c| c.get().1 > 0)
}

/// Changes whenever something new comes up over the window (a dialog, a
/// menu, a panel). A hover label that was waiting to show when it changed
/// stays hidden: the element under the pointer is covered now (the label
/// would sit over the dialog the click opened).
pub fn cover_gen() -> u64 {
    COVER_GEN.with(std::cell::Cell::get)
}

fn covered() -> bool {
    COVERED.with(std::cell::Cell::get)
}

/// Called by a window's root at the start of every frame: may web views
/// show now (nothing covers the page: no dialog, drawer or panel)? When
/// not, every one of the window is hidden.
pub fn begin_frame(allowed: bool, window: &Window, cx: &mut App) {
    let id = window.window_handle().window_id();
    DRAWING.with(|d| d.set(Some(id)));
    SCALE.with(|s| s.set(window.scale_factor()));
    COVERED.with(|c| c.set(false));
    COVERS.with(|c| c.set((0, c.get().0)));
    MENUS.with(|m| m.borrow_mut().clear());
    let reg = cx.default_global::<Registry>();
    reg.allowed = allowed;
    reg.floats.clear();
    reg.late_before = std::mem::take(&mut reg.late);
    reg.panes.retain(|p| p.strong_count() > 0);
    for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.window.get() == Some(id)) {
        p.placed.set(false);
        if !allowed {
            p.show(false);
        }
    }
}

/// Called by the root's last element, after every page placed its web
/// view: each web view of the window moves to where its page laid it out,
/// clear of the floating things, and shows. One that was not placed this
/// frame hides, and when something was drawn over the window, every one
/// does.
///
/// Moving them here, once a frame, and not as each page and floating thing
/// is laid out keeps a page from being sized twice a frame (its whole area,
/// then clear of the pet laid out after it), which made it flicker.
pub fn end_frame(window: &Window, cx: &App) {
    let id = window.window_handle().window_id();
    DRAWING.with(|d| d.set(None));
    let covered = covered();
    if let Some(reg) = cx.try_global::<Registry>() {
        let floats: Vec<_> = reg.floats.iter().chain(&reg.late_before).copied().collect();
        for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.window.get() == Some(id)) {
            if covered || !p.placed.get() {
                p.show(false);
            } else if p.osr.is_none() {
                p.apply(&floats);
                p.show(reg.allowed);
            }
        }
    }
    // The last thing over the window went: one more frame, so what waits
    // for a clear window (the feature tip) comes back.
    if !covered && covered_last_frame() {
        window.request_animation_frame();
    }
    keep_keys(window, cx);
}

/// The window's keys go to the app unless a page that shows has them and
/// the app's focus is on that page. A web view's native view that took the
/// keys (a click into the page) and was then hidden, closed or left (the
/// app's focus moved: the address bar, the palette) keeps them otherwise,
/// and nothing typed reaches the app.
fn keep_keys(window: &Window, cx: &App) {
    let Some(parent) = parent_of(window).and_then(native::handle_of) else { return };
    let id = window.window_handle().window_id();
    if let Some(reg) = cx.try_global::<Registry>() {
        for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.window.get() == Some(id) && p.osr.is_none()) {
            if p.shown.get() && native::holds_keys(p.view) && p.left_by_app(window, cx) {
                p.release_keys();
            }
        }
    }
    native::keys_to_app(parent);
}

/// The keys of every window with a web view go somewhere: when the view
/// that had them was hidden or taken out (a page's fullscreen ending, a
/// web view closing), the window's own view takes them. Chromium's loop
/// calls it, frames or not.
pub fn guard_keys(cx: &mut App) {
    let Some(reg) = cx.try_global::<Registry>() else { return };
    // Only those that show: they are in a window that is open.
    let shown: Vec<_> = reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.osr.is_none() && p.shown.get()).collect();
    let mut seen = Vec::new();
    for p in &shown {
        p.note_anchor(cx);
        if !seen.contains(&p.parent) {
            seen.push(p.parent);
            native::keys_to_app(p.parent);
        }
    }
}

/// Something floating over the page (toasts, a tip, the pet) was laid out
/// at `bounds` this frame: web views under it make room. Use as the
/// prepaint of a `canvas` filling the floating thing.
pub fn note_float(bounds: Bounds<Pixels>, cx: &mut App) {
    let drawing = DRAWING.with(std::cell::Cell::get).is_some();
    let reg = cx.default_global::<Registry>();
    reg.floats.push(bounds);
    if !drawing {
        // After the frame ended: the web views make room now, and in the
        // next frame (see `end_frame`).
        reg.late.push(bounds);
        let floats: Vec<_> = reg.floats.iter().chain(&reg.late_before).copied().collect();
        for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.shown.get()) {
            p.apply(&floats);
        }
    }
}

/// An element filling its parent that reports the parent as floating
/// ([`note_float`]).
pub fn float_marker() -> impl IntoElement {
    canvas(|bounds, _, cx| note_float(bounds, cx), |_, _, _, _| {}).absolute().inset_0()
}

/// A hover label that would land on a page in a native view (the page
/// hides anything the app draws there, as under the browser pane's
/// toolbar) goes beside what it labels instead: left of it, or over it when
/// there is no room on the left. `el` is where that element is; without
/// it, the pointer stands for it.
pub fn clear_tip(view: AnyView, el: Option<Bounds<Pixels>>, window: &Window, cx: &mut App) -> AnyView {
    let mouse = window.mouse_position();
    if !over_native_page(Bounds::new(mouse, size(px(240.), px(36.))), cx) {
        return view;
    }
    let el = el.unwrap_or_else(|| Bounds::new(mouse - point(px(4.), px(12.)), size(px(8.), px(24.))));
    // The label sits at the pointer (1 px off it) in a box with a 12 px
    // margin round it, some 24 px tall.
    let origin = mouse + point(px(1.), px(1.));
    let (right, top) = if el.left() > px(260.) {
        (Some(origin.x - el.left() - px(8.)), el.top() + (el.size.height - px(24.)) / 2. - px(12.) - origin.y)
    } else {
        (None, el.top() - px(40.) - origin.y)
    };
    cx.new(|_| Beside { view, right, top }).into()
}

/// A hover label moved off the pointer: its right edge `right` left of the
/// pointer (or, without it, from the pointer on), `top` down from it.
struct Beside {
    view: AnyView,
    right: Option<Pixels>,
    top: Pixels,
}

impl Render for Beside {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let label = div().absolute().top(self.top).child(self.view.clone());
        let label = match self.right {
            Some(r) => label.right(r),
            None => label.left_0(),
        };
        div().relative().size_0().child(label)
    }
}

/// `b` (window coordinates) would be under a page in its own native view
/// that shows now: anything the app draws there is hidden by the page.
pub fn over_native_page(b: Bounds<Pixels>, cx: &App) -> bool {
    cx.try_global::<Registry>().is_some_and(|reg| {
        reg.panes.iter().filter_map(Weak::upgrade).any(|p| p.osr.is_none() && p.shown.get() && p.bounds.get().is_some_and(|pb| pb.intersects(&b)))
    })
}

/// `area` without the strips `floats` cover (above or below each, whichever
/// keeps more of it).
fn clear_of(area: Bounds<Pixels>, floats: &[Bounds<Pixels>]) -> Bounds<Pixels> {
    floats.iter().fold(area, |area, t| clear_of_one(area, *t))
}

fn clear_of_one(area: Bounds<Pixels>, t: Bounds<Pixels>) -> Bounds<Pixels> {
    if !t.intersects(&area) {
        return area;
    }
    let gap = px(8.);
    let above = (t.top() - gap - area.top()).max(px(0.));
    let below = (area.bottom() - t.bottom() - gap).max(px(0.));
    if above >= below {
        Bounds::new(area.origin, size(area.size.width, above))
    } else {
        Bounds::new(point(area.left(), t.bottom() + gap), size(area.size.width, below))
    }
}

pub struct WebPane {
    browser: cef::Browser,
    /// The browser's own native view (an NSView, HWND or X11 window).
    view: native::Handle,
    /// The window's view it is a child of.
    parent: native::Handle,
    shown: std::cell::Cell<bool>,
    /// The window it was last placed in, and whether it was this frame.
    window: std::cell::Cell<Option<WindowId>>,
    placed: std::cell::Cell<bool>,
    /// Where the page laid it out, and where it is now (clear of floats).
    area: std::cell::Cell<Option<Bounds<Pixels>>>,
    bounds: std::cell::Cell<Option<Bounds<Pixels>>>,
    /// Drawn off-screen into the area instead ([`web_osr`]): no native view.
    osr: Option<web_osr::OffScreen>,
    /// The app's focus while the page has the keys ([`Self::set_focus_handle`]).
    focus: std::cell::RefCell<Option<FocusHandle>>,
    /// The page took the keys and the app has not moved its focus to the
    /// page yet ([`WebEvent::Focused`]).
    taking: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// A page with no focus of its own in the app (the screens canvas):
    /// where the app's focus was when the page took the keys. The keys
    /// stay with the page until the app's focus moves from there.
    anchor: std::cell::RefCell<Option<Option<FocusHandle>>>,
    /// The scale it was placed at (a window moved to another screen).
    scale: std::cell::Cell<f32>,
}

/// The window a web view goes into, taken while the window is at hand
/// ([`parent_of`]) and used after: starting Chromium runs its loop until it
/// is up, so the first web view must be made outside any GPUI update (the
/// app is borrowed there).
#[derive(Clone, Copy)]
pub struct Parent(raw_window_handle::RawWindowHandle);

/// The parent handle of `window`.
pub fn parent_of(window: &Window) -> Option<Parent> {
    raw_window_handle::HasWindowHandle::window_handle(window).ok().map(|h| Parent(h.as_raw()))
}

/// What happens in a browsing web view ([`WebPane::browse`]); comes on the
/// app's main thread, inside Chromium's loop: only pass it on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WebEvent {
    /// A page started loading (its address).
    Started(String),
    /// A page finished loading.
    Finished(String),
    Title(String),
    /// The page is at this address now (a link, or the site moving on by
    /// itself without loading a page).
    Address(String),
    /// A link the web view does not load (not a web page): the system opens it.
    External(String),
    /// A page asked for a new window with this address.
    Popup(String),
    /// The page's icon is at this address.
    Icon(String),
    /// ⌘L (Ctrl+L) in the page: the address bar takes the keys.
    ToAddress,
    /// The page took the keys (a click into it): the app's focus goes to it
    /// ([`WebPane::took_focus`]).
    Focused,
    /// The page sent itself to an app's address (`zoommtg:`, `vscode:`)
    /// without a click: open it only if the user says so.
    Launch(String),
    /// Whether a page is loading, and whether there is a page back and
    /// forward in its history.
    Loading { loading: bool, back: bool, forward: bool },
    /// The page's process ended and keeps ending: the page is gone until
    /// it is loaded again.
    Crashed,
    /// A download was saved here.
    Downloaded(String),
}

/// Whether the system may be asked to open `url` for a page: an app's
/// address or `mailto:`, never a local file, script, page data or
/// Chromium's own pages.
fn may_go_out(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let Some((scheme, _)) = lower.split_once(':') else { return false };
    !scheme.is_empty()
        && !["file", "data", "blob", "javascript", "filesystem", "chrome", "chrome-extension", "chrome-untrusted", "devtools", "view-source", "about", web_engine::SCHEME]
            .contains(&scheme)
}

/// Where a download named `name` (as the site suggests it) is saved: the
/// Downloads folder, under a name not yet taken there.
fn download_path(name: &str) -> std::path::PathBuf {
    let dir = dirs::download_dir().or_else(|| dirs::home_dir().map(|h| h.join("Downloads"))).unwrap_or_else(std::env::temp_dir);
    let _ = std::fs::create_dir_all(&dir);
    let name = std::path::Path::new(name).file_name().and_then(|n| n.to_str()).map(|n| n.trim_start_matches('.').trim()).filter(|n| !n.is_empty()).unwrap_or("download");
    let path = std::path::Path::new(name);
    let (stem, ext) = (path.file_stem().and_then(|s| s.to_str()).unwrap_or(name), path.extension().and_then(|e| e.to_str()));
    (0..1000)
        .map(|i| {
            let n = if i == 0 { name.to_string() } else { format!("{stem} ({i})") + &ext.map(|e| format!(".{e}")).unwrap_or_default() };
            dir.join(n)
        })
        .find(|p| !p.exists())
        .unwrap_or_else(|| dir.join(name))
}

/// Whether the browser pane loads `url` itself: web pages and `about:`.
pub fn web_page(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let lower = lower.strip_prefix(VIEW_SOURCE).unwrap_or(&lower);
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("about:")
}

/// The prefix of a page's source shown as a page (`view-source:https://…`).
pub const VIEW_SOURCE: &str = "view-source:";

/// Whether an app page (the screens canvas) may go to `url`: only its own.
fn own_page(url: &str) -> bool {
    url.trim().to_ascii_lowercase().starts_with(&format!("{}://localhost", web_engine::SCHEME))
}

type OnEvent = std::sync::Arc<dyn Fn(WebEvent) + Send + Sync>;

/// What a web view is for: the app's own page (no web pages, nothing to
/// report but links out) or browsing the web.
#[derive(Clone)]
struct Mode {
    browse: bool,
    on: OnEvent,
    /// Where the app's own pages post (`window.ipc.postMessage`).
    ipc: Option<std::sync::Arc<dyn Fn(String) + Send + Sync>>,
    /// Drawn off-screen: what it paints goes here ([`web_osr`]).
    surface: Option<std::sync::Arc<web_osr::Surface>>,
    /// Set when the page takes the keys ([`WebPane`]'s `taking`).
    taking: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// When the page's process last ended by itself (see
    /// `on_render_process_terminated`).
    crashes: std::sync::Arc<std::sync::Mutex<Vec<std::time::Instant>>>,
}

impl Mode {
    fn allows(&self, url: &str) -> bool {
        if self.browse { web_page(url) } else { own_page(url) }
    }
}

/// Chromium's callbacks for a web view (on the app's main thread).
mod handlers {
    use super::{Mode, WebEvent, may_go_out, web_engine, web_page};
    use cef::*;

    /// The native cursor `on_cursor_change` hands over, as the cef crate
    /// types it on each platform.
    #[cfg(target_os = "macos")]
    type CursorHandle = *mut u8;
    #[cfg(windows)]
    type CursorHandle = cef_dll_sys::HCURSOR;
    #[cfg(target_os = "linux")]
    type CursorHandle = std::os::raw::c_ulong;

    wrap_client! {
        pub struct PaneClient {
            mode: Mode,
        }

        impl Client {
            fn life_span_handler(&self) -> Option<cef::LifeSpanHandler> {
                Some(LifeSpan::new(self.mode.clone()))
            }

            fn request_handler(&self) -> Option<cef::RequestHandler> {
                Some(Requests::new(self.mode.clone()))
            }

            // Every page: an app page's messages come as console lines.
            fn display_handler(&self) -> Option<cef::DisplayHandler> {
                Some(Display::new(self.mode.clone()))
            }

            fn render_handler(&self) -> Option<cef::RenderHandler> {
                self.mode.surface.clone().map(super::web_osr::OffScreenRender::new)
            }

            fn load_handler(&self) -> Option<cef::LoadHandler> {
                self.mode.browse.then(|| Loads::new(self.mode.clone()))
            }

            fn context_menu_handler(&self) -> Option<cef::ContextMenuHandler> {
                Some(Menus::new(self.mode.clone()))
            }

            fn keyboard_handler(&self) -> Option<cef::KeyboardHandler> {
                self.mode.browse.then(|| Keys::new(self.mode.clone()))
            }

            fn focus_handler(&self) -> Option<cef::FocusHandler> {
                Some(Focus::new(self.mode.clone()))
            }

            fn download_handler(&self) -> Option<cef::DownloadHandler> {
                self.mode.browse.then(|| Downloads::new(self.mode.clone()))
            }
        }
    }

    wrap_focus_handler! {
        struct Focus {
            mode: Mode,
        }

        impl FocusHandler {
            // The page took the keys: the app's focus follows (the address
            // bar lets go), and until it has, the keys stay with the page.
            // An app page has no focus of its own in the app: `keep_keys`
            // notes where the app's was when the page took the keys.
            fn on_got_focus(&self, _browser: Option<&mut cef::Browser>) {
                self.mode.taking.store(true, std::sync::atomic::Ordering::Relaxed);
                if self.mode.browse {
                    (self.mode.on)(WebEvent::Focused);
                }
            }
        }
    }

    wrap_download_handler! {
        struct Downloads {
            mode: Mode,
        }

        impl DownloadHandler {
            fn can_download(&self, _browser: Option<&mut cef::Browser>, _url: Option<&cef::CefString>, _request_method: Option<&cef::CefString>) -> ::std::os::raw::c_int {
                1
            }

            // Saved to the Downloads folder, as browsers do (left alone,
            // Chromium here drops every download).
            fn on_before_download(
                &self,
                _browser: Option<&mut cef::Browser>,
                _download_item: Option<&mut cef::DownloadItem>,
                suggested_name: Option<&cef::CefString>,
                callback: Option<&mut cef::BeforeDownloadCallback>,
            ) -> ::std::os::raw::c_int {
                use cef::ImplBeforeDownloadCallback;
                let Some(callback) = callback else { return 0 };
                let path = super::download_path(&text(suggested_name));
                callback.cont(Some(&cef::CefString::from(path.to_string_lossy().as_ref())), 0);
                1
            }

            fn on_download_updated(&self, _browser: Option<&mut cef::Browser>, download_item: Option<&mut cef::DownloadItem>, _callback: Option<&mut cef::DownloadItemCallback>) {
                use cef::ImplDownloadItem;
                if let Some(item) = download_item
                    && item.is_complete() == 1
                {
                    (self.mode.on)(WebEvent::Downloaded(cef::CefString::from(&item.full_path()).to_string()));
                }
            }
        }
    }

    /// The OS key event `on_pre_key_event` hands over, as the cef crate
    /// types it on each platform.
    #[cfg(target_os = "macos")]
    type OsEvent<'a> = *mut u8;
    #[cfg(windows)]
    type OsEvent<'a> = Option<&'a mut cef_dll_sys::MSG>;
    #[cfg(target_os = "linux")]
    type OsEvent<'a> = Option<&'a mut cef_dll_sys::XEvent>;

    /// Our own items in a page's context menu.
    const OPEN_IN_TAB: i32 = cef_dll_sys::cef_menu_id_t::MENU_ID_USER_FIRST as i32;
    const INSPECT: i32 = OPEN_IN_TAB + 1;
    const VIEW_SOURCE: i32 = cef_dll_sys::cef_menu_id_t::MENU_ID_VIEW_SOURCE as i32;

    /// DevTools for `browser`, in a window of their own; at `at` (the
    /// page's coordinates), the element there is shown.
    fn dev_tools(browser: &cef::Browser, at: Option<cef::Point>) {
        use cef::{ImplBrowser, ImplBrowserHost};
        if let Some(host) = browser.host() {
            let info = dev_tools_window();
            let settings = cef::BrowserSettings::default();
            host.show_dev_tools(Some(&info), None, Some(&settings), at.as_ref());
        }
    }

    /// A window of its own for DevTools, a browser's usual size for them.
    #[cfg(windows)]
    fn dev_tools_window() -> cef::WindowInfo {
        cef::WindowInfo::default().set_as_popup(cef::sys::HWND(std::ptr::null_mut()), "DevTools")
    }
    #[cfg(not(windows))]
    fn dev_tools_window() -> cef::WindowInfo {
        cef::WindowInfo { window_name: cef::CefString::from("DevTools"), bounds: cef::Rect { x: 80, y: 80, width: 1100, height: 760 }, ..Default::default() }
    }

    fn toggle_dev_tools(browser: &cef::Browser) {
        use cef::{ImplBrowser, ImplBrowserHost};
        match browser.host() {
            Some(host) if host.has_dev_tools() == 1 => host.close_dev_tools(),
            Some(_) => dev_tools(browser, None),
            None => {}
        }
    }

    fn userfree(s: &cef::CefStringUserfree) -> String {
        cef::CefString::from(s).to_string()
    }

    wrap_context_menu_handler! {
        struct Menus {
            mode: Mode,
        }

        impl ContextMenuHandler {
            // A web page's menu gets "open link in new tab" and "inspect";
            // the app's own pages have no source or DevTools to show.
            fn on_before_context_menu(
                &self,
                _browser: Option<&mut cef::Browser>,
                _frame: Option<&mut cef::Frame>,
                params: Option<&mut cef::ContextMenuParams>,
                model: Option<&mut cef::MenuModel>,
            ) {
                use cef::{ImplContextMenuParams, ImplMenuModel};
                let (Some(params), Some(model)) = (params, model) else { return };
                if !self.mode.browse {
                    model.remove(VIEW_SOURCE);
                    return;
                }
                let link = userfree(&params.link_url());
                if web_page(&link) {
                    model.insert_item_at(0, OPEN_IN_TAB, Some(&cef::CefString::from(crate::i18n::t("browser.open_in_tab").as_str())));
                    model.insert_separator_at(1);
                }
                if model.count() > 0 {
                    model.add_separator();
                }
                model.add_item(INSPECT, Some(&cef::CefString::from(crate::i18n::t("browser.inspect").as_str())));
            }

            fn on_context_menu_command(
                &self,
                browser: Option<&mut cef::Browser>,
                _frame: Option<&mut cef::Frame>,
                params: Option<&mut cef::ContextMenuParams>,
                command_id: ::std::os::raw::c_int,
                _event_flags: cef::EventFlags,
            ) -> ::std::os::raw::c_int {
                use cef::ImplContextMenuParams;
                let (Some(browser), Some(params)) = (browser, params) else { return 0 };
                match command_id {
                    OPEN_IN_TAB => (self.mode.on)(WebEvent::Popup(userfree(&params.link_url()))),
                    INSPECT => dev_tools(browser, Some(cef::Point { x: params.xcoord(), y: params.ycoord() })),
                    // Chromium's own goes to a window of its own, which an
                    // embedded page has not: a tab of the app's shows it.
                    VIEW_SOURCE if self.mode.browse => {
                        let page = userfree(&params.page_url());
                        (self.mode.on)(WebEvent::Popup(format!("{}{page}", super::VIEW_SOURCE)));
                    }
                    VIEW_SOURCE => {}
                    _ => return 0,
                }
                1
            }
        }
    }

    wrap_keyboard_handler! {
        struct Keys {
            mode: Mode,
        }

        impl KeyboardHandler {
            // A browser's keys: DevTools (F12, Ctrl+Shift+I / ⌥⌘I), reload
            // (F5, Ctrl/⌘+R), zoom (Ctrl/⌘ with + - 0), back and forward
            // (Alt+arrows / ⌘[ ⌘]).
            fn on_pre_key_event(
                &self,
                browser: Option<&mut cef::Browser>,
                event: Option<&cef::KeyEvent>,
                _os_event: OsEvent<'_>,
                _is_keyboard_shortcut: Option<&mut ::std::os::raw::c_int>,
            ) -> ::std::os::raw::c_int {
                use cef::{ImplBrowser, ImplBrowserHost};
                let (Some(browser), Some(event)) = (browser, event) else { return 0 };
                if event.type_ != cef::KeyEventType::RAWKEYDOWN {
                    return 0;
                }
                let Some(action) = super::key_action(event.windows_key_code, event.modifiers) else { return 0 };
                let host = browser.host();
                match action {
                    super::KeyAction::DevTools => toggle_dev_tools(browser),
                    super::KeyAction::Reload => browser.reload(),
                    super::KeyAction::Back => browser.go_back(),
                    super::KeyAction::Forward => browser.go_forward(),
                    super::KeyAction::Address => (self.mode.on)(WebEvent::ToAddress),
                    super::KeyAction::Zoom(z) => {
                        let command = match z {
                            std::cmp::Ordering::Greater => cef::ZoomCommand::IN,
                            std::cmp::Ordering::Less => cef::ZoomCommand::OUT,
                            std::cmp::Ordering::Equal => cef::ZoomCommand::RESET,
                        };
                        if let Some(h) = host {
                            h.zoom(command);
                        }
                    }
                }
                1
            }
        }
    }

    fn text(s: Option<&cef::CefString>) -> String {
        s.map(ToString::to_string).unwrap_or_default()
    }

    fn frame_url(frame: &cef::Frame) -> String {
        use cef::ImplFrame;
        cef::CefString::from(&frame.url()).to_string()
    }

    fn is_main(frame: Option<&mut cef::Frame>) -> Option<cef::Frame> {
        use cef::ImplFrame;
        frame.filter(|f| f.is_main() == 1).map(|f| f.clone())
    }

    wrap_life_span_handler! {
        struct LifeSpan {
            mode: Mode,
        }

        impl LifeSpanHandler {
            // No new windows: a page asking for one says where to (the browser
            // pane loads it in place, the app opens it).
            fn on_before_popup(
                &self,
                _browser: Option<&mut cef::Browser>,
                _frame: Option<&mut cef::Frame>,
                _popup_id: ::std::os::raw::c_int,
                target_url: Option<&cef::CefString>,
                _target_frame_name: Option<&cef::CefString>,
                _target_disposition: cef::WindowOpenDisposition,
                user_gesture: ::std::os::raw::c_int,
                _popup_features: Option<&cef::PopupFeatures>,
                _window_info: Option<&mut cef::WindowInfo>,
                _client: Option<&mut Option<cef::Client>>,
                _settings: Option<&mut cef::BrowserSettings>,
                _extra_info: Option<&mut Option<cef::DictionaryValue>>,
                _no_javascript_access: Option<&mut ::std::os::raw::c_int>,
            ) -> ::std::os::raw::c_int {
                // Only on a click: a page opening windows by itself (an ad,
                // a loop) would fill the tab strip or start apps.
                let url = text(target_url);
                if user_gesture == 0 {
                    return 1;
                }
                if self.mode.browse && web_page(&url) {
                    (self.mode.on)(WebEvent::Popup(url));
                } else if may_go_out(&url) {
                    (self.mode.on)(WebEvent::External(url));
                }
                1
            }

            // A closing page's view is ours to take down. Left to Chromium, it
            // sends the close to the view's top-level window: the app's
            // (macOS `performClose:`, Windows WM_CLOSE), which would close
            // the app with a browser tab. Linux (X11) closes only its own
            // window; an off-screen page has none.
            fn do_close(&self, browser: Option<&mut cef::Browser>) -> ::std::os::raw::c_int {
                if self.mode.surface.is_some() || cfg!(target_os = "linux") {
                    return 0;
                }
                use cef::{ImplBrowser, ImplBrowserHost};
                let view = browser.and_then(|b| b.host()).map(|h| super::native::Handle::from_cef(h.window_handle()));
                match view {
                    Some(v) if !v.is_null() => {
                        super::native::destroy(v);
                        1
                    }
                    _ => 0,
                }
            }

            fn on_before_close(&self, browser: Option<&mut cef::Browser>) {
                use cef::ImplBrowser;
                if let Some(b) = browser {
                    web_engine::route_gone(b.identifier());
                }
            }
        }
    }

    wrap_request_handler! {
        struct Requests {
            mode: Mode,
        }

        impl RequestHandler {
            // Only what the view is for loads in it; any other link goes to the
            // system (`mailto:`, an app's scheme, a web page from the canvas).
            fn on_before_browse(
                &self,
                _browser: Option<&mut cef::Browser>,
                frame: Option<&mut cef::Frame>,
                request: Option<&mut cef::Request>,
                user_gesture: ::std::os::raw::c_int,
                _is_redirect: ::std::os::raw::c_int,
            ) -> ::std::os::raw::c_int {
                use cef::ImplRequest;
                let Some(request) = request else { return 0 };
                let url = cef::CefString::from(&request.url()).to_string();
                if self.mode.allows(&url) || is_main(frame).is_none() {
                    return 0;
                }
                // A page may hand an app's address to the system on a
                // click; without one (a script, a redirect) the browser
                // asks first, and an app page does not get to.
                if may_go_out(&url) {
                    if user_gesture != 0 {
                        (self.mode.on)(WebEvent::External(url));
                    } else if self.mode.browse {
                        (self.mode.on)(WebEvent::Launch(url));
                    }
                }
                1
            }

            // The page's process ended (a crash, out of memory, killed): it
            // is loaded again, up to three times a minute; past that a web
            // page says so, and an app page stays blank.
            fn on_render_process_terminated(
                &self,
                browser: Option<&mut cef::Browser>,
                status: cef::TerminationStatus,
                error_code: ::std::os::raw::c_int,
                _error_string: Option<&cef::CefString>,
            ) {
                use cef::ImplBrowser;
                let now = std::time::Instant::now();
                let again = {
                    let mut times = self.mode.crashes.lock().unwrap_or_else(|e| e.into_inner());
                    times.retain(|t| now.duration_since(*t) < std::time::Duration::from_secs(60));
                    times.push(now);
                    times.len() <= 3
                };
                cosmo_core::store::log_warn(&format!("web: a page's process ended ({status:?}, {error_code}){}", if again { ", loading it again" } else { "" }));
                if again {
                    if let Some(b) = browser {
                        b.reload();
                    }
                } else if self.mode.browse {
                    (self.mode.on)(WebEvent::Crashed);
                }
            }

            // A link opened another way (middle click, Ctrl/⌘+click): in a
            // new tab, as browsers do.
            fn on_open_urlfrom_tab(
                &self,
                _browser: Option<&mut cef::Browser>,
                _frame: Option<&mut cef::Frame>,
                target_url: Option<&cef::CefString>,
                target_disposition: cef::WindowOpenDisposition,
                _user_gesture: ::std::os::raw::c_int,
            ) -> ::std::os::raw::c_int {
                use cef::WindowOpenDisposition as D;
                let url = text(target_url);
                let new_tab = [D::NEW_FOREGROUND_TAB, D::NEW_BACKGROUND_TAB, D::NEW_WINDOW, D::NEW_POPUP].contains(&target_disposition);
                if !self.mode.browse || !new_tab || !web_page(&url) {
                    return 0;
                }
                (self.mode.on)(WebEvent::Popup(url));
                1
            }
        }
    }

    wrap_display_handler! {
        struct Display {
            mode: Mode,
        }

        impl DisplayHandler {
            fn on_title_change(&self, _browser: Option<&mut cef::Browser>, title: Option<&cef::CefString>) {
                (self.mode.on)(WebEvent::Title(text(title)));
            }

            // Off-screen pages say which pointer to show; the app shows it.
            fn on_cursor_change(
                &self,
                _browser: Option<&mut cef::Browser>,
                _cursor: CursorHandle,
                type_: cef::CursorType,
                _custom_cursor_info: Option<&cef::CursorInfo>,
            ) -> ::std::os::raw::c_int {
                match &self.mode.surface {
                    Some(surface) => {
                        surface.set_cursor(type_);
                        1
                    }
                    None => 0,
                }
            }

            // A page's console line that starts with the mark is a message
            // to the app (`window.ipc.postMessage`, see `web_engine`).
            fn on_console_message(
                &self,
                _browser: Option<&mut cef::Browser>,
                _level: cef::LogSeverity,
                message: Option<&cef::CefString>,
                _source: Option<&cef::CefString>,
                _line: ::std::os::raw::c_int,
            ) -> ::std::os::raw::c_int {
                let Some(ipc) = &self.mode.ipc else { return 0 };
                // Messages are small (a screen's name, places): a huge line
                // is not one, and would only cost the app.
                if message.is_some_and(|m| m.as_slice().is_some_and(|s| s.len() > 1 << 20)) {
                    return 1;
                }
                let message = text(message);
                match message.strip_prefix(web_engine::IPC_MARK) {
                    Some(body) => {
                        ipc(body.to_string());
                        1
                    }
                    None => 0,
                }
            }

            // The page's address changed, also without a load (a site
            // moving on by itself, as YouTube does): the address bar follows.
            fn on_address_change(&self, _browser: Option<&mut cef::Browser>, frame: Option<&mut cef::Frame>, url: Option<&cef::CefString>) {
                if is_main(frame).is_some() {
                    (self.mode.on)(WebEvent::Address(text(url)));
                }
            }

            fn on_favicon_urlchange(&self, _browser: Option<&mut cef::Browser>, icon_urls: Option<&mut cef::CefStringList>) {
                let first = icon_urls.and_then(|l| l.clone().into_iter().next()).filter(|u| web_page(u));
                if let Some(url) = first {
                    (self.mode.on)(WebEvent::Icon(url));
                }
            }
        }
    }

    wrap_load_handler! {
        struct Loads {
            mode: Mode,
        }

        impl LoadHandler {
            fn on_load_start(&self, _browser: Option<&mut cef::Browser>, frame: Option<&mut cef::Frame>, _transition_type: cef::TransitionType) {
                if let Some(f) = is_main(frame) {
                    (self.mode.on)(WebEvent::Started(frame_url(&f)));
                }
            }

            fn on_load_end(&self, _browser: Option<&mut cef::Browser>, frame: Option<&mut cef::Frame>, _http_status_code: ::std::os::raw::c_int) {
                if let Some(f) = is_main(frame) {
                    (self.mode.on)(WebEvent::Finished(frame_url(&f)));
                }
            }

            fn on_loading_state_change(&self, _browser: Option<&mut cef::Browser>, is_loading: ::std::os::raw::c_int, can_go_back: ::std::os::raw::c_int, can_go_forward: ::std::os::raw::c_int) {
                (self.mode.on)(WebEvent::Loading { loading: is_loading != 0, back: can_go_back != 0, forward: can_go_forward != 0 });
            }
        }
    }
}

use handlers::PaneClient;

/// What a key does in a browser tab, as browsers have it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum KeyAction {
    DevTools,
    Reload,
    Back,
    Forward,
    /// In (greater), out (less) or back to 100% (equal).
    Zoom(std::cmp::Ordering),
    /// The address bar (⌘L, Ctrl+L elsewhere).
    Address,
}

/// The browser key for `code` (Windows virtual key) with `modifiers`
/// (CEF's event flags), if it is one.
fn key_action(code: i32, modifiers: u32) -> Option<KeyAction> {
    const SHIFT: u32 = 1 << 1;
    const CONTROL: u32 = 1 << 2;
    const ALT: u32 = 1 << 3;
    const COMMAND: u32 = 1 << 7;
    let mods = modifiers & (SHIFT | CONTROL | ALT | COMMAND);
    // ⌘ on macOS, Ctrl elsewhere.
    let primary = if cfg!(target_os = "macos") { COMMAND } else { CONTROL };
    use std::cmp::Ordering::*;
    Some(match (code, mods) {
        (0x7B, 0) => KeyAction::DevTools,
        (0x49, m) if m == primary | SHIFT || (cfg!(target_os = "macos") && m == COMMAND | ALT) => KeyAction::DevTools,
        (0x74, 0) => KeyAction::Reload,
        (0x52, m) if m == primary => KeyAction::Reload,
        (0x25, ALT) if !cfg!(target_os = "macos") => KeyAction::Back,
        (0x27, ALT) if !cfg!(target_os = "macos") => KeyAction::Forward,
        (0xDB, m) if m == primary && cfg!(target_os = "macos") => KeyAction::Back,
        (0xDD, m) if m == primary && cfg!(target_os = "macos") => KeyAction::Forward,
        (0xBB | 0x6B, m) if m == primary || m == primary | SHIFT => KeyAction::Zoom(Greater),
        (0xBD | 0x6D, m) if m == primary => KeyAction::Zoom(Less),
        (0x30 | 0x60, m) if m == primary => KeyAction::Zoom(Equal),
        (0x4C, m) if m == primary => KeyAction::Address,
        _ => return None,
    })
}

/// `c` as CEF's ARGB colour.
fn argb(c: Hsla) -> u32 {
    let rgba = c.to_rgb();
    let byte = |v: f32| u32::from((v.clamp(0., 1.) * 255.).round() as u8);
    0xff00_0000 | byte(rgba.r) << 16 | byte(rgba.g) << 8 | byte(rgba.b)
}

impl WebPane {
    /// A web view in `parent` that loads `cosmo://localhost/<page>`;
    /// messages the page posts (`window.ipc.postMessage`) go to `ipc`
    /// (on another thread). Starts hidden. Call outside GPUI updates (see
    /// [`Parent`]), then [`register`](Self::register) it.
    pub fn new(parent: Parent, page: &str, serve: Serve, ipc: impl Fn(String) + Send + Sync + 'static, background: Hsla) -> anyhow::Result<Rc<Self>> {
        let route = web_engine::Route { serve: std::sync::Arc::new(serve) };
        let on: OnEvent = std::sync::Arc::new(|ev| {
            if let WebEvent::External(url) = ev {
                open_outside(&url);
            }
        });
        let mode = Mode { browse: false, on, ipc: Some(std::sync::Arc::new(ipc)), surface: None, taking: Default::default(), crashes: Default::default() };
        Self::make(parent, &format!("{}://localhost/{page}", web_engine::SCHEME), Some(argb(background)), mode, Some(route))
    }

    /// A web view in `parent` that browses the web from `url` (the browser
    /// pane). What happens in it comes to `on` ([`WebEvent`]): pages
    /// starting and finishing (their address), titles, icons, links to open
    /// elsewhere. Only `http`, `https` and `about:` pages load in it; any
    /// other link (`mailto:`, `file:`, an app's scheme) goes to `on` as
    /// [`WebEvent::External`] and the page stays. A page asking for a new
    /// window (`target="_blank"`) comes as [`WebEvent::Popup`]. Starts
    /// hidden; call outside GPUI updates (see [`Parent`]), then
    /// [`register`](Self::register) it. Pages stay white underneath, as in
    /// any browser.
    pub fn browse(parent: Parent, url: &str, on: impl Fn(WebEvent) + Send + Sync + 'static) -> anyhow::Result<Rc<Self>> {
        let mode = Mode { browse: true, on: std::sync::Arc::new(on), ipc: None, surface: None, taking: Default::default(), crashes: Default::default() };
        Self::make(parent, url, None, mode, None)
    }

    fn make(parent: Parent, url: &str, background: Option<u32>, mut mode: Mode, route: Option<web_engine::Route>) -> anyhow::Result<Rc<Self>> {
        use cef::{ImplBrowser, ImplBrowserHost};
        web_engine::start()?;
        let osr = web_osr::enabled().then(web_osr::OffScreen::new);
        let info = match &osr {
            // Off-screen: no window of its own (Wayland has none to give).
            Some(o) => {
                mode.surface = Some(o.surface.clone());
                cef::WindowInfo::default().set_as_windowless(native::handle_of(parent).unwrap_or_default().cef())
            }
            None => {
                let parent = native::handle_of(parent).ok_or_else(|| anyhow::anyhow!("no window to put a web view in"))?;
                #[allow(unused_mut)]
                let mut info = cef::WindowInfo { runtime_style: cef::RuntimeStyle::ALLOY, ..Default::default() }.set_as_child(parent.cef(), &cef::Rect { x: 0, y: 0, width: 1, height: 1 });
                #[cfg(target_os = "macos")]
                {
                    info.hidden = 1;
                }
                info
            }
        };
        let parent = native::handle_of(parent).unwrap_or_default();
        let taking = mode.taking.clone();
        let settings = cef::BrowserSettings {
            background_color: background.unwrap_or(0xffff_ffff),
            windowless_frame_rate: 60,
            ..Default::default()
        };
        let mut client = PaneClient::new(mode);
        web_engine::route_pending(route);
        let browser = cef::browser_host_create_browser_sync(Some(&info), Some(&mut client), Some(&cef::CefString::from(url)), Some(&settings), None, None);
        let Some(browser) = browser else {
            web_engine::route_pending(None);
            anyhow::bail!("Chromium could not make a page");
        };
        web_engine::route_made(browser.identifier());
        let view = if osr.is_some() {
            native::Handle::default()
        } else {
            let view = browser.host().map(|h| native::Handle::from_cef(h.window_handle())).filter(|h| !h.is_null()).ok_or_else(|| anyhow::anyhow!("the page has no view"))?;
            native::show(view, false);
            native::retain(view);
            native::retain(parent);
            view
        };
        Ok(Rc::new(Self {
            browser,
            view,
            parent,
            shown: Default::default(),
            window: Default::default(),
            placed: Default::default(),
            area: Default::default(),
            bounds: Default::default(),
            osr,
            focus: Default::default(),
            taking,
            anchor: Default::default(),
            scale: std::cell::Cell::new(0.),
        }))
    }

    /// The app's focus that stands for the page (the browser pane's): while
    /// it is elsewhere, the page does not keep the window's keys.
    pub fn set_focus_handle(&self, focus: FocusHandle) {
        *self.focus.borrow_mut() = Some(focus);
    }

    /// The app's focus went to the page ([`WebEvent::Focused`]).
    pub fn took_focus(&self) {
        self.taking.store(false, std::sync::atomic::Ordering::Relaxed);
    }

    /// The app's focus is somewhere else than the page, and not because the
    /// page has just taken the keys.
    fn left_by_app(&self, window: &Window, cx: &App) -> bool {
        use std::sync::atomic::Ordering::Relaxed;
        if let Some(focus) = self.focus.borrow().clone() {
            return !focus.is_focused(window) && !self.taking.load(Relaxed);
        }
        let now = window.focused(cx);
        if self.taking.swap(false, Relaxed) {
            *self.anchor.borrow_mut() = Some(now);
            return false;
        }
        let mut anchor = self.anchor.borrow_mut();
        match &*anchor {
            Some(was) if *was != now => {
                *anchor = None;
                true
            }
            _ => false,
        }
    }

    /// A page with no focus of its own that has just taken the keys: note
    /// where the app's focus is now (see `anchor`), between frames too.
    fn note_anchor(&self, cx: &mut App) {
        use std::sync::atomic::Ordering::Relaxed;
        if self.focus.borrow().is_some() || !self.taking.load(Relaxed) {
            return;
        }
        let Some(id) = self.window.get() else { return };
        let Some(handle) = cx.windows().into_iter().find(|w| w.window_id() == id) else { return };
        if let Ok(now) = handle.update(cx, |_, window, cx| window.focused(cx)) {
            self.taking.store(false, Relaxed);
            *self.anchor.borrow_mut() = Some(now);
        }
    }

    /// The window's keys go back to the app.
    pub fn release_keys(&self) {
        use cef::{ImplBrowser, ImplBrowserHost};
        if let Some(host) = self.browser.host() {
            host.set_focus(0);
        }
        native::focus_parent(self.parent);
    }

    /// Let the root hide it when it may not show ([`begin_frame`]), and keep
    /// Chromium's loop going.
    pub fn register(self: &Rc<Self>, cx: &mut App) {
        web_engine::ensure_pump(cx);
        if let Some(o) = &self.osr {
            o.set_focus_handle(cx.focus_handle());
        }
        cx.default_global::<Registry>().panes.push(Rc::downgrade(self));
    }

    /// The page laid the web view out at `bounds` (window coordinates) this
    /// frame: move it there and show it, if web views may show now.
    ///
    /// Call it in the prepaint of the area's element, and [`paint`](Self::paint)
    /// in its paint.
    pub fn place(&self, area: Bounds<Pixels>, window: &mut Window, cx: &App) {
        if let Some(id) = DRAWING.with(std::cell::Cell::get) {
            self.window.set(Some(id));
        }
        self.placed.set(true);
        self.area.set(Some(area));
        // A page in a native view is moved and shown at the frame's end
        // (`end_frame`), clear of what floats over it.
        if let Some(o) = &self.osr {
            // Part of the frame: whatever is drawn over it simply covers it.
            o.place(&self.browser, area, window, cx);
            self.show(true);
        }
    }

    /// Draw the page in its area (the paint of the element whose prepaint
    /// placed it): only a page drawn off-screen needs this.
    pub fn paint(&self, window: &mut Window, cx: &mut App) {
        if let Some(o) = &self.osr
            && self.placed.get()
        {
            o.paint(&self.browser, window, cx);
        }
    }

    /// Move it to its area, clear of the floating things.
    fn apply(&self, floats: &[Bounds<Pixels>]) {
        if self.osr.is_some() {
            return;
        }
        let Some(area) = self.area.get() else { return };
        let bounds = clear_of(area, floats);
        let scale = SCALE.with(std::cell::Cell::get);
        if self.bounds.get() != Some(bounds) || self.scale.get() != scale {
            self.bounds.set(Some(bounds));
            self.scale.set(scale);
            native::place(self.view, self.parent, bounds, scale);
            use cef::{ImplBrowser, ImplBrowserHost};
            if let Some(host) = self.browser.host() {
                host.was_resized();
            }
        }
    }

    /// Show or hide it (hidden: the page is not on screen, or covered).
    pub fn show(&self, on: bool) {
        if self.shown.get() == on {
            return;
        }
        self.shown.set(on);
        if let Some(o) = &self.osr {
            if !on {
                o.reset();
            }
        } else {
            native::show(self.view, on);
        }
        use cef::{ImplBrowser, ImplBrowserHost};
        if let Some(host) = self.browser.host() {
            host.was_hidden(i32::from(!on));
            if !on {
                // Keys go back to the app once it is gone.
                host.set_focus(0);
                if self.osr.is_none() {
                    native::focus_parent(self.parent);
                }
            }
        }
    }

    /// Call into the page: only scripts the app writes itself, with any data
    /// in them serialised as JSON (`serde_json`), never text from elsewhere
    /// spliced in as code.
    pub fn run_script(&self, js: &str) {
        use cef::{ImplBrowser, ImplFrame};
        if let Some(frame) = self.browser.main_frame() {
            frame.execute_java_script(Some(&cef::CefString::from(js)), Some(&cef::CefString::from("")), 0);
        }
    }

    /// Load `url` (the browser pane's address bar).
    pub fn load(&self, url: &str) {
        use cef::{ImplBrowser, ImplFrame};
        if let Some(frame) = self.browser.main_frame() {
            frame.load_url(Some(&cef::CefString::from(url)));
        }
    }

    /// Load the page again.
    pub fn reload(&self) {
        use cef::ImplBrowser;
        self.browser.reload();
    }

    /// One step back (`-1`) or forward (`1`) in the page's history.
    pub fn go(&self, step: i32) {
        use cef::ImplBrowser;
        if step < 0 { self.browser.go_back() } else { self.browser.go_forward() }
    }

    /// Stop loading the page.
    pub fn stop(&self) {
        use cef::ImplBrowser;
        self.browser.stop_load();
    }
}

impl Drop for WebPane {
    fn drop(&mut self) {
        use cef::{ImplBrowser, ImplBrowserHost};
        if self.osr.is_none() {
            // Keys it had go back to the app (a hidden or closed view keeps them).
            let had_keys = native::holds_keys(self.view);
            native::show(self.view, false);
            if had_keys {
                native::focus_parent(self.parent);
            }
        }
        if let Some(host) = self.browser.host() {
            host.close_browser(1);
        }
        if self.osr.is_none() {
            native::release(self.view);
            native::release(self.parent);
        }
    }
}

/// A link out of an app page: the system's browser or app opens it.
fn open_outside(url: &str) {
    if url.is_empty() || own_page(url) {
        return;
    }
    web_engine::open_outside(url);
}

thread_local! {
    /// The scale of the window being drawn (pixels per point), for the
    /// platforms whose child windows are placed in pixels.
    static SCALE: std::cell::Cell<f32> = const { std::cell::Cell::new(1.) };
}

/// Placing, showing and focusing the browser's native view.
mod native {
    use gpui_kit::{Bounds, Pixels};

    #[derive(Clone, Copy, PartialEq, Eq, Default)]
    pub struct Handle(usize);

    impl Handle {
        pub fn is_null(self) -> bool {
            self.0 == 0
        }

        #[cfg(target_os = "macos")]
        pub fn cef(self) -> cef::sys::cef_window_handle_t {
            self.0 as _
        }
        #[cfg(target_os = "macos")]
        pub fn from_cef(h: cef::sys::cef_window_handle_t) -> Self {
            Self(h as usize)
        }

        #[cfg(windows)]
        pub fn cef(self) -> cef::sys::cef_window_handle_t {
            cef::sys::HWND(self.0 as _)
        }
        #[cfg(windows)]
        pub fn from_cef(h: cef::sys::cef_window_handle_t) -> Self {
            Self(h.0 as usize)
        }

        #[cfg(target_os = "linux")]
        pub fn cef(self) -> cef::sys::cef_window_handle_t {
            self.0 as _
        }
        #[cfg(target_os = "linux")]
        pub fn from_cef(h: cef::sys::cef_window_handle_t) -> Self {
            Self(h as usize)
        }
    }

    /// The native parent of a GPUI window.
    pub fn handle_of(parent: super::Parent) -> Option<Handle> {
        use raw_window_handle::RawWindowHandle as R;
        let h = match parent.0 {
            #[cfg(target_os = "macos")]
            R::AppKit(h) => h.ns_view.as_ptr() as usize,
            #[cfg(windows)]
            R::Win32(h) => h.hwnd.get() as usize,
            #[cfg(target_os = "linux")]
            R::Xcb(h) => h.window.get() as usize,
            #[cfg(target_os = "linux")]
            R::Xlib(h) => h.window as usize,
            _ => return None,
        };
        (h != 0).then_some(Handle(h))
    }

    #[cfg(target_os = "macos")]
    mod mac {
        use objc2::encode::{Encode, Encoding};
        use objc2::msg_send;
        use objc2::runtime::{AnyObject, Bool};

        #[repr(C)]
        #[derive(Clone, Copy)]
        pub struct Point {
            pub x: f64,
            pub y: f64,
        }
        #[repr(C)]
        #[derive(Clone, Copy)]
        pub struct Size {
            pub width: f64,
            pub height: f64,
        }
        #[repr(C)]
        #[derive(Clone, Copy)]
        pub struct Rect {
            pub origin: Point,
            pub size: Size,
        }
        // SAFETY: laid out as CoreGraphics' CGPoint, CGSize and CGRect.
        unsafe impl Encode for Point {
            const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
        }
        unsafe impl Encode for Size {
            const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
        }
        unsafe impl Encode for Rect {
            const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
        }

        pub fn obj(h: super::Handle) -> *mut AnyObject {
            h.0 as *mut AnyObject
        }

        pub fn flipped(view: *mut AnyObject) -> bool {
            // SAFETY: a live NSView.
            let f: Bool = unsafe { msg_send![view, isFlipped] };
            f.as_bool()
        }

        pub fn bounds(view: *mut AnyObject) -> Rect {
            // SAFETY: a live NSView.
            unsafe { msg_send![view, bounds] }
        }

        pub fn set_frame(view: *mut AnyObject, r: Rect) {
            // SAFETY: a live NSView.
            unsafe {
                let _: () = msg_send![view, setFrame: r];
            }
        }

        pub fn set_hidden(view: *mut AnyObject, hidden: bool) {
            // SAFETY: a live NSView.
            unsafe {
                let _: () = msg_send![view, setHidden: Bool::new(hidden)];
            }
        }

        /// The first responder of `view`'s window (null when none, or no window).
        pub fn first_responder(view: *mut AnyObject) -> *mut AnyObject {
            // SAFETY: a live NSView; its window may be gone (nil).
            unsafe {
                let window: *mut AnyObject = msg_send![view, window];
                if window.is_null() {
                    return std::ptr::null_mut();
                }
                msg_send![window, firstResponder]
            }
        }

        /// `r` is `view` or a view inside it.
        pub fn within(r: *mut AnyObject, view: *mut AnyObject) -> bool {
            if r.is_null() || view.is_null() {
                return false;
            }
            // SAFETY: live objects; only an NSView is asked whether it is in another.
            unsafe {
                let is_view: Bool = msg_send![r, isKindOfClass: objc2::class!(NSView)];
                if !is_view.as_bool() {
                    return false;
                }
                let inside: Bool = msg_send![r, isDescendantOf: view];
                inside.as_bool()
            }
        }

        /// The keys go nowhere from `r`: no responder, the window itself, or
        /// a view that is hidden or out of the window.
        pub fn lost(r: *mut AnyObject, window_of: *mut AnyObject) -> bool {
            // SAFETY: live objects.
            unsafe {
                let window: *mut AnyObject = msg_send![window_of, window];
                if r.is_null() || r == window {
                    return true;
                }
                let is_view: Bool = msg_send![r, isKindOfClass: objc2::class!(NSView)];
                if !is_view.as_bool() {
                    return false;
                }
                let in_window: *mut AnyObject = msg_send![r, window];
                let hidden: Bool = msg_send![r, isHiddenOrHasHiddenAncestor];
                in_window.is_null() || hidden.as_bool()
            }
        }

        /// The class of `r`, for the log.
        pub fn class_name(r: *mut AnyObject) -> String {
            if r.is_null() {
                return "nil".into();
            }
            // SAFETY: a live object.
            unsafe { (*r).class().name().to_string_lossy().into_owned() }
        }

        pub fn focus(view: *mut AnyObject) {
            // SAFETY: a live NSView; its window may be gone (nil).
            unsafe {
                let window: *mut AnyObject = msg_send![view, window];
                if !window.is_null() {
                    let _: Bool = msg_send![window, makeFirstResponder: view];
                }
            }
        }
    }

    /// Put `view` at `b` (points, window coordinates from the top left).
    #[cfg(target_os = "macos")]
    pub fn place(view: Handle, parent: Handle, b: Bounds<Pixels>, _scale: f32) {
        let (x, y, w, h) = (f64::from(f32::from(b.origin.x)), f64::from(f32::from(b.origin.y)), f64::from(f32::from(b.size.width)), f64::from(f32::from(b.size.height)));
        let p = mac::obj(parent);
        let y = if mac::flipped(p) { y } else { mac::bounds(p).size.height - y - h };
        mac::set_frame(mac::obj(view), mac::Rect { origin: mac::Point { x, y }, size: mac::Size { width: w, height: h } });
    }

    #[cfg(target_os = "macos")]
    pub fn show(view: Handle, on: bool) {
        mac::set_hidden(mac::obj(view), !on);
    }

    /// Take the browser's view out of the window: Chromium then ends the
    /// browser (its view going is its cue), with no close sent to the window.
    #[cfg(target_os = "macos")]
    pub fn destroy(view: Handle) {
        // SAFETY: the browser's own NSView, held by its superview.
        unsafe {
            let _: () = objc2::msg_send![mac::obj(view), removeFromSuperview];
        }
    }

    #[cfg(target_os = "macos")]
    pub fn focus_parent(parent: Handle) {
        mac::focus(mac::obj(parent));
    }

    /// The browser's view (or one inside it) has the window's keys.
    #[cfg(target_os = "macos")]
    pub fn holds_keys(view: Handle) -> bool {
        let v = mac::obj(view);
        !view.is_null() && mac::within(mac::first_responder(v), v)
    }

    /// When the window's keys go nowhere (the view that had them was hidden
    /// or taken out), the app's view takes them.
    #[cfg(target_os = "macos")]
    pub fn keys_to_app(parent: Handle) {
        let p = mac::obj(parent);
        // SAFETY: the app's live view.
        let window: *mut objc2::runtime::AnyObject = unsafe { objc2::msg_send![p, window] };
        if window.is_null() {
            return;
        }
        let r = mac::first_responder(p);
        if r != p && mac::lost(r, p) {
            if cfg!(debug_assertions) {
                eprintln!("cosmo: the window's keys were lost ({}); the app takes them back", mac::class_name(r));
            }
            mac::focus(p);
        }
    }

    #[cfg(windows)]
    pub fn place(view: Handle, _parent: Handle, b: Bounds<Pixels>, scale: f32) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos};
        let px = |v: Pixels| (f32::from(v) * scale).round() as i32;
        // SAFETY: the browser's own child window.
        unsafe {
            SetWindowPos(view.0 as _, std::ptr::null_mut(), px(b.origin.x), px(b.origin.y), px(b.size.width), px(b.size.height), SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }

    #[cfg(windows)]
    pub fn show(view: Handle, on: bool) {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SW_HIDE, SW_SHOWNA, ShowWindow};
        // SAFETY: the browser's own child window.
        unsafe {
            ShowWindow(view.0 as _, if on { SW_SHOWNA } else { SW_HIDE });
        }
    }

    #[cfg(windows)]
    pub fn destroy(view: Handle) {
        // SAFETY: the browser's own child window.
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::DestroyWindow(view.0 as _);
        }
    }

    #[cfg(target_os = "linux")]
    pub fn destroy(_view: Handle) {}

    #[cfg(windows)]
    pub fn focus_parent(parent: Handle) {
        // SAFETY: the app's own window.
        unsafe {
            windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus(parent.0 as _);
        }
    }

    /// The browser's window (or one inside it) has the keys.
    #[cfg(windows)]
    pub fn holds_keys(view: Handle) -> bool {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetFocus;
        use windows_sys::Win32::UI::WindowsAndMessaging::IsChild;
        // SAFETY: plain window queries.
        unsafe {
            let f = GetFocus();
            !view.is_null() && !f.is_null() && (f as usize == view.0 || IsChild(view.0 as _, f) != 0)
        }
    }

    /// When the keys are with a hidden window of the app's (a web view that
    /// had them and was hidden), the app's window takes them.
    #[cfg(windows)]
    pub fn keys_to_app(parent: Handle) {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetFocus;
        use windows_sys::Win32::UI::WindowsAndMessaging::{IsChild, IsWindowVisible};
        // SAFETY: plain window queries on the app's own windows.
        unsafe {
            let f = GetFocus();
            if !f.is_null() && f as usize != parent.0 && IsChild(parent.0 as _, f) != 0 && IsWindowVisible(f) == 0 {
                eprintln!("cosmo: the window's keys were with a hidden window; the app takes them back");
                focus_parent(parent);
            }
        }
    }

    /// Linux (X11): the browser's window is moved through a connection of
    /// our own (it is CEF's, a child of the app's window).
    #[cfg(target_os = "linux")]
    mod x11 {
        use x11rb::connection::Connection;
        use x11rb::protocol::xproto::ConnectionExt as _;

        thread_local! {
            static CONN: Option<x11rb::rust_connection::RustConnection> = x11rb::connect(None).ok().map(|(c, _)| c);
        }

        pub fn with(f: impl FnOnce(&x11rb::rust_connection::RustConnection)) {
            CONN.with(|c| {
                if let Some(c) = c {
                    f(c);
                    let _ = c.flush();
                }
            });
        }

        pub fn configure(c: &x11rb::rust_connection::RustConnection, window: u32, x: i32, y: i32, w: u32, h: u32) {
            let aux = x11rb::protocol::xproto::ConfigureWindowAux::new().x(x).y(y).width(w.max(1)).height(h.max(1));
            let _ = c.configure_window(window, &aux);
        }

        pub fn map(c: &x11rb::rust_connection::RustConnection, window: u32, on: bool) {
            let _ = if on { c.map_window(window) } else { c.unmap_window(window) };
        }
    }

    #[cfg(target_os = "linux")]
    pub fn place(view: Handle, _parent: Handle, b: Bounds<Pixels>, scale: f32) {
        let px = |v: Pixels| (f32::from(v) * scale).round() as i32;
        x11::with(|c| x11::configure(c, view.0 as u32, px(b.origin.x), px(b.origin.y), px(b.size.width).max(1) as u32, px(b.size.height).max(1) as u32));
    }

    #[cfg(target_os = "linux")]
    pub fn show(view: Handle, on: bool) {
        x11::with(|c| x11::map(c, view.0 as u32, on));
    }

    #[cfg(target_os = "linux")]
    pub fn focus_parent(_parent: Handle) {}

    #[cfg(target_os = "linux")]
    pub fn holds_keys(_view: Handle) -> bool {
        false
    }

    #[cfg(target_os = "linux")]
    pub fn keys_to_app(_parent: Handle) {}

    /// Keep `h` alive while a pane uses it: the window it is in can close
    /// (a popout) before the pane is dropped, and the pane still messages
    /// its views then. [`release`] when done. A window handle elsewhere is
    /// checked by the system on each call.
    #[cfg(target_os = "macos")]
    pub fn retain(h: Handle) {
        if !h.is_null() {
            // SAFETY: a live NSView.
            unsafe {
                objc2::ffi::objc_retain(mac::obj(h));
            }
        }
    }

    #[cfg(target_os = "macos")]
    pub fn release(h: Handle) {
        if !h.is_null() {
            // SAFETY: retained by `retain`.
            unsafe { objc2::ffi::objc_release(mac::obj(h)) }
        }
    }

    #[cfg(not(target_os = "macos"))]
    pub fn retain(_h: Handle) {}

    #[cfg(not(target_os = "macos"))]
    pub fn release(_h: Handle) {}
}

/// A colour as CSS (`hsla(…)`).
pub fn css(c: Hsla) -> String {
    format!("hsla({:.1}, {:.1}%, {:.1}%, {:.3})", c.h * 360., c.s * 100., c.l * 100., c.a)
}

#[cfg(test)]
mod tests {
    use super::{KeyAction, clear_of, key_action, web_page};

    #[test]
    fn the_browser_loads_web_pages_only() {
        assert!(web_page("https://example.com/a?b"));
        assert!(web_page("HTTP://localhost:3000"));
        assert!(web_page("about:blank"));
        assert!(!web_page("file:///etc/passwd"));
        assert!(!web_page("mailto:someone@example.com"));
        assert!(!web_page("cosmo://localhost/canvas.html"));
        assert!(!web_page("javascript:alert(1)"));
        // A web page's source, as a page of its own; nothing else's.
        assert!(web_page("view-source:https://example.com/"));
        assert!(!web_page("view-source:file:///etc/passwd"));
    }

    #[test]
    fn browser_keys_do_what_browsers_do() {
        const SHIFT: u32 = 2;
        const CONTROL: u32 = 4;
        const COMMAND: u32 = 128;
        let primary = if cfg!(target_os = "macos") { COMMAND } else { CONTROL };
        assert_eq!(key_action(0x7B, 0), Some(KeyAction::DevTools));
        assert_eq!(key_action(0x49, primary | SHIFT), Some(KeyAction::DevTools));
        assert_eq!(key_action(0x74, 0), Some(KeyAction::Reload));
        assert_eq!(key_action(0x52, primary), Some(KeyAction::Reload));
        assert_eq!(key_action(0xBB, primary), Some(KeyAction::Zoom(std::cmp::Ordering::Greater)));
        assert_eq!(key_action(0x30, primary), Some(KeyAction::Zoom(std::cmp::Ordering::Equal)));
        assert_eq!(key_action(0x4C, primary), Some(KeyAction::Address), "⌘L / Ctrl+L: the address bar");
        // Typing goes to the page.
        assert_eq!(key_action(0x52, 0), None);
        assert_eq!(key_action(0x49, SHIFT), None);
    }
    use gpui_kit::{Bounds, point, px, size};

    #[test]
    fn a_web_view_makes_room_for_toasts() {
        let area = Bounds::new(point(px(200.), px(100.)), size(px(800.), px(600.)));
        assert_eq!(clear_of(area, &[]), area);
        // Toasts at the bottom right: the view ends above them.
        let bottom = Bounds::new(point(px(700.), px(560.)), size(px(300.), px(120.)));
        let b = clear_of(area, &[bottom]);
        assert_eq!((b.top(), b.bottom()), (px(100.), px(552.)));
        // At the top right: it starts below them.
        let top = Bounds::new(point(px(700.), px(90.)), size(px(300.), px(80.)));
        let b = clear_of(area, &[top]);
        assert_eq!((b.top(), b.bottom()), (px(178.), px(700.)));
        // Elsewhere: untouched.
        let away = Bounds::new(point(px(0.), px(0.)), size(px(100.), px(50.)));
        assert_eq!(clear_of(area, &[away]), area);
        // A tip and the toasts, both at the bottom: it ends above the higher.
        let tip = Bounds::new(point(px(400.), px(500.)), size(px(300.), px(100.)));
        let b = clear_of(area, &[bottom, tip]);
        assert_eq!((b.top(), b.bottom()), (px(100.), px(492.)));
    }
}
