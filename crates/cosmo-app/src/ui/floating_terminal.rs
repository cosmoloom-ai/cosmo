//! Floating terminal: a panel of shell tabs over the app, not tied
//! to a workspace or worktree. Ctrl+Alt+A (Cmd+Option+A on macOS) shows it,
//! focuses it when it is open but not focused, and hides it when it is;
//! the shells keep running while it is hidden. New shells start in the
//! folder Settings › Terminal names (`~` by default); a tab
//! goes when its shell exits (popup closes with its command).
//! Plugin panes (`[[panes]]`, `cosmo plugin pane open`) open here
//! as tabs with the pane's title; a popup with a `width` / `height` sizes
//! the panel while its tab is the active one.

use crate::theme::pal;
use crate::ui::terminal::TerminalView;
use crate::ui::*;
use cosmo_core::plugin_runtime::PaneLaunch;
use cosmo_core::plugins::{PanePlacement, PopupSize};
use cosmo_core::term::{self, TermSession};
use cosmo_core::term_settings;
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::sync::Arc;
use std::time::Duration;

actions!(floating_terminal, [ToggleFloatingTerminal]);

/// The toggle's handler (its key, Mod+Alt+A, is in `keymap`'s table).
pub fn bind_keys(cx: &mut App) {
    // The keys are bound again when `keybindings.json` changes: the
    // handler only once, or a press would toggle twice.
    if cx.try_global::<Registered>().is_some() {
        return;
    }
    cx.set_global(Registered);
    cx.on_action(|_: &ToggleFloatingTerminal, cx| {
        cx.default_global::<Floating>().toggle = true;
        cx.refresh_windows();
    });
}

struct Registered;

impl Global for Registered {}

/// The panel, made when first shown, and whether it shows.
#[derive(Default)]
struct Floating {
    panel: Option<Entity<FloatingTerminal>>,
    shown: bool,
    /// The key was pressed: decide at the next frame (it needs the window).
    toggle: bool,
    /// Plugin panes to open at the next frame.
    pending: Vec<PaneLaunch>,
}

/// Open a plugin's pane: a tab of the panel running its command, shown
/// and focused.
pub fn open_plugin_pane(launch: PaneLaunch, cx: &mut App) {
    cx.default_global::<Floating>().pending.push(launch);
    cx.refresh_windows();
}

impl Global for Floating {}

/// The panel for the app's root view, when it shows.
pub fn render(window: &mut Window, cx: &mut App) -> Option<AnyElement> {
    let pending = std::mem::take(&mut cx.default_global::<Floating>().pending);
    if !pending.is_empty() {
        let panel = match cx.global::<Floating>().panel.clone() {
            Some(p) => p,
            None => {
                let p = cx.new(|cx| FloatingTerminal::new(window, cx));
                cx.global_mut::<Floating>().panel = Some(p.clone());
                p
            }
        };
        panel.update(cx, |p, cx| {
            for launch in pending {
                p.add_plugin_tab(launch, window, cx);
            }
        });
        cx.global_mut::<Floating>().shown = true;
    }
    if cx.default_global::<Floating>().toggle {
        cx.global_mut::<Floating>().toggle = false;
        let panel = match cx.global::<Floating>().panel.clone() {
            Some(p) => p,
            None => {
                let p = cx.new(|cx| FloatingTerminal::new(window, cx));
                cx.global_mut::<Floating>().panel = Some(p.clone());
                p
            }
        };
        let shown = cx.global::<Floating>().shown;
        let focused = panel.read(cx).focus.contains_focused(window, cx);
        if shown && focused {
            cx.global_mut::<Floating>().shown = false;
        } else {
            cx.global_mut::<Floating>().shown = true;
            panel.update(cx, |p, cx| {
                if p.tabs.is_empty() {
                    p.add_tab(window, cx);
                }
                p.focus_pending = true;
                cx.notify();
            });
        }
    }
    let f = cx.global::<Floating>();
    let panel = f.panel.clone().filter(|_| f.shown)?;
    if panel.read(cx).tabs.is_empty() {
        cx.global_mut::<Floating>().shown = false;
        return None;
    }
    // A plugin popup with a size: centred, that size (popup
    // `width` / `height`: cells, or a share of the area).
    let size = panel.read(cx).tabs.get(panel.read(cx).active).and_then(|t| t.size.clone());
    if let Some((w, h)) = size {
        let vp = window.viewport_size();
        let (vw, vh) = (f32::from(vp.width), f32::from(vp.height));
        let width = w.and_then(|w| w.of(vw, 8.4)).unwrap_or(vw / 2.0).clamp(320.0_f32.min(vw), (vw - 32.0).max(320.0));
        let height = h.and_then(|h| h.of(vh, 18.0)).map(|h| h + 40.0).unwrap_or(vh / 2.0).clamp(200.0_f32.min(vh), (vh - 32.0).max(200.0));
        return Some(div().absolute().top(px((vh - height) / 2.0)).left(px((vw - width) / 2.0)).w(px(width)).h(px(height)).child(panel).into_any_element());
    }
    Some(div().absolute().top(px(56.)).bottom(px(24.)).left(px(96.)).right(px(96.)).child(panel).into_any_element())
}

/// One tab: its session, its view, and for a plugin pane its title and
/// popup size.
struct Tab {
    session: Arc<TermSession>,
    view: Entity<TerminalView>,
    title: Option<String>,
    size: Option<(Option<PopupSize>, Option<PopupSize>)>,
}

pub struct FloatingTerminal {
    focus: FocusHandle,
    tabs: Vec<Tab>,
    active: usize,
    focus_pending: bool,
    _tasks: Vec<Task<()>>,
}

impl FloatingTerminal {
    fn new(_window: &mut Window, cx: &mut Context<Self>) -> Self {
        // Tabs whose shell exited go.
        let reap = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(500)).await;
                let alive = this.update(cx, |this, cx| {
                    let before = this.tabs.len();
                    this.tabs.retain(|t| t.session.try_wait().is_none());
                    if this.tabs.len() != before {
                        this.active = this.active.min(this.tabs.len().saturating_sub(1));
                        cx.refresh_windows();
                        cx.notify();
                    }
                });
                if alive.is_err() {
                    break;
                }
            }
        });
        Self { focus: cx.focus_handle(), tabs: Vec::new(), active: 0, focus_pending: true, _tasks: vec![reap] }
    }

    fn add_tab(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let s = term_settings::get();
        let dir = term_settings::expand_home(s.floating_cwd.trim());
        let dir = if dir.is_dir() { dir } else { term_settings::home().unwrap_or_else(std::env::temp_dir) };
        let (program, args) = cosmo_core::shells::default_shell();
        let (cols, rows) = term::start_size();
        match TermSession::spawn(&program, &args, &dir, &[], cols, rows) {
            Ok(session) => {
                let view = cx.new(|cx| {
                    let mut v = TerminalView::new(session.clone(), true, window, cx);
                    v.set_cwd(dir.clone());
                    v
                });
                self.tabs.push(Tab { session, view, title: None, size: None });
                self.active = self.tabs.len() - 1;
                self.focus_pending = true;
            }
            Err(e) => cosmo_core::store::log_warn(&format!("floating terminal: {e:#}")),
        }
        cx.notify();
    }

    /// A plugin pane: its command in the plugin's folder with the plugin's
    /// variables; the tab goes when the command ends.
    fn add_plugin_tab(&mut self, launch: PaneLaunch, window: &mut Window, cx: &mut Context<Self>) {
        let (cols, rows) = term::start_size();
        match TermSession::spawn(&launch.program, &launch.args, &launch.cwd, &launch.env, cols, rows) {
            Ok(session) => {
                let view = cx.new(|cx| {
                    let mut v = TerminalView::new(session.clone(), true, window, cx);
                    v.set_cwd(launch.cwd.clone());
                    v
                });
                let size = (launch.placement == PanePlacement::Popup && (launch.width.is_some() || launch.height.is_some())).then(|| (launch.width.clone(), launch.height.clone()));
                self.tabs.push(Tab { session, view, title: Some(launch.title.clone()), size });
                self.active = self.tabs.len() - 1;
                self.focus_pending = true;
            }
            Err(e) => {
                let line = format!("{} [pane {}] {}: could not start: {e:#}\n", cosmo_core::plugins::unix_secs(), launch.entrypoint, launch.plugin_id);
                cosmo_core::plugins::append_log(&cosmo_core::user_plugins::Home::user().log_file(&launch.plugin_id), &line);
                cosmo_core::store::log_warn(&format!("plugin pane {}: {e:#}", launch.entrypoint));
            }
        }
        cx.refresh_windows();
        cx.notify();
    }

    fn close_tab(&mut self, i: usize, cx: &mut Context<Self>) {
        if i < self.tabs.len() {
            let tab = self.tabs.remove(i);
            tab.session.kill();
            self.active = self.active.min(self.tabs.len().saturating_sub(1));
            self.focus_pending = true;
        }
        cx.refresh_windows();
        cx.notify();
    }
}

impl Render for FloatingTerminal {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let active = self.tabs.get(self.active).map(|t| t.view.clone());
        if self.focus_pending
            && let Some(v) = &active
        {
            self.focus_pending = false;
            let h = v.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        let tabs = self.tabs.iter().enumerate().map(|(i, tab)| {
            let on = i == self.active;
            div()
                .id(("float-tab", i))
                .h(px(28.))
                .pl(px(10.))
                .pr(px(4.))
                .flex()
                .flex_row()
                .items_center()
                .gap(px(6.))
                .rounded(px(6.))
                .cursor_pointer()
                .text_size(px(12.))
                .when(on, |d| d.bg(p.lift).text_color(p.fg))
                .when(!on, |d| d.text_color(p.fg3).hover(|s| s.bg(p.hover)))
                .child(ico(IconName::SquareTerminal, 12., if on { p.accent_text } else { p.fg3 }))
                .child(tab.title.clone().map(SharedString::from).unwrap_or_else(|| crate::places::terminal::shell_label(i as u32 + 1).into()))
                .child(icon_button_sized(("float-tab-close", i), IconName::X, t("term.close"), 20., 11., cx).on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.close_tab(i, cx);
                })))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.active = i;
                    this.focus_pending = true;
                    cx.notify();
                }))
        });
        crate::ui::webview::note_cover();
        col()
            .id("floating-terminal")
            .debug_selector(|| "floating-terminal".into())
            .track_focus(&self.focus)
            .size_full()
            .bg(p.raised)
            .rounded(px(12.))
            .shadow(p.pop_shadow())
            .border_1()
            .border_color(p.line_strong)
            .overflow_hidden()
            .occlude()
            .child(
                row()
                    .h(px(40.))
                    .flex_none()
                    .px(px(8.))
                    .gap(px(4.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(div().px(px(6.)).text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg2).child(t("term.floating")))
                    .children(tabs)
                    .child(icon_button_sized("float-new", IconName::Plus, t("term.new"), 24., 13., cx).on_click(cx.listener(|this, _, window, cx| this.add_tab(window, cx))))
                    .child(div().flex_1())
                    .child(div().text_size(px(11.)).text_color(p.fg4).child(if cfg!(target_os = "macos") { "Cmd Option A" } else { "Ctrl Alt A" }))
                    .child(icon_button_sized("float-hide", IconName::Minimize2, t("term.floating_hide"), 24., 13., cx).on_click(|_, _, cx| {
                        cx.default_global::<Floating>().shown = false;
                        cx.refresh_windows();
                    })),
            )
            .child(div().flex_1().min_h_0().flex().children(active))
    }
}
