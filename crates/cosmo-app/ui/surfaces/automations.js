// Agents › Automations: the scheduled automations on the left (search, this
// workspace or all), the selected one on the right (overview, Run now,
// Edit, Delete, the Enabled switch, its runs with Rerun and Open session).
// New and Edit open the editor dialog, which can start from a template.
// With none yet: the templates to start from.
//
// Props: see `places/automations.rs` (`Props`). Callbacks: see the
// `.on(...)` list there; editor fields send input({ field, text }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, agentGlyph, btn, btnIcon, card, col, cutText, dialog, empty, field, hit, ico, iconButton, labeled, menuRow, muted, row, sectionLabel, seg, segmented, tag, toggle, toggleRow } from "../lib/kit.js";
import { focusAnchor, pick, select, selectable } from "../lib/places.js";

export default class Automations extends Surface {
  setup(cx) {
    this.menu = null;
    this.focus = cx.focus_handle();
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.list) return div();

    let body;
    if (s.empty) {
      body = this.templates(s, th);
    } else {
      const right = s.detail ? this.detail(s.detail, th) : col().flex_1().child(empty("clock", t("automations.none_here"), t("automations.none_here_hint"), p));
      body = row().size_full().child(this.list(s, th)).child(right);
    }
    return div()
      .id("automations")
      .relative()
      .size_full()
      .child(focusAnchor("automations"))
      .child(body)
      .when(!!s.editor, (d) => d.child(this.editor(s.editor, th, cx)));
  }

  templates(s, th) {
    const p = th.colors;
    const cards = s.templates.map((tp, i) =>
      card(th)
        .id(`auto-tpl-${tp.id}`)
        .w(260)
        .p(12)
        .gap(4)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(div().text_size(11).text_color(p.fg3).child(tp.category))
        .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(tp.label))
        .child(div().text_size(12).text_color(p.fg3).child(tp.desc))
        .on_click(() => this.emit("template", { i })),
    );
    return hit("auto-empty")
      .size_full()
      .overflow_y_scrollbar()
      .child(
        col()
          .min_h_full()
          .items_center()
          .justify_center()
          .gap(16)
          .p(32)
          .child(ico("clock", 22, p.fg4))
          .child(div().text_size(14).font_weight(MEDIUM).text_color(p.fg2).child(t("automations.empty")))
          .child(div().max_w(460).text_center().text_size(12).text_color(p.fg3).child(t("automations.empty_hint")))
          .child(div().flex().flex_row().flex_wrap().justify_center().max_w(560).gap(10).children(cards)),
      );
  }

  list(s, th) {
    const p = th.colors;
    const rows = s.list.map((a) => {
      const sel = s.selected === a.id;
      return hit(`auto-row-${a.id}`)
        .px(10)
        .py(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(10)
        .rounded(6)
        .cursor_pointer()
        .when(sel, (d) => d.bg(p.sel))
        .when(!sel, (d) => d.hover((x) => x.bg(p.hover)))
        .child(agentGlyph(a.agent, 16))
        .child(col().flex_1().min_w_0().child(cutText(a.name, p, 13, a.enabled ? p.fg : p.fg3)).child(div().truncate().text_size(12).text_color(p.fg3).child(a.sub)))
        .when(a.enabled, (d) => d.child(div().flex_none().text_size(11).text_color(p.fg3).child(a.next)))
        .on_click(() => this.emit("select", { id: a.id }));
    });
    return col()
      .w(340)
      .min_w(220)
      .flex_shrink(1)
      .h_full()
      .border_r_1()
      .border_color(p.sheet_line)
      .child(
        col()
          .flex_none()
          .p(12)
          .gap(8)
          .child(field(this, "auto-search", { placeholder: t("automations.search"), onChange: (text) => this.emit("search", { text }) }))
          .child(
            segmented(p)
              .child(seg("auto-f-here", t("automations.this_workspace"), !s.all, th).on_click(() => this.emit("all", { all: false })))
              .child(seg("auto-f-all", t("automations.all_workspaces"), s.all, th).on_click(() => this.emit("all", { all: true }))),
          ),
      )
      .child(hit("auto-list").flex_1().min_h_0().overflow_y_scrollbar().child(col().px(6).pb(8).gap(2).children(rows)));
  }

  detail(a, th) {
    const p = th.colors;
    const actions = row()
      .flex_none()
      .gap(8)
      .child(toggle("auto-enabled", a.enabled, th).on_click(() => this.emit("enabled", { id: a.id })))
      .child(div().text_size(12).text_color(p.fg3).whitespace_nowrap().child(a.enabled ? t("automations.enabled") : t("automations.paused")))
      .child(btnIcon("auto-run-now", "play", t("automations.run_now"), "secondary", true, th).on_click(() => this.emit("run_now", { id: a.id })))
      .child(btnIcon("auto-edit", "pencil", t("automations.edit"), "secondary", true, th).on_click(() => this.emit("edit", { id: a.id })))
      .child(
        a.deleting
          ? btnIcon("auto-delete-yes", "trash", t("automations.delete_confirm"), "danger", true, th).on_click(() => this.emit("delete", { id: a.id }))
          : iconButton("auto-delete", "trash", t("automations.delete"), 28, 16, p).on_click(() => this.emit("ask_delete", { id: a.id })),
      );
    const info = col()
      .gap(8)
      .children(
        a.info.map(([label, value]) =>
          row()
            .gap(12)
            .items_start()
            .child(div().w(140).flex_none().text_size(12).text_color(p.fg3).child(label))
            .child(div().flex_1().min_w_0().text_size(13).text_color(p.fg).whitespace_normal().child(value)),
        ),
      );
    const runs = a.runs.length === 0 ? muted(t("automations.no_runs"), p) : col().gap(2).children(a.runs.map((r) => this.runRow(a, r, th)));
    return hit("auto-detail")
      .flex_1()
      .min_w_0()
      .h_full()
      .overflow_y_scrollbar()
      .child(
        col()
          .w_full()
          .max_w(880)
          .p(20)
          .gap(16)
          .child(row().gap(10).flex_wrap().child(agentGlyph(a.agent, 20)).child(div().flex_1().min_w(160).child(cutText(a.name, p, 16).font_weight(SEMIBOLD))).child(actions))
          .child(info)
          .child(sectionLabel(t("automations.prompt"), p))
          .child(div().p(10).rounded(6).bg(p.bg_sunk).text_size(12).text_color(p.fg2).child(selectable("auto-prompt", a.prompt)))
          .child(sectionLabel(t("automations.runs"), p))
          .child(runs),
      );
  }

  runRow(a, r, th) {
    const p = th.colors;
    // A narrow detail wraps the run's cells instead of cutting them.
    return row()
      .id(`auto-run-${r.id}`)
      .min_h(36)
      .flex_wrap()
      .px(8)
      .py(4)
      .gap(10)
      .rounded(6)
      .hover((d) => d.bg(p.hover))
      .child(div().w(150).flex_none().child(tag(r.status, r.tone, p)))
      .child(div().w(120).flex_none().text_size(12).text_color(p.fg2).child(r.when))
      .child(div().w(80).flex_none().text_size(12).text_color(p.fg3).child(r.trigger))
      .child(div().flex_1().min_w_0().child(cutText(r.detail, p, 12, p.fg3)))
      .when(r.session, (d) => d.child(btn("auto-open-session", t("automations.open_session"), "ghost", true, th).on_click(() => this.emit("open_session", { id: a.id, run: r.id }))))
      .when(r.rerun, (d) => d.child(btnIcon("auto-rerun", "rotate-ccw", t("automations.rerun"), "ghost", true, th).on_click(() => this.emit("rerun", { id: a.id, run: r.id }))));
  }

  /** An editor text field (its text goes to Rust as it is typed). */
  input(e, name, opts = {}) {
    return field(this, `ed-${name}-${e.n}-${opts.rev ?? 0}`, { value: e[name], placeholder: opts.placeholder ?? "", onChange: (text) => this.emit("input", { field: name, text }), onEnter: opts.onEnter, ...opts.extra });
  }

  editor(e, th, cx) {
    const p = th.colors;
    let presets = segmented(p);
    e.presets.forEach((label, i) => {
      presets = presets.child(seg(`auto-preset-${i}`, label, e.preset === i, th).on_click(() => this.emit("preset", { i })));
    });
    let when = row().flex_wrap().gap(12).items_end();
    if (e.custom_preset) when = when.child(labeled(t("automations.custom"), div().w(260).child(this.input(e, "custom", { placeholder: "0 9 * * 1-5" })), p));
    else if (e.hourly) when = when.child(labeled(t("automations.minute"), div().w(80).child(this.input(e, "time", { rev: e.time_rev, placeholder: "00" })), p));
    else when = when.child(labeled(t("automations.time"), div().w(100).child(this.input(e, "time", { rev: e.time_rev, placeholder: "09:00" })), p));
    if (e.weekly) {
      let days = segmented(p);
      for (const d of e.days) days = days.child(seg(`auto-day-${d.d}`, d.label, e.day === d.d, th).on_click(() => this.emit("day", { d: d.d })));
      when = when.child(labeled(t("automations.day"), days, p));
    }
    when = when.child(labeled(t("automations.timezone"), div().w(200).child(this.input(e, "timezone", { placeholder: t("automations.timezone_placeholder") })), p));

    const agentDd = select(this, cx, "auto-agent", e.agent_label, agentGlyph(e.agent, 14), 220, th, () => e.agents.map((a) => menuRow(`auto-agent-${a.id}`, null, a.label, th.colors, { selected: a.id === e.agent, lead: agentGlyph(a.id, 14) }).on_click(pick(this, () => this.emit("agent", { id: a.id })))));
    const modelDd = select(this, cx, "auto-model", e.model_label, null, 220, th, () => e.models.map((m) => menuRow(m.id ? `auto-model-${m.id}` : "auto-model-default", null, m.label, th.colors, { selected: m.on }).on_click(pick(this, () => this.emit("model", { id: m.id })))));
    const targetDd = select(this, cx, "auto-target", e.target_label, ico("git-branch", 14, p.fg3), 260, th, () => e.targets.map((g, i) => menuRow(`auto-target-${i}`, null, g.label, th.colors, { selected: g.on }).on_click(pick(this, () => this.emit("target", { i })))));
    const tplDd = select(this, cx, "auto-template", t("automations.templates"), null, 240, th, () => e.templates.map((tp, i) => menuRow(`auto-tplm-${tp.id}`, null, tp.label, th.colors).on_click(pick(this, () => this.emit("template_pick", { i })))));

    const body = col()
      .gap(14)
      .p(20)
      .child(row().gap(12).items_end().child(div().flex_1().min_w_0().child(labeled(t("automations.name"), this.input(e, "name", { placeholder: t("automations.name_placeholder"), extra: { autofocus: e.is_new } }), p))).child(div().w(200).child(tplDd)))
      .child(labeled(t("automations.prompt"), field(this, `ed-prompt-${e.n}`, { value: e.prompt, placeholder: t("automations.prompt_placeholder"), multiline: true, rows: 4, max_rows: 10, onChange: (text) => this.emit("input", { field: "prompt", text }) }), p))
      .child(labeled(t("automations.schedule"), row().child(presets), p))
      .child(when)
      .child(
        row()
          .gap(12)
          .child(div().w(220).flex_shrink(1).min_w(140).child(labeled(t("automations.agent"), agentDd, p)))
          .child(div().w(220).flex_shrink(1).min_w(140).child(labeled(t("automations.model"), modelDd, p)))
          .child(div().flex_1().min_w(140).child(labeled(t("automations.runs_in"), targetDd, p))),
      )
      .child(
        row()
          .gap(12)
          .child(div().flex_1().min_w_0().child(labeled(t("automations.precheck"), this.input(e, "precheck", { placeholder: t("automations.precheck_placeholder") }), p)))
          .child(div().w(120).child(labeled(t("automations.precheck_timeout"), this.input(e, "precheck_timeout", { placeholder: e.timeout_placeholder }), p))),
      )
      .child(muted(t("automations.precheck_hint"), p))
      .child(
        row()
          .gap(12)
          .child(div().flex_1().min_w_0().child(labeled(t("automations.extra_args"), this.input(e, "extra", { rev: e.extra_rev, placeholder: e.extra_placeholder }), p)))
          .child(div().w(160).child(labeled(t("automations.grace_minutes"), this.input(e, "grace", { placeholder: e.grace_placeholder }), p))),
      )
      .child(
        row()
          .gap(24)
          .flex_wrap()
          .child(
            toggleRow("auto-reuse", e.reuse, t("automations.reuse_session"), th, { disabled: e.new_per_run }).on_click(() => {
              if (!e.new_per_run) this.emit("reuse");
            }),
          )
          .child(toggleRow("auto-editor-enabled", e.enabled, t("automations.enabled"), th).on_click(() => this.emit("editor_enabled"))),
      )
      .when(!!e.error, (d) => d.child(div().text_size(12).text_color(p.st_err).whitespace_normal().child(e.error)));

    const footer = row()
      .gap(8)
      .child(btn("auto-editor-cancel", t("automations.cancel"), "secondary", false, th).on_click(() => this.emit("close")))
      .child(btn("auto-editor-save", e.is_new ? t("automations.create") : t("automations.save"), "primary", false, th).on_click(() => this.emit("save")));
    return dialog(
      this,
      cx,
      "auto-editor",
      {
        n: e.n,
        title: e.is_new ? t("automations.new") : t("automations.edit_title"),
        icon: "clock",
        body,
        footer,
        width: 760,
        focus: this.focus,
        grab: !e.is_new,
        onClose: () => this.emit("close"),
        closeId: "auto-editor-close",
      },
      th,
    );
  }
}
