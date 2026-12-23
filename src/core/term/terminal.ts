import { Emitter } from '../util/emitter'
import { chosenOptions, type Theme, type Vt, type VtEvents, type VtOptions } from '../vt'
import { schedule, unschedule, type Work } from '../vt/pump'
import type { ViewMessage } from '../vt/view'
import { Emulation, type Look } from './emulation'
import { restLater } from './rest'
import { Viewer } from './viewer'

/** Output read in one step: well under a millisecond. */
const SLICE = 64 << 10
/** Output that waits to be read: past the first the program has to wait, until less than the second is left. */
const FULL = 256 << 10
const DRAINED = 64 << 10
/** Time one step may spend on a copy of the terminal. */
const COPY_STEP_MS = 1
/** A program that says it draws is believed for so long. */
const DRAWING_MS = 1000

export interface TerminalEvents extends Omit<VtEvents, 'reply'> {
  /** The screen or the state may have changed. */
  change: void
  /** Its program ended (true: well), after its last output; or it went with the background core (`lost`). */
  exit: boolean
}

const PASSED_ON = ['title', 'cwd', 'bell', 'clipboard', 'progress', 'notification', 'command', 'status'] as const

/** Where a drawing starts that `bytes` do not finish (synchronized output); -1: nowhere. */
function unfinished(bytes: Uint8Array): number {
  const output = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
  const start = output.lastIndexOf('\x1b[?2026h')
  return start >= 0 && output.indexOf('\x1b[?2026l', start) < 0 ? start : -1
}

/** Output, or something to do in its place among it. */
type Item = Uint8Array | (() => void)

/** The state of a terminal on its way from the background core. */
export interface Restored {
  cols: number
  rows: number
  /** The pixels of a character: width, height. */
  cell: readonly [number, number]
  /** What brings a fresh emulator there (`Vt.snapshot`). */
  data: Uint8Array
  seq: number
  /** Milliseconds since its last output; null before any. */
  quiet: number | null
}

/** `clear`: history and screen but for the cursor's line. `reset`: the modes a program left behind. */
export type Edit = 'clear' | 'reset'

/**
 * A terminal: its emulator, and those it is shown to. Output is read in small steps that all terminals share fairly, and goes on to
 * the viewers in batches. Where its program runs, the subclasses know.
 */
export abstract class Terminal extends Emitter<TerminalEvents> implements Work {
  /** Its program's process id. */
  abstract readonly pid: number | null
  /** How its program ended; null while it runs. */
  exited: boolean | null = null
  /** It went with the background core. */
  lost = false
  /** Moves whenever the screen or the state may have changed. */
  revision = 1
  protected readonly emulation: Emulation
  /** Bytes of output so far. */
  private seq = 0
  private readonly inbox: Item[] = []
  private unread = 0
  private full = false
  private readonly viewers = new Set<Viewer>()
  /** What listeners ask for meanwhile waits: the emulator may be in the middle of its output. */
  private stepping = false
  private copying: { parts: Generator<void, Buffer>; use(copy: Buffer): void } | null = null
  /** The state has yet to come from the background core. */
  private awaited = false
  private lastOutput: number | null = null
  private drawingSince: number | null = null
  private seen: readonly string[] | null = null

  constructor(cols: number, rows: number, options: VtOptions = chosenOptions()) {
    super()
    this.emulation = new Emulation(cols, rows, options, { follow: (vt) => this.listen(vt), restored: (before) => this.restored(before) })
  }

  /** Bytes for the program. */
  abstract write(bytes: Uint8Array): void
  abstract resize(cols: number, rows: number, cellWidth: number, cellHeight: number): void
  abstract edit(what: Edit): void
  /** Stop the program and everything it started; resolves when it was told to. */
  abstract kill(): Promise<void>
  /** Nobody wants to know more of it: a program that still runs goes. What it showed last can still be read. */
  abstract forget(): void
  /** This app lets go of it. */
  detach(): void {
    this.forget()
  }

  /** An answer of the emulator to its program. */
  protected abstract reply(text: string): void

  /** What is known of the terminal without waking its emulator. */
  get look(): Look {
    return this.emulation.look
  }

  /** The whole emulator. */
  get vt(): Vt {
    return this.emulation.vt
  }

  /** How many it is shown to. */
  get viewed(): number {
    return this.viewers.size
  }

  /** Show the terminal to `send`: the screen first, then what follows. Call `ack` with a message's `seq` once it was read. */
  attach(send: (message: ViewMessage) => void): Viewer {
    const viewer = new Viewer(send, { needScreen: () => schedule(this), remove: (gone) => this.viewers.delete(gone) })
    this.viewers.add(viewer)
    schedule(this)
    return viewer
  }

  /** The screen's lines; the last whole ones while the program is in the middle of drawing. */
  lines(): readonly string[] {
    if (!this.seen || this.settled()) this.seen = this.look.activeLines()
    return this.seen
  }

  /** Milliseconds since the last output; null before any. */
  quietFor(): number | null {
    return this.lastOutput === null ? null : performance.now() - this.lastOutput
  }

  /** The bytes that bring another emulator here. */
  snapshot(): Buffer {
    const parts = this.emulation.copy()
    for (;;) {
      const part = parts.next()
      if (part.done) return part.value
    }
  }

  setTheme(theme: Theme): void {
    this.inTurn(() => {
      this.vt.setTheme(theme)
      this.touched()
    })
  }

  /** Something its state is read from changed. */
  touched(): void {
    this.revision++
    this.emit('change')
  }

  /** Nothing happens in it for a while: its emulator is put away. */
  rest(): void {
    if (this.copying || this.awaited || !this.emulation.ready || this.drawingSince !== null) return
    this.copying = { parts: this.emulation.copy(), use: (copy) => void this.emulation.putAway(copy) }
    schedule(this)
  }

  /** Nobody follows it any more, and nothing more is read; what it shows stays. */
  protected close(): void {
    unschedule(this)
    this.copying = null
    this.inbox.length = this.unread = 0
    this.viewers.clear()
    restLater(this)
  }

  protected push(output: Uint8Array): void {
    this.inbox.push(output)
    this.unread += output.length
    if (!this.full && this.unread > FULL) this.hold((this.full = true))
    schedule(this)
  }

  /** Too much output waits: hold it back. */
  protected hold(_on: boolean): void {}

  /** Do `act` in its place among the output: now when nothing waits. */
  protected inTurn(act: () => void): void {
    if (!this.stepping && !this.inbox.length && !this.copying && !this.awaited && this.emulation.ready) return act()
    this.inbox.push(act)
    schedule(this)
  }

  protected sized(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    this.inTurn(() => {
      const { look } = this
      const before = [look.size(), look.cellSize()].join()
      this.emulation.resize(cols, rows, cellWidth, cellHeight)
      const [width, height] = this.vt.size()
      if ([this.vt.size(), this.vt.cellSize()].join() === before) return
      this.tell({ kind: 'size', cols: width, rows: height })
      this.touched()
    })
  }

  protected ended(success: boolean): void {
    this.inTurn(() => {
      if (this.exited !== null) return
      this.exited = success
      this.tell({ kind: 'exit', success })
      this.emit('exit', success)
      this.touched()
    })
  }

  /** The state comes from the background core: until then nothing is read. */
  protected awaitState(): void {
    this.awaited = true
  }

  /** It is there, or will not come any more. */
  protected arrived(): void {
    this.awaited = false
    schedule(this)
  }

  /** Start over with the state the background core sent. What came before is in it. */
  protected restore({ cols, rows, cell, data, seq, quiet }: Restored): void {
    this.inbox.length = this.unread = 0
    this.copying = null
    this.drawingSince = null
    this.emulation.restore(cols, rows, cell, data)
    this.seq = seq
    this.lastOutput = quiet === null ? null : performance.now() - quiet
    for (const viewer of this.viewers) viewer.needsScreen = true
    this.arrived()
  }

  /** Bytes of our own in the program's output: whoever shows the terminal does the same. */
  protected add(bytes: Uint8Array): void {
    const drawing = unfinished(bytes)
    if (drawing >= 0) {
      // The screen is whole before that: it is what `lines` gives until the drawing is done.
      this.emulation.write(bytes.subarray(0, drawing))
      this.seen = this.vt.activeLines()
      this.drawingSince = performance.now()
    }
    this.emulation.write(bytes.subarray(Math.max(drawing, 0)))
    this.drawingSince = this.vt.drawing() ? (this.drawingSince ?? performance.now()) : null
    this.seq += bytes.length
    for (const viewer of this.viewers) viewer.output(bytes, this.seq)
    restLater(this)
    if (drawing > 0 || this.settled()) this.touched()
  }

  /** Do a little of what waits (called by the pump). */
  step(): boolean {
    this.stepping = true
    try {
      return this.next()
    } finally {
      this.stepping = false
    }
  }

  private next(): boolean {
    const { emulation, inbox } = this
    if (this.awaited) return false
    if (emulation.reading) return emulation.step()
    if (this.copying || this.startScreen()) return this.copyStep()
    // Its emulator comes back first when it was put away.
    if (!inbox.length || emulation.step()) return inbox.length > 0
    if (typeof inbox[0] === 'function') (inbox.shift() as () => void)()
    else this.read()
    return inbox.length > 0
  }

  private listen(vt: Vt): void {
    vt.on('reply', (text) => this.reply(text))
    const emit = this.emit.bind(this) as (name: string, event: unknown) => void
    for (const name of PASSED_ON) vt.on(name, (event: unknown) => emit(name, event))
  }

  private restored(before: Look): void {
    const { look } = this
    restLater(this)
    if (look.title() !== before.title()) this.emit('title', look.title())
    if (look.progress() !== before.progress()) this.emit('progress', look.progress())
    if (look.programStatus() !== before.programStatus()) this.emit('status', look.programStatus())
    const [folder, was] = [look.pwd(), before.pwd()]
    if (folder !== null && folder !== was) this.emit('cwd', folder)
    this.touched()
  }

  private read(): void {
    const parts: Uint8Array[] = []
    for (let room = SLICE; room > 0; ) {
      const next = this.inbox[0]
      if (!next || typeof next === 'function') break
      const part = next.subarray(0, room)
      if (part.length === next.length) this.inbox.shift()
      else this.inbox[0] = next.subarray(room)
      parts.push(part)
      room -= part.length
    }
    const bytes = parts.length === 1 ? parts[0]! : Buffer.concat(parts)
    this.unread -= bytes.length
    this.lastOutput = performance.now()
    this.add(bytes)
    if (this.full && this.unread < DRAINED) this.hold((this.full = false))
  }

  private settled(): boolean {
    return this.drawingSince === null || performance.now() - this.drawingSince > DRAWING_MS
  }

  /** Start on the screen for the viewers that need it, if any does. */
  private startScreen(): boolean {
    if (![...this.viewers].some((viewer) => viewer.needsScreen)) return false
    this.copying = { parts: this.emulation.copy(), use: (copy) => this.showScreen(copy) }
    return true
  }

  /** Work on a copy of the terminal. Nothing else is read meanwhile. */
  private copyStep(): boolean {
    const { parts, use } = this.copying!
    const end = performance.now() + COPY_STEP_MS
    do {
      const part = parts.next()
      if (!part.done) continue
      this.copying = null
      use(part.value)
      break
    } while (performance.now() < end)
    // Someone may have come who needs the screen now.
    return true
  }

  private showScreen(data: Uint8Array): void {
    const [cols, rows] = this.look.size()
    for (const viewer of this.viewers) {
      if (!viewer.needsScreen) continue
      viewer.screen({ kind: 'screen', seq: this.seq, cols, rows, data })
      if (this.exited !== null) viewer.tell({ kind: 'exit', success: this.exited })
    }
  }

  private tell(message: Extract<ViewMessage, { kind: 'size' | 'exit' }>): void {
    for (const viewer of this.viewers) viewer.tell(message)
  }
}
