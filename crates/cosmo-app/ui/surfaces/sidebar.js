// The sidebar: logo, New task, the places (Agents, Project, Code, Tabs,
// Git), then every open workspace with its worktrees, agents and terminals;
// the header filters, folds and adds workspaces; footer: Settings and theme.
//
// Reads the `sidebar` topic (the tree, ready to draw) and runs the `side.*`
// actions; the menus' contents that cost something (recent folders,
// editors, parents, programs, plugin actions) are asked for when a menu
// opens (`side.*` queries). Local state only: which menu is open, the
// worktrees selected with Ctrl/Shift, folds playing, branches ticked in
// Review branches.
//
// Rust draws the natives: the sidebar's box and resize edge
// (`side_frame`), workspace drag and drop (`side_drag`), the fold
// chevron, the spinner and repository logos; menus and dialogs float in
// the kit's layers. The text fields are the kit's `field` (Rust inputs the
// script places); what is typed goes to Rust with `side.*_text` actions.

import { div, svg } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, MEDIUM, QUICK, SEMIBOLD, SLOW, agentGlyph, btn, clamp, col, crewGlyph, dialog, dot, fade, field, floatMenu, hit, ico, iconButton, kbd, menuLabel, menuRow, menuSep, mono, row, sectionLabel, shutByPress, subRow, withAlpha, withTip } from "../lib/kit.js";
import { linkChip, pill, statusMark } from "../lib/sidebar.js";

/** One row of the tree, and the 1 px between rows. */
const ROW = 28;
const LANE = 18;
const GAP = 1;
const STATUSES = ["todo", "in-progress", "in-review", "completed"];
const STATUS_TONE = { todo: "fg3", "in-progress": "st_run", "in-review": "st_wait", completed: "st_done" };

/** Height of rows stacked with the 1 px gap. */
function stack(heights) {
  const list = heights.filter((h) => h > 0);
  return list.reduce((a, b) => a + b, 0) + Math.max(0, list.length - 1) * GAP;
}

/** A card status's label (a custom one as written). */
function statusLabel(id) {
  return STATUSES.includes(id) ? t(`side.status_${id.replaceAll("-", "_")}`) : id;
}

function logo(size, p) {
  return div()
    .relative()
    .size(size)
    .flex_none()
    .child(svg("brand/mark-ink-tight.svg").absolute().top(0).left(0).size(size).text_color(p.fg))
    .child(svg("brand/mark-accent-tight.svg").absolute().top(0).left(0).size(size).text_color(p.accent));
}

export default class Sidebar extends Surface {
  setup(cx) {
    /** The open menu: { kind, root?, path?, id?, x?, y?, full?, sub?, ...its contents }. */
    this.menu = null;
    this.menuN = 0;
    /** The menu a press outside just closed (its trigger must not open it again). */
    this.closed = null;
    /** Worktrees selected with Ctrl/Shift-click ("root\npath"), and the anchor. */
    this.sel = [];
    this.anchor = null;
    /** Folds playing: fold key -> { open, n }. */
    this.folds = new Map();
    this.foldN = 0;
    /** Rows selected on the last render, and the generation of each highlight. */
    this.wasSel = new Set();
    this.selKeys = new Map();
    this.selGen = 0;
    /** Branches ticked in Review branches. */
    this.chosen = new Set();
    /** The keyboard of the sheets (Escape closes them). */
    this.sheetFocus = cx.focus_handle();
  }

  // ---- local state -------------------------------------------------------

  menuKey(m) {
    return m ? `${m.kind}|${m.root ?? ""}|${m.path ?? ""}|${m.id ?? ""}` : "";
  }

  /** Open a menu, asking for what it lists. */
  openMenu(m, cx) {
    if (m.kind === "add") m.recent = this.query("side.recent") ?? [];
    if (m.kind === "ws") m.programs = this.query("side.programs") ?? [];
    if (m.kind === "run") m.plugins = this.query("side.plugins") ?? [];
    // Each opening drops in again.
    m.n = ++this.menuN;
    this.menu = m;
    cx.notify();
  }

  /** A trigger's click: open its menu, or close it when it is open. */
  toggleMenu(m, cx) {
    const key = this.menuKey(m);
    if (this.menu && this.menuKey(this.menu) === key) {
      this.menu = null;
      cx.notify();
      return;
    }
    // The press on the trigger already closed it (outside the menu).
    if (this.closed && this.closed.key === key && Date.now() - this.closed.at < 400) {
      this.closed = null;
      return;
    }
    this.openMenu(m, cx);
  }

  closeMenu(cx) {
    if (shutByPress()) this.closed = { key: this.menuKey(this.menu), at: Date.now() };
    this.menu = null;
    cx.notify();
  }

  /** A menu item: the menu closes, then `f` runs. */
  pick(f) {
    return (_e, cx) => {
      this.menu = null;
      f(cx);
      cx.notify();
    };
  }

  /** Open a submenu of the open menu (`data`: what it lists). */
  sub(name, data) {
    return (_e, cx) => {
      if (!this.menu) return;
      this.menu = { ...this.menu, sub: name, data };
      cx.notify();
    };
  }

  isFolded(key, folded) {
    const a = this.folds.get(key);
    return a ? !a.open : folded;
  }

  /** Fold or unfold `key`; the rows slide (not with reduced motion). */
  fold(key, folded, cx, action) {
    const n = ++this.foldN;
    if (!this.theme().reduce_motion) {
      this.folds.set(key, { open: folded, n });
      cx.timer.after(SLOW + 60, (cx) => {
        if (this.folds.get(key)?.n === n) {
          this.folds.delete(key);
          cx.notify();
        }
      });
    }
    this.act(action?.name ?? "side.fold", action?.payload ?? { key });
    cx.notify();
  }

  /**
   * Rows under a fold: as they are while open; while unfolding they grow
   * from nothing and fade in, while folding they shrink and fade out
   * (`height` is known: rows are 28 px); folded, nothing.
   */
  foldBody(cx, key, folded, height, body) {
    const a = this.folds.get(key);
    if (!a || height <= 0) return folded ? null : body;
    const k = `fold-${key}-${a.n}`;
    const started = this.entered.has(k);
    if (!started) {
      this.pendingEnter = this.pendingEnter ?? [];
      this.pendingEnter.push(k);
      this.queueEnter(cx);
    }
    const open = a.open === started;
    return div()
      .id(k)
      .flex_none()
      .overflow_hidden()
      .h(open ? height : 0)
      .opacity(open ? 1 : 0)
      .transition("height", { duration: SLOW, easing: "ease-out" })
      .transition("opacity", { duration: SLOW, easing: "ease-out" })
      .child(body);
  }

  /** Rename `kind` ("wt", "ws", "icon", "run") inline, starting from `text`. */
  rename(kind, at, text) {
    this.menu = null;
    this.act("side.rename", { kind, root: at.root ?? "", path: at.path ?? "", id: at.id ?? "", text });
  }

  renaming(target) {
    return this.snap.rename?.target === target;
  }

  /** Focus the sheet that is about to open (Escape closes it). */
  focusSheet(cx) {
    cx.timer.after(40, () => this.sheetFocus.focus());
  }

  /** A selected row's raised background fades in when it becomes selected. */
  highlight(id, radius, th, cx) {
    this.nowSel.add(id);
    if (!this.wasSel.has(id)) this.selKeys.set(id, ++this.selGen);
    const box = div().absolute().inset_0().rounded(radius).bg(th.colors.lift).shadow(th.shadows.lift);
    return fade(this, cx, box, `sel-${id}-${this.selKeys.get(id)}`, QUICK);
  }

  // ---- render ------------------------------------------------------------

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.state("sidebar");
    if (!s) return div();
    this.snap = s;
    this.nowSel = new Set();
    this.order = [];
    const content = col()
      .flex_1()
      .min_h_0()
      .px(8)
      .pb(8)
      .child(this.top(s, th))
      .child(this.newTask(th))
      .child(this.nav(s, th, cx))
      .child(this.header(s, th, cx))
      .child(this.tree(s, th, cx))
      .when(!!s.kept, (d) => d.child(this.keptNotice(s, th, cx)))
      .when(!!s.guide, (d) => d.child(this.guide(s.guide, th)))
      .child(this.foot(th))
      .when(!!s.kept?.open, (d) => d.child(this.keptSheet(s, th, cx)))
      .when(!!s.externals, (d) => d.child(this.externalsSheet(s, th, cx)))
      .when(!!s.links, (d) => d.child(this.linksSheet(s, th, cx)));
    this.wasSel = this.nowSel;
    // Selected worktrees that left the tree are no longer selected.
    this.sel = this.sel.filter((k) => this.order.includes(k));
    return Native.new("sidebar-frame", { kind: "side_frame" }).child(content);
  }

  top(s, th) {
    const p = th.colors;
    return row()
      .id("side-top")
      .h(48)
      .flex_none()
      .pl(s.mac ? 76 : 8)
      .pr(4)
      .gap(8)
      // Only the logo and the empty part drag the window: on Windows a drag area
      // is the OS caption and takes the click before a button inside it.
      .child(row().id("side-drag").flex_1().h_full().gap(8).window_control_area("drag").child(logo(28, p)))
      .child(iconButton("side-search", "search", `${t("palette.title")} · Ctrl K`, 28, 14, p).on_click(() => this.act("side.cmd", { text: "palette" })))
      .child(iconButton("side-collapse", "panel-left", t("sidebar.hide"), 28, 14, p).on_click(() => this.act("side.cmd", { text: "collapse" })));
  }

  newTask(th) {
    const p = th.colors;
    return hit("new-task")
      .h(32)
      .flex_none()
      .mb(8)
      .pl(10)
      .pr(8)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .rounded(6)
      .bg(p.lift)
      .shadow(th.shadows.lift)
      .cursor_pointer()
      .hover((d) => d.bg(p.sheet))
      .child(ico("plus", 14, p.accent_text))
      .child(div().flex_1().min_w_0().truncate().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(t("task.new")))
      .child(kbd("Ctrl N", th))
      .on_click(() => this.act("side.cmd", { text: "new_task" }));
  }

  nav(s, th, cx) {
    const p = th.colors;
    const item = (id, icon, label, to) => {
      const on = s.nav === to;
      return hit(id)
        .relative()
        .h(30)
        .flex()
        .flex_row()
        .items_center()
        .gap(10)
        .px(8)
        .rounded(7)
        .cursor_pointer()
        .text_size(13)
        .font_weight(MEDIUM)
        .text_color(on ? p.fg : p.fg2)
        .when(on, (d) => d.child(this.highlight(id, 7, th, cx)))
        .when(!on, (d) => d.hover((h) => h.bg(p.hover)))
        .child(ico(icon, 16, on ? p.accent_text : p.fg3))
        .child(div().flex_1().min_w_0().truncate().child(label))
        .on_click(() => this.act("side.go", { text: to }));
    };
    return col()
      .flex_none()
      .gap(1)
      .mb(12)
      .child(item("nav-agents", "bot", t("nav.agents"), "agents"))
      .child(item("nav-project", "layers", t("nav.project"), "project"))
      // Project › Code, one click from anywhere.
      .child(item("nav-code", "file-code", t("project.code"), "code"))
      // Tabs and panes of a worktree.
      .child(item("nav-tabs", "panels-top-left", t("nav.tabs"), "tabs"))
      .child(item("nav-git", "git-branch", t("nav.git"), "git"));
  }

  /** "Workspaces", the filter controls, collapse / expand all and Add workspace. */
  header(s, th, cx) {
    const p = th.colors;
    const filterOpen = this.menu?.kind === "filter";
    const addOpen = this.menu?.kind === "add";
    const count = s.hide.length;
    let out = col()
      .flex_none()
      .child(
        row()
          .h(28)
          .pl(8)
          .gap(2)
          .child(div().flex_1().min_w_0().truncate().child(sectionLabel(t("palette.workspaces"), p)))
          .child(
            iconButton("side-find", "search", t("side.filter"), 22, 12, p)
              .when(s.filtering, (d) => d.bg(p.hover))
              .on_click((_e, cx) => {
                this.menu = null;
                this.act("side.filter", { on: !s.filtering });
                cx.notify();
              }),
          )
          .child(
            div()
              .relative()
              .child(iconButton("side-filter", "list-filter", t("side.filter_menu"), 22, 12, p).when(filterOpen, (d) => d.bg(p.hover)).on_click((_e, cx) => this.toggleMenu({ kind: "filter" }, cx)))
              .when(count > 0, (d) =>
                d.child(
                  row().absolute().top(-2).right(-2).min_w(12).h(12).px(3).rounded(6).bg(p.count_bg).text_color(p.count_fg).text_size(10).justify_center().child(String(count)),
                ),
              ),
          )
          // Workspace Board (kanban of worktrees by status).
          .child(
            iconButton("side-board", "square-kanban", t("board.title"), 22, 12, p).on_click((_e, cx) => {
              this.menu = null;
              this.act("side.cmd", { text: "board" });
              cx.notify();
            }),
          )
          .child(
            iconButton("side-fold-all", s.all_folded ? "chevrons-up-down" : "chevrons-down-up", t(s.all_folded ? "side.expand_all" : "side.collapse_all"), 22, 12, p).on_click(() =>
              this.act("side.fold_all", { on: !s.all_folded }),
            ),
          )
          .child(iconButton("add-ws", "plus", `${t("ws.add")} · Ctrl O`, 22, 12, p).when(addOpen, (d) => d.bg(p.hover)).on_click((_e, cx) => this.toggleMenu({ kind: "add" }, cx))),
      );
    if (filterOpen) out = out.child(this.floating(cx, "filter", this.filterMenu(s, th), 240, th));
    if (s.filtering) {
      const f = field(this, "filter", {
        id: "side-filter-field",
        h: 28,
        autofocus: true,
        placeholder: t("side.filter_placeholder"),
        onChange: (text) => this.act("side.filter_text", { text }),
        onEscape: () => this.act("side.filter", { on: false }),
      });
      out = out.child(div().px(4).pb(4).child(f));
    }
    if (addOpen) out = out.child(this.floating(cx, "add", this.addMenu(th), 240, th));
    return out;
  }

  floating(cx, key, items, width, th, at) {
    return floatMenu(this, cx, `${key}-${this.menu?.n ?? 0}`, items, width, th, (cx) => this.closeMenu(cx), { at });
  }

  filterMenu(s, th) {
    const p = th.colors;
    const items = [menuLabel(t("side.filter_hide"), p)];
    s.hide_all.forEach((id, i) => {
      items.push(menuRow(`hide-${i}`, null, t(`side.hide_${id}`), th.colors, { selected: s.hide.includes(id) }).on_click(() => this.act("side.hide", { key: id })));
    });
    if (s.hide.length > 0) items.push(menuRow("hide-clear", null, t("side.filter_clear"), th.colors).on_click(() => this.act("side.hide_clear")));
    items.push(menuSep(p), menuLabel(t("side.agent_sort"), p));
    [["spaces", "side.sort_spaces"], ["priority", "side.sort_priority"]].forEach(([key, label], i) => {
      items.push(menuRow(`sort-${i}`, null, t(label), th.colors, { selected: s.agent_sort === key }).on_click(() => this.act("side.sort", { key })));
    });
    items.push(menuSep(p), menuRow("symbols", null, t("side.status_symbols"), th.colors, { selected: s.symbols }).on_click(() => this.act("side.symbols")));
    // Card style: PR focused or Minimal worktree cards.
    items.push(menuSep(p), menuLabel(t("side.card_style"), p));
    [["pr_focused", "side.card_pr_focused"], ["minimal", "side.card_minimal"]].forEach(([key, label], i) => {
      items.push(menuRow(`card-style-${i}`, null, t(label), th.colors, { selected: s.card_style === key }).on_click(() => this.act("side.card_style", { key })));
    });
    return items;
  }

  /** Recent folders not open yet, and Open folder (the system picker). */
  addMenu(th) {
    const p = th.colors;
    const recent = this.menu?.recent ?? [];
    const items = [];
    if (recent.length > 0) items.push(menuLabel(t("welcome.recent"), p));
    recent.forEach((r, i) => {
      items.push(withTip(menuRow(`ws-recent-${i}`, "folder", r.name, th.colors).on_click(this.pick(() => this.act("side.open_path", { root: r.path }))), r.path));
    });
    if (items.length > 0) items.push(menuSep(p));
    items.push(menuRow("ws-open", "folder-open", t("ws.open_folder"), th.colors, { trail: kbd("Ctrl O", th) }).on_click(this.pick(() => this.act("side.cmd", { text: "open_folder" }))));
    return items;
  }

  tree(s, th, cx) {
    const several = s.workspaces.length > 1;
    const sections = s.workspaces.map((w, i) => this.section(s, w, i, several, th, cx));
    return hit("sidebar-tree").flex_1().min_h_0().overflow_y_scrollbar().child(col().gap(1).pb(4).children(sections));
  }

  // ---- a workspace -------------------------------------------------------

  section(s, w, i, several, th, cx) {
    const p = th.colors;
    const root = w.root;
    const folded = this.isFolded(w.fold_key, w.folded);
    const menuOpen = this.menu?.kind === "ws" && this.menu.root === root;
    const group = `ws-g-${i}`;
    // With several open, the one on screen reads stronger.
    const nameColor = w.active || !several ? p.fg : p.fg2;
    const actions = row()
      .flex_none()
      .gap(2)
      .when(!menuOpen, (d) => d.invisible().group_hover(group, (h) => h.visible()))
      .child(
        iconButton(`ws-new-${i}`, "plus", t("ws.new_in"), 22, 12, p).on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleMenu({ kind: "ws", root, full: false }, cx);
        }),
      )
      .child(
        iconButton(`ws-close-${i}`, "x", t("palette.close_ws"), 22, 12, p).on_click((_e, cx) => {
          cx.stop_propagation();
          this.menu = null;
          this.act("side.close_ws", { root });
          cx.notify();
        }),
      );
    let head;
    if (this.renaming(`ws:${root}`) || this.renaming(`icon:${root}`)) {
      head = this.renameField(4, th);
    } else {
      head = this.baseRow(`ws-row-${i}`, 4, p)
        .group(group)
        .hover((h) => h.bg(p.hover))
        .child(
          hit(`ws-fold-${i}`)
            .size(16)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .hover((h) => h.bg(p.hover))
            .child(Native.new(`ws-chev-${i}`, { kind: "side_chevron", key: w.fold_key, open: !folded }))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.fold(w.fold_key, folded, cx);
            }),
        )
        .when(!!w.badge, (d) => d.child(this.badge(w, i, p)))
        .child(withTip(div().flex_none().max_w(150).truncate().text_color(nameColor).font_weight(SEMIBOLD).child(w.name), w.name.length > 14 ? w.name : ""))
        // The machine it is on (SSH or WSL; Settings → Machines).
        .when(!!w.machine, (d) => d.child(this.machine(w.machine, p)))
        .when(!!w.branch, (d) => d.child(div().min_w_0().truncate().text_size(12).text_color(p.fg3).child(w.branch)))
        .child(div().flex_1())
        // What waits for the user stays visible while another workspace is in front.
        .when(w.needs > 0 && (folded || !w.active), (d) => d.child(pill(String(w.needs), p.st_wait_text, p.st_wait_soft)))
        .when(folded && w.needs === 0 && !!w.agg, (d) => d.child(statusMark(w.agg, s.symbols, p)))
        .child(actions)
        // On screen: a click folds it; another workspace comes to the front.
        // A double-click renames it.
        .on_click((e, cx) => {
          if (e.click_count > 1) {
            this.rename("ws", { root }, w.name);
            cx.notify();
            return;
          }
          if (w.active) this.fold(w.fold_key, folded, cx);
          else {
            this.menu = null;
            this.act("side.activate", { root });
            cx.notify();
          }
        })
        .on_mouse_down("right", (_e, cx) => this.openMenu({ kind: "ws", root, full: true }, cx));
      // Drag a workspace to reorder; the drop line shows where.
      head = Native.new(`ws-drag-${i}`, { kind: "side_drag", root, name: w.name }).child(head);
    }
    let list = col().id(`ws-sec-${i}`).gap(GAP).child(head);
    if (menuOpen) list = list.child(this.floating(cx, `ws-${i}`, this.wsMenu(w, th), 240, th));

    const rows = [];
    const heights = [];
    for (const job of w.jobs) {
      rows.push(this.jobRow(job, th));
      heights.push(job.error ? ROW + 40 : ROW);
    }
    if (w.nodes.length === 0) {
      // Not a repository (or still loading): agents straight under the folder.
      for (const r of w.runs) {
        rows.push(this.runRow(s, root, r, 20, th, cx));
        heights.push(ROW);
      }
      for (const sh of w.shells) {
        rows.push(this.shellRow(s, root, sh, 20, th, cx));
        heights.push(ROW);
      }
    } else {
      for (const node of w.nodes) {
        const [el, h] = this.worktree(s, w, node, th, cx);
        rows.push(el);
        heights.push(h);
      }
      // "N hidden worktrees" opens Other worktrees.
      if (w.hidden > 0) {
        rows.push(
          this.baseRow(`ws-hidden-${i}`, 20, p)
            .hover((h) => h.bg(p.hover))
            .text_size(12)
            .text_color(p.fg3)
            .child(ico("eye-off", 13, p.fg4))
            .child(div().flex_1().min_w_0().truncate().child(w.hidden === 1 ? t("side.hidden_one") : t("side.hidden_n", { n: w.hidden })))
            .on_click((_e, cx) => this.openExternals(root, cx)),
        );
        heights.push(ROW);
      }
    }
    if (rows.length > 0) {
      const body = this.foldBody(cx, w.fold_key, folded, stack(heights), col().gap(GAP).children(rows));
      if (body) list = list.child(body);
    }
    // A workspace added below others fades in (the first one stays put).
    return i > 0 ? fade(this, cx, list, `ws-in-${root}`, BASE) : list;
  }

  /** Repository icon before a workspace's name: emoji, logo file, or initial on its colour. */
  badge(w, i, p) {
    const b = w.badge;
    let tile = div().size(18).flex_none().flex().items_center().justify_center().rounded(5).overflow_hidden();
    if (b.color) tile = tile.bg(withAlpha(b.color, 0.25));
    if (b.emoji) return tile.text_size(12).child(b.emoji);
    if (b.logo) return tile.child(Native.new(`ws-logo-${i}`, { kind: "side_logo", path: b.logo, size: 16 }));
    return tile.bg(b.color).text_size(11).font_weight(700).text_color("#ffffffff").child(b.initial);
  }

  machine(label, p) {
    return row()
      .flex_none()
      .max_w(110)
      .gap(3)
      .px(5)
      .h(16)
      .rounded(4)
      .bg(p.bg_sunk)
      .child(ico(label.startsWith("WSL") ? "monitor" : "server", 10, p.fg3))
      .child(div().min_w_0().truncate().text_size(11).text_color(p.fg3).child(label));
  }

  /** New session / terminal / worktree, own commands; right-click: the rest too. */
  wsMenu(w, th) {
    const p = th.colors;
    const m = this.menu;
    const root = w.root;
    const back = (label) => menuRow("wt-m-back", "chevron-left", label, th.colors).on_click(this.sub(null));
    if (m.full && m.sub === "color") {
      const swatches = row()
        .px(12)
        .py(8)
        .gap(8)
        .flex_wrap()
        .children(
          this.snap.badge_colors.map((c, i) =>
            hit(`ws-color-${i}`)
              .size(18)
              .rounded_full()
              .cursor_pointer()
              .bg(c)
              .when(w.color === c, (d) => d.border_2().border_color(p.fg))
              .hover((h) => h.opacity(0.85))
              // The chosen one again clears it.
              .on_click(() => this.act("side.ws_color", { root, id: c })),
          ),
        );
      return [back(t("side.badge_color")), menuSep(p), swatches];
    }
    if (m.full && m.sub === "setup") {
      const items = [back(t("side.setup_policy")), menuSep(p)];
      this.snap.setup_policies.forEach((id, i) => {
        items.push(menuRow(`ws-m-setup-${i}`, null, t(`side.setup_${id}`), th.colors, { selected: w.setup === id }).on_click(this.pick(() => this.act("side.setup_policy", { root, id }))));
      });
      return items;
    }
    const items = [
      menuRow("ws-m-session", "message-square", t("session.new"), th.colors, { trail: kbd("Ctrl Shift T", th) }).on_click(this.pick(() => this.act("side.launch", { root, session: true }))),
      menuRow("ws-m-terminal", "square-terminal", t("term.new"), th.colors, { trail: kbd("Ctrl Shift `", th) }).on_click(this.pick(() => this.act("side.open_shell", { root }))),
    ];
    // Worktrees need Git: a repository, or a folder inside one (which then
    // offers to open the repository).
    if (w.can_worktree) {
      items.push(menuRow("ws-m-worktree", "git-branch", t("sidebar.new_worktree"), th.colors, { trail: kbd("Ctrl Shift N", th) }).on_click(this.pick(() => this.act("side.new_worktree", { root }))));
    }
    // programs.json entries with `run`, each in a new terminal here.
    const programs = m.programs ?? [];
    if (programs.length > 0) {
      items.push(menuSep(p));
      programs.forEach((label, i) => items.push(menuRow(`ws-m-prog-${i}`, "square-terminal", label, th.colors).on_click(this.pick(() => this.act("side.program", { root, id: String(i) })))));
    }
    if (m.full) {
      // What the workspace is called and looks like, its folder and
      // worktrees, then put it away.
      items.push(
        menuSep(p),
        menuRow("ws-m-rename", "pencil", t("side.rename"), th.colors).on_click((_e, cx) => {
          this.rename("ws", { root }, w.name);
          cx.notify();
        }),
        menuRow("ws-m-icon", "sticker", t("side.repo_icon"), th.colors).on_click((_e, cx) => {
          this.rename("icon", { root }, w.icon);
          cx.notify();
        }),
        subRow("ws-m-color", "palette", t("side.badge_color"), th.colors).on_click(this.sub("color")),
        menuSep(p),
        menuRow("ws-m-copy", "copy", t("side.copy_path"), th.colors).on_click(this.pick(() => this.act("side.copy", { text: root }))),
      );
      if (w.git) {
        items.push(
          menuRow("ws-m-externals", "eye", t("side.externals_title"), th.colors).on_click(this.pick((cx) => this.openExternals(root, cx))),
          subRow("ws-m-setup", "wrench", t("side.setup_policy"), th.colors).on_click(this.sub("setup")),
        );
      }
      items.push(
        menuSep(p),
        menuRow("ws-m-sleep", "moon", t("side.sleep"), th.colors).on_click(this.pick(() => this.act("side.sleep", { root }))),
        menuRow("ws-m-close", "x", t("palette.close_ws"), th.colors).on_click(this.pick(() => this.act("side.close_ws", { root }))),
      );
    }
    return items;
  }

  openExternals(root, cx) {
    this.menu = null;
    this.focusSheet(cx);
    this.act("side.externals", { value: root });
    cx.notify();
  }

  // ---- rows --------------------------------------------------------------

  /** A tree row: 28 px, indented, 13 px text. */
  baseRow(id, indent, p) {
    return hit(id)
      .relative()
      .h(ROW)
      .flex_none()
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .pl(indent)
      .pr(8)
      .rounded(6)
      .whitespace_nowrap()
      .cursor_pointer()
      .text_size(13)
      .text_color(p.fg2);
  }

  /** The inline rename field in place of a row, with `:shortcode` suggestions. */
  renameField(indent, th) {
    const p = th.colors;
    const r = this.snap.rename;
    // One field per rename (its key): it starts with the name selected.
    const f = field(this, `rename-${r.n}`, {
      id: "side-rename-field",
      h: 26,
      value: r.text,
      rev: r.set,
      focus: r.focus,
      autofocus: true,
      select_all: true,
      onChange: (text) => this.act("side.rename_text", { text }),
      onEnter: () => this.act("side.rename_commit"),
      onEscape: () => this.act("side.rename_cancel"),
      // Leaving the field keeps the name (unless a suggestion took the click).
      onBlur: () => this.act("side.rename_blur", { n: r.n }),
    });
    let out = col().child(row().h(ROW).pl(indent).pr(4).child(div().flex_1().child(f)));
    if (r.suggestions.length > 0) {
      out = out.child(
        col()
          .ml(indent)
          .mr(4)
          .py(2)
          .rounded(8)
          .bg(p.raised)
          .shadow(th.shadows.pop)
          .children(
            r.suggestions.map(([code, emoji], i) =>
              menuRow(`sc-${i}`, null, `:${code}:`, th.colors, { lead: div().w(18).flex_none().child(emoji) })
                .h(26)
                // The field gets the keyboard back after the pick.
                .on_mouse_down("left", () => this.act("side.shortcode_press"))
                .on_click(() => this.act("side.shortcode", { text: emoji })),
            ),
          ),
      );
    }
    return out;
  }

  /** A worktree and, unless folded, its agents and terminals; with its height. */
  worktree(s, w, node, th, cx) {
    const p = th.colors;
    const root = w.root;
    const path = node.path;
    const indent = 20 + node.depth * 14;
    const key = node.key;
    if (this.renaming(`wt:${root}|${path}`)) return [this.renameField(indent, th), ROW];
    const me = `${root}\n${path}`;
    this.order.push(me);
    const multi = this.sel.includes(me);
    const folded = this.isFolded(node.fold_key, node.folded);
    const menuOpen = this.menu?.kind === "wt" && this.menu.root === root && this.menu.path === path;
    const line = this.baseRow(`wt-${key}`, indent, p)
      .when(multi, (d) => d.bg(p.sel))
      .when(!multi, (d) => d.hover((h) => h.bg(p.hover)))
      .child(ico(node.depth > 0 && !node.is_main ? "corner-down-right" : "git-branch", 14, p.fg3))
      .child(
        // The whole name (and the branch) on hover: the row cuts them short.
        withTip(div()
            .flex_shrink_1()
            .min_w(24)
            .truncate()
            .text_color(p.fg)
            // A worktree whose agent finished out of sight is bold.
            .when(node.unread, (d) => d.font_weight(SEMIBOLD))
            .child(node.name), node.name.length > 14 || node.branch ? (node.branch ? `${node.name} \u00b7 ${node.branch}` : node.name) : ""),
      )
      // The branch gives way before the name does.
      .when(!!node.branch, (d) => d.child(div().flex_shrink(6).min_w_0().max_w(96).truncate().text_size(11).text_color(p.fg3).child(node.branch)))
      .child(div().flex_1())
      .when(node.pinned, (d) => d.child(ico("pin", 11, p.fg3)))
      .when(node.muted, (d) => d.child(ico("bell-off", 11, p.fg3)))
      .when(node.pr != null, (d) => d.child(div().flex_none().text_size(11).text_color(p.fg3).child(`#${node.pr}`)))
      // Red chip for failing checks.
      .when(node.failed > 0, (d) =>
        d.child(row().flex_none().gap(2).px(4).h(16).rounded(8).bg(withAlpha(p.st_err, 0.15)).text_size(10).text_color(p.st_err).child(ico("x", 9, p.st_err)).child(String(node.failed))),
      )
      .when(node.kids > 0, (d) =>
        d.child(
          hit(`kids-${key}`)
            .flex_none()
            .px(5)
            .h(16)
            .flex()
            .items_center()
            .rounded(8)
            .bg(p.hover)
            .text_size(10)
            .text_color(p.fg2)
            .hover((h) => h.text_color(p.fg))
            .child(t(node.kids_folded ? "side.children_folded" : node.kids === 1 ? "side.child_one" : "side.children", { n: node.kids }))
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.act("side.fold", { key: node.kids_key });
            }),
        ),
      )
      .when(node.dirty, (d) => d.child(dot(p.fg3, 6)))
      .when(!!node.ahead_behind, (d) => d.child(mono(node.ahead_behind, 11, p.fg3, th).flex_none().font_weight(MEDIUM)))
      .when((folded || node.runs.length === 0) && !!node.agg, (d) => d.child(statusMark(node.agg, s.symbols, p)))
      // Ctrl+Shift+Backspace deletes the worktree under the pointer.
      .on_hover((on) => this.act("side.hover", { root, path, id: on ? "on" : "off" }))
      .on_click((e, cx) => this.clickWorktree(s, w, node, folded, e, cx))
      .on_mouse_down("right", (e, cx) => {
        // A right-click outside the selection acts on that row only.
        if (!this.sel.includes(me)) this.sel = [];
        this.openMenu({ kind: "wt", root, path, x: e.position.x, y: e.position.y }, cx);
      });
    let out = col().gap(GAP).child(line);
    let height = ROW;
    // The checkpoint comment, card status, PR and links (PR focused cards).
    if (node.lane) {
      out = out.child(this.lane(node, indent, th));
      height += GAP + LANE;
    }
    if (menuOpen) {
      const bulk = this.sel.length > 1 && multi;
      out = out.child(this.floating(cx, `wt-${key}`, bulk ? this.bulkMenu(w, th) : this.wtMenu(s, w, node, th), bulk ? 220 : 240, th, { x: this.menu.x, y: this.menu.y }));
    }
    const rows = [];
    for (const r of node.runs) rows.push(this.runRow(s, root, r, indent + 22, th, cx));
    for (const sh of node.shells) rows.push(this.shellRow(s, root, sh, indent + 22, th, cx));
    if (rows.length > 0) {
      const inner = stack(rows.map(() => ROW));
      const body = this.foldBody(cx, node.fold_key, folded, inner, col().gap(GAP).children(rows));
      if (body) {
        out = out.child(body);
        if (!folded) height += GAP + inner;
      }
    }
    return [out, height];
  }

  /**
   * A click on a worktree: Ctrl/Cmd adds it to the selection, Shift selects
   * the range from the anchor; a plain click clears the selection and folds
   * or unfolds it; a double-click renames it.
   */
  clickWorktree(s, w, node, folded, e, cx) {
    const root = w.root;
    const me = `${root}\n${node.path}`;
    if (e.click_count > 1) {
      this.rename("wt", { root, path: node.path }, node.name);
      cx.notify();
      return;
    }
    const secondary = s.mac ? e.modifiers.platform : e.modifiers.control;
    if (secondary) {
      if (this.sel.includes(me)) this.sel = this.sel.filter((k) => k !== me);
      else {
        // The first Ctrl-click also keeps the anchor row selected.
        if (this.sel.length === 0 && this.anchor && this.anchor !== me && this.anchor.startsWith(`${root}\n`)) this.sel.push(this.anchor);
        this.sel.push(me);
      }
      this.anchor = me;
      cx.notify();
      return;
    }
    if (e.modifiers.shift) {
      const anchor = this.anchor && this.anchor.startsWith(`${root}\n`) ? this.anchor : me;
      const a = this.order.indexOf(anchor);
      const b = this.order.indexOf(me);
      if (a >= 0 && b >= 0) this.sel = this.order.slice(Math.min(a, b), Math.max(a, b) + 1).filter((k) => k.startsWith(`${root}\n`));
      cx.notify();
      return;
    }
    this.sel = [];
    this.anchor = me;
    this.menu = null;
    // The last focus time is kept (the jump palette's order).
    this.fold(node.fold_key, folded, cx, { name: "side.wt_click", payload: { root, path: node.path, id: node.fold_key } });
  }

  lane(node, indent, th) {
    const p = th.colors;
    const lane = node.lane;
    const key = node.key;
    return row()
      .h(LANE)
      .flex_none()
      .pl(indent + 22)
      .pr(8)
      .gap(6)
      .text_size(11)
      .text_color(p.fg3)
      .whitespace_nowrap()
      .when(!!lane.status, (d) => d.child(this.statusChip(lane.status.id, lane.status.label, p)))
      .when(!!lane.pr, (d) => d.child(this.prChip(lane.pr, p)))
      .when(lane.pr_only != null, (d) => d.child(div().flex_none().child(`#${lane.pr_only}`)))
      .children(
        lane.links.map(([short, url], i) =>
          withTip(linkChip(`wlink-${key}-${i}`, p)
              .child(short)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.act("side.open_url", { text: url });
              }), url),
        ),
      )
      .child(withTip(div().flex_1().min_w_0().truncate().child(lane.comment), lane.comment.length > 28 ? lane.comment : ""));
  }

  statusChip(id, label, p) {
    const color = p[STATUS_TONE[id] ?? "fg2"];
    return row().flex_none().gap(4).child(dot(color, 6)).child(div().text_size(11).text_color(color).child(label));
  }

  /** The pull request: number, draft or open, review state, checks (a click opens it). */
  prChip(c, p) {
    return linkChip(`prchip-${c.number}-${c.url}`, p)
      .child(ico("git-pull-request", 10, c.draft ? p.fg4 : p.st_done))
      .child(`#${c.number}`)
      .when(c.draft, (d) => d.child(div().text_color(p.fg4).child(t("side.pr_draft"))))
      .when(!!c.review, (d) => d.child(div().text_color(p[c.review[1]]).child(c.review[0])))
      .when(c.failed > 0, (d) =>
        d.child(row().gap(2).px(3).rounded(6).bg(withAlpha(p.st_err, 0.15)).text_color(p.st_err).child(ico("x", 9, p.st_err)).child(String(c.failed))),
      )
      .when(c.failed === 0 && c.pending > 0, (d) => d.child(ico("loader-circle", 9, p.st_wait_text)))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.act("side.open_url", { text: c.url });
      });
  }

  /** A worktree's menu: Open in, copy, new session / terminal / task here, details, delete. */
  wtMenu(s, w, node, th) {
    const p = th.colors;
    const m = this.menu;
    const root = w.root;
    const path = node.path;
    const paths = [path];
    const back = (label) => menuRow("wt-m-back", "chevron-left", label, th.colors).on_click(this.sub(null));
    const meta = (change) => this.pick(() => this.act("side.meta", { root, paths, change }));
    if (m.sub === "open_in") {
      const items = [back(t("side.open_in"))];
      const editors = m.data ?? [];
      editors.forEach((e, i) => items.push(menuRow(`open-in-${i}`, "app-window", e.label, th.colors).on_click(this.pick(() => this.act("side.open_in", { root: path, id: e.id })))));
      if (editors.length === 0) items.push(menuLabel(t("side.no_editors"), p));
      items.push(menuSep(p), menuRow("wt-reveal", "folder-open", t("side.reveal"), th.colors).on_click(this.pick(() => this.act("side.reveal", { root: path }))));
      return items;
    }
    if (m.sub === "status") {
      const items = [back(t("side.status"))];
      STATUSES.forEach((id, i) => {
        items.push(menuRow(`wt-status-${i}`, null, statusLabel(id), th.colors, { lead: this.statusChip(id, "", p), selected: node.status === id }).on_click(meta({ op: "status", id })));
      });
      items.push(menuSep(p), menuRow("wt-status-clear", null, t("side.status_clear"), th.colors).on_click(meta({ op: "status_clear" })));
      return items;
    }
    if (m.sub === "parent") {
      const items = [back(t("side.set_parent"))];
      (m.data ?? []).forEach((o, i) => items.push(menuRow(`wt-parent-${i}`, "git-branch", o.label, th.colors, { selected: o.on }).on_click(meta({ op: "parent", key: o.key }))));
      items.push(menuSep(p), menuRow("wt-parent-none", null, t("side.no_parent"), th.colors, { selected: !node.has_parent }).on_click(meta({ op: "parent", key: null })));
      return items;
    }
    const items = [
      subRow("wt-open-in", "square-arrow-out-up-right", t("side.open_in"), th.colors).on_click((e, cx) => this.sub("open_in", this.query("side.editors") ?? [])(e, cx)),
      menuRow("wt-copy-name", "copy", t("side.copy_name"), th.colors).on_click(this.pick(() => this.act("side.copy", { text: node.name }))),
      menuRow("wt-copy-path", "copy", t("side.copy_path"), th.colors).on_click(this.pick(() => this.act("side.copy", { text: path }))),
      menuSep(p),
      menuRow("wt-session", "message-square", t("sidebar.new_session_here"), th.colors).on_click(this.pick(() => this.act("side.launch", { root, session: true, cwd: path }))),
      menuRow("wt-terminal", "square-terminal", t("term.new"), th.colors).on_click(this.pick(() => this.act("side.open_shell", { root, path }))),
      // "Here": in this worktree, not a new one.
      menuRow("wt-task", "plus", t("sidebar.new_task_here"), th.colors).on_click(this.pick(() => this.act("side.launch", { root, session: false, cwd: path }))),
      menuRow("wt-child", "git-fork", t("side.new_child"), th.colors).on_click(this.pick(() => this.act("side.new_worktree", { root, path }))),
      menuSep(p),
      menuRow("wt-sleep", "moon", t("side.sleep"), th.colors).on_click(this.pick(() => this.act("side.sleep", { root, path }))),
      menuRow("wt-links", "link", t("side.links_title"), th.colors).on_click(this.pick(() => this.act("side.links", { root, path }))),
      menuRow("wt-rename", "pencil", t("side.rename"), th.colors).on_click((_e, cx) => {
        this.rename("wt", { root, path }, node.name);
        cx.notify();
      }),
      menuRow("wt-pin", node.pinned ? "pin-off" : "pin", t(node.pinned ? "side.unpin" : "side.pin"), th.colors).on_click(meta({ op: "pinned", on: !node.pinned })),
      menuRow("wt-mute", node.muted ? "bell" : "bell-off", t(node.muted ? "side.unmute" : "side.mute"), th.colors).on_click(meta({ op: "muted", on: !node.muted })),
      subRow("wt-status", "circle-dot", t("side.status"), th.colors).on_click(this.sub("status")),
    ];
    if (!node.is_main) {
      items.push(subRow("wt-parent", "list-tree", t("side.set_parent"), th.colors).on_click((e, cx) => this.sub("parent", this.query("side.parents", { root, path }) ?? [])(e, cx)));
      if (node.external) items.push(menuRow("wt-hide", "eye-off", t("side.hide_worktree"), th.colors).on_click(meta({ op: "shown", on: false })));
      items.push(
        menuSep(p),
        menuRow("wt-remove", "trash", t("wt.remove"), th.colors, { danger: true, trail: kbd(s.del_keys, th) }).on_click(this.pick(() => this.act("side.delete", { root, paths }))),
      );
      if (node.kids > 0) {
        items.push(menuRow("wt-remove-tree", "trash", t("side.delete_with_children", { n: node.desc }), th.colors, { danger: true }).on_click(this.pick(() => this.act("side.delete", { root, paths, with_children: true }))));
      }
    }
    return items;
  }

  /** Several selected worktrees: pin, mute or delete them all (one question). */
  bulkMenu(w, th) {
    const p = th.colors;
    const root = w.root;
    const paths = this.sel.filter((k) => k.startsWith(`${root}\n`)).map((k) => k.slice(root.length + 1));
    const deletable = paths.filter((x) => !w.nodes.find((n) => n.path === x)?.is_main);
    const meta = (change) => this.pick(() => this.act("side.meta", { root, paths, change }));
    return [
      menuLabel(t("side.selected_n", { n: paths.length }), p),
      menuRow("bulk-pin", "pin", t("side.pin"), th.colors).on_click(meta({ op: "pinned", on: true })),
      menuRow("bulk-unpin", "pin-off", t("side.unpin"), th.colors).on_click(meta({ op: "pinned", on: false })),
      menuRow("bulk-mute", "bell-off", t("side.mute"), th.colors).on_click(meta({ op: "muted", on: true })),
      menuRow("bulk-unmute", "bell", t("side.unmute"), th.colors).on_click(meta({ op: "muted", on: false })),
      menuSep(p),
      menuRow("bulk-delete", "trash", t("side.delete_n", { n: deletable.length }), th.colors, { danger: true }).on_click(
        this.pick(() => {
          this.sel = [];
          this.act("side.delete", { root, paths: deletable });
        }),
      ),
    ];
  }

  /** An agent: status, name, pin, when, its logo; right-click: its menu. */
  runRow(s, root, r, indent, th, cx) {
    const p = th.colors;
    if (this.renaming(`run:${r.id}`)) return this.renameField(r.member ? indent + 14 : indent, th);
    const id = `run-${r.id}`;
    const glyph = r.crew ? crewGlyph(r.crew, 16, `row-${r.id}`) : agentGlyph(r.agent, 16, `row-${r.id}`);
    const menuOpen = this.menu?.kind === "run" && this.menu.id === r.id;
    const line = this.baseRow(id, r.member ? indent + 14 : indent, p)
      .text_color(r.selected ? p.fg : p.fg2)
      .when(r.selected, (d) => d.child(this.highlight(id, 6, th, cx)))
      .when(!r.selected, (d) => d.hover((h) => h.bg(p.hover)))
      .child(statusMark(r.status, s.symbols, p))
      .child(withTip(div().flex_1().min_w_0().truncate().when(r.selected, (d) => d.font_weight(MEDIUM)).child(r.name), r.name.length > 20 ? r.name : ""))
      .when(r.pinned, (d) => d.child(ico("pin", 11, p.fg3)))
      .when(!!r.ago, (d) => d.child(div().flex_none().text_size(12).text_color(p.fg3).child(r.ago)))
      .child(div().flex_none().size(16).flex().items_center().justify_center().child(glyph))
      .on_click((_e, cx) => {
        this.menu = null;
        this.act("side.select_run", { root, id: r.id });
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => this.openMenu({ kind: "run", root, id: r.id }, cx));
    if (!menuOpen) return line;
    return col().child(line).child(this.floating(cx, `run-${r.id}`, this.runMenu(root, r, th), 200, th));
  }

  /** An agent's menu: Open, Rename, Pin, Stop (while it runs), plugin actions, Remove. */
  runMenu(root, r, th) {
    const p = th.colors;
    const id = r.id;
    const items = [
      menuRow("run-m-open", "message-square", t("sidebar.open_session"), th.colors).on_click(this.pick(() => this.act("side.select_run", { root, id }))),
      menuRow("run-m-rename", "pencil", t("side.rename"), th.colors).on_click((_e, cx) => {
        this.rename("run", { id }, r.name);
        cx.notify();
      }),
      menuRow("run-m-pin", r.pinned ? "pin-off" : "pin", t(r.pinned ? "side.unpin" : "side.pin"), th.colors).on_click(this.pick(() => this.act("side.pin_run", { id }))),
    ];
    if (r.live) items.push(menuRow("run-m-stop", "square", t("agents.stop"), th.colors).on_click(this.pick(() => this.act("side.stop_run", { root, id }))));
    const plugins = this.menu?.plugins ?? [];
    if (plugins.length > 0) {
      items.push(menuSep(p));
      plugins.forEach((a, i) => items.push(menuRow(`run-m-plugin-${i}`, "puzzle", a.title, th.colors).on_click(this.pick(() => this.act("side.run_plugin", { root, id: `${id}\n${a.action}` })))));
    }
    // Remove agent asks first, in the app's own dialog.
    items.push(menuSep(p), menuRow("run-m-remove", "trash", t("remove.action"), th.colors, { danger: true }).on_click(this.pick(() => this.act("side.remove_run", { root, id }))));
    return items;
  }

  /** A plain terminal: its icon (or a hand-started agent's state), the name, close. */
  shellRow(s, root, sh, indent, th, cx) {
    const p = th.colors;
    const id = `shell-${sh.id}`;
    return this.baseRow(id, indent, p)
      .group(id)
      .text_color(sh.selected ? p.fg : p.fg2)
      .when(sh.selected, (d) => d.child(this.highlight(id, 6, th, cx)))
      .when(!sh.selected, (d) => d.hover((h) => h.bg(p.hover)))
      .child(sh.agent ? statusMark(sh.agent[1], s.symbols, p) : ico("square-terminal", 14, sh.failed ? p.st_err : p.fg3))
      .child(div().flex_1().min_w_0().truncate().when(sh.selected, (d) => d.font_weight(MEDIUM)).child(sh.name))
      .when(!!sh.agent, (d) => d.child(div().flex_none().text_size(11).text_color(p.fg3).child(sh.agent[0])))
      .child(
        iconButton(`shell-close-${sh.id}`, "x", t("term.close"), 20, 12, p).on_click((_e, cx) => {
          cx.stop_propagation();
          this.act("side.close_shell", { root, id: sh.id });
        }),
      )
      .on_click(() => this.act("side.select_shell", { root, id: sh.id }));
  }

  /** A background creation: its progress (with Cancel) or its error (with Retry). */
  jobRow(job, th) {
    const p = th.colors;
    const row0 = this.baseRow(`job-${job.id}`, 20, p).cursor_default();
    if (job.error) {
      return col()
        .child(
          row0
            .child(ico("circle-alert", 14, p.st_err))
            .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(t("side.job_failed", { name: job.name })))
            .child(btn(`job-retry-${job.id}`, t("side.retry"), "ghost", true, th).on_click(() => this.act("side.job", { id: job.id, op: "retry" })))
            .child(iconButton(`job-x-${job.id}`, "x", t("common.close"), 20, 12, p).on_click(() => this.act("side.job", { id: job.id, op: "dismiss" }))),
        )
        .child(withTip(div().w_full().pl(42).pr(8).pb(4).child(clamp(`job-err-text-${job.id}`, job.error, 3, { size: 11, line_height: 16, color: p.st_err })), job.error));
    }
    return row0
      .child(Native.new(`job-spin-${job.id}`, { kind: "side_spin", key: String(job.id), size: 14 }))
      .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(job.name))
      .child(div().flex_none().text_size(11).text_color(p.fg3).child(job.step))
      .child(iconButton(`job-cancel-${job.id}`, "x", t("common.cancel"), 20, 12, p).on_click(() => this.act("side.job", { id: job.id, op: "cancel" })));
  }

  // ---- bottom ------------------------------------------------------------

  /** After a delete that kept branches: Review N Branches. */
  keptNotice(s, th, cx) {
    const p = th.colors;
    const n = s.kept.branches.length;
    return row()
      .flex_none()
      .mt(4)
      .px(8)
      .py(6)
      .gap(8)
      .rounded(8)
      .bg(p.lift)
      .shadow(th.shadows.lift)
      .text_size(12)
      .child(ico("git-branch", 13, p.fg3))
      .child(div().flex_1().min_w_0().text_color(p.fg2).whitespace_normal().child(t("side.kept_notice", { n })))
      .child(
        btn("kept-review", t("side.kept_review", { n }), "ghost", true, th).on_click((_e, cx) => {
          this.chosen = new Set();
          this.focusSheet(cx);
          this.act("side.kept", { on: true });
        }),
      )
      .child(iconButton("kept-x", "x", t("common.close"), 20, 12, p).on_click(() => this.act("side.kept_dismiss")));
  }

  /** Setup guide: one segment per first step, filled when done; opens Settings. */
  guide(steps, th) {
    const p = th.colors;
    const done = steps.filter((d) => d).length;
    return hit("side-guide")
      .flex_none()
      .h(30)
      .px(8)
      .gap(8)
      .flex()
      .flex_row()
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .hover((d) => d.bg(p.hover))
      .child(row().flex_none().gap(2).children(steps.map((d) => div().w(4).h(10).rounded(2).bg(d ? p.accent : p.hover))))
      .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg2).child(t("guide.title")))
      .child(div().flex_none().text_size(12).text_color(p.fg3).child(t("guide.progress", { done, total: steps.length })))
      .on_click(() => this.act("side.cmd", { text: "settings" }));
  }

  foot(th) {
    const p = th.colors;
    return row()
      .flex_none()
      .pt(4)
      .gap(2)
      .child(iconButton("foot-settings", "settings", `${t("nav.settings")} · Ctrl ,`, 28, 14, p).on_click(() => this.act("side.cmd", { text: "settings" })))
      .child(div().flex_1())
      .child(iconButton("foot-theme", th.dark ? "moon" : "sun", t("settings.toggle_theme"), 28, 14, p).on_click(() => this.act("side.cmd", { text: "theme" })));
  }

  // ---- sheets ------------------------------------------------------------

  /** Review N Branches: the chosen ones are force-deleted, the rest stay. */
  keptSheet(s, th, cx) {
    const p = th.colors;
    const branches = s.kept.branches;
    const body = col()
      .gap(2)
      .child(div().pb(8).text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("side.kept_body")))
      .children(
        branches.map((b, i) => {
          const on = this.chosen.has(b);
          return hit(`kept-${i}`)
            .h(30)
            .px(8)
            .flex()
            .flex_row()
            .items_center()
            .gap(10)
            .rounded(6)
            .cursor_pointer()
            .hover((d) => d.bg(p.hover))
            .child(ico(on ? "square-check" : "square", 14, on ? p.accent_text : p.fg3))
            .child(ico("git-branch", 13, p.fg3))
            .child(mono(b, 12, p.fg, th).min_w_0().truncate())
            .on_click((_e, cx) => {
              if (!this.chosen.delete(b)) this.chosen.add(b);
              cx.notify();
            });
        }),
      );
    const footer = row()
      .gap(8)
      .child(btn("kept-keep", t("side.kept_keep"), "ghost", false, th).on_click(() => this.act("side.kept_dismiss")))
      .child(btn("kept-delete", t("side.kept_delete", { n: this.chosen.size }), "danger", false, th).on_click(() => this.act("side.kept_delete", [...this.chosen])));
    return dialog(this, cx, "kept-review", { title: t("side.kept_title", { n: branches.length }), body: col().px(20).py(12).child(body), footer: footer, width: 480, top: 120, bodyMaxH: 360, focus: this.sheetFocus, grab: false, onClose: () => this.act("side.kept", { on: false }), closeId: `${"kept-review"}-x` }, th);
  }

  /** Other worktrees: this repository's worktrees Cosmo did not create, shown or hidden. */
  externalsSheet(s, th, cx) {
    const p = th.colors;
    const ext = s.externals;
    const close = () => this.act("side.externals", { value: null });
    let body = col().gap(2).child(div().pb(8).text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("side.externals_body")));
    ext.items.forEach((x, i) => {
      body = body.child(
        row()
          .h(40)
          .gap(10)
          .child(ico("git-branch", 14, p.fg3))
          .child(
            col()
              .flex_1()
              .min_w_0()
              .child(div().truncate().text_size(13).text_color(p.fg).child(x.label))
              .child(withTip(div().w_full().truncate().text_size(11).text_color(p.fg3).child(x.path), x.path)),
          )
          .child(
            btn(`ext-toggle-${i}`, t(x.shown ? "side.hide" : "side.show"), x.shown ? "ghost" : "primary", true, th).on_click(() =>
              this.act("side.meta", { root: ext.root, paths: [x.path], change: { op: "shown", on: !x.shown } }),
            ),
          ),
      );
    });
    if (ext.items.length === 0) body = body.child(div().py(8).text_size(13).text_color(p.fg3).child(t("side.externals_none")));
    const footer = btn("ext-done", t("common.close"), "primary", false, th).on_click(close);
    return dialog(this, cx, "externals", { title: t("side.externals_title"), body: col().px(20).py(12).child(body), footer: footer, width: 480, top: 120, bodyMaxH: 360, focus: this.sheetFocus, grab: false, onClose: close, closeId: `${"externals"}-x` }, th);
  }

  /** Linked work: the worktree's links with Remove, and a field for another URL. */
  linksSheet(s, th, cx) {
    const p = th.colors;
    const l = s.links;
    const close = () => this.act("side.links", { root: l.root });
    let body = col().gap(4);
    l.items.forEach((it, i) => {
      body = body.child(
        row()
          .h(32)
          .gap(8)
          .child(ico(it.review ? "git-pull-request" : "circle-dot", 14, p.fg3))
          .child(
            hit(`link-open-${i}`)
              .flex_1()
              .min_w_0()
              .truncate()
              .cursor_pointer()
              .text_size(13)
              .text_color(p.fg)
              .hover((h) => h.text_color(p.accent_text))
              .child(it.key)
              .on_click(() => this.act("side.open_url", { text: it.url }))
              .tooltip(it.url),
          )
          .child(iconButton(`link-x-${i}`, "x", t("side.link_remove"), 22, 12, p).on_click(() => this.act("side.link_remove", { root: l.root, path: l.path, id: it.url }))),
      );
    });
    if (l.items.length === 0) body = body.child(div().text_size(13).text_color(p.fg3).child(t("side.links_none")));
    const f = field(this, "links", {
      id: "side-link-field",
      h: 32,
      value: l.text,
      rev: l.set,
      autofocus: true,
      placeholder: t("side.link_placeholder"),
      onChange: (text) => this.act("side.link_text", { text }),
      onEnter: () => this.act("side.link_add"),
      onEscape: close,
    });
    body = body.child(div().pt(8).child(f));
    const footer = row()
      .gap(8)
      .child(btn("links-done", t("common.close"), "ghost", false, th).on_click(close))
      .child(btn("links-add", t("side.link_add"), "primary", false, th).on_click(() => this.act("side.link_add")));
    return dialog(this, cx, "links", { title: t("side.links_title"), body: col().px(20).py(12).child(body), footer: footer, width: 480, top: 120, bodyMaxH: 360, focus: this.sheetFocus, grab: false, onClose: close, closeId: `${"links"}-x` }, th);
  }
}
