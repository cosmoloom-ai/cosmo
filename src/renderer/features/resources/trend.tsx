import { type CSSProperties, type PointerEvent, useState } from 'react'
import { KEPT, LOOK_SECS } from '../../../shared/resources'
import { t } from '../../lib/i18n'
import styles from './resources.module.css'

/** The line through the values, the newest at the right edge; a short history leaves the left empty. */
function lineOf(values: readonly number[], top: number, height: number): string {
  const from = KEPT - values.length
  return values.map((value, i) => `${i ? 'L' : 'M'}${from + i} ${((1 - Math.min(1, value / top)) * height).toFixed(2)}`).join('')
}

interface TrendProps {
  label: string
  /** Oldest first. */
  values: readonly number[]
  /** Shown while there is no history yet. */
  now: string
  /** The value at the top of the chart. */
  top: number
  format: (value: number) => string
  /** What it is compared with. */
  foot: string
}

/** What was used over the last two minutes: one value large, its course under it. The pointer reads any moment of it. */
export function Trend({ label, values, now, top, format, foot }: TrendProps) {
  const [picked, setPicked] = useState<number | null>(null)
  const from = KEPT - values.length
  const at = picked === null || values.length === 0 ? null : Math.max(from, picked)
  const value = at === null ? null : values[at - from]!
  const follow = (event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect()
    setPicked(Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * (KEPT - 1)))
  }
  const line = lineOf(values, top, 100)
  return (
    <section className={styles.trend}>
      <header><h3>{label}</h3>{at !== null && at < KEPT - 1 && <time>{t('resources.seconds_ago', { n: (KEPT - 1 - at) * LOOK_SECS })}</time>}</header>
      <strong>{value === null ? now : format(value)}</strong>
      <div className={styles.plot} role="img" aria-label={`${label}: ${now}`} onPointerMove={follow} onPointerLeave={() => setPicked(null)}>
        <span>{format(top)}</span>
        {values.length > 1 && (
          <svg viewBox={`0 0 ${KEPT - 1} 100`} preserveAspectRatio="none" aria-hidden>
            <path className={styles.fill} d={`${line}L${KEPT - 1} 100L${from} 100Z`} />
            <path className={styles.stroke} d={line} />
          </svg>
        )}
        {at !== null && <i className={styles.at} style={{ left: `${(at / (KEPT - 1)) * 100}%`, '--y': `${(1 - Math.min(1, value! / top)) * 100}%` } as CSSProperties} />}
      </div>
      <small>{foot}</small>
    </section>
  )
}

/** The same without words, in a row. `top` is one for all rows, so that they can be compared. */
export const Spark = ({ values, top }: { values: readonly number[]; top: number }) => (
  <svg className={styles.spark} viewBox={`0 0 ${KEPT - 1} 16`} preserveAspectRatio="none" aria-hidden>{values.length > 1 && <path d={lineOf(values, top, 16)} />}</svg>
)
