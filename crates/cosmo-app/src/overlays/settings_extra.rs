//! Settings panes and rows added for parity, kept apart from
//! `settings.rs`:
//! - search (Settings search: [`matches`], [`section_words`]);
//! - Notifications (categories, custom sound and volume;
//!   toast delay and place, per-agent sounds);
//! - Shortcuts, editable (Shortcuts pane: record, remove, reset,
//!   `keybindings.json`; reset-keys);
//! - Project (Project Settings › Secrets & environment, and the
//!   Conductor setup card);
//! - General extras (keep computer awake, the CLI on PATH, the
//!   environment doctor, the window title template);
//! - Appearance extras (status bar, accent colour, named themes).

use crate::i18n::{t, tf};
use crate::prefs::{AgentSound, NoticePrefs, ToastPosition};
use crate::state::AppState;
use crate::theme::{self, pal};
use crate::ui::*;
use cosmo_core::awake::KeepAwake;
use cosmo_core::keybindings::{self, Chord, Severity};
use cosmo_core::project_env::{self, ProjectEnv, Secret, Source};
use cosmo_core::providers::{AgentKind, detect};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::InputState;
use gpui_kit::*;
use std::path::PathBuf;

/// Does a label match the search (every word, case-insensitive)?
pub fn matches(text: &str, query: &str) -> bool {
    let hay = text.to_lowercase();
    query.split_whitespace().all(|w| hay.contains(&w.to_lowercase()))
}

/// The words a section's rows are found by (labels of its settings).
pub fn section_words(section: &str) -> Vec<String> {
    let keys: &[&str] = match section {
        "settings.general" => &[
            "settings.session_opens_in",
            "settings.remember_view",
            "settings.new_tasks_run_in",
            "settings.worktree_folder",
            "settings.open_last",
            "settings.keep_awake",
            "settings.keep_running",
            "settings.resume_agents",
            "settings.terminal_history",
            "settings.background_sessions",
            "settings.coordinators_approve",
            "settings.cli_path",
            "settings.doctor",
            "settings.window_title",
            "update.title",
            "update.mode",
            "update.channel",
            "update.delay",
            "onboarding.reopen",
        ],
        "settings.notifications" => &[
            "settings.notify",
            "settings.sound",
            "notify.needs_you",
            "notify.finished",
            "notify.errors",
            "notify.delay",
            "notify.position",
            "notify.volume",
            "notify.sound_done",
            "notify.sound_request",
            "notify.agent_sounds",
        ],
        "settings.appearance" => &["settings.theme", "settings.language", "settings.reduce_motion", "settings.status_bar", "settings.accent", "settings.dark_theme", "settings.light_theme"],
        "settings.project" => &["project_env.vars", "project_env.secrets", "project_env.import", "conductor.title"],
        "settings.agents" => &["settings.default_agent", "settings.api_key", "settings.command", "settings.extra_models", "login.row", "login.sign_in", "login.sign_out"],
        "settings.mcp" => &["mcp.add_server", "mcp.in_agents", "mcp.custom", "mcp.catalog"],
        "settings.machines" => &["machines.add_title", "machines.from_config", "machines.wsl", "machines.ports", "machines.forward", "machines.open_folder"],
        _ => &[],
    };
    let mut words: Vec<String> = keys.iter().map(|k| t(k)).collect();
    if section == "settings.shortcuts" {
        words.extend(crate::keymap::groups().into_iter().flat_map(|(_, rows)| rows.into_iter().map(|(l, k)| format!("{l} {k}"))));
    }
    // "language" is also found by the word in other languages.
    if section == "settings.appearance" {
        words.push("language langue idioma sprache dil".into());
    }
    words
}

/// A settings row (the same look as `SettingsModal::row_`), or nothing
/// when the search leaves it out.
pub fn srow(label: String, control: impl IntoElement, query: &str, cx: &App) -> Option<Div> {
    if !query.trim().is_empty() && !matches(&label, query) {
        return None;
    }
    let p = pal(cx);
    Some(row().min_h(px(56.)).flex_none().px(px(24.)).py(px(10.)).gap(px(16.)).border_b_1().border_color(p.line).child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(label)).child(control))
}

/// A short explanation under a pane's title.
fn intro(text: String, cx: &App) -> Div {
    let p = pal(cx);
    div().px(px(24.)).pt(px(14.)).pb(px(6.)).text_size(px(12.)).line_height(px(18.)).text_color(p.fg3).child(text)
}

fn save_prefs(state: &Entity<AppState>, cx: &mut App, f: impl FnOnce(&mut crate::prefs::UiPrefs)) {
    state.update(cx, |s, cx| {
        f(&mut s.prefs);
        s.save_prefs();
        cx.notify();
    });
}

// ---- Notifications ----------------------------------------------------------

pub struct NotificationsSettings {
    state: Entity<AppState>,
    pub query: String,
    _sub: Subscription,
}

impl NotificationsSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        Self { state, query: String::new(), _sub: sub }
    }

    fn set(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut NoticePrefs)) {
        save_prefs(&self.state, cx, |p| f(&mut p.notices));
    }

    fn choose_sound(&mut self, request: bool, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some(t("notify.choose_sound").into()) });
        let state = self.state.clone();
        cx.spawn_in(window, async move |_, cx| {
            if let Ok(Ok(Some(paths))) = rx.await
                && let Some(file) = paths.into_iter().next()
            {
                let ok = file.extension().and_then(|e| e.to_str()).is_some_and(|e| crate::sound::SOUND_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()));
                state.update(cx, |s, cx| {
                    if ok {
                        if request {
                            s.prefs.notices.sound_request = Some(file);
                        } else {
                            s.prefs.notices.sound_done = Some(file);
                        }
                        s.save_prefs();
                    } else {
                        s.toast(t("notify.bad_sound"), true);
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn sound_row(&self, request: bool, n: &NoticePrefs, cx: &mut Context<Self>) -> Option<Div> {
        let p = pal(cx);
        let file = if request { n.sound_request.clone() } else { n.sound_done.clone() };
        let name = file.as_ref().and_then(|f| f.file_name()).map(|f| f.to_string_lossy().to_string()).unwrap_or_else(|| t("notify.built_in"));
        let id = if request { "req" } else { "done" };
        let volume = n.volume;
        let play_file = n.sound_file(request);
        let control = row()
            .gap(px(6.))
            .child(div().max_w(px(200.)).truncate().text_size(px(12.)).text_color(p.fg2).child(name))
            .child(icon_button_sized(SharedString::from(format!("snd-test-{id}")), IconName::Play, t("notify.test"), 26., 13., cx).on_click(move |_, _, _| {
                crate::sound::play(if request { crate::sound::Sound::Request } else { crate::sound::Sound::Done }, play_file.clone(), volume)
            }))
            .child(icon_button_sized(SharedString::from(format!("snd-pick-{id}")), IconName::FolderOpen, t("notify.choose_sound"), 26., 13., cx).on_click(cx.listener(move |this, _, w, cx| this.choose_sound(request, w, cx))))
            .when(file.is_some(), |d| {
                d.child(icon_button_sized(SharedString::from(format!("snd-clear-{id}")), IconName::RotateCcw, t("notify.use_built_in"), 26., 13., cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.set(cx, |n| if request { n.sound_request = None } else { n.sound_done = None })
                })))
            });
        srow(t(if request { "notify.sound_request" } else { "notify.sound_done" }), control, &self.query, cx)
    }
}

impl Render for NotificationsSettings {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let prefs = self.state.read(cx).prefs.clone();
        let n = prefs.notices.clone();
        let q = self.query.clone();
        let sw = |id: &'static str, on: bool, f: fn(&mut NoticePrefs), cx: &mut Context<Self>| switch(id, on, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, f)));
        let notify = switch("sw-notify", prefs.notify, cx).on_click(cx.listener(|this, _, _, cx| save_prefs(&this.state, cx, |p| p.notify = !p.notify)));
        let sound = switch("sw-sound", prefs.sound, cx).on_click(cx.listener(|this, _, _, cx| save_prefs(&this.state, cx, |p| p.sound = !p.sound)));
        let needs = sw("sw-n-needs", n.needs_you, |n| n.needs_you = !n.needs_you, cx);
        let finished = sw("sw-n-finished", n.finished, |n| n.finished = !n.finished, cx);
        let errors = sw("sw-n-errors", n.errors, |n| n.errors = !n.errors, cx);
        let delay = segmented(cx).children([0u64, 1000, 2000, 5000].into_iter().map(|ms| {
            let label = if ms == 0 { t("notify.at_once") } else { tf("notify.seconds", &[("n", &(ms / 1000).to_string())]) };
            seg(SharedString::from(format!("delay-{ms}")), label, n.delay_ms == ms, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, |n| n.delay_ms = ms)))
        }));
        let position = segmented(cx).children(
            [(ToastPosition::TopLeft, "notify.top_left"), (ToastPosition::TopRight, "notify.top_right"), (ToastPosition::BottomLeft, "notify.bottom_left"), (ToastPosition::BottomRight, "notify.bottom_right")]
                .into_iter()
                .map(|(pos, key)| seg(SharedString::from(key), t(key), n.position == pos, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, |n| n.position = pos)))),
        );
        let volume = segmented(cx).children([25u8, 50, 75, 100].into_iter().map(|v| seg(SharedString::from(format!("vol-{v}")), format!("{v}%"), n.volume == v, cx).on_click(cx.listener(move |this, _, _, cx| this.set(cx, |n| n.volume = v)))));
        let agents: Vec<AgentKind> = detect::listed().filter(|k| detect::installed(*k) == Some(true)).collect();
        let agent_rows: Vec<Div> = agents
            .iter()
            .filter_map(|&k| {
                let on = n.agent_plays(k);
                let ctl = switch(SharedString::from(format!("sw-asnd-{}", k.id())), on, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.set(cx, |n| {
                        n.agent_sounds.insert(k.id().to_string(), if on { AgentSound::Off } else { AgentSound::On });
                    })
                }));
                srow(tf("notify.agent_sound", &[("agent", k.label())]), ctl, &q, cx)
            })
            .collect();
        col()
            .child(intro(t("notify.intro"), cx))
            .children(srow(t("settings.notify"), notify, &q, cx))
            .children(srow(t("notify.needs_you"), needs, &q, cx))
            .children(srow(t("notify.finished"), finished, &q, cx))
            .children(srow(t("notify.errors"), errors, &q, cx))
            .children(srow(t("notify.delay"), delay, &q, cx))
            .children(srow(t("notify.position"), position, &q, cx))
            .children(srow(t("settings.sound"), sound, &q, cx))
            .children(srow(t("notify.volume"), volume, &q, cx))
            .children(self.sound_row(false, &n, cx))
            .children(self.sound_row(true, &n, cx))
            .children(agent_rows)
    }
}

// ---- Shortcuts ---------------------------------------------------------------

pub struct ShortcutsSettings {
    focus: FocusHandle,
    /// The action whose new keys are being pressed.
    recording: Option<&'static str>,
    pub query: String,
    note: Option<(String, bool)>,
}

impl ShortcutsSettings {
    pub fn new(cx: &mut Context<Self>) -> Self {
        Self { focus: cx.focus_handle(), recording: None, query: String::new(), note: None }
    }

    /// Write a change, bind again, say what happened.
    fn apply(&mut self, id: &'static str, chords: Option<Vec<Chord>>, cx: &mut Context<Self>) {
        let res = keybindings::set(id, chords.as_deref());
        match res {
            Ok(()) => {
                crate::bind_keys(cx);
                // Another action with the same keys (shown as a conflict).
                let clash = chords.as_ref().and_then(|list| {
                    let mine = crate::keymap::entries().into_iter().find(|e| e.id == id)?;
                    crate::keymap::entries().into_iter().find(|e| e.id != id && e.context == mine.context && crate::keymap::effective(e).iter().any(|c| list.contains(c))).map(|e| t(e.label))
                });
                self.note = Some(match clash {
                    Some(other) => (tf("keys.conflict", &[("other", &other)]), true),
                    None => (t("keys.saved"), false),
                });
            }
            Err(e) => self.note = Some((format!("{e:#}"), true)),
        }
        cx.notify();
    }

    fn key_down(&mut self, ev: &KeyDownEvent, cx: &mut Context<Self>) {
        let Some(id) = self.recording else { return };
        let k = &ev.keystroke;
        if k.key == "escape" && !k.modifiers.modified() {
            self.recording = None;
            cx.stop_propagation();
            cx.notify();
            return;
        }
        if ["shift", "control", "alt", "platform", "function", "cmd", "ctrl", "win", "super"].contains(&k.key.as_str()) {
            return;
        }
        cx.stop_propagation();
        match Chord::from_press(k.modifiers.control, k.modifiers.alt, k.modifiers.shift, k.modifiers.platform, &k.key, crate::keymap::mac()) {
            Some(chord) => {
                self.recording = None;
                self.apply(id, Some(vec![chord]), cx);
            }
            None => {
                self.note = Some((t("keys.need_modifier"), true));
                cx.notify();
            }
        }
    }
}

impl Render for ShortcutsSettings {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let q = self.query.clone();
        let o = crate::keymap::overrides();
        let problems: Vec<AnyElement> = o
            .diagnostics
            .iter()
            .map(|d| {
                row()
                    .px(px(24.))
                    .py(px(4.))
                    .gap(px(8.))
                    .child(tag(t(if d.severity == Severity::Error { "keys.error" } else { "keys.warning" }), if d.severity == Severity::Error { Tone::Err } else { Tone::Info }, cx))
                    .child(div().flex_1().min_w_0().whitespace_normal().text_size(px(12.)).text_color(p.fg2).child(d.message.clone()))
                    .into_any_element()
            })
            .collect();
        let file = keybindings::path();
        let file2 = file.clone();
        let head = row()
            .px(px(24.))
            .py(px(10.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.line)
            .child(div().flex_1().text_size(px(12.)).text_color(p.fg3).child(t("keys.intro")))
            .child(btn("keys-reveal", t("keys.show_file"), Btn::Ghost, true, cx).on_click(move |_, _, cx| {
                if file.exists() {
                    crate::ui::system::reveal(&file, cx);
                } else if let Some(dir) = file.parent() {
                    crate::ui::system::reveal(dir, cx);
                }
            }))
            .child(btn("keys-reset-all", t("keys.reset_all"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                let _ = &file2;
                match keybindings::reset_all() {
                    Ok(backup) => {
                        crate::bind_keys(cx);
                        this.note = Some((backup.map(|b| tf("keys.reset_done", &[("file", &b.display().to_string())])).unwrap_or_else(|| t("keys.nothing_to_reset")), false));
                    }
                    Err(e) => this.note = Some((format!("{e:#}"), true)),
                }
                cx.notify();
            })));
        let note = self.note.clone().map(|(text, bad)| div().px(px(24.)).py(px(6.)).text_size(px(12.)).text_color(if bad { p.st_err } else { p.st_done }).child(text));
        let mut rows: Vec<AnyElement> = vec![];
        let mut last_group = "";
        for e in crate::keymap::entries() {
            let label = t(e.label);
            let keys = crate::keymap::shown(&crate::keymap::effective(&e));
            if !q.trim().is_empty() && !matches(&format!("{label} {keys}"), &q) {
                continue;
            }
            if e.group != last_group {
                last_group = e.group;
                rows.push(div().px(px(24.)).pt(px(14.)).pb(px(4.)).child(section_label(t(e.group), cx)).into_any_element());
            }
            let id = e.id;
            let recording = self.recording == Some(id);
            let custom = crate::keymap::is_custom(&e);
            let keys_el = div()
                .id(SharedString::from(format!("rec-{id}")))
                .cursor_pointer()
                .rounded(px(6.))
                .px(px(4.))
                .when(recording, |d| d.bg(p.accent_soft))
                .hover(|s| s.bg(p.hover))
                .child(if recording { kbd(t("keys.press"), cx) } else { kbd(keys, cx) })
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.recording = Some(id);
                    this.note = None;
                    window.focus(&this.focus, cx);
                    cx.notify();
                }));
            let control = row()
                .gap(px(4.))
                .child(keys_el)
                .when(custom, |d| {
                    d.child(icon_button_sized(SharedString::from(format!("reset-{id}")), IconName::RotateCcw, t("keys.reset"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.apply(id, None, cx))))
                })
                .child(icon_button_sized(SharedString::from(format!("unbind-{id}")), IconName::X, t("keys.remove"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.apply(id, Some(vec![]), cx))));
            rows.push(row().h(px(44.)).flex_none().px(px(24.)).gap(px(16.)).border_b_1().border_color(p.line).child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(label)).child(control).into_any_element());
        }
        // Fixed keys and custom commands: shown, changed in the file only.
        for (title, list) in crate::keymap::groups() {
            for (label, keys) in list {
                let fixed = crate::keymap::entries().iter().all(|e| t(e.label) != label);
                if fixed && (q.trim().is_empty() || matches(&format!("{label} {keys}"), &q)) {
                    rows.push(
                        row()
                            .h(px(40.))
                            .flex_none()
                            .px(px(24.))
                            .gap(px(16.))
                            .border_b_1()
                            .border_color(p.line)
                            .child(div().flex_1().text_size(px(13.)).text_color(p.fg2).child(format!("{label} \u{b7} {}", t(title))))
                            .child(kbd(keys, cx))
                            .into_any_element(),
                    );
                }
            }
        }
        col().id("shortcuts").track_focus(&self.focus).on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| this.key_down(ev, cx))).child(head).children(problems).children(note).children(rows)
    }
}

// ---- Project: secrets & environment -----------------------------------------

pub struct ProjectSettings {
    state: Entity<AppState>,
    root: Option<PathBuf>,
    env: ProjectEnv,
    key: Entity<InputState>,
    value: Entity<InputState>,
    secret_name: Entity<InputState>,
    secret_value: Entity<InputState>,
    source: Source,
    checks: Vec<(String, Result<(), String>)>,
    checking: bool,
    pub query: String,
}

impl ProjectSettings {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let root = state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let env = root.as_deref().map(project_env::get).unwrap_or_default();
        Self {
            state,
            root,
            env,
            key: cx.new(|cx| InputState::new(window, cx).placeholder(t("project_env.key_placeholder"))),
            value: cx.new(|cx| InputState::new(window, cx).placeholder(t("project_env.value_placeholder"))),
            secret_name: cx.new(|cx| InputState::new(window, cx).placeholder(t("project_env.secret_name"))),
            secret_value: cx.new(|cx| InputState::new(window, cx).masked(true).placeholder(t("project_env.secret_value"))),
            source: Source::Value,
            checks: vec![],
            checking: false,
            query: String::new(),
        }
    }

    fn toast(&self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if let Err(e) = project_env::set(&root, &self.env) {
            self.toast(format!("{e:#}"), true, cx);
        }
        cx.notify();
    }

    fn add_var(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let key = self.key.read(cx).value().to_string();
        let value = self.value.read(cx).value().to_string();
        // A pasted `.env` block in the key field adds every pair.
        let pairs = if key.contains('=') { project_env::parse_dotenv(&key) } else { vec![(key.trim().to_string(), value)] };
        if let Some((bad, _)) = pairs.iter().find(|(k, _)| project_env::check_name(k).is_err()) {
            self.toast(tf("project_env.bad_name", &[("name", bad)]), true, cx);
            return;
        }
        let n = project_env::merge_vars(&mut self.env, pairs);
        self.key.update(cx, |s, cx| s.set_value("", window, cx));
        self.value.update(cx, |s, cx| s.set_value("", window, cx));
        self.save(cx);
        if n > 1 {
            self.toast(tf("project_env.imported", &[("n", &n.to_string())]), false, cx);
        }
    }

    fn import(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some(t("project_env.import").into()) });
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(Ok(Some(paths))) = rx.await
                && let Some(file) = paths.into_iter().next()
            {
                let text = std::fs::read_to_string(&file).unwrap_or_default();
                let _ = this.update(cx, |this, cx| {
                    let n = project_env::merge_vars(&mut this.env, project_env::parse_dotenv(&text));
                    this.save(cx);
                    this.toast(tf("project_env.imported", &[("n", &n.to_string())]), false, cx);
                });
            }
        })
        .detach();
    }

    fn add_secret(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let name = self.secret_name.read(cx).value().trim().to_string();
        let value = self.secret_value.read(cx).value().to_string();
        if project_env::check_name(&name).is_err() {
            self.toast(tf("project_env.bad_name", &[("name", &name)]), true, cx);
            return;
        }
        let mut secret = Secret { name: name.clone(), source: self.source.clone(), ..Secret::default() };
        if self.source != Source::Value {
            secret.reference = value.trim().to_string();
        }
        self.env.secrets.retain(|s| s.name != name);
        self.env.secrets.push(secret);
        self.save(cx);
        if self.source == Source::Value && !value.is_empty() {
            // The keychain may block: off the UI thread.
            let state = self.state.clone();
            let job = crate::ui::blocking(cx, move || project_env::set_value(&root, &name, &value));
            cx.spawn(async move |_, cx| {
                if let Some(Err(e)) = job.await {
                    state.update(cx, |s, cx| {
                        s.toast(format!("{e:#}"), true);
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        self.secret_name.update(cx, |s, cx| s.set_value("", window, cx));
        self.secret_value.update(cx, |s, cx| s.set_value("", window, cx));
    }

    fn check(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        self.checking = true;
        let job = crate::ui::blocking(cx, move || project_env::check(&root));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.checking = false;
                this.checks = res;
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// "Found a setup command in conductor.json" card.
    fn conductor(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let root = self.root.clone()?;
        let scripts = project_env::conductor_scripts(&root)?;
        let store = cosmo_core::store::Store::new(&root);
        let current = cosmo_core::git::worktree_config_as_written(&store);
        if !current.setup.is_empty() || scripts.setup.is_none() {
            return None;
        }
        let p = pal(cx);
        let setup = scripts.setup.clone().unwrap_or_default();
        Some(
            col()
                .mx(px(24.))
                .my(px(12.))
                .p(px(14.))
                .gap(px(8.))
                .rounded(px(10.))
                .bg(p.accent_soft)
                .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("conductor.title")))
                .child(div().text_size(px(12.)).text_color(p.fg2).child(t("conductor.body")))
                .child(code(setup, cx))
                .child(row().child(btn("conductor-save", t("conductor.save"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    let res = store.update_json("worktree.json", |v: &mut serde_json::Value| {
                        if !v.is_object() {
                            *v = serde_json::json!({});
                        }
                        v["setup"] = serde_json::json!([scripts.setup.clone().unwrap_or_default()]);
                        if let Some(a) = &scripts.archive {
                            v["archive"] = serde_json::json!([a]);
                        }
                    });
                    match res {
                        Ok(()) => this.toast(t("conductor.saved"), false, cx),
                        Err(e) => this.toast(format!("{e:#}"), true, cx),
                    }
                    cx.notify();
                }))))
                .into_any_element(),
        )
    }
}

impl Render for ProjectSettings {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let Some(root) = self.root.clone() else { return col().child(intro(t("project_env.no_workspace"), cx)) };
        let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let vars: Vec<AnyElement> = self
            .env
            .vars
            .iter()
            .enumerate()
            .map(|(i, (k, v))| {
                let k2 = k.clone();
                row()
                    .h(px(36.))
                    .px(px(24.))
                    .gap(px(10.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(div().w(px(200.)).truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(k.clone()))
                    .child(div().flex_1().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(v.clone()))
                    .child(icon_button_sized(("var-del", i), IconName::Trash, t("common.remove"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                        this.env.vars.retain(|(k, _)| *k != k2);
                        this.save(cx);
                    })))
                    .into_any_element()
            })
            .collect();
        let secrets: Vec<AnyElement> = self
            .env
            .secrets
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let n2 = s.name.clone();
                let root2 = root.clone();
                let source = match s.source {
                    Source::Value => t("project_env.this_device"),
                    Source::OnePassword => "1Password".to_string(),
                    Source::Aws => "AWS Secrets Manager".to_string(),
                };
                let status = self.checks.iter().find(|(n, _)| *n == s.name).map(|(_, r)| match r {
                    Ok(()) => tag(t("project_env.ready"), Tone::Ok, cx).into_any_element(),
                    Err(e) => row().gap(px(6.)).child(tag(t("project_env.failed"), Tone::Err, cx)).child(div().max_w(px(180.)).truncate().text_size(px(11.)).text_color(p.fg3).child(e.clone())).into_any_element(),
                });
                row()
                    .h(px(36.))
                    .px(px(24.))
                    .gap(px(10.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(div().w(px(200.)).truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(s.name.clone()))
                    .child(div().flex_1().truncate().text_size(px(12.)).text_color(p.fg3).child(if s.reference.is_empty() { source } else { format!("{source} \u{b7} {}", s.reference) }))
                    .children(status)
                    .child(icon_button_sized(("secret-del", i), IconName::Trash, t("common.remove"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                        this.env.secrets.retain(|s| s.name != n2);
                        let (r, n) = (root2.clone(), n2.clone());
                        std::thread::spawn(move || {
                            let _ = project_env::set_value(&r, &n, "");
                        });
                        this.save(cx);
                    })))
                    .into_any_element()
            })
            .collect();
        let (kf, vf, sf, svf) = (is_focused(&self.key, window, cx), is_focused(&self.value, window, cx), is_focused(&self.secret_name, window, cx), is_focused(&self.secret_value, window, cx));
        let sources = segmented(cx).children([(Source::Value, t("project_env.this_device")), (Source::OnePassword, "1Password".to_string()), (Source::Aws, "AWS".to_string())].into_iter().map(|(src, label)| {
            let on = self.source == src;
            seg(SharedString::from(format!("src-{label}")), label, on, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.source = src.clone();
                cx.notify();
            }))
        }));
        let value_hint = match self.source {
            Source::Value => t("project_env.secret_value"),
            Source::OnePassword => "op://vault/item/field".to_string(),
            Source::Aws => t("project_env.aws_id"),
        };
        let conductor = self.conductor(cx);
        col()
            .child(intro(tf("project_env.intro", &[("name", &name)]), cx))
            .children(conductor)
            .child(
                row()
                    .px(px(24.))
                    .pt(px(14.))
                    .pb(px(6.))
                    .gap(px(8.))
                    .child(div().flex_1().child(section_label(t("project_env.vars"), cx)))
                    .child(btn("env-import", t("project_env.import"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, w, cx| this.import(w, cx)))),
            )
            .children(vars)
            .child(
                row()
                    .px(px(24.))
                    .py(px(8.))
                    .gap(px(8.))
                    .child(div().w(px(200.)).child(text_field(&self.key, kf, cx)))
                    .child(div().flex_1().child(text_field(&self.value, vf, cx)))
                    .child(btn("env-add", t("project_env.add_var"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, w, cx| this.add_var(w, cx)))),
            )
            .child(
                row()
                    .px(px(24.))
                    .pt(px(18.))
                    .pb(px(6.))
                    .gap(px(8.))
                    .child(div().flex_1().child(section_label(t("project_env.secrets"), cx)))
                    .child(btn("env-check", if self.checking { t("project_env.checking") } else { t("project_env.check") }, Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.check(cx)))),
            )
            .children(secrets)
            .child(row().px(px(24.)).pt(px(8.)).child(sources))
            .child(
                row()
                    .px(px(24.))
                    .py(px(8.))
                    .gap(px(8.))
                    .child(div().w(px(200.)).child(text_field(&self.secret_name, sf, cx)))
                    .child(div().flex_1().child(text_field(&self.secret_value, svf, cx)))
                    .child(btn("secret-add", t("project_env.add_secret"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, w, cx| this.add_secret(w, cx)))),
            )
            .child(div().px(px(24.)).pb(px(16.)).text_size(px(11.)).text_color(p.fg4).child(value_hint))
    }
}

// ---- General extras ------------------------------------------------------------

pub struct GeneralExtras {
    state: Entity<AppState>,
    title: Entity<InputState>,
    cli: Option<cosmo_core::cli_path::State>,
    doctor: Option<Vec<cosmo_core::doctor::Check>>,
    doctor_running: bool,
    /// Linked worktrees of the workspace on screen (the setup guide).
    worktrees: Option<usize>,
    pub query: String,
    _sub: Subscription,
}

impl GeneralExtras {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let tpl = state.read(cx).prefs.window_title.clone();
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        let mut this = Self { state, title: cx.new(|cx| InputState::new(window, cx).default_value(tpl).placeholder("{workspace} \u{b7} {branch}")), cli: None, doctor: None, doctor_running: false, worktrees: None, query: String::new(), _sub: sub };
        this.refresh_cli(cx);
        this
    }

    fn refresh_cli(&mut self, cx: &mut Context<Self>) {
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let job = crate::ui::blocking(cx, move || (cosmo_core::cli_path::state(), root.map(|r| cosmo_core::worktrees::list(&r).into_iter().filter(|w| !w.is_main).count())));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if let Some((st, wts)) = res {
                    this.cli = Some(st);
                    this.worktrees = wts;
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Setup guide: the first steps, done or not, with progress.
    fn guide(&self, cx: &mut Context<Self>) -> Div {
        let p = pal(cx);
        let s = self.state.read(cx);
        let steps = [
            ("guide.agent", AgentKind::all().any(|k| detect::installed(k) == Some(true))),
            ("guide.workspace", s.ws.is_some()),
            ("guide.worktree", self.worktrees.unwrap_or(0) > 0),
            ("guide.session", s.open_list().iter().any(|w| !w.runs.is_empty())),
            ("guide.cli", matches!(self.cli, Some(cosmo_core::cli_path::State::Registered(_)))),
        ];
        let done = steps.iter().filter(|(_, d)| *d).count();
        col()
            .mx(px(24.))
            .my(px(12.))
            .p(px(14.))
            .gap(px(6.))
            .rounded(px(10.))
            .bg(p.bg_sunk)
            .child(
                row()
                    .gap(px(8.))
                    .child(div().flex_1().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("guide.title")))
                    .child(tag(tf("guide.progress", &[("done", &done.to_string()), ("total", &steps.len().to_string())]), if done == steps.len() { Tone::Ok } else { Tone::Neutral }, cx)),
            )
            .children(steps.iter().map(|(key, ok)| {
                row()
                    .gap(px(8.))
                    .child(ico(if *ok { IconName::CircleCheck } else { IconName::Circle }, 13., if *ok { p.st_done } else { p.fg4 }))
                    .child(div().text_size(px(12.)).text_color(if *ok { p.fg3 } else { p.fg }).child(t(key)))
            }))
    }

    fn run_doctor(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let root = s.ws.as_ref().map(|w| w.root.clone());
        let cfg = s.config.clone();
        self.doctor_running = true;
        let job = crate::ui::blocking(cx, move || cosmo_core::doctor::run(root.as_deref(), &cfg));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.doctor_running = false;
                this.doctor = res;
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }
}

impl Render for GeneralExtras {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let q = self.query.clone();
        let pref = self.state.read(cx).prefs.keep_awake;
        let awake = segmented(cx).children([(KeepAwake::On, "awake.on"), (KeepAwake::Agent, "awake.agent"), (KeepAwake::Off, "awake.off")].into_iter().map(|(v, key)| {
            seg(SharedString::from(key), t(key), pref == v, cx).on_click(cx.listener(move |this, _, _, cx| save_prefs(&this.state, cx, |p| p.keep_awake = v)))
        }));
        use cosmo_core::cli_path::State as Cli;
        let cli = match &self.cli {
            None => div().text_size(px(12.)).text_color(p.fg3).child(t("cli.checking")).into_any_element(),
            Some(Cli::NoCli) => div().text_size(px(12.)).text_color(p.fg3).child(t("cli.none")).into_any_element(),
            Some(Cli::Registered(at)) => row().gap(px(8.)).child(tag(t("cli.registered"), Tone::Ok, cx)).child(div().max_w(px(220.)).truncate().text_size(px(11.)).text_color(p.fg3).child(at.display().to_string())).into_any_element(),
            Some(Cli::Blocked(at)) => div().max_w(px(300.)).text_size(px(12.)).text_color(p.st_err).child(tf("cli.blocked", &[("path", &at.display().to_string())])).into_any_element(),
            Some(Cli::NotRegistered(_)) => btn("cli-register", t("cli.register"), Btn::Secondary, true, cx)
                .on_click(cx.listener(|this, _, _, cx| {
                    let job = crate::ui::blocking(cx, cosmo_core::cli_path::register);
                    let state = this.state.clone();
                    cx.spawn(async move |this, cx| {
                        let res = job.await;
                        state.update(cx, |s, cx| {
                            match res {
                                Some(Ok(at)) => s.toast(tf("cli.done", &[("path", &at.display().to_string())]), false),
                                Some(Err(e)) => s.toast(format!("{e:#}"), true),
                                None => {}
                            }
                            cx.notify();
                        });
                        let _ = this.update(cx, |this, cx| this.refresh_cli(cx));
                    })
                    .detach();
                }))
                .into_any_element(),
        };
        // Background core, resuming agents on restore, saved terminal
        // screens; Quit Completely.
        let config_switch = |id: &'static str, on: bool, flip: fn(&mut cosmo_core::config::AppConfig), cx: &mut Context<Self>| {
            switch(id, on, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.state.update(cx, |s, cx| {
                    flip(&mut s.config);
                    s.save_config();
                    cx.notify();
                })
            }))
        };
        let cfg = self.state.read(cx).config.clone();
        let keep = config_switch("sw-keep-running", cfg.keep_running_in_background, |c| c.keep_running_in_background = !c.keep_running_in_background, cx);
        let resume = config_switch("sw-resume-agents", cfg.resume_agents_on_restore, |c| c.resume_agents_on_restore = !c.resume_agents_on_restore, cx);
        let history = col()
            .items_end()
            .gap(px(4.))
            .child(config_switch("sw-terminal-history", cfg.terminal_history, |c| c.terminal_history = !c.terminal_history, cx))
            .child(div().max_w(px(300.)).text_size(px(11.)).text_color(p.fg3).child(t("settings.terminal_history_hint")));
        let kept_n = cosmo_core::term::kept_live_count();
        let background = row()
            .gap(px(8.))
            .child(div().text_size(px(12.)).text_color(p.fg3).child(if cosmo_core::term::background_attached() {
                tf("settings.background_count", &[("n", &kept_n.to_string())])
            } else {
                t("settings.background_off")
            }))
            .child(btn("quit-completely", t("settings.quit_completely"), Btn::Danger, true, cx).on_click(|_, window, cx| window.dispatch_action(Box::new(crate::QuitCompletely), cx)));
        let coord_on = self.state.read(cx).config.coordinators_approve;
        let coord = switch("sw-coord", coord_on, cx).on_click(cx.listener(|this, _, _, cx| {
            this.state.update(cx, |s, cx| {
                s.config.coordinators_approve = !s.config.coordinators_approve;
                s.save_config();
                cx.notify();
            })
        }));
        let focused = is_focused(&self.title, window, cx);
        let title = row()
            .gap(px(6.))
            .child(div().w(px(220.)).child(text_field(&self.title, focused, cx)))
            .child(btn("title-save", t("common.save"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                let v = this.title.read(cx).value().to_string();
                save_prefs(&this.state, cx, |p| p.window_title = v);
            })));
        let doctor_btn = btn("doctor-run", if self.doctor_running { t("doctor_ui.running") } else { t("doctor_ui.run") }, Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.run_doctor(cx)));
        let checks: Vec<AnyElement> = self
            .doctor
            .iter()
            .flatten()
            .map(|c| {
                use cosmo_core::doctor::Level;
                let tone = match c.level {
                    Level::Pass => Tone::Ok,
                    Level::Warn => Tone::Info,
                    Level::Fail => Tone::Err,
                };
                let label = match c.level {
                    Level::Pass => t("doctor_ui.pass"),
                    Level::Warn => t("doctor_ui.warn"),
                    Level::Fail => t("doctor_ui.fail"),
                };
                row()
                    .px(px(24.))
                    .py(px(6.))
                    .items_start()
                    .gap(px(10.))
                    .child(div().w(px(56.)).child(tag(label, tone, cx)))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(px(12.)).text_color(p.fg).child(c.message.clone()))
                            .when_some(c.fix.clone(), |d, f| d.child(div().text_size(px(11.)).text_color(p.fg3).child(f))),
                    )
                    .into_any_element()
            })
            .collect();
        let guide = (q.trim().is_empty() || matches(&t("guide.title"), &q)).then(|| self.guide(cx));
        col()
            .children(guide)
            .children(srow(t("settings.keep_running"), keep, &q, cx))
            .children(srow(t("settings.background_sessions"), background, &q, cx))
            .children(srow(t("settings.resume_agents"), resume, &q, cx))
            .children(srow(t("settings.terminal_history"), history, &q, cx))
            .children(srow(t("settings.keep_awake"), awake, &q, cx))
            .children(srow(t("settings.coordinators_approve"), coord, &q, cx))
            .children(srow(t("settings.cli_path"), cli, &q, cx))
            .children(srow(t("settings.window_title"), title, &q, cx))
            .children(srow(t("settings.doctor"), doctor_btn, &q, cx))
            .children(checks)
    }
}

// ---- Appearance extras -----------------------------------------------------------

pub struct AppearanceExtras {
    state: Entity<AppState>,
    pub query: String,
    _sub: Subscription,
}

impl AppearanceExtras {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        Self { state, query: String::new(), _sub: sub }
    }

    fn set_look(&mut self, window: &mut Window, cx: &mut Context<Self>, f: impl FnOnce(&mut theme::Look)) {
        save_prefs(&self.state, cx, |p| f(&mut p.look));
        let s = self.state.read(cx);
        theme::set_look(&s.prefs.look);
        let pref = s.config.theme;
        theme::apply(pref, Some(window), cx);
        cx.refresh_windows();
    }

    fn theme_chips(&self, dark: bool, cx: &mut Context<Self>) -> Div {
        let look = self.state.read(cx).prefs.look.clone();
        let current = if dark { look.dark_theme.clone() } else { look.light_theme.clone() };
        let names: Vec<Option<&'static str>> = std::iter::once(None).chain(theme::named_for(dark).into_iter().map(Some)).collect();
        row().flex_wrap().max_w(px(380.)).gap(px(4.)).children(names.into_iter().map(|n| {
            let on = current.as_deref() == n;
            let label = n.map(str::to_string).unwrap_or_else(|| t("settings.theme_cosmo"));
            let p = pal(cx);
            chip(SharedString::from(format!("th-{dark}-{}", n.unwrap_or("cosmo"))), label, None, ChipKind::Outline, cx).when(on, |d| d.bg(p.accent_soft).text_color(p.accent_text)).on_click(cx.listener(move |this, _, w, cx| {
                this.set_look(w, cx, |l| {
                    let v = n.map(str::to_string);
                    if dark {
                        l.dark_theme = v;
                    } else {
                        l.light_theme = v;
                    }
                })
            }))
        }))
    }
}

impl Render for AppearanceExtras {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let q = self.query.clone();
        let prefs = self.state.read(cx).prefs.clone();
        let bar = switch("sw-status-bar", prefs.status_bar, cx).on_click(cx.listener(|this, _, _, cx| save_prefs(&this.state, cx, |p| p.status_bar = !p.status_bar)));
        let current = prefs.look.accent.as_deref().and_then(theme::parse_color);
        let swatches = row().gap(px(6.)).children(std::iter::once(None).chain(theme::ACCENTS.iter().skip(1).map(|c| Some(*c))).map(|c| {
            let on = current == c;
            let color = theme::hex(c.unwrap_or(theme::ACCENTS[0]));
            let p = pal(cx);
            div()
                .id(SharedString::from(format!("accent-{}", c.unwrap_or(0))))
                .size(px(22.))
                .rounded_full()
                .bg(color)
                .cursor_pointer()
                .when(on, |d| d.border_2().border_color(p.fg))
                .on_click(cx.listener(move |this, _, w, cx| this.set_look(w, cx, |l| l.accent = c.map(|v| format!("#{v:06x}")))))
        }));
        col()
            .children(srow(t("settings.status_bar"), bar, &q, cx))
            .children(srow(t("settings.accent"), swatches, &q, cx))
            .children(srow(t("settings.dark_theme"), self.theme_chips(true, cx), &q, cx))
            .children(srow(t("settings.light_theme"), self.theme_chips(false, cx), &q, cx))
            .child(intro(t("settings.custom_colors_hint"), cx))
    }
}

#[cfg(test)]
mod tests {
    // Not `super::*`: GPUI's `test` macro would shadow Rust's `#[test]`.
    use super::{matches, section_words};

    #[test]
    fn search_matches_every_word_in_any_case() {
        assert!(matches("Play a sound when an agent needs you", "SOUND agent"));
        assert!(!matches("Theme", "sound"));
        assert!(matches("anything", "  "));
        assert!(section_words("settings.notifications").iter().any(|w| matches(w, "volume")));
        assert!(section_words("settings.appearance").iter().any(|w| matches(w, "idioma")));
        assert!(section_words("settings.shortcuts").iter().any(|w| matches(w, "palette")));
    }
}
