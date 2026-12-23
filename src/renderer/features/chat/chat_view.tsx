import { useEffect, useReducer } from 'react'
import type { RunInfo } from '../../../core/orchestrator'
import { specOf } from '../../../core/providers/catalog'
import type { ChatState, SessionKey } from '../../../shared/session'
import { Icon } from '../../kit/icon'
import { Busy, WorkingDots } from '../../kit/status'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import type { Acts } from './acts'
import styles from './chat.module.css'
import { Conversation } from './conversation'
import { duration } from './steps'

const AT_WORK: ReadonlySet<RunInfo['state']> = new Set(['working', 'waiting', 'waiting_on_agent', 'queued'])

/** The talk with a session's agent, up to what it does at this moment. */
export function ChatView({ session, run, chat, acts, sent }: { session: SessionKey; run: RunInfo; chat: ChatState; acts: Acts; sent: number }) {
  const canStop = run.can.interrupt && (run.state === 'working' || run.state === 'waiting_on_agent')
  const began = chat.entries.findLast(({ item }) => item.type === 'user_message' || item.type === 'message')?.ts
  return (
    <Conversation
      session={session} cwd={run.cwd} name={run.title} entries={chat.entries} working={AT_WORK.has(run.state)} acts={acts} now={<Now run={run} began={began} />} sent={sent}
      onStop={canStop ? () => void attempt(() => api.sessions.interrupt(session)) : undefined}
    />
  )
}

/** What happens at this moment, under the last thing said. */
function Now({ run, began }: { run: RunInfo; began?: number }) {
  if (run.starting || run.state === 'queued') return <Busy>{t('chat.starting', { agent: specOf(run.agent).name })}</Busy>
  // It may wait for nobody any more, and not have said yet that it goes on.
  const waits = run.state === 'waiting_on_agent' && run.waiting_for.length > 0
  if (waits) return <div className={styles.working}><WorkingDots /><span className="cut">{t('chat.waits_for', { who: run.waiting_for.join(', ') })}</span></div>
  if (run.state === 'working' || run.state === 'waiting_on_agent') return <div className={styles.working}><WorkingDots /><span className="cut">{run.last_line || t('work.status.working')}</span>{began !== undefined && <Elapsed from={began} />}</div>
  // It is at rest, and something it started is not: a server, a watcher.
  if (run.background.length > 0) return <div className={styles.working}><Icon name="activity" size={14} /><span className="cut" data-tip={run.background.join(', ')} data-tip-when="cut">{t('chat.left_running', { names: run.background.join(', ') })}</span></div>
  return null
}

/** How long the turn has been going on. */
function Elapsed({ from }: { from: number }) {
  const [, again] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const timer = window.setInterval(again, 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <small>{duration(Date.now() - from)}</small>
}
