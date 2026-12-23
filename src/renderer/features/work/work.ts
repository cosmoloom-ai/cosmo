import { useEffect, useReducer } from 'react'
import { specOf } from '../../../core/providers/catalog'
import type { AgentKind } from '../../../core/providers/types'
import { type Ask, flat, toolKind, type Work, type WorkGroup } from '../../../shared/work'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { currentPage, goTo } from '../../lib/nav'
import { missionSaying } from '../missions/words'

/** Every session of the open projects; undefined until it is known. */
export const useWork = (): Work[] | undefined => useLive(live.sessions.work, 'all')

export const inGroup = (work: readonly Work[], group: WorkGroup): Work[] => work.filter((one) => one.group === group)

/** The session a row speaks for: of a crew, the member that put it into its group. A mission speaks for itself: what its agents ask is answered on its page. */
export const speaker = (work: Work): Work => work.mission ? work : flat([work]).find((one) => one.group === work.group && one.helpers.every(({ group }) => group !== work.group)) ?? work

/** What a row says under its title. */
export function saying(work: Work): string {
  if (work.mission) {
    const asking = work.mission.asks ? undefined : flat(work.helpers).find(({ status }) => status === 'waiting')
    return asking ? `${asking.title}: ${saying(asking)}` : missionSaying(work.mission)
  }
  const [ask] = work.asks
  if (ask?.kind === 'permission') return wants(ask)
  if (work.now) return work.now
  if (work.status === 'working') return t('work.status.working')
  if (work.status === 'error') return t(work.live ? 'work.stuck' : 'work.failed')
  return t(work.live || work.status === 'done' ? 'work.finished' : 'work.ended')
}

/** What a permission is for, in a sentence. */
export function askTitle(ask: Ask, agent: AgentKind): string {
  const name = specOf(agent).name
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

export const openWork = ({ root, id, mission }: Pick<Work, 'root' | 'id' | 'mission'>): void => goTo(mission ? { place: 'mission', id } : { place: 'task', run: id }, root)
/** Goes on to the next one after what is on screen, round and round. */
export function openNext(work: readonly Work[], step: 1 | -1): void {
  const page = currentPage()
  const at = work.findIndex(({ id }) => (page.place === 'task' && page.run === id) || (page.place === 'mission' && page.id === id))
  const next = work[at < 0 ? (step > 0 ? 0 : work.length - 1) : (at + step + work.length) % work.length]
  if (next) openWork(next)
}

/** Draws the component again every half minute: how long ago something was moves on by itself. */
export function useMinutes(): void {
  const [, again] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = window.setInterval(again, 30_000)
    return () => window.clearInterval(timer)
  }, [])
}
