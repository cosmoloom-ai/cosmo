// Pi extension for Cosmo: tells the Cosmo terminal this Pi runs in whether it
// is working, waiting for you or done, and which session it is in.
// Cosmo wrote this file when you installed the integration; installing again
// replaces it and uninstalling deletes it.
// @cosmo-integration pi 2
// @ts-nocheck

import net from "node:net";

const SOURCE = "cosmo:pi";
const env = process.env;

function inCosmo(): boolean {
  return env.COSMO_ENV === "1" && Boolean(env.COSMO_PANE_ID) && Boolean(env.COSMO_SOCKET_PATH);
}

function socketPath(): string {
  const p = env.COSMO_SOCKET_PATH as string;
  return process.platform === "win32" && !p.startsWith("\\\\") ? `\\\\.\\pipe\\${p}` : p;
}

// Report numbers grow with time and never repeat.
let lastSeq = 0;
function nextSeq(): number {
  lastSeq = Math.max(lastSeq + 1, Date.now() * 1000);
  return lastSeq;
}

/** One request; resolves when Cosmo answered, gave up or after `wait` ms. */
function deliver(method: string, params: Record<string, unknown>, wait: number): Promise<boolean> {
  const seq = nextSeq();
  const request = { id: `${SOURCE}:${seq}`, method, params: { terminal: env.COSMO_PANE_ID, source: SOURCE, agent: "pi", seq, ...params } };
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection(socketPath());
    const finish = (answered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(answered);
    };
    const timer = setTimeout(() => finish(false), wait);
    timer.unref?.();
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.once("data", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(false));
  });
}

/** A second, longer try when the first gets no answer (the app was busy). */
async function send(method: string, params: Record<string, unknown>): Promise<void> {
  if (!(await deliver(method, params, 500))) await deliver(method, params, 1500);
}

// Only the newest wanted state is sent; older ones still waiting are dropped.
let sending = false;
let wanted: Record<string, unknown> | undefined;
async function flush(): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    while (wanted) {
      const next = wanted;
      wanted = undefined;
      await send("agent.report", next);
    }
  } finally {
    sending = false;
  }
}

export default function (pi) {
  if (!inCosmo()) return;

  let session: string | undefined;
  let active = false;
  let running = false;
  // Other extensions may say they wait for the user:
  // pi.events.emit("cosmo:needs-input", { waiting: true, reason: "…" }).
  const waits = new Map<string, string | undefined>();
  let shown = "";

  function remember(ctx): void {
    try {
      const id = ctx?.sessionManager?.getSessionId?.();
      session = typeof id === "string" && id ? id : session;
    } catch {
      // Older Pi: no session manager on the context.
    }
  }

  function publish(): void {
    if (!active) return;
    const reason = [...waits.values()].find((r) => r);
    const state = waits.size > 0 ? "blocked" : running ? "working" : "idle";
    const key = `${state}|${reason ?? ""}|${session ?? ""}`;
    if (key === shown) return;
    shown = key;
    wanted = { state, ...(reason ? { message: reason } : {}), ...(session ? { session } : {}) };
    void flush();
  }

  pi.events?.on?.("cosmo:needs-input", (data) => {
    const key = String(data?.id ?? data?.reason ?? "default");
    if (data?.waiting) waits.set(key, data?.reason);
    else waits.delete(key);
    publish();
  });

  pi.on("session_start", async (_event, ctx) => {
    // The interactive terminal UI only: print, JSON and RPC modes have no
    // screen in this terminal.
    if (ctx?.hasUI !== true || (ctx?.mode && ctx.mode !== "tui" && ctx.mode !== "interactive")) return;
    active = true;
    remember(ctx);
    if (session) await send("agent.report", { session });
    running = ctx?.isIdle?.() === false;
    publish();
  });

  pi.on("agent_start", (_event, ctx) => {
    remember(ctx);
    running = true;
    publish();
  });

  pi.on("agent_end", (_event, ctx) => {
    remember(ctx);
    running = false;
    publish();
  });

  pi.on("session_shutdown", async () => {
    if (!active) return;
    active = false;
    await send("agent.release", {});
  });
}
