// The window: the one surface `CosmoApp` (app.rs) places. Rust keeps the
// state, actions, timers and the needs and notices logic; this lays the
// window out:
//
//   sidebar column (slides when hidden or shown) | strip
//                                                | sheet: the page, toasts
//                                                | status bar
//   the Inbox drawer and the bell panel over the right side,
//   the floating terminal, the overlay layer (scrim + dialog, both
//   animated in), confirm dialogs, an agent's sign-in, What's new,
//   onboarding and the pet, in that order; a feature tip over the page.
//
// With no workspace open: the welcome screen (Open folder, recent folders).
//
// The strip, the toasts, the status bar and the tip are parts (ui/lib/app.js):
// their surfaces' own code, drawn here. Rust views are the `app_view`
// native. Props (app/root.rs `RootProps`): has_ws, vh, welcome, wstrip,
// strip, side { hidden, anim }, place_motion, toasts, status, inbox_open,
// bell_open, inbox_leaving, bell_leaving, overlay_leaving, whats_new, tip.
// A closing drawer, panel or dialog is still drawn for a moment: it fades
// out where it was (Rust keeps its view until then). Topic `app.overlay`: { kind, top, closable, n }.
// Callback: do({ op, index?, id? }).

import { div, svg } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, QUICK, SLOW, btn, col, enter, fade, hit, ico, modal, modalFooter, probe, row, sectionLabel, shield } from "../lib/kit.js";
import { closeButton, logo, modalHeader } from "../lib/shell.js";
import { part, view } from "../lib/app.js";
import Strip from "./strip.js";
import StatusBar from "./status_bar.js";
import Tip from "./tip.js";
import Toasts from "./toasts.js";

export default class App extends Surface {
  setup(_cx) {
    this.strip = part(Strip, this, "strip");
    this.wstrip = part(Strip, this, "wstrip");
    this.toasts = part(Toasts, this, "toasts");
    this.statusBar = part(StatusBar, this, "status");
    this.tip = part(Tip, this, "tip");
    /** The page's enter animation: the kind of place last drawn, and how many switches. */
    this.place = null;
    this.placeSwitches = 0;
    /** The one-shot animation key each slot uses now (`slotKey`). */
    this.slotKeys = new Map();
  }

  /**
   * `key` is now the one-shot animation key of `slot` (the open dialog,
   * its scrim, the page, the sidebar's slide). Each carries a counter that
   * only moves on, so the key it replaces never comes back: it leaves
   * `entered`, which would otherwise grow by one for every dialog opened
   * while the window lives.
   */
  slotKey(slot, key) {
    const prev = this.slotKeys.get(slot);
    if (prev !== undefined && prev !== key) this.entered.delete(prev);
    this.slotKeys.set(slot, key);
    return key;
  }

  op(op, extra) {
    this.emit("do", { ...(extra ?? {}), op });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    const ov = this.state("app.overlay");
    return div()
      .id("app")
      .relative()
      .size_full()
      .bg(p.backdrop)
      .text_color(p.fg)
      .font_family(th.fonts.ui)
      .text_size(13)
      .line_height("20px")
      .child(s.has_ws ? this.shell(cx, th, s) : this.welcome(cx, th, s))
      // Floating terminal (Ctrl+Alt+A), under the dialogs.
      .child(view("floating"))
      .when(!!ov, (d) => d.child(this.overlay(cx, th, ov, s.vh ?? 720)))
      .when(!ov && !!s.overlay_leaving, (d) => d.child(this.overlayLeaving(th, s.overlay_leaving, s.vh ?? 720)))
      .child(view("dialogs"))
      // An agent's sign-in, above every dialog (Settings opens it).
      .child(view("login"))
      .when(!!s.whats_new, (d) => d.child(this.whatsNew(th, s.whats_new)))
      .child(view("onboarding"))
      .child(view("pet"));
  }

  /** Sidebar, strip, sheet and status bar; the drawer and the bell panel over them. */
  shell(cx, th, s) {
    const p = th.colors;
    const slide = this.sideSlide(cx, s.side);
    // Hidden and still: the column is there at no width, the page keeps its gap.
    const away = !!s.side?.hidden && !slide;
    const sheet = probe(div().id("sheet"), "sheet")
      .flex_1()
      .min_h_0()
      .relative()
      .bg(p.sheet)
      .rounded(12)
      .shadow(th.shadows.sheet)
      .overflow_hidden()
      .child(this.page(cx, s.place_motion))
      // Feature tips, one at a time, centred over the page when nothing
      // else is in the way.
      .when(!!s.tip, (d) => d.child(this.tip.render(cx)))
      .child(this.toasts.render(cx));
    const page = col()
      .flex_1()
      .min_w_0()
      .h_full()
      .pr(8)
      .pb(8)
      // With the sidebar gone the page keeps a gap at its left.
      .when(away, (d) => d.pl(8))
      .child(this.strip.render(cx))
      .child(sheet)
      .when(!!s.status, (d) => d.child(this.statusBar.render(cx)));
    return row()
      .size_full()
      .child(this.sideColumn(s.side, slide))
      .child(page)
      .when(!!slide, (d) => d.children(this.sideMark(slide, s.strip?.os === "macos", p)))
      // The Inbox slides in from the right edge (the drawer animates itself)
      // and back out when it closes; the bell panel fades.
      .when(!!s.inbox_open || !!s.inbox_leaving, (d) =>
        d.child(div().absolute().top(40).right(8).bottom(8).child(this.leaves(div().h_full().child(view("inbox")), "inbox-layer", !s.inbox_open, 16, 0))),
      )
      .when(!!s.bell_open || !!s.bell_leaving, (d) =>
        d.child(div().absolute().top(44).right(56).child(this.leaves(div().child(view("bell")), "bell-layer", !s.bell_open, 0, -6))),
      );
  }

  /**
   * A layer that fades out (sliding `(dx, dy)` px) once `out` is set; the
   * same id while it is open, so the change animates. Closing is quicker
   * than opening.
   */
  leaves(el, id, out, dx, dy) {
    return el
      .id(id)
      .relative()
      .opacity(out ? 0 : 1)
      .left(out ? dx : 0)
      .top(out ? dy : 0)
      .transition("opacity", { duration: QUICK })
      .transition("left", { duration: QUICK })
      .transition("top", { duration: QUICK });
  }

  /**
   * The sidebar's slide while it runs: whether it opens, the sidebar's
   * width, whether the script has set it going (not on its first frame,
   * which draws everything where it was), and how far it is shown at the
   * end it now heads for (the transitions carry it there).
   */
  sideSlide(cx, side) {
    const a = side?.anim;
    if (!a) return null;
    const key = this.slotKey("side", `side-slide-${a.toggle}`);
    const started = this.entered.has(key);
    if (!started) {
      this.pendingEnter = this.pendingEnter ?? [];
      this.pendingEnter.push(key);
      this.queueEnter(cx);
    }
    // Opening: from nothing to shown; closing: the other way.
    return { opening: !!a.opening, width: a.width, started, shown: started === !!a.opening ? 1 : 0 };
  }

  /**
   * The sidebar's column, always drawn and always under the same id. The
   * sidebar's script view is kept by its place among the window's element
   * ids: a column that took a new id for each slide, or went away while
   * the sidebar was hidden, gave the sidebar a fresh script view each time
   * it came back, drawn empty for a frame and with its scroll, folds and
   * selection lost, which flickered as the sidebar appeared. Hidden, the
   * column has no width (nothing of it is seen or clicked). While it
   * slides, its width runs between the 8 px gap the page keeps and the
   * sidebar's width (the sidebar is clipped at its own width, so its rows
   * do not reflow); otherwise the sidebar sizes it (and its edge drag
   * resizes it without this script).
   */
  sideColumn(side, slide) {
    const column = hit("side-column").h_full().flex_none().overflow_hidden().child(view("sidebar"));
    if (!slide) return side?.hidden ? column.w(0).opacity(0) : column;
    return column
      .w(8 + Math.max(0, slide.width - 8) * slide.shown)
      .opacity(slide.shown)
      .transition("width", { duration: SLOW })
      .transition("opacity", { duration: SLOW });
  }

  /**
   * The mark while the sidebar slides. At rest the sidebar's top row draws
   * it (28 px, level with the window's buttons) or, with the sidebar
   * hidden, the strip does (24 px, a little higher, in the 40 px strip).
   * During a slide the strip's mark would ride off with the page and the
   * sidebar's would fade and be clipped with its column: two marks, one
   * moving, one wiping in. So the strip hides its own (`side_sliding`) and
   * this one, over a backdrop patch that hides the sidebar's, goes from
   * where the mark was to where it will be: one mark that stays put.
   */
  sideMark(slide, mac, p) {
    const left = 8 + (mac ? 76 : 8);
    const inSidebar = { top: 10, size: 28 };
    const inStrip = { top: 8, size: 24 };
    const at = slide.started === slide.opening ? inSidebar : inStrip;
    // Backdrop on backdrop: only the sidebar's mark beneath disappears.
    const patch = div().absolute().left(left - 1).top(inSidebar.top - 1).size(inSidebar.size + 2).bg(p.backdrop);
    const mark = div()
      .id("side-mark")
      .absolute()
      .left(left)
      .top(at.top)
      .w(at.size)
      .h(at.size)
      .transition("top", { duration: SLOW })
      .transition("width", { duration: SLOW })
      .transition("height", { duration: SLOW })
      .child(svg("brand/mark-ink-tight.svg").absolute().top(0).left(0).size_full().text_color(p.fg))
      .child(svg("brand/mark-accent-tight.svg").absolute().top(0).left(0).size_full().text_color(p.accent));
    return [patch, mark];
  }

  /**
   * The page. Switching to another kind of place fades the new one in,
   * rising 6 px (not the session page, which animates its chat itself, nor
   * a terminal).
   */
  page(cx, motion) {
    if (motion !== this.place) {
      this.place = motion;
      if (motion) this.placeSwitches += 1;
    }
    const page = view("place");
    if (!motion) return page;
    return enter(this, cx, div().size_full().child(page), this.slotKey("page", `${motion}-${this.placeSwitches}`), 0, 6, BASE);
  }

  /**
   * The open overlay over the window: the scrim fades in, the dialog fades
   * in settling 8 px down. A click on the scrim closes it (not Settings). A
   * short window lifts the dialog and caps its height (its own list
   * scrolls) instead of letting it run off the bottom.
   */
  overlay(cx, th, ov, vh) {
    const top = Math.min(ov.top, Math.max((vh - 560) / 2, 24));
    const scrim = hit("scrim")
      .absolute()
      .inset_0()
      .when(!!ov.closable, (d) => d.on_click(() => this.op("close_overlay")));
    const dialog = enter(this, cx, col().pt(top).pb(16).max_h(vh).child(view("overlay")), this.slotKey("overlay", `overlay-in-${ov.kind}-${ov.n}`), 0, 8, SLOW);
    return fade(this, cx, this.layer(th, "overlay").child(scrim).child(dialog), this.slotKey("scrim", `scrim-in-${ov.kind}-${ov.n}`), QUICK);
  }

  /**
   * The overlay that just closed: its scrim and dialog fade out (the dialog
   * settling the 8 px back down), under the same keys they came in with.
   * Clicks already go through to the window.
   */
  overlayLeaving(th, ov, vh) {
    const top = Math.min(ov.top, Math.max((vh - 560) / 2, 24));
    const dialog = col()
      .pt(top)
      .pb(16)
      .max_h(vh)
      .child(view("overlay"))
      .id(`overlay-in-${ov.kind}-${ov.n}`)
      .relative()
      .opacity(0)
      .left(0)
      .top(8)
      .transition("opacity", { duration: QUICK })
      .transition("left", { duration: QUICK })
      .transition("top", { duration: QUICK });
    return this.layer(th, "overlay", false).child(dialog).id(`scrim-in-${ov.kind}-${ov.n}`).opacity(0).transition("opacity", { duration: QUICK });
  }

  /** A full-window layer on the scrim colour that keeps the mouse from what is under it (`shielded`). */
  layer(th, id, shielded = true) {
    return col()
      .absolute()
      .inset_0()
      .bg(th.colors.scrim)
      .items_center()
      .when(shielded, (d) => d.child(shield(`${id}-shield`)))
      // Web views (the screens canvas) hide while a modal covers them.
      .child(Native.new(`${id}-cover`, { kind: "cover" }));
  }

  /** What's new: a version's release notes (closed with its buttons or Escape). */
  whatsNew(th, version) {
    const p = th.colors;
    const close = () => this.op("whats_new.close");
    const dialog = probe(modal(th).id("whats-new"), "whats-new")
      .w(600)
      .child(
        modalHeader(
          t("whats_new.title", { version }),
          ico("sparkles", 16, p.accent_text),
          [],
          closeButton("whats-new-close", t("common.close"), p).on_click(close),
          p,
        ),
      )
      .child(div().id("whats-new-body").h(380).child(view("whats_new")))
      .child(
        modalFooter(
          btn("whats-new-page", t("whats_new.release_page"), "ghost", false, th).on_click(() => this.op("whats_new.page")),
          btn("whats-new-ok", t("whats_new.got_it"), "primary", false, th).on_click(close),
          p,
        ),
      );
    return this.layer(th, "whats-new").child(div().pt(110).child(dialog));
  }

  /** No workspace open: the strip's drag area and window controls, the mark, Open folder and the recent folders. */
  welcome(cx, th, s) {
    const p = th.colors;
    const w = s.welcome ?? { recent: [], keys: null };
    const open = btn("open-folder", t("welcome.open"), "primary", false, th)
      .when(!!w.keys, (d) => d.child(div().text_size(11).opacity(0.75).child(w.keys)))
      .on_click(() => this.op("open_folder"));
    const recent = (w.recent ?? []).map((r, i) =>
      hit(`recent-${i}`)
        .h(36)
        .flex_none()
        .px(10)
        .flex()
        .flex_row()
        .items_center()
        .gap(10)
        .rounded(6)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        // A long path is cut: the whole of it on hover.
        .when(r.path.length > 48, (d) => d.tooltip(r.path))
        .on_click(() => this.op("open_recent", { index: i }))
        .child(ico("folder", 14, p.fg3))
        .child(div().flex_none().max_w(200).truncate().text_size(13).text_color(p.fg).child(r.name))
        .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg3).child(r.path)),
    );
    return col()
      .size_full()
      .bg(p.backdrop)
      .child(this.wstrip.render(cx))
      .child(
        col()
          .flex_1()
          .min_h_0()
          .items_center()
          .justify_center()
          .gap(24)
          .pt(16)
          .pb(40)
          .overflow_hidden()
          .child(logo(48, p))
          .child(open)
          // A long list scrolls in the room left (a short window).
          .when(recent.length > 0, (d) =>
            d.child(
              col()
                .w(440)
                .min_h_0()
                .flex_shrink(1)
                .overflow_hidden()
                .child(div().flex_none().px(10).pb(4).child(sectionLabel(t("welcome.recent"), p)))
                .child(col().id("recent-list").flex_1().gap(1).min_h_0().overflow_y_scrollbar().children(recent)),
            ),
          ),
      );
  }
}
