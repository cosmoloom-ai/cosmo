import { AppConfig } from '../../core/config'
import { Seat } from '../../core/crew'
import { userAsked } from '../../core/git'
import * as tasks from '../../core/tasks'
import { Task, type TaskStatus } from '../../core/tasks'
import type { RemovedTask, TaskChange, TaskDraft, TaskInfo, TaskOwner } from '../../shared/tasks'
import type { App } from '../app'
import { snapshot } from '../ipc/live'
import { text, why } from '../text'

/** The tasks of the plan: the list the board shows, and starting agents on them. */
export const tasksFeature = (app: App) => {
  const storeOf = (root: string) => app.workspaces.get(root).ws.store
  const bump = (root: string): void => app.workspaces.get(root).ws.events.bump('tasks')

  return {
    call: {
      /** Adds tasks in their order and returns their ids. */
      add(root: string, drafts: TaskDraft[]): string[] {
        const store = storeOf(root)
        const placement = app.prefs.get().new_worktree ? 'worktree' : 'main'
        const ids = drafts.map(({ title, detail = '', criteria = [], status = 'todo', requirements = [], source = null }) =>
          tasks.add(store, { ...Task.new_(title.trim(), detail), criteria: criteria.map((text) => ({ text, met: status === 'done' })), status, requirements, source, placement }).id)
        drafts.forEach(({ after = [] }, at) => {
          const needs = after.flatMap((other) => ids[other] ?? [])
          if (needs.length) tasks.edit(store, ids[at]!, (task) => void (task.needs = needs))
        })
        bump(root)
        return ids
      },
      edit(root: string, id: string, change: TaskChange): void {
        const store = storeOf(root)
        const all = tasks.load(store)
        const circle = change.needs?.find((need) => tasks.comesAfter(need, id, all))
        if (circle) throw new Error(text('tasks.circle', { title: all.find((task) => task.id === circle)?.title ?? circle }))
        tasks.edit(store, id, (task) => void Object.assign(task, change))
        bump(root)
      },
      move(root: string, ids: string[], status: TaskStatus, before: string | null): void {
        tasks.move(storeOf(root), ids, status, before)
        bump(root)
      },
      assign(root: string, ids: string[], owner: TaskOwner): void {
        const agent = owner && 'agent' in owner ? { ...Seat.default(), role: 'Agent', ...owner.agent } : null
        tasks.assign(storeOf(root), ids, owner && 'crew' in owner ? owner.crew : null, agent)
        bump(root)
      },
      remove(root: string, ids: string[]): RemovedTask[] {
        const store = storeOf(root)
        const all = tasks.load(store)
        const removed = all.flatMap((task, at) => (ids.includes(task.id) ? [{ task, at, needed_by: all.filter(({ needs }) => needs.includes(task.id)).map(({ id }) => id) }] : []))
        for (const id of ids) tasks.remove(store, id)
        bump(root)
        return removed
      },
      restore(root: string, removed: RemovedTask[]): void {
        tasks.update(storeOf(root), (all) => {
          for (const { task, at } of removed) if (!all.some(({ id }) => id === task.id)) all.splice(at, 0, task)
          for (const { task: { id }, needed_by } of removed) for (const other of all) if (needed_by.includes(other.id) && !other.needs.includes(id)) other.needs.push(id)
        })
        bump(root)
      },

      /** Starts an agent (or a crew) on each; those that cannot start say why. */
      start: (root: string, ids: string[]): Promise<{ runs: string[]; failed: { id: string; error: string }[] }> => userAsked(async () => {
        const runs: string[] = []
        const failed: { id: string; error: string }[] = []
        for (const id of ids) {
          try {
            runs.push(app.sessions.of(root).startTask(id))
          } catch (error) {
            failed.push({ id, error: why(error) })
          }
        }
        return { runs, failed }
      }),
      /** Goes on with a task whose agent ended: its last session comes back, or a new one starts. */
      restart(root: string, id: string): string {
        const sessions = app.sessions.of(root)
        const last = sessions.runs().filter((run) => run.task_id === id && run.parent === null).sort((a, b) => b.started - a.started)[0]
        if (!last) return sessions.startTask(id)
        sessions.restart(last.id)
        return last.id
      },
      /** Who takes a task that names nobody. */
      defaultOwner(): { agent: Pick<Seat, 'agent' | 'model' | 'effort' | 'permission'> } {
        const { agent, model, effort, permission } = AppConfig.defaultSeat(app.settings.get(), 'agent')
        return { agent: { agent, model, effort, permission } }
      }
    },
    live: {
      list: snapshot<string, TaskInfo[]>((root) => {
        const all = tasks.tryLoad(storeOf(root))
        const open = new Set(all.filter(({ status }) => status !== 'done').map(({ id }) => id))
        return all.map((task) => ({ ...task, waits: task.status === 'done' ? [] : task.needs.filter((id) => open.has(id)) }))
      }, (root, changed) => app.workspaces.get(root).ws.events.on('change', ({ domain }) => domain === 'tasks' && changed())),
      /** The sessions of each task, the latest first. */
      runs: snapshot<string, Record<string, string[]>>((root) => {
        const by: Record<string, string[]> = {}
        for (const run of app.sessions.of(root).runs().sort((a, b) => b.started - a.started)) if (run.task_id !== null && run.parent === null) (by[run.task_id] ??= []).push(run.id)
        return by
      }, (root, changed) => app.sessions.on('change', (at) => at.root === root && changed()))
    }
  }
}
