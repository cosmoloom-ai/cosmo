import path from 'node:path'
import { configDir } from '../config/dir'
import { newId } from '../model'
import { readJson, updateJson } from '../store'
import { removeWhere } from '../util/lists'
import { Draft } from './draft'
import { contents, image, type Contents } from './stored'
import { Automation, Run, RunStatus, type Trigger } from './types'

/** Finished runs kept per automation. */
export const HISTORY_LIMIT = 50

/** Newest first. */
const byAge = (a: Run, b: Run): number => b.created_at - a.created_at || Run.listedAt(b) - Run.listedAt(a)

/** Every automation and its runs: the contents of `automations.json`. */
export class Book implements Contents {
  readonly automations: Automation[]
  readonly runs: Run[]
  readonly shelf: unknown[]
  readonly newer: number | null

  constructor(raw?: unknown) {
    const { automations, runs, shelf, newer } = contents(raw)
    this.automations = automations
    this.runs = runs
    this.shelf = shelf
    this.newer = newer
  }

  toJSON(): object {
    return image(this)
  }

  get(id: string): Automation | null {
    return this.automations.find((a) => a.id === id) ?? null
  }

  run(id: string): Run | null {
    return this.runs.find((r) => r.id === id) ?? null
  }

  /** An automation's runs, newest first. */
  runsOf(id: string): Run[] {
    return this.runs.filter((r) => r.automation_id === id).sort(byAge)
  }

  latestRun(id: string): Run | null {
    return this.runsOf(id)[0] ?? null
  }

  /** Add an automation; its first slot is the schedule's next one after now. */
  create(d: Draft, now: number): Automation {
    Draft.check(d)
    const a: Automation = { id: newId('auto'), ...Draft.fields(d), dtstart: now, next_run_at: 0, last_run_at: null, created_at: now, updated_at: now }
    Automation.advance(a, now)
    this.automations.push(a)
    return a
  }

  /** Change an automation. A new schedule or zone, or turning it on again, counts from now: no slot from before the edit runs. */
  edit(id: string, d: Draft, now: number): Automation {
    Draft.check(d)
    const a = this.need(id)
    const before = { ...a }
    Object.assign(a, Draft.fields(d), { updated_at: now })
    if (a.schedule !== before.schedule || a.timezone !== before.timezone || (a.enabled && !before.enabled)) Automation.restart(a, now)
    return a
  }

  /** Pause or resume; resuming counts from now. */
  setEnabled(id: string, on: boolean, now: number): Automation {
    const a = this.need(id)
    if (on && !a.enabled) Automation.restart(a, now)
    a.enabled = on
    a.updated_at = now
    return a
  }

  /** Remove an automation with its history. */
  remove(id: string): Automation {
    const a = this.need(id)
    this.automations.splice(this.automations.indexOf(a), 1)
    removeWhere(this.runs, (r) => r.automation_id === id)
    return a
  }

  /** Record a run that is about to start. */
  newRun(a: Automation, scheduledFor: number, trigger: Trigger, now: number): Run {
    const run: Run = {
      id: newId('arun'),
      automation_id: a.id,
      title: a.name,
      scheduled_for: scheduledFor,
      status: 'starting',
      trigger,
      session: null,
      cwd: null,
      precheck: null,
      error: null,
      created_at: now,
      dispatched_at: null,
      finished_at: null,
      occurrences: 1,
      last_occurrence_at: null,
      rerun_of: null
    }
    this.runs.push(run)
    return run
  }

  /** Record a slot that did not run. When the newest run is the same skip, it only counts one more. */
  skip(a: Automation, slot: number, status: RunStatus, error: string, now: number): Run {
    const newest = this.latestRun(a.id)
    if (newest?.status === status && newest.error === error) {
      newest.occurrences++
      newest.last_occurrence_at = slot
      return newest
    }
    return Object.assign(this.newRun(a, slot, 'scheduled', now), { status, error, finished_at: now })
  }

  /** Drop runs of automations that are gone, and finished runs past the newest `HISTORY_LIMIT` of each. */
  prune(): void {
    const left = new Map(this.automations.map((a) => [a.id, HISTORY_LIMIT]))
    for (const raw of this.shelf) left.set((raw as { id: string } | null)?.id ?? '', HISTORY_LIMIT)
    const drop = new Set<Run>()
    for (const run of [...this.runs].sort(byAge)) {
      const room = left.get(run.automation_id)
      if (room === undefined) drop.add(run)
      else if (!RunStatus.isFinal(run.status)) continue
      else if (room === 0) drop.add(run)
      else left.set(run.automation_id, room - 1)
    }
    if (drop.size > 0) removeWhere(this.runs, (run) => drop.has(run))
  }

  private need(id: string): Automation {
    const a = this.get(id)
    if (!a) throw new Error(`there is no automation ${id}`)
    return a
  }
}

export const file = (): string => path.join(configDir(), 'automations.json')

const read = (raw: unknown): Book => new Book(raw)

/** Every automation and run (a damaged file reads as none and is kept aside). */
export const load = (): Book => readJson(file(), read)

/** Change the file under its lock. One written by a newer version is left as it is, and this throws. */
export function update<R>(change: (book: Book) => R): R {
  return updateJson(file(), read, (book) => {
    if (book.newer) throw new Error(`${file()} was written by a newer Cosmo (format ${book.newer}); update Cosmo to change automations`)
    const result = change(book)
    book.prune()
    return result
  })
}
