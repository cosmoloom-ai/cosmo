//! Cosmo's own skills. A skill is a Markdown playbook with front matter
//! (`name`, `description`), optionally with reference files next to it.
//! Built-in skills come from Cosmo's plugins catalog (the `cosmo-plugins`
//! repository, [`crate::plugin_catalog`]) and are written to `.cosmo/skills/`
//! when a workspace opens; workspace skills live there too
//! (`.cosmo/skills/<name>/SKILL.md`). Plugins bundle skills. [`sync`]
//! exports the active skills to every agent's native format.

use crate::model::slug;
use crate::store::{Store, upsert_managed_block, write_atomic};
use anyhow::Result;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, PartialEq)]
pub enum SkillSource {
    BuiltIn,
    Workspace,
    Plugin(String),
}

#[derive(Clone, Debug)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub body: String,
    pub source: SkillSource,
    /// Reference files shipped with the skill (`references/<name>.md`;
    /// front matter `references: a, b`).
    pub references: Vec<String>,
}

impl Skill {
    pub fn to_markdown(&self) -> String {
        format!("---\nname: {}\ndescription: {}\n---\n\n{}\n", self.name, self.description, self.body.trim())
    }

    /// Where Cosmo keeps this skill in a workspace (it is always there, no
    /// sync needed): `.cosmo/skills/<name>`, or the plugin's own folder.
    pub fn path_hint(&self) -> String {
        match &self.source {
            SkillSource::Plugin(id) => format!(".cosmo/plugins/{id}/skills/{}/SKILL.md", self.name),
            _ => format!(".cosmo/skills/{}/SKILL.md", self.name),
        }
    }

    pub fn parse(text: &str, source: SkillSource, fallback_name: &str) -> Self {
        let mut name = fallback_name.to_string();
        let mut description = String::new();
        let mut references = vec![];
        let mut body = text.to_string();
        if let Some(rest) = text.strip_prefix("---")
            && let Some(end) = rest.find("\n---")
        {
            for line in rest[..end].lines() {
                if let Some((k, v)) = line.split_once(':') {
                    match k.trim() {
                        "name" => name = v.trim().to_string(),
                        "description" => description = v.trim().to_string(),
                        "references" => references = v.split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect(),
                        _ => {}
                    }
                }
            }
            body = rest[end + 4..].trim_start().to_string();
        }
        Self { name, description, body, source, references }
    }
}

/// The text of a shared reference file (from the plugins catalog in use,
/// [`crate::plugin_catalog`]).
pub fn reference(name: &str) -> Option<String> {
    crate::plugin_catalog::current().reference(name).map(str::to_string)
}

/// Is `name` one of the catalog's skills?
pub fn is_built_in(name: &str) -> bool {
    crate::plugin_catalog::current().skills.iter().any(|s| s.name == name)
}

/// Every skill of Cosmo's own plugins ([`crate::plugin_catalog::current`]).
pub fn built_in() -> Vec<Skill> {
    crate::plugin_catalog::current().skills.clone()
}

/// Skills the user wrote in this workspace (not built-in copies).
pub fn workspace(store: &Store) -> Vec<Skill> {
    read_dir_skills(store.skills_dir(), SkillSource::Workspace).into_iter().filter(|s| !is_built_in(&s.name)).collect()
}

pub fn read_dir_skills(dir: PathBuf, source: SkillSource) -> Vec<Skill> {
    let mut out: Vec<Skill> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.path().join("SKILL.md");
            let text = fs::read_to_string(&file).ok()?;
            let fallback = e.file_name().to_string_lossy().to_string();
            Some(Skill::parse(&text, source.clone(), &fallback))
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub fn save_workspace_skill(store: &Store, name: &str, description: &str, body: &str) -> Result<String> {
    let name = slug(name);
    let skill = Skill { name: name.clone(), description: description.into(), body: body.into(), source: SkillSource::Workspace, references: vec![] };
    write_atomic(&store.skills_dir().join(&name).join("SKILL.md"), skill.to_markdown().as_bytes())?;
    Ok(name)
}

pub fn delete_workspace_skill(store: &Store, name: &str) -> Result<()> {
    fs::remove_dir_all(store.skills_dir().join(name))?;
    Ok(())
}

/// Write a file only when its content differs (no needless watcher churn).
fn write_if_changed(path: &Path, text: &str) -> Result<bool> {
    if fs::read_to_string(path).is_ok_and(|old| old == text) {
        return Ok(false);
    }
    write_atomic(path, text.as_bytes())?;
    Ok(true)
}

/// The files of a skill folder: `SKILL.md` and its references, as
/// (path inside the folder, text).
pub fn files(skill: &Skill) -> Vec<(String, String)> {
    let mut out = vec![("SKILL.md".to_string(), skill.to_markdown())];
    for r in &skill.references {
        if let Some(text) = reference(r) {
            out.push((format!("references/{r}.md"), text));
        }
    }
    out
}

/// Write a skill (and its references) into a skills folder.
fn write_skill(dir: &Path, skill: &Skill) -> Result<()> {
    let base = dir.join(&skill.name);
    for (rel, text) in files(skill) {
        write_if_changed(&base.join(rel), &text)?;
    }
    Ok(())
}

/// Put the active built-in skills into `.cosmo/skills/` (on workspace open),
/// so every agent finds them without a sync.
pub fn install_built_ins(store: &Store, active: &[Skill]) -> Result<usize> {
    let mut n = 0;
    for s in active.iter().filter(|s| s.source == SkillSource::BuiltIn) {
        write_skill(&store.skills_dir(), s)?;
        n += 1;
    }
    Ok(n)
}

/// Export skills, memory and manifest to every coding agent:
/// - the skill folders in the project's shared `.agents/skills` (Codex,
///   Antigravity, OpenCode, Kimi, Copilot, Qwen, Goose, Amp, …) and in the
///   agents' own folders (`.claude/skills`, and others the project has), see
///   [`crate::skill_places`] — only Cosmo's own, unchanged copies are
///   replaced or removed;
/// - a managed block in `CLAUDE.md`, `AGENTS.md` (read by most agents) and
///   `GEMINI.md` (Antigravity) pointing at memory, manifest and skills.
pub fn sync(store: &Store, workspace_root: &Path, skills: &[Skill]) -> Result<crate::skill_places::Report> {
    write_project_files(store, workspace_root, skills)?;
    crate::skill_places::place(crate::skill_places::Scope::Project, workspace_root, skills, crate::skill_places::Mode::Install, false)
}

/// Cosmo's own copies (`.cosmo/skills`) and the managed blocks in
/// `CLAUDE.md`, `AGENTS.md` and `GEMINI.md`; the agents' skill folders are
/// placed separately ([`crate::skill_places`]), after the user saw the plan.
pub fn write_project_files(store: &Store, workspace_root: &Path, skills: &[Skill]) -> Result<()> {
    for skill in skills {
        if !matches!(skill.source, SkillSource::Plugin(_)) {
            write_skill(&store.skills_dir(), skill)?;
        }
    }
    // Built-in skills that are no longer active (their plugin was switched off)
    // leave Cosmo's own store; the agents' folders are handled by placing.
    for b in built_in().iter().filter(|b| !skills.iter().any(|s| s.name == b.name)) {
        let dir = store.skills_dir().join(&b.name);
        if dir.is_dir() {
            let _ = fs::remove_dir_all(dir);
        }
    }
    let mut list = String::new();
    for s in skills {
        list.push_str(&format!("- `{}` — {} (`{}`)\n", s.name, first_sentence(&s.description), s.path_hint()));
    }
    let block = format!(
        "## Cosmo\n\nThis workspace is orchestrated by Cosmo.\n\n\
- Shared memory: read `.cosmo/memory/` before you start; record what you learn there.\n\
- Manifest: when `.cosmo/manifest.md` exists, follow the rules for the part of the code you change.\n\
- Intent: `.cosmo/intent.md`; requirements: `.cosmo/requirements.json`; tasks: `.cosmo/tasks.json`.\n\
- Talk to the user or other agents with the `cosmo` command (see the `cosmo-protocol` skill).\n\
- Write tests only for critical parts: business rules, data integrity, security and money paths, public APIs, complex \
algorithms, and one regression test per fixed bug.\n\n\
### Skills\n\nOpen a skill file and follow it when its description matches your job. `cosmo skills get <name>` prints the \
copy that matches this Cosmo version.\n\n{list}"
    );
    for file in ["CLAUDE.md", "AGENTS.md", "GEMINI.md"] {
        upsert_managed_block(&workspace_root.join(file), &block)?;
    }
    Ok(())
}

fn first_sentence(s: &str) -> &str {
    s.find(". ").map(|i| &s[..=i]).unwrap_or(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter_round_trips() {
        let s = Skill { name: "x".into(), description: "does x".into(), body: "Body".into(), source: SkillSource::Workspace, references: vec![] };
        let back = Skill::parse(&s.to_markdown(), SkillSource::Workspace, "fallback");
        assert_eq!(back.name, "x");
        assert_eq!(back.description, "does x");
        assert_eq!(back.body.trim(), "Body");
    }

    #[test]
    fn built_ins_have_their_references() {
        let all = built_in();
        assert!(all.iter().any(|s| s.name == "cosmo-protocol"));
        for s in &all {
            assert!(!s.body.trim().is_empty(), "{}", s.name);
            for r in &s.references {
                assert!(reference(r).is_some(), "{} names a missing reference {r}", s.name);
            }
        }
    }

    #[test]
    fn built_ins_are_written_on_open_without_churn() {
        let dir = std::env::temp_dir().join(format!("cosmo-skills-{}", crate::model::new_id("t")));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let all = built_in();
        install_built_ins(&store, &all).unwrap();
        let file = store.skills_dir().join("cosmo-uml").join("references").join("diagram-format.md");
        assert!(file.exists());
        let before = fs::metadata(&file).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        install_built_ins(&store, &all).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), before);
        assert!(workspace(&store).is_empty(), "built-in copies are not workspace skills");
        let _ = fs::remove_dir_all(dir);
    }
}
