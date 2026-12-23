import fs from 'node:fs'
import path from 'node:path'
import { configDir } from '../config/dir'
import { readJson, type Store, updateJson } from '../store'
import { fields, list, num, oneOf, optNum, optStr, str } from '../util/fields'
import { type KeepCause, type Reason } from './decide'
import { type Policy, ProjectPolicy, resolve, Rules } from './rules'

const TRIGGERS = ['startup', 'hourly', 'run_now', 'cli'] as const
const OUTCOMES = ['removed', 'kept', 'failed'] as const

/** What started a run. */
export type Trigger = (typeof TRIGGERS)[number]
/** What a run did with a worktree. */
export type Outcome = (typeof OUTCOMES)[number]

/** A worktree in a run's report. */
export interface RunRow {
  path: string
  name: string
  branch: string | null
  outcome: Outcome
  reason: Reason | null
  keep_cause: KeepCause | null
  /** The look right before removing it found something. */
  kept_on_recheck?: true
  /** The branch git kept, as it is not merged, when the folder went. */
  branch_kept?: string
  size?: number
  error?: string
}

/** A run's report. */
export interface Run {
  id: string
  trigger: Trigger
  root: string
  started: number
  finished: number
  removed: number
  kept: number
  failed: number
  /** Bytes the removed worktrees took. */
  freed: number
  rows: RunRow[]
}

const rowFrom = (raw: unknown): RunRow => {
  const f = fields(raw)
  return {
    path: str(f.path),
    name: str(f.name),
    branch: optStr(f.branch),
    outcome: oneOf(f.outcome, OUTCOMES),
    reason: optStr(f.reason) as Reason | null,
    keep_cause: optStr(f.keep_cause) as KeepCause | null,
    ...(f.kept_on_recheck === true && { kept_on_recheck: true }),
    ...(optStr(f.branch_kept) !== null && { branch_kept: str(f.branch_kept) }),
    ...(optNum(f.size) !== null && { size: num(f.size) }),
    ...(optStr(f.error) !== null && { error: str(f.error) })
  }
}

export const Run = {
  /** Throws for a report of another version. */
  from(raw: unknown): Run {
    const f = fields(raw)
    return {
      id: str(f.id),
      trigger: oneOf(f.trigger, TRIGGERS),
      root: str(f.root),
      started: num(f.started),
      finished: num(f.finished),
      removed: num(f.removed),
      kept: num(f.kept),
      failed: num(f.failed),
      freed: num(f.freed),
      rows: list(f.rows, rowFrom)
    }
  }
}

function runFrom(raw: unknown): Run[] {
  try {
    return [Run.from(raw)]
  } catch {
    return []
  }
}

/** The global rules and the reports. */
export interface Settings {
  rules: Rules
  /** The newest first; reports this version cannot read are left out. */
  runs: Run[]
  /** Unix seconds of the last scheduled run. */
  last_scheduled: number
}

/** Reports kept. */
const KEPT_RUNS = 25

const file = (): string => path.join(configDir(), 'workspace-cleanup.json')

export const Settings = {
  from(raw: unknown): Settings {
    const f = fields(raw)
    return { rules: Rules.from(f.rules, 'any_local_files'), runs: list(f.runs, runFrom).flat(), last_scheduled: num(f.last_scheduled, 0) }
  },

  load: (): Settings => readJson(file(), Settings.from),

  /** Change and save, under the file's lock: the app and the `cosmo` command both write it. */
  update<R>(change: (settings: Settings) => R): R {
    fs.mkdirSync(configDir(), { recursive: true })
    return updateJson(file(), Settings.from, change)
  },

  fileReport: (report: Run): void =>
    Settings.update((settings) => {
      settings.runs = [report, ...settings.runs].slice(0, KEPT_RUNS)
    })
}

/** A project's own choice, in its `.cosmo` folder. */
const PROJECT_FILE = 'worktrees/cleanup.json'

/** A file that cannot be read means cleanup is off. It stays where it is: moved aside, the next look would find none, which is `global`. */
export function projectPolicy(store: Store): ProjectPolicy {
  try {
    return ProjectPolicy.from(JSON.parse(fs.readFileSync(store.path(PROJECT_FILE), 'utf8')))
  } catch (e) {
    return { use: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'global' : 'off' }
  }
}

export function setProjectPolicy(store: Store, policy: ProjectPolicy): void {
  store.ensure()
  store.writeJson(PROJECT_FILE, policy)
}

/** The rules in force for a project now. */
export const policyFor = (store: Store): Policy => resolve(Settings.load().rules, projectPolicy(store))
