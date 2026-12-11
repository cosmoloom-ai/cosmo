// Agents › Usage: each provider's rate-limit windows from its own local
// records (with the 80 % warning), and tokens per day and per model with an
// estimated cost.
//
// Props: see `places/agents_history.rs` (`UsageProps`). Callbacks: reload().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, col, hit, ico, iconButton, row, sectionLabel, tag, withAlpha, withTip } from "../lib/kit.js";
import { agentGlyph, busy, card } from "../lib/places.js";

export default class Usage extends Surface {
  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.days === undefined) return div();

    let body = col()
      .w_full()
      .max_w(880)
      .mx_auto()
      .p(16)
      .gap(16)
      .child(row().gap(8).child(div().flex_1().child(sectionLabel(t("usage.limits"), p))).child(iconButton("u-reload", "refresh-cw", t("history.reload"), 28, 14, p).on_click(() => this.emit("reload"))));
    if (s.limits === null) body = body.child(busy(t("history.loading"), p));
    else if (s.limits.length === 0) body = body.child(div().text_size(13).text_color(p.fg3).child(t("usage.no_limits")));
    else body = body.children(s.limits.map((l) => this.limits(l, th)));

    body = body.child(sectionLabel(t("usage.stats", { days: s.days }), p));
    if (s.stats === null) body = body.child(busy(t("history.loading"), p));
    else if (s.stats.models.length === 0) body = body.child(div().text_size(13).text_color(p.fg3).child(t("usage.no_stats")));
    else body = this.stats(body, s.stats, th);
    return hit("usage").size_full().overflow_y_scrollbar().child(body);
  }

  bar(fraction, color, p) {
    const f = Math.max(0, Math.min(1, fraction));
    return div().h(6).w_full().rounded_full().bg(withAlpha(p.fg4, 0.25)).child(div().h_full().rounded_full().bg(color).w(`${(f * 100).toFixed(2)}%`));
  }

  limits(l, th) {
    const p = th.colors;
    let c = col()
      .gap(8)
      .child(
        row()
          .gap(8)
          .child(agentGlyph(l.agent, 16))
          .child(div().flex_1().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(l.label))
          .when(l.warn, (d) => d.child(tag(t("usage.warning"), "err", p)))
          .child(div().text_size(11).text_color(p.fg3).child(l.seen)),
      );
    for (const w of l.windows) {
      const color = w.used >= 90 ? p.st_err : w.used >= 80 ? p.st_wait : p.accent;
      c = c.child(
        col()
          .gap(4)
          .child(row().text_size(12).text_color(p.fg2).child(div().flex_1().min_w_0().truncate().child(w.label)).when(!!w.resets, (d) => d.child(div().text_color(p.fg3).child(w.resets))))
          .child(this.bar(w.used / 100, color, p)),
      );
    }
    if (l.limit) c = c.child(row().gap(6).text_size(12).text_color(p.st_wait_text).child(ico("hourglass", 12, p.st_wait_text)).child(l.limit));
    return card(th).p(12).child(c);
  }

  stats(body, st, th) {
    const p = th.colors;
    const big = (label, value, note) =>
      col()
        .child(div().text_size(11).text_color(p.fg3).child(label))
        .child(div().text_size(20).font_weight(SEMIBOLD).text_color(p.fg).child(value))
        .when(!!note, (d) => d.child(div().text_size(11).text_color(p.fg3).child(note)));
    body = body.child(row().gap(24).items_start().child(big(t("usage.tokens"), st.tokens, null)).child(big(t("usage.cost"), st.cost, st.cost_note)));
    const max = Math.max(1, ...st.chart.map((d) => d.total));
    const chart = row()
      .h(120)
      .items_end()
      .gap(6)
      .children(
        st.chart.map((d, i) => {
          const h = Math.max(2, (100 * d.total) / max);
          return withTip(
            col()
              .id(`day-${i}`)
              .flex_1()
              .min_w_0()
              .items_center()
              .gap(4)
              .child(
                col()
                  .w_full()
                  .h(h)
                  .rounded(3)
                  .overflow_hidden()
                  .child(div().w_full().flex_grow(Math.max(d.codex, 0.0001)).bg(withAlpha(p.accent, 0.45)))
                  .child(div().w_full().flex_grow(Math.max(d.claude, 0.0001)).bg(p.accent)),
              )
              .child(div().text_size(10).text_color(p.fg4).child(d.label)),
            d.tip,
          );
        }),
      );
    body = body.child(card(th).p(12).child(chart));
    const table = col()
      .gap(2)
      .children(
        st.models.map((m, i) =>
          row()
            .id(`model-${i}`)
            .h(32)
            .px(8)
            .gap(12)
            .text_size(12)
            .child(agentGlyph(m.agent, 14))
            .child(withTip(div().flex_1().min_w_0().truncate().font_family(th.fonts.mono).text_color(p.fg).child(m.model), m.model))
            .child(div().w(80).flex_none().text_right().text_color(p.fg2).child(m.tokens))
            .child(div().w(80).flex_none().text_right().text_color(p.fg2).child(m.cost)),
        ),
      );
    return body.child(card(th).p(4).child(table));
  }
}
