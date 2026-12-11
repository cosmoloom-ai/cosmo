// In-app confirmation: a small modal over the whole window (never an OS
// dialog). `ui::confirm_dialog` places it in a full-window layer while its
// caller is asking. Props: { title, body, action, danger }.
// Callbacks: shown() (once, when it comes: Rust gives it the keyboard, so
// Escape cancels), cancel() (Cancel and a click on the scrim), ok().

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { QUICK, SEMIBOLD, SLOW, btn, col, enter, fade, hit, modal, modalFooter, probe, row, shield } from "../lib/kit.js";

export default class Confirm extends Surface {
  render(cx) {
    if (!this.shown) {
      this.shown = true;
      this.emit("shown");
    }
    const th = this.theme();
    const p = th.colors;
    const { title = "", body = "", action = "", danger = false } = this.props();
    const card = modal(th)
      .w(400)
      .child(
        col()
          .px(20)
          .pt(18)
          .pb(16)
          .gap(6)
          .child(div().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(title))
          .when(!!body, (d) => d.child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(body))),
      )
      .child(
        modalFooter(
          div(),
          row()
            .gap(8)
            .child(btn("confirm-cancel", t("common.cancel"), "ghost", false, th).on_click(() => this.emit("cancel")))
            .child(btn("confirm-ok", action, danger ? "danger" : "primary", false, th).on_click(() => this.emit("ok"))),
          p,
        ),
      );
    return div()
      .size_full()
      .relative()
      .child(Native.new("confirm-cover", { kind: "cover" }))
      // Nothing under the dialog takes the mouse while it is open.
      .child(shield("confirm-block"))
      .child(fade(this, cx, hit("confirm-scrim").absolute().inset_0().bg(p.scrim).on_click(() => this.emit("cancel")), "confirm-scrim-in", QUICK))
      // The card itself is the column's item (a wrapper without a width would
      // measure its text at the narrowest width).
      .child(col().absolute().inset_0().items_center().child(enter(this, cx, probe(card.mt(160), "confirm"), "confirm-in", 0, 8, SLOW)));
  }
}
