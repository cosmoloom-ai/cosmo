//! What the user types, turned into the bytes the program asked for: keys
//! (through Ghostty's key encoder, with a few legacy fallbacks of our own),
//! pastes and focus reports.

use super::Vt;
use super::ffi::expect_ok;
use ghostty_sys::*;

/// Modifier keys held with a key.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mods {
    pub shift: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub super_key: bool,
}

impl Mods {
    /// Ghostty's modifier bit set.
    pub(super) fn bits(self) -> GhosttyMods {
        [(self.shift, GHOSTTY_MODS_SHIFT), (self.ctrl, GHOSTTY_MODS_CTRL), (self.alt, GHOSTTY_MODS_ALT), (self.super_key, GHOSTTY_MODS_SUPER)]
            .into_iter()
            .filter(|(held, _)| *held)
            .fold(0, |acc, (_, bit)| acc | bit as GhosttyMods)
    }

    fn only_ctrl(self) -> bool {
        self.ctrl && !self.alt && !self.super_key
    }
}

// ---- keys ---------------------------------------------------------------

/// The printable keys of a US keyboard: what the key types, what it types
/// with Shift, and the physical key Ghostty knows it as (W3C key codes
/// name positions on the US layout). Letters are handled apart.
const US_KEYS: &[(char, char, GhosttyKey)] = &[
    ('`', '~', GHOSTTY_KEY_BACKQUOTE),
    ('1', '!', GHOSTTY_KEY_DIGIT_1),
    ('2', '@', GHOSTTY_KEY_DIGIT_2),
    ('3', '#', GHOSTTY_KEY_DIGIT_3),
    ('4', '$', GHOSTTY_KEY_DIGIT_4),
    ('5', '%', GHOSTTY_KEY_DIGIT_5),
    ('6', '^', GHOSTTY_KEY_DIGIT_6),
    ('7', '&', GHOSTTY_KEY_DIGIT_7),
    ('8', '*', GHOSTTY_KEY_DIGIT_8),
    ('9', '(', GHOSTTY_KEY_DIGIT_9),
    ('0', ')', GHOSTTY_KEY_DIGIT_0),
    ('-', '_', GHOSTTY_KEY_MINUS),
    ('=', '+', GHOSTTY_KEY_EQUAL),
    ('[', '{', GHOSTTY_KEY_BRACKET_LEFT),
    (']', '}', GHOSTTY_KEY_BRACKET_RIGHT),
    ('\\', '|', GHOSTTY_KEY_BACKSLASH),
    (';', ':', GHOSTTY_KEY_SEMICOLON),
    ('\'', '"', GHOSTTY_KEY_QUOTE),
    (',', '<', GHOSTTY_KEY_COMMA),
    ('.', '>', GHOSTTY_KEY_PERIOD),
    ('/', '?', GHOSTTY_KEY_SLASH),
    (' ', ' ', GHOSTTY_KEY_SPACE),
];

/// GPUI's names for keys that type nothing by themselves.
const NAMED_KEYS: &[(&str, GhosttyKey)] = &[
    ("enter", GHOSTTY_KEY_ENTER),
    ("tab", GHOSTTY_KEY_TAB),
    ("backspace", GHOSTTY_KEY_BACKSPACE),
    ("escape", GHOSTTY_KEY_ESCAPE),
    ("space", GHOSTTY_KEY_SPACE),
    ("up", GHOSTTY_KEY_ARROW_UP),
    ("down", GHOSTTY_KEY_ARROW_DOWN),
    ("left", GHOSTTY_KEY_ARROW_LEFT),
    ("right", GHOSTTY_KEY_ARROW_RIGHT),
    ("home", GHOSTTY_KEY_HOME),
    ("end", GHOSTTY_KEY_END),
    ("pageup", GHOSTTY_KEY_PAGE_UP),
    ("pagedown", GHOSTTY_KEY_PAGE_DOWN),
    ("insert", GHOSTTY_KEY_INSERT),
    ("delete", GHOSTTY_KEY_DELETE),
];

/// One key press, resolved from GPUI's description.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Keystroke<'a> {
    key: GhosttyKey,
    /// The character the key types without Shift (the kitty protocol's
    /// base key), if it types one.
    base: Option<char>,
    /// What the key typed, when that is printable.
    text: Option<&'a str>,
    mods: Mods,
}

impl<'a> Keystroke<'a> {
    /// `name` is a GPUI key name ("a", "A", "!", "enter", "f5"); `text` what
    /// the key typed. `None` for a key Ghostty can't encode.
    fn resolve(name: &str, text: Option<&'a str>, mods: Mods) -> Option<Keystroke<'a>> {
        let text = text.filter(|t| !t.is_empty() && !t.chars().any(char::is_control));
        let (key, base) = physical(name);
        if key == GHOSTTY_KEY_UNIDENTIFIED && text.is_none() {
            return None;
        }
        Some(Keystroke { key, base, text, mods })
    }

    /// Modifiers that went into the text rather than being chords: Shift
    /// for "!" or "A", and Alt where it types a character — a layout's Alt
    /// letters ("ä"), and on macOS Option unless it is set to act as Alt.
    fn consumed(&self) -> GhosttyMods {
        let Some(text) = self.text else { return 0 };
        let mut bits = 0;
        if self.mods.shift {
            bits |= GHOSTTY_MODS_SHIFT as GhosttyMods;
        }
        let option_types = cfg!(target_os = "macos") && !crate::term_settings::option_as_alt();
        if self.mods.alt && (option_types || !text.is_ascii()) {
            bits |= GHOSTTY_MODS_ALT as GhosttyMods;
        }
        bits
    }
}

/// The physical key behind a GPUI key name and its unshifted character.
fn physical(name: &str) -> (GhosttyKey, Option<char>) {
    let mut chars = name.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_alphabetic() => {
            let lower = c.to_ascii_lowercase();
            (GHOSTTY_KEY_A + (lower as u8 - b'a') as GhosttyKey, Some(lower))
        }
        (Some(c), None) => match US_KEYS.iter().find(|(base, shifted, _)| c == *base || c == *shifted) {
            Some((base, _, key)) => (*key, Some(*base)),
            None => (GHOSTTY_KEY_UNIDENTIFIED, Some(c)),
        },
        _ => {
            if let Some(n) = name.strip_prefix('f').and_then(|n| n.parse::<GhosttyKey>().ok()).filter(|n| (1..=24).contains(n)) {
                return (GHOSTTY_KEY_F1 + n - 1, None);
            }
            let key = NAMED_KEYS.iter().find(|(n, _)| *n == name).map_or(GHOSTTY_KEY_UNIDENTIFIED, |(_, k)| *k);
            (key, (key == GHOSTTY_KEY_SPACE).then_some(' '))
        }
    }
}

/// Ghostty's key encoder and the event it encodes, reused for every key.
pub(super) struct Keyboard {
    encoder: GhosttyKeyEncoder,
    event: GhosttyKeyEvent,
}

impl Keyboard {
    pub fn new() -> Keyboard {
        let mut encoder = std::ptr::null_mut();
        let mut event = std::ptr::null_mut();
        expect_ok(unsafe { ghostty_key_encoder_new(std::ptr::null(), &mut encoder) }, "key encoder");
        expect_ok(unsafe { ghostty_key_event_new(std::ptr::null(), &mut event) }, "key event");
        Keyboard { encoder, event }
    }

    /// Encode a press of `stroke` in `term`'s current keyboard modes.
    fn press(&mut self, term: GhosttyTerminal, stroke: &Keystroke) -> Vec<u8> {
        let ev = self.event;
        let (text_ptr, text_len) = stroke.text.map_or((std::ptr::null(), 0), |t| (t.as_ptr().cast(), t.len()));
        unsafe {
            ghostty_key_encoder_setopt_from_terminal(self.encoder, term);
            // Whether Option types was decided in `consumed`; an Alt that
            // typed nothing is a chord, so Ghostty must treat it as Alt.
            let option_as_alt = if stroke.consumed() & GHOSTTY_MODS_ALT as GhosttyMods != 0 { GHOSTTY_OPTION_AS_ALT_FALSE } else { GHOSTTY_OPTION_AS_ALT_TRUE };
            ghostty_key_encoder_setopt(self.encoder, GHOSTTY_KEY_ENCODER_OPT_MACOS_OPTION_AS_ALT, (&raw const option_as_alt).cast());
            ghostty_key_event_set_action(ev, GHOSTTY_KEY_ACTION_PRESS);
            ghostty_key_event_set_key(ev, stroke.key);
            ghostty_key_event_set_mods(ev, stroke.mods.bits());
            ghostty_key_event_set_consumed_mods(ev, stroke.consumed());
            ghostty_key_event_set_utf8(ev, text_ptr, text_len);
            ghostty_key_event_set_unshifted_codepoint(ev, stroke.base.map_or(0, u32::from));
        }
        let mut out = vec![0u8; 64];
        loop {
            let mut written = 0usize;
            match unsafe { ghostty_key_encoder_encode(self.encoder, ev, out.as_mut_ptr().cast(), out.len(), &mut written) } {
                GHOSTTY_SUCCESS => {
                    out.truncate(written);
                    return out;
                }
                GHOSTTY_OUT_OF_SPACE if written > out.len() => out.resize(written, 0),
                _ => return Vec::new(),
            }
        }
    }

    /// # Safety
    /// Called once, last; the handles are unusable afterwards.
    pub unsafe fn release(&mut self) {
        unsafe {
            ghostty_key_event_free(self.event);
            ghostty_key_encoder_free(self.encoder);
        }
    }
}

/// The C0 byte a terminal sends for control chords GPUI gives no text for
/// (Ctrl+[ is Escape, Ctrl+I Tab, Ctrl+M Return, Ctrl+- and Ctrl+_ the 0x1f
/// "undo" byte). Ghostty takes these from the platform's control text.
fn c0_fallback(name: &str, mods: Mods) -> Option<u8> {
    if !mods.only_ctrl() {
        return None;
    }
    match (name, mods.shift) {
        ("[", false) => Some(0x1b),
        ("i", false) => Some(b'\t'),
        ("m", false) => Some(b'\r'),
        ("-", _) | ("_", _) => Some(0x1f),
        _ => None,
    }
}

/// An xterm modifyOtherKeys report (`CSI 27 ; mods ; code ~`): the program
/// asked for chords itself. (Ghostty's legacy fallback for these chords,
/// a `CSI code ; mods u`, is not something a legacy program reads.)
fn is_chord_report(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x1b[27;")
}

// ---- win32-input-mode ---------------------------------------------------

/// The request that turns win32-input-mode on (Windows' ConPTY sends it).
pub(super) const WIN32_MODE_ON: &[u8] = b"\x1b[?9001h";

/// Watches program output for win32-input-mode (`CSI ? 9001 h` / `l`).
/// ConPTY asks its terminal for it so key events keep their modifiers
/// (Shift+Enter) and a lone Escape is not merged with the next key into an
/// Alt chord. Ghostty doesn't track the mode, so it is matched here one
/// byte at a time, which also catches a request split between two writes.
#[derive(Default)]
pub(super) struct Win32Watch {
    on: bool,
    /// How much of `CSI ? 9001` the latest bytes matched.
    matched: usize,
}

impl Win32Watch {
    const STEM: &'static [u8] = b"\x1b[?9001";

    pub fn on(&self) -> bool {
        self.on
    }

    pub fn scan(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.matched = if self.matched == Self::STEM.len() {
                match b {
                    b'h' => self.on = true,
                    b'l' => self.on = false,
                    _ => {}
                }
                usize::from(b == 0x1b)
            } else if b == Self::STEM[self.matched] {
                self.matched + 1
            } else {
                // The stem holds one ESC, at its start.
                usize::from(b == 0x1b)
            };
        }
    }
}

/// A Windows key event in win32-input-mode, pressed then released:
/// `CSI vk ; scan ; char ; down ; state ; repeat _`.
fn win32_event(vk: u16, scan: u16, ch: u16, mods: Mods) -> Vec<u8> {
    // dwControlKeyState: SHIFT_PRESSED, LEFT_CTRL_PRESSED, LEFT_ALT_PRESSED.
    let state = u16::from(mods.shift) * 0x10 + u16::from(mods.ctrl) * 0x08 + u16::from(mods.alt) * 0x02;
    let mut out = format!("\x1b[{vk};{scan};{ch};1;{state};1_").into_bytes();
    out.extend_from_slice(format!("\x1b[{vk};{scan};{ch};0;{state};1_").as_bytes());
    out
}

/// Keys that go as win32 events while ConPTY asked for them: Escape
/// (any modifiers) and Enter with a modifier, which ConPTY would lose.
fn win32_override(name: &str, mods: Mods) -> Option<Vec<u8>> {
    match name {
        "escape" => Some(win32_event(0x1b, 1, 0x1b, mods)),
        "enter" if mods.shift || mods.ctrl || mods.alt => Some(win32_event(0x0d, 28, if mods.ctrl { 0x0a } else { 0x0d }, mods)),
        _ => None,
    }
}

impl Vt {
    /// Bytes for a key press in the program's current keyboard modes
    /// (legacy, application cursor, modifyOtherKeys, kitty keyboard
    /// protocol, win32-input-mode). `key` is a GPUI key name, `text` what
    /// the key types, if anything.
    pub fn encode_key(&mut self, key: &str, text: Option<&str>, mods: Mods) -> Vec<u8> {
        // The kitty protocol reports every chord itself.
        let legacy = self.kitty_keyboard_flags() == 0;
        let win32 = legacy && self.win32.on();
        if win32 && let Some(event) = win32_override(key, mods) {
            return event;
        }
        let fallback = if legacy { c0_fallback(key, mods) } else { None };
        // A chord with a fallback is encoded from its own character, so a
        // program in modifyOtherKeys gets the chord.
        let typed = match fallback {
            Some(_) => Some(if key == "-" && mods.shift { "_" } else { key }),
            None => text,
        };
        let Some(stroke) = Keystroke::resolve(key, typed, mods) else { return Vec::new() };
        let encoded = self.keyboard.press(self.term, &stroke);
        match fallback {
            Some(_) if is_chord_report(&encoded) => encoded,
            Some(0x1b) if win32 => win32_event(0x1b, 1, 0x1b, Mods::default()),
            Some(byte) => vec![byte],
            None => encoded,
        }
    }

    /// Pasted text the way the program takes it: bracketed (mode 2004) or
    /// with newlines as Return, control bytes that could end the paste
    /// early replaced (Ghostty's paste encoder).
    pub fn encode_paste(&self, text: &str) -> Vec<u8> {
        let bracketed = self.bracketed_paste();
        let mut data = text.as_bytes().to_vec();
        // Ask for the size first, then encode once into exactly that.
        let mut need = 0usize;
        let probe = unsafe { ghostty_paste_encode(data.as_mut_ptr().cast(), data.len(), bracketed, std::ptr::null_mut(), 0, &mut need) };
        if probe != GHOSTTY_OUT_OF_SPACE && probe != GHOSTTY_SUCCESS {
            return Vec::new();
        }
        let mut data = text.as_bytes().to_vec();
        let mut out = vec![0u8; need];
        let mut written = 0usize;
        match unsafe { ghostty_paste_encode(data.as_mut_ptr().cast(), data.len(), bracketed, out.as_mut_ptr().cast(), out.len(), &mut written) } {
            GHOSTTY_SUCCESS => {
                out.truncate(written);
                out
            }
            _ => Vec::new(),
        }
    }

    /// The focus report (xterm: `CSI I` gained, `CSI O` lost), only for a
    /// program that asked for them (mode 1004).
    pub fn encode_focus(&self, focused: bool) -> Vec<u8> {
        match (self.mode(super::MODE_FOCUS_EVENTS), focused) {
            (false, _) => Vec::new(),
            (true, true) => b"\x1b[I".to_vec(),
            (true, false) => b"\x1b[O".to_vec(),
        }
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn keys_resolve_on_the_us_layout() {
        assert_eq!(physical("A"), (GHOSTTY_KEY_A, Some('a')));
        assert_eq!(physical("z"), (GHOSTTY_KEY_Z, Some('z')));
        assert_eq!(physical("!"), (GHOSTTY_KEY_DIGIT_1, Some('1')));
        assert_eq!(physical("{"), (GHOSTTY_KEY_BRACKET_LEFT, Some('[')));
        assert_eq!(physical("space"), (GHOSTTY_KEY_SPACE, Some(' ')));
        assert_eq!(physical("f12"), (GHOSTTY_KEY_F12, None));
        assert_eq!(physical("f25").0, GHOSTTY_KEY_UNIDENTIFIED);
        assert_eq!(physical("pagedown"), (GHOSTTY_KEY_PAGE_DOWN, None));
        assert_eq!(physical("ä"), (GHOSTTY_KEY_UNIDENTIFIED, Some('ä')));
        assert!(Keystroke::resolve("nonsense", None, Mods::default()).is_none());
        assert!(Keystroke::resolve("nonsense", Some("\u{7}"), Mods::default()).is_none(), "control text is not text");
    }

    #[test]
    fn win32_requests_are_matched_across_writes() {
        let mut w = Win32Watch::default();
        w.scan(b"\x1b[6n\x1b[?90");
        assert!(!w.on());
        w.scan(b"01h");
        assert!(w.on());
        w.scan(b"\x1b\x1b[?9001l");
        assert!(!w.on());
        w.scan(b"\x1b[?9002h\x1b[?900h");
        assert!(!w.on());
    }

    #[test]
    fn win32_events_carry_modifiers() {
        assert_eq!(win32_event(13, 28, 13, Mods { shift: true, ..Mods::default() }), b"\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_");
        assert_eq!(win32_override("enter", Mods::default()), None);
        assert_eq!(c0_fallback("[", Mods { ctrl: true, alt: true, ..Mods::default() }), None);
    }
}
