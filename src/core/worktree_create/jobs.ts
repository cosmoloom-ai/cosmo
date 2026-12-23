import { mayRead } from '../git'
import { Emitter } from '../util/emitter'
import { reason, samePath } from '../util/paths'
import { withoutSetup } from '../worktree_setup'
import { type CreateRequest, make } from './make'

export type { CreateRequest }

export type JobState = { kind: 'running' } | { kind: 'failed'; value: string } | { kind: 'done' } | { kind: 'cancelled' }

/** A creation, as its row in the sidebar shows it. */
export interface Job {
  id: number
  req: CreateRequest
  /** Empty until it is known. */
  branch: string
  path: string | null
  /** It was made just now: its setup runs, and its terminals open. */
  is_new: boolean
  state: JobState
  /** What it does now. */
  step: '' | 'fetch' | 'checkout' | 'copy' | 'cancelling'
  /** Done, and the app opened its tabs. */
  handled: boolean
}

const all = new Map<number, Job>()
const running = new Map<number, AbortController>()
const changes = new Emitter<{ change: void }>()
let lastId = 0

/** Called whenever a job changes. */
export const onChange = (listener: () => void): (() => void) => changes.on('change', listener)

/** Every job that was not dismissed. A changed job is a new object. */
export const jobs = (): Job[] => [...all.values()]

function change(id: number, to: Partial<Job>): void {
  const job = all.get(id)
  if (!job) return
  all.set(id, { ...job, ...to })
  changes.emit('change')
}

const isSame = (a: CreateRequest, b: CreateRequest): boolean =>
  samePath(a.root, b.root) && a.pr === b.pr && a.from === b.from && a.name.trim() === b.name.trim()

/** Start creating in the background; returns the job's id. The same thing asked for twice is one job. */
export function start(req: CreateRequest): number {
  const named = req.pr !== null || req.name.trim() !== ''
  const twin = named && jobs().find((job) => job.state.kind === 'running' && isSame(job.req, req))
  if (twin) return twin.id
  const id = ++lastId
  // The app opens the tabs once the job is done: commands that came with a repository the user does not trust stay out.
  const cfg = mayRead(req.root) ? req.cfg : withoutSetup(req.cfg)
  all.set(id, { id, req: { ...req, cfg }, branch: '', path: null, is_new: false, state: { kind: 'running' }, step: '', handled: false })
  const stop = new AbortController()
  running.set(id, stop)
  void work(id, all.get(id)!.req, stop.signal)
  changes.emit('change')
  return id
}

async function work(id: number, req: CreateRequest, signal: AbortSignal): Promise<void> {
  const others = (): string[] => jobs().filter((job) => job.id !== id && job.state.kind === 'running' && samePath(job.req.root, req.root)).map((job) => job.branch)
  let end: Partial<Job>
  try {
    const made = await make(req, signal, {
      step: (step) => change(id, signal.aborted ? {} : { step }),
      branch(branch) {
        if (others().includes(branch)) throw new Error(`a worktree for ${branch} is being created already`)
        change(id, { branch })
      },
      taken: others
    })
    end = { state: { kind: 'done' }, path: made.folder, is_new: made.isNew }
  } catch (e) {
    end = { state: signal.aborted ? { kind: 'cancelled' } : { kind: 'failed', value: reason(e) } }
  }
  running.delete(id)
  change(id, end)
}

/** Stop a running job: a fetch ends at once, any other step first finishes; then what it made is taken back. */
export function cancel(id: number): void {
  running.get(id)?.abort()
  if (running.has(id)) change(id, { step: 'cancelling' })
}

/** Run a failed job again; returns the new job's id. */
export function retry(id: number): number | null {
  const job = all.get(id)
  if (job?.state.kind !== 'failed') return null
  all.delete(id)
  return start(job.req)
}

/** Take a job that ended off the list. */
export function dismiss(id: number): void {
  if (!running.has(id) && all.delete(id)) changes.emit('change')
}

/** The app opened what a finished job made. */
export const markHandled = (id: number): void => change(id, { handled: true })
