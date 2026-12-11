//! Where coding agents read skills, and putting Cosmo's skills there:
//!
//! - One real copy per skill in the shared `.agents/skills/<name>` folder,
//!   which most agents read (Codex, OpenCode, Kimi, Copilot, Qwen Code, Goose,
//!   Amp, Cline, Kilo, Crush, Antigravity in a project, …).
//! - Agents with a folder of their own (Claude Code's `.claude/skills`,
//!   Antigravity's `~/.gemini/config/skills`, Cursor, Droid, Kiro, …) get a
//!   link to that copy: a junction on Windows, a symlink elsewhere, and a copy
//!   when a link cannot be made.
//! - A plan comes first: every location and what happens there (install,
//!   update, link, no change, left alone and why). Nothing is written until
//!   the plan is applied, and a location that changed after it was planned is
//!   skipped ("changed since you reviewed it").
//! - Cosmo only replaces or removes what it placed itself and nobody changed:
//!   a ledger keeps the SHA-256 of each file and the links it made. Anything
//!   else is left alone; "Replace" moves it to a backup folder first. Folders
//!   Cosmo did not create are never deleted.
//! - Update only touches locations that already hold the skill; it never
//!   adds the skill for another agent.

use crate::providers::AgentKind;
use crate::skills::{self, Skill};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Project skills (in the workspace) or skills for every project on this
/// computer (in the home folder).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    Project,
    Global,
}

/// Install adds the skills; Update refreshes only places that hold them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Install,
    Update,
}

/// An agent's own skills folder (relative to the home or the project);
/// `None` = it reads the shared `.agents/skills`.
struct Provider {
    catalog_id: &'static str,
    global: Option<&'static [&'static str]>,
    project: Option<&'static [&'static str]>,
    /// Variable that moves the agent's home (its skills are then in `<home>/skills`).
    home_env: Option<&'static str>,
}

const fn p(catalog_id: &'static str, global: Option<&'static [&'static str]>, project: Option<&'static [&'static str]>, home_env: Option<&'static str>) -> Provider {
    Provider { catalog_id, global, project, home_env }
}

/// Table, for the agents with a folder of their own.
const PROVIDERS: &[Provider] = &[
    p("claude", Some(&[".claude", "skills"]), Some(&[".claude", "skills"]), Some("CLAUDE_CONFIG_DIR")),
    p("claude-agent-teams", Some(&[".claude", "skills"]), Some(&[".claude", "skills"]), Some("CLAUDE_CONFIG_DIR")),
    p("cursor", Some(&[".cursor", "skills"]), None, None),
    p("droid", Some(&[".factory", "skills"]), Some(&[".factory", "skills"]), None),
    p("continue", Some(&[".continue", "skills"]), Some(&[".continue", "skills"]), None),
    p("trae", Some(&[".trae-cn", "skills"]), Some(&[".trae", "skills"]), None),
    p("grok", Some(&[".grok", "skills"]), Some(&[".grok", "skills"]), Some("GROK_HOME")),
    p("aug", Some(&[".augment", "skills"]), Some(&[".augment", "skills"]), None),
    p("zcode", Some(&[".zcode", "skills"]), None, None),
    p("codebuddy", Some(&[".codebuddy", "skills"]), Some(&[".codebuddy", "skills"]), None),
    p("kiro", Some(&[".kiro", "skills"]), Some(&[".kiro", "skills"]), Some("KIRO_HOME")),
    p("antigravity", Some(&[".gemini", "config", "skills"]), None, None),
    p("openclaude", Some(&[".openclaude", "skills"]), Some(&[".openclaude", "skills"]), Some("OPENCLAUDE_CONFIG_DIR")),
];

/// Agents in the table that read the shared folder (no folder of their
/// own). Agents missing from the table (Aider, Hermes, …) read no skills.
const SHARED_READERS: &[&str] = &[
    "codex", "gemini", "muse", "autohand", "goose", "crush", "command-code", "mistral-vibe", "qwen-code", "rovo", "openclaw", "devin", "opencode", "pi", "amp", "kilo", "cline",
    "kimi", "copilot", "opencode2", "mimo-code", "minimax-code", "omp", "prime-agent", "qoder", "qoder-cn", "codebuff", "freebuff", "ante", "jcode", "dsh",
];

/// The shared folder, relative to the home or the project.
pub const SHARED: &[&str] = &[".agents", "skills"];

/// A folder skills go into and the agents that read it. The first
/// destination is always the shared folder, which holds the real copies.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Destination {
    pub root: PathBuf,
    pub agents: Vec<&'static str>,
    pub shared: bool,
}

fn provider(kind: AgentKind) -> Option<&'static Provider> {
    PROVIDERS.iter().find(|p| p.catalog_id == kind.spec().catalog_id)
}

fn join(base: &Path, segments: &[&str]) -> PathBuf {
    segments.iter().fold(base.to_path_buf(), |p, s| p.join(s))
}

/// The user's home folder.
pub fn home() -> Option<PathBuf> {
    crate::home::dir()
}

/// Where skills go. The shared folder always; Claude Code's folder in a
/// project always (Cosmo's default agent); another agent's own folder in a
/// project only when the project already has that agent's folder, and on
/// this computer only
/// when that agent is installed (its command is on PATH or its home folder
/// exists).
pub fn destinations(scope: Scope, base: &Path) -> Vec<Destination> {
    let mut out: Vec<Destination> = vec![Destination { root: join(base, SHARED), agents: vec![], shared: true }];
    for kind in AgentKind::all() {
        let label = kind.label();
        let installed = || crate::process::which(kind.spec().command).is_some();
        let own = provider(kind).and_then(|p| {
            let segs = match scope {
                Scope::Project => p.project?,
                Scope::Global => p.global?,
            };
            let root = match (scope, p.home_env.and_then(std::env::var_os).filter(|v| !v.is_empty())) {
                (Scope::Global, Some(home)) => PathBuf::from(home).join("skills"),
                _ => join(base, segs),
            };
            let wanted = match scope {
                Scope::Project => p.catalog_id.starts_with("claude") || base.join(segs[0]).is_dir(),
                Scope::Global => installed() || base.join(segs[0]).is_dir(),
            };
            wanted.then_some(root)
        });
        match own {
            Some(root) => match out.iter_mut().find(|d| d.root == root) {
                Some(d) => d.agents.push(label),
                None => out.push(Destination { root, agents: vec![label], shared: false }),
            },
            // An agent whose own folder is not in use here reads nothing else;
            // Shared readers (and Cursor in a project) read the shared
            // folder — on this computer, only those installed are named.
            None => {
                let shared = SHARED_READERS.contains(&kind.spec().catalog_id) || provider(kind).is_some_and(|p| scope == Scope::Project && p.project.is_none());
                if shared && (scope == Scope::Project || installed()) {
                    out[0].agents.push(label);
                }
            }
        }
    }
    for d in &mut out {
        d.agents.dedup();
    }
    out
}

// ---- links --------------------------------------------------------------------

/// A symlink or (Windows) junction.
pub fn is_link(path: &Path) -> bool {
    let symlink = fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink());
    #[cfg(windows)]
    {
        symlink || junction::exists(path).unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        symlink
    }
}

fn points_at(link: &Path, target: &Path) -> bool {
    matches!((fs::canonicalize(link), fs::canonicalize(target)), (Ok(a), Ok(b)) if a == b)
}

fn make_link(link: &Path, target: &Path) -> std::io::Result<()> {
    if let Some(parent) = link.parent() {
        fs::create_dir_all(parent)?;
    }
    #[cfg(windows)]
    {
        junction::create(target, link)
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link)
    }
}

fn remove_link(link: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        if junction::exists(link).unwrap_or(false) {
            junction::delete(link)?;
        }
        fs::remove_dir(link).or_else(|_| fs::remove_file(link))
    }
    #[cfg(not(windows))]
    {
        fs::remove_file(link)
    }
}

// ---- ledger -------------------------------------------------------------------

/// What Cosmo placed: SHA-256 of every file it wrote, and the links it made.
#[derive(Default, Serialize, Deserialize)]
struct Ledger {
    #[serde(default)]
    files: BTreeMap<String, String>,
    #[serde(default)]
    links: BTreeSet<String>,
}

fn ledger_path(scope: Scope, base: &Path) -> PathBuf {
    match scope {
        Scope::Project => base.join(crate::store::Store::DIR).join("skills-placed.json"),
        Scope::Global => crate::config::AppConfig::dir().join("skills-placed.json"),
    }
}

/// Where replaced copies are kept.
fn backup_dir(scope: Scope, base: &Path) -> PathBuf {
    match scope {
        Scope::Project => base.join(crate::store::Store::DIR).join("skill-backups"),
        Scope::Global => crate::config::AppConfig::dir().join("skill-backups"),
    }
}

fn digest(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

/// Files under `dir` as (path inside it with `/`, SHA-256), sorted.
fn tree(dir: &Path) -> Vec<(String, String)> {
    fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = e.path();
            if is_link(&path) {
                out.push((key(path.strip_prefix(root).unwrap_or(&path)), "link".into()));
            } else if path.is_dir() {
                walk(root, &path, out);
            } else if let Ok(bytes) = fs::read(&path) {
                out.push((key(path.strip_prefix(root).unwrap_or(&path)), digest(&bytes)));
            }
        }
    }
    let mut out = vec![];
    walk(dir, dir, &mut out);
    out.sort();
    out
}

/// What is at a location now, to notice a change between plan and apply.
fn fingerprint(path: &Path) -> String {
    if is_link(path) {
        return format!("link:{}", fs::canonicalize(path).map(|p| key(&p)).unwrap_or_default());
    }
    if !path.exists() {
        return "none".into();
    }
    let t = tree(path);
    digest(t.iter().map(|(p, d)| format!("{p}={d}\n")).collect::<String>().as_bytes())
}

/// A real skill folder compared with what Cosmo would put there.
#[derive(PartialEq)]
enum Copy {
    /// Exactly Cosmo's files.
    Same,
    /// Only files Cosmo placed and nobody changed (an older version).
    Ours,
    /// Someone changed or added files.
    Changed,
}

fn classify(dir: &Path, want: &[(String, String)], ledger: &Ledger) -> Copy {
    let have = tree(dir);
    let want: BTreeMap<&str, String> = want.iter().map(|(rel, text)| (rel.as_str(), digest(text.as_bytes()))).collect();
    if have.len() == want.len() && have.iter().all(|(rel, d)| want.get(rel.as_str()) == Some(d)) {
        return Copy::Same;
    }
    let ours = have.iter().all(|(rel, d)| want.get(rel.as_str()) == Some(d) || ledger.files.get(&key(&dir.join(rel))) == Some(d));
    if ours { Copy::Ours } else { Copy::Changed }
}

// ---- plan ---------------------------------------------------------------------

/// What happens at one location.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    /// The shared copy is new.
    Install,
    /// Cosmo's older copy is replaced.
    Update,
    /// The agent's folder gets a link to the shared copy.
    Link,
    NoChange,
    /// Not Cosmo's (or changed): kept unless the user picks Replace.
    LeftAlone(Reason),
    /// A skill Cosmo no longer offers: its untouched copy or link goes.
    Remove,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    /// "You've changed this copy."
    Changed,
    /// "A different skill already uses this name" (another folder or link).
    Other,
}

#[derive(Clone, Debug)]
pub struct Op {
    pub skill: String,
    /// The skill's folder at this location.
    pub path: PathBuf,
    /// In the shared folder (a real copy) or an agent's folder (a link).
    pub shared: bool,
    pub action: Action,
    /// The shared copy an agent's folder links to.
    target: PathBuf,
    fingerprint: String,
}

#[derive(Clone, Debug)]
pub struct Plan {
    pub scope: Scope,
    pub base: PathBuf,
    pub destinations: Vec<Destination>,
    pub ops: Vec<Op>,
    skills: Vec<Skill>,
}

impl Plan {
    /// Locations where applying changes something.
    pub fn pending(&self) -> usize {
        self.ops.iter().filter(|o| !matches!(o.action, Action::NoChange | Action::LeftAlone(_))).count()
    }

    pub fn left_alone(&self) -> impl Iterator<Item = &Op> {
        self.ops.iter().filter(|o| matches!(o.action, Action::LeftAlone(_)))
    }

    /// The operations at one destination.
    pub fn at<'a>(&'a self, dest: &'a Destination) -> impl Iterator<Item = &'a Op> {
        self.ops.iter().filter(move |o| o.path.parent() == Some(dest.root.as_path()))
    }
}

/// Work out what installing (or updating) `skills` for `scope` would do
/// (`base` = the project or the home folder). Reads only.
pub fn plan(scope: Scope, base: &Path, skills: &[Skill], mode: Mode) -> Plan {
    let ledger: Ledger = crate::store::read_json(&ledger_path(scope, base));
    let destinations = destinations(scope, base);
    let shared_root = destinations[0].root.clone();
    let mut ops = vec![];
    for skill in skills {
        let canon = shared_root.join(&skill.name);
        let files = skills::files(skill);
        let anywhere = destinations.iter().any(|d| {
            let at = d.root.join(&skill.name);
            at.exists() || is_link(&at)
        });
        if mode == Mode::Update && !anywhere {
            continue;
        }
        let op = |path: PathBuf, shared: bool, action: Action| Op { skill: skill.name.clone(), fingerprint: fingerprint(&path), path, shared, action, target: canon.clone() };
        // The real copy in the shared folder (Update also needs it as the
        // target of the links it keeps).
        let action = if is_link(&canon) {
            Action::LeftAlone(Reason::Other)
        } else if !canon.exists() {
            Action::Install
        } else {
            match classify(&canon, &files, &ledger) {
                Copy::Same => Action::NoChange,
                Copy::Ours => Action::Update,
                Copy::Changed => Action::LeftAlone(Reason::Changed),
            }
        };
        ops.push(op(canon.clone(), true, action));
        for d in destinations.iter().filter(|d| !d.shared) {
            let at = d.root.join(&skill.name);
            let action = if is_link(&at) {
                if points_at(&at, &canon) || ledger.links.contains(&key(&at)) { Action::NoChange } else { Action::LeftAlone(Reason::Other) }
            } else if !at.exists() {
                if mode == Mode::Update {
                    continue;
                }
                Action::Link
            } else {
                match classify(&at, &files, &ledger) {
                    // Cosmo's own copy (made when a link could not be): a link now.
                    Copy::Same | Copy::Ours => Action::Link,
                    Copy::Changed => Action::LeftAlone(Reason::Changed),
                }
            };
            ops.push(op(at, false, action));
        }
    }
    // Skills Cosmo placed here before and no longer offers (Install only:
    // updating never removes).
    if mode == Mode::Install {
        let offered: BTreeSet<&str> = skills.iter().map(|s| s.name.as_str()).collect();
        // Agents' links first, then the shared copies they point at (a link
        // whose target is already gone would look changed).
        for d in destinations.iter().rev() {
            let root = key(&d.root);
            let mut names: BTreeSet<String> = BTreeSet::new();
            for k in ledger.files.keys().chain(ledger.links.iter()) {
                if let Some(rest) = k.strip_prefix(&format!("{root}/"))
                    && let Some(name) = rest.split('/').next()
                    && !offered.contains(name)
                {
                    names.insert(name.to_string());
                }
            }
            for name in names {
                let at = d.root.join(&name);
                let action = if is_link(&at) {
                    if ledger.links.contains(&key(&at)) { Action::Remove } else { continue }
                } else if !at.exists() {
                    continue;
                } else if tree(&at).iter().all(|(rel, dg)| ledger.files.get(&key(&at.join(rel))) == Some(dg)) {
                    Action::Remove
                } else {
                    Action::LeftAlone(Reason::Changed)
                };
                ops.push(Op { skill: name, fingerprint: fingerprint(&at), path: at, shared: d.shared, action, target: PathBuf::new() });
            }
        }
    }
    Plan { scope, base: base.to_path_buf(), destinations, ops, skills: skills.to_vec() }
}

// ---- apply --------------------------------------------------------------------

/// What applying a plan did.
#[derive(Debug, Default)]
pub struct Report {
    pub destinations: Vec<Destination>,
    /// Shared copies written (new or updated).
    pub written: usize,
    /// Agent folders linked to the shared copy (or given a copy when a link
    /// could not be made: see `copied`).
    pub linked: usize,
    /// Agent folders that got a copy because a link could not be made.
    pub copied: usize,
    pub unchanged: usize,
    pub removed: usize,
    /// Left alone (the user changed them or they are another skill).
    pub kept: Vec<PathBuf>,
    /// Replaced at the user's request; the old one was moved here first.
    pub backed_up: Vec<PathBuf>,
    /// Changed after the plan was made: skipped.
    pub changed_since_review: Vec<PathBuf>,
}

fn write_copy(dir: &Path, files: &[(String, String)], ledger: &mut Ledger) -> Result<()> {
    // Cosmo's files of an older version that this one no longer has.
    for (rel, d) in tree(dir) {
        if !files.iter().any(|(r, _)| *r == rel) && ledger.files.get(&key(&dir.join(&rel))) == Some(&d) {
            let _ = fs::remove_file(dir.join(&rel));
            ledger.files.remove(&key(&dir.join(&rel)));
        }
    }
    for (rel, text) in files {
        let path = dir.join(rel);
        if fs::read(&path).map(|b| b != text.as_bytes()).unwrap_or(true) {
            crate::store::write_atomic(&path, text.as_bytes())?;
        }
        ledger.files.insert(key(&path), digest(text.as_bytes()));
    }
    Ok(())
}

fn forget(path: &Path, ledger: &mut Ledger) {
    let prefix = format!("{}/", key(path));
    ledger.files.retain(|k, _| !k.starts_with(&prefix));
    ledger.links.remove(&key(path));
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)?.flatten() {
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if is_link(&src) {
            continue;
        }
        if src.is_dir() {
            copy_tree(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    Ok(())
}

/// Remove what is at `path` (a link, or a folder Cosmo may replace).
fn clear(path: &Path) -> std::io::Result<()> {
    if is_link(path) {
        remove_link(path)
    } else if path.is_dir() {
        fs::remove_dir_all(path)
    } else if path.exists() {
        fs::remove_file(path)
    } else {
        Ok(())
    }
}

/// Remove the folders left empty under a destination root, up to it.
fn prune(path: &Path, roots: &[Destination]) {
    let Some(root) = roots.iter().map(|d| d.root.as_path()).find(|r| path.starts_with(r)) else { return };
    let mut dir = path.parent();
    while let Some(d) = dir {
        if d == root || !d.starts_with(root) || fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
}

/// Carry out `plan`. `replace` holds the left-alone locations the user chose
/// to replace (each is moved to the backup folder first).
pub fn apply(plan: &Plan, replace: &BTreeSet<PathBuf>) -> Result<Report> {
    let ledger_file = ledger_path(plan.scope, &plan.base);
    let mut ledger: Ledger = crate::store::read_json(&ledger_file);
    let stamp = crate::model::now().to_string();
    let mut report = Report { destinations: plan.destinations.clone(), ..Report::default() };
    for op in &plan.ops {
        if fingerprint(&op.path) != op.fingerprint {
            report.changed_since_review.push(op.path.clone());
            continue;
        }
        let files = plan.skills.iter().find(|s| s.name == op.skill).map(skills::files).unwrap_or_default();
        let mut action = op.action;
        if let Action::LeftAlone(_) = action {
            if !replace.contains(&op.path) {
                report.kept.push(op.path.clone());
                forget(&op.path, &mut ledger);
                continue;
            }
            if !is_link(&op.path) {
                let rel = op.path.strip_prefix(&plan.base).unwrap_or(&op.path);
                let to = backup_dir(plan.scope, &plan.base).join(&stamp).join(rel);
                copy_tree(&op.path, &to)?;
                report.backed_up.push(to);
            }
            clear(&op.path)?;
            forget(&op.path, &mut ledger);
            action = if op.shared { Action::Install } else { Action::Link };
        }
        match action {
            Action::NoChange => {
                report.unchanged += 1;
                if is_link(&op.path) {
                    ledger.links.insert(key(&op.path));
                } else {
                    for (rel, text) in &files {
                        ledger.files.insert(key(&op.path.join(rel)), digest(text.as_bytes()));
                    }
                }
            }
            Action::Install | Action::Update => {
                write_copy(&op.path, &files, &mut ledger)?;
                report.written += 1;
            }
            Action::Link => {
                if op.path.exists() {
                    // Cosmo's own copy: the link takes its place.
                    clear(&op.path)?;
                    forget(&op.path, &mut ledger);
                }
                match make_link(&op.path, &op.target) {
                    Ok(()) => {
                        ledger.links.insert(key(&op.path));
                    }
                    Err(_) => {
                        // A copy when the link cannot be made.
                        write_copy(&op.path, &files, &mut ledger)?;
                        report.copied += 1;
                    }
                }
                report.linked += 1;
            }
            Action::Remove => {
                clear(&op.path)?;
                forget(&op.path, &mut ledger);
                prune(&op.path, &plan.destinations);
                report.removed += 1;
            }
            Action::LeftAlone(_) => unreachable!("handled above"),
        }
    }
    if ledger.files.is_empty() && ledger.links.is_empty() {
        let _ = fs::remove_file(&ledger_file);
    } else {
        crate::store::write_json(&ledger_file, &ledger)?;
    }
    Ok(report)
}

/// Plan and apply at once, replacing nothing that is left alone (`force`
/// replaces every one, with backups).
pub fn place(scope: Scope, base: &Path, skills: &[Skill], mode: Mode, force: bool) -> Result<Report> {
    let plan = plan(scope, base, skills, mode);
    let replace: BTreeSet<PathBuf> = if force { plan.left_alone().map(|o| o.path.clone()).collect() } else { BTreeSet::new() };
    apply(&plan, &replace)
}

/// The skills Cosmo offers to every project on this computer: its own and
/// those of the plugins the user installed (and has on).
pub fn global_skills() -> Vec<Skill> {
    let mut out = skills::built_in();
    for s in crate::plugins::user_plugin_skills() {
        if !out.iter().any(|o| o.name == s.name) {
            out.push(s);
        }
    }
    out
}

/// The plan for this computer.
pub fn plan_global(mode: Mode) -> Result<Plan> {
    let home = home().ok_or_else(|| anyhow::anyhow!("no home folder"))?;
    Ok(plan(Scope::Global, &home, &global_skills(), mode))
}

/// Remove the skills Cosmo placed on this computer (only its own, unchanged ones).
pub fn uninstall_global() -> Result<Report> {
    let home = home().ok_or_else(|| anyhow::anyhow!("no home folder"))?;
    place(Scope::Global, &home, &[], Mode::Install, false)
}

/// Whether Cosmo placed skills on this computer.
pub fn global_installed() -> bool {
    let l: Ledger = crate::store::read_json(&ledger_path(Scope::Global, Path::new("")));
    !l.files.is_empty() || !l.links.is_empty()
}

/// Skill updates waiting on this computer (a newer Cosmo ships changed
/// skills): the number of locations Update would change.
pub fn global_updates() -> usize {
    if !global_installed() {
        return 0;
    }
    plan_global(Mode::Update).map(|p| p.pending()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skills::SkillSource;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-places-{}", crate::model::new_id("t")));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn skill(name: &str, body: &str) -> Skill {
        Skill { name: name.into(), description: "d".into(), body: body.into(), source: SkillSource::Workspace, references: vec![] }
    }

    fn shared(base: &Path) -> PathBuf {
        base.join(".agents").join("skills")
    }

    fn claude(base: &Path) -> PathBuf {
        base.join(".claude").join("skills")
    }

    #[test]
    fn project_gets_the_shared_folder_and_claude_and_only_agent_folders_it_has() {
        let base = tmp();
        let d = destinations(Scope::Project, &base);
        assert!(d[0].shared && d[0].root == shared(&base) && d[0].agents.contains(&AgentKind::CODEX.label()));
        // Antigravity reads the shared folder in a project.
        assert!(d[0].agents.contains(&AgentKind::ANTIGRAVITY.label()));
        assert!(d.iter().any(|d| d.root == claude(&base)));
        assert!(!d.iter().any(|d| d.root.starts_with(base.join(".factory"))));
        fs::create_dir_all(base.join(".factory")).unwrap();
        assert!(destinations(Scope::Project, &base).iter().any(|d| d.root == base.join(".factory").join("skills")));
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn install_makes_one_copy_and_links_the_agent_folders_to_it() {
        let base = tmp();
        let p = plan(Scope::Project, &base, &[skill("one", "v1")], Mode::Install);
        assert!(p.ops.iter().any(|o| o.shared && o.action == Action::Install));
        assert!(p.ops.iter().any(|o| !o.shared && o.action == Action::Link));
        assert!(!shared(&base).exists(), "planning writes nothing");
        let r = apply(&p, &BTreeSet::new()).unwrap();
        assert_eq!((r.written, r.linked), (1, 1));
        let link = claude(&base).join("one");
        assert!(is_link(&link) || r.copied == 1);
        assert!(fs::read_to_string(link.join("SKILL.md")).unwrap().contains("v1"));
        // Again: nothing to do.
        assert_eq!(plan(Scope::Project, &base, &[skill("one", "v1")], Mode::Install).pending(), 0);
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn updates_replace_only_untouched_copies_and_replace_backs_up() {
        let base = tmp();
        place(Scope::Project, &base, &[skill("one", "v1"), skill("two", "v1")], Mode::Install, false).unwrap();
        let edited = shared(&base).join("one").join("SKILL.md");
        fs::write(&edited, "mine").unwrap();
        let p = plan(Scope::Project, &base, &[skill("one", "v2"), skill("two", "v2")], Mode::Update);
        assert!(p.ops.iter().any(|o| o.skill == "one" && o.action == Action::LeftAlone(Reason::Changed)));
        assert!(p.ops.iter().any(|o| o.skill == "two" && o.shared && o.action == Action::Update));
        let r = apply(&p, &BTreeSet::new()).unwrap();
        assert_eq!(fs::read_to_string(&edited).unwrap(), "mine", "a changed copy is left alone");
        assert_eq!(r.kept.len(), 1);
        assert!(fs::read_to_string(shared(&base).join("two").join("SKILL.md")).unwrap().contains("v2"));

        // Replace: the user's copy goes to the backups first.
        let r = place(Scope::Project, &base, &[skill("one", "v2"), skill("two", "v2")], Mode::Install, true).unwrap();
        assert_eq!(r.backed_up.len(), 1);
        assert_eq!(fs::read_to_string(r.backed_up[0].join("SKILL.md")).unwrap(), "mine");
        assert!(fs::read_to_string(&edited).unwrap().contains("v2"));
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn skills_no_longer_offered_go_but_other_files_stay() {
        let base = tmp();
        place(Scope::Project, &base, &[skill("one", "v1"), skill("two", "v1")], Mode::Install, false).unwrap();
        fs::write(claude(&base).join("note.md"), "user").unwrap();
        fs::create_dir_all(claude(&base).join("mine")).unwrap();
        fs::write(claude(&base).join("mine").join("SKILL.md"), "user skill").unwrap();
        let r = place(Scope::Project, &base, &[skill("one", "v1")], Mode::Install, false).unwrap();
        assert_eq!(r.removed, 2, "the shared copy and the link of `two`");
        assert!(!shared(&base).join("two").exists() && !claude(&base).join("two").exists());
        assert!(claude(&base).join("note.md").exists() && claude(&base).join("mine").join("SKILL.md").exists());
        // Updating never removes and never adds.
        let r = place(Scope::Project, &base, &[skill("three", "v1")], Mode::Update, false).unwrap();
        assert_eq!((r.written, r.removed), (0, 0));
        assert!(shared(&base).join("one").exists());
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn a_location_changed_after_planning_is_skipped() {
        let base = tmp();
        let p = plan(Scope::Project, &base, &[skill("one", "v1")], Mode::Install);
        fs::create_dir_all(shared(&base).join("one")).unwrap();
        fs::write(shared(&base).join("one").join("SKILL.md"), "someone else").unwrap();
        let r = apply(&p, &BTreeSet::new()).unwrap();
        assert!(r.changed_since_review.contains(&shared(&base).join("one")));
        assert_eq!(fs::read_to_string(shared(&base).join("one").join("SKILL.md")).unwrap(), "someone else");
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn an_older_copy_in_an_agent_folder_is_left_alone_until_replaced() {
        let base = tmp();
        let old = claude(&base).join("cosmo-uml");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("SKILL.md"), "old copy with my note").unwrap();
        let uml = skills::built_in().into_iter().find(|s| s.name == "cosmo-uml").unwrap();
        let p = plan(Scope::Project, &base, std::slice::from_ref(&uml), Mode::Install);
        assert!(p.ops.iter().any(|o| o.path == old && o.action == Action::LeftAlone(Reason::Changed)));
        let r = apply(&p, &[old.clone()].into_iter().collect()).unwrap();
        assert_eq!(fs::read_to_string(r.backed_up[0].join("SKILL.md")).unwrap(), "old copy with my note");
        assert!(fs::read_to_string(old.join("SKILL.md")).unwrap().contains("name: cosmo-uml"));
        let _ = fs::remove_dir_all(base);
    }
}
