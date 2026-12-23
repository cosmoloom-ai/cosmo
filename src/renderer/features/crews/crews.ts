import { useState } from 'react'
import type { Crew, Seat } from '../../../core/crew'
import type { AgentKind } from '../../../core/providers'
import { attempt } from '../../kit/toasts'
import { inTheirWords, t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'

/** The crews of a workspace, kept up to date; `undefined` until they are known. */
export const useCrews = (root: string | null): Crew[] | undefined => useLive(live.crews.all, root)

/** `Lead + 3 members`. */
export const crewText = ({ members, workplace }: Crew): string => [members.length ? t('crew.lead_and', { count: members.length }) : t('crew.lead_alone'), ...(members.length && workplace === 'worktree' ? [t('crew.own_worktree')] : [])].join(' · ')

/** Its agents, each once, the leader's first. */
export const agentsOf = ({ leader, members }: Crew): AgentKind[] => [...new Set([leader, ...members].map(({ agent }) => agent))]

/** What a seat does, as the user reads it: agents get the English of a template until the user writes something of their own. */
export const instructionsOf = ({ instructions }: Seat): string => inTheirWords('crewtpl.', instructions)

/** A saved crew and how to change it. Changes show at once, and build on each other while the first is still being saved. */
export function useCrew(root: string | null, id: string): [crew: Crew | undefined, change: (patch: Partial<Crew>) => void] {
  const saved = useCrews(root)?.find((crew) => crew.id === id)
  const [draft, setDraft] = useState<Crew | null>(null)
  if (draft && JSON.stringify(draft) === JSON.stringify(saved)) setDraft(null)
  const crew = draft ?? saved
  const change = (patch: Partial<Crew>): void => {
    if (!root || !crew) return
    const next = { ...crew, ...patch }
    setDraft(next)
    void attempt(async () => {
      try {
        await api.crews.save(root, next)
      } catch (error) {
        setDraft(null)
        throw error
      }
    })
  }
  return [crew, change]
}
