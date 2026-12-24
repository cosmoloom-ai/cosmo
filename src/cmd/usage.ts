import * as limits from '../core/session/limits'
import { Roots } from '../core/session/session_files'
import * as stats from '../core/session/stats'
import { Usage } from './command'
import { type Context, pad } from './context'

const { Stats, Tokens } = stats

const tokens = (n: number): string => n.toLocaleString('en-US')
const dollars = (usd: number | null): string => (usd === null ? 'price not known' : `$${usd.toFixed(2)}`)

/** What the agents used, from their own records on this computer; `--days 1` is the last 24 hours. */
export async function usage(c: Context, { days }: { days: number | null }): Promise<void> {
  if (days === 0) throw new Usage('--days is 1 or more')
  const [used, windows] = await Promise.all([stats.collect(Roots.user(), days ?? 7), limits.collect(Roots.user())])
  const [cost, partial] = Stats.totalCost(used)
  const total = Stats.totalTokens(used)
  c.answer({ days: used.days, models: used.models, total: { tokens: total, cost_usd: cost, prices_missing: partial }, limits: windows }, () => {
    c.say(`Last ${days ?? 7} days: ${tokens(total)} tokens, about ${dollars(cost)} at list prices${partial ? ' (some models have no known price)' : ''}`)
    for (const row of used.models) c.say(`  ${pad(row.agent, 8)} ${pad(row.model, 28)} ${pad(tokens(Tokens.total(row.tokens)), 16)} ${dollars(row.cost)}`)
    for (const { provider, windows: all, limit } of windows) {
      for (const { label, used_percent } of all) c.say(`  ${provider}, limit ${label}: ${Math.round(used_percent)}% used`)
      if (limit) c.say(`  ${provider} is at a usage limit now`)
    }
  })
}
