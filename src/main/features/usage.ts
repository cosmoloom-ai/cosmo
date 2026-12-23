import { HistoryAgent } from '../../core/session/history'
import * as limits from '../../core/session/limits'
import { Roots } from '../../core/session/session_files'
import * as stats from '../../core/session/stats'
import type { AgentKind } from '../../core/providers'
import { coalesce } from '../../core/util/timing'
import type { UsageNow } from '../../shared/usage'
import type { App } from '../app'
import { snapshot } from '../ipc/live'

/** A turn that ends writes what it used; the records are read again when it is quiet for so long, at the latest after a minute. */
const QUIET_MS = 5_000
const LATEST_MS = 60_000

/** An agent's limits as it said them last. */
export interface AgentLimits extends Omit<limits.RateLimits, 'provider'> {
  agent: AgentKind
}

const limitsNow = async (): Promise<AgentLimits[]> => (await limits.collect(Roots.user())).map(({ provider, ...rest }) => ({ ...rest, agent: HistoryAgent.kind(HistoryAgent.parse(provider)!) }))

async function readNow(): Promise<UsageNow> {
  const { days } = await stats.collect(Roots.user(), 1)
  const midnight = new Date()
  const today = [midnight.getFullYear(), String(midnight.getMonth() + 1).padStart(2, '0'), String(midnight.getDate()).padStart(2, '0')].join('-')
  return { limits: await limitsNow(), today: days.filter(({ day }) => day === today).map(({ agent, tokens }) => ({ agent: HistoryAgent.kind(agent), tokens: stats.Tokens.total(tokens) })) }
}

/** What the agents used, from their own records on this computer. */
export const usageFeature = (app: App) => ({
  call: {
    stats: (days: number): Promise<stats.Stats> => stats.collect(Roots.user(), days),
    limits: limitsNow
  },
  live: {
    /** For the foot of the sidebar. While another program is in front nothing is read. */
    now: snapshot<'all', UsageNow>(readNow, (_key, changed) => {
      let missed = false
      const update = coalesce(() => {
        missed = !app.sessions.inFront
        if (!missed) changed()
      }, QUIET_MS, LATEST_MS)
      const stops = [app.sessions.on('run', update), app.sessions.on('front', (front) => {
        if (front && missed) update()
      })]
      return () => {
        update.cancel()
        stops.forEach((stop) => stop())
      }
    })
  }
})
