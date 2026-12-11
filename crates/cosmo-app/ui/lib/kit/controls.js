// Controls: buttons, icon buttons, segmented choices, switches, check
// boxes, select triggers, chips, tags and keyboard hints. Every one that
// takes clicks carries its `id` as a test selector.
//
// Buttons are clickable divs, as in the Rust UI: a click never moves the
// keyboard focus (the app's shortcuts keep working after a dialog or a toast
// that took the click goes away).

import { div } from "gpui-kit";
import { MEDIUM, QUICK, SEMIBOLD, hit, hoverIco, ico, probe, ring, row, withAlpha, withTip } from "./base.js";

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
      b = b
        .when(!th.dark, (d) => d.bg(p.sheet))
        .text_color(p.fg)
        .border_1()
        .border_color(p.line_strong)
        .hover((s) => s.bg(p.hover));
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
 * A square icon button with the app's hover label `tip`
 * (`ui::icon_button_sized`): the icon brightens under the pointer.
 * `onClick(event, cx)` (or chain `.on_click`); `opts.dim` draws it faded
 * (a step that does nothing at the end of its range).
 */
export function iconButton(id, icon, tip, size, iconSize, p, onClick, opts = {}) {
  const group = `${id}-g`;
  let b = div()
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
    .hover((s) => s.bg(p.hover).text_color(p.fg))
    .when(!!opts.dim, (d) => d.opacity(0.3));
  if (onClick) b = b.on_click(onClick);
  return withTip(probe(b, id), tip).child(hoverIco(group, icon, iconSize, p.fg2, p.fg));
}

/** The close button of a dialog: an `iconButton` "x" with its hover label. */
export function closeButton(id, tip, p, onClick) {
  return iconButton(id, "x", tip, 28, 14, p, onClick);
}

/**
 * One option of a segmented control (`ui::seg`, `ui::seg_icon`), with an
 * optional leading icon; an empty `label` leaves the icon alone.
 */
export function seg(id, label, selected, th, icon) {
  const p = th.colors;
  let s = div().id(id).h(24).px(10).flex().flex_row().items_center().gap(6).flex_none().rounded(6).text_size(12).font_weight(MEDIUM).whitespace_nowrap().cursor_pointer();
  if (selected) {
    const sh = ring(p.seg_on_ring);
    if (!th.dark) sh.push({ x: 0, y: 1, blur: 2, spread: 0, color: withAlpha(p.fg, 0.06) });
    s = s.bg(p.seg_on).text_color(p.fg).shadow(sh);
  } else {
    s = s.text_color(p.fg2).hover((d) => d.text_color(p.fg));
  }
  if (icon) s = s.child(ico(icon, 12, selected ? p.fg2 : p.fg3));
  s = probe(s, id);
  return label ? s.child(label) : s;
}

/** The track holding `seg`s. */
export function segmented(p) {
  return row().p(2).gap(2).rounded(8).bg(p.bg_sunk).border_1().border_color(p.line).flex_none();
}

/**
 * A segmented choice: `items` are `{ id, label, on, icon?, off? }` (`off`:
 * shown faded, not clickable); `pick(item, cx)` runs on a click. Wraps
 * when its row is narrow.
 */
export function segs(items, th, pick) {
  return segmented(th.colors)
    .flex_wrap()
    .children(
      items.map((it) => {
        const s = seg(it.id, it.label, it.on, th, it.icon);
        return it.off ? s.opacity(0.45).cursor_default() : s.on_click((_e, cx) => pick(it, cx));
      }),
    );
}

/**
 * A switch (`ui::switch`), 32×18, accent when on: the track fills and the
 * knob slides (natively; not with reduced motion). `onClick(cx)`, or chain
 * `.on_click`.
 */
export function toggle(id, on, th, onClick) {
  const p = th.colors;
  const ms = th.reduce_motion ? 0 : QUICK;
  const knob = on && th.dark ? "#062320ff" : "#ffffffff";
  const s = hit(id)
    .w(32)
    .h(18)
    .flex_none()
    .rounded(9)
    .relative()
    .cursor_pointer()
    .bg(p.line_strong)
    .child(div().id(`${id}-fill`).absolute().top(0).left(0).w(32).h(18).rounded(9).bg(p.accent).opacity(on ? 1 : 0).transition("opacity", { duration: ms }))
    .child(
      div()
        .id(`${id}-knob`)
        .absolute()
        .top(2)
        .left(on ? 16 : 2)
        .size(14)
        .rounded_full()
        .bg(knob)
        .shadow([{ x: 0, y: 1, blur: 2, spread: 0, color: "#00000033" }])
        .transition("left", { duration: ms, easing: "ease-out" }),
    );
  return onClick ? s.on_click((_e, cx) => onClick(cx)) : s;
}

/**
 * A switch with its label; the whole row clicks (`<id>-row`). `opts`:
 * `disabled`, `size` (13), `color`.
 */
export function toggleRow(id, on, label, th, opts = {}) {
  const p = th.colors;
  return hit(`${id}-row`)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .flex_none()
    .when(!opts.disabled, (d) => d.cursor_pointer())
    .text_size(opts.size ?? 13)
    .text_color(opts.disabled ? p.fg4 : (opts.color ?? p.fg))
    .whitespace_nowrap()
    .child(toggle(id, on, th))
    .child(label);
}

/** A 16 px check box, filled with the accent when on. */
export function checkBox(on, th) {
  const p = th.colors;
  const d = div().size(16).flex_none().rounded(4).flex().items_center().justify_center();
  if (on) return d.bg(p.accent).child(ico("check", 11, p.accent_fg));
  return d.border_1().border_color(p.line_strong).when(!th.dark, (x) => x.bg(p.sheet));
}

/** A select trigger (`ui::select`): 32 px field look, `lead`, value, chevron. */
export function selectBox(id, label, lead, open, th) {
  const p = th.colors;
  return hit(id)
    .h(32)
    .px(10)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .rounded(6)
    .bg(th.dark ? p.bg_sunk : p.sheet)
    .shadow(open ? th.shadows.focus : ring(p.line_strong))
    .text_size(13)
    .text_color(p.fg)
    .cursor_pointer()
    .when(!!lead, (d) => d.child(lead))
    .child(div().flex_1().min_w_0().truncate().child(label))
    .child(ico("chevron-down", 12, p.fg4));
}

/**
 * A chip (`ui::chip`): 24 px, an optional icon, outlined or ghost, in
 * `color` (fg2); an empty `label` leaves the icon alone.
 */
export function chip(id, label, icon, outline, p, color) {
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
  return label === "" || label === null || label === undefined ? c : c.child(label);
}

/** Small rounded label; tone "neutral" | "accent" | "ok" | "err" | "info". */
export function tag(text, tone, p) {
  const fg = toneColor(tone, p);
  const bg = { neutral: p.bg_sunk, accent: p.accent_soft, err: p.st_err_soft }[tone] ?? withAlpha(fg, 0.12);
  return row().h(20).px(6).rounded(4).text_size(11).font_weight(SEMIBOLD).text_color(fg).bg(bg).flex_none().whitespace_nowrap().child(text);
}

/** The text colour of a tone ("neutral" | "accent" | "ok" | "err" | "info"). */
export function toneColor(tone, p) {
  return { accent: p.accent_text, ok: p.st_done, err: p.st_err, info: p.t_blue }[tone] ?? p.fg2;
}

/** A keyboard hint (`ui::kbd`): 18 px, outlined, 11 px. */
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
