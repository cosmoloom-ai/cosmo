// Resource Manager (the status bar's resource segment, the palette):
// - Resources: Cosmo's own CPU and memory, the computer's memory, every
//   running agent and terminal with End, and Kill all sessions (asks first);
// - Workspaces: every worktree with its status, activity, size, git state,
//   pull request and what the cleanup rules would do; search, sort, select,
//   delete (asks first; what cannot be deleted says why);
// - Cleanup rules: Settings › Workspace Cleanup (its own surface, placed
//   with the `task_view` native).
//
// Props: see `overlays/resources.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btn, btnIcon, col, field, hit, ico, modal, probe, row, sectionLabel, seg, segmented } from "../lib/kit.js";
import { focusPoint, header, iconTip, muted, tip, view } from "../lib/tasks.js";

export default class Resources extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.tab) return div();

    const tabs = segmented(p)
      .child(seg("res-tab-res", t("resources.tab_resources"), s.tab === "resources", th).on_click(() => this.do("tab", { tab: "resources" })))
      .child(seg("res-tab-ws", t("resources.tab_workspaces"), s.tab === "workspaces", th).on_click(() => this.do("tab", { tab: "workspaces" })))
      .child(seg("res-tab-rules", t("resources.tab_rules"), s.tab === "rules", th).on_click(() => this.do("tab", { tab: "rules" })));

    let body;
    if (s.tab === "rules") body = div().flex_1().min_h_0().child(view("res-rules"));
    else body = div().id("res-body").flex_1().min_h_0().overflow_y_scrollbar().child(s.tab === "workspaces" ? this.workspaces(s, th) : this.resources(s, th));

    return probe(modal(th).id("resources"), "resources")
      .w(900)
      .h(600)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.do("close");
      })
      .child(focusPoint("resources"))
      .child(header(t("resources.title"), ico("gauge", 16, p.accent_text), [tabs], iconTip("res-close", "x", t("common.close"), 28, 14, p, () => this.do("close")), p))
      .child(body);
  }

  stat(label, value, p) {
    return col()
      .flex_1()
      .min_w_0()
      .p(10)
      .rounded(8)
      .bg(p.bg_sunk)
      .child(div().text_size(11).text_color(p.fg3).truncate().child(label))
      .child(div().text_size(16).font_weight(SEMIBOLD).text_color(p.fg).truncate().child(value));
  }

  resources(s, th) {
    const p = th.colors;
    const list = col().gap(1);
    let i = 0;
    for (const g of s.sessions) {
      list.child(div().pt(10).pb(4).child(sectionLabel(g.project, p)));
      for (const r of g.rows) {
        const ix = i++;
        list.child(
          row()
            .h(36)
            .px(8)
            .gap(10)
            .rounded(6)
            .hover((d) => d.bg(p.hover))
            .child(ico(r.agent ? "bot" : "square-terminal", 14, p.fg3))
            .child(
              col()
                .flex_1()
                .min_w_0()
                .child(tip(`res-t-${ix}`, r.title, div().truncate().text_size(13).text_color(p.fg).child(r.title), "full"))
                .child(div().truncate().text_size(11).text_color(p.fg3).child(r.sub)),
            )
            .child(div().w(60).flex_none().text_right().font_family(th.fonts.mono).text_size(12).text_color(p.fg2).child(r.cpu))
            .child(div().w(80).flex_none().text_right().font_family(th.fonts.mono).text_size(12).text_color(p.fg2).child(r.mem))
            .child(btn(`res-end-${ix}`, t("resources.end"), "ghost", true, th).on_click(() => this.do("end", { root: g.root, id: r.id }))),
        );
      }
    }
    if (s.count === 0) list.child(div().py(24).child(muted(t("resources.no_sessions"), p)));
    return col()
      .p(16)
      .gap(12)
      .child(
        row()
          .gap(8)
          .child(this.stat(t("resources.app"), s.app, p))
          .child(this.stat(t("resources.sessions_total"), s.sessions_total, p))
          .child(this.stat(t("resources.computer_memory"), s.memory, p)),
      )
      .child(
        row()
          .gap(8)
          .child(div().flex_1().min_w_0().child(sectionLabel(s.running, p)))
          .child(btnIcon("res-kill-all", "octagon-x", t("resources.kill_all"), "danger", true, th).when(s.count === 0, (d) => d.opacity(0.5)).on_click(() => this.do("kill_all"))),
      )
      .child(list);
  }

  workspaces(s, th) {
    const p = th.colors;
    const sorts = segmented(p)
      .child(seg("res-sort-act", t("resources.sort_activity"), s.sort === "activity", th).on_click(() => this.do("sort", { by: "activity" })))
      .child(seg("res-sort-size", t("resources.sort_size"), s.sort === "size", th).on_click(() => this.do("sort", { by: "size" })))
      .child(seg("res-sort-name", t("resources.sort_name"), s.sort === "name", th).on_click(() => this.do("sort", { by: "name" })));
    const toolbar = row()
      .gap(8)
      .child(
        div()
          .w(240)
          .min_w(140)
          .flex_shrink(1)
          .child(field(this, "res-query", { h: 30, prefix: "search", placeholder: t("resources.search"), onChange: (text) => this.do("query", { text }) })),
      )
      .child(sorts)
      .child(div().flex_1())
      .when(s.scanning, (d) => d.child(div().flex_none().text_size(12).text_color(p.fg3).child(t("resources.scanning"))))
      .child(iconTip("res-rescan", "refresh-cw", t("common.refresh"), 28, 14, p, () => this.do("scan")))
      .child(btnIcon("res-delete", "trash", s.delete_label, "danger", true, th).when(s.selected === 0, (d) => d.opacity(0.5)).on_click(() => this.do("delete")));
    const cols = row()
      .h(26)
      .px(8)
      .gap(10)
      .text_size(11)
      .font_weight(MEDIUM)
      .text_color(p.fg3)
      .child(div().w(16).flex_none())
      .child(div().flex_1().min_w_0().truncate().child(t("resources.col_workspace")))
      .child(div().w(84).flex_none().truncate().child(t("resources.col_status")))
      .child(div().w(56).flex_none().text_right().truncate().child(t("resources.col_activity")))
      .child(div().w(70).flex_none().text_right().truncate().child(t("resources.col_size")))
      .child(div().w(150).flex_none().truncate().child(t("resources.col_git")))
      .child(div().w(180).flex_none().truncate().child(t("resources.col_rules")));
    const list = col().gap(1).child(cols);
    s.workspaces.forEach((r, i) => list.child(this.wsRow(r, i, th)));
    if (!s.scanned) list.child(div().py(24).child(muted(t("resources.scanning"), p)));
    else if (s.workspaces.length === 0) list.child(div().py(24).child(muted(t("cleanup.no_worktrees"), p)));
    return col().p(16).gap(10).child(toolbar).child(list);
  }

  wsRow(r, i, th) {
    const p = th.colors;
    const check = r.blocked
      ? tip(`res-check-${i}`, r.blocked, div().size(14).flex_none().rounded(3).border_1().border_color(p.line).opacity(0.35))
      : hit(`res-check-${i}`)
          .size(14)
          .flex_none()
          .rounded(3)
          .border_1()
          .cursor_pointer()
          .flex()
          .items_center()
          .justify_center()
          .when(r.on, (d) => d.bg(p.accent).border_color(p.accent).child(ico("check", 10, p.accent_fg)))
          .when(!r.on, (d) => d.border_color(p.line_strong).hover((h) => h.border_color(p.accent)))
          .on_click(() => this.do("check", { path: r.path }));
    return row()
      .h(42)
      .px(8)
      .gap(10)
      .rounded(6)
      .text_size(12)
      .when(r.on, (d) => d.bg(p.sel))
      .when(!r.on, (d) => d.hover((h) => h.bg(p.hover)))
      .child(div().w(16).flex_none().flex().items_center().justify_center().child(check))
      .child(
        col()
          .flex_1()
          .min_w_0()
          .child(tip(`res-n-${i}`, r.name, div().truncate().text_color(p.fg).child(r.name), "full"))
          .child(div().truncate().text_size(11).text_color(p.fg3).child(r.sub)),
      )
      .child(div().w(84).flex_none().truncate().text_color(p.fg2).child(r.status))
      .child(div().w(56).flex_none().text_right().text_color(p.fg3).child(r.activity))
      .child(div().w(70).flex_none().text_right().text_color(p.fg2).child(r.size))
      .child(tip(`res-g-${i}`, r.git, div().w(150).truncate().text_color(p.fg2).child(r.git)))
      .child(tip(`res-w-${i}`, r.why, div().w(180).truncate().text_color(r.del ? p.st_err : p.fg3).child(r.why)));
  }
}
