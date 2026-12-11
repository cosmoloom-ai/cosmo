// The places' own pieces (Agents, Plan, Git and the Project pages): their
// natives (`places/natives.rs`: a view registered for a page, selectable
// text, the focus a page gives back), the page header and frame, priority
// badges, counts, grids, the selected requirement's marker, and the menu
// state a page keeps on its view (`view.menu`, `toggleMenu`, `pick`,
// `select`). Everything else is the kit's (`kit.js`).

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { MEDIUM, SEMIBOLD, col, floatMenu, probe, row, selectBox, shutByPress } from "./kit.js";

/** A Rust view registered under `key` (`natives::put_view`), filling its box. */
export function view(key) {
  return Native.new(`view-${key}`, { kind: "place_view", key });
}

/** Header of a page or panel: 48 px, title, optional meta, actions right. */
export function panelHeader(title, meta, actions, p) {
  return row()
    .h(48)
    .flex_none()
    .pl(20)
    .pr(12)
    .gap(8)
    .border_b_1()
    .border_color(p.sheet_line)
    .child(div().flex_none().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).whitespace_nowrap().child(title))
    .when(!!meta, (d) => d.child(meta))
    .child(div().flex_1())
    .child(row().flex_none().gap(4).children(actions ?? []));
}

/** A page: header above content that fills the rest (`id` names the body). */
export function page(id, title, actions, body, p) {
  return col().size_full().min_h_0().child(panelHeader(title, null, actions, p)).child(div().id(id).flex_1().min_h_0().child(body));
}

/**
 * A page's tabs (`seg`s) in the kit's segmented box that scrolls sideways
 * when the page is narrow; tab `on` is moved into sight when it changes
 * (the `place_tabs` native). It fills the rest of its row.
 */
export function tabStrip(key, on, segs) {
  return Native.new(key, { kind: "place_tabs", key, to: on }).children(segs);
}

/** Priority badge: 0 Must (accent soft), 1 Should (neutral), 2 Could (outline). */
export function badge(text, level, p) {
  const d = row().h(20).px(6).rounded(4).text_size(11).font_weight(SEMIBOLD).flex_none().whitespace_nowrap().child(text);
  if (level === 0) return d.bg(p.accent_soft).text_color(p.accent_text);
  if (level === 1) return d.bg(p.bg_sunk).text_color(p.fg2).border_1().border_color(p.line);
  return d.text_color(p.fg3).border_1().border_color(p.line);
}

/**
 * Where the keyboard goes back to on this page (a controller's focus handle,
 * `natives::put_focus(key)`); put it anywhere in the page.
 */
export function focusAnchor(key) {
  return Native.new(`focus-${key}`, { kind: "place_focus", key });
}

/** Text the user may select and copy a part of. */
export function selectable(key, text) {
  return Native.new(`text-${key}`, { kind: "place_text", key, text });
}

/**
 * Items in `cols` equal columns (rows of flex cells; the script surface has
 * no grid templates). Each cell stretches to its row's height.
 */
export function grid(cols, gap, items) {
  const rows = [];
  for (let i = 0; i < items.length; i += cols) {
    const cells = items.slice(i, i + cols).map((it) => div().flex_1().min_w_0().flex().flex_col().child(it));
    while (cells.length < cols) cells.push(div().flex_1().min_w_0());
    rows.push(div().flex().flex_row().items_stretch().gap(gap).children(cells));
  }
  return col().gap(gap).children(rows);
}

/** A count in a segment or after a title. */
export function count(n, p) {
  return div().text_size(11).font_weight(MEDIUM).text_color(p.fg3).child(String(n));
}

/** A 2 px rule that marks a row (the selected requirement's tasks). */
export function marker(id, p) {
  return probe(div().absolute().left(-8).top(6).bottom(6).w(2).rounded(1).bg(p.accent), id);
}

// ---------------------------------------------------------------- menus

/**
 * Menu state on a view: `view.menu` is the open menu's key (or null) and
 * `view.menuAt` its point for a right-click. A trigger toggles its menu; a
 * press outside closes it (and that press on the trigger does not open it
 * again).
 */
export function toggleMenu(view, key, cx, at) {
  if (view.menu === key) {
    view.menu = null;
    cx.notify();
    return;
  }
  if (view.menuClosed && view.menuClosed.key === key && Date.now() - view.menuClosed.at < 400) {
    view.menuClosed = null;
    return;
  }
  view.menu = key;
  view.menuAt = at ?? null;
  view.menuN = (view.menuN ?? 0) + 1;
  cx.notify();
}

export function closeMenu(view, cx) {
  if (shutByPress()) view.menuClosed = { key: view.menu, at: Date.now() };
  view.menu = null;
  cx.notify();
}

/** A menu item's click: the menu closes, then `f(cx)` runs. */
export function pick(view, f) {
  return (_e, cx) => {
    view.menu = null;
    f(cx);
    cx.notify();
  };
}

/**
 * The open menu `key` floating over the window: under what precedes it in
 * a column, or at `view.menuAt` (a right-click). It drops in; a press
 * outside closes it (`closeMenu`).
 */
export function viewMenu(view, cx, key, items, width, th) {
  return floatMenu(view, cx, key, items, width, th, (cx) => closeMenu(view, cx), { at: view.menuAt ?? undefined, maxH: 480 });
}

/**
 * A select: its trigger and, while open, its menu under it. `items(close)`
 * builds the rows (`pick(view, f)` closes the menu).
 */
export function select(view, cx, key, label, lead, width, th, items) {
  const open = view.menu === key;
  let c = col().min_w_0().child(selectBox(key, label, lead, open, th).on_click((_e, cx) => toggleMenu(view, key, cx)));
  if (open) c = c.child(viewMenu(view, cx, key, items(), width, th));
  return c;
}
