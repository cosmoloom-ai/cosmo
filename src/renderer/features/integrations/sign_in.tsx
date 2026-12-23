import { useState } from 'react'
import type { ServiceInfo, SignIn } from '../../../shared/integrations'
import { Button } from '../../kit/button'
import { Segments } from '../../kit/choice'
import { Dialog } from '../../kit/dialog'
import { Field, Labelled } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Busy } from '../../kit/status'
import { Note } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { CliSignIn } from './cli_sign_in'
import { formOf, hostIn } from './forms'
import styles from './integrations.module.css'

interface SignInProps {
  service: ServiceInfo
  /** Where, when that is known already. */
  host: string
  onClose: () => void
}

/** Signs in to a service, with a token or through its own command. */
export function SignInTo({ service, host, onClose }: SignInProps) {
  const { id, name, cli } = service
  const ways = cli?.installed ? (id === 'github' ? (['cli', 'token'] as const) : (['token', 'cli'] as const)) : (['token'] as const)
  const [way, setWay] = useState<'token' | 'cli'>(ways[0])
  const [server, setServer] = useState(false)
  const form = formOf(id, server)
  const [site, setSite] = useState(host && host !== form.site?.cloud && form.site ? host : '')
  const [who, setWho] = useState('')
  const [secret, setSecret] = useState('')
  const [state, setState] = useState<{ busy: true } | { works: string } | { error: string } | null>(null)
  /** Its command asks the rest in a terminal. */
  const [follows, setFollows] = useState(false)

  const sign: SignIn = { service: id, url: site, email: who, how: way === 'cli' ? 'cli' : who.trim() ? 'basic' : 'token', server, secret: secret.trim() }
  const ready = (form.site?.need !== 'needed' || site.trim() !== '') && (way === 'cli' || secret.trim() !== '')
  const busy = state !== null && 'busy' in state
  const change = <T,>(set: (value: T) => void) => (value: T): void => {
    set(value)
    setState(null)
  }
  const done = (account: string): void => {
    toast({ title: t('int.signed_in', { service: name, account }), tone: 'ok' })
    onClose()
  }
  const run = async (work: () => Promise<void>): Promise<void> => {
    if (!ready || busy) return
    setState({ busy: true })
    await work().catch((error: unknown) => setState({ error: (error as Error).message }))
  }
  const test = (): Promise<void> => run(async () => setState({ works: await api.integrations.verify(sign) }))
  const connect = (): Promise<void> => run(async () => {
    if (way === 'token') return done(await api.integrations.connect(sign))
    // glab may be signed in already; gh is asked to sign somebody else in.
    const account = id === 'github' ? null : await api.integrations.connect(sign).catch(() => null)
    if (account === null) setFollows(true)
    else done(account)
  })

  const title = t('int.sign_in_to', { service: name })
  if (follows) return <CliSignIn title={title} sign={sign} cli={cli!.name} onDone={done} onClose={onClose} />
  const page = form.page(hostIn(site))
  return (
    <Dialog keep title={title} width={480} onClose={onClose} footer={
      <>
        <span className="start">{busy && <span className={styles.wait}><Busy>{t('int.testing', { service: name })}</Busy></span>}{state && 'works' in state && <span role="status" className={styles.says}><Icon name="circle-check" size={14} />{t('int.works', { account: state.works })}</span>}</span>
        {way === 'token' && id !== 'github' && <Button disabled={!ready || busy} onClick={test}>{t('int.test')}</Button>}
        <Button kind="primary" data-testid="sign-in" disabled={!ready || busy} onClick={connect}>{t('login.sign_in')}</Button>
      </>
    }>
      <div className="col gap16">
        {ways.length > 1 && <Segments className={styles.start} label={title} value={way} onChange={change(setWay)} items={ways.map((value) => ({ value, label: t(value === 'token' ? 'int.with_token' : id === 'github' ? 'int.browser' : 'int.with_glab') }))} />}
        {id === 'jira' && <Segments className={styles.start} label={name} value={server ? 'server' : 'cloud'} onChange={change((next) => setServer(next === 'server'))} items={[{ value: 'cloud', label: t('int.cloud') }, { value: 'server', label: t('int.server') }]} />}
        <p className={styles.hint}>{t(way === 'token' ? form.hint : id === 'github' ? 'int.hint_github_browser' : 'int.hint_glab')}</p>
        {form.site && (
          <Labelled label={t(form.site.label)}>
            <Field autoFocus className="mono" type="url" data-testid="sign-site" value={site} onChange={change(setSite)} onEnter={connect} placeholder={form.site.cloud ?? form.site.example} />
          </Labelled>
        )}
        {way === 'token' && form.who && (
          <Labelled label={t(form.who.label)}>
            <Field autoFocus={!form.site} data-testid="sign-who" value={who} onChange={change(setWho)} onEnter={connect} placeholder={t(form.who.example ?? 'int.optional')} />
          </Labelled>
        )}
        {way === 'token' && (
          <div className={styles.token}>
            <Labelled label={t(form.secret)}>
              <Field autoFocus={!form.site && !form.who} className="mono" type="password" autoComplete="off" data-testid="sign-secret" value={secret} onChange={change(setSecret)} onEnter={connect} />
            </Labelled>
            {page && <button type="button" className={styles.link} onClick={() => attempt(() => api.app.openLink(page))}>{t('int.create_token')}</button>}
          </div>
        )}
        {state && 'error' in state && <Note tone="err">{state.error}</Note>}
      </div>
    </Dialog>
  )
}
