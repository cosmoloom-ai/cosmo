// Cosmo's design kit for surface scripts: the same pieces the Rust UI drew
// (buttons, segmented controls, switches, tags, status marks, menus,
// modals, dialogs), with Cosmo's palette. Every colour comes from the
// `theme` topic, so a theme or a colour override reaches every surface.
// Surfaces import from here; an area's own pieces (Settings' rows, the
// sidebar's status marks, ...) are in `lib/<area>.js`.
//
// The kit is in modules re-exported here:
// - `kit/base.js`: motion, type and spacing scales, `row`/`col`, selectors
//   (`probe`, `hit`), `shield`, icons, `withTip`, `withAlpha`, `ring`,
//   `clamp`, the `enter`/`fade` animations;
// - `kit/field.js`: text fields (`field`, `textField`, `setField`, ...);
// - `kit/controls.js`: buttons, icon buttons, segments, switches, check
//   boxes, select triggers, chips, tags, keyboard hints;
// - `kit/menus.js`: menu boxes and rows, the `float` and `layer` natives,
//   `floatMenu`, the `Menus` bookkeeping;
// - `kit/blocks.js`: text styles, cards, empty states, modals, dialogs
//   over the window, status dots, avatars, agent logos, working dots.
//
// Selectors: every interactive piece takes an `id` and carries it as a
// debug selector (`hit`/`probe`), so the headless UI tests find a script
// element exactly as they find a Rust one (`ui.click("confirm-ok")`).

export * from "./kit/base.js";
export * from "./kit/field.js";
export * from "./kit/controls.js";
export * from "./kit/menus.js";
export * from "./kit/blocks.js";
