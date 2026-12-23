import { type ReactNode, useState } from 'react'
import type { RunInfo } from '../../../core/orchestrator'
import type { SessionKey } from '../../../shared/session'
import { Button } from '../../kit/button'
import { Icon, type IconName } from '../../kit/icon'
import { useLeave } from '../../kit/leave'
import { Menu } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { moment } from '../../lib/format'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { agentOf, useAgents } from '../agents/agents'
import { SignIn } from '../agents/run_dialog'
import { AccountItems } from './accounts'
import styles from './bars.module.css'

interface BarProps {
  icon: IconName
  /** It needs the user before the agent can go on. */
  waits?: boolean
  text: string
  children: ReactNode
}

/** Something about the session that is not part of the talk, above the message box: what it is, and what can be done. */
const Bar = ({ icon, waits, text, children }: BarProps) => (
  <div ref={useLeave<HTMLDivElement>()} className={styles.bar} data-waits={waits || undefined} role="status"><Icon name={icon} size={14} /><p>{text}</p><span className={styles.acts}>{children}</span></div>
)

interface SessionBarsProps {
  session: SessionKey
  run: RunInfo
  /** The saved account its agent runs under. */
  account: string | null
  onTerminal: () => void
}

/** Why an agent does not go on, when it is not a question of its own. The first that applies: one thing at a time. */
export function SessionBars({ session, run, account, onTerminal }: SessionBarsProps) {
  const wantsSignIn = useLive(live.agents.wantsSignIn, session)
  const [signing, setSigning] = useState(false)
  const agent = agentOf(useAgents(), run.agent)
  const act = (work: () => Promise<unknown>) => (): void => void attempt(work)
  if (wantsSignIn) return (
    <>
      <Bar icon="key-round" waits text={t('chat.signed_out', { agent: agent?.name ?? '' })}>
        <Button small kind="ghost" onClick={act(() => api.chat.again(session))}>{t('chat.try_again')}</Button>
        <Button small kind="answer" onClick={() => setSigning(true)}>{t('login.sign_in')}</Button>
      </Bar>
      {signing && <SignIn agent={run.agent} account={account} onClose={() => setSigning(false)} />}
    </>
  )
  if (run.limited || run.limit_reset !== null) return (
    <Bar icon="hourglass" waits={run.limit_reset === null} text={run.limit_reset === null ? t('chat.on_limit') : t('chat.continues_at', { time: moment(run.limit_reset) })}>
      {agent && agent.accounts.length > 1 && <Menu side="top" align="end" trigger={<Button small kind="ghost">{t('chat.other_account')}</Button>}><AccountItems session={session} accounts={agent.accounts} current={account} /></Menu>}
      {run.limit_reset === null
        ? <Button small kind="answer" onClick={act(() => api.sessions.resumeQueue(session))}>{t('chat.resume_queue')}</Button>
        : <Button small kind="ghost" onClick={act(() => api.sessions.skipContinue(session))}>{t('chat.dont_continue')}</Button>}
    </Bar>
  )
  if (run.stalled) return (
    <Bar icon="circle-alert" waits text={t(run.stalled === 'silent' ? 'stall.silent' : 'stall.repeating')}>
      {!run.connected && <Button small kind="ghost" onClick={onTerminal}>{t('chat.open_terminal')}</Button>}
      <Button small onClick={act(() => (run.can.interrupt ? api.sessions.interrupt(session) : api.sessions.stop(session)))}>{t(run.can.interrupt ? 'chat.interrupt' : 'work.stop')}</Button>
    </Bar>
  )
  return null
}
