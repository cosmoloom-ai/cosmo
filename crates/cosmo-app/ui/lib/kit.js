// Cosmo's design kit for surface scripts: the same pieces the Rust UI
// draws (buttons, segmented controls, tags, status dots, menus, modals),
// with Cosmo's palette. Every colour comes from the `theme` topic, so a
// theme or a colour override reaches every script surface.
//
// Selectors: every interactive piece takes an `id` and carries it as a
// debug selector (`hit`/`probe`), so the headless UI tests find a script
// element exactly as they find a Rust one (`ui.click("confirm-ok")`).
//
// Buttons are clickable divs, as in the Rust UI: a click never moves the
// keyboard focus (the app's shortcuts keep working after a dialog or a toast
// that took the click goes away).

import { div, svg } from "gpui-kit";
import { Probe, Native } from "cosmo";

/** Motion durations (ms), as `ui/motion.rs`. */
export const QUICK = 120;
export const BASE = 160;
export const SLOW = 200;

export const SEMIBOLD = 600;
export const MEDIUM = 500;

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

/**
 * A text field (the `field` native: a Rust input, so it can take the
 * keyboard). `key` names it in the surface: a new key is a new field, which
 * starts from `opts.value`. Options:
 * - `value`, `rev`: the text; applied again whenever `rev` changes (or use
 *   `setField`);
 * - `placeholder`, `masked`, `h` (height of one line, 32), `id` (selector
 *   on the field's box, for the UI tests);
 * - `look: "bare"`: text only, for a dialog's title or query line (`size`
 *   "large" | "small", or `text_size` and `weight`: the text style around a
 *   native does not reach into it; several lines also take `line_height`,
 *   px); `prefix`: a leading icon in the framed
 *   look ("search", "pencil");
 * - `multiline` with `rows` (3) and `max_rows` (it grows between them),
 *   `submit_on_enter`;
 * - `autofocus`, `select_all` (when it appears), `focus` (any value: it
 *   takes the keyboard whenever this changes; or use `focusField`);
 * - handlers, each `(text, cx, event)`: `onChange`, `onEnter` (event has
 *   `secondary`, `shift`), `onEscape` (then Escape goes no further),
 *   `onFocus`, `onBlur`. They run as tasks: `cx.notify()`, `act()` work.
 * The text so far: `fieldText(view, key)`.
 */
export function field(view, key, opts = {}) {
  let f = view.fields.get(key);
  if (!f) {
    f = { text: opts.value ?? "", n: 0, set: null, focusN: 0, rev: null };
    view.fields.set(key, f);
  }
  Object.assign(f, { onChange: opts.onChange, onEnter: opts.onEnter, onEscape: opts.onEscape, onFocus: opts.onFocus, onBlur: opts.onBlur, rev: opts.rev ?? null });
  // A `setField` holds until the caller's own `rev` moves on.
  if (f.set && f.set.rev !== f.rev) f.set = null;
  const el = Native.new(`field-${key}`, {
    kind: "field",
    sid: view.sid,
    key,
    value: f.set ? f.set.value : opts.value ?? "",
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
  });
  return opts.id ? probe(div().w_full().relative(), opts.id).child(el) : el;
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

/** A filled dot. */
export function dot(color, size) {
  return div().size(size).rounded_full().bg(color).flex_none();
}

/**
 * Where an agent stands, by shape and colour (`ui::status_dot`):
 * "working" ring, "waiting" dot + halo, "done" dot, "unseen" dot + green
 * halo, "idle" hollow ring, "error" diamond.
 */
export function statusDot(status, p) {
  const box = div().size(14).flex_none().flex().items_center().justify_center().relative();
  switch (status) {
    case "working":
      return box
        .child(svg("ui/ring-track.svg").absolute().top(1.5).left(1.5).size(11).text_color(p.st_run_track))
        .child(svg("ui/ring-arc.svg").absolute().top(1.5).left(1.5).size(11).text_color(p.st_run));
    case "waiting":
      return box.child(div().size(14).rounded_full().bg(p.st_wait_soft).flex().items_center().justify_center().child(dot(p.st_wait, 8)));
    case "unseen":
      return box.child(div().size(14).rounded_full().bg(withAlpha(p.st_done, 0.22)).flex().items_center().justify_center().child(dot(p.st_done, 8)));
    case "idle":
      return box.child(div().size(8).rounded_full().border(1.5).border_color(p.st_idle));
    case "error":
      return box.child(svg("ui/diamond.svg").size(10).text_color(p.st_err));
    default:
      return box.child(dot(p.st_done, 8));
  }
}

/** `#rrggbbaa` at another alpha. */
export function withAlpha(hex, a) {
  const v = Math.round(Math.min(1, Math.max(0, a)) * 255).toString(16).padStart(2, "0");
  return hex.slice(0, 7) + v;
}

/** Small uppercase-free section label. */
export function sectionLabel(text, p) {
  return div().text_size(11).line_height("16px").font_weight(SEMIBOLD).text_color(p.fg3).child(text);
}

/** Small rounded label; tone "neutral" | "accent" | "ok" | "err" | "info". */
export function tag(text, tone, p) {
  const fg = { neutral: p.fg2, accent: p.accent_text, ok: p.st_done, err: p.st_err, info: p.t_blue }[tone] ?? p.fg2;
  const bg = { neutral: p.bg_sunk, accent: p.accent_soft, err: p.st_err_soft }[tone] ?? withAlpha(fg, 0.12);
  return row().h(20).px(6).rounded(4).text_size(11).font_weight(SEMIBOLD).text_color(fg).bg(bg).flex_none().whitespace_nowrap().child(text);
}

/**
 * A button (`ui::btn`): kind "primary" | "secondary" | "ghost" | "danger";
 * 28 px, or 24 px when `small`. Chain `.on_click(...)`.
 */
export function btn(id, label, kind, small, th) {
  const p = th.colors;
  let b = div()
    .id(id)
    .h(small ? 24 : 28)
    .px(small ? 8 : 12)
    .flex()
    .flex_row()
    .items_center()
    .gap(small ? 6 : 8)
    .rounded(6)
    .text_size(small ? 12 : 13)
    .font_weight(kind === "primary" ? SEMIBOLD : MEDIUM)
    .whitespace_nowrap()
    .cursor_pointer()
    .flex_none();
  switch (kind) {
    case "primary":
      b = b.bg(p.accent).text_color(p.accent_fg).hover((s) => s.bg(p.accent_hover));
      break;
    case "secondary":
      b = b.when(!th.dark, (d) => d.bg(p.sheet)).text_color(p.fg).border_1().border_color(p.line_strong).hover((s) => s.bg(p.hover));
      break;
    case "danger":
      b = b.text_color(p.st_err).hover((s) => s.bg(p.st_err_soft));
      break;
    default:
      b = b.text_color(p.fg2).hover((s) => s.bg(p.hover).text_color(p.fg));
  }
  b = probe(b, id);
  return label ? b.child(label) : b;
}

/** A button with a leading icon (`ui::btn_icon`); a ghost's icon brightens with its text. */
export function btnIcon(id, icon, label, kind, small, th) {
  const p = th.colors;
  const size = small ? 12 : 14;
  if (kind === "ghost" || !kind) return btn(id, "", kind, small, th).group(`${id}-g`).child(hoverIco(`${id}-g`, icon, size, p.fg2, p.fg)).child(label);
  const color = kind === "primary" ? p.accent_fg : kind === "danger" ? p.st_err : p.fg2;
  return btn(id, "", kind, small, th).child(ico(icon, size, color)).child(label);
}

/**
 * A square icon button with a tooltip (`ui::icon_button_sized`): the icon
 * brightens under the pointer, as the Rust one does.
 */
export function iconButton(id, icon, tip, size, iconSize, p) {
  const group = `${id}-g`;
  const b = div()
    .id(id)
    .group(group)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .text_color(p.fg2)
    .hover((s) => s.bg(p.hover).text_color(p.fg));
  return withTip(probe(b, id), tip).child(hoverIco(group, icon, iconSize, p.fg2, p.fg));
}

/** One option of a segmented control (`ui::seg`). */
export function seg(id, label, selected, th) {
  const p = th.colors;
  let s = div().id(id).h(24).px(10).flex().flex_row().items_center().gap(6).rounded(6).text_size(12).font_weight(MEDIUM).whitespace_nowrap().cursor_pointer();
  if (selected) {
    const ring = [{ x: 0, y: 0, blur: 0, spread: 1, color: p.seg_on_ring }];
    if (!th.dark) ring.push({ x: 0, y: 1, blur: 2, spread: 0, color: withAlpha(p.fg, 0.06) });
    s = s.bg(p.seg_on).text_color(p.fg).shadow(ring);
  } else {
    s = s.text_color(p.fg2).hover((d) => d.text_color(p.fg));
  }
  return probe(s, id).child(label);
}

/** The track holding `seg`s. */
export function segmented(p) {
  return row().p(2).gap(2).rounded(8).bg(p.bg_sunk).border_1().border_color(p.line).flex_none();
}

/** A row of a menu (`ui::menu_row`). */
export function menuRow(id, icon, label, p) {
  let r = div().id(id).h(32).mx(4).px(8).flex().flex_row().items_center().gap(10).rounded(6).cursor_pointer().text_size(13).text_color(p.fg).whitespace_nowrap().hover((s) => s.bg(p.hover));
  if (icon) r = r.child(ico(icon, 14, p.fg3));
  return probe(r, id).child(div().flex_1().min_w_0().truncate().child(label));
}

/** A floating menu box; `onClose` runs on a press outside it. */
export function menu(items, width, th, onClose) {
  const p = th.colors;
  return probe(col().id("menu"), "menu")
    .min_w(width)
    .py(4)
    .bg(p.raised)
    .rounded(10)
    .shadow(th.shadows.pop)
    .on_mouse_down_out((_e, cx) => onClose(cx))
    .child(shield("menu-shield"))
    .children(items);
}

/** A centred placeholder: icon, line, optional hint (`ui::empty`). */
export function empty(icon, title, hint, p) {
  return col()
    .size_full()
    .items_center()
    .justify_center()
    .gap(8)
    .p(32)
    .child(ico(icon, 20, p.fg4))
    .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg2).child(title))
    .when(!!hint, (d) => d.child(div().text_size(12).text_color(p.fg3).max_w(360).text_center().child(hint)));
}

/** A modal card (`ui::modal`); clicks inside never reach what is under it. */
export function modal(th) {
  return col().bg(th.colors.raised).rounded(12).shadow(th.shadows.modal).overflow_hidden().child(shield("modal-shield"));
}

/** Modal footer: hairline, actions on the right. */
export function modalFooter(left, right, p) {
  return row().flex_none().gap(8).px(16).py(12).border_t_1().border_color(p.line).child(left).child(div().flex_1()).child(right);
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
