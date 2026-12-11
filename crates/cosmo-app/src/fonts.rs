//! Bundled fonts (see `assets/fonts/NOTICE.txt`): Inter for the UI,
//! JetBrains Mono for terminals, diffs, hashes and branch refs (SIL OFL 1.1),
//! and Nerd Fonts' symbols-only font for icons in terminals (MIT).

use gpui_kit::*;
use std::borrow::Cow;

pub const UI: &str = "Inter";
pub const MONO: &str = "JetBrains Mono";
/// Nerd Font icons and powerline symbols (mostly private-use code points),
/// which prompt themes and file listings print; few systems have them.
pub const SYMBOLS: &str = "Symbols Nerd Font Mono";

/// The font files (also used by the diagram PNG export).
pub const FILES: &[&[u8]] = &[
    include_bytes!("../assets/fonts/Inter-400.ttf"),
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
