//! One-shot jobs (task generation, the intent interview, analysis, design
//! steps, commit text, …) for an agent with no headless mode.
//!
//! [`crate::providers::complete`] asks the Deep agents, Antigravity and
//! OpenCode directly. Any other agent answers in a session the user can
//! see: [`ask`] queues the request and blocks; the app ([`take`]) writes
//! the request to a file in the workspace, starts a session that reads it
//! and writes its answer to another file, and settles the job with that
//! answer ([`Job::finish`]) or with why there is none ([`Job::fail`]).
//! Only an app that serves jobs ([`serve`]) takes them; elsewhere [`ask`]
//! fails at once.

use crate::providers::AgentKind;
use anyhow::{Result, bail};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// Longest a job may take before the caller gives up.
const LIMIT: Duration = Duration::from_secs(60 * 60);

/// A request waiting for its session.
pub struct Job {
    pub id: String,
    pub kind: AgentKind,
    pub model: String,
    pub prompt: String,
    /// The folder the caller worked in.
    pub cwd: PathBuf,
    outcome: Mutex<Option<Result<String, String>>>,
    settled: Condvar,
}

impl Job {
    pub fn finish(&self, answer: String) {
        self.settle(Ok(answer));
    }

    pub fn fail(&self, why: impl Into<String>) {
        self.settle(Err(why.into()));
    }

    /// Whether the caller still waits (it gives up after [`LIMIT`]).
    pub fn open(&self) -> bool {
        self.outcome.lock().map(|o| o.is_none()).unwrap_or(false)
    }

    fn settle(&self, r: Result<String, String>) {
        if let Ok(mut o) = self.outcome.lock()
            && o.is_none()
        {
            *o = Some(r);
            self.settled.notify_all();
        }
    }
}

static SERVED: AtomicBool = AtomicBool::new(false);
static QUEUE: Mutex<Vec<Arc<Job>>> = Mutex::new(Vec::new());

/// This process starts sessions for jobs (the app, once it runs).
pub fn serve() {
    SERVED.store(true, Ordering::Relaxed);
}

pub fn served() -> bool {
    SERVED.load(Ordering::Relaxed)
}

/// The jobs queued since the last call.
pub fn take() -> Vec<Arc<Job>> {
    QUEUE.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default()
}

/// Ask `kind` in a session and wait for its answer (blocking).
pub fn ask(kind: AgentKind, model: &str, prompt: &str, cwd: &std::path::Path) -> Result<String> {
    if !served() {
        bail!("{} answers only in a Cosmo session; open Cosmo, or choose an agent with a headless mode as the default.", kind.label());
    }
    let job = Arc::new(Job { id: crate::model::new_id("ask"), kind, model: model.to_string(), prompt: prompt.to_string(), cwd: cwd.to_path_buf(), outcome: Mutex::new(None), settled: Condvar::new() });
    if let Ok(mut q) = QUEUE.lock() {
        q.push(job.clone());
    }
    let guard = job.outcome.lock().map_err(|_| anyhow::anyhow!("job lock poisoned"))?;
    let (mut guard, _) = job.settled.wait_timeout_while(guard, LIMIT, |o| o.is_none()).map_err(|_| anyhow::anyhow!("job lock poisoned"))?;
    // The outcome stays: the job reads as settled from now on.
    match guard.clone() {
        Some(Ok(answer)) => Ok(answer),
        Some(Err(why)) => bail!(why),
        None => {
            // The session may still answer; nobody waits for it now.
            *guard = Some(Err(String::new()));
            bail!("{} did not answer within an hour", kind.label())
        }
    }
}

/// The request a session reads, and where its answer goes.
pub fn request_text(prompt: &str, answer: &std::path::Path) -> String {
    format!(
        "# A request from Cosmo\n\nAnswer the request below. Do not change any file of the project.\n\
Write your whole answer, exactly in the form the request asks for and nothing else, to this file \
(create it; overwrite it if it is there):\n\n    {}\n\nThen stop.\n\n---\n\n{prompt}\n",
        answer.display()
    )
}

/// The session's first message: short, so every agent takes it.
pub fn first_message(request: &std::path::Path, answer: &std::path::Path) -> String {
    format!("Read {} and do what it asks: write only your answer to {} and change no other file.", request.display(), answer.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_served_job_waits_for_its_answer_or_its_failure() {
        serve();
        let kind = AgentKind::from_id("grok").unwrap();
        let asker = std::thread::spawn(move || ask(kind, "default", "Say hi", std::path::Path::new(".")));
        let job = loop {
            if let Some(j) = take().into_iter().next() {
                break j;
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!((job.kind, job.prompt.as_str()), (kind, "Say hi"));
        assert!(job.open());
        job.finish("hi".into());
        job.fail("too late");
        assert_eq!(asker.join().unwrap().unwrap(), "hi", "the first outcome counts");

        let asker = std::thread::spawn(move || ask(kind, "default", "Again", std::path::Path::new(".")));
        let job = loop {
            if let Some(j) = take().into_iter().next() {
                break j;
            }
            std::thread::sleep(Duration::from_millis(5));
        };
        job.fail("The session was stopped");
        assert_eq!(asker.join().unwrap().unwrap_err().to_string(), "The session was stopped");
        assert!(!job.open());
    }

    #[test]
    fn the_request_names_the_answer_file() {
        let a = std::path::Path::new("/w/.cosmo/runs/ask-1.answer.md");
        let r = std::path::Path::new("/w/.cosmo/runs/ask-1.request.md");
        assert!(request_text("List tasks as JSON", a).contains("/w/.cosmo/runs/ask-1.answer.md"));
        assert!(request_text("List tasks as JSON", a).ends_with("List tasks as JSON\n"));
        let m = first_message(r, a);
        assert!(m.contains("ask-1.request.md") && m.contains("ask-1.answer.md") && !m.contains('\n'));
    }
}
