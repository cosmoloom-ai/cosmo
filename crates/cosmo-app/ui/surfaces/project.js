// Project: the design artefacts as a tree — Plan (it opens and closes) with
// its pages (Manifest, Intent, Requirements, the design steps, Tasks) and
// Diagrams (listed under their item while open), API Contracts (its files,
// likewise) and Screens under it, joined by guide lines; then Memory, Skills
// and Notes — in a column beside the open one. Code has no column (it is its
// own sidebar item). Each view is a Rust view placed here (`place_view`, key
// `project-view`); a switch fades it in.
//
// Props: see `places/project.rs` (`Props`). Callbacks: go({ view }),
// diagram({ name }), contract({ rel }), plan_page({ page }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, MEDIUM, col, dot, enter, hit, ico, row, withTip } from "../lib/kit.js";
import { count, view } from "../lib/places.js";

/** A child row's guide: a short line from the branch's rail to the row. */
const tick = (p) => div().absolute().left(-9).top(14).w(7).h_px().bg(p.line_strong);

export default class Project extends Surface {
  setup(_cx) {
    /** The Plan's branch is closed. */
    this.folded = false;
  }

  /** A row of the tree (a view, a Plan page, a diagram or contract file). */
  line(id, on, icon, label, p) {
    return hit(id)
      .relative()
      .h(28)
      .px(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .rounded(6)
      .cursor_pointer()
      .text_size(13)
      .whitespace_nowrap()
      .when(on, (d) => d.bg(p.sel).text_color(p.fg).font_weight(MEDIUM))
      .when(!on, (d) => d.text_color(p.fg2).hover((x) => x.bg(p.hover)))
      .when(!!icon, (d) => d.child(icon))
      .child(div().flex_1().min_w_0().truncate().child(label));
  }

  /** A view's row (Plan, Diagrams, Memory…). */
  viewRow(v, p) {
    return this.line(v.key, v.on, ico(v.icon, 14, v.active ? p.accent_text : p.fg3), t(v.key), p)
      .h(30)
      .when(!v.on, (d) => d.text_color(v.active ? p.fg : p.fg2))
      .when(v.count > 0, (d) => d.child(count(v.count, p).flex_none()))
      .on_click(() => this.emit("go", { view: v.view }));
  }

  /** Rows under a row, on a rail: the tree's guide lines. */
  branch(id, rows, p) {
    return col().id(id).ml(14).pl(8).gap(1).border_l_1().border_color(p.line_strong).children(rows.map((r) => r.child(tick(p))));
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.current) return div();

    const page = enter(this, cx, div().flex_1().h_full().min_w_0().flex().flex_col().child(view("project-view")), `project-step-${s.current}`, 0, 4, BASE);
    if (!s.nav) return row().size_full().items_start().child(page);

    // The Plan's pages: the flow's steps.
    const pages = s.plan.map((pg) =>
      this.line(`plan-${pg.page}`, pg.sel, ico(pg.done ? "circle-check" : pg.icon, 13, pg.done ? p.accent_text : p.fg3), pg.label, p)
        .when(pg.stale, (d) => d.child(withTip(div().child(dot(p.st_wait, 6)), t("plan.sources_changed"))))
        .when(pg.count > 0, (d) => d.child(count(pg.count, p).flex_none()))
        .tooltip(pg.label.length > 20 ? pg.label : "")
        .on_click(() => this.emit("plan_page", { page: pg.page })),
    );
    // A view's own list (the diagrams, the contract files), while it is open.
    const files = (v) => {
      if (v.view === "Diagrams" && s.current === "Diagrams" && s.diagrams.length > 0) {
        return this.branch(
          "dg-list",
          s.diagrams.map((dg, i) =>
            this.line(`dg-${i}`, dg.sel, null, dg.title, p)
              .tooltip(dg.title.length > 24 ? dg.title : "")
              .on_click(() => this.emit("diagram", { name: dg.name })),
          ),
          p,
        );
      }
      if (v.view === "Contracts" && s.current === "Contracts" && s.contracts.length > 0) {
        return this.branch(
          "contract-list",
          s.contracts.map((c, i) =>
            this.line(`contract-${i}`, c.sel, ico(c.spec === "asyncapi" ? "radio" : c.spec === "openapi" ? "globe" : "file-code", 13, c.sel ? p.accent_text : p.fg3), c.name, p)
              .tooltip(c.rel)
              .on_click(() => this.emit("contract", { rel: c.rel })),
          ),
          p,
        );
      }
      return null;
    };

    const plan = s.nav.find((v) => v.view === "Plan");
    const under = s.nav.filter((v) => v.under_plan);
    let planKids = [...pages];
    for (const v of under) {
      planKids.push(this.viewRow(v, p).h(28));
      const list = files(v);
      // The list hangs from the row (a row of its own: the rail runs past it).
      if (list) planKids.push(div().relative().child(list));
    }

    const chevron = hit("plan-fold")
      .size(18)
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .hover((x) => x.bg(p.hover))
      .tooltip(t(this.folded ? "project.unfold" : "project.fold"))
      .child(ico(this.folded ? "chevron-right" : "chevron-down", 13, p.fg3))
      .on_click((_, cx) => {
        this.folded = !this.folded;
        cx.notify();
      });

    let nav = col().id("project-nav").size_full().p(8).gap(1).overflow_y_scrollbar();
    if (plan) {
      // The Plan's row is marked while one of its branch shows and the branch is closed.
      const inBranch = plan.active || under.some((v) => v.active);
      nav = nav.child(
        row()
          .gap(2)
          .child(chevron)
          .child(
            this.viewRow({ ...plan, on: this.folded && inBranch, active: inBranch }, p)
              .flex_1()
              .min_w_0()
              .pl(4),
          ),
      );
      if (!this.folded) nav = nav.child(this.branch("plan-branch", planKids, p));
    }
    for (const v of s.nav) {
      if (v.view === "Plan" || v.under_plan) continue;
      nav = nav.child(this.viewRow(v, p));
    }
    // The scrolling list fills a box that gives way (a scrolling box sized
    // itself would keep its rows at its first width).
    const side = div().w(210).h_full().flex_shrink(1).min_w(150).border_r_1().border_color(p.sheet_line).child(nav);
    return row().size_full().items_start().child(side).child(page);
  }
}
