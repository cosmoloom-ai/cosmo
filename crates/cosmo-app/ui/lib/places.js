// Pieces the places (Agents, Plan, Git) and the Project pages draw that the
// kit does not have yet: page headers, cards, chips, switches, check boxes,
// select triggers with their menus, labelled fields, busy markers,
// selectable text, dialogs and Rust views placed inside a page. They follow
// the Rust design kit (`ui/mod.rs`) and its palette; wave 8 merges them into
// the kit.
//
// Natives (`places/natives.rs`): `place_view`, `place_float`, `place_layer`,
// `place_text`, `place_dots`, `place_spin`.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, QUICK, SEMIBOLD, SLOW, col, enter, fade, hit, ico, iconButton, menu, probe, row, sectionLabel, shield, withAlpha, withTip } from "./kit.js";
import { mlabel, mrow, msep } from "./sidebar.js";

export { mlabel, mrow, msep };

/** A Rust view registered under `key` (`natives::put_view`), filling its box. */
export function view(key) {
  return Native.new(`view-${key}`, { kind: "place_view", key });
}

/** An agent's logo (`agent_glyph`). */
export function agentGlyph(agent, size) {
  return Native.new(`ag-${agent}-${size}`, { kind: "agent_glyph", agent, size });
}

/** A crew's badge (`crew_glyph`). */
export function crewGlyph(crew, size) {
  return Native.new(`cg-${crew}-${size}`, { kind: "crew_glyph", crew, size });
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

/** A raised card. */
export function card(th) {
  return col().bg(th.colors.card).rounded(10).shadow(th.shadows.card);
}

/** Muted 12/18 text. */
export function muted(text, p) {
  return div().text_size(12).line_height("18px").text_color(p.fg3).child(text);
}

/** A monospace code chip (a path, an id). */
export function code(text, th) {
  const p = th.colors;
  return row().h(20).px(6).rounded(4).bg(p.bubble).font_family(th.fonts.mono).text_size(11).text_color(p.fg2).flex_none().whitespace_nowrap().child(text);
}

/** Priority badge: 0 Must (accent soft), 1 Should (neutral), 2 Could (outline). */
export function badge(text, level, p) {
  const d = row().h(20).px(6).rounded(4).text_size(11).font_weight(SEMIBOLD).flex_none().whitespace_nowrap().child(text);
  if (level === 0) return d.bg(p.accent_soft).text_color(p.accent_text);
  if (level === 1) return d.bg(p.bg_sunk).text_color(p.fg2).border_1().border_color(p.line);
  return d.text_color(p.fg3).border_1().border_color(p.line);
}

/** A 24 px chip, outlined (`outline`) or ghost, with an optional icon. */
export function chip(id, label, icon, outline, p) {
  return hit(id)
    .h(24)
    .px(8)
    .flex()
    .flex_row()
    .items_center()
    .gap(6)
    .rounded(6)
    .text_size(12)
    .font_weight(MEDIUM)
    .text_color(p.fg2)
    .whitespace_nowrap()
    .flex_none()
    .cursor_pointer()
    .when(outline, (d) => d.border_1().border_color(p.line))
    .hover((s) => s.bg(p.hover))
    .when(!!icon, (d) => d.child(ico(icon, 12, p.fg2)))
    .child(label);
}

/** A switch, 32×18, accent when on (the knob slides). */
export function toggle(id, on, th) {
  const p = th.colors;
  const knob = on && th.dark ? "#062320ff" : "#ffffffff";
  return hit(id)
    .w(32)
    .h(18)
    .flex_none()
    .rounded(9)
    .relative()
    .cursor_pointer()
    .bg(on ? p.accent : p.line_strong)
    .child(
      div()
        .id(`${id}-knob`)
        .absolute()
        .top(2)
        .left(on ? 16 : 2)
        .size(14)
        .rounded_full()
        .bg(knob)
        .shadow([{ x: 0, y: 1, blur: 2, spread: 0, color: "#00000033" }])
        .transition("left", { duration: QUICK }),
    );
}

/** A switch with its label; the whole row clicks. */
export function toggleRow(id, on, label, th, opts = {}) {
  const p = th.colors;
  return hit(`${id}-row`)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .flex_none()
    .when(!opts.disabled, (d) => d.cursor_pointer())
    .text_size(opts.size ?? 13)
    .text_color(opts.disabled ? p.fg4 : opts.color ?? p.fg)
    .whitespace_nowrap()
    .child(probe(toggle(id, on, th), id))
    .child(label);
}

/** A 16 px check box. */
export function checkBox(on, p, dark) {
  const d = div().size(16).flex_none().rounded(4).flex().items_center().justify_center();
  if (on) return d.bg(p.accent).child(ico("check", 11, p.accent_fg));
  return d.border_1().border_color(p.line_strong).when(!dark, (x) => x.bg(p.sheet));
}

/** The look of a text field's box (a select trigger shares it). */
export function inputBox(th, focused) {
  const p = th.colors;
  const ring = focused ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }];
  return div().rounded(6).bg(th.dark ? p.bg_sunk : p.sheet).shadow(ring);
}

/** A select trigger: 32 px, value and chevron (`lead`: an element before it). */
export function selectBox(id, label, lead, open, th) {
  const p = th.colors;
  const ring = open ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }];
  return hit(id)
    .h(32)
    .px(10)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .rounded(6)
    .bg(th.dark ? p.bg_sunk : p.sheet)
    .shadow(ring)
    .text_size(13)
    .text_color(p.fg)
    .cursor_pointer()
    .when(!!lead, (d) => d.child(lead))
    .child(div().flex_1().min_w_0().truncate().child(label))
    .child(ico("chevron-down", 12, p.fg4));
}

/** A label above a control. */
export function labeled(label, control, p) {
  return col().gap(6).min_w_0().child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(label)).child(control);
}

/**
 * Where the keyboard goes back to on this page (a controller's focus handle,
 * `natives::put_focus(key)`); put it anywhere in the page.
 */
export function focusAnchor(key) {
  return Native.new(`focus-${key}`, { kind: "place_focus", key });
}

/** The busy marker: three accent dots and a label. */
export function busy(label, p) {
  return row().gap(10).text_size(13).text_color(p.fg2).min_w_0().child(Native.new("busy-dots", { kind: "place_dots" })).child(div().min_w_0().truncate().child(label));
}

/** A turning spinner. */
export function spinner(key, size) {
  return Native.new(`spin-${key}`, { kind: "place_spin", key, size });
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
  view.menuClosed = { key: view.menu, at: Date.now() };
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
 * a column, or at `view.menuAt` (a right-click). It drops in.
 */
export function floatMenu(view, cx, key, items, width, th) {
  const at = view.menuAt;
  const box = menu(items, width, th, (cx) => closeMenu(view, cx)).max_h(480).overflow_y_scrollbar();
  const n = view.menuN ?? 0;
  return Native.new(`float-${key}`, { kind: "place_float", ...(at ?? {}) }).child(fade(view, cx, div().child(at ? box : box.mt(4)), `menu-in-${key}-${n}`, QUICK));
}

/**
 * A select: its trigger and, while open, its menu under it. `items(close)`
 * builds the rows (`pick(view, f)` closes the menu).
 */
export function select(view, cx, key, label, lead, width, th, items) {
  const open = view.menu === key;
  let c = col().min_w_0().child(selectBox(key, label, lead, open, th).on_click((_e, cx) => toggleMenu(view, key, cx)));
  if (open) c = c.child(floatMenu(view, cx, key, items(), width, th));
  return c;
}

/** A menu row with a check when `selected` (`menu_item`). */
export function mitem(id, label, selected, th, lead, trail) {
  return mrow(id, null, label, th, { selected, lead: lead ?? null, trail: trail ?? null });
}

// -------------------------------------------------------------- dialogs

/**
 * A dialog over the window: scrim, card, header (icon, title, close), a body
 * that scrolls, a footer. `onClose` runs on the scrim, the close button and
 * Escape (with `focus`, a FocusHandle the card takes when it appears; `n`
 * counts the openings: each one takes it again).
 */
export function dialog(view, cx, id, opts, th) {
  const p = th.colors;
  const { title, icon = null, body, footer, width = 560, focus = null, onClose, closeId = `${id}-close`, extra = null } = opts;
  let card = col()
    .id(id)
    .w(width)
    .max_w_full()
    .max_h_full()
    .min_h_0()
    .bg(p.raised)
    .rounded(12)
    .shadow(th.shadows.modal)
    .overflow_hidden()
    .child(shield(`${id}-shield`));
  if (focus) {
    // The dialog takes the keyboard once it is on screen (Escape closes it).
    view.dialogFocused = view.dialogFocused ?? new Set();
    const once = `${id}-${opts.n ?? 0}`;
    // `grab: false`: a field inside takes the keyboard (Escape still
    // reaches the card from it).
    if (opts.grab !== false && !view.dialogFocused.has(once)) {
      view.dialogFocused.add(once);
      cx.timer.after(1, () => focus.focus());
    }
    card = card.track_focus(focus).on_key_down((e, cx) => {
      if (e.key === "escape") {
        onClose(cx);
        cx.stop_propagation();
      }
    });
  }
  card = card
    .child(
      row()
        .h(52)
        .flex_none()
        .pl(20)
        .pr(12)
        .gap(12)
        .border_b_1()
        .border_color(p.line)
        .when(!!icon, (d) => d.child(ico(icon, 16, p.fg3)))
        .child(div().flex_1().min_w_0().truncate().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(title))
        .when(!!extra, (d) => d.child(extra))
        .child(iconButton(closeId, "x", t("common.close"), 28, 14, p).on_click((_e, cx) => onClose(cx))),
    )
    .child(div().id(`${id}-body`).flex_1().min_h_0().overflow_y_scrollbar().child(body))
    .when(!!footer, (d) => d.child(row().flex_none().gap(8).px(16).py(12).border_t_1().border_color(p.line).child(div().flex_1()).child(footer)));
  return Native.new(`layer-${id}`, { kind: "place_layer" }).child(
    div()
      .size_full()
      .relative()
      .child(shield(`${id}-block`))
      .child(fade(view, cx, hit(`${id}-scrim`).absolute().inset_0().bg(p.scrim).on_click((_e, cx) => onClose(cx)), `${id}-scrim-in`, QUICK))
      .child(col().absolute().inset_0().items_center().justify_center().p(32).child(enter(view, cx, card, `${id}-in`, 0, 8, SLOW))),
  );
}

// ------------------------------------------------------------ formatting

/**
 * One line of text cut with an ellipsis; a long one shows itself whole in a
 * tooltip.
 */
export function cut(text, p, size = 13, color) {
  const el = div().min_w_0().truncate().text_size(size).text_color(color ?? p.fg).child(text);
  return String(text).length > 28 ? withTip(el, text) : el;
}

export { withAlpha, sectionLabel };
