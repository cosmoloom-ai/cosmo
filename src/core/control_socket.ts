import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Response, type ErrorBody, type Handler, type Request } from './control_messages'

// The local socket under the control channel: newline-delimited JSON over a Unix domain socket (a named pipe on Windows).
// `control` serves the same requests through files as well; this module only moves messages.

/** Most connections served at once; one more is closed as it comes. */
const MAX_CONNECTIONS = 64
/** A new connection's first request comes within this, or it is closed. */
const FIRST_REQUEST_WITHIN = 10_000
/** An answer or an event is written within this, or the connection is closed (a client that stopped reading). */
const WRITE_WITHIN = 10_000
/** The longest request line; a longer one closes the connection. */
const MAX_LINE = 8 << 20
/** Events a subscriber may fall behind by; one further behind is dropped. */
const BACKLOG = 256

/** FNV-1a: a stable short tag for a folder. */
function tag(text: string): string {
  let hash = 0x811c9dc5
  for (const byte of Buffer.from(text)) hash = Math.imul(hash ^ byte, 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Where app `pid` with config folder `config` listens: a socket file in its control folder (a short one in the temp folder
 * when that path is too long for a socket), a pipe named after both on Windows.
 */
export function endpoint(config: string, pid: number): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\cosmo-${tag(config)}-${pid}`
  const file = path.join(config, 'control', String(pid), 'cosmo.sock')
  // sockaddr_un holds about 104 bytes on macOS, 108 on Linux.
  if (Buffer.byteLength(file) < 100) return file
  return path.join(os.tmpdir(), `cosmo-${process.geteuid!()}`, `${tag(config)}-${pid}.sock`)
}

/** The socket's folder, only this user's: made private, or accepted only as a real folder (not a link) of this user. */
export function privateFolder(dir: string): void {
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== process.geteuid!()) throw new Error(`${dir} is not a private folder of this user`)
  if (stat.mode & 0o077) fs.chmodSync(dir, 0o700)
}

/** Open a connection to `endpoint`. */
export function connect(endpoint: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(endpoint)
    socket.once('error', reject)
    socket.once('connect', () => {
      socket.off('error', reject)
      resolve(socket)
    })
  })
}

/** Listen on `endpoint`; closing the server also removes the socket file. */
export async function serve(endpoint: string, onConnection: (socket: net.Socket) => void): Promise<net.Server> {
  const unix = process.platform !== 'win32'
  if (unix) {
    privateFolder(path.dirname(endpoint))
    // A socket file left by an app that is gone.
    const answered = await connect(endpoint).then(
      (socket) => socket.destroy(),
      () => null
    )
    if (!answered) fs.rmSync(endpoint, { force: true })
  }
  const server = net.createServer(onConnection)
  server.maxConnections = MAX_CONNECTIONS
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(endpoint, () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.on('error', () => {})
  if (unix) fs.chmodSync(endpoint, 0o600)
  return server
}

/** Splits a stream into lines without copying what was already looked at. */
class Lines {
  private readonly ready: string[] = []
  private rest: Buffer[] = []
  private restSize = 0
  private readySize = 0

  /** Bytes held. */
  get size(): number {
    return this.restSize + this.readySize
  }

  push(chunk: Buffer): void {
    let from = 0
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
      const line = Buffer.concat([...this.rest, chunk.subarray(from, at)]).toString('utf8')
      this.rest = []
      this.restSize = 0
      from = at + 1
      if (!line.trim()) continue
      this.ready.push(line)
      this.readySize += line.length
    }
    if (from === chunk.length) return
    this.rest.push(chunk.subarray(from))
    this.restSize += chunk.length - from
  }

  /** The unfinished line is longer than a request may be. */
  get tooLong(): boolean {
    return this.restSize >= MAX_LINE
  }

  next(): string | null {
    const line = this.ready.shift()
    if (line === undefined) return null
    this.readySize -= line.length
    return line
  }
}

/** Does one of a subscription's entries take `event`? An entry names the event and may narrow it by any field the event carries. */
export function matchesAny(filters: unknown[], event: Record<string, unknown>): boolean {
  return filters.some((filter) => {
    if (typeof filter !== 'object' || filter === null || Array.isArray(filter)) return false
    const entry = filter as Record<string, unknown>
    if (entry.event !== event.event) return false
    return Object.entries(entry).every(([key, want]) => !(key in event) || isDeepStrictEqual(event[key], want))
  })
}

let connections = 0

/** One client: its requests are answered in order; after a successful `events.subscribe` only events go out. */
class Client {
  /** What it subscribed to, `null` before. */
  filters: unknown[] | null = null
  private readonly lines = new Lines()
  private readonly number = connections++
  private readonly gone = new AbortController()
  private readonly silent: NodeJS.Timeout
  private requests = 0
  private unwritten = 0
  private busy = false
  private refused = false

  constructor(
    private readonly socket: net.Socket,
    private readonly handler: Handler
  ) {
    this.silent = setTimeout(() => socket.destroy(), FIRST_REQUEST_WITHIN)
    socket.on('data', (chunk: Buffer) => this.read(chunk))
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      clearTimeout(this.silent)
      this.gone.abort()
    })
  }

  /** Send one JSON line; a client that does not read is let go. */
  send(message: unknown): void {
    if (this.socket.destroyed) return
    if (this.unwritten >= BACKLOG) return this.close()
    this.unwritten++
    const late = setTimeout(() => this.close(), WRITE_WITHIN)
    this.socket.write(`${JSON.stringify(message)}\n`, () => {
      clearTimeout(late)
      this.unwritten--
    })
  }

  close(): void {
    this.socket.destroy()
  }

  private read(chunk: Buffer): void {
    // A subscription reads nothing more; what a refused client still sends is dropped, so that it gets to read the refusal.
    if (this.filters || this.refused) return
    this.lines.push(chunk)
    if (this.lines.tooLong) {
      this.refused = true
      this.send(Response.err('', 'invalid_request', `a request is at most ${MAX_LINE >> 20} MiB`))
      this.socket.end()
      setTimeout(() => this.close(), WRITE_WITHIN).unref()
      return
    }
    if (!this.busy) void this.answerAll()
    else if (this.lines.size > MAX_LINE) this.socket.pause()
  }

  private async answerAll(): Promise<void> {
    this.busy = true
    // What a client asked before it left, and nobody took up yet, is not done any more.
    for (let line = this.lines.next(); line !== null && !this.filters && !this.gone.signal.aborted; line = this.lines.next()) await this.answer(line)
    this.busy = false
    this.socket.resume()
  }

  private async answer(line: string): Promise<void> {
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      message = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
    } catch (error) {
      return this.send(Response.err('', 'invalid_request', `not JSON: ${(error as Error).message}`))
    }
    const clientId = typeof message.id === 'string' ? message.id : ''
    if (typeof message.method !== 'string' || !message.method) return this.send(Response.err(clientId, 'invalid_request', '`method` is required'))
    // It asked something: it may now take its time between requests.
    clearTimeout(this.silent)
    const request: Request = {
      id: `sock-${this.number}-${++this.requests}`,
      method: message.method,
      params: message.params ?? {},
      workspace: typeof message.workspace === 'string' ? message.workspace : null
    }
    const response = await Response.of(clientId, () => this.handler(request, this.gone.signal))
    if (this.gone.signal.aborted) return
    this.send(response)
    if (request.method === 'events.subscribe' && !response.error) this.filters = subscriptions(request.params)
  }
}

function subscriptions(params: unknown): unknown[] {
  const list = (params as { subscriptions?: unknown } | null)?.subscriptions
  return Array.isArray(list) ? list : []
}

/** The socket half of the app's control server. */
export class Side {
  private constructor(
    readonly endpoint: string,
    private readonly server: net.Server,
    private readonly clients: Set<Client>
  ) {}

  /** Listen; `handler` answers each request. */
  static async start(endpoint: string, handler: Handler): Promise<Side> {
    const clients = new Set<Client>()
    const server = await serve(endpoint, (socket) => {
      const client = new Client(socket, handler)
      clients.add(client)
      socket.on('close', () => clients.delete(client))
    })
    return new Side(endpoint, server, clients)
  }

  /** Push an event to every subscriber that asked for it. */
  emit(event: Record<string, unknown>): void {
    for (const client of this.clients) if (client.filters && matchesAny(client.filters, event)) client.send(event)
  }

  /** Anyone subscribed (events are worked out only then). */
  hasSubscribers(): boolean {
    for (const client of this.clients) if (client.filters) return true
    return false
  }

  close(): void {
    this.server.close()
    for (const client of this.clients) client.close()
  }
}

/** Why a socket call got no answer; `connect`: nobody listens there. */
export class CallFailure extends Error {
  constructor(
    readonly kind: 'connect' | 'timeout' | 'io',
    message: string
  ) {
    super(message)
  }
}

/** Send `request` and wait up to `timeout` ms for its answer. */
export async function call(endpoint: string, request: Request, timeout: number): Promise<Response> {
  const socket = await connect(endpoint).catch((error: Error) => {
    throw new CallFailure('connect', error.message)
  })
  try {
    return await new Promise<Response>((resolve, reject) => {
      const late = setTimeout(() => reject(new CallFailure('timeout', 'timeout')), timeout)
      const lines = new Lines()
      const fail = (message: string) => {
        clearTimeout(late)
        reject(new CallFailure('io', message))
      }
      socket.on('data', (chunk: Buffer) => {
        lines.push(chunk)
        const line = lines.next()
        if (line === null) return
        clearTimeout(late)
        try {
          resolve(Response.from(JSON.parse(line)))
        } catch (error) {
          fail((error as Error).message)
        }
      })
      socket.on('error', (error) => fail(error.message))
      socket.on('close', () => fail('the app closed the connection'))
      socket.write(`${JSON.stringify(request)}\n`)
    })
  } finally {
    socket.destroy()
  }
}

/**
 * `events.subscribe` over the socket: `onLine` gets the acknowledgement, then every event, until it returns false or the app
 * goes. Returns the error the app refused the subscription with, else `null`.
 */
export async function subscribe(endpoint: string, request: Request, onLine: (line: Record<string, unknown>) => boolean): Promise<ErrorBody | null> {
  const failed = (message: string): ErrorBody => ({ code: 'failed', message })
  let socket: net.Socket
  try {
    socket = await connect(endpoint)
  } catch (error) {
    return failed(`cannot reach Cosmo at ${endpoint}: ${(error as Error).message}`)
  }
  const lines = new Lines()
  let acknowledged = false
  return new Promise((resolve) => {
    const finish = (error: ErrorBody | null) => {
      resolve(error)
      socket.destroy()
    }
    socket.on('data', (chunk: Buffer) => {
      lines.push(chunk)
      for (let line = lines.next(); line !== null; line = lines.next()) {
        let message: Record<string, unknown>
        try {
          message = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        if (!acknowledged && message.error) return finish(Response.from(message).error ?? failed(line))
        acknowledged = true
        if (!onLine(message)) return finish(null)
      }
    })
    socket.on('error', () => finish(null))
    socket.on('close', () => finish(null))
    socket.write(`${JSON.stringify(request)}\n`)
  })
}
