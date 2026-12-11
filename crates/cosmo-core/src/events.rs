//! Per-domain change notifications. Instead of one global "something
//! changed" counter, every domain has its own revision; a view redraws only
//! when the domains it shows move.
//!
//! Who bumps what:
//! - the file watcher ([`crate::watch`]) for changes on disk (`.cosmo/*.json`,
//!   memory, the repository), whoever made them (the app, the `cosmo` CLI, an
//!   agent, the user's editor);
//! - the orchestrator for runs and chats (in memory, no file needed).

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// What changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Domain {
    /// Run list and run states (working, needs you, done…).
    Runs,
    /// Chat items of any session.
    Chat,
    Tasks,
    Inbox,
    Memory,
    Crews,
    /// Requirements, intent, manifest, diagrams, screens, skills, plugins.
    Design,
    /// Working tree, index, HEAD, branches.
    Git,
    /// The worktree list or a worktree's status.
    Worktrees,
}

impl Domain {
    pub const ALL: [Domain; 9] = [
        Domain::Runs,
        Domain::Chat,
        Domain::Tasks,
        Domain::Inbox,
        Domain::Memory,
        Domain::Crews,
        Domain::Design,
        Domain::Git,
        Domain::Worktrees,
    ];

    fn index(self) -> usize {
        self as usize
    }
}

/// Revision counters, one per domain. Cheap to clone (shared).
#[derive(Clone, Debug, Default)]
pub struct Revisions {
    inner: Arc<[AtomicU64; 9]>,
}

impl Revisions {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, d: Domain) -> u64 {
        self.inner[d.index()].load(Ordering::Relaxed)
    }

    pub fn bump(&self, d: Domain) {
        self.inner[d.index()].fetch_add(1, Ordering::Relaxed);
    }

    /// All revisions at once, to compare with a later snapshot.
    pub fn snapshot(&self) -> Snapshot {
        Snapshot(std::array::from_fn(|i| self.inner[i].load(Ordering::Relaxed)))
    }
}

/// Revisions at one moment.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Snapshot([u64; 9]);

impl Snapshot {
    /// Domains whose revision differs between `self` (older) and `newer`.
    pub fn changed(&self, newer: &Snapshot) -> Vec<Domain> {
        Domain::ALL.into_iter().filter(|d| self.0[d.index()] != newer.0[d.index()]).collect()
    }

    pub fn get(&self, d: Domain) -> u64 {
        self.0[d.index()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domains_move_independently() {
        let r = Revisions::new();
        let before = r.snapshot();
        r.bump(Domain::Tasks);
        r.clone().bump(Domain::Git);
        assert_eq!(before.changed(&r.snapshot()), vec![Domain::Tasks, Domain::Git]);
        assert_eq!(r.get(Domain::Inbox), 0);
    }
}
