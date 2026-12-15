// Settings › Terminal: font, size, line height, zoom, cursor, the colour
// theme (a menu; imports from Ghostty, Warp and YAML files), clipboard and
// link behaviour, scrolling, the shell and its mode, where new terminals
// start, the floating terminal's folder, the running-terminal limit,
// administrator mode on Windows, and Quick Commands (global or the
// workspace's own).
//
// Topic `set.terminal`; action `set.terminal`. The text settings are Rust
// fields saved on Enter and when left.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { btn, col, cut, fieldText, floatMenu, ico, iconButton, menuRow, row, segs, selectBox, tag, textField, toggle } from "../lib/kit.js";
import { srow, stepper } from "../lib/forms.js";

const SWITCHES = [
  ["tset-copy-select", "tset.copy_on_select", "copy_on_select"],
  ["tset-copied", "tset.copied_toast", "copied_toast"],
  ["tset-osc52", "tset.clipboard_write", "clipboard_write"],
  ["tset-images", "tset.inline_images", "inline_images"],
  ["tset-links", "tset.link_actions", "link_actions"],
  ["tset-links-cosmo", "tset.links_in_cosmo", "links_in_cosmo"],
  ["tset-right", "tset.right_clicks", "right_clicks"],
  ["tset-veil", "tset.pane_veil", "pane_veil"],
];

export function render(ctx) {
  const { view, cx, th, p, show } = ctx;
  const s = view.state("set.terminal");
  if (!s) return div();
  const act = (op, args) => view.act("set.terminal", { op, ...args });
  const rows = [];
  const add = (key, control) => {
    const label = t(key);
    if (show(label)) rows.push(srow(label, control, p));
  };
  // A text setting: saved on Enter and when the field is left.
  const text = (what, placeholder, w) => {
    const save = (value) => act("text", { what, text: value });
    return textField(view, `tset-${what}`, { value: s.text[what], rev: s.rev, placeholder, onEnter: save, onBlur: save }, w);
  };
  const addQuick = () => act("qc_add", { label: fieldText(view, "tset-qc-label"), command: fieldText(view, "tset-qc-command") });
  const step = (id, what, value) => stepper(id, value, th, t("tset.less"), t("tset.more"), (up) => act("step", { what, up }));

  // The font family: a select and its menu of the installed monospaced
  // families, each row in its own font (listed when the menu first opens).
  const fontOpen = view.menu === "tset-font";
  const pickFont = (name) => (_e, cx) => {
    view.menu = null;
    act("font", { name });
    cx.notify();
  };
  const fontRows = [menuRow("tset-font-bundled", null, t("tset.font_bundled"), p, { selected: !s.font_custom }).on_click(pickFont(""))];
  if (!s.fonts) fontRows.push(menuRow("tset-font-loading", null, t("tset.font_loading"), p, { check: false }));
  else
    s.fonts.forEach((f, i) =>
      fontRows.push(menuRow(`tset-font-${i}`, null, div().font_family(f.name).child(f.name), p, { selected: f.on }).on_click(pickFont(f.name))),
    );
  add(
    "tset.font",
    col()
      .w(220)
      .child(
        selectBox("tset-font", s.font, ico("type", 14, th.colors.fg3), fontOpen, th).on_click((_e, cx) => {
          if (!fontOpen) act("fonts");
          view.toggleMenu("tset-font", cx);
        }),
      )
      .when(fontOpen, (d) => d.child(floatMenu(view, cx, "tset-font", fontRows, 300, th, (cx) => view.closeMenu(cx), { maxH: 360 }))),
  );
  add("tset.font_size", step("tset-size", "size", s.size));
  add("tset.line_height", step("tset-line", "line", s.line));
  add("tset.zoom", step("tset-zoom", "zoom", s.zoom));
  add("tset.cursor", segs(s.cursors, th, (it) => act("cursor", { v: it.id })));
  // The colour theme: a select and its menu.
  const open = view.menu === "tset-theme";
  const themes = s.themes.map((th2, i) =>
    menuRow(`tset-theme-${i}`, null, th2.label, p, { selected: th2.on }).on_click((_e, cx) => {
      view.menu = null;
      act("theme", { name: th2.name });
      cx.notify();
    }),
  );
  add(
    "tset.theme",
    col()
      .w(220)
      .child(selectBox("tset-theme", s.theme, ico("palette", 14, th.colors.fg3), open, th).on_click((_e, cx) => view.toggleMenu("tset-theme", cx)))
      .when(open, (d) => d.child(floatMenu(view, cx, "tset-theme", themes, 220, th, (cx) => view.closeMenu(cx), { maxH: 360 }))),
  );
  add(
    "tset.import",
    row()
      .gap(6)
      .flex_wrap()
      .child(btn("tset-ghostty", t("tset.import_ghostty"), "secondary", true, th).on_click(() => act("ghostty")))
      .child(btn("tset-warp", t("tset.import_warp"), "secondary", true, th).on_click(() => act("warp")))
      .child(btn("tset-yaml", t("tset.import_yaml"), "secondary", true, th).on_click(() => act("yaml"))),
  );
  for (const [id, key, what] of SWITCHES) add(key, toggle(id, s.switches[what], th, () => act("toggle", { what })));
  add("tset.scroll_speed", step("tset-speed", "speed", s.speed));
  add("tset.scrollback", text("scrollback", "10000", 120));
  if (s.mac) add("tset.option_as_alt", toggle("tset-option-alt", s.switches.option_as_alt, th, () => act("toggle", { what: "option_as_alt" })));
  add(
    "tset.shell",
    segs(
      s.shells.map((sh) => ({ id: `tset-shell-${sh.id}`, label: sh.label, on: sh.on, off: !sh.ok, v: sh.id })),
      th,
      (it) => act("shell", { v: it.v }),
    ),
  );
  if (s.custom_shell) {
    add("tset.custom_shell", text("custom_shell", t("tset.custom_shell_placeholder"), 260));
    add("tset.shell_args", text("shell_args", t("tset.shell_args_placeholder"), 260));
  }
  if (!s.windows) add("tset.shell_mode", segs(s.modes, th, (it) => act("mode", { v: it.id })));
  add("tset.new_cwd", segs(s.cwds, th, (it) => act("cwd", { v: it.id })));
  if (s.cwd_path) add("tset.cwd_folder", text("cwd_path", t("tset.folder_placeholder"), 260));
  add("tset.floating_cwd", text("floating_cwd", "~", 200));
  add("tset.max_terminals", step("tset-limit", "limit", s.limit));
  if (s.windows) {
    const state = { yes: tag(t("tset.admin_yes"), "ok", p), no: tag(t("tset.admin_no"), "neutral", p) }[s.admin] ?? tag(t("tset.admin_unknown"), "neutral", p);
    add(
      "tset.admin",
      row()
        .gap(8)
        .child(state)
        .when(s.admin !== "yes", (d) => d.child(btn("tset-admin", t("tset.admin_restart"), "secondary", true, th).on_click(() => act("admin")))),
    );
  }

  // Quick Commands: label, command, Enter after it; global or this workspace's.
  if (show(t("term.quick_commands"))) {
    const scope = [{ id: "tset-qc-global", label: t("tset.qc_global"), on: !s.project_scope, project: false }];
    if (s.has_ws) scope.push({ id: "tset-qc-project", label: t("tset.qc_project"), on: s.project_scope, project: true });
    rows.push(srow(t("term.quick_commands"), segs(scope, th, (it) => act("scope", { project: it.project })), p));
    s.quick.forEach((q, i) => {
      rows.push(
        row()
          .px(24)
          .py(6)
          .gap(12)
          .border_b_1()
          .border_color(p.line)
          .child(ico("zap", 13, p.fg3))
          .child(div().w(140).flex_none().flex().child(cut(q.label, div().text_size(13).text_color(p.fg))))
          .child(cut(q.command, div().font_family(th.fonts.mono).text_size(12).text_color(p.fg2)))
          .child(div().flex_none().text_size(12).text_color(p.fg3).child(t("tset.qc_enter")))
          .child(toggle(`tset-qc-enter-${i}`, q.enter, th, () => act("qc_enter", { i })))
          .child(iconButton(`tset-qc-copy-${i}`, "copy", t("term.copy"), 24, 13, p, () => act("qc_copy", { i })))
          .child(iconButton(`tset-qc-del-${i}`, "trash", t("common.remove"), 24, 13, p, () => act("qc_del", { i }))),
      );
    });
    rows.push(
      row()
        .px(24)
        .py(10)
        .gap(8)
        .child(textField(view, "tset-qc-label", { value: "", rev: s.qc_rev, placeholder: t("tset.qc_label") }, 140))
        .child(textField(view, "tset-qc-command", { value: "", rev: s.qc_rev, placeholder: t("tset.qc_command"), onEnter: () => addQuick() }))
        .child(btn("tset-qc-add", t("tset.qc_add"), "secondary", true, th).on_click(() => addQuick())),
    );
  }
  return col().children(rows).child(div().h(8));
}
