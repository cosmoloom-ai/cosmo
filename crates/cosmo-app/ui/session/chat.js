// The conversation's rows (the session script's transcript): user bubbles
// with quoted code, agent text with code blocks and drawn diagrams, folded
// runs of tool calls, tool and diff cards, approval and question cards,
// notes, the starting / limit / working rows. Every row is drawn from the
// model Rust builds (`agents/model.rs`); a click asks Rust (`op`).
//
// Rows live in a virtualized list (MessageScroller): only the rows on
// screen are drawn, and the list follows its end while the agent writes.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, SEMIBOLD, agentGlyph, btn, btnIcon, card, col, dots, hit, ico, kbd, probe, row, statusDot, withTip } from "../lib/kit.js";
import { askCard, nums, selText } from "../lib/session.js";

/** The ✓ / doing / to-do steps of a plan at text size `size`. */
export function checklist(steps, size, p) {
  return col()
    .gap(4)
    .children(
      steps.map((s, i) => {
        const [icon, color, fg] = s.status === "done" ? ["square-check-big", p.st_done, p.fg3] : s.status === "doing" ? ["circle-dot", p.accent_text, p.fg] : ["square", p.fg4, p.fg2];
        return row()
          .id(`step-${i}`)
          .items_start()
          .gap(8)
          .text_size(size)
          .line_height(`${size + 7}px`)
          .child(div().flex_none().pt((size - 7) / 2).child(ico(icon, size, color)))
          .child(
            div()
              .flex_1()
              .min_w_0()
              .text_color(fg)
              .whitespace_normal()
              .when(s.status === "done", (d) => d.line_through())
              .when(s.status === "doing", (d) => d.font_weight(MEDIUM))
              .child(s.text),
          );
      }),
    );
}

/** A small line between items ("Allowed once · cargo test"). */
function noteRow(r, p) {
  return row()
    .id(`ci-${r.ix}`)
    .gap(8)
    .text_size(12)
    .text_color(p.fg3)
    .child(ico(r.ok ? "check" : "x", 12, p.fg3))
    .child(withTip(div().flex_1().min_w_0().truncate().child(selText(`n${r.ix}`, r.text)), r.text));
}

/** Code quoted into a message: header (file · lines) above the code. */
function quoteCard(q, th) {
  const p = th.colors;
  return col()
    .mb(8)
    .rounded(8)
    .overflow_hidden()
    .bg(p.card)
    .border_1()
    .border_color(p.card_line)
    .child(
      row()
        .h(30)
        .px(10)
        .gap(6)
        .border_b_1()
        .border_color(p.card_line)
        .text_size(12)
        .text_color(p.fg2)
        .child(ico("file-text", 12, p.fg3))
        .child(withTip(div().min_w_0().truncate().child(q.name), q.name))
        .child(div().flex_none().font_family(th.fonts.mono).text_size(11).text_color(p.fg3).child(q.range)),
    )
    .child(
      col()
        .px(10)
        .py(8)
        .bg(p.term_bg)
        .font_family(th.fonts.mono)
        .text_size(12)
        .line_height("20px")
        .overflow_hidden()
        .children(
          q.lines.map((l, i) =>
            row()
              .gap(12)
              .whitespace_nowrap()
              .child(div().w(20).flex_none().text_color(p.fg4).child(String(q.start + i)))
              .child(div().min_w_0().text_color(p.fg).child(selText(`ql${i}`, l))),
          ),
        ),
    );
}

export class Rows {
  /**
   * `view` is the session surface (for `op`, the right-click target);
   * `m` the chat model; `th` the theme.
   */
  constructor(view, m, th) {
    this.view = view;
    this.m = m;
    this.th = th;
    this.p = th.colors;
    this.size = m.size;
  }

  op(name, payload) {
    this.view.op(name, payload);
  }

  /** A right-click on message `ix` opens the menu for it. */
  target(el, ix) {
    return el.on_mouse_down("right", () => {
      this.view.menuIx = ix;
    });
  }

  /** Row `i` of `rows`, placed in the list with its spacing. */
  row(rows, i) {
    const r = rows[i];
    if (!r) return null;
    const m = this.m;
    let body = this.body(r);
    if (r.agentside) {
      const glyph = r.glyph ? agentGlyph(m.agent, 16, `chat-${r.k}`) : null;
      body = row()
        .items_start()
        .gap(12)
        .child(div().w(20).flex_none().pt(2).flex().justify_center().when(!!glyph, (d) => d.child(glyph)))
        .child(div().flex_1().min_w_0().child(body));
    }
    if (r.arrive) body = Native.new(`arrive-${m.run}-${r.k}`, { kind: "ses_arrive", key: `arrive-${m.run}-${r.k}` }).child(body);
    const capped = div()
      .id(`r-${r.k}`)
      .w_full()
      .when(m.width !== null && m.width !== undefined, (d) => d.max_w(m.width))
      .mx_auto()
      .child(body);
    // The list pads its rows itself (0.75 rem at the sides, 2 rem between
    // rows, 0.5 rem at both ends): this brings them to the chat's spacing
    // (24 px above the first, 16 px under the last, 32 px at the sides).
    const rem = m.rem || 16;
    const next = rows[i + 1];
    const side = Math.max(0, (m.narrow ? 24 : 32) - 0.75 * rem);
    return div()
      .w_full()
      .px(side)
      .when(i === 0, (d) => d.pt(24 - 0.5 * rem))
      .when(!next, (d) => d.pb(16 - 0.5 * rem))
      .when(!!next, (d) => d.mb((next?.gap ?? 16) - 2 * rem))
      .child(capped);
  }

  body(r) {
    const p = this.p;
    switch (r.t) {
      case "earlier":
        return hit("earlier")
          .flex()
          .flex_row()
          .items_center()
          .gap(8)
          .cursor_pointer()
          .text_size(12)
          .text_color(p.fg3)
          .hover((s) => s.text_color(p.fg2))
          .child(div().flex_1().h(1).bg(p.sheet_line))
          .child(ico("chevron-right", 12, p.fg3))
          .child(r.label)
          .child(div().flex_1().h(1).bg(p.sheet_line))
          .on_click(() => this.op("unfold"));
      case "user":
        return this.user(r);
      case "note":
        return noteRow(r, p);
      case "steps":
        return hit(`steps-${r.ix}`)
          .flex()
          .flex_row()
          .items_center()
          .gap(8)
          .cursor_pointer()
          .text_size(12)
          .text_color(p.fg3)
          .hover((s) => s.text_color(p.fg2))
          .child(ico(r.open ? "chevron-down" : "chevron-right", 12, p.fg3))
          .child(div().flex_none().child(r.label))
          .when(!!r.last, (d) => d.child(withTip(div().flex_1().min_w_0().truncate().font_family(this.th.fonts.mono).child(r.last), r.last)))
          .on_click(() => this.op("steps", { ix: r.ix }));
      case "starting":
        return hit("chat-starting").flex().gap(8).items_center().text_size(13).text_color(p.fg3).child(ico("square-terminal", 14, p.fg3)).child(r.label);
      case "limit":
        return row()
          .id("limit-wait")
          .gap(8)
          .text_size(12)
          .text_color(p.st_wait_text)
          .child(ico("hourglass", 13, p.st_wait_text))
          .child(div().flex_1().min_w_0().whitespace_normal().child(r.label))
          .child(btn("limit-skip", t("chat.dont_continue"), "secondary", true, this.th).on_click(() => this.op("limit_skip")));
      case "working":
        return hit("chat-working")
          .flex()
          .items_center()
          .gap(10)
          .pl(2)
          .text_size(13)
          .text_color(p.fg2)
          .child(dots("working"))
          .child(withTip(div().min_w_0().truncate().child(r.label), r.label))
          .child(div().flex_none().text_color(p.fg3).child(r.ago))
          .child(kbd("Esc", this.th));
      case "twait":
        return askCard(this.th).child(
          row()
            .gap(10)
            .px(14)
            .py(12)
            .child(ico("square-terminal", 14, p.st_wait_text))
            .child(div().flex_1().min_w_0().font_weight(SEMIBOLD).text_size(13).whitespace_normal().child(t("chat.waits_in_terminal")))
            .child(btn("open-term", t("chat.open_terminal"), "secondary", true, this.th).on_click(() => this.op("open_terminal"))),
        );
      default:
        return this.agent(r);
    }
  }

  /** A message from the user, its text selectable. */
  user(r) {
    const p = this.p;
    const size = this.size;
    const needle = this.m.needle;
    let bubble = col()
      .max_w(560)
      .min_w_0()
      .flex_shrink(1)
      .overflow_hidden()
      .bg(p.bubble)
      .rounded_tl(12)
      .rounded_tr(12)
      .rounded_bl(12)
      .rounded_br(4)
      .px(14)
      .py(10)
      .text_size(size)
      .line_height(`${size + 7}px`)
      .text_color(p.fg)
      .when(r.marked, (d) => d.border_1().border_color(p.accent));
    if (r.quote) bubble = bubble.child(quoteCard(r.quote, this.th));
    if (r.text.trim()) {
      bubble = bubble.child(div().whitespace_normal().child(selText(`u${r.ix}`, r.text, { needle })));
      if (r.long) {
        bubble = bubble.child(
          hit(`fold-${r.ix}`)
            .mt(4)
            .text_size(12)
            .text_color(p.accent_text)
            .cursor_pointer()
            .hover((s) => s.text_color(p.fg))
            .child(t(r.open ? "chat.show_less" : "chat.show_more"))
            .on_click(() => this.op("fold", { ix: r.ix })),
        );
      }
    }
    const line = this.target(row().id(`cu-${r.ix}`).w_full().min_w_0().justify_end().child(bubble), r.ix);
    if (!r.rewind) return line;
    const group = `prompt-${r.ix}`;
    const action = row()
      .w_full()
      .justify_end()
      .mt(2)
      .invisible()
      .group_hover(group, (s) => s.visible())
      .child(this.hoverAction(`rewind-${r.ix}`, "undo-2", t("chat.rewind_here"), () => this.op("rewind", { ix: r.ix })));
    return col().w_full().group(group).child(line).child(action).when(!!r.rewind_ask, (d) => d.child(this.rewindAsk(r)));
  }

  /** A small action under a message that shows on hover (Fork, Rewind). */
  hoverAction(id, icon, label, onClick) {
    const p = this.p;
    return hit(id)
      .flex()
      .items_center()
      .gap(6)
      .px(6)
      .py(2)
      .rounded(6)
      .cursor_pointer()
      .text_size(12)
      .text_color(p.fg3)
      .hover((s) => s.bg(p.hover).text_color(p.fg))
      .child(ico(icon, 12, p.fg3))
      .child(label)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick();
      });
  }

  /** "Rewind to here?" under the message it was asked on. */
  rewindAsk(r) {
    const p = this.p;
    const { available, on } = r.rewind_ask;
    const files = hit("rewind-files")
      .w_full()
      .flex()
      .flex_row()
      .items_start()
      .gap(8)
      .text_size(12)
      .text_color(available ? p.fg2 : p.fg4)
      .when(available, (d) => d.cursor_pointer())
      .child(ico(on ? "square-check" : "square", 14, on ? p.accent_text : p.fg3))
      .child(div().flex_1().min_w_0().whitespace_normal().child(t(available ? "chat.rewind_files" : "chat.rewind_no_files")))
      .on_click(() => this.op("rewind_files"));
    return card(this.th)
      .id(`rewind-ask-${r.ix}`)
      .mt(6)
      .ml_auto()
      .max_w(420)
      .px(14)
      .py(12)
      .gap(10)
      .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("chat.rewind_title")))
      .child(div().text_size(12).text_color(p.fg3).whitespace_normal().child(t("chat.rewind_detail")))
      .child(files)
      .child(
        row()
          .gap(8)
          .child(div().flex_1())
          .child(btn("rewind-cancel", t("common.cancel"), "secondary", true, this.th).on_click(() => this.op("rewind_cancel")))
          .child(btn("rewind-go", t("chat.rewind"), "primary", true, this.th).on_click(() => this.op("rewind_go"))),
      );
  }

  /** An agent-side item; the last reply of a finished turn offers Fork. */
  agent(r) {
    const el = this.agentItem(r);
    if (!r.fork) return el;
    const group = `reply-${r.ix}`;
    return col()
      .w_full()
      .group(group)
      .child(el)
      .child(row().mt(2).gap(4).invisible().group_hover(group, (s) => s.visible()).child(this.hoverAction(`fork-${r.ix}`, "git-fork", t("chat.fork_here"), () => this.op("fork", { ix: r.ix }))));
  }

  agentItem(r) {
    const p = this.p;
    const th = this.th;
    const size = this.size;
    const needle = this.m.needle;
    switch (r.t) {
      case "text":
        return this.target(
          div()
            .id(`ci-${r.ix}`)
            .text_size(size)
            .line_height(`${size + 8}px`)
            .text_color(p.fg)
            .when(r.marked, (d) => d.rounded(6).border_1().border_color(p.accent).p(4))
            .child(col().gap(8).children(r.pieces.map((piece) => this.piece(r.ix, piece)))),
          r.ix,
        );
      case "plan":
        return card(th)
          .id(`ci-${r.ix}`)
          .px(12)
          .py(10)
          .gap(6)
          .child(row().gap(6).text_size(12).text_color(p.fg3).child(ico("list-todo", 12, p.fg3)).child(t("chat.plan")))
          .child(checklist(r.steps, size, p));
      case "tool":
        return this.tool(r);
      case "diff":
        return card(th)
          .id(`ci-${r.ix}`)
          .overflow_hidden()
          .child(
            row()
              .h(36)
              .pl(12)
              .pr(8)
              .gap(8)
              .border_b_1()
              .border_color(p.card_line)
              .child(ico("file-text", 14, p.fg3))
              // The folder gives way first (it shrinks twenty times as fast),
              // then the name, cut with an ellipsis; the counts never
              // overlap it.
              .child(
                row()
                  .flex_1()
                  .min_w_0()
                  .overflow_hidden()
                  .whitespace_nowrap()
                  .font_weight(MEDIUM)
                  .text_size(13)
                  .child(div().min_w_0().flex_shrink(20).truncate().text_color(p.fg3).font_weight(400).child(r.dir))
                  .child(div().min_w_0().flex_shrink(1).truncate().text_color(p.fg).child(r.name))
                  .tooltip(`${r.dir}${r.name}`),
              )
              .child(nums(r.added, r.removed, th)),
          )
          .child(Native.new(`diff-${r.ix}`, { kind: "ses_diff", lines: r.lines }))
          // A long diff shows its first lines; the whole file opens in the code viewer.
          .when(!!r.more, (d) =>
            d.child(
              row()
                .h(30)
                .px(12)
                .gap(8)
                .border_t_1()
                .border_color(p.card_line)
                .text_size(12)
                .child(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(r.more.label))
                .child(
                  hit(`diff-open-${r.ix}`)
                    .text_color(p.accent_text)
                    .cursor_pointer()
                    .hover((s) => s.text_color(p.accent))
                    .child(r.more.open)
                    .on_click(() => this.op("open_diff", { ix: r.ix })),
                ),
            ),
          );
      case "approval":
        return this.approval(r);
      case "ask":
        return askCard(th)
          .id(`ci-${r.ix}`)
          .child(
            row()
              .items_start()
              .gap(10)
              .pt(12)
              .px(14)
              .font_weight(SEMIBOLD)
              .text_size(13)
              .child(div().pt(3).child(ico("message-square", 14, p.st_wait_text)))
              .child(div().flex_1().min_w_0().whitespace_normal().child(selText(`a${r.ix}`, r.text))),
          )
          .child(
            row()
              .flex_wrap()
              .gap(8)
              .px(14)
              .pt(12)
              .pb(14)
              .children(r.options.map((o, i) => btn(`opt-${r.ix}-${i}`, i < 9 ? `${i + 1}  ${o}` : o, "secondary", true, th).on_click(() => this.op("answer", { ix: r.ix, opt: i }))))
              .child(div().text_size(12).text_color(p.fg3).child(t("chat.reply_below"))),
          );
      case "message":
        return this.target(
          col()
            .id(`ci-${r.ix}`)
            .gap(2)
            .child(div().text_size(12).font_weight(MEDIUM).text_color(p.fg3).child(selText(`f${r.ix}`, r.from)))
            .child(div().text_size(size).line_height(`${size + 8}px`).text_color(p.fg).whitespace_normal().child(selText(`m${r.ix}`, r.text, { needle, code: true }))),
          r.ix,
        );
      case "error":
        return row()
          .id(`ci-${r.ix}`)
          .items_start()
          .gap(8)
          .text_size(size)
          .line_height(`${size + 8}px`)
          .text_color(p.st_err)
          .child(div().pt(4).child(statusDot("error", p)))
          .child(div().flex_1().min_w_0().whitespace_normal().child(selText(`e${r.ix}`, r.text, { needle })));
      case "done":
        return row()
          .id(`ci-${r.ix}`)
          .items_start()
          .gap(8)
          .text_size(size)
          .line_height(`${size + 8}px`)
          .text_color(p.fg)
          .child(div().pt(4).child(statusDot(r.ok ? "done" : "error", p)))
          .child(probe(div().relative().min_w_0().whitespace_normal(), `done-text-${r.ix}`).child(selText(`d${r.ix}`, r.text, { needle })));
      default:
        return div();
    }
  }

  /** A piece of a reply: prose, a code block with Copy, a drawn diagram. */
  piece(ix, piece) {
    const p = this.p;
    const th = this.th;
    const size = this.size;
    const needle = this.m.needle;
    if (piece.t === "text") return div().whitespace_normal().child(selText(`t${ix}-${piece.k}`, piece.text, { needle, code: true }));
    const head = (icon, label, buttons) =>
      row()
        .h(28)
        .pl(10)
        .pr(4)
        .gap(6)
        .border_b_1()
        .border_color(p.card_line)
        .text_size(11)
        .text_color(p.fg3)
        .when(!!icon, (d) => d.child(ico(icon, 12, p.fg3)))
        .child(div().flex_1().min_w_0().truncate().child(label))
        .children(buttons);
    const copy = (id) => btnIcon(id, "copy", t("chat.copy_code"), "ghost", true, th).on_click(() => this.op("copy", { text: piece.code }));
    if (piece.t === "diagram") {
      return col()
        .rounded(8)
        .overflow_hidden()
        .border_1()
        .border_color(p.card_line)
        .bg(p.card)
        .child(head("workflow", t("chat.diagram"), [btnIcon(`diagram-code-${ix}-${piece.k}`, "code", t("chat.show_code"), "ghost", true, th).on_click(() => this.op("diagram_code", { key: piece.key })), copy(`diagram-copy-${ix}-${piece.k}`)]))
        .child(
          div()
            .w_full()
            .h(piece.h)
            .p(12)
            .flex()
            .justify_center()
            .child(Native.new(`diagram-${ix}-${piece.k}`, { kind: "ses_diagram", v: this.view.v, key: piece.key })),
        );
    }
    return col()
      .rounded(8)
      .overflow_hidden()
      .border_1()
      .border_color(p.card_line)
      .bg(p.term_bg)
      .child(head(null, piece.lang, [copy(`copy-code-${ix}-${piece.k}`)]))
      .child(
        div()
          .px(12)
          .py(8)
          .font_family(th.fonts.mono)
          .text_size(size - 1)
          .line_height(`${size + 6}px`)
          .text_color(p.fg)
          .overflow_hidden()
          .child(selText(`c${ix}-${piece.k}`, piece.code, { needle })),
      );
  }

  /** A tool call: what ran, how it went; its output unfolds. */
  tool(r) {
    const p = this.p;
    const th = this.th;
    const lead = r.status === "running" ? statusDot("working", p) : r.status === "ok" ? ico("check", 14, p.st_done) : ico("x", 14, p.st_err);
    let head = div()
      .id(`tool-${r.ix}`)
      .h(36)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(10)
      .whitespace_nowrap()
      .when(r.has_output, (d) => d.cursor_pointer().hover((s) => s.bg(p.hover)))
      .when(r.marked, (d) => d.bg(p.active))
      .child(div().w(14).flex().justify_center().child(lead))
      .child(withTip(div().flex_shrink_0().max_w(260).truncate().font_weight(SEMIBOLD).text_size(13).child(selText(`tn${r.ix}`, r.name)), r.name))
      .child(withTip(div().flex_1().min_w_0().truncate().font_family(th.fonts.mono).text_size(12).text_color(p.fg2).child(selText(`ti${r.ix}`, r.input)), r.input));
    if (r.sub) {
      head = head.child(
        btn(`sub-open-${r.ix}`, t("chat.open_subagent"), "ghost", true, th).on_click((_e, cx) => {
          cx.stop_propagation();
          this.op("sub_open", { ix: r.ix });
        }),
      );
    }
    if (r.has_output) head = head.child(ico(r.open ? "chevron-down" : "chevron-right", 12, p.fg4)).on_click(() => this.op("tool", { ix: r.ix }));
    return card(th)
      .id(`ci-${r.ix}`)
      .overflow_hidden()
      .child(head)
      .when(typeof r.output === "string", (d) =>
        d.child(
          div()
            .border_t_1()
            .border_color(p.card_line)
            .bg(p.term_bg)
            .px(14)
            .py(10)
            .font_family(th.fonts.mono)
            .text_size(12)
            .line_height("20px")
            .text_color(p.fg2)
            .whitespace_normal()
            .child(selText(`to${r.ix}`, r.output)),
        ),
      );
  }

  /** Allow once / Deny (an agent's permission request or `cosmo ask --approval`). */
  approval(r) {
    const p = this.p;
    const th = this.th;
    return askCard(th)
      .id(`ci-${r.ix}`)
      .child(
        row()
          .items_start()
          .gap(10)
          .pt(12)
          .px(14)
          .font_weight(SEMIBOLD)
          .text_size(13)
          .child(div().pt(3).child(ico("square-terminal", 14, p.st_wait_text)))
          .child(div().flex_1().min_w_0().whitespace_normal().child(selText(`h${r.ix}`, r.head))),
      )
      .when(!!r.command, (d) =>
        d.child(
          row()
            .items_start()
            .mx(14)
            .mt(10)
            .px(12)
            .py(8)
            .gap(8)
            .rounded(6)
            .bg(p.term_bg)
            .border_1()
            .border_color(p.card_line)
            .font_family(th.fonts.mono)
            .text_size(12)
            .line_height("18px")
            .child(div().flex_none().text_color(p.fg3).child("$"))
            .child(div().flex_1().min_w_0().whitespace_normal().child(selText(`cmd${r.ix}`, r.command))),
        ),
      )
      .child(
        row()
          .gap(8)
          .px(14)
          .pt(12)
          .pb(14)
          .child(btn(`allow-${r.ix}`, t("chat.allow_once"), "primary", true, th).on_click(() => this.op("decide", { ix: r.ix, allow: true })))
          .child(btn(`deny-${r.ix}`, t("inbox.deny"), "secondary", true, th).on_click(() => this.op("decide", { ix: r.ix, allow: false })))
          .child(div().flex_1())
          .child(row().gap(6).child(kbd("Y", th)).child(kbd("N", th))),
      );
  }
}
