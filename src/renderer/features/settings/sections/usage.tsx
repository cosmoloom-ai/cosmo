import { useCallback, useEffect, useState } from 'react'
import type { ModelRow, Stats } from '../../../../core/session/stats'
import type { AgentLimits } from '../../../../main/features/usage'
import { IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Icon } from '../../../kit/icon'
import { Setting, SettingGroup } from '../../../kit/setting'
import { AgentGlyph } from '../../../kit/status'
import { Empty } from '../../../kit/text'
import { attempt } from '../../../kit/toasts'
import { compact, dollars, moment, percent, whole } from '../../../lib/format'
import { ago, t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { SettingsPage } from '../page'
import { AGENTS, total, UsageChart } from '../usage_chart'
import styles from '../usage.module.css'

const PERIODS = ['7', '30', '90'] as const
type Period = (typeof PERIODS)[number]
const WARN_FROM = 80
/** Limits said this long ago are as good as those of now. */
const FRESH_S = 300

export default function Usage() {
  const [period, setPeriod] = useState<Period>('30')
  const [limits, setLimits] = useState<AgentLimits[] | null>(null)
  /** With the period it is of: another one keeps what is there until it has come. */
  const [read, setRead] = useState<{ days: number; stats: Stats } | null>(null)
  const [busy, setBusy] = useState(true)

  const load = useCallback(async (days: number, current: () => boolean): Promise<void> => {
    setBusy(true)
    await Promise.all([
      attempt(async () => {
        const stats = await api.usage.stats(days)
        if (current()) setRead({ days, stats })
      }),
      attempt(async () => {
        const next = await api.usage.limits()
        if (current()) setLimits(next)
      })
    ])
    if (current()) setBusy(false)
  }, [])
  useEffect(() => {
    let current = true
    void load(Number(period), () => current)
    return () => void (current = false)
  }, [period, load])

  return (
    <SettingsPage controls={<>
      <Segments label={t('usage.period')} value={period} onChange={setPeriod} items={PERIODS.map((days) => ({ value: days, label: t('usage.days', { days }) }))} />
      <IconButton icon="refresh-cw" tip={t('usage.reload')} aria-busy={busy} disabled={busy} onClick={() => load(Number(period), () => true)} />
    </>}>
      {read && <Totals {...read} />}
      {read && read.stats.models.length > 0 && (
        <SettingGroup name="usage.by_model"><Models rows={read.stats.models} /></SettingGroup>
      )}
      {limits && (
        <SettingGroup name="usage.limits" hint={limits.length ? undefined : t('usage.no_limits')}>
          {limits.map((of) => <Limits key={of.agent} of={of} />)}
        </SettingGroup>
      )}
      {!read && busy && <p className="dim" role="status">{t('usage.reading')}</p>}
    </SettingsPage>
  )
}

function Totals({ days, stats }: { days: number; stats: Stats }) {
  const { models } = stats
  if (!models.length) return <Empty icon="gauge" title={t('usage.no_stats')} hint={t('usage.no_stats_hint')} />
  const priced = models.filter(({ cost }) => cost !== null)
  const used = AGENTS.map((agent) => ({ ...agent, tokens: models.reduce((sum, row) => (row.agent === agent.id ? sum + total(row.tokens) : sum), 0) })).filter(({ tokens }) => tokens > 0)
  return (
    <section className={styles.totals} data-setting="usage.tokens">
      <dl>
        <div><dt>{t('usage.tokens')}</dt><dd data-testid="usage-tokens">{compact(models.reduce((sum, row) => sum + total(row.tokens), 0))}</dd></div>
        {priced.length > 0 && <div><dt>{t('usage.cost')}</dt><dd data-testid="usage-cost">{dollars(priced.reduce((sum, { cost }) => sum + cost!, 0))}</dd></div>}
        <ul>{used.map(({ id, label, tokens }) => <li key={id}><i data-agent={id} />{label}<span>{compact(tokens)}</span></li>)}</ul>
      </dl>
      {priced.length > 0 && <p>{t(priced.length < models.length ? 'usage.cost_partial' : 'usage.cost_note')}</p>}
      <UsageChart rows={stats.days} count={days} />
    </section>
  )
}

const Models = ({ rows }: { rows: readonly ModelRow[] }) => (
  <table className={styles.models}>
    <thead><tr><th>{t('usage.model')}</th><th>{t('usage.input')}</th><th>{t('usage.output')}</th><th>{t('usage.cache')}</th><th>{t('usage.cost_short')}</th></tr></thead>
    <tbody>
      {rows.map(({ agent, model, tokens, cost }) => (
        <tr key={`${agent} ${model}`}>
          <td><span><AgentGlyph agent={AGENTS.find(({ id }) => id === agent)!.kind} size={16} /><span>{model}</span></span></td>
          {[tokens.input, tokens.output, tokens.cache_read + tokens.cache_write].map((n, i) => <td key={i} data-tip={whole(n)}>{compact(n)}</td>)}
          <td className={cost === null ? 'dim' : undefined}>{cost === null ? t('usage.unpriced') : dollars(cost)}</td>
        </tr>
      ))}
    </tbody>
  </table>
)

/** How much of its limits an agent has used, as it said last. */
function Limits({ of: { agent, windows, seen_at, limit } }: { of: AgentLimits }) {
  const label = AGENTS.find(({ kind }) => kind === agent)?.label ?? agent
  return (
    <Setting
      label={label} lead={<AgentGlyph agent={agent} size={20} />} hint={Date.now() / 1000 - seen_at < FRESH_S ? undefined : t('usage.seen', { when: ago(seen_at) })}
      below={windows.length > 0 && (
        <ul className={styles.windows}>
          {windows.map(({ label: name, used_percent, resets_at }) => {
            const used = Math.min(100, Math.max(0, used_percent))
            return (
              <li key={name} data-high={used >= WARN_FROM || undefined}>
                <span>{WINDOW_NAMES[name] ? t(WINDOW_NAMES[name]) : name}</span>
                <span role="meter" aria-label={`${label}, ${name}`} aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${used}%` }} /></span>
                <b>{percent(used / 100)}</b>
                <span className="dim">{resets_at ? t('usage.resets', { time: moment(resets_at) }) : ''}</span>
              </li>
            )
          })}
        </ul>
      )}
    >
      {limit && <span className={styles.hit}><Icon name="octagon-x" />{limit.resets_at ? t('usage.limit_hit_resets', { time: moment(limit.resets_at) }) : t('usage.limit_hit')}</span>}
    </Setting>
  )
}
const WINDOW_NAMES: Record<string, string> = { '5h': 'usage.window_5h', weekly: 'usage.window_weekly' }
