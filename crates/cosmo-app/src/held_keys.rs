//! A key held down runs a toggle once. The system repeats a held key, and
//! each repeat ran its binding again: holding Ctrl+K opened and closed the
//! palette over and over. The toolkit runs a key's binding before anything
//! hears whether the key is a repeat, so the app keeps its own note: a key
//! that comes again before it was seen released is held, and a toggle
//! (an action named `Toggle…`) bound to it is not run again.

use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

thread_local! {
    /// Keys pressed and not seen released, with when each last came.
    static DOWN: RefCell<HashMap<String, Instant>> = RefCell::new(HashMap::new());
}

/// A held key's first repeat comes after the system's delay (at most
/// about a second and a half), the next ones much sooner: a key that came
/// longer ago and whose release was missed (it went to another window, a
/// web page) is pressed afresh.
const HELD: Duration = Duration::from_millis(1600);

pub fn init(cx: &mut App) {
    cx.intercept_keystrokes(|ev, _, cx| {
        if pressed(&ev.keystroke.key, Instant::now()) && runs_toggle(&ev.keystroke, &ev.context_stack, cx) {
            cx.stop_propagation();
        }
    })
    .detach();
}

/// Note a press of `key` at `now`: whether it is a held key's repeat.
fn pressed(key: &str, now: Instant) -> bool {
    DOWN.with(|d| d.borrow_mut().insert(key.to_string(), now)).is_some_and(|was| now.duration_since(was) < HELD)
}

/// `key` came up (the window's root hears it), or a press of it arrives
/// from elsewhere already known to be fresh (a web page's shortcut).
pub fn released(key: &str) {
    DOWN.with(|d| d.borrow_mut().remove(key));
}

/// Every key up (the UI tests press keys without releasing them).
#[cfg(test)]
pub fn release_all() {
    DOWN.with(|d| d.borrow_mut().clear());
}

/// Whether the binding `k` runs where the keys are (`context`) is a toggle.
fn runs_toggle(k: &Keystroke, context: &[KeyContext], cx: &App) -> bool {
    let keymap = cx.key_bindings();
    let (bindings, _) = keymap.borrow().bindings_for_input(std::slice::from_ref(k), context);
    bindings.first().is_some_and(|b| is_toggle(b.action().name()))
}

fn is_toggle(action: &str) -> bool {
    action.rsplit("::").next().is_some_and(|n| n.starts_with("Toggle"))
}

#[cfg(test)]
mod tests {
    use super::{is_toggle, pressed, released};
    use std::time::{Duration, Instant};

    #[test]
    fn a_key_held_down_is_told_from_a_new_press() {
        let t = Instant::now();
        assert!(!pressed("k", t), "the first press");
        assert!(pressed("k", t + Duration::from_millis(500)), "the first repeat, after the system's delay");
        assert!(pressed("k", t + Duration::from_millis(533)), "the next repeats");
        released("k");
        assert!(!pressed("k", t + Duration::from_millis(700)), "pressed again after letting go");
        assert!(!pressed("k", t + Duration::from_secs(5)), "a release missed long ago");
        assert!(is_toggle("cosmo::TogglePalette") && is_toggle("ToggleTheme"));
        assert!(!is_toggle("cosmo::NewTerminal") && !is_toggle("editor::Untoggle"));
    }
}
