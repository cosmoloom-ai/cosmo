// The sign-in panel: an agent's own sign-in (or sign-out) running in a
// terminal inside Cosmo. The link it prints gets Open in browser and Copy,
// a device code gets Copy code, an agent that signs in inside its own UI
// gets a button that types its slash command; the status is read again
// when the command ends or the panel closes.
//
// Props: { title, agent, hint, slash, url, code, copied, error, terminal,
// running, busy, status: [text, tone], ended_error }.
// Callbacks: close, type, open_url, copy_url, copy_code, recheck.
// The terminal is a native (`login_terminal`): it paints itself and owns
// the keyboard (it has it from the moment the panel opens).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { SEMIBOLD, SLOW, btn, btnIcon, col, enter, hit, ico, modal, modalFooter, row, tag } from "../lib/kit.js";
import { modalHeader } from "../lib/shell.js";
import { busy, cut, glyph, tipButton } from "../lib/forms.js";

export default class Login extends Surface {
  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const s = this.props();
    const close = tipButton("login-close", "x", t("common.close"), 28, 14, p, () => this.emit("close"));
    const hint = row()
      .px(20)
      .py(10)
      .gap(10)
      .child(ico("info", 14, p.fg3))
      .child(div().flex_1().min_w_0().text_size(12).line_height("17px").text_color(p.fg2).whitespace_normal().child(s.hint ?? ""))
      .when(!!s.slash, (d) => d.child(btnIcon("login-type", "keyboard", t("login.type", { command: s.slash ?? "" }), "secondary", true, th).on_click(() => this.emit("type"))));
    // The link to open and the code to enter.
    const link = s.url
      ? row()
          .gap(8)
          .child(ico("link", 13, p.fg3))
          .child(cut(s.url, div().font_family(th.fonts.mono).text_size(12).text_color(p.fg2)))
          .child(btnIcon("login-open-url", "external-link", t("login.open_browser"), "primary", true, th).on_click(() => this.emit("open_url")))
          .child(tipButton("login-copy-url", s.copied === "url" ? "check" : "copy", t("login.copy_link"), 24, 13, p, () => this.emit("copy_url")))
      : null;
    const code = s.code
      ? row()
          .gap(8)
          .child(ico("key-round", 13, p.fg3))
          .child(div().text_size(12).text_color(p.fg3).child(t("login.code")))
          .child(hit("login-code").font_family(th.fonts.mono).text_size(16).font_weight(SEMIBOLD).text_color(p.fg).child(s.code))
          .child(div().flex_1())
          .child(
            btnIcon("login-copy-code", s.copied === "code" ? "check" : "copy", s.copied === "code" ? t("login.copied") : t("login.copy_code"), "secondary", true, th).on_click(() =>
              this.emit("copy_code"),
            ),
          )
      : null;
    const found =
      link || code
        ? col()
            .mx(20)
            .mb(10)
            .p(10)
            .gap(8)
            .rounded(8)
            .bg(p.bg_sunk)
            .when(!!link, (d) => d.child(link))
            .when(!!code, (d) => d.child(code))
        : null;
    let body = null;
    if (s.error) body = div().px(20).py(16).text_size(13).line_height("19px").text_color(p.st_err).whitespace_normal().child(s.error);
    else if (s.terminal) body = div().mx(20).flex_1().min_h(240).flex().flex_col().child(Native.new("login-terminal", { kind: "login_terminal" }));
    const outcome = s.busy
      ? busy("login", s.busy)
      : row()
          .gap(8)
          .min_w_0()
          .when(!!s.status, (d) => d.child(tag(s.status[0], s.status[1], p)))
          .when(s.ended_error, (d) => d.child(div().text_size(12).text_color(p.fg3).child(t("login.ended_error"))));
    const footer = modalFooter(
      outcome,
      row()
        .gap(8)
        .when(!s.running, (d) => d.child(btnIcon("login-recheck", "refresh-cw", t("login.check_again"), "ghost", true, th).on_click(() => this.emit("recheck"))))
        .child(btn("login-done", s.running ? t("common.cancel") : t("login.done"), s.running ? "secondary" : "primary", false, th).on_click(() => this.emit("close"))),
      p,
    );
    const card = modal(th)
      .id("login-panel-card")
      .w(760)
      .h(560)
      .child(modalHeader(s.title ?? "", glyph("login", s.agent, 18), [], close, p))
      .child(hint)
      .when(!!found, (d) => d.child(found))
      .child(col().flex_1().min_h_0().pb(12).when(!!body, (d) => d.child(body)))
      .child(footer);
    return enter(this, cx, hit("login-panel").child(card), "login-in", 0, 8, SLOW);
  }
}
