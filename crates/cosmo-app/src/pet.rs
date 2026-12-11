//! Pet companion (off by default): a small
//! creature in the window's corner whose animation follows the agents of
//! every open workspace — waiting when one needs you (or failed), running
//! while any works, a "review" hop when one finished out of sight, idle
//! otherwise — and that jumps under the pointer. Settings › Appearance ›
//! Pet turns it on. Bundled sprite art is not used; Cosmo draws its
//! own pet from shapes.

use crate::i18n::t;
use crate::state::AppState;
use crate::theme::pal;
use cosmo_core::attention::Level;
use gpui_kit::*;
use std::time::Duration;

/// The pet's moods, each its own animation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    Idle,
    Running,
    Waiting,
    Review,
}

impl Mood {
    fn key(self) -> &'static str {
        match self {
            Mood::Idle => "pet.idle",
            Mood::Running => "pet.running",
            Mood::Waiting => "pet.waiting",
            Mood::Review => "pet.review",
        }
    }
}

/// Any session waiting on the user
/// (Cosmo: needs you, or failed / stalled) wins; then any working; then a
/// finished turn not yet seen; else idle.
pub fn mood(levels: impl IntoIterator<Item = Level>) -> Mood {
    let (mut working, mut done) = (false, false);
    for l in levels {
        match l {
            Level::NeedsYou | Level::Error => return Mood::Waiting,
            Level::Working => working = true,
            Level::Unseen => done = true,
            Level::Done | Level::Idle => {}
        }
    }
    if working {
        Mood::Running
    } else if done {
        Mood::Review
    } else {
        Mood::Idle
    }
}

struct PetSlot(Entity<PetView>);

impl Global for PetSlot {}

pub struct PetView {
    state: Entity<AppState>,
    hovering: bool,
    _sub: Subscription,
}

impl PetView {
    fn mood(&self, cx: &App) -> Mood {
        let s = self.state.read(cx);
        mood(s.open_list().iter().flat_map(|w| w.runs.iter().map(Level::of)).collect::<Vec<_>>())
    }
}

/// The pet over the window, when Settings › Appearance › Pet is on.
pub fn overlay(state: &Entity<AppState>, show: bool, cx: &mut App) -> Option<AnyElement> {
    if !show || !state.read(cx).prefs.pet {
        return None;
    }
    let view = match cx.try_global::<PetSlot>() {
        Some(slot) => slot.0.clone(),
        None => {
            let st = state.clone();
            let view = cx.new(|cx| PetView { _sub: cx.observe(&st, |_, _, cx| cx.notify()), state: st, hovering: false });
            cx.set_global(PetSlot(view.clone()));
            view
        }
    };
    // Default place: the bottom right, clear of the status bar.
    Some(div().absolute().right(px(64.)).bottom(px(48.)).child(view).child(crate::ui::webview::float_marker()).into_any_element())
}

/// Vertical offset over one loop, `t` in 0..1 (a hop: up and back down).
fn hop(t: f32, height: f32) -> f32 {
    -(t * std::f32::consts::PI).sin().abs() * height
}

impl Render for PetView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let mood = self.mood(cx);
        // Hovering makes it jump; otherwise the agents' state.
        let (anim, period, height, shake) = match (self.hovering, mood) {
            (true, _) => ("jump", 450, 12., 0.),
            (_, Mood::Running) => ("run", 420, 5., 0.),
            (_, Mood::Waiting) => ("wait", 700, 2., 3.),
            (_, Mood::Review) => ("review", 1100, 8., 0.),
            (_, Mood::Idle) => ("idle", 2400, 3., 0.),
        };
        let body_color = match mood {
            Mood::Waiting => p.st_wait,
            Mood::Review => p.st_done,
            _ => p.accent,
        };
        let eye = |look: f32| div().w(px(10.)).h(px(10.)).rounded_full().bg(gpui_kit::white()).flex().items_center().justify_center().child(div().w(px(4.)).h(px(4.)).ml(px(look)).rounded_full().bg(gpui_kit::black()));
        let look = if mood == Mood::Running { 3. } else { 0. };
        let eyes = div().flex().flex_row().gap(px(6.)).child(eye(look)).child(eye(look));
        let body = div()
            .w(px(46.))
            .h(px(38.))
            .rounded_tl(px(23.))
            .rounded_tr(px(23.))
            .rounded_bl(px(12.))
            .rounded_br(px(12.))
            .bg(body_color)
            .flex()
            .flex_col()
            .items_center()
            .pt(px(10.))
            .child(eyes);
        let feet = div().flex().flex_row().gap(px(14.)).child(div().w(px(10.)).h(px(5.)).rounded_full().bg(body_color)).child(div().w(px(10.)).h(px(5.)).rounded_full().bg(body_color));
        let bubble = match mood {
            Mood::Waiting => Some(("!", p.st_wait)),
            Mood::Review => Some(("\u{2713}", p.st_done)),
            Mood::Running => Some(("\u{2026}", p.accent)),
            Mood::Idle => None,
        }
        .map(|(text, color)| div().absolute().top(px(-14.)).right(px(-10.)).px(px(6.)).h(px(18.)).rounded(px(9.)).bg(p.raised).border_1().border_color(color).text_color(color).text_size(px(11.)).font_weight(FontWeight::BOLD).flex().items_center().child(text));
        let creature = div().relative().flex().flex_col().items_center().child(body).child(feet).children(bubble);
        let moving = creature.with_animation(SharedString::from(format!("pet-{anim}")), Animation::new(Duration::from_millis(period)).repeat(), move |el, t| {
            let x = if shake > 0. { (t * std::f32::consts::TAU * 2.).sin() * shake } else { 0. };
            el.top(px(hop(t, height))).left(px(x))
        });
        let tip = t(mood.key());
        div()
            .id("pet")
            .w(px(64.))
            .h(px(64.))
            .flex()
            .flex_col()
            .items_center()
            .justify_end()
            .child(moving)
            .child(div().mt(px(2.)).w(px(36.)).h(px(4.)).rounded_full().bg(crate::theme::alpha(gpui_kit::black(), 0.18)))
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                this.hovering = *hovered;
                cx.notify();
            }))
            .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
    }
}

#[cfg(test)]
mod tests {
    use super::{Mood, hop, mood};
    use cosmo_core::attention::Level;

    #[test]
    fn the_pet_follows_the_most_urgent_agent() {
        assert_eq!(mood([]), Mood::Idle);
        assert_eq!(mood([Level::Idle, Level::Done]), Mood::Idle);
        assert_eq!(mood([Level::Done, Level::Unseen]), Mood::Review);
        assert_eq!(mood([Level::Unseen, Level::Working]), Mood::Running);
        assert_eq!(mood([Level::Working, Level::NeedsYou, Level::Unseen]), Mood::Waiting);
        assert_eq!(mood([Level::Error]), Mood::Waiting);
    }

    #[test]
    fn a_hop_starts_and_ends_on_the_ground() {
        assert!(hop(0., 10.).abs() < 1e-4 && hop(1., 10.).abs() < 1e-4);
        assert!((hop(0.5, 10.) + 10.).abs() < 1e-4);
    }
}
