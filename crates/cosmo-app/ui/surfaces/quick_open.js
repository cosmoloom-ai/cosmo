// Quick Open (Ctrl+P / Cmd+P): files of the checkout ranked by recency and
// the fuzzy score (Rust's); `path:line[:column]` opens at the place. Rows
// lead with the file name; the folder is cut short (the whole path on
// hover). Git-ignored files come after the tracked ones. The query takes the
// keyboard when it opens; the list is virtual and follows the keyboard.
//
// Props: see `editor/quick_open.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { QUICK, SLOW, enter, fade, field, ico, kbd, modal, probe, row, sectionLabel, shield } from "../lib/kit.js";
import { focusPoint } from "../lib/tasks.js";

const HEAD = 30;
const ROW = 32;
const MAX_LIST = 520 - 52;

export default class QuickOpen extends Surface {
  setup() {
    this.scroll = VirtualListScrollHandle.new();
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  /** The list: rows, with the ignored files' title before the first of them. */
  rows(s) {
    const out = [];
    let ignored = false;
    s.rows.forEach((r, ix) => {
      if (r.ignored && !ignored) {
        ignored = true;
        out.push({ head: true });
      }
      out.push({ ...r, ix });
    });
    return out;
  }

  key(e, cx, s, rows) {
    let by = 0;
    if (e.key === "escape") {
      this.do("close");
    } else if (e.key === "down") by = 1;
    else if (e.key === "up") by = -1;
    else return;
    if (by !== 0 && s.rows.length > 0) {
      const n = Math.max(0, Math.min(s.rows.length - 1, s.selected + by));
      const at = rows.findIndex((r) => !r.head && r.ix === n);
      if (at >= 0) this.scroll.scroll_to_item(at > 0 && rows[at - 1].head ? at - 1 : at);
      this.do("select", { n });
    }
    cx.stop_propagation();
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.rows) return div();
    const rows = this.rows(s);
    const sizes = rows.map((r) => (r.head ? HEAD : ROW));
    const listH = Math.min(sizes.reduce((a, b) => a + b, 0) + 8, MAX_LIST);

    const list =
      rows.length === 0
        ? div().px(20).py(16).text_size(13).text_color(p.fg3).child(t("quick_open.none"))
        : div()
            .relative()
            .h(listH)
            .flex_none()
            .py(4)
            .child(
              v_virtual_list(
                "qo-list",
                rows.length,
                sizes,
                (i) => (rows[i].head ? "ignored" : rows[i].path),
                (range) => rows.slice(range.start, range.end).map((r) => (r.head ? div().h(HEAD).px(20).pt(10).pb(4).child(sectionLabel(t("quick_open.ignored"), p)) : this.item(r, s, th))),
              )
                .track_scroll(this.scroll)
                .h(listH - 8),
            )
            .child(Scrollbar.vertical("qo-list").absolute().inset_0());

    const box = probe(modal(th).id("quick-open"), "quick-open")
      .w(640)
      .max_h(520)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => this.key(e, cx, s, rows))
      .child(focusPoint("quick-open"))
      .child(
        row()
          .h(52)
          .flex_none()
          .px(16)
          .gap(12)
          .border_b_1()
          .border_color(p.line)
          .child(ico("search", 16, p.fg3))
          .child(
            div()
              .flex_1()
              .min_w_0()
              .child(
                field(this, "quick-open", {
                  look: "bare",
                  size: "large",
                  placeholder: t("quick_open.placeholder"),
                  autofocus: true,
                  onChange: (text) => this.do("query", { text }),
                  onEnter: () => this.do("enter"),
                }),
              ),
          )
          .child(kbd("Esc", th)),
      )
      .child(list);

    // The scrim fades in; the dialog rises 8 px into place, as every
    // dialog of the window's overlay layer (the palette's) does.
    return fade(
      this,
      cx,
      div()
        .size_full()
        .bg(p.scrim)
        .flex()
        .flex_col()
        .items_center()
        .child(shield("qo-shield"))
        .child(probe(div().id("qo-scrim").absolute().inset_0(), "qo-scrim").on_click(() => this.do("close")))
        .child(div().mt(96).max_h_full().flex().flex_col().min_h_0().pb(16).child(enter(this, cx, box, "quick-open-in", 0, 8, SLOW))),
      "quick-open-scrim-in",
      QUICK,
    );
  }

  item(r, s, th) {
    const p = th.colors;
    const sel = r.ix === s.selected;
    return probe(div().id(`qo-${r.ix}`), `qo-${r.ix}`)
      .h(ROW)
      .mx(8)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(10)
      .rounded(8)
      .cursor_pointer()
      .whitespace_nowrap()
      .when(sel, (d) => d.bg(p.sel))
      .when(!sel, (d) => d.hover((h) => h.bg(p.hover)))
      .child(ico("file", 14, r.ignored ? p.fg4 : p.fg3))
      .tooltip(r.path)
      .child(div().flex_shrink(0).max_w(360).truncate().text_size(13).text_color(r.ignored ? p.fg3 : p.fg).child(r.name))
      .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg3).child(r.dir))
      .on_click(() => this.do("pick", { ix: r.ix }));
  }
}
