import type { RunInfo } from '../../../core/orchestrator'
import type { SessionKey } from '../../../shared/session'
import { flat, type HelperCost, type Work } from '../../../shared/work'
import { IconButton } from '../../kit/button'
import { cx } from '../../kit/cx'
import { AgentGlyph, StatusDot } from '../../kit/status'
import { Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { compact, dollars } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { openWork, saying, useMinutes } from '../work/work'
import styles from './helpers.module.css'

const tokensOf = ({ spent }: HelperCost): number => (spent ? spent.tokens.input + spent.tokens.output + spent.tokens.cache_read + spent.tokens.cache_write : 0)

/** `7 min`; empty while it waits for its turn. */
function took({ started, ended }: HelperCost): string {
  const seconds = started > 0 ? (ended ?? Date.now() / 1000) - started : 0
  return seconds <= 0 ? '' : seconds < 60 ? t('helpers.under_minute') : t('helpers.minutes', { n: Math.round(seconds / 60) })
}

/** The agents that work on one task: the one the user talks with, and those it handed work to. What each does, waits for and used. */
export function Helpers({ session, run, work, onClose }: { session: SessionKey; run: RunInfo; work: Work; onClose: () => void }) {
  useMinutes()
  const costs = useLive(live.sessions.costs, session) ?? []
  const helpers = flat(work.helpers).toReversed()
  const isAtWork = helpers.filter(({ status }) => status === 'working' || status === 'waiting').length
  const tokens = costs.reduce((sum, one) => sum + tokensOf(one), 0)
  const price = costs.some(({ spent }) => spent?.cost === null) ? null : costs.reduce((sum, { spent }) => sum + (spent?.cost ?? 0), 0)
  const all: { one: Work; isLead: boolean }[] = [{ one: work, isLead: true }, ...helpers.map((one) => ({ one, isLead: false }))]
  return (
    <section className={styles.panel} aria-label={t('helpers.title')} data-testid="helpers" onKeyDown={(event) => event.key === 'Escape' && !event.defaultPrevented && onClose()}>
      <header className={styles.head}>
        <b>{t('helpers.title')}</b>
        <span className={cx(styles.sum, 'cut')} data-testid="helpers-sum">{[isAtWork > 0 ? t('helpers.at_work', { n: isAtWork, of: helpers.length }) : t('helpers.all_done', { n: helpers.length }), tokens > 0 && t('helpers.tokens', { n: compact(tokens) }), price ? dollars(price) : ''].filter(Boolean).join(' · ')}</span>
        <span className="grow" />
        <IconButton icon="x" tip={t('common.close')} onClick={onClose} />
      </header>
      <ul className={cx(styles.list, 'scroll')}>
        {all.map(({ one, isLead }) => {
          const cost = costs.find(({ id }) => id === one.id)
          const facts = cost ? [cost.model !== 'default' && cost.model, took(cost), tokensOf(cost) > 0 && t('helpers.tokens', { n: compact(tokensOf(cost)) }), cost.spent?.cost ? dollars(cost.spent.cost) : ''].filter(Boolean) : []
          const words = cost && cost.after.length > 0 ? t('helpers.after', { names: cost.after.join(', ') }) : isLead && run.waiting_for.length > 0 ? t('helpers.waits') : saying(one)
          return (
            <li key={one.id} data-lead={isLead || undefined}>
              <button type="button" aria-current={isLead || undefined} onClick={() => !isLead && openWork(one)}>
                <AgentGlyph agent={one.agent} size={18} />
                <span className={styles.words}>
                  <span className={styles.name}><b className="cut">{one.title}</b>{isLead ? <Tag>{t('helpers.lead')}</Tag> : one.role && <Tag>{one.role}</Tag>}</span>
                  {words && <span className="cut" data-tip={words} data-tip-when="cut">{words}</span>}
                  {facts.length > 0 && <small className="cut">{facts.join(' · ')}</small>}
                </span>
                <StatusDot status={one.status} label={t(`work.status.${one.status}`)} />
              </button>
              {!isLead && one.status === 'working' && <IconButton icon="square" size={26} iconSize={12} className={styles.stop} tip={t('helpers.stop')} onClick={() => void attempt(() => api.sessions.stop({ root: one.root, id: one.id }))} />}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
