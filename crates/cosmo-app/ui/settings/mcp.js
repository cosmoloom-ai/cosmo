// Settings › MCP servers: this computer's servers, the ones found in
// agents' own settings (Copy / Move to Cosmo, Move asks first) and the open
// repository's (read only); Add a server (the catalogue, or a pasted URL,
// command, `mcpServers` block or `claude mcp add` lines); a server's page
// (a switch per agent, the workspace checklist with "Workspaces added
// later", its launch or connection with saved values). Above the list, the
// switch for Cosmo's own server (`cosmo mcp serve`) for every new session.
//
// Topic `set.mcp` ({ view: list | add | server, ... }); action `set.mcp`.
// Saved values are Rust fields (they never enter the script).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { MEDIUM, SEMIBOLD, agentGlyph, btn, btnIcon, busy, card, col, cut, field, fieldText, hit, ico, iconButton, muted, row, sectionLabel, setField, tag, textField, toggle } from "../lib/kit.js";

export function render(ctx) {
  const { view, th } = ctx;
  const s = view.state("set.mcp");
  if (!s) return div();
  const act = (op, args) => view.act("set.mcp", { op, ...args });
  if (s.view === "add") return addPage(view, s, th, act);
  if (s.view === "server" && s.server) return serverPage(view, s.server, th, act);
  return list(s, th, act);
}

/** Two lines: a name, and a line under it cut to the width. */
function lines(name, detail, p, extra) {
  return col()
    .flex_1()
    .min_w_0()
    .child(row().gap(8).child(div().flex_shrink(1).min_w_0().truncate().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(name)).when(!!extra, (d) => d.child(extra)))
    .child(row().child(cut(detail, div().text_size(12).text_color(p.fg3))));
}

function list(s, th, act) {
  const p = th.colors;
  const yours = s.yours.map((x) =>
    hit(`mcp-row-${x.id}`)
      .px(10)
      .py(8)
      .gap(10)
      .flex()
      .flex_row()
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .hover((h) => h.bg(p.hover))
      .on_click(() => act("open", { id: x.id }))
      .child(ico("server", 14, x.problem ? p.warn : p.accent))
      .child(
        lines(x.title, x.line, p, x.not_found ? tag(t("mcp.command_not_found"), "err", p) : null).child(
          row().child(cut(x.summary, div().text_size(11).text_color(p.fg3))),
        ),
      )
      .child(ico("chevron-right", 14, p.fg3)),
  );
  const discovered = s.discovered.map((d, i) => {
    let r = row()
      .gap(8)
      .py(6)
      .child(ico("server", 14, p.fg3))
      .child(lines(d.name, d.detail, p).child(row().child(cut(d.where, div().text_size(11).text_color(p.fg3)))))
      .child(btn(`mcp-copy-${i}`, t("mcp.copy"), "ghost", true, th).on_click(() => act("copy", { key: d.key })));
    if (d.can_move) r = r.child(btn(`mcp-move-${i}`, t("mcp.move"), "secondary", true, th).on_click(() => act("ask_move", { key: d.key })));
    return col()
      .child(r)
      .when(d.confirming, (c) =>
        c.child(
          col()
            .gap(8)
            .p(10)
            .mb(6)
            .rounded(8)
            .bg(p.st_wait_soft)
            .child(div().text_size(12).line_height("18px").text_color(p.st_wait_text).whitespace_normal().child(d.move_text))
            .child(
              row()
                .gap(8)
                .child(div().flex_1())
                .child(btn(`mcp-move-no-${i}`, t("common.cancel"), "ghost", true, th).on_click(() => act("move_no")))
                .child(btn(`mcp-move-yes-${i}`, t("mcp.move"), "primary", true, th).on_click(() => act("move_yes", { key: d.key }))),
            ),
        ),
      );
  });
  const repo = s.repo.map((d, i) => row().gap(8).py(6).child(ico("server", 14, p.fg3)).child(lines(d.name, d.detail, p)));
  const group = (title, hint, body) =>
    col()
      .gap(6)
      .child(sectionLabel(title, p))
      .when(!!hint, (d) => d.child(muted(hint, p)))
      .child(card(th).px(12).py(4).children(body));
  // Cosmo's own server: a switch, not a row of the list (it has no page).
  const own = card(th)
    .px(12)
    .py(10)
    .child(
      row()
        .gap(10)
        .child(ico("server", 14, p.accent))
        .child(
          col()
            .flex_1()
            .min_w_0()
            .gap(2)
            .child(div().text_size(13).font_weight(MEDIUM).text_color(p.fg).child(t("mcp.cosmo_server")))
            .child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(t("mcp.cosmo_server_hint"))),
        )
        .child(toggle("mcp-cosmo-server", !!s.cosmo_server, th, () => act("cosmo_server"))),
    );
  return col()
    .p(24)
    .gap(16)
    .child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("mcp.intro")))
    .child(own)
    .child(
      row()
        .gap(8)
        .child(btnIcon("mcp-add", "plus", t("mcp.add_server"), "primary", false, th).on_click(() => act("show_add")))
        .child(div().flex_1())
        .when(s.busy, (d) => d.child(busy(t("mcp.working"), p, "mcp")))
        .child(iconButton("mcp-refresh", "refresh-cw", t("mcp.refresh"), 28, 16, p, () => act("refresh"))),
    )
    .child(
      col()
        .gap(6)
        .child(sectionLabel(t("mcp.yours"), p))
        .child(yours.length ? card(th).p(4).children(yours) : muted(t("mcp.none"), p)),
    )
    .when(discovered.length > 0, (d) => d.child(group(t("mcp.in_agents"), t("mcp.in_agents_hint"), discovered)))
    .when(repo.length > 0, (d) => d.child(group(t("mcp.from_repo"), t("mcp.from_repo_hint"), repo)));
}

function addPage(view, s, th, act) {
  const p = th.colors;
  const sections = s.catalog.map((cat) =>
    col()
      .gap(4)
      .child(sectionLabel(cat.title, p))
      .child(
        card(th)
          .px(12)
          .py(4)
          .children(
            cat.rows.map((e) =>
              row()
                .py(8)
                .gap(10)
                .child(lines(e.name, e.line, p))
                .child(e.added ? tag(t("mcp.in_list"), "ok", p) : btn(`mcp-cat-${e.id}`, t("mcp.add"), "secondary", true, th).on_click(() => act("add_entry", { id: e.id }))),
            ),
          ),
      ),
  );
  return col()
    .p(24)
    .gap(16)
    .child(row().child(btnIcon("mcp-add-back", "chevron-left", t("settings.mcp"), "ghost", true, th).on_click(() => act("back"))))
    .child(
      col()
        .gap(8)
        .child(sectionLabel(t("mcp.custom"), p))
        .child(muted(t("mcp.custom_hint"), p))
        .child(field(view, "mcp-paste", { value: "", rev: s.paste_rev, multiline: true, rows: 2, max_rows: 8, placeholder: t("mcp.custom_placeholder") }))
        .child(row().child(div().flex_1()).child(btnIcon("mcp-add-custom", "plus", t("mcp.add"), "primary", false, th).on_click(() => act("add_custom", { text: fieldText(view, "mcp-paste") })))),
    )
    .child(col().gap(4).child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("mcp.catalog"))).child(muted(t("mcp.sign_in_note"), p)))
    .children(sections);
}

function serverPage(view, sv, th, act) {
  const p = th.colors;
  const save = () => {
    const values = {};
    for (const v of sv.values) values[v.key] = fieldText(view, `mcp-val-${v.key}`);
    act("save", { name: fieldText(view, "mcp-name"), target: fieldText(view, "mcp-target"), values });
  };
  const addValue = (cx) => {
    act("value_add", { key: fieldText(view, "mcp-new-key"), value: fieldText(view, "mcp-new-value") });
    setField(view, cx, "mcp-new-key", "");
    setField(view, cx, "mcp-new-value", "");
  };
  const group = (title, hint, body) =>
    col()
      .gap(8)
      .child(sectionLabel(title, p))
      .when(!!hint, (d) => d.child(muted(hint, p)))
      .child(card(th).p(12).gap(8).children(body));
  const agents = sv.agents.map((a) =>
    row()
      .gap(10)
      .child(agentGlyph(a.agent, 16, `mcp-a-${a.key}`))
      .child(div().flex_1().min_w_0().truncate().text_size(13).text_color(p.fg).child(a.label))
      .child(toggle(`mcp-agent-${a.key}`, a.on, th, () => act("agent", { key: a.key }))),
  );
  const spaces = sv.workspaces.map((w, i) =>
    row()
      .gap(10)
      .child(ico("folder", 14, p.fg3))
      .child(lines(w.name, w.key, p))
      .child(toggle(`mcp-ws-${i}`, w.on, th, () => act("workspace", { key: w.key }))),
  );
  if (spaces.length === 0) spaces.push(muted(t("mcp.no_workspaces"), p));
  spaces.push(
    row()
      .gap(10)
      .child(ico("folder-plus", 14, p.fg3))
      .child(div().flex_1().min_w_0().text_size(13).text_color(p.fg).whitespace_normal().child(t("mcp.later")))
      .child(toggle("mcp-ws-later", sv.later, th, () => act("later"))),
  );
  const label = (text) => div().w(110).flex_none().text_size(12).text_color(p.fg2).child(text);
  const launch = [
    row().gap(10).child(label(t("mcp.name"))).child(textField(view, "mcp-name", { value: sv.name, rev: sv.rev, placeholder: t("mcp.name") })),
    row()
      .gap(10)
      .child(label(sv.http ? t("mcp.url") : t("mcp.command")))
      .child(textField(view, "mcp-target", { value: sv.target, rev: sv.rev, placeholder: sv.http ? t("mcp.url") : t("mcp.command") })),
    div().pt(4).text_size(12).font_weight(MEDIUM).text_color(p.fg2).child(sv.http ? t("mcp.headers") : t("mcp.env")),
    ...sv.values.map((v, i) =>
      row()
        .gap(10)
        .child(div().w(110).flex_none().flex().child(cut(v.key, div().font_family(th.fonts.mono).text_size(12).text_color(p.fg))))
        .child(textField(view, `mcp-val-${v.key}`, { value: v.value, rev: sv.rev, masked: true, placeholder: t("mcp.value_saved") }))
        .child(iconButton(`mcp-val-x-${i}`, "x", t("common.remove"), 28, 14, p, () => act("value_remove", { key: v.key }))),
    ),
    row()
      .gap(10)
      .child(textField(view, "mcp-new-key", { placeholder: t("mcp.new_key") }, 110))
      .child(textField(view, "mcp-new-value", { masked: true, placeholder: t("mcp.new_value"), onEnter: (_text, cx) => addValue(cx) }))
      .child(btn("mcp-val-add", t("mcp.add_value"), "secondary", true, th).on_click((_e, cx) => addValue(cx))),
    muted(t("mcp.values_hint"), p),
    row()
      .gap(8)
      .child(div().flex_1())
      .child(btn("mcp-cancel", t("common.cancel"), "ghost", true, th).on_click(() => act("cancel")))
      .child(btn("mcp-save", t("mcp.save"), "primary", true, th).on_click(() => save())),
  ];
  return col()
    .p(24)
    .gap(18)
    .child(
      row()
        .gap(8)
        .child(btnIcon("mcp-back", "chevron-left", t("settings.mcp"), "ghost", true, th).on_click(() => act("back")))
        .child(div().flex_1())
        .child(btn("mcp-remove", t("mcp.remove"), "danger", true, th).on_click(() => act("remove"))),
    )
    .child(
      col()
        .gap(2)
        .child(row().gap(8).child(ico("server", 16, p.accent)).child(div().flex_1().min_w_0().truncate().text_size(15).font_weight(SEMIBOLD).text_color(p.fg).child(sv.title)))
        .child(row().child(cut(sv.line, div().text_size(12).text_color(p.fg3))))
        .when(sv.remote, (d) => d.child(muted(t("mcp.agent_signs_in"), p))),
    )
    .child(group(t("mcp.agents"), t("mcp.agents_hint"), agents))
    .child(group(t("mcp.workspaces"), null, spaces))
    .child(group(sv.http ? t("mcp.connection") : t("mcp.launch"), null, launch));
}
