// Text fields: the `field` native (a Rust input, so it can take the
// keyboard) and what a script does with one.

import { div } from "gpui-kit";
import { Native } from "cosmo";
import { probe } from "./base.js";

/**
 * A text field (the `field` native: a Rust input, so it can take the
 * keyboard). `key` names it in the surface: a new key is a new field, which
 * starts from `opts.value`. Options:
 * - `value`, `rev`: the text; applied again whenever `rev` changes (or use
 *   `setField`);
 * - `placeholder`, `masked` (both may change while it is on screen: a new
 *   language relabels it), `h` (height of one line, 32), `id` (selector on
 *   the field's box, for the UI tests);
 * - `look: "bare"`: text only, for a dialog's title or query line (`size`
 *   "large" | "small", or `text_size` and `weight`: the text style around a
 *   native does not reach into it; several lines also take `line_height`,
 *   px); `prefix`: a leading icon in the framed look ("search", "pencil");
 * - `multiline` with `rows` (3) and `max_rows` (it grows between them),
 *   `submit_on_enter`;
 * - `autofocus`, `select_all` (when it appears), `focus` (any value: it
 *   takes the keyboard whenever this changes; or use `focusField`);
 * - handlers, each `(text, cx, event)`: `onChange`, `onEnter` (event has
 *   `secondary`, `shift`), `onEscape` (then Escape goes no further),
 *   `onFocus`, `onBlur`. They run as tasks: `cx.notify()`, `act()` work;
 * - `share`: a name the host reads the selection by; `send`: the
 *   right-click menu also sends the selected text to an agent or a crew.
 * The text so far: `fieldText(view, key)`.
 */
export function field(view, key, opts = {}) {
  let f = view.fields.get(key);
  if (!f) {
    f = { text: opts.value ?? "", n: 0, set: null, focusN: 0, rev: null, seen: 0 };
    view.fields.set(key, f);
  }
  // Drawn in this render: kept (`Surface.beginRender` drops the rest).
  f.seen = view.renderN ?? 0;
  Object.assign(f, { onChange: opts.onChange, onEnter: opts.onEnter, onEscape: opts.onEscape, onFocus: opts.onFocus, onBlur: opts.onBlur, rev: opts.rev ?? null });
  // A `setField` holds until the caller's own `rev` moves on.
  if (f.set && f.set.rev !== f.rev) f.set = null;
  const el = Native.new(`field-${key}`, {
    kind: "field",
    sid: view.sid,
    key,
    value: f.set ? f.set.value : (opts.value ?? ""),
    rev: [opts.rev ?? null, f.n],
    focus: [opts.focus ?? null, f.focusN],
    placeholder: opts.placeholder ?? "",
    masked: !!opts.masked,
    h: opts.h ?? 32,
    multiline: !!opts.multiline,
    rows: opts.rows ?? 3,
    max_rows: opts.max_rows ?? opts.rows ?? 3,
    submit_on_enter: !!opts.submit_on_enter,
    autofocus: !!opts.autofocus,
    select_all: !!opts.select_all,
    escape: !!opts.onEscape,
    look: opts.look ?? "",
    size: opts.size ?? "",
    text_size: opts.text_size ?? 0,
    weight: opts.weight ?? 0,
    line_height: opts.line_height ?? 0,
    prefix: opts.prefix ?? "",
    share: opts.share ?? "",
    send: !!opts.send,
  });
  return opts.id ? probe(div().w_full().relative(), opts.id).child(el) : el;
}

/**
 * A `field` of width `w`, or the rest of its row without `w` (a form row's
 * input); `opts` are `field`'s.
 */
export function textField(view, key, opts = {}, w) {
  const f = field(view, key, opts);
  return w ? div().w(w).flex_none().child(f) : div().flex_1().min_w_0().child(f);
}

/** Set field `key`'s text from the script (a clear after a submit). */
export function setField(view, cx, key, value) {
  const f = view.fields.get(key);
  if (!f) return;
  f.n += 1;
  f.set = { value, rev: f.rev };
  f.text = value;
  cx.notify();
}

/** Give field `key` the keyboard. */
export function focusField(view, cx, key) {
  const f = view.fields.get(key);
  if (!f) return;
  f.focusN += 1;
  cx.notify();
}

/** Field `key`'s text so far ("" before it was drawn). */
export function fieldText(view, key) {
  return view.fields.get(key)?.text ?? "";
}
