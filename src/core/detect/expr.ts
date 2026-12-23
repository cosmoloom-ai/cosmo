import { compileRegex } from '../regex'
import { type Place, place, type Screen, ScreenLines } from './places'

/**
 * The little language of a rule's `when`.
 *
 *     when  := any
 *     any   := all ("or" all)*
 *     all   := unary ("and" unary)*
 *     unary := "not" unary | "(" any ")" | test
 *     test  := [place] "has" STRING     the place contains the text, any case
 *            | [place] "~" REGEX        the regex matches the place
 *            | [place] "line" REGEX     the regex matches one of its lines
 *     place := screen | title | progress | footer | box | above_box | last_above_box | after_prompt | before_prompt
 *            | tail(N) | rows(N) | head(N)
 *
 * STRING is `"…"` (`\"` and `\\` are escapes; other backslashes stay). REGEX is `/…/` (`\/` is a slash; the rest goes to
 * the regex engine as written). A test without a place looks at the rule's `in`.
 */
export interface Condition {
  matches(view: View): boolean
  /** Every place it reads, in the order they are written. */
  places: Place[]
}

const MAX_LITERAL = 512
const MAX_NODES = 256
const MAX_DEPTH = 16

/** A screen and what rules have asked of it so far: each place is cut, lowered and split at most once. */
export class View {
  private readonly screen: ScreenLines
  private readonly texts = new Map<string, string>()
  private readonly lowered = new Map<string, string>()
  private readonly split = new Map<string, string[]>()

  constructor(screen: Screen) {
    this.screen = new ScreenLines(screen)
  }

  text(p: Place): string {
    return kept(this.texts, p, () => p.cut(this.screen))
  }

  lower(p: Place): string {
    return kept(this.lowered, p, () => this.text(p).toLowerCase())
  }

  lines(p: Place): string[] {
    return kept(this.split, p, () => this.text(p).split('\n'))
  }
}

function kept<T>(known: Map<string, T>, p: Place, make: () => T): T {
  let value = known.get(p.name)
  if (value === undefined) known.set(p.name, (value = make()))
  return value
}

interface Node {
  matches(view: View): boolean
  /** Whether a match needs something to be there (a rule made only of `not …` would match an empty screen). */
  positive: boolean
}

type Token = { kind: 'word' | 'text' | 'regex' | 'sign'; value: string }

const TOKEN = /\s+|([A-Za-z_]\w*)|"((?:[^"\\]|\\.)*)"|\/((?:[^/\\]|\\.)*)\/|(\(\d+\)|[()~])|(.)/suyg

function tokens(src: string): Token[] {
  const out: Token[] = []
  for (const [, word, text, regex, sign, other] of src.matchAll(TOKEN)) {
    if (other !== undefined) throw new Error(other === '"' || other === '/' ? `unclosed ${other === '"' ? 'text' : 'pattern'}` : `unexpected \`${other}\``)
    if ([...(text ?? regex ?? '')].length > MAX_LITERAL) throw new Error(`a text or pattern is longer than ${MAX_LITERAL} characters`)
    if (word !== undefined) out.push({ kind: 'word', value: word })
    else if (text !== undefined) out.push({ kind: 'text', value: text.replace(/\\(["\\])/g, '$1') })
    else if (regex !== undefined) out.push({ kind: 'regex', value: regex.replaceAll('\\/', '/') })
    else if (sign !== undefined) out.push({ kind: 'sign', value: sign })
  }
  return out
}

class Parser {
  readonly places = new Map<string, Place>()
  private at = 0
  private nodes = 0

  constructor(
    private readonly tokens: Token[],
    private readonly standard: Place
  ) {}

  parse(): Node {
    if (!this.tokens.length) throw new Error('`when` is empty')
    const node = this.any(0)
    const rest = this.tokens[this.at]
    if (rest) throw new Error(`unexpected \`${rest.value}\` after a complete expression`)
    if (!node.positive) throw new Error('the expression must look for something (not only `not …`)')
    return node
  }

  private any(depth: number): Node {
    const parts = [this.all(depth)]
    while (this.take('word', 'or')) parts.push(this.all(depth))
    if (parts.length === 1) return parts[0]!
    return { matches: (v) => parts.some((p) => p.matches(v)), positive: parts.every((p) => p.positive) }
  }

  private all(depth: number): Node {
    const parts = [this.unary(depth)]
    while (this.take('word', 'and')) parts.push(this.unary(depth))
    if (parts.length === 1) return parts[0]!
    return { matches: (v) => parts.every((p) => p.matches(v)), positive: parts.some((p) => p.positive) }
  }

  private unary(depth: number): Node {
    if (depth > MAX_DEPTH) throw new Error(`nested deeper than ${MAX_DEPTH} levels`)
    if (++this.nodes > MAX_NODES) throw new Error(`the expression has more than ${MAX_NODES} parts`)
    if (this.take('word', 'not')) {
      const inner = this.unary(depth + 1)
      return { matches: (v) => !inner.matches(v), positive: false }
    }
    if (this.take('sign', '(')) {
      const inner = this.any(depth + 1)
      if (!this.take('sign', ')')) throw new Error('expected `)`')
      return inner
    }
    return this.test()
  }

  private test(): Node {
    const where = this.place()
    this.places.set(where.name, where)
    if (this.take('word', 'has')) {
      const text = this.take('text')?.toLowerCase()
      if (text === '') throw new Error('`has` needs a text')
      if (text !== undefined) return { matches: (v) => v.lower(where).includes(text), positive: true }
    } else if (this.take('word', 'line')) {
      const pattern = this.take('regex')
      if (pattern !== undefined) {
        const re = compileRegex(pattern)
        return { matches: (v) => v.lines(where).some((l) => re.test(l)), positive: true }
      }
    } else if (this.take('sign', '~')) {
      const pattern = this.take('regex')
      if (pattern !== undefined) {
        const re = compileRegex(pattern)
        return { matches: (v) => re.test(v.text(where)), positive: true }
      }
    }
    throw new Error(`expected \`has "…"\`, \`~ /…/\` or \`line /…/\` after ${where.name}`)
  }

  private place(): Place {
    const word = this.tokens[this.at]
    if (word?.kind !== 'word' || word.value === 'has' || word.value === 'line') return this.standard
    this.at++
    const next = this.tokens[this.at]
    const count = next?.kind === 'sign' ? /^\((\d+)\)$/.exec(next.value) : null
    if (count) this.at++
    return place(word.value, count ? Number(count[1]) : null)
  }

  /** The next token's value when it is of this kind (and value). */
  private take(kind: Token['kind'], value?: string): string | undefined {
    const next = this.tokens[this.at]
    if (next?.kind !== kind || (value !== undefined && next.value !== value)) return undefined
    this.at++
    return next.value
  }
}

/** Compile a `when`; tests without a place look at `standard`. */
export function compileWhen(src: string, standard: Place): Condition {
  const parser = new Parser(tokens(src), standard)
  const node = parser.parse()
  return { matches: node.matches, places: [...parser.places.values()] }
}
