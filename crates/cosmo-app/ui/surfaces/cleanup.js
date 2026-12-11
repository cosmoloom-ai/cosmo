// Settings › Workspace Cleanup (also the Resource Manager's Cleanup rules):
// the rules (merged, unchanged for N days, inactive for N days), what local
// files protect a worktree, this project's choice, the deletion preview,
// Run now and the activity log. All off by default; turning a rule on that
// would delete worktrees now asks first (Rust shows the question).
//
// Props: see `overlays/cleanup.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btnIcon, col, hit, ico, iconButton, muted, probe, row, sectionLabel, seg, segmented, toggle, withTip } from "../lib/kit.js";

export default class Cleanup extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.rules) return div();

    // Inside Settings the pane's header already names it (`titled` off):
    // the intro starts where the other panes' intros do.
    const c = s.titled ? col().gap(4).p(20).pb(28) : col().gap(4).px(24).pt(14).pb(28);
    if (s.titled) c.child(probe(div().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("cleanup.title")), "cleanup-title"));
    c.child(muted(t("cleanup.intro"), p));
    c.child(div().pt(12).child(sectionLabel(t("cleanup.rules"), p)));
    for (const r of s.rules) c.child(this.rule(r, th));

    c.child(
      this.line(
        t("cleanup.keep_when"),
        t("cleanup.keep_when_hint"),
        segmented(p)
          .child(seg("cl-keep-any", t("cleanup.keep_any_local"), s.keep_any, th).on_click(() => this.do("keep", { any: true })))
          .child(seg("cl-keep-unc", t("cleanup.keep_when_uncommitted"), !s.keep_any, th).on_click(() => this.do("keep", { any: false }))),
        p,
      ),
    );
    if (s.project) {
      c.child(
        this.line(
          s.project.title,
          t("cleanup.project_rules_hint"),
          segmented(p)
            .child(seg("cl-proj-global", t("cleanup.project_global"), !s.project.off, th).on_click(() => this.do("project", { off: false })))
            .child(seg("cl-proj-off", t("cleanup.project_off"), s.project.off, th).on_click(() => this.do("project", { off: true }))),
          p,
        ),
      );
    }

    c.child(
      row()
        .pt(14)
        .gap(8)
        .child(div().flex_1().min_w_0().child(sectionLabel(t("cleanup.preview"), p)))
        .when(!!s.busy, (d) => d.child(div().flex_none().text_size(12).text_color(p.fg3).child(s.busy)))
        .child(btnIcon("cl-preview", "eye", t("cleanup.preview_action"), "secondary", true, th).on_click(() => this.do("preview")))
        .child(btnIcon("cl-run", "play", t("cleanup.run_now"), "primary", true, th).when(!s.any_enabled, (d) => d.opacity(0.5)).on_click(() => this.do("run"))),
    );
    c.child(this.preview(s, p));
    c.child(div().pt(14).child(sectionLabel(t("cleanup.activity"), p)));
    c.child(this.activity(s, p));
    return div().id("cleanup-scroll").size_full().overflow_y_scrollbar().child(c);
  }

  /** A setting: title and hint on the left, its control on the right. */
  line(title, hint, control, p) {
    return row()
      .py(8)
      .gap(12)
      .child(col().flex_1().min_w_0().child(div().text_size(13).text_color(p.fg).child(title)).child(muted(hint, p)))
      .child(div().flex_none().child(control));
  }

  rule(r, th) {
    const p = th.colors;
    const days = r.days
      ? row()
          .gap(4)
          .flex_none()
          .child(iconButton(`${r.id}-1`, "minus", t("cleanup.fewer_days"), 24, 12, p, () => this.do("days", { rule: r.id, d: -1 })))
          .child(div().min_w(56).text_center().text_size(12).text_color(p.fg2).child(r.days))
          .child(iconButton(`${r.id}-2`, "plus", t("cleanup.more_days"), 24, 12, p, () => this.do("days", { rule: r.id, d: 1 })))
      : null;
    return row()
      .py(8)
      .gap(12)
      .child(col().flex_1().min_w_0().child(div().text_size(13).text_color(p.fg).child(r.title)).child(muted(r.hint, p)))
      .when(!!days, (d) => d.child(days))
      .child(toggle(`${r.id}-0`, r.on, th).on_click(() => this.do("toggle", { rule: r.id })));
  }

  preview(s, p) {
    if (!s.preview) return muted(t("cleanup.preview_hint"), p);
    if (s.preview.empty) return muted(t("cleanup.no_worktrees"), p);
    return col()
      .gap(2)
      .child(div().pb(4).text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(s.preview.summary))
      .children(
        s.preview.rows.map((r, i) =>
          row()
            .h(28)
            .gap(8)
            .text_size(12)
            .child(ico(r.del ? "trash" : "shield", 13, r.del ? p.st_err : p.fg3))
            .child(withTip(div().min_w_0().truncate().text_color(p.fg).child(r.name), r.name))
            .child(div().flex_none().text_color(p.fg3).child(r.size))
            .child(withTip(div().w(220).truncate().text_color(r.del ? p.st_err : p.fg3).child(r.why), r.why)),
        ),
      );
  }

  activity(s, p) {
    if (s.runs.length === 0) return muted(t("cleanup.no_runs"), p);
    const c = col().gap(2);
    s.runs.forEach((r, i) => {
      c.child(
        hit(`cl-run-${i}`)
          .h(30)
          .px(6)
          .flex()
          .flex_row()
          .items_center()
          .gap(8)
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .when(r.open, (d) => d.bg(p.sel))
          .when(!r.open, (d) => d.hover((h) => h.bg(p.hover)))
          .child(ico(r.open ? "chevron-down" : "chevron-right", 12, p.fg3))
          .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(r.title))
          .child(div().flex_none().text_color(p.fg2).child(r.counts))
          .child(div().flex_none().text_color(p.fg3).child(r.size))
          .child(div().w(36).flex_none().text_right().text_color(p.fg3).child(r.ago))
          .on_click(() => this.do("open_run", { id: r.id })),
      );
      r.rows.forEach((x, j) =>
        c.child(
          row()
            .h(24)
            .pl(26)
            .gap(8)
            .text_size(11)
            .child(ico(x.icon, 12, x.err ? p.st_err : p.fg3))
            .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(x.name))
            .child(withTip(div().max_w(320).truncate().text_color(p.fg3).child(x.why), x.why)),
        ),
      );
    });
    return c;
  }
}
