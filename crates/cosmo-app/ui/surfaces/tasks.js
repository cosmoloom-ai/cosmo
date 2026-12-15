// Agents › Tasks: every task with where it stands (running · open · failed
// · done), who works on it, its session and branch. A row opens the task's
// latest session; a task without one has Start.
//
// Props: see `places/tasks.rs` (`Props`). Callbacks: open({ id }),
// start({ task, key }) (key: who, from the Start menu).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { agentGlyph, btnIcon, col, crewGlyph, cutText, empty, hit, ico, menuLabel, menuRow, menuSep, row, sectionLabel, statusDot, withTip } from "../lib/kit.js";
import { count, pick, toggleMenu, viewMenu } from "../lib/places.js";

export default class Tasks extends Surface {
  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.groups) return div();
    if (s.groups.length === 0) return col().id("tasks-view").size_full().child(empty("list-checks", t("tasks.empty"), t("tasks.empty_hint"), p));

    let list = col().w_full().max_w(880).mx_auto().p(16).gap(2);
    for (const g of s.groups) {
      list = list.child(row().px(12).pt(12).pb(4).gap(6).child(sectionLabel(t(g.key), p)).child(count(g.rows.length, p)));
      for (const r of g.rows) list = list.child(this.row(r, th, s, cx));
    }
    return col().id("tasks-view").size_full().child(hit("tasks-scroll").size_full().overflow_y_scrollbar().child(list));
  }

  /** Start: who does the task (an agent or a crew), then it starts. */
  startWith(r, s, th, cx) {
    const p = th.colors;
    const key = `start-${r.key}`;
    let c = col().child(
      btnIcon(`task-start-${r.key}`, "play", t("hub.start"), "secondary", true, th).on_click((_e, cx) => {
        cx.stop_propagation();
        toggleMenu(this, key, cx);
      }),
    );
    if (this.menu === key) {
      const entry = (id, it) =>
        menuRow(id, null, it.label, p, { lead: it.crew ? crewGlyph(it.crew, 14, id) : it.agent ? agentGlyph(it.agent, 14, id) : null }).on_click(pick(this, () => this.emit("start", { task: r.task, key: it.key })));
      const rows = [menuLabel(t("plan.assign_agents"), p)].concat(s.agents.map((it, i) => entry(`sw-a-${i}`, it)));
      if (s.crews.length > 0) rows.push(menuSep(p), menuLabel(t("plan.assign_crews"), p), ...s.crews.map((it, i) => entry(`sw-c-${i}`, it)));
      c = c.child(viewMenu(this, cx, key, rows, 240, th));
    }
    return c;
  }

  row(r, th, s, cx) {
    const p = th.colors;
    const glyph = r.crew ? crewGlyph(r.crew, 16) : r.agent ? agentGlyph(r.agent, 16) : ico("bot", 14, p.fg3);
    return hit(`task-row-${r.key}`)
      .h(44)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .when(!!r.run, (d) => d.cursor_pointer().hover((x) => x.bg(p.hover)).on_click(() => this.emit("open", { id: r.run })))
      .child(statusDot(r.status, p))
      .child(
        col()
          .flex_1()
          .min_w_0()
          .child(cutText(r.title, p, 13, r.done ? p.fg2 : p.fg))
          .child(div().truncate().text_size(12).text_color(p[r.tone] ?? p.fg3).child(`${r.label} · ${r.who}`)),
      )
      .when(!!r.branch, (d) =>
        d.child(withTip(row().flex_none().max_w(220).gap(4).font_family(th.fonts.mono).text_size(12).text_color(p.fg3).child(ico("git-branch", 12, p.fg3)).child(div().min_w_0().truncate().child(r.branch)), r.branch)),
      )
      .when(r.can_start, (d) =>
        d.child(this.startWith(r, s, th, cx)),
      )
      .child(div().size(20).flex_none().flex().items_center().justify_center().child(glyph))
      .child(div().w(44).flex_none().text_right().text_size(12).text_color(p.fg3).child(r.ago));
  }
}
