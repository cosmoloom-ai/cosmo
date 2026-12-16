//! Issue trackers and other forges (Settings → Integrations):
//!
//! - [`linear`]: Linear with a personal API token (GraphQL).
//! - [`jira`]: Jira Cloud (API token, with or without the Atlassian email)
//!   or Server / Data Center (personal access token or username + password).
//! - [`forge`]: the repository's forge from its remote URL, and GitLab
//!   (`glab` or a token), Bitbucket Cloud, Azure DevOps and Gitea pull /
//!   merge requests (GitLab also issues and pipelines).
//! - [`gh_projects`]: GitHub Projects (v2) through `gh api graphql`.
//!
//! What a connection is (site URL, email, the verified account name) lives
//! in `<config dir>/integrations.json`; the token itself only ever goes to
//! the OS keychain ([`SecretStore`], [`Keychain`]). Every request goes
//! through an [`Http`] so tests feed recorded responses and never reach the
//! network. All calls block: run them off the UI thread.

pub mod forge;
pub mod gh_projects;
pub mod jira;
pub mod linear;

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

/// Longest one request may take.
pub const LIMIT: Duration = Duration::from_secs(20);

// ---- errors -------------------------------------------------------------------

/// Why a tracker or forge call failed, as one quiet line for the UI.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// No credential saved for this provider.
    NotConnected,
    /// The provider refused the credential (HTTP 401 / 403).
    Unauthorized(String),
    /// A 404: the item or repository is not there (or not visible).
    NotFound,
    /// The provider answered with an error.
    Api(String),
    /// The network failed (DNS, TLS, timeout).
    Network(String),
    /// The answer was not what the API documents.
    Parse(String),
    /// A local tool (`gh`, `glab`) is missing or failed.
    Tool(String),
}

impl Error {
    /// The one-line message, translated.
    pub fn message(&self) -> String {
        use crate::i18n::{t, tf};
        match self {
            Error::NotConnected => t("integrations.not_connected"),
            Error::Unauthorized(d) if !d.is_empty() => tf("integrations.unauthorized_detail", &[("detail", d)]),
            Error::Unauthorized(_) => t("integrations.unauthorized"),
            Error::NotFound => t("integrations.not_found"),
            Error::Api(d) => d.clone(),
            Error::Network(d) => tf("integrations.network", &[("detail", d)]),
            Error::Parse(d) => tf("integrations.unexpected", &[("detail", d)]),
            Error::Tool(d) => d.clone(),
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

// ---- HTTP ---------------------------------------------------------------------

/// One HTTP request.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Request {
    pub method: &'static str,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    /// Keep only this many bytes at the end of the answer (a long log):
    /// read without a size cap, and with a limit on each read instead of
    /// on the whole answer.
    pub tail: Option<usize>,
}

impl Request {
    pub fn get(url: impl Into<String>) -> Self {
        Request { method: "GET", url: url.into(), ..Default::default() }
    }

    pub fn post(url: impl Into<String>, body: impl Into<String>) -> Self {
        Request { method: "POST", url: url.into(), body: Some(body.into()), ..Default::default() }
            .header("Content-Type", "application/json")
    }

    pub fn put(url: impl Into<String>, body: impl Into<String>) -> Self {
        Request { method: "PUT", ..Self::post(url, body) }
    }

    pub fn header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.to_string(), value.into()));
        self
    }

    /// A header's value (tests).
    pub fn header_value(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

/// Status and body of an answer (any status: errors are answers too).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Response {
    pub status: u16,
    pub body: String,
}

impl Response {
    pub fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// Sends requests. [`Ureq`] really does; tests use [`Recorded`].
pub trait Http: Send + Sync {
    /// The answer, or `Err` when no answer came (network failure).
    fn send(&self, req: &Request) -> std::result::Result<Response, String>;
}

/// The real network, with a time limit and no redirects to other hosts'
/// credentials (ureq drops `Authorization` on a cross-host redirect).
pub struct Ureq;

impl Http for Ureq {
    fn send(&self, req: &Request) -> std::result::Result<Response, String> {
        let agent = match req.tail {
            Some(_) => ureq::AgentBuilder::new().timeout_connect(LIMIT).timeout_read(LIMIT),
            None => ureq::AgentBuilder::new().timeout(LIMIT),
        };
        let mut r = agent.user_agent("Cosmo").build().request(req.method, &req.url);
        for (k, v) in &req.headers {
            r = r.set(k, v);
        }
        let res = match &req.body {
            Some(b) => r.send_string(b),
            None => r.call(),
        };
        match res {
            Ok(resp) => {
                let status = resp.status();
                // `into_string` refuses answers over 10 MB.
                let body = match req.tail {
                    Some(keep) => crate::process::read_tail(resp.into_reader(), Some(keep)).map(|b| String::from_utf8_lossy(&b).into_owned()).map_err(|e| e.to_string())?,
                    None => resp.into_string().map_err(|e| e.to_string())?,
                };
                Ok(Response { status, body })
            }
            Err(ureq::Error::Status(status, resp)) => Ok(Response { status, body: resp.into_string().unwrap_or_default() }),
            Err(ureq::Error::Transport(t)) => Err(t.to_string()),
        }
    }
}

/// Recorded answers for tests: the first rule whose URL fragment (and
/// method, when given) matches answers. Every request is kept for asserts.
#[derive(Default)]
pub struct Recorded {
    rules: Vec<(Option<&'static str>, String, Response)>,
    pub sent: Mutex<Vec<Request>>,
}

impl Recorded {
    pub fn new() -> Self {
        Self::default()
    }

    /// Answer requests whose URL contains `fragment` (or whose body does).
    pub fn on(mut self, fragment: &str, status: u16, body: &str) -> Self {
        self.rules.push((None, fragment.to_string(), Response { status, body: body.to_string() }));
        self
    }

    /// Like [`Recorded::on`] for one method only.
    pub fn on_method(mut self, method: &'static str, fragment: &str, status: u16, body: &str) -> Self {
        self.rules.push((Some(method), fragment.to_string(), Response { status, body: body.to_string() }));
        self
    }

    pub fn requests(&self) -> Vec<Request> {
        self.sent.lock().map(|s| s.clone()).unwrap_or_default()
    }
}

impl Http for Recorded {
    fn send(&self, req: &Request) -> std::result::Result<Response, String> {
        if let Ok(mut s) = self.sent.lock() {
            s.push(req.clone());
        }
        self.rules
            .iter()
            .find(|(m, frag, _)| m.is_none_or(|m| m == req.method) && (req.url.contains(frag.as_str()) || req.body.as_deref().is_some_and(|b| b.contains(frag.as_str()))))
            .map(|(_, _, r)| match req.tail {
                Some(keep) => Response { status: r.status, body: String::from_utf8_lossy(&crate::process::read_tail(r.body.as_bytes(), Some(keep)).unwrap_or_default()).into_owned() },
                None => r.clone(),
            })
            .ok_or_else(|| format!("no recorded answer for {} {}", req.method, req.url))
    }
}

/// Send and classify: 2xx → body; 401/403 → `Unauthorized`; 404 →
/// `NotFound`; others → `Api` with the provider's message.
pub fn send(http: &dyn Http, req: &Request) -> Result<String> {
    let res = http.send(req).map_err(Error::Network)?;
    if res.ok() {
        return Ok(res.body);
    }
    let detail = error_detail(&res.body);
    Err(match res.status {
        401 | 403 => Error::Unauthorized(detail),
        404 => Error::NotFound,
        s => Error::Api(if detail.is_empty() { format!("HTTP {s}") } else { format!("HTTP {s}: {detail}") }),
    })
}

/// Parse a JSON answer.
pub fn json<T: serde::de::DeserializeOwned>(body: &str) -> Result<T> {
    serde_json::from_str(body).map_err(|e| Error::Parse(e.to_string()))
}

/// The readable part of an error body: the common `message` / `errorMessages`
/// / `error` fields of these APIs, else the first line.
pub fn error_detail(body: &str) -> String {
    let clip = |s: &str| crate::session::clip(s.trim(), 200);
    let Ok(v) = serde_json::from_str::<serde_json::Value>(body) else {
        return clip(body.lines().find(|l| !l.trim().is_empty()).unwrap_or(""));
    };
    let pick = |v: &serde_json::Value| -> Option<String> {
        if let Some(s) = v.as_str() {
            return Some(s.to_string());
        }
        for key in ["message", "error_description", "detail"] {
            if let Some(s) = v.get(key).and_then(|m| m.as_str()) {
                return Some(s.to_string());
            }
        }
        None
    };
    if let Some(list) = v.get("errorMessages").and_then(|m| m.as_array())
        && let Some(first) = list.iter().find_map(|m| m.as_str())
    {
        return clip(first);
    }
    if let Some(errs) = v.get("errors") {
        if let Some(first) = errs.as_array().and_then(|a| a.first()).and_then(pick) {
            return clip(&first);
        }
        if let Some(obj) = errs.as_object()
            && let Some((k, m)) = obj.iter().next()
        {
            return clip(&format!("{k}: {}", m.as_str().unwrap_or_default()));
        }
    }
    for key in ["message", "error", "error_description"] {
        if let Some(m) = v.get(key) {
            if let Some(s) = pick(m) {
                return clip(&s);
            }
            if let Some(s) = m.get("message").and_then(|s| s.as_str()) {
                return clip(s);
            }
        }
    }
    String::new()
}

/// Standard base64 (Basic auth headers).
pub fn base64(input: &str) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let b = input.as_bytes();
    let mut out = String::with_capacity(b.len().div_ceil(3) * 4);
    for chunk in b.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(A[(n >> 18) as usize & 63] as char);
        out.push(A[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { A[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Percent-encode one URL component (path segment or query value).
pub fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `https://Example.atlassian.net/` → `https://example.atlassian.net`; a
/// bare host gets `https://`. `None` for anything that is not http(s).
pub fn normalize_url(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    if url.is_empty() {
        return None;
    }
    let url = if url.contains("://") { url.to_string() } else { format!("https://{url}") };
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let (host, path) = rest.split_once('/').map(|(h, p)| (h, format!("/{p}"))).unwrap_or((rest, String::new()));
    if host.is_empty() || host.contains(char::is_whitespace) {
        return None;
    }
    Some(format!("{scheme}://{}{path}", host.to_ascii_lowercase()))
}

/// The host of a URL (`https://a.b:8443/x` → `a.b:8443`).
pub fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    rest.split('/').next().unwrap_or("").rsplit('@').next().unwrap_or("").to_ascii_lowercase()
}

// ---- providers and connections --------------------------------------------------

/// What Settings → Integrations connects.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    Linear,
    Jira,
    #[serde(rename = "gitlab")]
    GitLab,
    Bitbucket,
    AzureDevOps,
    Gitea,
}

impl Provider {
    pub const ALL: [Provider; 6] = [Provider::Linear, Provider::Jira, Provider::GitLab, Provider::Bitbucket, Provider::AzureDevOps, Provider::Gitea];

    pub fn id(self) -> &'static str {
        match self {
            Provider::Linear => "linear",
            Provider::Jira => "jira",
            Provider::GitLab => "gitlab",
            Provider::Bitbucket => "bitbucket",
            Provider::AzureDevOps => "azure-devops",
            Provider::Gitea => "gitea",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Provider::Linear => "Linear",
            Provider::Jira => "Jira",
            Provider::GitLab => "GitLab",
            Provider::Bitbucket => "Bitbucket",
            Provider::AzureDevOps => "Azure DevOps",
            Provider::Gitea => "Gitea",
        }
    }

    pub fn from_id(id: &str) -> Option<Provider> {
        Provider::ALL.into_iter().find(|p| p.id() == id)
    }
}

/// How a credential authenticates.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Auth {
    /// A token on its own (`Authorization: <token>` / `Bearer` / `PRIVATE-TOKEN`).
    #[default]
    Token,
    /// `email` (or username) + token as Basic auth (Jira Cloud, Bitbucket
    /// API tokens, Jira Server username + password).
    Basic,
    /// GitLab through the signed-in `glab` CLI (no token saved).
    Cli,
}

/// One connected account. Never holds the secret.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Connection {
    pub provider: Option<Provider>,
    /// Site or API base: the Jira site, a self-hosted GitLab / Gitea, an
    /// Azure DevOps organization URL. Empty for the provider's cloud.
    pub url: String,
    /// The Atlassian / Bitbucket email or Jira Server username (Basic auth).
    pub email: String,
    pub auth: Auth,
    /// Jira Cloud server / data center: `true` for Server/DC.
    pub server: bool,
    /// The Atlassian gateway (`https://api.atlassian.com/ex/jira/<cloudId>`)
    /// when the token is a scoped one.
    pub api_base: String,
    /// The account the credential belongs to, as verified on connect.
    pub account: String,
    /// Linear: the teams to show (empty: all).
    pub teams: Vec<String>,
}

impl Connection {
    /// The keychain slot of its secret.
    pub fn slot(&self) -> String {
        let p = self.provider.map(Provider::id).unwrap_or("none");
        if self.url.is_empty() { p.to_string() } else { format!("{p}:{}", host_of(&self.url)) }
    }
}

static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Moves whenever this process saves `integrations.json` (a connection was
/// added or removed), so views reload.
pub fn generation() -> u64 {
    GENERATION.load(std::sync::atomic::Ordering::Relaxed)
}

/// `<config dir>/integrations.json`: the connections and the last task
/// source per repository.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Integrations {
    pub connections: Vec<Connection>,
    /// Repository root → `github` | `projects` | `linear` | `jira` | `gitlab`.
    pub sources: HashMap<String, String>,
}

impl Integrations {
    fn file() -> std::path::PathBuf {
        crate::config::AppConfig::dir().join("integrations.json")
    }

    pub fn load() -> Self {
        crate::store::read_json(&Self::file())
    }

    pub fn save(&self) -> anyhow::Result<()> {
        crate::store::write_json(&Self::file(), self)?;
        GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }

    /// The first connection of a provider.
    pub fn get(&self, p: Provider) -> Option<&Connection> {
        self.connections.iter().find(|c| c.provider == Some(p))
    }

    /// Every connection of a provider (Jira may have several sites).
    pub fn all(&self, p: Provider) -> Vec<&Connection> {
        self.connections.iter().filter(|c| c.provider == Some(p)).collect()
    }

    /// Add or replace (same provider and slot).
    pub fn upsert(&mut self, c: Connection) {
        let slot = c.slot();
        self.connections.retain(|o| o.slot() != slot);
        self.connections.push(c);
    }

    pub fn remove(&mut self, slot: &str) {
        self.connections.retain(|o| o.slot() != slot);
    }

    pub fn source(&self, root: &std::path::Path) -> Option<String> {
        self.sources.get(&root.display().to_string()).cloned()
    }

    pub fn set_source(&mut self, root: &std::path::Path, source: &str) {
        self.sources.insert(root.display().to_string(), source.to_string());
    }
}

// ---- secrets ------------------------------------------------------------------

/// Where tokens live. [`Keychain`] in the app; [`MemorySecrets`] in tests.
pub trait SecretStore: Send + Sync {
    fn get(&self, slot: &str) -> Option<String>;
    fn set(&self, slot: &str, secret: &str) -> anyhow::Result<()>;
    fn delete(&self, slot: &str) -> anyhow::Result<()>;
}

/// The OS keychain (service `cosmo`, account `integration.<slot>`), with a
/// small cache so a second read never blocks.
pub struct Keychain;

const SERVICE: &str = "cosmo";

fn cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    static C: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(HashMap::new()))
}

impl SecretStore for Keychain {
    fn get(&self, slot: &str) -> Option<String> {
        if let Some(v) = cache().lock().ok().and_then(|c| c.get(slot).cloned()) {
            return v;
        }
        let _p = crate::perf::probe("keychain", || slot.to_string());
        let read = keyring::Entry::new(SERVICE, &format!("integration.{slot}")).and_then(|e| e.get_password());
        let v = read.as_ref().ok().filter(|s| !s.is_empty()).cloned();
        // Only an answer is remembered: a token, or "none saved". A keychain
        // that is locked or busy right now is asked again next time, not
        // taken as "no token" until Cosmo restarts.
        if matches!(read, Ok(_) | Err(keyring::Error::NoEntry))
            && let Ok(mut c) = cache().lock()
        {
            c.insert(slot.to_string(), v.clone());
        }
        v
    }

    fn set(&self, slot: &str, secret: &str) -> anyhow::Result<()> {
        keyring::Entry::new(SERVICE, &format!("integration.{slot}"))?.set_password(secret)?;
        if let Ok(mut c) = cache().lock() {
            c.insert(slot.to_string(), Some(secret.to_string()));
        }
        Ok(())
    }

    fn delete(&self, slot: &str) -> anyhow::Result<()> {
        if let Ok(e) = keyring::Entry::new(SERVICE, &format!("integration.{slot}")) {
            let _ = e.delete_credential();
        }
        if let Ok(mut c) = cache().lock() {
            c.insert(slot.to_string(), None);
        }
        Ok(())
    }
}

/// Secrets in memory (tests).
#[derive(Default)]
pub struct MemorySecrets(Mutex<HashMap<String, String>>);

impl SecretStore for MemorySecrets {
    fn get(&self, slot: &str) -> Option<String> {
        self.0.lock().ok()?.get(slot).cloned()
    }

    fn set(&self, slot: &str, secret: &str) -> anyhow::Result<()> {
        self.0.lock().map_err(|_| anyhow::anyhow!("poisoned"))?.insert(slot.to_string(), secret.to_string());
        Ok(())
    }

    fn delete(&self, slot: &str) -> anyhow::Result<()> {
        self.0.lock().map_err(|_| anyhow::anyhow!("poisoned"))?.remove(slot);
        Ok(())
    }
}

/// A connection with its secret, ready for a client.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Credential {
    pub conn: Connection,
    pub secret: String,
}

/// The saved credential of a provider (the first one).
pub fn credential(store: &dyn SecretStore, p: Provider) -> Result<Credential> {
    let all = Integrations::load();
    let conn = all.get(p).cloned().ok_or(Error::NotConnected)?;
    if conn.auth == Auth::Cli {
        return Ok(Credential { conn, secret: String::new() });
    }
    let secret = store.get(&conn.slot()).ok_or(Error::NotConnected)?;
    Ok(Credential { conn, secret })
}

/// Every saved credential of a provider (Jira sites).
pub fn credentials(store: &dyn SecretStore, p: Provider) -> Vec<Credential> {
    Integrations::load()
        .all(p)
        .into_iter()
        .filter_map(|c| {
            let secret = if c.auth == Auth::Cli { String::new() } else { store.get(&c.slot())? };
            Some(Credential { conn: c.clone(), secret })
        })
        .collect()
}

/// Verify a credential against its provider; the account name on success.
/// Nothing is saved (verify before saving).
pub fn verify(http: &dyn Http, cred: &Credential) -> Result<(String, Connection)> {
    let mut conn = cred.conn.clone();
    let account = match conn.provider {
        Some(Provider::Linear) => linear::Client::new(http, &cred.secret).viewer()?.display_name,
        Some(Provider::Jira) => {
            let (name, api_base) = jira::verify(http, &conn, &cred.secret)?;
            conn.api_base = api_base;
            name
        }
        Some(Provider::GitLab) => forge::gitlab_verify(http, &conn, &cred.secret)?,
        Some(Provider::Bitbucket) => forge::bitbucket_verify(http, &conn, &cred.secret)?,
        Some(Provider::AzureDevOps) => forge::azure_verify(http, &conn, &cred.secret)?,
        Some(Provider::Gitea) => forge::gitea_verify(http, &conn, &cred.secret)?,
        None => return Err(Error::NotConnected),
    };
    conn.account = account.clone();
    Ok((account, conn))
}

/// Verify, then save: the secret to `store`, the rest to `integrations.json`.
pub fn connect(http: &dyn Http, store: &dyn SecretStore, cred: &Credential) -> Result<Connection> {
    let (_, conn) = verify(http, cred)?;
    if conn.auth != Auth::Cli {
        store.set(&conn.slot(), cred.secret.trim()).map_err(|e| Error::Tool(e.to_string()))?;
    }
    let mut all = Integrations::load();
    all.upsert(conn.clone());
    all.save().map_err(|e| Error::Tool(e.to_string()))?;
    Ok(conn)
}

/// Forget a connection and delete its secret.
pub fn disconnect(store: &dyn SecretStore, slot: &str) -> anyhow::Result<()> {
    store.delete(slot)?;
    let mut all = Integrations::load();
    all.remove(slot);
    all.save()
}

/// Workspace-name slug: lower-case ASCII
/// letters, digits, `.`, `_` and `-`; runs of anything else become one `-`;
/// at most 48 characters, no leading or trailing punctuation.
pub fn workspace_slug(input: &str) -> String {
    let folded: String = input
        .chars()
        .map(|c| match c {
            'ç' | 'Ç' => 'c',
            'ğ' | 'Ğ' => 'g',
            'ı' | 'İ' => 'i',
            'ö' | 'Ö' => 'o',
            'ş' | 'Ş' => 's',
            'ü' | 'Ü' => 'u',
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'ó' | 'ò' | 'ô' | 'õ' => 'o',
            'ú' | 'ù' | 'û' => 'u',
            'ñ' => 'n',
            '\'' | '\u{2018}' | '\u{2019}' => '\0',
            c => c,
        })
        .filter(|c| *c != '\0')
        .collect();
    let mut out = String::new();
    for c in folded.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    while out.contains("--") {
        out = out.replace("--", "-");
    }
    while out.contains("..") {
        out = out.replace("..", ".");
    }
    let out = out.trim_matches(|c| c == '.' || c == '-');
    let cut: String = out.chars().take(48).collect();
    cut.trim_end_matches(['-', '.', '_']).to_string()
}

/// Linked-issue workspace name:
/// the key, then the title's slug without a repeated key —
/// `ENG-123` "Fix login" → `eng-123-fix-login`.
pub fn issue_workspace_name(key: &str, title: &str) -> String {
    let k = workspace_slug(key);
    let mut title_slug = workspace_slug(title);
    if title_slug == k {
        title_slug.clear();
    } else if let Some(rest) = title_slug.strip_prefix(&format!("{k}-")) {
        title_slug = rest.to_string();
    }
    if k.is_empty() {
        return title_slug;
    }
    workspace_slug(&[k, title_slug].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-"))
}

/// The prompt a task started from a tracker issue gets.
pub fn issue_prompt(source: &str, key: &str, title: &str, url: &str, body: &str, comments: &[(String, String)]) -> String {
    let mut s = format!("Work on {source} issue {key}: {title}\n{url}\n");
    if !body.trim().is_empty() {
        s.push_str(&format!("\n{}\n", body.trim()));
    }
    if !comments.is_empty() {
        s.push_str("\nComments:\n");
        for (author, text) in comments.iter().take(20) {
            s.push_str(&format!("- {author}: {}\n", text.trim()));
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_the_rfc_examples() {
        assert_eq!(base64(""), "");
        assert_eq!(base64("f"), "Zg==");
        assert_eq!(base64("fo"), "Zm8=");
        assert_eq!(base64("foo"), "Zm9v");
        assert_eq!(base64("foobar"), "Zm9vYmFy");
        assert_eq!(base64("me@x.io:tok"), "bWVAeC5pbzp0b2s=");
    }

    #[test]
    fn urls_normalize_and_give_their_host() {
        assert_eq!(normalize_url("Example.atlassian.net/").as_deref(), Some("https://example.atlassian.net"));
        assert_eq!(normalize_url("http://jira.local:8080/jira/").as_deref(), Some("http://jira.local:8080/jira"));
        assert_eq!(normalize_url("ftp://x"), None);
        assert_eq!(normalize_url("  "), None);
        assert_eq!(host_of("https://user@gitlab.example.com:8443/a"), "gitlab.example.com:8443");
        assert_eq!(encode("group/sub project"), "group%2Fsub%20project");
    }

    #[test]
    fn errors_read_the_providers_messages() {
        assert_eq!(error_detail(r#"{"errorMessages":["Issue does not exist"],"errors":{}}"#), "Issue does not exist");
        assert_eq!(error_detail(r#"{"errors":[{"message":"Authentication required"}]}"#), "Authentication required");
        assert_eq!(error_detail(r#"{"message":"401 Unauthorized"}"#), "401 Unauthorized");
        assert_eq!(error_detail(r#"{"error":{"message":"Bad token"}}"#), "Bad token");
        assert_eq!(error_detail("<html>\n502</html>"), "<html>");
        let http = Recorded::new().on("/a", 401, r#"{"message":"nope"}"#).on("/b", 404, "{}").on("/c", 500, "{}");
        assert_eq!(send(&http, &Request::get("https://x/a")), Err(Error::Unauthorized("nope".into())));
        assert_eq!(send(&http, &Request::get("https://x/b")), Err(Error::NotFound));
        assert_eq!(send(&http, &Request::get("https://x/c")), Err(Error::Api("HTTP 500".into())));
        assert!(matches!(send(&http, &Request::get("https://x/zzz")), Err(Error::Network(_))));
    }

    #[test]
    fn workspace_names_are_derived() {
        assert_eq!(workspace_slug("Fix: the Login page's bug!"), "fix-the-login-pages-bug");
        assert_eq!(workspace_slug("Çalışan ürün"), "calisan-urun");
        assert_eq!(issue_workspace_name("ENG-123", "Fix login"), "eng-123-fix-login");
        assert_eq!(issue_workspace_name("ENG-123", "ENG-123 Fix login"), "eng-123-fix-login");
        assert_eq!(issue_workspace_name("ENG-1", "ENG-1"), "eng-1");
        assert!(issue_workspace_name("A-1", &"word ".repeat(30)).len() <= 48);
    }

    #[test]
    fn connections_have_one_slot_per_site_and_secrets_stay_out_of_the_file() {
        let mut all = Integrations::default();
        let site = |u: &str| Connection { provider: Some(Provider::Jira), url: u.into(), email: "me@x.io".into(), ..Default::default() };
        all.upsert(site("https://a.atlassian.net"));
        all.upsert(site("https://b.atlassian.net"));
        all.upsert(site("https://a.atlassian.net"));
        assert_eq!(all.all(Provider::Jira).len(), 2);
        assert_eq!(all.all(Provider::Jira)[0].slot(), "jira:b.atlassian.net");
        assert_eq!(Connection { provider: Some(Provider::Linear), ..Default::default() }.slot(), "linear");
        let text = serde_json::to_string(&all).unwrap();
        assert!(!text.contains("secret") && !text.contains("token\":"));
        let store = MemorySecrets::default();
        store.set("linear", "lin_api_x").unwrap();
        assert_eq!(store.get("linear").as_deref(), Some("lin_api_x"));
        store.delete("linear").unwrap();
        assert_eq!(store.get("linear"), None);
    }

    #[test]
    fn issue_prompts_carry_the_issue() {
        let p = issue_prompt("Linear", "ENG-1", "Fix", "https://linear.app/a/issue/ENG-1", "Body", &[("Ann".into(), "Repro attached".into())]);
        assert!(p.starts_with("Work on Linear issue ENG-1: Fix\nhttps://linear.app/a/issue/ENG-1\n"));
        assert!(p.contains("\nBody\n") && p.contains("- Ann: Repro attached"));
    }
}
