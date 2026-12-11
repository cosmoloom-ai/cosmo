// Source control in the Changes panel: the commit area (branch row with its
// picker and +/− chip, message with ✨ draft, the primary step and the menu
// of the others, the last error, a refused commit with Fix with AI), the
// conflict row of a paused merge / rebase, linked work, the review notes
// shelf, and the Create PR composer. Drawn from the panel's model
// (`agents/changes/model.rs`); every click is an `op`.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { MEDIUM, SEMIBOLD, btn, btnIcon, checkBox, col, dots, field, floatMenu, hit, ico, iconButton, menuLabel, menuRow, menuSep, muted, row, sectionLabel, tag, withTip } from "../lib/kit.js";
import { guarded, nums, shutBy } from "../lib/session.js";

/** A menu whose open state Rust keeps: shown under its trigger. */
export function rustMenu(view, cx, key, open, items, width, th, closeOp) {
  if (!open) return null;
  return floatMenu(view, cx, key, items, width, th, () => {
    shutBy(view, key);
    view.op(closeOp);
  });
}

/** Message, ✨, the primary step with its menu, the last error. */
export function commitArea(view, cx, c, th) {
  const p = th.colors;
  const op = (name, payload) => view.op(name, payload);
  const primary = withTip(
    hit("sc-primary")
      .flex_1()
      .min_w_0()
      .h(28)
      .px(10)
      .flex()
      .flex_row()
      .items_center()
      .justify_center()
      .gap(6)
      .rounded_l(6)
      .border_1()
      .border_color(p.line_strong)
      .text_size(12)
      .font_weight(MEDIUM)
      .text_color(p.fg)
      .when(!c.enabled, (d) => d.opacity(0.5))
      .when(c.enabled, (d) => d.cursor_pointer().hover((s) => s.bg(p.hover)))
      .child(c.busy ? dots("sc-busy") : ico(c.icon, 13, p.fg2))
      .child(div().min_w_0().truncate().child(c.label)),
    c.tip,
  ).on_click(() => {
    if (c.enabled) op("primary");
  });
  const chevron = withTip(
    hit("sc-more").w(28).h(28).flex().items_center().justify_center().rounded_r(6).border_1().border_l_0().border_color(p.line_strong).cursor_pointer().hover((s) => s.bg(p.hover)).child(ico("chevron-down", 13, p.fg2)),
    t("sc.more"),
  ).on_click(() => guarded(view, "sc-menu", () => op("more")));
  const items = c.menu.map((m) =>
    m.sep
      ? menuSep(p)
      : menuRow(m.id, null, m.label, th.colors)
          .when(!m.on, (d) => d.opacity(0.45))
          .on_click(() => {
            if (m.on) op(m.op);
          }),
  );
  const menu = rustMenu(view, cx, "sc-menu", c.menu_open, items, 220, th, "menu_close");
  const draft = iconButton("sc-draft", "sparkles", c.drafting ? t("sc.drafting") : t("sc.draft_message"), 24, 13, p)
    .when(!c.draft_ok, (d) => d.opacity(0.4))
    .on_click(() => {
      if (c.draft_ok) op("draft");
    });
  const message = row()
    .items_start()
    .gap(4)
    .child(
      div()
        .flex_1()
        .min_w_0()
        .child(
          field(view, "sc-message", {
            id: "sc-message",
            value: c.message,
            rev: c.message_rev,
            placeholder: t("sc.message_placeholder"),
            multiline: true,
            rows: 1,
            max_rows: 6,
            onChange: (text) => op("message", { text }),
          }),
        ),
    )
    .child(div().pt(4).child(draft));
  const totals = c.totals ? withTip(div().id("sc-totals").flex_none().child(nums(c.totals.added, c.totals.removed, th)), c.totals.tip) : null;
  const branch = withTip(
    hit("sc-branch")
      .flex()
      .flex_row()
      .items_center()
      .gap(6)
      .min_w_0()
      .flex_1()
      .cursor_pointer()
      .hover((s) => s.text_color(p.fg))
      .child(ico("git-branch", 11, p.fg3))
      .child(div().min_w_0().truncate().child(c.line))
      .child(ico("chevron-down", 10, p.fg4)),
    t("sc.switch_branch"),
  ).on_click(() => guarded(view, "sc-branches", () => op("branches")));
  return col()
    .flex_none()
    .px(12)
    .pt(10)
    .pb(10)
    .gap(6)
    .border_b_1()
    .border_color(p.sheet_line)
    .child(
      col()
        .child(row().gap(6).text_size(11).text_color(p.fg3).child(branch).when(!!totals, (d) => d.child(totals)))
        .when(!!c.branches, (d) => d.child(branchMenu(view, cx, c.branches, th))),
    )
    .child(message)
    .child(col().child(row().child(primary).child(chevron)).when(!!menu, (d) => d.child(menu)))
    .when(!!c.error, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.st_err).whitespace_normal().child(c.error)))
    .when(!!c.failure, (d) => d.child(failure(view, c.failure, th)));
}

/** The branch picker: search, local and remote branches, Create. */
function branchMenu(view, cx, b, th) {
  const p = th.colors;
  const items = [
    div()
      .px(8)
      .py(4)
      .child(
        field(view, "sc-branch-query", {
          value: b.query,
          placeholder: t("sc.branch_search"),
          autofocus: true,
          h: 28,
          onChange: (text) => view.op("branch_query", { text }),
          onEnter: () => view.op("branch_enter"),
          onEscape: () => view.op("branches_close"),
        }),
      ),
  ];
  if (b.create) items.push(menuRow("sc-br-create", "plus", b.create, th.colors).on_click(() => view.op("branch_create", { name: b.query })));
  b.list.forEach((x, i) => items.push(menuRow(`sc-br-${i}`, null, x.name, th.colors, { selected: x.on }).on_click(() => view.op("branch_switch", { name: x.name }))));
  return rustMenu(view, cx, "sc-branches", true, items, 260, th, "branches_close");
}

/** A refused commit: its summary, the output on demand, Fix with AI. */
function failure(view, f, th) {
  const p = th.colors;
  return col()
    .gap(6)
    .p(8)
    .rounded(6)
    .border_1()
    .border_color(p.st_err)
    .child(row().gap(6).items_start().child(ico("circle-x", 13, p.st_err)).child(div().flex_1().min_w_0().text_size(12).text_color(p.st_err).whitespace_normal().child(f.summary)))
    .when(f.open, (d) =>
      d.child(
        div()
          .id("sc-fail-out")
          .max_h(180)
          .overflow_y_scrollbar()
          .rounded(4)
          .bg(p.term_bg)
          .px(8)
          .py(6)
          .font_family(th.fonts.mono)
          .text_size(11)
          .line_height("16px")
          .text_color(p.fg2)
          .whitespace_normal()
          .child(f.output),
      ),
    )
    .child(
      row()
        .gap(6)
        .child(btn("sc-fail-details", f.open ? t("sc.hide_details") : t("sc.show_details"), "ghost", true, th).on_click(() => view.op("fail_details")))
        .child(div().flex_1())
        .child(btnIcon("sc-fix-ai", "sparkles", t("sc.fix_with_ai"), "secondary", true, th).on_click(() => view.op("fix_ai"))),
    );
}

/** A paused merge / rebase / cherry-pick / revert and its next step. */
export function conflictRow(view, c, th) {
  const p = th.colors;
  let actions = row()
    .flex_wrap()
    .gap(6)
    .child(btnIcon("sc-resolve-ai", "sparkles", t("sc.resolve_ai"), "secondary", true, th).on_click(() => view.op("resolve_ai")));
  if (c.first) actions = actions.child(btn("sc-review-conflicts", t("sc.review_conflicts"), "ghost", true, th).on_click(() => view.op("review_conflicts", { path: c.first })));
  if (c.paused) {
    actions = actions
      .child(btn("sc-continue", c.continue, "primary", true, th).when(!c.can_continue, (d) => d.opacity(0.5)).on_click(() => view.op("continue")))
      .child(btn("sc-abort", c.abort, c.armed ? "danger" : "ghost", true, th).on_click(() => view.op("abort")));
  }
  return col()
    .flex_none()
    .mx(12)
    .my(8)
    .p(8)
    .gap(6)
    .rounded(6)
    .border_1()
    .border_color(p.st_wait_text)
    .child(row().gap(6).child(ico("git-merge", 13, p.st_wait_text)).child(div().flex_1().min_w_0().text_size(12).font_weight(MEDIUM).text_color(p.fg).whitespace_normal().child(c.line)))
    .child(actions);
}

/** Linked work: reviews and issues, a count each; Add. */
export function refs(view, r, th) {
  const p = th.colors;
  let c = col()
    .flex_none()
    .px(12)
    .py(6)
    .gap(4)
    .border_b_1()
    .border_color(p.sheet_line)
    .child(row().gap(6).child(div().flex_1().min_w_0().child(sectionLabel(r.title, p))).child(iconButton("refs-add", "plus", t("refs.add"), 22, 12, p).on_click(() => view.op("refs_add"))));
  r.items.forEach((it, i) => {
    c = c.child(
      withTip(
        row()
          .id(`ref-${i}`)
          .h(24)
          .gap(6)
          .text_size(12)
          .text_color(p.fg2)
          .cursor_pointer()
          .hover((s) => s.text_color(p.fg))
          .child(ico(it.review ? "git-pull-request" : "circle-dot", 12, p.fg3))
          .child(div().flex_1().min_w_0().truncate().child(it.label)),
        it.url,
      )
        .on_click(() => view.op("url", { url: it.url }))
        .child(
          iconButton(`ref-rm-${i}`, "x", t("refs.remove"), 20, 11, p).on_click((_e, cx) => {
            cx.stop_propagation();
            view.op("ref_remove", { url: it.url });
          }),
        ),
    );
  });
  if (r.adding) {
    c = c.child(
      row()
        .gap(6)
        .child(
          div()
            .flex_1()
            .min_w_0()
            .child(field(view, "ref-input", { value: r.text, rev: r.rev, placeholder: t("refs.placeholder"), autofocus: true, h: 28, onChange: (text) => view.op("ref_text", { text }), onEnter: () => view.op("ref_link"), onEscape: () => view.op("refs_add") })),
        )
        .child(btn("refs-save", t("refs.link"), "secondary", true, th).on_click(() => view.op("ref_link"))),
    );
  }
  return c;
}

/** The review notes of this checkout; Send to agent. */
export function notesShelf(view, cx, n, th) {
  const p = th.colors;
  const items = [menuLabel(t("notes.send_to"), p), ...n.agents.map((a, i) => menuRow(`notes-to-${i}`, null, a.title, th.colors).on_click(() => view.op("notes_to", { run: a.id }))), menuRow("notes-new-agent", "plus", t("notes.new_agent"), th.colors).on_click(() => view.op("notes_to", { run: null }))];
  const send = col()
    .child(btnIcon("notes-send", "send", t("notes.send"), "secondary", true, th).when(n.open === 0, (d) => d.opacity(0.5)).on_click(() => guarded(view, "notes-menu", () => view.op("notes_menu"))))
    .when(n.menu, (d) => d.child(rustMenu(view, cx, "notes-menu", true, items, 240, th, "notes_menu_close")));
  let c = col()
    .flex_none()
    .px(12)
    .py(6)
    .gap(4)
    .border_b_1()
    .border_color(p.sheet_line)
    .child(
      row()
        .gap(6)
        .child(div().flex_1().min_w_0().child(sectionLabel(n.title, p)))
        .when(!!n.clear, (d) => d.child(btn("notes-clear", n.clear, "ghost", true, th).on_click(() => view.op("notes_clear"))))
        .child(send),
    );
  n.items.forEach((it, i) => {
    c = c.child(
      row()
        .id(`note-${i}`)
        .items_start()
        .gap(6)
        .py(2)
        .cursor_pointer()
        .when(it.done, (d) => d.opacity(0.55))
        .child(div().pt(2).child(ico(it.done ? "circle-check" : "message-square", 12, it.done ? p.st_done : p.accent_text)))
        .child(
          col()
            .flex_1()
            .min_w_0()
            .child(withTip(div().text_size(11).font_family(th.fonts.mono).text_color(p.fg3).truncate().child(it.place), it.place))
            .when(!it.done, (d) => d.child(div().text_size(12).line_height("16px").text_color(p.fg).whitespace_normal().child(it.body)))
            .when(it.sent && !it.done, (d) => d.child(div().text_size(10).text_color(p.fg4).child(t("notes.sent_once")))),
        )
        .child(
          iconButton(`note-resolve-${i}`, it.done ? "rotate-ccw" : "check", it.done ? t("notes.reopen") : t("notes.resolve"), 20, 11, p).on_click((_e, cx) => {
            cx.stop_propagation();
            view.op("note_resolve", { id: it.id, done: it.done });
          }),
        )
        .child(
          iconButton(`note-rm-${i}`, "x", t("notes.remove"), 20, 11, p).on_click((_e, cx) => {
            cx.stop_propagation();
            view.op("note_remove", { id: it.id });
          }),
        )
        .on_click(() => view.op("select", { path: it.path })),
    );
  });
  return c;
}

/** The box under the diff toolbar while a note is written. */
export function noteBox(view, d, th) {
  const p = th.colors;
  return col()
    .flex_none()
    .m(10)
    .p(8)
    .gap(6)
    .rounded(8)
    .border_1()
    .border_color(p.accent)
    .bg(p.raised)
    .child(withTip(div().text_size(11).text_color(p.fg3).font_family(th.fonts.mono).truncate().child(d.place), d.place))
    .child(field(view, "note-text", { value: d.text, rev: d.rev, placeholder: t("notes.placeholder"), multiline: true, rows: 2, max_rows: 6, autofocus: true, onChange: (text) => view.op("note_text", { text }), onEscape: () => view.op("note_cancel") }))
    .child(
      row()
        .gap(6)
        .child(div().flex_1())
        .child(btn("note-cancel", t("common.cancel"), "ghost", true, th).on_click(() => view.op("note_cancel")))
        .child(btn("note-save", t("notes.add"), "primary", true, th).on_click(() => view.op("note_save"))),
    );
}

/** The Create PR composer (in place of the file list). */
export function prComposer(view, cx, c, th) {
  const p = th.colors;
  const bases = c.bases.map((b) => menuRow(`sc-base-${b.name}`, null, b.name, th.colors, { selected: b.on }).on_click(() => view.op("base", { name: b.name })));
  const basePick = col()
    .child(
      hit("sc-base")
        .h(32)
        .px(10)
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .rounded(6)
        .bg(th.dark ? p.bg_sunk : p.sheet)
        .shadow(c.base_menu ? th.shadows.focus : [{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
        .text_size(13)
        .text_color(p.fg)
        .cursor_pointer()
        .child(ico("git-branch", 13, p.fg3))
        .child(withTip(div().flex_1().min_w_0().truncate().child(c.base), c.base))
        .child(ico("chevron-down", 12, p.fg4))
        .on_click(() => guarded(view, "sc-base-menu", () => view.op("base_menu"))),
    )
    .when(c.base_menu, (d) => d.child(rustMenu(view, cx, "sc-base-menu", true, bases, 220, th, "base_menu_close")));
  const toggle = (id, on, label, opName) =>
    hit(id)
      .flex()
      .flex_row()
      .items_center()
      .gap(8)
      .cursor_pointer()
      .text_size(12)
      .text_color(p.fg2)
      .child(checkBox(on, th))
      .child(withTip(div().min_w_0().truncate().child(label), label))
      .on_click(() => view.op(opName));
  return div()
    .id("sc-composer")
    .flex_1()
    .min_h_0()
    .overflow_y_scrollbar()
    .child(
      col()
        .p(12)
        .gap(10)
        .child(
          row()
            .gap(8)
            .child(ico("git-pull-request", 14, p.accent_text))
            .child(div().flex_1().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("sc.create_pr")))
            .child(btnIcon("sc-generate", "sparkles", c.generate, "ghost", true, th).when(c.busy, (d) => d.opacity(0.5)).on_click(() => { if (!c.busy) view.op("generate"); })),
        )
        .child(field(view, "sc-pr-title", { value: c.title, rev: c.rev, placeholder: t("sc.pr_title"), autofocus: true, onChange: (text) => view.op("pr_title", { text }) }))
        .child(field(view, "sc-pr-body", { value: c.body, rev: c.rev, placeholder: t("sc.pr_body"), multiline: true, rows: 6, max_rows: 14, onChange: (text) => view.op("pr_body", { text }) }))
        .child(
          row()
            .gap(8)
            .text_size(12)
            .text_color(p.fg3)
            .child(div().flex_none().child(t("sc.base")))
            .child(div().flex_1().min_w_0().child(basePick))
            .child(div().flex_none().child(ico("arrow-left", 12, p.fg4)))
            .child(withTip(div().flex_none().max_w(110).truncate().font_family(th.fonts.mono).child(c.head), c.head)),
        )
        .when(c.same, (d) => d.child(muted(t("sc.same_base"), p)))
        .child(toggle("sc-draft-toggle", c.draft, t("sc.draft"), "draft_toggle"))
        .when(!!c.stack, (d) => d.child(toggle("sc-stack-toggle", c.stack.on, c.stack.label, "stack_toggle")))
        .when(!!c.error, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.st_err).whitespace_normal().child(c.error)))
        .child(
          row()
            .gap(8)
            .child(div().flex_1())
            .child(btn("sc-pr-cancel", t("common.cancel"), "ghost", true, th).on_click(() => view.op("pr_cancel")))
            .child(btn("sc-pr-submit", c.submit, "primary", true, th).when(!c.can_submit, (d) => d.opacity(0.5)).on_click(() => view.op("pr_submit"))),
        ),
    );
}

export { tag };
