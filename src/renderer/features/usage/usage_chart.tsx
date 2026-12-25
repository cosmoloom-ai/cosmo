import { useState } from 'react'
import type { Counted, DayRow } from '../../../core/session/stats'
import { agentName } from '../../lib/agent_names'
import { compact, day as shortDay } from '../../lib/format'
import { t } from '../../lib/i18n'
import styles from './usage.module.css'

const OTHERS = 'others'
/** The agents that have a colour, in the order of the colours, and the others together: an agent keeps its colour whoever else is there. */
const PARTS: readonly (Counted | typeof OTHERS)[] = ['claude', 'codex', 'antigravity', 'opencode', 'grok', OTHERS]
const partOf = (agent: Counted): number => (PARTS.includes(agent) ? PARTS.indexOf(agent) : PARTS.length - 1)

/** Who used it, as an agent of the catalogue. Those with records are told by their name in these. */
export const kindOf = (agent: Counted) => (agent === 'claude' ? 'claude_code' : agent)
const nameOf = (part: Counted | typeof OTHERS): string => (part === OTHERS ? t('usage.others') : agentName(kindOf(part)))

/** What each part of the chart used, those without any left out. */
export const byPart = (rows: readonly { agent: Counted; tokens: DayRow['tokens'] }[]): { id: string; label: string; tokens: number }[] =>
  PARTS.map((id, part) => ({ id, label: nameOf(id), tokens: sumOf(rows, part) })).filter(({ tokens }) => tokens > 0)

export const total = ({ input, output, cache_read, cache_write }: DayRow['tokens']): number => input + output + cache_read + cache_write

const sumOf = (rows: readonly { agent: Counted; tokens: DayRow['tokens'] }[], part: number): number =>
  rows.reduce((sum, row) => (partOf(row.agent) === part ? sum + total(row.tokens) : sum), 0)

interface Day {
  date: Date
  sum: number
  /** By agent, in the order of `PARTS`. */
  parts: number[]
}

/** Every day of the period up to today, those without any use too: a gap in the work is a gap in the picture. */
export function fillDays(rows: readonly DayRow[], count: number, today = new Date()): Day[] {
  const byDay = Map.groupBy(rows, (row) => row.day)
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1 - i))
    const key = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
    const used = byDay.get(key) ?? []
    const parts = PARTS.map((_, part) => sumOf(used, part))
    return { date, parts, sum: parts.reduce((a, b) => a + b, 0) }
  })
}

/** For all time the chart begins with the first use, but shows no more than a year and no less than a week. */
const [LEAST, MOST] = [7, 365]

/** The days from the first use to today, both counted. From midnight to midnight: the hour of the day must not add one, nor a change of the clocks. */
export function daysSince(first: string | undefined, today = new Date()): number {
  const [year, month, day] = (first ?? '').split('-').map(Number)
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const days = first ? Math.round((midnight - new Date(year!, month! - 1, day).getTime()) / 86_400_000) + 1 : 0
  return Math.min(MOST, Math.max(LEAST, days))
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
          ? <><b>{compact(shown.sum)}</b><span>{shortDay(shown.date)}</span>{shown.sum > 0 && PARTS.map((id, i) => shown.parts[i]! > 0 && <span key={id}><i data-agent={id} />{nameOf(id)} {compact(shown.parts[i]!)}</span>)}</>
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
              {PARTS.map((id, part) => parts[part]! > 0 && <i key={id} data-agent={id} style={{ flexGrow: parts[part] }} />)}
            </div>
          </div>
        ))}
      </div>
      <div className={styles.dates} aria-hidden>{labelled.map((i) => <span key={i} style={i === 0 || i === count - 1 ? undefined : { left: `${((i + 0.5) / count) * 100}%` }}>{i === count - 1 ? t('usage.today') : shortDay(days[i]!.date)}</span>)}</div>
    </figure>
  )
}
