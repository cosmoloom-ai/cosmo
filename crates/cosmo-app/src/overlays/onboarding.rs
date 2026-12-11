//! First-run onboarding (`onboarding/`, `ui/onboarding.rs`):
//! on the first start of a new install, a short flow in the order:
//! where agents open (Chat or Terminal), the default agent, the look, the
//! notifications, Cosmo's skills for the agents on this computer, and a
//! first folder. Every step is saved as it is chosen; Skip (asked once,
//! ) ends it at any point. It never comes back by itself; Settings →
//! General and the palette open it again.

use crate::i18n::{t, tf};
use crate::prefs::{Onboarding, SessionView};
use crate::state::AppState;
use crate::theme;
use crate::ui::agent_picker::AgentPicker;
use crate::ui::{Confirm, confirm_dialog};
use cosmo_core::config::ThemePref;
use cosmo_core::i18n::LOCALES;
use gpui_kit::*;
use serde::Serialize;

/// The onboarding steps, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Surface,
    Agent,
    Theme,
    Notifications,
    Skills,
    Folder,
}

impl Step {
    pub const ALL: [Step; 6] = [Step::Surface, Step::Agent, Step::Theme, Step::Notifications, Step::Skills, Step::Folder];

    pub fn index(self) -> usize {
        Self::ALL.iter().position(|s| *s == self).unwrap_or(0)
    }

    pub fn next(self) -> Option<Step> {
        Self::ALL.get(self.index() + 1).copied()
    }

    pub fn prev(self) -> Option<Step> {
        self.index().checked_sub(1).map(|i| Self::ALL[i])
    }

    fn title(self) -> &'static str {
        match self {
            Step::Surface => "onboarding.surface_title",
            Step::Agent => "onboarding.agent_title",
            Step::Theme => "onboarding.theme_title",
            Step::Notifications => "onboarding.notify_title",
            Step::Skills => "onboarding.skills_title",
            Step::Folder => "onboarding.folder_title",
        }
    }

    fn subtitle(self) -> &'static str {
        match self {
            Step::Surface => "onboarding.surface_sub",
            Step::Agent => "onboarding.agent_sub",
            Step::Theme => "onboarding.theme_sub",
            Step::Notifications => "onboarding.notify_sub",
            Step::Skills => "onboarding.skills_sub",
            Step::Folder => "onboarding.folder_sub",
        }
    }
}

/// Should the flow open at start? Only for a new install, never in tests.
pub fn due(prefs: &crate::prefs::UiPrefs) -> bool {
    !cfg!(test) && prefs.onboarding == Onboarding::Pending
}

pub enum OnboardingEvent {
    /// Finished or skipped; `open_folder`: the last step's "Open a folder".
    Done { open_folder: bool },
}

impl EventEmitter<OnboardingEvent> for OnboardingFlow {}

pub struct OnboardingFlow {
    state: Entity<AppState>,
    pub step: Step,
    agent: Entity<AgentPicker>,
    /// Asking "Skip onboarding?".
    skip_ask: bool,
    skills: SkillsState,
    focus: FocusHandle,
    _sub: Subscription,
}

#[derive(Clone, PartialEq)]
enum SkillsState {
    NotYet,
    Installing,
    Done(String),
    Failed(String),
}

impl OnboardingFlow {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let agent = cx.new(|cx| AgentPicker::defaults(state.clone(), "onboarding-agent", window, cx));
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        let skills = if cosmo_core::skill_places::global_installed() { SkillsState::Done(t("onboarding.skills_already")) } else { SkillsState::NotYet };
        Self { state, step: Step::Surface, agent, skip_ask: false, skills, focus: cx.focus_handle(), _sub: sub }
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }

    fn prefs(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut crate::prefs::UiPrefs)) {
        self.state.update(cx, |s, cx| {
            f(&mut s.prefs);
            s.save_prefs();
            cx.notify();
        });
    }

    pub fn go(&mut self, step: Step, cx: &mut Context<Self>) {
        self.step = step;
        cx.notify();
    }

    fn finish(&mut self, open_folder: bool, cx: &mut Context<Self>) {
        self.prefs(cx, |p| p.onboarding = Onboarding::Done);
        cx.emit(OnboardingEvent::Done { open_folder });
    }

    fn install_skills(&mut self, cx: &mut Context<Self>) {
        if self.skills == SkillsState::Installing {
            return;
        }
        self.skills = SkillsState::Installing;
        cx.notify();
        // Bundled skills: one copy in ~/.agents/skills, linked from
        // each installed agent's folder; copies the user changed are left alone.
        let job = crate::ui::blocking(cx, || cosmo_core::skill_places::plan_global(cosmo_core::skill_places::Mode::Install).and_then(|plan| cosmo_core::skill_places::apply(&plan, &Default::default())));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.skills = match res {
                    Some(Ok(r)) => SkillsState::Done(super::extensions::applied_message(&r)),
                    Some(Err(e)) => SkillsState::Failed(format!("{e:#}")),
                    None => SkillsState::NotYet,
                };
                cx.notify();
            });
        })
        .detach();
    }

    fn handle(&mut self, msg: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            Msg::Next => {
                if let Some(n) = self.step.next() {
                    self.go(n, cx);
                }
            }
            Msg::Back => {
                if let Some(n) = self.step.prev() {
                    self.go(n, cx);
                }
            }
            Msg::Skip => {
                self.skip_ask = true;
                cx.notify();
            }
            Msg::View { chat } => self.prefs(cx, |p| p.session_view = if chat { SessionView::Chat } else { SessionView::Terminal }),
            Msg::Theme { v } => {
                let pref = match v.as_str() {
                    "dark" => ThemePref::Dark,
                    "system" => ThemePref::System,
                    _ => ThemePref::Light,
                };
                self.state.update(cx, |s, _| {
                    s.config.theme = pref;
                    s.save_config();
                });
                theme::apply(pref, Some(window), cx);
                cx.notify();
            }
            Msg::Switch { which } => self.prefs(cx, |p| match which.as_str() {
                "notify" => p.notify = !p.notify,
                "sound" => p.sound = !p.sound,
                "needs" => p.notices.needs_you = !p.notices.needs_you,
                "finished" => p.notices.finished = !p.notices.finished,
                _ => {}
            }),
            Msg::Skills => self.install_skills(cx),
            Msg::Open => self.finish(true, cx),
            Msg::Finish => self.finish(false, cx),
            Msg::Lang { code } => {
                crate::i18n::apply(&code);
                self.state.update(cx, |s, cx| {
                    s.config.locale = code;
                    s.save_config();
                    cx.notify();
                });
                window.refresh();
                cx.refresh_windows();
            }
        }
        // Clicks keep the keyboard in the flow.
        window.focus(&self.focus, cx);
    }

    fn props(&self, cx: &App) -> Props {
        let s = self.state.read(cx);
        let prefs = &s.prefs;
        let (skills, tone) = match &self.skills {
            SkillsState::NotYet => (t("onboarding.skills_not_yet"), "neutral"),
            SkillsState::Installing => (t("onboarding.skills_installing"), "info"),
            SkillsState::Done(m) => (m.clone(), "ok"),
            SkillsState::Failed(e) => (e.clone(), "err"),
        };
        let current = s.config.locale.clone();
        let langs = std::iter::once((cosmo_core::i18n::SYSTEM.to_string(), t("settings.language_system")))
            .chain(LOCALES.iter().map(|(c, n, _)| (c.to_string(), n.to_string())))
            .map(|(code, name)| Lang { on: current == code, code, name })
            .collect();
        Props {
            step: self.step.index(),
            total: Step::ALL.len(),
            counter: tf("onboarding.step", &[("n", &(self.step.index() + 1).to_string()), ("total", &Step::ALL.len().to_string())]),
            title: t(self.step.title()),
            subtitle: t(self.step.subtitle()),
            kind: match self.step {
                Step::Surface => "surface",
                Step::Agent => "agent",
                Step::Theme => "theme",
                Step::Notifications => "notify",
                Step::Skills => "skills",
                Step::Folder => "folder",
            },
            chat: prefs.session_view == SessionView::Chat,
            theme: match s.config.theme {
                ThemePref::Light => "light",
                ThemePref::Dark => "dark",
                ThemePref::System => "system",
            },
            notify: prefs.notify,
            sound: prefs.sound,
            needs: prefs.notices.needs_you,
            finished: prefs.notices.finished,
            skills,
            skills_tone: tone,
            installing: self.skills == SkillsState::Installing,
            langs,
        }
    }
}

/// What the flow's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Next,
    Back,
    Skip,
    View { chat: bool },
    Theme { v: String },
    Switch { which: String },
    Skills,
    Open,
    Finish,
    Lang { code: String },
}

#[derive(Serialize)]
struct Lang {
    code: String,
    name: String,
    on: bool,
}

#[derive(Serialize)]
struct Props {
    step: usize,
    total: usize,
    /// "Step 2 of 6".
    counter: String,
    title: String,
    subtitle: String,
    /// The step's body: surface, agent, theme, notify, skills, folder.
    kind: &'static str,
    chat: bool,
    theme: &'static str,
    notify: bool,
    sound: bool,
    needs: bool,
    finished: bool,
    skills: String,
    /// neutral, info, ok, err.
    skills_tone: &'static str,
    installing: bool,
    langs: Vec<Lang>,
}

impl Render for OnboardingFlow {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put_focus("onboarding", &self.focus);
        crate::overlays::task_natives::put_view("onboarding-agent", self.agent.clone().into());
        let me = cx.entity().downgrade();
        let surface = crate::jsui::surface("onboarding", "onboarding-surface").props(self.props(cx)).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("onboarding: {e}")),
        });
        let skip_ask = self.skip_ask.then(|| {
            confirm_dialog(
                Confirm { title: t("onboarding.skip_title"), body: t("onboarding.skip_body"), action: t("onboarding.skip"), danger: false },
                cx.listener(|this, _, _, cx| {
                    this.skip_ask = false;
                    cx.notify();
                }),
                cx.listener(|this, _, _, cx| {
                    this.skip_ask = false;
                    this.finish(false, cx);
                }),
                window,
                cx,
            )
        });
        // Over the whole window, sized as it (the script's scrim fills it).
        let size = window.viewport_size();
        div().absolute().top_0().left_0().w(size.width).h(size.height).child(surface).children(skip_ask)
    }
}

#[cfg(test)]
mod tests {
    use super::Step;

    #[test]
    fn steps_run_in_order_and_stop_at_the_ends() {
        assert_eq!(Step::Surface.prev(), None);
        assert_eq!(Step::Surface.next(), Some(Step::Agent));
        assert_eq!(Step::Skills.next(), Some(Step::Folder));
        assert_eq!(Step::Folder.next(), None);
        assert_eq!(Step::Folder.prev(), Some(Step::Skills));
        let mut s = Step::Surface;
        let mut seen = vec![s];
        while let Some(n) = s.next() {
            seen.push(n);
            s = n;
        }
        assert_eq!(seen, Step::ALL);
    }

    #[test]
    fn never_due_in_tests() {
        let p = crate::prefs::UiPrefs::default();
        assert_eq!(p.onboarding, crate::prefs::Onboarding::Pending);
        assert!(!super::due(&p));
    }
}
