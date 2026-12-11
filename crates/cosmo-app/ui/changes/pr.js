// The branch's pull request page: state and actions (merge with a method,
// auto-merge or the merge queue, mark ready, close / reopen, review, copy
// link), the stack map, then Overview (checks whose job log unfolds, Fix
// broken checks, review feedback to pick and send, replies), Files (with
// Viewed; the diff beside or under them) or Timeline (reactions, a comment).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, SEMIBOLD, btn, btnIcon, checkBox, col, dots, field, hit, ico, iconButton, menuRow, muted, row, sectionLabel, seg, segmented, tag, withTip } from "../lib/kit.js";
import { guarded, nums, outcome, pathLabel, person } from "../lib/session.js";
import { rustMenu } from "./scm.js";

/** The page (in place of the files; the PR file's diff beside it when wide). */
export function prPage(view, cx, m, th) {
  const p = th.colors;
  const d = m.pr;
  const header = col()
    .gap(6)
    .child(
      row()
        .items_start()
        .gap(8)
        .child(div().flex_1().min_w_0().text_size(13).line_height("20px").font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(d.title))
        .child(iconButton("sc-pr-open", "external-link", t("git.open_browser"), 24, 13, p).on_click(() => view.op("url", { url: d.url }))),
    )
    .child(
      row()
        .flex_wrap()
        .gap(6)
        .text_size(12)
        .text_color(p.fg3)
        .child(`#${d.n}`)
        .child(tag(d.state, d.tone, p))
        .child(refChip(d.base, th))
        .child(nums(d.additions, d.deletions, th)),
    )
    .child(actions(view, cx, d, th))
    .when(!!d.stack, (x) => x.child(stackView(view, d.stack, th)))
    .child(
      row()
        .pt(4)
        .child(
          segmented(p)
            .child(seg("pr-sub-ov", t("pr.overview"), d.sub === "overview", th).on_click(() => view.op("sub", { which: "overview" })))
            .child(seg("pr-sub-files", t("pr.files"), d.sub === "files", th).on_click(() => view.op("sub", { which: "files" })))
            .child(seg("pr-sub-tl", t("pr.timeline"), d.sub === "timeline", th).on_click(() => view.op("sub", { which: "timeline" }))),
        ),
    );
  let body;
  if (d.sub === "files") body = files(view, m, d, th);
  else if (d.sub === "timeline") body = timeline(view, d, th);
  else body = col().gap(16).child(checks(view, d, th)).child(feedback(view, d, th));
  const send =
    d.sub === "overview"
      ? row()
          .flex_none()
          .px(12)
          .py(10)
          .border_t_1()
          .border_color(p.sheet_line)
          .child(div().flex_1())
          .child(
            withTip(btnIcon("sc-send-comments", "send", d.send.label, "primary", true, th).when(d.send.n === 0, (x) => x.opacity(0.5)), t("sc.send_comments_tip")).on_click(() => {
              if (d.send.n > 0) view.op("send_comments");
            }),
          )
      : null;
  return col()
    .flex_1()
    .min_h_0()
    .child(div().id("sc-pr").flex_1().min_h_0().overflow_y_scrollbar().child(col().p(12).gap(12).child(header).child(body)))
    .when(!!send, (x) => x.child(send));
}

function refChip(text, th) {
  const p = th.colors;
  return row().h(20).px(6).gap(4).rounded(4).font_family(th.fonts.mono).text_size(11).font_weight(MEDIUM).flex_none().whitespace_nowrap().text_color(p.fg2).border_1().border_color(p.line_strong).child(ico("git-branch", 11, p.fg3)).child(text);
}

function actions(view, cx, d, th) {
  const p = th.colors;
  const a = d.actions;
  let r = row().flex_wrap().gap(6);
  if (a.busy) return r.child(dots("pr-acting", a.busy));
  if (a.merge) {
    const items = a.merge.methods.map((label, i) => menuRow(`pr-method-${i}`, null, label, th.colors).on_click(() => view.op("merge", { i })));
    r = r.child(
      col()
        .child(
          row()
            .child(btnIcon("pr-merge", "git-merge", a.merge.label, "primary", true, th).on_click(() => view.op("merge", { i: 0 })))
            .when(a.merge.methods.length > 1, (x) => x.child(iconButton("pr-merge-more", "chevron-down", t("pr.merge_method"), 26, 12, p).on_click(() => guarded(view, "pr-merge", () => view.op("merge_menu"))))),
        )
        .when(a.merge.menu, (x) => x.child(rustMenu(view, cx, "pr-merge", true, items, 220, th, "merge_menu_close"))),
    );
  }
  if (a.auto?.off) r = r.child(btn("pr-auto-off", a.auto.off, "secondary", true, th).on_click(() => view.op("auto_off")));
  if (a.auto?.on) r = r.child(btn("pr-auto-on", a.auto.on, "secondary", true, th).on_click(() => view.op("auto_on")));
  if (a.loading) r = r.child(dots("pr-merge-loading", t("git.loading")));
  if (a.merge_error) r = r.child(div().text_size(11).text_color(p.fg3).whitespace_normal().child(a.merge_error));
  if (a.open && a.draft) r = r.child(btn("pr-ready", t("pr.mark_ready"), "secondary", true, th).on_click(() => view.op("ready")));
  if (a.open) r = r.child(btn("pr-close", t("pr.close"), "ghost", true, th).on_click(() => view.op("close_pr")));
  else if (a.closed) r = r.child(btn("pr-reopen", t("pr.reopen"), "secondary", true, th).on_click(() => view.op("reopen")));
  // Review: GitHub's Files page, where a review is submitted.
  r = r.child(btn("pr-review", t("pr.review"), "ghost", true, th).on_click(() => view.op("url", { url: a.files_url })));
  return r.child(iconButton("pr-copy-link", "link", t("pr.copy_link"), 26, 13, p).on_click(() => view.op("copy_link", { url: d.url })));
}

function stackView(view, st, th) {
  const p = th.colors;
  let c = col()
    .gap(2)
    .child(
      hit("pr-stack")
        .flex()
        .flex_row()
        .items_center()
        .gap(6)
        .cursor_pointer()
        .child(ico(st.open ? "chevron-down" : "chevron-right", 12, p.fg3))
        .child(ico("layers", 13, p.fg3))
        .child(div().min_w_0().truncate().text_size(12).text_color(p.fg2).child(st.label))
        .on_click(() => view.op("stack_open")),
    );
  if (st.open) {
    st.layers.forEach((l, i) => {
      c = c.child(
        row()
          .id(`stack-layer-${i}`)
          .h(24)
          .pl(18)
          .gap(6)
          .text_size(12)
          .cursor_pointer()
          .rounded(4)
          .when(l.me, (x) => x.bg(p.sel))
          .when(!l.me, (x) => x.hover((s) => s.bg(p.hover)))
          .child(div().flex_none().text_color(p.fg3).child(`#${l.n}`))
          .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(l.title))
          .child(tag(l.state, l.tone, p))
          .on_click(() => view.op("url", { url: l.url })),
      );
    });
  }
  return c;
}

function checks(view, d, th) {
  const p = th.colors;
  const c = d.checks;
  let list = col()
    .gap(2)
    .child(
      row()
        .gap(6)
        .pb(4)
        .child(sectionLabel(t("git.checks"), p))
        .child(div().flex_1())
        .when(c.passed > 0, (x) => x.child(tag(t("git.passed_n", { n: c.passed }), "ok", p)))
        .when(c.failed > 0, (x) => x.child(tag(t("git.failed_n", { n: c.failed }), "err", p)))
        .when(c.pending > 0, (x) => x.child(tag(t("git.pending_n", { n: c.pending }), "neutral", p))),
    );
  if (c.items.length === 0) list = list.child(muted(t("git.no_checks"), p));
  c.items.forEach((k, i) => {
    list = list.child(
      hit(`sc-check-${i}`)
        .h(26)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .px(4)
        .rounded(6)
        .text_size(12)
        .text_color(p.fg)
        .cursor_pointer()
        .hover((s) => s.bg(p.hover))
        .child(ico(k.open ? "chevron-down" : "chevron-right", 11, p.fg4))
        .child(div().w(14).flex().justify_center().child(outcome(k.outcome, p)))
        .child(withTip(div().flex_1().min_w_0().truncate().child(k.label), k.label))
        .when(!!k.url, (x) =>
          x.child(
            iconButton(`sc-check-open-${i}`, "external-link", t("git.open_browser"), 20, 11, p).on_click((_e, cx) => {
              cx.stop_propagation();
              view.op("url", { url: k.url });
            }),
          ),
        )
        .on_click(() => view.op("check", { i })),
    );
    if (k.open && k.log) {
      const body = k.log.text
        ? div().rounded(6).bg(p.term_bg).border_1().border_color(p.card_line).px(10).py(8).font_family(th.fonts.mono).text_size(11).line_height("16px").text_color(p.fg2).whitespace_normal().child(k.log.text)
        : k.log.muted
          ? muted(k.log.muted, p)
          : dots(`log-${i}`, t("git.loading"));
      list = list.child(div().pl(22).pb(6).child(body));
    }
  });
  if (c.failed > 0) list = list.child(row().pt(4).child(btnIcon("pr-fix-checks", "sparkles", t("pr.fix_checks"), "secondary", true, th).on_click(() => view.op("fix_checks"))));
  return list;
}

function feedback(view, d, th) {
  const p = th.colors;
  let c = col()
    .gap(8)
    .child(row().gap(6).child(sectionLabel(t("sc.feedback"), p)).child(div().flex_1()).child(iconButton("sc-comments-refresh", "refresh-cw", t("common.refresh"), 22, 12, p).on_click(() => view.op("comments_refresh"))));
  const cm = d.comments;
  if (!cm) return c;
  if (cm.loading) return c.child(dots("comments-loading", t("git.loading")));
  if (cm.error) return c.child(muted(cm.error, p));
  if (cm.items.length === 0) c = c.child(muted(t("sc.no_feedback"), p));
  cm.items.forEach((g, i) => {
    c = c.child(comment(view, d, g, i, th));
  });
  if (cm.toggle) c = c.child(btn("sc-resolved", cm.toggle, "ghost", true, th).on_click(() => view.op("show_resolved")));
  return c;
}

function comment(view, d, g, i, th) {
  const p = th.colors;
  const reply = g.replying
    ? col()
        .gap(6)
        .child(field(view, `pr-reply-${g.key}`, { value: d.reply.text, rev: d.reply.rev, placeholder: t("pr.reply_placeholder"), multiline: true, rows: 2, max_rows: 6, autofocus: true, onChange: (text) => view.op("reply_text", { text }), onEscape: () => view.op("reply_cancel") }))
        .child(
          row()
            .gap(6)
            .child(div().flex_1())
            .child(
              btn(`pr-reply-cancel-${i}`, t("common.cancel"), "ghost", true, th).on_click((_e, cx) => {
                cx.stop_propagation();
                view.op("reply_cancel");
              }),
            )
            .child(
              btn(`pr-reply-send-${i}`, t("pr.reply_send"), "primary", true, th).on_click((_e, cx) => {
                cx.stop_propagation();
                view.op("reply_send");
              }),
            ),
        )
    : hit(`pr-reply-link-${i}`)
        .text_size(11)
        .text_color(p.accent_text)
        .cursor_pointer()
        .hover((s) => s.text_color(p.fg))
        .child(t("pr.reply"))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          view.op("reply_open", { key: g.key });
        });
  return hit(`sc-comment-${i}`)
    .flex()
    .flex_row()
    .items_start()
    .gap(8)
    .p(8)
    .rounded(8)
    .border_1()
    .border_color(g.on ? p.accent : p.card_line)
    .cursor_pointer()
    .hover((s) => s.bg(p.hover))
    .child(div().pt(2).child(checkBox(g.on, th)))
    .child(
      col()
        .flex_1()
        .min_w_0()
        .gap(4)
        .child(
          row()
            .gap(6)
            .text_size(11)
            .text_color(p.fg3)
            .child(div().flex_none().font_weight(MEDIUM).text_color(p.fg2).child(g.author))
            .when(!!g.place, (x) => x.child(div().min_w_0().truncate().font_family(th.fonts.mono).child(g.place)))
            .when(g.outdated, (x) => x.child(tag(t("sc.outdated"), "neutral", p)))
            .when(g.resolved, (x) => x.child(tag(t("sc.resolved"), "ok", p))),
        )
        .child(div().text_size(12).line_height("18px").text_color(p.fg).whitespace_normal().child(g.body))
        .when(!!g.replies, (x) => x.child(div().text_size(11).text_color(p.fg3).child(g.replies)))
        .child(reply),
    )
    .on_click(() => view.op("pick", { key: g.key }));
}

function files(view, m, d, th) {
  const p = th.colors;
  const f = d.files;
  if (f.loading) return dots("pr-files-loading", t("git.loading"));
  if (f.error) return muted(f.error, p);
  let c = col().gap(1).child(row().pb(4).child(sectionLabel(f.ready.label, p)));
  f.ready.items.forEach((x, i) => {
    c = c.child(
      hit(`pr-file-${i}`)
        .h(26)
        .px(6)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .rounded(6)
        .cursor_pointer()
        .when(x.sel, (y) => y.bg(p.sel))
        .when(!x.sel, (y) => y.hover((s) => s.bg(p.hover)))
        .when(x.viewed, (y) => y.opacity(0.6))
        .child(
          withTip(div().id(`pr-viewed-${i}`).child(checkBox(x.viewed, th)), t("pr.viewed")).on_click((_e, cx) => {
            cx.stop_propagation();
            view.op("viewed", { path: x.path });
          }),
        )
        .child(pathLabel(x.path, p).flex_1().text_size(12))
        .child(nums(x.added, x.removed, th))
        .on_click(() => view.op("pr_file", { path: x.path })),
    );
  });
  if (!m.wide && d.file_sel) c = c.child(Native.new("pr-file-diff", { kind: "ch_diff", p: m.p, which: "pr" }));
  return c;
}

function timeline(view, d, th) {
  const p = th.colors;
  const tl = d.timeline;
  if (tl.loading) return dots("pr-tl-loading", t("git.loading"));
  if (tl.error) return muted(tl.error, p);
  let c = col().gap(10);
  if (tl.ready.length === 0) c = c.child(muted(t("pr.no_activity"), p));
  tl.ready.forEach((it, i) => {
    let e = col()
      .gap(4)
      .child(row().gap(6).text_size(11).text_color(p.fg3).child(person(it.actor, 16)).child(div().flex_none().font_weight(MEDIUM).text_color(p.fg2).child(it.actor)).child(div().min_w_0().truncate().child(it.event)).child(div().flex_none().child(it.when)));
    if (it.detail) e = e.child(div().pl(22).text_size(12).line_height("18px").text_color(p.fg).whitespace_normal().child(it.detail));
    if (it.comment !== null && it.comment !== undefined) {
      let reacts = row()
        .pl(22)
        .gap(4)
        .child(hit(`pr-react-${i}`).text_size(11).text_color(p.fg3).cursor_pointer().hover((s) => s.text_color(p.fg)).child(t("pr.react")).on_click(() => view.op("react_open", { id: it.comment })));
      if (it.react) {
        d.reactions.forEach((r, j) => {
          reacts = reacts.child(hit(`pr-react-pick-${i * 10 + j}`).px(3).rounded(4).cursor_pointer().hover((s) => s.bg(p.hover)).child(r.glyph).on_click(() => view.op("react", { id: it.comment, content: r.content })));
        });
      }
      e = e.child(reacts);
    }
    c = c.child(e);
  });
  return c.child(
    col()
      .gap(6)
      .pt(6)
      .child(field(view, "pr-comment", { value: d.comment.text, rev: d.comment.rev, placeholder: t("pr.comment_placeholder"), multiline: true, rows: 2, max_rows: 8, onChange: (text) => view.op("comment_text", { text }) }))
      .child(row().child(div().flex_1()).child(btn("pr-comment-send", t("pr.comment"), "primary", true, th).on_click(() => view.op("comment_send")))),
  );
}

