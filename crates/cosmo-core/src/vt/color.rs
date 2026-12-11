//! Colours, their WCAG contrast, and the minimum-contrast safety net that
//! keeps text readable when a program picked its colours for the other
//! theme (white reply text on the light terminal, say).
//!
//! The net works in linear light, where luminance is a weighted sum of the
//! channels: a colour is darkened by scaling all three channels (which
//! keeps its chromaticity exactly) and lightened by moving them toward
//! white, each by the one factor that lands on the wanted luminance. No
//! search is needed; the result is rounded toward the safe side.

use ghostty_sys::GhosttyColorRgb;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl From<GhosttyColorRgb> for Rgb {
    fn from(c: GhosttyColorRgb) -> Self {
        Rgb(c.r, c.g, c.b)
    }
}

impl From<Rgb> for GhosttyColorRgb {
    fn from(c: Rgb) -> Self {
        GhosttyColorRgb { r: c.0, g: c.1, b: c.2 }
    }
}

impl Rgb {
    /// `0xRRGGBB`.
    pub const fn hex(v: u32) -> Rgb {
        Rgb((v >> 16) as u8, (v >> 8) as u8, v as u8)
    }

    const WHITE: Rgb = Rgb(255, 255, 255);
    const BLACK: Rgb = Rgb(0, 0, 0);

    fn channels(self) -> [u8; 3] {
        [self.0, self.1, self.2]
    }

    fn linear(self) -> [f32; 3] {
        self.channels().map(decode)
    }

    /// Relative luminance (WCAG 2), 0 for black to 1 for white.
    pub(super) fn luminance(self) -> f32 {
        luminance_of(self.linear())
    }

    /// This colour laid over `under` with `alpha` coverage, as the window
    /// blends a translucent glyph (per sRGB channel, rounded).
    pub(super) fn over(self, under: Rgb, alpha: f32) -> Rgb {
        let [a, b] = [self.channels(), under.channels()];
        let px = |i: usize| (b[i] as f32 + (a[i] as f32 - b[i] as f32) * alpha).round().clamp(0.0, 255.0) as u8;
        Rgb(px(0), px(1), px(2))
    }
}

/// sRGB transfer function, encoded byte → linear light (IEC 61966-2-1).
fn decode(v: u8) -> f32 {
    let c = v as f32 / 255.0;
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

/// Linear light → encoded value in 0..=255, not yet rounded.
fn encode(l: f32) -> f32 {
    let l = l.clamp(0.0, 1.0);
    let c = if l <= 0.003_130_8 { l * 12.92 } else { 1.055 * l.powf(1.0 / 2.4) - 0.055 };
    c * 255.0
}

fn luminance_of([r, g, b]: [f32; 3]) -> f32 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn ratio(l1: f32, l2: f32) -> f32 {
    (l1.max(l2) + 0.05) / (l1.min(l2) + 0.05)
}

/// WCAG contrast ratio of two colours: 1 (none) to 21 (black on white).
pub fn contrast(a: Rgb, b: Rgb) -> f32 {
    ratio(a.luminance(), b.luminance())
}

/// How opaque faint (SGR 2) text is drawn over its background.
pub const FAINT_OPACITY: f32 = 0.6;

/// Text whose contrast with its background (as drawn) is below this is
/// treated as vanishing and made readable. The app's own palettes stay
/// above it (their dimmest colours are near 3:1), so do deliberately muted
/// greys; colours meant for the opposite theme (white on the light
/// terminal is about 1:1) fall below.
pub const MINIMUM_CONTRAST: f32 = 2.0;

/// Where rescued text is taken: WCAG AA for normal text, and for faint
/// text the AA level for large text, so it still reads as secondary.
const RESCUE_TEXT: f32 = 4.5;
const RESCUE_FAINT: f32 = 3.0;

/// Unicode blocks drawn as graphics rather than read as text: their colours
/// belong to a picture, low contrast included. The ranges are the ones
/// Ghostty exempts from its own `minimum-contrast` (renderer/cell.zig).
const GRAPHICS_BLOCKS: &[(char, char)] = &[
    ('\u{2500}', '\u{257F}'),     // Box Drawing
    ('\u{2580}', '\u{259F}'),     // Block Elements
    ('\u{E0B0}', '\u{E0D7}'),     // Powerline separators (private use)
    ('\u{1FB00}', '\u{1FBFF}'),   // Symbols for Legacy Computing
    ('\u{1CC00}', '\u{1CEBF}'),   // Symbols for Legacy Computing Supplement
];

/// Whether a cell's text is a graphics element that keeps its colours.
pub(super) fn is_graphics(text: &str) -> bool {
    text.chars().next().is_some_and(|c| GRAPHICS_BLOCKS.iter().any(|(lo, hi)| (*lo..=*hi).contains(&c)))
}

/// The luminance that is exactly `target` contrast away from `bg`, on the
/// lighter or the darker side (it may fall outside 0..=1).
fn luminance_at(bg: f32, target: f32, lighter: bool) -> f32 {
    if lighter { target * (bg + 0.05) - 0.05 } else { (bg + 0.05) / target - 0.05 }
}

/// `c` brought to luminance `goal` with its hue: scaled toward black when
/// darker, moved toward white when lighter. Rounded so the result's
/// luminance is on `goal`'s far side, never short of it.
fn relight(c: Rgb, goal: f32) -> Rgb {
    let lin = c.linear();
    let now = luminance_of(lin);
    let goal = goal.clamp(0.0, 1.0);
    let (channels, lighter) = if goal < now {
        let s = goal / now;
        (lin.map(|v| v * s), false)
    } else if now < 1.0 {
        let t = (goal - now) / (1.0 - now);
        (lin.map(|v| v + (1.0 - v) * t), true)
    } else {
        return Rgb::WHITE;
    };
    let px = channels.map(|v| {
        let e = encode(v);
        (if lighter { e.ceil() } else { e.floor() }).clamp(0.0, 255.0) as u8
    });
    Rgb(px[0], px[1], px[2])
}

/// The ink colour that, laid over `bg` at `alpha`, shows as `shown` (per
/// channel; `None` when a channel would leave 0..=255). Rounded toward the
/// side away from `bg`.
fn unblend(shown: Rgb, bg: Rgb, alpha: f32) -> Option<Rgb> {
    let [s, b] = [shown.channels(), bg.channels()];
    let mut out = [0u8; 3];
    for i in 0..3 {
        let exact = b[i] as f32 + (s[i] as f32 - b[i] as f32) / alpha;
        let v = if s[i] >= b[i] { exact.ceil() } else { exact.floor() };
        if !(0.0..=255.0).contains(&v) {
            return None;
        }
        out[i] = v as u8;
    }
    Some(Rgb(out[0], out[1], out[2]))
}

/// The colour to draw `fg` in over `bg`. `alpha` is how opaque the glyph
/// is drawn (below 1 for faint text, which is judged as it shows). Text
/// that stays above `minimum` contrast keeps its colour; below it the
/// colour is moved, hue kept, to the rescue contrast on whichever side of
/// `bg` (lighter or darker) has more room. `minimum` ≤ 1 turns this off.
pub(super) fn legible(fg: Rgb, bg: Rgb, minimum: f32, alpha: f32) -> Rgb {
    let shows = |ink: Rgb| contrast(ink.over(bg, alpha), bg);
    if minimum <= 1.0 || shows(fg) >= minimum {
        return fg;
    }
    let lighter = contrast(Rgb::WHITE, bg) >= contrast(Rgb::BLACK, bg);
    let extreme = if lighter { Rgb::WHITE } else { Rgb::BLACK };
    let rescue = if alpha < 1.0 { RESCUE_FAINT } else { RESCUE_TEXT }.max(minimum);
    let bg_luminance = bg.luminance();
    // Rounding the blend can cost a hair of contrast: aim a little higher
    // on a second try.
    for nudge in [0.0, 0.05, 0.15] {
        let goal = luminance_at(bg_luminance, rescue + nudge, lighter);
        let candidate = if alpha >= 1.0 { Some(relight(fg, goal)) } else { unblend(relight(fg.over(bg, alpha), goal), bg, alpha) };
        match candidate {
            Some(ink) if shows(ink) >= rescue => return ink,
            Some(_) => continue,
            None => break,
        }
    }
    extreme
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: Rgb = Rgb(255, 255, 255);

    #[test]
    fn contrast_follows_wcag() {
        assert!((contrast(WHITE, Rgb(0, 0, 0)) - 21.0).abs() < 0.01);
        assert_eq!(contrast(Rgb(9, 9, 9), Rgb(9, 9, 9)), 1.0);
        // WCAG's own example pair: #767676 on white is just past 4.5:1.
        assert!((4.5..4.6).contains(&contrast(Rgb::hex(0x767676), WHITE)));
        assert_eq!(contrast(Rgb(1, 2, 3), WHITE), contrast(WHITE, Rgb(1, 2, 3)));
    }

    #[test]
    fn relighting_hits_the_goal_and_keeps_the_hue() {
        for c in [Rgb(250, 250, 250), Rgb(255, 193, 7), Rgb(30, 144, 255), Rgb(3, 3, 3)] {
            for goal in [0.05, 0.18, 0.4, 0.8] {
                let r = relight(c, goal);
                let l = r.luminance();
                if goal < c.luminance() {
                    assert!(l <= goal + 1e-4 && l > goal * 0.9, "{c:?} → {r:?} ({l} for {goal})");
                } else {
                    assert!(l >= goal - 1e-4 && l < goal * 1.1 + 0.01, "{c:?} → {r:?} ({l} for {goal})");
                }
            }
        }
        // Darkening keeps the channel ratios of a saturated colour.
        let dark_blue = relight(Rgb(30, 144, 255), 0.05);
        assert!(dark_blue.2 > dark_blue.1 && dark_blue.1 > dark_blue.0);
    }

    #[test]
    fn graphics_elements_are_recognised() {
        assert!(is_graphics("\u{2500}") && is_graphics("\u{2588}") && is_graphics("\u{e0b0}") && is_graphics("\u{1fb00}") && is_graphics("\u{1cc00}"));
        assert!(!is_graphics("a") && !is_graphics("") && !is_graphics("\u{2600}") && !is_graphics("\u{e0d8}"));
    }

    #[test]
    fn text_that_would_vanish_turns_readable() {
        let (ink, dark_red) = (Rgb(0x25, 0x27, 0x2c), Rgb(0x46, 0x1e, 0x20));
        assert_eq!(legible(ink, WHITE, 2.0, 1.0), ink);
        assert_ne!(legible(ink, dark_red, 2.0, 1.0), ink);
        // Dim text keeps its colour; switched off, nothing changes.
        assert_eq!(legible(Rgb(0x7b, 0x7e, 0x87), WHITE, 2.0, 1.0), Rgb(0x7b, 0x7e, 0x87));
        assert_eq!(legible(Rgb(0xfa, 0xfa, 0xfa), WHITE, 1.0, 1.0), Rgb(0xfa, 0xfa, 0xfa));
        // White on white lands on body-text contrast and stays grey; a pale
        // yellow stays a (darker) yellow rather than turning black.
        let grey = legible(Rgb(0xfa, 0xfa, 0xfa), WHITE, 2.0, 1.0);
        assert!((4.5..5.0).contains(&contrast(grey, WHITE)) && grey.0 == grey.1 && grey.1 == grey.2, "{grey:?}");
        let yellow = legible(Rgb(0xff, 0xc1, 0x07), WHITE, 2.0, 1.0);
        assert!(contrast(yellow, WHITE) >= 4.5 && yellow.0 > yellow.2 + 60 && yellow.1 > yellow.2, "{yellow:?}");
        // Faint text is judged as drawn and lands a step lighter.
        let faint = legible(Rgb(0x99, 0x99, 0x99), WHITE, 2.0, FAINT_OPACITY);
        assert!((3.0..3.5).contains(&contrast(faint.over(WHITE, FAINT_OPACITY), WHITE)), "{faint:?}");
        // On a dark background it goes the other way.
        let night = Rgb(0x16, 0x18, 0x1d);
        let lifted = legible(Rgb(0x1e, 0x1e, 0x1e), night, 2.0, 1.0);
        assert!(contrast(lifted, night) >= 4.5 && lifted.luminance() > night.luminance());
        // A higher configured minimum raises the rescue level with it.
        assert!(contrast(legible(Rgb(0xfa, 0xfa, 0xfa), WHITE, 7.0, 1.0), WHITE) >= 7.0);
        // Faint ink that cannot get there inside the colour range: the
        // extreme on the side with more room (white over mid grey).
        assert_eq!(legible(Rgb(0x10, 0x10, 0x10), Rgb(0x60, 0x60, 0x60), 15.0, FAINT_OPACITY), Rgb(255, 255, 255));
    }
}
