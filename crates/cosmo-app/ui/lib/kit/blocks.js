// Blocks: text styles, cards, empty states, modals and dialogs over the
// window, status marks, avatars and the small natives every area places
// (agent logos, working dots).

import { div, svg } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, QUICK, SEMIBOLD, SLOW, col, dot, enter, fade, hit, ico, row, shield, withAlpha, withTip } from "./base.js";
import { btn, closeButton } from "./controls.js";
import { layer } from "./menus.js";

/** A small section label (11 px, semibold, faint). */
export function sectionLabel(text, p) {
  return div().text_size(11).line_height("16px").font_weight(SEMIBOLD).text_color(p.fg3).child(text);
}

/** Small grey text that wraps (`ui::muted`): 12 / 18 px. */
export function muted(text, p) {
  return div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(text);
}

/** Text in the mono font, on one line. */
export function mono(text, size, color, th) {
  return div().font_family(th.fonts.mono).text_size(size).text_color(color).whitespace_nowrap().child(text);
}

/** A monospace chip (a version, a command, a path, an id). */
export function code(text, th) {
  const p = th.colors;
  return row().h(20).px(6).rounded(4).bg(p.bubble).font_family(th.fonts.mono).text_size(11).text_color(p.fg2).flex_none().whitespace_nowrap().child(text);
}

/** A label above a control (`ui::field`). */
export function labeled(label, control, p) {
  return col().gap(6).min_w_0().child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(label)).child(control);
}

/**
 * `el` (a styled div) holding `text` on one line that fills the rest of
 * its row, cut with an ellipsis; the whole text is its hover label.
 */
export function cut(text, el) {
  return withTip(el.flex_1().min_w_0().truncate().child(text), text);
}

/**
 * A label cut with an ellipsis where its row ends (`size` 13, `color` fg);
 * a long one shows itself whole as a hover label.
 */
export function cutText(text, p, size = 13, color) {
  const el = div().min_w_0().truncate().text_size(size).text_color(color ?? p.fg).child(text);
  return String(text).length > 28 ? withTip(el, text) : el;
}

/** A card (`ui::card`): raised a little, radius 10. */
export function card(th) {
  return col().bg(th.colors.card).rounded(10).shadow(th.shadows.card);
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
    // A long title (a message) wraps centred, as the hint does.
    .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg2).text_center().child(title))
    .when(!!hint, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.fg3).max_w(360).text_center().whitespace_normal().child(hint)));
}

/**
 * Git information missing because the workspace is not trusted (Cosmo runs
 * no git there by itself): the line, and a button (`id`) that asks
 * "Trust …?" through `onTrust`.
 */
export function trustHint(id, th, onTrust) {
  return empty("shield", t("git.trust_hint"), "", th.colors).child(btn(id, t("git.trust_action"), "secondary", false, th).on_click(onTrust));
}

/** A modal card (`ui::modal`); clicks inside never reach what is under it. */
export function modal(th) {
  return col().bg(th.colors.raised).rounded(12).shadow(th.shadows.modal).overflow_hidden().child(shield("modal-shield"));
}

/**
 * A modal's header (`ui::modal_header`): 52 px, an optional `icon`
 * element, the title, `extras`, then `close` (a `closeButton`).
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
    .when(!!close, (d) => d.child(close));
}

/** Modal footer: hairline, `left`, actions on the right. */
export function modalFooter(left, right, p) {
  return row().flex_none().gap(8).px(16).py(12).border_t_1().border_color(p.line).child(left).child(div().flex_1()).child(right);
}

/**
 * `card` over the whole window: a layer that takes every press, the scrim
 * fading in (a press on it runs `opts.onScrim(cx)`), the card settling 8 px
 * down, centred (`opts.pad` around it, 32) or `opts.top` px from the top.
 */
export function overWindow(view, cx, key, card, th, opts = {}) {
  const p = th.colors;
  const place = opts.top !== undefined ? col().absolute().inset_0().items_center().pt(opts.top) : col().absolute().inset_0().items_center().justify_center().p(opts.pad ?? 32);
  return layer(
    key,
    div()
      .size_full()
      .relative()
      .child(shield(`${key}-block`))
      .child(fade(view, cx, hit(`${key}-scrim`).absolute().inset_0().bg(p.scrim).on_click((_e, cx) => opts.onScrim?.(cx)), `${key}-scrim-in`, QUICK))
      .child(place.child(enter(view, cx, card, `${key}-in`, 0, 8, SLOW))),
    opts.priority ? { priority: opts.priority } : {},
  );
}

/**
 * A dialog over the window: scrim, card, header (icon, title, `extra`,
 * close), a body that scrolls, a footer with its actions on the right.
 * `opts`: `title`, `icon` (a name), `body`, `footer`, `width` (560),
 * `top` (px from the top; centred without), `bodyMaxH`, `onClose(cx)` (the
 * scrim, the close button `closeId`, and Escape with `focus`: a
 * FocusHandle the card takes when it appears unless `grab: false`; `n`
 * counts the openings, each takes it again).
 */
export function dialog(view, cx, id, opts, th) {
  const p = th.colors;
  const { title, icon = null, body, footer, width = 560, focus = null, onClose, closeId = `${id}-close`, extra = null } = opts;
  let card = col()
    .id(id)
    .w(width)
    .max_w_full()
    .max_h_full()
    .min_h_0()
    .bg(p.raised)
    .rounded(12)
    .shadow(th.shadows.modal)
    .overflow_hidden()
    .child(shield(`${id}-shield`));
  if (focus) {
    // The dialog takes the keyboard once it is on screen (Escape closes it).
    view.dialogFocused = view.dialogFocused ?? new Set();
    const once = `${id}-${opts.n ?? 0}`;
    // `grab: false`: a field inside (or the caller) takes the keyboard;
    // Escape still reaches the card from it.
    if (opts.grab !== false && !view.dialogFocused.has(once)) {
      view.dialogFocused.add(once);
      cx.timer.after(1, () => focus.focus());
    }
    card = card.track_focus(focus).on_key_down((e, cx) => {
      if (e.key === "escape") {
        onClose(cx);
        cx.stop_propagation();
      }
    });
  }
  card = card
    .child(modalHeader(title, icon ? ico(icon, 16, p.fg3) : null, extra ? [extra] : [], closeButton(closeId, t("common.close"), p, (_e, cx) => onClose(cx)), p))
    .child(
      div()
        .id(`${id}-body`)
        .flex_1()
        .min_h_0()
        .when(opts.bodyMaxH !== undefined, (d) => d.max_h(opts.bodyMaxH))
        .overflow_y_scrollbar()
        .child(body),
    )
    .when(!!footer, (d) => d.child(modalFooter(div(), footer, p)));
  return overWindow(view, cx, id, card, th, { onScrim: onClose, top: opts.top, priority: opts.priority });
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

/**
 * A tile (`ui::avatar`): `inner` (an agent's logo, a place's icon) on the
 * bubble colour, radius 10 from 32 px up; `status` adds a pip at its
 * corner.
 */
export function avatar(inner, size, p, status) {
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
    .child(inner)
    .when(!!pip, (d) => d.child(div().absolute().right(-3).bottom(-3).size(14).rounded_full().bg(p.sheet).flex().items_center().justify_center().child(dot(pip, 8))));
}

/** An agent's logo (`agent_glyph`); `key` tells two of the same apart. */
export function agentGlyph(agent, size, key) {
  return Native.new(`ag-${key ?? `${agent}-${size}`}`, { kind: "agent_glyph", agent, size });
}

/** A crew's badge by crew id (`crew_glyph`). */
export function crewGlyph(crew, size, key) {
  return Native.new(`cg-${key ?? `${crew}-${size}`}`, { kind: "crew_glyph", crew, size });
}

/** Three working dots (they loop), with `label` after them when given. */
export function dots(key, label) {
  return Native.new(`dots-${key}`, { kind: "dots", label: label ?? "" });
}

/** The busy marker: the working dots and a label cut where its row ends. */
export function busy(label, p, key = "busy") {
  return row().gap(10).text_size(13).text_color(p.fg2).min_w_0().child(dots(key)).child(div().min_w_0().truncate().child(label));
}
