import { useEffect, useState } from 'react'
import type { PluginOffers } from '../../../shared/plugins'
import type { SessionKey } from '../../../shared/session'
import { MenuItem, SubMenu } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

const MOST = 20

/** Starts what a plugin offers; it goes on beside the user. */
export const startAction = ({ id, title }: PluginOffers['actions'][number], about: Parameters<typeof api.plugins.invoke>[1], source: 'palette' | 'menu'): Promise<void> => attempt(async () => {
  await api.plugins.invoke(id, about, source)
  toast({ title: t('plugins.action_started', { name: title }), tone: 'ok' })
}).then(() => {})

/** What plugins can do with a session, in its menu. */
export function SessionPlugins({ work: { root, id } }: { work: SessionKey }) {
  const [actions, setActions] = useState<PluginOffers['actions']>([])
  useEffect(() => void api.plugins.offers().then((offers) => setActions(offers.actions.filter(({ contexts }) => contexts.length === 0 || contexts.includes('agent')).slice(0, MOST)), () => {}), [])
  if (actions.length === 0) return null
  return <SubMenu icon="puzzle" label={t('term.plugins')}>{actions.map((action) => <MenuItem key={action.id} hint={action.plugin} onClick={() => void startAction(action, { root, run: id }, 'menu')}>{action.title}</MenuItem>)}</SubMenu>
}
