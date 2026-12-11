//! Scheduled automations: a prompt that an agent runs in a workspace on a
//! schedule. Each automation may carry a precheck command that decides
//! whether a scheduled run goes ahead, may continue its previous session,
//! may add a few agent options, and keeps a short history of its runs.
//!
//! Everything lives in one file of the user's own config folder
//! (`automations.json`, see [`stored`] for its layout), so a repository can
//! never bring an automation or a precheck command with it. The app
//! schedules automations while it runs; `cosmo automation` edits the same
//! file under its lock.
//!
//! When the app was closed or the computer slept over several slots, only
//! the newest slot counts: it runs if it is at most the automation's
//! catch-up window old ([`Automation::missed_run_grace_minutes`]), and is
//! recorded as missed otherwise. Either way the next slot moves past now.

pub mod extra_args;
pub mod precheck;
pub mod schedule;
mod stored;

use crate::config::AppConfig;
use crate::providers::AgentKind;
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// How long a slot may wait for its run when the app was not there to
/// start it (minutes).
pub const DEFAULT_GRACE_MINUTES: u32 = 240;
/// A slot started this late (a slow pass of the scheduler, a wake from
/// sleep) still counts as on time, whatever the catch-up window.
pub const LATE_TOLERANCE_SECS: i64 = 90;
/// Finished runs kept per automation.
pub const HISTORY_LIMIT: usize = 50;

/// Where a run works.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceMode {
    /// In the chosen folder: the workspace itself or one of its worktrees.
    #[default]
    Existing,
    /// In a worktree (and branch) made for that run.
    NewPerRun,
}

/// A command whose exit code decides whether a scheduled run starts.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Precheck {
    pub command: String,
    pub timeout_secs: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub agent: AgentKind,
    /// Empty: the agent's own default model.
    pub model: String,
    /// The Cosmo workspace it belongs to.
    pub workspace: PathBuf,
    /// A worktree of the workspace to run in; `None`: the workspace.
    pub target: Option<PathBuf>,
    pub workspace_mode: WorkspaceMode,
    /// An RRULE or a cron line ([`schedule`]).
    pub schedule: String,
    /// The IANA zone its hours are meant in; empty: this computer's.
    pub timezone: String,
    /// Slots before this moment never count (creation, last reschedule).
    pub dtstart: i64,
    pub enabled: bool,
    pub next_run_at: i64,
    pub last_run_at: Option<i64>,
    /// The catch-up window of a slot the app was not there for.
    pub missed_run_grace_minutes: u32,
    pub precheck: Option<Precheck>,
    /// Later runs are sent to the previous run's session while it lives.
    pub reuse_session: bool,
    /// Extra agent options for fresh sessions ([`extra_args`]).
    pub extra_args: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Automation {
    /// A paused, empty automation with only an id (filled by [`Draft`]).
    fn blank(id: String, now: i64) -> Automation {
        Automation {
            id,
            name: String::new(),
            prompt: String::new(),
            agent: AgentKind::CLAUDE_CODE,
            model: String::new(),
            workspace: PathBuf::new(),
            target: None,
            workspace_mode: WorkspaceMode::Existing,
            schedule: String::new(),
            timezone: String::new(),
            dtstart: now,
            enabled: false,
            next_run_at: i64::MAX,
            last_run_at: None,
            missed_run_grace_minutes: DEFAULT_GRACE_MINUTES,
            precheck: None,
            reuse_session: false,
            extra_args: String::new(),
            created_at: now,
            updated_at: now,
        }
    }

    /// The folder a run in an existing folder works in.
    pub fn folder(&self) -> PathBuf {
        match &self.target {
            Some(t) => t.clone(),
            None => self.workspace.clone(),
        }
    }

    /// The schedule and the zone it is read in; `None` when it is broken.
    fn clock(&self) -> Option<(schedule::Schedule, jiff::tz::TimeZone)> {
        let s = schedule::parse(&self.schedule).ok()?;
        Some((s, schedule::zone(&self.timezone)))
    }

    /// The first slot after `after`; `None` when the schedule is broken or ends.
    pub fn next_after(&self, after: i64) -> Option<i64> {
        let (s, tz) = self.clock()?;
        schedule::next_after(&s, self.dtstart, after, &tz)
    }

    /// The newest slot at or before `now`.
    pub fn latest_at_or_before(&self, now: i64) -> Option<i64> {
        let (s, tz) = self.clock()?;
        schedule::latest_at_or_before(&s, self.dtstart, now, &tz)
    }

    /// Point `next_run_at` at the first slot after `now` (never, for a
    /// broken schedule).
    pub fn advance(&mut self, now: i64) {
        self.next_run_at = self.next_after(now).unwrap_or(i64::MAX);
    }

    /// Start counting slots at `now` again (new schedule, re-enabled).
    fn restart(&mut self, now: i64) {
        self.dtstart = now;
        self.advance(now);
    }

    /// What the scheduler does with this automation at `now`.
    pub fn due(&self, now: i64) -> Due {
        if !self.enabled || now < self.next_run_at {
            return Due::NotDue;
        }
        match self.latest_at_or_before(now) {
            None => Due::Advance,
            Some(slot) => {
                let window = i64::from(self.missed_run_grace_minutes) * 60 + LATE_TOLERANCE_SECS;
                if now.saturating_sub(slot) <= window { Due::Run(slot) } else { Due::Missed(slot) }
            }
        }
    }
}

/// Where a run stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub enum RunStatus {
    /// Made; its precheck may still be running.
    #[default]
    #[serde(rename = "starting")]
    Pending,
    /// Its session started (or received the prompt).
    #[serde(rename = "running")]
    Dispatched,
    /// Its session finished.
    #[serde(rename = "finished")]
    Completed,
    /// The precheck said no.
    #[serde(rename = "gated")]
    SkippedPrecheck,
    /// The slot's catch-up window had passed.
    #[serde(rename = "missed")]
    SkippedMissed,
    /// Its workspace could not be reached (not open, open elsewhere, …).
    #[serde(rename = "unavailable")]
    SkippedUnavailable,
    /// The session could not be started.
    #[serde(rename = "failed")]
    DispatchFailed,
}

impl RunStatus {
    const ALL: [RunStatus; 7] = [
        RunStatus::Pending,
        RunStatus::Dispatched,
        RunStatus::Completed,
        RunStatus::SkippedPrecheck,
        RunStatus::SkippedMissed,
        RunStatus::SkippedUnavailable,
        RunStatus::DispatchFailed,
    ];

    /// Nothing more will happen to the run.
    pub fn is_final(self) -> bool {
        !matches!(self, RunStatus::Pending | RunStatus::Dispatched)
    }

    /// Its word (CLI output, locale keys `automations.status.<key>`).
    pub fn key(self) -> &'static str {
        match self {
            RunStatus::Pending => "starting",
            RunStatus::Dispatched => "running",
            RunStatus::Completed => "finished",
            RunStatus::SkippedPrecheck => "gated",
            RunStatus::SkippedMissed => "missed",
            RunStatus::SkippedUnavailable => "unavailable",
            RunStatus::DispatchFailed => "failed",
        }
    }

    fn from_key(word: &str) -> Option<RunStatus> {
        RunStatus::ALL.into_iter().find(|s| s.key() == word)
    }

    /// It ended badly (the history's "Failed" filter).
    pub fn failed(self) -> bool {
        matches!(self, RunStatus::DispatchFailed | RunStatus::SkippedUnavailable)
    }
}

/// What started a run.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    #[default]
    Scheduled,
    /// Run now, Rerun, `cosmo automation run`.
    Manual,
}

/// How a precheck went.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct PrecheckResult {
    pub command: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub duration_ms: u64,
    pub stdout: String,
    pub stderr: String,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    /// It could not be started.
    pub error: Option<String>,
    pub started_at: i64,
    pub completed_at: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Run {
    pub id: String,
    pub automation_id: String,
    pub title: String,
    /// The slot it is for (a manual run: when it was asked for).
    pub scheduled_for: i64,
    pub status: RunStatus,
    pub trigger: Trigger,
    /// The Cosmo session it started or continued.
    pub session: Option<String>,
    /// The folder that session works in.
    pub cwd: Option<PathBuf>,
    pub precheck: Option<PrecheckResult>,
    pub error: Option<String>,
    pub created_at: i64,
    pub dispatched_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// Identical skips in a row are one row with a count.
    pub occurrences: u32,
    pub last_occurrence_at: Option<i64>,
    /// The run this one repeats (Rerun).
    pub rerun_of: Option<String>,
}

impl Run {
    /// The moment the history lists it at: its newest repeat, else its slot.
    pub fn listed_at(&self) -> i64 {
        let repeat = self.last_occurrence_at.filter(|_| self.occurrences > 1);
        repeat.map_or(self.scheduled_for, |t| t.max(self.scheduled_for))
    }
}

/// Every automation and its runs: the contents of `automations.json`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "stored::Image", into = "stored::Image")]
pub struct Book {
    pub automations: Vec<Automation>,
    pub runs: Vec<Run>,
    /// What the file holds that this Cosmo cannot read; written back as it
    /// was and never scheduled.
    shelf: stored::Shelf,
}

pub fn path() -> PathBuf {
    AppConfig::dir().join("automations.json")
}

/// Every automation and run (a damaged file reads as none and is kept aside).
pub fn load() -> Book {
    load_from(&path())
}

pub fn load_from(file: &Path) -> Book {
    crate::store::read_json(file)
}

/// Change the file under its lock.
pub fn update<R>(f: impl FnOnce(&mut Book) -> R) -> Result<R> {
    update_at(&path(), f)
}

/// [`update`] for the file at `file`. A file written by a newer Cosmo is
/// left as it is (an error).
pub fn update_at<R>(file: &Path, f: impl FnOnce(&mut Book) -> R) -> Result<R> {
    let newer = |b: &Book| b.shelf.newer.map(|v| anyhow!("{} was written by a newer Cosmo (format {v}); update Cosmo to change automations", file.display()));
    if let Some(e) = newer(&crate::store::try_read_json::<Book>(file)?) {
        return Err(e);
    }
    crate::store::update_json(file, |b: &mut Book| {
        if let Some(e) = newer(b) {
            return Err(e);
        }
        let out = f(b);
        b.prune();
        Ok(out)
    })?
}

/// A new or edited automation as the editor and `cosmo automation add`
/// describe it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Draft {
    pub name: String,
    pub prompt: String,
    pub agent: Option<AgentKind>,
    pub model: String,
    pub workspace: PathBuf,
    pub target: Option<PathBuf>,
    pub workspace_mode: WorkspaceMode,
    pub schedule: String,
    pub timezone: String,
    pub enabled: bool,
    pub missed_run_grace_minutes: Option<u32>,
    pub precheck: Option<Precheck>,
    pub reuse_session: bool,
    pub extra_args: String,
}

impl Draft {
    /// The draft an existing automation edits from.
    pub fn of(a: &Automation) -> Draft {
        Draft {
            name: a.name.clone(),
            prompt: a.prompt.clone(),
            agent: Some(a.agent),
            model: a.model.clone(),
            workspace: a.workspace.clone(),
            target: a.target.clone(),
            workspace_mode: a.workspace_mode,
            schedule: a.schedule.clone(),
            timezone: a.timezone.clone(),
            enabled: a.enabled,
            missed_run_grace_minutes: Some(a.missed_run_grace_minutes),
            precheck: a.precheck.clone(),
            reuse_session: a.reuse_session,
            extra_args: a.extra_args.clone(),
        }
    }

    fn agent_or_default(&self) -> AgentKind {
        self.agent.unwrap_or_default()
    }

    /// What is wrong with it, if anything.
    pub fn check(&self) -> Result<()> {
        let blank = |s: &str| s.trim().is_empty();
        if blank(&self.name) {
            bail!("give the automation a name");
        }
        if blank(&self.prompt) {
            bail!("write the prompt the agent should run");
        }
        if self.workspace.as_os_str().is_empty() {
            bail!("choose the workspace the automation runs in");
        }
        schedule::parse(&self.schedule).map_err(|e| anyhow!("the schedule can't be used: {e}"))?;
        schedule::check_zone(&self.timezone).map_err(|e| anyhow!("{e}"))?;
        if self.missed_run_grace_minutes == Some(0) {
            bail!("the catch-up window must be one minute or more");
        }
        extra_args::parse(self.agent_or_default(), &self.extra_args).map_err(|e| anyhow!("{e}"))?;
        if self.reuse_session {
            if !blank(&self.extra_args) {
                bail!("Extra agent options only apply to a fresh session for every run; turn off continuing the session to use them.");
            }
            if self.workspace_mode == WorkspaceMode::NewPerRun {
                bail!("a session can only be continued in an existing folder, not in a new worktree per run");
            }
        }
        Ok(())
    }

    /// Write the draft into `a` (checked before).
    fn fill(&self, a: &mut Automation) {
        let model = self.model.trim();
        let target = self.target.as_ref().filter(|t| !t.as_os_str().is_empty() && !crate::git::same_path(t, &self.workspace));
        let precheck = self.precheck.as_ref().and_then(|p| {
            let command = p.command.trim();
            let secs = if p.timeout_secs == 0 { precheck::DEFAULT_TIMEOUT_SECS } else { p.timeout_secs };
            (!command.is_empty()).then(|| Precheck { command: command.to_string(), timeout_secs: precheck::clamp_timeout(secs) })
        });
        a.name = self.name.trim().to_string();
        a.prompt = self.prompt.trim().to_string();
        a.agent = self.agent_or_default();
        a.model = if model.eq_ignore_ascii_case("default") { String::new() } else { model.to_string() };
        a.workspace = self.workspace.clone();
        a.target = target.cloned();
        a.workspace_mode = self.workspace_mode;
        a.schedule = self.schedule.trim().to_string();
        a.timezone = self.timezone.trim().to_string();
        a.missed_run_grace_minutes = self.missed_run_grace_minutes.unwrap_or(DEFAULT_GRACE_MINUTES).max(1);
        a.precheck = precheck;
        a.reuse_session = self.reuse_session;
        a.extra_args = self.extra_args.trim().to_string();
        a.enabled = self.enabled;
    }
}

fn unknown(id: &str) -> anyhow::Error {
    anyhow!("there is no automation {id}")
}

impl Book {
    pub fn get(&self, id: &str) -> Option<&Automation> {
        self.automations.iter().find(|a| a.id == id)
    }

    fn get_mut(&mut self, id: &str) -> Result<&mut Automation> {
        self.automations.iter_mut().find(|a| a.id == id).ok_or_else(|| unknown(id))
    }

    /// An automation's runs, newest first.
    pub fn runs_of(&self, id: &str) -> Vec<&Run> {
        let mut list: Vec<&Run> = self.runs.iter().filter(|r| r.automation_id == id).collect();
        list.sort_by_key(|r| std::cmp::Reverse((r.created_at, r.listed_at())));
        list
    }

    pub fn latest_run(&self, id: &str) -> Option<&Run> {
        self.runs.iter().filter(|r| r.automation_id == id).max_by_key(|r| (r.created_at, r.listed_at()))
    }

    pub fn run(&self, id: &str) -> Option<&Run> {
        self.runs.iter().find(|r| r.id == id)
    }

    pub fn run_mut(&mut self, id: &str) -> Option<&mut Run> {
        self.runs.iter_mut().find(|r| r.id == id)
    }

    /// Add an automation; its first slot is the schedule's next one after now.
    pub fn create(&mut self, d: &Draft, now: i64) -> Result<Automation> {
        d.check()?;
        let mut a = Automation::blank(crate::model::new_id("auto"), now);
        d.fill(&mut a);
        a.restart(now);
        self.automations.push(a.clone());
        Ok(a)
    }

    /// Change an automation. A new schedule or zone, or turning it back on,
    /// counts from now: no slot from before the edit runs.
    pub fn edit(&mut self, id: &str, d: &Draft, now: i64) -> Result<Automation> {
        d.check()?;
        let a = self.get_mut(id)?;
        let moved = a.schedule != d.schedule.trim() || a.timezone != d.timezone.trim();
        let woke = d.enabled && !a.enabled;
        d.fill(a);
        a.updated_at = now;
        if moved || woke {
            a.restart(now);
        }
        Ok(a.clone())
    }

    /// Pause or resume; resuming counts from now.
    pub fn set_enabled(&mut self, id: &str, on: bool, now: i64) -> Result<Automation> {
        let a = self.get_mut(id)?;
        if on && !a.enabled {
            a.restart(now);
        }
        a.enabled = on;
        a.updated_at = now;
        Ok(a.clone())
    }

    /// Remove an automation with its history.
    pub fn remove(&mut self, id: &str) -> Result<Automation> {
        let at = self.automations.iter().position(|a| a.id == id).ok_or_else(|| unknown(id))?;
        self.runs.retain(|r| r.automation_id != id);
        Ok(self.automations.remove(at))
    }

    /// Record a new run that is about to start.
    pub fn new_run(&mut self, a: &Automation, scheduled_for: i64, trigger: Trigger, now: i64) -> Run {
        let run = Run {
            id: crate::model::new_id("arun"),
            automation_id: a.id.clone(),
            title: a.name.clone(),
            scheduled_for,
            trigger,
            created_at: now,
            occurrences: 1,
            ..Run::default()
        };
        self.runs.push(run.clone());
        run
    }

    /// Record a slot that did not run. When the newest run is the same skip
    /// (same status and reason) it only counts one more.
    pub fn skip(&mut self, a: &Automation, scheduled_for: i64, status: RunStatus, error: &str, now: i64) -> Run {
        let newest = self.latest_run(&a.id).map(|r| r.id.clone());
        if let Some(r) = newest.and_then(|id| self.run_mut(&id)).filter(|r| r.status == status && r.error.as_deref() == Some(error)) {
            r.occurrences = r.occurrences.max(1) + 1;
            r.last_occurrence_at = Some(scheduled_for);
            return r.clone();
        }
        let run = Run {
            id: crate::model::new_id("arun"),
            automation_id: a.id.clone(),
            title: a.name.clone(),
            scheduled_for,
            status,
            trigger: Trigger::Scheduled,
            error: Some(error.to_string()),
            created_at: now,
            finished_at: Some(now),
            occurrences: 1,
            ..Run::default()
        };
        self.runs.push(run.clone());
        run
    }

    /// Drop runs of automations that are gone, and finished runs past the
    /// newest [`HISTORY_LIMIT`] of each automation.
    pub fn prune(&mut self) {
        let mut owners: HashSet<String> = self.automations.iter().map(|a| a.id.clone()).collect();
        owners.extend(self.shelf.automation_ids());
        let mut order: Vec<usize> = (0..self.runs.len()).collect();
        order.sort_by(|&x, &y| {
            let (a, b) = (&self.runs[x], &self.runs[y]);
            (b.created_at, b.listed_at()).cmp(&(a.created_at, a.listed_at()))
        });
        let mut finished_seen: HashMap<&str, usize> = HashMap::new();
        let mut keep = vec![false; self.runs.len()];
        for i in order {
            let r = &self.runs[i];
            if !owners.contains(&r.automation_id) {
                continue;
            }
            if !r.status.is_final() {
                keep[i] = true;
                continue;
            }
            let n = finished_seen.entry(r.automation_id.as_str()).or_default();
            *n += 1;
            keep[i] = *n <= HISTORY_LIMIT;
        }
        let mut flags = keep.into_iter();
        self.runs.retain(|_| flags.next().unwrap_or(false));
    }
}

/// What the scheduler does with an automation now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Due {
    NotDue,
    /// Its time came but no slot lies behind it (an edited schedule): only
    /// move `next_run_at`.
    Advance,
    /// The newest slot is past its catch-up window: record it as missed.
    Missed(i64),
    /// Run this slot.
    Run(i64),
}

/// [`Automation::due`].
pub fn due(a: &Automation, now: i64) -> Due {
    a.due(now)
}

/// An agent by its id, its name or its catalogue id ("claude", "codex",
/// "Claude Code"), ignoring case, spaces, `-` and `_`.
pub fn agent_named(name: &str) -> Option<AgentKind> {
    fn squash(s: &str) -> String {
        s.chars().filter(|c| !matches!(c, '-' | '_' | ' ')).flat_map(char::to_lowercase).collect()
    }
    let wanted = squash(name);
    match wanted.as_str() {
        "" => None,
        "claude" => Some(AgentKind::CLAUDE_CODE),
        _ => AgentKind::all().find(|k| {
            let s = k.spec();
            [s.id, s.name, s.catalog_id].iter().any(|n| squash(n) == wanted)
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::DateTime;
    use jiff::tz::TimeZone;

    fn at(y: i16, mo: i8, d: i8, h: i8, mi: i8) -> i64 {
        DateTime::new(y, mo, d, h, mi, 0, 0).unwrap().to_zoned_datetime(TimeZone::UTC).unwrap().timestamp().as_second()
    }

    fn morning() -> Draft {
        Draft {
            name: "Morning triage".into(),
            prompt: "Look through new issues".into(),
            agent: Some(AgentKind::CLAUDE_CODE),
            workspace: PathBuf::from("/srv/repo"),
            schedule: schedule::build_rrule(schedule::Preset::Daily, 8, 30, 1),
            timezone: "UTC".into(),
            enabled: true,
            ..Default::default()
        }
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cosmo-auto-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_new_automation_waits_for_its_next_slot() {
        let mut b = Book::default();
        let now = at(2026, 12, 9, 10, 0);
        let a = b.create(&morning(), now).unwrap();
        assert_eq!(a.next_run_at, at(2026, 12, 10, 8, 30));
        assert_eq!((a.missed_run_grace_minutes, a.enabled), (DEFAULT_GRACE_MINUTES, true));
        assert_eq!(a.folder(), PathBuf::from("/srv/repo"));
        assert!(a.id.starts_with("auto-"));
        assert_eq!(due(&a, now), Due::NotDue);
        assert_eq!(due(&a, at(2026, 12, 10, 8, 30)), Due::Run(at(2026, 12, 10, 8, 30)));
    }

    #[test]
    fn drafts_are_checked_and_tidied() {
        let mut b = Book::default();
        let refused = |b: &mut Book, d: Draft| b.create(&d, 5_000).unwrap_err().to_string();
        refused(&mut b, Draft { prompt: "  ".into(), ..morning() });
        refused(&mut b, Draft { workspace: PathBuf::new(), ..morning() });
        refused(&mut b, Draft { schedule: "FREQ=DAILY;COUNT=2".into(), ..morning() });
        refused(&mut b, Draft { timezone: "Mars/Olympus".into(), ..morning() });
        refused(&mut b, Draft { missed_run_grace_minutes: Some(0), ..morning() });
        refused(&mut b, Draft { extra_args: "--permission-mode bypass".into(), ..morning() });
        assert!(refused(&mut b, Draft { extra_args: "--effort high".into(), reuse_session: true, ..morning() }).contains("fresh session"));
        refused(&mut b, Draft { reuse_session: true, workspace_mode: WorkspaceMode::NewPerRun, ..morning() });
        assert!(b.automations.is_empty());
        let d = Draft {
            name: "  Nightly  ".into(),
            model: "Default".into(),
            target: Some(PathBuf::from("/srv/repo")),
            precheck: Some(Precheck { command: "  git fetch  ".into(), timeout_secs: 0 }),
            ..morning()
        };
        let a = b.create(&d, 5_000).unwrap();
        assert_eq!(a.name, "Nightly");
        assert_eq!(a.model, "");
        assert_eq!(a.target, None, "the workspace itself is no separate target");
        assert_eq!(a.precheck, Some(Precheck { command: "git fetch".into(), timeout_secs: precheck::DEFAULT_TIMEOUT_SECS }));
        let blank = b.create(&Draft { precheck: Some(Precheck { command: " ".into(), timeout_secs: 9 }), ..morning() }, 5_000).unwrap();
        assert_eq!(blank.precheck, None);
    }

    #[test]
    fn only_the_newest_slot_counts_and_only_within_its_window() {
        let mut b = Book::default();
        let mut a = b.create(&Draft { missed_run_grace_minutes: Some(45), ..morning() }, at(2026, 12, 1, 12, 0)).unwrap();
        let slot = at(2026, 12, 2, 8, 30);
        assert_eq!(due(&a, at(2026, 12, 2, 9, 10)), Due::Run(slot), "40 minutes late: inside the window");
        assert_eq!(due(&a, at(2026, 12, 2, 9, 16)), Due::Run(slot), "the start tolerance comes on top");
        assert_eq!(due(&a, at(2026, 12, 2, 9, 17)), Due::Missed(slot));
        // Closed for days: one run for the newest slot, never a backlog.
        assert_eq!(due(&a, at(2026, 12, 6, 8, 31)), Due::Run(at(2026, 12, 6, 8, 30)));
        a.advance(at(2026, 12, 6, 8, 31));
        assert_eq!(a.next_run_at, at(2026, 12, 7, 8, 30));
        assert_eq!(due(&a, at(2026, 12, 7, 8, 0)), Due::NotDue);
        a.enabled = false;
        assert_eq!(due(&a, at(2026, 12, 7, 8, 30)), Due::NotDue, "paused");
        // A broken schedule never comes due again.
        a.enabled = true;
        a.schedule = "nonsense".into();
        a.advance(at(2026, 12, 7, 9, 0));
        assert_eq!(a.next_run_at, i64::MAX);
    }

    #[test]
    fn slots_are_read_in_the_automations_zone() {
        let mut b = Book::default();
        let a = b.create(&Draft { timezone: "Asia/Tokyo".into(), missed_run_grace_minutes: Some(20), ..morning() }, at(2026, 12, 1, 0, 0)).unwrap();
        // 08:30 in Tokyo is 23:30 UTC the day before.
        assert_eq!(a.next_run_at, at(2026, 12, 1, 23, 30));
        assert_eq!(due(&a, at(2026, 12, 1, 23, 45)), Due::Run(at(2026, 12, 1, 23, 30)));
        assert_eq!(due(&a, at(2026, 12, 2, 0, 30)), Due::Missed(at(2026, 12, 1, 23, 30)));
    }

    #[test]
    fn resuming_and_rescheduling_start_from_now() {
        let mut b = Book::default();
        let a = b.create(&Draft { enabled: false, ..morning() }, at(2026, 12, 1, 12, 0)).unwrap();
        assert!(!a.enabled);
        let later = at(2026, 12, 4, 20, 0);
        let on = b.set_enabled(&a.id, true, later).unwrap();
        assert_eq!((on.dtstart, on.next_run_at), (later, at(2026, 12, 5, 8, 30)));
        let hourly = Draft { schedule: "FREQ=HOURLY;BYMINUTE=15".into(), ..morning() };
        let e = b.edit(&a.id, &hourly, later).unwrap();
        assert_eq!(e.next_run_at, at(2026, 12, 4, 20, 15));
        // An edit that keeps the schedule keeps the slot.
        let same = b.edit(&a.id, &Draft { prompt: "other".into(), ..hourly.clone() }, later + 60).unwrap();
        assert_eq!(same.next_run_at, e.next_run_at);
        assert!(b.edit("auto-none", &hourly, later).is_err());
        assert!(b.set_enabled("auto-none", true, later).is_err());
    }

    #[test]
    fn repeated_skips_fold_and_history_stays_short() {
        let mut b = Book::default();
        let a = b.create(&morning(), 0).unwrap();
        let one = b.skip(&a, 100, RunStatus::SkippedUnavailable, "not open", 100);
        let two = b.skip(&a, 200, RunStatus::SkippedUnavailable, "not open", 200);
        assert_eq!((one.id.as_str(), two.occurrences, two.listed_at()), (two.id.as_str(), 2, 200));
        let other = b.skip(&a, 300, RunStatus::SkippedUnavailable, "open in another window", 300);
        assert_ne!(other.id, one.id, "another reason is another row");
        for i in 0..(HISTORY_LIMIT as i64 + 12) {
            let r = b.new_run(&a, 1_000 + i, Trigger::Manual, 1_000 + i);
            b.run_mut(&r.id).unwrap().status = RunStatus::Completed;
        }
        let waiting = b.new_run(&a, 0, Trigger::Scheduled, 0);
        b.prune();
        let kept = b.runs_of(&a.id);
        assert_eq!(kept.len(), HISTORY_LIMIT + 1, "the newest finished ones and the unfinished one");
        assert!(b.run(&waiting.id).is_some());
        assert_eq!(kept[0].scheduled_for, 1_000 + HISTORY_LIMIT as i64 + 11);
        assert_eq!(b.latest_run(&a.id).map(|r| r.id.clone()), Some(kept[0].id.clone()));
        b.remove(&a.id).unwrap();
        assert!(b.runs.is_empty(), "the history goes with its automation");
    }

    #[test]
    fn statuses_have_words() {
        for s in RunStatus::ALL {
            assert_eq!(RunStatus::from_key(s.key()), Some(s));
            assert_eq!(serde_json::to_value(s).unwrap(), serde_json::json!(s.key()));
        }
        assert!(RunStatus::DispatchFailed.failed() && !RunStatus::SkippedMissed.failed());
        assert!(!RunStatus::Dispatched.is_final() && RunStatus::SkippedPrecheck.is_final());
    }

    #[test]
    fn the_file_round_trips_under_its_lock() {
        let dir = scratch("roundtrip");
        let file = dir.join("automations.json");
        let a = update_at(&file, |b| b.create(&morning(), 1_000)).unwrap().unwrap();
        let book = load_from(&file);
        assert_eq!(book.automations, vec![a.clone()]);
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("\"version\": 2") && text.contains("\"agent\": \"claude_code\""), "{text}");
        update_at(&file, |b| {
            let r = b.new_run(&a, 2_000, Trigger::Scheduled, 2_000);
            let m = b.run_mut(&r.id).unwrap();
            m.status = RunStatus::SkippedPrecheck;
            m.precheck = Some(PrecheckResult { command: "x".into(), exit_code: Some(1), stdout: "no".into(), ..Default::default() });
        })
        .unwrap();
        assert_eq!(load_from(&file).runs.len(), 1);
        assert_eq!(load_from(&file).runs[0].precheck.as_ref().unwrap().stdout, "no");
        update_at(&file, |b| b.remove(&a.id)).unwrap().unwrap();
        assert!(load_from(&file).automations.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn agents_by_any_name() {
        assert_eq!(agent_named("claude"), Some(AgentKind::CLAUDE_CODE));
        assert_eq!(agent_named("Claude_Code"), Some(AgentKind::CLAUDE_CODE));
        assert_eq!(agent_named("CODEX"), Some(AgentKind::CODEX));
        assert_eq!(agent_named(" "), None);
        assert_eq!(agent_named("nobody"), None);
    }
}
