// Inbox drawer: everything agents need from the user — approvals,
// questions, reports, failures — answered inline, from every open
// workspace. Open decision gates are listed too.
//
// Reads the `inbox` topic; runs the `inbox.*` actions. Callbacks: close().

import { div } from "gpui-kit";
import { Input, InputState } from "gpui-base";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { SEMIBOLD, SLOW, agentGlyph, btn, btnIcon, clamp, col, crewGlyph, empty, enter, hit, ico, iconButton, menu, menuRow, probe, row, sectionLabel, seg, segmented, shield, tag } from "../lib/kit.js";

export default class Inbox extends Surface {
  setup(cx) {
    this.focus = cx.focus_handle();
    this.needsYou = false;
    this.more = false;
    /** Reply fields: item id (or `gate:<id>`) -> InputState. */
    this.replies = new Map();
    /** The reply field that has the keyboard (its ring). */
    this.focused = null;
    this.sync(cx);
    // The change itself re-renders the drawer; a new field needs one more.
    this.watch("inbox", (cx) => {
      if (this.sync(cx)) cx.notify();
    }, cx);
  }

  /** Off screen (`Surface.park`): the reply fields go. */
  dispose() {
    for (const state of this.replies.values()) state.release();
    this.replies.clear();
  }

  /**
   * A reply field for every open question and free-text gate; none for the
   * rest. Whether a field came or went.
   */
  sync(_cx) {
    let changed = false;
    const snap = this.state("inbox");
    const want = new Set();
    for (const i of snap.open) if (i.kind === "question") want.add(i.id);
    for (const g of snap.gates) if (g.options.length === 0) want.add(`gate:${g.id}`);
    for (const key of want) {
      if (this.replies.has(key)) continue;
      const state = InputState.new({ placeholder: t("inbox.reply_placeholder") });
      state.on("submit", (_e, cx) => this.submit(key, cx));
      state.on("focus", (_e, cx) => {
        this.focused = key;
        cx.notify();
      });
      state.on("blur", (_e, cx) => {
        if (this.focused === key) this.focused = null;
        cx.notify();
      });
      this.replies.set(key, state);
      changed = true;
    }
    for (const [key, state] of this.replies) {
      if (!want.has(key)) {
        state.release();
        this.replies.delete(key);
        changed = true;
      }
    }
    return changed;
  }

  /** Enter in a reply field (or its Send button). */
  submit(key, cx) {
    const state = this.replies.get(key);
    const text = state?.value().trim() ?? "";
    if (!text) return;
    if (key.startsWith("gate:")) {
      const id = key.slice(5);
      const gate = this.state("inbox").gates.find((g) => g.id === id);
      if (gate) this.act("inbox.gate", { root: gate.root, id, answer: text });
    } else {
      this.act("inbox.answer", { id: key, reply: text });
    }
    // The field goes with its item: keep the keyboard in the drawer.
    this.focus.focus();
    cx.notify();
  }

  answer(id, reply) {
    this.act("inbox.answer", { id, reply });
  }

  close() {
    this.emit("close");
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const snap = this.state("inbox");
    const n = snap.open.length;
    const list = [];
    if (n === 0 && (this.needsYou || snap.earlier.length === 0)) {
      list.push(div().h(240).child(empty("inbox", t("inbox.empty"), "", p)));
    }
    for (const i of snap.open) list.push(this.item(i, th));
    for (const g of snap.gates) list.push(this.gate(g, th));
    if (!this.needsYou && snap.earlier.length > 0) {
      list.push(div().px(20).pt(16).pb(8).border_b_1().border_color(p.line).child(sectionLabel(t("inbox.earlier"), p)));
      for (const i of snap.earlier) list.push(this.item(i, th));
    }

    const filter = segmented(p)
      .child(seg("in-all", t("inbox.all"), !this.needsYou, th).on_click((_e, cx) => {
        this.needsYou = false;
        cx.notify();
      }))
      .child(
        seg("in-you", t("inbox.needs_you"), this.needsYou, th)
          .when(n > 0, (d) => d.child(div().px(6).h(16).flex().items_center().rounded(8).bg(p.st_wait_soft).text_color(p.st_wait_text).text_size(11).font_weight(SEMIBOLD).child(String(n))))
          .on_click((_e, cx) => {
            this.needsYou = true;
            cx.notify();
          }),
      );

    const header = row()
      .h(56)
      .flex_none()
      .pl(20)
      .pr(12)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(div().flex_1().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("nav.inbox")))
      .child(filter)
      .child(iconButton("in-more", "ellipsis", t("common.more"), 28, 14, p).on_click((_e, cx) => {
        this.more = !this.more;
        cx.notify();
      }))
      .child(iconButton("in-close", "x", t("common.close"), 28, 14, p).on_click(() => this.close()));

    const drawer = probe(col().id("inbox-drawer"), "inbox-drawer")
      .track_focus(this.focus)
      .w(432)
      .h_full()
      .bg(p.raised)
      .rounded(12)
      .shadow(th.shadows.modal)
      .overflow_hidden()
      .on_key_down((e, _cx) => {
        if (e.key === "escape") this.close();
      })
      // Nothing under the drawer takes the mouse.
      .child(shield("inbox-shield"))
      .child(header)
      .child(div().id("inbox-list").flex_1().min_h_0().overflow_y_scrollbar().child(col().children(list)))
      .when(this.more, (d) =>
        d.child(
          div()
            .absolute()
            .top(52)
            .right(48)
            .child(
              menu(
                [
                  menuRow("in-archive", "archive", t("inbox.archive_answered"), p).on_click((_e, cx) => {
                    this.more = false;
                    this.act("inbox.archive_answered");
                    cx.notify();
                  }),
                  menuRow("in-delete-all", "trash", t("inbox.delete_all"), p).on_click((_e, cx) => {
                    this.more = false;
                    this.act("inbox.delete", {});
                    cx.notify();
                  }),
                ],
                200,
                th,
                (cx) => {
                  this.more = false;
                  cx.notify();
                },
              ),
            ),
        ),
      );
    // The drawer slides in from the right edge.
    return enter(this, cx, div().h_full().child(drawer), "inbox-in", 16, 0, SLOW);
  }

  glyph(i, p) {
    switch (i.glyph.kind) {
      case "error":
        return ico("x", 18, p.st_err);
      case "agent":
        return agentGlyph(i.glyph.agent, 18, `inbox-${i.id}`);
      case "crew":
        return crewGlyph(i.glyph.crew, 18, `inbox-${i.id}`);
      default:
        return ico("bot", 18, p.fg3);
    }
  }

  /** A reply field (`ui::text_field`): a ring that turns teal with the keyboard. */
  field(key, p, th) {
    const state = this.replies.get(key);
    const box = row()
      .h(32)
      .px(8)
      .rounded(6)
      .bg(th.dark ? p.bg_sunk : p.sheet)
      .shadow(this.focused === key ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
      .text_size(13)
      .text_color(p.fg);
    // Its state arrives with the next change event (render may not make one).
    return state ? box.child(div().flex_1().min_w_0().child(Input.new(state).w_full())) : box;
  }

  item(i, th) {
    const p = th.colors;
    const id = i.id;
    let actions = row().gap(8).mt(10).flex_wrap();
    let extra = null;
    const open = i.open;
    if (i.kind === "approval" && open) {
      actions = actions
        .child(btn(`ia-${id}`, t("chat.allow_once"), "primary", true, th).on_click(() => this.answer(id, i.approve)))
        .child(btn(`id-${id}`, t("inbox.deny"), "secondary", true, th).on_click(() => this.answer(id, i.deny)));
    } else if (i.kind === "question" && open) {
      i.options.forEach((o, k) => {
        actions = actions.child(btn(`io-${id}-${k}`, o, "secondary", true, th).on_click(() => this.answer(id, o)));
      });
      extra = hit(`iq-${id}`).mt(10).child(this.field(id, p, th));
    } else if (i.kind === "error") {
      actions = actions
        .child(btnIcon(`if-${id}`, "sparkles", t("git.fix_with_agent"), "secondary", true, th).on_click(() => {
          this.act("inbox.fix", { root: i.root, prompt: i.prompt });
          this.close();
        }))
        .child(btn(`il-${id}`, t("inbox.logs"), "ghost", true, th).on_click(() => {
          this.act("inbox.open_run", { root: i.root, run: i.run });
          this.close();
        }));
    } else if (i.run) {
      actions = actions.child(btn(`ir-${id}`, t("inbox.review"), "secondary", true, th).on_click(() => {
        this.act("inbox.open_run", { root: i.root, run: i.run });
        this.close();
      }));
    }
    const hasActions = open || i.kind === "error" || i.kind === "report";
    const group = `inbox-row-${id}`;
    return row()
      .group(group)
      .items_start()
      .gap(12)
      .px(20)
      .py(16)
      .border_b_1()
      .border_color(p.line)
      .child(div().size(20).flex_none().flex().items_center().justify_center().child(this.glyph(i, p)))
      .child(
        col()
          .flex_1()
          .min_w_0()
          .child(
            row()
              .gap(8)
              .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).flex_shrink_0().max_w(180).truncate().child(i.name))
              .when(!!i.place, (d) => d.child(div().min_w_0().text_size(12).text_color(p.fg3).truncate().child(i.place)))
              .child(div().flex_1())
              .child(div().text_size(12).text_color(p.fg3).flex_none().child(i.ago))
              // Delete, on hover.
              .child(
                div()
                  .invisible()
                  .group_hover(group, (s) => s.visible())
                  .child(iconButton(`idel-${id}`, "trash", t("inbox.delete"), 22, 12, p).on_click(() => this.act("inbox.delete", { root: i.root, id }))),
              ),
          )
          // Long text wraps (four lines at most); the whole item on hover.
          .child(
            div()
              .id(`itext-${id}`)
              .mt(2)
              .min_w_0()
              .when(!!i.full, (d) => d.tooltip(i.full))
              .child(clamp(`itext-body-${id}`, i.text, 4, { size: 13, line_height: 20, color: open ? p.fg : p.fg2 })),
          )
          .when(!!i.reply && !open, (d) =>
            d.child(row().gap(6).mt(4).text_size(12).text_color(p.fg3).child(ico("corner-down-right", 12, p.fg3)).child(div().min_w_0().truncate().child(i.reply))),
          )
          .when(hasActions, (d) => d.child(actions))
          .when(!!extra, (d) => d.child(extra)),
      );
  }

  gate(g, th) {
    const p = th.colors;
    const options = g.options.map((o, k) =>
      btn(`gate-${g.id}-${k}`, o, k === 0 ? "primary" : "secondary", true, th).on_click(() => this.act("inbox.gate", { root: g.root, id: g.id, answer: o })),
    );
    const key = `gate:${g.id}`;
    return col()
      .px(20)
      .py(14)
      .gap(8)
      .border_b_1()
      .border_color(p.line)
      .child(row().gap(8).child(tag(t("gates.decision"), "accent", p)).child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg3).child(g.from)))
      .child(div().min_w_0().text_size(13).line_height("20px").text_color(p.fg).whitespace_normal().child(g.question))
      .child(row().flex_wrap().gap(6).children(options))
      .when(g.options.length === 0, (d) =>
        d.child(
          row()
            .gap(8)
            .child(div().flex_1().child(this.field(key, p, th)))
            .child(btn(`gate-send-${g.id}`, t("inbox.send"), "primary", true, th).on_click((_e, cx) => this.submit(key, cx))),
        ),
      );
  }
}
