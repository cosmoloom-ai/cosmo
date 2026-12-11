// The bell's panel: the notification history of every workspace, newest
// first. A click jumps to the session (and marks the notice read); the
// dot button, or a right click, marks one read or unread again.
//
// Reads the `notices` topic ({ entries: [{ id, status, title, sub, unread,
// age }], total }); runs `notices.read`, `notices.all_read`,
// `notices.clear`. Props: { max_h }. Callbacks: jump({ id }), close().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, SEMIBOLD, btn, clamp, col, empty, enter, iconButton, probe, row, shield, statusDot } from "../lib/kit.js";

export default class BellPanel extends Surface {
  setup(cx) {
    // The keyboard comes here while the panel is open (Escape closes it).
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const { entries = [] } = this.state("notices");
    const { max_h = 520 } = this.props();
    const unread = entries.some((e) => e.unread);

    const header = row()
      .h(44)
      .flex_none()
      .pl(14)
      .pr(8)
      .gap(4)
      .border_b_1()
      .border_color(p.line)
      .child(div().flex_1().min_w_0().truncate().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("notices.title")))
      .when(unread, (d) => d.child(btn("notices-all-read", t("notices.all_read"), "ghost", true, th).on_click(() => this.act("notices.all_read"))))
      .when(entries.length > 0, (d) => d.child(iconButton("notices-clear", "trash", t("notices.clear"), 26, 13, p).on_click(() => this.act("notices.clear"))))
      .child(iconButton("notices-close", "x", t("common.close"), 26, 13, p).on_click(() => this.emit("close")));

    const rows = entries.map((e, i) => this.row(e, i, th));
    const panel = probe(col().id("notice-panel"), "notice-panel")
      .track_focus(this.focus)
      .on_key_down((e) => {
        if (e.key === "escape") this.emit("close");
      })
      .w(380)
      .max_h(max_h)
      .overflow_hidden()
      .bg(p.raised)
      .rounded(12)
      .shadow(th.shadows.pop)
      // Nothing under the panel takes the mouse.
      .child(shield("notice-shield"))
      .child(header)
      .child(
        div()
          .id("notice-list")
          .flex_1()
          .min_h_0()
          .overflow_y_scrollbar()
          .child(rows.length === 0 ? div().h(160).child(empty("bell", t("notices.empty"), "", p)) : col().p(6).gap(2).children(rows)),
      );
    // Drops in from the bell.
    return enter(this, cx, div().child(panel), "bell-in", 0, -6, BASE);
  }

  row(e, i, th) {
    const p = th.colors;
    const long = e.title.length + e.sub.length > 90;
    return probe(row().id(`notice-${i}`), `notice-${i}`)
      .items_start()
      .gap(10)
      .pl(12)
      .pr(6)
      .py(9)
      .rounded(8)
      .cursor_pointer()
      .when(e.unread, (d) => d.bg(p.accent_soft))
      .hover((s) => s.bg(p.hover))
      .on_click(() => {
        this.act("notices.read", { id: e.id, unread: false });
        this.emit("jump", { id: e.id });
      })
      // Right click: mark unread again.
      .on_mouse_down("right", () => this.act("notices.read", { id: e.id, unread: true }))
      // Cut short: the whole text on hover.
      .when(long, (d) => d.tooltip(e.sub ? `${e.title}\n${e.sub}` : e.title))
      .child(div().flex_none().pt(3).child(statusDot(e.status, p)))
      .child(
        col()
          .flex_1()
          .min_w_0()
          .child(clamp(`notice-title-${i}`, e.title, 2, { size: 13, line_height: 19, color: p.fg, weight: e.unread ? SEMIBOLD : 400 }))
          .when(!!e.sub, (d) => d.child(clamp(`notice-sub-${i}`, e.sub, 3, { size: 12, line_height: 17, color: p.fg3 })))
          .child(div().mt(2).text_size(11).line_height("16px").text_color(p.fg4).child(e.age)),
      )
      .child(
        // The read / unread toggle.
        div()
          .flex_none()
          .child(
            iconButton(`notice-read-${i}`, e.unread ? "circle-check" : "circle", t(e.unread ? "notices.mark_read" : "notices.mark_unread"), 24, 12, p).on_click((_ev, cx) => {
              cx.stop_propagation();
              this.act("notices.read", { id: e.id, unread: !e.unread });
            }),
          ),
      );
  }
}
