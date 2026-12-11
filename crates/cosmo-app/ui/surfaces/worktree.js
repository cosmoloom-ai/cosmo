// New worktree (Ctrl+Shift+N): a name (blank: a generated one; `:rocket:`
// shortcodes; a pull request `#123` or its URL creates from that pull
// request), where it starts from (searchable: the base, local and remote
// branches, commits), the parent worktree, what opens first and whether
// setup runs. The name takes the keyboard when the dialog opens, the search
// when the picker opens.
//
// Props: see `overlays/worktree.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { btn, col, field, float, ico, iconButton, labeled, menuLabel, menuRow, Menus, modal, modalFooter, modalHeader, popMenu, probe, row, seg, segmented, selectBox, shutByPress, toggle } from "../lib/kit.js";
import { focusPoint } from "../lib/tasks.js";

export default class Worktree extends Surface {
  setup() {
    // Only for its click guard: the picker's open state is Rust's.
    this.menus = new Menus();
  }

  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.start) return div();
    // Each opening of the picker drops in.
    if (s.menu && !this.wasOpen) this.menus.seq++;
    this.wasOpen = s.menu;

    const shortcodes =
      s.shortcodes.length === 0
        ? null
        : col()
            .mt(4)
            .py(2)
            .rounded(8)
            .bg(p.raised)
            .shadow(th.shadows.pop)
            .children(s.shortcodes.map((c, i) => menuRow(`wt-sc-${i}`, null, c.code, p, { lead: div().w(18).flex_none().child(c.emoji) }).on_click(() => this.do("shortcode", { emoji: c.emoji }))));

    const nameField = field(this, "wt-name", {
      value: s.name,
      rev: s.name_rev,
      focus: s.name_focus,
      placeholder: t("wt.new_placeholder_blank"),
      autofocus: true,
      onChange: (text) => this.do("name", { text }),
      onEnter: () => this.do("create"),
    });
    const name = labeled(t("wt.name"), col().child(nameField).when(!!shortcodes, (d) => d.child(shortcodes)), p);

    const from = col()
      .child(
        selectBox("wt-from", s.from, ico("git-branch", 14, p.fg3), s.menu, th).on_click(() => {
          if (this.menus.clickOk("from")) this.do("menu");
        }),
      )
      .when(s.menu, (d) => d.child(float("wt-from", this.picker(s, th, cx))));

    const sync = s.sync
      ? row()
          .gap(10)
          .px(12)
          .py(8)
          .rounded(8)
          .bg(p.st_wait_soft)
          .child(ico("info", 14, p.st_wait_text))
          .child(div().flex_1().min_w_0().text_size(12).line_height("18px").text_color(p.fg2).whitespace_normal().child(s.sync.text))
          .child(btn("wt-sync", s.sync.action, "ghost", true, th).on_click(() => this.do("sync")))
      : null;

    const parent = s.parent
      ? labeled(
          t("side.parent"),
          row()
            .gap(8)
            .child(ico("list-tree", 14, p.fg3))
            .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(s.parent))
            .child(iconButton("wt-parent-x", "x", t("side.no_parent"), 22, 12, p, () => this.do("no_parent"))),
          p,
        )
      : null;

    const start = segmented(p)
      .child(seg("wt-start-term", t("wt.start_terminal"), s.start === "terminal", th).on_click(() => this.do("start", { v: "terminal" })))
      .child(seg("wt-start-session", t("wt.start_session"), s.start === "session", th).on_click(() => this.do("start", { v: "session" })))
      .child(seg("wt-start-none", t("wt.start_nothing"), s.start === "nothing", th).on_click(() => this.do("start", { v: "nothing" })));

    let setup = null;
    if (s.setup === "ask") {
      setup = probe(row().id("wt-run-setup"), "wt-run-setup")
        .gap(8)
        .cursor_pointer()
        .child(toggle("wt-setup-switch", s.run_setup, th))
        .child(div().text_size(13).text_color(p.fg).child(t("wt.run_setup")))
        .on_click(() => this.do("setup"));
    } else if (s.setup) {
      setup = div().text_size(12).text_color(p.fg3).child(t(s.setup === "run" ? "wt.setup_runs" : "wt.setup_skipped"));
    }

    const branch = row()
      .min_w_0()
      .gap(6)
      .font_family(th.fonts.mono)
      .text_size(12)
      .text_color(p.fg3)
      .child(ico(s.pr ? "git-pull-request" : "git-branch", 12, p.fg3))
      .child(div().min_w_0().truncate().child(s.branch))
      .tooltip(s.branch);

    const body = col()
      .id("wt-body")
      .p(20)
      .gap(16)
      .min_h_0()
      .flex_shrink(1)
      .overflow_y_scrollbar()
      .child(name)
      .when(!s.pr, (d) => d.child(labeled(t("wt.branch_from"), from, p)))
      .when(!!sync, (d) => d.child(sync))
      .when(!!parent, (d) => d.child(parent))
      .child(labeled(t("wt.start_with"), row().child(start), p))
      .when(!!setup, (d) => d.child(setup))
      .child(branch);

    return probe(modal(th).id("new-worktree"), "new-worktree")
      .w(500)
      .min_h_0()
      .flex_shrink(1)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.do("escape");
      })
      .child(focusPoint("worktree"))
      .child(modalHeader(t("sidebar.new_worktree"), ico("git-branch", 16, p.accent_text), [], iconButton("wt-close", "x", t("common.close"), 28, 14, p, () => this.do("close")), p))
      .child(body)
      .child(
        modalFooter(
          div().min_w_0().flex_shrink(1).text_size(12).text_color(p.fg3).truncate().child(t("wt.background_hint")),
          row()
            .gap(8)
            .child(btn("wt-cancel", t("common.cancel"), "ghost", false, th).on_click(() => this.do("close")))
            .child(btn("wt-create", t("wt.create"), "primary", false, th).on_click(() => this.do("create"))),
          p,
        ),
      );
  }

  /** Where it starts from: the search field, then the matching refs. */
  picker(s, th, cx) {
    const p = th.colors;
    const search = field(this, "wt-search", {
      value: s.search,
      h: 28,
      prefix: "search",
      placeholder: t("wt.from_search"),
      autofocus: true,
      onChange: (text) => this.do("search", { text }),
      onEnter: () => this.do("pick_first"),
    });
    const items = [div().px(8).pt(4).pb(4).flex_none().child(search)];
    s.refs.forEach((r, i) => {
      items.push(
        menuRow(`from-${i}`, null, r.label, p, { selected: r.selected, lead: ico(r.icon, 14, p.fg3), trail: r.detail ? div().flex_none().max_w(140).truncate().text_size(11).text_color(p.fg3).child(r.detail) : null }).on_click(() =>
          this.do("pick", { name: r.name }),
        ),
      );
    });
    if (s.refs.length === 0) items.push(menuLabel(t("palette.no_results"), p));
    return popMenu(this, cx, `wt-from-menu-${this.menus.seq}`, items, 420, th, () => {
      if (shutByPress()) {
        this.menus.closed = "from";
        this.menus.closedAt = Date.now();
      }
      this.do("menu_close");
    }, { maxW: 460, maxH: 380 });
  }
}
