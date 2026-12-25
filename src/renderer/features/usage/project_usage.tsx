import { type ReactNode, useCallback, useEffect, useState } from 'react'
import type { Counted, ModelRow, Stats } from '../../../core/session/stats'
import { PageHead } from '../../app/page_head'
import { IconButton } from '../../kit/button'
import { Select } from '../../kit/menu'
import { AgentGlyph, Busy } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { agentName } from '../../lib/agent_names'
import { compact, dollars, whole } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { kindOf, total } from './usage_chart'
import { Totals } from './usage_totals'
import styles from './usage.module.css'

const EVER = 'ever'
const PERIODS = ['7', '30', '90', EVER] as const
type Period = (typeof PERIODS)[number]
/** For all time the chart begins with the first use, but shows no more than a year and no less than a week. */
const [LEAST, MOST] = [7, 365]

function daysSince(first: string | undefined): number {
  const [year, month, day] = (first ?? '').split('-').map(Number)
  const days = first ? Math.round((Date.now() - new Date(year!, month! - 1, day).getTime()) / 86_400_000) + 1 : 0
  return Math.min(MOST, Math.max(LEAST, days))
}

/** What the agents used in this project: how much each of them, and what that costs. */
export default function ProjectUsage({ head, root }: { head: ReactNode; root: string }) {
  const [period, setPeriod] = useState<Period>('30')
  /** With what it is of: another period or project keeps what is there until it has come. */
  const [read, setRead] = useState<{ root: string; days: number; stats: Stats } | null>(null)
  const [busy, setBusy] = useState(true)
  // It changes a moment after a turn ends: then there is more to count.
  const now = useLive(live.usage.now, 'all')

  const load = useCallback(async (current: () => boolean): Promise<void> => {
    setBusy(true)
    await attempt(async () => {
      const stats = await api.usage.project(root, period === EVER ? null : Number(period))
      if (current()) setRead({ root, stats, days: period === EVER ? daysSince(stats.days[0]?.day) : Number(period) })
    })
    if (current()) setBusy(false)
  }, [root, period])
  useEffect(() => {
    let current = true
    void load(() => current)
    return () => void (current = false)
  }, [load, now])

  const shown = read?.root === root ? read : null
  return (
    <>
      <PageHead controls={<>
        <Select bare name={t('usage.period')} value={period} onChange={(next) => setPeriod(next as Period)} options={PERIODS.map((days) => ({ value: days, label: t(days === EVER ? 'usage.ever' : 'usage.last_days', { days }) }))} />
        <IconButton icon="refresh-cw" tip={t('usage.reload')} aria-busy={busy} disabled={busy} onClick={() => load(() => true)} />
      </>}>{head}</PageHead>
      <div className={styles.scroll}>
        <div className={styles.page}>
          {shown ? <Totals days={shown.days} stats={shown.stats} hint={t('usage.project_none')} /> : busy && <Busy>{t('usage.reading')}</Busy>}
          {shown && shown.stats.models.length > 0 && <Agents rows={shown.stats.models} />}
          {shown && <p>{t('usage.project_note')}</p>}
        </div>
      </div>
    </>
  )
}

/** The agents with what each used, the one that used most first, and under each its models. */
function Agents({ rows }: { rows: readonly ModelRow[] }) {
  const agents = [...Map.groupBy(rows, ({ agent }) => agent)].map(([agent, models]) => ({ agent, models, all: sumOf(agent, models) })).sort((a, b) => total(b.all.tokens) - total(a.all.tokens))
  return (
    <table className={`${styles.models} ${styles.agents}`} data-testid="usage-agents">
      <thead><tr>{['usage.agent', 'usage.tokens', 'usage.input', 'usage.output', 'usage.cache', 'usage.cost_short'].map((key) => <th key={key}>{t(key)}</th>)}</tr></thead>
      {agents.map(({ agent, models, all }) => (
        <tbody key={agent}>
          <tr><td><span><AgentGlyph agent={kindOf(agent)} size={18} /><span>{agentName(kindOf(agent))}</span></span></td><Numbers of={all} /></tr>
          {models.map((row) => <tr key={row.model} data-model=""><td>{row.model}</td><Numbers of={row} /></tr>)}
        </tbody>
      ))}
    </table>
  )
}

/** All that an agent used. Its cost is that of the models with a price; null: none has one. */
function sumOf(agent: Counted, models: readonly ModelRow[]): Omit<ModelRow, 'model'> {
  const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  for (const row of models) for (const kind of Object.keys(tokens) as (keyof typeof tokens)[]) tokens[kind] += row.tokens[kind]
  const costs = models.flatMap(({ cost }) => cost ?? [])
  return { agent, tokens, cost: costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : null }
}

const Numbers = ({ of: { tokens, cost } }: { of: Omit<ModelRow, 'model'> }) => (
  <>
    {[total(tokens), tokens.input, tokens.output, tokens.cache_read + tokens.cache_write].map((n, i) => <td key={i} data-tip={whole(n)}>{compact(n)}</td>)}
    <td className={cost === null ? 'dim' : undefined}>{cost === null ? t('usage.unpriced') : dollars(cost)}</td>
  </>
)
