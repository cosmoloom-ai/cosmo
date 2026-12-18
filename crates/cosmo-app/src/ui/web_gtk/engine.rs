//! WebKitGTK on a thread of its own: GTK runs its main loop there, each
//! page is a `WebKitWebView` in an off-screen GTK window, and what the page
//! paints is copied out for the app to draw ([`Frame`]). The app reaches a
//! page with commands ([`run`]) and hears from it through [`Event`]s.
//!
//! Nothing of GTK is shown on the display: the app draws the page itself,
//! so it works the same in an X11 and a Wayland session.

use super::ffi::{self, Api, Ptr};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_uint, c_void};
use std::sync::{Arc, Mutex, OnceLock};

/// What the page last painted: BGRA (cairo's ARGB32 in memory), `w`×`h`.
#[derive(Default)]
pub struct Frame {
    pub data: Vec<u8>,
    pub w: usize,
    pub h: usize,
    /// Painted since the app last took it.
    pub fresh: bool,
}

/// What the page tells the app.
pub enum Event {
    /// A new frame is in the page's [`Shared`].
    Painted(u64),
    /// A message the page posted (`window.ipc.postMessage`); `own`: the page
    /// shown is one of the app's own.
    Message(u64, String, bool),
    /// Open this with the system (a link out of the page).
    Outside(String),
    /// The page's process ended.
    Crashed(u64),
    /// What is under the pointer: a link, a text field, or something else.
    Pointer(u64, Hover),
    /// A `<select>` opened its list at `at` (page pixels): its items.
    Options(u64, ffi::Rect, Vec<OptionItem>),
    /// The open list closed by itself.
    OptionsClosed(u64),
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Hover {
    Link,
    Text,
    Other,
}

#[derive(Clone, Debug)]
pub struct OptionItem {
    pub label: String,
    pub group: bool,
    pub enabled: bool,
    pub selected: bool,
}

/// What a page and the app share across threads.
#[derive(Default)]
pub struct Shared {
    pub frame: Mutex<Frame>,
}

/// The engine: GTK started on its thread, and where its events go.
pub struct Engine {
    pub api: Api,
    events: Mutex<Option<futures::channel::mpsc::UnboundedSender<Event>>>,
}

static ENGINE: OnceLock<Result<&'static Engine, String>> = OnceLock::new();

/// Start the engine once: load the libraries, start GTK on its thread.
/// `Err` says why there is none (WebKitGTK not installed, no display).
pub fn start(events: futures::channel::mpsc::UnboundedSender<Event>) -> Result<&'static Engine, String> {
    let engine = ENGINE.get_or_init(|| {
        let api = Api::load()?;
        let engine: &'static Engine = Box::leak(Box::new(Engine { api, events: Mutex::new(None) }));
        let (ok_tx, ok_rx) = std::sync::mpsc::channel::<Result<(), String>>();
        std::thread::Builder::new()
            .name("web-gtk".into())
            .spawn(move || {
                let api = &engine.api;
                // SAFETY: GTK starts on this thread and is used only here.
                let ok = unsafe { (api.gtk_init_check)(std::ptr::null_mut(), std::ptr::null_mut()) } != 0;
                let _ = ok_tx.send(if ok { Ok(()) } else { Err("GTK could not open the display".into()) });
                if ok {
                    // SAFETY: as above.
                    unsafe { (api.gtk_main)() };
                }
            })
            .map_err(|e| e.to_string())?;
        ok_rx.recv_timeout(std::time::Duration::from_secs(10)).map_err(|_| "GTK did not start".to_string())??;
        Ok(engine)
    });
    let engine = engine.clone()?;
    *engine.events.lock().unwrap_or_else(|e| e.into_inner()) = Some(events);
    Ok(engine)
}

impl Engine {
    fn send(&self, e: Event) {
        if let Some(tx) = &*self.events.lock().unwrap_or_else(|e| e.into_inner()) {
            let _ = tx.unbounded_send(e);
        }
    }
}

/// Run `f` here, where a panic would unwind into GTK (C code, which ends
/// the process): it is caught and logged instead.
fn guard<R>(what: &str, f: impl FnOnce() -> R) -> Option<R> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(r) => Some(r),
        Err(e) => {
            let msg = e.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| e.downcast_ref::<String>().cloned()).unwrap_or_default();
            cosmo_core::store::log_warn(&format!("WebKitGTK: {what} panicked: {msg}"));
            None
        }
    }
}

/// Run `f` on GTK's thread (from any thread).
pub fn run(engine: &'static Engine, f: impl FnOnce(&'static Engine) + Send + 'static) {
    unsafe extern "C" fn call(data: Ptr) -> c_int {
        // SAFETY: the box made below, called once by GLib.
        let f = unsafe { Box::from_raw(data as *mut Box<dyn FnOnce()>) };
        guard("web task", f);
        0
    }
    let f: Box<dyn FnOnce()> = Box::new(move || f(engine));
    let data = Box::into_raw(Box::new(f)) as Ptr;
    // SAFETY: g_idle_add_full may be called from any thread.
    unsafe { (engine.api.g_idle_add_full)(ffi::PRIORITY_DEFAULT, call, data, None) };
}

/// A page on GTK's side (only touched on its thread).
struct Page {
    id: u64,
    win: Ptr,
    view: Ptr,
    /// Size in GTK's pixels, and the zoom that makes the page's CSS pixels
    /// the app's points.
    size: (i32, i32),
    zoom: f64,
    /// Frames are copied out only while the page shows.
    active: bool,
    capture_due: bool,
    home: String,
    shared: Arc<Shared>,
    serve: Arc<super::super::webview::Serve>,
    /// An open `<select>` list.
    options: Ptr,
    /// What the top frame's `window.ipc` puts before each message: frames
    /// inside the page (web pages in a screen) do not know it, so what they
    /// post is never taken as the app's own page's.
    nonce: String,
}

thread_local! {
    /// The pages, by id (GTK's thread).
    static PAGES: RefCell<HashMap<u64, Box<Page>>> = RefCell::new(HashMap::new());
    /// The web context all pages share (one data folder, one scheme handler).
    static CONTEXT: std::cell::Cell<Ptr> = const { std::cell::Cell::new(std::ptr::null_mut()) };
}

/// `f` with page `id`. GTK is never called inside `f` (a signal it sends
/// at once would come back here); should that happen, the page is busy and
/// `None` comes back rather than a panic, which would end the app.
fn with_page<R>(id: u64, f: impl FnOnce(&mut Page) -> R) -> Option<R> {
    PAGES.with(|p| p.try_borrow_mut().ok()?.get_mut(&id).map(|p| f(p)))
}

/// The page a web view belongs to.
fn page_of_view(view: Ptr) -> Option<u64> {
    PAGES.with(|p| p.try_borrow().ok()?.values().find(|p| p.view == view).map(|p| p.id))
}

/// A secret no page can guess.
fn nonce() -> String {
    use std::hash::{BuildHasher, RandomState};
    let (a, b) = (RandomState::new().hash_one(1u8), RandomState::new().hash_one(2u8));
    format!("\u{1}{a:016x}{b:016x}\u{1}")
}

macro_rules! connect {
    ($api:expr, $obj:expr, $sig:literal, $f:expr, $data:expr) => {
        ($api.g_signal_connect_data)($obj, concat!($sig, "\0").as_ptr() as *const c_char, $f as *const c_void, $data, std::ptr::null(), 0)
    };
}

/// Make the page `id` (GTK's thread): an off-screen window holding a web
/// view that loads `home`, whose `cosmo:` files `serve` gives.
#[allow(clippy::too_many_arguments)]
pub fn make(e: &'static Engine, id: u64, home: String, data_dir: std::path::PathBuf, serve: super::super::webview::Serve, script: String, bg: (f64, f64, f64), shared: Arc<Shared>) {
    let api = &e.api;
    // SAFETY: GTK's thread; every object is made, used and freed here.
    unsafe {
        let ctx = context(e, &data_dir);
        let ucm = (api.webkit_user_content_manager_new)();
        (api.webkit_user_content_manager_register_script_message_handler)(ucm, c"ipc".as_ptr());
        // `window.ipc.postMessage`, as wry gives it on the other systems: in
        // the top frame only, each message marked with the page's nonce.
        let nonce = nonce();
        let ipc = format!(
            "(function(){{var h=window.webkit.messageHandlers.ipc,n={};Object.defineProperty(window,'ipc',{{value:Object.freeze({{postMessage:function(s){{h.postMessage(n+String(s));}}}})}});}})();",
            serde_json::to_string(&nonce).unwrap_or_default()
        );
        let ipc = ffi::cstr(&ipc);
        let s = (api.webkit_user_script_new)(ipc.as_ptr(), ffi::INJECT_TOP_FRAME, ffi::AT_DOCUMENT_START, std::ptr::null(), std::ptr::null());
        (api.webkit_user_content_manager_add_script)(ucm, s);
        (api.webkit_user_script_unref)(s);
        if !script.is_empty() {
            let hook = ffi::cstr(&script);
            let s = (api.webkit_user_script_new)(hook.as_ptr(), ffi::INJECT_ALL_FRAMES, ffi::AT_DOCUMENT_START, std::ptr::null(), std::ptr::null());
            (api.webkit_user_content_manager_add_script)(ucm, s);
            (api.webkit_user_script_unref)(s);
        }
        let view = (api.g_object_new)((api.webkit_web_view_get_type)(), c"web-context".as_ptr(), ctx, c"user-content-manager".as_ptr(), ucm, std::ptr::null::<c_char>());
        (api.g_object_unref)(ucm);
        let rgba = ffi::Rgba { r: bg.0, g: bg.1, b: bg.2, a: 1. };
        (api.webkit_web_view_set_background_color)(view, &rgba);
        let win = (api.gtk_offscreen_window_new)();
        (api.gtk_container_add)(win, view);
        (api.gtk_widget_set_size_request)(view, 64, 64);
        (api.gtk_widget_show_all)(win);
        let page = Box::new(Page { id, win, view, size: (64, 64), zoom: 1., active: false, capture_due: false, home: home.clone(), shared, serve: Arc::new(serve), options: std::ptr::null_mut(), nonce });
        let data = id as usize as Ptr;
        connect!(api, win, "damage-event", on_damage as unsafe extern "C" fn(Ptr, Ptr, Ptr) -> c_int, data);
        connect!(api, view, "decide-policy", on_policy as unsafe extern "C" fn(Ptr, Ptr, c_int, Ptr) -> c_int, data);
        connect!(api, view, "load-changed", on_load as unsafe extern "C" fn(Ptr, c_int, Ptr), data);
        connect!(api, view, "web-process-terminated", on_crash as unsafe extern "C" fn(Ptr, c_int, Ptr), data);
        connect!(api, view, "mouse-target-changed", on_hover as unsafe extern "C" fn(Ptr, Ptr, c_uint, Ptr), data);
        connect!(api, view, "context-menu", yes4 as unsafe extern "C" fn(Ptr, Ptr, Ptr, Ptr, Ptr) -> c_int, data);
        connect!(api, view, "script-dialog", yes2 as unsafe extern "C" fn(Ptr, Ptr, Ptr) -> c_int, data);
        connect!(api, view, "print", yes2 as unsafe extern "C" fn(Ptr, Ptr, Ptr) -> c_int, data);
        connect!(api, view, "permission-request", on_permission as unsafe extern "C" fn(Ptr, Ptr, Ptr) -> c_int, data);
        connect!(api, view, "run-file-chooser", on_file_chooser as unsafe extern "C" fn(Ptr, Ptr, Ptr) -> c_int, data);
        connect!(api, view, "show-option-menu", on_options as unsafe extern "C" fn(Ptr, Ptr, Ptr, *const ffi::Rect, Ptr) -> c_int, data);
        connect!(api, ucm, "script-message-received::ipc", on_message as unsafe extern "C" fn(Ptr, Ptr, Ptr), data);
        let kept = PAGES.with(|p| p.try_borrow_mut().map(|mut p| p.insert(id, page)).is_ok());
        if !kept {
            (api.gtk_widget_destroy)(win);
            return;
        }
        let home = ffi::cstr(&home);
        (api.webkit_web_view_load_uri)(view, home.as_ptr());
    }
}

/// The shared web context: its data folder and the app's scheme.
unsafe fn context(e: &'static Engine, dir: &std::path::Path) -> Ptr {
    let api = &e.api;
    let have = CONTEXT.with(std::cell::Cell::get);
    if !have.is_null() {
        return have;
    }
    // SAFETY: GTK's thread (the caller's).
    unsafe {
        let data = ffi::cstr(&dir.join("data").to_string_lossy());
        let cache = ffi::cstr(&dir.join("cache").to_string_lossy());
        let manager = (api.webkit_website_data_manager_new)(c"base-data-directory".as_ptr(), data.as_ptr(), c"base-cache-directory".as_ptr(), cache.as_ptr(), std::ptr::null::<c_char>());
        let ctx = (api.webkit_web_context_new_with_website_data_manager)(manager);
        (api.g_object_unref)(manager);
        let scheme = ffi::cstr(super::super::webview::SCHEME);
        (api.webkit_web_context_register_uri_scheme)(ctx, scheme.as_ptr(), on_scheme as unsafe extern "C" fn(Ptr, Ptr) as *const c_void, std::ptr::null_mut(), None);
        let sm = (api.webkit_web_context_get_security_manager)(ctx);
        (api.webkit_security_manager_register_uri_scheme_as_secure)(sm, scheme.as_ptr());
        (api.webkit_security_manager_register_uri_scheme_as_cors_enabled)(sm, scheme.as_ptr());
        CONTEXT.with(|c| c.set(ctx));
        ctx
    }
}

fn engine() -> &'static Engine {
    match ENGINE.get() {
        Some(Ok(e)) => e,
        _ => unreachable!("GTK runs only once the engine started"),
    }
}

unsafe extern "C" fn on_scheme(req: Ptr, _: Ptr) {
    let e = engine();
    let api = &e.api;
    // SAFETY: the request WebKit hands this handler, on GTK's thread.
    unsafe {
        let path = ffi::text((api.webkit_uri_scheme_request_get_path)(req));
        let view = (api.webkit_uri_scheme_request_get_web_view)(req);
        // Served outside the pages' borrow (it reads files and the app's
        // state, and the page's other signals must still find it).
        let serve = page_of_view(view).and_then(|id| with_page(id, |p| p.serve.clone()));
        let found = serve.and_then(|serve| guard("serving a page file", || serve(&path)).flatten());
        let (status, body, kind) = match found {
            Some((body, kind)) => (200, body, kind),
            None => (404, Vec::new(), "text/plain"),
        };
        let len = body.len();
        let raw = Box::into_raw(body.into_boxed_slice());
        unsafe extern "C" fn free_body(p: Ptr) {
            // SAFETY: the box made below; GLib frees it once, with its length kept beside it.
            let b = unsafe { Box::from_raw(p as *mut (usize, *mut [u8])) };
            // SAFETY: the slice that box points at.
            drop(unsafe { Box::from_raw(b.1) });
        }
        // GLib's destroy notify gets only the data pointer: keep the slice
        // behind a small box of its own.
        let holder = Box::into_raw(Box::new((len, raw)));
        let stream = (api.g_memory_input_stream_new_from_data)((*holder).1 as *const u8 as *const c_void, len as isize, None);
        // The stream does not own the bytes: free them with the stream.
        let resp = (api.webkit_uri_scheme_response_new)(stream, len as i64);
        (api.webkit_uri_scheme_response_set_status)(resp, status, std::ptr::null());
        let kind = ffi::cstr(kind);
        (api.webkit_uri_scheme_response_set_content_type)(resp, kind.as_ptr());
        (api.webkit_uri_scheme_request_finish_with_response)(req, resp);
        (api.g_object_unref)(resp);
        // WebKit has read the stream into its own buffer by now? Not
        // necessarily: tie the bytes' life to the stream's.
        attach_free(e, stream, holder as Ptr, free_body);
        (api.g_object_unref)(stream);
    }
}

/// Free `data` with `free` once `obj` is finalized.
unsafe fn attach_free(e: &'static Engine, obj: Ptr, data: Ptr, free: unsafe extern "C" fn(Ptr)) {
    unsafe extern "C" fn weak(data: Ptr, _obj: Ptr) {
        // SAFETY: the pair boxed below.
        let pair = unsafe { Box::from_raw(data as *mut (Ptr, unsafe extern "C" fn(Ptr))) };
        // SAFETY: the caller's data and its own free function.
        unsafe { (pair.1)(pair.0) };
    }
    let pair = Box::into_raw(Box::new((data, free))) as Ptr;
    // SAFETY: a GObject alive here; g_object_weak_ref calls `weak` once.
    unsafe {
        let f: unsafe extern "C" fn(Ptr, unsafe extern "C" fn(Ptr, Ptr), Ptr) = *e.weak_ref();
        f(obj, weak, pair);
    }
}

impl Engine {
    /// `g_object_weak_ref`, looked up once.
    fn weak_ref(&self) -> &unsafe extern "C" fn(Ptr, unsafe extern "C" fn(Ptr, Ptr), Ptr) {
        static WEAK: OnceLock<usize> = OnceLock::new();
        let addr = WEAK.get_or_init(|| {
            // SAFETY: looking a symbol up in the loaded gobject library.
            unsafe {
                libloading::Library::new("libgobject-2.0.so.0")
                    .ok()
                    .and_then(|l| {
                        let s = l.get::<unsafe extern "C" fn(Ptr, unsafe extern "C" fn(Ptr, Ptr), Ptr)>(b"g_object_weak_ref\0").ok().map(|s| *s as usize);
                        std::mem::forget(l);
                        s
                    })
                    .unwrap_or(0)
            }
        });
        // SAFETY: a function pointer stored as its address (never 0 here:
        // gobject loaded before the engine started).
        unsafe { &*(addr as *const usize as *const unsafe extern "C" fn(Ptr, unsafe extern "C" fn(Ptr, Ptr), Ptr)) }
    }
}

unsafe extern "C" fn on_damage(_: Ptr, _: Ptr, data: Ptr) -> c_int {
    let id = data as usize as u64;
    let due = with_page(id, |p| {
        let was = p.capture_due;
        p.capture_due = p.active;
        p.active && !was
    })
    .unwrap_or(false);
    if due {
        // At most one copy a frame (16 ms), however often the page paints.
        unsafe extern "C" fn later(data: Ptr) -> c_int {
            capture(data as usize as u64);
            0
        }
        // SAFETY: GTK's thread.
        unsafe { (engine().api.g_timeout_add_full)(ffi::PRIORITY_DEFAULT, 16, later, data, None) };
    }
    0
}

/// Copy what the page shows into its [`Shared`] frame.
fn capture(id: u64) {
    let e = engine();
    let api = &e.api;
    let Some((win, size, shared)) = with_page(id, |p| {
        p.capture_due = false;
        (p.win, p.size, p.shared.clone())
    }) else {
        return;
    };
    // SAFETY: GTK's thread; the window is alive (its page is).
    unsafe {
        let src = (api.gtk_offscreen_window_get_surface)(win);
        if src.is_null() {
            return;
        }
        let (mut sx, mut sy) = (1., 1.);
        (api.cairo_surface_get_device_scale)(src, &mut sx, &mut sy);
        let (w, h) = (((size.0 as f64) * sx).round() as i32, ((size.1 as f64) * sy).round() as i32);
        if w <= 0 || h <= 0 {
            return;
        }
        let img = (api.cairo_image_surface_create)(ffi::CAIRO_ARGB32, w, h);
        (api.cairo_surface_set_device_scale)(img, sx, sy);
        let cr = (api.cairo_create)(img);
        (api.cairo_set_operator)(cr, ffi::CAIRO_SOURCE);
        (api.cairo_set_source_surface)(cr, src, 0., 0.);
        (api.cairo_paint)(cr);
        (api.cairo_destroy)(cr);
        (api.cairo_surface_flush)(img);
        let stride = (api.cairo_image_surface_get_stride)(img) as usize;
        let bytes = (api.cairo_image_surface_get_data)(img);
        if !bytes.is_null() {
            let (w, h) = (w as usize, h as usize);
            let mut f = shared.frame.lock().unwrap_or_else(|e| e.into_inner());
            f.data.resize(w * h * 4, 0);
            for row in 0..h {
                let from = std::slice::from_raw_parts(bytes.add(row * stride), w * 4);
                f.data[row * w * 4..(row + 1) * w * 4].copy_from_slice(from);
            }
            (f.w, f.h, f.fresh) = (w, h, true);
        }
        (api.cairo_surface_destroy)(img);
    }
    e.send(Event::Painted(id));
}

unsafe extern "C" fn on_policy(_view: Ptr, decision: Ptr, kind: c_int, data: Ptr) -> c_int {
    let e = engine();
    let api = &e.api;
    let id = data as usize as u64;
    if kind != ffi::DECIDE_NAVIGATION && kind != ffi::DECIDE_NEW_WINDOW {
        return 0;
    }
    // SAFETY: the decision WebKit hands this handler (a navigation one, by
    // its kind).
    unsafe {
        let action = (api.webkit_navigation_policy_decision_get_navigation_action)(decision);
        let url = ffi::text((api.webkit_uri_request_get_uri)((api.webkit_navigation_action_get_request)(action)));
        let click = (api.webkit_navigation_action_is_user_gesture)(action) != 0;
        let policy = super::super::webview::gtk_policy(&url);
        if kind == ffi::DECIDE_NEW_WINDOW {
            // No new windows: one asked for by a click opens outside.
            (api.webkit_policy_decision_ignore)(decision);
            if click && policy.may_go_out {
                e.send(Event::Outside(url));
            }
            return 1;
        }
        if policy.load {
            (api.webkit_policy_decision_use)(decision);
        } else {
            (api.webkit_policy_decision_ignore)(decision);
            if click && policy.may_go_out {
                e.send(Event::Outside(url));
            }
        }
        let _ = id;
        1
    }
}

/// The page itself started loading another address (the main frame's
/// alone): one that is not the app's goes to the system and the page
/// comes back home, as on macOS.
unsafe extern "C" fn on_load(view: Ptr, event: c_int, data: Ptr) {
    if event != ffi::LOAD_STARTED {
        return;
    }
    let e = engine();
    // SAFETY: the view WebKit hands this handler.
    let url = unsafe { ffi::text((e.api.webkit_web_view_get_uri)(view)) };
    if url.is_empty() {
        return;
    }
    let policy = super::super::webview::gtk_policy(&url);
    if policy.own_or_inner {
        return;
    }
    if policy.may_go_out {
        e.send(Event::Outside(url.clone()));
    }
    let id = data as usize as u64;
    if let Some(home) = with_page(id, |p| p.home.clone()).filter(|h| *h != url) {
        let home = ffi::cstr(&home);
        // SAFETY: as above.
        unsafe { (e.api.webkit_web_view_load_uri)(view, home.as_ptr()) };
    }
}

unsafe extern "C" fn on_crash(_: Ptr, _reason: c_int, data: Ptr) {
    engine().send(Event::Crashed(data as usize as u64));
}

unsafe extern "C" fn on_hover(_: Ptr, hit: Ptr, _mods: c_uint, data: Ptr) {
    let e = engine();
    // SAFETY: the hit test result WebKit hands this handler.
    let hover = unsafe {
        if (e.api.webkit_hit_test_result_context_is_link)(hit) != 0 {
            Hover::Link
        } else if (e.api.webkit_hit_test_result_context_is_editable)(hit) != 0 {
            Hover::Text
        } else {
            Hover::Other
        }
    };
    e.send(Event::Pointer(data as usize as u64, hover));
}

/// Handled (nothing shown): the context menu, script dialogs, printing.
unsafe extern "C" fn yes4(_: Ptr, _: Ptr, _: Ptr, _: Ptr, _: Ptr) -> c_int {
    1
}

unsafe extern "C" fn yes2(_: Ptr, _: Ptr, _: Ptr) -> c_int {
    1
}

unsafe extern "C" fn on_permission(_: Ptr, req: Ptr, _: Ptr) -> c_int {
    // SAFETY: the request WebKit hands this handler.
    unsafe { (engine().api.webkit_permission_request_deny)(req) };
    1
}

unsafe extern "C" fn on_file_chooser(_: Ptr, req: Ptr, _: Ptr) -> c_int {
    // SAFETY: as above.
    unsafe { (engine().api.webkit_file_chooser_request_cancel)(req) };
    1
}

unsafe extern "C" fn on_options(_: Ptr, menu: Ptr, _ev: Ptr, at: *const ffi::Rect, data: Ptr) -> c_int {
    let e = engine();
    let api = &e.api;
    let id = data as usize as u64;
    // SAFETY: the menu and rectangle WebKit hands this handler.
    unsafe {
        let n = (api.webkit_option_menu_get_n_items)(menu);
        let items = (0..n)
            .map(|i| {
                let it = (api.webkit_option_menu_get_item)(menu, i);
                OptionItem {
                    label: ffi::text((api.webkit_option_menu_item_get_label)(it)),
                    group: (api.webkit_option_menu_item_is_group_label)(it) != 0,
                    enabled: (api.webkit_option_menu_item_is_enabled)(it) != 0,
                    selected: (api.webkit_option_menu_item_is_selected)(it) != 0,
                }
            })
            .collect();
        // In points, as the app draws (GTK's pixels over the zoom).
        let zoom = with_page(id, |p| p.zoom).unwrap_or(1.).max(0.1);
        let rect = if at.is_null() { ffi::Rect::default() } else { *at };
        let rect = ffi::Rect { x: (f64::from(rect.x) / zoom) as i32, y: (f64::from(rect.y) / zoom) as i32, w: (f64::from(rect.w) / zoom) as i32, h: (f64::from(rect.h) / zoom) as i32 };
        // Kept (one reference of ours) only by a page that is there.
        let Some(old) = with_page(id, |p| std::mem::replace(&mut p.options, menu)) else {
            return 0;
        };
        (api.g_object_ref)(menu);
        if !old.is_null() {
            (api.g_object_unref)(old);
        }
        connect!(api, menu, "close", on_options_closed as unsafe extern "C" fn(Ptr, Ptr), data);
        e.send(Event::Options(id, rect, items));
    }
    1
}

unsafe extern "C" fn on_options_closed(menu: Ptr, data: Ptr) {
    let id = data as usize as u64;
    let e = engine();
    let mine = with_page(id, |p| {
        if p.options == menu {
            p.options = std::ptr::null_mut();
            true
        } else {
            false
        }
    })
    .unwrap_or(false);
    if mine {
        // SAFETY: the reference taken when it opened.
        unsafe { (e.api.g_object_unref)(menu) };
        e.send(Event::OptionsClosed(id));
    }
}

unsafe extern "C" fn on_message(_ucm: Ptr, result: Ptr, data: Ptr) {
    let e = engine();
    let api = &e.api;
    let id = data as usize as u64;
    // SAFETY: the result WebKit hands this handler; the string is ours to free.
    let body = unsafe {
        let v = (api.webkit_javascript_result_get_js_value)(result);
        let s = (api.jsc_value_to_string)(v);
        let t = ffi::text(s);
        (api.g_free)(s as Ptr);
        t
    };
    // WebKitGTK does not say which frame sent it: the app's own page is the
    // top frame showing one of the app's pages, and only it has the nonce.
    let Some((view, nonce)) = with_page(id, |p| (p.view, p.nonce.clone())) else { return };
    // SAFETY: the page's view, on GTK's thread.
    let url = unsafe { ffi::text((api.webkit_web_view_get_uri)(view)) };
    let (body, own) = match body.strip_prefix(nonce.as_str()) {
        Some(b) => (b.to_string(), super::super::webview::gtk_policy(&url).own),
        None => (body, false),
    };
    e.send(Event::Message(id, body, own));
}

/// Size the page: `w`×`h` device pixels at `scale` device pixels a point.
pub fn resize(e: &'static Engine, id: u64, w: i32, h: i32, scale: f32) {
    let api = &e.api;
    let Some(win) = with_page(id, |p| p.win) else { return };
    // SAFETY: GTK's thread; the page's own window.
    let gs = unsafe { (api.gtk_widget_get_scale_factor)(win) }.max(1);
    let size = ((w / gs).max(1), (h / gs).max(1));
    let zoom = f64::from(scale) / f64::from(gs);
    let Some((view, resized, zoomed)) = with_page(id, |p| {
        let resized = std::mem::replace(&mut p.size, size) != size;
        let zoomed = (zoom - std::mem::replace(&mut p.zoom, zoom)).abs() > 1e-3;
        (p.view, resized, zoomed)
    }) else {
        return;
    };
    // SAFETY: as above.
    unsafe {
        if resized {
            (api.gtk_widget_set_size_request)(view, size.0, size.1);
            (api.gtk_window_resize)(win, size.0, size.1);
        }
        if zoomed {
            (api.webkit_web_view_set_zoom_level)(view, zoom);
        }
    }
}

/// The page shows (frames are copied) or not.
pub fn set_active(_e: &'static Engine, id: u64, on: bool) {
    let again = with_page(id, |p| {
        let was = p.active;
        p.active = on;
        on && !was
    })
    .unwrap_or(false);
    if again {
        capture(id);
    }
}

pub fn load(e: &'static Engine, id: u64, url: String) {
    let Some(view) = with_page(id, |p| p.view) else { return };
    let url = ffi::cstr(&url);
    // SAFETY: GTK's thread; the page's view.
    unsafe { (e.api.webkit_web_view_load_uri)(view, url.as_ptr()) };
}

pub fn script(e: &'static Engine, id: u64, js: String) {
    let Some(view) = with_page(id, |p| p.view) else { return };
    let js = ffi::cstr(&js);
    // SAFETY: GTK's thread; the page's view; no callback.
    unsafe {
        if let Some(f) = e.api.webkit_web_view_evaluate_javascript {
            f(view, js.as_ptr(), -1, std::ptr::null(), std::ptr::null(), std::ptr::null_mut(), std::ptr::null(), std::ptr::null_mut());
        } else if let Some(f) = e.api.webkit_web_view_run_javascript {
            f(view, js.as_ptr(), std::ptr::null_mut(), std::ptr::null(), std::ptr::null_mut());
        }
    }
}

/// Pick item `index` of the open `<select>` list (`None`: close it).
pub fn pick_option(e: &'static Engine, id: u64, index: Option<u32>) {
    let menu = with_page(id, |p| std::mem::replace(&mut p.options, std::ptr::null_mut())).unwrap_or(std::ptr::null_mut());
    if menu.is_null() {
        return;
    }
    // SAFETY: GTK's thread; the reference taken when it opened.
    unsafe {
        if let Some(i) = index {
            (e.api.webkit_option_menu_activate_item)(menu, i);
        }
        (e.api.webkit_option_menu_close)(menu);
        (e.api.g_object_unref)(menu);
    }
}

pub fn close(e: &'static Engine, id: u64) {
    if let Some(p) = PAGES.with(|p| p.try_borrow_mut().ok().and_then(|mut p| p.remove(&id))) {
        // SAFETY: GTK's thread; destroying the window frees the view.
        unsafe {
            if !p.options.is_null() {
                (e.api.g_object_unref)(p.options);
            }
            (e.api.gtk_widget_destroy)(p.win);
        }
    }
}

/// Input for a page, in its pixels (GTK's, before the zoom).
#[derive(Clone, Debug)]
pub enum Input {
    Move { x: f64, y: f64, state: u32 },
    Press { x: f64, y: f64, button: u32, clicks: u32, state: u32 },
    Release { x: f64, y: f64, button: u32, state: u32 },
    Scroll { x: f64, y: f64, dx: f64, dy: f64, state: u32 },
    Leave,
    Key { press: bool, keyval: u32, state: u32, text: Option<String> },
    /// Typed text: each character pressed and released.
    Text(String),
    Focus(bool),
}

pub fn input(e: &'static Engine, id: u64, ev: Input) {
    let api = &e.api;
    let Some((view, win, zoom)) = with_page(id, |p| (p.view, p.win, p.zoom)) else { return };
    // The app gives points; GTK's pixels are points times the zoom.
    let ev = match ev {
        Input::Move { x, y, state } => Input::Move { x: x * zoom, y: y * zoom, state },
        Input::Press { x, y, button, clicks, state } => Input::Press { x: x * zoom, y: y * zoom, button, clicks, state },
        Input::Release { x, y, button, state } => Input::Release { x: x * zoom, y: y * zoom, button, state },
        Input::Scroll { x, y, dx, dy, state } => Input::Scroll { x: x * zoom, y: y * zoom, dx, dy, state },
        Input::Text(t) => {
            for ch in t.chars() {
                // SAFETY: a pure GDK lookup, on GTK's thread.
                let keyval = unsafe { (api.gdk_unicode_to_keyval)(ch as u32) };
                let s = ch.to_string();
                input(e, id, Input::Key { press: true, keyval, state: 0, text: Some(s.clone()) });
                input(e, id, Input::Key { press: false, keyval, state: 0, text: Some(s) });
            }
            return;
        }
        other => other,
    };
    // SAFETY: GTK's thread; events are made with gdk_event_new, filled in as
    // GTK 3's headers lay them out, sent and freed.
    unsafe {
        let gdk_win = (api.gtk_widget_get_window)(view);
        if gdk_win.is_null() {
            return;
        }
        let display = (api.gdk_display_get_default)();
        let seat = (api.gdk_display_get_default_seat)(display);
        let pointer = (api.gdk_seat_get_pointer)(seat);
        let keyboard = (api.gdk_seat_get_keyboard)(seat);
        let time = now_ms();
        let send = |ev: Ptr, device: Ptr| {
            if !device.is_null() {
                (api.gdk_event_set_device)(ev, device);
            }
            (api.gtk_widget_event)(view, ev);
            (api.gdk_event_free)(ev);
        };
        let new = |kind: c_int| -> Ptr {
            let ev = (api.gdk_event_new)(kind);
            let any = ev as *mut ffi::EventAny;
            (*any).window = (api.g_object_ref)(gdk_win);
            (*any).send_event = 1;
            ev
        };
        match ev {
            Input::Move { x, y, state } => {
                let ev = new(ffi::MOTION_NOTIFY);
                let m = ev as *mut ffi::EventMotion;
                ((*m).time, (*m).x, (*m).y, (*m).x_root, (*m).y_root, (*m).state) = (time, x, y, x, y, state);
                send(ev, pointer);
            }
            Input::Press { x, y, button, clicks, state } => {
                let kinds: &[c_int] = match clicks {
                    2 => &[ffi::BUTTON_PRESS, ffi::DOUBLE_BUTTON_PRESS],
                    3 => &[ffi::BUTTON_PRESS, ffi::TRIPLE_BUTTON_PRESS],
                    _ => &[ffi::BUTTON_PRESS],
                };
                for &k in kinds {
                    let ev = new(k);
                    let b = ev as *mut ffi::EventButton;
                    ((*b).time, (*b).x, (*b).y, (*b).x_root, (*b).y_root, (*b).button, (*b).state) = (time, x, y, x, y, button, state);
                    send(ev, pointer);
                }
            }
            Input::Release { x, y, button, state } => {
                let ev = new(ffi::BUTTON_RELEASE);
                let b = ev as *mut ffi::EventButton;
                ((*b).time, (*b).x, (*b).y, (*b).x_root, (*b).y_root, (*b).button, (*b).state) = (time, x, y, x, y, button, state);
                send(ev, pointer);
            }
            Input::Scroll { x, y, dx, dy, state } => {
                let ev = new(ffi::SCROLL);
                let s = ev as *mut ffi::EventScroll;
                ((*s).time, (*s).x, (*s).y, (*s).x_root, (*s).y_root, (*s).state) = (time, x, y, x, y, state);
                ((*s).direction, (*s).delta_x, (*s).delta_y) = (ffi::SCROLL_SMOOTH, dx, dy);
                send(ev, pointer);
            }
            Input::Leave => {
                let ev = new(ffi::LEAVE_NOTIFY);
                let c = ev as *mut ffi::EventCrossing;
                ((*c).time, (*c).x, (*c).y) = (time, -1., -1.);
                send(ev, pointer);
            }
            Input::Text(_) => {}
            Input::Key { press, keyval, state, text } => {
                let ev = new(if press { ffi::KEY_PRESS } else { ffi::KEY_RELEASE });
                let k = ev as *mut ffi::EventKey;
                ((*k).time, (*k).state, (*k).keyval) = (time, state, keyval);
                if let Some(t) = text.filter(|t| !t.is_empty()) {
                    let c = ffi::cstr(&t);
                    (*k).string = (api.g_strdup)(c.as_ptr());
                    (*k).length = t.len() as c_int;
                } else {
                    (*k).string = (api.g_strdup)(c"".as_ptr());
                }
                let keymap = (api.gdk_keymap_get_for_display)(display);
                let mut keys: *mut ffi::KeymapKey = std::ptr::null_mut();
                let mut n: c_int = 0;
                if (api.gdk_keymap_get_entries_for_keyval)(keymap, keyval, &mut keys, &mut n) != 0 && n > 0 && !keys.is_null() {
                    (*k).hardware_keycode = (*keys).keycode as u16;
                    (*k).group = (*keys).group as u8;
                    (api.g_free)(keys as Ptr);
                }
                send(ev, keyboard);
            }
            Input::Focus(on) => {
                if on {
                    (api.gtk_widget_grab_focus)(view);
                } else {
                    (api.gtk_window_set_focus)(win, std::ptr::null_mut());
                }
                let ev = new(ffi::FOCUS_CHANGE);
                let f = ev as *mut ffi::EventFocus;
                (*f).in_ = i16::from(on);
                send(ev, keyboard);
            }
        }
    }
}

fn now_ms() -> u32 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u32).unwrap_or(0)
}
