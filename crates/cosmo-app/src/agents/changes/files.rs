//! The changed files as the Source Control lists them — Merge Changes
//! (conflicts), Staged Changes, Changes, and Committed (since the branch
//! point) — as a list or a folder tree, with per-file Stage / Unstage /
//! Discard, Stage all / Unstage all, and a right-click menu (Copy Path,
//! Copy Relative Path); and the selected file's diff with the viewer's
//! toolbar (previous / next change, compare against a ref, options).

use super::diffview;
use super::{ChangesPanel, status_letter};
use crate::ui::*;
use cosmo_core::git_ops;
use gpui_kit::*;
use std::collections::{HashMap, HashSet};

/// Rows a section lists at most; the rest are counted in an "and N more"
/// row. Each row is a script element, and a checkout with thousands of
/// untracked files (a build folder not ignored) made every draw slow.
pub(super) const SECTION_ROWS: usize = 500;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Area {
    Conflict,
    Staged,
    Unstaged,
    Committed,
}

#[derive(Clone)]
pub(super) struct Row {
    pub path: String,
    pub letter: char,
    pub added: u32,
    pub removed: u32,
}

/// Folder of a path ("" at the top).
pub(super) fn dir_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

pub(super) fn file_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(_, f)| f).unwrap_or(path)
}

impl ChangesPanel {
    /// The sections with their rows (empty sections left out).
    pub(super) fn sections(&self) -> Vec<(Area, Vec<Row>)> {
        // Indexed once: a checkout with thousands of untracked files made
        // a search of every file per status row (and the reverse for
        // Committed) on every draw.
        let counts: HashMap<&str, (u32, u32)> = self.files.iter().map(|f| (f.change.path.as_str(), (f.added, f.removed))).collect();
        let in_status: HashSet<&str> = self.status.iter().map(|c| c.path.as_str()).collect();
        let count = |p: &str| counts.get(p).copied().unwrap_or((0, 0));
        let mut conflict = Vec::new();
        let mut staged = Vec::new();
        let mut unstaged = Vec::new();
        for c in &self.status {
            let (added, removed) = count(&c.path);
            if git_ops::is_conflict(&c.code) {
                conflict.push(Row { path: c.path.clone(), letter: '!', added, removed });
                continue;
            }
            let b = c.code.as_bytes();
            if git_ops::in_index(c) {
                let l = match b[0] {
                    b'?' => 'A',
                    x => x as char,
                };
                staged.push(Row { path: c.path.clone(), letter: l, added, removed });
            }
            if git_ops::in_worktree(c) {
                let l = match b[1] {
                    b'?' => 'A',
                    x => x as char,
                };
                unstaged.push(Row { path: c.path.clone(), letter: l, added, removed });
            }
        }
        // Committed on the branch (since its point, or the compared ref) and not changed since.
        let committed: Vec<Row> = if self.since.is_some() || self.compare.is_some() {
            self.files.iter().filter(|f| !in_status.contains(f.change.path.as_str())).map(|f| Row { path: f.change.path.clone(), letter: status_letter(&f.change), added: f.added, removed: f.removed }).collect()
        } else {
            vec![]
        };
        [(Area::Conflict, conflict), (Area::Staged, staged), (Area::Unstaged, unstaged), (Area::Committed, committed)].into_iter().filter(|(_, v)| !v.is_empty()).collect()
    }

    // ---- writes -------------------------------------------------------------------

    pub(super) fn stage_paths(&mut self, paths: Vec<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.staging", move |cwd, _| git_ops::stage(cwd, &paths), |_, _, _| {}, window, cx);
    }

    pub(super) fn unstage_paths(&mut self, paths: Vec<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.unstaging", move |cwd, _| git_ops::unstage(cwd, &paths), |_, _, _| {}, window, cx);
    }

    pub(super) fn stage_all_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.staging", |cwd, _| git_ops::stage_all(cwd), |_, _, _| {}, window, cx);
    }

    pub(super) fn unstage_all_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.unstaging", |cwd, _| git_ops::unstage_all(cwd), |_, _, _| {}, window, cx);
    }

    pub(super) fn discard_path(&mut self, path: String, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.discarding", move |cwd, _| git_ops::discard(cwd, &path), |this, _, cx| this.toast(t("sc.discarded"), false, cx), window, cx);
    }

    // ---- the diff -----------------------------------------------------------------

    /// Next (or previous) change (F7 / Shift+F7).
    pub(super) fn jump_change(&mut self, back: bool, cx: &mut Context<Self>) {
        // The rows as drawn (laid out once, no elements built here).
        let drawn = self.drawn_diff();
        let starts = &drawn.laid.changes;
        if starts.is_empty() {
            return;
        }
        let n = starts.len();
        self.change_ix = if back { (self.change_ix + n - 1) % n } else { (self.change_ix + 1) % n };
        self.diff_list.scroll_to_reveal_item(starts[self.change_ix]);
        cx.notify();
    }

    pub(super) fn set_opts(&mut self, f: impl FnOnce(&mut diffview::DiffOpts), cx: &mut Context<Self>) {
        let before = self.opts.context();
        f(&mut self.opts);
        self.opts.save();
        self.diff_menu = false;
        if self.opts.context() != before {
            self.reselect(cx);
        }
        cx.notify();
    }

    pub(super) fn set_compare(&mut self, r: Option<String>, cx: &mut Context<Self>) {
        self.compare = r;
        self.compare_menu = false;
        self.selected = None;
        self.reload(cx);
        cx.notify();
    }

    pub(super) fn open_compare_menu(&mut self, cx: &mut Context<Self>) {
        self.compare_menu = !self.compare_menu;
        self.diff_menu = false;
        if self.compare_menu
            && let Some(cwd) = self.cwd.clone()
        {
            let job = blocking(cx, move || git_ops::compare_refs(&cwd));
            cx.spawn(async move |this, cx| {
                if let Some(refs) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.compare_refs = refs;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        cx.notify();
    }
}
