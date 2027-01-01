import fs from 'node:fs'
import path from 'node:path'
import { configDir } from './config/dir'
import { METHODS } from './control_methods'
import { Response, record, type ErrorBody, type Handler, type Request } from './control_messages'
import * as socket from './control_socket'
import * as model from './model'
import * as paneApi from './pane_api'
import { processAlive, processStarted, startedBy } from './pid'
import * as store from './store'
import { sleep } from './util/async'
import { optStr, str, strs } from './util/fields'
import { inside, reason } from './util/paths'
import { VERSION } from './version'

// How the `cosmo` command talks to a running Cosmo app. Every app has a folder `<config dir>/control/<pid>/`:
//
// - `app.json` describes it (`Instance`) and is rewritten when that changes;
// - `req/<id>.json` is a request a client dropped there (written under a temporary name and renamed);
// - `resp/<id>.json` is the app's answer, which the client reads and deletes.
//
// The app also listens on a local socket (`control_socket`): one JSON line each way, and the only way to stream
// `events.subscribe`. Clients try the socket first and fall back to the folder.

export { METHODS } from './control_methods'
export { MethodError, Response, type ErrorBody, type Handler, type Request } from './control_messages'

/** A running app, as its `app.json` says. */
export interface Instance {
  pid: number
  /** Unix time the app started. */
  started: number
  version: string
  /** Open workspaces, in sidebar order. */
  workspaces: string[]
  active: string | null
  /** The socket (or pipe) it answers on, when it listens. */
  socket?: string
}

export const Instance = {
  from(raw: unknown): Instance {
    const { pid, started, version, workspaces, active, socket } = record(raw)
    return {
      pid: Number(pid) || 0,
      started: Number(started) || 0,
      version: str(version, ''),
      workspaces: strs(workspaces),
      active: optStr(active),
      ...(typeof socket === 'string' ? { socket } : {})
    }
  },
  /** Is this app still running: its process lives and is the one that wrote the card (not a later one with the same id). */
  running: (instance: Instance): Promise<boolean> => startedBy(instance.pid, instance.started)
}

const controlDir = () => path.join(configDir(), 'control')

/** The folders of one app. */
function mailbox(pid: number) {
  const base = path.join(controlDir(), String(pid))
  return { base, card: path.join(base, 'app.json'), requests: path.join(base, 'req'), answers: path.join(base, 'resp') }
}

/** A message's file name for request id `id`. */
const fileName = (id: string) => `${model.slug(id)}.json`

function readCard(file: string): Instance | null {
  try {
    return Instance.from(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return null
  }
}

function list(dir: string): string[] {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

let ownSocket: string | null = null

/** The socket (pipe) of this app, for its terminals (`COSMO_SOCKET_PATH`). */
export const socketPath = (): string | null => ownSocket

/** Answer files nobody came for and half-written requests go after this long. */
const STALE_MESSAGE = 5 * 60_000
const SWEEP_EVERY = 60_000
/** By then the system tells of every new request (milliseconds). */
const WATCHED_AFTER = 1000
/** How often request files are looked for where the system cannot tell. */
const POLL_EVERY = 250

/** The app's end of the control channel. */
export class Server {
  private readonly box = mailbox(process.pid)
  private readonly timers: NodeJS.Timeout[] = []
  private side: socket.Side | null = null
  private watcher: fs.FSWatcher | null = null
  /** What `app.json` last said (written only on change). */
  private announced = ''

  private constructor(
    private readonly handler: Handler,
    private readonly started: number
  ) {}

  /** Make this app's folder (and clear those of apps no longer running) and start answering with `handler`. */
  static async start(handler: Handler): Promise<Server> {
    await removeDeadApps()
    const server = new Server(handler, (await processStarted(process.pid)) ?? model.now())
    fs.mkdirSync(server.box.requests, { recursive: true })
    fs.mkdirSync(server.box.answers, { recursive: true })
    const endpoint = socket.endpoint(configDir(), process.pid)
    try {
      server.side = await socket.Side.start(endpoint, handler)
      ownSocket = endpoint
    } catch (error) {
      store.logWarn(`control socket ${endpoint}: ${reason(error)}`)
    }
    server.announce([], null)
    server.watchRequests()
    server.timers.push(setInterval(() => server.sweep(), SWEEP_EVERY).unref())
    return server
  }

  /** Send an event to the `events.subscribe` connections that want it. */
  emit(event: Record<string, unknown>): void {
    this.side?.emit(event)
  }

  hasSubscribers(): boolean {
    return this.side?.hasSubscribers() ?? false
  }

  /** Say which workspaces are open. */
  announce(workspaces: string[], active: string | null): void {
    const key = JSON.stringify([workspaces, active])
    if (this.announced === key) return
    const socket = this.side && { socket: this.side.endpoint }
    const card: Instance = { pid: process.pid, started: this.started, version: VERSION, workspaces, active, ...socket }
    store.writeJson(this.box.card, card)
    this.announced = key
  }

  /** Stop answering; the app's folder goes. */
  close(): void {
    for (const timer of this.timers) clearInterval(timer)
    this.watcher?.close()
    this.side?.close()
    fs.rmSync(this.box.base, { recursive: true, force: true })
  }

  private watchRequests(): void {
    const poll = () => this.timers.push(setInterval(() => this.takeFiles(), POLL_EVERY).unref())
    try {
      this.watcher = fs.watch(this.box.requests, () => this.takeFiles())
      this.watcher.on('error', poll)
    } catch {
      poll()
    }
    this.takeFiles()
    // macOS begins to watch a moment late, and tells nothing of the time before.
    this.timers.push(setTimeout(() => this.takeFiles(), WATCHED_AFTER).unref())
  }

  /** Answer the requests left as files, oldest first; each is taken once. */
  private takeFiles(): void {
    for (const name of list(this.box.requests).filter((n) => n.endsWith('.json')).sort()) {
      const file = path.join(this.box.requests, name)
      let raw: ReturnType<typeof record>
      try {
        const content = fs.readFileSync(file, 'utf8')
        fs.rmSync(file)
        raw = record(JSON.parse(content))
      } catch {
        continue
      }
      void this.answerFile({ id: str(raw.id, ''), method: str(raw.method, ''), params: raw.params ?? {}, workspace: optStr(raw.workspace) })
    }
  }

  private async answerFile(request: Request): Promise<void> {
    const response = await Response.of(request.id, () => this.handler(request, new AbortController().signal))
    try {
      store.writeJson(path.join(this.box.answers, fileName(request.id)), response)
    } catch (error) {
      store.logWarn(`control answer not written: ${reason(error)}`)
    }
  }

  /** Delete what clients that died or gave up left behind; a finished request waits for the app however old. */
  private sweep(): void {
    this.takeFiles()
    const limit = Date.now() - STALE_MESSAGE
    const left = [...list(this.box.answers).map((n) => path.join(this.box.answers, n)), ...list(this.box.requests).map((n) => path.join(this.box.requests, n))]
    for (const file of left) {
      if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? limit) < limit) fs.rmSync(file, { force: true })
    }
  }
}

async function removeDeadApps(): Promise<void> {
  const others = list(controlDir()).map(Number).filter((pid) => Number.isInteger(pid) && pid !== process.pid)
  await Promise.all(
    others.map(async (pid) => {
      // Its card says when it started; without one (being written) a running process with that id is enough.
      const card = readCard(mailbox(pid).card)
      const alive = card ? await Instance.running({ ...card, pid }) : processAlive(pid)
      if (!alive) fs.rmSync(mailbox(pid).base, { recursive: true, force: true })
    })
  )
}

/** The running apps, newest first. */
export async function instances(): Promise<Instance[]> {
  const cards = list(controlDir())
    .map((name) => readCard(path.join(controlDir(), name, 'app.json')))
    .filter((card) => card !== null)
  const running = await Promise.all(cards.map(Instance.running))
  return cards.filter((_, i) => running[i]).sort((a, b) => b.started - a.started)
}

/** The app to talk to: the one with `folder` (or a workspace containing it) open, else the newest. */
export function pick(apps: Instance[], folder: string | null): Instance | null {
  const holding = folder ? apps.find((app) => app.workspaces.some((root) => inside(folder, root))) : undefined
  return holding ?? apps[0] ?? null
}

const CALL_MESSAGES = { not_running: 'Cosmo is not running (open the app first)', timeout: 'Cosmo did not answer in time' }

/** Why a call failed; `app`: the app answered with the error in `body`. */
export class CallError extends Error {
  constructor(
    readonly kind: 'not_running' | 'timeout' | 'app' | 'io',
    message: string,
    readonly body: ErrorBody | null = null
  ) {
    super(message)
  }

  static notRunning = () => new CallError('not_running', CALL_MESSAGES.not_running)
  static timeout = () => new CallError('timeout', CALL_MESSAGES.timeout)
  static app = (body: ErrorBody) => new CallError('app', `${body.message} (${body.code})`, body)
}

function outcome(response: Response): unknown {
  if (response.error) throw CallError.app(response.error)
  return response.result ?? null
}

/** The socket to try: `COSMO_SOCKET_PATH`, else the app's own. */
const socketOf = (app: Instance): string | null => process.env.COSMO_SOCKET_PATH || app.socket || null

/** Send one request to `app` and wait up to `timeout` ms for its answer. */
export async function call(app: Instance, method: string, params: unknown, folder: string | null, timeout: number): Promise<unknown> {
  const request: Request = { id: model.newId('req'), method, params, workspace: folder }
  const endpoint = socketOf(app)
  if (endpoint) {
    try {
      return outcome(await socket.call(endpoint, request, timeout))
    } catch (error) {
      if (!(error instanceof socket.CallFailure)) throw error
      if (error.kind === 'timeout') throw CallError.timeout()
      if (error.kind === 'io') throw new CallError('io', error.message)
      // Nobody listens there: use the folder.
    }
  }
  return outcome(await callByFile(app, request, timeout))
}

/** A request through the app's folder. */
async function callByFile(app: Instance, request: Request, timeout: number): Promise<Response> {
  const box = mailbox(app.pid)
  if (!fs.existsSync(box.requests)) throw CallError.notRunning()
  const name = fileName(request.id)
  const staging = path.join(box.requests, `.${name}.tmp`)
  try {
    fs.writeFileSync(staging, JSON.stringify(request))
    fs.renameSync(staging, path.join(box.requests, name))
  } catch (error) {
    throw new CallError('io', reason(error))
  }
  const answer = path.join(box.answers, name)
  const giveUp = Date.now() + timeout
  for (;;) {
    try {
      const response = Response.from(JSON.parse(fs.readFileSync(answer, 'utf8')))
      fs.rmSync(answer, { force: true })
      return response
    } catch {
      // Not there yet.
    }
    if (Date.now() >= giveUp) {
      fs.rmSync(path.join(box.requests, name), { force: true })
      throw CallError.timeout()
    }
    if (!processAlive(app.pid)) throw CallError.notRunning()
    await sleep(40)
  }
}

/** `events.subscribe`: `onLine` gets the acknowledgement, then every event, until it returns false or the app goes. */
export async function subscribe(app: Instance, params: unknown, folder: string | null, onLine: (line: Record<string, unknown>) => boolean): Promise<void> {
  const endpoint = socketOf(app)
  if (!endpoint) throw CallError.notRunning()
  const refused = await socket.subscribe(endpoint, { id: model.newId('sub'), method: 'events.subscribe', params, workspace: folder }, onLine)
  if (refused) throw CallError.app(refused)
}

/** One method, for `cosmo api schema`: parameters are name, JSON type, required, description. */
export interface Method {
  name: string
  summary: string
  params: readonly (readonly [name: string, type: string, required: boolean, description: string])[]
  returns: string
}

/** Every method: the app's own, then the workspace / tab / terminal / agent / layout / event ones. */
export const allMethods = (): readonly Method[] => [...METHODS, ...paneApi.METHODS]

/** The error codes answers use. */
const ERRORS = [
  'not_found', 'invalid_params', 'unknown_method', 'no_workspace', 'failed', 'timeout', 'agent_not_found', 'agent_blocked', 'agent_not_ready',
  'agent_prompt_stalled', 'agent_not_running', 'agent_has_no_terminal', 'name_taken', 'invalid_key', 'invalid_request', 'invalid_source', 'invalid_agent', 'no_agent_here'
]

/** `cosmo api schema --json`: the protocol as JSON Schema fragments. */
export function schemaJson(): Record<string, unknown> {
  const string = { type: 'string' }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'Cosmo control protocol',
    request: { type: 'object', required: ['id', 'method'], properties: { id: string, method: string, params: { type: 'object' }, workspace: string } },
    response: { type: 'object', properties: { id: string, result: {}, error: { type: 'object', properties: { code: string, message: string } } } },
    errors: ERRORS,
    events: paneApi.EVENTS,
    methods: allMethods().map((m) => ({
      method: m.name,
      description: m.summary,
      params: {
        type: 'object',
        properties: Object.fromEntries(m.params.map(([name, type, , description]) => [name, { type, description }])),
        required: m.params.filter(([, , required]) => required).map(([name]) => name)
      },
      result: m.returns
    }))
  }
}

/** Whether a method exists (the app answers `unknown_method` otherwise). */
export const known = (method: string): boolean => allMethods().some((m) => m.name === method)
