// Agents: every session (running first, then recent), the tasks, the
// activity log, the crews, the agent catalogue, the session history, usage
// and automations, as tabs. Sessions has a message box at the bottom that
// reaches every running session (or one crew's). Tabs drawn by their own
// surfaces (Tasks, Activity, History, Usage, Automations) are Rust views
// placed here (`place_view`, keys `hub-<tab>`).
//
// Props: see `places/agents.rs` (`Props`). Callbacks: tab({ tab }),
// open({ id }), sleep(), broadcast({ text }), target({ crew }), new_crew(),
// crew({ id }), start_crew({ id }), toggle_agent({ id }),
// new_session({ agent }), stop_all(), install({ id }), recheck(), new_task(),
// new_automation().

import { div } from "gpui-kit";
import { t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, agentGlyph, btnIcon, iconButton, col, crewGlyph, cutText, empty, enter, field, fieldText, hit, ico, menuRow, probe, row, sectionLabel, seg, statusDot, toggle, withTip } from "../lib/kit.js";
import { count, pick, tabStrip, toggleMenu, view, viewMenu } from "../lib/places.js";

const TABS = [
  ["sessions", "hub-t-sessions", "hub.sessions"],
  ["tasks", "hub-t-tasks", "hub.tasks"],
  ["activity", "hub-t-activity", "hub.activity"],
  ["crews", "hub-t-crews", "hub.crews"],
  ["catalog", "hub-t-catalog", "hub.catalog"],
  ["history", "hub-t-history", "hub.history"],
  ["usage", "hub-t-usage", "hub.usage"],
  ["automations", "hub-t-automations", "hub.automations"],
];

/** A 20 px box holding a glyph (agents and crews line up). */
function glyphBox(el) {
  return div().size(20).flex_none().flex().items_center().justify_center().child(el);
}

export default class Agents extends Surface {
  setup() {
    this.menu = null;
    this.bcText = "";
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.tab) return div();

    const segs = [];
    for (const [tab, id, key] of TABS) {
      if (s.fixed && tab !== s.tab) continue;
      const n = tab === "sessions" ? s.n_runs : tab === "crews" ? s.crews.length : 0;
      segs.push(seg(id, t(key), s.tab === tab, th).when(n > 0, (d) => d.child(count(n, p))).on_click(() => this.emit("tab", { tab })));
    }
    const on = TABS.filter(([tab]) => !s.fixed || tab === s.tab).findIndex(([tab]) => tab === s.tab);
    const tabs = tabStrip("hub-tabs-strip", on, segs);
    let action;
    if (s.tab === "crews") action = btnIcon("hub-new-crew", "users", t("crew.new"), "secondary", true, th).on_click(() => this.emit("new_crew"));
    else if (s.tab === "automations") action = btnIcon("hub-new-automation", "plus", t("automations.new"), "primary", true, th).on_click(() => this.emit("new_automation"));
    else if (s.tab === "tasks") action = btnIcon("hub-new-task", "plus", t("task.new"), "primary", true, th).on_click(() => this.emit("new_task"));
    else action = btnIcon("hub-new-session", "plus", t("session.new"), "primary", true, th).on_click(() => this.emit("new_session", { agent: null }));

    const header = row()
      .h(48)
      .flex_none()
      .pl(16)
      .pr(12)
      .gap(8)
      .border_b_1()
      .border_color(p.sheet_line)
      // The tabs scroll sideways in a narrow window; the chosen one stays in sight.
      .child(tabs)
      .child(
        row()
          .flex_none()
          .gap(8)
          // Sessions: stop every running one (as in settings), beside "New
          // session", while any runs; an icon only, so the tabs keep their
          // room in a narrow window.
          .when(s.tab === "sessions" && s.n_live > 0, (d) => d.child(iconButton("hub-stop-all", "square", t("settings.stop_agents"), 28, 14, p, () => this.emit("stop_all"))))
          .child(action),
      );

    let body;
    switch (s.tab) {
      case "sessions":
        body = this.sessions(s, th, cx);
        break;
      case "crews":
        body = this.crews(s, th);
        break;
      case "catalog":
        body = this.catalog(s, th);
        break;
      default:
        body = view(`hub-${s.tab}`);
    }
    // A tab switch fades its content in.
    const content = enter(this, cx, div().flex_1().min_h_0().w_full().flex().flex_col().child(body), `hub-tab-${s.tab}`, 0, 4, BASE);
    return col().id("agents-place").size_full().child(header).child(content);
  }

  // ---- sessions -----------------------------------------------------------

  sessionRow(r, th) {
    const p = th.colors;
    return hit(`hub-run-${r.id}`)
      .h(44)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .cursor_pointer()
      .hover((d) => d.bg(p.hover))
      .child(statusDot(r.status, p))
      .child(glyphBox(r.crew ? crewGlyph(r.crew, 16) : agentGlyph(r.agent, 16)))
      .child(col().flex_1().min_w_0().child(cutText(r.title, p)).child(div().truncate().text_size(12).text_color(p.fg3).child(r.sub)))
      .when(!!r.branch, (d) =>
        d.child(withTip(row().flex_none().max_w(220).gap(4).font_family(th.fonts.mono).text_size(12).text_color(p.fg3).child(ico("git-branch", 12, p.fg3)).child(div().min_w_0().truncate().child(r.branch)), r.branch)),
      )
      .when(r.task, (d) => d.child(ico("list-checks", 14, p.fg3)))
      .child(div().w(52).flex_none().text_right().text_size(12).text_color(p.fg3).child(r.elapsed))
      .on_click(() => this.emit("open", { id: r.id }));
  }

  sessions(s, th, cx) {
    const p = th.colors;
    if (s.sessions.live.length === 0 && s.sessions.recent.length === 0) return empty("message-square", t("hub.no_sessions"), "", p);
    let list = col().w_full().max_w(880).mx_auto().p(16).gap(2);
    for (const [key, group] of [["hub.live", s.sessions.live], ["hub.recent", s.sessions.recent]]) {
      if (group.length === 0) continue;
      let head = row().px(12).pt(12).pb(4).child(div().flex_1().child(sectionLabel(t(key), p)));
      if (key === "hub.live") head = head.child(withTip(btnIcon("hub-sleep", "moon-star", t("hub.sleep"), "ghost", true, th), t("hub.sleep_tip")).on_click(() => this.emit("sleep")));
      list = list.child(head).children(group.map((r) => this.sessionRow(r, th)));
    }
    return col()
      .size_full()
      .child(hit("hub-sessions").flex_1().min_h_0().w_full().overflow_y_scrollbar().child(list))
      .when(s.sessions.live.length > 0, (d) => d.child(this.broadcastBar(s, th, cx)));
  }

  broadcastBar(s, th, cx) {
    const p = th.colors;
    const b = s.broadcast;
    const key = `bc-${b.n}`;
    const send = () => {
      const text = fieldText(this, key).trim();
      if (text) this.emit("broadcast", { text });
    };
    const has = this.bcKey === key && this.bcText.trim() !== "";
    const open = this.menu === "bc";
    let picker = col().child(
      hit("bc-target")
        .h(24)
        .px(8)
        .flex()
        .flex_row()
        .items_center()
        .gap(6)
        .rounded(6)
        .border_1()
        .border_color(open ? p.line_strong : p.line)
        .text_size(12)
        .text_color(p.fg2)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(ico(b.crew ? "users" : "bot", 12, p.fg2))
        .child(div().max_w(220).truncate().child(b.target))
        .child(ico("chevron-down", 12, p.fg4))
        .on_click((_e, cx) => toggleMenu(this, "bc", cx)),
    );
    if (open) {
      const items = [menuRow("bc-all", null, t("hub.all_running"), th.colors, { selected: !b.crew, lead: ico("bot", 14, p.fg3), trail: count(b.all_n, p) }).on_click(pick(this, () => this.emit("target", { crew: null })))];
      for (const c of b.crews) items.push(menuRow(`bc-crew-${c.id}`, null, c.name, th.colors, { selected: b.crew === c.id, lead: crewGlyph(c.id, 14), trail: count(c.n, p) }).on_click(pick(this, () => this.emit("target", { crew: c.id }))));
      picker = picker.child(viewMenu(this, cx, "bc", items, 240, th));
    }
    const reach = b.n_targets === 1 ? t("hub.broadcast_one") : t("hub.broadcast_n", { n: b.n_targets });
    return div()
      .flex_none()
      .w_full()
      .border_t_1()
      .border_color(p.sheet_line)
      .child(
        col()
          .w_full()
          .max_w(880)
          .mx_auto()
          .px(28)
          .pt(10)
          .pb(12)
          .gap(6)
          .child(row().gap(8).child(picker).child(div().min_w_0().truncate().text_size(12).text_color(p.fg3).child(reach)))
          .child(
            row()
              .gap(8)
              .child(
                div()
                  .flex_1()
                  .min_w_0()
                  .child(
                    field(this, key, {
                      id: "bc-input",
                      // After a send the (new, empty) field keeps the keyboard.
                      autofocus: b.n > 0,
                      placeholder: t("hub.broadcast_placeholder"),
                      onChange: (text, cx) => {
                        this.bcKey = key;
                        this.bcText = text;
                        cx.notify();
                      },
                      onEnter: () => send(),
                    }),
                  ),
              )
              .child(btnIcon("bc-send", "send", t("hub.send"), has ? "primary" : "secondary", false, th).on_click(() => send())),
          ),
      );
  }

  // ---- crews --------------------------------------------------------------

  crews(s, th) {
    const p = th.colors;
    if (s.crews.length === 0) return empty("users", t("crew.empty"), t("crew.empty_hint"), p);
    const rows = s.crews.map((c) =>
      hit(`hub-crew-${c.id}`)
        .h(52)
        .px(12)
        .flex()
        .flex_row()
        .items_center()
        .gap(12)
        .rounded(8)
        .cursor_pointer()
        .hover((d) => d.bg(p.hover))
        .child(glyphBox(crewGlyph(c.id, 20)))
        .child(col().flex_1().min_w_0().child(cutText(c.name, p)).child(div().truncate().text_size(12).text_color(p.fg3).child(c.meta)))
        .child(row().flex_none().gap(6).children(c.agents.map((a) => agentGlyph(a, 14))))
        .child(
          btnIcon(`hub-crew-start-${c.id}`, "play", t("hub.start"), "secondary", true, th).on_click((_e, cx) => {
            cx.stop_propagation();
            this.emit("start_crew", { id: c.id });
          }),
        )
        .on_click(() => this.emit("crew", { id: c.id })),
    );
    return hit("hub-crews").size_full().overflow_y_scrollbar().child(col().w_full().max_w(880).mx_auto().p(16).gap(2).children(rows));
  }

  // ---- catalogue ----------------------------------------------------------

  agentRow(a, installed, th) {
    const p = th.colors;
    let r = hit(`hub-agent-${a.id}`)
      .h(44)
      .px(12)
      .flex()
      .flex_row()
      .items_center()
      .gap(12)
      .rounded(8)
      .hover((d) => d.bg(p.hover))
      .child(glyphBox(agentGlyph(a.id, 18)).when(!installed, (d) => d.opacity(0.6)))
      .child(col().flex_1().min_w_0().child(cutText(a.label, p, 13, installed ? p.fg : p.fg3)).child(div().truncate().text_size(12).text_color(p.fg3).child(a.meta)));
    if (installed) {
      r = r.child(
        withTip(
          probe(row().id(`hub-agent-on-${a.id}`).flex_none().gap(6).cursor_pointer().text_size(12).text_color(p.fg3), `hub-agent-on-${a.id}`)
            .child(toggle(`hub-agent-sw-${a.id}`, !a.disabled, th))
            .child(t("agents.in_menus")),
          t("agents.in_menus_tip"),
        ).on_click(() => this.emit("toggle_agent", { id: a.id })),
      );
      if (!a.disabled) r = r.child(btnIcon(`hub-agent-start-${a.id}`, "plus", t("session.new"), "secondary", true, th).on_click(() => this.emit("new_session", { agent: a.id })));
    } else {
      r = r
        .child(withTip(btnIcon(`hub-agent-install-${a.id}`, "download", t("task.install"), "ghost", true, th), a.install_tip).on_click(() => this.emit("install", { id: a.id })))
        .child(btnIcon(`hub-agent-recheck-${a.id}`, "refresh-cw", t("agents.check_again"), "ghost", true, th).on_click(() => this.emit("recheck")));
    }
    return r;
  }

  catalog(s, th) {
    const p = th.colors;
    const c = s.catalog;
    let list = col()
      .w_full()
      .max_w(880)
      .mx_auto()
      .p(16)
      .gap(2)
      .child(div().px(12).pb(8).text_size(12).text_color(p.fg3).child(t("hub.installed", { n: c.installed.length, total: c.installed.length + c.others.length })))
      .children(c.installed.map((a) => this.agentRow(a, true, th)));
    if (c.others.length > 0) list = list.child(div().px(12).pt(12).pb(4).child(sectionLabel(t("task.not_installed"), p))).children(c.others.map((a) => this.agentRow(a, false, th)));
    return hit("hub-catalog").size_full().overflow_y_scrollbar().child(list);
  }
}

