//! Motion: short, ease-out transitions (120–200 ms) for things that appear
//! (a page, a tab's content, a menu, a dialog, a new chat message). Each one
//! runs once per element id: give it an id that changes when the content
//! does (the page, the tab), and it plays on that change only, never on an
//! ordinary re-render. Nothing waits for an animation: clicks and keys go
//! through at once. The terminal grid is never animated.
//!
//! GPUI draws every animation in its end state when [`App::reduce_motion`] is
//! set; [`apply_reduce_motion`] sets it from Settings › Appearance › Reduce
//! motion or the system's "animation effects" switch (Windows).

use gpui_kit::*;
use std::time::Duration;

/// Hover-sized changes: menus, popovers.
pub const QUICK: u64 = 120;
/// Content changes: a page, a tab, a message.
pub const BASE: u64 = 160;
/// Larger surfaces: dialogs, the sidebar, the Inbox drawer.
pub const SLOW: u64 = 200;

/// Cubic ease-out: fast start, soft landing.
pub fn ease_out(t: f32) -> f32 {
    let u = 1.0 - t.clamp(0.0, 1.0);
    1.0 - u * u * u
}

pub fn animation(ms: u64) -> Animation {
    Animation::new(Duration::from_millis(ms)).with_easing(ease_out)
}

/// Fade in while sliding `(dx, dy)` px back into place, once per `id`.
/// The element becomes `relative` (only an offset; the layout does not move);
/// do not use it on an absolutely placed element: wrap that one's content.
pub fn enter<E: Styled + IntoElement + 'static>(el: E, id: impl Into<ElementId>, dx: f32, dy: f32, ms: u64) -> AnimationElement<E> {
    el.with_animation(id, animation(ms), move |el, v| {
        let k = 1.0 - v;
        el.opacity(v.clamp(0.0, 1.0)).relative().left(px(dx * k)).top(px(dy * k))
    })
}

/// Fade in only (no offset), once per `id`.
pub fn fade_in<E: Styled + IntoElement + 'static>(el: E, id: impl Into<ElementId>, ms: u64) -> AnimationElement<E> {
    el.with_animation(id, animation(ms), |el, v| el.opacity(v.clamp(0.0, 1.0)))
}

/// A selected row's raised background and edge fade in once, when it becomes
/// selected (wrap only the selected row; its id may be the row's own).
pub fn select_in<E: Styled + IntoElement + 'static>(el: E, id: impl Into<ElementId>, bg: Hsla, shadow: Vec<BoxShadow>) -> AnimationElement<E> {
    el.with_animation(id, animation(QUICK), move |el, v| {
        let v = v.clamp(0.0, 1.0);
        let shadow = shadow.iter().map(|s| BoxShadow { color: Hsla { a: s.color.a * v, ..s.color }, ..s.clone() }).collect();
        el.bg(Hsla { a: bg.a * v, ..bg }).shadow(shadow)
    })
}

/// Turn animations off when the user asked for less motion, here or in the system.
pub fn apply_reduce_motion(pref: bool, cx: &mut App) {
    cx.set_reduce_motion(pref || system_reduces_motion());
}

/// Windows: Settings › Accessibility › Visual effects › Animation effects off.
#[cfg(windows)]
fn system_reduces_motion() -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn SystemParametersInfoW(action: u32, param: u32, out: *mut core::ffi::c_void, win_ini: u32) -> i32;
    }
    const SPI_GETCLIENTAREAANIMATION: u32 = 0x1042;
    let mut on: i32 = 1;
    // SAFETY: the action writes one BOOL into `on`, which outlives the call.
    let ok = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&mut on as *mut i32).cast(), 0) };
    ok != 0 && on == 0
}

#[cfg(not(windows))]
fn system_reduces_motion() -> bool {
    false
}

