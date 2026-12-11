// The crew editor: the crew's badge (its own icon and colour), its name, one
// row per seat (role, agent, model, effort, access, workspace) with standing
// instructions behind the note icon, templates, and the crew's limits. What
// is typed goes to the editor as it is typed; Save keeps it.
//
// Props: see `overlays/crew.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btn, btnIcon, col, field, hit, ico, modal, modalFooter, probe, row } from "../lib/kit.js";
import { Menus, agentGlyph, badgeTile, float, focusPoint, iconBtn, iconTip, menuItem, menuLabel, popMenu, selectBox, tip, withAlpha } from "../lib/tasks.js";

/** Column widths: role, then the selects (agent, model, effort, access, workspace). */
const W = [120, 160, 112, 100, 140, 156];

export default class Crew extends Surface {
  setup() {
    this.menus = new Menus();
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.seats) return div();

    const head = row()
      .px(20)
      .h(36)
      .flex_none()
      .gap(8)
      .text_size(12)
      .font_weight(MEDIUM)
      .text_color(p.fg3)
      .border_b_1()
      .border_color(p.line)
      .children([t("crew.role"), t("picker.agent"), t("picker.model"), t("picker.effort"), t("crew.access"), t("crew.workspace")].map((l, i) => div().w(W[i]).flex_none().truncate().child(l)));

    const templates = col()
      .flex_none()
      .child(
        btn("crew-tpl", t("crew.templates"), "ghost", true, th)
          .child(ico("chevron-down", 12, p.fg3))
          .on_click((_e, cx) => this.menus.toggle("tpl", cx)),
      )
      .when(this.menus.is("tpl"), (d) =>
        d.child(
          float(
            "crew-tpl",
            popMenu(
              this,
              cx,
              `crew-tpl-${this.menus.seq}`,
              s.templates.map((tpl) =>
                menuItem(`tpl-${tpl.id}`, tpl.label, false, p).on_click((_e, cx) => {
                  this.menus.close(cx);
                  this.do("template", { id: tpl.id });
                }),
              ),
              220,
              th,
              (cx) => this.menus.dismiss(cx),
            ),
          ),
        ),
      );

    const top = row()
      .h(52)
      .flex_none()
      .pl(20)
      .pr(12)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(this.badge(s, th, cx))
      .child(
        div()
          .w(320)
          .min_w_0()
          .flex_shrink(1)
          .text_size(15)
          .font_weight(SEMIBOLD)
          .text_color(p.fg)
          .child(
            field(this, `crew-name-${s.generation}`, {
              look: "bare",
              size: "large",
              weight: SEMIBOLD,
              value: s.name,
              placeholder: t("crew.name_placeholder"),
              autofocus: s.generation === 0,
              onChange: (text) => this.do("name", { text }),
              onEnter: () => this.do("save"),
            }),
          ),
      )
      .child(div().flex_1())
      .child(templates)
      .child(iconTip("crew-close", "x", t("common.close"), 28, 14, p, () => this.do("close")));

    const seats = col().children(s.seats.map((seat, ix) => this.seat(seat, ix, th, cx)));
    seats.child(row().px(20).py(8).child(btnIcon("crew-add", "plus", t("crew.add_member"), "ghost", true, th).on_click(() => this.do("add"))));

    const footer = modalFooter(
      row()
        .gap(8)
        .child(this.stepper("lim-min", "clock", s.minutes, "minutes", th))
        .child(this.stepper("lim-par", "users", s.parallel, "parallel", th))
        .when(!s.is_new, (d) => d.child(btn("crew-del", t("common.delete"), "danger", false, th).on_click(() => this.do("delete")))),
      row()
        .gap(8)
        .child(btn("crew-cancel", t("common.cancel"), "ghost", false, th).on_click(() => this.do("close")))
        .child(btn("crew-save", t("crew.save"), "primary", false, th).on_click(() => this.do("save"))),
      p,
    );

    return probe(modal(th).id("crew-editor"), "crew-editor")
      .w(940)
      .max_h(680)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (!this.menus.close(cx)) this.do("close");
      })
      .child(focusPoint("crew"))
      .child(top)
      .child(head)
      .child(div().id("crew-seats").flex_1().min_h_0().overflow_y_scrollbar().child(seats))
      .child(footer);
  }

  /** The crew's badge; a click opens its icon and colour. */
  badge(s, th, cx) {
    const p = th.colors;
    const tone = s.tones[s.tone];
    const button = tip(
      "crew-badge",
      t("crew.badge"),
      hit("crew-badge")
        .rounded(8)
        .p(2)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(badgeTile(s.icons[s.icon], tone, 24, th))
        .on_click((_e, cx) => this.menus.toggle("badge", cx)),
    );
    const icons = row()
      .flex_wrap()
      .gap(4)
      .px(10)
      .pb(6)
      .children(
        s.icons.map((name, i) => {
          const on = s.icon === i;
          return hit(`crew-badge-icon-${i}`)
            .size(28)
            .flex()
            .items_center()
            .justify_center()
            .rounded(6)
            .cursor_pointer()
            .when(on, (d) => d.bg(withAlpha(tone, 0.18)).border_1().border_color(tone))
            .when(!on, (d) => d.hover((h) => h.bg(p.hover)))
            .child(ico(name, 16, on ? tone : p.fg2))
            .on_click(() => this.do("icon", { i }));
        }),
      );
    const tones = row()
      .flex_wrap()
      .gap(8)
      .px(12)
      .pt(2)
      .pb(8)
      .children(
        s.tones.map((c, i) =>
          hit(`crew-badge-tone-${i}`)
            .size(18)
            .rounded_full()
            .cursor_pointer()
            .bg(c)
            .when(s.tone === i, (d) => d.border_2().border_color(p.fg))
            .when(s.tone !== i, (d) => d.hover((h) => h.border_2().border_color(withAlpha(p.fg, 0.4))))
            .on_click(() => this.do("tone", { i })),
        ),
      );
    return col()
      .flex_none()
      .child(button)
      .when(this.menus.is("badge"), (d) =>
        d.child(
          float(
            "crew-badge",
            popMenu(this, cx, `crew-badge-${this.menus.seq}`, [menuLabel(t("crew.badge_icon"), p), icons, menuLabel(t("crew.badge_color"), p), tones], 236, th, (cx) => this.menus.dismiss(cx), { maxW: 236 }),
          ),
        ),
      );
  }

  /** One select of a seat: its trigger and, open, its menu. */
  cell(ix, c, label, lead, options, idOf, pick, th, cx) {
    const p = th.colors;
    const key = `cell-${ix}-${c}`;
    const open = this.menus.is(key);
    const width = W[c + 1];
    const menu = () => {
      const items = options.map((o, i) =>
        menuItem(idOf(o, i), o.label, o.selected, p, o.lead ? o.lead() : null).on_click((_e, cx) => {
          this.menus.close(cx);
          pick(o, i);
        }),
      );
      return float(key, popMenu(this, cx, `${key}-${this.menus.seq}`, items, Math.max(width, 180), th, (cx) => this.menus.dismiss(cx), { maxW: 360, maxH: 360 }));
    };
    return col()
      .w(width)
      .flex_none()
      .child(selectBox(key, label, lead, open, th).on_click((_e, cx) => this.menus.toggle(key, cx)))
      .when(open, (d) => d.child(menu()));
  }

  seat(seat, ix, th, cx) {
    const p = th.colors;
    const role = seat.lead
      ? row().w(W[0]).flex_none().gap(8).child(ico("star", 14, p.accent_text)).child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).truncate().child(t("crew.lead")))
      : div()
          .w(W[0])
          .flex_none()
          .text_size(13)
          .font_weight(SEMIBOLD)
          .text_color(p.fg)
          .child(field(this, `crew-role-${this.props().generation}-${ix}`, { look: "bare", size: "small", weight: SEMIBOLD, value: seat.role, placeholder: t("crew.role_placeholder"), onChange: (text) => this.do("role", { ix, text }) }));
    const agents = seat.agents.map((a) => ({ ...a, lead: () => agentGlyph(`sa-${ix}-${a.id}`, a.id, 14) }));
    const wsIcon = seat.worktree ? "git-branch" : "folder";
    const wsLabel = t(seat.worktree ? "crew.own_worktree" : "crew.shared");
    const workspace = seat.lead
      ? this.cell(
          ix,
          4,
          wsLabel,
          ico(wsIcon, 14, p.fg3),
          [
            { id: "crew.shared", label: t("crew.shared"), selected: !seat.worktree },
            { id: "crew.own_worktree", label: t("crew.own_worktree"), selected: seat.worktree },
          ],
          (o) => `sw-${ix}-${o.id}`,
          (o) => this.do("workplace", { worktree: o.id === "crew.own_worktree" }),
          th,
          cx,
        )
      : row().w(W[5]).flex_none().h(32).px(10).gap(8).text_size(13).text_color(p.fg3).child(ico(wsIcon, 14, p.fg4)).child(div().min_w_0().truncate().child(wsLabel));
    const note = tip(
      `note-${ix}`,
      t("crew.instructions"),
      hit(`note-${ix}`)
        .size(28)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .cursor_pointer()
        .when(seat.show_note, (d) => d.bg(p.accent_soft))
        .when(!seat.show_note, (d) => d.hover((h) => h.bg(p.hover)))
        .child(ico("file-text", 14, seat.show_note ? p.accent_text : p.fg3))
        .on_click(() => this.do("note", { ix })),
    );
    return col()
      .px(20)
      .py(8)
      .gap(8)
      .border_b_1()
      .border_color(p.line)
      .child(
        row()
          .gap(8)
          .child(role)
          .child(this.cell(ix, 0, seat.agent_label, agentGlyph(`cell-${ix}-agent`, seat.agent, 14), agents, (o) => `sa-${ix}-${o.id}`, (o) => this.do("agent", { ix, id: o.id }), th, cx))
          .child(this.cell(ix, 1, seat.model_label, null, seat.models, (o) => `sm-${ix}-${o.id}`, (o) => this.do("model", { ix, id: o.id }), th, cx))
          .child(this.cell(ix, 2, seat.effort_label, null, seat.efforts, (o) => `se-${ix}-${o.id}`, (_o, i) => this.do("effort", { ix, e: i }), th, cx))
          .child(this.cell(ix, 3, seat.access_label, ico("shield", 14, p.fg3), seat.access, (o) => `sp-${ix}-${o.id}`, (_o, i) => this.do("access", { ix, p: i }), th, cx))
          .child(workspace)
          .child(note)
          .when(!seat.lead, (d) => d.child(iconTip(`rm-${ix}`, "x", t("common.remove"), 28, 14, p, () => this.do("remove", { ix })))),
      )
      .when(seat.show_note, (d) =>
        d.child(
          div()
            .pl(W[0] + 8)
            .child(
              field(this, `crew-note-${this.props().generation}-${ix}`, {
                multiline: true,
                rows: 2,
                max_rows: 6,
                value: seat.notes,
                placeholder: t("crew.instructions_placeholder"),
                autofocus: true,
                onChange: (text) => this.do("notes", { ix, text }),
              }),
            ),
        ),
      );
  }

  /** A limit: its value, then − and +. */
  stepper(id, icon, label, op, th) {
    const p = th.colors;
    return row()
      .gap(2)
      .flex_none()
      .child(
        probe(row().id(`${id}-v`), `${id}-v`)
          .h(24)
          .px(8)
          .gap(6)
          .rounded(6)
          .border_1()
          .border_color(p.line)
          .text_size(12)
          .font_weight(MEDIUM)
          .text_color(p.fg2)
          .whitespace_nowrap()
          .child(ico(icon, 12, p.fg2))
          .child(label),
      )
      .child(iconBtn(`${id}-m`, "minus", "", 22, 12, p).on_click(() => this.do(op, { d: -1 })))
      .child(iconBtn(`${id}-p`, "plus", "", 22, 12, p).on_click(() => this.do(op, { d: 1 })));
  }
}
