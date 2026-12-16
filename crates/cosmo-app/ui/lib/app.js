// Pieces of the window's script (`ui/surfaces/app.js`).
//
// A part is a surface drawn inside the window's own script instead of
// being loaded as a surface of its own: the strip, the toasts, the status
// bar and the feature tip. Each keeps its file in `ui/surfaces/` and its
// `render`; drawn as a part it reads its props from the window's props
// under its key and its callbacks reach the window's `do` callback as
// `<key>.<event>`. Everything else (theme, topics, actions, enter
// animations, text fields) is the window's, so a part costs no script load
// and no view of its own.

import { Native } from "cosmo";

/**
 * `Class` (a `Surface` subclass) drawn by `host` under props key `key`:
 * call `part.render(cx)` from the host's `render`.
 */
export function part(Class, host, key) {
  const p = Object.create(Class.prototype);
  Object.defineProperties(p, {
    sid: { get: () => host.sid },
    entered: { get: () => host.entered },
    fields: { get: () => host.fields },
    renderN: { get: () => host.renderN },
    watchers: { get: () => host.watchers },
    pendingEnter: {
      get: () => host.pendingEnter,
      set: (v) => {
        host.pendingEnter = v;
      },
    },
  });
  p.props = () => host.props()[key] ?? {};
  p.emit = (event, payload) => host.emit("do", { ...(payload ?? {}), op: `${key}.${event}` });
  p.queueEnter = (cx) => host.queueEnter(cx);
  p.slotKey = (slot, k) => host.slotKey(slot, k);
  return p;
}

/**
 * A Rust view or layer the window places (the `app_view` native): the
 * sidebar, the page, an overlay's controller, the bell panel, the Inbox
 * drawer, the floating terminal, the confirm dialogs, an agent's sign-in,
 * the What's new notes, onboarding, the pet. Nothing when there is none.
 */
export function view(part) {
  return Native.new(`app-${part}`, { kind: "app_view", part });
}
