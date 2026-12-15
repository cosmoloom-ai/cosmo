// The pet companion (Settings › Appearance › Pet; off by default): a small
// creature in the window's corner whose animation follows the agents of
// every open workspace — waiting when one needs you (or failed), running
// while any works, a "review" hop when one finished out of sight, still
// when idle — and that jumps under the pointer. Over its head: a terminal
// while one is in front, the agent's logo while a session is. A click
// opens the command palette. Drawn from shapes.
//
// Placed by `pet::overlay` while the setting is on. Props:
//   mood: "idle" | "running" | "waiting" | "review"
//   show: bool (false while a dialog is over the page: it draws nothing)
//   hat: null | { kind: "terminal" } | { kind: "agent", agent }
// Callbacks: click().

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { agentGlyph, col, ico, probe, row, withAlpha } from "../lib/kit.js";
import { BLACK, WHITE } from "../lib/shell.js";

/** Per animation: the loop (ms), the hop's height and the side shake (px). */
const MOTION = {
  jump: { period: 450, height: 12, shake: 0 },
  run: { period: 420, height: 5, shake: 0 },
  wait: { period: 700, height: 2, shake: 3 },
  review: { period: 1100, height: 8, shake: 0 },
  idle: { period: 2400, height: 3, shake: 0 },
};

export default class Pet extends Surface {
  setup(_cx) {
    this.hovering = false;
    /** The animation playing, its timer and where in the loop it is. */
    this.anim = null;
    this.task = null;
    this.step = 0;
  }

  /** Off screen (`Surface.park`): no timer runs. */
  dispose() {
    this.task?.cancel();
    this.task = null;
  }

  /**
   * One loop is four steps: up, down (the hop), and the shake's two sides.
   * The runtime eases between them natively; the script only flips targets.
   */
  play(anim, still, cx) {
    if (this.anim === anim && (this.task !== null) === !(still || anim === null)) return;
    this.task?.cancel();
    this.task = null;
    this.anim = anim;
    this.step = 0;
    if (still || anim === null) return;
    this.task = cx.timer.every(MOTION[anim].period / 4, (cx) => {
      this.step = (this.step + 1) % 4;
      cx.notify();
    });
  }

  render(cx) {
    const th = this.theme();
    const p = th.colors;
    const { mood = "idle", show = true, hat = null } = this.props();
    if (!show) {
      // Hidden under a dialog: no timer runs.
      this.hovering = false;
      this.play(null, true, cx);
      return div();
    }
    const anim = this.hovering ? "jump" : { running: "run", waiting: "wait", review: "review" }[mood] ?? "idle";
    // Idle, it stays still (no timer runs).
    this.play(anim, th.reduce_motion || anim === "idle", cx);
    const m = MOTION[anim];
    const quarter = m.period / 4;
    // Up during the first half of the loop, back down in the second.
    const top = this.step === 1 || this.step === 2 ? -m.height : 0;
    const left = m.shake === 0 ? 0 : this.step % 2 === 0 ? -m.shake : m.shake;

    const body_color = mood === "waiting" ? p.st_wait : mood === "review" ? p.st_done : p.accent;
    const look = mood === "running" ? 3 : 0;
    const eye = () => div().size(10).rounded_full().bg(WHITE).flex().items_center().justify_center().child(div().size(4).ml(look).rounded_full().bg(BLACK));
    const body = col()
      .w(46)
      .h(38)
      .rounded_tl(23)
      .rounded_tr(23)
      .rounded_bl(12)
      .rounded_br(12)
      .bg(body_color)
      .items_center()
      .pt(10)
      .child(row().gap(6).child(eye()).child(eye()));
    const foot = () => div().w(10).h(5).rounded_full().bg(body_color);
    const feet = row().gap(14).child(foot()).child(foot());
    const bubble = { waiting: ["!", p.st_wait], review: ["✓", p.st_done], running: ["…", p.accent] }[mood];

    const creature = col()
      .id("pet-body")
      .relative()
      .items_center()
      .top(top)
      .left(left)
      .transition("top", { duration: quarter * 2, easing: "ease-in-out" })
      .transition("left", { duration: quarter, easing: "ease-in-out" })
      .child(body)
      .child(feet)
      // What is in front: a terminal, or the session's agent.
      .when(!!hat, (d) =>
        d.child(
          div()
            .absolute()
            .top(-24)
            .left(0)
            .right(0)
            .flex()
            .justify_center()
            .child(
              probe(div().id("pet-hat"), "pet-hat")
                .size(22)
                .rounded(6)
                .bg(p.raised)
                .border_1()
                .border_color(p.line_strong)
                .flex()
                .items_center()
                .justify_center()
                .child(hat.kind === "agent" ? agentGlyph(hat.agent, 14, "pet-hat") : ico("square-terminal", 13, p.fg2)),
            ),
        ),
      )
      .when(!!bubble, (d) =>
        d.child(
          div()
            .absolute()
            .top(-14)
            .right(-10)
            .px(6)
            .h(18)
            .rounded(9)
            .bg(p.raised)
            .border_1()
            .border_color(bubble[1])
            .text_color(bubble[1])
            .text_size(11)
            .font_weight(700)
            .flex()
            .items_center()
            .child(bubble[0]),
        ),
      );

    // Default place: the bottom right, clear of the status bar.
    // The hover makes it jump; the tooltip says why it moves as it does
    // (on an element of its own: one element takes one hover handler).
    return div()
      .id("pet-hover")
      .absolute()
      .right(64)
      .bottom(48)
      .on_hover((hovered, cx) => {
        this.hovering = hovered;
        cx.notify();
      })
      .child(
        probe(col().id("pet"), "pet")
          .w(64)
          .h(64)
          .items_center()
          .justify_end()
          .cursor_pointer()
          .tooltip(t(`pet.${mood}`))
          .on_click(() => this.emit("click"))
          .child(creature)
          .child(div().mt(2).w(36).h(4).rounded_full().bg(withAlpha(BLACK, 0.18))),
      )
      // A web view under the pet (the screens canvas) makes room.
      .child(Native.new("pet-float", { kind: "float_marker" }));
  }
}
