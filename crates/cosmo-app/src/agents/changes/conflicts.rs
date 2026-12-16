//! Conflict review: opened from the
//! conflict row's Review conflicts (or a conflicted file), over the whole
//! window. On the left the conflicted files of the snapshot taken when it
//! opened, each with its kind (Both modified, Deleted by them…); on the
//! right the selected file's banner (Unresolved conflict · kind, n / total
//! with previous / next) and its conflict blocks as a three-way view —
//! the current change, the common ancestor (diff3 style) and the incoming
//! change side by side — each with Accept Current / Accept Incoming /
//! Accept Both, resolved in place. Open in editor edits the file inline in
//! the code viewer; Mark resolved stages it (`git add`, or `git rm` for an
//! accepted deletion). With every file resolved it says so and offers
//! Source Control and Dismiss. Refresh retakes the snapshot.

use super::ChangesPanel;
use crate::ui::*;
use cosmo_core::git_ops;
use cosmo_core::merge_conflicts::{self as mc, Choice};
use gpui_kit::*;
use std::time::Instant;

/// The open review.
pub(super) struct Review {
    /// The snapshot: conflicted paths and their status codes when it was taken.
    pub files: Vec<(String, String)>,
    pub taken: Instant,
    pub selected: Option<String>,
    /// The selected file's text (`None`: loading or no file on disk).
    pub text: Option<String>,
    pub loaded_for: Option<String>,
    /// The block the navigation is on.
    pub at: Option<usize>,
    /// Mark resolved was pressed with markers left: a second press stages.
    pub armed: bool,
    /// Moves when the blocks scroll to `at` (the script's list follows).
    pub jump: u64,
    /// An Accept is being written: others wait for it (block numbers are
    /// those of the text shown, which it is about to change).
    pub busy: bool,
}

impl ChangesPanel {
    /// Live conflict code of a path (`None`: no longer unmerged).
    pub(super) fn live_conflict(&self, path: &str) -> Option<String> {
        self.status.iter().find(|c| c.path == path && git_ops::is_conflict(&c.code)).map(|c| c.code.clone())
    }

    /// Open the review (on `path`, else the first unresolved file).
    pub(super) fn open_conflicts(&mut self, path: Option<String>, cx: &mut Context<Self>) {
        let files: Vec<(String, String)> = self.status.iter().filter(|c| git_ops::is_conflict(&c.code)).map(|c| (c.path.clone(), c.code.clone())).collect();
        let selected = path.filter(|p| files.iter().any(|(f, _)| f == p)).or_else(|| files.first().map(|(f, _)| f.clone()));
        self.conflicts = Some(Review { files, taken: Instant::now(), selected: None, text: None, loaded_for: None, at: None, armed: false, jump: 0, busy: false });
        if let Some(p) = selected {
            self.select_conflict(p, cx);
        }
        cx.notify();
    }

    pub(super) fn select_conflict(&mut self, path: String, cx: &mut Context<Self>) {
        let Some(r) = self.conflicts.as_mut() else { return };
        r.selected = Some(path);
        r.at = None;
        r.armed = false;
        self.load_conflict(cx);
    }

    /// Read the selected file again (after a resolution or a refresh).
    fn load_conflict(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(path)) = (self.cwd.clone(), self.conflicts.as_ref().and_then(|r| r.selected.clone())) else { return };
        let file = cwd.join(&path);
        let job = blocking(cx, move || std::fs::read_to_string(file).ok());
        cx.spawn(async move |this, cx| {
            let text = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                if let Some(r) = this.conflicts.as_mut()
                    && r.selected.as_deref() == Some(path.as_str())
                {
                    let total = text.as_deref().map(|t| mc::blocks(t).len()).unwrap_or(0);
                    r.at = r.at.filter(|a| *a < total).or((total > 0).then_some(0));
                    r.text = text;
                    r.loaded_for = Some(path);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Accept a side for one block (`None`: every block of the file), on
    /// the text shown: when the file changed since, nothing is written and
    /// it is read again.
    pub(super) fn accept(&mut self, block: Option<usize>, choice: Choice, cx: &mut Context<Self>) {
        let (Some(cwd), Some(r)) = (self.cwd.clone(), self.conflicts.as_mut()) else { return };
        let (Some(path), Some(shown)) = (r.selected.clone(), r.text.clone()) else { return };
        if r.busy || r.loaded_for.as_deref() != Some(path.as_str()) {
            return;
        }
        r.busy = true;
        let file = cwd.join(&path);
        let job = blocking(cx, move || mc::resolve_file(&file, &shown, block, choice));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                if let Some(r) = this.conflicts.as_mut() {
                    r.busy = false;
                    // The file holds this now: the next Accept acts on it
                    // without waiting for the read below.
                    if let Ok(Some(next)) = &res
                        && r.selected.as_deref() == Some(path.as_str())
                    {
                        let total = mc::blocks(next).len();
                        r.at = r.at.filter(|a| *a < total).or((total > 0).then_some(0));
                        r.text = Some(next.clone());
                    }
                }
                match res {
                    Ok(Some(_)) => {}
                    Ok(None) => this.toast(t("conflict.changed_reloaded"), true, cx),
                    Err(e) => this.toast(format!("{e:#}"), true, cx),
                }
                this.load_conflict(cx);
                this.reload(cx);
            });
        })
        .detach();
    }

    /// Stage the selected file as resolved (asks once more while markers remain).
    pub(super) fn mark_conflict_resolved(&mut self, cx: &mut Context<Self>) {
        let Some(r) = self.conflicts.as_mut() else { return };
        let (Some(cwd), Some(path)) = (self.cwd.clone(), r.selected.clone()) else { return };
        let markers = r.text.as_deref().is_some_and(mc::has_markers);
        if markers && !r.armed {
            r.armed = true;
            cx.notify();
            return;
        }
        r.armed = false;
        let p2 = path.clone();
        let job = blocking(cx, move || mc::mark_resolved(&cwd, &p2));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                match res {
                    Ok(()) => {
                        this.toast(tf("conflict.resolved_toast", &[("path", &path)]), false, cx);
                        // On to the next unresolved file of the snapshot.
                        let next = this.conflicts.as_ref().and_then(|r| r.files.iter().map(|(f, _)| f.clone()).find(|f| *f != path && this.live_conflict(f).is_some()));
                        if let Some(n) = next {
                            this.select_conflict(n, cx);
                        }
                    }
                    Err(e) => this.toast(format!("{e:#}"), true, cx),
                }
                this.reload(cx);
                this.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
            });
        })
        .detach();
    }

    pub(super) fn jump_conflict(&mut self, back: bool, cx: &mut Context<Self>) {
        let Some(r) = self.conflicts.as_mut() else { return };
        let total = r.text.as_deref().map(|t| mc::blocks(t).len()).unwrap_or(0);
        r.at = mc::next_index(r.at, back, total);
        if r.at.is_some() {
            r.jump += 1;
        }
        cx.notify();
    }

    pub(super) fn close_conflicts(&mut self, cx: &mut Context<Self>) {
        self.conflicts = None;
        cx.notify();
    }
}
