// Project › Memory: the Markdown notes every agent reads (`.cosmo/memory`).
// The list on the left, the open note on the right (its name and text are
// fields). The page follows the notes on disk (Rust sets the fields again
// when the open note changed and has no unsaved edits).
//
// With `jot` it is Project › Notes, the user's own notes (`.cosmo/notes`):
// "Send to…" (and the text's right-click menu) sends the selected text, or
// the whole note, to an agent or a crew.
//
// Props: see `pages/memory.rs` (`Props`). Callbacks: select({ name }),
// text({ which, text }), save(), delete(), link(), send().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { btn, btnIcon, code, col, cutText, field, hit, ico, row, withTip } from "../lib/kit.js";
import { page } from "../lib/places.js";

export default class Memory extends Surface {
  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.notes) return div();

    const jot = !!s.jot;
    const actions = jot
      ? [
          code(".cosmo/notes", th),
          withTip(btnIcon("jot-send", "send", t("jot.send"), "secondary", false, th), t("jot.send_hint")).on_click(() => this.emit("send")),
          btnIcon("new-note", "plus", t("jot.new"), "primary", false, th).on_click(() => this.emit("select", { name: null })),
        ]
      : [
          code(".cosmo/memory", th),
          withTip(btnIcon("link", "link", t("memory.link_agents"), "secondary", false, th), t("memory.link_hint")).on_click(() => this.emit("link")),
          btnIcon("new-note", "plus", t("memory.new"), "primary", false, th).on_click(() => this.emit("select", { name: null })),
        ];

    const list = hit("notes")
      .size_full()
      .overflow_y_scrollbar()
      .child(
        col()
          .p(8)
          .gap(2)
          .children(
            s.notes.map((n) => {
              const sel = s.selected === n.name;
              return hit(`note-${n.name}`)
                .p(10)
                .rounded(6)
                .cursor_pointer()
                .when(sel, (d) => d.bg(p.sel))
                .when(!sel, (d) => d.hover((x) => x.bg(p.hover)))
                .child(
                  col()
                    .gap(2)
                    .child(
                      row()
                        .gap(8)
                        .child(ico(jot ? "notebook-pen" : n.readme ? "book-open" : "file-text", 14, p.fg3))
                        .child(div().flex_1().min_w_0().child(cutText(n.name, p, 13, p.fg)))
                        .child(div().flex_none().text_size(11).text_color(p.fg4).child(n.ago)),
                    )
                    .when(!!n.first, (d) => d.child(div().pl(22).text_size(11).text_color(p.fg4).truncate().child(n.first))),
                )
                .on_click(() => this.emit("select", { name: n.name }));
            }),
          ),
      );

    const name = field(this, "name", {
      value: s.name,
      rev: s.name_rev,
      placeholder: t(jot ? "jot.title" : "memory.topic"),
      id: "note-name",
      onChange: (text) => this.emit("text", { which: "name", text }),
      onEnter: () => this.emit("save"),
    });
    const body = field(this, "body", {
      value: s.body,
      rev: s.body_rev,
      placeholder: t(jot ? "jot.body_placeholder" : "memory.body_placeholder"),
      multiline: true,
      // Notes: the code viewer's editor; the page reads the selection and
      // the right-click menu sends it.
      look: jot ? "code" : "",
      share: jot ? "jot-body" : undefined,
      send: jot,
      rows: 16,
      max_rows: 60,
      onChange: (text) => this.emit("text", { which: "body", text }),
    });

    const editor = col()
      .size_full()
      .min_w_0()
      .child(
        // A narrow page wraps the buttons under the name.
        row()
          .flex_none()
          .flex_wrap()
          .px(20)
          .py(10)
          .gap(8)
          .border_b_1()
          .border_color(p.line)
          .child(div().flex_1().min_w(160).max_w(320).child(name))
          .child(div().flex_1())
          // Delete and Save wrap together.
          .child(
            row()
              .flex_none()
              .gap(8)
              .when(!!s.selected, (d) => d.child(btn("del-note", t("common.delete"), "danger", false, th).on_click(() => this.emit("delete"))))
              .child(btnIcon("save-note", "check", t("common.save"), "primary", false, th).on_click(() => this.emit("save"))),
          ),
      )
      .child(
        jot
          ? // The editor scrolls itself and fills the page.
            hit("note-body").flex_1().min_h_0().child(body)
          : hit("note-body").flex_1().min_h_0().overflow_y_scrollbar().child(div().p(20).child(body)),
      );

    const content = row()
      .size_full()
      .items_start()
      .child(col().w(300).min_w(180).flex_shrink(1).h_full().border_r_1().border_color(p.line).child(list))
      .child(div().flex_1().h_full().min_w(280).child(editor));
    return page(jot ? "notes" : "memory", t(jot ? "project.notes" : "nav.memory"), actions, content, p);
  }
}
