//! What the Changes script draws, built from the panel's state on every
//! draw: the header, a task folder's members, the tabs, the commit area,
//! the conflict row, linked work, review notes, the files, the diff's
//! toolbar, the Create PR composer, the pull request page, the conflict
//! review and the action recipes. The diff itself is a native (`ch_diff`).

use super::files::{Area, SECTION_ROWS, dir_of, file_of};
use super::pr::{Got, Sub, check_key, event_label};
use super::scm::{Tab, pr_state};
use super::{ChangesPanel, status_letter};
use crate::ui::*;
use cosmo_core::gh::{CheckState, CommentGroup};
use cosmo_core::gh_actions as gha;
use cosmo_core::git_ops;
use cosmo_core::merge_conflicts::{self as mc, ConflictKind};
use cosmo_core::providers::{AgentKind, Effort};
use cosmo_core::sc_ai::Action;
use cosmo_core::source_control::{self as sc, Kind};
use cosmo_core::work_items::Group;
use gpui_kit::*;
use serde_json::{Value, json};

/// A palette name for a status letter's colour (`status_color`).
fn letter_color(code: char) -> &'static str {
    match code {
        'A' | 'U' | '?' => "add",
        'D' => "del",
        '!' => "st_err",
        _ => "st_wait_text",
    }
}

fn tone(t: Tone) -> &'static str {
    match t {
        Tone::Neutral => "neutral",
        Tone::Accent => "accent",
        Tone::Ok => "ok",
        Tone::Err => "err",
        Tone::Info => "info",
    }
}

fn got<T>(g: &Option<Got<T>>, f: impl FnOnce(&T) -> Value) -> Value {
    match g {
        Some(Got::Ready(v)) => json!({ "ready": f(v) }),
        Some(Got::Failed(e)) => json!({ "error": e }),
        _ => json!({ "loading": true }),
    }
}

impl ChangesPanel {
    pub(super) fn model(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Value {
        let win = window.viewport_size();
        let (added, removed) = self.totals();
        let empty = self.files.is_empty() && self.status.is_empty();
        let showing_pr = self.scm.tab == Tab::Pr && self.scm.pr_detail.is_some();
        let members_overview = self.members.as_ref().is_some_and(|m| m.focus.is_none());
        let body = if members_overview {
            "members"
        } else if showing_pr {
            "pr"
        } else if self.scm.composer.is_some() {
            "composer"
        } else {
            "changes"
        };
        json!({
            "p": self.p,
            "wide": self.wide,
            "win": { "w": f32::from(win.width), "h": f32::from(win.height) },
            "added": added,
            "removed": removed,
            "tree": self.tree,
            "loading": self.loading,
            "empty": empty,
            "trust_hint": self.untrusted,
            "body": body,
            "pr_chip": self.pr_chip_model(),
            "tab_pr": self.scm.pr_detail.is_some().then_some(showing_pr),
            "members": self.members_model(cx),
            "commit": self.commit_model(),
            "conflict": self.conflict_row_model(),
            "refs": self.refs_model(),
            "notes": self.notes_model(cx),
            "files": if empty { Value::Null } else { self.files_model() },
            "diff": if empty { Value::Null } else { self.diff_model() },
            "composer": self.composer_model(),
            "pr": if showing_pr { self.pr_model() } else { Value::Null },
            "ctx": self.ctx.as_ref().map(|(at, path)| json!({ "x": f32::from(at.x), "y": f32::from(at.y), "path": path })),
            "conflicts": self.conflicts_model(),
            "recipes": self.recipes_model(),
        })
    }

    fn pr_chip_model(&self) -> Value {
        let Some(d) = self.scm.pr_detail.as_ref() else { return Value::Null };
        let (t, _) = pr_state(d);
        let (passed, failed, pending) = d.check_counts();
        let checks = if failed > 0 {
            "failed"
        } else if pending > 0 {
            "running"
        } else if passed > 0 {
            "passed"
        } else {
            ""
        };
        json!({ "n": d.number, "tone": tone(t), "checks": checks })
    }

    fn members_model(&self, _cx: &App) -> Value {
        let Some(m) = self.members.as_ref() else { return Value::Null };
        let items: Vec<Value> = m
            .tf
            .git_members()
            .map(|x| {
                let n = m.status.iter().find(|s| s.member.member_id == x.member_id).map(|s| s.changes.len()).unwrap_or(0);
                json!({ "id": x.member_id, "name": x.display_name, "n": n, "on": m.focus.as_deref() == Some(x.member_id.as_str()) })
            })
            .collect();
        let badge = m.rollup.as_ref().filter(|r| r.total() > 0).map(|r| {
            let t = match r.checks() {
                "failing" => Tone::Err,
                "running" => Tone::Info,
                _ if r.with_pr() > 0 => Tone::Ok,
                _ => Tone::Neutral,
            };
            json!({ "label": r.label(), "tone": tone(t) })
        });
        let rows: Vec<Value> = m
            .status
            .iter()
            .map(|s| {
                let id = s.member.member_id.clone();
                let pr = m.rollup.as_ref().and_then(|r| r.members.iter().find(|x| x.member_id == id)).and_then(|x| x.pr.clone()).map(|pr| {
                    let t = if pr.failed > 0 { "err" } else if pr.pending > 0 { "info" } else { "ok" };
                    json!({ "n": pr.number, "url": pr.url, "tone": t })
                });
                let files: Vec<Value> = s
                    .changes
                    .iter()
                    .take(50)
                    .map(|c| {
                        let l = status_letter(c);
                        json!({ "path": c.path, "letter": l.to_string(), "color": letter_color(l) })
                    })
                    .collect();
                json!({
                    "id": id,
                    "name": s.member.display_name,
                    "branch": s.branch,
                    "included": !m.excluded.contains(&s.member.member_id),
                    "pr": pr,
                    "create_pr": m.rollup.is_some(),
                    "summary": if s.changes.is_empty() { t("tf.clean") } else { tf("tf.changes", &[("n", &s.changes.len().to_string())]) },
                    "ahead": s.ahead,
                    "behind": s.behind,
                    "can_commit": !s.changes.is_empty(),
                    "can_push": s.ahead > 0 || !s.has_upstream,
                    "files": files,
                })
            })
            .collect();
        json!({ "focus": m.focus, "items": items, "badge": badge, "busy": m.busy, "rows": rows, "message": self.scm.message, "message_rev": self.scm.message_rev })
    }

    /// The commit area: the branch row with its picker, the message, the
    /// primary step with the menu of the others, the last error, a failed
    /// commit.
    fn commit_model(&self) -> Value {
        let Some(state) = self.scm.branch.as_ref() else { return Value::Null };
        let message = self.scm.message.trim().to_string();
        let busy = self.scm.busy.is_some() || self.scm.drafting;
        let pri = sc::primary(state, !message.is_empty(), busy, self.scm.pr);
        let intent = sc::create_pr_intent(state, !message.is_empty(), self.scm.pr);
        let label = match (self.scm.busy, pri.kind) {
            (Some(key), _) => t(key),
            (None, Kind::Stage) => t("sc.stage_all"),
            (None, Kind::ForcePush) => tf("sc.force_push_n", &[("n", &pri.ahead.to_string())]),
            (None, Kind::Commit) => t("sc.commit"),
            (None, Kind::Publish) => t("sc.publish"),
            (None, Kind::Push) => tf("sc.push_n", &[("n", &pri.ahead.to_string())]),
            (None, Kind::Pull) => tf("sc.pull_n", &[("n", &pri.behind.to_string())]),
            (None, Kind::Sync) => tf("sc.sync_n", &[("ahead", &pri.ahead.to_string()), ("behind", &pri.behind.to_string())]),
            (None, Kind::CreatePr) => t("sc.create_pr"),
        };
        let icon = match pri.kind {
            Kind::Stage => "plus",
            Kind::ForcePush => "arrow-up-from-line",
            Kind::Commit => "check",
            Kind::Publish => "cloud-upload",
            Kind::Push => "arrow-up",
            Kind::Pull => "arrow-down",
            Kind::Sync => "arrow-up-down",
            Kind::CreatePr => "git-pull-request",
        };
        let tip = match (pri.kind, &state.upstream) {
            (Kind::ForcePush, Some(u)) => tf("sc.force_push_title", &[("n", &u.ahead.to_string()), ("behind", &u.behind.to_string()), ("upstream", &u.name)]),
            _ => t(pri.reason),
        };
        let has_changes = state.changes > 0;
        let can_commit_push = has_changes && !message.is_empty() && !busy && (state.upstream.is_some() || (state.remote.is_some() && state.branch.is_some()));
        let can_push = !busy
            && match &state.upstream {
                Some(u) => u.ahead > 0 && u.behind == 0,
                None => state.remote.is_some() && state.branch.is_some(),
            };
        let can_force = !busy && state.upstream.as_ref().is_some_and(|u| u.ahead > 0 || u.behind > 0);
        let force_label = match &state.upstream {
            Some(u) if state.force_lease => tf("sc.force_push_title", &[("n", &u.ahead.to_string()), ("behind", &u.behind.to_string()), ("upstream", &u.name)]),
            _ => t("sc.force_push"),
        };
        let pr_label = match intent {
            Some(s) if s.commit => t("sc.commit_create_pr"),
            Some(_) => t("sc.push_create_pr"),
            None => t("sc.create_pr"),
        };
        let menu = json!([
            { "id": "sc-m-commit-push", "op": "commit_push", "label": t("sc.commit_push"), "on": can_commit_push },
            { "id": "sc-m-push", "op": "push", "label": if state.upstream.is_some() { t("sc.push") } else { t("sc.publish") }, "on": can_push },
            { "id": "sc-m-pull", "op": "pull", "label": t("sc.pull"), "on": !busy && state.upstream.as_ref().is_some_and(|u| u.behind > 0) },
            { "id": "sc-m-fetch", "op": "fetch", "label": t("sc.fetch"), "on": !busy && state.remote.is_some() },
            { "id": "sc-m-amend", "op": "amend", "label": t("sc.amend"), "on": !busy && state.branch.is_some() && state.conflicts == 0 },
            { "id": "sc-m-force", "op": "force", "label": force_label, "on": can_force },
            { "sep": true },
            { "id": "sc-m-pr", "op": "create_pr", "label": pr_label, "on": !busy && (sc::can_create_pr(state, self.scm.pr) || intent.is_some()) },
            { "sep": true },
            { "id": "sc-m-recipes", "op": "recipes", "label": t("recipe.open"), "on": true },
        ]);
        let mut line = state.branch.clone().unwrap_or_else(|| t("sc.detached"));
        if let Some(u) = &state.upstream {
            line.push_str(&format!(" \u{2192} {}", u.name));
        }
        let totals = self.totals.map(|tot| {
            let src = tot.source();
            let mut tip = format!("{}\n{} +{} \u{2212}{}", t("sc.code_breakdown"), t("sc.source"), src.added, src.removed);
            tip.push_str(&format!("\n{} +{} \u{2212}{}", t("sc.tests"), tot.tests.added, tot.tests.removed));
            if tot.generated.added + tot.generated.removed > 0 {
                tip.push_str(&format!("\n{} +{} \u{2212}{}", t("sc.generated"), tot.generated.added, tot.generated.removed));
            }
            json!({ "added": tot.total.added, "removed": tot.total.removed, "tip": tip })
        });
        let q = self.scm.branch_query.trim().to_string();
        let ql = q.to_lowercase();
        let current = state.branch.clone().unwrap_or_default();
        let branches = self.scm.branch_menu.then(|| {
            let list: Vec<Value> = self.scm.branch_list.iter().filter(|b| ql.is_empty() || b.to_lowercase().contains(&ql)).take(40).map(|b| json!({ "name": b, "on": *b == current })).collect();
            let create = (!q.is_empty() && !self.scm.branch_list.contains(&q)).then(|| tf("sc.create_branch", &[("name", &q)]));
            json!({ "list": list, "create": create, "query": q })
        });
        let failure = self.scm.failure.as_ref().map(|f| {
            let output: String = f.output.lines().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
            json!({ "summary": f.summary, "open": f.open, "output": output })
        });
        let draft_ok = has_changes && message.is_empty() && !busy;
        json!({
            "line": line,
            "totals": totals,
            "branches": branches,
            "message": self.scm.message,
            "message_rev": self.scm.message_rev,
            "label": label,
            "icon": icon,
            "busy": self.scm.busy.is_some(),
            "enabled": pri.enabled,
            "tip": tip,
            "menu_open": self.scm.menu,
            "menu": menu,
            "draft_ok": draft_ok,
            "drafting": self.scm.drafting,
            "error": self.scm.error,
            "failure": failure,
        })
    }

    /// A paused merge / rebase / cherry-pick / revert and its next steps.
    fn conflict_row_model(&self) -> Value {
        let Some(state) = self.scm.branch.as_ref() else { return Value::Null };
        if state.operation.is_none() && state.conflicts == 0 {
            return Value::Null;
        }
        let op = state.operation.map(|o| t(o.key())).unwrap_or_else(|| t("sc.op_conflicts"));
        let line = if state.conflicts > 0 { tf("sc.op_conflicts_n", &[("op", &op), ("n", &state.conflicts.to_string())]) } else { tf("sc.op_ready", &[("op", &op)]) };
        let first = self.status.iter().find(|c| git_ops::is_conflict(&c.code)).map(|c| c.path.clone());
        let paused = state.operation.is_some();
        json!({
            "line": line,
            "first": first,
            "paused": paused,
            "can_continue": state.conflicts == 0 && self.scm.busy.is_none(),
            "continue": if self.scm.continue_failed && self.scm.error.is_some() { t("sc.retry") } else { t("sc.continue") },
            "armed": self.scm.abort_armed,
            "abort": if self.scm.abort_armed { t("sc.abort_confirm") } else { tf("sc.abort", &[("op", &op)]) },
        })
    }

    /// Linked work: reviews and issues, each opens; Add.
    fn refs_model(&self) -> Value {
        if self.cwd.is_none() {
            return Value::Null;
        }
        let reviews = self.pr.refs.iter().filter(|r| r.group == Group::Review).count();
        let issues = self.pr.refs.len() - reviews;
        let items: Vec<Value> = self.pr.refs.iter().map(|r| json!({ "url": r.url, "review": r.group == Group::Review, "label": if r.key.is_empty() { r.url.clone() } else { r.key.clone() } })).collect();
        json!({ "title": tf("refs.title", &[("reviews", &reviews.to_string()), ("issues", &issues.to_string())]), "items": items, "adding": self.pr.ref_adding, "text": self.pr.ref_input, "rev": self.pr.texts_rev })
    }

    /// The review notes shelf and the note being written.
    fn notes_model(&self, cx: &App) -> Value {
        let draft = self.note_draft.as_ref().map(|(path, line, _)| json!({ "place": format!("{path}:{line}"), "text": self.note_text, "rev": self.note_rev }));
        if self.notes.is_empty() {
            return json!({ "draft": draft, "items": [] });
        }
        let open = self.notes.iter().filter(|n| !n.resolved).count();
        let resolved = self.notes.len() - open;
        let agents: Vec<Value> = self
            .cwd
            .as_ref()
            .map(|cwd| self.state.read(cx).runs.iter().filter(|r| cosmo_core::git::same_path(&r.cwd, cwd)).map(|r| json!({ "id": r.id, "title": r.title })).collect())
            .unwrap_or_default();
        let items: Vec<Value> = self
            .notes
            .iter()
            .map(|n| json!({ "id": n.id, "path": n.path, "place": format!("{}:{}", n.path.rsplit('/').next().unwrap_or(&n.path), n.line), "body": n.body, "done": n.resolved, "sent": n.sent_at.is_some() }))
            .collect();
        json!({ "draft": draft, "title": tf("notes.title", &[("n", &open.to_string())]), "open": open, "clear": (resolved > 0).then(|| tf("notes.clear_resolved", &[("n", &resolved.to_string())])), "menu": self.notes_menu, "agents": agents, "items": items })
    }

    /// The changed files in their sections, as a list or a folder tree.
    fn files_model(&self) -> Value {
        let sections: Vec<Value> = self
            .sections()
            .into_iter()
            .map(|(area, rows)| {
                let (area_key, label) = match area {
                    Area::Conflict => ("conflict", t("sc.merge_changes")),
                    Area::Staged => ("staged", t("sc.staged_changes")),
                    Area::Unstaged => ("unstaged", t("sc.changes")),
                    Area::Committed => ("committed", t("sc.committed")),
                };
                let n = rows.len();
                let rows: Vec<Value> = rows
                    .into_iter()
                    .take(SECTION_ROWS)
                    .map(|r| {
                        json!({ "path": r.path, "dir": dir_of(&r.path), "file": file_of(&r.path), "letter": r.letter.to_string(), "color": letter_color(r.letter), "added": r.added, "removed": r.removed, "sel": self.selected.as_deref() == Some(r.path.as_str()) })
                    })
                    .collect();
                // The rest are counted, not listed (see `SECTION_ROWS`).
                let more = (n > SECTION_ROWS).then(|| tf("trust.more", &[("n", &(n - SECTION_ROWS).to_string())]));
                json!({ "area": area_key, "label": format!("{label} \u{b7} {n}"), "rows": rows, "more": more })
            })
            .collect();
        json!({ "sections": sections })
    }

    /// The diff's toolbar: file name, compare against, previous / next,
    /// the viewer's options; an image's comparison modes.
    fn diff_model(&self) -> Value {
        let o = self.opts;
        let refs: Vec<Value> = self.compare_refs.iter().take(60).map(|r| json!({ "name": r, "on": self.compare.as_deref() == Some(r.as_str()) })).collect();
        let label = match &self.compare {
            Some(r) => tf("diff.compare_with", &[("ref", r)]),
            None => t("diff.compare_default"),
        };
        let image = self.image.as_ref().map(|_| {
            let mode = match self.image_mode {
                super::diffview::ImageMode::SideBySide => "side",
                super::diffview::ImageMode::Swipe => "swipe",
                super::diffview::ImageMode::Onion => "onion",
            };
            json!({ "mode": mode })
        });
        json!({
            "name": self.selected.as_deref().map(file_of).unwrap_or_default(),
            "compare": label,
            "compare_default": self.compare.is_none(),
            "compare_menu": self.compare_menu,
            "refs": refs,
            "menu": self.diff_menu,
            "opts": { "split": o.split, "nums": o.line_numbers, "ws": o.whitespace, "wrap": o.wrap, "collapse": o.collapse },
            "image": image,
        })
    }

    /// The Create PR composer.
    fn composer_model(&self) -> Value {
        let Some(c) = self.scm.composer.as_ref() else { return Value::Null };
        let head = self.scm.branch.as_ref().and_then(|s| s.branch.clone()).unwrap_or_default();
        let same = !c.base.is_empty() && c.base == head;
        let busy = c.generating || c.submitting;
        let can_submit = !busy && !c.title.trim().is_empty() && !c.base.is_empty() && !same;
        let submit = if c.submitting {
            t("sc.creating_pr")
        } else if c.stack && c.stack_parent.is_some() {
            if c.draft { t("pr.create_draft_in_stack") } else { t("pr.create_in_stack") }
        } else {
            t("sc.create_pr")
        };
        json!({
            "title": c.title,
            "body": c.body,
            "rev": c.rev,
            "base": if c.base.is_empty() { t("sc.pick_base") } else { c.base.clone() },
            "bases": c.bases.iter().map(|b| json!({ "name": b, "on": *b == c.base })).collect::<Vec<_>>(),
            "base_menu": c.base_menu,
            "head": head,
            "same": same,
            "draft": c.draft,
            "busy": busy,
            "generate": if c.generating { t("sc.generating") } else { t("sc.generate") },
            "stack": c.stack_parent.as_ref().map(|(n, title)| json!({ "label": tf("pr.stack_above", &[("n", &n.to_string()), ("title", title)]), "on": c.stack })),
            "error": c.error,
            "can_submit": can_submit,
            "submit": submit,
        })
    }

    /// The pull request page.
    fn pr_model(&self) -> Value {
        let Some(d) = self.scm.pr_detail.as_ref() else { return Value::Null };
        let (t0, label) = pr_state(d);
        let n = d.number;
        let open = d.state == "OPEN";
        // Actions.
        let actions = if let Some(key) = self.pr.acting {
            json!({ "busy": t(key) })
        } else {
            let mut a = json!({ "open": open, "draft": d.is_draft, "closed": d.state == "CLOSED", "files_url": format!("{}/files", d.url.trim_end_matches('/')) });
            match &self.pr.merge {
                Some(Got::Ready(m)) if open => {
                    let through = self.pr.stack.as_ref().map(|s| s.through(n)).filter(|v| v.len() > 1);
                    if m.can_merge() {
                        let first = m.methods[0];
                        let label = match &through {
                            Some(v) if m.merge_queue => tf("pr.queue_through", &[("n", &n.to_string()), ("count", &v.len().to_string())]),
                            Some(v) => tf("pr.merge_through", &[("n", &n.to_string()), ("count", &v.len().to_string())]),
                            None => t(first.key()),
                        };
                        a["merge"] = json!({ "label": label, "methods": m.methods.iter().map(|x| t(x.key())).collect::<Vec<_>>(), "menu": self.pr.merge_menu });
                    }
                    if m.can_auto_merge() {
                        a["auto"] = if m.auto_merge || m.in_queue { json!({ "off": t("pr.disable_auto") }) } else { json!({ "on": if m.merge_queue { t("pr.merge_when_ready") } else { t("pr.enable_auto") } }) };
                    }
                }
                Some(Got::Loading) if open => a["loading"] = json!(true),
                Some(Got::Failed(e)) if open => a["merge_error"] = json!(e),
                _ => {}
            }
            a
        };
        let stack = self.pr.stack.as_ref().map(|st| {
            let pos = st.layers.iter().position(|l| l.number == n).map(|i| i + 1).unwrap_or(0);
            let layers: Vec<Value> = st
                .layers
                .iter()
                .rev()
                .map(|l| {
                    let (tt, lbl) = match (l.state.as_str(), l.is_draft, l.checks.as_str(), l.mergeable.as_str(), l.review.as_str()) {
                        ("MERGED", ..) => (Tone::Info, t("git.merged")),
                        ("CLOSED", ..) => (Tone::Neutral, t("git.closed")),
                        (_, true, ..) => (Tone::Neutral, t("git.draft_pr")),
                        (_, _, "FAILURE" | "ERROR", ..) => (Tone::Err, t("pr.checks_failing")),
                        (_, _, "PENDING" | "EXPECTED", ..) => (Tone::Neutral, t("pr.checks_pending")),
                        (_, _, _, "CONFLICTING", _) => (Tone::Err, t("pr.conflicts")),
                        (_, _, _, _, "REVIEW_REQUIRED") => (Tone::Neutral, t("pr.review_needed")),
                        _ => (Tone::Accent, t("git.open")),
                    };
                    json!({ "n": l.number, "title": l.title, "url": l.url, "me": l.number == n, "tone": tone(tt), "state": lbl })
                })
                .collect();
            json!({ "label": tf("pr.stack", &[("n", &st.number.to_string()), ("pos", &pos.to_string()), ("size", &st.size.to_string()), ("base", &st.base)]), "open": self.pr.stack_open, "layers": layers })
        });
        let sub = match self.pr.sub {
            Sub::Overview => "overview",
            Sub::Files => "files",
            Sub::Timeline => "timeline",
        };
        let mut page = json!({
            "title": d.title,
            "url": d.url,
            "n": n,
            "tone": tone(t0),
            "state": label,
            "base": d.base_ref_name,
            "additions": d.additions,
            "deletions": d.deletions,
            "actions": actions,
            "stack": stack,
            "sub": sub,
        });
        match self.pr.sub {
            Sub::Overview => {
                let (passed, failed, pending) = d.check_counts();
                let checks: Vec<Value> = d
                    .status_check_rollup
                    .iter()
                    .enumerate()
                    .map(|(i, c)| {
                        let key = check_key(i, &c.label());
                        let outcome = match c.outcome() {
                            CheckState::Passed => "passed",
                            CheckState::Failed => "failed",
                            CheckState::Pending => "running",
                            CheckState::Skipped => "skipped",
                        };
                        let open = self.pr.expanded.contains(&key);
                        let log = open.then(|| match self.pr.logs.get(&key) {
                            Some(Got::Ready(log)) if !log.trim().is_empty() => {
                                let lines: Vec<&str> = log.lines().collect();
                                json!({ "text": lines[lines.len().saturating_sub(80)..].join("\n") })
                            }
                            Some(Got::Ready(_)) => json!({ "muted": t("git.no_failed_log") }),
                            Some(Got::Failed(e)) => json!({ "muted": e }),
                            _ => json!({ "loading": true }),
                        });
                        json!({ "label": c.label(), "outcome": outcome, "url": c.url(), "open": open, "log": log })
                    })
                    .collect();
                page["checks"] = json!({ "passed": passed, "failed": failed, "pending": pending, "items": checks });
                let comments = match &self.scm.comments {
                    _ if self.scm.comments_loading => json!({ "loading": true }),
                    None => Value::Null,
                    Some(Err(e)) => json!({ "error": e }),
                    Some(Ok(groups)) => {
                        let resolved = groups.iter().filter(|g| g.resolved()).count();
                        let items: Vec<Value> = groups
                            .iter()
                            .filter(|g| self.scm.show_resolved || !g.resolved())
                            .map(|g| {
                                let c = g.root();
                                let place = c.path.as_ref().map(|path| {
                                    let file = path.rsplit('/').next().unwrap_or(path);
                                    match (c.start_line, c.line) {
                                        (Some(s), Some(l)) if s != l => format!("{file}:L{s}-L{l}"),
                                        (_, Some(l)) => format!("{file}:L{l}"),
                                        _ => file.to_string(),
                                    }
                                });
                                let replies = match g {
                                    CommentGroup::Thread { replies, .. } => replies.len(),
                                    _ => 0,
                                };
                                let key = g.key();
                                json!({
                                    "key": key,
                                    "on": self.scm.picked.contains(&key),
                                    "author": c.author,
                                    "place": place,
                                    "outdated": c.is_outdated,
                                    "resolved": g.resolved(),
                                    "body": c.body.trim().chars().take(600).collect::<String>(),
                                    "replies": (replies > 0).then(|| tf("sc.replies", &[("n", &replies.to_string())])),
                                    "replying": self.pr.reply_to.as_deref() == Some(key.as_str()),
                                })
                            })
                            .collect();
                        let toggle = (resolved > 0).then(|| if self.scm.show_resolved { t("sc.hide_resolved") } else { tf("sc.show_resolved", &[("n", &resolved.to_string())]) });
                        json!({ "items": items, "toggle": toggle })
                    }
                };
                page["comments"] = comments;
                let picked = match &self.scm.comments {
                    Some(Ok(groups)) => groups.iter().filter(|g| self.scm.picked.contains(&g.key())).count(),
                    _ => 0,
                };
                page["send"] = json!({ "n": picked, "label": tf("sc.send_comments", &[("n", &picked.to_string())]) });
                page["reply"] = json!({ "text": self.pr.reply, "rev": self.pr.texts_rev });
            }
            Sub::Files => {
                page["files"] = got(&self.pr.files, |(_, files)| {
                    let viewed = files.iter().filter(|f| f.viewed).count();
                    json!({
                        "label": tf("pr.viewed_n", &[("n", &viewed.to_string()), ("total", &files.len().to_string())]),
                        "items": files.iter().map(|f| json!({ "path": f.path, "viewed": f.viewed, "added": f.additions, "removed": f.deletions, "sel": self.pr.file_sel.as_deref() == Some(f.path.as_str()) })).collect::<Vec<_>>(),
                    })
                });
                page["file_sel"] = json!(self.pr.file_sel.is_some());
            }
            Sub::Timeline => {
                page["timeline"] = got(&self.pr.timeline, |items| {
                    Value::Array(
                        items
                            .iter()
                            .map(|it| {
                                json!({
                                    "actor": it.actor,
                                    "event": event_label(&it.event),
                                    "when": cosmo_core::gh::parse_time(&it.created_at).map(cosmo_core::model::ago).unwrap_or_default(),
                                    "detail": it.detail.trim().chars().take(1200).collect::<String>(),
                                    "comment": it.comment_id,
                                    "react": it.comment_id.is_some_and(|id| self.pr.react_for == Some(id)),
                                })
                            })
                            .collect(),
                    )
                });
                page["reactions"] = json!(gha::REACTIONS.iter().map(|(c, g)| json!({ "content": c, "glyph": g })).collect::<Vec<_>>());
                page["comment"] = json!({ "text": self.pr.comment, "rev": self.pr.texts_rev });
            }
        }
        page
    }

    /// The conflict review over the window.
    fn conflicts_model(&self) -> Value {
        let Some(r) = self.conflicts.as_ref() else { return Value::Null };
        let unresolved = r.files.iter().filter(|(f, _)| self.live_conflict(f).is_some()).count();
        let mins = r.taken.elapsed().as_secs() / 60;
        let files: Vec<Value> = r
            .files
            .iter()
            .map(|(path, code)| {
                let live = self.live_conflict(path);
                let kind = ConflictKind::from_code(live.as_deref().unwrap_or(code));
                let label = match (live.is_some(), kind) {
                    (false, _) => t("conflict.resolved"),
                    (true, Some(k)) => t(k.label_key()),
                    (true, None) => t("sc.op_conflicts"),
                };
                json!({ "path": path, "live": live.is_some(), "label": label, "sel": r.selected.as_deref() == Some(path.as_str()) })
            })
            .collect();
        let file = r.selected.clone().map(|path| {
            let code = self.live_conflict(&path).or_else(|| r.files.iter().find(|(f, _)| *f == path).map(|(_, c)| c.clone())).unwrap_or_default();
            let unresolved = self.live_conflict(&path).is_some();
            let kind = ConflictKind::from_code(&code);
            let kind_label = kind.map(|k| t(k.label_key())).unwrap_or_default();
            let hint = kind.map(|k| t(k.hint_key())).unwrap_or_default();
            let loading = r.loaded_for.as_deref() != Some(path.as_str());
            let text = r.text.clone().filter(|_| !loading);
            let blocks: Vec<Value> = text
                .as_deref()
                .map(|text| {
                    mc::blocks(text)
                        .iter()
                        .enumerate()
                        .map(|(i, b)| {
                            let s = mc::sections(text, b);
                            let cur = if b.current_label.is_empty() { t("conflict.current") } else { format!("{} ({})", t("conflict.current"), b.current_label) };
                            let inc = if b.incoming_label.is_empty() { t("conflict.incoming") } else { format!("{} ({})", t("conflict.incoming"), b.incoming_label) };
                            json!({
                                "title": tf("conflict.block_n", &[("n", &(i + 1).to_string()), ("line", &(b.start + 1).to_string())]),
                                "current": { "title": cur, "lines": s.current },
                                "base": s.base.as_ref().map(|base| json!({ "title": t("conflict.base"), "lines": base })),
                                "incoming": { "title": inc, "lines": s.incoming },
                                "at": r.at == Some(i),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let state = if loading {
                "loading"
            } else if r.text.is_none() {
                "nofile"
            } else if blocks.is_empty() {
                "clean"
            } else {
                "blocks"
            };
            json!({
                "path": path,
                "unresolved": unresolved,
                "banner": if unresolved { tf("conflict.banner_unresolved", &[("kind", &kind_label)]) } else { tf("conflict.banner_resolved", &[("kind", &kind_label)]) },
                "kind": kind_label,
                "hint": hint,
                "state": state,
                "total": blocks.len(),
                "at": r.at.unwrap_or(0) + 1,
                "jump": [r.jump, r.at.unwrap_or(0)],
                "blocks": blocks,
                "has_text": r.text.is_some(),
                "armed": r.armed,
                "clean_label": if unresolved { t("conflict.no_markers") } else { t("conflict.resolved_locally") },
            })
        });
        json!({
            "title": if unresolved == 1 { t("conflict.unresolved_one") } else { tf("conflict.unresolved_n", &[("n", &unresolved.to_string())]) },
            "taken": if mins == 0 { t("conflict.snapshot_now") } else { tf("conflict.snapshot_ago", &[("m", &mins.to_string())]) },
            "all_done": !r.files.is_empty() && unresolved == 0,
            "files": files,
            "file": file,
        })
    }

    /// The action recipes dialog.
    fn recipes_model(&self) -> Value {
        let Some(e) = self.recipes.as_ref() else { return Value::Null };
        let actions: Vec<Value> = Action::ALL.iter().map(|a| json!({ "label": t(a.key()), "on": *a == e.action })).collect();
        let mut agents = vec![json!({ "id": null, "label": t("recipe.agent_default"), "on": e.agent.is_none() })];
        for k in AgentKind::all().filter(|k| e.agent == Some(*k) || !cosmo_core::providers::detect::hidden(*k)) {
            agents.push(json!({ "id": k.id(), "label": k.label(), "on": e.agent == Some(k) }));
        }
        let mut efforts = vec![json!({ "i": null, "label": t("recipe.agent_default"), "on": e.effort.is_none() })];
        for (i, ef) in Effort::ALL.iter().enumerate().skip(1) {
            efforts.push(json!({ "i": i, "label": t(ef.key()), "on": e.effort == Some(*ef) }));
        }
        let vars = e.action.variables().iter().map(|v| format!("{{{v}}}")).collect::<Vec<_>>().join("  ");
        let overrides: Vec<String> = e.all.overrides().iter().map(|(repo, acts)| format!("{repo}: {}", acts.iter().map(|a| t(a.key())).collect::<Vec<_>>().join(", "))).collect();
        json!({
            "actions": actions,
            "repo": e.repo,
            "agent": e.agent.map(|a| a.label().to_string()).unwrap_or_else(|| t("recipe.agent_default")),
            "agents": agents,
            "agent_menu": e.agent_menu,
            "efforts": efforts,
            "model": e.model,
            "template": e.template,
            "rev": e.rev,
            "vars": tf("recipe.variables", &[("vars", &vars)]),
            "launch_note": (!e.action.is_text()).then(|| t("recipe.launch_note")),
            "overrides": overrides,
        })
    }
}
