// Settings' own pieces (its panes are in `ui/settings/`): the search
// that filters rows, a settings row, a pane's intro and group titles, a
// tinted note, a stepper for numbers, a colour swatch and a status line.
// Everything else a pane draws is the kit's (`kit.js`).

import { div } from "gpui-kit";
import { col, hit, ico, iconButton, row, sectionLabel } from "./kit.js";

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
    .when(!!hint, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(hint)));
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

/** A tinted note (warnings, confirmations). */
export function note(text, fg, bg) {
  return div().p(10).rounded(8).bg(bg).text_size(12).line_height("18px").text_color(fg).whitespace_normal().child(text);
}

// ---- controls --------------------------------------------------------------

/** Minus, the value, plus: a number that moves in steps. */
export function stepper(id, value, th, lessTip, moreTip, step) {
  const p = th.colors;
  return row()
    .gap(4)
    .child(iconButton(`${id}-minus`, "minus", lessTip, 26, 13, p, (_e, cx) => step(false, cx)))
    .child(div().min_w(56).text_center().text_size(13).text_color(p.fg).whitespace_nowrap().child(value))
    .child(iconButton(`${id}-plus`, "plus", moreTip, 26, 13, p, (_e, cx) => step(true, cx)));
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

/** A status line: an icon and text in a colour. */
export function status(icon, text, color, p) {
  return row().gap(6).min_w_0().child(ico(icon, 13, color)).child(div().flex_1().min_w_0().text_size(12).line_height("18px").text_color(color === p.st_err ? p.st_err : p.fg2).whitespace_normal().child(text));
}
