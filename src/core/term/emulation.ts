import { promisify } from 'node:util'
import { deflateRaw, inflateRawSync } from 'node:zlib'
import { appTheme, Vt, type VtOptions } from '../vt'

const pack = promisify(deflateRaw)

/** Bytes of a snapshot read in one step. */
const SLICE = 64 << 10
/** A larger snapshot (one with many images) is not worth packing. */
const MAX_PACKED = 16 << 20

/** What can be told about a terminal without its emulator. */
const LOOK = ['title', 'programStatus', 'progress', 'pwd', 'size', 'cellSize', 'altScreen', 'activeLines'] as const
export type Look = Pick<Vt, (typeof LOOK)[number]>

/** Not written where the emulator is at hand: the function would hold on to it. */
const always = <T>(value: T) => (): T => value

/** What a terminal looks like now, for later. */
const lookOf = (vt: Look): Look => Object.fromEntries(LOOK.map((name) => [name, always(vt[name]())])) as unknown as Look

export interface Listeners {
  /** Listen to a new emulator. */
  follow(vt: Vt): void
  /** What `restore` was given was read; `before`: how the terminal was. */
  restored(before: Look): void
}

/**
 * The emulator of a terminal. It comes back from a snapshot in small steps, and is put away packed while nothing happens in the
 * terminal: a long history takes 15 MB unpacked, and less than one packed.
 */
export class Emulation {
  /** null while it is packed. */
  private live: Vt | null
  /** What is left to read of a snapshot. */
  private unread: Uint8Array | null = null
  private before: Look | null = null
  private packed: { look: Look; data: Buffer } | null = null
  private version = 0

  constructor(
    cols: number,
    rows: number,
    private readonly options: VtOptions,
    private readonly listeners: Listeners
  ) {
    this.live = this.fresh(cols, rows)
    listeners.follow(this.live)
  }

  /** The emulator as it is after everything it was given. */
  get vt(): Vt {
    this.unpack()
    while (this.step());
    return this.live!
  }

  /** The same, without waking it. */
  get look(): Look {
    return this.packed?.look ?? this.vt
  }

  /** A snapshot is half read. */
  get reading(): boolean {
    return this.unread !== null
  }

  /** The emulator is there at once: neither packed nor half read. */
  get ready(): boolean {
    return !this.packed && !this.unread
  }

  write(bytes: Uint8Array): void {
    this.version++
    this.vt.write(bytes)
  }

  resize(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    this.version++
    this.vt.resize(cols, rows, cellWidth, cellHeight)
  }

  /** Start over with what a snapshot holds; `step` reads it. */
  restore(cols: number, rows: number, [cellWidth, cellHeight]: readonly [number, number], data: Uint8Array): void {
    this.before ??= lookOf(this.packed?.look ?? this.live!)
    this.load(cols, rows, cellWidth, cellHeight, data)
  }

  private load(cols: number, rows: number, cellWidth: number, cellHeight: number, data: Uint8Array): void {
    this.packed = null
    this.version++
    this.live?.dispose()
    this.live = this.fresh(cols, rows)
    this.live.resize(cols, rows, cellWidth, cellHeight)
    this.unread = data
  }

  /** Get ready, a step at a time. Returns whether that was work. */
  step(): boolean {
    if (this.packed) {
      this.unpack()
      return true
    }
    if (!this.unread) return false
    const vt = this.live!
    vt.write(this.unread.subarray(0, SLICE))
    this.unread = this.unread.length > SLICE ? this.unread.subarray(SLICE) : null
    if (!this.unread) {
      const { before } = this
      this.before = null
      // Only now: answers to what the snapshot asks are nobody's.
      this.listeners.follow(vt)
      // One that was only packed is what it was.
      if (before) this.listeners.restored(before)
    }
    return true
  }

  /** The bytes that bring another emulator here, a part at a time. Nothing may be written meanwhile. */
  *copy(): Generator<void, Buffer> {
    if (this.packed) return inflateRawSync(this.packed.data)
    return yield* this.vt.snapshotParts()
  }

  /** Put the emulator away; `copy` is the one just made of it. */
  async putAway(copy: Buffer): Promise<void> {
    if (this.packed || copy.length > MAX_PACKED) return
    const { version } = this
    const data = await pack(copy, { level: 1 })
    if (version !== this.version) return
    const vt = this.live!
    this.packed = { look: lookOf(vt), data }
    this.live = null
    vt.dispose()
  }

  private unpack(): void {
    if (!this.packed) return
    const { look, data } = this.packed
    this.load(...look.size(), ...look.cellSize(), inflateRawSync(data))
  }

  private fresh(cols: number, rows: number): Vt {
    const vt = new Vt(cols, rows, this.options)
    vt.setTheme(appTheme())
    return vt
  }
}
