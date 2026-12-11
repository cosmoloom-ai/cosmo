//! In-app updates (Settings → General → Updates), fed by Cosmo's own
//! GitHub releases.
//!
//! Every release carries `latest.json` (`packaging/release-manifest.py`,
//! schema 2): the version, its release notes and publication time, and a
//! flat list of downloads, each for one platform
//! (`<windows|macos|linux>-<arch>`) and of one kind (`archive`, the bare
//! app `cosmo-<platform>.tar.gz`, or an installer: `nsis`, `dmg`,
//! `appimage`, `deb`), with its URL, SHA-256 and size. The stable channel reads the newest release's
//! manifest at `releases/latest/download/latest.json`; the preview channel
//! (`update.channel = preview`) lists the releases through GitHub's
//! API and takes the newest one, prerelease or not, never an older version.
//!
//! What an update does depends on how this copy was installed:
//!
//! - Windows, NSIS install: the installer is downloaded, checked and run
//!   silently (`/S`) once the app has quit, then the app opens again.
//! - macOS `Cosmo.app` and a plain folder (the tarball's `cosmo/`): the
//!   tarball is unpacked next to the install (`<install>.new`) and swapped
//!   in once the app has quit.
//! - Linux AppImage: the new AppImage is put in place of the old file.
//! - A `.deb` (or anything else): Cosmo says a version is out and opens its
//!   release page; the package manager installs it (`.deb` rule).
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
    fn agent(secs: u64) -> ureq::Agent {
        ureq::AgentBuilder::new().timeout_connect(std::time::Duration::from_secs(30)).timeout(std::time::Duration::from_secs(secs)).user_agent(USER_AGENT).build()
    }
}

impl Fetch for Http {
    fn text(&self, url: &str) -> Result<String> {
        let resp = Self::agent(30).get(url).set("Accept", "application/json, */*").call().map_err(|e| anyhow!("{url}: {e}"))?;
        resp.into_string().map_err(|e| anyhow!("{url}: {e}"))
    }

    fn to_file(&self, url: &str, dest: &Path) -> Result<()> {
        let resp = Self::agent(600).get(url).call().map_err(|e| anyhow!("{url}: {e}"))?;
        let part = dest.with_extension("part");
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut file = std::fs::File::create(&part).with_context(|| part.display().to_string())?;
        std::io::copy(&mut resp.into_reader(), &mut file).with_context(|| format!("downloading {url}"))?;
        drop(file);
        std::fs::rename(&part, dest).with_context(|| dest.display().to_string())?;
        Ok(())
    }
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

/// The newest release of the channel, if it is newer than `current`, with
/// the delay applied (`now` in seconds since 1970).
pub fn check(fetch: &dyn Fetch, current: &str, prefs: &UpdatePrefs, now: i64) -> Result<Outcome> {
    let offer = match prefs.channel {
        Channel::Stable => {
            let base = releases_url();
            let m = Manifest::parse(&fetch.text(&format!("{base}/latest/download/latest.json"))?)?;
            let page = format!("{base}/tag/v{}", m.version.trim_start_matches('v'));
            Offer { version: m.version.clone(), notes: m.notes.clone(), date: m.date.as_deref().and_then(parse_time), page, manifest: m }
        }
        Channel::Preview => {
            let list: Vec<GhRelease> = serde_json::from_str(&fetch.text(&format!("{}/releases?per_page=30", api_url()))?).context("releases")?;
            let Some((r, url)) = newest_release(&list) else { return Ok(Outcome::UpToDate) };
            let m = Manifest::parse(&fetch.text(&url)?)?;
            let notes = if m.notes.trim().is_empty() || m.notes == format!("Cosmo {}", m.version) { r.body.clone().unwrap_or_default() } else { m.notes.clone() };
            let date = m.date.as_deref().and_then(parse_time).or_else(|| r.published_at.as_deref().and_then(parse_time));
            Offer { version: m.version.clone(), notes, date, page: r.html_url.clone(), manifest: m }
        }
    };
    if !newer(&offer.version, current) {
        return Ok(Outcome::UpToDate);
    }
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
    /// the program): the installer updates it.
    WindowsInstaller { dir: PathBuf },
    /// macOS `Cosmo.app`: the tarball's bundle replaces it.
    MacBundle { app: PathBuf },
    /// Linux AppImage (`$APPIMAGE`): the new AppImage replaces the file.
    AppImage { file: PathBuf },
    /// The tarball's `cosmo/` folder (Windows or Linux): replaced whole.
    Folder { dir: PathBuf },
    /// A system package (`.deb` under `/usr`) or anything else: Cosmo only
    /// says a version is out (never asks for root).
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
            appimage: std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|p| p.is_file()),
            uninstaller: dir.join("uninstall.exe").is_file(),
            notices: dir.join("THIRD_PARTY_NOTICES.md").is_file(),
            exe,
        }
    }
}

pub fn detect_install(s: &Surroundings, os: &str) -> Install {
    let dir = s.exe.parent().map(Path::to_path_buf).unwrap_or_default();
    match os {
        "windows" if s.uninstaller => Install::WindowsInstaller { dir },
        "macos" => {
            // Cosmo.app/Contents/MacOS/cosmo-desktop
            let bundle = dir.parent().and_then(Path::parent);
            match bundle {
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
    /// The NSIS setup, run silently.
    Installer(Asset),
    /// The tarball (folder or bundle).
    Archive(Asset),
    AppImage(Asset),
    /// Nothing this copy can apply: open the release page.
    Manual,
}

/// Asset choice: the file this kind of install updates from.
pub fn choose(manifest: &Manifest, target: &str, install: &Install) -> Download {
    let pick = |kind: &str| manifest.asset(target, kind);
    let found = match install {
        Install::WindowsInstaller { .. } => pick("nsis").map(Download::Installer),
        Install::AppImage { .. } => pick("appimage").map(Download::AppImage),
        Install::MacBundle { .. } | Install::Folder { .. } => pick("archive").map(Download::Archive),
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

// ---- Staging and applying --------------------------------------------------------

/// A downloaded, checked update waiting for the app to quit
/// (`<config>/updates/ready.json`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ready {
    pub version: String,
    pub step: Step,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Step {
    /// Run the setup silently.
    Installer { setup: PathBuf },
    /// Put `staged` (a folder or bundle) in place of `install`.
    Replace { install: PathBuf, staged: PathBuf },
}

/// `<config>/updates`.
pub fn updates_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("updates")
}

fn ready_file(config_dir: &Path) -> PathBuf {
    updates_dir(config_dir).join("ready.json")
}

/// The staged update, if it is still there and newer than `current`.
pub fn ready(config_dir: &Path, current: &str) -> Option<Ready> {
    let r: Ready = serde_json::from_str(&std::fs::read_to_string(ready_file(config_dir)).ok()?).ok()?;
    let there = match &r.step {
        Step::Installer { setup } => setup.is_file(),
        Step::Replace { staged, .. } => staged.exists(),
    };
    (there && newer(&r.version, current)).then_some(r)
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

/// The folder or bundle name inside a release tarball.
fn packed(install: &Install) -> &'static str {
    match install {
        Install::MacBundle { .. } => "Cosmo.app",
        _ => "cosmo",
    }
}

/// `tar` (on Windows its own in System32: Git's tar, often first on PATH,
/// takes `C:\…` for a remote host).
fn tar() -> PathBuf {
    match std::env::var_os("SystemRoot").filter(|_| cfg!(windows)) {
        Some(root) => PathBuf::from(root).join("System32").join("tar.exe"),
        None => PathBuf::from("tar"),
    }
}

/// Download the update for this install, check its SHA-256 and stage it;
/// records `ready.json`. `Ok(None)`: nothing this install can apply.
pub fn stage(fetch: &dyn Fetch, offer: &Offer, install: &Install, target: &str, config_dir: &Path) -> Result<Option<Ready>> {
    let dir = updates_dir(config_dir);
    std::fs::create_dir_all(&dir).with_context(|| dir.display().to_string())?;
    let step = match (choose(&offer.manifest, target, install), install) {
        (Download::Installer(a), _) => {
            let setup = dir.join(format!("cosmo-{}-setup.exe", offer.version));
            fetch.to_file(&a.url, &setup)?;
            if let Err(e) = verify(&setup, &a.sha256) {
                let _ = std::fs::remove_file(&setup);
                return Err(e);
            }
            Step::Installer { setup }
        }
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
                let _ = std::fs::set_permissions(&staged, std::fs::Permissions::from_mode(0o755));
            }
            Step::Replace { install: file.clone(), staged }
        }
        (Download::Archive(a), Install::MacBundle { app: root } | Install::Folder { dir: root }) => {
            let tarball = dir.join(format!("cosmo-{}.tar.gz", offer.version));
            fetch.to_file(&a.url, &tarball)?;
            let checked = verify(&tarball, &a.sha256);
            if let Err(e) = checked {
                let _ = std::fs::remove_file(&tarball);
                return Err(e);
            }
            let work = beside(root, ".download");
            let _ = std::fs::remove_dir_all(&work);
            std::fs::create_dir_all(&work).with_context(|| work.display().to_string())?;
            let out = std::process::Command::new(tar()).arg("-xzf").arg(&tarball).arg("-C").arg(&work).stdin(std::process::Stdio::null()).output().context("tar")?;
            let _ = std::fs::remove_file(&tarball);
            if !out.status.success() {
                let _ = std::fs::remove_dir_all(&work);
                bail!("tar: {}", String::from_utf8_lossy(&out.stderr).trim());
            }
            let unpacked = work.join(packed(install));
            if !unpacked.exists() {
                let _ = std::fs::remove_dir_all(&work);
                bail!("the download has no {}", packed(install));
            }
            let staged = beside(root, ".new");
            let _ = std::fs::remove_dir_all(&staged);
            std::fs::rename(&unpacked, &staged).with_context(|| staged.display().to_string())?;
            let _ = std::fs::remove_dir_all(&work);
            Step::Replace { install: root.clone(), staged }
        }
        _ => return Ok(None),
    };
    let ready = Ready { version: offer.version.clone(), step };
    std::fs::write(ready_file(config_dir), serde_json::to_string_pretty(&ready)?)?;
    Ok(Some(ready))
}

/// PowerShell's single-quoted string.
fn ps_quote(s: &Path) -> String {
    format!("'{}'", s.to_string_lossy().replace('\'', "''"))
}

/// The detached helper that applies `ready` once process `pid` has exited
/// and, with `relaunch`, opens the app again (relaunch script).
/// Returns the program and its arguments.
pub fn apply_command(ready: &Ready, pid: u32, relaunch: Option<&Path>, os: &str) -> (String, Vec<String>) {
    if os == "windows" {
        let wait = format!("Wait-Process -Id {pid} -ErrorAction SilentlyContinue");
        let body = match &ready.step {
            Step::Installer { setup } => format!("Start-Process -FilePath {} -ArgumentList '/S' -Wait", ps_quote(setup)),
            Step::Replace { install, staged } => {
                let old = beside(install, ".old");
                format!(
                    "Remove-Item -LiteralPath {old} -Recurse -Force -ErrorAction SilentlyContinue; try {{ Move-Item -LiteralPath {cur} -Destination {old} -ErrorAction Stop; try {{ Move-Item -LiteralPath {new} -Destination {cur} -ErrorAction Stop }} catch {{ Move-Item -LiteralPath {old} -Destination {cur} }} }} catch {{}}",
                    old = ps_quote(&old),
                    cur = ps_quote(install),
                    new = ps_quote(staged)
                )
            }
        };
        let again = relaunch.map(|exe| format!("; Start-Process -FilePath {}", ps_quote(exe))).unwrap_or_default();
        let script = format!("{wait}; {body}{again}");
        return ("powershell".into(), vec!["-NoProfile".into(), "-NonInteractive".into(), "-WindowStyle".into(), "Hidden".into(), "-Command".into(), script]);
    }
    // sh -c '<script>' <pid> <install> <staged> <old> <relaunch>: $0 is the
    // pid, $1–$4 the rest.
    let (install, staged) = match &ready.step {
        Step::Replace { install, staged } => (install.clone(), staged.clone()),
        Step::Installer { setup } => (setup.clone(), setup.clone()),
    };
    let old = beside(&install, ".old");
    let open = if os == "macos" { r#"open "$4""# } else { r#"exec "$4""# };
    let script = format!(
        r#"while kill -0 "$0" 2>/dev/null; do sleep 0.2; done; rm -rf "$3"; if mv "$1" "$3"; then if mv "$2" "$1"; then rm -rf "$3"; else mv "$3" "$1"; fi; fi; if [ -n "$4" ]; then {open}; fi"#
    );
    let again = relaunch.map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    ("sh".into(), vec!["-c".into(), script, pid.to_string(), install.to_string_lossy().to_string(), staged.to_string_lossy().to_string(), old.to_string_lossy().to_string(), again])
}

/// What opens the app again after an update: the bundle on macOS, else the
/// program (the AppImage itself for an AppImage).
pub fn relaunch_target(install: &Install, exe: &Path) -> PathBuf {
    match install {
        Install::MacBundle { app } => app.clone(),
        Install::AppImage { file } => file.clone(),
        _ => exe.to_path_buf(),
    }
}

/// Start the helper (detached). Called by the app as it quits.
pub fn spawn_apply(ready: &Ready, relaunch: Option<&Path>) -> Result<()> {
    let (program, args) = apply_command(ready, std::process::id(), relaunch, os());
    let mut cmd = std::process::Command::new(program);
    cmd.args(args).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        // CREATE_NO_WINDOW | DETACHED_PROCESS
        cmd.creation_flags(0x0800_0000 | 0x0000_0008);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        cmd.process_group(0);
    }
    cmd.spawn().context("update helper")?;
    Ok(())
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
        assert_eq!(choose(&m, "windows-x86_64", &Install::WindowsInstaller { dir: p("C:/x") }), Download::Installer(Asset { url: "https://x/cosmo-windows-x64-setup.exe".into(), sha256: "bb".into() }));
        assert_eq!(choose(&m, "windows-x86_64", &Install::Folder { dir: p("C:/x") }), Download::Archive(Asset { url: "https://x/cosmo-windows-x86_64.tar.gz".into(), sha256: "aa".into() }));
        assert!(matches!(choose(&m, "linux-x86_64", &Install::AppImage { file: p("/a") }), Download::AppImage(a) if a.sha256 == "dd"));
        assert_eq!(choose(&m, "linux-x86_64", &Install::Manual), Download::Manual);
        assert!(matches!(choose(&m, "macos-aarch64", &Install::MacBundle { app: p("/Applications/Cosmo.app") }), Download::Archive(a) if a.sha256 == "ff"));
        // No entry for this machine, or no installer of that kind.
        assert_eq!(choose(&m, "macos-x86_64", &Install::MacBundle { app: p("/A/Cosmo.app") }), Download::Manual);
        assert_eq!(choose(&m, "macos-aarch64", &Install::WindowsInstaller { dir: p("C:/x") }), Download::Manual);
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
        assert_eq!(detect_install(&s("/usr/bin/cosmo-desktop", None, false, false), "linux"), Install::Manual);
        assert!(matches!(detect_install(&s("/home/u/.local/cosmo/cosmo-desktop", None, false, true), "linux"), Install::Folder { .. }));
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
    struct Fake(Mutex<Vec<(String, String)>>);

    impl Fake {
        fn new(pairs: &[(&str, &str)]) -> Self {
            Self(Mutex::new(pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()))
        }
    }

    impl Fetch for Fake {
        fn text(&self, url: &str) -> Result<String> {
            self.0.lock().unwrap().iter().find(|(u, _)| u == url).map(|(_, b)| b.clone()).ok_or_else(|| anyhow!("404 {url}"))
        }
        fn to_file(&self, url: &str, dest: &Path) -> Result<()> {
            let body = self.text(url)?;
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
        let Outcome::Available(o) = check(&fake, "0.1.0", &prefs, now).unwrap() else { panic!("not offered") };
        assert_eq!((o.version.as_str(), o.notes.contains("Updates")), ("0.2.0", true));
        assert!(o.page.ends_with("/tag/v0.2.0"));
        assert_eq!(check(&fake, "0.2.0", &prefs, now).unwrap(), Outcome::UpToDate);
        assert_eq!(check(&fake, "0.3.0", &prefs, now).unwrap(), Outcome::UpToDate);
        // Two days old, a three-day delay: held until day three.
        let delayed = UpdatePrefs { delay_days: 3, ..UpdatePrefs::default() };
        let Outcome::Held { until, .. } = check(&fake, "0.1.0", &delayed, now).unwrap() else { panic!("not held") };
        assert_eq!(until, parse_time("2026-12-04T10:00:00Z").unwrap());
        assert!(matches!(check(&fake, "0.1.0", &UpdatePrefs { delay_days: 1, ..UpdatePrefs::default() }, now).unwrap(), Outcome::Available(_)));
        // Skip Delay Once.
        let skip = UpdatePrefs { skip_delay_for: Some("0.2.0".into()), ..delayed };
        assert!(matches!(check(&fake, "0.1.0", &skip, now).unwrap(), Outcome::Available(_)));
        assert!(check(&Fake::new(&[]), "0.1.0", &prefs, now).is_err());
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
        let Outcome::Available(o) = check(&fake, "0.2.0", &prefs, 0).unwrap() else { panic!("not offered") };
        assert_eq!((o.version.as_str(), o.notes.as_str(), o.page.as_str()), ("0.3.0-rc.1", "RC notes", "https://gh/r/rc1"));
        assert_eq!(o.date, parse_time("2026-12-05T00:00:00Z"));
        assert_eq!(check(&fake, "0.3.0", &prefs, 0).unwrap(), Outcome::UpToDate);
    }

    #[test]
    fn staging_verifies_and_records_the_installer() {
        let cfg = std::env::temp_dir().join(format!("cosmo-update-stage-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&cfg);
        let body = "setup bytes";
        let sum = sha256_hex(body.as_bytes());
        let manifest = format!(r#"{{"schema":2,"version":"9.0.0","downloads":[{{"platform":"windows-x86_64","kind":"nsis","url":"https://dl/setup.exe","sha256":"{sum}"}}]}}"#);
        let m = Manifest::parse(&manifest).unwrap();
        let offer = Offer { version: "9.0.0".into(), notes: String::new(), date: None, page: String::new(), manifest: m.clone() };
        let install = Install::WindowsInstaller { dir: cfg.join("app") };
        let fake = Fake::new(&[("https://dl/setup.exe", body)]);
        let r = stage(&fake, &offer, &install, "windows-x86_64", &cfg).unwrap().unwrap();
        assert!(matches!(&r.step, Step::Installer { setup } if setup.is_file()));
        assert_eq!(ready(&cfg, "0.1.0"), Some(r.clone()));
        assert_eq!(ready(&cfg, "9.0.0"), None);
        forget_ready(&cfg);
        assert_eq!(ready(&cfg, "0.1.0"), None);
        // A damaged download is thrown away.
        let bad = Fake::new(&[("https://dl/setup.exe", "tampered")]);
        assert!(stage(&bad, &offer, &install, "windows-x86_64", &cfg).is_err());
        assert_eq!(ready(&cfg, "0.1.0"), None);
        // Nothing to apply for a system package.
        assert_eq!(stage(&fake, &offer, &Install::Manual, "windows-x86_64", &cfg).unwrap(), None);
        let _ = std::fs::remove_dir_all(&cfg);
    }

    #[test]
    fn apply_command_waits_then_installs() {
        let r = Ready { version: "0.2.0".into(), step: Step::Installer { setup: PathBuf::from(r"C:\cfg\updates\cosmo-0.2.0-setup.exe") } };
        let (prog, args) = apply_command(&r, 42, Some(Path::new(r"C:\Apps\Cosmo's\cosmo-desktop.exe")), "windows");
        assert_eq!(prog, "powershell");
        let script = args.last().unwrap();
        assert!(script.starts_with("Wait-Process -Id 42"));
        assert!(script.contains(r"Start-Process -FilePath 'C:\cfg\updates\cosmo-0.2.0-setup.exe' -ArgumentList '/S' -Wait"));
        assert!(script.ends_with(r"Start-Process -FilePath 'C:\Apps\Cosmo''s\cosmo-desktop.exe'"));
        let (_, args) = apply_command(&r, 42, None, "windows");
        assert!(!args.last().unwrap().contains("cosmo-desktop.exe"));
        let swap = Ready { version: "0.2.0".into(), step: Step::Replace { install: PathBuf::from("/Applications/Cosmo.app"), staged: PathBuf::from("/Applications/Cosmo.app.new") } };
        let (prog, args) = apply_command(&swap, 7, Some(Path::new("/Applications/Cosmo.app")), "macos");
        assert_eq!(prog, "sh");
        assert!(args[1].contains("kill -0") && args[1].contains("mv \"$1\" \"$3\"") && args[1].contains("open \"$4\""));
        let old = beside(Path::new("/Applications/Cosmo.app"), ".old").to_string_lossy().to_string();
        assert_eq!(&args[2..], ["7", "/Applications/Cosmo.app", "/Applications/Cosmo.app.new", old.as_str(), "/Applications/Cosmo.app"]);
        let (_, args) = apply_command(&swap, 7, None, "linux");
        assert_eq!(args.last().unwrap(), "");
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
    fn prefs_default_to_check_and_stable() {
        let p: UpdatePrefs = serde_json::from_str("{}").unwrap();
        assert_eq!((p.mode, p.channel, p.delay_days), (UpdateMode::Check, Channel::Stable, 0));
        let p: UpdatePrefs = serde_json::from_str(r#"{"mode":"auto","channel":"preview","delay_days":500}"#).unwrap();
        assert_eq!((p.mode, p.channel, p.delay_secs()), (UpdateMode::Auto, Channel::Preview, 90 * 86_400));
    }
}
