import fs from 'node:fs'
import path from 'node:path'
import { parentPort, Worker } from 'node:worker_threads'
import { programDir } from '../program_dir'
import { reason } from './paths'

/** The thread ends when nobody asked for this long: it holds parsers and caches that a window at rest has no use for. */
const REST_MS = 60_000

interface Call {
  id: number
  name: string
  args: unknown[]
}
type Reply = { id: number; result: unknown } | { id: number; error: string }

interface Waiting {
  done(result: unknown): void
  failed(error: Error): void
  timer: NodeJS.Timeout
}

/** What a thread can be asked: functions that answer later, and `close` for whoever has it without a thread. */
type Service<R> = { [K in keyof R]: (...args: never[]) => Promise<unknown> }
type Answer<F> = F extends (...args: never[]) => Promise<infer T> ? T : never

/** A program of ours that answers in a thread of its own, so that neither the window nor the app waits while it works. It starts with the first question. */
export class Thread<R extends Service<R>> {
  private worker: Worker | null = null
  private rest: NodeJS.Timeout | undefined
  private last = 0
  private readonly waiting = new Map<number, Waiting>()

  /** `here`: does the same without the program, which a test has not built. `longest`: who waited so many milliseconds goes on without an answer. */
  constructor(private readonly program: string, private readonly here: () => R & { close(): void }, private readonly longest: number, private readonly late: string) {}

  ask<K extends keyof R & string>(name: K, ...args: Parameters<R[K]>): Promise<Answer<R[K]>> {
    const script = path.join(programDir(), this.program)
    if (!fs.existsSync(script)) return this.askHere(name, args)
    clearTimeout(this.rest)
    const thread = (this.worker ??= this.start(script))
    return new Promise((done, failed) => {
      const id = ++this.last
      const timer = setTimeout(() => this.settle(id)?.failed(new Error(this.late)), this.longest)
      this.waiting.set(id, { done: done as Waiting['done'], failed, timer })
      thread.postMessage({ id, name, args } satisfies Call)
    })
  }

  private start(script: string): Worker {
    const thread = new Worker(script)
    thread.unref()
    thread.on('message', (reply: Reply) => {
      const one = this.settle(reply.id)
      if ('error' in reply) one?.failed(new Error(reply.error))
      else one?.done(reply.result)
    })
    const over = (why: Error): void => {
      if (this.worker === thread) this.worker = null
      for (const id of [...this.waiting.keys()]) this.settle(id)?.failed(why)
    }
    thread.on('error', over)
    thread.on('exit', () => this.worker === thread && over(new Error(`${this.program} stopped.`)))
    return thread
  }

  private settle(id: number): Waiting | undefined {
    const one = this.waiting.get(id)
    if (!one) return undefined
    clearTimeout(one.timer)
    this.waiting.delete(id)
    if (this.waiting.size === 0) {
      this.rest = setTimeout(() => {
        const thread = this.worker
        this.worker = null
        void thread?.terminate()
      }, REST_MS).unref()
    }
    return one
  }

  private async askHere<K extends keyof R>(name: K, args: Parameters<R[K]>): Promise<Answer<R[K]>> {
    const service = this.here()
    try {
      return (await service[name](...(args as never[]))) as Answer<R[K]>
    } finally {
      service.close()
    }
  }
}

/** The other side: a program that is such a thread. */
export function answerWith<R extends Service<R>>(service: R): void {
  parentPort?.on('message', ({ id, name, args }: Call) => {
    service[name as keyof R](...(args as never[])).then(
      (result) => parentPort!.postMessage({ id, result } satisfies Reply),
      (e: unknown) => parentPort!.postMessage({ id, error: reason(e) } satisfies Reply)
    )
  })
}
