//! Signing in to agents from inside Cosmo.
//!
//! Per agent ([`spec`]): how it signs in (a sign-in command that Cosmo
//! runs in its sign-in panel, or the agent itself when its sign-in lives
//! behind a slash command such as `/login`), how its sign-in status is read
//! without starting a session (a status command, the files its sign-in
//! writes, the variables that carry a token), how it signs out, and the
//! variables an API key or token can come from. Only what the agents'
//! own documentation names; an agent with nothing documented shows
//! "Unknown" and signs in by starting it.
//!
//! Cosmo never reads a credential: files count by their presence, except
//! two records with no secret in them (Claude's `oauthAccount.emailAddress`,
//! Copilot's `last_logged_in_user`). Status probes run off the UI thread
//! ([`refresh`]); their answers are kept per agent and account
//! ([`cached`]).

use crate::config::ProviderSettings;
use crate::providers::{AgentKind, AuthMode};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::Duration;

// ---- what each agent documents ----------------------------------------------

/// How a status command answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StatusFormat {
    /// `claude auth status`: JSON (`loggedIn`, `email`, `authMethod`,
    /// `subscriptionType`), exit 0 signed in, 1 not.
    ClaudeJson,
    /// Exit 0 signed in, anything else not; the text names the account.
    ExitCode,
    /// The saved credentials, listed (`opencode auth list`): signed in
    /// when there is one.
    CredentialList,
}

/// One agent's sign-in, as its documentation describes it.
#[derive(Clone, Copy, Debug, Default)]
pub struct AuthSpec {
    /// Arguments of the sign-in command (after the agent's executable).
    pub login: Option<&'static [&'static str]>,
    /// The same with a device code, for when the browser's answer cannot
    /// reach this computer.
    pub device_login: Option<&'static [&'static str]>,
    /// The slash command that signs in inside the agent's own UI, used
    /// when there is no sign-in command.
    pub in_agent_login: Option<&'static str>,
    /// Arguments of the sign-out command.
    pub logout: Option<&'static [&'static str]>,
    /// The slash command that signs out inside the agent.
    pub in_agent_logout: Option<&'static str>,
    /// A command that reports the sign-in without starting a session.
    pub status: Option<(&'static [&'static str], StatusFormat)>,
    /// Files the sign-in writes (`~/` = the home folder); present = signed in.
    pub files: &'static [&'static str],
    /// The files above are the only place the sign-in can be: none of
    /// them = signed out.
    pub files_only: bool,
    /// Variables that sign the CLI in by themselves (a key or token).
    pub env: &'static [&'static str],
}

const NONE: AuthSpec = AuthSpec {
    login: None,
    device_login: None,
    in_agent_login: None,
    logout: None,
    in_agent_logout: None,
    status: None,
    files: &[],
    files_only: false,
    env: &[],
};

/// What `kind`'s documentation says about signing in.
pub fn spec(kind: AgentKind) -> AuthSpec {
    match kind.id() {
        "claude_code" | "claude_agent_teams" => AuthSpec {
            login: Some(&["auth", "login"]),
            logout: Some(&["auth", "logout"]),
            status: Some((&["auth", "status"], StatusFormat::ClaudeJson)),
            env: &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
            ..NONE
        },
        "ollama" => NONE, // Local inference needs no login.
        "codex" => AuthSpec {
            login: Some(&["login"]),
            device_login: Some(&["login", "--device-auth"]),
            logout: Some(&["logout"]),
            status: Some((&["login", "status"], StatusFormat::ExitCode)),
            env: &["CODEX_API_KEY"],
            ..NONE
        },
        "antigravity" => AuthSpec {
            login: Some(&["login"]),
            device_login: Some(&["login", "--no-browser"]),
            logout: Some(&["logout"]),
            status: Some((&["login", "--status"], StatusFormat::ExitCode)),
            ..NONE
        },
        "copilot" => AuthSpec {
            login: Some(&["login"]),
            device_login: Some(&["login", "--device-code"]),
            in_agent_logout: Some("/logout"),
            env: &["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"],
            ..NONE
        },
        "cursor" => AuthSpec {
            login: Some(&["login"]),
            logout: Some(&["logout"]),
            status: Some((&["status"], StatusFormat::ExitCode)),
            env: &["CURSOR_API_KEY"],
            ..NONE
        },
        "opencode" | "opencode2" | "kilocode" => AuthSpec {
            login: Some(&["auth", "login"]),
            logout: Some(&["auth", "logout"]),
            status: Some((&["auth", "list"], StatusFormat::CredentialList)),
            ..NONE
        },
        "grok" => AuthSpec {
            login: Some(&["login"]),
            device_login: Some(&["login", "--device-auth"]),
            logout: Some(&["logout"]),
            files: &["~/.grok/auth.json"],
            files_only: true,
            env: &["XAI_API_KEY"],
            ..NONE
        },
        "kimi" => AuthSpec { login: Some(&["login"]), in_agent_logout: Some("/logout"), ..NONE },
        "qwen_code" => AuthSpec { in_agent_login: Some("/auth"), in_agent_logout: Some("/logout"), ..NONE },
        "kiro" => AuthSpec {
            login: Some(&["login"]),
            device_login: Some(&["login", "--use-device-flow"]),
            logout: Some(&["logout"]),
            status: Some((&["whoami"], StatusFormat::ExitCode)),
            env: &["KIRO_API_KEY"],
            ..NONE
        },
        "goose" => AuthSpec { login: Some(&["configure"]), ..NONE },
        "amp" => AuthSpec { login: Some(&["login"]), logout: Some(&["logout"]), env: &["AMP_API_KEY"], ..NONE },
        "cline" => AuthSpec { login: Some(&["auth"]), ..NONE },
        "continue" => AuthSpec { login: Some(&["login"]), env: &["CONTINUE_API_KEY"], ..NONE },
        "droid" => AuthSpec { in_agent_login: Some("/login"), in_agent_logout: Some("/logout"), env: &["FACTORY_API_KEY"], ..NONE },
        "crush" => AuthSpec { login: Some(&["login"]), env: &["HYPER_API_KEY"], ..NONE },
        "auggie" => AuthSpec { login: Some(&["login"]), logout: Some(&["logout"]), env: &["AUGMENT_SESSION_AUTH"], ..NONE },
        "devin" => AuthSpec {
            login: Some(&["auth", "login"]),
            logout: Some(&["auth", "logout"]),
            status: Some((&["auth", "status"], StatusFormat::ExitCode)),
            ..NONE
        },
        "mistral_vibe" => AuthSpec { login: Some(&["--setup"]), env: &["MISTRAL_API_KEY"], ..NONE },
        "deepseek_harness" => AuthSpec { env: &["DEEPSEEK_API_KEY"], ..NONE },
        "qoder" | "qoder_cn" => AuthSpec {
            in_agent_login: Some("/login"),
            in_agent_logout: Some("/logout"),
            env: &["QODER_PERSONAL_ACCESS_TOKEN"],
            ..NONE
        },
        "codebuddy" => AuthSpec {
            in_agent_login: Some("/login"),
            in_agent_logout: Some("/logout"),
            env: &["CODEBUDDY_AUTH_TOKEN", "CODEBUDDY_API_KEY"],
            ..NONE
        },
        "rovo_dev" => AuthSpec {
            login: Some(&["rovodev", "auth", "login"]),
            logout: Some(&["rovodev", "auth", "logout"]),
            status: Some((&["rovodev", "auth", "status"], StatusFormat::ExitCode)),
            ..NONE
        },
        "hermes" => AuthSpec { login: Some(&["auth"]), ..NONE },
        "openclaw" => AuthSpec {
            login: Some(&["onboard"]),
            status: Some((&["models", "status", "--check"], StatusFormat::ExitCode)),
            ..NONE
        },
        "pi" => AuthSpec { in_agent_login: Some("/login"), in_agent_logout: Some("/logout"), files: &["~/.pi/agent/auth.json"], ..NONE },
        // Not documented as a command: the agent asks on its first start.
        _ => AuthSpec { in_agent_login: Some(""), ..NONE },
    }
}

// ---- status -----------------------------------------------------------------

/// Signed in, out, or not known.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AuthState {
    SignedIn,
    SignedOut,
    #[default]
    Unknown,
}

/// How an agent is signed in, as far as Cosmo can tell.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AuthStatus {
    pub state: AuthState,
    /// The account (an email, a user name) when the agent names it.
    pub who: Option<String>,
    /// How (`claude.ai`, `ChatGPT`, `API key`, a plan), when told.
    pub method: Option<String>,
    /// Signed in through this variable (a key or token), not a login.
    pub via_env: Option<String>,
    /// Cosmo's own API key (Settings → API key) is used.
    pub api_key: bool,
}

impl AuthStatus {
    fn of(state: AuthState) -> AuthStatus {
        AuthStatus { state, ..AuthStatus::default() }
    }
}

/// Everything a status check needs, gathered on the UI thread.
#[derive(Clone, Debug)]
pub struct Probe {
    pub kind: AgentKind,
    /// A saved account (Claude, Codex, Antigravity), `None` = System default.
    pub account: Option<String>,
    pub settings: ProviderSettings,
    /// Cosmo's API key mode with a key stored: no probe is needed.
    pub api_key: bool,
}

impl Probe {
    /// The check for `kind` (and a saved account) with these settings.
    /// `key_stored`: whether the keychain holds this agent's key.
    pub fn new(kind: AgentKind, settings: &ProviderSettings, account: Option<&str>, key_stored: bool) -> Probe {
        Probe {
            kind,
            account: account.map(str::to_string),
            settings: settings.clone(),
            api_key: settings.auth == AuthMode::ApiKey && kind.key_env().is_some() && key_stored,
        }
    }
}

/// The environment a sign-in, sign-out or status command runs with: the
/// user's variables for the agent (Settings → Environment) and, for a
/// saved account, its config folder. Never Cosmo's API key.
pub fn command_env(kind: AgentKind, settings: &ProviderSettings, account: Option<&str>) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = settings.env.iter().filter(|(k, _)| !k.trim().is_empty()).map(|(k, v)| (k.trim().to_string(), v.clone())).collect();
    env.extend(crate::accounts::launch_env(kind, account));
    env
}

/// How long a status command may take.
const PROBE_LIMIT: Duration = Duration::from_secs(20);

/// Check now (blocking: off the UI thread).
pub fn check(probe: &Probe) -> AuthStatus {
    let home = crate::home::dir_or_default();
    let env = command_env(probe.kind, &probe.settings, probe.account.as_deref());
    check_with(probe, &home, &env, &|k| std::env::var(k).ok())
}

/// [`check`] with the home folder, command environment and Cosmo's own
/// environment given (tests).
pub fn check_with(probe: &Probe, home: &Path, env: &[(String, String)], process_env: &dyn Fn(&str) -> Option<String>) -> AuthStatus {
    if probe.api_key {
        let var = probe.kind.key_env().map(str::to_string);
        return AuthStatus { state: AuthState::SignedIn, api_key: true, via_env: var, ..AuthStatus::default() };
    }
    let spec = spec(probe.kind);
    let var_set = |k: &str| env.iter().rev().find(|(n, _)| n == k).map(|(_, v)| !v.trim().is_empty()).unwrap_or_else(|| process_env(k).is_some_and(|v| !v.trim().is_empty()));
    let by_env = || spec.env.iter().find(|k| var_set(k)).map(|k| AuthStatus { state: AuthState::SignedIn, via_env: Some(k.to_string()), ..AuthStatus::default() });
    // The status command knows best (it also sees variables).
    if let Some((args, format)) = spec.status {
        let program = crate::providers::resolve_command(&probe.settings);
        let pairs: Vec<(&str, &str)> = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        if let Ok(out) = crate::process::run_captured(&program, args, &std::env::temp_dir(), &pairs, None, PROBE_LIMIT) {
            let status = parse_status(format, out.code, &out.stdout, &out.stderr);
            if status.state != AuthState::Unknown {
                return status;
            }
        }
    }
    // Files the sign-in writes (Claude and Codex in the account's folder).
    let files = sign_in_files(probe, home, env);
    if let Some(found) = files.iter().find(|f| f.is_file()) {
        let who = record_who(probe.kind, found, probe, home, env);
        return AuthStatus { state: AuthState::SignedIn, who, ..AuthStatus::default() };
    }
    if let Some(s) = by_env() {
        return s;
    }
    if spec.files_only || (probe.kind == AgentKind::CODEX && !files.is_empty()) {
        return AuthStatus::of(AuthState::SignedOut);
    }
    AuthStatus::of(AuthState::Unknown)
}

/// The folder a variable in `env` (or Cosmo's own) names, else `default`.
fn folder(var: &str, env: &[(String, String)], default: PathBuf) -> PathBuf {
    env.iter().rev().find(|(k, _)| k == var).map(|(_, v)| PathBuf::from(v)).filter(|p| !p.as_os_str().is_empty()).unwrap_or(default)
}

fn claude_home(home: &Path, env: &[(String, String)]) -> Option<PathBuf> {
    let set = env.iter().rev().find(|(k, _)| k == "CLAUDE_CONFIG_DIR").map(|(_, v)| PathBuf::from(v));
    set.or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").filter(|v| !v.is_empty()).map(PathBuf::from)).or_else(|| Some(home.join(".claude")))
}

fn sign_in_files(probe: &Probe, home: &Path, env: &[(String, String)]) -> Vec<PathBuf> {
    match probe.kind.id() {
        "claude_code" | "claude_agent_teams" => claude_home(home, env).map(|h| vec![h.join(".credentials.json")]).unwrap_or_default(),
        "codex" => {
            let default = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
            vec![folder("CODEX_HOME", env, default).join("auth.json")]
        }
        "copilot" => vec![home.join(".copilot").join("config.json")].into_iter().filter(|p| copilot_user(p).is_some()).collect(),
        _ => spec(probe.kind).files.iter().map(|f| expand(f, home)).collect(),
    }
}

/// The account a sign-in file's agent names without a secret.
fn record_who(kind: AgentKind, found: &Path, _probe: &Probe, home: &Path, env: &[(String, String)]) -> Option<String> {
    match kind.id() {
        "claude_code" | "claude_agent_teams" => {
            let dir = claude_home(home, env)?;
            // The global config sits next to the folder unless a folder was named.
            let named = env.iter().any(|(k, _)| k == "CLAUDE_CONFIG_DIR") || std::env::var_os("CLAUDE_CONFIG_DIR").is_some();
            if named { crate::accounts::claude_email(&dir) } else { claude_email_file(&home.join(".claude.json")) }
        }
        "copilot" => copilot_user(found),
        _ => None,
    }
}

fn claude_email_file(path: &Path) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    v["oauthAccount"]["emailAddress"].as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

/// Copilot's record of the last signed-in user (no token in it).
fn copilot_user(config: &Path) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(config).ok()?).ok()?;
    let u = &v["last_logged_in_user"];
    u["login"].as_str().or_else(|| u.as_str()).filter(|s| !s.is_empty()).map(str::to_string)
}

fn expand(path: &str, home: &Path) -> PathBuf {
    match path.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None => PathBuf::from(path),
    }
}

/// Read a status command's answer.
pub fn parse_status(format: StatusFormat, code: Option<i32>, stdout: &str, stderr: &str) -> AuthStatus {
    let text = strip_ansi(&format!("{stdout}\n{stderr}"));
    match format {
        StatusFormat::ClaudeJson => parse_claude(code, &strip_ansi(stdout)).unwrap_or_else(|| parse_text(code, &text)),
        StatusFormat::ExitCode => parse_text(code, &text),
        StatusFormat::CredentialList => parse_list(code, &text),
    }
}

fn parse_claude(code: Option<i32>, stdout: &str) -> Option<AuthStatus> {
    let start = stdout.find('{')?;
    let v: serde_json::Value = serde_json::from_str(stdout[start..].trim()).ok()?;
    let logged = v["loggedIn"].as_bool().unwrap_or(code == Some(0));
    let s = |k: &str| v[k].as_str().filter(|s| !s.is_empty() && *s != "none").map(str::to_string);
    if !logged {
        return Some(AuthStatus::of(AuthState::SignedOut));
    }
    let method = match (s("subscriptionType"), s("authMethod")) {
        (Some(plan), _) => Some(plan),
        (None, Some(m)) if m == "api_key" => Some("API key".into()),
        (None, m) => m,
    };
    let via_env = (s("apiKeySource").is_some_and(|src| src.contains("ANTHROPIC"))).then(|| s("apiKeySource")).flatten();
    Some(AuthStatus { state: AuthState::SignedIn, who: s("email"), method, via_env, api_key: false })
}

/// Words that mean "not signed in", whatever the exit code.
const SIGNED_OUT: &[&str] = &[
    "not logged in",
    "not signed in",
    "not authenticated",
    "unauthenticated",
    "logged out",
    "signed out",
    "no credentials",
    "please log in",
    "please login",
    "please sign in",
    "login required",
    "no active session",
    "not currently logged in",
];

fn parse_text(code: Option<i32>, text: &str) -> AuthStatus {
    let low = text.to_lowercase();
    if SIGNED_OUT.iter().any(|w| low.contains(w)) {
        return AuthStatus::of(AuthState::SignedOut);
    }
    match code {
        Some(0) => AuthStatus { state: AuthState::SignedIn, who: who_in(text), method: method_in(text), ..AuthStatus::default() },
        Some(_) => AuthStatus::of(AuthState::SignedOut),
        None => AuthStatus::of(AuthState::Unknown),
    }
}

fn parse_list(code: Option<i32>, text: &str) -> AuthStatus {
    // `N credentials` closes the list; the entries are the bulleted lines.
    let re = regex::Regex::new(r"(?i)\b(\d+)\s+credentials?\b").expect("valid");
    if let Some(n) = re.captures(text).and_then(|c| c[1].parse::<u32>().ok()) {
        if n == 0 {
            return AuthStatus::of(AuthState::SignedOut);
        }
        let names: Vec<String> = text
            .lines()
            .map(str::trim)
            .filter_map(|l| l.strip_prefix('●').or_else(|| l.strip_prefix('•')).or_else(|| l.strip_prefix("* ")))
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        return AuthStatus { state: AuthState::SignedIn, method: (!names.is_empty()).then(|| names.join(", ")), ..AuthStatus::default() };
    }
    parse_text(code, text)
}

/// An email in the text, else the name after "logged in as" / "signed in as".
fn who_in(text: &str) -> Option<String> {
    let email = regex::Regex::new(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+").expect("valid");
    if let Some(m) = email.find(text) {
        return Some(m.as_str().trim_end_matches('.').to_string());
    }
    let named = regex::Regex::new(r"(?i)(?:logged|signed) in as:?\s+@?([^\s,()]+)").expect("valid");
    named.captures(text).map(|c| c[1].trim_end_matches(['.', '!']).to_string())
}

/// "Logged in using ChatGPT" → `ChatGPT`; an API key → `API key`.
fn method_in(text: &str) -> Option<String> {
    let low = text.to_lowercase();
    if low.contains("api key") {
        return Some("API key".into());
    }
    let re = regex::Regex::new(r"(?i)(?:logged|signed) in (?:using|with)\s+(?:an?\s+)?([A-Za-z][\w .-]*?)(?:\s+-|\s*$|\s*\n|\.)").expect("valid");
    re.captures(text).map(|c| c[1].trim().to_string()).filter(|m| !m.is_empty())
}

/// The text without terminal escape sequences.
pub fn strip_ansi(text: &str) -> String {
    let re = regex::Regex::new(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]").expect("valid");
    re.replace_all(text, "").to_string()
}

// ---- cache ------------------------------------------------------------------

type Key = (AgentKind, Option<String>);

fn cache() -> &'static RwLock<HashMap<Key, AuthStatus>> {
    static CACHE: OnceLock<RwLock<HashMap<Key, AuthStatus>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn running() -> &'static Mutex<HashSet<Key>> {
    static RUNNING: OnceLock<Mutex<HashSet<Key>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashSet::new()))
}

/// The last answer for `kind` (and a saved account); `None` before the first.
pub fn cached(kind: AgentKind, account: Option<&str>) -> Option<AuthStatus> {
    cache().read().ok()?.get(&(kind, account.map(str::to_string))).cloned()
}

/// Is a check of `kind` running now?
pub fn checking(kind: AgentKind, account: Option<&str>) -> bool {
    running().lock().is_ok_and(|r| r.contains(&(kind, account.map(str::to_string))))
}

/// Keep an answer (and let views redraw).
pub fn store(kind: AgentKind, account: Option<&str>, status: AuthStatus) {
    if let Ok(mut c) = cache().write() {
        c.insert((kind, account.map(str::to_string)), status);
    }
    crate::providers::detect::bump();
}

/// Check again on a background thread (one check per agent and account at
/// a time); views notice through [`crate::providers::detect::generation`].
pub fn refresh(probe: Probe) {
    let key = (probe.kind, probe.account.clone());
    if let Ok(mut r) = running().lock()
        && !r.insert(key.clone())
    {
        return;
    }
    crate::providers::detect::bump();
    std::thread::spawn(move || {
        let status = check(&probe);
        if let Ok(mut r) = running().lock() {
            r.remove(&key);
        }
        store(probe.kind, probe.account.as_deref(), status);
    });
}

// ---- sign-in commands --------------------------------------------------------

/// What the sign-in panel runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Login,
    /// The device-code sign-in.
    DeviceLogin,
    Logout,
}

/// A command for the sign-in panel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthLaunch {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// The agent's own UI runs: the user types this slash command there
    /// (the panel offers a button that types it). Empty: the agent asks
    /// by itself.
    pub in_agent: Option<String>,
}

/// Whether `kind` can do `action` from the panel.
pub fn supports(kind: AgentKind, action: Action) -> bool {
    let s = spec(kind);
    match action {
        Action::Login => s.login.is_some() || s.in_agent_login.is_some(),
        Action::DeviceLogin => s.device_login.is_some(),
        Action::Logout => s.logout.is_some() || s.in_agent_logout.is_some(),
    }
}

/// The command for `action` (`program`: the agent's resolved executable).
pub fn launch(kind: AgentKind, action: Action, program: &str, env: Vec<(String, String)>) -> Option<AuthLaunch> {
    let s = spec(kind);
    let words = |a: &[&str]| a.iter().map(|w| w.to_string()).collect::<Vec<_>>();
    let command = |args: &[&str]| Some(AuthLaunch { program: program.to_string(), args: words(args), env: env.clone(), in_agent: None });
    // The agent itself, with the arguments it always needs.
    let agent = |slash: &str| Some(AuthLaunch { program: program.to_string(), args: words(kind.spec().launch_args), env: env.clone(), in_agent: Some(slash.to_string()) });
    match action {
        Action::Login => match (s.login, s.in_agent_login) {
            (Some(args), _) => command(args),
            (None, Some(slash)) => agent(slash),
            _ => None,
        },
        Action::DeviceLogin => s.device_login.and_then(command),
        Action::Logout => match (s.logout, s.in_agent_logout) {
            (Some(args), _) => command(args),
            (None, Some(slash)) => agent(slash),
            _ => None,
        },
    }
}

// ---- reading the sign-in's screen ------------------------------------------------

/// A link to open and a code to enter, found on a sign-in's screen.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Prompted {
    pub url: Option<String>,
    pub code: Option<String>,
}

/// The screen's rows as logical lines: a row filled to the edge (`cols`,
/// a margin of two allowed) that ends in a word goes on in the next row.
fn logical_lines(rows: &[String], cols: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut joining = false;
    for row in rows {
        let text = row.trim_end();
        if joining && let Some(last) = out.last_mut() {
            last.push_str(text.trim_start());
        } else {
            out.push(text.to_string());
        }
        let width = text.chars().count();
        joining = cols > 0 && width + 2 >= cols && text.ends_with(|c: char| !c.is_whitespace());
    }
    out
}

/// Find the sign-in link and a device code in a terminal's rows.
pub fn scan(rows: &[String], cols: usize) -> Prompted {
    let lines: Vec<String> = logical_lines(rows, cols).iter().map(|l| strip_ansi(l)).collect();
    let url_re = regex::Regex::new(r#"https?://[^\s"'<>`]+"#).expect("valid");
    let mut urls: Vec<String> = Vec::new();
    for l in &lines {
        for m in url_re.find_iter(l) {
            let u = m.as_str().trim_end_matches(['.', ',', ';', ':', ')', ']', '}', '\'', '"', '>', '!']).to_string();
            if !urls.contains(&u) {
                urls.push(u);
            }
        }
    }
    // A local address is where the browser comes back to, not where to go.
    let local = |u: &str| {
        let host = u.split("://").nth(1).unwrap_or("").split(['/', ':', '?']).next().unwrap_or("");
        host == "localhost" || host == "127.0.0.1" || host == "[::1]" || host == "0.0.0.0"
    };
    let signs = ["oauth", "authorize", "login", "device", "auth", "signin", "sign-in", "activate", "code"];
    let remote: Vec<&String> = urls.iter().filter(|u| !local(u)).collect();
    let url = remote.iter().rev().find(|u| signs.iter().any(|s| u.to_lowercase().contains(s))).or(remote.last()).map(|u| u.to_string());
    Prompted { url, code: code_in(&lines) }
}

/// A one-time code: letters and digits in groups joined by `-` (`ABCD-1234`,
/// `1234-5678`), on a line that speaks of a code or just below one.
fn code_in(lines: &[String]) -> Option<String> {
    let shape = regex::Regex::new(r"\b([A-Z0-9]{3,8}(?:-[A-Z0-9]{3,8}){1,3})\b").expect("valid");
    let pick = |l: &str| -> Option<String> {
        // Not from inside a link.
        let cleaned = regex::Regex::new(r"https?://\S+").expect("valid").replace_all(l, " ").to_string();
        shape
            .captures_iter(&cleaned)
            .map(|c| c[1].to_string())
            .find(|c| c.chars().any(|ch| ch.is_ascii_digit()) || c.chars().filter(|ch| ch.is_ascii_alphabetic()).count() >= 6)
    };
    let mut found = None;
    for (i, l) in lines.iter().enumerate() {
        if !l.to_lowercase().contains("code") {
            continue;
        }
        if let Some(c) = lines[i..lines.len().min(i + 3)].iter().find_map(|l| pick(l)) {
            found = Some(c);
        }
    }
    found
}

/// Does a screen or an error say the agent must sign in first? (The chat
/// offers the sign-in panel then.)
pub fn asks_to_sign_in(text: &str) -> bool {
    const SIGNS: &[&str] = &[
        "please run /login",
        "run /login",
        "not logged in",
        "not signed in",
        "not authenticated",
        "please log in",
        "please login",
        "please sign in",
        "select login method",
        "choose a login method",
        "sign in with chatgpt",
        "sign in with your",
        "login with google",
        "log in with google",
        "invalid api key",
        "oauth token has expired",
        "login expired",
        "authentication required",
        "how would you like to authenticate",
        "to authenticate, visit",
    ];
    let low = text.to_lowercase();
    SIGNS.iter().any(|s| low.contains(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(format: StatusFormat, code: i32, out: &str, err: &str) -> AuthStatus {
        parse_status(format, Some(code), out, err)
    }

    #[test]
    fn claude_status_json() {
        let s = status(StatusFormat::ClaudeJson, 0, r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"me@example.com","orgName":"Me","subscriptionType":"max"}"#, "");
        assert_eq!(s.state, AuthState::SignedIn);
        assert_eq!(s.who.as_deref(), Some("me@example.com"));
        assert_eq!(s.method.as_deref(), Some("max"));
        let s = status(StatusFormat::ClaudeJson, 1, r#"{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}"#, "");
        assert_eq!(s.state, AuthState::SignedOut);
        let s = status(StatusFormat::ClaudeJson, 0, r#"{"loggedIn":true,"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY"}"#, "");
        assert_eq!((s.state, s.method.as_deref(), s.via_env.as_deref()), (AuthState::SignedIn, Some("API key"), Some("ANTHROPIC_API_KEY")));
        // An older CLI without JSON: the exit code decides.
        assert_eq!(status(StatusFormat::ClaudeJson, 1, "", "error: unknown command").state, AuthState::SignedOut);
        assert_eq!(status(StatusFormat::ClaudeJson, 0, "Logged in as me@example.com\n", "").who.as_deref(), Some("me@example.com"));
    }

    #[test]
    fn codex_and_other_status_text() {
        let s = status(StatusFormat::ExitCode, 0, "", "Logged in using ChatGPT\n");
        assert_eq!((s.state, s.method.as_deref()), (AuthState::SignedIn, Some("ChatGPT")));
        let s = status(StatusFormat::ExitCode, 0, "", "Logged in using an API key - sk-proj-***ABCD\n");
        assert_eq!(s.method.as_deref(), Some("API key"));
        assert_eq!(status(StatusFormat::ExitCode, 1, "", "Not logged in\n").state, AuthState::SignedOut);
        // Words win over a zero exit (cursor-agent status prints and exits 0).
        assert_eq!(status(StatusFormat::ExitCode, 0, "\x1b[31m✗ Not logged in\x1b[0m\n", "").state, AuthState::SignedOut);
        let s = status(StatusFormat::ExitCode, 0, "\x1b[32m✓\x1b[0m Logged in as dev@corp.io\nEndpoint: https://api2.cursor.sh\n", "");
        assert_eq!((s.state, s.who.as_deref()), (AuthState::SignedIn, Some("dev@corp.io")));
        let s = status(StatusFormat::ExitCode, 0, "Logged in with Builder ID\nEmail: kiro@example.com\n", "");
        assert_eq!(s.who.as_deref(), Some("kiro@example.com"));
        let s = status(StatusFormat::ExitCode, 0, "Signed in as octocat\n", "");
        assert_eq!(s.who.as_deref(), Some("octocat"));
    }

    #[test]
    fn credential_lists() {
        let listed = "┌  Credentials ~/.local/share/opencode/auth.json\n│\n●  Anthropic oauth\n│\n●  OpenAI api\n│\n└  2 credentials\n";
        let s = status(StatusFormat::CredentialList, 0, listed, "");
        assert_eq!((s.state, s.method.as_deref()), (AuthState::SignedIn, Some("Anthropic oauth, OpenAI api")));
        assert_eq!(status(StatusFormat::CredentialList, 0, "┌  Credentials\n│\n└  0 credentials\n", "").state, AuthState::SignedOut);
    }

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-auth-{name}-{}", crate::session::new_uuid()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn probe(kind: AgentKind, command: &str) -> Probe {
        let mut s = kind.default_settings();
        s.command = command.to_string();
        Probe::new(kind, &s, None, false)
    }

    /// A fake agent that answers a status command and records it was asked.
    fn fake(dir: &Path, name: &str, code: i32, out: &str) -> String {
        if cfg!(windows) {
            let p = dir.join(format!("{name}.cmd"));
            let lines: String = out.lines().map(|l| format!("echo {l}\r\n")).collect();
            std::fs::write(&p, format!("@echo off\r\necho %*>> \"%~dp0{name}.args\"\r\n{lines}exit /b {code}\r\n")).unwrap();
            p.display().to_string()
        } else {
            let p = dir.join(name);
            let lines: String = out.lines().map(|l| format!("echo '{l}'\n")).collect();
            std::fs::write(&p, format!("#!/bin/sh\necho \"$*\" >> \"$(dirname \"$0\")/{name}.args\"\n{lines}exit {code}\n")).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            p.display().to_string()
        }
    }

    #[test]
    fn checks_run_the_status_command_of_a_fake_cli() {
        let dir = temp("fake");
        let home = temp("home");
        let none = |_: &str| None;
        let cmd = fake(&dir, "fake-codex", 0, "Logged in using ChatGPT");
        let s = check_with(&probe(AgentKind::CODEX, &cmd), &home, &[], &none);
        assert_eq!((s.state, s.method.as_deref()), (AuthState::SignedIn, Some("ChatGPT")));
        assert_eq!(std::fs::read_to_string(dir.join("fake-codex.args")).unwrap().trim(), "login status", "only the status command ran");
        let cmd = fake(&dir, "fake-codex-out", 1, "Not logged in");
        assert_eq!(check_with(&probe(AgentKind::CODEX, &cmd), &home, &[], &none).state, AuthState::SignedOut);
        // Cosmo's API key mode answers without asking the CLI.
        let mut p = probe(AgentKind::CODEX, &dir.join("never").display().to_string());
        p.api_key = true;
        let s = check_with(&p, &home, &[], &none);
        assert!(s.api_key && s.state == AuthState::SignedIn);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn files_and_variables_when_there_is_no_status_command() {
        let home = temp("home2");
        let none = |_: &str| None;
        let grok = AgentKind::from_id("grok").unwrap();
        let missing = probe(grok, "grok-not-installed");
        assert_eq!(check_with(&missing, &home, &[], &none).state, AuthState::SignedOut, "Grok keeps its sign-in in one file");
        let env = vec![("XAI_API_KEY".to_string(), "xai-1".to_string())];
        assert_eq!(check_with(&missing, &home, &env, &none).via_env.as_deref(), Some("XAI_API_KEY"));
        std::fs::create_dir_all(home.join(".grok")).unwrap();
        std::fs::write(home.join(".grok/auth.json"), "{}").unwrap();
        assert_eq!(check_with(&missing, &home, &[], &none).state, AuthState::SignedIn);
        // Copilot: the user its config names; a token variable otherwise.
        let copilot = probe(AgentKind::from_id("copilot").unwrap(), "copilot-not-installed");
        assert_eq!(check_with(&copilot, &home, &[], &none).state, AuthState::Unknown, "the keychain cannot be read");
        let gh = |k: &str| (k == "GH_TOKEN").then(|| "gho_x".to_string());
        assert_eq!(check_with(&copilot, &home, &[], &gh).via_env.as_deref(), Some("GH_TOKEN"));
        std::fs::create_dir_all(home.join(".copilot")).unwrap();
        std::fs::write(home.join(".copilot/config.json"), r#"{"last_logged_in_user":{"host":"https://github.com","login":"octocat"}}"#).unwrap();
        assert_eq!(check_with(&copilot, &home, &[], &none).who.as_deref(), Some("octocat"));
        // Claude in a saved account's folder, its email from that folder.
        let acct = home.join("acct");
        std::fs::create_dir_all(&acct).unwrap();
        let claude = probe(AgentKind::CLAUDE_CODE, "claude-not-installed");
        let env = vec![("CLAUDE_CONFIG_DIR".to_string(), acct.display().to_string())];
        assert_eq!(check_with(&claude, &home, &env, &none).state, AuthState::Unknown, "macOS keeps it in the keychain");
        std::fs::write(acct.join(".credentials.json"), "{}").unwrap();
        std::fs::write(acct.join(".claude.json"), r#"{"oauthAccount":{"emailAddress":"a@b.co"}}"#).unwrap();
        let s = check_with(&claude, &home, &env, &none);
        assert_eq!((s.state, s.who.as_deref()), (AuthState::SignedIn, Some("a@b.co")));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn ollama_has_no_account_actions() {
        for action in [Action::Login, Action::Logout, Action::DeviceLogin] {
            assert!(!supports(AgentKind::OLLAMA, action));
            assert!(launch(AgentKind::OLLAMA, action, "cosmo", vec![]).is_none());
        }
    }

    #[test]
    fn launches_for_each_kind_of_flow() {
        let env = vec![("CLAUDE_CONFIG_DIR".to_string(), "/h".to_string())];
        let l = launch(AgentKind::CLAUDE_CODE, Action::Login, "claude", env.clone()).unwrap();
        assert_eq!((l.args, l.env, l.in_agent), (vec!["auth".to_string(), "login".to_string()], env, None));
        let l = launch(AgentKind::CODEX, Action::DeviceLogin, "codex", vec![]).unwrap();
        assert_eq!(l.args, ["login", "--device-auth"]);
        assert_eq!(launch(AgentKind::CODEX, Action::Logout, "codex", vec![]).unwrap().args, ["logout"]);
        // Sign-in only inside the agent: the agent starts, the panel types the command.
        let droid = AgentKind::from_id("droid").unwrap();
        let l = launch(droid, Action::Login, "droid", vec![]).unwrap();
        assert_eq!((l.args.len(), l.in_agent.as_deref()), (0, Some("/login")));
        let rovo = AgentKind::from_id("rovo_dev").unwrap();
        assert_eq!(launch(rovo, Action::Login, "acli", vec![]).unwrap().args, ["rovodev", "auth", "login"]);
        assert!(!supports(AgentKind::from_id("aider").unwrap(), Action::Logout));
        assert!(supports(AgentKind::from_id("aider").unwrap(), Action::Login), "starting the agent lets it ask");
        assert!(launch(AgentKind::CLAUDE_CODE, Action::DeviceLogin, "claude", vec![]).is_none());
    }

    #[test]
    fn links_and_codes_on_a_sign_in_screen() {
        // Codex: a local callback and the address to open.
        let rows: Vec<String> = [
            "Starting local login server on http://localhost:1455.",
            "If your browser did not open, navigate to this URL to authenticate:",
            "",
            "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_X&redirect_uri=http%3A%2F%2Flocalhost%3A1455",
        ]
        .map(String::from)
        .to_vec();
        let p = scan(&rows, 200);
        assert!(p.url.unwrap().starts_with("https://auth.openai.com/oauth/authorize?"));
        assert_eq!(p.code, None);
        // A long link wrapped over rows of a narrow terminal.
        let url = "https://claude.ai/oauth/authorize?code=true&client_id=9d1c250a&response_type=code&redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Foauth%2Fcode%2Fcallback&scope=user%3Aprofile&state=abc123";
        let mut rows = vec!["Browser didn't open? Use the url below to sign in (c to copy)".to_string(), String::new()];
        let chars: Vec<char> = url.chars().collect();
        for chunk in chars.chunks(60) {
            rows.push(chunk.iter().collect());
        }
        rows.push(String::new());
        rows.push("Paste code here if prompted >".to_string());
        assert_eq!(scan(&rows, 60).url.as_deref(), Some(url));
        // Device codes: on the same line, or below the line that names it.
        let gh = ["To authenticate, visit https://github.com/login/device and enter code 1234-5678."].map(String::from).to_vec();
        let p = scan(&gh, 120);
        assert_eq!((p.url.as_deref(), p.code.as_deref()), (Some("https://github.com/login/device"), Some("1234-5678")));
        let codex = ["Follow these steps to sign in with ChatGPT using device code authorization:", "1. Open this link in your browser and sign in", "   https://auth.openai.com/codex/device", "2. Enter this one-time code (expires in 15 minutes)", "   ABCD-EF234"]
            .map(String::from)
            .to_vec();
        let p = scan(&codex, 120);
        assert_eq!((p.url.as_deref(), p.code.as_deref()), (Some("https://auth.openai.com/codex/device"), Some("ABCD-EF234")));
        // No code-looking words without a code to enter.
        assert_eq!(scan(&["Logged in. Exit code 0, build 2026-12-10".to_string()], 80).code, None);
    }

    #[test]
    fn screens_that_ask_for_a_sign_in() {
        assert!(asks_to_sign_in("Invalid API key · Please run /login"));
        assert!(asks_to_sign_in("Select login method:\n ❯ 1. Claude account with subscription"));
        assert!(asks_to_sign_in("Sign in with ChatGPT to use Codex as part of your paid plan"));
        assert!(!asks_to_sign_in("Quick safety check: is this a folder you trust?"));
    }
}
