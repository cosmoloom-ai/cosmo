//! Settings › Terminal (`cosmo_core::term_settings`): Terminal pane
//! and the terminal settings. Font family, size and line height,
//! cursor style and the colour theme (a library, and imports from Ghostty
//! and Warp); copy on select, the "Copied" notice and OSC 52 clipboard
//! writes; link actions, right-clicks to programs, the inactive-pane veil;
//! scroll speed and scrollback; macOS Option as Alt; the default shell, the
//! login-shell mode and the new-terminal folder; the floating terminal's
//! folder and the running-terminal limit; Windows' administrator mode; and
//! Quick Commands (global, or the workspace's own).
//!
//! The Rust half of `ui/settings/terminal.js`: the work, a `snapshot` and
//! an `act`.

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::term_settings::{self, CursorStyle, NewCwd, QuickCommand, ShellChoice, ShellMode, TerminalSettings};
use cosmo_core::term_themes::{self, NamedTheme};
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};

pub struct TerminalSettingsPane {
    state: Entity<AppState>,
    /// Bumped when the text settings' fields show the settings again (an
    /// import changed the font) and when the Quick Command fields clear.
    rev: u64,
    qc_rev: u64,
    /// Quick Commands: the workspace's own list instead of the global one.
    project_scope: bool,
    elevated: Option<bool>,
    /// The installed monospaced font families (the font menu), found once
    /// when the menu first opens.
    fonts: Option<Vec<String>>,
    fonts_loading: bool,
    _subs: Vec<Subscription>,
}

/// Which text setting a field edits.
#[derive(Clone, Copy)]
enum Field {
    Font,
    CustomShell,
    ShellArgs,
    CwdPath,
    FloatingCwd,
    Scrollback,
}

const CURSORS: [(CursorStyle, &str); 4] = [(CursorStyle::Default, "tset.cursor_default"), (CursorStyle::Block, "tset.cursor_block"), (CursorStyle::Bar, "tset.cursor_bar"), (CursorStyle::Underline, "tset.cursor_underline")];
const MODES: [(ShellMode, &str); 3] = [(ShellMode::Auto, "tset.mode_auto"), (ShellMode::Login, "tset.mode_login"), (ShellMode::NonLogin, "tset.mode_non_login")];
const CWDS: [(NewCwd, &str); 4] = [(NewCwd::Follow, "tset.cwd_follow"), (NewCwd::Workspace, "tset.cwd_workspace"), (NewCwd::Home, "tset.cwd_home"), (NewCwd::Path, "tset.cwd_path")];

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum TermOp {
    /// A stepper: `what` = size | line | zoom | speed | limit.
    Step { what: String, up: bool },
    Cursor { v: String },
    Theme { name: String },
    Ghostty,
    Warp,
    Yaml,
    /// A switch, by its setting.
    Toggle { what: String },
    Shell { v: String },
    Mode { v: String },
    Cwd { v: String },
    Admin,
    Scope { project: bool },
    QcEnter { i: usize },
    QcCopy { i: usize },
    QcDel { i: usize },
    QcAdd { label: String, command: String },
    /// The font menu opened: list the installed monospaced families.
    Fonts,
    /// A font family from the menu (empty: the bundled one).
    Font { name: String },
    /// A text setting, saved on Enter and when its field is left:
    /// font | custom_shell | shell_args | cwd_path | floating_cwd | scrollback.
    Text { what: String, text: String },
}

impl TerminalSettingsPane {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let subs = vec![cx.observe(&state, |_, _, cx| cx.notify())];
        Self { state, rev: 0, qc_rev: 0, project_scope: false, elevated: cosmo_core::shells::is_elevated(), fonts: None, fonts_loading: false, _subs: subs }
    }

    fn set(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut TerminalSettings)) {
        term_settings::set(f);
        cx.notify();
    }

    /// New terminals and live ones take the theme now.
    fn apply_theme(&self, cx: &App) {
        cosmo_core::term::set_theme(&crate::ui::terminal::theme_for(pal(cx).dark));
    }

    fn import_ghostty(&mut self, cx: &mut Context<Self>) {
        let state = self.state.clone();
        let job = blocking(cx, term_themes::import_ghostty);
        cx.spawn(async move |this, cx| {
            let found = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                let msg = match found {
                    None => (t("tset.ghostty_none"), true),
                    Some(g) => {
                        let name = g.theme.as_ref().map(|t| t.name.clone());
                        term_settings::set(|s| {
                            if let Some(theme) = g.theme.clone() {
                                s.imported_themes.retain(|x| x.name != theme.name);
                                s.theme = theme.name.clone();
                                s.imported_themes.push(theme);
                            }
                            if let Some(f) = g.font_family.clone() {
                                s.font_family = f;
                            }
                            if let Some(size) = g.font_size {
                                s.font_size = size;
                            }
                            s.cursor_style = match g.cursor_style.as_deref() {
                                Some("bar") => CursorStyle::Bar,
                                Some("underline") => CursorStyle::Underline,
                                Some("block") => CursorStyle::Block,
                                _ => s.cursor_style,
                            };
                        });
                        // The font field shows the imported font.
                        this.rev += 1;
                        this.apply_theme(cx);
                        (tf("tset.ghostty_done", &[("theme", &name.unwrap_or_else(|| t("tset.theme_cosmo")))]), false)
                    }
                };
                state.update(cx, |s, cx| {
                    s.toast(msg.0, msg.1);
                    cx.notify();
                });
                cx.notify();
            });
        })
        .detach();
    }

    /// The monospaced families, looked up off the main thread (once).
    fn load_fonts(&mut self, cx: &mut Context<Self>) {
        if self.fonts.is_some() || self.fonts_loading {
            return;
        }
        self.fonts_loading = true;
        let ts = cx.text_system().clone();
        let job = blocking(cx, move || monospaced_families(&ts));
        cx.spawn(async move |this, cx| {
            let found = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.fonts = Some(found);
                this.fonts_loading = false;
                cx.notify();
            });
        })
        .detach();
    }

    /// Every Warp theme found in Warp's folders (import).
    fn import_warp(&mut self, cx: &mut Context<Self>) {
        let state = self.state.clone();
        let job = blocking(cx, || term_themes::warp_theme_files().iter().filter_map(|f| term_themes::read_warp(f)).collect::<Vec<_>>());
        cx.spawn(async move |this, cx| {
            let themes = job.await.unwrap_or_default();
            let _ = this.update(cx, |_, cx| {
                let n = themes.len();
                add_themes(themes);
                let msg = if n == 0 { (t("tset.warp_none"), true) } else { (tf("tset.themes_imported", &[("n", &n.to_string())]), false) };
                state.update(cx, |s, cx| {
                    s.toast(msg.0, msg.1);
                    cx.notify();
                });
                cx.notify();
            });
        })
        .detach();
    }

    /// "Import from YAML": any Warp-style theme file.
    fn import_yaml(&mut self, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: Some(t("tset.import_yaml").into()) });
        let state = self.state.clone();
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let themes: Vec<NamedTheme> = paths.iter().filter_map(|p| term_themes::read_warp(p)).collect();
            let _ = this.update(cx, |_, cx| {
                let n = themes.len();
                add_themes(themes);
                let msg = if n == 0 { (t("tset.yaml_none"), true) } else { (tf("tset.themes_imported", &[("n", &n.to_string())]), false) };
                state.update(cx, |s, cx| {
                    s.toast(msg.0, msg.1);
                    cx.notify();
                });
                cx.notify();
            });
        })
        .detach();
    }

    fn quick_list(&self, cx: &App) -> Vec<QuickCommand> {
        if self.project_scope {
            self.cosmo_dir(cx).map(|d| term_settings::project_commands(&d)).unwrap_or_default()
        } else {
            term_settings::get().quick_commands
        }
    }

    fn cosmo_dir(&self, cx: &App) -> Option<std::path::PathBuf> {
        self.state.read(cx).ws.as_ref().map(|w| w.store.root().to_path_buf())
    }

    fn save_quick(&mut self, list: Vec<QuickCommand>, cx: &mut Context<Self>) {
        if self.project_scope {
            if let Some(dir) = self.cosmo_dir(cx)
                && let Err(e) = term_settings::save_project_commands(&dir, &list)
            {
                self.state.update(cx, |s, cx| {
                    s.toast(format!("{e:#}"), true);
                    cx.notify();
                });
            }
        } else {
            term_settings::set(|s| s.quick_commands = list);
        }
        cx.notify();
    }

    fn add_quick_command(&mut self, label: String, command: String, cx: &mut Context<Self>) {
        let label = label.trim().to_string();
        let command = command.trim().to_string();
        if command.is_empty() {
            return;
        }
        let mut list = self.quick_list(cx);
        list.push(QuickCommand { label, command, enter: true });
        self.save_quick(list, cx);
        self.qc_rev += 1;
    }

    fn restart_elevated(&mut self, cx: &mut Context<Self>) {
        let state = self.state.clone();
        let job = blocking(cx, cosmo_core::shells::relaunch_elevated);
        cx.spawn(async move |_, cx| {
            match job.await {
                Some(Ok(())) => {
                    cx.update(|cx| cx.quit());
                }
                Some(Err(e)) => {
                    state.update(cx, |s, cx| {
                        s.toast(format!("{e:#}"), true);
                        cx.notify();
                    });
                }
                None => {}
            }
        })
        .detach();
    }

    fn step(&mut self, what: &str, up: bool, cx: &mut Context<Self>) {
        self.set(cx, |s| match (what, up) {
            ("size", false) => s.font_size = (s.font_size - 1.).max(term_settings::MIN_FONT),
            ("size", true) => s.font_size = (s.font_size + 1.).min(term_settings::MAX_FONT),
            ("line", false) => s.line_height = round1(s.line_height - 0.1),
            ("line", true) => s.line_height = round1(s.line_height + 0.1),
            ("zoom", false) => s.zoom = round1(s.zoom - 0.1),
            ("zoom", true) => s.zoom = round1(s.zoom + 0.1),
            ("speed", false) => s.scroll_speed = (round1(s.scroll_speed - 0.25)).max(0.1),
            ("speed", true) => s.scroll_speed = (s.scroll_speed + 0.25).min(5.),
            ("limit", false) => s.max_terminals = if s.max_terminals <= 1 { 0 } else { s.max_terminals.saturating_sub(8).max(1) },
            ("limit", true) => s.max_terminals = if s.max_terminals == 0 { 8 } else { (s.max_terminals + 8).min(4096) },
            _ => {}
        });
    }

    fn toggle(&mut self, what: &str, cx: &mut Context<Self>) {
        self.set(cx, |s| match what {
            "copy_on_select" => s.copy_on_select = !s.copy_on_select,
            "copied_toast" => s.copied_toast = !s.copied_toast,
            "clipboard_write" => s.clipboard_write = !s.clipboard_write,
            "inline_images" => s.inline_images = !s.inline_images,
            "link_actions" => s.link_actions = !s.link_actions,
            "links_in_cosmo" => s.links_in_cosmo = !s.links_in_cosmo,
            "right_clicks" => s.right_click_to_programs = !s.right_click_to_programs,
            "pane_veil" => s.pane_veil = !s.pane_veil,
            "option_as_alt" => s.option_as_alt = !s.option_as_alt,
            _ => {}
        });
    }

    pub fn snapshot(&self, cx: &App) -> Value {
        let s = term_settings::get();
        let mut names: Vec<String> = vec![String::new()];
        let builtin = term_themes::builtin_shared();
        names.extend(builtin.iter().map(|t| t.name.clone()));
        names.extend(s.imported_themes.iter().map(|t| t.name.clone()).filter(|n| !builtin.iter().any(|b| &b.name == n)));
        let themes: Vec<Value> = names.into_iter().map(|n| json!({ "label": if n.is_empty() { t("tset.theme_cosmo") } else { n.clone() }, "on": n == s.theme, "name": n })).collect();
        let shells: Vec<Value> = cosmo_core::shells::shell_choices()
            .into_iter()
            .map(|(c, ok)| json!({ "id": format!("{c:?}"), "label": crate::places::terminal::shell_choice_label(c), "on": s.shell == c, "ok": ok == Some(true) }))
            .collect();
        let pick = |list: &[(&str, bool)]| list.iter().map(|(k, on)| json!({ "id": k, "label": t(k), "on": on })).collect::<Vec<_>>();
        let has_ws = self.state.read(cx).ws.is_some();
        let quick: Vec<Value> = self.quick_list(cx).into_iter().map(|q| json!({ "label": if q.label.is_empty() { q.command.clone() } else { q.label.clone() }, "command": q.command, "enter": q.enter })).collect();
        json!({
            "rev": self.rev,
            "qc_rev": self.qc_rev,
            "font": if s.font_family.trim().is_empty() { t("tset.font_bundled") } else { s.font_family.trim().to_string() },
            "font_custom": !s.font_family.trim().is_empty(),
            "fonts": self.fonts.as_ref().map(|f| f.iter().map(|n| json!({ "name": n, "on": n == s.font_family.trim() })).collect::<Vec<_>>()),
            "text": {
                "font": s.font_family,
                "custom_shell": s.custom_shell,
                "shell_args": s.shell_args.join(" "),
                "cwd_path": s.cwd_path,
                "floating_cwd": s.floating_cwd,
                "scrollback": s.scrollback_lines.to_string(),
            },
            "size": format!("{:.0} px", s.font_size),
            "line": format!("{:.0}%", s.line_height * 100.),
            "zoom": format!("{:.0}%", s.zoom * 100.),
            "speed": format!("{:.0}%", s.scroll_speed * 100.),
            "limit": if s.max_terminals == 0 { tf("tset.limit_auto", &[("n", &s.terminal_limit().to_string())]) } else { s.max_terminals.to_string() },
            "cursors": pick(&CURSORS.map(|(c, k)| (k, s.cursor_style == c))),
            "modes": pick(&MODES.map(|(m, k)| (k, s.shell_mode == m))),
            "cwds": pick(&CWDS.map(|(c, k)| (k, s.new_cwd == c))),
            "theme": if s.theme.is_empty() { t("tset.theme_cosmo") } else { s.theme.clone() },
            "themes": themes,
            "switches": {
                "copy_on_select": s.copy_on_select,
                "copied_toast": s.copied_toast,
                "clipboard_write": s.clipboard_write,
                "inline_images": s.inline_images,
                "link_actions": s.link_actions,
                "links_in_cosmo": s.links_in_cosmo,
                "right_clicks": s.right_click_to_programs,
                "pane_veil": s.pane_veil,
                "option_as_alt": s.option_as_alt,
            },
            "mac": cfg!(target_os = "macos"),
            "windows": cfg!(windows),
            "shells": shells,
            "custom_shell": s.shell == ShellChoice::Custom,
            "cwd_path": s.new_cwd == NewCwd::Path,
            "admin": match self.elevated { Some(true) => "yes", Some(false) => "no", None => "unknown" },
            "has_ws": has_ws,
            "project_scope": self.project_scope,
            "quick": quick,
        })
    }

    pub fn act(&mut self, op: TermOp, cx: &mut Context<Self>) {
        match op {
            TermOp::Step { what, up } => self.step(&what, up, cx),
            TermOp::Cursor { v } => {
                if let Some((c, _)) = CURSORS.iter().find(|(_, k)| *k == v) {
                    let c = *c;
                    self.set(cx, |s| s.cursor_style = c);
                }
            }
            TermOp::Theme { name } => {
                self.set(cx, |s| s.theme = name);
                self.apply_theme(cx);
            }
            TermOp::Ghostty => self.import_ghostty(cx),
            TermOp::Warp => self.import_warp(cx),
            TermOp::Yaml => self.import_yaml(cx),
            TermOp::Toggle { what } => self.toggle(&what, cx),
            TermOp::Shell { v } => {
                if let Some((c, _)) = cosmo_core::shells::shell_choices().into_iter().find(|(c, ok)| format!("{c:?}") == v && *ok == Some(true)) {
                    self.set(cx, |s| s.shell = c);
                }
            }
            TermOp::Mode { v } => {
                if let Some((m, _)) = MODES.iter().find(|(_, k)| *k == v) {
                    let m = *m;
                    self.set(cx, |s| s.shell_mode = m);
                }
            }
            TermOp::Cwd { v } => {
                if let Some((c, _)) = CWDS.iter().find(|(_, k)| *k == v) {
                    let c = *c;
                    self.set(cx, |s| s.new_cwd = c);
                }
            }
            TermOp::Admin => self.restart_elevated(cx),
            TermOp::Scope { project } => self.project_scope = project && self.state.read(cx).ws.is_some(),
            TermOp::QcEnter { i } => {
                let mut list = self.quick_list(cx);
                if let Some(q) = list.get_mut(i) {
                    q.enter = !q.enter;
                }
                self.save_quick(list, cx);
            }
            TermOp::QcCopy { i } => {
                if let Some(q) = self.quick_list(cx).get(i) {
                    cx.write_to_clipboard(ClipboardItem::new_string(q.command.clone()));
                }
            }
            TermOp::QcDel { i } => {
                let mut list = self.quick_list(cx);
                if i < list.len() {
                    list.remove(i);
                }
                self.save_quick(list, cx);
            }
            TermOp::QcAdd { label, command } => self.add_quick_command(label, command, cx),
            TermOp::Fonts => self.load_fonts(cx),
            TermOp::Font { name } => self.set(cx, |s| s.font_family = name.trim().to_string()),
            TermOp::Text { what, text } => {
                let field = match what.as_str() {
                    "font" => Field::Font,
                    "custom_shell" => Field::CustomShell,
                    "shell_args" => Field::ShellArgs,
                    "cwd_path" => Field::CwdPath,
                    "floating_cwd" => Field::FloatingCwd,
                    "scrollback" => Field::Scrollback,
                    _ => return,
                };
                save_field(field, &text);
            }
        }
        cx.notify();
    }
}

/// The installed font families whose letters are all one width (a
/// terminal needs a grid), by name; the bundled fonts are left out (the
/// menu's first row is the bundled one).
fn monospaced_families(ts: &TextSystem) -> Vec<String> {
    let size = px(16.);
    ts.all_font_names()
        .into_iter()
        .filter(|name| !name.starts_with('.') && name != crate::fonts::SYMBOLS && name != crate::fonts::MONO)
        .filter(|name| {
            let id = ts.resolve_font(&font(SharedString::from(name.clone())));
            // A family that doesn't load resolves to another one.
            if !ts.get_font_for_id(id).is_some_and(|f| f.family.as_ref() == name) {
                return false;
            }
            let w = |c| ts.advance(id, size, c).map(|a| a.width).ok();
            matches!((w('i'), w('M'), w('W'), w('.')), (Some(a), Some(b), Some(c), Some(d)) if a > px(0.) && a == b && b == c && c == d)
        })
        .collect()
}

/// Imported themes join the list (a theme of the same name is replaced).
fn add_themes(themes: Vec<NamedTheme>) {
    if themes.is_empty() {
        return;
    }
    term_settings::set(|s| {
        for theme in themes {
            s.imported_themes.retain(|x| x.name != theme.name);
            s.imported_themes.push(theme);
        }
    });
}

fn save_field(field: Field, v: &str) {
    let v = v.trim().to_string();
    term_settings::set(|s| match field {
        Field::Font => s.font_family = v,
        Field::CustomShell => s.custom_shell = v,
        Field::ShellArgs => s.shell_args = v.split_whitespace().map(str::to_string).collect(),
        Field::CwdPath => s.cwd_path = v,
        Field::FloatingCwd => s.floating_cwd = if v.is_empty() { "~".into() } else { v },
        Field::Scrollback => {
            if let Ok(n) = v.replace([',', '_', ' '], "").parse::<u32>() {
                s.scrollback_lines = n;
            }
        }
    });
}

fn round1(v: f32) -> f32 {
    (v * 10.).round() / 10.
}
