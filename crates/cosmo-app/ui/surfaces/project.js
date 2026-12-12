// Project: the design artefacts — Plan (its pages listed under it: Manifest,
// Intent, Requirements, the design steps, Tasks), Diagrams (listed under
// their nav item while open), API Contracts (its files, likewise), Screens,
// Memory, Skills — in a column beside
// the open one. Code has no column (it is its own sidebar item). Each view is
// a Rust view placed here (`place_view`, key `project-view`); a switch fades
// it in.
//
// Props: see `places/project.rs` (`Props`). Callbacks: go({ view }),
// diagram({ name }), contract({ rel }), plan_page({ page }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, MEDIUM, col, dot, enter, hit, ico, row, withTip } from "../lib/kit.js";
import { count, view } from "../lib/places.js";

export default class Project extends Surface {
  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.current) return div();

    const page = enter(this, cx, div().flex_1().h_full().min_w_0().flex().flex_col().child(view("project-view")), `project-step-${s.current}`, 0, 4, BASE);
    if (!s.nav) return row().size_full().items_start().child(page);

    let nav = col().id("project-nav").size_full().p(8).gap(1).overflow_y_scrollbar();
    for (const v of s.nav) {
      nav = nav.child(
        hit(v.key)
          .h(30)
          .px(8)
          .flex()
          .flex_row()
          .items_center()
          .gap(10)
          .rounded(6)
          .cursor_pointer()
          .text_size(13)
          .when(v.on, (d) => d.bg(p.sel).text_color(p.fg).font_weight(MEDIUM))
          .when(!v.on, (d) => d.text_color(v.active ? p.fg : p.fg2).hover((x) => x.bg(p.hover)))
          .child(ico(v.icon, 14, v.active ? p.accent_text : p.fg3))
          .child(div().flex_1().min_w_0().truncate().child(t(v.key)))
          .when(v.count > 0, (d) => d.child(count(v.count, p).flex_none()))
          .on_click(() => this.emit("go", { view: v.view })),
      );
      if (v.view === "Plan") {
        // The Plan's pages, always listed: they are the flow's steps.
        for (const pg of s.plan) {
          nav = nav.child(
            hit(`plan-${pg.page}`)
              .h(28)
              .pl(20)
              .pr(8)
              .flex()
              .flex_row()
              .items_center()
              .gap(8)
              .rounded(6)
              .cursor_pointer()
              .text_size(13)
              .whitespace_nowrap()
              .when(pg.sel, (d) => d.bg(p.sel).text_color(p.fg).font_weight(MEDIUM))
              .when(!pg.sel, (d) => d.text_color(p.fg2).hover((x) => x.bg(p.hover)))
              .child(ico(pg.done ? "circle-check" : pg.icon, 13, pg.done ? p.accent_text : p.fg3))
              .child(div().flex_1().min_w_0().truncate().child(pg.label))
              .when(pg.stale, (d) => d.child(withTip(div().child(dot(p.st_wait, 6)), t("plan.sources_changed"))))
              .when(pg.count > 0, (d) => d.child(count(pg.count, p).flex_none()))
              .tooltip(pg.label.length > 20 ? pg.label : "")
              .on_click(() => this.emit("plan_page", { page: pg.page })),
          );
        }
      }
      if (v.view === "Diagrams" && s.current === "Diagrams") {
        s.diagrams.forEach((dg, i) => {
          nav = nav.child(
            hit(`dg-${i}`)
              .h(28)
              .pl(32)
              .pr(8)
              .flex()
              .flex_row()
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .text_size(13)
              .whitespace_nowrap()
              .when(dg.sel, (d) => d.bg(p.sel).text_color(p.fg).font_weight(MEDIUM))
              .when(!dg.sel, (d) => d.text_color(p.fg2).hover((x) => x.bg(p.hover)))
              .child(div().min_w_0().truncate().child(dg.title))
              .tooltip(dg.title.length > 24 ? dg.title : "")
              .on_click(() => this.emit("diagram", { name: dg.name })),
          );
        });
      }
      if (v.view === "Contracts" && s.current === "Contracts") {
        s.contracts.forEach((c, i) => {
          nav = nav.child(
            hit(`contract-${i}`)
              .h(28)
              .pl(32)
              .pr(8)
              .flex()
              .flex_row()
              .items_center()
              .gap(8)
              .rounded(6)
              .cursor_pointer()
              .text_size(13)
              .whitespace_nowrap()
              .when(c.sel, (d) => d.bg(p.sel).text_color(p.fg).font_weight(MEDIUM))
              .when(!c.sel, (d) => d.text_color(p.fg2).hover((x) => x.bg(p.hover)))
              .child(ico(c.spec === "asyncapi" ? "radio" : c.spec === "openapi" ? "globe" : "file-code", 13, c.sel ? p.accent_text : p.fg3))
              .child(div().min_w_0().truncate().child(c.name))
              .tooltip(c.rel)
              .on_click(() => this.emit("contract", { rel: c.rel })),
          );
        });
      }
    }
    // The scrolling list fills a box that gives way (a scrolling box sized
    // itself would keep its rows at its first width).
    const side = div().w(200).h_full().flex_shrink(1).min_w(150).border_r_1().border_color(p.sheet_line).child(nav);
    return row().size_full().items_start().child(side).child(page);
  }
}
