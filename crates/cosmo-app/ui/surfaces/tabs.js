// The Tabs place: a worktree's tabs and panes. Every surface is a tab — a
// terminal, an agent session, a file, a diff, a pull request — inside a tab
// group; groups split right or down and nest, dividers drag. A tab drags
// within its strip to reorder, onto another group to move there, onto a
// group's edge to open a new group there (the drop zone shows). An empty
// group shows the landing: new terminal, new agent, then "/" searches the
// worktree's sessions, terminals and files. Ctrl+Tab opens the recent-tab
// switcher; the header switches the worktree, adds tabs, splits and pops the
// tabs out into a window of their own.
//
// Rust (`places/tabs.rs`) keeps the layout, the processes and the keys; its
// natives draw what a script cannot (`tabs_frame`, `tab_split`, `tab_group`,
// `tab_drag`, `tab_end`, `tab_body`); a tab's content is the shared
// `terminal` native or a Rust view (`task_view`).
//
// Props: see `Props` in `places/tabs.rs` (+ `owner`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, QUICK, btn, col, empty, enter, fade, field, floatMenu, ico, iconButton, menuLabel, menuRow, menuSep, probe, row, shield, withAlpha, withTip } from "../lib/kit.js";
import { view } from "../lib/tasks.js";
import { scrollBox } from "../lib/session.js";
import { placeHeader, terminal, titleText } from "../lib/work.js";

export default class Tabs extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (s.closed) return div().size_full().child(empty("folder-x", t("tabs.closed"), "", p));
    if (!s.groups) return div().size_full();
    this.s = s;
    const groups = new Map(s.groups.map((g) => [g.id, g]));
    return Native.new("tabs-frame", { kind: "tabs_frame", owner: s.owner })
      .child(this.header(s, th, cx))
      .child(div().flex_1().min_h_0().p(8).bg(p.bg_sunk).flex().child(this.node(s.tree, groups, th, cx)))
      .when(s.menu?.kind === "tab", (d) => d.child(this.tabMenu(s.menu, th, cx)))
      .when(!!s.switcher, (d) => d.child(this.switcher(s.switcher, th, cx)));
  }

  header(s, th, cx) {
    const p = th.colors;
    const folderMenu = s.menu?.kind === "folder" ? this.folderMenu(s.menu, th, cx) : null;
    const newMenu = s.menu?.kind === "new" ? this.newMenu("header", "tabs-new-menu", th, cx) : null;
    const folder = col().child(
      probe(div().id("tabs-folder"), "tabs-folder")
        .flex()
        .flex_row()
        .items_center()
        .gap(4)
        .mt(1)
        .min_w_0()
        .max_w(360)
        .text_size(12)
        .line_height("18px")
        .text_color(p.fg3)
        .cursor_pointer()
        .group("tabs-folder")
        .hover((d) => d.text_color(p.fg))
        .child(ico("git-branch", 12, p.fg3))
        .child(div().min_w_0().truncate().child(s.folder))
        .child(ico("chevron-down", 12, p.fg3))
        .tooltip(s.path)
        .on_click(() => this.do("folder_menu")),
    );
    const right = row()
      .gap(2)
      .flex_none()
      .child(
        col()
          .child(iconButton("tabs-new", "plus", t("tabs.new_tab"), 28, 14, p, () => this.do("new_menu", { group: "header" })))
          .when(!!newMenu, (d) => d.child(newMenu)),
      )
      .child(iconButton("tabs-split-right", "square-split-horizontal", t("tabs.split_right"), 28, 14, p, () => this.do("split", { down: false })))
      .child(iconButton("tabs-split-down", "square-split-vertical", t("tabs.split_down"), 28, 14, p, () => this.do("split", { down: true })))
      .when(!s.popout, (d) => d.child(iconButton("tabs-popout", "square-arrow-out-up-right", t("tabs.pop_out"), 28, 14, p, () => this.do("pop_out"))));
    return placeHeader("tabs-header", "panels-top-left", titleText(s.title, p), [folder.when(!!folderMenu, (d) => d.child(folderMenu))], [right], p);
  }

  /** A node of the group tree: a group, or a split of nodes (`tab_split`). */
  node(n, groups, th, cx) {
    if (n.group !== undefined) return this.group(groups.get(n.group), th, cx);
    return Native.new(`tab-split-${n.path.join(".")}`, { kind: "tab_split", owner: this.s.owner, path: n.path, axis: n.axis }).children(n.children.map((c) => this.node(c, groups, th, cx)));
  }

  group(g, th, cx) {
    const p = th.colors;
    if (!g) return div();
    const owner = this.s.owner;
    const newMenu = g.new_menu ? this.newMenu(g.id, `tab-new-menu-${g.id}`, th, cx) : null;
    const strip = div()
      .id(`tab-strip-${g.id}`)
      .h(32)
      .flex_none()
      .flex()
      .flex_row()
      .items_center()
      .border_b_1()
      .border_color(p.sheet_line)
      .bg(p.bg_sunk)
      .child(
        div()
          .id(`tab-strip-tabs-${g.id}`)
          .h_full()
          .flex()
          .flex_row()
          .flex_shrink(1)
          .min_w_0()
          .overflow_x_scroll()
          .children(g.tabs.map((tab, i) => this.tab(tab, g, i, th))),
      )
      .child(
        col()
          .px(4)
          .flex_none()
          .child(iconButton(`tab-new-${g.id}`, "plus", t("tabs.new_tab"), 24, 13, p, () => this.do("new_menu", { group: g.id })))
          .when(!!newMenu, (d) => d.child(newMenu)),
      )
      .child(Native.new(`tab-end-${g.id}`, { kind: "tab_end", owner, group: g.id, end: g.tabs.length }));
    const body = Native.new(`tab-body-${g.id}`, { kind: "tab_body", owner, group: g.id }).child(this.content(g, th, cx));
    return probe(col().id(`tab-group-${g.id}`), `tab-group-${g.id}`)
      .size_full()
      .min_w_0()
      .min_h_0()
      .rounded(8)
      .overflow_hidden()
      .border_1()
      .border_color(g.ring ? withAlpha(p.accent, 0.5) : p.card_line)
      .bg(p.sheet)
      .child(Native.new(`tab-group-in-${g.id}`, { kind: "tab_group", owner, group: g.id }).child(strip).child(body));
  }

  tab(tab, g, i, th) {
    const p = th.colors;
    if (tab.renaming !== null && tab.renaming !== undefined) {
      return div()
        .w(180)
        .h_full()
        .px(4)
        .flex()
        .items_center()
        .flex_none()
        .child(
          field(this, `tab-rename-${tab.renaming}`, {
            value: tab.label,
            placeholder: t("tabs.rename_placeholder"),
            autofocus: true,
            select_all: true,
            h: 24,
            id: "tab-rename",
            onEnter: (text) => this.do("rename_done", { text }),
            onBlur: (text) => this.do("rename_done", { text }),
            onEscape: () => this.do("rename_cancel"),
          }),
        );
    }
    const active = tab.active;
    const look = probe(div().id(`tab-${tab.id}`), `tab-${tab.id}`)
      .group(`tab-g-${tab.id}`)
      .relative()
      .h_full()
      .min_w_0()
      .max_w(220)
      .pl(10)
      .pr(4)
      .flex()
      .flex_row()
      .items_center()
      .gap(6)
      .border_r_1()
      .border_color(p.sheet_line)
      .cursor_pointer()
      .text_size(12)
      .text_color(active ? p.fg : p.fg3)
      .when(active, (d) => d.bg(p.sheet))
      .when(!active, (d) => d.hover((s) => s.bg(p.hover).text_color(p.fg2)))
      // The active tab's bar marks the focused group.
      .when(active && g.focused, (d) => d.child(div().absolute().top(0).left(0).right(0).h(2).bg(p.accent)))
      .child(tab.favicon ? Native.new(`tab-fav-${tab.id}`, { kind: "tab_favicon", owner: this.s.owner, tab: tab.id }) : ico(tab.icon, 13, active ? p.fg2 : p.fg3))
      .child(div().min_w_0().truncate().child(tab.title))
      .tooltip(tab.title)
      .child(
        iconButton(`tab-close-${tab.id}`, "x", t("tabs.close"), 18, 11, p, (_e, cx) => {
          cx.stop_propagation();
          this.do("close", { tab: tab.id });
        }),
      )
      .on_click((e) => (e.click_count >= 2 ? this.do("rename", { tab: tab.id }) : this.do("activate", { tab: tab.id })))
      .on_mouse_down("middle", () => this.do("close", { tab: tab.id }))
      .on_mouse_down("right", (e) => this.do("tab_menu", { tab: tab.id, x: e.position.x, y: e.position.y }));
    return Native.new(`tab-drag-${tab.id}`, { kind: "tab_drag", owner: this.s.owner, tab: tab.id, group: g.id, index: i, label: tab.title, icon: tab.icon }).child(look);
  }

  content(g, th, cx) {
    const p = th.colors;
    const c = g.content;
    switch (c.kind) {
      case "terminal":
        return div().size_full().p(6).bg(p.term_bg).flex().child(terminal(c.key));
      case "view":
        return div().size_full().min_w_0().flex().child(view(c.key));
      case "pr":
        return col()
          .size_full()
          .items_center()
          .justify_center()
          .gap(12)
          .child(div().h(140).child(empty("git-pull-request", `#${c.number}`, t("tabs.pr_hint"), p)))
          .child(btn("tab-pr-open", t("tabs.pr_open"), "secondary", true, th).on_click(() => this.do("pr_open")));
      case "starting":
        // Its shell starts off the window's thread: a quiet line where its
        // prompt comes, not a notice (it is there a moment later).
        return div().size_full().p(6).bg(p.term_bg).flex().child(div().id(`tab-starting-${g.id}`).flex_1().p(8).text_size(12).text_color(p.fg4).child(t("term.starting")));
      case "failed":
        return div().size_full().child(empty("square-terminal", t("term.failed"), c.error, p));
      case "landing":
        return this.landing(g, c, th, cx);
      default:
        return div().size_full().child(empty("circle-slash", t("tabs.gone"), "", p));
    }
  }

  landing(g, c, th, cx) {
    const p = th.colors;
    const rows = c.rows.map((r, i) =>
      menuRow(`tab-landing-${i}`, r.icon, r.label, p, { trail: r.hint ? withTip(div().max_w(260).truncate().text_size(11).text_color(p.fg4).child(r.hint), r.hint) : null })
        .when(i === c.sel, (d) => d.bg(p.hover))
        .on_click(() => this.do("pick", { group: g.id, i })),
    );
    // The rows scroll past 360 px, with a scrollbar; the keyboard's row
    // stays in view.
    const sel = typeof c.sel === "number" ? c.sel : null;
    const list = div()
      .w(420)
      .max_w_full()
      .child(scrollBox(`tab-landing-list-${g.id}`, { to: sel === null ? null : [sel + 1, sel], max_h: 360 }).children(rows));
    return col()
      .id(`tab-landing-${g.id}`)
      .size_full()
      .items_center()
      .pt(48)
      .px(16)
      .gap(10)
      .child(div().text_size(13).text_color(p.fg3).child(t("tabs.landing_title")))
      .child(
        div()
          .w(420)
          .max_w_full()
          .on_key_down((e, cx) => {
            const by = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
            if (!by) return;
            this.do("move", { group: g.id, by });
            cx.stop_propagation();
          })
          .child(
            field(this, `tab-landing-q-${g.id}`, {
              placeholder: t("tabs.landing_search"),
              prefix: "search",
              h: 32,
              focus: c.focus || null,
              onChange: (text) => this.do("query", { group: g.id, text }),
              onEnter: () => this.do("pick", { group: g.id, i: null }),
              onEscape: () => this.do("query", { group: g.id, text: "" }),
            }),
          ),
      )
      .child(fade(this, cx, list, `tab-landing-in-${g.id}`, QUICK));
  }

  newMenu(group, key, th, cx) {
    const p = th.colors;
    const items = [
      menuRow("tm-terminal", "square-terminal", t("tabs.new_terminal"), p).on_click(() => this.do("new_terminal", { group })),
      menuRow("tm-agent", "bot", t("tabs.new_agent"), p).on_click(() => this.do("new_agent", { group })),
      menuRow("tm-browser", "globe", t("tabs.new_browser"), p).on_click(() => this.do("new_browser", { group })),
      menuRow("tm-file", "search", t("tabs.open_file"), p).on_click(() => this.do("open_file", { group })),
    ];
    return floatMenu(this, cx, key, items, 220, th, () => this.do("menu_close"), { priority: 3 });
  }

  tabMenu(m, th, cx) {
    const p = th.colors;
    const tab = m.tab;
    const items = [
      menuRow("tab-m-rename", "pencil", t("tabs.rename"), p).on_click(() => this.do("rename", { tab })),
      menuRow("tab-m-split-right", "square-split-horizontal", t("tabs.move_right"), p).on_click(() => this.do("move_right", { tab })),
      menuRow("tab-m-split-down", "square-split-vertical", t("tabs.move_down"), p).on_click(() => this.do("move_down", { tab })),
      menuRow("tab-m-copy-id", "copy", t("tabs.copy_id"), p).on_click(() => this.do("copy_id", { tab })),
      menuSep(p),
      menuRow("tab-m-close-others", "x", t("tabs.close_others"), p).on_click(() => this.do("close_others", { tab })),
      menuRow("tab-m-close", "x", t("tabs.close"), p).on_click(() => this.do("close", { tab })),
    ];
    return floatMenu(this, cx, "tab-menu", items, 220, th, () => this.do("menu_close"), { at: { x: m.x, y: m.y }, priority: 3 });
  }

  folderMenu(m, th, cx) {
    const p = th.colors;
    const items = [menuLabel(t("tabs.worktrees"), p)];
    m.folders.forEach((f, i) => items.push(menuRow(`tab-folder-${i}`, f.main ? "folder" : "git-branch", f.name, p, { trail: null, selected: f.on }).on_click(() => this.do("folder", { i }))));
    return floatMenu(this, cx, "tab-folder-menu", items, 260, th, () => this.do("menu_close"), { priority: 3 });
  }

  /** Ctrl+Tab: the tabs most recently used first; releasing Ctrl switches. */
  switcher(sw, th, cx) {
    const p = th.colors;
    const box = probe(col().id("tab-switcher"), "tab-switcher")
      .w(360)
      .max_h(420)
      .py(6)
      .bg(p.raised)
      .rounded(10)
      .shadow(th.shadows.pop)
      .overflow_hidden()
      .child(shield("tab-switcher-shield"))
      .child(div().px(12).pb(4).text_size(11).text_color(p.fg3).child(t("tabs.recent")))
      // Many tabs scroll, with a scrollbar, and the picked one stays in view.
      .child(scrollBox(`tab-switcher-${this.s.owner}`, { to: [sw.at + 1, sw.at], max_h: 380 }).children(sw.rows.map((r, i) => menuRow(`tab-recent-${i}`, r.icon, r.label, p, { trail: null, selected: i === sw.at }).on_click(() => this.do("switch_to", { i })))));
    return div().absolute().inset_0().flex().justify_center().items_start().pt(80).child(enter(this, cx, box, "tab-switcher-in", 0, -6, BASE));
  }
}
