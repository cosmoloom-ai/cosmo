//! One-shot jobs answered in a session ([`cosmo_core::oneshot`]): the
//! default agent has no headless mode, so the job runs as a session the
//! user sees (and approves prompts in). The request goes to a file in the
//! workspace's `runs` folder; the session writes its answer to another
//! one. The answer settles the job and the session stops; a session that
//! ends without one fails it.

use crate::i18n::{t, tf};
use crate::state::AppState;
use cosmo_core::crew::Seat;
use cosmo_core::git::{inside, same_path};
use cosmo_core::oneshot::{self, Job};
use cosmo_core::orchestrator::RunSpec;
use cosmo_core::tasks::Placement;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// A job whose session runs.
pub struct Asking {
    job: Arc<Job>,
    root: PathBuf,
    run: String,
    request: PathBuf,
    answer: PathBuf,
}

/// An answer this fresh may still be being written.
const SETTLE: Duration = Duration::from_millis(800);

/// Start sessions for new jobs and settle the ones that answered.
pub fn tick(s: &mut AppState) -> bool {
    let mut moved = false;
    for job in oneshot::take() {
        moved |= start(s, job);
    }
    if s.asking.is_empty() {
        return moved;
    }
    let asking = std::mem::take(&mut s.asking);
    let mut keep = vec![];
    for a in asking {
        if settle(s, &a) {
            moved = true;
            let _ = std::fs::remove_file(&a.request);
            let _ = std::fs::remove_file(&a.answer);
        } else {
            keep.push(a);
        }
    }
    s.asking = keep;
    moved
}

/// The open workspace the job's folder belongs to, else the active one.
fn workspace_for(s: &AppState, job: &Job) -> Option<(PathBuf, PathBuf)> {
    let list = s.open_list();
    let w = list.iter().find(|w| same_path(w.root(), &job.cwd) || inside(&job.cwd, w.root())).or_else(|| list.iter().find(|w| w.active))?;
    Some((w.root().to_path_buf(), w.ws.store.runs_dir()))
}

fn start(s: &mut AppState, job: Arc<Job>) -> bool {
    let agent = job.kind.label().to_string();
    let Some((root, runs)) = workspace_for(s, &job) else {
        job.fail(tf("oneshot.no_workspace", &[("agent", &agent)]));
        return false;
    };
    let request = runs.join(format!("{}.request.md", job.id));
    let answer = runs.join(format!("{}.answer.md", job.id));
    let _ = std::fs::create_dir_all(&runs);
    let _ = std::fs::remove_file(&answer);
    if let Err(e) = std::fs::write(&request, oneshot::request_text(&job.prompt, &answer)) {
        job.fail(e.to_string());
        return false;
    }
    let p = s.config.provider(job.kind);
    let seat = Seat {
        role: "agent".into(),
        agent: job.kind,
        model: if job.model.is_empty() { p.default_model.clone() } else { job.model.clone() },
        effort: p.default_effort,
        permission: p.default_permission,
        instructions: String::new(),
    };
    let cwd = if job.cwd.is_dir() { job.cwd.clone() } else { root.clone() };
    let Some(orch) = s.orch_at(&root) else {
        job.fail(tf("oneshot.no_workspace", &[("agent", &agent)]));
        return false;
    };
    let run = orch.start(RunSpec {
        title: t("oneshot.session_title"),
        prompt: oneshot::first_message(&request, &answer),
        seat,
        crew_id: None,
        task_id: None,
        placement: Placement::Main,
        cwd: Some(cwd),
        parent: None,
        is_leader: false,
        plain: true,
    });
    s.toast(tf("oneshot.started", &[("agent", &agent)]), false);
    s.asking.push(Asking { job, root, run, request, answer });
    true
}

/// Whether the job is over: answered, its session gone, or its caller
/// gave up.
fn settle(s: &mut AppState, a: &Asking) -> bool {
    if !a.job.open() {
        return true;
    }
    let live = s.orch_at(&a.root).and_then(|o| o.runs().into_iter().find(|r| r.id == a.run)).map(|r| r.state.is_live());
    let written = std::fs::metadata(&a.answer).ok().filter(|m| m.len() > 0);
    let done_writing = written.as_ref().is_some_and(|m| m.modified().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age >= SETTLE));
    if written.is_some() && (done_writing || live != Some(true)) {
        match std::fs::read_to_string(&a.answer) {
            Ok(text) => a.job.finish(text),
            Err(e) => a.job.fail(e.to_string()),
        }
        if live == Some(true)
            && let Some(o) = s.orch_at(&a.root)
        {
            o.stop(&a.run);
        }
        s.files_changed();
        return true;
    }
    if live != Some(true) {
        a.job.fail(tf("oneshot.ended", &[("agent", a.job.kind.label())]));
        return true;
    }
    false
}
