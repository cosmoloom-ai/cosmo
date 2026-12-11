// Project › Diagrams: one header (title, kind, problems, Export, more), the
// canvas (a native: `diagram_canvas`, it paints and edits the drawing) with
// a floating tool strip, a zoom pill, a banner and an "Ask an agent" bar
// over it, and the inspector for the selection. A new diagram starts in the
// creator (kinds, Generate with progress per kind, blank, import a pasted
// source).
//
// Props: see `pages/diagrams.rs` (`Props`). Callbacks: see the `.on(...)`
// list there; fields send what is typed.

import { Native, t } from "cosmo";
import { div, svg } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, agentGlyph, btn, btnIcon, busy, chip, col, dots, field, fieldText, hit, ico, iconButton, kbd, labeled, menuLabel, menuRow, menuSep, muted, row, sectionLabel, seg, selectBox, shield, statusDot, tag } from "../lib/kit.js";
import { grid, panelHeader, pick, select, toggleMenu, viewMenu } from "../lib/places.js";

export default class Diagrams extends Surface {
  setup() {
    this.menu = null;
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.mode) return div();

    let main;
    switch (s.mode) {
      case "busy":
        main = div().p(28).child(busy(s.busy, p));
        break;
      case "batch":
        main = this.batch(s.batch, th);
        break;
      case "creator":
        main = this.creator(s.creator, th, cx);
        break;
      case "source":
        main = this.source(s.source, th);
        break;
      default:
        main = row().size_full().items_start().child(div().flex_1().h_full().min_w_0().child(this.canvas(s.editor, th, cx))).when(!!s.editor.inspector, (d) => d.child(this.inspector(s.editor.inspector, th, cx)));
    }
    return col().size_full().child(this.header(s.header, th, cx)).child(div().flex_1().min_h_0().child(main));
  }

  // ---- header -------------------------------------------------------------

  header(h, th, cx) {
    const p = th.colors;
    if (!h.title) return panelHeader(t("diagrams.new"), null, [], p);
    let meta = row()
      .gap(8)
      .min_w_0()
      .child(div().h(22).px(7).flex().items_center().flex_none().rounded(4).border_1().border_color(p.line_strong).text_size(11).font_weight(MEDIUM).text_color(p.fg2).child(h.kind_tag));
    if (h.problems.length > 0) {
      let c = col().child(chip("problems", t("diagrams.problems", { n: h.problems.length }), "triangle-alert", false, p).text_color(p.st_wait_text).on_click((_e, cx) => toggleMenu(this, "problems", cx)));
      if (this.menu === "problems") c = c.child(viewMenu(this, cx, "problems", h.problems.map((pr, i) => menuRow(`problem-${i}`, null, pr, th.colors, { lead: ico("triangle-alert", 13, p.st_wait) })), 420, th));
      meta = meta.child(c);
    }
    let exp = col().child(btnIcon("export", "share", t("diagrams.export"), "ghost", true, th).on_click((_e, cx) => toggleMenu(this, "export", cx)));
    if (this.menu === "export") {
      const items = [
        menuLabel(h.export_scope, p),
        menuRow("x-png", "image", "PNG", th.colors).on_click(pick(this, () => this.emit("export", { format: "png" }))),
        menuRow("x-svg", "file-code", "SVG", th.colors).on_click(pick(this, () => this.emit("export", { format: "svg" }))),
        menuSep(p),
        menuRow("x-mmd", "file-text", h.mermaid_label, th.colors).on_click(pick(this, () => this.emit("export", { format: "mermaid" }))),
        menuRow("x-mmd-copy", "copy", t("diagrams.mermaid_copy"), th.colors).on_click(pick(this, () => this.emit("copy_mermaid"))),
      ];
      exp = exp.child(viewMenu(this, cx, "export", items, 220, th));
    }
    let more = col().child(iconButton("more", "ellipsis", t("diagrams.more"), 28, 16, p).on_click((_e, cx) => toggleMenu(this, "more", cx)));
    if (this.menu === "more") {
      const item = (id, icon, label, ev, opts = {}) => menuRow(id, icon, label, th.colors, opts).on_click(pick(this, () => this.emit(ev)));
      const items = [
        item("m-undo", "undo-2", t("diagrams.undo"), "undo", { trail: kbd("Ctrl Z", th) }).when(!h.can_undo, (d) => d.opacity(0.45)),
        item("m-redo", "redo-2", t("diagrams.redo"), "redo", { trail: kbd("Ctrl Y", th) }).when(!h.can_redo, (d) => d.opacity(0.45)),
        item("m-arrange", "wand-sparkles", t("diagrams.arrange"), "arrange"),
        menuSep(p),
        item("m-props", "sliders-horizontal", t("diagrams.properties"), "props", { selected: h.show_doc }),
        item("m-source", "code", t("diagrams.source"), "source", { selected: h.source_mode }),
        item("m-icons", "cloud", t("diagrams.import_icons"), "icons"),
        item("m-icons-dir", "folder-open", t("diagrams.import_icons_folder"), "icons_dir"),
        menuSep(p),
        item("m-delete", "trash", t("diagrams.delete"), "delete_diagram", { danger: true }),
      ];
      more = more.child(viewMenu(this, cx, "more", items, 240, th));
    }
    return panelHeader(h.title, meta, [row().gap(2).child(exp).child(more)], p);
  }

  // ---- editor ---------------------------------------------------------------

  /** A floating panel over the canvas: presses inside do not reach it. */
  floating(el, p, th) {
    return el.bg(p.raised).rounded(10).shadow(th.shadows.pop).child(shield("float-shield"));
  }

  tool(id, icon, tip, on, p) {
    return iconButton(id, icon, tip, 28, 15, p).when(on, (d) => d.bg(p.accent_soft));
  }

  canvas(e, th, cx) {
    const p = th.colors;
    let add = col().child(this.tool("t-add", "square", t("diagrams.add"), this.menu === "add", p).on_click((_e, cx) => toggleMenu(this, "add", cx)));
    if (this.menu === "add") add = add.child(viewMenu(this, cx, "add", e.add_types.map((a) => menuRow(`add-${a.type}`, a.icon, a.label, th.colors).on_click(pick(this, () => this.emit("add_node", { type: a.type })))), 200, th));
    const strip = this.floating(col().p(4).gap(2), p, th)
      .child(this.tool("t-select", "mouse-pointer-2", `${t("diagrams.tool_select")} · V`, e.tool === "select", p).on_click(() => this.emit("tool", { tool: "select" })))
      .child(this.tool("t-hand", "hand", `${t("diagrams.tool_hand")} · H`, e.tool === "hand", p).on_click(() => this.emit("tool", { tool: "hand" })))
      .when(!e.free, (d) => d.child(add))
      .child(this.tool("t-connect", "spline", `${t("diagrams.connect")} · C`, e.tool === "connect", p).on_click(() => this.emit("tool", { tool: e.tool === "connect" ? "select" : "connect" })))
      .when(e.seq, (d) => d.child(this.tool("t-message", "move-right", t("diagrams.add_message"), false, p).on_click(() => this.emit("add_message"))))
      .when(!e.seq && !e.free, (d) => d.child(this.tool("t-note", "type", t("dnode.note"), false, p).on_click(() => this.emit("add_node", { type: "note" }))))
      .child(div().h(1).mx(4).my(2).bg(p.line))
      .when(!e.seq, (d) => d.child(this.tool("t-arrange", "wand-sparkles", t("diagrams.arrange"), false, p).on_click(() => this.emit("arrange"))))
      .child(this.tool("t-undo", "undo-2", `${t("diagrams.undo")} · Ctrl Z`, false, p).when(!e.can_undo, (d) => d.opacity(0.4)).on_click(() => this.emit("undo")));
    const pill = this.floating(row().h(36).px(4).gap(2), p, th)
      .child(iconButton("z-out", "minus", t("diagrams.zoom_out"), 28, 14, p).on_click(() => this.emit("zoom", { by: "out" })))
      .child(hit("z-reset").w(48).text_center().text_size(12).font_family(th.fonts.mono).text_color(p.fg2).cursor_pointer().child(e.zoom).on_click(() => this.emit("zoom", { by: "reset" })))
      .child(iconButton("z-in", "plus", t("diagrams.zoom_in"), 28, 14, p).on_click(() => this.emit("zoom", { by: "in" })))
      .child(div().w(1).h(18).mx(2).bg(p.line))
      .child(iconButton("z-fit", "scan", t("diagrams.fit"), 28, 14, p).on_click(() => this.emit("zoom", { by: "fit" })));

    // The zoom pill and the ask bar share the bottom edge; in a narrow
    // canvas the bar goes under the pill instead of over it.
    const bottom = div().absolute().bottom(16).left(16).right(16).flex().flex_row().flex_wrap().items_end().gap(12).child(div().flex_none().child(pill)).child(this.askBar(e.ask, th, cx));
    let overlays = [div().absolute().top(16).left(16).child(strip), bottom];
    if (e.empty) overlays.unshift(div().absolute().inset_0().flex().items_center().justify_center().child(muted(t(e.free ? "diagrams.canvas_hint" : "diagrams.empty_hint"), p)));
    // A blank canvas: its shapes in a palette along the top.
    if (e.free) {
      const shapes = this.floating(row().h(40).px(4).gap(2), p, th).children(e.add_types.map((a) => this.tool(`shape-${a.type}`, a.icon, a.label, false, p).on_click(() => this.emit("add_node", { type: a.type }))));
      overlays.push(div().absolute().top(16).left(64).right(16).flex().justify_center().child(shapes));
    }
    if (e.banner) {
      let content;
      if (e.banner.kind === "busy") content = busy(e.banner.label, p);
      else if (e.banner.kind === "auto")
        content = row()
          .gap(10)
          .child(ico("layout-grid", 14, p.accent_text))
          .child(div().text_size(12).text_color(p.fg2).child(e.banner.label))
          .child(btn("auto-keep", t("diagrams.keep"), "primary", true, th).on_click(() => this.emit("keep_arranged")))
          .child(btn("auto-original", t("diagrams.original"), "ghost", true, th).on_click(() => this.emit("original")));
      else content = row().gap(8).child(ico("spline", 14, p.accent_text)).child(div().text_size(12).text_color(p.fg2).child(t("diagrams.connect_hint")));
      overlays.push(div().absolute().top(e.free ? 64 : 16).left(0).right(0).flex().justify_center().child(this.floating(row().h(40).px(12), p, th).child(content)));
    }
    return Native.new("diagram-canvas", { kind: "diagram_canvas" }).children(overlays);
  }

  askBar(a, th, cx) {
    const p = th.colors;
    const key = `ask-${a.n}`;
    const send = (target) => this.emit("ask", { text: fieldText(this, key), target: target ?? a.target });
    let target = col().child(
      hit("ask-target")
        .h(28)
        .px(6)
        .flex()
        .flex_row()
        .items_center()
        .gap(4)
        .rounded(6)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(agentGlyph(a.agent, 16))
        .child(ico("chevron-down", 11, p.fg4))
        .on_click((_e, cx) => toggleMenu(this, "ask", cx)),
    );
    if (this.menu === "ask") {
      const items = [menuLabel(t("diagrams.ask_to"), p)]
        .concat(a.runs.map((r) => menuRow(`ask-${r.id}`, null, r.title, th.colors, { selected: a.target === `run:${r.id}`, lead: agentGlyph(r.agent, 14) }).on_click(pick(this, () => send(`run:${r.id}`)))))
        .concat([
          menuSep(p),
          menuRow("ask-new", null, t("task.new"), th.colors, { selected: a.target === "new", lead: ico("plus", 14, p.fg3) }).on_click(pick(this, () => send("new"))),
          menuRow("ask-quick", null, t("diagrams.ask_quick"), th.colors, { selected: a.target === "quick", lead: ico("zap", 14, p.fg3) }).on_click(pick(this, () => send("quick"))),
        ]);
      target = target.child(viewMenu(this, cx, "ask", items, 260, th));
    }
    const bar = this.floating(row().w(520).max_w_full().h(44).pl(12).pr(6).gap(8).rounded(12).shadow(th.shadows.composer), p, th)
      .child(ico("sparkles", 15, p.fg3))
      .child(div().flex_1().min_w_0().child(field(this, key, { placeholder: a.placeholder, look: "bare", onEnter: () => send() })))
      .child(target)
      .child(
        hit("ask-send")
          .size(30)
          .flex()
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(8)
          .bg(p.accent)
          .cursor_pointer()
          .hover((d) => d.bg(p.accent_hover))
          .child(ico("arrow-up", 15, p.accent_fg))
          .on_click(() => send()),
      );
    return div().flex_1().min_w(300).flex().justify_center().child(bar);
  }

  inspector(ins, th, cx) {
    const p = th.colors;
    const items = ins.items.map((it, i) => this.inspectorItem(ins, it, i, th, cx));
    return col()
      .w(300)
      .h_full()
      .flex_none()
      .border_l_1()
      .border_color(p.sheet_line)
      .bg(p.sheet)
      .child(
        row()
          .h(40)
          .flex_none()
          .pl(14)
          .pr(8)
          .gap(8)
          .border_b_1()
          .border_color(p.sheet_line)
          .when(!!ins.icon, (d) => d.child(ico(ins.icon, 14, p.fg3)))
          .child(div().flex_1().min_w_0().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(ins.title))
          .when(ins.can_delete, (d) => d.child(iconButton("insp-del", "trash", t("common.delete"), 28, 16, p).on_click(() => this.emit("delete_selected"))))
          .child(iconButton("insp-close", "x", t("common.close"), 28, 16, p).on_click(() => this.emit("close_inspector"))),
      )
      .child(hit("inspector").flex_1().min_h_0().overflow_y_scrollbar().child(col().p(14).gap(12).children(items)));
  }

  inspectorItem(ins, it, i, th, cx) {
    const p = th.colors;
    switch (it.kind) {
      case "choice":
        return labeled(it.label, select(this, cx, `sel-${it.key}`, it.current, null, 220, th, () => it.options.map((o, j) => menuRow(`${it.key}-${j}`, null, o.label, th.colors, { selected: o.on }).on_click(pick(this, () => this.emit("choice", { key: it.key, value: o.value }))))), p);
      case "chips":
        return labeled(
          it.label,
          div()
            .flex()
            .flex_wrap()
            .gap(4)
            .children(it.options.map((o) => seg(`${it.key}-${o.value}`, o.label, o.on, th).border_1().border_color(p.line).on_click(() => this.emit("choice", { key: it.key, value: o.value })))),
          p,
        );
      case "text":
        return labeled(
          it.label,
          div()
            .when(it.mono, (d) => d.font_family(th.fonts.mono))
            .child(
              field(this, `f-${it.key}-${ins.n}`, {
                value: it.value,
                multiline: it.multiline,
                rows: 2,
                max_rows: 12,
                focus: it.key === "label" ? ins.label_focus : undefined,
                onChange: (text) => this.emit("field", { key: it.key, text }),
              }),
            ),
          p,
        );
      case "ends":
        return row().gap(6).min_w_0().child(div().min_w_0().child(tag(it.from, "neutral", p))).child(ico("arrow-right", 12, p.fg4)).child(div().min_w_0().child(tag(it.to, "neutral", p)));
      case "buttons":
        return row()
          .gap(6)
          .flex_wrap()
          .children(it.buttons.map((b) => btnIcon(b.id, b.icon, b.label, "secondary", true, th).on_click(() => this.emit("button", { id: b.id }))));
      case "align":
        return labeled(
          t("diagrams.align"),
          row().gap(2).children(it.buttons.map((b, j) => iconButton(`align-${j}`, b.icon, b.label, 28, 16, p).on_click(() => this.emit("align", { how: j })))),
          p,
        );
      case "logo":
        return labeled(it.label, this.logoPicker(it, th, cx), p);
      case "label":
        return sectionLabel(it.text, p);
      default:
        return div().text_size(12).text_color(p.st_wait_text).whitespace_normal().child(it.text);
    }
  }

  /**
   * The logo picker: a select whose menu is a tree — a search field, then
   * the groups (Languages, Cloud, Database, …) that open and close, each
   * logo with its name. A search opens every group that has a match; with
   * none, the group of the current logo is open.
   */
  logoPicker(it, th, cx) {
    const p = th.colors;
    const key = "sel-logo";
    const open = this.menu === key;
    const lead = it.current ? logoIco(it.current, 16) : ico("image-off", 14, p.fg4);
    const label = it.current ? it.current.title : it.raw || t("diagrams.logo_none");
    let c = col()
      .min_w_0()
      .child(
        selectBox(key, label, lead, open, th).on_click((_e, cx) => {
          if (!open) {
            this.logoQ = "";
            this.logoOpen = {};
          }
          toggleMenu(this, key, cx);
        }),
      );
    if (open) c = c.child(viewMenu(this, cx, key, this.logoRows(it, th), 264, th));
    return c;
  }

  logoRows(it, th) {
    const p = th.colors;
    const q = (this.logoQ ?? "").trim().toLowerCase();
    const choose = (value) => pick(this, () => this.emit("choice", { key: it.key, value }));
    const rows = [
      div()
        .px(8)
        .pt(4)
        .pb(6)
        .flex_none()
        .child(
          // a fresh field each time the menu opens (it starts empty)
          field(this, `logo-search-${this.menuN ?? 0}`, {
            id: "logo-search",
            h: 28,
            prefix: "search",
            placeholder: t("diagrams.logo_search"),
            autofocus: true,
            onChange: (text, cx) => {
              this.logoQ = text;
              cx.notify();
            },
          }),
        ),
    ];
    if (!q) rows.push(menuRow("logo-none", "image-off", t("diagrams.logo_none"), p, { selected: !it.current && !it.raw }).on_click(choose("")));
    let shown = 0;
    for (const g of it.groups) {
      const items = q ? g.items.filter((x) => x.title.toLowerCase().includes(q) || x.slug.includes(q) || g.label.toLowerCase().includes(q)) : g.items;
      if (items.length === 0) continue;
      shown += items.length;
      const holds = !!it.current && g.items.some((x) => x.slug === it.current.slug);
      const expanded = q ? true : (this.logoOpen?.[g.id] ?? holds);
      rows.push(
        hit(`logo-group-${g.id}`)
          .h(30)
          .flex_none()
          .mx(4)
          .px(6)
          .flex()
          .flex_row()
          .items_center()
          .gap(6)
          .rounded(6)
          .cursor_pointer()
          .hover((d) => d.bg(p.hover))
          .child(ico(expanded ? "chevron-down" : "chevron-right", 12, p.fg3))
          .child(div().flex_1().min_w_0().truncate().text_size(12).font_weight(SEMIBOLD).text_color(p.fg2).child(g.label))
          .child(div().text_size(11).text_color(p.fg4).child(String(items.length)))
          .on_click((_e, cx) => {
            this.logoOpen = { ...(this.logoOpen ?? {}), [g.id]: !expanded };
            cx.notify();
          }),
      );
      if (!expanded) continue;
      for (const x of items) {
        const cur = !!it.current && it.current.slug === x.slug;
        rows.push(menuRow(`logo-${x.slug}`, null, x.title, p, { lead: logoIco(x, 16), selected: cur }).pl(26).on_click(choose(x.slug)));
      }
    }
    if (q && shown === 0) rows.push(div().px(12).py(8).child(muted(t("diagrams.logo_no_match"), p)));
    return rows;
  }

  // ---- source ---------------------------------------------------------------

  source(src, th) {
    const p = th.colors;
    const key = `src-${src.n}`;
    return col()
      .size_full()
      .child(hit("source").flex_1().min_h_0().overflow_y_scrollbar().child(div().p(16).font_family(th.fonts.mono).child(field(this, key, { value: src.text, multiline: true, rows: 20, max_rows: 400, look: "bare", text_size: 12, line_height: 18 }))))
      .child(
        row()
          .flex_none()
          .p(12)
          .gap(8)
          .justify_end()
          .border_t_1()
          .border_color(p.sheet_line)
          .child(btn("cancel-source", t("common.cancel"), "secondary", false, th).on_click(() => this.emit("source_cancel")))
          .child(btn("apply-source", t("diagrams.apply"), "primary", false, th).on_click(() => this.emit("source_apply", { text: fieldText(this, key) }))),
      );
  }

  // ---- creator ----------------------------------------------------------------

  creator(c, th, cx) {
    const p = th.colors;
    const groups = c.groups.map((g) =>
      col()
        .gap(8)
        .child(sectionLabel(g.label, p))
        .child(
          grid(
            3,
            8,
            g.kinds.map((k) =>
              hit(`kind-${k.id}`)
                .p(12)
                .rounded(8)
                .bg(k.sel ? p.sel : p.sheet)
                .border_1()
                .border_color(k.sel ? `${p.accent.slice(0, 7)}80` : p.line)
                .cursor_pointer()
                .hover((d) => d.bg(p.hover))
                .child(
                  row()
                    .gap(10)
                    .items_start()
                    .child(ico(k.icon, 16, k.sel ? p.accent_text : p.fg3))
                    .child(col().gap(2).min_w_0().child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(k.label)).child(div().text_size(12).text_color(p.fg3).child(k.desc))),
                )
                .on_click(() => this.emit("toggle_kind", { id: k.id })),
            ),
          ),
        ),
    );
    const subjectKey = `subject-${c.n}`;
    const subject = () => fieldText(this, subjectKey);
    const start = col()
      .gap(10)
      .child(field(this, subjectKey, { value: c.subject, placeholder: t("diagrams.subject_placeholder"), onChange: (text) => this.emit("subject", { text }) }))
      .child(
        row()
          .gap(8)
          .flex_wrap()
          .child(div().flex_1().min_w(200).text_size(12).text_color(p.fg3).child(t("diagrams.generate_hint")))
          .child(btnIcon("blank", "file-plus", t("diagrams.blank"), "secondary", false, th).on_click(() => this.emit("blank", { subject: subject() })))
          .child(btnIcon("ask-new-diagram", "bot", t("diagrams.ask_agent"), "secondary", false, th).on_click(() => this.emit("ask_new", { subject: subject() })))
          .child(btnIcon("generate", "sparkles", c.generate_label, "primary", false, th).on_click(() => this.emit("generate", { subject: subject() }))),
      );
    const pasteKey = `paste-${c.n}`;
    const fmt = select(this, cx, "fmt-choose", c.format_label, ico("file-code", 14, p.fg3), 240, th, () =>
      c.formats.map((f, i) => menuRow(`fmt-${i}`, null, f.name, th.colors, { selected: f.on }).on_click(pick(this, () => this.emit("format", { i })))),
    );
    const importBox = col()
      .gap(10)
      .child(
        row()
          .gap(8)
          .flex_wrap()
          .child(sectionLabel(t("diagrams.import"), p))
          .child(c.detected ? tag(c.detected, "accent", p) : div().text_size(12).text_color(p.fg3).child(t("diagrams.paste_formats")))
          .child(div().flex_1())
          .child(div().w(240).child(fmt))
          .child(btnIcon("open-file", "folder-open", t("diagrams.open_file"), "ghost", true, th).on_click(() => this.emit("open_file"))),
      )
      .child(
        hit("paste")
          .rounded(8)
          .border_1()
          .border_color(p.line_strong)
          .p(4)
          .font_family(th.fonts.mono)
          .child(field(this, pasteKey, { value: c.paste, placeholder: t("diagrams.paste_placeholder"), multiline: true, rows: 6, max_rows: 16, look: "bare", text_size: 12, line_height: 18, onChange: (text) => this.emit("paste", { text }) })),
      )
      .child(
        row()
          .gap(8)
          .when(!!c.note, (d) => d.child(div().flex_1().text_size(12).text_color(c.note.err ? p.st_err : p.fg2).whitespace_normal().child(c.note.text)))
          .child(div().flex_1())
          .child(btnIcon("do-import", "import", t("diagrams.import"), "secondary", false, th).on_click(() => this.emit("import", { text: fieldText(this, pasteKey) }))),
      );
    // A blank canvas: a name, and the user draws it by hand.
    const canvasKey = `canvas-name-${c.n}`;
    const canvasCard = hit("blank-canvas")
      .p(14)
      .rounded(8)
      .bg(p.sheet)
      .border_1()
      .border_color(p.line)
      .child(
        row()
          .gap(12)
          .flex_wrap()
          .child(div().size(32).flex_none().rounded(8).bg(p.accent_soft).flex().items_center().justify_center().child(ico("pen-tool", 16, p.accent_text)))
          .child(col().flex_1().min_w(180).gap(2).child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(t("dkind.freeform"))).child(div().text_size(12).text_color(p.fg3).child(t("diagrams.canvas_desc"))))
          .child(div().w(220).flex_shrink(1).min_w(140).child(field(this, canvasKey, { id: "canvas-name", h: 30, placeholder: t("diagrams.canvas_name"), onEnter: (text) => this.emit("canvas", { text }) })))
          .child(btnIcon("create-canvas", "plus", t("diagrams.canvas_create"), "primary", false, th).on_click(() => this.emit("canvas", { text: fieldText(this, canvasKey) }))),
      );
    return hit("creator")
      .size_full()
      .overflow_y_scrollbar()
      .child(col().max_w(940).w_full().mx_auto().p(28).gap(20).child(canvasCard).children(groups).child(start).child(div().h(1).bg(p.line)).child(importBox));
  }

  batch(b, th) {
    const p = th.colors;
    const head = row()
      .gap(8)
      .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(b.title))
      .child(muted(b.progress, p))
      .child(div().flex_1())
      .when(b.can_cancel, (d) => d.child(btn("batch-cancel", t("diagrams.cancel_rest"), "ghost", true, th).on_click(() => this.emit("batch_cancel"))))
      .when(!b.running, (d) => d.child(btn("batch-close", t("common.close"), "secondary", true, th).on_click(() => this.emit("batch_close"))));
    const rows = b.items.map((it, i) => {
      const mark = it.state === "generating" ? dots(`batch-${i}`) : statusDot(it.status, p);
      return div()
        .id(`batch-item-${i}`)
        .p(12)
        .rounded(8)
        .bg(p.sheet)
        .border_1()
        .border_color(p.line)
        .when(!!it.open, (d) => d.cursor_pointer().hover((x) => x.bg(p.hover)).on_click(() => this.emit("open", { key: it.open })))
        .child(
          row()
            .gap(10)
            .items_start()
            .child(ico(it.icon, 16, p.fg3))
            .child(
              col()
                .flex_1()
                .min_w_0()
                .gap(2)
                .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(it.label))
                .when(!!it.error, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.st_err).whitespace_normal().child(it.error))),
            )
            .child(hit(`batch-${it.state}-${i}`).flex().flex_row().items_center().gap(6).flex_none().text_size(12).text_color(p[it.color] ?? p.fg2).child(mark).child(it.state_label)),
        );
    });
    return hit("batch").size_full().overflow_y_scrollbar().child(col().max_w(640).w_full().mx_auto().p(28).gap(12).child(head).child(col().gap(8).children(rows)));
  }
}

/** A bundled technology logo (`tech/<slug>.svg`) in its brand colour. */
function logoIco(logo, size) {
  return svg(`tech/${logo.slug}.svg`).size(size).flex_none().text_color(logo.color);
}
