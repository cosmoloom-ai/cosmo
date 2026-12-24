import type { HandedOver } from '../core/orchestrator'
import { call } from './app'
import type { Context, Words } from './context'

// Work that the agent of this session hands to others.

function session(c: Context): string {
  if (c.run === null) throw new Error('only the agent of a session hands work to others (COSMO_RUN_ID is not set): use `cosmo agent start`')
  return c.run
}

const line = ({ id, state, agent, title }: HandedOver): string => `${id}  ${state}  ${agent}  ${title}`

interface Start extends Words {
  title: string | null
  to: string | null
  agent: string | null
  model: string | null
  effort: string | null
  worktree: boolean
  after: string | null
}

export async function start(c: Context, { words, title, to, agent, model, effort, worktree, after }: Start): Promise<void> {
  const task: HandedOver = await call(c, 'task.start', { from: session(c), task: words.join(' '), title, to, agent, model, effort, worktree, after: after?.split(',').map((id) => id.trim()).filter(Boolean) ?? [] })
  c.answer(task, () => c.say(`${line(task)}\nIts answer comes to you by itself: end your turn, or use \`cosmo wait\`.`))
}

export async function list(c: Context): Promise<void> {
  const answer: { tasks: HandedOver[] } = await call(c, 'task.list', { from: session(c) })
  c.answer(answer, () => {
    if (answer.tasks.length === 0) c.say('No tasks.')
    for (const task of answer.tasks) c.say(line(task))
  })
}

export async function read(c: Context, { words: [id] }: Words): Promise<void> {
  const task: HandedOver & { answer: string | null } = await call(c, 'task.read', { from: session(c), id })
  c.answer(task, () => c.say(task.answer === null ? line(task) : `${line(task)}\n\n${task.answer}`))
}

export async function send(c: Context, { words: [id, ...message] }: Words): Promise<void> {
  await call(c, 'task.send', { from: session(c), id, message: message.join(' ') })
  c.done()
}

export async function stop(c: Context, { words: [id] }: Words): Promise<void> {
  await call(c, 'task.stop', { from: session(c), id })
  c.done()
}
