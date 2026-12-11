// Task sources and forges beside GitHub, inside the Git place: a source bar
// over Issues (the repository's own issues, GitHub Projects, Linear, Jira)
// with filters, search, Load more and New issue; a list and a detail panel
// that edits the issue (status, assignee, priority), comments, starts a
// task or makes a worktree. GitHub Projects is a kanban board (drop a card
// on a column to set its Status). Other forges take over Pull requests and
// CI (reviews with checks and discussion, pipelines with job traces).
//
// Reads the `sources` topic: what Rust built, ready to draw (rows, menus,
// panels). Every control sends do({ op, arg }); fields send search({ text }),
// draft({ which, text }) and comment / create with their text.

import { Native, t } from "cosmo";
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btn, btnIcon, busy, chip, col, cutText, empty, field, fieldText, hit, ico, iconButton, menuRow, muted, row, sectionLabel, seg, segmented, tag } from "../lib/kit.js";
import { pick, toggleMenu, viewMenu } from "../lib/places.js";

function person(name, size) {
  return Native.new(`person-${name}-${size}`, { kind: "place_person", name, size });
}

export default class Sources extends Surface {
  setup() {
    this.menu = null;
  }

  do(op, arg) {
    this.emit("do", { op, arg: arg === undefined || arg === null ? "" : String(arg) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.state("sources");
    if (!s || s.mode === "hidden") return div();
    const bar = this.bar(s, th, cx);
    if (s.mode === "bar") return div().w_full().flex_none().child(bar);
    return col()
      .size_full()
      .child(bar)
      .child(
        row()
          .flex_1()
          .min_h_0()
          .items_start()
          .child(
            // The list and the detail panel shrink to 200 / 220 px in a
            // narrow page before anything is cut.
            col()
              .flex_1()
              .min_w(200)
              .h_full()
              .when(s.connect_hint, (d) =>
                d.child(
                  row()
                    .px(20)
                    .py(8)
                    .gap(8)
                    .border_b_1()
                    .border_color(p.sheet_line)
                    .child(div().flex_1().text_size(12).text_color(p.fg3).child(t("int.forge_connect_hint")))
                    .child(btn("src-forge-connect", t("int.open_integrations"), "secondary", true, th).on_click(() => this.do("connect"))),
                ),
              )
              .when(!!s.form, (d) => d.child(this.form(s, th, cx)))
              .child(div().flex_1().min_h_0().child(this.body(s.body, th))),
          )
          .when(!!s.panel, (d) => d.child(this.panel(s.panel, s, th, cx))),
      );
  }

  /** A dropdown chip with its menu. */
  dropdown(dd, th, cx) {
    const p = th.colors;
    let c = col().flex_none().child(chip(`dd-${dd.key}`, dd.label, null, true, p).child(ico("chevron-down", 12, p.fg4)).on_click((_e, cx) => toggleMenu(this, dd.key, cx)));
    if (this.menu === dd.key) c = c.child(viewMenu(this, cx, dd.key, dd.items.map((it) => menuRow(it.id, null, it.label, th.colors, { selected: it.on }).on_click(pick(this, () => this.do(it.op, it.arg)))), dd.width, th));
    return c;
  }

  bar(s, th, cx) {
    const p = th.colors;
    const b = s.bar;
    let r = row().h(44).flex_none().px(16).gap(8).border_b_1().border_color(p.sheet_line);
    if (b.segs) {
      let segs = segmented(p);
      for (const sg of b.segs) segs = segs.child(seg(sg.id, "", sg.on, th).child(ico(sg.icon, 12, sg.on ? p.fg2 : p.fg3)).child(sg.label).on_click(() => this.do("source", sg.source)));
      r = r.child(segs);
    } else if (b.forge) {
      r = r.child(row().gap(6).min_w_0().text_size(13).text_color(p.fg2).child(ico("git-merge", 14, p.fg3)).child(div().min_w_0().truncate().child(b.forge)));
    }
    if (s.mode === "bar") return r.child(div().flex_1());
    r = r.children(b.dropdowns.map((dd) => this.dropdown(dd, th, cx)));
    if (b.gl) {
      r = r.child(
        segmented(p)
          .child(seg("gl-open", t("int.open_issues"), !b.gl.mine, th).on_click(() => this.do("gl_mine", "0")))
          .child(seg("gl-mine", t("int.assigned_to_me"), b.gl.mine, th).on_click(() => this.do("gl_mine", "1"))),
      );
    }
    r = r.child(div().flex_1());
    if (b.searchable) {
      r = r
        .child(div().w(220).flex_shrink(1).min_w(120).child(field(this, "src-search", { placeholder: t("int.search"), onChange: (text) => this.emit("search", { text }), onEnter: () => this.do("refresh") })))
        .child(btnIcon("src-new", "plus", t("int.new_issue"), "secondary", true, th).on_click(() => this.do("new_issue")));
    }
    return r.child(iconButton("src-refresh", "refresh-cw", t("common.refresh"), 28, 14, p).on_click(() => this.do("refresh")));
  }

  form(s, th, cx) {
    const p = th.colors;
    const f = s.form;
    const tk = `ni-title-${f.n}`;
    const bk = `ni-body-${f.n}`;
    return col()
      .flex_none()
      .m(12)
      .p(12)
      .gap(8)
      .rounded(8)
      .border_1()
      .border_color(p.line_strong)
      .bg(p.bg_side)
      .child(
        row()
          .gap(8)
          .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("int.new_issue")))
          .child(this.dropdown(f.picker, th, cx))
          .when(!!f.kind, (d) => d.child(tag(f.kind, "neutral", p))),
      )
      .child(field(this, tk, { value: f.title, placeholder: t("issue.title"), onChange: (text) => this.emit("draft", { which: "title", text }) }))
      .child(field(this, bk, { value: f.body, placeholder: t("issue.body"), multiline: true, rows: 4, max_rows: 12, onChange: (text) => this.emit("draft", { which: "body", text }) }))
      .child(
        row()
          .gap(6)
          .child(div().flex_1())
          .child(btn("ni-cancel", t("common.cancel"), "ghost", true, th).on_click(() => this.do("ni_cancel")))
          .child(btn("ni-create", t("int.create"), "primary", true, th).when(s.acting, (d) => d.opacity(0.5)).on_click(() => this.emit("create", { title: fieldText(this, tk), body: fieldText(this, bk) }))),
      );
  }

  meta(m, th) {
    const p = th.colors;
    switch (m.kind) {
      case "tag":
        return tag(m.text, m.tone, p);
      case "mono":
        return div().flex_none().font_family(th.fonts.mono).child(m.text);
      case "ref":
        return row().h(20).px(6).gap(4).rounded(4).flex_none().max_w(180).font_family(th.fonts.mono).text_size(11).text_color(p.fg2).border_1().border_color(p.line_strong).child(ico("git-branch", 11, p.fg3)).child(div().min_w_0().truncate().child(m.text));
      default:
        return div().flex_none().child(m.text);
    }
  }

  body(b, th) {
    const p = th.colors;
    switch (b.kind) {
      case "loading":
        return div().p(24).child(busy(t("git.loading"), p));
      case "failed":
        return empty(b.icon, b.message, "", p);
      case "empty":
        return empty(b.icon, b.title, b.hint, p);
      case "connect":
        return col()
          .size_full()
          .items_center()
          .justify_center()
          .gap(12)
          .child(div().w_full().flex_none().child(empty(b.icon, b.title, t("int.connect_hint"), p)))
          .child(btn("src-connect", b.button, "primary", false, th).on_click(() => this.do("connect")));
      case "board":
        return this.board(b, th);
      default: {
        let c = hit(b.id).size_full().overflow_y_scrollbar();
        if (b.note) c = c.child(row().px(20).py(8).gap(6).border_b_1().border_color(p.sheet_line).child(ico("info", 12, p.fg3)).child(div().text_size(12).text_color(p.fg3).child(b.note)));
        c = c.children(
          b.rows.map((r) =>
            hit(r.id)
              .min_h(52)
              .flex()
              .flex_row()
              .items_center()
              .gap(12)
              .px(20)
              .py(8)
              .border_b_1()
              .border_color(p.sheet_line)
              .cursor_pointer()
              .when(r.sel, (d) => d.bg(p.sel))
              .when(!r.sel, (d) => d.hover((x) => x.bg(p.hover)))
              .child(ico(r.icon, 16, p[r.color] ?? p.fg3))
              .child(col().flex_1().min_w_0().gap(2).child(cutText(r.title, p)).child(row().gap(6).min_w_0().overflow_hidden().text_size(12).text_color(p.fg3).children(r.meta.map((m) => this.meta(m, th)))))
              .on_click(() => this.do(r.op, r.arg)),
          ),
        );
        if (b.more) c = c.child(row().p(12).justify_center().child(btn("lin-more", t("int.load_more"), "secondary", true, th).on_click(() => this.do("lin_more"))));
        return c;
      }
    }
  }

  board(b, th) {
    const p = th.colors;
    const cols = b.cols.map((c) =>
      Native.new(`pcol-${c.i}`, { kind: "sources_drop", status: c.status ?? "", none: c.status === null }).child(
        col()
          .id(`pcol-${c.i}`)
          .w(260)
          .h_full()
          .rounded(8)
          .bg(p.bg_side)
          .p(8)
          .gap(6)
          .overflow_y_scrollbar()
          .child(row().gap(6).px(4).pb(4).child(div().min_w_0().truncate().text_size(12).font_weight(SEMIBOLD).text_color(p.fg).child(c.name)).child(div().text_size(12).text_color(p.fg3).child(String(c.cards.length))))
          .children(
            c.cards.map((k) =>
              Native.new(`pcard-drag-${k.sel}`, { kind: "sources_card", item: k.item, title: k.title }).child(
                hit(k.sel)
                  .p(8)
                  .rounded(6)
                  .bg(p.sheet)
                  .border_1()
                  .border_color(p.line)
                  .cursor_pointer()
                  .hover((d) => d.border_color(p.line_strong))
                  .when(!!k.url, (d) => d.on_click(() => this.do("open_url", k.url)))
                  .child(
                    row()
                      .items_start()
                      .gap(6)
                      .child(div().pt(2).child(ico(k.icon, 13, p[k.color] ?? p.fg3)))
                      .child(col().flex_1().min_w_0().gap(2).child(div().text_size(12).line_height("18px").text_color(p.fg).whitespace_normal().child(k.title)).when(!!k.meta, (d) => d.child(div().text_size(11).text_color(p.fg3).truncate().child(k.meta))))
                      .when(k.wt, (d) =>
                        d.child(
                          iconButton(`pc-wt-${k.item}`, "git-branch", t("int.create_worktree"), 22, 12, p).on_click((_e, cx) => {
                            cx.stop_propagation();
                            this.do("card_wt", k.item);
                          }),
                        ),
                      ),
                  ),
              ),
            ),
          ),
      ),
    );
    return div().id("board").size_full().overflow_x_scrollbar().child(row().h_full().items_start().gap(10).p(12).children(cols));
  }

  panel(pn, s, th, cx) {
    const p = th.colors;
    const frame = col().w(400).min_w(220).flex_shrink(1).h_full().border_l_1().border_color(p.sheet_line);
    if (pn.kind === "loading") return frame.p(20).child(busy(t("git.loading"), p));
    if (pn.kind === "failed") return frame.child(empty("circle-alert", pn.message, "", p));
    let header = col()
      .gap(10)
      .child(
        row()
          .items_start()
          .gap(8)
          .child(div().flex_1().min_w_0().text_size(15).line_height("22px").font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(pn.title))
          .when(!!pn.url, (d) => d.child(iconButton("src-open", "external-link", t("git.open_browser"), 24, 13, p).on_click(() => this.do("open_url", pn.url)))),
      )
      .child(row().flex_wrap().gap(6).text_size(12).text_color(p.fg3).children(pn.meta.map((m) => this.meta(m, th))));
    if (pn.dropdowns.length > 0) header = header.child(row().flex_wrap().gap(6).children(pn.dropdowns.map((dd) => this.dropdown(dd, th, cx))).children(pn.extra.map((a) => this.action(a, th))));
    if (pn.branch) header = header.child(row().gap(6).text_size(11).text_color(p.fg3).child(ico("git-branch", 11, p.fg3)).child(div().min_w_0().font_family(th.fonts.mono).truncate().child(pn.branch)));
    if (pn.actions.length > 0) header = header.child(row().flex_wrap().gap(6).children(pn.actions.map((a) => this.action(a, th))));
    const body = [];
    if (pn.text) body.push(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(pn.text));
    if (pn.checks) body.push(this.checks(pn.checks, th));
    if (pn.notes.length > 0) {
      body.push(
        col()
          .gap(10)
          .child(sectionLabel(t("git.comments"), p))
          .children(
            pn.notes.map((c) =>
              col()
                .gap(6)
                .child(row().gap(8).text_size(12).child(person(c.author, 18)).child(div().font_weight(MEDIUM).text_color(p.fg).child(c.author)).child(div().text_color(p.fg3).child(c.ago)))
                .when(!!c.body, (d) => d.child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(c.body))),
            ),
          ),
      );
    }
    if (pn.composer) {
      const key = `src-comment-${s.comment_n}`;
      body.push(
        col()
          .gap(6)
          .child(field(this, key, { multiline: true, rows: 2, max_rows: 8, placeholder: t("pr.comment_placeholder") }))
          .child(row().child(div().flex_1()).child(btn(pn.composer, t("pr.comment"), "primary", true, th).when(s.acting, (d) => d.opacity(0.5)).on_click(() => this.emit("comment", { text: fieldText(this, key) })))),
      );
    }
    return frame
      .child(col().flex_none().px(20).pt(16).pb(12).gap(8).border_b_1().border_color(p.sheet_line).child(header))
      .child(div().id(pn.id).flex_1().min_h_0().overflow_y_scrollbar().child(col().px(20).py(12).gap(16).children(body)));
  }

  action(a, th) {
    const p = th.colors;
    if (a.kind === "icon") return iconButton(a.id, a.icon, a.label, 24, 13, p).on_click(() => this.do(a.op, a.arg));
    const el = a.icon ? btnIcon(a.id, a.icon, a.label, a.kind, true, th) : btn(a.id, a.label, a.kind, true, th);
    return el.on_click(() => this.do(a.op, a.arg));
  }

  checks(ck, th) {
    const p = th.colors;
    let c = col().gap(4).child(sectionLabel(t("int.checks"), p));
    ck.forEach((k, i) => {
      const icon = { pass: ["circle-check", p.st_done], fail: ["circle-x", p.st_err], pending: ["circle-dashed", p.st_wait_text] }[k.state] ?? ["minus", p.fg3];
      c = c.child(
        hit(`chk-${i}`)
          .h(28)
          .px(6)
          .flex()
          .flex_row()
          .items_center()
          .gap(8)
          .rounded(6)
          .cursor_pointer()
          .hover((d) => d.bg(p.hover))
          .child(ico(icon[0], 14, icon[1]))
          .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg).child(k.label))
          .when(k.bridge, (d) => d.child(tag(t("int.child_pipeline"), "neutral", p)))
          .when(!!k.url, (d) => d.child(iconButton(`chk-open-${i}`, "external-link", t("git.open_browser"), 22, 12, p).on_click((_e, cx) => {
            cx.stop_propagation();
            this.do("open_url", k.url);
          })))
          .on_click(() => this.do("trace", k.id)),
      );
      if (k.trace) {
        c = c.child(
          k.trace.kind === "log"
            ? div().id(`trace-${i}`).max_h(320).overflow_y_scrollbar().p(8).rounded(6).bg(p.bg_sunk).font_family(th.fonts.mono).text_size(11).text_color(p.fg2).whitespace_normal().child(k.trace.text)
            : k.trace.kind === "busy"
              ? busy(t("git.loading"), p)
              : muted(k.trace.text, p),
        );
      }
    });
    return c;
  }
}
