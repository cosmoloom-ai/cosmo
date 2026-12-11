//! Manifest: the engineering rules agents follow, chosen per project type.
//! Optional — a workspace has no manifest until the user picks a preset.
//!
//! `.cosmo/manifest.json` holds the choices and `.cosmo/manifest.md` the
//! text agents can read. A workspace can hold several projects (a folder
//! plus one or more presets each); a file belongs to the project with the
//! most specific folder, everything else follows the workspace-wide rules.
//! Agents get only the rules of the projects their task touches. Nothing is
//! enforced: Required and Recommended only tell agents how firm a rule is.
//! The Web, Mobile and Desktop presets also fix the platform every
//! generated screen, flow and diagram is made for (`platform`).

mod catalog;
pub mod platform;
pub mod scan;

pub use catalog::{Group, Level, Preset, RULES, Rule, library_for, rule_by_code, stricter};
pub use platform::Platform;

use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Back-compat alias.
pub fn rule(code: &str) -> Option<&'static Rule> {
    rule_by_code(code)
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct RuleChoice {
    pub enabled: bool,
    pub level: Level,
    /// Project-specific extra instructions for this rule.
    pub note: String,
}

/// Rule choices for a set of presets: a rule is on when any preset turns
/// it on, at the stricter level of those presets.
pub fn rules_for(presets: &[Preset]) -> BTreeMap<String, RuleChoice> {
    library_for(presets)
        .map(|r| {
            let on: Vec<Preset> = presets.iter().copied().filter(|p| p.activates(r.code)).collect();
            let level = on.iter().map(|p| p.level_of(r)).reduce(stricter).unwrap_or(r.level);
            (r.code.to_string(), RuleChoice { enabled: !on.is_empty(), level, note: String::new() })
        })
        .collect()
}

/// One project of the workspace: its folders, presets and rules.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Project {
    pub id: String,
    pub name: String,
    /// Workspace-relative folders (`apps/web`, `fpga`); a trailing `/**` is ignored.
    pub paths: Vec<String>,
    pub presets: Vec<Preset>,
    pub rules: BTreeMap<String, RuleChoice>,
    /// Free text given to agents with this project's rules.
    pub note: String,
}

impl Project {
    pub fn new(name: &str, path: &str, presets: Vec<Preset>, taken: &[String]) -> Self {
        let base = crate::model::slug(name);
        let id = if !taken.contains(&base) { base.clone() } else { (2..).map(|n| format!("{base}-{n}")).find(|c| !taken.contains(c)).unwrap_or(base) };
        Self { id, name: name.to_string(), paths: vec![norm_path(path)], rules: rules_for(&presets), presets, note: String::new() }
    }
}

/// Where a set of rules applies: a project (index) or the workspace (`None`).
pub type Scope = Option<usize>;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Manifest {
    /// Workspace-wide presets; empty with no rules = no workspace rules.
    pub presets: Vec<Preset>,
    pub rules: BTreeMap<String, RuleChoice>,
    pub projects: Vec<Project>,
    /// Old single-preset files (`"preset": "desktop"`); read once, never written.
    #[serde(skip_serializing, rename = "preset")]
    legacy_preset: Option<String>,
}

impl Manifest {
    pub fn from_presets(presets: &[Preset]) -> Self {
        Self { presets: presets.to_vec(), rules: rules_for(presets), ..Default::default() }
    }

    /// Back-compat: a manifest from one preset.
    pub fn from_preset(preset: Preset) -> Self {
        Self::from_presets(&[preset])
    }

    /// Is there anything for agents to follow?
    pub fn in_use(&self) -> bool {
        !self.presets.is_empty() || self.rules.values().any(|c| c.enabled) || !self.projects.is_empty()
    }

    fn scope_rules(&self, scope: Scope) -> &BTreeMap<String, RuleChoice> {
        match scope.and_then(|i| self.projects.get(i)) {
            Some(p) => &p.rules,
            None => &self.rules,
        }
    }

    fn scope_rules_mut(&mut self, scope: Scope) -> &mut BTreeMap<String, RuleChoice> {
        match scope {
            Some(i) if i < self.projects.len() => &mut self.projects[i].rules,
            _ => &mut self.rules,
        }
    }

    pub fn scope_presets(&self, scope: Scope) -> &[Preset] {
        match scope.and_then(|i| self.projects.get(i)) {
            Some(p) => &p.presets,
            None => &self.presets,
        }
    }

    pub fn choice_in(&self, scope: Scope, code: &str) -> RuleChoice {
        self.scope_rules(scope).get(code).cloned().unwrap_or_default()
    }

    pub fn choice_in_mut(&mut self, scope: Scope, code: &str) -> &mut RuleChoice {
        self.scope_rules_mut(scope).entry(code.to_string()).or_default()
    }

    /// Workspace-wide choice (back-compat).
    pub fn choice(&self, code: &str) -> RuleChoice {
        self.choice_in(None, code)
    }

    pub fn choice_mut(&mut self, code: &str) -> &mut RuleChoice {
        self.choice_in_mut(None, code)
    }

    /// Replace a scope's presets and reset its rules to theirs.
    pub fn set_presets(&mut self, scope: Scope, presets: &[Preset]) {
        let rules = rules_for(presets);
        match scope {
            Some(i) if i < self.projects.len() => {
                self.projects[i].presets = presets.to_vec();
                self.projects[i].rules = rules;
            }
            _ => {
                self.presets = presets.to_vec();
                self.rules = rules;
            }
        }
    }

    /// The rules shown for a scope: general groups plus its presets' domain groups.
    pub fn offered(&self, scope: Scope) -> Vec<&'static Rule> {
        library_for(self.scope_presets(scope)).collect()
    }

    /// Rules in force in a scope, Required first, in library order.
    pub fn in_force(&self, scope: Scope) -> Vec<(&'static Rule, RuleChoice)> {
        let rules = self.scope_rules(scope);
        let mut v: Vec<(&'static Rule, RuleChoice)> =
            RULES.iter().filter_map(|r| rules.get(r.code).filter(|c| c.enabled).map(|c| (r, c.clone()))).collect();
        v.sort_by_key(|(_, c)| c.level);
        v
    }

    pub fn active_count_in(&self, scope: Scope) -> usize {
        self.scope_rules(scope).iter().filter(|(code, c)| c.enabled && rule_by_code(code).is_some()).count()
    }

    /// Rules on across the workspace and every project.
    pub fn active_count(&self) -> usize {
        self.active_count_in(None) + (0..self.projects.len()).map(|i| self.active_count_in(Some(i))).sum::<usize>()
    }

    /// The project a workspace-relative path belongs to: the most specific
    /// folder wins; on a tie, the project listed first.
    pub fn project_for(&self, path: &str) -> Option<usize> {
        let path = norm_path(path);
        let mut best: Option<(usize, usize)> = None;
        for (i, p) in self.projects.iter().enumerate() {
            for pat in &p.paths {
                let base = norm_path(pat);
                if !base.is_empty() && (path == base || path.starts_with(&format!("{base}/"))) {
                    let score = base.split('/').count() * 1000 + base.len();
                    if best.is_none_or(|(_, s)| score > s) {
                        best = Some((i, score));
                    }
                }
            }
        }
        best.map(|(i, _)| i)
    }

    /// The scopes a task touches, from the paths it works on and the
    /// folders or project names its text mentions. Every scope when
    /// nothing points anywhere.
    pub fn scopes_for(&self, text: &str, paths: &[String]) -> Vec<Scope> {
        let all: Vec<Scope> = (0..self.projects.len()).map(Some).chain(std::iter::once(None)).collect();
        if self.projects.is_empty() {
            return vec![None];
        }
        let mut hit: Vec<Scope> = Vec::new();
        for p in paths {
            let s = self.project_for(p);
            if !hit.contains(&s) {
                hit.push(s);
            }
        }
        let text: String = text.chars().take(20_000).collect::<String>().to_lowercase();
        for (i, pr) in self.projects.iter().enumerate() {
            if hit.contains(&Some(i)) {
                continue;
            }
            let mut tokens: Vec<String> = pr.paths.iter().map(|p| norm_path(p).to_lowercase()).filter(|t| t.len() >= 2).collect();
            if pr.name.trim().chars().count() >= 3 {
                tokens.push(pr.name.trim().to_lowercase());
            }
            if tokens.iter().any(|t| mentions(&text, t)) {
                hit.push(Some(i));
            }
        }
        if hit.is_empty() {
            return all;
        }
        all.into_iter().filter(|s| hit.contains(s)).collect()
    }

    fn scope_title(&self, scope: Scope) -> String {
        match scope.and_then(|i| self.projects.get(i)) {
            Some(p) => format!("{} (`{}`)", p.name, p.paths.join("`, `")),
            None if self.projects.is_empty() => "Whole workspace".into(),
            None => "Everything outside the projects above".into(),
        }
    }

    fn scope_markdown(&self, scope: Scope, heading: &str, out: &mut String) {
        let rules = self.in_force(scope);
        if rules.is_empty() {
            return;
        }
        out.push_str(&format!("\n{heading} {}\n", self.scope_title(scope)));
        if let Some(note) = scope.and_then(|i| self.projects.get(i)).map(|p| p.note.trim()).filter(|n| !n.is_empty()) {
            out.push_str(&format!("\n{note}\n"));
        }
        for level in [Level::Required, Level::Recommended] {
            let of_level: Vec<_> = rules.iter().filter(|(_, c)| c.level == level).collect();
            if of_level.is_empty() {
                continue;
            }
            out.push_str(match level {
                Level::Required => "\nRequired:\n",
                Level::Recommended => "\nRecommended:\n",
            });
            for (r, c) in of_level {
                out.push_str(&format!("- **{}** ({}): {}", r.title, r.code, r.instructions));
                if !c.note.trim().is_empty() {
                    out.push_str(&format!(" Project note: {}", c.note.trim()));
                }
                out.push('\n');
            }
        }
    }

    const INTRO: &'static str = "Required rules are firm: ask the user before you deviate from one. Recommended rules are the default; \
deviate only with a reason you state in your report.\n";

    /// The platform line agents read before the rules.
    fn platform_line(platforms: &[Platform]) -> String {
        if platforms.is_empty() {
            return String::new();
        }
        let names: Vec<&str> = platforms.iter().map(|p| p.id()).collect();
        format!(
            "\nTarget platform: {}. Design, describe and build screens, user flows and clients for this platform only; never for another \
unless the requirements name it.\n",
            names.join(" + ")
        )
    }

    /// The whole manifest as Markdown (`.cosmo/manifest.md`).
    pub fn to_markdown(&self) -> String {
        let mut md = format!("# Manifest\n\n{}{}", Self::INTRO, Self::platform_line(&self.platforms()));
        let before = md.len();
        for i in 0..self.projects.len() {
            self.scope_markdown(Some(i), "##", &mut md);
        }
        self.scope_markdown(None, "##", &mut md);
        if md.len() == before {
            md.push_str("\nNo rules are set for this workspace.\n");
        }
        md
    }

    /// The rules for an agent prompt, only for the scopes the task touches.
    pub fn prompt_for(&self, text: &str, paths: &[String]) -> Option<String> {
        if !self.in_use() {
            return None;
        }
        let scopes = self.scopes_for(text, paths);
        let mut md = format!("## Manifest\n\n{}{}", Self::INTRO, Self::platform_line(&self.platforms_in(&scopes)));
        let before = md.len();
        for scope in scopes {
            self.scope_markdown(scope, "###", &mut md);
        }
        (md.len() > before).then_some(md)
    }

    /// Bring an older file up to date: single preset → list, renamed codes.
    fn migrate(mut self) -> Self {
        if let Some(old) = self.legacy_preset.take()
            && self.presets.is_empty()
            && let Ok(p) = serde_json::from_value::<Preset>(serde_json::Value::String(old))
        {
            self.presets.push(p);
        }
        let fix = |rules: &mut BTreeMap<String, RuleChoice>| {
            for (old, new) in catalog::RENAMED {
                if let Some(c) = rules.remove(*old)
                    && !rules.contains_key(*new)
                {
                    rules.insert(new.to_string(), c);
                }
            }
        };
        fix(&mut self.rules);
        for p in &mut self.projects {
            fix(&mut p.rules);
        }
        // A hand-written file may name presets without rule choices.
        if self.rules.is_empty() && !self.presets.is_empty() {
            self.rules = rules_for(&self.presets);
        }
        for p in &mut self.projects {
            if p.rules.is_empty() && !p.presets.is_empty() {
                p.rules = rules_for(&p.presets);
            }
        }
        self
    }
}

fn norm_path(p: &str) -> String {
    let p = p.trim().replace('\\', "/");
    let mut p = p.trim_start_matches("./").to_string();
    while let Some(s) = p.strip_suffix("/**").or_else(|| p.strip_suffix('/')) {
        p = s.to_string();
    }
    p
}

/// Does `text` (lower-case) mention `token` as a whole word or path?
fn mentions(text: &str, token: &str) -> bool {
    let is_word = |c: char| c.is_alphanumeric() || c == '_' || c == '-';
    text.match_indices(token).any(|(i, _)| {
        let before = text[..i].chars().next_back();
        let after = text[i + token.len()..].chars().next();
        before.is_none_or(|c| !is_word(c) && c != '.') && after.is_none_or(|c| !is_word(c))
    })
}

const FILE: &str = "manifest.json";

/// The workspace's manifest; an empty one (not in use) when none was picked.
pub fn load(store: &Store) -> Manifest {
    if !store.path(FILE).exists() {
        return Manifest::default();
    }
    store.read_json::<Manifest>(FILE).migrate()
}

/// Save the editor's manifest, under the file's lock. When the file on disk
/// cannot be read (another program holds it, no permission) or does not
/// parse (it is kept aside first), nothing is written: what the editor shows
/// may be the defaults [`load`] fell back to, never written over real data.
pub fn save(store: &Store, manifest: &Manifest) -> Result<()> {
    store.update_json(FILE, |m: &mut Manifest| *m = manifest.clone())?;
    store.write_text("manifest.md", &manifest.to_markdown())
}

/// Remove the manifest: agents work without rules.
pub fn clear(store: &Store) -> Result<()> {
    for f in [FILE, "manifest.md"] {
        let p = store.path(f);
        if p.exists() {
            std::fs::remove_file(p)?;
        }
    }
    Ok(())
}

/// The manifest section of an agent prompt for a task, if any rules apply.
pub fn prompt_section(store: &Store, task_text: &str) -> Option<String> {
    load(store).prompt_for(task_text, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_manifest_means_no_rules() {
        let m = Manifest::default();
        assert!(!m.in_use());
        assert!(m.prompt_for("anything", &[]).is_none());
    }

    /// Saving never replaces a manifest file that does not parse: it is
    /// kept aside and the save is refused; the next save writes a fresh one.
    #[test]
    fn save_never_replaces_a_damaged_manifest() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-manifest"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        std::fs::write(store.path(FILE), "{\"projects\": [").unwrap();
        let m = Manifest::from_preset(Preset::Web);
        assert!(save(&store, &m).is_err());
        let kept = std::fs::read_dir(store.root()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("manifest.json.corrupt-")).count();
        assert_eq!(kept, 1, "the damaged file is kept aside");
        save(&store, &m).unwrap();
        assert_eq!(load(&store), m.clone().migrate());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn web_preset_requires_clean_architecture() {
        let m = Manifest::from_preset(Preset::Web);
        let c = m.choice("P-HEX");
        assert!(c.enabled && c.level == Level::Required);
        assert!(m.to_markdown().contains("P-HEX"));
    }

    #[test]
    fn domain_rules_only_in_their_presets() {
        let web = rules_for(&[Preset::Web]);
        assert!(!web.contains_key("P-EMB-MEM") && !web.contains_key("P-FPGA-CDC") && !web.contains_key("P-ML-SPLIT"));
        let fpga = rules_for(&[Preset::Fpga]);
        assert!(fpga["P-FPGA-CDC"].enabled && fpga["P-HLS-CSIM"].enabled);
        assert!(!fpga.contains_key("P-EMB-MEM"));
    }

    #[test]
    fn merged_presets_take_the_stricter_level() {
        // Desktop has Clean Architecture as Recommended, Web as Required.
        let r = rules_for(&[Preset::Desktop, Preset::Web]);
        assert_eq!(r["P-HEX"].level, Level::Required);
        assert!(r["P-API-VER"].enabled);
    }

    #[test]
    fn most_specific_project_wins() {
        let mut m = Manifest::from_preset(Preset::Desktop);
        m.projects.push(Project::new("Apps", "apps", vec![Preset::Web], &[]));
        m.projects.push(Project::new("Firmware", "apps/fw/**", vec![Preset::Embedded], &["apps".into()]));
        assert_eq!(m.project_for("apps/fw/main.c"), Some(1));
        assert_eq!(m.project_for("apps/web/x.ts"), Some(0));
        assert_eq!(m.project_for("src/main.rs"), None);
    }

    #[test]
    fn prompt_has_only_the_touched_project() {
        let mut m = Manifest::from_preset(Preset::Desktop);
        m.projects.push(Project::new("Firmware", "fw", vec![Preset::Embedded], &[]));
        m.projects.push(Project::new("Gateware", "fpga", vec![Preset::Fpga], &[]));
        let p = m.prompt_for("Fix the UART driver in fw/drivers", &[]).unwrap();
        assert!(p.contains("P-EMB-ISR"));
        assert!(!p.contains("P-FPGA-CDC"));
        assert!(!p.contains("Everything outside"));
        // Nothing mentioned: every scope.
        let all = m.prompt_for("Tidy up", &[]).unwrap();
        assert!(all.contains("P-EMB-ISR") && all.contains("P-FPGA-CDC"));
    }

    #[test]
    fn mobile_preset_has_its_own_rules() {
        let m = Manifest::from_preset(Preset::Mobile);
        for code in ["P-MOB-GUIDELINES", "P-MOB-A11Y", "P-MOB-OFFLINE", "P-MOB-PRIVACY", "P-MOB-SECURE", "P-MOB-STORE"] {
            assert!(m.choice(code).enabled, "{code} is on");
        }
        assert_eq!(m.choice("P-MOB-PRIVACY").level, Level::Required);
        assert!(m.offered(None).iter().any(|r| r.group == Group::Mobile));
        // A web manifest is not cluttered with them.
        assert!(!rules_for(&[Preset::Web]).contains_key("P-MOB-A11Y"));
        let md = m.to_markdown();
        assert!(md.contains("Target platform: mobile") && md.contains("P-MOB-A11Y"));
        let p: Preset = serde_json::from_str("\"mobile\"").unwrap();
        assert_eq!(p, Preset::Mobile);
    }

    /// Agents are told the platform with the rules, only for the projects
    /// the task touches.
    #[test]
    fn prompt_names_the_platform_of_the_touched_project() {
        let mut m = Manifest::from_preset(Preset::Web);
        assert!(m.prompt_for("Draw the user flow", &[]).unwrap().contains("Target platform: web."));
        m.projects.push(Project::new("App", "app", vec![Preset::Mobile], &[]));
        let p = m.prompt_for("Fix the login screen in app/src", &[]).unwrap();
        assert!(p.contains("Target platform: mobile."), "{p}");
        assert!(m.prompt_for("Tidy up", &[]).unwrap().contains("Target platform: web + mobile."));
    }

    #[test]
    fn old_files_are_migrated() {
        let old = r#"{"preset":"web_saas","rules":{"P-STATIC-MEM":{"enabled":true,"level":"required"}}}"#;
        let m: Manifest = serde_json::from_str::<Manifest>(old).unwrap().migrate();
        assert_eq!(m.presets, vec![Preset::Web]);
        assert!(m.rules["P-EMB-MEM"].enabled);
        let free: Manifest = serde_json::from_str::<Manifest>(r#"{"preset":"free"}"#).unwrap().migrate();
        assert!(free.presets.is_empty());
    }
}
