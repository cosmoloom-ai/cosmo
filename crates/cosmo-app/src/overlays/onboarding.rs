//! First-run onboarding (`onboarding/`, `ui/onboarding.rs`):
//! on the first start of a new install, a short flow in the order:
//! where agents open (Chat or Terminal), the default agent, the look, the
//! notifications, Cosmo's skills for the agents on this computer, and a
//! first folder. Every step is saved as it is chosen; Skip (asked once,
//! ) ends it at any point. It never comes back by itself; Settings →
//! General and the palette open it again.

use crate::prefs::{Onboarding, SessionView};
use crate::state::AppState;
use crate::theme::{self, pal};
use crate::ui::agent_picker::AgentPicker;
use crate::ui::*;
use cosmo_core::config::ThemePref;
use cosmo_core::i18n::LOCALES;
use gpui_kit::assets::IconName;
use gpui_kit::*;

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

    /// A big choice card (Chat / Terminal cards).
    fn card(id: &'static str, icon: IconName, title: String, body: String, on: bool, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        div()
            .id(id)
            .flex_1()
            .min_w_0()
            .p(px(16.))
            .gap(px(8.))
            .flex()
            .flex_col()
            .rounded(px(10.))
            .border_1()
            .border_color(if on { p.accent } else { p.line_strong })
            .bg(if on { p.accent_soft } else { p.bg_sunk })
            .cursor_pointer()
            .hover(|s| s.border_color(p.accent))
            .child(row().gap(px(8.)).child(ico(icon, 16., if on { p.accent_text } else { p.fg2 })).child(div().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title)).child(div().flex_1()).when(on, |d| d.child(ico(IconName::CircleCheck, 14., p.accent_text))))
            .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(body))
    }

    fn line(label: String, control: impl IntoElement, cx: &App) -> Div {
        let p = pal(cx);
        row().h(px(48.)).gap(px(16.)).border_b_1().border_color(p.line).child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(label)).child(control)
    }

    fn body(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let s = self.state.read(cx);
        let prefs = s.prefs.clone();
        let theme_pref = s.config.theme;
        match self.step {
            Step::Surface => row()
                .gap(px(12.))
                .child(Self::card("ob-chat", IconName::MessageSquare, t("session.chat"), t("onboarding.chat_body"), prefs.session_view == SessionView::Chat, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.session_view = SessionView::Chat))))
                .child(Self::card("ob-terminal", IconName::SquareTerminal, t("session.terminal"), t("onboarding.terminal_body"), prefs.session_view == SessionView::Terminal, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.session_view = SessionView::Terminal))))
                .into_any_element(),
            Step::Agent => col()
                .gap(px(10.))
                .child(Self::line(t("settings.default_agent"), self.agent.clone(), cx))
                .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("onboarding.agent_hint")))
                .into_any_element(),
            Step::Theme => row()
                .gap(px(12.))
                .children([(ThemePref::Light, "ob-light", IconName::Sun, "settings.light"), (ThemePref::Dark, "ob-dark", IconName::Moon, "settings.dark"), (ThemePref::System, "ob-system", IconName::Monitor, "settings.system")].into_iter().map(|(pref, id, icon, key)| {
                    Self::card(id, icon, t(key), String::new(), theme_pref == pref, cx).on_click(cx.listener(move |this, _, window, cx| {
                        this.state.update(cx, |s, _| {
                            s.config.theme = pref;
                            s.save_config();
                        });
                        theme::apply(pref, Some(window), cx);
                        cx.notify();
                    }))
                }))
                .into_any_element(),
            Step::Notifications => col()
                .child(Self::line(t("onboarding.notify_toasts"), switch("ob-notify", prefs.notify, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.notify = !p.notify))), cx))
                .child(Self::line(t("onboarding.notify_sounds"), switch("ob-sound", prefs.sound, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.sound = !p.sound))), cx))
                .child(Self::line(t("onboarding.notify_needs_you"), switch("ob-needs", prefs.notices.needs_you, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.notices.needs_you = !p.notices.needs_you))), cx))
                .child(Self::line(t("onboarding.notify_finished"), switch("ob-finished", prefs.notices.finished, cx).on_click(cx.listener(|this, _, _, cx| this.prefs(cx, |p| p.notices.finished = !p.notices.finished))), cx))
                .into_any_element(),
            Step::Skills => {
                let (text, tone) = match &self.skills {
                    SkillsState::NotYet => (t("onboarding.skills_not_yet"), Tone::Neutral),
                    SkillsState::Installing => (t("onboarding.skills_installing"), Tone::Info),
                    SkillsState::Done(m) => (m.clone(), Tone::Ok),
                    SkillsState::Failed(e) => (e.clone(), Tone::Err),
                };
                let installing = self.skills == SkillsState::Installing;
                col()
                    .gap(px(12.))
                    .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("onboarding.skills_where")))
                    .child(
                        row()
                            .gap(px(10.))
                            .child(btn_icon("ob-skills", IconName::Sparkles, t("onboarding.skills_install"), Btn::Primary, false, cx).when(installing, |b| b.opacity(0.6)).on_click(cx.listener(|this, _, _, cx| this.install_skills(cx))))
                            .child(tag(text, tone, cx)),
                    )
                    .into_any_element()
            }
            Step::Folder => col()
                .gap(px(12.))
                .items_start()
                .child(btn_icon("ob-open", IconName::FolderOpen, t("welcome.open"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.finish(true, cx))))
                .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("onboarding.folder_hint")))
                .into_any_element(),
        }
    }

    /// Language switcher in the corner: System and each language.
    fn languages(&self, cx: &mut Context<Self>) -> Div {
        let current = self.state.read(cx).config.locale.clone();
        let system = (cosmo_core::i18n::SYSTEM.to_string(), t("settings.language_system"));
        segmented(cx).children(std::iter::once(system).chain(LOCALES.iter().map(|(c, n, _)| (c.to_string(), n.to_string()))).map(|(code, name)| {
            seg(SharedString::from(format!("ob-lang-{code}")), name, current == code, cx).on_click(cx.listener(move |this, _, window, cx| {
                crate::i18n::apply(&code);
                let code = code.clone();
                this.state.update(cx, |s, cx| {
                    s.config.locale = code;
                    s.save_config();
                    cx.notify();
                });
                window.refresh();
                cx.refresh_windows();
            }))
        }))
    }
}

impl Render for OnboardingFlow {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let step = self.step;
        let n = Step::ALL.len();
        let dots = row().gap(px(6.)).children(Step::ALL.iter().map(|s| div().w(px(if *s == step { 18. } else { 6. })).h(px(6.)).rounded_full().bg(if s.index() <= step.index() { p.accent } else { p.line_strong })));
        let back = step.prev().map(|prev| btn("ob-back", t("onboarding.back"), Btn::Ghost, false, cx).on_click(cx.listener(move |this, _, _, cx| this.go(prev, cx))));
        let next = match step.next() {
            Some(next) => btn("ob-next", t("onboarding.next"), Btn::Primary, false, cx).on_click(cx.listener(move |this, _, _, cx| this.go(next, cx))),
            None => btn("ob-finish", t("onboarding.finish"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, _, cx| this.finish(false, cx))),
        };
        let skip = (step.next().is_some()).then(|| {
            btn("ob-skip", t("onboarding.skip"), Btn::Ghost, false, cx).on_click(cx.listener(|this, _, _, cx| {
                this.skip_ask = true;
                cx.notify();
            }))
        });
        let body = self.body(cx);
        let langs = self.languages(cx);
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
        overlay(cx)
            .child(div().id("onboarding-scrim").absolute().inset_0())
            .child(
                div().pt(px(90.)).child(
                    modal(cx)
                        .id("onboarding")
                        .w(px(640.))
                        .track_focus(&self.focus)
                        .child(
                            row()
                                .px(px(24.))
                                .pt(px(20.))
                                .gap(px(12.))
                                .child(crate::shell::logo(22., cx))
                                .child(div().flex_1().text_size(px(12.)).text_color(p.fg3).child(tf("onboarding.step", &[("n", &(step.index() + 1).to_string()), ("total", &n.to_string())])))
                                .child(langs),
                        )
                        .child(
                            col()
                                .px(px(24.))
                                .pt(px(18.))
                                .pb(px(8.))
                                .gap(px(4.))
                                .child(div().text_size(px(20.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t(step.title())))
                                .child(div().text_size(px(13.)).text_color(p.fg3).whitespace_normal().child(t(step.subtitle()))),
                        )
                        // One height for every step, so the buttons stay put.
                        .child(div().id("onboarding-body").px(px(24.)).py(px(16.)).h(px(260.)).child(body))
                        .child(modal_footer(row().gap(px(8.)).child(dots).children(skip), row().gap(px(8.)).children(back).child(next), cx)),
                ),
            )
            .children(skip_ask)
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
