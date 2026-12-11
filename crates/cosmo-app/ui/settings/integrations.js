// Settings › Integrations: Linear, Jira (Cloud or Server / Data Center),
// GitLab (a token or the signed-in `glab`), Bitbucket, Azure DevOps and
// Gitea. Connect opens a form; Test connection verifies without saving,
// Connect verifies and keeps the token in the OS keychain; Disconnect
// forgets it.
//
// Topic `set.integrations`; action `set.integrations`. The form's fields
// are Rust inputs (a token never enters the script); the first one takes
// the keyboard when the form opens.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { SEMIBOLD, btn, busy, col, cut, ico, muted, row, segs, tag, textField } from "../lib/kit.js";
import { intro, matches, status } from "../lib/forms.js";

export function render(ctx) {
  const { view, th, p, q } = ctx;
  const s = view.state("set.integrations");
  if (!s) return div();
  const act = (op, args) => view.act("set.integrations", { op, ...args });
  const all = !q.trim() || matches(ctx.title, q);
  return col()
    .child(intro(t("int.intro"), p))
    .children(s.providers.filter((pr) => all || matches(pr.label, q)).map((pr) => provider(view, pr, th, act)));
}

function provider(view, pr, th, act) {
  const p = th.colors;
  const id = pr.id;
  let box = col()
    .px(24)
    .py(14)
    .gap(10)
    .border_b_1()
    .border_color(p.line)
    .child(
      row()
        .gap(10)
        .child(ico(pr.icon, 16, p.fg2))
        .child(div().flex_none().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).child(pr.label))
        .child(pr.connected ? tag(t("int.connected"), "ok", p) : tag(t("int.not_connected"), "neutral", p))
        .child(div().flex_1())
        .when(!pr.form && !!pr.add, (d) => d.child(btn(`int-open-${id}`, pr.add, "secondary", true, th).on_click(() => act("open", { p: id })))),
    );
  pr.conns.forEach((c, i) => {
    box = box.child(
      row()
        .gap(8)
        .pl(26)
        .child(ico("circle-check", 12, p.st_done))
        .child(cut(c.line, div().text_size(12).text_color(p.fg2)))
        .child(btn(`int-off-${id}-${i}`, t("int.disconnect"), "ghost", true, th).on_click(() => act("disconnect", { slot: c.slot }))),
    );
  });
  if (pr.form) box = box.child(form(view, id, pr.form, th, act));
  else if (pr.note) box = box.child(div().pl(26).text_size(12).text_color(p.fg3).whitespace_normal().child(pr.note));
  return box;
}

/** The connect form: its kind, its fields, the hint, the check's result. */
function form(view, id, f, th, act) {
  const p = th.colors;
  let c = col().gap(10).p(12).rounded(8).border_1().border_color(p.line).bg(p.bg_side);
  if (id === "jira") {
    c = c.child(
      row().child(segs(
        [
          { id: "jira-cloud", label: t("int.jira_cloud"), on: !f.jira_server, on_: false },
          { id: "jira-server", label: t("int.jira_server"), on: f.jira_server, on_: true },
        ],
        th,
        (it) => act("jira_server", { on: it.on_ }),
      )),
    );
  }
  if (id === "gitlab") {
    c = c.child(
      row().child(segs(
        [
          { id: "gl-token", label: t("int.gitlab_token"), on: !f.gitlab_cli, on_: false },
          { id: "gl-cli", label: t("int.gitlab_glab"), on: f.gitlab_cli, on_: true },
        ],
        th,
        (it) => act("gitlab_cli", { on: it.on_ }),
      )),
    );
  }
  for (const r of f.rows) {
    c = c.child(
      row()
        .gap(12)
        .child(div().w(150).flex_none().text_size(12).text_color(p.fg2).whitespace_normal().child(r.label))
        .child(
          textField(view, `int-${id}-${r.field}`, {
            value: "",
            rev: f.rev,
            placeholder: r.placeholder,
            masked: r.field === "token",
            // The form's first field takes the keyboard when it opens.
            autofocus: r.field === f.first,
            onChange: (text) => act("text", { field: r.field, text }),
            onEnter: () => act("connect", { p: id }),
          }),
        ),
    );
  }
  c = c.child(muted(f.hint, p));
  const o = f.outcome;
  const result = !o ? null : o.kind === "busy" ? busy(o.text, p, `int-${id}`) : o.kind === "ok" ? status("circle-check", o.text, p.st_done, p) : status("circle-alert", o.text, p.st_err, p);
  const off = !f.ready || f.busy;
  return c.child(
    row()
      .gap(8)
      .child(div().flex_1().min_w_0().when(!!result, (d) => d.child(result)))
      .child(btn(`int-cancel-${id}`, t("common.cancel"), "ghost", true, th).on_click(() => act("cancel")))
      .child(btn(`int-test-${id}`, t("int.test"), "secondary", true, th).when(off, (d) => d.opacity(0.5).cursor_default()).on_click(() => act("test", { p: id })))
      .child(btn(`int-connect-${id}`, t("int.connect"), "primary", true, th).when(off, (d) => d.opacity(0.5).cursor_default()).on_click(() => act("connect", { p: id }))),
  );
}
