import type { ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { childEnded, ProcessTree, spawn } from '../process'
import { sleep } from '../util/async'
import { isObject, type JsonObject } from './document'
import { HELPER } from './helper'
import type { MessageKind } from './output'
import type { Python } from './python'

/** What a kernel tells. */
export type KernelEvent =
  | { kind: 'ready' }
  /** The interpreter cannot run cells yet: it has no `ipykernel`. */
  | { kind: 'missing' }
  /** Something the running cell shows. */
  | { kind: 'output'; message: MessageKind; content: JsonObject }
  /** The running cell ended. */
  | { kind: 'done'; status: 'ok' | 'error' | 'abort'; execution_count: number | null }
  /** The kernel is gone; `said` is the end of what it wrote about it. The last event. */
  | { kind: 'exit'; said: string }

const MESSAGES: readonly string[] = ['stream', 'display_data', 'execute_result', 'update_display_data', 'clear_output', 'error'] satisfies MessageKind[]

/** One line of the helper as an event; null for anything else. */
export function readEvent(line: string): KernelEvent | null {
  let sent: unknown
  try {
    sent = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObject(sent)) return null
  const { event, msg_type, content, status, execution_count } = sent
  switch (event) {
    case 'ready':
      return { kind: 'ready' }
    case 'no-jupyter':
      return { kind: 'missing' }
    case 'finished':
      return { kind: 'done', status: status === 'error' || status === 'abort' ? status : 'ok', execution_count: typeof execution_count === 'number' ? execution_count : null }
    case 'output':
      return MESSAGES.includes(String(msg_type)) && isObject(content) ? { kind: 'output', message: msg_type as MessageKind, content } : null
    default:
      return null
  }
}

/** How much of what the kernel wrote on stderr is kept. */
const KEPT = 6000
/** A helper that did not end by itself this long after it was asked to is killed. */
const END_MS = 5000

/** A kernel that runs the cells of one notebook, one after the other in the order they were given. */
export class Kernel {
  private said = ''
  private readonly tree: ProcessTree | null
  private readonly ended: Promise<void>

  private constructor(private readonly helper: ChildProcess, onEvent: (event: KernelEvent) => void) {
    this.tree = helper.pid === undefined ? null : ProcessTree.guard(helper.pid, childEnded(helper))
    // A helper that is gone tells so with its exit.
    helper.stdin!.on('error', () => {})
    helper.stderr!.setEncoding('utf8').on('data', (text: string) => (this.said = (this.said + text).slice(-KEPT)))
    createInterface({ input: helper.stdout! }).on('line', (line) => {
      const event = readEvent(line)
      if (!event) return
      // What it wrote as it started is not why it ends later.
      if (event.kind === 'ready') this.said = ''
      onEvent(event)
    })
    this.ended = new Promise((done) => {
      const end = (): void => {
        this.tree?.kill()
        onEvent({ kind: 'exit', said: this.said.trim() })
        done()
      }
      helper.once('close', end)
      helper.once('error', (e) => {
        this.said = e.message
        if (helper.pid === undefined) end()
      })
    })
  }

  /** Starts a kernel in `cwd`, the notebook's folder. It runs what the notebook says: only after the user agreed. */
  static start({ program, args }: Python, cwd: string, onEvent: (event: KernelEvent) => void): Kernel {
    return new Kernel(spawn(program, [...args, '-c', HELPER], { cwd, env: { PYTHONUNBUFFERED: '1' } }), onEvent)
  }

  run(code: string): void {
    this.tell({ do: 'run', code })
  }

  /** Stops the running cell, as Ctrl+C would. */
  interrupt(): void {
    this.tell({ do: 'interrupt' })
  }

  /** Shuts the kernel down; resolves when it is gone. */
  async close(): Promise<void> {
    this.helper.stdin!.end()
    const waited = new AbortController()
    await Promise.race([this.ended, sleep(END_MS, waited.signal)])
    waited.abort()
    this.tree?.kill()
  }

  private tell(command: object): void {
    if (this.helper.stdin!.writable) this.helper.stdin!.write(`${JSON.stringify(command)}\n`)
  }
}
