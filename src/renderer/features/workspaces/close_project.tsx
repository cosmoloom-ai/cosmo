import { useState } from 'react'
import type { WorkspaceInfo } from '../../../shared/app'
import { Confirm } from '../../kit/dialog'
import { attempt } from '../../kit/toasts'
import { useCommand } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { useWorkspaceName } from './workspaces'

/** Closes the project on screen (`workspace.close`), and asks first when that ends what runs in it. */
export function CloseProject({ current }: { current: WorkspaceInfo }) {
  const name = useWorkspaceName(current)
  const [asked, setAsked] = useState<{ root: string; agents: number; terminals: number } | null>(null)
  useCommand('workspace.close', () => void attempt(async () => {
    const running = await api.workspaces.running(current.root)
    if (running.agents + running.terminals > 0) setAsked({ root: current.root, ...running })
    else await api.workspaces.close(current.root)
  }))
  if (asked?.root !== current.root) return null
  const { root, agents, terminals } = asked
  const text = t(`ws.close_body_${agents && terminals ? 'both' : agents ? 'agents' : 'terms'}`, { name, agents, terminals })
  return <Confirm danger title={t('ws.close_title', { name })} text={text} action={t('ws.close_stop')} onConfirm={() => api.workspaces.close(root)} onClose={() => setAsked(null)} />
}
