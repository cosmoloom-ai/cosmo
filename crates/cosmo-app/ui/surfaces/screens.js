// Project › Screens: screens sit on a canvas (a web view where the platform
// has one: the native `screens_canvas`; elsewhere previews), with the "Ask an
// agent" bar under it — the same bar as Diagrams' (`lib/ask.js`): with no
// screen selected it designs a new one for each picked device (progress per
// device in the panel beside), with one selected it changes that screen. The
// panel beside shows the selected screen: full screen, open in a browser,
// make a task. Full screen hides the bar and the panel, so the canvas's
// full-screen view has the page.
//
// Props: see `pages/screens.rs` (`Props`). Callbacks: ask({ text, target }),
// device({ d }), select({ name }), full(), run(), task(), delete(),
// canvas(), open({ key }), batch_cancel(), batch_close().

import { Native, t } from "cosmo";
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btn, btnIcon, busy, code, col, empty, hit, ico, iconButton, labeled, menuLabel, muted, row, tag } from "../lib/kit.js";
import { page, toggleMenu, viewMenu } from "../lib/places.js";
import { askBar, batchList } from "../lib/ask.js";

export default class Screens extends Surface {
  setup() {
    this.menu = null;
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.ask) return div();

    const bg = th.dark ? p.bg : p.raised;
    let board;
    if (s.empty) board = div().size_full().bg(bg).child(empty("palette", t("screens.empty"), t("screens.empty_hint"), p));
    else if (s.in_page) board = div().size_full().bg(bg).child(Native.new("screens-canvas", { kind: "screens_canvas" }));
    else
      board = hit("screens-board")
        .size_full()
        .bg(bg)
        .overflow_y_scrollbar()
        .child(
          div()
            .p(28)
            .flex()
            .flex_wrap()
            .gap(28)
            .when(!!s.busy, (d) => d.child(div().w(260).h(170).rounded(10).border_1().border_dashed().border_color(p.accent).flex().items_center().justify_center().child(busy(s.busy, p))))
            .children(s.cards.map((c) => this.card(c, s, th))),
        );

    // The ask bar under the canvas (a web view cannot have anything drawn over it).
    const dock = div()
      .flex_none()
      .px(16)
      .pt(10)
      .pb(14)
      .bg(bg)
      .flex()
      .flex_row()
      .justify_center()
      .child(askBar(this, s.ask, th, cx, { width: 640, lead: s.selected ? null : this.devicePicker(s, th, cx) }));
    const canvasCol = col()
      .flex_1()
      .h_full()
      .min_w_0()
      .child(div().flex_1().min_h_0().child(board))
      .when(!s.full, (d) => d.child(dock));

    let side = null;
    if (!s.full) {
      if (s.batch) side = this.batchPanel(s.batch, th);
      else if (s.side) side = this.side(s.side, th);
    }
    const body = row()
      .size_full()
      .items_start()
      .child(canvasCol)
      .when(!!side, (d) => d.child(side));
    const actions = [code(".cosmo/ui", th), btnIcon("canvas", "layout-grid", t("screens.open_canvas"), "secondary", false, th).on_click(() => this.emit("canvas"))];
    return page("screens", t("nav.screens"), actions, body, p);
  }

  /** The devices a new screen is designed for: one screen each. */
  devicePicker(s, th, cx) {
    const p = th.colors;
    let c = col().child(
      hit("ask-devices")
        .h(28)
        .px(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(6)
        .rounded(6)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(ico(s.devices_icon, 14, p.fg3))
        .child(div().text_size(12).text_color(p.fg2).whitespace_nowrap().child(s.devices_label))
        .child(ico("chevron-down", 11, p.fg4))
        .on_click((_e, cx) => toggleMenu(this, "devices", cx)),
    );
    if (this.menu === "devices") {
      const items = [menuLabel(t("screens.design_for"), p)].concat(
        s.devices.map((d) =>
          // Picking stays in the menu: several devices make several screens.
          hit(`dev-${d.key}`)
            .h(32)
            .px(12)
            .flex()
            .flex_row()
            .items_center()
            .gap(10)
            .cursor_pointer()
            .hover((x) => x.bg(p.hover))
            .child(div().size(16).flex_none().rounded(4).flex().items_center().justify_center().when(d.on, (x) => x.bg(p.accent).child(ico("check", 11, p.accent_fg))).when(!d.on, (x) => x.border_1().border_color(p.line_strong)))
            .child(ico(d.icon, 14, p.fg3))
            .child(div().flex_1().text_size(13).text_color(p.fg).child(d.label))
            .child(div().text_size(11).text_color(p.fg4).child(d.size))
            .on_click(() => this.emit("device", { d: d.key })),
        ),
      );
      c = c.child(viewMenu(this, cx, "devices", items, 260, th));
    }
    return c;
  }

  card(c, s, th) {
    const p = th.colors;
    const sel = s.selected === c.name;
    const preview = c.thumb
      ? Native.new(`thumb-${c.name}`, { kind: "place_image", path: c.thumb, w: c.w, h: c.h })
      : col()
          .size_full()
          .items_center()
          .justify_center()
          .gap(6)
          .child(ico("app-window", 26, p.fg4))
          .child(div().text_size(11).text_color(p.fg4).child(s.has_browser ? t("screens.rendering") : t("screens.no_preview")));
    return col()
      .id(`screen-${c.name}`)
      .gap(8)
      .cursor_pointer()
      .child(row().gap(6).child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg).max_w(200).truncate().child(c.title)).child(tag(c.device, "accent", p)))
      .child(
        div()
          .w(c.w)
          .h(c.h)
          .rounded(10)
          .overflow_hidden()
          .border_color(sel ? p.accent : p.line)
          .when(sel, (d) => d.border_2())
          .when(!sel, (d) => d.border_1())
          .bg(p.panel)
          .shadow(th.shadows.card)
          .child(preview),
      )
      .on_click(() => this.emit("select", { name: c.name }));
  }

  /** A column beside the canvas. */
  column(th) {
    const p = th.colors;
    return col().w(320).h_full().flex_none().border_l_1().border_color(p.line).bg(p.panel);
  }

  batchPanel(b, th) {
    return this.column(th).child(batchList(this, b, th, { pad: 14, maxWidth: 320 }));
  }

  side(sd, th) {
    const p = th.colors;
    return this.column(th)
      .child(
        row()
          .flex_none()
          .px(14)
          .h(44)
          .gap(6)
          .border_b_1()
          .border_color(p.line)
          .child(div().flex_1().min_w_0().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).truncate().child(sd.title))
          .child(iconButton("scr-close", "x", t("common.close"), 28, 16, p).on_click(() => this.emit("select", { name: null }))),
      )
      .child(
        hit("scr-side")
          .flex_1()
          .min_h_0()
          .overflow_y_scrollbar()
          .child(
            col()
              .p(14)
              .gap(12)
              .child(row().gap(6).child(tag(sd.device, "accent", p)).child(muted(sd.size, p)).when(sd.busy, (d) => d.child(busy(t("screens.revising"), p, "scr-busy"))))
              .child(
                row()
                  .gap(8)
                  .flex_wrap()
                  .child(btnIcon("scr-full", "maximize", t("screens.fullscreen"), "primary", false, th).on_click(() => this.emit("full")))
                  .child(btnIcon("scr-run", "external-link", t("screens.open_browser"), "secondary", false, th).on_click(() => this.emit("run")))
                  .child(btnIcon("scr-task", "kanban", t("screens.to_task"), "secondary", false, th).on_click(() => this.emit("task"))),
              )
              .child(div().text_size(12).text_color(p.fg3).whitespace_normal().child(t("screens.change_hint")))
              .child(labeled(t("screens.prompt"), muted(sd.prompt, p).whitespace_normal(), p))
              .child(code(sd.file, th))
              .child(row().child(btn("scr-del", t("common.delete"), "danger", false, th).on_click(() => this.emit("delete")))),
          ),
      );
  }
}
