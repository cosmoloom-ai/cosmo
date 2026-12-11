// Project › Screens: describe a screen, an agent writes it as one runnable
// HTML file; screens sit on a canvas (a web view where the platform has one:
// the native `screens_canvas`; elsewhere previews) and can be revised or
// turned into a task from the panel beside.
//
// Props: see `pages/screens.rs` (`Props`). Callbacks: generate({ text }),
// revise({ text }), device({ d }), select({ name }), run(), task(),
// delete(), canvas().

import { Native, t } from "cosmo";
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btn, btnIcon, busy, code, col, empty, field, fieldText, hit, ico, iconButton, labeled, muted, row, seg, segmented, tag } from "../lib/kit.js";
import { page } from "../lib/places.js";

export default class Screens extends Surface {
  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.devices) return div();

    const describeKey = `describe-${s.describe_n}`;
    // A narrow page wraps the bar: the devices and Generate go under the field.
    const bar = row()
      .flex_none()
      .flex_wrap()
      .px(20)
      .py(10)
      .gap(8)
      .border_b_1()
      .border_color(p.line)
      .child(ico("palette", 14, p.accent))
      .child(div().flex_1().min_w(200).child(field(this, describeKey, { placeholder: t("screens.describe_placeholder"), onEnter: (text) => this.emit("generate", { text }) })))
      .child(segmented(p).children(s.devices.map((d) => seg(`dev-${d.key}`, d.label, d.on, th).on_click(() => this.emit("device", { d: d.key })))))
      .child(btnIcon("scr-gen", "sparkles", t("screens.generate"), "primary", false, th).on_click(() => this.emit("generate", { text: fieldText(this, describeKey) })));

    const bg = th.dark ? p.bg : p.raised;
    let board;
    if (s.empty) board = empty("palette", t("screens.empty"), t("screens.empty_hint"), p);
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

    const body = col()
      .size_full()
      .child(bar)
      .child(
        row()
          .flex_1()
          .min_h_0()
          .items_start()
          .child(div().flex_1().h_full().min_w_0().child(board))
          .when(!!s.side, (d) => d.child(this.side(s.side, s, th))),
      );
    const actions = [code(".cosmo/ui", th), btnIcon("canvas", "layout-grid", t("screens.open_canvas"), "secondary", false, th).on_click(() => this.emit("canvas"))];
    return page("screens", t("nav.screens"), actions, body, p);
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

  side(sd, s, th) {
    const p = th.colors;
    const reviseKey = `revise-${s.revise_n}`;
    return col()
      .w(320)
      .h_full()
      .flex_none()
      .border_l_1()
      .border_color(p.line)
      .bg(p.panel)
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
              .child(
                row()
                  .gap(8)
                  .flex_wrap()
                  .child(btnIcon("scr-run", "play", t("screens.run"), "primary", false, th).on_click(() => this.emit("run")))
                  .child(btnIcon("scr-task", "kanban", t("screens.to_task"), "secondary", false, th).on_click(() => this.emit("task"))),
              )
              .child(
                labeled(
                  t("screens.revise"),
                  row()
                    .gap(8)
                    .child(ico("sparkles", 14, p.accent))
                    .child(div().flex_1().min_w_0().child(field(this, reviseKey, { placeholder: t("screens.revise_placeholder"), onEnter: (text) => this.emit("revise", { text }) }))),
                  p,
                ),
              )
              .child(labeled(t("screens.prompt"), muted(sd.prompt, p).whitespace_normal(), p))
              .child(code(sd.file, th))
              .child(row().child(btn("scr-del", t("common.delete"), "danger", false, th).on_click(() => this.emit("delete")))),
          ),
      );
  }
}
