//! Tasks: `.cosmo/tasks.json`.

use crate::model::{new_id, now};
use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    #[default]
    Todo,
    Doing,
    Review,
    Done,
}

impl TaskStatus {
    pub const ALL: [TaskStatus; 4] = [TaskStatus::Todo, TaskStatus::Doing, TaskStatus::Review, TaskStatus::Done];
    pub fn key(self) -> &'static str {
        match self {
            TaskStatus::Todo => "status.todo",
            TaskStatus::Doing => "status.doing",
            TaskStatus::Review => "status.review",
            TaskStatus::Done => "status.done",
        }
    }
}

/// Where a task's agent works.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    /// Own git worktree and branch (outside the repository, see `worktrees`).
    #[default]
    Worktree,
    /// Directly in the main checkout.
    Main,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub detail: String,
    /// (A status or placement from a newer Cosmo reads as the default.)
    #[serde(deserialize_with = "crate::store::or_default")]
    pub status: TaskStatus,
    /// Requirement ids this task implements (e.g. `R-003`).
    pub requirements: Vec<String>,
    /// Crew id that should take the task; `None` = a single agent.
    pub crew: Option<String>,
    /// The single agent's choice (agent, model, effort, permission); `None` = the default agent.
    pub agent: Option<crate::crew::Seat>,
    #[serde(deserialize_with = "crate::store::or_default")]
    pub placement: Placement,
    /// Where the task came from, e.g. `issue #42`.
    pub source: Option<String>,
    pub created: i64,
    pub updated: i64,
}

impl Task {
    pub fn new(title: impl Into<String>, detail: impl Into<String>) -> Self {
        let t = now();
        Self { id: new_id("t"), title: title.into(), detail: detail.into(), created: t, updated: t, ..Default::default() }
    }
}

const FILE: &str = "tasks.json";

pub fn load(store: &Store) -> Vec<Task> {
    store.read_json(FILE)
}

/// Change the task list under its lock: read the file as it is now, apply
/// `f`, write it back. Agents edit the same file (through `cosmo task`), so
/// never write back a list read earlier.
pub fn update<R>(store: &Store, f: impl FnOnce(&mut Vec<Task>) -> R) -> Result<R> {
    store.update_json(FILE, f)
}

/// Add a new task and return it as stored. Its id is made unique, and
/// `created` comes after every task already there, so tasks added one after
/// another (even within a second) keep their order.
pub fn add(store: &Store, mut task: Task) -> Result<Task> {
    update(store, |all| {
        while task.id.trim().is_empty() || all.iter().any(|t| t.id == task.id) {
            task.id = new_id("t");
        }
        let last = all.iter().map(|t| t.created).max().unwrap_or(0);
        task.created = task.created.max(last + 1);
        task.updated = task.updated.max(task.created);
        all.push(task.clone());
        task
    })
}

/// Change one task under the lock; an unknown id is an error.
pub fn edit(store: &Store, id: &str, f: impl FnOnce(&mut Task)) -> Result<Task> {
    update(store, |all| {
        let t = all.iter_mut().find(|t| t.id == id)?;
        f(t);
        t.updated = now();
        Some(t.clone())
    })?
    .ok_or_else(|| anyhow::anyhow!("no task with id `{id}` in .cosmo/tasks.json"))
}

pub fn upsert(store: &Store, task: Task) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<Task>| match all.iter_mut().find(|t| t.id == task.id) {
        Some(existing) => *existing = Task { updated: now(), ..task },
        None => all.push(task),
    })
}

pub fn set_status(store: &Store, id: &str, status: TaskStatus) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<Task>| {
        if let Some(t) = all.iter_mut().find(|t| t.id == id) {
            t.status = status;
            t.updated = now();
        }
    })
}

/// Give tasks to a crew or to one agent; neither: the default agent.
pub fn assign(store: &Store, ids: &[String], crew: Option<String>, agent: Option<crate::crew::Seat>) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<Task>| {
        for t in all.iter_mut().filter(|t| ids.contains(&t.id)) {
            t.crew = crew.clone();
            t.agent = if crew.is_some() { None } else { agent.clone() };
            t.updated = now();
        }
    })
}

pub fn remove(store: &Store, id: &str) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<Task>| all.retain(|t| t.id != id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_store() -> (std::path::PathBuf, Store) {
        let dir = std::env::temp_dir().join(new_id("cosmo-tasks"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        (dir, store)
    }

    /// Ticked tasks go to a crew or one agent, never both; neither is the default agent.
    #[test]
    fn assign_gives_tasks_to_a_crew_or_an_agent() {
        let (dir, store) = temp_store();
        let a = add(&store, Task::new("one", "")).unwrap();
        let b = add(&store, Task::new("two", "")).unwrap();
        let c = add(&store, Task::new("three", "")).unwrap();
        let seat = crate::crew::Seat { agent: crate::providers::AgentKind::CODEX, ..Default::default() };
        assign(&store, &[a.id.clone(), b.id.clone()], None, Some(seat)).unwrap();
        assign(&store, std::slice::from_ref(&b.id), Some("crew-1".into()), Some(crate::crew::Seat::default())).unwrap();
        let all = load(&store);
        let get = |id: &str| all.iter().find(|t| t.id == id).unwrap().clone();
        assert_eq!((get(&a.id).crew, get(&a.id).agent.map(|s| s.agent)), (None, Some(crate::providers::AgentKind::CODEX)));
        assert_eq!((get(&b.id).crew.as_deref(), get(&b.id).agent.is_none()), (Some("crew-1"), true));
        assert_eq!((get(&c.id).crew, get(&c.id).agent.is_none()), (None, true), "an unticked task stays as it was");
        assign(&store, std::slice::from_ref(&b.id), None, None).unwrap();
        assert!(load(&store).iter().find(|t| t.id == b.id).is_some_and(|t| t.crew.is_none() && t.agent.is_none()));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn add_keeps_ids_unique_and_order_ascending() {
        let (dir, store) = temp_store();
        let a = add(&store, Task::new("one", "")).unwrap();
        let mut dup = Task::new("two", "");
        dup.id = a.id.clone();
        let b = add(&store, dup).unwrap();
        let c = add(&store, Task { id: String::new(), ..Task::new("three", "") }).unwrap();
        assert!(a.id != b.id && b.id != c.id && !c.id.is_empty());
        assert!(a.created < b.created && b.created < c.created, "added within one second, still in order");
        let titles: Vec<String> = load(&store).into_iter().map(|t| t.title).collect();
        assert_eq!(titles, ["one", "two", "three"]);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn edit_changes_one_task_and_rejects_unknown_ids() {
        let (dir, store) = temp_store();
        let a = add(&store, Task::new("one", "")).unwrap();
        add(&store, Task::new("two", "")).unwrap();
        let t = edit(&store, &a.id, |t| {
            t.status = TaskStatus::Done;
            t.requirements.push("R-001".into());
        })
        .unwrap();
        assert_eq!((t.status, t.requirements.clone()), (TaskStatus::Done, vec!["R-001".to_string()]));
        let all = load(&store);
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].status, TaskStatus::Done);
        assert_eq!(all[1].status, TaskStatus::Todo);
        assert!(edit(&store, "t-missing", |t| t.status = TaskStatus::Done).is_err());
        assert_eq!(load(&store).len(), 2, "an unknown id changes nothing");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn writers_working_from_old_reads_do_not_lose_tasks() {
        // The app and agents (`cosmo task add`) add tasks at the same time.
        let (dir, store) = temp_store();
        let threads: Vec<_> = (0..6)
            .map(|i| {
                let store = store.clone();
                std::thread::spawn(move || {
                    for j in 0..5 {
                        add(&store, Task::new(format!("task {i}-{j}"), "")).unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let all = load(&store);
        assert_eq!(all.len(), 30);
        let mut ids: Vec<&str> = all.iter().map(|t| t.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 30);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_damaged_task_file_is_never_replaced_by_an_empty_list() {
        let (dir, store) = temp_store();
        let path = store.path(FILE);
        fs::write(&path, "[{\"id\": \"t-1\", \"title\": \"keep me\"").unwrap();
        assert!(add(&store, Task::new("new", "")).is_err());
        assert!(!path.exists(), "nothing was written over it");
        let kept = fs::read_dir(store.root()).unwrap().flatten().find(|e| e.file_name().to_string_lossy().starts_with("tasks.json.corrupt-"));
        let kept = kept.expect("kept aside").path();
        assert!(fs::read_to_string(&kept).unwrap().contains("keep me"));
        // Once it is kept aside, work goes on in a fresh list; the damaged one stays for repair.
        add(&store, Task::new("new", "")).unwrap();
        assert_eq!(load(&store).len(), 1);
        assert!(kept.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn upsert_set_status_and_remove() {
        let (dir, store) = temp_store();
        let mut t = Task::new("one", "first");
        upsert(&store, t.clone()).unwrap();
        t.detail = "second".into();
        upsert(&store, t.clone()).unwrap();
        set_status(&store, &t.id, TaskStatus::Review).unwrap();
        let all = load(&store);
        assert_eq!(all.len(), 1);
        assert_eq!((all[0].detail.as_str(), all[0].status), ("second", TaskStatus::Review));
        remove(&store, &t.id).unwrap();
        assert!(load(&store).is_empty());
        fs::remove_dir_all(dir).ok();
    }

    /// A status or placement from a newer Cosmo reads as the default: the
    /// rest of the task list stays readable (and is not kept aside). Typed
    /// input is still checked.
    #[test]
    fn values_from_a_newer_cosmo_keep_the_list_readable() {
        let dir = std::env::temp_dir().join(new_id("cosmo-tasks-newer"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        fs::write(store.path(FILE), r#"[{"id": "a", "title": "A", "status": "blocked", "placement": "container"}, {"id": "b", "title": "B", "status": "review", "placement": "main"}]"#).unwrap();
        let all = load(&store);
        assert_eq!(all.iter().map(|t| (t.id.as_str(), t.status, t.placement)).collect::<Vec<_>>(), [("a", TaskStatus::Todo, Placement::Worktree), ("b", TaskStatus::Review, Placement::Main)]);
        assert!(store.path(FILE).exists());
        assert!(serde_json::from_str::<TaskStatus>(r#""blocked""#).is_err());
        fs::remove_dir_all(dir).ok();
    }
}
