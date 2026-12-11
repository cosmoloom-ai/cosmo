//! The layout of `automations.json`.
//!
//! Format 2 (written by this Cosmo):
//!
//! ```json
//! { "version": 2,
//!   "automations": [ { "id": "auto-…", "title": "…", "prompt": "…", "agent": "claude_code",
//!                      "workspace": "…", "folder": null, "run_in": "folder",
//!                      "when": { "rule": "FREQ=…", "zone": "UTC", "from": 0 },
//!                      "enabled": true, "due_at": 0, "catch_up_minutes": 240, … } ],
//!   "runs": [ { "id": "arun-…", "automation": "auto-…", "slot": 0, "state": "finished", … } ] }
//! ```
//!
//! A file without `version` is the earlier layout; its keys are read with
//! the meaning they had. An automation that cannot be read (an agent this
//! Cosmo does not know, a place it does not know, a value of the wrong
//! type) is kept in the file exactly as it was and never scheduled; an
//! unreadable run (history only) is dropped. A file of a newer format is
//! kept whole and nothing in it is scheduled.

use super::{Automation, Book, Precheck, PrecheckResult, Run, RunStatus, Trigger, WorkspaceMode};
use crate::providers::AgentKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

/// The format this Cosmo writes.
pub(super) const VERSION: u32 = 2;

/// What could not be read, carried along untouched.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Shelf {
    /// The file's format when it is newer than [`VERSION`].
    pub newer: Option<u32>,
    pub automations: Vec<Value>,
    pub runs: Vec<Value>,
}

impl Shelf {
    /// The ids of the shelved automations (their runs stay with them).
    pub fn automation_ids(&self) -> impl Iterator<Item = String> + '_ {
        self.automations.iter().filter_map(|v| v.get("id").and_then(Value::as_str)).map(str::to_string)
    }
}

/// The file as JSON values, before each entry is read.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Image {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<u32>,
    #[serde(default)]
    automations: Vec<Value>,
    #[serde(default)]
    runs: Vec<Value>,
}

impl From<Image> for Book {
    fn from(img: Image) -> Book {
        let version = img.version.unwrap_or(1);
        let mut book = Book::default();
        if version > VERSION {
            book.shelf = Shelf { newer: Some(version), automations: img.automations, runs: img.runs };
            return book;
        }
        for raw in img.automations {
            let read = if version >= 2 { from_value::<AutomationV2>(&raw).and_then(AutomationV2::into_automation) } else { from_value::<AutomationV1>(&raw).and_then(AutomationV1::into_automation) };
            match read {
                Some(a) => book.automations.push(a),
                None => book.shelf.automations.push(raw),
            }
        }
        for raw in img.runs {
            let read = if version >= 2 { from_value::<RunV2>(&raw).and_then(RunV2::into_run) } else { from_value::<RunV1>(&raw).and_then(RunV1::into_run) };
            if let Some(r) = read {
                book.runs.push(r);
            }
        }
        book
    }
}

impl From<Book> for Image {
    fn from(book: Book) -> Image {
        let Book { automations, runs, shelf } = book;
        let mut out = Image { version: Some(shelf.newer.unwrap_or(VERSION)), automations: vec![], runs: vec![] };
        out.automations.extend(automations.iter().map(|a| to_value(&AutomationV2::from(a))));
        out.automations.extend(shelf.automations);
        out.runs.extend(runs.iter().map(|r| to_value(&RunV2::from(r))));
        out.runs.extend(shelf.runs);
        out
    }
}

fn from_value<T: for<'de> Deserialize<'de>>(v: &Value) -> Option<T> {
    serde_json::from_value(v.clone()).ok()
}

fn to_value<T: Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

/// An agent id this Cosmo knows; an unknown one never stands for another agent.
fn agent_of(id: &str) -> Option<AgentKind> {
    AgentKind::from_id(id)
}

// ---------------------------------------------------------------- format 2

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum RunIn {
    Folder,
    NewWorktree,
}

#[derive(Serialize, Deserialize)]
struct When {
    rule: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    zone: String,
    from: i64,
}

#[derive(Serialize, Deserialize)]
struct Gate {
    command: String,
    timeout_secs: u32,
}

#[derive(Serialize, Deserialize)]
struct AutomationV2 {
    id: String,
    title: String,
    prompt: String,
    agent: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    model: String,
    workspace: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<PathBuf>,
    run_in: RunIn,
    when: When,
    enabled: bool,
    due_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_started_at: Option<i64>,
    catch_up_minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gate: Option<Gate>,
    #[serde(default)]
    continue_session: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    agent_args: String,
    #[serde(default)]
    created_at: i64,
    #[serde(default)]
    updated_at: i64,
}

impl From<&Automation> for AutomationV2 {
    fn from(a: &Automation) -> Self {
        AutomationV2 {
            id: a.id.clone(),
            title: a.name.clone(),
            prompt: a.prompt.clone(),
            agent: a.agent.id().to_string(),
            model: a.model.clone(),
            workspace: a.workspace.clone(),
            folder: a.target.clone(),
            run_in: match a.workspace_mode {
                WorkspaceMode::Existing => RunIn::Folder,
                WorkspaceMode::NewPerRun => RunIn::NewWorktree,
            },
            when: When { rule: a.schedule.clone(), zone: a.timezone.clone(), from: a.dtstart },
            enabled: a.enabled,
            due_at: a.next_run_at,
            last_started_at: a.last_run_at,
            catch_up_minutes: a.missed_run_grace_minutes,
            gate: a.precheck.as_ref().map(|p| Gate { command: p.command.clone(), timeout_secs: p.timeout_secs }),
            continue_session: a.reuse_session,
            agent_args: a.extra_args.clone(),
            created_at: a.created_at,
            updated_at: a.updated_at,
        }
    }
}

impl AutomationV2 {
    fn into_automation(self) -> Option<Automation> {
        let agent = agent_of(&self.agent)?;
        let mut a = Automation::blank(self.id, self.created_at);
        a.name = self.title;
        a.prompt = self.prompt;
        a.agent = agent;
        a.model = self.model;
        a.workspace = self.workspace;
        a.target = self.folder;
        a.workspace_mode = match self.run_in {
            RunIn::Folder => WorkspaceMode::Existing,
            RunIn::NewWorktree => WorkspaceMode::NewPerRun,
        };
        a.schedule = self.when.rule;
        a.timezone = self.when.zone;
        a.dtstart = self.when.from;
        a.enabled = self.enabled;
        a.next_run_at = self.due_at;
        a.last_run_at = self.last_started_at;
        a.missed_run_grace_minutes = self.catch_up_minutes.max(1);
        a.precheck = self.gate.filter(|g| !g.command.trim().is_empty()).map(|g| Precheck { command: g.command, timeout_secs: super::precheck::clamp_timeout(g.timeout_secs) });
        a.reuse_session = self.continue_session;
        a.extra_args = self.agent_args;
        a.updated_at = self.updated_at;
        Some(a)
    }
}

#[derive(Serialize, Deserialize)]
struct GateOutcome {
    command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    exit_code: Option<i32>,
    #[serde(default)]
    timed_out: bool,
    #[serde(default)]
    millis: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    stdout: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    stderr: String,
    #[serde(default)]
    stdout_cut: bool,
    #[serde(default)]
    stderr_cut: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(default)]
    started_at: i64,
    #[serde(default)]
    ended_at: i64,
}

impl From<&PrecheckResult> for GateOutcome {
    fn from(p: &PrecheckResult) -> Self {
        GateOutcome {
            command: p.command.clone(),
            exit_code: p.exit_code,
            timed_out: p.timed_out,
            millis: p.duration_ms,
            stdout: p.stdout.clone(),
            stderr: p.stderr.clone(),
            stdout_cut: p.stdout_truncated,
            stderr_cut: p.stderr_truncated,
            error: p.error.clone(),
            started_at: p.started_at,
            ended_at: p.completed_at,
        }
    }
}

impl From<GateOutcome> for PrecheckResult {
    fn from(g: GateOutcome) -> Self {
        PrecheckResult {
            command: g.command,
            exit_code: g.exit_code,
            timed_out: g.timed_out,
            duration_ms: g.millis,
            stdout: g.stdout,
            stderr: g.stderr,
            stdout_truncated: g.stdout_cut,
            stderr_truncated: g.stderr_cut,
            error: g.error,
            started_at: g.started_at,
            completed_at: g.ended_at,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum By {
    Schedule,
    Hand,
}

#[derive(Serialize, Deserialize)]
struct RunV2 {
    id: String,
    automation: String,
    #[serde(default)]
    title: String,
    slot: i64,
    state: String,
    by: By,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    gate: Option<GateOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(default)]
    created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ended_at: Option<i64>,
    #[serde(default = "one")]
    repeats: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_repeat_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_of: Option<String>,
}

fn one() -> u32 {
    1
}

impl From<&Run> for RunV2 {
    fn from(r: &Run) -> Self {
        RunV2 {
            id: r.id.clone(),
            automation: r.automation_id.clone(),
            title: r.title.clone(),
            slot: r.scheduled_for,
            state: r.status.key().to_string(),
            by: match r.trigger {
                Trigger::Scheduled => By::Schedule,
                Trigger::Manual => By::Hand,
            },
            session: r.session.clone(),
            folder: r.cwd.clone(),
            gate: r.precheck.as_ref().map(GateOutcome::from),
            error: r.error.clone(),
            created_at: r.created_at,
            started_at: r.dispatched_at,
            ended_at: r.finished_at,
            repeats: r.occurrences,
            last_repeat_at: r.last_occurrence_at,
            retry_of: r.rerun_of.clone(),
        }
    }
}

impl RunV2 {
    fn into_run(self) -> Option<Run> {
        Some(Run {
            id: self.id,
            automation_id: self.automation,
            title: self.title,
            scheduled_for: self.slot,
            status: RunStatus::from_key(&self.state)?,
            trigger: match self.by {
                By::Schedule => Trigger::Scheduled,
                By::Hand => Trigger::Manual,
            },
            session: self.session,
            cwd: self.folder,
            precheck: self.gate.map(PrecheckResult::from),
            error: self.error,
            created_at: self.created_at,
            dispatched_at: self.started_at,
            finished_at: self.ended_at,
            occurrences: self.repeats.max(1),
            last_occurrence_at: self.last_repeat_at,
            rerun_of: self.retry_of,
        })
    }
}

// ---------------------------------------------------------- earlier layout

#[derive(Deserialize, Default)]
#[serde(default)]
struct PrecheckV1 {
    command: String,
    timeout_secs: u32,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AutomationV1 {
    id: String,
    name: String,
    prompt: String,
    agent: Option<String>,
    model: String,
    workspace: PathBuf,
    target: Option<PathBuf>,
    workspace_mode: Option<String>,
    schedule: String,
    timezone: String,
    dtstart: i64,
    enabled: Option<bool>,
    next_run_at: i64,
    last_run_at: Option<i64>,
    missed_run_grace_minutes: Option<u32>,
    precheck: Option<PrecheckV1>,
    reuse_session: bool,
    extra_args: String,
    created_at: i64,
    updated_at: i64,
}

impl AutomationV1 {
    fn into_automation(self) -> Option<Automation> {
        // That layout's default agent was Claude Code; an id it did not
        // know made the agent silently Claude Code too, which is not kept.
        let agent = match self.agent.as_deref() {
            None => AgentKind::CLAUDE_CODE,
            Some(id) => agent_of(id)?,
        };
        let mode = match self.workspace_mode.as_deref() {
            None | Some("existing") => WorkspaceMode::Existing,
            Some("new_per_run") => WorkspaceMode::NewPerRun,
            Some(_) => return None,
        };
        if self.id.is_empty() {
            return None;
        }
        let mut a = Automation::blank(self.id, self.created_at);
        a.name = self.name;
        a.prompt = self.prompt;
        a.agent = agent;
        a.model = self.model;
        a.workspace = self.workspace;
        a.target = self.target;
        a.workspace_mode = mode;
        a.schedule = self.schedule;
        a.timezone = self.timezone;
        a.dtstart = self.dtstart;
        a.enabled = self.enabled.unwrap_or(true);
        a.next_run_at = self.next_run_at;
        a.last_run_at = self.last_run_at;
        // A missing window takes this Cosmo's default, which is narrower.
        a.missed_run_grace_minutes = self.missed_run_grace_minutes.unwrap_or(super::DEFAULT_GRACE_MINUTES).max(1);
        a.precheck = self.precheck.filter(|p| !p.command.trim().is_empty()).map(|p| Precheck {
            command: p.command,
            timeout_secs: super::precheck::clamp_timeout(if p.timeout_secs == 0 { super::precheck::DEFAULT_TIMEOUT_SECS } else { p.timeout_secs }),
        });
        a.reuse_session = self.reuse_session;
        a.extra_args = self.extra_args;
        a.updated_at = self.updated_at;
        Some(a)
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct PrecheckResultV1 {
    command: String,
    exit_code: Option<i32>,
    timed_out: bool,
    duration_ms: u64,
    stdout: String,
    stderr: String,
    stdout_truncated: bool,
    stderr_truncated: bool,
    error: Option<String>,
    started_at: i64,
    completed_at: i64,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct RunV1 {
    id: String,
    automation_id: String,
    title: String,
    scheduled_for: i64,
    status: Option<String>,
    trigger: Option<String>,
    session: Option<String>,
    cwd: Option<PathBuf>,
    precheck: Option<PrecheckResultV1>,
    error: Option<String>,
    created_at: i64,
    dispatched_at: Option<i64>,
    finished_at: Option<i64>,
    occurrences: u32,
    last_occurrence_at: Option<i64>,
    rerun_of: Option<String>,
}

impl RunV1 {
    fn into_run(self) -> Option<Run> {
        let status = match self.status.as_deref().unwrap_or("pending") {
            "pending" => RunStatus::Pending,
            "dispatched" => RunStatus::Dispatched,
            "completed" => RunStatus::Completed,
            "skipped_precheck" => RunStatus::SkippedPrecheck,
            "skipped_missed" => RunStatus::SkippedMissed,
            "skipped_unavailable" => RunStatus::SkippedUnavailable,
            "dispatch_failed" => RunStatus::DispatchFailed,
            _ => return None,
        };
        let trigger = match self.trigger.as_deref().unwrap_or("scheduled") {
            "scheduled" => Trigger::Scheduled,
            "manual" => Trigger::Manual,
            _ => return None,
        };
        Some(Run {
            id: self.id,
            automation_id: self.automation_id,
            title: self.title,
            scheduled_for: self.scheduled_for,
            status,
            trigger,
            session: self.session,
            cwd: self.cwd,
            precheck: self.precheck.map(|p| PrecheckResult {
                command: p.command,
                exit_code: p.exit_code,
                timed_out: p.timed_out,
                duration_ms: p.duration_ms,
                stdout: p.stdout,
                stderr: p.stderr,
                stdout_truncated: p.stdout_truncated,
                stderr_truncated: p.stderr_truncated,
                error: p.error,
                started_at: p.started_at,
                completed_at: p.completed_at,
            }),
            error: self.error,
            created_at: self.created_at,
            dispatched_at: self.dispatched_at,
            finished_at: self.finished_at,
            occurrences: self.occurrences.max(1),
            last_occurrence_at: self.last_occurrence_at,
            rerun_of: self.rerun_of,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;
    use super::VERSION;
    use serde_json::{Value, json};

    fn earlier() -> Value {
        json!({
            "automations": [
                {
                    "id": "auto-1", "name": "Review", "prompt": "Review open PRs", "agent": "codex",
                    "model": "", "workspace": "/w", "target": null, "workspace_mode": "new_per_run",
                    "schedule": "FREQ=DAILY;BYHOUR=9;BYMINUTE=0", "timezone": "UTC", "dtstart": 100,
                    "enabled": false, "next_run_at": 5000, "last_run_at": 4000,
                    "missed_run_grace_minutes": 30, "precheck": {"command": "gh pr list", "timeout_secs": 20},
                    "reuse_session": false, "extra_args": "-m gpt-5", "created_at": 100, "updated_at": 200
                },
                { "id": "auto-2", "name": "Future agent", "prompt": "p", "agent": "agent-from-the-future",
                  "workspace": "/w", "schedule": "FREQ=HOURLY", "enabled": true, "next_run_at": 0 },
                { "id": "auto-3", "name": "Odd place", "prompt": "p", "agent": "claude_code", "workspace": "/w",
                  "workspace_mode": "on_the_moon", "schedule": "FREQ=HOURLY", "enabled": true },
                { "id": "auto-4", "name": "Bare", "prompt": "p", "workspace": "/w", "schedule": "FREQ=HOURLY" }
            ],
            "runs": [
                { "id": "arun-1", "automation_id": "auto-1", "title": "Review", "scheduled_for": 4000,
                  "status": "skipped_precheck", "trigger": "scheduled", "created_at": 4000,
                  "precheck": {"command": "gh pr list", "exit_code": 1, "duration_ms": 30, "stdout_truncated": true, "completed_at": 4001},
                  "occurrences": 3, "last_occurrence_at": 4600 },
                { "id": "arun-2", "automation_id": "auto-2", "scheduled_for": 10, "status": "dispatched", "trigger": "manual", "created_at": 10 },
                { "id": "arun-3", "automation_id": "auto-1", "status": "exploded", "created_at": 1 }
            ]
        })
    }

    #[test]
    fn the_earlier_layout_keeps_its_meaning() {
        let book: Book = serde_json::from_value(earlier()).unwrap();
        let a = book.get("auto-1").unwrap();
        assert_eq!((a.name.as_str(), a.agent, a.workspace_mode), ("Review", AgentKind::CODEX, WorkspaceMode::NewPerRun));
        assert_eq!((a.dtstart, a.next_run_at, a.last_run_at, a.enabled), (100, 5000, Some(4000), false));
        assert_eq!(a.missed_run_grace_minutes, 30);
        assert_eq!(a.precheck, Some(Precheck { command: "gh pr list".into(), timeout_secs: 20 }));
        assert_eq!(a.extra_args, "-m gpt-5");
        // No agent written meant Claude Code; no `enabled` meant on; no
        // window takes the (narrower) default.
        let bare = book.get("auto-4").unwrap();
        assert_eq!((bare.agent, bare.enabled, bare.missed_run_grace_minutes), (AgentKind::CLAUDE_CODE, true, DEFAULT_GRACE_MINUTES));
        let r = book.run("arun-1").unwrap();
        assert_eq!((r.status, r.trigger, r.occurrences, r.listed_at()), (RunStatus::SkippedPrecheck, Trigger::Scheduled, 3, 4600));
        let p = r.precheck.as_ref().unwrap();
        assert_eq!((p.exit_code, p.duration_ms, p.stdout_truncated, p.completed_at), (Some(1), 30, true, 4001));
        assert!(book.run("arun-3").is_none(), "an unknown status is dropped");
    }

    #[test]
    fn what_cannot_be_read_never_runs_and_is_kept() {
        let book: Book = serde_json::from_value(earlier()).unwrap();
        let ids: Vec<&str> = book.automations.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids, ["auto-1", "auto-4"], "an unknown agent or place is not scheduled");
        assert!(book.automations.iter().all(|a| a.agent != AgentKind::default() || a.id == "auto-4"));
        // Its run stays with it; written back, both are there unchanged.
        assert!(book.run("arun-2").is_some());
        let mut book = book;
        book.prune();
        assert!(book.run("arun-2").is_some());
        let out = serde_json::to_value(&book).unwrap();
        assert_eq!(out["version"], json!(VERSION));
        let shelved: Vec<&Value> = out["automations"].as_array().unwrap().iter().filter(|v| v["id"] == "auto-2" || v["id"] == "auto-3").collect();
        assert_eq!(shelved.len(), 2);
        assert_eq!(shelved[0]["agent"], "agent-from-the-future");
        assert_eq!(shelved[1]["workspace_mode"], "on_the_moon");
        // Read again in the new layout: the same automations.
        let again: Book = serde_json::from_value(out).unwrap();
        assert_eq!(again.automations, book.automations);
        assert_eq!(again.runs, book.runs);
    }

    #[test]
    fn a_newer_file_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("cosmo-auto-newer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("automations.json");
        let text = r#"{"version": 9, "automations": [{"id": "auto-x", "shape": "unknown"}], "runs": []}"#;
        std::fs::write(&file, text).unwrap();
        let book = load_from(&file);
        assert!(book.automations.is_empty());
        let err = update_at(&file, |b| b.automations.len()).unwrap_err().to_string();
        assert!(err.contains("newer Cosmo"), "{err}");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text, "nothing was written");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_layout_entry_missing_a_required_key_is_shelved() {
        let v = json!({"version": 2, "automations": [{"id": "auto-9", "title": "t", "prompt": "p", "agent": "claude_code",
            "workspace": "/w", "run_in": "folder", "when": {"rule": "FREQ=HOURLY", "from": 0}, "due_at": 0, "catch_up_minutes": 5}]});
        let book: Book = serde_json::from_value(v).unwrap();
        assert!(book.automations.is_empty(), "without `enabled` it is not taken as on");
        assert_eq!(book.shelf.automations.len(), 1);
    }
}
