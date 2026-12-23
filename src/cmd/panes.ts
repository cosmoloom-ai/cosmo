import { ask, askAndPrint, patience, printAnswer } from './app'
import { choice, Usage } from './command'
import type { Context, Words } from './context'
import { folderOf } from './paths'

/** The terminal this command runs in. */
export const here = (): string | null => process.env.COSMO_PANE_ID || null

export interface Named {
  current: boolean
  pane: string | null
}

/** The terminal a command is about: this one (`--current`), `--pane`, or the one named by a word. */
export function named(a: Named, word?: string): string | null {
  if (!a.current) return a.pane ?? word ?? null
  if (!here()) throw new Usage('--current needs COSMO_PANE_ID (run it in a Cosmo terminal)')
  return here()
}

/** The same for the app, which falls back to the terminal that asks. */
export const about = (a: Named, word?: string): object => ({ terminal: named(a, word), ...(here() ? { caller: here() } : {}) })

function needed(a: Named, word?: string): string {
  const terminal = named(a, word)
  if (terminal === null) throw new Usage()
  return terminal
}

/** `NAME=VALUE` pairs of a flag. */
export function pairs(flag: string, given: string[], form = 'NAME=VALUE'): [string, string][] {
  return given.map((pair) => {
    const at = pair.indexOf('=')
    if (at < 0) throw new Usage(`${flag} ${pair}: use ${form}`)
    return [pair.slice(0, at), pair.slice(at + 1)]
  })
}

export interface Annotation {
  source: string | null
  token: string[]
  clearToken: string[]
  seq: number | null
  ttlMs: number | null
}

/** What a tool shows on a terminal or workspace: values by name, taken away again with null. */
export function annotation(a: Annotation): object {
  const tokens = { ...Object.fromEntries(pairs('--token', a.token)), ...Object.fromEntries(a.clearToken.map((name) => [name, null])) }
  return { source: required('--source', a.source), tokens, seq: a.seq, ttl_ms: a.ttlMs }
}

export function required(flag: string, value: string | null): string {
  if (!value?.trim()) throw new Usage(`missing required ${flag}`)
  return value
}

export const list = (c: Context, a: { workspace: string | null }): Promise<void> => askAndPrint(c, 'pane.list', { workspace: a.workspace })

export const current = (c: Context, a: Named): Promise<void> => askAndPrint(c, 'pane.get', about(a))

export const get = (c: Context, a: Words & Named): Promise<void> => askAndPrint(c, 'pane.get', { terminal: needed(a, a.words[0]) })

interface Geometry {
  terminal: unknown
  layout: unknown
  edges: unknown
  neighbors: Record<string, unknown>
}

/** Where the terminal is in its tab; `part` picks what is shown of it. */
export async function geometry(c: Context, a: Named, part?: 'layout' | 'edges'): Promise<void> {
  const g: Geometry = await ask(c, 'pane.geometry', about(a))
  printAnswer(c, 'pane.geometry', part === 'layout' ? g.layout : part === 'edges' ? { terminal: g.terminal, edges: g.edges } : g)
}

export async function neighbor(c: Context, a: Named & { direction: string | null }): Promise<void> {
  const direction = required('--direction', a.direction)
  const g: Geometry = await ask(c, 'pane.geometry', about(a))
  printAnswer(c, 'pane.geometry', { terminal: g.terminal, direction, neighbor: g.neighbors[direction] ?? null })
}

export async function focus(c: Context, a: Words & Named & { direction: string | null }): Promise<void> {
  const params = a.direction === null ? { terminal: needed(a, a.words[0]) } : { ...about(a, a.words[0]), direction: a.direction }
  await askAndPrint(c, 'pane.focus', params)
}

export async function resize(c: Context, a: Named & { direction: string | null; amount: number | null }): Promise<void> {
  await askAndPrint(c, 'pane.resize', { ...about(a), direction: required('--direction', a.direction), amount: a.amount })
}

interface Split extends Words, Named {
  direction: string | null
  ratio: number | null
  cwd: string | null
  focus: boolean
}

export async function split(c: Context, a: Split): Promise<void> {
  const params = { ...about(a, a.words[0]), direction: a.direction ?? 'right', ratio: a.ratio, cwd: a.cwd === null ? null : folderOf(a.cwd), focus: a.focus }
  await askAndPrint(c, 'pane.split', params)
}

/** With another terminal, or with the neighbour in a direction. */
export async function swap(c: Context, a: Words & Named & { direction: string | null; with: string | null }): Promise<void> {
  if ((a.direction === null) === (a.with === null)) throw new Usage('use --direction D, or <term> --with <term>')
  const other = a.with === null ? { direction: a.direction } : { with: a.with }
  await askAndPrint(c, 'pane.swap', { ...about(a, a.words[0]), ...other })
}

export async function rename(c: Context, a: Words & { clear: boolean }): Promise<void> {
  const [terminal, ...words] = a.words
  const name = a.clear ? '' : words.join(' ')
  if (!name && !a.clear) throw new Usage()
  await askAndPrint(c, 'pane.rename', { terminal, name })
}

export async function close(c: Context, { words: [terminal] }: Words): Promise<void> {
  await ask(c, 'pane.close', { terminal })
}

/** How to read a terminal's text. */
export interface Read {
  source: string | null
  lines: number | null
  format: string | null
  ansi: boolean
}

export function readParams(a: Read): object {
  const format = choice('--format', a.ansi ? 'ansi' : (a.format ?? 'text'), ['text', 'ansi'])
  return { source: a.source ?? 'recent', ...(a.lines === null ? {} : { lines: a.lines }), format }
}

export async function read(c: Context, a: Words & Named & Read): Promise<void> {
  const { text } = await ask(c, 'pane.read', { terminal: needed(a, a.words[0]), ...readParams(a) })
  c.text(text)
}

export async function sendText(c: Context, { words: [terminal, ...words] }: Words): Promise<void> {
  await ask(c, 'pane.input', { terminal, text: words.join(' ') })
}

export async function sendKeys(c: Context, { words: [terminal, ...keys] }: Words): Promise<void> {
  await ask(c, 'pane.input', { terminal, keys })
}

export async function run(c: Context, { words: [terminal, ...words] }: Words): Promise<void> {
  await ask(c, 'pane.input', { terminal, text: words.join(' '), keys: ['enter'] })
}

interface WaitOutput extends Words {
  match: string | null
  regex: string | null
  source: string | null
  lines: number | null
  timeout: number | null
}

export async function waitOutput(c: Context, a: WaitOutput): Promise<void> {
  if ((a.match === null) === (a.regex === null)) throw new Usage('give one of --match TEXT or --regex PATTERN')
  const wanted = a.match === null ? { regex: a.regex } : { text: a.match }
  const params = { terminal: a.words[0], source: a.source, lines: a.lines, timeout_ms: a.timeout, ...wanted }
  await askAndPrint(c, 'pane.wait', params, patience(a.timeout))
}

interface Annotate extends Words, Annotation {
  agent: string | null
  title: string | null
  clearTitle: boolean
  agentLabel: string | null
  clearAgentLabel: boolean
  statusText: string[]
  clearStatusText: boolean
}

export async function annotate(c: Context, a: Annotate): Promise<void> {
  const cleared = [a.clearTitle && 'title', a.clearAgentLabel && 'agent_label', a.clearStatusText && 'status_text']
  await askAndPrint(c, 'pane.annotate', {
    terminal: a.words[0],
    for_agent: a.agent,
    title: a.title,
    agent_label: a.agentLabel,
    status_text: Object.fromEntries(pairs('--status-text', a.statusText, 'STATUS=TEXT')),
    clear: cleared.filter(Boolean),
    ...annotation(a)
  })
}
