import { useEffect, useRef, useState } from 'react'
import type { AgentRun } from '../../../shared/agents'
import type { SignIn } from '../../../shared/integrations'
import { Button, IconButton } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import run from '../agents/run.module.css'
import { copyText } from '../agents/run_dialog'
import { RunTerminal } from '../agents/run_terminal'

interface CliProps {
  title: string
  sign: SignIn
  cli: 'gh' | 'glab'
  onDone: (account: string) => void
  onClose: () => void
}

/** The command of the service signs in, in a terminal of its own, and ends with the dialog. */
export function CliSignIn({ title, sign, cli, onDone, onClose }: CliProps) {
  const [started, setStarted] = useState<AgentRun | null>(null)
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(sign)
  useEffect(() => {
    let closed = false
    let id: string | null = null
    const { service, url } = asked.current
    api.integrations.cliSignIn(service, url).then((next) => {
      id = next.id
      if (closed) void api.agents.runEnd(id)
      else setStarted(next)
    }, (reason: unknown) => setError((reason as Error).message))
    return () => {
      closed = true
      if (id) void api.agents.runEnd(id)
    }
  }, [])

  const state = useLive(live.agents.run, started?.id ?? null)
  const over = state?.running === false
  const worked = over && state.ok
  const finish = useRef(onDone)
  useEffect(() => {
    finish.current = onDone
  })
  // What its command signed in is taken over; whose it is comes back.
  useEffect(() => {
    if (!worked) return
    api.integrations.connect({ ...asked.current, how: 'cli', secret: '' }).then((account) => finish.current(account), (reason: unknown) => setError((reason as Error).message))
  }, [worked])

  const page = state?.url ?? (cli === 'gh' && state?.code ? `https://${sign.url.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '') || 'github.com'}/login/device` : null)
  return (
    <Dialog keep title={title} width={760} onClose={onClose} footer={
      <>
        <span className="start">{over && !state.ok ? <span className={`${run.state} ${run.failed}`}><Icon name="circle-x" size={14} />{t('int.cli_failed', { cli })}</span> : !error && <Busy>{t('login.running')}</Busy>}</span>
        <Button onClick={onClose}>{t(over || error ? 'common.close' : 'common.cancel')}</Button>
      </>
    }>
      <div className={run.body}>
        {error && <Note tone="err">{error}</Note>}
        {started && <p className={run.hint}>{t(state?.code ? 'int.cli_code' : 'int.cli_follow', { cli })}</p>}
        {state && !over && (state.code || page) && (
          <div className={run.steps}>
            {state.code && <span className={run.code}>{state.code}<IconButton icon="copy" tip={t('login.copy_code')} onClick={() => copyText(state.code!)} /></span>}
            {page && <Button kind="primary" icon="external-link" onClick={() => attempt(() => api.app.openLink(page))}>{t('login.open_browser')}</Button>}
          </div>
        )}
        {started && <RunTerminal id={started.id} name={title} />}
      </div>
    </Dialog>
  )
}
