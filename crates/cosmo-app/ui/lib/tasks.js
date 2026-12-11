// The task overlays' own pieces (New task, New worktree, the crew editor,
// the board, the Resource Manager, onboarding, the palette, Quick Open, the
// agent picker): the natives of `overlays/task_natives.rs` (a controller's
// focus point, a view it registered) and the crew editor's badge tile.
// Menus, selects, switches and icon buttons are the kit's (`kit.js`).

import { div, svg } from "gpui-kit";
import { Native } from "cosmo";
import { withAlpha } from "./kit.js";

/**
 * The element a controller's focus handle tracks: what the app focuses when
 * the dialog opens, and where the keyboard goes when a field goes.
 */
export function focusPoint(key) {
  return Native.new(`focus-${key}`, { kind: "task_focus", field: key });
}

/** A view a controller registered under `key` (fills its parent). */
export function view(key) {
  return Native.new(`view-${key}`, { kind: "task_view", field: key });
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
