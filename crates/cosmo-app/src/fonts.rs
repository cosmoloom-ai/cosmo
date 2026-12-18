//! Bundled fonts (see `assets/fonts/NOTICE.txt`): Inter for the UI,
//! JetBrains Mono for terminals, diffs, hashes and branch refs (SIL OFL 1.1),
//! and Nerd Fonts' symbols-only font for icons in terminals (MIT).

use gpui_kit::*;
use std::borrow::Cow;

pub const UI: &str = "Inter";
pub const MONO: &str = "JetBrains Mono";
/// Nerd Font icons and powerline symbols (mostly private-use code points),
/// which prompt themes and file listings print; few systems have them. Its
/// cmap maps `m` to a blank glyph: macOS' text system skips a font without
/// one (`assets/fonts/NOTICE.txt`).
pub const SYMBOLS: &str = "Symbols Nerd Font Mono";

/// The font files (also used by the diagram PNG export).
pub const FILES: &[&[u8]] = &[
    include_bytes!("../assets/fonts/Inter-400.ttf"),
    // Linux's text system does not slant a face that has no italic.
    include_bytes!("../assets/fonts/Inter-400-Italic.ttf"),
    include_bytes!("../assets/fonts/Inter-500.ttf"),
    include_bytes!("../assets/fonts/Inter-600.ttf"),
    include_bytes!("../assets/fonts/JetBrainsMono-400.ttf"),
    include_bytes!("../assets/fonts/JetBrainsMono-500.ttf"),
    include_bytes!("../assets/fonts/JetBrainsMono-700.ttf"),
];

/// Terminal-only fonts, kept out of the diagram export.
const TERMINAL_FILES: &[&[u8]] = &[include_bytes!("../assets/fonts/SymbolsNerdFontMono-Regular.ttf")];

pub fn register(cx: &mut App) {
    let fonts = FILES.iter().chain(TERMINAL_FILES).map(|b| Cow::Borrowed(*b)).collect();
    if let Err(e) = cx.text_system().add_fonts(fonts) {
        eprintln!("cosmo: bundled fonts not loaded: {e}");
    }
}

#[cfg(test)]
mod tests {
    /// The code points a font's cmap (its format 12 table) maps.
    fn maps(font: &[u8], ch: char) -> bool {
        let u16_at = |o: usize| u16::from_be_bytes([font[o], font[o + 1]]) as usize;
        let u32_at = |o: usize| u32::from_be_bytes([font[o], font[o + 1], font[o + 2], font[o + 3]]) as usize;
        let cmap = (0..u16_at(4)).map(|i| 12 + 16 * i).find(|&r| &font[r..r + 4] == b"cmap").map(|r| u32_at(r + 8)).expect("a cmap");
        (0..u16_at(cmap + 2)).map(|i| cmap + u32_at(cmap + 8 + 8 * i)).filter(|&t| u16_at(t) == 12).any(|t| {
            (0..u32_at(t + 12)).any(|g| {
                let (start, end) = (u32_at(t + 16 + 12 * g), u32_at(t + 20 + 12 * g));
                (start..=end).contains(&(ch as usize))
            })
        })
    }

    /// macOS' text system skips a font without an `m` (and the terminal's
    /// icons then fell to boxes), so the symbols font maps one (blank).
    #[test]
    fn the_icon_font_loads_on_macos() {
        let font = super::TERMINAL_FILES[0];
        assert!(maps(font, 'm'), "the symbols font maps `m`");
        assert!(maps(font, '\u{f115}') && maps(font, '\u{f024d}'), "and its icons");
    }
}
