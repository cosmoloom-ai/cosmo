// Project › Skills: this project's plugins (built-in and its own) and its
// skills; "Sync to project" plans putting the active skills where every agent
// reads them and shows the plan (nothing is written before Apply).
//
// Props: see `pages/skills.rs` (`Props`). Callbacks: tab({ tab }),
// select({ name }), plugin({ id, on }), new_plugin({ name }), edit({ name }),
// cancel(), save({ name, description, body }), delete({ name }), settings(),
// review(), review_close(), review_apply(), replace({ path, on }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { SEMIBOLD, btn, btnIcon, card, clamp, code, col, cutText, dialog, empty, field, fieldText, hit, ico, labeled, muted, row, seg, segmented, tag, toggle, withTip } from "../lib/kit.js";
import { focusAnchor, page } from "../lib/places.js";

export default class Skills extends Surface {
  setup(cx) {
    this.focus = cx.focus_handle();
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.tab) return div();

    const sync = withTip(btnIcon("sync", "refresh-cw", s.pending > 0 ? `${t("skills.sync")} · ${s.pending}` : t("skills.sync"), "primary", false, th), t("skills.sync_hint")).on_click(() => this.emit("review"));
    const actions = [
      segmented(p)
        .child(seg("tab-plugins", t("skills.tab_plugins"), s.tab === "plugins", th).on_click(() => this.emit("tab", { tab: "plugins" })))
        .child(seg("tab-skills", `${t("skills.tab_skills")} · ${s.skills.length}`, s.tab === "skills", th).on_click(() => this.emit("tab", { tab: "skills" }))),
    ];
    if (s.tab === "skills") actions.push(btnIcon("new-skill", "plus", t("skills.new"), "secondary", false, th).on_click(() => this.emit("edit", { name: null })));
    actions.push(sync);

    const body = s.tab === "plugins" ? this.plugins(s, th) : this.skills(s, th);
    return div()
      .size_full()
      .relative()
      .child(focusAnchor("skills"))
      .child(page("skills", t("nav.skills"), [row().gap(10).children(actions)], body, p))
      .when(!!s.review, (d) => d.child(this.review(s.review, th, cx)));
  }

  plugins(s, th) {
    const p = th.colors;
    const cards = s.plugins.map((pl) =>
      card(th)
        .p(16)
        .gap(10)
        .child(
          row()
            .gap(10)
            .child(ico("puzzle", 16, pl.enabled ? p.accent : p.fg4))
            .child(div().min_w_0().child(cutText(pl.name, p, 14, p.fg).font_weight(SEMIBOLD)))
            .child(code(`v${pl.version}`, th))
            .child(pl.built_in ? tag(t("plugins.built_in"), "accent", p) : tag(t("plugins.this_project"), "info", p))
            .child(div().flex_1())
            .child(
              pl.locked
                ? div().opacity(0.5).child(toggle(`pl-${pl.id}`, pl.enabled, th))
                : toggle(`pl-${pl.id}`, pl.enabled, th).on_click(() => this.emit("plugin", { id: pl.id, on: !pl.enabled })),
            ),
        )
        .when(!!pl.description, (d) => d.child(muted(pl.description, p)))
        .when(pl.skills.length > 0 || pl.hooks > 0, (d) =>
          d.child(
            row()
              .gap(6)
              .flex_wrap()
              .children(pl.skills.map((k) => tag(k, "neutral", p)))
              .when(pl.hooks > 0, (r) => r.child(row().gap(4).child(ico("zap", 12, p.warn)).child(muted(t("plugins.hooks", { n: pl.hooks }), p)))),
          ),
        ),
    );
    const elsewhere = card(th)
      .p(16)
      .gap(10)
      .child(div().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("plugins.add")))
      .child(muted(t("plugins.in_settings"), p))
      .child(row().child(btnIcon("open-plugin-settings", "settings", t("plugins.open_settings"), "secondary", false, th).on_click(() => this.emit("settings"))));
    const nameKey = `plugin-name-${s.plugin_n}`;
    const create = card(th)
      .p(16)
      .gap(10)
      .child(div().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("plugins.create")))
      .child(muted(t("plugins.create_hint"), p))
      .child(
        row()
          .gap(8)
          .child(div().flex_1().min_w_0().child(field(this, nameKey, { placeholder: t("plugins.name_placeholder"), onEnter: (text) => this.emit("new_plugin", { name: text }) })))
          .child(btnIcon("create-plugin", "plus", t("plugins.create_button"), "primary", false, th).on_click(() => this.emit("new_plugin", { name: fieldText(this, nameKey) }))),
      );
    return hit("plugins")
      .size_full()
      .overflow_y_scrollbar()
      .child(col().max_w(900).w_full().mx_auto().p(24).gap(12).child(muted(t("plugins.intro"), p)).children(cards).child(elsewhere).child(create));
  }

  skills(s, th) {
    const p = th.colors;
    const list = hit("skill-list")
      .size_full()
      .overflow_y_scrollbar()
      .child(
        col()
          .p(8)
          .gap(2)
          .children(
            s.skills.map((k) => {
              const sel = s.selected === k.name && !s.edit;
              return hit(`sk-${k.name}`)
                .p(10)
                .rounded(6)
                .cursor_pointer()
                .when(sel, (d) => d.bg(p.sel))
                .when(!sel, (d) => d.hover((x) => x.bg(p.hover)))
                .child(
                  col()
                    .gap(4)
                    .child(row().gap(8).child(ico("scroll-text", 14, p.fg3)).child(div().flex_1().min_w_0().child(cutText(k.name, p))).child(tag(k.src, k.tone, p)))
                    .when(!!k.description, (d) => d.child(div().pl(22).child(clamp(`sk-d-${k.name}`, k.description, 2, { size: 11.5, line_height: 16, color: p.fg4 })))),
                )
                .on_click(() => this.emit("select", { name: k.name }));
            }),
          ),
      );

    let detail;
    if (s.edit) {
      const n = s.edit.n;
      const keys = { name: `sk-name-${n}`, description: `sk-desc-${n}`, body: `sk-body-${n}` };
      const save = () => this.emit("save", { name: fieldText(this, keys.name), description: fieldText(this, keys.description), body: fieldText(this, keys.body) });
      detail = col()
        .size_full()
        .child(
          row()
            .flex_none()
            .flex_wrap()
            .px(20)
            .py(10)
            .gap(8)
            .border_b_1()
            .border_color(p.line)
            .child(div().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("skills.edit")))
            .child(div().flex_1())
            .child(btn("cancel-skill", t("common.cancel"), "secondary", false, th).on_click(() => this.emit("cancel")))
            .child(btnIcon("save-skill", "check", t("common.save"), "primary", false, th).on_click(save)),
        )
        .child(
          hit("skill-edit")
            .flex_1()
            .min_h_0()
            .overflow_y_scrollbar()
            .child(
              col()
                .p(20)
                .gap(12)
                .child(labeled(t("skills.name"), field(this, keys.name, { value: s.edit.name, placeholder: t("skills.name"), autofocus: !s.edit.name }), p))
                .child(labeled(t("skills.description"), field(this, keys.description, { value: s.edit.description, placeholder: t("skills.description") }), p))
                .child(labeled(t("skills.body"), field(this, keys.body, { value: s.edit.body, placeholder: t("skills.body_placeholder"), multiline: true, rows: 14, max_rows: 60 }), p)),
            ),
        );
    } else if (s.open) {
      const k = s.open;
      detail = col()
        .size_full()
        .child(
          row()
            .flex_none()
            .px(20)
            .py(10)
            .gap(8)
            .border_b_1()
            .border_color(p.line)
            .child(col().flex_1().min_w_0().child(cutText(k.name, p, 14).font_weight(SEMIBOLD)).when(!!k.description, (d) => d.child(muted(k.description, p))))
            .when(k.editable, (d) =>
              d
                .child(btn("del-skill", t("common.delete"), "danger", false, th).on_click(() => this.emit("delete", { name: k.name })))
                .child(btnIcon("edit-skill", "pencil", t("common.edit"), "secondary", false, th).on_click(() => this.emit("edit", { name: k.name }))),
            ),
        )
        .when(k.references.length > 0, (d) =>
          d.child(
            row()
              .flex_none()
              .px(20)
              .pt(10)
              .gap(6)
              .flex_wrap()
              .child(muted(t("skills.references"), p))
              .children(k.references.map((r) => code(`references/${r}.md`, th))),
          ),
        )
        .child(
          hit("skill-body")
            .flex_1()
            .min_h_0()
            .overflow_y_scrollbar()
            .child(div().p(20).font_family(th.fonts.mono).text_size(12).line_height("20px").text_color(p.fg).whitespace_normal().child(k.body)),
        );
    } else {
      detail = empty("scroll-text", t("skills.pick"), t("skills.pick_hint"), p);
    }
    return row()
      .size_full()
      .items_start()
      // A narrow page shrinks the list first (to 180 px).
      .child(col().w(320).min_w(180).flex_shrink(1).h_full().border_r_1().border_color(p.line).child(list))
      .child(div().flex_1().h_full().min_w(280).child(detail));
  }

  review(r, th, cx) {
    const p = th.colors;
    const close = () => this.emit("review_close");
    const sections = r.sections.map((sec, si) =>
      col()
        .gap(2)
        .child(div().font_family(th.fonts.mono).text_size(12).font_weight(SEMIBOLD).text_color(p.fg).child(sec.root))
        .when(!!sec.agents, (d) => d.child(div().text_size(12).text_color(p.fg3).whitespace_normal().child(sec.agents)))
        .child(
          col()
            .pt(6)
            .children(
              sec.rows.map((op, oi) =>
                row()
                  .h(30)
                  .gap(10)
                  .child(div().w(190).flex_none().truncate().font_family(th.fonts.mono).text_size(12).text_color(p.fg).child(op.skill))
                  .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(op.left ? p.st_wait_text : p.fg2).child(op.action))
                  .when(op.left, (d) =>
                    d.child(
                      withTip(row().flex_none().gap(6).child(div().text_size(12).text_color(p.fg3).child(t("skills.replace"))).child(toggle(`rep-${si}-${oi}`, op.on, th).on_click(() => this.emit("replace", { path: op.path, on: !op.on }))), t("skills.replace_hint")),
                    ),
                  ),
              ),
            )
            .when(sec.same > 0, (d) => d.child(row().h(26).text_size(12).text_color(p.fg3).child(t("skills.up_to_date_n", { n: sec.same })))),
        ),
    );
    const summary = r.pending === 0 ? t("skills.nothing_to_do") : t("skills.changes_n", { n: r.pending });
    const footer = row()
      .gap(8)
      .child(div().text_size(12).text_color(p.fg3).child(summary))
      .child(div().w(16))
      .child(btn("review-cancel", t("common.cancel"), "secondary", false, th).on_click(close))
      .child(
        btnIcon("review-apply", "check", t("skills.apply"), "primary", false, th)
          .when(r.pending === 0, (d) => d.opacity(0.5))
          .on_click(() => {
            if (r.pending > 0) this.emit("review_apply");
          }),
      );
    return dialog(this, cx, "skills-review", { n: r.n, title: t("skills.review_project"), body: col().px(20).py(16).gap(18).children(sections), footer, width: 720, focus: this.focus, onClose: close, closeId: "review-close" }, th);
  }
}
