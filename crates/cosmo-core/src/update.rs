//! In-app updates (Settings → General → Updates), fed by Cosmo's own
//! GitHub releases.
//!
//! Every release carries `latest.json` (`packaging/release-manifest.py`,
//! schema 2): the version, its release notes and publication time, and a
//! flat list of downloads, each for one platform
//! (`<windows|macos|linux>-<arch>`) and of one kind (`archive`, the bare
//! app `cosmo-<platform>.tar.gz`, or an installer: `dmg`, `appimage`,
//! `deb`), with its URL, SHA-256 and size. The stable channel reads the newest release's
//! manifest at `releases/latest/download/latest.json`; the preview channel
//! (`update.channel = preview`) lists the releases through GitHub's
//! API and takes the newest one, prerelease or not, never an older version.
//!
//! The manifest is signed. When this build has an update key
//! (`packaging/update-key.pub`, built in: [`UpdateKeys`]), a newer version
//! is offered only if the release's `latest.json.sig` (beside the manifest:
//! the same download folder on the stable channel, the same release's files
//! on the preview channel) is an Ed25519 signature of the manifest's exact
//! bytes by one of those keys; a missing or wrong one refuses it
//! ([`Refused`]). Only the release workflow holds the private key, so
//! whoever can change a release's files can't serve a manifest, and through
//! its SHA-256s a download, of their own. A build without a key checks no
//! signature (`packaging/README.md`, Update signing).
//!
//! An update is downloaded, checked against its SHA-256 and unpacked (in
//! process) next to the install as `<install>.new` ([`stage`]). It goes in
//! from the app itself, as it quits ([`apply`]): only renames, each undone
//! if a later one fails, so the install is always one whole version.
//!
//! - Windows (the NSIS install or the tarball's `cosmo/` folder): each new
//!   file replaces the install's, a file in the way (the running app, an
//!   agent's `cosmo` command) renamed aside first, since Windows renames a
//!   running program but does not overwrite it. The uninstaller stays and
//!   Installed Apps shows the new version. The NSIS setup itself is never
//!   run by the app.
//! - macOS `Cosmo.app` and a Linux folder: the install becomes
//!   `<install>.old` (removed at the next start) and the new copy takes its
//!   name. A bundle's signature is checked before it is staged.
//! - Linux AppImage: the new AppImage replaces the file in one rename.
//! - A `.deb`, a copy this user can't write to, or one macOS runs from a
//!   disk image or a translocated folder: Cosmo says a version is out and
//!   opens its release page.
//!
//! "Restart to update" then opens the new version ([`relaunch`]), which
//! waits for the old one to exit ([`wait_for_previous`]). If the files do
//! not go in, the app keeps running the old version, the reason goes to
//! `updates/apply-error.txt`, and the next start says so ([`take_applied`])
//! and offers the staged update again. The background core never holds
//! the install: it runs from its own copy of the program (`ptyd::client`),
//! so agents and terminals keep running through an update.
//!
//! Only a release build (`packaging/package` sets `COSMO_RELEASE`) looks for
//! updates, or one pointed at a test server with `COSMO_RELEASES_URL`;
//! `COSMO_NO_UPDATE=1` turns them off. All
//! network access goes through [`Fetch`], so tests never touch the network.

use anyhow::{Context as _, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use sha2::Digest as _;
use std::cmp::Ordering;
use std::path::{Path, PathBuf};

/// The GitHub repository the release workflow publishes to
/// (`.github/workflows/release.yml`, `github.repository`). A release build
/// made in CI takes its own repository (`GITHUB_REPOSITORY` at build time);
/// `COSMO_RELEASES_REPO` at build time overrides both.
pub const DEFAULT_REPO: &str = "cosmoloom-ai/cosmo";

/// The repository releases come from.
pub fn repo() -> &'static str {
    option_env!("COSMO_RELEASES_REPO").or(option_env!("GITHUB_REPOSITORY")).filter(|r| r.contains('/')).unwrap_or(DEFAULT_REPO)
}

/// `https://github.com/<repo>/releases`, or `COSMO_RELEASES_URL` (a test
/// server laid out the same way: `latest/download/latest.json`).
pub fn releases_url() -> String {
    std::env::var("COSMO_RELEASES_URL").ok().filter(|v| !v.trim().is_empty()).map(|v| v.trim_end_matches('/').to_string()).unwrap_or_else(|| format!("https://github.com/{}/releases", repo()))
}

/// GitHub's API for the repository (`COSMO_RELEASES_API` for a test server).
pub fn api_url() -> String {
    std::env::var("COSMO_RELEASES_API").ok().filter(|v| !v.trim().is_empty()).map(|v| v.trim_end_matches('/').to_string()).unwrap_or_else(|| format!("https://api.github.com/repos/{}", repo()))
}

/// The version this program is.
pub const CURRENT: &str = env!("CARGO_PKG_VERSION");

/// Does this build look for updates at all? Release builds and test
/// servers do; `COSMO_NO_UPDATE` turns it off.
pub fn enabled() -> bool {
    let off = std::env::var_os("COSMO_NO_UPDATE").is_some_and(|v| {
        let v = v.to_string_lossy();
        !v.is_empty() && v != "0" && !v.eq_ignore_ascii_case("false")
    });
    !off && (option_env!("COSMO_RELEASE").is_some() || std::env::var_os("COSMO_RELEASES_URL").is_some())
}

// ---- Settings ------------------------------------------------------------------

/// Off / Check / Install, Off / Notify / Automatic.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateMode {
    /// No background checks; "Check now" still works.
    Off,
    /// Check and say so; download and install only when asked.
    #[default]
    Check,
    /// Check, download, and install when Cosmo quits or restarts.
    Auto,
}

/// `update.channel`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    #[default]
    Stable,
    /// Prereleases too (and a newer stable when there is one).
    Preview,
}

/// Update delay choices (days).
pub const DELAY_DAYS: [u32; 6] = [0, 1, 3, 7, 14, 30];
const MAX_DELAY_DAYS: u32 = 90;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct UpdatePrefs {
    pub mode: UpdateMode,
    pub channel: Channel,
    /// Update Delay: a release is offered only once it is this many
    /// days old (0: at once).
    pub delay_days: u32,
    /// "Skip Delay Once": this version is offered despite the delay.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_delay_for: Option<String>,
}

impl UpdatePrefs {
    /// The delay in seconds (anything out of range means no delay).
    pub fn delay_secs(&self) -> i64 {
        i64::from(self.delay_days.min(MAX_DELAY_DAYS)) * 86_400
    }
}

// ---- Versions ------------------------------------------------------------------

/// Compare two versions (`v` prefix allowed) the semver way: numbers by
/// value, a prerelease (`0.2.0-rc.1`) before its release, prerelease parts
/// numeric before alphanumeric.
pub fn compare(a: &str, b: &str) -> Ordering {
    fn split(v: &str) -> (Vec<u64>, Option<&str>) {
        let v = v.trim().trim_start_matches('v');
        let v = v.split('+').next().unwrap_or(v);
        let (core, pre) = match v.split_once('-') {
            Some((c, p)) => (c, Some(p)),
            None => (v, None),
        };
        (core.split('.').map(|n| n.parse().unwrap_or(0)).collect(), pre)
    }
    let ((mut ca, pa), (mut cb, pb)) = (split(a), split(b));
    let n = ca.len().max(cb.len()).max(3);
    ca.resize(n, 0);
    cb.resize(n, 0);
    match ca.cmp(&cb) {
        Ordering::Equal => {}
        o => return o,
    }
    match (pa, pb) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let (xs, ys): (Vec<&str>, Vec<&str>) = (x.split('.').collect(), y.split('.').collect());
            for (p, q) in xs.iter().zip(ys.iter()) {
                let o = match (p.parse::<u64>(), q.parse::<u64>()) {
                    (Ok(m), Ok(n)) => m.cmp(&n),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => p.cmp(q),
                };
                if o != Ordering::Equal {
                    return o;
                }
            }
            xs.len().cmp(&ys.len())
        }
    }
}

/// `a` is a later version than `b`.
pub fn newer(a: &str, b: &str) -> bool {
    compare(a, b) == Ordering::Greater
}

// ---- The manifest ----------------------------------------------------------------

/// A downloadable file and its SHA-256.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asset {
    pub url: String,
    pub sha256: String,
}

/// One download of a release, as `latest.json` lists it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseFile {
    /// `<os>-<arch>`, as [`target_key`] spells it.
    pub platform: String,
    /// `archive` (the bare app) or an installer: `nsis`, `dmg`, `appimage`, `deb`.
    pub kind: String,
    /// The file's name in the release.
    #[serde(default)]
    pub file: String,
    pub url: String,
    pub sha256: String,
    /// Bytes.
    #[serde(default)]
    pub size: u64,
}

/// The manifest schema this build reads. It changes only when older apps
/// could not use a manifest any more; they then refuse it plainly.
pub const MANIFEST_SCHEMA: u32 = 2;

/// `latest.json` (update manifest).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Manifest {
    pub schema: u32,
    pub version: String,
    #[serde(default)]
    pub notes: String,
    /// When the release was published (RFC 3339), for the update delay.
    #[serde(default, rename = "published")]
    pub date: Option<String>,
    #[serde(default)]
    pub downloads: Vec<ReleaseFile>,
}

impl Manifest {
    pub fn parse(text: &str) -> Result<Self> {
        let m: Manifest = serde_json::from_str(text.trim_start_matches('\u{feff}')).context("latest.json")?;
        if m.schema != MANIFEST_SCHEMA {
            bail!("latest.json: manifest schema {} (this Cosmo reads {MANIFEST_SCHEMA})", m.schema);
        }
        if m.version.trim().is_empty() {
            bail!("latest.json: no version");
        }
        Ok(m)
    }

    /// The download of `kind` for `platform`.
    pub fn asset(&self, platform: &str, kind: &str) -> Option<Asset> {
        self.downloads.iter().find(|d| d.platform == platform && d.kind == kind).map(|d| Asset { url: d.url.clone(), sha256: d.sha256.clone() })
    }
}

/// The target key of this machine (`windows-x86_64`, `macos-aarch64`, …).
pub fn target_key() -> String {
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    };
    format!("{os}-{}", std::env::consts::ARCH)
}

/// A release from GitHub's API (the fields the preview channel needs).
#[derive(Clone, Debug, Deserialize)]
pub struct GhRelease {
    pub tag_name: String,
    #[serde(default)]
    pub draft: bool,
    #[serde(default)]
    pub prerelease: bool,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub html_url: String,
    #[serde(default)]
    pub assets: Vec<GhAsset>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct GhAsset {
    pub name: String,
    pub browser_download_url: String,
}

/// Seconds since 1970 of an RFC 3339 time (`2026-12-09T10:00:00Z`).
pub fn parse_time(s: &str) -> Option<i64> {
    s.trim().parse::<jiff::Timestamp>().ok().map(|t| t.as_second())
}

/// A day in the user's time zone (`2026-12-09`).
pub fn day(secs: i64) -> String {
    jiff::Timestamp::from_second(secs).map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).date().to_string()).unwrap_or_default()
}

// ---- Network ---------------------------------------------------------------------

/// Network access: the real one ([`Http`]) or a test double.
pub trait Fetch: Send + Sync {
    fn text(&self, url: &str) -> Result<String>;
    /// Download to a file (written whole or not at all).
    fn to_file(&self, url: &str, dest: &Path) -> Result<()>;
}

/// HTTPS through ureq (GitHub needs a User-Agent).
pub struct Http;

const USER_AGENT: &str = concat!("cosmo-desktop/", env!("CARGO_PKG_VERSION"));

impl Http {
    fn agent() -> ureq::AgentBuilder {
        ureq::AgentBuilder::new().timeout_connect(std::time::Duration::from_secs(30)).user_agent(USER_AGENT)
    }
}

impl Fetch for Http {
    fn text(&self, url: &str) -> Result<String> {
        let resp = Self::agent().timeout(std::time::Duration::from_secs(30)).build().get(url).set("Accept", "application/json, */*").call().map_err(|e| anyhow!("{url}: {e}"))?;
        resp.into_string().map_err(|e| anyhow!("{url}: {e}"))
    }

    /// A download may take as long as it needs while data keeps coming;
    /// only a minute without any (each read or write) ends it. A cap on
    /// the whole request would fail every large file on a slow link.
    fn to_file(&self, url: &str, dest: &Path) -> Result<()> {
        let stall = std::time::Duration::from_secs(60);
        let resp = Self::agent().timeout_read(stall).timeout_write(stall).build().get(url).call().map_err(|e| anyhow!("{url}: {e}"))?;
        // Beside an AppImage this is `<file>.part`, one of the [`LEFTOVERS`].
        let part = dest.with_extension("part");
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let written = (|| -> Result<()> {
            let mut file = std::fs::File::create(&part).with_context(|| part.display().to_string())?;
            std::io::copy(&mut resp.into_reader(), &mut file).with_context(|| format!("downloading {url}"))?;
            file.sync_all().with_context(|| part.display().to_string())?;
            drop(file);
            rename_patiently(&part, dest).with_context(|| dest.display().to_string())
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&part);
        }
        written
    }
}

// ---- The manifest's signature ----------------------------------------------------

/// `packaging/update-key.pub`: the keys a release's manifest must be
/// signed with. One Ed25519 public key per line (64 hex digits), any text
/// after it a note, `#` lines comments; only comments: no key. The release
/// signs with `packaging/update-sign` (`cosmo-update-sign sign`).
const BUILT_IN_KEYS: &str = include_str!("../../../packaging/update-key.pub");

/// The signature beside `latest.json`: a line of 128 hex digits, an Ed25519
/// signature of the manifest's exact bytes (any line that verifies will do;
/// `#` lines are comments).
pub const SIGNATURE_FILE: &str = "latest.json.sig";

/// The public keys a manifest's signature is checked with. None: nothing
/// is checked. Several (a key being replaced): any one of them will do.
#[derive(Clone, Debug, Default)]
pub struct UpdateKeys(Vec<ed25519_dalek::VerifyingKey>);

impl UpdateKeys {
    /// This build's keys. A line that is not a key is an error (every
    /// update is then refused), never skipped: skipping could leave no key
    /// and so no check at all.
    pub fn built_in() -> Result<Self> {
        Self::parse(BUILT_IN_KEYS).context("the update key built into this Cosmo (packaging/update-key.pub)")
    }

    pub fn parse(text: &str) -> Result<Self> {
        let mut keys = Vec::new();
        for (line, word) in key_lines(text) {
            let key = unhex::<32>(word).and_then(|b| ed25519_dalek::VerifyingKey::from_bytes(&b).ok()).filter(|k| !k.is_weak());
            keys.push(key.ok_or_else(|| anyhow!("line {line}: not an Ed25519 public key (64 hex digits)"))?);
        }
        Ok(Self(keys))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// `signature` (the text of `latest.json.sig`) holds a signature of
    /// `manifest` (`latest.json`'s bytes as read) by one of these keys.
    pub fn verify(&self, manifest: &[u8], signature: &str) -> Result<()> {
        let signatures: Vec<ed25519_dalek::Signature> = key_lines(signature).filter_map(|(_, word)| unhex::<64>(word)).map(|b| ed25519_dalek::Signature::from_bytes(&b)).collect();
        if signatures.is_empty() {
            bail!("{SIGNATURE_FILE} holds no signature");
        }
        if !self.0.iter().any(|k| signatures.iter().any(|s| k.verify_strict(manifest, s).is_ok())) {
            bail!("its manifest is not signed with Cosmo's update key");
        }
        Ok(())
    }
}

/// The first word of each line of a key or signature file that is
/// neither blank nor a `#` comment, with its line number.
fn key_lines(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.trim_start_matches('\u{feff}').lines().enumerate().filter_map(|(n, line)| {
        let line = line.trim();
        (!line.is_empty() && !line.starts_with('#')).then(|| (n + 1, line.split_whitespace().next().unwrap_or_default()))
    })
}

/// Exactly `N` bytes of hex (either case).
fn unhex<const N: usize>(s: &str) -> Option<[u8; N]> {
    let s = s.as_bytes();
    if s.len() != N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    for (byte, pair) in out.iter_mut().zip(s.chunks(2)) {
        let digit = |c: u8| (c as char).to_digit(16);
        *byte = (digit(pair[0])? * 16 + digit(pair[1])?) as u8;
    }
    Some(out)
}

/// An update refused for its signature (missing, unreadable or wrong). The
/// app says so even after a background check.
#[derive(Debug)]
pub struct Refused(pub String);

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Refused {}

/// The release of `version` is signed: `manifest` is `latest.json` as read,
/// `signature` the URL of the `latest.json.sig` beside it (`None`: the
/// release has none). Nothing to check without keys.
fn check_signature(fetch: &dyn Fetch, keys: &UpdateKeys, version: &str, manifest: &str, signature: Option<&str>) -> Result<()> {
    if keys.is_empty() {
        return Ok(());
    }
    let refused = |why: String| anyhow::Error::new(Refused(format!("the update to Cosmo {version} was refused: {why}")));
    let url = signature.ok_or_else(|| refused(format!("its release has no signature ({SIGNATURE_FILE})")))?;
    let text = fetch.text(url).map_err(|e| refused(format!("its signature ({SIGNATURE_FILE}) could not be read: {e:#}")))?;
    keys.verify(manifest.as_bytes(), &text).map_err(|e| refused(format!("{e:#}")))
}

// ---- Checking --------------------------------------------------------------------

/// A newer release for this machine.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offer {
    pub version: String,
    pub notes: String,
    /// Published (seconds since 1970), when known.
    pub date: Option<i64>,
    /// The release's page (for a `.deb`, or to read more).
    pub page: String,
    pub manifest: Manifest,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    UpToDate,
    Available(Offer),
    /// Newer, but younger than the update delay (delayed update):
    /// offered from `until` (seconds since 1970).
    Held { offer: Offer, until: i64 },
}

/// Background checks: every hour after one that worked.
pub const CHECK_EVERY: i64 = 60 * 60;
/// The longest wait after checks that failed.
pub const RETRY_MAX: i64 = 30 * 60;

/// Seconds until the next background check after `fails` failed ones in a
/// row. A failure is retried within a minute, then less and less often (2,
/// 4, 8, 16, at most 30 minutes): the first check, a little after the app
/// opens, often runs before the network is up (a computer that has just
/// started or woken), and an update must not wait half an hour for it.
pub fn next_check_in(fails: u32) -> i64 {
    match fails {
        0 => CHECK_EVERY,
        n => (60i64 << (n - 1).min(6)).min(RETRY_MAX),
    }
}

/// The newest release of the channel, if it is newer than `current` (and
/// signed, when this build has an update key), with the delay applied
/// (`now` in seconds since 1970).
pub fn check(fetch: &dyn Fetch, current: &str, prefs: &UpdatePrefs, now: i64) -> Result<Outcome> {
    check_with(fetch, current, prefs, now, &UpdateKeys::built_in()?)
}

/// [`check`] with these update keys.
pub fn check_with(fetch: &dyn Fetch, current: &str, prefs: &UpdatePrefs, now: i64, keys: &UpdateKeys) -> Result<Outcome> {
    // The offer, the manifest's text as read, and where its signature is.
    let (offer, text, signature) = match prefs.channel {
        Channel::Stable => {
            let base = releases_url();
            let text = fetch.text(&format!("{base}/latest/download/latest.json"))?;
            let m = Manifest::parse(&text)?;
            let page = format!("{base}/tag/v{}", m.version.trim_start_matches('v'));
            let offer = Offer { version: m.version.clone(), notes: m.notes.clone(), date: m.date.as_deref().and_then(parse_time), page, manifest: m };
            (offer, text, Some(format!("{base}/latest/download/{SIGNATURE_FILE}")))
        }
        Channel::Preview => {
            let list: Vec<GhRelease> = serde_json::from_str(&fetch.text(&format!("{}/releases?per_page=30", api_url()))?).context("releases")?;
            let Some((r, url)) = newest_release(&list) else { return Ok(Outcome::UpToDate) };
            let text = fetch.text(&url)?;
            let m = Manifest::parse(&text)?;
            let notes = if m.notes.trim().is_empty() || m.notes == format!("Cosmo {}", m.version) { r.body.clone().unwrap_or_default() } else { m.notes.clone() };
            let date = m.date.as_deref().and_then(parse_time).or_else(|| r.published_at.as_deref().and_then(parse_time));
            let signature = r.assets.iter().find(|a| a.name == SIGNATURE_FILE).map(|a| a.browser_download_url.clone());
            (Offer { version: m.version.clone(), notes, date, page: r.html_url.clone(), manifest: m }, text, signature)
        }
    };
    if !newer(&offer.version, current) {
        return Ok(Outcome::UpToDate);
    }
    // What is offered (held by the delay or not) must be signed.
    check_signature(fetch, keys, &offer.version, &text, signature.as_deref())?;
    Ok(apply_delay(offer, prefs, now))
}

/// The newest published release that carries a manifest, and the
/// manifest's URL.
pub fn newest_release(list: &[GhRelease]) -> Option<(&GhRelease, String)> {
    list.iter()
        .filter(|r| !r.draft)
        .filter_map(|r| r.assets.iter().find(|a| a.name == "latest.json").map(|a| (r, a.browser_download_url.clone())))
        .max_by(|(a, _), (b, _)| compare(&a.tag_name, &b.tag_name))
}

/// Update delay: a release younger than the delay is held (an
/// unknown date holds it too: the delay exists to avoid unvetted releases),
/// unless the user skipped the delay for this version.
pub fn apply_delay(offer: Offer, prefs: &UpdatePrefs, now: i64) -> Outcome {
    let delay = prefs.delay_secs();
    if delay == 0 || prefs.skip_delay_for.as_deref() == Some(offer.version.as_str()) {
        return Outcome::Available(offer);
    }
    match offer.date {
        Some(d) if d + delay <= now => Outcome::Available(offer),
        Some(d) => Outcome::Held { until: d + delay, offer },
        None => Outcome::Held { until: now + delay, offer },
    }
}

// ---- How this copy is installed --------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Install {
    /// Windows, installed by the NSIS setup (its `uninstall.exe` is beside
    /// the program): the tarball's files replace the install's in place;
    /// the uninstaller and its entry in Installed Apps stay (the entry's
    /// version is brought up to date).
    WindowsInstaller { dir: PathBuf },
    /// macOS `Cosmo.app`: the tarball's bundle replaces it.
    MacBundle { app: PathBuf },
    /// Linux AppImage (`$APPIMAGE`): the new AppImage replaces the file.
    AppImage { file: PathBuf },
    /// The tarball's `cosmo/` folder (Windows or Linux): its files are
    /// replaced (Windows) or the folder swapped whole (Linux).
    Folder { dir: PathBuf },
    /// A system package (`.deb` under `/usr`), a copy that can't be
    /// written to, or anything else: Cosmo only says a version is out
    /// (never asks for root).
    Manual,
}

/// What is on disk around the program, for [`detect_install`].
#[derive(Clone, Debug, Default)]
pub struct Surroundings {
    pub exe: PathBuf,
    /// `$APPIMAGE` (set by the AppImage runtime).
    pub appimage: Option<PathBuf>,
    /// `uninstall.exe` is beside the program.
    pub uninstaller: bool,
    /// The tarball's notices are beside the program (a release folder, not
    /// cargo's `target/`).
    pub notices: bool,
}

impl Surroundings {
    /// This process's.
    pub fn here() -> Self {
        let exe = std::env::current_exe().ok().map(|p| p.canonicalize().unwrap_or(p)).unwrap_or_default();
        let exe = PathBuf::from(exe.to_string_lossy().trim_start_matches(r"\\?\"));
        let dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();
        Self {
            appimage: appimage_of(&exe, std::env::var_os("APPDIR").map(PathBuf::from), std::env::var_os("APPIMAGE").map(PathBuf::from)),
            uninstaller: dir.join("uninstall.exe").is_file(),
            notices: dir.join("THIRD_PARTY_NOTICES.md").is_file(),
            exe,
        }
    }
}

/// `$APPIMAGE`, only when this program runs from inside the AppImage's own
/// mount (`$APPDIR`, set by the same runtime). Anything started from an
/// AppImage inherits both variables, and anyone can set them: the updater
/// must never replace a file just because an environment names it.
fn appimage_of(exe: &Path, appdir: Option<PathBuf>, appimage: Option<PathBuf>) -> Option<PathBuf> {
    let appdir = appdir.filter(|d| d.is_absolute())?;
    let appdir = appdir.canonicalize().unwrap_or(appdir);
    if !exe.starts_with(&appdir) {
        return None;
    }
    appimage.filter(|p| p.is_absolute() && p.is_file())
}

pub fn detect_install(s: &Surroundings, os: &str) -> Install {
    let dir = s.exe.parent().map(Path::to_path_buf).unwrap_or_default();
    match os {
        "windows" if s.uninstaller => Install::WindowsInstaller { dir },
        "macos" => {
            // Cosmo.app/Contents/MacOS/cosmo-desktop
            let bundle = dir.parent().and_then(Path::parent);
            match bundle {
                // Opened from the disk image, or moved by Gatekeeper to a
                // read-only place (App Translocation, a quarantined app
                // opened where it was downloaded): nothing to replace.
                Some(b) if b.starts_with("/Volumes") || b.components().any(|c| c.as_os_str() == "AppTranslocation") => Install::Manual,
                Some(b) if b.extension().is_some_and(|e| e == "app") => Install::MacBundle { app: b.to_path_buf() },
                _ => Install::Manual,
            }
        }
        "linux" if s.appimage.is_some() => Install::AppImage { file: s.appimage.clone().unwrap_or_default() },
        "linux" if dir.starts_with("/usr") || dir.starts_with("/opt") => Install::Manual,
        "windows" | "linux" if s.notices => Install::Folder { dir },
        _ => Install::Manual,
    }
}

impl Install {
    /// The folder, bundle or file an update replaces.
    pub fn root(&self) -> Option<&Path> {
        match self {
            Install::WindowsInstaller { dir } | Install::Folder { dir } => Some(dir),
            Install::MacBundle { app } => Some(app),
            Install::AppImage { file } => Some(file),
            Install::Manual => None,
        }
    }

    /// An install this user can't write beside (a bundle in a folder
    /// owned by another account, say) is only told about updates.
    pub fn writable(self) -> Install {
        let Some(root) = self.root() else { return self };
        let mut probe = beside(root, &format!(".probe-{}", std::process::id()));
        // Windows replaces files inside the install folder itself; the
        // others put the new copy beside it.
        if matches!(self, Install::WindowsInstaller { .. }) || (matches!(self, Install::Folder { .. }) && cfg!(windows)) {
            probe = root.join(format!(".cosmo-probe-{}", std::process::id()));
        }
        match std::fs::File::create(&probe) {
            Ok(_) => {
                let _ = std::fs::remove_file(&probe);
                self
            }
            Err(_) => Install::Manual,
        }
    }
}

/// This machine's OS name as in the target keys.
pub fn os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

/// What to download for an install.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Download {
    /// The tarball (folder or bundle; on Windows also for an NSIS install).
    Archive(Asset),
    AppImage(Asset),
    /// Nothing this copy can apply: open the release page.
    Manual,
}

/// Asset choice: the file this kind of install updates from. The NSIS
/// setup is never run by the app (an installer run unattended after the
/// app exits has nothing to report a failure to); an NSIS install takes
/// the tarball's files like a plain folder.
pub fn choose(manifest: &Manifest, target: &str, install: &Install) -> Download {
    let pick = |kind: &str| manifest.asset(target, kind);
    let found = match install {
        Install::AppImage { .. } => pick("appimage").map(Download::AppImage),
        Install::WindowsInstaller { .. } | Install::MacBundle { .. } | Install::Folder { .. } => pick("archive").map(Download::Archive),
        Install::Manual => None,
    };
    found.unwrap_or(Download::Manual)
}

// ---- Checksums -------------------------------------------------------------------

pub fn sha256_hex(bytes: &[u8]) -> String {
    sha2::Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_file(path: &Path) -> Result<String> {
    let mut f = std::fs::File::open(path).with_context(|| path.display().to_string())?;
    let mut h = sha2::Sha256::new();
    std::io::copy(&mut f, &mut h)?;
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// The file's SHA-256 is the expected one ("the download is damaged").
pub fn verify(path: &Path, expected: &str) -> Result<()> {
    let got = sha256_file(path)?;
    if !got.eq_ignore_ascii_case(expected.trim()) {
        bail!("the download is damaged (checksum mismatch)");
    }
    Ok(())
}

// ---- Staging ---------------------------------------------------------------------

/// A downloaded, checked update waiting to be put in place
/// (`<config>/updates/ready.json`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ready {
    pub version: String,
    pub step: Step,
}

/// How a staged update goes in. (Versions before 0.1.2 also wrote an
/// `installer` step, the NSIS setup: such a `ready.json` no longer reads,
/// so it is dropped and the update downloaded again.)
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Step {
    /// Put `staged` (a folder, bundle or AppImage) in place of `install`.
    Replace { install: PathBuf, staged: PathBuf },
}

/// `<config>/updates`.
pub fn updates_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("updates")
}

fn ready_file(config_dir: &Path) -> PathBuf {
    updates_dir(config_dir).join("ready.json")
}

/// The staged update, if it is still there, whole and newer than `current`.
pub fn ready(config_dir: &Path, current: &str) -> Option<Ready> {
    let r: Ready = serde_json::from_str(&std::fs::read_to_string(ready_file(config_dir)).ok()?).ok()?;
    let Step::Replace { staged, .. } = &r.step;
    let whole = if staged.is_dir() { missing(staged).is_none() } else { staged.is_file() };
    (whole && newer(&r.version, current)).then_some(r)
}

pub fn forget_ready(config_dir: &Path) {
    let _ = std::fs::remove_file(ready_file(config_dir));
}

/// `<path><suffix>` beside it (`beside`).
pub fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

/// What an update leaves beside an install: the copy being unpacked
/// (`.download`), the staged one (`.new`), an AppImage download cut off
/// (`.part`) and, on macOS and Linux, the version it replaced (`.old`,
/// removed at the next start).
pub const LEFTOVERS: [&str; 4] = [".download", ".new", ".part", ".old"];

/// Remove what an earlier update left beside `root` (`keep_staged`: a
/// staged update still waits).
pub fn clean_beside(root: &Path, keep_staged: bool) {
    for suffix in LEFTOVERS {
        if keep_staged && suffix == ".new" {
            continue;
        }
        remove_any(&beside(root, suffix));
    }
}

fn remove_any(path: &Path) {
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => {
            let _ = std::fs::remove_dir_all(path);
        }
        Ok(_) => {
            let _ = std::fs::remove_file(path);
        }
        Err(_) => {}
    }
}

/// The folder or bundle name inside a release tarball.
fn packed(install: &Install) -> &'static str {
    match install {
        Install::MacBundle { .. } => "Cosmo.app",
        _ => "cosmo",
    }
}

/// The programs a staged copy must have; the first missing one, if any.
/// A folder holds the app and the CLI beside it; a bundle, both in
/// `Contents/MacOS` and its `Info.plist`.
fn missing(staged: &Path) -> Option<PathBuf> {
    let bundle = staged.extension().is_some_and(|e| e == "app") || staged.join("Contents").is_dir();
    let exe = if bundle || !cfg!(windows) { "" } else { ".exe" };
    let need: Vec<PathBuf> = if bundle {
        ["Contents/Info.plist", "Contents/MacOS/cosmo-desktop", "Contents/MacOS/cosmo"].iter().map(PathBuf::from).collect()
    } else {
        vec![PathBuf::from(format!("cosmo-desktop{exe}")), PathBuf::from(format!("cosmo{exe}"))]
    };
    need.into_iter().find(|p| !std::fs::metadata(staged.join(p)).is_ok_and(|m| m.is_file() && m.len() > 0))
}

/// Unpack a `.tar.gz` into `dest` (in-process: no system `tar`, whose
/// Windows copy may be missing or shadowed by Git's on the PATH).
fn unpack(tarball: &Path, dest: &Path) -> Result<()> {
    let file = std::fs::File::open(tarball).with_context(|| tarball.display().to_string())?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(std::io::BufReader::new(file)));
    archive.set_preserve_permissions(true);
    archive.set_overwrite(true);
    // `unpack` refuses entries that would land outside `dest`.
    archive.unpack(dest).context("unpacking the update")
}

/// macOS: the bundle's signature holds (an unsigned or damaged app would
/// not open on Apple Silicon, leaving no Cosmo to fix it with). When the
/// running copy (`installed`) is signed by a Developer ID team, the new
/// one must be signed by that same team: any valid signature is not
/// enough, or a swapped download signed by someone else would go in.
/// Unsigned and ad-hoc signed builds (from source) only check integrity.
#[cfg(target_os = "macos")]
fn check_bundle(app: &Path, installed: &Path) -> Result<()> {
    if !app.extension().is_some_and(|e| e == "app") {
        return Ok(());
    }
    let mut verify = std::process::Command::new("/usr/bin/codesign");
    verify.args(["--verify", "--deep", "--strict"]);
    let team = signing_team(installed);
    if let Some(team) = &team {
        verify.arg("-R").arg(format!("=anchor apple generic and certificate leaf[subject.OU] = \"{team}\""));
    }
    let out = verify.arg(app).stdin(std::process::Stdio::null()).output().context("codesign")?;
    if !out.status.success() {
        let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
        match team {
            Some(team) => bail!("the downloaded Cosmo.app is not intact or not signed by this app's developer ({team}): {why}"),
            None => bail!("the downloaded Cosmo.app is not intact: {why}"),
        }
    }
    Ok(())
}

/// The Developer ID team that signed `app` (`codesign -dv`'s
/// `TeamIdentifier`); `None` for an unsigned or ad-hoc signed bundle.
#[cfg(target_os = "macos")]
fn signing_team(app: &Path) -> Option<String> {
    let out = std::process::Command::new("/usr/bin/codesign").arg("-dv").arg(app).stdin(std::process::Stdio::null()).output().ok()?;
    // `codesign -d` reports on standard error.
    team_identifier(&String::from_utf8_lossy(&out.stderr))
}

/// `TeamIdentifier=…` from `codesign -dv` output (`not set` for ad-hoc).
#[cfg(any(target_os = "macos", test))]
fn team_identifier(text: &str) -> Option<String> {
    let team = text.lines().find_map(|l| l.trim().strip_prefix("TeamIdentifier="))?.trim();
    (!team.is_empty() && team.chars().all(|c| c.is_ascii_alphanumeric())).then(|| team.to_string())
}

#[cfg(not(target_os = "macos"))]
fn check_bundle(_: &Path, _: &Path) -> Result<()> {
    Ok(())
}

/// Download the update for this install, check its SHA-256 and stage it
/// beside the install (`<install>.new`); records `ready.json`. `Ok(None)`:
/// nothing this install can apply.
pub fn stage(fetch: &dyn Fetch, offer: &Offer, install: &Install, target: &str, config_dir: &Path) -> Result<Option<Ready>> {
    let dir = updates_dir(config_dir);
    std::fs::create_dir_all(&dir).with_context(|| dir.display().to_string())?;
    let step = match (choose(&offer.manifest, target, install), install) {
        (Download::AppImage(a), Install::AppImage { file }) => {
            let staged = beside(file, ".new");
            fetch.to_file(&a.url, &staged)?;
            if let Err(e) = verify(&staged, &a.sha256) {
                let _ = std::fs::remove_file(&staged);
                return Err(e);
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755)).with_context(|| staged.display().to_string())?;
            }
            Step::Replace { install: file.clone(), staged }
        }
        (Download::Archive(a), Install::MacBundle { app: root } | Install::Folder { dir: root } | Install::WindowsInstaller { dir: root }) => {
            let tarball = dir.join(format!("cosmo-{}.tar.gz", offer.version));
            fetch.to_file(&a.url, &tarball)?;
            if let Err(e) = verify(&tarball, &a.sha256) {
                let _ = std::fs::remove_file(&tarball);
                return Err(e);
            }
            let work = beside(root, ".download");
            remove_any(&work);
            std::fs::create_dir_all(&work).with_context(|| work.display().to_string())?;
            let unpacked = unpack(&tarball, &work).map(|_| work.join(packed(install)));
            let _ = std::fs::remove_file(&tarball);
            let checked = unpacked.and_then(|u| {
                if let Some(p) = missing(&u) {
                    bail!("the download has no {}", p.display());
                }
                check_bundle(&u, root)?;
                Ok(u)
            });
            let unpacked = match checked {
                Ok(u) => u,
                Err(e) => {
                    remove_any(&work);
                    return Err(e);
                }
            };
            let staged = beside(root, ".new");
            remove_any(&staged);
            std::fs::rename(&unpacked, &staged).with_context(|| staged.display().to_string())?;
            remove_any(&work);
            Step::Replace { install: root.clone(), staged }
        }
        _ => return Ok(None),
    };
    let ready = Ready { version: offer.version.clone(), step };
    std::fs::write(ready_file(config_dir), serde_json::to_string_pretty(&ready)?)?;
    Ok(Some(ready))
}

// ---- Putting it in place ---------------------------------------------------------

/// `<config>/updates/applying.json`: the version the last run put in
/// place (or tried to). The next start reads it ([`take_applied`]).
fn applying_file(config_dir: &Path) -> PathBuf {
    updates_dir(config_dir).join("applying.json")
}

/// Why the last run could not put the update in place.
pub fn apply_error_file(config_dir: &Path) -> PathBuf {
    updates_dir(config_dir).join("apply-error.txt")
}

#[derive(Serialize, Deserialize)]
struct Applying {
    version: String,
}

/// What became of the update the previous run put in place.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Applied {
    pub version: String,
    /// This program is that version (or a later one).
    pub ok: bool,
    /// What went wrong (empty when nothing was reported).
    pub error: String,
}

/// Note, for the next start, that `version` was put in place (`error`:
/// it was not, and why).
pub fn note_applied(config_dir: &Path, version: &str, error: Option<&str>) {
    let _ = std::fs::create_dir_all(updates_dir(config_dir));
    if let Ok(text) = serde_json::to_string(&Applying { version: version.into() }) {
        let _ = std::fs::write(applying_file(config_dir), text);
    }
    match error {
        Some(e) => {
            let _ = std::fs::write(apply_error_file(config_dir), e);
        }
        None => {
            let _ = std::fs::remove_file(apply_error_file(config_dir));
        }
    }
}

/// Read and forget the record of the update the previous run put in place
/// (`current`: this program's version). A program still older than that
/// version means the files were not replaced.
pub fn take_applied(config_dir: &Path, current: &str) -> Option<Applied> {
    let text = std::fs::read_to_string(applying_file(config_dir)).ok();
    let error = std::fs::read_to_string(apply_error_file(config_dir)).map(|e| e.trim().to_string()).unwrap_or_default();
    let _ = std::fs::remove_file(applying_file(config_dir));
    let _ = std::fs::remove_file(apply_error_file(config_dir));
    let a: Applying = serde_json::from_str(&text?).ok()?;
    Some(Applied { ok: !newer(&a.version, current), version: a.version, error })
}

/// The ending of a file set aside on Windows because a program still ran
/// from it (Windows renames a running program but does not replace or
/// delete it): `cosmo.exe.<n>.replaced`.
pub const SET_ASIDE: &str = ".replaced";

/// Remove the files set aside in `dir` once nothing runs from them (a
/// file still in use stays for the next start).
pub fn sweep_set_aside(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        if e.file_name().to_string_lossy().ends_with(SET_ASIDE) {
            remove_any(&e.path());
        }
    }
}

/// A rename, tried again for a few seconds: on Windows a virus scanner
/// or the search indexer holds a file it has just seen for a moment.
fn rename_patiently(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut tries = 0;
    loop {
        match std::fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) if tries < 15 && cfg!(windows) && e.kind() != std::io::ErrorKind::NotFound => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
            Err(e) => return Err(e),
        }
    }
}

/// Put a staged update in place now, from the running app: only renames,
/// each undone if a later one fails, so the install is either the new
/// version or still the old one, never half of each.
///
/// - Windows: each file of the new copy replaces the install's, the app's
///   program last. A file in the way is renamed aside first
///   ([`SET_ASIDE`], swept at a later start): Windows lets a running
///   program (this app, an agent's `cosmo` command) be renamed, not
///   replaced. Files only the install has (the NSIS uninstaller) stay.
/// - macOS and Linux: the install is renamed to `<install>.old` and the
///   new copy takes its name (the running program keeps its open files);
///   an AppImage is replaced in one rename.
///
/// Then the record goes ([`forget_ready`]) and, for an NSIS install, the
/// version in Installed Apps follows.
pub fn apply(ready: &Ready, config_dir: &Path) -> Result<()> {
    let Step::Replace { install, staged } = &ready.step;
    if !staged.exists() {
        bail!("the downloaded update is gone ({})", staged.display());
    }
    if staged.is_dir()
        && let Some(p) = missing(staged)
    {
        bail!("the downloaded update is incomplete (no {})", p.display());
    }
    if staged.is_file() {
        rename_patiently(staged, install).with_context(|| format!("replacing {}", install.display()))?;
    } else if cfg!(windows) {
        replace_files(install, staged)?;
    } else {
        swap(install, staged)?;
    }
    forget_ready(config_dir);
    #[cfg(windows)]
    windows::set_installed_version(install, &ready.version);
    Ok(())
}

/// macOS and Linux: `install` becomes `<install>.old`, `staged` takes its
/// place (back as it was if that fails).
fn swap(install: &Path, staged: &Path) -> Result<()> {
    let old = beside(install, ".old");
    remove_any(&old);
    std::fs::rename(install, &old).with_context(|| format!("moving {} aside", install.display()))?;
    if let Err(e) = std::fs::rename(staged, install) {
        let back = std::fs::rename(&old, install);
        return Err(anyhow!(e)).with_context(|| match back {
            Ok(()) => format!("putting the new version in place of {}", install.display()),
            Err(b) => format!("putting the new version in place of {} (and the old one could not go back: {b}; it is at {})", install.display(), old.display()),
        });
    }
    Ok(())
}

/// Windows: replace the install's files with the staged copy's, one
/// rename at a time, each undone if a later step fails.
fn replace_files(install: &Path, staged: &Path) -> Result<()> {
    let mut names: Vec<std::ffi::OsString> = std::fs::read_dir(staged).with_context(|| staged.display().to_string())?.flatten().map(|e| e.file_name()).collect();
    // The app's own program last: a failure on the way leaves it as it was.
    names.sort_by_key(|n| (n.to_string_lossy().eq_ignore_ascii_case("cosmo-desktop.exe"), n.clone()));
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    // (where the new file went, where the old one was put aside, where the new one came from)
    let mut done: Vec<(PathBuf, Option<PathBuf>, PathBuf)> = Vec::new();
    let undo = |done: &mut Vec<(PathBuf, Option<PathBuf>, PathBuf)>| {
        for (dest, aside, from) in done.drain(..).rev() {
            let _ = rename_patiently(&dest, &from);
            if let Some(a) = aside {
                let _ = rename_patiently(&a, &dest);
            }
        }
    };
    for name in names {
        let (from, dest) = (staged.join(&name), install.join(&name));
        let aside = if std::fs::symlink_metadata(&dest).is_ok() {
            let mut a = name.clone();
            a.push(format!(".{stamp}{SET_ASIDE}"));
            let a = install.join(a);
            if let Err(e) = rename_patiently(&dest, &a) {
                undo(&mut done);
                return Err(anyhow!(e)).with_context(|| format!("{} is in use", dest.display()));
            }
            Some(a)
        } else {
            None
        };
        if let Err(e) = rename_patiently(&from, &dest) {
            if let Some(a) = &aside {
                let _ = rename_patiently(a, &dest);
            }
            undo(&mut done);
            return Err(anyhow!(e)).with_context(|| format!("putting the new {} in place", dest.display()));
        }
        done.push((dest, aside, from));
    }
    remove_any(staged);
    // What nothing runs from goes now; the rest at a later start.
    for (_, aside, _) in done {
        if let Some(a) = aside {
            remove_any(&a);
        }
    }
    Ok(())
}

#[cfg(windows)]
mod windows {
    use std::path::Path;
    use std::process::{Command, Stdio};

    const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Cosmo";

    fn reg() -> Command {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let exe = std::env::var_os("SystemRoot").map(|r| Path::new(&r).join(r"System32\reg.exe")).unwrap_or_else(|| "reg.exe".into());
        let mut cmd = Command::new(exe);
        cmd.stdin(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW);
        cmd
    }

    /// The NSIS setup's entry in Installed Apps shows `version`, when that
    /// entry is this install's (its uninstaller is the one in `dir`).
    pub fn set_installed_version(dir: &Path, version: &str) {
        if !dir.join("uninstall.exe").is_file() {
            return;
        }
        let Ok(out) = reg().args(["query", KEY, "/v", "UninstallString"]).output() else { return };
        let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
        let ours = dir.join("uninstall.exe").to_string_lossy().to_lowercase();
        if !out.status.success() || !text.contains(&ours) {
            return;
        }
        let set = reg().args(["add", KEY, "/v", "DisplayVersion", "/t", "REG_SZ", "/d", version, "/f"]).stdout(Stdio::null()).status();
        if !set.is_ok_and(|s| s.success()) {
            crate::store::log_warn("update: could not set the version shown in Installed Apps");
        }
    }
}

// ---- Opening the app again -------------------------------------------------------

/// The environment variable a relaunched app finds the lock in: the file
/// the quitting app holds locked until it has exited.
pub const RELAUNCH_ENV: &str = "COSMO_UPDATE_RELAUNCH";

/// What opens the app again after an update: the program (the AppImage
/// itself for an AppImage).
pub fn relaunch_target(install: &Install, exe: &Path) -> PathBuf {
    match install {
        Install::AppImage { file } => file.clone(),
        _ => exe.to_path_buf(),
    }
}

/// Start `program` (the updated app) so it outlives this process and
/// waits for it to exit before it opens ([`wait_for_previous`]): this
/// process locks `<config>/updates/relaunch.lock` until it exits, and the
/// new one waits on that lock. No shell or script in between.
pub fn relaunch(program: &Path, config_dir: &Path) -> Result<()> {
    use std::process::{Command, Stdio};
    let lock = updates_dir(config_dir).join("relaunch.lock");
    std::fs::create_dir_all(updates_dir(config_dir))?;
    let held = std::fs::File::create(&lock).with_context(|| lock.display().to_string())?;
    held.lock().with_context(|| lock.display().to_string())?;
    // Held until this process exits; files are not inherited by children.
    std::mem::forget(held);
    let cwd = std::env::home_dir().filter(|h| h.is_dir()).unwrap_or_else(std::env::temp_dir);
    let make = || {
        let mut cmd = Command::new(program);
        cmd.env(RELAUNCH_ENV, &lock).current_dir(&cwd).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        make()
            .creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB)
            .spawn()
            .or_else(|_| make().creation_flags(CREATE_NEW_PROCESS_GROUP).spawn())
            .with_context(|| format!("opening {}", program.display()))?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        make().process_group(0).spawn().with_context(|| format!("opening {}", program.display()))?;
    }
    Ok(())
}

/// At start, before anything else: an app opened by [`relaunch`] waits
/// (up to a minute) until the one that opened it has exited, so they never
/// run side by side. The variable is not passed on to anything it starts.
pub fn wait_for_previous() {
    let Some(lock) = std::env::var_os(RELAUNCH_ENV) else { return };
    // SAFETY: called first thing in `main`, before any other thread runs.
    unsafe { std::env::remove_var(RELAUNCH_ENV) };
    wait_on(Path::new(&lock), std::time::Duration::from_secs(60));
}

/// Wait until nobody holds `lock` (or `limit` passes), then remove it.
fn wait_on(lock: &Path, limit: std::time::Duration) {
    let Ok(file) = std::fs::OpenOptions::new().read(true).write(true).open(lock) else { return };
    let until = std::time::Instant::now() + limit;
    while std::time::Instant::now() < until {
        match file.try_lock() {
            Ok(()) => break,
            Err(_) => std::thread::sleep(std::time::Duration::from_millis(100)),
        }
    }
    let _ = file.unlock();
    drop(file);
    let _ = std::fs::remove_file(lock);
}

// ---- Release notes (release_notes.rs) -------------------------------------

/// `<config>/release-notes.json`: the notes of the version an update
/// brings, shown once on the first start of that version.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReleaseNotes {
    pub version: String,
    pub notes: String,
    pub show_on_startup: bool,
}

fn notes_file(config_dir: &Path) -> PathBuf {
    config_dir.join("release-notes.json")
}

pub fn save_notes(config_dir: &Path, version: &str, notes: &str) {
    let n = ReleaseNotes { version: version.into(), notes: notes.into(), show_on_startup: true };
    let _ = std::fs::create_dir_all(config_dir);
    if let Ok(text) = serde_json::to_string_pretty(&n) {
        let _ = std::fs::write(notes_file(config_dir), text);
    }
}

pub fn load_notes(config_dir: &Path) -> Option<ReleaseNotes> {
    serde_json::from_str(&std::fs::read_to_string(notes_file(config_dir)).ok()?).ok()
}

/// The notes to show at start: this version's, not shown yet.
pub fn notes_on_startup(config_dir: &Path, current: &str) -> Option<ReleaseNotes> {
    load_notes(config_dir).filter(|n| n.show_on_startup && compare(&n.version, current) == Ordering::Equal && !n.notes.trim().is_empty())
}

/// Shown (or dismissed): not again at start.
pub fn notes_seen(config_dir: &Path) {
    if let Some(mut n) = load_notes(config_dir)
        && n.show_on_startup
    {
        n.show_on_startup = false;
        if let Ok(text) = serde_json::to_string_pretty(&n) {
            let _ = std::fs::write(notes_file(config_dir), text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn versions_compare_like_semver() {
        assert!(newer("0.2.0", "0.1.9"));
        assert!(newer("0.10.0", "0.9.0"));
        assert!(newer("v1.0.0", "0.99.99"));
        assert!(newer("0.2.0", "0.2.0-rc.1"));
        assert!(newer("0.2.0-rc.2", "0.2.0-rc.1"));
        assert!(newer("0.2.0-rc.10", "0.2.0-rc.9"));
        assert!(newer("0.2.0-rc.1", "0.2.0-beta.3"));
        assert!(newer("0.2.0-rc.1.1", "0.2.0-rc.1"));
        assert!(newer("0.2.0-alpha", "0.2.0-1"));
        assert!(!newer("0.2.0", "0.2.0"));
        assert!(!newer("0.2", "0.2.0"));
        assert!(!newer("0.1.0", "0.2.0-rc.1"));
        assert_eq!(compare("1.2.3+build", "1.2.3"), Ordering::Equal);
    }

    const MANIFEST: &str = r#"{
      "schema": 2, "version": "0.2.0", "notes": "What's new\n- Updates", "published": "2026-12-01T10:00:00Z",
      "downloads": [
        {"platform": "windows-x86_64", "kind": "archive", "file": "cosmo-windows-x86_64.tar.gz", "url": "https://x/cosmo-windows-x86_64.tar.gz", "sha256": "aa", "size": 10},
        {"platform": "windows-x86_64", "kind": "nsis", "url": "https://x/cosmo-windows-x64-setup.exe", "sha256": "bb"},
        {"platform": "linux-x86_64", "kind": "archive", "url": "https://x/cosmo-linux-x86_64.tar.gz", "sha256": "cc"},
        {"platform": "linux-x86_64", "kind": "appimage", "url": "https://x/cosmo-linux-x86_64.AppImage", "sha256": "dd"},
        {"platform": "linux-x86_64", "kind": "deb", "url": "https://x/cosmo-desktop_0.2.0_amd64.deb", "sha256": "ee"},
        {"platform": "macos-aarch64", "kind": "archive", "url": "https://x/cosmo-macos-aarch64.tar.gz", "sha256": "ff"}
      ]
    }"#;

    #[test]
    fn manifest_parses_and_checks_its_schema() {
        let m = Manifest::parse(MANIFEST).unwrap();
        assert_eq!(m.version, "0.2.0");
        assert_eq!(m.date.as_deref().and_then(parse_time), Some(parse_time("2026-12-01T10:00:00Z").unwrap()));
        assert_eq!(m.asset("windows-x86_64", "nsis").unwrap().sha256, "bb");
        assert_eq!(m.downloads[0].size, 10);
        assert_eq!(m.asset("macos-aarch64", "dmg"), None);
        // Fields that may be left out: notes, time, downloads.
        let bare = Manifest::parse(r#"{"schema":2,"version":"0.1.0"}"#).unwrap();
        assert!(bare.date.is_none() && bare.downloads.is_empty() && bare.notes.is_empty());
        assert!(Manifest::parse(r#"{"schema":2,"version":""}"#).is_err());
        // Another schema (an unversioned one included) is refused, not misread.
        assert!(Manifest::parse(r#"{"schema":3,"version":"9.0.0"}"#).unwrap_err().to_string().contains("schema 3"));
        assert!(Manifest::parse(r#"{"version":"0.2.0","targets":{}}"#).is_err());
        assert!(Manifest::parse("not json").is_err());
        assert!(target_key().contains('-'));
    }

    #[test]
    fn asset_follows_the_install() {
        let m = Manifest::parse(MANIFEST).unwrap();
        let p = PathBuf::from;
        // An NSIS install takes the tarball too: the setup is never run by the app.
        assert_eq!(choose(&m, "windows-x86_64", &Install::WindowsInstaller { dir: p("C:/x") }), Download::Archive(Asset { url: "https://x/cosmo-windows-x86_64.tar.gz".into(), sha256: "aa".into() }));
        assert_eq!(choose(&m, "windows-x86_64", &Install::Folder { dir: p("C:/x") }), Download::Archive(Asset { url: "https://x/cosmo-windows-x86_64.tar.gz".into(), sha256: "aa".into() }));
        assert!(matches!(choose(&m, "linux-x86_64", &Install::AppImage { file: p("/a") }), Download::AppImage(a) if a.sha256 == "dd"));
        assert_eq!(choose(&m, "linux-x86_64", &Install::Manual), Download::Manual);
        assert!(matches!(choose(&m, "macos-aarch64", &Install::MacBundle { app: p("/Applications/Cosmo.app") }), Download::Archive(a) if a.sha256 == "ff"));
        // No entry for this machine, or no installer of that kind.
        assert_eq!(choose(&m, "macos-x86_64", &Install::MacBundle { app: p("/A/Cosmo.app") }), Download::Manual);
        assert_eq!(choose(&m, "windows-aarch64", &Install::WindowsInstaller { dir: p("C:/x") }), Download::Manual);
    }

    #[test]
    fn install_kind_from_surroundings() {
        let s = |exe: &str, appimage: Option<&str>, uninstaller: bool, notices: bool| Surroundings { exe: PathBuf::from(exe), appimage: appimage.map(PathBuf::from), uninstaller, notices };
        assert!(matches!(detect_install(&s("C:/Users/u/AppData/Local/cosmo-desktop/cosmo-desktop.exe", None, true, true), "windows"), Install::WindowsInstaller { .. }));
        assert!(matches!(detect_install(&s("C:/tools/cosmo/cosmo-desktop.exe", None, false, true), "windows"), Install::Folder { .. }));
        // A build from source (cargo's target folder) has no notices.
        assert_eq!(detect_install(&s("C:/src/target/debug/cosmo-desktop.exe", None, false, false), "windows"), Install::Manual);
        assert_eq!(detect_install(&s("/Applications/Cosmo.app/Contents/MacOS/cosmo-desktop", None, false, false), "macos"), Install::MacBundle { app: PathBuf::from("/Applications/Cosmo.app") });
        assert_eq!(detect_install(&s("/tmp/.mount_x/usr/bin/cosmo-desktop", Some("/home/u/Cosmo.AppImage"), false, false), "linux"), Install::AppImage { file: PathBuf::from("/home/u/Cosmo.AppImage") });
        // `$APPIMAGE` counts only for a program inside `$APPDIR`.
        let dir = std::env::temp_dir().join(format!("cosmo-update-appimage-{}", std::process::id()));
        let (mount, file) = (dir.join("mount"), dir.join("Cosmo.AppImage"));
        std::fs::create_dir_all(mount.join("usr/bin")).unwrap();
        std::fs::write(&file, "x").unwrap();
        let (mount, file) = (mount.canonicalize().unwrap(), file.canonicalize().unwrap());
        let inside = mount.join("usr/bin/cosmo-desktop");
        assert_eq!(appimage_of(&inside, Some(mount.clone()), Some(file.clone())), Some(file.clone()));
        assert_eq!(appimage_of(Path::new("/usr/bin/cosmo-desktop"), Some(mount.clone()), Some(file.clone())), None, "inherited by another program");
        assert_eq!(appimage_of(&inside, None, Some(file.clone())), None, "no AppImage runtime");
        assert_eq!(appimage_of(&inside, Some(mount.clone()), Some(dir.join("gone"))), None);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(detect_install(&s("/usr/bin/cosmo-desktop", None, false, false), "linux"), Install::Manual);
        assert!(matches!(detect_install(&s("/home/u/.local/cosmo/cosmo-desktop", None, false, true), "linux"), Install::Folder { .. }));
        // Opened from the disk image or a translocated copy: nothing to replace.
        assert_eq!(detect_install(&s("/Volumes/Cosmo/Cosmo.app/Contents/MacOS/cosmo-desktop", None, false, false), "macos"), Install::Manual);
        assert_eq!(detect_install(&s("/private/var/folders/x/T/AppTranslocation/ABC/d/Cosmo.app/Contents/MacOS/cosmo-desktop", None, false, false), "macos"), Install::Manual);
    }

    #[test]
    fn the_signing_team_is_read_from_codesign() {
        let signed = "Executable=/Applications/Cosmo.app/Contents/MacOS/cosmo-desktop\nIdentifier=ai.cosmo\nTeamIdentifier=AB12CD34EF\nSealed Resources version=2\n";
        assert_eq!(team_identifier(signed).as_deref(), Some("AB12CD34EF"));
        assert_eq!(team_identifier("Signature=adhoc\nTeamIdentifier=not set\n"), None);
        assert_eq!(team_identifier("x: code object is not signed at all\n"), None);
    }

    #[test]
    fn checksum_is_verified() {
        let dir = std::env::temp_dir().join(format!("cosmo-update-sum-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("a.bin");
        std::fs::write(&f, b"hello").unwrap();
        let want = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        assert_eq!(sha256_hex(b"hello"), want);
        assert!(verify(&f, want).is_ok());
        assert!(verify(&f, &want.to_uppercase()).is_ok());
        assert!(verify(&f, "00").unwrap_err().to_string().contains("checksum"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A fake network: URL → body; downloads write the body.
    struct Fake(Mutex<Vec<(String, Vec<u8>)>>);

    impl Fake {
        fn new(pairs: &[(&str, &str)]) -> Self {
            Self(Mutex::new(pairs.iter().map(|(a, b)| (a.to_string(), b.as_bytes().to_vec())).collect()))
        }

        fn bytes(url: &str, body: Vec<u8>) -> Self {
            Self(Mutex::new(vec![(url.to_string(), body)]))
        }

        fn body(&self, url: &str) -> Result<Vec<u8>> {
            self.0.lock().unwrap().iter().find(|(u, _)| u == url).map(|(_, b)| b.clone()).ok_or_else(|| anyhow!("404 {url}"))
        }
    }

    impl Fetch for Fake {
        fn text(&self, url: &str) -> Result<String> {
            Ok(String::from_utf8(self.body(url)?)?)
        }
        fn to_file(&self, url: &str, dest: &Path) -> Result<()> {
            let body = self.body(url)?;
            std::fs::create_dir_all(dest.parent().unwrap())?;
            std::fs::write(dest, body)?;
            Ok(())
        }
    }

    #[test]
    fn stable_check_offers_newer_and_honours_the_delay() {
        let base = releases_url();
        let fake = Fake::new(&[(&format!("{base}/latest/download/latest.json"), MANIFEST)]);
        let now = parse_time("2026-12-03T10:00:00Z").unwrap();
        let prefs = UpdatePrefs::default();
        // No update key here (signatures: the tests further down).
        let check = |fake: &Fake, current: &str, prefs: &UpdatePrefs| check_with(fake, current, prefs, now, &UpdateKeys::default());
        let Outcome::Available(o) = check(&fake, "0.1.0", &prefs).unwrap() else { panic!("not offered") };
        assert_eq!((o.version.as_str(), o.notes.contains("Updates")), ("0.2.0", true));
        assert!(o.page.ends_with("/tag/v0.2.0"));
        assert_eq!(check(&fake, "0.2.0", &prefs).unwrap(), Outcome::UpToDate);
        assert_eq!(check(&fake, "0.3.0", &prefs).unwrap(), Outcome::UpToDate);
        // Two days old, a three-day delay: held until day three.
        let delayed = UpdatePrefs { delay_days: 3, ..UpdatePrefs::default() };
        let Outcome::Held { until, .. } = check(&fake, "0.1.0", &delayed).unwrap() else { panic!("not held") };
        assert_eq!(until, parse_time("2026-12-04T10:00:00Z").unwrap());
        assert!(matches!(check(&fake, "0.1.0", &UpdatePrefs { delay_days: 1, ..UpdatePrefs::default() }).unwrap(), Outcome::Available(_)));
        // Skip Delay Once.
        let skip = UpdatePrefs { skip_delay_for: Some("0.2.0".into()), ..delayed };
        assert!(matches!(check(&fake, "0.1.0", &skip).unwrap(), Outcome::Available(_)));
        assert!(check(&Fake::new(&[]), "0.1.0", &prefs).is_err());
    }

    #[test]
    fn unknown_date_is_held_when_delayed() {
        let m = Manifest::parse(r#"{"schema":2,"version":"0.2.0"}"#).unwrap();
        let offer = Offer { version: "0.2.0".into(), notes: String::new(), date: None, page: String::new(), manifest: m };
        assert!(matches!(apply_delay(offer.clone(), &UpdatePrefs { delay_days: 7, ..Default::default() }, 100), Outcome::Held { until, .. } if until == 100 + 7 * 86_400));
        assert!(matches!(apply_delay(offer, &UpdatePrefs::default(), 100), Outcome::Available(_)));
    }

    #[test]
    fn preview_takes_the_newest_release_never_older() {
        let api = api_url();
        let list = r#"[
          {"tag_name":"v0.3.0-rc.1","prerelease":true,"published_at":"2026-12-05T00:00:00Z","body":"RC notes","html_url":"https://gh/r/rc1",
           "assets":[{"name":"latest.json","browser_download_url":"https://dl/rc1/latest.json"}]},
          {"tag_name":"v0.4.0","draft":true,"assets":[{"name":"latest.json","browser_download_url":"https://dl/draft/latest.json"}]},
          {"tag_name":"v0.2.0","html_url":"https://gh/r/020","assets":[{"name":"latest.json","browser_download_url":"https://dl/020/latest.json"}]},
          {"tag_name":"v0.3.0-rc.2","prerelease":true,"assets":[]}
        ]"#;
        let rc = r#"{"schema":2,"version":"0.3.0-rc.1","notes":"Cosmo 0.3.0-rc.1"}"#;
        let fake = Fake::new(&[(&format!("{api}/releases?per_page=30"), list), ("https://dl/rc1/latest.json", rc)]);
        let prefs = UpdatePrefs { channel: Channel::Preview, ..Default::default() };
        let unsigned = UpdateKeys::default();
        let Outcome::Available(o) = check_with(&fake, "0.2.0", &prefs, 0, &unsigned).unwrap() else { panic!("not offered") };
        assert_eq!((o.version.as_str(), o.notes.as_str(), o.page.as_str()), ("0.3.0-rc.1", "RC notes", "https://gh/r/rc1"));
        assert_eq!(o.date, parse_time("2026-12-05T00:00:00Z"));
        assert_eq!(check_with(&fake, "0.3.0", &prefs, 0, &unsigned).unwrap(), Outcome::UpToDate);
    }

    // ---- Signatures (keys made in memory for each test) ----

    use cosmo_update_sign as signer;
    use ed25519_dalek::SigningKey;

    fn test_key(n: u8) -> SigningKey {
        SigningKey::from_bytes(&[n; 32])
    }

    /// `packaging/update-key.pub` listing these keys.
    fn keys_of(keys: &[&SigningKey]) -> UpdateKeys {
        let text: String = keys.iter().map(|k| format!("{}\n", signer::public_line(&k.verifying_key()))).collect();
        UpdateKeys::parse(&format!("# test keys\n{text}")).unwrap()
    }

    /// `check_with`'s error, which must be a refused signature.
    fn refused(fake: &Fake, prefs: &UpdatePrefs, keys: &UpdateKeys) -> String {
        let e = check_with(fake, "0.1.0", prefs, 0, keys).unwrap_err();
        assert!(e.downcast_ref::<Refused>().is_some(), "not a refusal: {e:#}");
        format!("{e:#}")
    }

    #[test]
    fn stable_offers_only_a_signed_manifest() {
        let base = releases_url();
        let (url, sig_url) = (format!("{base}/latest/download/latest.json"), format!("{base}/latest/download/latest.json.sig"));
        let (ours, theirs) = (test_key(1), test_key(2));
        let keys = keys_of(&[&ours]);
        let prefs = UpdatePrefs::default();
        // Valid.
        let good = Fake::new(&[(&url, MANIFEST), (&sig_url, &signer::sign(&ours, MANIFEST.as_bytes()))]);
        assert!(matches!(check_with(&good, "0.1.0", &prefs, 0, &keys).unwrap(), Outcome::Available(o) if o.version == "0.2.0"));
        // Held by the delay: checked too, and still held.
        assert!(matches!(check_with(&good, "0.1.0", &UpdatePrefs { delay_days: 30, ..Default::default() }, 0, &keys).unwrap(), Outcome::Held { .. }));
        // Invalid: the manifest changed after it was signed (another checksum).
        let tampered = MANIFEST.replace(r#""sha256": "aa""#, r#""sha256": "a0""#);
        assert_ne!(tampered, MANIFEST);
        let e = refused(&Fake::new(&[(&url, &tampered), (&sig_url, &signer::sign(&ours, MANIFEST.as_bytes()))]), &prefs, &keys);
        assert!(e.contains("Cosmo 0.2.0 was refused") && e.contains("not signed with Cosmo's update key"), "{e}");
        // Missing.
        let e = refused(&Fake::new(&[(&url, MANIFEST)]), &prefs, &keys);
        assert!(e.contains("latest.json.sig") && e.contains("could not be read"), "{e}");
        assert!(refused(&Fake::new(&[(&url, MANIFEST)]), &UpdatePrefs { delay_days: 30, ..Default::default() }, &keys).contains("could not be read"));
        // Signed with another key.
        let e = refused(&Fake::new(&[(&url, MANIFEST), (&sig_url, &signer::sign(&theirs, MANIFEST.as_bytes()))]), &prefs, &keys);
        assert!(e.contains("not signed"), "{e}");
        // Not a signature at all.
        let e = refused(&Fake::new(&[(&url, MANIFEST), (&sig_url, "<html>Not Found</html>")]), &prefs, &keys);
        assert!(e.contains("holds no signature"), "{e}");
        // Nothing newer: nothing is offered, so nothing needs a signature.
        assert_eq!(check_with(&Fake::new(&[(&url, MANIFEST)]), "0.2.0", &prefs, 0, &keys).unwrap(), Outcome::UpToDate);
    }

    #[test]
    fn preview_takes_the_signature_from_the_same_release() {
        let api = api_url();
        let (ours, theirs) = (test_key(1), test_key(2));
        let keys = keys_of(&[&ours]);
        let prefs = UpdatePrefs { channel: Channel::Preview, ..Default::default() };
        let rc = r#"{"schema":2,"version":"0.3.0-rc.1","notes":"RC"}"#;
        let stable = r#"{"schema":2,"version":"0.2.0"}"#;
        // The newest release (and the one before it, signed), with or without its signature.
        let list = |rc_signed: bool| {
            let sig = if rc_signed { r#",{"name":"latest.json.sig","browser_download_url":"https://dl/rc1/latest.json.sig"}"# } else { "" };
            format!(
                r#"[{{"tag_name":"v0.3.0-rc.1","prerelease":true,"assets":[{{"name":"latest.json","browser_download_url":"https://dl/rc1/latest.json"}}{sig}]}},
                   {{"tag_name":"v0.2.0","assets":[{{"name":"latest.json","browser_download_url":"https://dl/020/latest.json"}},{{"name":"latest.json.sig","browser_download_url":"https://dl/020/latest.json.sig"}}]}}]"#
            )
        };
        let fake = |rc_signed: bool, rc_sig: &str| {
            let (signed_list, sig_020) = (list(rc_signed), signer::sign(&ours, stable.as_bytes()));
            Fake::new(&[
                (&format!("{api}/releases?per_page=30"), &signed_list),
                ("https://dl/rc1/latest.json", rc),
                ("https://dl/rc1/latest.json.sig", rc_sig),
                ("https://dl/020/latest.json", stable),
                ("https://dl/020/latest.json.sig", &sig_020),
            ])
        };
        let good = signer::sign(&ours, rc.as_bytes());
        assert!(matches!(check_with(&fake(true, &good), "0.2.0", &prefs, 0, &keys).unwrap(), Outcome::Available(o) if o.version == "0.3.0-rc.1"));
        // Its release lists no signature: refused (not an older signed one instead).
        let e = refused(&fake(false, &good), &prefs, &keys);
        assert!(e.contains("Cosmo 0.3.0-rc.1") && e.contains("has no signature"), "{e}");
        // Signed with another key, or the signature of another manifest.
        assert!(refused(&fake(true, &signer::sign(&theirs, rc.as_bytes())), &prefs, &keys).contains("not signed"));
        assert!(refused(&fake(true, &signer::sign(&ours, stable.as_bytes())), &prefs, &keys).contains("not signed"));
    }

    #[test]
    fn any_listed_key_will_do() {
        let (old, new, stranger) = (test_key(1), test_key(2), test_key(3));
        let line = |k: &SigningKey| signer::public_line(&k.verifying_key());
        let keys = UpdateKeys::parse(&format!("\u{feff}# Cosmo's update keys\n{}  until 2027\n\n  {}  from 2027\n", line(&old), line(&new).to_uppercase())).unwrap();
        assert_eq!(keys.0.len(), 2);
        let manifest = MANIFEST.as_bytes();
        keys.verify(manifest, &signer::sign(&old, manifest)).unwrap();
        keys.verify(manifest, &signer::sign(&new, manifest)).unwrap();
        assert!(keys.verify(manifest, &signer::sign(&stranger, manifest)).is_err());
        // A signature file with several lines: any one that verifies will do.
        keys.verify(manifest, &format!("# two signatures\n{}{}", signer::sign(&stranger, manifest), signer::sign(&new, manifest))).unwrap();
        // The later key on its own, through a check.
        let base = releases_url();
        let fake = Fake::new(&[(&format!("{base}/latest/download/latest.json"), MANIFEST), (&format!("{base}/latest/download/latest.json.sig"), &signer::sign(&new, manifest))]);
        assert!(matches!(check_with(&fake, "0.1.0", &UpdatePrefs::default(), 0, &keys).unwrap(), Outcome::Available(_)));
        // A line that is not a key is an error, never skipped.
        assert!(UpdateKeys::parse(&format!("{}\nnot-a-key\n", line(&old))).unwrap_err().to_string().contains("line 2"));
        assert!(UpdateKeys::parse(&line(&old)[..62]).is_err());
        assert!(UpdateKeys::parse(&"00".repeat(32)).is_err(), "a weak key");
    }

    #[test]
    fn without_a_key_nothing_is_checked() {
        // The built-in file always reads: a bad line there would refuse every update.
        let built_in = UpdateKeys::built_in().unwrap();
        let none = UpdateKeys::parse("# no key yet\n\n").unwrap();
        assert!(none.is_empty());
        let base = releases_url();
        let fake = Fake::new(&[(&format!("{base}/latest/download/latest.json"), MANIFEST)]);
        assert!(matches!(check_with(&fake, "0.1.0", &UpdatePrefs::default(), 0, &none).unwrap(), Outcome::Available(_)));
        if built_in.is_empty() {
            // This build has no key (packaging/update-key.pub is comments only): as before.
            assert!(matches!(check(&fake, "0.1.0", &UpdatePrefs::default(), 0).unwrap(), Outcome::Available(_)));
        }
    }

    /// `cosmo-update-sign keygen` then `sign`, as the release does, and the
    /// app's check: all in memory.
    #[cfg(unix)]
    #[test]
    fn keygen_sign_verify_round_trip() {
        let made = signer::new_key().unwrap();
        // What keygen writes and prints, read back as sign and the app read it.
        let key = signer::parse_private_keys(&signer::private_key_text(&made)).unwrap().remove(0);
        let keys = UpdateKeys::parse(&format!("{}\n", signer::public_line(&made.verifying_key()))).unwrap();
        let signature = signer::sign(&key, MANIFEST.as_bytes());
        keys.verify(MANIFEST.as_bytes(), &signature).unwrap();
        let base = releases_url();
        let fake = Fake::new(&[(&format!("{base}/latest/download/latest.json"), MANIFEST), (&format!("{base}/latest/download/latest.json.sig"), &signature)]);
        assert!(matches!(check_with(&fake, "0.1.0", &UpdatePrefs::default(), 0, &keys).unwrap(), Outcome::Available(_)));
        assert!(keys.verify(MANIFEST.replace("0.2.0", "0.2.1").as_bytes(), &signature).is_err());
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cosmo-update-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        v.sort();
        v
    }

    const EXE: &str = if cfg!(windows) { ".exe" } else { "" };

    /// A release tarball: `cosmo/` holding `files` (name, text).
    fn tarball(files: &[(&str, &str)]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let gz = flate2::write::GzEncoder::new(&mut out, flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            for (name, body) in files {
                let mut h = tar::Header::new_gnu();
                h.set_size(body.len() as u64);
                h.set_mode(0o755);
                h.set_cksum();
                b.append_data(&mut h, format!("cosmo/{name}"), body.as_bytes()).unwrap();
            }
            b.into_inner().unwrap().finish().unwrap();
        }
        out
    }

    fn offer_for(url: &str, body: &[u8], platform: &str) -> Offer {
        let sum = sha256_hex(body);
        let m = Manifest::parse(&format!(r#"{{"schema":2,"version":"9.0.0","downloads":[{{"platform":"{platform}","kind":"archive","url":"{url}","sha256":"{sum}"}}]}}"#)).unwrap();
        Offer { version: "9.0.0".into(), notes: String::new(), date: None, page: String::new(), manifest: m }
    }

    #[test]
    fn staging_unpacks_checks_and_records() {
        let root = scratch("stage");
        let cfg = root.join("cfg");
        let install = root.join("cosmo");
        std::fs::create_dir_all(&install).unwrap();
        let (desktop, cli) = (format!("cosmo-desktop{EXE}"), format!("cosmo{EXE}"));
        let body = tarball(&[(&desktop, "new app"), (&cli, "new cli"), ("LICENSE", "licence")]);
        let offer = offer_for("https://dl/cosmo.tar.gz", &body, "linux-x86_64");
        let fake = Fake::bytes("https://dl/cosmo.tar.gz", body.clone());
        for kind in [Install::Folder { dir: install.clone() }, Install::WindowsInstaller { dir: install.clone() }] {
            let r = stage(&fake, &offer, &kind, "linux-x86_64", &cfg).unwrap().unwrap();
            let staged = beside(&install, ".new");
            assert_eq!(r.step, Step::Replace { install: install.clone(), staged: staged.clone() });
            assert_eq!(std::fs::read_to_string(staged.join(&desktop)).unwrap(), "new app");
            assert_eq!(names(&staged), {
                let mut v = vec![desktop.clone(), cli.clone(), "LICENSE".to_string()];
                v.sort();
                v
            });
            // Nothing else left behind: the tarball and the unpacking folder go.
            assert!(!beside(&install, ".download").exists());
            assert_eq!(names(&updates_dir(&cfg)), ["ready.json"]);
            assert_eq!(ready(&cfg, "0.1.0"), Some(r.clone()));
            assert_eq!(ready(&cfg, "9.0.0"), None);
        }
        // A staged copy that lost its program is not offered as ready.
        std::fs::remove_file(beside(&install, ".new").join(&cli)).unwrap();
        assert_eq!(ready(&cfg, "0.1.0"), None);
        forget_ready(&cfg);
        // A damaged download is thrown away.
        let bad = Fake::bytes("https://dl/cosmo.tar.gz", b"tampered".to_vec());
        assert!(stage(&bad, &offer, &Install::Folder { dir: install.clone() }, "linux-x86_64", &cfg).unwrap_err().to_string().contains("checksum"));
        assert_eq!(ready(&cfg, "0.1.0"), None);
        // A tarball without the CLI is refused, and leaves nothing.
        let partial = tarball(&[(&desktop, "new app")]);
        let offer2 = offer_for("https://dl/partial.tar.gz", &partial, "linux-x86_64");
        let err = stage(&Fake::bytes("https://dl/partial.tar.gz", partial), &offer2, &Install::Folder { dir: install.clone() }, "linux-x86_64", &cfg).unwrap_err();
        assert!(err.to_string().contains("has no"), "{err:#}");
        assert!(!beside(&install, ".download").exists());
        // Nothing to apply for a system package, or another platform's files.
        assert_eq!(stage(&fake, &offer, &Install::Manual, "linux-x86_64", &cfg).unwrap(), None);
        assert_eq!(stage(&fake, &offer, &Install::Folder { dir: install.clone() }, "windows-aarch64", &cfg).unwrap(), None);
        // What versions before 0.1.2 staged (the NSIS setup) no longer reads.
        std::fs::write(ready_file(&cfg), r#"{"version":"9.0.0","step":{"kind":"installer","setup":"C:/s.exe"}}"#).unwrap();
        assert_eq!(ready(&cfg, "0.1.0"), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_staged_update_goes_in_whole() {
        let root = scratch("apply");
        let cfg = root.join("cfg");
        let (install, staged) = (root.join("cosmo"), root.join("cosmo.new"));
        let (desktop, cli) = (format!("cosmo-desktop{EXE}"), format!("cosmo{EXE}"));
        std::fs::create_dir_all(&install).unwrap();
        std::fs::create_dir_all(&staged).unwrap();
        for f in [&desktop, &cli, "LICENSE"] {
            std::fs::write(install.join(f), format!("old {f}")).unwrap();
            std::fs::write(staged.join(f), format!("new {f}")).unwrap();
        }
        std::fs::write(install.join("uninstall.exe"), "uninstaller").unwrap();
        let r = Ready { version: "9.0.0".into(), step: Step::Replace { install: install.clone(), staged: staged.clone() } };
        std::fs::create_dir_all(updates_dir(&cfg)).unwrap();
        std::fs::write(ready_file(&cfg), serde_json::to_string(&r).unwrap()).unwrap();
        apply(&r, &cfg).unwrap();
        for f in [&desktop, &cli, "LICENSE"] {
            assert_eq!(std::fs::read_to_string(install.join(f)).unwrap(), format!("new {f}"));
        }
        assert!(!staged.exists());
        assert!(!ready_file(&cfg).exists(), "the record goes once it is in");
        if cfg!(windows) {
            // File by file: what only the install has (the uninstaller) stays.
            assert_eq!(std::fs::read_to_string(install.join("uninstall.exe")).unwrap(), "uninstaller");
            assert!(!names(&install).iter().any(|n| n.ends_with(SET_ASIDE)), "nothing ran from them: {:?}", names(&install));
        } else {
            // Swapped whole; the old copy waits beside it for the next start.
            assert!(!install.join("uninstall.exe").exists());
            assert_eq!(std::fs::read_to_string(beside(&install, ".old").join(&desktop)).unwrap(), format!("old {desktop}"));
            clean_beside(&install, false);
            assert!(!beside(&install, ".old").exists());
        }
        // Gone or incomplete: refused, the install untouched.
        assert!(apply(&r, &cfg).unwrap_err().to_string().contains("gone"));
        std::fs::create_dir_all(&staged).unwrap();
        std::fs::write(staged.join(&desktop), "newer").unwrap();
        assert!(apply(&r, &cfg).unwrap_err().to_string().contains("incomplete"));
        assert_eq!(std::fs::read_to_string(install.join(&desktop)).unwrap(), format!("new {desktop}"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn an_appimage_is_replaced_in_one_rename() {
        // (Not "appimage": `install_kind_from_surroundings` uses that folder.)
        let root = scratch("appimage-swap");
        let file = root.join("Cosmo.AppImage");
        std::fs::write(&file, "old").unwrap();
        std::fs::write(beside(&file, ".new"), "new").unwrap();
        let r = Ready { version: "9.0.0".into(), step: Step::Replace { install: file.clone(), staged: beside(&file, ".new") } };
        assert_eq!(ready(&root, "0.1.0"), None, "no record yet");
        apply(&r, &root.join("cfg")).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "new");
        assert_eq!(names(&root), ["Cosmo.AppImage"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_copy_that_cant_be_written_beside_is_only_told() {
        use std::os::unix::fs::PermissionsExt as _;
        let root = scratch("readonly");
        let parent = root.join("locked");
        let app = parent.join("Cosmo.app");
        std::fs::create_dir_all(&app).unwrap();
        assert_eq!(Install::MacBundle { app: app.clone() }.writable(), Install::MacBundle { app: app.clone() });
        std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o555)).unwrap();
        // (root ignores permissions: nothing to check then)
        if std::fs::File::create(parent.join("x")).is_err() {
            assert_eq!(Install::MacBundle { app: app.clone() }.writable(), Install::Manual);
        }
        std::fs::set_permissions(&parent, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(names(&parent), ["Cosmo.app"], "the probe leaves nothing");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn leftovers_beside_an_install_are_removed() {
        let root = scratch("leftovers");
        let install = root.join("cosmo");
        for suffix in ["", ".new", ".old", ".download", ".part"] {
            std::fs::create_dir_all(beside(&install, suffix)).unwrap();
        }
        clean_beside(&install, true);
        assert_eq!(names(&root), ["cosmo", "cosmo.new"]);
        clean_beside(&install, false);
        assert_eq!(names(&root), ["cosmo"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_failed_apply_is_reported_once() {
        let cfg = scratch("applied");
        assert_eq!(take_applied(&cfg, "0.1.0"), None);
        // Still the old version: it did not apply, with the reason.
        note_applied(&cfg, "0.2.0", Some("Access is denied. (os error 5)\r\n"));
        assert_eq!(take_applied(&cfg, "0.1.0"), Some(Applied { version: "0.2.0".into(), ok: false, error: "Access is denied. (os error 5)".into() }));
        assert_eq!(take_applied(&cfg, "0.1.0"), None, "told once");
        // No reason written (the app was stopped on the way): still a failure.
        note_applied(&cfg, "0.2.0", None);
        assert!(matches!(take_applied(&cfg, "0.1.0"), Some(Applied { ok: false, ref error, .. }) if error.is_empty()));
        // The new version runs: it applied.
        note_applied(&cfg, "0.2.0", None);
        assert_eq!(take_applied(&cfg, "0.2.0"), Some(Applied { version: "0.2.0".into(), ok: true, error: String::new() }));
        assert!(!apply_error_file(&cfg).exists() && !applying_file(&cfg).exists());
        let _ = std::fs::remove_dir_all(&cfg);
    }

    #[test]
    fn set_aside_files_are_swept() {
        let dir = scratch("sweep");
        for f in ["cosmo.exe", "cosmo.exe.638700000000000000.replaced", "notes.old"] {
            std::fs::write(dir.join(f), "x").unwrap();
        }
        std::fs::create_dir_all(dir.join("assets.1.replaced")).unwrap();
        sweep_set_aside(&dir);
        assert_eq!(names(&dir), ["cosmo.exe", "notes.old"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_relaunched_app_waits_for_the_old_one() {
        let dir = scratch("relaunch");
        let lock = dir.join("relaunch.lock");
        // The quitting app holds the lock until it exits.
        let held = std::fs::File::create(&lock).unwrap();
        held.lock().unwrap();
        let started = std::time::Instant::now();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            drop(held);
        });
        wait_on(&lock, std::time::Duration::from_secs(20));
        assert!(started.elapsed() >= std::time::Duration::from_millis(350), "waited for the lock");
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert!(!lock.exists(), "the lock goes");
        release.join().unwrap();
        // One that never lets go: given up on after the limit.
        let held = std::fs::File::create(&lock).unwrap();
        held.lock().unwrap();
        let started = std::time::Instant::now();
        wait_on(&lock, std::time::Duration::from_millis(300));
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        drop(held);
        // No lock (an old app opened it): nothing to wait for.
        wait_on(&dir.join("none.lock"), std::time::Duration::from_secs(20));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn relaunch_opens_the_program_with_the_lock() {
        // A program that writes what it was given, standing in for the app.
        let dir = scratch("relaunch-spawn");
        let cfg = dir.join("cfg");
        let out = dir.join("out.txt");
        let (program, script) = if cfg!(windows) {
            let p = dir.join("app.cmd");
            (p.clone(), format!("@echo %{RELAUNCH_ENV}%> \"{}\"\r\n", out.display()))
        } else {
            let p = dir.join("app.sh");
            (p.clone(), format!("#!/bin/sh\nprintf '%s' \"${RELAUNCH_ENV}\" > '{}'\n", out.display()))
        };
        std::fs::write(&program, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        relaunch(&program, &cfg).unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !out.is_file() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let got = std::fs::read_to_string(&out).unwrap();
        assert_eq!(PathBuf::from(got.trim()), updates_dir(&cfg).join("relaunch.lock"));
        // This process holds the lock until it exits.
        let f = std::fs::OpenOptions::new().read(true).write(true).open(updates_dir(&cfg).join("relaunch.lock")).unwrap();
        assert!(f.try_lock().is_err(), "still held by the app that opened it");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The real thing, end to end: the newest release's manifest and this
    /// machine's tarball (or `COSMO_UPDATE_TEST_ARCHIVE`, a local one, for
    /// a platform the release lacks), staged and put in place over a
    /// scratch install, then its CLI run. Needs the network:
    /// `cargo test -p cosmo-core --lib update::tests::a_real_release -- --ignored`
    #[test]
    #[ignore]
    fn a_real_release_stages_and_goes_in() {
        let target = target_key();
        let root = scratch("real");
        let cfg = root.join("cfg");
        let install = if cfg!(target_os = "macos") { Install::MacBundle { app: root.join("Cosmo.app") } } else { Install::Folder { dir: root.join("cosmo") } };
        let (offer, fetch): (Offer, Box<dyn Fetch>) = match std::env::var_os("COSMO_UPDATE_TEST_ARCHIVE") {
            Some(path) => {
                let body = std::fs::read(&path).unwrap();
                (offer_for("https://local/cosmo.tar.gz", &body, &target), Box::new(Fake::bytes("https://local/cosmo.tar.gz", body)))
            }
            None => {
                let m = Manifest::parse(&Http.text(&format!("{}/latest/download/latest.json", releases_url())).unwrap()).unwrap();
                (Offer { version: m.version.clone(), notes: String::new(), date: None, page: String::new(), manifest: m }, Box::new(Http))
            }
        };
        if choose(&offer.manifest, &target, &install) == Download::Manual {
            eprintln!("release {} has no archive for {target}", offer.version);
            return;
        }
        // The copy being updated (its files stand in for the old version).
        let programs = match &install {
            Install::MacBundle { app } => app.join("Contents/MacOS"),
            other => other.root().unwrap().to_path_buf(),
        };
        std::fs::create_dir_all(&programs).unwrap();
        for f in ["cosmo-desktop", "cosmo"] {
            std::fs::write(programs.join(format!("{f}{EXE}")), "old").unwrap();
        }
        let r = stage(fetch.as_ref(), &offer, &install, &target, &cfg).unwrap().expect("staged");
        assert_eq!(ready(&cfg, "0.0.1"), Some(r.clone()));
        apply(&r, &cfg).unwrap();
        let cli = programs.join(format!("cosmo{EXE}"));
        let out = std::process::Command::new(&cli).arg("help").env("COSMO_CONFIG_DIR", &cfg).env("COSMO_HOME_DIR", &cfg).output().unwrap();
        assert!(out.status.success(), "{} help: {}", cli.display(), String::from_utf8_lossy(&out.stderr));
        assert!(std::fs::metadata(programs.join(format!("cosmo-desktop{EXE}"))).unwrap().len() > 1_000_000, "the real app is in place");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Windows' own rules, on a real file system: a running program and a
    /// process working in the install folder don't stop the update; a file
    /// held without sharing makes it back off whole.
    #[cfg(windows)]
    mod windows_files {
        use super::*;
        use std::process::{Command, Stdio};

        /// `ping` copied into the install as `cosmo.exe` and kept running
        /// (an agent's `cosmo` command), working in the install folder.
        fn busy(install: &Path) -> std::process::Child {
            let exe = install.join("cosmo.exe");
            std::fs::copy(PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join(r"System32\PING.EXE"), &exe).unwrap();
            Command::new(&exe).args(["-n", "60", "127.0.0.1"]).current_dir(install).stdout(Stdio::null()).spawn().unwrap()
        }

        fn setup(name: &str) -> (PathBuf, PathBuf, PathBuf) {
            let root = scratch(name);
            let (install, staged) = (root.join("cosmo"), root.join("cosmo.new"));
            std::fs::create_dir_all(&install).unwrap();
            std::fs::create_dir_all(&staged).unwrap();
            for f in ["LICENSE", "cosmo-desktop.exe", "cosmo.exe", "zz.txt"] {
                std::fs::write(install.join(f), format!("old {f}")).unwrap();
                std::fs::write(staged.join(f), format!("new {f}")).unwrap();
            }
            (root, install, staged)
        }

        #[test]
        fn a_running_program_is_set_aside_and_replaced() {
            let (root, install, staged) = setup("running");
            let mut agent = busy(&install);
            let r = Ready { version: "9.0.0".into(), step: Step::Replace { install: install.clone(), staged: staged.clone() } };
            apply(&r, &root.join("cfg")).unwrap();
            assert_eq!(std::fs::read_to_string(install.join("cosmo.exe")).unwrap(), "new cosmo.exe");
            assert_eq!(std::fs::read_to_string(install.join("cosmo-desktop.exe")).unwrap(), "new cosmo-desktop.exe");
            let aside: Vec<String> = names(&install).into_iter().filter(|n| n.ends_with(SET_ASIDE)).collect();
            assert_eq!(aside.len(), 1, "the running program waits aside: {:?}", names(&install));
            sweep_set_aside(&install);
            assert_eq!(names(&install).len(), 5, "still running: it stays");
            let _ = agent.kill();
            let _ = agent.wait();
            sweep_set_aside(&install);
            assert_eq!(names(&install), ["LICENSE", "cosmo-desktop.exe", "cosmo.exe", "zz.txt"]);
            let _ = std::fs::remove_dir_all(&root);
        }

        #[test]
        fn a_file_held_without_sharing_backs_it_all_out() {
            use std::os::windows::fs::OpenOptionsExt as _;
            let (root, install, staged) = setup("held");
            let mut agent = busy(&install);
            // Replaced before it: LICENSE and cosmo.exe (running); then this fails.
            let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(install.join("zz.txt")).unwrap();
            let r = Ready { version: "9.0.0".into(), step: Step::Replace { install: install.clone(), staged: staged.clone() } };
            let err = apply(&r, &root.join("cfg")).unwrap_err();
            assert!(format!("{err:#}").contains("zz.txt"), "{err:#}");
            drop(held);
            // Every file is the old one again, the new ones back where they were.
            for f in ["LICENSE", "cosmo-desktop.exe", "zz.txt"] {
                assert_eq!(std::fs::read_to_string(install.join(f)).unwrap(), format!("old {f}"), "{f}");
            }
            // (cosmo.exe is the running program again, not the new file)
            assert_ne!(std::fs::read(install.join("cosmo.exe")).unwrap(), b"new cosmo.exe");
            for f in ["LICENSE", "cosmo-desktop.exe", "cosmo.exe", "zz.txt"] {
                assert_eq!(std::fs::read_to_string(staged.join(f)).unwrap(), format!("new {f}"), "{f}");
            }
            assert!(!names(&install).iter().any(|n| n.ends_with(SET_ASIDE)), "{:?}", names(&install));
            let _ = agent.kill();
            let _ = agent.wait();
            let _ = std::fs::remove_dir_all(&root);
        }
    }

    #[test]
    fn release_notes_show_once_for_their_version() {
        let cfg = std::env::temp_dir().join(format!("cosmo-update-notes-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&cfg);
        assert!(notes_on_startup(&cfg, "0.2.0").is_none());
        save_notes(&cfg, "0.2.0", "## New\n- things");
        assert!(notes_on_startup(&cfg, "0.1.0").is_none());
        assert_eq!(notes_on_startup(&cfg, "0.2.0").unwrap().notes, "## New\n- things");
        notes_seen(&cfg);
        assert!(notes_on_startup(&cfg, "0.2.0").is_none());
        assert_eq!(load_notes(&cfg).unwrap().version, "0.2.0");
        let _ = std::fs::remove_dir_all(&cfg);
    }

    #[test]
    fn a_failed_check_is_retried_soon_then_less_often() {
        assert_eq!(next_check_in(0), 60 * 60);
        let waits: Vec<i64> = (1..=8).map(next_check_in).collect();
        assert_eq!(waits, [60, 120, 240, 480, 960, 1800, 1800, 1800]);
        assert_eq!(next_check_in(u32::MAX), RETRY_MAX);
    }

    #[test]
    fn prefs_default_to_check_and_stable() {
        let p: UpdatePrefs = serde_json::from_str("{}").unwrap();
        assert_eq!((p.mode, p.channel, p.delay_days), (UpdateMode::Check, Channel::Stable, 0));
        let p: UpdatePrefs = serde_json::from_str(r#"{"mode":"auto","channel":"preview","delay_days":500}"#).unwrap();
        assert_eq!((p.mode, p.channel, p.delay_secs()), (UpdateMode::Auto, Channel::Preview, 90 * 86_400));
    }
}
