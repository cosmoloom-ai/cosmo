// The agent picker (Settings › Default agent, onboarding): a trigger with
// the agent's logo and a summary; its popup chooses the agent (installed
// first, the others dimmed with how to install them), the model (list,
// search or a typed custom model), the effort, the account and the
// permission. The search takes the keyboard when the popup opens.
//
// Props: see `ui/agent_picker.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, QUICK, col, dot, enter, field, hit, ico, probe, row, sectionLabel, setField, shield } from "../lib/kit.js";
import { Menus, agentGlyph, float, focusPoint, tip } from "../lib/tasks.js";

export default class AgentPicker extends Surface {
  setup() {
    // The popup's click guard (its open state is Rust's: it focuses the search).
    this.menus = new Menus();
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.id) return div();
    if (s.open && !this.wasOpen) this.menus.seq++;
    this.wasOpen = s.open;

    const trigger = hit(`${s.id}-trigger`)
      .h(32)
      .px(10)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .rounded(8)
      .bg(p.panel)
      .border_1()
      .border_color(s.open ? p.accent : p.border)
      .cursor_pointer()
      .hover((d) => d.bg(p.hover))
      .child(agentGlyph(`${s.id}-trigger`, s.agent, 16))
      .child(div().flex_none().text_size(12.5).font_weight(MEDIUM).text_color(p.fg).child(s.label))
      .child(div().flex_1().min_w_0().text_size(12).text_color(p.muted).truncate().child(s.summary))
      .child(ico("chevron-down", 13, p.faint))
      .on_click(() => {
        if (this.menus.clickOk("popup")) this.do("toggle");
      });
    return col()
      .min_w_0()
      .child(focusPoint(`${s.id}-picker`))
      .child(trigger)
      .when(s.open, (d) => d.child(float(`${s.id}-popup`, this.popup(s, th, cx))));
  }

  /** One option: lead, label, a check when picked. */
  option(o, lead, th, onClick) {
    const p = th.colors;
    let r = hit(o.key)
      .px(8)
      .py(6)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .rounded(6)
      .cursor_pointer()
      .text_size(12.5)
      .text_color(o.selected ? p.fg : p.muted)
      .when(o.selected, (d) => d.bg(p.sel).font_weight(MEDIUM))
      .when(!o.selected, (d) => d.hover((h) => h.bg(p.hover)))
      .when(!!o.dim, (d) => d.opacity(0.55))
      .when(!!lead, (d) => d.child(lead))
      .child(div().flex_1().min_w_0().truncate().child(o.label))
      .on_click(onClick);
    return r;
  }

  column(key, title, body, width, p) {
    return col()
      .w(width)
      .flex_none()
      .h_full()
      .border_r_1()
      .border_color(p.border)
      .child(div().px(12).pt(10).pb(6).flex_none().child(sectionLabel(title, p)))
      // Each column keeps its own scroll place.
      .child(div().id(`col-scroll-${key}`).flex_1().min_h_0().overflow_y_scrollbar().px(6).pb(6).children(body));
  }

  popup(s, th, cx) {
    const p = th.colors;
    const check = (o) => (o.selected ? ico("check", 13, p.accent) : null);
    const agents = s.agents.map((a) =>
      tip(
        a.key,
        a.tip,
        this.option(a, agentGlyph(a.key, a.id, 16), th, () => this.do("agent", { id: a.id }))
          .when(!a.installed, (d) => d.opacity(0.6))
          .child(dot(a.installed ? p.ok : p.faint, 6))
          .when(a.selected, (d) => d.child(ico("check", 13, p.accent))),
        "full",
      ),
    );
    const models = s.models.map((m) => this.option(m, null, th, () => this.do("model", { id: m.id })).when(m.selected, (d) => d.child(check(m))));
    models.push(
      s.takes_model
        ? div()
            .pt(6)
            .flex_none()
            .child(
              field(this, "custom", {
                h: 28,
                prefix: "pencil",
                placeholder: t("picker.custom_model"),
                onEnter: (text, cx) => {
                  this.do("custom", { text });
                  setField(this, cx, "custom", "");
                },
              }),
            )
        : div().px(8).pt(6).text_size(11.5).text_color(p.faint).whitespace_normal().child(t("picker.no_model_flag")),
    );
    const iconOpt = (o, op, payload) =>
      tip(o.key, o.tip, this.option(o, o.icon ? ico(o.icon, 13, p.faint) : null, th, () => this.do(op, payload)).when(o.selected, (d) => d.child(check(o))), "full");
    const efforts = s.efforts.map((e) => iconOpt(e, "effort", { ix: Number(e.id) }));

    const columns = row()
      .h(300)
      .items_start()
      .child(this.column("agent", t("picker.agent"), agents, 190, p))
      .child(this.column("model", t("picker.model"), models, 230, p))
      .child(this.column("effort", t("picker.effort"), efforts, 140, p))
      .when(s.accounts.length > 0, (d) =>
        d.child(this.column("account", t("picker.account"), s.accounts.map((a) => iconOpt(a, "account", { id: a.id === "" ? null : a.id })), 170, p)),
      )
      .when(s.permissions.length > 0, (d) => d.child(this.column("perm", t("picker.permission"), s.permissions.map((o) => iconOpt(o, "perm", { ix: Number(o.id) })), 160, p)));

    const box = probe(col().id(`${s.id}-popup`), `${s.id}-popup`)
      .bg(p.panel)
      .border_1()
      .border_color(p.border)
      .rounded(10)
      .shadow(th.shadows.pop)
      .overflow_hidden()
      .on_mouse_down_out(() => {
        this.menus.closed = "popup";
        this.menus.closedAt = Date.now();
        this.do("close");
      })
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.do("close");
      })
      // The wheel scrolls its lists, not the page under it.
      .child(shield(`${s.id}-shield`))
      .child(
        div()
          .p(8)
          .flex_none()
          .border_b_1()
          .border_color(p.border)
          .child(field(this, "search", { h: 30, prefix: "search", placeholder: t("picker.search"), autofocus: true, onChange: (text) => this.do("search", { text }) })),
      )
      .child(columns);
    // Drops in from just under its trigger.
    return div().pt(4).child(enter(this, cx, box, `${s.id}-in-${this.menus.seq}`, 0, -4, QUICK));
  }
}
