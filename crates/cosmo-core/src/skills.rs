//! Cosmo's own skills. A skill is a Markdown playbook with front matter
//! (`name`, `description`), optionally with reference files next to it.
//! Built-in skills come from Cosmo's plugins catalog (the `cosmo-plugins`
//! repository, [`crate::plugin_catalog`]) and are written to `.cosmo/skills/`
//! when a workspace opens; workspace skills live there too
//! (`.cosmo/skills/<name>/SKILL.md`). Plugins bundle skills. [`sync`]
//! exports the active skills to every agent's native format.

use crate::model::slug;
use crate::store::{Store, upsert_managed_block, write_atomic};
use anyhow::{Result, anyhow, bail};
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
    /// The folder the skill was read from (workspace and plugin skills).
    /// Its files are copied as they are, so nothing the author put there
    /// (other front matter keys, `references/`, `scripts/`) is lost.
    pub dir: Option<PathBuf>,
}

/// Whether `name` may name a skill folder: `^[a-z0-9][a-z0-9._-]{0,63}$`.
/// Skill names become paths (`.cosmo/skills/<name>`, `.agents/skills/<name>`),
/// so an empty name, `..` or one with a separator never passes.
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | '-'))
}

/// A front matter value as YAML reads it back unchanged: plain when that is
/// safe, else a JSON string (a valid YAML double-quoted scalar). A plain
/// `a: b` or ` #` would end the value or make the YAML invalid.
fn yaml_scalar(value: &str) -> String {
    let keyword = ["true", "false", "yes", "no", "on", "off", "null", "~"].iter().any(|k| value.eq_ignore_ascii_case(k));
    let plain = !value.is_empty()
        && value.trim() == value
        && !value.starts_with(|c: char| "-?:,[]{}#&*!|>'\"%@`".contains(c))
        && !value.contains(": ")
        && !value.contains(" #")
        && !value.ends_with(':')
        && !value.chars().any(char::is_control)
        && !keyword
        && value.parse::<f64>().is_err();
    if plain { value.to_string() } else { serde_json::to_string(value).unwrap_or_default() }
}

/// A front matter value as written: `"…"` and `'…'` unquoted.
fn unquote(value: &str) -> String {
    let v = value.trim();
    let quoted = v.len() >= 2 && ((v.starts_with('"') && v.ends_with('"')) || (v.starts_with('\'') && v.ends_with('\'')));
    if !quoted {
        return v.to_string();
    }
    serde_yaml::from_str::<String>(v).unwrap_or_else(|_| v[1..v.len() - 1].to_string())
}

/// What Cosmo reads of a skill's front matter.
#[derive(Default)]
struct FrontMatter {
    name: Option<String>,
    description: String,
    references: Vec<String>,
}

/// Name, description and references from front matter that is valid YAML
/// (multi-line and quoted values included); `None` when it is not, and the
/// lenient line reading takes over.
fn yaml_front_matter(text: &str) -> Option<FrontMatter> {
    use serde_yaml::Value;
    let Ok(Value::Mapping(map)) = serde_yaml::from_str::<Value>(text) else { return None };
    let scalar = |v: &Value| match v {
        Value::String(s) => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    };
    let field = |k: &str| map.get(k).and_then(scalar);
    let references = match map.get("references") {
        Some(Value::Sequence(items)) => items.iter().filter_map(scalar).filter(|r| !r.is_empty()).collect(),
        Some(v) => scalar(v).map(|s| split_list(&s)).unwrap_or_default(),
        None => vec![],
    };
    Some(FrontMatter { name: field("name"), description: field("description").unwrap_or_default(), references })
}

/// The lenient reading: `key: value` lines, values unquoted.
fn line_front_matter(text: &str) -> FrontMatter {
    let mut fm = FrontMatter::default();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once(':') {
            match k.trim() {
                "name" => fm.name = Some(unquote(v)),
                "description" => fm.description = unquote(v),
                "references" => fm.references = split_list(&unquote(v)),
                _ => {}
            }
        }
    }
    fm
}

fn split_list(v: &str) -> Vec<String> {
    v.split(',').map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect()
}

impl Skill {
    pub fn to_markdown(&self) -> String {
        format!("---\nname: {}\ndescription: {}\n---\n\n{}\n", yaml_scalar(&self.name), yaml_scalar(&self.description), self.body.trim())
    }

    /// Where Cosmo keeps this skill in a workspace (it is always there, no
    /// sync needed): `.cosmo/skills/<name>`, or the plugin's own folder.
    pub fn path_hint(&self) -> String {
        match &self.source {
            SkillSource::Plugin(id) => format!(".cosmo/plugins/{id}/skills/{}/SKILL.md", self.name),
            _ => format!(".cosmo/skills/{}/SKILL.md", self.name),
        }
    }

    /// A skill from its `SKILL.md`. The front matter is read as YAML when
    /// it is valid, else line by line (many hand-written files have an
    /// unquoted `: ` in their description). A `name` that is not a
    /// [`valid_name`] is ignored: the folder's name (`fallback_name`) stays.
    pub fn parse(text: &str, source: SkillSource, fallback_name: &str) -> Self {
        let mut fm = FrontMatter::default();
        let mut body = text.to_string();
        if let Some(rest) = text.strip_prefix("---")
            && let Some(end) = rest.find("\n---")
        {
            let front = &rest[..end];
            fm = yaml_front_matter(front).unwrap_or_else(|| line_front_matter(front));
            body = rest[end + 4..].trim_start().to_string();
        }
        let name = fm.name.filter(|n| valid_name(n)).unwrap_or_else(|| fallback_name.to_string());
        Self { name, description: fm.description, body, source, references: fm.references, dir: None }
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
            Some(Skill { dir: Some(e.path()), ..Skill::parse(&text, source.clone(), &fallback) })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub fn save_workspace_skill(store: &Store, name: &str, description: &str, body: &str) -> Result<String> {
    let name: String = slug(name).chars().take(64).collect();
    let name = name.trim_end_matches(['-', '.', '_']).to_string();
    if !valid_name(&name) {
        bail!("`{name}` can't name a skill: use lowercase letters, digits, `.`, `_` and `-`");
    }
    let skill = Skill { name: name.clone(), description: description.into(), body: body.into(), source: SkillSource::Workspace, references: vec![], dir: None };
    write_atomic(&store.skills_dir().join(&name).join("SKILL.md"), skill.to_markdown().as_bytes())?;
    Ok(name)
}

/// Delete a workspace skill: the folder it was read from, found by its name
/// among `.cosmo/skills/*` (never a path built from the name).
pub fn delete_workspace_skill(store: &Store, name: &str) -> Result<()> {
    if !valid_name(name) {
        bail!("`{name}` is not a skill name");
    }
    let skills_dir = store.skills_dir();
    let dir = workspace(store)
        .into_iter()
        .find(|s| s.name == name)
        .and_then(|s| s.dir)
        .filter(|d| d.parent() == Some(skills_dir.as_path()))
        .ok_or_else(|| anyhow!("no workspace skill named `{name}`"))?;
    fs::remove_dir_all(dir)?;
    Ok(())
}

/// Write a file only when its content differs (no needless watcher churn).
fn write_if_changed(path: &Path, bytes: &[u8]) -> Result<bool> {
    if fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(false);
    }
    write_atomic(path, bytes)?;
    Ok(true)
}

/// The files of a skill folder as (path inside the folder with `/`,
/// bytes). A catalog skill (or one made in code): its `SKILL.md` and the
/// shared references it names. A skill read from a folder: that folder's
/// files as they are, plus a shared reference it names only where the
/// folder has no file of that name (the author's own file wins).
pub fn files(skill: &Skill) -> Vec<(String, Vec<u8>)> {
    let mut out = match skill.dir.as_deref().filter(|_| skill.source != SkillSource::BuiltIn) {
        Some(dir) => folder_files(dir),
        None => vec![("SKILL.md".to_string(), skill.to_markdown().into_bytes())],
    };
    for r in &skill.references {
        let rel = format!("references/{r}.md");
        if !out.iter().any(|(have, _)| *have == rel)
            && let Some(text) = reference(r)
        {
            out.push((rel, text.into_bytes()));
        }
    }
    out
}

/// Most a skill folder copied as it is may hold; files past it are left out.
const FOLDER_LIMIT: u64 = 64 * 1024 * 1024;

/// The files under `dir` as (path inside it with `/`, bytes), sorted.
/// Links and hidden entries (`.DS_Store`, `.git`) are skipped: a link in a
/// repository's skill folder could otherwise copy a file from anywhere on
/// this computer into the agents' folders.
fn folder_files(dir: &Path) -> Vec<(String, Vec<u8>)> {
    fn walk(root: &Path, dir: &Path, total: &mut u64, out: &mut Vec<(String, Vec<u8>)>) {
        let mut entries: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let Ok(kind) = e.file_type() else { continue };
            if kind.is_symlink() || e.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let path = e.path();
            if kind.is_dir() {
                walk(root, &path, total, out);
            } else if kind.is_file()
                && let Ok(bytes) = fs::read(&path)
            {
                *total += bytes.len() as u64;
                if *total > FOLDER_LIMIT {
                    return;
                }
                let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
                out.push((rel, bytes));
            }
        }
    }
    let mut out = vec![];
    walk(dir, dir, &mut 0, &mut out);
    out
}

/// Write a catalog skill (and its references) into a skills folder.
fn write_skill(dir: &Path, skill: &Skill) -> Result<()> {
    if !valid_name(&skill.name) {
        bail!("`{}` is not a skill name", skill.name);
    }
    let base = dir.join(&skill.name);
    for (rel, bytes) in files(skill) {
        write_if_changed(&base.join(rel), &bytes)?;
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

/// Cosmo's own copies of the catalog skills (`.cosmo/skills`) and the
/// managed blocks in `CLAUDE.md`, `AGENTS.md` and `GEMINI.md`; the agents'
/// skill folders are placed separately ([`crate::skill_places`]), after the
/// user saw the plan. Workspace and plugin skills are never written here:
/// they already are the user's (or the plugin's) own files.
pub fn write_project_files(store: &Store, workspace_root: &Path, skills: &[Skill]) -> Result<()> {
    for skill in skills.iter().filter(|s| s.source == SkillSource::BuiltIn) {
        write_skill(&store.skills_dir(), skill)?;
    }
    // Built-in skills that are no longer active (their plugin was switched off)
    // leave Cosmo's own store; the agents' folders are handled by placing.
    for b in built_in().iter().filter(|b| valid_name(&b.name) && !skills.iter().any(|s| s.name == b.name)) {
        let dir = store.skills_dir().join(&b.name);
        if dir.is_dir() {
            let _ = fs::remove_dir_all(dir);
        }
    }
    let mut list = String::new();
    for s in skills {
        let description = s.description.split_whitespace().collect::<Vec<_>>().join(" ");
        list.push_str(&format!("- `{}` — {} (`{}`)\n", s.name, first_sentence(&description), s.path_hint()));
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
        let s = Skill { name: "x".into(), description: "does x".into(), body: "Body".into(), source: SkillSource::Workspace, references: vec![], dir: None };
        let back = Skill::parse(&s.to_markdown(), SkillSource::Workspace, "fallback");
        assert_eq!(back.name, "x");
        assert_eq!(back.description, "does x");
        assert_eq!(back.body.trim(), "Body");
    }

    #[test]
    fn descriptions_with_colons_are_quoted_and_read_back() {
        let tricky = ["Use it: always", "ends with:", "- a dash", "yes", "1.5", "a # not a comment", "\"quoted\" and 'single'", "plain words, commas (and parens)"];
        for d in tricky {
            let s = Skill { name: "x".into(), description: d.into(), body: "Body".into(), source: SkillSource::Workspace, references: vec![], dir: None };
            let md = s.to_markdown();
            let front = md.trim_start_matches("---\n").split("\n---").next().unwrap();
            let yaml: serde_yaml::Mapping = serde_yaml::from_str(front).unwrap_or_else(|e| panic!("{md}: {e}"));
            assert_eq!(yaml.get("description").and_then(|v| v.as_str()), Some(d), "{md}");
            assert_eq!(Skill::parse(&md, SkillSource::Workspace, "f").description, d);
        }
        let plain = Skill { name: "x".into(), description: "does x".into(), body: String::new(), source: SkillSource::Workspace, references: vec![], dir: None };
        assert!(plain.to_markdown().contains("description: does x\n"), "a safe value stays plain");
    }

    #[test]
    fn front_matter_is_unquoted_and_read_as_yaml_when_it_can_be() {
        let quoted = Skill::parse("---\nname: 'my-skill'\ndescription: \"Use it: when \\\"x\\\"\"\n---\nBody", SkillSource::Workspace, "folder");
        assert_eq!((quoted.name.as_str(), quoted.description.as_str()), ("my-skill", "Use it: when \"x\""));
        let single = Skill::parse("---\nname: x\ndescription: 'it''s: fine'\nrefs: [\n---\n", SkillSource::Workspace, "f");
        assert_eq!(single.description, "it's: fine", "invalid YAML falls back to lines, still unquoted");
        let folded = Skill::parse("---\nname: x\ndescription: >\n  first line\n  second line\nreferences:\n  - a\n  - b\n---\nBody", SkillSource::Workspace, "f");
        assert_eq!(folded.description, "first line second line");
        assert_eq!(folded.references, ["a", "b"]);
        // The lenient reading of hand-written files keeps working.
        let loose = Skill::parse("---\nname: x\ndescription: Does: things, a lot\nreferences: a, b\n---\nBody", SkillSource::Workspace, "f");
        assert_eq!((loose.description.as_str(), loose.references.len()), ("Does: things, a lot", 2));
    }

    #[test]
    fn a_name_that_is_not_a_folder_name_falls_back_to_the_folder() {
        for bad in ["", "\"\"", "..", "../..", "a/b", "a\\b", ".", ".hidden", "Upper", "has space", &"x".repeat(65)] {
            let s = Skill::parse(&format!("---\nname: {bad}\ndescription: d\n---\n"), SkillSource::Workspace, "my-folder");
            assert_eq!(s.name, "my-folder", "{bad:?}");
        }
        for good in ["a", "0x", "my.skill_v2-1", &"x".repeat(64)] {
            assert!(valid_name(good), "{good}");
        }
        assert!(!valid_name("") && !valid_name("..") && !valid_name("-x") && !valid_name("a/b"));
    }

    fn scratch_store() -> (Store, PathBuf) {
        let dir = std::env::temp_dir().join(format!("cosmo-skills-{}", crate::model::new_id("t")));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        (store, dir)
    }

    #[test]
    fn deleting_refuses_bad_names_and_removes_the_folder_read_from() {
        let (store, dir) = scratch_store();
        let folder = store.skills_dir().join("folder-name");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("SKILL.md"), "---\nname: named\ndescription: d\n---\nBody").unwrap();
        fs::write(store.skills_dir().join("keep.md"), "not a skill").unwrap();
        for bad in ["", "..", "../..", "."] {
            assert!(delete_workspace_skill(&store, bad).is_err(), "{bad:?}");
        }
        assert!(store.skills_dir().is_dir() && dir.join(".cosmo").is_dir(), "nothing above a skill is ever removed");
        assert!(delete_workspace_skill(&store, "missing").is_err());
        delete_workspace_skill(&store, "named").unwrap();
        assert!(!folder.exists() && store.skills_dir().join("keep.md").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn workspace_skills_are_never_rewritten_and_copy_with_their_files() {
        let (store, dir) = scratch_store();
        let own = store.skills_dir().join("mine");
        fs::create_dir_all(own.join("references")).unwrap();
        fs::create_dir_all(own.join("scripts")).unwrap();
        let text = "---\nname: mine\ndescription: >\n  Two lines: of text\n  here.\nallowed-tools: Bash\nreferences: workspace\n---\nBody\n";
        fs::write(own.join("SKILL.md"), text).unwrap();
        fs::write(own.join("references").join("workspace.md"), "my own reference").unwrap();
        fs::write(own.join("scripts").join("run.sh"), [0u8, 159, 146, 150]).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join(".cosmo"), own.join("escape")).unwrap();
        let skills = crate::plugins::active_skills(&store);
        let mine = skills.iter().find(|s| s.name == "mine").unwrap();
        assert_eq!(mine.description, "Two lines: of text here.");
        write_project_files(&store, &dir, &skills).unwrap();
        assert_eq!(fs::read_to_string(own.join("SKILL.md")).unwrap(), text, "the user's file is left as it is");
        assert_eq!(fs::read_to_string(own.join("references").join("workspace.md")).unwrap(), "my own reference");
        let files = files(mine);
        let names: Vec<&str> = files.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(names, ["SKILL.md", "references/workspace.md", "scripts/run.sh"], "links are not followed");
        assert_eq!(files[1].1, b"my own reference", "the author's reference wins over the catalog's");
        assert_eq!(files[2].1, [0u8, 159, 146, 150]);
        let _ = fs::remove_dir_all(dir);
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
