import { type ChildProcess, spawn } from 'node:child_process'
import { childEnded, ProcessTree } from '../process'
import { endProgram, signal } from '../process/end'
import type { Command } from '../term/command'
import { sleep } from '../util/async'
import { reason } from '../util/paths'
import { Lines } from './lines'
import { Wire, type WireLine } from './wire'

const WINDOWS = process.platform === 'win32'
/** An agent whose input closed saves its conversation and ends by itself within this. */
const ENDS_BY_ITSELF_MS = 1000
/** After the program ended its output may be held open by what it started, for so long. */
const LAST_OUTPUT_MS = 1000
/** What is kept of its stderr. */
const SAID = 4000
/** So much that nobody has saved yet, and the program has to wait until less than half of it is left. */
const FULL = 128 << 20

/** A program of this process on pipes. */
export class LocalWire extends Wire {
  readonly pid: number
  readonly kept = false
  private readonly child: ChildProcess
  private readonly tree: ProcessTree
  /** The lines nobody has saved yet, for who comes later; the first has the number `first`. */
  private log: WireLine[] = []
  private first = 1
  private size = 0
  private held = false

  /**
   * `passing`: how lines begin that are only pieces. `keeps`: it is the background core's, so lines wait until they are saved, and those
   * that are sent are told like the others. Rejects when the program does not start.
   */
  static async start(command: Command, passing: readonly string[], keeps = false): Promise<LocalWire> {
    const { file, args, cwd, env, verbatim } = command
    const child = spawn(file, args, { cwd, env, stdio: 'pipe', windowsHide: true, detached: !WINDOWS, windowsVerbatimArguments: verbatim })
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (e) => reject(new Error(`${command.program} did not start: ${reason(e)}`, { cause: e })))
    })
    return new LocalWire(child, passing, keeps)
  }

  private constructor(
    child: ChildProcess,
    private readonly passing: readonly string[],
    private readonly keeps: boolean
  ) {
    super()
    this.child = child
    this.pid = child.pid!
    this.tree = ProcessTree.guard(this.pid, childEnded(child))
    const lines = new Lines((text) => this.heard(text))
    child.stdout!.on('data', (chunk: Buffer) => lines.add(chunk))
    child.stderr!.on('data', (chunk: Buffer) => (this.said = (this.said + chunk.toString()).slice(-SAID)))
    // It closed its input or ended: its end says so.
    child.stdin!.on('error', () => {})
    child.on('error', () => {})
    let closing: NodeJS.Timeout | undefined
    child.once('exit', () => {
      // What it left in its group goes with it, while the group's id is still theirs.
      this.tree.kill()
      closing = setTimeout(() => {
        child.stdout!.destroy()
        child.stderr!.destroy()
      }, LAST_OUTPUT_MS)
    })
    child.once('close', (code, by) => {
      clearTimeout(closing)
      lines.end()
      this.ended(code === 0 && !by)
    })
  }

  send(text: string): void {
    if (this.hasEnded()) return
    const line: WireLine = { side: '>', text }
    this.count(line)
    // Who follows it from elsewhere counts it, too.
    if (this.keeps) this.emit('line', line)
    this.child.stdin!.write(`${text}\n`)
  }

  /** The lines after `number` that are still there. */
  after(number: number): readonly WireLine[] {
    return this.log.slice(Math.max(0, number + 1 - this.first))
  }

  saved(number: number): void {
    const gone = this.log.splice(0, Math.max(0, number + 1 - this.first))
    this.first += gone.length
    for (const { text } of gone) this.size -= text.length
    if (this.held && this.size < FULL / 2) this.hold(false)
  }

  async kill(): Promise<void> {
    if (this.hasEnded()) return
    this.child.stdin!.end()
    for (let waited = 0; waited < ENDS_BY_ITSELF_MS && !this.hasEnded(); waited += 25) await sleep(25)
    await endProgram({ pid: this.pid, tree: this.tree, ask: () => signal(this.pid, 'SIGTERM'), hasEnded: () => this.hasEnded() })
  }

  forget(): void {
    void this.kill()
  }

  detach(): void {
    this.forget()
  }

  private hasEnded(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  private heard(text: string): void {
    const line: WireLine = { side: this.passing.some((start) => text.startsWith(start)) ? '~' : '<', text }
    if (line.side === '<') this.count(line)
    this.emit('line', line)
  }

  private count(line: WireLine): void {
    this.number++
    if (!this.keeps) return
    this.log.push(line)
    this.size += line.text.length
    // Only what an agent says without an app there to save it can be so much.
    if (!this.held && this.size > FULL) this.hold(true)
  }

  private hold(on: boolean): void {
    this.held = on
    if (on) this.child.stdout!.pause()
    else this.child.stdout!.resume()
  }
}
