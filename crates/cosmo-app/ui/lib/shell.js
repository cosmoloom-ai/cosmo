// Shell pieces shared by the chrome surfaces (strip, status bar, bell
// panel, ports, keymap, tip, crash): the Cosmo mark and the
// count badge (keyboard hints and the modal header come from the kit).

import { div, svg } from "gpui-kit";
import { SEMIBOLD, hoverIco, withAlpha } from "./kit.js";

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

// Keyboard hints, modal headers and close buttons are the kit's.
export { kbd, modalHeader, closeButton } from "./kit.js";

// `hoverIco` is the kit's now (its icon buttons brighten with it).
export { hoverIco, withAlpha };
