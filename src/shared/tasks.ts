import type { Task, TaskStatus } from '../core/tasks'
import type { AgentChoice } from './agents'

export type { Criterion, Task, TaskStatus } from '../core/tasks'

/** A task of the plan as the board shows it. */
export interface TaskInfo extends Task {
  /** Ids of the tasks it waits for. */
  waits: string[]
}

export const STATUSES: readonly TaskStatus[] = ['todo', 'doing', 'review', 'done']

export interface TaskDraft {
  title: string
  detail?: string
  criteria?: string[]
  status?: TaskStatus
  requirements?: string[]
  source?: string | null
  /** Places in the list of drafts, of those that come before it. */
  after?: number[]
}

/** What the user changes of a task; what is missing stays, also when an agent changes that at the same time. */
export type TaskChange = Partial<Pick<Task, 'title' | 'detail' | 'criteria' | 'status' | 'requirements' | 'needs' | 'placement'>>

/** Who takes a task: a crew, an agent, or (null) the default agent. */
export type TaskOwner = { crew: string } | { agent: AgentChoice } | null

/** A task that was taken away, with its place in the list and who waited for it. */
export interface RemovedTask {
  task: Task
  at: number
  needed_by: string[]
}
