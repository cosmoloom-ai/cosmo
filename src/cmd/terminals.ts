import { CallError } from '../core/control'
import { sleep } from '../core/util/async'
import { call } from './app'
import { choice, Usage } from './command'
import type { Context, Words } from './context'
import { folderOf } from './paths'

interface Terminal {
  id: string
  name: string
  cwd: string
  running: boolean
  quiet_ms: number
}

export async function list(c: Context): Promise<void> {
  const all: Terminal[] = await call(c, 'terminal.list', {})
  c.answer(all, () => {
    if (all.length === 0) c.say('No terminals.')
    for (const t of all) c.say(`${t.id}  ${t.name}  ${t.running ? 'running' : 'exited'}  ${t.cwd}`)
  })
}

export async function show(c: Context, { words: [id] }: Words): Promise<void> {
  const t: Terminal = await call(c, 'terminal.show', { id })
  c.answer(t, () => c.say(`${t.id}  ${t.name}  quiet ${t.quiet_ms} ms  ${t.cwd}`))
}

export async function read(c: Context, a: Words & { limit: number | null }): Promise<void> {
  const answer: { lines: string[] } = await call(c, 'terminal.read', { id: a.words[0], limit: a.limit })
  c.answer(answer, () => answer.lines.forEach((line) => c.say(line)))
}

export async function send(c: Context, a: Words & { enter: boolean }): Promise<void> {
  const [id, ...words] = a.words
  const text = words.join(' ')
  if (!text && !a.enter) throw new Usage()
  await call(c, 'terminal.send', { id, text, enter: a.enter })
  c.done()
}

/** Waits until the terminal was quiet for a while, or its program ended. */
export async function wait(c: Context, a: Words & { for: string | null; quietMs: number | null; timeoutMs: number | null }): Promise<void> {
  const quietMs = a.quietMs ?? 1500
  const show = (): Promise<Terminal> => call(c, 'terminal.show', { id: a.words[0] })
  const idle = async (): Promise<number> => quietMs - (await show()).quiet_ms
  const left = {
    idle,
    'tui-idle': idle,
    exit: async () => {
      try {
        return (await show()).running ? 500 : 0
      } catch (e) {
        // A closed terminal is gone from the list.
        if (e instanceof CallError && e.body?.code === 'not_found') return 0
        throw e
      }
    }
  }
  await until(a.timeoutMs ?? 120_000, left[choice('--for', a.for ?? 'idle', ['idle', 'exit', 'tui-idle'])])
  c.done()
}

/** Asks `left` how long to wait before asking again, until it says 0. */
export async function until(timeoutMs: number, left: () => Promise<number>): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    const more = await left()
    if (more <= 0) return
    const rest = deadline - performance.now()
    if (rest <= 0) throw new Error('timed out')
    await sleep(Math.min(more, rest))
  }
}

export async function create(c: Context, a: { cwd: string | null; focus: boolean }): Promise<void> {
  const cwd = a.cwd === null ? null : folderOf(a.cwd)
  printId(c, await call(c, 'terminal.create', { cwd, focus: a.focus }))
}

export async function split(c: Context, a: Words & { direction: string | null }): Promise<void> {
  printId(c, await call(c, 'terminal.split', { id: a.words[0], direction: a.direction ?? 'right' }))
}

const printId = (c: Context, terminal: { id: string }): void => c.answer(terminal, () => c.say(terminal.id))

export async function rename(c: Context, a: Words & { clear: boolean }): Promise<void> {
  const [id, ...words] = a.words
  const name = a.clear ? '' : words.join(' ')
  if (!name.trim() && !a.clear) throw new Usage()
  await call(c, 'terminal.rename', { id, name })
  c.done()
}

export async function focus(c: Context, { words: [id] }: Words): Promise<void> {
  await call(c, 'terminal.focus', { id })
  c.done()
}

export async function close(c: Context, { words: [id] }: Words): Promise<void> {
  await call(c, 'terminal.close', { id })
  c.done()
}
