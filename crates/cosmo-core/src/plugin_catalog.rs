//! Cosmo's own plugins come from the `cosmo-plugins` repository
//! (<https://github.com/cosmoloom-ai/cosmo-plugins>, a submodule of this one):
//!
//! ```text
//! catalog.toml                     version, min_cosmo_version, plugin order
//! references/<name>.md             reference files shared by several skills
//! <plugin>/cosmo-plugin.toml       the plugin's manifest (skills only)
//! <plugin>/skills/<skill>/SKILL.md name, description, references; the playbook
//! ```
//!
//! The build bundles the catalog it was made with ([`bundled`]), so the
//! plugins work offline and on first start. [`CatalogHome::update`] fetches
//! the repository's latest commit; when its catalog is valid, fits this
//! Cosmo and has a newer `version`, it is kept under Cosmo's config folder
//! (`plugins/catalog/<commit>/`, `plugins/catalog/current.json`) and
//! [`current`] uses it from then on. A later Cosmo that bundles a newer
//! catalog uses its own again.
//!
//! An update is fetched without an install preview, so the catalog may hold
//! skills only: a manifest with hooks, builds, startup commands, actions,
//! panes or link handlers is refused (those belong to plugins the user
//! installs and reviews, [`crate::user_plugins`]).

use crate::plugins::{PluginManifest, check_min_version};
use crate::skills::{Skill, SkillSource};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};

/// Where updates come from.
pub const REPO: &str = "https://github.com/cosmoloom-ai/cosmo-plugins";

mod files {
    include!(concat!(env!("OUT_DIR"), "/bundled_plugins.rs"));
}

#[derive(Deserialize)]
struct CatalogFile {
    version: String,
    #[serde(default)]
    min_cosmo_version: Option<String>,
    plugins: Vec<String>,
}

/// Where the catalog in use came from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Origin {
    /// The copy this Cosmo was built with.
    Bundled,
    /// Fetched from the repository by an update (its commit).
    Updated { commit: String },
}

#[derive(Clone, Debug)]
pub struct Catalog {
    pub version: String,
    pub min_cosmo_version: Option<String>,
    pub origin: Origin,
    /// In `catalog.toml`'s order.
    pub plugins: Vec<PluginManifest>,
    /// Every skill of every plugin ([`SkillSource::BuiltIn`]).
    pub skills: Vec<Skill>,
    references: BTreeMap<String, String>,
}

impl Catalog {
    /// A catalog from its files (`path inside the catalog` → text), checked:
    /// every listed plugin and skill exists, skills have a name and a
    /// description, references resolve, names are unique, and plugins carry
    /// skills only.
    pub fn parse(files: &BTreeMap<String, String>, origin: Origin) -> Result<Self> {
        let index: CatalogFile = toml::from_str(files.get("catalog.toml").context("catalog.toml missing")?).context("catalog.toml is not valid")?;
        if index.version.trim().is_empty() {
            bail!("catalog.toml has no version");
        }
        let references: BTreeMap<String, String> = files
            .iter()
            .filter_map(|(path, text)| {
                let name = path.strip_prefix("references/")?.strip_suffix(".md")?;
                (!name.contains('/')).then(|| (name.to_string(), text.clone()))
            })
            .collect();
        let mut plugins = vec![];
        let mut skills: Vec<Skill> = vec![];
        for id in &index.plugins {
            let file = format!("{id}/cosmo-plugin.toml");
            let text = files.get(&file).with_context(|| format!("{file} missing"))?;
            let mut manifest: PluginManifest = toml::from_str(text).with_context(|| format!("{file} is not a valid manifest"))?;
            if manifest.id.is_empty() {
                manifest.id = id.clone();
            }
            if &manifest.id != id {
                bail!("{file} has id `{}`, not `{id}`", manifest.id);
            }
            if !(manifest.hooks.is_empty() && manifest.build.is_empty() && manifest.startup.is_empty() && manifest.actions.is_empty() && manifest.panes.is_empty() && manifest.link_handlers.is_empty()) {
                bail!("{file}: catalog plugins carry skills only (no commands)");
            }
            for name in &manifest.skills {
                // Skill names become folder names in every workspace.
                if !crate::skills::valid_name(name) {
                    bail!("{id}/cosmo-plugin.toml: `{name}` can't name a skill (lowercase letters, digits, `.`, `_`, `-`)");
                }
                let file = format!("{id}/skills/{name}/SKILL.md");
                let text = files.get(&file).with_context(|| format!("{file} missing"))?;
                let skill = Skill::parse(text, SkillSource::BuiltIn, name);
                if &skill.name != name || skill.description.trim().is_empty() {
                    bail!("{file} needs `name: {name}` and a description");
                }
                if let Some(r) = skill.references.iter().find(|r| !references.contains_key(*r)) {
                    bail!("{file} names the reference `{r}`, which is not in references/");
                }
                if skills.iter().any(|s| &s.name == name) {
                    bail!("the skill `{name}` is in two plugins");
                }
                skills.push(skill);
            }
            plugins.push(manifest);
        }
        Ok(Self { version: index.version.trim().to_string(), min_cosmo_version: index.min_cosmo_version, origin, plugins, skills, references })
    }

    /// A catalog from a folder (a checkout of the repository).
    pub fn from_dir(dir: &Path, origin: Origin) -> Result<Self> {
        let mut files = BTreeMap::new();
        read_tree(dir, dir, &mut files)?;
        Self::parse(&files, origin)
    }

    /// The text of a shared reference file.
    pub fn reference(&self, name: &str) -> Option<&str> {
        self.references.get(name).map(String::as_str)
    }
}

/// The catalog's `.md` and `.toml` files (as the build bundles them).
fn read_tree(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) -> Result<()> {
    for entry in fs::read_dir(dir).with_context(|| format!("could not read {}", dir.display()))? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_dir() {
            read_tree(root, &path, out)?;
        } else if kind.is_file() && (name.ends_with(".md") || name.ends_with(".toml")) {
            let rel = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
            out.insert(rel, fs::read_to_string(&path)?.replace("\r\n", "\n"));
        }
    }
    Ok(())
}

/// The catalog this Cosmo was built with.
pub fn bundled() -> &'static Catalog {
    static BUNDLED: OnceLock<Catalog> = OnceLock::new();
    BUNDLED.get_or_init(|| {
        let files = files::FILES.iter().map(|(p, t)| (p.to_string(), t.replace("\r\n", "\n"))).collect();
        Catalog::parse(&files, Origin::Bundled).expect("the bundled cosmo-plugins catalog is valid")
    })
}

static CURRENT: RwLock<Option<Arc<Catalog>>> = RwLock::new(None);

/// The catalog in use: an update that is newer than the bundled one, else
/// the bundled one.
pub fn current() -> Arc<Catalog> {
    if let Some(c) = CURRENT.read().ok().and_then(|c| c.clone()) {
        return c;
    }
    let c = Arc::new(CatalogHome::user().pick());
    if let Ok(mut slot) = CURRENT.write() {
        *slot = Some(c.clone());
    }
    c
}

/// Read the catalog again (after an update or a reset).
pub fn reload() {
    if let Ok(mut slot) = CURRENT.write() {
        *slot = None;
    }
}

/// `current.json`: which fetched commit is in use.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Pointer {
    commit: String,
    version: String,
}

/// What an update did.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The repository has nothing newer than `version`.
    UpToDate { version: String },
    Updated { from: String, to: String },
}

/// Where fetched catalogs are kept, and the repository they come from.
pub struct CatalogHome {
    dir: PathBuf,
    repo: String,
}

impl CatalogHome {
    /// Under Cosmo's config folder; `COSMO_PLUGINS_REPO` names another
    /// repository (a fork, or a local one for testing).
    pub fn user() -> Self {
        let repo = std::env::var("COSMO_PLUGINS_REPO").ok().filter(|r| !r.trim().is_empty()).unwrap_or_else(|| REPO.to_string());
        Self::at(crate::config::AppConfig::dir().join("plugins").join("catalog"), repo)
    }

    pub fn at(dir: impl Into<PathBuf>, repo: impl Into<String>) -> Self {
        Self { dir: dir.into(), repo: repo.into() }
    }

    fn pointer_file(&self) -> PathBuf {
        self.dir.join("current.json")
    }

    /// The fetched catalog in use, if one is kept and still valid here.
    pub fn updated(&self) -> Option<Catalog> {
        let p: Pointer = crate::store::read_json(&self.pointer_file());
        if p.commit.is_empty() || p.commit.contains(['/', '\\', '.']) {
            return None;
        }
        let c = Catalog::from_dir(&self.dir.join(&p.commit), Origin::Updated { commit: p.commit.clone() }).ok()?;
        check_min_version(c.min_cosmo_version.as_deref()).ok()?;
        Some(c)
    }

    /// The fetched catalog when it is newer than the bundled one, else the bundled one.
    fn pick(&self) -> Catalog {
        match self.updated() {
            Some(c) if crate::update::newer(&c.version, &bundled().version) => c,
            _ => bundled().clone(),
        }
    }

    /// Fetch the repository's latest catalog and use it when it is newer
    /// than the one in use. A catalog that is not valid, or needs a newer
    /// Cosmo, is an error and changes nothing.
    pub fn update(&self) -> Result<Outcome> {
        let now = self.pick();
        let tmp = self.dir.join("tmp");
        fs::create_dir_all(&tmp)?;
        let stage = tmp.join(format!("fetch-{}-{}", std::process::id(), crate::session::new_uuid()));
        let result = self.fetch_into(&stage, &now);
        if !matches!(result, Ok(Some(_))) {
            let _ = fs::remove_dir_all(&stage);
        }
        let Some(fetched) = result? else {
            return Ok(Outcome::UpToDate { version: now.version });
        };
        let Origin::Updated { commit } = &fetched.origin else { unreachable!() };
        let dest = self.dir.join(commit);
        if dest.exists() {
            fs::remove_dir_all(&dest)?;
        }
        fs::rename(&stage, &dest).with_context(|| format!("could not keep the catalog in {}", dest.display()))?;
        let _ = fs::remove_dir_all(dest.join(".git"));
        crate::store::write_json(&self.pointer_file(), &Pointer { commit: commit.clone(), version: fetched.version.clone() })?;
        // Older fetched catalogs are no longer needed.
        for entry in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if entry.path().is_dir() && name != *commit && name != "tmp" {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
        Ok(Outcome::Updated { from: now.version, to: fetched.version })
    }

    /// Fetch into `stage`; the catalog there when it is valid, fits this
    /// Cosmo and is newer than `now`.
    fn fetch_into(&self, stage: &Path, now: &Catalog) -> Result<Option<Catalog>> {
        // A fresh folder of Cosmo's own: no workspace's git runs.
        let commit = crate::git::user_asked(|| {
            crate::user_plugins::git_checkout(&self.repo, None, stage).with_context(|| format!("could not fetch {}", self.repo))?;
            crate::user_plugins::git(stage, &["rev-parse", "HEAD"])
        })?;
        let fetched = Catalog::from_dir(stage, Origin::Updated { commit }).context("the fetched catalog is not valid")?;
        check_min_version(fetched.min_cosmo_version.as_deref())?;
        Ok(crate::update::newer(&fetched.version, &now.version).then_some(fetched))
    }

    /// Go back to the bundled catalog (the fetched ones are removed).
    pub fn reset(&self) -> Result<()> {
        if self.dir.exists() {
            fs::remove_dir_all(&self.dir).with_context(|| format!("could not remove {}", self.dir.display()))?;
        }
        Ok(())
    }
}

/// Update from the repository and use the result at once ([`current`]).
pub fn update() -> Result<Outcome> {
    let out = CatalogHome::user().update();
    reload();
    out
}

/// Back to the catalog this Cosmo was built with.
pub fn reset() -> Result<()> {
    let out = CatalogHome::user().reset();
    reload();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(crate::model::new_id(name));
        fs::create_dir_all(&d).unwrap();
        d
    }

    /// The bundled catalog as files, to change for a test.
    fn bundled_files() -> BTreeMap<String, String> {
        files::FILES.iter().map(|(p, t)| (p.to_string(), t.replace("\r\n", "\n"))).collect()
    }

    fn write_tree(dir: &Path, files: &BTreeMap<String, String>) {
        for (rel, text) in files {
            let p = dir.join(rel);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, text).unwrap();
        }
    }

    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git").args(args).current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").status().unwrap().success();
        assert!(ok, "git {args:?}");
    }

    /// A local repository holding `files` (one commit).
    fn repo_with(files: &BTreeMap<String, String>) -> PathBuf {
        let dir = scratch("catalog-repo");
        write_tree(&dir, files);
        git(&dir, &["init", "-q"]);
        git(&dir, &["add", "-A"]);
        git(&dir, &["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "catalog"]);
        dir
    }

    fn with_version(version: &str) -> BTreeMap<String, String> {
        let mut f = bundled_files();
        let cat = f.get_mut("catalog.toml").unwrap();
        *cat = cat.replace(&format!("\nversion = \"{}\"", bundled().version), &format!("\nversion = \"{version}\""));
        f
    }

    #[test]
    fn the_bundled_catalog_has_every_plugin_and_skill() {
        let c = bundled();
        assert_eq!(c.origin, Origin::Bundled);
        let ids: Vec<&str> = c.plugins.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["cosmo-core", "design-flow", "uml-studio", "ui-design", "api-contracts", "standards-guard", "git-flow", "devices"]);
        assert_eq!(c.skills.len(), 18);
        let uml = c.skills.iter().find(|s| s.name == "cosmo-uml").unwrap();
        assert_eq!(uml.references, ["diagram-format", "diagram-selection"]);
        assert!(uml.description.starts_with("Create and update UML diagrams"));
        assert!(uml.body.starts_with("# cosmo-uml"), "the body is the playbook, not the front matter");
        assert!(c.reference("diagram-format").is_some_and(|t| !t.is_empty()));
    }

    /// Agents read a skill's front matter as YAML: every bundled one must
    /// be valid (an unquoted `: ` in a description is not), and so must
    /// what Cosmo writes for it.
    #[test]
    fn every_bundled_front_matter_is_valid_yaml() {
        let files = bundled_files();
        let skill_files: Vec<_> = files.iter().filter(|(p, _)| p.ends_with("/SKILL.md")).collect();
        assert_eq!(skill_files.len(), bundled().skills.len());
        for (path, text) in skill_files {
            let front = text.strip_prefix("---").and_then(|r| r.split("\n---").next()).unwrap_or_else(|| panic!("{path} has no front matter"));
            let yaml: serde_yaml::Mapping = serde_yaml::from_str(front).unwrap_or_else(|e| panic!("{path}: front matter is not valid YAML: {e}"));
            let skill = bundled().skills.iter().find(|s| path.ends_with(&format!("/skills/{}/SKILL.md", s.name))).unwrap();
            assert_eq!(yaml.get("name").and_then(|v| v.as_str()), Some(skill.name.as_str()), "{path}");
            assert_eq!(yaml.get("description").and_then(|v| v.as_str()), Some(skill.description.as_str()), "{path}");
            let written = skill.to_markdown();
            let front = written.trim_start_matches("---\n").split("\n---").next().unwrap();
            let yaml: serde_yaml::Mapping = serde_yaml::from_str(front).unwrap_or_else(|e| panic!("{path} as Cosmo writes it: {e}"));
            assert_eq!(yaml.get("description").and_then(|v| v.as_str()), Some(skill.description.as_str()), "{path}");
        }
    }

    #[test]
    fn a_broken_catalog_is_refused() {
        let mut missing_skill = bundled_files();
        missing_skill.retain(|p, _| p != "ui-design/skills/cosmo-ux/SKILL.md");
        assert!(Catalog::parse(&missing_skill, Origin::Bundled).unwrap_err().to_string().contains("cosmo-ux"));

        let mut bad_ref = bundled_files();
        bad_ref.retain(|p, _| p != "references/ux-screens.md");
        assert!(format!("{:#}", Catalog::parse(&bad_ref, Origin::Bundled).unwrap_err()).contains("ux-screens"));

        // Catalog plugins may not run anything: an update is not previewed.
        let mut hook = bundled_files();
        hook.get_mut("ui-design/cosmo-plugin.toml").unwrap().push_str("\n[[hooks]]\nevent = \"task_done\"\ncommand = \"echo hi\"\n");
        assert!(Catalog::parse(&hook, Origin::Bundled).unwrap_err().to_string().contains("skills only"));

        // A skill name is a folder name in every workspace: `..` never is.
        let mut dots = bundled_files();
        let toml = dots.get_mut("ui-design/cosmo-plugin.toml").unwrap();
        *toml = toml.replace("\"cosmo-ux\"", "\"..\"");
        dots.insert("ui-design/skills/../SKILL.md".into(), "---\nname: ..\ndescription: d\n---\n".into());
        assert!(Catalog::parse(&dots, Origin::Bundled).unwrap_err().to_string().contains("can't name a skill"));
    }

    #[test]
    fn an_update_is_used_only_when_newer_and_a_reset_goes_back() {
        let home_dir = scratch("catalog-home");
        // Same version as bundled: nothing to do.
        let same = repo_with(&bundled_files());
        let home = CatalogHome::at(&home_dir, same.to_string_lossy());
        assert_eq!(home.update().unwrap(), Outcome::UpToDate { version: bundled().version.clone() });
        assert!(home.updated().is_none());

        // A newer one is kept and picked.
        let mut newer = with_version("99.0.0");
        let protocol = newer.get_mut("cosmo-core/skills/cosmo-protocol/SKILL.md").unwrap();
        protocol.push_str("\nUpdated playbook line.\n");
        let repo = repo_with(&newer);
        let home = CatalogHome::at(&home_dir, repo.to_string_lossy());
        assert_eq!(home.update().unwrap(), Outcome::Updated { from: bundled().version.clone(), to: "99.0.0".into() });
        let picked = home.pick();
        assert_eq!(picked.version, "99.0.0");
        assert!(matches!(picked.origin, Origin::Updated { .. }));
        assert!(picked.skills.iter().find(|s| s.name == "cosmo-protocol").unwrap().body.contains("Updated playbook line."));
        assert!(!home_dir.join("tmp").read_dir().unwrap().any(|_| true), "no staging left behind");
        // Fetching the same commit again: up to date.
        assert_eq!(home.update().unwrap(), Outcome::UpToDate { version: "99.0.0".into() });

        home.reset().unwrap();
        assert_eq!(home.pick().origin, Origin::Bundled);
        for d in [home_dir, same, repo] {
            let _ = fs::remove_dir_all(d);
        }
    }

    #[test]
    fn an_update_that_needs_a_newer_cosmo_or_is_broken_changes_nothing() {
        let home_dir = scratch("catalog-home");
        let mut future = with_version("99.0.0");
        let cat = future.get_mut("catalog.toml").unwrap();
        *cat = cat.replace("min_cosmo_version = \"0.1.0\"", "min_cosmo_version = \"999.0.0\"");
        let repo = repo_with(&future);
        let home = CatalogHome::at(&home_dir, repo.to_string_lossy());
        assert!(format!("{:#}", home.update().unwrap_err()).contains("requires Cosmo 999.0.0"));
        assert_eq!(home.pick().origin, Origin::Bundled);

        let mut broken = with_version("99.0.0");
        broken.remove("devices/cosmo-plugin.toml");
        let repo2 = repo_with(&broken);
        let home = CatalogHome::at(&home_dir, repo2.to_string_lossy());
        assert!(format!("{:#}", home.update().unwrap_err()).contains("not valid"));
        assert_eq!(home.pick().origin, Origin::Bundled);
        assert!(!home_dir.join("tmp").read_dir().unwrap().any(|_| true), "the failed fetch is cleaned up");
        for d in [home_dir, repo, repo2] {
            let _ = fs::remove_dir_all(d);
        }
    }
}
