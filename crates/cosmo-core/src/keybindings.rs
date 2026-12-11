//! Remappable shortcuts: overrides in `<config dir>/keybindings.json`:
//!
//! ```json
//! { "version": 1,
//!   "keybindings": { "app.palette": ["Mod+P"], "app.theme": null },
//!   "platforms": { "darwin": {}, "linux": {}, "win32": {} },
//!   "commands": [ { "key": "Ctrl+Alt+T", "command": "npm test", "description": "Tests", "type": "pane" } ] }
//! ```
//!
//! A value is a chord, a list of chords, or `null`/`false` (unbound); an
//! action left out keeps its default. `platforms.<os>` is read after
//! `keybindings`. Chords are written the way (`Mod+Shift+K`; `Mod` is Cmd
//! on macOS and Ctrl elsewhere); lower-case form (`ctrl+alt+]`) and
//! GPUI's (`ctrl-shift-k`) are read too. Unknown actions are warnings, bad
//! chords errors; a file that does not parse keeps the
//! defaults, is left where it is and the error is reported (never moved
//! aside). `commands` are the custom command keybindings
//! (`[[keys.command]]`): `pane` runs the command in a new terminal, `shell`
//! runs it detached in the workspace folder, `plugin_action` runs an
//! installed plugin's action (`command` is its `plugin.id.action`). A
//! plugin action can also be bound like an app action, under its name
//! `plugin:<plugin.id>.<action>` in `keybindings` or `platforms.<os>`.

use crate::config::AppConfig;
use anyhow::{Result, bail};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::PathBuf;

pub const FILE: &str = "keybindings.json";
const VERSION: u64 = 1;

/// The file's path in the config folder (`COSMO_CONFIG_DIR` honoured).
pub fn path() -> PathBuf {
    AppConfig::dir().join(FILE)
}

/// The current platform's section name.
pub fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(windows) {
        "win32"
    } else {
        "linux"
    }
}

/// One key chord: modifiers and a key.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Chord {
    /// The platform's main modifier (Cmd on macOS, Ctrl elsewhere).
    pub primary: bool,
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    /// Cmd / Super / Win, spelled out.
    pub cmd: bool,
    /// The key as GPUI names it (`k`, `up`, `,`, `f5`, `enter`…).
    pub key: String,
}

/// Named keys and their GPUI names.
const NAMED: &[(&str, &str)] = &[
    ("arrowup", "up"),
    ("up", "up"),
    ("arrowdown", "down"),
    ("down", "down"),
    ("arrowleft", "left"),
    ("left", "left"),
    ("arrowright", "right"),
    ("right", "right"),
    ("enter", "enter"),
    ("return", "enter"),
    ("escape", "escape"),
    ("esc", "escape"),
    ("tab", "tab"),
    ("space", "space"),
    ("backspace", "backspace"),
    ("delete", "delete"),
    ("del", "delete"),
    ("insert", "insert"),
    ("home", "home"),
    ("end", "end"),
    ("pageup", "pageup"),
    ("pagedown", "pagedown"),
    ("comma", ","),
    ("period", "."),
    ("dot", "."),
    ("slash", "/"),
    ("backslash", "\\"),
    ("minus", "-"),
    ("equal", "="),
    ("equals", "="),
    ("plus", "+"),
    ("backtick", "`"),
    ("backquote", "`"),
    ("grave", "`"),
    ("semicolon", ";"),
    ("quote", "'"),
    ("bracketleft", "["),
    ("bracketright", "]"),
];

const PUNCT: &str = ",./\\-=+`;'[]~";

fn key_name(raw: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    if let Some((_, k)) = NAMED.iter().find(|(n, _)| *n == lower) {
        return Some(k.to_string());
    }
    let mut chars = lower.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        if c.is_ascii_alphanumeric() || PUNCT.contains(c) {
            return Some(c.to_string());
        }
        return None;
    }
    if let Some(n) = lower.strip_prefix('f').and_then(|n| n.parse::<u8>().ok())
        && (1..=24).contains(&n)
    {
        return Some(format!("f{n}"));
    }
    None
}

impl Chord {
    /// Read a chord in the `Mod+Shift+K`, `ctrl+alt+]` or GPUI's
    /// `ctrl-shift-k` form.
    pub fn parse(text: &str) -> std::result::Result<Chord, String> {
        let text = text.trim();
        if text.is_empty() {
            return Err("empty shortcut".into());
        }
        // `+` separates, unless it is the key itself (`Mod++`); GPUI uses `-`.
        let sep = if text.contains('+') && text != "+" { '+' } else { '-' };
        let mut parts: Vec<String> = text.split(sep).map(str::to_string).collect();
        // A trailing separator pair (`Ctrl++`, `ctrl--`) is the key.
        if parts.len() >= 2 && parts[parts.len() - 1].is_empty() && parts[parts.len() - 2].is_empty() {
            parts.truncate(parts.len() - 2);
            parts.push(sep.to_string());
        }
        let parts: Vec<&str> = parts.iter().map(String::as_str).filter(|p| !p.is_empty()).collect();
        let Some((last, mods)) = parts.split_last() else { return Err(format!("no key in `{text}`")) };
        let mut c = Chord::default();
        for m in mods {
            match m.to_ascii_lowercase().as_str() {
                "mod" | "cmdorctrl" | "commandorcontrol" => c.primary = true,
                "ctrl" | "control" => c.ctrl = true,
                "alt" | "option" | "opt" => c.alt = true,
                "shift" => c.shift = true,
                "cmd" | "command" | "meta" | "super" | "win" | "platform" => c.cmd = true,
                other => return Err(format!("unknown modifier `{other}`")),
            }
        }
        c.key = key_name(last).ok_or_else(|| format!("unknown key `{last}`"))?;
        if !(c.primary || c.ctrl || c.alt || c.cmd) && c.key.chars().count() == 1 {
            return Err(format!("`{text}` needs Ctrl, Alt or Cmd"));
        }
        Ok(c)
    }

    /// Resolve `Mod` for a platform: Cmd on macOS, Ctrl elsewhere.
    fn resolved(&self, mac: bool) -> (bool, bool, bool, bool) {
        let ctrl = self.ctrl || (self.primary && !mac);
        let cmd = self.cmd || (self.primary && mac);
        (ctrl, self.alt, self.shift, cmd)
    }

    /// GPUI's keystroke text (`ctrl-shift-k`, `cmd-,`).
    pub fn to_gpui(&self, mac: bool) -> String {
        let (ctrl, alt, shift, cmd) = self.resolved(mac);
        let mut s = String::new();
        for (on, name) in [(ctrl, "ctrl-"), (alt, "alt-"), (shift, "shift-"), (cmd, if mac { "cmd-" } else { "win-" })] {
            if on {
                s.push_str(name);
            }
        }
        s.push_str(&self.key);
        s
    }

    /// As shown to the user: `Ctrl Shift K`, `Cmd ↓`.
    pub fn display(&self, mac: bool) -> String {
        let (ctrl, alt, shift, cmd) = self.resolved(mac);
        let mut parts: Vec<String> = vec![];
        for (on, name) in [(ctrl, "Ctrl"), (alt, if mac { "Option" } else { "Alt" }), (shift, "Shift"), (cmd, if mac { "Cmd" } else { "Win" })] {
            if on {
                parts.push(name.into());
            }
        }
        parts.push(match self.key.as_str() {
            "up" => "\u{2191}".into(),
            "down" => "\u{2193}".into(),
            "left" => "\u{2190}".into(),
            "right" => "\u{2192}".into(),
            "enter" => "Enter".into(),
            "escape" => "Esc".into(),
            "space" => "Space".into(),
            "backspace" => "Backspace".into(),
            "delete" => "Delete".into(),
            "pageup" => "PageUp".into(),
            "pagedown" => "PageDown".into(),
            "home" => "Home".into(),
            "end" => "End".into(),
            "tab" => "Tab".into(),
            k if k.starts_with('f') && k.len() > 1 => k.to_uppercase(),
            k => k.to_uppercase(),
        });
        parts.join(" ")
    }

    /// The file form, spelling (`Mod+Shift+K`).
    pub fn to_file(&self) -> String {
        let mut parts: Vec<String> = vec![];
        for (on, name) in [(self.primary, "Mod"), (self.ctrl, "Ctrl"), (self.alt, "Alt"), (self.shift, "Shift"), (self.cmd, "Cmd")] {
            if on {
                parts.push(name.into());
            }
        }
        let key = NAMED.iter().find(|(n, k)| *k == self.key && n.len() > 1 && !["up", "down", "left", "right", "esc", "del", "return", "dot", "equals", "backquote", "grave"].contains(n)).map(|(n, _)| {
            let mut c = n.chars();
            c.next().map(|f| f.to_ascii_uppercase().to_string() + c.as_str()).unwrap_or_default()
        });
        parts.push(key.unwrap_or_else(|| self.key.to_uppercase()));
        parts.join("+")
    }

    /// The chord a key press gives (GPUI's modifiers and key), with the
    /// platform's main modifier written as `Mod`, so the file works on
    /// every system.
    pub fn from_press(ctrl: bool, alt: bool, shift: bool, platform: bool, key: &str, mac: bool) -> Option<Chord> {
        let key = key_name(key)?;
        let mut c = Chord { alt, shift, key, ..Chord::default() };
        if mac {
            c.primary = platform;
            c.ctrl = ctrl;
        } else {
            c.primary = ctrl;
            c.cmd = platform;
        }
        if !(c.primary || c.ctrl || c.alt || c.cmd) && c.key.chars().count() == 1 {
            return None;
        }
        Some(c)
    }
}

/// How serious a problem in the file is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Warning,
    Error,
}

/// A problem found in `keybindings.json` (shown in Settings › Shortcuts).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Diagnostic {
    pub severity: Severity,
    pub message: String,
}

/// Custom command keybinding.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CustomCommand {
    pub chord: Chord,
    pub command: String,
    pub description: String,
    /// `pane`: a new terminal runs it; `shell`: run detached.
    pub in_terminal: bool,
    /// `type = "plugin_action"`: `command` is a plugin action's
    /// qualified id.
    pub plugin_action: bool,
}

/// The prefix of a plugin action's name in `keybindings`.
pub const PLUGIN_ACTION_PREFIX: &str = "plugin:";

/// What the file says: per action the chords (an empty list: unbound).
#[derive(Clone, Debug, Default)]
pub struct Overrides {
    pub map: BTreeMap<String, Vec<Chord>>,
    pub commands: Vec<CustomCommand>,
    pub diagnostics: Vec<Diagnostic>,
}

impl Overrides {
    /// The chords for `action`: the override if there is one, else `None`
    /// (the default applies).
    pub fn get(&self, action: &str) -> Option<&[Chord]> {
        self.map.get(action).map(Vec::as_slice)
    }
}

/// Read `keybindings.json`. `known` says whether an action id exists.
pub fn load(known: &dyn Fn(&str) -> bool) -> Overrides {
    let path = path();
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Overrides::default(),
        Err(e) => return error_only(format!("{}: {e}", path.display())),
    };
    parse_document(text.strip_prefix('\u{feff}').unwrap_or(&text), known)
}

fn error_only(message: String) -> Overrides {
    Overrides { diagnostics: vec![Diagnostic { severity: Severity::Error, message }], ..Overrides::default() }
}

/// Parse the file's text (see the module docs).
pub fn parse_document(text: &str, known: &dyn Fn(&str) -> bool) -> Overrides {
    if text.trim().is_empty() {
        return Overrides::default();
    }
    let doc: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => return error_only(format!("{FILE} is not valid JSON ({e}); the default shortcuts are used")),
    };
    let Some(doc) = doc.as_object() else { return error_only(format!("{FILE} must hold a JSON object")) };
    let mut out = Overrides::default();
    let section = |value: Option<&Value>, name: &str, out: &mut Overrides| {
        let Some(value) = value else { return };
        let Some(obj) = value.as_object() else {
            out.diagnostics.push(Diagnostic { severity: Severity::Error, message: format!("`{name}` must be an object") });
            return;
        };
        for (action, raw) in obj {
            let plugin = action.strip_prefix(PLUGIN_ACTION_PREFIX).map(str::trim).filter(|a| !a.is_empty());
            if plugin.is_none() && !known(action) {
                out.diagnostics.push(Diagnostic { severity: Severity::Warning, message: format!("unknown action `{action}` in `{name}`") });
                continue;
            }
            let list: Vec<&str> = match raw {
                Value::Null | Value::Bool(false) => vec![],
                Value::String(s) => vec![s.as_str()],
                Value::Array(a) if a.iter().all(Value::is_string) => a.iter().filter_map(Value::as_str).collect(),
                _ => {
                    out.diagnostics.push(Diagnostic { severity: Severity::Error, message: format!("`{action}`: use a shortcut, a list of shortcuts or null") });
                    continue;
                }
            };
            let mut chords = vec![];
            let mut bad = false;
            for s in list {
                match Chord::parse(s) {
                    Ok(c) if !chords.contains(&c) => chords.push(c),
                    Ok(_) => {}
                    Err(e) => {
                        out.diagnostics.push(Diagnostic { severity: Severity::Error, message: format!("`{action}`: {e}; shortcut ignored") });
                        bad = true;
                    }
                }
            }
            if bad && chords.is_empty() {
                continue;
            }
            if let Some(id) = plugin {
                // A plugin action: a custom command per chord (the last
                // section's binding wins, as for app actions).
                out.commands.retain(|c| !(c.plugin_action && c.command == id));
                for chord in chords {
                    out.commands.push(CustomCommand { chord, command: id.to_string(), description: id.to_string(), in_terminal: false, plugin_action: true });
                }
                continue;
            }
            out.map.insert(action.clone(), chords);
        }
    };
    section(doc.get("keybindings"), "keybindings", &mut out);
    if let Some(p) = doc.get("platforms") {
        match p.as_object() {
            Some(p) => section(p.get(platform()), &format!("platforms.{}", platform()), &mut out),
            None => out.diagnostics.push(Diagnostic { severity: Severity::Error, message: "`platforms` must be an object".into() }),
        }
    }
    if let Some(cmds) = doc.get("commands") {
        for (i, c) in cmds.as_array().into_iter().flatten().enumerate() {
            let key = c.get("key").and_then(Value::as_str).unwrap_or_default();
            let command = c.get("command").and_then(Value::as_str).unwrap_or_default().trim().to_string();
            if command.is_empty() {
                out.diagnostics.push(Diagnostic { severity: Severity::Error, message: format!("commands[{i}] has no command") });
                continue;
            }
            match Chord::parse(key) {
                Ok(chord) => {
                    let kind = c.get("type").and_then(Value::as_str);
                    let plugin_action = kind == Some("plugin_action") || command.starts_with(PLUGIN_ACTION_PREFIX);
                    let command = if plugin_action { command.trim_start_matches(PLUGIN_ACTION_PREFIX).trim().to_string() } else { command };
                    out.commands.push(CustomCommand {
                        chord,
                        description: c.get("description").and_then(Value::as_str).unwrap_or(&command).to_string(),
                        in_terminal: !plugin_action && kind.is_none_or(|t| t != "shell"),
                        plugin_action,
                        command,
                    })
                }
                Err(e) => out.diagnostics.push(Diagnostic { severity: Severity::Error, message: format!("commands[{i}]: {e}") }),
            }
        }
    }
    out
}

/// Read the document for an edit: an object, or an empty one when the file
/// is missing. A file that does not parse is never written over.
fn read_for_edit() -> Result<Map<String, Value>> {
    let path = path();
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => bail!("could not read {}: {e}", path.display()),
    };
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => bail!("{FILE} must hold a JSON object; fix it first"),
        Err(e) => bail!("{FILE} is not valid JSON ({e}); fix it first"),
    }
}

fn write_doc(mut doc: Map<String, Value>) -> Result<()> {
    doc.entry("version").or_insert(json!(VERSION));
    let text = serde_json::to_string_pretty(&Value::Object(doc))? + "\n";
    crate::store::write_atomic(&path(), text.as_bytes())
}

/// Change one action: `Some(chords)` binds exactly those (none: unbound),
/// `None` takes the override away (back to the default). Writes to the
/// all-platform `keybindings` section and drops a platform override of
/// the same action, so what Settings shows is what applies.
pub fn set(action: &str, chords: Option<&[Chord]>) -> Result<()> {
    let path = path();
    let _lock = crate::store::FileLock::acquire(&path);
    let mut doc = read_for_edit()?;
    let section = doc.entry("keybindings").or_insert_with(|| json!({}));
    let Some(map) = section.as_object_mut() else { bail!("`keybindings` must be an object; fix it first") };
    match chords {
        Some(list) => {
            let value = match list {
                [] => Value::Null,
                list => Value::Array(list.iter().map(|c| Value::String(c.to_file())).collect()),
            };
            map.insert(action.to_string(), value);
        }
        None => {
            map.remove(action);
        }
    }
    if let Some(p) = doc.get_mut("platforms").and_then(|p| p.get_mut(platform())).and_then(Value::as_object_mut) {
        p.remove(action);
    }
    write_doc(doc)
}

/// `config reset-keys`: the file is kept as `keybindings.json.bak`
/// and every shortcut goes back to its default (custom commands stay).
/// Returns the backup's path, if there was a file.
pub fn reset_all() -> Result<Option<PathBuf>> {
    let path = path();
    let _lock = crate::store::FileLock::acquire(&path);
    if !path.exists() {
        return Ok(None);
    }
    let backup = path.with_file_name(format!("{FILE}.bak"));
    std::fs::copy(&path, &backup)?;
    let mut doc = read_for_edit().unwrap_or_default();
    doc.remove("keybindings");
    doc.remove("platforms");
    write_doc(doc)?;
    Ok(Some(backup))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chords_read_in_every_spelling() {
        let k = Chord::parse("Mod+Shift+K").unwrap();
        assert_eq!(k.to_gpui(false), "ctrl-shift-k");
        assert_eq!(k.to_gpui(true), "shift-cmd-k");
        assert_eq!(k.display(false), "Ctrl Shift K");
        assert_eq!(k.to_file(), "Mod+Shift+K");
        assert_eq!(Chord::parse("ctrl+alt+]").unwrap().to_gpui(false), "ctrl-alt-]");
        assert_eq!(Chord::parse("ctrl-shift-`").unwrap().key, "`");
        assert_eq!(Chord::parse("Ctrl++").unwrap().key, "+");
        assert_eq!(Chord::parse("ctrl--").unwrap().key, "-");
        assert_eq!(Chord::parse("Mod+Comma").unwrap().to_gpui(true), "cmd-,");
        assert_eq!(Chord::parse("Mod+Shift+ArrowDown").unwrap().display(true), "Shift Cmd \u{2193}");
        assert_eq!(Chord::parse("F5").unwrap().to_gpui(false), "f5");
        assert!(Chord::parse("k").is_err(), "a bare letter would eat typing");
        assert!(Chord::parse("Hyper+K").is_err());
        assert!(Chord::parse("Ctrl+Nope").is_err());
        assert_eq!(Chord::parse("Mod+Backslash").unwrap().to_file(), "Mod+Backslash");
    }

    #[test]
    fn a_key_press_becomes_a_portable_chord() {
        let c = Chord::from_press(true, false, true, false, "p", false).unwrap();
        assert_eq!(c.to_file(), "Mod+Shift+P");
        let c = Chord::from_press(false, false, false, true, ",", true).unwrap();
        assert_eq!(c.to_file(), "Mod+Comma");
        assert!(Chord::from_press(false, false, true, false, "a", false).is_none());
    }

    #[test]
    fn document_overrides_platforms_and_reports_problems() {
        let known = |a: &str| a.starts_with("app.");
        let text = format!(
            r#"{{"version":1,"keybindings":{{"app.palette":["Mod+P","Mod+P"],"app.theme":null,"app.bogus":"Ctrl+Nope","nope.x":"Mod+X"}},
            "platforms":{{"{}":{{"app.palette":"Ctrl+Alt+P"}}}},
            "commands":[{{"key":"Ctrl+Alt+T","command":"npm test","type":"shell"}},{{"key":"Ctrl+Alt+Y","command":""}}]}}"#,
            platform()
        );
        let o = parse_document(&text, &known);
        assert_eq!(o.get("app.palette").unwrap(), &[Chord::parse("Ctrl+Alt+P").unwrap()]);
        assert_eq!(o.get("app.theme"), Some(&[][..]));
        assert!(o.get("app.bogus").is_none(), "a bad chord keeps the default");
        assert!(o.get("app.other").is_none());
        assert_eq!(o.commands.len(), 1);
        assert!(!o.commands[0].in_terminal);
        assert_eq!(o.commands[0].description, "npm test");
        let warnings = o.diagnostics.iter().filter(|d| d.severity == Severity::Warning).count();
        let errors = o.diagnostics.iter().filter(|d| d.severity == Severity::Error).count();
        assert_eq!((warnings, errors), (1, 2), "{:?}", o.diagnostics);
        let bad = parse_document("{ nope", &known);
        assert!(bad.map.is_empty() && bad.diagnostics[0].severity == Severity::Error);
    }

    /// `type = "plugin_action"` commands and Cosmo's
    /// `plugin:<id>.<action>` names bind plugin actions.
    #[test]
    fn plugin_actions_are_bindable() {
        let known = |a: &str| a.starts_with("app.");
        let text = r#"{"keybindings":{"plugin:example.layout.apply":"Ctrl+Alt+L","plugin:":"Ctrl+Alt+Q"},
            "commands":[{"key":"Ctrl+Alt+K","command":"example.layout.board","type":"plugin_action","description":"Board"},
                        {"key":"Ctrl+Alt+J","command":"plugin:example.layout.apply"}]}"#;
        let o = parse_document(text, &known);
        let plugin: Vec<(&str, String, bool)> = o.commands.iter().map(|c| (c.command.as_str(), c.chord.to_file(), c.plugin_action)).collect();
        assert_eq!(
            plugin,
            [("example.layout.apply", "Ctrl+Alt+L".to_string(), true), ("example.layout.board", "Ctrl+Alt+K".to_string(), true), ("example.layout.apply", "Ctrl+Alt+J".to_string(), true)]
        );
        assert!(o.commands.iter().all(|c| !c.in_terminal));
        assert_eq!(o.commands[1].description, "Board");
        assert!(o.map.is_empty());
        // `plugin:` alone names no action: a warning, like any unknown name.
        assert_eq!(o.diagnostics.len(), 1, "{:?}", o.diagnostics);
    }

    #[test]
    fn set_reset_and_reset_all_round_trip() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _ = std::fs::remove_file(path());
        let known = |_: &str| true;
        set("app.palette", Some(&[Chord::parse("Mod+P").unwrap()])).unwrap();
        set("app.theme", Some(&[])).unwrap();
        let o = load(&known);
        assert_eq!(o.get("app.palette").unwrap()[0].to_file(), "Mod+P");
        assert_eq!(o.get("app.theme"), Some(&[][..]));
        set("app.palette", None).unwrap();
        assert!(load(&known).get("app.palette").is_none());
        let backup = reset_all().unwrap().unwrap();
        assert!(backup.exists());
        assert!(load(&known).map.is_empty());
        // A broken file is never written over.
        std::fs::write(path(), "{ broken").unwrap();
        assert!(set("app.palette", None).is_err());
        assert_eq!(std::fs::read_to_string(path()).unwrap(), "{ broken");
        let _ = std::fs::remove_file(path());
        let _ = std::fs::remove_file(backup);
    }
}
