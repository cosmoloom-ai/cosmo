import path from 'node:path'
import * as control from '../core/control'
import { EVENTS } from '../core/pane_api'
import { app, asLine, askAndPrint, call } from './app'
import { choice, Usage } from './command'
import type { Context, Words } from './context'
import { pathOf } from './paths'

// The app as a whole: its state, events, picture, title and notices, and any method by name.

interface Subscribe extends Words {
  pane: string | null
  status: string | null
  count: number | null
}

/** One JSON line for each event, the first being the acknowledgement, until interrupted or `--count` came. */
export async function subscribe(c: Context, a: Subscribe): Promise<void> {
  const subscriptions = (a.words.length ? a.words : EVENTS).map((event) => ({
    event,
    ...(a.pane !== null && /^(terminal|agent)\./.test(event) ? { terminal: a.pane } : {}),
    ...(a.status !== null && event === 'agent.status' ? { status: a.status } : {})
  }))
  let left = a.count === null ? Infinity : Math.max(a.count, 1) + 1
  try {
    await control.subscribe(await app(c), { subscriptions }, c.root, (line) => {
      c.say(JSON.stringify(line))
      return --left > 0
    })
  } catch (e) {
    throw e instanceof control.CallError && e.kind === 'app' ? asLine('events.subscribe', e) : e
  }
}

export const snapshot = (c: Context): Promise<void> => askAndPrint(c, 'app.snapshot', {})
export const status = (c: Context): Promise<void> => askAndPrint(c, 'app.status', {})
export const tree = (c: Context): Promise<void> => askAndPrint(c, 'app.tree', {})

/** What `cosmo app do` can call. */
export function commands(c: Context): void {
  c.printJson(
    control.allMethods().map((m) => ({
      name: m.name,
      description: m.summary,
      args: m.params.map(([name, type, required, description]) => ({ name, type, required, description }))
    }))
  )
}

export async function shot(c: Context, { words: [file = 'cosmo-shot.png'] }: Words): Promise<void> {
  const target = pathOf(file)
  if (path.extname(target).toLowerCase() !== '.png') throw new Usage("the screenshot's file name must end in .png")
  await call(c, 'app.shot', { path: target })
  c.say(target)
}

/** Puts a page in front of the user. */
export async function show(c: Context, { words: [page, item] }: Words): Promise<void> {
  const shown = { page, item: item ?? null }
  await call(c, 'page.show', shown)
  c.answer(shown, () => c.say(`On screen now: ${[page, item].filter(Boolean).join(' ')}`))
}

/** Any method: `do file.open --path a.ts --line 3`, or its parameters as JSON. */
export async function do_(c: Context, { words: [method, ...given] }: Words): Promise<void> {
  await askAndPrint(c, method!, given.length === 1 && given[0]!.trimStart().startsWith('{') ? json(given[0]!) : params(given))
}

function json(text: string): object {
  try {
    return JSON.parse(text)
  } catch (e) {
    throw new Usage(`the arguments are not JSON: ${(e as Error).message}`)
  }
}

function params(given: string[]): object {
  const found: Record<string, unknown> = {}
  for (let i = 0; i < given.length; i++) {
    const [, name, inline] = /^--([^=]+)(?:=(.*))?$/s.exec(given[i]!) ?? []
    if (name === undefined) throw new Usage(`expected --<arg>, got \`${given[i]}\``)
    const value = inline ?? given[++i]
    if (value === undefined) throw new Usage(`--${name} needs a value`)
    found[name.replaceAll('-', '_')] = valueOf(value)
  }
  return found
}

/** Numbers, booleans, lists and objects as JSON; anything else is text. */
function valueOf(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'string' ? text : value
  } catch {
    return text
  }
}

export async function title(c: Context, { words }: Words): Promise<void> {
  await call(c, 'window.title', { title: words.join(' ') || null })
  c.done()
}

export async function notify(c: Context, a: Words & { body: string | null; sound: string | null }): Promise<void> {
  const sound = choice('--sound', a.sound ?? 'none', ['none', 'done', 'request'])
  await call(c, 'notification.show', { title: a.words.join(' '), body: a.body, sound })
  c.done()
}
