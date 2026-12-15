//! Chromium (CEF) inside the app: started the first time a page needs it
//! ([`start`]), driven by the app's own loop ([`ensure_pump`]: CEF's
//! external message pump), and serving the app's own pages from
//! `cosmo://localhost/` ([`Route`]).
//!
//! Chromium's other processes run `cosmo-web-helper` (`bin/`). Where CEF's
//! files are:
//! - macOS: `Cosmo.app/Contents/Frameworks/` holds `Chromium Embedded
//!   Framework.framework` and the helper bundles. A debug build run from
//!   `target/` has no bundle: the first start lays the same out in
//!   `target/<profile>/cef-mac/` (the framework from `CEF_PATH`, the helper
//!   copied into each bundle).
//! - Windows and Linux: `libcef` and its files next to `cosmo-desktop` (the
//!   cef build copies them into `target/<profile>/`).

use cef::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[path = "../web_shared.rs"]
mod web_shared;
pub use web_shared::SCHEME;

/// What a web view loads from `cosmo://localhost/`: the file at a path
/// (body and content type; `None` is 404). Called on Chromium's IO thread.
pub type Serve = Box<dyn Fn(&str) -> Option<(Vec<u8>, &'static str)> + Send + Sync>;

/// Where a page's requests go: its files.
#[derive(Clone)]
pub struct Route {
    pub serve: Arc<Serve>,
}

/// The pages' routes, by the id of their browser; `pending` is the one
/// whose browser is being made (its first request can come before the id
/// is known).
#[derive(Default)]
struct Routes {
    by_browser: HashMap<i32, Route>,
    pending: Option<Route>,
}

fn routes() -> &'static Mutex<Routes> {
    static ROUTES: OnceLock<Mutex<Routes>> = OnceLock::new();
    ROUTES.get_or_init(Default::default)
}

/// A browser is about to be made with `route`.
pub fn route_pending(route: Option<Route>) {
    routes().lock().unwrap_or_else(|e| e.into_inner()).pending = route;
}

/// The browser `id` was made: its requests go to the pending route.
pub fn route_made(id: i32) {
    let mut r = routes().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(route) = r.pending.take() {
        r.by_browser.insert(id, route);
    }
}

/// The browser `id` is gone.
pub fn route_gone(id: i32) {
    routes().lock().unwrap_or_else(|e| e.into_inner()).by_browser.remove(&id);
}

fn route_of(id: Option<i32>) -> Option<Route> {
    let r = routes().lock().unwrap_or_else(|e| e.into_inner());
    id.and_then(|id| r.by_browser.get(&id).cloned()).or_else(|| r.pending.clone())
}

/// How starting went: once tried, the answer stays.
static STARTED: OnceLock<Result<(), String>> = OnceLock::new();
/// CEF's context is up (`on_context_initialized`): browsers may be made.
static READY: AtomicBool = AtomicBool::new(false);

/// Wakes the pump: CEF asked for work in so many milliseconds.
fn wake() -> &'static Mutex<Option<futures::channel::mpsc::UnboundedSender<i64>>> {
    static WAKE: OnceLock<Mutex<Option<futures::channel::mpsc::UnboundedSender<i64>>>> = OnceLock::new();
    WAKE.get_or_init(Default::default)
}

wrap_browser_process_handler! {
    struct Process;

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            READY.store(true, Ordering::SeqCst);
        }

        fn on_schedule_message_pump_work(&self, delay_ms: i64) {
            if let Some(tx) = wake().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
                let _ = tx.unbounded_send(delay_ms);
            }
        }
    }
}

/// Whether Chromium can be used here: it started, or has not been tried and
/// its files are in place. Not in the headless UI tests (no real window).
/// On a Wayland session its pages are drawn off-screen (`web_osr`).
pub fn available() -> bool {
    if cfg!(test) {
        return false;
    }
    match STARTED.get() {
        Some(r) => r.is_ok(),
        None => files().is_some(),
    }
}

/// The app runs on Wayland (not X11).
pub fn wayland() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty()) && std::env::var_os("COSMO_X11").is_none()
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// CEF's files: the framework (macOS) or the folder of `libcef`, and the
/// helper program.
struct Files {
    #[cfg(target_os = "macos")]
    framework: PathBuf,
    /// The folder of libcef and its resources (`*.pak`, `locales/`).
    #[cfg(not(target_os = "macos"))]
    dir: PathBuf,
    helper: PathBuf,
}

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(Path::to_path_buf)
}

#[cfg(target_os = "macos")]
const FRAMEWORK: &str = "Chromium Embedded Framework.framework";
#[cfg(target_os = "macos")]
const HELPER: &str = "Cosmo Helper";
/// The helper bundles Chromium starts on macOS (`Cosmo Helper (GPU).app`, …).
#[cfg(target_os = "macos")]
pub const HELPER_KINDS: [&str; 5] = ["", " (Alerts)", " (GPU)", " (Plugin)", " (Renderer)"];

#[cfg(target_os = "macos")]
fn files() -> Option<Files> {
    let exe = exe_dir()?;
    // Cosmo.app/Contents/MacOS → Contents/Frameworks; else the debug layout.
    let bundled = exe.join("../Frameworks");
    let dir = if bundled.join(FRAMEWORK).exists() { bundled } else { dev_layout(&exe)? };
    let helper = dir.join(format!("{HELPER}.app/Contents/MacOS/{HELPER}"));
    helper.exists().then(|| Files { framework: dir.join(FRAMEWORK), helper })
}

/// Windows and Linux: Chromium beside the program (the install folder, the
/// update's `cosmo/` folder, cargo's `target/`), or in `../lib/cosmo-desktop`
/// for a Linux package (.deb, AppImage), where the program is in `bin/`.
#[cfg(not(target_os = "macos"))]
fn files() -> Option<Files> {
    let exe = exe_dir()?;
    let lib = if cfg!(windows) { "libcef.dll" } else { "libcef.so" };
    let helper = if cfg!(windows) { "cosmo-web-helper.exe" } else { "cosmo-web-helper" };
    [exe.clone(), exe.join("../lib/cosmo-desktop")]
        .into_iter()
        .find(|d| d.join(lib).exists() && d.join(helper).exists())
        .map(|dir| Files { helper: dir.join(helper), dir })
}

/// macOS debug builds: `target/<profile>/cef-mac/` laid out like
/// `Contents/Frameworks` (made, or brought up to date, here).
#[cfg(target_os = "macos")]
fn dev_layout(exe: &Path) -> Option<PathBuf> {
    let cef_dir = option_env!("COSMO_CEF_DIR")?;
    let helper_bin = exe.join("cosmo-web-helper");
    let dir = exe.join("cef-mac");
    let made = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        let fw = dir.join(FRAMEWORK);
        if !fw.exists() {
            // CEF's own layout (packaging/cef/fetch) has it in Release/; the
            // cef crate's download moves Release/'s contents up.
            let release = Path::new(cef_dir).join("Release").join(FRAMEWORK);
            let target = if release.exists() { release } else { Path::new(cef_dir).join(FRAMEWORK) };
            std::os::unix::fs::symlink(target, &fw)?;
        }
        for kind in HELPER_KINDS {
            let name = format!("{HELPER}{kind}");
            let contents = dir.join(format!("{name}.app/Contents"));
            std::fs::create_dir_all(contents.join("MacOS"))?;
            std::fs::write(contents.join("Info.plist"), helper_plist(&name, "dev.cosmo.desktop.dev"))?;
            let bin = contents.join("MacOS").join(&name);
            // A fresh copy when the helper was rebuilt.
            let stale = match (std::fs::metadata(&helper_bin), std::fs::metadata(&bin)) {
                (Ok(a), Ok(b)) => a.modified()? > b.modified()? || a.len() != b.len(),
                (Ok(_), Err(_)) => true,
                _ => false,
            };
            if stale {
                std::fs::copy(&helper_bin, &bin)?;
            }
        }
        Ok(())
    })();
    match made {
        Ok(()) => Some(dir),
        Err(e) => {
            cosmo_core::store::log_warn(&format!("web: no CEF layout in {}: {e}", dir.display()));
            None
        }
    }
}

/// The `Info.plist` of a helper bundle (`packaging/package` writes the same
/// for Cosmo.app).
#[cfg(target_os = "macos")]
pub fn helper_plist(name: &str, app_id: &str) -> String {
    let id = name.trim_start_matches(HELPER).trim().trim_matches(['(', ')']).to_lowercase();
    let id = if id.is_empty() { format!("{app_id}.helper") } else { format!("{app_id}.helper.{id}") };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>{name}</string>
  <key>CFBundleExecutable</key><string>{name}</string>
  <key>CFBundleIdentifier</key><string>{id}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>{name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>{version}</string>
  <key>CFBundleVersion</key><string>{version}</string>
  <key>LSEnvironment</key><dict><key>MallocNanoZone</key><string>0</string></dict>
  <key>LSFileQuarantineEnabled</key><true/>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><string>1</string>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
</dict>
</plist>
"#,
        version = env!("CARGO_PKG_VERSION"),
    )
}

/// Start Chromium (once; on the main thread, outside GPUI updates: CEF runs
/// its loop while it comes up). Later calls give the first answer.
pub fn start() -> anyhow::Result<()> {
    let r = STARTED.get_or_init(|| start_now().map_err(|e| format!("{e:#}")));
    r.clone().map_err(anyhow::Error::msg)
}

fn start_now() -> anyhow::Result<()> {
    if cfg!(test) {
        anyhow::bail!("no web view here");
    }
    let Some(files) = files() else { anyhow::bail!("Chromium (CEF) is not installed next to the app") };
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let lib = files.framework.join("Chromium Embedded Framework");
        let lib = std::ffi::CString::new(lib.as_os_str().as_bytes())?;
        // SAFETY: a NUL-terminated path; loaded once, before any CEF call.
        if unsafe { sys::cef_load_library(lib.as_ptr().cast()) } != 1 {
            anyhow::bail!("could not load {}", files.framework.display());
        }
        mac::adopt_app_protocol();
    }
    let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);

    let dir = cosmo_core::config::AppConfig::dir().join("web");
    let _ = std::fs::create_dir_all(&dir);
    let s = |p: &Path| CefString::from(p.to_string_lossy().as_ref());
    let mut settings = Settings {
        no_sandbox: 1,
        external_message_pump: 1,
        multi_threaded_message_loop: 0,
        // The app's own arguments (a folder to open) are not Chromium's.
        command_line_args_disabled: 1,
        persist_session_cookies: 1,
        root_cache_path: s(&dir),
        cache_path: s(&dir.join("default")),
        log_file: s(&dir.join("chromium.log")),
        log_severity: LogSeverity::WARNING,
        browser_subprocess_path: s(&files.helper),
        keychain_service_name: CefString::from("Cosmo Safe Storage"),
        keychain_account_name: CefString::from("Cosmo"),
        ..Default::default()
    };
    #[cfg(target_os = "macos")]
    {
        settings.framework_dir_path = s(&files.framework);
    }
    // Pages drawn off-screen (Wayland), see `web_osr`.
    settings.windowless_rendering_enabled = i32::from(super::web_osr::enabled());
    #[cfg(not(target_os = "macos"))]
    {
        settings.resources_dir_path = s(&files.dir);
        settings.locales_dir_path = s(&files.dir.join("locales"));
    }
    if let Some(lang) = sys_locale() {
        settings.locale = CefString::from(lang.as_str());
    }
    let args = args::Args::new();
    let mut app = web_shared::app(Some(Process::new()));
    if initialize(Some(args.as_main_args()), Some(&settings), Some(&mut app), std::ptr::null_mut()) != 1 {
        anyhow::bail!("Chromium did not start (see {})", dir.join("chromium.log").display());
    }
    let mut factory = Pages::new();
    register_scheme_handler_factory(Some(&CefString::from(SCHEME)), Some(&CefString::from("localhost")), Some(&mut factory));
    // Run CEF's loop until its context is up (a moment), so the first
    // browser can be made right away.
    let until = Instant::now() + Duration::from_secs(15);
    while !READY.load(Ordering::SeqCst) {
        if Instant::now() > until {
            anyhow::bail!("Chromium did not come up in time");
        }
        do_message_loop_work();
        std::thread::sleep(Duration::from_millis(2));
    }
    Ok(())
}

/// The app's language for Chromium's own texts (a context menu, a form's
/// messages): the one the app shows.
fn sys_locale() -> Option<String> {
    let lang = cosmo_core::i18n::locale();
    (!lang.is_empty()).then_some(lang)
}

/// Links out of the app's pages, for the app to open (`cx.open_url`).
fn links() -> &'static Mutex<Option<futures::channel::mpsc::UnboundedSender<String>>> {
    static LINKS: OnceLock<Mutex<Option<futures::channel::mpsc::UnboundedSender<String>>>> = OnceLock::new();
    LINKS.get_or_init(Default::default)
}

/// Open `url` with the system (a link out of an app page); from any thread.
pub fn open_outside(url: &str) {
    if let Some(tx) = links().lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = tx.unbounded_send(url.to_string());
    }
}

/// Drive CEF from the app's loop: whenever it asks for work (or at least 30
/// times a second, as CEF asks of an external pump). Started once.
pub fn ensure_pump(cx: &mut gpui_kit::App) {
    use futures::{FutureExt, StreamExt};
    static PUMPING: AtomicBool = AtomicBool::new(false);
    if STARTED.get().is_none_or(Result::is_err) || PUMPING.swap(true, Ordering::SeqCst) {
        return;
    }
    let (tx, mut rx) = futures::channel::mpsc::unbounded::<i64>();
    *wake().lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
    let (link_tx, mut link_rx) = futures::channel::mpsc::unbounded::<String>();
    *links().lock().unwrap_or_else(|e| e.into_inner()) = Some(link_tx);
    cx.spawn(async move |cx| {
        while let Some(url) = link_rx.next().await {
            cx.update(|cx| cx.open_url(&url));
        }
    })
    .detach();
    let timers = cx.background_executor().clone();
    cx.spawn(async move |cx| {
        let mut cx = cx.clone();
        let most = Duration::from_millis(33);
        let mut due = Some(Instant::now());
        loop {
            let wait = due.map_or(most, |d| d.saturating_duration_since(Instant::now())).min(most);
            futures::select_biased! {
                ask = rx.next() => {
                    let Some(ms) = ask else { return };
                    let at = Instant::now() + Duration::from_millis(ms.max(0) as u64);
                    due = Some(due.map_or(at, |d| d.min(at)));
                    if ms > 0 {
                        continue;
                    }
                }
                _ = timers.timer(wait).fuse() => {}
            }
            due = None;
            do_message_loop_work();
            super::web_osr::redraw(&mut cx);
            // Also between frames: keys typed into a window whose keys
            // went nowhere draw no frame that would take them back.
            cx.update(super::webview::guard_keys);
        }
    })
    .detach();
}

/// As the app quits: write the cookies down (sign-ins in the browser tabs
/// stay), and give Chromium a moment to do it. Chromium is not shut down:
/// its browsers go with their panes, after this, and the helpers end with
/// the app.
pub fn on_quit() {
    if STARTED.get().is_some_and(Result::is_ok) {
        if let Some(cookies) = cef::cookie_manager_get_global_manager(None) {
            use cef::ImplCookieManager;
            cookies.flush_store(None);
        }
        for _ in 0..10 {
            do_message_loop_work();
        }
    }
}

// The app's pages: one handler per request to `cosmo://localhost/…`.
wrap_scheme_handler_factory! {
    struct Pages;

    impl SchemeHandlerFactory {
        fn create(&self, browser: Option<&mut Browser>, _frame: Option<&mut Frame>, _scheme_name: Option<&CefString>, request: Option<&mut Request>) -> Option<ResourceHandler> {
            let request = request?;
            let route = route_of(browser.map(|b| b.identifier()))?;
            let url = CefString::from(&request.url()).to_string();
            let reply = match (route.serve)(&path_of(&url)) {
                Some((body, kind)) => {
                    let body = if kind.starts_with("text/html") { with_ipc(body) } else { body };
                    Reply { status: 200, kind, body }
                }
                None => Reply { status: 404, kind: "text/plain", body: Vec::new() },
            };
            Some(Page::new(Arc::new(Mutex::new((reply, 0)))))
        }
    }
}

/// The path of a `cosmo://localhost/…` address (no query, no fragment), as
/// the address has it (still %-encoded).
pub fn path_of(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let path = rest.find('/').map_or("/", |i| &rest[i..]);
    let path = path.split(['?', '#']).next().unwrap_or("/");
    if path.is_empty() { "/".into() } else { path.to_string() }
}

/// What a page's console line starts with when it is a message to the app.
pub const IPC_MARK: &str = "\u{1}cosmo-ipc ";

/// What the app's pages are given before their own scripts: the way to post
/// to the app, as in a WebView2 or WKWebView page (`window.ipc.postMessage`).
/// The message goes out as a console line the app takes in
/// (`on_console_message`): in order, on the app's thread, with no request.
const IPC_JS: &str = "<script>(function(){var d=console.debug.bind(console);window.ipc={postMessage:function(m){d('\\u0001cosmo-ipc '+String(m));}};})();</script>";

/// `html` with [`IPC_JS`] at the start of its `<head>` (after the doctype
/// when it has none, so the page stays in standards mode).
pub fn with_ipc(html: Vec<u8>) -> Vec<u8> {
    let text = String::from_utf8_lossy(&html);
    let lower = text.to_ascii_lowercase();
    let at = lower
        .find("<head")
        .and_then(|i| lower[i..].find('>').map(|j| i + j + 1))
        .or_else(|| lower.find("<!doctype").and_then(|i| lower[i..].find('>').map(|j| i + j + 1)))
        .unwrap_or(0);
    let mut out = String::with_capacity(text.len() + IPC_JS.len());
    out.push_str(&text[..at]);
    out.push_str(IPC_JS);
    out.push_str(&text[at..]);
    out.into_bytes()
}

struct Reply {
    status: i32,
    kind: &'static str,
    body: Vec<u8>,
}

wrap_resource_handler! {
    struct Page {
        state: Arc<Mutex<(Reply, usize)>>,
    }

    impl ResourceHandler {
        fn open(&self, _request: Option<&mut Request>, handle_request: Option<&mut ::std::os::raw::c_int>, _callback: Option<&mut Callback>) -> ::std::os::raw::c_int {
            if let Some(h) = handle_request {
                *h = 1;
            }
            1
        }

        fn response_headers(&self, response: Option<&mut Response>, response_length: Option<&mut i64>, _redirect_url: Option<&mut CefString>) {
            let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let (reply, _) = &*state;
            if let Some(r) = response {
                r.set_status(reply.status);
                let (mime, charset) = reply.kind.split_once(';').map_or((reply.kind, None), |(m, c)| (m.trim(), c.split_once('=').map(|(_, v)| v.trim())));
                r.set_mime_type(Some(&CefString::from(mime)));
                if let Some(c) = charset {
                    r.set_charset(Some(&CefString::from(c)));
                }
                r.set_header_by_name(Some(&CefString::from("Cache-Control")), Some(&CefString::from("no-store")), 1);
            }
            if let Some(len) = response_length {
                *len = reply.body.len() as i64;
            }
        }

        fn read(&self, data_out: *mut u8, bytes_to_read: ::std::os::raw::c_int, bytes_read: Option<&mut ::std::os::raw::c_int>, _callback: Option<&mut ResourceReadCallback>) -> ::std::os::raw::c_int {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            let (reply, at) = &mut *state;
            let left = reply.body.len().saturating_sub(*at);
            let n = left.min(bytes_to_read.max(0) as usize);
            if n > 0 {
                // SAFETY: CEF gives a buffer of `bytes_to_read` bytes.
                unsafe { std::ptr::copy_nonoverlapping(reply.body[*at..].as_ptr(), data_out, n) };
                *at += n;
            }
            if let Some(out) = bytes_read {
                *out = n as i32;
            }
            i32::from(n > 0)
        }
    }
}

/// macOS: Chromium asks the app's `NSApplication` whether it is handling an
/// event (`CrAppProtocol`); GPUI's application class learns to answer.
#[cfg(target_os = "macos")]
mod mac {
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool, Sel};
    use objc2::{msg_send, sel};
    use std::sync::atomic::{AtomicBool, Ordering};

    static HANDLING: AtomicBool = AtomicBool::new(false);

    extern "C-unwind" fn is_handling(_: &AnyObject, _: Sel) -> Bool {
        Bool::new(HANDLING.load(Ordering::SeqCst))
    }

    extern "C-unwind" fn set_handling(_: &AnyObject, _: Sel, on: Bool) {
        HANDLING.store(on.as_bool(), Ordering::SeqCst);
    }

    extern "C-unwind" fn send_event(this: &AnyObject, _: Sel, event: *mut AnyObject) {
        let was = HANDLING.swap(true, Ordering::SeqCst);
        // SAFETY: `this` is the app object, an NSApplication subclass.
        unsafe {
            let _: () = msg_send![super(this, objc2_app_kit_class()), sendEvent: event];
        }
        HANDLING.store(was, Ordering::SeqCst);
    }

    fn objc2_app_kit_class() -> &'static AnyClass {
        AnyClass::get(c"NSApplication").expect("NSApplication")
    }

    /// Give GPUI's `GPUIApplication` the methods and protocols CEF checks.
    pub fn adopt_app_protocol() {
        let Some(class) = AnyClass::get(c"GPUIApplication") else { return };
        let class = class as *const AnyClass as *mut AnyClass;
        // SAFETY: adding methods to a registered class at runtime, before
        // Chromium uses them; the signatures match the selectors.
        unsafe {
            let imp_is: unsafe extern "C-unwind" fn() = std::mem::transmute(is_handling as extern "C-unwind" fn(&AnyObject, Sel) -> Bool);
            // BOOL is `bool` on arm64 ("B"), a signed char elsewhere ("c").
            let (is_types, set_types) = if cfg!(target_arch = "aarch64") { (c"B@:", c"v@:B") } else { (c"c@:", c"v@:c") };
            objc2::ffi::class_addMethod(class, sel!(isHandlingSendEvent), imp_is, is_types.as_ptr());
            let imp_set: unsafe extern "C-unwind" fn() = std::mem::transmute(set_handling as extern "C-unwind" fn(&AnyObject, Sel, Bool));
            objc2::ffi::class_addMethod(class, sel!(setHandlingSendEvent:), imp_set, set_types.as_ptr());
            let imp_send: unsafe extern "C-unwind" fn() = std::mem::transmute(send_event as extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject));
            objc2::ffi::class_addMethod(class, sel!(sendEvent:), imp_send, c"v@:@".as_ptr());
            for name in [c"CrAppProtocol", c"CrAppControlProtocol", c"CefAppProtocol"] {
                if let Some(p) = AnyProtocol::get(name) {
                    objc2::ffi::class_addProtocol(class, p as *const AnyProtocol as *mut _);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{path_of, with_ipc};

    #[test]
    fn page_paths_drop_the_query() {
        assert_eq!(path_of("cosmo://localhost/canvas.html"), "/canvas.html");
        assert_eq!(path_of("cosmo://localhost/screens/a%20b.html?x=1#y"), "/screens/a%20b.html");
        assert_eq!(path_of("cosmo://localhost"), "/");
    }

    #[test]
    fn the_ipc_script_goes_into_the_head() {
        let out = String::from_utf8(with_ipc(b"<!DOCTYPE html><html><head><title>x</title></head></html>".to_vec())).unwrap();
        assert!(out.starts_with("<!DOCTYPE html><html><head><script>(function(){"));
        let out = String::from_utf8(with_ipc(b"<!doctype html><p>hi".to_vec())).unwrap();
        assert!(out.starts_with("<!doctype html><script>"));
        let out = String::from_utf8(with_ipc(b"<p>hi".to_vec())).unwrap();
        assert!(out.starts_with("<script>"));
    }
}
