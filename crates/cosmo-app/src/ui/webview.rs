//! A native web view inside a GPUI window: WebView2 on Windows, WKWebView
//! on macOS (through `wry`), placed as a child of the window over an area a
//! page lays out. Linux has no web view that fits a GPUI window, so
//! [`supported`] is false there and callers show something else.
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

use gpui_kit::*;
use std::rc::{Rc, Weak};

/// Whether this platform can embed a web view (not in the headless UI
/// tests, which have no real window to put one in).
pub const fn supported() -> bool {
    cfg!(any(windows, target_os = "macos")) && !cfg!(test)
}

/// What a web view loads: a page from the `cosmo://localhost/` scheme,
/// whose files `serve` returns (body and content type; `None` is 404).
pub type Serve = Box<dyn Fn(&str) -> Option<(Vec<u8>, &'static str)> + Send + Sync>;

/// The web views of the app, to hide them when they may not show.
#[derive(Default)]
struct Registry {
    panes: Vec<Weak<WebPane>>,
    allowed: bool,
    /// Where floating things (toasts, a tip, the pet) are this frame.
    floats: Vec<Bounds<Pixels>>,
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
    COVERED.with(|c| c.set(false));
    COVERS.with(|c| c.set((0, c.get().0)));
    MENUS.with(|m| m.borrow_mut().clear());
    let reg = cx.default_global::<Registry>();
    reg.allowed = allowed;
    reg.floats.clear();
    reg.panes.retain(|p| p.strong_count() > 0);
    for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.window.get() == Some(id)) {
        p.placed.set(false);
        if !allowed {
            p.show(false);
        }
    }
}

/// Called by the root's last element, after every page placed its web
/// view: a web view of the window that was not placed this frame hides,
/// and when something was drawn over the window, every one does.
pub fn end_frame(window: &Window, cx: &App) {
    let id = window.window_handle().window_id();
    DRAWING.with(|d| d.set(None));
    let covered = covered();
    if let Some(reg) = cx.try_global::<Registry>() {
        for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.window.get() == Some(id)) {
            if covered || !p.placed.get() {
                p.show(false);
            }
        }
    }
    // The last thing over the window went: one more frame, so what waits
    // for a clear window (the feature tip) comes back.
    if !covered && covered_last_frame() {
        window.request_animation_frame();
    }
}

/// Something floating over the page (toasts, a tip, the pet) was laid out
/// at `bounds` this frame: web views under it make room. Use as the
/// prepaint of a `canvas` filling the floating thing.
pub fn note_float(bounds: Bounds<Pixels>, cx: &mut App) {
    let reg = cx.default_global::<Registry>();
    reg.floats.push(bounds);
    let floats = reg.floats.clone();
    for p in reg.panes.iter().filter_map(Weak::upgrade) {
        p.apply(&floats);
    }
}

/// An element filling its parent that reports the parent as floating
/// ([`note_float`]).
pub fn float_marker() -> impl IntoElement {
    canvas(|bounds, _, cx| note_float(bounds, cx), |_, _, _, _| {}).absolute().inset_0()
}

fn registry(cx: &App) -> (bool, Vec<Bounds<Pixels>>) {
    cx.try_global::<Registry>().map(|r| (r.allowed, r.floats.clone())).unwrap_or_default()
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
    #[cfg(any(windows, target_os = "macos"))]
    view: wry::WebView,
    shown: std::cell::Cell<bool>,
    /// The window it was last placed in, and whether it was this frame.
    window: std::cell::Cell<Option<WindowId>>,
    placed: std::cell::Cell<bool>,
    /// Where the page laid it out, and where it is now (clear of floats).
    area: std::cell::Cell<Option<Bounds<Pixels>>>,
    bounds: std::cell::Cell<Option<Bounds<Pixels>>>,
}

/// The window a web view goes into, taken while the window is at hand
/// ([`parent_of`]) and used after: making a WebView2 runs the Windows message
/// loop until it is ready, so it must happen outside any GPUI update (the
/// app is borrowed there and the loop calls back into it).
#[derive(Clone, Copy)]
pub struct Parent(raw_window_handle::RawWindowHandle);

impl raw_window_handle::HasWindowHandle for Parent {
    fn window_handle(&self) -> Result<raw_window_handle::WindowHandle<'_>, raw_window_handle::HandleError> {
        // SAFETY: the handle is the GPUI window's own, and the web view is
        // made while that window is open (right after it was taken).
        Ok(unsafe { raw_window_handle::WindowHandle::borrow_raw(self.0) })
    }
}

/// The parent handle of `window`.
pub fn parent_of(window: &Window) -> Option<Parent> {
    raw_window_handle::HasWindowHandle::window_handle(window).ok().map(|h| Parent(h.as_raw()))
}

impl WebPane {
    /// A web view in `parent` that loads `cosmo://localhost/<page>`;
    /// messages the page posts (`window.ipc.postMessage`) go to `ipc`.
    /// Starts hidden. Call outside GPUI updates (see [`Parent`]), then
    /// [`register`](Self::register) it.
    #[cfg(any(windows, target_os = "macos"))]
    pub fn new(parent: Parent, page: &str, serve: Serve, ipc: impl Fn(String) + 'static, background: Hsla) -> anyhow::Result<Rc<Self>> {
        use std::borrow::Cow;
        use wry::http::{Response, StatusCode, header::CONTENT_TYPE};
        let rgba = background.to_rgb();
        let byte = |v: f32| (v.clamp(0., 1.) * 255.).round() as u8;
        let view = wry::WebViewBuilder::new()
            .with_custom_protocol("cosmo".into(), move |_, request| {
                let found = serve(request.uri().path());
                let (status, body, kind) = match found {
                    Some((body, kind)) => (StatusCode::OK, body, kind),
                    None => (StatusCode::NOT_FOUND, Vec::new(), "text/plain"),
                };
                Response::builder().status(status).header(CONTENT_TYPE, kind).body(Cow::Owned(body)).unwrap_or_else(|_| Response::new(Cow::Borrowed(&[][..])))
            })
            .with_ipc_handler(move |req| ipc(req.into_body()))
            .with_background_color((byte(rgba.r), byte(rgba.g), byte(rgba.b), 255))
            .with_visible(false)
            .with_url(format!("cosmo://localhost/{page}"))
            .build_as_child(&parent)?;
        Ok(Rc::new(Self::wrap(view)))
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn new(_: Parent, _: &str, _: Serve, _: impl Fn(String) + 'static, _: Hsla) -> anyhow::Result<Rc<Self>> {
        anyhow::bail!("no web view on this platform")
    }

    #[cfg(any(windows, target_os = "macos"))]
    fn wrap(view: wry::WebView) -> Self {
        Self { view, shown: Default::default(), window: Default::default(), placed: Default::default(), area: Default::default(), bounds: Default::default() }
    }

    /// A web view in `parent` that browses the web from `url` (the browser
    /// pane). What happens in it comes to `on` ([`WebEvent`]): pages
    /// starting and finishing (their address), titles, links to open
    /// elsewhere. Only `http`, `https` and `about:` pages load in it; any
    /// other link (`mailto:`, `file:`, an app's scheme) goes to `on` as
    /// [`WebEvent::External`] and the page stays. A page asking for a new
    /// window (`target="_blank"`) loads in this one. Starts hidden; call
    /// outside GPUI updates (see [`Parent`]), then
    /// [`register`](Self::register) it.
    #[cfg(any(windows, target_os = "macos"))]
    ///
    /// No background colour is given: with one, wry turns the page's own
    /// background off (on macOS), and a page that sets none would show the
    /// app through it. Pages stay white underneath, as in any browser.
    pub fn browse(parent: Parent, url: &str, on: impl Fn(WebEvent) + 'static) -> anyhow::Result<Rc<Self>> {
        let on = Rc::new(on);
        let (nav, load, title, popup) = (on.clone(), on.clone(), on.clone(), on);
        let view = wry::WebViewBuilder::new()
            .with_navigation_handler(move |to| {
                if web_page(&to) {
                    return true;
                }
                nav(WebEvent::External(to));
                false
            })
            .with_on_page_load_handler(move |ev, url| {
                load(match ev {
                    wry::PageLoadEvent::Started => WebEvent::Started(url),
                    wry::PageLoadEvent::Finished => WebEvent::Finished(url),
                })
            })
            .with_document_title_changed_handler(move |t| title(WebEvent::Title(t)))
            .with_new_window_req_handler(move |to, _| {
                popup(WebEvent::Popup(to));
                wry::NewWindowResponse::Deny
            })
            .with_visible(false)
            .with_focused(false)
            .with_back_forward_navigation_gestures(true)
            .with_url(url);
        let view = with_browser_agent(view).build_as_child(&parent)?;
        Ok(Rc::new(Self::wrap(view)))
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn browse(_: Parent, _: &str, _: impl Fn(WebEvent) + 'static) -> anyhow::Result<Rc<Self>> {
        anyhow::bail!("no web view on this platform")
    }

    /// Load `url` (the browser pane's address bar).
    pub fn load(&self, url: &str) {
        #[cfg(any(windows, target_os = "macos"))]
        let _ = self.view.load_url(url);
        #[cfg(not(any(windows, target_os = "macos")))]
        let _ = url;
    }

    /// Load the page again.
    pub fn reload(&self) {
        #[cfg(any(windows, target_os = "macos"))]
        let _ = self.view.reload();
    }

    /// One step back (`-1`) or forward (`1`) in the page's history.
    pub fn go(&self, step: i32) {
        self.run_script(&format!("history.go({step})"));
    }

    /// Stop loading the page.
    pub fn stop(&self) {
        self.run_script("window.stop()");
    }

    /// Ask the page for its icon's address (its `<link rel="icon">`, else
    /// `/favicon.ico` of its origin); `on` gets it, on another thread.
    pub fn ask_icon(&self, on: impl Fn(String) + Send + 'static) {
        const JS: &str = "(function(){var l=document.querySelector('link[rel~=\"icon\"],link[rel=\"apple-touch-icon\"]');return (l&&l.href)?l.href:(location.origin&&location.origin!=='null'?location.origin+'/favicon.ico':'');})()";
        #[cfg(any(windows, target_os = "macos"))]
        let _ = self.view.evaluate_script_with_callback(JS, move |out| {
            // The result comes as JSON (a quoted string).
            let href = serde_json::from_str::<String>(&out).unwrap_or(out);
            if web_page(&href) {
                on(href);
            }
        });
        #[cfg(not(any(windows, target_os = "macos")))]
        let _ = (JS, on);
    }

    /// Let the root hide it when it may not show ([`begin_frame`]).
    pub fn register(self: &Rc<Self>, cx: &mut App) {
        cx.default_global::<Registry>().panes.push(Rc::downgrade(self));
    }

    /// The page laid the web view out at `bounds` (window coordinates) this
    /// frame: move it there and show it, if web views may show now.
    pub fn place(&self, area: Bounds<Pixels>, cx: &App) {
        let (allowed, floats) = registry(cx);
        if let Some(id) = DRAWING.with(std::cell::Cell::get) {
            self.window.set(Some(id));
        }
        self.placed.set(true);
        self.area.set(Some(area));
        self.apply(&floats);
        self.show(allowed && !covered());
    }

    /// Move it to its area, clear of the floating things.
    fn apply(&self, floats: &[Bounds<Pixels>]) {
        let Some(area) = self.area.get() else { return };
        let bounds = clear_of(area, floats);
        if self.bounds.get() != Some(bounds) {
            self.bounds.set(Some(bounds));
            #[cfg(any(windows, target_os = "macos"))]
            {
                use wry::dpi::{LogicalPosition, LogicalSize};
                let rect = wry::Rect {
                    position: LogicalPosition::new(f64::from(f32::from(bounds.origin.x)), f64::from(f32::from(bounds.origin.y))).into(),
                    size: LogicalSize::new(f64::from(f32::from(bounds.size.width)), f64::from(f32::from(bounds.size.height))).into(),
                };
                let _ = self.view.set_bounds(rect);
            }
        }
    }

    /// Show or hide it (hidden: the page is not on screen, or covered).
    pub fn show(&self, on: bool) {
        if self.shown.get() == on {
            return;
        }
        self.shown.set(on);
        #[cfg(any(windows, target_os = "macos"))]
        {
            let _ = self.view.set_visible(on);
            if !on {
                // Keys go back to the app once it is gone.
                let _ = self.view.focus_parent();
            }
        }
    }

    /// Call into the page: only scripts the app writes itself, with any data
    /// in them serialised as JSON (`serde_json`), never text from elsewhere
    /// spliced in as code.
    pub fn run_script(&self, js: &str) {
        #[cfg(any(windows, target_os = "macos"))]
        let _ = self.view.evaluate_script(js);
        #[cfg(not(any(windows, target_os = "macos")))]
        let _ = js;
    }
}

/// How a browsing pane names itself to sites. WKWebView's own agent has no
/// `Version/… Safari/…`, so sites (Google, among others) take it for an old
/// or unknown browser and send their bare fallback pages; Safari's agent
/// (the same engine) gets the real ones. On Windows WebView2 already names
/// itself as Edge.
#[cfg(target_os = "macos")]
fn with_browser_agent(b: wry::WebViewBuilder<'_>) -> wry::WebViewBuilder<'_> {
    b.with_user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15")
}
#[cfg(windows)]
fn with_browser_agent(b: wry::WebViewBuilder<'_>) -> wry::WebViewBuilder<'_> {
    b
}

/// What happens in a browsing web view ([`WebPane::browse`]). Linux has no
/// browsing web view, so there only [`WebEvent::Icon`] is ever made.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub enum WebEvent {
    /// A page started loading (its address).
    Started(String),
    /// A page finished loading.
    Finished(String),
    Title(String),
    /// A link the web view does not load (not a web page): the system opens it.
    External(String),
    /// A page asked for a new window with this address.
    Popup(String),
    /// The page's icon is at this address ([`WebPane::ask_icon`]).
    Icon(String),
}

/// Whether the browser pane loads `url` itself: web pages and `about:`.
pub fn web_page(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("about:")
}

/// A colour as CSS (`hsla(…)`).
pub fn css(c: Hsla) -> String {
    format!("hsla({:.1}, {:.1}%, {:.1}%, {:.3})", c.h * 360., c.s * 100., c.l * 100., c.a)
}

#[cfg(test)]
mod tests {
    use super::{clear_of, web_page};

    #[test]
    fn the_browser_loads_web_pages_only() {
        assert!(web_page("https://example.com/a?b"));
        assert!(web_page("HTTP://localhost:3000"));
        assert!(web_page("about:blank"));
        assert!(!web_page("file:///etc/passwd"));
        assert!(!web_page("mailto:someone@example.com"));
        assert!(!web_page("cosmo://localhost/canvas.html"));
        assert!(!web_page("javascript:alert(1)"));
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
