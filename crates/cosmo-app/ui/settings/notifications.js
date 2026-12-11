// Settings › Notifications: system notices and which kinds, how long a
// toast waits and where it shows, sounds (volume, a custom sound for done
// and for requests, per-agent sounds).
//
// Topic `set.notifications`; action `set.notifications`.

import { div } from "gpui-kit";
import { t } from "cosmo";
import { col, cut, iconButton, row, segs, toggle } from "../lib/kit.js";
import { intro, srow } from "../lib/forms.js";

const POSITIONS = ["top_left", "top_right", "bottom_left", "bottom_right"];

export function render(ctx) {
  const { view, th, p, q, show } = ctx;
  const n = view.state("set.notifications");
  if (!n) return div();
  const act = (op, args) => view.act("set.notifications", { op, ...args });
  const rows = [];
  const add = (label, control) => {
    if (show(label)) rows.push(srow(label, control, p));
  };
  add(t("settings.notify"), toggle("sw-notify", n.notify, th, () => act("notify")));
  add(t("notify.needs_you"), toggle("sw-n-needs", n.needs, th, () => act("needs")));
  add(t("notify.finished"), toggle("sw-n-finished", n.finished, th, () => act("finished")));
  add(t("notify.errors"), toggle("sw-n-errors", n.errors, th, () => act("errors")));
  add(
    t("notify.delay"),
    segs(
      [0, 1000, 2000, 5000].map((ms) => ({ id: `delay-${ms}`, label: ms === 0 ? t("notify.at_once") : t("notify.seconds", { n: ms / 1000 }), on: n.delay === ms, ms })),
      th,
      (it) => act("delay", { ms: it.ms }),
    ),
  );
  add(
    t("notify.position"),
    segs(
      POSITIONS.map((pos) => ({ id: `notify.${pos}`, label: t(`notify.${pos}`), on: n.position === pos, pos })),
      th,
      (it) => act("position", { pos: it.pos }),
    ),
  );
  add(t("settings.sound"), toggle("sw-sound", n.sound, th, () => act("sound")));
  add(
    t("notify.volume"),
    segs(
      [25, 50, 75, 100].map((v) => ({ id: `vol-${v}`, label: `${v}%`, on: n.volume === v, v })),
      th,
      (it) => act("volume", { v: it.v }),
    ),
  );
  for (const s of n.sounds) {
    add(
      s.label,
      row()
        .gap(6)
        .child(div().max_w(200).flex().child(cut(s.name, div().text_size(12).text_color(p.fg2))))
        .child(iconButton(`snd-test-${s.id}`, "play", t("notify.test"), 26, 13, p, () => act("test", { request: s.request })))
        .child(iconButton(`snd-pick-${s.id}`, "folder-open", t("notify.choose_sound"), 26, 13, p, () => act("pick", { request: s.request })))
        .when(s.custom, (d) => d.child(iconButton(`snd-clear-${s.id}`, "rotate-ccw", t("notify.use_built_in"), 26, 13, p, () => act("clear", { request: s.request })))),
    );
  }
  for (const a of n.agents) add(a.label, toggle(`sw-asnd-${a.id}`, a.on, th, () => act("agent", { id: a.id })));
  return col()
    .when(!q.trim(), (d) => d.child(intro(t("notify.intro"), p)))
    .children(rows);
}
