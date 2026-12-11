//! Unified Source Control for a multi-repo task folder: a
//! bar over the panel filters across **All repos** or one member; All
//! repos lists every member repository with its branch and changes, lets
//! the user leave members out of batch actions, commit or push them one by
//! one or in one batch, and shows the PR rollup badge (`2/3 PRs`) with the
//! aggregated check state, each member's pull request, and Create PR for a
//! member without one. Picking a member shows the full source control of
//! its checkout. The git and gh work is in `cosmo_core::task_folders`.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::ChangesPanel;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::git;
use cosmo_core::task_folders::{self as tfs, MemberStatus, Rollup, TaskFolder};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::Textarea;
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
    fn focus_member(&mut self, id: Option<String>, select: Option<String>, cx: &mut Context<Self>) {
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

    fn batch(&mut self, commit: bool, only: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(m) = self.members.as_mut() else { return };
        let message = self.scm.message.read(cx).value().trim().to_string();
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
            let _ = this.update_in(cx, |this, window, cx| {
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
                    this.scm.message.update(cx, |m, cx| m.set_value("", window, cx));
                }
                this.load_members(cx);
            });
        })
        .detach();
    }

    /// All repos | each member, and the PR rollup badge.
    pub(super) fn members_bar(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let m = self.members.as_ref()?;
        let p = pal(cx);
        let mut segs = segmented(cx).child(seg("tf-all", t("tf.all_repos"), m.focus.is_none(), cx).on_click(cx.listener(|this, _, _, cx| this.focus_member(None, None, cx))));
        for (i, x) in m.tf.git_members().enumerate() {
            let id = x.member_id.clone();
            let n = m.status.iter().find(|s| s.member.member_id == id).map(|s| s.changes.len()).unwrap_or(0);
            let mut s = seg(("tf-m", i), x.display_name.clone(), m.focus.as_deref() == Some(id.as_str()), cx);
            if n > 0 {
                s = s.child(seg_count(n, cx));
            }
            segs = segs.child(s.on_click(cx.listener(move |this, _, _, cx| this.focus_member(Some(id.clone()), None, cx))));
        }
        let badge = m.rollup.as_ref().filter(|r| r.total() > 0).map(|r| {
            let tone = match r.checks() {
                "failing" => Tone::Err,
                "running" => Tone::Info,
                _ if r.with_pr() > 0 => Tone::Ok,
                _ => Tone::Neutral,
            };
            tag(r.label(), tone, cx).ml_auto().into_any_element()
        });
        Some(
            row()
                .id("tf-bar")
                .flex_none()
                .gap(px(8.))
                .px(px(12.))
                .py(px(6.))
                .border_b_1()
                .border_color(p.sheet_line)
                .overflow_x_scroll()
                .child(segs)
                .children(badge)
                .into_any_element(),
        )
    }

    /// The All repos list (None when a member is shown).
    pub(super) fn members_overview(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let m = self.members.as_ref()?;
        if m.focus.is_some() {
            return None;
        }
        let p = pal(cx);
        let busy = m.busy;
        let message = div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.scm.message));
        let actions = row()
            .gap(px(8.))
            .child(btn("tf-commit-all", t("tf.commit_all"), Btn::Primary, true, cx).when(!busy, |b| b.on_click(cx.listener(|this, _, window, cx| this.batch(true, None, window, cx)))))
            .child(btn("tf-push-all", t("tf.push_all"), Btn::Secondary, true, cx).when(!busy, |b| b.on_click(cx.listener(|this, _, window, cx| this.batch(false, None, window, cx)))))
            .when(busy, |r| r.child(working_dots(cx)));
        let mut list = col().gap(px(10.));
        for (i, s) in m.status.iter().enumerate() {
            let id = s.member.member_id.clone();
            let included = !m.excluded.contains(&id);
            let pr = m.rollup.as_ref().and_then(|r| r.members.iter().find(|x| x.member_id == id)).and_then(|x| x.pr.clone());
            let id_toggle = id.clone();
            let toggle = icon_button_sized(("tf-inc", i), if included { IconName::SquareCheck } else { IconName::Square }, t("tf.include"), 22., 14., cx).on_click(cx.listener(move |this, _, _, cx| {
                if let Some(m) = this.members.as_mut()
                    && !m.excluded.remove(&id_toggle)
                {
                    m.excluded.insert(id_toggle.clone());
                }
                cx.notify();
            }));
            let id_open = id.clone();
            let title = clickable(("tf-open", i), false, cx)
                .flex_1()
                .min_w_0()
                .gap(px(6.))
                .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(s.member.display_name.clone()))
                .children(s.branch.clone().map(|b| ref_chip(b, true, cx)))
                .on_click(cx.listener(move |this, _, _, cx| this.focus_member(Some(id_open.clone()), None, cx)));
            let pr_el: AnyElement = match pr {
                Some(pr) => {
                    let url = pr.url.clone();
                    let tone = if pr.failed > 0 {
                        Tone::Err
                    } else if pr.pending > 0 {
                        Tone::Info
                    } else {
                        Tone::Ok
                    };
                    chip(("tf-pr", i), format!("#{}", pr.number), Some(IconName::GitPullRequest), ChipKind::Outline, cx).text_color(tone_color(tone, &p)).on_click(move |_, _, cx| cx.open_url(&url)).into_any_element()
                }
                None if m.rollup.is_some() => {
                    let id_pr = id.clone();
                    btn(("tf-create-pr", i), t("tf.create_pr"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.focus_member(Some(id_pr.clone()), None, cx))).into_any_element()
                }
                None => div().into_any_element(),
            };
            let summary = if s.changes.is_empty() { t("tf.clean") } else { tf("tf.changes", &[("n", &s.changes.len().to_string())]) };
            let id_c = id.clone();
            let id_p = id.clone();
            let head = row()
                .gap(px(6.))
                .child(toggle)
                .child(title)
                .child(pr_el)
                .when(!s.changes.is_empty() && !busy, |r| r.child(btn(("tf-commit", i), t("tf.commit"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.batch(true, Some(id_c.clone()), window, cx)))))
                .when((s.ahead > 0 || !s.has_upstream) && !busy, |r| r.child(btn(("tf-push", i), t("tf.push"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.batch(false, Some(id_p.clone()), window, cx)))));
            let mut files = col().pl(px(28.));
            files = files.child(
                row()
                    .gap(px(8.))
                    .text_size(px(11.))
                    .text_color(p.fg3)
                    .child(summary)
                    .when(s.ahead > 0, |r| r.child(format!("↑{}", s.ahead)))
                    .when(s.behind > 0, |r| r.child(format!("↓{}", s.behind))),
            );
            for (j, c) in s.changes.iter().take(50).enumerate() {
                let (id_f, path) = (id.clone(), c.path.clone());
                let letter = super::status_letter(c);
                files = files.child(
                    clickable(("tf-file", i * 1000 + j), false, cx)
                        .gap(px(6.))
                        .h(px(22.))
                        .text_size(px(12.))
                        .child(div().w(px(12.)).text_color(super::status_color(letter, cx)).child(letter.to_string()))
                        .child(div().min_w_0().truncate().text_color(p.fg2).child(c.path.clone()))
                        .on_click(cx.listener(move |this, _, _, cx| this.focus_member(Some(id_f.clone()), Some(path.clone()), cx))),
                );
            }
            list = list.child(col().gap(px(2.)).opacity(if included { 1. } else { 0.6 }).child(head).child(files));
        }
        if m.status.is_empty() {
            list = list.child(busy_row(cx));
        }
        Some(
            div()
                .id("tf-overview")
                .flex_1()
                .min_h_0()
                .overflow_y_scrollbar()
                .child(col().p(px(12.)).gap(px(10.)).child(message).child(actions).child(list))
                .into_any_element(),
        )
    }
}

fn busy_row(cx: &App) -> AnyElement {
    busy(t("git.loading_changes"), cx).into_any_element()
}
