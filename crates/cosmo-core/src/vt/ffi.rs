//! Small helpers for calling libghostty-vt: out parameters, sized structs,
//! borrowed strings and allocated results.

use ghostty_sys::*;
use std::ffi::c_void;

/// A value of a libghostty-vt "sized struct" (its first field is its own
/// size, which the library checks), everything else defaulted.
macro_rules! sized {
    ($ty:ident) => {
        $ty { size: std::mem::size_of::<$ty>(), ..Default::default() }
    };
    ($ty:ident { $($field:ident : $value:expr),* $(,)? }) => {{
        // Some callers name every field; the update is then a no-op.
        #[allow(clippy::needless_update)]
        let value = $ty { size: std::mem::size_of::<$ty>(), $($field: $value,)* ..Default::default() };
        value
    }};
}
pub(super) use sized;

/// `v` as the untyped pointer the getters and setters take.
pub(super) fn ptr<T>(v: &T) -> *const c_void {
    v as *const T as *const c_void
}

pub(super) fn ptr_mut<T>(v: &mut T) -> *mut c_void {
    v as *mut T as *mut c_void
}

/// Run a getter that writes through `out`; `Some(out)` when it succeeded.
pub(super) fn fetch<T>(mut out: T, getter: impl FnOnce(*mut c_void) -> GhosttyResult) -> Option<T> {
    (getter(ptr_mut(&mut out)) == GHOSTTY_SUCCESS).then_some(out)
}

/// Panic with a readable message when creating a handle failed (only out
/// of memory does).
pub(super) fn expect_ok(result: GhosttyResult, what: &str) {
    assert!(result == GHOSTTY_SUCCESS, "libghostty-vt: {what} failed ({result})");
}

/// A borrowed `GhosttyString` as owned text (lossy UTF-8); `None` when empty.
///
/// # Safety
/// `s` must point at `len` readable bytes (or be null/empty).
pub(super) unsafe fn text_of(s: GhosttyString) -> Option<String> {
    if s.ptr.is_null() || s.len == 0 {
        return None;
    }
    Some(String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(s.ptr, s.len) }).into_owned())
}

/// The bytes a `GhosttyString` borrows: empty for a zero length, `None`
/// for a null pointer with a length.
///
/// # Safety
/// As [`text_of`].
pub(super) unsafe fn bytes_of<'a>(s: GhosttyString) -> Option<&'a [u8]> {
    match (s.len, s.ptr.is_null()) {
        (0, _) => Some(&[]),
        (_, true) => None,
        (len, false) => Some(unsafe { std::slice::from_raw_parts(s.ptr, len) }),
    }
}

/// Text a libghostty-vt `*_alloc` call returned (freed here); `None` when
/// the call failed.
pub(super) fn take_alloc(call: impl FnOnce(*mut *mut u8, *mut usize) -> GhosttyResult) -> Option<String> {
    let (mut data, mut len) = (std::ptr::null_mut::<u8>(), 0usize);
    if call(&mut data, &mut len) != GHOSTTY_SUCCESS || data.is_null() {
        return None;
    }
    // SAFETY: the library handed over `len` bytes at `data`, freed right after.
    let text = String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(data, len) }).into_owned();
    unsafe { ghostty_free(std::ptr::null(), data, len) };
    Some(text)
}
