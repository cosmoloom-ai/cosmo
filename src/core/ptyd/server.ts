import crypto from 'node:crypto'
import fs from 'node:fs'
import type net from 'node:net'
import path from 'node:path'
import { connect, privateFolder, serve } from '../control_socket'
import { writeAtomic } from '../store/files'
import { withLock } from '../store/lock'
import type { Command } from '../term/command'
import { LocalTerminal } from '../term/local'
import type { Viewer } from '../term/viewer'
import { reason } from '../util/paths'
import { VERSION } from '../version'
import { setAppTheme, type Theme } from '../vt'
import type { ViewMessage } from '../vt/view'
import { LocalWire } from '../wire/local'
import type { WireLine } from '../wire/wire'
import { type CoreInfo, infoFile, newEndpoint, PROTOCOL, readInfo, type SessionInfo } from '.'
import { type Kind, Link, type Receiver } from './ipc'
import type { Answers, Ask, Order, Told } from './messages'

/** Without a session that runs and an app that is connected the core stops after this. */
const IDLE_MS = 60_000
/** Who connects says who he is within this. */
const HELLO_WITHIN_MS = 5_000
/** A session that ended and that nobody asked about is forgotten after this. */
const KEEP_ENDED_MS = 3_600_000
/** A larger history is not taken over. */
const MAX_HISTORY = 32 << 20

/** Start the background core of `dir` in this process. Throws when one runs there already. */
export async function run(dir: string, idle = IDLE_MS): Promise<Core> {
  const core = new Core(dir, idle)
  await core.start()
  return core
}

interface Session {
  program: LocalTerminal | LocalWire
  /** How many apps follow it. */
  followers: number
  info: Omit<SessionInfo, 'exited' | 'attached' | 'wire'>
  /** Forgets it some time after it ended. */
  leave?: NodeJS.Timeout
}

export class Core {
  readonly ended: Promise<void>
  private readonly end: () => void
  private readonly token = crypto.randomBytes(32).toString('hex')
  private readonly sessions = new Map<string, Session>()
  private readonly apps = new Set<App>()
  private server: net.Server | null = null
  private info: CoreInfo | null = null
  private alone: NodeJS.Timeout | undefined
  private stopping: Promise<void> | null = null

  constructor(
    private readonly dir: string,
    private readonly idle: number
  ) {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.ended = promise
    this.end = resolve
  }

  async start(): Promise<void> {
    if (process.platform === 'win32') fs.mkdirSync(this.dir, { recursive: true })
    else privateFolder(this.dir)
    const info: CoreInfo = { pid: process.pid, protocol: PROTOCOL, version: VERSION, token: this.token, endpoint: newEndpoint(this.dir) }
    this.server = await serve(info.endpoint, (socket) => new App(socket, this))
    try {
      await claim(this.dir, info)
    } catch (e) {
      this.server.close()
      throw e
    }
    this.info = info
    this.check()
  }

  /** End every session and stop. */
  stop(): Promise<void> {
    return (this.stopping ??= this.stopNow())
  }

  private async stopNow(): Promise<void> {
    clearTimeout(this.alone)
    const { info } = this
    if (info && readInfo(this.dir)?.token === info.token) fs.rmSync(infoFile(this.dir), { force: true })
    await Promise.all([...this.sessions.values()].map(({ program }) => program.kill()))
    for (const { leave } of this.sessions.values()) clearTimeout(leave)
    this.server?.close()
    for (const app of this.apps) app.link.close()
    this.end()
  }

  /** The app that gave `token` may give orders. */
  knows(token: string): boolean {
    const [given, own] = [Buffer.from(token), Buffer.from(this.token)]
    return given.length === own.length && crypto.timingSafeEqual(given, own)
  }

  came(app: App): void {
    this.apps.add(app)
    this.check()
  }

  left(app: App): void {
    this.apps.delete(app)
    this.check()
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()]
      .map(({ info, program, followers }) => ({ ...info, exited: program.exited, attached: followers, wire: program instanceof LocalWire }))
      .sort((a, b) => a.started - b.started || a.key.localeCompare(b.key))
  }

  /** Something runs. */
  get busy(): boolean {
    return [...this.sessions.values()].some(({ program }) => program.exited === null)
  }

  program(key: string): LocalTerminal | LocalWire | null {
    return this.sessions.get(key)?.program ?? null
  }

  spawn({ key, meta, command, cols, rows, options }: Extract<Ask, { op: 'spawn' }>, history: Buffer): LocalTerminal {
    this.checkFree(key)
    const terminal = new LocalTerminal(command, { cols, rows, options, history: history.length > MAX_HISTORY ? null : history })
    this.add(key, meta, command, terminal)
    return terminal
  }

  async connect({ key, meta, command, passing }: Extract<Ask, { op: 'connect' }>): Promise<LocalWire> {
    this.checkFree(key)
    const wire = await LocalWire.start(command, passing, true)
    try {
      this.checkFree(key)
    } catch (e) {
      wire.forget()
      throw e
    }
    this.add(key, meta, command, wire)
    return wire
  }

  private checkFree(key: string): void {
    if (this.program(key)?.exited === null) throw new Error(`session ${key} already runs`)
    if (this.stopping) throw new Error('the background core stops')
  }

  private add(key: string, meta: Record<string, unknown>, command: Command, program: LocalTerminal | LocalWire): void {
    this.forget(key)
    const session: Session = { program, followers: 0, info: { key, pid: program.pid, program: command.program, cwd: command.cwd, started: Date.now(), meta } }
    this.sessions.set(key, session)
    const ended = (): void => this.check(session)
    if (program instanceof LocalWire) program.on('exit', ended)
    else program.on('exit', ended)
    this.check()
  }

  kill(key: string): void {
    void this.program(key)?.kill()
  }

  forget(key: string): void {
    const session = this.sessions.get(key)
    if (!session) return
    clearTimeout(session.leave)
    this.sessions.delete(key)
    session.program.forget()
    this.check()
  }

  setTheme(theme: Theme): void {
    setAppTheme(theme)
    for (const { program } of this.sessions.values()) if (program instanceof LocalTerminal) program.setTheme(theme)
  }

  /** Whether the core is still needed, and `session` when nobody follows it. */
  check(session?: Session): void {
    clearTimeout(this.alone)
    if (!this.apps.size && !this.busy) this.alone = setTimeout(() => void this.stop(), this.idle)
    if (!session) return
    clearTimeout(session.leave)
    const { program, followers, info } = session
    if (program.exited !== null && !followers) session.leave = setTimeout(() => this.forget(info.key), KEEP_ENDED_MS)
  }

  /** An app follows `key` (1), or does no longer (-1). */
  watched(key: string, more: 1 | -1): void {
    const session = this.sessions.get(key)
    if (!session) return
    session.followers += more
    this.check(session)
  }
}

/**
 * Write down that `info` is the core of `dir`. Two that start at the same time both listen (each on a socket of its own); the one
 * that is written down stays.
 */
async function claim(dir: string, info: CoreInfo): Promise<void> {
  for (;;) {
    const other = readInfo(dir)
    if (other && (await answers(other))) throw new Error(`a background core already runs in ${dir}`)
    const mine = withLock(infoFile(dir), () => {
      if (readInfo(dir)?.token !== other?.token) return false
      writeAtomic(infoFile(dir), JSON.stringify(info, null, 2))
      return true
    })
    if (!mine) continue
    if (process.platform !== 'win32') {
      fs.chmodSync(infoFile(dir), 0o600)
      if (other && path.basename(other.endpoint).startsWith('core-')) fs.rmSync(other.endpoint, { force: true })
    }
    return
  }
}

const answers = (info: CoreInfo): Promise<boolean> =>
  connect(info.endpoint).then(
    (socket) => {
      socket.destroy()
      return true
    },
    () => false
  )

/** What an app follows. */
type Channel = { key: string } & ({ terminal: LocalTerminal; viewer: Viewer } | { wire: LocalWire; leave(): void })

/** An app at the other end of a connection. */
class App implements Receiver {
  readonly link: Link
  private known = false
  private readonly channels = new Map<number, Channel>()
  private readonly hello: NodeJS.Timeout

  constructor(
    socket: net.Socket,
    private readonly core: Core
  ) {
    this.link = new Link(socket)
    this.link.follow(this)
    this.hello = setTimeout(() => this.link.destroy(), HELLO_WITHIN_MS)
  }

  message(message: unknown, bytes: Buffer): void {
    const { id, ...said } = (message ?? {}) as { id?: number } & (Ask | Order)
    if (id === undefined) {
      if (this.known) this.order(said as Order)
      return
    }
    const fail = (e: unknown): void => {
      this.say({ op: 'answer', id, error: reason(e) })
      if (!this.known) this.link.close()
    }
    try {
      const data = this.ask(said as Ask, bytes)
      if (data instanceof Promise) data.then((data) => this.say({ op: 'answer', id, data }), fail)
      else this.say({ op: 'answer', id, data })
    } catch (e) {
      fail(e)
    }
  }

  stream(kind: Exclude<Kind, 'message'>, channel: number, seq: number, bytes: Buffer): void {
    const at = this.channels.get(channel)
    if (!at) return
    if ('wire' in at) {
      if (kind === 'input') at.wire.send(bytes.toString())
    } else if (kind === 'input') at.terminal.write(bytes)
    else if (kind === 'ack') at.viewer.ack(seq)
  }

  closed(): void {
    clearTimeout(this.hello)
    this.known = false
    for (const channel of [...this.channels.keys()]) this.leave(channel)
    this.core.left(this)
  }

  private say(told: Told, bytes?: Uint8Array): void {
    this.link.send(told, bytes)
  }

  private ask(ask: Ask, bytes: Buffer): Answers[Ask['op']] | Promise<Answers[Ask['op']]> {
    if (ask.op === 'hello') return this.meet(ask)
    if (!this.known) throw new Error('refused')
    switch (ask.op) {
      case 'list':
        return this.core.list()
      case 'spawn': {
        const terminal = this.core.spawn(ask, bytes)
        this.follow(ask.channel, ask.key, terminal)
        return { pid: terminal.pid }
      }
      case 'connect':
        return this.core.connect(ask).then((wire) => {
          if (this.known) this.join(ask.channel, ask.key, wire, 0)
          return { pid: wire.pid }
        })
      case 'shutdown':
        if (ask.idle && this.core.busy) return false
        void this.core.stop()
        return true
      default:
        throw new Error('the background core does not know this')
    }
  }

  private meet({ protocol, token }: Extract<Ask, { op: 'hello' }>): Answers['hello'] {
    if (protocol !== PROTOCOL) throw new Error(`it speaks protocol ${PROTOCOL}`)
    if (!this.core.knows(token)) throw new Error('refused')
    clearTimeout(this.hello)
    this.known = true
    this.link.trust()
    this.core.came(this)
    return { version: VERSION }
  }

  private order(order: Order): void {
    switch (order.op) {
      case 'attach': {
        const terminal = this.core.program(order.key)
        return terminal instanceof LocalTerminal ? this.follow(order.channel, order.key, terminal) : this.say({ op: 'gone', channel: order.channel })
      }
      case 'resume': {
        const wire = this.core.program(order.key)
        return wire instanceof LocalWire ? this.join(order.channel, order.key, wire, order.number) : this.say({ op: 'gone', channel: order.channel })
      }
      case 'detach':
        return this.leave(order.channel)
      case 'saved': {
        const at = this.channels.get(order.channel)
        return at && 'wire' in at ? at.wire.saved(order.number) : undefined
      }
      case 'resize':
        return this.terminal(order.channel)?.resize(order.cols, order.rows, ...order.cell)
      case 'edit':
        return this.terminal(order.channel)?.edit(order.what)
      case 'kill':
        return this.core.kill(order.key)
      case 'forget':
        return this.core.forget(order.key)
      case 'theme':
        return this.core.setTheme(order.theme)
    }
  }

  private terminal(channel: number): LocalTerminal | null {
    const at = this.channels.get(channel)
    return at && 'terminal' in at ? at.terminal : null
  }

  private follow(channel: number, key: string, terminal: LocalTerminal): void {
    this.channels.set(channel, { key, terminal, viewer: terminal.attach((message) => this.show(channel, terminal, message)) })
    this.core.watched(key, 1)
  }

  /** Follow a wire from the line after `number` on. */
  private join(channel: number, key: string, wire: LocalWire, number: number): void {
    const pass = ({ side, text }: WireLine, number: number): void => this.link.stream('output', channel, number, Buffer.from(side + text))
    const ended = (success: boolean): void => this.say({ op: 'exit', channel, success, said: wire.said })
    const missed = wire.after(number)
    missed.forEach((line, i) => pass(line, wire.number - missed.length + 1 + i))
    this.say({ op: 'current', channel })
    const stops = [wire.on('line', (line) => pass(line, wire.number)), wire.on('exit', ended)]
    if (wire.exited !== null) ended(wire.exited)
    this.channels.set(channel, { key, wire, leave: () => stops.forEach((stop) => stop()) })
    this.core.watched(key, 1)
  }

  private leave(channel: number): void {
    const at = this.channels.get(channel)
    if (!at) return
    this.channels.delete(channel)
    if ('wire' in at) at.leave()
    else at.viewer.detach()
    this.core.watched(at.key, -1)
  }

  private show(channel: number, terminal: LocalTerminal, message: ViewMessage): void {
    switch (message.kind) {
      case 'output':
        return this.link.stream('output', channel, message.seq, message.data)
      case 'screen': {
        const { kind: _, data, ...screen } = message
        return this.say({ op: 'screen', channel, ...screen, cell: terminal.look.cellSize(), quiet: terminal.quietFor() }, data)
      }
      case 'size':
        return this.say({ op: 'size', channel, cols: message.cols, rows: message.rows, cell: terminal.look.cellSize() })
      case 'exit':
        return this.say({ op: 'exit', channel, success: message.success })
    }
  }
}
