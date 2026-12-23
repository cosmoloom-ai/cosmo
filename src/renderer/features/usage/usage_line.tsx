import { specOf } from '../../../core/providers/catalog'
import type { AgentLimits } from '../../../main/features/usage'
import type { UsageNow } from '../../../shared/usage'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, useCloseMenu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { compact, moment, percent } from '../../lib/format'
import { ago, t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import styles from './usage_line.module.css'

/** From here on a limit is close. */
const CLOSE = 80
const WINDOWS: Record<string, string> = { '5h': '5h', weekly: 'weekly' }

const windowName = (label: string): string => (WINDOWS[label] ? t(`usage.window_${WINDOWS[label]}`) : label)
const tightest = ({ windows }: AgentLimits): AgentLimits['windows'][number] | undefined => windows.toSorted((a, b) => b.used_percent - a.used_percent)[0]

/** What the line says: a limit that is reached, the one that is closest, or what was used today. */
function line({ limits, today }: UsageNow): { text: string; used?: number; hit?: boolean } | null {
  const hit = limits.find(({ limit }) => limit)
  if (hit) return { text: t('usage.line_hit', { agent: specOf(hit.agent).name }), used: 100, hit: true }
  const [first] = limits
  const window = first && tightest(first)
  if (window) return { text: t(WINDOWS[window.label] ? `usage.line_${WINDOWS[window.label]}` : 'usage.line_other', { percent: percent(window.used_percent / 100), window: window.label }), used: window.used_percent }
  const tokens = today.reduce((sum, one) => sum + one.tokens, 0)
  return tokens > 0 ? { text: t('usage.line_today', { tokens: compact(tokens) }) } : null
}

/** How much of the agents' limits is used, at the foot of the sidebar; nothing until there is something to say. */
export function UsageLine() {
  const now = useLive(live.usage.now, 'all')
  const says = now && line(now)
  if (!says) return null
  return (
    <Menu
      role="dialog" side="top" align="end" className={styles.panel}
      trigger={
        <button type="button" className={styles.line} data-testid="usage-line" data-close={(says.used ?? 0) >= CLOSE || undefined} data-hit={says.hit || undefined}>
          {says.used !== undefined && <i style={{ ['--used' as string]: `${Math.min(100, says.used)}%` }} />}<span className="cut">{says.text}</span>
        </button>
      }
    ><Details now={now} /></Menu>
  )
}

function Details({ now: { limits, today } }: { now: UsageNow }) {
  const close = useCloseMenu()
  return (
    <>
      {limits.map((of) => <Limits key={of.agent} of={of} />)}
      {limits.length === 0 && <p>{t('usage.no_limits')}</p>}
      {today.length > 0 && (
        <section>
          <h3>{t('usage.today')}</h3>
          {today.map(({ agent, tokens }) => <p key={agent} className={styles.tokens}><AgentGlyph agent={agent} size={14} /><span>{specOf(agent as AgentLimits['agent']).name}</span><b>{t('usage.n_tokens', { tokens: compact(tokens) })}</b></p>)}
        </section>
      )}
      <Button small kind="ghost" onClick={() => { close(); openOverlay('settings', { section: 'usage' }) }}>{t('usage.all')}</Button>
    </>
  )
}

function Limits({ of: { agent, windows, seen_at, limit } }: { of: AgentLimits }) {
  const { name } = specOf(agent)
  return (
    <section>
      <h3><AgentGlyph agent={agent} size={16} />{name}<small>{t('usage.seen', { when: ago(seen_at) })}</small></h3>
      {limit && <p className={styles.hit}><Icon name="octagon-x" size={13} />{limit.resets_at ? t('usage.limit_hit_resets', { time: moment(limit.resets_at) }) : t('usage.limit_hit')}</p>}
      {windows.map(({ label, used_percent: used, resets_at }) => (
        <div key={label} className={styles.window} data-close={used >= CLOSE || undefined}>
          <span>{windowName(label)}</span><b>{percent(used / 100)}</b>
          <span role="meter" aria-label={`${name}, ${windowName(label)}`} aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${Math.min(100, used)}%` }} /></span>
          {resets_at !== null && <small>{t('usage.resets', { time: moment(resets_at) })}</small>}
        </div>
      ))}
    </section>
  )
}
