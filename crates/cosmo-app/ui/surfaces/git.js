// Git: Changes (Source Control, a Rust view placed here), History (graph,
// commit detail with files and diff; Check out, Cherry-pick, Revert), Pull
// requests (list + detail with checks, reviews; merge, auto-merge, ready,
// close / reopen), Issues (list + detail with Activity; edit, comment,
// close / reopen, Start task) and CI (runs + failed log, Fix with agent);
// branches and tags beside, the GitHub API budget in the toolbar. Other
// forges and trackers (`git-sources`) take over Pulls / Issues / CI.
//
// Reads the `git` topic (the history can be long: a virtual list). Callbacks:
// see `places/git.rs` (`.on(...)`).

import { Native, t } from "cosmo";
import { div, uniform_list } from "gpui-kit";
import { Scrollbar } from "gpui-base";
import { Surface } from "../lib/surface.js";
import { BASE, MEDIUM, SEMIBOLD, agentGlyph, btn, btnIcon, busy, chip, col, cutText, empty, enter, field, fieldText, hit, ico, iconButton, menuRow, muted, row, sectionLabel, seg, statusDot, tag, trustHint, withTip } from "../lib/kit.js";
import { count, pick, tabStrip, toggleMenu, view, viewMenu } from "../lib/places.js";

const ROW_H = 36;
const LANE_W = 16;
const PANEL_W = 400;

function person(name, size) {
  return Native.new(`person-${name}-${size}`, { kind: "place_person", name, size });
}

function refChip(name, head, th) {
  const p = th.colors;
  return row()
    .h(20)
    .px(6)
    .gap(4)
    .rounded(4)
    // A narrow list cuts the name (the subject keeps its room).
    .flex_shrink(1)
    .min_w(44)
    .max_w(180)
    .font_family(th.fonts.mono)
    .text_size(11)
    .font_weight(MEDIUM)
    .border_1()
    .when(head, (d) => d.bg(p.accent_soft).text_color(p.accent_text).border_color(`${p.accent.slice(0, 7)}73`))
    .when(!head, (d) => d.text_color(p.fg2).border_color(p.line_strong))
    .child(ico("git-branch", 11, head ? p.accent_text : p.fg3))
    .child(div().min_w_0().truncate().child(name));
}

function nums(add, del, th) {
  const p = th.colors;
  return row().gap(6).flex_none().font_family(th.fonts.mono).text_size(11).font_weight(MEDIUM).child(div().text_color(p.add).child(`+${add}`)).child(div().text_color(p.del).child(`−${del}`));
}

export default class Git extends Surface {
  setup() {
    this.menu = null;
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.state("git");
    if (!s) return div();
    if (!s.repo) return col().size_full().items_center().justify_center().gap(12).child(ico("git-branch", 20, p.fg4)).child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg2).child(t("git.not_repo")));

    let body;
    let detail = null;
    // Not trusted: no git read here, the way to trust it instead (other
    // forges' and trackers' lists stay).
    if (s.trust_hint && (s.view === "changes" || !s.sources_take_over)) body = trustHint("g-trust", th, () => this.emit("trust"));
    else if (s.view === "changes") body = view("git-changes");
    else if (s.sources_take_over) body = view("git-sources");
    else {
      switch (s.view) {
        case "history":
          body = this.history(s, th);
          if (s.detail) detail = this.commitPanel(s.detail, th);
          break;
        case "pulls":
          body = this.pulls(s, th);
          break;
        case "issues":
          body = col().size_full().child(div().flex_none().child(view("git-sources"))).child(div().flex_1().min_h_0().child(this.issues(s, th)));
          break;
        default:
          body = this.ci(s, th);
      }
      if (s.view !== "history" && s.panel) detail = this.panel(s.panel, th, cx);
    }
    const main = col()
      .flex_1()
      .min_w(380)
      .h_full()
      .child(this.toolbar(s, th, cx))
      .child(enter(this, cx, div().flex_1().min_h_0().w_full().flex().flex_col().child(body), `git-tab-${s.view}`, 0, 4, BASE));
    // While a detail panel is open the branches column steps aside. The
    // columns fit the page: the list keeps its 380 px, the branches and the
    // panel give way down to their minimums. Nothing scrolls sideways: in a
    // sideways-scrolling box the row took its widest content's width (a
    // long diff line, the toolbar), which pushed the panel past the edge.
    return row()
      .id("git-page")
      .size_full()
      .items_start()
      .when(s.view !== "changes" && !detail && !s.trust_hint, (d) => d.child(this.side(s.side, th)))
      .child(main)
      .when(!!detail, (d) => d.child(detail));
  }

  // ---- side and toolbar ---------------------------------------------------

  side(sd, th) {
    const p = th.colors;
    let c = col()
      .p(8)
      .gap(1)
      .child(row().h(32).mb(12).px(10).gap(8).rounded(6).border_1().border_color(p.line_strong).child(ico("folder", 14, p.fg3)).child(div().flex_1().min_w_0().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(sd.name)))
      .child(div().px(8).pb(4).child(sectionLabel(t("git.branches"), p)));
    sd.branches.forEach((b, i) => {
      c = c.child(
        hit(`branch-${i}`)
          .h(28)
          .px(8)
          .flex()
          .flex_row()
          .items_center()
          .gap(8)
          .rounded(6)
          .cursor_pointer()
          .text_size(13)
          .when(b.sel, (d) => d.bg(p.sel).text_color(p.fg))
          .when(!b.sel, (d) => d.text_color(p.fg2).hover((x) => x.bg(p.hover)))
          .when(!!b.status, (d) => d.child(statusDot(b.status, p)))
          .child(div().flex_1().min_w_0().truncate().when(b.current, (d) => d.font_weight(MEDIUM).text_color(p.fg)).child(b.name))
          .child(div().flex_none().font_family(th.fonts.mono).text_size(11).text_color(p.fg3).child(b.ab))
          .tooltip(b.name.length > 22 ? b.name : "")
          .on_click(() => this.emit("branch", { name: b.sel ? null : b.name })),
      );
    });
    if (sd.tags.length > 0) {
      c = c.child(div().px(8).pt(16).pb(4).child(sectionLabel(t("git.tags"), p))).children(sd.tags.map((tg) => row().h(28).px(8).text_size(13).text_color(p.fg2).child(div().min_w_0().truncate().child(tg))));
    }
    // The scrolling list fills a box that gives way (a scrolling box sized
    // itself would keep its rows at its first width).
    return div().w(200).min_w(150).flex_shrink(1).h_full().border_r_1().border_color(p.sheet_line).child(div().id("git-side").size_full().overflow_y_scrollbar().child(c));
  }

  toolbar(s, th, cx) {
    const p = th.colors;
    const tb = s.toolbar;
    // With a detail panel open the toolbar is narrow: the other tabs show
    // their icon only (the name in a tooltip).
    const compact = (s.view === "history" && !!s.detail) || (s.view !== "history" && s.view !== "changes" && !!s.panel);
    const tab = (id, icon, label, v, extra) => {
      const on = s.view === v;
      const short = compact && !on;
      return withTip(
        seg(id, "", on, th)
          .child(ico(icon, 12, on ? p.fg2 : p.fg3))
          .when(!short, (d) => d.child(label))
          .when(!!extra, (d) => d.child(extra)),
        short ? label : "",
      ).on_click(() => this.emit("view", { view: v }));
    };
    // The tabs scroll sideways in a narrow page; the chosen one stays in sight.
    const segs = tabStrip("git-tabs-strip", ["changes", "history", "pulls", "issues", "ci"].indexOf(s.view), [
      tab("g-changes", "git-compare", t("changes.title"), "changes"),
      tab("g-hist", "git-commit-horizontal", t("git.history"), "history"),
      tab("g-prs", "git-pull-request", t("git.pulls"), "pulls", tb.pulls > 0 ? count(tb.pulls, p) : null),
      tab("g-iss", "circle-dot", t("git.issues"), "issues", tb.issues > 0 ? count(tb.issues, p) : null),
      tab("g-ci", "play", t("git.ci"), "ci", tb.failing ? ico("x", 12, p.st_err) : null),
    ]);
    let r = row().h(48).flex_none().pl(16).pr(12).gap(8).border_b_1().border_color(p.sheet_line).child(segs);
    if (tb.budget && s.view !== "history" && s.view !== "changes") {
      r = r.child(withTip(div().id("gh-budget").flex_none().px(6).text_size(11).font_family(th.fonts.mono).text_color(tb.budget.low ? p.st_err : p.fg3).child(tb.budget.text), tb.budget.tip));
    }
    if (s.view === "history") {
      // Compact (a panel is open), the branch filter shows its icon only,
      // as the other tabs do (its name in a tooltip); else a narrow
      // toolbar cuts its name.
      const trigger = chip("g-branch", "", "git-branch", false, p)
        .flex_shrink(1)
        .min_w_0()
        .when(!compact, (d) => d.child(div().min_w_0().truncate().child(tb.branch_label)))
        .child(ico("chevron-down", 12, p.fg4));
      let br = col().flex_shrink(1).min_w(48).child(withTip(trigger, compact ? tb.branch_label : "").on_click((_e, cx) => toggleMenu(this, "branch", cx)));
      if (this.menu === "branch") {
        const items = [menuRow("gb-all", null, t("git.all_branches"), th.colors, { selected: !tb.only_branch }).on_click(pick(this, () => this.emit("branch", { name: null })))].concat(
          tb.branches.map((b) => menuRow(`gb-${b}`, null, b, th.colors, { selected: tb.only_branch === b }).on_click(pick(this, () => this.emit("branch", { name: b })))),
        );
        br = br.child(viewMenu(this, cx, "branch", items, 220, th));
      }
      r = r.child(br);
      if (tb.searching) {
        r = r.child(
          div()
            .w(200)
            .flex_none()
            .child(field(this, `g-search-${tb.search_n}`, { placeholder: t("git.search"), autofocus: true, onChange: (text) => this.emit("search", { text }), onEscape: () => this.emit("search_toggle") })),
        );
      }
      r = r.child(iconButton("g-search", "search", t("git.search"), 28, 14, p).on_click(() => this.emit("search_toggle")));
    }
    return r.child(iconButton("g-refresh", "refresh-cw", t("common.refresh"), 28, 14, p).on_click(() => this.emit("refresh")));
  }

  // ---- history --------------------------------------------------------------

  graph(g, gw, p) {
    const lane = (l) => p[`lane${l % 4}`];
    let d = div().relative().w(gw).h(ROW_H).flex_none();
    for (const l of g.top) d = d.child(div().absolute().left(l * LANE_W + 7).top(0).w(1.5).h(ROW_H / 2).bg(lane(l)));
    for (const l of g.bottom) d = d.child(div().absolute().left(l * LANE_W + 7).top(ROW_H / 2).w(1.5).h(ROW_H / 2).bg(lane(l)));
    for (const [a, b, l] of g.cross) d = d.child(div().absolute().left(a * LANE_W + 7).top(ROW_H / 2 - 0.75).w((b - a) * LANE_W + 1.5).h(1.5).bg(lane(l)));
    return d.child(
      div()
        .absolute()
        .left(g.dot * LANE_W + 3.5)
        .top(ROW_H / 2 - 4.5)
        .size(9)
        .rounded_full()
        .bg(g.merge ? p.sheet : lane(g.dot))
        .border(1.5)
        .border_color(lane(g.dot)),
    );
  }

  history(s, th) {
    const p = th.colors;
    const h = s.history;
    if (h.rows.length === 0) return empty("git-commit-horizontal", t("git.no_commits"), "", p);
    const rowEl = (c) =>
      hit(`commit-${c.i}`)
        .h(ROW_H)
        .pl(12)
        .pr(16)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .cursor_pointer()
        .when(c.sel, (d) => d.bg(p.sel))
        .when(!c.sel, (d) => d.hover((x) => x.bg(p.hover)))
        .child(this.graph(c.g, h.gw, p))
        .children(c.refs.map((r) => refChip(r.name, r.head, th)))
        .child(div().flex_1().min_w(60).child(cutText(c.subject, p)))
        .child(div().size(20).flex_none().flex().items_center().justify_center().child(c.agent ? agentGlyph(c.agent, 16) : person(c.author, 20)))
        .child(div().w(32).flex_none().text_right().text_size(12).text_color(p.fg3).child(c.ago))
        .on_click(() => this.emit("select", { hash: c.hash }));
    const list = uniform_list(
      "graph",
      h.rows.length,
      (i) => h.rows[i].hash,
      (range) => h.rows.slice(range.start, range.end).map(rowEl),
    ).size_full();
    return div().relative().size_full().py(4).child(list).child(Scrollbar.vertical("graph").absolute().inset_0());
  }

  commitPanel(d, th) {
    const p = th.colors;
    let actions;
    if (d.acting) actions = busy(d.acting, p);
    else
      actions = row()
        .gap(6)
        .flex_wrap()
        .child(btn("graph-checkout", t("graph.checkout"), "secondary", true, th).on_click(() => this.emit("ask", { what: "checkout", hash: d.hash })))
        .child(btn("graph-cherry", t("graph.cherry_pick"), "ghost", true, th).on_click(() => this.emit("ask", { what: "cherry_pick", hash: d.hash })))
        .child(btn("graph-revert", t("graph.revert"), "ghost", true, th).on_click(() => this.emit("ask", { what: "revert", hash: d.hash })));
    const files = col()
      .flex_none()
      .max_h(260)
      .id("commit-files")
      .overflow_y_scrollbar()
      .p(8)
      .gap(1)
      .border_b_1()
      .border_color(p.sheet_line)
      .children(
        d.files.map((f, i) =>
          hit(`cf-${i}`)
            .h(28)
            .px(8)
            .flex()
            .flex_row()
            .items_center()
            .gap(8)
            .rounded(6)
            .cursor_pointer()
            .when(f.sel, (x) => x.bg(p.sel))
            .when(!f.sel, (x) => x.hover((y) => y.bg(p.hover)))
            .child(div().w(14).flex_none().text_center().font_family(th.fonts.mono).text_size(11).font_weight(SEMIBOLD).text_color(p[f.color] ?? p.fg2).child(f.code))
            .child(withTip(row().flex_1().min_w_0().text_size(13).child(div().flex_none().text_color(p.fg).child(f.name)).child(div().min_w_0().truncate().pl(6).text_size(12).text_color(p.fg3).child(f.dir)), f.path))
            .child(nums(f.added, f.removed, th))
            .on_click(() => this.emit("file", { path: f.path })),
        ),
      );
    return col()
      .w(336)
      .min_w(240)
      .flex_shrink(1)
      .h_full()
      .border_l_1()
      .border_color(p.sheet_line)
      .child(
        col()
          .flex_none()
          .px(20)
          .pt(16)
          .pb(12)
          .gap(8)
          .border_b_1()
          .border_color(p.sheet_line)
          .child(div().text_size(15).line_height("22px").font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(d.subject))
          .when(!!d.body, (c) => c.child(div().max_h(160).id("commit-body").overflow_y_scrollbar().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(d.body)))
          .child(
            row()
              .gap(8)
              .text_size(12)
              .text_color(p.fg3)
              .child(d.agent ? agentGlyph(d.agent, 16) : person(d.author, 18))
              .child(div().min_w_0().truncate().text_color(p.fg).font_weight(MEDIUM).child(d.author))
              .child(div().flex_none().child(d.ago))
              .child(div().flex_1())
              .child(div().flex_none().font_family(th.fonts.mono).text_size(11).child(d.short))
              .child(iconButton("copy-hash", "copy", t("git.copy_hash"), 22, 12, p).on_click(() => this.emit("copy", { text: d.hash }))),
          )
          .child(actions),
      )
      .child(files)
      .child(div().flex_1().min_h_0().child(Native.new("git-diff", { kind: "git_diff" })));
  }

  // ---- GitHub lists -----------------------------------------------------------

  listState(l, icon, emptyKey, th) {
    const p = th.colors;
    if (l.state === "loading") return div().p(24).child(busy(t("git.loading"), p));
    if (l.state === "error") return empty(icon, l.message, "", p);
    if (l.rows.length === 0) return empty(icon, t(emptyKey), "", p);
    return null;
  }

  listRow(id, sel, lead, title, meta, trailing, th) {
    const p = th.colors;
    return hit(id)
      .min_h(56)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .px(20)
      .py(10)
      .border_b_1()
      .border_color(p.sheet_line)
      .cursor_pointer()
      .when(sel, (d) => d.bg(p.sel))
      .when(!sel, (d) => d.hover((x) => x.bg(p.hover)))
      .child(lead)
      .child(col().flex_1().min_w_0().gap(2).child(cutText(title, p)).child(row().gap(6).min_w_0().overflow_hidden().text_size(12).text_color(p.fg3).children(meta)))
      .children(trailing);
  }

  pulls(s, th) {
    const p = th.colors;
    const l = s.pulls;
    const st = this.listState(l, "git-pull-request", "git.no_prs", th);
    if (st) return st;
    return hit("prs")
      .size_full()
      .overflow_y_scrollbar()
      .children(
        l.rows.map((r) =>
          this.listRow(
            `pr-${r.i}`,
            r.sel,
            ico("git-pull-request", 16, p.st_done),
            r.title,
            [div().flex_none().child(`#${r.number}`), refChip(r.head, false, th), tag(r.state, r.tone, p)].concat(r.author ? [div().flex_none().child(r.author)] : []).concat([div().flex_none().child(r.ago)]),
            [],
            th,
          ).on_click(() => this.emit("pull", { n: r.number })),
        ),
      );
  }

  issues(s, th) {
    const p = th.colors;
    const l = s.issues;
    const st = this.listState(l, "circle-dot", "git.no_issues", th);
    if (st) return st;
    return hit("issues")
      .size_full()
      .overflow_y_scrollbar()
      .children(
        l.rows.map((r) =>
          this.listRow(
            `issue-${r.i}`,
            r.sel,
            ico("circle-dot", 16, p.st_done),
            r.title,
            [div().flex_none().child(`#${r.number}`)].concat(r.labels.map((x) => tag(x, "neutral", p))).concat([div().flex_none().child(r.ago)]),
            [
              btn(`start-issue-${r.i}`, t("git.start_task"), "secondary", true, th).on_click((_e, cx) => {
                cx.stop_propagation();
                this.emit("start_issue", { n: r.number });
              }),
            ],
            th,
          ).on_click(() => this.emit("issue", { n: r.number })),
        ),
      );
  }

  ci(s, th) {
    const p = th.colors;
    const l = s.ci;
    const st = this.listState(l, "play", "git.no_runs", th);
    if (st) return st;
    return hit("ci")
      .size_full()
      .overflow_y_scrollbar()
      .children(
        l.rows.map((r) => {
          const lead = r.status === "running" ? statusDot("working", p) : r.status === "failed" ? ico("x", 16, p.st_err) : ico("check", 16, p.st_done);
          const trailing = r.status === "failed" ? [btnIcon(`fix-ci-${r.i}`, "sparkles", t("git.fix_with_agent"), "secondary", true, th).on_click((_e, cx) => {
            cx.stop_propagation();
            this.emit("fix_ci", { id: r.id });
          })] : [];
          return this.listRow(`run-${r.i}`, r.sel, div().w(16).flex_none().flex().justify_center().child(lead), r.title, [div().flex_none().child(r.workflow), refChip(r.branch, false, th), div().flex_none().child(r.ago)], trailing, th).on_click(() =>
            this.emit("run", { id: r.id }),
          );
        }),
      );
  }

  // ---- detail panels -------------------------------------------------------------

  frame(p) {
    return col().w(PANEL_W).min_w(260).flex_shrink(1).h_full().border_l_1().border_color(p.sheet_line);
  }

  sidePanel(id, header, body, p) {
    return this.frame(p)
      .child(col().flex_none().px(20).pt(16).pb(12).gap(8).border_b_1().border_color(p.sheet_line).child(header))
      .child(div().id(id).flex_1().min_h_0().overflow_y_scrollbar().child(col().px(20).py(12).gap(16).children(body)));
  }

  titleBlock(title, url, meta, p) {
    return col()
      .gap(8)
      .child(
        row()
          .items_start()
          .gap(8)
          .child(div().flex_1().min_w_0().text_size(15).line_height("22px").font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(title))
          .child(iconButton("gh-open", "external-link", t("git.open_browser"), 24, 13, p).on_click(() => this.emit("open_url", { url }))),
      )
      .child(row().flex_wrap().gap(6).text_size(12).text_color(p.fg3).children(meta));
  }

  textBlock(text, p) {
    return text ? div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(text) : null;
  }

  comment(c, p, badge) {
    return col()
      .gap(6)
      .child(row().gap(8).text_size(12).child(person(c.author, 18)).child(div().font_weight(MEDIUM).text_color(p.fg).child(c.author)).when(!!badge, (d) => d.child(badge)).child(div().text_color(p.fg3).child(c.ago)))
      .when(!!c.body, (d) => d.child(this.textBlock(c.body, p)));
  }

  comments(list, p) {
    if (!list || list.length === 0) return null;
    return col().gap(10).child(sectionLabel(t("git.comments"), p)).children(list.map((c) => this.comment(c, p)));
  }

  panel(pn, th, cx) {
    const p = th.colors;
    if (pn.kind === "loading") return this.frame(p).p(20).child(busy(t("git.loading"), p));
    if (pn.kind === "failed") return this.frame(p).child(empty("github", pn.message, "", p));
    if (pn.kind === "pr") return this.prPanel(pn, th, cx);
    if (pn.kind === "issue") return this.issuePanel(pn, th);
    return this.runPanel(pn, th);
  }

  prPanel(d, th, cx) {
    const p = th.colors;
    const meta = [div().child(`#${d.number}`), tag(d.state, d.tone, p), div().child(d.author), refChip(d.head, false, th), ico("arrow-right", 12, p.fg4), refChip(d.base, false, th), nums(d.add, d.del, th)];
    let actions;
    if (d.acting) actions = busy(d.acting, p);
    else {
      actions = row().flex_wrap().gap(6);
      const a = d.actions;
      if (a.merge) {
        let m = col().child(
          row()
            .child(btnIcon("gp-merge", "git-merge", a.merge.label, "primary", true, th).on_click(() => this.emit("merge", { n: d.number, i: 0 })))
            .when(a.merge.methods.length > 1, (x) => x.child(iconButton("gp-merge-more", "chevron-down", t("pr.merge_method"), 26, 12, p).on_click((_e, cx) => toggleMenu(this, "merge", cx)))),
        );
        if (this.menu === "merge") m = m.child(viewMenu(this, cx, "merge", a.merge.methods.map((label, i) => menuRow(`gp-method-${i}`, null, label, th.colors).on_click(pick(this, () => this.emit("merge", { n: d.number, i })))), 220, th));
        actions = actions.child(m);
      }
      if (a.auto) actions = actions.child(btn(a.auto.id, a.auto.label, "secondary", true, th).on_click(() => this.emit("auto", { n: d.number })));
      if (a.ready) actions = actions.child(btn("gp-ready", t("pr.mark_ready"), "secondary", true, th).on_click(() => this.emit("ready", { n: d.number })));
      if (a.close) actions = actions.child(btn("gp-close", t("pr.close"), "ghost", true, th).on_click(() => this.emit("ask", { what: "close_pr", n: d.number })));
      if (a.reopen) actions = actions.child(btn("gp-reopen", t("pr.reopen"), "secondary", true, th).on_click(() => this.emit("reopen_pr", { n: d.number })));
      actions = actions.child(iconButton("gp-copy-link", "link", t("pr.copy_link"), 26, 13, p).on_click(() => this.emit("copy", { text: d.url })));
    }
    const header = col().gap(10).child(this.titleBlock(d.title, d.url, meta, p)).child(actions);
    const ck = d.checks;
    let checks = col()
      .gap(2)
      .child(
        row()
          .gap(6)
          .pb(4)
          .child(sectionLabel(t("git.checks"), p))
          .child(div().flex_1())
          .when(ck.passed > 0, (r) => r.child(tag(t("git.passed_n", { n: ck.passed }), "ok", p)))
          .when(ck.failed > 0, (r) => r.child(tag(t("git.failed_n", { n: ck.failed }), "err", p)))
          .when(ck.pending > 0, (r) => r.child(tag(t("git.pending_n", { n: ck.pending }), "neutral", p))),
      );
    if (ck.rows.length === 0) checks = checks.child(muted(t("git.no_checks"), p));
    ck.rows.forEach((c, i) => {
      const lead = c.outcome === "passed" ? ico("check", 14, p.st_done) : c.outcome === "failed" ? ico("x", 14, p.st_err) : c.outcome === "pending" ? statusDot("working", p) : ico("minus", 14, p.fg4);
      checks = checks.child(
        hit(`check-${i}`)
          .h(28)
          .flex()
          .flex_row()
          .items_center()
          .gap(8)
          .px(4)
          .rounded(6)
          .text_size(13)
          .text_color(p.fg)
          .when(!!c.url, (r) => r.cursor_pointer().hover((x) => x.bg(p.hover)).on_click(() => this.emit("open_url", { url: c.url })))
          .child(div().w(14).flex_none().flex().justify_center().child(lead))
          .child(div().flex_1().min_w_0().truncate().child(c.label)),
      );
    });
    let reviews = col().gap(10).child(sectionLabel(t("git.reviews"), p));
    if (d.reviews.length === 0) reviews = reviews.child(muted(t("git.no_reviews"), p));
    for (const r of d.reviews) reviews = reviews.child(this.comment(r, p, tag(r.badge, r.tone, p)));
    const body = [this.textBlock(d.body, p), checks, reviews, this.comments(d.comments, p)].filter((x) => !!x);
    return this.sidePanel("pr-detail", header, body, p);
  }

  issuePanel(d, th) {
    const p = th.colors;
    const meta = [div().child(`#${d.number}`), div().child(d.author), div().child(d.ago)].concat(d.labels.map((l) => tag(l, "neutral", p)));
    let actions = row()
      .flex_wrap()
      .gap(6)
      .child(btn("issue-start", t("git.start_task"), "primary", true, th).on_click(() => this.emit("start_issue", { n: d.number })));
    if (d.acting) actions = actions.child(busy(d.acting, p));
    else {
      actions = actions.child(btn("issue-edit", t("issue.edit"), "secondary", true, th).on_click(() => this.emit("issue_edit")));
      actions = d.open
        ? actions.child(btn("issue-close", t("issue.close"), "ghost", true, th).on_click(() => this.emit("ask", { what: "close_issue", n: d.number })))
        : actions.child(btn("issue-reopen", t("issue.reopen"), "secondary", true, th).on_click(() => this.emit("reopen_issue", { n: d.number })));
    }
    actions = actions.child(iconButton("issue-copy-link", "link", t("pr.copy_link"), 26, 13, p).on_click(() => this.emit("copy", { text: d.url })));
    const header = col().gap(12).child(this.titleBlock(d.title, d.url, meta, p)).child(actions);
    const body = [];
    if (d.editing) {
      const tk = `it-${d.number}-${d.edit_n}`;
      const bk = `ib-${d.number}-${d.edit_n}`;
      body.push(
        col()
          .gap(8)
          .child(field(this, tk, { value: d.edit_title }))
          .child(field(this, bk, { value: d.edit_body, multiline: true, rows: 4, max_rows: 16 }))
          .child(
            row()
              .gap(6)
              .child(div().flex_1())
              .child(btn("issue-edit-cancel", t("common.cancel"), "ghost", true, th).on_click(() => this.emit("issue_edit_cancel")))
              .child(btn("issue-edit-save", t("issue.save"), "primary", true, th).on_click(() => this.emit("issue_save", { n: d.number, title: fieldText(this, tk), body: fieldText(this, bk) }))),
          ),
      );
    } else if (d.body) body.push(this.textBlock(d.body, p));
    if (d.activity) {
      let c = col().gap(10).child(sectionLabel(t("issue.activity"), p));
      const a = d.activity;
      if (a.state === "loading") c = c.child(busy(t("git.loading"), p));
      else if (a.state === "error") c = c.child(muted(a.message, p));
      else if (a.items.length === 0) c = c.child(muted(t("pr.no_activity"), p));
      else
        for (const it of a.items) {
          if (it.comment) c = c.child(this.comment(it.comment, p));
          else c = c.child(row().gap(6).text_size(12).text_color(p.fg3).child(ico("dot", 12, p.fg4)).child(div().flex_none().font_weight(MEDIUM).text_color(p.fg2).child(it.actor)).child(div().min_w_0().truncate().child(it.what)).child(div().flex_none().child(it.ago)));
        }
      body.push(c);
    } else {
      const cm = this.comments(d.comments, p);
      if (cm) body.push(cm);
    }
    // Per issue: a comment begun on one is never shown (or sent) on the next.
    const ck = `ic-${d.number}-${d.comment_n}`;
    body.push(
      col()
        .gap(6)
        .child(field(this, ck, { multiline: true, rows: 3, max_rows: 10, placeholder: t("pr.comment") }))
        .child(row().child(div().flex_1()).child(btn("issue-comment", t("pr.comment"), "primary", true, th).on_click(() => this.emit("comment", { n: d.number, text: fieldText(this, ck) })))),
    );
    return this.sidePanel("issue-detail", header, body, p);
  }

  runPanel(d, th) {
    const p = th.colors;
    const meta = [tag(d.state, d.tone, p), div().child(d.workflow), refChip(d.branch, false, th), div().child(d.event), div().child(d.ago)];
    const header = col()
      .gap(12)
      .child(this.titleBlock(d.title, d.url, meta, p))
      .when(d.failed, (c) => c.child(row().child(btnIcon("run-fix", "sparkles", t("git.fix_with_agent"), "primary", true, th).on_click(() => this.emit("fix_ci", { id: d.id })))));
    let log;
    if (d.log.kind === "busy") log = busy(t("git.loading"), p);
    else if (d.log.kind === "muted") log = muted(d.log.text, p);
    else
      log = col()
        .gap(8)
        .child(sectionLabel(t("git.failed_log"), p))
        .child(div().rounded(8).bg(p.term_bg).border_1().border_color(p.card_line).px(12).py(10).font_family(th.fonts.mono).text_size(11).line_height("16px").text_color(p.fg2).child(d.log.text));
    return this.sidePanel("run-detail", header, [log], p);
  }
}
