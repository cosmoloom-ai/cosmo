import type { Work } from '../../../shared/work'
import { attempt } from '../../kit/toasts'
import { api } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { workIn } from './work_in'

/** Goes to a checkout: to its session, else to a terminal there. */
export const openTree = (root: string, folder: string, work: readonly Work[]): Promise<void | undefined> => attempt(async () => {
  void api.palette.visited(root, folder)
  const [one] = workIn(work, root, folder)
  if (one) return goTo({ place: 'task', run: one.id }, root)
  goTo({ place: 'terminals', shell: await api.palette.terminalIn(root, folder) }, root)
})
