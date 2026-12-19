//! A web page drawn by the app itself (Linux): WebKitGTK renders it off
//! screen on a thread of its own ([`engine`]) and the page's area in the
//! window draws the newest frame and hands the page the pointer, the wheel,
//! keys and typed text. Nothing native sits over the window, so it works in
//! X11 and Wayland sessions alike, and menus and dialogs simply draw over
//! the page.
//!
//! WebKitGTK is loaded when the first page is made ([`ffi`]): without it
//! (or without a display) no page is made and callers show something else.

#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

pub mod engine;
mod ffi;

use engine::{Engine, Hover, Input, OptionItem};
use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

pub use engine::Event;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

thread_local! {
    /// The app asked a page for its selected text (Ctrl+C, Ctrl+X) and has
    /// not had it yet.
    static COPYING: Cell<bool> = const { Cell::new(false) };
    /// The last frames of pages that closed: the window's image store lets
    /// them go at the next page's paint (a page has no window when it
    /// closes).
    static RETIRED: RefCell<Vec<Arc<RenderImage>>> = const { RefCell::new(Vec::new()) };
}

/// Pointer moves on their way to GTK's thread, by page: only the newest is
/// sent (a fast mouse makes hundreds a second, and GTK's thread may be busy
/// drawing). Anything else a page is sent goes after the move before it.
#[derive(Default)]
struct Moves {
    /// Bumped when a move is sent early, so a queued send finds it gone.
    generation: u64,
    next: Option<Input>,
}

static MOVES: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<u64, Moves>>> = std::sync::LazyLock::new(Default::default);

fn moves() -> std::sync::MutexGuard<'static, std::collections::HashMap<u64, Moves>> {
    MOVES.lock().unwrap_or_else(|e| e.into_inner())
}

/// Whether the app is waiting for a page's selected text (then no more).
pub fn take_copying() -> bool {
    COPYING.with(|c| c.replace(false))
}

/// The focused document and element, down through same-origin frames (a
/// screen on the canvas is a page in a frame).
const FOCUSED_JS: &str = "var d=document,a=d.activeElement;\
try{while(a&&(a.tagName==='IFRAME'||a.tagName==='FRAME')&&a.contentDocument){d=a.contentDocument;a=d.activeElement;}}catch(e){}";

/// The page's selected text (in a field or the page), sent back to the app
/// as `copied <text>`; with `cut`, the selection is deleted too. The page
/// copies through the app: GTK's own clipboard may not reach the system
/// from a window that is never shown (Wayland).
fn copy_js(cut: bool) -> String {
    format!(
        "(function(){{{FOCUSED_JS}var s='';\
try{{if(a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA')&&a.selectionStart!=null)s=a.value.substring(a.selectionStart,a.selectionEnd);else s=String((d.defaultView||window).getSelection());}}catch(e){{}}\
window.ipc.postMessage('\\u0001cosmo copied '+s);\
{}}})();",
        if cut { "if(s)d.execCommand('delete');" } else { "" }
    )
}

/// Put `text` into the page where its caret is.
fn paste_js(text: &str) -> String {
    let text = serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    format!("(function(){{{FOCUSED_JS}d.execCommand('insertText',false,{text});}})();")
}

/// A page drawn off screen, on the app's side.
pub struct View {
    pub id: u64,
    engine: &'static Engine,
    shared: Arc<engine::Shared>,
    image: RefCell<Option<Arc<RenderImage>>>,
    focus: RefCell<Option<FocusHandle>>,
    hitbox: RefCell<Option<Hitbox>>,
    bounds: Cell<Option<Bounds<Pixels>>>,
    /// The size (device pixels) and scale last given to the page.
    sized: Cell<(i32, i32, f32)>,
    /// Pointer buttons held down in the page (GDK's masks).
    buttons: Rc<Cell<u32>>,
    inside: Rc<Cell<bool>>,
    hover: Cell<Hover>,
    /// The page has GTK's keyboard focus.
    focused: Rc<Cell<bool>>,
    /// Keys pressed into the page, to release there too.
    pressed: Rc<RefCell<Vec<u32>>>,
    /// An open `<select>` list: where (points, in the page) and its items.
    pub options: RefCell<Option<(Bounds<Pixels>, Vec<OptionItem>)>>,
    active: Cell<bool>,
}

impl View {
    /// Make a page that loads `home` (`cosmo://localhost/…`): `Err` when
    /// there is no WebKitGTK or no display. `events` gets what every page
    /// tells (set by the first call).
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        home: String,
        data_dir: std::path::PathBuf,
        serve: super::webview::Serve,
        script: String,
        bg: (f64, f64, f64),
        events: futures::channel::mpsc::UnboundedSender<Event>,
    ) -> Result<Self, String> {
        let engine = engine::start(events)?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let shared = Arc::new(engine::Shared::default());
        let s = shared.clone();
        engine::run(engine, move |e| engine::make(e, id, home, data_dir, serve, script, bg, s));
        Ok(Self {
            id,
            engine,
            shared,
            image: RefCell::default(),
            focus: RefCell::default(),
            hitbox: RefCell::default(),
            bounds: Cell::default(),
            sized: Cell::new((0, 0, 0.)),
            buttons: Rc::default(),
            inside: Rc::default(),
            hover: Cell::new(Hover::Other),
            focused: Rc::default(),
            pressed: Rc::default(),
            options: RefCell::default(),
            active: Cell::new(false),
        })
    }

    fn input(&self, ev: Input) {
        send_input(self.engine, self.id, ev);
    }

    /// Takes keys once clicked.
    pub fn set_focus_handle(&self, focus: FocusHandle) {
        *self.focus.borrow_mut() = Some(focus);
    }

    pub fn load(&self, url: &str) {
        let (id, url) = (self.id, url.to_string());
        engine::run(self.engine, move |e| engine::load(e, id, url));
    }

    pub fn run_script(&self, js: &str) {
        let (id, js) = (self.id, js.to_string());
        engine::run(self.engine, move |e| engine::script(e, id, js));
    }

    /// Frames are copied while the page shows.
    pub fn set_active(&self, on: bool) {
        if self.active.replace(on) == on {
            return;
        }
        let id = self.id;
        engine::run(self.engine, move |e| engine::set_active(e, id, on));
        if !on {
            self.reset();
        }
    }

    /// The page's pointer changed.
    pub fn set_hover(&self, h: Hover) {
        self.hover.set(h);
    }

    pub fn hover(&self) -> Hover {
        self.hover.get()
    }

    /// Pick an item of the open `<select>` list, or close it.
    pub fn pick_option(&self, index: Option<u32>) {
        self.options.borrow_mut().take();
        let id = self.id;
        engine::run(self.engine, move |e| engine::pick_option(e, id, index));
    }

    /// Laid out at `area` (prepaint): the page takes that size, the area
    /// takes the pointer and, when clicked, the keys.
    pub fn place(&self, area: Bounds<Pixels>, window: &mut Window, cx: &App) {
        let scale = window.scale_factor();
        let w = (f32::from(area.size.width) * scale).round() as i32;
        let h = (f32::from(area.size.height) * scale).round() as i32;
        if self.sized.get() != (w, h, scale) && w > 0 && h > 0 {
            self.sized.set((w, h, scale));
            let id = self.id;
            engine::run(self.engine, move |e| engine::resize(e, id, w, h, scale));
        }
        self.bounds.set(Some(area));
        if let Some(focus) = &*self.focus.borrow() {
            window.set_focus_handle(focus, cx);
        }
        *self.hitbox.borrow_mut() = Some(window.insert_hitbox(area, HitboxBehavior::Normal));
    }

    /// Draw the page and take its input (paint, after [`place`](Self::place)).
    pub fn paint(&self, window: &mut Window, cx: &mut App) {
        for old in RETIRED.with(|r| std::mem::take(&mut *r.borrow_mut())) {
            let _ = window.drop_image(old);
        }
        let Some(bounds) = self.bounds.get() else { return };
        let fresh = {
            let mut f = self.shared.frame.lock().unwrap_or_else(|e| e.into_inner());
            if f.fresh && f.w > 0 && f.h > 0 {
                f.fresh = false;
                // GPUI keeps images as BGRA, the order cairo paints in.
                image::RgbaImage::from_raw(f.w as u32, f.h as u32, f.data.clone()).map(|b| Arc::new(RenderImage::new(vec![image::Frame::new(b)])))
            } else {
                None
            }
        };
        if let Some(image) = fresh
            && let Some(old) = self.image.borrow_mut().replace(image)
        {
            let _ = window.drop_image(old);
        }
        if let Some(image) = self.image.borrow().clone() {
            let _ = window.paint_image(bounds, bounds, Corners::default(), image, 0, false);
        }
        let Some(hitbox) = self.hitbox.borrow().clone() else { return };
        let cursor = match self.hover.get() {
            Hover::Link => CursorStyle::PointingHand,
            Hover::Text => CursorStyle::IBeam,
            Hover::Other => CursorStyle::Arrow,
        };
        window.set_cursor_style(cursor, &hitbox);
        self.listen(bounds, &hitbox, window);
        if let Some(focus) = self.focus.borrow().clone() {
            let has = focus.is_focused(window);
            if self.focused.get() != has {
                self.focused.set(has);
                self.input(Input::Focus(has));
            }
            self.keys(&focus, window);
            window.handle_input(&focus, Typing { engine: self.engine, id: self.id }, cx);
        }
    }

    fn listen(&self, bounds: Bounds<Pixels>, hitbox: &Hitbox, window: &mut Window) {
        let at = move |p: Point<Pixels>| (f64::from(f32::from(p.x - bounds.origin.x)), f64::from(f32::from(p.y - bounds.origin.y)));
        let (engine, id) = (self.engine, self.id);
        {
            let (hitbox, buttons, inside) = (hitbox.clone(), self.buttons.clone(), self.inside.clone());
            window.on_mouse_event(move |ev: &MouseMoveEvent, phase, window, _| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                let over = hitbox.is_hovered(window);
                if over || buttons.get() != 0 {
                    inside.set(true);
                    let (x, y) = at(ev.position);
                    send_input(engine, id, Input::Move { x, y, state: mods(&ev.modifiers) | buttons.get() });
                } else if inside.replace(false) {
                    send_input(engine, id, Input::Leave);
                }
            });
        }
        {
            let (hitbox, buttons) = (hitbox.clone(), self.buttons.clone());
            let focus = self.focus.borrow().clone();
            window.on_mouse_event(move |ev: &MouseDownEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble || !hitbox.is_hovered(window) {
                    return;
                }
                let Some((button, mask)) = button(ev.button) else { return };
                if let Some(f) = &focus {
                    window.focus(f, cx);
                }
                let (x, y) = at(ev.position);
                send_input(engine, id, Input::Focus(true));
                send_input(engine, id, Input::Press { x, y, button, clicks: ev.click_count.clamp(1, 3) as u32, state: mods(&ev.modifiers) | buttons.get() });
                buttons.set(buttons.get() | mask);
                cx.stop_propagation();
            });
        }
        {
            let buttons = self.buttons.clone();
            window.on_mouse_event(move |ev: &MouseUpEvent, phase, _, _| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                let Some((button, mask)) = button(ev.button) else { return };
                if buttons.get() & mask == 0 {
                    return;
                }
                let state = mods(&ev.modifiers) | buttons.get();
                buttons.set(buttons.get() & !mask);
                let (x, y) = at(ev.position);
                send_input(engine, id, Input::Release { x, y, button, state });
            });
        }
        {
            let hitbox = hitbox.clone();
            window.on_mouse_event(move |ev: &ScrollEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble || !hitbox.should_handle_scroll(window) {
                    return;
                }
                // GDK's smooth steps: one is a wheel notch (some 40 pixels
                // of a touchpad's), down and right positive.
                let (dx, dy) = match ev.delta {
                    ScrollDelta::Pixels(p) => (-f64::from(f32::from(p.x)) / 40., -f64::from(f32::from(p.y)) / 40.),
                    ScrollDelta::Lines(l) => (-f64::from(l.x), -f64::from(l.y)),
                };
                let (x, y) = at(ev.position);
                send_input(engine, id, Input::Scroll { x, y, dx, dy, state: mods(&ev.modifiers) });
                cx.stop_propagation();
            });
        }
    }

    fn keys(&self, focus: &FocusHandle, window: &mut Window) {
        let (engine, id) = (self.engine, self.id);
        {
            let (focus, pressed) = (focus.clone(), self.pressed.clone());
            window.on_key_event(move |ev: &KeyDownEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble || !focus.is_focused(window) {
                    return;
                }
                let k = &ev.keystroke;
                let m = &k.modifiers;
                if m.control && !m.alt && !m.platform && !m.shift && matches!(k.key.as_str(), "c" | "x" | "v") {
                    let js = if k.key == "v" {
                        cx.read_from_clipboard().and_then(|c| c.text()).map(|t| paste_js(&t))
                    } else {
                        COPYING.with(|c| c.set(true));
                        Some(copy_js(k.key == "x"))
                    };
                    if let Some(js) = js {
                        engine::run(engine, move |e| engine::script(e, id, js));
                    }
                    cx.stop_propagation();
                    return;
                }
                let Some(keyval) = page_key(k) else { return };
                send_input(engine, id, Input::Key { press: true, keyval, state: mods(&k.modifiers), text: None });
                // A held key repeats its press; one release ends it.
                let mut held = pressed.borrow_mut();
                if !held.contains(&keyval) {
                    held.push(keyval);
                }
                cx.stop_propagation();
            });
        }
        {
            let (focus, pressed) = (focus.clone(), self.pressed.clone());
            window.on_key_event(move |ev: &KeyUpEvent, phase, window, _| {
                if phase != DispatchPhase::Bubble || !focus.is_focused(window) {
                    return;
                }
                let k = &ev.keystroke;
                let Some(keyval) = page_key(k) else { return };
                let mut p = pressed.borrow_mut();
                if let Some(i) = p.iter().position(|v| *v == keyval) {
                    p.remove(i);
                    send_input(engine, id, Input::Key { press: false, keyval, state: mods(&k.modifiers), text: None });
                }
            });
        }
    }

    /// The page went off screen: nothing is held in it any more.
    pub fn reset(&self) {
        self.buttons.set(0);
        self.inside.set(false);
        for keyval in self.pressed.borrow_mut().drain(..) {
            self.input(Input::Key { press: false, keyval, state: 0, text: None });
        }
    }

}

impl Drop for View {
    fn drop(&mut self) {
        let id = self.id;
        moves().remove(&id);
        if let Some(image) = self.image.get_mut().take() {
            RETIRED.with(|r| r.borrow_mut().push(image));
        }
        engine::run(self.engine, move |e| engine::close(e, id));
    }
}

/// Send `ev` to page `id` on GTK's thread: moves are merged (see
/// [`Moves`]); anything else first sends the move waiting before it.
fn send_input(engine: &'static Engine, id: u64, ev: Input) {
    let mut all = moves();
    let slot = all.entry(id).or_default();
    if matches!(ev, Input::Move { .. }) {
        if slot.next.replace(ev).is_none() {
            let generation = slot.generation;
            drop(all);
            engine::run(engine, move |e| {
                let ev = moves().get_mut(&id).filter(|m| m.generation == generation).and_then(|m| m.next.take());
                if let Some(ev) = ev {
                    engine::input(e, id, ev);
                }
            });
        }
        return;
    }
    slot.generation += 1;
    let before = slot.next.take();
    drop(all);
    engine::run(engine, move |e| {
        if let Some(m) = before {
            engine::input(e, id, m);
        }
        engine::input(e, id, ev);
    });
}

fn mods(m: &Modifiers) -> u32 {
    let mut s = 0;
    if m.shift {
        s |= ffi::SHIFT_MASK;
    }
    if m.control {
        s |= ffi::CONTROL_MASK;
    }
    if m.alt {
        s |= ffi::MOD1_MASK;
    }
    if m.platform {
        s |= ffi::SUPER_MASK;
    }
    s
}

fn button(b: MouseButton) -> Option<(u32, u32)> {
    match b {
        MouseButton::Left => Some((1, ffi::BUTTON1_MASK)),
        MouseButton::Middle => Some((2, ffi::BUTTON2_MASK)),
        MouseButton::Right => Some((3, ffi::BUTTON3_MASK)),
        _ => None,
    }
}

/// The GDK key a keystroke sends to the page as a key, when it does:
/// keys that type nothing (Enter, arrows, Backspace…) and Ctrl with the
/// letters the page keeps (editing: select all, undo, copy…). Typed text
/// comes through the input handler ([`Typing`]); the app's own shortcuts
/// (Ctrl+K, Ctrl+N…) stay with the app.
pub fn page_key(k: &Keystroke) -> Option<u32> {
    let m = &k.modifiers;
    let named = match k.key.as_str() {
        "enter" => Some(0xff0d),
        "backspace" => Some(0xff08),
        "tab" => Some(if m.shift { 0xfe20 } else { 0xff09 }),
        "escape" => Some(0xff1b),
        "delete" => Some(0xffff),
        "insert" => Some(0xff63),
        "left" => Some(0xff51),
        "up" => Some(0xff52),
        "right" => Some(0xff53),
        "down" => Some(0xff54),
        "home" => Some(0xff50),
        "end" => Some(0xff57),
        "pageup" => Some(0xff55),
        "pagedown" => Some(0xff56),
        f if f.len() >= 2 && f.starts_with('f') && f[1..].parse::<u32>().is_ok_and(|n| (1..=12).contains(&n)) => {
            // F12 stays with the app's own key bindings, like the others.
            None
        }
        _ => None,
    };
    if named.is_some() {
        // With Ctrl or Alt these are the app's (Ctrl+Tab: the next tab).
        return if (m.control && k.key == "tab") || m.platform { None } else { named };
    }
    let one = k.key.chars().count() == 1;
    if m.control && !m.alt && !m.platform && one {
        let c = k.key.chars().next().unwrap_or(' ').to_ascii_lowercase();
        if super::webview::page_keeps(c) && c != 'q' {
            // Shift turns the letter upper case, as GDK gives it.
            let c = if m.shift { c.to_ascii_uppercase() } else { c };
            return Some(c as u32);
        }
        // A page's own zoom keys (the Screens canvas zooms with them), as
        // the page has them on the other systems.
        if matches!(c, '=' | '+' | '-' | '0') {
            let c = if c == '=' && m.shift { '+' } else { c };
            return Some(c as u32);
        }
    }
    None
}

/// Typed text for the page (the window's input handler while the page has
/// the keys): each character goes to it as a key press.
struct Typing {
    engine: &'static Engine,
    id: u64,
}

impl InputHandler for Typing {
    fn selected_text_range(&mut self, _ignore_disabled_input: bool, _window: &mut Window, _cx: &mut App) -> Option<UTF16Selection> {
        None
    }

    fn marked_text_range(&mut self, _window: &mut Window, _cx: &mut App) -> Option<std::ops::Range<usize>> {
        None
    }

    fn text_for_range(&mut self, _range: std::ops::Range<usize>, _adjusted: &mut Option<std::ops::Range<usize>>, _window: &mut Window, _cx: &mut App) -> Option<String> {
        None
    }

    fn replace_text_in_range(&mut self, _range: Option<std::ops::Range<usize>>, text: &str, _window: &mut Window, _cx: &mut App) {
        // Enter and Tab came as keys already.
        let text: String = text.chars().filter(|c| !c.is_control()).collect();
        if !text.is_empty() {
            send_input(self.engine, self.id, Input::Text(text));
        }
    }

    fn replace_and_mark_text_in_range(&mut self, _range: Option<std::ops::Range<usize>>, _text: &str, _selected: Option<std::ops::Range<usize>>, _window: &mut Window, _cx: &mut App) {
        // Text being composed is not shown in the page; it arrives once
        // committed (`replace_text_in_range`).
    }

    fn unmark_text(&mut self, _window: &mut Window, _cx: &mut App) {}

    fn bounds_for_range(&mut self, _range: std::ops::Range<usize>, _window: &mut Window, _cx: &mut App) -> Option<Bounds<Pixels>> {
        None
    }

    fn character_index_for_point(&mut self, _point: Point<Pixels>, _window: &mut Window, _cx: &mut App) -> Option<usize> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::page_key;
    use gpui_kit::{Keystroke, Modifiers};

    fn ks(key: &str, control: bool, shift: bool) -> Keystroke {
        Keystroke { modifiers: Modifiers { control, shift, ..Default::default() }, key: key.into(), key_char: None }
    }

    #[test]
    fn the_page_gets_editing_keys_and_the_app_keeps_its_shortcuts() {
        assert_eq!(page_key(&ks("enter", false, false)), Some(0xff0d));
        assert_eq!(page_key(&ks("left", false, true)), Some(0xff51));
        assert_eq!(page_key(&ks("a", true, false)), Some('a' as u32));
        assert_eq!(page_key(&ks("z", true, true)), Some('Z' as u32));
        assert_eq!(page_key(&ks("v", true, false)), Some('v' as u32));
        // The app's: palette, new task, quit, next tab.
        assert_eq!(page_key(&ks("k", true, false)), None);
        assert_eq!(page_key(&ks("n", true, false)), None);
        assert_eq!(page_key(&ks("q", true, false)), None);
        assert_eq!(page_key(&ks("tab", true, false)), None);
        // The page's zoom keys.
        assert_eq!(page_key(&ks("=", true, false)), Some('=' as u32));
        assert_eq!(page_key(&ks("=", true, true)), Some('+' as u32));
        assert_eq!(page_key(&ks("-", true, false)), Some('-' as u32));
        assert_eq!(page_key(&ks("0", true, false)), Some('0' as u32));
        // Plain letters are typed text, not keys.
        assert_eq!(page_key(&ks("a", false, false)), None);
    }
}
