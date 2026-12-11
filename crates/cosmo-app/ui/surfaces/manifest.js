// Project › Plan › Manifest: the engineering rules agents follow, picked per
// project type (presets), each rule Required or Recommended, with a note.
// Web, Mobile and Desktop also fix the platform agents design for.
// A workspace may hold several projects (folder + presets); the list on the
// left picks which one is edited. First visit: the presets to start from.
//
// Props: see `pages/standards.rs` (`Props`). Callbacks: scope({ i }),
// preset({ i }), apply(), remove(), add_project(), find(), dismiss_found(),
// add_found({ i }), del_project({ i }), rule({ code, on }),
// level({ code, required }), open({ code }), input({ which, text }), commit().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btn, btnIcon, card, checkBox, code, col, cutText, field, hit, ico, labeled, muted, row, sectionLabel, seg, segmented, tag, toggle, withTip } from "../lib/kit.js";
import { grid, page } from "../lib/places.js";

export default class Manifest extends Surface {
  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.in_use === undefined) return div();

    const actions = s.in_use
      ? [
          muted(t("rules.active", { n: s.active }), p),
          code(".cosmo/manifest.md", th),
          btn("remove-manifest", t("rules.remove"), "ghost", false, th).on_click(() => this.emit("remove")),
        ]
      : [muted(t("rules.none"), p)];
    const body = s.in_use ? row().size_full().items_start().child(this.scopes(s, th)).child(this.editor(s, th)) : this.intro(s, th);
    return page("manifest", t("project.manifest"), actions, body, p);
  }

  /** Field handlers: what is typed reaches Rust; leaving the field saves. */
  input(which) {
    return {
      onChange: (text) => this.emit("input", { which, text }),
      onBlur: () => this.emit("commit"),
      onEnter: () => this.emit("commit"),
    };
  }

  scopes(s, th) {
    const p = th.colors;
    const item = (id, title, sub, sel, n, i) =>
      hit(id)
        .px(10)
        .py(8)
        .rounded(6)
        .cursor_pointer()
        .when(sel, (d) => d.bg(p.sel))
        .when(!sel, (d) => d.hover((x) => x.bg(p.hover)))
        .child(
          col()
            .gap(2)
            .child(row().gap(8).child(div().flex_1().min_w_0().child(cutText(title, p))).child(div().flex_none().text_size(12).text_color(p.fg3).child(String(n))))
            .when(!!sub, (d) => d.child(div().text_size(11).text_color(p.fg3).truncate().child(sub))),
        )
        .on_click(() => this.emit("scope", { i }));
    return col()
      .id("rule-scopes")
      .w(240)
      .h_full()
      .flex_none()
      .p(8)
      .gap(1)
      .border_r_1()
      .border_color(p.line)
      .overflow_y_scrollbar()
      .child(div().px(10).pt(6).pb(4).child(sectionLabel(t("rules.scopes"), p)))
      .child(item("scope-ws", s.ws.title, s.ws.sub, s.scope === null, s.ws.count, null))
      .children(s.projects.map((pr, i) => item(`scope-${i}`, pr.name, pr.sub, s.scope === i, pr.count, i)))
      .child(
        col()
          .pt(8)
          .gap(4)
          .child(btnIcon("add-project", "plus", t("rules.add_project"), "ghost", true, th).on_click(() => this.emit("add_project")))
          .child(btnIcon("find-projects", "folder-search", s.scanning ? t("rules.scanning") : t("rules.find_projects"), "ghost", true, th).on_click(() => this.emit("find"))),
      );
  }

  editor(s, th) {
    const p = th.colors;
    let body = col().max_w(900).w_full().mx_auto().p(24).gap(10);
    const found = this.found(s, th);
    if (found) body = body.child(found);
    if (s.project) {
      const pr = s.project;
      body = body.child(
        card(th)
          .p(16)
          .gap(12)
          .child(
            row()
              .gap(12)
              .items_end()
              .child(div().flex_1().min_w_0().child(labeled(t("rules.project_name"), field(this, `pname-${pr.n}`, { value: pr.name, placeholder: t("rules.project_name"), ...this.input("name") }), p)))
              .child(div().flex_1().min_w_0().child(labeled(t("rules.project_folder"), field(this, `pfolder-${pr.n}`, { value: pr.folders, placeholder: t("rules.project_folder"), ...this.input("folder") }), p)))
              .child(btn("del-project", t("rules.remove_project"), "danger", false, th).on_click(() => this.emit("del_project", { i: s.scope }))),
          )
          .child(muted(t("rules.project_hint"), p)),
      );
    }
    body = body.child(this.presets(s, s.apply_label, th));
    if (s.pick_first) {
      body = body.child(div().pt(8).child(muted(t("rules.pick_first"), p)));
    } else {
      for (const g of s.groups) {
        body = body.child(div().pt(8).child(sectionLabel(g.label, p)));
        for (const r of g.rules) body = body.child(this.rule(s, r, th));
      }
    }
    return hit("rules").flex_1().min_w_0().h_full().overflow_y_scrollbar().child(body);
  }

  rule(s, r, th) {
    const p = th.colors;
    const levels = segmented(p)
      .child(withTip(seg(`req-${r.code}`, t("rules.required"), r.required, th), t("rules.required_hint")).on_click(() => this.emit("level", { code: r.code, required: true })))
      .child(withTip(seg(`rec-${r.code}`, t("rules.recommended"), !r.required, th), t("rules.recommended_hint")).on_click(() => this.emit("level", { code: r.code, required: false })));
    return card(th)
      .when(!r.enabled, (d) => d.opacity(0.75))
      .child(
        row()
          .p(14)
          .gap(12)
          .items_start()
          .child(div().pt(2).child(toggle(`sw-${r.code}`, r.enabled, th).on_click(() => this.emit("rule", { code: r.code, on: !r.enabled }))))
          .child(
            col()
              .flex_1()
              .min_w_0()
              .gap(4)
              .child(
                row()
                  .gap(8)
                  .flex_wrap()
                  .child(div().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(r.title))
                  .child(code(r.code, th))
                  .when(!r.enabled, (d) => d.child(tag(t("rules.off"), "neutral", p))),
              )
              .child(div().text_size(12).text_color(p.fg3).child(r.summary)),
          )
          .child(levels),
      )
      .child(
        hit(`exp-${r.code}`)
          .px(14)
          .py(8)
          .border_t_1()
          .border_color(p.line)
          .cursor_pointer()
          .hover((x) => x.bg(p.hover))
          .when(!r.open, (d) => d.rounded_b(10))
          .child(
            row()
              .gap(6)
              .text_size(12)
              .text_color(p.fg3)
              .child(ico(r.open ? "chevron-down" : "chevron-right", 13, p.fg3))
              .child(t("rules.instructions"))
              .when(r.has_note && !r.open, (d) => d.child(tag(t("rules.has_note"), "neutral", p))),
          )
          .on_click(() => this.emit("open", { code: r.code })),
      )
      .when(r.open, (d) =>
        d.child(
          col()
            .px(14)
            .pb(14)
            .gap(8)
            .child(div().text_size(12).text_color(p.fg).line_height("20px").child(r.instructions))
            .child(labeled(t("rules.note"), field(this, `note-${r.code}-${s.note_n}`, { value: r.note, placeholder: t("rules.note_placeholder"), ...this.input("note") }), p)),
        ),
      );
  }

  presets(s, applyLabel, th) {
    const p = th.colors;
    const tiles = s.presets.map((pr, i) =>
      hit(`preset-${pr.id}`)
        .p(12)
        .rounded(9)
        .border_1()
        .border_color(pr.sel ? p.accent : p.line)
        .when(pr.sel, (d) => d.bg(p.accent_soft))
        .cursor_pointer()
        .hover((x) => x.border_color(p.accent))
        .child(
          row()
            .items_start()
            .gap(10)
            .child(div().mt(1).child(checkBox(pr.sel, th)))
            .child(
              col()
                .flex_1()
                .min_w_0()
                .gap(4)
                .child(row().gap(6).child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(pr.label)).when(pr.suggested, (d) => d.child(tag(t("rules.suggested"), "accent", p))))
                .child(div().text_size(11).text_color(p.fg3).child(pr.desc)),
            ),
        )
        .on_click(() => this.emit("preset", { i })),
    );
    const canApply = s.pick_any || s.in_use;
    return card(th)
      .p(16)
      .gap(12)
      .child(row().gap(12).child(div().flex_1().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("rules.preset"))).child(muted(t("rules.preset_hint"), p)))
      .child(grid(2, 10, tiles))
      // Web, Mobile or Desktop: what every screen, flow and diagram is made for.
      .child(
        row()
          .id("preset-platform")
          .gap(8)
          .child(ico(s.platform ? "monitor-smartphone" : "circle-alert", 13, s.platform ? p.accent_text : p.st_wait))
          .child(div().flex_1().min_w_0().text_size(12).line_height("18px").text_color(s.platform ? p.fg2 : p.fg3).child(s.platform ? t("rules.platform", { platform: s.platform }) : t("rules.no_platform"))),
      )
      .child(
        row()
          .gap(10)
          .child(
            btn("apply-preset", applyLabel, s.changed ? "primary" : "secondary", false, th)
              .when(!canApply, (d) => d.opacity(0.5))
              .on_click(() => {
                if (canApply) this.emit("apply");
              }),
          )
          .when(s.in_use, (d) => d.child(muted(t("rules.apply_warning"), p))),
      );
  }

  found(s, th) {
    const p = th.colors;
    if (!s.found || s.found.length === 0) return null;
    return card(th)
      .p(16)
      .gap(10)
      .child(
        row()
          .gap(8)
          .child(ico("folder-search", 14, p.accent_text))
          .child(div().flex_1().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("rules.found_title")))
          .child(btn("dismiss-found", t("rules.dismiss"), "ghost", true, th).on_click(() => this.emit("dismiss_found"))),
      )
      .child(muted(t("rules.found_hint"), p))
      .children(
        s.found.map((f, i) =>
          row()
            .gap(10)
            .py(4)
            .child(
              col()
                .flex_1()
                .min_w_0()
                .gap(2)
                .child(row().gap(8).child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(f.name)).child(code(f.path, th)))
                .child(muted(f.markers, p)),
            )
            .child(row().gap(4).children(f.presets.map((x) => tag(x, "neutral", p))))
            .child(btn(`add-found-${i}`, t("rules.add"), "secondary", true, th).on_click(() => this.emit("add_found", { i }))),
        ),
      );
  }

  intro(s, th) {
    const p = th.colors;
    let body = col()
      .max_w(900)
      .w_full()
      .mx_auto()
      .p(24)
      .gap(12)
      .child(
        col()
          .gap(6)
          .pb(4)
          .child(row().gap(8).child(ico("file-text", 16, p.accent_text)).child(div().text_size(16).font_weight(SEMIBOLD).text_color(p.fg).child(t("rules.intro_title"))))
          .child(muted(t("rules.intro_hint"), p)),
      );
    const found = this.found(s, th);
    if (found) body = body.child(found);
    body = body
      .child(this.presets(s, t("rules.use_presets"), th))
      .child(
        row()
          .gap(8)
          .child(div().flex_1().min_w_0().child(muted(t("rules.monorepo_hint"), p)))
          .child(btnIcon("find-projects-intro", "folder-search", s.scanning ? t("rules.scanning") : t("rules.find_projects"), "ghost", true, th).on_click(() => this.emit("find"))),
      );
    return hit("rules-intro").size_full().overflow_y_scrollbar().child(body);
  }
}
