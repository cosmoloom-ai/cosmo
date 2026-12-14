// Settings › Agents: the default agent, then how Cosmo reaches each agent
// (subscription or API key, sign-in status with Sign in / device code /
// Sign out in Cosmo's own terminal, the state-reporting integration, the
// command, extra models, environment, where the model list comes from),
// then Accounts (saved accounts per provider, automatic switching).
//
// Topic `set.agents` ({ show_all, total, providers, accounts }); actions
// `set.agents` and `set.accounts`. The default agent picker is a Rust view
// (`set_view`), the fields are Rust inputs (an API key never enters the
// script).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { SEMIBOLD, agentGlyph, btn, btnIcon, col, cut, fieldText, hit, ico, iconButton, labeled, row, segs, tag, textField, toggle } from "../lib/kit.js";
import { matches, srow } from "../lib/forms.js";

/** Words a provider's block is also found by. */
const BLOCK_WORDS = ["settings.api_key", "settings.subscription", "settings.command", "settings.extra_models", "settings.agent_env", "login.row", "login.sign_in", "login.sign_out"];

export function render(ctx) {
  const { view, th, p, q, show } = ctx;
  const a = view.state("set.agents");
  if (!a) return div();
  const act = (op, args) => view.act("set.agents", { op, ...args });
  const all = !q.trim() || matches(ctx.title, q) || BLOCK_WORDS.some((k) => matches(t(k), q));
  const out = [];
  if (show(t("settings.default_agent"))) {
    out.push(srow(t("settings.default_agent"), div().w(280).child(Native.new("default-agent-view", { kind: "set_view", view: "default_agent" })), p));
  }
  const showAll = t("settings.show_all_agents", { n: a.total });
  if (show(showAll)) out.push(srow(showAll, toggle("sw-all-agents", a.show_all, th, () => act("show_all")), p));
  for (const pr of a.providers) {
    if (all || matches(pr.label, q)) out.push(provider(view, pr, th, act));
  }
  if (a.accounts) out.push(...accounts(ctx, a.accounts));
  return col().children(out);
}

/** One agent: how Cosmo reaches it. */
function provider(view, pr, th, act) {
  const p = th.colors;
  const id = pr.id;
  // Save: the command, models, environment and a new key as typed (Ollama:
  // its port and default model, or the model clicked in the list).
  const text = (name) => fieldText(view, `prov-${id}-${name}`);
  const save = (model) =>
    act(
      "save",
      id === "ollama"
        ? { agent: id, local_model: model ?? text("local-model"), local_port: text("local-port") }
        : { agent: id, key: text("key"), command: text("command"), models: text("models"), env: text("env") },
    );
  const status = { yes: tag(t("settings.cli_found"), "ok", p), no: tag(t("settings.cli_missing"), "neutral", p) }[pr.installed] ?? tag(t("settings.cli_checking"), "neutral", p);
  const head = row()
    .gap(10)
    .child(agentGlyph(id, 18, `prov-${id}`))
    .child(div().flex_none().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(pr.label))
    .child(status)
    .child(div().flex_1())
    .when(pr.key_env, (d) =>
      d.child(
        segs(
          [
            { id: `auth-sub-${id}`, label: t("settings.subscription"), on: !pr.api_key, key: false },
            { id: `auth-key-${id}`, label: t("settings.api_key"), on: pr.api_key, key: true },
          ],
          th,
          (it) => act("auth", { agent: id, key: it.key }),
        ),
      ),
    );
  let box = col().px(24).py(16).gap(12).border_b_1().border_color(p.line).child(head);
  if (pr.install_tip) {
    box = box.child(row().gap(8).items_start().child(div().pt(2).child(ico("download", 12, p.fg3))).child(div().flex_1().min_w_0().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(pr.install_tip)));
  }
  if (pr.sign_in) box = box.child(signIn(id, pr.sign_in, th, act));
  if (pr.integration) box = box.child(integration(id, pr.integration, th, act));
  if (pr.api_key && pr.key_env && pr.fields) {
    box = box.child(
      row()
        .gap(8)
        .child(textField(view, `prov-${id}-key`, { value: "", rev: pr.rev, masked: true, placeholder: t("settings.key_placeholder"), onEnter: () => save() }))
        .when(pr.has_key, (d) => d.child(tag(t("settings.key_stored"), "ok", p)).child(iconButton(`forget-${id}`, "trash", t("settings.forget_key"), 28, 14, p, () => act("forget", { agent: id })))),
    );
    if (pr.key_hint) box = box.child(div().text_size(11).line_height("16px").text_color(p.fg3).whitespace_normal().child(pr.key_hint));
  }
  if (id === "ollama") {
    box = box.child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(t("settings.ollama_hint")));
    if (pr.fields) {
      box = box.child(labeled(t("settings.ollama_port"), textField(view, "prov-ollama-local-port", { value: pr.local_port, rev: pr.rev, placeholder: "11434", onEnter: () => save() }), p));
      box = box.child(
        row()
          .gap(12)
          .items_end()
          .child(
            div()
              .flex_1()
              .min_w_0()
              .child(labeled(t("settings.ollama_model"), textField(view, "prov-ollama-local-model", { value: pr.local_model, rev: pr.rev, placeholder: t("settings.ollama_auto"), onEnter: () => save() }), p)),
          )
          .child(btn("save-prov-ollama", t("common.save"), "secondary", false, th).on_click(() => save())),
      );
      if (pr.local_tags.length) {
        box = box.child(
          row()
            .flex_wrap()
            .gap(6)
            .children(pr.local_tags.map((name, i) => btn(`ollama-tag-${i}`, name, name === pr.local_model ? "primary" : "secondary", true, th).on_click(() => save(name)))),
        );
      }
    }
  } else if (pr.fields) {
    box = box.child(
      row()
        .gap(12)
        .items_end()
        .child(div().w(160).flex_none().child(labeled(t("settings.command"), textField(view, `prov-${id}-command`, { value: pr.command, rev: pr.rev, onEnter: () => save() }), p)))
        .child(div().flex_1().min_w_0().child(labeled(t("settings.extra_models"), textField(view, `prov-${id}-models`, { value: pr.models, rev: pr.rev, onEnter: () => save() }), p)))
        .child(btn(`save-prov-${id}`, t("common.save"), "secondary", false, th).on_click(() => save())),
    );
    box = box.child(labeled(t("settings.agent_env"), textField(view, `prov-${id}-env`, { value: pr.env, rev: pr.rev, placeholder: "KEY=VALUE; OTHER=VALUE", onEnter: () => save() }), p));
  }
  if (pr.listing) {
    const l = pr.listing;
    box = box.child(
      row()
        .gap(8)
        .text_size(12)
        .child(div().flex_none().text_color(p.fg3).child(l.text))
        .when(id !== "ollama", (d) => d.child(cut(l.names, div().text_color(p.fg4))))
        .when(l.refresh, (d) => d.child(div().when(l.busy, (b) => b.opacity(0.5)).child(iconButton(`models-${id}`, "refresh-cw", t("models.refresh"), 24, 13, p, () => act("models", { agent: id }))))),
    );
  }
  return box;
}

/** Sign-in: the status (read without a session) and the buttons. */
function signIn(id, s, th, act) {
  const p = th.colors;
  return row()
    .gap(8)
    .text_size(12)
    .child(ico("log-in", 12, p.fg3))
    .child(div().flex_none().text_color(p.fg2).child(t("login.row")))
    .child(hit(`auth-status-${id}`).flex_shrink(1).min_w_0().child(tag(s.text, s.tone, p).max_w("100%").overflow_hidden()))
    .child(div().flex_1())
    .child(div().when(s.checking, (d) => d.opacity(0.5)).child(iconButton(`auth-check-${id}`, "refresh-cw", t("login.check_again"), 24, 13, p, () => act("check", { agent: id }))))
    .when(s.login, (d) => d.child(btnIcon(`auth-login-${id}`, "log-in", t("login.sign_in"), s.login_primary ? "primary" : "secondary", true, th).on_click(() => act("login", { agent: id, action: "login" }))))
    .when(s.device, (d) => d.child(btn(`auth-device-${id}`, t("login.device"), "ghost", true, th).on_click(() => act("login", { agent: id, action: "device" }))))
    .when(s.logout, (d) => d.child(btnIcon(`auth-logout-${id}`, "log-out", t("login.sign_out"), "ghost", true, th).on_click(() => act("login", { agent: id, action: "logout" }))));
}

/** The hook or plugin that reports the agent's state to its terminal. */
function integration(id, g, th, act) {
  const p = th.colors;
  return row()
    .gap(8)
    .text_size(12)
    .child(ico("plug", 12, p.fg3))
    .child(div().flex_none().text_color(p.fg2).child(t("integ.title")))
    .child(tag(g.label, g.tone, p))
    .child(cut(g.what, div().text_color(p.fg3)))
    .when(!!g.install, (d) => d.child(btn(`integ-install-${id}`, g.install, "secondary", true, th).on_click(() => act("integration", { agent: id, install: true }))))
    .when(g.uninstall, (d) => d.child(btn(`integ-remove-${id}`, t("integ.uninstall"), "ghost", true, th).on_click(() => act("integration", { agent: id, install: false }))));
}

/** Settings › Agents › Accounts. */
function accounts(ctx, a) {
  const { view, th, p, q } = ctx;
  const words = [t("accounts.section"), t("accounts.auto_switch"), "claude codex antigravity account", ctx.title];
  if (q.trim() && !words.some((w) => matches(w, q))) return [];
  const act = (op, args) => view.act("set.accounts", { op, ...args });
  const out = [
    col()
      .px(24)
      .pt(18)
      .pb(10)
      .gap(4)
      .border_b_1()
      .border_color(p.line)
      .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("accounts.section")))
      .child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(t("accounts.section_detail"))),
  ];
  for (const pr of a.providers) {
    out.push(
      col()
        .px(24)
        .py(14)
        .gap(6)
        .border_b_1()
        .border_color(p.line)
        .child(
          row()
            .gap(10)
            .pb(4)
            .child(agentGlyph(pr.agent, 18, `acct-${pr.key}`))
            .child(div().flex_1().min_w_0().truncate().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(pr.title))
            .child(btnIcon(`acct-add-${pr.key}`, "plus", t("accounts.add"), "secondary", true, th).on_click(() => act("add", { provider: pr.key }))),
        )
        .children(pr.lanes.map((l) => lane(pr.key, l, th, act))),
    );
  }
  const control = a.confirm_auto
    ? row()
        .gap(8)
        .child(btn("acct-auto-cancel", t("common.cancel"), "secondary", true, th).on_click(() => act("auto_cancel")))
        .child(btn("acct-auto-yes", t("accounts.turn_on"), "primary", true, th).on_click(() => act("auto_yes")))
    : toggle("sw-acct-auto", a.auto, th, () => act("auto"));
  out.push(srow(t("accounts.auto_switch"), control, p, t("accounts.auto_switch_detail")));
  return out;
}

/** System default or a saved account: Use, sign in or out, Remove. */
function lane(key, l, th, act) {
  const p = th.colors;
  const ix = l.ix;
  let r = row()
    .h(40)
    .px(12)
    .gap(10)
    .rounded(8)
    .when(l.active, (d) => d.bg(p.active))
    .child(ico(l.account ? "user-round" : "circle-user", 14, p.fg3))
    .child(div().flex_shrink(1).min_w(40).max_w(300).truncate().text_size(13).text_color(p.fg).child(l.label));
  if (l.folder) r = r.child(cut(l.folder, div().font_family(th.fonts.mono).text_size(11).text_color(p.fg3)));
  else r = r.child(div().flex_1()).when(!!l.status, (d) => d.child(tag(l.status, l.status_tone, p)));
  if (l.cooling) r = r.child(tag(l.cooling, "err", p));
  r = r.child(l.active ? tag(t("accounts.active"), "accent", p) : btn(`acct-use-${key}-${ix}`, t("accounts.use"), "secondary", true, th).on_click(() => act("use", { provider: key, id: l.id })));
  if (l.account) {
    r = r.child(iconButton(`acct-login-${ix}`, "log-in", t("accounts.sign_in"), 26, 13, p, () => act("sign_in", { id: l.id })));
    if (l.signed_in) r = r.child(iconButton(`acct-logout-${ix}`, "log-out", t("login.sign_out"), 26, 13, p, () => act("sign_out", { id: l.id })));
    r = r.child(
      l.removing
        ? btn(`acct-rm-yes-${ix}`, t("accounts.remove_confirm"), "danger", true, th).on_click(() => act("remove", { id: l.id }))
        : iconButton(`acct-rm-${ix}`, "trash", t("accounts.remove"), 26, 13, p, () => act("ask_remove", { id: l.id })),
    );
  }
  return r;
}
