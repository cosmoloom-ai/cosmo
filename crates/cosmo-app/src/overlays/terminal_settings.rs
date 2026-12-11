//! Settings › Terminal (`cosmo_core::term_settings`): Terminal pane
//! and the terminal settings. Font family, size and line height,
//! cursor style and the colour theme (a library, and imports from Ghostty
//! and Warp); copy on select, the "Copied" notice and OSC 52 clipboard
//! writes; link actions, right-clicks to programs, the inactive-pane veil;
//! scroll speed and scrollback; macOS Option as Alt; the default shell, the
//! login-shell mode and the new-terminal folder; the floating terminal's
//! folder and the running-terminal limit; Windows' administrator mode; and
//! Quick Commands (global, or the workspace's own).

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::term_settings::{self, CursorStyle, NewCwd, QuickCommand, ShellChoice, ShellMode, TerminalSettings};
use cosmo_core::term_themes::{self, NamedTheme};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;

pub struct TerminalSettingsPane {
    state: Entity<AppState>,
    /// Settings search: rows without the words are left out.
    pub query: String,
    font: Entity<InputState>,
    custom_shell: Entity<InputState>,
    shell_args: Entity<InputState>,
    cwd_path: Entity<InputState>,
    floating_cwd: Entity<InputState>,
    scrollback: Entity<InputState>,
    qc_label: Entity<InputState>,
    qc_command: Entity<InputState>,
    /// Quick Commands: the workspace's own list instead of the global one.
    project_scope: bool,
    theme_menu: bool,
    /// The font field shows the settings' value again (after an import).
    refresh_font: bool,
    elevated: Option<bool>,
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

impl TerminalSettingsPane {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let s = term_settings::get();
        let input = |value: String, placeholder: String, window: &mut Window, cx: &mut Context<Self>| cx.new(|cx| InputState::new(window, cx).default_value(value).placeholder(placeholder));
        let font = input(s.font_family.clone(), t("tset.font_bundled"), window, cx);
        let custom_shell = input(s.custom_shell.clone(), t("tset.custom_shell_placeholder"), window, cx);
        let shell_args = input(s.shell_args.join(" "), t("tset.shell_args_placeholder"), window, cx);
        let cwd_path = input(s.cwd_path.clone(), t("tset.folder_placeholder"), window, cx);
        let floating_cwd = input(s.floating_cwd.clone(), "~".into(), window, cx);
        let scrollback = input(s.scrollback_lines.to_string(), "10000".into(), window, cx);
        let qc_label = input(String::new(), t("tset.qc_label"), window, cx);
        let qc_command = input(String::new(), t("tset.qc_command"), window, cx);
        let mut subs = Vec::new();
        for (field, entity) in [
            (Field::Font, &font),
            (Field::CustomShell, &custom_shell),
            (Field::ShellArgs, &shell_args),
            (Field::CwdPath, &cwd_path),
            (Field::FloatingCwd, &floating_cwd),
            (Field::Scrollback, &scrollback),
        ] {
            subs.push(cx.subscribe(entity, move |_, input, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::PressEnter { .. } | InputEvent::Blur) {
                    let v = input.read(cx).value().to_string();
                    save_field(field, &v);
                    cx.notify();
                }
            }));
        }
        subs.push(cx.subscribe_in(&qc_command, window, |this, _, ev: &InputEvent, window, cx| {
            if let InputEvent::PressEnter { .. } = ev {
                this.add_quick_command(window, cx);
            }
        }));
        subs.push(cx.observe(&state, |_, _, cx| cx.notify()));
        Self { state, query: String::new(), font, custom_shell, shell_args, cwd_path, floating_cwd, scrollback, qc_label, qc_command, project_scope: false, theme_menu: false, refresh_font: false, elevated: cosmo_core::shells::is_elevated(), _subs: subs }
    }

    fn row(&self, label: String, control: impl IntoElement, cx: &App) -> Div {
        let p = pal(cx);
        if !self.query.trim().is_empty() && !super::settings_extra::matches(&label, &self.query) && !super::settings_extra::matches(&t("settings.terminal"), &self.query) {
            return div();
        }
        row().min_h(px(56.)).py(px(8.)).flex_none().px(px(24.)).gap(px(16.)).border_b_1().border_color(p.line).child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(label)).child(control)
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
                        this.refresh_font = true;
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

    fn add_quick_command(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let label = self.qc_label.read(cx).value().trim().to_string();
        let command = self.qc_command.read(cx).value().trim().to_string();
        if command.is_empty() {
            return;
        }
        let mut list = self.quick_list(cx);
        list.push(QuickCommand { label, command, enter: true });
        self.save_quick(list, cx);
        self.qc_label.update(cx, |i, cx| i.set_value("", window, cx));
        self.qc_command.update(cx, |i, cx| i.set_value("", window, cx));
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

    fn stepper(&self, id: &'static str, value: String, minus: impl Fn(&mut TerminalSettings) + 'static, plus: impl Fn(&mut TerminalSettings) + 'static, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        row()
            .gap(px(4.))
            .child(icon_button_sized(SharedString::from(format!("{id}-minus")), IconName::Minus, t("tset.less"), 26., 13., cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, &minus))))
            .child(div().min_w(px(56.)).text_center().text_size(px(13.)).text_color(p.fg).child(value))
            .child(icon_button_sized(SharedString::from(format!("{id}-plus")), IconName::Plus, t("tset.more"), 26., 13., cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, &plus))))
            .into_any_element()
    }

    fn field(&self, input: &Entity<InputState>, width: f32, window: &Window, cx: &App) -> AnyElement {
        div().w(px(width)).child(text_field(input, is_focused(input, window, cx), cx)).into_any_element()
    }

    fn switch_row(&self, id: &'static str, label: &str, on: bool, f: fn(&mut TerminalSettings), cx: &mut Context<Self>) -> Div {
        self.row(t(label), switch(id, on, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, f))), cx)
    }

    fn theme_picker(&self, s: &TerminalSettings, cx: &mut Context<Self>) -> AnyElement {
        let current = if s.theme.is_empty() { t("tset.theme_cosmo") } else { s.theme.clone() };
        let mut names: Vec<String> = vec![String::new()];
        names.extend(term_themes::builtin().into_iter().map(|t| t.name));
        names.extend(s.imported_themes.iter().map(|t| t.name.clone()).filter(|n| !term_themes::builtin().iter().any(|b| &b.name == n)));
        let picked = s.theme.clone();
        let items: Vec<AnyElement> = names
            .into_iter()
            .enumerate()
            .map(|(i, name)| {
                let label = if name.is_empty() { t("tset.theme_cosmo") } else { name.clone() };
                let on = name == picked;
                menu_item(("tset-theme", i), label, on, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let name = name.clone();
                        this.theme_menu = false;
                        this.set(cx, |s| s.theme = name);
                        this.apply_theme(cx);
                    }))
                    .into_any_element()
            })
            .collect();
        col()
            .child(dropdown("tset-theme", current, Some(IconName::Palette), cx).on_click(cx.listener(|this, _, _, cx| {
                this.theme_menu = !this.theme_menu;
                cx.notify();
            })))
            .when(self.theme_menu, |d| {
                d.child(menu_w(items, 220., cx.listener(|this, _, _, cx| {
                    this.theme_menu = false;
                    cx.notify();
                }), cx))
            })
            .into_any_element()
    }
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

impl Render for TerminalSettingsPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let s = term_settings::get();
        if std::mem::take(&mut self.refresh_font) {
            let font = s.font_family.clone();
            self.font.update(cx, |i, cx| i.set_value(font, window, cx));
        }
        let mac = cfg!(target_os = "macos");
        let windows = cfg!(windows);

        let cursor = segmented(cx).children([(CursorStyle::Default, "tset.cursor_default"), (CursorStyle::Block, "tset.cursor_block"), (CursorStyle::Bar, "tset.cursor_bar"), (CursorStyle::Underline, "tset.cursor_underline")].into_iter().map(|(c, key)| {
            seg(SharedString::from(key), t(key), s.cursor_style == c, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, |s| s.cursor_style = c)))
        }));
        let shells = segmented(cx).children(cosmo_core::shells::shell_choices().into_iter().map(|(c, ok)| {
            let label = crate::places::terminal::shell_choice_label(c);
            let id = SharedString::from(format!("tset-shell-{c:?}"));
            seg(id, label, s.shell == c, cx).when(ok != Some(true), |d| d.opacity(0.45)).when(ok == Some(true), |d| d.on_click(cx.listener(move |this, _, _, cx| this.set(cx, |s| s.shell = c))))
        }));
        let mode = segmented(cx).children([(ShellMode::Auto, "tset.mode_auto"), (ShellMode::Login, "tset.mode_login"), (ShellMode::NonLogin, "tset.mode_non_login")].into_iter().map(|(m, key)| {
            seg(SharedString::from(key), t(key), s.shell_mode == m, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, |s| s.shell_mode = m)))
        }));
        let cwd = segmented(cx).children([(NewCwd::Follow, "tset.cwd_follow"), (NewCwd::Workspace, "tset.cwd_workspace"), (NewCwd::Home, "tset.cwd_home"), (NewCwd::Path, "tset.cwd_path")].into_iter().map(|(c, key)| {
            seg(SharedString::from(key), t(key), s.new_cwd == c, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, |s| s.new_cwd = c)))
        }));
        let theme = self.theme_picker(&s, cx);
        let imports = row()
            .gap(px(6.))
            .child(btn("tset-ghostty", t("tset.import_ghostty"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.import_ghostty(cx))))
            .child(btn("tset-warp", t("tset.import_warp"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.import_warp(cx))))
            .child(btn("tset-yaml", t("tset.import_yaml"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.import_yaml(cx))));
        let limit = s.terminal_limit();
        let limit_text = if s.max_terminals == 0 { tf("tset.limit_auto", &[("n", &limit.to_string())]) } else { s.max_terminals.to_string() };

        let mut body = col()
            .child(self.row(t("tset.font"), self.field(&self.font, 220., window, cx), cx))
            .child(self.row(t("tset.font_size"), self.stepper("tset-size", format!("{:.0} px", s.font_size), |s| s.font_size = (s.font_size - 1.).max(term_settings::MIN_FONT), |s| s.font_size = (s.font_size + 1.).min(term_settings::MAX_FONT), cx), cx))
            .child(self.row(t("tset.line_height"), self.stepper("tset-line", format!("{:.0}%", s.line_height * 100.), |s| s.line_height = round1(s.line_height - 0.1), |s| s.line_height = round1(s.line_height + 0.1), cx), cx))
            .child(self.row(t("tset.zoom"), self.stepper("tset-zoom", format!("{:.0}%", s.zoom * 100.), |s| s.zoom = round1(s.zoom - 0.1), |s| s.zoom = round1(s.zoom + 0.1), cx), cx))
            .child(self.row(t("tset.cursor"), cursor, cx))
            .child(self.row(t("tset.theme"), theme, cx))
            .child(self.row(t("tset.import"), imports, cx))
            .child(self.switch_row("tset-copy-select", "tset.copy_on_select", s.copy_on_select, |s| s.copy_on_select = !s.copy_on_select, cx))
            .child(self.switch_row("tset-copied", "tset.copied_toast", s.copied_toast, |s| s.copied_toast = !s.copied_toast, cx))
            .child(self.switch_row("tset-osc52", "tset.clipboard_write", s.clipboard_write, |s| s.clipboard_write = !s.clipboard_write, cx))
            .child(self.switch_row("tset-images", "tset.inline_images", s.inline_images, |s| s.inline_images = !s.inline_images, cx))
            .child(self.switch_row("tset-links", "tset.link_actions", s.link_actions, |s| s.link_actions = !s.link_actions, cx))
            .child(self.switch_row("tset-right", "tset.right_clicks", s.right_click_to_programs, |s| s.right_click_to_programs = !s.right_click_to_programs, cx))
            .child(self.switch_row("tset-veil", "tset.pane_veil", s.pane_veil, |s| s.pane_veil = !s.pane_veil, cx))
            .child(self.row(t("tset.scroll_speed"), self.stepper("tset-speed", format!("{:.0}%", s.scroll_speed * 100.), |s| s.scroll_speed = (round1(s.scroll_speed - 0.25)).max(0.1), |s| s.scroll_speed = (s.scroll_speed + 0.25).min(5.), cx), cx))
            .child(self.row(t("tset.scrollback"), self.field(&self.scrollback, 120., window, cx), cx));
        if mac {
            body = body.child(self.switch_row("tset-option-alt", "tset.option_as_alt", s.option_as_alt, |s| s.option_as_alt = !s.option_as_alt, cx));
        }
        body = body.child(self.row(t("tset.shell"), shells, cx));
        if s.shell == ShellChoice::Custom {
            body = body.child(self.row(t("tset.custom_shell"), self.field(&self.custom_shell, 260., window, cx), cx)).child(self.row(t("tset.shell_args"), self.field(&self.shell_args, 260., window, cx), cx));
        }
        if !windows {
            body = body.child(self.row(t("tset.shell_mode"), mode, cx));
        }
        body = body.child(self.row(t("tset.new_cwd"), cwd, cx));
        if s.new_cwd == NewCwd::Path {
            body = body.child(self.row(t("tset.cwd_folder"), self.field(&self.cwd_path, 260., window, cx), cx));
        }
        body = body
            .child(self.row(t("tset.floating_cwd"), self.field(&self.floating_cwd, 200., window, cx), cx))
            .child(self.row(
                t("tset.max_terminals"),
                self.stepper("tset-limit", limit_text, |s| s.max_terminals = if s.max_terminals <= 1 { 0 } else { s.max_terminals.saturating_sub(8).max(1) }, |s| s.max_terminals = if s.max_terminals == 0 { 8 } else { (s.max_terminals + 8).min(4096) }, cx),
                cx,
            ));
        if windows {
            let status = match self.elevated {
                Some(true) => tag(t("tset.admin_yes"), Tone::Ok, cx),
                Some(false) => tag(t("tset.admin_no"), Tone::Neutral, cx),
                None => tag(t("tset.admin_unknown"), Tone::Neutral, cx),
            };
            let control = row().gap(px(8.)).child(status).when(self.elevated != Some(true), |d| d.child(btn("tset-admin", t("tset.admin_restart"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.restart_elevated(cx)))));
            body = body.child(self.row(t("tset.admin"), control, cx));
        }

        // Quick Commands: label, command, Enter after it; global or
        // this workspace's.
        let has_ws = self.state.read(cx).ws.is_some();
        let scope = segmented(cx)
            .child(seg("tset-qc-global", t("tset.qc_global"), !self.project_scope, cx).on_click(cx.listener(|this, _, _, cx| {
                this.project_scope = false;
                cx.notify();
            })))
            .when(has_ws, |d| {
                d.child(seg("tset-qc-project", t("tset.qc_project"), self.project_scope, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.project_scope = true;
                    cx.notify();
                })))
            });
        let list = self.quick_list(cx);
        let rows: Vec<AnyElement> = list
            .iter()
            .enumerate()
            .map(|(i, q)| {
                let enter = q.enter;
                row()
                    .px(px(24.))
                    .py(px(6.))
                    .gap(px(12.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(ico(IconName::Zap, 13., p.fg3))
                    .child(div().w(px(140.)).truncate().text_size(px(13.)).text_color(p.fg).child(if q.label.is_empty() { q.command.clone() } else { q.label.clone() }))
                    .child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(q.command.clone()))
                    .child(div().text_size(px(12.)).text_color(p.fg3).child(t("tset.qc_enter")))
                    .child(switch(("tset-qc-enter", i), enter, cx).on_click(cx.listener(move |this, _, _, cx| {
                        let mut list = this.quick_list(cx);
                        if let Some(q) = list.get_mut(i) {
                            q.enter = !q.enter;
                        }
                        this.save_quick(list, cx);
                    })))
                    .child(icon_button_sized(("tset-qc-copy", i), IconName::Copy, t("term.copy"), 24., 13., cx).on_click({
                        let cmd = q.command.clone();
                        move |_, _, cx| cx.write_to_clipboard(ClipboardItem::new_string(cmd.clone()))
                    }))
                    .child(icon_button_sized(("tset-qc-del", i), IconName::Trash, t("common.remove"), 24., 13., cx).on_click(cx.listener(move |this, _, _, cx| {
                        let mut list = this.quick_list(cx);
                        if i < list.len() {
                            list.remove(i);
                        }
                        this.save_quick(list, cx);
                    })))
                    .into_any_element()
            })
            .collect();
        let add = row()
            .px(px(24.))
            .py(px(10.))
            .gap(px(8.))
            .child(self.field(&self.qc_label, 140., window, cx))
            .child(div().flex_1().child(text_field(&self.qc_command, is_focused(&self.qc_command, window, cx), cx)))
            .child(btn("tset-qc-add", t("tset.qc_add"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, window, cx| this.add_quick_command(window, cx))));
        let show_quick = self.query.trim().is_empty() || super::settings_extra::matches(&t("term.quick_commands"), &self.query);
        body.when(show_quick, |d| d.child(self.row(t("term.quick_commands"), scope, cx)).children(rows).child(add)).child(div().h(px(24.)))
    }
}
