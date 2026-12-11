// Pieces the task overlays share (New task, New worktree, the crew editor,
// the board, the Resource Manager, onboarding, the palette, Quick Open, the
// agent picker): Rust-owned text fields, floating menus under their
// trigger, hover labels, selects, switches. Wave 8 merges what stays into
// kit.js.

import { div, svg } from "gpui-kit";
import { Native } from "cosmo";
import { MEDIUM, QUICK, SEMIBOLD, col, enter, ico, probe, row, sectionLabel, shield, withAlpha } from "./kit.js";

/** A 1 px ring (controls draw their edge as a ring: sizes stay exact). */
export function ring(color) {
  return [{ x: 0, y: 0, blur: 0, spread: 1, color }];
}

/**
 * A text field a Rust controller owns (it focuses it and reads it):
 * `look` "field" (framed, `h` px), "bare" (text only; `size` "large" |
 * "medium" | "small"; `textSize`, `weight`: its text), "area" (multi-line).
 * Size it from a wrapper.
 */
export function field(id, key, opts = {}) {
  const props = { kind: "task_input", field: key, look: opts.look ?? "field", h: opts.h ?? 32, size: opts.size ?? "small", prefix: opts.prefix ?? "" };
  if (opts.textSize) props.text_size = opts.textSize;
  if (opts.weight) props.weight = opts.weight;
  return Native.new(id, props);
}

/** The element a controller's focus handle tracks (no field to focus). */
export function focusPoint(key) {
  return Native.new(`focus-${key}`, { kind: "task_focus", field: key });
}

/**
 * `child` with the app's hover label `text` (none when empty). `mode`:
 * "grow" (fills its row), "shrink" (gives way), "full" (a whole line of a
 * column), else the child's size.
 */
export function tip(key, text, child, mode) {
  return Native.new(`tip-${key}`, { kind: "task_tip", key, text: text ?? "", mode: mode ?? "" }).child(child);
}

/** A view a controller registered under `key` (fills its parent). */
export function view(key) {
  return Native.new(`view-${key}`, { kind: "task_view", field: key });
}

/** A layer over the window: under what precedes it in a column (`up`: over it), or at `{x, y}`. */
export function float(key, child, opts = {}) {
  return Native.new(`float-${key}`, { kind: "task_float", ...opts }).child(child);
}

/**
 * Which menu of a surface is open. A press outside a menu closes it; when
 * that press is on the menu's own trigger, the trigger's click that follows
 * must not open it again (`toggle` knows).
 */
export class Menus {
  constructor() {
    this.open = null;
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

  toggle(key, cx) {
    if (!this.clickOk(key)) return;
    this.open = this.open === key ? null : key;
    if (this.open) this.seq++;
    cx.notify();
  }

  /** Closed by a press outside it. */
  dismiss(cx) {
    if (this.open === null) return;
    this.closed = this.open;
    this.closedAt = Date.now();
    this.open = null;
    cx.notify();
  }

  /** Closed by a pick or Escape. */
  close(cx) {
    if (this.open === null) return false;
    this.open = null;
    cx.notify();
    return true;
  }
}

/**
 * A menu box (`ui::menu_w`): raised, rounded, its rows scroll past 520 px,
 * drops in from just under its trigger. `onClose` runs on a press outside.
 */
export function popMenu(view, cx, key, items, width, th, onClose, opts = {}) {
  const p = th.colors;
  const box = probe(col().id("menu"), "menu")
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
    .child(div().id(`${key}-rows`).min_h_0().flex().flex_col().overflow_y_scrollbar().children(items));
  const dy = opts.up ? 4 : -4;
  return div().when(!opts.up, (d) => d.pt(4)).when(!!opts.up, (d) => d.pb(4)).child(enter(view, cx, box, `${key}-in`, 0, dy, QUICK));
}

/** Menu section label (`ui::menu_label`). */
export function menuLabel(text, p) {
  return div().px(12).pt(8).pb(4).child(sectionLabel(text, p));
}

/** Menu separator. */
export function menuSep(p) {
  return div().h(1).my(4).bg(p.line).flex_none();
}

/**
 * A menu row (`ui::menu_row`): 32 px, optional lead element, label, trail
 * element, the selected one tinted.
 */
export function menuItem(id, label, selected, p, lead, trail) {
  return probe(div().id(id), id)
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
    .text_color(p.fg)
    .whitespace_nowrap()
    .when(selected, (d) => d.bg(p.sel))
    .when(!selected, (d) => d.hover((s) => s.bg(p.hover)))
    .when(!!lead, (d) => d.child(lead))
    .child(div().flex_1().min_w_0().truncate().child(label))
    .when(!!trail, (d) => d.child(trail));
}

/** A select trigger (`ui::select`): 32 px field look, value, chevron. */
export function selectBox(id, label, lead, open, th) {
  const p = th.colors;
  return probe(div().id(id), id)
    .h(32)
    .px(10)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .rounded(6)
    .bg(th.dark ? p.bg_sunk : p.sheet)
    .shadow(open ? th.shadows.focus : ring(p.line_strong))
    .text_size(13)
    .text_color(p.fg)
    .cursor_pointer()
    .when(!!lead, (d) => d.child(lead))
    .child(div().flex_1().min_w_0().truncate().child(label))
    .child(ico("chevron-down", 12, p.fg4));
}

/** A switch (`ui::switch`), 32×18, teal when on; the knob slides. */
export function toggle(id, on, th) {
  const p = th.colors;
  const knob = on && th.dark ? "#062320ff" : "#ffffffff";
  return probe(div().id(id), id)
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

/** One option of a segmented control with a leading icon (`ui::seg_icon`). */
export function segIcon(id, icon, label, selected, th) {
  const p = th.colors;
  let s = div().id(id).h(24).px(10).flex().flex_row().items_center().gap(6).rounded(6).text_size(12).font_weight(MEDIUM).whitespace_nowrap().cursor_pointer().flex_none();
  if (selected) {
    const sh = ring(p.seg_on_ring);
    if (!th.dark) sh.push({ x: 0, y: 1, blur: 2, spread: 0, color: withAlpha(p.fg, 0.06) });
    s = s.bg(p.seg_on).text_color(p.fg).shadow(sh);
  } else {
    s = s.text_color(p.fg2).hover((d) => d.text_color(p.fg));
  }
  if (icon) s = s.child(ico(icon, 12, selected ? p.fg2 : p.fg3));
  return probe(s, id).child(label);
}

/**
 * A square icon button with the app's hover label (`ui::icon_button_sized`).
 * `dim` draws it faded (a step that does nothing at the end of its range).
 */
export function iconBtn(id, icon, label, size, iconSize, p, dim) {
  const b = probe(div().id(id), id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .when(!!dim, (d) => d.opacity(0.3))
    .hover((s) => s.bg(p.hover))
    .child(ico(icon, iconSize, p.fg2));
  return b;
}

/**
 * `iconBtn` with its hover label around it; `onClick` goes on the button
 * (a handler chained on the label's wrapper, a native, would be lost).
 */
export function iconTip(id, icon, label, size, iconSize, p, onClick, dim) {
  return tip(id, label, iconBtn(id, icon, label, size, iconSize, p, dim).on_click(onClick));
}

/** Field label above a control (`ui::field`). */
export function labeled(label, control, p) {
  return col().gap(6).child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(label)).child(control);
}

/** Muted helper text (`ui::muted`), wrapping. */
export function muted(text, p) {
  return div().text_size(12).line_height("17px").text_color(p.fg3).whitespace_normal().child(text);
}

/** A keyboard hint (`ui::kbd`). */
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

/** An agent's logo (native). */
export function agentGlyph(key, agent, size) {
  return Native.new(`ag-${key}`, { kind: "agent_glyph", agent, size });
}

/** A crew's badge by crew id (native). */
export function crewGlyph(key, crew, size) {
  return Native.new(`cg-${key}`, { kind: "crew_glyph", crew, size });
}

/**
 * A crew badge drawn from its parts (the editor's badge, not saved yet):
 * the icon on a soft tile of its colour.
 */
export function badgeTile(icon, tone, size, th) {
  return div()
    .size(size)
    .flex_none()
    .rounded(Math.max(4, size / 4))
    .bg(withAlpha(tone, th.dark ? 0.22 : 0.16))
    .flex()
    .items_center()
    .justify_center()
    .child(svg(`icons/${icon}.svg`).size(size * 0.7).flex_none().text_color(tone));
}

/** The modal header (`ui::modal_header`) with a lead icon and extras. */
export function header(title, icon, extras, close, p) {
  return row()
    .h(52)
    .flex_none()
    .pl(20)
    .pr(12)
    .gap(12)
    .border_b_1()
    .border_color(p.line)
    .when(!!icon, (d) => d.child(icon))
    .child(div().flex_1().min_w_0().truncate().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(title))
    .children(extras ?? [])
    .child(close);
}

export { withAlpha };
