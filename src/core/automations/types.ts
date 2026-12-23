import { AgentKind } from '../providers'
import * as schedule from './schedule'
import { Zone } from './zone'

/** How long a slot may wait for its run when the app was not there to start it (minutes). */
export const DEFAULT_GRACE_MINUTES = 240
/** A slot started this late (a wake from sleep) still counts as on time, whatever the catch-up window. */
const LATE_TOLERANCE_SECS = 90

/** Where a run works: in the chosen folder (the workspace or one of its worktrees), or in a worktree made for that run. */
export type WorkspaceMode = 'existing' | 'new_per_run'

/** A command whose exit code decides whether a scheduled run starts. */
export interface Precheck {
  command: string
  timeout_secs: number
}

/** A prompt that an agent runs in a workspace on a schedule. Times are Unix seconds. */
export interface Automation {
  id: string
  name: string
  prompt: string
  agent: AgentKind
  /** Empty: the agent's own default. */
  model: string
  workspace: string
  /** A worktree of the workspace to run in; null: the workspace. */
  target: string | null
  workspace_mode: WorkspaceMode
  /** An RRULE or a cron line. */
  schedule: string
  /** The IANA zone its hours are meant in; empty: this computer's. */
  timezone: string
  /** Slots before this moment never count (creation, last reschedule). */
  dtstart: number
  enabled: boolean
  next_run_at: number
  last_run_at: number | null
  /** The catch-up window of a slot the app was not there for. */
  missed_run_grace_minutes: number
  precheck: Precheck | null
  /** Later runs are sent to the previous run's session while it lives. */
  reuse_session: boolean
  /** Extra agent options for fresh sessions. */
  extra_args: string
  created_at: number
  updated_at: number
}

/** What to do with an automation whose time has come: run or record as missed its newest slot, or (`advance`: no slot since it was edited) only look for the next one. */
export type Due = { kind: 'advance' } | { kind: 'run' | 'missed'; slot: number }

export const Automation = {
  /** The folder a run in an existing folder works in. */
  folder: (a: Automation): string => a.target ?? a.workspace,

  /** Point `next_run_at` at the first slot after `now`. */
  advance(a: Automation, now: number): void {
    a.next_run_at = slot(a, (s, zone) => schedule.nextAfter(s, a.dtstart, now, zone)) ?? schedule.NEVER
  },

  /** Count slots from `now` on (a new schedule, or turned on again). */
  restart(a: Automation, now: number): void {
    a.dtstart = now
    Automation.advance(a, now)
  },

  /** What its schedule asks for at `now`; null: nothing yet. After a long absence only the newest slot counts. */
  due(a: Automation, now: number): Due | null {
    if (!a.enabled || now < a.next_run_at) return null
    const newest = slot(a, (s, zone) => schedule.latestAtOrBefore(s, a.dtstart, now, zone))
    if (newest === null) return { kind: 'advance' }
    const window = a.missed_run_grace_minutes * 60 + LATE_TOLERANCE_SECS
    return { kind: now - newest <= window ? 'run' : 'missed', slot: newest }
  }
}

function slot(a: Automation, find: (s: schedule.Schedule, zone: Zone) => number | null): number | null {
  try {
    return find(schedule.parse(a.schedule), Zone.of(a.timezone))
  } catch {
    // A schedule that cannot be read has no slots.
    return null
  }
}

/**
 * Where a run stands: `starting` (its precheck may still run), `running` (its session started or got the prompt),
 * `finished`, `gated` (the precheck said no), `missed` (the catch-up window had passed), `unavailable` (its workspace
 * could not be used), `failed` (the session could not be started). Also its key under `automations.status.` in the locales.
 */
export type RunStatus = 'starting' | 'running' | 'finished' | 'gated' | 'missed' | 'unavailable' | 'failed'

export const RunStatus = {
  all: (): readonly RunStatus[] => ['starting', 'running', 'finished', 'gated', 'missed', 'unavailable', 'failed'],
  /** Nothing more will happen to the run. */
  isFinal: (s: RunStatus): boolean => s !== 'starting' && s !== 'running',
  /** It ended badly (the history's "Failed" filter). */
  failed: (s: RunStatus): boolean => s === 'failed' || s === 'unavailable'
}

/** `manual`: Run now, Rerun and `cosmo automation run`. */
export type Trigger = 'scheduled' | 'manual'

/** How a precheck went. */
export interface PrecheckResult {
  command: string
  /** null: it did not end by itself. */
  exit_code: number | null
  timed_out: boolean
  duration_ms: number
  /** The end of what it printed. */
  stdout: string
  stderr: string
  stdout_truncated: boolean
  stderr_truncated: boolean
  /** Why it could not be started. */
  error: string | null
  started_at: number
  completed_at: number
}

export const PrecheckResult = {
  passed: (r: PrecheckResult): boolean => r.exit_code === 0 && !r.timed_out && r.error === null,

  /** Why the run was skipped, as the history shows it. */
  failure(r: PrecheckResult): string {
    if (r.timed_out) return `The precheck ran out of time after ${Math.max(1, Math.floor(r.duration_ms / 1000))}s.`
    if (r.error !== null) return `The precheck could not run: ${r.error}`
    if (r.exit_code !== null) return `The precheck exited with code ${r.exit_code}.`
    return 'The precheck was stopped before it exited.'
  }
}

export interface Run {
  id: string
  automation_id: string
  title: string
  /** The slot it is for (a manual run: when it was asked for). */
  scheduled_for: number
  status: RunStatus
  trigger: Trigger
  /** The session it started or continued, and the folder that works in. */
  session: string | null
  cwd: string | null
  precheck: PrecheckResult | null
  error: string | null
  created_at: number
  dispatched_at: number | null
  finished_at: number | null
  /** The same skip several times in a row is one row with a count. */
  occurrences: number
  last_occurrence_at: number | null
  /** The run this one repeats (Rerun). */
  rerun_of: string | null
}

export const Run = {
  /** The moment the history lists it at: its newest repeat, else its slot. */
  listedAt: (r: Run): number => Math.max(r.scheduled_for, r.occurrences > 1 ? (r.last_occurrence_at ?? 0) : 0)
}
