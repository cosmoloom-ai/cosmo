// The changed files (Merge Changes, Staged Changes, Changes, Committed; a
// list or a folder tree; per-file Stage / Unstage / Discard and a
// right-click menu) and the selected file's diff with its toolbar (compare
// against a ref, previous / next change, the viewer's options) or an
// image's comparison. The diff's lines are Rust (`ch_diff`).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { MEDIUM, SEMIBOLD, chip, col, floatMenu, hit, ico, iconButton, menuRow, menuSep, row, sectionLabel, seg, segmented, withTip } from "../lib/kit.js";
import { guarded, nums, pathLabel } from "../lib/session.js";
import { noteBox, rustMenu } from "./scm.js";

/** The sections and their rows. */
export function fileList(view, m, th) {
  const p = th.colors;
  let c = col().p(8).gap(1);
  let n = 0;
  for (const s of m.files.sections) {
    const action =
      s.area === "staged"
        ? iconButton("sc-unstage-all", "minus", t("sc.unstage_all"), 22, 13, p).on_click(() => view.op("unstage_all"))
        : s.area === "unstaged"
          ? iconButton("sc-stage-all", "plus", t("sc.stage_all"), 22, 13, p).on_click(() => view.op("stage_all"))
          : null;
    c = c.child(row().h(26).px(8).gap(6).child(div().flex_1().min_w_0().child(sectionLabel(s.label, p))).when(!!action, (d) => d.child(action)));
    let lastDir = null;
    for (const r of s.rows) {
      if (m.tree && lastDir !== r.dir) {
        if (r.dir) c = c.child(withTip(row().h(24).px(8).gap(6).text_size(12).text_color(p.fg3).child(ico("folder", 13, p.fg4)).child(div().min_w_0().truncate().child(r.dir)), r.dir));
        lastDir = r.dir;
      }
      c = c.child(fileRow(view, n, s.area, r, m.tree, th));
      n += 1;
    }
    // A long section lists its first rows only; the rest are counted.
    if (s.more) c = c.child(row().h(24).px(8).text_size(12).text_color(p.fg4).child(s.more));
  }
  return c;
}

function fileRow(view, i, area, r, tree, th) {
  const p = th.colors;
  const group = `chf${i}`;
  const act = (id, icon, tip, opName) =>
    iconButton(`${id}-${i}`, icon, tip, 22, 13, p)
      .opacity(0)
      .group_hover(group, (s) => s.opacity(1))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        view.op(opName, { path: r.path });
      });
  const actions = [];
  if (area === "staged") actions.push(act("sc-unstage", "minus", t("sc.unstage"), "unstage"));
  if (area === "unstaged") {
    actions.push(act("sc-discard", "undo-2", t("sc.discard"), "discard"));
    actions.push(act("sc-stage", "plus", t("sc.stage"), "stage"));
  }
  if (area === "conflict") {
    actions.push(
      iconButton(`sc-review-${i}`, "git-merge", t("sc.review_conflicts"), 22, 13, p)
        .opacity(0)
        .group_hover(group, (s) => s.opacity(1))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          view.op("review_conflicts", { path: r.path });
        }),
    );
    actions.push(act("sc-resolved", "check", t("sc.mark_resolved"), "stage"));
  }
  const label = tree ? withTip(div().min_w_0().truncate().pl(14).text_color(p.fg).child(r.file), r.path) : pathLabel(r.path, p);
  return hit(`ch-file-${i}`)
    .group(group)
    .h(28)
    .px(8)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .rounded(6)
    .cursor_pointer()
    .when(r.sel, (d) => d.bg(p.sel))
    .when(!r.sel, (d) => d.hover((s) => s.bg(p.hover)))
    .child(div().w(14).flex_none().text_center().font_family(th.fonts.mono).text_size(11).font_weight(SEMIBOLD).text_color(p[r.color] ?? p.fg2).child(r.letter))
    .child(label.flex_1().text_size(13))
    .children(actions)
    .child(nums(r.added, r.removed, th))
    .on_click((e) => view.op(e.click_count > 1 ? "open_file" : "select", { path: r.path }))
    .on_mouse_down("right", (e) => view.op("ctx", { x: e.position.x, y: e.position.y, path: r.path }));
}

/** Right-click on a file: Copy Path, Copy Relative Path, Open. */
export function ctxMenu(view, cx, at, th) {
  const p = th.colors;
  const lead = (icon) => ico(icon, 14, p.fg3);
  const items = [
    menuRow("sc-copy-path", null, t("sc.copy_path"), th.colors, { lead: lead("copy") }).on_click(() => view.op("copy_path", { relative: false })),
    menuRow("sc-copy-rel", null, t("sc.copy_rel_path"), th.colors, { lead: lead("copy") }).on_click(() => view.op("copy_path", { relative: true })),
    menuSep(p),
    menuRow("sc-open-file", null, t("sc.open_file"), th.colors, { lead: lead("file-text") }).on_click(() => view.op("open_file", { path: at.path })),
  ];
  return floatMenu(view, cx, `ctx-${at.x}-${at.y}`, items, 200, th, () => view.op("ctx_close"), { at: { x: at.x, y: at.y } });
}

/** The selected file's diff (or image comparison) under its toolbar. */
export function diffColumn(view, cx, m, th) {
  const p = th.colors;
  const d = m.diff;
  const o = d.opts;
  const opt = (id, label, on, name) => menuRow(id, null, label, th.colors, { selected: on }).on_click(() => view.op("diff_opt", { name }));
  const optItems = [
    opt("dv-split", t("diff.split"), o.split, "split"),
    opt("dv-nums", t("diff.line_numbers"), o.nums, "nums"),
    opt("dv-ws", t("diff.whitespace"), o.ws, "ws"),
    opt("dv-wrap", t("diff.wrap"), o.wrap, "wrap"),
    opt("dv-collapse", t("diff.collapse"), o.collapse, "collapse"),
    menuSep(p),
    menuRow("dv-export-ai", "sparkles", t("diff.export_ai"), th.colors).on_click(() => view.op("export_ai")),
  ];
  const options = col()
    .child(iconButton("dv-more", "ellipsis", t("diff.options"), 24, 13, p).on_click(() => guarded(view, "dv-menu", () => view.op("diff_menu"))))
    .when(d.menu, (x) => x.child(rustMenu(view, cx, "dv-menu", true, optItems, 220, th, "diff_menu_close")));
  const refs = [menuRow("dv-cmp-default", null, t("diff.compare_default"), th.colors, { selected: d.compare_default }).on_click(() => view.op("compare", { r: null })), ...d.refs.map((r, i) => menuRow(`dv-cmp-${i}`, null, r.name, th.colors, { selected: r.on }).on_click(() => view.op("compare", { r: r.name })))];
  const compare = col()
    .min_w_0()
    .child(withTip(chip("dv-compare", "", "git-compare", false, th.colors).min_w_0().flex_shrink(1).child(div().min_w_0().max_w(160).truncate().child(d.compare)).child(ico("chevron-down", 12, p.fg4)), d.compare).on_click(() => guarded(view, "dv-cmp", () => view.op("compare_menu"))))
    .when(d.compare_menu, (x) => x.child(rustMenu(view, cx, "dv-cmp", true, refs, 240, th, "compare_menu_close")));
  const toolbar = row()
    .h(34)
    .flex_none()
    .px(10)
    .gap(4)
    .border_b_1()
    .border_color(p.sheet_line)
    // The file's name keeps some room; the comparison's label gives way.
    .child(withTip(div().flex_1().min_w(64).truncate().text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(d.name), d.name))
    .child(compare)
    .child(iconButton("dv-prev", "chevron-up", `${t("diff.prev_change")} · Shift+F7`, 24, 13, p).on_click(() => view.op("prev")))
    .child(iconButton("dv-next", "chevron-down", `${t("diff.next_change")} · F7`, 24, 13, p).on_click(() => view.op("next")))
    .child(options);
  let body;
  if (d.image) {
    const mode = d.image.mode;
    body = div()
      .id("ch-image")
      .flex_1()
      .min_h_0()
      .overflow_y_scrollbar()
      .child(
        row()
          .px(12)
          .pt(10)
          .gap(6)
          .child(
            segmented(p)
              .child(seg("img-side", t("diff.side_by_side"), mode === "side", th).on_click(() => view.op("image_mode", { mode: "side" })))
              .child(seg("img-swipe", t("diff.swipe"), mode === "swipe", th).on_click(() => view.op("image_mode", { mode: "swipe" })))
              .child(seg("img-onion", t("diff.onion"), mode === "onion", th).on_click(() => view.op("image_mode", { mode: "onion" }))),
          )
          .when(mode !== "side", (x) =>
            x.child(iconButton("img-less", "minus", t("diff.less"), 24, 13, p).on_click(() => view.op("image_step", { more: false }))).child(iconButton("img-more", "plus", t("diff.more"), 24, 13, p).on_click(() => view.op("image_step", { more: true }))),
          ),
      )
      .child(Native.new("ch-image-diff", { kind: "ch_diff", p: m.p, which: "image" }));
  } else {
    body = Native.new("ch-diff-lines", { kind: "ch_diff", p: m.p, which: "main" });
  }
  return Native.new("ch-diff-keys", { kind: "ch_keys", p: m.p })
    .child(toolbar)
    .when(!!m.notes.draft, (x) => x.child(noteBox(view, m.notes.draft, th)))
    .child(body);
}
