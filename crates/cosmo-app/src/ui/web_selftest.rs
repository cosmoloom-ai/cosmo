//! Chromium and its sandbox checked for real, without the app's window: CI
//! starts the app with `COSMO_WEB_SELFTEST=<report file>`
//! (.github/workflows/ci.yml). A page drawn off-screen must run its script
//! (its title changes) and be painted, and the page's process must be in
//! Chromium's sandbox:
//! - Windows: at Untrusted integrity (the sandbox of CEF's bootstrap
//!   program, a package's `cosmo-desktop.exe`);
//! - Linux: in a PID namespace of its own, under a seccomp filter;
//! - macOS: started with `--seatbelt-client`.
//!
//! The report says what was found; the exit code is 0 only if all holds.
//! `COSMO_WEB_NO_SANDBOX` set: only the page is checked.

use super::web_engine;
use std::fmt::Write as _;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// The title the test page's script gives itself.
const TITLE: &str = "cosmo-selftest-ok";

/// Run the test inside the app's GPUI application (as Chromium runs in the
/// app: on macOS CEF needs GPUI's application object), write the report to
/// `report` and exit with its result.
pub fn run(report: std::path::PathBuf) -> ! {
    // Pages drawn off-screen: no window is needed.
    // SAFETY: called before any other thread starts.
    unsafe { std::env::set_var("COSMO_WEB_OSR", "1") };
    gpui_kit::application().run(move |cx| {
        // Outside the app's update: starting Chromium runs its loop.
        cx.spawn(async move |_| {
            let mut out = String::new();
            let ok = match check(&mut out) {
                Ok(()) => true,
                Err(e) => {
                    let _ = writeln!(out, "FAILED: {e:#}");
                    false
                }
            };
            // The report is the only output: a Windows package's program has
            // no console (packaging/web-selftest prints it).
            let _ = std::fs::write(&report, &out);
            std::process::exit(if ok { 0 } else { 1 });
        })
        .detach();
    });
    std::process::exit(1)
}

/// What the page's handlers saw.
#[derive(Default)]
struct Seen {
    titled: AtomicBool,
    paints: AtomicUsize,
}

fn check(out: &mut String) -> anyhow::Result<()> {
    web_engine::start()?;
    let want_sandbox = std::env::var_os("COSMO_WEB_NO_SANDBOX").is_none();
    writeln!(out, "sandbox: {}", if web_engine::sandboxed() { "on" } else { "off" })?;
    if want_sandbox && !web_engine::sandboxed() {
        anyhow::bail!("Chromium started without its sandbox");
    }
    let seen = Arc::new(Seen::default());
    let info = cef::WindowInfo::default().set_as_windowless(no_parent());
    let settings = cef::BrowserSettings { windowless_frame_rate: 30, background_color: 0xffff_ffff, ..Default::default() };
    let mut client = handlers::Probe::new(seen.clone());
    let url = format!("data:text/html,<p>Cosmo</p><script>document.title='{TITLE}'</script>");
    let browser = cef::browser_host_create_browser_sync(Some(&info), Some(&mut client), Some(&cef::CefString::from(url.as_str())), Some(&settings), None, None).ok_or_else(|| anyhow::anyhow!("Chromium could not make a page"))?;
    let until = Instant::now() + Duration::from_secs(90);
    while !(seen.titled.load(Ordering::SeqCst) && seen.paints.load(Ordering::SeqCst) > 0) {
        if Instant::now() > until {
            anyhow::bail!("the page did not run its script and paint in time (script ran: {}, paints: {})", seen.titled.load(Ordering::SeqCst), seen.paints.load(Ordering::SeqCst));
        }
        cef::do_message_loop_work();
        std::thread::sleep(Duration::from_millis(5));
    }
    writeln!(out, "page: its script ran, painted {} time(s)", seen.paints.load(Ordering::SeqCst))?;
    let found = processes::list();
    for p in &found {
        writeln!(out, "process: {p}")?;
    }
    let result = if want_sandbox { processes::sandboxed(&found) } else { Ok(()) };
    {
        use cef::{ImplBrowser, ImplBrowserHost};
        if let Some(host) = browser.host() {
            host.close_browser(1);
        }
        let until = Instant::now() + Duration::from_secs(2);
        while Instant::now() < until {
            cef::do_message_loop_work();
            std::thread::sleep(Duration::from_millis(5));
        }
    }
    result?;
    if want_sandbox {
        writeln!(out, "the page's process is in Chromium's sandbox")?;
    }
    Ok(())
}

fn no_parent() -> cef::sys::cef_window_handle_t {
    #[cfg(windows)]
    {
        cef::sys::HWND(std::ptr::null_mut())
    }
    #[cfg(target_os = "macos")]
    {
        std::ptr::null_mut()
    }
    #[cfg(target_os = "linux")]
    {
        0
    }
}

mod handlers {
    use super::{Seen, TITLE};
    use cef::*;
    use std::sync::Arc;
    use std::sync::atomic::Ordering;

    wrap_client! {
        pub struct Probe {
            seen: Arc<Seen>,
        }

        impl Client {
            fn display_handler(&self) -> Option<cef::DisplayHandler> {
                Some(Titles::new(self.seen.clone()))
            }

            fn render_handler(&self) -> Option<cef::RenderHandler> {
                Some(Paints::new(self.seen.clone()))
            }
        }
    }

    wrap_display_handler! {
        struct Titles {
            seen: Arc<Seen>,
        }

        impl DisplayHandler {
            fn on_title_change(&self, _browser: Option<&mut Browser>, title: Option<&CefString>) {
                if title.is_some_and(|t| t.to_string() == TITLE) {
                    self.seen.titled.store(true, Ordering::SeqCst);
                }
            }
        }
    }

    wrap_render_handler! {
        struct Paints {
            seen: Arc<Seen>,
        }

        impl RenderHandler {
            fn view_rect(&self, _browser: Option<&mut Browser>, rect: Option<&mut Rect>) {
                if let Some(rect) = rect {
                    *rect = Rect { x: 0, y: 0, width: 640, height: 480 };
                }
            }

            fn on_paint(
                &self,
                _browser: Option<&mut Browser>,
                _type_: PaintElementType,
                _dirty_rects: Option<&[Rect]>,
                buffer: *const u8,
                width: ::std::os::raw::c_int,
                height: ::std::os::raw::c_int,
            ) {
                if !buffer.is_null() && width > 0 && height > 0 {
                    self.seen.paints.fetch_add(1, Ordering::SeqCst);
                }
            }
        }
    }
}

/// Chromium's processes (this one's descendants) and whether they are in
/// its sandbox.
mod processes {
    /// One process as found: what it is and what says it is sandboxed.
    pub struct Found {
        pub pid: u32,
        /// Chromium's process type (`renderer`, `gpu-process`, …), where
        /// it can be read.
        pub kind: String,
        pub sandbox: String,
        pub sandboxed: bool,
    }

    impl std::fmt::Display for Found {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "{} {}: {}", self.pid, if self.kind.is_empty() { "?" } else { &self.kind }, self.sandbox)
        }
    }

    /// The page's processes are found and all in the sandbox. Windows
    /// gives no command lines here: there a process at Untrusted integrity
    /// must be among Chromium's (only a page's process runs that low).
    pub fn sandboxed(found: &[Found]) -> anyhow::Result<()> {
        if cfg!(windows) {
            if !found.iter().any(|p| p.sandboxed) {
                anyhow::bail!("none of Chromium's {} processes runs at Untrusted integrity (the page's sandbox)", found.len());
            }
            return Ok(());
        }
        let pages: Vec<&Found> = found.iter().filter(|p| p.kind == "renderer").collect();
        if pages.is_empty() {
            anyhow::bail!("no page process found among {} of Chromium's", found.len());
        }
        if let Some(p) = pages.iter().find(|p| !p.sandboxed) {
            anyhow::bail!("a page process is not in the sandbox: {p}");
        }
        Ok(())
    }

    /// `--type=<kind>` of a command line.
    #[cfg(not(windows))]
    fn kind_of(args: &str) -> String {
        args.split([' ', '\0']).find_map(|a| a.strip_prefix("--type=")).unwrap_or_default().to_string()
    }

    /// `all` (pid, parent pid, what else) narrowed to this process's
    /// descendants, in the order found.
    fn below<T>(all: Vec<(u32, u32, T)>) -> Vec<(u32, u32, T)> {
        let mut pids = vec![std::process::id()];
        let mut rest = all;
        let mut found = Vec::new();
        let mut i = 0;
        while i < pids.len() {
            let parent = pids[i];
            let (children, others): (Vec<_>, Vec<_>) = rest.into_iter().partition(|(_, ppid, _)| *ppid == parent);
            rest = others;
            for (pid, ppid, t) in children {
                pids.push(pid);
                found.push((pid, ppid, t));
            }
            i += 1;
        }
        found
    }

    /// The processes below this one (Linux: from `/proc`). A page's is in
    /// a PID namespace of its own (two ids: ours, its own) under a seccomp
    /// filter (mode 2). Page processes are forked from Chromium's zygote
    /// and keep its command line (`--type=zygote`): a zygote process with
    /// none below it is one, unless it comes from the zygote kept out of
    /// the sandbox (`--no-zygote-sandbox`, for the GPU and utilities).
    #[cfg(target_os = "linux")]
    pub fn list() -> Vec<Found> {
        let mut all = Vec::new();
        for e in std::fs::read_dir("/proc").into_iter().flatten().flatten() {
            let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            let Ok(status) = std::fs::read_to_string(e.path().join("status")) else { continue };
            let field = |name: &str| status.lines().find_map(|l| l.strip_prefix(name)).map(|v| v.trim().to_string()).unwrap_or_default();
            let ppid: u32 = field("PPid:").parse().unwrap_or(0);
            let args = std::fs::read(e.path().join("cmdline")).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
            all.push((pid, ppid, (field("NSpid:"), field("Seccomp:"), args)));
        }
        let found = below(all);
        let parents: std::collections::HashSet<u32> = found.iter().map(|(_, ppid, _)| *ppid).collect();
        found
            .into_iter()
            .map(|(pid, _, (nspid, seccomp, args))| {
                let own_ns = nspid.split_whitespace().count() > 1;
                let mut kind = kind_of(&args);
                let mut how = String::new();
                if kind == "zygote" && args.contains("--no-zygote-sandbox") {
                    how = "unsandboxed zygote's, ".into();
                } else if kind == "zygote" && !parents.contains(&pid) {
                    kind = "renderer".into();
                    how = "forked from the zygote, ".into();
                }
                Found { pid, kind, sandbox: format!("{how}pid namespace {}, seccomp mode {seccomp}", if own_ns { "own" } else { "shared" }), sandboxed: own_ns && seccomp == "2" }
            })
            .collect()
    }

    /// The processes below this one (macOS: from `ps`).
    #[cfg(target_os = "macos")]
    pub fn list() -> Vec<Found> {
        let out = std::process::Command::new("/bin/ps").args(["-axo", "pid=,ppid=,command="]).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default();
        let all = out
            .lines()
            .filter_map(|l| {
                let mut it = l.split_whitespace();
                let pid = it.next()?.parse().ok()?;
                let ppid = it.next()?.parse().ok()?;
                Some((pid, ppid, it.collect::<Vec<_>>().join(" ")))
            })
            // Not the `ps` this runs.
            .filter(|(_, _, args): &(u32, u32, String)| !args.starts_with("/bin/ps "))
            .collect();
        below(all)
            .into_iter()
            .map(|(pid, _, args)| {
                let seatbelt = args.contains("--seatbelt-client=");
                Found { pid, kind: kind_of(&args), sandbox: if seatbelt { "seatbelt client".into() } else { "no seatbelt".into() }, sandboxed: seatbelt }
            })
            .collect()
    }

    /// The processes below this one (Windows: a process snapshot), with
    /// the integrity level of each one's token.
    #[cfg(windows)]
    pub fn list() -> Vec<Found> {
        use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::Security::{GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TokenIntegrityLevel};
        use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
        use windows_sys::Win32::System::Threading::{OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};

        let mut all = Vec::new();
        // SAFETY: a process snapshot walked with a correctly sized entry,
        // then closed.
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE {
                return Vec::new();
            }
            let mut e: PROCESSENTRY32W = std::mem::zeroed();
            e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snap, &mut e) != 0;
            while more {
                let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                all.push((e.th32ProcessID, e.th32ParentProcessID, String::from_utf16_lossy(&e.szExeFile[..len])));
                more = Process32NextW(snap, &mut e) != 0;
            }
            CloseHandle(snap);
        }
        // The integrity level's RID (0 Untrusted, 0x1000 Low, 0x2000
        // Medium), or why it could not be read.
        let integrity = |pid: u32| -> Result<u32, String> {
            // SAFETY: handles opened here are closed here; the buffer is
            // sized as GetTokenInformation asks.
            unsafe {
                let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if process.is_null() {
                    return Err(format!("cannot open the process ({})", std::io::Error::last_os_error()));
                }
                let mut token: HANDLE = std::ptr::null_mut();
                let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token) != 0;
                CloseHandle(process);
                if !opened {
                    return Err(format!("cannot open its token ({})", std::io::Error::last_os_error()));
                }
                let mut size = 0u32;
                GetTokenInformation(token, TokenIntegrityLevel, std::ptr::null_mut(), 0, &mut size);
                let mut buf = vec![0u64; (size as usize).div_ceil(8).max(1)];
                let ok = GetTokenInformation(token, TokenIntegrityLevel, buf.as_mut_ptr().cast(), size, &mut size) != 0;
                CloseHandle(token);
                if !ok {
                    return Err(format!("cannot read its integrity level ({})", std::io::Error::last_os_error()));
                }
                let label = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
                let sid = label.Label.Sid;
                let count = *GetSidSubAuthorityCount(sid);
                Ok(*GetSidSubAuthority(sid, u32::from(count).saturating_sub(1)))
            }
        };
        below(all)
            .into_iter()
            .map(|(pid, _, exe)| {
                let (sandbox, sandboxed) = match integrity(pid) {
                    Ok(rid) => {
                        let name = match rid {
                            0 => "Untrusted",
                            0x1000 => "Low",
                            0x2000 => "Medium",
                            0x3000 => "High",
                            _ => "other",
                        };
                        (format!("{exe}, integrity {name} (0x{rid:x})"), rid == 0)
                    }
                    Err(e) => (format!("{exe}, {e}"), false),
                };
                Found { pid, kind: String::new(), sandbox, sandboxed }
            })
            .collect()
    }
}
