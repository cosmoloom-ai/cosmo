import { parse } from 'smol-toml'
import { bool, fields, type Fields, list, num, str, strs } from '../util/fields'
import { type Condition, compileWhen, View } from './expr'
import { parsePlace, type Screen } from './places'

/** What a rule says the agent is doing. */
export type State = 'idle' | 'working' | 'blocked' | 'unknown'

/** The rule that decided. */
export interface Verdict {
  state: State
  rule: string
  /** Keep the previous state: the screen says nothing about it. */
  hold: boolean
  /** The screen shows the state itself (a dialog, a working footer). */
  shows: boolean
}

interface Rule extends Verdict {
  /** The matching rule with the highest rank wins, the first one on a tie. */
  rank: number
  when: Condition
  /** The expression as written. */
  source: string
}

/** One rule checked against a screen, for `explain`. */
export interface Checked extends Verdict {
  rank: number
  hit: boolean
  when: string
  /** The end of each place the rule reads. */
  seen: { place: string; bytes: number; excerpt: string }[]
}

/** The rule language version this engine understands (`needs_engine`). */
const ENGINE = 1
const MAX_RULES = 128
const EXCERPT = 200

const STATES: Record<string, { state: State; hold: boolean }> = {
  working: { state: 'working', hold: false },
  blocked: { state: 'blocked', hold: false },
  idle: { state: 'idle', hold: false },
  unsure: { state: 'unknown', hold: false },
  hold: { state: 'unknown', hold: true },
}

const SET_KEYS = ['agent', 'names', 'revision', 'needs_engine', 'rule']
const RULE_KEYS = ['id', 'state', 'rank', 'shows', 'in', 'when']

/** An agent's compiled rules. */
export class RuleSet {
  private readonly byRank: Rule[]

  constructor(
    /** The agent label (`claude`, `agy`, …). */
    readonly agent: string,
    /** Other names the agent goes by. */
    readonly names: string[],
    readonly revision: string | null,
    /** In file order. */
    private readonly rules: Rule[]
  ) {
    this.byRank = rules.toSorted((a, b) => b.rank - a.rank)
  }

  /** Compile a rule file; throws what is wrong with it. */
  static compile(text: string): RuleSet {
    const file = known(parse(text), SET_KEYS)
    const engine = num(file.needs_engine, ENGINE)
    if (engine > ENGINE) throw new Error(`the rules need engine ${engine}; this is engine ${ENGINE}`)
    const agent = str(file.agent, '').trim()
    if (!agent) throw new Error('`agent` must name the agent')
    const rules = list(file.rule, compileRule)
    if (!rules.length) throw new Error('a rule set needs at least one [[rule]]')
    if (rules.length > MAX_RULES) throw new Error(`${rules.length} rules; at most ${MAX_RULES}`)
    const ids = new Set<string>()
    for (const { rule } of rules) if (ids.size === ids.add(rule).size) throw new Error(`two rules are called ${rule}`)
    return new RuleSet(agent, strs(file.names), file.revision === undefined ? null : str(file.revision), rules)
  }

  answersTo(label: string): boolean {
    return this.agent === label || this.names.includes(label)
  }

  /** The deciding rule for `screen`, or `null` when no rule matches. */
  read(screen: Screen): Verdict | null {
    const view = new View(screen)
    return this.byRank.find((r) => r.when.matches(view)) ?? null
  }

  /** Every rule checked against `screen`, in file order. */
  checkAll(screen: Screen): Checked[] {
    const view = new View(screen)
    return this.rules.map(({ when, source, ...rule }) => ({
      ...rule,
      hit: when.matches(view),
      when: source,
      seen: when.places.map((p) => ({ place: p.name, bytes: Buffer.byteLength(view.text(p)), excerpt: excerpt(view.text(p)) })),
    }))
  }
}

function compileRule(raw: unknown): Rule {
  const r = known(raw, RULE_KEYS)
  const rule = str(r.id, '').trim()
  if (!rule) throw new Error('a rule needs an `id`')
  try {
    const name = str(r.state)
    if (!Object.hasOwn(STATES, name)) throw new Error(`unknown state \`${name}\`: working, blocked, idle, hold or unsure`)
    const { state, hold } = STATES[name]!
    const shows = bool(r.shows ?? false)
    if (shows && state === 'unknown') throw new Error('only a working, blocked or idle rule can `show` its state')
    const source = str(r.when)
    const when = compileWhen(source, parsePlace(str(r.in ?? 'screen')))
    return { rule, state, hold, shows, rank: num(r.rank ?? 0), when, source: source.trim().replace(/\s+/g, ' ') }
  } catch (e) {
    throw new Error(`rule ${rule}: ${(e as Error).message}`)
  }
}

/** A table with none but these keys: a misspelled one must not go unnoticed. */
function known(raw: unknown, keys: string[]): Fields {
  const table = fields(raw)
  const odd = Object.keys(table).find((k) => !keys.includes(k))
  if (odd) throw new Error(`unknown field \`${odd}\`, expected one of ${keys.join(', ')}`)
  return table
}

/** The last characters of a text, marked when cut. */
function excerpt(text: string): string {
  if (text.length <= EXCERPT) return text
  const chars = [...text]
  return chars.length <= EXCERPT ? text : `…${chars.slice(-EXCERPT).join('')}`
}
