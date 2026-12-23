import { AgentKind } from '../providers'
import { bool, fields, num, oneOf, str, type Fields } from '../util/fields'
import { clampTimeout, DEFAULT_TIMEOUT_SECS } from './precheck'
import { NEVER } from './schedule'
import { DEFAULT_GRACE_MINUTES, RunStatus, type Automation, type PrecheckResult, type Run } from './types'

/**
 * The layout of `automations.json`, format 2:
 *
 *   { "version": 2,
 *     "automations": [ { "id": "auto-…", "title": "…", "prompt": "…", "agent": "claude_code", "workspace": "…", "run_in": "folder",
 *                        "when": { "rule": "FREQ=…", "zone": "UTC", "from": 0 }, "enabled": true, "due_at": 0, "catch_up_minutes": 240, … } ],
 *     "runs": [ { "id": "arun-…", "automation": "auto-…", "slot": 0, "state": "finished", "by": "schedule", … } ] }
 *
 * A file without `version` is the earlier layout. An automation that cannot be read (an agent, place or type of value this
 * version does not know) goes to the shelf; an unreadable run (history only) is dropped.
 */
const VERSION = 2

export interface Contents {
  automations: Automation[]
  runs: Run[]
  /** Automations this version cannot read (an agent it does not know…): written back as they were, never scheduled. */
  shelf: unknown[]
  /** The file's format, when it is newer than this version writes. Nothing of it is read, and it is never written. */
  newer: number | null
}

/** Reads the file; throws when it is not one of ours at all. */
export function contents(raw: unknown): Contents {
  const file = fields(raw)
  const version = num(file.version, 1)
  const book: Contents = { automations: [], runs: [], shelf: [], newer: version > VERSION ? version : null }
  if (book.newer) return book
  const [readAutomation, readRun] = version === VERSION ? [automationFrom, runFrom] : [earlierAutomation, earlierRun]
  for (const entry of entries(file.automations)) {
    const a = attempt(readAutomation, entry)
    if (a) book.automations.push(a)
    else book.shelf.push(entry)
  }
  for (const entry of entries(file.runs)) {
    const run = attempt(readRun, entry)
    if (run) book.runs.push(run)
  }
  return book
}

function entries(raw: unknown): unknown[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new Error('expected a list of automations')
  return raw
}

function attempt<T>(read: (o: Fields) => T, entry: unknown): T | null {
  try {
    return read(fields(entry))
  } catch {
    return null
  }
}

/** A field that may be missing; a value of another type throws, as for one that may not. */
const or = <T, F>(v: unknown, read: (v: unknown) => T, fallback: F): T | F => (v === undefined || v === null ? fallback : read(v))
const text = (v: unknown): string => or(v, str, '')
const count = (v: unknown): number => or(v, num, 0)
const flag = (v: unknown): boolean => or(v, bool, false)
const maybeText = (v: unknown): string | null => or(v, str, null)
const maybeNum = (v: unknown): number | null => or(v, num, null)

/** An agent this version knows, if one the user took off the list: an unknown one never stands for another agent. */
function agent(v: unknown): AgentKind {
  if (!AgentKind.isAgent(v)) throw new Error('an unknown agent')
  return v
}

const precheck = (raw: unknown): Automation['precheck'] => {
  const o = fields(raw)
  const command = text(o.command)
  return command.trim() ? { command, timeout_secs: clampTimeout(count(o.timeout_secs) || DEFAULT_TIMEOUT_SECS) } : null
}

function automationFrom(o: Fields): Automation {
  const when = fields(o.when)
  return {
    id: str(o.id),
    name: str(o.title),
    prompt: str(o.prompt),
    agent: agent(o.agent),
    model: text(o.model),
    workspace: str(o.workspace),
    target: maybeText(o.folder),
    workspace_mode: oneOf(o.run_in, ['folder', 'new_worktree']) === 'folder' ? 'existing' : 'new_per_run',
    schedule: str(when.rule),
    timezone: text(when.zone),
    dtstart: num(when.from),
    enabled: bool(o.enabled),
    next_run_at: Math.min(num(o.due_at), NEVER),
    last_run_at: maybeNum(o.last_started_at),
    missed_run_grace_minutes: Math.max(1, num(o.catch_up_minutes)),
    precheck: precheck(o.gate),
    reuse_session: flag(o.continue_session),
    extra_args: text(o.agent_args),
    created_at: count(o.created_at),
    updated_at: count(o.updated_at)
  }
}

function runFrom(o: Fields): Run {
  return {
    id: str(o.id),
    automation_id: str(o.automation),
    title: text(o.title),
    scheduled_for: num(o.slot),
    status: oneOf(o.state, RunStatus.all()),
    trigger: oneOf(o.by, ['schedule', 'hand']) === 'hand' ? 'manual' : 'scheduled',
    session: maybeText(o.session),
    cwd: maybeText(o.folder),
    precheck: or(o.gate, outcomeFrom, null),
    error: maybeText(o.error),
    created_at: count(o.created_at),
    dispatched_at: maybeNum(o.started_at),
    finished_at: maybeNum(o.ended_at),
    occurrences: count(o.repeats) || 1,
    last_occurrence_at: maybeNum(o.last_repeat_at),
    rerun_of: maybeText(o.retry_of)
  }
}

function outcomeFrom(raw: unknown): PrecheckResult {
  const o = fields(raw)
  return {
    command: text(o.command),
    exit_code: maybeNum(o.exit_code),
    timed_out: flag(o.timed_out),
    duration_ms: count(o.millis),
    stdout: text(o.stdout),
    stderr: text(o.stderr),
    stdout_truncated: flag(o.stdout_cut),
    stderr_truncated: flag(o.stderr_cut),
    error: maybeText(o.error),
    started_at: count(o.started_at),
    completed_at: count(o.ended_at)
  }
}

/** The whole file as format 2. A field at its default is left out where that says the same. */
export function image({ automations, runs, shelf }: Contents): object {
  return {
    version: VERSION,
    automations: [...automations.map(automationImage), ...shelf],
    runs: runs.map(runImage)
  }
}

const unlessEmpty = (s: string): string | undefined => s || undefined
const unlessNull = <T>(v: T | null): T | undefined => v ?? undefined

const automationImage = (a: Automation): object => ({
  id: a.id,
  title: a.name,
  prompt: a.prompt,
  agent: a.agent,
  model: unlessEmpty(a.model),
  workspace: a.workspace,
  folder: unlessNull(a.target),
  run_in: a.workspace_mode === 'existing' ? 'folder' : 'new_worktree',
  when: { rule: a.schedule, zone: unlessEmpty(a.timezone), from: a.dtstart },
  enabled: a.enabled,
  due_at: a.next_run_at,
  last_started_at: unlessNull(a.last_run_at),
  catch_up_minutes: a.missed_run_grace_minutes,
  gate: unlessNull(a.precheck),
  continue_session: a.reuse_session,
  agent_args: unlessEmpty(a.extra_args),
  created_at: a.created_at,
  updated_at: a.updated_at
})

const runImage = (r: Run): object => ({
  id: r.id,
  automation: r.automation_id,
  title: r.title,
  slot: r.scheduled_for,
  state: r.status,
  by: r.trigger === 'manual' ? 'hand' : 'schedule',
  session: unlessNull(r.session),
  folder: unlessNull(r.cwd),
  gate: r.precheck ? outcomeImage(r.precheck) : undefined,
  error: unlessNull(r.error),
  created_at: r.created_at,
  started_at: unlessNull(r.dispatched_at),
  ended_at: unlessNull(r.finished_at),
  repeats: r.occurrences,
  last_repeat_at: unlessNull(r.last_occurrence_at),
  retry_of: unlessNull(r.rerun_of)
})

const outcomeImage = (p: PrecheckResult): object => ({
  command: p.command,
  exit_code: unlessNull(p.exit_code),
  timed_out: p.timed_out,
  millis: p.duration_ms,
  stdout: unlessEmpty(p.stdout),
  stderr: unlessEmpty(p.stderr),
  stdout_cut: p.stdout_truncated,
  stderr_cut: p.stderr_truncated,
  error: unlessNull(p.error),
  started_at: p.started_at,
  ended_at: p.completed_at
})

// The earlier layout.

function earlierAutomation(o: Fields): Automation {
  if (!str(o.id)) throw new Error('an automation without an id')
  return {
    id: str(o.id),
    name: text(o.name),
    prompt: text(o.prompt),
    // Its default agent was Claude Code.
    agent: or(o.agent, agent, 'claude_code'),
    model: text(o.model),
    workspace: text(o.workspace),
    target: maybeText(o.target),
    workspace_mode: or(o.workspace_mode, (v) => oneOf(v, ['existing', 'new_per_run']), 'existing'),
    schedule: text(o.schedule),
    timezone: text(o.timezone),
    dtstart: count(o.dtstart),
    enabled: or(o.enabled, bool, true),
    next_run_at: Math.min(count(o.next_run_at), NEVER),
    last_run_at: maybeNum(o.last_run_at),
    missed_run_grace_minutes: Math.max(1, or(o.missed_run_grace_minutes, num, DEFAULT_GRACE_MINUTES)),
    precheck: precheck(o.precheck),
    reuse_session: flag(o.reuse_session),
    extra_args: text(o.extra_args),
    created_at: count(o.created_at),
    updated_at: count(o.updated_at)
  }
}

const EARLIER_STATUS: Record<string, RunStatus> = {
  pending: 'starting',
  dispatched: 'running',
  completed: 'finished',
  skipped_precheck: 'gated',
  skipped_missed: 'missed',
  skipped_unavailable: 'unavailable',
  dispatch_failed: 'failed'
}

function earlierRun(o: Fields): Run {
  const status = or(o.status, str, 'pending')
  return {
    id: text(o.id),
    automation_id: text(o.automation_id),
    title: text(o.title),
    scheduled_for: count(o.scheduled_for),
    status: oneOf(EARLIER_STATUS[status], RunStatus.all()),
    trigger: or(o.trigger, (v) => oneOf(v, ['scheduled', 'manual']), 'scheduled'),
    session: maybeText(o.session),
    cwd: maybeText(o.cwd),
    precheck: or(o.precheck, earlierOutcome, null),
    error: maybeText(o.error),
    created_at: count(o.created_at),
    dispatched_at: maybeNum(o.dispatched_at),
    finished_at: maybeNum(o.finished_at),
    occurrences: count(o.occurrences) || 1,
    last_occurrence_at: maybeNum(o.last_occurrence_at),
    rerun_of: maybeText(o.rerun_of)
  }
}

function earlierOutcome(raw: unknown): PrecheckResult {
  const o = fields(raw)
  return outcomeFrom({ ...o, millis: o.duration_ms, stdout_cut: o.stdout_truncated, stderr_cut: o.stderr_truncated, ended_at: o.completed_at })
}
