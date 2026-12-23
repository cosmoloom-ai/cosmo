import type { ForgeKey } from '../../../shared/forge'
import type { LaunchPlace } from '../../../shared/launch'
import { attempt } from '../../kit/toasts'
import { api } from '../../lib/ipc'
import { openOverlay } from '../../lib/nav'

/** Opens the form for a new task about an issue or a pull request; its address stays with the task. */
export async function startWork(of: ForgeKey, kind: 'issue' | 'pull', label: string, place?: LaunchPlace): Promise<void> {
  const brief = await attempt(() => api.forge.brief(of, kind))
  if (brief) openOverlay('launcher', { source: { kind, id: of.id, label, ...brief, place } })
}
