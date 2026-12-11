// Menus: the menu box, its rows, labels and separators, the layers menus
// and dialogs float in, and the bookkeeping of which menu is open.

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { QUICK, SEMIBOLD, col, enter, hit, ico, probe, shield } from "./base.js";

/**
 * A menu box (`ui::menu_w`): raised, rounded, at least `width` wide; its
 * rows scroll past `opts.maxH` (520) px; `opts.maxW` caps its width.
 * `onClose(cx)` runs on a press outside it, and on Escape when
 * `opts.view` (the surface drawing it) is given (`escapes`).
 */
export function menu(items, width, th, onClose, opts = {}) {
  const p = th.colors;
  return probe(col().id("menu"), "menu")
    .when(!!opts.view, (d) => d.child(escapes(opts.view, onClose)))
    .min_w(width)
    .when(!!opts.maxW, (d) => d.max_w(opts.maxW))
    .max_h(opts.maxH ?? 520)
    .overflow_hidden()
    .py(4)
    .bg(p.raised)
    .rounded(10)
    .shadow(th.shadows.pop)
    .on_mouse_down_out((_e, cx) => onClose(cx))
    .child(shield("menu-shield"))
    .child(div().min_h_0().flex().flex_col().overflow_y_scrollbar().children(items));
}

/** True while Escape (not a press) shuts a menu. */
let escaping = false;

/**
 * Escape closes the open menu wherever the keyboard is (a page's menu
 * while the focus stays at the app root, a select in a dialog before the
 * dialog): the `menu_esc` native notes the menu while it is drawn, and
 * Escape posts `{ kind: "menu_escape", n }` to the topmost one's surface,
 * which runs that menu's `onClose(cx)` (`Surface.listen`). The menus a
 * surface drew in its last `render` are `view.escMenus`.
 */
export function escapes(view, onClose) {
  if (view.sid === undefined) return div();
  if (!view.escMenus) view.escMenus = [];
  const shut = (cx) => {
    escaping = true;
    try {
      onClose(cx);
    } finally {
      escaping = false;
    }
  };
  const n = view.escMenus.push(shut) - 1;
  return Native.new(`menu-esc-${n}`, { kind: "menu_esc", sid: view.sid, n });
}

/**
 * Whether the menu being shut now was shut by a press outside it. Only
 * then does the click that follows on its trigger not open it again (the
 * press was on the trigger); after Escape the next click opens it.
 */
export function shutByPress() {
  return !escaping;
}

/**
 * A menu row (`ui::menu_row`, `ui::menu_item`): 32 px, a leading `icon`
 * (or `opts.lead`, an element), the label, `opts.trail` (a key hint, a
 * chevron) and a check on the `opts.selected` one (`check: false` leaves
 * it out). `opts.danger` paints it red. Chain `.on_click(...)`.
 */
export function menuRow(id, icon, label, p, opts = {}) {
  const { lead = null, trail = null, selected = false, danger = false, check = selected } = opts;
  let r = hit(id)
    .h(32)
    .flex_none()
    .mx(4)
    .px(8)
    .flex()
    .flex_row()
    .items_center()
    .gap(10)
    .rounded(6)
    .cursor_pointer()
    .text_size(13)
    .text_color(danger ? p.st_err : p.fg)
    .whitespace_nowrap()
    .when(selected, (d) => d.bg(p.sel))
    .when(!selected, (d) => d.hover((s) => s.bg(p.hover)));
  if (lead) r = r.child(lead);
  else if (icon) r = r.child(ico(icon, 14, danger ? p.st_err : p.fg3));
  r = r.child(div().flex_1().min_w_0().truncate().child(label));
  if (trail) r = r.child(trail);
  if (check) r = r.child(ico("check", 13, p.accent_text));
  return r;
}

/** A row that opens a submenu (a chevron at its end). */
export function subRow(id, icon, label, p) {
  return menuRow(id, icon, label, p, { trail: ico("chevron-right", 12, p.fg3) });
}

/** A menu's section label (`ui::menu_label`). */
export function menuLabel(text, p) {
  return div().px(12).pt(8).pb(4).child(div().text_size(11).line_height("16px").font_weight(SEMIBOLD).text_color(p.fg3).child(text));
}

/** A menu's separator (`ui::menu_sep`). */
export function menuSep(p) {
  return div().h(1).my(4).bg(p.line).flex_none();
}

/**
 * `child` in a layer over the window (the `float` native): just under what
 * precedes it in a column, just over it (`opts.up`), or at `opts.x/y` in
 * the window. `opts.priority` orders layers (3).
 */
export function float(key, child, opts = {}) {
  return Native.new(`float-${key}`, { kind: "float", priority: 3, ...opts }).child(child);
}

/**
 * `child` over the whole window, sized as it (the `layer` native: a
 * dialog's scrim and card). `opts.priority` (3; 2 under the menus of a
 * layer drawn later).
 */
export function layer(key, child, opts = {}) {
  return Native.new(`layer-${key}`, { kind: "layer", ...opts }).child(child);
}

/**
 * A `menu` that drops in from just under its trigger (rises from just over
 * it with `opts.up`, appears at once at a point). `key` names its entrance:
 * a new key (a counter in it) plays it again.
 */
export function popMenu(view, cx, key, items, width, th, onClose, opts = {}) {
  const box = menu(items, width, th, onClose, { ...opts, view });
  if (opts.at) return enter(view, cx, box, `${key}-in`, 0, 0, QUICK);
  const dy = opts.up ? 4 : -4;
  return div()
    .when(!opts.up, (d) => d.pt(4))
    .when(!!opts.up, (d) => d.pb(4))
    .child(enter(view, cx, box, `${key}-in`, 0, dy, QUICK));
}

/**
 * The open menu `key` in a layer over the window: under what precedes it in
 * a column (over it with `opts.up`), or at `opts.at` (`{ x, y }`, a
 * right-click). It drops in once per opening (`opts.n`, or the view's
 * `menuN`, counts the openings); `onClose(cx)` runs on a press outside.
 * `opts.maxH`, `opts.maxW` as `menu`'s.
 */
export function floatMenu(view, cx, key, items, width, th, onClose, opts = {}) {
  const n = opts.n ?? view.menuN ?? 0;
  const box = popMenu(view, cx, `menu-${key}-${n}`, items, width, th, onClose, opts);
  const place = opts.at ? { x: opts.at.x, y: opts.at.y } : { up: !!opts.up };
  return float(key, box, { priority: opts.priority ?? 2, ...place });
}

/**
 * Which menu of a surface is open. `toggle` opens one or shuts it; a press
 * outside an open menu (`dismiss`) shuts it, and when that press was on the
 * menu's own trigger the click that follows does not open it again; a pick
 * or Escape `close`s it. `seq` counts the openings (a menu's entrance key).
 */
export class Menus {
  constructor() {
    this.open = null;
    /** What came with the opening (a point, an item). */
    this.extra = null;
    this.seq = 0;
    this.closed = null;
    this.closedAt = 0;
  }

  is(key) {
    return this.open === key;
  }

  /** Whether a click on `key`'s trigger should toggle it (see above). */
  clickOk(key) {
    if (this.closed === key && Date.now() - this.closedAt < 500) {
      this.closed = null;
      return false;
    }
    return true;
  }

  toggle(key, cx, extra) {
    if (!this.clickOk(key)) return;
    if (this.open === key) {
      this.open = null;
    } else {
      this.open = key;
      this.extra = extra ?? null;
      this.seq++;
    }
    cx.notify();
  }

  /** Shut by a press outside it. */
  dismiss(cx) {
    if (this.open === null) return;
    if (shutByPress()) {
      this.closed = this.open;
      this.closedAt = Date.now();
    }
    this.open = null;
    cx.notify();
  }

  /** Shut by a pick or Escape; false when none was open. */
  close(cx) {
    if (this.open === null) return false;
    this.open = null;
    cx.notify();
    return true;
  }
}

