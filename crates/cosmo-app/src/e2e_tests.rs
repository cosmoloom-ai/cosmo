//! Headless end-to-end tests of the desktop app: the real `CosmoApp` in a
//! GPUI test window (no screen, no real mouse or keyboard), clicked and
//! typed into through GPUI's test support, running fake agents (small shell
//! scripts) in real terminals. No real agent CLI is ever started: every
//! agent command points at a script in the test's own temp folder.
//!
//! The tests share one process-wide agent registry (`term::kill_all` on
//! close), so they run one at a time.

use crate::app::CosmoApp;
use crate::state::AppState;
use cosmo_core::config::{AppConfig, ThemePref};
use cosmo_core::inbox::{InboxKind, InboxState};
use cosmo_core::orchestrator::{RunInfo, RunState};
use cosmo_core::providers::AgentKind;
use cosmo_core::session::{ChatItem, PermissionState};
use gpui_kit::{AppContext as _, Entity, Modifiers, TestAppContext, VisualTestContext};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, Once};
use std::time::{Duration, Instant};

static SERIAL: Mutex<()> = Mutex::new(());
static ENV: Once = Once::new();

fn exe(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

/// The folder with the built `cosmo` CLI (`None`: build it first).
fn cli_dir() -> Option<PathBuf> {
    let me = std::env::current_exe().ok()?;
    me.ancestors().find(|d| d.join(exe("cosmo")).is_file()).map(Path::to_path_buf)
}

thread_local! {
    /// The temp folders this test thread made, removed when its [`Serial`]
    /// guard drops (the test ends, also on a panic).
    static MADE: std::cell::RefCell<Vec<PathBuf>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Temp folders of these tests start with this (a sweep removes old ones a
/// crashed run left behind).
const TEMP_PREFIX: &str = "cosmo-ui-";

fn temp(prefix: &str) -> PathBuf {
    let d = std::env::temp_dir().join(cosmo_core::model::new_id(prefix));
    std::fs::create_dir_all(&d).unwrap();
    if prefix != "cosmo-ui-home" {
        MADE.with(|m| m.borrow_mut().push(d.clone()));
    }
    // Workspace paths are canonical (and short on Windows).
    let d = d.canonicalize().unwrap();
    PathBuf::from(d.to_string_lossy().trim_start_matches(r"\\?\"))
}

/// Holds the one-test-at-a-time lock; on drop removes the temp folders the
/// test made, so runs leave nothing behind in the system temp folder.
struct Serial {
    _lock: MutexGuard<'static, ()>,
}

impl Drop for Serial {
    fn drop(&mut self) {
        for d in MADE.with(|m| std::mem::take(&mut *m.borrow_mut())) {
            remove_tree(&d);
        }
    }
}

/// Remove a folder, retrying a moment while a just-stopped process (a fake
/// agent, git) still holds a file in it on Windows.
fn remove_tree(d: &Path) {
    for _ in 0..20 {
        if std::fs::remove_dir_all(d).is_ok() || !d.exists() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Remove test folders older than an hour (left by a run that was killed).
fn sweep_old_temp() {
    let Ok(rd) = std::fs::read_dir(std::env::temp_dir()) else { return };
    for e in rd.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > Duration::from_secs(3600));
        if old && e.file_name().to_string_lossy().starts_with(TEMP_PREFIX) && e.path().is_dir() {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// Variables that move an agent's own folders: the tests' agents read
/// theirs under the tests' home instead.
const AGENT_FOLDER_VARS: [&str; 11] =
    ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "COPILOT_HOME", "CURSOR_CONFIG_DIR", "FACTORY_HOME_OVERRIDE", "GROK_HOME", "GROK_CONFIG_DIR", "PI_CODING_AGENT_DIR", "KIMI_CODE_HOME"];

/// One test at a time, with the app's settings, the home folder, Claude's
/// and Codex's folders and the CLI location pointed at temp folders.
/// `None` when the CLI is not built.
fn setup() -> Option<Serial> {
    let guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    // Blocking work on the thread that draws is recorded (`COSMO_PERF_TRACE`).
    cosmo_core::perf::mark_ui_thread();
    let cli = cli_dir()?;
    ENV.call_once(|| {
        sweep_old_temp();
        let home = temp("cosmo-ui-home");
        // SAFETY: set once, under the lock, before any test spawns a process.
        unsafe {
            std::env::set_var("COSMO_CONFIG_DIR", home.join("config"));
            std::env::set_var("CLAUDE_CONFIG_DIR", home.join("claude"));
            std::env::set_var("CODEX_HOME", home.join("codex"));
            // Nothing under the user's home is read (agents' MCP servers,
            // skills, sign-in files, transcripts, ~/.ssh): on Windows the
            // home comes from the system, so `HOME` alone would not move it.
            std::fs::create_dir_all(home.join("home")).unwrap();
            std::env::set_var(cosmo_core::home::VAR, home.join("home"));
            for k in AGENT_FOLDER_VARS {
                std::env::remove_var(k);
            }
            std::env::set_var("COSMO_CLI_DIR", &cli);
            // Opening a picker must not ask real agent CLIs for their models.
            std::env::set_var("COSMO_NO_MODEL_LISTING", "1");
            for k in ["COSMO_START_PAGE", "COSMO_START_OVERLAY", "COSMO_START_RUN", "COSMO_START_VIEW", "COSMO_START_CODE"] {
                std::env::remove_var(k);
            }
        }
    });
    Some(Serial { _lock: guard })
}

/// The test's own git (setup): asked for, as the user would, so it runs
/// in a workspace not trusted too.
fn git(dir: &Path, args: &[&str]) -> String {
    cosmo_core::git::user_asked(|| cosmo_core::process::run("git", args, dir)).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
}

/// A small repository with one commit on `main`, trusted (as "Trust"
/// in the app does): Cosmo reads its git by itself. [`untrusted_repo`]
/// for one that is not.
fn repo() -> PathBuf {
    let root = untrusted_repo();
    cosmo_core::config::workspace_trust::set_trusted(&root, true).unwrap();
    root
}

/// [`repo`], not trusted: Cosmo runs no git there by itself.
fn untrusted_repo() -> PathBuf {
    let root = temp("cosmo-ui-repo");
    git(&root, &["init", "-q", "-b", "main"]);
    git(&root, &["config", "user.email", "t@example.com"]);
    git(&root, &["config", "user.name", "T"]);
    std::fs::write(root.join("main.rs"), "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "init"]);
    root
}

/// The fake agent: records its arguments and folder, starts like Claude
/// (its SessionStart hook names a transcript), acts on tags in its
/// brief (`[perm]` a held permission request through `cosmo hook claude`,
/// `[ask]` a question, `[child]` a long-lived grandchild, `[exit]` exit
/// after reporting), reports with `cosmo done`, then reads typed lines.
fn fake_agent(dir: &Path) -> PathBuf {
    if cfg!(windows) {
        let gc = dir.join("gc-fake.exe");
        std::fs::copy(cli_dir().unwrap().join("cosmo.exe"), &gc).unwrap();
        let script = dir.join("fake-claude.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n\
setlocal EnableDelayedExpansion\r\n\
if \"%~1\"==\"-p\" goto oneshot\r\n\
if \"%COSMO_RUN_ID%\"==\"\" exit /b 0\r\n\
set \"RUNS=%COSMO_WORKSPACE%\\.cosmo\\runs\"\r\n\
set \"BRIEF=!RUNS!\\%COSMO_RUN_ID%.prompt.md\"\r\n\
echo FAKE AGENT %COSMO_RUN_ID%\r\n\
echo %*>> \"!RUNS!\\%COSMO_RUN_ID%.args.txt\"\r\n\
echo %CD%>> \"!RUNS!\\%COSMO_RUN_ID%.cwd.txt\"\r\n\
set \"TX=!RUNS!\\%COSMO_RUN_ID%.transcript.jsonl\"\r\n\
type nul >> \"!TX!\"\r\n\
set \"TXJ=!TX:\\=/!\"\r\n\
echo {\"hook_event_name\":\"SessionStart\",\"source\":\"startup\",\"transcript_path\":\"!TXJ!\"}> \"!RUNS!\\%COSMO_RUN_ID%.start.json\"\r\n\
cosmo hook claude < \"!RUNS!\\%COSMO_RUN_ID%.start.json\" >nul\r\n\
findstr /C:\"[perm]\" \"!BRIEF!\" >nul 2>nul && call :perm\r\n\
findstr /C:\"[ask]\" \"!BRIEF!\" >nul 2>nul && cosmo ask --wait --timeout 60 \"Pick a database?\"\r\n\
findstr /C:\"[child]\" \"!BRIEF!\" >nul 2>nul && \"%~dp0gc-fake.exe\" wait --timeout 300\r\n\
cosmo done \"fake finished\"\r\n\
findstr /C:\"[exit]\" \"!BRIEF!\" >nul 2>nul && exit /b 0\r\n\
:loop\r\n\
set \"LINE=\"\r\n\
set /p LINE=\r\n\
if not defined LINE goto loop\r\n\
echo !LINE!>> \"!RUNS!\\%COSMO_RUN_ID%.typed.txt\"\r\n\
echo got !LINE!\r\n\
cosmo done \"follow-up done\"\r\n\
goto loop\r\n\
:perm\r\n\
echo {\"hook_event_name\":\"PermissionRequest\",\"session_id\":\"s-1\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"rm -rf build\"}}> \"!RUNS!\\%COSMO_RUN_ID%.perm.json\"\r\n\
cosmo hook claude < \"!RUNS!\\%COSMO_RUN_ID%.perm.json\" > \"!RUNS!\\%COSMO_RUN_ID%.decision.json\"\r\n\
exit /b 0\r\n\
:oneshot\r\n\
findstr \"^\" > \"%~dp0prompt.txt\"\r\n\
findstr /B /C:\"A user wants\" \"%~dp0prompt.txt\" >nul && (type \"%~dp0questions.json\" & exit /b 0)\r\n\
findstr /B /C:\"Write the intent\" \"%~dp0prompt.txt\" >nul && (type \"%~dp0intent.md\" & exit /b 0)\r\n\
findstr /B /C:\"You are a requirements engineer\" \"%~dp0prompt.txt\" >nul && (type \"%~dp0reqs.json\" & exit /b 0)\r\n\
findstr /B /C:\"You are a tech lead\" \"%~dp0prompt.txt\" >nul && (type \"%~dp0tasks.json\" & exit /b 0)\r\n\
echo []\r\n",
        )
        .unwrap();
        script
    } else {
        let gc = dir.join("gc-fake");
        std::fs::copy(cli_dir().unwrap().join("cosmo"), &gc).unwrap();
        let script = dir.join("fake-claude.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
D=\"$(dirname \"$0\")\"\n\
if [ \"$1\" = \"-p\" ]; then\n\
  cat > \"$D/prompt.txt\"\n\
  if grep -q '^A user wants' \"$D/prompt.txt\"; then cat \"$D/questions.json\"\n\
  elif grep -q '^Write the intent' \"$D/prompt.txt\"; then cat \"$D/intent.md\"\n\
  elif grep -q '^You are a requirements engineer' \"$D/prompt.txt\"; then cat \"$D/reqs.json\"\n\
  elif grep -q '^You are a tech lead' \"$D/prompt.txt\"; then cat \"$D/tasks.json\"\n\
  else echo '[]'; fi\n\
  exit 0\n\
fi\n\
[ -n \"$COSMO_RUN_ID\" ] || exit 0\n\
RUNS=\"$COSMO_WORKSPACE/.cosmo/runs\"\n\
BRIEF=\"$RUNS/$COSMO_RUN_ID.prompt.md\"\n\
echo FAKE AGENT $COSMO_RUN_ID\n\
echo \"$@\" >> \"$RUNS/$COSMO_RUN_ID.args.txt\"\n\
pwd >> \"$RUNS/$COSMO_RUN_ID.cwd.txt\"\n\
TX=\"$RUNS/$COSMO_RUN_ID.transcript.jsonl\"\n\
: >> \"$TX\"\n\
printf '{\"hook_event_name\":\"SessionStart\",\"source\":\"startup\",\"transcript_path\":\"%s\"}' \"$TX\" > \"$RUNS/$COSMO_RUN_ID.start.json\"\n\
cosmo hook claude < \"$RUNS/$COSMO_RUN_ID.start.json\" > /dev/null\n\
if grep -qF '[perm]' \"$BRIEF\"; then\n\
  echo '{\"hook_event_name\":\"PermissionRequest\",\"session_id\":\"s-1\",\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"rm -rf build\"}}' > \"$RUNS/$COSMO_RUN_ID.perm.json\"\n\
  cosmo hook claude < \"$RUNS/$COSMO_RUN_ID.perm.json\" > \"$RUNS/$COSMO_RUN_ID.decision.json\"\n\
fi\n\
grep -qF '[ask]' \"$BRIEF\" && cosmo ask --wait --timeout 60 \"Pick a database?\"\n\
grep -qF '[child]' \"$BRIEF\" && \"$(dirname \"$0\")/gc-fake\" wait --timeout 300\n\
cosmo done \"fake finished\"\n\
grep -qF '[exit]' \"$BRIEF\" && exit 0\n\
while IFS= read -r LINE; do\n\
  [ -z \"$LINE\" ] && continue\n\
  echo \"$LINE\" >> \"$RUNS/$COSMO_RUN_ID.typed.txt\"\n\
  echo \"got $LINE\"\n\
  cosmo done \"follow-up done\"\n\
done\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }
}

/// Settings whose every agent runs the fake script (nothing real can start).
fn config(script: &Path, worktrees: &Path) -> AppConfig {
    let mut c = AppConfig::default();
    for p in c.providers.iter_mut() {
        p.command = script.display().to_string();
    }
    c.default_agent = AgentKind::CLAUDE_CODE;
    c.default_agent_chosen = true;
    c.worktree_dir = Some(worktrees.to_path_buf());
    c.theme = ThemePref::Light;
    c.permission_hold_secs = 120;
    // Never write any agent's own settings from UI tests (core tests cover
    // trust on temp folders).
    c.trust_workspaces = false;
    c
}

/// The tests spell the app's shortcuts as on Linux and Windows (`ctrl-k`).
/// On macOS those are bound to Cmd (`Mod` in the keymap), so a Ctrl chord
/// that nothing binds becomes the Cmd chord that something does; a Ctrl
/// chord macOS binds itself (a session's Ctrl+1, a terminal's Ctrl+C)
/// stays as written.
fn platform_keys(keys: &str, cx: &gpui_kit::App) -> String {
    if !cfg!(target_os = "macos") {
        return keys.to_string();
    }
    let keymap = cx.key_bindings();
    let keymap = keymap.borrow();
    let bound = |mods: &Modifiers, key: &str| keymap.bindings().any(|b| b.keystrokes().len() == 1 && b.keystrokes()[0].modifiers() == mods && b.keystrokes()[0].key() == key);
    // The app's own `Mod` shortcuts, as Linux spells them: on macOS a text
    // field also binds some of these Ctrl chords (Ctrl+K cuts to the end of
    // the line), and the test means the app's shortcut.
    let app_mod: Vec<String> = crate::keymap::entries()
        .iter()
        .flat_map(crate::keymap::defaults)
        .filter(|c| c.primary)
        .map(|c| c.to_gpui(false))
        .collect();
    keys.split(' ')
        .map(|k| {
            let Ok(stroke) = gpui_kit::Keystroke::parse(Box::leak(k.to_string().into_boxed_str())) else { return k.to_string() };
            if !stroke.modifiers.control || stroke.modifiers.platform {
                return k.to_string();
            }
            let cmd = Modifiers { control: false, platform: true, ..stroke.modifiers };
            if app_mod.iter().any(|m| m == k) || (!bound(&stroke.modifiers, &stroke.key) && bound(&cmd, &stroke.key)) { k.replacen("ctrl-", "cmd-", 1) } else { k.to_string() }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

struct Ui {
    cx: VisualTestContext,
    app: Entity<CosmoApp>,
}

impl Ui {
    /// Start the app on `root` alone (workspaces a previous test left
    /// open are forgotten first).
    fn open(config: AppConfig, root: &Path) -> Ui {
        let mut prefs = crate::prefs::UiPrefs::load();
        prefs.open_workspaces = Some(vec![]);
        prefs.active_workspace = None;
        prefs.save();
        Ui::launch(config, Some(root))
    }

    /// Start the app as a plain launch does: the workspaces open last time
    /// come back.
    fn restart(config: AppConfig) -> Ui {
        Ui::launch(config, None)
    }

    fn launch(config: AppConfig, root: Option<&Path>) -> Ui {
        let cx = TestAppContext::single();
        cx.update(|cx| {
            gpui_kit::init(cx);
            crate::fonts::register(cx);
            crate::theme::apply(ThemePref::Light, None, cx);
            crate::bind_keys(cx);
        });
        let root = root.map(Path::to_path_buf);
        let slot: std::rc::Rc<std::cell::RefCell<Option<Entity<CosmoApp>>>> = Default::default();
        let s2 = slot.clone();
        let mut cx = cx;
        let window = cx.add_window(move |window, cx| {
            let view = cx.new(|cx| CosmoApp::new(config, root, window, cx));
            let focus = view.read(cx).focus_handle.clone();
            window.focus(&focus, cx);
            *s2.borrow_mut() = Some(view.clone());
            gpui_kit::base::Root::new(view, window, cx)
        });
        let app = slot.borrow_mut().take().expect("app view");
        let mut ui = Ui { cx: VisualTestContext::from_window(window.into(), &cx), app };
        ui.pump(300);
        ui
    }

    fn state(&mut self) -> Entity<AppState> {
        self.app.read_with(&self.cx, |a, _| a.state())
    }

    fn read<R>(&mut self, f: impl FnOnce(&AppState) -> R) -> R {
        let s = self.state();
        s.read_with(&self.cx, |s, _| f(s))
    }

    fn runs(&mut self) -> Vec<RunInfo> {
        self.read(|s| s.runs.clone())
    }

    /// Let real time pass for the agents' threads and the test clock for
    /// the app's timers (its 400 ms tick).
    fn pump(&mut self, ms: u64) {
        let steps = (ms / 50).max(1);
        for _ in 0..steps {
            std::thread::sleep(Duration::from_millis(50));
            self.cx.executor().advance_clock(Duration::from_millis(50));
            self.cx.run_until_parked();
        }
    }

    fn wait(&mut self, what: &str, secs: u64, mut done: impl FnMut(&mut Ui) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(secs);
        loop {
            self.pump(200);
            if done(self) {
                return;
            }
            if Instant::now() > deadline {
                let runs = self.runs();
                let logs: Vec<String> = runs.iter().map(|r| format!("{} {:?} {:?}\n{}", r.id, r.state, r.branch, self.log(&r.id))).collect();
                panic!("timed out waiting for {what}\n{}", logs.join("\n---\n"));
            }
        }
    }

    /// The latest run with this title (start times are in whole seconds).
    fn titled(&mut self, title: &str) -> Option<RunInfo> {
        self.runs().into_iter().find(|r| r.title == title)
    }

    fn log(&mut self, run: &str) -> String {
        self.read(|s| s.orch.as_ref().map(|o| o.log(run).join("\n")).unwrap_or_default())
    }

    fn bounds(&mut self, selector: &str) -> Option<gpui_kit::Bounds<gpui_kit::Pixels>> {
        // Draw the current state, then look the element up.
        self.frame();
        let key: &'static str = Box::leak(selector.to_string().into_boxed_str());
        self.cx.debug_bounds(key)
    }

    fn click(&mut self, selector: &str) {
        let b = self.bounds(selector).unwrap_or_else(|| panic!("no element `{selector}` on screen"));
        self.cx.simulate_click(b.center(), Modifiers::none());
        self.frame();
    }

    /// Click the first line of a text field (its wrapper may be taller).
    fn click_text(&mut self, selector: &str) {
        self.click_at(selector, 24., 10.);
    }

    fn click_at(&mut self, selector: &str, x: f32, y: f32) {
        let b = self.bounds(selector).unwrap_or_else(|| panic!("no element `{selector}` on screen"));
        let at = gpui_kit::point(b.origin.x + gpui_kit::px(x), b.origin.y + gpui_kit::px(y));
        self.cx.simulate_click(at, Modifiers::none());
        self.frame();
    }

    /// Run pending work and draw a frame (focus moved by a click takes
    /// effect: the focused field registers its text input when drawn).
    fn frame(&mut self) {
        self.cx.run_until_parked();
        self.cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
    }

    fn type_text(&mut self, text: &str) {
        self.frame();
        // Each key is let go after it is pressed (`held_keys`): "oo" is
        // two presses, not a held key.
        let mut buf = [0u8; 4];
        for c in text.chars() {
            crate::held_keys::release_all();
            self.cx.simulate_input(c.encode_utf8(&mut buf));
        }
        crate::held_keys::release_all();
        self.cx.run_until_parked();
    }

    fn keys(&mut self, keys: &str) {
        let keys = self.cx.update(|_, cx| platform_keys(keys, cx));
        // Each key is let go after it is pressed (`held_keys`).
        for stroke in keys.split_whitespace() {
            crate::held_keys::release_all();
            self.cx.simulate_keystrokes(stroke);
        }
        crate::held_keys::release_all();
        self.cx.run_until_parked();
    }

    /// `key` held down: pressed, then repeated `repeats` times as the
    /// system repeats a held key (no release between, each marked held),
    /// then let go.
    fn hold(&mut self, key: &str, repeats: usize) {
        let key = self.cx.update(|_, cx| platform_keys(key, cx));
        let os = self.cx.update(|_, cx| cx.platform_info().os);
        let keystroke = gpui_kit::Keystroke::parse_with_os(&key, os).unwrap();
        crate::held_keys::release_all();
        self.cx.simulate_keystrokes(&key);
        for _ in 0..repeats {
            self.pump(30);
            self.cx.simulate_event(gpui_kit::KeyDownEvent { keystroke: keystroke.clone(), is_held: true, prefer_character_input: false });
        }
        crate::held_keys::release_all();
        self.cx.run_until_parked();
    }

    /// `key` pressed twice with no release heard between, each press new
    /// (macOS sends no release for a key pressed with ⌘).
    fn press_twice_unreleased(&mut self, key: &str) {
        let key = self.cx.update(|_, cx| platform_keys(key, cx));
        crate::held_keys::release_all();
        self.cx.simulate_keystrokes(&key);
        self.pump(100);
        self.cx.simulate_keystrokes(&key);
        crate::held_keys::release_all();
        self.cx.run_until_parked();
    }

    fn chat(&mut self, run: &str) -> Vec<ChatItem> {
        self.read(|s| s.orch.as_ref().and_then(|o| o.chat(run)).map(|c| c.entries.iter().map(|e| e.item.clone()).collect()).unwrap_or_default())
    }

    /// Index of the first chat item matching `f` (the card ids carry it).
    fn chat_ix(&mut self, run: &str, f: impl Fn(&ChatItem) -> bool) -> Option<usize> {
        self.chat(run).iter().position(f)
    }

    fn inbox(&mut self) -> Vec<cosmo_core::inbox::InboxItem> {
        let ws = self.read(|s| s.ws.clone()).expect("workspace");
        cosmo_core::inbox::load(&ws.store)
    }

    /// Close the window as the user does; while agents or terminals run the
    /// app asks first ("Quit Cosmo?"), and this answers "Stop and quit".
    fn close(mut self) -> bool {
        let closed = self.cx.simulate_close();
        self.cx.run_until_parked();
        if closed {
            return true;
        }
        let Some(ok) = self.bounds("confirm-ok") else { return false };
        // Not `click`: the window is gone afterwards, so no frame is drawn.
        self.cx.simulate_click(ok.center(), Modifiers::none());
        self.cx.run_until_parked();
        self.cx.windows().is_empty()
    }

    /// Start a task from the New task launcher: Ctrl+N, type, pick where, Enter.
    /// "Trust …?" (a git repository not trusted, just opened) is on
    /// screen: not now.
    fn decline_trust(&mut self) {
        self.wait("the trust question", 15, |ui| ui.bounds("confirm-ok").is_some());
        self.click("confirm-cancel");
    }

    fn new_task(&mut self, text: &str, worktree: bool) {
        self.keys("ctrl-n");
        self.type_text(text);
        self.click(if worktree { "pl-wt" } else { "pl-main" });
        self.click("la-start");
        self.pump(200);
    }
}

/// Whether `args` (an agent's recorded arguments) carries `text`: in the
/// arguments themselves or in a message file they point to. On Windows a
/// batch-file agent gets the user's text through `.cosmo/runs/<id>.message-*.md`.
fn carries(args: &str, text: &str) -> bool {
    if args.contains(text) {
        return true;
    }
    args.split("from the user at ").skip(1).any(|rest| {
        let path = rest.split(" and follow it.").next().unwrap_or_default().trim_matches('"');
        std::fs::read_to_string(path).is_ok_and(|t| t.contains(text))
    })
}

fn running(name: &str) -> bool {
    if cfg!(windows) {
        let out = cosmo_core::process::run("tasklist", &["/FI", &format!("IMAGENAME eq {name}"), "/FO", "CSV", "/NH"], &std::env::temp_dir()).unwrap_or_default();
        out.to_ascii_lowercase().contains(&name.to_ascii_lowercase())
    } else {
        let out = cosmo_core::process::run("ps", &["-eo", "args"], &std::env::temp_dir()).unwrap_or_default();
        out.lines().any(|l| l.contains(name))
    }
}

/// New task → agent → a new worktree: the branch is named after the task,
/// the folder is outside the repository; the same task title again gets a
/// unique branch; "Current branch" runs in the main checkout.
#[test]
fn launcher_runs_in_new_worktree_and_on_current_branch() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let wt_base = temp("cosmo-ui-wt");
    let mut ui = Ui::open(config(&fake_agent(&tools), &wt_base), &root);

    ui.new_task("Fix the login bug [exit]", true);
    ui.wait("the worktree run", 60, |ui| ui.runs().first().is_some_and(|r| r.branch.is_some() && r.state == RunState::Done));
    let r = ui.runs()[0].clone();
    assert_eq!(r.branch.as_deref(), Some("cosmo/fix-the-login-bug-exit"));
    assert!(!r.cwd.starts_with(&root), "worktree is outside the repository: {}", r.cwd.display());
    assert!(r.cwd.starts_with(&wt_base), "worktree under the configured folder: {}", r.cwd.display());
    let listed = git(&root, &["worktree", "list", "--porcelain"]);
    assert!(listed.contains("refs/heads/cosmo/fix-the-login-bug-exit"), "{listed}");
    let cwd = std::fs::read_to_string(root.join(format!(".cosmo/runs/{}.cwd.txt", r.id))).unwrap();
    assert!(Path::new(cwd.trim()).starts_with(&wt_base), "the agent ran in the worktree: {cwd}");

    // The same title again: a new, unique branch (no task id to reuse).
    ui.new_task("Fix the login bug [exit]", true);
    ui.wait("the second worktree run", 60, |ui| ui.runs().len() == 2 && ui.runs().iter().all(|r| r.state == RunState::Done));
    let branches: Vec<Option<String>> = ui.runs().iter().map(|r| r.branch.clone()).collect();
    assert!(branches.contains(&Some("cosmo/fix-the-login-bug-exit-2".into())), "{branches:?}");

    ui.new_task("Tidy the readme [exit]", false);
    ui.wait("the main-checkout run", 60, |ui| ui.titled("Tidy the readme [exit]").is_some_and(|r| r.state == RunState::Done));
    let r = ui.titled("Tidy the readme [exit]").unwrap();
    assert_eq!(r.branch.as_deref(), Some("main"));
    assert_eq!(r.cwd, root);
    assert!(ui.close());
}

/// A held permission request shows as a chat card and an Inbox approval;
/// "Stop all agents" (the Agents page's running group, Settings, the
/// command palette) asks first, stops every running agent and leaves Cosmo
/// open.
#[test]
fn stop_all_agents_keeps_the_app_open() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.new_task("First long job", false);
    ui.new_task("Second long job", false);
    ui.wait("two running agents", 60, |ui| ui.runs().iter().filter(|r| r.state.is_live()).count() == 2);
    let win = ui.cx.windows()[0];
    // Agents › Sessions: the button sits on the running group's header.
    ui.click("nav-agents");
    ui.click("hub-t-sessions");
    ui.wait("the Stop all agents button", 30, |ui| {
        ui.frame();
        ui.bounds("hub-stop-all").is_some()
    });
    ui.click("hub-stop-all");
    ui.cx.run_until_parked();
    ui.frame();
    assert!(ui.runs().iter().all(|r| r.state.is_live()), "nothing stops before the answer");
    ui.click("confirm-ok");
    ui.wait("every agent stopped", 30, |ui| ui.runs().iter().all(|r| r.state == RunState::Stopped));
    ui.frame();
    assert!(ui.cx.windows().contains(&win), "Cosmo stays open");
    assert!(ui.bounds("confirm-ok").is_none(), "the question closed");
    assert!(ui.close(), "with nothing running the window closes without asking");
}

/// A task left in progress when its agent stopped ("Stop all agents")
/// starts again from Plan › Tasks, which then shows its session.
#[test]
fn a_stopped_task_starts_again_from_the_plan() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.as_ref().unwrap().store.clone());
    let mut task = cosmo_core::tasks::Task::new("Long job", "Keep working");
    task.placement = cosmo_core::tasks::Placement::Main;
    let task = cosmo_core::tasks::add(&store, task).unwrap();

    let run = ui.state().update(&mut ui.cx, |s, _| s.orch.as_mut().unwrap().start_task(&task.id).unwrap());
    ui.wait("the task's agent", 60, |ui| ui.runs().iter().any(|r| r.id == run && r.state.is_live()));
    ui.cx.update(|w, cx| w.dispatch_action(Box::new(crate::StopAllAgents), cx));
    ui.cx.run_until_parked();
    ui.frame();
    ui.click("confirm-ok");
    ui.wait("the agent stopped", 30, |ui| ui.runs().iter().any(|r| r.id == run && r.state == RunState::Stopped));
    let status = cosmo_core::tasks::load(&store).into_iter().find(|t| t.id == task.id).unwrap().status;
    assert!(matches!(status, cosmo_core::tasks::TaskStatus::Doing | cosmo_core::tasks::TaskStatus::Review), "the task stays in progress: {status:?}");

    ui.state().update(&mut ui.cx, |s, _| s.place = crate::state::Place::Project(crate::state::ProjectView::Plan));
    ui.frame();
    ui.click("step-Tasks");
    ui.wait("the restart button", 30, |ui| {
        ui.frame();
        ui.bounds("restart-task-0").is_some()
    });
    assert!(ui.bounds("open-run-0").is_some(), "its session opens from the row");
    ui.click("restart-task-0");
    ui.wait("the agent again", 60, |ui| ui.runs().iter().any(|r| r.id == run && r.state.is_live()));
    assert_eq!(ui.read(|s| s.selected_run.clone()), Some(run.clone()), "its session shows");
    assert!(matches!(ui.read(|s| s.place), crate::state::Place::Agents));
    assert!(ui.close());
}

/// A default agent with no headless mode answers a one-shot job (task
/// generation, analysis, …) in a session: it reads the request file, writes
/// the answer file, and Cosmo returns that answer and stops the session.
#[cfg(unix)]
#[test]
fn an_agent_without_a_headless_mode_answers_in_a_session() {
    use std::os::unix::fs::PermissionsExt;
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    // Grok takes its first message as an argument and has no print mode.
    let script = tools.join("fake-grok");
    std::fs::write(
        &script,
        "#!/bin/sh\nfor a in \"$@\"; do case \"$a\" in Read*) msg=\"$a\";; esac; done\n\
req=$(printf '%s' \"$msg\" | sed -e 's/^Read //' -e 's/ and do what it asks.*//')\n\
ans=$(printf '%s' \"$msg\" | sed -e 's/.*answer to //' -e 's/ and change no other file.*//')\n\
grep -q 'Name three colours' \"$req\" && printf 'red, green, blue' > \"$ans\"\nsleep 120\n",
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let grok = AgentKind::from_id("grok").unwrap();
    let mut cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    cfg.provider_mut(grok).command = script.display().to_string();
    cfg.default_agent = grok;
    let settings = cfg.provider(grok);
    let mut ui = Ui::open(cfg, &root);

    let (tx, rx) = std::sync::mpsc::channel();
    let cwd = root.clone();
    std::thread::spawn(move || {
        let _ = tx.send(cosmo_core::providers::complete(&settings, "default", "Name three colours.", &cwd).map_err(|e| e.to_string()));
    });
    ui.wait("the session", 30, |ui| ui.runs().iter().any(|r| r.agent == grok));
    let run = ui.runs().into_iter().find(|r| r.agent == grok).unwrap();
    assert_eq!(run.title, "Cosmo request");
    let mut answer = None;
    ui.wait("the answer", 30, |_| {
        answer = answer.take().or_else(|| rx.try_recv().ok());
        answer.is_some()
    });
    assert_eq!(answer.unwrap().unwrap(), "red, green, blue");
    ui.wait("the session to stop", 30, |ui| ui.runs().iter().find(|r| r.id == run.id).is_some_and(|r| r.state == RunState::Stopped));
    let runs = root.join(".cosmo/runs");
    assert!(!std::fs::read_dir(&runs).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".answer.md")), "the job's files are gone");

    // Stopped before it answered: the job fails and says why.
    let settings = ui.read(|s| s.config.provider(grok));
    let (tx, rx) = std::sync::mpsc::channel();
    let cwd = root.clone();
    std::thread::spawn(move || {
        let _ = tx.send(cosmo_core::providers::complete(&settings, "default", "Something it never answers.", &cwd).map_err(|e| e.to_string()));
    });
    ui.wait("the second session", 30, |ui| ui.runs().iter().any(|r| r.agent == grok && r.state.is_live()));
    let second = ui.runs().into_iter().find(|r| r.agent == grok && r.state.is_live()).unwrap();
    ui.state().update(&mut ui.cx, |s, _| {
        s.orch_at(&root).unwrap().stop(&second.id);
    });
    let mut answer = None;
    ui.wait("the failure", 30, |_| {
        answer = answer.take().or_else(|| rx.try_recv().ok());
        answer.is_some()
    });
    assert_eq!(answer.unwrap().unwrap_err(), "The Grok session ended before it wrote the answer.");
    assert!(ui.close());
}

/// Allow once on the card answers the agent and clears the Inbox item, and
/// Deny in the Inbox drawer clears the card.
#[test]
fn permission_card_and_inbox_clear_together() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.new_task("Clean up [perm] [exit]", false);
    ui.wait("the permission card", 60, |ui| {
        let id = ui.runs().first().map(|r| r.id.clone()).unwrap_or_default();
        ui.chat_ix(&id, |i| matches!(i, ChatItem::PermissionRequest { state: PermissionState::Pending, .. })).is_some()
    });
    let run = ui.runs()[0].clone();
    assert_eq!(run.state, RunState::Waiting, "a permission request needs you");
    assert!(ui.read(|s| s.inbox_open) >= 1);
    let ix = ui.chat_ix(&run.id, |i| matches!(i, ChatItem::PermissionRequest { .. })).unwrap();
    ui.click(&format!("allow-{ix}"));
    ui.wait("the run to finish", 60, |ui| ui.runs()[0].state == RunState::Done);
    let decision = std::fs::read_to_string(root.join(format!(".cosmo/runs/{}.decision.json", run.id))).unwrap();
    assert!(decision.contains("\"allow\""), "the hook got Allow: {decision}");
    let item = ui.inbox().into_iter().find(|i| i.kind == InboxKind::Approval).unwrap();
    assert_eq!(item.state, InboxState::Answered, "the Inbox item cleared with the card");
    assert!(matches!(ui.chat(&run.id)[ix], ChatItem::PermissionRequest { state: PermissionState::Allowed, .. }));

    // Deny from the Inbox drawer.
    ui.new_task("Again [perm] [exit]", false);
    ui.wait("the second approval", 60, |ui| ui.inbox().iter().any(|i| i.kind == InboxKind::Approval && i.state == InboxState::Open));
    let item = ui.inbox().into_iter().find(|i| i.kind == InboxKind::Approval && i.state == InboxState::Open).unwrap();
    ui.keys("ctrl-i");
    ui.click(&format!("id-{}", item.id));
    ui.wait("the second run to finish", 60, |ui| ui.titled("Again [perm] [exit]").is_some_and(|r| r.state == RunState::Done));
    let run2 = ui.titled("Again [perm] [exit]").unwrap();
    let decision = std::fs::read_to_string(root.join(format!(".cosmo/runs/{}.decision.json", run2.id))).unwrap();
    assert!(decision.contains("\"deny\""), "the hook got Deny: {decision}");
    assert!(ui.chat(&run2.id).iter().any(|i| matches!(i, ChatItem::PermissionRequest { state: PermissionState::Denied, .. })), "the card shows Denied");
    assert!(ui.close());
}

/// `cosmo ask` waits for the user: answered once from the Inbox drawer (a
/// typed reply) and once from the chat card (typed into the composer).
#[test]
fn question_answered_from_inbox_and_from_chat() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.new_task("Choose a database [ask] [exit]", false);
    ui.wait("the question", 60, |ui| ui.inbox().iter().any(|i| i.kind == InboxKind::Question && i.state == InboxState::Open));
    assert_eq!(ui.runs()[0].state, RunState::Waiting, "a question needs you");
    ui.keys("ctrl-i");
    // The drawer's reply field takes the answer (Enter sends).
    let q = ui.inbox().into_iter().find(|i| i.kind == InboxKind::Question).unwrap();
    ui.click_text(&format!("iq-{}", q.id));
    ui.type_text("Postgres");
    ui.keys("enter");
    ui.wait("the run to finish", 60, |ui| ui.runs()[0].state == RunState::Done);
    let run = ui.runs()[0].clone();
    assert!(ui.log(&run.id).contains("Postgres"), "the agent got the answer:\n{}", ui.log(&run.id));
    assert!(ui.chat(&run.id).iter().any(|i| matches!(i, ChatItem::Ask { state: PermissionState::Answered, .. })), "the chat card settled too");
    ui.keys("ctrl-i");

    ui.new_task("Choose again [ask] [exit]", false);
    ui.wait("the second question", 60, |ui| ui.inbox().iter().any(|i| i.kind == InboxKind::Question && i.state == InboxState::Open));
    let q = ui.inbox().into_iter().find(|i| i.kind == InboxKind::Question && i.state == InboxState::Open).unwrap();
    // The composer answers the session's open question.
    let run = ui.titled("Choose again [ask] [exit]").unwrap().id;
    assert!(ui.chat(&run).iter().any(|i| matches!(i, ChatItem::Ask { state: PermissionState::Pending, .. })), "the question is a card in the chat");
    ui.click_text("composer");
    ui.type_text("SQLite");
    ui.click("send");
    ui.wait("the second run to finish", 60, |ui| ui.titled("Choose again [ask] [exit]").is_some_and(|r| r.state == RunState::Done));
    let item = ui.inbox().into_iter().find(|i| i.id == q.id).unwrap();
    assert_eq!(item.state, InboxState::Answered, "the Inbox item cleared with the chat answer");
    assert_eq!(item.reply.as_deref(), Some("SQLite"));
    assert!(ui.log(&run).contains("SQLite"), "the agent got the answer:
{}", ui.log(&run));
    assert!(ui.close());
}

/// Stop ends the agent and its grandchildren; closing the window ends every
/// agent; reopening restores the sessions, and a follow-up to a finished
/// one resumes it.
#[test]
fn stop_close_reopen_and_follow_up() {
    let Some(_g) = setup() else { return };
    // Not trusted: sessions do not start again by themselves on reopening.
    let root = untrusted_repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let gc = exe("gc-fake");
    let mut ui = Ui::open(cfg.clone(), &root);
    ui.decline_trust();

    ui.new_task("Long job [child]", false);
    ui.wait("the grandchild", 60, |_| running(&gc));
    ui.click("s-stop");
    let deadline = Instant::now() + Duration::from_secs(15);
    while running(&gc) {
        assert!(Instant::now() < deadline, "the grandchild outlived Stop");
        ui.pump(200);
    }
    assert_eq!(ui.runs()[0].state, RunState::Stopped);

    // A live agent and a finished one, then close the window.
    ui.new_task("Quick job [exit]", false);
    ui.wait("the quick run", 60, |ui| ui.titled("Quick job [exit]").is_some_and(|r| r.state == RunState::Done));
    let finished = ui.titled("Quick job [exit]").unwrap().id;
    ui.new_task("Another long job [child]", false);
    ui.wait("the second grandchild", 60, |_| running(&gc));
    assert!(ui.close(), "the window closes");
    let deadline = Instant::now() + Duration::from_secs(15);
    while running(&gc) {
        assert!(Instant::now() < deadline, "an agent outlived the app window");
        std::thread::sleep(Duration::from_millis(200));
    }

    // Reopen: all three sessions are back, none running.
    let mut ui = Ui::open(cfg, &root);
    ui.decline_trust();
    ui.pump(500);
    let runs = ui.runs();
    assert_eq!(runs.len(), 3, "{runs:?}");
    assert!(runs.iter().all(|r| !r.state.is_live()), "{runs:?}");
    assert_eq!(runs.iter().find(|r| r.id == finished).unwrap().state, RunState::Done);

    // Follow-up to the finished session through the composer.
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, _| s.selected_run = Some(finished.clone())));
    ui.pump(200);
    ui.click_text("composer");
    ui.type_text("one more thing");
    ui.keys("enter");
    ui.wait("the follow-up", 60, |_| {
        std::fs::read_to_string(root.join(format!(".cosmo/runs/{finished}.args.txt"))).is_ok_and(|a| a.lines().count() >= 2)
    });
    let args = std::fs::read_to_string(root.join(format!(".cosmo/runs/{finished}.args.txt"))).unwrap();
    let second = args.lines().nth(1).unwrap();
    assert!(second.contains("--resume") && carries(second, "one more thing"), "{second}");
    ui.wait("the follow-up to finish", 60, |ui| ui.runs().iter().find(|r| r.id == finished).is_some_and(|r| r.state == RunState::Done));
    assert!(ui.close());
}

/// A damaged `.cosmo/tasks.json` never stops the app: it opens, keeps the
/// file as `tasks.json.corrupt-*` and shows no error.
#[test]
fn corrupt_tasks_file_is_kept_aside_without_a_popup() {
    let Some(_g) = setup() else { return };
    let root = repo();
    std::fs::create_dir_all(root.join(".cosmo")).unwrap();
    std::fs::write(root.join(".cosmo/tasks.json"), "[{\"id\": \"t-1\", \"title\": ").unwrap();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        s.place = crate::state::Place::Project(crate::state::ProjectView::Plan);
        cx.notify();
    }));
    ui.pump(1000);
    assert!(ui.read(|s| s.ws.is_some()), "the workspace opened");
    assert!(ui.read(|s| s.toast.as_ref().is_none_or(|(_, err)| !err)), "no error shown");
    let kept: Vec<String> = std::fs::read_dir(root.join(".cosmo")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with("tasks.json.corrupt-")).collect();
    assert_eq!(kept.len(), 1, "the damaged file is kept aside");
    assert!(ui.close());
}

/// The design flow with a fake one-shot agent, page by page: a new
/// project opens at the Manifest; the intent from a short interview,
/// requirements from the intent, tasks from the requirements (each traced
/// to its requirement); a requirement links to its task on the Tasks page
/// and the task back to it. Nothing calls a real model.
#[test]
fn plan_intent_requirements_tasks_and_traceability() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let script = fake_agent(&tools);
    std::fs::write(tools.join("questions.json"), r#"[{"question":"Who uses it?","suggestion":"Small teams"},{"question":"Where is data kept?","suggestion":"SQLite"}]"#).unwrap();
    std::fs::write(tools.join("intent.md"), "A todo app for small teams.\n\n- Data stays local\n").unwrap();
    std::fs::write(
        tools.join("reqs.json"),
        r#"[{"id":"R-001","kind":"functional","priority":"must","text":"The system shall let a user create a task.","acceptance":"It is listed"},{"id":"R-002","kind":"functional","priority":"must","text":"The system shall let a user mark a task done.","acceptance":"It is struck"},{"id":"R-003","kind":"non_functional","priority":"should","text":"The system shall keep data in SQLite.","acceptance":"No network"}]"#,
    )
    .unwrap();
    std::fs::write(
        tools.join("tasks.json"),
        r#"[{"title":"Set up storage","detail":"SQLite schema","requirements":["R-003"]},{"title":"Create tasks","detail":"Form and list","requirements":["R-001"]},{"title":"Complete tasks","detail":"Toggle done","requirements":["R-002"]}]"#,
    )
    .unwrap();
    let mut ui = Ui::open(config(&script, &temp("cosmo-ui-wt")), &root);
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.place = crate::state::Place::Project(crate::state::ProjectView::Plan);
            cx.notify();
        })
    });
    ui.pump(300);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;

    // A new project starts at the Manifest (the platform first); every
    // page is listed under Plan.
    assert!(ui.bounds("page-intent").is_none() && ui.bounds("plan-manifest").is_some(), "the Manifest page opens first");
    ui.click("plan-Intent");
    ui.click_text("intent-text");
    ui.type_text("A todo app");
    ui.click("ask-q");
    ui.wait("the interview questions", 30, |_| cosmo_core::pipeline::interview(&store).questions.len() == 2);
    ui.click("write-intent");
    ui.wait("the intent", 30, |_| cosmo_core::pipeline::intent(&store).contains("todo app for small teams"));
    assert!(cosmo_core::pipeline::interview(&store).questions.is_empty(), "the interview is cleared");
    ui.pump(300);
    // "Write requirements" at the intent's foot writes them and goes on.
    ui.click("intent-next");
    ui.wait("the requirements", 30, |_| cosmo_core::pipeline::requirements(&store).len() == 3);
    ui.pump(300);
    assert!(ui.bounds("page-reqs").is_some(), "the Requirements page shows");
    ui.click("reqs-next");
    ui.wait("the tasks", 30, |_| cosmo_core::tasks::load(&store).len() == 3);
    let tasks = cosmo_core::tasks::load(&store);
    assert!(tasks.iter().all(|t| t.requirements.len() == 1), "every task traces to a requirement");
    assert!(cosmo_core::pipeline::uncovered(&cosmo_core::pipeline::requirements(&store), &tasks).is_empty());

    // Traceability across pages: R-001's link opens the Tasks page with
    // exactly its one task marked; clearing the marks clears them.
    ui.pump(300);
    let marked = |ui: &mut Ui| (0..6).filter(|i| ui.bounds(&format!("linked-{i}")).is_some()).count();
    assert!(ui.bounds("page-tasks").is_some(), "the Tasks page shows");
    assert_eq!(marked(&mut ui), 0);
    ui.click("plan-Requirements");
    ui.click("req-head-0");
    ui.click("show-tasks");
    assert!(ui.bounds("page-tasks").is_some(), "the link goes to the Tasks page");
    assert_eq!(marked(&mut ui), 1, "the requirement's task is marked");
    ui.click("clear-filter");
    assert_eq!(marked(&mut ui), 0);
    // And back: a selected task links to its requirement, opened on its page.
    ui.click("task-0");
    ui.click("task-req-0");
    assert!(ui.bounds("page-reqs").is_some() && ui.bounds("show-tasks").is_some(), "the task's requirement is open");
    assert!(ui.read(|s| s.toast.as_ref().is_none_or(|(_, err)| !err)), "no error: {:?}", ui.read(|s| s.toast.clone()));
    assert!(ui.close());
}

impl Ui {
    fn place(&mut self) -> crate::state::Place {
        self.read(|s| s.place)
    }

    fn shows_session(&mut self, id: &str) -> bool {
        self.bounds(&format!("session-view-{id}")).is_some()
    }

    /// Scroll a scroll area to its end (what lies below the window).
    fn scroll_down(&mut self, selector: &str) {
        let b = self.bounds(selector).unwrap_or_else(|| panic!("no element `{selector}` on screen"));
        let position = gpui_kit::point(b.origin.x + gpui_kit::px(20.), b.origin.y + gpui_kit::px(20.));
        self.cx.simulate_event(gpui_kit::MouseMoveEvent { position, pressed_button: None, modifiers: Modifiers::none() });
        self.cx.simulate_event(gpui_kit::ScrollEvent { position, delta: gpui_kit::ScrollDelta::Pixels(gpui_kit::point(gpui_kit::px(0.), gpui_kit::px(-5000.))), modifiers: Modifiers::none(), touch_phase: gpui_kit::TouchPhase::Moved, source: Default::default() });
        self.frame();
    }

    /// Move the mouse over an element (shows what appears on hover).
    fn hover(&mut self, selector: &str) {
        let b = self.bounds(selector).unwrap_or_else(|| panic!("no element `{selector}` on screen"));
        self.cx.simulate_event(gpui_kit::MouseMoveEvent { position: b.center(), pressed_button: None, modifiers: Modifiers::none() });
        self.frame();
    }

    /// Open workspace `i`'s + menu (New session, terminal, worktree).
    fn ws_menu(&mut self, i: usize) {
        self.hover(&format!("ws-row-{i}"));
        self.click(&format!("ws-new-{i}"));
    }

    /// Roots of the open workspaces in sidebar order, and the active one.
    fn open_roots(&mut self) -> (Vec<PathBuf>, Option<PathBuf>) {
        self.read(|s| (s.order.clone(), s.ws.as_ref().map(|w| w.root.clone())))
    }

    fn right_click(&mut self, selector: &str) {
        let b = self.bounds(selector).unwrap_or_else(|| panic!("no element `{selector}` on screen"));
        let position = b.center();
        self.cx.simulate_event(gpui_kit::MouseDownEvent { button: gpui_kit::MouseButton::Right, position, modifiers: Modifiers::none(), click_count: 1, first_mouse: false });
        self.cx.simulate_event(gpui_kit::MouseUpEvent { button: gpui_kit::MouseButton::Right, position, modifiers: Modifiers::none(), click_count: 1 });
        self.frame();
    }
}

/// Opening sessions: a sidebar row opens its session from another place;
/// after a restart the Agents page lists the sessions and a click opens a
/// finished one (a terminal-only agent shows its saved log beside the chat,
/// with the composer to resume it); the launcher can pick another agent.
#[test]
fn sidebar_and_agents_page_open_sessions() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg.clone(), &root);

    // First run with Claude, second with OpenCode (a terminal-only agent).
    ui.new_task("First job [exit]", false);
    ui.keys("ctrl-n");
    ui.type_text("Second job [exit]");
    ui.click("la-opencode");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("both runs", 60, |ui| ui.runs().len() == 2 && ui.runs().iter().all(|r| r.state == RunState::Done));
    let first = ui.titled("First job [exit]").unwrap();
    let second = ui.titled("Second job [exit]").unwrap();
    assert_eq!(second.agent, AgentKind::from_id("opencode").unwrap(), "the picked agent ran");

    // From Git, a sidebar row opens its session.
    ui.click("nav-git");
    assert!(matches!(ui.place(), crate::state::Place::Git(_)));
    ui.click(&format!("run-{}", first.id));
    assert_eq!(ui.place(), crate::state::Place::Agents);
    assert!(ui.shows_session(&first.id), "the first session is on screen");
    ui.click(&format!("run-{}", second.id));
    assert!(ui.shows_session(&second.id), "the second session is on screen");
    assert!(ui.close());

    // Restart: the Agents page lists both; a click opens the finished
    // terminal-only session with its saved output and a composer.
    let mut ui = Ui::open(cfg, &root);
    ui.click("nav-agents");
    assert!(matches!(ui.place(), crate::state::Place::Hub(_)));
    assert!(ui.bounds(&format!("hub-run-{}", first.id)).is_some() && ui.bounds(&format!("hub-run-{}", second.id)).is_some());
    ui.click(&format!("hub-run-{}", second.id));
    assert_eq!(ui.place(), crate::state::Place::Agents);
    assert!(ui.shows_session(&second.id));
    assert!(ui.bounds("composer").is_some(), "a finished session can be resumed from its composer");
    let log = ui.log(&second.id);
    assert!(log.contains("FAKE AGENT"), "the saved output is shown after a restart:\n{log}");
    // The catalogue and crews tabs render.
    ui.click("nav-agents");
    ui.click("hub-t-catalog");
    assert!(ui.bounds("hub-agent-claude_code").is_some());
    ui.click("hub-t-crews");
    assert!(ui.bounds("hub-new-crew").is_some());
    assert!(ui.close());
}

/// New session starts a plain session (no task, no brief) from Ctrl+Shift+T,
/// the Agents page, Ctrl+K and a worktree's menu (in that worktree), and
/// opens it.
#[test]
fn new_session_starts_a_plain_session() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let wt_base = temp("cosmo-ui-wt");
    // A worktree made outside Cosmo stays hidden until shown
    // (Other worktrees › Show), then it is in the sidebar.
    let side = wt_base.join("side");
    git(&root, &["worktree", "add", "-q", "-b", "side", &side.display().to_string()]);
    cosmo_core::worktree_meta::update(&cosmo_core::store::Store::new(&root), &side, |m| m.shown = Some(true)).unwrap();
    let mut ui = Ui::open(config(&fake_agent(&tools), &wt_base), &root);
    let args = |root: &Path, id: &str| std::fs::read_to_string(root.join(format!(".cosmo/runs/{id}.args.txt"))).unwrap_or_default();

    // Ctrl+Shift+T, nothing typed, current branch.
    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the plain session", 60, |ui| ui.runs().first().is_some_and(|r| r.state.is_live() && !args(&root, &r.id).is_empty()));
    let r = ui.runs()[0].clone();
    assert_eq!(r.title, "Claude Code session");
    assert_eq!(r.task_id, None);
    let a = args(&root, &r.id);
    assert!(!carries(&a, "task brief") && !a.contains(" -- ") && !a.contains("from the user at"), "no brief, no prompt: {a}");
    assert!(ui.shows_session(&r.id), "the new session is opened");

    // The Agents page's New session, with a first message.
    ui.click("nav-agents");
    ui.click("hub-new-session");
    ui.type_text("Look around");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the second session", 60, |ui| ui.titled("Look around").is_some_and(|r| !args(&root, &r.id).is_empty()));
    let r2 = ui.titled("Look around").unwrap();
    let a = args(&root, &r2.id);
    assert!(carries(&a, "Look around") && !carries(&a, "task brief"), "the text is the first message: {a}");
    assert!(ui.shows_session(&r2.id));

    // Ctrl+K → New session.
    ui.keys("ctrl-k");
    ui.type_text("New session");
    ui.keys("enter");
    assert!(ui.bounds("la-start").is_some(), "the palette opened New session");
    ui.keys("escape");

    // A worktree's menu: New session runs in that worktree.
    // The row is keyed by the path git reports (forward slashes on Windows).
    let keys = [format!("wt-{}", side.display()), format!("wt-{}", side.display().to_string().replace('\\', "/"))];
    ui.wait("the worktree row", 20, |ui| keys.iter().any(|k| ui.bounds(k).is_some()));
    let side_key = keys.iter().find(|k| ui.bounds(k).is_some()).unwrap().clone();
    ui.right_click(&side_key);
    ui.click("wt-session");
    ui.click("la-start");
    ui.wait("the session in the worktree", 60, |ui| ui.runs().len() == 3 && ui.runs().iter().any(|r| r.branch.as_deref() == Some("side")));
    let r3 = ui.runs().into_iter().find(|r| r.branch.as_deref() == Some("side")).unwrap();
    assert!(cosmo_core::git::same_path(&r3.cwd, &side), "{}", r3.cwd.display());
    assert!(ui.close());
}

/// Typing into a session's terminal reaches the agent; code lines chosen in
/// the code viewer go to the session, and to a crew (which starts with them).
#[test]
fn terminal_typing_and_code_lines_to_session_and_crew() {
    use cosmo_core::crew::{self, Crew, Seat};
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;
    let team = Crew { name: "Pair".into(), leader: Seat::default(), members: vec![Seat { role: "coder".into(), ..Seat::default() }], ..Crew::default() };
    crew::save(&store, std::slice::from_ref(&team)).unwrap();

    ui.new_task("Wait for input", false);
    ui.wait("the agent to wait for input", 60, |ui| ui.runs().first().is_some_and(|r| r.state == RunState::Idle));
    let run = ui.runs()[0].id.clone();
    let typed = root.join(format!(".cosmo/runs/{run}.typed.txt"));

    // Terminal view: click into it and type a line.
    ui.click("v-term");
    ui.click("terminal");
    ui.keys("h e l l o enter");
    ui.wait("the typed line", 30, |_| std::fs::read_to_string(&typed).is_ok_and(|t| t.contains("hello")));

    // Code viewer: lines 1-2 of main.rs to this session.
    ui.click("v-chat");
    let agents = ui.app.read_with(&ui.cx, |a, _| a.agents_view()).expect("session view");
    ui.cx.update(|window, cx| agents.update(cx, |a, cx| a.open_code(Some("main.rs".into()), false, window, cx)));
    ui.pump(500);
    let code = agents.read_with(&ui.cx, |a, _| a.code_viewer()).expect("code viewer");
    ui.cx.update(|_, cx| code.update(cx, |c, cx| c.select_lines(1, 2, cx)));
    ui.click("send-main");
    ui.wait("the quoted lines to reach the agent", 30, |_| std::fs::read_to_string(&typed).is_ok_and(|t| t.lines().count() >= 2));
    assert!(ui.read(|s| s.feeds.quoted("main.rs")).contains(&(1, 2)), "the lines are marked as sent");

    // …and to the crew: it has no session yet, so it starts with them.
    ui.cx.update(|_, cx| code.update(cx, |c, cx| c.select_lines(2, 3, cx)));
    ui.click("send-more");
    ui.click(&format!("to-crew-{}", team.id));
    ui.wait("the crew run", 30, |ui| ui.runs().iter().any(|r| r.crew_id.as_deref() == Some(team.id.as_str())));
    let lead = ui.runs().into_iter().find(|r| r.crew_id.is_some()).unwrap();
    let brief = std::fs::read_to_string(root.join(format!(".cosmo/runs/{}.prompt.md", lead.id))).unwrap_or_default();
    assert!(brief.contains("main.rs") && brief.contains("You lead it"), "the crew got the lines:\n{brief}");
    assert!(ui.close());
}

/// Right-click in the code viewer opens Cosmo's menu, not the system's:
/// the edit rows, the file's rows and the selected lines to a session
/// (the agents' list a level down).
#[test]
fn code_context_menu() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    // The launcher by its action (its key differs by platform).
    ui.cx.dispatch_action(crate::NewTask);
    ui.type_text("Wait for input");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the agent to wait for input", 60, |ui| ui.runs().first().is_some_and(|r| r.state == RunState::Idle));
    let run = ui.runs()[0].id.clone();
    let typed = root.join(format!(".cosmo/runs/{run}.typed.txt"));

    ui.click("v-chat");
    let agents = ui.app.read_with(&ui.cx, |a, _| a.agents_view()).expect("session view");
    ui.cx.update(|window, cx| agents.update(cx, |a, cx| a.open_code(Some("main.rs".into()), false, window, cx)));
    ui.pump(500);
    let code = agents.read_with(&ui.cx, |a, _| a.code_viewer()).expect("code viewer");
    ui.cx.update(|_, cx| code.update(cx, |c, cx| c.select_lines(1, 2, cx)));
    ui.frame();
    // On the selection's first line: a right-click elsewhere moves the
    // cursor there first, as in any editor.
    let on_line_1 = |ui: &mut Ui| {
        let b = ui.bounds("code-editor").expect("the editor");
        let position = gpui_kit::point(b.origin.x + b.size.width * 0.3, b.origin.y + gpui_kit::px(10.));
        ui.cx.simulate_event(gpui_kit::MouseDownEvent { button: gpui_kit::MouseButton::Right, position, modifiers: Modifiers::none(), click_count: 1, first_mouse: false });
        ui.cx.simulate_event(gpui_kit::MouseUpEvent { button: gpui_kit::MouseButton::Right, position, modifiers: Modifiers::none(), click_count: 1 });
        ui.frame();
    };
    on_line_1(&mut ui);
    ui.wait("Cosmo's menu", 10, |ui| ui.bounds("ctx-send-agent").is_some());
    for row in ["ctx-cut", "ctx-copy", "ctx-paste", "ctx-select-all", "ctx-send-crew", "ctx-copy-path", "ctx-copy-rel"] {
        assert!(ui.bounds(row).is_some(), "the menu has `{row}`");
    }
    // Escape closes it; the next right-click opens it again.
    ui.keys("escape");
    assert!(!ui.cx.update(|_, cx| crate::ui::context_menu::is_open(cx)), "Escape closed the menu");
    on_line_1(&mut ui);
    ui.click("ctx-send-agent");
    assert!(ui.bounds("ctx-back").is_some(), "a level down, with a way back");
    ui.click(&format!("ctx-to-{run}"));
    assert!(!ui.cx.update(|_, cx| crate::ui::context_menu::is_open(cx)), "picking a row closes the menu");
    ui.wait("the quoted lines to reach the agent", 30, |_| std::fs::read_to_string(&typed).is_ok_and(|t| t.lines().count() >= 2));
    assert!(ui.read(|s| s.feeds.quoted("main.rs")).contains(&(1, 2)), "the lines are marked as sent");

    assert!(ui.close());
}

/// Settings (session view), Ctrl+K and the light / dark switch.
#[test]
fn settings_palette_and_theme() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.keys("ctrl-,");
    ui.click("sv-term");
    assert_eq!(crate::prefs::UiPrefs::load().session_view, crate::prefs::SessionView::Terminal, "saved");
    ui.click("sv-chat");
    assert_eq!(crate::prefs::UiPrefs::load().session_view, crate::prefs::SessionView::Chat);
    ui.keys("escape");

    ui.keys("ctrl-k");
    ui.type_text("pull requests");
    ui.keys("enter");
    assert_eq!(ui.place(), crate::state::Place::Git(crate::state::GitView::Pulls));

    let before = ui.cx.update(|_, cx| crate::theme::pal(cx).dark);
    ui.keys("ctrl-shift-l");
    let after = ui.cx.update(|_, cx| crate::theme::pal(cx).dark);
    assert_ne!(before, after, "the theme switched");
    assert_eq!(ui.read(|s| s.config.theme), if after { ThemePref::Dark } else { ThemePref::Light });
    ui.keys("ctrl-shift-l");
    assert_eq!(ui.cx.update(|_, cx| crate::theme::pal(cx).dark), before);

    // The Settings dialog resizes by its corner, stays open after the drag
    // and keeps the size; a double-click on the corner restores it.
    ui.keys("ctrl-,");
    let before = ui.bounds("settings-resize-corner").expect("the resize corner");
    let from = before.center();
    let to = gpui_kit::point(from.x + gpui_kit::px(60.), from.y + gpui_kit::px(40.));
    ui.cx.simulate_mouse_down(from, gpui_kit::MouseButton::Left, Modifiers::none());
    for i in 1..=6 {
        let k = i as f32 / 6.;
        ui.cx.simulate_mouse_move(gpui_kit::point(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k), Some(gpui_kit::MouseButton::Left), Modifiers::none());
    }
    ui.cx.simulate_mouse_up(to, gpui_kit::MouseButton::Left, Modifiers::none());
    ui.frame();
    let after = ui.bounds("settings-resize-corner").expect("Settings still open after the drag");
    assert!((after.center().x - to.x).abs() < gpui_kit::px(2.) && (after.center().y - to.y).abs() < gpui_kit::px(2.), "the corner follows the pointer: {after:?} vs {to:?}");
    let saved = crate::prefs::UiPrefs::load().settings_size.expect("the size is remembered");
    assert_eq!(saved, (820. + 120., 580. + 40.));
    for n in 1..=2 {
        let position = after.center();
        ui.cx.simulate_event(gpui_kit::MouseDownEvent { button: gpui_kit::MouseButton::Left, position, modifiers: Modifiers::none(), click_count: n, first_mouse: false });
        ui.cx.simulate_event(gpui_kit::MouseUpEvent { button: gpui_kit::MouseButton::Left, position, modifiers: Modifiers::none(), click_count: n });
    }
    ui.frame();
    assert_eq!(crate::prefs::UiPrefs::load().settings_size, None, "double-click: default size");
    // A click outside does not close Settings; Escape does.
    ui.cx.simulate_click(gpui_kit::point(gpui_kit::px(20.), gpui_kit::px(600.)), Modifiers::none());
    ui.frame();
    assert!(ui.bounds("settings-resize-corner").is_some(), "Settings stays open after a click outside");
    ui.keys("escape");
    ui.frame();
    assert!(ui.bounds("settings-resize-corner").is_none(), "Escape closes Settings");
    assert!(ui.close());
}

/// Manifest presets and the sub-project scan, a memory note written in the
/// app and followed when it changes on disk, and Sync to agents.
#[test]
fn manifest_memory_and_skills_pages() {
    use crate::state::{Place, ProjectView};
    let Some(_g) = setup() else { return };
    let root = repo();
    // Two sub-projects: a Rust CLI and a web front end.
    std::fs::create_dir_all(root.join("tool/src")).unwrap();
    std::fs::write(root.join("tool/Cargo.toml"), "[package]\nname = \"tool\"\nversion = \"0.1.0\"\n\n[[bin]]\nname = \"tool\"\npath = \"src/main.rs\"\n").unwrap();
    std::fs::write(root.join("tool/src/main.rs"), "fn main() {}\n").unwrap();
    std::fs::create_dir_all(root.join("web")).unwrap();
    std::fs::write(root.join("web/package.json"), r#"{"name":"web","dependencies":{"react":"18"}}"#).unwrap();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;
    let go = |ui: &mut Ui, v: ProjectView| {
        let st = ui.state();
        ui.cx.update(|_, cx| {
            st.update(cx, |s, cx| {
                s.place = Place::Project(v);
                cx.notify();
            })
        });
        ui.pump(300);
    };

    // Manifest: pick Web and apply; then find the sub-projects and add one.
    go(&mut ui, ProjectView::Manifest);
    ui.click("preset-Web");
    ui.click("apply-preset");
    let m = cosmo_core::manifest::load(&store);
    assert!(m.in_use(), "the manifest was written");
    assert!(store.path("manifest.md").exists() || store.path("manifest.json").exists());
    ui.click("find-projects");
    ui.wait("the sub-project scan", 30, |ui| ui.bounds("add-found-0").is_some());
    ui.click("add-found-0");
    assert_eq!(cosmo_core::manifest::load(&store).projects.len(), 1, "one sub-project added");

    // Memory: a new note, saved; an edit on disk shows in the editor.
    go(&mut ui, ProjectView::Memory);
    ui.click("new-note");
    ui.click_text("note-name");
    ui.type_text("Decisions");
    ui.click_at("note-body", 40., 32.);
    ui.type_text("Use SQLite");
    ui.click("save-note");
    let file = store.memory_dir().join("decisions.md");
    let listed: Vec<(String, String)> = cosmo_core::memory::list(&store).into_iter().map(|n| (n.name, n.body)).collect();
    assert!(std::fs::read_to_string(&file).unwrap_or_default().contains("Use SQLite"), "saved: {listed:?} toast {:?}", ui.read(|s| s.toast.clone()));
    std::fs::write(&file, "Use Postgres after all\n").unwrap();
    ui.wait("the page to follow the file", 20, |ui| {
        ui.pump(300);
        // Saving now writes what the editor shows: the file's new text.
        ui.click("save-note");
        std::fs::read_to_string(&file).unwrap_or_default().contains("Postgres")
    });

    // Notes: the user's own, in .cosmo/notes (not the agents' memory).
    go(&mut ui, ProjectView::Notes);
    ui.click("new-note");
    ui.click_text("note-name");
    ui.type_text("Ideas");
    ui.click_at("note-body", 60., 12.);
    ui.type_text("Login screen");
    ui.click("save-note");
    let note = store.notes_dir().join("ideas.md");
    assert!(std::fs::read_to_string(&note).unwrap_or_default().contains("Login screen"), "saved: toast {:?}", ui.read(|s| s.toast.clone()));
    assert!(!store.memory_dir().join("ideas.md").exists(), "not in the memory");
    assert!(ui.bounds("jot-send").is_some(), "Send to…");

    // The Project tree: Diagrams hang under the Plan, which closes.
    assert!(ui.bounds("project.diagrams").is_some());
    ui.click("plan-fold");
    assert!(ui.bounds("project.diagrams").is_none(), "closed with the Plan");
    assert!(ui.bounds("project.notes").is_some(), "Notes stays");
    ui.click("plan-fold");
    assert!(ui.bounds("project.diagrams").is_some(), "open again");

    // Skills: Sync to project shows the plan first (review), writes
    // nothing until Apply, then one copy in .agents/skills linked from
    // Claude's folder, and the agents' files.
    go(&mut ui, ProjectView::Skills);
    ui.click("sync");
    ui.wait("the plan", 20, |ui| {
        ui.pump(200);
        ui.bounds("review-apply").is_some()
    });
    assert!(!root.join(".agents/skills").exists(), "nothing written before Apply");
    ui.click("review-apply");
    ui.wait("the skills placed", 20, |ui| {
        ui.pump(200);
        root.join(".claude/skills/cosmo-protocol/SKILL.md").is_file()
    });
    assert!(root.join(".agents/skills/cosmo-protocol/SKILL.md").is_file(), "the shared copy");
    for f in ["CLAUDE.md", "AGENTS.md", "GEMINI.md"] {
        let text = std::fs::read_to_string(root.join(f)).unwrap_or_default();
        assert!(text.contains("orchestrated by Cosmo"), "{f}");
    }
    assert!(ui.read(|s| s.toast.as_ref().is_none_or(|(_, err)| !err)), "no error: {:?}", ui.read(|s| s.toast.clone()));
    assert!(ui.close());
}

/// Diagrams: import a KiCad netlist and a Verilog top by pasting, arrange
/// and undo, export SVG, Mermaid and PNG.
#[test]
fn diagrams_import_arrange_undo_export() {
    use crate::state::{Place, ProjectView};
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let out = temp("cosmo-ui-export");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.place = Place::Project(ProjectView::Diagrams);
            cx.notify();
        })
    });
    ui.pump(300);
    let import = |ui: &mut Ui, text: &str, n: usize| {
        ui.keys("ctrl-k");
        ui.type_text("New diagram");
        ui.keys("enter");
        ui.pump(200);
        ui.scroll_down("creator");
        ui.click_at("paste", 30., 16.);
        ui.type_text(text);
        ui.pump(300);
        // A notice still up from the export sits over the Import button (a
        // notice takes the clicks on it): gone first, as a user waits for it.
        let st = ui.state();
        ui.cx.update(|_, cx| st.update(cx, |s, cx| {
            s.toast = None;
            cx.notify();
        }));
        // Where the fields were and what the app said, for a failure.
        let (paste, button) = (ui.bounds("paste"), ui.bounds("do-import"));
        ui.click("do-import");
        let deadline = Instant::now() + Duration::from_secs(60);
        while cosmo_core::diagrams::list(&store).len() != n {
            ui.pump(200);
            if Instant::now() > deadline {
                let toast = ui.read(|s| s.toast.clone());
                let size = ui.cx.update(|window, _| window.viewport_size());
                panic!("timed out waiting for the import: {} diagrams, toast {toast:?}, paste {paste:?}, import button {button:?}, window {size:?}", cosmo_core::diagrams::list(&store).len());
            }
        }
    };
    import(
        &mut ui,
        r#"(export (version "E") (components (comp (ref "U1") (value "STM32F103C8Tx") (libsource (lib "MCU_ST_STM32F1") (part "STM32F103C8Tx"))) (comp (ref "U2") (value "BME280") (libsource (lib "Sensor") (part "BME280")))) (nets (net (code "1") (name "/I2C1_SDA") (node (ref "U1") (pin "43") (pinfunction "PB7")) (node (ref "U2") (pin "4") (pinfunction "SDA")))))"#,
        1,
    );
    let (key, d) = cosmo_core::diagrams::list(&store).remove(0);
    assert!(d.nodes.len() >= 2 && !d.edges.is_empty(), "parts and the I2C net: {} nodes", d.nodes.len());
    let saved = || std::fs::read_to_string(cosmo_core::diagrams::path_of(&store, &key.to_string()).unwrap()).unwrap();
    let before = saved();

    // Arrange, then undo: the saved diagram is back to what it was.
    ui.click("more");
    ui.click("m-arrange");
    ui.pump(1500);
    ui.click("more");
    ui.click("m-undo");
    ui.pump(1500);
    let pos = |text: &str| {
        let d: cosmo_core::diagrams::Diagram = serde_json::from_str(text).unwrap();
        d.nodes.iter().map(|n| (n.id.clone(), n.position.map(|p| (p.x.round() as i64, p.y.round() as i64)))).collect::<Vec<_>>()
    };
    assert_eq!(pos(&saved()), pos(&before), "undo restores the layout");

    // Export.
    for (item, file, check) in [("x-svg", "d.svg", "<svg"), ("x-mmd", "d.mmd", "flowchart"), ("x-png", "d.png", "PNG")] {
        ui.click("export");
        ui.click(item);
        let target = out.join(file);
        let t2 = target.clone();
        ui.cx.simulate_new_path_selection(move |_| Some(t2));
        ui.wait(item, 90, |_| std::fs::read(&target).is_ok_and(|b| String::from_utf8_lossy(&b).contains(check)));
    }

    import(
        &mut ui,
        "module src (input wire clk, output wire [7:0] q); endmodule\nmodule top (input wire clk); wire [7:0] d; src u_src (.clk(clk), .q(d)); endmodule\n",
        2,
    );
    assert!(cosmo_core::diagrams::list(&store).iter().any(|(_, d)| d.nodes.iter().any(|n| n.id == "u_src")), "the Verilog top's instance");
    assert!(ui.read(|s| s.toast.as_ref().is_none_or(|(_, err)| !err)), "no error: {:?}", ui.read(|s| s.toast.clone()));
    assert!(ui.close());
}

/// A fake agent that shows a folder-trust-like menu before it starts (like
/// Claude's "Quick safety check"): it records the answer, and only after
/// `yes` sends its SessionStart hook and reads typed lines. Like Claude, it
/// clears the answered menu off the screen (Claude rules read a
/// dialog still on screen as the agent waiting).
fn trust_menu_agent(dir: &Path) -> PathBuf {
    if cfg!(windows) {
        let script = dir.join("fake-trust.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n\
setlocal EnableDelayedExpansion\r\n\
set \"ME=%COSMO_WORKSPACE%\\.cosmo\\runs\\%COSMO_RUN_ID%\"\r\n\
echo Quick safety check: is this a folder you trust?\r\n\
echo.\r\n\
echo   ^> No, exit\r\n\
echo     Yes, I trust this folder\r\n\
echo.\r\n\
echo Enter to confirm, Esc to cancel\r\n\
set \"ANSWER=\"\r\n\
set /p ANSWER=\r\n\
echo !ANSWER!>> \"!ME!.menu.txt\"\r\n\
if /I not \"!ANSWER!\"==\"yes\" exit /b 1\r\n\
cls\r\n\
echo {\"hook_event_name\":\"SessionStart\",\"source\":\"startup\"}> \"!ME!.start.json\"\r\n\
cosmo hook claude < \"!ME!.start.json\" >nul\r\n\
for /L %%i in (1,1,9) do echo ready %%i\r\n\
:loop\r\n\
set \"LINE=\"\r\n\
set /p LINE=\r\n\
if not defined LINE goto loop\r\n\
echo !LINE!>> \"!ME!.typed.txt\"\r\n\
echo got !LINE!\r\n\
goto loop\r\n",
        )
        .unwrap();
        script
    } else {
        let script = dir.join("fake-trust.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
ME=\"$COSMO_WORKSPACE/.cosmo/runs/$COSMO_RUN_ID\"\n\
echo 'Quick safety check: is this a folder you trust?'\n\
echo\n\
echo '  > No, exit'\n\
echo '    Yes, I trust this folder'\n\
echo\n\
echo 'Enter to confirm, Esc to cancel'\n\
read -r ANSWER\n\
echo \"$ANSWER\" >> \"$ME.menu.txt\"\n\
[ \"$ANSWER\" = yes ] || exit 1\n\
printf '\\033[2J\\033[H'\n\
echo '{\"hook_event_name\":\"SessionStart\",\"source\":\"startup\"}' > \"$ME.start.json\"\n\
cosmo hook claude < \"$ME.start.json\" > /dev/null\n\
for i in 1 2 3 4 5 6 7 8 9; do echo \"ready $i\"; done\n\
while IFS= read -r LINE; do\n\
  [ -z \"$LINE\" ] && continue\n\
  echo \"$LINE\" >> \"$ME.typed.txt\"\n\
  echo \"got $LINE\"\n\
done\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }
}

/// While the agent shows its own start-up menu, the chat shows its live
/// terminal; a message from the chat box waits (it never reaches the menu)
/// and is delivered once the user answered the menu in that terminal and
/// the agent is ready; then the chat is back.
#[test]
fn chat_shows_the_terminal_until_the_agent_is_ready() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&trust_menu_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let file = |run: &str, what: &str| std::fs::read_to_string(root.join(format!(".cosmo/runs/{run}.{what}.txt"))).unwrap_or_default();

    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the start-up menu", 60, |ui| ui.runs().first().is_some_and(|r| r.starting && r.screen_prompt));
    let run = ui.runs()[0].clone();
    assert_eq!(run.state, RunState::Waiting, "the menu needs the user");
    ui.click("v-chat");
    assert!(ui.bounds("chat-terminal").is_some(), "the chat shows the agent's terminal");

    ui.click_text("composer");
    ui.type_text("hello there");
    ui.keys("enter");
    ui.pump(2000);
    assert!(file(&run.id, "menu").is_empty(), "the message did not reach the menu: {:?}", file(&run.id, "menu"));
    assert!(ui.bounds("queued-0").is_some(), "the message shows as waiting");

    // Answer the menu in the terminal.
    ui.click("terminal");
    ui.keys("y e s enter");
    ui.wait("the waiting message to arrive", 60, |_| file(&run.id, "typed").contains("hello there"));
    ui.wait("the chat to come back", 20, |ui| ui.bounds("chat-terminal").is_none());
    assert!(ui.bounds("queued-0").is_none());
    assert!(ui.chat(&run.id).iter().any(|i| matches!(i, ChatItem::UserMessage { text } if text == "hello there")));
    assert_eq!(file(&run.id, "menu").trim(), "yes", "only the user's answer reached the menu");
    assert!(ui.close());
}

mod automations;
mod chat_keys;
mod control;
mod design;
mod layers;
mod look;
mod perf;
mod pickers;
mod review;
mod sign_in;
mod source_control;
mod tabs;
mod work;
mod shell;
mod pages;
mod menus;
mod fit;

/// Is process `pid` still running (zombies count as gone)?
fn pid_alive(pid: u32) -> bool {
    if cfg!(windows) {
        let out = cosmo_core::process::run("tasklist", &["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"], &std::env::temp_dir()).unwrap_or_default();
        out.contains(&format!("\"{pid}\""))
    } else {
        let out = cosmo_core::process::run("ps", &["-p", &pid.to_string(), "-o", "stat="], &std::env::temp_dir()).unwrap_or_default();
        !out.trim().is_empty() && !out.trim_start().starts_with('Z')
    }
}

/// A plain terminal (shell pane): Ctrl+Shift+` opens the user's
/// shell in the workspace and lists it in the sidebar; closing it there
/// ends the shell and the program it started; an open terminal comes back
/// as a new shell after a restart.
#[test]
fn plain_terminal_opens_closes_and_kills_its_shell() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg.clone(), &root);
    let shells = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().map(|x| x.list().iter().map(|t| t.id().to_string()).collect::<Vec<_>>()).unwrap_or_default());

    ui.keys("ctrl-shift-`");
    ui.wait("the terminal", 20, |ui| shells(ui).len() == 1);
    let id = shells(&mut ui)[0].clone();
    assert_eq!(ui.place(), crate::state::Place::Terminal);
    // Its shell starts off the window's thread, a moment after.
    let started = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().and_then(|x| x.get(&id)).and_then(|t| t.session.clone()));
    ui.wait("the terminal's shell", 20, |ui| started(ui).is_some());
    assert!(ui.bounds(&format!("shell-view-{id}")).is_some(), "the terminal is on screen");
    assert!(ui.bounds(&format!("shell-{id}")).is_some(), "the sidebar lists it");
    let session = started(&mut ui).expect("a running shell");

    // Off macOS Ctrl+K is the shell's in a terminal (it kills the line):
    // Ctrl+Shift+P opens the palette from there.
    if !cfg!(target_os = "macos") {
        ui.keys("ctrl-shift-p");
        assert!(ui.bounds("palette").is_some(), "Ctrl+Shift+P opens the palette from a terminal");
        ui.keys("escape");
        assert!(ui.bounds("palette").is_none());
    }

    // The shell writes its process id, then starts a long-lived program
    // that writes its own.
    let (shell_pid, child_pid) = (tools.join("shell.pid"), tools.join("child.pid"));
    let cmd = if cfg!(windows) {
        format!(
            "[IO.File]::WriteAllText('{}', [string]$PID); powershell -NoProfile -Command '[IO.File]::WriteAllText(''{}'', [string]$PID); Start-Sleep 300'\r",
            shell_pid.display(),
            child_pid.display()
        )
    } else {
        format!("sh -c 'echo $PPID > \"{}\"; echo $$ > \"{}\"; exec sleep 300'\r", shell_pid.display(), child_pid.display())
    };
    session.input(cmd.as_bytes());
    let pid = |p: &Path| std::fs::read_to_string(p).ok().and_then(|t| t.trim().parse::<u32>().ok());
    ui.wait("the shell and its program", 30, |_| pid(&shell_pid).is_some() && pid(&child_pid).is_some());
    let (a, b) = (pid(&shell_pid).unwrap(), pid(&child_pid).unwrap());
    assert!(pid_alive(a) && pid_alive(b), "both run");
    drop(session);

    // Close it from the sidebar: gone from the list, both processes end.
    ui.click(&format!("shell-close-{id}"));
    assert!(shells(&mut ui).is_empty());
    assert!(ui.bounds(&format!("shell-{id}")).is_none(), "the sidebar row is gone");
    assert_ne!(ui.place(), crate::state::Place::Terminal);
    ui.wait("the shell and its program to end", 20, |_| !pid_alive(a) && !pid_alive(b));
    let saved = std::fs::read_to_string(root.join(".cosmo/runs/terminals.json")).unwrap_or_default();
    assert!(!saved.contains(&id), "a closed terminal is not restored: {saved}");

    // One more from the workspace's + menu; after a restart it is back with a new shell.
    ui.ws_menu(0);
    ui.click("ws-m-terminal");
    ui.wait("the second terminal", 20, |ui| shells(ui).len() == 1);
    let id2 = shells(&mut ui)[0].clone();
    assert!(ui.close());
    let mut ui = Ui::open(cfg, &root);
    assert_eq!(shells(&mut ui), vec![id2.clone()], "the terminal came back");
    // Its shell starts off the window's thread, a moment after.
    let running = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().and_then(|x| x.get(&id2)).is_some_and(|t| t.session.as_ref().is_some_and(|s| s.try_wait().is_none())));
    ui.wait("the terminal's shell, running again", 20, running);
    assert!(ui.bounds(&format!("shell-{id2}")).is_some());
    assert!(ui.close());
}

/// A custom command of `keybindings.json` with `"type": "pane"` opens a
/// terminal and runs there: typed in once the shell, which starts off the
/// window's thread, is up.
#[test]
fn a_custom_command_runs_in_a_new_terminal() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let keys = cosmo_core::keybindings::path();
    std::fs::create_dir_all(keys.parent().unwrap()).unwrap();
    std::fs::write(&keys, r#"{"commands":[{"key":"Ctrl+Alt+Shift+F9","command":"echo custom-ran","description":"Custom","type":"pane"}]}"#).unwrap();
    crate::keymap::load();
    let mut ui = Ui::open(cfg, &root);
    ui.cx.update(|w, cx| w.dispatch_action(Box::new(crate::RunCustomCommand(0)), cx));
    // Its output, not the typed line (which shows the command too).
    let ran = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().and_then(|x| x.list().first()).and_then(|t| t.session.clone())).is_some_and(|t| t.lines().iter().any(|l| l.trim() == "custom-ran"));
    ui.wait("the command's output in its new terminal", 20, ran);
    let _ = std::fs::remove_file(&keys);
    crate::keymap::load();
    assert!(ui.close());
}

/// Split terminals (panes, "Split terminal right / down"):
/// a split opens a shell beside the focused one, the focus moves between
/// panes with the keys, a divider drags, a pane zooms and closes, and the
/// layout comes back after a restart.
#[test]
fn terminals_split_focus_resize_zoom_and_close() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg.clone(), &root);
    let mac = cfg!(target_os = "macos");
    let count = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().map(|x| x.list().len()).unwrap_or_default());
    let selected = |ui: &mut Ui| ui.read(|s| s.selected_shell.clone()).unwrap_or_default();
    let pane = |ui: &mut Ui, id: &str| ui.bounds(&format!("shell-pane-{id}"));

    ui.keys("ctrl-shift-`");
    ui.wait("the terminal", 20, |ui| count(ui) == 1);
    ui.frame();
    let a = selected(&mut ui);

    // Split right with the key: a new shell beside it, focused.
    ui.keys(if mac { "cmd-d" } else { "ctrl-shift-o" });
    ui.wait("the split", 20, |ui| count(ui) == 2);
    ui.frame();
    let b = selected(&mut ui);
    assert_ne!(a, b);
    let (ra, rb) = (pane(&mut ui, &a).expect("a shows"), pane(&mut ui, &b).expect("b shows"));
    assert!(ra.right() <= rb.left() && (ra.top() - rb.top()).abs() < gpui_kit::px(1.), "side by side: {ra:?} {rb:?}");

    // Split b down with the header button: c under b.
    ui.click("term-split-down");
    ui.wait("the second split", 20, |ui| count(ui) == 3);
    ui.frame();
    let c = selected(&mut ui);
    let (rb, rc) = (pane(&mut ui, &b).unwrap(), pane(&mut ui, &c).unwrap());
    assert!(rb.bottom() <= rc.top() && (rb.left() - rc.left()).abs() < gpui_kit::px(1.), "stacked: {rb:?} {rc:?}");

    // Focus moves: left to a, right to b (the nearest, top first), down to c.
    let (left, right, down) = if mac { ("cmd-alt-left", "cmd-alt-right", "cmd-alt-down") } else { ("alt-h", "alt-l", "alt-j") };
    ui.keys(left);
    ui.frame();
    assert_eq!(selected(&mut ui), a);
    ui.keys(right);
    ui.frame();
    assert_eq!(selected(&mut ui), b);
    ui.keys(down);
    ui.frame();
    assert_eq!(selected(&mut ui), c);

    // Drag the divider between a and the column 100 px right: a widens.
    let before = pane(&mut ui, &a).unwrap().size.width;
    let d = ui.bounds("pane-divider--0").expect("the divider");
    let (from, to) = (d.center(), gpui_kit::point(d.center().x + gpui_kit::px(100.), d.center().y));
    let left_button = Some(gpui_kit::MouseButton::Left);
    ui.cx.simulate_event(gpui_kit::MouseDownEvent { button: gpui_kit::MouseButton::Left, position: from, modifiers: Modifiers::none(), click_count: 1, first_mouse: false });
    ui.frame();
    ui.cx.simulate_event(gpui_kit::MouseMoveEvent { position: to, pressed_button: left_button, modifiers: Modifiers::none() });
    ui.frame();
    ui.cx.simulate_event(gpui_kit::MouseUpEvent { button: gpui_kit::MouseButton::Left, position: to, modifiers: Modifiers::none(), click_count: 1 });
    ui.frame();
    let after = pane(&mut ui, &a).unwrap().size.width;
    assert!((after - before - gpui_kit::px(100.)).abs() < gpui_kit::px(2.), "{before:?} -> {after:?}");

    // Zoom c: alone on screen; again: all back.
    ui.keys(if mac { "cmd-shift-enter" } else { "ctrl-shift-z" });
    ui.frame();
    assert!(pane(&mut ui, &a).is_none() && pane(&mut ui, &c).is_some(), "only the zoomed pane shows");
    ui.keys(if mac { "cmd-shift-enter" } else { "ctrl-shift-z" });
    ui.frame();
    assert!(pane(&mut ui, &a).is_some());

    // Close c with the key: b takes its place and the focus.
    ui.keys(if mac { "cmd-shift-w" } else { "ctrl-shift-x" });
    ui.frame();
    assert_eq!(count(&mut ui), 2);
    assert_eq!(selected(&mut ui), b);
    assert!(pane(&mut ui, &c).is_none());
    let width_a = pane(&mut ui, &a).unwrap().size.width;

    // After a restart the two come back split, with the dragged sizes.
    assert!(ui.close());
    let mut ui = Ui::open(cfg, &root);
    ui.click(&format!("shell-{a}"));
    let (ra, rb) = (pane(&mut ui, &a).expect("a is back"), pane(&mut ui, &b).expect("b is back beside it"));
    assert!(ra.right() <= rb.left());
    assert!((ra.size.width - width_a).abs() < gpui_kit::px(2.), "{:?} vs {width_a:?}", ra.size.width);
    assert!(ui.close());
}

/// Pane keys and the floating terminal: a pane swaps with its
/// neighbour and keeps the keys, the focus cycles, F2 renames a pane, the
/// find bar opens and Esc closes it, and Ctrl+Alt+A shows the floating
/// terminal and hides it again.
#[test]
fn terminal_panes_swap_cycle_rename_find_and_float() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg, &root);
    let mac = cfg!(target_os = "macos");
    let count = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().map(|x| x.list().len()).unwrap_or_default());
    let selected = |ui: &mut Ui| ui.read(|s| s.selected_shell.clone()).unwrap_or_default();

    ui.keys("ctrl-shift-`");
    ui.wait("the terminal", 20, |ui| count(ui) == 1);
    ui.frame();
    let a = selected(&mut ui);
    ui.keys(if mac { "cmd-d" } else { "ctrl-shift-o" });
    ui.wait("the split", 20, |ui| count(ui) == 2);
    ui.frame();
    let b = selected(&mut ui);

    // b swaps to the left of a and keeps the keys.
    ui.keys(if mac { "cmd-alt-shift-left" } else { "alt-shift-h" });
    ui.frame();
    let order = ui.read(|s| s.shells.as_ref().and_then(|x| x.layout(&b)).map(|l| l.terminals().iter().map(|t| t.to_string()).collect::<Vec<_>>())).unwrap_or_default();
    assert_eq!(order, vec![b.clone(), a.clone()]);
    assert_eq!(selected(&mut ui), b);
    // The next pane in layout order is a.
    ui.keys(if mac { "cmd-ctrl-]" } else { "ctrl-alt-]" });
    ui.frame();
    assert_eq!(selected(&mut ui), a);

    // F2 renames it; the sidebar shows the name.
    ui.keys("f2");
    ui.type_text("build");
    ui.keys("enter");
    ui.frame();
    let name = ui.read(|s| s.shells.as_ref().and_then(|x| x.get(&a)).and_then(|t| t.entry.name.clone()));
    assert_eq!(name.as_deref(), Some("build"));

    // The find bar opens over the terminal and Esc closes it.
    ui.keys(if mac { "cmd-f" } else { "ctrl-shift-f" });
    ui.frame();
    assert!(ui.bounds("term-find").is_some(), "the find bar shows");
    ui.keys("escape");
    ui.frame();
    assert!(ui.bounds("term-find").is_none(), "Esc closed it");

    // The floating terminal: shown (with a shell), then hidden by the same key.
    let float = if mac { "cmd-alt-a" } else { "ctrl-alt-a" };
    ui.keys(float);
    ui.frame();
    ui.frame();
    assert!(ui.bounds("floating-terminal").is_some(), "the floating terminal shows");
    ui.keys(float);
    ui.frame();
    assert!(ui.bounds("floating-terminal").is_none(), "the same key hides it");
    assert!(ui.close());
}

/// Agents › Sessions: one message goes to every running session (typed into
/// each fake agent, shown in each chat as the user's message) and not to a
/// finished one; the Tasks and Activity tabs list those sessions.
#[test]
fn broadcast_reaches_every_running_session() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.new_task("Finished job [exit]", false);
    ui.wait("the finished run", 60, |ui| ui.titled("Finished job [exit]").is_some_and(|r| r.state == RunState::Done));
    ui.new_task("Listener one", false);
    ui.new_task("Listener two", false);
    ui.wait("both listeners", 60, |ui| ["Listener one", "Listener two"].iter().all(|t| ui.titled(t).is_some_and(|r| r.state == RunState::Idle)));
    let ids: Vec<String> = ["Listener one", "Listener two", "Finished job [exit]"].iter().map(|t| ui.titled(t).unwrap().id).collect();
    let typed = |id: &str| std::fs::read_to_string(root.join(format!(".cosmo/runs/{id}.typed.txt"))).unwrap_or_default();

    ui.click("nav-agents");
    ui.click("hub-t-sessions");
    ui.click_text("bc-input");
    ui.type_text("status please");
    ui.click("bc-send");
    ui.wait("the message in both running agents", 30, |_| typed(&ids[0]).contains("status please") && typed(&ids[1]).contains("status please"));
    for id in &ids[..2] {
        assert!(ui.chat(id).iter().any(|i| matches!(i, ChatItem::UserMessage { text } if text == "status please")), "shown in {id}'s chat");
    }
    assert!(typed(&ids[2]).is_empty() && !ui.chat(&ids[2]).iter().any(|i| matches!(i, ChatItem::UserMessage { text } if text == "status please")), "not the finished one");
    assert_eq!(ui.titled("Finished job [exit]").unwrap().state, RunState::Done, "and it was not resumed");

    ui.click("hub-t-tasks");
    assert!(ids.iter().all(|id| ui.bounds(&format!("task-row-{id}")).is_some()), "New task runs are tasks");
    ui.click("hub-t-activity");
    ui.wait("the activity rows", 10, |ui| ui.bounds("act-row-0").is_some());
    assert!(ui.close());
}

/// A workspace's + menu › New worktree opens the New worktree dialog in a
/// repository; in a folder inside one it offers to open the repository,
/// which opens next to the folder as another workspace.
#[test]
fn sidebar_new_worktree_button() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg.clone(), &root);
    ui.ws_menu(0);
    ui.click("ws-m-worktree");
    assert!(ui.bounds("wt-create").is_some(), "the New worktree dialog opened");
    ui.click("wt-cancel");
    assert!(ui.bounds("wt-create").is_none());
    assert!(ui.close());

    let sub = root.join("app");
    std::fs::create_dir_all(&sub).unwrap();
    let mut ui = Ui::open(cfg, &sub);
    ui.ws_menu(0);
    ui.click("ws-m-worktree");
    assert!(ui.bounds("wt-create").is_none(), "no worktree dialog outside a repository root");
    ui.click("confirm-ok");
    let (open, active) = ui.open_roots();
    assert!(cosmo_core::git::same_path(active.as_ref().unwrap(), &root), "the repository was opened: {active:?}");
    assert_eq!(open.len(), 2, "next to the folder");
    ui.ws_menu(1);
    ui.click("ws-m-worktree");
    assert!(ui.bounds("wt-create").is_some(), "and its + opens the dialog");
    assert!(ui.close());
}

/// Sessions running when Cosmo quits come back only in a trusted
/// workspace, and only the ones this Cosmo noted as running: a run record
/// that arrives with the repository (here: a copy under a new id) is never
/// started by itself.
#[test]
fn only_known_sessions_resume_and_only_when_trusted() {
    let Some(_g) = setup() else { return };
    let root = untrusted_repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let mut ui = Ui::open(cfg.clone(), &root);
    // A git repository not trusted: "Trust …?" is asked; not now.
    ui.decline_trust();
    // A plain session (it starts again even without a conversation to resume).
    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session", 60, |ui| ui.runs().first().is_some_and(|r| r.state.is_live()));
    let id = ui.runs()[0].id.clone();
    assert!(ui.close());

    // A planted record: the same session under another id, marked running.
    let runs = root.join(".cosmo/runs");
    let text = std::fs::read_to_string(runs.join(format!("{id}.run.json"))).unwrap();
    std::fs::write(runs.join("r-planted.run.json"), text.replace(&id, "r-planted")).unwrap();

    // Not trusted: nothing starts.
    let mut ui = Ui::open(cfg.clone(), &root);
    ui.pump(500);
    assert!(ui.runs().iter().all(|r| !r.state.is_live()), "{:?}", ui.runs());
    assert!(ui.close());

    // Trusted (as "Trust project" does): only its own session comes back.
    cosmo_core::config::workspace_trust::set_trusted(&root, true).unwrap();
    let mut ui = Ui::open(cfg, &root);
    ui.pump(500);
    let live: Vec<String> = ui.runs().into_iter().filter(|r| r.state.is_live() || r.state == RunState::Queued).map(|r| r.id).collect();
    assert_eq!(live, vec![id.clone()], "only this Cosmo's own session came back");
    assert!(ui.close());
}

/// A repository's own worktree scripts wait for trust: opening it asks
/// once, and until it is trusted no setup script runs. Deleting a worktree
/// asks first, then removes it with its uncommitted and git-ignored files.
#[test]
fn repo_scripts_wait_for_trust_and_worktree_delete_asks() {
    let Some(_g) = setup() else { return };
    let root = untrusted_repo();
    let tools = temp("cosmo-ui-tools");
    let wt_base = temp("cosmo-ui-wt");
    std::fs::create_dir_all(root.join(".cosmo")).unwrap();
    let script = if cfg!(windows) { "echo ran> setup-ran.txt" } else { "echo ran > setup-ran.txt" };
    std::fs::write(root.join(".cosmo/worktree.json"), serde_json::json!({ "setup": [script] }).to_string()).unwrap();
    std::fs::write(root.join(".git/info/exclude"), ".env\n").unwrap();
    let mut ui = Ui::open(config(&fake_agent(&tools), &wt_base), &root);
    assert!(ui.bounds("confirm-ok").is_some(), "asked whether to trust it");
    ui.click("confirm-cancel");
    assert!(ui.bounds("confirm-ok").is_none());
    assert!(!cosmo_core::config::workspace_trust::is_trusted(&root));

    ui.new_task("Untrusted setup [exit]", true);
    ui.wait("the worktree run", 60, |ui| ui.runs().first().is_some_and(|r| r.branch.is_some() && r.state == RunState::Done));
    let wt = cosmo_core::worktrees::list(&root).into_iter().find(|w| !w.is_main).expect("a worktree").path;
    assert!(!wt.join("setup-ran.txt").exists(), "the setup script did not run");

    std::fs::write(wt.join("notes.txt"), "draft\n").unwrap();
    std::fs::write(wt.join(".env"), "SECRET=1\n").unwrap();
    let row = format!("wt-{}", wt.to_string_lossy());
    ui.wait("the worktree row", 30, |ui| ui.bounds(&row).is_some());
    ui.right_click(&row);
    ui.click("wt-remove");
    ui.wait("the delete dialog", 30, |ui| ui.bounds("confirm-ok").is_some());
    assert!(wt.exists(), "nothing deleted before the answer");
    ui.click("confirm-ok");
    ui.wait("the worktree to go", 60, |_| !wt.exists());
    assert!(ui.close());
}

/// Several workspaces in one window: the header's + adds one (from the
/// recent list); an agent in the first keeps running while the second is
/// in front, its question counts in the Inbox and is answered from there;
/// a click on its sidebar row brings the first back. Closing a workspace
/// with a running agent asks first; a restart restores both and the one
/// in front; closing one with only a terminal asks, then ends the shell.
#[test]
fn several_workspaces_side_by_side() {
    use cosmo_core::git::same_path;
    let Some(_g) = setup() else { return };
    // Not trusted: after a restart no session starts again by itself.
    let (a, b) = (untrusted_repo(), untrusted_repo());
    let tools = temp("cosmo-ui-tools");
    let mut cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    cfg.recent = vec![b.clone()];
    let mut ui = Ui::open(cfg.clone(), &a);
    ui.decline_trust();
    assert!(ui.bounds("new-term").is_none() && ui.bounds("new-wt").is_none(), "the header has only Add workspace");

    // An agent in A asks a question; meanwhile B is added and comes to the front.
    ui.new_task("Ask job [ask]", false);
    let run = ui.titled("Ask job [ask]").expect("the run").id;
    ui.click("add-ws");
    ui.click("ws-recent-0");
    ui.decline_trust();
    let (open, active) = ui.open_roots();
    assert_eq!(open.len(), 2, "both open: {open:?}");
    assert!(same_path(&open[0], &a) && same_path(&open[1], &b), "in the order they opened");
    assert!(same_path(active.as_ref().unwrap(), &b), "B is in front");
    assert!(ui.runs().is_empty(), "B's pages show B");
    assert!(ui.bounds(&format!("run-{run}")).is_some(), "A's run is still listed");

    // A keeps running in the background: its question reaches the Inbox.
    let a_run = |ui: &mut Ui| ui.read(|s| s.open_list().iter().find(|w| !w.active).and_then(|w| w.run(&run)).cloned());
    ui.wait("A's question", 60, |ui| a_run(ui).is_some_and(|r| r.state == RunState::Waiting) && ui.read(|s| s.inbox_total()) == 1);
    assert!(ui.inbox().is_empty(), "the question is A's, not B's");
    let item = ui.read(|s| s.open_list().iter().flat_map(|w| w.inbox.to_vec()).find(|i| i.state == InboxState::Open)).expect("the question");
    ui.keys("ctrl-i");
    ui.click_text(&format!("iq-{}", item.id));
    ui.type_text("Postgres");
    ui.keys("enter");
    ui.wait("A's agent to go on", 60, |ui| a_run(ui).is_some_and(|r| r.state == RunState::Idle));
    let answered = ui.read(|s| s.open_list().iter().flat_map(|w| w.inbox.to_vec()).find(|i| i.id == item.id)).map(|i| i.state);
    assert_eq!(answered, Some(InboxState::Answered), "answered in A");
    assert!(same_path(ui.open_roots().1.as_ref().unwrap(), &b), "B stayed in front");
    ui.keys("escape");

    // A click on A's run brings A to the front with it.
    ui.click(&format!("run-{run}"));
    assert!(same_path(ui.open_roots().1.as_ref().unwrap(), &a), "A is in front");
    assert_eq!(ui.read(|s| s.selected_run.clone()), Some(run.clone()));
    assert!(ui.shows_session(&run));

    // Closing A asks first (its agent runs); Cancel keeps it.
    ui.right_click("ws-row-0");
    ui.click("ws-m-close");
    assert!(ui.bounds("confirm-ok").is_some(), "asks before stopping the agent");
    ui.click("confirm-cancel");
    assert_eq!(ui.open_roots().0.len(), 2, "still open");
    assert!(ui.titled("Ask job [ask]").is_some_and(|r| r.state.is_live()), "still running");

    // A restart restores both, A in front.
    assert!(ui.close());
    let mut ui = Ui::restart(cfg);
    // Asked again (once per start) about both; not now.
    ui.decline_trust();
    ui.decline_trust();
    let (open, active) = ui.open_roots();
    assert_eq!(open.len(), 2, "both came back: {open:?}");
    assert!(same_path(&open[0], &a) && same_path(&open[1], &b));
    assert!(same_path(active.as_ref().unwrap(), &a), "A in front again");
    assert!(ui.titled("Ask job [ask]").is_some(), "with its session");

    // B with a terminal: closing asks, then ends it; A stays, in front.
    ui.ws_menu(1);
    ui.click("ws-m-terminal");
    assert!(same_path(ui.open_roots().1.as_ref().unwrap(), &b), "the terminal opened in B");
    // Its shell starts off the window's thread, a moment after.
    let started = |ui: &mut Ui| ui.read(|s| s.shells.as_ref().and_then(|x| x.list().first().and_then(|t| t.session.clone())));
    ui.wait("B's shell", 20, |ui| started(ui).is_some());
    let shell = started(&mut ui).expect("B's shell");
    ui.hover("ws-row-1");
    ui.click("ws-close-1");
    assert!(ui.bounds("confirm-ok").is_some(), "asks before closing the terminal");
    ui.click("confirm-ok");
    let (open, active) = ui.open_roots();
    assert_eq!(open.len(), 1);
    assert!(same_path(active.as_ref().unwrap(), &a), "A is in front");
    ui.wait("B's shell to end", 20, |_| shell.try_wait().is_some());

    // A has nothing running now: it closes without asking, to the welcome screen.
    ui.hover("ws-row-0");
    ui.click("ws-close-0");
    assert!(ui.bounds("confirm-ok").is_none());
    assert!(ui.read(|s| s.ws.is_none()) && ui.bounds("open-folder").is_some(), "the welcome screen");
    assert!(ui.close());
}

/// Chat text selects with the mouse and Ctrl+C copies it; an agent's
/// right-click menu in the sidebar removes it after the app's own dialog:
/// Cancel keeps it, Remove agent stops it (its process tree ends) and drops
/// the session and its files.
#[test]
fn chat_text_copies_and_sidebar_removes_an_agent() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    let gc = exe("gc-fake");
    let mut ui = Ui::open(cfg, &root);

    // A drag over the agent's last words selects them; Ctrl+C copies.
    ui.new_task("Quick job [exit]", false);
    ui.wait("the quick run", 60, |ui| ui.titled("Quick job [exit]").is_some_and(|r| r.state == RunState::Done));
    let quick = ui.titled("Quick job [exit]").unwrap().id;
    let st = ui.state();
    let q2 = quick.clone();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, _| {
            s.selected_run = Some(q2);
            s.place = crate::state::Place::Agents;
        })
    });
    ui.pump(200);
    let ix = ui.chat_ix(&quick, |i| matches!(i, ChatItem::Done { .. })).expect("the Done line");
    let b = ui.bounds(&format!("done-text-{ix}")).expect("the Done text on screen");
    let y = b.center().y;
    ui.cx.simulate_mouse_down(gpui_kit::point(b.origin.x + gpui_kit::px(1.), y), gpui_kit::MouseButton::Left, Modifiers::none());
    ui.cx.simulate_mouse_move(gpui_kit::point(b.origin.x + b.size.width - gpui_kit::px(1.), y), Some(gpui_kit::MouseButton::Left), Modifiers::none());
    ui.cx.simulate_mouse_up(gpui_kit::point(b.origin.x + b.size.width - gpui_kit::px(1.), y), gpui_kit::MouseButton::Left, Modifiers::none());
    ui.frame();
    ui.keys("ctrl-c");
    let copied = ui.cx.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
    assert_eq!(copied, "fake finished");

    // A drag in the changes panel beside the chat selects none of the chat.
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, _| s.prefs.changes_open = true));
    ui.pump(200);
    let panel = ui.bounds("changes-panel").expect("the changes panel");
    // At the height of the chat's text: the drag must not reach across to it.
    let y = ui.bounds(&format!("done-text-{ix}")).expect("the Done text").center().y;
    ui.cx.write_to_clipboard(gpui_kit::ClipboardItem::new_string("untouched".into()));
    ui.cx.simulate_mouse_down(gpui_kit::point(panel.origin.x + gpui_kit::px(20.), y), gpui_kit::MouseButton::Left, Modifiers::none());
    ui.cx.simulate_mouse_move(gpui_kit::point(panel.origin.x + gpui_kit::px(200.), y), Some(gpui_kit::MouseButton::Left), Modifiers::none());
    ui.cx.simulate_mouse_up(gpui_kit::point(panel.origin.x + gpui_kit::px(200.), y), gpui_kit::MouseButton::Left, Modifiers::none());
    ui.frame();
    ui.keys("ctrl-c");
    let copied = ui.cx.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
    assert!(!copied.contains("fake finished"), "the chat's text was not selected: {copied:?}");
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, _| s.prefs.changes_open = false));

    // A running agent: right-click › Remove agent asks in the app's dialog.
    ui.new_task("Remove me [child]", false);
    ui.wait("the grandchild", 60, |_| running(&gc));
    let run = ui.titled("Remove me [child]").unwrap().id;
    let row = format!("run-{run}");
    ui.right_click(&row);
    ui.click("run-m-remove");
    ui.pump(100);
    assert!(ui.bounds("confirm-ok").is_some(), "asks before removing");
    ui.click("confirm-cancel");
    ui.pump(100);
    assert!(ui.bounds("confirm-ok").is_none(), "the dialog closed");
    assert!(ui.titled("Remove me [child]").is_some_and(|r| r.state.is_live()), "Cancel keeps it running");

    ui.right_click(&row);
    ui.click("run-m-remove");
    ui.pump(100);
    ui.click("confirm-ok");
    ui.pump(200);
    assert!(ui.runs().iter().all(|r| r.id != run), "the session left the list");
    assert!(ui.bounds(&row).is_none(), "and the sidebar");
    let deadline = Instant::now() + Duration::from_secs(15);
    while running(&gc) {
        assert!(Instant::now() < deadline, "the removed agent kept running");
        ui.pump(200);
    }
    assert!(!root.join(format!(".cosmo/runs/{run}.run.json")).exists(), "its record is deleted");
    assert!(ui.runs().iter().any(|r| r.id == quick), "the other session stays");
    assert!(ui.close());
}

/// Agent status (done / unseen, toasts and keys): a session that
/// finishes while another one is on screen is "done, unseen" and gets a
/// "finished" toast; a click on the toast opens it and it is seen. Ctrl+/
/// shows the keymap; Ctrl+Shift+Down goes to the most urgent session first;
/// Alt+1..9 (Ctrl on macOS) picks a session of the workspace by its place
/// in the sidebar.
#[test]
fn finished_out_of_sight_is_unseen_until_opened() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.new_task("Quiet job [exit]", false);
    ui.wait("the first run", 60, |ui| ui.titled("Quiet job [exit]").is_some_and(|r| r.state == RunState::Done));
    let first = ui.titled("Quiet job [exit]").unwrap();
    assert!(!first.unseen, "it finished on screen: seen");

    ui.new_task("Background job [ask] [exit]", false);
    ui.wait("the question", 60, |ui| ui.inbox().iter().any(|i| i.kind == InboxKind::Question && i.state == InboxState::Open));
    let second = ui.titled("Background job [ask] [exit]").unwrap().id;
    // The user looks at the first session while the second one goes on.
    ui.click(&format!("run-{}", first.id));
    ui.pump(500);
    let q = ui.inbox().into_iter().find(|i| i.kind == InboxKind::Question && i.state == InboxState::Open).unwrap();
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, _| s.answer(&q.id, "Postgres").unwrap()));
    ui.wait("the second run", 60, |ui| ui.titled("Background job [ask] [exit]").is_some_and(|r| r.state == RunState::Done));
    ui.wait("done, unseen", 10, |ui| ui.titled("Background job [ask] [exit]").is_some_and(|r| r.unseen));
    assert!(!ui.titled("Quiet job [exit]").unwrap().unseen);
    ui.wait("the finished toast", 10, |ui| ui.bounds("need-open-0").is_some());

    // The toast opens it; seen on the next tick.
    ui.click("need-open-0");
    ui.wait("seen", 10, |ui| ui.titled("Background job [ask] [exit]").is_some_and(|r| !r.unseen));
    assert_eq!(ui.read(|s| s.selected_run.clone()).as_deref(), Some(second.as_str()));
    assert!(ui.bounds("need-open-0").is_none(), "the toast went");

    // The keymap overlay comes and goes.
    ui.keys("ctrl-/");
    assert!(ui.bounds("keymap-close").is_some(), "the keymap is open");
    ui.keys("escape");
    assert!(ui.bounds("keymap-close").is_none());

    // Next agent cycles from the one on screen; session digits follow the sidebar.
    ui.keys("ctrl-shift-down");
    assert_eq!(ui.read(|s| s.selected_run.clone()).as_deref(), Some(first.id.as_str()));
    let session = if cfg!(target_os = "macos") { "ctrl" } else { "alt" };
    ui.keys(&format!("{session}-1"));
    let top = ui.runs()[0].id.clone();
    assert_eq!(ui.read(|s| s.selected_run.clone()), Some(top), "the first row of the sidebar");
    assert!(ui.close());
}

/// A fake agent that starts like Claude (SessionStart names its
/// transcript) and then, for every typed line, has a turn the way Claude
/// reports one: UserPromptSubmit, its reply in the transcript, and its Stop
/// hook 8 s later, or once the test lets go of `.cosmo/runs/<id>.hold` (at
/// most 30 s), printing as it works meanwhile (a screen quiet for 5 s in a
/// turn reads as idle; a slow machine takes seconds to show the reply). It
/// never runs `cosmo done`.
fn turn_agent(dir: &Path) -> PathBuf {
    if cfg!(windows) {
        let script = dir.join("fake-turns.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n\
setlocal EnableDelayedExpansion\r\n\
set \"ME=%COSMO_WORKSPACE%\\.cosmo\\runs\\%COSMO_RUN_ID%\"\r\n\
set \"TX=!ME!.transcript.jsonl\"\r\n\
type nul >> \"!TX!\"\r\n\
set \"TXJ=!TX:\\=/!\"\r\n\
echo {\"hook_event_name\":\"SessionStart\",\"source\":\"startup\",\"transcript_path\":\"!TXJ!\"}> \"!ME!.start.json\"\r\n\
cosmo hook claude < \"!ME!.start.json\" >nul\r\n\
echo ready\r\n\
set N=0\r\n\
:loop\r\n\
set \"LINE=\"\r\n\
set /p LINE=\r\n\
if not defined LINE goto loop\r\n\
set /a N+=1\r\n\
echo !LINE!>> \"!ME!.typed.txt\"\r\n\
echo {\"hook_event_name\":\"UserPromptSubmit\",\"prompt\":\"x\"}> \"!ME!.turn.json\"\r\n\
cosmo hook claude < \"!ME!.turn.json\" >nul\r\n\
echo {\"type\":\"assistant\",\"uuid\":\"reply-!N!\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"Fine, thanks\"}]}}>> \"!TX!\"\r\n\
for /L %%i in (1,1,30) do (if %%i LEQ 8 (ping -n 2 127.0.0.1 >nul & echo working %%i) else (if exist \"!ME!.hold\" (ping -n 2 127.0.0.1 >nul & echo working %%i)))\r\n\
echo {\"hook_event_name\":\"Stop\"}> \"!ME!.stop.json\"\r\n\
cosmo hook claude < \"!ME!.stop.json\" >nul\r\n\
echo replied\r\n\
goto loop\r\n",
        )
        .unwrap();
        script
    } else {
        let script = dir.join("fake-turns.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
ME=\"$COSMO_WORKSPACE/.cosmo/runs/$COSMO_RUN_ID\"\n\
TX=\"$ME.transcript.jsonl\"\n\
: >> \"$TX\"\n\
printf '{\"hook_event_name\":\"SessionStart\",\"source\":\"startup\",\"transcript_path\":\"%s\"}' \"$TX\" > \"$ME.start.json\"\n\
cosmo hook claude < \"$ME.start.json\" > /dev/null\n\
echo ready\n\
N=0\n\
while IFS= read -r LINE; do\n\
  [ -z \"$LINE\" ] && continue\n\
  N=$((N+1))\n\
  echo \"$LINE\" >> \"$ME.typed.txt\"\n\
  echo '{\"hook_event_name\":\"UserPromptSubmit\",\"prompt\":\"x\"}' > \"$ME.turn.json\"\n\
  cosmo hook claude < \"$ME.turn.json\" > /dev/null\n\
  printf '{\"type\":\"assistant\",\"uuid\":\"reply-%s\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"Fine, thanks\"}]}}\\n' \"$N\" >> \"$TX\"\n\
  i=0; while [ $i -lt 30 ] && { [ $i -lt 8 ] || [ -e \"$ME.hold\" ]; }; do sleep 1; i=$((i+1)); echo working $i; done\n\
  echo '{\"hook_event_name\":\"Stop\"}' > \"$ME.stop.json\"\n\
  cosmo hook claude < \"$ME.stop.json\" > /dev/null\n\
  echo replied\n\
done\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }
}

/// The chat's working row follows the session as it is now, as the chat
/// reads its working state from the live session: a new session with no
/// message sits idle at its prompt (no row, never Working); a turn shows
/// the row while it runs, and the row goes when the turn ends (its reply
/// arrived before the turn's end, so the chat itself did not change then).
#[test]
fn chat_working_row_follows_the_turn() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the new session", 30, |ui| !ui.runs().is_empty());
    ui.click("v-chat");
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        ui.pump(100);
        let r = ui.runs()[0].clone();
        assert_ne!(r.state, RunState::Working, "a new session without a message is not working");
        assert!(ui.bounds("chat-working").is_none(), "no working row before a turn ({:?}, starting: {})", r.state, r.starting);
        if !r.starting && r.state == RunState::Idle {
            break;
        }
        assert!(Instant::now() < deadline, "the session never came up: {:?}\n{}", r.state, ui.log(&r.id));
    }
    let run = ui.runs()[0].id.clone();
    // The turn lasts until the test has looked (a slow machine shows the
    // reply late).
    let hold = root.join(format!(".cosmo/runs/{run}.hold"));
    std::fs::write(&hold, "").unwrap();

    ui.click_text("composer");
    ui.type_text("nasilsin");
    ui.keys("enter");
    // The reply (the transcript) and the turn's start (the hook, then the
    // next state tick) come by different ways: on a busy machine the reply
    // can show a moment before the state follows, so both are waited for.
    ui.wait("the reply, inside the turn", 30, |ui| {
        ui.chat(&run).iter().any(|i| matches!(i, ChatItem::AgentText { text } if text == "Fine, thanks"))
            && ui.runs()[0].state == RunState::Working
    });
    assert!(ui.bounds("chat-working").is_some(), "the turn runs: the working row shows");
    std::fs::remove_file(&hold).unwrap();
    ui.wait("the turn to end", 30, |ui| ui.runs()[0].state == RunState::Idle);
    ui.pump(500);
    assert!(ui.bounds("chat-working").is_none(), "the turn ended: no working row");
    assert!(ui.close());
}

/// Shift+Tab in the chat's message box cycles Claude's permission mode, as
/// in its own terminal ("mode" key for Claude sends Shift+Tab to the
/// agent): the text field's own Shift+Tab (outdent) must not take it. The
/// new mode shows at once and is typed into the agent at its prompt.
#[test]
fn shift_tab_in_the_composer_cycles_the_access_mode() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session at its prompt", 60, |ui| ui.runs().first().is_some_and(|r| !r.starting && r.state == RunState::Idle));
    let run = ui.runs()[0].clone();
    // Started in accept edits (the default access for new sessions).
    assert_eq!(run.permission, cosmo_core::providers::Permission::Auto);
    ui.click("v-chat");
    ui.click_text("composer");
    ui.keys("shift-tab");
    ui.pump(200);
    assert_eq!(ui.runs()[0].permission, cosmo_core::providers::Permission::Plan, "accept edits → plan");
    ui.wait("the mode typed into the agent", 20, |ui| ui.chat(&run.id).iter().any(|i| matches!(i, ChatItem::Status { .. })));
    ui.keys("shift-tab");
    ui.pump(200);
    assert_eq!(ui.runs()[0].permission, cosmo_core::providers::Permission::Cli, "plan → default");
    assert!(ui.close());
}

/// Ctrl+V with a copied image (a screenshot comes as a bitmap) puts it in
/// the message as `@path` to a PNG saved with the session's files, and the
/// agent gets that path with the text.
#[test]
fn ctrl_v_pastes_a_copied_image_into_the_message() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);

    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session at its prompt", 60, |ui| ui.runs().first().is_some_and(|r| !r.starting && r.state == RunState::Idle));
    let run = ui.runs()[0].id.clone();
    ui.click("v-chat");
    ui.click_text("composer");
    ui.type_text("look at");

    let img = image::RgbImage::from_pixel(4, 3, image::Rgb([10, 200, 90]));
    let mut bmp = std::io::Cursor::new(Vec::new());
    img.write_to(&mut bmp, image::ImageFormat::Bmp).unwrap();
    ui.cx.write_to_clipboard(gpui_kit::ClipboardItem::new_image(&gpui_kit::Image::from_bytes(gpui_kit::ImageFormat::Bmp, bmp.into_inner())));
    ui.keys("ctrl-v");
    ui.pump(500);
    ui.keys("enter");

    let typed = root.join(format!(".cosmo/runs/{run}.typed.txt"));
    ui.wait("the message with the image", 30, |_| std::fs::read_to_string(&typed).is_ok_and(|t| t.contains("pasted-")));
    // The image waited above the box (not in the draft) and went after the text.
    let sent = std::fs::read_to_string(&typed).unwrap();
    let at = sent.find("look at").expect("the text");
    let line = sent[at..].lines().find(|l| l.contains("pasted-")).unwrap().trim().to_string();
    assert!(line.starts_with('@') && !line.contains("look at"), "the image on its own line, after the text: {sent}");
    let path = line.trim_start_matches('@').split_whitespace().next().unwrap().to_string();
    assert!(path.ends_with(".png"), "{path}");
    let saved = image::load_from_memory(&std::fs::read(&path).expect("the pasted image is on disk")).unwrap();
    assert_eq!((saved.width(), saved.height()), (4, 3));
    assert!(ui.close());
}
