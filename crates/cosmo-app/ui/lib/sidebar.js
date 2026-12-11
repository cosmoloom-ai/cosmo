// Pieces the sidebar draws that the kit does not have yet: keyboard hints,
// menu rows with a lead, a trail and a check, menu labels and separators,
// status symbols, a floating menu and a sheet (a dialog with a custom
// body). They follow the Rust design kit (`ui/mod.rs`) and its palette.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, QUICK, SEMIBOLD, SLOW, col, enter, fade, hit, ico, iconButton, menu, probe, row, sectionLabel, shield, statusDot } from "./kit.js";

/** A keyboard hint (`ui::kbd`): 18 px, outlined, 11 px. */
export function kbd(text, th) {
  const p = th.colors;
  return row()
    .h(18)
    .px(5)
    .rounded(4)
    .flex_none()
    .text_size(11)
    .line_height("16px")
    .font_weight(MEDIUM)
    .text_color(p.fg3)
    .whitespace_nowrap()
    .when(!th.dark, (d) => d.bg(p.sheet))
    .border_1()
    .border_color(p.line_strong)
    .child(text);
}

/**
 * A menu row (`ui::menu_row`): optional icon, the label, an optional trail
 * (a key hint, a chevron) and a check when `selected`. `danger` paints it red.
 */
export function mrow(id, icon, label, th, opts = {}) {
  const p = th.colors;
  const { trail = null, selected = false, danger = false, lead = null } = opts;
  const fg = danger ? p.st_err : p.fg;
  let r = hit(id)
    .h(32)
    .mx(4)
    .px(8)
    .flex()
    .flex_row()
    .items_center()
    .gap(10)
    .rounded(6)
    .cursor_pointer()
    .text_size(13)
    .text_color(fg)
    .whitespace_nowrap()
    .hover((s) => s.bg(p.hover))
    .when(selected, (d) => d.bg(p.sel));
  if (lead) r = r.child(lead);
  else if (icon) r = r.child(ico(icon, 14, danger ? p.st_err : p.fg3));
  r = r.child(div().flex_1().min_w_0().truncate().child(label));
  if (trail) r = r.child(trail);
  if (selected) r = r.child(ico("check", 13, p.accent_text));
  return r;
}

/** A row that opens a submenu (a chevron at its end). */
export function subRow(id, icon, label, th) {
  return mrow(id, icon, label, th, { trail: ico("chevron-right", 12, th.colors.fg3) });
}

/** Menu section label. */
export function mlabel(text, p) {
  return div().px(12).pt(8).pb(4).child(sectionLabel(text, p));
}

/** Menu separator. */
export function msep(p) {
  return div().h(1).my(4).bg(p.line).flex_none();
}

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

/**
 * A menu floating over the window (a native layer): under what precedes
 * it in a column, or at `{ x, y }` in the window (a right-click). It drops
 * in; a press outside runs `onClose`.
 */
export function floatMenu(view, cx, key, items, width, th, onClose, at) {
  const box = menu(items, width, th, onClose).max_h(520).overflow_y_scrollbar();
  const placed = at ? box : box.mt(4);
  return Native.new(`float-${key}`, { kind: "side_float", ...(at ?? {}) }).child(fade(view, cx, div().child(placed), `menu-in-${key}`, QUICK));
}

/**
 * A dialog over the window with a custom body (Review branches, Other
 * worktrees, Linked work): scrim, card, header with a close button, a body
 * that scrolls, a footer. `onClose` runs on the scrim, the close button and
 * Escape (with `focus` on the card).
 */
export function sheet(view, cx, id, title, body, footer, th, focus, onClose) {
  const p = th.colors;
  const card = col()
    .id(id)
    .track_focus(focus)
    .on_key_down((e) => {
      if (e.key === "escape") onClose();
    })
    .w(480)
    .mt(120)
    .bg(p.raised)
    .rounded(12)
    .shadow(th.shadows.modal)
    .overflow_hidden()
    .child(shield(`${id}-shield`))
    .child(
      row()
        .h(52)
        .flex_none()
        .pl(20)
        .pr(12)
        .gap(12)
        .border_b_1()
        .border_color(p.line)
        .child(div().flex_1().min_w_0().truncate().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(title))
        .child(tip(`${id}-x`, t("common.close"), iconButton(`${id}-x`, "x", t("common.close"), 28, 14, p).on_click(() => onClose()))),
    )
    .child(div().id(`${id}-body`).max_h(360).overflow_y_scrollbar().child(col().px(20).py(12).child(body)))
    .child(row().flex_none().gap(8).px(16).py(12).border_t_1().border_color(p.line).child(div().flex_1()).child(footer));
  return Native.new(`layer-${id}`, { kind: "side_layer" }).child(
    div()
      .size_full()
      .relative()
      .child(shield(`${id}-block`))
      .child(fade(view, cx, hit(`${id}-scrim`).absolute().inset_0().bg(p.scrim).on_click(() => onClose()), `${id}-scrim-in`, QUICK))
      .child(col().absolute().inset_0().items_center().child(enter(view, cx, card, `${id}-in`, 0, 8, SLOW))),
  );
}

/** Text in the mono font. */
export function mono(text, size, color, th) {
  return div().font_family(th.fonts.mono).text_size(size).text_color(color).whitespace_nowrap().child(text);
}

/** The probe-carrying clickable chip of a worktree card (link, PR). */
export function chip(id, p) {
  return probe(div().id(id), id).flex_none().flex().flex_row().items_center().gap(4).px(4).rounded(4).bg(p.hover).cursor_pointer();
}

/**
 * `el` with a hover label (a native: the runtime's own `tooltip()` has no
 * layer in Cosmo's window). `mode`: "grow" for a name that fills its row,
 * "shrink" for one that gives way, "full" for a line of a column, else the
 * element's own size.
 */
export function tip(key, text, el, mode = "none") {
  if (!text) return el;
  return Native.new(`tip-${key}`, { kind: "side_tip", key, text, mode }).child(el);
}

/** A square icon button with its hover label. */
export function tipButton(id, icon, label, size, iconSize, p) {
  return tip(id, label, iconButton(id, icon, "", size, iconSize, p));
}
