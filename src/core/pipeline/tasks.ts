/** Tasks made from the requirements. */

import { now } from '../model'
import type { Store } from '../store'
import * as tasks from '../tasks'
import type { Criterion, Task } from '../tasks'
import { str, strs } from '../util/fields'
import { jsonArray } from './reply'
import { type Requirement, requirements, requirementsText } from './requirements'
import { digest, updateState } from './state'
import { closest, wording } from './wording'

/** Asks for the tasks that are missing. `design` says what else was designed. */
export function tasksPrompt(intent: string, platform: string, reqs: readonly Requirement[], existing: readonly Task[], design: string): string {
  const have = existing.map((t) => `- ${t.title} [${t.requirements.join(', ')}] (${t.status})\n`).join('')
  const known = have && `\n## Tasks that already exist\nDo not repeat them. Return only the work they do not cover yet (new or changed requirements). An empty array is a fine answer.\n${have}`
  return `You are a tech lead. Break these requirements into implementation tasks.

Return ONLY a JSON array, no prose, no code fences. Each element:
{"title":"short imperative title","detail":"what to do","criteria":["checkable: what is true when it is done"],"after":["title of a task that has to be done first"],"requirements":["R-001"]}

\`after\` names only tasks this one cannot start without (of this list or that already exist); tasks that can be done side by side do not name each other. Tasks are small (one agent session each), ordered foundation first, and together cover every requirement except Won't. Tests belong only to critical parts (business rules, data integrity, security and money paths, public APIs, complex algorithms); do not add a test task for every change. Plan the work for the target platform below and no other.

## Intent
${intent}

${platform}
## Requirements
${JSON.stringify(reqs, null, 2)}
${design}${known}`
}

export interface TaskMerge {
  added: number
  /** Drafts of a task that was there: its requirements were added to that. */
  merged: number
}

/** Takes an answer to `tasksPrompt` into the board, without doubles. */
export function applyTasks(store: Store, reply: string, worktree: boolean): TaskMerge {
  const drafts = jsonArray(reply)
    .map((f): Draft => ({
      title: str(f.title, '').trim(), detail: str(f.detail, ''), criteria: strs([f.criteria].flat()).map((c) => c.trim()).filter(Boolean),
      after: strs([f.after].flat()), requirements: strs([f.requirements].flat())
    }))
    .filter((d) => d.title)
  const merge = tasks.update(store, (all) => {
    const known = all.map((task) => ({ task, wording: wording(task.title) }))
    const time = now()
    const added = new Map<string, Task>()
    let created = all.reduce((latest, t) => Math.max(latest, t.created + 1), time)
    let merged = 0
    const find = (title: string): Task | undefined => added.get(wording(title).text) ?? closest(known, wording(title))?.task
    const waiting: [task: Task, after: string[]][] = []
    for (const draft of drafts) {
      const words = wording(draft.title)
      const same = closest(known, words)?.task ?? added.get(words.text)
      if (same) {
        if (extend(same, draft)) same.updated = time
        merged++
        continue
      }
      const { title, detail, requirements } = draft
      const task: Task = {
        // One second apart, so that the board keeps the order.
        ...tasks.Task.new_(title, detail), requirements, criteria: criteriaOf(draft), placement: worktree ? 'worktree' : 'main', created: created++
      }
      all.push(task)
      added.set(words.text, task)
      waiting.push([task, draft.after])
    }
    // When all are there: a task may name one that comes later in the answer.
    for (const [task, after] of waiting) {
      for (const need of after.map(find)) {
        if (need && !task.needs.includes(need.id) && !tasks.comesAfter(need.id, task.id, all)) task.needs.push(need.id)
      }
    }
    return { added: added.size, merged }
  })
  const from = digest(requirementsText(requirements(store)))
  updateState(store, (s) => {
    s.tasks_from = from
  })
  return merge
}

interface Draft {
  title: string
  detail: string
  criteria: string[]
  /** Titles of the tasks that come before it. */
  after: string[]
  requirements: string[]
}

const criteriaOf = ({ criteria }: Draft): Criterion[] => criteria.map((text) => ({ text, met: false }))

/** Adds what a draft says beyond the task; whether there was something. */
function extend(task: Task, draft: Draft): boolean {
  const more = draft.requirements.filter((r) => !task.requirements.includes(r))
  const describe = !task.detail.trim() && draft.detail.trim() !== '' && task.status === 'todo'
  const judge = !task.criteria.length && draft.criteria.length > 0 && task.status === 'todo'
  task.requirements.push(...more)
  if (describe) task.detail = draft.detail
  if (judge) task.criteria = criteriaOf(draft)
  return describe || judge || more.length > 0
}
