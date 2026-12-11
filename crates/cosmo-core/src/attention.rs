//! Which agent sessions want the user's eyes.
//!
//! Three questions are answered here, without any window:
//!
//! 1. **Unseen work.** A session that stops working while nobody looks at it
//!    is flagged *unseen* until the user opens it. Looking means: it is the
//!    session on screen *and* the window has the keyboard focus. A session
//!    that is idle the first time it is seen was never busy, so it is not
//!    flagged. Starting to work again (or asking a question) drops the flag.
//! 2. **Notices.** Two kinds of change are worth telling: a session that
//!    starts asking the user something, and a session whose turn ends. Each
//!    becomes a [`Notice`]; the notice itself decides whether it is a toast
//!    (only for sessions not on screen) and whether it rings (questions
//!    always; finished turns unless the user is looking at that session).
//! 3. **Urgency.** [`Level`] orders a session's situation from "nothing to
//!    see" to "needs you"; a group of sessions shows its most urgent one
//!    ([`rollup`]) and "next agent" walks the sessions from most to least
//!    urgent ([`cycle`]).

use crate::orchestrator::{RunInfo, RunState};
use std::collections::HashMap;

/// How much a session (or a group of them) wants attention; later variants
/// are more urgent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Level {
    /// Stopped or never started.
    Idle,
    /// Its turn is over and the user saw that.
    Done,
    Working,
    /// Its turn ended while the user was elsewhere.
    Unseen,
    /// It failed, or the stall detector thinks it is stuck.
    Error,
    /// It waits for an answer, an approval or a prompt on its screen.
    NeedsYou,
}

impl Level {
    /// A session's level; a stalled session counts as an error whatever its
    /// state says.
    pub fn of(r: &RunInfo) -> Level {
        match r.stalled {
            Some(_) => Level::Error,
            None => Level::of_state(r.state, r.unseen),
        }
    }

    /// The level of a state, given whether its last turn ended unseen (used
    /// for sessions and for agents started by hand in a terminal).
    pub fn of_state(state: RunState, unseen: bool) -> Level {
        // A queued session is about to work: it shows as working although
        // it does not count as busy for notices.
        match (Stage::of(state), unseen) {
            _ if state == RunState::Queued => Level::Working,
            (Stage::Busy, _) => Level::Working,
            (Stage::Asking, _) => Level::NeedsYou,
            (Stage::Resting, true) => Level::Unseen,
            (Stage::Resting, false) => Level::Done,
            (Stage::Off, _) if state == RunState::Failed => Level::Error,
            (Stage::Off, _) => Level::Idle,
        }
    }
}

/// The most urgent level among `runs`; `None` for an empty group.
pub fn rollup<'a>(runs: impl IntoIterator<Item = &'a RunInfo>) -> Option<Level> {
    runs.into_iter().fold(None, |best, r| {
        let l = Level::of(r);
        Some(best.map_or(l, |b: Level| b.max(l)))
    })
}

/// The session after (or before) `current` when sessions are ordered by
/// urgency, most urgent first; sessions of equal urgency keep the order of
/// `list`. Without a current one (or one not in the list) the walk starts at
/// the most urgent going forward and at the least urgent going back.
pub fn cycle<K: PartialEq + Clone>(list: &[(K, Level)], current: Option<&K>, forward: bool) -> Option<K> {
    if list.is_empty() {
        return None;
    }
    // Indexes into `list`, most urgent first (a stable sort keeps ties in order).
    let mut ranked: Vec<usize> = (0..list.len()).collect();
    ranked.sort_by(|&a, &b| list[b].1.cmp(&list[a].1));
    let len = ranked.len();
    let here = current.and_then(|c| ranked.iter().position(|&i| list[i].0 == *c));
    let pick = match here {
        Some(at) if forward => (at + 1) % len,
        Some(at) => (at + len - 1) % len,
        None if forward => 0,
        None => len - 1,
    };
    Some(list[ranked[pick]].0.clone())
}

/// What a run state means for attention.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    /// Producing output, or waiting on another agent.
    Busy,
    /// Waiting for the user.
    Asking,
    /// Its turn is over.
    Resting,
    /// Queued, stopped or failed: none of the above.
    Off,
}

impl Stage {
    fn of(s: RunState) -> Stage {
        match s {
            RunState::Working | RunState::WaitingOnAgent => Stage::Busy,
            RunState::Waiting => Stage::Asking,
            RunState::Idle | RunState::Done => Stage::Resting,
            RunState::Queued | RunState::Failed | RunState::Stopped => Stage::Off,
        }
    }

    /// Moving from `self` to `next` ends a turn.
    fn ends_turn(self, next: Stage) -> bool {
        next == Stage::Resting && matches!(self, Stage::Busy | Stage::Asking)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    /// The session started asking the user something.
    NeedsYou,
    /// The session's turn ended.
    Finished,
}

/// A change in a session the user may want to hear about.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub run_id: String,
    pub kind: NoticeKind,
    /// The session was the one on screen when it happened.
    pub on_screen: bool,
    /// The window had the keyboard focus when it happened.
    pub focused: bool,
}

impl Notice {
    /// A toast is for sessions the user cannot see right now.
    pub fn toast(&self) -> bool {
        !self.on_screen
    }

    /// Whether to ring (when sounds are on): a question always rings; a
    /// finished turn rings unless the user is looking at that very session.
    pub fn sound(&self) -> bool {
        match self.kind {
            NoticeKind::NeedsYou => true,
            NoticeKind::Finished => !self.user_looking(),
        }
    }

    fn user_looking(&self) -> bool {
        self.on_screen && self.focused
    }
}

/// One session as followed here.
#[derive(Clone, Copy, Debug)]
struct Track {
    state: RunState,
    unseen: bool,
}

/// What the user looks at.
#[derive(Clone, Debug)]
struct Gaze {
    shown: Option<String>,
    window_focused: bool,
}

impl Gaze {
    fn shows(&self, id: &str) -> bool {
        self.shown.as_deref() == Some(id)
    }
}

/// Follows every session's state (one per orchestrator / terminal set); fed
/// with [`Attention::observe`] once per tick.
#[derive(Debug)]
pub struct Attention {
    tracks: HashMap<String, Track>,
    gaze: Gaze,
    outbox: Vec<Notice>,
}

impl Default for Attention {
    fn default() -> Self {
        Attention { tracks: HashMap::new(), gaze: Gaze { shown: None, window_focused: true }, outbox: Vec::new() }
    }
}

impl Attention {
    /// The state of session `id` now. The first state seen for a session is
    /// only remembered (a session found idle was never busy).
    pub fn observe(&mut self, id: &str, state: RunState) {
        let Some(track) = self.tracks.get_mut(id) else {
            self.tracks.insert(id.to_string(), Track { state, unseen: false });
            return;
        };
        let (was, now) = (Stage::of(track.state), Stage::of(state));
        if track.state == state {
            return;
        }
        track.state = state;
        let on_screen = self.gaze.shows(id);
        let looking = on_screen && self.gaze.window_focused;
        let kind = if was.ends_turn(now) {
            track.unseen = !looking;
            Some(NoticeKind::Finished)
        } else {
            if now != Stage::Resting {
                track.unseen = false;
            }
            (now == Stage::Asking && was != Stage::Asking).then_some(NoticeKind::NeedsYou)
        };
        if let Some(kind) = kind {
            self.outbox.push(Notice { run_id: id.to_string(), kind, on_screen, focused: self.gaze.window_focused });
        }
    }

    /// The session on screen (`None`: no session is) and whether the window
    /// has the focus. A session on screen in a focused window counts as
    /// seen; returns whether that cleared its flag.
    pub fn set_viewing(&mut self, id: Option<&str>, focused: bool) -> bool {
        self.gaze = Gaze { shown: id.map(str::to_string), window_focused: focused };
        match id {
            Some(id) if focused => self.mark_seen(id),
            _ => false,
        }
    }

    /// The user opened session `id`; returns whether it was unseen.
    pub fn mark_seen(&mut self, id: &str) -> bool {
        self.tracks.get_mut(id).is_some_and(|t| std::mem::replace(&mut t.unseen, false))
    }

    pub fn is_unseen(&self, id: &str) -> bool {
        self.tracks.get(id).is_some_and(|t| t.unseen)
    }

    /// Session `id` is gone: its state, its flag and its pending notices.
    pub fn forget(&mut self, id: &str) {
        self.tracks.remove(id);
        self.outbox.retain(|n| n.run_id != id);
    }

    /// The notices since the last call, oldest first.
    pub fn take_notices(&mut self) -> Vec<Notice> {
        std::mem::take(&mut self.outbox)
    }
}

#[cfg(test)]
mod tests;
