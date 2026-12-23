import path from 'node:path'
import * as automations from '../core/automations'
import * as schedule from '../core/automations/schedule'
import { AppConfig } from '../core/config'
import { inside } from '../core/git'
import { now } from '../core/model'
import { AgentKind } from '../core/providers'
import * as worktrees from '../core/worktrees'
import { call } from './app'
import { Usage } from './command'
import type { Context, Words } from './context'
import { folderOf } from './paths'

type Automation = automations.Automation

/** What `add` and `edit` take. */
interface Given extends Words {
  id: string | null
  name: string | null
  prompt: string | null
  trigger: string | null
  time: string | null
  day: string | null
  timezone: string | null
  agent: string | null
  model: string | null
  workspace: string | null
  worktree: string | null
  newWorktree: boolean
  precheck: string | null
  precheckTimeout: number | null
  reuseSession: boolean
  freshSession: boolean
  extraAgentArgs: string | null
  missedRunGraceMinutes: number | null
  enabled: boolean
  disabled: boolean
}

interface Named extends Words {
  id: string | null
}

function idOf(a: Named): string {
  const id = a.words[0] ?? a.id
  if (id === null) throw new Usage()
  return id
}

function found(book: automations.Book, id: string): Automation {
  const automation = book.get(id)
  if (!automation) throw new Error(`no automation \`${id}\` (see \`cosmo automation list\`)`)
  return automation
}

/** Its last run, for people and for `--json`. */
const json = (a: Automation, book: automations.Book): object => ({
  ...a,
  schedule_label: schedule.labelEn(a.schedule),
  last_run: book.latestRun(a.id)
})

const next = (a: Automation): string => (a.enabled ? schedule.localTime(a.next_run_at) : '-')

function lastRun(a: Automation, book: automations.Book): string | null {
  const run = book.latestRun(a.id)
  return run && `${run.status} ${schedule.localTime(automations.Run.listedAt(run))}`
}

export function list(c: Context): void {
  const book = automations.load()
  c.answer(
    book.automations.map((a) => json(a, book)),
    () => {
      if (book.automations.length === 0) c.say('No automations. Add one with `cosmo automation add`.')
      for (const a of book.automations) {
        const last = lastRun(a, book) ?? 'never ran'
        c.say(`${a.id}  ${a.enabled ? 'enabled' : 'paused'}  ${a.name}  ${schedule.labelEn(a.schedule)}  next ${next(a)}  last ${last}`)
      }
    }
  )
}

export function show(c: Context, args: Named): void {
  const book = automations.load()
  const a = found(book, idOf(args))
  const last = lastRun(a, book)
  c.answer(json(a, book), () => {
    c.say(`${a.id}  ${a.name}`)
    const rows: [string, string | false | null][] = [
      ['state:    ', a.enabled ? 'enabled' : 'paused'],
      ['schedule: ', `${schedule.labelEn(a.schedule)} (${a.schedule})${a.timezone && ` in ${a.timezone}`}`],
      ['next run: ', next(a)],
      ['agent:    ', `${AgentKind.id(a.agent)}${a.model && ` (${a.model})`}`],
      ['workspace:', a.workspace],
      ['runs in:  ', a.workspace_mode === 'new_per_run' ? 'a new worktree per run' : (a.target ?? a.workspace)],
      ['precheck: ', a.precheck && `${a.precheck.command} (timeout ${a.precheck.timeout_secs}s)`],
      ['session:  ', a.reuse_session ? 'reuse the previous live session' : 'fresh per run'],
      ['extra args:', a.extra_args],
      ['missed-run grace:', `${a.missed_run_grace_minutes} min`],
      ['prompt:\n   ', a.prompt.replaceAll('\n', '\n    ')],
      ['last run: ', last]
    ]
    for (const [name, value] of rows) if (value) c.say(`  ${name} ${value}`)
  })
}

export async function add(c: Context, a: Given): Promise<void> {
  const draft: automations.Draft = {
    ...automations.Draft.default(),
    ...(await target(c, a)),
    enabled: true,
    schedule: schedule.buildRrule('daily', 9, 0, 1)
  }
  fill(draft, a)
  draft.agent ??= AppConfig.load().default_agent
  const { made, book } = automations.update((b) => ({ made: b.create(draft, now()), book: b }))
  const when = made.enabled ? `, next run ${schedule.localTime(made.next_run_at)}` : ', paused'
  c.answer(json(made, book), () => c.say(`Added ${made.id} "${made.name}": ${schedule.labelEn(made.schedule)}${when}.`))
}

export function edit(c: Context, a: Given): void {
  const id = idOf(a)
  const { made, book } = automations.update((b) => {
    const before = found(b, id)
    const draft = automations.Draft.of(before)
    fill(draft, a)
    // Another agent has other models.
    if (a.agent !== null && a.model === null && draft.agent !== before.agent) draft.model = ''
    return { made: b.edit(id, draft, now()), book: b }
  })
  c.answer(json(made, book), () => c.say(`Updated ${made.id} "${made.name}".`))
}

/** The workspace and folder a new automation runs in: the flags, else the worktree this runs in. */
async function target(c: Context, a: Given): Promise<{ workspace: string; target: string | null }> {
  const start = a.workspace === null ? c.root : folderOf(a.workspace)
  const all = await worktrees.list(start)
  const workspace = path.normalize(all.find((w) => w.is_main)?.path ?? start)
  if (a.workspace !== null || a.worktree !== null) return { workspace, target: a.worktree === null ? null : folderOf(a.worktree) }
  const here = all.find((w) => !w.is_main && inside(process.cwd(), w.path))
  return { workspace, target: here ? path.normalize(here.path) : null }
}

/** Puts the flags into `draft`; what was not given stays. */
function fill(draft: automations.Draft, a: Given): void {
  draft.name = a.name ?? draft.name
  draft.prompt = a.prompt ?? draft.prompt
  draft.schedule = scheduleOf(a) ?? draft.schedule
  draft.timezone = a.timezone ?? draft.timezone
  if (a.agent !== null) {
    draft.agent = automations.agentNamed(a.agent)
    if (draft.agent === null) throw new Error(`unknown agent \`${a.agent}\` (see \`cosmo agent installed\`)`)
  }
  draft.model = a.model ?? draft.model
  if (a.newWorktree) Object.assign(draft, { workspace_mode: 'new_per_run', target: null })
  else if (a.worktree !== null) Object.assign(draft, { workspace_mode: 'existing', target: folderOf(a.worktree) })
  if (a.precheck !== null) draft.precheck = a.precheck.trim() ? { command: a.precheck, timeout_secs: draft.precheck?.timeout_secs ?? 0 } : null
  if (a.precheckTimeout !== null) {
    if (!draft.precheck) throw new Usage('--precheck-timeout needs a --precheck command')
    draft.precheck.timeout_secs = a.precheckTimeout
  }
  if (a.reuseSession || a.freshSession) draft.reuse_session = !a.freshSession
  draft.extra_args = a.extraAgentArgs ?? draft.extra_args
  draft.missed_run_grace_minutes = a.missedRunGraceMinutes ?? draft.missed_run_grace_minutes
  if (a.enabled || a.disabled) draft.enabled = !a.disabled
}

/** The schedule of `--trigger`: a preset at `--time` on `--day`, or a cron or RRULE text as it is. */
export function scheduleOf({ trigger, time, day }: Pick<Given, 'trigger' | 'time' | 'day'>): string | null {
  const preset = trigger === null ? null : schedule.Preset.parse(trigger)
  if (preset === null && (time !== null || day !== null)) throw new Usage('--time and --day go with --trigger hourly|daily|weekdays|weekly')
  if (trigger === null) return null
  if (preset === null) {
    try {
      schedule.parse(trigger)
    } catch (e) {
      throw new Error('invalid trigger', { cause: e })
    }
    return trigger.trim()
  }
  const at = time === null ? (preset === 'hourly' ? [0, 0] : [9, 0]) : schedule.parseTime(time)
  if (!at) throw new Usage(`--time ${time}: use HH:MM`)
  const weekday = day === null ? 1 : schedule.parseDay(day)
  if (weekday === null) throw new Usage(`--day ${day}: use 0-6 (0 = Sunday) or a day name`)
  return schedule.buildRrule(preset, at[0]!, at[1]!, weekday)
}

export function remove(c: Context, args: Named): void {
  const id = idOf(args)
  const gone = automations.update((book) => book.remove(id))
  c.answer({ removed: gone.id }, () => c.say(`Removed ${gone.id} "${gone.name}" and its run history.`))
}

export function setEnabled(c: Context, args: Named, on: boolean): void {
  const id = idOf(args)
  const { made, book } = automations.update((b) => ({ made: b.setEnabled(id, on, now()), book: b }))
  c.answer(json(made, book), () => c.say(on ? `Enabled ${made.id}; next run ${schedule.localTime(made.next_run_at)}.` : `Paused ${made.id}.`))
}

export function history(c: Context, a: Named & { limit: number | null }): void {
  const book = automations.load()
  const { id } = found(book, idOf(a))
  const runs = book.runsOf(id).slice(0, a.limit ?? undefined)
  c.answer(runs, () => {
    if (runs.length === 0) c.say('No runs yet.')
    for (const r of runs) {
      const times = r.occurrences > 1 ? ` ×${r.occurrences}` : ''
      const detail = r.error ?? (r.session ? `session ${r.session}` : '')
      c.say(`${r.id}  ${schedule.localTime(automations.Run.listedAt(r))}  ${r.status}${times}  ${r.trigger}  ${detail}`)
    }
  })
}

/** Runs it now in the open app. */
export async function run(c: Context, args: Named): Promise<void> {
  const { id } = found(automations.load(), idOf(args))
  const started: { id: string } = await call(c, 'automation.run', { id })
  c.answer(started, () => c.say(`Started ${id} (run ${started.id}).`))
}
