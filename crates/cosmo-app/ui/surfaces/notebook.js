// A Jupyter notebook in the code viewer: the toolbar (run all, interrupt,
// restart, clear outputs, add a code or Markdown cell, the kernel's state and
// the Python it runs), the trust / missing-kernel / notice banners, and the
// cells: the run count in the gutter, the cell's kind and its tools on hover
// (run, change kind, move, delete), its body and its outputs. A click picks a
// cell; a code cell's source (or a Markdown cell's double click) edits it;
// Ctrl+Enter runs, Shift+Enter runs and goes on, Escape stops editing.
//
// Rust (`editor/notebook_view.rs`) keeps the notebook and the kernel; its
// natives draw a cell's body (`notebook_cell`: its editor, its coloured
// code, its Markdown) and outputs (`nb_outputs`), and the run keys
// (`nb_frame`).
//
// Props: see `Props` in `editor/notebook_view.rs`. Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Scrollbar } from "gpui-base";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { btn, btnIcon, col, dot, empty, floatMenu, ico, iconButton, menuRow, probe, row, withAlpha } from "../lib/kit.js";

export default class Notebook extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.owner === undefined) return div();
    this.s = s;
    let body;
    if (s.loaded) {
      const list = col()
        .w_full()
        .max_w(1100)
        .mx_auto()
        .px(16)
        .py(12)
        .gap(4)
        .children(s.cells.map((c) => this.cell(c, th)))
        .when(s.cells.length === 0, (d) => d.child(div().h(200).child(empty("book-open", t("nb.empty"), t("nb.empty_hint"), p))));
      body = div()
        .flex_1()
        .min_h_0()
        .relative()
        .child(div().id("nb-cells").size_full().overflow_y_scroll().child(list))
        .child(Scrollbar.vertical("nb-cells").absolute().inset_0());
    } else if (s.error) {
      body = empty("triangle-alert", t("nb.unreadable"), s.error, p);
    } else {
      body = div().flex_1();
    }
    return Native.new(`nb-frame-${s.owner}`, { kind: "nb_frame", owner: s.owner })
      .child(div().size_full().flex().flex_col().bg(p.sheet).child(this.toolbar(s, th, cx)).children(this.banners(s, th)).child(body));
  }

  toolbar(s, th, cx) {
    const p = th.colors;
    const pyMenu = s.py_menu && s.py_menu.length ? floatMenu(this, cx, "nb-py-menu", s.py_menu.map((py, i) => menuRow(`nb-py-${i}`, null, py.label, p, { trail: null, selected: py.on }).on_click(() => this.do("py", { i }))), 260, th, () => this.do("py_close"), { priority: 3 }) : null;
    // The actions wrap onto a second line in a narrow pane (a 1000 px
    // window with the sidebar open) instead of being squeezed or cut; the
    // kernel's status and the Python picker keep their place on the right.
    // They wrap as two groups (run, add); the separator belongs to the
    // second group and sits in the gap before it, so when that group starts
    // the second line the separator falls outside the clipped row instead
    // of leading the line.
    // A group wider than the line wraps inside itself too.
    const run = row()
      .min_w_0()
      .flex_wrap()
      .gap(4)
      .child(btnIcon("nb-run-all", "play", t("nb.run_all"), "ghost", true, th).on_click(() => this.do("run_all")))
      .child(iconButton("nb-interrupt", "square", t("nb.interrupt"), 28, 13, p, () => this.do("interrupt")))
      .child(iconButton("nb-restart", "refresh-cw", t("nb.restart"), 28, 14, p, () => this.do("restart")))
      .child(btn("nb-clear", t("nb.clear_outputs"), "ghost", true, th).on_click(() => this.do("clear")));
    const add = row()
      .min_w_0()
      .flex_wrap()
      .relative()
      .gap(4)
      .child(div().absolute().left(-9).top(6).h(16).w(1).bg(p.sheet_line))
      .child(btnIcon("nb-add-code", "plus", t("nb.code"), "ghost", true, th).on_click(() => this.do("add", { code: true })))
      .child(btnIcon("nb-add-md", "plus", t("nb.markdown"), "ghost", true, th).on_click(() => this.do("add", { code: false })));
    const actions = row().flex_1().min_w_0().flex_wrap().gap_x(18).gap_y(4).overflow_hidden().child(run).child(add);
    const status = row().gap(6).min_w_0().max_w(200).text_size(12).text_color(p.fg3).whitespace_nowrap().child(dot(p[s.tone] ?? p.fg4, 7)).child(div().min_w_0().truncate().child(s.status)).tooltip(s.status);
    const python = col()
      .flex_none()
      .child(
        probe(div().id("nb-python"), "nb-python")
          .h(28)
          .min_w(90)
          .max_w(220)
          .px(10)
          .flex()
          .flex_row()
          .items_center()
          .gap(6)
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .text_color(p.fg)
          .shadow([{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
          .hover((d) => d.bg(p.hover))
          .child(div().flex_1().min_w_0().truncate().child(s.py_label))
          .child(ico("chevron-down", 12, p.fg4))
          .tooltip(s.py_label)
          .on_click(() => this.do("py_menu")),
      )
      .when(!!pyMenu, (d) => d.child(pyMenu));
    return row()
      .min_h(36)
      .flex_none()
      .px(12)
      .py(4)
      .gap(12)
      .border_b_1()
      .border_color(p.sheet_line)
      .child(actions)
      .child(row().flex_none().max_w("45%").gap(10).child(status).child(python));
  }

  banners(s, th) {
    const p = th.colors;
    const bar = (id) => probe(row().id(id), id).flex_none().px(16).py(8).gap(10).bg(p.bg_sunk).border_b_1().border_color(p.sheet_line).text_size(12).text_color(p.fg2);
    const text = (x) => div().flex_1().min_w_0().line_height("18px").whitespace_normal().child(x);
    const out = [];
    if (s.trust) {
      out.push(
        bar("nb-trust")
          .child(ico("shield-check", 14, p.st_wait))
          .child(text(s.trust))
          .child(btn("nb-trust-no", t("nb.cancel"), "ghost", true, th).on_click(() => this.do("trust_no")))
          .child(btn("nb-trust-yes", t("nb.trust_run"), "primary", true, th).on_click(() => this.do("trust_yes"))),
      );
    }
    if (s.missing) {
      out.push(
        bar("nb-missing")
          .child(ico("info", 14, p.t_blue))
          .child(text(s.missing))
          .child(s.installing ? div().text_color(p.fg3).child(t("nb.installing")) : btn("nb-install", t("nb.install"), "primary", true, th).on_click(() => this.do("install"))),
      );
    }
    if (s.notice) {
      out.push(bar("nb-notice").child(text(s.notice)).child(iconButton("nb-notice-x", "x", t("nb.dismiss"), 22, 12, p, () => this.do("notice_close"))));
    }
    return out;
  }

  cell(c, th) {
    const p = th.colors;
    const owner = this.s.owner;
    const group = `nb-cell-${c.uid}`;
    const tools = row()
      .gap(2)
      .when(!c.selected, (d) => d.invisible().group_hover(group, (s) => s.visible()))
      .when(c.code, (d) => d.child(iconButton(`nb-run-${c.uid}`, "play", t("nb.run"), 24, 12, p, () => this.do("run", { uid: c.uid }))))
      .child(btn(`nb-kind-${c.uid}`, t(c.code ? "nb.markdown" : "nb.code"), "ghost", true, th).on_click(() => this.do("kind", { uid: c.uid })))
      .when(!c.first, (d) => d.child(iconButton(`nb-up-${c.uid}`, "arrow-up", t("nb.move_up"), 24, 12, p, () => this.do("move", { uid: c.uid, by: -1 }))))
      .when(!c.last, (d) => d.child(iconButton(`nb-down-${c.uid}`, "arrow-down", t("nb.move_down"), 24, 12, p, () => this.do("move", { uid: c.uid, by: 1 }))))
      .child(iconButton(`nb-del-${c.uid}`, "delete", t("nb.delete"), 24, 12, p, () => this.do("delete", { uid: c.uid })));
    return probe(div().id(group), group)
      .group(group)
      .flex()
      .flex_row()
      .w_full()
      .gap(8)
      .px(8)
      .py(6)
      .rounded(8)
      .border_l_2()
      .border_color(c.selected ? p.accent : withAlpha(p.accent, 0))
      .when(c.selected, (d) => d.bg(withAlpha(p.accent, 0.04)))
      .on_click((e) => this.do("select", { uid: c.uid, double: e.click_count > 1 }))
      .child(div().w(48).flex_none().pt(8).text_right().font_family(th.fonts.mono).text_size(11).text_color(c.running ? p.st_wait : p.fg4).child(c.gutter))
      .child(
        col()
          .flex_1()
          .min_w_0()
          .gap(6)
          .child(row().h(24).gap(6).text_size(11).text_color(p.fg4).child(c.kind).child(div().flex_1()).child(tools))
          .child(Native.new(`nb-body-${c.uid}`, { kind: "notebook_cell", owner, uid: c.uid, editing: c.editing, selected: c.selected }))
          .when(c.outputs, (d) => d.child(Native.new(`nb-out-${c.uid}`, { kind: "nb_outputs", owner, uid: c.uid }))),
      );
  }
}
