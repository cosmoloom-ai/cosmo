import { createInterface } from 'node:readline'
import { spawn, type Env } from '../process'
import { reason } from '../util/paths'
import { childEnded, ProcessTree } from './tree'

export type RunFailure = 'not_started' | 'timed_out' | 'cancelled' | 'too_large' | 'failed'

/** Why a run gave no result. `message` is what the program said on stderr (or stdout), when it failed by itself. */
export class RunError extends Error {
  constructor(
    readonly kind: RunFailure,
    message: string,
    /** The exit code of a program that failed. */
    readonly code: number | null = null
  ) {
    super(message)
    this.name = 'RunError'
  }
}

export interface RunOptions {
  cwd: string
  env?: Env
  /** Written to stdin; without it the program reads nothing. */
  input?: string | Uint8Array
  /** Milliseconds; then the program and everything it started are killed. */
  limit?: number
  /** Stop it early, the same way. */
  signal?: AbortSignal
  /** Keep only the last this many bytes of each output, from a line's start (the end of a long log). */
  tail?: number
  /** Kill it when it prints more than this many bytes. */
  max?: number
  /** Called with each line of both outputs as it comes. */
  line?: (text: string) => void
}

export interface Captured {
  /** null: ended by a signal. */
  code: number | null
  success: boolean
  stdout: string
  stderr: string
}

const MAX_OUTPUT = 128 << 20
/** How long the outputs may stay open once the program ended or was killed (a grandchild may hold them). */
const CLOSE_WAIT_MS = 2000

/** Run to the end and return what it printed. `options` may be just the folder. Throws `RunError` when it fails. */
export async function run(program: string, args: readonly string[], options: RunOptions | string): Promise<string> {
  return (await runBytes(program, args, options)).toString('utf8')
}

/** `run` with the bytes as they are (an image is no text). */
export async function runBytes(program: string, args: readonly string[], options: RunOptions | string): Promise<Buffer> {
  const { code, stdout, stderr } = await collect(program, args, typeof options === 'string' ? { cwd: options } : options)
  if (code === 0) return stdout
  throw new RunError('failed', stderr.toString('utf8').trim() || stdout.toString('utf8').trim(), code)
}

/** Run to the end and return both outputs and the exit code, whatever it is. Throws only when there is no exit to report. */
export async function capture(program: string, args: readonly string[], options: RunOptions): Promise<Captured> {
  const { code, stdout, stderr } = await collect(program, args, options)
  return { code, success: code === 0, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8') }
}

function collect(program: string, args: readonly string[], o: RunOptions): Promise<{ code: number | null; stdout: Buffer; stderr: Buffer }> {
  return new Promise((done, fail) => {
    if (o.signal?.aborted) return fail(new RunError('cancelled', 'cancelled'))
    const child = spawn(program, args, { cwd: o.cwd, env: o.env, stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
    const tree = child.pid === undefined ? null : ProcessTree.contain(child.pid, childEnded(child))
    let stopped: RunError | null = null
    let closing: NodeJS.Timeout | undefined

    const stop = (why: RunError): void => {
      if (stopped || child.exitCode !== null || child.signalCode !== null) return
      stopped = why
      tree?.kill()
      closing = setTimeout(finish, CLOSE_WAIT_MS)
    }
    const limit = o.limit === undefined ? undefined : setTimeout(() => stop(new RunError('timed_out', 'timed out')), o.limit)
    const cancel = (): void => stop(new RunError('cancelled', 'cancelled'))
    o.signal?.addEventListener('abort', cancel)

    const tooLarge = (): void => stop(new RunError('too_large', `${program} printed too much`))
    const stdout = new Output(o.tail, o.max ?? MAX_OUTPUT, tooLarge)
    const stderr = new Output(o.tail, o.max ?? MAX_OUTPUT, tooLarge)
    child.stdout?.on('data', (chunk: Buffer) => stdout.add(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.add(chunk))
    if (o.line) for (const output of [child.stdout!, child.stderr!]) createInterface({ input: output, crlfDelay: Infinity }).on('line', o.line)
    // A program that ends without reading closes the pipe: no error here.
    child.stdin?.on('error', () => {}).end(o.input)

    let settled = false
    const settle = (): boolean => {
      if (settled) return false
      settled = true
      clearTimeout(limit)
      clearTimeout(closing)
      o.signal?.removeEventListener('abort', cancel)
      return true
    }
    function finish(): void {
      if (!settle()) return
      tree?.kill()
      child.stdout?.destroy()
      child.stderr?.destroy()
      if (stopped) fail(stopped)
      else done({ code: child.exitCode, stdout: stdout.bytes(), stderr: stderr.bytes() })
    }
    child.on('error', (e) => {
      if (settle()) fail(new RunError('not_started', `could not start ${program}: ${reason(e)}`))
    })
    child.on('exit', () => {
      clearTimeout(limit)
      // What it left running would hold the outputs open. Finding that is slow on Windows, so there only if they stay open.
      if (process.platform !== 'win32') tree?.kill()
      closing ??= setTimeout(finish, CLOSE_WAIT_MS)
    })
    child.on('close', () => {
      tree?.release()
      finish()
    })
  })
}

/** What a program prints, all of it or only its end. */
class Output {
  private chunks: Buffer[] = []
  private size = 0
  private cut = false

  constructor(
    private readonly tail: number | undefined,
    private readonly max: number,
    private readonly tooLarge: () => void
  ) {}

  add(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.size += chunk.length
    if (this.tail === undefined) {
      if (this.size > this.max) this.tooLarge()
      return
    }
    while (this.chunks.length > 0 && this.size - this.chunks[0]!.length >= this.tail) {
      this.size -= this.chunks.shift()!.length
      this.cut = true
    }
  }

  bytes(): Buffer {
    const all = this.chunks.length === 1 ? this.chunks[0]! : Buffer.concat(this.chunks)
    if (this.tail === undefined || (!this.cut && all.length <= this.tail)) return all
    const end = all.subarray(Math.max(0, all.length - this.tail))
    return end.subarray(end.indexOf(10) + 1)
  }
}
