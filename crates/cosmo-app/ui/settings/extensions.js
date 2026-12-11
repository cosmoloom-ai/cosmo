// Settings › Skills and Settings › Plugins: what Cosmo installs on this
// computer for every agent.
//
// Skills: where the shared copy lives and which agents read it; Install /
// Update opens a review (per location: what happens to each skill, a
// Replace switch on copies left alone) and nothing is written before Apply.
// Plugins: Cosmo's own catalog (Check for updates, Use built-in), Add from
// GitHub or a folder with a preview of everything the plugin adds and runs,
// then Update, Remove, on/off per plugin.
//
// Topics `set.skills`, `set.plugins`; actions of the same names.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { SEMIBOLD, btn, btnIcon, busy, card, code, col, cut, fieldText, ico, muted, row, sectionLabel, tag, textField, toggle, withTip } from "../lib/kit.js";
import { note } from "../lib/forms.js";

// ---- Skills -------------------------------------------------------------------

export function skills(ctx) {
  const { view, th, p } = ctx;
  const s = view.state("set.skills");
  if (!s) return div();
  const act = (op, args) => view.act("set.skills", { op, ...args });
  if (s.review) return review(s.review, th, act);
  const primary = !s.installed
    ? btnIcon("skills-install", "download", t("skills.global_install"), "primary", false, th)
    : btnIcon("skills-update", "refresh-cw", t("skills.global_update"), s.updates > 0 ? "primary" : "secondary", false, th);
  return col()
    .p(24)
    .gap(16)
    .child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("skills.settings_intro")))
    .child(
      row()
        .gap(10)
        .child(div().flex_1().min_w_0().text_size(13).text_color(s.updates > 0 ? p.st_wait_text : p.fg).whitespace_normal().child(s.status))
        .when(s.busy, (d) => d.child(busy(t("skills.planning"), p, "skills")))
        .when(s.installed, (d) => d.child(btn("skills-uninstall", t("skills.global_uninstall"), "secondary", false, th).on_click(() => act("uninstall"))))
        .child(primary.on_click(() => act("review"))),
    )
    .child(
      col()
        .child(sectionLabel(t("skills.where"), p))
        .children(
          s.folders.map((d, i) =>
            col()
              .gap(2)
              .py(6)
              .child(
                row()
                  .gap(8)
                  .child(ico(d.shared ? "folder" : "link", 13, p.fg3))
                  .child(cut(d.label, div().font_family(th.fonts.mono).text_size(12).text_color(p.fg))),
              )
              .child(div().pl(21).text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(d.agents)),
          ),
        ),
    );
}

/** Install review: every location and what happens to each skill there. */
function review(r, th, act) {
  const p = th.colors;
  const sections = r.sections.map((sec, di) =>
    col()
      .gap(2)
      .child(div().font_family(th.fonts.mono).text_size(12).font_weight(SEMIBOLD).text_color(p.fg).child(sec.root))
      .when(!!sec.agents, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(sec.agents)))
      .child(
        col()
          .pt(6)
          .children(
            sec.rows.map((op, oi) =>
              row()
                .h(30)
                .gap(10)
                .child(div().w(190).flex_none().flex().child(cut(op.skill, div().font_family(th.fonts.mono).text_size(12).text_color(p.fg))))
                .child(cut(op.action, div().text_size(12).text_color(op.left ? p.st_wait_text : p.fg2)))
                .when(op.left, (d) =>
                  d.child(
                    row()
                      .gap(6)
                      .flex_none()
                      .child(div().text_size(12).text_color(p.fg3).child(t("skills.replace")))
                      .child(withTip(toggle(`rep-${di}-${oi}`, op.on, th, () => act("replace", { path: op.path, on: !op.on })), t("skills.replace_hint"))),
                  ),
                ),
            ),
          )
          .when(!!sec.same, (d) => d.child(div().h(26).flex().items_center().text_size(12).text_color(p.fg3).child(sec.same))),
      ),
  );
  return col()
    .p(24)
    .gap(16)
    .child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("skills.review_intro")))
    .children(sections)
    .child(
      row()
        .gap(8)
        .pt(4)
        .child(div().flex_1().min_w_0().text_size(12).text_color(p.fg3).child(r.summary))
        .child(btn("skills-review-cancel", t("common.cancel"), "secondary", false, th).on_click(() => act("cancel")))
        .child(
          btnIcon("skills-review-apply", "check", t("skills.apply"), "primary", false, th)
            .when(r.pending === 0, (d) => d.opacity(0.5).cursor_default())
            .on_click(() => {
              if (r.pending > 0) act("apply");
            }),
        ),
    );
}

// ---- Plugins --------------------------------------------------------------

export function plugins(ctx) {
  const { view, th, p } = ctx;
  const s = view.state("set.plugins");
  if (!s) return div();
  const act = (op, args) => view.act("set.plugins", { op, ...args });
  if (s.preview) return preview(s.preview, th, act);
  const c = s.catalog;
  const catalog = card(th)
    .p(14)
    .gap(8)
    .child(
      row()
        .gap(8)
        .child(ico("package", 15, p.accent))
        .child(div().flex_shrink(1).min_w_0().truncate().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(t("plugins.catalog_title")))
        .child(code(c.version, th))
        .child(div().flex_1())
        .when(c.updated && !c.busy, (d) => d.child(btn("catalog-reset", t("plugins.catalog_reset"), "ghost", true, th).on_click(() => act("catalog_reset"))))
        .child(c.busy ? busy(t("plugins.catalog_checking"), p, "catalog") : btn("catalog-update", t("plugins.catalog_check"), "secondary", true, th).on_click(() => act("catalog_check"))),
    )
    .child(div().text_size(12).text_color(p.fg3).child(c.from))
    .child(row().gap(6).flex_wrap().children(c.plugins.map((n) => tag(n, "neutral", p))));
  const cards = s.plugins.map((pl, i) =>
    card(th)
      .p(14)
      .gap(8)
      .child(
        row()
          .gap(8)
          .child(ico("puzzle", 15, pl.enabled ? p.accent : p.faint))
          .child(div().flex_shrink(1).min_w_0().truncate().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(pl.name))
          .child(code(pl.version, th))
          .child(div().flex_1())
          .when(pl.github, (d) => d.child(btn(`pl-update-${i}`, t("plugins.update"), "ghost", true, th).on_click(() => act("update", { id: pl.id }))))
          .child(btn(`pl-remove-${i}`, t("common.remove"), "ghost", true, th).on_click(() => act("remove", { id: pl.id })))
          .child(toggle(`upl-${pl.id}`, pl.enabled, th, () => act("toggle", { id: pl.id }))),
      )
      .child(row().child(cut(pl.source, div().text_size(12).text_color(p.fg3))))
      .when(!!pl.description, (d) => d.child(muted(pl.description, p)))
      .child(
        row()
          .gap(6)
          .flex_wrap()
          .children(pl.skills.map((n) => tag(n, "neutral", p)))
          .when(pl.hooks > 0, (d) => d.child(count("zap", p.warn, t("plugins.hooks", { n: pl.hooks }), p)))
          .when(pl.actions > 0, (d) => d.child(count("play", p.fg3, t("plugins.actions_n", { n: pl.actions }), p)))
          .when(pl.panes > 0, (d) => d.child(count("square-terminal", p.fg3, t("plugins.panes_n", { n: pl.panes }), p))),
      )
      .children(pl.warnings.map((w) => div().text_size(12).line_height("18px").text_color(p.warn).whitespace_normal().child(w))),
  );
  return col()
    .p(24)
    .gap(12)
    .child(catalog)
    .child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(t("plugins.settings_intro")))
    .child(
      row()
        .gap(8)
        .child(textField(view, "plugins-source", { value: "", rev: s.source_rev, placeholder: t("plugins.add_placeholder"), onEnter: (source) => act("add", { source }) }))
        .child(s.busy ? busy(t("plugins.fetching"), p, "plugins") : btnIcon("add-plugin", "plus", t("plugins.add_button"), "primary", false, th).on_click(() => act("add", { source: fieldText(view, "plugins-source") }))),
    )
    .child(muted(t("plugins.add_hint"), p))
    .when(cards.length === 0, (d) => d.child(div().py(12).text_size(13).text_color(p.fg3).child(t("plugins.none_installed"))))
    .children(cards);
}

function count(icon, color, text, p) {
  return row().gap(4).child(ico(icon, 12, color)).child(div().text_size(12).text_color(p.fg3).child(text));
}

/** Install preview: what it is, where from, the skills, every command it runs. */
function preview(pr, th, act) {
  const p = th.colors;
  const group = (title, body) => col().gap(6).child(sectionLabel(title, p)).children(body);
  const skills = pr.skills.length
    ? pr.skills.map((s, i) => row().gap(8).child(code(s.name, th)).child(cut(s.description, div().text_size(12).text_color(p.fg2))))
    : [muted(t("plugins.no_skills"), p)];
  const commands = pr.commands.length
    ? pr.commands.map((c) =>
        col()
          .gap(2)
          .child(div().text_size(12).text_color(p.fg3).whitespace_normal().child(c.label))
          .child(div().font_family(th.fonts.mono).text_size(12).line_height("18px").text_color(p.fg).whitespace_normal().child(c.command)),
      )
    : [muted(t("plugins.no_commands"), p)];
  return col()
    .p(24)
    .gap(16)
    .child(div().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).whitespace_normal().child(pr.title))
    .when(!!pr.description, (d) => d.child(div().text_size(13).line_height("20px").text_color(p.fg2).whitespace_normal().child(pr.description)))
    .child(
      col()
        .gap(4)
        .children(
          pr.facts.map((f) =>
            row()
              .gap(10)
              .items_start()
              .child(div().w(100).flex_none().text_size(12).text_color(p.fg3).child(f.label))
              .child(div().flex_1().min_w_0().text_size(12).text_color(p.fg).whitespace_normal().child(f.value)),
          ),
        ),
    )
    .child(group(t("plugins.skills_added"), skills))
    .child(group(t("plugins.commands"), commands))
    .children(pr.warnings.map((w) => div().text_size(12).line_height("18px").text_color(p.warn).whitespace_normal().child(w)))
    .child(note(t("plugins.trust_warning"), p.st_wait_text, p.st_wait_soft))
    .child(
      row()
        .gap(8)
        .child(div().flex_1())
        .child(btn("plugin-preview-cancel", t("common.cancel"), "secondary", false, th).on_click(() => act("cancel")))
        .child(btnIcon("plugin-preview-install", "check", pr.action, "primary", false, th).on_click(() => act("install"))),
    );
}
