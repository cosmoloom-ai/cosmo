// The mobile emulator pane: the screen of an Android emulator or device
// (adb) or an iOS Simulator, refreshed while open. A press on the screen
// taps there (Android); Back, Home, Recent apps and Rotate send the
// hardware keys; Attach makes it the workspace's device for the agents.
// The screen is a native (`emu_screen`, `overlays/emulator.rs`).
//
// Props: see `overlays/emulator.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { btn, btnIcon, empty, ico, iconButton, modal, modalHeader, muted, probe, row, seg, segmented, withTip } from "../lib/kit.js";
import { focusPoint } from "../lib/tasks.js";

export default class Emulator extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.devices) return div();

    const devices = segmented(p).children(s.devices.map((d, i) => seg(`emu-dev-${i}`, d.label, d.on, th).on_click(() => this.do("device", { i }))));

    // The screen at its aspect ratio, as tall as fits (520 px at most).
    let screen;
    if (s.screen) {
      const [w, h] = s.screen;
      const top = Math.min(72, Math.max(((s.vh || 800) - 560) / 2, 24));
      const height = Math.max(160, Math.min(520, (s.vh || 800) - top - 16 - 52 - 44 - 46 - 30 - 32));
      const width = (height * w) / Math.max(1, h);
      screen = div()
        .flex_1()
        .min_h_0()
        .flex()
        .justify_center()
        .items_center()
        .child(div().w(width).h(height).flex_none().rounded(12).overflow_hidden().border_1().border_color(p.line_strong).child(Native.new("emu-screen", { kind: "emu_screen" })));
    } else {
      screen = div().flex_1().min_h_0().child(empty("smartphone", s.msg, "", p));
    }

    const controls = row()
      .gap(6)
      .px(16)
      .py(8)
      .flex_none()
      .border_t_1()
      .border_color(p.sheet_line)
      .when(s.android, (r) =>
        r
          .child(btnIcon("emu-back", "arrow-left", t("emulator.back"), "secondary", true, th).on_click(() => this.do("key", { key: "back" })))
          .child(btnIcon("emu-home", "house", t("emulator.home"), "secondary", true, th).on_click(() => this.do("key", { key: "home" })))
          .child(btnIcon("emu-recents", "layout-grid", t("emulator.recents"), "secondary", true, th).on_click(() => this.do("key", { key: "recents" })))
          .child(btnIcon("emu-rotate", "rotate-cw", t("emulator.rotate"), "secondary", true, th).on_click(() => this.do("rotate"))),
      )
      .when(!s.android && s.has_device, (r) => r.child(div().min_w_0().child(muted(t("emulator.ios_view"), p))))
      .child(div().flex_1())
      .when(!!s.error, (r) => r.child(withTip(div().max_w(260).truncate().text_size(12).text_color(p.st_err).child(s.error ?? ""), s.error)))
      .when(s.has_device, (r) => r.child(btn("emu-attach", t("emulator.attach"), "primary", true, th).on_click(() => this.do("attach"))));

    return probe(modal(th).id("emulator"), "emulator")
      .w(560)
      .h(720)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.do("close");
      })
      .child(focusPoint("emulator"))
      .child(modalHeader(t("emulator.title"), ico("smartphone", 16, p.accent_text), [], iconButton("emu-close", "x", t("common.close"), 28, 14, p, () => this.do("close")), p))
      .when(s.devices.length > 0, (d) => d.child(div().id("emu-devices").flex_none().px(16).py(8).overflow_x_scrollbar().child(devices)))
      .child(screen)
      // The keys and Attach (an empty bar without a device or an error).
      .when(s.android || s.has_device || !!s.error, (d) => d.child(controls))
      // How to tap, under a screen (nothing to tap without one).
      .when(!!s.screen, (d) => d.child(div().px(16).pb(10).flex_none().child(muted(t("emulator.tap_hint"), p))));
  }
}
