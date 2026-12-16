// A feature tip: one small card at a time about a feature that is easy to
// miss, bottom centre over the page (clear of the sidebar), dismissed for
// good with "Got it".
//
// A part of the window's script (`surfaces/app.js`), drawn in the sheet
// while a tip is left. Props (`tips::props`): { id, title, body, keys }
// (keys: the shortcut the tip names, or null; id "": hidden while something
// is over the page or a toast shows). Callbacks: ok({ id }).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, SEMIBOLD, btn, col, enter, ico, kbd, probe, row, shield } from "../lib/kit.js";

export default class Tip extends Surface {
  render(cx) {
    // The menus this render draws (kit `escapes`) start afresh, as a
    // surface's do in `Surface.beginRender`: drawn as a part of the window
    // (`ui/lib/app.js`), this render is called by the window, not through it.
    this.escMenus = [];
    const th = this.theme();
    const p = th.colors;
    const { id = "", title = "", body = "", keys = null } = this.props();
    if (!id) return div();
    const card = probe(col(), "feature-tip")
      .w(300)
      .p(12)
      .gap(6)
      .rounded(10)
      .bg(p.sheet)
      .border_1()
      .border_color(p.line_strong)
      .shadow(th.shadows.sheet)
      // Clicks on the card never reach the page under it.
      .child(shield("feature-tip-shield"))
      // A web view under the tip (the screens canvas) makes room.
      .child(Native.new("feature-tip-float", { kind: "float_marker" }))
      .child(
        row()
          .gap(8)
          .child(ico("sparkles", 13, p.accent_text))
          .child(div().flex_1().min_w_0().text_size(12).line_height("18px").font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(title))
          .when(!!keys, (d) => d.child(kbd(keys, th))),
      )
      .child(div().text_size(12).line_height("18px").text_color(p.fg2).whitespace_normal().child(body))
      .child(row().child(div().flex_1()).child(btn("tip-ok", t("tips.got_it"), "secondary", true, th).on_click(() => this.emit("ok", { id }))));
    // A new tip rises into place.
    return div().absolute().left_0().right_0().bottom(16).flex().justify_center().child(enter(this, cx, div().child(card), `tip-in-${id}`, 0, 8, BASE));
  }
}
