// The command palette (Ctrl+K) and, in jump mode, the Worktree Jump
// Palette (Ctrl+Shift+J): rows in groups with key hints. The query takes the
// keyboard when it opens; Enter runs the keyboard's row. The matching
// and ranking are Rust's. The list is virtual and follows the keyboard.
//
// Props: see `palette.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { col, field, ico, modal, probe, row, sectionLabel, statusDot } from "../lib/kit.js";
import { agentGlyph, focusPoint } from "../lib/tasks.js";
import { kbd } from "../lib/shell.js";

const HEAD = 32;
const ROW = 36;
/** The list's most height (the dialog is 520 px at most). */
const MAX_LIST = 520 - 56 - 40;

export default class Palette extends Surface {
  setup() {
    this.scroll = VirtualListScrollHandle.new();
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  /** Move the keyboard's row by `by`, keeping it (and its group's title) in view. */
  move(by, s) {
    if (s.count === 0) return;
    const n = Math.max(0, Math.min(s.count - 1, s.selected + by));
    const at = s.rows.findIndex((r) => r.kind === "item" && r.n === n);
    if (at >= 0) this.scroll.scroll_to_item(at > 0 && s.rows[at - 1].kind === "head" ? at - 1 : at);
    this.do("select", { n });
  }

  key(e, cx, s) {
    const m = e.modifiers;
    switch (e.key) {
      case "escape":
        this.do("close");
        break;
      case "down":
        this.move(1, s);
        break;
      case "up":
        this.move(-1, s);
        break;
      case "tab":
        if (!s.jump) return;
        this.do("tab");
        break;
      case "backspace":
        // The field deletes too: only an empty query clears the filter.
        this.do("backspace");
        return;
      default:
        if (s.jump && (m.control || m.platform) && /^[1-6]$/.test(e.key)) {
          this.do("recent", { n: Number(e.key) });
          break;
        }
        return;
    }
    cx.stop_propagation();
  }

  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.rows) return div();

    const sizes = s.rows.map((r) => (r.kind === "head" ? HEAD : ROW));
    const total = sizes.reduce((a, b) => a + b, 0);
    const listH = Math.min(total + 8, MAX_LIST);
    const body =
      s.rows.length === 0
        ? div().px(20).py(16).text_size(13).text_color(p.fg3).child(t("palette.no_results"))
        : div()
            .relative()
            .h(listH)
            .flex_none()
            .py(4)
            .child(
              v_virtual_list(
                "palette-list",
                s.rows.length,
                sizes,
                (i) => (s.rows[i].kind === "head" ? `h-${i}` : s.rows[i].key),
                (range) => s.rows.slice(range.start, range.end).map((r) => (r.kind === "head" ? this.head(r, p) : this.item(r, s, th))),
              )
                .track_scroll(this.scroll)
                .h(listH - 8),
            )
            .child(Scrollbar.vertical("palette-list").absolute().inset_0());

    const top = row()
      .h(56)
      .flex_none()
      .px(16)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(ico("search", 16, p.fg3))
      .when(!!s.scope, (d) =>
        d.child(row().flex_none().h(22).px(8).gap(4).rounded(11).bg(p.hover).text_size(12).text_color(p.fg2).max_w(200).child(ico("layers", 12, p.fg3)).child(div().min_w_0().truncate().child(s.scope ?? ""))),
      )
      .child(
        div()
          .flex_1()
          .min_w_0()
          .child(
            field(this, "palette", {
              look: "bare",
              size: "large",
              placeholder: s.placeholder,
              autofocus: true,
              onChange: (text) => this.do("query", { text }),
              onEnter: () => this.do("enter"),
            }),
          ),
      )
      .when(s.jump, (d) => d.child(div().flex_none().text_size(11).text_color(p.fg3).child(t("jump.tab_hint"))))
      .child(kbd("Esc", th));

    const foot = row()
      .h(40)
      .flex_none()
      .px(16)
      .gap(16)
      .border_t_1()
      .border_color(p.line)
      .text_size(12)
      .text_color(p.fg3)
      .child(row().gap(4).child(kbd("↑", th)).child(kbd("↓", th)))
      .child(row().gap(6).child(kbd("↵", th)).child(t("palette.open")))
      .child(row().gap(6).child(kbd("Esc", th)).child(t("common.close")));

    return probe(modal(th).id("palette"), "palette")
      .w(640)
      .max_h(520)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => this.key(e, cx, s))
      .child(focusPoint("palette"))
      .child(top)
      .child(col().flex_1().min_h_0().child(body))
      .child(foot);
  }

  head(r, p) {
    return div().h(HEAD).px(12).pt(12).pb(4).child(sectionLabel(r.label, p));
  }

  item(r, s, th) {
    const p = th.colors;
    const sel = r.n === s.selected;
    const lead = r.status ? statusDot(r.status, p) : ico(r.icon, 16, p.fg2);
    return probe(div().id(r.key), r.key)
      .h(ROW)
      .mx(8)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .cursor_pointer()
      .whitespace_nowrap()
      .when(sel, (d) => d.bg(p.sel))
      .when(!sel, (d) => d.hover((h) => h.bg(p.hover)))
      .child(div().w(16).flex_none().flex().justify_center().child(lead))
      .child(
        row()
          .flex_1()
          .min_w_0()
          .gap(6)
          .child(div().flex_shrink(0).max_w(380).truncate().text_size(13).text_color(p.fg).child(r.label))
          .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg3).child(r.detail)),
      )
      .when(!!r.glyph, (d) => d.child(agentGlyph(r.key, r.glyph ?? "", 16)))
      .when(!!r.hint, (d) => d.child(r.kbd ? kbd(r.hint, th) : div().flex_none().text_size(12).text_color(p.fg3).child(r.hint)))
      .on_click(() => this.do("pick", { ix: r.ix }));
  }
}
