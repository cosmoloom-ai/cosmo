import { useEffect, useReducer } from 'react'
import { agentName } from '../../lib/agent_names'
import type { AgentKind } from '../../../core/providers/types'
import { type Ask, flat, toolKind, type Work, type WorkGroup } from '../../../shared/work'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { currentPage, goTo } from '../../lib/nav'

/** Every session of the open projects; undefined until it is known. */
export const useWork = (): Work[] | undefined => useLive(live.sessions.work, 'all')

export const inGroup = (work: readonly Work[], group: WorkGroup): Work[] => work.filter((one) => one.group === group)

/** The session a row speaks for: the one of those that work for it that put it into its group. */
export const speaker = (work: Work): Work => flat([work]).find((one) => one.group === work.group && one.helpers.every(({ group }) => group !== work.group)) ?? work

/** What a row says under its title. */
export function saying(work: Work): string {
  const [ask] = work.asks
  if (ask?.kind === 'permission') return wants(ask)
  if (work.now) return work.now
  if (work.status === 'working') return t('work.status.working')
  if (work.status === 'error') return t(work.live ? 'work.stuck' : 'work.failed')
  return t(work.live || work.status === 'done' ? 'work.finished' : 'work.ended')
}

/** A question, and whose it is. */
export interface Asking {
  work: Work
  ask: Ask
}

/** What a session waits for the user with, and what those do it handed work to. */
export const asksOf = (work: Work): Asking[] => flat([work]).flatMap((one) => one.asks.map((ask) => ({ work: one, ask })))

/** What a permission is for, in a sentence. */
export function askTitle(ask: Ask, agent: AgentKind): string {
  const name = agentName(agent)
  if (ask.kind === 'approval') return t('ask.approve', { agent: name })
  return t(`ask.${toolKind(ask.tool)}`, { agent: name, tool: ask.tool ?? '' })
}

/** The same in a row of a list, with what it is about. */
function wants({ tool, text }: Ask): string {
  const kind = toolKind(tool)
  return text && kind !== 'tool' ? t(`ask.wants_${kind}`, { what: text.split('\n', 1)[0]! }) : t('ask.wants_tool', { tool: tool ?? '' })
}

const YES = 'Approved. Go ahead.'
const NO = 'Denied. Do not do this; choose another way or stop.'

export const answer = (work: Pick<Work, 'root'>, ask: Ask, reply: string): Promise<void | undefined> => attempt(() => api.sessions.answer(work.root, ask.item, reply), t('ask.failed'))
export const decide = (work: Pick<Work, 'root'>, ask: Ask, yes: boolean): Promise<void | undefined> => answer(work, ask, yes ? YES : NO)
/** Yes or no is all it takes. */
export const isDecision = (ask: Ask): boolean => ask.kind !== 'question'

/** Opens the talk. */
export const openWork = ({ root, id }: Pick<Work, 'root' | 'id'>): void => goTo({ place: 'task', run: id }, root)

/** A step soon after the last one goes by the same order. */
const WALK_MS = 10_000
let walk: { order: readonly string[]; to: string; at: number } | null = null

/**
 * Goes on to the next one after what is on screen, round and round. What was finished and is looked at now moves to another group: the
 * order stays for as long as one walks, or a step back would not lead back.
 */
export function openNext(work: readonly Work[], step: 1 | -1): void {
  const page = currentPage()
  const here = page.place === 'task' ? page.run : null
  const before = walk && walk.to === here && Date.now() - walk.at < WALK_MS ? walk.order : []
  const known = new Map(work.map((one) => [one.id, one]))
  const order = [...new Set([...before.filter((id) => known.has(id)), ...known.keys()])]
  const at = order.findIndex((id) => id === here)
  const to = order[at < 0 ? (step > 0 ? 0 : order.length - 1) : (at + step + order.length) % order.length]
  if (to === undefined) return
  walk = { order, to, at: Date.now() }
  openWork(known.get(to)!)
}

/** Draws the component again every half minute: how long ago something was moves on by itself. */
export function useMinutes(): void {
  const [, again] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = window.setInterval(again, 30_000)
    return () => window.clearInterval(timer)
  }, [])
}
