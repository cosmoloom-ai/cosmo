use super::*;
use RunState::*;

fn info(id: &str, state: RunState, unseen: bool) -> RunInfo {
    RunInfo::test(id, state, unseen)
}

/// Feed `states` to a fresh tracker for session "s".
fn walk(states: &[RunState]) -> Attention {
    let mut a = Attention::default();
    for s in states {
        a.observe("s", *s);
    }
    a
}

#[test]
fn background_turn_end_is_flagged_until_the_session_is_opened() {
    let mut a = walk(&[Queued, Working, Idle]);
    assert!(a.is_unseen("s"));
    let notes = a.take_notices();
    assert_eq!(notes.iter().map(|n| n.kind).collect::<Vec<_>>(), [NoticeKind::Finished]);
    assert!(notes[0].toast() && notes[0].sound());
    assert!(a.take_notices().is_empty(), "notices are taken once");
    assert!(a.set_viewing(Some("s"), true), "opening clears the flag");
    assert!(!a.is_unseen("s"));
    assert!(!a.set_viewing(Some("s"), true), "nothing left to clear");
}

#[test]
fn turn_end_in_front_of_the_user_is_silent() {
    let mut a = walk(&[Working]);
    a.set_viewing(Some("s"), true);
    a.observe("s", Done);
    assert!(!a.is_unseen("s"));
    let n = &a.take_notices()[0];
    assert!(!n.toast() && !n.sound());
}

#[test]
fn on_screen_but_window_unfocused_rings_without_toast() {
    let mut a = walk(&[Working]);
    a.set_viewing(Some("s"), false);
    a.observe("s", Idle);
    assert!(a.is_unseen("s"), "an unfocused window is not looking");
    let n = &a.take_notices()[0];
    assert!(!n.toast() && n.sound());
    assert!(a.set_viewing(Some("s"), true), "focusing the window marks it seen");
}

#[test]
fn first_sighting_and_queued_starts_are_not_turn_ends() {
    let mut a = Attention::default();
    a.observe("idle", Idle);
    a.observe("q", Queued);
    a.observe("q", Idle);
    a.observe("q", Done);
    assert!(!a.is_unseen("idle") && !a.is_unseen("q"));
    assert!(a.take_notices().is_empty());
}

#[test]
fn any_non_resting_state_clears_the_flag() {
    let mut a = walk(&[Working, Idle]);
    a.observe("s", Working);
    assert!(!a.is_unseen("s"));
    a.observe("s", Idle);
    assert!(a.is_unseen("s"));
    a.observe("s", Done);
    assert!(a.is_unseen("s"), "idle → done keeps it");
    a.observe("s", Stopped);
    assert!(!a.is_unseen("s"));
}

#[test]
fn questions_notify_once_and_ring_even_when_watched() {
    let mut a = walk(&[Working]);
    a.set_viewing(Some("s"), true);
    a.observe("s", Waiting);
    a.observe("s", Waiting);
    let n = a.take_notices();
    assert_eq!(n.len(), 1);
    assert_eq!(n[0].kind, NoticeKind::NeedsYou);
    assert!(!n[0].toast() && n[0].sound());
    // Answered from elsewhere while the user looks away: the turn ends unseen.
    a.set_viewing(Some("other"), true);
    a.observe("s", Idle);
    assert!(a.is_unseen("s"));
    assert_eq!(a.take_notices()[0].kind, NoticeKind::Finished);
}

#[test]
fn forgetting_resets_the_session() {
    let mut a = walk(&[Working, Idle]);
    a.forget("s");
    assert!(!a.is_unseen("s"));
    assert!(a.take_notices().is_empty(), "pending notices go too");
    a.observe("s", Idle);
    assert!(!a.is_unseen("s"), "a new baseline");
    assert!(!a.mark_seen("nobody"));
}

#[test]
fn levels_order_urgency() {
    let cases = [
        (Waiting, false, Level::NeedsYou),
        (Failed, false, Level::Error),
        (Idle, true, Level::Unseen),
        (Done, true, Level::Unseen),
        (Working, false, Level::Working),
        (WaitingOnAgent, false, Level::Working),
        (Queued, false, Level::Working),
        (Idle, false, Level::Done),
        (Done, false, Level::Done),
        (Stopped, false, Level::Idle),
    ];
    for (state, unseen, want) in cases {
        assert_eq!(Level::of(&info("x", state, unseen)), want, "{state:?} unseen={unseen}");
    }
    let mut ladder = [Level::Done, Level::NeedsYou, Level::Idle, Level::Unseen, Level::Error, Level::Working];
    ladder.sort();
    assert_eq!(ladder, [Level::Idle, Level::Done, Level::Working, Level::Unseen, Level::Error, Level::NeedsYou]);
}

#[test]
fn cycling_goes_from_most_to_least_urgent() {
    let list = [("a", Level::Done), ("b", Level::Working), ("c", Level::NeedsYou), ("d", Level::Unseen), ("e", Level::Working)];
    let order: Vec<&str> = std::iter::successors(cycle(&list, None, true), |cur| cycle(&list, Some(cur), true)).take(6).collect();
    assert_eq!(order, ["c", "d", "b", "e", "a", "c"], "ties keep their order; the walk wraps");
    assert_eq!(cycle(&list, None, false), Some("a"));
    assert_eq!(cycle(&list, Some(&"c"), false), Some("a"));
    assert_eq!(cycle(&list, Some(&"zzz"), true), Some("c"));
    assert_eq!(cycle::<&str>(&[], None, true), None);
}

#[test]
fn rollup_is_the_most_urgent_member() {
    let idle = info("a", Idle, false);
    let busy = info("b", Working, false);
    let unseen = info("c", Done, true);
    let asking = info("d", Waiting, false);
    assert_eq!(rollup([] as [&RunInfo; 0]), None);
    assert_eq!(rollup([&idle]), Some(Level::Done));
    assert_eq!(rollup([&idle, &busy]), Some(Level::Working));
    assert_eq!(rollup([&busy, &unseen, &idle]), Some(Level::Unseen));
    assert_eq!(rollup([&unseen, &asking]), Some(Level::NeedsYou));
    let mut stuck = info("e", Working, false);
    stuck.stalled = Some(crate::orchestrator::Stall::Silent);
    assert_eq!(rollup([&unseen, &stuck]), Some(Level::Error));
}
