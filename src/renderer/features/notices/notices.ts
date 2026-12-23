import { specOf } from '../../../core/providers/catalog'
import type { AgentKind } from '../../../core/providers/types'
import type { Notice } from '../../../shared/notices'
import { flat, type Work } from '../../../shared/work'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { closeNotices, goTo, openOverlay } from '../../lib/nav'

/** What happened, in a sentence; empty when the notice says it all itself. */
export const sentenceOf = ({ agent, kind }: Notice): string => (agent && kind !== 'info' ? t(`toast.${kind}`, { agent: specOf(agent as AgentKind).name }) : '')

/** The session a notice is about, while it waits for the user. */
export const waitingFor = (notice: Notice, work: readonly Work[] | undefined): Work | undefined =>
  (notice.kind === 'needs_you' && notice.run_id && work ? flat(work).find(({ root, id, status }) => root === notice.root && id === notice.run_id && status === 'waiting') : undefined)

/** Goes to what a notice is about: its session, its mission or its workspace, which is opened when it is not. */
export async function openNotice({ id, kind, root, run_id, mission_id }: Notice): Promise<void> {
  void api.notices.mark(id, false)
  closeNotices()
  if (!root) return
  const at = await attempt(() => api.workspaces.open(root))
  if (!at) return
  goTo(run_id ? { place: 'task', run: run_id } : mission_id ? { place: 'mission', id: mission_id } : { place: 'home', view: 'now' }, at)
  if (!run_id && !mission_id && kind === 'needs_you') openOverlay('inbox')
}

/** Goes to the newest one that was not looked at. */
export async function openTarget(): Promise<void> {
  const notice = await attempt(() => api.notices.target())
  if (notice) await openNotice(notice)
  else if (notice === null) toast({ id: 'no-notice', title: t('notices.none_new') })
}
