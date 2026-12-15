//! Chromium drawn off-screen (CEF's windowless rendering), for where its view
//! cannot be a child window of the app's: a Linux Wayland session, which has
//! no child windows. Chromium paints the page into a buffer ([`Surface`],
//! `on_paint`); the web view's area draws the newest one as an image and
//! hands the page the pointer, the wheel, keys and typed text
//! ([`OffScreen::place`], [`OffScreen::paint`]). Being part of GPUI's frame,
//! such a page needs none of the native view's hiding: dialogs, menus and
//! toasts are simply drawn over it.
//!
//! `COSMO_WEB_OSR=1` draws off-screen everywhere, to try it on macOS or
//! Windows.

use gpui_kit::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

/// Whether web views are drawn off-screen here.
pub fn enabled() -> bool {
    std::env::var_os("COSMO_WEB_OSR").is_some_and(|v| !v.is_empty() && v != "0") || super::web_engine::wayland()
}

/// A picture as Chromium paints it: BGRA, `w`×`h` pixels.
struct Pixmap {
    data: Vec<u8>,
    w: usize,
    h: usize,
}

#[derive(Default)]
struct State {
    /// The area's size in points, and the window's pixels per point.
    size: (i32, i32),
    scale: f32,
    /// The page as last painted.
    view: Option<Pixmap>,
    /// An open `<select>` list: where (in points) and its pixels.
    popup: Option<(cef::Rect, Option<Pixmap>)>,
    /// A new picture waits to be shown.
    fresh: bool,
    cursor: Option<CursorStyle>,
    /// The window the area is in, to draw again when the page changes.
    window: Option<AnyWindowHandle>,
}

/// What Chromium and the app share about one off-screen page (Chromium's
/// callbacks come on the app's main thread, inside its message loop).
#[derive(Default)]
pub struct Surface(Mutex<State>);

impl Surface {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The page's pointer changed (the display handler's `on_cursor_change`).
    pub fn set_cursor(&self, kind: cef::CursorType) {
        use cef::CursorType as C;
        let style = match kind {
            C::HAND => CursorStyle::PointingHand,
            C::IBEAM => CursorStyle::IBeam,
            C::CROSS => CursorStyle::Crosshair,
            C::EASTRESIZE | C::WESTRESIZE | C::EASTWESTRESIZE => CursorStyle::ResizeLeftRight,
            C::NORTHRESIZE | C::SOUTHRESIZE | C::NORTHSOUTHRESIZE => CursorStyle::ResizeUpDown,
            C::NORTHEASTRESIZE | C::SOUTHWESTRESIZE | C::NORTHEASTSOUTHWESTRESIZE => CursorStyle::ResizeUpRightDownLeft,
            C::NORTHWESTRESIZE | C::SOUTHEASTRESIZE | C::NORTHWESTSOUTHEASTRESIZE => CursorStyle::ResizeUpLeftDownRight,
            C::COLUMNRESIZE => CursorStyle::ResizeColumn,
            C::ROWRESIZE => CursorStyle::ResizeRow,
            C::GRAB => CursorStyle::OpenHand,
            C::GRABBING => CursorStyle::ClosedHand,
            C::NOTALLOWED | C::NODROP => CursorStyle::OperationNotAllowed,
            C::CONTEXTMENU => CursorStyle::ContextualMenu,
            C::ALIAS => CursorStyle::DragLink,
            C::COPY => CursorStyle::DragCopy,
            _ => CursorStyle::Arrow,
        };
        self.state().cursor = Some(style);
    }

    fn painted(&self) {
        let mut s = self.state();
        s.fresh = true;
        if let Some(w) = s.window {
            let mut list = PAINTED.lock().unwrap_or_else(|e| e.into_inner());
            if !list.contains(&w) {
                list.push(w);
            }
        }
    }
}

/// The windows whose pages painted since the message loop last ran.
static PAINTED: Mutex<Vec<AnyWindowHandle>> = Mutex::new(Vec::new());

/// Draw the windows whose off-screen pages changed (after each turn of
/// Chromium's message loop, `web_engine`).
pub fn redraw(cx: &mut AsyncApp) {
    let windows = std::mem::take(&mut *PAINTED.lock().unwrap_or_else(|e| e.into_inner()));
    for w in windows {
        let _ = cx.update_window(w, |_, window, _| window.refresh());
    }
}

pub use handler::OffScreenRender;

mod handler {
    use super::{Pixmap, Surface};
    use cef::*;
    use std::sync::Arc;

    wrap_render_handler! {
        pub struct OffScreenRender {
            surface: Arc<Surface>,
        }

        impl RenderHandler {
            fn view_rect(&self, _browser: Option<&mut Browser>, rect: Option<&mut Rect>) {
                if let Some(rect) = rect {
                    let (w, h) = self.surface.state().size;
                    *rect = Rect { x: 0, y: 0, width: w.max(1), height: h.max(1) };
                }
            }

            fn screen_info(&self, _browser: Option<&mut Browser>, screen_info: Option<&mut ScreenInfo>) -> ::std::os::raw::c_int {
                let Some(info) = screen_info else { return 0 };
                let s = self.surface.state();
                info.device_scale_factor = if s.scale > 0. { s.scale } else { 1. };
                info.depth = 24;
                info.depth_per_component = 8;
                info.rect = Rect { x: 0, y: 0, width: s.size.0.max(1), height: s.size.1.max(1) };
                info.available_rect = info.rect.clone();
                1
            }

            fn on_popup_show(&self, _browser: Option<&mut Browser>, show: ::std::os::raw::c_int) {
                if show == 0 {
                    self.surface.state().popup = None;
                    self.surface.painted();
                }
            }

            fn on_popup_size(&self, _browser: Option<&mut Browser>, rect: Option<&Rect>) {
                if let Some(rect) = rect {
                    self.surface.state().popup = Some((rect.clone(), None));
                }
            }

            fn on_paint(
                &self,
                _browser: Option<&mut Browser>,
                type_: PaintElementType,
                _dirty_rects: Option<&[Rect]>,
                buffer: *const u8,
                width: ::std::os::raw::c_int,
                height: ::std::os::raw::c_int,
            ) {
                if buffer.is_null() || width <= 0 || height <= 0 {
                    return;
                }
                let (w, h) = (width as usize, height as usize);
                // SAFETY: CEF hands a BGRA buffer of width × height pixels,
                // valid for this call.
                let data = unsafe { std::slice::from_raw_parts(buffer, w * h * 4) }.to_vec();
                let pixmap = Pixmap { data, w, h };
                {
                    let mut s = self.surface.state();
                    if type_ == PaintElementType::POPUP {
                        match &mut s.popup {
                            Some((_, p)) => *p = Some(pixmap),
                            None => return,
                        }
                    } else {
                        s.view = Some(pixmap);
                    }
                }
                self.surface.painted();
            }
        }
    }
}

// Chromium's event flags (cef_event_flags_t).
const SHIFT: u32 = 1 << 1;
const CONTROL: u32 = 1 << 2;
const ALT: u32 = 1 << 3;
const LEFT_BUTTON: u32 = 1 << 4;
const MIDDLE_BUTTON: u32 = 1 << 5;
const RIGHT_BUTTON: u32 = 1 << 6;
const COMMAND: u32 = 1 << 7;

fn flags(m: &Modifiers) -> u32 {
    let mut f = 0;
    if m.shift {
        f |= SHIFT;
    }
    if m.control {
        f |= CONTROL;
    }
    if m.alt {
        f |= ALT;
    }
    if m.platform {
        f |= COMMAND;
    }
    f
}

fn button(b: MouseButton) -> Option<(cef::MouseButtonType, u32)> {
    match b {
        MouseButton::Left => Some((cef::MouseButtonType::LEFT, LEFT_BUTTON)),
        MouseButton::Middle => Some((cef::MouseButtonType::MIDDLE, MIDDLE_BUTTON)),
        MouseButton::Right => Some((cef::MouseButtonType::RIGHT, RIGHT_BUTTON)),
        MouseButton::Navigate(_) => None,
    }
}

/// The Windows virtual-key code Chromium wants for a GPUI key name.
pub fn key_code(key: &str) -> i32 {
    let mut chars = key.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        let c = c.to_ascii_uppercase();
        if c.is_ascii_alphanumeric() {
            return c as i32;
        }
        return match c {
            ' ' => 0x20,
            ';' => 0xBA,
            '=' => 0xBB,
            ',' => 0xBC,
            '-' => 0xBD,
            '.' => 0xBE,
            '/' => 0xBF,
            '`' => 0xC0,
            '[' => 0xDB,
            '\\' => 0xDC,
            ']' => 0xDD,
            '\'' => 0xDE,
            _ => 0,
        };
    }
    if let Some(n) = key.strip_prefix('f').and_then(|n| n.parse::<i32>().ok())
        && (1..=24).contains(&n)
    {
        return 0x6F + n;
    }
    match key {
        "backspace" => 0x08,
        "tab" => 0x09,
        "enter" => 0x0D,
        "shift" => 0x10,
        "control" => 0x11,
        "alt" => 0x12,
        "escape" => 0x1B,
        "space" => 0x20,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "insert" => 0x2D,
        "delete" => 0x2E,
        "platform" => 0x5B,
        _ => 0,
    }
}

/// macOS: the key's virtual key code (`kVK_*`, US layout) and the
/// character AppKit gives with it for keys that type none. Chromium on macOS
/// knows a key by these (it builds an NSEvent from them), not by the Windows
/// code; elsewhere it reads the Windows code and these stay 0.
#[cfg(target_os = "macos")]
fn mac_key(key: &str) -> (i32, u16) {
    const KEYS: &[(&str, i32)] = &[
        ("a", 0), ("s", 1), ("d", 2), ("f", 3), ("h", 4), ("g", 5), ("z", 6), ("x", 7), ("c", 8), ("v", 9),
        ("b", 11), ("q", 12), ("w", 13), ("e", 14), ("r", 15), ("y", 16), ("t", 17), ("1", 18), ("2", 19),
        ("3", 20), ("4", 21), ("6", 22), ("5", 23), ("=", 24), ("9", 25), ("7", 26), ("-", 27), ("8", 28),
        ("0", 29), ("]", 30), ("o", 31), ("u", 32), ("[", 33), ("i", 34), ("p", 35), ("enter", 36), ("l", 37),
        ("j", 38), ("'", 39), ("k", 40), (";", 41), ("\\", 42), (",", 43), ("/", 44), ("n", 45), ("m", 46),
        (".", 47), ("tab", 48), ("space", 49), (" ", 49), ("`", 50), ("backspace", 51), ("escape", 53),
        ("f1", 122), ("f2", 120), ("f3", 99), ("f4", 118), ("f5", 96), ("f6", 97), ("f7", 98), ("f8", 100),
        ("f9", 101), ("f10", 109), ("f11", 103), ("f12", 111), ("home", 115), ("pageup", 116), ("delete", 117),
        ("end", 119), ("pagedown", 121), ("left", 123), ("right", 124), ("down", 125), ("up", 126),
    ];
    let code = KEYS.iter().find(|(k, _)| k.eq_ignore_ascii_case(key)).map_or(0, |&(_, c)| c);
    let ch = match key {
        "backspace" => 0x7F,
        "enter" => 0x0D,
        "tab" => 0x09,
        "escape" => 0x1B,
        "up" => 0xF700,
        "down" => 0xF701,
        "left" => 0xF702,
        "right" => 0xF703,
        "delete" => 0xF728,
        "home" => 0xF729,
        "end" => 0xF72B,
        "pageup" => 0xF72C,
        "pagedown" => 0xF72D,
        _ => 0,
    };
    (code, ch)
}

#[cfg(not(target_os = "macos"))]
fn mac_key(_key: &str) -> (i32, u16) {
    (0, 0)
}

/// An off-screen page's side in the app: where it is drawn and what it
/// last drew, and the pointer and focus it has.
pub struct OffScreen {
    pub surface: Arc<Surface>,
    image: RefCell<Option<Arc<RenderImage>>>,
    focus: RefCell<Option<FocusHandle>>,
    hitbox: RefCell<Option<Hitbox>>,
    bounds: Cell<Option<Bounds<Pixels>>>,
    /// Pointer buttons held down in the page (Chromium's flags).
    buttons: Rc<Cell<u32>>,
    /// The pointer is over the page.
    inside: Rc<Cell<bool>>,
    composing: Rc<Cell<bool>>,
}

impl OffScreen {
    pub fn new() -> Self {
        Self {
            surface: Arc::default(),
            image: RefCell::default(),
            focus: RefCell::default(),
            hitbox: RefCell::default(),
            bounds: Cell::default(),
            buttons: Rc::default(),
            inside: Rc::default(),
            composing: Rc::default(),
        }
    }

    /// Takes keys once clicked ([`super::webview::WebPane::register`]).
    pub fn set_focus_handle(&self, focus: FocusHandle) {
        *self.focus.borrow_mut() = Some(focus);
    }

    /// Laid out at `area` (prepaint): the page takes that size, the area
    /// takes the pointer and, when clicked, the keys.
    pub fn place(&self, browser: &cef::Browser, area: Bounds<Pixels>, window: &mut Window, cx: &App) {
        use cef::{ImplBrowser, ImplBrowserHost};
        let size = (f32::from(area.size.width).round() as i32, f32::from(area.size.height).round() as i32);
        let scale = window.scale_factor();
        let (resized, rescaled) = {
            let mut s = self.surface.state();
            s.window = Some(window.window_handle());
            let resized = s.size != size;
            let rescaled = s.scale != scale;
            s.size = size;
            s.scale = scale;
            (resized, rescaled)
        };
        if let Some(host) = browser.host() {
            if rescaled {
                host.notify_screen_info_changed();
            }
            if resized || rescaled {
                host.was_resized();
            }
        }
        self.bounds.set(Some(area));
        if let Some(focus) = &*self.focus.borrow() {
            window.set_focus_handle(focus, cx);
        }
        *self.hitbox.borrow_mut() = Some(window.insert_hitbox(area, HitboxBehavior::Normal));
    }

    /// Draw the page and take its input (paint, after [`place`](Self::place)).
    pub fn paint(&self, browser: &cef::Browser, window: &mut Window, cx: &mut App) {
        let Some(bounds) = self.bounds.get() else { return };
        let (fresh, cursor) = {
            let mut s = self.surface.state();
            let fresh = std::mem::take(&mut s.fresh).then(|| compose(&s)).flatten();
            (fresh, s.cursor)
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
        window.set_cursor_style(cursor.unwrap_or(CursorStyle::Arrow), &hitbox);
        self.listen(browser, bounds, &hitbox, window);
        if let Some(focus) = self.focus.borrow().clone() {
            self.keys(browser, &focus, window);
            window.handle_input(&focus, Typing { browser: browser.clone(), composing: self.composing.clone(), bounds }, cx);
        }
    }

    fn listen(&self, browser: &cef::Browser, bounds: Bounds<Pixels>, hitbox: &Hitbox, window: &mut Window) {
        let event = move |at: Point<Pixels>, mods: &Modifiers, buttons: u32| cef::MouseEvent {
            x: f32::from(at.x - bounds.origin.x).floor() as i32,
            y: f32::from(at.y - bounds.origin.y).floor() as i32,
            modifiers: flags(mods) | buttons,
        };
        let host = |b: &cef::Browser| {
            use cef::ImplBrowser;
            b.host()
        };
        {
            let (b, hitbox, buttons, inside) = (browser.clone(), hitbox.clone(), self.buttons.clone(), self.inside.clone());
            window.on_mouse_event(move |ev: &MouseMoveEvent, phase, window, _| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                use cef::ImplBrowserHost;
                let over = hitbox.is_hovered(window);
                let Some(h) = host(&b) else { return };
                if over || buttons.get() != 0 {
                    inside.set(true);
                    h.send_mouse_move_event(Some(&event(ev.position, &ev.modifiers, buttons.get())), 0);
                } else if inside.replace(false) {
                    h.send_mouse_move_event(Some(&event(ev.position, &ev.modifiers, 0)), 1);
                }
            });
        }
        {
            let (b, hitbox, buttons) = (browser.clone(), hitbox.clone(), self.buttons.clone());
            let focus = self.focus.borrow().clone();
            window.on_mouse_event(move |ev: &MouseDownEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble || !hitbox.is_hovered(window) {
                    return;
                }
                let Some((kind, flag)) = button(ev.button) else { return };
                use cef::ImplBrowserHost;
                let Some(h) = host(&b) else { return };
                if let Some(f) = &focus {
                    window.focus(f, cx);
                }
                h.set_focus(1);
                buttons.set(buttons.get() | flag);
                h.send_mouse_click_event(Some(&event(ev.position, &ev.modifiers, buttons.get())), kind, 0, ev.click_count.clamp(1, 3) as i32);
                cx.stop_propagation();
            });
        }
        {
            let (b, buttons) = (browser.clone(), self.buttons.clone());
            window.on_mouse_event(move |ev: &MouseUpEvent, phase, _, _| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                let Some((kind, flag)) = button(ev.button) else { return };
                if buttons.get() & flag == 0 {
                    return;
                }
                buttons.set(buttons.get() & !flag);
                use cef::ImplBrowserHost;
                if let Some(h) = host(&b) {
                    h.send_mouse_click_event(Some(&event(ev.position, &ev.modifiers, buttons.get())), kind, 1, ev.click_count.clamp(1, 3) as i32);
                }
            });
        }
        {
            let (b, hitbox) = (browser.clone(), hitbox.clone());
            window.on_mouse_event(move |ev: &ScrollEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble || !hitbox.should_handle_scroll(window) {
                    return;
                }
                // Pixels as the platform gives them; a wheel's line is 40.
                let (dx, dy) = match ev.delta {
                    ScrollDelta::Pixels(p) => (f32::from(p.x), f32::from(p.y)),
                    ScrollDelta::Lines(l) => (l.x * 40., l.y * 40.),
                };
                use cef::ImplBrowserHost;
                if let Some(h) = host(&b) {
                    h.send_mouse_wheel_event(Some(&event(ev.position, &ev.modifiers, 0)), dx.round() as i32, dy.round() as i32);
                }
                cx.stop_propagation();
            });
        }
    }

    fn keys(&self, browser: &cef::Browser, focus: &FocusHandle, window: &mut Window) {
        let key = |b: &cef::Browser, kind: cef::KeyEventType, k: &Keystroke| {
            use cef::{ImplBrowser, ImplBrowserHost};
            let (native, special) = mac_key(&k.key);
            let ch = k.key_char.as_deref().and_then(|s| s.encode_utf16().next()).unwrap_or(special);
            let event = cef::KeyEvent {
                type_: kind,
                modifiers: flags(&k.modifiers),
                windows_key_code: key_code(&k.key),
                native_key_code: native,
                character: ch,
                unmodified_character: ch,
                ..Default::default()
            };
            if let Some(h) = b.host() {
                h.send_key_event(Some(&event));
            }
        };
        {
            let (b, focus) = (browser.clone(), focus.clone());
            window.on_key_event(move |ev: &KeyDownEvent, phase, window, _| {
                if phase != DispatchPhase::Bubble || !focus.is_focused(window) {
                    return;
                }
                key(&b, cef::KeyEventType::RAWKEYDOWN, &ev.keystroke);
                // Enter types a character too (forms submit on it); other
                // text comes through the input handler (`Typing`).
                if ev.keystroke.key == "enter" {
                    let mut enter = ev.keystroke.clone();
                    enter.key_char = Some("\r".into());
                    key(&b, cef::KeyEventType::CHAR, &enter);
                }
            });
        }
        {
            let (b, focus) = (browser.clone(), focus.clone());
            window.on_key_event(move |ev: &KeyUpEvent, phase, window, _| {
                if phase == DispatchPhase::Bubble && focus.is_focused(window) {
                    key(&b, cef::KeyEventType::KEYUP, &ev.keystroke);
                }
            });
        }
    }

    /// The page went off screen: no button is held in it any more.
    pub fn reset(&self) {
        self.buttons.set(0);
        self.inside.set(false);
    }
}

/// The page and an open `<select>` list over it, as one image.
fn compose(s: &State) -> Option<Arc<RenderImage>> {
    let view = s.view.as_ref()?;
    let mut data = view.data.clone();
    if let Some((at, Some(p))) = &s.popup {
        let scale = if s.scale > 0. { s.scale } else { 1. };
        let (x0, y0) = ((at.x as f32 * scale).round() as isize, (at.y as f32 * scale).round() as isize);
        for row in 0..p.h {
            let y = y0 + row as isize;
            if y < 0 || y as usize >= view.h {
                continue;
            }
            for col in 0..p.w {
                let x = x0 + col as isize;
                if x < 0 || x as usize >= view.w {
                    continue;
                }
                let (from, to) = ((row * p.w + col) * 4, (y as usize * view.w + x as usize) * 4);
                data[to..to + 4].copy_from_slice(&p.data[from..from + 4]);
            }
        }
    }
    // GPUI keeps images as BGRA, the order Chromium paints in.
    let buffer = image::RgbaImage::from_raw(view.w as u32, view.h as u32, data)?;
    Some(Arc::new(RenderImage::new(vec![image::Frame::new(buffer)])))
}

/// Text typed into the page (and an input method's composition), through
/// GPUI's input handling.
struct Typing {
    browser: cef::Browser,
    composing: Rc<Cell<bool>>,
    bounds: Bounds<Pixels>,
}

impl Typing {
    fn host(&self) -> Option<cef::BrowserHost> {
        use cef::ImplBrowser;
        self.browser.host()
    }
}

impl InputHandler for Typing {
    fn selected_text_range(&mut self, _ignore_disabled_input: bool, _window: &mut Window, _cx: &mut App) -> Option<UTF16Selection> {
        Some(UTF16Selection { range: 0..0, reversed: false })
    }

    fn marked_text_range(&mut self, _window: &mut Window, _cx: &mut App) -> Option<std::ops::Range<usize>> {
        None
    }

    fn text_for_range(&mut self, _range: std::ops::Range<usize>, _adjusted: &mut Option<std::ops::Range<usize>>, _window: &mut Window, _cx: &mut App) -> Option<String> {
        None
    }

    fn replace_text_in_range(&mut self, _range: Option<std::ops::Range<usize>>, text: &str, _window: &mut Window, _cx: &mut App) {
        use cef::ImplBrowserHost;
        let Some(h) = self.host() else { return };
        if self.composing.replace(false) {
            h.ime_commit_text(Some(&cef::CefString::from(text)), None, 0);
            return;
        }
        for unit in text.encode_utf16() {
            let event = cef::KeyEvent {
                type_: cef::KeyEventType::CHAR,
                windows_key_code: i32::from(unit),
                character: unit,
                unmodified_character: unit,
                ..Default::default()
            };
            h.send_key_event(Some(&event));
        }
    }

    fn replace_and_mark_text_in_range(&mut self, _range: Option<std::ops::Range<usize>>, text: &str, selected: Option<std::ops::Range<usize>>, _window: &mut Window, _cx: &mut App) {
        use cef::ImplBrowserHost;
        let Some(h) = self.host() else { return };
        self.composing.set(true);
        let end = text.encode_utf16().count() as u32;
        let sel = selected.map_or(cef::Range { from: end, to: end }, |r| cef::Range { from: r.start as u32, to: r.end as u32 });
        h.ime_set_composition(Some(&cef::CefString::from(text)), None, None, Some(&sel));
    }

    fn unmark_text(&mut self, _window: &mut Window, _cx: &mut App) {
        use cef::ImplBrowserHost;
        if self.composing.replace(false)
            && let Some(h) = self.host()
        {
            h.ime_finish_composing_text(0);
        }
    }

    fn bounds_for_range(&mut self, _range: std::ops::Range<usize>, _window: &mut Window, _cx: &mut App) -> Option<Bounds<Pixels>> {
        // Where the text is, the page does not say: the input method's
        // window goes below the page's top left.
        Some(Bounds::new(self.bounds.origin, size(px(1.), px(20.))))
    }

    fn character_index_for_point(&mut self, _point: Point<Pixels>, _window: &mut Window, _cx: &mut App) -> Option<usize> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::key_code;

    #[test]
    fn keys_get_windows_codes() {
        assert_eq!(key_code("a"), 0x41);
        assert_eq!(key_code("Z"), 0x5A);
        assert_eq!(key_code("7"), 0x37);
        assert_eq!(key_code("enter"), 0x0D);
        assert_eq!(key_code("f5"), 0x74);
        assert_eq!(key_code("f24"), 0x87);
        assert_eq!(key_code("/"), 0xBF);
        assert_eq!(key_code("left"), 0x25);
        assert_eq!(key_code("nonsense"), 0);
    }
}
