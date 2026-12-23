import fs from 'node:fs'
import { createRequire } from 'node:module'
import type { Socket } from 'node:net'
import type { IPty } from 'node-pty'
import { ProcessTree } from '../process'
import { endProgram, signal } from '../process/end'
import { sleep } from '../util/async'
import type { Command } from './command'

const WINDOWS = process.platform === 'win32'
/** A program that does not read its input is offered it again after so long, at most. */
const INPUT_RETRY_MS = 50
/** After the program ended, its terminal closes once no output came for so long… */
const LAST_OUTPUT_MS = 100
/** …or after this, when another process keeps writing to it. */
const LAST_OUTPUT_AT_LATEST_MS = 2000

const TOLD_CHECK_MS = 10

let library: typeof import('node-pty') | null = null
/** node-pty, loaded with the first terminal. */
export const loadLibrary = (): typeof import('node-pty') => (library ??= createRequire(import.meta.url)('node-pty') as typeof import('node-pty'))

export interface PtyEvents {
  output(bytes: Uint8Array): void
  /** After its last output. */
  exit(success: boolean): void
}

/** The programs whose end node-pty has not told yet. */
const running = new Set<Pty>()

/**
 * Resolves when node-pty has nothing left to tell, or after `within` milliseconds; whether it has nothing. A program that ends while this
 * process is being taken apart makes node-pty call into what is no longer there, and that is a crash.
 */
export async function allToldOf(within: number): Promise<boolean> {
  const end = performance.now() + within
  const isQuiet = (): boolean => ![...running].some((pty) => !pty.isTold())
  while (!isQuiet() && performance.now() < end) await sleep(TOLD_CHECK_MS)
  return isQuiet()
}

/** A program in a terminal of this process. */
export class Pty {
  readonly pid: number
  private readonly pty: IPty
  private readonly tree: ProcessTree
  private readonly input: Input | null
  private ended = false
  private grid: string

  constructor({ program, file, args, cwd, env }: Command, cols: number, rows: number, events: PtyEvents) {
    const options = { name: 'xterm-256color', cols, rows, cwd, env, encoding: null }
    try {
      this.pty = loadLibrary().spawn(file, WINDOWS ? commandLine(args) : args, options)
    } catch (e) {
      throw new Error(`${program} did not start: ${(e as Error).message}`, { cause: e })
    }
    running.add(this)
    this.pid = this.pty.pid
    this.grid = `${cols}x${rows}`
    this.tree = ProcessTree.contain(this.pid)
    this.input = WINDOWS ? null : new Input(this.pty)
    this.pty.onData((data) => events.output(typeof data === 'string' ? Buffer.from(data) : data))
    if (!WINDOWS) keepLastOutput(this.pty)
    this.pty.onExit(({ exitCode, signal }) => {
      this.ended = true
      running.delete(this)
      // What it left in its group goes with it, while the group's id is still theirs.
      this.tree.kill()
      events.exit(exitCode === 0 && !signal)
    })
  }

  /** node-pty knows of its end. On Unix it says so to others only after the last output, some 0.3 s later. */
  isTold(): boolean {
    return this.ended || (!WINDOWS && !!(this.pty as UnixPty)._boundClose)
  }

  /** Bytes for the program. Never waits for it to read them. */
  write(bytes: Uint8Array): void {
    if (this.ended) return
    if (this.input) this.input.write(bytes)
    else this.pty.write(Buffer.from(bytes))
  }

  resize(cols: number, rows: number): void {
    const grid = `${cols}x${rows}`
    if (this.ended || grid === this.grid) return
    this.grid = grid
    try {
      this.pty.resize(cols, rows)
    } catch {
      // It ended a moment ago.
    }
  }

  /** Hold the output back: the program waits once the system's buffer is full. */
  pause(on: boolean): void {
    if (on) this.pty.pause()
    else this.pty.resume()
  }

  /**
   * Stop the program and everything it started, as closing a terminal window does: a hangup, and what is left a moment later is
   * killed. Resolves when that is done.
   */
  async kill(): Promise<void> {
    if (this.ended) return
    const ask = (group: number | undefined): void => {
      signal(this.pid, 'SIGHUP')
      if (group && group !== this.pid) signal(-group, 'SIGHUP')
    }
    await endProgram({ pid: this.pid, tree: this.tree, ask, hasEnded: () => this.ended })
  }
}

/** The parts of node-pty's Unix terminal its API does not show. */
type UnixPty = IPty & { readonly fd: number; readonly _socket: Socket; readonly _boundClose?: boolean }

/**
 * What a program is to read, written as it takes it. (node-pty's own queue asks again without a pause and keeps a processor busy
 * while a program does not read.)
 */
class Input {
  private readonly queue: Uint8Array[] = []
  private wait = 0
  private waiting = false

  constructor(private readonly pty: IPty) {}

  write(bytes: Uint8Array): void {
    if (!bytes.length) return
    this.queue.push(bytes)
    if (!this.waiting) this.send()
  }

  private send(): void {
    const { fd, _socket: socket } = this.pty as UnixPty
    this.waiting = false
    while (this.queue.length) {
      // Once it is closed the number may belong to another file.
      if (socket.destroyed) return void (this.queue.length = 0)
      const next = this.queue[0]!
      let written = 0
      try {
        written = fs.writeSync(fd, next)
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EAGAIN') return void (this.queue.length = 0)
      }
      if (!written) return this.later()
      this.wait = 0
      if (written === next.length) this.queue.shift()
      else this.queue[0] = next.subarray(written)
    }
  }

  private later(): void {
    this.waiting = true
    setTimeout(() => this.send(), this.wait)
    this.wait = Math.min(this.wait * 2 + 1, INPUT_RETRY_MS)
  }
}

/** node-pty closes the terminal 200 ms after its program ended, also when output was not read yet: here it waits for that. */
function keepLastOutput(pty: IPty): void {
  const { _socket: socket } = pty as UnixPty
  const close = socket.destroy.bind(socket)
  let read = 0
  socket.on('data', () => read++)
  socket.destroy = () => {
    const end = performance.now() + LAST_OUTPUT_AT_LATEST_MS
    const wait = (before: number): void => {
      setTimeout(() => {
        const quiet = read === before && !socket.isPaused()
        if (quiet || performance.now() > end) close()
        else wait(read)
      }, LAST_OUTPUT_MS)
    }
    wait(read)
    return socket
  }
}

/** Arguments as one line that Windows programs split into the same arguments. */
export const commandLine = (args: readonly string[]): string =>
  args.map((arg) => (/^[^\s"]+$/.test(arg) ? arg : `"${arg.replace(/(\\*)("|$)/g, (_, slashes: string, quote: string) => slashes + slashes + (quote && '\\"'))}"`)).join(' ')
