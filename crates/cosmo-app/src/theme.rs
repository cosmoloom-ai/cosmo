//! Cosmo look (design v2): the light and dark palettes, applied to our own
//! elements and to the component theme. Colour is for state and one primary
//! action; everything else is neutral. On top of them the user may pick one
//! of Cosmo's colour schemes per mode ([`SCHEMES`]), an accent and single
//! colours by role ([`Look`]).

use cosmo_core::config::ThemePref;
use gpui_kit::component::{ActiveTheme as _, Theme, ThemeMode};
use gpui_kit::*;

#[derive(Clone, Copy)]
pub struct Pal {
    // Shell.
    pub backdrop: Hsla,
    pub sheet: Hsla,
    pub sheet_line: Hsla,
    pub lift: Hsla,
    pub card: Hsla,
    pub card_line: Hsla,
    pub bubble: Hsla,
    pub term_bg: Hsla,
    // Surfaces.
    pub bg_side: Hsla,
    pub bg_sunk: Hsla,
    pub raised: Hsla,
    pub hover: Hsla,
    pub active: Hsla,
    pub sel: Hsla,
    pub scrim: Hsla,
    // Lines.
    pub line: Hsla,
    pub line_strong: Hsla,
    // Text.
    pub fg: Hsla,
    pub fg2: Hsla,
    pub fg3: Hsla,
    /// Icons and decoration only, never text.
    pub fg4: Hsla,
    // Brand.
    pub accent: Hsla,
    pub accent_hover: Hsla,
    pub accent_fg: Hsla,
    pub accent_text: Hsla,
    pub accent_soft: Hsla,
    pub focus: Hsla,
    // Status.
    pub st_run: Hsla,
    pub st_run_track: Hsla,
    pub st_wait: Hsla,
    pub st_wait_text: Hsla,
    pub st_wait_soft: Hsla,
    pub st_done: Hsla,
    pub st_idle: Hsla,
    pub st_err: Hsla,
    pub st_err_soft: Hsla,
    // Count badge on the inbox icon.
    pub count_bg: Hsla,
    pub count_fg: Hsla,
    // Diff.
    pub add: Hsla,
    pub add_bg: Hsla,
    pub add_bg_strong: Hsla,
    pub del: Hsla,
    pub del_bg: Hsla,
    pub del_bg_strong: Hsla,
    // Syntax and terminal.
    pub t_fg: Hsla,
    pub t_dim: Hsla,
    pub t_green: Hsla,
    pub t_red: Hsla,
    pub t_orange: Hsla,
    pub t_blue: Hsla,
    pub t_teal: Hsla,
    pub t_violet: Hsla,
    pub lanes: [Hsla; 4],
    // Selected segment of a segmented control.
    pub seg_on: Hsla,
    pub seg_on_ring: Hsla,
    shadow_ink: Hsla,
    // Older names, still used by the Project pages.
    pub bg: Hsla,
    pub panel: Hsla,
    pub border: Hsla,
    pub muted: Hsla,
    pub faint: Hsla,
    pub ok: Hsla,
    pub warn: Hsla,
    pub dark: bool,
}

pub fn hex(v: u32) -> Hsla {
    rgb(v).into()
}

/// `#rrggbb` at an alpha.
pub fn hexa(v: u32, a: f32) -> Hsla {
    Hsla { a, ..hex(v) }
}

pub fn alpha(c: Hsla, a: f32) -> Hsla {
    Hsla { a, ..c }
}

pub fn pal(cx: &App) -> Pal {
    let to = see_through(looked(cx.theme().is_dark()));
    match fade_progress() {
        Some((from, t)) => mix_pal(&from, &to, crate::ui::motion::ease_out(t)),
        None => to,
    }
}

/// A theme change fades from the old colours to the new ones over
/// [`FADE_MS`] instead of switching in one frame. While it runs, [`pal`]
/// gives the colours in between and the window draws every frame
/// ([`fading`]); terminals switch at once (their grid is never animated).
struct Fade {
    from: Pal,
    start: std::time::Instant,
}

static FADE: std::sync::Mutex<Option<Fade>> = std::sync::Mutex::new(None);
const FADE_MS: u64 = 240;

/// The colours the fade started from and how far it is (0..1), while one runs.
fn fade_progress() -> Option<(Pal, f32)> {
    let mut fade = FADE.lock().ok()?;
    let f = fade.as_ref()?;
    let t = f.start.elapsed().as_secs_f32() * 1000. / FADE_MS as f32;
    if t >= 1. {
        *fade = None;
        return None;
    }
    Some((f.from, t))
}

/// Whether a theme fade is running: the window asks for the next frame
/// and the component theme follows ([`sync_component_theme`]).
pub fn fading() -> bool {
    fade_progress().is_some()
}

/// One colour part way from `a` to `b` (mixed in RGB, so hues do not spin).
fn mix(a: Hsla, b: Hsla, t: f32) -> Hsla {
    let (a, b) = (a.to_rgb(), b.to_rgb());
    let l = |x: f32, y: f32| x + (y - x) * t;
    Rgba { r: l(a.r, b.r), g: l(a.g, b.g), b: l(a.b, b.b), a: l(a.a, b.a) }.into()
}

/// Every colour of the palette part way from `a` to `b`; the rest is `b`'s.
fn mix_pal(a: &Pal, b: &Pal, t: f32) -> Pal {
    let t = t.clamp(0., 1.);
    Pal {
        backdrop: mix(a.backdrop, b.backdrop, t),
        sheet: mix(a.sheet, b.sheet, t),
        sheet_line: mix(a.sheet_line, b.sheet_line, t),
        lift: mix(a.lift, b.lift, t),
        card: mix(a.card, b.card, t),
        card_line: mix(a.card_line, b.card_line, t),
        bubble: mix(a.bubble, b.bubble, t),
        term_bg: mix(a.term_bg, b.term_bg, t),
        bg_side: mix(a.bg_side, b.bg_side, t),
        bg_sunk: mix(a.bg_sunk, b.bg_sunk, t),
        raised: mix(a.raised, b.raised, t),
        hover: mix(a.hover, b.hover, t),
        active: mix(a.active, b.active, t),
        sel: mix(a.sel, b.sel, t),
        scrim: mix(a.scrim, b.scrim, t),
        line: mix(a.line, b.line, t),
        line_strong: mix(a.line_strong, b.line_strong, t),
        fg: mix(a.fg, b.fg, t),
        fg2: mix(a.fg2, b.fg2, t),
        fg3: mix(a.fg3, b.fg3, t),
        fg4: mix(a.fg4, b.fg4, t),
        accent: mix(a.accent, b.accent, t),
        accent_hover: mix(a.accent_hover, b.accent_hover, t),
        accent_fg: mix(a.accent_fg, b.accent_fg, t),
        accent_text: mix(a.accent_text, b.accent_text, t),
        accent_soft: mix(a.accent_soft, b.accent_soft, t),
        focus: mix(a.focus, b.focus, t),
        st_run: mix(a.st_run, b.st_run, t),
        st_run_track: mix(a.st_run_track, b.st_run_track, t),
        st_wait: mix(a.st_wait, b.st_wait, t),
        st_wait_text: mix(a.st_wait_text, b.st_wait_text, t),
        st_wait_soft: mix(a.st_wait_soft, b.st_wait_soft, t),
        st_done: mix(a.st_done, b.st_done, t),
        st_idle: mix(a.st_idle, b.st_idle, t),
        st_err: mix(a.st_err, b.st_err, t),
        st_err_soft: mix(a.st_err_soft, b.st_err_soft, t),
        count_bg: mix(a.count_bg, b.count_bg, t),
        count_fg: mix(a.count_fg, b.count_fg, t),
        add: mix(a.add, b.add, t),
        add_bg: mix(a.add_bg, b.add_bg, t),
        add_bg_strong: mix(a.add_bg_strong, b.add_bg_strong, t),
        del: mix(a.del, b.del, t),
        del_bg: mix(a.del_bg, b.del_bg, t),
        del_bg_strong: mix(a.del_bg_strong, b.del_bg_strong, t),
        t_fg: mix(a.t_fg, b.t_fg, t),
        t_dim: mix(a.t_dim, b.t_dim, t),
        t_green: mix(a.t_green, b.t_green, t),
        t_red: mix(a.t_red, b.t_red, t),
        t_orange: mix(a.t_orange, b.t_orange, t),
        t_blue: mix(a.t_blue, b.t_blue, t),
        t_teal: mix(a.t_teal, b.t_teal, t),
        t_violet: mix(a.t_violet, b.t_violet, t),
        seg_on: mix(a.seg_on, b.seg_on, t),
        seg_on_ring: mix(a.seg_on_ring, b.seg_on_ring, t),
        shadow_ink: mix(a.shadow_ink, b.shadow_ink, t),
        bg: mix(a.bg, b.bg, t),
        panel: mix(a.panel, b.panel, t),
        border: mix(a.border, b.border, t),
        muted: mix(a.muted, b.muted, t),
        faint: mix(a.faint, b.faint, t),
        ok: mix(a.ok, b.ok, t),
        warn: mix(a.warn, b.warn, t),
        lanes: std::array::from_fn(|i| mix(a.lanes[i], b.lanes[i], t)),
        ..*b
    }
}

/// Every colour of the palette by its field name (UI scripts read them by
/// these names through the `theme` topic).
pub fn named_colors(p: &Pal) -> Vec<(&'static str, Hsla)> {
    let mut v = vec![
        ("backdrop", p.backdrop),
        ("sheet", p.sheet),
        ("sheet_line", p.sheet_line),
        ("lift", p.lift),
        ("card", p.card),
        ("card_line", p.card_line),
        ("bubble", p.bubble),
        ("term_bg", p.term_bg),
        ("bg_side", p.bg_side),
        ("bg_sunk", p.bg_sunk),
        ("raised", p.raised),
        ("hover", p.hover),
        ("active", p.active),
        ("sel", p.sel),
        ("scrim", p.scrim),
        ("line", p.line),
        ("line_strong", p.line_strong),
        ("fg", p.fg),
        ("fg2", p.fg2),
        ("fg3", p.fg3),
        ("fg4", p.fg4),
        ("accent", p.accent),
        ("accent_hover", p.accent_hover),
        ("accent_fg", p.accent_fg),
        ("accent_text", p.accent_text),
        ("accent_soft", p.accent_soft),
        ("focus", p.focus),
        ("st_run", p.st_run),
        ("st_run_track", p.st_run_track),
        ("st_wait", p.st_wait),
        ("st_wait_text", p.st_wait_text),
        ("st_wait_soft", p.st_wait_soft),
        ("st_done", p.st_done),
        ("st_idle", p.st_idle),
        ("st_err", p.st_err),
        ("st_err_soft", p.st_err_soft),
        ("count_bg", p.count_bg),
        ("count_fg", p.count_fg),
        ("add", p.add),
        ("add_bg", p.add_bg),
        ("add_bg_strong", p.add_bg_strong),
        ("del", p.del),
        ("del_bg", p.del_bg),
        ("del_bg_strong", p.del_bg_strong),
        ("t_fg", p.t_fg),
        ("t_dim", p.t_dim),
        ("t_green", p.t_green),
        ("t_red", p.t_red),
        ("t_orange", p.t_orange),
        ("t_blue", p.t_blue),
        ("t_teal", p.t_teal),
        ("t_violet", p.t_violet),
        ("seg_on", p.seg_on),
        ("seg_on_ring", p.seg_on_ring),
        ("bg", p.bg),
        ("panel", p.panel),
        ("border", p.border),
        ("muted", p.muted),
        ("faint", p.faint),
        ("ok", p.ok),
        ("warn", p.warn),
    ];
    v.extend(p.lanes.iter().enumerate().map(|(i, c)| (["lane0", "lane1", "lane2", "lane3"][i], *c)));
    v
}

/// Bumped whenever the colours on screen change (a theme, a look, each
/// frame of a fade): UI scripts re-read the `theme` topic.
static REVISION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn revision() -> u64 {
    REVISION.load(std::sync::atomic::Ordering::Relaxed)
}

fn bump_revision() {
    REVISION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
}

/// `window_blur` (Settings › Appearance › Window blur): the
/// window's frame (the backdrop around the sheet and the sidebar) lets the
/// blurred desktop through; the content stays opaque to read.
static BLUR: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn set_blur(on: bool) {
    if BLUR.swap(on, std::sync::atomic::Ordering::Relaxed) != on {
        // The scripts' layers take the see-through colours on the next frame.
        bump_revision();
    }
}

/// The window's background for the setting.
pub fn window_background(on: bool) -> WindowBackgroundAppearance {
    if on { WindowBackgroundAppearance::Blurred } else { WindowBackgroundAppearance::Opaque }
}

fn see_through(mut p: Pal) -> Pal {
    if BLUR.load(std::sync::atomic::Ordering::Relaxed) {
        let a = if p.dark { 0.55 } else { 0.6 };
        p.backdrop = alpha(p.backdrop, a);
        p.bg_side = alpha(p.bg_side, a);
    }
    p
}

/// The palette for a mode with the user's look applied (named theme,
/// accent, colour overrides).
pub fn looked(dark_mode: bool) -> Pal {
    match LOOKED.read().ok().and_then(|l| *l) {
        Some((d, l)) => {
            if dark_mode {
                d
            } else {
                l
            }
        }
        None => {
            if dark_mode {
                dark()
            } else {
                light()
            }
        }
    }
}

static LOOKED: std::sync::RwLock<Option<(Pal, Pal)>> = std::sync::RwLock::new(None);

/// The user's look (Settings › Appearance, `look` in app.json): a colour
/// scheme for each mode, an accent, and single colours by role.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct Look {
    /// A [`SCHEMES`] name used in dark mode.
    pub dark_theme: Option<String>,
    /// A [`SCHEMES`] name used in light mode.
    pub light_theme: Option<String>,
    /// `#rrggbb` for buttons, focus and selection.
    pub accent: Option<String>,
    /// Role → `#rrggbb` (or `rgb(r, g, b)`), applied last; roles are [`ROLES`].
    pub custom: std::collections::BTreeMap<String, String>,
}

/// A built-in colour scheme. Only its seeds are stored: every surface,
/// line and text colour is worked out from `ground` (its hue and
/// saturation) by [`Scheme::role`], the same way in every scheme.
#[derive(Clone, Copy, Debug)]
pub struct Scheme {
    pub name: &'static str,
    pub dark: bool,
    /// The tint of the surfaces; its lightness is not used.
    pub ground: u32,
    pub accent: u32,
    pub success: u32,
    pub warning: u32,
    pub danger: u32,
    pub info: u32,
}

const fn dark_scheme(name: &'static str, ground: u32, [accent, success, warning, danger, info]: [u32; 5]) -> Scheme {
    Scheme { name, dark: true, ground, accent, success, warning, danger, info }
}

const fn light_scheme(name: &'static str, ground: u32, [accent, success, warning, danger, info]: [u32; 5]) -> Scheme {
    Scheme { name, dark: false, ground, accent, success, warning, danger, info }
}

/// Cosmo's own schemes, six for each mode. Seeds: ground tint, then
/// accent, success, warning, danger, info.
pub const SCHEMES: &[Scheme] = &[
    dark_scheme("midnight", 0x1d2b4c, [0x76a2f4, 0x5fc490, 0xe6b45e, 0xf07a80, 0x6cc3de]),
    dark_scheme("ember", 0x3b2a21, [0xf09250, 0xa3c46e, 0xf0c466, 0xe8655a, 0x86b3c9]),
    dark_scheme("moss", 0x24372b, [0x80c890, 0x95d06e, 0xdcc274, 0xe2806e, 0x70b6c6]),
    dark_scheme("plum", 0x342640, [0xb790f0, 0x7ccaa4, 0xf0bb74, 0xf07c9a, 0x86abf0]),
    dark_scheme("graphite", 0x2b2d31, [0xf2c553, 0x7fcf9c, 0xf0aa5e, 0xff7f7f, 0x8eb6e8]),
    dark_scheme("harbor", 0x1d3a41, [0x4fcac0, 0x83d39a, 0xe9bd6a, 0xf08474, 0x78b8f0]),
    light_scheme("paper", 0xe9e4d9, [0x2d68cc, 0x2c8549, 0xa8640d, 0xc3303a, 0x1d7aa0]),
    light_scheme("glacier", 0xd6e5f0, [0x1a6dba, 0x23825a, 0xa2600c, 0xc02e3d, 0x3a66c8]),
    light_scheme("meadow", 0xdde8d4, [0x387f35, 0x2f7f45, 0x9c6410, 0xbd3434, 0x2a74a0]),
    light_scheme("blush", 0xf1dce2, [0xb43a72, 0x2f8150, 0xa2620e, 0xc22c38, 0x3a6cc0]),
    light_scheme("sand", 0xebdfc7, [0x99581a, 0x4a7f2a, 0x9a6a0a, 0xb83228, 0x2f6e9a]),
    light_scheme("lilac", 0xe3ddf0, [0x6447c2, 0x2d8058, 0xa0620e, 0xc02f4a, 0x2f6dc0]),
];

/// The colour roles a scheme fills and `custom` may override.
pub const ROLES: [&str; 17] = [
    "accent", "canvas", "frame", "sidebar", "raised", "hover", "selected", "border", "border_strong", "text", "text_muted", "text_faint", "terminal", "success", "warning", "danger", "info",
];

/// Lightness of each derived role: (dark mode, light mode). Surfaces step
/// away from the frame towards the reader; text steps the other way.
const LADDER: [(&str, f32, f32); 12] = [
    ("frame", 0.075, 0.930),
    ("sidebar", 0.092, 0.952),
    ("terminal", 0.100, 0.975),
    ("canvas", 0.118, 0.990),
    ("raised", 0.152, 0.962),
    ("hover", 0.168, 0.925),
    ("selected", 0.200, 0.895),
    ("border", 0.205, 0.872),
    ("border_strong", 0.300, 0.775),
    ("text_faint", 0.580, 0.440),
    ("text_muted", 0.750, 0.310),
    ("text", 0.920, 0.130),
];

impl Scheme {
    /// One role's colour (`0xrrggbb`), if it is a role.
    pub fn role(&self, role: &str) -> Option<u32> {
        let seed = match role {
            "accent" => Some(self.accent),
            "success" => Some(self.success),
            "warning" => Some(self.warning),
            "danger" => Some(self.danger),
            "info" => Some(self.info),
            _ => None,
        };
        if seed.is_some() {
            return seed;
        }
        let (_, dark_l, light_l) = LADDER.iter().find(|(r, _, _)| *r == role)?;
        let tint = hex(self.ground);
        let is_text = role.starts_with("text");
        // Text carries only a trace of the tint; surfaces keep more of it,
        // and light surfaces more than dark ones (which turn muddy).
        let s = match (self.dark, is_text) {
            (_, true) => (tint.s * 0.3).min(0.12),
            (true, false) => (tint.s * 0.6).min(0.32),
            (false, false) => tint.s.min(0.40),
        };
        let l = if self.dark { *dark_l } else { *light_l };
        Some(to_u32(Hsla { s, l, a: 1., ..tint }))
    }
}

/// An opaque colour back to `0xrrggbb`.
fn to_u32(c: Hsla) -> u32 {
    let c = c.to_rgb();
    let byte = |x: f32| (x.clamp(0., 1.) * 255.).round() as u32;
    (byte(c.r) << 16) | (byte(c.g) << 8) | byte(c.b)
}

/// Accent presets for Settings › Appearance; the first is Cosmo's own orange
/// (the default, shown as "no accent chosen").
pub const ACCENTS: &[u32] = &[0xff621c, 0x2f6fd0, 0x7552e0, 0xc43f8c, 0xd8493f, 0xc77412, 0x3a8f3c];

/// The scheme names for a mode, in [`SCHEMES`] order.
pub fn named_for(dark_mode: bool) -> Vec<&'static str> {
    SCHEMES.iter().filter(|s| s.dark == dark_mode).map(|s| s.name).collect()
}

/// `#rrggbb`, `rrggbb` or `rgb(r, g, b)` → `0xrrggbb`.
pub fn parse_color(text: &str) -> Option<u32> {
    let text = text.trim();
    if let Some(body) = text.strip_prefix("rgb(").and_then(|r| r.strip_suffix(')')) {
        let mut parts = body.split(',').map(|p| p.trim().parse::<u8>().ok());
        let (r, g, b) = (parts.next()??, parts.next()??, parts.next()??);
        return parts.next().is_none().then_some((u32::from(r) << 16) | (u32::from(g) << 8) | u32::from(b));
    }
    let digits = text.strip_prefix('#').unwrap_or(text);
    (digits.len() == 6 && digits.chars().all(|c| c.is_ascii_hexdigit())).then(|| u32::from_str_radix(digits, 16).ok()).flatten()
}

/// WCAG relative luminance of `0xrrggbb`.
fn luminance(v: u32) -> f32 {
    let lin = |byte: u32| {
        let c = byte as f32 / 255.;
        if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * lin((v >> 16) & 0xff) + 0.7152 * lin((v >> 8) & 0xff) + 0.0722 * lin(v & 0xff)
}

/// WCAG contrast ratio of two colours (1–21); the schemes' tests hold them to it.
#[cfg(test)]
fn contrast(a: u32, b: u32) -> f32 {
    let (x, y) = (luminance(a) + 0.05, luminance(b) + 0.05);
    x.max(y) / x.min(y)
}

/// The base palette with the user's look on top: first the scheme chosen
/// for this palette's mode (a scheme of the other mode is skipped: its text
/// would not read), then the accent, then `custom`, role by role.
pub fn apply_look(base: Pal, look: &Look) -> Pal {
    let wanted = if base.dark { &look.dark_theme } else { &look.light_theme };
    let scheme = wanted.as_deref().and_then(|n| SCHEMES.iter().find(|s| s.name == n)).filter(|s| s.dark == base.dark);
    let mut roles: std::collections::HashMap<&'static str, u32> = std::collections::HashMap::new();
    if let Some(s) = scheme {
        roles.extend(ROLES.iter().filter_map(|r| s.role(r).map(|v| (*r, v))));
    }
    if let Some(v) = look.accent.as_deref().and_then(parse_color) {
        roles.insert("accent", v);
    }
    for (key, value) in &look.custom {
        if let (Some(role), Some(v)) = (ROLES.iter().find(|r| **r == key.as_str()), parse_color(value)) {
            roles.insert(role, v);
        }
    }
    paint(base, &roles)
}

/// Puts role colours into the palette fields that show them.
fn paint(mut p: Pal, roles: &std::collections::HashMap<&'static str, u32>) -> Pal {
    let get = |r: &str| roles.get(r).copied();
    if let Some(v) = get("accent") {
        let a = hex(v);
        p.accent = a;
        p.accent_text = a;
        p.st_run = a;
        p.accent_hover = Hsla { l: (a.l + if p.dark { 0.07 } else { -0.07 }).clamp(0., 1.), ..a };
        p.accent_fg = if luminance(v) > 0.36 { hex(0x10161a) } else { hex(0xffffff) };
        p.accent_soft = alpha(a, if p.dark { 0.16 } else { 0.11 });
        p.st_run_track = alpha(a, 0.2);
        p.focus = alpha(a, 0.3);
        p.seg_on_ring = alpha(a, 0.35);
    }
    let set = |fields: &mut [&mut Hsla], r: &str| {
        if let Some(v) = get(r) {
            for f in fields.iter_mut() {
                **f = hex(v);
            }
        }
    };
    set(&mut [&mut p.backdrop], "frame");
    set(&mut [&mut p.bg_side], "frame");
    set(&mut [&mut p.bg_side], "sidebar");
    set(&mut [&mut p.sheet, &mut p.card, &mut p.lift, &mut p.bg, &mut p.panel, &mut p.seg_on], "canvas");
    set(&mut [&mut p.raised, &mut p.bg_sunk, &mut p.bubble], "raised");
    set(&mut [&mut p.hover], "hover");
    set(&mut [&mut p.active, &mut p.sel], "selected");
    set(&mut [&mut p.line, &mut p.card_line, &mut p.sheet_line, &mut p.border], "border");
    set(&mut [&mut p.line_strong, &mut p.fg4], "border_strong");
    set(&mut [&mut p.fg, &mut p.t_fg], "text");
    set(&mut [&mut p.fg2, &mut p.muted], "text_muted");
    set(&mut [&mut p.fg3, &mut p.faint, &mut p.t_dim, &mut p.st_idle], "text_faint");
    set(&mut [&mut p.term_bg], "terminal");
    set(&mut [&mut p.st_done, &mut p.ok, &mut p.add, &mut p.t_green], "success");
    set(&mut [&mut p.st_wait, &mut p.st_wait_text, &mut p.warn, &mut p.t_orange], "warning");
    set(&mut [&mut p.st_err, &mut p.del, &mut p.t_red], "danger");
    set(&mut [&mut p.t_blue], "info");
    let wash = if p.dark { (0.14, 0.26) } else { (0.10, 0.20) };
    if let Some(v) = get("success") {
        p.add_bg = alpha(hex(v), wash.0);
        p.add_bg_strong = alpha(hex(v), wash.1);
    }
    if let Some(v) = get("warning") {
        p.st_wait_soft = alpha(hex(v), wash.0);
    }
    if let Some(v) = get("danger") {
        p.st_err_soft = alpha(hex(v), wash.0 * 0.8);
        p.del_bg = alpha(hex(v), wash.0);
        p.del_bg_strong = alpha(hex(v), wash.1);
    }
    p
}

/// Use a look from now on (both modes are worked out once here). The look
/// it replaces is kept for the next [`apply`], which fades from it.
pub fn set_look(look: &Look) {
    bump_revision();
    let new = (apply_look(dark(), look), apply_look(light(), look));
    if let Ok(mut l) = LOOKED.write() {
        if let Some(old) = *l
            && !(same_colours(&old.0, &new.0) && same_colours(&old.1, &new.1))
            && let Ok(mut before) = LOOK_BEFORE.lock()
        {
            before.get_or_insert(old);
        }
        *l = Some(new);
    }
}

/// The look before the last [`set_look`], until [`apply`] fades from it.
static LOOK_BEFORE: std::sync::Mutex<Option<(Pal, Pal)>> = std::sync::Mutex::new(None);

/// Whether two palettes look alike (the colours a theme change shows most).
fn same_colours(a: &Pal, b: &Pal) -> bool {
    a.sheet == b.sheet && a.fg == b.fg && a.accent == b.accent && a.backdrop == b.backdrop && a.bg_side == b.bg_side && a.raised == b.raised
}


pub fn light() -> Pal {
    let accent = hex(0xbb4000);
    let fg2 = hex(0x524f4c);
    let fg3 = hex(0x6d6863);
    let line = hex(0xe7e5e2);
    let st_wait_text = hex(0xa24f05);
    let st_done = hex(0x2e8b4e);
    let st_err = hex(0xc42b36);
    let t_blue = hex(0x0b62c7);
    Pal {
        backdrop: hex(0xf4f3f1),
        sheet: hex(0xffffff),
        sheet_line: hex(0xe7e5e2),
        lift: hex(0xffffff),
        card: hex(0xffffff),
        card_line: hex(0xe7e5e2),
        bubble: hex(0xf3f1ed),
        term_bg: hex(0xfaf9f7),
        bg_side: hex(0xf8f7f5),
        bg_sunk: hex(0xf3f2ef),
        raised: hex(0xffffff),
        hover: hexa(0x111111, 0.045),
        active: hexa(0x111111, 0.075),
        sel: hex(0xffebdf),
        scrim: hexa(0x111111, 0.28),
        line,
        line_strong: hex(0xd9d6d1),
        fg: hex(0x111111),
        fg2,
        fg3,
        fg4: hex(0xa19e9a),
        accent,
        accent_hover: hex(0x9b3400),
        accent_fg: hex(0xffffff),
        accent_text: hex(0xa43800),
        accent_soft: alpha(accent, 0.10),
        focus: alpha(accent, 0.35),
        st_run: accent,
        st_run_track: alpha(accent, 0.2),
        st_wait: hex(0xc2620a),
        st_wait_text,
        st_wait_soft: hexa(0xd97706, 0.12),
        st_done,
        st_idle: hex(0xa3aab1),
        st_err,
        st_err_soft: hexa(0xcf2f3a, 0.09),
        count_bg: hex(0xb45309),
        count_fg: hex(0xffffff),
        add: hex(0x17733a),
        add_bg: hex(0xe8f5eb),
        add_bg_strong: hex(0xcdebd5),
        del: st_err,
        del_bg: hex(0xfcebec),
        del_bg_strong: hex(0xf6cfd2),
        t_fg: hex(0x1d2125),
        t_dim: hex(0x6a727b),
        t_green: hex(0x17733a),
        t_red: hex(0xc42b36),
        t_orange: hex(0xb44d27),
        t_blue,
        t_teal: hex(0x0c7a73),
        t_violet: hex(0x7a4fc2),
        lanes: [hex(0xbb4000), hex(0x6d5bd0), hex(0x2f7fd1), hex(0xc2457a)],
        seg_on: hex(0xffffff),
        seg_on_ring: hex(0xd9d6d1),
        shadow_ink: hex(0x111111),
        bg: hex(0xffffff),
        panel: hex(0xffffff),
        border: line,
        muted: fg2,
        faint: fg3,
        ok: st_done,
        warn: st_wait_text,
        dark: false,
    }
}

pub fn dark() -> Pal {
    let accent = hex(0xff621c);
    let fg2 = hex(0xbdbbb7);
    let fg3 = hex(0x989693);
    let line = hex(0x292929);
    let st_wait_text = hex(0xf3b45c);
    let st_done = hex(0x4cb36b);
    let st_err = hex(0xf06b6b);
    let t_blue = hex(0x6fb3ff);
    Pal {
        backdrop: hex(0x090909),
        sheet: hex(0x141414),
        sheet_line: hex(0x292929),
        lift: hex(0x1e1e1e),
        card: hex(0x1b1b1b),
        card_line: hex(0x303030),
        bubble: hex(0x232323),
        term_bg: hex(0x101010),
        bg_side: hex(0x0c0c0c),
        bg_sunk: hex(0x0a0a0a),
        raised: hex(0x1d1d1d),
        hover: hexa(0xffffff, 0.045),
        active: hexa(0xffffff, 0.075),
        sel: alpha(accent, 0.13),
        scrim: hexa(0x000000, 0.52),
        line,
        line_strong: hex(0x383838),
        fg: hex(0xf7f4ed),
        fg2,
        fg3,
        fg4: hex(0x696865),
        accent,
        accent_hover: hex(0xff803f),
        accent_fg: hex(0x110e0c),
        accent_text: hex(0xff894f),
        accent_soft: alpha(accent, 0.14),
        focus: alpha(accent, 0.4),
        st_run: accent,
        st_run_track: alpha(accent, 0.14),
        st_wait: hex(0xf0a33a),
        st_wait_text,
        st_wait_soft: hexa(0xf0a33a, 0.13),
        st_done,
        st_idle: hex(0x5f6770),
        st_err,
        st_err_soft: hexa(0xf06b6b, 0.12),
        count_bg: hex(0xf0a33a),
        count_fg: hex(0x2a1a05),
        add: hex(0x5cc97a),
        add_bg: hexa(0x4cb36b, 0.12),
        add_bg_strong: hexa(0x4cb36b, 0.26),
        del: hex(0xf37b7b),
        del_bg: hexa(0xf06b6b, 0.11),
        del_bg_strong: hexa(0xf06b6b, 0.25),
        t_fg: hex(0xd9dde2),
        t_dim: hex(0x838b94),
        t_green: hex(0x63c983),
        t_red: hex(0xf27e7e),
        t_orange: hex(0xe38a62),
        t_blue,
        t_teal: hex(0x4fc7bc),
        t_violet: hex(0xb49cf2),
        lanes: [hex(0xff621c), hex(0x9d8cf0), hex(0x63a8f0), hex(0xe27aa6)],
        seg_on: hex(0x292929),
        seg_on_ring: hex(0x3a3a3a),
        shadow_ink: hex(0x000000),
        bg: hex(0x141414),
        panel: hex(0x1b1b1b),
        border: line,
        muted: fg2,
        faint: fg3,
        ok: st_done,
        warn: st_wait_text,
        dark: true,
    }
}

fn shadow(color: Hsla, y: f32, blur: f32, spread: f32) -> BoxShadow {
    BoxShadow { color, offset: point(px(0.), px(y)), blur_radius: px(blur), spread_radius: px(spread), inset: false }
}

impl Pal {
    /// The inset content sheet: hairline ring + soft drop.
    pub fn sheet_shadow(&self) -> Vec<BoxShadow> {
        if self.dark {
            vec![shadow(alpha(self.shadow_ink, 0.6), 8., 24., -8.), shadow(self.sheet_line, 0., 0., 1.)]
        } else {
            vec![shadow(alpha(self.shadow_ink, 0.05), 1., 2., 0.), shadow(alpha(self.shadow_ink, 0.08), 4., 16., -6.), shadow(self.sheet_line, 0., 0., 1.)]
        }
    }

    /// A selected sidebar item, lifted to the sheet colour.
    pub fn lift_shadow(&self) -> Vec<BoxShadow> {
        if self.dark {
            vec![shadow(hexa(0xffffff, 0.06), 0., 0., 1.)]
        } else {
            vec![shadow(alpha(self.shadow_ink, 0.06), 1., 2., 0.), shadow(alpha(self.shadow_ink, 0.06), 0., 0., 1.)]
        }
    }

    /// Cards in the chat: hairline ring + a whisper of depth.
    pub fn card_shadow(&self) -> Vec<BoxShadow> {
        let drop = if self.dark { alpha(self.shadow_ink, 0.3) } else { alpha(self.shadow_ink, 0.04) };
        vec![shadow(drop, 1., 2., 0.), shadow(self.card_line, 0., 0., 1.)]
    }

    /// Popovers, menus, toasts, floating bars.
    pub fn pop_shadow(&self) -> Vec<BoxShadow> {
        if self.dark {
            vec![shadow(alpha(self.shadow_ink, 0.6), 14., 36., -6.), shadow(hexa(0xffffff, 0.06), 0., 0., 1.)]
        } else {
            vec![shadow(alpha(self.shadow_ink, 0.16), 12., 32., -6.), shadow(alpha(self.shadow_ink, 0.06), 1., 2., 0.), shadow(alpha(self.shadow_ink, 0.05), 0., 0., 1.)]
        }
    }

    /// Modals and the drawer.
    pub fn modal_shadow(&self) -> Vec<BoxShadow> {
        if self.dark {
            vec![shadow(alpha(self.shadow_ink, 0.75), 28., 72., -12.), shadow(hexa(0xffffff, 0.07), 0., 0., 1.)]
        } else {
            vec![shadow(alpha(self.shadow_ink, 0.28), 24., 64., -12.), shadow(alpha(self.shadow_ink, 0.06), 2., 6., 0.)]
        }
    }

    /// The floating composer.
    pub fn composer_shadow(&self) -> Vec<BoxShadow> {
        if self.dark {
            vec![shadow(alpha(self.shadow_ink, 0.6), 8., 24., -10.), shadow(self.card_line, 0., 0., 1.)]
        } else {
            vec![shadow(alpha(self.shadow_ink, 0.12), 4., 16., -8.), shadow(self.card_line, 0., 0., 1.)]
        }
    }

    /// A 1 px ring (controls draw their border as a ring, so sizes stay exact).
    pub fn ring(&self, color: Hsla) -> Vec<BoxShadow> {
        vec![shadow(color, 0., 0., 1.)]
    }

    /// Input focus: accent edge plus a 3 px soft ring.
    pub fn focus_ring(&self) -> Vec<BoxShadow> {
        vec![shadow(self.focus, 0., 0., 3.), shadow(self.accent, 0., 0., 1.)]
    }
}

pub fn mode_for(pref: ThemePref, cx: &App) -> ThemeMode {
    match pref {
        ThemePref::Light => ThemeMode::Light,
        ThemePref::Dark => ThemeMode::Dark,
        ThemePref::System => match cx.window_appearance() {
            WindowAppearance::Dark | WindowAppearance::VibrantDark => ThemeMode::Dark,
            _ => ThemeMode::Light,
        },
    }
}

pub fn apply(pref: ThemePref, window: Option<&mut Window>, cx: &mut App) {
    let mode = mode_for(pref, cx);
    // In a window, a change of colours fades (not at start, where nothing
    // changes, and not with Reduce motion).
    // A new look (a named theme, the accent) is already in place: the fade
    // starts from the one before it, in the mode on screen.
    let before = LOOK_BEFORE.lock().ok().and_then(|mut b| b.take());
    let from = (window.is_some() && cx.has_global::<Theme>() && !cx.reduce_motion()).then(|| match before {
        Some((d, l)) => see_through(if cx.theme().is_dark() { d } else { l }),
        None => pal(cx),
    });
    Theme::change(mode, window, cx);
    // Terminals follow: new ones start in this theme, live ones switch now.
    cosmo_core::term::set_theme(&crate::ui::terminal::theme_for(mode.is_dark()));
    let p = looked(mode.is_dark());
    if let Some(from) = from
        && !same_colours(&from, &see_through(p))
        && let Ok(mut fade) = FADE.lock()
    {
        *fade = Some(Fade { from, start: std::time::Instant::now() });
    }
    set_component_colors(&p, cx);
    if fading() {
        sync_component_theme(cx);
    }
}

/// During a fade, the component theme (text fields, buttons, menus) takes
/// the colours in between too; called once per frame by the window.
pub fn sync_component_theme(cx: &mut App) {
    let p = pal(cx);
    set_component_colors(&p, cx);
}

fn set_component_colors(p: &Pal, cx: &mut App) {
    bump_revision();
    set_base_tokens(p, cx);
    Theme::update(cx, |t| {
        t.font_family = crate::fonts::UI.into();
        t.mono_font_family = crate::fonts::MONO.into();
        t.font_size = px(13.);
        t.mono_font_size = px(12.);
        t.radius = px(6.);
        t.radius_lg = px(8.);
        t.background = p.sheet;
        t.foreground = p.fg;
        t.border = p.line;
        t.input = p.line_strong;
        t.muted = p.bg_sunk;
        t.muted_foreground = p.fg3;
        t.popover = p.raised;
        t.popover_foreground = p.fg;
        t.primary = p.accent;
        t.primary_hover = p.accent_hover;
        t.primary_active = p.accent_hover;
        t.primary_foreground = p.accent_fg;
        t.button_primary = p.accent;
        t.button_primary_hover = p.accent_hover;
        t.button_primary_active = p.accent_hover;
        t.button_primary_foreground = p.accent_fg;
        t.ring = p.accent;
        t.caret = p.accent;
        t.selection = alpha(p.accent, 0.28);
        t.switch = p.line_strong;
        t.secondary = p.bg_sunk;
        t.secondary_hover = p.hover;
        t.secondary_active = p.active;
        t.secondary_foreground = p.fg;
        t.accent = p.hover;
        t.accent_foreground = p.fg;
        t.list_active = p.sel;
        t.list_hover = p.hover;
        t.danger = p.st_err;
        t.danger_foreground = hex(0xffffff);
    });
}


/// The base layer's semantic tokens (what UI scripts' built-in controls and
/// `cx.theme()` use) follow the palette.
fn set_base_tokens(p: &Pal, cx: &mut App) {
    let theme = gpui_kit::base::Theme::global_mut(cx);
    theme.appearance = if p.dark { gpui_kit::base::ThemeAppearance::Dark } else { gpui_kit::base::ThemeAppearance::Light };
    let c = &mut theme.tokens.colors;
    c.background = p.sheet;
    c.foreground = p.fg;
    c.surface = p.raised;
    c.surface_foreground = p.fg;
    c.primary = p.accent;
    c.primary_foreground = p.accent_fg;
    c.secondary = p.bg_sunk;
    c.secondary_foreground = p.fg;
    c.muted = p.bg_sunk;
    c.muted_foreground = p.fg3;
    c.accent = p.hover;
    c.accent_foreground = p.fg;
    c.destructive = p.st_err;
    c.destructive_foreground = hex(0xffffff);
    c.border = p.line;
    c.input = p.line_strong;
    c.ring = p.accent;
    c.selection = alpha(p.accent, 0.28);
}

#[cfg(test)]
mod look_tests {
    // Not `super::*`: GPUI's `test` macro would shadow Rust's `#[test]`.
    use super::{ACCENTS, Look, ROLES, SCHEMES, apply_look, contrast, dark, hex, light, named_for, parse_color};

    fn look(dark_theme: Option<&str>, light_theme: Option<&str>, accent: Option<&str>, custom: &[(&str, &str)]) -> Look {
        Look {
            dark_theme: dark_theme.map(str::to_string),
            light_theme: light_theme.map(str::to_string),
            accent: accent.map(str::to_string),
            custom: custom.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        }
    }

    #[test]
    fn colours_parse_in_three_spellings() {
        assert_eq!(parse_color("#2D68cc"), Some(0x2d68cc));
        assert_eq!(parse_color(" 2d68cc "), Some(0x2d68cc));
        assert_eq!(parse_color("rgb(1, 2, 3)"), Some(0x010203));
        for bad in ["blue", "#12345", "#1234567", "rgb(1,2)", "rgb(1,2,3,4)", "rgb(256,0,0)", "#gg0000", ""] {
            assert_eq!(parse_color(bad), None, "{bad}");
        }
    }

    #[test]
    fn each_mode_lists_its_own_schemes() {
        let (d, l) = (named_for(true), named_for(false));
        assert!(d.contains(&"midnight") && !d.contains(&"paper"));
        assert!(l.contains(&"paper") && !l.contains(&"midnight"));
        assert_eq!(d.len() + l.len(), SCHEMES.len());
        let mut names: Vec<_> = SCHEMES.iter().map(|s| s.name).collect();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), SCHEMES.len(), "scheme names are unique");
    }

    #[test]
    fn default_brand_colours_are_readable() {
        for (p, accent, ink, text, sheet) in [
            (dark(), ACCENTS[0], 0x110e0c, 0xff894f, 0x141414),
            (light(), 0xbb4000, 0xffffff, 0xa43800, 0xffffff),
        ] {
            assert_eq!((p.accent, p.accent_fg), (hex(accent), hex(ink)));
            assert_eq!((p.accent_text, p.sheet), (hex(text), hex(sheet)));
            assert_eq!(p.st_run, p.accent);
            assert!(contrast(accent, ink) >= 4.5);
            assert!(contrast(text, sheet) >= 4.5);
        }
    }

    #[test]
    fn every_scheme_reads_well() {
        for s in SCHEMES {
            let role = |r: &str| s.role(r).unwrap();
            assert!(ROLES.iter().all(|r| s.role(r).is_some()), "{} fills every role", s.name);
            let canvas = role("canvas");
            assert!(contrast(role("text"), canvas) >= 7.0, "{}: text", s.name);
            assert!(contrast(role("text_muted"), canvas) >= 4.5, "{}: muted text", s.name);
            assert!(contrast(role("text_faint"), canvas) >= 3.0, "{}: faint text", s.name);
            for state in ["accent", "success", "warning", "danger", "info"] {
                assert!(contrast(role(state), canvas) >= 3.0, "{}: {state} on canvas", s.name);
            }
            // The canvas is the mode's own (dark schemes are dark).
            assert_eq!(contrast(canvas, 0x000000) < contrast(canvas, 0xffffff), s.dark, "{}", s.name);
        }
        assert_eq!(ACCENTS[0], 0xff621c, "Cosmo's orange is the default accent");
    }

    #[test]
    fn scheme_then_accent_then_custom_colours() {
        let l = look(Some("midnight"), Some("paper"), Some("#336699"), &[("danger", "#ff0000"), ("canvas", "rgb(10, 20, 30)"), ("nonsense", "#123456"), ("text", "not a colour")]);
        let midnight = SCHEMES.iter().find(|s| s.name == "midnight").unwrap();
        let d = apply_look(dark(), &l);
        assert_eq!(d.accent, hex(0x336699));
        assert_eq!((d.st_err, d.del), (hex(0xff0000), hex(0xff0000)));
        assert_eq!(d.sheet, hex(0x0a141e));
        assert_eq!(d.fg, hex(midnight.role("text").unwrap()), "a bad override keeps the scheme's colour");
        assert_eq!(d.st_done, hex(midnight.success));
        let paper = SCHEMES.iter().find(|s| s.name == "paper").unwrap();
        let p = apply_look(light(), &l);
        assert_eq!(p.bg_side, hex(paper.role("sidebar").unwrap()));
        assert_eq!(p.accent_fg, hex(0xffffff), "white on a dark accent");
    }

    #[test]
    fn a_scheme_of_the_other_mode_is_ignored() {
        let l = look(Some("paper"), Some("midnight"), None, &[("warning", "#aa5500")]);
        let d = apply_look(dark(), &l);
        assert_eq!((d.sheet, d.fg), (dark().sheet, dark().fg));
        assert_eq!(d.st_wait, hex(0xaa5500));
        let p = apply_look(light(), &l);
        assert_eq!((p.sheet, p.fg), (light().sheet, light().fg));
        // An unknown name is the default palette, too.
        assert_eq!(apply_look(light(), &look(None, Some("no-such"), None, &[])).sheet, light().sheet);
    }
}

#[cfg(test)]
mod fade_tests {
    use super::{dark, hex, light, mix, mix_pal};

    #[test]
    fn a_fade_runs_from_the_old_colours_to_the_new_ones() {
        let (a, b) = (dark(), light());
        let start = mix_pal(&a, &b, 0.);
        let end = mix_pal(&a, &b, 1.);
        assert_eq!((start.sheet.to_rgb(), start.fg.to_rgb(), start.lanes[2].to_rgb()), (a.sheet.to_rgb(), a.fg.to_rgb(), a.lanes[2].to_rgb()));
        let close = |x: gpui_kit::Hsla, y: gpui_kit::Hsla| {
            let (x, y) = (x.to_rgb(), y.to_rgb());
            (x.r - y.r).abs() < 1e-4 && (x.g - y.g).abs() < 1e-4 && (x.b - y.b).abs() < 1e-4 && (x.a - y.a).abs() < 1e-4
        };
        assert!(close(end.sheet, b.sheet) && close(end.fg, b.fg) && close(end.accent, b.accent) && close(end.lanes[2], b.lanes[2]));
        // The mode is the new one all the way (code that branches on it does not flip midway).
        assert!(!mix_pal(&a, &b, 0.3).dark);
        // Half way between black and white is mid grey, not a stray hue.
        let mid = mix(hex(0x000000), hex(0xffffff), 0.5).to_rgb();
        assert!((mid.r - 0.5).abs() < 0.01 && (mid.g - 0.5).abs() < 0.01 && (mid.b - 0.5).abs() < 0.01);
    }
}
