// The sidebar's own pieces: status marks (colour-blind safe shapes), a
// small count pill, and the clickable chip of a worktree card (a link, a
// PR). Menus, dialogs and keyboard hints are the kit's (`kit.js`).

import { div } from "gpui-kit";
import { ico, probe, row, statusDot } from "./kit.js";

/**
 * How an agent stands: the kit's dot, or (`symbols`, colour-blind safe) a
 * distinct shape per state.
 */
export function statusMark(status, symbols, p) {
  if (!symbols) return statusDot(status, p);
  const [icon, color] = {
    working: ["loader-circle", p.st_run],
    waiting: ["circle-question-mark", p.st_wait],
    done: ["circle-check", p.st_done],
    unseen: ["bell-dot", p.st_done],
    idle: ["circle-dashed", p.st_idle],
    error: ["circle-x", p.st_err],
  }[status] ?? ["circle-check", p.st_done];
  return div().size(14).flex_none().flex().items_center().justify_center().child(ico(icon, 13, color));
}

/** A small pill with a number (counts, "1 child"). */
export function pill(text, fg, bg) {
  return row().flex_none().px(5).h(16).rounded(8).bg(bg).text_color(fg).text_size(11).font_weight(SEMIBOLD).whitespace_nowrap().child(text);
}

/** The probe-carrying clickable chip of a worktree card (link, PR). */
export function linkChip(id, p) {
  return probe(div().id(id), id).flex_none().flex().flex_row().items_center().gap(4).px(4).rounded(4).bg(p.hover).cursor_pointer();
}
