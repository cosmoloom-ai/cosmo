import { PATIENCE_MS, told, type Told, TOLD_NOTE } from '../core/browser/told'
import { call } from './app'
import { Usage } from './command'
import type { Context, Words } from './context'

export interface On extends Words {
  ref?: string | null
  selector?: string | null
  text?: string | null
}

const REF = /^@?e\d+$/

/** The element a command is about: `e12` as its first word, or a flag. What is left are its other words. */
export function target({ words, ref = null, selector = null, text = null }: On): { on: Record<string, unknown>; rest: string[] } {
  const isFirst = ref === null && selector === null && text === null && REF.test(words[0] ?? '')
  return { on: { ref: isFirst ? words[0] : ref, selector, text_of: text }, rest: isFirst ? words.slice(1) : words }
}

/** One command in the browser of the session's task; what the page says comes marked as such. */
export async function browser(c: Context, command: string, params: Record<string, unknown>, waitMs = 0): Promise<void> {
  const given = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== null && value !== undefined && value !== false))
  const answer: Told = await call(c, `browser.${command}`, { ...given, session: c.run ?? '', folder: process.cwd() }, PATIENCE_MS + waitMs)
  if (c.json) c.printJson({ ...answer, note: TOLD_NOTE })
  else c.say(told(answer))
}

/** A command about an element, or without one about the page. */
export async function about(c: Context, command: string, a: On, more: Record<string, unknown> = {}): Promise<void> {
  const { on, rest } = target(a)
  if (rest.length) throw new Usage(`\`${rest[0]}\` is no reference of the snapshot (they look like e12)`)
  await browser(c, command, { ...on, ...more })
}

export async function type(c: Context, a: On & { append: boolean; enter: boolean; stdin: boolean }): Promise<void> {
  const { on, rest } = target(a)
  if (a.stdin === rest.length > 0) throw new Usage(a.stdin ? 'the text comes from standard input or as words, not both' : 'what should be typed? (`cosmo browser type e12 "text"`, "" empties the field)')
  // Secrets come on standard input, not on the command line.
  const text = a.stdin ? (await c.io.stdin()).replace(/[\r\n]+$/, '') : rest.join(' ')
  await browser(c, 'type', { ...on, text, append: a.append, enter: a.enter })
}

const WAYS = ['up', 'down', 'top', 'bottom']

export async function scroll(c: Context, a: On): Promise<void> {
  const { on, rest } = target(a)
  const [to = null] = rest
  if (rest.length > 1 || (to !== null && !WAYS.includes(to))) throw new Usage(`where to? ${WAYS.join(', ')}, or an element (e12)`)
  await browser(c, 'scroll', { ...on, to })
}

export async function wait(c: Context, { words, gone, selector, url, timeout }: Words & { gone: string | null; selector: string | null; url: string | null; timeout: number | null }): Promise<void> {
  await browser(c, 'wait', { text: words.join(' ') || null, gone, selector, url, timeout_ms: timeout }, timeout ?? 10_000)
}

export async function evaluate(c: Context, { words, stdin }: Words & { stdin: boolean }): Promise<void> {
  if (stdin === words.length > 0) throw new Usage('the code comes as words, or from standard input with --stdin')
  await browser(c, 'evaluate', { code: stdin ? await c.io.stdin() : words.join(' ') })
}
