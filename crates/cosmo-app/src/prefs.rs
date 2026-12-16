//! The app's own view preferences (`app.json` next to core's `config.json`,
//! in `AppConfig::dir()`, which honours `COSMO_CONFIG_DIR`).
//!
//! [`UiPrefs`] holds choices only the desktop app has (default session view,
//! remembered view per agent, last launcher choices).

use cosmo_core::config::AppConfig;
use cosmo_core::providers::{AgentKind, Permission};
use cosmo_core::store::replace_json;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

/// What a session shows: the agent's chat or its terminal.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionView {
    /// `split` was a third view (chat beside terminal); saved choices of it open as chat.
    #[default]
    #[serde(alias = "split")]
    Chat,
    Terminal,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct UiPrefs {
    /// Settings › General › Session opens in.
    pub session_view: SessionView,
    /// Settings › General › Remember last view per agent.
    pub remember_view: bool,
    /// Last view per agent id.
    pub views: HashMap<String, SessionView>,
    /// Toast when an agent needs the user or finishes out of sight.
    pub notify: bool,
    /// Play the short sounds with those notices (`crate::sound`; on by
    /// default).
    pub sound: bool,
    /// Reopen the last workspaces on start.
    pub open_last: bool,
    /// The workspaces open when the app last ran, in sidebar order. `None`:
    /// saved by a version with one workspace (it reopened the first recent
    /// folder); `Some(empty)`: all were closed.
    pub open_workspaces: Option<Vec<PathBuf>>,
    /// The one that was on screen.
    pub active_workspace: Option<PathBuf>,
    /// Launcher: last access mode and placement.
    pub access: Permission,
    pub new_worktree: bool,
    /// The Changes panel beside a session.
    pub changes_open: bool,
    /// Settings › Appearance › Animations: transitions on (see `ui::motion`).
    /// Off unless the user turns them on (the older `reduce_motion` is not
    /// read: everyone starts without them).
    pub animations: bool,
    /// Settings › Notifications: categories, toast delay and place, sounds.
    pub notices: NoticePrefs,
    /// Settings › Appearance › Status bar (bottom bar).
    pub status_bar: bool,
    /// Settings › General › Keep computer awake (On / while an agent works / Off).
    pub keep_awake: cosmo_core::awake::KeepAwake,
    /// Settings › Appearance: a named theme, the accent colour and colour
    /// overrides (accent; `theme.name` and `[theme.custom]`).
    pub look: crate::theme::Look,
    /// `ui.window_title` template (`{workspace}`, `{branch}`,
    /// `{agent}`, `{needs}`; empty: "Cosmo").
    pub window_title: String,
    /// The sidebar's folds, width, filters and names (`shell::side_prefs`).
    pub sidebar: crate::shell::side_prefs::SidebarPrefs,
    /// Chat appearance (Settings › Chat): text size and column width.
    pub chat: ChatLook,
    /// Settings › General › Updates (mode and delay, channel).
    pub updates: cosmo_core::update::UpdatePrefs,
    /// First-run onboarding: a new install
    /// (no `app.json`) starts `Pending`; a file from before it is `Done`.
    #[serde(default = "Onboarding::done")]
    pub onboarding: Onboarding,
    /// Feature tips already dismissed (tip ids).
    pub tips_seen: Vec<String>,
    /// Settings › Appearance › Pet: a pet companion (off by default) that
    /// follows the agents' states.
    pub pet: bool,
    /// The Settings dialog's size as the user dragged it (width, height);
    /// `None`: the default size.
    pub settings_size: Option<(f32, f32)>,
    /// Settings › Appearance › Window blur: `window_blur`, the
    /// desktop seen blurred through the window where the system can.
    pub window_blur: bool,
}

/// Where the first-run onboarding stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Onboarding {
    #[default]
    Pending,
    Done,
}

impl Onboarding {
    fn done() -> Self {
        Onboarding::Done
    }
}

/// How chats look: text size (px) and the column's width (chat width
/// control in the pane header).
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatLook {
    pub text_size: f32,
    pub width: ChatWidth,
}

impl Default for ChatLook {
    fn default() -> Self {
        Self { text_size: 13., width: ChatWidth::Normal }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatWidth {
    Narrow,
    #[default]
    Normal,
    Wide,
    Full,
}

impl ChatWidth {
    pub const ALL: [ChatWidth; 4] = [ChatWidth::Narrow, ChatWidth::Normal, ChatWidth::Wide, ChatWidth::Full];

    /// The column's largest width in px (`None`: the whole pane).
    pub fn px(self) -> Option<f32> {
        match self {
            ChatWidth::Narrow => Some(600.),
            ChatWidth::Normal => Some(720.),
            ChatWidth::Wide => Some(960.),
            ChatWidth::Full => None,
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            ChatWidth::Narrow => "chat.width_narrow",
            ChatWidth::Normal => "chat.width_normal",
            ChatWidth::Wide => "chat.width_wide",
            ChatWidth::Full => "chat.width_full",
        }
    }
}

impl Default for UiPrefs {
    fn default() -> Self {
        Self {
            session_view: SessionView::Chat,
            remember_view: true,
            views: HashMap::new(),
            notify: true,
            sound: true,
            open_last: true,
            open_workspaces: None,
            active_workspace: None,
            access: Permission::Auto,
            new_worktree: true,
            changes_open: true,
            animations: false,
            notices: NoticePrefs::default(),
            status_bar: true,
            keep_awake: Default::default(),
            look: Default::default(),
            window_title: String::new(),
            sidebar: Default::default(),
            chat: ChatLook::default(),
            updates: Default::default(),
            onboarding: Onboarding::Pending,
            tips_seen: vec![],
            pet: false,
            settings_size: None,
            window_blur: false,
        }
    }
}

/// Where toasts stand.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ToastPosition {
    TopLeft,
    TopRight,
    BottomLeft,
    #[default]
    BottomRight,
}

/// Per agent, `ui.sound.agents.<id> = default | on | off`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentSound {
    #[default]
    Default,
    On,
    Off,
}

/// Notification tuning (Settings › Notifications, `ui.toast`
/// and `ui.sound`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct NoticePrefs {
    /// Categories: an agent needs you, an agent finished, a failure.
    pub needs_you: bool,
    pub finished: bool,
    pub errors: bool,
    /// Toast delay: notify only if the session is still in that
    /// state after this long (no flicker toasts). 0: at once.
    pub delay_ms: u64,
    pub position: ToastPosition,
    /// Sound volume, 0–100.
    pub volume: u8,
    /// Own sound files instead of the built-in ones (MP3, WAV, OGG, M4A,
    /// AAC, FLAC); a relative path is read from the config folder.
    pub sound_done: Option<PathBuf>,
    pub sound_request: Option<PathBuf>,
    /// Per agent id: sounds on or off (`ui.sound.agents`).
    pub agent_sounds: HashMap<String, AgentSound>,
}

impl Default for NoticePrefs {
    fn default() -> Self {
        Self {
            needs_you: true,
            finished: true,
            errors: true,
            delay_ms: 1000,
            position: ToastPosition::BottomRight,
            volume: 100,
            sound_done: None,
            sound_request: None,
            agent_sounds: HashMap::new(),
        }
    }
}

impl NoticePrefs {
    /// Does this agent's session play sounds?
    pub fn agent_plays(&self, agent: AgentKind) -> bool {
        self.agent_sounds.get(agent.id()).copied().unwrap_or_default() != AgentSound::Off
    }

    /// The sound file for a sound, resolved against the config folder.
    pub fn sound_file(&self, request: bool) -> Option<PathBuf> {
        let p = if request { self.sound_request.as_ref() } else { self.sound_done.as_ref() }?;
        Some(if p.is_absolute() { p.clone() } else { AppConfig::dir().join(p) })
    }
}

impl UiPrefs {
    fn file() -> PathBuf {
        AppConfig::dir().join("app.json")
    }

    /// Read `app.json`; a value that is not valid falls back to its default
    /// and is reported once (config warnings).
    pub fn load() -> Self {
        let (p, warnings) = cosmo_core::config::lenient(&Self::file());
        cosmo_core::config::note_warnings(warnings);
        p
    }

    /// Write the preferences, unless `app.json` exists but cannot be read
    /// (see [`replace_json`]): then nothing is written.
    pub fn save(&self) {
        if let Err(e) = replace_json(&Self::file(), self) {
            cosmo_core::store::log_warn(&format!("preferences not saved: {e:#}"));
        }
    }

    /// Write only the open workspaces and the active one, leaving the other
    /// preferences as they are on disk: opening, switching and closing
    /// workspaces never writes back what another Cosmo changed meanwhile.
    /// A preferences file not there yet is written whole.
    pub fn save_open(&self) {
        let file = Self::file();
        if !file.exists() {
            return self.save();
        }
        let fields = [("open_workspaces", serde_json::json!(self.open_workspaces)), ("active_workspace", serde_json::json!(self.active_workspace))];
        if let Err(e) = cosmo_core::store::set_json_fields(&file, &fields) {
            cosmo_core::store::log_warn(&format!("preferences not saved: {e:#}"));
        }
    }

    /// The view a session of `agent` opens in. Agents without a structured
    /// chat (`terminal_only`) open in their terminal unless a view was kept.
    pub fn view_for(&self, agent: AgentKind, terminal_only: bool) -> SessionView {
        if self.remember_view
            && let Some(v) = self.views.get(agent.id())
        {
            return *v;
        }
        if terminal_only { SessionView::Terminal } else { self.session_view }
    }

    pub fn remember(&mut self, agent: AgentKind, view: SessionView) {
        if self.remember_view {
            self.views.insert(agent.id().to_string(), view);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembered_view_wins_only_when_enabled() {
        let mut p = UiPrefs { session_view: SessionView::Terminal, ..UiPrefs::default() };
        p.remember(AgentKind::CLAUDE_CODE, SessionView::Chat);
        assert_eq!(p.view_for(AgentKind::CLAUDE_CODE, false), SessionView::Chat);
        assert_eq!(p.view_for(AgentKind::CODEX, false), SessionView::Terminal);
        p.remember_view = false;
        assert_eq!(p.view_for(AgentKind::CLAUDE_CODE, false), SessionView::Terminal);
        p.session_view = SessionView::Chat;
        assert_eq!(p.view_for(AgentKind::CODEX, true), SessionView::Terminal);
    }

    #[test]
    fn notice_prefs_defaults_and_sound_files() {
        let n = NoticePrefs::default();
        assert!(n.needs_you && n.finished && n.errors);
        assert_eq!((n.delay_ms, n.position, n.volume), (1000, ToastPosition::BottomRight, 100));
        let mut n = NoticePrefs { sound_done: Some(PathBuf::from("ding.mp3")), ..n };
        assert_eq!(n.sound_file(false).unwrap(), AppConfig::dir().join("ding.mp3"));
        assert!(n.sound_file(true).is_none());
        n.agent_sounds.insert(AgentKind::CODEX.id().into(), AgentSound::Off);
        assert!(!n.agent_plays(AgentKind::CODEX) && n.agent_plays(AgentKind::CLAUDE_CODE));
        let p: UiPrefs = serde_json::from_str(r#"{"notices":{"position":"top-left","volume":40}}"#).unwrap();
        assert_eq!((p.notices.position, p.notices.volume, p.notices.delay_ms), (ToastPosition::TopLeft, 40, 1000));
    }

    #[test]
    fn onboarding_is_pending_only_for_a_new_install() {
        // No app.json yet: the defaults.
        assert_eq!(UiPrefs::default().onboarding, Onboarding::Pending);
        // A file from before onboarding existed: that user is set up.
        let p: UiPrefs = serde_json::from_str(r#"{"session_view":"chat"}"#).unwrap();
        assert_eq!(p.onboarding, Onboarding::Done);
        let p: UiPrefs = serde_json::from_str(r#"{"onboarding":"pending"}"#).unwrap();
        assert_eq!(p.onboarding, Onboarding::Pending);
        let back: UiPrefs = serde_json::from_str(&serde_json::to_string(&UiPrefs { onboarding: Onboarding::Done, ..UiPrefs::default() }).unwrap()).unwrap();
        assert_eq!(back.onboarding, Onboarding::Done);
        assert_eq!(back.updates, cosmo_core::update::UpdatePrefs::default());
    }

    #[test]
    fn old_or_partial_file_keeps_defaults() {
        let p: UiPrefs = serde_json::from_str(r#"{"session_view":"terminal"}"#).unwrap();
        assert_eq!(p.session_view, SessionView::Terminal);
        assert!(p.remember_view && p.notify && p.sound);
        let p: UiPrefs = serde_json::from_str(r#"{"session_view":"split","views":{"codex":"split"}}"#).unwrap();
        assert_eq!(p.session_view, SessionView::Chat);
        assert_eq!(p.views["codex"], SessionView::Chat);
    }
}
