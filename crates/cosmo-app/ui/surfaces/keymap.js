// The keymap overlay (Ctrl+/, Cmd+/ on macOS): every shortcut, grouped.
// The same list is Settings › Shortcuts. Typing filters it live (`/`
// starts, Backspace edits, Ctrl+U clears, Escape clears, then closes).
//
// Asks `keymap.groups` ({ filter } -> [{ title, rows: [{ label, keys }] }]).
// Props: { viewport_h }. Callbacks: close().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { col, ico, modal, probe, row, sectionLabel } from "../lib/kit.js";
import { closeButton, kbd, modalHeader } from "../lib/shell.js";

export default class Keymap extends Surface {
  setup(cx) {
    this.filter = "";
    // Typing goes here from the moment it opens.
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  key(e, cx) {
    const m = e.modifiers;
    switch (e.key) {
      case "escape":
        if (this.filter === "") {
          this.emit("close");
          return;
        }
        this.filter = "";
        break;
      case "backspace":
        this.filter = this.filter.slice(0, -1);
        break;
      default:
        if (e.key === "u" && m.control) {
          this.filter = "";
          break;
        }
        if (m.control || m.alt || m.platform) return;
        if (e.key === "/" && this.filter === "") return;
        if (e.key === "space") this.filter += " ";
        else if (e.key_char && !/[\u0000-\u001f\u007f]/.test(e.key_char)) this.filter += e.key_char;
        else return;
    }
    cx.stop_propagation();
    cx.notify();
  }

  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const groups = this.query("keymap.groups", { filter: this.filter }) ?? [];
    // The list fits the window: the overlay sits `top` px down (as the
    // app places it), under a 52 px header and the 46 px filter row.
    const vh = this.props().viewport_h ?? 800;
    const top = Math.min(120, Math.max((vh - 560) / 2, 24));
    const listMax = Math.max(160, Math.min(720, vh - top - 16 - 52 - 46 - 8));
    const typed = this.filter !== "";

    const field = row()
      .h(34)
      .mx(20)
      .mt(12)
      .px(10)
      .gap(8)
      .flex_none()
      .rounded(6)
      .bg(p.bg_sunk)
      .shadow(typed ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line }])
      .child(ico("search", 13, typed ? p.fg2 : p.fg3))
      .child(
        typed
          ? row()
              .flex_1()
              .min_w_0()
              .text_size(13)
              .text_color(p.fg)
              .child(div().min_w_0().truncate().child(this.filter))
              // Where the next letter goes.
              .child(div().w(1.5).h(16).ml(1).flex_none().bg(p.accent))
          : div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg3).child(t("keymap.filter_hint")),
      );

    const columns = groups.map((g) =>
      col()
        .w(268)
        .min_w_0()
        .gap(2)
        .child(div().pb(6).child(sectionLabel(g.title, p)))
        .children(
          g.rows.map((r, i) =>
            row()
              .id(`km-${g.title}-${i}`)
              .h(30)
              .gap(12)
              // A label cut short shows whole on hover.
              .when(r.label.length + r.keys.length > 34, (d) => d.tooltip(`${r.label} \u00b7 ${r.keys}`))
              .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(r.label))
              .child(kbd(r.keys, th)),
          ),
        ),
    );

    return probe(modal(th).id("keymap"), "keymap")
      .w(920)
      .min_h_0()
      .flex_shrink(1)
      .track_focus(this.focus)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(modalHeader(t("keymap.title"), ico("keyboard", 16, p.accent_text), [], closeButton("keymap-close", t("common.close"), p).on_click(() => this.emit("close")), p))
      .child(field)
      .child(
        div()
          .id("keymap-scroll")
          .max_h(listMax)
          .min_h_0()
          .flex_shrink(1)
          .overflow_y_scrollbar()
          .child(
            groups.length === 0
              ? div().px(20).pt(16).pb(20).text_size(13).text_color(p.fg3).child(t("keymap.no_match"))
              : row().items_start().flex_wrap().gap(32).px(20).pt(16).pb(20).children(columns),
          ),
      );
  }
}
