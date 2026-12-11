// The forms kit of Settings (and every surface with a form): a settings
// row, a switch, a segmented choice, a select with its menu, a text field
// sized for a row, a stepper for numbers, a colour swatch, text cut with its
// hover label, busy dots, cards and hints. The same look as the Rust kit
// (`ui/mod.rs`), with Cosmo's palette; wave 8 merges it into kit.js.
//
// Text fields are the kit's `field` (a Rust input the script places);
// tooltips are the kit's (`withTip`, `iconButton`'s tip).

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { MEDIUM, QUICK, SEMIBOLD, col, fade, field, hit, ico, iconButton, menu, probe, row, sectionLabel, withAlpha, withTip } from "./kit.js";

// ---- search ---------------------------------------------------------------

/** Does `text` have every word of `query` (any case)? */
export function matches(text, query) {
  const hay = String(text ?? "").toLowerCase();
  return String(query ?? "")
    .split(/\s+/)
    .filter((w) => w)
    .every((w) => hay.includes(w.toLowerCase()));
}

/**
 * A row stays while Settings search is empty, or the words are in its
 * label, or in the name of its section.
 */
export function shown(label, query, section) {
  return !String(query ?? "").trim() || matches(label, query) || (!!section && matches(section, query));
}

// ---- layout ------------------------------------------------------------------

/**
 * A settings row: the label (and an optional hint under it) on the left,
 * the control on the right, a hairline under it. The label wraps; the
 * control keeps its size.
 */
export function srow(label, control, p, hint) {
  const text = col()
    .flex_1()
    .min_w_0()
    .gap(2)
    .child(div().text_size(13).line_height("18px").text_color(p.fg).whitespace_normal().child(label))
    .when(!!hint, (d) => d.child(div().text_size(12).line_height("17px").text_color(p.fg3).whitespace_normal().child(hint)));
  return row().min_h(56).flex_none().px(24).py(10).gap(16).border_b_1().border_color(p.line).child(text).child(div().flex_none().max_w("62%").child(control));
}

/** A short explanation under a pane's title. */
export function intro(text, p) {
  return div().px(24).pt(14).pb(6).text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(text);
}

/** A group's title inside a pane. */
export function section(title, p, right) {
  return row().px(24).pt(18).pb(6).gap(8).child(div().flex_1().min_w_0().child(sectionLabel(title, p))).when(!!right, (d) => d.child(right));
}

/** Small grey text that wraps. */
export function muted(text, p) {
  return div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(text);
}

/** A card (raised, radius 10, the card shadow). */
export function card(th) {
  return col().bg(th.colors.card).rounded(10).shadow(th.shadows.card);
}

/** Monospace text. */
export function mono(text, size, color, th) {
  return div().font_family(th.fonts.mono).text_size(size).text_color(color).child(text);
}

/** A monospace chip (a version, a command name). */
export function code(text, th) {
  const p = th.colors;
  return row().h(20).px(6).rounded(4).bg(p.bubble).font_family(th.fonts.mono).text_size(11).text_color(p.fg2).flex_none().whitespace_nowrap().child(text);
}

/** A label above a control. */
export function labeled(label, control, p) {
  return col().gap(6).min_w_0().child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(label)).child(control);
}

/** A tinted note (warnings, confirmations). */
export function note(text, fg, bg) {
  return div().p(10).rounded(8).bg(bg).text_size(12).line_height("18px").text_color(fg).whitespace_normal().child(text);
}

// ---- controls --------------------------------------------------------------

/**
 * A switch (32×18, accent when on). The knob slides and the track fills
 * (both animate natively; not with reduced motion).
 */
export function toggle(id, on, th, onClick) {
  const p = th.colors;
  const ms = th.reduce_motion ? 0 : QUICK;
  const knob = on && th.dark ? "#062320ff" : "#ffffffff";
  return hit(id)
    .w(32)
    .h(18)
    .flex_none()
    .rounded(9)
    .relative()
    .cursor_pointer()
    .bg(p.line_strong)
    .child(div().id(`${id}-fill`).absolute().top(0).left(0).w(32).h(18).rounded(9).bg(p.accent).opacity(on ? 1 : 0).transition("opacity", { duration: ms }))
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
        .transition("left", { duration: ms, easing: "ease-out" }),
    )
    .on_click((_e, cx) => onClick(cx));
}

/** One option of a segmented control, with an optional leading icon. */
export function seg(id, label, on, th, icon) {
  const p = th.colors;
  let s = hit(id).h(24).px(10).flex().flex_row().items_center().gap(6).rounded(6).text_size(12).font_weight(MEDIUM).whitespace_nowrap().cursor_pointer();
  if (on) {
    const ring = [{ x: 0, y: 0, blur: 0, spread: 1, color: p.seg_on_ring }];
    if (!th.dark) ring.push({ x: 0, y: 1, blur: 2, spread: 0, color: withAlpha(p.fg, 0.06) });
    s = s.bg(p.seg_on).text_color(p.fg).shadow(ring);
  } else {
    s = s.text_color(p.fg2).hover((d) => d.text_color(p.fg));
  }
  if (icon) s = s.child(ico(icon, 12, on ? p.fg : p.fg3));
  return s.child(label);
}

/**
 * A segmented choice: `items` are `{ id, label, on, icon?, off? }` (`off`:
 * shown faded, not clickable); `pick(item, cx)` runs on a click.
 */
export function segs(items, th, pick) {
  const p = th.colors;
  return row()
    .p(2)
    .gap(2)
    .rounded(8)
    .bg(p.bg_sunk)
    .border_1()
    .border_color(p.line)
    .flex_none()
    .flex_wrap()
    .children(
      items.map((it) => {
        const s = seg(it.id, it.label, it.on, th, it.icon);
        return it.off ? s.opacity(0.45).cursor_default() : s.on_click((_e, cx) => pick(it, cx));
      }),
    );
}

/**
 * A text field (kit `field`) of width `w`, or the width of its row: `key`
 * names it in the surface, `opts` are the kit's (value, rev, placeholder,
 * masked, handlers ...).
 */
export function textField(view, key, opts = {}, w) {
  const f = field(view, key, opts);
  return w ? div().w(w).flex_none().child(f) : div().flex_1().min_w_0().child(f);
}

/** A square icon button with its hover label. */
export function tipButton(id, icon, label, size, iconSize, p, onClick) {
  return iconButton(id, icon, label, size, iconSize, p).on_click((_e, cx) => onClick(cx));
}

/** Minus, the value, plus: a number that moves in steps. */
export function stepper(id, value, th, lessTip, moreTip, step) {
  const p = th.colors;
  return row()
    .gap(4)
    .child(tipButton(`${id}-minus`, "minus", lessTip, 26, 13, p, (cx) => step(false, cx)))
    .child(div().min_w(56).text_center().text_size(13).text_color(p.fg).whitespace_nowrap().child(value))
    .child(tipButton(`${id}-plus`, "plus", moreTip, 26, 13, p, (cx) => step(true, cx)));
}

/**
 * A colour to pick: a round swatch; the chosen one wears a ring with a gap
 * (in the dialog's colour) around it.
 */
export function swatch(id, color, on, th, onClick) {
  const p = th.colors;
  const ring = on
    ? [
        { x: 0, y: 0, blur: 0, spread: 2, color: p.raised },
        { x: 0, y: 0, blur: 0, spread: 4, color: p.fg },
      ]
    : [];
  return hit(id)
    .size(22)
    .flex_none()
    .rounded_full()
    .bg(color)
    .cursor_pointer()
    .shadow(ring)
    .hover((s) => s.opacity(0.85))
    .on_click((_e, cx) => onClick(cx));
}

/** A select trigger: 32 px, the input's look, the value and a chevron. */
export function select(id, label, icon, open, th) {
  const p = th.colors;
  return hit(id)
    .h(32)
    .px(10)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .rounded(6)
    .bg(th.dark ? p.bg_sunk : p.sheet)
    .shadow(open ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
    .text_size(13)
    .text_color(p.fg)
    .cursor_pointer()
    .when(!!icon, (d) => d.child(ico(icon, 14, p.fg3)))
    .child(div().flex_1().min_w_0().truncate().child(label))
    .child(ico("chevron-down", 12, p.fg4));
}

/** A row of a select's menu, with a check on the chosen one. */
export function menuItem(id, label, selected, p, onClick) {
  return hit(id)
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
    .text_color(p.fg)
    .whitespace_nowrap()
    .hover((s) => s.bg(p.hover))
    .when(selected, (d) => d.bg(p.sel))
    .child(div().flex_1().min_w_0().truncate().child(label))
    .when(selected, (d) => d.child(ico("check", 13, p.accent_text)))
    .on_click((e, cx) => onClick(e, cx));
}

/**
 * A menu in a layer over the window, just under what precedes it in a
 * column; it fades in; a press outside runs `onClose`. Long menus scroll.
 */
export function floatMenu(view, cx, key, items, width, th, onClose) {
  const box = menu(items, width, th, onClose).max_h(360).overflow_y_scrollbar().mt(4);
  return Native.new(`float-${key}`, { kind: "set_float" }).child(fade(view, cx, div().child(box), `menu-in-${key}-${view.menuN ?? 0}`, QUICK));
}

/** Three working dots and a label (a native: they loop). */
export function busy(key, label) {
  return Native.new(`busy-${key}`, { kind: "set_busy", label });
}

/** An agent's logo. */
export function glyph(key, agent, size) {
  return Native.new(`glyph-${key}`, { kind: "agent_glyph", agent, size });
}

/** A status line: an icon and text in a colour. */
export function status(icon, text, color, p) {
  return row().gap(6).min_w_0().child(ico(icon, 13, color)).child(div().flex_1().min_w_0().text_size(12).line_height("17px").text_color(color === p.st_err ? p.st_err : p.fg2).whitespace_normal().child(text));
}

/** Text cut to one line (it fills its row), its whole value as a hover label. */
export function cut(text, el) {
  return withTip(el.flex_1().min_w_0().truncate().child(text), text);
}

export { SEMIBOLD, MEDIUM, probe };
