// Pieces the work places share (Terminal, Tabs, the floating terminal, the
// code viewer, Search in files, notebooks): the place header, its avatar,
// menus at a point or under a trigger, the terminal native, a pane tree laid
// out by a split native. Wave 8 merges what stays into kit.js.

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { MEDIUM, SEMIBOLD, col, hoverIco, ico, probe, row, withTip } from "./kit.js";
import { float, menuItem, menuLabel, menuSep, popMenu } from "./tasks.js";

export { menuItem, menuLabel, menuSep };

/** A square tile holding a place's icon (`ui::avatar`). */
export function avatar(icon, size, p) {
  return div()
    .size(size)
    .flex_none()
    .rounded(size >= 32 ? 10 : 8)
    .bg(p.bubble)
    .flex()
    .items_center()
    .justify_center()
    .child(ico(icon, size >= 32 ? 18 : 14, p.fg2));
}

/**
 * A place's 64 px header: avatar, title over a detail line (or lines),
 * then what goes on the right.
 */
export function placeHeader(id, icon, title, lines, right, p) {
  return probe(row().id(id), id)
    .h(64)
    .flex_none()
    .pl(16)
    .pr(12)
    .gap(12)
    .border_b_1()
    .border_color(p.sheet_line)
    .child(avatar(icon, 36, p))
    .child(col().min_w_0().flex_1().child(title).children(lines))
    .children(right);
}

/** The header's title text (14 px semibold, one line). */
export function titleText(text, p) {
  return div().min_w_0().text_size(14).line_height("20px").font_weight(SEMIBOLD).text_color(p.fg).truncate().child(text);
}

/** A header detail line: an icon and a text cut short. */
export function detailLine(icon, text, color, p) {
  return row()
    .gap(4)
    .mt(1)
    .min_w_0()
    .text_size(12)
    .line_height("18px")
    .text_color(color ?? p.fg3)
    .whitespace_nowrap()
    .when(!!icon, (d) => d.child(ico(icon, 12, color ?? p.fg3)))
    .child(div().min_w_0().truncate().child(text));
}

/**
 * A square icon button with the app's hover label; the icon brightens under
 * the pointer (kit `iconButton`, any size).
 */
export function iconBtn(id, icon, tip, size, iconSize, p, onClick) {
  const group = `${id}-g`;
  const b = probe(div().id(id), id)
    .group(group)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .hover((s) => s.bg(p.hover))
    .child(hoverIco(group, icon, iconSize, p.fg2, p.fg));
  return withTip(onClick ? b.on_click(onClick) : b, tip);
}

/** A menu row with a lead icon and an optional trailing element. */
export function menuRow(id, icon, label, p, trail, selected) {
  return menuItem(id, label, !!selected, p, icon ? ico(icon, 14, p.fg3) : null, trail ?? null);
}

/**
 * A menu in a layer: at a window point `at` ({x, y}, a right-click) or just
 * under what precedes it in a column. `onClose` runs on a press outside.
 */
export function placeMenu(view, cx, key, items, width, th, onClose, at) {
  const box = popMenu(view, cx, key, items, width, th, onClose);
  return float(key, box, at ? { x: at.x, y: at.y } : {});
}

/** A terminal view registered by Rust under `key` (the `terminal` native). */
export function terminal(key, opts = {}) {
  return Native.new(`terminal-${key}`, { kind: "terminal", key, pad: opts.pad ?? 0, bg: !!opts.bg });
}

/** A small muted text (11 px). */
export function hint(text, p) {
  return div().text_size(11).text_color(p.fg4).whitespace_nowrap().child(text);
}

/** A thin vertical separator in a toolbar. */
export function vsep(p) {
  return div().w(1).h(16).mx(4).bg(p.sheet_line).flex_none();
}

/** A label in medium weight (the active part of a breadcrumb). */
export function strong(text, p) {
  return div().text_color(p.fg).font_weight(MEDIUM).child(text);
}
