// The base class of every Cosmo surface script (`ui/surfaces/<name>.js`).
//
// A surface is placed by Rust (`jsui::surface(name, id)`), which gives it
// props and callbacks every frame. Through this class a surface reads state
// (topics), runs actions, calls its call site's callbacks and hears about
// changes; Rust keeps all the logic.

import { View, div } from "gpui-kit";
import * as cosmo from "cosmo";

const TIPS = Symbol.for("cosmo.tooltips");
/** In the props of a fresh instance (`renew`): the surface id it serves. */
const RENEW = Symbol("cosmo.renew");
/** On the mounted instance: the instance that draws (itself, or a fresh one). */
const CURRENT = Symbol("cosmo.current");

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

/**
 * Release the retained handles `view` keeps in its own fields, directly or
 * in a Map or an array (`this.focus`, `this.scroll`, `this.replies`, …):
 * anything with a `release()` the runtime gave it.
 */
function releaseHandles(view) {
  const free = (v) => {
    if (v && typeof v === "object" && typeof v.release === "function" && !(v instanceof View)) {
      try {
        v.release();
      } catch (_) {
        // Released already.
      }
    }
  };
  for (const v of Object.values(view)) {
    if (v instanceof Map) for (const x of v.values()) free(x);
    else if (Array.isArray(v)) for (const x of v) free(x);
    else free(v);
  }
}

/**
 * The keys whose enter animation has started (`enter` in kit.js), as a set
 * (`has`, `add`, `delete`) that remembers the render that last used each
 * key. A key no render used for two renders goes (`sweep`): the set does
 * not grow by one for every menu, toast or row ever shown, and what comes
 * back after a while away animates in again.
 */
class EnterKeys {
  constructor() {
    /** The current render (`Surface.renderN`). */
    this.n = 0;
    this.at = new Map();
  }

  has(key) {
    if (!this.at.has(key)) return false;
    this.at.set(key, this.n);
    return true;
  }

  add(key) {
    this.at.set(key, this.n);
    return this;
  }

  delete(key) {
    return this.at.delete(key);
  }

  sweep(n) {
    this.n = n;
    for (const [k, at] of this.at) if (at < n - 2) this.at.delete(k);
  }
}

export class Surface extends View {
  init(props, cx) {
    const renewing = props?.[RENEW];
    /** This surface's id in the bridge. */
    this.sid = renewing ?? cosmo.surface_id();
    /** Topic -> handlers (`watch`). */
    this.watchers = new Map();
    /** Counts this instance's renders (what was drawn in which render). */
    this.renderN = 0;
    /** Keys whose enter animation has started (`enter` in kit.js). */
    this.entered = new EnterKeys();
    this.enterQueued = false;
    /** Text fields placed with kit `field`: key -> { handlers, text, seen, ... }. */
    this.fields = new Map();
    const render = this.render;
    if (renewing === undefined) {
      /**
       * The instance that draws: this one, until the surface is placed
       * again after a while off screen; then a fresh one (`renew`).
       */
      this[CURRENT] = this;
      this.render = (cx) => {
        installTooltips();
        // The topics this render reads are all it depends on now.
        cosmo.begin_render(this.sid);
        // Taken again: nothing until the fresh instance exists.
        if (cosmo.renewing(this.sid)) return div();
        const c = this[CURRENT];
        if (c !== this) return c.render(cx);
        this.beginRender();
        return render.call(this, cx);
      };
      this.listen(cx);
    } else {
      this.render = (cx) => {
        this.beginRender();
        return render.call(this, cx);
      };
    }
    this.setup?.(cx);
  }

  /**
   * A render starts: count it, and forget what the last renders no longer
   * drew. A text field not drawn in the previous render is gone in Rust
   * too (its input lives while drawn), so its record goes and the key, if
   * it comes back, starts afresh from its `value`, as its new input does.
   */
  beginRender() {
    const n = ++this.renderN;
    this.entered.sweep(n);
    for (const [k, f] of this.fields) if (f.seen < n - 1) this.fields.delete(k);
    // The menus this render draws (kit `escapes`).
    this.escMenus = [];
  }

  /**
   * The surface went off screen; its script view waits to be placed again.
   * The instance that drew lets go of what it holds: its own `dispose`
   * (optional: timers), then every retained handle it keeps (focus handles,
   * list and field states; `releaseHandles`). The view lives on, so nothing
   * else would release them, and the runtime holds at most 10 000.
   */
  park(cx) {
    const at = this[CURRENT];
    try {
      at.dispose?.(cx);
    } catch (e) {
      cosmo.log(this.sid, `dispose: ${e}`);
    }
    releaseHandles(at);
  }

  /**
   * The surface is placed again (a dialog opened again, a place switched
   * back to): the script view is reused rather than loaded again, so a
   * fresh instance of this class takes over, exactly as a load would start.
   */
  renew(cx) {
    try {
      this[CURRENT] = new this.constructor({ [RENEW]: this.sid });
    } catch (e) {
      cosmo.log(this.sid, `renew: ${e}`);
    }
    cosmo.renewed(this.sid);
    cx.notify();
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
        // Watched topics and fields belong to the instance that draws. A
        // handler that throws is logged; the loop goes on (a surface taken
        // from the pool waits for its `renew` here).
        try {
          const at = this[CURRENT] ?? this;
          if (typeof ev === "string") {
            for (const h of at.watchers.get(ev) ?? []) h(cx);
          } else if (ev.kind === "field") {
            at.fieldEvent(ev, cx);
          } else if (ev.kind === "menu_escape") {
            // Escape on an open menu (kit `escapes`): as a press outside.
            at.escMenus?.[ev.n]?.(cx);
          } else if (ev.kind === "renew") {
            this.renew(cx);
          } else if (ev.kind === "park") {
            this.park(cx);
          }
        } catch (e) {
          cosmo.log(this.sid, `event: ${e}`);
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
