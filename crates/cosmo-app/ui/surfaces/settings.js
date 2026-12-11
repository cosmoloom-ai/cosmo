// Settings (Ctrl+,): the nav (search and the sections) and the section on
// screen, drawn by its pane module (`ui/settings/<pane>.js`).
//
// Props: { section, query, sections: [{ key, label, icon, shown }] }.
// Callbacks: close(). Each pane reads its topic (`set.<pane>`, built only
// while it is read) and runs its action (`set.<pane>` with an `op`); the
// nav runs `set.section`. The dialog's box (size, resize edges, Escape),
// the text fields and the Rust views inside panes are natives
// (`overlays/settings/natives.rs`).
//
// Local state only: which menu is open, the highlight's and the pane's
// fade-ins.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, QUICK, SEMIBOLD, col, empty, fade, hit, ico, iconButton, row, shutByPress, textField, withTip } from "../lib/kit.js";
import { shown } from "../lib/forms.js";
import * as general from "../settings/general.js";
import * as agents from "../settings/agents.js";
import * as extensions from "../settings/extensions.js";
import * as mcp from "../settings/mcp.js";
import * as integrations from "../settings/integrations.js";
import * as machines from "../settings/machines.js";
import * as repos from "../settings/repos.js";
import * as project from "../settings/project.js";
import * as notifications from "../settings/notifications.js";
import * as appearance from "../settings/appearance.js";
import * as terminal from "../settings/terminal.js";
import * as shortcuts from "../settings/shortcuts.js";

/** Section key -> its pane's render. */
const PANES = {
  "settings.general": general.render,
  "settings.agents": agents.render,
  "settings.skills": extensions.skills,
  "settings.plugins": extensions.plugins,
  "settings.mcp": mcp.render,
  "settings.integrations": integrations.render,
  "settings.machines": machines.render,
  "settings.repositories": repos.render,
  "settings.cleanup": () => Native.new("cleanup-view", { kind: "set_view", view: "cleanup" }),
  "settings.project": project.render,
  "settings.notifications": notifications.render,
  "settings.appearance": appearance.render,
  "settings.terminal": terminal.render,
  "settings.shortcuts": shortcuts.render,
};

export default class Settings extends Surface {
  setup() {
    /** The open menu's key, and the one a press outside just closed. */
    this.menu = null;
    this.menuN = 0;
    this.closed = null;
    /** Bumped when the section changes: the highlight and the pane fade in. */
    this.gen = 0;
    this.lastSection = null;
  }

  /** A trigger's click: open its menu, or close it when it is open. */
  toggleMenu(key, cx) {
    if (this.menu === key) {
      this.menu = null;
    } else if (this.closed && this.closed.key === key && Date.now() - this.closed.at < 400) {
      // The press on the trigger already closed it (outside the menu).
      this.closed = null;
      return;
    } else {
      this.menu = key;
      this.menuN += 1;
    }
    cx.notify();
  }

  closeMenu(cx) {
    if (shutByPress()) this.closed = { key: this.menu, at: Date.now() };
    this.menu = null;
    cx.notify();
  }

  navItem(s, on, th, cx) {
    const p = th.colors;
    const item = hit(s.key)
      .h(32)
      .px(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(10)
      .rounded(7)
      .relative()
      .cursor_pointer()
      .text_size(13)
      .flex_none()
      .when(on, (d) => d.text_color(p.fg).font_weight(MEDIUM))
      .when(!on, (d) => d.text_color(p.fg2).hover((h) => h.bg(p.hover)))
      .on_click(() => {
        if (!on) this.act("set.section", { key: s.key });
      });
    // The chosen one's raised background fades in.
    const lift = on ? fade(this, cx, div().absolute().top(0).left(0).w("100%").h(32).rounded(7).bg(p.lift).shadow(th.shadows.lift), `nav-sel-${this.gen}`, QUICK) : null;
    return item
      .when(!!lift, (d) => d.child(lift))
      .child(ico(s.icon, 14, on ? p.accent_text : p.fg3))
      // A label the nav cuts shows whole under the pointer.
      .child(withTip(div().flex_1().min_w_0().truncate().child(s.label), s.label.length > 20 ? s.label : ""));
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const props = this.props();
    const q = props.query ?? "";
    const sections = props.sections ?? [];
    const visible = sections.filter((s) => s.shown);
    if (props.section !== this.lastSection) {
      this.lastSection = props.section;
      this.gen += 1;
      this.menu = null;
    }
    const current = sections.find((s) => s.key === props.section) ?? sections[0] ?? { key: "", label: "" };

    const nav = col()
      .w(188)
      .h_full()
      .flex_none()
      .bg(p.bg_side)
      .border_r_1()
      .border_color(p.line)
      .p(8)
      .gap(2)
      .child(div().px(8).pt(8).pb(8).text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("nav.settings")))
      .child(
        div()
          .pb(8)
          .flex()
          .child(textField(this, "settings-search", { id: "settings-search", value: q, placeholder: t("settings.search"), onChange: (text) => this.act("set.search", { text }) })),
      )
      // The sections scroll; the chosen one is moved into sight when it changes.
      .child(
        Native.new("settings-nav", { kind: "set_nav", to: [this.gen, Math.max(0, visible.findIndex((s) => s.key === current.key))] }).children(
          visible.map((s) => this.navItem(s, s.key === current.key, th, cx)),
        ),
      );

    let body;
    if (visible.length === 0) {
      body = div().h(320).child(empty("search", t("settings.no_match"), "", p));
    } else {
      const ctx = {
        view: this,
        cx,
        th,
        p,
        q,
        title: current.label,
        show: (label) => shown(label, q, current.label),
      };
      const pane = PANES[current.key];
      body = pane ? pane(ctx) : null;
    }

    const head = row()
      .h(56)
      .flex_none()
      .pl(24)
      .pr(12)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(div().flex_1().min_w_0().truncate().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(visible.length ? current.label : t("settings.search")))
      .child(iconButton("set-close", "x", t("common.close"), 28, 14, p, () => this.emit("close")));

    const main = col()
      .flex_1()
      .min_w_0()
      .h_full()
      .child(head)
      .child(
        div()
          // A new section starts at its top.
          .id(`settings-body-${current.key}`)
          .flex_1()
          .min_h_0()
          .overflow_y_scrollbar()
          .child(fade(this, cx, div().pb(16).child(body), `pane-in-${this.gen}`, QUICK)),
      );

    return Native.new("settings-frame", { kind: "set_frame" }).child(nav).child(main);
  }
}

