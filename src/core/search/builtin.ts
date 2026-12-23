import os from 'node:os'
import type { Worker } from 'node:worker_threads'
import { IgnoreRules } from '../files/ignore_rules'
import { walk } from '../files/walk'
import { matchesOf, type Results } from './found'
import { globsOf, type Options, pattern } from './options'
import { type FileHits, startWorker } from './worker'

const MAX_BYTES = 5 * 1024 * 1024
const MAX_WORKERS = Math.min(4, Math.max(1, os.availableParallelism() - 1))
/** Files a worker gets at a time. */
const BATCH = 100

/**
 * Search without ripgrep, with the same rules. Files are read and searched in worker threads: even a pattern that takes
 * for ever holds up nothing, and stopping the search stops it.
 */
export async function searchBuiltIn(root: string, scope: string, query: string, o: Options, results: Results, signal?: AbortSignal): Promise<void> {
  const wanted = pattern(query, o)
  const globs = IgnoreRules.fromGlobs(globsOf(o))
  const pool = new Pool(() => startWorker({ root, source: wanted.source, flags: wanted.flags, maxBytes: MAX_BYTES, plain: !o.regex }), take)
  const done = new AbortController()

  function take(found: FileHits[]): void {
    for (const { path, lines } of found) {
      if (results.full()) break
      results.add({ path, matches: lines.flatMap(([line, text, ranges]) => matchesOf(line, text, ranges)) })
    }
    if (!results.full()) return
    results.truncated = true
    done.abort()
    pool.stop()
  }

  const stop = (): void => pool.stop()
  signal?.addEventListener('abort', stop)
  try {
    let batch: string[] = []
    const walked = signal ? AbortSignal.any([signal, done.signal]) : done.signal
    await walk(root, { from: scope, globs, signal: walked }, (rel, entry) => {
      if (entry.isFile()) batch.push(rel)
      if (batch.length >= BATCH) pool.add(batch.splice(0))
      return true
    })
    if (batch.length) pool.add(batch)
    await pool.finished()
  } finally {
    signal?.removeEventListener('abort', stop)
    pool.stop()
  }
}

/** Worker threads that share a list of batches; as many are started as there is work for. */
class Pool {
  private readonly workers: Worker[] = []
  private readonly idle: Worker[] = []
  private readonly waiting: string[][] = []
  private stopped = false
  private failure: Error | null = null
  private settle: (() => void) | null = null

  constructor(
    private readonly start: () => Worker,
    private readonly answer: (found: FileHits[]) => void
  ) {}

  add(batch: string[]): void {
    if (this.stopped) return
    this.waiting.push(batch)
    if (!this.idle.length && this.workers.length < MAX_WORKERS) this.idle.push(this.newWorker())
    this.next()
  }

  /** Resolves when every batch was searched, or the pool was stopped. */
  async finished(): Promise<void> {
    await new Promise<void>((done) => {
      this.settle = done
      this.check()
    })
    if (this.failure) throw this.failure
  }

  stop(): void {
    this.stopped = true
    for (const worker of this.workers) void worker.terminate()
    this.check()
  }

  private newWorker(): Worker {
    const worker = this.start()
    worker.on('message', (found: FileHits[]) => {
      if (this.stopped) return
      this.idle.push(worker)
      this.answer(found)
      this.next()
      this.check()
    })
    worker.on('error', (e: Error) => {
      this.failure = e
      this.stop()
    })
    this.workers.push(worker)
    return worker
  }

  private next(): void {
    while (!this.stopped && this.idle.length && this.waiting.length) this.idle.pop()!.postMessage(this.waiting.shift())
  }

  private check(): void {
    if (this.stopped || (!this.waiting.length && this.idle.length === this.workers.length)) this.settle?.()
  }
}
