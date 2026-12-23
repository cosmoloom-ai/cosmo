import type { RemovedTask, TaskInfo, TaskStatus } from '../../../../shared/tasks'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { confirm } from '../../../kit/confirm'
import { counted } from '../overview/names'

/** More than these at once are asked about first: each is an agent of its own. */
const MANY = 5

export function startTasks(root: string, tasks: readonly TaskInfo[], anyway = false): void {
  const ready = anyway ? tasks : tasks.filter(({ waits }) => !waits.length)
  const waiting = tasks.length - ready.length
  if (!ready.length) {
    if (waiting) toast({ title: counted('plan.all_wait', waiting), tone: 'info' })
    return
  }
  const go = async (): Promise<void> => {
    const result = await attempt(() => api.tasks.start(root, ready.map(({ id }) => id)))
    if (!result) return
    const { runs, failed } = result
    for (const { id, error } of failed) toast({ id: `start ${id}`, title: t('plan.not_started', { title: ready.find((task) => task.id === id)?.title ?? '' }), detail: error, tone: 'err', stay: 10_000 })
    if (runs.length) {
      toast({
        title: runs.length === 1 ? t('plan.started_one', { title: ready.find((task) => !failed.some(({ id }) => id === task.id))?.title ?? '' }) : t('plan.started', { n: runs.length }), detail: waiting ? counted('plan.wait_still', waiting) : undefined, tone: 'ok',
        actions: runs.length === 1 ? [{ label: t('work.open'), run: () => goTo({ place: 'task', run: runs[0]! }, root) }] : []
      })
    }
  }
  if (ready.length > MANY) confirm({ title: t('plan.many_title', { n: ready.length }), text: t('plan.many_body', { max: MANY }), action: t('plan.many_go', { n: ready.length }), run: go })
  else void go()
}

export async function removeTasks(root: string, ids: string[]): Promise<void> {
  const removed: RemovedTask[] | undefined = await attempt(() => api.tasks.remove(root, ids))
  if (!removed?.length) return
  toast({
    title: removed.length === 1 ? t('plan.task_removed', { title: removed[0]!.task.title }) : t('plan.tasks_removed', { n: removed.length }),
    actions: [{ label: t('common.undo'), run: () => void attempt(() => api.tasks.restore(root, removed)) }]
  })
}

export const moveTasks = (root: string, ids: string[], status: TaskStatus, before: string | null = null): Promise<void | undefined> => attempt(() => api.tasks.move(root, ids, status, before))
export const showTask = (id: string | undefined): void => goTo({ place: 'plan', view: 'tasks', item: id })
