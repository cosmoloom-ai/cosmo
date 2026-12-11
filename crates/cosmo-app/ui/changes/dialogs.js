// The Changes panel's dialogs and the multi-repo view: the conflict review
// over the window (files of the snapshot, each conflict three-way with
// Accept Current / Incoming / Both, Mark resolved), the action recipes, and
// a task folder's members (All repos with batch commit / push, PR rollup).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { BASE, MEDIUM, QUICK, SEMIBOLD, SLOW, btn, btnIcon, col, empty, enter, fade, field, hit, ico, iconButton, modal, modalFooter, row, seg, segmented, shield, tag, withAlpha, withTip } from "../lib/kit.js";
import { chip, dots, guarded, layer, mitem, muted, pathLabel, scrollBox, toneColor } from "../lib/session.js";
import { rustMenu } from "./scm.js";

/** A full-window dialog: scrim, the card fading in. */
function overWindow(view, cx, key, card, th, onScrim) {
  const p = th.colors;
  return layer(
    key,
    div()
      .size_full()
      .relative()
      .child(shield(`${key}-block`))
      .child(fade(view, cx, hit(`${key}-scrim`).absolute().inset_0().bg(p.scrim).on_click(() => onScrim?.()), `${key}-scrim-in`, QUICK))
      .child(col().absolute().inset_0().items_center().justify_center().child(enter(view, cx, card, `${key}-in`, 0, 8, SLOW))),
  );
}

/** The conflict review. */
export function conflictsView(view, cx, r, th, win) {
  const p = th.colors;
  let body;
  if (r.all_done) {
    body = col()
      .flex_1()
      .items_center()
      .justify_center()
      .gap(10)
      .child(ico("circle-check", 28, p.st_done))
      .child(div().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("conflict.all_resolved")))
      .child(muted(t("conflict.all_resolved_hint"), p))
      .child(
        row()
          .gap(8)
          .child(btnIcon("cf-sc", "git-merge", t("conflict.source_control"), "secondary", true, th).on_click(() => view.op("cf_close")))
          .child(btnIcon("cf-dismiss", "x", t("conflict.dismiss"), "ghost", true, th).on_click(() => view.op("cf_close"))),
      );
  } else {
    const tree = div()
      .id("cf-tree")
      .w(260)
      .h_full()
      .flex_none()
      .overflow_y_scrollbar()
      .border_r_1()
      .border_color(p.line)
      .bg(p.bg_sunk)
      .child(
        col()
          .p(8)
          .gap(1)
          .children(
            r.files.map((f, i) =>
              hit(`cf-file-${i}`)
                .px(8)
                .py(5)
                .flex()
                .flex_row()
                .items_center()
                .gap(8)
                .rounded(6)
                .cursor_pointer()
                .when(f.sel, (d) => d.bg(p.sel))
                .when(!f.sel, (d) => d.hover((s) => s.bg(p.hover)))
                .child(f.live ? ico("triangle-alert", 13, p.st_err) : ico("circle-check", 13, p.st_done))
                .child(col().flex_1().min_w_0().child(pathLabel(f.path, p).text_size(12)).child(div().text_size(11).text_color(p.fg3).truncate().child(f.label)))
                .on_click(() => view.op("cf_select", { path: f.path })),
            ),
          ),
      );
    body = row().flex_1().min_h_0().items_start().child(tree).child(conflictFile(view, r.file, th));
  }
  const header = row()
    .h(52)
    .flex_none()
    .pl(20)
    .pr(12)
    .gap(10)
    .border_b_1()
    .border_color(p.line)
    .child(ico("git-merge", 16, p.st_wait_text))
    .child(div().flex_none().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(r.title))
    .child(div().min_w_0().truncate().text_size(12).text_color(p.fg3).child(r.taken))
    .child(div().flex_1())
    .child(btnIcon("cf-refresh", "refresh-cw", t("common.refresh"), "secondary", true, th).on_click(() => view.op("cf_refresh")))
    .child(iconButton("cf-close", "x", t("common.close"), 28, 14, p).on_click(() => view.op("cf_close")));
  const card = modal(th)
    .id("conflict-review")
    .w(Math.max(640, win.w - 80))
    .h(Math.max(420, win.h - 80))
    .child(header)
    .child(body);
  return overWindow(view, cx, "conflict-review", card, th, () => view.op("cf_close"));
}

function conflictFile(view, f, th) {
  const p = th.colors;
  if (!f) return div().flex_1().h_full().child(empty("git-merge", t("conflict.pick"), "", p));
  const tone = f.unresolved ? p.st_err : p.st_done;
  const banner = row()
    .flex_none()
    .px(16)
    .py(8)
    .gap(8)
    .bg(withAlpha(tone, 0.06))
    .border_b_1()
    .border_color(withAlpha(tone, 0.2))
    .child(ico(f.unresolved ? "triangle-alert" : "circle-check", 14, tone))
    .child(div().min_w_0().truncate().text_size(12).font_weight(MEDIUM).text_color(p.fg).child(f.banner))
    .when(f.total > 0, (d) =>
      d
        .child(div().flex_none().text_size(11).text_color(p.fg3).child(`${f.at} / ${f.total}`))
        .child(iconButton("cf-prev", "chevron-up", t("conflict.prev"), 24, 13, p).on_click(() => view.op("cf_prev")))
        .child(iconButton("cf-next", "chevron-down", t("conflict.next"), 24, 13, p).on_click(() => view.op("cf_next"))),
    )
    .child(div().flex_1())
    .when(f.total > 1, (d) =>
      d
        .child(btn("cf-all-cur", t("conflict.accept_all_current"), "ghost", true, th).on_click(() => view.op("cf_accept", { block: null, choice: "current" })))
        .child(btn("cf-all-inc", t("conflict.accept_all_incoming"), "ghost", true, th).on_click(() => view.op("cf_accept", { block: null, choice: "incoming" }))),
    )
    .when(f.has_text, (d) => d.child(btnIcon("cf-edit", "square-pen", t("conflict.open_editor"), "secondary", true, th).on_click(() => view.op("cf_edit"))))
    .when(f.unresolved, (d) => d.child(btnIcon("cf-resolved", "check", f.armed ? t("conflict.mark_resolved_anyway") : t("sc.mark_resolved"), f.armed ? "danger" : "primary", true, th).on_click(() => view.op("cf_resolved"))));
  let body;
  if (f.state === "loading") body = div().flex_1().child(empty("loader", t("conflict.loading"), "", p));
  else if (f.state === "nofile") body = div().flex_1().child(empty("file-x", f.kind, `${t("conflict.no_file")} ${f.hint}`, p));
  else if (f.state === "clean") body = div().flex_1().child(empty("circle-check", f.clean_label, f.hint, p));
  else body = scrollBox(`cf-blocks-${view.p}`, { to: f.jump, fill: true, pad: 16, gap: 14 }).children(f.blocks.map((b, i) => blockCard(view, i, b, th)));
  return col()
    .flex_1()
    .min_w_0()
    .h_full()
    .child(row().h(36).flex_none().px(16).gap(6).border_b_1().border_color(p.line).child(pathLabel(f.path, p).text_size(13)))
    .child(banner)
    .child(body);
}

/** One conflict: its actions and the three versions side by side. */
function blockCard(view, i, b, th) {
  const p = th.colors;
  const pane = (side, tint) => {
    let code = col().py(4).bg(withAlpha(tint, 0.05)).font_family(th.fonts.mono).text_size(12).line_height("19px").text_color(p.fg);
    if (side.lines.length === 0) code = code.child(div().px(8).text_color(p.fg4).child(t("conflict.empty_side")));
    for (const l of side.lines) code = code.child(div().px(8).whitespace_nowrap().overflow_hidden().child(l === "" ? " " : l));
    return col()
      .flex_1()
      .min_w_0()
      .rounded(6)
      .border_1()
      .border_color(withAlpha(tint, 0.35))
      .overflow_hidden()
      .child(row().h(24).px(8).bg(withAlpha(tint, 0.12)).text_size(11).font_weight(MEDIUM).text_color(p.fg2).child(withTip(div().min_w_0().truncate().child(side.title), side.title)))
      .child(code);
  };
  let panes = row().items_start().gap(8).child(pane(b.current, p.add));
  if (b.base) panes = panes.child(pane(b.base, p.fg3));
  panes = panes.child(pane(b.incoming, p.t_blue));
  return col()
    .flex_none()
    .p(10)
    .gap(8)
    .rounded(8)
    .border_1()
    .border_color(b.at ? p.accent : p.card_line)
    .bg(p.card)
    .child(
      row()
        .gap(6)
        .child(div().flex_1().min_w_0().truncate().text_size(12).font_weight(SEMIBOLD).text_color(p.fg).child(b.title))
        .child(btn(`cf-cur-${i}`, t("conflict.accept_current"), "secondary", true, th).on_click(() => view.op("cf_accept", { block: i, choice: "current" })))
        .child(btn(`cf-inc-${i}`, t("conflict.accept_incoming"), "secondary", true, th).on_click(() => view.op("cf_accept", { block: i, choice: "incoming" })))
        .child(btn(`cf-both-${i}`, t("conflict.accept_both"), "secondary", true, th).on_click(() => view.op("cf_accept", { block: i, choice: "both" }))),
    )
    .child(panes);
}

/** The action recipes dialog. */
export function recipesView(view, cx, e, th, win) {
  const p = th.colors;
  const labeled = (label, control) => col().gap(6).child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(label)).child(control);
  const actions = segmented(p).children(e.actions.map((a, i) => seg(`rcp-action-${i}`, a.label, a.on, th).on_click(() => view.op("rcp_action", { i }))));
  const scope = segmented(p)
    .child(seg("rcp-global", t("recipe.global"), !e.repo, th).on_click(() => view.op("rcp_scope", { repo: false })))
    .child(seg("rcp-repo", t("recipe.repo"), e.repo, th).on_click(() => view.op("rcp_scope", { repo: true })));
  const agents = e.agents.map((a, i) => mitem(`rcp-agent-${i}`, a.label, a.on, th, () => view.op("rcp_agent", { id: a.id })));
  const agent = col()
    .child(
      hit("rcp-agent-pick")
        .h(32)
        .px(10)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .rounded(6)
        .bg(th.dark ? p.bg_sunk : p.sheet)
        .shadow(e.agent_menu ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
        .text_size(13)
        .text_color(p.fg)
        .cursor_pointer()
        .child(div().flex_1().min_w_0().truncate().child(e.agent))
        .child(ico("chevron-down", 12, p.fg4))
        .on_click(() => guarded(view, "rcp-agent", () => view.op("rcp_agent_menu"))),
    )
    .when(e.agent_menu, (d) => d.child(rustMenu(view, cx, "rcp-agent", true, agents, 240, th, "rcp_agent_menu_close")));
  const effort = segmented(p).children(e.efforts.map((x, i) => seg(i === 0 ? "rcp-eff-none" : `rcp-eff-${i - 1}`, x.label, x.on, th).on_click(() => view.op("rcp_effort", { i: x.i }))));
  const body = col()
    .p(16)
    .gap(12)
    .child(div().id("rcp-actions").overflow_x_scroll().child(actions))
    .child(row().gap(8).child(div().text_size(12).text_color(p.fg3).child(t("recipe.scope"))).child(scope))
    .child(labeled(t("recipe.agent"), agent))
    .child(labeled(t("recipe.model"), field(view, "rcp-model", { value: e.model, rev: e.rev, placeholder: t("recipe.model_default"), onChange: (text) => view.op("rcp_model", { text }) })))
    .child(labeled(t("recipe.effort"), div().overflow_x_scroll().id("rcp-effort").child(effort)))
    .child(labeled(t("recipe.template"), field(view, "rcp-template", { value: e.template, rev: e.rev, placeholder: t("recipe.template_default"), multiline: true, rows: 4, max_rows: 12, onChange: (text) => view.op("rcp_template", { text }) })))
    .child(div().text_size(11).text_color(p.fg3).font_family(th.fonts.mono).whitespace_normal().child(e.vars))
    .when(!!e.launch_note, (d) => d.child(muted(e.launch_note, p)))
    .when(e.overrides.length > 0, (d) =>
      d.child(
        col()
          .gap(2)
          .p(8)
          .rounded(6)
          .bg(p.bg_sunk)
          .text_size(11)
          .text_color(p.fg3)
          .child(div().font_weight(MEDIUM).text_color(p.fg2).child(t("recipe.overrides")))
          .children(e.overrides.map((l) => withTip(div().min_w_0().truncate().child(l), l))),
      ),
    );
  const head = row()
    .h(52)
    .flex_none()
    .pl(20)
    .pr(12)
    .gap(12)
    .border_b_1()
    .border_color(p.line)
    .child(ico("sparkles", 16, p.accent_text))
    .child(div().flex_1().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("recipe.title")))
    .child(iconButton("rcp-close", "x", t("common.close"), 28, 14, p).on_click(() => view.op("rcp_close")));
  const footer = modalFooter(
    div(),
    row()
      .gap(8)
      .child(btn("rcp-cancel", t("common.close"), "ghost", true, th).on_click(() => view.op("rcp_close")))
      .child(btn("rcp-save", t("recipe.save"), "primary", true, th).on_click(() => view.op("rcp_save"))),
    p,
  );
  const card = modal(th).w(620).max_h(win.h - 80).child(head).child(div().id("rcp-body").flex_1().min_h_0().overflow_y_scrollbar().child(body)).child(footer);
  return overWindow(view, cx, "recipes", card, th, null);
}

/** All repos | each member, and the PR rollup badge. */
export function membersBar(view, m, th) {
  const p = th.colors;
  let segs = segmented(p).child(seg("tf-all", t("tf.all_repos"), !m.focus, th).on_click(() => view.op("member", { id: null, select: null })));
  m.items.forEach((x, i) => {
    let s = seg(`tf-m-${i}`, x.name, x.on, th);
    if (x.n > 0) s = s.child(div().text_size(11).font_weight(MEDIUM).text_color(p.fg3).child(String(x.n)));
    segs = segs.child(s.on_click(() => view.op("member", { id: x.id, select: null })));
  });
  return row()
    .id("tf-bar")
    .flex_none()
    .gap(8)
    .px(12)
    .py(6)
    .border_b_1()
    .border_color(p.sheet_line)
    .overflow_x_scroll()
    .child(segs)
    .when(!!m.badge, (d) => d.child(div().ml_auto().child(tag(m.badge.label, m.badge.tone, p))));
}

/** The All repos list. */
export function membersOverview(view, m, th) {
  const p = th.colors;
  const message = field(view, "sc-message", { id: "sc-message", value: m.message, rev: m.message_rev, placeholder: t("sc.message_placeholder"), multiline: true, rows: 1, max_rows: 6, onChange: (text) => view.op("message", { text }) });
  const actions = row()
    .gap(8)
    .child(btn("tf-commit-all", t("tf.commit_all"), "primary", true, th).when(m.busy, (d) => d.opacity(0.5)).on_click(() => view.op("batch", { commit: true, only: null })))
    .child(btn("tf-push-all", t("tf.push_all"), "secondary", true, th).when(m.busy, (d) => d.opacity(0.5)).on_click(() => view.op("batch", { commit: false, only: null })))
    .when(m.busy, (d) => d.child(dots("tf-busy")));
  let list = col().gap(10);
  m.rows.forEach((s, i) => {
    const pr = s.pr
      ? chip(`tf-pr-${i}`, `#${s.pr.n}`, "git-pull-request", true, th, toneColor(s.pr.tone, p)).on_click(() => view.op("url", { url: s.pr.url }))
      : s.create_pr
        ? btn(`tf-create-pr-${i}`, t("tf.create_pr"), "ghost", true, th).on_click(() => view.op("member", { id: s.id, select: null }))
        : div();
    const head = row()
      .gap(6)
      .child(iconButton(`tf-inc-${i}`, s.included ? "square-check" : "square", t("tf.include"), 22, 14, p).on_click(() => view.op("member_toggle", { id: s.id })))
      .child(
        hit(`tf-open-${i}`)
          .flex_1()
          .min_w_0()
          .flex()
          .flex_row()
          .items_center()
          .gap(6)
          .rounded(6)
          .cursor_pointer()
          .hover((x) => x.bg(p.hover))
          .child(div().min_w_0().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(s.name))
          .when(!!s.branch, (x) => x.child(row().h(20).px(6).gap(4).rounded(4).flex_none().font_family(th.fonts.mono).text_size(11).font_weight(MEDIUM).bg(p.accent_soft).text_color(p.accent_text).child(ico("git-branch", 11, p.accent_text)).child(s.branch)))
          .on_click(() => view.op("member", { id: s.id, select: null })),
      )
      .child(pr)
      .when(s.can_commit && !m.busy, (x) => x.child(btn(`tf-commit-${i}`, t("tf.commit"), "secondary", true, th).on_click(() => view.op("batch", { commit: true, only: s.id }))))
      .when(s.can_push && !m.busy, (x) => x.child(btn(`tf-push-${i}`, t("tf.push"), "secondary", true, th).on_click(() => view.op("batch", { commit: false, only: s.id }))));
    let files = col()
      .pl(28)
      .child(
        row()
          .gap(8)
          .text_size(11)
          .text_color(p.fg3)
          .child(s.summary)
          .when(s.ahead > 0, (x) => x.child(`↑${s.ahead}`))
          .when(s.behind > 0, (x) => x.child(`↓${s.behind}`)),
      );
    s.files.forEach((c, j) => {
      files = files.child(
        hit(`tf-file-${i * 1000 + j}`)
          .flex()
          .flex_row()
          .items_center()
          .gap(6)
          .h(22)
          .rounded(6)
          .text_size(12)
          .cursor_pointer()
          .hover((x) => x.bg(p.hover))
          .child(div().w(12).flex_none().text_color(p[c.color] ?? p.fg2).child(c.letter))
          .child(withTip(div().min_w_0().truncate().text_color(p.fg2).child(c.path), c.path))
          .on_click(() => view.op("member", { id: s.id, select: c.path })),
      );
    });
    list = list.child(col().gap(2).opacity(s.included ? 1 : 0.6).child(head).child(files));
  });
  if (m.rows.length === 0) list = list.child(dots("tf-loading", t("git.loading_changes")));
  return div()
    .id("tf-overview")
    .flex_1()
    .min_h_0()
    .overflow_y_scrollbar()
    .child(col().p(12).gap(10).child(message).child(actions).child(list));
}
