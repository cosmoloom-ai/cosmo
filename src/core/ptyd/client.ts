import { connect as open } from '../control_socket'
import { logWarn } from '../store'
import type { Command } from '../term/command'
import { sleep } from '../util/async'
import { processAlive } from '../util/process_alive'
import { appTheme, chosenOptions, type Theme } from '../vt'
import { type CoreInfo, PROTOCOL, readInfo, type SessionInfo } from '.'
import { type Kind, Link, type Receiver } from './ipc'
import { KeptTerminal, type Line } from './kept'
import { KeptWire } from './kept_wire'
import type { Answers, Ask, Order, Told } from './messages'

const CALL_MS = 20_000
const HELLO_MS = 5_000
/** A connection that dropped is made again after these. */
const RETRY_MS = [50, 200, 500, 1000, 1000, 1000, 2000]

/** The core did not answer, or is gone; an error it answers with is a plain one. */
export class Unreachable extends Error {}

/** Connect to the background core of `dir`. Throws when none runs there or it does not answer. */
export async function connect(dir: string): Promise<Client> {
  const info = readInfo(dir)
  if (!info) throw new Unreachable('no background core')
  if (info.protocol !== PROTOCOL) throw new Unreachable(`the background core speaks protocol ${info.protocol} (this app ${PROTOCOL})`)
  const client = new Client(dir, info)
  await client.connect()
  return client
}

interface Call {
  resolve(data: unknown): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

/** The app's side of the background core. A connection that drops is made again, and what was sent meanwhile goes then. */
export class Client implements Line, Receiver {
  private link: Link | null = null
  /** The core knows this app: orders can go. */
  private known = false
  private over = false
  private readonly followed = new Map<number, KeptTerminal | KeptWire>()
  private readonly calls = new Map<number, Call>()
  /** What is to be sent when the connection is back. */
  private waiting: (() => void)[] = []
  private numbers = 0
  private readonly gone = Promise.withResolvers<void>()

  constructor(
    private readonly dir: string,
    private readonly info: CoreInfo
  ) {}

  /** The core is there, or its connection is being made again. */
  get alive(): boolean {
    return !this.over
  }

  /** Cosmo's version that started the core. */
  get version(): string {
    return this.info.version
  }

  async connect(): Promise<void> {
    const socket = await open(this.info.endpoint).catch((e: Error) => {
      throw new Unreachable(`could not reach the background core: ${e.message}`)
    })
    const link = new Link(socket)
    link.trust()
    link.follow(this)
    this.link = link
    try {
      const hello = { op: 'hello', protocol: PROTOCOL, token: this.info.token } as const
      await this.call<Answers['hello']>(HELLO_MS, (id) => link.send({ id, ...hello }))
    } catch (e) {
      link.destroy()
      throw e instanceof Unreachable ? e : new Unreachable(`the background core refused this app: ${(e as Error).message}`)
    }
    this.known = true
    this.setTheme(appTheme())
    for (const one of this.followed.values()) one.follow()
    for (const send of this.waiting.splice(0)) send()
  }

  list(): Promise<SessionInfo[]> {
    return this.ask({ op: 'list' })
  }

  /** Start a program in the core and follow it. */
  async spawn(key: string, meta: Record<string, unknown>, command: Command, cols: number, rows: number, history: Uint8Array | null): Promise<KeptTerminal> {
    const terminal = this.follow(new KeptTerminal(this, ++this.numbers, key, cols, rows))
    const { channel } = terminal
    return this.started(terminal, { op: 'spawn', channel, key, meta, command, cols, rows, options: chosenOptions() }, history ?? undefined)
  }

  /** Start a program on pipes in the core and follow it. */
  async connectTo(key: string, meta: Record<string, unknown>, command: Command, passing: readonly string[]): Promise<KeptWire> {
    const wire = this.follow(new KeptWire(this, ++this.numbers, key, 0))
    return this.started(wire, { op: 'connect', channel: wire.channel, key, meta, command, passing })
  }

  private async started<T extends KeptTerminal | KeptWire>(kept: T, ask: Extract<Ask, { op: 'spawn' | 'connect' }>, bytes?: Uint8Array): Promise<T> {
    try {
      const { pid } = await this.ask(ask, bytes)
      kept.pid = pid
      return kept
    } catch (e) {
      this.leave(kept.channel)
      // It may run all the same.
      if (e instanceof Unreachable) this.order({ op: 'forget', key: kept.key })
      throw e
    }
  }

  /** Follow a session that `list` gave. Its screen comes a moment later; should it be gone by then, the terminal is `lost`. */
  attach({ key, pid }: SessionInfo, cols: number, rows: number): KeptTerminal {
    return this.join(new KeptTerminal(this, ++this.numbers, key, cols, rows), pid)
  }

  /** Follow a wire that `list` gave, from the line after `number` on. `unsure`: what the app before this one sent and never saw arrive. */
  resume({ key, pid }: SessionInfo, number: number, unsure: readonly string[] = []): KeptWire {
    return this.join(new KeptWire(this, ++this.numbers, key, number, [...unsure]), pid)
  }

  setTheme(theme: Theme): void {
    // A new connection says the theme there is by then.
    if (this.known) this.order({ op: 'theme', theme })
  }

  /** End every session and the core; `idle`: only when nothing runs there. False: it goes on. Resolves when all has ended. */
  async shutdown(idle = false): Promise<boolean> {
    if (!(await this.ask({ op: 'shutdown', idle }))) return false
    this.over = true
    await this.gone.promise
    return true
  }

  /** Let go of the core: its sessions go on. */
  close(): void {
    this.over = true
    this.link?.close()
  }

  // What terminals send.

  order(order: Order): void {
    this.whenKnown(() => this.link!.send(order))
  }

  input(channel: number, bytes: Uint8Array): void {
    this.whenKnown(() => this.link!.stream('input', channel, 0, bytes))
  }

  ack(channel: number, seq: number): void {
    if (this.known) this.link!.stream('ack', channel, seq)
  }

  leave(channel: number): void {
    this.followed.delete(channel)
  }

  // What the core says.

  message(message: unknown, bytes: Buffer): void {
    const told = message as Told | null
    if (!told) return
    if (told.op !== 'answer') this.followed.get(told.channel)?.hear(told, bytes)
    else if (told.error === undefined) this.answered(told.id)?.resolve(told.data)
    else this.answered(told.id)?.reject(new Error(told.error))
  }

  stream(kind: Exclude<Kind, 'message'>, channel: number, seq: number, bytes: Buffer): void {
    if (kind === 'output') this.followed.get(channel)?.output(bytes, seq)
  }

  closed(): void {
    const { known } = this
    this.known = false
    for (const one of this.followed.values()) if (one instanceof KeptWire) one.dropped()
    this.failCalls()
    if (this.over) this.gone.resolve()
    else if (known) void this.reconnect()
  }

  private async reconnect(): Promise<void> {
    for (const wait of RETRY_MS) {
      await sleep(wait)
      if (this.over) return
      // The core ended, or another one took its place.
      if (!processAlive(this.info.pid) || readInfo(this.dir)?.token !== this.info.token) break
      if (await this.connect().then(() => true, () => false)) return
    }
    logWarn('background core: the connection did not come back; its sessions ended')
    this.over = true
    this.waiting = []
    this.failCalls()
    for (const one of [...this.followed.values()]) one.lose()
  }

  private follow<T extends KeptTerminal | KeptWire>(kept: T): T {
    this.followed.set(kept.channel, kept)
    return kept
  }

  private join<T extends KeptTerminal | KeptWire>(kept: T, pid: number): T {
    this.follow(kept)
    kept.pid = pid
    if (this.known) kept.follow()
    return kept
  }

  private whenKnown(send: () => void): void {
    if (this.known) send()
    else if (!this.over) this.waiting.push(send)
  }

  private ask<A extends Ask>(ask: A, bytes?: Uint8Array): Promise<Answers[A['op']]> {
    return this.call(CALL_MS, (id) => this.whenKnown(() => this.link!.send({ id, ...ask }, bytes)))
  }

  /** `send` a question with this id; resolves with its answer. */
  private call<T>(limit: number, send: (id: number) => void): Promise<T> {
    if (this.over) return Promise.reject(new Unreachable('the background core is gone'))
    const id = ++this.numbers
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.answered(id)?.reject(new Unreachable('the background core did not answer')), limit)
      this.calls.set(id, { resolve: resolve as Call['resolve'], reject, timer })
      send(id)
    })
  }

  private answered(id: number): Call | null {
    const call = this.calls.get(id)
    if (!call) return null
    clearTimeout(call.timer)
    this.calls.delete(id)
    return call
  }

  private failCalls(): void {
    for (const id of [...this.calls.keys()]) this.answered(id)!.reject(new Unreachable('the background core is gone'))
  }
}
