// New task (Ctrl+N) and New session: the text (kit `field`: it takes the
// keyboard when it opens; Enter and Ctrl+Enter start), the agent with its
// model and effort, or a crew; the access mode; where it runs (a new
// worktree or the current branch) and the branch it will get.
//
// Props: see `overlays/launcher.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, btn, field, col, hit, ico, modal, probe, row, segmented } from "../lib/kit.js";
import { Menus, agentGlyph, crewGlyph, float, focusPoint, iconTip, menuItem, menuLabel, popMenu, segIcon, tip } from "../lib/tasks.js";

const ACCESS = [
  ["access.default", ""],
  ["access.accept_edits", "shield"],
  ["access.full", ""],
];

export default class Launcher extends Surface {
  setup() {
    this.menus = new Menus();
  }

  key(e, cx) {
    switch (e.key) {
      case "escape":
        if (!this.menus.close(cx)) this.emit("do", { op: "close" });
        cx.stop_propagation();
        break;
      case "down":
      case "up":
        this.menus.close(cx);
        this.emit("do", { op: "move", down: e.key === "down" });
        cx.stop_propagation();
        break;
      default:
    }
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.agents) return div();

    const list = col().py(4).child(menuLabel(t("task.agents"), p));
    if (s.agents.length === 0) list.child(div().px(20).py(8).text_size(13).text_color(p.fg3).child(t("task.no_agents")));
    for (const a of s.agents) list.child(this.agentRow(a, th, cx));
    if (s.crews.length > 0) {
      list.child(menuLabel(t("task.crews"), p));
      for (const c of s.crews) list.child(this.crewRow(c, th));
    }
    if (s.missing.length > 0) {
      list.child(menuLabel(t("task.not_installed"), p));
      for (const m of s.missing) list.child(this.missingRow(m, th));
    }

    const access = segmented(p).children(
      ACCESS.map(([key, icon], ix) => segIcon(key, icon, t(key), s.access === ix, th).on_click(() => this.emit("do", { op: "access", ix }))),
    );
    const place = segmented(p)
      .child(segIcon("pl-wt", "git-branch", t("task.new_worktree"), s.worktree, th).on_click(() => this.emit("do", { op: "place", worktree: true })))
      .child(segIcon("pl-main", "", t("task.current_branch"), !s.worktree, th).on_click(() => this.emit("do", { op: "place", worktree: false })));
    const branch = tip(
      "la-branch",
      s.branch,
      row().min_w_0().gap(6).ml(4).font_family(th.fonts.mono).text_size(12).text_color(p.fg3).child(ico("git-branch", 12, p.fg3)).child(div().min_w_0().truncate().child(s.branch)),
      "shrink",
    );
    const start = btn("la-start", t(s.session ? "session.start" : "task.start"), "primary", false, th)
      .when(!s.can_start, (d) => d.opacity(0.6))
      .child(div().text_size(11).font_weight(MEDIUM).opacity(0.75).child(`${s.modifier} ↵`))
      .on_click(() => this.emit("do", { op: "start" }));

    const top = row()
      .h(60)
      .flex_none()
      .px(20)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(ico(s.session ? "square-terminal" : "sparkles", 16, p.accent_text))
      .child(div().flex_1().min_w_0().child(field(this, "la-text", {
              look: "bare",
              size: "large",
              value: s.text,
              rev: s.text_rev,
              focus: s.refocus,
              placeholder: s.placeholder,
              autofocus: true,
              onChange: (text) => this.emit("do", { op: "text", text }),
              // Enter and Ctrl+Enter start it.
              onEnter: () => this.emit("do", { op: "start" }),
            })))
      .child(iconTip("la-attach", "paperclip", t("chat.attach"), 28, 14, p, () => this.emit("do", { op: "attach" })));

    const footer = row()
      .flex_none()
      .gap(8)
      .px(16)
      .py(12)
      .border_t_1()
      .border_color(p.line)
      .child(access)
      .when(s.is_git && !s.in_folder, (d) => d.child(place))
      .when(s.show_branch, (d) => d.child(branch))
      .child(div().flex_1())
      .child(start);

    return probe(modal(th).id("launcher"), "launcher")
      .w(760)
      .max_h(640)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(focusPoint("launcher"))
      .child(top)
      .child(div().id("la-list").flex_1().min_h_0().overflow_y_scrollbar().child(list))
      .child(footer);
  }

  /** A row of the list: 36 px, the picked one tinted. */
  pickRow(id, selected, p) {
    return hit(id)
      .h(36)
      .flex_none()
      .mx(8)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .cursor_pointer()
      .when(selected, (d) => d.bg(p.sel))
      .when(!selected, (d) => d.hover((s) => s.bg(p.hover)));
  }

  agentRow(a, th, cx) {
    const p = th.colors;
    let r = this.pickRow(`la-${a.id}`, a.selected, p)
      .child(div().size(20).flex_none().flex().items_center().justify_center().child(agentGlyph(`la-${a.id}`, a.id, 18)))
      .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(a.label))
      .on_click(() => this.emit("do", { op: "agent", id: a.id }));
    if (!a.selected) return r.child(div().flex_shrink(1).min_w_0().truncate().text_size(12).text_color(p.fg3).child(a.meta));
    if (a.model_label !== null) r = r.child(this.chip("la-model", a.model_label, "", a.models, 260, "model", th, cx));
    if (a.effort_label !== null) r = r.child(this.chip("la-effort", a.effort_label, "gauge", a.efforts, 160, "effort", th, cx));
    return r;
  }

  /** The picked agent's model or effort: a chip and its menu. */
  chip(id, label, lead, options, width, op, th, cx) {
    const p = th.colors;
    const open = this.menus.is(id);
    const chip = probe(div().id(id), id)
      .h(24)
      .px(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(6)
      .rounded(6)
      .bg(th.dark ? p.bg_sunk : p.sheet)
      .border_1()
      .border_color(open ? p.accent : p.line)
      .text_size(12)
      .font_weight(MEDIUM)
      .text_color(p.fg2)
      .cursor_pointer()
      .hover((s) => s.bg(p.hover))
      .when(!!lead, (d) => d.child(ico(lead, 12, p.fg3)))
      .child(div().max_w(180).truncate().child(label))
      .child(ico("chevron-down", 12, p.fg4))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.menus.toggle(id, cx);
      });
    const items = options.map((o) =>
      menuItem(o.key, o.label, o.selected, p).on_click((_e, cx) => {
        cx.stop_propagation();
        this.emit("do", op === "model" ? { op, id: o.id } : { op, ix: Number(o.id) });
        this.menus.close(cx);
      }),
    );
    return col()
      .flex_none()
      .child(chip)
      .when(open, (d) => d.child(float(id, popMenu(this, cx, `${id}-${this.menus.seq}`, items, width, th, (cx) => this.menus.dismiss(cx), { maxW: 420 }))));
  }

  crewRow(c, th) {
    const p = th.colors;
    return this.pickRow(`lc-${c.id}`, c.selected, p)
      .child(crewGlyph(`lc-${c.id}`, c.id, 20))
      .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(c.name))
      .child(row().gap(6).flex_none().children(c.agents.map((a, i) => agentGlyph(`lc-${c.id}-${i}`, a, 14))))
      .on_click(() => this.emit("do", { op: "crew", id: c.id }));
  }

  /** An agent that is not installed: dimmed, with Install (its page; how, on hover). */
  missingRow(m, th) {
    const p = th.colors;
    const install = probe(row().id(`linst-${m.id}`), `linst-${m.id}`)
      .gap(6)
      .px(6)
      .h(24)
      .flex_none()
      .rounded(6)
      .cursor_pointer()
      .text_size(12)
      .text_color(p.fg2)
      .hover((s) => s.bg(p.hover).text_color(p.fg))
      .child(ico("download", 12, p.fg3))
      .child(t("task.install"))
      .on_click(() => this.emit("do", { op: "install", url: m.url }));
    return probe(row().id(`lmiss-${m.id}`), `lmiss-${m.id}`)
      .h(36)
      .flex_none()
      .mx(8)
      .px(12)
      .gap(12)
      .rounded(8)
      .text_color(p.fg3)
      .child(div().size(20).flex_none().flex().items_center().justify_center().opacity(0.85).child(agentGlyph(`lmiss-${m.id}`, m.id, 18)))
      .child(div().flex_1().min_w_0().truncate().text_size(13).child(m.label))
      .child(tip(`linst-${m.id}`, m.tip, install));
  }
}

