// Agents › Activity: what the agents did and when, newest first, across
// every session: starts, messages, bus messages, tool calls, edits,
// permission requests and answers, questions, reports and ends. A filter by
// agent or session; a row opens its session. The list is virtual (up to two
// thousand rows).
//
// Reads the `activity` topic. Callbacks: filter({ kind, id }), open({ run }).

import { div, uniform_list } from "gpui-kit";
import { Scrollbar } from "gpui-base";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { agentGlyph, col, empty, hit, ico, menuLabel, menuRow, row, statusDot, withTip } from "../lib/kit.js";
import { pick, select } from "../lib/places.js";

export default class Activity extends Surface {
  setup() {
    this.menu = null;
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.state("activity");
    if (!s || s.empty) return col().id("activity").size_full().child(empty("activity", t("activity.empty"), "", p));

    const items = () => {
      const out = [menuRow("act-f-all", null, t("activity.all"), th.colors, { selected: s.filter.kind === "all" }).on_click(pick(this, () => this.emit("filter", { kind: "all", id: "" })))];
      if (s.agents.length > 1) {
        out.push(menuLabel(t("activity.agents"), p));
        for (const a of s.agents) out.push(menuRow(`act-f-agent-${a.id}`, null, a.label, th.colors, { selected: s.filter.kind === "agent" && s.filter.id === a.id, lead: agentGlyph(a.id, 14) }).on_click(pick(this, () => this.emit("filter", { kind: "agent", id: a.id }))));
      }
      out.push(menuLabel(t("hub.sessions"), p));
      for (const r of s.runs) out.push(menuRow(`act-f-run-${r.id}`, null, r.title, th.colors, { selected: s.filter.kind === "run" && s.filter.id === r.id, lead: statusDot(r.status, p) }).on_click(pick(this, () => this.emit("filter", { kind: "run", id: r.id }))));
      return out;
    };
    const bar = row()
      .flex_none()
      .w_full()
      .max_w(1080)
      .mx_auto()
      .px(16)
      .pt(12)
      .pb(8)
      .gap(8)
      .child(div().w(240).child(select(this, cx, "act-filter", s.filter.label, null, 260, th, items)))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(p.fg3).child(t("activity.count", { n: s.rows.length })));

    const rows = s.rows;
    const list = uniform_list(
      "activity-rows",
      rows.length,
      (i) => `${i}`,
      (range) => {
        const out = [];
        for (let ix = range.start; ix < range.end; ix++) out.push(this.row(ix, rows[ix], th));
        return out;
      },
    ).size_full();
    return col()
      .id("activity")
      .size_full()
      .child(bar)
      .child(div().flex_1().min_h_0().w_full().max_w(1080).mx_auto().px(16).pb(12).child(div().relative().size_full().child(list).child(Scrollbar.vertical("activity-rows").absolute().inset_0())));
  }

  row(ix, e, th) {
    const p = th.colors;
    return hit(`act-row-${ix}`)
      .h(36)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(10)
      .rounded(6)
      .cursor_pointer()
      .hover((d) => d.bg(p.hover))
      .child(div().w(36).flex_none().text_size(12).text_color(p.fg3).child(e.ago))
      .child(ico(e.icon, 14, p[e.color] ?? p.fg3))
      .child(div().size(16).flex_none().flex().items_center().justify_center().child(agentGlyph(e.agent, 14)))
      .child(withTip(div().w(180).flex_none().truncate().text_size(12).text_color(p.fg3).child(e.title), e.title))
      .child(div().flex_none().max_w(320).truncate().text_size(13).text_color(p.fg2).child(e.what))
      .child(withTip(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(e.text), e.text))
      .on_click(() => this.emit("open", { run: e.run }));
  }
}
