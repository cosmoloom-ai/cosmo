// Settings › Repositories: whether agents' folder-trust prompts are
// answered for trusted projects, then every open project and every trusted
// one with what it would run (setup and archive scripts, plugin hooks),
// Trust or Revoke.
//
// Topic `set.repos`; action `set.repos`.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { SEMIBOLD, btn, col, row, tag } from "../lib/kit.js";
import { cut, muted, shown, srow, toggle } from "../lib/forms.js";

export function render(ctx) {
  const { view, th, p, q, title } = ctx;
  const s = view.state("set.repos");
  if (!s) return div();
  const act = (op, args) => view.act("set.repos", { op, ...args });
  const rows = s.rows
    .filter((r) => shown(`${r.name} ${r.root}`, q, title))
    .map((r, i) =>
      col()
        .px(24)
        .py(12)
        .gap(6)
        .border_b_1()
        .border_color(p.line)
        .child(
          row()
            .gap(10)
            .child(
              col()
                .flex_1()
                .min_w_0()
                .gap(2)
                .child(div().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(r.name))
                .child(row().child(cut(r.root, div().font_family(th.fonts.mono).text_size(11).text_color(p.fg3)))),
            )
            .when(!r.open, (d) => d.child(tag(t("rt.not_open"), "neutral", p)))
            .child(r.trusted ? tag(t("rt.trusted"), "ok", p) : tag(t("rt.not_trusted"), "neutral", p))
            .child(
              r.trusted
                ? btn(`rt-revoke-${i}`, t("rt.revoke"), "ghost", true, th).on_click(() => act("revoke", { root: r.root }))
                : btn(`rt-trust-${i}`, t("rt.trust"), "secondary", true, th).on_click(() => act("trust", { root: r.root })),
            ),
        )
        .when(r.no_code, (d) => d.child(muted(t("rt.no_code"), p)))
        .children(r.lines.map((l) => div().text_size(12).line_height("17px").text_color(p.fg2).whitespace_normal().child(l))),
    );
  return col()
    .child(div().px(24).py(14).border_b_1().border_color(p.line).text_size(12).line_height("18px").text_color(p.fg2).whitespace_normal().child(t("rt.intro")))
    .child(srow(t("rt.agents_pretrust"), toggle("rt-agents", s.pretrust, th, () => act("pretrust")), p, t("rt.agents_pretrust_hint")))
    .when(rows.length === 0 && !s.loading, (d) => d.child(div().p(24).child(muted(t("rt.none"), p))))
    .children(rows);
}
