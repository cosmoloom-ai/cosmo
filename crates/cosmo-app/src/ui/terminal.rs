//! The agent terminal: draws Ghostty's frame (`cosmo_core::vt`) cell by cell
//! on a GPUI canvas and sends the user's keys, IME text, mouse, pastes and
//! focus to the agent in the encodings the agent asked for.
//!
//! - Cell size comes from the real font (advance of `m`, ascent + descent)
//!   and Settings › Terminal (family, size, line height, zoom); the grid
//!   follows the element's size (the PTY is resized with it).
//! - Mouse: drag selects (double-click word, triple-click line, Shift+click
//!   extends; Ghostty's own gesture logic), dragging past the top or bottom
//!   scrolls the history along (autoscroll); the wheel scrolls the
//!   scrollback (times the scroll speed setting); when the program tracks
//!   the mouse, events go to it (Shift overrides). The scrollbar's thumb
//!   drags and its track pages.
//! - Copy: Ctrl+Shift+C / Ctrl+Insert (Cmd+C), or Ctrl+C with a selection;
//!   a finished mouse selection is copied too (copy on select, a
//!   setting) with a "Copied" notice; Ctrl+Shift+A (Cmd+A) selects all
//!   (keys). On Linux a selection is also the primary selection, and
//!   a middle-click pastes it (Windows: the clipboard).
//!   Programs may set the clipboard with OSC 52 (a setting).
//! - Paste: Ctrl+Shift+V / Shift+Insert (Cmd+V); bracketed when the program
//!   asked. Ctrl+V pastes text too, but with only an image on the clipboard
//!   it goes to the program as the key, so an agent reads the image itself.
//!   Copied or dropped files are typed in as
//!   quoted paths; images among them are kept as chips.
//! - Right-click opens the terminal menu (Copy, Send to Agent / Crew with a
//!   selection, Paste, Select All, Find, Copy Context, Clear, Reset
//!   Terminal; pane items in a shell pane); a program that tracks the mouse
//!   gets right-clicks when the pane is set to send them ("Send
//!   right-clicks to pane").
//! - Find (Ctrl+Shift+F, Cmd+F on macOS): a bar over the
//!   terminal searches the screen and its history (Ghostty's search), Enter
//!   and Shift+Enter step through the matches, all highlighted; Esc closes.
//! - Links: Ctrl+click (Cmd+click on macOS) opens a URL,
//!   an OSC 8 link or a file path (`src/main.rs:42` opens in Cosmo's code
//!   viewer at that line); holding the key underlines it. A plain click on a
//!   link shows Open / Copy (link actions, a setting). Web links open in
//!   Cosmo's browser pane with Shift held too, or always with the setting
//!   "Open web links in Cosmo".
//! - Copy mode (Ctrl+Shift+Space): a keyboard cursor over the
//!   history with vi motions (`cosmo_core::copy_mode`), v / V select, y or
//!   Enter copies, / and ? find, n / N step, q or Esc leaves.
//! - Text zoom (app zoom keys): Ctrl/Cmd + `=` / `-` / `0`.
//! - Typing goes through the platform input handler, so IMEs compose in
//!   place (the preedit shows at the cursor, the candidate window sits there).
//! - Inline images (Kitty graphics; Sixel and iTerm2
//!   images, which `cosmo_core::inline_images` turns into Kitty ones): drawn
//!   at their cells below the backgrounds, below the text or above it by
//!   their z-index, scrolling with the text, sharp on HiDPI (the emulator's
//!   cells are in device pixels, as in Ghostty); each image, frame and crop
//!   is uploaded once and released when it leaves the screen.

use crate::i18n::{t, tf};
use crate::theme::pal;
use crate::ui::{FluentBuilder, ico, menu_at, menu_row, menu_sep, text_field};
use cosmo_core::copy_mode::{self, Pos};
use cosmo_core::links::{self, Target};
use cosmo_core::term::TermSession;
use cosmo_core::term_settings::{self, CursorStyle as CursorSetting, TerminalSettings};
use cosmo_core::vt::{self, CursorShape, Frame, ImageLayer, LinkHit, Mods, MouseAction, MouseButton as VtButton, SelectStep, Spans, Theme, Underline};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
use std::cell::{Cell as StdCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

const PAD: f32 = 12.0;
const BLINK: Duration = Duration::from_millis(530);
/// The scrollbar's grab area at the grid's right edge.
const SCROLLBAR_W: f32 = 12.0;
/// How long the "Copied" notice shows (clipboard toast).
const COPIED_FOR: Duration = Duration::from_millis(1200);
/// Copy Context: the recent transcript, bounded.
const CONTEXT_LINES: usize = 400;
/// How often a view looks for new output: every frame while its terminal
/// is focused or busy, less often the longer it stays quiet (a hidden or
/// idle terminal costs next to nothing), at most this rarely.
const POLL_FAST: Duration = Duration::from_millis(16);
const POLL_SLOW: Duration = Duration::from_millis(250);
/// Quiet looks (about a second's worth) before slowing down.
const POLL_QUIET: u32 = 60;

/// The bundled Nerd Font symbols come first, as in Ghostty, so icons never
/// fall to a system font's look-alike (or a box). Windows' DirectWrite only
/// falls back to installed fonts, so Nerd Font icons are also drawn from the
/// bundled font directly (`nerd_icon`).
const FALLBACKS: &[&str] = &[
    crate::fonts::SYMBOLS,
    crate::fonts::MONO,
    "Cascadia Mono",
    "Consolas",
    "Menlo",
    "SF Mono",
    "DejaVu Sans Mono",
    "Noto Sans Mono",
    "Segoe UI Symbol",
    "Segoe UI Emoji",
    "Apple Color Emoji",
    "Noto Color Emoji",
];

/// The terminal's colours: the theme chosen in Settings › Terminal, else
/// the app theme's (light terminal in light mode): the design's `term-bg`,
/// text and ANSI palette.
pub fn theme_for(dark: bool) -> Theme {
    let mut t = app_theme(dark);
    if let Some(named) = term_settings::chosen_theme() {
        apply_named(&mut t, &named);
    }
    t
}

/// The terminal colours of the app's own palette, without a terminal theme
/// chosen in Settings › Terminal.
fn app_theme(dark: bool) -> Theme {
    // The app's palette as the user styled it (its look and accent).
    let p = crate::theme::looked(dark);
    let c = |h: Hsla| {
        let r = h.to_rgb();
        vt::Rgb((r.r * 255.).round() as u8, (r.g * 255.).round() as u8, (r.b * 255.).round() as u8)
    };
    let mut t = if dark { Theme::dark() } else { Theme::light() };
    t.bg = c(p.term_bg);
    t.fg = c(p.t_fg);
    t.cursor = c(p.accent);
    t.selection_bg = c(p.term_bg.blend(crate::theme::alpha(p.accent, 0.28)));
    // Normal colours from the design; brights keep the core palette.
    t.palette16[1] = c(p.t_red);
    t.palette16[2] = c(p.t_green);
    t.palette16[3] = c(p.t_orange);
    t.palette16[4] = c(p.t_blue);
    t.palette16[5] = c(p.t_violet);
    t.palette16[6] = c(p.t_teal);
    t.palette16[8] = c(p.t_dim);
    t
}

/// A library or imported theme over the app's (missing colours keep the
/// app's).
fn apply_named(t: &mut Theme, named: &cosmo_core::term_themes::NamedTheme) {
    let rgb = |hex: &str| cosmo_core::term_themes::NamedTheme::rgb(hex).map(|(r, g, b)| vt::Rgb(r, g, b));
    if let Some(c) = rgb(&named.bg) {
        t.bg = c;
    }
    if let Some(c) = rgb(&named.fg) {
        t.fg = c;
    }
    if let Some(c) = rgb(&named.cursor) {
        t.cursor = c;
    }
    match rgb(&named.selection) {
        Some(c) => t.selection_bg = c,
        None => {
            let (b, f) = (t.bg, t.fg);
            t.selection_bg = vt::Rgb(((b.0 as u16 * 3 + f.0 as u16) / 4) as u8, ((b.1 as u16 * 3 + f.1 as u16) / 4) as u8, ((b.2 as u16 * 3 + f.2 as u16) / 4) as u8);
        }
    }
    for (i, hex) in named.palette.iter().enumerate().take(16) {
        if let Some(c) = rgb(hex) {
            t.palette16[i] = c;
        }
    }
}

fn color(c: vt::Rgb) -> Hsla {
    rgb(((c.0 as u32) << 16) | ((c.1 as u32) << 8) | c.2 as u32).into()
}

actions!(terminal_view, [FindInTerminal, ToggleCopyMode]);

/// The terminal's own keys that would otherwise be global ones (Search in
/// files is Ctrl+Shift+F elsewhere): find, copy mode.
pub fn bind_keys(cx: &mut App) {
    let c = Some("Terminal");
    cx.bind_keys([
        KeyBinding::new(if cfg!(target_os = "macos") { "cmd-f" } else { "ctrl-shift-f" }, FindInTerminal, c),
        KeyBinding::new("ctrl-shift-space", ToggleCopyMode, c),
    ]);
}

/// Opens a file in Cosmo's code viewer (set by the app): a path and the
/// line a link named. Without it, files open in the system's app.
#[derive(Clone)]
pub struct FileOpener(pub Rc<OpenFile>);

/// How [`FileOpener`] opens a path at a line.
pub type OpenFile = dyn Fn(&Path, Option<u32>, &mut Window, &mut App);

impl Global for FileOpener {}

/// Task and session ids in terminal text (clickable task ids): set
/// by the app, which knows the ids and opens their sessions.
#[derive(Clone)]
pub struct SessionLinks {
    pub known: Rc<KnownId>,
    pub open: Rc<OpenId>,
}

/// Whether the app knows an id (it has a session to open).
pub type KnownId = dyn Fn(&str, &App) -> bool;
/// Open an id's session.
pub type OpenId = dyn Fn(&str, &mut Window, &mut App);

impl Global for SessionLinks {}

/// Open `path` (at `line`) in the app's code viewer, else the system's.
pub fn open_file(path: &Path, line: Option<u32>, window: &mut Window, cx: &mut App) {
    match cx.try_global::<FileOpener>().cloned() {
        Some(open) => (open.0)(path, line, window, cx),
        None => crate::ui::system::open(path, cx),
    }
}

/// A pane item of the terminal menu, for the place that owns the pane.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaneAction {
    SplitRight,
    SplitDown,
    Rename,
    Zoom,
    Equalize,
    LastPane,
    EditScrollback,
    Close,
}

pub enum TerminalEvent {
    Pane(PaneAction),
    /// What an owner shows of the view (the image chips) changed. Output
    /// alone never says this: an owner that redrew on every change of the
    /// view would redraw with every frame of output.
    Changed,
}

impl EventEmitter<TerminalEvent> for TerminalView {}

thread_local! {
    /// Terminal views scripts may place, by key (see [`put`]).
    static PLACED: std::cell::RefCell<HashMap<String, WeakEntity<TerminalView>>> = std::cell::RefCell::new(HashMap::new());
}

/// Make terminal `view` placeable by scripts under `key` (the `terminal`
/// native: `Native.new(id, { kind: "terminal", key })`). The owner keeps the
/// view alive; a dropped one is skipped.
pub fn put(key: impl Into<String>, view: &Entity<TerminalView>) {
    PLACED.with(|m| {
        let mut m = m.borrow_mut();
        if m.len() > 64 {
            m.retain(|_, v| v.upgrade().is_some());
        }
        m.insert(key.into(), view.downgrade());
    });
}

struct NativeRegistered;
impl Global for NativeRegistered {}

/// The `terminal` native, shared by every surface that shows a terminal:
/// the view registered under `key` ([`put`]), filling its box. Painting,
/// keys, the find bar, copy mode, menus and inline images are the view's own.
/// Props: `key`; `pad` (inner padding, px) and `bg` (`true`: the terminal's
/// background colour around the grid).
pub fn register_native(cx: &mut App) {
    if cx.has_global::<NativeRegistered>() {
        return;
    }
    cx.set_global(NativeRegistered);
    crate::jsui::bridge::native(cx, "terminal", |p, _, _, cx| {
        let key = p.get("key").and_then(|v| v.as_str()).unwrap_or_default().to_string();
        let Some(view) = PLACED.with(|m| m.borrow().get(&key).and_then(|v| v.upgrade())) else { return Empty.into_any_element() };
        let pad = p.get("pad").and_then(|v| v.as_number()).unwrap_or(0.) as f32;
        let bg = p.get("bg").and_then(|v| v.as_bool()).unwrap_or(false);
        div().size_full().min_w_0().min_h_0().flex().p(px(pad)).when(bg, |d| d.bg(pal(cx).term_bg)).child(view).into_any_element()
    });
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Metrics {
    cell_w: Pixels,
    cell_h: Pixels,
}

/// Where the grid was laid out last, and its metrics: what mouse positions
/// and the IME candidate window are measured against.
#[derive(Clone, Copy, Debug)]
struct Grid {
    bounds: Bounds<Pixels>,
    m: Metrics,
    /// Device pixels per view pixel: the emulator's cells are in device
    /// pixels (image sizes, pixel mouse reports).
    scale: f32,
}

/// A Kitty image's upload, by image, generation (frame) and crop.
type ImageKey = (u32, u64, [u32; 4]);
/// Pixels read from the emulator: width, height, BGRA.
type Bgra = (u32, u32, Vec<u8>);

/// An inline image to draw this frame: its layer, where it goes relative to
/// the grid's top-left, and its pixels.
struct InlineImage {
    layer: ImageLayer,
    rect: [f32; 4],
    image: Arc<RenderImage>,
}

/// The find bar (terminal search).
struct Find {
    input: Entity<InputState>,
    query: String,
    /// A step asked for before the search had seen everything.
    pending: Option<bool>,
    task: Option<Task<()>>,
}

/// Keyboard copy mode.
#[derive(Clone, Copy, Debug)]
struct CopyMode {
    cursor: Pos,
    /// Where the selection started, and whether it takes whole lines.
    anchor: Option<(Pos, bool)>,
}

/// What a menu row does.
#[derive(Clone, Debug)]
enum Item {
    Copy,
    Paste,
    SelectAll,
    Find,
    CopyContext,
    OpenLink(Target),
    /// A web link, in Cosmo's browser pane.
    Browse(String),
    /// The selection to a session (`false`) or a crew (`true`): the list
    /// of them opens where the menu was.
    Send(bool),
    CopyText(String),
    Clear,
    EditScrollback,
    Reset,
    CopyMode,
    RightClicks,
    Insert(String),
    /// A plugin action (qualified id), with the selection.
    PluginAction(String),
    Pane(PaneAction),
}

/// An open menu: the terminal menu at a right-click, or a link's actions.
struct Menu {
    at: Point<Pixels>,
    link: Option<(String, Target)>,
    /// Only the link's actions (popover on a plain click).
    link_only: bool,
}

pub struct TerminalView {
    session: Arc<TermSession>,
    focus: FocusHandle,
    /// The agent is still running: input goes to it.
    live: bool,
    font: Font,
    settings: TerminalSettings,
    settings_gen: u64,
    metrics: Option<Metrics>,
    grid: Rc<StdCell<Option<Grid>>>,
    seen: u64,
    /// The folder relative links resolve against when the shell reports none.
    cwd: Option<PathBuf>,
    /// A workspace's `.cosmo` folder: its Quick Commands join the menu.
    cosmo_dir: Option<PathBuf>,
    /// The pane items show in the menu (a shell pane of the terminal place).
    pane_menu: bool,
    /// A left-button selection drag is in progress.
    selecting: bool,
    /// That drag moves the end of an existing selection (Shift+click).
    extending: bool,
    /// The cell a plain left press went down on (a click there may be a
    /// link click).
    pressed: Option<(u16, u16)>,
    /// Where the selecting pointer is, for the autoscroll while it is above
    /// or below the grid.
    pointer: Point<Pixels>,
    autoscroll: Option<Task<()>>,
    /// A button whose press went to the program (mouse reporting).
    held: Option<VtButton>,
    /// Wheel rows not scrolled yet (trackpads scroll in pixels).
    wheel: f32,
    /// IME composition text, shown at the cursor until committed.
    marked: Option<String>,
    cursor_cell: Option<(u16, u16)>,
    cursor_blinks: bool,
    blink_on: bool,
    find: Option<Find>,
    /// The link under the pointer: its target and where it shows.
    hover: Option<(LinkHit, Target)>,
    hover_cell: Option<(u16, u16, bool)>,
    menu: Option<Menu>,
    copy_mode: Option<CopyMode>,
    /// When copy mode last took a key: the text that key types right after
    /// (q leaving the mode) must not reach the program.
    copy_key_at: Option<Instant>,
    /// Right-clicks go to a program that tracks the mouse (per-pane
    /// "Send right-clicks to pane"; the setting is the default).
    right_clicks: bool,
    /// The scrollbar: hovered, and the grab point while its thumb drags.
    sb_hover: bool,
    sb_drag: Option<f32>,
    copied_at: Option<Instant>,
    /// Images pasted or dropped here, newest last (chips).
    images: Vec<PathBuf>,
    /// Inline images uploaded for drawing (`images`).
    kitty_images: HashMap<ImageKey, Arc<RenderImage>>,
    /// What each row painted last frame, kept while it stays the same.
    painted: Rc<RefCell<RowCache>>,
    /// The view has the keyboard: it looks for output every frame.
    has_focus: bool,
    /// Looks in a row that found nothing new (the poll slows down).
    quiet_polls: u32,
    /// The program holds the screen (synchronized output): the frame drawn
    /// last stays until it lets go or the hold times out.
    frame_held: bool,
    poll: Task<()>,
    _tasks: Vec<Task<()>>,
    _subs: Vec<Subscription>,
}

/// The font the settings ask for (the bundled one when empty).
fn make_font(s: &TerminalSettings) -> Font {
    let family: String = if s.font_family.trim().is_empty() { crate::fonts::MONO.to_string() } else { s.font_family.trim().to_string() };
    let fallbacks = FontFallbacks::from_fonts(FALLBACKS.iter().filter(|f| **f != family).map(|f| f.to_string()).collect());
    Font { fallbacks: Some(fallbacks), features: FontFeatures::disable_ligatures(), ..font(SharedString::from(family)) }
}

/// Ctrl (Cmd on macOS) alone: the link key (`link_mods`).
fn link_mods(m: &Modifiers) -> bool {
    let key = if cfg!(target_os = "macos") { m.platform && !m.control } else { m.control && !m.platform };
    key && !m.alt && !m.shift
}

/// Ctrl+Shift+click (Cmd+Shift+click on macOS): a web link opens in Cosmo's
/// browser pane.
fn browse_mods(m: &Modifiers) -> bool {
    let key = if cfg!(target_os = "macos") { m.platform && !m.control } else { m.control && !m.platform };
    key && !m.alt && m.shift
}

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "svg", "heic"];

fn is_image(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| IMAGE_EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

impl TerminalView {
    pub fn new(session: Arc<TermSession>, live: bool, window: &mut Window, cx: &mut Context<Self>) -> Self {
        register_native(cx);
        let focus = cx.focus_handle();
        let subs = vec![
            cx.on_focus(&focus, window, |this, _, cx| {
                this.blink_on = true;
                this.report_focus(true);
                this.has_focus = true;
                // Typing is coming: look for its echo every frame from now.
                if this.quiet_polls >= POLL_QUIET {
                    this.quiet_polls = 0;
                    this.poll = Self::poll_task(cx);
                }
                cx.notify();
            }),
            cx.on_blur(&focus, window, |this, _, cx| {
                this.report_focus(false);
                this.has_focus = false;
                cx.notify();
            }),
            // Uploaded inline images leave the GPU with the view.
            cx.on_release(|this, cx| {
                for (_, image) in this.kitty_images.drain() {
                    cx.drop_image(image, None);
                }
            }),
        ];
        let poll = Self::poll_task(cx);
        let blink = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(BLINK).await;
                let alive = this.update(cx, |this, cx| {
                    if this.cursor_blinks {
                        this.blink_on = !this.blink_on;
                        cx.notify();
                    } else {
                        this.blink_on = true;
                    }
                });
                if alive.is_err() {
                    break;
                }
            }
        });
        let settings = term_settings::get();
        session.with(|vt| vt.allow_clipboard_write(settings.clipboard_write));
        Self {
            session,
            focus,
            live,
            font: make_font(&settings),
            right_clicks: settings.right_click_to_programs,
            settings,
            settings_gen: term_settings::generation(),
            metrics: None,
            grid: Rc::new(StdCell::new(None)),
            seen: 0,
            cwd: None,
            cosmo_dir: None,
            pane_menu: false,
            selecting: false,
            extending: false,
            pressed: None,
            pointer: Point::default(),
            autoscroll: None,
            held: None,
            wheel: 0.,
            marked: None,
            cursor_cell: None,
            cursor_blinks: false,
            blink_on: true,
            find: None,
            hover: None,
            hover_cell: None,
            menu: None,
            copy_mode: None,
            copy_key_at: None,
            sb_hover: false,
            sb_drag: None,
            copied_at: None,
            images: Vec::new(),
            kitty_images: HashMap::new(),
            painted: Rc::default(),
            has_focus: false,
            quiet_polls: 0,
            frame_held: false,
            poll,
            _tasks: vec![blink],
            _subs: subs,
        }
    }

    /// Redraw when the program wrote something: looked for every frame
    /// while the terminal is focused or busy, then less and less often
    /// ([`POLL_FAST`] to [`POLL_SLOW`]) while nothing changes.
    fn poll_task(cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |this, cx| {
            let mut wait = POLL_FAST;
            loop {
                cx.background_executor().timer(wait).await;
                match this.update(cx, |this, cx| this.poll(cx)) {
                    Ok(next) => wait = next,
                    Err(_) => break,
                }
            }
        })
    }

    /// One look: a redraw when the screen or the settings changed, the
    /// program's clipboard writes (OSC 52, set while its output was read)
    /// to the clipboard. Returns when to look again.
    fn poll(&mut self, cx: &mut Context<Self>) -> Duration {
        let generation = self.session.generation();
        let settings = term_settings::generation() != self.settings_gen;
        if generation != self.seen {
            // A link hover ends when the text under it may have changed
            // (link hover).
            self.hover = None;
            self.hover_cell = None;
            self.seen = generation;
            self.quiet_polls = 0;
            if let Some([clip, primary]) = self.session.with(|vt| vt.take_clipboard()) {
                if let Some(text) = clip {
                    cx.write_to_clipboard(ClipboardItem::new_string(text));
                }
                #[cfg(any(target_os = "linux", target_os = "freebsd"))]
                if let Some(text) = primary {
                    cx.write_to_primary(ClipboardItem::new_string(text));
                }
                #[cfg(not(any(target_os = "linux", target_os = "freebsd")))]
                let _ = primary;
            }
            cx.notify();
        } else {
            self.quiet_polls = self.quiet_polls.saturating_add(1);
            // A held frame is drawn again until its hold ends or times out.
            if settings || self.frame_held {
                cx.notify();
            }
        }
        if self.has_focus || self.quiet_polls < POLL_QUIET {
            POLL_FAST
        } else {
            let doublings = ((self.quiet_polls - POLL_QUIET) / 30).min(4);
            (POLL_FAST * (1 << doublings)).min(POLL_SLOW)
        }
    }

    /// Whether this view shows `session` (an owner that replaced a
    /// terminal's session makes a new view).
    pub fn shows(&self, session: &Arc<TermSession>) -> bool {
        Arc::ptr_eq(&self.session, session)
    }

    pub fn set_live(&mut self, live: bool) {
        self.live = live;
    }

    /// The folder relative links resolve against (the shell's own report,
    /// OSC 7, wins).
    pub fn set_cwd(&mut self, cwd: PathBuf) {
        self.cwd = Some(cwd);
    }

    /// Show the pane items (split, rename, zoom, close…) in the menu; they
    /// come back as [`TerminalEvent::Pane`].
    pub fn set_pane_menu(&mut self, on: bool, cosmo_dir: Option<PathBuf>) {
        self.pane_menu = on;
        self.cosmo_dir = cosmo_dir;
    }

    /// Images pasted or dropped here, the four newest (chips).
    pub fn images(&self) -> &[PathBuf] {
        &self.images[self.images.len().saturating_sub(4)..]
    }

    /// The folder this terminal is in: the shell's report, else the one set.
    pub fn folder(&self) -> Option<PathBuf> {
        self.session.with(|vt| vt.pwd()).flatten().or_else(|| self.cwd.clone())
    }

    fn reload_settings(&mut self) {
        let generation = term_settings::generation();
        if generation == self.settings_gen {
            return;
        }
        self.settings_gen = generation;
        let s = term_settings::get();
        if (s.font_family.as_str(), s.text_size(), s.line_height) != (self.settings.font_family.as_str(), self.settings.text_size(), self.settings.line_height) {
            self.metrics = None;
        }
        self.font = make_font(&s);
        let allow = s.clipboard_write;
        self.session.with(|vt| vt.allow_clipboard_write(allow));
        self.settings = s;
    }

    fn size(&self) -> f32 {
        self.settings.text_size()
    }

    fn metrics(&mut self, window: &Window) -> Metrics {
        if let Some(m) = self.metrics {
            return m;
        }
        let ts = window.text_system();
        let fs = self.size();
        let size = px(fs);
        let id = ts.resolve_font(&self.font);
        let cell_w = ts.advance(id, size, 'm').map(|a| a.width).unwrap_or(px(fs * 0.6));
        let glyph_h = ts.ascent(id, size) + ts.descent(id, size).abs();
        let cell_h = glyph_h.max(px(fs * 1.2)) * 1.1 * self.settings.line_height;
        let m = Metrics { cell_w, cell_h: cell_h.ceil() };
        self.metrics = Some(m);
        m
    }

    fn report_focus(&self, focused: bool) {
        if self.live {
            let bytes = self.session.with(|vt| vt.encode_focus(focused)).unwrap_or_default();
            self.session.write(&bytes);
        }
    }

    /// The cell under a window position, and the position inside the grid.
    fn cell_at(&self, pos: Point<Pixels>) -> Option<(u16, u16, f32, f32, Grid)> {
        let g = self.grid.get()?;
        let (cols, rows) = self.session.with(|vt| vt.size())?;
        let x = f32::from(pos.x - g.bounds.origin.x).max(0.);
        let y = f32::from(pos.y - g.bounds.origin.y).max(0.);
        let col = ((x / f32::from(g.m.cell_w)) as u16).min(cols.saturating_sub(1));
        let row = ((y / f32::from(g.m.cell_h)) as u16).min(rows.saturating_sub(1));
        Some((col, row, x, y, g))
    }

    // ---- clipboard ------------------------------------------------------------

    /// The "Copied" notice (clipboard toast), when it is on.
    fn notify_copied(&mut self, cx: &mut Context<Self>) {
        if !self.settings.copied_toast {
            return;
        }
        self.copied_at = Some(Instant::now());
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(COPIED_FOR).await;
            let _ = this.update(cx, |this, cx| {
                if this.copied_at.is_some_and(|t| t.elapsed() >= COPIED_FOR) {
                    this.copied_at = None;
                    cx.notify();
                }
            });
        })
        .detach();
        cx.notify();
    }

    fn write_clipboard(&mut self, text: String, cx: &mut Context<Self>) {
        #[cfg(any(target_os = "linux", target_os = "freebsd"))]
        cx.write_to_primary(ClipboardItem::new_string(text.clone()));
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        self.notify_copied(cx);
    }

    fn copy(&mut self, cx: &mut Context<Self>) -> bool {
        match self.session.with(|vt| vt.selection_text()).flatten() {
            Some(text) => {
                self.write_clipboard(text, cx);
                true
            }
            None => false,
        }
    }

    /// A finished mouse selection: the primary selection on Linux, and the
    /// clipboard too with copy on select.
    fn copy_selection_done(&mut self, cx: &mut Context<Self>) {
        let Some(text) = self.session.with(|vt| vt.selection_text()).flatten() else { return };
        if self.settings.copy_on_select {
            self.write_clipboard(text, cx);
        } else {
            #[cfg(any(target_os = "linux", target_os = "freebsd"))]
            cx.write_to_primary(ClipboardItem::new_string(text));
            #[cfg(not(any(target_os = "linux", target_os = "freebsd")))]
            let _ = text;
        }
    }

    /// Paste the clipboard: copied files as their quoted paths, text as a
    /// paste. With `key_for_image` (Ctrl+V), an image alone goes to the
    /// program as the key itself, so an agent attaches it from the clipboard.
    fn paste_clipboard(&mut self, key_for_image: bool, cx: &mut Context<Self>) {
        if !self.live {
            return;
        }
        let Some(item) = cx.read_from_clipboard() else { return };
        let files = item.entries().iter().find_map(|e| match e {
            ClipboardEntry::ExternalPaths(p) if !p.paths().is_empty() => Some(p.paths().to_vec()),
            _ => None,
        });
        if let Some(paths) = files {
            self.paste_paths(&paths, cx);
        } else if let Some(text) = item.text() {
            self.session.paste(&text);
        } else if key_for_image && item.entries().iter().any(|e| matches!(e, ClipboardEntry::Image(_))) {
            let ctrl = Mods { ctrl: true, ..Mods::default() };
            let bytes = self.session.with(|vt| vt.encode_key("v", None, ctrl)).unwrap_or_default();
            self.session.input(&bytes);
        }
        cx.notify();
    }

    /// Files typed in as the shell reads them (agents read a dropped image
    /// that way); never with Enter. Images are kept for the pane's chips.
    fn paste_paths(&mut self, paths: &[PathBuf], cx: &mut Context<Self>) {
        let before = self.images.clone();
        for p in paths.iter().filter(|p| is_image(p)) {
            self.images.retain(|x| x != p);
            self.images.push(p.clone());
        }
        if self.images.len() > 16 {
            self.images.drain(..self.images.len() - 16);
        }
        if self.images != before {
            cx.emit(TerminalEvent::Changed);
        }
        let paths: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        if let Some(text) = cosmo_core::term::quote_paths(&paths, cfg!(windows)) {
            self.session.paste(&text);
        }
    }

    fn dropped(&mut self, paths: &ExternalPaths, window: &mut Window, cx: &mut Context<Self>) {
        if self.live {
            window.focus(&self.focus, cx);
            self.paste_paths(paths.paths(), cx);
            cx.notify();
        }
    }

    fn mods(m: &Modifiers) -> Mods {
        Mods { shift: m.shift, ctrl: m.control, alt: m.alt, super_key: m.platform }
    }

    fn tracking(&self, m: &Modifiers) -> bool {
        // Shift lets the user select even when the program takes the mouse.
        self.live && !m.shift && self.session.with(|vt| vt.mouse_tracking()).unwrap_or(false)
    }

    fn report_mouse(&self, action: MouseAction, button: Option<VtButton>, m: &Modifiers, x: f32, y: f32, g: Grid) {
        let any = self.held.is_some();
        let bytes = self
            .session
            .with(|vt| vt.encode_mouse(action, button, Self::mods(m), x * g.scale, y * g.scale, f32::from(g.m.cell_w) * g.scale, f32::from(g.m.cell_h) * g.scale, any))
            .unwrap_or_default();
        self.session.write(&bytes);
    }

    // ---- links ------------------------------------------------------------------

    /// The link at a viewport cell and what it opens: a URL or OSC 8 link,
    /// or a path that exists (relative to the shell's folder).
    fn link_at(&self, col: u16, row: u16, cx: &App) -> Option<(LinkHit, Target)> {
        let hit = self.session.with(|vt| vt.link_at(col, row, links::find_any)).flatten()?;
        // A task or session id the app knows (clickable task ids).
        if !hit.marked && links::is_id(&hit.target) {
            let known = cx.try_global::<SessionLinks>().is_some_and(|l| (l.known)(&hit.target, cx));
            return known.then(|| (hit.clone(), Target::Id(hit.target.clone())));
        }
        let target = if hit.marked {
            links::resolve(&hit.target, self.folder().as_deref()).unwrap_or(Target::Url(hit.target.clone()))
        } else {
            links::resolve(&hit.target, self.folder().as_deref())?
        };
        Some((hit, target))
    }

    /// Follow the pointer: the link under it is underlined while the link
    /// key is held (or always, with link actions on).
    fn update_hover(&mut self, pos: Point<Pixels>, m: &Modifiers, cx: &mut Context<Self>) {
        let inside = self.grid.get().is_some_and(|g| g.bounds.contains(&pos));
        let want = inside && (link_mods(m) || browse_mods(m) || (self.settings.link_actions && !self.tracking(m))) && self.copy_mode.is_none();
        let cell = want.then(|| self.cell_at(pos)).flatten().map(|(c, r, ..)| (c, r, link_mods(m) || browse_mods(m)));
        if cell == self.hover_cell {
            return;
        }
        self.hover_cell = cell;
        let before = self.hover.is_some();
        self.hover = cell.and_then(|(c, r, _)| self.link_at(c, r, cx));
        if before || self.hover.is_some() {
            cx.notify();
        }
    }

    /// Open a link; a web link in Cosmo's browser pane when `browse` (Shift
    /// held) or the setting says so.
    fn open_target(&mut self, target: &Target, browse: bool, window: &mut Window, cx: &mut Context<Self>) {
        match target {
            // `[[link_handlers]]`: a matching plugin takes the URL.
            Target::Url(url) => {
                if !crate::plugin_host::link_clicked(url, cx) {
                    crate::ui::browser::open_link(url, browse || self.settings.links_in_cosmo, cx);
                }
            }
            Target::File { path, line, .. } => open_file(path, *line, window, cx),
            Target::Id(id) => {
                if let Some(l) = cx.try_global::<SessionLinks>().cloned() {
                    (l.open)(id, window, cx);
                }
            }
        }
    }

    // ---- find -------------------------------------------------------------------

    /// Open the find bar (or take the keys back to it).
    pub fn open_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.find.is_none() {
            let input = cx.new(|cx| InputState::new(window, cx).placeholder(t("term.find_placeholder")));
            let sub = cx.subscribe_in(&input, window, |this, input, ev: &InputEvent, _, cx| match ev {
                InputEvent::Change => {
                    let query = input.read(cx).value().to_string();
                    if let Some(f) = this.find.as_mut() {
                        f.query = query.clone();
                        f.pending = None;
                    }
                    this.session.with(|vt| vt.set_search(&query));
                    this.ensure_search(cx);
                    cx.notify();
                }
                InputEvent::PressEnter { shift, .. } => this.find_step(*shift, cx),
                _ => {}
            });
            self._subs.push(sub);
            self.find = Some(Find { input, query: String::new(), pending: None, task: None });
        }
        if let Some(f) = &self.find {
            let query = f.query.clone();
            self.session.with(|vt| vt.set_search(&query));
            let h = f.input.read(cx).focus_handle(cx).clone();
            window.focus(&h, cx);
        }
        self.ensure_search(cx);
        cx.notify();
    }

    fn close_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(mut f) = self.find.take() {
            f.task.take();
            // The bar keeps nothing; the next one starts empty.
        }
        self.session.with(|vt| vt.set_search(""));
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn find_focused(&self, window: &Window, cx: &App) -> bool {
        self.find.as_ref().is_some_and(|f| f.input.read(cx).focus_handle(cx).is_focused(window))
    }

    /// Step to the next older match (`previous`: newer); queued until the
    /// search has seen everything.
    fn find_step(&mut self, previous: bool, cx: &mut Context<Self>) {
        let Some(f) = self.find.as_mut() else { return };
        if f.query.is_empty() {
            return;
        }
        let complete = self.session.with(|vt| vt.search_progress().complete).unwrap_or(true);
        if complete {
            f.pending = None;
            self.session.with(|vt| vt.search_navigate(previous));
        } else {
            f.pending = Some(previous);
        }
        self.ensure_search(cx);
        cx.notify();
    }

    /// Advance the search a little every frame until it is complete (never
    /// blocking the UI), then take a queued step.
    fn ensure_search(&mut self, cx: &mut Context<Self>) {
        let Some(f) = self.find.as_mut() else { return };
        if f.query.is_empty() || f.task.is_some() {
            return;
        }
        f.task = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(8)).await;
                let more = this
                    .update(cx, |this, cx| {
                        let Some(pending) = this.find.as_ref().map(|f| f.pending) else { return false };
                        let (changed, complete) = this
                            .session
                            .with(|vt| {
                                let mut changed = vt.progress_search();
                                let complete = vt.search_progress().complete;
                                if complete && let Some(previous) = pending {
                                    changed |= vt.search_navigate(previous);
                                }
                                (changed, complete)
                            })
                            .unwrap_or((false, true));
                        if complete && let Some(f) = this.find.as_mut() {
                            f.pending = None;
                        }
                        if changed {
                            cx.notify();
                        }
                        !complete
                    })
                    .unwrap_or(false);
                if !more {
                    break;
                }
            }
            let _ = this.update(cx, |this, cx| {
                if let Some(f) = this.find.as_mut() {
                    f.task = None;
                }
                cx.notify();
            });
        }));
    }

    // ---- copy mode -------------------------------------------------------

    pub fn enter_copy_mode(&mut self, cx: &mut Context<Self>) {
        let cursor = self.session.with(|vt| vt.cursor_screen()).flatten().unwrap_or((0, 0));
        self.session.with(|vt| vt.clear_selection());
        self.copy_mode = Some(CopyMode { cursor, anchor: None });
        self.hover = None;
        cx.notify();
    }

    fn leave_copy_mode(&mut self, cx: &mut Context<Self>) {
        self.copy_mode = None;
        self.session.with(|vt| {
            vt.clear_selection();
            vt.scroll_to_bottom();
        });
        cx.notify();
    }

    /// A key in copy mode; every key stays here.
    fn copy_mode_key(&mut self, k: &Keystroke, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut cm) = self.copy_mode else { return };
        let (cols, rows) = self.session.with(|vt| vt.size()).unwrap_or((80, 24));
        let total = self.session.with(|vt| vt.screen_rows()).unwrap_or(rows as u32).max(1);
        let session = self.session.clone();
        let mut text = copy_mode::Text::new(total, cols, move |y| session.with(|vt| vt.screen_row(y)).flatten().map(|(cells, _)| cells.iter().map(|c| c.chars().next().unwrap_or(' ')).collect()));
        let m = k.modifiers;
        let key = k.key.as_str();
        let typed = k.key_char.clone().unwrap_or_default();
        let ch = if typed.chars().count() == 1 { typed.as_str() } else { key };
        let page = rows.saturating_sub(1).max(1) as i64;
        let c = cm.cursor;
        let mut moved = true;
        match (ch, m.control) {
            ("escape", _) | ("q", false) => {
                if key == "escape" && cm.anchor.is_some() {
                    cm.anchor = None;
                    self.session.with(|vt| vt.clear_selection());
                    self.copy_mode = Some(cm);
                    cx.notify();
                    return;
                }
                self.leave_copy_mode(cx);
                return;
            }
            ("y", false) | ("enter", _) => {
                if cm.anchor.is_some() {
                    self.copy(cx);
                }
                self.leave_copy_mode(cx);
                return;
            }
            ("v", false) | ("space", _) => {
                cm.anchor = if cm.anchor.is_some_and(|(_, l)| !l) { None } else { Some((c, false)) };
            }
            ("V", false) => {
                cm.anchor = if cm.anchor.is_some_and(|(_, l)| l) { None } else { Some((c, true)) };
            }
            ("/", _) | ("?", _) => {
                self.open_find(window, cx);
                return;
            }
            ("n", false) | ("N", false) => {
                let previous = ch == "N";
                self.find_step(previous, cx);
                // The selected match is where the cursor goes.
                if let Some(top) = self.session.with(|vt| vt.viewport_top()).flatten()
                    && let Some(s) = self.session.with(|vt| vt.frame().search_spans.into_iter().find(|s| s.selected)).flatten()
                {
                    cm.cursor = (s.start, top + s.row as u32);
                }
            }
            ("h", false) | ("left", _) => cm.cursor.0 = c.0.saturating_sub(1),
            ("l", false) | ("right", _) => cm.cursor.0 = (c.0 + 1).min(cols.saturating_sub(1)),
            ("k", false) | ("up", _) => cm.cursor = copy_mode::move_rows(c, -1, total),
            ("j", false) | ("down", _) => cm.cursor = copy_mode::move_rows(c, 1, total),
            ("w", false) => cm.cursor = text.word_forward(c, false),
            ("W", false) => cm.cursor = text.word_forward(c, true),
            ("b", false) => cm.cursor = text.word_back(c, false),
            ("B", false) => cm.cursor = text.word_back(c, true),
            ("e", false) => cm.cursor = text.word_end(c, false),
            ("E", false) => cm.cursor = text.word_end(c, true),
            ("0", false) | ("home", _) => cm.cursor.0 = 0,
            ("^", false) => cm.cursor.0 = text.line_start(c.1),
            ("$", false) | ("end", _) => cm.cursor.0 = text.line_end(c.1),
            ("g", false) => cm.cursor = (0, 0),
            ("G", false) => cm.cursor = text.bottom(),
            ("{", false) => cm.cursor = (0, text.paragraph(c.1, false)),
            ("}", false) => cm.cursor = (0, text.paragraph(c.1, true)),
            ("pageup", _) | ("b", true) => cm.cursor = copy_mode::move_rows(c, -page, total),
            ("pagedown", _) | ("f", true) => cm.cursor = copy_mode::move_rows(c, page, total),
            ("u", true) => cm.cursor = copy_mode::move_rows(c, -(page / 2).max(1), total),
            ("d", true) => cm.cursor = copy_mode::move_rows(c, (page / 2).max(1), total),
            _ => moved = false,
        }
        if !moved && !matches!(ch, "v" | "V" | "space") {
            return;
        }
        let cur = cm.cursor;
        self.session.with(|vt| {
            match cm.anchor {
                Some((from, lines)) => vt.select_screen(from, cur, lines),
                None => vt.clear_selection(),
            }
            // The view follows the cursor (pinned while it is in history).
            if let Some(top) = vt.viewport_top() {
                let rows = rows as u32;
                if cur.1 < top {
                    vt.scroll_to_row(cur.1 as usize);
                } else if cur.1 >= top + rows {
                    vt.scroll_to_row((cur.1 + 1 - rows) as usize);
                }
            }
        });
        self.copy_mode = Some(cm);
        cx.notify();
    }

    // ---- the menu ---------------------------------------------------------------

    fn run_item(&mut self, item: Item, window: &mut Window, cx: &mut Context<Self>) {
        let at = self.menu.take().map(|m| m.at);
        // The find bar and the send list keep the keys they take; everything
        // else gives them back to the terminal.
        if !matches!(item, Item::Find | Item::Send(_)) {
            window.focus(&self.focus, cx);
        }
        match item {
            Item::Copy => {
                self.copy(cx);
            }
            Item::Paste => self.paste_clipboard(false, cx),
            Item::SelectAll => {
                self.session.with(|vt| vt.select_all());
            }
            Item::Find => self.open_find(window, cx),
            Item::CopyContext => {
                // Only the rows the context can use are formatted, never the
                // whole history (a long one would hold up the UI).
                let text = self
                    .session
                    .with(|vt| {
                        let last = vt.screen_rows().saturating_sub(1);
                        let from = last.saturating_sub((CONTEXT_LINES * 4) as u32);
                        vt.rows_text(from, last, false, true)
                    })
                    .unwrap_or_default();
                let lines: Vec<&str> = text.lines().collect();
                let recent = lines[lines.len().saturating_sub(CONTEXT_LINES)..].join("\n");
                if !recent.trim().is_empty() {
                    self.write_clipboard(recent, cx);
                }
            }
            Item::OpenLink(target) => self.open_target(&target, false, window, cx),
            Item::Browse(url) => crate::ui::browser::open(&url, cx),
            Item::Send(crew) => {
                // The send rows' list, where this menu was.
                let text = self.session.with(|vt| vt.selection_text()).flatten().unwrap_or_default();
                if let Some(at) = at
                    && !text.trim().is_empty()
                {
                    let text = crate::ui::context_menu::fenced(Some("Terminal output"), &text);
                    crate::ui::context_menu::open_send(at, text, crew, window, cx);
                }
            }
            Item::CopyText(text) => self.write_clipboard(text, cx),
            Item::Clear => {
                self.session.edit(|vt| vt.clear_keep_line());
            }
            Item::EditScrollback => {
                if self.pane_menu {
                    cx.emit(TerminalEvent::Pane(PaneAction::EditScrollback));
                } else {
                    let dump = self.dump_scrollback(cx);
                    cx.spawn(async move |_, cx| {
                        if let Some(path) = dump.await {
                            cx.update(|cx| crate::ui::system::open(&path, cx));
                        }
                    })
                    .detach();
                }
            }
            Item::Reset => {
                self.session.edit(|vt| vt.reset_input_modes());
            }
            Item::CopyMode => self.enter_copy_mode(cx),
            Item::RightClicks => self.right_clicks = !self.right_clicks,
            Item::PluginAction(id) => {
                let selected = self.session.with(|vt| vt.selection_text()).flatten();
                crate::plugin_host::run_action(&id, "menu", selected, cx);
            }
            Item::Insert(cmd) => {
                if self.live {
                    self.session.paste(&cmd);
                }
            }
            Item::Pane(a) => cx.emit(TerminalEvent::Pane(a)),
        }
        cx.notify();
    }

    /// The history in a temporary file (edit scrollback), written off the
    /// UI thread: a long history takes a while to format and write.
    pub fn dump_scrollback(&self, cx: &App) -> Task<Option<PathBuf>> {
        let session = self.session.clone();
        cx.background_spawn(async move {
            let text = session.with(|vt| vt.history_text())?;
            let path = std::env::temp_dir().join(format!("cosmo-scrollback-{}.txt", cosmo_core::model::new_id("t")));
            std::fs::write(&path, text + "\n").ok()?;
            Some(path)
        })
    }

    fn quick_commands(&self) -> Vec<cosmo_core::term_settings::QuickCommand> {
        let mut list = self.settings.quick_commands.clone();
        if let Some(dir) = &self.cosmo_dir {
            list.extend(term_settings::project_commands(dir));
        }
        list.retain(|q| !q.command.trim().is_empty());
        list
    }

    fn render_menu(&self, m: &Menu, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut items: Vec<AnyElement> = Vec::new();
        let row = |id: &'static str, icon: IconName, label: String, item: Item, cx: &mut Context<Self>| -> AnyElement {
            menu_row(id, Some(ico(icon, 14., p.fg3).into_any_element()), label, None, false, cx)
                .on_click(cx.listener(move |this, _, window, cx| this.run_item(item.clone(), window, cx)))
                .into_any_element()
        };
        if let Some((text, target)) = &m.link {
            let is_file = matches!(target, Target::File { .. });
            let shown = match target {
                Target::File { path, .. } => path.display().to_string(),
                Target::Url(u) | Target::Id(u) => u.clone(),
            };
            let (icon, open, copy) = match target {
                Target::File { .. } => (IconName::FileCode, "term.open_file", "term.copy_path"),
                Target::Url(_) => (IconName::ExternalLink, "term.open_link", "term.copy_link"),
                Target::Id(_) => (IconName::SquareTerminal, "term.open_session", "term.copy_id"),
            };
            items.push(div().px(px(12.)).py(px(6.)).max_w(px(320.)).text_size(px(12.)).text_color(p.fg3).truncate().child(shown.clone()).into_any_element());
            items.push(row("tl-open", icon, t(open), Item::OpenLink(target.clone()), cx));
            if let Target::Url(url) = target
                && crate::ui::webview::web_page(url)
            {
                items.push(row("tl-browse", IconName::Globe, t("term.open_in_cosmo"), Item::Browse(url.clone()), cx));
            }
            items.push(row("tl-copy", IconName::Copy, t(copy), Item::CopyText(if is_file { shown } else { text.clone() }), cx));
            if m.link_only {
                return menu_at(m.at, items, 220., cx.listener(|this, _, _, cx| {
                    this.menu = None;
                    cx.notify();
                }), cx)
                .into_any_element();
            }
            items.push(menu_sep(cx));
        }
        let has_sel = self.session.with(|vt| vt.has_selection()).unwrap_or(false);
        if has_sel {
            items.push(row("tm-copy", IconName::Copy, t("term.copy"), Item::Copy, cx));
            if crate::ui::context_menu::can_send(cx) {
                let more = |id: &'static str, icon: IconName, label: String, item: Item, cx: &mut Context<Self>| -> AnyElement {
                    menu_row(id, Some(ico(icon, 14., p.fg3).into_any_element()), label, Some(ico(IconName::ChevronRight, 13., p.fg3).into_any_element()), false, cx)
                        .on_click(cx.listener(move |this, _, window, cx| this.run_item(item.clone(), window, cx)))
                        .into_any_element()
                };
                items.push(more("tm-send-agent", IconName::Send, t("ctx.send_to_agent"), Item::Send(false), cx));
                items.push(more("tm-send-crew", IconName::Users, t("ctx.send_to_crew"), Item::Send(true), cx));
            }
        }
        if self.live {
            items.push(row("tm-paste", IconName::ClipboardPaste, t("term.paste"), Item::Paste, cx));
        }
        items.push(row("tm-select-all", IconName::ScanText, t("term.select_all"), Item::SelectAll, cx));
        items.push(row("tm-find", IconName::Search, t("term.find"), Item::Find, cx));
        items.push(row("tm-copy-mode", IconName::TextCursor, t("term.copy_mode"), Item::CopyMode, cx));
        items.push(row("tm-copy-context", IconName::ClipboardCopy, t("term.copy_context"), Item::CopyContext, cx));
        items.push(menu_sep(cx));
        items.push(row("tm-clear", IconName::Eraser, t("term.clear"), Item::Clear, cx));
        items.push(row("tm-edit-scrollback", IconName::FilePen, t("term.edit_scrollback"), Item::EditScrollback, cx));
        items.push(row("tm-reset", IconName::RotateCcw, t("term.reset"), Item::Reset, cx));
        let right = self.right_clicks;
        items.push(
            menu_row("tm-right-clicks", Some(ico(IconName::MousePointer, 14., p.fg3).into_any_element()), t("term.send_right_clicks"), None, right, cx)
                .on_click(cx.listener(|this, _, window, cx| this.run_item(Item::RightClicks, window, cx)))
                .into_any_element(),
        );
        let quick = self.quick_commands();
        if self.live && !quick.is_empty() {
            items.push(menu_sep(cx));
            items.push(crate::ui::menu_label(t("term.quick_commands"), cx));
            for (i, q) in quick.into_iter().enumerate().take(12) {
                let label = if q.label.trim().is_empty() { q.command.clone() } else { q.label.clone() };
                let item = Item::Insert(q.command.clone());
                items.push(
                    menu_row(("tm-quick", i), Some(ico(IconName::Zap, 14., p.fg3).into_any_element()), label, None, false, cx)
                        .on_click(cx.listener(move |this, _, window, cx| this.run_item(item.clone(), window, cx)))
                        .into_any_element(),
                );
            }
        }
        // Plugin actions for panes (and the selection, when there is one).
        let plugin_actions: Vec<(String, String)> = crate::plugin_host::menu_actions(cosmo_core::plugins::ActionContext::Pane, cx)
            .into_iter()
            .chain(if has_sel { crate::plugin_host::menu_actions(cosmo_core::plugins::ActionContext::Selection, cx) } else { vec![] })
            .fold(vec![], |mut v, a| {
                if !v.iter().any(|(id, _): &(String, String)| *id == a.0) {
                    v.push(a);
                }
                v
            });
        if !plugin_actions.is_empty() {
            items.push(menu_sep(cx));
            items.push(crate::ui::menu_label(t("plugins.actions"), cx));
            for (i, (id, title)) in plugin_actions.into_iter().enumerate().take(12) {
                let item = Item::PluginAction(id);
                items.push(
                    menu_row(("tm-plugin", i), Some(ico(IconName::Puzzle, 14., p.fg3).into_any_element()), title, None, false, cx)
                        .on_click(cx.listener(move |this, _, window, cx| this.run_item(item.clone(), window, cx)))
                        .into_any_element(),
                );
            }
        }
        if self.pane_menu {
            items.push(menu_sep(cx));
            items.push(row("tm-split-right", IconName::SquareSplitHorizontal, t("term.split_right"), Item::Pane(PaneAction::SplitRight), cx));
            items.push(row("tm-split-down", IconName::SquareSplitVertical, t("term.split_down"), Item::Pane(PaneAction::SplitDown), cx));
            items.push(row("tm-rename", IconName::Pencil, t("term.rename"), Item::Pane(PaneAction::Rename), cx));
            items.push(row("tm-zoom", IconName::Maximize2, t("term.zoom"), Item::Pane(PaneAction::Zoom), cx));
            items.push(row("tm-equalize", IconName::Columns3, t("term.equalize"), Item::Pane(PaneAction::Equalize), cx));
            items.push(row("tm-last", IconName::Undo2, t("term.last_pane"), Item::Pane(PaneAction::LastPane), cx));
            items.push(row("tm-close", IconName::X, t("term.close_pane"), Item::Pane(PaneAction::Close), cx));
        }
        menu_at(m.at, items, 230., cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        }), cx)
        .into_any_element()
    }

    // ---- events ---------------------------------------------------------------

    fn key_down(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let k = &ev.keystroke;
        let m = k.modifiers;
        let key = k.key.as_str();
        let mac = cfg!(target_os = "macos");
        // The find field has the keys: only Escape is ours.
        if self.find_focused(window, cx) {
            if key == "escape" {
                self.close_find(window, cx);
                cx.stop_propagation();
            }
            return;
        }
        if self.menu.is_some() && key == "escape" {
            self.menu = None;
            cx.notify();
            cx.stop_propagation();
            return;
        }
        let find_combo = if mac { m.platform && !m.shift && !m.alt && key == "f" } else { m.control && m.shift && !m.alt && key == "f" };
        if find_combo {
            self.open_find(window, cx);
            cx.stop_propagation();
            return;
        }
        if self.copy_mode.is_some() {
            self.copy_key_at = Some(Instant::now());
            self.copy_mode_key(k, window, cx);
            cx.stop_propagation();
            return;
        }
        if m.control && m.shift && !m.alt && key == "space" {
            self.enter_copy_mode(cx);
            cx.stop_propagation();
            return;
        }
        // Text zoom (app.zoom_in / out / reset).
        let zoom_mod = if mac { m.platform && !m.control } else { m.control && !m.platform } && !m.alt;
        if zoom_mod && matches!(key, "=" | "+" | "-" | "0") {
            let z = self.settings.zoom;
            let next = match key {
                "-" => (z - 0.1).max(0.5),
                "0" => 1.0,
                _ => (z + 0.1).min(3.0),
            };
            term_settings::set(|s| s.zoom = (next * 10.0).round() / 10.0);
            cx.notify();
            cx.stop_propagation();
            return;
        }
        let has_selection = self.session.with(|vt| vt.has_selection()).unwrap_or(false);
        let copy_combo = if mac { m.platform && key == "c" } else { (m.control && m.shift && key == "c") || (m.control && !m.shift && !m.alt && key == "insert") };
        if copy_combo || (!mac && m.control && !m.shift && !m.alt && key == "c" && has_selection) {
            self.copy(cx);
            self.session.with(|vt| vt.clear_selection());
            cx.notify();
            cx.stop_propagation();
            return;
        }
        let select_all = if mac { m.platform && !m.shift && key == "a" } else { m.control && m.shift && !m.alt && key == "a" };
        if select_all {
            self.session.with(|vt| vt.select_all());
            #[cfg(any(target_os = "linux", target_os = "freebsd"))]
            if let Some(text) = self.session.with(|vt| vt.selection_text()).flatten() {
                cx.write_to_primary(ClipboardItem::new_string(text));
            }
            cx.notify();
            cx.stop_propagation();
            return;
        }
        let paste_combo = if mac { m.platform && key == "v" } else { m.control && m.shift && !m.alt && key == "v" };
        if paste_combo || (m.shift && !m.control && key == "insert") {
            self.paste_clipboard(false, cx);
            cx.stop_propagation();
            return;
        }
        // Ctrl+V: text as a paste, an image as the key (paste_image).
        if !mac && m.control && !m.shift && !m.alt && key == "v" {
            self.paste_clipboard(true, cx);
            cx.stop_propagation();
            return;
        }
        // Shift+PageUp/PageDown scroll the history (not in full-screen programs).
        if m.shift && !m.control && !m.alt && matches!(key, "pageup" | "pagedown") && !self.session.with(|vt| vt.alt_screen()).unwrap_or(true) {
            self.session.with(|vt| {
                let page = vt.size().1 as isize - 1;
                vt.scroll(if key == "pageup" { -page } else { page });
            });
            cx.notify();
            cx.stop_propagation();
            return;
        }
        if !self.live || self.marked.is_some() || (mac && m.platform) {
            return;
        }
        let mut text = k.key_char.as_deref().filter(|t| !t.is_empty() && !t.chars().any(char::is_control));
        // macOS Option as Alt: the key itself, sent with Alt.
        if mac && m.alt && self.settings.option_as_alt && key.chars().count() == 1 {
            text = Some(key);
        }
        // AltGr arrives as Ctrl+Alt with the character it types ("@", "{"…).
        if m.control && m.alt && !m.shift && text.is_some_and(|t| t != key) {
            self.session.input(text.unwrap_or_default().as_bytes());
            cx.stop_propagation();
            return;
        }
        let named = key.chars().count() > 1 && key != "space";
        if !(named || m.control || m.alt) {
            // Plain text: the platform input handler delivers it (IME-safe).
            return;
        }
        let bytes = self.session.with(|vt| vt.encode_key(key, text, Self::mods(&m))).unwrap_or_default();
        if !bytes.is_empty() {
            self.session.input(&bytes);
            self.blink_on = true;
            cx.notify();
            cx.stop_propagation();
        }
    }

    fn modifiers_changed(&mut self, ev: &ModifiersChangedEvent, _window: &mut Window, cx: &mut Context<Self>) {
        let pos = self.pointer;
        self.hover_cell = None;
        self.update_hover(pos, &ev.modifiers, cx);
    }

    /// The scrollbar's thumb (top, height) in grid pixels, when there is
    /// history to scroll.
    fn thumb(&self, g: Grid) -> Option<(f32, f32)> {
        let sb = self.session.with(|vt| vt.scrollbar())?;
        if sb.total <= sb.len {
            return None;
        }
        let h = f32::from(g.bounds.size.height);
        let thumb_h = (h * sb.len as f32 / sb.total as f32).max(24.);
        let top = (h - thumb_h) * sb.offset as f32 / (sb.total - sb.len) as f32;
        Some((top, thumb_h))
    }

    fn on_scrollbar(&self, pos: Point<Pixels>, g: Grid) -> bool {
        let right = g.bounds.origin.x + g.bounds.size.width;
        pos.x >= right - px(SCROLLBAR_W) && pos.x <= right + px(PAD) && pos.y >= g.bounds.origin.y && pos.y <= g.bounds.origin.y + g.bounds.size.height
    }

    /// Drag the thumb so its grab point is under `y` (window px).
    fn drag_scrollbar(&mut self, y: Pixels, cx: &mut Context<Self>) {
        let (Some(g), Some(grab)) = (self.grid.get(), self.sb_drag) else { return };
        let Some((_, thumb_h)) = self.thumb(g) else { return };
        let Some(sb) = self.session.with(|vt| vt.scrollbar()) else { return };
        let h = f32::from(g.bounds.size.height);
        let room = (h - thumb_h).max(1.);
        let top = (f32::from(y - g.bounds.origin.y) - grab).clamp(0., room);
        let row = (top / room * (sb.total - sb.len) as f32).round() as usize;
        self.session.with(|vt| vt.scroll_to_row(row));
        cx.notify();
    }

    fn mouse_down(&mut self, ev: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        self.menu = None;
        let Some((col, row, x, y, g)) = self.cell_at(ev.position) else { return };
        // The scrollbar: drag the thumb, or page toward the click.
        if ev.button == MouseButton::Left && self.on_scrollbar(ev.position, g)
            && let Some((top, thumb_h)) = self.thumb(g)
        {
            let at = f32::from(ev.position.y - g.bounds.origin.y);
            if at >= top && at <= top + thumb_h {
                self.sb_drag = Some(at - top);
            } else {
                self.session.with(|vt| {
                    let page = vt.size().1 as isize - 1;
                    vt.scroll(if at < top { -page } else { page });
                });
            }
            cx.notify();
            return;
        }
        // Ctrl/Cmd+click opens a link (before a program that tracks the
        // mouse); with Shift too, a web link opens in Cosmo's browser pane.
        if ev.button == MouseButton::Left && (link_mods(&ev.modifiers) || browse_mods(&ev.modifiers))
            && let Some((_, target)) = self.link_at(col, row, cx)
        {
            self.open_target(&target, ev.modifiers.shift, window, cx);
            cx.notify();
            return;
        }
        let tracking = self.tracking(&ev.modifiers);
        let button = match ev.button {
            MouseButton::Left => VtButton::Left,
            MouseButton::Right => VtButton::Right,
            MouseButton::Middle => VtButton::Middle,
            _ => return,
        };
        // Right-click: the menu, unless this pane sends right-clicks to a
        // program that tracks the mouse.
        if button == VtButton::Right && !(tracking && self.right_clicks) {
            let link = self.link_at(col, row, cx).map(|(hit, target)| (hit.target, target));
            self.menu = Some(Menu { at: ev.position, link, link_only: false });
            cx.notify();
            return;
        }
        if tracking {
            self.held = Some(button);
            self.report_mouse(MouseAction::Press, Some(button), &ev.modifiers, x, y, g);
            // The program took the click: an old selection ends, so a copy
            // can't repeat it.
            self.session.with(|vt| vt.clear_selection());
        } else if button == VtButton::Left {
            if self.copy_mode.is_some() {
                // A click puts the copy-mode cursor there.
                if let Some(top) = self.session.with(|vt| vt.viewport_top()).flatten()
                    && let Some(cm) = self.copy_mode.as_mut()
                {
                    cm.cursor = (col, top + row as u32);
                }
                cx.notify();
                return;
            }
            let grid_h = f32::from(g.bounds.size.height);
            let cw = f32::from(g.m.cell_w);
            let shift = ev.modifiers.shift && ev.click_count <= 1;
            self.extending = self
                .session
                .with(|vt| {
                    if shift && vt.extend_selection(col, row) {
                        // This press bypassed the gesture: end its click sequence.
                        vt.reset_selection_gesture();
                        true
                    } else {
                        vt.select(SelectStep::Press, col, row, x, y, cw, grid_h);
                        false
                    }
                })
                .unwrap_or(false);
            self.pressed = (ev.click_count <= 1 && !shift).then_some((col, row));
            self.selecting = true;
            self.pointer = ev.position;
            self.start_autoscroll(cx);
        } else if button == VtButton::Middle {
            // The primary selection on Linux, the clipboard on
            // Windows; macOS has no primary selection.
            #[cfg(any(target_os = "linux", target_os = "freebsd"))]
            if self.live
                && let Some(text) = cx.read_from_primary().and_then(|c| c.text()).filter(|t| !t.is_empty())
            {
                self.session.paste(&text);
            }
            #[cfg(windows)]
            self.paste_clipboard(false, cx);
        }
        cx.notify();
    }

    /// While a selection drag is above or below the grid, scroll the history
    /// along and stretch the selection with it (every 50 ms, up to 5
    /// lines a step, faster the farther out).
    fn start_autoscroll(&mut self, cx: &mut Context<Self>) {
        self.autoscroll = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(50)).await;
                let keep = this
                    .update(cx, |this, cx| {
                        if !this.selecting {
                            return false;
                        }
                        let Some(g) = this.grid.get() else { return true };
                        let rows = this.session.with(|vt| vt.size().1).unwrap_or(1);
                        let lines = selection_scroll_lines(f32::from(this.pointer.y - g.bounds.origin.y), f32::from(g.m.cell_h), rows);
                        if lines != 0 {
                            this.session.with(|vt| vt.scroll(lines));
                            this.drag_selection(this.pointer, cx);
                        }
                        true
                    })
                    .unwrap_or(false);
                if !keep {
                    break;
                }
            }
        }));
    }

    fn drag_selection(&mut self, pos: Point<Pixels>, cx: &mut Context<Self>) {
        let Some((col, row, x, y, g)) = self.cell_at(pos) else { return };
        if self.pressed.is_some_and(|p| p != (col, row)) {
            self.pressed = None;
        }
        let (cw, grid_h) = (f32::from(g.m.cell_w), f32::from(g.bounds.size.height));
        let extending = self.extending;
        self.session.with(|vt| {
            if extending {
                vt.extend_selection(col, row);
            } else {
                vt.select(SelectStep::Drag, col, row, x, y, cw, grid_h);
            }
        });
        cx.notify();
    }

    fn mouse_move(&mut self, ev: &MouseMoveEvent, cx: &mut Context<Self>) {
        if self.sb_drag.is_some() {
            if ev.pressed_button != Some(MouseButton::Left) {
                self.sb_drag = None;
                cx.notify();
                return;
            }
            self.drag_scrollbar(ev.position.y, cx);
            return;
        }
        if self.selecting {
            if ev.pressed_button != Some(MouseButton::Left) {
                self.selecting = false;
                self.extending = false;
                return;
            }
            self.pointer = ev.position;
            self.drag_selection(ev.position, cx);
            return;
        }
        self.pointer = ev.position;
        let Some(g) = self.grid.get() else { return };
        let on_bar = self.on_scrollbar(ev.position, g);
        if on_bar != self.sb_hover {
            self.sb_hover = on_bar;
            cx.notify();
        }
        self.update_hover(ev.position, &ev.modifiers, cx);
        if (self.held.is_some() || g.bounds.contains(&ev.position)) && self.tracking(&ev.modifiers) {
            let Some((_, _, x, y, g)) = self.cell_at(ev.position) else { return };
            self.report_mouse(MouseAction::Motion, self.held, &ev.modifiers, x, y, g);
        }
    }

    fn mouse_up(&mut self, ev: &MouseUpEvent, cx: &mut Context<Self>) {
        if self.sb_drag.take().is_some() {
            cx.notify();
            return;
        }
        if self.selecting && ev.button == MouseButton::Left {
            self.selecting = false;
            if !std::mem::take(&mut self.extending)
                && let Some((col, row, x, y, g)) = self.cell_at(ev.position)
            {
                let (cw, grid_h) = (f32::from(g.m.cell_w), f32::from(g.bounds.size.height));
                self.session.with(|vt| vt.select(SelectStep::Release, col, row, x, y, cw, grid_h));
            }
            let clicked = self.pressed.take();
            if self.session.with(|vt| vt.has_selection()).unwrap_or(false) {
                self.copy_selection_done(cx);
            } else if self.settings.link_actions
                && let Some((col, row)) = clicked
                && let Some((hit, target)) = self.link_at(col, row, cx)
            {
                // Link actions: a plain click on a link.
                self.menu = Some(Menu { at: ev.position, link: Some((hit.target, target)), link_only: true });
            }
            cx.notify();
        }
        if let Some(button) = self.held.take()
            && let Some((_, _, x, y, g)) = self.cell_at(ev.position)
        {
            self.report_mouse(MouseAction::Release, Some(button), &ev.modifiers, x, y, g);
        }
    }

    fn scroll_wheel(&mut self, ev: &ScrollEvent, _window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, _, x, y, g)) = self.cell_at(ev.position) else { return };
        cx.stop_propagation();
        let rows = self.session.with(|vt| vt.size().1).unwrap_or(1);
        let lines = wheel_lines(&mut self.wheel, ev.delta, ev.touch_phase, f32::from(g.m.cell_h), rows, self.settings.scroll_speed) as isize;
        if lines == 0 {
            return;
        }
        let up = lines > 0;
        if self.tracking(&ev.modifiers) {
            let button = if up { VtButton::WheelUp } else { VtButton::WheelDown };
            for _ in 0..lines.unsigned_abs() {
                self.report_mouse(MouseAction::Press, Some(button), &ev.modifiers, x, y, g);
            }
        } else if self.live && self.session.with(|vt| vt.wheel_sends_arrows()).unwrap_or(false) {
            let key = if up { "up" } else { "down" };
            let bytes = self.session.with(|vt| vt.encode_key(key, None, Mods::default())).unwrap_or_default();
            self.session.write(&bytes.repeat(lines.unsigned_abs()));
        } else {
            self.session.with(|vt| vt.scroll(-lines));
            cx.notify();
        }
    }

    fn render_find(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let f = self.find.as_ref()?;
        let p = pal(cx);
        let progress = self.session.with(|vt| vt.search_progress()).unwrap_or_default();
        let count = if f.query.is_empty() {
            String::new()
        } else if progress.total == 0 {
            t(if progress.complete { "term.find_none" } else { "term.find_searching" })
        } else {
            match progress.selected {
                Some(i) => tf("term.find_of", &[("n", &(i + 1).to_string()), ("total", &progress.total.to_string())]),
                None => tf("term.find_count", &[("total", &progress.total.to_string())]),
            }
        };
        let focused = f.input.read(cx).focus_handle(cx).is_focused(window);
        Some(
            div()
                .id("term-find")
                .debug_selector(|| "term-find".into())
                .absolute()
                .top(px(8.))
                .right(px(16.))
                .w(px(340.))
                .flex()
                .flex_row()
                .items_center()
                .gap(px(6.))
                .p(px(6.))
                .bg(p.raised)
                .rounded(px(8.))
                .shadow(p.pop_shadow())
                .occlude()
                .cursor_default()
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
                .child(div().flex_1().min_w_0().child(text_field(&f.input, focused, cx)))
                .child(div().flex_none().min_w(px(56.)).text_size(px(12.)).text_color(p.fg3).whitespace_nowrap().child(count))
                .child(crate::ui::icon_button_sized("term-find-prev", IconName::ChevronUp, t("term.find_previous"), 24., 14., cx).on_click(cx.listener(|this, _, _, cx| this.find_step(false, cx))))
                .child(crate::ui::icon_button_sized("term-find-next", IconName::ChevronDown, t("term.find_next"), 24., 14., cx).on_click(cx.listener(|this, _, _, cx| this.find_step(true, cx))))
                .child(crate::ui::icon_button_sized("term-find-close", IconName::X, t("common.close"), 24., 14., cx).on_click(cx.listener(|this, _, window, cx| this.close_find(window, cx))))
                .into_any_element(),
        )
    }
}

impl EntityInputHandler for TerminalView {
    fn text_for_range(&mut self, range: Range<usize>, adjusted: &mut Option<Range<usize>>, _: &mut Window, _: &mut Context<Self>) -> Option<String> {
        let marked = self.marked.as_ref()?;
        let utf16: Vec<u16> = marked.encode_utf16().collect();
        let range = range.start.min(utf16.len())..range.end.min(utf16.len());
        *adjusted = Some(range.clone());
        Some(String::from_utf16_lossy(&utf16[range]))
    }

    fn selected_text_range(&mut self, _: bool, _: &mut Window, _: &mut Context<Self>) -> Option<UTF16Selection> {
        let end = self.marked.as_ref().map_or(0, |m| m.encode_utf16().count());
        Some(UTF16Selection { range: end..end, reversed: false })
    }

    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked.as_ref().map(|m| 0..m.encode_utf16().count())
    }

    fn unmark_text(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        cx.notify();
    }

    fn replace_text_in_range(&mut self, _: Option<Range<usize>>, text: &str, _: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        // Copy mode takes typed keys itself (also the one that left it).
        let copy_key = self.copy_key_at.take().is_some_and(|t| t.elapsed() < Duration::from_millis(150));
        if self.live && !text.is_empty() && self.copy_mode.is_none() && !copy_key {
            self.session.input(text.as_bytes());
            self.blink_on = true;
        }
        cx.notify();
    }

    fn replace_and_mark_text_in_range(&mut self, _: Option<Range<usize>>, text: &str, _: Option<Range<usize>>, _: &mut Window, cx: &mut Context<Self>) {
        self.marked = (!text.is_empty()).then(|| text.to_string());
        cx.notify();
    }

    fn bounds_for_range(&mut self, _: Range<usize>, _: Bounds<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<Bounds<Pixels>> {
        let g = self.grid.get()?;
        let (col, row) = self.cursor_cell?;
        let origin = point(g.bounds.origin.x + g.m.cell_w * col as f32, g.bounds.origin.y + g.m.cell_h * row as f32);
        Some(Bounds::new(origin, size(g.m.cell_w, g.m.cell_h)))
    }

    fn character_index_for_point(&mut self, _: Point<Pixels>, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        None
    }
}

impl Focusable for TerminalView {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

/// What the canvas paints this frame.
struct Paint {
    frame: Frame,
    theme: Theme,
    font: Font,
    size: f32,
    m: Metrics,
    focused: bool,
    show_cursor: bool,
    marked: Option<String>,
    /// The cursor shape the settings force, if any.
    cursor_shape: Option<CursorShape>,
    /// The link under the pointer.
    hover: Option<Spans>,
    /// The copy-mode cursor's viewport cell.
    copy_cursor: Option<(u16, u16)>,
    accent: Hsla,
    scrollbar: bool,
    images: Vec<InlineImage>,
    /// The view's rows painted before, brought up to date as this paints.
    painted: Rc<RefCell<RowCache>>,
}

impl Paint {
    /// The cursor to draw (none while hidden or composing), in the shape
    /// the settings force; and the same when it is a focused block, whose
    /// cell's text is drawn on it in the background colour.
    fn cursors(&self) -> (Option<vt::Cursor>, Option<vt::Cursor>) {
        let cursor = self.frame.cursor.filter(|_| self.show_cursor && self.marked.is_none()).map(|mut c| {
            if let Some(shape) = self.cursor_shape {
                c.shape = shape;
            }
            c
        });
        (cursor, cursor.filter(|c| self.focused && c.shape == CursorShape::Block))
    }
}

/// Everything every row's paint is made with: a change repaints them all.
#[derive(Clone, PartialEq)]
struct PaintKey {
    theme: Theme,
    accent: Hsla,
    font: Font,
    size: f32,
    m: Metrics,
}

/// What one row's paint is made from besides the [`PaintKey`]: its cells,
/// the columns a cursor block covers (the terminal's, copy mode's), its
/// search matches and the hovered link's part on it.
#[derive(Clone)]
struct RowKey {
    cells: vt::Row,
    under: [Option<usize>; 2],
    /// Search matches: first column, last column, the selected one.
    tints: Vec<(u16, u16, bool)>,
    /// The hovered link: first column, last column.
    links: Vec<(u16, u16)>,
}

impl PartialEq for RowKey {
    fn eq(&self, other: &RowKey) -> bool {
        // A row the emulator left alone is the same shared row; a row it
        // read again may still hold the same cells.
        (Arc::ptr_eq(&self.cells, &other.cells) || self.cells == other.cells) && (self.under, &self.tints, &self.links) == (other.under, &other.tints, &other.links)
    }
}

/// A row's paint, made once from its [`RowKey`]: background runs, search
/// tints, text and the link underline, in columns.
#[derive(Default)]
struct RowPaint {
    /// First column, columns, colour.
    backgrounds: Vec<(usize, usize, Hsla)>,
    tints: Vec<(usize, usize, Hsla)>,
    texts: Vec<Piece>,
    links: Vec<(usize, usize, Hsla)>,
}

/// Text at a column, shaped on its first paint and then kept.
struct Piece {
    col: usize,
    text: String,
    style: Style,
    kind: PieceKind,
    shaped: Option<ShapedLine>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum PieceKind {
    /// Characters each `advance` cells wide: a run of one style, or a cell
    /// alone (wide, non-ASCII or on a cursor).
    Text { advance: usize },
    /// A Nerd Font icon centred in `room` cells.
    Icon { room: usize },
    /// A powerline separator, drawn as a shape.
    Powerline,
}

/// The rows painted last, by row, and what they were all painted with.
#[derive(Default)]
struct RowCache {
    key: Option<PaintKey>,
    rows: Vec<(RowKey, RowPaint)>,
}

impl RowCache {
    /// Bring every row's paint up to date for `p`: a row whose key
    /// changed is made again, the others kept (with their shaped text).
    /// Gives the rows made again.
    fn update(&mut self, p: &Paint) -> Vec<usize> {
        let key = PaintKey { theme: p.theme.clone(), accent: p.accent, font: p.font.clone(), size: p.size, m: p.m };
        if self.key.as_ref() != Some(&key) {
            self.rows.clear();
            self.key = Some(key);
        }
        let f = &p.frame;
        self.rows.truncate(f.rows.len());
        let (_, block) = p.cursors();
        let mut made = Vec::new();
        for (y, cells) in f.rows.iter().enumerate() {
            let on = |row: u16| row as usize == y;
            let under = [block.filter(|c| on(c.row)).map(|c| c.col as usize), p.copy_cursor.filter(|c| on(c.1)).map(|c| c.0 as usize)];
            let row_key = RowKey {
                cells: cells.clone(),
                under,
                tints: f.search_spans.iter().filter(|s| on(s.row)).map(|s| (s.start, s.end, s.selected)).collect(),
                links: p.hover.iter().flatten().filter(|(row, _, _)| on(*row)).map(|(_, a, b)| (*a, *b)).collect(),
            };
            if let Some((kept, _)) = self.rows.get_mut(y)
                && *kept == row_key
            {
                // The same cells read again: compared by pointer from now on.
                kept.cells = row_key.cells;
                continue;
            }
            let paint = row_paint(&row_key, p);
            if y < self.rows.len() {
                self.rows[y] = (row_key, paint);
            } else {
                self.rows.push((row_key, paint));
            }
            made.push(y);
        }
        made
    }
}

/// A row's paint: backgrounds merged into runs; text in runs of one style,
/// wide and non-ASCII cells alone at their column, so a fallback font's
/// advances can't push later cells off the grid.
fn row_paint(key: &RowKey, p: &Paint) -> RowPaint {
    let row = &key.cells;
    let mut out = RowPaint::default();
    let mut x = 0;
    while x < row.len() {
        let Some(bg) = row[x].bg else {
            x += 1;
            continue;
        };
        let start = x;
        while x < row.len() && row[x].bg == Some(bg) {
            x += 1;
        }
        out.backgrounds.push((start, x - start, color(bg)));
    }
    for &(start, end, selected) in &key.tints {
        let tint = if selected { p.accent.opacity(0.55) } else { p.accent.opacity(0.25) };
        out.tints.push((start as usize, (end - start + 1) as usize, tint));
    }

    let mut run = String::new();
    let mut run_start = 0usize;
    let mut run_style: Option<Style> = None;
    let flush = |run: &mut String, start: usize, style: &Option<Style>, out: &mut RowPaint| {
        if let Some(s) = style
            && (!run.trim().is_empty() || s.underline.is_some() || s.strike)
        {
            out.texts.push(Piece { col: start, text: std::mem::take(run), style: s.clone(), kind: PieceKind::Text { advance: 1 }, shaped: None });
        }
        run.clear();
    };
    let mut x = 0;
    while x < row.len() {
        let cell = &row[x];
        let style = Style::of(cell);
        let under_block = key.under.contains(&Some(x));
        let alone = cell.wide || !cell.text.is_ascii() || under_block;
        if alone || run_style.as_ref() != Some(&style) {
            flush(&mut run, run_start, &run_style, &mut out);
            run_start = x;
            run_style = Some(style.clone());
        }
        if alone {
            if !cell.text.is_empty() {
                let style = if under_block { Style { fg: p.theme.bg, ..style } } else { style };
                let kind = if powerline(&cell.text) {
                    PieceKind::Powerline
                } else if nerd_icon(&cell.text) {
                    // Two cells when a blank one of the same background follows.
                    let next_blank = !cell.wide && row.get(x + 1).is_some_and(|n| n.text.is_empty() && n.bg == cell.bg);
                    PieceKind::Icon { room: if cell.wide || next_blank { 2 } else { 1 } }
                } else {
                    PieceKind::Text { advance: if cell.wide { 2 } else { 1 } }
                };
                out.texts.push(Piece { col: x, text: cell.text.clone(), style, kind, shaped: None });
            }
            run_style = None;
            x += if cell.wide { 2 } else { 1 };
            run_start = x;
            continue;
        }
        run.push_str(if cell.text.is_empty() { " " } else { &cell.text });
        x += 1;
    }
    flush(&mut run, run_start, &run_style, &mut out);

    for &(a, b) in &key.links {
        let fg = row.get(a as usize).map(|c| color(c.fg)).unwrap_or(color(p.theme.fg));
        out.links.push((a as usize, (b - a + 1) as usize, fg));
    }
    out
}

impl TerminalView {
    /// The inline images on screen, uploaded once per image, frame and crop;
    /// uploads no longer on screen are released (images that scroll back
    /// into view come again from the emulator, which keeps them).
    fn inline_images(&mut self, m: Metrics, scale: f32, window: &mut Window) -> Vec<InlineImage> {
        let cache = &mut self.kitty_images;
        let found = self.session.with(|vt| {
            let placements = vt.placements();
            let mut fresh: Vec<(ImageKey, Bgra)> = Vec::new();
            for p in &placements {
                let key = (p.image, p.generation, p.source);
                if !cache.contains_key(&key)
                    && !fresh.iter().any(|(k, _)| *k == key)
                    && let Some(px) = vt.image_bgra(p.image, p.source)
                {
                    fresh.push((key, px));
                }
            }
            (placements, fresh)
        });
        let (placements, fresh) = found.unwrap_or_default();
        for (key, (w, h, bgra)) in fresh {
            if let Some(buf) = image::RgbaImage::from_raw(w, h, bgra) {
                cache.insert(key, Arc::new(RenderImage::new(vec![image::Frame::new(buf)])));
            }
        }
        let mut keep = HashSet::new();
        let mut out = Vec::new();
        for p in &placements {
            let key = (p.image, p.generation, p.source);
            keep.insert(key);
            if let Some(img) = cache.get(&key) {
                let rect = p.pixel_geometry(f32::from(m.cell_w), f32::from(m.cell_h), scale);
                out.push(InlineImage { layer: p.layer(), rect, image: img.clone() });
            }
        }
        let gone: Vec<ImageKey> = cache.keys().filter(|k| !keep.contains(*k)).copied().collect();
        for key in gone {
            if let Some(img) = cache.remove(&key) {
                let _ = window.drop_image(img);
            }
        }
        out
    }
}

impl Render for TerminalView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.reload_settings();
        let p = pal(cx);
        let theme = theme_for(p.dark);
        let m = self.metrics(window);
        let frame = self.session.frame(&theme);
        self.frame_held = frame.held;
        self.cursor_cell = frame.cursor_cell;
        self.cursor_blinks = frame.cursor.is_some_and(|c| c.blinking);
        let focused = self.focus.is_focused(window);
        let show_cursor = self.live && self.copy_mode.is_none() && (!focused || !self.cursor_blinks || self.blink_on);
        let cursor_shape = match self.settings.cursor_style {
            CursorSetting::Default => None,
            CursorSetting::Block => Some(CursorShape::Block),
            CursorSetting::Bar => Some(CursorShape::Bar),
            CursorSetting::Underline => Some(CursorShape::Underline),
        };
        let copy_cursor = self.copy_mode.and_then(|cm| {
            let top = self.session.with(|vt| vt.viewport_top()).flatten()?;
            let row = cm.cursor.1.checked_sub(top)?;
            (row < frame.rows.len() as u32).then_some((cm.cursor.0, row as u16))
        });
        let scrollbar = !frame.scrollbar.at_bottom() || self.sb_hover || self.sb_drag.is_some();
        let images = self.inline_images(m, window.scale_factor(), window);
        let paint = Paint {
            frame,
            theme: theme.clone(),
            font: self.font.clone(),
            size: self.size(),
            m,
            focused,
            show_cursor,
            marked: self.marked.clone(),
            cursor_shape,
            hover: self.hover.as_ref().map(|(h, _)| h.spans.clone()),
            copy_cursor,
            accent: p.accent,
            scrollbar,
            images,
            painted: self.painted.clone(),
        };
        let entity = cx.entity();
        let focus = self.focus.clone();
        let (grid, session) = (self.grid.clone(), self.session.clone());
        let find = self.render_find(window, cx);
        let menu = self.menu.as_ref().map(|m| self.render_menu(m, cx));
        let copied = self.copied_at.map(|_| {
            div()
                .absolute()
                .bottom(px(16.))
                .left_0()
                .right_0()
                .flex()
                .justify_center()
                .child(
                    row_pill(t("term.copied"), &p)
                        .with_animation("term-copied-in", crate::ui::motion::animation(crate::ui::motion::QUICK), |d, v| d.opacity(v)),
                )
        });
        let copy_badge = self.copy_mode.map(|cm| {
            let label = if cm.anchor.is_some() { t("term.copy_mode_selecting") } else { t("term.copy_mode_hint") };
            div().absolute().top(px(8.)).left(px(16.)).child(row_pill(label, &p))
        });
        let pointer_on_link = self.hover.is_some();
        div()
            .debug_selector(|| "terminal".into())
            .id("terminal")
            .key_context("Terminal")
            .track_focus(&self.focus)
            .relative()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .overflow_hidden()
            .p(px(PAD))
            .bg(color(theme.bg))
            .when(pointer_on_link, |d| d.cursor_pointer())
            .when(!pointer_on_link, |d| d.cursor_text())
            .on_key_down(cx.listener(Self::key_down))
            .on_action(cx.listener(|this, _: &FindInTerminal, window, cx| this.open_find(window, cx)))
            .on_action(cx.listener(|this, _: &ToggleCopyMode, _, cx| {
                if this.copy_mode.is_some() {
                    this.leave_copy_mode(cx);
                } else {
                    this.enter_copy_mode(cx);
                }
            }))
            .on_modifiers_changed(cx.listener(Self::modifiers_changed))
            .on_mouse_down(MouseButton::Left, cx.listener(Self::mouse_down))
            .on_mouse_down(MouseButton::Right, cx.listener(Self::mouse_down))
            .on_mouse_down(MouseButton::Middle, cx.listener(Self::mouse_down))
            .on_scroll(cx.listener(Self::scroll_wheel))
            .on_drop(cx.listener(Self::dropped))
            .child(
                canvas(
                    move |bounds, window, _| {
                        // Fit the grid (and the agent's PTY) to the space we got.
                        let cols = (f32::from(bounds.size.width) / f32::from(m.cell_w)).floor().max(1.) as u16;
                        let rows = (f32::from(bounds.size.height) / f32::from(m.cell_h)).floor().max(1.) as u16;
                        // Cells in device pixels, as Ghostty: images and pixel
                        // reports are sharp on HiDPI.
                        let scale = window.scale_factor();
                        let device = |v: Pixels| (f32::from(v) * scale).round().max(1.) as u32;
                        session.resize_px(cols, rows, device(m.cell_w), device(m.cell_h));
                        grid.set(Some(Grid { bounds, m, scale }));
                    },
                    move |bounds, _, window, cx| {
                        paint_terminal(bounds, &paint, window, cx);
                        window.handle_input(&focus, ElementInputHandler::new(bounds, entity.clone()), cx);
                        // Drags and releases count outside the element too.
                        let e = entity.clone();
                        window.on_mouse_event(move |ev: &MouseMoveEvent, phase, _, cx| {
                            if phase == DispatchPhase::Bubble {
                                e.update(cx, |this, cx| this.mouse_move(ev, cx));
                            }
                        });
                        let e = entity;
                        window.on_mouse_event(move |ev: &MouseUpEvent, phase, _, cx| {
                            if phase == DispatchPhase::Bubble {
                                e.update(cx, |this, cx| this.mouse_up(ev, cx));
                            }
                        });
                    },
                )
                .size_full(),
            )
            .children(copy_badge)
            .children(find)
            .children(copied)
            .children(menu)
    }
}

/// A small rounded notice (the "Copied" toast, the copy-mode badge).
fn row_pill(text: String, p: &crate::theme::Pal) -> Div {
    div().px(px(10.)).py(px(4.)).rounded(px(999.)).bg(p.raised).shadow(p.pop_shadow()).text_size(px(12.)).text_color(p.fg).child(text)
}

fn cell_bounds(origin: Point<Pixels>, m: Metrics, col: usize, row: usize, cols: usize) -> Bounds<Pixels> {
    Bounds::new(point(origin.x + m.cell_w * col as f32, origin.y + m.cell_h * row as f32), size(m.cell_w * cols as f32, m.cell_h))
}

#[derive(Clone, Debug, PartialEq)]
struct Style {
    fg: vt::Rgb,
    bold: bool,
    italic: bool,
    faint: bool,
    underline: Option<Underline>,
    underline_color: Option<vt::Rgb>,
    strike: bool,
}

impl Style {
    fn of(c: &vt::Cell) -> Style {
        Style { fg: c.fg, bold: c.bold, italic: c.italic, faint: c.faint, underline: c.underline, underline_color: c.underline_color, strike: c.strike }
    }
}

/// The colours a style's text and lines are drawn in.
fn ink(style: &Style) -> (Hsla, Hsla) {
    let fg = color(style.fg);
    let ink = if style.faint { fg.opacity(vt::FAINT_OPACITY) } else { fg };
    (ink, style.underline_color.map(color).unwrap_or(ink))
}

fn shape_text(text: &str, style: &Style, advance: Option<Pixels>, p: &Paint, window: &Window) -> ShapedLine {
    let font = Font {
        weight: if style.bold { FontWeight::BOLD } else { FontWeight::NORMAL },
        style: if style.italic { FontStyle::Italic } else { FontStyle::Normal },
        ..p.font.clone()
    };
    let (color, line_color) = ink(style);
    // Single and curly underlines are the text system's; the others are
    // drawn after.
    let underline = match style.underline {
        Some(Underline::Single) => Some(UnderlineStyle { thickness: px(1.), color: Some(line_color), wavy: false }),
        Some(Underline::Curly) => Some(UnderlineStyle { thickness: px(1.), color: Some(line_color), wavy: true }),
        _ => None,
    };
    let run = TextRun { len: text.len(), font, color, background_color: None, underline, strikethrough: style.strike.then_some(StrikethroughStyle { thickness: px(1.), color: Some(color) }) };
    window.text_system().shape_line(SharedString::from(text.to_string()), px(p.size), &[run], advance)
}

/// Shaped text painted at `at`, with the underlines the text system
/// doesn't draw.
fn paint_shaped(shaped: &ShapedLine, style: &Style, at: Point<Pixels>, advance: Option<Pixels>, p: &Paint, window: &mut Window, cx: &mut App) {
    let _ = shaped.paint(at, p.m.cell_h, TextAlign::Left, None, window, cx);
    if let Some(kind @ (Underline::Double | Underline::Dotted | Underline::Dashed)) = style.underline {
        let cells = advance.map(|a| a * shaped.text.chars().count() as f32).unwrap_or(shaped.width);
        paint_underline(kind, ink(style).1, at, cells, p.m, window);
    }
}

fn paint_text(text: &str, style: &Style, at: Point<Pixels>, advance: Option<Pixels>, p: &Paint, window: &mut Window, cx: &mut App) {
    let shaped = shape_text(text, style, advance, p, window);
    paint_shaped(&shaped, style, at, advance, p, window, cx);
}

/// Double, dotted and dashed underlines as quads under the text.
fn paint_underline(kind: Underline, color: Hsla, at: Point<Pixels>, width: Pixels, m: Metrics, window: &mut Window) {
    let y = at.y + m.cell_h - px(3.);
    let thick = px(1.);
    match kind {
        Underline::Double => {
            window.paint_quad(fill(Bounds::new(point(at.x, y - px(2.)), size(width, thick)), color));
            window.paint_quad(fill(Bounds::new(point(at.x, y), size(width, thick)), color));
        }
        Underline::Dotted | Underline::Dashed => {
            let (on, step): (f32, f32) = if kind == Underline::Dotted { (1., 2.) } else { (3., 5.) };
            let mut x = 0.;
            while x < f32::from(width) {
                let w = on.min(f32::from(width) - x);
                window.paint_quad(fill(Bounds::new(point(at.x + px(x), y), size(px(w), thick)), color));
                x += step;
            }
        }
        _ => window.paint_quad(fill(Bounds::new(point(at.x, y), size(width, thick)), color)),
    }
}

/// A Nerd Font icon (private-use code points, the IEC power symbols).
fn nerd_icon(text: &str) -> bool {
    text.chars().next().is_some_and(|c| matches!(c as u32, 0xe000..=0xf8ff | 0xf0000..=0xffffd | 0x23fb..=0x23fe | 0x2b58))
}

/// An icon from the bundled symbols font, scaled to fit `room` (one cell, or
/// two when a blank cell follows, as Ghostty does) and centred there: the
/// font's glyphs are a full em wide, wider than a cell.
fn shape_icon(text: &str, style: &Style, room: Pixels, p: &Paint, window: &Window) -> ShapedLine {
    let font = Font { family: crate::fonts::SYMBOLS.into(), fallbacks: None, ..p.font.clone() };
    let run = TextRun {
        len: text.len(),
        font: Font { weight: FontWeight::NORMAL, style: FontStyle::Normal, ..font },
        color: ink(style).0,
        background_color: None,
        underline: None,
        strikethrough: None,
    };
    window.text_system().shape_line(SharedString::from(text.to_string()), icon_size(room, p), &[run], None)
}

fn icon_size(room: Pixels, p: &Paint) -> Pixels {
    room.min(px(p.size))
}

/// A powerline separator (U+E0B0–E0BF).
fn powerline(text: &str) -> bool {
    text.chars().next().is_some_and(|c| (0xe0b0..=0xe0bf).contains(&(c as u32)))
}

/// Powerline separators (U+E0B0–E0BF) drawn as shapes that fill the cell,
/// so a prompt's segments meet without gaps whatever the font's metrics.
fn paint_powerline(text: &str, cell: Bounds<Pixels>, fg: Hsla, window: &mut Window) -> bool {
    let Some(code) = text.chars().next().map(|c| c as u32).filter(|c| (0xe0b0..=0xe0bf).contains(c)) else { return false };
    let (l, t, r, b) = (cell.left(), cell.top(), cell.right(), cell.bottom());
    let mid = t + cell.size.height / 2.;
    let solid = code % 2 == 0;
    let mut pb = if solid { PathBuilder::fill() } else { PathBuilder::stroke(px(1.)) };
    let radii = point(cell.size.width, cell.size.height / 2.);
    match code & !1 {
        // ▶ and ◀, solid or as a chevron.
        0xe0b0 => pb.add_polygon(&[point(l, t), point(r, mid), point(l, b)], solid),
        0xe0b2 => pb.add_polygon(&[point(r, t), point(l, mid), point(r, b)], solid),
        // Half circles bulging right and left.
        0xe0b4 => {
            pb.move_to(point(l, t));
            pb.arc_to(radii, px(0.), false, true, point(l, b));
            if solid {
                pb.close();
            }
        }
        0xe0b6 => {
            pb.move_to(point(r, t));
            pb.arc_to(radii, px(0.), false, false, point(r, b));
            if solid {
                pb.close();
            }
        }
        // Corner triangles; the odd ones are the diagonal between them.
        0xe0b8 => match solid {
            true => pb.add_polygon(&[point(l, t), point(r, b), point(l, b)], true),
            false => pb.add_polygon(&[point(l, t), point(r, b)], false),
        },
        0xe0ba => match solid {
            true => pb.add_polygon(&[point(r, t), point(r, b), point(l, b)], true),
            false => pb.add_polygon(&[point(r, t), point(l, b)], false),
        },
        0xe0bc => match solid {
            true => pb.add_polygon(&[point(l, t), point(r, t), point(l, b)], true),
            false => pb.add_polygon(&[point(r, t), point(l, b)], false),
        },
        _ => match solid {
            true => pb.add_polygon(&[point(l, t), point(r, t), point(r, b)], true),
            false => pb.add_polygon(&[point(l, t), point(r, b)], false),
        },
    }
    if let Ok(path) = pb.build() {
        window.paint_path(path, fg);
    }
    true
}

/// The inline images of one layer, clipped to the terminal.
fn paint_images(layer: ImageLayer, bounds: Bounds<Pixels>, p: &Paint, window: &mut Window) {
    for img in p.images.iter().filter(|i| i.layer == layer) {
        let [x, y, w, h] = img.rect;
        let at = Bounds::new(bounds.origin + point(px(x), px(y)), size(px(w), px(h)));
        let _ = window.paint_image(bounds, at, Corners::default(), img.image.clone(), 0, false);
    }
}

fn paint_terminal(bounds: Bounds<Pixels>, p: &Paint, window: &mut Window, cx: &mut App) {
    let (o, m, f) = (bounds.origin, p.m, &p.frame);
    // Each row's paint is made again only when the row changed (`RowCache`).
    let mut cache = p.painted.borrow_mut();
    cache.update(p);
    let rows = &mut cache.rows;
    window.paint_quad(fill(bounds, color(p.theme.bg)));
    paint_images(ImageLayer::BelowBackground, bounds, p, window);

    // Backgrounds, merged into runs.
    for (y, (_, row)) in rows.iter().enumerate() {
        for &(x, n, bg) in &row.backgrounds {
            window.paint_quad(fill(cell_bounds(o, m, x, y, n), bg));
        }
    }
    paint_images(ImageLayer::BelowText, bounds, p, window);

    // Search matches (the selected one stronger), under the text.
    for (y, (_, row)) in rows.iter().enumerate() {
        for &(x, n, tint) in &row.tints {
            window.paint_quad(fill(cell_bounds(o, m, x, y, n), tint).corner_radii(px(2.)));
        }
    }

    let (cursor, block) = p.cursors();
    if let Some(c) = block {
        let wide = f.rows.get(c.row as usize).and_then(|r| r.get(c.col as usize)).is_some_and(|cell| cell.wide);
        window.paint_quad(fill(cell_bounds(o, m, c.col as usize, c.row as usize, if wide { 2 } else { 1 }), color(c.color)));
    }
    // The copy-mode cursor: a filled accent block, its cell's text on it.
    if let Some((cx_, cy)) = p.copy_cursor {
        window.paint_quad(fill(cell_bounds(o, m, cx_ as usize, cy as usize, 1), p.accent.opacity(0.85)));
    }

    // Text, shaped on its first paint and then kept.
    for (y, (_, row)) in rows.iter_mut().enumerate() {
        let top = o.y + m.cell_h * y as f32;
        for piece in &mut row.texts {
            let at = point(o.x + m.cell_w * piece.col as f32, top);
            match piece.kind {
                PieceKind::Powerline => {
                    paint_powerline(&piece.text, Bounds::new(at, size(m.cell_w, m.cell_h)), ink(&piece.style).0, window);
                }
                PieceKind::Icon { room } => {
                    let room = m.cell_w * room as f32;
                    let shaped = piece.shaped.get_or_insert_with(|| shape_icon(&piece.text, &piece.style, room, p, window));
                    let _ = shaped.paint(point(at.x + (room - icon_size(room, p)) / 2., at.y), m.cell_h, TextAlign::Left, None, window, cx);
                }
                PieceKind::Text { advance } => {
                    let advance = Some(m.cell_w * advance as f32);
                    let shaped = piece.shaped.get_or_insert_with(|| shape_text(&piece.text, &piece.style, advance, p, window));
                    paint_shaped(shaped, &piece.style, at, advance, p, window, cx);
                }
            }
        }
    }
    paint_images(ImageLayer::AboveText, bounds, p, window);

    // The link under the pointer is underlined (link hover).
    for (y, (_, row)) in rows.iter().enumerate() {
        for &(x, n, fg) in &row.links {
            let at = point(o.x + m.cell_w * x as f32, o.y + m.cell_h * y as f32 + m.cell_h - px(2.));
            window.paint_quad(fill(Bounds::new(at, size(m.cell_w * n as f32, px(1.))), fg));
        }
    }
    drop(cache);

    // Cursor shapes other than a focused block.
    if let Some(c) = cursor.filter(|_| block.is_none()) {
        let cb = cell_bounds(o, m, c.col as usize, c.row as usize, 1);
        let thick = px(2.);
        let shape = if p.focused { c.shape } else { CursorShape::Hollow };
        match shape {
            CursorShape::Bar => window.paint_quad(fill(Bounds::new(cb.origin, size(thick, m.cell_h)), color(c.color))),
            CursorShape::Underline => window.paint_quad(fill(Bounds::new(point(cb.origin.x, cb.origin.y + m.cell_h - thick), size(m.cell_w, thick)), color(c.color))),
            CursorShape::Hollow | CursorShape::Block => window.paint_quad(outline(cb, color(c.color), BorderStyle::Solid)),
        }
    }

    // IME composition at the cursor.
    if let (Some(text), Some((col, row))) = (&p.marked, f.cursor_cell) {
        let at = point(o.x + m.cell_w * col as f32, o.y + m.cell_h * row as f32);
        let style = Style { fg: p.theme.fg, bold: false, italic: false, faint: false, underline: Some(Underline::Single), underline_color: None, strike: false };
        let cells: usize = text.chars().map(|ch| if ch.is_ascii() { 1 } else { 2 }).sum();
        window.paint_quad(fill(Bounds::new(at, size(m.cell_w * cells as f32, m.cell_h)), color(p.theme.bg)));
        paint_text(text, &style, at, None, p, window, cx);
    }

    // Where the viewport is in the history: while scrolled back, or when
    // the pointer is over the scrollbar (its thumb drags).
    let sb = f.scrollbar;
    if p.scrollbar && sb.total > sb.len {
        let h = f32::from(bounds.size.height);
        let thumb_h = (h * sb.len as f32 / sb.total as f32).max(24.);
        let top = (h - thumb_h) * sb.offset as f32 / (sb.total - sb.len) as f32;
        let thumb = Bounds::new(point(bounds.origin.x + bounds.size.width - px(5.), bounds.origin.y + px(top)), size(px(4.), px(thumb_h)));
        window.paint_quad(fill(thumb, color(p.theme.fg).opacity(0.35)).corner_radii(px(2.)));
    }
}

/// Lines to scroll the history while a selection drag is `y` px from the
/// grid's top: none inside it, one a step just outside, up to five farther
/// out (`selection_scroll_lines`). Negative: up into the history.
fn selection_scroll_lines(y: f32, cell_h: f32, rows: u16) -> isize {
    let height = cell_h * rows as f32;
    let outside = if y < 0.0 {
        y
    } else if y >= height {
        y - height + 1.0
    } else {
        return 0;
    };
    (outside / cell_h).abs().ceil().clamp(1.0, 5.0) as isize * if outside < 0.0 { -1 } else { 1 }
}

/// Whole lines for one scroll event (positive: up, into the history),
/// times the terminal scroll speed setting. A touchpad sends many small moves: they add up
/// in `scrolled` to a line before one scrolls, and each gesture starts from
/// nothing; the sum stays under a screen, so turning back is quick. A macOS
/// wheel reports ticks, a slow notch as a fraction: an event is at least one
/// tick, times Ghostty's wheel multiplier of 3.
fn wheel_lines(scrolled: &mut f32, delta: ScrollDelta, phase: TouchPhase, cell_h: f32, rows: u16, speed: f32) -> i32 {
    let speed = if speed.is_finite() && speed > 0.0 { speed } else { 1.0 };
    let lines = match delta {
        ScrollDelta::Lines(p) if cfg!(target_os = "macos") => {
            return if p.y == 0.0 { 0 } else { (p.y.signum() * (p.y.abs().max(1.0) * 3.0 * speed).max(1.0)).trunc() as i32 };
        }
        ScrollDelta::Lines(p) => p.y * speed,
        ScrollDelta::Pixels(p) => f32::from(p.y) / cell_h.max(1.0) * speed,
    };
    match phase {
        TouchPhase::Started => {
            *scrolled = 0.0;
            0
        }
        TouchPhase::Moved => {
            let before = scrolled.trunc() as i32;
            *scrolled += lines;
            let after = scrolled.trunc() as i32;
            *scrolled %= (rows as f32).max(1.0);
            after - before
        }
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::{ScrollDelta, TouchPhase, is_image, link_mods, nerd_icon, point, px, selection_scroll_lines, app_theme, vt, wheel_lines};

    #[test]
    fn selection_autoscroll_runs_only_outside_the_grid_and_caps_speed() {
        // 10 rows of 20 px.
        assert_eq!(selection_scroll_lines(0.0, 20.0, 10), 0);
        assert_eq!(selection_scroll_lines(199.0, 20.0, 10), 0);
        assert_eq!(selection_scroll_lines(-1.0, 20.0, 10), -1);
        assert_eq!(selection_scroll_lines(-45.0, 20.0, 10), -3);
        assert_eq!(selection_scroll_lines(200.0, 20.0, 10), 1);
        assert_eq!(selection_scroll_lines(5000.0, 20.0, 10), 5);
        assert_eq!(selection_scroll_lines(-5000.0, 20.0, 10), -5);
    }

    #[test]
    fn wheel_and_touchpad_moves_add_up_to_whole_lines() {
        let mut s = 0.0;
        let moved = TouchPhase::Moved;
        if !cfg!(target_os = "macos") {
            // A Windows/Linux wheel notch: three lines, none lost or capped.
            assert_eq!(wheel_lines(&mut s, ScrollDelta::Lines(point(0.0, 3.0)), moved, 16.0, 40, 1.0), 3);
            assert_eq!(wheel_lines(&mut s, ScrollDelta::Lines(point(0.0, -12.0)), moved, 16.0, 40, 1.0), -12);
            // The scroll speed setting multiplies it.
            let mut s = 0.0;
            assert_eq!(wheel_lines(&mut s, ScrollDelta::Lines(point(0.0, 3.0)), moved, 16.0, 40, 2.0), 6);
        }
        // A touchpad gesture: small pixel moves add up; a new one starts clean.
        let mut s = 0.0;
        assert_eq!(wheel_lines(&mut s, ScrollDelta::Pixels(point(px(0.0), px(6.0))), TouchPhase::Started, 16.0, 40, 1.0), 0);
        assert_eq!(wheel_lines(&mut s, ScrollDelta::Pixels(point(px(0.0), px(6.0))), moved, 16.0, 40, 1.0), 0);
        assert_eq!(wheel_lines(&mut s, ScrollDelta::Pixels(point(px(0.0), px(6.0))), moved, 16.0, 40, 1.0), 0);
        assert_eq!(wheel_lines(&mut s, ScrollDelta::Pixels(point(px(0.0), px(6.0))), moved, 16.0, 40, 1.0), 1);
        assert_eq!(wheel_lines(&mut s, ScrollDelta::Pixels(point(px(0.0), px(6.0))), TouchPhase::Ended, 16.0, 40, 1.0), 0);
        assert_eq!(wheel_lines(&mut s, ScrollDelta::Pixels(point(px(0.0), px(1.0))), TouchPhase::Started, 16.0, 40, 1.0), 0);
        assert_eq!(s, 0.0);
    }

    /// The contrast safety net leaves the app's own terminal colours alone in
    /// both themes (plain and faint), and only catches what would vanish.
    #[test]
    fn app_palettes_pass_the_contrast_net_unchanged() {
        for dark in [false, true] {
            // The app's own colours, whatever terminal theme this machine's
            // settings choose.
            let theme = app_theme(dark);
            let mut t = vt::Vt::new(40, 4);
            t.set_theme(&theme);
            // Colours 1-15 (0 is the background's own colour in the dark theme).
            let mut sample = String::from("\x1b[mX");
            for i in 1..16 {
                sample.push_str(&format!("\x1b[38;5;{i}mX"));
            }
            sample.push_str("\x1b[m\r\n\x1b[2mX\x1b[2;90mX\x1b[2;37mX\x1b[m");
            t.write(sample.as_bytes());
            let f = t.frame();
            assert_eq!(f.rows[0][0].fg, theme.fg, "dark={dark}");
            for i in 1..16 {
                assert_eq!(f.rows[0][i].fg, theme.palette16[i], "dark={dark} colour {i}");
            }
            assert_eq!([f.rows[1][0].fg, f.rows[1][1].fg, f.rows[1][2].fg], [theme.fg, theme.palette16[8], theme.palette16[7]], "dark={dark} faint");
        }
        assert!(nerd_icon("\u{f07b}") && nerd_icon("\u{f0001}") && nerd_icon("\u{23fb}") && !nerd_icon("a") && !nerd_icon("\u{2500}"));
    }

    #[test]
    fn link_key_and_image_chips() {
        use gpui_kit::Modifiers;
        let ctrl = Modifiers { control: true, ..Default::default() };
        let cmd = Modifiers { platform: true, ..Default::default() };
        let (mine, other) = if cfg!(target_os = "macos") { (cmd, ctrl) } else { (ctrl, cmd) };
        assert!(link_mods(&mine) && !link_mods(&other));
        assert!(!link_mods(&Modifiers { shift: true, ..mine }));
        assert!(is_image(std::path::Path::new("/a/shot.PNG")) && !is_image(std::path::Path::new("/a/notes.txt")));
    }

    /// What the canvas would paint for `t`'s frame: focused, cursor shown.
    fn paint_of(t: &mut vt::Vt, cache: &std::rc::Rc<std::cell::RefCell<super::RowCache>>) -> super::Paint {
        super::Paint {
            frame: t.frame(),
            theme: app_theme(false),
            font: super::make_font(&Default::default()),
            size: 13.,
            m: super::Metrics { cell_w: px(8.), cell_h: px(17.) },
            focused: true,
            show_cursor: true,
            marked: None,
            cursor_shape: None,
            hover: None,
            copy_cursor: None,
            accent: gpui_kit::hsla(0.6, 0.7, 0.5, 1.),
            scrollbar: false,
            images: Vec::new(),
            painted: cache.clone(),
        }
    }

    /// A row's paint, without its shaped text, to compare.
    type Flat = (Vec<(usize, usize, gpui_kit::Hsla)>, Vec<(usize, usize, gpui_kit::Hsla)>, Vec<(usize, String, super::Style, super::PieceKind)>, Vec<(usize, usize, gpui_kit::Hsla)>);

    fn flat(r: &super::RowPaint) -> Flat {
        (r.backgrounds.clone(), r.tints.clone(), r.texts.iter().map(|t| (t.col, t.text.clone(), t.style.clone(), t.kind)).collect(), r.links.clone())
    }

    /// A row is painted again when anything it shows changes (its cells, a
    /// selection, search matches, the hovered link, the cursor on it) and
    /// every row when the theme, accent, font, size or cell size does; the
    /// others keep last frame's paint, and kept paint is always what the
    /// row would paint now.
    #[test]
    fn rows_are_painted_again_only_when_what_they_show_changes() {
        let cache = std::rc::Rc::default();
        let mut t = vt::Vt::new(30, 6);
        t.write(b"\x1b[41mred\x1b[m plain\r\nsecond \xe7\x95\x8c \xee\x82\xb0 \xef\x81\xbb\r\nthird\r\nfourth\r\nfifth https://example.com\r\n$ ");
        let check = |p: &super::Paint, want: &[usize], what: &str| {
            let made = p.painted.borrow_mut().update(p);
            assert_eq!(made, want, "{what}");
            let cache = p.painted.borrow();
            assert_eq!(cache.rows.len(), p.frame.rows.len(), "{what}");
            for (key, paint) in &cache.rows {
                assert!(flat(paint) == flat(&super::row_paint(key, p)), "{what}: kept paint is stale");
            }
        };
        let p = paint_of(&mut t, &cache);
        check(&p, &[0, 1, 2, 3, 4, 5], "first frame");
        let p = paint_of(&mut t, &cache);
        check(&p, &[], "nothing changed");
        {
            let c = cache.borrow();
            let second = flat(&c.rows[1].1);
            assert!(second.2.iter().any(|(col, text, _, kind)| *col == 7 && text == "界" && *kind == super::PieceKind::Text { advance: 2 }), "{:?}", second.2);
            assert!(second.2.iter().any(|(col, _, _, kind)| *col == 10 && *kind == super::PieceKind::Powerline));
            assert!(second.2.iter().any(|(col, _, _, kind)| *col == 12 && *kind == super::PieceKind::Icon { room: 2 }));
            assert_eq!(c.rows[0].1.backgrounds.len(), 1);
        }
        // Cells: output on row 2 (the cursor stays on row 5).
        t.write(b"\x1b7\x1b[3;1H\x1b[32mTHIRD\x1b8");
        let p = paint_of(&mut t, &cache);
        check(&p, &[2], "content");
        // A selection on row 3.
        t.select_cells((0, 3), (3, 3));
        let p = paint_of(&mut t, &cache);
        check(&p, &[3], "selection");
        t.clear_selection();
        let p = paint_of(&mut t, &cache);
        check(&p, &[3], "selection cleared");
        // Search matches on row 1, then the selected one.
        let mut p = paint_of(&mut t, &cache);
        p.frame.search_spans = vec![vt::SearchSpan { row: 1, start: 0, end: 5, selected: false }];
        check(&p, &[1], "search match");
        p.frame.search_spans[0].selected = true;
        check(&p, &[1], "selected match");
        assert_eq!(cache.borrow().rows[1].1.tints, [(0, 6, p.accent.opacity(0.55))]);
        p.frame.search_spans.clear();
        check(&p, &[1], "search closed");
        // The hovered link on row 4.
        p.hover = Some(vec![(4, 6, 24)]);
        check(&p, &[4], "hover");
        assert_eq!(cache.borrow().rows[4].1.links.len(), 1);
        p.hover = None;
        check(&p, &[4], "hover gone");
        // The cursor: its block hides (blink), comes back, unfocused; the
        // copy-mode cursor.
        p.show_cursor = false;
        check(&p, &[5], "cursor hidden");
        p.show_cursor = true;
        check(&p, &[5], "cursor shown");
        p.focused = false;
        check(&p, &[5], "unfocused");
        p.copy_cursor = Some((2, 0));
        check(&p, &[0], "copy cursor");
        p.copy_cursor = Some((2, 1));
        check(&p, &[0, 1], "copy cursor moved");
        // What every row is painted with.
        let all = [0, 1, 2, 3, 4, 5];
        p.theme = app_theme(true);
        check(&p, &all, "theme");
        p.accent = gpui_kit::hsla(0.1, 0.7, 0.5, 1.);
        check(&p, &all, "accent");
        p.font = gpui_kit::font("Menlo");
        check(&p, &all, "font");
        p.size = 15.;
        check(&p, &all, "size");
        p.m.cell_h = px(19.);
        check(&p, &all, "cell size");
        // Scrolling back moves every row.
        t.write(b"\r\n1\r\n2\r\n3");
        t.scroll(-2);
        let mut p = paint_of(&mut t, &cache);
        p.theme = app_theme(true);
        p.accent = gpui_kit::hsla(0.1, 0.7, 0.5, 1.);
        p.font = gpui_kit::font("Menlo");
        p.size = 15.;
        p.m.cell_h = px(19.);
        let made = cache.borrow_mut().update(&p);
        assert!(made.len() >= 5, "{made:?}");
        // A smaller grid keeps only its rows.
        t.resize(30, 3, 8, 17);
        let p = paint_of(&mut t, &cache);
        cache.borrow_mut().update(&p);
        assert_eq!(cache.borrow().rows.len(), 3);
    }

    /// A 200×60 screen as an agent leaves it: coloured, styled rows.
    fn busy_screen() -> String {
        let mut s = String::new();
        for i in 0..120 {
            s.push_str(&format!("\x1b[1;32m{i:>4}\x1b[0m \x1b[38;5;{}msrc/vt/frame.rs\x1b[0m:\x1b[33m{}\x1b[0m {} \x1b[7m rev \x1b[0m {}\r\n", i % 200, i * 7, "lorem ipsum dolor sit amet ".repeat(4), "界".repeat(10)));
        }
        s
    }

    /// A terminal view of `cols`×`rows` in a test window, over a quiet
    /// shell (`sleep`) that `screen` was written into.
    fn terminal_window(cols: u16, rows: u16, screen: &str) -> (gpui_kit::VisualTestContext, gpui_kit::Entity<super::TerminalView>, std::sync::Arc<cosmo_core::term::TermSession>) {
        use gpui_kit::{AppContext as _, TestAppContext, VisualTestContext, size};
        let session = cosmo_core::term::TermSession::spawn("/bin/sh", &["-c".into(), "sleep 600".into()], &std::env::temp_dir(), &[], cols, rows).expect("shell");
        session.preload(screen.as_bytes());
        let mut cx = TestAppContext::single();
        cx.update(|cx| {
            gpui_kit::init(cx);
            crate::fonts::register(cx);
            crate::theme::apply(cosmo_core::config::ThemePref::Light, None, cx);
        });
        let slot: std::rc::Rc<std::cell::RefCell<Option<gpui_kit::Entity<super::TerminalView>>>> = Default::default();
        let (s2, shown) = (slot.clone(), session.clone());
        /// The window's whole area for the terminal.
        struct Host(gpui_kit::Entity<super::TerminalView>);
        impl gpui_kit::Render for Host {
            fn render(&mut self, _: &mut gpui_kit::Window, _: &mut gpui_kit::Context<Self>) -> impl gpui_kit::IntoElement {
                use gpui_kit::{ParentElement as _, Styled as _};
                gpui_kit::div().size_full().flex().flex_col().child(self.0.clone())
            }
        }
        let window = cx.add_window(move |window, cx| {
            let view = cx.new(|cx| super::TerminalView::new(shown, true, window, cx));
            *s2.borrow_mut() = Some(view.clone());
            Host(view)
        });
        let view = slot.borrow_mut().take().expect("terminal view");
        let mut vcx = VisualTestContext::from_window(window.into(), &cx);
        vcx.run_until_parked();
        let m = vcx.update(|window, cx| view.update(cx, |v, _| v.metrics(window)));
        let pad = 2. * super::PAD + 0.5;
        vcx.simulate_resize(size(m.cell_w * cols as f32 + px(pad), m.cell_h * rows as f32 + px(pad)));
        vcx.run_until_parked();
        vcx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
        (vcx, view, session)
    }

    /// How long a 200×60 terminal takes to paint (run with `cargo test -p
    /// cosmo-app --bin cosmo-desktop terminal_paint_timings -- --ignored
    /// --nocapture`, debug or `--release`): nothing changed, one row
    /// changed, everything (a new theme). The test platform shapes no
    /// glyphs: this is the view's own work, not the text system's.
    #[test]
    #[ignore]
    fn terminal_paint_timings() {
        let (mut vcx, _view, session) = terminal_window(200, 60, &busy_screen());
        assert_eq!(session.with(|vt| vt.size()), Some((200, 60)));
        let mut time = |label: &str, n: u32, change: &dyn Fn(u32)| {
            let start = std::time::Instant::now();
            for i in 0..n {
                change(i);
                vcx.update(|window, cx| {
                    window.refresh();
                    window.draw(cx).clear(cx);
                });
            }
            println!("{label:<40} {:>8.3} ms/frame", start.elapsed().as_secs_f64() * 1000. / n as f64);
        };
        time("200x60, nothing changed", 200, &|_| {});
        time("200x60, one row changed", 200, &|i| session.preload(format!("\x1b[30;1H\x1b[2K\x1b[35mrow {i}\x1b[0m").as_bytes()));
        time("200x60, all rows (selection)", 100, &|i| {
            session.edit(|vt| if i % 2 == 0 { vt.select_cells((0, 0), (199, 59)) } else { vt.clear_selection() });
        });
        session.kill();
    }
}
