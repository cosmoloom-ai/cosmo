import { type ReactNode, useEffect, useState } from 'react'
import type { RunInfo } from '../../../core/orchestrator'
import { specOf } from '../../../core/providers/catalog'
import { sessionPane } from '../../../core/panes'
import { canSwitchNow, type SessionKey } from '../../../shared/session'
import { Button } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import styles from './session_terminal.module.css'
import { TerminalScreen } from './terminal'

const LIVE = new Set<RunInfo['state']>(['queued', 'working', 'waiting', 'waiting_on_agent', 'idle'])
/** Lines of a saved terminal that are shown, and in one piece of the page. */
const [MOST_LINES, PIECE] = [20_000, 200]

interface SessionTerminalProps {
  session: SessionKey
  run: RunInfo
  focus?: number
  name?: string
  onFocus?: () => void
  menu?: ReactNode
}

/** The terminal of an agent's session, on its page: what its program draws while it runs, what it had said when it ended. */
export const SessionTerminal = (props: SessionTerminalProps) => <div className={styles.session} data-context="terminal"><AgentScreen {...props} /></div>

function AgentScreen({ session: { root, id }, run, ...rest }: SessionTerminalProps) {
  const isLive = LIVE.has(run.state)
  if (isLive && run.connected) return <NoTerminal session={{ root, id }} run={run} />
  return <Screen session={{ root, id }} run={run} isLive={isLive} {...rest} />
}

/** Cosmo is connected to the agent directly: there is nothing to show here, but the conversation can go on in the agent's own terminal. */
function NoTerminal({ session, run }: { session: SessionKey; run: RunInfo }) {
  const [busy, setBusy] = useState(false)
  const { name } = specOf(run.agent)
  const canSwitch = canSwitchNow(run)
  const goOn = async (): Promise<void> => {
    setBusy(true)
    await attempt(() => api.sessions.switchWay(session, true))
    setBusy(false)
  }
  return (
    <div className={styles.session}>
      <Empty icon="plug" title={t('link.title', { agent: name })} hint={t(!run.can.switch ? 'link.only_here' : canSwitch ? 'link.hint' : 'link.wait')}>
        {run.can.switch && <Button disabled={busy || !canSwitch} onClick={goOn}>{t('link.to_terminal')}</Button>}
      </Empty>
    </div>
  )
}

function Screen({ session: { root, id }, run, isLive, focus = 1, name = run.title, onFocus, menu }: SessionTerminalProps & { isLive: boolean }) {
  const at = { root, id: sessionPane(id) }
  const [hasScreen, setHasScreen] = useState<boolean | null>(null)
  useEffect(() => {
    let current = true
    if (!isLive) void api.terminals.hasScreen({ root, id: sessionPane(id) }).then((has) => current && setHasScreen(has), () => current && setHasScreen(false))
    return () => { current = false }
  }, [root, id, isLive])
  const [busy, setBusy] = useState(false)
  const again = async (): Promise<void> => {
    setBusy(true)
    await attempt(() => api.sessions.restart({ root, id }))
    setBusy(false)
  }
  return (
    <div className={styles.session}>
      {!isLive && (
        <div className={styles.ended} role="status">
          <Icon name={run.state === 'failed' ? 'circle-x' : 'circle-check'} size={14} color={run.state === 'failed' ? 'var(--err)' : 'var(--fg3)'} />
          <span className="cut">{t(run.hibernated ? 'session.sleeping' : run.state === 'failed' ? 'term.ended_err' : 'term.ended')}</span>
          <span className="grow" />
          <Button small icon="rotate-ccw" disabled={busy} onClick={again}>{t('term.again')}</Button>
        </div>
      )}
      {isLive || hasScreen ? <TerminalScreen at={at} name={name} focus={focus} agent onFocus={onFocus} waiting={t('term.starting_agent')} menu={menu} /> : hasScreen === false && <Saved root={root} id={id} />}
    </div>
  )
}

/** The same in a pane, which knows only the session's id. */
export function SessionPane({ session, ...rest }: Omit<SessionTerminalProps, 'run'>) {
  const run = useLive(live.sessions.run, session)
  return run ? <AgentScreen session={session} run={run} {...rest} /> : <div className={styles.session} />
}

function Saved({ root, id }: SessionKey) {
  const [lines, setLines] = useState<string[] | null>(null)
  useEffect(() => void api.terminals.log(root, id).then((all) => setLines(all.slice(-MOST_LINES)), () => setLines([])), [root, id])
  if (!lines) return null
  if (!lines.some((line) => line.trim())) return <p className={styles.nothing}>{t('session.no_terminal')}</p>
  const pieces = Array.from({ length: Math.ceil(lines.length / PIECE) }, (_, i) => lines.slice(i * PIECE, (i + 1) * PIECE))
  return (
    <div className={styles.saved} tabIndex={0} ref={(box) => { if (box) box.scrollTop = box.scrollHeight }}>
      {pieces.map((piece, i) => <pre key={i}>{piece.join('\n')}</pre>)}
    </div>
  )
}
