// Workspace Board: every worktree of the open Git workspaces as a card in
// the lane of its status. Drag a card to another lane to set its status;
// click it to open the worktree. Search (name, branch, comment, project,
// status); the settings rename, recolour, re-icon, reorder, remove and add
// statuses. Lanes share one width: drag a lane's right edge (a double-click
// resets it). Drag and drop are natives (`board_card`, `board_lane`,
// `board_lanes`, `board_resize` in `overlays/board.rs`).
//
// Props: see `overlays/board.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { MEDIUM, SEMIBOLD, col, dot, empty, field, hit, ico, iconButton, menuLabel, menuRow, Menus, menuSep, modal, popMenu, probe, row, shutByPress, statusDot, withAlpha, withTip } from "../lib/kit.js";
import { focusPoint } from "../lib/tasks.js";

export default class Board extends Surface {
  setup() {
    // The settings' click guard (their open state is Rust's).
    this.menus = new Menus();
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.lanes) return div();
    if (s.settings && !this.wasOpen) this.menus.seq++;
    this.wasOpen = s.settings;

    const search = div()
      .w(280)
      .min_w(160)
      .flex_shrink(1)
      .child(field(this, "board-query", { h: 30, prefix: "search", placeholder: t("board.search"), onChange: (text) => this.do("query", { text }) }));
    const settings = div()
      .rounded(6)
      .when(s.settings, (d) => d.bg(p.hover))
      .child(
        iconButton("board-settings", "settings", t("board.settings"), 28, 14, p, () => {
          if (this.menus.clickOk("settings")) this.do("settings");
        }),
      );
    const body = s.empty
      ? div().flex_1().child(empty("square-kanban", t("board.no_projects"), t("board.no_projects_hint"), p))
      : div()
          .id("board-lanes")
          .flex_1()
          .min_h_0()
          .overflow_x_scrollbar()
          .p(12)
          .child(Native.new("board-lanes-drag", { kind: "board_lanes" }).child(row().h_full().items_start().gap(10).children(s.lanes.map((l, li) => this.lane(l, li, th)))));

    const top = row()
      .h(52)
      .flex_none()
      .pl(20)
      .pr(12)
      .gap(12)
      .border_b_1()
      .border_color(p.line)
      .child(ico("square-kanban", 16, p.accent_text))
      .child(div().flex_none().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(t("board.title")))
      .child(search)
      .when(s.filtering, (d) => d.child(div().flex_none().text_size(12).text_color(p.fg3).child(s.matches)))
      .child(div().flex_1())
      .child(settings)
      .child(iconButton("board-close", "x", t("common.close"), 28, 14, p, () => this.do("close")));

    return probe(modal(th).id("workspace-board"), "workspace-board")
      .relative()
      .w(Math.max(640, (s.vw || 1000) - 64))
      .h(Math.max(400, (s.vh || 680) - 150))
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.do("escape");
      })
      .child(focusPoint("board"))
      .child(top)
      .child(body)
      .when(s.settings, (d) => d.child(div().absolute().top(44).right(48).child(this.settings(s, th, cx))));
  }

  lane(l, li, th) {
    const p = th.colors;
    const color = p[l.color] ?? p.fg3;
    const cards = col().gap(6);
    if (l.cards.length === 0) {
      cards.child(div().h(64).rounded(6).border_1().border_dashed().border_color(p.line).flex().items_center().justify_center().px(8).text_size(11).text_color(p.fg3).text_center().child(l.empty));
    }
    l.cards.forEach((c, i) => cards.child(this.card(c, li * 10000 + i, th)));
    const head = row()
      .h(36)
      .flex_none()
      .pl(12)
      .pr(8)
      .gap(6)
      .border_b_1()
      .border_color(p.line)
      .child(ico(l.icon, 14, color))
      .child(withTip(div().min_w_0().truncate().text_size(12).font_weight(SEMIBOLD).text_color(p.fg).child(l.label), l.label))
      .child(div().flex_none().px(6).rounded(8).bg(p.bg_sunk).text_size(10).line_height("16px").text_color(p.fg3).child(l.count))
      .child(div().flex_1())
      .child(iconButton(`board-new-${li}`, "plus", l.new_tip, 24, 13, p, () => this.do("new")));
    return Native.new(`board-lane-${li}`, { kind: "board_lane", status: l.id, color: l.color })
      .child(head)
      .child(div().id(`board-lane-scroll-${li}`).flex_1().min_h_0().overflow_y_scrollbar().p(6).child(cards))
      .child(Native.new(`board-resize-${li}`, { kind: "board_resize", lane: li }));
  }

  card(c, key, th) {
    const p = th.colors;
    const pr = c.pr;
    const prRow = pr
      ? row()
          .gap(6)
          .text_size(11)
          .text_color(p.fg3)
          .child(ico("git-pull-request", 11, pr.draft ? p.fg4 : p.st_done))
          .child(`#${pr.number}`)
          .when(pr.approved, (d) => d.child(div().text_color(p.st_done).child(t("side.pr_approved"))))
          .when(pr.changes, (d) => d.child(div().text_color(p.st_err).child(t("side.pr_changes"))))
          .when(pr.failed > 0, (d) => d.child(row().gap(2).px(4).rounded(6).bg(withAlpha(p.st_err, 0.15)).text_color(p.st_err).child(ico("x", 9, p.st_err)).child(String(pr.failed))))
      : null;
    const face = hit(`board-card-${key}`)
      .p(10)
      .gap(4)
      .flex()
      .flex_col()
      .rounded(8)
      .bg(p.card)
      .border_1()
      .border_color(p.card_line)
      .cursor_pointer()
      .hover((d) => d.border_color(p.line_strong))
      .on_click(() => this.do("open", { root: c.root, path: c.path }))
      .child(
        row()
          .gap(6)
          .child(ico("git-branch", 13, p.fg3))
          .child(div().flex_1().min_w_0().truncate().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(c.name))
          .when(c.pinned, (d) => d.child(ico("pin", 11, p.fg3)))
          .when(c.dirty, (d) => d.child(dot(p.fg3, 6)))
          .when(!!c.status, (d) => d.child(statusDot(c.status, p))),
      )
      .child(div().text_size(11).text_color(p.fg3).truncate().child(c.sub))
      .when(!!c.comment, (d) => d.child(div().text_size(12).text_color(p.fg2).truncate().child(c.comment)))
      .when(!!prRow, (d) => d.child(prRow));
    return Native.new(`card-${key}`, { kind: "board_card", root: c.root, path: c.path, name: c.name }).child(withTip(face, `${c.name}\n${c.sub}${c.comment ? `\n${c.comment}` : ""}`));
  }

  /** The statuses (rename, recolour, re-icon, reorder, remove), Add, Reset. */
  settings(s, th, cx) {
    const p = th.colors;
    const n = s.statuses.length;
    const items = [menuLabel(t("board.statuses"), p)];
    s.statuses.forEach((st, i) => {
      const color = p[st.color] ?? p.fg3;
      const name = st.renaming
        ? div()
            .flex_1()
            .min_w_0()
            .child(
              field(this, `bs-rename-${st.id}`, {
                h: 26,
                value: st.label,
                autofocus: true,
                select_all: true,
                onEnter: (text) => this.do("renamed", { id: st.id, text, enter: true }),
                onBlur: (text) => this.do("renamed", { id: st.id, text, enter: false }),
                onEscape: () => this.do("rename_cancel"),
              }),
            )
        : hit(`bs-name-${i}`)
            .flex_1()
            .min_w_0()
            .h(26)
            .px(4)
            .rounded(4)
            .flex()
            .items_center()
            .cursor_text()
            .hover((d) => d.bg(p.hover))
            .text_size(12)
            .text_color(p.fg)
            .child(div().min_w_0().truncate().child(st.label))
            .on_click(() => this.do("rename", { id: st.id }));
      items.push(
        row()
          .h(32)
          .flex_none()
          .px(6)
          .gap(4)
          .child(
            withTip(probe(div().id(`bs-icon-${i}`), `bs-icon-${i}`).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().hover((d) => d.bg(p.hover)).child(ico(st.icon, 13, color)).on_click(() => this.do("icon", { id: st.id })), t("board.change_icon")),
          )
          .child(hit(`bs-color-${i}`).size(14).flex_none().rounded_full().bg(color).cursor_pointer().hover((d) => d.border_2().border_color(withAlpha(p.fg, 0.4))).on_click(() => this.do("color", { id: st.id })))
          .child(name)
          .child(iconButton(`bs-left-${i}`, "arrow-left", t("board.move_left"), 22, 12, p, () => this.do("shift", { id: st.id, by: -1 }), { dim: i === 0 }))
          .child(iconButton(`bs-right-${i}`, "arrow-right", t("board.move_right"), 22, 12, p, () => this.do("shift", { id: st.id, by: 1 }), { dim: i + 1 === n }))
          .child(iconButton(`bs-remove-${i}`, "trash", t("board.remove_status"), 22, 12, p, () => this.do("remove", { id: st.id }), { dim: n <= 1 })),
      );
    });
    items.push(menuSep(p));
    items.push(menuRow("bs-add", null, t("board.add_status"), p, { lead: ico("plus", 14, p.fg3) }).on_click(() => this.do("add")));
    items.push(menuRow("bs-reset", null, t("board.reset_statuses"), p, { lead: ico("rotate-ccw", 14, p.fg3) }).on_click(() => this.do("reset")));
    return popMenu(this, cx, `board-settings-${this.menus.seq}`, items, 320, th, () => {
      if (shutByPress()) {
        this.menus.closed = "settings";
        this.menus.closedAt = Date.now();
      }
      this.do("settings_close");
    }, { maxW: 360, maxH: Math.max(200, (s.vh || 680) - 260) });
  }
}
