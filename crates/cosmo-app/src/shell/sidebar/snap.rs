//! The `sidebar` topic: the whole tree, ready to draw (names, badges,
//! status, chips), built from the app state and the sidebar's caches each
//! time either changes. The script lays it out; nothing here is drawn.

use super::{Node, ShellRow, Sidebar, WsRow};
use crate::shell::side_prefs::{self, AgentSort, CardStyle};
use crate::state::{Place, ProjectView};
use crate::ui::{Status, t};
use cosmo_core::git::same_path;
use cosmo_core::model::ago;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::worktree_create::{self as wtc, JobState};
use cosmo_core::worktree_meta;
use cosmo_core::worktrees::{self, WorktreeInfo};
use gpui_kit::App;
use serde::Serialize;
use std::path::{Path, PathBuf};

/// How an agent stands, by the kit's `statusDot` names.
fn status(s: Status) -> &'static str {
    match s {
        Status::Working => "working",
        Status::Waiting => "waiting",
        Status::Done => "done",
        Status::Unseen => "unseen",
        Status::Idle => "idle",
        Status::Error => "error",
    }
}

#[derive(Serialize, PartialEq)]
pub(super) struct Snap {
    mac: bool,
    /// Which navigation item is on (`agents`, `project`, `code`, `tabs`, `git`).
    nav: &'static str,
    filtering: bool,
    /// Hide toggles that are on (the filter menu's count and checks).
    hide: Vec<String>,
    hide_all: Vec<&'static str>,
    agent_sort: &'static str,
    symbols: bool,
    card_style: &'static str,
    all_folded: bool,
    /// The delete keys of the worktree menu ("Ctrl Shift ⌫").
    del_keys: String,
    workspaces: Vec<Ws>,
    /// The badge colours to pick from, and the worktree setup policies.
    badge_colors: Vec<&'static str>,
    setup_policies: Vec<&'static str>,
    rename: Option<Rename>,
    kept: Option<Kept>,
    externals: Option<Externals>,
    links: Option<Links>,
    /// The setup guide's steps (done or not) until all are done.
    guide: Option<Vec<bool>>,
}

#[derive(Serialize, PartialEq)]
struct Rename {
    target: String,
    /// The field: key `rename-<n>`, its text (set again when `set` moves),
    /// the keyboard back to it when `focus` moves.
    n: u64,
    text: String,
    set: u64,
    focus: u64,
    /// `:shortcode` suggestions for what is being typed: (code, emoji).
    suggestions: Vec<(String, String)>,
}

#[derive(Serialize, PartialEq)]
struct Kept {
    branches: Vec<String>,
    open: bool,
}

#[derive(Serialize, PartialEq)]
struct Externals {
    root: PathBuf,
    items: Vec<External>,
}

#[derive(Serialize, PartialEq)]
struct External {
    label: String,
    path: PathBuf,
    shown: bool,
}

#[derive(Serialize, PartialEq)]
struct Links {
    root: PathBuf,
    path: PathBuf,
    /// The URL field's text, set again when `set` moves (cleared after an add).
    text: String,
    set: u64,
    items: Vec<Link>,
}

#[derive(Serialize, PartialEq)]
struct Link {
    key: String,
    url: String,
    review: bool,
}

/// A repository's icon before its name.
#[derive(Serialize, PartialEq, Default)]
struct Badge {
    emoji: Option<String>,
    /// A logo file found in the repository.
    logo: Option<PathBuf>,
    /// The badge colour (`#rrggbb`): tints the tile, or fills it behind the initial.
    color: Option<String>,
    initial: String,
}

#[derive(Serialize, PartialEq)]
struct Ws {
    root: PathBuf,
    name: String,
    git: bool,
    active: bool,
    /// The main checkout's branch.
    branch: String,
    /// Sessions waiting for the user.
    needs: usize,
    /// The most urgent status in it.
    agg: Option<&'static str>,
    folded: bool,
    fold_key: String,
    badge: Option<Badge>,
    /// The machine it is on (SSH or WSL), when not this computer.
    machine: Option<String>,
    /// Worktrees can be made: a repository, or a folder inside one.
    can_worktree: bool,
    icon: String,
    color: Option<String>,
    setup: &'static str,
    jobs: Vec<JobRow>,
    /// Agents and terminals straight under it (not a repository, or still loading).
    runs: Vec<Run>,
    shells: Vec<Shell>,
    nodes: Vec<Wt>,
    hidden: usize,
}

#[derive(Serialize, PartialEq)]
struct JobRow {
    id: u64,
    name: String,
    step: String,
    error: Option<String>,
}

#[derive(Serialize, PartialEq)]
struct Wt {
    key: String,
    path: PathBuf,
    fold_key: String,
    kids_key: String,
    depth: usize,
    name: String,
    /// The branch, when the name is another.
    branch: Option<String>,
    is_main: bool,
    unread: bool,
    pinned: bool,
    muted: bool,
    /// The pull request number on the line (Minimal cards).
    pr: Option<u64>,
    /// Failing checks on the line (Minimal cards).
    failed: usize,
    kids: usize,
    kids_folded: bool,
    /// Descendants a delete with children takes (the menu's count).
    desc: usize,
    dirty: bool,
    ahead_behind: String,
    agg: Option<&'static str>,
    folded: bool,
    /// The second line of a PR focused card.
    lane: Option<Lane>,
    status: Option<String>,
    has_parent: bool,
    /// Shown by hand though Cosmo did not make it (Hide worktree).
    external: bool,
    runs: Vec<Run>,
    shells: Vec<Shell>,
}

#[derive(Serialize, PartialEq)]
struct Lane {
    status: Option<StatusChip>,
    pr: Option<PrChip>,
    pr_only: Option<u64>,
    links: Vec<(String, String)>,
    comment: String,
}

#[derive(Serialize, PartialEq)]
struct StatusChip {
    id: String,
    label: String,
    /// A palette colour name.
    tone: &'static str,
}

#[derive(Serialize, PartialEq)]
struct PrChip {
    number: u64,
    url: String,
    draft: bool,
    review: Option<(String, &'static str)>,
    failed: usize,
    pending: usize,
}

#[derive(Serialize, PartialEq)]
struct Run {
    id: String,
    name: String,
    status: &'static str,
    agent: String,
    crew: Option<String>,
    ago: String,
    pinned: bool,
    selected: bool,
    live: bool,
    /// A crew member under its leader.
    member: bool,
}

#[derive(Serialize, PartialEq)]
struct Shell {
    id: String,
    name: String,
    failed: bool,
    /// A hand-started agent: (its name, status).
    agent: Option<(String, &'static str)>,
    selected: bool,
}

pub(super) fn chip_tone(id: &str) -> &'static str {
    match id {
        "todo" => "fg3",
        "in-progress" => "st_run",
        "in-review" => "st_wait",
        "completed" => "st_done",
        _ => "fg2",
    }
}

impl Sidebar {
    pub(super) fn snapshot(&self, cx: &App) -> Snap {
        let s = self.state.read(cx);
        let prefs = self.prefs(cx);
        let place = s.place;
        let nav = match place {
            Place::Hub(_) => "agents",
            Place::Project(ProjectView::Code) => "code",
            Place::Project(_) => "project",
            Place::Git(_) => "git",
            Place::Tabs => "tabs",
            _ => "",
        };
        let rows = self.ws_rows(cx);
        let query = self.query();
        let mut shown = vec![];
        let workspaces: Vec<Ws> = rows.iter().map(|w| self.ws_snap(w, !query.is_empty(), &mut shown, cx)).collect();
        *self.shown.borrow_mut() = shown;
        let all_folded = rows.iter().all(|w| self.folded.contains(&w.root.display().to_string()));
        let rename = self.rename.as_ref().map(|r| {
            let suggestions = wtc::typing_shortcode(&r.text).map(|q| wtc::shortcode_matches(q, 6)).unwrap_or_default();
            Rename {
                target: r.target.key(),
                n: r.n,
                text: r.text.clone(),
                set: r.set,
                focus: r.focus,
                suggestions: suggestions.into_iter().map(|(c, e)| (c.to_string(), e.to_string())).collect(),
            }
        });
        Snap {
            mac: cfg!(target_os = "macos"),
            nav,
            filtering: self.filtering,
            hide: prefs.hide.clone(),
            hide_all: side_prefs::HIDE_ALL.to_vec(),
            agent_sort: if prefs.agent_sort == AgentSort::Priority { "priority" } else { "spaces" },
            symbols: prefs.status_symbols,
            card_style: if prefs.card_style == CardStyle::Minimal { "minimal" } else { "pr_focused" },
            all_folded,
            del_keys: format!("{} Shift \u{232b}", crate::keymap::modifier()),
            workspaces,
            badge_colors: side_prefs::BADGE_COLORS.to_vec(),
            setup_policies: cosmo_core::worktree_meta::SetupPolicy::ALL.iter().map(|p| p.id()).collect(),
            rename,
            kept: self.kept.as_ref().map(|k| Kept { branches: k.branches.clone(), open: k.open }),
            externals: self.externals.as_ref().map(|r| self.externals_snap(r, cx)),
            links: self.links.as_ref().map(|l| Links {
                root: l.root.clone(),
                path: l.wt.clone(),
                text: l.text.clone(),
                set: l.set,
                items: self
                    .refs
                    .get(&l.root)
                    .and_then(|m| m.get(&worktree_meta::key(&l.wt)))
                    .map(|l| l.iter().map(|r| Link { key: r.key.clone(), url: r.url.clone(), review: r.group == cosmo_core::work_items::Group::Review }).collect())
                    .unwrap_or_default(),
            }),
            guide: self.guide(cx),
        }
    }

    /// Setup guide (the first steps' progress) until all are done.
    fn guide(&self, cx: &App) -> Option<Vec<bool>> {
        use cosmo_core::providers::{AgentKind, detect};
        let s = self.state.read(cx);
        let wts = self.caches.values().any(|w| w.cache.get().iter().any(|x| !x.is_main && !x.prunable));
        let steps = vec![AgentKind::all().any(|k| detect::installed(k) == Some(true)), s.ws.is_some(), wts, s.open_list().iter().any(|w| !w.runs.is_empty()), self.cli_ok];
        (!steps.iter().all(|d| *d)).then_some(steps)
    }

    /// Other worktrees: worktrees of this repository Cosmo did not create.
    fn externals_snap(&self, root: &Path, cx: &App) -> Externals {
        let file = self.meta_of(root);
        let base = worktrees::repo_dir(&self.state.read(cx).config.worktree_base(), root);
        let items = self
            .worktrees(root)
            .iter()
            .filter(|w| !w.is_main)
            .filter_map(|wt| {
                let m = file.get(&wt.path);
                if m.origin.is_some() && m.shown != Some(false) {
                    return None;
                }
                if m.shown.is_none() && cosmo_core::git::inside(&wt.path, &base) {
                    return None;
                }
                Some(External { label: wt.branch.clone().unwrap_or_else(|| wt.head.chars().take(7).collect()), path: wt.path.clone(), shown: m.shown == Some(true) })
            })
            .collect();
        Externals { root: root.to_path_buf(), items }
    }

    /// Repository icon: its emoji, else the logo file found in it, else
    /// (with a badge colour) its initial.
    fn badge(&self, w: &WsRow, cx: &App) -> Option<Badge> {
        let prefs = self.prefs(cx);
        let k = w.root.display().to_string();
        let color = prefs.ws_colors.get(&k).and_then(|c| side_prefs::parse_hex(c)).map(|c| format!("#{c:06x}"));
        let emoji = prefs.ws_icons.get(&k).cloned();
        let logo = self.logos.borrow_mut().entry(w.root.clone()).or_insert_with(|| side_prefs::find_logo(&w.root)).clone();
        if emoji.is_none() && logo.is_none() && color.is_none() {
            return None;
        }
        let initial: String = w.name.chars().next().map(|c| c.to_uppercase().collect()).unwrap_or_default();
        Some(Badge { logo: logo.filter(|_| emoji.is_none()), emoji, color, initial })
    }

    fn ws_snap(&self, w: &WsRow, querying: bool, shown: &mut Vec<(PathBuf, String)>, cx: &App) -> Ws {
        let prefs = self.prefs(cx);
        let fold_key = w.root.display().to_string();
        let folded = self.folded.contains(&fold_key) && !querying;
        let agg = w.runs.iter().map(Status::of_run).chain(w.shells.iter().filter_map(|t| t.agent.as_ref().map(|a| a.2))).max_by_key(|s| s.urgency());
        let jobs = wtc::jobs()
            .iter()
            .filter(|j| same_path(&j.req.root, &w.root) && !matches!(j.state, JobState::Done | JobState::Cancelled))
            .map(|job| JobRow {
                id: job.id,
                name: if job.branch.is_empty() { job.req.name.clone() } else { job.branch.clone() },
                step: match job.step.as_str() {
                    "fetch" => t("side.job_fetch"),
                    "checkout" => t("side.job_checkout"),
                    "copy" => t("side.job_copy"),
                    "cancelling" => t("side.job_cancelling"),
                    _ => t("side.job_start"),
                },
                error: match &job.state {
                    JobState::Failed(e) => Some(e.clone()),
                    _ => None,
                },
            })
            .collect();
        let all = if w.git { self.worktrees(&w.root) } else { vec![] };
        let (mut runs, mut shells, mut nodes, mut hidden) = (vec![], vec![], vec![], 0);
        if all.is_empty() {
            // Not a git repo (or still loading): agents straight under the folder.
            let mine: Vec<&RunInfo> = w.runs.iter().collect();
            runs = self.runs(w, &mine, !folded, shown, cx);
            shells = w.shells.iter().map(|sh| self.shell(w, sh, cx)).collect();
        } else {
            let (list, hid) = self.nodes(w, cx);
            hidden = hid.len();
            let owns = |wt: &WorktreeInfo, r: &RunInfo| same_path(&r.cwd, &wt.path) || (!wt.is_main && r.branch.is_some() && r.branch == wt.branch);
            for node in &list {
                let wt = &node.wt;
                let mine: Vec<&RunInfo> = w.runs.iter().filter(|r| owns(wt, r) || (wt.is_main && !all.iter().any(|x| owns(x, r)))).collect();
                let terms: Vec<&ShellRow> = w.shells.iter().filter(|t| same_path(&t.cwd, &wt.path) || (wt.is_main && !all.iter().any(|x| same_path(&t.cwd, &x.path)))).collect();
                nodes.push(self.wt_snap(w, node, &mine, &terms, !folded, shown, cx));
            }
        }
        let k = w.root.display().to_string();
        Ws {
            root: w.root.clone(),
            name: w.name.clone(),
            git: w.git,
            active: w.active,
            branch: self.main_branch(&w.root).unwrap_or_default(),
            needs: w.runs.iter().filter(|r| r.state.needs_you()).count(),
            agg: agg.map(status),
            folded,
            fold_key,
            badge: self.badge(w, cx),
            machine: cosmo_core::remote::badge_of(&w.root),
            can_worktree: w.git || crate::app::repo_above(&w.root).is_some(),
            icon: prefs.ws_icons.get(&k).cloned().unwrap_or_default(),
            color: prefs.ws_colors.get(&k).cloned(),
            setup: self.meta_of(&w.root).setup.id(),
            jobs,
            runs,
            shells,
            nodes,
            hidden,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn wt_snap(&self, w: &WsRow, node: &Node, runs: &[&RunInfo], shells: &[&ShellRow], visible: bool, shown: &mut Vec<(PathBuf, String)>, cx: &App) -> Wt {
        let wt = &node.wt;
        let m = &node.meta;
        let key = wt.path.to_string_lossy().to_string();
        let fold_key = format!("{}|{key}", w.root.display());
        let folded = self.folded.contains(&fold_key);
        let kids_key = format!("kids|{}|{}", w.root.display(), worktree_meta::key(&wt.path));
        let st = wt.status.clone().unwrap_or_default();
        let mut ab = Vec::new();
        if st.ahead > 0 && !wt.is_main {
            ab.push(format!("\u{2191}{}", st.ahead));
        }
        if st.behind > 0 && !wt.is_main {
            ab.push(format!("\u{2193}{}", st.behind));
        }
        let branch = wt.branch.clone().unwrap_or_else(|| wt.head.chars().take(7).collect());
        let name = worktree_meta::display_name(m, wt.branch.as_deref(), &wt.path);
        let agg = runs.iter().map(|r| Status::of_run(r)).chain(shells.iter().filter_map(|t| t.agent.as_ref().map(|a| a.2))).max_by_key(|s| s.urgency());
        let card = self.card_pr(&w.root, wt.branch.as_deref());
        let links = self.refs.get(&w.root).and_then(|r| r.get(&worktree_meta::key(&wt.path))).cloned().unwrap_or_default();
        // Card style: PR focused cards draw the pull request in a
        // second line (the status lane); Minimal cards stay one line.
        let pr_focused = self.prefs(cx).card_style == CardStyle::PrFocused;
        let pr_chip = card.as_ref().filter(|_| pr_focused).map(|c| PrChip {
            number: c.number,
            url: c.url.clone(),
            draft: c.draft,
            review: match c.review.as_str() {
                "APPROVED" => Some((t("side.pr_approved"), "st_done")),
                "CHANGES_REQUESTED" => Some((t("side.pr_changes"), "st_err")),
                "REVIEW_REQUIRED" => Some((t("side.pr_review_required"), "st_wait_text")),
                _ => None,
            },
            failed: c.failed,
            pending: c.pending,
        });
        let pr_only = m.pr.filter(|_| pr_focused && card.is_none());
        let lane = (pr_focused && (!m.comment.is_empty() || m.status.is_some() || !links.is_empty() || pr_chip.is_some() || pr_only.is_some())).then(|| Lane {
            status: m.status.clone().map(|id| StatusChip { label: super::status_label(&id), tone: chip_tone(&id), id }),
            pr: pr_chip,
            pr_only,
            links: links.iter().take(3).map(|r| (r.key.rsplit('/').next().unwrap_or(&r.key).to_string(), r.url.clone())).collect(),
            comment: m.comment.lines().next().unwrap_or_default().to_string(),
        });
        let desc = if node.kids > 0 {
            let file = self.meta_of(&w.root);
            let all = self.worktrees(&w.root);
            file.descendants(&wt.path).iter().filter(|k| all.iter().any(|x| worktree_meta::key(&x.path) == **k)).count()
        } else {
            0
        };
        Wt {
            fold_key,
            kids_key: kids_key.clone(),
            depth: node.depth,
            name: name.clone(),
            branch: (name != branch).then_some(branch),
            is_main: wt.is_main,
            unread: runs.iter().any(|r| r.unseen),
            pinned: m.pinned,
            muted: m.muted,
            pr: m.pr.or(card.as_ref().map(|c| c.number)).filter(|_| !pr_focused),
            failed: card.as_ref().filter(|_| !pr_focused).map(|c| c.failed).unwrap_or(0),
            kids: node.kids,
            kids_folded: self.folded.contains(&kids_key),
            desc,
            dirty: st.dirty > 0,
            ahead_behind: ab.join(" "),
            agg: agg.map(status),
            lane,
            status: m.status.clone(),
            has_parent: m.parent.is_some(),
            external: m.origin.is_none() && m.shown == Some(true),
            runs: self.runs(w, runs, visible && !folded, shown, cx),
            shells: shells.iter().map(|sh| self.shell(w, sh, cx)).collect(),
            folded,
            path: wt.path.clone(),
            key,
        }
    }

    /// Agents (crew members under their leader), selected only in the
    /// workspace on screen; pinned ones first, then as started or (priority
    /// sort) the most urgent first. Shown ones are counted for Alt+1..9.
    fn runs(&self, w: &WsRow, runs: &[&RunInfo], visible: bool, shown: &mut Vec<(PathBuf, String)>, cx: &App) -> Vec<Run> {
        let s = self.state.read(cx);
        let selected = s.selected_run.clone().filter(|_| w.active && matches!(s.place, Place::Agents));
        let prefs = self.prefs(cx);
        let priority = prefs.agent_sort == AgentSort::Priority;
        let mut top: Vec<&RunInfo> = runs.iter().copied().filter(|r| r.parent.is_none()).collect();
        top.sort_by_key(|r| (!prefs.pinned_runs.contains(&r.id), if priority { std::cmp::Reverse(Status::of_run(r).urgency()) } else { std::cmp::Reverse(0) }));
        let mut out = vec![];
        let mut push = |r: &RunInfo, member: bool, out: &mut Vec<Run>| {
            if visible {
                shown.push((w.root.clone(), r.id.clone()));
            }
            out.push(Run {
                id: r.id.clone(),
                name: self.run_name(r, cx),
                status: status(Status::of_run(r)),
                agent: r.agent.id().to_string(),
                crew: r.crew_id.clone().filter(|_| r.parent.is_none()),
                ago: if r.state.is_live() { ago(r.started) } else { r.ended.map(ago).unwrap_or_default() },
                pinned: prefs.pinned_runs.contains(&r.id),
                selected: selected.as_deref() == Some(r.id.as_str()),
                live: r.state.is_live(),
                member,
            });
        };
        for r in top {
            push(r, false, &mut out);
            for m in runs.iter().filter(|m| m.parent.as_deref() == Some(&r.id)) {
                push(m, true, &mut out);
            }
        }
        out
    }

    fn shell(&self, w: &WsRow, sh: &ShellRow, cx: &App) -> Shell {
        let s = self.state.read(cx);
        Shell {
            id: sh.id.clone(),
            name: sh.name.clone(),
            failed: sh.failed,
            agent: sh.agent.as_ref().map(|(label, kind, st)| (kind.map(|k| k.label().to_string()).unwrap_or_else(|| label.clone()), status(*st))),
            selected: w.active && s.selected_shell.as_deref() == Some(sh.id.as_str()) && s.place == Place::Terminal,
        }
    }
}
