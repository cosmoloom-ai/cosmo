import { Confirm } from '../../kit/dialog'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

/** Asks before every agent in every open project is stopped. */
export const StopAgents = ({ agents, onClose }: { agents: number; onClose: () => void }) => (
  <Confirm danger title={t('stop_agents.title', { n: agents })} text={t('stop_agents.text')} action={t('stop_agents.action', { n: agents })} onConfirm={() => api.settings.stopAgents()} onClose={onClose} />
)
