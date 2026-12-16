// The status bar under the sheet: the selected session's context use and
// usage-limit reset, an update pill, Cosmo's CPU and memory (opens the
// Resource Manager), the workspace's listening ports (opens the Ports
// panel) and the keep-awake toggle. Settings › Appearance › Status bar
// hides it.
//
// Placed by `StatusBar` (status_bar.rs). Props:
//   usage: number | null (percent)   limit: string | null (clock time)
//   pill: string | null   update: string | null   resources: string | null
//   ports: number   awake: { text, on }
//   floating: number (shells of the hidden floating terminal)
// Callbacks: awake(), ports(), resources(), update(), floating().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, hit, ico, probe, row } from "../lib/kit.js";

export default class StatusBar extends Surface {
  render(_cx) {
    // The menus this render draws (kit `escapes`) start afresh, as a
    // surface's do in `Surface.beginRender`: drawn as a part of the window
    // (`ui/lib/app.js`), this render is called by the window, not through it.
    this.escMenus = [];
    const p = this.theme().colors;
    const s = this.props();
    const pill = (id, icon, text) =>
      (id ? hit(id).cursor_pointer().hover((d) => d.bg(p.accent_soft).opacity(0.85)) : div())
        .h(20)
        .px(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(4)
        .flex_none()
        .rounded_full()
        .bg(p.accent_soft)
        .text_color(p.accent_text)
        .text_size(11)
        .font_weight(MEDIUM)
        .whitespace_nowrap()
        .when(!!icon, (d) => d.child(ico(icon, 11, p.accent_text)))
        .child(text);
    return probe(row().id("status-bar"), "status-bar")
      .h(26)
      .flex_none()
      .px(6)
      .gap(2)
      .min_w_0()
      .overflow_hidden()
      .text_color(p.fg3)
      // In a narrow window the session's two segments give way first (cut
      // short, whole on hover); the controls on the right always show.
      .when(s.usage !== null && s.usage !== undefined, (d) => d.child(this.segment("sb-usage", "gauge", t("status.context", { pct: s.usage }), false, p, true)))
      .when(!!s.limit, (d) => d.child(this.segment("sb-limit", "clock", t("status.limit_resets", { time: s.limit }), false, p, true)))
      .child(div().flex_1().min_w_0())
      .when(!!s.pill, (d) => d.child(pill(null, null, s.pill)))
      // "Restart to update" once an update is ready (`updater`).
      .when(!!s.update, (d) => d.child(pill("sb-update", "download", s.update).on_click(() => this.emit("update"))))
      .when(!!s.resources, (d) => d.child(this.segment("sb-resources", "cpu", s.resources, false, p).on_click(() => this.emit("resources"))))
      // The hidden floating terminal's shells still run: a click brings it back.
      .when(s.floating > 0, (d) => d.child(this.segment("sb-floating", "square-terminal", t("status.floating", { n: s.floating }), true, p).on_click(() => this.emit("floating"))))
      .child(this.segment("sb-ports", "plug", s.ports === 0 ? t("status.no_ports") : s.ports === 1 ? t("status.port_one") : t("status.ports", { n: s.ports }), s.ports > 0, p).on_click(() => this.emit("ports")))
      .child(this.segment("sb-awake", "coffee", s.awake?.text ?? "", !!s.awake?.on, p).on_click(() => this.emit("awake")));
  }

  /** A 22 px segment: icon and a short text, accent while `on`; `shrink`: cut short when there is no room. */
  segment(id, icon, text, on, p, shrink = false) {
    const color = on ? p.accent_text : p.fg3;
    return hit(id)
      .h(22)
      .px(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(5)
      .when(!shrink, (d) => d.flex_none())
      .when(shrink, (d) => d.flex_shrink(1).min_w_0().tooltip(text))
      .rounded(5)
      .cursor_pointer()
      .text_size(11)
      .whitespace_nowrap()
      .text_color(color)
      .hover((s) => s.bg(p.hover))
      .child(div().flex_none().child(ico(icon, 12, color)))
      .child(shrink ? div().min_w_0().truncate().child(text) : text);
  }
}
