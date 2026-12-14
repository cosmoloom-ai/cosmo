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
//!   environment doctor, the window title template).
//!
//! Each pane is the Rust half of a pane script (`ui/settings/*.js`): its
//! state and its work, a `snapshot` for the script and an `act` for what
//! the script asks.

use super::settings::tone;
use crate::i18n::{t, tf};
use crate::prefs::{AgentSound, NoticePrefs, ToastPosition};
use crate::state::AppState;
use crate::ui::Tone;
use cosmo_core::awake::KeepAwake;
use cosmo_core::keybindings::{self, Chord, Severity};
use cosmo_core::project_env::{self, ProjectEnv, Secret, Source};
use cosmo_core::providers::{AgentKind, detect};
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};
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
            "guide.title",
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
        "settings.appearance" => &[
            "settings.theme",
            "settings.language",
            "settings.animations",
            "settings.pet",
            "settings.window_blur",
            "settings.status_bar",
            "settings.accent",
            "settings.dark_theme",
            "settings.light_theme",
        ],
        "settings.project" => &["project_env.vars", "project_env.secrets", "project_env.import", "conductor.title"],
        "settings.agents" => &[
            "settings.ollama_model",
            "settings.default_agent",
            "settings.api_key",
            "settings.command",
            "settings.extra_models",
            "login.row",
            "login.sign_in",
            "login.sign_out",
            "accounts.section",
            "accounts.auto_switch",
        ],
        "settings.mcp" => &["mcp.add_server", "mcp.cosmo_server", "mcp.in_agents", "mcp.custom", "mcp.catalog"],
        "settings.machines" => &["machines.add_title", "machines.from_config", "machines.wsl", "machines.ports", "machines.forward", "machines.open_folder"],
        "settings.terminal" => &[
            "tset.font",
            "tset.font_size",
            "tset.line_height",
            "tset.zoom",
            "tset.cursor",
            "tset.theme",
            "tset.import",
            "tset.copy_on_select",
            "tset.scroll_speed",
            "tset.scrollback",
            "tset.shell",
            "tset.new_cwd",
            "tset.floating_cwd",
            "tset.max_terminals",
            "term.quick_commands",
        ],
        "settings.integrations" => &["int.intro"],
        "settings.repositories" => &["rt.agents_pretrust", "rt.trusted"],
        _ => &[],
    };
    let mut words: Vec<String> = keys.iter().map(|k| t(k)).collect();
    if section == "settings.shortcuts" {
        words.extend(crate::keymap::groups().into_iter().flat_map(|(_, rows)| rows.into_iter().map(|(l, k)| format!("{l} {k}"))));
    }
    if section == "settings.integrations" {
        words.push("Linear Jira GitLab Bitbucket Azure DevOps Gitea token".into());
    }
    // "language" is also found by the word in other languages.
    if section == "settings.appearance" {
        words.push("language langue idioma sprache dil".into());
    }
    words
}

fn save_prefs(state: &Entity<AppState>, cx: &mut App, f: impl FnOnce(&mut crate::prefs::UiPrefs)) {
    state.update(cx, |s, cx| {
        f(&mut s.prefs);
        s.save_prefs();
        cx.notify();
    });
}

fn toast(state: &Entity<AppState>, text: String, error: bool, cx: &mut App) {
    state.update(cx, |s, cx| {
        s.toast(text, error);
        cx.notify();
    });
}

// ---- Notifications ----------------------------------------------------------

pub struct NotificationsSettings {
    state: Entity<AppState>,
    _sub: Subscription,
}

const POSITIONS: [(ToastPosition, &str); 4] = [(ToastPosition::TopLeft, "top_left"), (ToastPosition::TopRight, "top_right"), (ToastPosition::BottomLeft, "bottom_left"), (ToastPosition::BottomRight, "bottom_right")];

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum NoticeOp {
    Notify,
    Sound,
    Needs,
    Finished,
    Errors,
    Delay { ms: u64 },
    Position { pos: String },
    Volume { v: u8 },
    Test { request: bool },
    Pick { request: bool },
    Clear { request: bool },
    Agent { id: String },
}

impl NotificationsSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        Self { state, _sub: sub }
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

    pub fn snapshot(&self, cx: &App) -> Value {
        let prefs = &self.state.read(cx).prefs;
        let n = &prefs.notices;
        let sound = |request: bool| {
            let file = if request { n.sound_request.as_ref() } else { n.sound_done.as_ref() };
            json!({
                "id": if request { "req" } else { "done" },
                "request": request,
                "label": t(if request { "notify.sound_request" } else { "notify.sound_done" }),
                "name": file.and_then(|f| f.file_name()).map(|f| f.to_string_lossy().to_string()).unwrap_or_else(|| t("notify.built_in")),
                "custom": file.is_some(),
            })
        };
        let agents: Vec<Value> = detect::listed()
            .filter(|k| detect::installed(*k) == Some(true))
            .map(|k| json!({ "id": k.id(), "label": tf("notify.agent_sound", &[("agent", k.label())]), "on": n.agent_plays(k) }))
            .collect();
        json!({
            "notify": prefs.notify,
            "sound": prefs.sound,
            "needs": n.needs_you,
            "finished": n.finished,
            "errors": n.errors,
            "delay": n.delay_ms,
            "position": POSITIONS.iter().find(|(p, _)| *p == n.position).map(|(_, k)| *k).unwrap_or("bottom_right"),
            "volume": n.volume,
            "sounds": [sound(false), sound(true)],
            "agents": agents,
        })
    }

    pub fn act(&mut self, op: NoticeOp, window: &mut Window, cx: &mut Context<Self>) {
        match op {
            NoticeOp::Notify => save_prefs(&self.state, cx, |p| p.notify = !p.notify),
            NoticeOp::Sound => save_prefs(&self.state, cx, |p| p.sound = !p.sound),
            NoticeOp::Needs => self.set(cx, |n| n.needs_you = !n.needs_you),
            NoticeOp::Finished => self.set(cx, |n| n.finished = !n.finished),
            NoticeOp::Errors => self.set(cx, |n| n.errors = !n.errors),
            NoticeOp::Delay { ms } => self.set(cx, |n| n.delay_ms = ms),
            NoticeOp::Position { pos } => {
                if let Some((p, _)) = POSITIONS.iter().find(|(_, k)| *k == pos) {
                    let p = *p;
                    self.set(cx, |n| n.position = p);
                }
            }
            NoticeOp::Volume { v } => self.set(cx, |n| n.volume = v),
            NoticeOp::Test { request } => {
                let n = &self.state.read(cx).prefs.notices;
                crate::sound::play(if request { crate::sound::Sound::Request } else { crate::sound::Sound::Done }, n.sound_file(request), n.volume);
            }
            NoticeOp::Pick { request } => self.choose_sound(request, window, cx),
            NoticeOp::Clear { request } => self.set(cx, |n| if request { n.sound_request = None } else { n.sound_done = None }),
            NoticeOp::Agent { id } => {
                let Some(k) = AgentKind::from_id(&id) else { return };
                let on = self.state.read(cx).prefs.notices.agent_plays(k);
                self.set(cx, |n| {
                    n.agent_sounds.insert(k.id().to_string(), if on { AgentSound::Off } else { AgentSound::On });
                });
            }
        }
        cx.notify();
    }
}

// ---- Shortcuts ---------------------------------------------------------------

pub struct ShortcutsSettings {
    /// The action whose new keys are being pressed.
    recording: Option<&'static str>,
    note: Option<(String, bool)>,
    /// While recording, the next chord comes here before any key binding
    /// (a chord that is already bound must not run its action).
    _capture: Subscription,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum KeysOp {
    Record { id: String },
    Reset { id: String },
    Unbind { id: String },
    ResetAll,
    Reveal,
}

impl ShortcutsSettings {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let me = cx.weak_entity();
        let capture = cx.intercept_keystrokes(move |ev, _, cx| {
            let Some(this) = me.upgrade() else { return };
            if this.read(cx).recording.is_none() {
                return;
            }
            let k = ev.keystroke.clone();
            if ["shift", "control", "alt", "platform", "function", "cmd", "ctrl", "win", "super"].contains(&k.key.as_str()) {
                return;
            }
            cx.stop_propagation();
            this.update(cx, |this, cx| this.press(&k, cx));
        });
        Self { recording: None, note: None, _capture: capture }
    }

    /// A chord pressed while recording (Escape alone cancels).
    fn press(&mut self, k: &Keystroke, cx: &mut Context<Self>) {
        let Some(id) = self.recording else { return };
        if k.key == "escape" && !k.modifiers.modified() {
            self.recording = None;
            cx.notify();
            return;
        }
        match Chord::from_press(k.modifiers.control, k.modifiers.alt, k.modifiers.shift, k.modifiers.platform, &k.key, crate::keymap::mac()) {
            Some(chord) => {
                self.recording = None;
                self.apply(id, Some(vec![chord]), cx);
            }
            None => self.note = Some((t("keys.need_modifier"), true)),
        }
        cx.notify();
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

    fn entry_id(id: &str) -> Option<&'static str> {
        crate::keymap::entries().into_iter().find(|e| e.id == id).map(|e| e.id)
    }

    pub fn snapshot(&self, _cx: &App) -> Value {
        let o = crate::keymap::overrides();
        let problems: Vec<Value> = o.diagnostics.iter().map(|d| json!({ "error": d.severity == Severity::Error, "message": d.message })).collect();
        let entries = crate::keymap::entries();
        let mut groups: Vec<Value> = vec![];
        let mut last = "";
        let mut rows: Vec<Value> = vec![];
        for e in &entries {
            if e.group != last && !rows.is_empty() {
                groups.push(json!({ "title": t(last), "rows": std::mem::take(&mut rows) }));
            }
            last = e.group;
            rows.push(json!({ "id": e.id, "label": t(e.label), "keys": crate::keymap::shown(&crate::keymap::effective(e)), "custom": crate::keymap::is_custom(e) }));
        }
        if !rows.is_empty() {
            groups.push(json!({ "title": t(last), "rows": rows }));
        }
        // Fixed keys and custom commands: shown, changed in the file only.
        let mut fixed: Vec<Value> = vec![];
        for (title, list) in crate::keymap::groups() {
            for (label, keys) in list {
                if entries.iter().all(|e| t(e.label) != label) {
                    fixed.push(json!({ "label": format!("{label} \u{b7} {}", t(title)), "keys": keys }));
                }
            }
        }
        json!({
            "problems": problems,
            "note": self.note.as_ref().map(|(text, bad)| json!({ "text": text, "bad": bad })),
            "recording": self.recording,
            "groups": groups,
            "fixed": fixed,
        })
    }

    pub fn act(&mut self, op: KeysOp, cx: &mut Context<Self>) {
        match op {
            KeysOp::Record { id } => {
                self.recording = Self::entry_id(&id);
                self.note = None;
            }
            KeysOp::Reset { id } => {
                if let Some(id) = Self::entry_id(&id) {
                    self.apply(id, None, cx);
                }
            }
            KeysOp::Unbind { id } => {
                if let Some(id) = Self::entry_id(&id) {
                    self.apply(id, Some(vec![]), cx);
                }
            }
            KeysOp::ResetAll => match keybindings::reset_all() {
                Ok(backup) => {
                    crate::bind_keys(cx);
                    self.note = Some((backup.map(|b| tf("keys.reset_done", &[("file", &b.display().to_string())])).unwrap_or_else(|| t("keys.nothing_to_reset")), false));
                }
                Err(e) => self.note = Some((format!("{e:#}"), true)),
            },
            KeysOp::Reveal => {
                let file = keybindings::path();
                if file.exists() {
                    crate::ui::system::reveal(&file, cx);
                } else if let Some(dir) = file.parent() {
                    crate::ui::system::reveal(dir, cx);
                }
            }
        }
        cx.notify();
    }
}

// ---- Project: secrets & environment -----------------------------------------

pub struct ProjectSettings {
    state: Entity<AppState>,
    root: Option<PathBuf>,
    env: ProjectEnv,
    /// Bumped when the variable's / the secret's fields clear (added).
    var_rev: u64,
    secret_rev: u64,
    source: Source,
    checks: Vec<(String, Result<(), String>)>,
    checking: bool,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ProjectOp {
    Import,
    AddVar { key: String, value: String },
    DelVar { key: String },
    AddSecret { name: String, value: String },
    DelSecret { name: String },
    Source { v: String },
    Check,
    Conductor,
}

fn source_key(s: &Source) -> &'static str {
    match s {
        Source::Value => "value",
        Source::OnePassword => "op",
        Source::Aws => "aws",
    }
}

fn source_label(s: &Source) -> String {
    match s {
        Source::Value => t("project_env.this_device"),
        Source::OnePassword => "1Password".to_string(),
        Source::Aws => "AWS Secrets Manager".to_string(),
    }
}

impl ProjectSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let root = state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let env = root.as_deref().map(project_env::get).unwrap_or_default();
        Self { state, root, env, var_rev: 0, secret_rev: 0, source: Source::Value, checks: vec![], checking: false }
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        if let Err(e) = project_env::set(&root, &self.env) {
            toast(&self.state, format!("{e:#}"), true, cx);
        }
        cx.notify();
    }

    fn add_var(&mut self, key: String, value: String, cx: &mut Context<Self>) {
        // A pasted `.env` block in the key field adds every pair.
        let pairs = if key.contains('=') { project_env::parse_dotenv(&key) } else { vec![(key.trim().to_string(), value)] };
        if let Some((bad, _)) = pairs.iter().find(|(k, _)| project_env::check_name(k).is_err()) {
            toast(&self.state, tf("project_env.bad_name", &[("name", bad)]), true, cx);
            return;
        }
        let n = project_env::merge_vars(&mut self.env, pairs);
        self.var_rev += 1;
        self.save(cx);
        if n > 1 {
            toast(&self.state, tf("project_env.imported", &[("n", &n.to_string())]), false, cx);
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
                    toast(&this.state, tf("project_env.imported", &[("n", &n.to_string())]), false, cx);
                });
            }
        })
        .detach();
    }

    fn add_secret(&mut self, name: String, value: String, cx: &mut Context<Self>) {
        let Some(root) = self.root.clone() else { return };
        let name = name.trim().to_string();
        if project_env::check_name(&name).is_err() {
            toast(&self.state, tf("project_env.bad_name", &[("name", &name)]), true, cx);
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
        self.secret_rev += 1;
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

    /// "Found a setup command in conductor.json": the command, when the
    /// project has none of its own.
    fn conductor(&self) -> Option<(project_env::ConductorScripts, cosmo_core::store::Store)> {
        let root = self.root.clone()?;
        let scripts = project_env::conductor_scripts(&root)?;
        let store = cosmo_core::store::Store::new(&root);
        let current = cosmo_core::git::worktree_config_as_written(&store);
        if !current.setup.is_empty() || scripts.setup.is_none() {
            return None;
        }
        Some((scripts, store))
    }

    fn save_conductor(&mut self, cx: &mut Context<Self>) {
        let Some((scripts, store)) = self.conductor() else { return };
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
            Ok(()) => toast(&self.state, t("conductor.saved"), false, cx),
            Err(e) => toast(&self.state, format!("{e:#}"), true, cx),
        }
        cx.notify();
    }

    pub fn snapshot(&self, _cx: &App) -> Value {
        let Some(root) = &self.root else { return json!({ "workspace": null }) };
        let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let secrets: Vec<Value> = self
            .env
            .secrets
            .iter()
            .map(|s| {
                let source = source_label(&s.source);
                let status = self.checks.iter().find(|(n, _)| *n == s.name).map(|(_, r)| match r {
                    Ok(()) => json!({ "ok": true }),
                    Err(e) => json!({ "ok": false, "error": e }),
                });
                json!({ "name": s.name, "where": if s.reference.is_empty() { source } else { format!("{source} \u{b7} {}", s.reference) }, "status": status })
            })
            .collect();
        let sources: Vec<Value> = [Source::Value, Source::OnePassword, Source::Aws].iter().map(|s| json!({ "id": source_key(s), "label": if *s == Source::Aws { "AWS".to_string() } else { source_label(s) } })).collect();
        let hint = match self.source {
            Source::Value => t("project_env.secret_value"),
            Source::OnePassword => "op://vault/item/field".to_string(),
            Source::Aws => t("project_env.aws_id"),
        };
        json!({
            "workspace": name,
            "vars": self.env.vars.iter().map(|(k, v)| json!({ "key": k, "value": v })).collect::<Vec<_>>(),
            "secrets": secrets,
            "source": source_key(&self.source),
            "sources": sources,
            "hint": hint,
            "checking": self.checking,
            "var_rev": self.var_rev,
            "secret_rev": self.secret_rev,
            "conductor": self.conductor().map(|(s, _)| s.setup.unwrap_or_default()),
        })
    }

    pub fn act(&mut self, op: ProjectOp, window: &mut Window, cx: &mut Context<Self>) {
        match op {
            ProjectOp::Import => self.import(window, cx),
            ProjectOp::AddVar { key, value } => self.add_var(key, value, cx),
            ProjectOp::DelVar { key } => {
                self.env.vars.retain(|(k, _)| *k != key);
                self.save(cx);
            }
            ProjectOp::AddSecret { name, value } => self.add_secret(name, value, cx),
            ProjectOp::DelSecret { name } => {
                self.env.secrets.retain(|s| s.name != name);
                if let Some(root) = self.root.clone() {
                    std::thread::spawn(move || {
                        let _ = project_env::set_value(&root, &name, "");
                    });
                }
                self.save(cx);
            }
            ProjectOp::Source { v } => {
                self.source = match v.as_str() {
                    "op" => Source::OnePassword,
                    "aws" => Source::Aws,
                    _ => Source::Value,
                }
            }
            ProjectOp::Check => self.check(cx),
            ProjectOp::Conductor => self.save_conductor(cx),
        }
        cx.notify();
    }
}

// ---- General extras ------------------------------------------------------------

pub struct GeneralExtras {
    state: Entity<AppState>,
    cli: Option<cosmo_core::cli_path::State>,
    doctor: Option<Vec<cosmo_core::doctor::Check>>,
    doctor_running: bool,
    /// Linked worktrees of the workspace on screen (the setup guide).
    worktrees: Option<usize>,
    _sub: Subscription,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ExtrasOp {
    Awake { v: String },
    KeepRunning,
    Resume,
    History,
    Coordinators,
    RegisterCli,
    SaveTitle { text: String },
    Doctor,
    StopAgents,
}

impl GeneralExtras {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        let mut this = Self { state, cli: None, doctor: None, doctor_running: false, worktrees: None, _sub: sub };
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

    fn register_cli(&mut self, cx: &mut Context<Self>) {
        let job = crate::ui::blocking(cx, cosmo_core::cli_path::register);
        let state = self.state.clone();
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
    }

    pub fn snapshot(&self, cx: &App) -> Value {
        use cosmo_core::cli_path::State as Cli;
        let s = self.state.read(cx);
        // Setup guide: the first steps, done or not, with progress.
        let steps = [
            ("guide.agent", AgentKind::all().any(|k| detect::installed(k) == Some(true))),
            ("guide.workspace", s.ws.is_some()),
            ("guide.worktree", self.worktrees.unwrap_or(0) > 0),
            ("guide.session", s.open_list().iter().any(|w| !w.runs.is_empty())),
            ("guide.cli", matches!(self.cli, Some(Cli::Registered(_)))),
        ];
        let done = steps.iter().filter(|(_, d)| *d).count();
        let cli = match &self.cli {
            None => json!({ "state": "checking" }),
            Some(Cli::NoCli) => json!({ "state": "none" }),
            Some(Cli::Registered(at)) => json!({ "state": "registered", "path": at.display().to_string() }),
            Some(Cli::Blocked(at)) => json!({ "state": "blocked", "text": tf("cli.blocked", &[("path", &at.display().to_string())]) }),
            Some(Cli::NotRegistered(_)) => json!({ "state": "not_registered" }),
        };
        let cfg = &s.config;
        let doctor: Vec<Value> = self
            .doctor
            .iter()
            .flatten()
            .map(|c| {
                use cosmo_core::doctor::Level;
                let (label, tn) = match c.level {
                    Level::Pass => (t("doctor_ui.pass"), Tone::Ok),
                    Level::Warn => (t("doctor_ui.warn"), Tone::Info),
                    Level::Fail => (t("doctor_ui.fail"), Tone::Err),
                };
                json!({ "label": label, "tone": tone(tn), "message": c.message, "fix": c.fix })
            })
            .collect();
        json!({
            "guide": {
                "steps": steps.iter().map(|(k, ok)| json!({ "label": t(k), "ok": ok })).collect::<Vec<_>>(),
                "progress": tf("guide.progress", &[("done", &done.to_string()), ("total", &steps.len().to_string())]),
                "complete": done == steps.len(),
            },
            "keep_running": cfg.keep_running_in_background,
            "agents_running": s.busy_all().agents,
            "background": if cosmo_core::term::background_attached() { tf("settings.background_count", &[("n", &cosmo_core::term::kept_live_count().to_string())]) } else { t("settings.background_off") },
            "resume": cfg.resume_agents_on_restore,
            "history": cfg.terminal_history,
            "awake": match s.prefs.keep_awake { KeepAwake::On => "on", KeepAwake::Agent => "agent", KeepAwake::Off => "off" },
            "coordinators": cfg.coordinators_approve,
            "title": s.prefs.window_title,
            "cli": cli,
            "doctor_running": self.doctor_running,
            "doctor": doctor,
        })
    }

    pub fn act(&mut self, op: ExtrasOp, window: &mut Window, cx: &mut Context<Self>) {
        let flip = |this: &mut Self, cx: &mut Context<Self>, f: fn(&mut cosmo_core::config::AppConfig)| {
            this.state.update(cx, |s, cx| {
                f(&mut s.config);
                s.save_config();
                cx.notify();
            })
        };
        match op {
            ExtrasOp::Awake { v } => {
                let v = match v.as_str() {
                    "on" => KeepAwake::On,
                    "agent" => KeepAwake::Agent,
                    _ => KeepAwake::Off,
                };
                save_prefs(&self.state, cx, |p| p.keep_awake = v);
            }
            ExtrasOp::KeepRunning => flip(self, cx, |c| c.keep_running_in_background = !c.keep_running_in_background),
            ExtrasOp::Resume => flip(self, cx, |c| c.resume_agents_on_restore = !c.resume_agents_on_restore),
            ExtrasOp::History => flip(self, cx, |c| c.terminal_history = !c.terminal_history),
            ExtrasOp::Coordinators => flip(self, cx, |c| c.coordinators_approve = !c.coordinators_approve),
            ExtrasOp::RegisterCli => self.register_cli(cx),
            ExtrasOp::SaveTitle { text } => save_prefs(&self.state, cx, |p| p.window_title = text),
            ExtrasOp::Doctor => self.run_doctor(cx),
            ExtrasOp::StopAgents => window.dispatch_action(Box::new(crate::StopAllAgents), cx),
        }
        cx.notify();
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
