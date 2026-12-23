import { useState } from 'react'
import type { HistoryAgent } from '../../../core/session/history'
import type { DayRow } from '../../../core/session/stats'
import { compact, day as shortDay } from '../../lib/format'
import { t } from '../../lib/i18n'
import styles from './usage.module.css'

/** The agents that keep records, in the order of their colours: an agent keeps its colour whoever else is there. */
export const AGENTS: readonly { id: HistoryAgent; kind: string; label: string }[] = [{ id: 'claude', kind: 'claude_code', label: 'Claude Code' }, { id: 'codex', kind: 'codex', label: 'Codex' }]

export const total = ({ input, output, cache_read, cache_write }: DayRow['tokens']): number => input + output + cache_read + cache_write

interface Day {
  date: Date
  sum: number
  /** By agent, in the order of `AGENTS`. */
  parts: number[]
}

/** Every day of the period up to today, those without any use too: a gap in the work is a gap in the picture. */
export function fillDays(rows: readonly DayRow[], count: number, today = new Date()): Day[] {
  const byDay = Map.groupBy(rows, (row) => row.day)
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1 - i))
    const key = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
    const used = byDay.get(key) ?? []
    const parts = AGENTS.map(({ id }) => used.reduce((sum, row) => (row.agent === id ? sum + total(row.tokens) : sum), 0))
    return { date, parts, sum: parts.reduce((a, b) => a + b, 0) }
  })
}

/** The next round number: the top line of the chart. */
export function roundUp(n: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, n)))
  return [1, 2, 5, 10].map((step) => step * power).find((step) => step >= n)!
}

/** Tokens by day, one column a day with a part for each agent. The day under the pointer, or chosen with the arrows, is read out above. */
export function UsageChart({ rows, count }: { rows: readonly DayRow[]; count: number }) {
  const [at, setAt] = useState<number | null>(null)
  const days = fillDays(rows, count)
  const top = roundUp(Math.max(...days.map(({ sum }) => sum)))
  const shown = at === null ? null : days[at]
  const labelled = [0, Math.floor((count - 1) / 2), count - 1]
  return (
    <figure className={styles.chart}>
      <figcaption aria-live="polite">
        {shown
          ? <><b>{compact(shown.sum)}</b><span>{shortDay(shown.date)}</span>{shown.sum > 0 && AGENTS.map(({ id, label }, i) => shown.parts[i]! > 0 && <span key={id}><i data-agent={id} />{label} {compact(shown.parts[i]!)}</span>)}</>
          : <span>{t('usage.per_day')}</span>}
      </figcaption>
      <div
        className={styles.plot} tabIndex={0} role="group" aria-label={t('usage.per_day')} data-testid="usage-chart" onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
        onKeyDown={(event) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
          if (!step) return
          event.preventDefault()
          setAt(Math.min(count - 1, Math.max(0, (at ?? count - (step < 0 ? 0 : 1)) + step)))
        }}
      >
        <div className={styles.line} style={{ bottom: '100%' }}><span>{compact(top)}</span></div>
        <div className={styles.line} style={{ bottom: '50%' }}><span>{compact(top / 2)}</span></div>
        {days.map(({ date, sum, parts }, i) => (
          // The whole height answers to the pointer, not only the column.
          <div key={date.getTime()} className={styles.day} data-on={i === at || undefined} onPointerEnter={() => setAt(i)}>
            <div className={styles.column} style={{ height: `${(sum / top) * 100}%` }}>
              {AGENTS.map(({ id }, part) => parts[part]! > 0 && <i key={id} data-agent={id} style={{ flexGrow: parts[part] }} />)}
            </div>
          </div>
        ))}
      </div>
      <div className={styles.dates} aria-hidden>{labelled.map((i) => <span key={i} style={i === 0 || i === count - 1 ? undefined : { left: `${((i + 0.5) / count) * 100}%` }}>{i === count - 1 ? t('usage.today') : shortDay(days[i]!.date)}</span>)}</div>
    </figure>
  )
}
