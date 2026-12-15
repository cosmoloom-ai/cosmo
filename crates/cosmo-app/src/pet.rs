//! Pet companion (off by default): a small
//! creature in the window's corner whose animation follows the agents of
//! every open workspace — waiting when one needs you (or failed), running
//! while any works, a "review" hop when one finished out of sight, idle
//! otherwise — and that jumps under the pointer. Settings › Appearance ›
//! Pet turns it on. Bundled sprite art is not used; Cosmo draws its
//! own pet from shapes (`ui/surfaces/pet.js`); Rust picks the mood.

use crate::state::AppState;
use cosmo_core::attention::Level;
use gpui_kit::*;

/// The pet's moods, each its own animation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    Idle,
    Running,
    Waiting,
    Review,
}

impl Mood {
    /// The script's name for it (its tooltip is `pet.<name>`).
    fn name(self) -> &'static str {
        match self {
            Mood::Idle => "idle",
            Mood::Running => "running",
            Mood::Waiting => "waiting",
            Mood::Review => "review",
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

/// What the pet wears over its head: a terminal while one is in front
/// (the Terminal place, the floating terminal, a terminal tab), the
/// agent's logo while a session is (`claude`, `codex`…).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Hat {
    Terminal,
    Agent(&'static str),
}

/// The hat for what the window shows now.
fn hat(s: &AppState, cx: &App) -> Option<Hat> {
    use crate::state::Place;
    use cosmo_core::tabs::TabKind;
    if crate::ui::floating_terminal::shown(cx) {
        return Some(Hat::Terminal);
    }
    let agent_of = |id: &str| s.run(id).map(|r| Hat::Agent(r.agent.id()));
    match &s.place {
        Place::Terminal => Some(Hat::Terminal),
        Place::Agents => s.selected_run.as_deref().and_then(agent_of),
        Place::Tabs => match crate::places::tabs::active_kind(cx)? {
            TabKind::Terminal { .. } => Some(Hat::Terminal),
            TabKind::Agent { run } => agent_of(&run),
            _ => None,
        },
        _ => None,
    }
}

/// The pet over the window, when Settings › Appearance › Pet is on
/// (`ui/surfaces/pet.js`; it places itself bottom right). Placed while the
/// setting is on and drawn while `show` (nothing is over the page), so a
/// dialog coming and going does not load it again.
pub fn overlay(state: &Entity<AppState>, show: bool, cx: &App) -> Option<AnyElement> {
    let s = state.read(cx);
    if !s.prefs.pet {
        return None;
    }
    let mood = mood(s.open_list().iter().flat_map(|w| w.runs.iter().map(Level::of)).collect::<Vec<_>>());
    let hat = match hat(s, cx) {
        Some(Hat::Terminal) => serde_json::json!({ "kind": "terminal" }),
        Some(Hat::Agent(id)) => serde_json::json!({ "kind": "agent", "agent": id }),
        None => serde_json::Value::Null,
    };
    Some(
        crate::jsui::surface("pet", "pet")
            .props(serde_json::json!({ "mood": mood.name(), "show": show, "hat": hat }))
            // A click opens the command palette (as Ctrl+K).
            .on("click", |_, window, cx| window.dispatch_action(Box::new(crate::TogglePalette), cx))
            .into_any_element(),
    )
}

#[cfg(test)]
mod tests {
    use super::{Mood, mood};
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
}
