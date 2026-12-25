import { AppConfig } from '../core/config'
import { ProjectUsage } from '../core/orchestrator/project_usage'
import { SessionDb } from '../core/orchestrator/session_db'
import * as limits from '../core/session/limits'
import { Roots } from '../core/session/session_files'
import * as stats from '../core/session/stats'
import { Usage } from './command'
import { type Context, pad } from './context'

const { Stats, Tokens } = stats

const tokens = (n: number): string => n.toLocaleString('en-US')
const dollars = (usd: number | null): string => (usd === null ? 'price not known' : `$${usd.toFixed(2)}`)

/** What the agents used in the project the command runs in, as Cosmo shows it too. */
async function ofProject(c: Context, days: number): Promise<stats.Stats> {
  if (!c.inWorkspace()) throw new Error('not in a Cosmo workspace: no .cosmo folder here or above, and COSMO_WORKSPACE is not set')
  const db = new SessionDb(c.store.runsDir())
  try {
    return await new ProjectUsage(c.root, () => AppConfig.worktreeBase(AppConfig.load()), db).read(days)
  } finally {
    await db.close()
  }
}

/** What the agents used, from their own records on this computer; `--days 1` is the last 24 hours, with `--project` today. */
export async function usage(c: Context, { days, project }: { days: number | null; project: boolean }): Promise<void> {
  if (days === 0) throw new Usage('--days is 1 or more')
  const [used, windows] = await Promise.all([project ? ofProject(c, days ?? 7) : stats.collect(Roots.user(), days ?? 7), limits.collect(Roots.user())])
  const [cost, partial] = Stats.totalCost(used)
  const total = Stats.totalTokens(used)
  c.answer({ days: used.days, models: used.models, total: { tokens: total, cost_usd: cost, prices_missing: partial }, limits: windows }, () => {
    c.say(`Last ${days ?? 7} days${project ? ' in this project' : ''}: ${tokens(total)} tokens, about ${dollars(cost)} at list prices${partial ? ' (some models have no known price)' : ''}`)
    for (const row of used.models) c.say(`  ${pad(row.agent, 12)} ${pad(row.model, 28)} ${pad(tokens(Tokens.total(row.tokens)), 16)} ${dollars(row.cost)}`)
    for (const { provider, windows: all, limit } of windows) {
      for (const { label, used_percent } of all) c.say(`  ${provider}, limit ${label}: ${Math.round(used_percent)}% used`)
      if (limit) c.say(`  ${provider} is at a usage limit now`)
    }
  })
}
