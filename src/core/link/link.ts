import type { Protocol } from '../providers'
import { parse } from '../session/json'
import type { Deliver } from '../session/reader'
import type { LeftCommand } from '../session/types'
import { logWarn } from '../store'
import { Emitter } from '../util/emitter'
import { fields, num, oneOf, strs } from '../util/fields'
import type { Wire, WireLine } from '../wire/wire'
import { AcpAdapter, acpState } from './acp'
import type { Adapter, Change, Opening } from './adapter'
import { ClaudeAdapter, CLAUDE_PASSING, claudeState } from './claude'
import { CodexAdapter, CODEX_PASSING, codexState } from './codex'

/** A conversation as it is saved with the chat: what was read of it, and what its adapter remembers. */
export interface SavedLink {
  protocol: Protocol
  /** The number of the last line whose meaning is in the chat. */
  seen: number
  /** What was sent after it and may not have arrived. */
  sent: string[]
  state: object
}

export const SavedLink = {
  /** Null for what is no saved conversation. */
  from(raw: unknown): SavedLink | null {
    const f = fields(raw)
    if (typeof f.state !== 'object' || f.state === null) return null
    return { protocol: oneOf(f.protocol, ['claude', 'codex', 'acp'] as const, 'acp'), seen: num(f.seen, 0), sent: strs(f.sent), state: f.state }
  }
}

/** How lines begin that are only pieces of what comes whole later. */
export const PASSING: Record<Protocol, readonly string[]> = { claude: CLAUDE_PASSING, codex: CODEX_PASSING, acp: [] }

/** What comes in within this time reaches the chat together: words come one by one. */
const TOGETHER_MS = 40

function adapterOf(protocol: Protocol, saved: object | null, put: (text: string) => void): Adapter {
  switch (protocol) {
    case 'claude':
      return new ClaudeAdapter({ ...claudeState(), ...saved }, put)
    case 'codex':
      return new CodexAdapter({ ...codexState(), ...saved }, put)
    case 'acp':
      return new AcpAdapter({ ...acpState(), ...saved }, put)
  }
}

/** Cosmo's conversation with a running agent: what the agent says becomes chat and signals, and what Cosmo wants reaches it. */
export class Link extends Emitter<{ change: void; exit: boolean }> {
  private readonly adapter: Adapter
  private deliver: Deliver | null = null
  private timer: NodeJS.Timeout | undefined
  /** As of the last delivery: what is in the chat. `state`: null while it is the adapter's own. */
  private readonly told: { seen: number; sent: string[]; state: object | null }
  private fresh = true
  /** What it was at then. */
  private was: { in_turn: boolean; helpers: readonly string[]; left: readonly LeftCommand[]; goes_on: boolean } = { in_turn: false, helpers: [], left: [], goes_on: false }
  private readonly born = performance.now()
  /** When the agent said something last. */
  private heard_at = this.born

  constructor(
    readonly protocol: Protocol,
    readonly wire: Wire,
    saved: SavedLink | null = null
  ) {
    super()
    this.told = { seen: saved?.seen ?? 0, sent: saved?.sent ?? [], state: null }
    this.adapter = adapterOf(protocol, saved && structuredClone(saved.state), (text) => wire.send(text))
    this.adapter.missed()
    wire.on('line', (line) => this.line(line))
    wire.on('gap', () => this.adapter.missed())
    wire.on('exit', (success) => {
      this.pass()
      this.emit('exit', success)
    })
  }

  /** Whoever follows the conversation, from here on. */
  start(deliver: Deliver): void {
    this.deliver = deliver
    this.pass()
  }

  stop(): void {
    this.pass()
    this.deliver = null
  }

  // ---- as it is ----

  /** The session is there and takes messages. */
  get isOpen(): boolean {
    return this.adapter.isOpen
  }

  /** A turn is over once what was said in it is in the chat. */
  get inTurn(): boolean {
    return this.adapter.inTurn || (this.timer !== undefined && this.was.in_turn)
  }

  /** What the agent has helpers of its own do, also when its turn is over. Like a turn, their work is over once that is in the chat. */
  get helpers(): readonly string[] {
    if (this.wire.exited !== null) return []
    return this.timer === undefined ? this.adapter.helpers : this.was.helpers
  }

  /** Commands it left running when its turn was over. */
  get leftRunning(): readonly LeftCommand[] {
    if (this.wire.exited !== null) return []
    return this.timer === undefined ? this.adapter.leftRunning : this.was.left
  }

  /** Something of that is done, and the agent is to begin a turn by itself for it. */
  get goesOn(): boolean {
    return this.adapter.goesOn || (this.timer !== undefined && this.was.goes_on)
  }

  /** It is in a turn of which it will not say the end. */
  get endsQuietly(): boolean {
    return this.wire.exited === null && this.adapter.endsQuietly
  }

  /** For the record of the session. What came in since the last delivery is not in the chat yet, and not in here. */
  toJSON(): SavedLink {
    const { seen, sent, state } = this.told
    return { protocol: this.protocol, seen, sent, state: state ?? this.adapter.state }
  }

  /** The record of the session that had `seen` in it is on disk. */
  wasSaved(seen: number): void {
    this.wire.saved(seen)
  }

  /** The agent's own record of the session, where it says which file that is. */
  get record(): string | null {
    return this.adapter.record
  }

  /** The end of what the program said beside the conversation. */
  get said(): string {
    return this.wire.said
  }

  // ---- its program, asked as a terminal is ----

  /** How it ended; null while it runs. */
  tryWait = (): boolean | null => this.wire.exited
  /** It went with the background core. */
  lost = (): boolean => this.wire.lost
  isKept = (): boolean => this.wire.kept
  pid = (): number | null => this.wire.pid
  kill = (): void => void this.wire.kill()
  forget = (): void => this.wire.forget()
  detach = (): void => this.wire.detach()
  /** Milliseconds since it was started. */
  age = (): number => performance.now() - this.born
  /** How long nothing came from it. */
  quietFor = (): number => performance.now() - this.heard_at

  // ---- what Cosmo wants ----

  open(opening: Opening): void {
    this.act((adapter) => adapter.open(opening))
  }

  send(text: string): void {
    this.act((adapter) => adapter.send(text))
  }

  interrupt(): void {
    this.act((adapter) => adapter.interrupt())
  }

  /** `why`: what the agent reads with a no, if it takes words. */
  answer(request: string, allow: boolean, why?: string): void {
    this.act((adapter) => adapter.answer(request, allow, why))
  }

  reply(request: string, text: string | null): void {
    this.act((adapter) => adapter.reply(request, text))
  }

  /** Nothing came from it for a while: such a turn is over. */
  wentQuiet(): void {
    this.act((adapter) => adapter.wentQuiet())
  }

  waitsFor(request: string): boolean {
    return this.wire.exited === null && this.adapter.waitsFor(request)
  }

  can(change: Change): boolean {
    return this.wire.exited === null && this.adapter.can(change)
  }

  change(change: Change): void {
    this.act((adapter) => adapter.change(change))
  }

  private act(what: (adapter: Adapter) => void): void {
    if (this.wire.exited !== null) return
    this.keepTold()
    what(this.adapter)
    this.pass()
  }

  // ---- what comes in ----

  private line({ side, text }: WireLine): void {
    const message = parse(text)
    // Some agents print a notice of their own among the messages.
    if (!message) return logWarn(`not a message of the ${this.protocol} protocol: ${text.slice(0, 200)}`)
    this.keepTold()
    if (side === '>') this.adapter.recall(message)
    else {
      this.heard_at = performance.now()
      this.adapter.heard(message)
    }
    this.timer ??= setTimeout(() => this.pass(), TOGETHER_MS)
  }

  /** What the adapter hears now is not in the chat yet: keep what it remembered until it is. */
  private keepTold(): void {
    if (this.fresh) this.told.state = structuredClone(this.adapter.state)
    this.fresh = false
  }

  /** Hand over what came in. The chat and what is remembered of the conversation move together, so that one saved record holds both. */
  private pass(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.deliver) return
    Object.assign(this.told, { seen: this.wire.number, sent: [...this.wire.unsure], state: null })
    this.fresh = true
    this.was = { in_turn: this.adapter.inTurn, helpers: this.adapter.helpers, left: this.adapter.leftRunning, goes_on: this.adapter.goesOn }
    const { out } = this.adapter
    const [ops, signals] = [out.takeOps(), out.takeSignals()]
    if (ops.length > 0 || signals.length > 0) this.deliver(ops, signals)
    this.emit('change')
  }
}
