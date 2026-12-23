import fs from 'node:fs'
import * as tasks from '../core/tasks'
import { commaList, type Context, type Words } from './context'
import { Usage } from './command'
import { pathOf } from './paths'

interface TaskText extends Words {
  title: string | null
  detail: string | null
  detailFile: string | null
  req: string[]
  /** What has to be true when it is done. */
  accept: string[]
  /** Ids of the tasks that come before it. */
  needs: string[]
}

const STATUSES: tasks.TaskStatus[] = ['todo', 'doing', 'review', 'done']

export function list(c: Context): void {
  const all = tasks.load(c.store)
  if (all.length === 0) c.say('No tasks.')
  for (const task of all) print(c, task)
}

export async function add(c: Context, a: TaskText & { main: boolean }): Promise<void> {
  const title = (a.title ?? a.words.join(' ')).trim()
  if (!title) throw new Usage()
  const task = tasks.Task.new_(title, (await detailOf(c, a)) ?? '')
  print(c, tasks.add(c.store, {
    ...task, requirements: a.req.flatMap(commaList), criteria: a.accept.map((text) => ({ text, met: false })), needs: needsOf(c, a, task.id), placement: a.main ? 'main' : 'worktree'
  }))
}

export async function update(c: Context, a: TaskText): Promise<void> {
  const title = a.title?.trim()
  const detail = await detailOf(c, a)
  const requirements = a.req.flatMap(commaList)
  if (title === '') throw new Error('the title is empty')
  const needs = needsOf(c, a, a.words[0]!)
  if (title === undefined && detail === null && [requirements, a.accept, needs].every(({ length }) => length === 0)) {
    throw new Usage('nothing to change: give --title, --detail, --accept, --needs or --req')
  }
  edit(c, a.words[0]!, (task) => {
    if (title) task.title = title
    if (detail !== null) task.detail = detail
    task.criteria.push(...a.accept.filter((text) => !task.criteria.some((known) => known.text === text)).map((text) => ({ text, met: false })))
    task.needs = [...new Set([...task.needs, ...needs])]
    task.requirements = [...new Set([...task.requirements, ...requirements])]
  })
}

export function setStatus(c: Context, { words: [id, name] }: Words): void {
  const status = STATUSES.find((s) => s === name!.trim().toLowerCase())
  if (!status) throw new Usage(`unknown status \`${name}\`: use todo, doing, review or done`)
  edit(c, id!, (task) => (task.status = status))
}

export const done = (c: Context, { words: [id] }: Words): void => edit(c, id!, (task) => (task.status = 'done'))

/** The tasks of `--needs`; two tasks never wait for each other. */
function needsOf(c: Context, { needs }: TaskText, id: string): string[] {
  const all = needs.length ? tasks.load(c.store) : []
  return needs.flatMap(commaList).map((need) => {
    if (!all.some((task) => task.id === need)) throw new Error(`no task with id \`${need}\` in .cosmo/tasks.json`)
    if (tasks.comesAfter(need, id, all)) throw new Error(`\`${need}\` waits for \`${id}\` already`)
    return need
  })
}

const edit = (c: Context, id: string, change: (task: tasks.Task) => void): void => print(c, tasks.edit(c.store, id, change))

/** `--detail`, or the text of `--detail-file` (`-`: standard input). */
async function detailOf(c: Context, { detail, detailFile }: TaskText): Promise<string | null> {
  if (detailFile === null) return detail
  if (detailFile === '-') return c.io.stdin()
  try {
    return fs.readFileSync(pathOf(detailFile), 'utf8')
  } catch (e) {
    throw new Error(`could not read ${detailFile}`, { cause: e })
  }
}

function print(c: Context, task: tasks.Task): void {
  const requirements = task.requirements.length ? `  [${task.requirements.join(', ')}]` : ''
  const needs = task.needs.length ? `  (after ${task.needs.join(', ')})` : ''
  c.say(`${task.id}  ${task.status}  ${task.title}${requirements}${needs}`)
}
