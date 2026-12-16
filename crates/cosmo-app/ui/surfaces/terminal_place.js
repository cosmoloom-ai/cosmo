// The Terminal place: a plain shell (pane) in the workspace or a worktree.
// A 64 px header (name — double-click or F2 renames it in place —, folder,
// an agent started by hand there, image chips, new terminal and Quick
// Commands, split, zoom, open in tabs, close) above the framed panes.
// Terminals split together show side by side or stacked; the focused pane
// has the accent frame, the others fade a little (veil); dividers drag and
// a pane drags by its grip onto another (the middle swaps, an edge docks).
// Right-clicking the header opens the pane menu.
//
// Rust (`places/terminal.rs`) keeps the panes, the shells and the keys; its
// natives draw what a script cannot: `term_frame` (keys, actions, the
// pointer while a divider drags), `term_split` (a split and its dividers),
// `term_drop` / `term_grip` (pane drag) and the shared `terminal`.
//
// Props: see `Props` in `places/terminal.rs`. Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { col, empty, field, floatMenu, ico, iconButton, menuLabel, menuRow, menuSep, probe, row, statusDot, withAlpha } from "../lib/kit.js";
import { detailLine, placeHeader, terminal, titleText } from "../lib/work.js";

const PANE_ITEMS = [
  ["hm-split-right", "square-split-horizontal", "term.split_right", "split_right"],
  ["hm-split-down", "square-split-vertical", "term.split_down", "split_down"],
  ["hm-rename", "pencil", "term.rename", "rename"],
  ["hm-zoom", "maximize-2", "term.zoom", "zoom"],
  ["hm-equalize", "columns-3", "term.equalize", "equalize"],
  ["hm-last", "undo-2", "term.last_pane", "last"],
  ["hm-edit-scrollback", "file-pen", "term.edit_scrollback", "edit_scrollback"],
  ["hm-close", "x", "term.close_pane", "close"],
];

/** A pane whose shell starts off the window's thread: a quiet line where
 * its prompt comes, not a notice (it is there a moment later). */
const starting = (id, p) => div().id(id).flex_1().p(8).text_size(12).text_color(p.fg4).child(t("term.starting"));

export default class TerminalPlace extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.id) return div().size_full();
    const panes = new Map(s.panes.map((x) => [x.id, x]));
    return Native.new("term-frame", { kind: "term_frame", id: s.id })
      .child(this.header(s, th, cx))
      .child(div().flex_1().min_h_0().p(12).bg(p.sheet).flex().child(this.node(s.tree, s, panes, th)))
      .when(s.menu?.kind === "pane", (d) => d.child(this.paneMenu(s, th, cx)));
  }

  header(s, th, cx) {
    const p = th.colors;
    const title =
      s.renaming !== null && s.renaming !== undefined
        ? div()
            .w(240)
            .child(
              field(this, `rename-${s.renaming}`, {
                value: s.raw_name,
                placeholder: t("term.rename_placeholder"),
                autofocus: true,
                select_all: true,
                h: 28,
                id: "term-rename",
                onEnter: (text) => this.do("rename_done", { text }),
                onBlur: (text) => this.do("rename_done", { text }),
                onEscape: () => this.do("rename_cancel"),
              }),
            )
        : probe(div().id("term-title"), "term-title")
            .min_w_0()
            .child(titleText(s.name, p))
            .on_click((e) => {
              if (e.click_count >= 2) this.do("rename");
            });
    const lines = [detailLine("folder", s.cwd, null, p).tooltip(s.cwd)];
    if (s.agent) {
      const color = { working: p.accent_text, waiting: p.st_wait_text, error: p.st_err }[s.agent.status] ?? p.fg3;
      lines.push(probe(row().id("term-agent"), "term-agent").gap(4).min_w_0().text_size(12).line_height("18px").text_color(color).whitespace_nowrap().child(statusDot(s.agent.status, p)).child(div().min_w_0().truncate().child(s.agent.text)).tooltip(s.agent.text));
    }
    const chips = s.images.length
      ? [
          row()
            .gap(4)
            .flex_none()
            .children(
              s.images.map((img, i) =>
                probe(div().id(`term-image-${i}`), `term-image-${i}`)
                  .h(24)
                  .max_w(140)
                  .px(8)
                  .flex()
                  .flex_row()
                  .items_center()
                  .gap(4)
                  .rounded(6)
                  .bg(p.hover)
                  .cursor_pointer()
                  .text_size(11)
                  .text_color(p.fg2)
                  .hover((d) => d.bg(p.active))
                  .child(ico("image", 12, p.fg3))
                  .child(div().min_w_0().truncate().child(img.name))
                  .tooltip(img.path)
                  .on_click(() => this.do("open_image", { path: img.path })),
              ),
            ),
        ]
      : [];
    const newMenu = s.menu?.kind === "new" ? this.newMenu(s, th, cx) : null;
    const buttons = row()
      .gap(2)
      .flex_none()
      .child(
        col()
          .child(iconButton("term-new", "plus", t("term.new_menu"), 28, 14, p, () => this.do("new_menu")))
          .when(!!newMenu, (d) => d.child(newMenu)),
      )
      .child(iconButton("term-split-right", "square-split-horizontal", t("term.split_right"), 28, 14, p, () => this.do("split", { down: false })))
      .child(iconButton("term-split-down", "square-split-vertical", t("term.split_down"), 28, 14, p, () => this.do("split", { down: true })))
      .when(s.several, (d) => d.child(iconButton("term-zoom", s.zoomed ? "minimize-2" : "maximize-2", t(s.zoomed ? "term.unzoom" : "term.zoom"), 28, 14, p, () => this.do("zoom"))))
      .child(iconButton("term-open-tabs", "panels-top-left", t("term.open_in_tabs"), 28, 14, p, () => this.do("open_tabs")))
      .child(iconButton("term-close", "x", t("term.close"), 28, 14, p, () => this.do("close")));
    return placeHeader("term-header", "square-terminal", title, lines, [...chips, buttons], p).on_mouse_down("right", (e) => this.do("pane_menu", { x: e.position.x, y: e.position.y }));
  }

  /** A node of the pane tree: a pane, or a split of nodes (`term_split`). */
  node(n, s, panes, th) {
    if (n.pane !== undefined) return this.pane(panes.get(n.pane), s, th);
    return Native.new(`term-split-${n.path.join(".")}`, { kind: "term_split", anchor: s.id, path: n.path, axis: n.axis }).children(n.children.map((c) => this.node(c, s, panes, th)));
  }

  pane(x, s, th) {
    const p = th.colors;
    if (!x) return div();
    const body = x.failed
      ? div()
          .id(`shell-failed-${x.id}`)
          .flex_1()
          .on_click(() => this.do("select", { id: x.id }))
          .child(empty("square-terminal", t("term.failed"), x.error, p))
      : x.starting
        ? starting(`shell-starting-${x.id}`, p).on_click(() => this.do("select", { id: x.id }))
        : terminal(`shell-${x.id}`);
    const grip = x.grip
      ? div()
          .absolute()
          .top(2)
          .left(0)
          .right(0)
          .flex()
          .justify_center()
          .child(
            Native.new(`grip-${x.id}`, { kind: "term_grip", id: x.id, label: x.name }).child(
              div()
                .id(`grip-look-${x.id}`)
                .w(44)
                .h(12)
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .opacity(0.4)
                .hover((d) => d.opacity(1).bg(p.hover))
                .tooltip(t("term.drag_pane"))
                .child(ico("grip-horizontal", 12, p.fg3)),
            ),
          )
      : null;
    return probe(col().id(`shell-pane-${x.id}`), `shell-pane-${x.id}`)
      .relative()
      .flex_1()
      .size_full()
      .min_w_0()
      .min_h_0()
      .rounded(10)
      .bg(p.term_bg)
      .border_1()
      .border_color(x.focused ? p.accent : p.card_line)
      .overflow_hidden()
      .child(
        Native.new(`term-drop-${x.id}`, { kind: "term_drop", id: x.id })
          .child(div().flex_1().min_h_0().flex().child(body))
          // Veil: the panes without the keys fade a little.
          .when(x.veil, (d) => d.child(div().absolute().inset_0().bg(withAlpha(p.sheet, 0.22))))
          .when(!!grip, (d) => d.child(grip)),
      );
  }

  closeMenu() {
    this.do("menu_close");
  }

  paneMenu(s, th, cx) {
    const p = th.colors;
    const m = s.menu;
    const items = PANE_ITEMS.map(([id, icon, label, action]) => menuRow(id, icon, t(label), p).on_click(() => this.do("pane", { action })));
    items.push(menuSep(p));
    items.push(menuRow("hm-swap-left", "arrow-left", t("term.swap_left"), p).on_click(() => this.do("swap", { left: true })));
    items.push(menuRow("hm-swap-right", "arrow-right", t("term.swap_right"), p).on_click(() => this.do("swap", { left: false })));
    items.push(menuRow("hm-move-up", "arrow-up", t("term.move_up"), p).on_click(() => this.do("move_tab", { by: -1 })));
    items.push(menuRow("hm-move-down", "arrow-down", t("term.move_down"), p).on_click(() => this.do("move_tab", { by: 1 })));
    items.push(menuSep(p));
    items.push(menuRow("hm-open-tabs", "panels-top-left", t("term.open_in_tabs"), p).on_click(() => this.do("open_tabs")));
    if (m.several) items.push(menuRow("hm-move-new-tab", "square-arrow-out-up-right", t("term.move_new_tab"), p).on_click(() => this.do("move_new_tab")));
    m.layouts.forEach((name, i) => items.push(menuRow(`hm-move-into-${i}`, "arrow-right-left", name, p).on_click(() => this.do("move_into", { i }))));
    m.others.forEach((name, i) => items.push(menuRow(`hm-move-ws-${i}`, "folder-git-2", name, p).on_click(() => this.do("move_ws", { i }))));
    return floatMenu(this, cx, "term-pane-menu", items, 230, th, () => this.closeMenu(), { at: { x: m.x, y: m.y }, priority: 3 });
  }

  newMenu(s, th, cx) {
    const p = th.colors;
    const m = s.menu;
    const items = [menuRow("nm-default", "square-terminal", t("term.new"), p).on_click(() => this.do("new_terminal", { shell: null, quick: null }))];
    if (m.shells.length) {
      items.push(menuLabel(t("term.new_in_shell"), p));
      m.shells.forEach((label, i) => items.push(menuRow(`nm-shell-${i}`, "terminal", label, p).on_click(() => this.do("new_terminal", { shell: i, quick: null }))));
    }
    items.push(menuLabel(t("term.quick_commands"), p));
    if (!m.quick.length) items.push(div().px(12).py(6).max_w(260).text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(t("term.quick_commands_empty")));
    m.quick.forEach((q, i) =>
      items.push(
        menuRow(`nm-quick-${i}`, "zap", q.label, p, { trail: div().max_w(120).truncate().text_size(11).text_color(p.fg4).child(q.command) })
          .tooltip(q.command)
          .on_click(() => this.do("new_terminal", { shell: null, quick: i })),
      ),
    );
    return floatMenu(this, cx, "term-new-menu", items, 260, th, () => this.closeMenu(), { priority: 3 });
  }
}
