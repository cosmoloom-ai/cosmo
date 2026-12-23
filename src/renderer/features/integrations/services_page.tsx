import { useState } from 'react'
import type { AccountInfo, RepoHost, ServiceId, ServiceInfo } from '../../../shared/integrations'
import { Button } from '../../kit/button'
import { Confirm } from '../../kit/dialog'
import { Icon } from '../../kit/icon'
import { Setting, SettingGroup } from '../../kit/setting'
import { Cut } from '../../kit/text'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { takesSeveral } from './forms'
import styles from './integrations.module.css'
import { SignInTo } from './sign_in'

const CODE: readonly ServiceId[] = ['github', 'gitlab', 'bitbucket', 'azure-devops', 'gitea']
const CLI_PAGES = { gh: 'https://cli.github.com', glab: 'https://gitlab.com/gitlab-org/cli' } as const

/** Who is signed in where, and what each service is for; the one this project lives on first. */
export function ServicesPage({ root }: { root: string | null }) {
  const list = useLive(live.integrations.list, 'all')
  const repo = useLive(live.integrations.repo, root)
  const [signing, setSigning] = useState<{ service: ServiceId; host: string } | null>(null)
  const [leaving, setLeaving] = useState<{ service: ServiceInfo; account: AccountInfo } | null>(null)
  if (!list) return null
  const { services, githubKnown } = list
  const of = (id: ServiceId): ServiceInfo => services.find((service) => service.id === id)!
  const signIn = (service: ServiceId, host = ''): void => setSigning({ service, host })
  const row = (service: ServiceInfo) => <Service key={service.id} service={service} known={service.id !== 'github' || githubKnown} onSignIn={(host) => signIn(service.id, host)} onSignOut={(account) => setLeaving({ service, account })} />
  return (
    <>
      {repo && <ThisProject repo={repo} known={repo.service !== 'github' || githubKnown} onSignIn={(service) => signIn(service, repo.host)} />}
      <SettingGroup name="int.code">{services.filter(({ id }) => CODE.includes(id)).map(row)}</SettingGroup>
      <SettingGroup name="int.issues">{services.filter(({ id }) => !CODE.includes(id)).map(row)}</SettingGroup>
      {signing && <SignInTo service={of(signing.service)} host={signing.host} onClose={() => setSigning(null)} />}
      {leaving && <SignOut {...leaving} onClose={() => setLeaving(null)} />}
    </>
  )
}

/** Found by the remote of the repository. */
function ThisProject({ repo, known, onSignIn }: { repo: RepoHost; known: boolean; onSignIn: (service: ServiceId) => void }) {
  const { service, name, host, path, account } = repo
  const hint = !service ? t('int.unknown_host') : account ? t('int.read_as', { account }) : known ? t('int.nobody', { host }) : undefined
  return (
    <SettingGroup title={t('int.this_project')}>
      <Setting lead={<Icon name="git-branch" />} label={path ? t('int.path_on', { path, service: name }) : host} hint={hint}>
        {service && !account && known && <Button small onClick={() => onSignIn(service)}>{t('login.sign_in')}…</Button>}
      </Setting>
    </SettingGroup>
  )
}

interface ServiceProps {
  service: ServiceInfo
  /** Who is signed in is known. */
  known: boolean
  onSignIn: (host?: string) => void
  onSignOut: (account: AccountInfo) => void
}

function Service({ service: { id, name, accounts, cli }, known, onSignIn, onSignOut }: ServiceProps) {
  // GitHub is spoken to through gh alone.
  const lacks = id === 'github' && cli && !cli.installed ? cli.name : null
  return (
    <Setting
      label={name} hint={lacks ? t('int.needs_cli', { cli: lacks }) : t(`int.use_${id}`)}
      below={accounts.length > 0 && <ul className={styles.accounts}>{accounts.map((account) => <Account key={account.slot} account={account} cli={cli?.name ?? ''} onAgain={() => onSignIn(account.host)} onSignOut={() => onSignOut(account)} />)}</ul>}
    >
      {lacks ? <Button small icon="external-link" onClick={() => attempt(() => api.app.openLink(CLI_PAGES[lacks]))}>{t('int.get_cli', { cli: lacks })}</Button>
        : known && (accounts.length === 0 ? <Button small aria-label={t('int.sign_in_to', { service: name })} onClick={() => onSignIn()}>{t('login.sign_in')}…</Button>
        : takesSeveral(id) && <Button small kind="ghost" onClick={() => onSignIn()}>{t('int.another')}…</Button>)}
    </Setting>
  )
}

function Account({ account: { name, host, how, broken, variable }, cli, onAgain, onSignOut }: { account: AccountInfo; cli: string; onAgain: () => void; onSignOut: () => void }) {
  const from = variable ? t('int.from_variable', { name: variable }) : how === 'cli' ? t('int.through', { cli }) : null
  return (
    <li className={styles.account} data-broken={broken ? '' : undefined}>
      <Icon name={broken ? 'circle-x' : 'circle-check'} size={14} />
      <Cut>{name || host}</Cut>
      <small>{broken ? `${host} · ${t('int.expired')}` : [name && host, from].filter(Boolean).join(' · ')}</small>
      {broken && !variable && <Button small onClick={onAgain}>{t('int.sign_in_again')}…</Button>}
      {!variable && <Button small kind="ghost" aria-label={`${t('login.sign_out')}: ${name} ${host}`} onClick={onSignOut}>{t('login.sign_out')}…</Button>}
    </li>
  )
}

function SignOut({ service: { id, name }, account, onClose }: { service: ServiceInfo; account: AccountInfo; onClose: () => void }) {
  const text = t(id === 'github' ? 'int.sign_out_gh' : account.how === 'cli' ? 'int.sign_out_glab' : 'int.sign_out_text', { account: account.name || account.host })
  const leave = async (): Promise<void> => {
    await api.integrations.disconnect(account.slot)
    toast({ title: t('int.signed_out', { service: name }), tone: 'ok' })
  }
  return <Confirm danger title={t('int.sign_out_ask', { service: name })} text={text} action={t('login.sign_out')} onConfirm={leave} onClose={onClose} />
}
