// Ports panel: the workspace's listening ports, with Open in Cosmo (the
// browser pane, a tab), Open (in the system's browser) and Stop (the
// process). Opened from the status bar or the palette; looked at again on
// open and with "Look again".
//
// Reads the `ports` topic ({ rows: [{ port, process, owner, matched, pid,
// url }], scanning }); runs `ports.browse`, `ports.open`, `ports.stop`,
// `ports.refresh`. Callbacks: close().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { closeButton, col, empty, ico, iconButton, modal, modalHeader, probe, row } from "../lib/kit.js";

export default class Ports extends Surface {
  setup(cx) {
    // The keyboard comes here while the panel is open (Escape closes it).
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const { rows = [], scanning = false } = this.state("ports");
    const refresh = iconButton("ports-refresh", "refresh-cw", t("ports.refresh"), 28, 14, p)
      .when(scanning, (d) => d.opacity(0.5))
      .on_click(() => this.act("ports.refresh"));
    const list = rows.map((r, i) =>
      row()
        .h(44)
        .px(14)
        .gap(10)
        .flex_none()
        // Hairlines between rows (none under the last: the card ends there).
        .when(i + 1 < rows.length, (d) => d.border_b_1().border_color(p.line))
        .hover((s) => s.bg(p.hover))
        .child(div().w(54).flex_none().font_family(th.fonts.mono).text_size(13).text_color(p.fg).child(String(r.port)))
        .child(
          col()
            .flex_1()
            .min_w_0()
            .child(div().text_size(12).line_height("18px").text_color(p.fg).truncate().child(r.process || t("ports.unknown_process")))
            .child(
              div()
                .id(`port-where-${i}`)
                .text_size(11)
                .line_height("16px")
                .text_color(p.fg3)
                .truncate()
                .tooltip(`${r.owner} · ${r.matched}`)
                .child(`${r.owner} · ${r.matched} · pid ${r.pid ?? "-"}`),
            ),
        )
        .child(
          iconButton(`port-browse-${i}`, "globe", t("ports.open_in_cosmo"), 26, 13, p).on_click(() => {
            this.act("ports.browse", { url: r.url });
            this.emit("close");
          }),
        )
        .child(iconButton(`port-open-${i}`, "external-link", t("ports.open"), 26, 13, p).on_click(() => this.act("ports.open", { url: r.url })))
        .when(r.pid !== null && r.pid !== undefined, (d) =>
          d.child(iconButton(`port-stop-${i}`, "square-stop", t("ports.stop"), 26, 13, p).on_click(() => this.act("ports.stop", { pid: r.pid }))),
        ),
    );
    let body;
    if (rows.length > 0) body = col().children(list);
    else if (scanning) body = div().h(140).flex().items_center().justify_center().child(ico("loader-circle", 18, p.fg4));
    else body = div().h(140).child(empty("plug", t("ports.none"), "", p));
    return probe(modal(th).id("ports"), "ports")
      .w(560)
      .min_h_0()
      .flex_shrink(1)
      .track_focus(this.focus)
      .on_key_down((e) => {
        if (e.key === "escape") this.emit("close");
      })
      .child(modalHeader(t("ports.title"), ico("plug", 16, p.accent_text), [refresh], closeButton("ports-close", t("common.close"), p).on_click(() => this.emit("close")), p))
      .child(div().id("ports-list").max_h(420).min_h_0().flex_shrink(1).overflow_y_scrollbar().child(body));
  }
}
