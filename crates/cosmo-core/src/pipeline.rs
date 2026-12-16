//! The design flow. The Manifest comes first (the platform and the rules,
//! `crate::manifest`), then two steps that are always there: the intent
//! (what the user wants, written after a short interview) and the
//! requirements; tasks are generated from them. Every prompt here carries
//! the Manifest's platform ([`platform_section`], [`design_context`]). Everything else is optional and only runs when the
//! user adds it: architecture & diagrams, database, API contracts, UI design
//! and documents. Each step remembers what it was made from, so the Plan can
//! offer "Update" when its sources change.

use crate::config::ProviderSettings;
use crate::diagrams::{self, Kind};
use crate::i18n::t;
use crate::manifest::platform;
use crate::model::now;
use crate::screens::{self, Device};
use crate::store::{Store, write_atomic};
use crate::tasks::{self, Task, TaskStatus};
use anyhow::{Result, anyhow};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

// ---- requirements -----------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReqKind {
    #[default]
    Functional,
    NonFunctional,
}

impl ReqKind {
    pub const ALL: [ReqKind; 2] = [ReqKind::Functional, ReqKind::NonFunctional];
    pub fn key(self) -> &'static str {
        match self {
            ReqKind::Functional => "flow.functional",
            ReqKind::NonFunctional => "flow.non_functional",
        }
    }
}

/// MoSCoW.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    #[default]
    Must,
    Should,
    Could,
    #[serde(alias = "won't")]
    Wont,
}

impl Priority {
    pub const ALL: [Priority; 4] = [Priority::Must, Priority::Should, Priority::Could, Priority::Wont];
    pub fn key(self) -> &'static str {
        match self {
            Priority::Must => "flow.must",
            Priority::Should => "flow.should",
            Priority::Could => "flow.could",
            Priority::Wont => "flow.wont",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Requirement {
    /// Stable id (`R-001`); never reused for another requirement.
    pub id: String,
    pub kind: ReqKind,
    pub priority: Priority,
    pub text: String,
    /// Acceptance criteria, one per line.
    pub acceptance: String,
}

pub fn intent(store: &Store) -> String {
    store.read_text("intent.md")
}

pub fn save_intent(store: &Store, text: &str) -> Result<()> {
    store.write_text("intent.md", text)
}

pub fn requirements(store: &Store) -> Vec<Requirement> {
    store.read_json("requirements.json")
}

/// Change the requirements under their lock: read the file as it is now,
/// apply `f`, write it back (agents write the same file). Never write back a
/// list read earlier.
pub fn update_requirements<R>(store: &Store, f: impl FnOnce(&mut Vec<Requirement>) -> R) -> Result<R> {
    store.update_json("requirements.json", f)
}

fn id_number(id: &str) -> Option<u32> {
    id.trim().trim_start_matches(|c: char| !c.is_ascii_digit()).parse().ok()
}

/// The next free requirement id (never reuses a number in use).
pub fn next_req_id(reqs: &[Requirement]) -> String {
    let n = reqs.iter().filter_map(|r| id_number(&r.id)).max().unwrap_or(0) + 1;
    format!("R-{n:03}")
}

fn norm(s: &str) -> String {
    s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect::<Vec<_>>().join(" ")
}

/// Words that carry no meaning in requirement and task titles.
const FILLER: &[&str] = &[
    "the", "and", "for", "with", "from", "into", "that", "this", "its", "are", "all", "any", "each", "system", "shall", "should", "must", "will", "can", "able",
];

fn words(s: &str) -> std::collections::HashSet<String> {
    norm(s).split(' ').filter(|w| w.len() > 2 && !FILLER.contains(w)).map(String::from).collect()
}

/// Same meaning, near enough: equal after normalising, or ≥ 80 % shared words.
fn similar(a: &str, b: &str) -> bool {
    if norm(a) == norm(b) {
        return true;
    }
    let (wa, wb) = (words(a), words(b));
    if wa.is_empty() || wb.is_empty() {
        return false;
    }
    let shared = wa.intersection(&wb).count() as f32;
    shared / (wa.len().max(wb.len()) as f32) >= 0.8
}

/// Merge regenerated requirements into the existing list. A generated
/// requirement keeps the id of the existing one it names or matches;
/// new ones get fresh ids. Existing ids are never handed to new text.
pub fn merge_requirements(existing: &[Requirement], generated: Vec<Requirement>) -> Vec<Requirement> {
    let mut out: Vec<Requirement> = Vec::new();
    let mut all_ids: Vec<Requirement> = existing.to_vec();
    for mut g in generated {
        let by_id = existing.iter().find(|e| !g.id.trim().is_empty() && e.id == g.id.trim());
        let by_text = existing.iter().find(|e| similar(&e.text, &g.text));
        let keep = by_id.filter(|e| similar(&e.text, &g.text) || by_text.is_none() && words_overlap(&e.text, &g.text)).or(by_text);
        match keep {
            Some(e) if !out.iter().any(|o| o.id == e.id) => g.id = e.id.clone(),
            _ => {
                g.id = next_req_id(&all_ids);
                all_ids.push(g.clone());
            }
        }
        if !out.iter().any(|o| similar(&o.text, &g.text)) {
            out.push(g);
        }
    }
    out
}

/// A refined text keeps its id when about half its words stay.
fn words_overlap(a: &str, b: &str) -> bool {
    let (wa, wb) = (words(a), words(b));
    !wa.is_empty() && !wb.is_empty() && wa.intersection(&wb).count() * 2 >= wa.len().max(wb.len())
}

/// The platform section of a prompt: the Manifest's, or a word against guessing.
pub fn platform_section(store: &Store) -> String {
    let b = platform::brief(&platform::platforms(store));
    if b.is_empty() { format!("{}\n", platform::NO_GUESS) } else { b }
}

pub fn requirements_prompt(intent: &str, platform: &str, manifest_md: &str, existing: &[Requirement]) -> String {
    let current = if existing.is_empty() {
        String::new()
    } else {
        format!(
            "\n## Current requirements\nKeep the id of every requirement that still applies (you may refine its text), drop the ones \
the intent no longer supports, and add new ones without an id.\n{}\n",
            serde_json::to_string_pretty(existing).unwrap_or_default()
        )
    };
    format!(
        "You are a requirements engineer. Derive software requirements (IEEE 29148 style) from the user's intent below.\n\n\
Return ONLY a JSON array, no prose, no code fences. Each element:\n\
{{\"id\":\"R-001\",\"kind\":\"functional\"|\"non_functional\",\"priority\":\"must\"|\"should\"|\"could\"|\"wont\",\
\"text\":\"The system shall ...\",\"acceptance\":\"one checkable criterion per line\"}}\n\n\
Each requirement is singular, unambiguous and verifiable. 6–20 requirements. Use MoSCoW honestly: not everything is a Must.\n\n\
Write the requirements for the target platform below; a requirement about another platform only when the intent asks for one.\n\n\
## Intent\n{intent}\n{current}\n{platform}\n## Manifest (for non-functional requirements)\n{manifest_md}\n"
    )
}

/// Pull the first JSON array out of a model reply (tolerates fences/prose).
pub fn extract_json_array(reply: &str) -> Result<serde_json::Value> {
    let start = reply.find('[').ok_or_else(|| anyhow!("no JSON array in the reply"))?;
    // `]` before the first `[` only ("] … [") is no array either.
    let end = reply.rfind(']').filter(|&e| e > start).ok_or_else(|| anyhow!("no JSON array in the reply"))?;
    Ok(serde_json::from_str(&reply[start..=end])?)
}

/// Pull the first JSON object out of a model reply.
pub fn extract_json_object(reply: &str) -> Result<serde_json::Value> {
    let start = reply.find('{').ok_or_else(|| anyhow!("no JSON object in the reply"))?;
    let end = reply.rfind('}').filter(|&e| e > start).ok_or_else(|| anyhow!("no JSON object in the reply"))?;
    Ok(serde_json::from_str(&reply[start..=end])?)
}

pub fn parse_requirements(reply: &str) -> Result<Vec<Requirement>> {
    let reqs: Vec<Requirement> = serde_json::from_value(extract_json_array(reply)?)?;
    Ok(reqs.into_iter().filter(|r| !r.text.trim().is_empty()).collect())
}

/// Derive or update requirements from a model reply; returns how many there are.
pub fn apply_requirements(store: &Store, reply: &str) -> Result<usize> {
    let drafted = parse_requirements(reply)?;
    let n = update_requirements(store, |all| {
        *all = merge_requirements(all, drafted);
        all.len()
    })?;
    let from = digest(&intent(store));
    update_state(store, |s| s.reqs_from = from)?;
    Ok(n)
}

// ---- the intent interview -----------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Question {
    pub question: String,
    /// A likely answer, shown as a hint.
    pub suggestion: String,
    pub answer: String,
}

/// The interview in progress: the user's rough idea and the questions.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Interview {
    pub idea: String,
    pub questions: Vec<Question>,
}

const INTERVIEW: &str = "interview.json";

pub fn interview(store: &Store) -> Interview {
    store.read_json(INTERVIEW)
}

pub fn save_interview(store: &Store, i: &Interview) -> Result<()> {
    store.write_json(INTERVIEW, i)
}

pub fn clear_interview(store: &Store) -> Result<()> {
    let p = store.path(INTERVIEW);
    if p.exists() {
        std::fs::remove_file(p)?;
    }
    Ok(())
}

/// `platform`: [`platform_section`]; a platform the Manifest fixed is not asked again.
pub fn interview_prompt(idea: &str, platform: &str) -> String {
    let fixed = if platform.starts_with("## ") { " The platform is already fixed (below): do not ask about it." } else { "" };
    format!(
        "A user wants to build software and described it in their own words below. Before anything is written down, ask the \
3–6 short questions whose answers would change the requirements most (users, core workflow, scale, platforms, data, \
integrations, constraints). Skip what the description already answers.{fixed} One question each, plain language.\n\n\
Return ONLY a JSON array, no prose, no code fences:\n\
[{{\"question\":\"Who will use it day to day?\",\"suggestion\":\"a short likely answer\"}}]\n\n\
## The user's description\n{idea}\n\n{platform}"
    )
}

pub fn parse_questions(reply: &str) -> Result<Vec<Question>> {
    let v: Vec<Question> = serde_json::from_value(extract_json_array(reply)?)?;
    let v: Vec<Question> = v.into_iter().filter(|q| !q.question.trim().is_empty()).take(8).collect();
    if v.is_empty() {
        return Err(anyhow!("no questions in the reply"));
    }
    Ok(v)
}

pub fn intent_prompt(i: &Interview, platform: &str) -> String {
    let mut qa = String::new();
    for q in &i.questions {
        let a = if q.answer.trim().is_empty() { "(no answer; leave it open)" } else { q.answer.trim() };
        qa.push_str(&format!("- Q: {}\n  A: {a}\n", q.question.trim()));
    }
    format!(
        "Write the intent of this software project from the user's description and their answers. It is the first thing every \
agent and teammate reads.\n\n\
Format: Markdown, under 250 words. One short paragraph saying what it is, for whom and on which platform, then a few bullet \
points for goals, scope and constraints. Use the user's words and decisions; do not invent features; no requirement ids; no headings.\n\n\
Return ONLY the Markdown.\n\n## Description\n{}\n\n## Answers\n{qa}\n{platform}",
        i.idea.trim()
    )
}

/// Strip code fences and chatter around a Markdown or YAML reply.
pub fn clean_text(reply: &str) -> String {
    let t = reply.trim();
    if let Some(start) = t.find("```") {
        let after = &t[start + 3..];
        let body_start = after.find('\n').map(|i| i + 1).unwrap_or(0);
        let body = &after[body_start..];
        if let Some(end) = body.rfind("```") {
            return body[..end].trim().to_string() + "\n";
        }
    }
    t.to_string() + "\n"
}

// ---- tasks ----------------------------------------------------------------------

pub fn tasks_prompt(intent: &str, platform: &str, reqs: &[Requirement], existing: &[Task], design: &str) -> String {
    let reqs = serde_json::to_string_pretty(reqs).unwrap_or_default();
    let mut have = String::new();
    for t in existing {
        have.push_str(&format!("- {} [{}] ({})\n", t.title, t.requirements.join(", "), t.status.key().trim_start_matches("status.")));
    }
    let have = if have.is_empty() {
        String::new()
    } else {
        format!(
            "\n## Tasks that already exist\nDo not repeat them. Return only the work they do not cover yet (new or changed \
requirements). An empty array is a fine answer.\n{have}"
        )
    };
    format!(
        "You are a tech lead. Break these requirements into implementation tasks.\n\n\
Return ONLY a JSON array, no prose, no code fences. Each element:\n\
{{\"title\":\"short imperative title\",\"detail\":\"what to do and what done means\",\"requirements\":[\"R-001\"]}}\n\n\
Tasks are small (one agent session each), ordered foundation first, and together cover every requirement except Won't. \
Tests belong only to critical parts (business rules, data integrity, security and money paths, public APIs, complex \
algorithms); do not add a test task for every change. Plan the work for the target platform below and no other.\n\n\
## Intent\n{intent}\n\n{platform}\n## Requirements\n{reqs}\n{design}{have}"
    )
}

#[derive(Deserialize)]
struct DraftTask {
    title: String,
    #[serde(default)]
    detail: String,
    #[serde(default)]
    requirements: Vec<String>,
}

/// What generating tasks did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TaskMerge {
    pub added: usize,
    /// Drafts that matched an existing task (their requirement links were merged in).
    pub merged: usize,
}

/// Merge drafted tasks into a task list without duplicates.
fn merge_tasks(all: &mut Vec<Task>, drafts: Vec<DraftTask>, worktree: bool) -> TaskMerge {
    let mut res = TaskMerge::default();
    let base = now();
    for (i, d) in drafts.into_iter().enumerate() {
        if d.title.trim().is_empty() {
            continue;
        }
        if let Some(t) = all.iter_mut().find(|t| similar(&t.title, &d.title)) {
            let mut changed = false;
            for r in d.requirements {
                if !t.requirements.contains(&r) {
                    t.requirements.push(r);
                    changed = true;
                }
            }
            if t.detail.trim().is_empty() && !d.detail.trim().is_empty() && t.status == TaskStatus::Todo {
                t.detail = d.detail;
                changed = true;
            }
            if changed {
                t.updated = base;
            }
            res.merged += 1;
            continue;
        }
        let mut t = Task::new(d.title.trim(), d.detail);
        t.requirements = d.requirements;
        t.created = base + i as i64; // keep generated order stable
        t.placement = if worktree { tasks::Placement::Worktree } else { tasks::Placement::Main };
        all.push(t);
        res.added += 1;
    }
    res
}

/// Parse generated tasks and merge them into the task list.
pub fn apply_tasks(store: &Store, reply: &str, worktree: bool) -> Result<TaskMerge> {
    let drafts: Vec<DraftTask> = serde_json::from_value(extract_json_array(reply)?)?;
    let res = tasks::update(store, |all| merge_tasks(all, drafts, worktree))?;
    let from = digest(&reqs_text(&requirements(store)));
    update_state(store, |s| s.tasks_from = from)?;
    Ok(res)
}

/// Requirement ids no task covers (Won't excluded).
pub fn uncovered(reqs: &[Requirement], tasks: &[Task]) -> Vec<String> {
    reqs.iter()
        .filter(|r| r.priority != Priority::Wont && !tasks.iter().any(|t| t.requirements.contains(&r.id)))
        .map(|r| r.id.clone())
        .collect()
}

// ---- optional steps ---------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Step {
    Architecture,
    Database,
    Api,
    UiDesign,
    Documents,
}

impl Step {
    pub const ALL: [Step; 5] = [Step::Architecture, Step::Database, Step::Api, Step::UiDesign, Step::Documents];

    pub fn key(self) -> &'static str {
        match self {
            Step::Architecture => "step.architecture",
            Step::Database => "step.database",
            Step::Api => "step.api",
            Step::UiDesign => "step.ui",
            Step::Documents => "step.docs",
        }
    }

    pub fn skills(self) -> &'static [&'static str] {
        match self {
            Step::Architecture => &["cosmo-architecture", "cosmo-uml", "cosmo-cloudarch"],
            Step::Database => &["cosmo-erd"],
            Step::Api => &["cosmo-api"],
            Step::UiDesign => &["cosmo-ux"],
            Step::Documents => &["cosmo-standards", "cosmo-security", "cosmo-design-review"],
        }
    }
}

/// What the project is, for picking diagrams.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProjectType {
    #[default]
    WebApp,
    Microservices,
    Mobile,
    Desktop,
    Api,
    Library,
    Cli,
    DataPipeline,
    Serverless,
    Embedded,
    Fpga,
    Ml,
    Game,
}

impl ProjectType {
    pub const ALL: [ProjectType; 13] = [
        ProjectType::WebApp,
        ProjectType::Microservices,
        ProjectType::Mobile,
        ProjectType::Desktop,
        ProjectType::Api,
        ProjectType::Library,
        ProjectType::Cli,
        ProjectType::DataPipeline,
        ProjectType::Serverless,
        ProjectType::Embedded,
        ProjectType::Fpga,
        ProjectType::Ml,
        ProjectType::Game,
    ];

    pub fn key(self) -> &'static str {
        match self {
            ProjectType::WebApp => "ptype.web",
            ProjectType::Microservices => "ptype.microservices",
            ProjectType::Mobile => "ptype.mobile",
            ProjectType::Desktop => "ptype.desktop",
            ProjectType::Api => "ptype.api",
            ProjectType::Library => "ptype.library",
            ProjectType::Cli => "ptype.cli",
            ProjectType::DataPipeline => "ptype.data",
            ProjectType::Serverless => "ptype.serverless",
            ProjectType::Embedded => "ptype.embedded",
            ProjectType::Fpga => "ptype.fpga",
            ProjectType::Ml => "ptype.ml",
            ProjectType::Game => "ptype.game",
        }
    }

    fn column(self) -> usize {
        ProjectType::ALL.iter().position(|p| *p == self).unwrap_or(0)
    }

    pub fn from_preset(p: crate::manifest::Preset) -> Self {
        use crate::manifest::Preset as P;
        match p {
            P::Web => ProjectType::WebApp,
            P::Mobile => ProjectType::Mobile,
            P::Desktop => ProjectType::Desktop,
            P::Library => ProjectType::Library,
            P::Cli => ProjectType::Cli,
            P::Embedded => ProjectType::Embedded,
            P::Fpga => ProjectType::Fpga,
            P::Ml => ProjectType::Ml,
        }
    }
}

/// How much a project type needs an item.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Need {
    Recommended,
    Optional,
    Unusual,
}

/// Diagram kinds of the Architecture step with R(ecommended), O(ptional) or
/// - (unusual) per project type, in [`ProjectType::ALL`] order.
const ARCH_DIAGRAMS: &[(&str, &str)] = &[
    ("high-level", "RRRRO--RRO-RR"),
    ("c4-context", "RRRRROOOROOOO"),
    ("c4-container", "RRROR--RR--R-"),
    ("c4-component", "OOOOR------O-"),
    ("microservice", "-R--O--OO---O"),
    ("dataflow", "OOO-O--RORRR-"),
    ("uml-usecase", "RRRRO-O-OO-OO"),
    ("uml-class", "ROORORO--O-OR"),
    ("uml-package", "O-ORORRO-OOOO"),
    ("uml-component", "OOOROOOO-ROOR"),
    ("uml-sequence", "RRRRRROORRROO"),
    ("uml-activity", "OOOOOORROOORO"),
    ("uml-state", "OOROOOO-ORR-R"),
    ("uml-deployment", "RROOR--RRRORO"),
    ("nn-architecture", "-------O-O-RO"),
    ("hw-schematic", "---------RO--"),
    ("fpga-block", "---------OR--"),
];

fn need_of(code: &str, t: ProjectType) -> Need {
    match code.as_bytes().get(t.column()) {
        Some(b'R') => Need::Recommended,
        Some(b'O') => Need::Optional,
        _ => Need::Unusual,
    }
}

/// One thing a step can produce.
#[derive(Clone, Debug, PartialEq)]
pub struct StepOption {
    /// A diagram kind id, or the step's own item id (`openapi`, `screens`, `architecture-doc`…).
    pub id: &'static str,
    pub need: Need,
}

/// What a step can produce for a project type, recommended first.
pub fn step_options(step: Step, t: ProjectType) -> Vec<StepOption> {
    let o = |id, need| StepOption { id, need };
    let mut v = match step {
        Step::Architecture => ARCH_DIAGRAMS.iter().map(|(id, code)| o(*id, need_of(code, t))).collect(),
        Step::Database => vec![o("erd", Need::Recommended), o("dataflow", Need::Optional)],
        Step::Api => vec![o("openapi", Need::Recommended), o("asyncapi", Need::Optional)],
        Step::UiDesign => vec![o("screens", Need::Recommended), o("ux-flow", Need::Recommended)],
        Step::Documents => vec![
            o("architecture-doc", Need::Recommended),
            o("standards-doc", Need::Recommended),
            o("security-doc", Need::Recommended),
            o("test-plan", Need::Optional),
        ],
    };
    v.sort_by_key(|x| x.need);
    v
}

/// Display name of a step option.
pub fn option_label(id: &str) -> String {
    match Kind::from_id(id) {
        Some(k) => t(&k.key()),
        None => t(&format!("stepitem.{id}")),
    }
}

/// One-line description of a step option.
pub fn option_desc(id: &str) -> String {
    match Kind::from_id(id) {
        Some(k) => t(&format!("{}.desc", k.key())),
        None => t(&format!("stepitem.{id}.desc")),
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StepState {
    pub enabled: bool,
    /// Chosen option ids; `None` = the recommended ones.
    pub picks: Option<Vec<String>>,
    /// Digest of the sources at the last run; empty = never ran.
    pub ran_from: String,
    pub ran_at: i64,
}

/// The Architecture step for one project of the workspace.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectPlan {
    /// The user's choice; `None` = the project's preset.
    pub project_type: Option<ProjectType>,
    /// Chosen diagram kinds; `None` = the recommended ones.
    pub picks: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PipelineState {
    pub steps: BTreeMap<Step, StepState>,
    pub project_type: Option<ProjectType>,
    /// The Architecture step per project, by project id (a workspace with
    /// several projects draws each one's diagrams).
    pub projects: BTreeMap<String, ProjectPlan>,
    /// Digest of the intent the requirements were derived from.
    pub reqs_from: String,
    /// Digest of the requirements the tasks were generated from.
    pub tasks_from: String,
    /// The user dismissed "Analyse this project".
    pub analysis_dismissed: bool,
    pub analysed_at: i64,
}

impl PipelineState {
    pub fn step(&self, s: Step) -> StepState {
        self.steps.get(&s).cloned().unwrap_or_default()
    }

    pub fn enabled(&self) -> Vec<Step> {
        Step::ALL.into_iter().filter(|s| self.step(*s).enabled).collect()
    }

    /// The options picked for a step (the recommended ones until the user chooses).
    pub fn picks(&self, s: Step, t: ProjectType) -> Vec<String> {
        self.step(s).picks.unwrap_or_else(|| recommended(s, t))
    }

    /// The workspace's own architecture diagrams. With several projects
    /// each draws its own, so the workspace starts with the views of the
    /// whole system that one of its projects needs.
    pub fn workspace_picks(&self, t: ProjectType, projects: &[ProjectScope]) -> Vec<String> {
        if projects.is_empty() || self.step(Step::Architecture).picks.is_some() {
            return self.picks(Step::Architecture, t);
        }
        SYSTEM_VIEWS.iter().filter(|id| projects.iter().any(|p| recommended(Step::Architecture, p.ptype).iter().any(|r| r == *id))).map(|id| id.to_string()).collect()
    }

    /// A project's architecture diagrams (the recommended ones for its type until the user chooses).
    pub fn project_picks(&self, p: &ProjectScope) -> Vec<String> {
        self.projects.get(&p.id).and_then(|x| x.picks.clone()).unwrap_or_else(|| recommended(Step::Architecture, p.ptype))
    }
}

/// Views of a whole system rather than of one project's inside.
const SYSTEM_VIEWS: &[&str] = &["high-level", "c4-context", "uml-deployment"];

/// The Architecture step's options for the workspace of several projects:
/// the views of the whole system first, the rest are each project's own.
pub fn workspace_options(t: ProjectType) -> Vec<StepOption> {
    let mut v: Vec<StepOption> =
        step_options(Step::Architecture, t).into_iter().map(|o| StepOption { need: if SYSTEM_VIEWS.contains(&o.id) { Need::Recommended } else { Need::Unusual }, ..o }).collect();
    v.sort_by_key(|x| x.need);
    v
}

fn recommended(s: Step, t: ProjectType) -> Vec<String> {
    step_options(s, t).into_iter().filter(|o| o.need == Need::Recommended).map(|o| o.id.to_string()).collect()
}

/// Does a project of this type have a user interface to design?
pub fn has_ui(t: ProjectType) -> bool {
    matches!(t, ProjectType::WebApp | ProjectType::Mobile | ProjectType::Desktop | ProjectType::Game)
}

// ---- the projects of a workspace -------------------------------------------------

/// One project of the workspace the Architecture step draws for: one the
/// Manifest names, or (when it names none) one found in the folders.
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectScope {
    pub id: String,
    pub name: String,
    /// Workspace-relative folders.
    pub paths: Vec<String>,
    pub ptype: ProjectType,
}

impl ProjectScope {
    /// Where a diagram of this project is saved (`<project>-<diagram>`).
    fn diagram_name(&self, kind: Kind) -> String {
        format!("{}-{}", self.id, diagram_name(kind))
    }

    /// What the agent is told: draw this project only.
    fn note(&self) -> String {
        let ptype = serde_json::to_value(self.ptype).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
        format!(
            "\n### Scope\nThis diagram is of one project of the workspace: \"{}\" (project type {ptype}), in {}. Read and draw only that \
project; other projects of the workspace appear only as external systems where this one talks to them.\n",
            self.name,
            self.paths.iter().map(|p| format!("`{p}/`")).collect::<Vec<_>>().join(", ")
        )
    }
}

/// The workspace's projects: the Manifest's, else those `detected` in its
/// folders. A single project is the workspace itself (none listed).
pub fn scopes_from(m: &crate::manifest::Manifest, st: &PipelineState, detected: &[crate::manifest::scan::Suggestion]) -> Vec<ProjectScope> {
    let mut list: Vec<(String, String, Vec<String>, Option<crate::manifest::Preset>)> =
        m.projects.iter().filter(|p| !p.id.is_empty()).map(|p| (p.id.clone(), p.name.clone(), p.paths.clone(), p.presets.first().copied())).collect();
    if m.projects.is_empty() {
        let mut taken: Vec<String> = vec![];
        for s in detected {
            let base = crate::model::slug(&s.name);
            let id = if taken.contains(&base) { (2..).map(|n| format!("{base}-{n}")).find(|c| !taken.contains(c)).unwrap_or(base) } else { base };
            taken.push(id.clone());
            list.push((id, s.name.clone(), vec![s.path.clone()], s.presets.first().copied()));
        }
    }
    if list.len() < 2 {
        return vec![];
    }
    list.into_iter()
        .map(|(id, name, paths, preset)| {
            let ptype = st.projects.get(&id).and_then(|p| p.project_type).or(preset.map(ProjectType::from_preset)).unwrap_or_default();
            ProjectScope { id, name, paths, ptype }
        })
        .collect()
}

/// The workspace's projects, looking in its folders when the Manifest names none (blocking).
pub fn project_scopes(store: &Store, root: &Path) -> Vec<ProjectScope> {
    let m = crate::manifest::load(store);
    let detected = if m.projects.is_empty() { crate::manifest::scan::detect(root, |_| false).projects } else { vec![] };
    scopes_from(&m, &state(store), &detected)
}

const STATE: &str = "pipeline.json";

pub fn state(store: &Store) -> PipelineState {
    store.read_json(STATE)
}

pub fn update_state(store: &Store, f: impl FnOnce(&mut PipelineState)) -> Result<()> {
    store.update_json(STATE, f)
}

/// FNV-1a, stable across builds (digests are stored on disk).
pub fn digest(text: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

fn reqs_text(reqs: &[Requirement]) -> String {
    serde_json::to_string(reqs).unwrap_or_default()
}

/// Digest of what optional steps are made from: intent and requirements.
pub fn sources_digest(store: &Store) -> String {
    digest(&format!("{}\n{}", intent(store), reqs_text(&requirements(store))))
}

/// Freshness of a part of the flow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fresh {
    /// Never made.
    New,
    UpToDate,
    /// Its sources changed since it was made: offer "Update".
    Update,
}

fn fresh(made_from: &str, current: &str, exists: bool) -> Fresh {
    if !exists {
        Fresh::New
    } else if made_from.is_empty() || made_from == current {
        Fresh::UpToDate
    } else {
        Fresh::Update
    }
}

pub fn requirements_fresh(store: &Store, st: &PipelineState) -> Fresh {
    fresh(&st.reqs_from, &digest(&intent(store)), !requirements(store).is_empty())
}

pub fn tasks_fresh(store: &Store, st: &PipelineState) -> Fresh {
    fresh(&st.tasks_from, &digest(&reqs_text(&requirements(store))), !tasks::load(store).is_empty())
}

pub fn step_fresh(store: &Store, st: &PipelineState, s: Step) -> Fresh {
    let ss = st.step(s);
    fresh(&ss.ran_from, &sources_digest(store), ss.ran_at > 0)
}

/// The project type: the user's choice, else the manifest's first preset,
/// else what the files suggest, else a web app.
pub fn project_type(store: &Store, root: &Path) -> ProjectType {
    if let Some(t) = state(store).project_type {
        return t;
    }
    let m = crate::manifest::load(store);
    if let Some(p) = m.presets.first().or_else(|| m.projects.first().and_then(|p| p.presets.first())) {
        return ProjectType::from_preset(*p);
    }
    let d = crate::manifest::scan::detect(root, |_| false);
    d.root.first().or_else(|| d.projects.first().and_then(|s| s.presets.first())).map(|p| ProjectType::from_preset(*p)).unwrap_or_default()
}

// ---- jobs: what running a step does --------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum JobKind {
    /// Draw (or revise) a diagram of this kind, saved under `name`.
    Diagram { kind: Kind, name: String },
    /// Write a text file in the workspace (contract or document).
    File { path: String, what: &'static str },
    /// Decide which screens to design, then design each.
    ScreenPlan,
    Screen { title: String, description: String, device: Device },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Job {
    pub step: Step,
    /// What the job makes, for progress text.
    pub title: String,
    pub kind: JobKind,
    /// Describe the existing code (analysis) instead of designing new.
    pub from_code: bool,
    /// The project of the workspace it draws; `None` = the workspace.
    pub project: Option<ProjectScope>,
}

fn diagram_name(kind: Kind) -> &'static str {
    match kind {
        Kind::HighLevel => "high-level",
        Kind::C4Context => "system-context",
        Kind::C4Container => "containers",
        Kind::C4Component => "components",
        Kind::Microservice => "microservices",
        Kind::Dataflow => "data-flow",
        Kind::UmlUsecase => "use-cases",
        Kind::UmlClass => "domain-classes",
        Kind::UmlPackage => "packages",
        Kind::UmlComponent => "modules",
        Kind::UmlSequence => "main-sequence",
        Kind::UmlActivity => "main-activity",
        Kind::UmlState => "states",
        Kind::UmlDeployment => "deployment",
        Kind::Erd => "data-model",
        Kind::UxFlow => "ux-flow",
        Kind::NnArchitecture => "model",
        Kind::HwSchematic => "hardware",
        Kind::FpgaBlock => "fpga-blocks",
        Kind::Freeform => "canvas",
    }
}

fn file_job(id: &str) -> Option<(&'static str, &'static str)> {
    Some(match id {
        "openapi" => ("contracts/openapi.yaml", "openapi"),
        "asyncapi" => ("contracts/asyncapi.yaml", "asyncapi"),
        "architecture-doc" => ("docs/architecture.md", "architecture"),
        "standards-doc" => ("docs/standards.md", "standards"),
        "security-doc" => ("docs/security.md", "security"),
        "test-plan" => ("docs/test-plan.md", "test-plan"),
        _ => return None,
    })
}

/// The diagram key (workspace-relative path) a step writes.
pub fn diagram_key(name: &str) -> String {
    format!(".cosmo/diagrams/{name}.json")
}

/// What a step option produced, if it exists: a diagram key or a file path.
#[derive(Clone, Debug, PartialEq)]
pub enum Output {
    Diagram(String),
    File(std::path::PathBuf),
}

/// What a project's architecture option produced, if it exists.
pub fn project_output(store: &Store, p: &ProjectScope, id: &str) -> Option<Output> {
    let name = p.diagram_name(Kind::from_id(id)?);
    store.diagrams_dir().join(format!("{name}.json")).exists().then(|| Output::Diagram(diagram_key(&name)))
}

pub fn option_output(store: &Store, id: &str) -> Option<Output> {
    if let Some(k) = Kind::from_id(id) {
        let name = diagram_name(k);
        return store.diagrams_dir().join(format!("{name}.json")).exists().then(|| Output::Diagram(diagram_key(name)));
    }
    if id == "screens" {
        return None;
    }
    let (path, _) = file_job(id)?;
    let p = store.root().parent()?.join(path);
    p.exists().then_some(Output::File(p))
}

/// The jobs that make a step's picked items.
pub fn step_jobs(step: Step, picks: &[String], from_code: bool) -> Vec<Job> {
    let mut jobs = Vec::new();
    for id in picks {
        let kind = if let Some(k) = Kind::from_id(id) {
            JobKind::Diagram { kind: k, name: diagram_name(k).to_string() }
        } else if id == "screens" {
            JobKind::ScreenPlan
        } else if let Some((path, what)) = file_job(id) {
            JobKind::File { path: path.to_string(), what }
        } else {
            continue;
        };
        jobs.push(Job { step, title: option_label(id), kind, from_code, project: None });
    }
    jobs
}

/// The jobs that draw a project's picked architecture diagrams.
pub fn project_jobs(p: &ProjectScope, picks: &[String], from_code: bool) -> Vec<Job> {
    picks
        .iter()
        .filter_map(|id| Kind::from_id(id))
        .map(|kind| Job {
            step: Step::Architecture,
            title: format!("{} · {}", p.name, t(&kind.key())),
            kind: JobKind::Diagram { kind, name: p.diagram_name(kind) },
            from_code,
            project: Some(p.clone()),
        })
        .collect()
}

/// Intent, requirements, the target platform and the Manifest's rules,
/// compact, for every generation prompt (pipeline jobs, the Diagrams and
/// Screens pages): agents design for the platform the user chose and by
/// the rules they set, not for a guess.
pub fn design_context(store: &Store) -> String {
    let intent = intent(store);
    let mut s = format!("### Intent\n{}\n\n### Requirements\n", intent.trim());
    let reqs = requirements(store);
    for r in &reqs {
        s.push_str(&format!("- {} [{:?}] {}\n", r.id, r.priority, r.text));
    }
    s.push('\n');
    s.push_str(&platform_section(store).replacen("## ", "### ", 1));
    let m = crate::manifest::load(store);
    let text = format!("{intent}\n{}", reqs_text(&reqs));
    if let Some(rules) = m.prompt_for(&text, &[]) {
        s.push_str(&format!("\n{}", rules.replacen("## Manifest", "### Manifest", 1).replace("\n### ", "\n#### ")));
    }
    s
}

fn code_note(from_code: bool) -> &'static str {
    if from_code {
        "Describe the system as the code in the current folder implements it today (read it; do not change anything). \
Do not invent parts the code does not have."
    } else {
        "Design from the intent and requirements below. If code already exists in the current folder, stay consistent with it."
    }
}

fn file_prompt(what: &str, from_code: bool, context: &str, existing: Option<&str>) -> String {
    let (task, format) = match what {
        "openapi" => (
            "Write the HTTP API contract as OpenAPI 3.1 YAML: every operation with operationId, a summary, request and response \
schemas, error responses as RFC 9457 problem+json, and `x-cosmo-requirements` listing the requirement ids it serves.",
            "YAML",
        ),
        "asyncapi" => (
            "Write the event / WebSocket API contract as AsyncAPI 3.0 YAML: channels, messages with payload schemas, and \
`x-cosmo-requirements` on each operation.",
            "YAML",
        ),
        "architecture" => (
            "Write the architecture description (ISO/IEC/IEEE 42010 style, short): stakeholders and concerns, the main views \
(refer to the diagrams in .cosmo/diagrams when they exist), key decisions as small ADRs (context, decision, consequences), risks.",
            "Markdown",
        ),
        "standards" => (
            "Decide which engineering, security and regulatory standards apply to this project (for example ISO/IEC 25010, \
OWASP ASVS, WCAG 2.2, GDPR/KVKK, IEC 62304, ISO 26262, PCI DSS) and write, for each: why it applies, the concrete \
obligations, and the gaps. Only standards that really apply.",
            "Markdown",
        ),
        "security" => (
            "Write a security analysis: assets and trust boundaries, a STRIDE threat model over the main flows, the OWASP Top 10 \
items that matter here, and concrete mitigations ordered by risk.",
            "Markdown",
        ),
        _ => (
            "Write a short test plan: what is critical and must be tested (business rules, data integrity, security and money \
paths, public APIs, complex algorithms), how (unit, integration, end-to-end), and which requirement each test verifies. \
Do not plan tests for trivial code.",
            "Markdown",
        ),
    };
    let revise = existing.map(|e| format!("\n\nUpdate this existing version; keep what is still right:\n{e}")).unwrap_or_default();
    format!("{task}\n\n{}\n\nReturn ONLY the {format}, no commentary.{revise}\n\n## Project\n{context}\n", code_note(from_code))
}

fn screen_plan_prompt(from_code: bool, context: &str, device: Device) -> String {
    format!(
        "List the key screens of this product's user interface (at most 6), one per main user task.\n{}\n\n\
Return ONLY a JSON array, no prose:\n[{{\"title\":\"Sign in\",\"description\":\"what the screen shows and does\",\"device\":\"{}\"}}]\n\
`device` is where the screen runs: \"web\" (a site or web app in a browser), \"desktop\" (a desktop application), \
\"tablet\" or \"mobile\" (a phone app); the product's platform is {} unless the project says otherwise.\n\
If the product has no user interface, return [].\n\n## Project\n{context}\n",
        code_note(from_code),
        device.id(),
        device.id()
    )
}

#[derive(Deserialize)]
struct PlannedScreen {
    title: String,
    #[serde(default)]
    description: String,
    /// Missing or unknown: the workspace's own platform.
    #[serde(default, deserialize_with = "lenient_device")]
    device: Option<Device>,
}

fn lenient_device<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<Option<Device>, D::Error> {
    let v = Option::<String>::deserialize(d)?;
    Ok(v.and_then(|id| Device::from_id(id.trim().to_ascii_lowercase().as_str())))
}

/// What a job left: follow-up jobs (screen plans expand into screens) and
/// notices for the user (a result that strays from the Manifest's platform).
#[derive(Debug, Default)]
pub struct Ran {
    pub more: Vec<Job>,
    pub warnings: Vec<String>,
}

/// Run one job (blocking).
pub fn run_job(store: &Store, root: &Path, settings: &ProviderSettings, job: &Job) -> Result<Ran> {
    let context = design_context(store);
    let platforms = platform::platforms(store);
    let ask = |prompt: &str| crate::providers::complete(settings, "default", prompt, root);
    match &job.kind {
        JobKind::Diagram { kind, name } => {
            let key = diagram_key(name);
            let existing = diagrams::list(store).into_iter().find(|(k, _)| *k == key).map(|(_, d)| d);
            let request = if job.from_code {
                "the system as the code implements it today (read the code; describe, do not redesign)"
            } else if existing.is_some() {
                "bring it up to date with the intent and requirements below"
            } else {
                ""
            };
            let mut ctx = context.clone();
            if !job.from_code {
                ctx.push_str("\nIf code already exists in the current folder, stay consistent with it.\n");
            }
            if let Some(p) = &job.project {
                ctx.push_str(&p.note());
            }
            let reply = ask(&diagrams::prompt(*kind, request, &ctx, existing.as_ref()))?;
            let mut d = diagrams::parse_reply(&reply, *kind)?;
            if d.title.trim().is_empty() {
                d.title = job.title.clone();
            }
            if let Some(p) = &job.project {
                // The project it belongs to, for the Diagrams list.
                let mut meta = d.meta.take().and_then(|m| m.as_object().cloned()).unwrap_or_default();
                meta.insert("project".into(), serde_json::Value::String(p.id.clone()));
                d.meta = Some(serde_json::Value::Object(meta));
            }
            let fit = platform::fit_diagram(&mut d, &platforms, platform::from_key(&key));
            diagrams::save(store, &key, &d)?;
            Ok(Ran { warnings: fit.warning(&platforms).map(|w| format!("{}: {w}", job.title)).into_iter().collect(), ..Default::default() })
        }
        JobKind::File { path, what } => {
            let full = root.join(path);
            let existing = std::fs::read_to_string(&full).ok();
            let text = clean_text(&ask(&file_prompt(what, job.from_code, &context, existing.as_deref()))?);
            if text.trim().is_empty() {
                return Err(anyhow!("the reply was empty"));
            }
            write_atomic(&full, text.as_bytes())?;
            Ok(Ran::default())
        }
        JobKind::ScreenPlan => {
            let device = screens::default_device(store);
            let planned: Vec<PlannedScreen> = serde_json::from_value(extract_json_array(&ask(&screen_plan_prompt(job.from_code, &context, device))?)?)?;
            let more = planned
                .into_iter()
                .filter(|p| !p.title.trim().is_empty())
                .take(6)
                .map(|p| Job {
                    step: job.step,
                    title: p.title.clone(),
                    // A phone layout for a web product (or the other way) is the plan's slip, not a choice.
                    kind: JobKind::Screen { title: p.title, description: p.description, device: platform::device_for(p.device.unwrap_or(device), &platforms) },
                    from_code: job.from_code,
                    project: None,
                })
                .collect();
            Ok(Ran { more, ..Default::default() })
        }
        JobKind::Screen { title, description, device } => {
            // A screen made before names kept Turkish letters is revised, not doubled.
            let old = crate::model::slug(title);
            let name = if screens::html_path(store, &old).exists() { old } else { screens::name_for(title) };
            let existing = std::fs::read_to_string(screens::html_path(store, &name)).ok();
            let what = if job.from_code { format!("{title}: recreate this screen faithfully from the code. {description}") } else { format!("{title}: {description}") };
            let others: Vec<_> = screens::list(store).into_iter().filter(|s| s.name != name).collect();
            let html = screens::extract_html(&ask(&screens::prompt(&what, *device, &context, existing.as_deref(), &others))?)?;
            let warning = platform::check_html(&html, *device, &platforms).map(|w| format!("{title}: {w}"));
            screens::save(store, screens::Screen { name, title: title.clone(), prompt: description.clone(), device: *device, ..Default::default() }, &html)?;
            Ok(Ran { warnings: warning.into_iter().collect(), ..Default::default() })
        }
    }
}

/// Record that a step ran from the current sources.
pub fn mark_ran(store: &Store, step: Step) -> Result<()> {
    let from = sources_digest(store);
    update_state(store, |s| {
        let e = s.steps.entry(step).or_default();
        e.enabled = true;
        e.ran_from = from;
        e.ran_at = now();
    })
}

// ---- analysing an existing project ----------------------------------------------

const CODE_EXT: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "py", "go", "java", "kt", "kts", "swift", "c", "cc", "cpp", "h", "hpp", "cs", "rb", "php", "scala", "dart", "vue",
    "svelte", "ex", "exs", "erl", "hs", "lua", "zig", "v", "sv", "vhd", "vhdl", "ipynb", "mm", "fs", "clj", "elm",
];

/// Does the folder hold source code (bounded look)?
pub fn has_code(root: &Path) -> bool {
    crate::manifest::scan::list_files(root).iter().any(|f| {
        let ext = f.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
        CODE_EXT.contains(&ext.as_str())
    })
}

/// Should the Plan offer "Analyse this project"? Code but no intent or requirements yet.
pub fn offer_analysis(store: &Store, root: &Path) -> bool {
    let st = state(store);
    !st.analysis_dismissed && st.analysed_at == 0 && intent(store).trim().is_empty() && requirements(store).is_empty() && has_code(root)
}

pub fn analysis_prompt() -> String {
    "Analyse the existing software project in the current folder. Read it; do not change any file.\n\n\
Inventory first: languages and frameworks, entry points, modules, data layer, interfaces (routes, commands, events), UI, \
tests. Skip dependencies, build output and generated files; on a large repository read the entry points and representative \
files.\n\n\
Then reverse-engineer:\n\
1. the intent: what the product is, for whom, its main capabilities and what is clearly unfinished (Markdown, under 250 words);\n\
2. the requirements the code implements today (IEEE 29148 style), plus Should/Could ones for obvious gaps.\n\n\
Return ONLY one JSON object, no prose, no code fences:\n\
{\"intent\":\"markdown\",\"requirements\":[{\"kind\":\"functional\"|\"non_functional\",\"priority\":\"must\"|\"should\"|\"could\"|\"wont\",\
\"text\":\"The system shall ...\",\"acceptance\":\"one checkable criterion per line\"}]}\n"
        .to_string()
}

#[derive(Deserialize)]
struct Analysis {
    #[serde(default)]
    intent: String,
    #[serde(default)]
    requirements: Vec<Requirement>,
}

/// Save an analysis reply as intent and requirements; returns the requirement count.
pub fn apply_analysis(store: &Store, reply: &str) -> Result<usize> {
    let a: Analysis = serde_json::from_value(extract_json_object(reply)?)?;
    if a.intent.trim().is_empty() && a.requirements.is_empty() {
        return Err(anyhow!("the analysis came back empty"));
    }
    if !a.intent.trim().is_empty() {
        save_intent(store, a.intent.trim())?;
    }
    let drafted: Vec<Requirement> = a.requirements.into_iter().filter(|r| !r.text.trim().is_empty()).collect();
    let n = update_requirements(store, |all| {
        *all = merge_requirements(all, drafted);
        all.len()
    })?;
    let from = digest(&intent(store));
    update_state(store, |s| {
        s.analysed_at = now();
        s.reqs_from = from;
    })?;
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(id: &str, text: &str) -> Requirement {
        Requirement { id: id.into(), text: text.into(), ..Default::default() }
    }

    #[test]
    fn a_closing_bracket_before_the_opening_one_is_no_json() {
        assert!(extract_json_array("] no array here [").is_err());
        assert!(extract_json_object("} no object here {").is_err());
        assert!(parse_requirements("Done] see [the list").is_err());
    }

    #[test]
    fn parses_fenced_reply() {
        let reply = "Here you go:\n```json\n[{\"text\":\"The system shall work\",\"priority\":\"should\"}]\n```";
        let r = parse_requirements(reply).unwrap();
        assert_eq!(r.len(), 1);
        assert_eq!(r[0].priority, Priority::Should);
    }

    #[test]
    fn regenerated_requirements_keep_their_ids() {
        let existing = vec![req("R-001", "The system shall export reports as PDF"), req("R-002", "The system shall send email alerts")];
        let generated = vec![
            req("R-002", "The system shall send email alerts to the account owner"),
            req("", "The system shall export reports as PDF"),
            req("", "The system shall support dark mode"),
            req("R-001", "The system shall log every sign-in attempt"),
        ];
        let merged = merge_requirements(&existing, generated);
        let id_of = |text: &str| merged.iter().find(|r| r.text.contains(text)).map(|r| r.id.clone()).unwrap();
        assert_eq!(id_of("email"), "R-002", "refined text keeps its id");
        assert_eq!(id_of("PDF"), "R-001", "matched by text");
        // New text never takes an existing id.
        assert_eq!(id_of("dark mode"), "R-003");
        assert_eq!(id_of("sign-in"), "R-004");
        assert_eq!(merged.len(), 4);
    }

    #[test]
    fn generated_tasks_do_not_duplicate() {
        let mut all = vec![Task::new("Create the login page", "")];
        all[0].requirements = vec!["R-001".into()];
        let drafts = vec![
            DraftTask { title: "Create the login page".into(), detail: "x".into(), requirements: vec!["R-001".into(), "R-004".into()] },
            DraftTask { title: "Add password reset".into(), detail: String::new(), requirements: vec!["R-002".into()] },
        ];
        let res = merge_tasks(&mut all, drafts, true);
        assert_eq!(res, TaskMerge { added: 1, merged: 1 });
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].requirements, vec!["R-001".to_string(), "R-004".to_string()]);
    }

    #[test]
    fn recommended_diagrams_follow_the_project_type() {
        let rec = |t| step_options(Step::Architecture, t).into_iter().filter(|o| o.need == Need::Recommended).map(|o| o.id).collect::<Vec<_>>();
        let web = rec(ProjectType::WebApp);
        assert!(web.contains(&"c4-context") && web.contains(&"uml-sequence"));
        assert!(!web.contains(&"fpga-block"));
        let fpga = rec(ProjectType::Fpga);
        assert!(fpga.contains(&"fpga-block") && fpga.contains(&"uml-state"));
        for (id, code) in ARCH_DIAGRAMS {
            assert_eq!(code.len(), ProjectType::ALL.len(), "{id}");
            assert!(Kind::from_id(id).is_some(), "{id}");
        }
    }

    /// The skills read the same table (diagram-selection.md): the two stay equal.
    #[test]
    fn the_diagram_table_matches_the_skills_reference() {
        let md = include_str!("../../../cosmo-plugins/references/diagram-selection.md");
        let mut seen = 0;
        for line in md.lines() {
            let Some((head, cells)) = line.strip_prefix("| ").and_then(|l| l.split_once(" |")) else { continue };
            let Some(id) = head.split('`').nth(1) else { continue };
            let Some((_, code)) = ARCH_DIAGRAMS.iter().find(|(k, _)| *k == id) else { continue };
            let cells: Vec<&str> = cells.split('|').map(str::trim).filter(|c| !c.is_empty()).collect();
            if cells.len() != ProjectType::ALL.len() {
                continue; // another table of the file
            }
            let row: String = cells.iter().map(|c| if c.starts_with('—') { '-' } else { c.chars().next().unwrap_or('-') }).collect();
            assert_eq!(&row, code, "{id}");
            seen += 1;
        }
        assert_eq!(seen, ARCH_DIAGRAMS.len());
        // Neither an FPGA nor a bare-metal board is a picture of zones and services.
        let rec = |t| recommended(Step::Architecture, t);
        assert!(!rec(ProjectType::Fpga).contains(&"high-level".to_string()));
        assert!(!rec(ProjectType::Embedded).contains(&"high-level".to_string()));
        assert!(rec(ProjectType::WebApp).contains(&"high-level".to_string()));
    }

    #[test]
    fn each_project_of_a_workspace_draws_its_own_diagrams() {
        use crate::manifest::{Manifest, Preset, Project};
        let mut m = Manifest::default();
        let mut st = PipelineState::default();
        m.projects.push(Project::new("Web", "apps/web", vec![Preset::Web], &[]));
        assert!(scopes_from(&m, &st, &[]).is_empty(), "one project is the workspace itself");
        m.projects.push(Project::new("Gateware", "fpga", vec![Preset::Fpga], &[]));
        let scopes = scopes_from(&m, &st, &[]);
        assert_eq!(scopes.iter().map(|p| (p.id.as_str(), p.ptype)).collect::<Vec<_>>(), [("web", ProjectType::WebApp), ("gateware", ProjectType::Fpga)]);
        let fpga = &scopes[1];
        assert!(st.project_picks(fpga).contains(&"fpga-block".to_string()));
        // The workspace keeps the views of the whole system its projects need.
        assert_eq!(st.workspace_picks(ProjectType::WebApp, &scopes), ["high-level", "c4-context", "uml-deployment"]);
        let jobs = project_jobs(fpga, &["fpga-block".into(), "screens".into()], true);
        assert_eq!(jobs.len(), 1, "only diagrams");
        assert_eq!(jobs[0].kind, JobKind::Diagram { kind: Kind::FpgaBlock, name: "gateware-fpga-blocks".into() });
        assert!(jobs[0].title.starts_with("Gateware · "));
        assert!(fpga.note().contains("`fpga/`") && fpga.note().contains("project type fpga"));
        // The user's own type and picks for a project win.
        st.projects.insert("gateware".into(), ProjectPlan { project_type: Some(ProjectType::Embedded), picks: Some(vec!["uml-state".into()]) });
        let scopes = scopes_from(&m, &st, &[]);
        assert_eq!(scopes[1].ptype, ProjectType::Embedded);
        assert_eq!(st.project_picks(&scopes[1]), ["uml-state"]);
        // No Manifest projects: the ones found in the folders.
        let found = |name: &str, path: &str, preset| crate::manifest::scan::Suggestion { path: path.into(), name: name.into(), presets: vec![preset], markers: vec![] };
        let scopes = scopes_from(&Manifest::default(), &PipelineState::default(), &[found("firmware", "fw", Preset::Embedded), found("firmware", "fw2", Preset::Embedded)]);
        assert_eq!(scopes.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["firmware", "firmware-2"]);
    }

    /// Every generation prompt names the Manifest's platform and carries
    /// its rules; without a platform the agent is told not to guess one.
    #[test]
    fn prompts_carry_the_manifest_platform() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-pipeline-platform"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        save_intent(&store, "An ERP for small companies").unwrap();
        assert!(platform_section(&store).contains("Do not assume a platform"));
        assert!(!design_context(&store).contains("Target platform"));
        crate::manifest::save(&store, &crate::manifest::Manifest::from_preset(crate::manifest::Preset::Web)).unwrap();
        let ctx = design_context(&store);
        assert!(ctx.contains("### Target platform") && ctx.contains("**Web**") && ctx.contains("\"web\" on every `screen`"), "{ctx}");
        assert!(ctx.contains("### Manifest") && ctx.contains("P-HEX"), "the rules are in it: {ctx}");
        let p = platform_section(&store);
        for prompt in [
            requirements_prompt("x", &p, "", &[]),
            tasks_prompt("x", &p, &[], &[], ""),
            interview_prompt("x", &p),
            intent_prompt(&Interview::default(), &p),
            diagrams::prompt(Kind::UxFlow, "", &ctx, None),
            screens::prompt("Sign in", Device::Desktop, &ctx, None, &[]),
            screen_plan_prompt(false, &ctx, Device::Web),
        ] {
            assert!(prompt.contains("**Web**"), "{prompt}");
        }
        assert!(interview_prompt("x", &p).contains("do not ask about it"));
        assert!(screen_plan_prompt(false, &ctx, Device::Web).contains("\"device\":\"web\"}"));
        assert!(screen_plan_prompt(false, &ctx, Device::Mobile).contains("\"device\":\"mobile\"}"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn digest_is_stable() {
        assert_eq!(digest("cosmo"), digest("cosmo"));
        assert_ne!(digest("a"), digest("b"));
        assert_eq!(digest(""), "cbf29ce484222325");
    }
}
