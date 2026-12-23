import type { AccountInfo } from '../../../shared/agents'
import type { SessionKey } from '../../../shared/session'
import { MenuItem, MenuTitle } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

export const accountName = ({ id, label }: Pick<AccountInfo, 'id' | 'label'>): string => (id === null ? t('accounts.system_default') : label)

/** The accounts a session's agent can go on with. */
export function AccountItems({ session, accounts, current }: { session: SessionKey; accounts: readonly AccountInfo[]; current: string | null }) {
  return (
    <>
      <MenuTitle>{t('chat.account_hint')}</MenuTitle>
      {accounts.map((account) => (
        <MenuItem key={account.id ?? ''} checked={account.id === current} hint={account.limit_until ? t('accounts.on_limit', { time: account.limit_until }) : undefined} onClick={() => account.id !== current && void attempt(() => api.sessions.switchAccount(session, account.id))}>{accountName(account)}</MenuItem>
      ))}
    </>
  )
}
