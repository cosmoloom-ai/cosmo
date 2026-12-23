import { AgentKind } from '../providers'

/**
 * Extra agent options of an automation, added to the agent's command line for each fresh session. Only options that choose
 * a model or an effort are taken (and Claude Code's `--add-dir`, Copilot's `--context`), so an automation can never widen an
 * agent's permissions or touch the options Cosmo sets. The text is split as a shell would, but nothing is expanded and no
 * shell sees it; shell syntax outside quotes is refused, so that nobody expects it to work.
 */
const MAX_BYTES = 2048

interface Flag {
  /** The spellings; the first one is shown. */
  names: string[]
  /** What it sets, at most once; null: may be given any number of times. */
  sets: 'model' | 'effort' | null
  /** What a value looks like. */
  example: string
  /** The values it takes; missing: any. */
  values?: string[]
  /** What each value starts with. */
  prefix?: string
}

const MODEL: Flag = { names: ['--model'], sets: 'model', example: 'model-id' }
const SHORT_MODEL: Flag = { ...MODEL, names: ['-m', '--model'] }
const EFFORT: Flag = { names: ['--effort'], sets: 'effort', example: 'high' }

/** By the agent's public id. An agent that is not here takes none. */
const FLAGS: Record<string, Flag[]> = {
  claude: [{ ...MODEL, example: 'opus' }, EFFORT, { names: ['--add-dir'], sets: null, example: 'docs' }],
  codex: [SHORT_MODEL, { ...EFFORT, names: ['-c', '--config'], prefix: 'model_reasoning_effort=' }],
  copilot: [
    MODEL,
    { ...EFFORT, names: ['--reasoning-effort'], values: ['low', 'medium', 'high', 'xhigh'] },
    { names: ['--context'], sets: null, example: 'default', values: ['default', 'long_context'] }
  ],
  antigravity: [MODEL, EFFORT],
  codebuddy: [MODEL, EFFORT],
  cursor: [SHORT_MODEL],
  grok: [SHORT_MODEL, { ...EFFORT, names: ['--effort', '--reasoning-effort'] }],
  omp: [MODEL],
  pi: [MODEL, { ...EFFORT, names: ['--thinking'], values: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] }]
}

const flagsOf = (agent: AgentKind): Flag[] | null => FLAGS[AgentKind.spec(agent).catalog_id] ?? null

/** Whether `agent` takes extra options at all. */
export const supported = (agent: AgentKind): boolean => flagsOf(agent) !== null

/** An example of what `agent` takes, for the input's placeholder. */
export const placeholder = (agent: AgentKind): string => (flagsOf(agent) ?? []).map((f) => `${f.names[0]} ${f.prefix ?? ''}${f.example}`).join(' ')

/** The arguments `text` asks for; throws for what `agent` does not take. */
export function parse(agent: AgentKind, text: string): string[] {
  const line = text.trim()
  if (!line) return []
  if (Buffer.byteLength(line) > MAX_BYTES) throw new Error(`Extra agent options can be at most ${MAX_BYTES / 1024} KB long.`)
  if (/\p{Cc}/u.test(line)) throw new Error('Extra agent options must fit on one line, without control characters.')
  const label = AgentKind.label(agent)
  const flags = flagsOf(agent)
  if (!flags) throw new Error(`${label} takes no extra options from automations.`)
  const menu = flags.map((f) => f.names.join(' / ')).join(', ')

  const args: string[] = []
  const chosen = new Set<string>()
  const rest = words(line)
  for (let word = rest.shift(); word !== undefined; word = rest.shift()) {
    if (word === '--') throw new Error('Extra agent options can\'t end the option list with "--".')
    if (!word.startsWith('-')) throw new Error(`"${word}" is not an option. For ${label} you can use: ${menu}.`)
    const [, name, attached] = /^(--[^=]*)=(.*)$/s.exec(word) ?? ['', word]
    const flag = flags.find((f) => f.names.includes(name!))
    if (!flag) throw new Error(`${name} can't be set by an automation for ${label}. You can use: ${menu}.`)
    const value = attached ?? (rest[0]?.startsWith('-') ? undefined : rest.shift())
    if (!value) throw new Error(`${name} needs a value.`)
    if (flag.values && !flag.values.includes(value)) throw new Error(`${name} takes one of: ${flag.values.join(', ')}.`)
    if (flag.prefix && (!value.startsWith(flag.prefix) || value === flag.prefix)) throw new Error(`For ${label}, ${name} may only set ${flag.prefix}<level>.`)
    if (flag.sets && chosen.has(flag.sets)) throw new Error(`Extra agent options choose the ${flag.sets} twice.`)
    if (flag.sets) chosen.add(flag.sets)
    args.push(name!, value)
  }
  return args
}

/** 'Single' and "double" quotes, spaces, shell syntax, a quote left open, plain text. */
const PIECES = /'([^']*)'|"((?:\\["\\]|\\(?!["\\])|[^"\\])*)"|(\s+)|([|&;<>`$()])|(['"])|([^\s'"|&;<>`$()]+)/gy

/** Split into words as a POSIX shell would, expanding nothing. */
export function words(line: string): string[] {
  const out: string[] = []
  let word: string | null = null
  for (const [, single, double, space, syntax, open, plain] of line.matchAll(PIECES)) {
    if (syntax) throw unreadable(`"${syntax}" belongs to a shell, and extra options are not run by one`)
    if (open) throw unreadable(`a ${open === "'" ? 'single' : 'double'} quote is left open`)
    if (space) {
      if (word !== null) out.push(word)
      word = null
    } else word = (word ?? '') + (single ?? double?.replace(/\\(["\\])/g, '$1') ?? plain)
  }
  if (word !== null) out.push(word)
  return out
}

const unreadable = (why: string): Error => new Error(`Extra agent options can't be read: ${why}.`)
