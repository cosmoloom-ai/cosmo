//! Cosmo desktop app: everything but the program's entry point, `main.rs`
//! ([`run`]).
//!
//! Settings live in the user's config folder; `COSMO_CONFIG_DIR=<dir>` keeps
//! them in another folder (a clean profile for tests and screenshots), and
//! in debug builds `COSMO_HOME_DIR=<dir>` stands for the user's home
//! (`cosmo_core::home`: the agents' own settings are read there).
//!
//! Release builds are a GUI program on Windows (no console window). Warnings
//! and panics go to `<config dir>/cosmo/cosmo.log` (stderr too, when there is
//! one).

// The test harness expands every `#[test]` of this (large) crate.
#![recursion_limit = "512"]

mod agents;
mod app;
mod assets;
mod automations;
mod computer_host;
mod control_api;
mod control_panes;
mod crash;
mod editor;
mod fonts;
mod held_keys;
mod i18n;
mod jsui;
mod keymap;
mod linux_gpu;
mod notices;
mod oneshot_sessions;
mod overlays;
mod pages;
mod palette;
mod pet;
mod plugin_host;
mod places;
mod prefs;
mod shell;
mod sound;
mod state;
mod status_bar;
mod tech_assets;
mod theme;
mod ui;
mod updater;
mod menus;
mod tips;

#[cfg(test)]
mod e2e_tests;

// In-app updates, What's new, onboarding and the window menu (`updater`,
// `overlays::onboarding`, `menus`).
actions!(cosmo, [RestartToUpdate, CheckForUpdates, ShowWhatsNew, ShowOnboarding, MinimizeWindow]);

use gpui_kit::*;

actions!(
    cosmo,
    [
        TogglePalette,
        ToggleTheme,
        OpenFolder,
        Quit,
        CloseWindow,
        NewTask,
        NewSession,
        NewWorktreeAction,
        NewTerminal,
        OpenSettings,
        ToggleInbox,
        ToggleChanges,
        NextAgent,
        PreviousAgent,
        ShowKeymap,
        ToggleNotifications,
        OpenNotificationTarget,
        ReloadConfig,
        ShowPorts,
        ToggleKeepAwake,
        QuitCompletely,
        StopAllAgents
    ]
);

/// Custom command keybinding: the n-th command of
/// `keybindings.json` (`cosmo_core::keybindings`).
#[derive(Clone, Debug, Default, PartialEq, Action)]
#[action(namespace = cosmo, no_json)]
pub struct RunCustomCommand(pub usize);

/// "Select Workspace 1–9" (`workspace.selectByIndex`, Mod+1..9): the
/// n-th open workspace of the sidebar (0-based).
#[derive(Clone, Debug, Default, PartialEq, Action)]
#[action(namespace = cosmo, no_json)]
pub struct SelectWorkspace(pub usize);

/// "Select Tab 1–9" (`tab.selectByIndex`: Alt+1..9, Ctrl+1..9 on
/// macOS): the n-th session of the workspace on screen, in sidebar order.
#[derive(Clone, Debug, Default, PartialEq, Action)]
#[action(namespace = cosmo, no_json)]
pub struct SelectSession(pub usize);

/// The folder the command line names: `~` is the home folder (a launcher
/// may pass it unexpanded) and a relative path is taken from the current
/// folder, so the workspace remembers where it is. Not a folder: nothing,
/// with a line in the log.
fn start_folder(arg: &str) -> Option<std::path::PathBuf> {
    if arg.starts_with('-') {
        return None;
    }
    let path = cosmo_core::term_settings::expand_home(arg);
    let path = std::path::absolute(&path).unwrap_or(path);
    if path.is_dir() {
        Some(path)
    } else {
        cosmo_core::store::log_warn(&format!("start: `{arg}` is not a folder; opening the last workspaces"));
        None
    }
}

/// What the UI toolkit reports (a renderer that cannot draw, a display
/// server that refuses a window) goes to `cosmo.log`: its warnings and
/// errors, each different message once; everything with `COSMO_LOG=debug`.
struct ToolkitLog {
    seen: std::sync::Mutex<std::collections::HashSet<String>>,
    debug: bool,
}

impl ToolkitLog {
    fn install() {
        let debug = cosmo_core::store::log_level() == cosmo_core::store::LogLevel::Debug;
        let me = Box::leak(Box::new(ToolkitLog { seen: Default::default(), debug }));
        if log::set_logger(me).is_ok() {
            log::set_max_level(if debug { log::LevelFilter::Debug } else { log::LevelFilter::Warn });
        }
    }
}

impl log::Log for ToolkitLog {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= log::Level::Warn || (self.debug && m.level() <= log::Level::Debug)
    }

    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        let msg = format!("{} {}: {}", r.level(), r.target(), r.args());
        // The toolkit asks for a font no one has on purpose (to learn the
        // fallback): not a problem, not for the log.
        if msg.contains("font-that-is-not-installed") {
            return;
        }
        if r.level() > log::Level::Warn {
            cosmo_core::store::log_debug(&msg);
            return;
        }
        // Once each, and not without end: a toolkit may warn every frame.
        let new = self.seen.lock().map(|mut s| s.len() < 500 && s.insert(msg.clone())).unwrap_or(false);
        if new {
            cosmo_core::store::log_warn(&msg);
        }
    }

    fn flush(&self) {}
}

/// The app: the program's `main`.
pub fn run() {
    // Opened by "Restart to update": wait until the version it replaced has
    // exited, so the two never run side by side (`update::relaunch`).
    cosmo_core::update::wait_for_previous();
    cosmo_core::perf::start_clock();
    // The background core (`cosmo_core::ptyd`): the app's own program
    // started by the app, with no window; it owns the agents' and
    // terminals' PTYs so they outlive the window.
    if std::env::args().nth(1).as_deref() == Some("--pty-daemon") {
        let dir = std::env::var_os("COSMO_PTYD_DIR").filter(|d| !d.is_empty()).map(std::path::PathBuf::from).unwrap_or_else(cosmo_core::ptyd::default_dir);
        if let Err(e) = cosmo_core::ptyd::server::run(&dir) {
            cosmo_core::store::log_warn(&format!("background core: {e:#}"));
            std::process::exit(1);
        }
        return;
    }
    // macOS/Linux launchers give a bare PATH: take the login shell's, so
    // agent CLIs (Homebrew, npm, nvm…) are found. Before any thread starts.
    cosmo_core::shells::import_login_shell_path();
    // X11 with only software Vulkan: draw with OpenGL (else the window
    // stays empty). Before any thread starts.
    linux_gpu::hide_software_vulkan();
    log_panics();
    ToolkitLog::install();
    gpui_kit::application().with_assets(assets::AppAssets).run(|cx| {
        cosmo_core::perf::mark_ui_thread();
        cosmo_core::perf::phase("app run");
        // The UI scripts' kept folder is checked meanwhile, off this thread.
        if !jsui::bundle::Source::from_env().is_dev() {
            jsui::bundle::keep();
        }
        gpui_kit::init(cx);
        fonts::register(cx);
        cosmo_core::config::secrets::warm();
        let config = cosmo_core::config::AppConfig::load();
        let initial = std::env::args().nth(1).and_then(|a| start_folder(&a));
        app::prefetch_start(&config, initial.clone());
        // Agents and terminals keep running in the background core when
        // the window closes (Settings › General).
        cosmo_core::term::set_background(config.keep_running_in_background, std::env::current_exe().ok());
        cosmo_core::term::warm_background();
        cosmo_core::shells::set_history(config.terminal_history);
        crate::i18n::apply(&config.locale);
        theme::apply(config.theme, None, cx);

        bind_keys(cx);
        // `Quit` from a pop-out window (the main window's view takes its
        // own): asked in the main window, as there.
        cx.on_action(|_: &Quit, cx| app::quit_anywhere(cx));
        // App-wide, not on the window's view: they run however the main
        // window went (`app::on_quit`), and closing it quits the app
        // (`app::window_closed`).
        cx.on_app_quit(|cx| {
            app::on_quit(cx);
            async {}
        })
        .detach();
        cx.on_window_closed(app::window_closed).detach();
        // MacOS menu bar (File, Edit, View, Window, Help).
        #[cfg(target_os = "macos")]
        cx.set_menus(menus::app_menus());

        let bounds = Bounds::centered(None, size(px(1440.), px(900.)), cx);
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            // The app draws its own strip and window controls (design v2).
            titlebar: Some(TitlebarOptions { title: Some("Cosmo".into()), appears_transparent: true, traffic_light_position: Some(point(px(14.), px(16.))) }),
            window_min_size: Some(size(px(1000.), px(680.))),
            app_id: Some("dev.cosmo.desktop".into()),
            ..Default::default()
        };
        cosmo_core::perf::phase("before window");
        gpui_kit::open_window(options, cx, move |window, cx| {
            // The window's renderer is made: what the app starts gets the
            // Vulkan drivers as the system lists them.
            linux_gpu::restore();
            // Window blur (Settings › Appearance).
            if prefs::UiPrefs::load().window_blur {
                theme::set_blur(true);
                window.set_background_appearance(theme::window_background(true));
            }
            let view = cx.new(|cx| app::CosmoApp::new(config, initial, window, cx));
            cosmo_core::perf::phase("app view built");
            window.on_next_frame(|_, _| cosmo_core::perf::phase("first frame"));
            window.focus(&view.read(cx).focus_handle.clone(), cx);
            view
        })
        .detach();
    });
}

/// Write every panic (message, place, thread and backtrace) to `cosmo.log`
/// before the default hook prints it; without a console that log is the only
/// trace.
fn log_panics() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let name = thread.name().unwrap_or("unnamed");
        let backtrace = std::backtrace::Backtrace::force_capture();
        cosmo_core::store::log_warn(&format!("panic in thread '{name}': {info}\nbacktrace:\n{backtrace}"));
        // Crash report: offered on the next start, kept local.
        crash::record(name, &info.to_string(), &backtrace.to_string());
        default(info);
    }));
}

/// The key bindings that were there before the app's own (components').
struct BaseKeys(Vec<KeyBinding>);

impl Global for BaseKeys {}

/// The app's shortcuts (also used by the headless UI tests). Called again
/// when `keybindings.json` changes (Settings › Shortcuts, `cosmo config
/// reload`): every binding is made anew.
pub(crate) fn bind_keys(cx: &mut App) {
    // The components' own keys (text fields, lists…) were bound before the
    // first call: kept aside then, and put back before ours each time.
    if let Some(base) = cx.try_global::<BaseKeys>().map(|b| b.0.clone()) {
        cx.clear_key_bindings();
        cx.bind_keys(base);
    } else {
        // First call: the UI script runtime's base layer binds its keys
        // here, with the components' (ours come after and win).
        jsui::init(cx);
        held_keys::init(cx);
        let base: Vec<KeyBinding> = cx.key_bindings().borrow().bindings().cloned().collect();
        cx.set_global(BaseKeys(base));
    }
    // `keybindings.json`, before the modules that bind their own entries.
    keymap::load();
    // Digit ranges: Mod+1..9 workspaces; sessions on Alt+1..9
    // (Ctrl+1..9 on macOS, where Mod is Cmd).
    const CMD: [&str; 9] = ["cmd-1", "cmd-2", "cmd-3", "cmd-4", "cmd-5", "cmd-6", "cmd-7", "cmd-8", "cmd-9"];
    const CTRL: [&str; 9] = ["ctrl-1", "ctrl-2", "ctrl-3", "ctrl-4", "ctrl-5", "ctrl-6", "ctrl-7", "ctrl-8", "ctrl-9"];
    const ALT: [&str; 9] = ["alt-1", "alt-2", "alt-3", "alt-4", "alt-5", "alt-6", "alt-7", "alt-8", "alt-9"];
    let (ws_keys, session_keys) = if cfg!(target_os = "macos") { (CMD, CTRL) } else { (CTRL, ALT) };
    for n in 0..9 {
        cx.bind_keys([KeyBinding::new(ws_keys[n], SelectWorkspace(n), None), KeyBinding::new(session_keys[n], SelectSession(n), None)]);
    }
    // Split terminal panes (keys), inside the Terminal place only.
    places::terminal::bind_keys(cx);
    // Tab groups (the Tabs place).
    places::tabs::bind_keys(cx);
    // Shift+Tab in a chat's message box: the agent's permission mode.
    agents::bind_keys(cx);
    // The Code place: Quick Open, Search in files, save, word wrap.
    editor::bind_keys(cx);
    // A terminal's own find and copy-mode keys, after the global ones they
    // shadow there (Ctrl+Shift+F is Search in files elsewhere).
    ui::terminal::bind_keys(cx);
    // The remappable shortcuts (`keymap`), last: a changed key wins.
    keymap::bind_all(cx);
}
