// First-run onboarding: where agents open (Chat or Terminal), the default
// agent (the agent picker, its own surface placed with `task_view`), the
// look, the notifications, Cosmo's skills for the agents, and a first
// folder. Every step is saved as it is chosen; Skip (asked once) ends it.
// The language switcher sits in the corner. Escape asks to skip.
//
// Props: see `overlays/onboarding.rs` (`Props`). Callbacks: do({ op, ... }).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, QUICK, SEMIBOLD, btn, btnIcon, col, enter, fade, hit, ico, modal, modalFooter, probe, row, seg, segmented, shield, tag, toggle, withTip } from "../lib/kit.js";
import { logo } from "../lib/shell.js";
import { focusPoint, view } from "../lib/tasks.js";

export default class Onboarding extends Surface {
  do(op, args) {
    this.emit("do", { op, ...(args ?? {}) });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    if (!s.kind) return div();

    const langs = segmented(p).children(s.langs.map((l) => seg(`ob-lang-${l.code}`, l.name, l.on, th).on_click(() => this.do("lang", { code: l.code }))));
    const dots = row()
      .gap(6)
      .children(
        Array.from({ length: s.total }, (_, i) =>
          div()
            .id(`ob-dot-${i}`)
            .w(i === s.step ? 18 : 6)
            .h(6)
            .rounded_full()
            .bg(i <= s.step ? p.accent : p.line_strong)
            .transition("width", { duration: BASE }),
        ),
      );
    const last = s.step + 1 === s.total;
    const left = row()
      .gap(8)
      .child(dots)
      .when(!last, (d) => d.child(btn("ob-skip", t("onboarding.skip"), "ghost", false, th).on_click(() => this.do("skip"))));
    const right = row()
      .gap(8)
      .when(s.step > 0, (d) => d.child(btn("ob-back", t("onboarding.back"), "ghost", false, th).on_click(() => this.do("back"))))
      .child(
        last
          ? btn("ob-finish", t("onboarding.finish"), "secondary", false, th).on_click(() => this.do("finish"))
          : btn("ob-next", t("onboarding.next"), "primary", false, th).on_click(() => this.do("next")),
      );

    const card = probe(modal(th).id("onboarding"), "onboarding")
      .w(640)
      // One height for every step (a subtitle of two lines included), so
      // the buttons stay put.
      .h(452)
      // Escape asks to skip (on the last step it finishes).
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.do(last ? "finish" : "skip");
      })
      .child(focusPoint("onboarding"))
      .child(row().px(24).pt(20).gap(12).child(logo(22, p)).child(div().flex_1().min_w_0().truncate().text_size(12).text_color(p.fg3).child(s.counter)).child(langs))
      .child(
        col()
          .px(24)
          .pt(18)
          .pb(8)
          .gap(4)
          .child(div().text_size(20).font_weight(SEMIBOLD).text_color(p.fg).child(s.title))
          .child(div().text_size(13).text_color(p.fg3).whitespace_normal().child(s.subtitle)),
      )
      // Each step slides in.
      .child(div().id("onboarding-body").px(24).py(16).flex_1().min_h_0().child(enter(this, cx, this.body(s, th), `ob-step-${s.kind}`, 12, 0, BASE)))
      .child(modalFooter(left, right, p));

    return div()
      .size_full()
      .relative()
      .child(Native.new("onboarding-cover", { kind: "cover" }))
      // Nothing under the flow takes the mouse.
      .child(shield("onboarding-shield"))
      .child(fade(this, cx, probe(div().id("onboarding-scrim").absolute().inset_0().bg(p.scrim), "onboarding-scrim"), "ob-scrim-in", QUICK))
      // The card is the column's item (a wrapper without a width would
      // measure its text at the narrowest width).
      .child(col().absolute().inset_0().items_center().child(enter(this, cx, card.mt(90), "ob-in", 0, 8, QUICK * 2)));
  }

  /** A big choice (Chat / Terminal, the themes). */
  choice(id, icon, title, body, on, th, onClick) {
    const p = th.colors;
    return hit(id)
      .flex_1()
      .min_w_0()
      .p(16)
      .gap(8)
      .flex()
      .flex_col()
      .rounded(10)
      .border_1()
      .border_color(on ? p.accent : p.line_strong)
      .bg(on ? p.accent_soft : p.bg_sunk)
      .cursor_pointer()
      .hover((d) => d.border_color(p.accent))
      .child(
        row()
          .gap(8)
          .child(ico(icon, 16, on ? p.accent_text : p.fg2))
          .child(div().min_w_0().truncate().text_size(14).font_weight(SEMIBOLD).text_color(p.fg).child(title))
          .child(div().flex_1())
          .when(on, (d) => d.child(ico("circle-check", 14, p.accent_text))),
      )
      .when(!!body, (d) => d.child(div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(body)))
      .on_click(onClick);
  }

  line(label, control, p) {
    return row().h(48).gap(16).border_b_1().border_color(p.line).child(div().flex_1().min_w_0().text_size(13).text_color(p.fg).child(label)).child(control);
  }

  hint(text, p) {
    return div().text_size(12).line_height("18px").text_color(p.fg3).whitespace_normal().child(text);
  }

  body(s, th) {
    const p = th.colors;
    switch (s.kind) {
      case "surface":
        return row()
          .gap(12)
          .items_start()
          .child(this.choice("ob-chat", "message-square", t("session.chat"), t("onboarding.chat_body"), s.chat, th, () => this.do("view", { chat: true })))
          .child(this.choice("ob-terminal", "square-terminal", t("session.terminal"), t("onboarding.terminal_body"), !s.chat, th, () => this.do("view", { chat: false })));
      case "agent":
        return col()
          .gap(10)
          .child(this.line(t("settings.default_agent"), div().w(360).h(32).flex_none().child(view("onboarding-agent")), p))
          .child(this.hint(t("onboarding.agent_hint"), p));
      case "theme":
        return row()
          .gap(12)
          .items_start()
          .children(
            [
              ["light", "ob-light", "sun", "settings.light"],
              ["dark", "ob-dark", "moon", "settings.dark"],
              ["system", "ob-system", "monitor", "settings.system"],
            ].map(([v, id, icon, key]) => this.choice(id, icon, t(key), "", s.theme === v, th, () => this.do("theme", { v }))),
          );
      case "notify":
        return col()
          .child(this.line(t("onboarding.notify_toasts"), toggle("ob-notify", s.notify, th).on_click(() => this.do("switch", { which: "notify" })), p))
          .child(this.line(t("onboarding.notify_sounds"), toggle("ob-sound", s.sound, th).on_click(() => this.do("switch", { which: "sound" })), p))
          .child(this.line(t("onboarding.notify_needs_you"), toggle("ob-needs", s.needs, th).on_click(() => this.do("switch", { which: "needs" })), p))
          .child(this.line(t("onboarding.notify_finished"), toggle("ob-finished", s.finished, th).on_click(() => this.do("switch", { which: "finished" })), p));
      case "skills":
        return col()
          .gap(12)
          .child(this.hint(t("onboarding.skills_where"), p))
          .child(
            row()
              .gap(10)
              .child(btnIcon("ob-skills", "sparkles", t("onboarding.skills_install"), "primary", false, th).when(s.installing, (d) => d.opacity(0.6)).on_click(() => this.do("skills")))
              .child(withTip(tag(s.skills, s.skills_tone, p).flex_shrink(1).min_w_0().overflow_hidden(), s.skills)),
          );
      default:
        return col()
          .gap(12)
          .items_start()
          .child(btnIcon("ob-open", "folder-open", t("welcome.open"), "primary", false, th).on_click(() => this.do("open")))
          .child(this.hint(t("onboarding.folder_hint"), p));
    }
  }
}
