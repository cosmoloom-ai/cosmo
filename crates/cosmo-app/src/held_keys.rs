//! A key held down runs a toggle once. The system repeats a held key, and
//! each repeat ran its binding again: holding Ctrl+K opened and closed the
//! palette over and over.
//!
//! The toolkit runs a key's binding before anything hears whether the key
//! is a repeat, so the app notes presses itself, before the bindings. A
//! toggle's key (an action named `Toggle…`) seen released since its last
//! press runs as usual. One not seen released may be held, and its press
//! waits for the window's first key listener (on the root, put there by a
//! root plugin), which hears the system's own word on it and runs the toggle
//! only for a new press. The root hears every release too (an overlay such
//! as the palette is drawn outside the app's own root). The system's word
//! is needed on macOS, which sends no release for a key pressed with ⌘: a
//! quick second ⌘K is a new press. X11 never marks a repeat, but its
//! releases come: there a press of a key not seen released is held.

use gpui_kit::base::{Root, RootPlugin};
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

thread_local! {
    /// Keys pressed and not seen released, with when each last came.
    static DOWN: RefCell<HashMap<String, Instant>> = RefCell::new(HashMap::new());
    /// The press now being dispatched, when it is a toggle's that waits for
    /// the root to tell a new press from a repeat.
    static WAITING: RefCell<Option<(Keystroke, Box<dyn Action>)>> = const { RefCell::new(None) };
}

/// A held key's first repeat comes after the system's delay (at most
/// about a second and a half), the next ones much sooner: a key that came
/// longer ago and whose release was missed (it went to another window, a
/// web page) is pressed afresh.
const HELD: Duration = Duration::from_millis(1600);

pub fn init(cx: &mut App) {
    Root::register_plugin::<Repeats>(cx, |_, _| Repeats);
    let x11 = cx.compositor_name() == "X11";
    cx.intercept_keystrokes(move |ev, _, cx| {
        WAITING.with(|w| w.borrow_mut().take());
        if !pressed(&ev.keystroke.key, Instant::now()) {
            return;
        }
        let Some(action) = toggle_of(&ev.keystroke, &ev.context_stack, cx) else { return };
        cx.stop_propagation();
        if !x11 {
            WAITING.with(|w| *w.borrow_mut() = Some((ev.keystroke.clone(), action)));
        }
    })
    .detach();
}

/// The root's first key listener: a waiting toggle runs if its press is
/// new; and every key's release, wherever the keys are.
struct Repeats;

impl Render for Repeats {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        Empty
    }
}

impl RootPlugin for Repeats {
    fn style(&self, surface: &mut Stateful<Div>, _: &mut Window, _: &mut App) {
        surface.interactivity().capture_key_down(|ev, window, cx| {
            let Some((k, action)) = WAITING.with(|w| w.borrow_mut().take()) else { return };
            if k == ev.keystroke && !ev.is_held {
                window.dispatch_action(action, cx);
            }
        });
        surface.interactivity().capture_key_up(|ev, _, _| released(&ev.keystroke.key));
    }

    fn has_open_layers(&self, _: &App) -> bool {
        false
    }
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

/// Whether `key` was pressed and not seen released.
#[cfg(test)]
pub fn is_down(key: &str) -> bool {
    DOWN.with(|d| d.borrow().contains_key(key))
}

/// The toggle the binding of `k` runs where the keys are (`context`), if
/// that binding runs one.
fn toggle_of(k: &Keystroke, context: &[KeyContext], cx: &App) -> Option<Box<dyn Action>> {
    let keymap = cx.key_bindings();
    let (bindings, _) = keymap.borrow().bindings_for_input(std::slice::from_ref(k), context);
    bindings.first().filter(|b| is_toggle(b.action().name())).map(|b| b.action().boxed_clone())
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
