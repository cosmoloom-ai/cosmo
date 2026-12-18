//! The app's own updates (`cosmo_core::update`): updater with
//! Settings. A release build checks a little after it opens and
//! every hour; a check that failed (no network yet) is retried within a
//! minute, then less and less often (Settings → General → Updates: Off /
//! Check / Automatic, the channel and the update delay). In Automatic a newer version is
//! downloaded, checked and installed when Cosmo quits; in Check, Cosmo
//! says so and downloads when asked. Once one is ready the status bar shows
//! Pill, "Restart to update". After an update, its release notes
//! show once (What's new, [`WhatsNew`]).
//!
//! A manual check never downloads or installs by itself, and nothing here
//! runs in tests or in a build from source. A release whose manifest is not
//! signed with this build's update key is refused (`up::Refused`), and the
//! reason shows in Settings.

use crate::i18n::{t, tf};
use crate::state::AppState;
use cosmo_core::config::AppConfig;
use cosmo_core::update::{self as up, Channel, Install, Outcome, UpdateMode};
use gpui_kit::component::text::{TextView, TextViewState};
use gpui_kit::*;
use std::time::Duration;

/// Held while the files beside the install change: the start's clean-up
/// (on its own thread, since `<install>.old` is a whole previous version),
/// a download being staged, and the update going in as the app quits.
/// None of them ever works on the others' half-done files.
static BESIDE: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn beside_turn() -> std::sync::MutexGuard<'static, ()> {
    BESIDE.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Debug, PartialEq)]
pub enum Phase {
    Idle,
    /// A build from source (or `COSMO_NO_UPDATE`): no updates.
    Unavailable,
    Checking,
    UpToDate,
    /// A newer version this install can apply.
    Available,
    /// A newer version only the package manager can install (a `.deb`).
    Manual,
    /// Newer, but within the update delay until this time.
    Held(i64),
    Downloading,
    Ready,
    Failed(String),
}

pub struct Updater {
    state: Entity<AppState>,
    pub phase: Phase,
    pub offer: Option<up::Offer>,
    pub ready: Option<up::Ready>,
    /// When the last check ended (seconds since 1970) and how many in a
    /// row have failed (`up::next_check_in`).
    pub checked: Option<i64>,
    fails: u32,
    install: Install,
    /// This program, as it was when the app started (on Windows an update
    /// renames the running file aside, so it is read before).
    exe: std::path::PathBuf,
    /// "Restart to update": open the app again after installing.
    relaunch: bool,
    /// The version a "available" notice was shown for (once each).
    told: Option<String>,
    /// The last run's update did not apply: what to say about it.
    apply_failed: Option<String>,
    _clock: Option<Task<()>>,
}

struct Handle(Entity<Updater>);

impl Global for Handle {}

/// The app's updater (none before the window opens).
pub fn get(cx: &App) -> Option<Entity<Updater>> {
    cx.try_global::<Handle>().map(|h| h.0.clone())
}

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Make the updater and start its clock (release builds only).
pub fn install(state: Entity<AppState>, cx: &mut App) -> Entity<Updater> {
    let u = cx.new(|cx| Updater::new(state, cx));
    cx.set_global(Handle(u.clone()));
    u
}

impl Updater {
    fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let live = up::enabled() && !cfg!(test);
        let here = up::Surroundings::here();
        // A copy this user can't write to is only told about updates.
        let install = up::detect_install(&here, up::os()).writable();
        let dir = AppConfig::dir();
        // The update the last run left to be put in place: did it apply?
        let applied = if live { up::take_applied(&dir, up::CURRENT) } else { None };
        let mut apply_failed = None;
        let ready = if live { up::ready(&dir, up::CURRENT) } else { None };
        if live {
            let (dir, keep_staged) = (dir.clone(), ready.is_some());
            let root = install.root().map(std::path::Path::to_path_buf);
            let set_aside = match &install {
                Install::Folder { dir: root } | Install::WindowsInstaller { dir: root } => Some(root.clone()),
                _ => None,
            };
            // Removing a whole previous version takes a while: not on the UI
            // thread. Staging and applying wait their turn ([`BESIDE`]).
            let spawned = std::thread::Builder::new().name("update-cleanup".into()).spawn(move || {
                let _turn = beside_turn();
                if !keep_staged {
                    // Installed (or given up): what was downloaded for it goes.
                    up::forget_ready(&dir);
                    let _ = std::fs::remove_dir_all(up::updates_dir(&dir));
                }
                if let Some(root) = root {
                    // The version an update replaced, and what an interrupted
                    // one left; a staged update that still waits stays.
                    up::clean_beside(&root, keep_staged);
                }
                if let Some(root) = set_aside {
                    // Programs the update set aside while they still ran.
                    up::sweep_set_aside(&root);
                }
            });
            if let Err(e) = spawned {
                cosmo_core::store::log_warn(&format!("update clean-up: {e}"));
            }
        }
        if let Some(a) = applied {
            if a.ok {
                if !a.error.is_empty() {
                    cosmo_core::store::log_warn(&format!("update to {}: {}", a.version, a.error));
                }
            } else {
                // Not silent: the log says why, a toast says it did not apply
                // (a still-staged update is offered again).
                let why = if a.error.is_empty() { t("update.apply_failed_unknown") } else { a.error.trim_end_matches('.').to_string() };
                cosmo_core::store::log_warn(&format!("update to {} did not apply ({} still runs): {why}", a.version, up::CURRENT));
                apply_failed = Some(tf("update.apply_failed", &[("version", &a.version), ("current", up::CURRENT), ("error", &why)]));
            }
        }
        if let Some(text) = apply_failed.clone() {
            // Once the window is up (a toast at start would be gone before
            // it shows); Settings › Updates keeps saying it.
            let state = state.clone();
            cx.spawn(async move |_, cx| {
                cx.background_executor().timer(Duration::from_secs(3)).await;
                state.update(cx, |s, cx| {
                    s.toast(text, true);
                    cx.notify();
                });
            })
            .detach();
        }
        let clock = live.then(|| {
            cx.spawn(async move |this, cx| {
                // A little after it opens, then on the hour.
                cx.background_executor().timer(Duration::from_secs(10)).await;
                loop {
                    if this.update(cx, |u, cx| u.tick(cx)).is_err() {
                        break;
                    }
                    cx.background_executor().timer(Duration::from_secs(60)).await;
                }
            })
        });
        Self {
            state,
            phase: if !live { Phase::Unavailable } else if ready.is_some() { Phase::Ready } else { Phase::Idle },
            offer: None,
            ready,
            checked: None,
            fails: 0,
            install,
            exe: here.exe,
            relaunch: false,
            told: None,
            apply_failed,
            _clock: clock,
        }
    }

    fn prefs(&self, cx: &App) -> up::UpdatePrefs {
        self.state.read(cx).prefs.updates.clone()
    }

    /// A background check when one is due (not in Off).
    fn tick(&mut self, cx: &mut Context<Self>) {
        if self.prefs(cx).mode == UpdateMode::Off || matches!(self.phase, Phase::Checking | Phase::Downloading) {
            return;
        }
        let due = match self.checked {
            None => true,
            Some(at) => now() - at >= up::next_check_in(self.fails),
        };
        if due {
            self.check(false, cx);
        }
    }

    /// Look for a newer version. A manual check ("Check now") only tells;
    /// a background one in Automatic also downloads it.
    pub fn check(&mut self, manual: bool, cx: &mut Context<Self>) {
        if self.phase == Phase::Unavailable {
            if manual {
                self.toast(t("update.unavailable"), false, cx);
            }
            return;
        }
        if matches!(self.phase, Phase::Checking | Phase::Downloading) {
            return;
        }
        let prefs = self.prefs(cx);
        let before = std::mem::replace(&mut self.phase, Phase::Checking);
        cx.notify();
        let job = crate::ui::blocking(cx, move || up::check(&up::Http, up::CURRENT, &prefs, now()));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |u, cx| u.checked(res, manual, before, cx));
        })
        .detach();
    }

    fn checked(&mut self, res: Option<anyhow::Result<Outcome>>, manual: bool, before: Phase, cx: &mut Context<Self>) {
        self.checked = Some(now());
        let res = res.unwrap_or_else(|| Err(anyhow::anyhow!("update check stopped")));
        self.fails = if res.is_err() { self.fails.saturating_add(1) } else { 0 };
        match res {
            Ok(Outcome::UpToDate) => {
                self.offer = None;
                self.phase = if self.ready.is_some() { Phase::Ready } else { Phase::UpToDate };
                if manual {
                    self.toast(t("update.up_to_date"), false, cx);
                }
            }
            Ok(Outcome::Held { offer, until }) => {
                self.offer = Some(offer);
                self.phase = if self.ready.is_some() { Phase::Ready } else { Phase::Held(until) };
            }
            Ok(Outcome::Available(offer)) => {
                let version = offer.version.clone();
                let applies = up::choose(&offer.manifest, &up::target_key(), &self.install) != up::Download::Manual;
                self.offer = Some(offer);
                if self.ready.as_ref().is_some_and(|r| r.version == version) {
                    self.phase = Phase::Ready;
                } else if !applies {
                    self.phase = Phase::Manual;
                    self.tell(&version, manual, cx);
                } else {
                    self.phase = Phase::Available;
                    if !manual && self.prefs(cx).mode == UpdateMode::Auto {
                        self.download(cx);
                    } else {
                        self.tell(&version, manual, cx);
                    }
                }
            }
            Err(e) => {
                cosmo_core::store::log_warn(&format!("update check: {e:#}"));
                // A release refused for its signature is not a passing network
                // hiccup: Settings › Updates says so after a background check too.
                let refused = e.downcast_ref::<up::Refused>().is_some();
                self.phase = if self.ready.is_some() { Phase::Ready } else if manual || refused { Phase::Failed(format!("{e:#}")) } else { before };
                if manual {
                    self.toast(tf("update.check_failed", &[("error", &format!("{e:#}"))]), true, cx);
                }
            }
        }
        cx.notify();
        cx.refresh_windows();
    }

    /// Notice: once per version (always after "Check now").
    fn tell(&mut self, version: &str, manual: bool, cx: &mut Context<Self>) {
        if manual || self.told.as_deref() != Some(version) {
            self.told = Some(version.to_string());
            self.toast(tf("update.available_toast", &[("version", version)]), false, cx);
        }
    }

    fn toast(&self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    /// Download, check and stage the offered version.
    pub fn download(&mut self, cx: &mut Context<Self>) {
        let Some(offer) = self.offer.clone() else { return };
        if matches!(self.phase, Phase::Downloading | Phase::Unavailable) {
            return;
        }
        self.phase = Phase::Downloading;
        cx.notify();
        let install = self.install.clone();
        let job = crate::ui::blocking(cx, move || {
            let _turn = beside_turn();
            let dir = AppConfig::dir();
            let staged = up::stage(&up::Http, &offer, &install, &up::target_key(), &dir);
            if let Ok(Some(_)) = &staged {
                // Release notes: shown on the first start of the new version.
                up::save_notes(&dir, &offer.version, &offer.notes);
            }
            staged
        });
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |u, cx| {
                match res {
                    Some(Ok(Some(ready))) => {
                        let v = ready.version.clone();
                        u.ready = Some(ready);
                        u.apply_failed = None;
                        u.phase = Phase::Ready;
                        u.toast(tf("update.ready_toast", &[("version", &v)]), false, cx);
                    }
                    Some(Ok(None)) => u.phase = Phase::Manual,
                    Some(Err(e)) => {
                        cosmo_core::store::log_warn(&format!("update download: {e:#}"));
                        u.phase = Phase::Failed(format!("{e:#}"));
                        u.toast(tf("update.download_failed", &[("error", &format!("{e:#}"))]), true, cx);
                    }
                    None => u.phase = Phase::Failed(String::new()),
                }
                cx.notify();
                cx.refresh_windows();
            });
        })
        .detach();
    }

    /// "Skip Delay Once" for the held version.
    pub fn skip_delay(&mut self, cx: &mut Context<Self>) {
        let Some(v) = self.offer.as_ref().map(|o| o.version.clone()) else { return };
        self.state.update(cx, |s, _| {
            s.prefs.updates.skip_delay_for = Some(v);
            s.save_prefs();
        });
        self.check(true, cx);
    }

    /// The release page of the offered version (or of this one).
    pub fn page(&self) -> String {
        self.offer.as_ref().map(|o| o.page.clone()).unwrap_or_else(|| format!("{}/tag/v{}", up::releases_url(), up::CURRENT))
    }

    /// The status bar's pill: its text and what a click does.
    pub fn pill(&self) -> Option<(String, PillAction)> {
        let v = self.offer.as_ref().map(|o| o.version.clone()).or_else(|| self.ready.as_ref().map(|r| r.version.clone())).unwrap_or_default();
        match self.phase {
            Phase::Ready => Some((t("update.pill_restart"), PillAction::Restart)),
            Phase::Available => Some((tf("update.pill_available", &[("version", &v)]), PillAction::Download)),
            Phase::Manual => Some((tf("update.pill_manual", &[("version", &v)]), PillAction::OpenPage)),
            Phase::Downloading => Some((t("update.pill_downloading"), PillAction::None)),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum PillAction {
    Restart,
    Download,
    OpenPage,
    None,
}

/// The pill was clicked.
pub fn pill_click(action: PillAction, window: &mut Window, cx: &mut App) {
    let Some(u) = get(cx) else { return };
    match action {
        PillAction::Restart => window.dispatch_action(Box::new(crate::RestartToUpdate), cx),
        PillAction::Download => u.update(cx, |u, cx| u.download(cx)),
        PillAction::OpenPage => {
            let page = u.read(cx).page();
            cx.open_url(&page);
        }
        PillAction::None => {}
    }
}

/// "Restart to update": the app quits (asking first while agents run) and
/// opens again on the new version. `false`: nothing is ready (a staged
/// copy that went missing is downloaded again).
pub fn want_restart(cx: &mut App) -> bool {
    let Some(u) = get(cx) else { return false };
    u.update(cx, |u, cx| {
        if u.ready.is_some() && up::ready(&AppConfig::dir(), up::CURRENT).is_none() {
            up::forget_ready(&AppConfig::dir());
            u.ready = None;
            u.phase = if u.offer.is_some() { Phase::Available } else { Phase::Idle };
            cx.notify();
        }
        u.relaunch = u.ready.is_some();
        u.relaunch
    })
}

/// The app is quitting: put a ready update in place now (Automatic, or
/// after "Restart to update"), from this process, then open the new
/// version when asked to. If it does not go in, the old version stays
/// whole, the reason is noted, and the next start (the old version,
/// opened again) says so.
pub fn on_quit(cx: &mut App) {
    if cfg!(test) || !up::enabled() {
        return;
    }
    // One helper per run, however often quitting is reported.
    static STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if STARTED.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let Some(u) = get(cx) else { return };
    let (ready, relaunch, install, auto, downloading) = {
        let u = u.read(cx);
        (u.ready.clone(), u.relaunch, u.install.clone(), u.prefs(cx).mode == UpdateMode::Auto, u.phase == Phase::Downloading)
    };
    let Some(ready) = ready else { return };
    if !relaunch && !auto {
        return;
    }
    STARTED.store(true, std::sync::atomic::Ordering::Relaxed);
    let exe = u.read(cx).exe.clone();
    let dir = AppConfig::dir();
    if downloading {
        // A newer version is being staged over the same `<install>.new`
        // right now: putting the ready one in could take half of either.
        // It stays staged (or the newer one replaces it) for the next quit.
        cosmo_core::store::log_warn(&format!("update to {}: not put in place, a newer version was still downloading", ready.version));
    } else {
        let _turn = beside_turn();
        match up::apply(&ready, &dir) {
            Ok(()) => up::note_applied(&dir, &ready.version, None),
            Err(e) => {
                cosmo_core::store::log_warn(&format!("update to {}: {e:#}", ready.version));
                up::note_applied(&dir, &ready.version, Some(&format!("{e:#}")));
            }
        }
    }
    if relaunch && let Err(e) = up::relaunch(&up::relaunch_target(&install, &exe), &dir) {
        cosmo_core::store::log_warn(&format!("update: {e:#}"));
    }
}

// ---- Settings → General → Updates ---------------------------------------------------

/// Updates block in Settings → General (Settings › Updates).
pub struct UpdatesSettings {
    state: Entity<AppState>,
    _subs: Vec<Subscription>,
}

impl UpdatesSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut subs = vec![cx.observe(&state, |_, _, cx| cx.notify())];
        if let Some(u) = get(cx) {
            subs.push(cx.observe(&u, |_, _, cx| cx.notify()));
        }
        Self { state, _subs: subs }
    }

    fn set(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut up::UpdatePrefs)) {
        self.state.update(cx, |s, cx| {
            f(&mut s.prefs.updates);
            s.save_prefs();
            cx.notify();
        });
    }

    fn status(&self, cx: &App) -> String {
        let Some(u) = get(cx) else { return t("update.unavailable") };
        let u = u.read(cx);
        let v = u.offer.as_ref().map(|o| o.version.clone()).or_else(|| u.ready.as_ref().map(|r| r.version.clone())).unwrap_or_default();
        match &u.phase {
            Phase::Unavailable => t("update.unavailable"),
            Phase::Idle => t("update.not_checked"),
            Phase::Checking => t("update.checking"),
            Phase::UpToDate => t("update.up_to_date"),
            Phase::Available => tf("update.available", &[("version", &v)]),
            Phase::Manual => tf("update.manual", &[("version", &v)]),
            Phase::Held(until) => tf("update.held", &[("version", &v), ("date", &day(*until))]),
            Phase::Downloading => tf("update.downloading", &[("version", &v)]),
            Phase::Ready => u.apply_failed.clone().unwrap_or_else(|| tf("update.ready", &[("version", &v)])),
            Phase::Failed(e) if e.is_empty() => t("update.failed"),
            Phase::Failed(e) => tf("update.check_failed", &[("error", e)]),
        }
    }
}

fn day(secs: i64) -> String {
    up::day(secs)
}

/// What the Updates block of Settings › General asks (`ui/settings/general.js`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum UpdatesOp {
    Mode { v: String },
    Channel { v: String },
    Delay { d: u32 },
    Check,
    Download,
    Restart,
    Skip,
    Page,
    Notes,
}

const MODES: [(UpdateMode, &str); 3] = [(UpdateMode::Off, "update.mode_off"), (UpdateMode::Check, "update.mode_check"), (UpdateMode::Auto, "update.mode_auto")];
const CHANNELS: [(Channel, &str); 2] = [(Channel::Stable, "update.channel_stable"), (Channel::Preview, "update.channel_preview")];

impl UpdatesSettings {
    /// The block for the script: the version, where an update stands, the
    /// actions that apply now, and the three choices.
    pub fn snapshot(&self, cx: &App) -> serde_json::Value {
        let prefs = &self.state.read(cx).prefs.updates;
        let phase = get(cx).map(|u| u.read(cx).phase.clone()).unwrap_or(Phase::Unavailable);
        let pick = |list: Vec<(String, String, bool)>| list.into_iter().map(|(id, label, on)| serde_json::json!({ "id": id, "label": label, "on": on })).collect::<Vec<_>>();
        let delays = up::DELAY_DAYS
            .iter()
            .map(|&d| {
                let label = match d {
                    0 => t("update.delay_none"),
                    1 => t("update.delay_day"),
                    _ => tf("update.delay_days", &[("n", &d.to_string())]),
                };
                (d.to_string(), label, prefs.delay_days == d)
            })
            .collect();
        serde_json::json!({
            "version": tf("update.version", &[("version", up::CURRENT)]),
            "status": self.status(cx),
            "checking": phase == Phase::Checking,
            "busy": matches!(phase, Phase::Checking | Phase::Downloading),
            "next": match phase {
                Phase::Available => Some("download"),
                Phase::Ready => Some("restart"),
                Phase::Held(_) => Some("skip"),
                Phase::Manual => Some("page"),
                _ => None,
            },
            "modes": pick(MODES.iter().map(|(m, k)| (k.to_string(), t(k), prefs.mode == *m)).collect()),
            "channels": pick(CHANNELS.iter().map(|(c, k)| (k.to_string(), t(k), prefs.channel == *c)).collect()),
            "delays": pick(delays),
        })
    }

    pub fn act(&mut self, op: UpdatesOp, window: &mut Window, cx: &mut Context<Self>) {
        match op {
            UpdatesOp::Mode { v } => {
                if let Some((m, _)) = MODES.iter().find(|(_, k)| *k == v) {
                    let m = *m;
                    self.set(cx, |p| p.mode = m);
                }
            }
            UpdatesOp::Channel { v } => {
                let Some((c, _)) = CHANNELS.iter().find(|(_, k)| *k == v) else { return };
                let c = *c;
                self.set(cx, |p| p.channel = c);
                if let Some(u) = get(cx) {
                    u.update(cx, |u, cx| {
                        u.offer = None;
                        if u.phase != Phase::Unavailable {
                            u.checked = None;
                        }
                        cx.notify();
                    });
                }
            }
            UpdatesOp::Delay { d } => {
                if up::DELAY_DAYS.contains(&d) {
                    self.set(cx, |p| p.delay_days = d);
                }
            }
            UpdatesOp::Check => {
                if let Some(u) = get(cx) {
                    u.update(cx, |u, cx| u.check(true, cx));
                }
            }
            UpdatesOp::Download => {
                if let Some(u) = get(cx) {
                    u.update(cx, |u, cx| u.download(cx));
                }
            }
            UpdatesOp::Restart => window.dispatch_action(Box::new(crate::RestartToUpdate), cx),
            UpdatesOp::Skip => {
                if let Some(u) = get(cx) {
                    u.update(cx, |u, cx| u.skip_delay(cx));
                }
            }
            UpdatesOp::Page => {
                if let Some(u) = get(cx) {
                    let page = u.read(cx).page();
                    cx.open_url(&page);
                }
            }
            UpdatesOp::Notes => window.dispatch_action(Box::new(crate::ShowWhatsNew), cx),
        }
        cx.notify();
    }
}

// ---- What's new (release notes) ------------------------------------------

pub enum WhatsNewEvent {
    Close,
}

impl EventEmitter<WhatsNewEvent> for WhatsNew {}

/// A version's release notes, shown once after an update (and from the
/// palette or Settings).
pub struct WhatsNew {
    pub version: String,
    notes: Entity<TextViewState>,
    focus: FocusHandle,
}

impl WhatsNew {
    pub fn new(version: String, notes: &str, cx: &mut Context<Self>) -> Self {
        let notes = cx.new(|cx| TextViewState::markdown(notes, cx));
        Self { version, notes, focus: cx.focus_handle() }
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }
}

/// The notes to show at start: an update to this version brought them.
pub fn startup_notes() -> Option<up::ReleaseNotes> {
    if cfg!(test) {
        return None;
    }
    up::notes_on_startup(&AppConfig::dir(), up::CURRENT)
}

/// The notes of this version, if an update stored them.
pub fn current_notes() -> Option<up::ReleaseNotes> {
    up::load_notes(&AppConfig::dir()).filter(|n| up::compare(&n.version, up::CURRENT) == std::cmp::Ordering::Equal && !n.notes.trim().is_empty())
}

impl WhatsNew {
    /// The release page of this version.
    pub fn page(&self) -> String {
        format!("{}/tag/v{}", up::releases_url(), self.version.trim_start_matches('v'))
    }

    /// The notes (Markdown, selectable, scrolling) for the dialog the
    /// window's script draws around them (`ui/surfaces/app.js`). It holds
    /// the dialog's keyboard: Escape closes (the window's frame closes it
    /// on Escape too, wherever the focus is).
    pub fn body(&self, cx: &mut Context<Self>) -> AnyElement {
        div()
            .id("whats-new-notes")
            .debug_selector(|| "whats-new-notes".into())
            .size_full()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.stop_propagation();
                    cx.emit(WhatsNewEvent::Close);
                }
            }))
            .child(TextView::new(&self.notes).scrollable(true).selectable(true).size_full().px(px(20.)).py(px(14.)))
            .into_any_element()
    }

    pub fn close(&mut self, cx: &mut Context<Self>) {
        cx.emit(WhatsNewEvent::Close);
    }
}
