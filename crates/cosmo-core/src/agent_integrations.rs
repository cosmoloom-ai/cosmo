//! Opt-in integrations: a small hook script or plugin placed in an agent's
//! own configuration so the agent tells the Cosmo terminal it runs in what
//! it is doing (and which of its sessions it is in), through the reports of
//! [`crate::agent_report`].
//!
//! Cosmo never edits an agent's configuration by itself. An integration is
//! written when the user asks (Settings › Agents, or `cosmo integration
//! install <agent>`), and uninstalling removes exactly what was written.
//! Every file Cosmo writes names itself on one of its first lines
//! (`@cosmo-integration <agent> <version>`), which is how installed,
//! outdated and foreign files are told apart.
//!
//! | agent    | what goes where                                                   | reports        |
//! |----------|-------------------------------------------------------------------|----------------|
//! | Pi       | `extensions/cosmo-agent-state.ts` in Pi's agent folder            | state, session |
//! | OpenCode | `plugins/cosmo-agent-state.js` in OpenCode's config folder        | state, session |
//! | Kilo     | `plugin/cosmo-agent-state.js` in Kilo's config folder             | state, session |
//! | Kimi     | `hooks/cosmo-agent-state.{sh,ps1}` and a marked `[[hooks]]` block in `config.toml` | state, session |
//! | Grok     | `hooks/cosmo-agent-state.{sh,ps1}` and its own `hooks/cosmo.json` | session        |
//!
//! Every script does nothing outside a Cosmo terminal (`COSMO_ENV=1` with a
//! `COSMO_PANE_ID`). Tests use a temporary home ([`Home::at`]).

use anyhow::{Context, Result, bail};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// An agent Cosmo can integrate with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Target {
    Pi,
    OpenCode,
    Kilo,
    Kimi,
    Grok,
}

/// Where an integration stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Status {
    /// The agent's configuration folder does not exist (the agent is not installed).
    NoAgent,
    /// The agent is there, the integration is not.
    Missing,
    Installed,
    /// An older version is installed (installing again updates it).
    Outdated { installed: u32 },
}

/// The home folder and the environment the agents' folders are found from.
#[derive(Clone, Debug)]
pub struct Home {
    root: PathBuf,
    env: HashMap<String, String>,
}

/// The variables that move an agent's configuration folder.
const FOLDER_VARS: [&str; 6] = ["PI_CODING_AGENT_DIR", "OPENCODE_CONFIG_DIR", "XDG_CONFIG_HOME", "KIMI_CODE_HOME", "GROK_CONFIG_DIR", "GROK_HOME"];

impl Home {
    /// This user's home folder and environment.
    pub fn current() -> Home {
        let env = FOLDER_VARS.iter().filter_map(|k| Some((k.to_string(), std::env::var(k).ok().filter(|v| !v.is_empty())?))).collect();
        Home { root: crate::home::dir_or_default(), env }
    }

    /// A home folder with an empty environment (tests).
    pub fn at(root: &Path) -> Home {
        Home { root: root.to_path_buf(), env: HashMap::new() }
    }

    pub fn with_var(mut self, key: &str, value: &str) -> Home {
        self.env.insert(key.to_string(), value.to_string());
        self
    }

    /// A folder variable, `~` expanded against this home.
    fn folder(&self, key: &str) -> Option<PathBuf> {
        let raw = self.env.get(key)?;
        if raw == "~" {
            return Some(self.root.clone());
        }
        Some(match raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
            Some(rest) => self.root.join(rest),
            None => PathBuf::from(raw),
        })
    }

    fn config_home(&self) -> PathBuf {
        self.folder("XDG_CONFIG_HOME").unwrap_or_else(|| self.root.join(".config"))
    }
}

/// The version of the files this Cosmo writes; older ones read as outdated.
const VERSION: u32 = 2;

/// The tag on a file Cosmo wrote.
const TAG: &str = "@cosmo-integration";

/// The script hooks run, per system.
const SCRIPT_NAME: &str = if cfg!(windows) { "cosmo-agent-state.ps1" } else { "cosmo-agent-state.sh" };

/// Kimi's `config.toml` block.
const BLOCK_START: &str = "# --- cosmo: kimi hooks (begin; managed by cosmo integration) ---";
const BLOCK_END: &str = "# --- cosmo: kimi hooks (end) ---";
/// The block markers Cosmo's first Kimi integration wrote (still removed).
const OLD_BLOCK: (&str, &str) = ("# >>> cosmo kimi integration", "# <<< cosmo kimi integration");

/// Kimi hooks: event, tool-name pattern, what the script reports.
const KIMI_HOOKS: &[(&str, Option<&str>, &str)] = &[
    ("SessionStart", None, "session"),
    ("UserPromptSubmit", None, "working"),
    // AskUserQuestion puts a question to the user.
    ("PreToolUse", Some("^AskUserQuestion$"), "blocked"),
    ("PostToolUse", Some("^AskUserQuestion$"), "working"),
    ("PostToolUseFailure", Some("^AskUserQuestion$"), "working"),
    ("PermissionRequest", None, "blocked"),
    ("PermissionResult", None, "working"),
    ("SubagentStart", None, "working"),
    ("PreCompact", None, "working"),
    ("Stop", None, "idle"),
    ("Interrupt", None, "idle"),
];

impl Target {
    pub fn all() -> [Target; 5] {
        [Target::Pi, Target::OpenCode, Target::Kilo, Target::Kimi, Target::Grok]
    }

    /// The agent's label (`cosmo integration install <label>`).
    pub fn label(self) -> &'static str {
        match self {
            Target::Pi => "pi",
            Target::OpenCode => "opencode",
            Target::Kilo => "kilo",
            Target::Kimi => "kimi",
            Target::Grok => "grok",
        }
    }

    /// Other words for the same agent.
    fn other_names(self) -> &'static [&'static str] {
        match self {
            Target::Kilo => &["kilocode", "kilo-code"],
            Target::Kimi => &["kimi-code"],
            Target::OpenCode => &["open-code"],
            Target::Pi | Target::Grok => &[],
        }
    }

    pub fn parse(s: &str) -> Option<Target> {
        let word = s.trim().to_ascii_lowercase();
        Target::all().into_iter().find(|t| t.label() == word || t.other_names().contains(&word.as_str()))
    }

    /// The integration for a Cosmo catalogue id (`AgentSpec::id`).
    pub fn for_agent(agent_id: &str) -> Option<Target> {
        Target::parse(crate::detect::catalogue_label(agent_id).unwrap_or(agent_id))
    }

    /// Whether it reports the agent's state (or only its session).
    pub fn reports_state(self) -> bool {
        !matches!(self, Target::Grok)
    }

    /// The version this Cosmo installs.
    pub fn version(self) -> u32 {
        VERSION
    }

    fn file_text(self) -> &'static str {
        match self {
            Target::Pi => include_str!("agent_integrations/pi.ts"),
            Target::OpenCode => include_str!("agent_integrations/opencode.js"),
            Target::Kilo => include_str!("agent_integrations/kilo.js"),
            Target::Kimi if cfg!(windows) => include_str!("agent_integrations/kimi.ps1"),
            Target::Kimi => include_str!("agent_integrations/kimi.sh"),
            Target::Grok if cfg!(windows) => include_str!("agent_integrations/grok.ps1"),
            Target::Grok => include_str!("agent_integrations/grok.sh"),
        }
    }

    /// The agent's configuration folder. It must exist before Cosmo writes
    /// anything (the agent is installed).
    pub fn agent_dir(self, h: &Home) -> PathBuf {
        match self {
            Target::Pi => h.folder("PI_CODING_AGENT_DIR").unwrap_or_else(|| h.root.join(".pi").join("agent")),
            Target::OpenCode => h.folder("OPENCODE_CONFIG_DIR").unwrap_or_else(|| h.config_home().join("opencode")),
            Target::Kilo => h.config_home().join("kilo"),
            Target::Kimi => h.folder("KIMI_CODE_HOME").unwrap_or_else(|| h.root.join(".kimi-code")),
            Target::Grok => h.folder("GROK_CONFIG_DIR").or_else(|| h.folder("GROK_HOME")).unwrap_or_else(|| h.root.join(".grok")),
        }
    }

    /// The file that carries the integration's tag.
    pub fn main_file(self, h: &Home) -> PathBuf {
        let (sub, name) = match self {
            Target::Pi => ("extensions", "cosmo-agent-state.ts"),
            Target::OpenCode => ("plugins", "cosmo-agent-state.js"),
            Target::Kilo => ("plugin", "cosmo-agent-state.js"),
            Target::Kimi | Target::Grok => ("hooks", SCRIPT_NAME),
        };
        self.agent_dir(h).join(sub).join(name)
    }

    fn kimi_config(self, h: &Home) -> PathBuf {
        self.agent_dir(h).join("config.toml")
    }

    fn grok_hooks(self, h: &Home) -> PathBuf {
        self.agent_dir(h).join("hooks").join("cosmo.json")
    }
}

/// The agent label and version a file names itself with, if Cosmo wrote it.
/// Files of the first integration version carried `COSMO_INTEGRATION_ID=` and
/// `COSMO_INTEGRATION_VERSION=` lines instead.
fn tag_of(text: &str) -> Option<(String, u32)> {
    let head: Vec<&str> = text.lines().take(12).collect();
    if let Some(line) = head.iter().find(|l| l.contains(TAG)) {
        let mut words = line.split(TAG).nth(1)?.split_whitespace();
        return Some((words.next()?.to_string(), words.next()?.parse().ok()?));
    }
    let value = |key: &str| head.iter().find_map(|l| Some(l.split_once(key)?.1.trim().to_string()));
    Some((value("COSMO_INTEGRATION_ID=")?, value("COSMO_INTEGRATION_VERSION=")?.parse().ok()?))
}

fn written_by_cosmo(path: &Path, t: Target) -> Option<u32> {
    let text = std::fs::read_to_string(path).ok()?;
    tag_of(&text).filter(|(label, _)| label == t.label()).map(|(_, v)| v)
}

/// Where `t` stands in `h`.
pub fn status(t: Target, h: &Home) -> Status {
    if !t.agent_dir(h).is_dir() {
        return Status::NoAgent;
    }
    match written_by_cosmo(&t.main_file(h), t) {
        None => Status::Missing,
        Some(v) if v >= t.version() => Status::Installed,
        Some(v) => Status::Outdated { installed: v },
    }
}

/// How an agent runs the hook script with one argument.
fn hook_command(script: &Path, what: &str) -> String {
    let path = script.display().to_string();
    if cfg!(windows) {
        format!("powershell -NoProfile -ExecutionPolicy Bypass -File \"{path}\" {what}")
    } else {
        format!("sh '{}' {what}", path.replace('\'', r"'\''"))
    }
}

/// A TOML basic string.
fn toml_quote(v: &str) -> String {
    let mut out = String::with_capacity(v.len() + 2);
    out.push('"');
    for c in v.chars() {
        match c {
            '\\' => out.push_str(r"\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str(r"\n"),
            '\r' => out.push_str(r"\r"),
            '\t' => out.push_str(r"\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Kimi's `config.toml` with Cosmo's block (current or old) taken out. A
/// block whose end marker is gone (edited by hand) is an error: everything
/// after its start would go with it.
pub fn kimi_without_block(content: &str) -> Result<String> {
    let is_start = |l: &str| l.trim() == BLOCK_START || l.trim() == OLD_BLOCK.0;
    let is_end = |l: &str| l.trim() == BLOCK_END || l.trim() == OLD_BLOCK.1;
    if !content.lines().any(is_start) {
        return Ok(content.to_string());
    }
    let mut kept: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in content.lines() {
        match (skipping, is_start(line), is_end(line)) {
            (false, true, _) => skipping = true,
            (true, _, true) => skipping = false,
            (true, _, _) => {}
            (false, false, _) => kept.push(line),
        }
    }
    if skipping {
        bail!("Cosmo's block in Kimi's config.toml has no end line (`{BLOCK_END}`); take the block out by hand");
    }
    while kept.last().is_some_and(|l| l.trim().is_empty()) {
        kept.pop();
    }
    let mut out = kept.join("\n");
    if !out.is_empty() && content.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

/// Kimi's `config.toml` with Cosmo's hooks for `script` appended.
pub fn kimi_with_block(content: &str, script: &Path) -> Result<String> {
    let mut out = kimi_without_block(content)?.trim_end().to_string();
    if !out.is_empty() {
        out.push_str("\n\n");
    }
    out.push_str(BLOCK_START);
    out.push('\n');
    for (event, matcher, what) in KIMI_HOOKS {
        out.push_str("[[hooks]]\n");
        out.push_str(&format!("event = {}\n", toml_quote(event)));
        if let Some(m) = matcher {
            out.push_str(&format!("matcher = {}\n", toml_quote(m)));
        }
        out.push_str(&format!("command = {}\ntimeout = 10\n\n", toml_quote(&hook_command(script, what))));
    }
    out.push_str(BLOCK_END);
    out.push('\n');
    Ok(out)
}

/// Grok's hook file: run the script with `session` when a session starts.
fn grok_hooks_json(script: &Path) -> Result<String> {
    let hook = serde_json::json!({ "type": "command", "command": hook_command(script, "session"), "timeout": 10 });
    Ok(serde_json::to_string_pretty(&serde_json::json!({ "hooks": { "SessionStart": [{ "hooks": [hook] }] } }))?)
}

fn put(path: &Path, text: &str) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    std::fs::write(path, text).with_context(|| format!("writing {}", path.display()))?;
    #[cfg(unix)]
    if path.extension().is_some_and(|e| e == "sh") {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755));
    }
    Ok(())
}

/// Change Kimi's `config.toml` with `edit` (its text, empty when there is
/// none, to the new text). A file that can't be read is an error, never
/// taken as empty; the result must be valid TOML; a linked file is changed
/// where it really is. The new text replaces the file atomically with its
/// permissions, only if nobody changed it meanwhile (else it is read
/// again), and the first change keeps the original beside it
/// (`config.toml.cosmo-backup`). Returns whether the file changed.
fn edit_kimi_config(config: &Path, edit: impl Fn(&str) -> Result<String>) -> Result<bool> {
    use crate::trust::Located;
    let target = match crate::trust::locate(config) {
        Located::At(target) => target,
        Located::Absent => config.to_path_buf(),
        Located::Broken => bail!("cannot read {}", config.display()),
    };
    for _ in 0..3 {
        let before = match std::fs::read(&target) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e).with_context(|| format!("reading {}", config.display())),
        };
        let text = match &before {
            Some(bytes) => std::str::from_utf8(bytes).with_context(|| format!("{} is not UTF-8", config.display()))?,
            None => "",
        };
        let after = edit(text)?;
        if after == text {
            return Ok(false);
        }
        after.parse::<toml_edit::DocumentMut>().with_context(|| format!("{} would not be valid TOML; it was left as it is", config.display()))?;
        match crate::trust::swap_in(&target, after.as_bytes(), before.as_deref(), 0o600) {
            Ok(true) => return Ok(true),
            // Changed under us: read it again.
            Ok(false) => continue,
            Err(e) => return Err(e).with_context(|| format!("writing {}", config.display())),
        }
    }
    bail!("{} keeps changing; try again", config.display())
}

/// Write (or update) the integration. Returns the files written.
pub fn install(t: Target, h: &Home) -> Result<Vec<PathBuf>> {
    let dir = t.agent_dir(h);
    if !dir.is_dir() {
        bail!("no {} configuration folder at {}: install {} first", t.label(), dir.display(), t.label());
    }
    let main = t.main_file(h);
    put(&main, t.file_text())?;
    let mut written = vec![main.clone()];
    match t {
        Target::Kimi => {
            let config = t.kimi_config(h);
            edit_kimi_config(&config, |text| kimi_with_block(text, &main))?;
            written.push(config);
        }
        Target::Grok => {
            // Grok reads every hooks/*.json: Cosmo's hooks live in a file of their own.
            let file = t.grok_hooks(h);
            put(&file, &grok_hooks_json(&main)?)?;
            written.push(file);
        }
        Target::Pi | Target::OpenCode | Target::Kilo => {}
    }
    Ok(written)
}

/// Take out exactly what [`install`] wrote. Returns the files removed or changed.
pub fn uninstall(t: Target, h: &Home) -> Result<Vec<PathBuf>> {
    let mut touched = vec![];
    // Kimi's hooks come out of its config first: if that fails, the script
    // they run is still there.
    if t == Target::Kimi {
        let config = t.kimi_config(h);
        if edit_kimi_config(&config, kimi_without_block)? {
            touched.push(config);
        }
    }
    let main = t.main_file(h);
    // A file of the same name that Cosmo did not write stays.
    if written_by_cosmo(&main, t).is_some() {
        std::fs::remove_file(&main).with_context(|| format!("removing {}", main.display()))?;
        touched.insert(0, main);
    }
    match t {
        Target::Kimi => {}
        Target::Grok => {
            let file = t.grok_hooks(h);
            if file.is_file() {
                std::fs::remove_file(&file).with_context(|| format!("removing {}", file.display()))?;
                touched.push(file);
            }
        }
        Target::Pi | Target::OpenCode | Target::Kilo => {}
    }
    Ok(touched)
}

#[cfg(test)]
mod tests;
