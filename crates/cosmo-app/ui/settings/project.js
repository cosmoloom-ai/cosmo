// Settings › Project: the open workspace's environment variables (add one,
// paste a `.env` block, import a file) and secrets (kept on this device in
// the keychain, or read from 1Password or AWS; checked on demand), and the
// setup command found in another tool's config, saved in one click.
//
// Topic `set.project`; action `set.project`. Values typed here stay in
// Rust fields (a secret never enters the script).

import { div } from "gpui-kit";
import { t } from "cosmo";
import { SEMIBOLD, btn, code, col, cut, fieldText, iconButton, row, segs, tag, textField } from "../lib/kit.js";
import { intro, section } from "../lib/forms.js";

export function render(ctx) {
  const { view, th, p } = ctx;
  const s = view.state("set.project");
  if (!s) return div();
  if (!s.workspace) return intro(t("project_env.no_workspace"), p);
  const act = (op, args) => view.act("set.project", { op, ...args });
  const mono = (text, color) => cut(text, div().font_family(th.fonts.mono).text_size(12).text_color(color));
  const addVar = () => act("add_var", { key: fieldText(view, "env-key"), value: fieldText(view, "env-value") });
  const addSecret = () => act("add_secret", { name: fieldText(view, "secret-name"), value: fieldText(view, "secret-value") });
  const line = () => row().h(36).flex_none().px(24).gap(10).border_b_1().border_color(p.line);

  const vars = s.vars.map((v, i) =>
    line()
      .child(div().w(200).flex_none().flex().child(mono(v.key, p.fg)))
      .child(mono(v.value, p.fg2))
      .child(iconButton(`var-del-${i}`, "trash", t("common.remove"), 24, 12, p, () => act("del_var", { key: v.key }))),
  );
  const secrets = s.secrets.map((x, i) => {
    const st = x.status;
    const status = !st
      ? null
      : st.ok
        ? tag(t("project_env.ready"), "ok", p)
        : row()
            .gap(6)
            .flex_shrink(1)
            .min_w_0()
            .max_w(240)
            .child(tag(t("project_env.failed"), "err", p))
            .child(cut(st.error, div().text_size(11).text_color(p.fg3)));
    return line()
      .child(div().w(200).flex_none().flex().child(mono(x.name, p.fg)))
      .child(cut(x.where, div().text_size(12).text_color(p.fg3)))
      .when(!!status, (d) => d.child(status))
      .child(iconButton(`secret-del-${i}`, "trash", t("common.remove"), 24, 12, p, () => act("del_secret", { name: x.name })));
  });
  const conductor = s.conductor
    ? col()
        .mx(24)
        .my(12)
        .p(14)
        .gap(8)
        .rounded(10)
        .bg(p.accent_soft)
        .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(t("conductor.title")))
        .child(div().text_size(12).line_height("18px").text_color(p.fg2).whitespace_normal().child(t("conductor.body")))
        .child(div().flex().child(code(s.conductor, th).max_w("100%").overflow_hidden()))
        .child(row().child(btn("conductor-save", t("conductor.save"), "primary", true, th).on_click(() => act("conductor"))))
    : null;
  return col()
    .child(intro(t("project_env.intro", { name: s.workspace }), p))
    .when(!!conductor, (d) => d.child(conductor))
    .child(section(t("project_env.vars"), p, btn("env-import", t("project_env.import"), "ghost", true, th).on_click(() => act("import"))))
    .children(vars)
    .child(
      row()
        .px(24)
        .py(8)
        .gap(8)
        .child(textField(view, "env-key", { value: "", rev: s.var_rev, placeholder: t("project_env.key_placeholder"), onEnter: () => addVar() }, 200))
        .child(textField(view, "env-value", { value: "", rev: s.var_rev, placeholder: t("project_env.value_placeholder"), onEnter: () => addVar() }))
        .child(btn("env-add", t("project_env.add_var"), "secondary", true, th).on_click(() => addVar())),
    )
    .child(section(t("project_env.secrets"), p, btn("env-check", s.checking ? t("project_env.checking") : t("project_env.check"), "ghost", true, th).on_click(() => act("check"))))
    .children(secrets)
    .child(
      row()
        .px(24)
        .pt(8)
        .child(
          segs(
            s.sources.map((x) => ({ id: `src-${x.id}`, label: x.label, on: s.source === x.id, v: x.id })),
            th,
            (it) => act("source", { v: it.v }),
          ),
        ),
    )
    .child(
      row()
        .px(24)
        .py(8)
        .gap(8)
        .child(textField(view, "secret-name", { value: "", rev: s.secret_rev, placeholder: t("project_env.secret_name"), onEnter: () => addSecret() }, 200))
        .child(textField(view, "secret-value", { value: "", rev: s.secret_rev, masked: s.source === "value", placeholder: s.source === "value" ? t("project_env.value_placeholder") : s.hint, onEnter: () => addSecret() }))
        .child(btn("secret-add", t("project_env.add_secret"), "secondary", true, th).on_click(() => addSecret())),
    )
    // Where a typed value goes (the other sources' hint is the field's placeholder).
    .when(s.source === "value", (d) => d.child(div().px(24).pb(16).text_size(11).text_color(p.fg4).child(s.hint)));
}
