// The composer and what stands above it: the `@` / `/` picker, queued
// messages (Steer, Edit, move, Delete, Send all, Resume), the plan panel,
// the reply / edit strip, the side-chat pill, the images for the next
// message (Annotate, Remove), and the chips (attach, model, account,
// access, context ring, send). The text area itself is Rust (`ses_composer`): its
// keys stay the app's — Enter sends (or picks), Shift+Enter a new line,
// Ctrl+Enter steers, Shift+Tab the access mode, Up / Down, Tab, Escape.
// Everything follows the chat's text size.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, QUICK, btn, btnIcon, card, chip, col, enter, fade, floatMenu, hit, ico, iconButton, kbd, menuLabel, menuRow, row, shield, withAlpha, withTip } from "../lib/kit.js";
import { scrollBox, selText } from "../lib/session.js";
import { checklist } from "./chat.js";

/** The composer block for model `c` (the session surface is `view`). */
export function composer(view, cx, c, th) {
  const p = th.colors;
  const fs = c.fs;
  const chipH = Math.max(fs + 11, 24);
  const op = (name, payload) => view.op(name, payload);
  const menus = view.menus;
  const chipMenu = (key, m, label, icon, items) => {
    // In a narrow chat the chips give way (their labels cut) before the
    // send button would be pushed out of the box.
    const trigger = chip(`c-${key}`, "", icon, false, th.colors)
      .flex_shrink(1)
      .min_w(0)
      .text_size(fs - 1)
      .h(chipH)
      .child(div().min_w_0().truncate().child(label))
      .tooltip(label)
      .on_click((_e, cx) => menus.toggle(key, cx));
    // Its menu opens upwards, over the chip (at the window's bottom).
    return col()
      .flex_shrink(1)
      .min_w(0)
      .when(menus.is(key), (d) => d.child(floatMenu(view, cx, `c-${key}`, [menuLabel(m.hint, p), ...items], 220, th, (cx) => menus.dismiss(cx), { up: true })))
      .child(trigger);
  };
  const pick = (f) => (_e, cx) => {
    menus.close(cx);
    f();
  };
  const modelChip = c.models
    ? chipMenu(
        "model",
        c.models,
        c.models.label,
        null,
        c.models.items.map((m, i) => menuRow(`cm-model-${i}`, null, m.label, th.colors, { selected: m.on }).on_click(pick(() => op("model", { id: m.id })))),
      )
    : null;
  const accountChip = c.accounts
    ? chipMenu(
        "account",
        c.accounts,
        c.accounts.label,
        "user-round",
        c.accounts.items.map((a, i) => menuRow(`cm-account-${i}`, null, a.label, th.colors, { selected: a.on }).on_click(pick(() => op("account", { id: a.id })))),
      )
    : null;
  const accessChip = chipMenu(
    "access",
    c.access,
    c.access.label,
    "shield",
    c.access.items.map((a, i) => menuRow(`cm-access-${i}`, null, a.label, th.colors, { selected: a.on }).on_click(pick(() => op("access", { i })))),
  );
  const ring = c.ring
    ? withTip(row().id("ctx-ring").flex_none().gap(4).px(6).h(24).rounded(6).text_size(11).text_color(p.fg3).hover((s) => s.bg(p.hover)), c.ring.tip)
        .child(Native.new("ctx-ring-arc", { kind: "ses_ring", f: c.ring.f }))
        .child(c.ring.pct)
    : null;
  const send = hit("send")
    .size(30)
    .flex_none()
    .rounded(8)
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .when(c.has_text, (d) => d.bg(p.accent).hover((s) => s.bg(p.accent_hover)).child(ico("arrow-up", 14, p.accent_fg)))
    .when(!c.has_text, (d) => d.bg(p.bubble).child(ico("arrow-up", 14, p.fg3)))
    .on_click(() => op("send"));
  const shadow = c.focused ? [...th.shadows.composer, { x: 0, y: 0, blur: 0, spread: 1, color: withAlpha(p.accent, 0.5) }] : th.shadows.composer;
  const box = col()
    .w_full()
    .bg(p.card)
    .rounded(12)
    .shadow(shadow)
    .pt(8)
    .pr(12)
    .pb(10)
    .pl(10)
    .when(!!c.strip, (d) => d.child(strip(view, cx, c, th)))
    .when(c.side, (d) => d.child(sidePill(fs, p)))
    .when(c.images.length > 0, (d) => d.child(images(view, c, th)))
    .child(Native.new("composer-input", { kind: "ses_composer", v: view.v, fs }))
    .child(
      row()
        .gap(4)
        .mt(4)
        .min_w(0)
        .child(iconButton("attach", "paperclip", t("chat.attach"), 28, 14, p).on_click(() => op("attach")))
        .when(!!modelChip, (d) => d.child(modelChip))
        .when(!!accountChip, (d) => d.child(accountChip))
        .child(accessChip)
        .when(!!ring, (d) => d.child(ring))
        .child(div().flex_1())
        .child(send),
    );
  return col()
    .w_full()
    .when(c.width !== null && c.width !== undefined, (d) => d.max_w(c.width))
    .mx_auto()
    .when(!!c.picker, (d) => d.child(picker(view, cx, c, th)))
    .when(!!c.queue, (d) => d.child(div().mb(8).child(queue(view, c, th))))
    .when(!!c.plan, (d) => d.child(plan(view, cx, c, th)))
    .child(box);
}

/** Replying to a message, or editing a queued one (× or Esc cancels). */
function strip(view, cx, c, th) {
  const p = th.colors;
  const s = c.strip;
  const el = hit("composer-strip")
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .mb(6)
    .px(8)
    .py(4)
    .rounded(6)
    .bg(p.bubble)
    .text_size(c.fs - 1)
    .text_color(p.fg2)
    .when(s.jump, (d) => d.cursor_pointer())
    .child(ico(s.icon, 12, p.fg3))
    .child(div().flex_none().font_weight(MEDIUM).child(s.label))
    .child(withTip(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(s.body), s.body))
    .child(
      iconButton("strip-x", "x", t("common.cancel"), 20, 12, p).on_click((_e, cx) => {
        cx.stop_propagation();
        view.op("strip_close");
      }),
    )
    // Click: back to the message replied to.
    .on_click(() => {
      if (s.jump) view.op("strip_jump");
    });
  return fade(view, cx, div().child(el), `composer-strip-in-${s.icon}`, QUICK);
}

/** The Side chat pill while the draft is `/btw …` or `/side …`. */
function sidePill(fs, p) {
  return row()
    .gap(6)
    .mb(6)
    .child(row().flex_none().gap(6).px(8).py(2).rounded(999).bg(p.bubble).text_size(fs - 2).text_color(p.fg2).child(ico("message-square-plus", fs - 1, p.fg3)).child(t("chat.side_chat")))
    .child(div().min_w_0().truncate().text_size(fs - 2).text_color(p.fg3).child(t("chat.side_hint")));
}

/** The images for the next message: a picture of each, Annotate, Remove. */
function images(view, c, th) {
  const p = th.colors;
  // Pictures grow with the chat's text size (40 px at the default 13).
  const thumb = Math.round((40 * c.fs) / 13);
  return row()
    .flex_wrap()
    .gap(6)
    .mb(6)
    .children(
      c.images.map((im, i) =>
        row().id(`image-chip-${i}`).gap(4).p(3).rounded(8).bg(p.bubble)
          .child(Native.new(`thumb-${i}`, { kind: "ses_img", path: im.file ?? im.path, size: thumb, radius: 5 }))
          .child(btnIcon(`annotate-${i}`, "pencil", t("chat.annotate"), "ghost", true, th).on_click(() => view.op("annotate", { path: im.path })))
          .when(im.removable, (d) => d.child(iconButton(`unattach-${i}`, "x", t("chat.remove_image"), 22, 12, p).on_click(() => view.op("unattach", { path: im.path })))),
      ),
    );
}

/** The `@` / `/` picker above the composer. */
function picker(view, cx, c, th) {
  const p = th.colors;
  const k = c.picker;
  const fs = c.fs;
  const rowEl = (r) =>
    hit(`pick-${r.i}`)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .h(fs + 15)
      .mx(4)
      .px(8)
      .rounded(6)
      .flex_none()
      .text_size(fs - 1)
      .cursor_pointer()
      .when(r.sel, (d) => d.bg(p.active))
      .hover((s) => s.bg(p.hover))
      .on_click(() => view.op("pick", { i: r.i }));
  const rows = k.rows.map((r) => {
    switch (r.t) {
      case "empty":
        return div().px(12).py(6).text_size(fs - 1).text_color(p.fg3).child(r.text);
      case "label":
        return div().px(12).pt(6).pb(2).flex_none().text_size(11).line_height("16px").font_weight(600).text_color(p.fg3).child(r.text);
      case "file":
        return rowEl(r)
          .child(ico(r.dir ? "folder" : "file", fs + 1, p.fg3))
          .child(div().flex_none().text_color(p.fg).child(r.name))
          .child(withTip(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(r.folder), r.folder));
      default:
        return rowEl(r)
          .child(div().flex_none().font_family(th.fonts.mono).text_color(p.fg).child(r.insert))
          .when(!!r.hint, (d) => d.child(div().flex_none().font_family(th.fonts.mono).text_color(p.fg4).child(r.hint)))
          .child(withTip(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(r.desc), r.desc));
    }
  });
  // Scrolls (wheel or ↑/↓), with a scrollbar, past what 320 px shows.
  const list = scrollBox(`picker-${view.v}`, { to: k.scroll, max_h: 320, pad: 4 }).children(rows);
  const box = card(th)
    .id("composer-picker")
    .mb(8)
    .overflow_hidden()
    // The wheel scrolls the list, not the conversation under it.
    .child(shield("picker-shield"))
    .child(list)
    .child(row().gap(6).px(12).py(6).border_t_1().border_color(p.card_line).text_size(11).text_color(p.fg3).child(kbd("↑↓", th)).child(kbd("Enter", th)).child(kbd("Esc", th)));
  // Rises out of the composer when `@` or `/` opens it.
  return enter(view, cx, div().child(box), `composer-picker-in-${k.kind}`, 0, 6, QUICK);
}

/**
 * Queued messages as cards above the composer. A card's controls send its
 * message's id (`it.id`) with its place as drawn (`i`): the queue may change
 * before the click lands (the agent took the first message), and the id
 * still names the message the card showed. The selectors stay by place.
 */
function queue(view, c, th) {
  const p = th.colors;
  const q = c.queue;
  const fs = c.fs;
  const ctl = (id, icon, tip, action, i, it) =>
    iconButton(id, icon, tip, 24, 12, p).on_click((_e, cx) => {
      cx.stop_propagation();
      view.op("queue", { action, i, id: it.id ?? 0 });
    });
  const head = row()
    .gap(8)
    .text_size(fs - 1)
    .text_color(q.paused ? p.st_wait_text : p.fg3)
    .child(ico(q.paused ? "pause" : "list-ordered", 12, p.fg3))
    .child(withTip(div().flex_1().min_w_0().truncate().child(q.head), q.head))
    .when(q.paused, (d) => d.child(btn("q-resume", t("chat.resume_queue"), "secondary", true, th).on_click(() => view.op("queue", { action: "resume", i: 0, id: 0 }))))
    .when(q.send_all, (d) => d.child(btn("q-send-all", t("chat.send_all"), "secondary", true, th).on_click(() => view.op("queue", { action: "send_all", i: 0, id: 0 }))));
  return col()
    .gap(6)
    .child(head)
    .children(
      q.items.map((it, i) =>
        hit(`queued-${i}`)
          .flex()
          .flex_row()
          .items_start()
          .gap(8)
          .px(12)
          .py(8)
          .rounded(8)
          .bg(p.bubble)
          .when(it.editing, (d) => d.border_1().border_color(p.accent))
          .child(div().flex_1().min_w_0().text_size(fs).line_height(`${fs + 7}px`).text_color(p.fg2).whitespace_normal().child(selText(`qt${i}`, it.text)))
          .child(
            row()
              .gap(2)
              .flex_none()
              .when(it.steer, (d) => d.child(ctl(`q-steer-${i}`, "corner-down-right", t("chat.steer"), "steer", i, it)))
              .child(ctl(`q-edit-${i}`, "pencil", t("chat.edit_queued"), "edit", i, it))
              .when(it.up, (d) => d.child(ctl(`q-up-${i}`, "chevron-up", t("chat.move_up"), "up", i, it)))
              .when(it.down, (d) => d.child(ctl(`q-down-${i}`, "chevron-down", t("chat.move_down"), "down", i, it)))
              .child(ctl(`q-del-${i}`, "x", t("chat.delete_queued"), "delete", i, it)),
          ),
      ),
    );
}

/** The latest plan, folded to one line or open, above the composer. */
function plan(view, cx, c, th) {
  const p = th.colors;
  const pl = c.plan;
  const fs = c.fs;
  const head = hit("plan-head")
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .px(12)
    .h(fs + 19)
    .cursor_pointer()
    .text_size(fs - 1)
    .text_color(p.fg2)
    .hover((s) => s.bg(p.hover))
    .child(ico("list-todo", 13, p.fg3))
    .child(div().flex_none().font_weight(MEDIUM).child(pl.label))
    .child(withTip(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(pl.current), pl.current))
    .child(ico(pl.folded ? "chevron-up" : "chevron-down", 12, p.fg4))
    .on_click(() => view.op("plan_fold"));
  return card(th)
    .id("plan-panel")
    .mb(8)
    .overflow_hidden()
    .child(head)
    .when(!pl.folded, (d) => d.child(enter(view, cx, div().px(12).pb(8).child(checklist(pl.steps, fs, p)), "plan-open-in", 0, -4, QUICK)));
}
