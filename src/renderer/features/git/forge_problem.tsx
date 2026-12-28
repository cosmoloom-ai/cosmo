import { useState } from 'react'
import type { ServiceId } from '../../../shared/integrations'
import { Button } from '../../kit/button'
import { Empty } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, type RemoteError, useLive } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'
import { SignInTo } from '../integrations/sign_in'
import { askTrust } from '../workspaces/trust'
import { NoGit } from './no_git'

/** The service something was asked of. */
export interface Asked {
  service: ServiceId
  name: string
  host: string
}

const HELP: Record<string, string> = { missing: 'forge.missing_hint', no_remote: 'forge.no_remote_hint' }
/** What `gh` says when the repository is on none of its servers. */
const NOT_HERE = new Set(['missing', 'not_logged_in', 'no_remote'])
const SIGNED_OUT = new Set(['not_logged_in', 'not_connected', 'unauthorized'])

/** Why a service shows nothing, and what helps. */
export function ForgeProblem({ root, error, at, onAgain }: { root: string; error: RemoteError; at: Asked; onAgain?: () => void }) {
  const { kind, message } = error
  if (kind === 'not_trusted') return <Empty icon="shield" title={t('review.not_trusted')} hint={message}><Button onClick={() => void askTrust(root)}>{t('git.trust_action')}</Button></Empty>
  if (kind === 'not_started') return <NoGit />
  const isUnknown = at.service === 'github' && at.host !== '' && at.host !== 'github.com'
  if (kind && isUnknown && NOT_HERE.has(kind)) return <Empty icon="cloud" title={t('forge.unknown_host', { host: at.host })} hint={t('forge.unknown_host_hint')}><Button onClick={() => openOverlay('settings', { section: 'integrations' })}>{t('int.open_integrations')}</Button></Empty>
  if (kind && SIGNED_OUT.has(kind)) return <Empty icon="cloud" title={t(kind === 'unauthorized' ? 'forge.sign_in_expired' : 'forge.signed_out', { service: at.name })}><SignInButton at={at} /></Empty>
  const hint = HELP[kind ?? '']
  return (
    <Empty icon="cloud" title={message} hint={hint && t(hint)}>
      {kind === 'missing' && <Button onClick={() => void attempt(() => api.app.openLink('https://cli.github.com'))}>{t('forge.how_to_install')}</Button>}
      <Button kind={kind === 'missing' ? 'ghost' : 'secondary'} onClick={onAgain ?? (() => void api.forge.lookAgain(root))}>{t('forge.again')}</Button>
    </Empty>
  )
}

/** Signs in to a service where something of it is missing. */
function SignInButton({ at }: { at: Asked }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button kind="primary" onClick={() => setOpen(true)}>{t('int.sign_in_to', { service: at.name })}…</Button>
      {open && <SignIn at={at} onClose={() => setOpen(false)} />}
    </>
  )
}

function SignIn({ at: { service, host }, onClose }: { at: Asked; onClose: () => void }) {
  const known = useLive(live.integrations.list, 'all')?.services.find(({ id }) => id === service)
  return known && <SignInTo service={known} host={host} onClose={onClose} />
}
