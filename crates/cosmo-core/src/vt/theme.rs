//! The terminal's colours and the app-wide theme new terminals start in.

use super::color::{MINIMUM_CONTRAST, Rgb, contrast};
use std::sync::Mutex;

/// The terminal's colours. The app passes one that matches its own theme.
#[derive(Clone, PartialEq, Debug)]
pub struct Theme {
    pub fg: Rgb,
    pub bg: Rgb,
    pub cursor: Rgb,
    pub selection_bg: Rgb,
    pub palette16: [Rgb; 16],
    /// Text with less contrast than this against its background is made
    /// readable (see [`MINIMUM_CONTRAST`]); 1 turns that off.
    pub minimum_contrast: f32,
}

impl Theme {
    pub fn dark() -> Theme {
        Theme {
            fg: Rgb::hex(0xD8DEE4),
            bg: Rgb::hex(0x16181D),
            cursor: Rgb::hex(0x3FB8AF),
            selection_bg: Rgb::hex(0x264F78),
            palette16: [
                0x1E1E1E, 0xE5534B, 0x57AB5A, 0xC69026, 0x539BF5, 0xB083F0, 0x39C5CF, 0xD0D7DE, //
                0x636E7B, 0xFF7B72, 0x7EE787, 0xE3B341, 0x79C0FF, 0xD2A8FF, 0x56D4DD, 0xFFFFFF,
            ]
            .map(Rgb::hex),
            minimum_contrast: MINIMUM_CONTRAST,
        }
    }

    pub fn light() -> Theme {
        Theme {
            fg: Rgb::hex(0x1F2328),
            bg: Rgb::hex(0xFAFAF7),
            cursor: Rgb::hex(0x0F8A82),
            selection_bg: Rgb::hex(0xB6D7F5),
            palette16: [
                0x24292F, 0xCF222E, 0x116329, 0x7D4E00, 0x0969DA, 0x8250DF, 0x1B7C83, 0x6E7781, //
                0x57606A, 0xA40E26, 0x1A7F37, 0x633C01, 0x218BFF, 0xA475F9, 0x3192AA, 0x8C959F,
            ]
            .map(Rgb::hex),
            minimum_contrast: MINIMUM_CONTRAST,
        }
    }

    /// A dark background: light text on dark (what programs ask with OSC 11,
    /// CSI ? 996 n or COLORFGBG).
    pub fn is_dark(&self) -> bool {
        contrast(self.bg, Rgb(0xff, 0xff, 0xff)) > contrast(self.bg, Rgb(0, 0, 0))
    }

    /// The `COLORFGBG` value programs read at start-up (`fg;bg` as ANSI
    /// colour numbers): white on black, or black on white.
    pub fn colorfgbg(&self) -> &'static str {
        if self.is_dark() { "15;0" } else { "0;15" }
    }
}

/// The app's terminal theme: every new terminal starts in it, so a program's
/// first colour query (OSC 10/11, CSI ? 996 n) is answered right.
static APP_THEME: Mutex<Option<Theme>> = Mutex::new(None);

/// Set the theme new terminals start in (the app does at start-up and on
/// every theme change; live terminals are updated by `term::set_theme`).
pub fn set_app_theme(theme: &Theme) {
    if let Ok(mut t) = APP_THEME.lock() {
        *t = Some(theme.clone());
    }
}

/// The theme new terminals start in; dark until the app sets one.
pub fn app_theme() -> Theme {
    APP_THEME.lock().ok().and_then(|t| t.clone()).unwrap_or_else(Theme::dark)
}
