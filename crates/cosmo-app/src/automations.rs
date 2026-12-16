//! The app's side of scheduled automations ([`cosmo_core::automations`],
//! Automation service): while the app runs, every few seconds it
//! starts what is due in the workspaces open in this window, runs
//! prechecks off the UI thread, records runs and notices when a session
//! finished. Run now / Rerun / `cosmo automation run` start a run at once
//! and skip the precheck.
//!
//! A workspace is open in at most one Cosmo (its lock), so only that app
//! starts its automations. An automation whose workspace is open in no
//! Cosmo is skipped as unavailable (repeats fold into one row).

use crate::i18n::{t, tf};
use crate::state::AppState;
use cosmo_core::automations::{self, Automation, Book, Due, Run, RunStatus, Trigger, WorkspaceMode, extra_args};
use cosmo_core::crew::Seat;
use cosmo_core::git::same_path;
use cosmo_core::model::now;
use cosmo_core::orchestrator::{RunSpec, RunState};
use cosmo_core::providers::{Effort, Permission};
use cosmo_core::tasks::Placement;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, TryRecvError};
use std::time::{Duration, Instant, SystemTime};

/// How often the schedule is looked at.
const PASS: Duration = Duration::from_secs(5);
/// A dispatched run whose session went idle this long after it started is done.
const SETTLE_SECS: i64 = 10;

struct Pending {
    run: String,
    rx: Receiver<automations::PrecheckResult>,
}

/// The scheduler's state, kept in [`AppState`].
#[derive(Default)]
pub struct Scheduler {
    last: Option<Instant>,
    mtime: Option<SystemTime>,
    started: bool,
    prechecks: Vec<Pending>,
    /// Automations and runs as last read (the Automations page shows these).
    pub book: Book,
    /// Moves whenever `book` changed.
    pub revision: u64,
    kick: bool,
}

impl Scheduler {
    /// Read the file again now and look at the schedule at the next tick
    /// (after an edit in the app).
    pub fn refresh(&mut self) {
        self.mtime = None;
        self.reload();
        self.kick = true;
    }

    fn reload(&mut self) -> bool {
        let mtime = std::fs::metadata(automations::path()).and_then(|m| m.modified()).ok();
        if mtime == self.mtime && self.started {
            return false;
        }
        self.mtime = mtime;
        let book = automations::load();
        if book == self.book {
            return false;
        }
        self.book = book;
        self.revision += 1;
        true
    }

    fn store(&mut self, book: Book) {
        if book != self.book {
            self.book = book;
            self.revision += 1;
        }
        self.mtime = std::fs::metadata(automations::path()).and_then(|m| m.modified()).ok();
    }
}

/// One folder, however it is spelled (separators, case, short names).
pub fn same_folder(a: &Path, b: &Path) -> bool {
    same_path(a, b) || (cosmo_core::git::inside(a, b) && cosmo_core::git::inside(b, a))
}

/// Whether another running Cosmo has this workspace open (it runs its automations).
fn open_elsewhere(root: &Path) -> bool {
    let me = std::process::id();
    cosmo_core::control::instances().iter().any(|i| i.pid != me && i.workspaces.iter().any(|w| same_folder(w, root)))
}

/// What one pass decided to start.
enum Start {
    Dispatch(Automation, Run),
    Precheck(Automation, Run),
}

/// One tick: returns whether anything the page shows moved.
pub fn tick(s: &mut AppState) -> bool {
    // Tests never read (or write) the user's own automations.
    if cfg!(test) && std::env::var_os("COSMO_CONFIG_DIR").is_none() {
        return false;
    }
    let mut sch = std::mem::take(&mut s.automations);
    let moved = pass(&mut sch, s);
    s.automations = sch;
    moved
}

fn pass(sch: &mut Scheduler, s: &mut AppState) -> bool {
    let mut moved = poll_prechecks(sch, s);
    let due_now = sch.kick || sch.last.is_none_or(|l| l.elapsed() >= PASS);
    if !due_now {
        return moved;
    }
    sch.kick = false;
    sch.last = Some(Instant::now());
    moved |= sch.reload();
    sch.started = true;
    if sch.book.automations.is_empty() {
        return moved;
    }
    let now = now();
    let order = s.order.clone();
    let mine = |root: &Path| order.iter().any(|r| same_folder(r, root));
    // Ours: open here, or open in no Cosmo at all (then it is skipped as unavailable).
    let ours = |root: &Path| mine(root) || !open_elsewhere(root);
    let waiting: Vec<String> = sch.prechecks.iter().map(|p| p.run.clone()).collect();
    let stale_of = |b: &Book| -> Vec<String> {
        b.runs
            .iter()
            .filter(|r| r.status == RunStatus::Pending && !waiting.contains(&r.id))
            .filter(|r| b.get(&r.automation_id).is_some_and(|a| ours(&a.workspace)))
            .map(|r| r.id.clone())
            .collect()
    };
    // Sessions of every open workspace, to see which dispatched runs finished.
    let dispatched = sch.book.runs.iter().any(|r| r.status == RunStatus::Dispatched);
    let sessions: Vec<(PathBuf, Vec<Session>)> = if dispatched {
        order.iter().filter_map(|r| Some((r.clone(), s.orch_at(r)?.runs().into_iter().map(|i| Session { id: i.id, state: i.state, starting: i.starting }).collect()))).collect()
    } else {
        vec![]
    };
    let settles = dispatched && {
        let mut probe = sch.book.clone();
        settle_dispatched(&mut probe, &sessions, now);
        probe != sch.book
    };
    let needs_write = settles || sch.book.automations.iter().any(|a| automations::due(a, now) != Due::NotDue && ours(&a.workspace)) || !stale_of(&sch.book).is_empty();
    if !needs_write {
        return moved;
    }
    let mut starts = vec![];
    let result = automations::update(|b| {
        // Runs left pending by a Cosmo that closed during their precheck.
        for id in stale_of(b) {
            if let Some(r) = b.run_mut(&id) {
                r.status = RunStatus::DispatchFailed;
                r.error = Some(t("automations.err_closed"));
                r.finished_at = Some(now);
            }
        }
        settle_dispatched(b, &sessions, now);
        let ids: Vec<String> = b.automations.iter().map(|a| a.id.clone()).collect();
        for id in ids {
            let Some(a) = b.get(&id).cloned() else { continue };
            let due = automations::due(&a, now);
            if due == Due::NotDue {
                continue;
            }
            // Another Cosmo has this workspace open: it runs it.
            if !ours(&a.workspace) {
                continue;
            }
            match due {
                Due::NotDue => {}
                Due::Advance => {}
                Due::Missed(slot) => {
                    b.skip(&a, slot, RunStatus::SkippedMissed, &t("automations.err_missed"), now);
                }
                Due::Run(slot) if !mine(&a.workspace) => {
                    b.skip(&a, slot, RunStatus::SkippedUnavailable, &t("automations.err_not_open"), now);
                }
                Due::Run(slot) => {
                    if let Some(why) = busy(b, &a.id) {
                        b.skip(&a, slot, RunStatus::SkippedUnavailable, &t(why), now);
                    } else {
                        let run = b.new_run(&a, slot, Trigger::Scheduled, now);
                        starts.push(if a.precheck.is_some() { Start::Precheck(a.clone(), run) } else { Start::Dispatch(a.clone(), run) });
                    }
                }
            }
            if let Some(m) = b.automations.iter_mut().find(|m| m.id == id) {
                if matches!(due, Due::Run(_)) {
                    m.last_run_at = Some(now);
                }
                m.advance(now);
            }
        }
        b.clone()
    });
    match result {
        Ok(book) => sch.store(book),
        Err(e) => {
            cosmo_core::store::log_warn(&format!("automations: {e:#}"));
            return moved;
        }
    }
    for st in starts {
        match st {
            Start::Dispatch(a, run) => {
                let _ = dispatch(sch, s, &a, &run, true);
            }
            Start::Precheck(a, run) => start_precheck(sch, &a, &run),
        }
    }
    true
}

/// Why a scheduled slot of automation `id` cannot start: its last run is
/// still starting, or its agent still works (dispatched runs that finished
/// were settled just before). One run at a time; a slot is never stacked
/// on a live one.
fn busy(b: &Book, id: &str) -> Option<&'static str> {
    let runs = b.runs_of(id);
    if runs.iter().any(|r| r.status == RunStatus::Pending) {
        Some("automations.err_queued")
    } else if runs.iter().any(|r| r.status == RunStatus::Dispatched) {
        Some("automations.err_still_running")
    } else {
        None
    }
}

/// What [`settle_dispatched`] needs of a session.
struct Session {
    id: String,
    state: RunState,
    starting: bool,
}

/// Dispatched runs whose session finished (or is gone) are completed.
fn settle_dispatched(b: &mut Book, sessions: &[(PathBuf, Vec<Session>)], now: i64) {
    let open: Vec<(String, PathBuf)> = b.runs.iter().filter(|r| r.status == RunStatus::Dispatched).map(|r| (r.id.clone(), b.get(&r.automation_id).map(|a| a.workspace.clone()).unwrap_or_default())).collect();
    for (id, ws) in open {
        let Some((_, list)) = sessions.iter().find(|(root, _)| same_folder(root, &ws)) else { continue };
        let Some(r) = b.run_mut(&id) else { continue };
        let info = r.session.as_ref().and_then(|sid| list.iter().find(|i| &i.id == sid));
        let settled = r.dispatched_at.is_some_and(|t| now - t >= SETTLE_SECS);
        let done = match info {
            None => true,
            Some(i) if !i.state.is_live() => true,
            Some(i) => i.state == RunState::Idle && !i.starting && settled,
        };
        if done {
            r.status = RunStatus::Completed;
            r.finished_at = Some(now);
            if info.is_some_and(|i| i.state == RunState::Failed) {
                r.error = Some(t("automations.err_agent_failed"));
            }
        }
    }
}

fn poll_prechecks(sch: &mut Scheduler, s: &mut AppState) -> bool {
    let mut done = vec![];
    sch.prechecks.retain(|p| match p.rx.try_recv() {
        Ok(r) => {
            done.push((p.run.clone(), Some(r)));
            false
        }
        Err(TryRecvError::Empty) => true,
        Err(TryRecvError::Disconnected) => {
            done.push((p.run.clone(), None));
            false
        }
    });
    if done.is_empty() {
        return false;
    }
    for (run_id, result) in done {
        let mut go: Option<(Automation, Run)> = None;
        let book = automations::update(|b| {
            let a = b.runs.iter().find(|r| r.id == run_id).and_then(|r| b.get(&r.automation_id).cloned());
            if let (Some(a), Some(r)) = (a, b.run_mut(&run_id)) {
                match &result {
                    Some(res) if res.passed() => {
                        r.precheck = Some(res.clone());
                        go = Some((a, r.clone()));
                    }
                    Some(res) => {
                        r.precheck = Some(res.clone());
                        r.status = RunStatus::SkippedPrecheck;
                        r.error = Some(res.failure());
                        r.finished_at = Some(now());
                    }
                    None => {
                        r.status = RunStatus::DispatchFailed;
                        r.error = Some(t("automations.err_precheck_lost"));
                        r.finished_at = Some(now());
                    }
                }
            }
            b.clone()
        });
        if let Ok(book) = book {
            sch.store(book);
        }
        if let Some((a, r)) = go {
            let _ = dispatch(sch, s, &a, &r, true);
        }
    }
    true
}

fn start_precheck(sch: &mut Scheduler, a: &Automation, run: &Run) {
    let Some(p) = a.precheck.clone() else { return };
    let cwd = match a.workspace_mode {
        WorkspaceMode::Existing => a.folder(),
        WorkspaceMode::NewPerRun => a.workspace.clone(),
    };
    if !cwd.is_dir() {
        finish(sch, &run.id, RunStatus::DispatchFailed, tf("automations.err_folder", &[("path", &cwd.display().to_string())]), None);
        return;
    }
    let workspace = a.workspace.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // The project's variables may come from a secrets tool: looked up
        // here, never on the UI thread.
        let env = cosmo_core::project_env::resolve(&workspace);
        let _ = tx.send(automations::precheck::run(&p.command, &cwd, &env, p.timeout_secs));
    });
    sch.prechecks.push(Pending { run: run.id.clone(), rx });
}

/// Record how a run ended (or that it started).
fn finish(sch: &mut Scheduler, run_id: &str, status: RunStatus, error: String, started: Option<(String, PathBuf)>) {
    let at = now();
    let book = automations::update(|b| {
        if let Some(r) = b.run_mut(run_id) {
            r.status = status;
            if !error.is_empty() {
                r.error = Some(error.clone());
            }
            match &started {
                Some((session, cwd)) => {
                    r.session = Some(session.clone());
                    r.cwd = Some(cwd.clone());
                    r.dispatched_at = Some(at);
                }
                None => r.finished_at = Some(at),
            }
        }
        b.clone()
    });
    match book {
        Ok(book) => sch.store(book),
        Err(e) => cosmo_core::store::log_warn(&format!("automations: {e:#}")),
    }
}

/// Start (or hand to its reused session) one run of `a`.
fn dispatch(sch: &mut Scheduler, s: &mut AppState, a: &Automation, run: &Run, scheduled: bool) -> Result<String, String> {
    match start_session(sch, s, a) {
        Ok((session, cwd)) => {
            finish(sch, &run.id, RunStatus::Dispatched, String::new(), Some((session.clone(), cwd)));
            if scheduled && run.trigger == Trigger::Scheduled {
                s.toast(tf("automations.toast_started", &[("name", &a.name)]), false);
            }
            s.changed();
            Ok(session)
        }
        Err(e) => {
            finish(sch, &run.id, RunStatus::DispatchFailed, e.clone(), None);
            Err(e)
        }
    }
}

fn start_session(sch: &Scheduler, s: &mut AppState, a: &Automation) -> Result<(String, PathBuf), String> {
    let parsed = extra_args::parse(a.agent, &a.extra_args)?;
    if cosmo_core::providers::detect::installed(a.agent) == Some(false) {
        return Err(tf("automations.err_not_installed", &[("agent", a.agent.label())]));
    }
    if a.workspace_mode == WorkspaceMode::Existing && !a.folder().is_dir() {
        return Err(tf("automations.err_folder", &[("path", &a.folder().display().to_string())]));
    }
    // Reuse: the previous run's session while it is still live.
    let previous: Vec<String> = if a.reuse_session { sch.book.runs_of(&a.id).into_iter().filter_map(|r| r.session.clone()).collect() } else { vec![] };
    let root = s.order.iter().find(|r| same_folder(r, &a.workspace)).cloned().unwrap_or_else(|| a.workspace.clone());
    let orch = s.orch_at(&root).ok_or_else(|| t("automations.err_not_open"))?;
    if a.reuse_session {
        let runs = orch.runs();
        if let Some(info) = previous.iter().find_map(|id| runs.iter().find(|r| &r.id == id && r.state.is_live())) {
            let (id, cwd) = (info.id.clone(), info.cwd.clone());
            orch.send_to_session(&id, &a.prompt).map_err(|e| e.to_string())?;
            return Ok((id, cwd));
        }
    }
    let seat = Seat { role: "agent".into(), agent: a.agent, model: if a.model.is_empty() { "default".into() } else { a.model.clone() }, effort: Effort::Default, permission: Permission::Inherit, instructions: String::new() };
    let (placement, cwd) = match a.workspace_mode {
        WorkspaceMode::Existing => (Placement::Main, Some(a.folder())),
        WorkspaceMode::NewPerRun => (Placement::Worktree, None),
    };
    let spec = RunSpec { title: a.name.clone(), prompt: a.prompt.clone(), seat, placement, cwd, is_leader: true, plain: true, ..RunSpec::default() };
    let id = orch.start_with_args(spec, parsed.args);
    let cwd = orch.runs().into_iter().find(|r| r.id == id).map(|r| r.cwd).unwrap_or_else(|| a.folder());
    Ok((id, cwd))
}

/// Run now (Run now, Rerun and `automations run`): starts at once,
/// skips the precheck, paused or not. Returns the new run.
pub fn run_now(s: &mut AppState, id: &str, rerun_of: Option<&str>) -> Result<Run, String> {
    let mut sch = std::mem::take(&mut s.automations);
    let out = run_now_with(&mut sch, s, id, rerun_of);
    s.automations = sch;
    out
}

fn run_now_with(sch: &mut Scheduler, s: &mut AppState, id: &str, rerun_of: Option<&str>) -> Result<Run, String> {
    let at = now();
    let created = automations::update(|b| {
        let a = b.get(id).cloned()?;
        let mut run = b.new_run(&a, at, Trigger::Manual, at);
        run.rerun_of = rerun_of.map(str::to_string);
        if let Some(r) = b.run_mut(&run.id) {
            r.rerun_of = run.rerun_of.clone();
        }
        Some((a, run, b.clone()))
    })
    .map_err(|e| e.to_string())?;
    let Some((a, run, book)) = created else {
        return Err(tf("automations.err_no_such", &[("id", id)]));
    };
    sch.store(book);
    if !s.order.iter().any(|r| same_folder(r, &a.workspace)) {
        let e = if open_elsewhere(&a.workspace) { t("automations.err_other_window") } else { t("automations.err_not_open") };
        finish(sch, &run.id, RunStatus::DispatchFailed, e.clone(), None);
        return Err(e);
    }
    let session = dispatch(sch, s, &a, &run, false)?;
    let mut done = sch.book.run(&run.id).cloned().unwrap_or(run);
    done.session = Some(session);
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cosmo_core::automations::Draft;

    fn info(id: &str, state: RunState) -> Session {
        Session { id: id.into(), state, starting: false }
    }

    #[test]
    fn dispatched_runs_settle_when_their_session_ends_or_idles() {
        let ws = PathBuf::from("/w");
        let mut b = Book::default();
        let a = b
            .create(&Draft { name: "n".into(), prompt: "p".into(), workspace: ws.clone(), schedule: "FREQ=HOURLY;BYMINUTE=0".into(), enabled: true, ..Default::default() }, 0)
            .unwrap();
        let mut mk = |session: &str, at: i64| {
            let r = b.new_run(&a, at, Trigger::Manual, at);
            let m = b.run_mut(&r.id).unwrap();
            m.status = RunStatus::Dispatched;
            m.session = Some(session.into());
            m.dispatched_at = Some(at);
            r.id
        };
        let working = mk("s-working", 100);
        let idle_new = mk("s-idle", 195);
        let idle_old = mk("s-idle-old", 100);
        let done = mk("s-done", 100);
        let gone = mk("s-gone", 100);
        let sessions = vec![(ws, vec![info("s-working", RunState::Working), info("s-idle", RunState::Idle), info("s-idle-old", RunState::Idle), info("s-done", RunState::Done)])];
        settle_dispatched(&mut b, &sessions, 200);
        let st = |id: &str| b.run(id).unwrap().status;
        assert_eq!(st(&working), RunStatus::Dispatched);
        assert_eq!(st(&idle_new), RunStatus::Dispatched, "just started");
        assert_eq!(st(&idle_old), RunStatus::Completed);
        assert_eq!(st(&done), RunStatus::Completed);
        assert_eq!(st(&gone), RunStatus::Completed);
    }

    #[test]
    fn a_slot_waits_for_the_last_run_to_finish() {
        let mut b = Book::default();
        let a = b
            .create(&Draft { name: "n".into(), prompt: "p".into(), workspace: PathBuf::from("/w"), schedule: "FREQ=HOURLY;BYMINUTE=0".into(), enabled: true, ..Default::default() }, 0)
            .unwrap();
        assert_eq!(busy(&b, &a.id), None);
        let r = b.new_run(&a, 1, Trigger::Scheduled, 1);
        b.run_mut(&r.id).unwrap().status = RunStatus::Pending;
        assert_eq!(busy(&b, &a.id), Some("automations.err_queued"));
        b.run_mut(&r.id).unwrap().status = RunStatus::Dispatched;
        assert_eq!(busy(&b, &a.id), Some("automations.err_still_running"), "its agent still works");
        b.run_mut(&r.id).unwrap().status = RunStatus::Completed;
        assert_eq!(busy(&b, &a.id), None);
    }

    #[test]
    fn runs_of_closed_workspaces_wait() {
        let mut b = Book::default();
        let a = b
            .create(&Draft { name: "n".into(), prompt: "p".into(), workspace: PathBuf::from("/closed"), schedule: "FREQ=HOURLY;BYMINUTE=0".into(), enabled: true, ..Default::default() }, 0)
            .unwrap();
        let r = b.new_run(&a, 1, Trigger::Manual, 1);
        b.run_mut(&r.id).unwrap().status = RunStatus::Dispatched;
        settle_dispatched(&mut b, &[], 1000);
        assert_eq!(b.run(&r.id).unwrap().status, RunStatus::Dispatched);
    }
}
