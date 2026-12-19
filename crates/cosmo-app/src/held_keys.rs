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
//! releases come: there a press of a key not seen released is held. Some
//! are lost (two let go together come as one; those that come before a
//! just-opened overlay is drawn reach no listener of the app), so any
//! change of the modifiers heard releases the keys pressed before it (Ctrl
//! let go, or pressed again for the next Ctrl+K: the toolkit reports a
//! change only). And a release a repeat brings with it (when the two are
//! read apart) is told by the press right after it.

use gpui_kit::base::{Root, RootPlugin};
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// A key's last press, and how it was seen released since.
struct Press {
    at: Instant,
    up: Option<Up>,
}

enum Up {
    /// Its own release, at this time.
    Key(Instant),
    /// The modifiers changed.
    Modifiers,
}

thread_local! {
    /// Keys pressed, by name.
    static DOWN: RefCell<HashMap<String, Press>> = RefCell::new(HashMap::new());
    /// The press now being dispatched, when it is a toggle's that waits for
    /// the root to tell a new press from a repeat.
    static WAITING: RefCell<Option<(Keystroke, Box<dyn Action>)>> = const { RefCell::new(None) };
}

/// A held key's first repeat comes after the system's delay (at most
/// about a second and a half), the next ones much sooner: a key that came
/// longer ago and whose release was missed (it went to another window, a
/// web page) is pressed afresh.
const HELD: Duration = Duration::from_millis(1600);

/// A press this soon after the key's release is the release a repeat
/// brought (X11): no one presses a key again that fast.
const REPEAT_GAP: Duration = Duration::from_millis(30);

pub fn init(cx: &mut App) {
    Root::register_plugin::<Repeats>(cx, |_, _| Repeats);
    let x11 = cx.compositor_name() == "X11";
    cx.intercept_keystrokes(move |ev, _, cx| {
        WAITING.with(|w| w.borrow_mut().take());
        if !pressed(&ev.keystroke, Instant::now()) {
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
        surface.interactivity().capture_key_up(|ev, _, _| released(&ev.keystroke.key, Instant::now()));
        surface.interactivity().on_modifiers_changed(|_, _, _| modifiers_changed());
    }

    fn has_open_layers(&self, _: &App) -> bool {
        false
    }
}

/// Note a press of `k` at `now`: whether it may be a held key's repeat
/// (not seen released since its last press, or released just now).
fn pressed(k: &Keystroke, now: Instant) -> bool {
    let press = Press { at: now, up: None };
    let was = DOWN.with(|d| d.borrow_mut().insert(k.key.clone(), press));
    was.is_some_and(|p| match p.up {
        None => now.duration_since(p.at) < HELD,
        Some(Up::Key(up)) => now.duration_since(up) < REPEAT_GAP,
        Some(Up::Modifiers) => false,
    })
}

/// `key` came up at `now` (the window's root hears it).
fn released(key: &str, now: Instant) {
    DOWN.with(|d| {
        if let Some(p) = d.borrow_mut().get_mut(key) {
            p.up.get_or_insert(Up::Key(now));
        }
    });
}

/// The modifiers changed: the keys pressed before are released (their own
/// release may have been lost).
fn modifiers_changed() {
    DOWN.with(|d| d.borrow_mut().values_mut().for_each(|p| p.up = Some(Up::Modifiers)));
}

/// A press of `key` comes from elsewhere already known to be new (a web
/// page's shortcut): nothing earlier counts.
pub fn fresh(key: &str) {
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
    DOWN.with(|d| d.borrow().get(key).is_some_and(|p| p.up.is_none()))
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
    use super::{fresh, is_toggle, modifiers_changed, pressed, released};
    use gpui_kit::Keystroke;
    use std::time::{Duration, Instant};

    #[test]
    fn a_key_held_down_is_told_from_a_new_press() {
        let k = Keystroke::parse("ctrl-k").unwrap();
        let ms = Duration::from_millis;
        let t = Instant::now();
        assert!(!pressed(&k, t), "the first press");
        assert!(pressed(&k, t + ms(500)), "the first repeat, after the system's delay");
        assert!(pressed(&k, t + ms(533)), "the next repeats");
        // X11: a repeat's own release, read apart from its press.
        released("k", t + ms(558));
        assert!(pressed(&k, t + ms(558)), "the press right after it is still the repeat");
        released("k", t + ms(600));
        assert!(!pressed(&k, t + ms(700)), "pressed again after letting go");
        assert!(!pressed(&k, t + Duration::from_secs(5)), "a release missed long ago");
        // X11: K's release lost (with Ctrl's); Ctrl pressed again (or let
        // go) releases it, even right before the press.
        modifiers_changed();
        assert!(!pressed(&k, t + ms(5300)), "Ctrl came again: a new press");
        assert!(pressed(&k, t + ms(5800)), "no release since: held");
        fresh("k");
        assert!(!pressed(&k, t + ms(5810)), "a web page's press is new");
        assert!(is_toggle("cosmo::TogglePalette") && is_toggle("ToggleTheme"));
        assert!(!is_toggle("cosmo::NewTerminal") && !is_toggle("editor::Untoggle"));
    }
}
