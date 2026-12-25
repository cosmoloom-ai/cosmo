import type { Stats } from '../../../core/session/stats'
import { Empty } from '../../kit/text'
import { compact, dollars } from '../../lib/format'
import { t } from '../../lib/i18n'
import { byPart, total, UsageChart } from './usage_chart'
import styles from './usage.module.css'

/** All that was used in the last `days` days: how many tokens, by whom, what they cost, and on which day. `hint`: said while there is nothing. */
export function Totals({ days, stats, hint }: { days: number; stats: Stats; hint: string }) {
  const { models } = stats
  if (!models.length) return <Empty icon="gauge" title={t('usage.no_stats')} hint={hint} />
  const priced = models.filter(({ cost }) => cost !== null)
  return (
    <section className={styles.totals} data-setting="usage.tokens">
      <dl>
        <div><dt>{t('usage.tokens')}</dt><dd data-testid="usage-tokens">{compact(models.reduce((sum, row) => sum + total(row.tokens), 0))}</dd></div>
        {priced.length > 0 && <div><dt>{t('usage.cost')}</dt><dd data-testid="usage-cost">{dollars(priced.reduce((sum, { cost }) => sum + cost!, 0))}</dd></div>}
        <ul>{byPart(models).map(({ id, label, tokens }) => <li key={id}><i data-agent={id} />{label}<span>{compact(tokens)}</span></li>)}</ul>
      </dl>
      {priced.length > 0 && <p>{t(priced.length < models.length ? 'usage.cost_partial' : 'usage.cost_note')}</p>}
      <UsageChart rows={stats.days} count={days} />
    </section>
  )
}
