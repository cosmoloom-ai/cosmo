//! What libghostty-vt calls back into while it parses program output: the
//! answers it writes to the program, title and status changes, and the
//! questions it asks the embedder (size, device attributes, colour scheme,
//! clipboard writes). Everything lands in an [`Inbox`] the `Vt` owns and
//! reads after each write.

use super::ProgramState;
use super::ffi::{bytes_of, ptr};
use ghostty_sys::*;
use std::ffi::c_void;
use std::time::Instant;

/// State the callbacks write and the `Vt` reads. Boxed by the `Vt`, so its
/// address (the terminal's userdata) never moves.
#[derive(Default)]
pub(super) struct Inbox {
    /// Bytes the terminal answers the program with (cursor reports, device
    /// attributes, colour replies…), drained by `take_replies`.
    pub replies: Vec<u8>,
    pub title_changed: bool,
    /// The program's own status (OSC 7501 root record).
    pub status: Option<ProgramState>,
    /// Columns and rows, and a cell's size in pixels (0 until known), for
    /// size reports.
    pub grid: (u16, u16),
    pub cell_px: (u32, u32),
    /// Answer colour-scheme queries with "dark".
    pub dark: bool,
    /// Programs may set the clipboard.
    pub clipboard_allowed: bool,
    /// Clipboard writes not yet taken: the clipboard, the primary selection.
    pub clipboard: [Option<String>; 2],
    /// Inline images are on: DA1 advertises Sixel.
    pub sixel: bool,
    /// The render state frames are read from, once the terminal has been
    /// drawn (a terminal nobody draws, the background core's, captures
    /// nothing). Owned by the `Vt`'s renderer, freed only after the last write.
    pub capture: Option<GhosttyRenderState>,
    /// When the program began holding the screen (synchronized output,
    /// mode 2026), while it does.
    pub hold: Option<Instant>,
}

/// The largest clipboard text a program may set (OSC 52 and friends).
const CLIPBOARD_LIMIT: usize = 1 << 20;

/// # Safety
/// `userdata` is the `Inbox` registered in [`attach`], alive and not
/// otherwise borrowed while the terminal runs a callback.
unsafe fn inbox<'a>(userdata: *mut c_void) -> &'a mut Inbox {
    unsafe { &mut *(userdata as *mut Inbox) }
}

unsafe extern "C" fn pty_write(_: GhosttyTerminal, userdata: *mut c_void, data: *const u8, len: usize) {
    if data.is_null() || len == 0 {
        return;
    }
    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
    unsafe { inbox(userdata) }.replies.extend_from_slice(bytes);
}

unsafe extern "C" fn title_changed(_: GhosttyTerminal, userdata: *mut c_void) {
    unsafe { inbox(userdata) }.title_changed = true;
}

/// The program began or ended holding the screen (synchronized output).
/// At the start the terminal holds exactly the frame the program wants
/// left on screen (nothing after the start has been parsed yet): it is
/// captured into the render state now, and frames show it until the hold
/// ends ([`super::Vt::frame`]). Runs on the writing thread, under the
/// session's lock, like any other access to the render state.
unsafe extern "C" fn render_hold(term: GhosttyTerminal, userdata: *mut c_void, held: bool) {
    let inbox = unsafe { inbox(userdata) };
    match (held, inbox.capture) {
        (true, Some(state)) => {
            unsafe { ghostty_render_state_update(state, term) };
            inbox.hold = Some(Instant::now());
        }
        _ => inbox.hold = None,
    }
}

/// OSC 7501 states as libghostty-vt names them.
const PROGRAM_STATES: [(GhosttyProgramStatusState, ProgramState); 5] = [
    (GHOSTTY_PROGRAM_STATUS_STATE_IDLE, ProgramState::Idle),
    (GHOSTTY_PROGRAM_STATUS_STATE_WORKING, ProgramState::Working),
    (GHOSTTY_PROGRAM_STATUS_STATE_DONE, ProgramState::Done),
    (GHOSTTY_PROGRAM_STATUS_STATE_BLOCKED, ProgramState::Blocked),
    (GHOSTTY_PROGRAM_STATUS_STATE_ERROR, ProgramState::Error),
];

unsafe extern "C" fn program_status(_: GhosttyTerminal, userdata: *mut c_void, report: *const GhosttyTerminalProgramStatus) {
    let Some(report) = (unsafe { report.as_ref() }) else { return };
    // Records with an id describe something the program runs (a sub-task);
    // only the root record speaks for the program, and clearing the root
    // clears it all.
    if report.id.len > 0 {
        return;
    }
    let state = PROGRAM_STATES.iter().find(|(raw, _)| *raw == report.state).map(|(_, s)| *s);
    unsafe { inbox(userdata) }.status = state;
}

unsafe extern "C" fn size_report(_: GhosttyTerminal, userdata: *mut c_void, out: *mut GhosttySizeReportSize) -> bool {
    let inbox = unsafe { inbox(userdata) };
    let ((columns, rows), (cell_width, cell_height)) = (inbox.grid, inbox.cell_px);
    if cell_width == 0 || cell_height == 0 || out.is_null() {
        // No pixel size yet: the query goes unanswered.
        return false;
    }
    unsafe { *out = GhosttySizeReportSize { rows, columns, cell_width, cell_height } };
    true
}

/// DA1 says VT220 with ANSI colour (`CSI ? 62 ; 22 c`), plus Sixel (`; 4`)
/// while inline images are on; DA2 a VT220, firmware 10.
unsafe extern "C" fn device_attributes(_: GhosttyTerminal, userdata: *mut c_void, out: *mut GhosttyDeviceAttributes) -> bool {
    let sixel = unsafe { inbox(userdata) }.sixel;
    let Some(out) = (unsafe { out.as_mut() }) else { return false };
    let features: &[u32] = if sixel { &[GHOSTTY_DA_FEATURE_ANSI_COLOR, GHOSTTY_DA_FEATURE_SIXEL] } else { &[GHOSTTY_DA_FEATURE_ANSI_COLOR] };
    out.primary.conformance_level = GHOSTTY_DA_CONFORMANCE_VT220 as u16;
    for (slot, feature) in out.primary.features.iter_mut().zip(features) {
        *slot = *feature as u16;
    }
    out.primary.num_features = features.len();
    out.secondary.device_type = GHOSTTY_DA_DEVICE_TYPE_VT220 as u16;
    out.secondary.firmware_version = 10;
    true
}

unsafe extern "C" fn color_scheme(_: GhosttyTerminal, userdata: *mut c_void, out: *mut GhosttyColorScheme) -> bool {
    let dark = unsafe { inbox(userdata) }.dark;
    if out.is_null() {
        return false;
    }
    unsafe { *out = if dark { GHOSTTY_COLOR_SCHEME_DARK } else { GHOSTTY_COLOR_SCHEME_LIGHT } };
    true
}

/// Which `Inbox::clipboard` slot a destination writes; the primary
/// selection exists on Linux only, other destinations are ignored.
fn clipboard_slot(location: GhosttyClipboardLocation) -> Option<usize> {
    match location {
        GHOSTTY_CLIPBOARD_LOCATION_STANDARD => Some(0),
        GHOSTTY_CLIPBOARD_LOCATION_PRIMARY if cfg!(target_os = "linux") => Some(1),
        _ => None,
    }
}

/// The text a write sets: its `text/plain` representation as UTF-8 within
/// the limit, or "" for a clear (no representations at all).
///
/// # Safety
/// `write`'s arrays and strings are valid for the callback's duration.
unsafe fn written_text(write: &GhosttyClipboardWrite) -> Option<String> {
    if write.contents_len == 0 {
        return Some(String::new());
    }
    if write.contents.is_null() {
        return None;
    }
    let contents = unsafe { std::slice::from_raw_parts(write.contents, write.contents_len) };
    let plain = contents.iter().find(|c| unsafe { bytes_of(c.mime) }.is_some_and(|m| m.starts_with(b"text/plain")))?;
    let data = unsafe { bytes_of(plain.data) }?;
    if data.len() > CLIPBOARD_LIMIT {
        return None;
    }
    std::str::from_utf8(data).ok().map(str::to_owned)
}

unsafe extern "C" fn clipboard_write(_: GhosttyTerminal, userdata: *mut c_void, write: *const GhosttyClipboardWrite) {
    let inbox = unsafe { inbox(userdata) };
    let Some(request) = (unsafe { write.as_ref() }) else { return };
    // An older, shorter struct lacks fields read below. Not replying denies.
    if !inbox.clipboard_allowed || request.size < std::mem::size_of::<GhosttyClipboardWrite>() {
        return;
    }
    let Some(slot) = clipboard_slot(request.location) else { return };
    let Some(text) = (unsafe { written_text(request) }) else { return };
    inbox.clipboard[slot] = Some(text);
    if let Some(reply) = request.reply {
        let done = GhosttyClipboardWriteReply { size: std::mem::size_of::<GhosttyClipboardWriteReply>(), result: GHOSTTY_CLIPBOARD_WRITE_RESULT_SUCCESS, remember: false };
        unsafe { reply(write, &done) };
    }
}

/// Register `inbox` and the callbacks with `term`. There is no clipboard
/// read callback: programs never read the user's clipboard.
///
/// # Safety
/// `inbox` must outlive `term` (or the callbacks must be unregistered).
pub(super) unsafe fn attach(term: GhosttyTerminal, inbox: &mut Inbox) {
    type PtyWrite = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, *const u8, usize);
    type Notify = unsafe extern "C" fn(GhosttyTerminal, *mut c_void);
    type Status = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, *const GhosttyTerminalProgramStatus);
    type Size = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, *mut GhosttySizeReportSize) -> bool;
    type Attributes = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, *mut GhosttyDeviceAttributes) -> bool;
    type Scheme = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, *mut GhosttyColorScheme) -> bool;
    type Clipboard = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, *const GhosttyClipboardWrite);
    type Hold = unsafe extern "C" fn(GhosttyTerminal, *mut c_void, bool);
    // The setters take the function pointer itself as the option's value.
    let handlers: [(GhosttyTerminalOption, *const c_void); 8] = [
        (GHOSTTY_TERMINAL_OPT_WRITE_PTY, pty_write as PtyWrite as *const c_void),
        (GHOSTTY_TERMINAL_OPT_TITLE_CHANGED, title_changed as Notify as *const c_void),
        (GHOSTTY_TERMINAL_OPT_PROGRAM_STATUS, program_status as Status as *const c_void),
        (GHOSTTY_TERMINAL_OPT_SIZE, size_report as Size as *const c_void),
        (GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES, device_attributes as Attributes as *const c_void),
        (GHOSTTY_TERMINAL_OPT_COLOR_SCHEME, color_scheme as Scheme as *const c_void),
        (GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE, clipboard_write as Clipboard as *const c_void),
        (GHOSTTY_TERMINAL_OPT_RENDER_HOLD, render_hold as Hold as *const c_void),
    ];
    unsafe {
        ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_USERDATA, inbox as *mut Inbox as *const c_void);
        for (option, handler) in handlers {
            ghostty_terminal_set(term, option, handler);
        }
    }
}

/// libghostty-vt leaves PNG decoding (Kitty graphics `f=100`) to the
/// embedder: decoded with `inline_images` into memory from the library's
/// allocator.
unsafe extern "C" fn decode_png(_: *mut c_void, alloc: *const GhosttyAllocator, data: *const u8, len: usize, out: *mut GhosttySysImage) -> bool {
    if data.is_null() || out.is_null() {
        return false;
    }
    let png = unsafe { std::slice::from_raw_parts(data, len) };
    let Ok(Some(image)) = std::panic::catch_unwind(|| crate::inline_images::decode_png(png)) else { return false };
    let pixels = unsafe { ghostty_alloc(alloc, image.data.len()) };
    if pixels.is_null() {
        return false;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(image.data.as_ptr(), pixels, image.data.len());
        *out = GhosttySysImage { width: image.width, height: image.height, data: pixels, data_len: image.data.len() };
    }
    true
}

/// Install the PNG decoder (process-wide, once).
pub(super) fn install_png_decoder() {
    type Decode = unsafe extern "C" fn(*mut c_void, *const GhosttyAllocator, *const u8, usize, *mut GhosttySysImage) -> bool;
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        ghostty_sys_set(GHOSTTY_SYS_OPT_DECODE_PNG, decode_png as Decode as *const c_void);
    });
}

/// The terminal's Kitty graphics configuration: with images on, 64 MiB of
/// storage, images from files, from temporary files in the system's temp
/// folder (deleted once read, as the protocol asks) and from shared memory,
/// and the escape-sequence size limits; off, no storage at all, so image
/// queries stay unanswered and programs see no support.
///
/// # Safety
/// `term` is a live terminal.
pub(super) unsafe fn configure_images(term: GhosttyTerminal, on: bool) {
    use crate::inline_images::{APC_MAX_BYTES, STORAGE_LIMIT_BYTES};
    let limit: u64 = if on { STORAGE_LIMIT_BYTES } else { 0 };
    unsafe { ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, ptr(&limit)) };
    if !on {
        return;
    }
    install_png_decoder();
    let temp_dir = std::env::temp_dir();
    let temp_dir = temp_dir.to_string_lossy();
    let temp_dir = GhosttyString { ptr: temp_dir.as_ptr(), len: temp_dir.len() };
    unsafe {
        ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_FILE, ptr(&true));
        ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_SHARED_MEM, ptr(&true));
        ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_TEMP_FILE, ptr(&temp_dir));
        ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_APC_MAX_BYTES, ptr(&APC_MAX_BYTES));
        ghostty_terminal_set(term, GHOSTTY_TERMINAL_OPT_APC_MAX_BYTES_KITTY, ptr(&APC_MAX_BYTES));
    }
}
