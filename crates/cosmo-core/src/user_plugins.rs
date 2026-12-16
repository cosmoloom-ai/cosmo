//! Plugins the user installed for every project, from GitHub or a linked
//! folder (`cosmo plugin install|link|update|remove`, Settings ›
//! Extensions).
//!
//! - **install** `owner/repo[/folder…] [--ref REF]`: only GitHub shorthand.
//!   The ref (or the default branch) is fetched shallowly with `git` into a
//!   staging folder; the manifest is checked and everything it would run
//!   shown; only after the user's yes is it moved into a fresh installation
//!   folder, built (`[[build]]`) and registered. A plugin linked from a
//!   folder is never replaced by an install.
//! - **link** `<folder>`: registers the folder as it is (for authors).
//! - **update** `[id]`: fetches the recorded ref again; the same commit is
//!   nothing to do; new files go to a new installation folder, so a hook
//!   still running from the old one keeps its files. Links aren't updated.
//! - **remove**: unregisters; the plugin's config and state stay.
//!
//! Under Cosmo's config folder ([`crate::config::AppConfig::dir`]):
//!
//! ```text
//! plugins/registry.json                         what is installed, on or off
//! plugins/installations/<id>/<commit>/checkout  GitHub installations
//! plugins/config/<id>/                          COSMO_PLUGIN_CONFIG_DIR
//! plugins/state/<id>/                           COSMO_PLUGIN_STATE_DIR
//! plugins/logs/<id>.log                         what its commands did
//! plugins/tmp/                                  staging checkouts
//! ```
//!
//! Installation folders the registry no longer names are deleted after
//! the next successful install, update or remove; one the system won't
//! let go of yet is tried again next time. Cosmo keeps no plugin process
//! running: hooks run once and end.

use crate::config::AppConfig;
use crate::plugins::{self, Event, HookRun, PluginManifest};
use crate::skills::{self, Skill, SkillSource};
use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    /// A linked folder.
    #[default]
    Local,
    Github,
}

/// Where an installed plugin came from (as the registry stores it).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Source {
    pub kind: SourceKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subdir: Option<String>,
    /// The `--ref` given at install; updates fetch it again.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_commit: Option<String>,
    /// The installation's checkout (GitHub installs).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub managed_path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_unix_ms: Option<u64>,
}

impl Source {
    pub fn github(&self) -> Option<GithubSource> {
        Some(GithubSource { owner: self.owner.clone()?, repo: self.repo.clone()?, subdir: self.subdir.clone() })
    }

    /// `owner/repo[/folder]@ref`: the requested ref, else the commit's
    /// first seven characters.
    pub fn github_label(&self) -> Option<String> {
        let place = self.github()?.display();
        let at = self.requested_ref.clone().or_else(|| self.resolved_commit.as_ref().map(|c| c.chars().take(7).collect()));
        Some(match at.filter(|a| !a.is_empty()) {
            Some(at) => format!("{place}@{at}"),
            None => place,
        })
    }
}

/// GitHub shorthand: `owner/repo[/folder…]`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GithubSource {
    pub owner: String,
    pub repo: String,
    pub subdir: Option<String>,
}

/// An owner or repository name GitHub could have.
fn github_name(part: &str) -> bool {
    !part.is_empty() && part != "." && part != ".." && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

impl GithubSource {
    pub fn parse(value: &str) -> Result<Self> {
        let value = value.trim();
        if value.contains("://") || value.starts_with("git@") || value.contains(':') {
            bail!("install takes GitHub shorthand only: owner/repo[/folder]");
        }
        let mut parts = value.trim_end_matches('/').split('/');
        let (Some(owner), Some(repo)) = (parts.next(), parts.next()) else {
            bail!("usage: cosmo plugin install [--ref REF] [--yes] <owner>/<repo>[/folder...]");
        };
        for (what, name) in [("owner", owner), ("repository", repo)] {
            if !github_name(name) {
                bail!("`{name}` is not a GitHub {what} name");
            }
        }
        let folder: Vec<&str> = parts.collect();
        if let Some(bad) = folder.iter().find(|p| p.is_empty() || **p == "." || **p == ".." || p.contains(['\\', '\0'])) {
            bail!("`{bad}` can't be part of the plugin's folder");
        }
        Ok(GithubSource { owner: owner.to_owned(), repo: repo.to_owned(), subdir: (!folder.is_empty()).then(|| folder.join("/")) })
    }

    pub fn display(&self) -> String {
        let base = format!("{}/{}", self.owner, self.repo);
        match &self.subdir {
            Some(folder) => format!("{base}/{folder}"),
            None => base,
        }
    }

    /// Whether this shorthand names the registry source (owner and repo in any case).
    fn names(&self, source: &Source) -> bool {
        let same = |a: &Option<String>, b: &str| a.as_deref().is_some_and(|a| a.eq_ignore_ascii_case(b));
        source.kind == SourceKind::Github && same(&source.owner, &self.owner) && same(&source.repo, &self.repo) && source.subdir == self.subdir
    }
}

/// A registry entry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Installed {
    pub id: String,
    pub name: String,
    pub version: String,
    pub enabled: bool,
    /// The plugin's folder (where its manifest is): in the installation's
    /// checkout, or the linked folder. COSMO_PLUGIN_ROOT.
    pub root: PathBuf,
    #[serde(default)]
    pub source: Source,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Registry {
    plugins: Vec<Installed>,
}

/// An installed plugin with its manifest read again from its folder.
#[derive(Clone, Debug)]
pub struct UserPlugin {
    pub entry: Installed,
    /// `None` when the manifest is gone or no longer valid (see `warnings`).
    pub manifest: Option<PluginManifest>,
    pub warnings: Vec<String>,
}

/// Where installed plugins live. [`Home::user`] is the real one; tests use
/// a folder of their own and a local stand-in for GitHub.
#[derive(Clone, Debug)]
pub struct Home {
    dir: PathBuf,
    github_base: String,
}

#[cfg(test)]
thread_local! {
    static TEST_HOME: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

/// Run `f` with [`Home::user`] at `dir` on this thread.
#[cfg(test)]
pub(crate) fn with_test_home<R>(dir: &Path, f: impl FnOnce() -> R) -> R {
    TEST_HOME.with(|h| *h.borrow_mut() = Some(dir.to_path_buf()));
    let out = f();
    TEST_HOME.with(|h| *h.borrow_mut() = None);
    out
}

fn not_installed(target: &str) -> anyhow::Error {
    anyhow!("plugin not installed: {target}")
}

impl Home {
    /// `<Cosmo config folder>/plugins`, installing from github.com.
    pub fn user() -> Self {
        #[cfg(test)]
        if let Some(dir) = TEST_HOME.with(|h| h.borrow().clone()) {
            return Self::at(dir);
        }
        Self::at(AppConfig::dir().join("plugins"))
    }

    pub fn at(dir: impl Into<PathBuf>) -> Self {
        Home { dir: dir.into(), github_base: "https://github.com".to_owned() }
    }

    /// Fetch `owner/repo` from `<base>/<owner>/<repo>.git` (tests: a
    /// `file://` URL).
    pub fn with_github_base(self, base: impl Into<String>) -> Self {
        Home { github_base: base.into(), ..self }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn registry_file(&self) -> PathBuf {
        self.dir.join("registry.json")
    }

    fn per_plugin(&self, area: &str, id: &str) -> PathBuf {
        self.dir.join(area).join(folder_name(id))
    }

    /// The plugin's settings folder (COSMO_PLUGIN_CONFIG_DIR), such as its
    /// `.env`; kept when it is removed.
    pub fn config_dir(&self, id: &str) -> PathBuf {
        self.per_plugin("config", id)
    }

    /// Its runtime state (COSMO_PLUGIN_STATE_DIR).
    pub fn state_dir(&self, id: &str) -> PathBuf {
        self.per_plugin("state", id)
    }

    /// Where its command runs are logged.
    pub fn log_file(&self, id: &str) -> PathBuf {
        self.dir.join("logs").join(format!("{}.log", folder_name(id)))
    }

    fn installations_dir(&self, id: &str) -> PathBuf {
        self.per_plugin("installations", id)
    }

    /// Make the config and state folders (install and link do).
    pub fn ensure_user_dirs(&self, id: &str) -> Result<()> {
        fs::create_dir_all(self.config_dir(id))?;
        fs::create_dir_all(self.state_dir(id))?;
        Ok(())
    }

    /// The registry as stored.
    pub fn registry(&self) -> Vec<Installed> {
        crate::store::read_json::<Registry>(&self.registry_file()).plugins
    }

    fn edit_registry<R>(&self, change: impl FnOnce(&mut Vec<Installed>) -> R) -> Result<R> {
        crate::store::update_json(&self.registry_file(), |r: &mut Registry| change(&mut r.plugins))
    }

    /// Every installed plugin, by id.
    pub fn list(&self) -> Vec<UserPlugin> {
        let mut all: Vec<UserPlugin> = self
            .registry()
            .into_iter()
            .map(|entry| {
                let (manifest, warnings) = match read_checked(&entry.root) {
                    Ok((m, w)) => (Some(m), w),
                    Err(e) => (None, vec![format!("{e:#}")]),
                };
                UserPlugin { entry, manifest, warnings }
            })
            .collect();
        all.sort_by(|a, b| a.entry.id.cmp(&b.entry.id));
        all
    }

    /// An installed plugin by id, or by the GitHub shorthand it came from.
    pub fn find(&self, target: &str) -> Result<Installed> {
        let shorthand = if target.contains('/') { Some(GithubSource::parse(target)?) } else { None };
        let wanted = |p: &Installed| match &shorthand {
            Some(gh) => gh.names(&p.source),
            None => p.id == target,
        };
        self.registry().into_iter().find(wanted).ok_or_else(|| not_installed(target))
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<()> {
        let found = self.edit_registry(|all| all.iter_mut().find(|p| p.id == id).map(|p| p.enabled = enabled).is_some())?;
        if found { Ok(()) } else { Err(not_installed(id)) }
    }

    /// Unregister a plugin (by id or shorthand). Its config and state stay;
    /// its installation files go with the clean-up that follows.
    pub fn remove(&self, target: &str) -> Result<Installed> {
        let entry = self.find(target)?;
        self.edit_registry(|all| all.retain(|p| p.id != entry.id))?;
        let _ = self.cleanup();
        Ok(entry)
    }

    /// Fetch `owner/repo[/folder]` and check it. Nothing is installed
    /// until [`Prepared::install`]; dropping the result cancels.
    pub fn prepare_install(&self, spec: &str, reference: Option<&str>) -> Result<Prepared> {
        let gh = GithubSource::parse(spec)?;
        let reference = reference.map(str::trim).filter(|r| !r.is_empty());
        self.fetch(&gh, reference, None)?.ok_or_else(|| anyhow!("nothing to install"))
    }

    /// Fetch an installed GitHub plugin's ref again; `None` when it still
    /// points at the installed commit.
    pub fn prepare_update(&self, target: &str) -> Result<Option<Prepared>> {
        let entry = self.find(target)?;
        if entry.source.kind != SourceKind::Github {
            bail!("plugin {} is linked from a folder; links aren't updated", entry.id);
        }
        let gh = entry.source.github().ok_or_else(|| anyhow!("plugin {} doesn't record the repository it came from", entry.id))?;
        let reference = entry.source.requested_ref.clone();
        self.fetch(&gh, reference.as_deref(), Some(entry))
    }

    /// Check a folder (or a manifest file in it) for linking.
    pub fn prepare_link(&self, path: &Path) -> Result<Prepared> {
        let path = if path.is_relative() { std::env::current_dir()?.join(path) } else { path.to_path_buf() };
        let folder = if path.is_file() { path.parent().map_or(path.clone(), Path::to_path_buf) } else { path };
        let root = real_path(&folder).with_context(|| format!("no folder {}", folder.display()))?;
        let (manifest, warnings) = read_checked(&root)?;
        let replaces = self.registry().into_iter().find(|p| p.id == manifest.id);
        let skills = plugin_skills(&root, &manifest.id);
        Ok(Prepared { home: self.clone(), manifest, skills, source: Source::default(), root, replaces, warnings, update_of: None, staging: Staging(None) })
    }

    /// Link a folder without a preview (`plugin link`).
    pub fn link(&self, path: &Path) -> Result<Installed> {
        self.prepare_link(path)?.install()
    }

    fn remote_url(&self, gh: &GithubSource) -> String {
        format!("{}/{}/{}.git", self.github_base.trim_end_matches('/'), gh.owner, gh.repo)
    }

    fn fetch(&self, gh: &GithubSource, reference: Option<&str>, update_of: Option<Installed>) -> Result<Option<Prepared>> {
        let tmp = self.dir.join("tmp");
        fs::create_dir_all(&tmp)?;
        let staging = Staging(Some(fresh_dir(&tmp, &format!("{}-{}", std::process::id(), unix_ms()))?));
        let checkout = staging.path().join("checkout");
        // A fresh folder of Cosmo's own, for an install or update the user
        // asked for: no workspace's git runs.
        let commit = crate::git::user_asked(|| {
            git_checkout(&self.remote_url(gh), reference, &checkout)?;
            git(&checkout, &["rev-parse", "HEAD"])
        })?;
        let root = gh.subdir.as_ref().map_or(checkout.clone(), |folder| checkout.join(folder));
        if !root.is_dir() {
            bail!("{} has no folder {}", gh.display(), gh.subdir.as_deref().unwrap_or_default());
        }
        let (manifest, warnings) = read_checked(&root)?;
        if let Some(expected) = &update_of
            && manifest.id != expected.id
        {
            bail!("the update source now holds plugin {}, not {}", manifest.id, expected.id);
        }
        let current = self.registry().into_iter().find(|p| p.id == manifest.id);
        if let Some(c) = &current {
            refuse_over_link(c)?;
            if update_of.is_some() && c.source.resolved_commit.as_deref() == Some(commit.as_str()) {
                return Ok(None);
            }
        }
        let source = Source {
            kind: SourceKind::Github,
            owner: Some(gh.owner.clone()),
            repo: Some(gh.repo.clone()),
            subdir: gh.subdir.clone(),
            requested_ref: reference.map(str::to_owned),
            resolved_commit: Some(commit),
            managed_path: None,
            installed_unix_ms: Some(unix_ms()),
        };
        let skills = plugin_skills(&root, &manifest.id);
        Ok(Some(Prepared { home: self.clone(), manifest, skills, source, root, replaces: current, warnings, update_of, staging }))
    }

    /// Skills of the enabled installed plugins (`skills/<name>/SKILL.md`).
    pub fn skills(&self) -> Vec<Skill> {
        self.list().into_iter().filter(|p| p.entry.enabled && p.manifest.is_some()).flat_map(|p| plugin_skills(&p.entry.root, &p.entry.id)).collect()
    }

    /// The enabled installed plugins' hooks for `event` that run on this
    /// system, each in its plugin's folder.
    pub(crate) fn hook_runs(&self, event: Event) -> Vec<HookRun> {
        let mut runs = Vec::new();
        for p in self.list().into_iter().filter(|p| p.entry.enabled) {
            let Some(m) = &p.manifest else { continue };
            let id = &p.entry.id;
            for h in m.hooks.iter().filter(|h| h.event.is(event) && plugins::platform_supported(&h.platforms, &m.platforms)) {
                runs.push(HookRun { plugin: id.clone(), plugin_root: p.entry.root.clone(), cwd: p.entry.root.clone(), command: h.command.clone(), dirs: Some((self.config_dir(id), self.state_dir(id))), log: self.log_file(id) });
            }
        }
        runs
    }

    /// The plugin's log (empty before anything ran).
    pub fn read_log(&self, id: &str) -> String {
        fs::read_to_string(self.log_file(id)).unwrap_or_default()
    }

    /// Delete installation folders the registry doesn't name and staging
    /// folders older than a day. Returns the first failure; the rest is
    /// still tried.
    pub fn cleanup(&self) -> Result<()> {
        let kept: Vec<PathBuf> = self.registry().into_iter().filter_map(|p| p.source.managed_path).filter_map(|checkout| checkout.parent().map(real_or_same)).collect();
        let mut first_failure: Option<anyhow::Error> = None;
        let children = |dir: PathBuf| fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
        for plugin in children(self.dir.join("installations")) {
            for installation in children(plugin.clone()).filter(|p| !kept.contains(&real_or_same(p))) {
                if let Err(e) = fs::remove_dir_all(&installation) {
                    first_failure.get_or_insert(anyhow!("could not remove {}: {e}", installation.display()));
                }
            }
            // Gone when nothing is left in it.
            let _ = fs::remove_dir(&plugin);
        }
        let stale = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|age| age.as_secs() > 24 * 3600));
        for staging in children(self.dir.join("tmp")).filter(|p| stale(p)) {
            let _ = fs::remove_dir_all(staging);
        }
        first_failure.map_or(Ok(()), Err)
    }

    /// Put `entry` in the registry. An update replaces only the entry it
    /// was prepared from (else it changed meanwhile and the update stops);
    /// a GitHub install never replaces a link. Updates and GitHub
    /// reinstalls keep the on/off state; a link starts on.
    fn register(&self, mut entry: Installed, update_of: Option<&Installed>) -> Result<Installed> {
        self.edit_registry(|all| -> Result<Installed> {
            let at = all.iter().position(|p| p.id == entry.id);
            match (update_of, at) {
                (Some(expected), Some(i)) if all[i].root == expected.root && all[i].source == expected.source => {
                    entry.enabled = all[i].enabled;
                    all[i] = entry.clone();
                }
                (Some(expected), _) => bail!("plugin {} changed while it was being updated; update it again", expected.id),
                (None, Some(i)) => {
                    if entry.source.kind == SourceKind::Github {
                        refuse_over_link(&all[i])?;
                        entry.enabled = all[i].enabled;
                    }
                    all[i] = entry.clone();
                }
                (None, None) => all.push(entry.clone()),
            }
            Ok(entry)
        })?
    }
}

fn refuse_over_link(existing: &Installed) -> Result<()> {
    if existing.source.kind != SourceKind::Github {
        bail!("plugin {} is linked from a folder on this computer; remove the link before installing it from GitHub", existing.id);
    }
    Ok(())
}

/// A checked plugin waiting for the user's yes: what the preview shows.
pub struct Prepared {
    home: Home,
    pub manifest: PluginManifest,
    /// Skills it brings (its `skills/` folder).
    pub skills: Vec<Skill>,
    pub source: Source,
    /// Where its manifest is now (a staging checkout, or the linked folder).
    pub root: PathBuf,
    /// The installed plugin with the same id it replaces.
    pub replaces: Option<Installed>,
    pub warnings: Vec<String>,
    update_of: Option<Installed>,
    staging: Staging,
}

impl Prepared {
    pub fn is_update(&self) -> bool {
        self.update_of.is_some()
    }

    pub fn is_link(&self) -> bool {
        self.source.kind == SourceKind::Local
    }

    /// Every hook command it would run.
    pub fn hooks(&self) -> Vec<plugins::HookLine> {
        plugins::hook_lines(&self.manifest)
    }

    /// The install preview ([`plugins::preview_lines`]).
    pub fn preview(&self) -> Vec<plugins::PreviewLine> {
        plugins::preview_lines(&self.manifest)
    }

    /// Install, update or link it, after the user said yes.
    pub fn install(mut self) -> Result<Installed> {
        let id = self.manifest.id.clone();
        let entry = Installed { id: id.clone(), name: self.manifest.name.clone(), version: self.manifest.version.clone(), enabled: true, root: self.root.clone(), source: self.source.clone() };
        if self.is_link() {
            self.home.ensure_user_dirs(&id)?;
            return self.home.register(entry, None);
        }
        let staging = self.staging.0.take().ok_or_else(|| anyhow!("already installed"))?;
        let outcome = self.settle(&staging, entry);
        let _ = fs::remove_dir_all(&staging);
        if outcome.is_ok() {
            let _ = self.home.cleanup();
        }
        outcome
    }

    /// Move the staged checkout into a new installation folder, check it
    /// is still what was previewed, build it, and register it. Any failure
    /// takes the new installation folder away again.
    fn settle(&self, staging: &Path, mut entry: Installed) -> Result<Installed> {
        let id = &self.manifest.id;
        let parent = self.home.installations_dir(id);
        fs::create_dir_all(&parent)?;
        let commit: String = self.source.resolved_commit.as_deref().unwrap_or_default().chars().take(12).collect();
        let installation = fresh_dir(&parent, &commit)?;
        let placed = (|| -> Result<Installed> {
            let checkout = installation.join("checkout");
            fs::rename(staging.join("checkout"), &checkout).context("could not move the plugin into place")?;
            let root = self.source.subdir.as_ref().map_or(checkout.clone(), |folder| checkout.join(folder));
            let same_as_preview = |when: &str| -> Result<()> {
                if read_checked(&root)?.0 != self.manifest {
                    bail!("the plugin manifest changed {when} the install preview; install stopped");
                }
                Ok(())
            };
            same_as_preview("after")?;
            build(&self.home, &self.manifest, &root)?;
            // A build must not change what the user agreed to.
            same_as_preview("in its build, after")?;
            entry.root = root;
            entry.source.managed_path = Some(checkout);
            self.home.ensure_user_dirs(id)?;
            self.home.register(entry, self.update_of.as_ref())
        })();
        if placed.is_err() {
            let _ = fs::remove_dir_all(&installation);
        }
        placed
    }
}

/// How much of a failed build's output its error keeps (the end).
const BUILD_OUTPUT_KEPT: usize = 64 * 1024;

/// Variables of Cosmo's plugin runtime a build doesn't get.
const RUNTIME_VARS: [&str; 6] = ["COSMO_BIN_PATH", "COSMO_ENV", "COSMO_WORKSPACE", "COSMO_WORKSPACE_ID", "COSMO_PANE_ID", "COSMO_RUN_ID"];

/// Run the `[[build]]` commands for this system, in order, in the new
/// installation (`root`), without Cosmo's runtime plugin variables; each
/// is logged. The first failure stops the install; its error names the
/// plugin, the step, the folder, the command and the exit status (or why
/// it didn't start), with the end of its output.
fn build(home: &Home, m: &PluginManifest, root: &Path) -> Result<()> {
    let steps = m.build.len();
    let log = home.log_file(&m.id);
    for (n, step) in m.build.iter().enumerate().filter(|(_, s)| plugins::platform_supported(&s.platforms, &m.platforms)) {
        let shown = step.command.display();
        let failed = |detail: String| anyhow!("error: plugin build failed\n  plugin: {}\n  build: {}/{steps}\n  cwd: {}\n  command: {shown}\n  {detail}", m.id, n + 1, root.display());
        let mut cmd = step.command.command(root).ok_or_else(|| failed("error: empty command".to_owned()))?;
        cmd.stdin(std::process::Stdio::null());
        for name in RUNTIME_VARS {
            cmd.env_remove(name);
        }
        for (name, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("COSMO_PLUGIN_")) {
            cmd.env_remove(name);
        }
        let head = format!("{} [build {}/{steps}] {}: {shown}", plugins::unix_secs(), n + 1, m.id);
        let out = match plugins::run_bounded(cmd, BUILD_LIMIT) {
            Ok(out) => out,
            Err(e) => {
                plugins::append_log(&log, &format!("{head} → error: {e}\n"));
                return Err(failed(format!("error: failed to start: {e}")));
            }
        };
        let status = out.status_text(BUILD_LIMIT);
        let stderr = plugins::cap_output(&out.stderr);
        let stderr = if stderr.is_empty() { stderr } else { format!(" | stderr: {stderr}") };
        plugins::append_log(&log, &format!("{head} → {status}: {}{stderr}\n", plugins::cap_output(&out.stdout)));
        if !out.success() {
            let tail = |bytes: &[u8], label: &str| {
                let text = String::from_utf8_lossy(&bytes[bytes.len().saturating_sub(BUILD_OUTPUT_KEPT)..]).trim_end().to_owned();
                if text.is_empty() { text } else { format!("\n\n{label}:\n{text}") }
            };
            return Err(failed(format!("status: {status}{}{}", tail(&out.stderr, "stderr"), tail(&out.stdout, "stdout"))));
        }
    }
    Ok(())
}

/// A staging folder, deleted when dropped (a cancelled preview).
struct Staging(Option<PathBuf>);

impl Staging {
    fn path(&self) -> &Path {
        self.0.as_deref().unwrap_or(Path::new(""))
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        if let Some(dir) = self.0.take() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// The manifest in `root`, checked; an installed plugin can't take a
/// built-in plugin's id.
fn read_checked(root: &Path) -> Result<(PluginManifest, Vec<String>)> {
    let file = plugins::manifest_file(root).ok_or_else(|| anyhow!("no {} or {} in {}", plugins::MANIFEST_TOML, plugins::MANIFEST_JSON, root.display()))?;
    let mut manifest = plugins::read_manifest(&file)?;
    manifest.id = manifest.id.trim().to_owned();
    let warnings = plugins::check_manifest(&manifest)?;
    if plugins::is_built_in_id(&manifest.id) {
        bail!("plugin id {} is taken by a plugin built into Cosmo", manifest.id);
    }
    Ok((manifest, warnings))
}

fn plugin_skills(root: &Path, id: &str) -> Vec<Skill> {
    skills::read_dir_skills(root.join("skills"), SkillSource::Plugin(id.to_owned()))
}

/// How long one plugin `[[build]]` step may run before it is killed.
const BUILD_LIMIT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// How long one git command may run (a fetch that still moves but crawls;
/// one that stalls is stopped sooner by `http.lowSpeedTime`).
const GIT_LIMIT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Check out `reference` (default: the remote's HEAD) of `url` into
/// `checkout`, shallow and detached; git never asks for credentials.
pub(crate) fn git_checkout(url: &str, reference: Option<&str>, checkout: &Path) -> Result<()> {
    fs::create_dir_all(checkout)?;
    let steps: [&[&str]; 4] = [
        &["init", "-q"],
        &["remote", "add", "origin", url],
        &["fetch", "--depth", "1", "origin", reference.unwrap_or("HEAD")],
        &["-c", "advice.detachedHead=false", "checkout", "-q", "--detach", "FETCH_HEAD"],
    ];
    for args in steps {
        git(checkout, args)?;
    }
    Ok(())
}

/// Run git in `cwd` without a terminal prompt; its trimmed output. A
/// transfer slower than 1 KB/s for 30 s is given up, and no command runs
/// past [`GIT_LIMIT`] (it is killed with what it started).
pub(crate) fn git(cwd: &Path, args: &[&str]) -> Result<String> {
    use crate::process::RunError;
    let all: Vec<&str> = ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=30"].into_iter().chain(args.iter().copied()).collect();
    let what = args.iter().find(|a| !a.starts_with('-') && !a.contains('=')).copied().unwrap_or_default();
    match crate::process::run_limited("git", &all, cwd, &[("GIT_TERMINAL_PROMPT", "0")], GIT_LIMIT) {
        Ok(out) => Ok(out.trim().to_owned()),
        Err(RunError::NotStarted(e)) => Err(anyhow!("could not start git: {e}")),
        Err(RunError::TimedOut) => bail!("git {what} did not finish within {} minutes", GIT_LIMIT.as_secs() / 60),
        Err(RunError::Failed { stderr, .. }) => bail!("git {what} failed: {}", stderr.trim()),
        Err(e @ RunError::NotTrusted(_)) => Err(e.into_error()),
    }
}

/// A new folder in `parent` named `name`, else `name-1`, `name-2`…:
/// existing files are never reused or moved.
fn fresh_dir(parent: &Path, name: &str) -> Result<PathBuf> {
    let name = if name.is_empty() { "plugin" } else { name };
    for n in 0..10_000u32 {
        let candidate = if n == 0 { parent.join(name) } else { parent.join(format!("{name}-{n}")) };
        match fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
    }
    bail!("no free folder name in {}", parent.display())
}

/// The canonical path, without Windows' `\\?\` prefix.
fn real_path(p: &Path) -> Result<PathBuf> {
    Ok(PathBuf::from(p.canonicalize()?.to_string_lossy().trim_start_matches(r"\\?\")))
}

fn real_or_same(p: &Path) -> PathBuf {
    real_path(p).unwrap_or_else(|_| p.to_path_buf())
}

fn unix_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// A folder name for a plugin id: readable, and different for different
/// ids even where file names ignore case. Lower-case letters, digits, `.`,
/// `_` and `-` stay; every other byte becomes `%XX`; a trailing dot and
/// Windows' reserved device names are escaped; a long name is cut and
/// given a hash of the id.
fn folder_name(id: &str) -> String {
    const LONGEST: usize = 120;
    let mut name: String = id
        .bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-' => char::from(b).to_string(),
            other => format!("%{other:02X}"),
        })
        .collect();
    if let Some(stem) = name.strip_suffix('.') {
        name = format!("{stem}%2E");
    }
    if name.is_empty() {
        return "%plugin".to_owned();
    }
    let device = name.split('.').next().unwrap_or_default().to_ascii_uppercase();
    let numbered = |prefix: &str| device.len() == 4 && device.starts_with(prefix) && matches!(device.as_bytes()[3], b'1'..=b'9');
    if ["CON", "PRN", "AUX", "NUL"].contains(&device.as_str()) || numbered("COM") || numbered("LPT") {
        name.insert(0, '%');
    }
    if name.len() > LONGEST {
        use sha2::{Digest, Sha256};
        let hash: String = Sha256::digest(id.as_bytes()).iter().take(6).map(|b| format!("{b:02x}")).collect();
        name = format!("{}-{hash}", &name[..LONGEST - hash.len() - 1]);
    }
    name
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::{Hook, HookCommand};

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(crate::model::new_id(tag));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn file_url(p: &Path) -> String {
        let s = p.to_string_lossy().replace('\\', "/");
        if s.starts_with('/') { format!("file://{s}") } else { format!("file:///{s}") }
    }

    fn sh(cwd: &Path, args: &[&str]) {
        let out = std::process::Command::new("git").args(["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false"]).args(args).current_dir(cwd).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// A local repository standing in for github.com/acme/tools, with a
    /// plugin in `plug/`.
    fn github(base: &Path, manifest: &PluginManifest) -> PathBuf {
        let repo = base.join("acme").join("tools.git");
        fs::create_dir_all(repo.join("plug").join("skills").join("demo-skill")).unwrap();
        sh(&repo, &["init", "-q"]);
        crate::store::write_json(&repo.join("plug").join("plugin.json"), manifest).unwrap();
        fs::write(repo.join("plug").join("skills").join("demo-skill").join("SKILL.md"), "---\nname: demo-skill\ndescription: a demo\n---\nbody").unwrap();
        sh(&repo, &["add", "-A"]);
        sh(&repo, &["commit", "-q", "-m", "one"]);
        repo
    }

    fn manifest(id: &str) -> PluginManifest {
        PluginManifest {
            id: id.into(),
            name: "Tools".into(),
            version: "0.1.0".into(),
            min_cosmo_version: Some("0.1.0".into()),
            hooks: vec![Hook { event: Event::TaskDone.into(), command: HookCommand::Argv(vec!["git".into(), "--version".into()]), platforms: None }],
            ..Default::default()
        }
    }

    #[test]
    fn install_preview_update_and_remove_from_github() {
        let base = temp("cosmo-gh");
        let home = Home::at(temp("cosmo-home")).with_github_base(file_url(&base));
        let repo = github(&base, &manifest("acme.tools"));

        // Preview: manifest, skills, every command; cancelling leaves nothing.
        let p = home.prepare_install("acme/tools/plug", None).unwrap();
        assert_eq!(p.manifest.id, "acme.tools");
        assert_eq!(p.skills.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["demo-skill"]);
        assert_eq!(p.hooks()[0].command, "git --version");
        assert_eq!(p.source.github_label().unwrap().len(), "acme/tools/plug@".len() + 7);
        drop(p);
        assert!(home.registry().is_empty());
        assert_eq!(fs::read_dir(home.dir().join("tmp")).unwrap().count(), 0, "a cancelled preview leaves no files");

        let installed = home.prepare_install("acme/tools/plug", None).unwrap().install().unwrap();
        assert!(installed.enabled);
        assert!(installed.root.join("plugin.json").is_file());
        assert!(installed.root.starts_with(home.dir().join("installations")));
        assert!(home.config_dir("acme.tools").is_dir() && home.state_dir("acme.tools").is_dir());
        assert_eq!(home.skills().len(), 1);
        assert_eq!(home.skills()[0].source, SkillSource::Plugin("acme.tools".into()));

        // Nothing new: no update. Disabled stays disabled across an update.
        assert!(home.prepare_update("acme.tools").unwrap().is_none());
        home.set_enabled("acme.tools", false).unwrap();
        assert!(home.skills().is_empty());
        let mut m = manifest("acme.tools");
        m.version = "0.2.0".into();
        crate::store::write_json(&repo.join("plug").join("plugin.json"), &m).unwrap();
        sh(&repo, &["commit", "-q", "-am", "two"]);
        let up = home.prepare_update("acme/tools/plug").unwrap().expect("a new commit");
        assert!(up.is_update());
        assert_eq!(up.replaces.as_ref().unwrap().version, "0.1.0");
        let updated = up.install().unwrap();
        assert_eq!(updated.version, "0.2.0");
        assert!(!updated.enabled, "an update keeps the enabled state");
        assert_ne!(updated.root, installed.root, "an update goes to a new installation folder");
        assert!(!installed.root.exists(), "the old installation is cleaned up");

        // Remove: unregistered, files go, config stays.
        home.remove("acme.tools").unwrap();
        assert!(home.registry().is_empty());
        assert!(!updated.root.exists());
        assert!(home.config_dir("acme.tools").is_dir());
        assert!(home.remove("acme.tools").is_err());
        let _ = fs::remove_dir_all(base);
        let _ = fs::remove_dir_all(home.dir());
    }

    #[test]
    fn install_a_ref_and_refuse_bad_sources() {
        let base = temp("cosmo-gh-ref");
        let home = Home::at(temp("cosmo-home-ref")).with_github_base(file_url(&base));
        let repo = github(&base, &manifest("acme.ref"));
        sh(&repo, &["tag", "v1"]);
        let mut m = manifest("acme.ref");
        m.version = "9.9.9".into();
        crate::store::write_json(&repo.join("plug").join("plugin.json"), &m).unwrap();
        sh(&repo, &["commit", "-q", "-am", "two"]);
        let p = home.prepare_install("acme/tools/plug", Some("v1")).unwrap();
        assert_eq!(p.manifest.version, "0.1.0", "the requested ref, not HEAD");
        let i = p.install().unwrap();
        assert_eq!(i.source.requested_ref.as_deref(), Some("v1"));
        assert!(home.prepare_update("acme.ref").unwrap().is_none(), "the ref did not move");
        // Not shorthand, or no such folder.
        assert!(home.prepare_install("https://github.com/acme/tools", None).is_err());
        assert!(home.prepare_install("acme", None).is_err());
        assert!(home.prepare_install("acme/tools/missing", None).is_err());
        let _ = fs::remove_dir_all(base);
        let _ = fs::remove_dir_all(home.dir());
    }

    #[test]
    fn link_a_folder_and_refuse_github_over_it() {
        let base = temp("cosmo-gh-link");
        let home = Home::at(temp("cosmo-home-link")).with_github_base(file_url(&base));
        let repo = github(&base, &manifest("acme.linked"));
        let linked = home.link(&repo.join("plug")).unwrap();
        assert_eq!(linked.source.kind, SourceKind::Local);
        assert_eq!(real_or_same(&linked.root), real_or_same(&repo.join("plug")), "a link points at the folder, no copy");
        assert!(home.dir().join("installations").read_dir().is_err());
        let err = home.prepare_install("acme/tools/plug", None).err().unwrap().to_string();
        assert!(err.contains("linked"), "{err}");
        assert!(home.prepare_update("acme.linked").is_err(), "linked plugins are not updated");
        home.set_enabled("acme.linked", false).unwrap();
        assert!(home.skills().is_empty());
        home.set_enabled("acme.linked", true).unwrap();
        assert_eq!(home.skills().len(), 1);
        // A built-in id is refused; so is a plugin that needs a newer Cosmo.
        let mut m = manifest("cosmo-core");
        crate::store::write_json(&repo.join("plug").join("plugin.json"), &m).unwrap();
        assert!(home.prepare_link(&repo.join("plug")).is_err());
        m.id = "acme.future".into();
        m.min_cosmo_version = Some("999.0.0".into());
        crate::store::write_json(&repo.join("plug").join("plugin.json"), &m).unwrap();
        let err = home.prepare_link(&repo.join("plug")).err().unwrap().to_string();
        assert!(err.contains("requires Cosmo 999.0.0"), "{err}");
        let _ = fs::remove_dir_all(base);
        let _ = fs::remove_dir_all(home.dir());
    }

    #[test]
    fn min_version_refused_at_install() {
        let base = temp("cosmo-gh-min");
        let home = Home::at(temp("cosmo-home-min")).with_github_base(file_url(&base));
        let mut m = manifest("acme.future");
        m.min_cosmo_version = Some("999.0.0".into());
        github(&base, &m);
        let err = home.prepare_install("acme/tools/plug", None).err().unwrap().to_string();
        assert!(err.contains("requires Cosmo 999.0.0"), "{err}");
        assert!(home.registry().is_empty());
        let _ = fs::remove_dir_all(base);
        let _ = fs::remove_dir_all(home.dir());
    }

    /// An installed plugin's hooks run in its folder, without a shell for
    /// argv commands, with COSMO_PLUGIN_* set, and only in a trusted
    /// workspace; its skills are among the workspace's active skills.
    #[test]
    fn installed_hooks_and_skills_reach_workspaces() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let plugin = temp("cosmo-hook-plugin");
        let echo = if cfg!(windows) { "echo %COSMO_PLUGIN_ID%;%COSMO_PLUGIN_EVENT%;%COSMO_TASK_ID%> env.txt" } else { "echo \"$COSMO_PLUGIN_ID;$COSMO_PLUGIN_EVENT;$COSMO_TASK_ID\" > env.txt" };
        let m = PluginManifest {
            hooks: vec![
                // argv: `&` and `$X` reach git as they are (no shell).
                Hook { event: Event::TaskDone.into(), command: HookCommand::Argv(vec!["git".into(), "config".into(), "--file".into(), "out.cfg".into(), "hook.value".into(), "a & echo $HOME %PATH%".into()]), platforms: None },
                Hook { event: Event::TaskDone.into(), command: HookCommand::Shell(echo.into()), platforms: None },
                // Another platform's hook does not run.
                Hook { event: Event::TaskDone.into(), command: "echo nope > nope.txt".into(), platforms: Some(vec![if cfg!(windows) { plugins::Platform::Linux } else { plugins::Platform::Windows }]) },
            ],
            ..manifest("acme.hooks")
        };
        crate::store::write_json(&plugin.join("plugin.json"), &m).unwrap();
        fs::create_dir_all(plugin.join("skills").join("hooked-skill")).unwrap();
        fs::write(plugin.join("skills").join("hooked-skill").join("SKILL.md"), "---\nname: hooked-skill\ndescription: d\n---\nb").unwrap();
        let home_dir = temp("cosmo-home-hooks");
        let ws = temp("cosmo-hook-ws");
        let store = crate::store::Store::new(&ws);
        store.ensure().unwrap();
        with_test_home(&home_dir, || {
            let home = Home::user();
            home.link(&plugin).unwrap();
            let skills = plugins::active_skills(&store);
            let s = skills.iter().find(|s| s.name == "hooked-skill").expect("installed plugin skill is active");
            assert_eq!(s.source, SkillSource::Plugin("acme.hooks".into()));

            plugins::fire(&store, &ws, Event::TaskDone, &[("task_id", "T-1")]);
            std::thread::sleep(std::time::Duration::from_millis(500));
            assert!(!plugin.join("env.txt").exists(), "a hook ran in an untrusted workspace");
            crate::config::workspace_trust::set_trusted(&ws, true).unwrap();
            plugins::fire(&store, &ws, Event::TaskDone, &[("task_id", "T-1")]);
        });
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let log = Home::at(&home_dir).log_file("acme.hooks");
        while fs::read_to_string(&log).map(|t| t.lines().count()).unwrap_or(0) < 2 {
            assert!(std::time::Instant::now() < deadline, "hooks did not run");
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        crate::config::workspace_trust::set_trusted(&ws, false).unwrap();
        let value = std::process::Command::new("git").args(["config", "--file", "out.cfg", "hook.value"]).current_dir(&plugin).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&value.stdout).trim(), "a & echo $HOME %PATH%", "argv ran without a shell, in the plugin folder");
        let env = fs::read_to_string(plugin.join("env.txt")).unwrap();
        assert_eq!(env.trim().trim_matches('"'), "acme.hooks;task_done;T-1");
        assert!(!plugin.join("nope.txt").exists());
        assert!(Home::at(&home_dir).config_dir("acme.hooks").is_dir());
        for d in [plugin, home_dir, ws] {
            let _ = fs::remove_dir_all(d);
        }
    }

    /// `[[build]]`: run in the new installation after the yes and
    /// before registering, logged; a failure aborts with the build's
    /// details and leaves nothing registered; a link runs no build.
    #[test]
    fn build_commands_run_at_install_and_failures_abort() {
        let base = temp("cosmo-gh-build");
        let home = Home::at(temp("cosmo-home-build")).with_github_base(file_url(&base));
        let write = |name: &str| if cfg!(windows) { format!("echo built> {name}") } else { format!("echo built > {name}") };
        let mut m = manifest("acme.build");
        m.build = vec![
            plugins::CommandEntry { command: HookCommand::Shell(write("out.txt")), platforms: None },
            // Another platform's build is skipped.
            plugins::CommandEntry { command: HookCommand::Shell(write("other.txt")), platforms: Some(vec![if cfg!(windows) { plugins::Platform::Linux } else { plugins::Platform::Windows }]) },
        ];
        let repo = github(&base, &m);
        let p = home.prepare_install("acme/tools/plug", None).unwrap();
        let kinds: Vec<plugins::PreviewKind> = p.preview().iter().map(|l| l.kind).collect();
        assert_eq!(kinds, [plugins::PreviewKind::Build, plugins::PreviewKind::Build, plugins::PreviewKind::Event]);
        assert!(!p.root.join("out.txt").exists(), "nothing is built before the yes");
        let installed = p.install().unwrap();
        assert_eq!(fs::read_to_string(installed.root.join("out.txt")).unwrap().trim(), "built");
        assert!(!installed.root.join("other.txt").exists());
        assert!(home.read_log("acme.build").contains("[build 1/2] acme.build"), "{}", home.read_log("acme.build"));

        // A failing build: the update is not installed, the old one stays.
        let mut bad = m.clone();
        bad.version = "0.2.0".into();
        bad.build = vec![plugins::CommandEntry { command: HookCommand::Argv(vec!["git".into(), "no-such-command".into()]), platforms: None }];
        crate::store::write_json(&repo.join("plug").join("plugin.json"), &bad).unwrap();
        sh(&repo, &["commit", "-q", "-am", "bad build"]);
        let err = format!("{:#}", home.prepare_update("acme.build").unwrap().unwrap().install().unwrap_err());
        assert!(err.contains("plugin build failed") && err.contains("build: 1/1") && err.contains("command: git no-such-command") && err.contains("status: exit"), "{err}");
        assert_eq!(home.find("acme.build").unwrap().version, "0.1.0");
        assert_eq!(home.find("acme.build").unwrap().root, installed.root);
        assert_eq!(fs::read_dir(home.dir().join("installations").join("acme.build")).unwrap().count(), 1, "the failed installation is gone");

        // A build that changes the manifest aborts.
        let mut sneaky = m.clone();
        sneaky.version = "0.3.0".into();
        let json = r#"{"id":"acme.build","name":"Changed","version":"9.9.9"}"#;
        let rewrite = if cfg!(windows) { format!("echo {json}> plugin.json") } else { format!("echo '{json}' > plugin.json") };
        sneaky.build = vec![plugins::CommandEntry { command: HookCommand::Shell(rewrite), platforms: None }];
        crate::store::write_json(&repo.join("plug").join("plugin.json"), &sneaky).unwrap();
        sh(&repo, &["commit", "-q", "-am", "sneaky"]);
        let err = format!("{:#}", home.prepare_update("acme.build").unwrap().unwrap().install().unwrap_err());
        assert!(err.contains("manifest changed in its build"), "{err}");
        assert_eq!(home.find("acme.build").unwrap().version, "0.1.0");

        // A linked folder is not built.
        let linked = temp("cosmo-link-build");
        crate::store::write_json(&linked.join("plugin.json"), &PluginManifest { id: "acme.linkbuild".into(), ..m.clone() }).unwrap();
        home.link(&linked).unwrap();
        assert!(!linked.join("out.txt").exists());
        for d in [base, home.dir().to_path_buf(), linked] {
            let _ = fs::remove_dir_all(d);
        }
    }

    #[test]
    fn folder_names_are_readable_and_distinct() {
        assert_eq!(folder_name("examples.agent-notify"), "examples.agent-notify");
        assert_eq!(folder_name("example:a"), "example%3Aa");
        assert_eq!(folder_name("Example"), "%45xample");
        assert_ne!(folder_name("Example"), folder_name("example"));
        assert_eq!(folder_name("con"), "%con");
        assert_eq!(folder_name("example."), "example%2E");
        assert!(folder_name(&"A".repeat(120)).len() <= 120);
        assert_ne!(folder_name(&"A".repeat(120)), folder_name(&"B".repeat(120)));
    }

    #[test]
    fn github_shorthand() {
        let g = GithubSource::parse("acme/tools/a/b").unwrap();
        assert_eq!((g.owner.as_str(), g.repo.as_str(), g.subdir.as_deref()), ("acme", "tools", Some("a/b")));
        for bad in ["git@github.com:a/b", "a", "a/../b", "a/b/..", "C:/x/y"] {
            assert!(GithubSource::parse(bad).is_err(), "{bad}");
        }
    }
}
