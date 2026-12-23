import type { AgentKind } from '../core/providers'

/** When it runs, in parts, to be said in words. */
export type Pace =
  | { kind: 'hourly'; minute: number }
  | { kind: 'daily' | 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; hour: number; minute: number; day: number }
  | { kind: 'custom'; value: string }
  | { kind: 'invalid' }

export type RunState = 'starting' | 'running' | 'finished' | 'gated' | 'missed' | 'unavailable' | 'failed'

export interface AutomationInfo extends AutomationDraft {
  id: string
  pace: Pace
  /** Unix seconds; null while it is paused, or never again. */
  next: number | null
  last: { status: RunState; at: number } | null
  /** Its workspace is open: only then it runs. */
  open: boolean
}

/** What the user says about one. */
export interface AutomationDraft {
  name: string
  prompt: string
  agent: AgentKind
  /** Empty: the agent's own. */
  model: string
  workspace: string
  /** A worktree of it; null: the workspace itself. */
  target: string | null
  workspace_mode: 'existing' | 'new_per_run'
  schedule: string
  /** Empty: this computer's. */
  timezone: string
  enabled: boolean
  missed_run_grace_minutes: number
  precheck: { command: string; timeout_secs: number } | null
  reuse_session: boolean
  extra_args: string
}

export interface AutomationRun {
  id: string
  status: RunState
  manual: boolean
  /** Unix seconds: when it was to run. */
  at: number
  /** How long it took, in seconds; null while it goes on. */
  took: number | null
  /** The session, if it is still in the list. */
  session: string | null
  /** What its agent reported. */
  result: string | null
  /** Why it did not run, or how it failed. */
  error: string | null
  /** The end of what its check printed. */
  output: string | null
  /** The same several times in a row. */
  times: number
}

export interface SchedulePreview {
  pace: Pace
  /** The next times, Unix seconds. */
  next: number[]
  error: 'schedule' | 'timezone' | null
}
