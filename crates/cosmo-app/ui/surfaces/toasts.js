// Toasts: "needs you" / "finished" cards for sessions (a click opens the
// session) and the app's one plain notice (an action's result or error).
//
// Placed by `CosmoApp::toasts` over the page. Props:
//   position: "top_left" | "top_right" | "bottom_left" | "bottom_right"
//   needs:    [{ key, title, sub, status }]   status: "waiting" | "unseen"
//   simple:   { key, text, error } | null
// Callbacks: open({ id }) (the card's `key`: the list may change before the
// click lands; a card gone meanwhile opens nothing).

import { div } from "gpui-kit";
import { Native, t } from "cosmo";
import { Surface } from "../lib/surface.js";
import { BASE, SEMIBOLD, btn, clamp, col, enter, hit, probe, shield, statusDot } from "../lib/kit.js";

export default class Toasts extends Surface {
  render(cx) {
    // The menus this render draws (kit `escapes`) start afresh, as a
    // surface's do in `Surface.beginRender`: drawn as a part of the window
    // (`ui/lib/app.js`), this render is called by the window, not through it.
    this.escMenus = [];
    const th = this.theme();
    const p = th.colors;
    const { position = "bottom_right", needs = [], simple = null } = this.props();
    if (needs.length === 0 && !simple) return div();
    let stack = col().absolute().gap(8);
    const top = position.startsWith("top");
    const left = position.endsWith("left");
    stack = top ? stack.top(24) : stack.bottom(24);
    stack = left ? stack.left(24).items_start() : stack.right(24).items_end();

    const cards = needs.map((n, i) =>
      enter(
        this,
        cx,
        // The shield under the card keeps clicks from the page below it.
        div().relative().child(shield(`need-shield-${i}`)).child(
        probe(div().id(`need-${i}`), `need-${i}`)
          .flex()
          .flex_row()
          .w(340)
          .items_start()
          .gap(12)
          .pl(14)
          .pr(12)
          .py(12)
          .bg(p.raised)
          .rounded(10)
          .shadow(th.shadows.pop)
          .cursor_pointer()
          .on_click(() => this.emit("open", { id: n.key }))
          // Cut short (a title past one line, a reason past two): the whole on hover.
          .when(n.title.length > 34 || n.sub.length > 90, (d) => d.tooltip(n.sub ? `${n.title}\n${n.sub}` : n.title))
          .child(div().flex_none().pt(3).child(statusDot(n.status, p)))
          .child(
            col()
              .flex_1()
              .min_w_0()
              .child(div().text_size(13).font_weight(SEMIBOLD).text_color(p.fg).truncate().child(n.title))
              .when(!!n.sub, (d) => d.child(clamp(`need-sub-${i}`, n.sub, 2, { size: 12, line_height: 18, color: p.fg3 }))),
          )
          .child(
            btn(`need-open-${i}`, t("toast.open"), "secondary", true, th).on_click((_e, cx) => {
              cx.stop_propagation();
              this.emit("open", { id: n.key });
            }),
          ),
        ),
        `need-in-${n.key}`,
        0,
        8,
        BASE,
      ),
    );

    if (simple) {
      // Long text (an error with a path, a command's output) wraps inside
      // the toast, five lines at most; the whole of it on hover.
      const long = simple.text.length > 160 || simple.text.split("\n").length > 5;
      cards.push(
        enter(
          this,
          cx,
          hit("toast")
            .flex()
            .flex_row()
            .max_w(420)
            .min_w_0()
            .items_start()
            .gap(10)
            .px(14)
            .py(10)
            .bg(p.raised)
            .rounded(10)
            .shadow(th.shadows.pop)
            .overflow_hidden()
            // Clicks on the toast never reach the page under it.
            .child(shield("toast-shield"))
            .when(long, (d) => d.tooltip(simple.text))
            .child(div().flex_none().pt(5).child(statusDot(simple.error ? "error" : "done", p)))
            .child(probe(div().relative().flex_1().min_w_0(), "toast-text").child(clamp("toast-text-body", simple.text, 5, { size: 13, line_height: 19, color: p.fg }))),
          `toast-in-${simple.key}`,
          0,
          8,
          BASE,
        ),
      );
    }
    // A web view under the toasts (the screens canvas) makes room for them.
    return stack.children(cards).child(Native.new("toasts-float", { kind: "float_marker" }));
  }

}
