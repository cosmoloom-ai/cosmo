// Settings › Shortcuts: every action with its keys. A click on the keys
// records new ones (the next chord pressed; Escape cancels), the arrow
// puts the default back, the cross removes them; `keybindings.json`
// problems, the result of the last change, Show file and Reset all. Fixed
// keys and custom commands are listed too (changed in the file only).
//
// Topic `set.shortcuts`; action `set.shortcuts`. While a shortcut records,
// Rust takes the next chord before any key binding runs.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { btn, col, hit, row, sectionLabel, tag } from "../lib/kit.js";
import { kbd } from "../lib/shell.js";
import { tipButton } from "../lib/forms.js";

export function render(ctx) {
  const { view, th, p, show } = ctx;
  const s = view.state("set.shortcuts");
  if (!s) return div();
  const act = (op, args) => view.act("set.shortcuts", { op, ...args });
  const head = row()
    .px(24)
    .py(10)
    .gap(8)
    .border_b_1()
    .border_color(p.line)
    .child(div().flex_1().min_w_0().text_size(12).line_height("17px").text_color(p.fg3).whitespace_normal().child(t("keys.intro")))
    .child(btn("keys-reveal", t("keys.show_file"), "ghost", true, th).on_click(() => act("reveal")))
    .child(btn("keys-reset-all", t("keys.reset_all"), "secondary", true, th).on_click(() => act("reset_all")));
  const problems = s.problems.map((d) =>
    row()
      .px(24)
      .py(4)
      .gap(8)
      .items_start()
      .child(tag(t(d.error ? "keys.error" : "keys.warning"), d.error ? "err" : "info", p))
      .child(div().flex_1().min_w_0().text_size(12).line_height("17px").text_color(p.fg2).whitespace_normal().child(d.message)),
  );
  const rows = [];
  for (const g of s.groups) {
    const list = g.rows.filter((r) => show(`${r.label} ${r.keys}`));
    if (list.length === 0) continue;
    rows.push(div().px(24).pt(14).pb(4).child(sectionLabel(g.title, p)));
    for (const r of list) {
      const recording = s.recording === r.id;
      const keys = hit(`rec-${r.id}`)
        .flex()
        .items_center()
        .h(24)
        .px(4)
        .rounded(6)
        .cursor_pointer()
        .when(recording, (d) => d.bg(p.accent_soft))
        .when(!recording, (d) => d.hover((h) => h.bg(p.hover)))
        .child(kbd(recording ? t("keys.press") : r.keys, th))
        .on_click(() => act("record", { id: r.id }));
      rows.push(
        row()
          .h(44)
          .flex_none()
          .px(24)
          .gap(16)
          .border_b_1()
          .border_color(p.line)
          .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(r.label))
          .child(
            row()
              .gap(4)
              .flex_none()
              .child(keys)
              .when(r.custom, (d) => d.child(tipButton(`reset-${r.id}`, "rotate-ccw", t("keys.reset"), 24, 12, p, () => act("reset", { id: r.id }))))
              .child(tipButton(`unbind-${r.id}`, "x", t("keys.remove"), 24, 12, p, () => act("unbind", { id: r.id }))),
          ),
      );
    }
  }
  for (const f of s.fixed) {
    if (!show(`${f.label} ${f.keys}`)) continue;
    rows.push(
      row()
        .h(40)
        .flex_none()
        .px(24)
        .gap(16)
        .border_b_1()
        .border_color(p.line)
        .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg2).child(f.label))
        .child(kbd(f.keys, th)),
    );
  }
  return col()
    .child(head)
    .children(problems)
    .when(!!s.note, (d) => d.child(div().px(24).py(6).text_size(12).line_height("17px").text_color(s.note.bad ? p.st_err : p.st_done).whitespace_normal().child(s.note.text)))
    .children(rows);
}
