// Pieces the session and Changes scripts share that the kit does not have
// yet: selectable text, +/− counts, cards, chips, a segment with an icon, a
// menu floating over (or above) its trigger or at a point, a full-window
// layer, working dots, avatars, a path label, check boxes and a scrolling
// box the app can move. The same look as the Rust kit (`ui/mod.rs`) with
// Cosmo's palette; wave 8 merges them into kit.js.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, QUICK, SEMIBOLD, col, dot, fade, hit, ico, menu, probe, row, shield, statusDot, withAlpha, withTip } from "./kit.js";
import { kbd, mlabel, mrow, msep } from "./sidebar.js";

export { kbd, mlabel, mrow, msep };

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

/** A card (`ui::card`): raised a little, radius 10. */
export function card(th) {
  return col().bg(th.colors.card).rounded(10).shadow(th.shadows.card);
}

/** A card with the amber "needs you" ring. */
export function askCard(th) {
  const p = th.colors;
  const drop = { x: 0, y: 1, blur: 2, spread: 0, color: th.dark ? "#0000004d" : "#0000000a" };
  return col().bg(p.card).rounded(10).shadow([drop, { x: 0, y: 0, blur: 0, spread: 1, color: withAlpha(p.st_wait, 0.45) }]);
}

/** Colour of a tone ("neutral" | "accent" | "ok" | "err" | "info"). */
export function toneColor(tone, p) {
  return { accent: p.accent_text, ok: p.st_done, err: p.st_err, info: p.t_blue }[tone] ?? p.fg2;
}

/** A chip (`ui::chip`): 24 px, an optional icon, outlined or ghost. */
export function chip(id, label, icon, outline, th, color) {
  const p = th.colors;
  const fg = color ?? p.fg2;
  let c = hit(id)
    .h(24)
    .px(8)
    .flex()
    .flex_row()
    .items_center()
    .gap(6)
    .rounded(6)
    .text_size(12)
    .font_weight(MEDIUM)
    .text_color(fg)
    .whitespace_nowrap()
    .flex_none()
    .cursor_pointer()
    .hover((s) => s.bg(p.hover));
  if (outline) c = c.border_1().border_color(p.line);
  if (icon) c = c.child(ico(icon, 12, fg));
  return label === "" ? c : c.child(label);
}

/** A segment with a leading icon (`ui::seg_icon`). */
export function segIcon(id, icon, label, selected, th) {
  const p = th.colors;
  let s = hit(id).h(24).px(10).flex().flex_row().items_center().gap(6).rounded(6).text_size(12).font_weight(MEDIUM).whitespace_nowrap().cursor_pointer();
  if (selected) {
    const ring = [{ x: 0, y: 0, blur: 0, spread: 1, color: p.seg_on_ring }];
    if (!th.dark) ring.push({ x: 0, y: 1, blur: 2, spread: 0, color: withAlpha(p.fg, 0.06) });
    s = s.bg(p.seg_on).text_color(p.fg).shadow(ring);
  } else {
    s = s.text_color(p.fg2).hover((d) => d.text_color(p.fg));
  }
  if (icon) s = s.child(ico(icon, 12, selected ? p.fg2 : p.fg3));
  return label ? s.child(label) : s;
}

/** A menu row with a check when `on` (`ui::menu_item`). */
export function mitem(id, label, on, th, onClick) {
  return mrow(id, null, label, th, { selected: on }).on_click((e, cx) => onClick(e, cx));
}

/**
 * A menu floating over the window: just under what precedes it in a
 * column, just over what follows it (`up`), or at `{ x, y }` in the window.
 * It fades in; a press outside runs `onClose`; long menus scroll.
 */
export function floatMenu(view, cx, key, items, width, th, onClose, opts = {}) {
  let box = menu(items, width, th, onClose).max_h(520).overflow_y_scrollbar();
  if (!opts.at) box = opts.up ? box.mb(4) : box.mt(4);
  return Native.new(`float-${key}`, { kind: "ses_float", up: !!opts.up, ...(opts.at ?? {}) }).child(fade(view, cx, div().child(box), `menu-in-${key}-${view.menuN ?? 0}`, QUICK));
}

/** A layer over the whole window (dialogs). */
export function layer(key, child) {
  return Native.new(`layer-${key}`, { kind: "ses_layer" }).child(child);
}

/** Three working dots, with a label after them when given. */
export function dots(key, label) {
  return Native.new(`dots-${key}`, { kind: "ses_dots", label: label ?? "" });
}

/** A scrolling box with a scrollbar the app can move: `to` = [count, child]. */
export function scrollBox(key, opts = {}) {
  return Native.new(`scroll-${key}`, { kind: "ses_scroll", key, to: opts.to ?? null, max_h: opts.max_h ?? null, fill: !!opts.fill, pad: opts.pad ?? null, gap: opts.gap ?? null });
}

/** An agent's tile (`ui::avatar`): its glyph, a status pip. */
export function avatar(glyph, status, size, p) {
  const pip = { working: p.st_run, waiting: p.st_wait, done: p.st_done, unseen: p.st_done, idle: p.st_idle, error: p.st_err }[status];
  return div()
    .relative()
    .size(size)
    .flex_none()
    .rounded(size >= 32 ? 10 : 8)
    .bg(p.bubble)
    .flex()
    .items_center()
    .justify_center()
    .child(glyph)
    .when(!!pip, (d) => d.child(div().absolute().right(-3).bottom(-3).size(14).rounded_full().bg(p.sheet).flex().items_center().justify_center().child(dot(pip, 8))));
}

/** "dir/" in fg-3 and the file name in fg, cut at the end (`ui::path_label`). */
export function pathLabel(path, p) {
  const s = String(path ?? "");
  const at = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  const dir = at >= 0 ? s.slice(0, at + 1) : "";
  const name = at >= 0 ? s.slice(at + 1) : s;
  return withTip(row().min_w_0().overflow_hidden().whitespace_nowrap().child(div().flex_none().text_color(p.fg3).child(dir)).child(div().min_w_0().truncate().text_color(p.fg).child(name)), s);
}

/** A small check box. */
export function checkBox(on, p) {
  return ico(on ? "square-check" : "square", 14, on ? p.accent_text : p.fg3);
}

/** Small grey text that wraps (`ui::muted`). */
export function muted(text, p) {
  return div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(text);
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
 * Menu bookkeeping for a surface whose menus are its own: `toggle` opens
 * one or shuts it; the press outside that shut a menu on its own trigger
 * does not open it again.
 */
export class Menus {
  constructor() {
    this.open = null;
    this.closed = null;
    this.n = 0;
  }
  is(key) {
    return this.open?.key === key;
  }
  toggle(key, cx, extra) {
    if (this.open?.key === key) {
      this.open = null;
    } else if (this.closed && this.closed.key === key && Date.now() - this.closed.at < 400) {
      this.closed = null;
      return;
    } else {
      this.n += 1;
      this.open = { key, ...(extra ?? {}) };
    }
    cx.notify();
  }
  close(cx) {
    if (this.open) this.closed = { key: this.open.key, at: Date.now() };
    this.open = null;
    cx.notify();
  }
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

export { t, shield, probe, SEMIBOLD, MEDIUM };
