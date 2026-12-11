// The floating terminal (Ctrl+Alt+A / Cmd+Option+A): a panel of shell tabs
// over the app, not tied to a workspace. The tab strip on top (a plugin
// pane's tab carries its title), + for a new shell, the key that toggles it
// and Hide; the active tab's terminal (the shared `terminal` native) fills
// the rest. Rust (`ui/floating_terminal.rs`) keeps the shells, the panel's
// place and the keyboard.
//
// Props: { tabs: [{ key, title }], active, keys }. Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, SEMIBOLD, col, enter, ico, iconButton, probe, row, shield } from "../lib/kit.js";
import { terminal } from "../lib/work.js";

export default class FloatingTerminal extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  tab(tab, i, on, p) {
    return probe(div().id(`float-tab-${i}`), `float-tab-${i}`)
      .h(28)
      .max_w(220)
      .pl(10)
      .pr(4)
      .flex()
      .flex_row()
      .items_center()
      .gap(6)
      .rounded(6)
      .cursor_pointer()
      .text_size(12)
      .flex_none()
      .when(on, (d) => d.bg(p.lift).text_color(p.fg))
      .when(!on, (d) => d.text_color(p.fg3).hover((s) => s.bg(p.hover).text_color(p.fg2)))
      .child(ico("square-terminal", 12, on ? p.accent_text : p.fg3))
      .child(div().min_w_0().truncate().child(tab.title))
      .tooltip(tab.title)
      .child(
        iconButton(`float-tab-close-${i}`, "x", t("term.close"), 20, 11, p, (_e, cx) => {
          cx.stop_propagation();
          this.do("close", { i });
        }),
      )
      .on_click(() => this.do("pick", { i }));
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    const tabs = s.tabs ?? [];
    const active = tabs[s.active];
    const strip = row()
      .h(40)
      .flex_none()
      .px(8)
      .gap(4)
      .border_b_1()
      .border_color(p.line)
      .child(div().px(6).flex_none().text_size(12).font_weight(SEMIBOLD).text_color(p.fg2).child(t("term.floating")))
      .child(
        div()
          .id("float-tabs")
          .flex_1()
          .min_w_0()
          .flex()
          .flex_row()
          .items_center()
          .gap(4)
          .overflow_x_scroll()
          .children(tabs.map((tab, i) => this.tab(tab, i, i === s.active, p)))
          .child(iconButton("float-new", "plus", t("term.new"), 24, 13, p, () => this.do("new"))),
      )
      .child(div().flex_none().text_size(11).text_color(p.fg4).whitespace_nowrap().child(s.keys))
      .child(iconButton("float-hide", "minimize-2", t("term.floating_hide"), 24, 13, p, () => this.do("hide")));
    const panel = probe(col().id("floating-terminal"), "floating-terminal")
      .size_full()
      .bg(p.raised)
      .rounded(12)
      .shadow(th.shadows.pop)
      .border_1()
      .border_color(p.line_strong)
      .overflow_hidden()
      .child(shield("float-shield"))
      .child(strip)
      .child(div().flex_1().min_h_0().flex().when(!!active, (d) => d.child(terminal(active.key))));
    return div().size_full().child(enter(this, cx, panel.size_full(), "float-in", 0, 6, BASE));
  }
}
