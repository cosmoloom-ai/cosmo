// Settings › General: the session view, worktrees, reopening the last
// workspace, onboarding; Updates; the setup guide, the background core,
// resuming agents, saved terminal screens, keeping the computer awake,
// coordinators, the CLI on PATH, the window title and the environment
// doctor.
//
// Topic `set.general` ({ chat, remember, new_worktree, folder, open_last,
// updates, extras }); actions `set.general`, `set.updates`, `set.extras`.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { SEMIBOLD, btn, col, cut, fieldText, ico, iconButton, row, sectionLabel, segs, tag, textField, toggle } from "../lib/kit.js";
import { srow } from "../lib/forms.js";

export function render(ctx) {
  const { view, th, p, show } = ctx;
  const g = view.state("set.general");
  if (!g) return div();
  const act = (op, args) => view.act("set.general", { op, ...args });
  const rows = [];
  const add = (key, control, hint) => {
    const label = t(key);
    if (show(label)) rows.push(srow(label, control, p, hint));
  };

  add(
    "settings.session_opens_in",
    segs(
      [
        { id: "sv-chat", label: t("session.chat"), on: g.chat, icon: "message-square", chat: true },
        { id: "sv-term", label: t("session.terminal"), on: !g.chat, icon: "square-terminal", chat: false },
      ],
      th,
      (it) => act("view", { chat: it.chat }),
    ),
  );
  add("settings.remember_view", toggle("sw-remember", g.remember, th, () => act("remember")));
  add(
    "settings.new_tasks_run_in",
    segs(
      [
        { id: "nt-wt", label: t("task.new_worktree"), on: g.new_worktree, icon: "git-branch", wt: true },
        { id: "nt-main", label: t("task.current_branch"), on: !g.new_worktree, wt: false },
      ],
      th,
      (it) => act("new_worktree", { on: it.wt }),
    ),
  );
  const folder = row()
    .w(260)
    .h(32)
    .pl(10)
    .pr(4)
    .gap(8)
    .rounded(6)
    .bg(th.dark ? p.bg_sunk : p.sheet)
    .shadow([{ x: 0, y: 0, blur: 0, spread: 1, color: p.line_strong }])
    .child(cut(g.folder, div().font_family(th.fonts.mono).text_size(12).text_color(p.fg2)))
    .child(iconButton("wt-folder", "folder", t("settings.choose_folder"), 24, 14, p, () => act("choose_folder")));
  add("settings.worktree_folder", folder);
  add("settings.open_last", toggle("sw-open-last", g.open_last, th, () => act("open_last")));
  add("onboarding.reopen", btn("ob-reopen", t("onboarding.reopen_button"), "secondary", true, th).on_click(() => act("onboarding")));

  return col()
    .children(rows)
    .children(updates(ctx, g.updates))
    .children(extras(ctx, g.extras));
}

/** Settings › General › Updates. */
function updates(ctx, u) {
  const { view, th, p, show } = ctx;
  if (!u) return [];
  const act = (op, args) => view.act("set.updates", { op, ...args });
  const out = [];
  const title = t("update.title");
  if (show(title)) {
    const next = {
      download: () => btn("upd-download", t("update.download"), "primary", true, th).on_click(() => act("download")),
      restart: () => btn("upd-restart", t("update.pill_restart"), "primary", true, th).on_click(() => act("restart")),
      skip: () => btn("upd-skip", t("update.skip_delay"), "secondary", true, th).on_click(() => act("skip")),
      page: () => btn("upd-page", t("update.open_page"), "primary", true, th).on_click(() => act("page")),
    }[u.next];
    out.push(div().px(24).pt(18).pb(4).child(sectionLabel(title, p)));
    out.push(
      col()
        .px(24)
        .py(12)
        .gap(8)
        .border_b_1()
        .border_color(p.line)
        .child(
          row()
            .gap(10)
            .child(ico("download", 14, p.fg3))
            .child(div().flex_none().text_size(13).text_color(p.fg).child(u.version))
            .child(cut(u.status, div().flex_1().text_size(12).text_color(p.fg3))),
        )
        .child(
          row()
            .gap(6)
            .flex_wrap()
            .child(
              btn("upd-check", u.checking ? t("update.checking") : t("update.check_now"), "secondary", true, th)
                .when(u.busy, (d) => d.opacity(0.6))
                .on_click(() => {
                  if (!u.busy) act("check");
                }),
            )
            .when(!!next, (d) => d.child(next()))
            .child(btn("upd-notes", t("whats_new.open"), "ghost", true, th).on_click(() => act("notes"))),
        ),
    );
  }
  const choice = (key, items, pick) => {
    const label = t(key);
    if (show(label) || show(title)) out.push(srow(label, segs(items, th, pick), p));
  };
  choice("update.mode", u.modes, (it) => act("mode", { v: it.id }));
  choice("update.channel", u.channels, (it) => act("channel", { v: it.id }));
  choice(
    "update.delay",
    u.delays.map((d) => ({ ...d, id: `upd-delay-${d.id}`, d: Number(d.id) })),
    (it) => act("delay", { d: it.d }),
  );
  return out;
}

/** The setup guide, the background core and the rest of General. */
function extras(ctx, e) {
  const { view, th, p, show } = ctx;
  if (!e) return [];
  const act = (op, args) => view.act("set.extras", { op, ...args });
  const out = [];
  const add = (key, control, hint) => {
    const label = t(key);
    if (show(label)) out.push(srow(label, control, p, hint));
  };
  // Setup guide: the first steps, done or not, with progress.
  if (show(t("guide.title"))) {
    out.push(
      col()
        .mx(24)
        .mt(16)
        .mb(4)
        .p(14)
        .gap(6)
        .rounded(10)
        .bg(p.bg_sunk)
        .child(
          row()
            .gap(8)
            .child(div().flex_1().min_w_0().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("guide.title")))
            .child(tag(e.guide.progress, e.guide.complete ? "ok" : "neutral", p)),
        )
        .children(
          e.guide.steps.map((s) =>
            row()
              .gap(8)
              .child(ico(s.ok ? "circle-check" : "circle", 13, s.ok ? p.st_done : p.fg4))
              .child(div().flex_1().min_w_0().text_size(12).text_color(s.ok ? p.fg3 : p.fg).whitespace_normal().child(s.label)),
          ),
        ),
    );
  }
  add("settings.keep_running", toggle("sw-keep-running", e.keep_running, th, () => act("keep_running")));
  add(
    "settings.background_sessions",
    row()
      .gap(8)
      .child(div().text_size(12).text_color(p.fg3).whitespace_nowrap().child(e.background))
      .child(btn("stop-agents", t("settings.stop_agents"), "danger", true, th).when(!e.agents_running, (d) => d.opacity(0.5)).on_click(() => act("stop_agents"))),
  );
  add("settings.resume_agents", toggle("sw-resume-agents", e.resume, th, () => act("resume")));
  add("settings.terminal_history", toggle("sw-terminal-history", e.history, th, () => act("history")), t("settings.terminal_history_hint"));
  add(
    "settings.keep_awake",
    segs(
      ["on", "agent", "off"].map((v) => ({ id: `awake.${v}`, label: t(`awake.${v}`), on: e.awake === v, v })),
      th,
      (it) => act("awake", { v: it.v }),
    ),
  );
  add("settings.coordinators_approve", toggle("sw-coord", e.coordinators, th, () => act("coordinators")));
  add("settings.cli_path", cli(e.cli, th, act));
  add(
    "settings.window_title",
    row()
      .gap(6)
      .child(textField(view, "general-title", { value: e.title, placeholder: "{workspace} \u00b7 {branch}", onEnter: (text) => act("save_title", { text }) }, 220))
      .child(btn("title-save", t("common.save"), "secondary", true, th).on_click(() => act("save_title", { text: fieldText(view, "general-title") }))),
  );
  add("settings.doctor", btn("doctor-run", e.doctor_running ? t("doctor_ui.running") : t("doctor_ui.run"), "secondary", true, th).on_click(() => act("doctor")));
  if (show(t("settings.doctor"))) {
    for (const c of e.doctor) {
      out.push(
        row()
          .px(24)
          .py(6)
          .items_start()
          .gap(10)
          .child(div().w(56).flex_none().child(tag(c.label, c.tone, p)))
          .child(
            col()
              .flex_1()
              .min_w_0()
              .gap(2)
              .child(div().text_size(12).line_height("18px").text_color(p.fg).whitespace_normal().child(c.message))
              .when(!!c.fix, (d) => d.child(div().text_size(11).line_height("16px").text_color(p.fg3).whitespace_normal().child(c.fix))),
          ),
      );
    }
  }
  return out;
}

/** The `cosmo` command on PATH: where it stands, and Register. */
function cli(c, th, act) {
  const p = th.colors;
  switch (c.state) {
    case "registered":
      return row()
        .gap(8)
        .child(tag(t("cli.registered"), "ok", p))
        .child(div().max_w(220).flex().child(cut(c.path, div().text_size(11).text_color(p.fg3))));
    case "blocked":
      return div().max_w(300).text_size(12).line_height("18px").text_color(p.st_err).whitespace_normal().child(c.text);
    case "not_registered":
      return btn("cli-register", t("cli.register"), "secondary", true, th).on_click(() => act("register_cli"));
    case "none":
      return div().text_size(12).text_color(p.fg3).child(t("cli.none"));
    default:
      return div().text_size(12).text_color(p.fg3).child(t("cli.checking"));
  }
}

