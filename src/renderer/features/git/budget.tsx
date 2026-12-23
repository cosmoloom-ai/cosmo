import type { RateLimit } from '../../../core/gh_actions'
import { Tag } from '../../kit/text'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'

const NAMES = { core: 'gh.budget_rest', search: 'gh.budget_search', graphql: 'gh.budget_graphql' } as const

/** GitHub answers so many requests an hour: said when less than a tenth of them is left, for then the lists soon stay as they are. */
export function LowBudget({ root }: { root: string }) {
  const budget: RateLimit | null | undefined = useLive(live.forge.budget, { root })
  if (!budget) return null
  const kinds = [budget.core, budget.graphql].filter(({ limit, remaining }) => limit > 0 && remaining * 10 < limit).toSorted((a, b) => a.remaining / a.limit - b.remaining / b.limit)
  const [least] = kinds
  if (!least) return null
  const minutes = (reset: number): number => Math.max(0, Math.ceil(reset / 60 - Date.now() / 60_000))
  const all = (['core', 'search', 'graphql'] as const).map((name) => {
    const { remaining, limit, reset } = budget[name]
    return t('gh.budget_line', { name: t(NAMES[name]), left: remaining, limit, min: minutes(reset) })
  })
  return <span role="status" data-tip={all.join('\n')}><Tag tone="wait">{t('forge.budget_low', { left: least.remaining })}</Tag></span>
}
