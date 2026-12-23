import type { ChatEntry } from '../../../core/session/types'
import type { Ask, Work } from '../../../shared/work'
import { StatusDot } from '../../kit/status'
import { t } from '../../lib/i18n'
import { Button } from '../../kit/button'
import { Fold } from '../../kit/fold'
import { AskAnswers, AskText } from '../work/asks'
import { isDecision } from '../work/work'
import styles from './ask_bar.module.css'
import { planOf } from './blocks'
import { PlanLine } from './steps'
import { Icon } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { useMemo, useState } from 'react'

/** What the agent waits for, right above the message box: it does not scroll away. More than one come one after the other. */
export function AskBar({ work, asks }: { work: Work; asks: readonly Ask[] }) {
  const ask = asks[0]!
  return (
    <section ref={useLeave<HTMLElement>()} className={styles.ask} data-kind={isDecision(ask) ? 'decision' : 'question'} aria-live="polite">
      <div className={styles.text}>
        <StatusDot status="waiting" />
        <div><AskText work={work} ask={ask} /></div>
        {asks.length > 1 && <small>{t('ask.of', { n: 1, all: asks.length })}</small>}
      </div>
      <div className={styles.answers}><AskAnswers key={ask.item} work={work} ask={ask} keys /></div>
    </section>
  )
}

/** The agent waits at something only its terminal shows: a sign-in, a menu of its own. */
export const TerminalBar = ({ agent, onOpen }: { agent: string; onOpen: () => void }) => (
  <section ref={useLeave<HTMLElement>()} className={styles.ask} data-kind="decision">
    <div className={styles.text}><StatusDot status="waiting" /><div><p>{t('chat.needs_terminal', { agent })}</p></div></div>
    <div className={styles.answers}><Button kind="answer" onClick={onOpen}>{t('chat.open_terminal')}</Button></div>
  </section>
)

/** The agent's own plan: where it is, and on a click all of it. */
export function PlanStrip({ entries }: { entries: readonly ChatEntry[] }) {
  const plan = useMemo(() => planOf(entries), [entries])
  const [open, setOpen] = useState(false)
  if (!plan) return null
  const done = plan.filter(({ status }) => status === 'completed').length
  if (done === plan.length) return null
  const now = plan.find(({ status }) => status === 'in_progress') ?? plan.find(({ status }) => status !== 'completed')!
  return (
    <section className={styles.plan}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="list-checks" size={14} /><span className="cut">{now.text}</span><small>{done} / {plan.length}</small><Icon name="chevron-up" size={13} />
      </button>
      <Fold open={open}><ul>{plan.map((step, i) => <PlanLine key={i} step={step} />)}</ul></Fold>
    </section>
  )
}
