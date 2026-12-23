import { AppConfig } from '../config'
import { lookup, t, tf } from '../i18n'
import { Effort, type Permission } from '../providers'
import type { Change } from '../link/adapter'
import type { Link } from '../link/link'
import { choice } from '../providers/launch'
import { effortKeyOrder, listedModel, type ModelEntry, variantFor } from '../providers/models'
import { effortWord, footerEffort, liveControls, ModeCycle, type EffortKeys } from '../session'
import { logWarn } from '../store'
import type { TermSession } from '../term'
import { sleep } from '../util/async'
import { reason } from '../util/paths'
import { since, type AgentProcess, type Run } from './run'
import type { Sessions } from './sessions'
import type { Applied, LiveChange } from './types'

/** Between a command and its Enter, and then until the agent did it. */
const BEFORE_ENTER_MS = 150
const COMMAND_TAKES_MS = 600
/** How long a key may take to show in the agent's footer. */
const KEY_SHOWS_MS = 1500
/** No agent has more permission modes. */
const MOST_MODES = 6

/**
 * Model, effort and permission mode of a session, changed while it runs: typed into the agent's own UI where that can do it (Claude's
 * `/model`, `/effort` and Shift+Tab, Codex's effort keys), else saved for its next start. The session shows the new setting at once.
 */
export class LiveChanges {
  constructor(private readonly sessions: Sessions) {}

  /** What the running agent can change by itself; anything else waits for the session's next start. */
  can(run: Run): LiveChange {
    const { proc, info } = run
    const { link } = proc
    if (run.live && link) return { model: link.can({ model: 'any' }), effort: link.can({ effort: 'any' }), access: link.can({ access: 'auto' }) || link.can({ access: 'plan' }) }
    const controls = liveControls(info.agent)
    if (!run.live || !proc.ready || !proc.running) return { model: false, effort: false, access: false }
    // The keys step among the levels of the model that runs: another one picked for the next start takes the effort along.
    const keys = controls.effort_keys !== null && proc.model === info.model && (this.runningModel(run)?.efforts.length ?? 0) > 0
    return { model: controls.model_command !== null, effort: controls.effort_command !== null || keys, access: controls.mode_cycle !== null }
  }

  setModel(run: Run, name: string): Applied {
    const model = name.trim()
    if (!model || /\s/.test(model)) throw new Error(t('session.no_model_name'))
    run.spec.seat.model = model
    run.info.model = model
    const { link } = run.proc
    if (link) return this.tell(run, link, { model: this.named(run).model }, 'model', { model })
    const live = this.can(run).model
    if (live) {
      run.proc.pending.model = model
      run.proc.model = model
    }
    return this.applied(run, live, 'chat.model_next_resume', { model })
  }

  setEffort(run: Run, effort: Effort): Applied {
    const { link } = run.proc
    if (link) {
      run.spec.seat.effort = effort
      run.info.effort = effort
      return this.tell(run, link, { effort: this.named(run).level }, 'effort', { effort: effortName(effort) })
    }
    const model = liveControls(run.info.agent).effort_keys && this.runningModel(run)
    const live = this.can(run).effort && (!model || effortPlan(model, effort) !== null)
    run.spec.seat.effort = effort
    run.info.effort = effort
    if (live) run.proc.pending.effort = effort
    return this.applied(run, live, 'chat.effort_next_resume', { effort: effortName(effort) })
  }

  setAccess(run: Run, access: Permission): Applied {
    const { link } = run.proc
    if (link) {
      run.spec.seat.permission = access
      const applied = access === 'inherit' ? 'next_resume' : this.tell(run, link, { access }, 'access', { access: accessName(access) })
      if (applied === 'live') run.info.permission = access
      return applied
    }
    const cycle = liveControls(run.info.agent).mode_cycle
    const live = this.can(run).access && cycle !== null && ModeCycle.knows(cycle, access)
    run.spec.seat.permission = access
    if (live) {
      run.proc.pending.access = access
      run.info.permission = access
    }
    return this.applied(run, live, 'chat.access_next_resume', { access: accessName(access) })
  }

  /** What the agent calls the model and the effort of `run`; null: its own. */
  private named({ info }: Run): { model: string | null; level: string | null } {
    return choice(info.agent, AppConfig.provider(this.sessions.config, info.agent), info.model, info.effort)
  }

  /** A connected agent is told at once; what it cannot change now waits for its next start. */
  private tell(run: Run, link: Link, change: Change, what: 'model' | 'effort' | 'access', words: Record<string, string>): Applied {
    const live = run.live && link.can(change)
    if (live) link.change(change)
    if (live && what === 'model') run.proc.model = run.info.model
    this.sessions.note(run, tf(live ? `chat.${what}_switched` : `chat.${what}_next_resume`, words))
    this.sessions.touch(run)
    return live ? 'live' : 'next_resume'
  }

  private applied(run: Run, live: boolean, later: string, words: Record<string, string>): Applied {
    if (live) this.sessions.wake(run)
    else this.sessions.note(run, tf(later, words))
    this.sessions.touch(run)
    return live ? 'live' : 'next_resume'
  }

  /** Type what waits: commands at the agent's prompt, its mode key also while it works; nothing over a dialog. */
  apply(run: Run): void {
    const { proc, info } = run
    const { pending } = proc
    const idle = info.state === 'idle'
    const access = idle || info.state === 'working' ? pending.access : undefined
    const model = idle ? pending.model : undefined
    const effort = idle ? pending.effort : undefined
    if (access === undefined && model === undefined && effort === undefined) return
    const term = proc.composer
    if (!term) return
    if (idle) delete pending.model
    if (idle) delete pending.effort
    delete pending.access
    proc.typing = true
    void this.type(run, term, { model, effort, access })
      .catch((e: unknown) => logWarn(`changing session ${run.id}: ${reason(e)}`))
      .finally(() => {
        proc.typing = false
        this.sessions.wake(run)
      })
  }

  /** One after another, each once the agent reacted to the one before. */
  private async type(run: Run, term: TermSession, { model, effort, access }: AgentProcess['pending']): Promise<void> {
    const { sessions } = this
    const { model_command, effort_command, effort_keys, mode_cycle } = liveControls(run.info.agent)
    if (model !== undefined && model_command) {
      await command(term, model_command.replace('{model}', model))
      sessions.note(run, tf('chat.model_switched', { model }))
    }
    if (effort !== undefined && effort_command) {
      await command(term, effort_command.replace('{effort}', effortWord(effort)))
      sessions.note(run, tf('chat.effort_switched', { effort: effortName(effort) }))
    } else if (effort !== undefined && effort_keys) {
      const running = this.runningModel(run)
      const plan = running && effortPlan(running, effort)
      const done = plan !== null && (await walkEffort(term, effort_keys, plan))
      sessions.note(run, tf(done ? 'chat.effort_switched' : 'chat.effort_not_switched', { effort: effortName(effort) }))
    }
    if (access !== undefined && mode_cycle) {
      const done = await cycleMode(term, mode_cycle, access)
      sessions.note(run, tf(done ? 'chat.access_switched' : 'chat.access_not_switched', { access: accessName(access) }))
    }
  }

  private runningModel({ info, proc }: Run): ModelEntry | null {
    return runningModel(AppConfig.provider(this.sessions.config, info.agent), info.model, () => proc.running?.lines() ?? [])
  }
}

/**
 * The listed model a session runs: the one it was started with, or for one left to the agent's own default, the listed model that its
 * footer names together with a level (`GPT-6 Astra high`).
 */
export function runningModel(settings: Parameters<typeof listedModel>[0], model: string, screen: () => readonly string[]): ModelEntry | null {
  const known = listedModel(settings, model)
  if (known) return known
  if (model.trim() && model !== 'default') return null
  const lines = screen()
  const isShown = ({ label, id, efforts }: ModelEntry): boolean => {
    const level = footerEffort(lines, [label, id])
    return level !== null && (level === 'default' || efforts.some((e) => e.toLowerCase() === level))
  }
  return settings.listed?.models.find((entry) => entry.efforts.length > 0 && isShown(entry)) ?? null
}

/** Where stepping an agent's effort keys has to end. */
export interface EffortPlan {
  /** The model's levels as the keys walk them. */
  order: string[]
  target: string
  /** The model's own level, which the footer may show as `default`. */
  own: string | null
  /** What the footer calls the model. */
  names: string[]
}

/** How to get to `effort` on a listed model (`default`: its own level); null when it lacks the level or the keys do not reach it. */
export function effortPlan(model: ModelEntry, effort: Effort): EffortPlan | null {
  const target = variantFor(model.efforts, effort) ?? (effort === 'default' ? model.default_effort : null)
  // Codex's keys stop below Ultra.
  if (target === null || target.toLowerCase() === 'ultra') return null
  return { order: effortKeyOrder(model.efforts), target, own: model.default_effort, names: [model.label, model.id] }
}

/**
 * Step until the footer shows the level, each key once the one before shows. A level the model does not list counts as its own, where
 * Codex starts from. False when the footer is not there or stops following.
 */
export async function walkEffort(term: Pick<TermSession, 'lines' | 'write'>, keys: EffortKeys, plan: EffortPlan, patience = KEY_SHOWS_MS): Promise<boolean> {
  const read = (): string | null => footerEffort(term.lines(), plan.names)
  const placeOf = (level: string | null): number => plan.order.findIndex((l) => l.toLowerCase() === level?.toLowerCase())
  const goal = placeOf(plan.target)
  let level = read()
  if (goal < 0) return false
  for (let step = 0; step <= plan.order.length && level !== null; step++) {
    const found = placeOf(level)
    const at = found < 0 ? Math.max(0, placeOf(plan.own)) : found
    if (at === goal) return true
    term.write(goal > at ? keys.raise : keys.lower)
    level = await changed(read, level, patience)
  }
  return false
}

/** Press the mode key until the footer shows `target`; false when the screen does not react or the modes went round without it. */
export async function cycleMode(term: Pick<TermSession, 'lines' | 'write'>, cycle: ModeCycle, target: Permission, patience = KEY_SHOWS_MS): Promise<boolean> {
  const read = (): Permission => ModeCycle.current(cycle, term.lines())
  const start = read()
  let mode: Permission | null = start
  for (let step = 0; step < MOST_MODES && mode !== target; step++) {
    term.write(cycle.key)
    mode = await changed(read, mode, patience)
    if (mode === null || mode === start) return false
  }
  return mode === target
}

/** What `read` gives once it is no longer `before`; null when that takes longer than `patience`. A footer may be gone for a moment. */
async function changed<T>(read: () => T | null, before: T | null, patience: number): Promise<T | null> {
  const from = performance.now()
  while (since(from) < patience) {
    await sleep(50)
    const now = read()
    if (now !== null && now !== before) return now
  }
  return null
}

async function command(term: TermSession, text: string): Promise<void> {
  term.write(text)
  await sleep(BEFORE_ENTER_MS)
  term.write('\r')
  await sleep(COMMAND_TAKES_MS)
}

const effortName = (effort: Effort): string => (effort === 'default' ? t('chat.effort_default') : (lookup('core', Effort.key(effort)) ?? Effort.plainName(effort)))
const accessName = (access: Permission): string => t(`chat.access_${access}`)
