//! Decision gates (orchestration `gate-create` / `gate-resolve`): a
//! question that blocks a task until someone answers it. The first answer
//! wins; a different later answer fails with `answer_conflict` (the same
//! answer again is fine). Kept in `.cosmo/gates.json` under its lock, so
//! the app, the coordinator and workers never lose each other's writes.
//! Open gates show in the Inbox, where the user can answer them too.

use crate::model::{new_id, now};
use crate::store::Store;
use anyhow::{Result, bail};
use serde::{Deserialize, Serialize};

const FILE: &str = "gates.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Gate {
    pub id: String,
    /// The task it blocks (a `cosmo task` id), if any.
    pub task: Option<String>,
    pub question: String,
    /// The allowed answers; empty: any text.
    pub options: Vec<String>,
    /// Who asked (role) and from which run.
    pub from: String,
    pub run_id: Option<String>,
    pub created: i64,
    /// The answer, once resolved, and who gave it.
    pub answer: Option<String>,
    pub resolved_by: Option<String>,
    pub resolved: Option<i64>,
}

impl Gate {
    pub fn is_open(&self) -> bool {
        self.answer.is_none()
    }
}

pub fn load(store: &Store) -> Vec<Gate> {
    store.read_json(FILE)
}

/// Open a gate; returns it.
pub fn create(store: &Store, task: Option<String>, question: &str, options: Vec<String>, from: &str, run_id: Option<String>) -> Result<Gate> {
    if question.trim().is_empty() {
        bail!("the question is empty");
    }
    let options: Vec<String> = options.into_iter().map(|o| o.trim().to_string()).filter(|o| !o.is_empty()).collect();
    let g = Gate { id: new_id("gate"), task, question: question.trim().into(), options, from: from.into(), run_id, created: now(), ..Gate::default() };
    store.update_json(FILE, |all: &mut Vec<Gate>| all.push(g.clone()))?;
    Ok(g)
}

/// Why resolving failed.
#[derive(Debug, PartialEq, Eq)]
pub enum ResolveError {
    NotFound,
    /// Not one of the gate's options.
    InvalidAnswer(Vec<String>),
    /// Already resolved with another answer (`answer_conflict`).
    AnswerConflict(String),
    Io(String),
}

impl std::fmt::Display for ResolveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ResolveError::NotFound => write!(f, "no such gate"),
            ResolveError::InvalidAnswer(o) => write!(f, "answer with one of: {}", o.join(", ")),
            ResolveError::AnswerConflict(a) => write!(f, "answer_conflict: already resolved as `{a}`"),
            ResolveError::Io(e) => write!(f, "{e}"),
        }
    }
}

/// Resolve a gate: the first answer wins.
pub fn resolve(store: &Store, id: &str, answer: &str, by: &str) -> std::result::Result<Gate, ResolveError> {
    let answer = answer.trim().to_string();
    let res = store.update_json(FILE, |all: &mut Vec<Gate>| {
        let Some(g) = all.iter_mut().find(|g| g.id == id) else { return Err(ResolveError::NotFound) };
        let chosen = if g.options.is_empty() {
            answer.clone()
        } else {
            match g.options.iter().find(|o| o.eq_ignore_ascii_case(&answer)) {
                Some(o) => o.clone(),
                None => return Err(ResolveError::InvalidAnswer(g.options.clone())),
            }
        };
        match &g.answer {
            Some(prev) if *prev == chosen => Ok(g.clone()),
            Some(prev) => Err(ResolveError::AnswerConflict(prev.clone())),
            None => {
                g.answer = Some(chosen);
                g.resolved_by = Some(by.into());
                g.resolved = Some(now());
                Ok(g.clone())
            }
        }
    });
    res.map_err(|e| ResolveError::Io(format!("{e:#}")))?
}

/// Open gates that block a task.
pub fn blocking(store: &Store, task: &str) -> Vec<Gate> {
    load(store).into_iter().filter(|g| g.is_open() && g.task.as_deref() == Some(task)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_answer_wins_and_a_different_one_conflicts() {
        let dir = std::env::temp_dir().join(new_id("cosmo-gates"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let g = create(&store, Some("t-1".into()), "Ship with the old API?", vec!["yes".into(), " no ".into(), "".into()], "lead", None).unwrap();
        assert_eq!(g.options, vec!["yes", "no"]);
        assert_eq!(blocking(&store, "t-1").len(), 1);
        assert_eq!(resolve(&store, &g.id, "maybe", "user"), Err(ResolveError::InvalidAnswer(vec!["yes".into(), "no".into()])));
        let done = resolve(&store, &g.id, "YES", "user").unwrap();
        assert_eq!(done.answer.as_deref(), Some("yes"));
        assert!(resolve(&store, &g.id, "yes", "lead").is_ok(), "the same answer again is fine");
        assert_eq!(resolve(&store, &g.id, "no", "lead"), Err(ResolveError::AnswerConflict("yes".into())));
        assert!(blocking(&store, "t-1").is_empty());
        assert_eq!(resolve(&store, "gate-nope", "x", "u"), Err(ResolveError::NotFound));
        assert!(create(&store, None, "  ", vec![], "x", None).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
