// The selected agent session: a 64 px header (avatar, title, one meta line;
// restart, hand off, chat look, computer use, Chat / Terminal, Changes,
// stop), then the session's body — the chat (find bar, the conversation,
// the sign-in notice, the composer, image annotation), the agent's
// terminal, or the code viewer (with the chat beside it once something was
// sent from it) — and the Changes panel beside it.
//
// Props are the model `AgentsView` builds (`agents/model.rs`); every click
// is an `op` it runs. Local state: which header or composer menu is open,
// the message a right-click landed on, the transcript's list position.
//
// Rust draws the natives (`agents/natives.rs`): the composer's text area
// with its keys (`ses_composer`), the chat's keyboard (`ses_keys`), the
// agent's terminal, the code viewer and the Changes panel (`ses_view`),
// selectable text (`sel_text`), diff lines, diagrams, the annotation canvas.

import { div } from "gpui-kit";
import { MessageScroller, MessageScrollerState } from "gpui-component";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, MEDIUM, SEMIBOLD, agentGlyph, avatar, btn, btnIcon, chip, col, crewGlyph, empty, enter, field, floatMenu, hit, ico, iconButton, menuLabel, menuRow, Menus, menuSep, modal, modalFooter, overWindow, probe, row, seg, segmented, shield, withTip } from "../lib/kit.js";
import { nums, selText } from "../lib/session.js";
import { Rows } from "../session/chat.js";
import { composer } from "../session/composer.js";

export default class Session extends Surface {
  setup(cx) {
    this.menus = new Menus();
    this.menuN = 0;
    /** The message a right-click landed on (set by the row, read by the list). */
    this.menuIx = null;
    /** The transcript: its list state, the rows it holds, for which run. */
    this.scroller = MessageScrollerState.new(0);
    this.shown = [];
    this.shownRun = null;
    this.pending = null;
    this.applied = { bottom: -1, scroll: -1 };
  }

  op(name, payload) {
    this.emit("op", { op: name, ...(payload ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const m = this.props();
    this.v = m.v;
    this.menuN = this.menus.seq;
    if (!m.run) return this.emptyState(m.empty ?? {}, th);
    const r = m.run;
    let main = this.main(cx, m.main, r, th);
    main = div().flex_1().h_full().min_w_0().flex().child(main);
    // Opening a session, or switching it to its chat or to code, fades the
    // new content in; the terminal appears at once.
    if (m.main.motion) main = enter(this, cx, main, m.main.motion, 0, 6, BASE);
    return probe(col().id("session").size_full(), `session-view-${r.id}`)
      .child(this.header(cx, r, th))
      .child(
        row()
          .flex_1()
          .min_h_0()
          .items_start()
          .child(div().flex_1().h_full().min_w_0().flex().child(main))
          .when(m.changes_open, (d) => d.child(Native.new("changes-panel-view", { kind: "ses_view", v: m.v, view: "changes" }))),
      );
  }

  // ---- header -------------------------------------------------------------

  header(cx, r, th) {
    const p = th.colors;
    const glyph = r.crew ? crewGlyph(r.crew, 20, "head") : agentGlyph(r.agent, 20, "head");
    const sep = () => div().size(3).rounded_full().bg(p.fg4).flex_none();
    const stateColor = { working: p.accent_text, waiting: p.st_wait_text, error: p.st_err }[r.status] ?? p.fg3;
    // The state and the branch come first (a long branch is cut with an
    // ellipsis, whole in its hover label); the agent, the access mode, the
    // time and "sleeping" follow as whole parts, each with its dot, and a
    // part with no room left drops out of sight (it wraps onto a hidden
    // line) instead of being clipped half-way at the edge.
    const unit = (el) => row().flex_none().gap(6).child(sep()).child(el);
    const part = (icon, text) => withTip(row().gap(4).child(ico(icon, 12, p.fg3)).child(div().child(text)), text);
    let lead = row().flex_shrink(1).min_w_0().gap(6).child(div().flex_none().font_weight(MEDIUM).text_color(stateColor).child(r.state));
    if (r.branch) lead = lead.child(sep()).child(withTip(row().gap(4).min_w(48).flex_shrink(1).child(ico("git-branch", 12, p.fg3)).child(div().min_w_0().truncate().child(r.branch)), r.branch));
    const tail = row()
      .flex_1()
      .min_w_0()
      .h(18)
      .flex_wrap()
      .gap_x(6)
      .overflow_hidden()
      .child(unit(withTip(div().max_w(180).truncate().child(r.agent_line), r.agent_line)))
      .child(unit(part("shield", r.access)))
      .child(unit(div().child(r.ago)))
      .when(r.sleeping, (d) => d.child(unit(part("moon-star", t("session.sleeping")))));
    const meta = row().gap(6).mt(1).text_size(12).line_height("18px").text_color(p.fg3).whitespace_nowrap().overflow_hidden().child(lead).child(tail);
    const title = r.renaming
      ? field(this, `rename-${r.id}`, {
          value: r.title,
          autofocus: true,
          select_all: true,
          look: "bare",
          text_size: 14,
          weight: 600,
          h: 20,
          onEnter: (text) => this.op("rename_save", { text }),
          onEscape: () => this.op("rename_cancel"),
          onBlur: () => this.op("rename_cancel"),
        })
      : withTip(hit("s-title").text_size(14).line_height("20px").font_weight(SEMIBOLD).text_color(p.fg).truncate().cursor_pointer().child(r.title), t("session.rename")).on_click(() => this.op("rename_start"));
    const segs = segmented(p)
      .child(seg("v-chat", t("session.chat"), r.view === "chat" && !r.code, th, "message-square").on_click(() => this.op("view", { chat: true })))
      .child(seg("v-term", t("session.terminal"), r.view === "terminal" && !r.code, th, "square-terminal").on_click(() => this.op("view", { chat: false })));
    const ch = r.changes;
    const changes = withTip(
      hit("changes-toggle")
        .h(24)
        .ml(8)
        .px(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(6)
        .rounded(6)
        .cursor_pointer()
        .when(ch.open, (d) => d.bg(p.active))
        .hover((s) => s.bg(p.hover))
        .child(ico("panel-right", 12, p.fg2))
        .when(ch.added + ch.removed > 0, (d) => d.child(nums(ch.added, ch.removed, th))),
      `${t("changes.title")} · Ctrl \\`,
    ).on_click(() => this.op("changes_toggle"));
    const computer = iconButton("s-computer-use", r.computer ? "monitor-check" : "monitor-off", t(r.computer ? "computer.allowed_tip" : "computer.allow_tip"), 28, 14, p)
      .when(r.computer, (d) => d.bg(p.accent_soft))
      .on_click(() => this.op("computer"));
    return row()
      .h(64)
      .flex_none()
      .pl(16)
      .pr(12)
      .gap(12)
      .border_b_1()
      .border_color(p.sheet_line)
      .child(avatar(glyph, 36, p, r.status))
      .child(col().min_w_0().flex_1().child(title).child(meta))
      .child(
        row()
          .flex_none()
          .gap(4)
          // Restart chip on an agent that exited.
          .when(r.restart, (d) => d.child(btnIcon("s-restart", "rotate-cw", t("session.restart"), "secondary", true, th).on_click(() => this.op("restart"))))
          .child(this.headerMenu(cx, r, "handoff", th))
          .child(this.headerMenu(cx, r, "look", th))
          .child(computer)
          .child(segs)
          .child(changes)
          .when(r.live, (d) => d.child(iconButton("s-stop", "square", t("agents.stop"), 28, 14, p).on_click(() => this.op("stop")))),
      );
  }

  /** The header's Hand off and chat look buttons with their menus. */
  headerMenu(cx, r, which, th) {
    const p = th.colors;
    const [id, icon, tip] = which === "handoff" ? ["s-handoff", "arrow-right-left", t("handoff.menu")] : ["s-look", "type", t("chat.look")];
    const button = iconButton(id, icon, tip, 28, 14, p).on_click((_e, cx) => this.menus.toggle(which, cx));
    if (!this.menus.is(which)) return button;
    const pick = (f) => (_e, cx) => {
      this.menus.close(cx);
      f();
    };
    let items;
    if (which === "handoff") {
      items = [
        menuLabel(t("handoff.hint"), p),
        ...r.handoff.map((k, i) => menuRow(`handoff-to-${i}`, null, k.label, th.colors, { selected: k.on, lead: agentGlyph(k.id, 14, `handoff-${k.id}`) }).on_click(pick(() => this.op("handoff", { agent: k.id })))),
      ];
    } else {
      const look = r.look;
      items = [
        menuLabel(t("chat.text_size"), p),
        row()
          .gap(6)
          .px(8)
          .py(4)
          .child(iconButton("look-smaller", "minus", t("chat.smaller"), 24, 12, p).on_click(() => this.op("look_size", { larger: false })))
          .child(div().w(40).text_center().text_size(12).text_color(p.fg2).child(`${Math.round(look.size)}px`))
          .child(iconButton("look-larger", "plus", t("chat.larger"), 24, 12, p).on_click(() => this.op("look_size", { larger: true }))),
        menuLabel(t("chat.width"), p),
        ...look.widths.map((w, i) => menuRow(`look-width-${i}`, null, w.label, th.colors, { selected: w.on }).on_click(() => this.op("look_width", { i }))),
        menuSep(p),
        menuRow("look-reset", null, t("chat.look_reset"), th.colors).on_click(() => this.op("look_reset")),
      ];
    }
    return col()
      .child(button)
      .child(floatMenu(this, cx, `head-${which}`, items, 220, th, (cx) => this.menus.dismiss(cx)));
  }

  // ---- body ---------------------------------------------------------------

  main(cx, mm, r, th) {
    const p = th.colors;
    switch (mm.kind) {
      case "code": {
        const code = Native.new("code-view", { kind: "ses_view", v: this.v, view: "code" });
        if (!mm.split) return div().size_full().flex().child(code);
        return row()
          .size_full()
          .child(div().h_full().min_w_0().flex_basis("60%").flex_grow(1).flex().child(code))
          .child(div().w(1).h_full().bg(p.sheet_line))
          .child(div().h_full().min_w_0().flex_basis("40%").flex_grow(1).flex().child(this.chatColumn(cx, mm.chat, r, th)));
      }
      case "terminal":
        return this.terminal(cx, mm, r, th);
      case "cli":
        return this.cli(cx, mm, r, th);
      default:
        return this.chatColumn(cx, mm, r, th);
    }
  }

  /** The Terminal view: the live terminal, or its log with the composer. */
  terminal(cx, mm, r, th) {
    const p = th.colors;
    let body;
    if (mm.term) body = div().flex_1().min_h_0().flex().child(Native.new("agent-terminal", { kind: "ses_view", v: this.v, view: "terminal", run: r.id }));
    else if (!mm.log || mm.log.length === 0) body = div().flex_1().child(empty("square-terminal", t("session.no_terminal"), "", p));
    else
      body = div()
        .id("run-log")
        .flex_1()
        .min_h_0()
        .overflow_y_scrollbar()
        .p(12)
        .font_family(th.fonts.mono)
        .text_size(12)
        .line_height("20px")
        .text_color(p.t_fg)
        .children(mm.log.map((l, i) => div().whitespace_nowrap().child(selText(`log${i}`, l))));
    const header = row()
      .h(32)
      .flex_none()
      .pl(12)
      .pr(8)
      .gap(8)
      .border_b_1()
      .border_color(p.card_line)
      .text_size(12)
      .text_color(p.fg3)
      .child(ico("chevron-right", 12, p.fg3))
      .child(withTip(div().min_w_0().truncate().child(mm.command), mm.command));
    const pane = div()
      .flex_1()
      .min_w_0()
      .h_full()
      .p(12)
      .bg(p.sheet)
      .child(col().size_full().rounded(10).bg(p.term_bg).border_1().border_color(p.card_line).overflow_hidden().child(header).child(body));
    if (!mm.composer) return pane;
    return col()
      .size_full()
      .min_w_0()
      .child(div().flex_1().min_h_0().flex().child(pane))
      .child(div().flex_none().pb(16).px(32).child(composer(this, cx, mm.composer, th)));
  }

  /** The chat while the agent needs its own screen: one line, its terminal. */
  cli(cx, mm, r, th) {
    const p = th.colors;
    const color = p[mm.color] ?? p.fg2;
    return col()
      .id("chat")
      .flex_1()
      .size_full()
      .min_w_0()
      .child(
        col()
          .flex_1()
          .min_h_0()
          .pt(16)
          .px(32)
          .gap(10)
          .child(
            row()
              .gap(8)
              .text_size(13)
              .font_weight(MEDIUM)
              .text_color(color)
              .child(ico("square-terminal", 14, color))
              .child(div().flex_1().min_w_0().whitespace_normal().child(mm.line))
              .when(!!mm.sign_in, (d) => d.child(btnIcon("chat-sign-in", "log-in", mm.sign_in, "primary", true, th).on_click(() => this.op("sign_in")))),
          )
          .child(
            hit("chat-terminal")
              .flex_1()
              .min_h(240)
              .rounded(10)
              .bg(p.term_bg)
              .border_1()
              .border_color(p.card_line)
              .overflow_hidden()
              .flex()
              .child(div().flex_1().min_h_0().flex().child(Native.new("cli-terminal", { kind: "ses_view", v: this.v, view: "terminal", run: r.id }))),
          ),
      )
      .child(div().flex_none().pt(12).pb(16).px(32).child(composer(this, cx, mm.composer, th)));
  }

  /** Keep the transcript's list in step with the rows (outside render). */
  syncRows(cx, mm) {
    const rows = mm.rows;
    const keys = rows.map((r) => r.k);
    const old = this.shown.map((r) => r.k);
    const same = this.shownRun === mm.run && keys.length === old.length && keys.every((k, i) => k === old[i]);
    if (same) this.shown = rows;
    const bottom = mm.bottom !== this.applied.bottom;
    const scroll = mm.scroll[0] !== this.applied.scroll;
    if (same && !bottom && !scroll) return;
    this.pending = mm;
    if (this.syncQueued) return;
    this.syncQueued = true;
    cx.timer.after(1, (cx) => {
      this.syncQueued = false;
      const next = this.pending;
      if (!next) return;
      const nk = next.rows.map((r) => r.k);
      const ok = this.shown.map((r) => r.k);
      if (this.shownRun !== next.run) {
        this.scroller.reset(nk.length);
      } else if (nk.length !== ok.length || nk.some((k, i) => k !== ok[i])) {
        let a = 0;
        while (a < nk.length && a < ok.length && nk[a] === ok[a]) a++;
        let b = 0;
        while (b < nk.length - a && b < ok.length - a && nk[nk.length - 1 - b] === ok[ok.length - 1 - b]) b++;
        this.scroller.splice({ start: a, end: ok.length - b }, nk.length - a - b);
      }
      this.shown = next.rows;
      this.shownRun = next.run;
      if (next.bottom !== this.applied.bottom) {
        this.applied.bottom = next.bottom;
        this.scroller.scroll_to_end();
      }
      if (next.scroll[0] !== this.applied.scroll) {
        this.applied.scroll = next.scroll[0];
        if (next.scroll[0] > 0) this.scroller.scroll_to_item(next.scroll[1]);
      }
      cx.notify();
    });
  }

  /** The chat: find bar, the conversation, sign-in notice, composer. */
  chatColumn(cx, mm, r, th) {
    const p = th.colors;
    const pad = mm.narrow ? 24 : 32;
    this.syncRows(cx, mm);
    const rows = new Rows(this, mm, th);
    const shown = this.shown;
    let conv;
    if (mm.subagent) {
      conv = this.subagent(mm, th, pad);
    } else {
      const list = MessageScroller.new(`conv-${this.v}`, this.scroller, (i) => rows.row(shown, i))
        .scrollbar(true)
        .jump_button(false)
        .size_full();
      conv = col()
        .id("conv")
        .flex_1()
        .min_h_0()
        .on_mouse_down("right", (e) => {
          const ix = this.menuIx;
          this.menuIx = null;
          this.op("menu", { x: e.position.x, y: e.position.y, ix });
        })
        .child(list);
    }
    const focusArea = Native.new("chat-focus", { kind: "ses_focus", v: this.v }).child(conv);
    let column = Native.new("chat-keys", { kind: "ses_keys", v: this.v })
      .when(!!mm.find, (d) => d.child(this.findBar(mm.find, th)))
      .child(focusArea)
      .when(!!mm.sign_in, (d) =>
        d.child(
          div()
            .flex_none()
            .px(pad)
            .child(
              row()
                .id("chat-sign-in-notice")
                .gap(10)
                .px(12)
                .py(8)
                .rounded(8)
                .bg(p.bg_sunk)
                .text_size(13)
                .child(ico("log-in", 14, p.fg3))
                .child(div().flex_1().min_w_0().whitespace_normal().text_color(p.fg2).child(mm.sign_in.text))
                .child(btnIcon("chat-sign-in", "log-in", mm.sign_in.button, "primary", true, th).on_click(() => this.op("sign_in"))),
            ),
        ),
      )
      .child(div().flex_none().pt(12).pb(16).px(pad).child(composer(this, cx, mm.composer, th)));
    if (mm.annotate) column = column.child(this.annotate(cx, mm.annotate, th));
    if (mm.menu) column = column.child(this.chatMenu(cx, mm.menu, th));
    return column;
  }

  /** Find in chat: the query, n of m, previous / next, close. */
  findBar(f, th) {
    const p = th.colors;
    return probe(row().id("find-bar"), "find-bar")
      .flex_none()
      .gap(6)
      .px(16)
      .py(6)
      .border_b_1()
      .border_color(p.sheet_line)
      .child(ico("search", 13, p.fg3))
      .child(
        div()
          .flex_1()
          .min_w_0()
          .child(
            field(this, "find", {
              value: f.value,
              placeholder: t("chat.find"),
              autofocus: true,
              focus: f.focus,
              look: "bare",
              h: 24,
              onChange: (text) => this.op("find_query", { text }),
              onEnter: (_text, _cx, ev) => this.op("find_step", { back: !!ev?.shift }),
              onEscape: () => this.op("find_close"),
            }),
          ),
      )
      .child(div().flex_none().text_size(12).text_color(p.fg3).child(f.label))
      .child(iconButton("find-prev", "chevron-up", t("chat.find_prev"), 24, 12, p).on_click(() => this.op("find_step", { back: true })))
      .child(iconButton("find-next", "chevron-down", t("chat.find_next"), 24, 12, p).on_click(() => this.op("find_step", { back: false })))
      .child(iconButton("find-close", "x", t("common.close"), 24, 12, p).on_click(() => this.op("find_close")));
  }

  /** A Claude subagent's conversation, shown in place of the chat. */
  subagent(mm, th, pad) {
    const p = th.colors;
    const s = mm.subagent;
    const head = row()
      .gap(8)
      .child(btnIcon("sub-back", "arrow-left", t("chat.back_to_chat"), "ghost", true, th).on_click(() => this.op("sub_back")))
      .child(withTip(div().flex_1().min_w_0().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(s.title), s.title));
    const turns = s.turns.map((turn, i) => {
      const el = div().text_size(13).line_height("22px").whitespace_normal().child(selText(`sub${i}`, turn.text));
      return turn.user ? div().px(12).py(8).rounded(10).bg(p.bubble).text_color(p.fg).child(el) : div().text_color(p.fg).child(el);
    });
    return div()
      .id("subagent")
      .flex_1()
      .min_h_0()
      .overflow_y_scrollbar()
      .pt(16)
      .px(pad)
      .child(
        col()
          .w_full()
          .when(mm.width !== null && mm.width !== undefined, (d) => d.max_w(mm.width))
          .mx_auto()
          .gap(12)
          .pb(16)
          .child(head)
          .children(turns),
      );
  }

  /** The conversation's right-click menu. */
  chatMenu(cx, mn, th) {
    const p = th.colors;
    const items = [];
    const lead = (icon) => ico(icon, 14, p.fg3);
    if (mn.text) {
      items.push(menuRow("chat-copy", null, t("chat.copy"), th.colors, { lead: lead("copy"), trail: div().text_size(11).text_color(p.fg3).child("Ctrl C") }).on_click(() => this.op("menu_copy")));
      items.push(menuRow("chat-add", null, t("chat.add_to_chat"), th.colors, { lead: lead("text-quote") }).on_click(() => this.op("menu_add")));
    }
    if (mn.msg) {
      items.push(menuRow("chat-reply", null, t("chat.reply_to_message"), th.colors, { lead: lead("reply") }).on_click(() => this.op("menu_reply")));
      items.push(menuRow("chat-copy-msg", null, t("chat.copy_message"), th.colors, { lead: lead("copy") }).on_click(() => this.op("menu_copy_msg")));
    }
    return floatMenu(this, cx, `chat-menu-${mn.x}-${mn.y}`, items, 200, th, () => this.op("menu_close"), { at: { x: mn.x, y: mn.y } });
  }

  /** Annotating an image: pins and boxes on it, a note each. */
  annotate(cx, a, th) {
    const p = th.colors;
    const tool = (id, boxed, icon, label) => {
      const on = a.boxed === boxed;
      return chip(id, label, icon, on, th.colors)
        .when(on, (d) => d.bg(p.active))
        .on_click(() => this.op("an_tool", { boxed }));
    };
    const notes = a.marks.map((mk, i) =>
      row()
        .gap(8)
        .child(div().size(20).flex_none().rounded_full().bg("#ff3b30ff").flex().items_center().justify_center().text_size(11).font_weight(700).text_color("#ffffffff").child(String(mk.n)))
        .child(
          div()
            .flex_1()
            .min_w_0()
            .child(
              field(this, `mark-${mk.id}`, {
                value: mk.note,
                autofocus: true,
                placeholder: t("chat.annotate_note", { n: mk.n }),
                onChange: (text) => this.op("an_note", { id: mk.id, text }),
                onEnter: () => this.op("an_done"),
                onEscape: () => this.op("an_close"),
              }),
            ),
        )
        .child(iconButton(`mark-remove-${i}`, "x", t("common.delete"), 24, 12, p).on_click(() => this.op("an_remove", { id: mk.id }))),
    );
    const head = row()
      .h(52)
      .flex_none()
      .pl(20)
      .pr(12)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(ico("pencil", 16, p.fg3))
      .child(div().flex_1().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("chat.annotate_title")))
      .child(iconButton("annotate-close", "x", t("common.close"), 28, 14, p).on_click(() => this.op("an_close")));
    const body = col()
      .id("annotate-body")
      .flex_1()
      .min_h_0()
      .overflow_y_scrollbar()
      .p(20)
      .gap(12)
      .child(
        row()
          .gap(6)
          .child(tool("tool-pin", false, "map-pin", t("chat.annotate_pin")))
          .child(tool("tool-box", true, "square-dashed", t("chat.annotate_box")))
          .child(withTip(div().flex_1().min_w_0().text_size(12).text_color(p.fg3).truncate().child(t("chat.annotate_hint")), t("chat.annotate_hint"))),
      )
      // The picture at most at its fitted size, smaller in a small window.
      .child(div().flex().justify_center().bg(p.bg_sunk).rounded(8).p(8).child(div().w_full().max_w(a.w).flex().justify_center().child(probe(div().w_full().flex().justify_center(), "annotate-canvas").child(Native.new("annotate-canvas", { kind: "annotate_canvas", v: this.v })))))
      .children(notes);
    const footer = modalFooter(
      div(),
      row()
        .gap(8)
        .child(btn("annotate-cancel", t("common.cancel"), "secondary", true, th).on_click(() => this.op("an_close")))
        .child(btn("annotate-done", t(a.saving ? "chat.annotate_saving" : "chat.annotate_done"), "primary", true, th).on_click(() => this.op("an_done"))),
      p,
    );
    // Over the whole window (not only the chat column, which can be
    // narrow beside Changes), fitting inside it.
    const box = modal(th).w(808).max_w_full().max_h(760).max_h_full().min_h_0().child(head).child(body).child(footer);
    return overWindow(this, cx, "annotate", box, th, { pad: 16 });
  }

  emptyState(e, th) {
    const p = th.colors;
    return col()
      .size_full()
      .items_center()
      .justify_center()
      .gap(12)
      .child(ico("message-square", 20, p.fg4))
      .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg2).child(t("agents.none")))
      .when(!!e.has_ws, (d) =>
        d.child(
          row()
            .gap(8)
            .child(btn("empty-session", t("session.new"), "secondary", false, th).on_click(() => this.op("new_session")))
            .child(btn("empty-new", t("task.new"), "primary", false, th).child(div().text_size(11).opacity(0.75).child("Ctrl N")).on_click(() => this.op("new_task"))),
        ),
      );
  }
}
