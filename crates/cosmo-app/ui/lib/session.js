// The session's and the Changes panel's own pieces: text the mouse
// selects (`sel_text`), +/− counts, the "needs you" card, a scrolling box
// the app moves, a path label, a check's outcome, an author's initials, and
// the guard for menus whose open state Rust keeps. Everything else is the
// kit's (`kit.js`).

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { MEDIUM, SEMIBOLD, col, ico, row, statusDot, withAlpha, withTip } from "./kit.js";

/**
 * Text the mouse can select (one run of the window's text selection) in
 * the surrounding text style; `needle` tints find matches, `code` tints
 * `backtick` spans. `id` must be unique under the nearest element with an id.
 */
export function selText(id, text, opts = {}) {
  return Native.new(`sel-${id}`, { kind: "sel_text", id: String(id), text: String(text ?? ""), needle: opts.needle ?? "", code: !!opts.code });
}

/** "+12 −3" in mono 11 (`ui::nums`). */
export function nums(added, removed, th) {
  const p = th.colors;
  return row()
    .gap(6)
    .flex_none()
    .font_family(th.fonts.mono)
    .text_size(11)
    .font_weight(MEDIUM)
    .child(div().text_color(p.add).child(`+${added}`))
    .child(div().text_color(p.del).child(`−${removed}`));
}

/** A card with the amber "needs you" ring. */
export function askCard(th) {
  const p = th.colors;
  const drop = { x: 0, y: 1, blur: 2, spread: 0, color: th.dark ? "#0000004d" : "#0000000a" };
  return col().bg(p.card).rounded(10).shadow([drop, { x: 0, y: 0, blur: 0, spread: 1, color: withAlpha(p.st_wait, 0.45) }]);
}

/** A scrolling box with a scrollbar the app can move: `to` = [count, child]. */
export function scrollBox(key, opts = {}) {
  return Native.new(`scroll-${key}`, { kind: "ses_scroll", key, to: opts.to ?? null, max_h: opts.max_h ?? null, fill: !!opts.fill, pad: opts.pad ?? null, gap: opts.gap ?? null });
}

/**
 * "dir/" in fg-3 and the file name in fg (`ui::path_label`). Too long,
 * the folders give way first (cut with an ellipsis), then the name; the
 * whole path is in the tooltip.
 */
export function pathLabel(path, p) {
  const s = String(path ?? "");
  const at = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  const dir = at >= 0 ? s.slice(0, at + 1) : "";
  const name = at >= 0 ? s.slice(at + 1) : s;
  return withTip(
    row()
      .min_w_0()
      .overflow_hidden()
      .whitespace_nowrap()
      .when(dir !== "", (d) => d.child(div().flex_shrink(1000).min_w_0().truncate().text_color(p.fg3).child(dir)))
      .child(div().flex_shrink(1).min_w_0().truncate().text_color(p.fg).child(name)),
    s,
  );
}

/** A status mark of a check / tool: done, failed, running, skipped. */
export function outcome(kind, p, size = 13) {
  if (kind === "ok" || kind === "passed") return ico("check", size, p.st_done);
  if (kind === "error" || kind === "failed") return ico("x", size, p.st_err);
  if (kind === "skipped") return ico("minus", size, p.fg4);
  return statusDot("working", p);
}

/** Initials in a coloured circle (`ui::person`, git authors). */
export function person(name, size) {
  const colors = ["#0c7a73ff", "#6d5bd0ff", "#2f7fd1ff", "#c2457aff", "#b45309ff"];
  let h = 7;
  for (const c of String(name)) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  const words = String(name)
    .split(/[\s.\-_]+/)
    .filter((w) => w);
  let initials = words
    .slice(0, 2)
    .map((w) => w[0])
    .join("");
  if (initials.length < 2) initials = String(name).slice(0, 2);
  return div()
    .size(size)
    .flex_none()
    .rounded_full()
    .bg(colors[h % colors.length])
    .text_color("#ffffffff")
    .text_size(size * 0.45)
    .font_weight(SEMIBOLD)
    .flex()
    .items_center()
    .justify_center()
    .child(initials.toUpperCase());
}

/**
 * The same for a menu whose open state Rust keeps: a click on its trigger
 * just after a press outside shut it is not sent.
 */
export function guarded(view, key, send) {
  view.shut = view.shut ?? new Map();
  const at = view.shut.get(key);
  if (at && Date.now() - at < 400) {
    view.shut.delete(key);
    return;
  }
  send();
}

/** Note that the menu `key` Rust keeps was shut by a press outside it. */
export function shutBy(view, key) {
  view.shut = view.shut ?? new Map();
  view.shut.set(key, Date.now());
}
