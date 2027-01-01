import { spawn, type ChildProcess } from 'node:child_process'
import { now } from '../model'
import { childEnded, childEnv, ProcessTree, type Env } from '../process'
import { reason } from '../util/paths'
import type { PrecheckResult } from './types'

export const DEFAULT_TIMEOUT_SECS = 120
export const MAX_TIMEOUT_SECS = 1800
/** Bytes kept from the end of each output. */
const TAIL_BYTES = 8 * 1024
/** How long the outputs may stay open once the command ended. */
const CLOSE_WAIT_MS = 2000

export const clampTimeout = (secs: number): number => Math.min(Math.max(1, Math.floor(secs)), MAX_TIMEOUT_SECS)

/**
 * The precheck of a scheduled run: one shell command in the run's folder, before the agent starts. It gets no input. At the
 * time limit it is stopped with everything it started, and what it left running goes when it ends.
 */
export async function run(command: string, cwd: string, env: Env, timeoutSecs: number): Promise<PrecheckResult> {
  const [started_at, began] = [now(), performance.now()]
  // On Unix it leads a process group of its own, which `ProcessTree` stops.
  const child = spawn(command, { shell: true, cwd, env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' })
  const [stdout, stderr] = [new Tail(), new Tail()]
  child.stdout.on('data', (chunk: Buffer) => stdout.add(chunk))
  child.stderr.on('data', (chunk: Buffer) => stderr.add(chunk))
  const { timed_out, error } = await ending(child, clampTimeout(timeoutSecs) * 1000)
  return {
    command,
    exit_code: timed_out || error !== null ? null : child.exitCode,
    timed_out,
    duration_ms: Math.round(performance.now() - began),
    stdout: stdout.text(),
    stderr: stderr.text(),
    stdout_truncated: stdout.cut,
    stderr_truncated: stderr.cut,
    error,
    started_at,
    completed_at: now()
  }
}

function ending(child: ChildProcess, limit: number): Promise<{ timed_out: boolean; error: string | null }> {
  return new Promise((done) => {
    if (child.pid === undefined) return void child.once('error', (e) => done({ timed_out: false, error: reason(e) }))
    const tree = ProcessTree.contain(child.pid, childEnded(child))
    let timed_out = false
    const stop = setTimeout(() => {
      timed_out = true
      tree.kill()
    }, limit)
    child.once('exit', () => {
      clearTimeout(stop)
      tree.kill()
      const open = setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
      }, CLOSE_WAIT_MS)
      child.once('close', () => {
        clearTimeout(open)
        done({ timed_out, error: null })
      })
    })
  })
}

/** The newest bytes of a stream. */
class Tail {
  cut = false
  private bytes = Buffer.alloc(0)

  add(chunk: Buffer): void {
    const all = Buffer.concat([this.bytes, chunk])
    this.cut ||= all.length > TAIL_BYTES
    this.bytes = all.subarray(-TAIL_BYTES)
  }

  /** From the first whole character. */
  text(): string {
    let start = 0
    while (this.cut && (this.bytes[start]! & 0xc0) === 0x80) start++
    return this.bytes.toString('utf8', start)
  }
}
