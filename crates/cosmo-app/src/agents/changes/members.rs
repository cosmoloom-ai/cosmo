//! Unified Source Control for a multi-repo task folder: a
//! bar over the panel filters across **All repos** or one member; All
//! repos lists every member repository with its branch and changes, lets
//! the user leave members out of batch actions, commit or push them one by
//! one or in one batch, and shows the PR rollup badge (`2/3 PRs`) with the
//! aggregated check state, each member's pull request, and Create PR for a
//! member without one. Picking a member shows the full source control of
//! its checkout. The git and gh work is in `cosmo_core::task_folders`.

use super::ChangesPanel;
use crate::ui::*;
use cosmo_core::git;
use cosmo_core::task_folders::{self as tfs, MemberStatus, Rollup, TaskFolder};
use gpui_kit::*;
use std::collections::HashSet;
use std::path::Path;

pub(super) struct Members {
    pub tf: TaskFolder,
    /// The member shown with its full source control; `None`: All repos.
    pub focus: Option<String>,
    pub status: Vec<MemberStatus>,
    pub rollup: Option<Rollup>,
    /// Members left out of batch commit / push.
    pub excluded: HashSet<String>,
    pub busy: bool,
}

impl ChangesPanel {
    /// Already following the task folder at `cwd` (a member may be shown).
    pub(super) fn follows_task_folder(&self, cwd: Option<&Path>) -> bool {
        matches!((&self.members, cwd), (Some(m), Some(c)) if git::same_path(&m.tf.task_root, c))
    }

    /// The followed folder changed: a task folder's root shows its members.
    pub(super) fn enter_task_folder(&mut self, cx: &mut Context<Self>) {
        self.members = None;
        let Some(tf) = self.cwd.as_deref().and_then(tfs::read) else { return };
        self.members = Some(Members { tf, focus: None, status: vec![], rollup: None, excluded: HashSet::new(), busy: false });
        self.load_members(cx);
    }

    fn load_members(&mut self, cx: &mut Context<Self>) {
        let Some(m) = self.members.as_ref() else { return };
        let tf = m.tf.clone();
        let tf2 = tf.clone();
        let status = blocking(cx, move || tfs::status(&tf));
        let rollup = blocking(cx, move || tfs::pr_rollup(&tf2));
        cx.spawn(async move |this, cx| {
            let st = status.await;
            let _ = this.update(cx, |this, cx| {
                if let (Some(m), Some(st)) = (this.members.as_mut(), st) {
                    m.status = st;
                }
                cx.notify();
            });
            let r = rollup.await;
            let _ = this.update(cx, |this, cx| {
                if let Some(m) = this.members.as_mut() {
                    m.rollup = r;
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Show one member's checkout (`None`: All repos), with `select` chosen.
    pub(super) fn focus_member(&mut self, id: Option<String>, select: Option<String>, cx: &mut Context<Self>) {
        let Some(m) = self.members.as_mut() else { return };
        let member = id.as_ref().and_then(|id| m.tf.members.iter().find(|x| &x.member_id == id).cloned());
        m.focus = member.as_ref().map(|x| x.member_id.clone());
        let (cwd, root) = match member {
            Some(x) => (x.checkout_path, Some(x.source_path)),
            None => (m.tf.task_root.clone(), None),
        };
        self.cwd = Some(cwd);
        self.root = root;
        self.base = String::new();
        self.forget();
        self.selected = select;
        self.reload(cx);
        if self.members.as_ref().is_some_and(|m| m.focus.is_none()) {
            self.load_members(cx);
        }
        cx.notify();
    }

    pub(super) fn batch(&mut self, commit: bool, only: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(m) = self.members.as_mut() else { return };
        let message = self.scm.message.trim().to_string();
        if commit && message.is_empty() {
            self.state.update(cx, |s, cx| {
                s.toast(t("tf.no_message"), true);
                cx.notify();
            });
            return;
        }
        let targets: Vec<MemberStatus> = m
            .status
            .iter()
            .filter(|s| match &only {
                Some(id) => &s.member.member_id == id,
                None => !m.excluded.contains(&s.member.member_id),
            })
            .filter(|s| if commit { !s.changes.is_empty() } else { s.ahead > 0 || !s.has_upstream })
            .cloned()
            .collect();
        if targets.is_empty() {
            return;
        }
        m.busy = true;
        cx.notify();
        let job = blocking(cx, move || {
            let mut done = 0;
            let mut errors = vec![];
            for s in &targets {
                let r = if commit { tfs::commit_member(&s.member, &message, true).map(|_| ()) } else { tfs::push_member(&s.member) };
                match r {
                    Ok(()) => done += 1,
                    Err(e) => errors.push(format!("{}: {e:#}", s.member.display_name)),
                }
            }
            (done, errors)
        });
        cx.spawn_in(window, async move |this, cx| {
            let Some((done, errors)) = job.await else { return };
            let _ = this.update_in(cx, |this, _window, cx| {
                if let Some(m) = this.members.as_mut() {
                    m.busy = false;
                }
                let n = done.to_string();
                let msg = if commit { tf("tf.committed", &[("n", &n)]) } else { tf("tf.pushed", &[("n", &n)]) };
                let failed = !errors.is_empty();
                let text = if failed { format!("{msg}\n{}", errors.join("\n")) } else { msg };
                this.state.update(cx, |s, cx| {
                    s.toast(text, failed);
                    cx.notify();
                });
                if commit && done > 0 && !failed {
                    this.set_message(String::new());
                }
                this.load_members(cx);
            });
        })
        .detach();
    }
}
