// The Changes panel: Source Control for one checkout, beside a session
// (a 336 px column) or as Git › Changes (wide: files and commit area on the
// left, the diff beside them). Header (title, +/−, the PR chip, tree / list,
// refresh, open in the code viewer, close), a task folder's members, the
// Changes / Pull request tabs, then the commit area, the conflict row,
// linked work, review notes, the files and the diff — or the Create PR
// composer, the pull request page, the All repos list. Dialogs: conflict
// review, action recipes (the confirmation is the app's `confirm`).
//
// Props are the model `ChangesPanel` builds (`agents/changes/model.rs`);
// every click is an `op` it runs. Rust draws the diff (`ch_diff`) and keeps
// its keys (`ch_keys`); its text selection stays apart from the chat's.

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { SEMIBOLD, chip, col, empty, ico, iconButton, row, seg, segmented, statusDot, toneColor, trustHint, withTip } from "../lib/kit.js";
import { nums, scrollBox } from "../lib/session.js";
import { conflictsView, membersBar, membersOverview, recipesView } from "../changes/dialogs.js";
import { ctxMenu, diffColumn, fileList } from "../changes/files.js";
import { prPage } from "../changes/pr.js";
import { commitArea, conflictRow, notesShelf, prComposer, refs } from "../changes/scm.js";

export default class Changes extends Surface {
  setup() {
    this.menuN = 0;
  }

  op(name, payload) {
    this.emit("op", { op: name, ...(payload ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const m = this.props();
    this.p = m.p;
    if (m.p === undefined) return div();
    const header = this.header(m, th);
    let body;
    // Not trusted: no git read here, the way to trust it instead.
    if (m.trust_hint) body = trustHint("ch-trust", th, () => this.op("trust"));
    else if (m.body === "members") body = membersOverview(this, m.members, th);
    else if (m.body === "pr") body = prPage(this, cx, m, th);
    else if (m.body === "composer") body = prComposer(this, cx, m.composer, th);
    else {
      let list;
      if (m.empty) list = div().flex_1().child(empty("git-commit-horizontal", m.loading ? t("git.loading_changes") : t("changes.none"), "", p));
      else if (m.wide) list = div().id("ch-files").flex_1().min_h_0().overflow_y_scrollbar().child(fileList(this, m, th));
      else
        list = col()
          .flex_1()
          .min_h_0()
          // As tall as its files, at most 260 px (then it scrolls): the
          // diff under it gets the rest.
          .child(div().flex_none().border_b_1().border_color(p.sheet_line).child(scrollBox(`ch-files-${m.p}`, { max_h: 260 }).child(fileList(this, m, th))))
          .child(diffColumn(this, cx, m, th));
      body = col()
        .flex_1()
        .min_h_0()
        .when(!!m.commit, (d) => d.child(commitArea(this, cx, m.commit, th)))
        .when(!!m.conflict, (d) => d.child(conflictRow(this, m.conflict, th)))
        .when(!!m.refs, (d) => d.child(refs(this, m.refs, th)))
        .when(m.notes.items.length > 0, (d) => d.child(notesShelf(this, cx, m.notes, th)))
        .child(list);
    }
    const tabs =
      m.tab_pr === null || m.tab_pr === undefined
        ? null
        : row()
            .flex_none()
            .px(12)
            .py(8)
            .child(
              segmented(p)
                .child(seg("sc-tab-changes", t("changes.title"), !m.tab_pr, th).on_click(() => this.op("tab", { pr: false })))
                .child(seg("sc-tab-pr", t("sc.pr_tab"), m.tab_pr, th).on_click(() => this.op("tab", { pr: true }))),
            );
    const overlays = [];
    if (m.conflicts) overlays.push(conflictsView(this, cx, m.conflicts, th, m.win));
    if (m.recipes) overlays.push(recipesView(this, cx, m.recipes, th, m.win));
    if (m.ctx) overlays.push(ctxMenu(this, cx, m.ctx, th));
    const left = col()
      .h_full()
      .child(header)
      .when(!!m.members, (d) => d.child(membersBar(this, m.members, th)))
      .when(!!tabs, (d) => d.child(tabs))
      .child(body);
    if (m.wide) {
      let side;
      if (m.body === "pr") side = m.pr.sub === "files" && m.pr.file_sel ? div().flex_1().min_w_0().h_full().flex().child(nativeDiff(m, "pr_side")) : div();
      else if (m.empty || m.trust_hint) side = div();
      else side = div().flex_1().min_w_0().h_full().flex().flex_col().child(diffColumn(this, cx, m, th));
      return row().size_full().items_start().bg(p.sheet).child(left.w(380).flex_none().border_r_1().border_color(p.sheet_line)).child(side).children(overlays);
    }
    return left.w(336).flex_none().border_l_1().border_color(p.sheet_line).bg(p.sheet).children(overlays);
  }

  header(m, th) {
    const p = th.colors;
    let chipEl = null;
    if (m.pr_chip) {
      const c = m.pr_chip;
      const mark = c.checks === "failed" ? ico("x", 12, p.st_err) : c.checks === "running" ? statusDot("working", p) : c.checks === "passed" ? ico("check", 12, p.st_done) : null;
      chipEl = withTip(chip("sc-pr-chip", `#${c.n}`, "git-pull-request", true, th.colors, toneColor(c.tone, p)).when(!!mark, (d) => d.child(mark)), t("sc.pr_tab")).on_click(() => this.op("tab", { pr: true }));
    }
    return row()
      .h(40)
      .flex_none()
      .pl(16)
      .pr(8)
      .gap(8)
      .border_b_1()
      .border_color(p.sheet_line)
      .child(div().flex_none().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("changes.title")))
      .child(nums(m.added, m.removed, th))
      .child(div().flex_1())
      .when(!!chipEl, (d) => d.child(chipEl))
      .child(iconButton("ch-tree", m.tree ? "list" : "folder-tree", m.tree ? t("sc.view_list") : t("sc.view_tree"), 28, 14, p).on_click(() => this.op("tree")))
      .child(iconButton("ch-refresh", "refresh-cw", t("common.refresh"), 28, 14, p).on_click(() => this.op("refresh")))
      .when(!m.wide, (d) =>
        d
          .child(iconButton("ch-open", "external-link", t("session.open_code"), 28, 14, p).on_click(() => this.op("open")))
          .child(iconButton("ch-close", "x", `${t("common.close")} · Ctrl \\`, 28, 14, p).on_click(() => this.op("close"))),
      );
  }
}

function nativeDiff(m, which) {
  return div().flex_1().min_w_0().h_full().flex().child(Native.new(`ch-${which}`, { kind: "ch_diff", p: m.p, which }));
}

