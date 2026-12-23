import { useEffect, useState } from 'react'
import { ContextUsage } from '../../../core/session/types'
import type { Spent } from '../../../core/session/usage_ledger'
import type { SessionKey } from '../../../shared/session'
import { Menu, MenuTitle } from '../../kit/menu'
import { compact, dollars } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './composer.module.css'

/** How full the agent's memory of the conversation is; a click tells of what. */
export function ContextRing({ session, usage }: { session: SessionKey; usage: ContextUsage }) {
  const share = ContextUsage.fraction(usage)
  const percent = Math.round(share * 100)
  const rows: [string, number][] = [['chat.ctx_input', usage.input], ['chat.ctx_cached', usage.cache_read], ['chat.ctx_cache_write', usage.cache_write], ['chat.ctx_output', usage.output]]
  return (
    <Menu side="top" role="dialog" trigger={
      <button type="button" className={styles.ring} data-full={share > 0.85 || undefined} aria-label={`${t('chat.context')}: ${percent}%`} data-tip={`${t('chat.context')} · ${percent}%`}>
        <svg viewBox="0 0 20 20" width={18} height={18} aria-hidden><circle cx={10} cy={10} r={7} /><circle cx={10} cy={10} r={7} pathLength={100} strokeDasharray={`${percent} 100`} /></svg>
      </button>
    }>
      <MenuTitle>{t('chat.context')} · {percent}%</MenuTitle>
      <dl className={styles.usage}>
        {rows.map(([label, n]) => <div key={label}><dt>{t(label)}</dt><dd>{compact(n)}</dd></div>)}
        <div><dt>{t('chat.ctx_of')}</dt><dd>{compact(ContextUsage.used(usage))} / {compact(ContextUsage.window(usage))}</dd></div>
      </dl>
      <SpentSoFar session={session} />
    </Menu>
  )
}

/** What the whole conversation used, helpers included; it is counted when somebody asks. */
function SpentSoFar({ session: { root, id } }: { session: SessionKey }) {
  const [spent, setSpent] = useState<Spent | null>(null)
  useEffect(() => void api.chat.spent({ root, id }).then(setSpent, () => {}), [root, id])
  if (!spent) return null
  const { tokens: { input, output, cache_read, cache_write }, cost } = spent
  return (
    <>
      <MenuTitle>{t('chat.spent')}</MenuTitle>
      <dl className={styles.usage}>
        <div><dt>{t('chat.spent_in')}</dt><dd>{compact(input + cache_read + cache_write)}</dd></div>
        <div><dt>{t('chat.ctx_output')}</dt><dd>{compact(output)}</dd></div>
        {cost !== null && <div><dt>{t('chat.spent_cost')}</dt><dd>{dollars(cost)}</dd></div>}
      </dl>
    </>
  )
}
