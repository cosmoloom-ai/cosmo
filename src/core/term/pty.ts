import fs from 'node:fs'
import { createRequire } from 'node:module'
import type { Socket } from 'node:net'
import type { IPty } from 'node-pty'
import { ProcessTree } from '../process'
import { endProgram, signal } from '../process/end'
import { type Process, processTable } from '../process_table'
import { logWarn } from '../store/log'
import { sleep } from '../util/async'
import { reason } from '../util/paths'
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
 * Windows: the end of the last program that was to be stopped. They are stopped one after the other: on every end node-pty 1.1 changes its
 * list of terminals in a thread of its own and without a lock, and two ends at once crash this process with all that runs in it.
 */
let lastEnd = Promise.resolve()
/** One that does not end keeps the next ones waiting no longer than this. */
const TURN_MS = 3_000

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
  private readonly over: (success: boolean) => void
  /** When it was started: between these two (Unix milliseconds). */
  private readonly spawned: readonly [number, number]
  private ended = false
  private closed = false
  private grid: string

  /** `below`: the terminal shows something already, and the program starts where its cursor is. Windows would clear it. */
  constructor({ program, file, args, cwd, env, verbatim }: Command, cols: number, rows: number, events: PtyEvents, below = false) {
    // The console that comes with node-pty: that of Windows stays for ever after its program, and tells of the end a second late.
    const options = { name: 'xterm-256color', cols, rows, cwd, env, encoding: null, conptyInheritCursor: below, useConptyDll: true }
    const from = Date.now()
    try {
      this.pty = loadLibrary().spawn(file, !WINDOWS ? args : verbatim ? args.join(' ') : commandLine(args), options)
    } catch (e) {
      // Its console was there before it.
      if (WINDOWS) void endConsole(from, Date.now())
      throw new Error(`${program} did not start: ${(e as Error).message}`, { cause: e })
    }
    this.spawned = [from, Date.now()]
    running.add(this)
    this.pid = this.pty.pid
    this.grid = `${cols}x${rows}`
    this.tree = ProcessTree.guard(this.pid, () => this.isTold())
    this.input = WINDOWS ? null : new Input(this.pty)
    this.over = (success) => {
      if (this.ended) return
      this.ended = true
      // What it left in its group goes with it, while the group's id is still theirs.
      this.tree.kill()
      events.exit(success)
    }
    this.pty.onData((data) => {
      if (!this.ended) events.output(typeof data === 'string' ? Buffer.from(data) : data)
    })
    if (WINDOWS) this.hearOfEnd(this.pty as WindowsPty)
    else keepLastOutput(this.pty)
    this.pty.onExit(({ exitCode, signal }) => {
      running.delete(this)
      this.over(exitCode === 0 && !signal)
    })
  }

  /** On Windows node-pty tells of the end only once everything that the program started has left the terminal. */
  private hearOfEnd({ _agent: agent, _socket: socket }: WindowsPty): void {
    const told = agent._$onProcessExit.bind(agent)
    agent._$onProcessExit = (code) => {
      told(code)
      running.delete(this)
      afterLastOutput(socket, () => {
        this.over(code === 0)
        void this.closeConsole()
      })
    }
  }

  /** node-pty knows of its end. It says so to others only after the last output, some 0.3 s later on Unix. */
  isTold(): boolean {
    return WINDOWS ? (this.pty as WindowsPty)._agent.exitCode !== undefined : this.ended || !!(this.pty as UnixPty)._boundClose
  }

  /** Bytes for the program. Never waits for it to read them. */
  write(bytes: Uint8Array): void {
    if (this.ended) return
    if (this.input) this.input.write(bytes)
    // node-pty would keep it until the program prints something.
    else (this.pty as WindowsPty)._agent.inSocket.write(bytes)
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
    if (!WINDOWS) return endProgram({ pid: this.pid, tree: this.tree, ask, hasEnded: () => this.ended })
    await this.endInTurn()
    // Nobody waits for more output of what was killed.
    this.over(false)
    await this.closeConsole()
  }

  /** Windows: ends the program when it is its turn (`lastEnd`). What it started goes right after it, with `tree`. */
  private async endInTurn(): Promise<void> {
    await (lastEnd = lastEnd.then(async () => {
      if (!this.isTold()) signal(this.pid, 'SIGKILL')
      for (let waited = 0; !this.isTold() && waited < TURN_MS; waited += TOLD_CHECK_MS) await sleep(TOLD_CHECK_MS)
    }))
  }

  /** Windows: what the program left in its terminal ends with that, as when a console window is closed. */
  private async closeConsole(): Promise<void> {
    if (this.closed) return
    this.closed = true
    // It finds what the program started by the program.
    await this.tree.kill()
    const { _agent: agent, _socket: socket } = this.pty as WindowsPty
    agent.inSocket.destroy()
    agent._ptyNative.kill(agent._pty, true)
    // Once the program ended node-pty has lost the console.
    if (!socket.destroyed) await endConsole(...this.spawned)
    // The thread that reads the output.
    agent._conoutSocketWorker.dispose()
  }
}

/**
 * Windows: ends the console of a terminal that was started between these two (Unix milliseconds), and with it what is still in it.
 * node-pty cannot once the program has ended.
 */
async function endConsole(from: number, to: number): Promise<void> {
  try {
    const table = await processTable(0)
    const consoles = table.children(process.pid).map((pid) => table.get(pid)!).filter(({ name }) => /^OpenConsole/i.test(name))
    // It is started right before the program in it: that of a terminal that still runs is never touched, whatever the clock says.
    const consoleOf = ({ started }: Process): Process | undefined =>
      consoles.filter((one) => one.started <= started).sort((a, b) => b.started - a.started)[0]
    const others = [...running].map(({ pid }) => table.get(pid)).map((program) => program && consoleOf(program))
    for (const one of consoles) if (one.started >= from && one.started <= to && !others.includes(one)) signal(one.pid, 'SIGKILL')
  } catch (e) {
    logWarn(`a console was not closed: ${reason(e)}`)
  }
}

/** The parts of node-pty's Unix terminal its API does not show. */
type UnixPty = IPty & { readonly fd: number; readonly _socket: Socket; readonly _boundClose?: boolean }

/** The same of its Windows terminal. */
type WindowsPty = IPty & {
  readonly _socket: Socket
  readonly _agent: {
    _$onProcessExit(code: number): void
    readonly exitCode: number | undefined
    readonly inSocket: Socket
    readonly _pty: number
    readonly _ptyNative: { kill(console: number, own: boolean): void }
    readonly _conoutSocketWorker: { dispose(): void }
  }
}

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
  socket.destroy = () => {
    afterLastOutput(socket, close)
    return socket
  }
}

/** Calls `then` once nothing more came for a moment. */
function afterLastOutput(socket: Socket, then: () => void): void {
  const end = performance.now() + LAST_OUTPUT_AT_LATEST_MS
  let read = 0
  socket.on('data', () => read++)
  const wait = (before: number): void => {
    setTimeout(() => {
      const quiet = read === before && !socket.isPaused()
      if (quiet || performance.now() > end) then()
      else wait(read)
    }, LAST_OUTPUT_MS)
  }
  wait(read)
}

/** Arguments as one line that Windows programs split into the same arguments. */
export const commandLine = (args: readonly string[]): string =>
  args.map((arg) => (/^[^\s"]+$/.test(arg) ? arg : `"${arg.replace(/(\\*)("|$)/g, (_, slashes: string, quote: string) => slashes + slashes + (quote && '\\"'))}"`)).join(' ')
