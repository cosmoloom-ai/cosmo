// The base class of every Cosmo surface script (`ui/surfaces/<name>.js`).
//
// A surface is placed by Rust (`jsui::surface(name, id)`), which gives it
// props and callbacks every frame. Through this class a surface reads state
// (topics), runs actions, calls its call site's callbacks and hears about
// changes; Rust keeps all the logic.

import { View, div } from "gpui-kit";
import * as cosmo from "cosmo";

const TIPS = Symbol.for("cosmo.tooltips");

/**
 * Script `tooltip(text)` in Cosmo's window. The runtime draws its own
 * tooltips in a layer of its window root, which Cosmo's window does not
 * have, so a plain `tooltip()` would show nothing; and on an element that
 * also has `on_hover` it would stop the app (GPUI takes one hover listener
 * per element). So every element's `tooltip(text)` becomes the `tip` native:
 * a box over the element carrying the app's own tooltip, with its own hover
 * listener. Empty text: no tooltip. Installed once, on the shared element
 * prototype, from the first render.
 */
function installTooltips() {
  const proto = Object.getPrototypeOf(div());
  if (proto[TIPS]) return;
  proto[TIPS] = true;
  proto.tooltip = function (text) {
    if (text === null || text === undefined || text === "") return this;
    if (typeof text !== "string") throw new TypeError("tooltip(text) expects a string");
    return this.child(cosmo.Native.new(`tip-${this.__id}`, { kind: "tip", key: String(this.__id), text }));
  };
}

export class Surface extends View {
  init(props, cx) {
    /** This surface's id in the bridge. */
    this.sid = cosmo.surface_id();
    /** Topic -> handlers (`watch`). */
    this.watchers = new Map();
    /** Keys whose enter animation has started (`enter` in kit.js). */
    this.entered = new Set();
    this.enterQueued = false;
    /** Text fields placed with kit `field`: key -> { handlers, text, ... }. */
    this.fields = new Map();
    const render = this.render;
    this.render = (cx) => {
      installTooltips();
      return render.call(this, cx);
    };
    this.listen(cx);
    this.setup?.(cx);
  }

  /** The call site's props (an object). */
  props() {
    return cosmo.props(this.sid) ?? {};
  }

  /** A topic's snapshot; reading it in `render` re-renders on change. */
  state(topic) {
    return cosmo.state(this.sid, topic);
  }

  /** The theme: `{ dark, colors, shadows, fonts, reduce_motion }`. */
  theme() {
    return cosmo.state(this.sid, "theme");
  }

  /** Run a named app action (after this handler returns). */
  act(name, payload) {
    cosmo.act(this.sid, name, payload ?? null);
  }

  /** Call one of the call site's callbacks. */
  emit(event, payload) {
    return cosmo.emit(this.sid, event, payload ?? null);
  }

  /** Ask the app something; the answer comes back at once. */
  query(name, payload) {
    return cosmo.query(this.sid, name, payload ?? null);
  }

  /**
   * `handler(cx)` runs (as a task, where retained state may be created)
   * whenever `topic` changes. Call from `setup`.
   */
  watch(topic, handler, cx) {
    cosmo.watch(this.sid, topic);
    if (!this.watchers.has(topic)) this.watchers.set(topic, []);
    this.watchers.get(topic).push(handler);
  }

  /**
   * What this surface hears, as a task: a watched topic's name, or an
   * event a native posted (a text field's `change`, `enter`, ...).
   */
  listen(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const ev = await cosmo.next_event(this.sid);
        if (ev === null || ev === undefined) return;
        if (typeof ev === "string") {
          for (const h of this.watchers.get(ev) ?? []) h(cx);
        } else if (ev.kind === "field") {
          this.fieldEvent(ev, cx);
        }
      }
    });
  }

  /** A text field's event: keep its text, run the script's handler. */
  fieldEvent(ev, cx) {
    const f = this.fields.get(ev.key);
    if (!f) return;
    f.text = ev.value;
    const h = { change: f.onChange, enter: f.onEnter, escape: f.onEscape, focus: f.onFocus, blur: f.onBlur }[ev.type];
    h?.(ev.value, cx, ev);
  }

  /** Mark enter animations started on the next tick (see kit.js `enter`). */
  queueEnter(cx) {
    if (this.enterQueued) return;
    this.enterQueued = true;
    cx.timer.after(1, (cx) => {
      this.enterQueued = false;
      for (const k of this.pendingEnter ?? []) this.entered.add(k);
      this.pendingEnter = [];
      cx.notify();
    });
  }
}
