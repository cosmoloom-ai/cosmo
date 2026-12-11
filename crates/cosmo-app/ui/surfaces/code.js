// The code viewer (a session's Code, Project › Code, a file tab): the file
// tree (or Search in files) on the left, the open file on the right with
// its bar (breadcrumb, Preview / Source, Table / Source, zoom, File / Diff,
// open outside, more), the changed-on-disk banner, the editor or a viewer
// (Markdown with its contents, image, table, notebook, PDF text, diff) and
// the status line (blame, autosave paused, line and column, line ending,
// wrap). Lines selected and sent to an agent get the send box under them.
//
// Rust (`agents/code.rs`, `editor/tree.rs`) keeps the files, the editor,
// saving and sending; its natives draw what a script cannot (`code_frame`,
// `code_editor`, `code_markdown`, `code_image`, `code_diff`, `code_csv`,
// `pdf`, `code_confirm`, `tree_drag`, `tree_root`). The tree's
// rows come from the `code.tree` query whenever `side.tree_sig` moves on,
// and the list is virtual.
//
// Props: see `CodeProps` in `agents/code.rs`. Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Scrollbar, v_virtual_list } from "gpui-base";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, MEDIUM, QUICK, SEMIBOLD, agentGlyph, btn, btnIcon, col, crewGlyph, empty, enter, fade, field, fieldText, float, floatMenu, ico, iconButton, kbd, labeled, layer, menuLabel, menuRow, menuSep, modal, probe, row, sectionLabel, seg, segmented, shield, statusDot, withTip } from "../lib/kit.js";
import { view } from "../lib/tasks.js";
import { strong, vsep } from "../lib/work.js";

const ROW = 29;

export default class Code extends Surface {
  setup() {
    this.rows = [];
    this.sig = null;
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  native(kind, extra) {
    return Native.new(`${kind}-${this.s.owner}`, { kind, owner: this.s.owner, ...(extra ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.owner === undefined) return div();
    this.s = s;
    const main = col()
      .flex_1()
      .min_w_0()
      .h_full()
      .relative()
      .when(!!s.bar, (d) => d.child(this.bar(s, th, cx)))
      .when(s.banner !== null && s.banner !== undefined, (d) => d.child(this.banner(s.banner, th)))
      .child(div().flex_1().min_h_0().flex().flex_col().child(this.body(s.body, th, cx)))
      .when(!!s.status, (d) => d.child(this.statusLine(s.status, th)))
      .when(!!s.send, (d) => d.child(this.sendBox(s.send, th, cx)));
    return this.native("code_frame")
      .child(div().size_full().flex().flex_row().bg(p.sheet).when(!!s.side, (d) => d.child(this.side(s.side, th, cx))).child(main))
      .when(!!s.quick, (d) => d.child(div().absolute().size(0).child(view(s.quick))))
      .when(!!s.formatter, (d) => d.child(this.formatter(s.formatter, th, cx)))
      .when(!!s.menu, (d) => d.child(this.treeMenu(s.menu, th, cx)))
      .when(s.confirm, (d) => d.child(this.native("code_confirm")));
  }

  // ---- the tree ------------------------------------------------------------------

  side(side, th, cx) {
    const p = th.colors;
    if (side.search) {
      return probe(div().id("cv-side"), "cv-side").w(280).h_full().flex_none().border_r_1().border_color(p.sheet_line).child(view(side.search));
    }
    if (this.sig !== side.tree_sig) {
      this.sig = side.tree_sig;
      this.rows = this.query("code.tree", { owner: this.s.owner }) ?? [];
    }
    const rows = this.rows;
    const toolbar = row()
      .h(36)
      .flex_none()
      .pl(16)
      .pr(6)
      .gap(2)
      .child(div().flex_1().text_size(12).font_weight(SEMIBOLD).text_color(p.fg2).child(t("code.files")))
      .child(iconButton("ft-new-file", "file-plus", t("code.new_file"), 24, 14, p, () => this.do("tree_new", { folder: false })))
      .child(iconButton("ft-new-folder", "folder-plus", t("code.new_folder"), 24, 14, p, () => this.do("tree_new", { folder: true })))
      .child(iconButton("ft-search", "search", t("code.search_files"), 24, 14, p, () => this.do("search")))
      .child(iconButton("ft-refresh", "refresh-cw", t("common.refresh"), 24, 14, p, () => this.do("refresh")))
      .child(iconButton("ft-collapse", "chevrons-up-down", t("code.collapse_all"), 24, 14, p, () => this.do("collapse")));
    const list = div()
      .id("cv-tree")
      .flex_1()
      .min_h_0()
      .relative()
      .px(8)
      .on_mouse_down("right", (e) => this.do("tree_menu", { path: null, dir: true, x: e.position.x, y: e.position.y }))
      .child(
        v_virtual_list("cv-tree-rows", rows.length, rows.map(() => ROW), (i) => this.rowKey(rows[i]), (range) => rows.slice(range.start, range.end).map((r) => this.treeRow(r, th))).size_full(),
      )
      .child(Scrollbar.vertical("cv-tree-rows").absolute().inset_0());
    return probe(div().id("cv-side"), "cv-side")
      .w(240)
      .h_full()
      .flex_none()
      .flex()
      .flex_col()
      .border_r_1()
      .border_color(p.sheet_line)
      .child(toolbar)
      .child(this.native("tree_root").child(list));
  }

  rowKey(r) {
    return r.kind === "inline" ? `inline-${r.n}` : `${r.kind}:${r.path}`;
  }

  treeRow(r, th) {
    const p = th.colors;
    const indent = 8 + r.depth * 16;
    if (r.kind === "inline") {
      return div()
        .h(ROW)
        .pb(1)
        .child(
          row()
            .h(28)
            .pl(indent + (r.folder ? 0 : 24))
            .pr(4)
            .gap(6)
            .when(r.folder, (d) => d.child(div().w(12).flex_none()).child(ico("folder", 14, p.fg4)))
            .child(
              div()
                .flex_1()
                .min_w_0()
                .child(
                  field(this, `inline-${r.n}`, {
                    value: r.value,
                    autofocus: true,
                    select_all: r.rename,
                    h: 24,
                    id: "cv-inline",
                    onEnter: (text) => this.do("inline_done", { text }),
                    onEscape: () => this.do("inline_cancel"),
                    onBlur: () => this.do("inline_cancel"),
                  }),
                ),
            ),
        );
    }
    const menu = (e, cx) => {
      cx.stop_propagation();
      this.do("tree_menu", { path: r.path, dir: r.kind === "dir", x: e.position.x, y: e.position.y });
    };
    let el;
    if (r.kind === "dir") {
      el = probe(div().id(`cv-d-${r.path}`), `cv-d-${r.path}`)
        .h(28)
        .pl(indent)
        .pr(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(6)
        .rounded(6)
        .cursor_pointer()
        .text_size(13)
        .text_color(p.fg2)
        .whitespace_nowrap()
        .when(r.picked, (d) => d.bg(p.hover))
        .hover((s) => s.bg(p.hover).text_color(p.fg))
        .child(ico(r.open ? "chevron-down" : "chevron-right", 12, p.fg4))
        .child(ico(r.open ? "folder-open" : "folder", 14, p.fg4))
        .child(div().min_w_0().truncate().child(r.name))
        .tooltip(r.path)
        .on_click(() => this.do("dir", { path: r.path }))
        .on_mouse_down("right", menu);
    } else {
      const tone = r.tone ? p[r.tone] : null;
      el = probe(div().id(`cv-f-${r.path}`), `cv-f-${r.path}`)
        .h(28)
        .pl(indent + 24)
        .pr(8)
        .flex()
        .flex_row()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(13)
        .whitespace_nowrap()
        .when(r.sel, (d) => d.bg(p.sel).text_color(p.accent_text))
        .when(!r.sel, (d) => d.text_color(tone ?? p.fg2).hover((s) => s.bg(p.hover)))
        .child(div().flex_1().min_w_0().truncate().child(r.name))
        .when(!!r.status, (d) => d.child(div().flex_none().pl(6).font_family(th.fonts.mono).text_size(11).font_weight(SEMIBOLD).text_color(tone ?? p.fg3).child(r.status)))
        .tooltip(r.path)
        .on_click(() => this.do("file", { path: r.path }))
        .on_mouse_down("right", menu);
    }
    return div()
      .h(ROW)
      .pb(1)
      .child(Native.new(`tree-drag-${r.path}`, { kind: "tree_drag", owner: this.s.owner, path: r.path, dir: r.kind === "dir" }).child(el));
  }

  treeMenu(m, th, cx) {
    const p = th.colors;
    const mac = this.s.mac;
    const op = (what) => () => this.do("tree", { what });
    const items = [];
    if (m.dir) {
      items.push(menuRow("tm-new-file", "file-plus", t("code.new_file"), p).on_click(op("new_file")));
      items.push(menuRow("tm-new-folder", "folder-plus", t("code.new_folder"), p).on_click(op("new_folder")));
      items.push(menuRow("tm-find", "folder-search", t("code.find_in_folder"), p, { trail: kbd(mac ? "Cmd Shift F" : "Ctrl Shift F", th) }).on_click(op("find")));
    }
    if (m.path) {
      if (!m.dir) items.push(menuRow("tm-open", "file-text", t("code.open"), p).on_click(op("open")));
      if (items.length) items.push(menuSep(p));
      items.push(menuRow("tm-rename", "pencil", t("code.rename"), p).on_click(op("rename")));
      items.push(menuRow("tm-delete", "trash", t("common.delete"), p).on_click(op("delete")));
      items.push(menuSep(p));
      items.push(menuRow("tm-copy-path", "copy", t("code.copy_path"), p).on_click(op("copy_path")));
      items.push(menuRow("tm-copy-rel", "copy", t("code.copy_relative_path"), p, { trail: kbd(mac ? "Cmd Alt Shift C" : "Ctrl Alt Shift C", th) }).on_click(op("copy_rel")));
      items.push(menuRow("tm-reveal", "folder-open", m.reveal, p).on_click(op("reveal")));
    }
    return floatMenu(this, cx, "cv-tree-menu", items, 240, th, () => this.do("tree_menu_close"), { at: { x: m.x, y: m.y }, priority: 3 });
  }

  // ---- the bar, banner and status line -----------------------------------------------

  bar(s, th, cx) {
    const p = th.colors;
    const b = s.bar;
    // The file's name keeps its room: the folders before it give way first
    // (they shrink twenty times as fast), then the name is cut with an
    // ellipsis (whole in the hover label).
    let crumb = row().gap(4).min_w_0().overflow_hidden().text_size(13).text_color(p.fg3).whitespace_nowrap().child(div().flex_shrink(20).min_w(0).truncate().child(b.root));
    b.parts.forEach((part, i) => {
      crumb = crumb.child(ico("chevron-right", 12, p.fg4));
      crumb = crumb.child(i + 1 === b.parts.length ? strong(part, p).flex_shrink(1).min_w(0).max_w(280).truncate() : div().flex_shrink(20).min_w(0).truncate().child(part));
    });
    const more = s.more ? this.moreMenu(s.more, th, cx) : null;
    // In a narrow viewer the controls move to a second line (on the right)
    // rather than leave the path no room.
    const controls = row()
      .flex_none()
      .ml_auto()
      .gap(8)
      .when(b.md !== null && b.md !== undefined, (d) =>
        d.child(
          segmented(p)
            .child(seg("cv-md-preview", t("code.preview"), b.md, th).on_click(() => this.do("md", { preview: true })))
            .child(seg("cv-md-source", t("code.source"), !b.md, th).on_click(() => this.do("md", { preview: false }))),
        ),
      )
      .when(b.csv !== null && b.csv !== undefined, (d) =>
        d.child(
          segmented(p)
            .child(seg("cv-csv-table", t("code.table"), !b.csv, th).on_click(() => this.do("csv", { raw: false })))
            .child(seg("cv-csv-raw", t("code.source"), b.csv, th).on_click(() => this.do("csv", { raw: true }))),
        ),
      )
      .when(!!b.zoom, (d) =>
        d
          .child(iconButton("cv-zoom-out", "minus", t("code.zoom_out"), 28, 14, p, () => this.do("zoom", { by: -1 })))
          .child(btn("cv-zoom-fit", b.zoom, "ghost", true, th).min_w(48).justify_center().on_click(() => this.do("zoom", { by: 0 })))
          .child(iconButton("cv-zoom-in", "plus", t("code.zoom_in"), 28, 14, p, () => this.do("zoom", { by: 1 }))),
      )
      .when(!!b.stat, (d) =>
        d
          .child(
            row()
              .gap(6)
              .flex_none()
              .font_family(th.fonts.mono)
              .text_size(11)
              .font_weight(MEDIUM)
              .child(div().text_color(p.add).child(`+${b.stat[0]}`))
              .child(div().text_color(p.del).child(`−${b.stat[1]}`)),
          )
          .child(
            segmented(p)
              .child(seg("cv-file", t("code.file"), !b.diff, th).on_click(() => this.do("diff", { on: false })))
              .child(seg("cv-diff", t("code.diff"), b.diff, th).on_click(() => this.do("diff", { on: true }))),
          ),
      )
      .child(iconButton("cv-ext", "external-link", t("code.open_external"), 28, 14, p, () => this.do("external")))
      .child(col().child(iconButton("cv-more", "ellipsis", t("code.more"), 28, 14, p, () => this.do("more"))).when(!!more, (d) => d.child(more)));
    return row()
      .min_h(44)
      .flex_none()
      .flex_wrap()
      .pl(s.in_session ? 8 : 16)
      .pr(12)
      .py(4)
      .gap_x(8)
      .gap_y(2)
      .border_b_1()
      .border_color(p.sheet_line)
      .child(
        row()
          .flex_1()
          .min_w(200)
          .h(36)
          .gap(8)
          .when(s.in_session, (d) => d.child(iconButton("cv-chat", "message-square", t("session.chat"), 28, 14, p, () => this.do("chat"))))
          .child(div().flex_1().min_w_0().child(crumb.tooltip(b.full))),
      )
      .child(row().h(36).flex_none().ml_auto().child(controls));
  }

  moreMenu(m, th, cx) {
    const p = th.colors;
    const check = (id, label, on, which, hint) => menuRow(id, null, label, p, { trail: hint ? kbd(hint, th) : null, selected: on }).on_click(() => this.do("setting", { which }));
    const items = [
      check("cm-wrap", t("code.word_wrap"), m.wrap, "wrap", "Alt Z"),
      check("cm-final", t("code.final_newline"), m.final_newline, "final"),
      menuLabel(t("code.eol"), p),
      check("cm-eol-auto", t("code.eol_auto"), m.eol === "auto", "eol_auto"),
      check("cm-eol-lf", "LF", m.eol === "lf", "eol_lf"),
      check("cm-eol-crlf", "CRLF", m.eol === "crlf", "eol_crlf"),
      menuSep(p),
      check("cm-format", t("code.format_on_save"), m.format_on_save, "format"),
      menuRow("cm-formatter", null, t("code.formatter"), p).on_click(() => this.do("formatter")),
      menuSep(p),
      menuRow("cm-copy-path", null, t("code.copy_path"), p).on_click(() => this.do("copy_path", { relative: false })),
      menuRow("cm-copy-rel", null, t("code.copy_relative_path"), p).on_click(() => this.do("copy_path", { relative: true })),
      menuRow("cm-reveal", null, m.reveal, p).on_click(() => this.do("reveal")),
    ];
    return floatMenu(this, cx, "cv-more-menu", items, 250, th, () => this.do("more_close"), { priority: 3 });
  }

  banner(comparing, th) {
    const p = th.colors;
    return row()
      .h(40)
      .flex_none()
      .px(16)
      .gap(8)
      .bg(p.st_wait_soft)
      .border_b_1()
      .border_color(p.sheet_line)
      .child(ico("triangle-alert", 14, p.st_wait_text))
      .child(withTip(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.st_wait_text).child(t("code.changed_on_disk")), t("code.changed_on_disk")))
      .child(btn("cv-cmp", comparing ? t("code.hide_compare") : t("code.compare"), "ghost", true, th).on_click(() => this.do("banner", { action: 0 })))
      .child(btn("cv-reload", t("code.reload"), "ghost", true, th).on_click(() => this.do("banner", { action: 1 })))
      .child(btn("cv-keep", t("code.keep"), "ghost", true, th).on_click(() => this.do("banner", { action: 2 })))
      .child(btn("cv-overwrite", t("code.overwrite"), "secondary", true, th).on_click(() => this.do("banner", { action: 3 })));
  }

  statusLine(st, th) {
    const p = th.colors;
    const blame = st.blame
      ? probe(div().id("cv-blame"), "cv-blame")
          .flex()
          .flex_row()
          .items_center()
          .gap(4)
          .min_w_0()
          .cursor_pointer()
          .hover((s) => s.text_color(p.fg))
          .child(ico("git-commit-horizontal", 12, p.fg4))
          .child(div().min_w_0().truncate().child(st.blame.text))
          .tooltip(st.blame.tip)
          .on_click(() => this.do("blame", { sha: st.blame.sha }))
      : null;
    return row()
      .h(24)
      .flex_none()
      .px(12)
      .gap(14)
      .border_t_1()
      .border_color(p.sheet_line)
      .text_size(11)
      .text_color(p.fg3)
      .whitespace_nowrap()
      .child(div().flex_1().min_w_0().flex().when(!!blame, (d) => d.child(blame)))
      .when(st.paused, (d) => d.child(div().text_color(p.st_wait_text).child(t("code.autosave_paused"))))
      .child(div().child(st.pos))
      .child(div().child(st.eol))
      .child(
        probe(div().id("cv-wrap"), "cv-wrap")
          .cursor_pointer()
          .hover((s) => s.text_color(p.fg))
          .when(st.wrap, (d) => d.text_color(p.fg2))
          .child(t("code.wrap"))
          .on_click(() => this.do("setting", { which: "wrap" })),
      );
  }

  // ---- the body ------------------------------------------------------------------------

  body(b, th, cx) {
    const p = th.colors;
    switch (b.kind) {
      case "empty":
        return empty("file-code", t("code.pick"), t("code.pick_hint"), p);
      case "unreadable":
        return empty("file", t("code.unreadable"), "", p);
      case "diff":
        return this.native("code_diff");
      case "image":
        return this.native("code_image");
      case "editor":
        return this.native("code_editor");
      case "view":
        return div().flex_1().min_h_0().flex().child(view(b.key));
      case "markdown":
        return this.markdown(b, th);
      case "csv":
        return this.csv(b, th, cx);
      case "pdf":
        return this.pdf(b, th);
      case "pdf_error":
        return col().size_full().items_center().justify_center().gap(12).child(div().h(140).child(empty("file", t(b.key), t("pdf.use_viewer"), p))).child(this.pdfOpen(th));
      default:
        return div().flex_1();
    }
  }

  markdown(b, th) {
    const p = th.colors;
    const toc = b.toc.length
      ? probe(div().id("md-toc"), "md-toc")
          .w(220)
          // A narrow viewer keeps most of its width for the text.
          .max_w("34%")
          .h_full()
          .flex_none()
          .border_l_1()
          .border_color(p.sheet_line)
          .overflow_y_scroll()
          .child(
            col()
              .p(8)
              .gap(1)
              .child(div().px(8).pb(6).child(sectionLabel(t("md.contents"), p)))
              .children(
                b.toc.map((h, i) =>
                  probe(div().id(`toc-${i}`), `toc-${i}`)
                    .h(24)
                    .pl(8 + h.indent * 12)
                    .pr(8)
                    .flex()
                    .items_center()
                    .rounded(4)
                    .cursor_pointer()
                    .text_size(12)
                    .text_color(p.fg2)
                    .whitespace_nowrap()
                    .hover((s) => s.bg(p.hover).text_color(p.fg))
                    .child(div().min_w_0().truncate().child(h.text))
                    .tooltip(h.text)
                    .on_click(() => this.do("toc", { i })),
                ),
              ),
          )
      : null;
    return col()
      .flex_1()
      .min_h_0()
      .when(b.front !== null && b.front !== undefined, (d) =>
        d.child(
          row()
            .h(28)
            .flex_none()
            .px(16)
            .gap(6)
            .child(div().flex_1())
            .child(btn("cv-front", b.front ? t("code.hide_front_matter") : t("code.show_front_matter"), "ghost", true, th).on_click(() => this.do("front"))),
        ),
      )
      .child(
        row()
          .flex_1()
          .min_h_0()
          .items_start()
          .child(div().flex_1().min_w_0().h_full().child(this.native("code_markdown")))
          .when(!!toc, (d) => d.child(toc)),
      );
  }

  csv(b, th, cx) {
    const p = th.colors;
    const menuBtn = (id, label, which) => {
      const open = b.menu === which;
      const items = !open
        ? []
        : which === "rows"
          ? [
              this.csvItem("csv-row-above", "csv.insert_row_above", b.editable, "row_above", p),
              this.csvItem("csv-row-below", "csv.insert_row_below", b.editable, "row_below", p),
              this.csvItem("csv-row-delete", "csv.delete_row", b.row_delete, "row_delete", p),
            ]
          : which === "columns"
            ? [
                this.csvItem("csv-col-before", "csv.insert_column_before", b.editable, "col_before", p),
                this.csvItem("csv-col-after", "csv.insert_column_after", b.editable, "col_after", p),
                this.csvItem("csv-col-left", "csv.move_column_left", b.col_left, "col_left", p),
                this.csvItem("csv-col-right", "csv.move_column_right", b.col_right, "col_right", p),
                this.csvItem("csv-col-delete", "csv.delete_column", b.col_delete, "col_delete", p),
              ]
            : [
                this.csvItem("csv-sort-asc", "csv.sort_ascending", true, "sort_asc", p),
                this.csvItem("csv-sort-desc", "csv.sort_descending", true, "sort_desc", p),
                this.csvItem("csv-sort-none", "csv.original_order", b.sorted, "sort_none", p),
              ];
      return col()
        .child(btn(id, label, "ghost", true, th).on_click(() => this.do("csv_menu", { which })))
        .when(open, (d) => d.child(floatMenu(this, cx, `${id}-m`, items, 220, th, () => this.do("csv_menus_close"), { priority: 3 })));
    };
    const delims = b.delims.map((key, i) => menuRow(`csv-d-${key}`, null, t(key), p, { trail: null, selected: b.delim === key }).on_click(() => this.do("csv_delim", { i })));
    const toolbar = row()
      .h(36)
      .flex_none()
      .px(12)
      .gap(6)
      .border_b_1()
      .border_color(p.sheet_line)
      .text_size(12)
      .text_color(p.fg3)
      .whitespace_nowrap()
      .overflow_hidden()
      .when(b.editable, (d) =>
        d
          .child(
            btn("csv-edit-cell", t("csv.edit_cell"), "ghost", true, th)
              .when(!b.sel, (x) => x.opacity(0.45))
              .on_click(() => this.do("csv_edit_cell")),
          )
          .child(menuBtn("csv-rows-menu", t("csv.rows"), "rows"))
          .child(menuBtn("csv-cols-menu", t("csv.columns"), "columns")),
      )
      .child(menuBtn("csv-sort-menu", t("csv.sort"), "sort"))
      .child(vsep(p))
      .child(div().child(t("code.delimiter")))
      .child(
        col()
          .child(
            probe(div().id("csv-delim"), "csv-delim")
              .h(24)
              .px(8)
              .flex()
              .flex_row()
              .items_center()
              .gap(6)
              .rounded(6)
              .cursor_pointer()
              .text_color(p.fg)
              .shadow([{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
              .hover((s) => s.bg(p.hover))
              .child(t(b.delim))
              .child(ico("chevron-down", 12, p.fg4))
              .on_click(() => this.do("csv_delim_menu")),
          )
          .when(b.delim_menu, (d) => d.child(floatMenu(this, cx, "csv-delim-m", delims, 180, th, () => this.do("csv_menus_close"), { priority: 3 }))),
      )
      .child(div().flex_1())
      .when(!!b.sel_label, (d) => d.child(withTip(div().min_w_0().flex_shrink(1).truncate().text_color(p.fg4).child(b.sel_label), b.sel_label)))
      .when(b.sorted, (d) => d.child(withTip(div().min_w_0().flex_shrink(1).truncate().text_color(p.fg4).child(t("csv.inspection_only")), t("csv.inspection_only"))))
      .when(!!b.preview, (d) => d.child(withTip(div().min_w_0().flex_shrink(1).truncate().child(b.preview), b.preview)));
    return col().flex_1().min_h_0().child(toolbar).child(div().flex_1().min_h_0().child(this.native("code_csv")));
  }

  csvItem(id, key, enabled, what, p) {
    return menuRow(id, null, t(key), p)
      .when(!enabled, (d) => d.opacity(0.45))
      .on_click(() => (enabled ? this.do("csv_op", { what }) : this.do("csv_menus_close")));
  }

  pdfOpen(th) {
    return btnIcon("pdf-open", "external-link", t("pdf.open_viewer"), "primary", true, th).on_click(() => this.do("external"));
  }

  pdf(b, th) {
    const p = th.colors;
    const note = row()
      .flex_none()
      .px(16)
      .py(8)
      .gap(10)
      .bg(p.bg_sunk)
      .border_b_1()
      .border_color(p.sheet_line)
      .text_size(12)
      .text_color(p.fg2)
      .child(ico("info", 14, p.t_blue))
      .child(div().flex_1().min_w_0().whitespace_normal().child(t("pdf.text_only", { n: b.pages })))
      .child(this.pdfOpen(th));
    return col()
      .flex_1()
      .min_h_0()
      .child(note)
      .child(b.text ? div().flex_1().min_h_0().child(this.native("pdf")) : empty("file", t("pdf.no_text"), t("pdf.use_viewer"), p));
  }

  // ---- sending lines ---------------------------------------------------------------

  sendBox(sd, th, cx) {
    const p = th.colors;
    const key = `note-${sd.note_n}`;
    const note = () => fieldText(this, key);
    const main = probe(div().id("send-main"), "send-main")
      .h(24)
      .pl(8)
      .pr(10)
      .flex()
      .flex_row()
      .items_center()
      .gap(6)
      .rounded_l(6)
      .bg(p.accent)
      .text_color(p.accent_fg)
      .text_size(12)
      .font_weight(SEMIBOLD)
      .cursor_pointer()
      .whitespace_nowrap()
      .hover((s) => s.bg(p.accent_hover))
      .when(!!sd.agent, (d) => d.child(agentGlyph(sd.agent, 14, "send")))
      .child(sd.send)
      .child(div().opacity(0.75).font_weight(MEDIUM).child("↵"))
      .on_click(() => this.do("send", { note: note() }));
    const more = probe(div().id("send-more"), "send-more")
      .size(24)
      .ml(1)
      .flex()
      .items_center()
      .justify_center()
      .rounded_r(6)
      .bg(p.accent)
      .cursor_pointer()
      .hover((s) => s.bg(p.accent_hover))
      .child(ico("chevron-down", 12, p.accent_fg))
      .on_click(() => this.do("send_menu"));
    const menu = sd.menu ? this.sendMenu(sd.menu, th, cx, note) : null;
    const box = col()
      .w(360)
      .p(10)
      .bg(p.raised)
      .rounded(10)
      .shadow(th.shadows.pop)
      .child(shield("send-shield"))
      .child(
        row()
          .gap(8)
          .mb(8)
          .text_size(12)
          .text_color(p.fg3)
          .child(ico("file-text", 12, p.fg3))
          .child(withTip(div().min_w_0().truncate().font_family(th.fonts.mono).text_size(11).child(sd.label), sd.label))
          .child(div().flex_1())
          .child(kbd("Esc", th)),
      )
      .child(
        field(this, key, {
          placeholder: t("code.note"),
          autofocus: true,
          focus: sd.note_focus || null,
          h: 32,
          id: "send-note",
          onChange: (text) => this.do("note", { text }),
          onEnter: (text) => this.do("send", { note: text }),
          onEscape: () => this.do("clear_sel"),
        }),
      )
      .child(row().mt(8).child(main).child(col().child(more).when(!!menu, (d) => d.child(menu))));
    const placed = enter(this, cx, box, `note-box-in-${sd.note_n}`, 0, 4, QUICK);
    if (sd.x !== null && sd.x !== undefined) return float("send", placed, { x: sd.x, y: sd.y, priority: 1 });
    return div().absolute().bottom(36).left(300).child(placed);
  }

  sendMenu(m, th, cx, note) {
    const p = th.colors;
    const items = [menuLabel(t("code.send_to_label"), p)];
    for (const r of m.runs) {
      items.push(
        probe(div().id(`to-${r.id}`), `to-${r.id}`)
          .h(32)
          .flex_none()
          .mx(4)
          .px(8)
          .flex()
          .flex_row()
          .items_center()
          .gap(10)
          .rounded(6)
          .cursor_pointer()
          .text_size(13)
          .text_color(p.fg)
          .whitespace_nowrap()
          .when(r.current, (d) => d.bg(p.sel))
          .when(!r.current, (d) => d.hover((s) => s.bg(p.hover)))
          .child(statusDot(r.status, p))
          .child(div().flex_1().min_w_0().truncate().child(r.title))
          .tooltip(r.title)
          .child(agentGlyph(r.agent, 14, `to-${r.id}`))
          .on_click(() => this.do("send_to", { run: r.id, note: note() })),
      );
    }
    for (const c of m.crews) {
      items.push(
        probe(div().id(`to-crew-${c.id}`), `to-crew-${c.id}`)
          .h(32)
          .flex_none()
          .mx(4)
          .px(8)
          .flex()
          .flex_row()
          .items_center()
          .gap(10)
          .rounded(6)
          .cursor_pointer()
          .text_size(13)
          .text_color(p.fg)
          .whitespace_nowrap()
          .hover((s) => s.bg(p.hover))
          .child(crewGlyph(c.id, 14, `to-crew-${c.id}`))
          .child(div().flex_1().min_w_0().truncate().child(c.name))
          .tooltip(c.name)
          .on_click(() => this.do("send_crew", { crew: c.id, note: note() })),
      );
    }
    items.push(menuSep(p));
    items.push(menuRow("to-new", "plus", t("task.new"), p, { trail: kbd(this.s.mac ? "Cmd N" : "Ctrl N", th) }).on_click(() => this.do("send_new", { note: note() })));
    return floatMenu(this, cx, "send-menu", items, 260, th, () => this.do("send_menu_close"), { priority: 3 });
  }

  // ---- the formatter dialog ---------------------------------------------------------

  formatter(f, th, cx) {
    const p = th.colors;
    const cmdKey = `fmt-cmd-${f.n}`;
    const incKey = `fmt-inc-${f.n}`;
    const save = () => this.do("formatter_save", { command: fieldText(this, cmdKey), include: fieldText(this, incKey) });
    const close = () => this.do("formatter_close");
    const box = probe(modal(th).id("formatter-dialog"), "formatter-dialog")
      .mt(120)
      .w(520)
      .max_w_full()
      .p(20)
      .gap(12)
      .child(div().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("code.formatter_title")))
      .child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(t("code.formatter_hint")))
      .child(labeled(t("code.formatter_command"), field(this, cmdKey, { value: f.command, placeholder: t("code.formatter_placeholder"), autofocus: true, select_all: true, onEnter: save, onEscape: close }), p))
      .child(labeled(t("code.formatter_include"), field(this, incKey, { value: f.include, onEnter: save, onEscape: close }), p))
      .child(
        row()
          .gap(8)
          .child(div().flex_1())
          .child(btn("fmt-cancel", t("common.cancel"), "ghost", false, th).on_click(close))
          .child(btn("fmt-save", t("code.formatter_save"), "primary", false, th).on_click(save)),
      );
    const scrim = div()
      .size_full()
      .bg(p.scrim)
      .flex()
      .flex_col()
      .items_center()
      .px(16)
      .child(shield("fmt-shield"))
      .child(enter(this, cx, box, `formatter-in-${f.n}`, 0, 8, BASE));
    return layer("fmt", fade(this, cx, scrim, `formatter-scrim-in-${f.n}`, QUICK), { priority: 2 });
  }
}
