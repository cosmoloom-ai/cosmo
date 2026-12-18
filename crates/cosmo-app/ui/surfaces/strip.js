// The strip over the sheet (40 px, no separate title bar): the Cosmo mark
// and "Show sidebar" while the sidebar is hidden, the breadcrumb on the
// window's drag area, the bell with its unread count, the Inbox with its
// count, and minimise / maximise / close (drawn by us: the window has no
// title bar). The welcome screen's strip is the drag area and the window
// controls alone.
//
// Placed by `CosmoApp::strip` (and the welcome screen). Props:
//   os: "windows" | "linux" | "macos"   welcome: bool   maximized: bool
//   controls: bool (false: the window manager draws the window's buttons)
//   crumbs: [string]   side_hidden: bool   side_toggles: number   side_sliding: bool
//   unread: number   bell_open: bool   bell_keys: string
//   inbox: number    inbox_open: bool  inbox_keys: string
// Callbacks: show_side(), bell(), inbox(), close().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SLOW, hit, hoverIco, ico, probe, row } from "../lib/kit.js";
import { countBadge, logo, SYSTEM_RED, WHITE } from "../lib/shell.js";

export default class Strip extends Surface {
  render(cx) {
    // The menus this render draws start afresh, as in the other parts
    // (`tip.js`): the window calls this render, not `Surface.beginRender`.
    this.escMenus = [];
    const th = this.theme();
    const p = th.colors;
    const props = this.props();
    const os = props.os ?? "windows";

    // On Windows the drag area is the OS caption: it takes the click
    // before any button inside it sees it, so only the empty part (and the
    // breadcrumb, which takes no clicks) drags the window. Elsewhere the
    // runtime moves the window itself, and a double click maximises.
    const drag = hit("strip-drag").flex_1().min_w_0().h_full().flex().items_center().window_control_area("drag");

    let strip = probe(row().id("strip"), "strip").h(40).flex_none().gap(8);
    if (props.welcome) {
      return strip.child(drag).child(div().pr(8).child(this.controls(os, !!props.maximized, p, props.controls !== false)));
    }

    if (props.side_hidden || props.side_sliding) strip = strip.child(this.sideLead(cx, os, props, p));

    return strip
      .child(drag.child(this.breadcrumb(props.crumbs ?? [], p)))
      .child(this.bell(props, p))
      .child(this.inboxButton(props, p))
      .child(this.controls(os, !!props.maximized, p, props.controls !== false));
  }

  /**
   * The mark and "Show sidebar" while the sidebar is hidden. While the
   * sidebar slides, this lead widens from nothing (or narrows to nothing)
   * in step with the sidebar's column, so the breadcrumb after it moves
   * smoothly instead of jumping when the lead appears or goes. On macOS it
   * starts after the window's own buttons, as the sidebar's top row does.
   */
  sideLead(cx, os, props, p) {
    const pad = os === "macos" ? 76 : 8;
    // The lead's own room plus the strip's 8 px gap after it; `mr(-8)`
    // takes that gap back, so a lead of no width leaves no room at all.
    const width = pad + 24 + 8 + 28 + 8;
    const key = this.slotKey("strip-side", `strip-side-${props.side_toggles ?? 0}`);
    let shown = 1;
    if (props.side_sliding) {
      const started = this.entered.has(key);
      if (!started) {
        this.pendingEnter = this.pendingEnter ?? [];
        this.pendingEnter.push(key);
        this.queueEnter(cx);
      }
      // Hiding the sidebar: from nothing to shown; showing it: the other way.
      shown = started === !!props.side_hidden ? 1 : 0;
    }
    const lead = row()
      .w(width)
      .flex_none()
      .gap(8)
      .pl(pad)
      // While the sidebar slides the window draws the mark, staying put
      // (app.js `sideMark`); this one would ride off with the page.
      .child(logo(24, p).opacity(props.side_sliding ? 0 : 1))
      .child(this.stripButton("show-side", "panel-left", 14, false, t("sidebar.show"), p).on_click(() => this.emit("show_side")));
    return div()
      .id(key)
      .h_full()
      .flex_none()
      .flex()
      .items_center()
      .overflow_hidden()
      .mr(-8)
      .w(width * shown)
      .opacity(shown)
      .transition("width", { duration: SLOW })
      .transition("opacity", { duration: SLOW })
      .child(lead);
  }

  /** Earlier parts in fg-3, the last in fg-2; long names are cut, never pushed off. */
  breadcrumb(parts, p) {
    const n = parts.length;
    const items = [];
    parts.forEach((part, i) => {
      if (i > 0) items.push(ico("chevron-right", 12, p.fg3));
      const last = i + 1 === n;
      items.push(
        div()
          .min_w_0()
          .truncate()
          .when(!last, (d) => d.flex_shrink_0().max_w(240))
          .when(last, (d) => d.text_color(p.fg2).font_weight(MEDIUM))
          .child(part),
      );
    });
    return row().gap(8).pl(8).min_w_0().overflow_hidden().text_size(13).text_color(p.fg3).whitespace_nowrap().children(items);
  }

  bell(props, p) {
    const tip = props.bell_keys ? `${t("notices.title")} · ${props.bell_keys}` : t("notices.title");
    const button = this.stripButton("bell", "bell", 14, !!props.bell_open, tip, p).on_click(() => this.emit("bell"));
    return probe(div().id("bell-wrap"), "bell-wrap")
      .relative()
      .flex_none()
      .child(button)
      .when((props.unread ?? 0) > 0, (d) => d.child(countBadge(props.unread, p)));
  }

  /** A 28 px icon button of the strip: brighter under the pointer, filled while its panel is open. */
  stripButton(id, icon, size, on, tip, p) {
    return hit(id)
      .group(`${id}-g`)
      .relative()
      .size(28)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .when(on, (d) => d.bg(p.active))
      .hover((s) => s.bg(p.hover))
      .tooltip(tip)
      .child(hoverIco(`${id}-g`, icon, size, on ? p.fg : p.fg2, p.fg));
  }

  inboxButton(props, p) {
    const on = !!props.inbox_open;
    const tip = props.inbox_keys ? `${t("nav.inbox")} · ${props.inbox_keys}` : t("nav.inbox");
    return this.stripButton("inbox-btn", "inbox", 16, on, tip, p)
      .on_click(() => this.emit("inbox"))
      .when((props.inbox ?? 0) > 0, (d) => d.child(countBadge(props.inbox, p)));
  }

  /** Minimise / maximise / close; none on macOS, nor where the window
   *  manager draws its own (`shown` false). */
  controls(os, maximized, p, shown) {
    if (os === "macos" || !shown) return div();
    const linux = os === "linux";
    const button = (id, icon, area, close) => {
      let b = hit(id)
        .w(46)
        .h_full()
        .flex()
        .items_center()
        .justify_center()
        .text_color(p.fg2)
        .window_control_area(area)
        .hover((s) => s.bg(close ? SYSTEM_RED : p.hover));
      // Windows answers these areas itself (snap layouts included); on
      // Linux the clicks are ours.
      if (linux) {
        b = b.on_click((_e, cx) => {
          cx.stop_propagation();
          if (area === "min") window.minimize_window();
          else if (area === "max") window.zoom_window();
          // Asks first while agents or terminals run (the app's handler).
          else this.emit("close");
        });
      }
      return b.group(`${id}-g`).child(hoverIco(`${id}-g`, icon, 14, p.fg2, close ? WHITE : p.fg));
    };
    return row()
      .h(40)
      .flex_none()
      .ml(4)
      .mr(-8)
      .child(button("win-min", "window-minimize", "min", false))
      .child(button("win-max", maximized ? "window-restore" : "window-maximize", "max", false))
      .child(button("win-close", "window-close", "close", true));
  }
}
