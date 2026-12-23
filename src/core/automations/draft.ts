import type { AgentKind } from '../providers'
import { samePath } from '../util/paths'
import * as extraArgs from './extra_args'
import { clampTimeout, DEFAULT_TIMEOUT_SECS } from './precheck'
import * as schedule from './schedule'
import { DEFAULT_GRACE_MINUTES, type Automation, type Precheck, type WorkspaceMode } from './types'

/** A new or edited automation as the editor and `cosmo automation add` describe it. */
export interface Draft {
  name: string
  prompt: string
  /** null: Claude Code. */
  agent: AgentKind | null
  model: string
  workspace: string
  target: string | null
  workspace_mode: WorkspaceMode
  schedule: string
  timezone: string
  enabled: boolean
  missed_run_grace_minutes: number | null
  precheck: Precheck | null
  reuse_session: boolean
  extra_args: string
}

export const Draft = {
  default: (): Draft => ({
    name: '',
    prompt: '',
    agent: null,
    model: '',
    workspace: '',
    target: null,
    workspace_mode: 'existing',
    schedule: '',
    timezone: '',
    enabled: false,
    missed_run_grace_minutes: null,
    precheck: null,
    reuse_session: false,
    extra_args: ''
  }),

  /** The draft an existing automation is edited from. */
  of: (a: Automation): Draft => ({
    name: a.name,
    prompt: a.prompt,
    agent: a.agent,
    model: a.model,
    workspace: a.workspace,
    target: a.target,
    workspace_mode: a.workspace_mode,
    schedule: a.schedule,
    timezone: a.timezone,
    enabled: a.enabled,
    missed_run_grace_minutes: a.missed_run_grace_minutes,
    precheck: a.precheck && { ...a.precheck },
    reuse_session: a.reuse_session,
    extra_args: a.extra_args
  }),

  /** Throws, saying what is wrong with it. */
  check(d: Draft): void {
    if (!d.name.trim()) throw new Error('give the automation a name')
    if (!d.prompt.trim()) throw new Error('write the prompt the agent should run')
    if (!d.workspace) throw new Error('choose the workspace the automation runs in')
    try {
      schedule.parse(d.schedule)
    } catch (e) {
      throw new Error(`the schedule can't be used: ${(e as Error).message}`, { cause: e })
    }
    schedule.checkZone(d.timezone)
    if (d.missed_run_grace_minutes !== null && !(d.missed_run_grace_minutes >= 1)) throw new Error('the catch-up window must be one minute or more')
    extraArgs.parse(agentOf(d), d.extra_args)
    if (!d.reuse_session) return
    if (d.extra_args.trim()) throw new Error('Extra agent options only apply to a fresh session for every run; turn off continuing the session to use them.')
    if (d.workspace_mode === 'new_per_run') throw new Error('a session can only be continued in an existing folder, not in a new worktree per run')
  },

  /** What it says, tidied, as fields of an automation. */
  fields(d: Draft): Omit<Automation, 'id' | 'dtstart' | 'next_run_at' | 'last_run_at' | 'created_at' | 'updated_at'> {
    const model = d.model.trim()
    const command = d.precheck?.command.trim()
    return {
      name: d.name.trim(),
      prompt: d.prompt.trim(),
      agent: agentOf(d),
      model: model.toLowerCase() === 'default' ? '' : model,
      workspace: d.workspace,
      target: d.target && !samePath(d.target, d.workspace) ? d.target : null,
      workspace_mode: d.workspace_mode,
      schedule: d.schedule.trim(),
      timezone: d.timezone.trim(),
      enabled: d.enabled,
      missed_run_grace_minutes: Math.floor(d.missed_run_grace_minutes ?? DEFAULT_GRACE_MINUTES),
      precheck: command ? { command, timeout_secs: clampTimeout(d.precheck!.timeout_secs || DEFAULT_TIMEOUT_SECS) } : null,
      reuse_session: d.reuse_session,
      extra_args: d.extra_args.trim()
    }
  }
}

const agentOf = (d: Draft): AgentKind => d.agent ?? 'claude_code'
