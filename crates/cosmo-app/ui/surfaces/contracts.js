// Project › API Contracts: one OpenAPI or AsyncAPI file, readable. A header
// (file, spec, Overview / Source, Edit), then either the overview — the
// API's title, description and servers, its operations grouped by tag
// (HTTP) or channel (events), each opening to its parameters, request,
// responses or messages, then the shared schemas — or the file's source
// (the `contract_source` native: the code editor, read-only, coloured).
//
// Props: see `pages/contracts.rs` (`Props`); the parsed file is the
// `contracts.doc` topic. Callbacks: raw, open({ rel }), edit.

import { Native, t } from "cosmo";
import { div } from "gpui-kit";
import { TextView } from "gpui-base";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, btnIcon, col, empty, hit, ico, muted, row, sectionLabel, segs, tag, withAlpha } from "../lib/kit.js";
import { panelHeader } from "../lib/places.js";

export default class Contracts extends Surface {
  setup() {
    /** Operations and schemas opened (by key), per file. */
    this.open = {};
    this.openFile = null;
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.files === undefined) return div();
    if (!s.file) return col().size_full().child(panelHeader(t("project.contracts"), null, [], p)).child(div().flex_1().child(empty("plug", t("contracts.empty"), t("contracts.empty_hint"), p)));
    const snap = this.state("contracts.doc");
    if (this.openFile !== s.file.rel) {
      this.openFile = s.file.rel;
      this.open = {};
    }
    const doc = snap && snap.rel === s.file.rel && snap.state === "ok" ? snap.doc : null;
    const meta = row().gap(6).min_w_0().when(!!doc, (d) => d.child(tag(doc.spec_version, "neutral", p)).when(!!doc.version, (x) => x.child(tag(`v${doc.version}`, "accent", p))));
    const mode = segs(
      [
        { id: "contract-overview", label: t("contracts.overview"), on: !s.raw, icon: "list" },
        { id: "contract-source", label: t("contracts.source"), on: s.raw, icon: "code" },
      ],
      th,
      (it) => {
        if (it.on) return;
        this.emit("raw");
      },
    );
    const edit = btnIcon("contract-edit", "pencil", t("contracts.edit"), "ghost", true, th).on_click(() => this.emit("edit"));
    const header = panelHeader(s.file.name, meta, [mode, edit], p);
    let body;
    if (s.raw) body = Native.new("contract-source-view", { kind: "contract_source" });
    else if (!snap || snap.rel !== s.file.rel) body = div();
    else if (snap.state === "error")
      body = col()
        .size_full()
        .child(empty("triangle-alert", t("contracts.unreadable"), snap.error, p))
        .child(row().justify_center().pb(32).child(btnIcon("contract-show-source", "code", t("contracts.show_source"), "secondary", false, th).on_click(() => this.emit("raw"))));
    else body = this.overview(doc, th, cx);
    return col().size_full().child(header).child(div().flex_1().min_h_0().child(body));
  }

  toggle(key, cx) {
    this.open = { ...this.open, [key]: !this.open[key] };
    cx.notify();
  }

  overview(doc, th, cx) {
    const p = th.colors;
    let c = col().max_w(980).w_full().mx_auto().p(24).gap(16);
    let head = col().gap(6).child(div().text_size(20).font_weight(SEMIBOLD).text_color(p.fg).child(doc.title || this.openFile));
    if (doc.description) head = head.child(prose(`desc-${this.openFile}`, doc.description, 13, p.fg2));
    c = c.child(head);
    if (doc.servers.length > 0)
      c = c.child(
        col()
          .gap(4)
          .child(sectionLabel(t("contracts.servers"), p))
          .children(doc.servers.map((sv) => row().gap(8).child(ico("server", 13, p.fg3)).child(div().min_w_0().truncate().text_size(12).font_family(th.fonts.mono).text_color(p.fg2).child(sv)))),
      );
    if (doc.repaired.length > 0)
      c = c.child(
        row()
          .gap(8)
          .p(10)
          .rounded(8)
          .bg(p.st_wait_soft)
          .child(ico("triangle-alert", 14, p.st_wait))
          .child(div().flex_1().text_size(12).line_height("18px").text_color(p.st_wait_text).whitespace_normal().child(t("contracts.repaired", { lines: doc.repaired.join(", ") }))),
      );
    c = c.child(muted(t("contracts.count", { n: doc.op_count }), p));
    doc.sections.forEach((sec, si) => {
      let block = col().gap(6).child(row().gap(8).child(sectionLabel(sec.title, p)).child(div().text_size(11).text_color(p.fg4).child(String(sec.ops.length))));
      if (sec.description) block = block.child(prose(`desc-${this.openFile}-${si}`, sec.description, 12, p.fg3));
      block = block.child(col().gap(6).children(sec.ops.map((op, oi) => this.op(op, `op-${si}-${oi}`, th, cx))));
      c = c.child(block);
    });
    if (doc.schemas.length > 0) {
      const title = doc.spec === "asyncapi" ? t("contracts.messages") : t("contracts.schemas");
      c = c.child(
        col()
          .gap(6)
          .child(row().gap(8).child(sectionLabel(title, p)).child(div().text_size(11).text_color(p.fg4).child(String(doc.schemas.length))))
          .children(
            doc.schemas.map((b, i) => {
              const key = `schema-${i}`;
              const open = !!this.open[key];
              return col()
                .rounded(8)
                .border_1()
                .border_color(p.line)
                .bg(p.sheet)
                .child(
                  hit(`contract-${key}`)
                    .h(34)
                    .px(10)
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(8)
                    .cursor_pointer()
                    .rounded(8)
                    .hover((d) => d.bg(p.hover))
                    .child(ico(open ? "chevron-down" : "chevron-right", 12, p.fg3))
                    .child(div().flex_1().min_w_0().truncate().text_size(13).font_weight(MEDIUM).font_family(th.fonts.mono).text_color(p.fg).child(b.title))
                    .child(div().text_size(11).text_color(p.fg4).child(t("contracts.fields", { n: b.lines.length })))
                    .on_click((_e, cx) => this.toggle(key, cx)),
                )
                .when(open, (d) => d.child(div().px(12).pb(10).child(this.lines(b.lines, th))));
            }),
          ),
      );
    }
    return hit("contract-overview-body").size_full().overflow_y_scrollbar().child(c);
  }

  /** One operation: a row that opens to its details. */
  op(op, key, th, cx) {
    const p = th.colors;
    const open = !!this.open[key];
    const head = hit(`contract-${key}`)
      .min_h(38)
      .px(10)
      .py(6)
      .flex()
      .flex_row()
      .items_center()
      .gap(10)
      .cursor_pointer()
      .rounded(8)
      .hover((d) => d.bg(p.hover))
      .child(ico(open ? "chevron-down" : "chevron-right", 12, p.fg3))
      .child(methodBadge(op.method, p))
      .child(div().flex_none().max_w(420).truncate().text_size(13).font_family(th.fonts.mono).text_color(op.deprecated ? p.fg3 : p.fg).child(op.path))
      .child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg3).child(op.summary))
      .when(op.requirements.length > 0, (d) => d.child(row().gap(4).flex_none().children(op.requirements.slice(0, 3).map((r) => tag(r, "neutral", p)))))
      .on_click((_e, cx) => this.toggle(key, cx));
    let box = col().rounded(8).border_1().border_color(open ? p.line_strong : p.line).bg(p.sheet).child(head);
    if (!open) return box;
    let d = col().px(14).pb(14).pt(4).gap(12);
    if (op.description) d = d.child(prose(`desc-${this.openFile}-${key}`, op.description, 12, p.fg2));
    if (op.id || op.deprecated)
      d = d.child(
        row()
          .gap(8)
          .when(!!op.id, (x) => x.child(div().text_size(11).text_color(p.fg3).child(t("contracts.operation_id"))).child(div().text_size(12).font_family(th.fonts.mono).text_color(p.fg2).child(op.id)))
          .when(op.deprecated, (x) => x.child(tag(t("contracts.deprecated"), "err", p))),
      );
    if (op.params.length > 0) d = d.child(this.block(t("contracts.parameters"), this.params(op.params, th), p));
    for (const b of op.request) d = d.child(this.block(`${t("contracts.request")} · ${b.title}`, this.lines(b.lines, th), p));
    for (const r of op.responses) {
      let rc = col().gap(6).child(row().gap(8).child(statusBadge(r.status, p)).child(div().flex_1().min_w_0().text_size(12).text_color(p.fg2).whitespace_normal().child(r.description)));
      for (const b of r.bodies) rc = rc.child(div().pl(12).child(this.block(b.title, this.lines(b.lines, th), p)));
      d = d.child(rc);
    }
    for (const m of op.messages) d = d.child(this.block(`${t("contracts.message")} · ${m.title}`, this.lines(m.lines, th), p));
    return box.child(div().h(1).bg(p.line)).child(d);
  }

  block(title, content, p) {
    return col().gap(6).child(div().text_size(11).font_weight(SEMIBOLD).text_color(p.fg3).child(title)).child(content);
  }

  params(list, th) {
    const p = th.colors;
    return col()
      .rounded(6)
      .border_1()
      .border_color(p.line)
      .children(
        list.map((x, i) =>
          row()
            .min_h(30)
            .px(10)
            .py(4)
            .gap(10)
            .when(i > 0, (d) => d.border_t_1().border_color(p.line))
            .child(div().w(160).flex_none().truncate().text_size(12).font_family(th.fonts.mono).text_color(p.fg).child(x.required ? `${x.name} *` : x.name))
            .child(div().w(64).flex_none().text_size(11).text_color(p.fg3).child(x.location))
            .child(div().w(140).flex_none().truncate().text_size(12).font_family(th.fonts.mono).text_color(p.t_teal).child(x.ty))
            .child(div().flex_1().min_w_0().text_size(12).text_color(p.fg3).whitespace_normal().child(x.description)),
        ),
      );
  }

  /** A schema's fields, indented by depth; `*` marks a required one. */
  lines(lines, th) {
    const p = th.colors;
    if (lines.length === 0) return muted(t("contracts.no_fields"), p);
    return col()
      .rounded(6)
      .bg(p.bg_sunk)
      .py(6)
      .children(
        lines.map((l) =>
          row()
            .min_h(22)
            .pl(10 + l.depth * 16)
            .pr(10)
            .gap(8)
            .items_start()
            .when(!!l.name, (d) => d.child(div().flex_none().text_size(12).line_height("20px").font_family(th.fonts.mono).text_color(p.fg).child(l.required ? `${l.name} *` : l.name)))
            .when(!!l.ty, (d) => d.child(div().flex_none().max_w(260).truncate().text_size(12).line_height("20px").font_family(th.fonts.mono).text_color(p.t_teal).child(l.ty)))
            .when(!!l.note, (d) => d.child(div().flex_1().min_w_0().text_size(12).line_height("20px").text_color(p.fg3).truncate().child(l.note))),
        ),
      );
  }
}

/** GET blue, POST green, PUT / PATCH orange, DELETE red; events violet. */
function methodBadge(method, p) {
  const c = { GET: p.t_blue, POST: p.t_green, PUT: p.t_orange, PATCH: p.t_orange, DELETE: p.st_err, SEND: p.t_violet, PUBLISH: p.t_violet, RECEIVE: p.t_teal, SUBSCRIBE: p.t_teal }[method] ?? p.fg2;
  return div().w(72).h(20).flex_none().flex().items_center().justify_center().rounded(4).bg(withAlpha(c, 0.14)).text_size(11).font_weight(SEMIBOLD).text_color(c).child(method);
}

function statusBadge(status, p) {
  const c = status.startsWith("2") ? p.st_done : status.startsWith("4") || status.startsWith("5") ? p.st_err : status.startsWith("3") ? p.t_blue : p.fg2;
  return div().h(20).px(6).flex_none().flex().items_center().rounded(4).bg(withAlpha(c, 0.14)).text_size(11).font_weight(SEMIBOLD).text_color(c).child(status);
}

// A description as the spec writes it: Markdown (CommonMark is the format
// OpenAPI and AsyncAPI give for every `description`).
function prose(id, text, size, color) {
  return div().w_full().text_size(size).text_color(color).child(TextView.markdown(id, text).selectable(true));
}
