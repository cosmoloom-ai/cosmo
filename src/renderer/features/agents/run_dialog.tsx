import { useEffect, useRef, useState } from 'react'
import type { AgentKind } from '../../../core/providers'
import type { AgentRun, AuthAction } from '../../../shared/agents'
import { Button, IconButton } from '../../kit/button'
import { cx } from '../../kit/cx'
import { Dialog } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { agentOf, signInText, useAgents } from './agents'
import styles from './run.module.css'
import { RunTerminal } from './run_terminal'

export const copyText = (text: string): void => void navigator.clipboard.writeText(text).then(() => toast({ title: t('login.copied'), tone: 'ok' }))
const openLink = (url: string): void => void attempt(() => api.app.openLink(url))

interface SignInProps {
  agent: AgentKind
  what?: AuthAction
  /** A saved account; without one, the System default. */
  account?: string | null
  onClose: () => void
}

const TITLES: Record<AuthAction, string> = { login: 'login.title', device_login: 'login.title', logout: 'login.title_out' }

/** Signs an agent in or out with its own command: the link and the code are taken out of its terminal, which is there for the rest. */
export function SignIn({ agent, what = 'login', account = null, onClose }: SignInProps) {
  const info = agentOf(useAgents(), agent)
  const saved = account && info?.accounts.find(({ id }) => id === account)?.label
  const who = [info?.name ?? agent, saved].filter(Boolean).join(' · ')
  const start = useRef(() => api.agents.signIn(agent, what, account))
  return <Follow title={t(TITLES[what], { agent: who })} start={start.current} agent={agent} account={account} onClose={onClose} />
}

/** Shows the command that installs an agent, runs it when the user says so, and goes on to the sign-in. */
export function Install({ agent, command, onClose }: { agent: AgentKind; command: string; onClose: () => void }) {
  const [step, setStep] = useState<'ask' | 'install' | 'login'>('ask')
  const start = useRef(() => api.agents.install(agent))
  const info = agentOf(useAgents(), agent)
  const name = info?.name ?? agent
  const title = t('agents.install_title', { agent: name })
  if (step === 'login') return <SignIn agent={agent} onClose={onClose} />
  if (step === 'install') {
    const next = info?.installed && info.accounts[0]?.status?.state === 'signed_out' ? { label: t('login.sign_in'), go: () => setStep('login') } : null
    return <Follow title={title} start={start.current} agent={agent} account={null} next={next} onClose={onClose} />
  }
  return (
    <Dialog
      title={title} width={560} onClose={onClose}
      footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" autoFocus onClick={() => setStep('install')}>{t('agents.install')}</Button></>}
    >
      <div className={styles.body}>
        <p className={styles.hint}>{t('agents.install_what', { agent: name })}</p>
        <div className={styles.command}><span>{command}</span><IconButton icon="copy" tip={t('agents.copy_install')} onClick={() => copyText(command)} /></div>
      </div>
    </Dialog>
  )
}

interface FollowProps extends Required<Pick<SignInProps, 'agent' | 'account' | 'onClose'>> {
  title: string
  start: () => Promise<AgentRun>
  /** What comes after it. */
  next?: { label: string; go: () => void } | null
}

/** Starts a command with its dialog and ends it with it. */
function Follow({ title, start, agent, account, next, onClose }: FollowProps) {
  const [run, setRun] = useState<AgentRun | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let closed = false
    let id: string | null = null
    start().then((started) => {
      id = started.id
      if (closed) void api.agents.runEnd(id)
      else setRun(started)
    }, (reason: unknown) => setError((reason as Error).message))
    return () => {
      closed = true
      if (id) void api.agents.runEnd(id)
    }
  }, [start])

  const state = useLive(live.agents.run, run?.id ?? null)
  const status = agentOf(useAgents(), agent)?.accounts.find(({ id }) => id === account)
  const over = state?.running === false
  const done = useRef<HTMLButtonElement>(null)
  // The keyboard leaves the terminal when there is nothing more to type.
  useEffect(() => {
    if (over) done.current?.focus()
  }, [over])

  const says = (): React.ReactNode => {
    if (!run || !state) return null
    if (state.running) return run.type === null ? <Busy>{t(run.what === 'install' ? 'agents.installing' : 'login.running', { agent: run.name })}</Busy> : null
    if (!state.ok) return <span className={cx(styles.state, styles.failed)}><Icon name="circle-x" size={14} />{t('login.ended_error')}</span>
    const text = run.what === 'install' ? t('agents.installed_now', { agent: run.name }) : signInText(status, run.name)
    return <span className={cx(styles.state, styles.ok)}><Icon name="circle-check" size={14} />{text}</span>
  }
  const failed = over && !state.ok
  return (
    <Dialog
      title={title} width={760} keep onClose={onClose}
      footer={
        <>
          <span className="start">{says()}</span>
          {over && run?.what !== 'install' && <Button kind="ghost" icon="refresh-cw" onClick={() => attempt(() => api.agents.checkAgain())}>{t('agents.check_again')}</Button>}
          {next && over && state.ok ? <><Button onClick={onClose}>{t('login.done')}</Button><Button ref={done} kind="primary" onClick={next.go}>{next.label}</Button></>
            : <Button ref={done} kind={over || run?.type != null ? 'primary' : 'secondary'} onClick={onClose}>{t(failed || error ? 'common.close' : over || run?.type != null ? 'login.done' : 'common.cancel')}</Button>}
        </>
      }
    >
      <div className={styles.body}>
        {error && <Note tone="err">{t('login.not_started', { agent, error })}</Note>}
        {run && (
          <>
            <p className={styles.hint}>{hintOf(run, state?.code ?? null)}</p>
            {(state?.url || state?.code || run.type) && !over && (
              <div className={styles.steps}>
                {state?.code && <span className={styles.code}>{state.code}<IconButton icon="copy" tip={t('login.copy_code')} onClick={() => copyText(state.code!)} /></span>}
                {state?.url && <><Button kind="primary" icon="external-link" onClick={() => openLink(state.url!)}>{t('login.open_browser')}</Button><Button icon="copy" onClick={() => copyText(state.url!)}>{t('login.copy_link')}</Button></>}
                {run.type && <Button icon="corner-down-right" onClick={() => attempt(() => api.agents.runType(run.id))}>{t('login.type', { command: run.type })}</Button>}
              </div>
            )}
            <RunTerminal id={run.id} name={title} />
          </>
        )}
      </div>
    </Dialog>
  )
}

/** What to do now. */
function hintOf({ what, type, name }: AgentRun, code: string | null): string {
  if (what === 'install') return t('agents.install_follow')
  if (type !== null) return t(type === '' ? 'login.hint_agent_asks' : what === 'logout' ? 'login.hint_agent_out' : 'login.hint_agent', { agent: name, command: type })
  return t(what === 'logout' ? 'login.hint_out' : code ? 'login.hint_device' : 'login.hint', { agent: name })
}
