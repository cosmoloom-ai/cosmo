// Agents › History: every conversation the agents keep on disk, newest
// first, with a filter (title, folder, branch, model, prompts), the scope
// (this workspace / all), an agent filter and "Search inside sessions"
// (Enter). A row opens its details: first and latest prompt, Resume, Copy
// resume command / session ID / first prompt, Show log.
//
// Reads the `history` topic. Callbacks: query({ text }), search(),
// inside(), reload(), scope({ all }), agent({ agent }), toggle({ path }),
// resume({ path }), copy({ what, path }), log({ path }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { agentGlyph, btnIcon, busy, col, cutText, field, hit, iconButton, row, seg, segmented, toggleRow } from "../lib/kit.js";
import { selectable } from "../lib/places.js";

export default class History extends Surface {
  render(_cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.state("history");
    if (!s) return div();

    const controls = col()
      .gap(8)
      .px(12)
      .pb(8)
      .child(
        row()
          .gap(8)
          .child(
            div()
              .flex_1()
              .min_w_0()
              .child(field(this, "h-search", { placeholder: t("history.filter"), onChange: (text) => this.emit("query", { text }), onEnter: () => this.emit("search") })),
          )
          .child(toggleRow("h-inside-sw", s.inside, t("history.inside"), th, { size: 12, color: p.fg2 }).on_click(() => this.emit("inside")))
          .child(iconButton("h-reload", "refresh-cw", t("history.reload"), 28, 14, p).on_click(() => this.emit("reload"))),
      )
      .child(
        row()
          .gap(8)
          .flex_wrap()
          .child(
            segmented(p)
              .child(seg("h-ws", t("history.scope_workspace"), !s.all, th).on_click(() => this.emit("scope", { all: false })))
              .child(seg("h-all", t("history.scope_all"), s.all, th).on_click(() => this.emit("scope", { all: true }))),
          )
          .child(
            segmented(p)
              .child(seg("h-any", t("history.all_agents"), s.agent === null, th).on_click(() => this.emit("agent", { agent: null })))
              .child(seg("h-claude", "Claude Code", s.agent === "claude", th).on_click(() => this.emit("agent", { agent: "claude" })))
              .child(seg("h-codex", "Codex", s.agent === "codex", th).on_click(() => this.emit("agent", { agent: "codex" }))),
          )
          .child(div().flex_1())
          .child(div().text_size(12).text_color(p.fg3).child(s.count)),
      )
      .when(s.press_enter, (d) => d.child(div().text_size(12).text_color(p.fg3).child(t("history.press_enter"))));

    let list = col().w_full().gap(2);
    if (s.loading) list = list.child(div().p(12).child(busy(t("history.loading"), p)));
    else if (s.rows.length === 0) list = list.child(div().p(12).text_size(13).text_color(p.fg3).child(s.hits ? t("history.no_hits") : t("history.none")));
    else list = list.children(s.rows.map((r, i) => this.row(i, r, th)));

    return col()
      .size_full()
      .child(col().flex_none().w_full().max_w(880).mx_auto().pt(16).px(16).child(controls))
      .child(hit("hist-list").flex_1().min_h_0().w_full().overflow_y_scrollbar().child(col().w_full().max_w(880).mx_auto().px(16).pb(16).child(list)));
  }

  row(i, r, th) {
    const p = th.colors;
    const head = hit(`hist-${i}`)
      .h(44)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .cursor_pointer()
      .hover((d) => d.bg(p.hover))
      .when(r.open, (d) => d.bg(p.active))
      .child(div().size(20).flex_none().flex().items_center().justify_center().child(agentGlyph(r.agent, 16)))
      .child(col().flex_1().min_w_0().child(cutText(r.title, p)).child(div().truncate().text_size(12).text_color(p.fg3).child(r.sub)))
      .child(div().w(52).flex_none().text_right().text_size(12).text_color(p.fg3).child(r.ago))
      .on_click(() => this.emit("toggle", { path: r.path }));
    if (!r.open) return head;
    const prompt = (label, text, key) =>
      col()
        .gap(2)
        .child(div().text_size(11).text_color(p.fg3).child(label))
        .child(div().text_size(12).line_height("18px").text_color(p.fg2).child(selectable(`${key}-${i}`, text)));
    const d = r.detail;
    return col()
      .child(head)
      .child(
        col()
          .ml(44)
          .mr(12)
          .mb(8)
          .gap(8)
          .child(prompt(t("history.first_prompt"), d.first, "first"))
          .when(d.last !== null, (x) => x.child(prompt(t("history.last_prompt"), d.last, "last")))
          .child(div().text_size(11).text_color(p.fg3).truncate().child(d.cwd))
          .child(
            row()
              .gap(6)
              .flex_wrap()
              .when(d.can_resume, (x) => x.child(btnIcon(`h-resume-${i}`, "play", t("history.resume"), "primary", true, th).on_click(() => this.emit("resume", { path: r.path }))))
              .child(btnIcon(`h-cmd-${i}`, "square-terminal", t("history.copy_command"), "secondary", true, th).on_click(() => this.emit("copy", { what: "command", path: r.path })))
              .child(btnIcon(`h-id-${i}`, "copy", t("history.copy_id"), "ghost", true, th).on_click(() => this.emit("copy", { what: "id", path: r.path })))
              .child(btnIcon(`h-first-${i}`, "text-quote", t("history.copy_prompt"), "ghost", true, th).on_click(() => this.emit("copy", { what: "prompt", path: r.path })))
              .when(d.has_dir, (x) => x.child(btnIcon(`h-log-${i}`, "folder-open", t("history.show_log"), "ghost", true, th).on_click(() => this.emit("log", { path: r.path })))),
          ),
      );
  }
}
