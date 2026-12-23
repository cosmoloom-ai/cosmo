import { useState } from 'react'
import type { AccountInfo, AgentInfo, AgentPage, AuthAction } from '../../../shared/agents'
import { Button, IconButton } from '../../kit/button'
import { Confirm, Dialog } from '../../kit/dialog'
import { Field, Labelled } from '../../kit/field'
import { Menu, MenuItem, MenuLine } from '../../kit/menu'
import { Setting, SettingGroup } from '../../kit/setting'
import { Tag } from '../../kit/text'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { signInText } from './agents'
import { SignIn } from './run_dialog'

type Open = { kind: 'sign_in'; what: AuthAction; account: string | null } | { kind: 'name'; account: AccountInfo | null } | { kind: 'remove'; account: AccountInfo }

/** The login of an agent, or several to choose from: new sessions run under the one in use. */
export function AccountRows({ agent, page }: { agent: AgentInfo; page: AgentPage }) {
  const [open, setOpen] = useState<Open | null>(null)
  const close = (): void => setOpen(null)
  const several = agent.accounts.length > 1
  const { can } = page
  if (!can.login && !can.logout && agent.accounts[0]?.status?.state !== 'signed_in') return null

  const add = async (label: string): Promise<void> => {
    const account = await api.agents.addAccount(agent.id, label)
    setOpen({ kind: 'sign_in', what: 'login', account })
  }
  return (
    <SettingGroup
      title={t(page.many_accounts ? 'accounts.section' : 'login.row')} hint={several ? t('accounts.hint') : undefined}
      action={page.many_accounts && <Button small kind="ghost" icon="plus" onClick={() => setOpen({ kind: 'name', account: null })}>{t('accounts.add')}…</Button>}
    >
      {agent.accounts.map((account) => (
        <Row key={account.id ?? ''} agent={agent} page={page} account={account} several={several} onOpen={setOpen} />
      ))}
      {open?.kind === 'sign_in' && <SignIn agent={agent.id} what={open.what} account={open.account} onClose={close} />}
      {open?.kind === 'name' && <Name agent={agent.name} saved={open.account} onSave={open.account ? (label) => api.agents.renameAccount(open.account!.id!, label) : add} onClose={close} />}
      {open?.kind === 'remove' && <Confirm title={t('accounts.remove_ask', { account: open.account.label })} text={t('accounts.remove_text')} action={t('accounts.remove_confirm')} danger onConfirm={() => api.agents.removeAccount(open.account.id!)} onClose={close} />}
    </SettingGroup>
  )
}

interface RowProps {
  agent: AgentInfo
  page: AgentPage
  account: AccountInfo
  several: boolean
  onOpen: (open: Open) => void
}

function Row({ agent, page: { can, login_folder }, account, several, onOpen }: RowProps) {
  const { id, label, status, active, limit_until } = account
  const signedIn = status?.state === 'signed_in'
  const canSignOut = can.logout && signedIn && !status.via_env
  const signIn = (what: AuthAction) => () => onOpen({ kind: 'sign_in', what, account: id })
  const says = signInText(account, agent.name)
  const name = label || t('accounts.system_default')
  const more = several || (can.device_login && !signedIn) || (signedIn && can.login)
  return (
    <Setting
      label={several || label ? name : says}
      hint={several || label ? [says, ...(limit_until ? [t('accounts.on_limit', { time: limit_until })] : []), ...(id === null && login_folder ? [login_folder] : [])].join(' · ') : limit_until && t('accounts.on_limit', { time: limit_until })}
    >
      {can.login && !signedIn && <Button small kind={active ? 'primary' : 'secondary'} onClick={signIn('login')}>{t('login.sign_in')}…</Button>}
      {!several && canSignOut && <Button small onClick={signIn('logout')}>{t('login.sign_out')}…</Button>}
      {several && (active ? <Tag tone="ok">{t('accounts.active')}</Tag> : <Button small onClick={() => attempt(() => api.agents.useAccount(agent.id, id))}>{t('accounts.use')}</Button>)}
      {more && (
        <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('accounts.more', { account: name })} />}>
          {can.login && signedIn && <MenuItem icon="log-in" onClick={signIn('login')}>{t('accounts.sign_in_again')}…</MenuItem>}
          {can.device_login && !signedIn && <MenuItem icon="smartphone" hint={t('login.device_hint')} onClick={signIn('device_login')}>{t('login.device')}…</MenuItem>}
          {several && canSignOut && <MenuItem icon="log-out" onClick={signIn('logout')}>{t('login.sign_out')}…</MenuItem>}
          {id !== null && <><MenuItem icon="pencil" onClick={() => onOpen({ kind: 'name', account })}>{t('accounts.rename')}…</MenuItem><MenuLine /><MenuItem icon="trash" danger onClick={() => onOpen({ kind: 'remove', account })}>{t('accounts.remove')}…</MenuItem></>}
        </Menu>
      )}
    </Setting>
  )
}

/** The user's name for an account: it is only shown here. */
function Name({ agent, saved, onSave, onClose }: { agent: string; saved: AccountInfo | null; onSave: (label: string) => Promise<void>; onClose: () => void }) {
  const [label, setLabel] = useState(saved?.label ?? '')
  const save = async (): Promise<void> => {
    await attempt(() => onSave(label))
    if (saved) onClose()
  }
  return (
    <Dialog title={t(saved ? 'accounts.rename' : 'accounts.add_title', { agent })} width={440} onClose={onClose} footer={<><Button onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" onClick={save}>{saved ? t('common.save') : `${t('login.sign_in')}…`}</Button></>}>
      <Labelled label={t('accounts.name')} hint={saved ? undefined : t('accounts.name_hint')}><Field autoFocus placeholder={t('accounts.name_example')} value={label} onChange={setLabel} onEnter={save} /></Labelled>
    </Dialog>
  )
}
