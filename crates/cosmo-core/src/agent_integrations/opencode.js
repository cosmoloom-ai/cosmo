// OpenCode plugin for Cosmo: tells the Cosmo terminal this OpenCode runs in
// whether it is working, waiting for you or done, and which session it is in.
// Cosmo wrote this file when you installed the integration; installing again
// replaces it and uninstalling deletes it.
// @cosmo-integration opencode 2

import net from "node:net";

const AGENT = "opencode";
const SOURCE = `cosmo:${AGENT}`;
const env = process.env;

/** Only inside a Cosmo terminal, and only for clients tied to it. */
function connected() {
  return env.COSMO_ENV === "1" && Boolean(env.COSMO_PANE_ID) && Boolean(env.COSMO_SOCKET_PATH);
}

/** `opencode serve`, `web` and `attach` are shared servers, not this terminal's agent. */
function sharedServer() {
  const words = process.argv.slice(2).filter((w) => !w.startsWith("-"));
  return ["serve", "web", "attach"].includes(words[0]);
}

function socketPath() {
  const p = env.COSMO_SOCKET_PATH;
  return process.platform === "win32" && !p.startsWith("\\\\") ? `\\\\.\\pipe\\${p}` : p;
}

// Report numbers grow with time and never repeat.
let lastSeq = 0;
function nextSeq() {
  lastSeq = Math.max(lastSeq + 1, Date.now() * 1000);
  return lastSeq;
}

// One request at a time, in order; a failure is dropped silently.
let line = Promise.resolve();
function call(method, params) {
  line = line.then(() => deliver(method, params)).catch(() => {});
  return line;
}

function deliver(method, params) {
  const seq = nextSeq();
  const request = {
    id: `${SOURCE}:${seq}`,
    method,
    params: { terminal: env.COSMO_PANE_ID, source: SOURCE, agent: AGENT, seq, ...params },
  };
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath());
    const end = () => {
      socket.destroy();
      resolve();
    };
    socket.setTimeout(600, end);
    socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
    socket.once("data", end);
    socket.once("error", end);
    socket.once("close", end);
  });
}

// Sessions started by another session (sub-agents) report through the
// session at the top of their family.
const parents = new Map();
function topOf(id) {
  let at = id;
  for (let hops = 0; parents.has(at) && hops < 64; hops++) at = parents.get(at);
  return at;
}

let mainSession;
function state(value, session) {
  if (session) mainSession = session;
  return call("agent.report", session ? { state: value, session } : { state: value });
}

const BY_STATUS = { idle: "idle", busy: "working", retry: "working", running: "working", working: "working" };

export const CosmoAgentState = async () => {
  if (!connected() || sharedServer()) return {};
  return {
    "chat.message": async ({ sessionID }) => {
      if (sessionID && parents.has(sessionID)) return;
      await state("working", sessionID);
    },
    "tool.execute.before": async ({ sessionID }) => {
      await state("working", sessionID ? topOf(sessionID) : mainSession);
    },
    event: async ({ event }) => {
      const props = event?.properties ?? {};
      const info = props.info;
      if (info?.id && info.parentID) parents.set(info.id, info.parentID);
      const session = typeof props.sessionID === "string" && props.sessionID ? props.sessionID : undefined;
      const child = session !== undefined && parents.has(session);
      const top = session ? topOf(session) : mainSession;
      switch (event?.type) {
        case "permission.asked":
        case "question.asked":
          await state("blocked", top);
          break;
        case "permission.replied":
        case "question.replied":
        case "question.rejected":
          await state("working", top);
          break;
        case "session.status": {
          if (child) break;
          const kind = typeof props.status === "string" ? props.status : props.status?.type;
          const mapped = BY_STATUS[String(kind ?? "").toLowerCase()];
          if (mapped) await state(mapped, session);
          break;
        }
        case "session.idle":
        case "session.error":
          if (!child) await state("idle", session);
          break;
        case "session.updated":
          if (!child && session && session !== mainSession && info && !info.parentID) {
            mainSession = session;
            await call("agent.report", { session });
          }
          break;
        default:
          break;
      }
    },
  };
};
