//! A web page inside a GPUI window: the system's own web view through
//! `wry` (WKWebView on macOS, WebView2 on Windows), its native view placed
//! as a child of the window over an area a page lays out. Where there is
//! none ([`supported`] is false: Linux for now, the headless tests) callers
//! show something else.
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
//!
//! What the system's web view does not tell the app by itself (the browser
//! keys pressed in a page, the page taking the keys, a site moving on
//! without loading a page) a small script in every page says
//! ([`hook_script`]).

use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};

/// Whether a web view can be made here (not in the headless UI tests,
/// which have no real window to put one in).
pub fn supported() -> bool {
    cfg!(web_view) && !cfg!(test)
}

/// The scheme of the app's own pages (`cosmo://localhost/<page>`).
pub const SCHEME: &str = "cosmo";

/// What a web view loads: a page from the `cosmo://localhost/` scheme,
/// whose files `serve` returns (body and content type; `None` is 404),
/// given the page's path (still %-encoded, no query).
pub type Serve = Box<dyn Fn(&str) -> Option<(Vec<u8>, &'static str)> + Send + Sync>;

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
    static COVERED: Cell<bool> = const { Cell::new(false) };
    /// How many things were drawn over the window this frame and the last.
    static COVERS: Cell<(u32, u32)> = const { Cell::new((0, 0)) };
    /// Counts the frames in which more was drawn over the window than in
    /// the one before (a dialog, a menu or a panel came up).
    static COVER_GEN: Cell<u64> = const { Cell::new(0) };
    /// Where the menus and pickers open now are (laid out this frame).
    static MENUS: RefCell<Vec<Bounds<Pixels>>> = const { RefCell::new(Vec::new()) };
    /// The window being drawn (between [`begin_frame`] and [`end_frame`]):
    /// a web view placed now belongs to it.
    static DRAWING: Cell<Option<WindowId>> = const { Cell::new(None) };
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
    COVER_GEN.with(Cell::get)
}

fn covered() -> bool {
    COVERED.with(Cell::get)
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
            } else {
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
        for p in reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.window.get() == Some(id)) {
            if p.shown.get() && p.check_keys() && p.left_by_app(window, cx) {
                p.release_keys();
            }
        }
    }
    native::keys_to_app(parent);
}

/// The keys of every window with a web view go somewhere: when the view
/// that had them was hidden or taken out (a page's fullscreen ending, a
/// web view closing), the window's own view takes them. A timer calls it
/// ([`ensure_loop`]), frames or not.
fn guard_keys(cx: &mut App) {
    let Some(reg) = cx.try_global::<Registry>() else { return };
    // Only those that show: they are in a window that is open.
    let shown: Vec<_> = reg.panes.iter().filter_map(Weak::upgrade).filter(|p| p.shown.get()).collect();
    let mut seen = Vec::new();
    for p in &shown {
        p.check_keys();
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
    let drawing = DRAWING.with(Cell::get).is_some();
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
        reg.panes.iter().filter_map(Weak::upgrade).any(|p| p.shown.get() && p.bounds.get().is_some_and(|pb| pb.intersects(&b)))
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
    /// The system's web view (WKWebView, WebView2), through `wry`.
    #[cfg(web_view)]
    web: wry::WebView,
    /// Its native view (an NSView, an HWND).
    view: native::Handle,
    /// The window's view it is a child of.
    parent: native::Handle,
    /// What its handlers share with it.
    hub: Rc<Hub>,
    shown: Cell<bool>,
    /// The window it was last placed in, and whether it was this frame.
    window: Cell<Option<WindowId>>,
    placed: Cell<bool>,
    /// Where the page laid it out, and where it is now (clear of floats).
    area: Cell<Option<Bounds<Pixels>>>,
    bounds: Cell<Option<Bounds<Pixels>>>,
    /// The app's focus while the page has the keys ([`Self::set_focus_handle`]).
    focus: RefCell<Option<FocusHandle>>,
    /// A page with no focus of its own in the app (the screens canvas):
    /// where the app's focus was when the page took the keys. The keys
    /// stay with the page until the app's focus moves from there.
    anchor: RefCell<Option<Option<FocusHandle>>>,
    /// The scale it was placed at (a window moved to another screen).
    scale: Cell<f32>,
    /// The page's zoom (1: as the page comes).
    zoom: Cell<f64>,
    /// Whether it had the window's keys when last looked ([`Self::check_keys`]).
    held: Cell<bool>,
}

/// The window a web view goes into, taken while the window is at hand
/// ([`parent_of`]) and used after: making a WebView2 runs the Windows
/// message loop until it is ready, so it must happen outside any GPUI
/// update (the app is borrowed there and the loop calls back into it).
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

/// What happens in a browsing web view ([`WebPane::browse`]); comes on the
/// app's main thread, from the system's web view: only pass it on.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(web_view), allow(dead_code))]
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
    /// The page sent itself to an app's address (`zoommtg:`, `vscode:`):
    /// open it only if the user says so.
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
/// address or `mailto:`, never a local file, script, page data or the
/// engine's own pages.
fn may_go_out(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let Some((scheme, _)) = lower.split_once(':') else { return false };
    !scheme.is_empty()
        && !["file", "data", "blob", "javascript", "filesystem", "chrome", "chrome-extension", "chrome-untrusted", "devtools", "view-source", "about", "edge", "webkit", "x-apple-data-detectors", SCHEME]
            .contains(&scheme)
        && !web_page(url)
}

/// Whether the browser pane loads `url` itself: web pages and `about:`.
pub fn web_page(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let lower = lower.strip_prefix(VIEW_SOURCE).unwrap_or(&lower);
    lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("about:")
}

/// The prefix of a page's source shown as a page (`view-source:https://…`).
pub const VIEW_SOURCE: &str = "view-source:";

/// Whether `url` is one of the app's own pages (the screens canvas and its
/// screens): `cosmo://localhost/…`, which WebView2 serves as
/// `http://cosmo.localhost/…`.
fn own_page(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let rest = lower.strip_prefix(&format!("{SCHEME}://localhost")).or_else(|| {
        if cfg!(windows) { lower.strip_prefix(&format!("http://{SCHEME}.localhost")) } else { None }
    });
    rest.is_some_and(|r| r.is_empty() || r.starts_with(['/', '?', '#']))
}

/// Addresses that load inside a page without being a page of their own
/// (a frame's `about:blank`, page data, a script's blob).
fn inner_page(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    ["about:", "data:", "blob:"].iter().any(|s| lower.starts_with(s))
}

/// What the page's script ([`hook_script`]) puts before its messages to
/// the app: messages without it are the page's own (an app page's
/// `window.ipc.postMessage`).
const MARK: &str = "\u{1}cosmo ";

/// The script every page of a web view runs first, in every frame: it tells
/// the app when the page takes the keys and, in a browsing view, the
/// browser keys pressed in it, the site moving on by itself
/// (`history.pushState`, as YouTube does) and links opened another way.
/// The app does what a message asks only as far as it is harmless (a page
/// can send these too): the address shown is read from the web view
/// itself, never from the message.
///
/// `builtin`: the web view has the browser keys itself (WebView2: reload,
/// zoom, back and forward, DevTools, and new tabs on middle and Ctrl+click),
/// so the script leaves those alone.
fn hook_script(browse: bool, mac: bool, builtin: bool) -> String {
    let mut js = String::from(
        "(function(){\
if(window.__cosmoHook)return;\
try{Object.defineProperty(window,'__cosmoHook',{value:true});}catch(e){}\
var h=window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.ipc;\
var post=function(m){m='\\u0001cosmo '+m;try{if(h)h.postMessage(m);else if(window.chrome&&window.chrome.webview)window.chrome.webview.postMessage(m);else if(window.ipc)window.ipc.postMessage(m);}catch(e){}};\
addEventListener('focus',function(){post('focus');});\
addEventListener('pointerdown',function(){post('focus');},true);",
    );
    if browse {
        js.push_str(&format!("var MAC={mac},BUILTIN={builtin};"));
        js.push_str(
            "if(window===window.top){\
['pushState','replaceState'].forEach(function(k){var f=history[k];if(typeof f!=='function')return;history[k]=function(){var r=f.apply(this,arguments);post('nav');return r;};});\
addEventListener('popstate',function(){post('nav');});\
addEventListener('hashchange',function(){post('nav');});}\
var key=function(e){\
var k=e.key||'',c=e.code||'',p=MAC?e.metaKey:e.ctrlKey,o=MAC?e.ctrlKey:e.metaKey,s=e.shiftKey,a=e.altKey;\
if(o)return '';\
if(p&&!a&&!s&&(k==='l'||k==='L'))return 'address';\
if(BUILTIN)return '';\
if(k==='F12'&&!p&&!a&&!s)return 'devtools';\
if(p&&s&&!a&&c==='KeyI')return 'devtools';\
if(MAC&&p&&a&&!s&&c==='KeyI')return 'devtools';\
if(k==='F5'&&!p&&!a)return 'reload';\
if(p&&!a&&!s&&c==='KeyR')return 'reload';\
if(p&&!a&&(k==='='||k==='+'||c==='NumpadAdd'))return 'zoom-in';\
if(p&&!a&&!s&&(k==='-'||c==='NumpadSubtract'))return 'zoom-out';\
if(p&&!a&&!s&&(k==='0'||c==='Numpad0'))return 'zoom-reset';\
if(MAC&&p&&!a&&!s&&c==='BracketLeft')return 'back';\
if(MAC&&p&&!a&&!s&&c==='BracketRight')return 'forward';\
if(!MAC&&a&&!p&&!s&&k==='ArrowLeft')return 'back';\
if(!MAC&&a&&!p&&!s&&k==='ArrowRight')return 'forward';\
return '';};\
addEventListener('keydown',function(e){var a=key(e);if(a){e.preventDefault();e.stopImmediatePropagation();post(a);}},true);\
if(!BUILTIN){\
var link=function(t){while(t&&t.nodeType===1){if(t.href&&(t.tagName==='A'||t.tagName==='AREA'))return String(t.href);t=t.parentNode;}return '';};\
var open=function(e,u){if(!/^https?:/i.test(u))return;e.preventDefault();e.stopImmediatePropagation();post('open '+u);};\
addEventListener('click',function(e){if(e.button===0&&(MAC?e.metaKey:e.ctrlKey)){var u=link(e.target);if(u)open(e,u);}},true);\
addEventListener('auxclick',function(e){if(e.button===1){var u=link(e.target);if(u)open(e,u);}},true);}",
        );
    }
    if builtin {
        // WebView2 keeps the keys it has: the app's Ctrl shortcuts (Ctrl+K,
        // Ctrl+N, Ctrl+1…) pressed in a page reach the app through here, once
        // the page has left them alone. Not editing keys, nor those the web
        // view acts on itself (find, print, reload, zoom, the address bar).
        js.push_str(
            "var CODE={Comma:',',Period:'.',Slash:'/',BracketLeft:'[',BracketRight:']',Backquote:'`',Semicolon:';',Quote:\"'\",Backslash:'\\\\',Tab:'tab'};\
var KEEP='acfglpqrsuvxyz';\
addEventListener('keydown',function(e){\
if(!e.isTrusted||!e.ctrlKey||e.altKey||e.metaKey||e.isComposing||(e.getModifierState&&e.getModifierState('AltGraph')))return;\
var c=e.code||'',k='';\
if(/^Key[A-Z]$/.test(c))k=c.slice(3).toLowerCase();else if(/^Digit[1-9]$/.test(c))k=c.slice(5);else if(/^F([1-9]|1[0-2])$/.test(c))k=c.toLowerCase();else k=CODE[c]||'';\
if(!k||KEEP.indexOf(k)>=0)return;\
var m='key ctrl-'+(e.shiftKey?'shift-':'')+k;\
setTimeout(function(){if(!e.defaultPrevented)post(m);},0);});",
        );
    }
    js.push_str("})();");
    js
}

/// What a page's message to the app asks for ([`hook_script`]).
#[derive(Debug, Clone, PartialEq, Eq)]
enum Ask {
    /// The page took the keys.
    Focus,
    /// The site moved on by itself: read where it is now.
    Moved,
    Address,
    Reload,
    Back,
    Forward,
    DevTools,
    /// In (greater), out (less) or back to 100% (equal).
    Zoom(std::cmp::Ordering),
    /// Open a link in a new tab (middle click, ⌘/Ctrl+click).
    Open(String),
    /// An app shortcut pressed in the page (Windows: Ctrl and maybe Shift
    /// with this key; see [`hook_script`]).
    Key { shift: bool, key: String },
}

impl Ask {
    fn parse(m: &str) -> Option<Self> {
        use std::cmp::Ordering::*;
        Some(match m {
            "focus" => Ask::Focus,
            "nav" => Ask::Moved,
            "address" => Ask::Address,
            "reload" => Ask::Reload,
            "back" => Ask::Back,
            "forward" => Ask::Forward,
            "devtools" => Ask::DevTools,
            "zoom-in" => Ask::Zoom(Greater),
            "zoom-out" => Ask::Zoom(Less),
            "zoom-reset" => Ask::Zoom(Equal),
            _ if m.starts_with("key ") => {
                let stroke = m.strip_prefix("key ctrl-")?;
                let (shift, key) = match stroke.strip_prefix("shift-") {
                    Some(key) => (true, key),
                    None => (false, stroke),
                };
                let one = |k: &str| k.len() == 1 && (k.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()) || ",./[]`;'\\".contains(k));
                let f_key = key.strip_prefix('f').and_then(|n| n.parse::<u8>().ok()).is_some_and(|n| (1..=12).contains(&n));
                // Never quit from a page.
                if !(one(key) || f_key || key == "tab") || key == "q" {
                    return None;
                }
                Ask::Key { shift, key: key.to_string() }
            }
            _ => {
                let url = m.strip_prefix("open ")?;
                if !web_page(url) || url.len() > 8192 {
                    return None;
                }
                Ask::Open(url.to_string())
            }
        })
    }
}

/// The zoom one step in or out from `now` (as browsers step it), or back to 1.
fn zoom_step(now: f64, dir: std::cmp::Ordering) -> f64 {
    const STEPS: [f64; 13] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0];
    match dir {
        std::cmp::Ordering::Equal => 1.0,
        std::cmp::Ordering::Greater => STEPS.iter().copied().find(|s| *s > now + 1e-3).unwrap_or(3.0),
        std::cmp::Ordering::Less => STEPS.iter().rev().copied().find(|s| *s < now - 1e-3).unwrap_or(0.5),
    }
}

type OnEvent = std::sync::Arc<dyn Fn(WebEvent) + Send + Sync>;

/// Whether a page is loading and whether it has a page back and forward,
/// as last known (shared with a script's answer, which may come later).
#[derive(Default)]
struct History {
    loading: std::sync::atomic::AtomicBool,
    back: std::sync::atomic::AtomicBool,
    forward: std::sync::atomic::AtomicBool,
}

/// What a web view's handlers share with it. They run on the app's main
/// thread, from the system's web view, and reach the view through `me`
/// (set once it is made).
struct Hub {
    /// Browsing the web (the browser pane), not an app page.
    browse: bool,
    on: OnEvent,
    /// Where an app page's own messages go (`window.ipc.postMessage`).
    ipc: Option<Box<dyn Fn(String)>>,
    me: RefCell<Weak<WebPane>>,
    /// The page took the keys and the app has not moved its focus to the
    /// page yet ([`WebEvent::Focused`]).
    taking: Cell<bool>,
    history: std::sync::Arc<History>,
    /// When the page's process last ended by itself.
    crashes: RefCell<Vec<std::time::Instant>>,
    /// Where downloads go, by their address (macOS tells only the address
    /// when one is done).
    downloads: RefCell<std::collections::HashMap<String, std::path::PathBuf>>,
    /// When a link was last opened in a new tab from a page's message: a
    /// page sending such messages by itself opens one a second at most.
    opened: Cell<Option<std::time::Instant>>,
    /// An app page's own address, to go back to when it is sent elsewhere.
    home: Option<String>,
    /// Windows: whether the new window asked for now comes from a click
    /// (WebView2 tells, wry does not pass it on): one a page asks for by
    /// itself does not open.
    #[cfg_attr(not(windows), allow(dead_code))]
    clicked: Cell<Option<bool>>,
}

impl Hub {
    fn new(browse: bool, on: OnEvent, ipc: Option<Box<dyn Fn(String)>>, home: Option<String>) -> Rc<Self> {
        Rc::new(Self {
            browse,
            home,
            clicked: Cell::new(None),
            on,
            ipc,
            me: RefCell::new(Weak::new()),
            taking: Cell::new(false),
            history: Default::default(),
            crashes: Default::default(),
            downloads: Default::default(),
            opened: Cell::new(None),
        })
    }

    fn pane(&self) -> Option<Rc<WebPane>> {
        self.me.borrow().upgrade()
    }

    /// Whether the view loads `url` itself. A browsing view loads web
    /// pages; an app page its own pages, and on macOS web pages too (the
    /// system asks there for every frame's address too, and a screen may
    /// embed a site). Anything else stays out; an app's address in a
    /// browsing view is the user's to open ([`WebEvent::Launch`]).
    fn allows(&self, url: &str) -> bool {
        if inner_page(url) || if self.browse { web_page(url) } else { own_page(url) || (cfg!(target_os = "macos") && web_page(url)) } {
            return true;
        }
        if self.browse {
            if may_go_out(url) {
                (self.on)(WebEvent::Launch(url.to_string()));
            }
        } else if web_page(url) {
            open_outside(url);
        }
        false
    }

    /// A page asked for a new window (a click: the web view blocks those a
    /// page opens by itself): a browsing view's web page opens in a tab,
    /// anything else that may go out in the system's browser or app.
    fn new_window(&self, url: &str) {
        if self.clicked.take() == Some(false) {
            return;
        }
        if self.browse && web_page(url) {
            (self.on)(WebEvent::Popup(url.to_string()));
        } else if web_page(url) || may_go_out(url) {
            if self.browse {
                (self.on)(WebEvent::External(url.to_string()));
            } else {
                open_outside(url);
            }
        }
    }

    /// The page took the window's keys (a click into it or one of its
    /// frames): the app's focus follows ([`WebEvent::Focused`]).
    fn took_keys(&self) {
        self.taking.set(true);
        if self.browse {
            (self.on)(WebEvent::Focused);
        }
    }

    /// An app page went to `url`, not one of its own (a screen's link out of
    /// the canvas): the system opens it and the page comes back. Windows
    /// stops such a page before it loads ([`Self::allows`]).
    fn left_home(&self, url: &str) {
        if own_page(url) || inner_page(url) {
            return;
        }
        open_outside(url);
        if let (Some(home), Some(pane)) = (&self.home, self.pane()) {
            pane.load(home);
        }
    }

    /// A message from the page.
    fn message(&self, body: String) {
        let Some(ask) = body.strip_prefix(MARK) else {
            if let Some(ipc) = &self.ipc {
                ipc(body);
            }
            return;
        };
        let Some(ask) = Ask::parse(ask) else { return };
        if ask == Ask::Focus {
            self.took_keys();
            return;
        }
        let Some(pane) = self.pane() else { return };
        if let Ask::Key { shift, key } = ask {
            pane.app_key(shift, key);
            return;
        }
        if !self.browse {
            return;
        }
        match ask {
            Ask::Focus => {}
            Ask::Moved => {
                if let Some(url) = pane.url() {
                    (self.on)(WebEvent::Address(url));
                }
                self.tell_history(&pane);
            }
            Ask::Address => (self.on)(WebEvent::ToAddress),
            Ask::Reload => pane.reload(),
            Ask::Back => pane.go(-1),
            Ask::Forward => pane.go(1),
            Ask::DevTools => pane.toggle_dev_tools(),
            Ask::Zoom(dir) => pane.set_zoom(zoom_step(pane.zoom.get(), dir)),
            Ask::Key { .. } => {}
            Ask::Open(url) => {
                let now = std::time::Instant::now();
                if self.opened.get().is_none_or(|t| now.duration_since(t) >= std::time::Duration::from_secs(1)) {
                    self.opened.set(Some(now));
                    (self.on)(WebEvent::Popup(url));
                }
            }
        }
    }

    fn page_load(&self, started: bool, url: String) {
        self.history.loading.store(started, std::sync::atomic::Ordering::Relaxed);
        (self.on)(if started { WebEvent::Started(url) } else { WebEvent::Finished(url) });
        if let Some(pane) = self.pane() {
            self.tell_history(&pane);
            if !started {
                pane.ask_icon(self.on.clone());
            }
        }
    }

    /// Say whether the page loads and has a page back and forward.
    fn tell_history(&self, pane: &WebPane) {
        use std::sync::atomic::Ordering::Relaxed;
        let h = &self.history;
        let send = |on: &OnEvent, h: &History| on(WebEvent::Loading { loading: h.loading.load(Relaxed), back: h.back.load(Relaxed), forward: h.forward.load(Relaxed) });
        #[cfg(all(web_view, target_os = "macos"))]
        {
            let (back, forward) = pane.mac_history();
            h.back.store(back, Relaxed);
            h.forward.store(forward, Relaxed);
            send(&self.on, h);
        }
        // On Windows the page says (WebView2 has the navigation API), a moment later.
        #[cfg(not(all(web_view, target_os = "macos")))]
        {
            send(&self.on, h);
            let (on, h) = (self.on.clone(), self.history.clone());
            pane.script_answer("JSON.stringify([!!(window.navigation&&navigation.canGoBack),!!(window.navigation&&navigation.canGoForward)])", move |out| {
                let Ok(text) = serde_json::from_str::<String>(&out) else { return };
                let Ok([back, forward]) = serde_json::from_str::<[bool; 2]>(&text) else { return };
                h.back.store(back, Relaxed);
                h.forward.store(forward, Relaxed);
                send(&on, &h);
            });
        }
    }

    /// The page's process ended (a crash, out of memory, killed): it is
    /// loaded again, up to three times a minute; past that a web page says
    /// so, and an app page stays blank.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    fn crashed(&self) {
        let now = std::time::Instant::now();
        let again = {
            let mut times = self.crashes.borrow_mut();
            times.retain(|t| now.duration_since(*t) < std::time::Duration::from_secs(60));
            times.push(now);
            times.len() <= 3
        };
        cosmo_core::store::log_warn(&format!("web: a page's process ended{}", if again { ", loading it again" } else { "" }));
        if again {
            if let Some(pane) = self.pane() {
                pane.reload();
            }
        } else if self.browse {
            (self.on)(WebEvent::Crashed);
        }
    }

    /// A download is about to be saved at `path` (the system's choice: the
    /// Downloads folder, under a name not yet taken there).
    fn download_started(&self, url: String, path: &std::path::Path) -> bool {
        self.downloads.borrow_mut().insert(url, path.to_path_buf());
        true
    }

    fn download_done(&self, url: String, path: Option<std::path::PathBuf>, ok: bool) {
        let noted = self.downloads.borrow_mut().remove(&url);
        if ok && let Some(path) = path.filter(|p| !p.as_os_str().is_empty()).or(noted) {
            (self.on)(WebEvent::Downloaded(path.to_string_lossy().into_owned()));
        }
    }
}

/// A web page's agent on macOS. WKWebView's own has no `Version/… Safari/…`,
/// so sites (Google, among others) take it for an old or unknown browser
/// and send their bare fallback pages; Safari's agent (the same engine)
/// gets the real ones. WebView2 names itself as Edge already.
#[cfg(target_os = "macos")]
const SAFARI_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

/// Where web views keep their data (cookies, storage, the cache): the
/// app's config folder, a folder apart for builds run from `target/`.
/// WebView2 needs one it can write to (beside the program, its default,
/// it may not); WKWebView keeps its own.
#[cfg(web_view)]
fn data_dir() -> std::path::PathBuf {
    let from_target = std::env::current_exe().is_ok_and(|exe| exe.ancestors().skip(1).take(6).any(|d| d.join("CACHEDIR.TAG").is_file()));
    let dir = cosmo_core::config::AppConfig::dir().join(if from_target { "web-dev" } else { "web" });
    let _ = std::fs::create_dir_all(&dir);
    dir
}

#[cfg(web_view)]
thread_local! {
    /// The web views' shared context (their data folder).
    static CONTEXT: RefCell<Option<wry::WebContext>> = const { RefCell::new(None) };
}

impl WebPane {
    /// A web view in `parent` that loads `cosmo://localhost/<page>`;
    /// messages the page posts (`window.ipc.postMessage`) go to `ipc`.
    /// Starts hidden. Call outside GPUI updates (see [`Parent`]), then
    /// [`register`](Self::register) it.
    pub fn new(parent: Parent, page: &str, serve: Serve, ipc: impl Fn(String) + 'static, background: Hsla) -> anyhow::Result<Rc<Self>> {
        let on: OnEvent = std::sync::Arc::new(|ev| {
            if let WebEvent::External(url) = ev {
                open_outside(&url);
            }
        });
        let home = format!("{SCHEME}://localhost/{page}");
        let hub = Hub::new(false, on, Some(Box::new(ipc)), Some(home.clone()));
        Self::make(parent, &home, Some((serve, background)), hub)
    }

    /// A web view in `parent` that browses the web from `url` (the browser
    /// pane). What happens in it comes to `on` ([`WebEvent`]): pages
    /// starting and finishing (their address), titles, icons, links to open
    /// elsewhere. Only `http`, `https` and `about:` pages load in it; any
    /// other link (`mailto:`, an app's scheme) goes to `on` as
    /// [`WebEvent::Launch`] and the page stays. A page asking for a new
    /// window (`target="_blank"`) comes as [`WebEvent::Popup`]. Starts
    /// hidden; call outside GPUI updates (see [`Parent`]), then
    /// [`register`](Self::register) it. Pages stay white underneath, as in
    /// any browser.
    pub fn browse(parent: Parent, url: &str, on: impl Fn(WebEvent) + Send + Sync + 'static) -> anyhow::Result<Rc<Self>> {
        let hub = Hub::new(true, std::sync::Arc::new(on), None, None);
        Self::make(parent, url, None, hub)
    }

    #[cfg(not(web_view))]
    fn make(_: Parent, _: &str, _: Option<(Serve, Hsla)>, _: Rc<Hub>) -> anyhow::Result<Rc<Self>> {
        anyhow::bail!("no web view on this platform")
    }

    #[cfg(web_view)]
    fn make(parent: Parent, url: &str, app_page: Option<(Serve, Hsla)>, hub: Rc<Hub>) -> anyhow::Result<Rc<Self>> {
        use wry::dpi::{LogicalPosition, LogicalSize};
        let parent_view = native::handle_of(parent).ok_or_else(|| anyhow::anyhow!("no window to put a web view in"))?;
        let browse = hub.browse;
        let web = CONTEXT.with(|c| -> anyhow::Result<wry::WebView> {
            let mut c = c.borrow_mut();
            let context = c.get_or_insert_with(|| wry::WebContext::new(Some(data_dir())));
            let mut b = wry::WebViewBuilder::new_with_web_context(context)
                .with_url(url)
                .with_visible(false)
                .with_focused(false)
                .with_devtools(true)
                .with_bounds(wry::Rect { position: LogicalPosition::new(0., 0.).into(), size: LogicalSize::new(1., 1.).into() })
                .with_initialization_script_for_main_only(hook_script(browse, cfg!(target_os = "macos"), cfg!(windows)), false);
            let h = hub.clone();
            b = b.with_ipc_handler(move |req| h.message(req.into_body()));
            let h = hub.clone();
            b = b.with_navigation_handler(move |to| h.allows(&to));
            let h = hub.clone();
            b = b.with_new_window_req_handler(move |to, _| {
                h.new_window(&to);
                wry::NewWindowResponse::Deny
            });
            match app_page {
                Some((serve, background)) => {
                    use std::borrow::Cow;
                    use wry::http::{Response, StatusCode, header::CACHE_CONTROL, header::CONTENT_TYPE};
                    b = b.with_custom_protocol(SCHEME.into(), move |_, request| {
                        let (status, body, kind) = match serve(request.uri().path()) {
                            Some((body, kind)) => (StatusCode::OK, body, kind),
                            None => (StatusCode::NOT_FOUND, Vec::new(), "text/plain"),
                        };
                        Response::builder()
                            .status(status)
                            .header(CONTENT_TYPE, kind)
                            .header(CACHE_CONTROL, "no-store")
                            .body(Cow::Owned(body))
                            .unwrap_or_else(|_| Response::new(Cow::Borrowed(&[][..])))
                    });
                    let rgba = background.to_rgb();
                    let byte = |v: f32| (v.clamp(0., 1.) * 255.).round() as u8;
                    b = b.with_background_color((byte(rgba.r), byte(rgba.g), byte(rgba.b), 255));
                    // macOS asks about every frame's address alike, so a web page
                    // may load in a screen; the page itself going there is seen
                    // only as it starts loading (the main frame's alone).
                    let h = hub.clone();
                    b = b.with_on_page_load_handler(move |ev, url| {
                        if matches!(ev, wry::PageLoadEvent::Started) {
                            h.left_home(&url);
                        }
                    });
                }
                None => {
                    let h = hub.clone();
                    b = b.with_on_page_load_handler(move |ev, url| h.page_load(matches!(ev, wry::PageLoadEvent::Started), url));
                    let h = hub.clone();
                    b = b.with_document_title_changed_handler(move |t| (h.on)(WebEvent::Title(t)));
                    let h = hub.clone();
                    b = b.with_download_started_handler(move |url, path| h.download_started(url, path));
                    let h = hub.clone();
                    b = b.with_download_completed_handler(move |url, path, ok| h.download_done(url, path, ok));
                    b = b.with_back_forward_navigation_gestures(true);
                    #[cfg(target_os = "macos")]
                    {
                        b = b.with_user_agent(SAFARI_AGENT);
                    }
                }
            }
            #[cfg(target_os = "macos")]
            {
                use wry::WebViewBuilderExtDarwin;
                let h = hub.clone();
                b = b.with_on_web_content_process_terminate_handler(move || h.crashed());
            }
            Ok(b.build_as_child(&parent)?)
        })?;
        let view = native::view_of(&web);
        #[cfg(windows)]
        {
            let h = hub.clone();
            windows_events::on_crash(&web, move || h.crashed());
            let h = hub.clone();
            windows_events::on_new_window(&web, move |clicked| h.clicked.set(Some(clicked)));
        }
        native::retain(parent_view);
        let pane = Rc::new(Self {
            web,
            view,
            parent: parent_view,
            hub,
            shown: Default::default(),
            window: Default::default(),
            placed: Default::default(),
            area: Default::default(),
            bounds: Default::default(),
            focus: Default::default(),
            anchor: Default::default(),
            scale: Cell::new(0.),
            zoom: Cell::new(1.),
            held: Cell::new(false),
        });
        *pane.hub.me.borrow_mut() = Rc::downgrade(&pane);
        Ok(pane)
    }

    /// The app's focus that stands for the page (the browser pane's): while
    /// it is elsewhere, the page does not keep the window's keys.
    pub fn set_focus_handle(&self, focus: FocusHandle) {
        *self.focus.borrow_mut() = Some(focus);
    }

    /// The app's focus went to the page ([`WebEvent::Focused`]).
    pub fn took_focus(&self) {
        self.hub.taking.set(false);
    }

    /// The app's focus is somewhere else than the page, and not because the
    /// page has just taken the keys.
    fn left_by_app(&self, window: &Window, cx: &App) -> bool {
        if let Some(focus) = self.focus.borrow().clone() {
            return !focus.is_focused(window) && !self.hub.taking.get();
        }
        let now = window.focused(cx);
        if self.hub.taking.replace(false) {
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
        if self.focus.borrow().is_some() || !self.hub.taking.get() {
            return;
        }
        let Some(id) = self.window.get() else { return };
        let Some(handle) = cx.windows().into_iter().find(|w| w.window_id() == id) else { return };
        if let Ok(now) = handle.update(cx, |_, window, cx| window.focused(cx)) {
            self.hub.taking.set(false);
            *self.anchor.borrow_mut() = Some(now);
        }
    }

    /// Whether the page has the window's keys now. When it has just taken
    /// them, the app hears of it as from the page's script: a frame of
    /// the page may not say so (WebView2 hears only the page itself).
    fn check_keys(&self) -> bool {
        let holds = native::holds_keys(self.view);
        if holds && !self.held.get() {
            self.hub.took_keys();
        }
        self.held.set(holds);
        holds
    }

    /// Ctrl (and `shift`) with `key`, pressed in the page, goes to the app
    /// as if pressed there: only while the page has the window's keys and
    /// the user has just typed (a page cannot send itself shortcuts).
    fn app_key(&self, shift: bool, key: String) {
        if !cfg!(windows) || !self.shown.get() || !native::holds_keys(self.view) || !native::typed_just_now() {
            return;
        }
        let Some(window) = self.window.get() else { return };
        let stroke = Keystroke { modifiers: Modifiers { control: true, shift, ..Default::default() }, key, key_char: None };
        KEYS.with(|k| {
            if let Some(tx) = k.borrow().as_ref() {
                let _ = tx.unbounded_send((window, stroke));
            }
        });
    }

    /// The window's keys go back to the app.
    pub fn release_keys(&self) {
        #[cfg(web_view)]
        let _ = self.web.focus_parent();
        native::focus_parent(self.parent);
    }

    /// Let the root hide it when it may not show ([`begin_frame`]), and keep
    /// the window's keys from getting lost between frames.
    pub fn register(self: &Rc<Self>, cx: &mut App) {
        ensure_loop(cx);
        cx.default_global::<Registry>().panes.push(Rc::downgrade(self));
    }

    /// The page laid the web view out at `area` (window coordinates) this
    /// frame: it moves there and shows at the frame's end ([`end_frame`]),
    /// clear of what floats over it, if web views may show then.
    ///
    /// Call it in the prepaint of the area's element.
    pub fn place(&self, area: Bounds<Pixels>, _window: &mut Window, _cx: &App) {
        if let Some(id) = DRAWING.with(Cell::get) {
            self.window.set(Some(id));
        }
        self.placed.set(true);
        self.area.set(Some(area));
    }

    /// Draw the page in its area (the paint of the element whose prepaint
    /// placed it). A native view draws itself: nothing to do.
    pub fn paint(&self, _window: &mut Window, _cx: &mut App) {}

    /// Move it to its area, clear of the floating things.
    fn apply(&self, floats: &[Bounds<Pixels>]) {
        let Some(area) = self.area.get() else { return };
        let bounds = clear_of(area, floats);
        let scale = SCALE.with(Cell::get);
        if self.bounds.get() != Some(bounds) || self.scale.get() != scale {
            self.bounds.set(Some(bounds));
            self.scale.set(scale);
            #[cfg(web_view)]
            {
                use wry::dpi::{LogicalPosition, LogicalSize};
                let rect = wry::Rect {
                    position: LogicalPosition::new(f64::from(f32::from(bounds.origin.x)), f64::from(f32::from(bounds.origin.y))).into(),
                    size: LogicalSize::new(f64::from(f32::from(bounds.size.width)), f64::from(f32::from(bounds.size.height))).into(),
                };
                let _ = self.web.set_bounds(rect);
            }
        }
    }

    /// Show or hide it (hidden: the page is not on screen, or covered).
    pub fn show(&self, on: bool) {
        if self.shown.get() == on {
            return;
        }
        self.shown.set(on);
        #[cfg(web_view)]
        let _ = self.web.set_visible(on);
        if !on {
            // Keys go back to the app once it is gone.
            self.release_keys();
        }
    }

    /// Call into the page: only scripts the app writes itself, with any data
    /// in them serialised as JSON (`serde_json`), never text from elsewhere
    /// spliced in as code.
    pub fn run_script(&self, js: &str) {
        #[cfg(web_view)]
        let _ = self.web.evaluate_script(js);
        #[cfg(not(web_view))]
        let _ = js;
    }

    /// Run `js` in the page and give `on` its result as JSON (later, on the
    /// app's main thread).
    #[cfg_attr(all(web_view, target_os = "macos"), allow(dead_code))]
    fn script_answer(&self, js: &str, on: impl Fn(String) + Send + 'static) {
        #[cfg(web_view)]
        let _ = self.web.evaluate_script_with_callback(js, on);
        #[cfg(not(web_view))]
        let _ = (js, on);
    }

    /// Ask the page for its icon's address (its `<link rel="icon">`, else
    /// `/favicon.ico` of its origin); it comes to `on` as [`WebEvent::Icon`].
    fn ask_icon(&self, on: OnEvent) {
        const JS: &str = "(function(){var l=document.querySelector('link[rel~=\"icon\"],link[rel=\"apple-touch-icon\"]');return (l&&l.href)?l.href:(location.origin&&location.origin!=='null'?location.origin+'/favicon.ico':'');})()";
        self.script_answer(JS, move |out| {
            // The result comes as JSON (a quoted string).
            let href = serde_json::from_str::<String>(&out).unwrap_or(out);
            if web_page(&href) {
                on(WebEvent::Icon(href));
            }
        });
    }

    /// Where the page is now, as the web view knows it.
    fn url(&self) -> Option<String> {
        #[cfg(web_view)]
        return self.web.url().ok().filter(|u| !u.is_empty());
        #[cfg(not(web_view))]
        None
    }

    /// Whether the page has a page back and forward in its history.
    #[cfg(all(web_view, target_os = "macos"))]
    fn mac_history(&self) -> (bool, bool) {
        use objc2::runtime::{AnyObject, Bool};
        let wk = native::mac::obj(self.view);
        if wk.is_null() {
            return (false, false);
        }
        // SAFETY: the web view's own WKWebView, alive while the pane is.
        unsafe {
            let wk: &AnyObject = &*wk;
            let back: Bool = objc2::msg_send![wk, canGoBack];
            let forward: Bool = objc2::msg_send![wk, canGoForward];
            (back.as_bool(), forward.as_bool())
        }
    }

    /// Load `url` (the browser pane's address bar).
    pub fn load(&self, url: &str) {
        #[cfg(web_view)]
        let _ = self.web.load_url(url);
        #[cfg(not(web_view))]
        let _ = url;
    }

    /// Load the page again.
    pub fn reload(&self) {
        #[cfg(web_view)]
        let _ = self.web.reload();
    }

    /// One step back (`-1`) or forward (`1`) in the page's history.
    pub fn go(&self, step: i32) {
        self.run_script(&format!("history.go({step})"));
    }

    /// Stop loading the page.
    pub fn stop(&self) {
        self.run_script("window.stop()");
    }

    /// Open DevTools for the page, or close them.
    fn toggle_dev_tools(&self) {
        #[cfg(web_view)]
        if self.web.is_devtools_open() {
            self.web.close_devtools();
        } else {
            self.web.open_devtools();
        }
    }

    /// Zoom the page (1: as it comes).
    fn set_zoom(&self, zoom: f64) {
        self.zoom.set(zoom);
        #[cfg(web_view)]
        let _ = self.web.zoom(zoom);
    }
}

impl Drop for WebPane {
    fn drop(&mut self) {
        // Keys it had go back to the app (a hidden or closed view keeps them).
        if native::holds_keys(self.view) {
            native::focus_parent(self.parent);
        }
        native::release(self.parent);
    }
}

/// Windows: what WebView2 tells and wry does not pass on.
#[cfg(all(web_view, windows))]
mod windows_events {
    use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED};

    /// Call `on` when the page's own process ends.
    pub fn on_crash(web: &wry::WebView, on: impl Fn() + 'static) {
        use wry::WebViewExtWindows;
        let view = web.webview();
        let handler = webview2_com::ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                // SAFETY: the event's own arguments, valid in this call.
                unsafe { args.ProcessFailedKind(&mut kind)? };
            }
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                on();
            }
            Ok(())
        }));
        let mut token = Default::default();
        // SAFETY: the web view's own COM object; the handler lives with it.
        let _ = unsafe { view.add_ProcessFailed(&handler, &mut token) };
    }

    /// Tell `on` whether a new window the page asks for comes from a click.
    /// It runs before wry passes the ask on (wry answers it a moment later,
    /// from the message loop).
    pub fn on_new_window(web: &wry::WebView, on: impl Fn(bool) + 'static) {
        use wry::WebViewExtWindows;
        let view = web.webview();
        let handler = webview2_com::NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                let mut clicked = Default::default();
                // SAFETY: the event's own arguments, valid in this call.
                unsafe { args.IsUserInitiated(&mut clicked)? };
                on(clicked.as_bool());
            }
            Ok(())
        }));
        let mut token = Default::default();
        // SAFETY: the web view's own COM object; the handler lives with it.
        let _ = unsafe { view.add_NewWindowRequested(&handler, &mut token) };
    }
}

/// Open `url` with the system (a link out of an app page).
fn open_outside(url: &str) {
    if url.is_empty() || own_page(url) {
        return;
    }
    OUTSIDE.with(|o| {
        if let Some(tx) = o.borrow().as_ref() {
            let _ = tx.unbounded_send(url.to_string());
        }
    });
}

thread_local! {
    /// Links out of the app's pages, for the app to open ([`ensure_loop`]).
    static OUTSIDE: RefCell<Option<futures::channel::mpsc::UnboundedSender<String>>> = const { RefCell::new(None) };
    /// App shortcuts pressed in a page, for the app's window ([`WebPane::app_key`]).
    static KEYS: RefCell<Option<futures::channel::mpsc::UnboundedSender<(WindowId, Keystroke)>>> = const { RefCell::new(None) };
    static LOOPING: Cell<bool> = const { Cell::new(false) };
}

/// Started with the first web view: the app opens the links out of its
/// pages and takes the shortcuts pressed in them, and a timer keeps the
/// windows' keys from getting lost between frames ([`guard_keys`]), often
/// while a web view shows and seldom when none does.
fn ensure_loop(cx: &mut App) {
    use futures::StreamExt as _;
    if LOOPING.with(|l| l.replace(true)) {
        return;
    }
    let (tx, mut rx) = futures::channel::mpsc::unbounded::<String>();
    OUTSIDE.with(|o| *o.borrow_mut() = Some(tx));
    cx.spawn(async move |cx| {
        while let Some(url) = rx.next().await {
            cx.update(|cx| cx.open_url(&url));
        }
    })
    .detach();
    let (tx, mut keys) = futures::channel::mpsc::unbounded::<(WindowId, Keystroke)>();
    KEYS.with(|k| *k.borrow_mut() = Some(tx));
    cx.spawn(async move |cx| {
        while let Some((id, stroke)) = keys.next().await {
            cx.update(|cx| {
                if let Some(handle) = cx.windows().into_iter().find(|w| w.window_id() == id) {
                    let _ = handle.update(cx, |_, window, cx| window.dispatch_keystroke(stroke, cx));
                }
            });
        }
    })
    .detach();
    let timers = cx.background_executor().clone();
    cx.spawn(async move |cx| {
        loop {
            let any_shown = cx.update(|cx| {
                guard_keys(cx);
                cx.try_global::<Registry>().is_some_and(|r| r.panes.iter().filter_map(Weak::upgrade).any(|p| p.shown.get()))
            });
            let wait = if any_shown { std::time::Duration::from_millis(200) } else { std::time::Duration::from_secs(2) };
            timers.timer(wait).await;
        }
    })
    .detach();
}

thread_local! {
    /// The scale of the window being drawn (pixels per point).
    static SCALE: Cell<f32> = const { Cell::new(1.) };
}

/// Placing, showing and focusing the web view's native view.
mod native {
    #[derive(Clone, Copy, PartialEq, Eq, Default)]
    pub struct Handle(usize);

    impl Handle {
        pub fn is_null(self) -> bool {
            self.0 == 0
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
            _ => return None,
        };
        (h != 0).then_some(Handle(h))
    }

    /// The web view's own native view: its WKWebView, its HWND.
    #[cfg(all(web_view, target_os = "macos"))]
    pub fn view_of(web: &wry::WebView) -> Handle {
        use wry::WebViewExtMacOS;
        let wk = web.webview();
        Handle(&*wk as *const _ as usize)
    }

    #[cfg(all(web_view, windows))]
    pub fn view_of(web: &wry::WebView) -> Handle {
        use wry::WebViewExtWindows;
        Handle(web.hwnd().0 as usize)
    }

    #[cfg(target_os = "macos")]
    pub mod mac {
        use objc2::msg_send;
        use objc2::runtime::{AnyObject, Bool};

        pub fn obj(h: super::Handle) -> *mut AnyObject {
            h.0 as *mut AnyObject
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

    #[cfg(target_os = "macos")]
    pub fn focus_parent(parent: Handle) {
        if !parent.is_null() {
            mac::focus(mac::obj(parent));
        }
    }

    /// The web view (or a view inside it) has the window's keys.
    #[cfg(target_os = "macos")]
    pub fn holds_keys(view: Handle) -> bool {
        let v = mac::obj(view);
        !view.is_null() && mac::within(mac::first_responder(v), v)
    }

    /// When the window's keys go nowhere (the view that had them was hidden
    /// or taken out), the app's view takes them.
    #[cfg(target_os = "macos")]
    pub fn keys_to_app(parent: Handle) {
        if parent.is_null() {
            return;
        }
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
    pub fn focus_parent(parent: Handle) {
        // SAFETY: the app's own window.
        unsafe {
            windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus(parent.0 as _);
        }
    }

    /// The web view's window (or one inside it) has the keys.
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

    /// The user pressed a key or moved the pointer in the last second.
    #[cfg(windows)]
    pub fn typed_just_now() -> bool {
        use windows_sys::Win32::System::SystemInformation::GetTickCount;
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
        let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
        // SAFETY: a plain query into a struct of the size it is told.
        unsafe { GetLastInputInfo(&mut info) != 0 && GetTickCount().wrapping_sub(info.dwTime) < 1000 }
    }

    #[cfg(not(windows))]
    pub fn typed_just_now() -> bool {
        false
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn focus_parent(_parent: Handle) {}

    #[cfg(not(any(windows, target_os = "macos")))]
    pub fn holds_keys(_view: Handle) -> bool {
        false
    }

    #[cfg(not(any(windows, target_os = "macos")))]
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
    #[cfg_attr(not(web_view), allow(dead_code))]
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
    use super::{Ask, clear_of, hook_script, may_go_out, own_page, web_page, zoom_step};

    #[test]
    fn an_app_page_knows_its_own_pages() {
        assert!(own_page("cosmo://localhost/canvas.html"));
        assert!(own_page("COSMO://localhost/screens/a.html?x#y"));
        assert!(own_page("cosmo://localhost"));
        assert!(!own_page("cosmo://localhost.example.com/"));
        assert!(!own_page("https://example.com/cosmo://localhost/"));
        // WebView2 serves the scheme from a host of its own.
        assert_eq!(own_page("http://cosmo.localhost/canvas.html"), cfg!(windows));
        assert!(!own_page("http://cosmo.localhost.example.com/"));
    }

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
    fn only_apps_addresses_go_to_the_system() {
        assert!(may_go_out("mailto:someone@example.com"));
        assert!(may_go_out("zoommtg://zoom.us/join?confno=1"));
        assert!(!may_go_out("https://example.com"));
        assert!(!may_go_out("file:///etc/passwd"));
        assert!(!may_go_out("javascript:alert(1)"));
        assert!(!may_go_out("data:text/html,hi"));
        assert!(!may_go_out("cosmo://localhost/canvas.html"));
        assert!(!may_go_out("no scheme"));
    }

    #[test]
    fn pages_ask_for_harmless_things_only() {
        use std::cmp::Ordering::*;
        assert_eq!(Ask::parse("address"), Some(Ask::Address));
        assert_eq!(Ask::parse("zoom-in"), Some(Ask::Zoom(Greater)));
        assert_eq!(Ask::parse("open https://example.com/a"), Some(Ask::Open("https://example.com/a".into())));
        assert_eq!(Ask::parse("open file:///etc/passwd"), None, "only web pages open in a tab");
        assert_eq!(Ask::parse("open javascript:alert(1)"), None);
        assert_eq!(Ask::parse("something else"), None);
        assert_eq!(Ask::parse("key ctrl-k"), Some(Ask::Key { shift: false, key: "k".into() }));
        assert_eq!(Ask::parse("key ctrl-shift-t"), Some(Ask::Key { shift: true, key: "t".into() }));
        assert_eq!(Ask::parse("key ctrl-1"), Some(Ask::Key { shift: false, key: "1".into() }));
        assert_eq!(Ask::parse("key ctrl-f5"), Some(Ask::Key { shift: false, key: "f5".into() }));
        assert_eq!(Ask::parse("key ctrl-q"), None, "a page never quits the app");
        assert_eq!(Ask::parse("key cmd-k"), None);
        assert_eq!(Ask::parse("key ctrl-enter"), None);
    }

    #[test]
    fn zoom_steps_as_browsers_do() {
        use std::cmp::Ordering::*;
        assert_eq!(zoom_step(1.0, Greater), 1.1);
        assert_eq!(zoom_step(1.0, Less), 0.9);
        assert_eq!(zoom_step(3.0, Greater), 3.0);
        assert_eq!(zoom_step(0.5, Less), 0.5);
        assert_eq!(zoom_step(1.75, Equal), 1.0);
    }

    #[test]
    fn the_page_script_knows_the_browser_keys() {
        let mac = hook_script(true, true, false);
        for ask in ["address", "devtools", "reload", "zoom-in", "zoom-out", "zoom-reset", "back", "forward", "'nav'", "'focus'", "'open '"] {
            assert!(mac.contains(ask), "{ask}");
        }
        // An app page's script only says when the page takes the keys.
        let app = hook_script(false, true, false);
        assert!(app.contains("'focus'") && !app.contains("keydown") && !app.contains("pushState"));
        assert!(app.starts_with("(function(){") && app.ends_with("})();"));
        // WebView2 passes the app's Ctrl shortcuts on, in app pages too.
        assert!(hook_script(false, false, true).contains("'key ctrl-'"));
        assert!(!mac.contains("'key ctrl-'"));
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
