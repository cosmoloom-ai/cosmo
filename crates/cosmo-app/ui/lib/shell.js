// Shell pieces shared by the chrome surfaces (strip, status bar, bell
// panel, ports, keymap, tip, crash): the Cosmo mark, keyboard hints, the
// count badge, the modal header. Wave 8 merges what stays into kit.js.

import { div, svg } from "gpui-kit";
import { MEDIUM, SEMIBOLD, ico, iconButton, row, withAlpha } from "./kit.js";

/**
 * Colours that are not the theme's: the window's close button turns the
 * system red under the pointer, as every window's does; the pet's eyes are
 * white with black pupils in every theme.
 */
export const SYSTEM_RED = "#c42b36ff";
export const WHITE = "#ffffffff";
export const BLACK = "#000000ff";

/**
 * The Cosmo mark (ink + accent layers, so it follows the theme), drawn
 * from vectors cropped to the mark: `size` is the mark's own height.
 */
export function logo(size, p) {
  return div()
    .relative()
    .size(size)
    .flex_none()
    .child(svg("brand/mark-ink-tight.svg").absolute().top(0).left(0).size(size).text_color(p.fg))
    .child(svg("brand/mark-accent-tight.svg").absolute().top(0).left(0).size(size).text_color(p.accent));
}

/** Keyboard hint (`ui::kbd`): 18 px, outlined, 11 px. */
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

/** "3", "99+": the count badge over an icon button (Inbox, bell). */
export function countBadge(n, p) {
  return div()
    .absolute()
    .top(1)
    .right(0)
    .min_w(15)
    .h(15)
    .px(4)
    .rounded(8)
    .bg(p.count_bg)
    .text_color(p.count_fg)
    .text_size(10)
    .line_height("15px")
    .font_weight(SEMIBOLD)
    .flex()
    .items_center()
    .justify_center()
    // A ring in the strip's colour keeps it apart from the icon under it.
    .shadow([{ x: 0, y: 0, blur: 0, spread: 1.5, color: p.backdrop }])
    .child(n > 99 ? "99+" : String(n));
}

/**
 * Modal header (`ui::modal_header`): 52 px, optional icon, title, extras,
 * close. `close` is the close button (an `iconButton`).
 */
export function modalHeader(title, icon, extras, close, p) {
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

/** The close button of a dialog (`iconButton` "x" with the Close tip). */
export function closeButton(id, tip, p) {
  return iconButton(id, "x", tip, 28, 14, p);
}

/**
 * An icon that takes another colour while the pointer is over the element
 * named `group` (`.group(group)`): an icon's colour is its own, so the two
 * colours are two icons, one shown at a time.
 */
export function hoverIco(group, name, size, color, hover) {
  return div()
    .relative()
    .size(size)
    .flex_none()
    .child(div().absolute().top(0).left(0).group_hover(group, (s) => s.invisible()).child(ico(name, size, color)))
    .child(div().absolute().top(0).left(0).invisible().group_hover(group, (s) => s.visible()).child(ico(name, size, hover)));
}

export { withAlpha };
