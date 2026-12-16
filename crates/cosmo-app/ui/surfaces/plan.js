// Project › Plan: Manifest → Intent → Requirements → Tasks, each on its own
// page, plus the optional design steps (architecture, database, API, UI,
// documents), also pages. A stepper at the top walks the pages; the Project
// column lists them under Plan.
//
// The Manifest page is a Rust view placed here (`plan-manifest`). The
// intent may come from a short interview (answered inline); requirements
// are edited in place. Traceability crosses the pages: an open requirement
// links to its tasks (the Tasks page marks them, with a banner), a selected
// task links to its requirements. A folder with code and no plan offers an
// analysis on the Intent page; asking for it opens a dialog that picks each
// project's diagrams and the screens and UX flows to make from the code.
// With several projects the Architecture page draws for one at a time.
// Tasks are ticked to run (never all at once): the bar over the list gives
// them to an agent or a crew and runs them. A one-shot job (intent,
// requirements, tasks, analysis, a step) whose default agent is not chosen,
// or cannot answer, asks which agent to use first.
//
// Props: see `places/plan.rs` (`Props`). Callbacks: see the `.on(...)` list
// there. Text fields send what is typed (`text`) and when they are left
// (`blur`); Rust keeps it.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, agentGlyph, btn, btnIcon, busy, checkBox, chip, code, col, crewGlyph, dialog, dot, field, hit, ico, iconButton, menuLabel, menuRow, menuSep, muted, probe, row, sectionLabel, seg, segmented, segs, setField, statusDot, withTip } from "../lib/kit.js";
import { badge, grid, marker, pick, select, toggleMenu, view, viewMenu } from "../lib/places.js";

export default class Plan extends Surface {
  setup(cx) {
    this.menu = null;
    this.focus = cx.focus_handle();
    this.focusAgent = cx.focus_handle();
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.stepper) return div();

    const header = row()
      .h(48)
      .flex_none()
      .pl(16)
      .pr(12)
      .gap(8)
      .border_b_1()
      .border_color(p.sheet_line)
      // The steps scroll sideways in a narrow page, centred in the header.
      .child(div().id("plan-stepper").flex_1().min_w_0().h_full().flex().items_center().overflow_x_scrollbar().child(this.stepper(s, th, cx)))
      .when(!!s.busy, (d) => d.child(div().flex_none().max_w(360).child(busy(s.busy, p))))
      .when(!s.busy, (d) => d.child(this.platform(s, th)))
      .child(this.more(s, th, cx));
    let body;
    if (s.page === "Manifest") body = probe(div().id("plan-manifest").flex_1().min_h_0().flex().flex_col(), "plan-manifest").child(view("plan-manifest"));
    else if (s.page === "Intent") body = this.intentPage(s, th);
    else if (s.page === "Requirements") body = this.reqsPage(s, th);
    else if (s.page === "Tasks") body = this.tasksPage(s, th, cx);
    else body = this.stepPage(s, th, cx);
    return col()
      .size_full()
      .child(header)
      .child(body)
      .when(!!s.analysis, (d) => d.child(this.analysisDialog(s.analysis, th, cx)))
      .when(!!s.agent_ask, (d) => d.child(this.agentDialog(s.agent_ask, th, cx)));
  }

  /** Which agent a waiting one-shot job runs on (it becomes the default agent). */
  agentDialog(a, th, cx) {
    const p = th.colors;
    const close = () => this.emit("agent_close");
    const options = a.options.map((o) =>
      hit(`ag-pick-${o.id}`)
        .h(40)
        .px(10)
        .flex()
        .flex_row()
        .items_center()
        .gap(10)
        .rounded(8)
        .border_1()
        .border_color(p.line)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(agentGlyph(o.id, 18, `ag-pick-${o.id}`))
        .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(o.label))
        .on_click(() => this.emit("pick_agent", { id: o.id })),
    );
    const body = col()
      .px(20)
      .py(16)
      .gap(12)
      .child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(a.body))
      .child(a.none ? muted(t("plan.agent_none"), p) : col().gap(6).children(options))
      .child(muted(t("plan.agent_hint"), p));
    const footer = row().gap(8).child(div().flex_1()).child(btn("ag-cancel", t("common.cancel"), "secondary", false, th).on_click(close));
    return dialog(this, cx, "agent-ask", { n: a.n, title: t("plan.agent_title"), icon: "bot", body, footer, width: 460, focus: this.focusAgent, onClose: close, closeId: "agent-ask-close" }, th);
  }

  /** The platform the Manifest fixed; none picked: a call to pick one. */
  platform(s, th) {
    const p = th.colors;
    const pf = s.platform;
    const c = pf.none
      ? chip("plan-platform", t("plan.pick_platform"), "circle-alert", true, p, p.st_wait)
      : chip("plan-platform", t("plan.platform", { platform: pf.label }), "monitor-smartphone", true, p);
    return withTip(c, t("plan.platform_hint")).on_click(() => this.emit("view", { view: "Manifest" }));
  }

  // ---- header -------------------------------------------------------------

  stepper(s, th, cx) {
    const p = th.colors;
    let r = row().gap(4).flex_none();
    s.stepper.forEach((st, i) => {
      if (i > 0) r = r.child(div().px(4).child(ico("chevron-right", 12, p.fg4)));
      if (st.is_tasks) {
        // "+" between the design steps and Tasks adds an optional step.
        let add = col().child(iconButton("add-step", "plus", t("plan.add_step"), 24, 14, p).on_click((_e, cx) => toggleMenu(this, "steps", cx)));
        if (this.menu === "steps") {
          const items = [menuLabel(t("plan.optional_steps"), p)].concat(
            s.steps_menu.map((m) => menuRow(`sm-${m.key}`, m.icon, m.label, th.colors, { selected: m.on }).on_click(pick(this, () => this.emit("step_enabled", { step: m.key, on: !m.on })))),
          );
          add = add.child(viewMenu(this, cx, "steps", items, 240, th));
        }
        r = r.child(add).child(div().px(4).child(ico("chevron-right", 12, p.fg4)));
      }
      let mark;
      if (st.done && !st.active && !st.is_tasks) mark = div().size(18).rounded_full().bg(p.accent).flex().items_center().justify_center().child(ico("check", 11, p.accent_fg));
      else if (st.icon) mark = div().size(18).flex().items_center().justify_center().child(ico(st.icon, 13, st.active ? p.accent_text : p.fg3));
      else
        mark = div()
          .size(18)
          .rounded_full()
          .bg(st.active ? p.seg_on : p.bg_sunk)
          .border_1()
          .border_color(p.line_strong)
          .flex()
          .items_center()
          .justify_center()
          .text_size(11)
          .font_weight(SEMIBOLD)
          .text_color(p.fg2)
          .child(st.num);
      let item = hit(`step-${st.view}`)
        .h(28)
        .px(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .rounded(6)
        .cursor_pointer()
        .when(st.active, (d) => d.bg(p.active))
        .when(!st.active, (d) => d.hover((x) => x.bg(p.hover)))
        .text_size(13)
        .font_weight(MEDIUM)
        .text_color(st.active ? p.fg : p.fg2)
        .whitespace_nowrap()
        .child(mark)
        .child(st.label)
        .when(st.stale, (d) => d.child(withTip(div().child(dot(p.st_wait, 6)), t("plan.sources_changed"))))
        .on_click(() => this.emit("view", { view: st.view }));
      if (st.removable) {
        // Optional steps can be removed; Manifest, Intent, Requirements and Tasks cannot.
        const x = iconButton(`rm-step-${st.removable}`, "x", t("plan.remove_step"), 16, 11, p).on_click((_e, cx) => {
          cx.stop_propagation();
          this.emit("remove_step", { step: st.removable });
        });
        item = item
          .group(`plan-step-${i}`)
          .pr(4)
          .child(st.active ? x : div().invisible().group_hover(`plan-step-${i}`, (d) => d.visible()).child(x));
      }
      r = r.child(item);
    });
    return r;
  }

  more(s, th, cx) {
    const p = th.colors;
    let c = col().child(iconButton("plan-more", "ellipsis", t("common.more"), 28, 14, p).on_click((_e, cx) => toggleMenu(this, "more", cx)));
    if (this.menu === "more") {
      const item = (id, icon, label, ev) => menuRow(id, icon, label, th.colors).on_click(pick(this, () => this.emit(ev)));
      const items = [item("pm-ask", "message-circle-question-mark", t("plan.ask_questions"), "ask"), item("pm-derive", "sparkles", t("plan.derive"), "derive"), item("pm-gen", "list-checks", t("flow.generate_tasks"), "generate")];
      if (!s.intent.offer) items.push(menuSep(p), item("pm-analyse", "scan-search", t("plan.analyse"), "offer"));
      c = c.child(viewMenu(this, cx, "more", items, 240, th));
    }
    return c;
  }

  // ---- the flow's pages ------------------------------------------------------

  /**
   * A page of the flow: a title row with its count and actions, the body
   * (scrolls, at most 820 px wide, centred) and the way on at the foot.
   */
  pageFrame(key, title, n, actions, body, s, th) {
    const p = th.colors;
    const foot = this.foot(key, s, th);
    return probe(col().flex_1().min_h_0().w_full(), `page-${key}`)
      .child(
        row()
          .h(44)
          .flex_none()
          .pl(20)
          .pr(12)
          .gap(8)
          .child(div().flex_shrink(1).min_w(40).truncate().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(title))
          .when(n !== null, (d) => d.child(div().flex_none().text_size(13).text_color(p.fg3).child(String(n))))
          .child(div().flex_1())
          .child(row().flex_shrink(1).min_w_0().gap(4).children(actions)),
      )
      .child(div().flex_1().min_h_0().child(div().id(`${key}-scroll`).size_full().overflow_y_scrollbar().child(col().max_w(820).w_full().mx_auto().child(body))))
      .when(!!foot, (d) => d.child(foot));
  }

  /** The way on at a page's foot: make what is missing, or go to the next page. */
  foot(key, s, th) {
    const next = s.next;
    if (!next) return null;
    const p = th.colors;
    const go = btnIcon(`${key}-next`, next.icon, next.label, next.primary ? "primary" : "secondary", false, th).on_click(() => this.emit("next"));
    // On the left: the app's notices come up at the bottom right.
    return row().flex_none().px(20).py(12).border_t_1().border_color(p.sheet_line).when(!s.busy || !next.primary, (d) => d.child(go));
  }

  updateChip(id, ev, p) {
    const c = chip(id, "", "refresh-cw", true, p).flex_shrink(1).min_w_0().child(div().min_w_0().truncate().child(t("plan.update")));
    return withTip(c, t("plan.update_hint")).on_click(() => this.emit(ev));
  }

  intentPage(s, th) {
    return this.pageFrame("intent", t("flow.step_intent"), null, [], this.intent(s, th), s, th);
  }

  reqsPage(s, th) {
    const p = th.colors;
    const actions = [];
    if (!s.busy && s.reqs.update) actions.push(this.updateChip("reqs-update", "derive", p));
    if (!s.busy && s.reqs.rows.length > 0) actions.push(btnIcon("regen", "sparkles", t("plan.regenerate"), "ghost", true, th).on_click(() => this.emit("derive")));
    actions.push(iconButton("req-add", "plus", t("flow.add_req"), 24, 14, p).on_click(() => this.emit("adding", { on: true })));
    return this.pageFrame("reqs", t("flow.step_reqs"), s.reqs.rows.length, actions, this.reqs(s, th), s, th);
  }

  tasksPage(s, th, cx) {
    const p = th.colors;
    const actions = [];
    if (!s.busy && s.tasks.update) actions.push(this.updateChip("tasks-update", "generate", p));
    if (s.assign.n > 0) actions.push(...this.assignActions(s.assign, th, cx));
    else if (!s.busy && s.tasks.count > 0) actions.push(btnIcon("regen", "sparkles", t("plan.regenerate"), "ghost", true, th).on_click(() => this.emit("generate")));
    return this.pageFrame("tasks", t("flow.step_tasks"), s.tasks.count, actions, this.tasks(s, th, cx), s, th);
  }

  /** A task's Run: who does it, as for ticked tasks (an agent or a crew), then it starts. */
  runWith(r, key, a, th, cx) {
    const p = th.colors;
    let c = col().child(
      btnIcon(`run-task-${r.i}`, "play", t("tasks.run"), "secondary", true, th).on_click((_e, cx) => {
        cx.stop_propagation();
        toggleMenu(this, key, cx);
      }),
    );
    if (this.menu === key) {
      const entry = (id, it) =>
        menuRow(id, null, it.label, p, { lead: it.crew ? crewGlyph(it.crew, 14, id) : it.agent ? agentGlyph(it.agent, 14, id) : null }).on_click(pick(this, () => this.emit("run_task", { id: r.id, key: it.key })));
      const rows = [menuLabel(t("plan.assign_agents"), p)].concat(a.agents.map((it, i) => entry(`rw-a-${i}`, it)));
      if (a.crews.length > 0) rows.push(menuSep(p), menuLabel(t("plan.assign_crews"), p), ...a.crews.map((it, i) => entry(`rw-c-${i}`, it)));
      c = c.child(viewMenu(this, cx, key, rows, 240, th));
    }
    return c;
  }

  /** In the title row while tasks are ticked (the list does not move): give them to an agent or a crew, run them. */
  assignActions(a, th, cx) {
    const p = th.colors;
    const entry = (id, it, icon) =>
      menuRow(id, icon, it.label, p, { lead: it.crew ? crewGlyph(it.crew, 14, id) : it.agent ? agentGlyph(it.agent, 14, id) : null }).on_click(pick(this, () => this.emit("assign", { key: it.key })));
    const items = () => {
      const rows = [menuLabel(t("plan.assign_agents"), p)].concat(a.agents.map((it, i) => entry(`as-a-${i}`, it, null)));
      if (a.crews.length > 0) rows.push(menuSep(p), menuLabel(t("plan.assign_crews"), p), ...a.crews.map((it, i) => entry(`as-c-${i}`, it, null)));
      return rows;
    };
    return [
      div().flex_shrink(1).min_w_0().truncate().pr(4).text_size(13).text_color(p.fg2).child(t("plan.n_checked", { n: a.n })),
      div().w(180).flex_none().child(select(this, cx, "assign", t("plan.assign"), ico("user-round-plus", 13, p.fg3), 240, th, items)),
      btnIcon("run-checked", "play", t("plan.run_checked", { n: a.n }), "primary", true, th).flex_none().ml(8).on_click(() => this.emit("run_checked")),
      iconButton("uncheck-all", "x", t("plan.clear_checked"), 24, 13, p).on_click(() => this.emit("uncheck_all")),
    ];
  }

  intent(s, th) {
    const p = th.colors;
    const it = s.intent;
    let body = col().pb(16);
    if (it.offer && !it.interviewing) body = body.child(this.analysis(it, th));
    if (it.interviewing) {
      let qs = col().px(20).gap(14).child(div().text_size(12).line_height("20px").text_color(p.fg3).child(it.idea));
      it.questions.forEach((q, i) => {
        qs = qs.child(
          col()
            .id(`q-${i}`)
            .gap(6)
            .child(div().text_size(13).line_height("20px").text_color(p.fg).font_weight(MEDIUM).child(q.question))
            .child(
              field(this, `ans-${it.n}-${i}`, {
                value: q.answer,
                placeholder: q.hint,
                onChange: (text) => this.emit("answer", { i, text }),
                onBlur: () => this.emit("answers_blur"),
              }),
            ),
        );
      });
      qs = qs.child(
        row()
          .gap(8)
          .pt(4)
          .child(btnIcon("write-intent", "sparkles", t("plan.write_intent"), "primary", true, th).on_click(() => this.emit("write_intent")))
          .child(btn("skip-int", t("plan.skip_questions"), "ghost", true, th).on_click(() => this.emit("skip_interview"))),
      );
      body = body.child(qs);
    } else {
      body = body.child(
        div()
          .px(12)
          .child(
            field(this, "intent", {
              id: "intent-text",
              value: it.text,
              rev: it.rev,
              placeholder: t("flow.intent_placeholder"),
              multiline: true,
              rows: 6,
              max_rows: 40,
              look: "bare",
              text_size: 14,
              line_height: 22,
              onChange: (text) => this.emit("text", { which: "intent", text }),
              onFocus: () => this.emit("intent_focus", { on: true }),
              onBlur: () => this.emit("intent_focus", { on: false }),
            }),
          ),
      );
      if (!s.busy) {
        // A narrow column cuts the button's label (the whole one in a tooltip).
        const label = t(it.has_intent ? "plan.refine" : "plan.ask_questions");
        const ask = btnIcon("ask-q", "message-circle-question-mark", div().min_w_0().truncate().child(label), it.has_intent ? "ghost" : "secondary", true, th)
          .flex_shrink(1)
          .min_w_0()
          .on_click(() => this.emit("ask"));
        body = body.child(row().px(20).pt(8).gap(8).child(withTip(ask, label.length > 16 ? label : "")));
      }
    }
    return div().id("intent").child(body);
  }

  analysis(it, th) {
    const p = th.colors;
    return div()
      .mx(12)
      .mb(12)
      .p(14)
      .rounded(8)
      .border_1()
      .border_color(p.line)
      .bg(p.bg_sunk)
      .child(
        col()
          .gap(8)
          .child(row().gap(8).child(ico("scan-search", 14, p.accent_text)).child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("plan.analyse_title"))))
          .child(muted(t("plan.analyse_hint"), p))
          .child(
            row()
              .gap(8)
              .pt(2)
              .child(btn("analyse", t("plan.analyse_open"), "primary", true, th).on_click(() => this.emit("offer")))
              .child(btn("not-now", t("plan.not_now"), "ghost", true, th).on_click(() => this.emit("not_now"))),
          ),
      );
  }

  /**
   * "Analyse this project": which diagrams to draw from the code, for the
   * workspace and for each of its projects, and which UI parts to make.
   */
  analysisDialog(a, th, cx) {
    const p = th.colors;
    const close = () => this.emit("an_close");
    const opt = (id, o, ev, args) =>
      hit(id)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .py(4)
        .px(6)
        .rounded(6)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .text_size(12)
        .text_color(o.on ? p.fg : p.fg2)
        .child(checkBox(o.on, th))
        .child(div().flex_1().min_w_0().truncate().child(o.label))
        .when(o.rec, (d) => d.child(div().flex_none().text_size(11).text_color(p.fg4).child(t("plan.an_rec"))))
        .on_click(() => this.emit(ev, args));
    const scope = (sc) => {
      const id = sc.key || "workspace";
      const more = sc.hidden > 0 || sc.all ? chip(`an-all-${id}`, sc.all ? t("plan.an_fewer") : t("plan.an_more", { n: sc.hidden }), sc.all ? "chevron-up" : "chevron-down", true, p).on_click(() => this.emit("an_all", { scope: sc.key })) : null;
      return col()
        .gap(6)
        .child(
          row()
            .gap(8)
            .child(div().flex_shrink(1).min_w_0().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(sc.label))
            .child(div().flex_none().text_size(12).text_color(p.fg3).child(sc.type_label))
            .child(div().flex_1())
            .when(!!more, (d) => d.child(more)),
        )
        .child(grid(2, 2, sc.options.map((o) => opt(`an-${id}-${o.id}`, o, "an_pick", { scope: sc.key, id: o.id }))));
    };
    const body = col()
      .px(20)
      .py(16)
      .gap(20)
      .child(muted(t("plan.an_hint"), p))
      .child(col().gap(16).child(sectionLabel(t("plan.an_diagrams"), p)).children(a.scopes.map(scope)))
      .child(col().gap(6).child(sectionLabel(t("plan.an_ui"), p)).child(grid(2, 2, a.ui.map((o) => opt(`an-ui-${o.id}`, o, "an_ui", { id: o.id })))));
    const footer = row()
      .gap(8)
      .child(div().text_size(12).text_color(p.fg3).child(a.summary))
      .child(div().w(16))
      .child(btn("an-cancel", t("common.cancel"), "secondary", false, th).on_click(close))
      .child(
        btnIcon("an-go", "scan-search", t("plan.an_go"), "primary", false, th)
          .when(!a.idle, (d) => d.opacity(0.5))
          .on_click(() => {
            if (a.idle) this.emit("analyse");
          }),
      );
    return dialog(this, cx, "analysis", { n: a.n, title: t("plan.analyse_title"), icon: "scan-search", body, footer, width: 680, focus: this.focus, onClose: close, closeId: "an-close" }, th);
  }

  reqs(s, th) {
    const p = th.colors;
    const rq = s.reqs;
    if (rq.rows.length === 0 && !rq.adding) {
      return col()
        .w_full()
        .items_center()
        .pt(48)
        .px(24)
        .gap(12)
        .child(div().text_size(13).text_color(p.fg3).text_center().child(t("flow.no_reqs")))
        .child(btn("derive", t("plan.derive"), "primary", false, th).on_click(() => this.emit("derive")));
    }
    let list = col().px(8).pb(12).gap(2);
    rq.rows.forEach((r, i) => {
      const head = row()
        .items_start()
        .gap(12)
        .child(div().w(52).flex_none().child(badge(r.priority, r.level, p)))
        .when(!r.open, (d) =>
          d
            .child(div().flex_1().min_w_0().text_size(13).line_height("20px").text_color(r.wont ? p.fg3 : p.fg).whitespace_normal().child(r.text))
            .when(r.uncovered, (x) => x.child(withTip(div().id(`unc-${i}`).pt(7).child(dot(p.st_wait, 6)), t("flow.no_task")))),
        )
        .when(r.open, (d) => d.child(div().flex_1().text_size(12).text_color(p.fg3).pt(2).child(r.kind)));
      list = list.child(
        div()
          .id(`req-${i}`)
          .px(12)
          .py(8)
          .rounded(8)
          .cursor_pointer()
          .when(r.sel, (d) => d.bg(p.sel))
          .when(!r.sel, (d) => d.hover((x) => x.bg(p.hover)))
          .child(hit(`req-head-${i}`).child(head).on_click(() => this.emit("select_req", { id: r.open ? null : r.id })))
          .when(r.open && !!rq.editor, (d) => d.child(this.reqEditor(rq, th))),
      );
    });
    if (rq.adding) {
      list = list.child(
        div()
          .px(4)
          .pt(4)
          .child(
            field(this, `new-req-${rq.adding_n}`, {
              placeholder: t("flow.add_req"),
              autofocus: true,
              // Added: the box empties for the next one (another Enter would add it twice).
              onEnter: (text, cx) => {
                if (!text.trim()) return;
                this.emit("add_req", { text });
                setField(this, cx, `new-req-${rq.adding_n}`, "");
              },
              onBlur: () => this.emit("adding", { on: false }),
              onEscape: () => this.emit("adding", { on: false }),
            }),
          ),
      );
    }
    return div().id("reqs").child(list);
  }

  reqEditor(rq, th) {
    const p = th.colors;
    const e = rq.editor;
    let kinds = segmented(p);
    rq.kinds.forEach((k, i) => {
      kinds = kinds.child(seg(`k-${k.key}`, k.label, e.kind === i, th).on_click(() => this.emit("req_kind", { id: e.id, i })));
    });
    let prios = segmented(p);
    rq.prios.forEach((k, i) => {
      prios = prios.child(seg(`p-${k.key}`, k.label, e.priority === i, th).on_click(() => this.emit("req_priority", { id: e.id, i })));
    });
    const fieldFor = (which, value, ph, size, lh, color) =>
      div()
        .text_color(color)
        .child(
          field(this, `rq-${which}-${e.n}`, {
            value,
            placeholder: ph,
            multiline: true,
            rows: 2,
            max_rows: 12,
            look: "bare",
            text_size: size,
            line_height: lh,
            onChange: (text) => this.emit("text", { which, text }),
            onBlur: () => this.emit("req_blur"),
          }),
        );
    return col()
      .gap(10)
      .pt(4)
      .child(fieldFor("req_text", e.text, t("flow.req_text_placeholder"), 13, 20, p.fg))
      .child(sectionLabel(t("flow.acceptance"), p))
      .child(fieldFor("req_acc", e.acceptance, t("flow.acceptance_placeholder"), 12.5, 19, p.fg2))
      .child(div().w_full().overflow_x_hidden().child(kinds))
      .child(div().w_full().overflow_x_hidden().child(prios))
      .child(
        row()
          .gap(8)
          .child(code(e.id, th))
          // Its tasks are on the Tasks page: the link goes there and marks them.
          .child(
            e.linked > 0
              ? withTip(chip("show-tasks", t("flow.linked_tasks", { n: e.linked }), "link-2", false, p, p.accent_text), t("plan.show_tasks")).on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.emit("show_tasks", { id: e.id });
                })
              : muted(t("flow.linked_tasks", { n: e.linked }), p),
          )
          .child(div().flex_1())
          .child(
            iconButton("del-req", "trash", t("common.delete"), 24, 13, p).on_click((_e, cx) => {
              cx.stop_propagation();
              this.emit("delete_req", { id: e.id });
            }),
          ),
      );
  }

  tasks(s, th, cx) {
    const p = th.colors;
    const tk = s.tasks;
    if (tk.count === 0) {
      return col()
        .w_full()
        .items_center()
        .pt(48)
        .gap(12)
        .child(div().text_size(13).text_color(p.fg3).child(t("tasks.empty")))
        .when(s.reqs.rows.length > 0, (d) => d.child(btn("gen", t("flow.generate_tasks"), "primary", false, th).on_click(() => this.emit("generate"))));
    }
    let list = col().pl(16).pr(12).pb(12);
    if (s.filter) list = list.child(this.filterBanner(s.filter, th));
    if (tk.uncovered > 0) {
      list = list.child(
        row()
          .px(12)
          .pb(6)
          .gap(8)
          .child(dot(p.st_wait, 6))
          .child(muted(t("flow.uncovered", { n: tk.uncovered }), p))
          .when(!s.busy, (d) => d.child(btn("cover", t("flow.cover"), "ghost", true, th).on_click(() => this.emit("generate")))),
      );
    }
    for (const g of tk.groups) {
      list = list.child(div().px(12).pt(8).pb(4).child(sectionLabel(g.label, p)));
      for (const r of g.rows) list = list.child(this.taskRow(r, th, s.assign, cx));
    }
    return div().id("tasks").child(list);
  }

  /** The requirement whose tasks are marked (from its link), with a way back and out. */
  filterBanner(f, th) {
    const p = th.colors;
    return row()
      .id("req-filter")
      .mx(12)
      .mb(8)
      .px(12)
      .py(8)
      .gap(10)
      .rounded(8)
      .bg(p.bg_sunk)
      .child(ico("link-2", 13, p.accent_text))
      .child(chip("filter-req", f.id, null, true, p).on_click(() => this.emit("show_req", { id: f.id })))
      .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg2).child(t("plan.marked_tasks", { n: f.n, text: f.text })))
      .child(iconButton("clear-filter", "x", t("plan.clear_marks"), 22, 12, p).on_click(() => this.emit("clear_filter")));
  }

  taskRow(r, th, assign, cx) {
    const p = th.colors;
    const row_ = this.taskLine(r, th, assign, cx);
    if (!r.sel || r.reqs.length === 0) return row_;
    // A selected task links to its requirements on their page.
    const links = r.reqs.map((id, k) => withTip(chip(`task-req-${k}`, id, "link-2", true, p), t("plan.show_req")).on_click(() => this.emit("show_req", { id })));
    return col()
      .child(row_)
      .child(row().pl(40).pr(12).pt(4).pb(8).gap(6).flex_wrap().child(div().text_size(12).text_color(p.fg3).child(t("plan.traces_to"))).children(links));
  }

  taskLine(r, th, assign, cx) {
    const p = th.colors;
    const group = `task-${r.i}`;
    const runMenu = `run-${r.id}`;
    return hit(`task-${r.i}`)
      .h(40)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .relative()
      .cursor_pointer()
      .group(group)
      .when(r.sel, (d) => d.bg(p.sel))
      .when(!r.sel, (d) => d.hover((x) => x.bg(p.hover)))
      .when(r.linked, (d) => d.child(marker(`linked-${r.i}`, p)))
      .child(
        r.ready
          ? withTip(
              hit(`check-${r.i}`)
                .flex_none()
                .cursor_pointer()
                .child(checkBox(r.checked, th))
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.emit("check_task", { id: r.id });
                }),
              t("plan.check_task"),
            )
          : div().w(16).flex_none(),
      )
      .child(statusDot(r.status, p))
      .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(r.done ? p.fg2 : p.fg).child(r.title))
      .when(!!r.branch, (d) => d.child(div().flex_none().max_w(160).truncate().text_size(12).text_color(p.fg3).child(r.branch)))
      .when(r.ready, (d) =>
        d.child(
          div()
            .flex_none()
            // Shown on hover over the row's end, it takes no room from the
            // title meanwhile (a narrow column).
            // (and while its menu is open).
            .when(!r.sel, (x) => x.absolute().right(12).when(this.menu !== runMenu, (y) => y.invisible().group_hover(group, (z) => z.visible())))
            .child(this.runWith(r, runMenu, assign, th, cx)),
        ),
      )
      // A task in progress whose agent stopped starts again here.
      .when(r.restart, (d) =>
        d.child(
          btnIcon(`restart-task-${r.i}`, "rotate-cw", t("plan.restart_task"), "secondary", true, th)
            .flex_none()
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.emit("restart_task", { id: r.id });
            }),
        ),
      )
      .when(!!r.run && !r.ready, (d) =>
        d.child(
          iconButton(`open-run-${r.i}`, "external-link", t("plan.open_session"), 24, 13, p)
            .flex_none()
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.emit("open_run", { id: r.run });
            }),
        ),
      )
      .when(!!r.crew, (d) =>
        d.child(
          row()
            .flex_none()
            .gap(4)
            .child(ico("users", 13, p.fg3))
            .child(div().max_w(120).truncate().text_size(12).text_color(p.fg3).child(r.crew)),
        ),
      )
      .when(!r.crew && !!r.agent, (d) => d.child(agentGlyph(r.agent, 16)))
      .on_click(() => this.emit("select_task", { id: r.id }));
  }

  // ---- a design step --------------------------------------------------------

  stepPage(s, th, cx) {
    const st = s.step;
    const p = th.colors;
    const header = row()
      .gap(10)
      .items_start()
      .child(
        col()
          .flex_1()
          .min_w_0()
          .gap(4)
          .child(row().gap(8).child(ico(st.icon, 16, p.accent_text)).child(div().text_size(16).font_weight(SEMIBOLD).text_color(p.fg).child(st.title)))
          .child(muted(st.desc, p)),
      )
      .when(st.idle, (d) => d.child(btnIcon("run-step", st.fresh === "new" ? "play" : "refresh-cw", st.run_label, "primary", false, th).on_click(() => this.emit("run_step", { step: st.key }))));
    let body = col().max_w(880).w_full().mx_auto().p(24).gap(16).child(header);
    if (st.projects) {
      // Several projects: each draws its own diagrams.
      const items = st.projects.map((c) => ({ id: `arch-${c.key || "workspace"}`, label: c.label, on: c.on, key: c.key }));
      body = body.child(row().gap(10).items_start().child(div().pt(4).flex_none().text_size(12).text_color(p.fg2).child(t("plan.project"))).child(div().flex_1().min_w_0().child(segs(items, th, (it) => this.emit("arch_scope", { key: it.key })))));
    }
    if (st.ptype) {
      const pt = st.ptype;
      const picker = select(this, cx, "ptype", pt.label, null, 220, th, () => pt.options.map((o) => menuRow(`pt-${o.key}`, null, o.label, th.colors, { selected: o.on }).on_click(pick(this, () => this.emit("project_type", { key: o.key })))));
      body = body.child(row().gap(10).flex_wrap().child(div().text_size(12).text_color(p.fg2).child(t("plan.project_type"))).child(div().w(220).child(picker)).child(muted(t("plan.project_type_hint"), p)));
    }
    let groups = col().gap(16);
    for (const g of st.groups) {
      const cards = g.options.map((o) =>
        hit(`opt-${o.id}`)
          .p(12)
          .rounded(8)
          .border_1()
          .border_color(o.on ? p.line_strong : p.line)
          .when(o.on, (d) => d.bg(p.card))
          .cursor_pointer()
          .hover((d) => d.bg(p.hover))
          .child(
            row()
              .items_start()
              .gap(10)
              .child(div().pt(1).child(checkBox(o.on, th)))
              .child(
                col()
                  .flex_1()
                  .min_w_0()
                  .gap(2)
                  .child(div().text_size(13).font_weight(MEDIUM).text_color(o.unusual ? p.fg2 : p.fg).child(o.label))
                  .child(div().text_size(12).line_height("18px").text_color(p.fg3).child(o.desc)),
              )
              .when(o.output, (d) =>
                d.child(
                  chip(`open-${o.id}`, t("plan.open"), "external-link", false, p).on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.emit("open_output", { id: o.id });
                  }),
                ),
              ),
          )
          .on_click(() => this.emit("pick", { step: st.key, id: o.id })),
      );
      groups = groups.child(col().gap(8).child(sectionLabel(g.label, p)).child(grid(2, 8, cards)));
    }
    const footer = row()
      .gap(8)
      .child(dot(st.fresh === "update" ? p.st_wait : st.fresh === "up_to_date" ? p.st_done : p.st_idle, 6))
      .child(muted(st.status, p))
      .when(st.no_reqs, (d) => d.child(muted(t("plan.step_needs_reqs"), p)));
    body = body.child(groups).child(footer);
    const foot = this.foot("step", s, th);
    return col()
      .flex_1()
      .min_h_0()
      .child(div().id("step-page").flex_1().min_h_0().overflow_y_scrollbar().child(body))
      .when(!!foot, (d) => d.child(foot));
  }
}
