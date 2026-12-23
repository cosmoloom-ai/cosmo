import type { ChildProcess } from 'node:child_process'
import os from 'node:os'
import { createInterface } from 'node:readline'
import { MethodError } from '../control_messages'
import { spawn } from '../process'

/** Asked for nothing this long, it ends. */
const IDLE_MS = 60_000
const LIMIT_MS = 30_000
const END_MS = 1000

/** An element as a helper finds it, in the words of its system. */
export interface Found {
  depth: number
  children: number
  role: string
  subrole: string
  name: string
  value: string
  disabled: boolean
  /** The names of its actions, and `set <attribute>` for what can be written. */
  can: string[]
  /** Null: nothing in it can be opened. */
  expanded: boolean | null
  rect: [left: number, top: number, right: number, bottom: number]
}

/** Where something is scrolled to, and how far one page goes. */
export interface Bar {
  value: number
  min: number
  max: number
  page: number
}

/** What a desktop asks of its helper. */
export interface Asked {
  ask<T>(method: string, ...args: unknown[]): Promise<T>
  stop(): void
}

interface Waiting {
  resolve: (result: never) => void
  reject: (why: Error) => void
  timer: NodeJS.Timeout
}

/**
 * A small script of ours in a language the system brings along, which reaches its accessibility interface: a line of JSON for each question,
 * and one for each answer. It stays for the next question, as it takes longer to start than to answer.
 */
export class Helper implements Asked {
  private child: ChildProcess | null = null
  private readonly waiting = new Map<number, Waiting>()
  private asked = 0
  private idle: NodeJS.Timeout | undefined

  constructor(
    private readonly program: string,
    private readonly args: () => string[]
  ) {}

  ask<T>(method: string, ...args: unknown[]): Promise<T> {
    clearTimeout(this.idle)
    const child = (this.child ??= this.start())
    const id = ++this.asked
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.drop(new MethodError('timeout', `no answer within ${LIMIT_MS / 1000} s`)), LIMIT_MS)
      this.waiting.set(id, { resolve, reject, timer })
      child.stdin!.write(JSON.stringify({ id, method, args }) + '\n')
    })
  }

  /** End it; the next question starts another. */
  stop(): void {
    this.drop(new MethodError('accessibility_error', 'it was stopped'))
  }

  private drop(why: Error): void {
    const all = [...this.waiting.values()]
    this.waiting.clear()
    clearTimeout(this.idle)
    const { child } = this
    this.child = null
    child?.kill()
    // It lets go of the keys it holds first; one that hangs in a question to an app hears nothing.
    if (child) setTimeout(() => child.kill('SIGKILL'), END_MS).unref()
    for (const { reject, timer } of all) {
      clearTimeout(timer)
      reject(why)
    }
  }

  private answer(line: string): void {
    let answer: { id: number; result?: unknown; error?: string }
    try {
      answer = JSON.parse(line) as typeof answer
    } catch {
      return this.drop(new MethodError('accessibility_error', `an answer that cannot be read: ${line.slice(0, 200)}`))
    }
    const { id, result, error } = answer
    const waiting = this.waiting.get(id)
    if (!waiting) return
    this.waiting.delete(id)
    clearTimeout(waiting.timer)
    if (error === undefined) waiting.resolve(result as never)
    else waiting.reject(new MethodError('accessibility_error', error))
    if (this.waiting.size) return
    this.idle = setTimeout(() => this.stop(), IDLE_MS)
    this.idle.unref()
  }

  private start(): ChildProcess {
    const child = spawn(this.program, this.args(), { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] })
    let complaint = ''
    const gone = (message: string): void => {
      // One that was replaced says nothing about the questions of now.
      if (this.child === child) this.drop(new MethodError('accessibility_error', message))
    }
    child.stderr!.on('data', (data: Buffer) => (complaint = (complaint + data.toString()).slice(-1000)))
    child.stdin!.on('error', () => {})
    child.on('error', (e) => gone(e.message))
    child.on('close', () => gone(complaint.trim().split('\n').at(-1) || `${this.program} ended`))
    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (this.child === child) this.answer(line)
    })
    return child
  }
}

/** Where a bar stands after some pages up (-1) or down (1); null: it is at its end already. */
export function scrolledTo({ value, min, max, page }: Bar, way: number, pages: number): number | null {
  const next = Math.min(Math.max(value + way * pages * page, min), max)
  return next === value ? null : next
}
