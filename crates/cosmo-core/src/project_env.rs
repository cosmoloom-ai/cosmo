//! Project environment variables and secrets (Project Settings ›
//! Secrets & environment).
//!
//! Per workspace, kept in Cosmo's config folder (`project-env.json`), never
//! in the repository:
//! - plain `KEY=VALUE` defaults (`APP_ENV`, `LOG_LEVEL`…);
//! - named secrets, each from a source: a value in the OS keychain (this
//!   device only), 1Password (`op read op://…`) or AWS Secrets Manager
//!   (`aws secretsmanager get-secret-value`, optional JSON key).
//!
//! Every time a terminal, agent or setup script starts, [`resolve`] reads
//! them and they go straight into the child's environment, never into a
//! file. External lookups are capped at 3.5 s, and their answers, failures
//! included, are reused for a minute. **Check** ([`check`]) resolves every
//! secret afresh and says Ready or Failed with the CLI's error.

use crate::config::AppConfig;
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

const FILE: &str = "project-env.json";
const SERVICE: &str = "cosmo";
/// Spawn timeout for an external secret.
const LOOKUP_LIMIT: Duration = Duration::from_millis(3500);
/// How long a looked-up secret, or its failure, is reused.
const CACHE_FOR: Duration = Duration::from_secs(60);

/// Where a secret's value comes from.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// A value kept in this computer's keychain.
    #[default]
    Value,
    /// `op read <reference>` (1Password CLI).
    OnePassword,
    /// `aws secretsmanager get-secret-value --secret-id <reference>`.
    Aws,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Secret {
    /// The variable name it is injected as.
    pub name: String,
    pub source: Source,
    /// `op://vault/item/field`, or the AWS secret id / ARN.
    pub reference: String,
    /// AWS: a field of the secret's JSON.
    pub json_key: String,
    /// AWS: region and profile (optional).
    pub region: String,
    pub profile: String,
    /// 1Password: `--account` (optional).
    pub account: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectEnv {
    /// Plain variables, in the order the user added them.
    pub vars: Vec<(String, String)>,
    pub secrets: Vec<Secret>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Ledger {
    /// Workspace key ([`crate::config::workspace_trust::key`]) → its settings.
    projects: BTreeMap<String, ProjectEnv>,
}

fn file() -> PathBuf {
    AppConfig::dir().join(FILE)
}

/// A workspace's variables and secrets (empty when none were set).
pub fn get(root: &Path) -> ProjectEnv {
    let l: Ledger = crate::store::read_json(&file());
    l.projects.get(&crate::config::workspace_trust::key(root)).cloned().unwrap_or_default()
}

/// Replace a workspace's variables and secrets (secret values stay in the
/// keychain; see [`set_value`]).
pub fn set(root: &Path, env: &ProjectEnv) -> Result<()> {
    let k = crate::config::workspace_trust::key(root);
    for (key, _) in &env.vars {
        check_name(key)?;
    }
    for s in &env.secrets {
        check_name(&s.name)?;
    }
    crate::store::update_json(&file(), |l: &mut Ledger| {
        if env.vars.is_empty() && env.secrets.is_empty() {
            l.projects.remove(&k);
        } else {
            l.projects.insert(k, env.clone());
        }
    })
}

/// A variable name: letters, digits and `_`, not starting with a digit.
pub fn check_name(name: &str) -> Result<()> {
    let ok = !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !ok {
        bail!("`{name}` is not a valid variable name");
    }
    Ok(())
}

/// Parse a `.env` block: `KEY=VALUE` lines, `export ` prefixes, `#`
/// comments, single or double quotes (`\n` in double quotes is a newline).
/// Lines that are not assignments are skipped.
pub fn parse_dotenv(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").map(str::trim_start).unwrap_or(line);
        let Some((key, value)) = line.split_once('=') else { continue };
        let key = key.trim();
        if check_name(key).is_err() {
            continue;
        }
        let value = value.trim();
        let value = if let Some(inner) = value.strip_prefix('"').and_then(|v| v.rfind('"').map(|end| &v[..end])) {
            inner.replace("\\n", "\n").replace("\\\"", "\"")
        } else if let Some(inner) = value.strip_prefix('\'').and_then(|v| v.rfind('\'').map(|end| &v[..end])) {
            inner.to_string()
        } else {
            // An unquoted value ends at ` #` (a trailing comment).
            value.split(" #").next().unwrap_or(value).trim().to_string()
        };
        out.retain(|(k, _)| k != key);
        out.push((key.to_string(), value));
    }
    out
}

/// Add parsed pairs to the plain variables (a key already there takes the
/// new value). Returns how many were added or changed.
pub fn merge_vars(env: &mut ProjectEnv, pairs: Vec<(String, String)>) -> usize {
    let mut n = 0;
    for (k, v) in pairs {
        match env.vars.iter_mut().find(|(key, _)| *key == k) {
            Some(slot) if slot.1 != v => {
                slot.1 = v;
                n += 1;
            }
            Some(_) => {}
            None => {
                env.vars.push((k, v));
                n += 1;
            }
        }
    }
    n
}

fn slot(root: &Path, name: &str) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(crate::config::workspace_trust::key(root).as_bytes());
    let short: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
    format!("env:{short}:{name}")
}

/// Keep a secret's value in this computer's keychain (empty: forget it).
pub fn set_value(root: &Path, name: &str, value: &str) -> Result<()> {
    check_name(name)?;
    let entry = keyring::Entry::new(SERVICE, &slot(root, name))?;
    if value.is_empty() {
        let _ = entry.delete_credential();
    } else {
        entry.set_password(value)?;
    }
    let prefix = format!("{}|", slot(root, name));
    cache().0.lock().unwrap_or_else(|e| e.into_inner()).done.retain(|k, _| !k.starts_with(&prefix));
    Ok(())
}

/// Lookups answered in the last [`CACHE_FOR`], and those under way.
#[derive(Default)]
struct Cache {
    done: HashMap<String, (Instant, std::result::Result<String, String>)>,
    busy: HashSet<String>,
}

fn cache() -> &'static (Mutex<Cache>, Condvar) {
    static CACHE: OnceLock<(Mutex<Cache>, Condvar)> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn lock_cache() -> MutexGuard<'static, Cache> {
    cache().0.lock().unwrap_or_else(|e| e.into_inner())
}

/// Everything that decides a secret's value, so an edited secret is read again.
fn cache_key(root: &Path, s: &Secret) -> String {
    format!("{}|{:?}|{}|{}|{}|{}|{}", slot(root, &s.name), s.source, s.reference, s.json_key, s.region, s.profile, s.account)
}

fn remember(key: String, value: std::result::Result<String, String>) {
    let mut c = lock_cache();
    c.busy.remove(&key);
    c.done.retain(|_, (at, _)| at.elapsed() < CACHE_FOR);
    c.done.insert(key, (Instant::now(), value));
    cache().1.notify_all();
}

/// [`lookup`] through the cache. A failure is kept too: every terminal of a
/// workspace starts with [`resolve`], and a missing `op` sign-in would
/// otherwise cost each one the full 3.5 s. When another thread is already
/// reading the same secret this waits for its answer instead of running the
/// CLI (and perhaps its unlock prompt) a second time.
fn cached_lookup(root: &Path, s: &Secret) -> std::result::Result<String, String> {
    let key = cache_key(root, s);
    let mut c = lock_cache();
    loop {
        if let Some((at, v)) = c.done.get(&key)
            && at.elapsed() < CACHE_FOR
        {
            return v.clone();
        }
        if !c.busy.contains(&key) {
            break;
        }
        let (guard, wait) = cache().1.wait_timeout(c, LOOKUP_LIMIT * 2).unwrap_or_else(|e| e.into_inner());
        c = guard;
        if wait.timed_out() {
            break;
        }
    }
    c.busy.insert(key.clone());
    drop(c);
    let value = lookup(root, s).map_err(|e| format!("{e:#}"));
    if let Err(e) = &value {
        crate::store::log_warn(&format!("secret {} not resolved: {e}", s.name));
    }
    remember(key, value.clone());
    value
}

/// Read one secret now (no cache). Blocking: keychain or a CLI call.
pub fn lookup(root: &Path, s: &Secret) -> Result<String> {
    let _p = crate::perf::probe("keychain", || s.name.clone());
    match s.source {
        Source::Value => {
            let v = keyring::Entry::new(SERVICE, &slot(root, &s.name))?.get_password().map_err(|e| anyhow::anyhow!("no value stored on this device ({e})"))?;
            Ok(v)
        }
        Source::OnePassword => {
            if !s.reference.starts_with("op://") {
                bail!("a 1Password reference starts with op://");
            }
            let mut args = vec!["read", "--no-newline", s.reference.as_str()];
            if !s.account.is_empty() {
                args.extend(["--account", s.account.as_str()]);
            }
            crate::process::run_limited("op", &args, root, &[], LOOKUP_LIMIT).map_err(|e| anyhow::anyhow!("op: {e}"))
        }
        Source::Aws => {
            if s.reference.trim().is_empty() {
                bail!("no secret id");
            }
            let mut args = vec!["secretsmanager", "get-secret-value", "--secret-id", s.reference.as_str(), "--query", "SecretString", "--output", "text"];
            if !s.region.is_empty() {
                args.extend(["--region", s.region.as_str()]);
            }
            if !s.profile.is_empty() {
                args.extend(["--profile", s.profile.as_str()]);
            }
            let out = crate::process::run_limited("aws", &args, root, &[], LOOKUP_LIMIT).map_err(|e| anyhow::anyhow!("aws: {e}"))?;
            let out = out.trim_end_matches(['\r', '\n']).to_string();
            if s.json_key.is_empty() {
                return Ok(out);
            }
            let v: serde_json::Value = serde_json::from_str(&out).map_err(|_| anyhow::anyhow!("the secret is not JSON, so it has no key `{}`", s.json_key))?;
            match v.get(&s.json_key) {
                Some(serde_json::Value::String(x)) => Ok(x.clone()),
                Some(other) => Ok(other.to_string()),
                None => bail!("the secret has no key `{}`", s.json_key),
            }
        }
    }
}

/// Everything to inject into a process started in `root`'s workspace:
/// plain variables, then secrets (a secret that fails is left out and
/// logged). Blocking: a secret not answered in the last minute is read
/// from the keychain or its CLI (up to 3.5 s each).
pub fn resolve(root: &Path) -> Vec<(String, String)> {
    let env = get(root);
    let mut out = env.vars.clone();
    for s in &env.secrets {
        if let Ok(v) = cached_lookup(root, s) {
            out.retain(|(k, _)| *k != s.name);
            out.push((s.name.clone(), v));
        }
    }
    out
}

/// **Check**: every secret resolved afresh, Ready (`Ok`) or Failed
/// with the reason. The answers replace the cached ones, so terminals
/// started after a fixed sign-in get the secret without waiting a minute.
pub fn check(root: &Path) -> Vec<(String, std::result::Result<(), String>)> {
    get(root)
        .secrets
        .iter()
        .map(|s| {
            let value = lookup(root, s).map_err(|e| format!("{e:#}"));
            let ok = value.as_ref().map(|_| ()).map_err(Clone::clone);
            remember(cache_key(root, s), value);
            (s.name.clone(), ok)
        })
        .collect()
}

/// What every terminal of a workspace starts with: the project's
/// variables and secrets, then the pane variables as `COSMO_*`
/// (and their compatible aliases), so scripts inside it
/// can reach "this pane" and the `cosmo` command.
pub fn terminal_env(workspace: &Path, pane_id: &str) -> Vec<(String, String)> {
    let mut env = resolve(workspace);
    env.push(("COSMO_ENV".into(), "1".into()));
    env.push(("COSMO_WORKSPACE".into(), workspace.display().to_string()));
    env.push(("COSMO_PANE_ID".into(), pane_id.to_string()));
    // The socket: `cosmo` in this terminal talks to this app.
    if let Some(sock) = crate::control::socket_path() {
        env.push(("COSMO_SOCKET_PATH".into(), sock.to_string()));
    }
    if let Some(cli) = crate::doctor::cosmo_cli() {
        env.push(("COSMO_BIN_PATH".into(), cli.display().to_string()));
    }
    env
}

/// "Migrate from Conductor": the setup and archive commands of a
/// repository's `conductor.json` (`{"scripts": {"setup": …, "archive": …}}`),
/// offered as the workspace's own setup when it has none.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ConductorScripts {
    pub setup: Option<String>,
    pub archive: Option<String>,
    pub run: Option<String>,
}

pub fn conductor_scripts(root: &Path) -> Option<ConductorScripts> {
    let text = std::fs::read_to_string(root.join("conductor.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(text.strip_prefix('\u{feff}').unwrap_or(&text)).ok()?;
    let scripts = v.get("scripts")?;
    let pick = |k: &str| scripts.get(k).and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let out = ConductorScripts { setup: pick("setup"), archive: pick("archive"), run: pick("run") };
    (out.setup.is_some() || out.archive.is_some() || out.run.is_some()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dotenv_blocks_parse_like_shells_read_them() {
        let text = "# comment\nexport APP_ENV=staging\nLOG_LEVEL = debug # trailing\nQUOTED=\"a b\\nc\"\nSINGLE='x # y'\n1BAD=no\nnot a line\nAPP_ENV=prod\nEMPTY=\n";
        let got = parse_dotenv(text);
        assert_eq!(
            got,
            vec![
                ("LOG_LEVEL".into(), "debug".into()),
                ("QUOTED".into(), "a b\nc".into()),
                ("SINGLE".into(), "x # y".into()),
                ("APP_ENV".into(), "prod".into()),
                ("EMPTY".into(), String::new()),
            ]
        );
    }

    #[test]
    fn vars_merge_and_names_are_checked() {
        let mut env = ProjectEnv::default();
        assert_eq!(merge_vars(&mut env, vec![("A".into(), "1".into()), ("B".into(), "2".into())]), 2);
        assert_eq!(merge_vars(&mut env, vec![("A".into(), "1".into()), ("B".into(), "3".into())]), 1);
        assert_eq!(env.vars, vec![("A".to_string(), "1".to_string()), ("B".to_string(), "3".to_string())]);
        assert!(check_name("GOOD_1").is_ok() && check_name("1BAD").is_err() && check_name("A-B").is_err());
    }

    #[test]
    fn settings_are_kept_per_workspace_outside_it() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-penv"));
        std::fs::create_dir_all(&root).unwrap();
        let env = ProjectEnv { vars: vec![("APP_ENV".into(), "staging".into())], secrets: vec![Secret { name: "TOKEN".into(), source: Source::OnePassword, reference: "nope".into(), ..Secret::default() }] };
        set(&root, &env).unwrap();
        assert_eq!(get(&root), env);
        assert!(!root.join(".cosmo").exists());
        // A bad reference fails without running anything; plain vars still come.
        let resolved = resolve(&root);
        assert_eq!(resolved, vec![("APP_ENV".to_string(), "staging".to_string())]);
        // The failure is kept, so the next terminal does not ask again.
        assert!(lock_cache().done.get(&cache_key(&root, &env.secrets[0])).is_some_and(|(_, v)| v.as_ref().is_err_and(|e| e.contains("op://"))));
        let checked = check(&root);
        assert!(checked[0].1.as_ref().unwrap_err().contains("op://"));
        assert!(set(&root, &ProjectEnv { vars: vec![("BAD NAME".into(), String::new())], ..ProjectEnv::default() }).is_err());
        set(&root, &ProjectEnv::default()).unwrap();
        assert_eq!(get(&root), ProjectEnv::default());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn terminals_get_the_pane_variables() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-paneenv"));
        let env = terminal_env(&root, "term-1");
        let get = |k: &str| env.iter().find(|(x, _)| x == k).map(|(_, v)| v.clone());
        assert_eq!(get("COSMO_ENV").as_deref(), Some("1"));
        assert_eq!(get("COSMO_PANE_ID").as_deref(), Some("term-1"));
        assert_eq!(get("COSMO_WORKSPACE"), Some(root.display().to_string()));
    }

    #[test]
    fn conductor_json_scripts_are_found() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-conductor"));
        std::fs::create_dir_all(&root).unwrap();
        assert!(conductor_scripts(&root).is_none());
        std::fs::write(root.join("conductor.json"), r#"{"scripts":{"setup":"npm install","run":"npm run dev","archive":""}}"#).unwrap();
        let s = conductor_scripts(&root).unwrap();
        assert_eq!(s.setup.as_deref(), Some("npm install"));
        assert_eq!(s.run.as_deref(), Some("npm run dev"));
        assert!(s.archive.is_none());
        let _ = std::fs::remove_dir_all(root);
    }
}
