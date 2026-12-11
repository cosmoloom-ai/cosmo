// Settings › Appearance: light, dark or the system's; the language; reduced
// motion, the pet, the window blur and the status bar; and the colours —
// the accent and a named theme for each mode (the only part of the UI a
// user changes; `[theme.custom]` in the config file overrides single
// colours, as the hint at the bottom says). A choice fades the palette.
//
// Topic `set.appearance`; action `set.appearance`.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { MEDIUM, col, hit, row, segs, toggle } from "../lib/kit.js";
import { intro, matches, srow, swatch } from "../lib/forms.js";

/** "language" is also found by the word in other languages. */
const LANGUAGE_WORDS = "language langue idioma sprache dil";

export function render(ctx) {
  const { view, th, p, q, show } = ctx;
  const a = view.state("set.appearance");
  if (!a) return div();
  const act = (op, args) => view.act("set.appearance", { op, ...args });
  const rows = [];
  const add = (key, control, extra) => {
    const label = t(key);
    if (show(label) || (extra && q.trim() && matches(extra, q))) rows.push(srow(label, control, p));
  };
  add(
    "settings.theme",
    segs(
      [
        ["light", "settings.light", "sun"],
        ["dark", "settings.dark", "moon"],
        ["system", "settings.system", "monitor"],
      ].map(([pref, key, icon]) => ({ id: key, label: t(key), icon, on: a.theme === pref, pref })),
      th,
      (it) => act("theme", { pref: it.pref }),
    ),
  );
  add(
    "settings.language",
    segs(
      a.langs.map((l) => ({ id: `lang-${l.code}`, label: l.name, on: a.locale === l.code, code: l.code })),
      th,
      (it) => act("locale", { code: it.code }),
    ),
    LANGUAGE_WORDS,
  );
  add("settings.reduce_motion", toggle("sw-reduce-motion", a.reduce_motion, th, () => act("reduce_motion")));
  add("settings.pet", toggle("sw-pet", a.pet, th, () => act("pet")));
  add("settings.window_blur", toggle("sw-window-blur", a.blur, th, () => act("blur")));
  add("settings.status_bar", toggle("sw-status-bar", a.status_bar, th, () => act("status_bar")));
  add(
    "settings.accent",
    row()
      .gap(10)
      .px(4)
      .flex_wrap()
      .children(a.accents.map((c) => swatch(`accent-${c.id}`, c.color, c.on, th, () => act("accent", { value: c.value })))),
  );
  add("settings.dark_theme", chips(a.dark_themes, true, th, act));
  add("settings.light_theme", chips(a.light_themes, false, th, act));
  return col()
    .children(rows)
    .when(!q.trim() || matches(ctx.title, q), (d) => d.child(intro(t("settings.custom_colors_hint"), p)));
}

/** The named themes of one mode as chips (Cosmo's own first). */
function chips(list, dark, th, act) {
  const p = th.colors;
  return row()
    .flex_wrap()
    .justify_end()
    .max_w(380)
    .gap(4)
    .children(
      list.map((n) =>
        hit(`th-${dark}-${n.id}`)
          .h(24)
          .px(8)
          .flex()
          .flex_row()
          .items_center()
          .rounded(6)
          .text_size(12)
          .font_weight(MEDIUM)
          .whitespace_nowrap()
          .flex_none()
          .cursor_pointer()
          .border_1()
          .border_color(n.on ? p.accent_soft : p.line)
          .when(n.on, (d) => d.bg(p.accent_soft).text_color(p.accent_text))
          .when(!n.on, (d) => d.text_color(p.fg2).hover((h) => h.bg(p.hover)))
          .on_click(() => act("named", { dark, name: n.name }))
          // A scheme's name as a name ("midnight" -> "Midnight").
          .child(n.name ? n.label.charAt(0).toUpperCase() + n.label.slice(1) : n.label),
      ),
    );
}
