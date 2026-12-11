// Search in files (the code viewer's side, Ctrl+Shift+F; Find in Folder):
// the query with match case / whole word / regex toggles, include and
// exclude globs behind a disclosure, the folder it is limited to, and the
// matches grouped by file (a file folds; a match opens the file there).
// Typing searches again after a short pause; Escape goes back to the files.
//
// Rust (`editor/search.rs`) runs the search; the rows come from the
// `search.rows` query whenever `rows_rev` moves on (a long result list is
// not copied every frame), and the list is virtual.
//
// Props: see `Props` in `editor/search.rs`. Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Scrollbar, v_virtual_list } from "gpui-base";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { SEMIBOLD, col, field, ico, iconButton, probe, row, withAlpha } from "../lib/kit.js";

const FILE_H = 26;
const MATCH_H = 24;

export default class FileSearch extends Surface {
  setup() {
    this.rows = [];
    this.rev = null;
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  toggle(id, label, tip, on, which, p) {
    return probe(div().id(id), id)
      .h(22)
      .min_w(22)
      .px(4)
      .flex()
      .items_center()
      .justify_center()
      .rounded(4)
      .cursor_pointer()
      .flex_none()
      .font_family(this.theme().fonts.mono)
      .text_size(11)
      .when(on, (d) => d.bg(p.accent_soft).text_color(p.accent_text))
      .when(!on, (d) => d.text_color(p.fg3).hover((s) => s.bg(p.hover).text_color(p.fg2)))
      .child(label)
      .tooltip(tip)
      .on_click(() => this.do("toggle", { which }));
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.owner === undefined) return div();
    if (this.rev !== s.rows_rev) {
      this.rev = s.rows_rev;
      this.rows = this.query("search.rows", { owner: s.owner }) ?? [];
    }
    const head = row()
      .h(36)
      .flex_none()
      .px(10)
      .gap(6)
      .child(div().flex_1().text_size(12).font_weight(SEMIBOLD).text_color(p.fg2).child(t("search.title")))
      .child(iconButton("se-filters", "ellipsis", t("search.filters"), 24, 14, p, () => this.do("filters")))
      .child(iconButton("se-close", "x", t("search.back"), 24, 14, p, () => this.do("close")));
    const query = row()
      .gap(4)
      .child(
        div()
          .flex_1()
          .min_w_0()
          .child(
            field(this, "se-query", {
              value: s.query,
              rev: s.query_rev,
              focus: s.focus_n || null,
              autofocus: true,
              placeholder: t("search.placeholder"),
              h: 28,
              id: "se-query",
              onChange: (text) => this.do("query", { text }),
              onEnter: () => this.do("run"),
              onEscape: () => this.do("close"),
            }),
          ),
      )
      .child(
        row()
          .gap(2)
          .flex_none()
          .child(this.toggle("se-case", "Aa", t("search.case"), s.case, 0, p))
          .child(this.toggle("se-word", "ab", t("search.word"), s.word, 1, p))
          .child(this.toggle("se-regex", ".*", t("search.regex"), s.regex, 2, p)),
      );
    const controls = col()
      .px(10)
      .gap(6)
      .flex_none()
      .child(query)
      .when(!!s.scope, (d) =>
        d.child(
          row()
            .gap(6)
            .min_w_0()
            .text_size(12)
            .text_color(p.fg3)
            .child(ico("folder", 12, p.fg3))
            .child(div().flex_1().min_w_0().truncate().child(s.scope).tooltip(s.scope))
            .child(iconButton("se-scope-x", "x", t("search.all_files"), 20, 12, p, () => this.do("all_files"))),
        ),
      )
      .when(s.filters, (d) =>
        d
          .child(field(this, "se-include", { placeholder: t("search.include"), h: 28, onChange: (text) => this.do("include", { text }), onEnter: () => this.do("run"), onEscape: () => this.do("close") }))
          .child(field(this, "se-exclude", { placeholder: t("search.exclude"), h: 28, onChange: (text) => this.do("exclude", { text }), onEnter: () => this.do("run"), onEscape: () => this.do("close") })),
      );
    const status = s.status ? div().px(12).pt(6).flex_none().text_size(12).line_height("18px").text_color(s.status.error ? p.st_err : p.fg3).whitespace_normal().child(s.status.text) : null;
    const rows = this.rows;
    const sizes = rows.map((r) => (r.kind === "file" ? FILE_H : MATCH_H));
    const list =
      rows.length === 0
        ? div().flex_1()
        : div()
            .flex_1()
            .min_h_0()
            .relative()
            .pt(4)
            .child(
              v_virtual_list("search-results", rows.length, sizes, (i) => (rows[i].kind === "file" ? `f:${rows[i].path}` : `m:${rows[i].path}:${rows[i].line}:${rows[i].col}:${i}`), (range) =>
                rows.slice(range.start, range.end).map((r, k) => (r.kind === "file" ? this.fileRow(r, range.start + k, p) : this.matchRow(r, range.start + k, th))),
              ).size_full(),
            )
            .child(Scrollbar.vertical("search-results").absolute().inset_0());
    return probe(col().id("search-panel"), "search-panel").size_full().child(head).child(controls).when(!!status, (d) => d.child(status)).child(list);
  }

  fileRow(r, i, p) {
    return div()
      .id(`sf-${i}`)
      .h(FILE_H)
      .px(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(6)
      .cursor_pointer()
      .whitespace_nowrap()
      .hover((s) => s.bg(p.hover))
      .child(ico(r.open ? "chevron-down" : "chevron-right", 12, p.fg4))
      .child(div().flex_shrink(0).max_w(180).truncate().text_size(13).text_color(p.fg).child(r.name))
      .child(div().flex_1().min_w_0().truncate().text_size(11).text_color(p.fg3).child(r.dir))
      .child(div().flex_none().px(6).rounded(8).bg(p.bg_sunk).text_size(11).text_color(p.fg3).child(String(r.n)))
      .tooltip(r.path)
      .on_click(() => this.do("fold", { path: r.path }));
  }

  matchRow(r, i, th) {
    const p = th.colors;
    const mono = th.fonts.mono;
    return probe(div().id(`sm-${i}`), `sm-${i}`)
      .h(MATCH_H)
      .pl(28)
      .pr(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .cursor_pointer()
      .whitespace_nowrap()
      .overflow_hidden()
      .hover((s) => s.bg(p.hover))
      .child(div().flex_none().w(28).text_right().font_family(mono).text_size(11).text_color(p.fg4).child(String(r.line)))
      .child(
        row()
          .flex_1()
          .min_w_0()
          .overflow_hidden()
          .font_family(mono)
          .text_size(12)
          .text_color(p.fg2)
          .child(div().flex_shrink(1).min_w_0().max_w(120).overflow_hidden().whitespace_nowrap().child(r.pre))
          .child(div().flex_none().rounded(2).bg(withAlpha(p.st_wait, 0.35)).font_weight(SEMIBOLD).text_color(p.fg).child(r.hit))
          .child(div().flex_1().min_w_0().truncate().child(r.post)),
      )
      .tooltip(`${r.pre}${r.hit}${r.post}`.trim())
      .on_click(() => this.do("open", { path: r.path, line: r.line, col: r.col }));
  }
}
