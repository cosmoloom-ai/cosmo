// The base class of every Cosmo surface script (`ui/surfaces/<name>.js`).
//
// A surface is placed by Rust (`jsui::surface(name, id)`), which gives it
// props and callbacks every frame. Through this class a surface reads state
// (topics), runs actions, calls its call site's callbacks and hears about
// changes; Rust keeps all the logic.

import { View } from "gpui-kit";
import * as cosmo from "cosmo";

export class Surface extends View {
  init(props, cx) {
    /** This surface's id in the bridge. */
    this.sid = cosmo.surface_id();
    /** Topic -> handlers (`watch`). */
    this.watchers = new Map();
    /** Keys whose enter animation has started (`enter` in kit.js). */
    this.entered = new Set();
    this.enterQueued = false;
    this.listening = false;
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
    if (this.listening) return;
    this.listening = true;
    cx.spawn(async (cx) => {
      for (;;) {
        const topic = await cosmo.next_event(this.sid);
        if (topic === null || topic === undefined) return;
        for (const h of this.watchers.get(topic) ?? []) h(cx);
      }
    });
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
