import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { configDir } from './config/dir'
import type { PacketRequest } from './knowledge/answers'
import type { CodeLinks } from './knowledge/code/links'
import type { CheckRun, NewNote } from './knowledge/memory'
import { type Place, type Ran, type Requests, Service } from './knowledge/service'
import type { Call, Reply } from './knowledge/worker'
import { programDir } from './program_dir'
import { repoDir } from './worktrees/create'

export type { PacketRequest } from './knowledge/answers'
export type { CheckRun, NewNote } from './knowledge/memory'
export type { Ran } from './knowledge/service'

/** The thread ends when nobody asked for this long: it holds parsers and caches that a window at rest has no use for. */
const REST_MS = 60_000
/** A first look at a very large project; the one who asks goes on without an answer then. */
const LONGEST_MS = 20_000

/** `root`: the folder somebody works in. `project`: the workspace it belongs to; its memory is there for all its worktrees. */
const placeOf = (root: string, project: string): Place => {
  const base = path.join(configDir(), 'knowledge')
  return { root, index: repoDir(base, root), memory: repoDir(base, project) }
}

/**
 * What Cosmo knows about a project without asking a model: where things are in its code, what was decided, what was done. Agents get the part
 * that has to do with their work, so they need not find it out again and again.
 */
export const knowledge = {
  /** What an agent that is handed a task should know; null: nothing. */
  packet: (root: string, project: string, request: PacketRequest): Promise<string | null> => ask('packet', placeOf(root, project), request),
  lookUp: (root: string, project: string, query: string): Promise<string> => ask('lookUp', placeOf(root, project), query),
  remember: (root: string, project: string, note: NewNote): Promise<number> => ask('remember', placeOf(root, project), note),
  checked: (root: string, project: string, runs: Ran[], work: Pick<NewNote, 'files' | 'commit' | 'branch' | 'session'>): Promise<void> => ask('checked', placeOf(root, project), runs, work),
  checks: (root: string, project: string): Promise<CheckRun[]> => ask('checks', placeOf(root, project)),
  links: (root: string, project: string, boxes: string[][]): Promise<CodeLinks> => ask('links', placeOf(root, project), boxes),
  decisions: (root: string, project: string): Promise<number> => ask('decisions', placeOf(root, project))
}

// ---- the thread ----

interface Waiting {
  done(result: unknown): void
  failed(error: Error): void
  timer: NodeJS.Timeout
}

let worker: Worker | null = null
let rest: NodeJS.Timeout | undefined
let last = 0
const waiting = new Map<number, Waiting>()

type Result<K extends keyof Requests> = Awaited<ReturnType<Requests[K]>>

function ask<K extends keyof Requests>(name: K, ...args: Parameters<Requests[K]>): Promise<Result<K>> {
  const script = path.join(programDir(), 'knowledge.js')
  // Not built (a test): here.
  if (!fs.existsSync(script)) return askHere(name, args)
  clearTimeout(rest)
  const thread = (worker ??= start(script))
  return new Promise((done, failed) => {
    const id = ++last
    const timer = setTimeout(() => settle(id)?.failed(new Error('The index of the project is not ready yet.')), LONGEST_MS)
    waiting.set(id, { done: done as Waiting['done'], failed, timer })
    thread.postMessage({ id, name, args } satisfies Call)
  })
}

function start(script: string): Worker {
  const thread = new Worker(script)
  thread.unref()
  thread.on('message', (reply: Reply) => {
    const one = settle(reply.id)
    if ('error' in reply) one?.failed(new Error(reply.error))
    else one?.done(reply.result)
  })
  const over = (why: Error): void => {
    if (worker === thread) worker = null
    for (const id of [...waiting.keys()]) settle(id)?.failed(why)
  }
  thread.on('error', over)
  thread.on('exit', () => worker === thread && over(new Error('The index of the project stopped.')))
  return thread
}

function settle(id: number): Waiting | undefined {
  const one = waiting.get(id)
  if (!one) return undefined
  clearTimeout(one.timer)
  waiting.delete(id)
  if (waiting.size === 0) {
    rest = setTimeout(() => {
      const thread = worker
      worker = null
      void thread?.terminate()
    }, REST_MS).unref()
  }
  return one
}

async function askHere<K extends keyof Requests>(name: K, args: Parameters<Requests[K]>): Promise<Result<K>> {
  const service = new Service()
  try {
    return await (service[name] as (...args: unknown[]) => Promise<Result<K>>).apply(service, args)
  } finally {
    service.close()
  }
}
