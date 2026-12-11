// What the Diagrams and Screens pages share for asking an agent: the "Ask an
// agent" bar (a field, where the request goes — a live session, a new task,
// or a quick one-shot job by the default agent — and a send button) and the
// progress list of a "Generate" that makes several things one after another.
//
// `askBar(view, a, th, cx, opts)`: `a` is the page's ask snapshot
// (`pages/ask.rs`, `AskSnap`: n, agent, target, runs, placeholder,
// quick_label); the bar emits `ask({ text, target })`. `opts.lead` goes
// before the target picker (the Screens page's devices), `opts.menus` lists
// other menus of the bar that the page opens (their keys).
//
// `batchList(view, b, th, opts)`: `b` is a `BatchSnap`; rows with `open`
// emit `open({ key })`, the buttons `batch_cancel()` and `batch_close()`.

import { t } from "cosmo";
import { div } from "gpui-kit";
import { MEDIUM, SEMIBOLD, agentGlyph, btn, col, dots, field, fieldText, hit, ico, menuLabel, menuRow, menuSep, muted, row, shield, statusDot } from "./kit.js";
import { pick, toggleMenu, viewMenu } from "./places.js";

/** A panel floating over a canvas: presses inside do not reach it. */
export function floating(el, p, th) {
  return el.bg(p.raised).rounded(10).shadow(th.shadows.pop).child(shield("float-shield"));
}

export function askBar(view, a, th, cx, opts = {}) {
  const p = th.colors;
  const key = `ask-${a.n}`;
  const send = (target) => view.emit("ask", { text: fieldText(view, key), target: target ?? a.target });
  let target = col().child(
    hit("ask-target")
      .h(28)
      .px(6)
      .flex()
      .flex_row()
      .items_center()
      .gap(4)
      .rounded(6)
      .cursor_pointer()
      .hover((d) => d.bg(p.hover))
      .child(agentGlyph(a.agent, 16))
      .child(ico("chevron-down", 11, p.fg4))
      .on_click((_e, cx) => toggleMenu(view, "ask", cx)),
  );
  if (view.menu === "ask") {
    const items = [menuLabel(t("diagrams.ask_to"), p)]
      .concat(a.runs.map((r) => menuRow(`ask-${r.id}`, null, r.title, th.colors, { selected: a.target === `run:${r.id}`, lead: agentGlyph(r.agent, 14) }).on_click(pick(view, () => send(`run:${r.id}`)))))
      .concat([
        menuSep(p),
        menuRow("ask-new", null, t("task.new"), th.colors, { selected: a.target === "new", lead: ico("plus", 14, p.fg3) }).on_click(pick(view, () => send("new"))),
        menuRow("ask-quick", null, a.quick_label ?? t("diagrams.ask_quick"), th.colors, { selected: a.target === "quick", lead: ico("zap", 14, p.fg3) }).on_click(pick(view, () => send("quick"))),
      ]);
    target = target.child(viewMenu(view, cx, "ask", items, 260, th));
  }
  let bar = floating(row().w(opts.width ?? 520).max_w_full().h(44).pl(12).pr(6).gap(8).rounded(12).shadow(th.shadows.composer), p, th)
    .child(ico("sparkles", 15, p.fg3))
    .child(div().flex_1().min_w_0().child(field(view, key, { placeholder: a.placeholder, look: "bare", onEnter: () => send() })));
  if (opts.lead) bar = bar.child(opts.lead);
  bar = bar.child(target).child(
    hit("ask-send")
      .size(30)
      .flex()
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(8)
      .bg(p.accent)
      .cursor_pointer()
      .hover((d) => d.bg(p.accent_hover))
      .child(ico("arrow-up", 15, p.accent_fg))
      .on_click(() => send()),
  );
  return div().flex_1().min_w(300).flex().justify_center().child(bar);
}

export function batchList(view, b, th, opts = {}) {
  const p = th.colors;
  const head = row()
    .gap(8)
    .flex_wrap()
    .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(b.title))
    .child(muted(b.progress, p))
    .child(div().flex_1())
    .when(b.can_cancel, (d) => d.child(btn("batch-cancel", t("diagrams.cancel_rest"), "ghost", true, th).on_click(() => view.emit("batch_cancel"))))
    .when(!b.running, (d) => d.child(btn("batch-close", t("common.close"), "secondary", true, th).on_click(() => view.emit("batch_close"))));
  const rows = b.items.map((it, i) => {
    const mark = it.state === "generating" ? dots(`batch-${i}`) : statusDot(it.status, p);
    return div()
      .id(`batch-item-${i}`)
      .p(12)
      .rounded(8)
      .bg(p.sheet)
      .border_1()
      .border_color(p.line)
      .when(!!it.open, (d) => d.cursor_pointer().hover((x) => x.bg(p.hover)).on_click(() => view.emit("open", { key: it.open })))
      .child(
        row()
          .gap(10)
          .items_start()
          .child(ico(it.icon, 16, p.fg3))
          .child(
            col()
              .flex_1()
              .min_w_0()
              .gap(2)
              .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(it.label))
              .when(!!it.detail, (d) => d.child(div().text_size(12).text_color(p.fg3).truncate().child(it.detail)))
              .when(!!it.error, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.st_err).whitespace_normal().child(it.error))),
          )
          .child(hit(`batch-${it.state}-${i}`).flex().flex_row().items_center().gap(6).flex_none().text_size(12).text_color(p[it.color] ?? p.fg2).child(mark).child(it.state_label)),
      );
  });
  return hit("batch")
    .size_full()
    .overflow_y_scrollbar()
    .child(col().max_w(opts.maxWidth ?? 640).w_full().mx_auto().p(opts.pad ?? 28).gap(12).child(head).child(col().gap(8).children(rows)));
}
