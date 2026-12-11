// Crash report: the last run crashed. Copy the local report (for a GitHub
// issue) or show its file; nothing is uploaded. Over the whole window,
// offered once.
//
// Placed by `crash::dialog`. Props: { panic } (the report's "panic:" line).
// Callbacks: dismiss() (the X, Dismiss, Escape), copy(), folder().

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { QUICK, SLOW, btn, col, enter, fade, ico, modal, modalFooter, probe, row, shield } from "../lib/kit.js";
import { Surface } from "../lib/surface.js";
import { closeButton, modalHeader } from "../lib/shell.js";

export default class Crash extends Surface {
  setup(cx) {
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const { panic = "" } = this.props();
    const card = probe(modal(th).id("crash"), "crash")
      .w(520)
      .track_focus(this.focus)
      .on_key_down((e) => {
        if (e.key === "escape") this.emit("dismiss");
      })
      .child(modalHeader(t("crash.title"), ico("triangle-alert", 16, p.st_err), [], closeButton("crash-close", t("common.close"), p).on_click(() => this.emit("dismiss")), p))
      .child(
        col()
          .px(20)
          .py(14)
          .gap(10)
          .child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("crash.body")))
          // The panic line, wrapped (a path in it may be long); its own
          // scroll past four lines.
          .when(!!panic, (d) =>
            d.child(
              div()
                .id("crash-panic")
                .max_h(84)
                .overflow_y_scrollbar()
                .px(8)
                .py(6)
                .rounded(6)
                .bg(p.bubble)
                .font_family(th.fonts.mono)
                .text_size(11)
                .line_height("18px")
                .text_color(p.fg2)
                .whitespace_normal()
                .child(panic),
            ),
          ),
      )
      .child(
        modalFooter(
          btn("crash-folder", t("crash.show_file"), "ghost", false, th).on_click(() => this.emit("folder")),
          row()
            .gap(8)
            .child(btn("crash-dismiss", t("crash.dismiss"), "secondary", false, th).on_click(() => this.emit("dismiss")))
            .child(btn("crash-copy", t("crash.copy"), "primary", false, th).on_click(() => this.emit("copy"))),
          p,
        ),
      );
    return div()
      .size_full()
      .relative()
      // Web views hide while it is open; nothing under it takes the mouse.
      .child(Native.new("crash-cover", { kind: "cover" }))
      .child(shield("crash-block"))
      .child(fade(this, cx, probe(div().id("crash-scrim"), "crash-scrim").absolute().inset_0().bg(p.scrim), "crash-scrim-in", QUICK))
      .child(col().absolute().inset_0().items_center().child(enter(this, cx, card.mt(140), "crash-in", 0, 8, SLOW)));
  }
}
