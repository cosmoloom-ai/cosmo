// The kit's ground: motion and type scales, layout shorthands, selectors,
// icons, colours with alpha, enter animations. Everything else in the kit
// is built from these.

import { div, svg } from "gpui-kit";
import { Probe, Native } from "cosmo";

/** Motion durations (ms), as `ui/motion.rs`. */
export const QUICK = 120;
export const BASE = 160;
export const SLOW = 200;

export const SEMIBOLD = 600;
export const MEDIUM = 500;

/**
 * The type scale (px). Text is one of these sizes: `micro` counts in
 * badges, `small` labels and hints, `body` secondary text, `ui` controls
 * and rows, `title` headers, `heading` dialog titles, `large` page titles,
 * `hero` the onboarding's question.
 */
export const TEXT = { micro: 10, small: 11, body: 12, ui: 13, title: 14, heading: 15, large: 16, hero: 20 };

/**
 * Line heights for wrapping text, with the sizes above: `small` (11 px
 * text), `body` (12), `ui` (13), `loose` (13 in reading text). A number
 * passed to `line_height` is a multiple of the font size: write pixels.
 */
export const LINE = { small: "16px", body: "18px", ui: "20px", loose: "22px" };

/**
 * The spacing scale (px) gaps, paddings and margins use: 2, 4, 6, 8, 10,
 * 12, 16, 20, 24, 32. Rows are 24 (small controls), 28 (buttons), 32
 * (fields, menu rows) or 52 (dialog headers) high; radii are 4 (chips),
 * 6 (controls), 8 (tracks), 10 (cards, menus), 12 (dialogs).
 */
export const SPACE = [2, 4, 6, 8, 10, 12, 16, 20, 24, 32];

/** A row: flex, horizontal, centred. */
export function row() {
  return div().flex().flex_row().items_center();
}

/** A column. */
export function col() {
  return div().flex().flex_col();
}

/** Give `el` the test selector `id` (in debug builds; nothing in release). */
export function probe(el, id) {
  return el.child(Probe.new(id));
}

/** A div with element id `id`, findable by the UI tests under that id. */
export function hit(id) {
  return probe(div().id(id), id);
}

/**
 * Swallows clicks, hovers and scrolls meant for what lies under its parent
 * (Rust's `occlude`). Put it first in a container: the container's own
 * children stay clickable above it.
 */
export function shield(id = "shield") {
  return Native.new(id, { kind: "shield" });
}

/** A Lucide icon by name (`"bell"`, `"circle-check"`). */
export function ico(name, size, color) {
  return svg(`icons/${name}.svg`).size(size).flex_none().text_color(color);
}

/**
 * An icon that turns `hover` while the pointer is over the ancestor named
 * `group` (`.group(name)`). An svg keeps its own colour (it does not follow
 * the text colour), so this is two icons, one shown at a time.
 */
export function hoverIco(group, name, size, color, hover) {
  return div()
    .relative()
    .size(size)
    .flex_none()
    .child(div().absolute().top(0).left(0).group_hover(group, (s) => s.invisible()).child(ico(name, size, color)))
    .child(div().absolute().top(0).left(0).invisible().group_hover(group, (s) => s.visible()).child(ico(name, size, hover)));
}

/**
 * `el` with a hover label; empty `text`: `el` as it is. The same as
 * `el.tooltip(text)` (which Surface makes work in Cosmo's window): a box
 * over `el` with the app's tooltip, so `el` may have its own `on_hover`.
 * A container only (a div), not an svg or text.
 */
export function withTip(el, text) {
  return text ? el.tooltip(text) : el;
}

/** A filled dot. */
export function dot(color, size) {
  return div().size(size).rounded_full().bg(color).flex_none();
}

/** `#rrggbbaa` at another alpha. */
export function withAlpha(hex, a) {
  const v = Math.round(Math.min(1, Math.max(0, a)) * 255)
    .toString(16)
    .padStart(2, "0");
  return hex.slice(0, 7) + v;
}

/** A 1 px ring as a shadow (controls draw their edge so: sizes stay exact). */
export function ring(color) {
  return [{ x: 0, y: 0, blur: 0, spread: 1, color }];
}

/** Text cut after `lines` lines with an ellipsis (a native element). */
export function clamp(id, text, lines, opts) {
  return Native.new(id, { kind: "clamp", text, lines, ...opts });
}

/**
 * Fade in while sliding `(dx, dy)` px into place, once per `key`
 * (`motion::enter`). The surface draws the start once, then the end; the
 * runtime animates natively (and not at all with reduced motion).
 */
export function enter(view, cx, el, key, dx, dy, ms) {
  if (view.entered.has(key)) {
    return el.id(key).relative().opacity(1).left(0).top(0).transition("opacity", { duration: ms }).transition("left", { duration: ms }).transition("top", { duration: ms });
  }
  view.pendingEnter = view.pendingEnter ?? [];
  view.pendingEnter.push(key);
  view.queueEnter(cx);
  return el.id(key).relative().opacity(0).left(dx).top(dy).transition("opacity", { duration: ms }).transition("left", { duration: ms }).transition("top", { duration: ms });
}

/** Fade in once per `key` (`motion::fade_in`); fine on positioned elements. */
export function fade(view, cx, el, key, ms) {
  const seen = view.entered.has(key);
  if (!seen) {
    view.pendingEnter = view.pendingEnter ?? [];
    view.pendingEnter.push(key);
    view.queueEnter(cx);
  }
  return el.id(key).opacity(seen ? 1 : 0).transition("opacity", { duration: ms });
}
