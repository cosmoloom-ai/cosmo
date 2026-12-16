//! Agent crews: a leader and members, each a seat with an agent, model,
//! effort, permission and standing instructions. `.cosmo/teams.json`.

use crate::model::new_id;
use crate::providers::{AgentKind, Effort, Permission};
use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Workplace {
    /// Everyone in the same checkout.
    #[default]
    Shared,
    /// Each member in its own worktree on `cosmo/<crew>/<role>` (see `worktrees`).
    Worktree,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Seat {
    pub role: String,
    pub agent: AgentKind,
    pub model: String,
    /// (An effort or permission from a newer Cosmo reads as the default:
    /// the agent's own settings, never more.)
    #[serde(deserialize_with = "crate::store::or_default")]
    pub effort: Effort,
    #[serde(deserialize_with = "crate::store::or_default")]
    pub permission: Permission,
    pub instructions: String,
}

impl Default for Seat {
    fn default() -> Self {
        Self {
            role: "lead".into(),
            agent: AgentKind::CLAUDE_CODE,
            model: "default".into(),
            // The agent's own settings unless the user picks something.
            effort: Effort::Default,
            permission: Permission::Cli,
            instructions: String::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Limits {
    /// Members running at the same time.
    pub max_parallel: u32,
    /// Minutes before a run is stopped.
    pub max_minutes: u32,
}

impl Default for Limits {
    fn default() -> Self {
        Self { max_parallel: 3, max_minutes: 60 }
    }
}

/// How many crew icons and tones the app draws a [`Badge`] from.
pub const BADGE_ICONS: u8 = 12;
pub const BADGE_TONES: u8 = 8;

/// A crew's mark in lists: one of the app's crew icons on one of its tones
/// (indices; the app owns the icons and the colours).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Badge {
    pub icon: u8,
    pub tone: u8,
}

impl Badge {
    /// The badge a crew without a stored one shows: from its id, so it
    /// stays the same between runs.
    pub fn derived(id: &str) -> Badge {
        let h = fnv(id);
        Badge { icon: (h % BADGE_ICONS as u64) as u8, tone: ((h >> 16) % BADGE_TONES as u64) as u8 }
    }

    /// The badge for a new crew: led by its id, never the icon or the tone
    /// of the crew made just before it (`others`' last), and an icon and a
    /// tone no other crew has while one is left.
    pub fn pick(id: &str, others: &[Badge]) -> Badge {
        let start = Badge::derived(id);
        let last = others.last().copied();
        let used = |f: &dyn Fn(&Badge) -> bool| others.iter().filter(|b| f(b)).count();
        let mut best: Option<(usize, Badge)> = None;
        for di in 0..BADGE_ICONS {
            for dt in 0..BADGE_TONES {
                let b = Badge { icon: (start.icon + di) % BADGE_ICONS, tone: (start.tone + dt) % BADGE_TONES };
                if last.is_some_and(|l| l.icon == b.icon || l.tone == b.tone) {
                    continue;
                }
                let score = used(&|o| o.icon == b.icon) * 4 + used(&|o| o.tone == b.tone) + used(&|o| *o == b) * 64;
                if best.is_none_or(|(s, _)| score < s) {
                    best = Some((score, b));
                }
            }
        }
        best.map(|(_, b)| b).unwrap_or(start)
    }

    /// Kept in range whatever the file said.
    pub fn clamped(self) -> Badge {
        Badge { icon: self.icon % BADGE_ICONS, tone: self.tone % BADGE_TONES }
    }
}

/// FNV-1a with a final mix, so ids that differ in one letter spread over
/// every icon and tone.
fn fnv(s: &str) -> u64 {
    let mut h = s.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
    h ^= h >> 33;
    h = h.wrapping_mul(0xff51afd7ed558ccd);
    h ^= h >> 33;
    h = h.wrapping_mul(0xc4ceb9fe1a85ec53);
    h ^ (h >> 33)
}

/// Crews saved before badges existed get one in file order, each unlike
/// the crew before it (the same every time the file is read).
fn fill_badges(all: &mut [Crew]) {
    let mut seen: Vec<Badge> = Vec::with_capacity(all.len());
    for c in all.iter_mut() {
        let b = match c.badge {
            Some(b) => b.clamped(),
            None => Badge::pick(&c.id, &seen),
        };
        c.badge = Some(b);
        seen.push(b);
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct Crew {
    pub id: String,
    pub name: String,
    #[serde(deserialize_with = "crate::store::or_default")]
    pub workplace: Workplace,
    pub leader: Seat,
    pub members: Vec<Seat>,
    pub limits: Limits,
    /// Its icon and colour; none: [`Badge::derived`] from the id. A new
    /// crew gets one in [`upsert`] ([`Badge::pick`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge: Option<Badge>,
}

impl Default for Crew {
    fn default() -> Self {
        Self {
            id: new_id("c"),
            name: String::new(),
            workplace: Workplace::Shared,
            leader: Seat::default(),
            members: vec![],
            limits: Limits::default(),
            badge: None,
        }
    }
}

impl Crew {
    /// The crew's mark: the one chosen or given at creation, else from its id.
    pub fn badge(&self) -> Badge {
        self.badge.unwrap_or_else(|| Badge::derived(&self.id)).clamped()
    }

    /// A seat by role name (case-insensitive), leader included.
    pub fn seat(&self, role: &str) -> Option<&Seat> {
        let role = role.to_ascii_lowercase();
        std::iter::once(&self.leader)
            .chain(self.members.iter())
            .find(|s| s.role.to_ascii_lowercase() == role)
    }

    /// The seat with the member's permission clamped to the leader's.
    pub fn effective(&self, seat: &Seat) -> Seat {
        let mut s = seat.clone();
        s.permission = seat.permission.clamp_to(self.leader.permission);
        s
    }
}

const FILE: &str = "teams.json";

pub fn load(store: &Store) -> Vec<Crew> {
    let mut all: Vec<Crew> = store.read_json(FILE);
    fill_badges(&mut all);
    all
}

pub fn save(store: &Store, crews: &[Crew]) -> Result<()> {
    store.write_json(FILE, &crews)
}

/// Save a crew; a new one without a badge gets its own ([`Badge::pick`]).
pub fn upsert(store: &Store, mut crew: Crew) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<Crew>| match all.iter_mut().find(|c| c.id == crew.id) {
        Some(existing) => *existing = crew,
        None => {
            if crew.badge.is_none() {
                let mut known = all.clone();
                fill_badges(&mut known);
                let others: Vec<Badge> = known.iter().map(Crew::badge).collect();
                crew.badge = Some(Badge::pick(&crew.id, &others));
            }
            all.push(crew)
        }
    })
}

pub fn remove(store: &Store, id: &str) -> Result<()> {
    store.update_json(FILE, |all: &mut Vec<Crew>| all.retain(|c| c.id != id))
}

/// A ready-made crew the user can start from.
pub struct Template {
    pub id: &'static str,
    /// i18n keys: `crewtpl.<id>` and `crewtpl.<id>.desc`.
    pub crew: Crew,
}

fn seat(role: &str, agent: AgentKind, effort: Effort, permission: Permission, instructions: &str) -> Seat {
    Seat { role: role.into(), agent, model: "default".into(), effort, permission, instructions: instructions.into() }
}

/// Built-in crew templates (from the Cosmo demo's team templates).
pub fn templates() -> Vec<Template> {
    use Effort::*;
    use Permission::*;
    const CLAUDE: AgentKind = AgentKind::CLAUDE_CODE;
    const CODEX: AgentKind = AgentKind::CODEX;
    const ANTIGRAVITY: AgentKind = AgentKind::ANTIGRAVITY;
    let lead = |instr: &str| seat("lead", CLAUDE, High, Cli, instr);
    let t = |id: &'static str, name: &str, workplace: Workplace, leader: Seat, members: Vec<Seat>, max_parallel: u32| Template {
        id,
        crew: Crew { name: name.into(), workplace, leader, members, limits: Limits { max_parallel, max_minutes: 60 }, ..Crew::default() },
    };
    vec![
        t(
            "tdd-pair",
            "TDD pair",
            Workplace::Shared,
            lead("Drive test-first: have `tests` write failing tests for each requirement, then `coder` make them pass. Repeat until all acceptance criteria are covered."),
            vec![
                seat("tests", CLAUDE, Medium, Inherit, "Write failing tests that describe the behaviour. Never change production code."),
                seat("coder", CODEX, High, Inherit, "Make the failing tests pass with the simplest code. Never delete or weaken a test."),
            ],
            2,
        ),
        t(
            "coder-reviewer",
            "Coder + reviewer",
            Workplace::Shared,
            lead("Have `coder` implement, then `reviewer` review the diff against the manifest and acceptance criteria. Loop until the reviewer approves."),
            vec![
                seat("coder", CLAUDE, High, Inherit, "Implement the task in small commits."),
                seat("reviewer", CODEX, High, Plan, "Read-only. Review `git diff` against .cosmo/manifest.md and the acceptance criteria. Report [BLOCKER]/[WARN] items with file:line."),
            ],
            1,
        ),
        t(
            "docs-diagrams",
            "Docs + diagrams",
            Workplace::Shared,
            lead("Have `docs` update the documentation and `diagrams` keep .cosmo/diagrams in sync with the code."),
            vec![
                seat("docs", CLAUDE, Medium, Inherit, "Write and update documentation from the code. No code changes."),
                seat("diagrams", CLAUDE, Medium, Inherit, "Follow the cosmo-uml skill; update the diagrams that the change affects."),
            ],
            2,
        ),
        t(
            "security-fix",
            "Security fix",
            Workplace::Shared,
            lead("Have `fixer` fix the vulnerability, then `verifier` try to reproduce and confirm the fix with a test."),
            vec![
                seat("fixer", CLAUDE, High, Inherit, "Fix the root cause, add a regression test, keep the change minimal."),
                seat("verifier", CODEX, High, Plan, "Read-only. Try to reproduce the issue on the fixed code and report whether it is closed."),
            ],
            1,
        ),
        t(
            "full-team",
            "Full software team",
            Workplace::Worktree,
            seat("lead", CLAUDE, Max, Cli, "Run the whole flow: architect → planner → developers in parallel → reviewer, tester, security → refactorer. Integrate and report."),
            vec![
                seat("architect", CLAUDE, High, Inherit, "Design: update .cosmo/diagrams and docs/design. Read code, do not change it."),
                seat("planner", CLAUDE, Medium, Inherit, "Split the work into small tasks for the developers, with acceptance criteria."),
                seat("dev-1", CODEX, High, Inherit, "Implement the tasks given to you."),
                seat("dev-2", CODEX, High, Inherit, "Implement the tasks given to you."),
                seat("dev-3", CLAUDE, High, Inherit, "Implement the tasks given to you."),
                seat("reviewer", CLAUDE, High, Plan, "Read-only review against the manifest and acceptance criteria."),
                seat("tester", ANTIGRAVITY, Medium, Inherit, "Write and run tests; report failures with reproduction steps."),
                seat("security", CLAUDE, High, Plan, "Read-only security review of the diff (injection, secrets, auth, deps)."),
                seat("refactorer", CODEX, Medium, Inherit, "After review, remove duplication and simplify without changing behaviour."),
            ],
            3,
        ),
    ]
}

#[cfg(test)]
mod badge_tests {
    use super::*;

    #[test]
    fn new_crews_do_not_repeat_the_last_badge() {
        let mut made: Vec<Badge> = Vec::new();
        for i in 0..30 {
            let b = Badge::pick(&format!("c-{i}"), &made);
            if let Some(last) = made.last() {
                assert_ne!(b.icon, last.icon, "crew {i} repeats the previous icon");
                assert_ne!(b.tone, last.tone, "crew {i} repeats the previous tone");
            }
            assert!(b.icon < BADGE_ICONS && b.tone < BADGE_TONES);
            made.push(b);
        }
        // While icons are free, each crew gets its own.
        let firsts: std::collections::HashSet<u8> = made.iter().take(BADGE_ICONS as usize).map(|b| b.icon).collect();
        assert_eq!(firsts.len(), BADGE_ICONS as usize);
        // The same id and crews give the same badge.
        assert_eq!(Badge::pick("c-x", &made), Badge::pick("c-x", &made));
    }

    #[test]
    fn upsert_gives_a_new_crew_a_badge_and_keeps_it() {
        let dir = std::env::temp_dir().join(format!("cosmo-crew-badge-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let store = Store::new(&dir);
        let a = Crew { id: "c-a".into(), name: "A".into(), ..Crew::default() };
        let b = Crew { id: "c-b".into(), name: "B".into(), ..Crew::default() };
        upsert(&store, a.clone()).unwrap();
        upsert(&store, b).unwrap();
        let all = load(&store);
        let (ba, bb) = (all[0].badge.unwrap(), all[1].badge.unwrap());
        assert_ne!(ba.icon, bb.icon);
        assert_ne!(ba.tone, bb.tone);
        // Saving it again (renamed) keeps its badge.
        let mut a2 = all[0].clone();
        a2.name = "A2".into();
        upsert(&store, a2).unwrap();
        assert_eq!(load(&store)[0].badge, Some(ba));
        // A crew from an older file has none stored and shows its id's.
        let old: Crew = serde_json::from_str(r#"{"id":"c-old","name":"Old"}"#).unwrap();
        assert_eq!(old.badge(), Badge::derived("c-old"));
        // Older crews read from the file get badges unlike their neighbours.
        let mut olds: Vec<Crew> = (0..5).map(|i| Crew { id: format!("c-demo{i}"), ..Crew::default() }).collect();
        fill_badges(&mut olds);
        for w in olds.windows(2) {
            let (a, b) = (w[0].badge.unwrap(), w[1].badge.unwrap());
            assert!(a.icon != b.icon && a.tone != b.tone);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod template_tests {
    #[test]
    fn templates_have_unique_roles() {
        for t in super::templates() {
            let mut roles: Vec<_> = t.crew.members.iter().map(|m| m.role.clone()).collect();
            roles.push(t.crew.leader.role.clone());
            let n = roles.len();
            roles.sort();
            roles.dedup();
            assert_eq!(n, roles.len(), "{}", t.id);
        }
    }
}

#[cfg(test)]
mod newer_value_tests {
    use super::*;

    /// An effort, permission or workplace from a newer Cosmo reads as the
    /// default: the crew file stays readable, and an unknown permission
    /// grants no more than the agent's own settings.
    #[test]
    fn values_from_a_newer_cosmo_read_as_the_default() {
        let seat: Seat = serde_json::from_str(r#"{"role": "dev", "effort": "ultra", "permission": "yolo"}"#).unwrap();
        assert_eq!((seat.role.as_str(), seat.effort, seat.permission), ("dev", Effort::Default, Permission::Cli));
        let seat: Seat = serde_json::from_str(r#"{"effort": "high", "permission": "plan"}"#).unwrap();
        assert_eq!((seat.effort, seat.permission), (Effort::High, Permission::Plan));
        let crew: Crew = serde_json::from_str(r#"{"name": "c", "workplace": "cloud", "leader": {"effort": "ultra"}}"#).unwrap();
        assert_eq!((crew.name.as_str(), crew.workplace, crew.leader.effort), ("c", Workplace::Shared, Effort::Default));
        let crew: Crew = serde_json::from_str(r#"{"workplace": "worktree"}"#).unwrap();
        assert_eq!(crew.workplace, Workplace::Worktree);
        assert!(serde_json::from_str::<Permission>(r#""yolo""#).is_err(), "typed input is still checked");
    }
}
