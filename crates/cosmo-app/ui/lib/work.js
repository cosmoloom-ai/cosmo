// The work places' own pieces (Terminal, Tabs, the floating terminal, the
// code viewer, Search in files, notebooks): the place header with its
// title and detail lines, the `terminal` native, a toolbar separator and a
// breadcrumb's strong part. Icon buttons and menus are the kit's (`kit.js`).

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { MEDIUM, SEMIBOLD, avatar, col, ico, probe, row } from "./kit.js";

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
    .child(avatar(ico(icon, 18, p.fg2), 36, p))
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

/** A terminal view registered by Rust under `key` (the `terminal` native). */
export function terminal(key, opts = {}) {
  return Native.new(`terminal-${key}`, { kind: "terminal", key, pad: opts.pad ?? 0, bg: !!opts.bg });
}

/** A thin vertical separator in a toolbar. */
export function vsep(p) {
  return div().w(1).h(16).mx(4).bg(p.sheet_line).flex_none();
}

/** A label in medium weight (the active part of a breadcrumb). */
export function strong(text, p) {
  return div().text_color(p.fg).font_weight(MEDIUM).child(text);
}
