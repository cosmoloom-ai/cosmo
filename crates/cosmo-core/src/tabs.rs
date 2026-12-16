//! Tabs and tab groups of a worktree. Everything open (a terminal, an
//! agent session, a file, a diff, a pull request, a web page) is a tab in a group, and
//! the groups are split side by side and stacked like terminal panes
//! ([`crate::panes`], with group ids as the leaves). Pure data, so the rules
//! are tested without a window:
//!
//! - opening something that is already open shows its tab instead of a
//!   second one; a new tab goes right after the group's current tab;
//! - one list remembers the order tabs were used in, for the whole layout:
//!   Ctrl+Tab walks it, and when a group's current tab closes, the group
//!   shows the tab of it used most recently (else the one beside it);
//! - a group left empty goes away unless it is the last, and the group
//!   before it (else after it) gets the focus;
//! - a tab dragged within its group moves there, onto another group joins
//!   it, onto a group's edge opens a new group on that side ([`zone_at`]);
//! - groups can trade places (their sizes stay with the places); next and
//!   previous tab walk the focused group, optionally only one kind of tab.
//!
//! Each worktree keeps its own layout in `.cosmo/runs/tab-layouts.json`
//! under the worktree's key ([`crate::worktree_meta::key`]).

use crate::panes::{Axis, Dir, Pane, Rect};
use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

const FILE: &str = "runs/tab-layouts.json";

/// What a tab shows.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TabKind {
    /// A shell terminal of the workspace (its shell id).
    Terminal { shell: String },
    /// An agent session (its run id).
    Agent { run: String },
    /// A file in the editor, relative to the worktree.
    File { path: String },
    /// A file's changes.
    Diff { path: String },
    /// A pull request.
    Pr { number: u64 },
    /// A web page in the browser pane: the address it shows now (empty: a
    /// new tab waiting for one).
    Browser { url: String },
}

impl TabKind {
    /// The kind next/previous "same type" steps through: terminals, agents,
    /// editor tabs (files and diffs), pull requests.
    pub fn family(&self) -> u8 {
        match self {
            TabKind::Terminal { .. } => 0,
            TabKind::Agent { .. } => 1,
            TabKind::File { .. } | TabKind::Diff { .. } => 2,
            TabKind::Pr { .. } => 3,
            TabKind::Browser { .. } => 4,
        }
    }

    /// An editor tab (closing all editor tabs takes these).
    pub fn is_file(&self) -> bool {
        self.family() == 2
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tab {
    pub id: String,
    pub kind: TabKind,
    /// The name the user gave it; `None`: what it shows names it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TabGroup {
    pub id: String,
    /// Left to right.
    #[serde(default, deserialize_with = "known_tabs")]
    pub tabs: Vec<Tab>,
    /// The tab it shows.
    #[serde(default)]
    pub active: Option<String>,
}

/// A group's tabs as saved, without those this build cannot read (a kind
/// from a newer Cosmo): one such tab must not make every worktree's layout
/// unreadable. [`TabLayout::tidy`] then mends what pointed at them.
fn known_tabs<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Tab>, D::Error> {
    let saved = Vec::<serde_json::Value>::deserialize(d)?;
    Ok(saved.into_iter().filter_map(|t| Tab::deserialize(t).ok()).collect())
}

impl TabGroup {
    fn empty() -> TabGroup {
        TabGroup { id: crate::model::new_id("tg"), tabs: vec![], active: None }
    }

    pub fn index_of(&self, tab: &str) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == tab)
    }

    fn has(&self, tab: &str) -> bool {
        self.index_of(tab).is_some()
    }
}

/// Where a dragged tab lands on a group: the middle moves it into the
/// group, an edge opens a new group on that side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Zone {
    Center,
    Left,
    Right,
    Up,
    Down,
}

/// Share of a group's width (or height) next to each edge that drops on
/// that edge; the rest is the middle.
const EDGE_BAND: f32 = 0.15;

/// The zone of group rectangle `r` under the point (`x`, `y`): the edge
/// whose band the point is in, the nearest one (relative to the group's
/// size) where two bands meet at a corner; otherwise the middle.
pub fn zone_at(r: Rect, x: f32, y: f32) -> Zone {
    let u = if r.w > 0.0 { ((x - r.x) / r.w).clamp(0.0, 1.0) } else { 0.5 };
    let v = if r.h > 0.0 { ((y - r.y) / r.h).clamp(0.0, 1.0) } else { 0.5 };
    let edges = [(u, Zone::Left), (1.0 - u, Zone::Right), (v, Zone::Up), (1.0 - v, Zone::Down)];
    let (distance, zone) = edges.into_iter().fold((f32::INFINITY, Zone::Center), |best, e| if e.0 < best.0 { e } else { best });
    if distance < EDGE_BAND { zone } else { Zone::Center }
}

/// A worktree's tab groups and their arrangement.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TabLayout {
    pub groups: Vec<TabGroup>,
    /// How the groups are arranged; its leaves are group ids.
    pub tree: Pane,
    /// The group that has the keys.
    pub focused: String,
    /// Every tab, the most recently used last.
    #[serde(default)]
    pub recent: Vec<String>,
}

impl Default for TabLayout {
    fn default() -> Self {
        let first = TabGroup::empty();
        TabLayout { tree: Pane::terminal(first.id.clone()), focused: first.id.clone(), groups: vec![first], recent: vec![] }
    }
}

impl TabLayout {
    /// The group ids in reading order (left to right, top to bottom).
    pub fn group_order(&self) -> Vec<String> {
        self.tree.terminals().into_iter().map(String::from).collect()
    }

    pub fn group(&self, id: &str) -> Option<&TabGroup> {
        self.groups.iter().find(|g| g.id == id)
    }

    fn group_mut(&mut self, id: &str) -> Option<&mut TabGroup> {
        self.groups.iter_mut().find(|g| g.id == id)
    }

    /// The group that holds `tab`.
    pub fn group_of(&self, tab: &str) -> Option<&str> {
        self.groups.iter().find(|g| g.has(tab)).map(|g| g.id.as_str())
    }

    pub fn tab(&self, id: &str) -> Option<&Tab> {
        self.groups.iter().flat_map(|g| &g.tabs).find(|t| t.id == id)
    }

    /// Every tab, group after group in reading order.
    pub fn tabs(&self) -> Vec<&Tab> {
        self.group_order().iter().filter_map(|id| self.group(id)).flat_map(|g| &g.tabs).collect()
    }

    /// The tab that shows `kind`, if one does.
    pub fn find(&self, kind: &TabKind) -> Option<&str> {
        self.groups.iter().flat_map(|g| &g.tabs).find(|t| &t.kind == kind).map(|t| t.id.as_str())
    }

    /// The focused group's current tab.
    pub fn active_tab(&self) -> Option<&str> {
        self.group(&self.focused)?.active.as_deref()
    }

    /// `tab` was used just now.
    fn touch(&mut self, tab: &str) {
        self.recent.retain(|t| t != tab);
        self.recent.push(tab.to_string());
    }

    /// The tab group `gid` should show once `removed_at` (its old place)
    /// is gone: the most recently used of its tabs, else the one before
    /// that place, else the one after.
    fn successor(&self, gid: &str, removed_at: usize) -> Option<String> {
        let g = self.group(gid)?;
        let used = self.recent.iter().rev().find(|t| g.has(t)).cloned();
        used.or_else(|| g.tabs.get(removed_at.saturating_sub(1)).or(g.tabs.get(removed_at)).map(|t| t.id.clone()))
    }

    /// Show `kind` in `group` (the focused one when not given), in a new tab
    /// right after the group's current one, unless a tab already shows it:
    /// then that tab comes forward where it is. Returns the tab's id.
    pub fn open(&mut self, kind: TabKind, group: Option<&str>) -> String {
        if let Some(existing) = self.find(&kind).map(String::from) {
            self.activate(&existing);
            return existing;
        }
        self.open_new(kind, group)
    }

    /// Open a new tab of `kind` even when one like it is open (a new
    /// browser tab), after the active tab of `group` (default: the focused
    /// group).
    pub fn open_new(&mut self, kind: TabKind, group: Option<&str>) -> String {
        let gid = match group {
            Some(g) if self.group(g).is_some() => g.to_string(),
            _ => self.focused.clone(),
        };
        let id = crate::model::new_id("tab");
        if let Some(g) = self.group_mut(&gid) {
            let at = g.active.as_deref().and_then(|a| g.index_of(a)).map_or(g.tabs.len(), |i| i + 1);
            g.tabs.insert(at, Tab { id: id.clone(), kind, label: None });
        }
        self.activate(&id);
        id
    }

    /// Show `tab` in its group and give that group the keys.
    pub fn activate(&mut self, tab: &str) -> bool {
        let Some(gid) = self.group_of(tab).map(String::from) else { return false };
        if let Some(g) = self.group_mut(&gid) {
            g.active = Some(tab.to_string());
        }
        self.touch(tab);
        self.focused = gid;
        true
    }

    /// Give group `id` the keys (its current tab counts as used).
    pub fn focus_group(&mut self, id: &str) -> bool {
        let Some(current) = self.group(id).map(|g| g.active.clone()) else { return false };
        match current {
            Some(tab) => self.activate(&tab),
            None => {
                self.focused = id.to_string();
                true
            }
        }
    }

    /// Lift `tab` out of its group, which then shows its successor. Returns
    /// the group and the tab.
    fn take(&mut self, tab: &str) -> Option<(String, Tab)> {
        let gid = self.group_of(tab)?.to_string();
        let g = self.group_mut(&gid)?;
        let at = g.index_of(tab)?;
        let lifted = g.tabs.remove(at);
        let was_current = g.active.as_deref() == Some(tab);
        self.recent.retain(|t| t != tab);
        if was_current {
            let next = self.successor(&gid, at);
            if let Some(g) = self.group_mut(&gid) {
                g.active = next;
            }
        }
        Some((gid, lifted))
    }

    /// Remove group `id` when it is empty and not the only one; the group
    /// before it (else after it) gets the focus if it had it.
    fn drop_if_empty(&mut self, id: &str) {
        let empty = self.group(id).is_some_and(|g| g.tabs.is_empty());
        if !empty || self.groups.len() < 2 {
            return;
        }
        let order = self.group_order();
        let heir = order.iter().position(|g| g == id).and_then(|i| if i > 0 { order.get(i - 1) } else { order.get(i + 1) }).cloned();
        if !self.tree.remove(id) {
            return;
        }
        self.groups.retain(|g| g.id != id);
        if self.focused == id
            && let Some(heir) = heir
        {
            self.focus_group(&heir);
        }
    }

    /// Close `tab` (ending what it showed is the caller's part).
    pub fn close(&mut self, tab: &str) -> bool {
        let Some((gid, _)) = self.take(tab) else { return false };
        let next = self.group(&gid).and_then(|g| g.active.clone());
        if let Some(next) = next
            && self.focused == gid
        {
            self.activate(&next);
        }
        self.drop_if_empty(&gid);
        true
    }

    /// A new empty group beside `group` (`before`: left of it or above it),
    /// focused. Returns its id.
    pub fn split(&mut self, group: &str, axis: Axis, before: bool) -> Option<String> {
        self.group(group)?;
        let fresh = TabGroup::empty();
        let id = fresh.id.clone();
        if !self.tree.split(group, axis, &id) {
            return None;
        }
        if before {
            self.tree.swap(group, &id);
        }
        self.groups.push(fresh);
        self.focused = id.clone();
        Some(id)
    }

    /// Move `tab` into group `to` at `index` (the end when not given),
    /// where it becomes the current tab; within its own group this reorders
    /// it. A group it leaves empty goes.
    pub fn move_tab(&mut self, tab: &str, to: &str, index: Option<usize>) -> bool {
        if self.group(to).is_none() {
            return false;
        }
        let Some(from) = self.group_of(tab).map(String::from) else { return false };
        let old_at = self.group(&from).and_then(|g| g.index_of(tab));
        let Some((_, lifted)) = self.take(tab) else { return false };
        let Some(g) = self.group_mut(to) else { return false };
        let mut at = index.unwrap_or(g.tabs.len());
        // Within one group, places after the old one counted the tab itself.
        if from == to
            && index.is_some()
            && old_at.is_some_and(|old| at > old)
        {
            at -= 1;
        }
        g.tabs.insert(at.min(g.tabs.len()), lifted);
        self.activate(tab);
        if from != to {
            self.drop_if_empty(&from);
        }
        true
    }

    /// Drop `tab` on `zone` of group `target`: in the middle it joins the
    /// group, on an edge a new group on that side takes it. Returns the
    /// group it ends in; `None` when nothing changes (a group's only tab
    /// dropped on that same group).
    pub fn drop_tab(&mut self, tab: &str, target: &str, zone: Zone) -> Option<String> {
        let from = self.group_of(tab)?.to_string();
        self.group(target)?;
        let (axis, before) = match zone {
            Zone::Center if from == target => return None,
            Zone::Center => {
                self.move_tab(tab, target, None);
                return Some(target.to_string());
            }
            Zone::Left => (Axis::Row, true),
            Zone::Right => (Axis::Row, false),
            Zone::Up => (Axis::Column, true),
            Zone::Down => (Axis::Column, false),
        };
        let alone = self.group(&from).is_some_and(|g| g.tabs.len() == 1);
        if from == target && alone {
            return None;
        }
        let fresh = self.split(target, axis, before)?;
        self.move_tab(tab, &fresh, None);
        Some(fresh)
    }

    /// Two groups trade places; the sizes stay with the places.
    pub fn swap_groups(&mut self, a: &str, b: &str) -> bool {
        self.tree.swap(a, b)
    }

    /// The group beside the focused one that way.
    pub fn neighbor(&self, dir: Dir) -> Option<String> {
        self.tree.neighbor(&self.focused, dir)
    }

    /// The tab after (`forward`) or before the current one in the focused
    /// group, wrapping around; `same_type`: only tabs of its kind.
    pub fn cycle(&self, forward: bool, same_type: bool) -> Option<String> {
        let g = self.group(&self.focused)?;
        let current = g.tabs.iter().find(|t| Some(t.id.as_str()) == g.active.as_deref())?;
        let ring: Vec<&Tab> = g.tabs.iter().filter(|t| !same_type || t.kind.family() == current.kind.family()).collect();
        let n = ring.len();
        if n < 2 {
            return None;
        }
        let i = ring.iter().position(|t| t.id == current.id)?;
        let step = if forward { 1 } else { n - 1 };
        Some(ring[(i + step) % n].id.clone())
    }

    /// Every tab, the most recently used first, then those never used in
    /// reading order (the Ctrl+Tab list).
    pub fn recent_tabs(&self) -> Vec<String> {
        let mut seen = HashSet::new();
        let used = self.recent.iter().rev().filter(|t| self.tab(t).is_some()).map(String::as_str);
        let rest = self.tabs().into_iter().map(|t| t.id.as_str());
        used.chain(rest).filter(|t| seen.insert(*t)).map(String::from).collect()
    }

    /// Close every tab whose content `keep` turns down (its terminal or
    /// session ended). Returns how many closed.
    pub fn retain(&mut self, keep: impl Fn(&TabKind) -> bool) -> usize {
        let doomed: Vec<String> = self.groups.iter().flat_map(|g| &g.tabs).filter(|t| !keep(&t.kind)).map(|t| t.id.clone()).collect();
        doomed.iter().filter(|t| self.close(t)).count()
    }

    /// Name `tab`; a blank name or `None` takes the name away.
    pub fn rename(&mut self, tab: &str, label: Option<&str>) -> bool {
        let Some(t) = self.groups.iter_mut().flat_map(|g| g.tabs.iter_mut()).find(|t| t.id == tab) else { return false };
        t.label = label.map(str::trim).filter(|l| !l.is_empty()).map(String::from);
        true
    }

    /// A browser tab moved on to `url` (kept, so the tab opens there next
    /// time). Another tab already showing `url` stays apart: this one is
    /// not closed in its favour.
    pub fn set_url(&mut self, tab: &str, url: &str) -> bool {
        let Some(t) = self.groups.iter_mut().flat_map(|g| g.tabs.iter_mut()).find(|t| t.id == tab) else { return false };
        match &mut t.kind {
            TabKind::Browser { url: u } if u != url => {
                *u = url.to_string();
                true
            }
            _ => false,
        }
    }

    /// Make a layout read from disk consistent: each tab in one group,
    /// groups and the tree naming the same ids, current tabs, the used list
    /// and the focus pointing at things that exist.
    pub fn tidy(&mut self) {
        let mut tab_ids = HashSet::new();
        for g in &mut self.groups {
            g.tabs.retain(|t| tab_ids.insert(t.id.clone()));
        }
        let leaves = self.group_order();
        let mut group_ids = HashSet::new();
        self.groups.retain(|g| leaves.contains(&g.id) && group_ids.insert(g.id.clone()));
        for leaf in leaves.iter().filter(|l| !group_ids.contains(*l)) {
            if !self.tree.remove(leaf) {
                // The only leaf names no group: nothing of the tree is left.
                self.groups.clear();
            }
        }
        if self.groups.is_empty() || self.tree.terminals().is_empty() {
            *self = TabLayout::default();
            return;
        }
        // Each tab once, at its latest use, and only tabs that are still there.
        let live: HashSet<&str> = self.groups.iter().flat_map(|g| &g.tabs).map(|t| t.id.as_str()).collect();
        let mut seen = HashSet::new();
        let mut used: Vec<String> = self.recent.iter().rev().filter(|t| live.contains(t.as_str()) && seen.insert(t.as_str())).cloned().collect();
        used.reverse();
        self.recent = used;
        for i in 0..self.groups.len() {
            let g = &self.groups[i];
            let current_ok = g.active.as_deref().is_some_and(|a| g.has(a));
            if !current_ok {
                let pick = self.recent.iter().rev().find(|t| g.has(t)).cloned().or_else(|| g.tabs.first().map(|t| t.id.clone()));
                self.groups[i].active = pick;
            }
        }
        if self.group(&self.focused).is_none() {
            self.focused = self.group_order().into_iter().next().unwrap_or_default();
        }
        self.tree.weight = 1.0;
    }
}

/// Worktree `folder`'s saved layout (a fresh one when there is none).
pub fn load(store: &Store, folder: &Path) -> TabLayout {
    let mut all: BTreeMap<String, TabLayout> = store.read_json(FILE);
    let mut layout = all.remove(&crate::worktree_meta::key(folder)).unwrap_or_default();
    layout.tidy();
    layout
}

/// Keep worktree `folder`'s layout.
pub fn save(store: &Store, folder: &Path, layout: &TabLayout) {
    let _ = std::fs::create_dir_all(store.runs_dir());
    let key = crate::worktree_meta::key(folder);
    let _ = store.update_json(FILE, |all: &mut BTreeMap<String, TabLayout>| {
        all.insert(key, layout.clone());
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::panes::Node;

    fn term(s: &str) -> TabKind {
        TabKind::Terminal { shell: s.into() }
    }

    fn file(p: &str) -> TabKind {
        TabKind::File { path: p.into() }
    }

    fn kinds(l: &TabLayout, g: &str) -> Vec<TabKind> {
        l.group(g).unwrap().tabs.iter().map(|t| t.kind.clone()).collect()
    }

    #[test]
    fn opening_is_once_and_closing_goes_back() {
        let mut l = TabLayout::default();
        let g = l.focused.clone();
        let a = l.open(term("a"), None);
        let b = l.open(file("x.rs"), None);
        l.activate(&a);
        let c = l.open(TabKind::Agent { run: "r".into() }, None);
        assert_eq!(kinds(&l, &g), [term("a"), TabKind::Agent { run: "r".into() }, file("x.rs")], "right after the current tab");
        assert_eq!(l.open(file("x.rs"), None), b, "shown again, not opened twice");
        assert_eq!(l.active_tab(), Some(b.as_str()));
        assert!(l.close(&b));
        assert_eq!(l.active_tab(), Some(c.as_str()), "the tab used before it");
        assert!(l.close(&c));
        assert_eq!(l.active_tab(), Some(a.as_str()));
        assert!(l.close(&a));
        assert_eq!(l.active_tab(), None);
        assert_eq!(l.groups.len(), 1, "the last group stays");
        assert!(!l.close("tab-none"));
        assert!(l.recent.is_empty());
    }

    #[test]
    fn a_closed_tab_never_used_falls_back_to_its_neighbour() {
        let mut l = TabLayout::default();
        let a = l.open(term("a"), None);
        let b = l.open(term("b"), None);
        let c = l.open(term("c"), None);
        l.recent.clear();
        l.activate(&b);
        l.recent.clear();
        assert!(l.close(&b));
        assert_eq!(l.active_tab(), Some(a.as_str()), "the one before it");
        l.activate(&a);
        l.recent.clear();
        assert!(l.close(&a));
        assert_eq!(l.active_tab(), Some(c.as_str()), "the first tab: the one after it");
    }

    #[test]
    fn dragging_splits_moves_and_empties() {
        let mut l = TabLayout::default();
        let g1 = l.focused.clone();
        let a = l.open(term("a"), None);
        let b = l.open(term("b"), None);
        let g2 = l.drop_tab(&b, &g1, Zone::Right).unwrap();
        assert_eq!(l.group_order(), [g1.clone(), g2.clone()]);
        assert_eq!(kinds(&l, &g2), [term("b")]);
        assert_eq!(l.focused, g2);
        assert_eq!(l.drop_tab(&b, &g2, Zone::Down), None, "a group's only tab on its own edge");
        assert_eq!(l.drop_tab(&b, &g2, Zone::Center), None);
        let g3 = l.drop_tab(&a, &g2, Zone::Up).unwrap();
        assert_eq!(l.group_order(), [g3.clone(), g2.clone()]);
        assert!(l.group(&g1).is_none(), "the emptied group went");
        assert!(matches!(l.tree.node, Node::Split { axis: Axis::Column, .. }));
        assert_eq!(l.drop_tab(&a, &g2, Zone::Center), Some(g2.clone()));
        assert_eq!(l.groups.len(), 1);
        assert_eq!(kinds(&l, &g2), [term("b"), term("a")]);
        assert!(l.move_tab(&a, &g2, Some(0)));
        assert_eq!(kinds(&l, &g2), [term("a"), term("b")]);
        assert!(l.move_tab(&a, &g2, Some(2)));
        assert_eq!(kinds(&l, &g2), [term("b"), term("a")]);
        assert!(!l.move_tab(&a, "tg-none", None));
        let g4 = l.split(&g2, Axis::Row, false).unwrap();
        assert_eq!(l.focused, g4);
        assert!(l.group(&g4).unwrap().tabs.is_empty(), "an empty split stays until a tab leaves it");
        let g5 = l.split(&g4, Axis::Row, true).unwrap();
        assert_eq!(l.group_order(), [g2.clone(), g5.clone(), g4.clone()], "`before` puts it on the left");
    }

    #[test]
    fn an_emptied_group_hands_the_focus_on() {
        let mut l = TabLayout::default();
        let g1 = l.focused.clone();
        l.open(term("a"), None);
        let g2 = l.split(&g1, Axis::Row, false).unwrap();
        let b = l.open(term("b"), Some(&g2));
        let g3 = l.split(&g2, Axis::Column, false).unwrap();
        let c = l.open(term("c"), None);
        assert_eq!(l.group_of(&c), Some(g3.as_str()));
        assert!(l.close(&c));
        assert!(l.group(&g3).is_none());
        assert_eq!(l.focused, g2, "the group before it");
        assert_eq!(l.active_tab(), Some(b.as_str()));
        assert!(l.swap_groups(&g1, &g2));
        assert_eq!(l.group_order(), [g2.clone(), g1.clone()]);
        assert_eq!(l.neighbor(Dir::Right).as_deref(), Some(g1.as_str()));
        assert!(l.focus_group(&g1) && l.focused == g1);
        assert!(!l.focus_group("tg-none"));
    }

    #[test]
    fn cycling_recent_order_retain_and_names() {
        let mut l = TabLayout::default();
        let a = l.open(term("a"), None);
        let x = l.open(file("x"), None);
        let b = l.open(term("b"), None);
        let y = l.open(TabKind::Diff { path: "y".into() }, None);
        l.activate(&a);
        assert_eq!(l.cycle(true, false).as_deref(), Some(x.as_str()));
        assert_eq!(l.cycle(true, true).as_deref(), Some(b.as_str()), "terminals only");
        assert_eq!(l.cycle(false, false).as_deref(), Some(y.as_str()), "wraps around");
        l.activate(&x);
        assert_eq!(l.cycle(true, true).as_deref(), Some(y.as_str()), "a diff is an editor tab");
        assert_eq!(l.recent_tabs(), [x.clone(), a.clone(), y.clone(), b.clone()]);
        assert_eq!(l.retain(|k| *k != term("b")), 1);
        assert_eq!(l.retain(|k| !k.is_file()), 2);
        assert_eq!(l.tabs().len(), 1);
        assert_eq!(l.active_tab(), Some(a.as_str()));
        assert_eq!(l.cycle(true, false), None, "one tab: nowhere to go");
        assert!(l.rename(&a, Some("  build ")));
        assert_eq!(l.tab(&a).unwrap().label.as_deref(), Some("build"));
        assert!(l.rename(&a, Some(" ")));
        assert_eq!(l.tab(&a).unwrap().label, None);
        assert!(!l.rename("tab-none", None));
    }

    #[test]
    fn drop_zones_split_the_pane() {
        let r = Rect { x: 100.0, y: 0.0, w: 300.0, h: 200.0 };
        assert_eq!(zone_at(r, 250.0, 100.0), Zone::Center);
        assert_eq!(zone_at(r, 105.0, 100.0), Zone::Left);
        assert_eq!(zone_at(r, 395.0, 100.0), Zone::Right);
        assert_eq!(zone_at(r, 250.0, 5.0), Zone::Up);
        assert_eq!(zone_at(r, 250.0, 195.0), Zone::Down);
        assert_eq!(zone_at(r, 150.0, 5.0), Zone::Up, "in a corner the nearer edge wins");
        assert_eq!(zone_at(r, 103.0, 12.0), Zone::Left);
        assert_eq!(zone_at(r, 150.0, 100.0), Zone::Center, "past the band");
        assert_eq!(zone_at(Rect { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }, 0.0, 0.0), Zone::Center);
    }

    #[test]
    fn layouts_are_kept_per_worktree_and_come_back_whole() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-tabs"));
        let store = Store::new(&root);
        let (main, wt) = (root.clone(), root.join("wt"));
        let mut l = TabLayout::default();
        let g1 = l.focused.clone();
        let a = l.open(term("a"), None);
        l.open(file("src/main.rs"), None);
        l.drop_tab(&a, &g1, Zone::Down).unwrap();
        l.tree.resize(&[], 0, 0.2);
        save(&store, &main, &l);
        let mut other = TabLayout::default();
        other.open(TabKind::Pr { number: 7 }, None);
        save(&store, &wt, &other);
        assert_eq!(load(&store, &main), l);
        assert_eq!(load(&store, &wt), other);
        assert_eq!(load(&store, &root.join("nowhere")).tabs().len(), 0);

        let mut broken = l.clone();
        let twin = broken.groups[0].tabs[0].clone();
        broken.groups[1].tabs.push(twin);
        broken.groups.remove(0);
        broken.focused = "tg-gone".into();
        broken.recent.push("tab-gone".into());
        broken.tidy();
        assert_eq!(broken.groups.len(), 1);
        assert_eq!(broken.group_order(), [broken.groups[0].id.clone()]);
        assert_eq!(broken.focused, broken.groups[0].id);
        assert!(broken.groups[0].active.is_some());
        assert!(!broken.recent.contains(&"tab-gone".to_string()));

        // A browser tab keeps the page it moved on to.
        let mut web = TabLayout::default();
        let tab = web.open(TabKind::Browser { url: "http://localhost:3000".into() }, None);
        assert!(web.set_url(&tab, "http://localhost:3000/login"));
        assert!(!web.set_url(&tab, "http://localhost:3000/login"), "the same address changes nothing");
        save(&store, &main, &web);
        assert_eq!(load(&store, &main).tab(&tab).map(|t| t.kind.clone()), Some(TabKind::Browser { url: "http://localhost:3000/login".into() }));
        assert_eq!(web.find(&TabKind::Browser { url: "http://localhost:3000/login".into() }), Some(tab.as_str()));
        let mut file = TabLayout::default();
        let f = file.open(TabKind::File { path: "a.rs".into() }, None);
        assert!(!file.set_url(&f, "https://example.com"), "only a browser tab has an address");
        // A new tab opens even beside one like it; `open` finds that one.
        let blank = TabKind::Browser { url: String::new() };
        let a = web.open_new(blank.clone(), None);
        let b = web.open_new(blank.clone(), None);
        assert_ne!(a, b);
        assert_eq!(web.open(blank, None), a, "open goes to the first");

        // A layout saved with per-group lists of used tabs still reads.
        let older = r#"{"groups": [{"id": "g", "tabs": [{"id": "t", "kind": {"type": "pr", "number": 3}}], "active": null, "recent": ["t"]}],
                        "tree": {"weight": 1.0, "node": {"terminal": "g"}}, "focused": "g"}"#;
        let mut read: TabLayout = serde_json::from_str(older).unwrap();
        read.tidy();
        assert_eq!(read.active_tab(), Some("t"));

        // A tab of a kind from a newer Cosmo is left out, not the layout.
        let newer = r#"{"groups": [{"id": "g", "tabs": [{"id": "t", "kind": {"type": "pr", "number": 3}}, {"id": "h", "kind": {"type": "hologram", "scene": "x"}}], "active": "h"}],
                        "tree": {"weight": 1.0, "node": {"terminal": "g"}}, "focused": "g", "recent": ["t", "h"]}"#;
        let mut read: TabLayout = serde_json::from_str(newer).unwrap();
        read.tidy();
        assert_eq!(read.groups[0].tabs.len(), 1);
        assert_eq!(read.active_tab(), Some("t"));
        assert_eq!(read.recent, ["t"]);
        std::fs::remove_dir_all(&root).ok();
    }
}
